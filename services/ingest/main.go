package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"syscall"
	"time"
	// The project's day is counted in its time zone (§7.1): the zone database travels in the binary, since the
	// distroless image has none.
	_ "time/tzdata"

	"github.com/nextanalytica/nextanalytica/services/ingest/internal/ops"
	"github.com/twmb/franz-go/pkg/kadm"
	"github.com/twmb/franz-go/pkg/kerr"
	"github.com/twmb/franz-go/pkg/kgo"
)

// Settings come from the environment: KAFKA_BROKERS, KAFKA_TOPIC (events), KAFKA_GROUP (ingest),
// KAFKA_DLQ (events-dlq), CLICKHOUSE_URL (http://user:pass@host:8123/db).
func env(k, d string) string {
	if v := os.Getenv(k); v != "" {
		return v
	}
	return d
}

func main() {
	// `ingest health` is the container's healthcheck (distroless has no shell): this process's /readyz.
	if len(os.Args) > 1 && os.Args[1] == "health" {
		if err := ops.Probe("/readyz"); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		return
	}
	// Errors also go to the error tracker (SENTRY_DSN); /healthz and /readyz for the orchestrator.
	log, reporter := ops.Logger("ingest")
	defer reporter.Flush(3 * time.Second)
	health := ops.NewHealth(2 * time.Minute)
	health.Serve(log)
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	if err := Run(ctx, Config{
		Brokers: strings.Split(env("KAFKA_BROKERS", "127.0.0.1:9092"), ","), Topic: env("KAFKA_TOPIC", "events"),
		Group: env("KAFKA_GROUP", "ingest"), DLQ: env("KAFKA_DLQ", "events-dlq"), ClickHouse: ClickHouse{URL: env("CLICKHOUSE_URL", ""), CheckOnly: os.Getenv("INGEST_SCHEMA") == "check"},
		Once: os.Getenv("INGEST_ONCE") == "1", Beat: health.Beat,
	}, log); err != nil && ctx.Err() == nil {
		log.Error("ingest stopped", "error", err.Error())
		reporter.Flush(3 * time.Second)
		os.Exit(1)
	}
}

// Config is what Run needs.
type Config struct {
	Brokers           []string
	Topic, Group, DLQ string
	ClickHouse        ClickHouse
	// Once: stop after the first batch that had records (tests).
	Once bool
	// Dedupe is how many recent rows' fingerprints are kept to drop events delivered twice; 0 means 200,000.
	Dedupe int
	// Beat is called after every poll, also an idle one (readiness); nil in tests.
	Beat func()
}

// Run consumes until the context ends.
func Run(ctx context.Context, c Config, log *slog.Logger) error {
	// The API owns the schema: while it hasn't brought an older database to the file's shape, wait for it.
	for {
		err := c.ClickHouse.Migrate(ctx)
		if err == nil {
			break
		}
		if !errors.Is(err, ErrSchemaBehind) {
			return err
		}
		log.Warn("waiting for the API to bring the schema up to date", "error", err.Error())
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(10 * time.Second):
		}
	}
	cl, err := kgo.NewClient(kgo.SeedBrokers(c.Brokers...), kgo.ConsumerGroup(c.Group), kgo.ConsumeTopics(c.Topic),
		kgo.DisableAutoCommit(), kgo.FetchMaxWait(time.Second), kgo.ConsumeResetOffset(kgo.NewOffset().AtStart()))
	if err != nil {
		return err
	}
	defer cl.Close()
	// The batch waits on its dead letters, so their topic must exist; made here rather than relying on the
	// broker's auto-create (off on managed Kafka) or on a setup script someone forgot.
	if err := EnsureTopic(ctx, kadm.NewClient(cl), c.DLQ); err != nil {
		return fmt.Errorf("dead-letter topic %s: %w", c.DLQ, err)
	}
	log.Info("ingest running", "topic", c.Topic, "group", c.Group)
	planned, err := c.ClickHouse.Planned(ctx, c.Group)
	if err != nil {
		return err
	}
	var pending []Record
	// The last fingerprints inserted, so an event delivered again (the edge's queue retries) lands once.
	seen := NewSeen(c.dedupeWindow())
	// after a restart the window starts from what the last 15 minutes stored, not empty (E4.8)
	if ids, err := c.ClickHouse.Recent(ctx, 15, c.dedupeWindow()); err != nil {
		log.Warn("dedupe window not warmed", "error", err.Error())
	} else {
		seen.Warm(ids)
		log.Info("dedupe window warmed", "events", len(ids))
	}
	// Who each consented visitor is (people.go), cached across batches.
	people := NewPeople(c.ClickHouse)
	for {
		recs, err := poll(ctx, cl, pollWait, c.Beat, log)
		if err != nil {
			return err
		}
		all := pending
		for _, r := range recs {
			all = append(all, Record{Topic: r.Topic, Partition: r.Partition, Offset: r.Offset, Key: r.Key, Value: r.Value})
		}
		if len(all) == 0 {
			continue
		}
		// A replay after a crash is cut where it was planned; the plan is written before the insert.
		batch, rest := Plan(all, planned)
		pending, planned = rest, map[string]Span{}
		if err := c.ClickHouse.Plan(ctx, c.Group, Spans(batch)); err != nil {
			return err
		}
		// Until ClickHouse has the rows, nothing is committed: a failure retries the same batch, same token.
		for attempt := 0; ; attempt++ {
			good, dupes, bad, err := Process(ctx, c.ClickHouse, people, batch, seen)
			if err == nil && len(bad) > 0 {
				// The dead letters must land before the batch is committed, or they are lost; on failure the
				// whole batch is retried (its insert token makes the rows land once).
				var dead []*kgo.Record
				for _, b := range bad {
					dead = append(dead, &kgo.Record{Topic: c.DLQ, Key: b.Key, Value: b.Value})
				}
				if derr := cl.ProduceSync(ctx, dead...).FirstErr(); derr != nil {
					err = fmt.Errorf("dead letters not written: %w", derr)
				}
			}
			if err == nil {
				// Duplicates dropped are counted in the log (the same event delivered twice is never two).
				log.Info("batch", "rows", good, "dead", len(bad), "duplicates", dupes)
				break
			}
			// Retried for ever (dropping events is worse), but past five tries it is an error: someone is told.
			if attempt >= 5 {
				log.Error("insert failing", "error", err.Error(), "attempt", attempt)
			} else {
				log.Warn("insert failed, retrying", "error", err.Error(), "attempt", attempt)
			}
			select {
			case <-ctx.Done():
				return ctx.Err()
			case <-time.After(time.Duration(min(attempt+1, 30)) * time.Second):
			}
		}
		if err := commit(ctx, cl, batch); err != nil {
			log.Warn("commit", "error", err.Error())
		}
		if c.Once {
			return nil
		}
	}
}

// Poller is the one consumer call poll makes (kgo.Client's PollRecords); tests pass a fake.
type Poller interface {
	PollRecords(ctx context.Context, maxPollRecords int) kgo.Fetches
}

// pollWait bounds one poll, well under readiness's two minutes, so an idle consumer still beats.
const pollWait = 30 * time.Second

// poll asks for up to 5,000 records, waiting at most wait, and beats: an idle topic is a turn with no records, not an
// error. The error is the run's context's, once it has ended.
func poll(ctx context.Context, cl Poller, wait time.Duration, beat func(), log *slog.Logger) ([]*kgo.Record, error) {
	pctx, cancel := context.WithTimeout(ctx, wait)
	defer cancel()
	fetches := cl.PollRecords(pctx, 5000)
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	if beat != nil {
		beat()
	}
	for _, e := range fetches.Errors() {
		// The poll's own time limit running out is how an idle wait ends (kgo answers it as a fetch error).
		if pctx.Err() != nil && errors.Is(e.Err, pctx.Err()) {
			continue
		}
		log.Warn("fetch", "topic", e.Topic, "partition", e.Partition, "error", e.Err.Error())
	}
	return fetches.Records(), nil
}

// commit marks a batch's records done: per partition, the offset after its last.
func commit(ctx context.Context, cl *kgo.Client, batch []Record) error {
	return cl.CommitRecords(ctx, commitRecords(batch)...)
}

// commitRecords is one record per partition at its last offset (CommitRecords commits the one after it), with no
// leader epoch. Left at Go's zero value, epoch 0 is committed; on a restart the client checks it against the broker,
// and once the partition's epoch has moved on (a broker restart) that check reports the records as lost and the
// consumer starts the partition again from the beginning, inserting every event a second time.
func commitRecords(batch []Record) []*kgo.Record {
	var rs []*kgo.Record
	for k, sp := range Spans(batch) {
		i := strings.LastIndex(k, "/")
		part, _ := strconv.Atoi(k[i+1:])
		rs = append(rs, &kgo.Record{Topic: k[:i], Partition: int32(part), Offset: sp.Hi, LeaderEpoch: -1})
	}
	return rs
}

// EnsureTopic creates a one-partition topic unless it already exists (with the broker's default replication).
func EnsureTopic(ctx context.Context, adm *kadm.Client, topic string) error {
	res, err := adm.CreateTopic(ctx, 1, -1, nil, topic)
	if err != nil && !errors.Is(err, kerr.TopicAlreadyExists) {
		return err
	}
	if res.Err != nil && !errors.Is(res.Err, kerr.TopicAlreadyExists) {
		return res.Err
	}
	return nil
}

func (c Config) dedupeWindow() int {
	if c.Dedupe > 0 {
		return c.Dedupe
	}
	return 200_000
}
