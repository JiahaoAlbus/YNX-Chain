package ynxauth

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"reflect"
	"runtime"
	"strings"
	"testing"
)

// legacyWalletPolicyProjection is the original bf019 parser, retained solely
// as a differential oracle for this test. It does not sign or access a node.
func legacyWalletPolicyProjection(raw, expectedNetwork []byte, owner string) (State, error) {
	var s State
	if len(raw) == 0 || len(raw) > MaxWalletPolicyProjectionBytes || len(expectedNetwork) != 32 {
		return s, errors.New("invalid bounded wallet policy projection")
	}
	var p WalletPolicyProjection
	d := json.NewDecoder(bytes.NewReader(raw))
	d.DisallowUnknownFields()
	if d.Decode(&p) != nil || d.Decode(&struct{}{}) != io.EOF {
		return s, errors.New("invalid wallet policy projection JSON")
	}
	network, err := walletPolicyHex(p.NetworkID, 32)
	if err != nil || !bytes.Equal(network, expectedNetwork) || len(p.Records) > MaxWalletPolicyProjectionRecords || len(p.Revocations) > 1 {
		return s, errors.New("wallet policy network or record bound mismatch")
	}
	s = State{Version: p.Version, NetworkID: network, EnableAt: p.EnableAt, Records: []Record{}}
	for _, r := range p.Records {
		a, aerr := walletPolicyHex(r.PKA, 2592)
		b, berr := walletPolicyHex(r.PKB, 64)
		if aerr != nil || berr != nil {
			return State{}, errors.New("invalid full wallet policy public keys")
		}
		s.Records = append(s.Records, Record{AlgorithmVersion: r.AlgorithmVersion, Owner: r.Owner, PKA: a, PKB: b, Revision: r.Revision, RegisteredAt: r.RegisteredAt, ActiveFrom: r.ActiveFrom, LedgerNonce: r.LedgerNonce})
	}
	for _, r := range p.Revocations {
		s.Revocations = append(s.Revocations, RevocationRecord{Owner: r.Owner, AuthorizingRevision: r.AuthorizingRevision, ThroughRevision: r.ThroughRevision, RegisteredAt: r.RegisteredAt, RevokedFrom: r.RevokedFrom, LedgerNonce: r.LedgerNonce})
	}
	canonical, err := EncodeWalletPolicyProjection(s, owner)
	if err != nil || !bytes.Equal(canonical, raw) {
		return State{}, errors.New("noncanonical or mismatched wallet policy projection")
	}
	return s, nil
}

func TestWalletPolicyProjectionBoundedDifferential(t *testing.T) {
	s, owner := walletPolicyProjectionFixture()
	raw, err := EncodeWalletPolicyProjection(s, owner)
	if err != nil {
		t.Fatal(err)
	}
	cases := map[string][]byte{
		"canonical":                          raw,
		"duplicate key":                      bytes.Replace(raw, []byte(`{"version":`), []byte(`{"version":"x","version":`), 1),
		"duplicate records":                  bytes.Replace(raw, []byte(`,"records":`), []byte(`,"records":[],"records":`), 1),
		"duplicate records reuse":            append(bytes.Clone(raw[:len(raw)-1]), []byte(`,"records":[{}]}`)...),
		"duplicate records partial":          append(bytes.Clone(raw[:len(raw)-1]), []byte(`,"records":[{"revision":"2"}]}`)...),
		"duplicate records null":             append(bytes.Clone(raw[:len(raw)-1]), []byte(`,"records":null}`)...),
		"duplicate records empty":            append(bytes.Clone(raw[:len(raw)-1]), []byte(`,"records":[]}`)...),
		"duplicate records shrink expand":    append(bytes.Clone(raw[:len(raw)-1]), []byte(`,"records":[{}],"records":[{},{}]}`)...),
		"duplicate empty then object":        append(bytes.Clone(raw[:len(raw)-1]), []byte(`,"records":[],"records":[{}]}`)...),
		"duplicate null then object":         append(bytes.Clone(raw[:len(raw)-1]), []byte(`,"records":null,"records":[{}]}`)...),
		"oversize valid first then shrink":   append(append(bytes.Clone(raw[:len(raw)-2]), []byte(strings.Repeat(",{}", 1024))...), []byte(`],"records":[{}]}`)...),
		"duplicate revocations":              bytes.Replace(raw, []byte(`,"records":`), []byte(`,"revocations":[],"revocations":[],"records":`), 1),
		"nested duplicate owner":             bytes.Replace(raw, []byte(`"owner":`), []byte(`"owner":"ignored","owner":`), 1),
		"duplicate escaped key":              bytes.Replace(raw, []byte(`,"records":`), []byte(`,"records":[],"reco\u0072ds":`), 1),
		"wrong scalar type":                  bytes.Replace(raw, []byte(`"enableAt":"1"`), []byte(`"enableAt":1`), 1),
		"unknown field":                      bytes.Replace(raw, []byte(`{"version":`), []byte(`{"unknown":0,"version":`), 1),
		"null records":                       bytes.Replace(raw, raw[bytes.Index(raw, []byte(`"records":`))+10:len(raw)-1], []byte("null"), 1),
		"records object":                     bytes.Replace(raw, raw[bytes.Index(raw, []byte(`"records":`))+10:len(raw)-1], []byte("{}"), 1),
		"null revocations":                   bytes.Replace(raw, []byte(`,"records":`), []byte(`,"revocations":null,"records":`), 1),
		"revocations object":                 bytes.Replace(raw, []byte(`,"records":`), []byte(`,"revocations":{},"records":`), 1),
		"nested records":                     []byte(`{"records":[[{}]]}`),
		"escaped key":                        bytes.Replace(raw, []byte(`"records"`), []byte(`"reco\u0072ds"`), 1),
		"trailing object":                    append(bytes.Clone(raw), []byte(`{}`)...),
		"short public key":                   bytes.Replace(raw, []byte(`"pkB":"`+strings.Repeat("ef", 64)), []byte(`"pkB":"ef`), 1),
		"long public key":                    bytes.Replace(raw, []byte(`"pkB":"`+strings.Repeat("ef", 64)), []byte(`"pkB":"`+strings.Repeat("ef", 65)), 1),
		"trailing newline":                   append(bytes.Clone(raw), '\n'),
		"truncated":                          raw[:len(raw)-1],
		"wrong key case":                     bytes.Replace(raw, []byte(`"records"`), []byte(`"Records"`), 1),
		"too many tiny records":              []byte(`{"records":[` + strings.Repeat("{},", 1024) + `{}]}`),
		"too many revocations":               []byte(`{"revocations":[{},{}]}`),
		"oversize then wrong type":           []byte(`{"records":[` + strings.Repeat("{},", 1025) + `3]}`),
		"oversize then unknown record field": []byte(`{"records":[` + strings.Repeat("{},", 1025) + `{"bad":1}]}`),
		"oversize then duplicate empty":      []byte(`{"records":[` + strings.Repeat("{},", 1025) + `{}],"records":[]}`),
	}
	for name, input := range cases {
		t.Run(name, func(t *testing.T) {
			old, oldErr := legacyWalletPolicyProjection(input, s.NetworkID, owner)
			got, gotErr := DecodeWalletPolicyProjection(input, s.NetworkID, owner)
			if fmt.Sprint(oldErr) != fmt.Sprint(gotErr) || (oldErr == nil && !reflect.DeepEqual(old, got)) {
				t.Fatalf("legacy=%v bounded=%v", oldErr, gotErr)
			}
		})
	}
	t.Run("byte mutations", func(t *testing.T) {
		for i := 0; i < 512; i++ {
			input := bytes.Clone(raw)
			input[(i*67)%len(input)] ^= byte(i%255 + 1)
			old, oldErr := legacyWalletPolicyProjection(input, s.NetworkID, owner)
			got, gotErr := DecodeWalletPolicyProjection(input, s.NetworkID, owner)
			if fmt.Sprint(oldErr) != fmt.Sprint(gotErr) || (oldErr == nil && !reflect.DeepEqual(old, got)) {
				t.Fatalf("mutation %d legacy=%v bounded=%v", i, oldErr, gotErr)
			}
		}
	})
	t.Run("independently selected owner and network", func(t *testing.T) {
		wrongNetwork := bytes.Clone(s.NetworkID)
		wrongNetwork[0] ^= 1
		for _, binding := range []struct {
			network []byte
			owner   string
		}{{wrongNetwork, owner}, {s.NetworkID, "0x" + strings.Repeat("2", 40)}} {
			_, oldErr := legacyWalletPolicyProjection(raw, binding.network, binding.owner)
			_, gotErr := DecodeWalletPolicyProjection(raw, binding.network, binding.owner)
			if oldErr == nil || fmt.Sprint(oldErr) != fmt.Sprint(gotErr) {
				t.Fatalf("different binding: legacy=%v bounded=%v", oldErr, gotErr)
			}
		}
	})
	for _, n := range []int{0, 1, MaxWalletPolicyProjectionRecords} {
		t.Run(fmt.Sprintf("valid records %d", n), func(t *testing.T) {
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
			old, oe := legacyWalletPolicyProjection(input, s.NetworkID, owner)
			got, ge := DecodeWalletPolicyProjection(input, s.NetworkID, owner)
			if oe != nil || ge != nil || !reflect.DeepEqual(old, got) {
				t.Fatalf("legacy=%v bounded=%v", oe, ge)
			}
			if n == MaxWalletPolicyProjectionRecords {
				var wire WalletPolicyProjection
				if err := json.Unmarshal(input, &wire); err != nil {
					t.Fatal(err)
				}
				next := wire.Records[len(wire.Records)-1]
				next.Revision++
				next.RegisteredAt += 2
				next.ActiveFrom += 2
				next.LedgerNonce++
				wire.Records = append(wire.Records, next)
				over, err := json.Marshal(wire)
				if err != nil {
					t.Fatal(err)
				}
				if len(over) > MaxWalletPolicyProjectionBytes {
					t.Fatal("1025-record fixture exceeds byte bound")
				}
				_, oldErr := legacyWalletPolicyProjection(over, s.NetworkID, owner)
				_, gotErr := DecodeWalletPolicyProjection(over, s.NetworkID, owner)
				if oldErr == nil || fmt.Sprint(oldErr) != fmt.Sprint(gotErr) {
					t.Fatalf("1025 records: legacy=%v bounded=%v", oldErr, gotErr)
				}
			}
		})
	}
	t.Run("valid terminal revocation", func(t *testing.T) {
		state := s.Clone()
		state.Version = PolicyRevocationVersion
		state.Revocations = []RevocationRecord{{Owner: owner, AuthorizingRevision: 1, ThroughRevision: 1, RegisteredAt: 3, RevokedFrom: 4, LedgerNonce: state.Records[0].LedgerNonce + 1}}
		input, err := EncodeWalletPolicyProjection(state, owner)
		if err != nil {
			t.Fatal(err)
		}
		old, oldErr := legacyWalletPolicyProjection(input, s.NetworkID, owner)
		got, gotErr := DecodeWalletPolicyProjection(input, s.NetworkID, owner)
		if oldErr != nil || gotErr != nil || !reflect.DeepEqual(old, got) {
			t.Fatalf("legacy=%v bounded=%v", oldErr, gotErr)
		}
		for name, suffix := range map[string]string{"reuse": `,"revocations":[{}]}`, "empty then object": `,"revocations":[],"revocations":[{}]}`, "null then object": `,"revocations":null,"revocations":[{}]}`} {
			t.Run(name, func(t *testing.T) {
				duplicate := append(bytes.Clone(input[:len(input)-1]), []byte(suffix)...)
				_, oldErr := legacyWalletPolicyProjection(duplicate, s.NetworkID, owner)
				_, gotErr := DecodeWalletPolicyProjection(duplicate, s.NetworkID, owner)
				if fmt.Sprint(oldErr) != fmt.Sprint(gotErr) {
					t.Fatalf("legacy=%v bounded=%v", oldErr, gotErr)
				}
			})
		}
	})
}

// TestWalletPolicyProjectionManyTinyRecords exercises the public policy DATA
// parser without a signer, callback, real account, or source identity.
func TestWalletPolicyProjectionManyTinyRecords(t *testing.T) {
	s, owner := walletPolicyProjectionFixture()
	raw := []byte(`{"version":"YNX-ACCOUNT-POLICY/v1","networkId":"` + strings.Repeat("ab", 32) + `","enableAt":"1","records":[` + strings.Repeat("{},", 32767) + `{ }]}`)
	if len(raw) >= MaxWalletPolicyProjectionBytes {
		t.Fatal("fixture exceeds ABI bound")
	}
	for name, decode := range map[string]func([]byte, []byte, string) (State, error){"legacy": legacyWalletPolicyProjection, "bounded": DecodeWalletPolicyProjection} {
		runtime.GC()
		var before, after runtime.MemStats
		runtime.ReadMemStats(&before)
		_, err := decode(raw, s.NetworkID, owner)
		runtime.ReadMemStats(&after)
		if err == nil {
			t.Fatal("accepted oversized record array")
		}
		t.Logf("decoder=%s policy_bytes=%d allocated_bytes=%d", name, len(raw), after.TotalAlloc-before.TotalAlloc)
	}
}

func BenchmarkWalletPolicyProjectionValid64(b *testing.B) {
	s, owner := walletPolicyProjectionFixture()
	original := s.Records[0]
	s.Records = make([]Record, 64)
	for i := range s.Records {
		r := original
		r.Revision, r.RegisteredAt, r.ActiveFrom, r.LedgerNonce = uint64(i+1), uint64(2*i+1), uint64(2*i+2), uint64(i+1)
		s.Records[i] = r
	}
	raw, err := EncodeWalletPolicyProjection(s, owner)
	if err != nil {
		b.Fatal(err)
	}
	for name, decode := range map[string]func([]byte, []byte, string) (State, error){"legacy": legacyWalletPolicyProjection, "bounded": DecodeWalletPolicyProjection} {
		b.Run(name, func(b *testing.B) {
			b.ReportAllocs()
			b.SetBytes(int64(len(raw)))
			for i := 0; i < b.N; i++ {
				if _, err := decode(raw, s.NetworkID, owner); err != nil {
					b.Fatal(err)
				}
			}
		})
	}
}
