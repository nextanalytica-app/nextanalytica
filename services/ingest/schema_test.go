package main

import (
	"regexp"
	"slices"
	"strings"
	"testing"
)

// The ingest reads the shared file's tables and columns to know when a database is behind it.
func TestDeclaredColumnsReadTheSharedFile(t *testing.T) {
	tables := map[string][]string{}
	for _, d := range declaredColumns(schemaSQL) {
		tables[d.name] = d.columns
	}
	if n := strings.Count(schemaSQL, "CREATE TABLE IF NOT EXISTS "); len(tables) != n {
		t.Fatalf("read %d tables of %d", len(tables), n)
	}
	for table, want := range map[string][]string{
		"events": {"project_id", "event_id", "day", "distinct_id", "person_id", "consented", "group_keys", "route", "status", "ai_source", "error_hash", "value_micros", "sample_rate", "tracker_version", "release", "retention_days",
			"platform", "app_id", "os_version", "device_model", "error_stack", "bot_owner", "bot_purpose", "bot_verified", "bot_sender", "bytes", "region", "region_code", "city"},
		"sessions": {"visitor_id", "person_id", "entry_route", "channel", "ai_source", "weight", "retention_days",
			"platform", "release", "os_version", "device_model", "region", "region_code", "city"},
		"persons":            {"person_id", "is_identified", "properties", "version", "is_deleted", "retention_days"},
		"person_distinct_id": {"distinct_id", "person_id", "version", "is_deleted"},
		"groups":             {"group_type", "group_key", "properties", "version"},
		"ingest_batches":     {"grp", "topic", "part", "lo", "hi", "at"},
		"r_crawls_daily":     {"project_id", "day", "bot_name", "bot_owner", "bot_purpose", "bot_verified", "bot_sender", "ai_source", "route", "status_class", "hits", "built_at", "retention_days", "build"},
	} {
		for _, c := range want {
			if !slices.Contains(tables[table], c) {
				t.Errorf("%s: no %s in %v", table, c, tables[table])
			}
		}
	}
	for table, cols := range tables {
		for _, c := range cols {
			if c == "INDEX" || strings.HasPrefix(c, "ix_") || strings.Contains(c, "--") || c == "items" {
				t.Errorf("%s: %q isn't a stored column", table, c)
			}
		}
	}
	if got := tables["events"][0]; got != "project_id" {
		t.Errorf("events starts with %q", got)
	}
	// The last column is the last one: a comment with an apostrophe ("the site's user id") must not swallow the rest.
	if got := tables["events"][len(tables["events"])-1]; got != "retention_days" {
		t.Errorf("events ends with %q", got)
	}
	if n := len(tables["events"]); n != 71 {
		t.Errorf("events has %d columns in the file, want 71", n)
	}
}

// The sessions view is made by its CREATE and brought to shape by its MODIFY QUERY: both say the same query.
func TestSessionsViewHasOneQuery(t *testing.T) {
	var made, modified string
	for _, st := range statements(schemaSQL) {
		if q, ok := strings.CutPrefix(st, "CREATE MATERIALIZED VIEW IF NOT EXISTS sessions_mv TO sessions AS\n"); ok {
			made = q
		}
		if q, ok := strings.CutPrefix(st, "ALTER TABLE sessions_mv MODIFY QUERY\n"); ok {
			modified = q
		}
	}
	if made == "" || modified == "" {
		t.Fatalf("want the view's CREATE and its MODIFY QUERY, got %q and %q", made, modified)
	}
	if made != modified {
		t.Errorf("the view's CREATE and MODIFY QUERY differ:\n%s\n---\n%s", made, modified)
	}
	for _, c := range []string{"max(platform) AS platform", "max(release) AS release", "max(os_version) AS os_version", "max(device_model) AS device_model", "max(region) AS region", "max(region_code) AS region_code", "max(city) AS city"} {
		if !strings.Contains(made, c) {
			t.Errorf("the view lacks %s", c)
		}
	}
}

// The crawl columns are in the CREATE and again in an ALTER guard, so a new database and an upgraded one agree.
func TestCrawlColumnsAreGuardedForOlderDatabases(t *testing.T) {
	for _, c := range []string{"bot_owner", "bot_purpose", "bot_verified", "bot_sender", "bytes"} {
		if !strings.Contains(schemaSQL, "ADD COLUMN IF NOT EXISTS "+c+" ") {
			t.Errorf("no ALTER guard for events.%s", c)
		}
	}
}

// A ReplacingMergeTree keeps one row per sorting key: every column the crawl rollup groups by is in it, or two bots'
// rows of the same route and day would replace each other.
func TestCrawlsRollupKeyHasEveryGroupedColumn(t *testing.T) {
	var create string
	for _, st := range statements(schemaSQL) {
		if strings.HasPrefix(st, "CREATE TABLE IF NOT EXISTS r_crawls_daily") {
			create = st
		}
	}
	_, key, ok := strings.Cut(create, "ORDER BY (")
	if !ok {
		t.Fatalf("r_crawls_daily has no ORDER BY")
	}
	key, _, _ = strings.Cut(key, ")")
	sorted := strings.Split(strings.ReplaceAll(key, " ", ""), ",")
	for _, d := range declaredColumns(schemaSQL) {
		if d.name != "r_crawls_daily" {
			continue
		}
		for _, c := range d.columns {
			if c != "hits" && c != "built_at" && c != "retention_days" && !slices.Contains(sorted, c) {
				t.Errorf("r_crawls_daily's ORDER BY lacks %s: %v", c, sorted)
			}
		}
	}
}

func TestSplitTopKeepsParenthesesQuotesAndDropsComments(t *testing.T) {
	got := splitTop("a Map(String, UInt8), -- a note, with a comma\n b String DEFAULT 'x,y', c Nested(d UInt8, e String)")
	want := []string{"a Map(String, UInt8)", "b String DEFAULT 'x,y'", "c Nested(d UInt8, e String)"}
	if !slices.Equal(got, want) {
		t.Fatalf("%q", got)
	}
}

func TestInParensSkipsCommentsWithQuotes(t *testing.T) {
	got := inParens("t (a String, -- the site's id\n b UInt8) ENGINE = Memory", 2)
	if got != "a String, -- the site's id\n b UInt8" {
		t.Fatalf("%q", got)
	}
}

// Every table is replicated (docs/ARCHITECTURE.md, "Event storage"), made ON CLUSTER na so its replica path holds its
// uuid, and deduplicates by the replicated window (the non-replicated setting would be ignored).
func TestEveryTableIsReplicated(t *testing.T) {
	engine := regexp.MustCompile(`ENGINE = (\w+)`)
	for _, st := range statements(schemaSQL) {
		if !strings.HasPrefix(st, "CREATE TABLE IF NOT EXISTS ") {
			continue
		}
		name := strings.Fields(st)[5]
		if !strings.HasPrefix(st, "CREATE TABLE IF NOT EXISTS "+name+" ON CLUSTER na (") {
			t.Errorf("%s is not made ON CLUSTER na", name)
		}
		if m := engine.FindStringSubmatch(st); m == nil || !strings.HasPrefix(m[1], "Replicated") {
			t.Errorf("%s: engine %v is not replicated", name, m)
		}
	}
	if strings.Contains(schemaSQL, "non_replicated_deduplication_window") {
		t.Error("schema.sql still sets non_replicated_deduplication_window")
	}
}

// Only events and sessions deduplicate an identical block (the ingest's batch token, and the view fed from it). Every
// other table keeps an identical block inserted again, as it did before replication: a rollup rebuilt after a delete,
// or rows rewritten by set_retention, are the same rows again and must land.
func TestOnlyEventsAndSessionsDeduplicate(t *testing.T) {
	for _, st := range statements(schemaSQL) {
		if !strings.HasPrefix(st, "CREATE TABLE IF NOT EXISTS ") {
			continue
		}
		name := strings.Fields(st)[5]
		want := "replicated_deduplication_window = 0"
		if name == "events" || name == "sessions" {
			want = "replicated_deduplication_window = 1000"
		}
		if !strings.Contains(st, want) {
			t.Errorf("%s: want %s", name, want)
		}
	}
}

// Every rollup's sorting key ends with build (two builds of one day never replace each other), and an ALTER guard
// brings an older table to the same key.
func TestRollupKeysEndWithBuildAndAreGuarded(t *testing.T) {
	rollups := []string{"r_pages_daily", "r_acquisition_daily", "r_conversions_daily", "r_forms_daily", "r_vitals_daily", "r_errors_daily", "r_crawls_daily", "r_events_daily"}
	for _, r := range rollups {
		var create, guard string
		for _, st := range statements(schemaSQL) {
			if strings.HasPrefix(st, "CREATE TABLE IF NOT EXISTS "+r+" ") {
				create = st
			}
			if strings.HasPrefix(st, "ALTER TABLE "+r+" ADD COLUMN IF NOT EXISTS build UInt64, MODIFY ORDER BY (") {
				guard = st
			}
		}
		_, key, _ := strings.Cut(create, "ORDER BY (")
		key, _, _ = strings.Cut(key, ")")
		if !strings.HasSuffix(key, ", build") {
			t.Errorf("%s: key %q doesn't end with build", r, key)
		}
		if guard == "" || !strings.Contains(guard, "MODIFY ORDER BY ("+key+")") {
			t.Errorf("%s: no guard with the key (%s): %q", r, key, guard)
		}
		if strings.Contains(guard, "DEFAULT") {
			t.Errorf("%s: the guard's column has a default, which MODIFY ORDER BY refuses", r)
		}
	}
	if !strings.Contains(schemaSQL, "CREATE TABLE IF NOT EXISTS r_builds ON CLUSTER na (") {
		t.Error("no r_builds")
	}
}

// The table of MCP tool calls: one row per call, no column for an end user's id, one row per call id once merged.
func TestMcpToolCallsTable(t *testing.T) {
	var cols []string
	for _, d := range declaredColumns(schemaSQL) {
		if d.name == "mcp_tool_calls" {
			cols = d.columns
		}
	}
	if cols == nil {
		t.Fatal("no table mcp_tool_calls")
	}
	want := []string{"project_id", "day", "event_id", "ts", "received_at", "server", "server_version", "tool", "ok", "error_kind", "duration_ms",
		"client", "client_version", "client_source", "session_id", "session_source", "args_keys", "result_size", "sdk", "retention_days"}
	if !slices.Equal(cols, want) {
		t.Errorf("columns %v, want %v", cols, want)
	}
	var create string
	for _, st := range statements(schemaSQL) {
		if strings.HasPrefix(st, "CREATE TABLE IF NOT EXISTS mcp_tool_calls ") {
			create = st
		}
	}
	for _, part := range []string{"ON CLUSTER na", "ENGINE = ReplicatedReplacingMergeTree(received_at)", "ORDER BY (project_id, day, event_id)",
		"TTL day + toIntervalDay(retention_days)", "replicated_deduplication_window = 0"} {
		if !strings.Contains(create, part) {
			t.Errorf("the CREATE lacks %q", part)
		}
	}
}
