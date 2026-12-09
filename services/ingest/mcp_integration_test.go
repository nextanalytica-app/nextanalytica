//go:build integration

package main

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"testing"
)

// MCP rows against the local stack, in a database of the test's own (newDB, ingest_integration_test.go).

var p1Pageview = strings.Replace(good, `"northwind"`, `"p1"`, 1)

// mcpWrapper is the real inserter with a record of its calls' order, and an optional network failure of the first events insert.
type mcpWrapper struct {
	ClickHouse
	order       []string
	failEvents  bool
	eventsCalls int
}

func (w *mcpWrapper) Insert(ctx context.Context, rows []Row, token string) error {
	w.order = append(w.order, "events")
	w.eventsCalls++
	if w.failEvents && w.eventsCalls == 1 {
		return errors.New("dial tcp: connection refused")
	}
	return w.ClickHouse.Insert(ctx, rows, token)
}

func (w *mcpWrapper) InsertMcp(ctx context.Context, rows []Row, token string) error {
	w.order = append(w.order, "mcp")
	return w.ClickHouse.InsertMcp(ctx, rows, token)
}

func mcpIDs(t *testing.T, db, q string) []string {
	t.Helper()
	var out []string
	for _, r := range chRows(t, db, q) {
		out = append(out, fmt.Sprint(r["id"]))
	}
	return out
}

func threeRecords() []Record {
	return []Record{
		rec(1, "p1", p1Pageview),
		mcpRec(2, `"event_id":"`+mcpID1+`"`),
		mcpRec(3, `"event_id":"`+mcpID2+`"`, `"tool":"get_order"`, `"ok":1`, `"error_kind":""`),
	}
}

func TestMcpRowsLandInTheirTable(t *testing.T) {
	ctx := context.Background()
	db := newDB(t, "mcp")
	ch := chAt(db)
	if _, _, bad, err := Process(ctx, ch, nil, threeRecords(), nil); err != nil || len(bad) != 0 {
		t.Fatalf("err %v, bad %d", err, len(bad))
	}
	if got := mcpIDs(t, db, "SELECT toString(event_id) AS id FROM mcp_tool_calls FINAL WHERE project_id = 'p1' ORDER BY event_id"); fmt.Sprint(got) != fmt.Sprint([]string{mcpID1, mcpID2}) {
		t.Fatalf("mcp_tool_calls holds %v", got)
	}
	if n := chRows(t, db, "SELECT count() AS n FROM events WHERE type = 'mcp_call'"); fmt.Sprint(n[0]["n"]) != "0" {
		t.Fatalf("an mcp_call row reached events: %v", n)
	}
	r := chRows(t, db, "SELECT toString(day) AS day, args_keys FROM mcp_tool_calls WHERE event_id = toUUID('"+mcpID1+"')")
	if len(r) != 1 || r[0]["day"] != "2026-12-10" || fmt.Sprint(r[0]["args_keys"]) != "[limit q]" {
		t.Fatalf("the row: %v", r)
	}
}

func TestMcpFailureBetweenTablesThenRetry(t *testing.T) {
	ctx := context.Background()
	db := newDB(t, "mcpretry")
	w := &mcpWrapper{ClickHouse: chAt(db), failEvents: true}
	recs := threeRecords()
	pv, err := Parse(recs[0])
	if err != nil {
		t.Fatal(err)
	}
	wantEvent := EventID(pv)
	both := fmt.Sprint([]string{mcpID1, mcpID2})
	finalQ := "SELECT toString(event_id) AS id FROM mcp_tool_calls FINAL WHERE project_id = 'p1' ORDER BY event_id"
	eventsQ := "SELECT toString(event_id) AS id FROM events WHERE project_id = 'p1'"

	if _, _, _, err := Process(ctx, w, nil, recs, nil); err == nil || !strings.Contains(err.Error(), "connection refused") {
		t.Fatalf("want the events failure, got %v", err)
	}
	// Step 5b: the failure is between the tables: the MCP insert came first, the events insert second.
	if fmt.Sprint(w.order) != "[mcp events]" {
		t.Fatalf("call order %v, want [mcp events]", w.order)
	}
	if got := fmt.Sprint(mcpIDs(t, db, finalQ)); got != both {
		t.Fatalf("after the failure mcp_tool_calls holds %v", got)
	}
	if got := mcpIDs(t, db, eventsQ); len(got) != 0 {
		t.Fatalf("events holds %v after the failure", got)
	}

	check := func(when string) {
		t.Helper()
		if got := fmt.Sprint(mcpIDs(t, db, finalQ)); got != both {
			t.Fatalf("%s: FINAL reads %v", when, got)
		}
		// Without FINAL, before any merge: a retry may have written each id twice; only the ids are asserted.
		var ids []string
		for _, r := range chRows(t, db, "SELECT toString(event_id) AS id, count() AS n FROM mcp_tool_calls WHERE project_id = 'p1' GROUP BY event_id ORDER BY event_id") {
			ids = append(ids, fmt.Sprint(r["id"]))
		}
		if fmt.Sprint(ids) != both {
			t.Fatalf("%s: physical ids %v", when, ids)
		}
		if got := mcpIDs(t, db, eventsQ); fmt.Sprint(got) != fmt.Sprint([]string{wantEvent}) {
			t.Fatalf("%s: events holds %v, want [%s]", when, got, wantEvent)
		}
	}
	// What Kafka redelivers: the same records, now with everything passing.
	if _, _, bad, err := Process(ctx, w, nil, recs, nil); err != nil || len(bad) != 0 {
		t.Fatalf("retry: err %v bad %d", err, len(bad))
	}
	check("after the retry")
	if _, _, bad, err := Process(ctx, w, nil, recs, nil); err != nil || len(bad) != 0 {
		t.Fatalf("redelivery: err %v bad %d", err, len(bad))
	}
	check("after a redelivery")
}

// The SDK's resend of one body is not a Kafka redelivery: two records, two offsets, two received_at. Required before
// the core's release.
func TestMcpHttpResendAcrossMidnight(t *testing.T) {
	ctx := context.Background()
	db := newDB(t, "mcpresend")
	ch := chAt(db)
	body := func(off int64, ts, receivedAt string) Record {
		return mcpRec(off, `"event_id":"`+mcpID3+`"`, `"ts":"`+ts+`"`, `"received_at":"`+receivedAt+`"`)
	}
	process := func(r Record) {
		t.Helper()
		if _, _, bad, err := Process(ctx, ch, nil, []Record{r}, nil); err != nil || len(bad) != 0 {
			t.Fatalf("err %v bad %d", err, len(bad))
		}
	}
	const callTs = "2026-12-09T21:59:59.500Z"
	process(body(10, callTs, "2026-12-09T21:59:59.900Z"))
	process(body(11, callTs, "2026-12-09T22:00:00.900Z")) // the resend, after Kyiv midnight
	one := func(q string) string {
		t.Helper()
		r := chRows(t, db, q)
		if len(r) != 1 {
			t.Fatalf("%s: %v", q, r)
		}
		for _, v := range r[0] {
			return fmt.Sprint(v)
		}
		return ""
	}
	if n := one("SELECT count() AS n FROM mcp_tool_calls FINAL WHERE project_id = 'p1' AND event_id = toUUID('" + mcpID3 + "')"); n != "1" {
		t.Fatalf("the resend is %s rows, want 1", n)
	}
	if d := one("SELECT toString(day) AS d FROM mcp_tool_calls FINAL WHERE event_id = toUUID('" + mcpID3 + "')"); d != "2026-12-09" {
		t.Fatalf("day %s: the call's own time, not the resend's", d)
	}
	if r := one("SELECT toString(received_at) AS r FROM mcp_tool_calls FINAL WHERE event_id = toUUID('" + mcpID3 + "')"); r != "2026-12-09 22:00:00.900" {
		t.Fatalf("received_at %s, want the later one", r)
	}
	// Negative control: a replaced ts on the other side of midnight is another day, so another key.
	process(body(12, "2026-12-09T22:00:00.500Z", "2026-12-09T22:00:00.900Z"))
	if n := one("SELECT count() AS n FROM mcp_tool_calls FINAL WHERE event_id = toUUID('" + mcpID3 + "')"); n != "2" {
		t.Fatalf("a moved ts must make 2 rows, got %s", n)
	}
}
