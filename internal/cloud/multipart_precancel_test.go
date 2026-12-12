package cloud

import (
	"bytes"
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestP04MultipartPrecancelDoesNotEnterOriginal(t *testing.T) {
	for _, stage := range []string{"part-cancelled", "part-nil", "complete-cancelled"} {
		t.Run(stage, func(t *testing.T) {
			s := p04Service(t)
			defer s.Close()
			body := []byte("PUBLIC multipart bytes")
			u, err := s.InitiateMultipart(p04Owner, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC.bin"}, int64(len(body)), hashBytes(body))
			if err != nil {
				t.Fatal(err)
			}
			if stage == "complete-cancelled" {
				if _, err = s.PutMultipartPart(context.Background(), p04Owner, u.ID, 1, body, hashBytes(body)); err != nil {
					t.Fatal(err)
				}
			}
			if stage != "complete-cancelled" {
				// The explicit legacy local adapter is a supported configuration;
				// unlike the owned adapter, it does not itself check context.
				s.cfg.ObjectStore = LocalObjectStore{Root: s.cfg.ObjectDir}
			}
			before, err := os.ReadFile(s.cfg.StatePath)
			if err != nil {
				t.Fatal(err)
			}
			ctx, cancel := context.WithCancel(context.Background())
			cancel()
			switch stage {
			case "part-cancelled":
				_, err = s.PutMultipartPart(ctx, p04Owner, u.ID, 1, body, hashBytes(body))
			case "part-nil":
				_, err = s.PutMultipartPart(nil, p04Owner, u.ID, 1, body, hashBytes(body))
			case "complete-cancelled":
				_, err = s.CompleteMultipart(ctx, p04Owner, u.ID, []int{1})
			}
			if stage == "part-nil" {
				if !errors.Is(err, ErrInvalid) {
					t.Fatal("nil context accepted", err)
				}
			} else if !errors.Is(err, context.Canceled) {
				t.Fatal("pre-cancel not retained", err)
			}
			after, err := os.ReadFile(s.cfg.StatePath)
			if err != nil || string(before) != string(after) {
				t.Fatal("pre-cancel wrote original state", err)
			}
			if stage != "complete-cancelled" {
				hash := hashBytes(body)
				path := filepath.Join(s.cfg.ObjectDir, "scoped", objectStorageScope(p04Owner, "cloud"), hash[:2], hash)
				if _, err = os.Stat(path); !errors.Is(err, os.ErrNotExist) {
					t.Fatal("pre-cancel published blob", err)
				}
			}
		})
	}
}

func TestP04MultipartPrecancelActualHTTPAndColdPositive(t *testing.T) {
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
	server, _ := h.Server()
	body := []byte("PUBLIC multipart")
	token, _, err := s.CreateSession(context.Background(), testWalletEnvelope(t, s, "cloud", "PUBLIC_MULTIPART_PRE_CANCEL", []string{"files.write"}))
	if err != nil {
		t.Fatal(err)
	}
	newUpload := func() MultipartUpload {
		u, e := s.InitiateMultipart(owner, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC.bin"}, int64(len(body)), hashBytes(body))
		if e != nil {
			t.Fatal(e)
		}
		return u
	}
	badPart, badComplete, good := newUpload(), newUpload(), newUpload()
	if _, err = s.PutMultipartPart(context.Background(), owner, badComplete.ID, 1, body, hashBytes(body)); err != nil {
		t.Fatal(err)
	}
	request := func(method, path string, data []byte, cancelled bool) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, path, bytes.NewReader(data))
		r.Header.Set("Authorization", "Bearer "+token)
		r.Header.Set("X-Content-SHA256", hashBytes(body))
		if cancelled {
			ctx, cancel := context.WithCancel(r.Context())
			cancel()
			r = r.WithContext(ctx)
		}
		w := httptest.NewRecorder()
		server.Handler().ServeHTTP(w, r)
		return w
	}
	before, err := os.ReadFile(s.cfg.StatePath)
	if err != nil {
		t.Fatal(err)
	}
	if w := request(http.MethodPut, "/api/v1/multipart/"+badPart.ID+"/parts/1", body, true); w.Code < 400 || !strings.Contains(w.Body.String(), "context canceled") {
		t.Fatal("canceled part reported success", w.Code, w.Body.String())
	}
	if w := request(http.MethodPost, "/api/v1/multipart/"+badComplete.ID+"/complete", []byte(`{"parts":[1]}`), true); w.Code < 400 || !strings.Contains(w.Body.String(), "context canceled") {
		t.Fatal("canceled completion reported success", w.Code, w.Body.String())
	}
	after, err := os.ReadFile(s.cfg.StatePath)
	if err != nil || !bytes.Equal(before, after) {
		t.Fatal("pre-canceled HTTP changed snapshot", err)
	}
	if w := request(http.MethodPut, "/api/v1/multipart/"+good.ID+"/parts/1", body, false); w.Code != http.StatusOK {
		t.Fatal(w.Code, w.Body.String())
	}
	if w := request(http.MethodPost, "/api/v1/multipart/"+good.ID+"/complete", []byte(`{"parts":[1]}`), false); w.Code != http.StatusCreated {
		t.Fatal(w.Code, w.Body.String())
	}
	observation, err := s.GetMultipartCompletion(owner, good.ID)
	if err != nil || observation.Outcome != "COMMITTED" {
		t.Fatal(observation, err)
	}
	p04ClosePrivateHost(t, h)
	h = nil
	h, err = OpenOriginalPrivateHost(context.Background(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	s, _ = h.Service()
	_, got, err := s.Content(owner, observation.ObjectID, 0)
	if err != nil || !bytes.Equal(got, body) {
		t.Fatal("cold completed upload differs", err)
	}
}

func TestP04MultipartPrecancelWhileWaitingForLock(t *testing.T) {
	for _, stage := range []string{"part", "complete"} {
		t.Run(stage, func(t *testing.T) {
			s := p04Service(t)
			defer s.Close()
			body := []byte("PUBLIC multipart bytes")
			u, err := s.InitiateMultipart(p04Owner, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC.bin"}, int64(len(body)), hashBytes(body))
			if err != nil {
				t.Fatal(err)
			}
			if stage == "complete" {
				if _, err = s.PutMultipartPart(context.Background(), p04Owner, u.ID, 1, body, hashBytes(body)); err != nil {
					t.Fatal(err)
				}
			}
			before, err := os.ReadFile(s.cfg.StatePath)
			if err != nil {
				t.Fatal(err)
			}
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			done := make(chan error, 1)
			s.mu.Lock()
			go func() {
				if stage == "part" {
					_, e := s.PutMultipartPart(ctx, p04Owner, u.ID, 1, body, hashBytes(body))
					done <- e
				} else {
					_, e := s.CompleteMultipart(ctx, p04Owner, u.ID, []int{1})
					done <- e
				}
			}()
			deadline := time.Now().Add(5 * time.Second)
			active := false
			for time.Now().Before(deadline) {
				s.stateCallMu.Lock()
				active = s.stateCallsActive > 0
				s.stateCallMu.Unlock()
				if active {
					break
				}
				time.Sleep(time.Millisecond)
			}
			cancel()
			s.mu.Unlock()
			if !active {
				t.Fatal("call did not reach admission while lock held")
			}
			select {
			case err = <-done:
				if !errors.Is(err, context.Canceled) {
					t.Fatal("cancel while waiting not retained", err)
				}
			case <-time.After(10 * time.Second):
				t.Fatal("canceled call did not return")
			}
			after, err := os.ReadFile(s.cfg.StatePath)
			if err != nil || string(before) != string(after) {
				t.Fatal("canceled call wrote state", err)
			}
			if stage == "part" {
				hash := hashBytes(body)
				path := filepath.Join(s.cfg.ObjectDir, "scoped", objectStorageScope(p04Owner, "cloud"), hash[:2], hash)
				if _, err = os.Stat(path); !errors.Is(err, os.ErrNotExist) {
					t.Fatal("canceled waiting part published blob", err)
				}
			}
		})
	}
}
