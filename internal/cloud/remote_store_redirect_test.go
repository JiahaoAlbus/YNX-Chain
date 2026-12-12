package cloud

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestP04RemoteLifecycleRedirectStaysOriginalUnknownHTTP(t *testing.T) {
	var entered, redirected atomic.Int32
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/PUBLIC-sink" {
			redirected.Add(1)
			w.WriteHeader(http.StatusNoContent)
			return
		}
		entered.Add(1)
		http.Redirect(w, r, "/PUBLIC-sink", http.StatusTemporaryRedirect)
	}))
	defer provider.Close()
	s := p04Service(t)
	t.Cleanup(func() { _ = s.Close() })
	obj := p04File(t, s, p04Owner)
	s.cfg.WalletVerifier = acceptWallet{}
	s.cfg.ObjectStore = RemoteObjectStore{BaseURL: provider.URL, Token: "PUBLIC_TOKEN"}
	envelope := testWalletEnvelope(t, s, "cloud", "PUBLIC_REDIRECT_UNKNOWN", []string{"files.read", "files.write"})
	envelope.WalletApproval.Account = p04Owner
	token, _, err := s.CreateSession(context.Background(), envelope)
	if err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(NewServer(s).Handler())
	defer server.Close()
	client := server.Client()
	request := func(method, path, body string) (int, []byte) {
		t.Helper()
		r, e := http.NewRequest(method, server.URL+path, strings.NewReader(body))
		if e != nil {
			t.Fatal(e)
		}
		r.Header.Set("Authorization", "Bearer "+token)
		r.Header.Set("Content-Type", "application/json")
		resp, e := client.Do(r)
		if e != nil {
			t.Fatal(e)
		}
		defer resp.Body.Close()
		raw, e := io.ReadAll(resp.Body)
		if e != nil {
			t.Fatal(e)
		}
		return resp.StatusCode, raw
	}
	status, raw := request(http.MethodPost, "/api/v1/objects/"+obj.ID+"/storage-class", `{"target":"cold"}`)
	var outcome struct {
		Outcome      string `json:"outcome"`
		TransitionID string `json:"transitionId"`
	}
	if json.Unmarshal(raw, &outcome) != nil || status != http.StatusServiceUnavailable || outcome.Outcome != "UNKNOWN" || outcome.TransitionID == "" {
		t.Fatalf("original outcome: %d %s", status, raw)
	}
	status, raw = request(http.MethodGet, "/api/v1/storage-transitions?objectId="+obj.ID, "")
	var transitions []lifecycleHTTPView
	if json.Unmarshal(raw, &transitions) != nil || status != 200 || len(transitions) != 1 || transitions[0].ID != outcome.TransitionID || transitions[0].Status != "failed" {
		t.Fatalf("original read: %d %s", status, raw)
	}
	status, raw = request(http.MethodPost, "/api/v1/storage-transitions/"+outcome.TransitionID+"/retry", "")
	if status != http.StatusServiceUnavailable || !strings.Contains(string(raw), `"UNKNOWN"`) || entered.Load() != 1 || redirected.Load() != 0 {
		t.Fatalf("retry crossed original boundary: %d entered=%d redirected=%d", status, entered.Load(), redirected.Load())
	}
	server.Close()
	cfg := s.cfg
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
	cold, err := New(cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer cold.Close()
	if _, err = cold.RetryStorageTransition(context.Background(), p04Owner, "cloud", outcome.TransitionID); !errors.Is(err, ErrStorageTransitionUnknown) || entered.Load() != 1 || redirected.Load() != 0 {
		t.Fatalf("cold original replay: %v", err)
	}
}

// PUBLIC endpoints exercise the real adapter; neither endpoint is a production provider.
func TestP04RemoteStoreOriginalMutationRejectsRedirect(t *testing.T) {
	for _, code := range []int{http.StatusMovedPermanently, http.StatusFound, http.StatusSeeOther, http.StatusTemporaryRedirect, http.StatusPermanentRedirect} {
		for _, operation := range []string{"put", "delete", "presign", "verify", "transition"} {
			t.Run(operation+"/"+http.StatusText(code), func(t *testing.T) {
				var entered, redirected atomic.Int32
				server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					if r.URL.Path == "/PUBLIC-sink" {
						redirected.Add(1)
						w.WriteHeader(http.StatusNoContent)
						return
					}
					entered.Add(1)
					http.Redirect(w, r, "/PUBLIC-sink", code)
				}))
				defer server.Close()
				custom := &http.Client{Timeout: 5 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return nil }}
				store := RemoteObjectStore{BaseURL: server.URL, Token: "PUBLIC_TOKEN", DirectUploadOrigin: server.URL, Client: custom}
				ctx := context.Background()
				hash := hashBytes([]byte("PUBLIC"))
				var err error
				switch operation {
				case "put":
					_, err = store.Put(ctx, hash, []byte("PUBLIC"))
				case "delete":
					err = store.Delete(ctx, "PUBLIC_REF", hash)
				case "presign":
					_, err = store.Presign(ctx, DirectUploadRequest{Hash: hash, Size: 6, MIME: "application/octet-stream"})
				case "verify":
					_, err = store.VerifyDirect(ctx, "PUBLIC_REF", hash, 6)
				case "transition":
					_, err = store.Transition(ctx, StorageTransitionRequest{TransitionID: "PUBLIC_TRANSITION", Scope: strings.Repeat("a", 64), Ref: "PUBLIC_REF", Hash: hash, From: StorageClassHot, To: StorageClassCold})
				}
				if entered.Load() != 1 || redirected.Load() != 0 {
					t.Errorf("original requests=%d redirected requests=%d", entered.Load(), redirected.Load())
				}
				if err == nil {
					t.Error("redirect was accepted")
				}
			})
		}
	}
}
