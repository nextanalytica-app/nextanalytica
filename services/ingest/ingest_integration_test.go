//go:build integration

package main

import (
	"context"
	"fmt"
	"log/slog"
	"net"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/twmb/franz-go/pkg/kadm"
	"github.com/twmb/franz-go/pkg/kgo"
)

// Against the local stack (infra/compose.yaml, `pnpm stack:up`): ClickHouse on 18123 as `na`, in a database of the
// test's own that it drops after; Kafka (Redpanda on 9092) only where one runs, else that test is skipped.
// `go test -count=1 -tags integration ./...`; CLICKHOUSE_TEST_URL and KAFKA_TEST_BROKER point elsewhere.
func chBase() string {
	if u := os.Getenv("CLICKHOUSE_TEST_URL"); u != "" {
		return strings.TrimRight(u, "/")
	}
	return "http://na:dev-only@127.0.0.1:18123"
}

func chAt(db string) ClickHouse { return ClickHouse{URL: chBase() + "/" + db} }

func chExec(t *testing.T, q string) {
	t.Helper()
	if err := chAt("").do(context.Background(), q, nil, nil); err != nil {
		t.Fatalf("%s: %v", q, err)
	}
}

func chRows(t *testing.T, db, q string) []map[string]any {
	t.Helper()
	rows, err := chAt(db).rows(context.Background(), q)
	if err != nil {
		t.Fatalf("%s: %v", q, err)
	}
	return rows
}

func newDB(t *testing.T, kind string) string {
	db := fmt.Sprintf("nextanalytica_it_ingest_%s_%d", kind, time.Now().UnixNano())
	chExec(t, "CREATE DATABASE IF NOT EXISTS "+db)
	t.Cleanup(func() { chExec(t, "DROP DATABASE IF EXISTS "+db) })
	if err := chAt(db).Migrate(context.Background()); err != nil {
		t.Fatal(err)
	}
	return db
}

// The v1 rows in ClickHouse: the project's day, retention, people through identify and a merge, the sessions view, a
// replayed batch landing once.
func TestEventsAndPeopleInClickHouse(t *testing.T) {
	ctx := context.Background()
	db := newDB(t, "people")
	ch := chAt(db)
	people := NewPeople(ch)
	row := func(off int64, ts, typ, fields string) Record {
		return Record{Topic: "events", Partition: 0, Offset: off, Key: []byte("northwind"), Value: []byte(fmt.Sprintf(
			`{"project_id":"northwind","ts":%q,"received_at":%q,"type":%q,"session_id":"%d","visitor_id":"11","path":"/order/42","hostname":"northwind.io","tz":"Europe/Kyiv","retention_days":90,"channel":"Direct","device":"desktop"%s}`,
			ts, ts, typ, 100+off/10, fields))}
	}
	process := func(recs ...Record) {
		t.Helper()
		if _, _, bad, err := Process(ctx, ch, people, recs, nil); err != nil || len(bad) > 0 {
			t.Fatalf("err %v, bad %d", err, len(bad))
		}
	}
	// Before consent, at 23:30 UTC (Kyiv's next day); then the laptop consents and signs in; the phone, then signs in too.
	process(row(1, "2026-10-22T23:30:00Z", "pageview", `,"consented":0`))
	process(
		row(10, "2026-10-23T08:00:00Z", "pageview", `,"consented":1,"distinct_id":"na-laptop"`),
		row(11, "2026-10-23T08:01:00Z", "identify", `,"consented":1,"distinct_id":"user-1","anon_distinct_id":"na-laptop","person_properties":{"email":"ann@example.com"}`),
	)
	process(
		row(20, "2026-10-23T09:00:00Z", "pageview", `,"consented":1,"distinct_id":"na-phone"`),
		row(21, "2026-10-23T09:00:30Z", "set", `,"consented":1,"distinct_id":"na-phone","person_properties":{"device":"phone"}`),
	)
	// A new process for the merge: it reads the phone person's ids from ClickHouse.
	people = NewPeople(ch)
	process(row(30, "2026-10-23T09:05:00Z", "identify", `,"consented":1,"distinct_id":"user-1","anon_distinct_id":"na-phone"`))

	day := chRows(t, db, "SELECT toString(day) AS day, retention_days, toString(person_id) AS p, distinct_id FROM events WHERE consented = 0")
	if len(day) != 1 || day[0]["day"] != "2026-10-23" || fmt.Sprint(day[0]["retention_days"]) != "90" || day[0]["p"] != ZeroUUID || day[0]["distinct_id"] != "" {
		t.Fatalf("the unconsented row: %v", day)
	}
	ids := chRows(t, db, "SELECT distinct_id, toString(person_id) AS p FROM person_distinct_id FINAL WHERE project_id = 'northwind' ORDER BY distinct_id")
	if len(ids) != 3 || ids[0]["p"] != ids[1]["p"] || ids[1]["p"] != ids[2]["p"] {
		t.Fatalf("every id is the survivor's: %v", ids)
	}
	survivor := ids[0]["p"]
	persons := chRows(t, db, "SELECT toString(person_id) AS p, is_identified, properties, retention_days FROM persons FINAL WHERE project_id = 'northwind'")
	if len(persons) != 1 || persons[0]["p"] != survivor || fmt.Sprint(persons[0]["is_identified"]) != "1" || fmt.Sprint(persons[0]["retention_days"]) != "90" ||
		!strings.Contains(persons[0]["properties"].(string), `"email":"ann@example.com"`) || !strings.Contains(persons[0]["properties"].(string), `"device":"phone"`) {
		t.Fatalf("one identified person survives the merge, with both sides' properties: %v", persons)
	}
	// The events keep the person they were written with; reads join through person_distinct_id to the survivor.
	joined := chRows(t, db, "SELECT uniqExact(d.person_id) AS n FROM events AS e INNER JOIN (SELECT distinct_id, person_id FROM person_distinct_id FINAL WHERE project_id = 'northwind') AS d ON e.distinct_id = d.distinct_id WHERE e.project_id = 'northwind'")
	if fmt.Sprint(joined[0]["n"]) != "1" {
		t.Fatalf("events join to one person: %v", joined)
	}
	// The sessions view: visits, not identity events; route folded.
	sess := chRows(t, db, "SELECT session_id, sum(pageviews) AS pv, finalizeAggregation(entry_route) AS route FROM sessions WHERE project_id = 'northwind' GROUP BY session_id, entry_route ORDER BY session_id")
	if len(sess) != 3 || fmt.Sprint(sess[0]["pv"]) != "1" || sess[0]["route"] != "/order/:id" {
		t.Fatalf("sessions: %v", sess)
	}
	// The same batch twice (a crash after the insert, before the commit): it lands once, in the view too.
	again := []Record{row(40, "2026-10-23T10:00:00Z", "pageview", `,"consented":0`), row(41, "2026-10-23T10:00:05Z", "pageview", `,"consented":0,"path":"/x"`)}
	for range 2 {
		if _, _, _, err := Process(ctx, ch, people, again, nil); err != nil {
			t.Fatal(err)
		}
	}
	n := chRows(t, db, "SELECT count() AS n FROM events WHERE session_id = 104")
	if fmt.Sprint(n[0]["n"]) != "2" {
		t.Fatalf("a replayed batch must land once: %v rows", n)
	}
	// The view's table drops the replayed block too: a replicated table deduplicates by its own window.
	if pv := chRows(t, db, "SELECT sum(pageviews) AS n FROM sessions WHERE session_id = 104"); fmt.Sprint(pv[0]["n"]) != "2" {
		t.Fatalf("the view counted the replay: %v page views", pv)
	}
}

func kafkaBroker(t *testing.T) string {
	b := os.Getenv("KAFKA_TEST_BROKER")
	if b == "" {
		b = "127.0.0.1:9092"
	}
	c, err := net.DialTimeout("tcp", b, time.Second)
	if err != nil {
		t.Skipf("no Kafka at %s (the local stack has none by default): %v", b, err)
	}
	c.Close()
	return b
}

func TestKafkaToClickHouse(t *testing.T) {
	broker := kafkaBroker(t)
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()
	db := newDB(t, "kafka")
	topic, project := fmt.Sprintf("it-events-%d", time.Now().UnixNano()), fmt.Sprintf("it%d", time.Now().UnixNano()%1e9)
	cl, err := kgo.NewClient(kgo.SeedBrokers(broker))
	if err != nil {
		t.Fatal(err)
	}
	defer cl.Close()
	adm := kadm.NewClient(cl)
	if _, err := adm.CreateTopic(ctx, 1, 1, nil, topic); err != nil {
		t.Fatal(err)
	}
	defer adm.DeleteTopics(context.Background(), topic, topic+"-dlq")
	now := time.Now().UTC().Format(time.RFC3339Nano)
	for i, v := range []string{
		fmt.Sprintf(`{"project_id":%q,"ts":%q,"received_at":%q,"type":"pageview","path":"/","session_id":"12345678901234567890","visitor_id":"1","pageview_id":"2","channel":"Direct"}`, project, now, now),
		fmt.Sprintf(`{"project_id":%q,"ts":%q,"received_at":%q,"type":"click","name":"outbound","target_host":"github.com","path":"/","session_id":"12345678901234567890"}`, project, now, now),
		`{broken`,
	} {
		if err := cl.ProduceSync(ctx, &kgo.Record{Topic: topic, Key: []byte(project), Value: []byte(v)}).FirstErr(); err != nil {
			t.Fatal(i, err)
		}
	}
	if err := Run(ctx, Config{Brokers: []string{broker}, Topic: topic, Group: topic + "-g", DLQ: topic + "-dlq", ClickHouse: chAt(db), Once: true}, slog.Default()); err != nil {
		t.Fatal(err)
	}
	got, _ := chAt(db).text(ctx, "SELECT count() FROM events WHERE project_id = "+lit(project)+" FORMAT TSV")
	if strings.TrimSpace(got) != "2" {
		t.Fatalf("want 2 rows for the project, got %s", got)
	}
}
