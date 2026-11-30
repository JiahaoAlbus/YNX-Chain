package consensus

import (
	"bytes"
	"reflect"
	"testing"
)

func TestBFTContractClonePreservesSnapshotAndIsolation(t *testing.T) {
	args := []string{"first", "second"}
	storage := map[string]string{"slot": "original"}
	input := []BFTContract{
		{Address: "one", ConstructorArgs: args, RuntimeStorage: storage},
		{Address: "two", ConstructorArgs: args, RuntimeStorage: storage},
		{Address: "nil"},
		{Address: "empty", ConstructorArgs: []string{}, RuntimeStorage: map[string]string{}},
	}
	for _, source := range [][]BFTContract{nil, {}, input[:1], input} {
		want := append([]BFTContract(nil), source...)
		for i := range want {
			want[i].ConstructorArgs = append([]string(nil), source[i].ConstructorArgs...)
			want[i].RuntimeStorage = make(map[string]string, len(source[i].RuntimeStorage))
			for slot, value := range source[i].RuntimeStorage {
				want[i].RuntimeStorage[slot] = value
			}
		}
		got := cloneBFTContracts(source)
		if !reflect.DeepEqual(got, want) || !bytes.Equal(mustJSON(t, got), mustJSON(t, want)) {
			t.Fatal("contract copy changed the snapshot shape or serialized bytes")
		}
	}

	got := cloneBFTContracts(input)
	got[0].ConstructorArgs[0] = "changed"
	got[0].ConstructorArgs = append(got[0].ConstructorArgs, "added")
	got[0].RuntimeStorage["slot"] = "changed"
	got[2].RuntimeStorage["new slot"] = "new value"
	got[0].Address = "changed"
	if args[0] != "first" || storage["slot"] != "original" || input[0].Address != "one" ||
		input[2].RuntimeStorage != nil || len(input[3].RuntimeStorage) != 0 || len(got[3].RuntimeStorage) != 0 ||
		got[1].ConstructorArgs[0] != "first" || got[1].ConstructorArgs[1] != "second" || got[1].RuntimeStorage["slot"] != "original" {
		t.Fatal("write or append changed an adjacent contract or the source")
	}
}

func BenchmarkCloneBFTContractRegistry(b *testing.B) {
	for _, tc := range []struct {
		name string
		size int
		args []string
	}{
		{"single", 1, []string{"owner", "initial value"}},
		{"registry-with-args", 2048, []string{"owner", "initial value"}},
		{"registry-without-args", 2048, nil},
	} {
		b.Run(tc.name, func(b *testing.B) {
			contracts := make([]BFTContract, tc.size)
			for i := range contracts {
				contracts[i] = BFTContract{
					ConstructorArgs: append([]string(nil), tc.args...),
					RuntimeStorage:  map[string]string{"slot one": "initial value", "slot two": "last value"},
				}
			}
			b.ReportAllocs()
			for b.Loop() {
				got := cloneBFTContracts(contracts)
				if len(got) != len(contracts) || got[len(got)-1].RuntimeStorage["slot two"] != "last value" {
					b.Fatal("contract registry copy differs")
				}
			}
		})
	}
}
