package serve

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/disksing/pua/internal/app"
)

func outputTestFixture(t *testing.T, intercept func(http.ResponseWriter, *http.Request) bool) (*agentManager, serveWorkspace, *runtimeFakeAgentHub, *agentHubClient) {
	t.Helper()
	fake := newRuntimeFakeAgentHub()
	fake.enforceMessageIDs, fake.materializeTurns = true, true
	hub := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		if intercept != nil && intercept(writer, request) {
			return
		}
		fake.ServeHTTP(writer, request)
	}))
	t.Cleanup(hub.Close)
	manager, workspace, _ := newRuntimeTestManager(t, hub.URL)
	manager.now = time.Now
	ws, err := app.OpenWorkspace(workspace.Path)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = ws.RegisterUser("reader"); err != nil {
		t.Fatal(err)
	}
	mustChatOK(t, chatCall(t, manager, workspace, "project1.task1", "reader", "open", chatRequest{}, false))
	_, client, err := manager.agentHubRuntimeConfig()
	if err != nil {
		t.Fatal(err)
	}
	return manager, workspace, fake, client
}

func startOutputTestLoop(t *testing.T, manager *agentManager) context.CancelFunc {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	manager.runBackground(func() { manager.runTurnOutputLoop(ctx) })
	t.Cleanup(func() {
		cancel()
		manager.waitBackground()
	})
	return cancel
}

func outputTestDone(t *testing.T, workspace serveWorkspace, resource, work string) bool {
	t.Helper()
	file, err := loadTurnWork(workspace.Path, resource)
	if err != nil {
		t.Fatal(err)
	}
	return file.find(work) != nil && file.find(work).OutputDone
}

func TestTurnOutputPublishesWhileColdAuditIsBlocked(t *testing.T) {
	var blockNextList atomic.Bool
	reached, release := make(chan struct{}), make(chan struct{})
	var releaseOnce sync.Once
	manager, workspace, fake, client := outputTestFixture(t, func(writer http.ResponseWriter, request *http.Request) bool {
		if request.URL.Path == "/v1/sessions" && request.Method == http.MethodGet && blockNextList.CompareAndSwap(true, false) {
			close(reached)
			<-release
		}
		return false
	})
	message := queueWorkflowUser(t, manager, workspace, "cold-output", "Do some work")
	reconcileWorkflow(t, manager, workspace, client)
	work := *workFile(t, workspace).find(message.ID)
	manager.activePollInterval = time.Hour
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(func() {
		releaseOnce.Do(func() { close(release) })
		cancel()
		manager.waitBackground()
	})
	blockNextList.Store(true)
	manager.startAgentHubPoller(ctx)
	select {
	case <-reached:
	case <-time.After(5 * time.Second):
		t.Fatal("cold audit did not reach the barrier")
	}
	closeWorkflowTurn(fake, work, "completed", "Published without waiting for the audit")
	manager.requestTurnOutput(workspace, "project1.task1")
	waitForRuntimeTest(t, func() bool {
		return outputTestDone(t, workspace, "project1.task1", message.ID)
	})
	chat, err := workflowChat(manager, workspace)
	if err != nil || len(chat.Messages) != 2 || chat.Messages[1].Text != "Published without waiting for the audit" {
		t.Fatalf("final reply missing or duplicated: %+v, %v", chat.Messages, err)
	}
	if observed := workFile(t, workspace).find(message.ID); observed.TerminalObservedAt == "" || observed.LastPublishedAt == "" {
		t.Fatalf("missing output timing: %+v", observed)
	}
}

func TestTerminalMailboxLatencyDuringColdAudit(t *testing.T) {
	const samples = 20
	const resource = "project1.task1"
	reached, release := make(chan struct{}), make(chan struct{})
	var blockList atomic.Bool
	manager, workspace, fake, _ := outputTestFixture(t, func(_ http.ResponseWriter, request *http.Request) bool {
		if request.Method == http.MethodGet && request.URL.Path == "/v1/sessions" && blockList.CompareAndSwap(true, false) {
			close(reached)
			<-release
		}
		return false
	})
	testWorkspace, err := app.OpenWorkspace(workspace.Path)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := testWorkspace.SetGenerationPolicy(app.GenerationPolicy{MaxTurns: samples + 2, BudgetEnabled: true, MaxInactivityMinutes: 1440}); err != nil {
		t.Fatal(err)
	}
	first := acceptTestResourceMessage(t, manager, workspace, resource, "internal work", resourceMessageModeEnqueue, nil)
	active := *workFile(t, workspace).find(first.ID)
	if active.Context.ChatVisible {
		t.Fatal("internal opener has a shared audience")
	}
	var queued []resourceMailboxMessage
	for index := range samples {
		queued = append(queued, queueWorkflowUser(t, manager, workspace, fmt.Sprintf("latency-%02d", index), "queued question"))
	}
	type delivery struct {
		id string
		at time.Time
	}
	posts := make(chan delivery, 2*samples)
	fake.mu.Lock()
	fake.messageHook = func(_ string, message agentHubInboundMessage) {
		if !message.Steer {
			posts <- delivery{message.MessageID, time.Now()}
		}
	}
	fake.mu.Unlock()
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(func() {
		cancel()
		close(release)
		manager.waitBackground()
	})
	blockList.Store(true)
	manager.runBackground(func() { manager.runColdAuditLoop(ctx) })
	select {
	case <-reached:
	case <-time.After(5 * time.Second):
		t.Fatal("cold audit did not reach the barrier")
	}
	manager.runBackground(func() { manager.runChatInputLoop(ctx) })
	waitForRuntimeTest(t, func() bool {
		manager.chatInputMu.Lock()
		defer manager.chatInputMu.Unlock()
		return len(manager.chatInputTargets) == 0
	})
	manager.runBackground(func() { manager.runTurnOutputLoop(ctx) })
	var latencies []time.Duration
	for _, next := range queued {
		start := time.Now()
		closeWorkflowTurn(fake, active, "completed", "done")
		select {
		case post := <-posts:
			if post.id != next.ID {
				t.Fatalf("received %s, want %s", post.id, next.ID)
			}
			latencies = append(latencies, post.at.Sub(start))
		case <-time.After(4 * time.Second):
			t.Fatalf("no POST for %s while audit was blocked", next.ID)
		}
		if err := manager.withResourceController(ctx, workspace, resource, func() error {
			file, err := loadTurnWork(workspace.Path, resource)
			if err != nil {
				return err
			}
			work := file.find(next.ID)
			if work == nil || work.TurnID == "" || work.SessionID != active.SessionID || !work.Context.ChatVisible || work.Context.OpenerType != "user_chat_input" {
				return fmt.Errorf("invalid queued work %+v", work)
			}
			active = *work
			return nil
		}); err != nil {
			t.Fatal(err)
		}
	}
	fake.mu.Lock()
	count := len(fake.turns[active.SessionID])
	fake.mu.Unlock()
	if count != samples+1 {
		t.Fatalf("got %d turns for %d inputs", count, samples+1)
	}
	slices.Sort(latencies)
	p95 := latencies[(95*samples+99)/100-1]
	t.Logf("terminal to POST, n=%d p95=%s max=%s", samples, p95, latencies[samples-1])
	if p95 >= 2*time.Second {
		t.Fatal("terminal to POST p95 reached two seconds")
	}
}

func TestTerminalMailboxDeliversNotificationThenResumesOriginalAudience(t *testing.T) {
	manager, workspace, fake, _ := outputTestFixture(t, nil)
	input := acceptTestResourceMessage(t, manager, workspace, "project1.task1", "internal request", resourceMessageModeEnqueue, nil)
	workCommand(t, manager, workspace, turnWorkCommand{Action: "switch", WorkID: input.ID, Text: "status update"})
	parent := *workFile(t, workspace).find(input.ID)
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(func() {
		cancel()
		manager.waitBackground()
	})
	closeWorkflowTurn(fake, parent, "completed", "internal checkpoint")
	manager.runBackground(func() { manager.runTurnOutputLoop(ctx) })
	manager.runBackground(func() { manager.runChatInputLoop(ctx) })
	waitForWork := func(id string) turnWork {
		t.Helper()
		var result turnWork
		waitForRuntimeTest(t, func() bool {
			work := workFile(t, workspace).find(id)
			if work == nil || work.TurnID == "" {
				return false
			}
			result = *work
			return true
		})
		return result
	}
	child := waitForWork(parent.Notification.ID)
	if child.ParentID != parent.ID || !child.Context.ChatVisible || child.Context.OpenerType != "chat_notification" {
		t.Fatalf("notification lost audience or parent: %+v", child)
	}
	closeWorkflowTurn(fake, child, "completed", "shared reply")
	resumed := waitForWork("resume-" + chatID(parent.ID, child.ID))
	if resumed.Context.ChatVisible || resumed.Context.OpenerRole != "agent" || resumed.TurnID == parent.TurnID {
		t.Fatalf("resume lost original opener: %+v", resumed)
	}
	fake.mu.Lock()
	defer fake.mu.Unlock()
	if !slices.Equal(fake.messageIDs, []string{input.ID, child.ID, resumed.ID}) {
		t.Fatalf("unexpected delivery sequence: %v", fake.messageIDs)
	}
}

func TestTurnOutputSlowResourceDoesNotBlockAnotherAndRequestsCoalesce(t *testing.T) {
	manager, workspace, fake, client := outputTestFixture(t, nil)
	first := queueWorkflowUser(t, manager, workspace, "slow-output", "First request")
	reconcileWorkflow(t, manager, workspace, client)
	firstWork := *workFile(t, workspace).find(first.ID)
	ws, _ := app.OpenWorkspace(workspace.Path)
	if _, err := ws.CreateTask(app.CreateTaskInput{ProjectID: "project1", Title: "Another task", Slug: "another"}); err != nil {
		t.Fatal(err)
	}
	resource := "project1.task2"
	mustChatOK(t, chatCall(t, manager, workspace, resource, "reader", "open", chatRequest{}, false))
	mustChatOK(t, chatCall(t, manager, workspace, resource, "reader", "messages", chatRequest{ID: "independent", Text: "Second request"}, false))
	if err := manager.reconcileWorkspaceChats(context.Background(), workspace); err != nil {
		t.Fatal(err)
	}
	if err := manager.withResourceController(context.Background(), workspace, resource, func() error {
		return manager.reconcileResourceMailboxLocked(context.Background(), workspace, resource)
	}); err != nil {
		t.Fatal(err)
	}
	secondFile, err := loadTurnWork(workspace.Path, resource)
	if err != nil || len(secondFile.Works) != 1 {
		t.Fatalf("second work missing: %+v, %v", secondFile, err)
	}
	second := secondFile.Works[0]
	closeWorkflowTurn(fake, firstWork, "completed", "Slow resource reply")
	closeWorkflowTurn(fake, second, "completed", "Independent reply")
	reached, release := make(chan struct{}), make(chan struct{})
	var releaseOnce sync.Once
	controller, err := manager.controllerForResource(workspace, "project1.task1")
	if err != nil {
		t.Fatal(err)
	}
	controller.enqueue(context.Background(), func() error {
		close(reached)
		<-release
		return nil
	})
	<-reached
	t.Cleanup(func() { releaseOnce.Do(func() { close(release) }) })
	manager.activePollInterval = 10 * time.Millisecond
	startOutputTestLoop(t, manager)
	t.Cleanup(func() { releaseOnce.Do(func() { close(release) }) })
	for range 100 {
		manager.requestTurnOutput(workspace, "project1.task1")
	}
	waitForRuntimeTest(t, func() bool { return outputTestDone(t, workspace, resource, second.ID) })
	if outputTestDone(t, workspace, "project1.task1", first.ID) {
		t.Fatal("blocked resource unexpectedly completed")
	}
	controller.mu.Lock()
	queued := len(controller.jobs)
	controller.mu.Unlock()
	if queued != 1 {
		t.Fatalf("repeated output requests queued %d jobs, want one", queued)
	}
	releaseOnce.Do(func() { close(release) })
	waitForRuntimeTest(t, func() bool { return outputTestDone(t, workspace, "project1.task1", first.ID) })
	chat, err := workflowChat(manager, workspace)
	if err != nil || len(chat.Messages) != 2 {
		t.Fatalf("coalesced requests duplicated output: %+v, %v", chat.Messages, err)
	}
}

func TestTurnOutputRestartRecoversWithoutRuntimeOrColdAudit(t *testing.T) {
	manager, workspace, fake, client := outputTestFixture(t, nil)
	message := queueWorkflowUser(t, manager, workspace, "restart-output", "Do some work")
	reconcileWorkflow(t, manager, workspace, client)
	work := *workFile(t, workspace).find(message.ID)
	closeWorkflowTurn(fake, work, "completed", "Recovered after restart")
	manager.waitBackground()
	manager = newAgentManager(manager.server)
	manager.server.agents = manager
	badPath := filepath.Join(filepath.Dir(turnWorkPath(workspace.Path, "project1.task1")), "000-broken.json")
	if err := os.WriteFile(badPath, []byte("{"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := manager.recoverTurnOutputTargets(context.Background()); err == nil {
		t.Fatal("invalid record was not reported")
	}
	listCalls := runtimeFakeListCalls(fake)
	startOutputTestLoop(t, manager)
	waitForRuntimeTest(t, func() bool { return outputTestDone(t, workspace, "project1.task1", message.ID) })
	if len(manager.runtimeSnapshots()) != 0 || runtimeFakeListCalls(fake) != listCalls {
		t.Fatal("output recovery depended on session-list polling or a runtime")
	}
	chat, err := workflowChat(manager, workspace)
	if err != nil || len(chat.Messages) != 2 || chat.Messages[1].Text != "Recovered after restart" {
		t.Fatalf("recovered reply missing or duplicated: %+v, %v", chat.Messages, err)
	}
}

func TestTurnOutputKeepsChatAudienceAndEpoch(t *testing.T) {
	for _, scenario := range []string{"internal", "closed", "reopened", "archived"} {
		t.Run(scenario, func(t *testing.T) {
			manager, workspace, fake, client := outputTestFixture(t, nil)
			var work turnWork
			if scenario == "internal" {
				message := acceptTestResourceMessage(t, manager, workspace, "project1.task1", "Internal request", resourceMessageModeEnqueue, nil)
				work = *workFile(t, workspace).find(message.ID)
			} else {
				message := queueWorkflowUser(t, manager, workspace, "audience-output", "User request")
				reconcileWorkflow(t, manager, workspace, client)
				work = *workFile(t, workspace).find(message.ID)
			}
			closeWorkflowTurn(fake, work, "completed", "Must stay in execution history")
			switch scenario {
			case "closed", "reopened":
				mustChatOK(t, chatCall(t, manager, workspace, "project1.task1", "reader", "close", chatRequest{}, false))
				if scenario == "reopened" {
					mustChatOK(t, chatCall(t, manager, workspace, "project1.task1", "reader", "open", chatRequest{}, false))
				}
			case "archived":
				ws, _ := app.OpenWorkspace(workspace.Path)
				if _, err := ws.ArchiveResource("project1.task1"); err != nil {
					t.Fatal(err)
				}
			}
			startOutputTestLoop(t, manager)
			waitForRuntimeTest(t, func() bool { return outputTestDone(t, workspace, "project1.task1", work.ID) })
			chat, err := workflowChat(manager, workspace)
			if err != nil {
				t.Fatal(err)
			}
			want := scenario == "closed" || scenario == "reopened"
			found := false
			for _, message := range chat.Messages {
				found = found || message.Role == "agent"
			}
			if found != want {
				t.Fatalf("chat visibility in %s = %t, want %t", scenario, found, want)
			}
		})
	}
}

func TestTurnOutputCompletionWakesStableLoopAndSealsProgress(t *testing.T) {
	manager, workspace, fake, client := outputTestFixture(t, nil)
	message := queueWorkflowUser(t, manager, workspace, "terminal-wake", "Do some work")
	reconcileWorkflow(t, manager, workspace, client)
	work := *workFile(t, workspace).find(message.ID)
	fake.mu.Lock()
	turn := fake.turns[work.SessionID][work.TurnID]
	turn.Items = append(turn.Items,
		agentHubTurnItem{Type: "activity", Text: "Private reasoning"},
		agentHubTurnItem{Type: "message", Role: "assistant", Text: "Progress", StartEventID: 5, Complete: true},
		agentHubTurnItem{Type: "message", Role: "assistant", Text: "Unsealed final", StartEventID: 10})
	fake.turns[work.SessionID][work.TurnID] = turn
	fake.mu.Unlock()
	manager.activePollInterval = time.Hour
	startOutputTestLoop(t, manager)
	waitForRuntimeTest(t, func() bool {
		chat, err := workflowChat(manager, workspace)
		return err == nil && len(chat.Messages) == 2
	})
	chat, _ := workflowChat(manager, workspace)
	if chat.Messages[1].Text != "Progress" {
		t.Fatalf("unsealed or private output was published: %+v", chat.Messages)
	}
	fake.mu.Lock()
	turn = fake.turns[work.SessionID][work.TurnID]
	turn.Closed, turn.Status = true, "completed"
	turn.CompletedAt = time.Now().UTC().Format(time.RFC3339Nano)
	turn.Items[len(turn.Items)-1].Text = "Sealed final"
	fake.turns[work.SessionID][work.TurnID] = turn
	session := fake.sessions[work.SessionID]
	session.State, session.CurrentTurnID, session.LastEventID = "ready", "", 12
	fake.sessions[work.SessionID] = session
	fake.mu.Unlock()
	var runtime *agentRuntime
	for _, candidate := range manager.runtimeSnapshots() {
		if candidate.snapshotGeneration().AgentHubSessionID == work.SessionID {
			runtime = candidate
		}
	}
	if runtime == nil {
		t.Fatal("runtime missing")
	}
	if err := manager.withResourceController(context.Background(), workspace, "project1.task1", func() error {
		runtime.recordTurnCompletionHistory(session, []agentHubEvent{
			{ID: 11, Type: "message.assistant.delta", SessionID: work.SessionID, TurnID: work.TurnID, Data: json.RawMessage(`{"text":"Sealed final"}`)},
			{ID: 12, Type: "turn.completed", SessionID: work.SessionID, TurnID: work.TurnID, Time: turn.CompletedAt},
		}, 12)
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	waitForRuntimeTest(t, func() bool { return outputTestDone(t, workspace, "project1.task1", work.ID) })
	chat, _ = workflowChat(manager, workspace)
	if len(chat.Messages) != 3 || chat.Messages[2].Text != "Sealed final" {
		t.Fatalf("terminal wake lost or duplicated a text block: %+v", chat.Messages)
	}
}

func TestTurnOutputShutdownCancelsQueuedPublication(t *testing.T) {
	manager, workspace, fake, client := outputTestFixture(t, nil)
	message := queueWorkflowUser(t, manager, workspace, "shutdown-output", "Do some work")
	reconcileWorkflow(t, manager, workspace, client)
	work := *workFile(t, workspace).find(message.ID)
	closeWorkflowTurn(fake, work, "completed", "Do not publish after cancellation")
	controller, _ := manager.controllerForResource(workspace, "project1.task1")
	reached, release := make(chan struct{}), make(chan struct{})
	var releaseOnce sync.Once
	controller.enqueue(context.Background(), func() error {
		close(reached)
		<-release
		return nil
	})
	<-reached
	t.Cleanup(func() { releaseOnce.Do(func() { close(release) }) })
	cancel := startOutputTestLoop(t, manager)
	t.Cleanup(func() { releaseOnce.Do(func() { close(release) }) })
	waitForRuntimeTest(t, func() bool {
		controller.mu.Lock()
		defer controller.mu.Unlock()
		return len(controller.jobs) == 1
	})
	cancel()
	releaseOnce.Do(func() { close(release) })
	manager.waitBackground()
	if outputTestDone(t, workspace, "project1.task1", message.ID) {
		t.Fatal("canceled queued output was published")
	}
}

func TestTurnOutputRetriesTransientTurnQueryFailure(t *testing.T) {
	var failNext atomic.Bool
	var queries atomic.Int64
	manager, workspace, fake, client := outputTestFixture(t, func(writer http.ResponseWriter, request *http.Request) bool {
		if strings.Contains(request.URL.Path, "/turns/") {
			queries.Add(1)
			if failNext.CompareAndSwap(true, false) {
				http.Error(writer, "temporary Turn query failure", http.StatusServiceUnavailable)
				return true
			}
		}
		return false
	})
	message := queueWorkflowUser(t, manager, workspace, "retry-output", "Do some work")
	reconcileWorkflow(t, manager, workspace, client)
	work := *workFile(t, workspace).find(message.ID)
	closeWorkflowTurn(fake, work, "completed", "Recovered from a transient failure")
	failNext.Store(true)
	initialQueries := queries.Load()
	manager.activePollInterval = 10 * time.Millisecond
	startOutputTestLoop(t, manager)
	waitForRuntimeTest(t, func() bool { return outputTestDone(t, workspace, "project1.task1", message.ID) })
	if queries.Load()-initialQueries < 2 {
		t.Fatal("transient query failure was not retried")
	}
	observed := workFile(t, workspace).find(message.ID)
	if observed.LastError != "" || observed.ChatTextCount != 1 || len(observed.PublishedIDs) != 0 {
		t.Fatalf("query recovery left an error or duplicated output: %+v", observed)
	}
}
