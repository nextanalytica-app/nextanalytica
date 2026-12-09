package main

import (
	"context"
	"errors"
	"strings"
	"testing"
)

// tokenCH is a ClickHouse that honors insert tokens: a row refused for its data fails before deduplication and
// registers no token; an insert under a token already registered is acknowledged and writes nothing.
type tokenCH struct {
	tokens map[string]bool
	stored []Row
	calls  int
	failOn int // the call number that fails on the network, 0 for none
}

func (c *tokenCH) Insert(_ context.Context, rows []Row, token string) error {
	c.calls++
	if c.calls == c.failOn {
		return errors.New("dial tcp 10.0.0.2:8123: connection reset by peer")
	}
	for _, r := range rows {
		if r["path"] == "/poison" {
			return errors.New("clickhouse 500: Code: 27. DB::Exception: Cannot parse input")
		}
	}
	if c.tokens[token] {
		return nil
	}
	if c.tokens == nil {
		c.tokens = map[string]bool{}
	}
	c.tokens[token] = true
	c.stored = append(c.stored, rows...)
	return nil
}

// InsertMcp is never reached here: these batches hold no MCP rows.
func (c *tokenCH) InsertMcp(context.Context, []Row, string) error { return nil }

func (c *tokenCH) paths() string {
	var p []string
	for _, r := range c.stored {
		p = append(p, r["path"].(string))
	}
	return strings.Join(p, " ")
}

// at is a good event with the path "/"+name, at the given offset of events/0.
func at(offset int64, name string) Record {
	return rec(offset, "northwind", strings.Replace(good, `"/blog/42"`, `"/`+name+`"`, 1))
}

// runUntilDone calls Process again until it succeeds, as the consumer loop does, and returns the dead letters of the
// successful attempt.
func runUntilDone(t *testing.T, ch Inserter, batch []Record, seen *Seen) []Record {
	t.Helper()
	for i := 0; i < 5; i++ {
		_, _, bad, err := Process(context.Background(), ch, nil, batch, seen)
		if err == nil {
			return bad
		}
	}
	t.Fatal("still failing after 5 attempts")
	return nil
}

// The claimed sequence: g0 g1 poison g3 at offsets 100-103; ClickHouse refuses the batch for the poison row, the
// one-by-one fallback writes g0, then the third insert (g1) fails on the network; the retry must still store g1 once.
func TestAFallbackRetryAfterATransientErrorStoresEveryGoodEventOnce(t *testing.T) {
	ch := &tokenCH{failOn: 3}
	batch := []Record{at(100, "g0"), at(101, "g1"), at(102, "poison"), at(103, "g3")}
	bad := runUntilDone(t, ch, batch, NewSeen(100))
	if got, want := ch.paths(), "/g0 /g1 /g3"; got != want {
		t.Fatalf("stored %q, want %q", got, want)
	}
	if len(bad) != 1 || bad[0].Offset != 102 {
		t.Fatalf("dead letters %v, want offset 102 only", bad)
	}
}

// The restart shape: A poison B C at 200-203; the fifth insert (C) fails; the next attempt runs with a window warmed
// with A only, as after a restart that read back part of what was stored.
func TestAFallbackRetryAfterARestartStoresEveryGoodEventOnce(t *testing.T) {
	ch := &tokenCH{failOn: 5}
	batch := []Record{at(200, "A"), at(201, "poison"), at(202, "B"), at(203, "C")}
	if _, _, _, err := Process(context.Background(), ch, nil, batch, NewSeen(100)); err == nil {
		t.Fatal("the first attempt should fail on the network")
	}
	warm := NewSeen(100)
	warm.Warm([]string{ch.stored[0]["event_id"].(string)})
	bad := runUntilDone(t, ch, batch, warm)
	if got, want := ch.paths(), "/A /B /C"; got != want {
		t.Fatalf("stored %q, want %q", got, want)
	}
	if len(bad) != 1 || bad[0].Offset != 201 {
		t.Fatalf("dead letters %v, want offset 201 only", bad)
	}
}
