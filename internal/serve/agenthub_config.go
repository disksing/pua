package serve

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"strings"
)

const (
	agentHubConfigVersion = 6
	agentHubSourceApp     = "pua"
)

type systemAgentProfileDefinition struct {
	Key         string
	Description string
}

var systemAgentProfileDefinitions = []systemAgentProfileDefinition{
	{Key: "default", Description: "Balanced, recommended agent"},
}

type agentHubServeConfig struct {
	Version            int                    `json:"version"`
	ActiveID           string                 `json:"activeId,omitempty"`
	Workspaces         []serveWorkspace       `json:"workspaces"`
	AgentHubEndpoint   string                 `json:"agentHubEndpoint"`
	AgentHubInstanceID string                 `json:"agentHubInstanceId"`
	AgentProfiles      []agentHubProfileRoute `json:"agentProfiles,omitempty"`
}

type agentHubProfileRoute = agentProfileRoute

func effectiveAgentHubEndpoint(configured string) (string, error) {
	return normalizeAgentHubEndpoint(configured)
}

func (s *server) effectiveAgentHubEndpoint(configured string) (string, error) {
	if s != nil && strings.TrimSpace(s.agentHubEndpoint) != "" {
		return normalizeAgentHubEndpoint(s.agentHubEndpoint)
	}
	return effectiveAgentHubEndpoint(configured)
}

func newAgentHubInstanceID() (string, error) {
	var random [16]byte
	if _, err := rand.Read(random[:]); err != nil {
		return "", fmt.Errorf("generate AgentHub instance id: %w", err)
	}
	return "pua-" + hex.EncodeToString(random[:]), nil
}

func normalizeAgentHubConfig(cfg agentHubServeConfig, catalog agentHubCatalog) (agentHubServeConfig, error) {
	cfg.Version = agentHubConfigVersion
	if cfg.Workspaces == nil {
		cfg.Workspaces = []serveWorkspace{}
	}
	endpoint, err := normalizeAgentHubEndpoint(cfg.AgentHubEndpoint)
	if err != nil {
		return agentHubServeConfig{}, err
	}
	cfg.AgentHubEndpoint = endpoint
	cfg.AgentHubInstanceID = strings.TrimSpace(cfg.AgentHubInstanceID)
	if cfg.AgentHubInstanceID == "" {
		cfg.AgentHubInstanceID, err = newAgentHubInstanceID()
		if err != nil {
			return agentHubServeConfig{}, err
		}
	}
	cfg.AgentProfiles, err = normalizeAgentHubProfileRoutes(cfg.AgentProfiles, catalog)
	if err != nil {
		return agentHubServeConfig{}, err
	}
	return cfg, nil
}

func normalizeAgentHubProfileRoutes(routes []agentHubProfileRoute, catalog agentHubCatalog) ([]agentHubProfileRoute, error) {
	systemTargets := make(map[string]agentProfileRoute, len(systemAgentProfileDefinitions))
	for _, route := range routes {
		key := strings.ToLower(strings.TrimSpace(route.Key))
		if key == "" {
			return nil, errors.New("Agent Profile key is required")
		}
		if isSystemAgentProfileKey(key) {
			if _, exists := systemTargets[key]; !exists {
				systemTargets[key] = route
			}
		}
	}

	available := availableAgentHubAgents(catalog)
	fallback := ""
	if len(available) > 0 {
		fallback = available[0].Name
	}
	normalized := make([]agentHubProfileRoute, 0, len(routes)+len(systemAgentProfileDefinitions))
	seen := make(map[string]bool, len(routes)+len(systemAgentProfileDefinitions))
	for _, definition := range systemAgentProfileDefinitions {
		route := systemTargets[definition.Key]
		if strings.TrimSpace(route.AgentName) == "" && route.AgentNames == nil {
			route.AgentName = fallback
		}
		route, err := normalizeProfileTargets(route, catalog)
		if err != nil {
			return nil, fmt.Errorf("system Agent Profile %s: %w", definition.Key, err)
		}
		route.Key, route.Description = definition.Key, definition.Description
		normalized = append(normalized, route)
		seen[definition.Key] = true
	}

	for _, route := range routes {
		key := strings.ToLower(strings.TrimSpace(route.Key))
		if key == "" {
			return nil, errors.New("Agent Profile key is required")
		}
		if isSystemAgentProfileKey(key) {
			continue
		}
		if seen[key] {
			return nil, fmt.Errorf("duplicate Agent Profile key: %s", key)
		}
		if strings.TrimSpace(route.AgentName) == "" && route.AgentNames == nil {
			return nil, fmt.Errorf("Agent Profile %s requires an AgentHub agent", key)
		}
		route, err := normalizeProfileTargets(route, catalog)
		if err != nil {
			return nil, fmt.Errorf("Agent Profile %s: %w", key, err)
		}
		seen[key] = true
		route.Key, route.Description = key, strings.Join(strings.Fields(route.Description), " ")
		normalized = append(normalized, route)
	}
	return normalized, nil
}

func normalizeProfileTargets(route agentProfileRoute, catalog agentHubCatalog) (agentProfileRoute, error) {
	if route.AgentNames == nil {
		name, err := canonicalAgentHubAgentName(route.AgentName, catalog.Agents)
		route.AgentName = name
		return route, err
	}
	if route.AgentName != "" || len(route.AgentNames) == 0 {
		return route, errors.New("use either agentName or a nonempty agentNames list")
	}
	names := make([]string, 0, len(route.AgentNames))
	seen := make(map[string]bool)
	for _, candidate := range route.AgentNames {
		name, err := canonicalAgentHubAgentName(candidate, catalog.Agents)
		if err != nil {
			return route, err
		}
		if name == "" || seen[strings.ToLower(name)] {
			return route, fmt.Errorf("empty or duplicate AgentHub candidate %q", name)
		}
		seen[strings.ToLower(name)] = true
		names = append(names, name)
	}
	route.AgentNames = names
	if len(names) == 1 {
		route.AgentName, route.AgentNames = names[0], nil
	}
	return route, nil
}

func normalizeConfigAgentProfileRoutes(routes []agentProfileRoute) ([]agentProfileRoute, error) {
	return normalizeAgentHubProfileRoutes(routes, agentHubCatalog{})
}

func agentProfileRoutesEqual(a, b []agentProfileRoute) bool {
	if len(a) != len(b) {
		return false
	}
	for index := range a {
		if !reflect.DeepEqual(a[index], b[index]) {
			return false
		}
	}
	return true
}

func isSystemAgentProfileKey(key string) bool {
	key = strings.ToLower(strings.TrimSpace(key))
	for _, definition := range systemAgentProfileDefinitions {
		if definition.Key == key {
			return true
		}
	}
	return false
}

func canonicalAgentHubAgentName(name string, agents []agentHubAgent) (string, error) {
	name = strings.TrimSpace(name)
	if name == "" {
		return "", nil
	}
	var matches []string
	for _, agent := range agents {
		if strings.EqualFold(strings.TrimSpace(agent.Name), name) {
			matches = append(matches, agent.Name)
		}
	}
	if len(matches) == 1 {
		return matches[0], nil
	}
	if len(matches) == 0 {
		return name, nil
	}
	return "", fmt.Errorf("%q is ambiguous in the AgentHub catalog", name)
}

func availableAgentHubAgents(catalog agentHubCatalog) []agentHubAgent {
	agents := make([]agentHubAgent, 0, len(catalog.Agents))
	for _, agent := range catalog.Agents {
		if agent.Available {
			agents = append(agents, agent)
		}
	}
	return agents
}

func atomicWriteConfig(path string, data []byte) error {
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	file, err := os.CreateTemp(dir, ".gui-agenthub-*.tmp")
	if err != nil {
		return err
	}
	tempPath := file.Name()
	defer os.Remove(tempPath)
	if err := file.Chmod(0o600); err != nil {
		file.Close()
		return err
	}
	if _, err := file.Write(data); err != nil {
		file.Close()
		return err
	}
	if err := file.Sync(); err != nil {
		file.Close()
		return err
	}
	if err := file.Close(); err != nil {
		return err
	}
	return os.Rename(tempPath, path)
}
