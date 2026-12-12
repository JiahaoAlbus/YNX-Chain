package cloud

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestP04MultipartInitiateDefiniteFailureRestoresSnapshot(t *testing.T) {
	s := p04Service(t)
	dir := filepath.Dir(s.cfg.StatePath)
	defer func() { _ = os.Chmod(dir, 0700); _ = s.Close() }()
	existing, err := s.InitiateMultipart(p04Owner, CreateObjectRequest{Kind: KindFile, Name: "existing.bin"}, 1, hashBytes([]byte("e")))
	if err != nil {
		t.Fatal(err)
	}
	before, err := snapshotObjectState(s.state)
	if err != nil {
		t.Fatal(err)
	}
	disk, err := os.ReadFile(s.cfg.StatePath)
	if err != nil {
		t.Fatal(err)
	}
	if err = os.Chmod(dir, 0500); err != nil {
		t.Fatal(err)
	}
	body := []byte("PUBLIC original initiate")
	u, err := s.InitiateMultipart(p04Owner, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC.bin"}, int64(len(body)), hashBytes(body))
	if err == nil || errors.Is(err, errObjectCommitUnknown) || !errors.Is(err, os.ErrPermission) || u.ID != "" {
		t.Fatal("expected definite permission failure with original cause and no receipt", u.ID, err)
	}
	if err = os.Chmod(dir, 0700); err != nil {
		t.Fatal(err)
	}
	after, err := snapshotObjectState(s.state)
	if err != nil || !bytes.Equal(before, after) {
		t.Fatal("failed initiation changed in-memory original", err)
	}
	persisted, err := os.ReadFile(s.cfg.StatePath)
	if err != nil || !bytes.Equal(disk, persisted) {
		t.Fatal("failed initiation changed durable original", err)
	}
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
	reopened, err := New(Config{StatePath: filepath.Join(dir, "state.json"), ObjectDir: filepath.Join(dir, "objects")})
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	view, err := reopened.GetMultipart(p04Owner, existing.ID)
	if err != nil || view.ID != existing.ID || len(reopened.state.MultipartUploads) != 1 {
		t.Fatal("cold original changed after definite failure", view.ID, err)
	}
}

func TestP04MultipartInitiateActualHTTPColdBoundary(t *testing.T) {
	for _, stage := range []string{"unknown", "lost-success-receipt"} {
		t.Run(stage, func(t *testing.T) {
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
			token, _, err := s.CreateSession(context.Background(), testWalletEnvelope(t, s, "cloud", "PUBLIC_MULTIPART_INIT", []string{"files.write"}))
			if err != nil {
				t.Fatal(err)
			}
			payload, err := json.Marshal(map[string]any{"name": "PUBLIC.bin", "expectedSize": 1, "expectedHash": hashBytes([]byte("x"))})
			if err != nil {
				t.Fatal(err)
			}
			failure := errors.New("PUBLIC initiate directory sync failure")
			if stage == "unknown" {
				s.cfg.stateDirectorySync = func(string) error { return failure }
			}
			r := httptest.NewRequest(http.MethodPost, "/api/v1/multipart", bytes.NewReader(payload))
			r.Header.Set("Authorization", "Bearer "+token)
			r.Header.Set("Content-Type", "application/json")
			w := httptest.NewRecorder()
			server.Handler().ServeHTTP(w, r)
			if stage == "unknown" {
				if w.Code != http.StatusServiceUnavailable || !strings.Contains(w.Body.String(), `"outcome":"UNKNOWN"`) {
					t.Fatal("HTTP did not preserve UNKNOWN", w.Code, w.Body.String())
				}
				if !errors.Is(s.objectWriteErr, failure) || !errors.Is(s.objectWriteErr, errObjectCommitUnknown) {
					t.Fatal("original cause lost", s.objectWriteErr)
				}
				if s.objectPending == nil || s.objectPending.action != "multipart.initiate" {
					t.Fatal("original journal missing")
				}
			} else if w.Code != http.StatusCreated {
				t.Fatal("normal initiation failed", w.Code, w.Body.String())
			}
			// Test-only inspection proves identity across restart; a caller who lost the
			// response cannot obtain this ID by guessing from the input.
			if len(s.state.MultipartUploads) != 1 {
				t.Fatal("unexpected original count", len(s.state.MultipartUploads))
			}
			var originalID string
			for id := range s.state.MultipartUploads {
				originalID = id
			}
			if originalID == "" {
				t.Fatal("missing original identity")
			}
			if stage == "unknown" {
				if strings.Contains(w.Body.String(), originalID) {
					t.Fatal("UNKNOWN response exposed a fabricated receipt")
				}
				if _, e := s.InitiateMultipart(owner, CreateObjectRequest{Kind: KindFile, Name: "other"}, 1, hashBytes([]byte("x"))); !errors.Is(e, errObjectCommitUnknown) {
					t.Fatal("UNKNOWN allowed another initiation", e)
				}
			}
			p04ClosePrivateHost(t, h)
			h = nil
			h, err = OpenOriginalPrivateHost(context.Background(), cfg)
			if err != nil {
				t.Fatal(err)
			}
			s, _ = h.Service()
			if len(s.state.MultipartUploads) != 1 {
				t.Fatal("cold state changed operation count", len(s.state.MultipartUploads))
			}
			if stage == "unknown" {
				if _, e := s.GetMultipart(owner, originalID); !errors.Is(e, errObjectCommitUnknown) {
					t.Fatal("cold UNKNOWN became definite", e)
				}
				observation, e := s.ReconcileObjectCommit(context.Background())
				if e != nil || observation.Action != "multipart.initiate" || observation.Outcome != "COMMITTED" {
					t.Fatal("original journal did not reconcile", observation, e)
				}
			}
			u, err := s.GetMultipart(owner, originalID)
			if err != nil || u.ID != originalID || u.Status != "active" || len(s.state.MultipartUploads) != 1 {
				t.Fatal("cold original changed", u, err)
			}
		})
	}
}
