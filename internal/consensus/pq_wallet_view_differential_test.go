package consensus

import (
	"bytes"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"reflect"
	"strings"
	"testing"

	"github.com/JiahaoAlbus/YNX-Chain/internal/ynxauth"
)

// The previous implementation is retained as an oracle for accepted values,
// canonical wire checks, and the observable ordering of malformed input errors.
func originalPQWalletAccountView(data []byte) (PQWalletAccountView, error) {
	var value PQWalletAccountView
	if len(data) == 0 || len(data) > MaxPQWalletQueryBytes {
		return value, errors.New("invalid bounded PQ Wallet account JSON")
	}
	out := pqWalletAccountJSON{pqWalletAccountAlias: (*pqWalletAccountAlias)(&value)}
	d := json.NewDecoder(bytes.NewReader(data))
	d.DisallowUnknownFields()
	if err := d.Decode(&out); err != nil {
		return PQWalletAccountView{}, err
	}
	if d.Decode(&struct{}{}) != io.EOF {
		return PQWalletAccountView{}, errors.New("trailing PQ Wallet account JSON")
	}
	if p := out.Policy; p != nil {
		if !walletHex(p.NetworkID, 32, false) || len(p.Records) > MaxPQWalletPolicyRecords || len(p.Revocations) > 1 {
			return PQWalletAccountView{}, errors.New("invalid PQ Wallet policy JSON shape")
		}
		network, _ := hex.DecodeString(p.NetworkID)
		value.Policy = &ynxauth.State{Version: p.Version, NetworkID: network, EnableAt: p.EnableAt, Records: []ynxauth.Record{}}
		for _, r := range p.Records {
			if !walletHex(r.PKA, 2592, false) || !walletHex(r.PKB, 64, false) {
				return PQWalletAccountView{}, errors.New("invalid full PQ Wallet public keys")
			}
			a, _ := hex.DecodeString(r.PKA)
			b, _ := hex.DecodeString(r.PKB)
			value.Policy.Records = append(value.Policy.Records, ynxauth.Record{AlgorithmVersion: r.AlgorithmVersion, Owner: r.Owner, PKA: a, PKB: b, Revision: r.Revision, RegisteredAt: r.RegisteredAt, ActiveFrom: r.ActiveFrom, LedgerNonce: r.LedgerNonce})
		}
		for _, r := range p.Revocations {
			value.Policy.Revocations = append(value.Policy.Revocations, ynxauth.RevocationRecord{Owner: r.Owner, AuthorizingRevision: r.AuthorizingRevision, ThroughRevision: r.ThroughRevision, RegisteredAt: r.RegisteredAt, RevokedFrom: r.RevokedFrom, LedgerNonce: r.LedgerNonce})
		}
	}
	canonical, err := json.Marshal(value)
	if err != nil || !bytes.Equal(canonical, data) {
		return PQWalletAccountView{}, errors.New("noncanonical PQ Wallet account JSON")
	}
	return value, nil
}

func TestPQWalletAccountViewBoundedDifferential(t *testing.T) {
	base := PQWalletAccountView{Policy: &ynxauth.State{Version: ynxauth.PolicyVersion, NetworkID: make([]byte, 32), EnableAt: 1, Records: []ynxauth.Record{{AlgorithmVersion: "public-synthetic", Owner: "owner", PKA: make([]byte, 2592), PKB: make([]byte, 64), Revision: 1, RegisteredAt: 1, ActiveFrom: 2, LedgerNonce: 1}}}}
	canonical, err := json.Marshal(base)
	if err != nil {
		t.Fatal(err)
	}
	policy, _ := json.Marshal(pqWalletPolicyJSON{Version: ynxauth.PolicyVersion, NetworkID: strings.Repeat("00", 32), EnableAt: 1, Records: []pqWalletRecordJSON{{PKA: strings.Repeat("00", 2592), PKB: strings.Repeat("00", 64)}}})
	fullRecord := `{"pkA":"` + strings.Repeat("00", 2592) + `","pkB":"` + strings.Repeat("00", 64) + `"}`
	inputs := map[string][]byte{
		"canonical":                  canonical,
		"empty":                      []byte(`{}`),
		"trailing":                   append(bytes.Clone(canonical), []byte(`{}`)...),
		"null_records":               []byte(`{"policy":{"records":null}}`),
		"records_object":             []byte(`{"policy":{"records":{}}}`),
		"record_number":              []byte(`{"policy":{"records":[1]}}`),
		"nested_unknown":             []byte(`{"policy":{"records":[{"other":1}]}}`),
		"revocations_object":         []byte(`{"policy":{"revocations":{}}}`),
		"duplicate_policy":           []byte(`{"policy":` + string(policy) + `,"policy":{"records":[{}]}}`),
		"large_tiny":                 []byte(`{"policy":{"records":[` + strings.Repeat(`{},`, 32767) + `{ }]}}`),
		"large_then_bad_record":      []byte(`{"policy":{"records":[` + strings.Repeat(`{},`, 1024) + `{"revision":1}]}}`),
		"large_then_unknown_record":  []byte(`{"policy":{"records":[` + strings.Repeat(`{},`, 1024) + `{"unknown":1}]}}`),
		"large_then_short_duplicate": []byte(`{"policy":{"networkId":"` + strings.Repeat("00", 32) + `","records":[` + strings.Repeat(`{},`, 1024) + `{}],"records":[{}]}}`),
		"large_then_empty_duplicate": []byte(`{"policy":{"networkId":"` + strings.Repeat("00", 32) + `","records":[` + strings.Repeat(`{},`, 1024) + `{}],"records":[]}}`),
		"large_records_object":       []byte(`{"policy":{"records":{` + strings.Repeat(`"x":0,`, 1024) + `"x":0}}}`),
		"large_reused_record":        []byte(`{"policy":{"networkId":"` + strings.Repeat("00", 32) + `","records":[` + fullRecord + `,` + strings.Repeat(`{},`, 1023) + `{}],"records":[{}]}}`),
		"large_empty_then_record":    []byte(`{"policy":{"networkId":"` + strings.Repeat("00", 32) + `","records":[` + fullRecord + `,` + strings.Repeat(`{},`, 1023) + `{}],"records":[],"records":[{}]}}`),
		"large_null_then_record":     []byte(`{"policy":{"networkId":"` + strings.Repeat("00", 32) + `","records":[` + fullRecord + `,` + strings.Repeat(`{},`, 1023) + `{}],"records":null,"records":[{}]}}`),
		"outer_error_before_array":   []byte(`{"source":1,"policy":{"records":[{"owner":1},` + strings.Repeat(`{},`, 1023) + `{}]}}`),
		"policy_error_before_array":  []byte(`{"policy":{"version":1,"records":[{"owner":1},` + strings.Repeat(`{},`, 1023) + `{}]}}`),
		"array_error_before_outer":   []byte(`{"policy":{"records":[{"owner":1},` + strings.Repeat(`{},`, 1023) + `{}]},"source":1}`),
		"unknown_before_array":       []byte(`{"unexpected":1,"policy":{"records":[{"owner":1},` + strings.Repeat(`{},`, 1023) + `{}]}}`),
		"array_before_unknown":       []byte(`{"policy":{"records":[{"owner":1},` + strings.Repeat(`{},`, 1023) + `{}]},"unexpected":1}`),
		"escaped_policy_field":       []byte(`{"pol\u0069cy":{"records":[{"owner":1},` + strings.Repeat(`{},`, 1023) + `{}]}}`),
		"escaped_records_field":      []byte(`{"policy":{"re\u0063ords":[{"owner":1},` + strings.Repeat(`{},`, 1023) + `{}]}}`),
		"escaped_revocations_field":  []byte(`{"policy":{"re\u0076ocations":[{"owner":1},` + strings.Repeat(`{},`, 1023) + `{}]}}`),
		"multibyte_before_error":     []byte(`{"source":"中🙂","policy":{"records":[{"owner":1},` + strings.Repeat(`{},`, 1023) + `{}]}}`),
		"unrelated_string_array":     []byte(`{"source":"[{\"owner\":1}]","policy":{"records":[{"owner":1},` + strings.Repeat(`{},`, 1023) + `{}]}}`),
		"truncated_large":            []byte(`{"policy":{"records":[` + strings.Repeat(`{},`, 1024)),
	}
	for name, raw := range inputs {
		t.Run(name, func(t *testing.T) {
			want, wantErr := originalPQWalletAccountView(raw)
			var got PQWalletAccountView
			gotErr := got.UnmarshalJSON(raw)
			if !sameWalletViewError(wantErr, gotErr) || !reflect.DeepEqual(want, got) {
				t.Fatalf("original error=%T %q, candidate error=%T %q, values equal=%v", wantErr, errorText(wantErr), gotErr, errorText(gotErr), reflect.DeepEqual(want, got))
			}
		})
	}
	t.Run("byte_mutations", func(t *testing.T) {
		for i := 0; i < 512 && i < len(canonical); i++ {
			raw := bytes.Clone(canonical)
			raw[i] ^= 1
			want, wantErr := originalPQWalletAccountView(raw)
			var got PQWalletAccountView
			gotErr := got.UnmarshalJSON(raw)
			if !sameWalletViewError(wantErr, gotErr) || !reflect.DeepEqual(want, got) {
				t.Fatalf("byte %d: original=%T %q, candidate=%T %q", i, wantErr, errorText(wantErr), gotErr, errorText(gotErr))
			}
		}
	})
	t.Run("bounded_path_error_types", func(t *testing.T) {
		fields := []string{
			`"algorithmVersion":1`, `"owner":1`, `"pkA":false`, `"pkB":[]`,
			`"revision":1`, `"registeredAt":true`, `"activeFrom":"bad"`, `"ledgerNonce":{}`,
			`"extra":"value"`, `"owner":"first","owner":1`,
		}
		for _, field := range fields {
			for _, before := range []bool{true, false} {
				bad := `{"` + strings.TrimPrefix(field, `"`) + `}`
				items := strings.Repeat(`{},`, 1024) + bad
				if before {
					items = bad + `,` + strings.Repeat(`{},`, 1024) + `{}`
				}
				raw := []byte(`{"policy":{"records":[` + items + `]}}`)
				want, wantErr := originalPQWalletAccountView(raw)
				var got PQWalletAccountView
				gotErr := got.UnmarshalJSON(raw)
				if !sameWalletViewError(wantErr, gotErr) || !reflect.DeepEqual(want, got) {
					t.Fatalf("field=%s before=%v: original=%#v, candidate=%#v", field, before, wantErr, gotErr)
				}
			}
		}
		for _, field := range []string{`"owner":1`, `"authorizingRevision":1`, `"throughRevision":false`, `"registeredAt":{}`, `"revokedFrom":"bad"`, `"ledgerNonce":[]`, `"extra":1`} {
			raw := []byte(`{"policy":{"revocations":[` + strings.Repeat(`{},`, 1024) + `{` + field + `}]}}`)
			want, wantErr := originalPQWalletAccountView(raw)
			var got PQWalletAccountView
			gotErr := got.UnmarshalJSON(raw)
			if !sameWalletViewError(wantErr, gotErr) || !reflect.DeepEqual(want, got) {
				t.Fatalf("revocation=%s: original=%#v, candidate=%#v", field, wantErr, gotErr)
			}
		}
	})
	t.Run("record_boundaries", func(t *testing.T) {
		for _, count := range []int{0, 1, 32, 1024, 1025} {
			view := base
			policy := *base.Policy
			policy.Records = make([]ynxauth.Record, count)
			for i := range policy.Records {
				policy.Records[i] = base.Policy.Records[0]
				policy.Records[i].Revision = uint64(i + 1)
			}
			view.Policy = &policy
			raw, err := json.Marshal(view)
			if err != nil || len(raw) > MaxPQWalletQueryBytes {
				t.Fatalf("count %d: fixture: %v, size %d", count, err, len(raw))
			}
			want, wantErr := originalPQWalletAccountView(raw)
			var got PQWalletAccountView
			gotErr := got.UnmarshalJSON(raw)
			if !sameWalletViewError(wantErr, gotErr) || !reflect.DeepEqual(want, got) {
				t.Fatalf("count %d: original=%T %q, candidate=%T %q", count, wantErr, errorText(wantErr), gotErr, errorText(gotErr))
			}
		}
	})
	t.Run("error_preserves_receiver", func(t *testing.T) {
		for _, raw := range [][]byte{
			[]byte(`{"policy":{"records":[` + strings.Repeat(`{},`, 1024) + `{}]}}`),
			[]byte(`{"source":1,"policy":{"records":[{"owner":1},` + strings.Repeat(`{},`, 1023) + `{}]}}`),
		} {
			got := base
			before, err := json.Marshal(got)
			if err != nil {
				t.Fatal(err)
			}
			if err = got.UnmarshalJSON(raw); err == nil {
				t.Fatal("invalid projection accepted")
			}
			after, err := json.Marshal(got)
			if err != nil || !bytes.Equal(before, after) {
				t.Fatal("failed decode changed original receiver", err)
			}
		}
	})
}

func sameWalletViewError(a, b error) bool {
	if errorText(a) != errorText(b) || reflect.TypeOf(a) != reflect.TypeOf(b) {
		return false
	}
	if _, ok := a.(*json.UnmarshalTypeError); ok {
		return reflect.DeepEqual(a, b)
	}
	if _, ok := a.(*json.SyntaxError); ok {
		return reflect.DeepEqual(a, b)
	}
	return true
}

func errorText(err error) string {
	if err == nil {
		return ""
	}
	return err.Error()
}

func BenchmarkPQWalletAccountViewDecode(b *testing.B) {
	for _, size := range []struct {
		name  string
		count int
	}{{"one", 1}, {"sixty_four", 64}} {
		view := PQWalletAccountView{Policy: &ynxauth.State{Version: ynxauth.PolicyVersion, NetworkID: make([]byte, 32), EnableAt: 1, Records: make([]ynxauth.Record, size.count)}}
		for i := range view.Policy.Records {
			view.Policy.Records[i] = ynxauth.Record{AlgorithmVersion: "public-synthetic", Owner: "owner", PKA: make([]byte, 2592), PKB: make([]byte, 64), Revision: uint64(i + 1), RegisteredAt: 1, ActiveFrom: 2, LedgerNonce: 1}
		}
		raw, err := json.Marshal(view)
		if err != nil {
			b.Fatal(err)
		}
		b.Run(size.name+"/original", func(b *testing.B) {
			b.ReportAllocs()
			for i := 0; i < b.N; i++ {
				if _, err := originalPQWalletAccountView(raw); err != nil {
					b.Fatal(err)
				}
			}
		})
		b.Run(size.name+"/bounded", func(b *testing.B) {
			b.ReportAllocs()
			for i := 0; i < b.N; i++ {
				var decoded PQWalletAccountView
				if err := decoded.UnmarshalJSON(raw); err != nil {
					b.Fatal(err)
				}
			}
		})
	}
}
