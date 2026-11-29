package bftgateway

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/internal/chain"
	"github.com/JiahaoAlbus/YNX-Chain/internal/consensus"
	"github.com/JiahaoAlbus/YNX-Chain/internal/ynxauth"
	"github.com/JiahaoAlbus/YNX-Chain/internal/ynxbatch"
	abci "github.com/cometbft/cometbft/abci/types"
	"github.com/decred/dcrd/dcrec/secp256k1/v4"
	"github.com/decred/dcrd/dcrec/secp256k1/v4/ecdsa"
)

func TestGatewayAccountActivityOriginalHistoryContinuation(t *testing.T) {
	m := newTransactionHistoryPageFixture(t)
	account := "0x" + strings.Repeat("2", 40)
	read := func(path string) (*httptest.ResponseRecorder, accountActivityPage) {
		t.Helper()
		w := httptest.NewRecorder()
		m.gateway.Handler().ServeHTTP(w, httptest.NewRequest(http.MethodGet, path, nil))
		var result accountActivityPage
		if w.Code == http.StatusOK && json.Unmarshal(w.Body.Bytes(), &result) != nil {
			t.Fatal("invalid activity JSON", w.Body.String())
		}
		return w, result
	}
	path := "/accounts/" + account + "/activity"
	seen := map[string]bool{}
	var first accountActivityPage
	for page := 0; path != ""; page++ {
		if page > len(m.rows)+len(m.source)+1 {
			t.Fatal("continuation failed to advance")
		}
		w, v := read(path)
		if w.Code != 200 || v.Account != account || v.Completeness != "unknown" || v.Observation != "configured-rpc-only" || v.Migration == nil || v.UpperHeight != m.f.stateHeight || v.UpperHash != m.block.Result.BlockID.Hash {
			t.Fatalf("invalid activity page %d: %d %s", page, w.Code, w.Body.String())
		}
		if page == 0 {
			first = v
		}
		for _, tx := range v.Transactions {
			if tx.From != account && tx.To != account || seen[tx.Hash] {
				t.Fatal("wrong account or duplicate", tx.Hash)
			}
			seen[tx.Hash] = true
		}
		path = v.NextPageURL
	}
	if len(seen) != 5 {
		t.Fatalf("three committed and two original transfers missing: %d", len(seen))
	}
	if first.NextPageURL == "" {
		t.Fatal("first page lost continuation")
	}
	for name, mutate := range map[string]func(url.Values){
		"source":                func(q url.Values) { q.Set("source", strings.Repeat("e", 64)) },
		"head":                  func(q url.Values) { q.Set("head", strings.Repeat("e", 64)) },
		"other-account":         func(q url.Values) { q.Set("account", "0x"+strings.Repeat("3", 40)) },
		"member-without-outer":  func(q url.Values) { q.Set("member", "1") },
		"upper-below-migration": func(q url.Values) { q.Set("upper", "1") },
		"duplicate-page":        func(q url.Values) { q.Add("page", "2") },
	} {
		t.Run(name, func(t *testing.T) {
			u, err := url.Parse(first.NextPageURL)
			if err != nil {
				t.Fatal(err)
			}
			q := u.Query()
			mutate(q)
			u.RawQuery = q.Encode()
			w, _ := read(u.String())
			if w.Code == http.StatusOK {
				t.Fatal("changed continuation accepted", w.Body.String())
			}
		})
	}
	u, err := url.Parse(first.NextPageURL)
	if err != nil {
		t.Fatal(err)
	}
	u.Path = "/accounts/0x" + strings.Repeat("3", 40) + "/activity"
	if changed, _ := read(u.String()); changed.Code == http.StatusOK {
		t.Fatal("cross-account continuation accepted")
	}
	emptyPath := "/accounts/0x" + strings.Repeat("3", 40) + "/activity"
	w, empty := read(emptyPath)
	if w.Code != 200 || len(empty.Transactions) != 0 || empty.NextPageURL == "" || empty.Completeness != "unknown" {
		t.Fatal("empty scan falsely completed", w.Code, w.Body.String())
	}
}

func TestGatewayAccountActivityUnknownOuterKeepsContinuation(t *testing.T) {
	m := newTransactionHistoryPageFixture(t)
	m.rows[0].Tx = []byte(`{"type":"future_transaction"}`)
	m.rows[0].Hash = strings.ToUpper(strings.TrimPrefix(consensus.SignedTransactionHash(m.rows[0].Tx), "0x"))
	w := httptest.NewRecorder()
	m.gateway.Handler().ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/accounts/0x"+strings.Repeat("2", 40)+"/activity", nil))
	var v accountActivityPage
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &v) != nil || v.Completeness != "unknown" || len(v.Transactions) != 0 || len(v.Unresolved) != 1 || v.Unresolved[0].Reason != "unsupported-or-rejected-outer" || v.Unresolved[0].OuterHash != consensus.SignedTransactionHash(m.rows[0].Tx) || v.NextPageURL == "" {
		t.Fatal("unknown outer was dropped or claimed complete", w.Code, w.Body.String())
	}
	m.rows[1].Tx = []byte(`{"type":"another_future_transaction"}`)
	m.rows[1].Hash = strings.ToUpper(strings.TrimPrefix(consensus.SignedTransactionHash(m.rows[1].Tx), "0x"))
	next := httptest.NewRecorder()
	m.gateway.Handler().ServeHTTP(next, httptest.NewRequest(http.MethodGet, v.NextPageURL, nil))
	var second accountActivityPage
	if next.Code != 200 || json.Unmarshal(next.Body.Bytes(), &second) != nil || len(second.Unresolved) != 1 || second.Unresolved[0].OuterHash == v.Unresolved[0].OuterHash || second.Unresolved[0].Index == v.Unresolved[0].Index {
		t.Fatal("different unknown originals were conflated", next.Code, next.Body.String())
	}
}

func TestGatewayAccountActivityRejectsReorderedRowsAndOversize(t *testing.T) {
	for _, mode := range []string{"swap-current-next", "swap-previous-current"} {
		t.Run(mode, func(t *testing.T) {
			m := newTransactionHistoryPageFixture(t)
			path := "/accounts/0x" + strings.Repeat("2", 40) + "/activity"
			first := httptest.NewRecorder()
			m.gateway.Handler().ServeHTTP(first, httptest.NewRequest(http.MethodGet, path, nil))
			var v accountActivityPage
			if first.Code != 200 || json.Unmarshal(first.Body.Bytes(), &v) != nil || v.NextPageURL == "" {
				t.Fatal("missing first page", first.Body.String())
			}
			if mode == "swap-current-next" {
				m.rows[1], m.rows[2] = m.rows[2], m.rows[1]
			} else {
				m.rows[0], m.rows[1] = m.rows[1], m.rows[0]
			}
			w := httptest.NewRecorder()
			m.gateway.Handler().ServeHTTP(w, httptest.NewRequest(http.MethodGet, v.NextPageURL, nil))
			if w.Code == 200 {
				t.Fatal("row reorder passed continuity check", w.Body.String())
			}
		})
	}
	m := newTransactionHistoryPageFixture(t)
	m.mode = "comet-oversize"
	w := httptest.NewRecorder()
	m.gateway.Handler().ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/accounts/0x"+strings.Repeat("2", 40)+"/activity", nil))
	var failure map[string]string
	if w.Code != 502 || json.Unmarshal(w.Body.Bytes(), &failure) != nil || failure["status"] != "unknown" || failure["blocked"] != "current-page" {
		t.Fatal("oversize original was not explicitly blocked", w.Code, w.Body.String())
	}
}

func TestGatewayAccountActivityRequiresSnapshot(t *testing.T) {
	g, err := New(Config{CometRPCURL: "http://127.0.0.1:1"})
	if err != nil {
		t.Fatal(err)
	}
	w := httptest.NewRecorder()
	g.Handler().ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/accounts/0x"+strings.Repeat("2", 40)+"/activity", nil))
	if w.Code != http.StatusServiceUnavailable {
		t.Fatal("missing snapshot accepted", w.Code, w.Body.String())
	}
}

func TestGatewayAccountActivityRejectsRedirectAndAbsentIndex(t *testing.T) {
	for _, mode := range []string{"comet-missing-index", "comet-missing-index-zero", "comet-duplicate-index", "comet-redirect", "block-redirect"} {
		t.Run(mode, func(t *testing.T) {
			m := newTransactionHistoryPageFixture(t)
			reached := 0
			target := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { reached++; w.WriteHeader(200) }))
			defer target.Close()
			m.mode = mode
			if mode == "comet-missing-index-zero" {
				m.rows = m.rows[2:]
			}
			m.redirectURL = target.URL
			w := httptest.NewRecorder()
			m.gateway.Handler().ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/accounts/0x"+strings.Repeat("2", 40)+"/activity", nil))
			if w.Code == 200 || reached != 0 {
				t.Fatal("activity accepted ambiguous original or followed redirect", w.Code, reached, w.Body.String())
			}
		})
	}
}

// The original synthetic Devnet and Application do the registration and
// Commit. Only Comet RPC is a fixture; no network service or real funds exist.
func TestGatewayAccountActivityMixedWholeContinuation(t *testing.T) {
	classic := secp256k1.PrivKeyFromBytes(append(make([]byte, 31), 41))
	owner, err := consensus.NativeAddress(classic.PubKey().SerializeCompressed())
	if err != nil {
		t.Fatal(err)
	}
	recipient := "0x" + strings.Repeat("2", 40)
	key, pub, err := ynxbatch.KeyGen()
	if err != nil {
		t.Fatal(err)
	}
	defer key.Destroy()
	var network []byte
	f := newPQIdentityFixture(t, func(d *chain.Devnet) {
		if _, e := d.Faucet(owner, 1000); e != nil {
			t.Fatal(e)
		}
		if _, e := d.Faucet(recipient, 100); e != nil {
			t.Fatal(e)
		}
		d.ProduceBlock()
		if e := d.EnableAccountPQ(2); e != nil {
			t.Fatal(e)
		}
		m, e := d.ExportConsensusMigrationState()
		if e != nil {
			t.Fatal(e)
		}
		network, e = hex.DecodeString(m.OriginalGenesisHash)
		if e != nil {
			t.Fatal(e)
		}
		intent := ynxauth.RegistrationIntent{ChainID: network, Owner: owner, PKA: pub.PKA, PKB: pub.PKB, NewRevision: 1, LedgerNonce: 1, ActivateAt: 3}
		message, e := intent.SigningBytes()
		if e != nil {
			t.Fatal(e)
		}
		proof := signGatewayWhole(t, key, network, owner, ynxauth.MigrationPurpose, [][]byte{message})
		digest := sha256.Sum256(message)
		wire, e := (ynxauth.Migration{Intent: intent, NewKeyProof: proof, ClassicPublicKey: classic.PubKey().SerializeCompressed(), ClassicSignature: ecdsa.Sign(classic, digest[:]).Serialize()}).Encode()
		if e != nil {
			t.Fatal(e)
		}
		if _, _, e = d.SubmitAccountMigration(wire); e != nil {
			t.Fatal(e)
		}
		d.ProduceBlock()
	})
	messages := make([][]byte, 32)
	for i := range messages {
		nonce := uint64(i + 2)
		amount := uint64(1)
		if i == 1 {
			amount = 99999
		}
		if i >= 2 {
			nonce--
		}
		messages[i], err = (ynxauth.Transfer{ChainID: network, NativeChainID: 6423, From: owner, To: recipient, Amount: amount, Fee: 1, Nonce: nonce}).SigningBytes()
		if err != nil {
			t.Fatal(err)
		}
	}
	wire := signGatewayWhole(t, key, network, owner, ynxauth.TransactionPurpose, messages)
	payload, err := consensus.EncodePQTransaction(consensus.PQWholeType, wire)
	if err != nil {
		t.Fatal(err)
	}
	h := f.stateHeight + 1
	at := time.Date(2026, 11, 29, 0, 0, 0, 0, time.UTC)
	result, err := f.app.FinalizeBlock(context.Background(), &abci.RequestFinalizeBlock{Height: h, Time: at, Txs: [][]byte{payload}, NextValidatorsHash: bytes.Clone(f.set.Hash())})
	if err != nil || len(result.TxResults) != 1 || result.TxResults[0].Code != 0 {
		t.Fatal("whole finalize", err, result)
	}
	if _, err = f.app.Commit(context.Background(), &abci.RequestCommit{}); err != nil {
		t.Fatal(err)
	}
	f.stateHeight = h
	info, err := f.app.Info(context.Background(), &abci.RequestInfo{})
	if err != nil {
		t.Fatal(err)
	}
	f.stateHash = hex.EncodeToString(info.LastBlockAppHash)
	outer := consensus.SignedTransactionHash(payload)
	row := cometTx{Hash: strings.ToUpper(strings.TrimPrefix(outer, "0x")), Height: fmt.Sprint(h), Index: 0, Tx: payload, TxResult: cometTxResult{Code: result.TxResults[0].Code, Data: result.TxResults[0].Data, Log: result.TxResults[0].Log, GasUsed: fmt.Sprint(result.TxResults[0].GasUsed)}}
	var txMode atomic.Int32
	base := f.serve(t)
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			t.Error("activity issued a write")
			w.WriteHeader(500)
			return
		}
		switch r.URL.Path {
		case "/abci_query":
			base.ServeHTTP(w, r)
		case "/tx_search":
			_ = json.NewEncoder(w).Encode(map[string]any{"result": map[string]any{"txs": []cometTx{row}, "total_count": "1"}})
		case "/tx":
			if r.URL.Query().Get("hash") != outer {
				t.Error("wrong original hash")
			}
			raw, _ := json.Marshal(cometTxLookup{Result: row})
			switch txMode.Load() {
			case 1:
				raw = bytes.Replace(raw, []byte(`"index":0,`), nil, 1)
			case 2:
				raw = bytes.Replace(raw, []byte(`"index":0`), []byte(`"index":0,"index":0`), 1)
			}
			_, _ = w.Write(raw)
		case "/block":
			_ = json.NewEncoder(w).Encode(map[string]any{"result": map[string]any{"block_id": map[string]any{"hash": strings.Repeat("b", 64)}, "block": map[string]any{"header": map[string]any{"height": fmt.Sprint(h)}}}})
		default:
			t.Error("unexpected endpoint", r.URL.Path)
			w.WriteHeader(500)
		}
	}))
	defer up.Close()
	g, err := New(Config{CometRPCURL: up.URL, MigrationHeight: f.migration.Height, MigrationBlockHash: f.migration.LastBlockHash})
	if err != nil {
		t.Fatal(err)
	}
	read := func(path string) (*httptest.ResponseRecorder, accountActivityPage) {
		t.Helper()
		w := httptest.NewRecorder()
		g.Handler().ServeHTTP(w, httptest.NewRequest(http.MethodGet, path, nil))
		var v accountActivityPage
		if w.Code == 200 && json.Unmarshal(w.Body.Bytes(), &v) != nil {
			t.Fatal(w.Body.String())
		}
		return w, v
	}
	w, first := read("/accounts/" + recipient + "/activity")
	if w.Code != 200 || len(first.PQMembers) != 25 || first.PQMembers[1].Outcome != "rejected" || first.PQMembers[1].Hash != "" || first.PQMembers[0].Outcome != "admitted" || first.NextPageURL == "" {
		t.Fatal("first mixed batch page", w.Code, w.Body.String())
	}
	w, second := read(first.NextPageURL)
	if w.Code != 200 || len(second.PQMembers) != 7 || second.PQMembers[0].MemberIndex != 25 || second.PQMembers[0].OuterHash != outer {
		t.Fatal("batch continuation", w.Code, w.Body.String())
	}
	u, err := url.Parse(first.NextPageURL)
	if err != nil {
		t.Fatal(err)
	}
	q := u.Query()
	q.Set("outer", "0x"+strings.Repeat("e", 64))
	u.RawQuery = q.Encode()
	if w, _ = read(u.String()); w.Code == 200 {
		t.Fatal("changed outer accepted")
	}
	for _, tc := range []struct {
		name string
		mode int32
	}{{"missing_original_index", 1}, {"duplicate_original_index", 2}} {
		t.Run(tc.name, func(t *testing.T) {
			txMode.Store(tc.mode)
			w, _ := read(first.NextPageURL)
			if w.Code == 200 {
				t.Fatal("ambiguous original index accepted", w.Body.String())
			}
			txMode.Store(0)
		})
	}
}
