package main

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
)

// ingest/people/unbounded-in-list-poison-batch: distinct ids and group keys are the visitor's own text, so the IN lists
// of the people reads are cut by their size in bytes as well as by count, and a people read ClickHouse refuses for the
// rows themselves sends only those rows aside instead of stopping the consumer.

// queries is a ClickHouse that answers every SELECT with no rows and keeps each statement it was sent.
func queries(t *testing.T) (ClickHouse, func() []string) {
	t.Helper()
	var mu sync.Mutex
	var got []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		got = append(got, r.URL.Query().Get("query"))
		mu.Unlock()
	}))
	t.Cleanup(srv.Close)
	return ClickHouse{URL: srv.URL}, func() []string { mu.Lock(); defer mu.Unlock(); return append([]string(nil), got...) }
}

// cjk is a distinct id of 200 CJK characters (about 600 bytes of UTF-8), the most the wire allows, unique by i.
func cjk(i int) string {
	return strings.Repeat("一", 196) + fmt.Sprintf("%04d", i)
}

func TestFiveHundredLongCJKIdsMakeQueriesOf64KiBOrLess(t *testing.T) {
	ch, sent := queries(t)
	dids := make([]string, 500)
	for i := range dids {
		dids[i] = cjk(i)
	}
	if _, err := ch.PersonsOf(context.Background(), "p-test", dids); err != nil {
		t.Fatal(err)
	}
	keys := make([]GroupKey, 500)
	for i := range keys {
		keys[i] = GroupKey{"company", cjk(i)}
	}
	if _, err := ch.Groups(context.Background(), "p-test", keys); err != nil {
		t.Fatal(err)
	}
	// Every id and every key is still asked for, each once.
	asked := map[string]int{}
	for _, q := range sent() {
		if len(q) > 64<<10 {
			t.Fatalf("a query of %d bytes", len(q))
		}
		table := strings.Fields(q)[1]
		for i := range 500 {
			asked[table] += strings.Count(q, cjk(i))
		}
	}
	if asked["distinct_id,"] != 500 || asked["group_type,"] != 500 {
		t.Fatalf("asked for %v", asked)
	}
}

func TestShortIdsAreStillAskedFiveHundredAtATime(t *testing.T) {
	ch, sent := queries(t)
	dids := make([]string, 1001)
	for i := range dids {
		dids[i] = fmt.Sprintf("na-%d", i)
	}
	if _, err := ch.PersonsOf(context.Background(), "p-test", dids); err != nil {
		t.Fatal(err)
	}
	if n := len(sent()); n != 3 {
		t.Fatalf("%d queries, want 3", n)
	}
}

// refusing is a people store whose ClickHouse refuses any read that names the id `bad`, as it would a query too large.
type refusing struct {
	*memStore
	bad string
}

func (r refusing) PersonsOf(ctx context.Context, project string, dids []string) (map[string]string, error) {
	for _, d := range dids {
		if d == r.bad {
			return nil, fmt.Errorf("clickhouse 500: Code: 62. DB::Exception: Max query size exceeded: 'x'. (SYNTAX_ERROR)")
		}
	}
	return r.memStore.PersonsOf(ctx, project, dids)
}

func TestAPeopleReadClickHouseRefusesSendsOnlyThoseRowsAside(t *testing.T) {
	store := newMemStore()
	people := NewPeople(refusing{store, "na-poison"})
	ch := &fakeCH{}
	recs := []Record{
		ev(1, "pageview", `,"consented":1,"distinct_id":"na-1"`),
		ev(2, "pageview", `,"consented":1,"distinct_id":"na-poison"`),
		ev(3, "pageview", `,"consented":1,"distinct_id":"na-2"`),
	}
	n, _, bad, err := Process(context.Background(), ch, people, recs, nil)
	if err != nil || n != 2 || len(bad) != 1 || string(bad[0].Value) != string(recs[1].Value) || ch.rows != 2 {
		t.Fatalf("n=%d bad=%d err=%v rows=%d", n, len(bad), err, ch.rows)
	}
	for _, d := range []string{"na-1", "na-2"} {
		if _, ok := store.person(d); !ok {
			t.Fatalf("%s has no person", d)
		}
	}
	// The network or ClickHouse's own limits still fail the batch, so it is retried and not committed.
	store.fail = true
	if _, _, _, err := Process(context.Background(), &fakeCH{}, NewPeople(store), []Record{ev(4, "pageview", `,"consented":1,"distinct_id":"na-3"`)}, nil); err == nil {
		t.Fatal("want the failure")
	}
}
