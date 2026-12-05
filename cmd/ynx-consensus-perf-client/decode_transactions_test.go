package main

import (
	"bytes"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"strings"
	"testing"
)

// This tests only input decoding and ordering. It does not submit or verify a
// transaction and is not a claim about consensus or network behaviour.
func TestDecodeTransactionsCanonicalAndErrorOrder(t *testing.T) {
	maximum := bytes.Repeat([]byte{0xa5}, 64*1024)
	oversized := bytes.Repeat([]byte{0x5a}, 64*1024+1)
	cases := []struct {
		name    string
		inputs  []string
		want    string
		decoded [][]byte
	}{
		{"valid", []string{"AQ==", "AgM=", base64.StdEncoding.EncodeToString(maximum)}, "", [][]byte{{1}, {2, 3}, maximum}},
		{"empty", []string{""}, "transaction 0 must be canonical base64 containing 1..65536 bytes", nil},
		{"only_newline", []string{"\r\n"}, "transaction 0 must be canonical base64 containing 1..65536 bytes", nil},
		{"bad_tail_bits", []string{"AR=="}, "transaction 0 must be canonical base64 containing 1..65536 bytes", nil},
		{"missing_padding", []string{"AQ"}, "transaction 0 must be canonical base64 containing 1..65536 bytes", nil},
		{"nonalphabet", []string{"AQ==\t"}, "transaction 0 must be canonical base64 containing 1..65536 bytes", nil},
		{"newline", []string{"AQ==\r\n"}, "transaction 0 is not canonical base64", nil},
		{"oversized_before_newline", []string{base64.StdEncoding.EncodeToString(oversized) + "\n"}, "transaction 0 must be canonical base64 containing 1..65536 bytes", nil},
		{"duplicate", []string{"AQ==", "AQ=="}, "duplicate transaction at index 1", nil},
		{"canonical_error_before_later_duplicate", []string{"AQ==\n", "AQ=="}, "transaction 0 is not canonical base64", nil},
		{"duplicate_before_later_canonical_error", []string{"AQ==", "AQ==", "AQ==\n"}, "duplicate transaction at index 1", nil},
	}
	for _, tc := range cases {
		raw, err := json.Marshal(transactionInput{Transactions: tc.inputs})
		if err != nil {
			t.Fatal(err)
		}
		got, err := decodeTransactions(raw)
		if tc.want != "" {
			if err == nil || err.Error() != tc.want {
				t.Fatalf("%s: got error %v, want %q", tc.name, err, tc.want)
			}
			continue
		}
		if err != nil || len(got) != len(tc.decoded) {
			t.Fatalf("%s: got %d transactions, error %v", tc.name, len(got), err)
		}
		for i, want := range tc.decoded {
			if !bytes.Equal(got[i], want) {
				t.Fatalf("%s: decoded transaction %d changed", tc.name, i)
			}
		}
	}
	if _, err := decodeTransactions([]byte(`{"transactions":["AQ=="]} {}`)); err == nil || !strings.Contains(err.Error(), "exactly one JSON value") {
		t.Fatalf("trailing JSON was not rejected: %v", err)
	}
}

// Synthetic input preparation only: this does not submit transactions or
// measure nodes, network throughput, or finality.
func BenchmarkDecodeTransactionsInput(b *testing.B) {
	input := transactionInput{Transactions: make([]string, 2048)}
	for i := range input.Transactions {
		raw := make([]byte, 1024)
		binary.BigEndian.PutUint64(raw, uint64(i))
		input.Transactions[i] = base64.StdEncoding.EncodeToString(raw)
	}
	data, err := json.Marshal(input)
	if err != nil {
		b.Fatal(err)
	}
	b.ReportAllocs()
	b.ResetTimer()
	for b.Loop() {
		if _, err := decodeTransactions(data); err != nil {
			b.Fatal(err)
		}
	}
}
