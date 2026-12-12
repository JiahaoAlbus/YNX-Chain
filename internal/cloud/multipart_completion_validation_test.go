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
)

type p04CountMultipartReads struct {
	ObjectStore
	reads *int
}

func (s p04CountMultipartReads) Get(ctx context.Context, ref, hash string) ([]byte, error) {
	*s.reads++
	return s.ObjectStore.Get(ctx, ref, hash)
}

func TestP04MultipartCompletionInvalidSelectionNeverEnters(t *testing.T) {
	for _, tc := range []struct {
		name  string
		parts []int
	}{{"reverse", []int{2, 1}}, {"missing", []int{1, 3}}, {"duplicate", []int{1, 1}}, {"zero", []int{0, 1}}} {
		t.Run(tc.name, func(t *testing.T) {
			s := p04Service(t)
			defer s.Close()
			a, b := []byte("PUBLIC_A"), []byte("PUBLIC_B")
			body := append(append([]byte(nil), a...), b...)
			upload, err := s.InitiateMultipart(p04Owner, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC"}, int64(len(body)), hashBytes(body))
			if err != nil {
				t.Fatal(err)
			}
			for i, part := range [][]byte{a, b} {
				if _, err = s.PutMultipartPart(context.Background(), p04Owner, upload.ID, i+1, part, hashBytes(part)); err != nil {
					t.Fatal(err)
				}
			}
			before, err := os.ReadFile(s.cfg.StatePath)
			if err != nil {
				t.Fatal(err)
			}
			reads := 0
			s.cfg.ObjectStore = p04CountMultipartReads{ObjectStore: s.cfg.ObjectStore, reads: &reads}
			_, err = s.completeMultipartOriginal(context.Background(), p04Owner, upload.ID, "PUBLIC_COMPLETION_INVALID_01", tc.parts)
			if !errors.Is(err, ErrInvalid) {
				t.Fatal("invalid selection accepted", err)
			}
			after, err := os.ReadFile(s.cfg.StatePath)
			if err != nil || !bytes.Equal(before, after) {
				t.Fatal("invalid selection entered original", err)
			}
			if reads != 0 {
				t.Fatal("invalid selection touched provider", reads)
			}
			current, err := s.GetMultipart(p04Owner, upload.ID)
			if err != nil || current.Status != "active" {
				t.Fatal("invalid selection stranded upload", current.Status, err)
			}
			if _, ok := s.state.ObjectOperations[multipartCompletionKey(p04Owner, upload.ID)]; ok {
				t.Fatal("invalid selection recorded an original entry")
			}
		})
	}
}

func TestP04MultipartCompletionInvalidSelectionActualHTTPAndCold(t *testing.T) {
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
	a, b := []byte("PUBLIC_FIRST"), []byte("PUBLIC_SECOND")
	body := append(append([]byte(nil), a...), b...)
	upload, err := s.InitiateMultipart(p04Owner, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC"}, int64(len(body)), hashBytes(body))
	if err != nil {
		t.Fatal(err)
	}
	for i, part := range [][]byte{a, b} {
		if _, err = s.PutMultipartPart(context.Background(), p04Owner, upload.ID, i+1, part, hashBytes(part)); err != nil {
			t.Fatal(err)
		}
	}
	envelope := testWalletEnvelope(t, s, "cloud", "PUBLIC_COMPLETE_INVALID_HTTP", []string{"files.write"})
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
	before, err := os.ReadFile(s.cfg.StatePath)
	if err != nil {
		t.Fatal(err)
	}
	reads := 0
	s.cfg.ObjectStore = p04CountMultipartReads{ObjectStore: s.cfg.ObjectStore, reads: &reads}
	handler, _ := h.Handler()
	server := httptest.NewServer(handler)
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
		b, e := io.ReadAll(response.Body)
		_ = response.Body.Close()
		if e != nil {
			t.Fatal(e)
		}
		return response.StatusCode, b
	}
	status, _ := call(http.MethodPut, "/api/v1/multipart/"+upload.ID+"/completion-operations/PUBLIC_INVALID_COMPLETE_01", []byte(`{"parts":[2,1]}`))
	if status != 400 {
		t.Fatal("invalid HTTP status", status)
	}
	after, err := os.ReadFile(s.cfg.StatePath)
	if err != nil || !bytes.Equal(before, after) || reads != 0 {
		t.Fatal("HTTP invalid selection entered", err, reads)
	}
	status, raw := call(http.MethodPut, "/api/v1/multipart/"+upload.ID+"/completion-operations/PUBLIC_VALID_COMPLETE_0001", []byte(`{"parts":[1,2]}`))
	var observed ObjectOperationObservation
	if status != 200 || json.Unmarshal(raw, &observed) != nil || observed.Outcome != "COMMITTED" || observed.ObjectID == "" {
		t.Fatal("valid HTTP completion", status)
	}
	originalID := observed.ObjectID
	server.Close()
	p04ClosePrivateHost(t, h)
	h = nil
	h, err = OpenOriginalPrivateHost(context.Background(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	handler, _ = h.Handler()
	server = httptest.NewServer(handler)
	defer server.Close()
	status, raw = call(http.MethodGet, "/api/v1/multipart/"+upload.ID+"/completion", nil)
	observed = ObjectOperationObservation{}
	if status != 200 || json.Unmarshal(raw, &observed) != nil || observed.Outcome != "COMMITTED" || observed.ObjectID != originalID {
		t.Fatal("cold original completion", status)
	}
}
