package ops

import (
	"bytes"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestDSN(t *testing.T) {
	r, err := NewReporter("https://abc123@errors.example.com/42", "ingest", "staging")
	if err != nil {
		t.Fatal(err)
	}
	if r.endpoint != "https://errors.example.com/api/42/envelope/" || r.key != "abc123" {
		t.Fatalf("endpoint %q key %q", r.endpoint, r.key)
	}
	if _, err := NewReporter("not a dsn", "x", "y"); err == nil {
		t.Fatal("a bad DSN must be refused")
	}
	if r, err := NewReporter("", "x", "y"); r != nil || err != nil {
		t.Fatal("no DSN: no reporter, no error")
	}
}

func TestErrorLogsReachTheTrackerOnceAMinuteRedacted(t *testing.T) {
	var mu sync.Mutex
	var bodies []string
	var auth string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		b, _ := io.ReadAll(req.Body)
		mu.Lock()
		bodies = append(bodies, string(b))
		auth = req.Header.Get("X-Sentry-Auth")
		mu.Unlock()
		w.WriteHeader(200)
	}))
	defer srv.Close()
	dsn := strings.Replace(srv.URL, "http://", "http://key1@", 1) + "/7"
	r, err := NewReporter(dsn, "ingest", "test")
	if err != nil {
		t.Fatal(err)
	}
	var out bytes.Buffer
	log := slog.New(NewHandler(slog.NewJSONHandler(&out, nil), r))
	log.Info("fine")
	log.Error("insert failed", "error", "Post \"http://nextanalytica:secretpw@clickhouse:8123/?q\": refused", "attempt", 6)
	log.Error("insert failed", "error", "again")
	log.With("project", "x").Warn("not an error")
	r.Flush(2 * time.Second)
	mu.Lock()
	defer mu.Unlock()
	if len(bodies) != 1 {
		t.Fatalf("want one event (the repeat within a minute is dropped), got %d", len(bodies))
	}
	if strings.Contains(bodies[0], "secretpw") {
		t.Fatal("the URL's password reached the tracker")
	}
	if !strings.Contains(bodies[0], `"type":"event"`) || !strings.Contains(bodies[0], "insert failed") || !strings.Contains(bodies[0], `"service":"ingest"`) {
		t.Fatalf("envelope: %s", bodies[0])
	}
	if !strings.Contains(auth, "sentry_key=key1") {
		t.Fatalf("auth header: %s", auth)
	}
	if !strings.Contains(out.String(), "insert failed") {
		t.Fatal("the log line itself is still written")
	}
}

func TestHealthIsReadyOnlyWhileBeating(t *testing.T) {
	h := NewHealth(50 * time.Millisecond)
	srv := httptest.NewServer(h.Mux())
	defer srv.Close()
	get := func(p string) int {
		r, err := http.Get(srv.URL + p)
		if err != nil {
			t.Fatal(err)
		}
		r.Body.Close()
		return r.StatusCode
	}
	if get("/healthz") != 200 || get("/readyz") != 503 {
		t.Fatal("alive at once, ready only after the first beat")
	}
	h.Beat()
	if get("/readyz") != 200 {
		t.Fatal("ready after a beat")
	}
	time.Sleep(80 * time.Millisecond)
	if get("/readyz") != 503 {
		t.Fatal("stale beat: not ready")
	}
}

// On a distroless image the container's healthcheck is the binary itself (`/ingest health`): it asks its own
// endpoint at HEALTH_ADDR and fails unless the answer is 200.
func TestProbeAsksTheProcessOwnEndpoint(t *testing.T) {
	h := NewHealth(time.Minute)
	srv := httptest.NewServer(h.Mux())
	defer srv.Close()
	t.Setenv("HEALTH_ADDR", strings.TrimPrefix(srv.URL, "http://"))
	if err := Probe("/healthz"); err != nil {
		t.Fatalf("alive: %v", err)
	}
	if err := Probe("/readyz"); err == nil {
		t.Fatal("not ready before the first beat")
	}
	h.Beat()
	if err := Probe("/readyz"); err != nil {
		t.Fatalf("ready after a beat: %v", err)
	}
	t.Setenv("HEALTH_ADDR", "127.0.0.1:1")
	if err := Probe("/healthz"); err == nil {
		t.Fatal("nothing listening: unhealthy")
	}
}

// The sources' and connectors' tokens are masked too (security review 2026-11-29).
func TestRedactMasksConnectorTokens(t *testing.T) {
	for _, tok := range []string{"ya29.a0AfB_byC1x2y3z4w5v6u7t8s9r0q", "1//0gLz3Kd9xYwVqPq-Abc123defGhi456", "EAAGm0PX4ZCpsBAKZCx1y2z3w4v5u6t7s8r9q0p", "AKIAIOSFODNN7EXAMPLE"} {
		if out := Redact("refused: " + tok); strings.Contains(out, tok) {
			t.Errorf("Redact kept %q: %q", tok, out)
		}
	}
}
