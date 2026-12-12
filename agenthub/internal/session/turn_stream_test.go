package session

import (
	"bufio"
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"
)

const streamTurn = "synthetic_21"
const streamDelta = "message.assistant.delta"

func checkStream(test *testing.T, err error) {
	test.Helper()
	if err != nil {
		test.Fatal(err)
	}
}

func streamSize(test *testing.T, path string) int64 {
	info, err := os.Stat(path)
	checkStream(test, err)
	return info.Size()
}

func streamFixture(test *testing.T) (*Store, string) {
	root := test.TempDir()
	store, err := Open(root)
	checkStream(test, err)
	created, err := store.Create(CreateInput{})
	checkStream(test, err)
	id := created.ID
	file, err := os.OpenFile(store.eventsPath(id), os.O_APPEND|os.O_WRONLY, 0600)
	checkStream(test, err)
	writer := bufio.NewWriter(file)
	encoder := json.NewEncoder(writer)
	cursor := created.LastEventID
	payload := strings.Repeat("p", 1024)
	for number := 1; number <= 21; number++ {
		turn := fmt.Sprintf("synthetic_%02d", number)
		add := func(kind string, data any) {
			cursor++
			raw, err := json.Marshal(data)
			checkStream(test, err)
			checkStream(test, encoder.Encode(Event{ID: cursor, SessionID: id, TurnID: turn, Type: kind,
				Time: created.CreatedAt.Add(time.Duration(cursor) * time.Nanosecond), Data: raw}))
		}
		groups, width, count := 42, 327, 285
		if number <= 3 {
			count--
		}
		if number == 21 {
			groups, width, count = 80, 455, 1391
		}
		end := cursor + int64(count)
		add("turn.started", nil)
		for group := 0; group < groups; group++ {
			add(streamDelta, map[string]string{"text": strings.Repeat("x", width)})
			add("message.assistant.completed", nil)
			add("tool.event", map[string]any{"callId": fmt.Sprint(group), "data": payload})
		}
		for cursor < end-1 {
			add("provider.event", map[string]string{"data": payload})
		}
		if number == 21 {
			add(streamDelta, map[string]string{"text": "seed"})
		} else {
			add(EventTurnCompleted, nil)
		}
	}
	checkStream(test, writer.Flush())
	checkStream(test, file.Close())
	checkStream(test, os.Remove(store.snapshotPath(id)))
	store, err = Open(root)
	checkStream(test, err)
	records, err := store.rebuildTurnOffsetsLocked(store.sessions[id], id)
	checkStream(test, err)
	if len(records) != 21 || cursor != 7089 || records[20].FirstEventID != 5699 {
		test.Fatal("fixture mismatch")
	}
	file, err = os.Create(store.turnsPath(id))
	checkStream(test, err)
	writer = bufio.NewWriter(file)
	for position, record := range records {
		copies := 120
		if position < 3 {
			copies++
		}
		if position == 20 {
			copies = 983
		}
		line, err := json.Marshal(record)
		checkStream(test, err)
		line = append(line, '\n')
		for range copies {
			_, err = writer.Write(line)
			checkStream(test, err)
		}
	}
	checkStream(test, writer.Flush())
	checkStream(test, file.Sync())
	checkStream(test, file.Close())
	return store, id
}

func TestTurnStreamLoad(test *testing.T) {
	if os.Getenv("TURN_STREAM_N") == "" {
		test.Skip("set TURN_STREAM_N to run the large projection load test")
	}
	count, err := strconv.Atoi(os.Getenv("TURN_STREAM_N"))
	checkStream(test, err)
	for _, mode := range []string{"none", "detail", "list", "mixed"} {
		test.Run(mode, func(test *testing.T) {
			store, id := streamFixture(test)
			root, path := store.Root(), store.turnsPath(id)
			index := store.sessions[id].turnOffsets
			test.Logf("projection=%d events=%d active=%d", streamSize(test, path), index.size, index.size-index.locations[streamTurn].start)
			start := time.Now()
			store, err := Open(root)
			checkStream(test, err)
			test.Logf("open=%v trusted=%d", time.Since(start), store.Diagnostics().TrustedSnapshots)
			state := store.sessions[id]
			query := func(request int) (TurnSummary, error) {
				if mode == "list" || (mode == "mixed" && request%5 == 0) {
					page, err := store.TurnsPage(id, 0, 0, true, 21)
					if err != nil || len(page.Turns) != 21 {
						return TurnSummary{}, fmt.Errorf("page: %v, %d", err, len(page.Turns))
					}
					return page.Turns[20], nil
				}
				return store.Turn(id, streamTurn)
			}
			expected := "seed"
			verify := func(summary TurnSummary, err error) {
				checkStream(test, err)
				if summary.Items[len(summary.Items)-1].Text != expected || summary.LastEventID != 7089 || summary.Closed {
					test.Fatal("stale summary", summary.FinalReplyPreview, expected)
				}
			}
			if mode != "none" {
				start = time.Now()
				verify(query(0))
				cold := time.Since(start)
				start = time.Now()
				verify(query(0))
				test.Logf("cold=%v repeat=%v", cold, time.Since(start))
			}
			feed, _, err := store.Subscribe(id)
			checkStream(test, err)
			defer feed.Cancel()
			const piece = "\u6d4b\u8bd5"
			data, err := json.Marshal(map[string]string{"text": piece})
			checkStream(test, err)
			appendPiece := func() (time.Duration, time.Time) {
				begin := time.Now()
				event, err := store.Append(id, streamDelta, streamTurn, data)
				elapsed := time.Since(begin)
				checkStream(test, err)
				patch := <-feed.Events()
				arrival := time.Now()
				if event.ID != 7089 || patch.ID != event.ID || !bytes.Contains(patch.Data, []byte(`"append":true`)) || deltaTextOf(test, patch) != piece {
					test.Fatal("merge or patch mismatch")
				}
				return elapsed, arrival
			}
			first, last := appendPiece()
			expected += piece
			initial := streamSize(test, path)
			test.Logf("first_append=%v size=%d", first, initial)
			before := store.Diagnostics()
			var writes, queries, gaps []time.Duration
			overlaps := 0
			for request := 1; request <= count; request++ {
				var summary TurnSummary
				var queryErr error
				var duration time.Duration
				done := make(chan struct{})
				if mode != "none" {
					go func() {
						begin := time.Now()
						summary, queryErr = query(request)
						duration = time.Since(begin)
						close(done)
					}()
				wait:
					for {
						if !state.mu.TryLock() {
							overlaps++
							break
						}
						state.mu.Unlock()
						select {
						case <-done:
							break wait
						default:
							runtime.Gosched()
						}
					}
				}
				elapsed, arrival := appendPiece()
				writes = append(writes, elapsed)
				gaps = append(gaps, arrival.Sub(last))
				last = arrival
				if mode != "none" {
					<-done
					verify(summary, queryErr)
					queries = append(queries, duration)
				}
				expected += piece
			}
			after := store.Diagnostics()
			test.Logf("n=%d overlap=%d reads=%d builds=%d writes=%d growth=%d", count, overlaps, after.TurnProjectionReads-before.TurnProjectionReads, after.TurnBuilds-before.TurnBuilds, after.TurnProjectionWrites-before.TurnProjectionWrites, streamSize(test, path)-initial)
			for name, durations := range map[string][]time.Duration{"append": writes, "query": queries, "gap": gaps} {
				if len(durations) > 0 {
					slices.Sort(durations)
					test.Logf("%s p50/p95/max=%v/%v/%v", name, durations[(count-1)/2], durations[(95*count-1)/100], durations[count-1])
				}
			}
			store, err = Open(root)
			checkStream(test, err)
			start = time.Now()
			verify(store.Turn(id, streamTurn))
			test.Logf("restart_read=%v", time.Since(start))
		})
	}
}
