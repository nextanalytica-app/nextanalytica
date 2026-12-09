package main

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"maps"
	"slices"
	"strings"
	"time"
)

// People, identity and groups (DATA-ARCHITECTURE §7.18), at ingest: each consented event's `distinct_id` is resolved to
// a `person_id` through `person_distinct_id`; a person is created the first time a consented distinct id is seen;
// `identify` links the anonymous id and the site's user id to one person (merging two people when both exist, the
// identified one surviving); `set` merges person properties, last write wins per key; `group` upserts `groups`.
//
// Rows are written as the tables' engines expect: ReplacingMergeTree with a version, so a later row replaces an earlier
// one, and a merged-away person or id is written again with `is_deleted = 1`. Reads join events through
// `person_distinct_id`, so old events follow a merge without being rewritten.
//
// What the ingest knows is cached in this process. One consumer reads a project's partition (Kafka keys rows by
// project), so the cache and the tables agree; a failed write forgets the cache, and the retry reads the tables again.

// Person is a person as the ingest keeps it.
type Person struct {
	Project, ID      string
	Created, Seen    time.Time
	Identified       bool
	Props            map[string]any
	Deleted          bool
	Retention        int
	wroteSeen        time.Time
	dirty, persisted bool
}

// GroupKey names a group: its type (company, team) and its key (acme.com).
type GroupKey struct{ Type, Key string }

// Group is a group as the ingest keeps it.
type Group struct {
	Created time.Time
	Props   map[string]any
}

// IDRow is a `person_distinct_id` row.
type IDRow struct {
	Project, DistinctID, PersonID string
	Version                       uint64
	Deleted                       bool
}

// Writes are one batch's rows for the people tables, each with its version.
type Writes struct {
	Persons []PersonRow
	IDs     []IDRow
	Groups  []GroupRow
}

// PersonRow is a `persons` row.
type PersonRow struct {
	Person
	Version uint64
}

// GroupRow is a `groups` row.
type GroupRow struct {
	Project string
	GroupKey
	Group
	Version uint64
}

// PeopleStore is where people live: ClickHouse (ClickHouse.People), or a map in tests.
type PeopleStore interface {
	// PersonsOf answers the person of each distinct id that has one (not deleted).
	PersonsOf(ctx context.Context, project string, distinctIDs []string) (map[string]string, error)
	// Persons answers the people by id (deleted ones left out).
	Persons(ctx context.Context, project string, ids []string) (map[string]*Person, error)
	// DistinctIDs answers every id of a person.
	DistinctIDs(ctx context.Context, project, personID string) ([]string, error)
	// Groups answers the groups that exist.
	Groups(ctx context.Context, project string, keys []GroupKey) (map[GroupKey]*Group, error)
	Write(ctx context.Context, w Writes) error
}

// People resolves and records identity for the ingest.
type People struct {
	Store PeopleStore
	// Max is how many distinct ids are cached before the cache starts over; 0 means 200,000.
	Max int
	// Now is the clock for versions; nil means time.Now.
	Now func() time.Time

	ids     map[string]string              // project, distinct id → person id
	persons map[string]*Person             // project, person id → person
	members map[string]map[string]bool     // project, person id → its distinct ids known here
	groups  map[string]map[GroupKey]*Group // project → groups known here
	touched map[*Person]bool               // the people this batch changed or saw
	last    uint64
}

// NewPeople is a resolver over a store.
func NewPeople(s PeopleStore) *People { p := &People{Store: s}; p.reset(); return p }

func (p *People) reset() {
	p.ids, p.persons, p.members, p.groups = map[string]string{}, map[string]*Person{}, map[string]map[string]bool{}, map[string]map[GroupKey]*Group{}
}

func pk(project, id string) string { return project + "\x00" + id }

// version is strictly increasing in this process and follows the clock, so a later row always replaces an earlier one.
func (p *People) version() uint64 {
	now := time.Now
	if p.Now != nil {
		now = p.Now
	}
	v := uint64(now().UnixMicro())
	if v <= p.last {
		v = p.last + 1
	}
	p.last = v
	return v
}

// PersonID is the id a person gets when first seen: made from the project and the distinct id it was first seen with, so
// a retried batch makes the same person, never a second one.
func PersonID(project, distinctID string) string {
	h := sha256.Sum256([]byte("person\x00" + project + "\x00" + distinctID))
	h[6] = (h[6] & 0x0f) | 0x80
	h[8] = (h[8] & 0x3f) | 0x80
	return uuidString(h[:16])
}

func str(v any) string { s, _ := v.(string); return s }

func propsOf(v any) map[string]any {
	switch x := v.(type) {
	case map[string]any:
		return x
	case string:
		m := map[string]any{}
		if json.Unmarshal([]byte(x), &m) == nil {
			return m
		}
	}
	return nil
}

// Apply gives every consented row its person, and writes what changed in the people tables, before the events.
func (p *People) Apply(ctx context.Context, rows []Row) (err error) {
	if p.ids == nil {
		p.reset()
	}
	max := p.Max
	if max <= 0 {
		max = 200_000
	}
	if len(p.ids) > max {
		p.reset()
	}
	// Anything that fails leaves the cache unsure of what reached the tables: forget it, and the retry reads them.
	defer func() {
		if err != nil {
			p.reset()
		}
	}()
	if err := p.load(ctx, rows); err != nil {
		return err
	}
	p.touched = map[*Person]bool{}
	var w Writes
	for _, r := range rows {
		did := str(r["distinct_id"])
		if r["consented"] != 1 || did == "" {
			continue
		}
		project, typ := str(r["project_id"]), str(r["type"])
		at, _ := time.Parse(chTime, str(r["ts"]))
		var person *Person
		if typ == "identify" {
			if person, err = p.identify(ctx, &w, project, did, str(r["anon_distinct_id"]), at); err != nil {
				return err
			}
		} else {
			person = p.resolve(&w, project, did, at)
		}
		if person.Retention < retention(r["retention_days"]) {
			person.Retention, person.dirty = retention(r["retention_days"]), true
		}
		if typ == "identify" || typ == "set" {
			for k, v := range propsOf(r["person_properties"]) {
				if person.Props[k] != v {
					person.Props[k], person.dirty = v, true
				}
			}
		}
		if typ == "group" {
			gk := GroupKey{str(r["group_type"]), str(r["group_key"])}
			if gk.Type != "" && gk.Key != "" {
				p.group(&w, project, gk, propsOf(r["group_properties"]), at)
				keys := propsOf(r["group_keys"])
				if keys == nil {
					keys = map[string]any{}
				}
				keys[gk.Type] = gk.Key
				r["group_keys"] = keys
			}
		}
		if at.After(person.Seen) {
			person.Seen = at
			// The last time seen is written at most once an hour per person, not with every event.
			if at.Sub(person.wroteSeen) > time.Hour {
				person.dirty = true
			}
		}
		r["person_id"] = person.ID
		p.touched[person] = true
	}
	for _, person := range slices.SortedFunc(maps.Keys(p.touched), func(a, b *Person) int { return strings.Compare(a.ID, b.ID) }) {
		if person.dirty {
			person.dirty, person.persisted, person.wroteSeen = false, true, person.Seen
			w.Persons = append(w.Persons, PersonRow{Person: *person, Version: p.version()})
		}
	}
	if len(w.Persons)+len(w.IDs)+len(w.Groups) == 0 {
		return nil
	}
	return p.Store.Write(ctx, w)
}

// load reads what the batch needs and the cache lacks: the persons of its distinct ids, and its groups.
func (p *People) load(ctx context.Context, rows []Row) error {
	dids, groups := map[string]map[string]bool{}, map[string]map[GroupKey]bool{}
	for _, r := range rows {
		if r["consented"] != 1 {
			continue
		}
		project := str(r["project_id"])
		for _, d := range []string{str(r["distinct_id"]), str(r["anon_distinct_id"])} {
			if _, ok := p.ids[pk(project, d)]; d != "" && !ok {
				if dids[project] == nil {
					dids[project] = map[string]bool{}
				}
				dids[project][d] = true
			}
		}
		if gk := (GroupKey{str(r["group_type"]), str(r["group_key"])}); r["type"] == "group" && gk.Type != "" && gk.Key != "" {
			if _, ok := p.groups[project][gk]; !ok {
				if groups[project] == nil {
					groups[project] = map[GroupKey]bool{}
				}
				groups[project][gk] = true
			}
		}
	}
	for project, set := range dids {
		found, err := p.Store.PersonsOf(ctx, project, slices.Sorted(maps.Keys(set)))
		if err != nil {
			return err
		}
		var missing []string
		for d, pid := range found {
			p.link(project, d, pid)
			if p.persons[pk(project, pid)] == nil {
				missing = append(missing, pid)
			}
		}
		if err := p.loadPersons(ctx, project, missing); err != nil {
			return err
		}
	}
	for project, set := range groups {
		found, err := p.Store.Groups(ctx, project, slices.SortedFunc(maps.Keys(set), func(a, b GroupKey) int { return strings.Compare(a.Type+"\x00"+a.Key, b.Type+"\x00"+b.Key) }))
		if err != nil {
			return err
		}
		if p.groups[project] == nil {
			p.groups[project] = map[GroupKey]*Group{}
		}
		maps.Copy(p.groups[project], found)
	}
	return nil
}

func (p *People) loadPersons(ctx context.Context, project string, ids []string) error {
	if len(ids) == 0 {
		return nil
	}
	slices.Sort(ids)
	found, err := p.Store.Persons(ctx, project, slices.Compact(ids))
	if err != nil {
		return err
	}
	for id, person := range found {
		person.Project, person.ID, person.persisted, person.wroteSeen = project, id, true, person.Seen
		if person.Props == nil {
			person.Props = map[string]any{}
		}
		p.persons[pk(project, id)] = person
	}
	return nil
}

func (p *People) link(project, did, pid string) {
	if old, ok := p.ids[pk(project, did)]; ok && old != pid {
		delete(p.members[pk(project, old)], did)
	}
	p.ids[pk(project, did)] = pid
	if p.members[pk(project, pid)] == nil {
		p.members[pk(project, pid)] = map[string]bool{}
	}
	p.members[pk(project, pid)][did] = true
}

// lookup is the live person of a distinct id, if it has one.
func (p *People) lookup(project, did string) *Person {
	pid, ok := p.ids[pk(project, did)]
	if !ok {
		return nil
	}
	if person := p.persons[pk(project, pid)]; person != nil && !person.Deleted {
		return person
	}
	// An id whose person row is gone (erased, or never written): it starts a person of its own again.
	return nil
}

// resolve is the person of a distinct id, made on first sight.
func (p *People) resolve(w *Writes, project, did string, at time.Time) *Person {
	if person := p.lookup(project, did); person != nil {
		return person
	}
	pid := PersonID(project, did)
	person := p.persons[pk(project, pid)]
	if person == nil || person.Deleted {
		person = &Person{Project: project, ID: pid, Created: at, Seen: at, Props: map[string]any{}, dirty: true}
		p.persons[pk(project, pid)] = person
	}
	p.attach(w, project, did, person.ID)
	return person
}

// attach records that a distinct id belongs to a person (a new `person_distinct_id` row, with a higher version).
func (p *People) attach(w *Writes, project, did, pid string) {
	p.link(project, did, pid)
	w.IDs = append(w.IDs, IDRow{Project: project, DistinctID: did, PersonID: pid, Version: p.version()})
}

// identify links the site's user id and the anonymous id that sent it to one person, identified from now on. When
// both already have people of their own, the user id's person survives: the other's ids move to it and the other is
// marked deleted, its properties filling only what the survivor lacks.
func (p *People) identify(ctx context.Context, w *Writes, project, uid, anon string, at time.Time) (*Person, error) {
	if anon == uid {
		anon = ""
	}
	pu := p.lookup(project, uid)
	var pa *Person
	if anon != "" {
		pa = p.lookup(project, anon)
	}
	var person *Person
	switch {
	case pu == nil && pa == nil:
		first := uid
		if anon != "" {
			first = anon
		}
		person = p.resolve(w, project, first, at)
		if first != uid {
			p.attach(w, project, uid, person.ID)
		}
	case pu == nil:
		// a customer signing in where another customer is known (a shared laptop): a person of their own, and the
		// device stays with the first
		other, err := p.otherCustomer(ctx, pa, uid)
		if err != nil {
			return nil, err
		}
		if other {
			person = p.resolve(w, project, uid, at)
			break
		}
		person = pa
		p.attach(w, project, uid, person.ID)
	case pa == nil:
		person = pu
		if anon != "" {
			p.attach(w, project, anon, person.ID)
		}
	case pu == pa:
		person = pu
	default:
		// two people who each are a different customer stay two (plan 2026-11-30-shopify-pixel-3): the event is the
		// user id's, the anonymous id stays where it is
		mine, err := p.customerIDsOf(ctx, pu)
		if err != nil {
			return nil, err
		}
		other, err := p.otherCustomer(ctx, pa, uid, mine...)
		if err != nil {
			return nil, err
		}
		if !other {
			if err := p.merge(ctx, w, pu, pa); err != nil {
				return nil, err
			}
		}
		person = pu
	}
	if !person.Identified {
		person.Identified, person.dirty = true, true
	}
	return person, nil
}

// isCustomerID: a Shopify customer or an email hash, the ids that name one buyer (plan 2026-11-30-shopify-pixel-3).
func isCustomerID(did string) bool {
	return strings.HasPrefix(did, "shopify:") || strings.HasPrefix(did, "email:")
}

// idsOf is every distinct id of a person: in the tables (when written) and in this process.
func (p *People) idsOf(ctx context.Context, person *Person) ([]string, error) {
	ids := map[string]bool{}
	if person.persisted {
		stored, err := p.Store.DistinctIDs(ctx, person.Project, person.ID)
		if err != nil {
			return nil, err
		}
		for _, d := range stored {
			if cur, ok := p.ids[pk(person.Project, d)]; !ok || cur == person.ID {
				ids[d] = true
			}
		}
	}
	maps.Copy(ids, p.members[pk(person.Project, person.ID)])
	return slices.Sorted(maps.Keys(ids)), nil
}

// customerIDsOf: the person's customer ids; an error stops the identify (the batch is retried), never a merge on a guess.
func (p *People) customerIDsOf(ctx context.Context, person *Person) ([]string, error) {
	ids, err := p.idsOf(ctx, person)
	if err != nil {
		return nil, err
	}
	return slices.DeleteFunc(ids, func(d string) bool { return !isCustomerID(d) }), nil
}

// otherCustomer: `person` is already a customer other than `uid` (and than `also`, the other side's customer ids).
func (p *People) otherCustomer(ctx context.Context, person *Person, uid string, also ...string) (bool, error) {
	mine := map[string]bool{}
	for _, d := range also {
		mine[d] = true
	}
	if isCustomerID(uid) {
		mine[uid] = true
	}
	if len(mine) == 0 {
		return false, nil
	}
	ids, err := p.idsOf(ctx, person)
	if err != nil {
		return false, err
	}
	for _, d := range ids {
		if isCustomerID(d) && !mine[d] {
			return true, nil
		}
	}
	return false, nil
}

// merge moves every id of `lose` to `keep` and deletes `lose`.
func (p *People) merge(ctx context.Context, w *Writes, keep, lose *Person) error {
	ids := map[string]bool{}
	if lose.persisted {
		stored, err := p.Store.DistinctIDs(ctx, lose.Project, lose.ID)
		if err != nil {
			return err
		}
		for _, d := range stored {
			ids[d] = true
		}
	}
	maps.Copy(ids, p.members[pk(lose.Project, lose.ID)])
	for _, d := range slices.Sorted(maps.Keys(ids)) {
		// An id that moved elsewhere since is not this person's any more.
		if cur, ok := p.ids[pk(lose.Project, d)]; ok && cur != lose.ID {
			continue
		}
		p.attach(w, lose.Project, d, keep.ID)
	}
	for k, v := range lose.Props {
		if _, ok := keep.Props[k]; !ok {
			keep.Props[k] = v
		}
	}
	if lose.Created.Before(keep.Created) {
		keep.Created = lose.Created
	}
	if lose.Seen.After(keep.Seen) {
		keep.Seen = lose.Seen
	}
	if lose.Retention > keep.Retention {
		keep.Retention = lose.Retention
	}
	keep.dirty = true
	lose.Deleted, lose.dirty = true, true
	p.touched[lose] = true
	return nil
}

// group upserts a group: its properties merge key by key, the last write winning; its first time seen stays.
func (p *People) group(w *Writes, project string, gk GroupKey, props map[string]any, at time.Time) {
	if p.groups[project] == nil {
		p.groups[project] = map[GroupKey]*Group{}
	}
	g := p.groups[project][gk]
	if g == nil {
		g = &Group{Created: at, Props: map[string]any{}}
		p.groups[project][gk] = g
	}
	if g.Props == nil {
		g.Props = map[string]any{}
	}
	maps.Copy(g.Props, props)
	w.Groups = append(w.Groups, GroupRow{Project: project, GroupKey: gk, Group: Group{Created: g.Created, Props: maps.Clone(g.Props)}, Version: p.version()})
}

// ClickHouse's people tables.

// PersonsOf reads `person_distinct_id`.
func (c ClickHouse) PersonsOf(ctx context.Context, project string, dids []string) (map[string]string, error) {
	out := map[string]string{}
	for _, in := range inLists(litsOf(dids)) {
		rows, err := c.rows(ctx, fmt.Sprintf("SELECT distinct_id, toString(person_id) AS person_id FROM person_distinct_id FINAL WHERE project_id = %s AND distinct_id IN (%s) AND is_deleted = 0", lit(project), in))
		if err != nil {
			return nil, err
		}
		for _, r := range rows {
			out[str(r["distinct_id"])] = str(r["person_id"])
		}
	}
	return out, nil
}

// Persons reads `persons`.
func (c ClickHouse) Persons(ctx context.Context, project string, ids []string) (map[string]*Person, error) {
	out := map[string]*Person{}
	for chunk := range slices.Chunk(ids, 500) {
		rows, err := c.rows(ctx, fmt.Sprintf("SELECT toString(person_id) AS person_id, created_at, last_seen_at, is_identified, properties, retention_days FROM persons FINAL WHERE project_id = %s AND person_id IN (%s) AND is_deleted = 0", lit(project), lits(chunk)))
		if err != nil {
			return nil, err
		}
		for _, r := range rows {
			created, _ := time.Parse(chTime, str(r["created_at"]))
			seen, _ := time.Parse(chTime, str(r["last_seen_at"]))
			out[str(r["person_id"])] = &Person{Created: created, Seen: seen, Identified: fmt.Sprint(r["is_identified"]) == "1", Props: propsOf(str(r["properties"])), Retention: retention(r["retention_days"])}
		}
	}
	return out, nil
}

// DistinctIDs reads a person's ids from `person_distinct_id`.
func (c ClickHouse) DistinctIDs(ctx context.Context, project, personID string) ([]string, error) {
	rows, err := c.rows(ctx, fmt.Sprintf("SELECT distinct_id FROM person_distinct_id FINAL WHERE project_id = %s AND person_id = %s AND is_deleted = 0", lit(project), lit(personID)))
	if err != nil {
		return nil, err
	}
	out := make([]string, 0, len(rows))
	for _, r := range rows {
		out = append(out, str(r["distinct_id"]))
	}
	return out, nil
}

// Groups reads `groups`.
func (c ClickHouse) Groups(ctx context.Context, project string, keys []GroupKey) (map[GroupKey]*Group, error) {
	out := map[GroupKey]*Group{}
	pairs := make([]string, len(keys))
	for i, k := range keys {
		pairs[i] = "(" + lit(k.Type) + ", " + lit(k.Key) + ")"
	}
	for _, in := range inLists(pairs) {
		rows, err := c.rows(ctx, fmt.Sprintf("SELECT group_type, group_key, created_at, properties FROM groups FINAL WHERE project_id = %s AND (group_type, group_key) IN (%s)", lit(project), in))
		if err != nil {
			return nil, err
		}
		for _, r := range rows {
			created, _ := time.Parse(chTime, str(r["created_at"]))
			out[GroupKey{str(r["group_type"]), str(r["group_key"])}] = &Group{Created: created, Props: propsOf(str(r["properties"]))}
		}
	}
	return out, nil
}

// Write inserts a batch's people rows: ids, then groups, then persons.
func (c ClickHouse) Write(ctx context.Context, w Writes) error {
	ids := make([]map[string]any, 0, len(w.IDs))
	for _, r := range w.IDs {
		ids = append(ids, map[string]any{"project_id": r.Project, "distinct_id": r.DistinctID, "person_id": r.PersonID, "version": r.Version, "is_deleted": b01(r.Deleted)})
	}
	groups := make([]map[string]any, 0, len(w.Groups))
	for _, g := range w.Groups {
		groups = append(groups, map[string]any{"project_id": g.Project, "group_type": g.Type, "group_key": g.Key, "created_at": g.Created.UTC().Format(chTime), "properties": jsonText(g.Props), "version": g.Version})
	}
	persons := make([]map[string]any, 0, len(w.Persons))
	for _, r := range w.Persons {
		persons = append(persons, map[string]any{"project_id": r.Project, "person_id": r.ID, "created_at": r.Created.UTC().Format(chTime), "last_seen_at": r.Seen.UTC().Format(chTime),
			"is_identified": b01(r.Identified), "properties": jsonText(r.Props), "version": r.Version, "is_deleted": b01(r.Deleted), "retention_days": retention(r.Retention)})
	}
	for _, t := range []struct {
		name string
		rows []map[string]any
	}{{"person_distinct_id", ids}, {"groups", groups}, {"persons", persons}} {
		if err := c.insert(ctx, t.name, t.rows); err != nil {
			return err
		}
	}
	return nil
}

func b01(b bool) int {
	if b {
		return 1
	}
	return 0
}

func jsonText(m map[string]any) string {
	if len(m) == 0 {
		return "{}"
	}
	b, _ := json.Marshal(m)
	return string(b)
}

func lits(xs []string) string {
	return strings.Join(litsOf(xs), ", ")
}

func litsOf(xs []string) []string {
	out := make([]string, len(xs))
	for i, x := range xs {
		out[i] = lit(x)
	}
	return out
}

// inLists joins literals into IN lists of at most 500 items and about 64 KiB each. Distinct ids and group keys are the
// visitor's own text (200 characters can be 600 bytes of UTF-8), so a list cut by count alone could pass ClickHouse's
// max_query_size (256 KiB) and fail the same batch for ever. One literal longer than the limit gets a list of its own.
func inLists(items []string) []string {
	const maxItems, maxBytes = 500, 64 << 10
	var out []string
	from, size := 0, 0
	for i, x := range items {
		if i > from && (i-from == maxItems || size+2+len(x) > maxBytes) {
			out = append(out, strings.Join(items[from:i], ", "))
			from, size = i, 0
		}
		if i > from {
			size += 2
		}
		size += len(x)
	}
	if from < len(items) {
		out = append(out, strings.Join(items[from:], ", "))
	}
	return out
}
