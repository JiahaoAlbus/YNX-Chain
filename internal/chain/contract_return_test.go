package chain

import (
	"math/big"
	"strconv"
	"strings"
	"testing"
)

func TestContractUnsignedABIReturnWidths(t *testing.T) {
	const zeroWord = "0x0000000000000000000000000000000000000000000000000000000000000000"
	for width := 8; width <= 256; width += 8 {
		name := "uint" + strconv.Itoa(width)
		t.Run(name, func(t *testing.T) {
			outputs := []string{name}
			max := new(big.Int).Lsh(big.NewInt(1), uint(width))
			max.Sub(max, big.NewInt(1))
			value := max.Text(10)
			want := "0x" + strings.Repeat("0", 64-width/4) + strings.Repeat("f", width/4)
			if got := encodeContractReturn(value, outputs); got != want {
				t.Errorf("encode %s: %q, want %q", value, got, want)
			}
			if got := decodeContractReturn(want, outputs); got != value {
				t.Errorf("decode %s: %q, want %q", want, got, value)
			}
			aboveMax := max.Add(max, big.NewInt(1)).Text(10)
			if got := encodeContractReturn(aboveMax, outputs); got != zeroWord {
				t.Errorf("encode out-of-range %s: %q, want %q", aboveMax, got, zeroWord)
			}
		})
	}
	for _, name := range []string{"uint0", "uint016", "uint+16", "uint7", "uint264", "uint16[]"} {
		outputs := []string{name}
		if got, want := encodeContractReturn("7", outputs), evmHexData("7"); got != want {
			t.Errorf("encode non-scalar %s: %q, want original fallback %q", name, got, want)
		}
		if got := decodeContractReturn(zeroWord, outputs); got != zeroWord {
			t.Errorf("decode non-scalar %s: %q, want the original word", name, got)
		}
	}
}

func TestContractFixedBytesABIReturn(t *testing.T) {
	for width := 1; width <= 32; width++ {
		name := "bytes" + strconv.Itoa(width)
		t.Run(name, func(t *testing.T) {
			outputs := []string{name}
			literal := "0x" + strings.Repeat("aB", width)
			normalized := strings.ToLower(literal)
			want := normalized + strings.Repeat("00", 32-width)
			if got := encodeContractReturn(literal, outputs); got != want {
				t.Errorf("encoded %s: %q, want %q", literal, got, want)
			}
			if got := decodeContractReturn(want, outputs); got != normalized {
				t.Errorf("decoded %s: %q, want %q", want, got, normalized)
			}
			if width < 32 {
				badPadding := want[:len(want)-2] + "01"
				if got := decodeContractReturn(badPadding, outputs); got != badPadding {
					t.Errorf("decoded word with nonzero padding: %q, want original %q", got, badPadding)
				}
			}
			for _, value := range []string{literal + "00", "render()", literal[:len(literal)-1] + "z"} {
				if got, fallback := encodeContractReturn(value, outputs), evmHexData(value); got != fallback {
					t.Errorf("encoded unsupported literal %s: %q, want original fallback %q", value, got, fallback)
				}
			}
		})
	}
	for _, name := range []string{"bytes", "bytes0", "bytes04", "bytes+4", "bytes33", "bytes4[]"} {
		outputs := []string{name}
		const literal = "0x1a2b3c4d"
		word := literal + strings.Repeat("00", 28)
		if got, want := encodeContractReturn(literal, outputs), evmHexData(literal); got != want {
			t.Errorf("encode unsupported %s: %q, want original fallback %q", name, got, want)
		}
		if got := decodeContractReturn(word, outputs); got != word {
			t.Errorf("decode unsupported %s: %q, want original word %q", name, got, word)
		}
	}
	multi := "0x1a2b3c4d" + strings.Repeat("00", 60)
	if got := decodeContractReturn(multi, []string{"bytes4", "bool"}); got != multi {
		t.Errorf("decode multiple outputs: %q, want original bytes %q", got, multi)
	}
}

func TestContractQuotedHexABIReturn(t *testing.T) {
	outputs := []string{"bytes4"}
	for _, tc := range []struct{ literal, digits string }{
		{`hex"1A2B3C4D"`, "1a2b3c4d"}, {"hex'1a2b3c4d'", "1a2b3c4d"},
		{`hex"1A2B"`, "1a2b"}, {"hex'12_34_AB'", "1234ab"}, {`hex""`, ""},
		{`hex"12_34_AB_CD"`, "1234abcd"},
		{`hex"12" hex"34"`, "1234"}, {`hex"12"hex"34"`, "1234"},
		{`hex'12' hex"34_AB"`, "1234ab"}, {`hex"" hex"34"`, "34"},
		{`hex"12_34" hex'AB_CD'`, "1234abcd"},
	} {
		want := "0x" + tc.digits + strings.Repeat("0", 64-len(tc.digits))
		if got := encodeContractReturn(tc.literal, outputs); got != want {
			t.Errorf("encode %s: %q, want %q", tc.literal, got, want)
		}
	}
	// A persisted result with a missing delimiter has no original source to reparse.
	for _, value := range []string{
		`hex"1A2B3C4D`, `hex"1a2b3c4d'`, `hex"1a2b3c4z"`, `hex"1a2b3c4d" + hex"00"`,
		`hex"1234ABCDFF"`, `hex"1_234"`, `hex"12__34"`, `hex"1234_"`, `hex"_1234"`, `hex"123"`,
		"0x1234",
		`hex"1234" hex"ABCDFF"`, `hex"12" "34"`, `hex"12" hex"34`, `hex"12_" hex"34"`,
	} {
		if got, fallback := encodeContractReturn(value, outputs), evmHexData(value); got != fallback {
			t.Errorf("encode unsupported %s: %q, want original fallback %q", value, got, fallback)
		}
	}
}

func TestContractSignedABIReturnWidths(t *testing.T) {
	zeroWord := "0x" + strings.Repeat("0", 64)
	for width := 8; width <= 256; width += 8 {
		name := "int" + strconv.Itoa(width)
		t.Run(name, func(t *testing.T) {
			outputs := []string{name}
			bound := new(big.Int).Lsh(big.NewInt(1), uint(width-1))
			max := new(big.Int).Sub(bound, big.NewInt(1)).Text(10)
			digits := width / 4
			for _, tc := range []struct{ value, word string }{
				{max, "0x" + strings.Repeat("0", 64-digits) + "7" + strings.Repeat("f", digits-1)},
				{"-" + bound.Text(10), "0x" + strings.Repeat("f", 64-digits) + "8" + strings.Repeat("0", digits-1)},
				{"-1", "0x" + strings.Repeat("f", 64)},
				{"0", zeroWord},
			} {
				if got := encodeContractReturn(tc.value, outputs); got != tc.word {
					t.Errorf("encode %s: %q, want %q", tc.value, got, tc.word)
				}
				if got := decodeContractReturn(tc.word, outputs); got != tc.value {
					t.Errorf("decode %s: %q, want %q", tc.word, got, tc.value)
				}
			}
			belowMin := "-" + new(big.Int).Add(bound, big.NewInt(1)).Text(10)
			for _, value := range []string{bound.Text(10), belowMin, "2 ** 4"} {
				if got, want := encodeContractReturn(value, outputs), evmHexData(value); got != want {
					t.Errorf("encode unsupported or out-of-range %s: %q, want original fallback %q", value, got, want)
				}
			}
		})
	}
	for _, word := range []string{
		"0x" + strings.Repeat("0", 62) + "80",
		"0x" + strings.Repeat("f", 62) + "7f",
	} {
		if got := decodeContractReturn(word, []string{"int8"}); got != word {
			t.Errorf("decode word without canonical sign extension: %q, want original %q", got, word)
		}
	}
	for _, name := range []string{"int0", "int016", "int+16", "int7", "int264", "int16[]"} {
		outputs := []string{name}
		if got, want := encodeContractReturn("-7", outputs), evmHexData("-7"); got != want {
			t.Errorf("encode unsupported %s: %q, want original fallback %q", name, got, want)
		}
		if got := decodeContractReturn(zeroWord, outputs); got != zeroWord {
			t.Errorf("decode unsupported %s: %q, want original word %q", name, got, zeroWord)
		}
	}
}
