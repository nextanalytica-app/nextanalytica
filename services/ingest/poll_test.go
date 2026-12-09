package main

import (
	"bytes"
	"context"
	"errors"
	"log/slog"
	"strings"
	"testing"
	"time"

	"github.com/twmb/franz-go/pkg/kgo"
)

// idleKafka is a topic with nothing new: like kgo's PollRecords, a poll waits until its context ends and then answers
// with that context's error as a fetch.
type idleKafka struct{}

func (idleKafka) PollRecords(ctx context.Context, _ int) kgo.Fetches {
	<-ctx.Done()
	return kgo.NewErrFetch(ctx.Err())
}

// brokenKafka answers at once with a partition's own fetch error.
type brokenKafka struct{ err error }

func (b brokenKafka) PollRecords(context.Context, int) kgo.Fetches {
	return kgo.Fetches{{Topics: []kgo.FetchTopic{{Topic: "events", Partitions: []kgo.FetchPartition{{Partition: 3, Err: b.err}}}}}}
}

func quietLog() (*slog.Logger, *bytes.Buffer) {
	var buf bytes.Buffer
	return slog.New(slog.NewJSONHandler(&buf, nil)), &buf
}

// pollWithin runs one poll and fails the test if it is still waiting after limit.
func pollWithin(t *testing.T, limit time.Duration, f func() ([]*kgo.Record, error)) ([]*kgo.Record, error) {
	t.Helper()
	type result struct {
		recs []*kgo.Record
		err  error
	}
	done := make(chan result, 1)
	go func() { r, err := f(); done <- result{r, err} }()
	select {
	case r := <-done:
		return r.recs, r.err
	case <-time.After(limit):
		t.Fatalf("the poll was still waiting after %s", limit)
		return nil, nil
	}
}

// The pilot's ingest showed unhealthy while it was fine but idle: the poll waited for records for ever, so it never
// beat and /readyz answered 503 two minutes in.
func TestAnIdlePollStillBeatsAndIsNoError(t *testing.T) {
	log, out := quietLog()
	beats := 0
	recs, err := pollWithin(t, 2*time.Second, func() ([]*kgo.Record, error) {
		return poll(context.Background(), idleKafka{}, 20*time.Millisecond, func() { beats++ }, log)
	})
	if err != nil || len(recs) != 0 {
		t.Fatalf("an idle poll is no records and no error, got %d records, %v", len(recs), err)
	}
	if beats != 1 {
		t.Fatalf("an idle poll beats once, got %d", beats)
	}
	if out.Len() != 0 {
		t.Fatalf("the poll's own time limit is not a fetch warning, logged %s", out)
	}
}

func TestTheRunsContextEndingStillStopsThePoll(t *testing.T) {
	log, out := quietLog()
	ctx, cancel := context.WithCancel(context.Background())
	time.AfterFunc(20*time.Millisecond, cancel)
	beats := 0
	_, err := pollWithin(t, 2*time.Second, func() ([]*kgo.Record, error) {
		return poll(ctx, idleKafka{}, time.Minute, func() { beats++ }, log)
	})
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("a cancelled run ends the loop with its context's error, got %v", err)
	}
	if beats != 0 || out.Len() != 0 {
		t.Fatalf("a stopping run neither beats nor warns, beats %d, logged %s", beats, out)
	}
}

func TestARealFetchErrorIsStillAWarning(t *testing.T) {
	log, out := quietLog()
	if _, err := poll(context.Background(), brokenKafka{errors.New("broker gone")}, time.Minute, nil, log); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(out.String(), `"msg":"fetch"`) || !strings.Contains(out.String(), "broker gone") {
		t.Fatalf("a partition's fetch error is logged, got %s", out)
	}
}
