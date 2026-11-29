package indexer

import (
	"bytes"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/internal/buildinfo"
	"github.com/JiahaoAlbus/YNX-Chain/internal/chain"
)

// This cursor was actually produced by the unmodified 0af encoder with the
// fixed key/feed/input below, including JSON escaping and Unicode bytes.
func TestCursorV1OldEscapedUnicodeBytes(t *testing.T) {
	const old = "eyJ2IjoxLCJmIjoidHJhbnNhY3Rpb25zIiwiYSI6Im9sZFwiXFxcbuS6pOaYkyJ9.COuDrY3rA3vCvGNgkLwiZ9PHUhRuJCeZ5m8SiRb9tmk"
	const after = "old\"\\\n交易"
	codec, err := newCursorCodec(bytes.Repeat([]byte("k"), 32))
	if err != nil {
		t.Fatal(err)
	}
	encoded, err := codec.encode("transactions", after)
	if err != nil || encoded != old {
		t.Fatalf("old bytes changed: encoded=%q err=%v", encoded, err)
	}
	decoded, err := codec.decode(old, "transactions")
	if err != nil || decoded != after {
		t.Fatalf("old cursor not accepted: decoded=%q err=%v", decoded, err)
	}
}

func TestCursorV1ExactEnvelopeBoundary(t *testing.T) {
	codec, err := newCursorCodec(bytes.Repeat([]byte("k"), 32))
	if err != nil {
		t.Fatal(err)
	}
	// Original 0af output was 2048 bytes for this input and 2050 after
	// appending x; 2049 is impossible because raw base64 cannot be 1 mod 4.
	at := strings.Repeat("\x01", 245)
	encoded, err := codec.encode("transactions", at)
	if err != nil || len(encoded) != maximumCursorLen {
		t.Fatalf("limit: length=%d err=%v", len(encoded), err)
	}
	got, err := codec.decode(encoded, "transactions")
	if err != nil || got != at {
		t.Fatalf("limit roundtrip err=%v", err)
	}
	above := at + "x"
	body, err := json.Marshal(cursorPayload{Version: cursorVersion, Feed: "transactions", After: above})
	if err != nil {
		t.Fatal(err)
	}
	originalLen := base64.RawURLEncoding.EncodedLen(len(body)) + 1 + base64.RawURLEncoding.EncodedLen(sha256.Size)
	if originalLen != 2050 {
		t.Fatalf("unexpected original envelope size %d", originalLen)
	}
	if invalid, err := codec.encode("transactions", above); err == nil || invalid != "" {
		t.Fatalf("oversize cursor returned length=%d err=%v", len(invalid), err)
	}
}

func TestCursorV1HTTPFinalLongHashNeedsNoCursor(t *testing.T) {
	for name, hash := range map[string]string{"long": strings.Repeat("x", 513), "escaped": strings.Repeat("\x01", 512)} {
		t.Run(name, func(t *testing.T) {
			tx := chain.Transaction{Hash: hash, From: "Alice", Timestamp: time.Unix(1, 0).UTC()}
			store := NewStore(t.TempDir() + "/index.json")
			if err := store.Save(Database{Version: 2, Blocks: map[string]chain.Block{}, Transactions: map[string]chain.Transaction{hash: tx}}); err != nil {
				t.Fatal(err)
			}
			server, err := NewServerWithBuildAndCursorKey(&Indexer{store: store}, buildinfo.Info{}, bytes.Repeat([]byte("k"), 32))
			if err != nil {
				t.Fatal(err)
			}
			for _, route := range []string{"/txs?limit=1", "/accounts/Alice/activity?limit=1"} {
				w := httptest.NewRecorder()
				server.Handler().ServeHTTP(w, httptest.NewRequest(http.MethodGet, route, nil))
				var page struct {
					NextCursor   string              `json:"nextCursor"`
					Transactions []chain.Transaction `json:"transactions"`
				}
				if err := json.Unmarshal(w.Body.Bytes(), &page); err != nil {
					t.Fatal(err)
				}
				if w.Code != http.StatusOK || page.NextCursor != "" || len(page.Transactions) != 1 || page.Transactions[0].Hash != hash {
					t.Fatalf("%s: status=%d nextLen=%d rows=%d", route, w.Code, len(page.NextCursor), len(page.Transactions))
				}
			}
		})
	}
}
