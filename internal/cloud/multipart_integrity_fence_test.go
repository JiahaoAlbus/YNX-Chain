package cloud

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"testing"
	"time"
)

type p04RepartitionStore struct {
	ObjectStore
	first, second string
	reads         *int
}

func (s p04RepartitionStore) Get(ctx context.Context, ref, hash string) ([]byte, error) {
	*s.reads++
	if ref == s.first {
		return []byte("A"), nil
	}
	if ref == s.second {
		return []byte("BCD"), nil
	}
	return s.ObjectStore.Get(ctx, ref, hash)
}
func TestP04MultipartIntegrityPartBindingBeforeObject(t *testing.T) {
	for _, original := range []bool{false, true} {
		t.Run(map[bool]string{false: "legacy", true: "original"}[original], func(t *testing.T) {
			s := p04Service(t)
			defer s.Close()
			body := []byte("ABCD")
			u, err := s.InitiateMultipart(p04Owner, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC"}, int64(len(body)), hashBytes(body))
			if err != nil {
				t.Fatal(err)
			}
			p1, err := s.PutMultipartPart(context.Background(), p04Owner, u.ID, 1, []byte("AB"), hashBytes([]byte("AB")))
			if err != nil {
				t.Fatal(err)
			}
			p2, err := s.PutMultipartPart(context.Background(), p04Owner, u.ID, 2, []byte("CD"), hashBytes([]byte("CD")))
			if err != nil {
				t.Fatal(err)
			}
			reads := 0
			s.cfg.ObjectStore = p04RepartitionStore{ObjectStore: s.cfg.ObjectStore, first: p1.Ref, second: p2.Ref, reads: &reads}
			requestID := ""
			if original {
				requestID = "PUBLIC_INTEGRITY_COMPLETE_01"
			}
			_, err = s.completeMultipartOriginal(context.Background(), p04Owner, u.ID, requestID, []int{1, 2})
			if err == nil {
				t.Fatal("mismatched original part bindings admitted")
			}
			if reads != 1 {
				t.Fatal("did not stop at first mismatched original part", reads)
			}
			state, err := s.GetMultipart(p04Owner, u.ID)
			if err != nil {
				t.Fatal(err)
			}
			if original {
				if state.Status != "completing" {
					t.Fatal("entered original not retained", state.Status)
				}
				if _, err = s.completeMultipartOriginal(context.Background(), p04Owner, u.ID, requestID, []int{1, 2}); !errors.Is(err, errObjectCommitUnknown) || reads != 1 {
					t.Fatal("unknown original retried", err, reads)
				}
			} else if state.Status != "active" {
				t.Fatal("legacy reset lost", state.Status)
			}
		})
	}
}
func TestP04MultipartIntegritySizeMismatchNeverEnters(t *testing.T) {
	for _, size := range []int64{3, 5} {
		t.Run(map[int64]string{3: "over", 5: "under"}[size], func(t *testing.T) {
			s := p04Service(t)
			defer s.Close()
			body := []byte("ABCD")
			u, err := s.InitiateMultipart(p04Owner, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC"}, size, hashBytes(body))
			if err != nil {
				t.Fatal(err)
			}
			for i, part := range [][]byte{[]byte("AB"), []byte("CD")} {
				if _, err = s.PutMultipartPart(context.Background(), p04Owner, u.ID, i+1, part, hashBytes(part)); err != nil {
					t.Fatal(err)
				}
			}
			before, err := os.ReadFile(s.cfg.StatePath)
			if err != nil {
				t.Fatal(err)
			}
			reads := 0
			s.cfg.ObjectStore = p04CountMultipartReads{ObjectStore: s.cfg.ObjectStore, reads: &reads}
			_, err = s.completeMultipartOriginal(context.Background(), p04Owner, u.ID, "PUBLIC_INTEGRITY_SIZE_0001", []int{1, 2})
			if !errors.Is(err, ErrInvalid) {
				t.Fatal("invalid declared size entered", err)
			}
			after, err := os.ReadFile(s.cfg.StatePath)
			if err != nil || !bytes.Equal(before, after) || reads != 0 {
				t.Fatal("invalid size touched original/provider", err, reads)
			}
		})
	}
}

func TestP04MultipartIntegrityActualHTTPUnknownCold(t *testing.T) {
	cfg := p04PrivateHostConfig(t)
	cfg.Cloud.WalletVerifier = acceptWallet{}
	h, err := OpenOriginalPrivateHost(context.Background(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		if h != nil {
			p04ClosePrivateHost(t, h)
		}
	}()
	s, _ := h.Service()
	body := []byte("ABCD")
	u, err := s.InitiateMultipart(p04Owner, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC"}, int64(len(body)), hashBytes(body))
	if err != nil {
		t.Fatal(err)
	}
	p1, err := s.PutMultipartPart(context.Background(), p04Owner, u.ID, 1, []byte("AB"), hashBytes([]byte("AB")))
	if err != nil {
		t.Fatal(err)
	}
	p2, err := s.PutMultipartPart(context.Background(), p04Owner, u.ID, 2, []byte("CD"), hashBytes([]byte("CD")))
	if err != nil {
		t.Fatal(err)
	}
	envelope := testWalletEnvelope(t, s, "cloud", "PUBLIC_MULTIPART_INTEGRITY", []string{"files.write"})
	envelope.WalletApproval.Account = p04Owner
	challenge, err := s.CreateWalletChallenge(envelope.AuthorizationRequest, envelope.WalletApproval)
	if err != nil {
		t.Fatal(err)
	}
	envelope.GatewayCompletion.Challenge = challenge
	token, _, err := s.CreateSession(context.Background(), envelope)
	if err != nil {
		t.Fatal(err)
	}
	reads := 0
	s.cfg.ObjectStore = p04RepartitionStore{ObjectStore: s.cfg.ObjectStore, first: p1.Ref, second: p2.Ref, reads: &reads}
	handler, _ := h.Handler()
	done := make(chan struct{}, 3)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { handler.ServeHTTP(w, r); done <- struct{}{} }))
	call := func(method, path string, data []byte) (int, []byte) {
		t.Helper()
		r, e := http.NewRequest(method, server.URL+path, bytes.NewReader(data))
		if e != nil {
			t.Fatal(e)
		}
		r.Header.Set("Authorization", "Bearer "+token)
		r.Header.Set("Content-Type", "application/json")
		response, e := server.Client().Do(r)
		if e != nil {
			t.Fatal(e)
		}
		raw, e := io.ReadAll(response.Body)
		_ = response.Body.Close()
		if e != nil {
			t.Fatal(e)
		}
		select {
		case <-done:
		case <-time.After(5 * time.Second):
			t.Fatal("handler did not finish")
		}
		return response.StatusCode, raw
	}
	path := "/api/v1/multipart/" + u.ID + "/completion-operations/PUBLIC_BADPART_COMPLETE_01"
	if status, _ := call(http.MethodPut, path, []byte(`{"parts":[1,2]}`)); status != 400 || reads != 1 {
		t.Fatal("part mismatch HTTP", status, reads)
	}
	status, raw := call(http.MethodGet, "/api/v1/multipart/"+u.ID+"/completion", nil)
	var observed ObjectOperationObservation
	if status != 200 || json.Unmarshal(raw, &observed) != nil || observed.Outcome != "UNKNOWN" {
		t.Fatal("original observation", status)
	}
	if status, _ = call(http.MethodPut, path, []byte(`{"parts":[1,2]}`)); status != 503 || reads != 1 {
		t.Fatal("entered original was retried", status, reads)
	}
	server.Close()
	p04ClosePrivateHost(t, h)
	h = nil
	h, err = OpenOriginalPrivateHost(context.Background(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	handler, _ = h.Handler()
	done = make(chan struct{}, 1)
	server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { handler.ServeHTTP(w, r); done <- struct{}{} }))
	defer server.Close()
	status, raw = call(http.MethodGet, "/api/v1/multipart/"+u.ID+"/completion", nil)
	observed = ObjectOperationObservation{}
	if status != 200 || json.Unmarshal(raw, &observed) != nil || observed.Outcome != "UNKNOWN" || reads != 1 {
		t.Fatal("cold original observation", status, reads)
	}
}
