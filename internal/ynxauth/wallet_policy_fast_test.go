package ynxauth

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"reflect"
	"sort"
	"strings"
	"testing"
	"time"
)

// Exact e994/3b bounded decoder retained as an independent test oracle.
func reference3bWalletPolicyProjection(raw, expectedNetwork []byte, expectedOwner string) (State, error) {
	var s State
	if len(raw) == 0 || len(raw) > MaxWalletPolicyProjectionBytes || len(expectedNetwork) != 32 {
		return s, errors.New("invalid bounded wallet policy projection")
	}
	var p boundedWalletPolicyProjection
	d := json.NewDecoder(bytes.NewReader(raw))
	d.DisallowUnknownFields()
	if d.Decode(&p) != nil || d.Decode(&struct{}{}) != io.EOF {
		return s, errors.New("invalid wallet policy projection JSON")
	}
	network, err := walletPolicyHex(p.NetworkID, 32)
	if err != nil || !bytes.Equal(network, expectedNetwork) || p.Records.count > MaxWalletPolicyProjectionRecords || p.Revocations.count > 1 {
		return s, errors.New("wallet policy network or record bound mismatch")
	}
	s = State{Version: p.Version, NetworkID: network, EnableAt: p.EnableAt, Records: []Record{}}
	for _, r := range p.Records.values {
		a, aerr := walletPolicyHex(r.PKA, 2592)
		b, berr := walletPolicyHex(r.PKB, 64)
		if aerr != nil || berr != nil {
			return State{}, errors.New("invalid full wallet policy public keys")
		}
		s.Records = append(s.Records, Record{AlgorithmVersion: r.AlgorithmVersion, Owner: r.Owner, PKA: a, PKB: b, Revision: r.Revision, RegisteredAt: r.RegisteredAt, ActiveFrom: r.ActiveFrom, LedgerNonce: r.LedgerNonce})
	}
	for _, r := range p.Revocations.values {
		s.Revocations = append(s.Revocations, RevocationRecord{Owner: r.Owner, AuthorizingRevision: r.AuthorizingRevision, ThroughRevision: r.ThroughRevision, RegisteredAt: r.RegisteredAt, RevokedFrom: r.RevokedFrom, LedgerNonce: r.LedgerNonce})
	}
	canonical, err := EncodeWalletPolicyProjection(s, expectedOwner)
	if err != nil || !bytes.Equal(canonical, raw) {
		return State{}, errors.New("noncanonical or mismatched wallet policy projection")
	}
	return s, nil
}

func TestWalletPolicyFastBoundAndDifferential(t *testing.T) {
	s, owner := walletPolicyProjectionFixture()
	raw, err := EncodeWalletPolicyProjection(s, owner)
	if err != nil {
		t.Fatal(err)
	}
	array := func(n int) []byte { return []byte(`{"records":[` + strings.Repeat("null,", n-1) + `null]}`) }
	if !walletPolicySmallArrayBound(array(1024)) || walletPolicySmallArrayBound(array(1025)) {
		t.Fatal("comma bound must keep 1024 and route 1025 to bounded parser")
	}
	if walletPolicySmallArrayBound([]byte(`{"records":["unfinished\`)) {
		t.Fatal("unfinished string cannot take fast path")
	}
	if !walletPolicySmallArrayBound([]byte(`{"records":["escaped \\\" comma, stays in string"]}`)) {
		t.Fatal("quoted comma was miscounted")
	}
	large := array(1025)
	withQuotedCommas, err := json.Marshal(map[string]any{"x": strings.Repeat(",", 3000), "records": make([]any, 1025)})
	if err != nil || walletPolicySmallArrayBound(withQuotedCommas) {
		t.Fatal("oversize array with quoted commas must use bounded parser")
	}
	inputs := [][]byte{raw, append(bytes.Clone(raw), '\n'), append(bytes.Clone(raw), []byte(`{}`)...), raw[:len(raw)-1], large,
		bytes.Replace(raw, []byte(`,"records":`), []byte(`,"records":[],"records":`), 1),
		append(bytes.Clone(raw[:len(raw)-1]), []byte(`,"records":[{}]}`)...),
		append(bytes.Clone(raw[:len(raw)-1]), []byte(`,"records":null,"records":[{}]}`)...),
		append(bytes.Clone(raw[:len(raw)-1]), []byte(`,"records":[],"records":[{}]}`)...),
		append(append(bytes.Clone(raw[:len(raw)-2]), []byte(strings.Repeat(",{}", 1024))...), []byte(`],"records":[{}]}`)...),
		bytes.Replace(raw, []byte(`"records"`), []byte(`"reco\u0072ds"`), 1),
		bytes.Replace(raw, []byte(`"enableAt":"1"`), []byte(`"enableAt":1`), 1),
		bytes.Replace(raw, []byte(`{"version":`), []byte(`{"unknown":false,"version":`), 1),
		[]byte(`{"records":[` + strings.Repeat("{},", 1024) + `{"unknown":1}]}`),
	}
	for i := 0; i < 512; i++ {
		changed := bytes.Clone(raw)
		changed[(i*67)%len(changed)] ^= byte(i%255 + 1)
		inputs = append(inputs, changed)
	}
	for i, input := range inputs {
		old, oe := reference3bWalletPolicyProjection(input, s.NetworkID, owner)
		got, ge := DecodeWalletPolicyProjection(input, s.NetworkID, owner)
		if fmt.Sprint(oe) != fmt.Sprint(ge) || (oe == nil && !reflect.DeepEqual(old, got)) {
			t.Fatalf("case %d original=%v candidate=%v", i, oe, ge)
		}
	}
	wrongNetwork := bytes.Clone(s.NetworkID)
	wrongNetwork[0] ^= 1
	for _, binding := range []struct {
		network []byte
		owner   string
	}{{wrongNetwork, owner}, {s.NetworkID, "0x" + strings.Repeat("2", 40)}} {
		_, oe := reference3bWalletPolicyProjection(raw, binding.network, binding.owner)
		_, ge := DecodeWalletPolicyProjection(raw, binding.network, binding.owner)
		if oe == nil || fmt.Sprint(oe) != fmt.Sprint(ge) {
			t.Fatalf("binding original=%v candidate=%v", oe, ge)
		}
	}
	for _, n := range []int{0, 1, 64, 1024} {
		state := s.Clone()
		state.Records = make([]Record, n)
		for i := range state.Records {
			r := s.Records[0]
			r.Revision = uint64(i + 1)
			r.RegisteredAt = uint64(2*i + 1)
			r.ActiveFrom = uint64(2*i + 2)
			r.LedgerNonce = uint64(i + 1)
			state.Records[i] = r
		}
		input, e := EncodeWalletPolicyProjection(state, owner)
		if e != nil {
			t.Fatal(e)
		}
		old, oe := reference3bWalletPolicyProjection(input, s.NetworkID, owner)
		got, ge := DecodeWalletPolicyProjection(input, s.NetworkID, owner)
		if oe != nil || ge != nil || !reflect.DeepEqual(old, got) {
			t.Fatalf("records=%d original=%v candidate=%v", n, oe, ge)
		}
		if n == 1024 {
			var wire WalletPolicyProjection
			if err := json.Unmarshal(input, &wire); err != nil {
				t.Fatal(err)
			}
			next := wire.Records[1023]
			next.Revision++
			next.RegisteredAt += 2
			next.ActiveFrom += 2
			next.LedgerNonce++
			wire.Records = append(wire.Records, next)
			over, err := json.Marshal(wire)
			if err != nil {
				t.Fatal(err)
			}
			if len(over) > MaxWalletPolicyProjectionBytes || walletPolicySmallArrayBound(over) {
				t.Fatal("1025 full records must use bounded path")
			}
			_, oe := reference3bWalletPolicyProjection(over, s.NetworkID, owner)
			_, ge := DecodeWalletPolicyProjection(over, s.NetworkID, owner)
			if oe == nil || fmt.Sprint(oe) != fmt.Sprint(ge) {
				t.Fatalf("1025 original=%v candidate=%v", oe, ge)
			}
		}
	}
}

// Diagnostic only: interleaved arms use the same immutable synthetic input;
// no claims about complete signing, chain throughput, or a production device.
func TestWalletPolicyFastPairedCost(t *testing.T) {
	s, owner := walletPolicyProjectionFixture()
	original := s.Records[0]
	s.Records = make([]Record, 64)
	for i := range s.Records {
		r := original
		r.Revision = uint64(i + 1)
		r.RegisteredAt = uint64(2*i + 1)
		r.ActiveFrom = uint64(2*i + 2)
		r.LedgerNonce = uint64(i + 1)
		s.Records[i] = r
	}
	raw, err := EncodeWalletPolicyProjection(s, owner)
	if err != nil {
		t.Fatal(err)
	}
	decode := []func([]byte, []byte, string) (State, error){reference3bWalletPolicyProjection, DecodeWalletPolicyProjection}
	var samples [2][]int64
	for pair := -2; pair < 8; pair++ {
		for step := 0; step < 2; step++ {
			arm := (pair + 2 + step) % 2
			start := time.Now()
			for i := 0; i < 10; i++ {
				if _, err := decode[arm](raw, s.NetworkID, owner); err != nil {
					t.Fatal(err)
				}
			}
			duration := time.Since(start).Nanoseconds() / 10
			if pair >= 0 {
				samples[arm] = append(samples[arm], duration)
			}
		}
	}
	for arm, name := range []string{"original3b", "candidate"} {
		sorted := append([]int64(nil), samples[arm]...)
		sort.Slice(sorted, func(i, j int) bool { return sorted[i] < sorted[j] })
		t.Logf("arm=%s ns_per_parse=%v median_ns=%d input_bytes=%d", name, samples[arm], (sorted[3]+sorted[4])/2, len(raw))
	}
}

func BenchmarkWalletPolicyFast64(b *testing.B) {
	s, owner := walletPolicyProjectionFixture()
	original := s.Records[0]
	s.Records = make([]Record, 64)
	for i := range s.Records {
		r := original
		r.Revision = uint64(i + 1)
		r.RegisteredAt = uint64(2*i + 1)
		r.ActiveFrom = uint64(2*i + 2)
		r.LedgerNonce = uint64(i + 1)
		s.Records[i] = r
	}
	raw, err := EncodeWalletPolicyProjection(s, owner)
	if err != nil {
		b.Fatal(err)
	}
	for _, item := range []struct {
		name   string
		decode func([]byte, []byte, string) (State, error)
	}{{"original3b", reference3bWalletPolicyProjection}, {"candidate", DecodeWalletPolicyProjection}} {
		b.Run(item.name, func(b *testing.B) {
			b.ReportAllocs()
			b.SetBytes(int64(len(raw)))
			for i := 0; i < b.N; i++ {
				if _, err := item.decode(raw, s.NetworkID, owner); err != nil {
					b.Fatal(err)
				}
			}
		})
	}
}
