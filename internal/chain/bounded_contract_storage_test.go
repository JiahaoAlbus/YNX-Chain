package chain

import (
	"bytes"
	"encoding/hex"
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
		written.StorageWrites[0].NewValue != word("c") || len(written.Logs) != 1 || len(written.Logs[0].Topics) != 2 {
		t.Fatalf("unexpected counter transition: %+v (%v)", written, err)
	}
	next, err := ExecuteBoundedContract(bytecode, calldata, caller, written.Storage)
	if err != nil || next.Storage[slot] != word("11") || written.Storage[slot] != word("c") {
		t.Fatalf("second transition changed the first output: %+v (%v)", next, err)
	}
	written.Storage[slot] = word("5")
	written.StorageWrites[0].NewValue = word("5")
	written.Logs[0].Data = "0x"
	written.Logs[0].Topics[0] = word("5")
	if !maps.Equal(input, original) || next.Storage[slot] != word("11") ||
		len(next.StorageWrites) != 1 || next.StorageWrites[0].NewValue != word("11") ||
		len(next.Logs) != 1 || next.Logs[0].Data != word("11") ||
		len(next.Logs[0].Topics) != 2 || next.Logs[0].Topics[0] == word("5") ||
		next.Logs[0].Topics[1] != word(caller[2:]) {
		t.Fatal("changing a returned transition affected another call")
	}

	// SSTORE and LOG0 followed by REVERT do not publish a transition.
	reverted, err := ExecuteBoundedContract("0x600160005560006000a060006000fd", "0x00000000", caller, input)
	if err == nil || !strings.Contains(err.Error(), "execution reverted") ||
		reverted.Storage != nil || reverted.StorageWrites != nil || reverted.Logs != nil || !maps.Equal(input, original) {
		t.Fatalf("reverted call exposed state: %+v (%v)", reverted, err)
	}
	// Two writes to slot ten first read the historical key, then the newly written canonical key.
	legacy := map[string]string{"10": "0x07", "0xa": "0x08"}
	const doubleStore = "0x6005600a556006600a5500"
	transition, err := ExecuteBoundedContract(doubleStore, "0x00000000", caller, legacy)
	if err != nil || len(transition.StorageWrites) != 2 ||
		transition.StorageWrites[0] != (StorageWrite{Opcode: "SSTORE", Slot: word("a"), PreviousValue: word("7"), NewValue: word("5")}) ||
		transition.StorageWrites[1] != (StorageWrite{Opcode: "SSTORE", Slot: word("a"), PreviousValue: word("5"), NewValue: word("6")}) ||
		transition.Storage[word("a")] != word("6") || len(transition.Storage) != 3 {
		t.Fatalf("writes did not retain historical storage precedence: %+v (%v)", transition, err)
	}
	if !maps.Equal(legacy, map[string]string{"10": "0x07", "0xa": "0x08"}) ||
		transition.Storage["10"] != legacy["10"] || transition.Storage["0xa"] != legacy["0xa"] {
		t.Fatal("writing the canonical slot changed a historical entry")
	}

	empty, err := ExecuteBoundedContract("0x00", "0x00000000", caller, nil)
	if err != nil || empty.Storage == nil || len(empty.Storage) != 0 || empty.StorageWrites != nil || empty.Logs != nil {
		t.Fatalf("empty storage must remain writable: %+v (%v)", empty, err)
	}
	empty.Storage[slot] = word("1")

	// A populated map with historical slots and deletions keeps its exact
	// keys, and both the input and the result remain independently writable.
	large := make(map[string]string, 1024)
	for i := range 1024 {
		large[fmt.Sprintf("0x%x", i+16)] = "0x07"
	}
	delete(large, "0x30")
	expected := maps.Clone(large)
	rejected, err := ExecuteBoundedContract(bytecode, "0x00000000", caller, large)
	if err == nil || err.Error() != "local EVM subset execution reverted" ||
		rejected.Storage != nil || rejected.StorageWrites != nil || rejected.Logs != nil || !maps.Equal(large, expected) {
		t.Fatalf("unsupported counter selector exposed state: %+v (%v)", rejected, err)
	}
	copied, err := ExecuteBoundedContract("0x00", "0x00000000", caller, large)
	if err != nil || !maps.Equal(copied.Storage, expected) {
		t.Fatalf("large storage copy differs from input: %v", err)
	}
	delete(copied.Storage, "0x31")
	large["0x32"] = "0x08"
	if large["0x31"] != "0x07" || copied.Storage["0x32"] != "0x07" {
		t.Fatal("large storage maps share writes")
	}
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
	wide := "8" + strings.Repeat("0", 63)
	for _, tc := range []struct{ raw, want string }{
		{"", "0"}, {"0x", "0"}, {"0x0a", "a"}, {"ABCD", "abcd"},
		{"0x" + wide, wide}, {"0x" + wide + "ff", wide},
		{"0x" + wide + "gz", "0"}, {"0x" + wide + "1", "0"},
	} {
		storage[canonical] = tc.raw
		if got := storageValue(storage, slot).Text(16); got != tc.want {
			t.Fatalf("stored word %q returned %s, want %s", tc.raw, got, tc.want)
		}
	}
	t.Run("storage-load-from-the-contract-entrypoint", func(t *testing.T) {
		// Load slot ten and return its 32-byte representation.
		const bytecode = "0x600a5460005260206000f3"
		const selector = "0x00000000"
		full := "ff" + strings.Repeat("ab", 31)
		short := strings.Repeat("0", 60) + "cafe"
		for _, tc := range []struct {
			name, want string
			storage    map[string]string
		}{
			{"full-hex-word", full, map[string]string{canonical: "0x" + full, "10": "0x01"}},
			{"canonical-byte", strings.Repeat("0", 62) + "ef", map[string]string{canonical: "0x" + strings.Repeat("0", 62) + "EF", "10": "0x01"}},
			{"invalid-canonical-byte", strings.Repeat("0", 64), map[string]string{canonical: "0x" + strings.Repeat("0", 62) + "g1", "10": "0x01"}},
			{"nil-storage", strings.Repeat("0", 64), nil},
			{"legacy-decimal-key", short, map[string]string{"10": "CAFE", "0xa": "0x01"}},
			{"legacy-short-hex-key", short, map[string]string{"0xa": "0xcafe"}},
			{"long-word", full, map[string]string{canonical: "0x" + full + "AB"}},
			{"missing-slot", strings.Repeat("0", 64), map[string]string{"0xb": "0xcafe"}},
			{"zero-short-word", strings.Repeat("0", 64), map[string]string{canonical: "00"}},
		} {
			t.Run(tc.name, func(t *testing.T) {
				got, steps, err := CallBoundedContract(bytecode, selector, tc.storage)
				if err != nil || got != "0x"+tc.want || steps != 7 {
					t.Fatalf("load returned %q in %d steps (%v), want %q in 7", got, steps, err, "0x"+tc.want)
				}
				ide, err := runStaticEVMSubset(bytecode, selector, tc.storage, true)
				if err != nil || ide.EncodedResult != got || ide.StepCount != steps {
					t.Fatalf("IDE static load returned %+v (%v), want %q in %d steps", ide, err, got, steps)
				}
			})
		}
	})

}

func TestEVMArithmeticPreservesWordSemantics(t *testing.T) {
	word := func(n string) string { return strings.Repeat("0", 64-len(n)) + n }
	max := strings.Repeat("f", 64)
	topBit := "8" + strings.Repeat("0", 63)
	for _, tc := range []struct {
		name, opcode, top, next, want string
	}{
		{"add", "01", word("1"), word("2"), word("3")},
		{"add-at-small-word-limit", "01", word("fe"), word("1"), word("ff")},
		{"add-above-small-word-limit", "01", word("ff"), word("1"), word("100")},
		{"add-at-uint64-limit", "01", word("fffffffffffffffe"), word("1"), word("ffffffffffffffff")},
		{"add-carry-into-next-word", "01", word("ffffffffffffffff"), word("1"), word("10000000000000000")},
		{"add-wrap", "01", max, word("1"), word("0")},
		{"add-wrap-with-remainder", "01", max, word("2"), word("1")},
		{"subtract-to-zero", "03", word("ff"), word("ff"), word("0")},
		{"subtract-to-small-word", "03", word("100"), word("1"), word("ff")},
		{"subtract-to-wide-word", "03", word("101"), word("1"), word("100")},
		{"subtract-from-above-uint64", "03", word("10000000000000000"), word("1"), word("ffffffffffffffff")},
		{"subtract-wrap", "03", word("0"), word("1"), max},
		{"subtract-wrap-from-top-bit", "03", word("0"), topBit, topBit},
		{"and-preserves-top-bit", "16", topBit, max, topBit},
		{"shift-to-top-bit", "1b", word("ff"), word("1"), topBit},
		{"shift-wrap", "1b", word("ff"), word("2"), word("0")},
		{"shift-out-of-range", "1b", word("100"), word("1"), word("0")},
		{"right-shift-is-logical", "1c", word("ff"), topBit, word("1")},
		{"right-shift-out-of-range", "1c", word("100"), max, word("0")},
		{"signed-less-than", "12", max, word("0"), word("1")},
		{"signed-greater-than", "13", word("0"), max, word("1")},
	} {
		t.Run(tc.name, func(t *testing.T) {
			// Push two words, execute the opcode, then return one 32-byte word.
			code := "0x7f" + tc.next + "7f" + tc.top + tc.opcode + "60005260206000f3"
			result, steps, err := CallBoundedContract(code, "0x00000000", nil)
			if err != nil || result != "0x"+tc.want || steps != 8 {
				t.Fatalf("got %q after %d steps (%v), want %q after 8 steps", result, steps, err, "0x"+tc.want)
			}
			ide, err := runStaticEVMSubset(code, "0x00000000", nil, true)
			if err != nil || ide.EncodedResult != result || ide.StepCount != steps {
				t.Fatalf("IDE got %q after %d steps (%v), want %q after %d steps", ide.EncodedResult, ide.StepCount, err, result, steps)
			}
		})
	}
	t.Run("signed-comparison-boundaries", func(t *testing.T) {
		// The words are ordered by their signed values, from -2^255 to 2^255-1.
		words := []string{
			topBit,
			topBit[:63] + "1",
			max[:63] + "e",
			max,
			word("0"),
			word("1"),
			"7" + max[1:],
		}
		const selector = "0x00000000"
		caller := "0x" + strings.Repeat("1", 40)
		slot, previous := "0x"+word("0"), "0x"+word("2")
		input := map[string]string{slot: previous}
		for i, top := range words {
			for j, next := range words {
				for _, compare := range []struct {
					opcode string
					want   bool
				}{
					{"12", i < j},
					{"13", i > j},
				} {
					want := slot
					if compare.want {
						want = "0x" + word("1")
					}
					prefix := "0x7f" + next + "7f" + top + compare.opcode
					got, steps, err := CallBoundedContract(prefix+"60005260206000f3", selector, input)
					if err != nil || got != want || steps != 8 {
						t.Fatalf("opcode %s operands %d/%d: got %q after %d steps (%v), want %q after 8", compare.opcode, i, j, got, steps, err, want)
					}
					// Store the comparison result, log its encoded word and return it.
					written, err := ExecuteBoundedContract(prefix+"805f555f5260205fa060205ff3", selector, caller, input)
					expectedWrite := StorageWrite{Opcode: "SSTORE", Slot: slot, PreviousValue: previous, NewValue: want}
					if err != nil || written.EncodedResult != want || written.StepCount != 14 ||
						len(written.Storage) != 1 || written.Storage[slot] != want || input[slot] != previous ||
						len(written.StorageWrites) != 1 || written.StorageWrites[0] != expectedWrite ||
						len(written.Logs) != 1 || written.Logs[0].Opcode != "LOG0" ||
						len(written.Logs[0].Topics) != 0 || written.Logs[0].Data != want {
						t.Fatalf("opcode %s operands %d/%d: unexpected transition %+v (%v)", compare.opcode, i, j, written, err)
					}
				}
			}
		}
	})
	t.Run("stack-grows-past-initial-capacity", func(t *testing.T) {
		// Push 33 words, including the high bit at the bottom, then drain
		// the other 32 words before returning the first value.
		const pushes = 32
		code := "0x7f" + topBit + strings.Repeat("6001", pushes) + strings.Repeat("50", pushes) + "60005260206000f3"
		result, steps, err := CallBoundedContract(code, "0x00000000", nil)
		if err != nil || result != "0x"+topBit || steps != 2*pushes+6 {
			t.Fatalf("deep stack: got %q after %d steps (%v)", result, steps, err)
		}
	})
	input := big.NewInt(5)
	var vm evmSubsetVM
	vm.push(input)
	input.SetInt64(9)
	if vm.stack[0].Int64() != 5 {
		t.Fatal("operand stack aliases the supplied word")
	}

	code, err := hex.DecodeString("5f60017f" + max + "81906005600514600560061400")
	if err != nil {
		t.Fatal(err)
	}
	stack := evmSubsetVM{readOnly: true}
	if result, err := stack.run(code, nil); err != nil || result.StepCount != 12 {
		t.Fatalf("stack fixture failed: %+v (%v)", result, err)
	}
	want := []string{word("0"), word("1"), word("1"), max, word("1"), word("0")}
	if len(stack.stack) != len(want) {
		t.Fatalf("got %d stack entries, want %d", len(stack.stack), len(want))
	}
	for i, value := range stack.stack {
		if got := hexWord(value); got != "0x"+want[i] {
			t.Fatalf("stack entry %d got %s, want %s", i, got, want[i])
		}
	}
	stack.stack[2].SetInt64(9)
	if stack.stack[1].Int64() != 1 {
		t.Fatal("DUP aliases the original stack word")
	}
}

func TestEVMWordLoadsPreservePadding(t *testing.T) {
	const returnWord = "60005260206000f3"
	fullWord := strings.Repeat("ab", 32)
	zeroWord := strings.Repeat("00", 32)
	memory := "7f" + fullWord + "600052"
	for _, tc := range []struct {
		name, code, calldata, want string
	}{
		{"calldata-full", "600135", "0x00" + fullWord + "01", fullWord},
		{"calldata-partial", "600235", "0xaabbcdef", "cdef" + strings.Repeat("00", 30)},
		{"calldata-end", "600435", "0xaabbcdef", zeroWord},
		{"calldata-high-bit", "600035", "0x80" + strings.Repeat("00", 31), "80" + strings.Repeat("00", 31)},
		{"calldata-small-word", "600035", "0x" + strings.Repeat("00", 31) + "ff", strings.Repeat("00", 31) + "ff"},
		{"calldata-above-small-word", "600035", "0x" + strings.Repeat("00", 30) + "0100", strings.Repeat("00", 30) + "0100"},
		{"memory-full", memory + "600051", "0x00000000", fullWord},
		{"memory-load-then-overwrite", memory + "6000516000600052", "0x00000000", fullWord},
		{"memory-partial", memory + "601e51", "0x00000000", "abab" + strings.Repeat("00", 30)},
		{"memory-end", memory + "602051", "0x00000000", zeroWord},
		{"memory-small-word-overwritten-after-load", "60ff600052600051610100600052", "0x00000000", strings.Repeat("00", 31) + "ff"},
		{"memory-unaligned-store", "7f" + fullWord + "600152600051", "0x00000000", "00" + strings.Repeat("ab", 31)},
		{"memory-overwrite-zero", memory + "6000600152600051", "0x00000000", "ab" + strings.Repeat("00", 31)},
		{"memory-reserve-gap", memory + "600560e052608051", "0x00000000", zeroWord},
		{"memory-growth-preserves-word", memory + "600560e05260066101005260e051", "0x00000000", strings.Repeat("00", 31) + "05"},
		{"memory-growth-preserves-first-word", memory + "600560e052600661010052600051", "0x00000000", fullWord},
	} {
		t.Run(tc.name, func(t *testing.T) {
			code := "0x" + tc.code + returnWord
			got, _, err := CallBoundedContract(code, tc.calldata, nil)
			if err != nil || got != "0x"+tc.want {
				t.Fatalf("word read got %q (%v), want %q", got, err, "0x"+tc.want)
			}
			ide, err := runStaticEVMSubset(code, tc.calldata, nil, true)
			if err != nil || ide.EncodedResult != got {
				t.Fatalf("IDE word read got %q (%v), want %q", ide.EncodedResult, err, got)
			}
		})
	}
	t.Run("call-input-size-and-prefix", func(t *testing.T) {
		const load = "5f35" + returnWord
		caller := "0x" + strings.Repeat("1", 40)
		for _, tc := range []struct {
			name, code, calldata string
		}{
			{"bare-hex", load, fullWord},
			{"code-and-calldata-fit-exactly", "0x" + load + strings.Repeat("00", 512-len(load)/2), "0x" + fullWord + strings.Repeat("ef", 96)},
			{"long-code", "0x" + load + strings.Repeat("00", 513-len(load)/2), "0x" + fullWord},
			{"long-calldata", "0x" + load, "0x" + fullWord + strings.Repeat("ef", 97)},
		} {
			t.Run(tc.name, func(t *testing.T) {
				want := "0x" + fullWord
				value, steps, err := CallBoundedContract(tc.code, tc.calldata, nil)
				if err != nil || value != want || steps != 7 {
					t.Fatalf("static read returned %q in %d steps (%v), want %q in 7", value, steps, err, want)
				}
				result, err := ExecuteBoundedContract(tc.code, tc.calldata, caller, nil)
				if err != nil || result.EncodedResult != want || result.StepCount != 7 ||
					result.Storage == nil || len(result.Storage) != 0 || len(result.StorageWrites) != 0 || len(result.Logs) != 0 {
					t.Fatalf("write-capable runtime returned %+v (%v), want %q in 7 without any writes or logs", result, err, want)
				}
			})
		}
	})
	t.Run("call-input-errors-in-original-order", func(t *testing.T) {
		caller := "0x" + strings.Repeat("1", 40)
		for _, tc := range []struct {
			code, calldata, staticError, statefulError string
		}{
			{"0x0", "0x0", "decode deployed bytecode: ", "decode deployed bytecode: "},
			{"0x00", "0x0", "decode calldata: ", "decode calldata: "},
			{"0x00", "0x000000", "local EVM subset requires at least a 4-byte staticcall selector", "local EVM subset requires at least a 4-byte transaction selector"},
		} {
			if _, _, err := CallBoundedContract(tc.code, tc.calldata, nil); err == nil || !strings.HasPrefix(err.Error(), tc.staticError) {
				t.Fatalf("static runtime got %v, want %q", err, tc.staticError)
			}
			if _, err := ExecuteBoundedContract(tc.code, tc.calldata, caller, nil); err == nil || !strings.HasPrefix(err.Error(), tc.statefulError) {
				t.Fatalf("write-capable runtime got %v, want %q", err, tc.statefulError)
			}
		}
	})

}

func TestEVMMemoryByteRangesPreserveEncoding(t *testing.T) {
	wordBytes := strings.Repeat("ab", 32)
	memory := "7f" + wordBytes + "600052"
	digest := hex.EncodeToString(legacyKeccak256(bytes.Repeat([]byte{0xab}, 32)))
	for _, tc := range []struct{ name, code, want string }{
		{"return-full", "60206000f3", wordBytes},
		{"return-padded", "6004601ef3", "abab0000"},
		{"return-from-end", "60046020f3", "00000000"},
		{"return-past-end", "60046021f3", "00000000"},
		{"return-wide-padded", "6102005ff3", wordBytes + strings.Repeat("00", 480)},
		{"return-empty", "60006020f3", ""},
		{"return-across-words", "7f" + strings.Repeat("01", 32) + "60205260406000f3", wordBytes + strings.Repeat("01", 32)},
		{"return-one-byte-beyond-two-words", "7f" + strings.Repeat("01", 32) + "60205260416000f3", wordBytes + strings.Repeat("01", 32) + "00"},
		{"hash-full", "602060002060005260206000f3", digest},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, _, err := CallBoundedContract("0x"+memory+tc.code, "0x00000000", nil)
			if err != nil || got != "0x"+tc.want {
				t.Fatalf("got %q (%v), want %q", got, err, "0x"+tc.want)
			}
		})
	}
	t.Run("ide-return-chunk-boundaries", func(t *testing.T) {
		memory := bytes.Repeat([]byte{0x80, 0x01, 0xfe}, 174)
		for _, tc := range []struct{ offset, size int }{
			{0, 64}, {0, 65}, {0, 255}, {0, 256}, {0, 257},
			{1, 511}, {1, 512}, {1, 513},
			{10, 515}, {520, 513}, {522, 513}, {523, 513},
		} {
			data := make([]byte, tc.size)
			if tc.offset < len(memory) {
				copy(data, memory[tc.offset:])
			}
			want := "0x" + hex.EncodeToString(data)
			offset := big.NewInt(int64(tc.offset))
			for _, ide := range []bool{false, true} {
				vm := evmSubsetVM{memory: memory, allowIDEOpcodes: ide}
				if got := vm.encodeMemoryRange(offset, tc.size); got != want {
					t.Errorf("IDE=%t offset=%d size=%d: got %s, want %s", ide, tc.offset, tc.size, got, want)
				}
			}
		}
	})
	t.Run("sha3-padding-capacity-boundary", func(t *testing.T) {
		for _, size := range []int{0, 1, 4, 63, 64, 65, 137, 256} {
			for _, start := range []int{0, 30, 32, 33} {
				wantBytes := make([]byte, size)
				if start < 32 {
					copy(wantBytes, bytes.Repeat([]byte{0xab}, 32-start))
				}
				want := "0x" + hex.EncodeToString(legacyKeccak256(wantBytes))
				code := fmt.Sprintf("0x%s61%04x60%02x2060005260205ff3", memory, size, start)
				got, steps, err := CallBoundedContract(code, "0x00000000", nil)
				if err != nil || got != want || steps != 11 {
					t.Fatalf("SHA3 at %d length %d returned %q after %d steps (%v), want %q after 11 steps", start, size, got, steps, err, want)
				}
			}
		}
	})
	t.Run("consecutive-sha3-words", func(t *testing.T) {
		full := legacyKeccak256(bytes.Repeat([]byte{0xab}, 32))
		padded := legacyKeccak256([]byte{0xab, 0xab, 0, 0})
		// Keep both digests on the stack, then store them as separate words.
		const code = "60205f206004601e206020525f5260405ff3"
		got, steps, err := CallBoundedContract("0x"+memory+code, "0x00000000", nil)
		want := "0x" + hex.EncodeToString(full) + hex.EncodeToString(padded)
		if err != nil || got != want || steps != 16 {
			t.Fatalf("consecutive SHA3 result %q in %d steps (%v), want %q in 16 steps", got, steps, err, want)
		}
	})
	t.Run("memory-before-first-write", func(t *testing.T) {
		zeros := strings.Repeat("00", 32)
		zeroDigest := hex.EncodeToString(legacyKeccak256(make([]byte, 32)))
		for _, tc := range []struct{ name, code, want string }{
			{"return-untouched", "60205ff3", zeros},
			{"return-empty-untouched", "5f5ff3", ""},
			{"load-untouched", "5f515f5260205ff3", zeros},
			{"hash-untouched", "60205f205f5260205ff3", zeroDigest},
			{"first-write-past-reserve", "7f" + wordBytes + "610100526101205ff3", strings.Repeat("00", 256) + wordBytes},
		} {
			t.Run(tc.name, func(t *testing.T) {
				got, _, err := CallBoundedContract("0x"+tc.code, "0x00000000", nil)
				if err != nil || got != "0x"+tc.want {
					t.Fatalf("got %q (%v), want %q", got, err, "0x"+tc.want)
				}
			})
		}
		caller := "0x" + strings.Repeat("1", 40)
		result, err := ExecuteBoundedContract("0x60205fa000", "0x00000000", caller, nil)
		if err != nil || result.EncodedResult != "0x" || result.StepCount != 4 ||
			len(result.Logs) != 1 || result.Logs[0].Data != "0x"+zeros {
			t.Fatalf("unexpected log from untouched memory: %+v (%v)", result, err)
		}
	})
	t.Run("repeated-memory-growth", func(t *testing.T) {
		const writes, stride = 12, 96
		var code strings.Builder
		code.WriteString("0x")
		expected := make([]byte, writes*stride)
		for i := range writes {
			offset := i*stride + 1
			fmt.Fprintf(&code, "60%02x61%04x52", i+1, offset)
			expected[offset+31] = byte(i + 1)
		}
		fmt.Fprintf(&code, "61%04x5ff3", len(expected))
		want := "0x" + hex.EncodeToString(expected)
		got, steps, err := CallBoundedContract(code.String(), "0x00000000", nil)
		if err != nil || got != want || steps != 3*writes+3 {
			t.Fatalf("repeated writes did not preserve the original values and zero gaps: %d steps (%v)", steps, err)
		}
	})
	t.Run("log-remains-detached", func(t *testing.T) {
		// Log the word, overwrite it in memory, and then return the new value.
		code := "0x" + memory + "60206000a0600060005260206000f3"
		result, err := ExecuteBoundedContract(code, "0x00000000", "0x"+strings.Repeat("1", 40), nil)
		if err != nil || result.EncodedResult != "0x"+strings.Repeat("00", 32) ||
			len(result.Logs) != 1 || result.Logs[0].Data != "0x"+wordBytes {
			t.Fatalf("log or return differs after overwrite: %+v (%v)", result, err)
		}
	})
	t.Run("log-padded-and-empty", func(t *testing.T) {
		// Read across the end of initialized memory, then record a zero-length log.
		code := "0x" + memory + "6004601ea060006020a060026021a000"
		result, err := ExecuteBoundedContract(code, "0x00000000", "0x"+strings.Repeat("1", 40), nil)
		if err != nil || len(result.Logs) != 3 || result.Logs[0].Data != "0xabab0000" ||
			result.Logs[1].Data != "0x" || result.Logs[2].Data != "0x0000" {
			t.Fatalf("padded and empty log data differs: %+v (%v)", result, err)
		}
	})
	t.Run("log-opcode-and-topic-order", func(t *testing.T) {
		caller := "0x" + strings.Repeat("1", 40)
		for count := range 5 {
			// Topics are popped in order after the offset and size.
			const topicPushes = "6004600360026001"
			code := "0x" + topicPushes[len(topicPushes)-4*count:] + "60006000" + fmt.Sprintf("%02x", 0xa0+count) + "00"
			transition, err := runStatefulEVMSubset(code, "0x00000000", caller, nil)
			if err != nil || transition.LogCount != 1 || len(transition.Logs) != 1 {
				t.Fatalf("LOG%d: %+v (%v)", count, transition, err)
			}
			log := transition.Logs[0]
			if log.Opcode != fmt.Sprintf("LOG%d", count) || log.Data != "0x" || len(log.Topics) != count {
				t.Fatalf("LOG%d: %+v", count, log)
			}
			for i, topic := range log.Topics {
				if topic != fmt.Sprintf("0x%064x", i+1) {
					t.Fatalf("LOG%d topic %d: %s", count, i, topic)
				}
			}
		}
	})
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
