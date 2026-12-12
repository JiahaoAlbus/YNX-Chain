package cloud

import (
	"archive/zip"
	"bytes"
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestP04ExportDefiniteFailureDoesNotLeakAudit(t *testing.T) {
	s := p04Service(t)
	defer s.Close()
	_ = p04File(t, s, p04Owner)
	before, err := os.ReadFile(s.cfg.StatePath)
	if err != nil {
		t.Fatal(err)
	}
	audit := len(s.state.Audit)
	dir := filepath.Dir(s.cfg.StatePath)
	if err = os.Chmod(dir, 0500); err != nil {
		t.Fatal(err)
	}
	defer os.Chmod(dir, 0700)
	data, _, err := s.ExportOwnedData(context.Background(), p04Owner, "cloud")
	if err == nil || errors.Is(err, errObjectCommitUnknown) || len(data) != 0 {
		t.Fatal("expected definite export failure", err)
	}
	if len(s.state.Audit) != audit {
		t.Fatal("failed export audit remained in memory")
	}
	after, err := os.ReadFile(s.cfg.StatePath)
	if err != nil || !bytes.Equal(before, after) {
		t.Fatal("snapshot changed", err)
	}
	if err = os.Chmod(dir, 0700); err != nil {
		t.Fatal(err)
	}
	archive, _, err := s.ExportOwnedData(context.Background(), p04Owner, "cloud")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = zip.NewReader(bytes.NewReader(archive), int64(len(archive))); err != nil {
		t.Fatal("valid archive unavailable", err)
	}
	events, err := s.Audit(p04Owner, "cloud")
	if err != nil {
		t.Fatal(err)
	}
	seen := 0
	for _, event := range events {
		if event.Action == "data.export" {
			seen++
		}
	}
	if seen != 1 {
		t.Fatal("failed export leaked into later snapshot", seen)
	}
}
func TestP04ExportUnknownColdReadFence(t *testing.T) {
	cfg := p04PrivateHostConfig(t)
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
	_ = p04File(t, s, p04Owner)
	s.cfg.stateDirectorySync = func(string) error { return errors.New("PUBLIC export sync failure") }
	data, _, err := s.ExportOwnedData(context.Background(), p04Owner, "cloud")
	if !errors.Is(err, errObjectCommitUnknown) || len(data) != 0 {
		t.Fatal("original export not UNKNOWN", err)
	}
	if _, err = s.Audit(p04Owner, "cloud"); !errors.Is(err, errObjectCommitUnknown) {
		t.Fatal("hot audit definite", err)
	}
	if _, _, err = s.ExportOwnedData(context.Background(), p04Owner, "cloud"); !errors.Is(err, errObjectCommitUnknown) {
		t.Fatal("hot export definite", err)
	}
	if _, err = s.Audit(p04Other, "cloud"); err != nil {
		t.Fatal("unrelated actor blocked", err)
	}
	p04ClosePrivateHost(t, h)
	h = nil
	h, err = OpenOriginalPrivateHost(context.Background(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	s, _ = h.Service()
	if _, err = s.Audit(p04Owner, "cloud"); !errors.Is(err, errObjectCommitUnknown) {
		t.Fatal("cold audit definite", err)
	}
	if _, _, err = s.ExportOwnedData(context.Background(), p04Owner, "cloud"); !errors.Is(err, errObjectCommitUnknown) {
		t.Fatal("cold export definite", err)
	}
	v, err := s.ReconcileObjectCommit(context.Background())
	if err != nil || v.Action != "data.export" || v.Outcome != "COMMITTED" {
		t.Fatal("original reconcile", v, err)
	}
	events, err := s.Audit(p04Owner, "cloud")
	if err != nil {
		t.Fatal(err)
	}
	seen := 0
	for _, e := range events {
		if e.Action == "data.export" {
			seen++
		}
	}
	if seen != 1 {
		t.Fatal("original audit count", seen)
	}
}

func TestP04ExportActualHTTPArchive(t *testing.T) {
	cfg := p04PrivateHostConfig(t)
	cfg.Cloud.WalletVerifier = acceptWallet{}
	h, err := OpenOriginalPrivateHost(context.Background(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer p04ClosePrivateHost(t, h)
	s, _ := h.Service()
	obj := p04File(t, s, p04Owner)
	envelope := testWalletEnvelope(t, s, "cloud", "PUBLIC_EXPORT_HTTP", []string{"files.read"})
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
	handler, _ := h.Handler()
	handled := make(chan struct{}, 2)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { handler.ServeHTTP(w, r); handled <- struct{}{} }))
	defer server.Close()
	req, err := http.NewRequest(http.MethodGet, server.URL+"/api/v1/export", nil)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Authorization", "Bearer "+token)
	response, err := server.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	body, err := io.ReadAll(response.Body)
	_ = response.Body.Close()
	if err != nil {
		t.Fatal(err)
	}
	select {
	case <-handled:
	case <-time.After(2 * time.Second):
		t.Fatal("export handler did not finish")
	}
	if response.StatusCode != 200 || response.Header.Get("X-Content-SHA256") != hashBytes(body) {
		t.Fatal("export response", response.StatusCode)
	}
	archive, err := zip.NewReader(bytes.NewReader(body), int64(len(body)))
	if err != nil {
		t.Fatal(err)
	}
	found := false
	for _, f := range archive.File {
		if f.Name == "objects/"+obj.ID+"/versions/000001.bin" {
			found = true
		}
	}
	if !found {
		t.Fatal("original file missing from archive")
	}
	report, err := s.Usage(p04Owner, "cloud")
	if err != nil || report.Counters.EgressBytes != int64(len(body)) {
		t.Fatal("archive egress mismatch", report.Counters.EgressBytes, len(body), err)
	}
	s.cfg.stateDirectorySync = func(string) error { return errors.New("PUBLIC HTTP export sync failure") }
	unknownReq, err := http.NewRequest(http.MethodGet, server.URL+"/api/v1/export", nil)
	if err != nil {
		t.Fatal(err)
	}
	unknownReq.Header.Set("Authorization", "Bearer "+token)
	unknown, err := server.Client().Do(unknownReq)
	if err != nil {
		t.Fatal(err)
	}
	unknownBody, err := io.ReadAll(unknown.Body)
	_ = unknown.Body.Close()
	if err != nil {
		t.Fatal(err)
	}
	select {
	case <-handled:
	case <-time.After(2 * time.Second):
		t.Fatal("unknown handler did not finish")
	}
	if unknown.StatusCode != http.StatusServiceUnavailable || bytes.HasPrefix(unknownBody, []byte("PK")) {
		t.Fatal("unknown export delivered archive", unknown.StatusCode)
	}

}
