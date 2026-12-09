// Package ops is what every Go service needs to be watched: error-level logs also go to the error tracker
// over the Sentry protocol (Sentry or a self-hosted GlitchTip, chosen by SENTRY_DSN; nothing is sent without it),
// redacted and at most once a minute per message; and /healthz, /readyz for the orchestrator.
package ops

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strings"
	"sync"
	"time"
)

// Reporter sends events to a Sentry-protocol endpoint.
type Reporter struct {
	endpoint, key        string
	service, environment string
	release              string
	client               *http.Client
	mu                   sync.Mutex
	last                 map[string]time.Time
	wg                   sync.WaitGroup
}

// NewReporter parses a DSN (https://KEY@HOST/PROJECT). An empty DSN gives no reporter and no error.
func NewReporter(dsn, service, environment string) (*Reporter, error) {
	if strings.TrimSpace(dsn) == "" {
		return nil, nil
	}
	u, err := url.Parse(dsn)
	if err != nil || u.User == nil || u.User.Username() == "" || u.Host == "" || strings.Trim(u.Path, "/") == "" {
		return nil, errors.New("SENTRY_DSN isn't a DSN like https://KEY@HOST/PROJECT")
	}
	project := strings.Trim(u.Path, "/")
	return &Reporter{
		endpoint: u.Scheme + "://" + u.Host + "/api/" + project + "/envelope/", key: u.User.Username(),
		service: service, environment: environment, release: os.Getenv("RELEASE"),
		client: &http.Client{Timeout: 5 * time.Second}, last: map[string]time.Time{},
	}, nil
}

var (
	userinfo = regexp.MustCompile(`://[^/\s:@]+:[^/\s@]+@`)
	keyish   = regexp.MustCompile(`(?i)(sk-ant-[\w-]+|sk_(live|test)_\w+|whsec_\w+|re_[A-Za-z0-9]{12,}|ya29\.[\w-]{16,}|1//[\w-]{16,}|EAA[A-Za-z0-9]{16,}|AKIA[0-9A-Z]{16}|Bearer\s+[\w.-]+|token=[\w.-]+)`)
)

// Redact takes credentials out of a text (URLs' user:password, key-shaped strings).
func Redact(s string) string {
	return keyish.ReplaceAllString(userinfo.ReplaceAllString(s, "://[redacted]@"), "[redacted]")
}

func eventID() string {
	b := make([]byte, 16)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

// Report sends one event (asynchronously); the same message again within a minute is dropped.
func (r *Reporter) Report(msg string, attrs map[string]string) {
	if r == nil {
		return
	}
	r.mu.Lock()
	if t, ok := r.last[msg]; ok && time.Since(t) < time.Minute {
		r.mu.Unlock()
		return
	}
	r.last[msg] = time.Now()
	r.mu.Unlock()
	extra := map[string]string{}
	for k, v := range attrs {
		extra[k] = Redact(v)
	}
	id := eventID()
	ev := map[string]any{
		"event_id": id, "timestamp": float64(time.Now().UnixMilli()) / 1000, "platform": "go", "level": "error",
		"logger": r.service, "environment": r.environment, "release": r.release,
		"message": map[string]string{"formatted": Redact(msg)}, "tags": map[string]string{"service": r.service}, "extra": extra,
	}
	head, _ := json.Marshal(map[string]string{"event_id": id, "sent_at": time.Now().UTC().Format(time.RFC3339)})
	item, _ := json.Marshal(map[string]string{"type": "event"})
	body, _ := json.Marshal(ev)
	payload := bytes.Join([][]byte{head, item, body, nil}, []byte("\n"))
	r.wg.Add(1)
	go func() {
		defer r.wg.Done()
		req, err := http.NewRequest(http.MethodPost, r.endpoint, bytes.NewReader(payload))
		if err != nil {
			return
		}
		req.Header.Set("Content-Type", "application/x-sentry-envelope")
		req.Header.Set("X-Sentry-Auth", "Sentry sentry_version=7, sentry_key="+r.key+", sentry_client=nextanalytica-go/1.0")
		if res, err := r.client.Do(req); err == nil {
			res.Body.Close()
		}
	}()
}

// Flush waits up to d for events in flight.
func (r *Reporter) Flush(d time.Duration) {
	if r == nil {
		return
	}
	done := make(chan struct{})
	go func() { r.wg.Wait(); close(done) }()
	select {
	case <-done:
	case <-time.After(d):
	}
}

// Handler wraps a slog.Handler: error-level records also go to the reporter.
type Handler struct {
	next  slog.Handler
	r     *Reporter
	attrs []slog.Attr
}

// NewHandler wraps next.
func NewHandler(next slog.Handler, r *Reporter) *Handler { return &Handler{next: next, r: r} }

func (h *Handler) Enabled(ctx context.Context, l slog.Level) bool { return h.next.Enabled(ctx, l) }

func (h *Handler) Handle(ctx context.Context, rec slog.Record) error {
	if rec.Level >= slog.LevelError && h.r != nil {
		attrs := map[string]string{}
		for _, a := range h.attrs {
			attrs[a.Key] = a.Value.String()
		}
		rec.Attrs(func(a slog.Attr) bool { attrs[a.Key] = a.Value.String(); return true })
		h.r.Report(rec.Message, attrs)
	}
	return h.next.Handle(ctx, rec)
}

func (h *Handler) WithAttrs(as []slog.Attr) slog.Handler {
	return &Handler{next: h.next.WithAttrs(as), r: h.r, attrs: append(append([]slog.Attr{}, h.attrs...), as...)}
}

func (h *Handler) WithGroup(name string) slog.Handler {
	return &Handler{next: h.next.WithGroup(name), r: h.r, attrs: h.attrs}
}

// Logger is the service's logger: JSON lines on stdout, errors to the tracker when SENTRY_DSN is set.
func Logger(service string) (*slog.Logger, *Reporter) {
	r, err := NewReporter(os.Getenv("SENTRY_DSN"), service, envOr("SENTRY_ENVIRONMENT", "development"))
	base := slog.NewJSONHandler(os.Stdout, nil)
	log := slog.New(NewHandler(base, r))
	if err != nil {
		log.Warn("error tracker off", "error", err.Error())
	}
	return log, r
}

func envOr(k, d string) string {
	if v := os.Getenv(k); v != "" {
		return v
	}
	return d
}

// Health answers /healthz (the process is up) and /readyz (it did its work within maxAge).
type Health struct {
	mu     sync.Mutex
	last   time.Time
	maxAge time.Duration
}

// NewHealth is ready once Beat is called, and stays ready while beats are newer than maxAge.
func NewHealth(maxAge time.Duration) *Health { return &Health{maxAge: maxAge} }

// Beat marks a unit of work done (a poll, a round).
func (h *Health) Beat() { h.mu.Lock(); h.last = time.Now(); h.mu.Unlock() }

// Mux serves the two endpoints.
func (h *Health) Mux() *http.ServeMux {
	m := http.NewServeMux()
	m.HandleFunc("/healthz", func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(200); _, _ = w.Write([]byte("ok")) })
	m.HandleFunc("/readyz", func(w http.ResponseWriter, _ *http.Request) {
		h.mu.Lock()
		ok := !h.last.IsZero() && time.Since(h.last) <= h.maxAge
		h.mu.Unlock()
		if !ok {
			w.WriteHeader(503)
			_, _ = w.Write([]byte("not ready"))
			return
		}
		w.WriteHeader(200)
		_, _ = w.Write([]byte("ready"))
	})
	return m
}

// Serve starts the health endpoints on HEALTH_ADDR (default :8081) in the background.
func (h *Health) Serve(log *slog.Logger) {
	addr := envOr("HEALTH_ADDR", ":8081")
	srv := &http.Server{Addr: addr, Handler: h.Mux(), ReadHeaderTimeout: 5 * time.Second}
	go func() {
		if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Warn("health endpoints off", "addr", addr, "error", err.Error())
		}
	}()
}

// Probe asks this process's own health endpoint (HEALTH_ADDR, default :8081) for path and fails unless it answers 200:
// the container healthcheck on a distroless image, which has no shell, curl or wget (`/ingest health`).
func Probe(path string) error {
	addr := envOr("HEALTH_ADDR", ":8081")
	if strings.HasPrefix(addr, ":") {
		addr = "127.0.0.1" + addr
	}
	c := &http.Client{Timeout: 3 * time.Second}
	r, err := c.Get("http://" + addr + path)
	if err != nil {
		return err
	}
	defer r.Body.Close()
	if r.StatusCode != http.StatusOK {
		return errors.New(path + " answered " + r.Status)
	}
	return nil
}
