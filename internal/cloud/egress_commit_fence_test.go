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

func TestP04EgressDefiniteFailureDoesNotLeakIntoLaterSnapshot(t *testing.T) {
	s := p04Service(t)
	defer s.Close()
	obj := p04File(t, s, p04Owner)
	before, err := os.ReadFile(s.cfg.StatePath)
	if err != nil {
		t.Fatal(err)
	}
	original := s.state.Usage[usageKey(p04Owner, "cloud")]
	audit := len(s.state.Audit)
	dir := filepath.Dir(s.cfg.StatePath)
	if err = os.Chmod(dir, 0500); err != nil {
		t.Fatal(err)
	}
	defer os.Chmod(dir, 0700)
	err = s.RecordEgress(p04Owner, "cloud", obj.ID, 37, "session")
	if err == nil || errors.Is(err, errObjectCommitUnknown) {
		t.Fatal("expected definite pre-rename failure", err)
	}
	if got := s.state.Usage[usageKey(p04Owner, "cloud")]; got != original {
		t.Fatal("failed egress remained in memory", got.EgressBytes, original.EgressBytes)
	}
	if len(s.state.Audit) != audit {
		t.Fatal("failed audit remained in memory")
	}
	after, err := os.ReadFile(s.cfg.StatePath)
	if err != nil || !bytes.Equal(before, after) {
		t.Fatal("durable snapshot changed", err)
	}
	if err = os.Chmod(dir, 0700); err != nil {
		t.Fatal(err)
	}
	if err = s.RecordEgress(p04Owner, "cloud", obj.ID, 5, "session"); err != nil {
		t.Fatal(err)
	}
	if got := s.state.Usage[usageKey(p04Owner, "cloud")].EgressBytes; got != original.EgressBytes+5 {
		t.Fatal("failed egress leaked into later commit", got)
	}
}

func TestP04EgressUnknownColdReconcileOriginal(t *testing.T) {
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
	obj := p04File(t, s, p04Owner)
	before := s.state.Usage[usageKey(p04Owner, "cloud")].EgressBytes
	s.cfg.stateDirectorySync = func(string) error { return errors.New("PUBLIC egress directory sync failure") }
	if err = s.RecordEgress(p04Owner, "cloud", obj.ID, 37, "session"); !errors.Is(err, errObjectCommitUnknown) {
		t.Fatal("original not unknown", err)
	}
	if _, err = s.Usage(p04Owner, "cloud"); !errors.Is(err, errObjectCommitUnknown) {
		t.Fatal("hot usage definite", err)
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
	if _, err = s.Audit(p04Owner, "docs"); err != nil {
		t.Fatal("unrelated product blocked", err)
	}
	p04ClosePrivateHost(t, h)
	h = nil
	h, err = OpenOriginalPrivateHost(context.Background(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	s, _ = h.Service()
	if _, err = s.Usage(p04Owner, "cloud"); !errors.Is(err, errObjectCommitUnknown) {
		t.Fatal("cold usage definite", err)
	}
	if _, err = s.Audit(p04Owner, "cloud"); !errors.Is(err, errObjectCommitUnknown) {
		t.Fatal("cold audit definite", err)
	}
	if _, _, err = s.ExportOwnedData(context.Background(), p04Owner, "cloud"); !errors.Is(err, errObjectCommitUnknown) {
		t.Fatal("cold export definite", err)
	}
	v, err := s.ReconcileObjectCommit(context.Background())
	if err != nil || v.Action != "meter.egress" || v.Outcome != "COMMITTED" {
		t.Fatal("original reconcile", v, err)
	}
	events, err := s.Audit(p04Owner, "cloud")
	if err != nil {
		t.Fatal("confirmed audit unavailable", err)
	}
	seen := 0
	for _, event := range events {
		if event.Action == "meter.egress" && event.ObjectID == obj.ID {
			seen++
		}
	}
	if seen != 1 {
		t.Fatal("original audit count", seen)
	}
	if _, _, err = s.ExportOwnedData(context.Background(), p04Owner, "cloud"); err != nil {
		t.Fatal("confirmed export unavailable", err)
	}
	report, err := s.Usage(p04Owner, "cloud")
	if err != nil || report.Counters.EgressBytes != before+37 {
		t.Fatal("original egress mismatch", report.Counters.EgressBytes, err)
	}
	if !strings.Contains(report.Coverage["egressBytes"], "failed meter writes may be absent") {
		t.Fatal("coverage implies failed observations are retained")
	}
}

func TestP04EgressHTTPSharedRangeActualBytes(t *testing.T) {
	cfg := p04PrivateHostConfig(t)
	h, err := OpenOriginalPrivateHost(context.Background(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer p04ClosePrivateHost(t, h)
	s, _ := h.Service()
	obj, err := s.Create(context.Background(), p04Owner, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC", Content: []byte("PUBLIC")})
	if err != nil {
		t.Fatal(err)
	}
	_, token, err := s.CreateLink(p04Owner, obj.ID, "viewer", time.Now().Add(time.Hour))
	if err != nil {
		t.Fatal(err)
	}
	before := s.state.Usage[usageKey(p04Owner, "cloud")].EgressBytes
	handler, _ := h.Handler()
	r := httptest.NewRequest(http.MethodGet, "/api/v1/shares/"+token+"/content", nil)
	r.Header.Set("Range", "bytes=1-2")
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, r)
	if w.Code != http.StatusPartialContent || w.Body.String() != "UB" {
		t.Fatal("range content", w.Code, w.Body.Len())
	}
	if got := s.state.Usage[usageKey(p04Owner, "cloud")].EgressBytes; got != before+2 {
		t.Fatal("range accounting", got, before)
	}
}
