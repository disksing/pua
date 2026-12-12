package serve

import (
	"context"
	"fmt"
	"net/http"
	"path"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func acceptedPreview(work turnWork, id string) turnAdvisory {
	return turnAdvisory{
		ID: id, Type: "queue_preview", State: "accepted", MessageID: "input-" + id,
		OriginWorkID: work.ID, OriginTurnID: work.TurnID, GenerationID: work.GenerationID,
		SessionID: work.SessionID, TurnID: work.TurnID, Input: &agentHubInboundMessage{MessageID: id},
	}
}

func TestTurnWorkReusesReadsWithinOneReconciliation(t *testing.T) {
	const resource = "project1.task1"
	var gets, posts atomic.Int64
	var failNext atomic.Bool
	manager, workspace, fake, client := outputTestFixture(t, func(writer http.ResponseWriter, request *http.Request) bool {
		if request.Method == http.MethodPost {
			posts.Add(1)
		}
		if !strings.Contains(request.URL.Path, "/turns/") {
			return false
		}
		gets.Add(1)
		if failNext.Swap(false) {
			http.Error(writer, "transient", http.StatusServiceUnavailable)
			return true
		}
		if strings.Contains(request.URL.Path, "/other-session/") || path.Base(request.URL.Path) == "other-turn" {
			writeRuntimeFakeJSON(writer, map[string]any{"turn": agentHubTurn{
				TurnID: path.Base(request.URL.Path), Closed: true, Status: "completed",
			}})
			return true
		}
		return false
	})
	message := queueWorkflowUser(t, manager, workspace, "read-reuse", "question")
	reconcileWorkflow(t, manager, workspace, client)
	manager.waitBackground()
	ctx := context.Background()
	gets.Store(0)
	posts.Store(0)
	run := func(queryCtx context.Context, want int64) turnWorkFile {
		t.Helper()
		if err := manager.withResourceController(ctx, workspace, resource, func() error {
			return manager.reconcileTurnWorkLocked(queryCtx, workspace, resource, client)
		}); err != nil {
			t.Fatal(err)
		}
		if got := gets.Swap(0); got != want {
			t.Fatalf("got %d Turn reads, want %d", got, want)
		}
		return workFile(t, workspace)
	}
	file := run(ctx, 1)
	work := *file.find(message.ID)
	for index := range 48 {
		file.Advisories = append(file.Advisories, acceptedPreview(work, fmt.Sprintf("preview-%d", index)))
	}
	if err := saveTurnWork(workspace.Path, resource, file); err != nil {
		t.Fatal(err)
	}
	file = run(ctx, 1)
	if !file.advisoryBarrier() || file.find(work.ID).OutputDone {
		t.Fatal("active Turn lost its barrier")
	}
	control := manager.currentTurnControl(ctx, workspace, resource, file)
	if gets.Swap(0) != 1 || control.WorkID != work.ID {
		t.Fatalf("control did not independently verify work: %+v", control)
	}
	expired, cancel := context.WithDeadline(ctx, time.Time{})
	defer cancel()
	file = run(expired, 0)
	if !file.advisoryBarrier() || file.find(work.ID).LastError == "" {
		t.Fatal("expired reconciliation lost pending work")
	}
	failNext.Store(true)
	file = run(ctx, 2)
	if file.Advisories[0].LastError == "" || file.find(work.ID).LastError != "" || !file.advisoryBarrier() {
		t.Fatal("transient failure was lost or shared")
	}
	for index := range 2 {
		file.Advisories[index].SessionID = "other-session"
		file.Advisories[index+2].TurnID = "other-turn"
		file.Advisories[index+2].OriginTurnID = "other-turn"
	}
	if err := saveTurnWork(workspace.Path, resource, file); err != nil {
		t.Fatal(err)
	}
	file = run(ctx, 3)
	for index, advisory := range file.Advisories {
		if (advisory.State == "completed") != (index < 4) {
			t.Fatalf("wrong Turn for advisory %d: %s", index, advisory.State)
		}
	}
	closeWorkflowTurn(fake, work, "completed", "answer")
	run(ctx, 1)
	manager, client = restartWorkflowManager(t, manager)
	file = run(ctx, 0)
	settled := file.find(work.ID)
	if file.advisoryBarrier() || !settled.OutputDone || settled.State != "completed" || settled.ChatTextCount != 1 || posts.Load() != 0 {
		t.Fatalf("unexpected replay: work=%+v posts=%d", settled, posts.Load())
	}
}

func TestTurnWorkRefreshesReadsAfterBinding(t *testing.T) {
	const resource = "project1.task1"
	for _, binding := range []string{"work", "advisory"} {
		t.Run(binding, func(t *testing.T) {
			var activeOnce atomic.Bool
			manager, workspace, fake, client := outputTestFixture(t, func(writer http.ResponseWriter, request *http.Request) bool {
				if strings.Contains(request.URL.Path, "/turns/") && activeOnce.Swap(false) {
					writeRuntimeFakeJSON(writer, map[string]any{"turn": agentHubTurn{TurnID: path.Base(request.URL.Path), Status: "active"}})
					return true
				}
				return false
			})
			message := queueWorkflowUser(t, manager, workspace, "binding", "question")
			reconcileWorkflow(t, manager, workspace, client)
			if binding == "advisory" {
				setAdvisoryProvider(fake, workFile(t, workspace).find(message.ID).SessionID, "pi")
				queueWorkflowUser(t, manager, workspace, "queued", "follow up")
				reconcileWorkflow(t, manager, workspace, client)
			}
			manager.waitBackground()
			file := workFile(t, workspace)
			work := file.find(message.ID)
			closeWorkflowTurn(fake, *work, "completed", "answer")
			preview := acceptedPreview(*work, "already-bound")
			if binding == "work" {
				work.TurnID = ""
			} else {
				if len(file.Advisories) != 1 || file.Advisories[0].State != "accepted" {
					t.Fatalf("missing accepted preview: %+v", file.Advisories)
				}
				file.Advisories[0].TurnID, file.Advisories[0].State = "", "unknown"
			}
			file.Advisories = append([]turnAdvisory{preview}, file.Advisories...)
			if err := saveTurnWork(workspace.Path, resource, file); err != nil {
				t.Fatal(err)
			}
			activeOnce.Store(true)
			if err := manager.reconcileTurnWorkLocked(context.Background(), workspace, resource, client); err != nil {
				t.Fatal(err)
			}
			file = workFile(t, workspace)
			if file.Advisories[0].State != "accepted" || !file.find(message.ID).OutputDone {
				t.Fatal("binding reused the pre-recovery snapshot")
			}
			if binding == "advisory" {
				recovered := file.Advisories[1]
				if recovered.State != "completed" || countSentInput(fake, recovered.ID) != 1 {
					t.Fatalf("unknown input not recovered exactly once: %+v", recovered)
				}
			}
		})
	}
}
