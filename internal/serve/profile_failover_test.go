package serve

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"
)

func TestPriorityProfileConfiguration(t *testing.T) {
	for _, profile := range []agentProfileRoute{
		{Key: "default", AgentNames: []string{}},
		{Key: "custom", AgentName: "a", AgentNames: []string{"b"}},
		{Key: "custom", AgentNames: []string{"A", " a "}},
		{Key: "custom", AgentNames: []string{"a", " "}},
	} {
		if _, err := normalizeConfigAgentProfileRoutes([]agentProfileRoute{profile}); err == nil {
			t.Errorf("accepted invalid profile %+v", profile)
		}
	}
	routes, err := normalizeAgentHubProfileRoutes([]agentProfileRoute{{Key: "DEFAULT", AgentNames: []string{" b ", "A"}}}, agentHubCatalog{Agents: []agentHubAgent{{Name: "B"}}})
	if err != nil || !reflect.DeepEqual(routes[0].AgentNames, []string{"B", "A"}) || routes[0].AgentName != "" {
		t.Fatalf("ordered targets: %+v, %v", routes, err)
	}
}

func TestPriorityProfileStartupFailover(t *testing.T) {
	for _, mode := range []string{"invalid_agent", "startup_error"} {
		t.Run(mode, func(t *testing.T) {
			fake := newRuntimeFakeAgentHub()
			fake.extraAgents = []string{"backup"}
			attempts := 0
			hub := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Method == "POST" && r.URL.Path == "/v1/sessions" {
					fake.mu.Lock()
					attempts++
					first := attempts == 1
					fake.createStartupError = first && mode == "startup_error"
					fake.mu.Unlock()
					if first && mode == "invalid_agent" {
						w.WriteHeader(422)
						writeRuntimeFakeJSON(w, map[string]any{"error": map[string]any{"code": "invalid_agent"}})
						return
					}
				}
				fake.ServeHTTP(w, r)
			}))
			defer hub.Close()
			manager, workspace, path := newRuntimeTestManager(t, hub.URL)
			setRuntimeTestProfiles(t, path, []agentHubProfileRoute{{Key: "default", AgentNames: []string{"fake-agent", "backup"}}})
			message, err := manager.acceptResourceMessage(context.Background(), workspace, "project1.task1", resourceMessageRequest{Text: "execute once", Mode: "enqueue"})
			if err != nil {
				t.Fatal(err)
			}
			waitForRuntimeTest(t, func() bool {
				current, found, err := mailboxMessageByID(workspace.Path, message.ID)
				return err == nil && found && current.Status == resourceMessageDelivered
			})
			current, _, err := currentResourceGeneration(workspace.Path, "project1.task1")
			fake.mu.Lock()
			defer fake.mu.Unlock()
			if err != nil || current.AgentHubAgentName != "backup" || attempts != 2 || len(fake.messageIDs) != 1 || fake.messageIDs[0] != message.ID {
				t.Fatalf("failover agent=%s attempts=%d deliveries=%v err=%v", current.AgentHubAgentName, attempts, fake.messageIDs, err)
			}
		})
	}
}

func TestPriorityProfileTerminalCooldown(t *testing.T) {
	fake := newRuntimeFakeAgentHub()
	fake.extraAgents = []string{"backup"}
	hub := httptest.NewServer(fake)
	defer hub.Close()
	manager, workspace, path := newRuntimeTestManager(t, hub.URL)
	profiles := []agentHubProfileRoute{{Key: "default", AgentNames: []string{"fake-agent", "backup"}}}
	setRuntimeTestProfiles(t, path, profiles)
	started, record := startRuntimeTestGeneration(t, manager, workspace, `{"resourceId":"project1.task1","prompt":"first"}`)
	if started.Code != 200 || record.AgentHubAgentName != "fake-agent" {
		t.Fatal(started.Body.String())
	}
	now := time.Now().UTC()
	manager.now = func() time.Time { return now }
	until := now.Add(8 * time.Minute)
	event := agentHubEvent{Type: "turn.failed", SessionID: record.AgentHubSessionID, TurnID: "first", ID: record.CompletionCursor + 1, Time: now.Format(time.RFC3339Nano)}
	event.Data, _ = json.Marshal(map[string]string{"failureKind": "rate_limited", "retryAt": until.Format(time.RFC3339Nano)})
	if err := manager.observeProfileFailures(workspace, record, []agentHubEvent{event}); err != nil {
		t.Fatal(err)
	}
	for _, check := range []struct {
		at   time.Time
		want string
	}{{now, "backup"}, {until, "fake-agent"}} {
		now = check.at
		status, err := manager.resourceStatus(context.Background(), workspace, record.ResourceID)
		if err != nil || status.ResolvedAgent != check.want || status.Generation.AgentName != "fake-agent" {
			t.Fatalf("active vs next: %+v %v", status, err)
		}
		if err := manager.observeProfileFailures(workspace, record, []agentHubEvent{event}); err != nil {
			t.Fatal(err)
		}
	}
}

func TestPriorityProfileRoutesNextTurn(t *testing.T) {
	for _, reason := range []string{"profile_priority_changed", "profile_agent_cooling_down"} {
		t.Run(reason, func(t *testing.T) {
			fake := newRuntimeFakeAgentHub()
			fake.extraAgents = []string{"backup"}
			fake.materializeTurns = true
			hub := httptest.NewServer(fake)
			defer hub.Close()
			manager, workspace, path := newRuntimeTestManager(t, hub.URL)
			setRuntimeTestProfiles(t, path, []agentHubProfileRoute{{Key: "default", AgentNames: []string{"fake-agent", "backup"}}})
			started, original := startRuntimeTestGeneration(t, manager, workspace, `{"resourceId":"project1.task1","prompt":"first"}`)
			if started.Code != 200 || original.AgentHubAgentName != "fake-agent" {
				t.Fatal(started.Body.String())
			}
			if reason == "profile_priority_changed" {
				setRuntimeTestProfiles(t, path, []agentHubProfileRoute{{Key: "default", AgentNames: []string{"backup", "fake-agent"}}})
			}
			ctx := context.Background()
			message, err := manager.acceptResourceMessage(ctx, workspace, original.ResourceID, resourceMessageRequest{Text: "next", Mode: "enqueue"})
			if err != nil {
				t.Fatal(err)
			}
			fake.mu.Lock()
			if fake.nextSession != 1 || slices.Contains(fake.messageIDs, message.ID) {
				fake.mu.Unlock()
				t.Fatal("replaced an active turn")
			}
			if reason == "profile_agent_cooling_down" {
				fake.appendLocked(original.AgentHubSessionID, "turn.failed", map[string]string{"failureKind": "rate_limited"})
			} else {
				fake.appendLocked(original.AgentHubSessionID, "turn.completed", nil)
			}
			session := fake.sessions[original.AgentHubSessionID]
			turn := fake.turns[session.ID][session.CurrentTurnID]
			turn.Closed, turn.Status = true, "completed"
			if reason == "profile_agent_cooling_down" {
				turn.Status = "failed"
			}
			fake.turns[session.ID][turn.ID] = turn
			session.State, session.CurrentTurnID = "ready", ""
			fake.sessions[session.ID] = session
			fake.mu.Unlock()
			if err := manager.withResourceController(ctx, workspace, original.ResourceID, func() error {
				return manager.reconcileResourceMailboxLocked(ctx, workspace, original.ResourceID)
			}); err != nil {
				t.Fatal(err)
			}
			waitForRuntimeTest(t, func() bool {
				result, found, err := mailboxMessageByID(workspace.Path, message.ID)
				return err == nil && found && result.Status == resourceMessageDelivered && result.GenerationID != original.GenerationID
			})
			record, _, err := currentResourceGeneration(workspace.Path, original.ResourceID)
			if err != nil || record.AgentHubAgentName != "backup" {
				t.Fatalf("successor: %+v %v", record, err)
			}
			old, found, err := generationRecordByID(workspace.Path, original.GenerationID)
			if err != nil || !found || old.RetireReason != reason {
				t.Fatalf("history reason=%q, found=%v err=%v", old.RetireReason, found, err)
			}
			fake.mu.Lock()
			defer fake.mu.Unlock()
			inputs := slices.DeleteFunc(slices.Clone(fake.messageIDs), func(id string) bool { return strings.HasPrefix(id, "preview-") })
			if len(inputs) != 2 || inputs[1] != message.ID {
				t.Fatalf("deliveries=%v", fake.messageIDs)
			}
		})
	}
}

func TestPriorityProfileKeepsCoolingAndBusyInput(t *testing.T) {
	ctx := context.Background()
	fake := newRuntimeFakeAgentHub()
	fake.extraAgents = []string{"backup"}
	fake.providerBusy = true
	hub := httptest.NewServer(fake)
	defer hub.Close()
	manager, workspace, path := newRuntimeTestManager(t, hub.URL)
	order := []string{"fake-agent", "backup"}
	setRuntimeTestProfiles(t, path, []agentHubProfileRoute{{Key: "default", AgentNames: order}})
	cfg, _, err := manager.agentHubRuntimeConfig()
	if err != nil {
		t.Fatal(err)
	}
	resolved, err := manager.resolveResourceAgent(workspace, "project1.task1", cfg)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now()
	manager.now = func() time.Time { return now }
	for index, agent := range order {
		record := generationRecord{SourceInstanceID: resolved.InstanceID, ResolvedProfile: resolved.ResolvedProfile, AgentHubAgentName: agent}
		if err := manager.coolProfileAgent(workspace, record, profileCooldown{"rate_limited", "terminal", now.Add(time.Duration(index+1) * time.Hour)}); err != nil {
			t.Fatal(err)
		}
	}
	message, err := manager.acceptResourceMessage(ctx, workspace, "project1.task1", resourceMessageRequest{Text: "held input", Mode: "enqueue"})
	if err != nil {
		t.Fatal(err)
	}
	reconcile := func() {
		t.Helper()
		if err := manager.withResourceController(ctx, workspace, message.ResourceID, func() error {
			return manager.reconcileResourceMailboxLocked(ctx, workspace, message.ResourceID)
		}); err != nil {
			t.Fatal(err)
		}
	}
	setRuntimeTestProfiles(t, path, []agentHubProfileRoute{{Key: "default", AgentNames: []string{"backup", "fake-agent"}}})
	reconcile()
	pending, _, err := mailboxMessageByID(workspace.Path, message.ID)
	if err != nil || pending.Status != resourceMessageQueued || pending.LastErrorCode != "profile_cooling_down" || pending.TaskStartFailureCount != 0 || pending.AttemptCount != 0 {
		t.Fatalf("all candidates cooling: %+v, %v", pending, err)
	}
	now = now.Add(time.Hour)
	reconcile()
	busy, _, err := mailboxMessageByID(workspace.Path, message.ID)
	if err != nil || busy.LastErrorCode != "provider_busy" || busy.AgentHubSessionID == "" {
		t.Fatalf("first attempt: %+v, %v", busy, err)
	}
	now = now.Add(time.Hour)
	fake.mu.Lock()
	fake.providerBusy = false
	fake.mu.Unlock()
	reconcile()
	delivered, _, err := mailboxMessageByID(workspace.Path, message.ID)
	if err != nil || delivered.Status != resourceMessageDelivered || delivered.AgentHubSessionID != busy.AgentHubSessionID {
		t.Fatalf("busy retry: %+v, %v", delivered, err)
	}
}
