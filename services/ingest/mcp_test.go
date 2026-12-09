package main

import (
	"context"
	"errors"
	"fmt"
	"reflect"
	"strings"
	"testing"
)

const (
	mcpID1 = "0193c4a2-7b1e-7c3d-9f00-000000000001"
	mcpID2 = "0193c4a2-7b1e-7c3d-9f00-000000000002"
	mcpID3 = "0193c4a2-7b1e-7c3d-9f00-000000000003"
)

// mcpBody is an `mcp_call` row as the edge writes it; over is a list of "key":value JSON pairs merged over it.
func mcpBody(over ...string) string {
	fields := []string{
		`"project_id":"p1"`, `"type":"mcp_call"`, `"ts":"2026-12-09T22:30:00.000Z"`, `"received_at":"2026-12-09T22:30:01.000Z"`,
		`"tz":"Europe/Kyiv"`, `"retention_days":30`, `"event_id":"0193C4A2-7B1E-7C3D-9F00-1A2B3C4D5E6F"`, `"server":"acme"`,
		`"server_version":"1.4.0"`, `"tool":"search_orders"`, `"ok":0`, `"error_kind":"tool_error"`, `"duration_ms":412`,
		`"client":"cursor"`, `"client_version":"2.3.1"`, `"client_source":"initialize"`, `"session_id":"s1"`,
		`"session_source":"transport"`, `"args_keys":"limit,q"`, `"result_size":96`, `"sdk":"ts/0.1.0"`,
	}
	for _, o := range over {
		name := o[:strings.Index(o, ":")]
		for i, f := range fields {
			if strings.HasPrefix(f, name+":") {
				fields[i] = o
				name = ""
				break
			}
		}
		if name != "" {
			fields = append(fields, o)
		}
	}
	return "{" + strings.Join(fields, ",") + "}"
}

func mcpRec(off int64, over ...string) Record {
	return rec(off, `"p1"`, mcpBody(over...))
}

func TestParseMcpCompletesTheRow(t *testing.T) {
	row, err := ParseMcp(mcpRec(1))
	if err != nil {
		t.Fatal(err)
	}
	if row["day"] != "2026-12-10" || row["ts"] != "2026-12-09 22:30:00.000" || row["event_id"] != "0193c4a2-7b1e-7c3d-9f00-1a2b3c4d5e6f" {
		t.Fatalf("completed wrong: %v", row)
	}
	if !reflect.DeepEqual(row["args_keys"], []string{"limit", "q"}) || row["retention_days"] != 30 {
		t.Fatalf("args_keys or retention wrong: %v", row)
	}
	for _, k := range []string{"type", "tz", "distinct_id", "person_id"} {
		if _, ok := row[k]; ok {
			t.Fatalf("the row has %q: %v", k, row)
		}
	}
	for k := range row {
		if !mcpColumns()[k] {
			t.Fatalf("%q is not a column of mcp_tool_calls", k)
		}
	}
	// A row from a newer edge carries a user id: the core drops it.
	row, err = ParseMcp(mcpRec(1, `"distinct_id":"user_9"`))
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := row["distinct_id"]; ok {
		t.Fatalf("distinct_id kept: %v", row)
	}
}

func TestParseMcpEmptyArgsKeys(t *testing.T) {
	for name, r := range map[string]Record{
		"empty":  mcpRec(1, `"args_keys":""`),
		"absent": rec(1, `"p1"`, strings.Replace(mcpBody(), `,"args_keys":"limit,q"`, "", 1)),
	} {
		row, err := ParseMcp(r)
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		if got, ok := row["args_keys"].([]string); !ok || got == nil || len(got) != 0 {
			t.Fatalf("%s: want an empty list, got %#v", name, row["args_keys"])
		}
	}
}

func TestParseMcpRefuses(t *testing.T) {
	for name, r := range map[string]Record{
		"not json":         rec(1, `"p1"`, "not json"),
		"no project":       mcpRec(1, `"project_id":""`),
		"another key":      rec(1, `"p2"`, mcpBody()),
		"bad ts":           mcpRec(1, `"ts":"yesterday"`),
		"no received_at":   rec(1, `"p1"`, strings.Replace(mcpBody(), `"received_at":"2026-12-09T22:30:01.000Z",`, "", 1)),
		"bad event_id":     mcpRec(1, `"event_id":"x"`),
		"no tool":          mcpRec(1, `"tool":""`),
		"no server":        mcpRec(1, `"server":""`),
		"ok is not 0 or 1": mcpRec(1, `"ok":2`),
	} {
		if _, err := ParseMcp(r); err == nil {
			t.Fatalf("%s: accepted %s", name, r.Value)
		}
	}
}

func TestParseMcpDayFollowsTheCallsOwnTs(t *testing.T) {
	ts := `"ts":"2026-12-09T21:59:59.500Z"`
	a, err := ParseMcp(mcpRec(1, ts, `"received_at":"2026-12-09T21:59:59.900Z"`))
	if err != nil {
		t.Fatal(err)
	}
	b, err := ParseMcp(mcpRec(2, ts, `"received_at":"2026-12-09T22:00:00.900Z"`))
	if err != nil {
		t.Fatal(err)
	}
	if a["day"] != "2026-12-09" || b["day"] != "2026-12-09" || a["ts"] != b["ts"] || a["event_id"] != b["event_id"] || a["received_at"] == b["received_at"] {
		t.Fatalf("a=%v b=%v", a, b)
	}
}

func TestMcpTypeIsNotAnEventType(t *testing.T) {
	if types["mcp_call"] {
		t.Fatal("mcp_call must not be an events type")
	}
	if !isMcp(mcpRec(1)) || isMcp(rec(1, "northwind", good)) || isMcp(rec(1, "p1", "not json")) {
		t.Fatal("isMcp")
	}
}

const customEvent = `{"project_id":"northwind","ts":"2026-10-22T10:00:09.000Z","received_at":"2026-10-22T10:00:10Z","type":"custom","name":"signup","tz":"Europe/Kyiv"}`

func TestProcessSplitsMcpRows(t *testing.T) {
	ch := &fakeCH{}
	batch := []Record{rec(1, "northwind", good), mcpRec(2, `"event_id":"`+mcpID1+`"`), rec(3, "northwind", customEvent)}
	n, _, bad, err := Process(context.Background(), ch, nil, batch, nil)
	if err != nil || n != 3 || len(bad) != 0 {
		t.Fatalf("n=%d bad=%d err=%v", n, len(bad), err)
	}
	if ch.rows != 2 || len(ch.mcpTokens) != 1 || len(ch.mcp) != 1 || ch.mcpTokens[0] != Token(batch)+"#mcp" {
		t.Fatalf("events %d, mcp %d, tokens %v", ch.rows, len(ch.mcp), ch.mcpTokens)
	}
	if ch.token != Token(batch) {
		t.Fatalf("the events token changed: %q", ch.token)
	}
}

func TestProcessSetsABadMcpRowAside(t *testing.T) {
	ch := &fakeCH{}
	bad1 := mcpRec(2, `"event_id":"x"`)
	n, _, bad, err := Process(context.Background(), ch, nil, []Record{rec(1, "northwind", good), bad1}, nil)
	if err != nil || n != 1 || len(bad) != 1 || bad[0].Offset != 2 || ch.rows != 1 || len(ch.mcpTokens) != 0 {
		t.Fatalf("n=%d bad=%v rows=%d mcp calls=%d err=%v", n, bad, ch.rows, len(ch.mcpTokens), err)
	}
}

func TestProcessFailsTheBatchWhenTheMcpInsertFails(t *testing.T) {
	ch := &fakeCH{mcpErr: func([]Row) error { return errors.New("dial tcp: connection refused") }}
	_, _, _, err := Process(context.Background(), ch, nil, []Record{rec(1, "northwind", good), mcpRec(2, `"event_id":"`+mcpID1+`"`)}, nil)
	if err == nil || !strings.Contains(err.Error(), "connection refused") {
		t.Fatalf("want the failure, got %v", err)
	}
	if ch.rows != 0 || ch.token != "" {
		t.Fatal("the events insert ran after the MCP insert failed")
	}
}

func TestProcessMcpRowsOneByOneOnADataError(t *testing.T) {
	dataErr := errors.New("Code: 27. Cannot parse input")
	ch := &fakeCH{mcpErr: func(rows []Row) error {
		if len(rows) == 2 || rows[0]["event_id"] == mcpID2 {
			return dataErr
		}
		return nil
	}}
	batch := []Record{mcpRec(1, `"event_id":"`+mcpID1+`"`), mcpRec(2, `"event_id":"`+mcpID2+`"`)}
	n, _, bad, err := Process(context.Background(), ch, nil, batch, nil)
	if err != nil || n != 1 || len(bad) != 1 || bad[0].Offset != 2 {
		t.Fatalf("n=%d bad=%v err=%v", n, bad, err)
	}
	want := []string{Token(batch) + "#mcp", Token(batch) + "#mcp#events/0:1", Token(batch) + "#mcp#events/0:2"}
	if fmt.Sprint(ch.mcpTokens) != fmt.Sprint(want) {
		t.Fatalf("tokens %v, want %v", ch.mcpTokens, want)
	}
}
