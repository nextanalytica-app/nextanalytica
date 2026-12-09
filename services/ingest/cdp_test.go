package main

import "testing"

// cdp is an event row as the edge writes a CDP's call (apps/edge/src/cdp.ts): consented, from the "Server" sender.
func cdp(i int, typ, fields string) Record {
	return ev(i, typ, `,"consented":1,"is_bot":1,"bot_name":"Server","channel":"Server","tracker_version":"cdp"`+fields)
}

// A Segment identify links its anonymousId to the userId; the anonymous track before it follows into that person.
func TestCDPIdentifyLinksTheAnonymousID(t *testing.T) {
	store := newMemStore()
	rows := ingest(t, NewPeople(store),
		cdp(1, "custom", `,"distinct_id":"ajs-anon-1","name":"Pricing Viewed"`),
		cdp(2, "identify", `,"distinct_id":"u_42","anon_distinct_id":"ajs-anon-1","person_properties":{"plan":"team"}`),
	)
	anon, _ := store.person("ajs-anon-1")
	user, _ := store.person("u_42")
	if anon.ID != user.ID || rows[0]["person_id"] != user.ID || !user.Identified || user.Props["plan"] != "team" {
		t.Fatalf("anon %+v user %+v rows %v", anon, user, rows)
	}
}

// A Segment alias (the edge sends it as identify, previousId as the linked id) merges two people who were both
// identified already: the userId's person survives with every id, the previousId's person is deleted.
func TestCDPAliasMergesTwoIdentifiedPeople(t *testing.T) {
	store := newMemStore()
	people := NewPeople(store)
	ingest(t, people,
		cdp(1, "identify", `,"distinct_id":"old-user-9","anon_distinct_id":"ajs-anon-9","person_properties":{"company":"Northwind"}`),
		cdp(2, "identify", `,"distinct_id":"u_42","anon_distinct_id":"ajs-anon-42","person_properties":{"plan":"team"}`),
	)
	old, _ := store.person("old-user-9")
	survivor, _ := store.person("u_42")
	if old.ID == survivor.ID || !old.Identified || !survivor.Identified {
		t.Fatal("two identified people before the alias")
	}
	// a new process, so the merge reads the old person's ids from the tables
	rows := ingest(t, NewPeople(store), cdp(3, "identify", `,"distinct_id":"u_42","anon_distinct_id":"old-user-9"`))
	if rows[0]["person_id"] != survivor.ID {
		t.Fatalf("the alias belongs to the survivor: %v", rows[0]["person_id"])
	}
	for _, d := range []string{"old-user-9", "ajs-anon-9", "u_42", "ajs-anon-42"} {
		if p, ok := store.person(d); !ok || p.ID != survivor.ID {
			t.Fatalf("%s is %+v, want %s", d, p, survivor.ID)
		}
	}
	if gone := store.persons[pk("northwind", old.ID)]; !gone.Deleted {
		t.Fatalf("the aliased-away person is deleted: %+v", gone)
	}
	if merged, _ := store.person("u_42"); merged.Props["company"] != "Northwind" || merged.Props["plan"] != "team" {
		t.Fatalf("merged props %v", merged.Props)
	}
}

// A Segment group tags the event and upserts the company; a page call is a page view of the person, on its path.
func TestCDPGroupAndPage(t *testing.T) {
	store := newMemStore()
	rows := ingest(t, NewPeople(store),
		cdp(1, "group", `,"distinct_id":"u_42","group_type":"company","group_key":"1234","group_properties":{"name":"Northwind"}`),
		cdp(2, "pageview", `,"distinct_id":"u_42","hostname":"northwind.io","path":"/orders/123"`),
	)
	if keys, _ := rows[0]["group_keys"].(map[string]any); keys["company"] != "1234" {
		t.Fatalf("group_keys %v", rows[0]["group_keys"])
	}
	if g := store.groups["northwind\x00company\x001234"]; g.Props["name"] != "Northwind" {
		t.Fatalf("group %+v", g)
	}
	if rows[1]["route"] != "/orders/:id" || rows[1]["person_id"] != rows[0]["person_id"] {
		t.Fatalf("page view %v", rows[1])
	}
}

// A CDP retries a call it isn't sure arrived; the edge makes the same row for it, so the event id is the same.
func TestCDPRetryHasTheSameEventID(t *testing.T) {
	a, errA := Parse(cdp(1, "custom", `,"distinct_id":"u_42","name":"Signed Up"`))
	b, errB := Parse(cdp(1, "custom", `,"distinct_id":"u_42","name":"Signed Up"`))
	if errA != nil || errB != nil || a["event_id"] != b["event_id"] {
		t.Fatalf("%v %v %v %v", errA, errB, a["event_id"], b["event_id"])
	}
}
