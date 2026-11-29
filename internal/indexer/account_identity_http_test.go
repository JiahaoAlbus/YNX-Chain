package indexer

import (
	"bytes"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/internal/accountaddress"
	"github.com/JiahaoAlbus/YNX-Chain/internal/buildinfo"
	"github.com/JiahaoAlbus/YNX-Chain/internal/chain"
)

type identityTestPage struct {
	Transactions []chain.Transaction `json:"transactions"`
	NextCursor   string              `json:"nextCursor"`
	Code         string              `json:"code"`
	Message      string              `json:"message"`
}

func snapshotHTTP(t *testing.T, s *Server, target string, status int) identityTestPage {
	t.Helper()
	w := httptest.NewRecorder()
	s.Handler().ServeHTTP(w, httptest.NewRequest(http.MethodGet, target, nil))
	if w.Code != status {
		t.Fatalf("%s: status=%d body=%s", target, w.Code, w.Body.String())
	}
	var page identityTestPage
	if err := json.Unmarshal(w.Body.Bytes(), &page); err != nil {
		t.Fatal(err)
	}
	return page
}

// These are synthetic ledger identifiers, not claims about a deployed chain.
// The real handler and Store must preserve exact historical account identity.
func TestAccountActivityHTTPExactIdentityAndCursorDomain(t *testing.T) {
	const native = "0x1111111111111111111111111111111111111111"
	alias, err := accountaddress.Encode(native)
	if err != nil {
		t.Fatal(err)
	}
	txs := []chain.Transaction{
		{Hash: "alice-from", From: "Alice"},
		{Hash: "alice-to", To: "Alice"},
		{Hash: "alice-sponsor", Sponsor: "Alice"},
		{Hash: "lower-from", From: "alice"},
		{Hash: "lower-to", To: "alice"},
		{Hash: "sigma", From: "σ"},
		{Hash: "sigma-to", To: "σ"},
		{Hash: "final-sigma", From: "ς"},
		{Hash: "final-sigma-sponsor", Sponsor: "ς"},
		{Hash: "native-from", From: native},
		{Hash: "native-to", To: native},
		{Hash: "historical-uppercase", From: strings.ToUpper(native)},
	}
	first := chain.Block{Height: 1, Hash: "block-1"}
	second := chain.Block{Height: 2, Hash: "block-2", ParentHash: first.Hash}
	db := Database{Version: 2, ChainID: 6423, NativeSymbol: "YNXT", LastIndexedHeight: 2, LastSourceHeight: 2, LastBlockHash: second.Hash, SourceEarliestHeight: 1, SourceEarliestHash: first.Hash, Blocks: map[string]chain.Block{}, Transactions: map[string]chain.Transaction{}}
	for i := range txs {
		tx := txs[i]
		tx.BlockNum, tx.BlockHash = 2, second.Hash
		tx.Timestamp = time.Unix(int64(i), 0).UTC()
		second.Transactions = append(second.Transactions, tx)
		db.Transactions[tx.Hash] = tx
	}
	db.Blocks["1"], db.Blocks["2"] = first, second
	store := NewStore("")
	if err := store.Save(db); err != nil {
		t.Fatal(err)
	}
	s, err := NewServerWithBuildAndCursorKey(&Indexer{store: store}, buildinfo.Info{}, bytes.Repeat([]byte("k"), minimumCursorKey))
	if err != nil {
		t.Fatal(err)
	}
	path := func(id string) string { return "/accounts/" + url.PathEscape(id) + "/activity?limit=1" }
	firstAlice := snapshotHTTP(t, s, path("Alice"), http.StatusOK)
	if len(firstAlice.Transactions) != 1 || firstAlice.Transactions[0].Hash != "alice-sponsor" || firstAlice.NextCursor == "" {
		t.Fatalf("Alice first: %+v", firstAlice)
	}
	cross := snapshotHTTP(t, s, path("alice")+"&cursor="+url.QueryEscape(firstAlice.NextCursor), http.StatusBadRequest)
	if cross.Code != "invalid_cursor" {
		t.Fatalf("cross-account cursor: %+v", cross)
	}
	secondAlice := snapshotHTTP(t, s, path("Alice")+"&cursor="+url.QueryEscape(firstAlice.NextCursor), http.StatusOK)
	if len(secondAlice.Transactions) != 1 || secondAlice.Transactions[0].Hash != "alice-to" || secondAlice.NextCursor == "" {
		t.Fatalf("Alice second: %+v", secondAlice)
	}
	thirdAlice := snapshotHTTP(t, s, path("Alice")+"&cursor="+url.QueryEscape(secondAlice.NextCursor), http.StatusOK)
	if len(thirdAlice.Transactions) != 1 || thirdAlice.Transactions[0].Hash != "alice-from" || thirdAlice.NextCursor != "" {
		t.Fatalf("Alice third: %+v", thirdAlice)
	}
	lower := snapshotHTTP(t, s, path("alice"), http.StatusOK)
	if len(lower.Transactions) != 1 || lower.Transactions[0].Hash != "lower-to" {
		t.Fatalf("alice: %+v", lower)
	}
	for _, c := range []struct{ id, other, first, second string }{{"σ", "ς", "sigma-to", "sigma"}, {"ς", "σ", "final-sigma-sponsor", "final-sigma"}} {
		got := snapshotHTTP(t, s, path(c.id), http.StatusOK)
		if len(got.Transactions) != 1 || got.Transactions[0].Hash != c.first || got.NextCursor == "" {
			t.Fatalf("%s: %+v", c.id, got)
		}
		bad := snapshotHTTP(t, s, path(c.other)+"&cursor="+url.QueryEscape(got.NextCursor), http.StatusBadRequest)
		if bad.Code != "invalid_cursor" {
			t.Fatalf("%s cross-cursor: %+v", c.id, bad)
		}
		next := snapshotHTTP(t, s, path(c.id)+"&cursor="+url.QueryEscape(got.NextCursor), http.StatusOK)
		if len(next.Transactions) != 1 || next.Transactions[0].Hash != c.second || next.NextCursor != "" {
			t.Fatalf("%s next: %+v", c.id, next)
		}
	}
	nativeFirst := snapshotHTTP(t, s, path(native), http.StatusOK)
	if len(nativeFirst.Transactions) != 1 || nativeFirst.Transactions[0].Hash != "native-to" || nativeFirst.NextCursor == "" {
		t.Fatalf("native: %+v", nativeFirst)
	}
	aliasSecond := snapshotHTTP(t, s, path(alias)+"&cursor="+url.QueryEscape(nativeFirst.NextCursor), http.StatusOK)
	if len(aliasSecond.Transactions) != 1 || aliasSecond.Transactions[0].Hash != "native-from" || aliasSecond.NextCursor != "" {
		t.Fatalf("alias continuation: %+v", aliasSecond)
	}
	uppercase := snapshotHTTP(t, s, path(strings.ToUpper(native)), http.StatusOK)
	if len(uppercase.Transactions) != 1 || uppercase.Transactions[0].Hash != "native-to" {
		t.Fatalf("normalized request: %+v", uppercase)
	}
	// Both older cursor formats use their old account domain and must never be
	// reinterpreted as a cursor in the exact-identity domain.
	oldFeed := fmt.Sprintf("account-transactions:%x", sha256.Sum256([]byte("alice")))
	oldV1, err := s.cursor.encode(oldFeed, "alice-to")
	if err != nil {
		t.Fatal(err)
	}
	oldV2Body := []byte(fmt.Sprintf(`{"v":2,"f":%q,"upper":2,"upperHash":"block-2","lower":1,"lowerHash":"block-1","afterHeight":2,"afterIndex":1,"afterHash":"alice-to"}`, oldFeed))
	mac := hmac.New(sha256.New, s.cursor.key)
	_, _ = mac.Write(oldV2Body)
	oldV2 := base64.RawURLEncoding.EncodeToString(oldV2Body) + "." + base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
	for _, cursor := range []string{oldV1, oldV2} {
		for _, id := range []string{"Alice", "alice"} {
			got := snapshotHTTP(t, s, path(id)+"&cursor="+url.QueryEscape(cursor), http.StatusBadRequest)
			if got.Code != "invalid_cursor" && got.Code != "legacy_cursor_expired" {
				t.Fatalf("legacy %s: %+v", id, got)
			}
			if !strings.Contains(strings.ToLower(got.Message), "restart") {
				t.Fatalf("legacy %s lacks restart instruction: %+v", id, got)
			}
		}
	}
	invalid := snapshotHTTP(t, s, path("0xNOTANADDRESS"), http.StatusBadRequest)
	if invalid.Code != "invalid_address" {
		t.Fatalf("invalid native input: %+v", invalid)
	}
}

func TestAccountTransactionsPageExactIdentityRejectsLegacyAndCrossAccountCursor(t *testing.T) {
	db := Database{Transactions: map[string]chain.Transaction{
		"shared": {Hash: "shared", From: "Alice", To: "alice"},
		"alice":  {Hash: "alice", From: "Alice"},
		"lower":  {Hash: "lower", From: "alice"},
	}}
	first, cursor, err := AccountTransactionsPage(db, "Alice", 1, "")
	if err != nil || len(first) != 1 || cursor == "" {
		t.Fatalf("first=%+v cursor=%q err=%v", first, cursor, err)
	}
	if _, _, err := AccountTransactionsPage(db, "alice", 1, cursor); err == nil {
		t.Fatal("cross-account cursor accepted")
	}
	if _, _, err := AccountTransactionsPage(db, "Alice", 1, "shared"); err == nil {
		t.Fatal("legacy raw cursor accepted")
	}
	second, next, err := AccountTransactionsPage(db, "Alice", 1, cursor)
	if err != nil || len(second) != 1 || next != "" || first[0].Hash == second[0].Hash {
		t.Fatalf("second=%+v next=%q err=%v", second, next, err)
	}
}
