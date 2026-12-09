package main

import (
	"context"
	"errors"
	"fmt"
	"maps"
	"testing"
	"time"
)

// memStore is the people tables in memory, with ReplacingMergeTree's rule: the highest version of a key wins, and a
// deleted one is gone.
type memStore struct {
	ids     map[string]IDRow     // project, distinct id
	persons map[string]PersonRow // project, person id
	groups  map[string]GroupRow  // project, type, key
	writes  int
	fail    bool
}

func newMemStore() *memStore {
	return &memStore{ids: map[string]IDRow{}, persons: map[string]PersonRow{}, groups: map[string]GroupRow{}}
}

func (m *memStore) PersonsOf(_ context.Context, project string, dids []string) (map[string]string, error) {
	out := map[string]string{}
	for _, d := range dids {
		if r, ok := m.ids[pk(project, d)]; ok && !r.Deleted {
			out[d] = r.PersonID
		}
	}
	return out, nil
}

func (m *memStore) Persons(_ context.Context, project string, ids []string) (map[string]*Person, error) {
	out := map[string]*Person{}
	for _, id := range ids {
		if r, ok := m.persons[pk(project, id)]; ok && !r.Deleted {
			p := r.Person
			p.Props = maps.Clone(r.Props)
			out[id] = &p
		}
	}
	return out, nil
}

func (m *memStore) DistinctIDs(_ context.Context, project, person string) ([]string, error) {
	var out []string
	for _, r := range m.ids {
		if r.Project == project && r.PersonID == person && !r.Deleted {
			out = append(out, r.DistinctID)
		}
	}
	return out, nil
}

func (m *memStore) Groups(_ context.Context, project string, keys []GroupKey) (map[GroupKey]*Group, error) {
	out := map[GroupKey]*Group{}
	for _, k := range keys {
		if r, ok := m.groups[project+"\x00"+k.Type+"\x00"+k.Key]; ok {
			g := r.Group
			g.Props = maps.Clone(r.Props)
			out[k] = &g
		}
	}
	return out, nil
}

func (m *memStore) Write(_ context.Context, w Writes) error {
	if m.fail {
		return errors.New("clickhouse down")
	}
	m.writes++
	for _, r := range w.IDs {
		if old, ok := m.ids[pk(r.Project, r.DistinctID)]; !ok || r.Version > old.Version {
			m.ids[pk(r.Project, r.DistinctID)] = r
		}
	}
	for _, r := range w.Persons {
		r.Props = maps.Clone(r.Props)
		if old, ok := m.persons[pk(r.Project, r.ID)]; !ok || r.Version > old.Version {
			m.persons[pk(r.Project, r.ID)] = r
		}
	}
	for _, r := range w.Groups {
		k := r.Project + "\x00" + r.Type + "\x00" + r.Key
		if old, ok := m.groups[k]; !ok || r.Version > old.Version {
			m.groups[k] = r
		}
	}
	return nil
}

// person is who a distinct id is in the tables now.
func (m *memStore) person(did string) (PersonRow, bool) {
	r, ok := m.ids[pk("northwind", did)]
	if !ok || r.Deleted {
		return PersonRow{}, false
	}
	p, ok := m.persons[pk("northwind", r.PersonID)]
	return p, ok && !p.Deleted
}

var clock = time.Date(2026, 11, 16, 9, 0, 0, 0, time.UTC)

// ev is an event row of the northwind project as the edge writes it.
func ev(i int, typ string, fields string) Record {
	ts := clock.Add(time.Duration(i) * time.Minute).Format(time.RFC3339)
	return rec(int64(i), "northwind", fmt.Sprintf(`{"project_id":"northwind","ts":%q,"received_at":%q,"type":%q,"session_id":"%d","path":"/","retention_days":90%s}`, ts, ts, typ, i, fields))
}

func ingest(t *testing.T, people *People, recs ...Record) []Row {
	t.Helper()
	ch := &fakeCH{}
	if _, _, bad, err := Process(context.Background(), ch, people, recs, nil); err != nil || len(bad) > 0 {
		t.Fatalf("err %v, bad %d", err, len(bad))
	}
	return ch.inserted
}

// §7.18 step 1: before consent no person, no distinct id, whatever the row says.
func TestAPersonIsCreatedOnlyAfterConsent(t *testing.T) {
	store := newMemStore()
	people := NewPeople(store)
	rows := ingest(t, people,
		ev(1, "pageview", `,"consented":0,"distinct_id":"na-1"`),
		ev(2, "identify", `,"distinct_id":"user-1","anon_distinct_id":"na-1","person_properties":{"email":"ann@example.com"}`),
		ev(3, "set", `,"consented":0,"distinct_id":"na-1","person_properties":{"plan":"team"}`),
	)
	for _, r := range rows {
		if r["person_id"] != ZeroUUID || r["distinct_id"] != nil || r["consented"] != 0 {
			t.Fatalf("a person before consent: %v", r)
		}
	}
	if len(store.ids)+len(store.persons) != 0 || store.writes != 0 {
		t.Fatalf("people written before consent: %v %v", store.ids, store.persons)
	}
	// After consent: the first event makes the person, the next ones find it.
	rows = ingest(t, people, ev(4, "pageview", `,"consented":1,"distinct_id":"na-1"`), ev(5, "leave", `,"consented":1,"distinct_id":"na-1"`))
	p, ok := store.person("na-1")
	if !ok || rows[0]["person_id"] != p.ID || rows[1]["person_id"] != p.ID || p.ID != PersonID("northwind", "na-1") {
		t.Fatalf("person %v, rows %v", p, rows)
	}
	if p.Identified || p.Retention != 90 || !p.Created.Equal(clock.Add(4*time.Minute)) {
		t.Fatalf("new person %+v", p)
	}
	// A fresh process (a restart) finds the same person in the tables.
	again := ingest(t, NewPeople(store), ev(6, "pageview", `,"consented":1,"distinct_id":"na-1"`))
	if again[0]["person_id"] != p.ID {
		t.Fatalf("after a restart: %v", again[0]["person_id"])
	}
}

// §7.18 step 3: identify links the anonymous id to the user id; a second device's anonymous person merges into the
// identified one, which survives with both histories' ids.
func TestIdentifyLinksAndMergesIntoTheIdentifiedPerson(t *testing.T) {
	store := newMemStore()
	people := NewPeople(store)
	// The laptop: anonymous, then signs in.
	ingest(t, people,
		ev(1, "pageview", `,"consented":1,"distinct_id":"na-laptop"`),
		ev(2, "set", `,"consented":1,"distinct_id":"na-laptop","person_properties":{"theme":"dark","plan":"free"}`),
		ev(3, "identify", `,"consented":1,"distinct_id":"user-1","anon_distinct_id":"na-laptop","person_properties":{"email":"ann@example.com"}`),
	)
	laptop, _ := store.person("na-laptop")
	user, _ := store.person("user-1")
	if laptop.ID != user.ID || !user.Identified || user.Props["email"] != "ann@example.com" || user.Props["theme"] != "dark" {
		t.Fatalf("link: laptop %+v user %+v", laptop, user)
	}
	survivor := user.ID
	// The phone: its own anonymous person first (in another batch, so it is in the tables), then the same user signs in.
	ingest(t, people,
		ev(4, "pageview", `,"consented":1,"distinct_id":"na-phone"`),
		ev(5, "set", `,"consented":1,"distinct_id":"na-phone","person_properties":{"plan":"team","device":"phone"}`),
	)
	phone, _ := store.person("na-phone")
	if phone.ID == survivor {
		t.Fatal("the phone is someone else until it signs in")
	}
	before := store.ids[pk("northwind", "na-phone")].Version
	// A new process, so the merge must read the phone person's ids from the tables.
	rows := ingest(t, NewPeople(store), ev(6, "identify", `,"consented":1,"distinct_id":"user-1","anon_distinct_id":"na-phone"`))
	if rows[0]["person_id"] != survivor {
		t.Fatalf("the identify event belongs to the survivor, got %v", rows[0]["person_id"])
	}
	for _, d := range []string{"na-laptop", "na-phone", "user-1"} {
		if p, ok := store.person(d); !ok || p.ID != survivor {
			t.Fatalf("%s is %+v, want the survivor %s", d, p, survivor)
		}
	}
	if store.ids[pk("northwind", "na-phone")].Version <= before {
		t.Fatal("the moved id must be written with a higher version, or the old row would win")
	}
	if gone := store.persons[pk("northwind", phone.ID)]; !gone.Deleted {
		t.Fatalf("the merged-away person is deleted: %+v", gone)
	}
	merged, _ := store.person("user-1")
	// The survivor's own values win; the other person's fill what it lacked.
	if merged.Props["plan"] != "free" || merged.Props["device"] != "phone" || merged.Props["email"] != "ann@example.com" || !merged.Identified {
		t.Fatalf("merged props %v", merged.Props)
	}
	// Later events from the phone resolve to the survivor.
	if r := ingest(t, NewPeople(store), ev(7, "pageview", `,"consented":1,"distinct_id":"na-phone"`)); r[0]["person_id"] != survivor {
		t.Fatalf("the phone after the merge: %v", r[0]["person_id"])
	}
}

func TestIdentifyBeforeAnyOtherEventMakesOnePerson(t *testing.T) {
	store := newMemStore()
	rows := ingest(t, NewPeople(store), ev(1, "identify", `,"consented":1,"distinct_id":"user-9","anon_distinct_id":"na-9"`), ev(2, "pageview", `,"consented":1,"distinct_id":"user-9"`))
	a, _ := store.person("na-9")
	b, _ := store.person("user-9")
	if a.ID != b.ID || rows[0]["person_id"] != a.ID || rows[1]["person_id"] != a.ID || !a.Identified {
		t.Fatalf("%+v %+v %v", a, b, rows)
	}
}

func TestSetMergesPropertiesLastWriteWinsPerKey(t *testing.T) {
	store := newMemStore()
	people := NewPeople(store)
	ingest(t, people, ev(1, "set", `,"consented":1,"distinct_id":"na-1","person_properties":{"plan":"free","lang":"uk"}`))
	ingest(t, people, ev(2, "set", `,"consented":1,"distinct_id":"na-1","person_properties":{"plan":"team"}`))
	p, _ := store.person("na-1")
	if p.Props["plan"] != "team" || p.Props["lang"] != "uk" {
		t.Fatalf("props %v", p.Props)
	}
}

func TestGroupUpsertsTheGroupAndTagsTheEvent(t *testing.T) {
	store := newMemStore()
	people := NewPeople(store)
	rows := ingest(t, people, ev(1, "group", `,"consented":1,"distinct_id":"na-1","group_type":"company","group_key":"acme.com","group_properties":{"name":"Acme","seats":"10"}`))
	if keys, _ := rows[0]["group_keys"].(map[string]any); keys["company"] != "acme.com" {
		t.Fatalf("group_keys %v", rows[0]["group_keys"])
	}
	ingest(t, NewPeople(store), ev(2, "group", `,"consented":1,"distinct_id":"na-1","group_type":"company","group_key":"acme.com","group_properties":{"seats":"12"}`))
	g := store.groups["northwind\x00company\x00acme.com"]
	if g.Props["name"] != "Acme" || g.Props["seats"] != "12" || !g.Created.Equal(clock.Add(time.Minute)) {
		t.Fatalf("group %+v", g)
	}
}

// A failed write leaves nothing half-known: the retry writes the people again and gives the rows the same persons.
func TestAFailedWriteIsRetriedWhole(t *testing.T) {
	store := newMemStore()
	people := NewPeople(store)
	store.fail = true
	if _, _, _, err := Process(context.Background(), &fakeCH{}, people, []Record{ev(1, "pageview", `,"consented":1,"distinct_id":"na-1"`)}, nil); err == nil {
		t.Fatal("want the failure")
	}
	store.fail = false
	rows := ingest(t, people, ev(1, "pageview", `,"consented":1,"distinct_id":"na-1"`))
	if p, ok := store.person("na-1"); !ok || rows[0]["person_id"] != p.ID {
		t.Fatalf("after the retry: %+v %v", p, rows)
	}
}

// Plan 2026-11-30-shopify-pixel-3, Task 1: two Shopify customers (or email hashes) are never merged into one person.
// On a shared device, the device stays with its first customer; the second customer is a person of their own.
func TestTwoShopifyCustomersOnOneDeviceStayTwoPeople(t *testing.T) {
	store := newMemStore()
	people := NewPeople(store)
	ingest(t, people,
		ev(1, "pageview", `,"consented":1,"distinct_id":"d1"`),
		ev(2, "identify", `,"consented":1,"distinct_id":"shopify:s:1","anon_distinct_id":"d1"`),
	)
	// the second customer signs in on the same laptop, in a new process (read from the tables)
	rows := ingest(t, NewPeople(store), ev(3, "identify", `,"consented":1,"distinct_id":"shopify:s:2","anon_distinct_id":"d1"`))
	a, _ := store.person("shopify:s:1")
	b, _ := store.person("shopify:s:2")
	dev, _ := store.person("d1")
	if a.ID == b.ID {
		t.Fatalf("two customers merged into %s", a.ID)
	}
	if dev.ID != a.ID || rows[0]["person_id"] != b.ID {
		t.Fatalf("the device stays with the first customer (%s, got %s); the event is the second's (%s, got %v)", a.ID, dev.ID, b.ID, rows[0]["person_id"])
	}
	// both already people of their own: still no merge
	ingest(t, NewPeople(store), ev(4, "pageview", `,"consented":1,"distinct_id":"d2"`), ev(5, "identify", `,"consented":1,"distinct_id":"shopify:s:2","anon_distinct_id":"d2"`))
	ingest(t, NewPeople(store), ev(6, "identify", `,"consented":1,"distinct_id":"shopify:s:1","anon_distinct_id":"d2"`))
	a, _ = store.person("shopify:s:1")
	b, _ = store.person("shopify:s:2")
	if a.ID == b.ID {
		t.Fatal("two identified customers merged")
	}
	// and an email hash counts as a customer too
	ingest(t, NewPeople(store), ev(7, "pageview", `,"consented":1,"distinct_id":"d3"`), ev(8, "identify", `,"consented":1,"distinct_id":"email:aaa","anon_distinct_id":"d3"`))
	ingest(t, NewPeople(store), ev(9, "identify", `,"consented":1,"distinct_id":"email:bbb","anon_distinct_id":"d3"`))
	x, _ := store.person("email:aaa")
	y, _ := store.person("email:bbb")
	if x.ID == y.ID {
		t.Fatal("two email hashes merged")
	}
}

func TestOneCustomerOnTwoDevicesIsOnePerson(t *testing.T) {
	store := newMemStore()
	ingest(t, NewPeople(store), ev(1, "pageview", `,"consented":1,"distinct_id":"phone"`), ev(2, "pageview", `,"consented":1,"distinct_id":"laptop"`))
	ingest(t, NewPeople(store), ev(3, "identify", `,"consented":1,"distinct_id":"shopify:s:1","anon_distinct_id":"phone"`))
	ingest(t, NewPeople(store), ev(4, "identify", `,"consented":1,"distinct_id":"shopify:s:1","anon_distinct_id":"laptop"`))
	c, _ := store.person("shopify:s:1")
	ph, _ := store.person("phone")
	lp, _ := store.person("laptop")
	if ph.ID != c.ID || lp.ID != c.ID {
		t.Fatalf("one customer on two devices: customer %s, phone %s, laptop %s", c.ID, ph.ID, lp.ID)
	}
}

// A store that can't say one person's ids: identify fails (and the batch is retried) rather than merging two customers.
type idsDown struct {
	*memStore
	person string
}

func (s idsDown) DistinctIDs(ctx context.Context, project, personID string) ([]string, error) {
	if personID == s.person {
		return nil, fmt.Errorf("clickhouse down")
	}
	return s.memStore.DistinctIDs(ctx, project, personID)
}

func TestAnUnreadableCustomerIsNeverMerged(t *testing.T) {
	store := newMemStore()
	// A: a customer who is also the site's user-7; B: another customer
	ingest(t, NewPeople(store), ev(1, "identify", `,"consented":1,"distinct_id":"shopify:s:1","anon_distinct_id":"d1"`))
	ingest(t, NewPeople(store), ev(2, "identify", `,"consented":1,"distinct_id":"user-7","anon_distinct_id":"d1"`))
	ingest(t, NewPeople(store), ev(3, "identify", `,"consented":1,"distinct_id":"shopify:s:2","anon_distinct_id":"d2"`))
	a, _ := store.person("user-7")
	ch := &fakeCH{}
	// user-7 signs in on B's device while A's ids can't be read: never a merge of A and B
	if _, _, _, err := Process(context.Background(), ch, NewPeople(idsDown{store, a.ID}), []Record{ev(4, "identify", `,"consented":1,"distinct_id":"user-7","anon_distinct_id":"d2"`)}, nil); err == nil {
		t.Fatal("identify went on without reading the customers' ids")
	}
	x, _ := store.person("shopify:s:1")
	y, _ := store.person("shopify:s:2")
	if x.ID == y.ID {
		t.Fatal("two customers merged")
	}
}
