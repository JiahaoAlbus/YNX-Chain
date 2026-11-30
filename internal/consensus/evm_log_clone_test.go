package consensus

import (
	"bytes"
	"reflect"
	"testing"
)

func TestBFTEVMLogClonePreservesHistoryAndIsolation(t *testing.T) {
	shared := []string{"one", "two"}
	input := []BFTEVMLog{
		{Data: "first", Topics: shared},
		{Data: "second", Topics: shared},
		{Data: "nil"},
		{Data: "empty", Topics: []string{}},
	}
	for _, source := range [][]BFTEVMLog{nil, {}, input[:1], input} {
		want := make([]BFTEVMLog, len(source))
		copy(want, source)
		for i := range want {
			want[i].Topics = append([]string(nil), source[i].Topics...)
		}
		got := cloneBFTEVMLogs(source)
		if !reflect.DeepEqual(want, got) || !bytes.Equal(mustJSON(t, want), mustJSON(t, got)) {
			t.Fatal("log copy changed history shape or serialized bytes")
		}
	}

	got := cloneBFTEVMLogs(input)
	got[0].Topics[0] = "changed"
	got[0].Topics = append(got[0].Topics, "added")
	got[0].Data = "changed"
	if got[1].Topics[0] != "one" || got[1].Topics[1] != "two" ||
		shared[0] != "one" || input[0].Data != "first" {
		t.Fatal("write or append changed a neighboring log or the source")
	}
}

func BenchmarkCloneBFTEVMLogHistory(b *testing.B) {
	for _, tc := range []struct {
		name   string
		size   int
		topics []string
	}{
		{"single", 1, []string{"event"}},
		{"history-with-topics", 4096, []string{"event", "owner", "value"}},
		{"history-without-topics", 4096, nil},
	} {
		b.Run(tc.name, func(b *testing.B) {
			logs := make([]BFTEVMLog, tc.size)
			for i := range logs {
				logs[i] = BFTEVMLog{Data: "fixture", Topics: tc.topics}
			}
			b.ReportAllocs()
			for b.Loop() {
				if got := cloneBFTEVMLogs(logs); len(got) != len(logs) || got[len(got)-1].Data != "fixture" {
					b.Fatal("log history copy differs")
				}
			}
		})
	}
}
