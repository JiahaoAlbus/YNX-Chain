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
