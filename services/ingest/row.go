package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Row is one event as the edge writes it (apps/edge/src/collect.ts): the `events` columns it knows, empty ones left
// out, plus a few fields for the ingest alone (`tz`, and the identity fields of identify, set and group events). Parse
// checks what it must and completes the row; Insert keeps only the columns of `events` (schema.sql).
type Row map[string]any

// types are the v1 event types (DATA-ARCHITECTURE §7.2, §7.18). Anything else goes to the dead-letter topic.
var types = map[string]bool{"pageview": true, "leave": true, "click": true, "form": true, "vital": true, "error": true,
	"custom": true, "order": true, "identify": true, "group": true, "set": true, "crawl": true}

// ZeroUUID is the person of an event before consent.
const ZeroUUID = "00000000-0000-0000-0000-000000000000"

const chTime = "2006-01-02 15:04:05.000"

// Parse checks one record and completes its row: times in ClickHouse's format, `day` in the project's time zone,
// `retention_days`, `route`, the consent flag, and the event's id. It returns why a record is refused.
func Parse(r Record) (Row, error) {
	row := Row{}
	dec := json.NewDecoder(bytes.NewReader(r.Value))
	dec.UseNumber()
	if err := dec.Decode(&row); err != nil {
		return row, fmt.Errorf("not JSON: %w", err)
	}
	project, _ := row["project_id"].(string)
	typ, _ := row["type"].(string)
	if project == "" || !types[typ] {
		return row, fmt.Errorf("missing project or a known type")
	}
	// Kafka's REST proxy writes JSON keys (the project in quotes); a producer may write it plain.
	key := string(r.Key)
	if uq, err := strconv.Unquote(key); err == nil && strings.HasPrefix(key, `"`) {
		key = uq
	}
	if key != "" && key != project {
		return row, fmt.Errorf("key %q isn't the row's project %q", r.Key, project)
	}
	times := map[string]time.Time{}
	for _, k := range []string{"ts", "received_at"} {
		v, ok := row[k].(string)
		if !ok {
			return row, fmt.Errorf("no %s", k)
		}
		parsed, err := time.Parse(time.RFC3339Nano, v)
		if err != nil {
			return row, fmt.Errorf("bad time %q", v)
		}
		times[k] = parsed.UTC()
		row[k] = parsed.UTC().Format(chTime)
	}
	// The project's own day (§7.1 rule 2): the edge stamps the project's time zone; an unknown one counts in UTC.
	tz, _ := row["tz"].(string)
	row["day"] = times["ts"].In(Location(tz)).Format("2006-01-02")
	row["retention_days"] = retention(row["retention_days"])
	if path, _ := row["path"].(string); path != "" {
		if route, _ := row["route"].(string); route == "" {
			row["route"] = Route(path)
		}
	}
	// Before consent there is no distinct id and no person (§7.18): whatever a sender put there is dropped.
	if truthy(row["consented"]) {
		row["consented"] = 1
	} else {
		row["consented"] = 0
		for _, k := range []string{"distinct_id", "anon_distinct_id", "person_properties", "group_type", "group_key", "group_properties"} {
			delete(row, k)
		}
	}
	row["person_id"] = ZeroUUID
	row["event_id"] = EventID(row)
	return row, nil
}

// defaultRetentionDays is a project's history when the edge stamped none: DEFAULT_RETENTION_DAYS in
// packages/core/src/retention.ts (13 months with a margin).
const defaultRetentionDays = 400

// retention is the row's retention_days as the edge stamped it, or the default 400 days.
func retention(v any) int {
	n, err := strconv.Atoi(fmt.Sprint(v))
	if err != nil || n < 1 || n > 65535 {
		return defaultRetentionDays
	}
	return n
}

func truthy(v any) bool {
	switch x := v.(type) {
	case bool:
		return x
	case json.Number:
		return x.String() == "1"
	case string:
		return x == "1" || x == "true"
	case int:
		return x == 1
	case float64:
		return x == 1
	}
	return false
}

var locations sync.Map

// Location is the time zone by its IANA name, cached; an empty or unknown name is UTC.
func Location(name string) *time.Location {
	if name == "" || name == "UTC" {
		return time.UTC
	}
	if l, ok := locations.Load(name); ok {
		return l.(*time.Location)
	}
	l, err := time.LoadLocation(name)
	if err != nil {
		l = time.UTC
	}
	locations.Store(name, l)
	return l
}

var (
	uuidSeg  = regexp.MustCompile(`^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$`)
	hexSeg   = regexp.MustCompile(`^[0-9a-fA-F]{12,}$`)
	digitRun = regexp.MustCompile(`\d`)
)

// Route folds the ids out of a path, so pages with the same shape group together: numbers, UUIDs, long hex runs and
// what the scrub replaced (`[token]`, `[email]`, `[number]`) become `:id`. Words and slugs stay.
func Route(path string) string {
	if path == "" || path == "/" {
		return path
	}
	parts := strings.Split(path, "/")
	for i, p := range parts {
		if p == "" {
			continue
		}
		_, numErr := strconv.ParseUint(p, 10, 64)
		switch {
		case numErr == nil, uuidSeg.MatchString(p), hexSeg.MatchString(p) && digitRun.MatchString(p),
			strings.HasPrefix(p, "[") && strings.HasSuffix(p, "]"):
			parts[i] = ":id"
		}
	}
	return strings.Join(parts, "/")
}

// canonical is the row as JSON with sorted keys, without the time it arrived and the ids the ingest gives it: the
// same event sent twice has the same canonical form.
func canonical(r Row) []byte {
	c := make(Row, len(r))
	for k, v := range r {
		if k != "received_at" && k != "event_id" && k != "person_id" {
			c[k] = v
		}
	}
	b, _ := json.Marshal(c)
	return b
}

// EventID is the event's id, made from its content (SHA-256, shaped as a UUID): the same event delivered twice gets
// the same id, so the id is also the dedupe key.
func EventID(r Row) string {
	h := sha256.Sum256(canonical(r))
	h[6] = (h[6] & 0x0f) | 0x80 // version 8: a custom, hash-based UUID (RFC 9562)
	h[8] = (h[8] & 0x3f) | 0x80
	return uuidString(h[:16])
}

func uuidString(b []byte) string {
	s := hex.EncodeToString(b)
	return s[0:8] + "-" + s[8:12] + "-" + s[12:16] + "-" + s[16:20] + "-" + s[20:32]
}

var (
	eventColumnsOnce sync.Once
	eventColumnSet   map[string]bool
)

// eventColumns are the columns of `events` in the shared file: exactly what an insert carries.
func eventColumns() map[string]bool {
	eventColumnsOnce.Do(func() {
		eventColumnSet = map[string]bool{}
		for _, t := range declaredColumns(schemaSQL) {
			if t.name == "events" {
				for _, c := range t.columns {
					eventColumnSet[c] = true
				}
			}
		}
	})
	return eventColumnSet
}

// columnsOnly is the row cut to the columns of `events`: the ingest's own fields (tz, identity) stay behind.
func columnsOnly(r Row) Row {
	cols := eventColumns()
	out := make(Row, len(r))
	for k, v := range r {
		if cols[k] {
			out[k] = v
		}
	}
	return out
}
