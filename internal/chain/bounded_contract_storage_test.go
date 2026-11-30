package chain

import (
	"encoding/json"
	"fmt"
	"maps"
	"math/big"
	"os"
	"strings"
	"testing"
)

func TestBoundedContractReturnsOwnedStorage(t *testing.T) {
	bytecode, calldata := boundedCounterWriteFixture(t)
	caller := "0x" + strings.Repeat("1", 40)
	word := func(n string) string { return "0x" + strings.Repeat("0", 64-len(n)) + n }
	slot := word("0")
	input := map[string]string{slot: word("7"), word("1"): word("8")}
	original := maps.Clone(input)
	written, err := ExecuteBoundedContract(bytecode, calldata, caller, input)
	if err != nil || !maps.Equal(input, original) || written.EncodedResult != word("c") ||
		written.Storage[slot] != word("c") || written.Storage[word("1")] != word("8") ||
		len(written.StorageWrites) != 1 || written.StorageWrites[0].PreviousValue != word("7") ||
		written.StorageWrites[0].NewValue != word("c") || len(written.Logs) != 1 {
		t.Fatalf("unexpected counter transition: %+v (%v)", written, err)
	}
	next, err := ExecuteBoundedContract(bytecode, calldata, caller, written.Storage)
	if err != nil || next.Storage[slot] != word("11") || written.Storage[slot] != word("c") {
		t.Fatalf("second transition changed the first output: %+v (%v)", next, err)
	}
	written.Storage[slot] = word("5")
	if !maps.Equal(input, original) || next.Storage[slot] != word("11") {
		t.Fatal("changing a returned map affected another call")
	}

	// SSTORE followed by REVERT does not publish a working map.
	reverted, err := ExecuteBoundedContract("0x600160005560006000fd", "0x00000000", caller, input)
	if err == nil || !strings.Contains(err.Error(), "execution reverted") ||
		reverted.Storage != nil || !maps.Equal(input, original) {
		t.Fatalf("reverted call exposed state: %+v (%v)", reverted, err)
	}
	empty, err := ExecuteBoundedContract("0x00", "0x00000000", caller, nil)
	if err != nil || empty.Storage == nil || len(empty.Storage) != 0 {
		t.Fatalf("empty storage must remain writable: %+v (%v)", empty, err)
	}
	empty.Storage[slot] = word("1")
}

func TestEVMWordEncodingMatchesCanonicalFormat(t *testing.T) {
	limit := new(big.Int).Lsh(big.NewInt(1), 256)
	values := []*big.Int{
		big.NewInt(0), big.NewInt(1), big.NewInt(-1), big.NewInt(0x1234),
		new(big.Int).Lsh(big.NewInt(1), 255),
		new(big.Int).Sub(limit, big.NewInt(1)),
		limit,
		new(big.Int).Add(limit, big.NewInt(17)),
		new(big.Int).Sub(big.NewInt(-17), limit),
	}
	for _, value := range values {
		original := new(big.Int).Set(value)
		want := fmt.Sprintf("0x%064x", new(big.Int).Mod(value, limit))
		if word, key := hexWord(value), storageKey(value); word != want || key != want || value.Cmp(original) != 0 {
			t.Fatalf("encoding %s produced word %q and key %q, want %q, current input %s", original, word, key, want, value)
		}
	}
}

func TestEVMStoragePreservesHistoricalKeyPriority(t *testing.T) {
	slot := big.NewInt(10)
	canonical := "0x" + strings.Repeat("0", 63) + "a"
	storage := map[string]string{canonical: "0x01", "10": "0x02", "0xa": "0x03"}
	for i, key := range []string{canonical, "10", "0xa"} {
		if got := storageValue(storage, slot); got.Cmp(big.NewInt(int64(i+1))) != 0 {
			t.Fatalf("storage lookup before removing %q returned %s", key, got)
		}
		delete(storage, key)
	}
	storage[canonical], storage["10"] = "invalid", "0x02"
	if got := storageValue(storage, slot); got.Sign() != 0 {
		t.Fatalf("invalid value at the canonical key should take precedence over legacy keys, got %s", got)
	}
}

func boundedCounterWriteFixture(t testing.TB) (string, string) {
	t.Helper()
	raw, err := os.ReadFile("../../artifacts/contracts/devtools/SampleEVMWriteCounter.sol/SampleEVMWriteCounter.json")
	if err != nil {
		t.Fatal(err)
	}
	var artifact struct{ DeployedBytecode string }
	if err := json.Unmarshal(raw, &artifact); err != nil {
		t.Fatal(err)
	}
	return artifact.DeployedBytecode, "0x7cf5dab0" + strings.Repeat("0", 63) + "5"
}
