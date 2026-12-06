package config

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestAgentResolvesProvider(t *testing.T) {
	cfg := Config{
		Version:        1,
		AgentProviders: []Provider{{ID: "p", Type: "pi"}},
		Agents:         []Agent{{Name: "Agent A", ProviderID: "p"}, {Name: "Agent B", ProviderID: "p"}},
	}
	agent, provider, err := cfg.Agent("Agent B")
	if err != nil || agent.Name != "Agent B" || provider.ID != "p" {
		t.Fatalf("unexpected agent: %+v %+v %v", agent, provider, err)
	}
	if _, _, err := cfg.Agent("missing"); err == nil {
		t.Fatal("expected an error for an unknown agent")
	}
}

func TestAGYSkipPermissionsConfig(t *testing.T) {
	for _, tc := range []struct {
		provider string
		setting  string
		valid    bool
	}{
		{"agy", "true", true}, {"agy", "false", true}, {"agy", "yes", false}, {"agy", "", false},
		{"codex", "true", false}, {"pi", "false", false}, {"kimi", "true", false}, {"opencode", "true", false},
	} {
		t.Run(tc.provider+"/"+tc.setting, func(t *testing.T) {
			cfg := Config{
				AgentProviders: []Provider{{ID: "custom", Type: tc.provider}},
				Agents: []Agent{{Name: "Test", ProviderID: "custom", Options: map[string]string{
					AGYSkipPermissionsOption: tc.setting,
				}}},
			}
			path := filepath.Join(t.TempDir(), "config.json")
			err := Save(path, cfg)
			if !tc.valid {
				if err == nil || !strings.Contains(err.Error(), AGYSkipPermissionsOption) {
					t.Fatalf("unexpected validation result: %v", err)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			loaded, err := Load(path)
			if err != nil || loaded.Agents[0].Options[AGYSkipPermissionsOption] != tc.setting {
				t.Fatalf("unexpected round trip: %+v, %v", loaded.Agents, err)
			}
		})
	}
}

func TestAgentRejectsUnconfiguredProvider(t *testing.T) {
	cfg := Config{
		Version:        1,
		AgentProviders: []Provider{{ID: "p", Type: "pi"}},
		Agents:         []Agent{{Name: "Agent A", ProviderID: "ghost"}},
	}
	if _, _, err := cfg.Agent("Agent A"); err == nil {
		t.Fatal("expected an error for an agent whose provider is not configured")
	}
}

// Lookup uses the same normalization as the uniqueness rule: surrounding
// whitespace and case differences resolve to the canonical configured name.
func TestAgentLookupIsCaseInsensitiveAndTrims(t *testing.T) {
	cfg := Config{
		Version:        1,
		AgentProviders: []Provider{{ID: "p", Type: "pi"}},
		Agents:         []Agent{{Name: "Kimi K3", ProviderID: "p"}},
	}
	for _, reference := range []string{"Kimi K3", "kimi k3", "  KIMI K3  "} {
		agent, _, err := cfg.Agent(reference)
		if err != nil || agent.Name != "Kimi K3" {
			t.Fatalf("lookup %q did not resolve to the canonical name: %+v %v", reference, agent, err)
		}
	}
}

func TestValidateAgentNames(t *testing.T) {
	provider := Provider{ID: "p", Type: "pi"}
	cases := []struct {
		name   string
		agents []Agent
		want   string
	}{
		{"blank name", []Agent{{Name: "   ", ProviderID: "p"}}, "name is required"},
		{"missing name", []Agent{{ProviderID: "p"}}, "name is required"},
		{"too long", []Agent{{Name: strings.Repeat("x", AgentNameMaxLength+1), ProviderID: "p"}}, "exceeds"},
		{"exact duplicates", []Agent{{Name: "Codex", ProviderID: "p"}, {Name: "Codex", ProviderID: "p"}}, "duplicate agent name"},
		{"case-insensitive duplicates", []Agent{{Name: "Codex", ProviderID: "p"}, {Name: "codex", ProviderID: "p"}}, "duplicate agent name"},
		{"whitespace duplicates", []Agent{{Name: "Codex", ProviderID: "p"}, {Name: " Codex ", ProviderID: "p"}}, "duplicate agent name"},
		{"missing provider", []Agent{{Name: "Codex"}}, "providerId is required"},
		{"unknown provider", []Agent{{Name: "Codex", ProviderID: "ghost"}}, "unknown provider"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			cfg := Config{Version: 1, AgentProviders: []Provider{provider}, Agents: tc.agents}
			err := cfg.Validate()
			if err == nil || !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("expected an error containing %q, got %v", tc.want, err)
			}
		})
	}
	// The duplicate error names both conflicting entries.
	cfg := Config{Version: 1, AgentProviders: []Provider{provider}, Agents: []Agent{
		{Name: "Codex", ProviderID: "p"}, {Name: "Other", ProviderID: "p"}, {Name: "codex", ProviderID: "p"},
	}}
	err := cfg.Validate()
	if err == nil || !strings.Contains(err.Error(), "agents[2]") || !strings.Contains(err.Error(), "agents[0]") {
		t.Fatalf("duplicate error does not point at both entries: %v", err)
	}
	// A name at the exact length limit and distinct names pass.
	valid := Config{Version: 1, AgentProviders: []Provider{provider}, Agents: []Agent{
		{Name: strings.Repeat("x", AgentNameMaxLength), ProviderID: "p"}, {Name: "Codex", ProviderID: "p"},
	}}
	if err := valid.Validate(); err != nil {
		t.Fatalf("valid config rejected: %v", err)
	}
}

func TestValidateAgentEnvironment(t *testing.T) {
	provider := Provider{ID: "p", Type: "pi"}
	cases := []struct {
		name string
		env  map[string]string
		want string
	}{
		{"empty name", map[string]string{"": "v"}, "name cannot be empty"},
		{"equals in name", map[string]string{"A=B": "v"}, "invalid environment variable name"},
		{"nul in name", map[string]string{"A\x00": "v"}, "invalid environment variable name"},
		{"nul in value", map[string]string{"A": "v\x00"}, "contains NUL"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			cfg := Config{Version: 1, AgentProviders: []Provider{provider}, Agents: []Agent{{Name: "Codex", ProviderID: "p", Environment: tc.env}}}
			err := cfg.Validate()
			if err == nil || !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("expected an error containing %q, got %v", tc.want, err)
			}
		})
	}
	valid := Config{Version: 1, AgentProviders: []Provider{provider}, Agents: []Agent{{Name: "Codex", ProviderID: "p", Environment: map[string]string{"FOO": "bar", "BAZ": "qux"}}}}
	if err := valid.Validate(); err != nil {
		t.Fatalf("valid environment rejected: %v", err)
	}
}

func TestLoadCreatesIndependentDefaults(t *testing.T) {
	path := t.TempDir() + "/config.json"
	loaded, err := Load(path)
	if err != nil {
		t.Fatal(err)
	}
	if loaded.Version != 1 || len(loaded.AgentProviders) == 0 || len(loaded.Agents) == 0 {
		t.Fatalf("unexpected defaults: %+v", loaded)
	}
	reloaded, err := Load(path)
	if err != nil {
		t.Fatal(err)
	}
	if len(reloaded.Agents) != len(loaded.Agents) || reloaded.Agents[0].Name != loaded.Agents[0].Name {
		t.Fatalf("config was not persisted: %+v", reloaded)
	}
	if reloaded.Agents[0].Name != "Codex" {
		t.Fatalf("default agent lost its name: %+v", reloaded.Agents[0])
	}
}

func TestLoadFillsOmittedMagpieDefaults(t *testing.T) {
	path := filepath.Join(t.TempDir(), "config.json")
	if err := os.WriteFile(path, []byte(`{"version":1,"agentProviders":[],"agents":[]}`), 0o600); err != nil {
		t.Fatal(err)
	}
	loaded, err := Load(path)
	if err != nil {
		t.Fatal(err)
	}
	if loaded.Magpie.ServerURL != "http://127.0.0.1:3425" || loaded.Magpie.RefreshIntervalSeconds != 60 || loaded.Magpie.Enabled {
		t.Fatalf("Magpie defaults = %+v", loaded.Magpie)
	}
}

func TestMagpieConfigValidation(t *testing.T) {
	settings := Defaults().Magpie
	for _, value := range []string{
		"file:///tmp/quota", "http://192.0.2.1", "http://localhost:3425",
		"http://alice:secret@127.0.0.1", "http://127.0.0.1:65536", "http://127.0.0.1:0",
		"http://127.0.0.1/private", "http://127.0.0.1/?token=secret", "http://127.0.0.1/#secret",
	} {
		settings.ServerURL = value
		if _, err := settings.QuotaURL(); err == nil {
			t.Errorf("accepted invalid URL %q", value)
		}
	}
	settings.ServerURL = "http://[::1]:3425/"
	if endpoint, err := settings.QuotaURL(); err != nil || endpoint != "http://[::1]:3425/v1/magpie/quotas?kept=1" {
		t.Fatalf("quota endpoint = %q, %v", endpoint, err)
	}
	settings.RefreshIntervalSeconds = 1
	if _, err := settings.QuotaURL(); err == nil {
		t.Fatal("invalid interval accepted")
	}
}

func TestLoadRejectsRemovedConfigFields(t *testing.T) {
	path := filepath.Join(t.TempDir(), "config.json")
	legacy := `{"version":1,"agentProviders":[],"agents":[{"id":"agent-a","name":"Agent A","providerId":"p"}]}`
	if err := os.WriteFile(path, []byte(legacy), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := Load(path); err == nil || !strings.Contains(err.Error(), "id") {
		t.Fatalf("expected removed agent id field to be rejected, got %v", err)
	}
}

func TestSetProviderCommandReplacesOnlyTheCommand(t *testing.T) {
	executable := filepath.Join(t.TempDir(), "kimi-custom")
	if err := os.WriteFile(executable, []byte("#!/bin/sh\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	cfg := Config{
		Version: 1,
		AgentProviders: []Provider{
			{ID: "codex", Name: "Codex app-server", Type: "codex"},
			{ID: "kimi", Name: "Kimi Code", Type: "kimi", Command: "/opt/kimi/bin/kimi"},
		},
		Agents: []Agent{{Name: "Kimi K3", ProviderID: "kimi", Options: map[string]string{"model": "k3"}}},
	}
	next, provider, err := cfg.SetProviderCommand("kimi", executable)
	if err != nil {
		t.Fatal(err)
	}
	if provider.Command != executable || provider.Name != "Kimi Code" {
		t.Fatalf("command update did not preserve the provider: %+v", provider)
	}
	// Clearing the command restores automatic detection.
	restored, provider, err := next.SetProviderCommand("kimi", "")
	if err != nil {
		t.Fatal(err)
	}
	if provider.Command != "" {
		t.Fatalf("clearing the command failed: %+v", provider)
	}
	if len(restored.AgentProviders) != 2 || restored.AgentProviders[0].ID != "codex" {
		t.Fatalf("provider order changed: %+v", restored.AgentProviders)
	}
	if restored.Agents[0].Options["model"] != "k3" {
		t.Fatalf("agents were altered: %+v", restored.Agents)
	}
	// The input config is never mutated.
	if cfg.AgentProviders[1].Command != "/opt/kimi/bin/kimi" {
		t.Fatal("SetProviderCommand mutated its input")
	}
}

func TestSetProviderCommandRejectsInvalidExecutable(t *testing.T) {
	cfg := Defaults()
	missing := filepath.Join(t.TempDir(), "missing-kimi")
	if _, _, err := cfg.SetProviderCommand("kimi", missing); err == nil || !strings.Contains(err.Error(), "not found") {
		t.Fatalf("expected an executable resolution error, got %v", err)
	}
	directory := t.TempDir()
	if _, _, err := cfg.SetProviderCommand("kimi", directory); err == nil {
		t.Fatal("expected an error for a directory path")
	}
}

func TestSetProviderCommandCopiesEnvironment(t *testing.T) {
	cfg := Config{
		Version:        1,
		AgentProviders: []Provider{{ID: "codex", Name: "Codex app-server", Type: "codex"}, {ID: "kimi", Name: "Kimi Code", Type: "kimi"}},
		Agents:         []Agent{{Name: "Kimi K3", ProviderID: "kimi", Options: map[string]string{"model": "k3"}, Environment: map[string]string{"FOO": "bar"}}},
	}
	next, _, err := cfg.SetProviderCommand("kimi", "")
	if err != nil {
		t.Fatal(err)
	}
	if next.Agents[0].Environment["FOO"] != "bar" {
		t.Fatalf("command update lost agent environment: %+v", next.Agents[0])
	}
	next.Agents[0].Environment["FOO"] = "mutated"
	if cfg.Agents[0].Environment["FOO"] != "bar" {
		t.Fatal("SetProviderCommand mutated the input agent environment")
	}
}

func TestSetProviderCommandAppendsBuiltinDefault(t *testing.T) {
	cfg := Config{
		Version:        1,
		AgentProviders: []Provider{{ID: "codex", Name: "Codex app-server", Type: "codex"}},
	}
	next, provider, err := cfg.SetProviderCommand("pi", "")
	if err != nil {
		t.Fatal(err)
	}
	if provider.ID != "pi" || provider.Name != "Pi Coding Agent" || provider.Type != "pi" || provider.Command != "" {
		t.Fatalf("unexpected default provider: %+v", provider)
	}
	if err := next.Validate(); err != nil {
		t.Fatalf("config with appended default is invalid: %v", err)
	}
}

func TestSetProviderCommandRejectsUnknownProvider(t *testing.T) {
	cfg := Defaults()
	if _, _, err := cfg.SetProviderCommand("ghost", ""); err == nil {
		t.Fatal("expected an error for an unknown provider")
	}
}

func TestDefaultsCoverBuiltinProviders(t *testing.T) {
	defaults := Defaults()
	builtin := BuiltinProviders()
	if len(defaults.AgentProviders) != len(builtin) {
		t.Fatalf("defaults = %+v, want the built-in providers", defaults.AgentProviders)
	}
	for i, provider := range builtin {
		if defaults.AgentProviders[i].ID != provider.ID {
			t.Fatalf("unexpected default at %d: %+v", i, defaults.AgentProviders[i])
		}
	}
}

func TestLoadMigratesAntigravityDisplayName(t *testing.T) {
	for _, name := range []string{"AGY", "My CLI"} {
		t.Run(name, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "config.json")
			data := `{"version":1,"agentProviders":[{"id":"agy","name":"` + name + `","type":"agy","command":"/custom/agy"}]}`
			if err := os.WriteFile(path, []byte(data), 0600); err != nil {
				t.Fatal(err)
			}
			cfg, err := Load(path)
			if err != nil {
				t.Fatal(err)
			}
			want := Provider{ID: "agy", Type: "agy", Name: name, Command: "/custom/agy"}
			if name == "AGY" {
				want.Name = "Antigravity"
			}
			if len(cfg.AgentProviders) != 1 || cfg.AgentProviders[0] != want {
				t.Fatalf("got %+v, want [%+v]", cfg.AgentProviders, want)
			}
		})
	}
}

func TestLegacyConfigDetectsAGY(t *testing.T) {
	root := t.TempDir()
	t.Setenv("HOME", root)
	t.Setenv("PATH", root)
	t.Setenv("AGENTHUB_AGY_CLI", "")
	bin := filepath.Join(root, ".local", "bin")
	if err := os.MkdirAll(bin, 0700); err != nil {
		t.Fatal(err)
	}
	executable := filepath.Join(bin, "agy")
	if err := os.WriteFile(executable, []byte("#!/bin/sh\n"), 0700); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(root, "config.json")
	old := `{"version":1,"agentProviders":[{"id":"pi","type":"pi"}],"agents":[{"name":"Existing","providerId":"pi"}]}`
	if err := os.WriteFile(path, []byte(old), 0600); err != nil {
		t.Fatal(err)
	}
	cfg, err := Load(path)
	if err != nil {
		t.Fatal(err)
	}
	if len(cfg.Agents) != 1 || cfg.Agents[0].ProviderID != "pi" {
		t.Fatalf("unexpected agents: %+v", cfg.Agents)
	}
	if probes := cfg.Probes(); len(probes) != 2 || probes[0].ProviderID != "agy" || probes[0].Command != executable || !probes[0].Available {
		t.Fatalf("unexpected probes: %+v", probes)
	}
	t.Setenv("AGENTHUB_AGY_CLI", filepath.Join(root, "missing"))
	if cfg.Probes()[0].Available {
		t.Fatal("ignored AGENTHUB_AGY_CLI executable override")
	}
}

// Duplicate names (case-insensitive, whitespace-normalized) are rejected.
func TestLoadRejectsDuplicateAgentNames(t *testing.T) {
	path := filepath.Join(t.TempDir(), "config.json")
	legacy := `{
		"version": 1,
		"agentProviders": [{"id": "p", "name": "Pi", "type": "pi"}],
		"agents": [
			{"name": "Codex", "providerId": "p"},
			{"name": " codex ", "providerId": "p"}
		]
	}`
	if err := os.WriteFile(path, []byte(legacy), 0o600); err != nil {
		t.Fatal(err)
	}
	_, err := Load(path)
	if err == nil || !strings.Contains(err.Error(), "duplicate agent name") {
		t.Fatalf("expected a duplicate name error, got %v", err)
	}
	data, readErr := os.ReadFile(path)
	if readErr != nil || string(data) != legacy {
		t.Fatalf("failed migration must leave the original file untouched: %v", readErr)
	}
}

func TestDetectRenames(t *testing.T) {
	providers := []Provider{{ID: "p", Type: "pi"}}
	oldConfig := Config{Version: 1, AgentProviders: providers, Agents: []Agent{
		{Name: "Codex", ProviderID: "p", Options: map[string]string{"model": "m"}},
		{Name: "Kimi", ProviderID: "p"},
	}}
	// A single identical-except-name agent is an unambiguous rename.
	renamed := Config{Version: 1, AgentProviders: providers, Agents: []Agent{
		{Name: "Codex X", ProviderID: "p", Options: map[string]string{"model": "m"}},
		{Name: "Kimi", ProviderID: "p"},
	}}
	renames, err := DetectRenames(oldConfig, renamed)
	if err != nil || len(renames) != 1 || renames["Codex"] != "Codex X" {
		t.Fatalf("unexpected renames: %+v %v", renames, err)
	}

	// Deletion (no identical new agent) is not a rename.
	deleted := Config{Version: 1, AgentProviders: providers, Agents: []Agent{{Name: "Kimi", ProviderID: "p"}}}
	renames, err = DetectRenames(oldConfig, deleted)
	if err != nil || len(renames) != 0 {
		t.Fatalf("deletion must not be a rename: %+v %v", renames, err)
	}

	// Several identical candidates make the rename ambiguous.
	ambiguous := Config{Version: 1, AgentProviders: providers, Agents: []Agent{
		{Name: "Codex X", ProviderID: "p", Options: map[string]string{"model": "m"}},
		{Name: "Codex Y", ProviderID: "p", Options: map[string]string{"model": "m"}},
		{Name: "Kimi", ProviderID: "p"},
	}}
	if _, err := DetectRenames(oldConfig, ambiguous); err == nil || !strings.Contains(err.Error(), "ambiguous") {
		t.Fatalf("expected an ambiguity error, got %v", err)
	}

	// A case-only change keeps the same normalized name and is not a rename.
	recased := Config{Version: 1, AgentProviders: providers, Agents: []Agent{
		{Name: "codex", ProviderID: "p", Options: map[string]string{"model": "m"}},
		{Name: "Kimi", ProviderID: "p"},
	}}
	renames, err = DetectRenames(oldConfig, recased)
	if err != nil || len(renames) != 0 {
		t.Fatalf("recasing must not be a rename: %+v %v", renames, err)
	}

	// An environment change with otherwise identical options is a config
	// change, not a rename.
	envChanged := Config{Version: 1, AgentProviders: providers, Agents: []Agent{
		{Name: "Codex X", ProviderID: "p", Options: map[string]string{"model": "m"}, Environment: map[string]string{"FOO": "bar"}},
		{Name: "Kimi", ProviderID: "p"},
	}}
	renames, err = DetectRenames(oldConfig, envChanged)
	if err != nil || len(renames) != 0 {
		t.Fatalf("environment-only change must not be a rename: %+v %v", renames, err)
	}
}

func TestLoadRejectsRetiredProviderEnabled(t *testing.T) {
	path := filepath.Join(t.TempDir(), "config.json")
	legacy := `{"version":1,"agentProviders":[{"id":"pi","name":"Pi Coding Agent","type":"pi","enabled":false}],"agents":[{"name":"Pi","providerId":"pi"}]}`
	if err := os.WriteFile(path, []byte(legacy), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := Load(path); err == nil || !strings.Contains(err.Error(), `unknown field "enabled"`) {
		t.Fatalf("expected retired provider field to be rejected, got %v", err)
	}
}
