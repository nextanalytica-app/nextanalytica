// Package main is the ingest service (v1 schema, DATA-ARCHITECTURE §7.3): Kafka "events" → ClickHouse "events".
//
// It reads batches from the topic as a consumer group, checks each row and completes it (the project's day, the
// event's id, the person behind a consented visitor, people.go), inserts the good ones in one INSERT with a
// deduplication token made of the batch's partitions and offsets (so a batch inserted twice after a crash lands once),
// sends rows it can't read to a dead-letter topic, and commits offsets only after ClickHouse has the rows: at least
// once from Kafka, exactly once in the table.
package main

import (
	"bytes"
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
)

//go:embed schema.sql
var schemaSQL string

// Record is a message as the consumer hands it over: where it came from, and its value.
type Record struct {
	Topic     string
	Partition int32
	Offset    int64
	Key       []byte
	Value     []byte
}

// Token names a batch by its partitions' offset ranges: the same batch always gets the same token.
func Token(rs []Record) string {
	type span struct{ lo, hi int64 }
	m := map[string]*span{}
	for _, r := range rs {
		k := fmt.Sprintf("%s/%d", r.Topic, r.Partition)
		if s, ok := m[k]; ok {
			if r.Offset < s.lo {
				s.lo = r.Offset
			}
			if r.Offset > s.hi {
				s.hi = r.Offset
			}
		} else {
			m[k] = &span{r.Offset, r.Offset}
		}
	}
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	parts := make([]string, 0, len(keys))
	for _, k := range keys {
		parts = append(parts, fmt.Sprintf("%s:%d-%d", k, m[k].lo, m[k].hi))
	}
	return strings.Join(parts, ",")
}

// ClickHouse is the HTTP interface, enough for DDL and JSONEachRow inserts.
type ClickHouse struct {
	URL    string // http://user:pass@host:8123/db
	Client *http.Client
	// CheckOnly: the schema is the migrate job's (INGEST_SCHEMA=check): only check it's there, create nothing
	CheckOnly bool
}

func (c ClickHouse) do(ctx context.Context, query string, body []byte, settings url.Values) error {
	_, err := c.fetch(ctx, query, body, settings)
	return err
}

// fetch posts a statement (its data, if any, as the body) and returns ClickHouse's answer.
func (c ClickHouse) fetch(ctx context.Context, query string, body []byte, settings url.Values) ([]byte, error) {
	u, err := url.Parse(c.URL)
	if err != nil {
		return nil, err
	}
	q := u.Query()
	q.Set("query", query)
	if db := strings.Trim(u.Path, "/"); db != "" {
		q.Set("database", db)
	}
	for k, v := range settings {
		q[k] = v
	}
	user := u.User
	u.User, u.Path, u.RawQuery = nil, "/", q.Encode()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, u.String(), bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	if user != nil {
		pass, _ := user.Password()
		req.Header.Set("X-ClickHouse-User", user.Username())
		req.Header.Set("X-ClickHouse-Key", pass)
	}
	client := c.Client
	if client == nil {
		client = &http.Client{Timeout: 30 * time.Second}
	}
	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode/100 != 2 {
		msg, _ := io.ReadAll(io.LimitReader(resp.Body, 500))
		return nil, fmt.Errorf("clickhouse %d: %s", resp.StatusCode, strings.TrimSpace(string(msg)))
	}
	return io.ReadAll(io.LimitReader(resp.Body, 64<<20))
}

// rows runs a SELECT and decodes its answer, one JSON object per row (numbers kept exact).
func (c ClickHouse) rows(ctx context.Context, query string) ([]map[string]any, error) {
	b, err := c.fetch(ctx, query+" FORMAT JSONEachRow", nil, nil)
	if err != nil {
		return nil, err
	}
	var out []map[string]any
	dec := json.NewDecoder(bytes.NewReader(b))
	dec.UseNumber()
	for dec.More() {
		m := map[string]any{}
		if err := dec.Decode(&m); err != nil {
			return nil, err
		}
		out = append(out, m)
	}
	return out, nil
}

// insert writes rows into a table in one statement.
func (c ClickHouse) insert(ctx context.Context, table string, rows []map[string]any) error {
	if len(rows) == 0 {
		return nil
	}
	var b bytes.Buffer
	enc := json.NewEncoder(&b)
	for _, r := range rows {
		if err := enc.Encode(r); err != nil {
			return err
		}
	}
	return c.do(ctx, "INSERT INTO "+table+" FORMAT JSONEachRow", b.Bytes(), nil)
}

// lit is a ClickHouse string literal.
func lit(s string) string {
	return "'" + strings.NewReplacer(`\`, `\\`, `'`, `\'`).Replace(s) + "'"
}

// ErrSchemaBehind says a table of the database lacks columns the shared file gives it: the API brings an older database
// to the file's shape on its start. Until then the ingest waits, since ClickHouse would drop a row's values for
// a column it doesn't have without a word, and a view over a missing column couldn't be made.
var ErrSchemaBehind = errors.New("the database lacks columns of the schema; waiting for the API to bring it up to date")

// Migrate creates the tables that aren't there yet, from the shared file, and changes no table that exists: when one
// lacks a column of the file (an older database), it waits for the API.
func (c ClickHouse) Migrate(ctx context.Context) error {
	missing, err := c.missingColumns(ctx)
	if err != nil {
		return err
	}
	if len(missing) > 0 {
		if len(missing) > 8 {
			missing = append(missing[:8], fmt.Sprintf("and %d more", len(missing)-8))
		}
		return fmt.Errorf("%w: %s", ErrSchemaBehind, strings.Join(missing, ", "))
	}
	// in production the migrate job applies the schema as the owner; the ingest's own user may only insert
	if c.CheckOnly {
		return nil
	}
	for _, q := range statements(schemaSQL) {
		if err := c.do(ctx, q, nil, nil); err != nil {
			return err
		}
	}
	return nil
}

// missingColumns lists `table.column` for every column the file declares on a table the database has without it.
func (c ClickHouse) missingColumns(ctx context.Context) ([]string, error) {
	tables, err := c.text(ctx, "SELECT name FROM system.tables WHERE database = currentDatabase() FORMAT TSV")
	if err != nil {
		return nil, err
	}
	cols, err := c.text(ctx, "SELECT concat(table, '.', name) FROM system.columns WHERE database = currentDatabase() FORMAT TSV")
	if err != nil {
		return nil, err
	}
	has := map[string]bool{}
	for _, l := range strings.Split(tables+"\n"+cols, "\n") {
		has[strings.TrimSpace(l)] = true
	}
	var missing []string
	for _, t := range declaredColumns(schemaSQL) {
		if !has[t.name] {
			continue
		}
		for _, col := range t.columns {
			if !has[t.name+"."+col] {
				missing = append(missing, t.name+"."+col)
			}
		}
	}
	return missing, nil
}

// statements are the file's statements, separated by lines holding only ';', without their comment lines.
func statements(sql string) []string {
	var out []string
	for _, st := range strings.Split(sql, "\n;\n") {
		var lines []string
		for _, l := range strings.Split(st, "\n") {
			if !strings.HasPrefix(strings.TrimSpace(l), "--") {
				lines = append(lines, l)
			}
		}
		if q := strings.TrimSpace(strings.Join(lines, "\n")); q != "" {
			out = append(out, q)
		}
	}
	return out
}

type declaredTable struct {
	name    string
	columns []string // as ClickHouse stores them: a Nested column's fields as name.field
}

var createTable = regexp.MustCompile(`(?i)^CREATE TABLE IF NOT EXISTS (\w+)(?:\s+ON CLUSTER \w+)?\s*\(`)

// declaredColumns reads each table the file declares: its columns, in order (skip indexes left out).
func declaredColumns(sql string) []declaredTable {
	var out []declaredTable
	for _, st := range statements(sql) {
		m := createTable.FindStringSubmatchIndex(st)
		if m == nil {
			continue
		}
		t := declaredTable{name: st[m[2]:m[3]]}
		for _, el := range splitTop(inParens(st, m[1]-1)) {
			f := strings.Fields(strings.ReplaceAll(el, "`", ""))
			if len(f) < 2 || strings.EqualFold(f[0], "INDEX") || strings.EqualFold(f[0], "PROJECTION") || strings.EqualFold(f[0], "CONSTRAINT") {
				continue
			}
			if rest := strings.TrimSpace(el[strings.Index(el, f[1]):]); strings.HasPrefix(strings.ToLower(rest), "nested") {
				for _, sub := range splitTop(inParens(rest, strings.Index(rest, "("))) {
					t.columns = append(t.columns, f[0]+"."+strings.Fields(strings.ReplaceAll(sub, "`", ""))[0])
				}
				continue
			}
			t.columns = append(t.columns, f[0])
		}
		out = append(out, t)
	}
	return out
}

// inParens is the text inside the parentheses that open at s[open]. A `--` comment is skipped to its line's end, so an
// apostrophe in a comment ("the site's user id") doesn't open a quote.
func inParens(s string, open int) string {
	depth, quote := 0, byte(0)
	for i := open; i < len(s); i++ {
		ch := s[i]
		switch {
		case quote == 0 && ch == '-' && i+1 < len(s) && s[i+1] == '-':
			for i < len(s) && s[i] != '\n' {
				i++
			}
		case quote != 0:
			if ch == '\\' {
				i++
			} else if ch == quote {
				quote = 0
			}
		case ch == '\'' || ch == '`':
			quote = ch
		case ch == '(':
			depth++
		case ch == ')':
			depth--
			if depth == 0 {
				return s[open+1 : i]
			}
		}
	}
	return s[open+1:]
}

// splitTop splits at commas outside parentheses and quotes, dropping `--` comments.
func splitTop(s string) []string {
	var out []string
	depth, quote, cur := 0, byte(0), strings.Builder{}
	for i := 0; i < len(s); i++ {
		ch := s[i]
		switch {
		case quote != 0:
			cur.WriteByte(ch)
			if ch == '\\' && i+1 < len(s) {
				i++
				cur.WriteByte(s[i])
			} else if ch == quote {
				quote = 0
			}
			continue
		case ch == '-' && i+1 < len(s) && s[i+1] == '-':
			for i < len(s) && s[i] != '\n' {
				i++
			}
			cur.WriteByte(' ')
			continue
		case ch == '\'' || ch == '`':
			quote = ch
		case ch == '(':
			depth++
		case ch == ')':
			depth--
		case ch == ',' && depth == 0:
			if x := strings.TrimSpace(cur.String()); x != "" {
				out = append(out, x)
			}
			cur.Reset()
			continue
		}
		cur.WriteByte(ch)
	}
	if x := strings.TrimSpace(cur.String()); x != "" {
		out = append(out, x)
	}
	return out
}

// text runs a query and returns its answer as text.
func (c ClickHouse) text(ctx context.Context, query string) (string, error) {
	u, err := url.Parse(c.URL)
	if err != nil {
		return "", err
	}
	q := u.Query()
	q.Set("query", query)
	if db := strings.Trim(u.Path, "/"); db != "" {
		q.Set("database", db)
	}
	user := u.User
	u.User, u.Path, u.RawQuery = nil, "/", q.Encode()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
	if err != nil {
		return "", err
	}
	if user != nil {
		pass, _ := user.Password()
		req.Header.Set("X-ClickHouse-User", user.Username())
		req.Header.Set("X-ClickHouse-Key", pass)
	}
	resp, err := (&http.Client{Timeout: 30 * time.Second}).Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if resp.StatusCode/100 != 2 {
		return "", fmt.Errorf("clickhouse %d: %s", resp.StatusCode, strings.TrimSpace(string(b)))
	}
	return string(b), nil
}

// Insert writes rows into `events` in one statement under the batch's deduplication token.
func (c ClickHouse) Insert(ctx context.Context, rows []Row, token string) error {
	if len(rows) == 0 {
		return nil
	}
	var b bytes.Buffer
	enc := json.NewEncoder(&b)
	for _, r := range rows {
		if err := enc.Encode(r); err != nil {
			return err
		}
	}
	return c.do(ctx, "INSERT INTO events FORMAT JSONEachRow", b.Bytes(), url.Values{"insert_deduplication_token": {token}, "date_time_input_format": {"best_effort"},
		"deduplicate_blocks_in_dependent_materialized_views": {"1"}})
}

// Span is a partition's planned offset range.
type Span struct{ Lo, Hi int64 }

// Plan cuts the polled records into this round's batch and what waits for the next: a partition whose planned range
// (written before a crash) starts where its records do is cut at that range's end, so the batch is the same as before.
func Plan(recs []Record, planned map[string]Span) (batch, rest []Record) {
	for _, r := range recs {
		k := fmt.Sprintf("%s/%d", r.Topic, r.Partition)
		if sp, ok := planned[k]; ok && first(recs, r.Topic, r.Partition) == sp.Lo && r.Offset > sp.Hi {
			rest = append(rest, r)
			continue
		}
		batch = append(batch, r)
	}
	return batch, rest
}

func first(recs []Record, topic string, part int32) int64 {
	lo := int64(-1)
	for _, r := range recs {
		if r.Topic == topic && r.Partition == part && (lo < 0 || r.Offset < lo) {
			lo = r.Offset
		}
	}
	return lo
}

// Spans are a batch's ranges by partition.
func Spans(batch []Record) map[string]Span {
	m := map[string]Span{}
	for _, r := range batch {
		k := fmt.Sprintf("%s/%d", r.Topic, r.Partition)
		sp, ok := m[k]
		if !ok {
			m[k] = Span{r.Offset, r.Offset}
			continue
		}
		if r.Offset < sp.Lo {
			sp.Lo = r.Offset
		}
		if r.Offset > sp.Hi {
			sp.Hi = r.Offset
		}
		m[k] = sp
	}
	return m
}

// Planned reads the ranges written before the last crash, for one consumer group.
func (c ClickHouse) Planned(ctx context.Context, group string) (map[string]Span, error) {
	out := map[string]Span{}
	body, err := c.text(ctx, fmt.Sprintf("SELECT topic, part, argMax(lo, at), argMax(hi, at) FROM ingest_batches WHERE grp = '%s' GROUP BY topic, part FORMAT TSV", strings.ReplaceAll(group, "'", "")))
	if err != nil {
		return out, err
	}
	for _, line := range strings.Split(strings.TrimSpace(body), "\n") {
		f := strings.Split(line, "\t")
		if len(f) != 4 {
			continue
		}
		lo, _ := strconv.ParseInt(f[2], 10, 64)
		hi, _ := strconv.ParseInt(f[3], 10, 64)
		out[f[0]+"/"+f[1]] = Span{lo, hi}
	}
	return out, nil
}

// Recent returns the ids of the events stored in the last `minutes`, for the fingerprint window after a restart: an
// event the edge sent again shortly before the restart is still caught (BACKLOG E4.8). At most `limit` ids.
func (c ClickHouse) Recent(ctx context.Context, minutes, limit int) ([]string, error) {
	body, err := c.text(ctx, fmt.Sprintf("SELECT toString(event_id) FROM events WHERE received_at > now() - INTERVAL %d MINUTE ORDER BY received_at DESC LIMIT %d FORMAT TSV", minutes, limit))
	if err != nil {
		return nil, err
	}
	var ids []string
	for _, l := range strings.Split(strings.TrimSpace(body), "\n") {
		if l != "" {
			ids = append(ids, l)
		}
	}
	return ids, nil
}

// Warm fills the window with fingerprints of events already stored (oldest first, so the newest stay longest).
func (s *Seen) Warm(ids []string) {
	for i := len(ids) - 1; i >= 0; i-- {
		s.add(Fingerprint(Row{"event_id": ids[i]}))
	}
}

// Plan writes a batch's ranges before it's inserted.
func (c ClickHouse) Plan(ctx context.Context, group string, spans map[string]Span) error {
	var b bytes.Buffer
	enc := json.NewEncoder(&b)
	now := time.Now().UTC().Format("2006-01-02 15:04:05.000")
	for k, sp := range spans {
		i := strings.LastIndex(k, "/")
		part, _ := strconv.Atoi(k[i+1:])
		if err := enc.Encode(map[string]any{"grp": group, "topic": k[:i], "part": part, "lo": sp.Lo, "hi": sp.Hi, "at": now}); err != nil {
			return err
		}
	}
	return c.do(ctx, "INSERT INTO ingest_batches FORMAT JSONEachRow", b.Bytes(), nil)
}

// Fingerprint is a row's identity for deduplication: the first 64 bits of its event id, which is a hash of its content
// without the time it arrived (row.go). The same event sent twice (a queue's redelivery, a retried request) has the
// same fingerprint; two real events never do, since each carries its own time to the millisecond, page view and session.
func Fingerprint(r Row) uint64 {
	id, _ := r["event_id"].(string)
	if id == "" {
		id = EventID(r)
	}
	n, _ := strconv.ParseUint(strings.ReplaceAll(id, "-", "")[:16], 16, 64)
	return n
}

// Seen remembers the fingerprints of the last rows inserted (a ring of fixed size, in memory only: fingerprints, never
// the rows), so an event delivered again minutes later is dropped instead of counted twice. After a restart it starts
// empty; a replayed batch is still caught by its insert token.
type Seen struct {
	ring []uint64
	at   int
	set  map[uint64]struct{}
}

// NewSeen keeps the last n fingerprints.
func NewSeen(n int) *Seen {
	return &Seen{ring: make([]uint64, 0, n), set: make(map[uint64]struct{}, n)}
}

func (s *Seen) has(k uint64) bool { _, ok := s.set[k]; return ok }

func (s *Seen) add(k uint64) {
	if s.has(k) || cap(s.ring) == 0 {
		return
	}
	if len(s.ring) < cap(s.ring) {
		s.ring = append(s.ring, k)
	} else {
		delete(s.set, s.ring[s.at])
		s.ring[s.at] = k
		s.at = (s.at + 1) % cap(s.ring)
	}
	s.set[k] = struct{}{}
}

// Inserter is where the rows go: ClickHouse, or a fake in tests.
type Inserter interface {
	Insert(context.Context, []Row, string) error
	InsertMcp(context.Context, []Row, string) error
}

// Process handles one batch: parse, drop rows already inserted (in this batch or recently, `seen`), give each consented
// visitor's event its person (`people`, nil for none), insert the rest with exactly the columns of `events`, and return
// the bad ones for the dead-letter topic. Fingerprints are remembered only once ClickHouse has the rows, so a retry
// after a failed insert sends exactly the same rows under the same token.
func Process(ctx context.Context, ch Inserter, people *People, batch []Record, seen *Seen) (good, dupes int, bad []Record, err error) {
	// MCP calls first, in their own insert (under Token(batch)+"#mcp"): a failure of either insert fails the batch, and
	// the retry writes the MCP rows again; reads use FINAL, so each call counts once (mcp.go).
	var mcpRecs, rest []Record
	for _, r := range batch {
		if isMcp(r) {
			mcpRecs = append(mcpRecs, r)
		} else {
			rest = append(rest, r)
		}
	}
	mcpGood, mcpBad, err := processMcp(ctx, ch, mcpRecs, Token(batch)+"#mcp")
	if err != nil {
		return 0, 0, nil, err
	}
	g, d, b, err := processEvents(ctx, ch, people, batch, rest, seen)
	if err != nil {
		return 0, 0, nil, err
	}
	return g + mcpGood, d, append(mcpBad, b...), nil
}

// processEvents is Process for the records that aren't MCP calls; the token still names the whole batch.
func processEvents(ctx context.Context, ch Inserter, people *People, whole, batch []Record, seen *Seen) (good, dupes int, bad []Record, err error) {
	token := Token(whole)
	rows := make([]Row, 0, len(batch))
	kept := make([]Record, 0, len(batch))
	fps := make([]uint64, 0, len(batch))
	here := map[uint64]bool{}
	for _, r := range batch {
		row, perr := Parse(r)
		if perr != nil {
			bad = append(bad, r)
			continue
		}
		fp := Fingerprint(row)
		if here[fp] || (seen != nil && seen.has(fp)) {
			dupes++
			continue
		}
		here[fp] = true
		rows = append(rows, row)
		kept = append(kept, r)
		fps = append(fps, fp)
	}
	// People first: their rows are written before the events that name them, so a crash in between leaves a person
	// the retry finds again (person ids are made from the first distinct id, the same every time).
	if people != nil {
		if err := people.Apply(ctx, rows); err != nil {
			if !isDataError(err) {
				return 0, 0, nil, fmt.Errorf("people: %w", err)
			}
			// ClickHouse refused a people read or write made from the rows themselves: one by one, as for an insert, so
			// only the rows it refuses go aside and no batch is stuck. People are made the same way every time, so the
			// rows already written are written again unchanged.
			n := 0
			for i, row := range rows {
				if e := people.Apply(ctx, []Row{row}); e != nil {
					if !isDataError(e) {
						return 0, 0, nil, fmt.Errorf("people: %w", e)
					}
					bad = append(bad, kept[i])
					continue
				}
				rows[n], kept[n], fps[n] = row, kept[i], fps[i]
				n++
			}
			rows, kept, fps = rows[:n], kept[:n], fps[:n]
		}
	}
	for i := range rows {
		rows[i] = columnsOnly(rows[i])
	}
	remember := func(i int) {
		if seen != nil {
			seen.add(fps[i])
		}
	}
	if err := ch.Insert(ctx, rows, token); err != nil {
		if !isDataError(err) {
			return 0, 0, nil, err
		}
		// ClickHouse refused the rows themselves: one by one, so only the ones it refuses go aside (no batch is stuck).
		// Each row's token is its record's address, so a retry over a shorter list gives every row the token it had
		// before.
		good := 0
		for i, row := range rows {
			if e := ch.Insert(ctx, []Row{row}, fmt.Sprintf("%s#%s/%d:%d", token, kept[i].Topic, kept[i].Partition, kept[i].Offset)); e != nil {
				if !isDataError(e) {
					return 0, 0, nil, e
				}
				bad = append(bad, kept[i])
				continue
			}
			remember(i)
			good++
		}
		return good, dupes, bad, nil
	}
	for i := range rows {
		remember(i)
	}
	return len(rows), dupes, bad, nil
}

var codeRe = regexp.MustCompile(`Code: (\d+)\.`)

// isDataError is ClickHouse refusing the rows (bad input, types, sizes), not the network or its own limits.
func isDataError(err error) bool {
	m := codeRe.FindStringSubmatch(err.Error())
	if m == nil {
		return false
	}
	switch m[1] {
	case "6", "26", "27", "32", "38", "41", "53", "62", "69", "70", "72", "117", "130", "131", "190", "386", "1001":
		return true
	}
	return false
}
