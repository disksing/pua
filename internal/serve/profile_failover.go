package serve

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"
)

type profileCooldown struct {
	Reason   string    `json:"reason"`
	Evidence string    `json:"evidence"`
	Until    time.Time `json:"until"`
}

type invalidProfileAgentError struct{ error }

func (err *invalidProfileAgentError) Unwrap() error { return err.error }

func provenInvalidProfileAgent(err error) bool {
	var rejected *invalidProfileAgentError
	return errors.As(err, &rejected)
}

func (m *agentManager) finishFailedProfileStart(ctx context.Context, workspace serveWorkspace, record generationRecord, rt *agentRuntime, client *agentHubClient) error {
	if record.StartMessageID == "" {
		return errors.New("missing original Profile start input")
	}
	input, found, err := mailboxMessageByID(workspace.Path, record.StartMessageID)
	if err != nil {
		return err
	}
	if !found || input.ResourceID != record.ResourceID || input.AttemptCount != 0 || input.GenerationID != "" {
		return errors.New("cannot prove the original Profile input is still undelivered")
	}
	if record.AgentHubSessionID != "" {
		session, err := client.GetSession(ctx, record.AgentHubSessionID)
		if err != nil {
			return err
		}
		if !agentHubSessionExactlyMatchesGeneration(config{}, record, session) || session.CurrentTurnID != "" || session.LastActivityTurnID != "" ||
			(session.State != "archived" && (session.State != "stopped" || session.StopReason != "startup_error")) {
			return errors.New("cannot verify failed Profile startup")
		}
		if session.State != "archived" {
			archived, err := client.Archive(ctx, session.ID)
			if err != nil {
				return err
			}
			if !agentHubSessionExactlyMatchesGeneration(config{}, record, archived) || archived.State != "archived" {
				return errors.New("failed Profile Session archive is unconfirmed")
			}
		}
	}
	_, err = updateMailboxMessage(workspace.Path, record.StartMessageID, func(current *resourceMailboxMessage) {
		if !slices.ContainsFunc(current.FailedProfileAgents, func(name string) bool { return strings.EqualFold(name, record.AgentHubAgentName) }) {
			current.FailedProfileAgents = append(current.FailedProfileAgents, record.AgentHubAgentName)
		}
	})
	if err != nil {
		return err
	}
	until := generationTime(record.CreatedAt).Add(5 * time.Minute)
	if err := m.coolProfileAgent(workspace, record, profileCooldown{record.StartFailureProof, record.GenerationID, until}); err != nil {
		return err
	}
	return retireGenerationWithoutSession(rt, record.StartFailureProof)
}

func profileCooldownPath(workspace serveWorkspace, instance, profile string) string {
	key := sha256.Sum256([]byte(instance + "\x00" + profile))
	return filepath.Join(workspace.Path, ".pua", "profile-cooldowns", fmt.Sprintf("%x.json", key))
}

func readProfileCooldowns(path string) (map[string]profileCooldown, error) {
	values := make(map[string]profileCooldown)
	data, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return values, nil
	}
	if err == nil {
		err = json.Unmarshal(data, &values)
		if err == nil && values == nil {
			err = errors.New("invalid Profile cooldown state")
		}
	}
	return values, err
}

func (m *agentManager) coolProfileAgent(workspace serveWorkspace, record generationRecord, cooldown profileCooldown) error {
	m.profileCooldownMu.Lock()
	defer m.profileCooldownMu.Unlock()
	path := profileCooldownPath(workspace, record.SourceInstanceID, record.ResolvedProfile)
	values, err := readProfileCooldowns(path)
	if err != nil {
		return err
	}
	agent := strings.ToLower(record.AgentHubAgentName)
	if old := values[agent]; !cooldown.Until.After(old.Until) || old.Evidence == cooldown.Evidence {
		return nil
	}
	values[agent] = cooldown
	data, err := json.Marshal(values)
	if err != nil {
		return err
	}
	return writeResourceMailboxFile(path, data, 0600)
}

func (m *agentManager) observeProfileFailures(workspace serveWorkspace, record generationRecord, events []agentHubEvent) error {
	if len(record.ProfileCandidates) < 2 {
		return nil
	}
	for _, event := range events {
		if event.Type != "turn.failed" || event.SessionID != record.AgentHubSessionID || event.TurnID == "" || event.ID <= record.CompletionCursor {
			continue
		}
		var failure struct{ FailureKind, RetryAt string }
		if json.Unmarshal(event.Data, &failure) != nil {
			continue
		}
		switch failure.FailureKind {
		case "rate_limited", "account_unauthorized", "service_unavailable":
		default:
			continue
		}
		start := generationTime(event.Time)
		if start.IsZero() {
			continue
		}
		until := generationTime(failure.RetryAt)
		if until.IsZero() {
			until = start.Add(5 * time.Minute)
		}
		evidence := fmt.Sprintf("%s:%d", event.SessionID, event.ID)
		if err := m.coolProfileAgent(workspace, record, profileCooldown{failure.FailureKind, evidence, until}); err != nil {
			return err
		}
	}
	return nil
}

func (m *agentManager) selectProfileAgent(ctx context.Context, workspace serveWorkspace, client *agentHubClient, resolved *resolvedResourceAgent, excluded []string) error {
	if len(resolved.Candidates) < 2 {
		return nil
	}
	resolved.AgentName = ""
	catalog, err := client.Agents(ctx)
	if err != nil {
		return fmt.Errorf("read AgentHub catalog: %w", err)
	}
	cooldowns, err := readProfileCooldowns(profileCooldownPath(workspace, resolved.InstanceID, resolved.ResolvedProfile))
	if err != nil {
		return err
	}
	resolved.Cooldowns = cooldowns
	available := make(map[string]string)
	for _, agent := range availableAgentHubAgents(catalog) {
		available[strings.ToLower(agent.Name)] = agent.Name
	}
	for _, attempted := range excluded {
		delete(available, strings.ToLower(attempted))
	}
	now := m.resourceNow()
	var earliest time.Time
	var skipped []string
	for _, candidate := range resolved.Candidates {
		key := strings.ToLower(candidate)
		if available[key] == "" {
			skipped = append(skipped, candidate+" unavailable or already tried")
			continue
		}
		if cooldown := cooldowns[key]; now.Before(cooldown.Until) {
			if earliest.IsZero() || cooldown.Until.Before(earliest) {
				earliest = cooldown.Until
			}
			skipped = append(skipped, candidate+" "+cooldown.Reason+" until "+cooldown.Until.Format(time.RFC3339))
			continue
		}
		resolved.AgentName = available[key]
		resolved.SelectionReason = "profile priority"
		if len(skipped) > 0 {
			resolved.SelectionReason = strings.Join(skipped, ", ")
		}
		return nil
	}
	if !earliest.IsZero() {
		return &resourceAPIError{Code: "profile_cooling_down", Message: "Profile candidates cooling down until " + earliest.Format(time.RFC3339)}
	}
	return &resourceAPIError{Code: "binding_unavailable", Message: "No available candidate for Profile " + resolved.ResolvedProfile + ": " + strings.Join(skipped, ", ")}
}
