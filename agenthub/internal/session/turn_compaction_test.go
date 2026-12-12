package session

import (
	"bytes"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func verifyTurnReplay(test *testing.T, store *Store, id string) {
	test.Helper()
	state := store.sessions[id]
	events, err := readEventsRepairTail(store.eventsPathFor(state, id))
	checkStream(test, err)
	want := buildTurnSummaries(events)
	page, err := store.TurnsPage(id, 0, 0, true, len(want))
	checkStream(test, err)
	compare := func(actual, expected any) {
		test.Helper()
		got, err := json.Marshal(actual)
		checkStream(test, err)
		replayed, err := json.Marshal(expected)
		checkStream(test, err)
		if !bytes.Equal(got, replayed) {
			test.Fatalf("projection differs from replay: %.500s vs %.500s", got, replayed)
		}
	}
	compare(page.Turns, want)
	compare(page.Totals, turnTotals(want, state.session.CurrentTurnID, state.session.LastEventID))
	for position, turn := range want {
		got, err := store.Turn(id, turn.ID)
		checkStream(test, err)
		compare(got, turn)
		older, err := store.TurnsPage(id, 0, turn.FirstEventID, false, 1)
		checkStream(test, err)
		if position > 0 {
			compare(older.Turns, want[position-1:position])
		}
		newer, err := store.TurnsPage(id, turn.FirstEventID, 0, false, 1)
		checkStream(test, err)
		if position+1 < len(want) {
			compare(newer.Turns, want[position+1:position+2])
		}
	}
}

func TestTurnReadsRefreshOnlyChangedRanges(test *testing.T) {
	store, id, first := activeProjectionFixture(test)
	appendProjectionEvent(test, store, id, EventTurnCompleted, first, nil)
	appendProjectionEvent(test, store, id, "turn.started", "active", nil)
	verifyTurnReplay(test, store, id)
	before := store.Diagnostics()
	appendProjectionEvent(test, store, id, EventMessageInput, "pending", MessageInput{Text: "next"})
	appendProjectionEvent(test, store, id, streamDelta, "active", map[string]string{"text": "answer"})
	detail, err := store.Turn(id, "active")
	checkStream(test, err)
	if detail.FinalReplyPreview != "answer" || store.Diagnostics().TurnBuilds != before.TurnBuilds+1 {
		test.Fatal("detail did not read exactly one range")
	}
	detail.Items[0].Type = "changed"
	verifyTurnReplay(test, store, id)
	merged := appendProjectionEvent(test, store, id, streamDelta, "active", map[string]string{"text": "!"})
	if merged.ID != detail.LastEventID {
		test.Fatal("delta did not merge")
	}
	verifyTurnReplay(test, store, id)
	after := store.Diagnostics()
	if after.TurnBuilds != before.TurnBuilds+3 || after.TurnProjectionReads != before.TurnProjectionReads ||
		after.TurnProjectionWrites != before.TurnProjectionWrites || len(store.sessions[id].turnOffsets.dirty) != 2 {
		test.Fatalf("unexpected projection work: %+v -> %+v", before, after)
	}
	store.turnCache.remove(id)
	_, err = store.Turn(id, "active")
	checkStream(test, err)
	if store.Diagnostics().TurnProjectionReads != before.TurnProjectionReads {
		test.Fatal("evicted detail scanned projection")
	}
	before = store.Diagnostics()
	verifyTurnReplay(test, store, id)
	if store.Diagnostics().TurnBuilds != before.TurnBuilds+1 {
		test.Fatal("page rebuilt the already refreshed detail after eviction")
	}
	appendProjectionEvent(test, store, id, EventMessageDelivery, first, MessageDeliveryEventData{State: MessageDeliveryAccepted})
	verifyTurnReplay(test, store, id)
	reopened, err := Open(store.Root())
	checkStream(test, err)
	verifyTurnReplay(test, reopened, id)
}

func TestTurnCheckpointIntervalAndMergedTail(test *testing.T) {
	store, id, turnID := activeProjectionFixture(test)
	large := appendProjectionEvent(test, store, id, "provider.event", turnID, map[string]string{"data": strings.Repeat("p", turnCheckpointInterval)})
	_, stamp, err := readTurnDiskRecords(store.turnsPath(id))
	checkStream(test, err)
	if stamp == nil || stamp.LastID != large.ID {
		test.Fatal("no periodic checkpoint")
	}
	appendProjectionEvent(test, store, id, streamDelta, turnID, map[string]string{"text": "one"})
	verifyTurnReplay(test, store, id)
	appendProjectionEvent(test, store, id, streamDelta, turnID, map[string]string{"text": " two"})
	reopened, err := Open(store.Root())
	checkStream(test, err)
	verifyTurnReplay(test, reopened, id)
}

func TestTurnLegacyWriteUpgradesProjection(test *testing.T) {
	store, id, turnID := activeProjectionFixture(test)
	appendProjectionEvent(test, store, id, EventTurnCompleted, turnID, nil)
	path := store.turnsPath(id)
	legacy, err := readTurnRecordsRepairTail(path)
	checkStream(test, err)
	checkStream(test, writeTurnRecordsAtomic(path, legacy))
	reopened, err := Open(store.Root())
	checkStream(test, err)
	verifyTurnReplay(test, reopened, id)
	late := appendProjectionEvent(test, reopened, id, EventMessageDelivery, turnID, MessageDeliveryEventData{State: MessageDeliveryAccepted})
	_, stamp, err := readTurnDiskRecords(path)
	checkStream(test, err)
	if stamp == nil || stamp.LastID != late.ID {
		test.Fatal("legacy projection missed late delivery")
	}
	verifyTurnReplay(test, reopened, id)
}

func TestTurnCompactionPreservesCheckpointAndUnpersistedTail(test *testing.T) {
	store, id, first := activeProjectionFixture(test)
	appendProjectionEvent(test, store, id, EventTurnCompleted, first, nil)
	appendProjectionEvent(test, store, id, "turn.started", "second", nil)
	late := appendProjectionEvent(test, store, id, EventMessageDelivery, first, MessageDeliveryEventData{State: MessageDeliveryAccepted})
	path := store.turnsPath(id)
	data, err := os.ReadFile(path)
	checkStream(test, err)
	inflated := bytes.Repeat(data, 2*turnCompactionMinBytes/len(data))
	checkStream(test, os.WriteFile(path, append(inflated, []byte(`{"interrupted":`)...), 0600))
	reopened, err := Open(store.Root())
	checkStream(test, err)
	appendProjectionEvent(test, reopened, id, streamDelta, "second", map[string]string{"text": "new"})
	appendProjectionEvent(test, reopened, id, streamDelta, "second", map[string]string{"text": " tail"})
	records, stamp, err := readTurnDiskRecords(path)
	checkStream(test, err)
	if len(records) != 2 || records[0].Checkpoint != nil || records[1].Checkpoint == nil || stamp == nil ||
		stamp.LastID != late.ID || records[0].LastEventID != late.ID || streamSize(test, path) >= int64(len(data)) {
		test.Fatalf("invalid compacted checkpoint: %+v", stamp)
	}
	restarted, err := Open(store.Root())
	checkStream(test, err)
	verifyTurnReplay(test, restarted, id)
	if restarted.Diagnostics().EventIndexBuilds != 0 {
		test.Fatal("recovery rebuilt the full event index")
	}
}

func TestTurnCompactionDuringLateDeliveries(test *testing.T) {
	store, id, turnID := activeProjectionFixture(test)
	appendProjectionEvent(test, store, id, streamDelta, turnID, map[string]string{"text": strings.Repeat("x", 128<<10)})
	appendProjectionEvent(test, store, id, EventTurnCompleted, turnID, nil)
	path := store.turnsPath(id)
	previous, err := os.Stat(path)
	checkStream(test, err)
	compactions := 0
	for range 21 {
		appendProjectionEvent(test, store, id, EventMessageDelivery, turnID, MessageDeliveryEventData{State: MessageDeliveryAccepted})
		current, err := os.Stat(path)
		checkStream(test, err)
		if !os.SameFile(previous, current) {
			compactions++
		}
		if current.Size() > turnCompactionMinBytes+150<<10 {
			test.Fatalf("unbounded projection: %d", current.Size())
		}
		previous = current
	}
	if compactions < 2 {
		test.Fatalf("expected repeated compaction, got %d", compactions)
	}
	test.Logf("compactions=%d final_bytes=%d", compactions, previous.Size())
	appendProjectionEvent(test, store, id, "session.state", "", StateEventData{State: StateStopped})
	_, err = store.Archive(id)
	checkStream(test, err)
	reopened, err := Open(store.Root())
	checkStream(test, err)
	verifyTurnReplay(test, reopened, id)
}

func TestTurnReadsRepairInvalidSources(test *testing.T) {
	for _, mode := range []string{"range", "projection", "events", "truncated"} {
		test.Run(mode, func(test *testing.T) {
			store, id, turnID := activeProjectionFixture(test)
			verifyTurnReplay(test, store, id)
			appendProjectionEvent(test, store, id, streamDelta, turnID, map[string]string{"text": "!"})
			switch mode {
			case "range":
				index := store.sessions[id].turnOffsets
				location := index.locations[turnID]
				location.start++
				index.locations[turnID] = location
			case "truncated":
				checkStream(test, os.Truncate(store.eventsPath(id), 1))
				if _, err := store.Turn(id, turnID); err == nil {
					test.Fatal("accepted truncated events")
				}
				return
			default:
				path := store.eventsPath(id)
				if mode == "projection" {
					path = store.turnsPath(id)
				}
				info, err := os.Stat(path)
				checkStream(test, err)
				data, err := os.ReadFile(path)
				checkStream(test, err)
				temp := path + ".replaced"
				checkStream(test, os.WriteFile(temp, bytes.ReplaceAll(data, []byte("work"), []byte("edit")), 0600))
				checkStream(test, os.Chtimes(temp, info.ModTime(), info.ModTime()))
				checkStream(test, os.Rename(temp, path))
			}
			_, err := store.Turn(id, turnID)
			checkStream(test, err)
			verifyTurnReplay(test, store, id)
		})
	}
}

func TestTurnReplacementValidationFailure(test *testing.T) {
	store, id, _ := activeProjectionFixture(test)
	path := store.turnsPath(id)
	before, err := os.ReadFile(path)
	checkStream(test, err)
	conflict := errors.New("source changed")
	err = replaceTurnRecords(path, []turnDiskRecord{{}}, func() error { return conflict })
	if !errors.Is(err, conflict) {
		test.Fatal(err)
	}
	after, err := os.ReadFile(path)
	checkStream(test, err)
	leftovers, err := filepath.Glob(filepath.Join(filepath.Dir(path), ".turns-*"))
	checkStream(test, err)
	if !bytes.Equal(before, after) || len(leftovers) != 0 {
		test.Fatal("failed replacement changed original or left temporary files")
	}
	reopened, err := Open(store.Root())
	checkStream(test, err)
	verifyTurnReplay(test, reopened, id)
}
