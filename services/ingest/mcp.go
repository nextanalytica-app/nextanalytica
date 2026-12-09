package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"
)

// McpType is the type of a row the edge makes from a call an MCP server answered (apps/edge/src/mcp.ts). It is not one
// of the event types: such a row goes to `mcp_tool_calls`, never to `events`.
const McpType = "mcp_call"

// isMcp is whether the record's JSON `type` is McpType; false for anything unreadable.
func isMcp(r Record) bool {
	var t struct {
		Type string `json:"type"`
	}
	return json.Unmarshal(r.Value, &t) == nil && t.Type == McpType
}

// ParseMcp checks one `mcp_call` record and completes its row for `mcp_tool_calls`: times in ClickHouse's format, `day`
// in the project's time zone from the call's own `ts` (so every reception of one body has one day), the id in lower
// case, `args_keys` as a list, `retention_days`. It keeps only that table's columns. It returns why a record is refused.
func ParseMcp(r Record) (Row, error) {
	in := Row{}
	dec := json.NewDecoder(bytes.NewReader(r.Value))
	dec.UseNumber()
	if err := dec.Decode(&in); err != nil {
		return nil, fmt.Errorf("not JSON: %w", err)
	}
	project, _ := in["project_id"].(string)
	if project == "" {
		return nil, fmt.Errorf("no project")
	}
	key := string(r.Key)
	if uq, err := strconv.Unquote(key); err == nil && strings.HasPrefix(key, `"`) {
		key = uq
	}
	if key != "" && key != project {
		return nil, fmt.Errorf("key %q isn't the row's project %q", r.Key, project)
	}
	var ts time.Time
	for _, k := range []string{"ts", "received_at"} {
		v, ok := in[k].(string)
		if !ok {
			return nil, fmt.Errorf("no %s", k)
		}
		parsed, err := time.Parse(time.RFC3339Nano, v)
		if err != nil {
			return nil, fmt.Errorf("bad time %q", v)
		}
		in[k] = parsed.UTC().Format(chTime)
		if k == "ts" {
			ts = parsed.UTC()
		}
	}
	id, _ := in["event_id"].(string)
	if !uuidSeg.MatchString(id) {
		return nil, fmt.Errorf("event_id %q isn't a UUID", id)
	}
	in["event_id"] = strings.ToLower(id)
	for _, k := range []string{"server", "tool"} {
		if s, _ := in[k].(string); s == "" {
			return nil, fmt.Errorf("no %s", k)
		}
	}
	if n, ok := in["ok"].(json.Number); !ok || (n.String() != "0" && n.String() != "1") {
		return nil, fmt.Errorf("ok isn't 0 or 1")
	}
	tz, _ := in["tz"].(string)
	in["day"] = ts.In(Location(tz)).Format("2006-01-02")
	in["retention_days"] = retention(in["retention_days"])
	keys := []string{}
	if s, _ := in["args_keys"].(string); s != "" {
		keys = strings.Split(s, ",")
	}
	in["args_keys"] = keys
	return mcpColumnsOnly(in), nil
}

var (
	mcpColumnsOnce sync.Once
	mcpColumnSet   map[string]bool
)

// mcpColumns are the columns of `mcp_tool_calls` in the shared file: exactly what an insert carries.
func mcpColumns() map[string]bool {
	mcpColumnsOnce.Do(func() {
		mcpColumnSet = map[string]bool{}
		for _, t := range declaredColumns(schemaSQL) {
			if t.name == "mcp_tool_calls" {
				for _, c := range t.columns {
					mcpColumnSet[c] = true
				}
			}
		}
	})
	return mcpColumnSet
}

// mcpColumnsOnly is the row cut to the columns of `mcp_tool_calls`: the edge's own fields (type, tz) stay behind.
func mcpColumnsOnly(r Row) Row {
	cols := mcpColumns()
	out := make(Row, len(r))
	for k, v := range r {
		if cols[k] {
			out[k] = v
		}
	}
	return out
}

// InsertMcp writes rows into `mcp_tool_calls` in one statement under the given deduplication token. Reads use FINAL:
// a row written again (a replayed batch, the SDK's resend) is one row.
func (c ClickHouse) InsertMcp(ctx context.Context, rows []Row, token string) error {
	if len(rows) == 0 {
		return nil
	}
	var b bytes.Buffer
	enc := json.NewEncoder(&b)
	for _, r := range rows {
		if err := enc.Encode(r); err != nil {
			return err
		}
	}
	return c.do(ctx, "INSERT INTO mcp_tool_calls FORMAT JSONEachRow", b.Bytes(), url.Values{"insert_deduplication_token": {token}, "date_time_input_format": {"best_effort"},
		"deduplicate_blocks_in_dependent_materialized_views": {"1"}})
}

// processMcp parses and inserts a batch's MCP records under token. A record it can't read, and a row ClickHouse refuses
// (one by one, each under token + "#" + the record's address), come back in bad; any other failure is the batch's.
func processMcp(ctx context.Context, ch Inserter, recs []Record, token string) (good int, bad []Record, err error) {
	rows := make([]Row, 0, len(recs))
	kept := make([]Record, 0, len(recs))
	for _, r := range recs {
		row, perr := ParseMcp(r)
		if perr != nil {
			bad = append(bad, r)
			continue
		}
		rows = append(rows, row)
		kept = append(kept, r)
	}
	if len(rows) == 0 {
		return 0, bad, nil
	}
	if err := ch.InsertMcp(ctx, rows, token); err != nil {
		if !isDataError(err) {
			return 0, nil, err
		}
		for i, row := range rows {
			if e := ch.InsertMcp(ctx, []Row{row}, fmt.Sprintf("%s#%s/%d:%d", token, kept[i].Topic, kept[i].Partition, kept[i].Offset)); e != nil {
				if !isDataError(e) {
					return 0, nil, e
				}
				bad = append(bad, kept[i])
				continue
			}
			good++
		}
		return good, bad, nil
	}
	return len(rows), bad, nil
}
