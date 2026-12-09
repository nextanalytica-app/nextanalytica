package main

import "testing"

// A committed offset must carry no leader epoch. With epoch 0 (Go's zero value) the client checks it against the
// broker on restart; once the partition's epoch has moved on (a broker restart), that check reports the records as
// lost and the consumer starts again from the beginning, inserting every event a second time (2026-11-18).
func TestCommittedOffsetsCarryNoLeaderEpoch(t *testing.T) {
	batch := []Record{
		{Topic: "events", Partition: 1, Offset: 10}, {Topic: "events", Partition: 1, Offset: 11},
		{Topic: "events", Partition: 2, Offset: 4},
	}
	rs := commitRecords(batch)
	if len(rs) != 2 {
		t.Fatalf("want one record per partition, got %d", len(rs))
	}
	for _, r := range rs {
		if r.LeaderEpoch != -1 {
			t.Errorf("partition %d: leader epoch %d, want -1 (unknown)", r.Partition, r.LeaderEpoch)
		}
		want := map[int32]int64{1: 11, 2: 4}[r.Partition]
		if r.Offset != want {
			t.Errorf("partition %d: offset %d, want %d", r.Partition, r.Offset, want)
		}
	}
}
