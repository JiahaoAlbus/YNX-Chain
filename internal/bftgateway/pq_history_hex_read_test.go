package bftgateway

import (
	"bytes"
	"encoding/hex"
	"encoding/json"
	"errors"
	"math/rand"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/JiahaoAlbus/YNX-Chain/internal/chain"
	"github.com/JiahaoAlbus/YNX-Chain/internal/consensus"
	"github.com/JiahaoAlbus/YNX-Chain/internal/ynxauth"
	cmtjson "github.com/cometbft/cometbft/libs/json"
	coretypes "github.com/cometbft/cometbft/rpc/core/types"
)

// Test-only models of the exact old predicate and proposed byte predicate.
// They return the same public error as pqMemberHistoryWire.
func originalMemoHexPredicate(memo, prefix string) ([]byte, error) {
	if !strings.HasPrefix(memo, prefix) || len(memo) > len(prefix)+2*ynxauth.MaxMigrationBytes {
		return nil, errors.New("history has no bounded original PQ wire")
	}
	wire, err := hex.DecodeString(strings.TrimPrefix(memo, prefix))
	if err != nil || prefix+hex.EncodeToString(wire) != memo {
		return nil, errors.New("history original wire is noncanonical")
	}
	return wire, nil
}
func proposedMemoHexPredicate(memo, prefix string) ([]byte, error) {
	if !strings.HasPrefix(memo, prefix) || len(memo) > len(prefix)+2*ynxauth.MaxMigrationBytes {
		return nil, errors.New("history has no bounded original PQ wire")
	}
	encoded := strings.TrimPrefix(memo, prefix)
	wire, err := hex.DecodeString(encoded)
	if err != nil {
		return nil, errors.New("history original wire is noncanonical")
	}
	for i := 0; i < len(encoded); i++ {
		if encoded[i] >= 'A' && encoded[i] <= 'F' {
			return nil, errors.New("history original wire is noncanonical")
		}
	}
	return wire, nil
}

func TestPQHistoryHexPredicateDifferential(t *testing.T) {
	const prefix = "ynx-pq-transfer-v1:"
	compare := func(memo string) {
		t.Helper()
		old, oldErr := originalMemoHexPredicate(memo, prefix)
		candidate, newErr := proposedMemoHexPredicate(memo, prefix)
		errText := func(e error) string {
			if e == nil {
				return ""
			}
			return e.Error()
		}
		if !bytes.Equal(old, candidate) || errText(oldErr) != errText(newErr) {
			t.Fatalf("memo bytes=%x old=%x/%v new=%x/%v", []byte(memo), old, oldErr, candidate, newErr)
		}
	}
	compare("")
	compare(prefix)
	compare("wrong:" + strings.Repeat("0", 2*ynxauth.MaxMigrationBytes+2))
	compare(prefix + strings.Repeat("0", 2*ynxauth.MaxMigrationBytes+2))
	for a := 0; a < 256; a++ {
		compare(prefix + string([]byte{byte(a)}))
		for b := 0; b < 256; b++ {
			compare(prefix + string([]byte{byte(a), byte(b)}))
		}
	}
	random := rand.New(rand.NewSource(8941))
	for i := 0; i < 1000; i++ {
		raw := make([]byte, random.Intn(257))
		_, _ = random.Read(raw)
		compare(prefix + string(raw))
		compare(prefix + hex.EncodeToString(raw))
	}
}

func TestPQHistoryWireOriginalReadSyntax(t *testing.T) {
	f := newGatewayMemberFixture(t)
	const prefix = "ynx-pq-transfer-v1:"
	memo := prefix + hex.EncodeToString(f.wire)
	history := consensus.PQWalletHistoryView{Transaction: chain.Transaction{Type: "transfer", Memo: memo}}
	kind, wire, payload, err := pqMemberHistoryWire(history)
	if err != nil || kind != consensus.PQTransferType || !bytes.Equal(wire, f.wire) || !bytes.Equal(payload, f.payload) {
		t.Fatalf("original kind=%q wire=%d payload=%d err=%v", kind, len(wire), len(payload), err)
	}
	uppercase := []byte(memo)
	changed := false
	for i := len(prefix); i < len(uppercase); i++ {
		if uppercase[i] >= 'a' && uppercase[i] <= 'f' {
			uppercase[i] -= 'a' - 'A'
			changed = true
			break
		}
	}
	if !changed {
		t.Fatal("fixture did not contain a lowercase hex letter")
	}
	for _, tc := range []struct{ name, memo, want string }{
		{"wrong-prefix", "wrong:" + memo, "history has no bounded original PQ wire"},
		{"uppercase", string(uppercase), "history original wire is noncanonical"},
		{"odd", memo + "0", "history original wire is noncanonical"},
		{"invalid", memo + "zz", "history original wire is noncanonical"},
		{"empty", prefix, "Member exceeds bounded N1 transfer ingress profile"},
		{"oversize", prefix + strings.Repeat("0", 2*ynxauth.MaxMigrationBytes+2), "history has no bounded original PQ wire"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			h := history
			h.Transaction.Memo = tc.memo
			k, w, p, err := pqMemberHistoryWire(h)
			if tc.name == "empty" {
				if err == nil || err.Error() != tc.want || k != consensus.PQTransferType || w == nil || len(w) != 0 || p != nil {
					t.Fatalf("empty kind=%q wire=%#v payload=%#v err=%v", k, w, p, err)
				}
				return
			}
			if err == nil || err.Error() != tc.want || k != "" || w != nil || p != nil {
				t.Fatalf("kind=%q wire=%x payload=%x err=%v", k, w, p, err)
			}
		})
	}
	bad := history
	bad.Transaction.Type = "unsupported"
	bad.Transaction.Memo = "wrong"
	if _, _, _, err := pqMemberHistoryWire(bad); err == nil || err.Error() != "history is not a supported standalone PQ original" {
		t.Fatalf("type error ordering=%v", err)
	}
}

var benchmarkHistoryWire []byte

func BenchmarkPQHistoryCanonicalHexPredicates(b *testing.B) {
	const prefix = "ynx-pq-migration-v1:"
	raw := bytes.Repeat([]byte{0xab, 0x30}, ynxauth.MaxMigrationBytes/2)
	memo := prefix + hex.EncodeToString(raw)
	for _, tc := range []struct {
		name string
		fn   func(string, string) ([]byte, error)
	}{{"original", originalMemoHexPredicate}, {"proposed", proposedMemoHexPredicate}} {
		b.Run(tc.name, func(b *testing.B) {
			b.ReportAllocs()
			b.ResetTimer()
			for i := 0; i < b.N; i++ {
				wire, err := tc.fn(memo, prefix)
				if err != nil {
					b.Fatal(err)
				}
				benchmarkHistoryWire = wire
			}
		})
	}
}

// Uses the original collector and a local synthetic RPC source. The only
// changed input is a history memo's encoding; no verification callback is
// modified and no broadcast is performed by the handler.
func TestPQHistoryWireFinalityReadOnly(t *testing.T) {
	fixture := newPQFinalityFixture(t, consensus.PQTransferType)
	var upper atomic.Bool
	fixture.mutate = func(path string, raw []byte) []byte {
		if path != "/abci_query" || !upper.Load() {
			return raw
		}
		var query coretypes.ResultABCIQuery
		if err := cmtjson.Unmarshal(raw, &query); err != nil {
			t.Errorf("decode synthetic query: %v", err)
			return raw
		}
		var history consensus.PQWalletHistoryView
		if err := json.Unmarshal(query.Response.Value, &history); err != nil {
			t.Errorf("decode synthetic history: %v", err)
			return raw
		}
		memo := []byte(history.Transaction.Memo)
		prefix := "ynx-pq-transfer-v1:"
		if !strings.HasPrefix(string(memo), prefix) {
			t.Error("synthetic memo prefix")
			return raw
		}
		changed := false
		for i := len(prefix); i < len(memo); i++ {
			if memo[i] >= 'a' && memo[i] <= 'f' {
				memo[i] -= 'a' - 'A'
				changed = true
				break
			}
		}
		if !changed {
			t.Error("synthetic memo has no lowercase hex letter")
			return raw
		}
		history.Transaction.Memo = string(memo)
		encoded, err := json.Marshal(history)
		if err != nil {
			t.Errorf("encode synthetic history: %v", err)
			return raw
		}
		query.Response.Value = encoded
		encoded, err = cmtjson.Marshal(&query)
		if err != nil {
			t.Errorf("encode synthetic query: %v", err)
			return raw
		}
		return encoded
	}
	gateway := finalityGateway(t, fixture)
	hash := consensus.SignedTransactionHash(fixture.f.wire)
	status, view := finalityGET(t, gateway, hash)
	if status != 200 || view.Status != "collected" || view.Proof == nil || view.IndependentFinality || view.ProofVerification != "not-performed" || view.NativeTransactionHash != hash {
		t.Fatalf("original status=%d view=%+v", status, view)
	}
	upper.Store(true)
	status, view = finalityGET(t, gateway, hash)
	if status != 502 || view.Status != "unavailable" || view.Proof != nil || view.IndependentFinality || view.Error != "original PQ history differs from requested native wire hash" {
		t.Fatalf("uppercase status=%d view=%+v", status, view)
	}
}

// Exact old original-record method retained in tests to compare returned kind,
// byte/nil shape and the first error across all shared prefix branches.
func oldPQMemberHistoryWire(history consensus.PQWalletHistoryView) (kind string, wire, payload []byte, err error) {
	kind, prefix := consensus.PQTransferType, "ynx-pq-transfer-v1:"
	switch history.Transaction.Type {
	case "transfer":
	case consensus.PQMigrationType:
		kind, prefix = consensus.PQMigrationType, "ynx-pq-migration-v1:"
	case consensus.PQRevocationType:
		kind, prefix = consensus.PQRevocationType, "ynx-pq-revocation-v1:"
	case consensus.PQInitialRegistrationType:
		kind, prefix = consensus.PQInitialRegistrationType, "ynx-pq-account-initial-v1:"
	default:
		return "", nil, nil, errors.New("history is not a supported standalone PQ original")
	}
	memo := history.Transaction.Memo
	if !strings.HasPrefix(memo, prefix) || len(memo) > len(prefix)+2*ynxauth.MaxMigrationBytes {
		return "", nil, nil, errors.New("history has no bounded original PQ wire")
	}
	wire, err = hex.DecodeString(strings.TrimPrefix(memo, prefix))
	if err != nil || prefix+hex.EncodeToString(wire) != memo {
		return "", nil, nil, errors.New("history original wire is noncanonical")
	}
	_, payload, err = decodeIngressPQMember(kind, wire)
	return kind, wire, payload, err
}

func TestPQHistoryWireAllKindsOriginalDifferential(t *testing.T) {
	for _, tc := range []struct{ kind, prefix string }{
		{"transfer", "ynx-pq-transfer-v1:"},
		{consensus.PQMigrationType, "ynx-pq-migration-v1:"},
		{consensus.PQRevocationType, "ynx-pq-revocation-v1:"},
		{consensus.PQInitialRegistrationType, "ynx-pq-account-initial-v1:"},
		{"unsupported", "not-supported:"},
	} {
		t.Run(tc.kind, func(t *testing.T) {
			for _, suffix := range []string{"", "00", "ab12", "AB12", "0", "zz", "aa Z", "\xff\x00", strings.Repeat("0", 2*ynxauth.MaxMigrationBytes+2)} {
				history := consensus.PQWalletHistoryView{Transaction: chain.Transaction{Type: tc.kind, Memo: tc.prefix + suffix}}
				k, w, p, err := pqMemberHistoryWire(history)
				oldK, oldW, oldP, oldErr := oldPQMemberHistoryWire(history)
				text := func(e error) string {
					if e == nil {
						return ""
					}
					return e.Error()
				}
				if k != oldK || !reflect.DeepEqual(w, oldW) || !reflect.DeepEqual(p, oldP) || text(err) != text(oldErr) {
					t.Fatalf("suffix length=%d got=%q/%#v/%#v/%v old=%q/%#v/%#v/%v", len(suffix), k, w, p, err, oldK, oldW, oldP, oldErr)
				}
			}
		})
	}
}
