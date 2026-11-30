package chain

import (
	"encoding/json"
	"maps"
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
