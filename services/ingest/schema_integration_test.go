//go:build integration

package main

import (
	"context"
	"errors"
	"fmt"
	"os"
	"strings"
	"testing"
	"time"
)

// On the local stack: the ingest makes a new database whole, and waits (changing nothing) on an older one until the
// API has brought it to the file's shape. Each database is its own and dropped after.
func TestMigrateWaitsForTheAPIOnAnOlderDatabase(t *testing.T) {
	ctx := context.Background()
	stamp := time.Now().UnixNano()
	fresh, old := fmt.Sprintf("nextanalytica_it_ingest_new_%d", stamp), fmt.Sprintf("nextanalytica_it_ingest_old_%d", stamp)
	for _, db := range []string{fresh, old} {
		chExec(t, "CREATE DATABASE IF NOT EXISTS "+db)
		defer chExec(t, "DROP DATABASE IF EXISTS "+db)
	}

	// A new database: every table made; a second start changes nothing.
	if err := chAt(fresh).Migrate(ctx); err != nil {
		t.Fatal(err)
	}
	if err := chAt(fresh).Migrate(ctx); err != nil {
		t.Fatal(err)
	}
	if missing, err := chAt(fresh).missingColumns(ctx); err != nil || len(missing) > 0 {
		t.Fatalf("a database the ingest made lacks %v (%v)", missing, err)
	}

	// The crawl columns and rollup are there after two applications of the file.
	if got, _ := chAt(fresh).text(ctx, "SELECT count() FROM system.columns WHERE database = currentDatabase() AND ((table = 'events' AND name IN ('bot_owner', 'bot_purpose', 'bot_verified', 'bot_sender', 'bytes')) OR table = 'r_crawls_daily') FORMAT TSV"); strings.TrimSpace(got) != "19" {
		t.Fatalf("want 5 crawl columns on events and 14 on r_crawls_daily, got %q", got)
	}

	// An older database (the shape before v1): the ingest waits and names what's missing.
	sql, err := os.ReadFile("schema-history/0000-before-v1.sql")
	if err != nil {
		t.Fatal(err)
	}
	for _, q := range statements(string(sql)) {
		if err := chAt(old).do(ctx, q, nil, nil); err != nil {
			t.Fatal(err)
		}
	}
	before, _ := chAt(old).text(ctx, "SELECT count() FROM system.columns WHERE database = currentDatabase() FORMAT TSV")
	err = chAt(old).Migrate(ctx)
	if !errors.Is(err, ErrSchemaBehind) || !strings.Contains(err.Error(), "events.") {
		t.Fatalf("want ErrSchemaBehind naming events' columns, got %v", err)
	}
	after, _ := chAt(old).text(ctx, "SELECT count() FROM system.columns WHERE database = currentDatabase() FORMAT TSV")
	if before != after {
		t.Fatalf("the ingest changed an older database: %s columns, then %s", strings.TrimSpace(before), strings.TrimSpace(after))
	}
	missing, err := chAt(old).missingColumns(ctx)
	if err != nil {
		t.Fatal(err)
	}
	for _, c := range []string{"events.event_id", "events.distinct_id", "events.person_id", "events.retention_days", "sessions.person_id"} {
		if !strings.Contains(strings.Join(missing, ","), c) {
			t.Errorf("%s not reported missing: %v", c, missing)
		}
	}
}

// A batch inserted twice lands once, view included: the same records processed twice (a crash after the insert, before
// the commit) give the same rows in events and the same page views in sessions, on the replicated tables.
func TestABatchInsertedTwiceLandsOnce(t *testing.T) {
	ctx := context.Background()
	db := fmt.Sprintf("nextanalytica_it_ingest_twice_%d", time.Now().UnixNano())
	chExec(t, "CREATE DATABASE IF NOT EXISTS "+db)
	defer chExec(t, "DROP DATABASE IF EXISTS "+db+" SYNC")
	ch := chAt(db)
	if err := ch.Migrate(ctx); err != nil {
		t.Fatal(err)
	}
	rec := func(off int64, path string) Record {
		return Record{Topic: "events", Partition: 0, Offset: off, Key: []byte("northwind"), Value: []byte(fmt.Sprintf(
			`{"project_id":"northwind","ts":"2026-12-05T10:00:0%dZ","received_at":"2026-12-05T10:00:0%dZ","type":"pageview","session_id":"7","visitor_id":"11","path":%q,"hostname":"northwind.io","tz":"UTC","retention_days":90,"channel":"Direct","device":"desktop","consented":0}`,
			off, off, path))}
	}
	batch := []Record{rec(1, "/"), rec(2, "/pricing")}
	people := NewPeople(ch)
	for range 2 {
		if _, _, _, err := Process(ctx, ch, people, batch, nil); err != nil {
			t.Fatal(err)
		}
	}
	if n := chRows(t, db, "SELECT count() AS n FROM events"); fmt.Sprint(n[0]["n"]) != "2" {
		t.Fatalf("events: %v rows, want 2", n)
	}
	if pv := chRows(t, db, "SELECT sum(pageviews) AS n FROM sessions"); fmt.Sprint(pv[0]["n"]) != "2" {
		t.Fatalf("sessions: %v page views, want 2", pv)
	}
}
