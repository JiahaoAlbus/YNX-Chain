package indexer

import (
	"bytes"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/internal/buildinfo"
	"github.com/JiahaoAlbus/YNX-Chain/internal/chain"
)

func TestCursorEncodeProducesDecodableBoundedCursor(t *testing.T) {
	key := bytes.Repeat([]byte("k"), minimumCursorKey)
	codec, err := newCursorCodec(key)
	if err != nil {
		t.Fatal(err)
	}
	for _, after := range []string{"old-tx", strings.Repeat("a", 512)} {
		encoded, err := codec.encode("transactions", after)
		if err != nil {
			t.Fatal(err)
		}
		got, err := codec.decode(encoded, "transactions")
		if err != nil || got != after {
			t.Fatalf("roundtrip length %d: %v", len(after), err)
		}
		if _, err = codec.decode(encoded, "other"); err == nil {
			t.Fatal("accepted other feed")
		}
		// Signed v1 bytes retain the existing format and HMAC domain.
		body, err := json.Marshal(cursorPayload{Version: cursorVersion, Feed: "transactions", After: after})
		if err != nil {
			t.Fatal(err)
		}
		mac := hmac.New(sha256.New, key)
		_, _ = mac.Write(body)
		old := base64.RawURLEncoding.EncodeToString(body) + "." + base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
		if encoded != old {
			t.Fatal("valid v1 encoding changed")
		}
		if got, err := codec.decode(old, "transactions"); err != nil || got != after {
			t.Fatalf("old cursor: %v", err)
		}
	}
	for name, after := range map[string]string{"position-exceeds-512": strings.Repeat("x", 513), "json-escaping-exceeds-envelope": strings.Repeat("\x01", 512), "invalid-utf8": string([]byte{0xff})} {
		t.Run(name, func(t *testing.T) {
			if encoded, err := codec.encode("transactions", after); err == nil {
				t.Fatalf("signed unusable cursor len=%d", len(encoded))
			}
		})
	}
}

func TestCursorUnencodableHTTPPageFailsBeforeReturningCursor(t *testing.T) {
	for name, hash := range map[string]string{"position-exceeds-512": strings.Repeat("x", 513), "json-escaping-exceeds-envelope": strings.Repeat("\x01", 512), "invalid-utf8": string([]byte{0xff})} {
		t.Run(name, func(t *testing.T) {
			tx := chain.Transaction{Hash: hash, From: "Alice", Timestamp: time.Unix(2, 0).UTC()}
			other := chain.Transaction{Hash: "older", From: "Alice", Timestamp: time.Unix(1, 0).UTC()}
			store := NewStore(t.TempDir() + "/index.json")
			if err := store.Save(Database{Version: 2, Blocks: map[string]chain.Block{}, Transactions: map[string]chain.Transaction{hash: tx, other.Hash: other}}); err != nil {
				t.Fatal(err)
			}
			srv, err := NewServerWithBuildAndCursorKey(&Indexer{store: store}, buildinfo.Info{}, bytes.Repeat([]byte("k"), minimumCursorKey))
			if err != nil {
				t.Fatal(err)
			}
			for _, path := range []string{"/txs?limit=1", "/accounts/Alice/activity?limit=1"} {
				w := httptest.NewRecorder()
				srv.Handler().ServeHTTP(w, httptest.NewRequest(http.MethodGet, path, nil))
				var got struct {
					Code       string `json:"code"`
					NextCursor string `json:"nextCursor"`
				}
				if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil {
					t.Fatal(err)
				}
				if w.Code != http.StatusInternalServerError || got.Code != "cursor_encoding_failed" || got.NextCursor != "" {
					t.Fatalf("%s: %d %s", path, w.Code, w.Body.String())
				}
			}
		})
	}
}

func TestCursorPosition512HTTPContinues(t *testing.T) {
	hash := strings.Repeat("x", 512)
	tx := chain.Transaction{Hash: hash, From: "Alice", Timestamp: time.Unix(2, 0).UTC()}
	other := chain.Transaction{Hash: "older", From: "Alice", Timestamp: time.Unix(1, 0).UTC()}
	store := NewStore(t.TempDir() + "/index.json")
	if err := store.Save(Database{Version: 2, Blocks: map[string]chain.Block{}, Transactions: map[string]chain.Transaction{hash: tx, other.Hash: other}}); err != nil {
		t.Fatal(err)
	}
	srv, err := NewServerWithBuildAndCursorKey(&Indexer{store: store}, buildinfo.Info{}, bytes.Repeat([]byte("k"), minimumCursorKey))
	if err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{"/txs?limit=1", "/accounts/Alice/activity?limit=1"} {
		w := httptest.NewRecorder()
		srv.Handler().ServeHTTP(w, httptest.NewRequest(http.MethodGet, path, nil))
		var page struct {
			NextCursor string `json:"nextCursor"`
		}
		if err := json.Unmarshal(w.Body.Bytes(), &page); err != nil || w.Code != 200 || page.NextCursor == "" {
			t.Fatalf("first %s: %d %s %v", path, w.Code, w.Body.String(), err)
		}
		w = httptest.NewRecorder()
		srv.Handler().ServeHTTP(w, httptest.NewRequest(http.MethodGet, path+"&cursor="+url.QueryEscape(page.NextCursor), nil))
		if w.Code != 200 || !strings.Contains(w.Body.String(), "older") {
			t.Fatalf("next %s: %d %s", path, w.Code, w.Body.String())
		}
	}
}
