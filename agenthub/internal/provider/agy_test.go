package provider

import (
	"bufio"
	"encoding/json"
	"fmt"
	"os"
	"slices"
	"testing"
	"time"

	"github.com/disksing/pua/agenthub/internal/config"
)

func runAGYHelper(scanner *bufio.Scanner) {
	var first, last json.RawMessage
	for scanner.Scan() {
		var request struct {
			ID     json.RawMessage
			Method string
			Params struct {
				SessionID string `json:"sessionId"`
				ModelID   string `json:"modelId"`
				ConfigID  string `json:"configId"`
				Value     string
				Prompt    []struct{ Type, Text string }
			}
		}
		if err := json.Unmarshal(scanner.Bytes(), &request); err != nil {
			panic(err)
		}
		result := `{}`
		switch request.Method {
		case "initialize":
			result = `{"protocolVersion":1}`
		case "session/new":
			result = `{"sessionId":"test","configOptions":[{"id":"model","category":"model","currentValue":"base"},{"id":"mode","category":"mode","currentValue":"auto"}]}`
		case "session/set_model":
			if request.Params.ModelID != "base-high" || request.Params.SessionID != "test" {
				panic("wrong model selection")
			}
		case "session/set_config_option":
			if request.Params.ConfigID != "mode" || request.Params.Value != "auto" {
				panic("wrong mode selection")
			}
		case "session/prompt":
			if request.Params.SessionID != "test" || len(request.Params.Prompt) != 1 || request.Params.Prompt[0].Type != "text" {
				panic("invalid prompt")
			}
			switch request.Params.Prompt[0].Text {
			case "opener":
				first = request.ID
				continue
			case "steer":
				if first == nil {
					panic("steer arrived before opener")
				}
				last = request.ID
				switch os.Getenv("AGY_TEST_REPLY_ORDER") {
				case "steer-error":
					fmt.Printf(`{"jsonrpc":"2.0","id":%s,"error":{"code":-1,"message":"steer rejected"}}`+"\n", last)
					last = first
					continue
				case "steer-first":
					first, last = last, first
				}
				request.ID = first
				result = `{"stopReason":"end_turn"}`
			default:
				panic("unexpected prompt text")
			}
		case "session/cancel":
			request.ID = last
			result = `{"stopReason":"end_turn"}`
		default:
			panic(request.Method)
		}
		fmt.Printf(`{"jsonrpc":"2.0","id":%s,"result":%s}`+"\n", request.ID, result)
		if request.Method == "session/prompt" {
			fmt.Println(`{"jsonrpc":"2.0","method":"session/update","params":{"update":{"sessionUpdate":"agent_message_chunk","content":{"text":"still active"}}}}`)
		}
	}
}

func TestACPSkipPermissionsArgs(t *testing.T) {
	for _, tc := range []struct {
		provider string
		setting  string
		want     []string
	}{
		{"agy", "", []string{"acp"}},
		{"agy", "false", []string{"acp"}},
		{"agy", "true", []string{"acp", "--dangerously-skip-permissions"}},
		{"agy", "yes", []string{"acp"}},
		{"kimi", "true", []string{"acp"}},
		{"opencode", "true", []string{"acp"}},
	} {
		options := Options{Provider: config.Provider{Type: tc.provider}}
		if tc.setting != "" {
			options.Agent.Options = map[string]string{config.AGYSkipPermissionsOption: tc.setting}
		}
		if got := newACP("test", options).rpc.args; !slices.Equal(got, tc.want) {
			t.Errorf("%s (%q): args = %v, want %v", tc.provider, tc.setting, got, tc.want)
		}
	}
}

func TestAGYOverlappingPrompts(t *testing.T) {
	for _, order := range []string{"opener-first", "steer-first", "steer-error"} {
		t.Run(order, func(t *testing.T) {
			t.Setenv("AGY_TEST_REPLY_ORDER", order)
			events := make(chan Event, 10)
			adapter, err := New(Options{
				Cwd: t.TempDir(), Provider: config.Provider{Type: "agy", Command: helperCLI(t, "agy")},
				Agent: config.Agent{Options: map[string]string{"model": "base-high", "mode": "auto", config.AGYSkipPermissionsOption: "true"}},
				Hooks: Hooks{Event: func(event Event) { events <- event }},
			})
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { adapter.Close() })
			if err := adapter.Start(""); err != nil {
				t.Fatal(err)
			}
			if err := adapter.Prompt("opener", false); err != nil {
				t.Fatal(err)
			}
			if err := adapter.Prompt("steer", true); err != nil {
				t.Fatal(err)
			}
			select {
			case event := <-events:
				if event.TurnDone || event.TurnFailed || (order == "steer-error") != (event.Type == "provider.error") {
					t.Fatalf("first response produced %+v", event)
				}
			case <-time.After(5 * time.Second):
				t.Fatal("missing intermediate response")
			}
			select {
			case event := <-events:
				t.Fatalf("unexpected intermediate event %+v", event)
			case <-time.After(30 * time.Millisecond):
			}
			if err := adapter.Interrupt(); err != nil {
				t.Fatal(err)
			}
			select {
			case event := <-events:
				if !event.TurnDone || event.TurnFailed {
					t.Fatalf("terminal response produced %+v", event)
				}
			case <-time.After(5 * time.Second):
				t.Fatal("missing terminal response")
			}
		})
	}
}

func TestOtherACPProvidersRejectSteer(t *testing.T) {
	for _, name := range []string{"kimi", "opencode"} {
		adapter := newACP("", Options{Provider: config.Provider{Type: name}})
		adapter.sessionID = "ready"
		if err := adapter.Prompt("steer", true); err == nil {
			t.Fatalf("%s accepted steer", name)
		}
	}
}
