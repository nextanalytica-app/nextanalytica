package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math/rand"
	"regexp"
	"strings"
	"testing"
)

func rec(off int64, key, value string) Record {
	return Record{Topic: "events", Partition: 0, Offset: off, Key: []byte(key), Value: []byte(value)}
}

const good = `{"project_id":"northwind","ts":"2026-10-22T10:00:00.123Z","received_at":"2026-10-22T10:00:01Z","type":"pageview","path":"/blog/42","session_id":"18446744073709551615","visitor_id":"7","value_micros":129500000,"tz":"Europe/Kyiv","retention_days":90,"group_keys":{"company":"acme.com"}}`

func TestParse(t *testing.T) {
	r, err := Parse(rec(1, "northwind", good))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := Parse(rec(1, `"northwind"`, good)); err != nil {
		t.Fatal("a JSON-encoded key (the REST proxy's) is the same project:", err)
	}
	if r["ts"] != "2026-10-22 10:00:00.123" || r["received_at"] != "2026-10-22 10:00:01.000" {
		t.Fatalf("times in ClickHouse's format, got %v", r)
	}
	if r["day"] != "2026-10-22" || r["route"] != "/blog/:id" || r["retention_days"] != 90 || r["consented"] != 0 || r["person_id"] != ZeroUUID {
		t.Fatalf("completed wrong: %v", r)
	}
	// Everything else passes through as the edge wrote it: big ids as text, numbers exact.
	if b, _ := json.Marshal(r); !strings.Contains(string(b), `"session_id":"18446744073709551615"`) || !strings.Contains(string(b), `"value_micros":129500000`) {
		t.Fatalf("passed through wrong: %s", b)
	}
	for _, bad := range []Record{
		rec(1, "northwind", `{nope`),
		rec(1, "northwind", `{"project_id":"northwind","ts":"x","received_at":"x","type":"pageview"}`),
		rec(1, "northwind", `{"project_id":"northwind","ts":"2026-10-22T10:00:00Z","received_at":"2026-10-22T10:00:00Z","type":"drop table"}`),
		rec(1, "northwind", `{"project_id":"northwind","type":"pageview"}`),
		// Types of the old schema are gone.
		rec(1, "northwind", `{"project_id":"northwind","ts":"2026-10-22T10:00:00Z","received_at":"2026-10-22T10:00:00Z","type":"purchase"}`),
		rec(1, "northwind", `{"project_id":"northwind","ts":"2026-10-22T10:00:00Z","received_at":"2026-10-22T10:00:00Z","type":"exposure"}`),
		rec(1, "kava", good), // a row filed under another project's key
	} {
		if _, err := Parse(bad); err == nil {
			t.Fatalf("accepted %s", bad.Value)
		}
	}
}

// A site's AI crawler hit reaches the edge as a `crawl` row: stored like any event, the owner and status kept.
func TestACrawlRowIsParsedAndKeepsItsBotColumns(t *testing.T) {
	const crawl = `{"project_id":"p1","type":"crawl","ts":"2026-10-22T10:00:00Z","received_at":"2026-10-22T10:00:01Z","path":"/pricing","is_bot":1,"bot_name":"ChatGPT-User","bot_owner":"openai","bot_purpose":"user_fetch","bot_verified":"verified","bot_sender":"cloudflare","bytes":2048,"status":200}`
	r, err := Parse(rec(1, "p1", crawl))
	if err != nil {
		t.Fatal(err)
	}
	if r["route"] != "/pricing" {
		t.Fatalf("route: %v", r)
	}
	cols := eventColumns()
	for _, k := range []string{"bot_owner", "bot_purpose", "bot_verified", "bot_sender", "bytes"} {
		if !cols[k] {
			t.Errorf("%s isn't a column of events", k)
		}
		if _, ok := r[k]; !ok {
			t.Errorf("Parse dropped %s", k)
		}
	}
	ch := &fakeCH{}
	if _, _, _, err := Process(context.Background(), ch, NewPeople(newMemStore()), []Record{rec(1, "p1", crawl)}, nil); err != nil {
		t.Fatal(err)
	}
	if len(ch.inserted) != 1 || ch.inserted[0]["bot_owner"] != "openai" || ch.inserted[0]["type"] != "crawl" {
		t.Fatalf("inserted %v", ch.inserted)
	}
}

// §7.1 rule 2: the day is the project's own. 23:30 UTC on 22 October is already 23 October in Kyiv (UTC+3 then).
func TestTheDayIsTheProjectsDayInItsTimeZone(t *testing.T) {
	at := func(tz string) string {
		r, err := Parse(rec(1, "northwind", fmt.Sprintf(`{"project_id":"northwind","ts":"2026-10-22T23:30:00Z","received_at":"2026-10-22T23:30:01Z","type":"pageview","tz":%q}`, tz)))
		if err != nil {
			t.Fatal(err)
		}
		return r["day"].(string)
	}
	for tz, want := range map[string]string{"Europe/Kyiv": "2026-10-23", "UTC": "2026-10-22", "": "2026-10-22", "America/Los_Angeles": "2026-10-22", "Not/AZone": "2026-10-22"} {
		if got := at(tz); got != want {
			t.Errorf("%q: day %s, want %s", tz, got, want)
		}
	}
	// In winter Kyiv is UTC+2: 22:30 UTC on 1 January is 00:30 on the 2nd.
	r, _ := Parse(rec(1, "northwind", `{"project_id":"northwind","ts":"2027-01-01T22:30:00Z","received_at":"2027-01-01T22:30:00Z","type":"leave","tz":"Europe/Kyiv"}`))
	if r["day"] != "2027-01-02" {
		t.Fatalf("winter day %v", r["day"])
	}
}

// §7.10: every row carries the project's retention, copied from what the edge stamped; without it, the default 400 days.
func TestRetentionDaysAreCopiedFromTheProject(t *testing.T) {
	ch := &fakeCH{}
	row := `{"project_id":"northwind","ts":"2026-10-22T10:00:00Z","received_at":"2026-10-22T10:00:00Z","type":"pageview","path":"/","session_id":"1","retention_days":%s}`
	for i, v := range []string{"400", "30", `"90"`, "0", "70000", "null"} {
		if _, _, _, err := Process(context.Background(), ch, nil, []Record{rec(int64(i), "northwind", fmt.Sprintf(row, v))}, nil); err != nil {
			t.Fatal(err)
		}
	}
	var got []any
	for _, r := range ch.inserted {
		got = append(got, r["retention_days"])
	}
	if want := []any{400, 30, 90, 400, 400, 400}; fmt.Sprint(got) != fmt.Sprint(want) {
		t.Fatalf("retention_days %v, want %v", got, want)
	}
}

// What reaches ClickHouse is exactly columns of `events`: the ingest's own fields (the time zone, identity) stay behind.
func TestInsertedRowsCarryOnlyTheColumnsOfEvents(t *testing.T) {
	ch := &fakeCH{}
	identify := `{"project_id":"northwind","ts":"2026-10-22T10:00:00Z","received_at":"2026-10-22T10:00:00Z","type":"identify","consented":1,"distinct_id":"user-1","anon_distinct_id":"na-1","person_properties":{"plan":"team"},"tz":"Europe/Kyiv","session_id":"1"}`
	if _, _, _, err := Process(context.Background(), ch, NewPeople(newMemStore()), []Record{rec(1, "northwind", good), rec(2, "northwind", identify)}, nil); err != nil {
		t.Fatal(err)
	}
	cols := eventColumns()
	for _, r := range ch.inserted {
		for k := range r {
			if !cols[k] {
				t.Errorf("%s isn't a column of events", k)
			}
		}
		for _, k := range []string{"event_id", "day", "person_id", "retention_days", "consented"} {
			if _, ok := r[k]; !ok {
				t.Errorf("no %s in %v", k, r)
			}
		}
	}
	if ch.inserted[1]["distinct_id"] != "user-1" || ch.inserted[1]["person_id"] == ZeroUUID {
		t.Fatalf("the identify row: %v", ch.inserted[1])
	}
}

func TestRoutesFoldIdsAndKeepWords(t *testing.T) {
	for in, want := range map[string]string{
		"/":                      "/",
		"/blog/how-to-grow-2025": "/blog/how-to-grow-2025",
		"/order/98765/status":    "/order/:id/status",
		"/invite/3fa85f64-5717-4562-b3fc-2c963f66afa6/accept": "/invite/:id/accept",
		"/reset/[token]":  "/reset/:id",
		"/c/9f86d081884c": "/c/:id",
		"/c/deadbeefcafe": "/c/deadbeefcafe",
	} {
		if got := Route(in); got != want {
			t.Errorf("%s: %s, want %s", in, got, want)
		}
	}
}

func TestTheEventIdComesFromTheEventNotItsArrival(t *testing.T) {
	a, _ := Parse(rec(1, "northwind", good))
	b, _ := Parse(rec(1, "northwind", strings.Replace(good, `"received_at":"2026-10-22T10:00:01Z"`, `"received_at":"2026-10-22T10:09:00Z"`, 1)))
	c, _ := Parse(rec(1, "northwind", strings.Replace(good, "/blog/42", "/blog/43", 1)))
	if a["event_id"] != b["event_id"] || a["event_id"] == c["event_id"] {
		t.Fatalf("%v %v %v", a["event_id"], b["event_id"], c["event_id"])
	}
	if !uuidShape.MatchString(a["event_id"].(string)) {
		t.Fatalf("not a UUID: %v", a["event_id"])
	}
}

var uuidShape = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`)

func TestTokenIsTheSameForTheSameBatch(t *testing.T) {
	a := []Record{rec(5, "", ""), rec(3, "", ""), {Topic: "events", Partition: 1, Offset: 9}}
	b := []Record{{Topic: "events", Partition: 1, Offset: 9}, rec(3, "", ""), rec(5, "", "")}
	if Token(a) != Token(b) || Token(a) != "events/0:3-5,events/1:9-9" {
		t.Fatalf("got %q and %q", Token(a), Token(b))
	}
}

type fakeCH struct {
	rows     int
	token    string
	fail     bool
	inserted []Row
	// MCP rows: what InsertMcp accepted, the token of every call, and an optional refusal by rows
	mcp       []Row
	mcpTokens []string
	mcpErr    func([]Row) error
	// calls records the order of the two inserts: "mcp" and "events"
	calls []string
}

func (f *fakeCH) InsertMcp(_ context.Context, rows []Row, token string) error {
	f.calls = append(f.calls, "mcp")
	f.mcpTokens = append(f.mcpTokens, token)
	if f.mcpErr != nil {
		if err := f.mcpErr(rows); err != nil {
			return err
		}
	}
	f.mcp = append(f.mcp, rows...)
	return nil
}

func (f *fakeCH) Insert(_ context.Context, rows []Row, token string) error {
	f.calls = append(f.calls, "events")
	if f.fail {
		return errors.New("down")
	}
	for _, r := range rows {
		if r["path"] == "/poison" {
			return errors.New("clickhouse 500: Code: 27. DB::Exception: Cannot parse input (CANNOT_PARSE_INPUT_ASSERTION_FAILED)")
		}
	}
	f.rows += len(rows)
	f.token = token
	f.inserted = append(f.inserted, rows...)
	return nil
}

// good2 is another event of the same visit (another page, another moment).
var good2 = strings.Replace(strings.Replace(good, `"path":"/blog/42"`, `"path":"/pricing"`, 1), "10:00:00.123Z", "10:00:05.000Z", 1)

func TestAServerEventRetriedLandsOnce(t *testing.T) {
	// A server event sent again with its own ts has the same session id and another arrival time: one row.
	const order = `{"project_id":"northwind","ts":"2026-10-22T10:00:00Z","received_at":"2026-10-22T10:00:01Z","type":"order","path":"/","is_bot":1,"bot_name":"Server","channel":"Server","session_id":"974904853578787493","distinct_id":"u_42","value_micros":49000000,"currency":"EUR","order_ref":"A-1001","retention_days":90}`
	again := strings.Replace(order, `"received_at":"2026-10-22T10:00:01Z"`, `"received_at":"2026-10-22T10:00:04Z"`, 1)
	if again == order {
		t.Fatal("the fixture didn't change")
	}
	ch := &fakeCH{}
	n, dupes, _, err := Process(context.Background(), ch, nil, []Record{rec(1, "northwind", order), rec(2, "northwind", again)}, NewSeen(10))
	if err != nil || n != 1 || dupes != 1 || ch.rows != 1 {
		t.Fatalf("n=%d dupes=%d rows=%d err=%v", n, dupes, ch.rows, err)
	}
}

func TestTheSameEventDeliveredTwiceLandsOnce(t *testing.T) {
	// The same event again (another arrival time: a retried request, the queue's redelivery) within a batch and
	// in a later batch; a different event of the same visit is kept.
	again := strings.Replace(good, `"received_at":"2026-10-22T10:00:01Z"`, `"received_at":"2026-10-22T10:03:00Z"`, 1)
	if again == good {
		t.Fatal("the fixture didn't change")
	}
	seen := NewSeen(10)
	ch := &fakeCH{}
	n, dupes, _, err := Process(context.Background(), ch, nil, []Record{rec(1, "northwind", good), rec(2, "northwind", again), rec(3, "northwind", good2)}, seen)
	if err != nil || n != 2 || dupes != 1 || ch.rows != 2 {
		t.Fatalf("n=%d dupes=%d rows=%d err=%v", n, dupes, ch.rows, err)
	}
	n, dupes, _, err = Process(context.Background(), ch, nil, []Record{rec(4, "northwind", again)}, seen)
	if err != nil || n != 0 || dupes != 1 || ch.rows != 2 {
		t.Fatalf("a redelivery minutes later must be dropped: n=%d dupes=%d rows=%d err=%v", n, dupes, ch.rows, err)
	}
	// A failed insert remembers nothing: the retry sends the same rows under the same token.
	fresh := NewSeen(10)
	if _, _, _, err := Process(context.Background(), &fakeCH{fail: true}, nil, []Record{rec(5, "northwind", good)}, fresh); err == nil {
		t.Fatal("want the failure")
	}
	if n, dupes, _, _ := Process(context.Background(), &fakeCH{}, nil, []Record{rec(5, "northwind", good)}, fresh); n != 1 || dupes != 0 {
		t.Fatalf("the retry lost its row: n=%d dupes=%d", n, dupes)
	}
	// The window is a ring: the oldest fingerprint goes first.
	ring := NewSeen(2)
	for _, k := range []uint64{1, 2, 3} {
		ring.add(k)
	}
	if ring.has(1) || !ring.has(2) || !ring.has(3) {
		t.Fatal("the ring keeps the last two")
	}
}

func TestProcessSendsBadRowsAside(t *testing.T) {
	ch := &fakeCH{}
	n, _, bad, err := Process(context.Background(), ch, nil, []Record{rec(1, "northwind", good), rec(2, "northwind", `{nope`)}, nil)
	if err != nil || n != 1 || len(bad) != 1 || ch.token != "events/0:1-2" {
		t.Fatalf("n=%d bad=%d err=%v token=%q", n, len(bad), err, ch.token)
	}
	if _, _, _, err := Process(context.Background(), &fakeCH{fail: true}, nil, []Record{rec(1, "northwind", good)}, nil); err == nil {
		t.Fatal("a failed insert must fail the batch, so it isn't committed")
	}
}

func TestADataErrorSendsOnlyTheRowsClickHouseRefusesAside(t *testing.T) {
	ch := &fakeCH{}
	poison := `{"project_id":"northwind","ts":"2026-10-22T10:00:00Z","received_at":"2026-10-22T10:00:00Z","type":"pageview","path":"/poison"}`
	n, _, bad, err := Process(context.Background(), ch, nil, []Record{rec(1, "northwind", good), rec(2, "northwind", poison), rec(3, "northwind", good2)}, nil)
	if err != nil || n != 2 || len(bad) != 1 || string(bad[0].Value) != poison || ch.rows != 2 {
		t.Fatalf("n=%d bad=%d err=%v rows=%d", n, len(bad), err, ch.rows)
	}
	if !isDataError(errors.New("clickhouse 500: Code: 190. DB::Exception: x")) || isDataError(errors.New("dial tcp: connection refused")) || isDataError(errors.New("clickhouse 500: Code: 241. DB::Exception: Memory limit")) {
		t.Fatal("data errors are ClickHouse's refusals of the rows, not the network's or its own limits")
	}
}

func TestAReplayIsCutWhereTheBatchWasPlanned(t *testing.T) {
	recs := []Record{rec(10, "", ""), rec(11, "", ""), rec(12, "", ""), {Topic: "events", Partition: 1, Offset: 5}, {Topic: "events", Partition: 1, Offset: 6}}
	// Partition 0 was planned as 10–11 before a crash: the replay takes exactly 10–11 again; the rest waits.
	batch, rest := Plan(recs, map[string]Span{"events/0": {10, 11}})
	if Token(batch) != "events/0:10-11,events/1:5-6" || len(rest) != 1 || rest[0].Offset != 12 {
		t.Fatalf("batch %q, rest %v", Token(batch), rest)
	}
	// A plan that doesn't start where the records do is an old one: everything goes.
	batch, rest = Plan(recs, map[string]Span{"events/0": {3, 4}})
	if len(batch) != 5 || len(rest) != 0 {
		t.Fatalf("batch %d rest %d", len(batch), len(rest))
	}
}

// A retry storm (BACKLOG E4.8): the edge retries a batch it thinks failed, the queue redelivers, a consumer restarts
// mid-batch. 300 real events, each arriving five times in shuffled batches, some later than others, land 300 times.
func TestARetryStormDoesNotInflateCounts(t *testing.T) {
	const events, copies = 300, 5
	var all []string
	for i := 0; i < events; i++ {
		e := strings.Replace(good, `"path":"/blog/42"`, fmt.Sprintf(`"path":"/p/%d"`, i), 1)
		e = strings.Replace(e, "10:00:00.123Z", fmt.Sprintf("10:%02d:%02d.%03dZ", i/60, i%60, i%1000), 1)
		for c := 0; c < copies; c++ {
			// each copy arrives at its own time: only the arrival differs, as with a real retry
			all = append(all, strings.Replace(e, `"received_at":"2026-10-22T10:00:01Z"`, fmt.Sprintf(`"received_at":"2026-10-22T11:%02d:%02dZ"`, c, i%60), 1))
		}
	}
	rand.New(rand.NewSource(7)).Shuffle(len(all), func(i, j int) { all[i], all[j] = all[j], all[i] })
	seen, ch, offset := NewSeen(200_000), &fakeCH{}, int64(0)
	for len(all) > 0 {
		n := 1 + int(offset%97) // batches of every size
		if n > len(all) {
			n = len(all)
		}
		var batch []Record
		for _, v := range all[:n] {
			offset++
			batch = append(batch, rec(offset, "northwind", v))
		}
		all = all[n:]
		if _, _, _, err := Process(context.Background(), ch, nil, batch, seen); err != nil {
			t.Fatal(err)
		}
	}
	if ch.rows != events {
		t.Fatalf("%d copies of %d events made %d rows", copies, events, ch.rows)
	}
	ids := map[string]bool{}
	for _, r := range ch.inserted {
		ids[r["event_id"].(string)] = true
	}
	if len(ids) != events {
		t.Fatalf("%d distinct events stored, want %d", len(ids), events)
	}
}

// After a restart (E4.8): the window is warmed from what was stored, so a copy arriving after it is still dropped.
func TestAWarmedWindowCatchesACopyAfterARestart(t *testing.T) {
	first := &fakeCH{}
	if _, _, _, err := Process(context.Background(), first, nil, []Record{rec(1, "northwind", good)}, NewSeen(10)); err != nil || first.rows != 1 {
		t.Fatalf("rows=%d err=%v", first.rows, err)
	}
	warm := NewSeen(10)
	warm.Warm([]string{first.inserted[0]["event_id"].(string)})
	again := strings.Replace(good, `"received_at":"2026-10-22T10:00:01Z"`, `"received_at":"2026-10-22T10:09:00Z"`, 1)
	after := &fakeCH{}
	if n, dupes, _, err := Process(context.Background(), after, nil, []Record{rec(9, "northwind", again)}, warm); err != nil || n != 0 || dupes != 1 {
		t.Fatalf("n=%d dupes=%d err=%v", n, dupes, err)
	}
}
