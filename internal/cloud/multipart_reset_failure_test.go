package cloud

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

type p04ResetReadFailure struct {
	ObjectStore
	fail func() error
}

func TestP04MultipartResetUnknownColdObservationAndReconcile(t *testing.T) {
	s := p04Service(t)
	body := []byte("PUBLIC original multipart")
	u, err := s.InitiateMultipart(p04Owner, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC.bin"}, int64(len(body)), hashBytes(body))
	if err != nil {
		t.Fatal(err)
	}
	if _, err = s.PutMultipartPart(context.Background(), p04Owner, u.ID, 1, body, hashBytes(body)); err != nil {
		t.Fatal(err)
	}
	cause := errors.New("PUBLIC original part read failure")
	syncFailure := errors.New("PUBLIC reset sync failure")
	s.cfg.ObjectStore = p04ResetReadFailure{ObjectStore: s.cfg.ObjectStore, fail: func() error { s.cfg.stateDirectorySync = func(string) error { return syncFailure }; return cause }}
	if _, err = s.CompleteMultipart(context.Background(), p04Owner, u.ID, []int{1}); !errors.Is(err, cause) || !errors.Is(err, errObjectCommitUnknown) {
		t.Fatal("reset UNKNOWN lost original cause", err)
	}
	check := func(service *Service) {
		t.Helper()
		if _, e := service.GetMultipart(p04Owner, u.ID); !errors.Is(e, errObjectCommitUnknown) {
			t.Fatal("multipart query claimed definite state", e)
		}
		observed, e := service.GetMultipartCompletion(p04Owner, u.ID)
		if e != nil || observed.Outcome != "UNKNOWN" {
			t.Fatal("completion query claimed definite result", observed, e)
		}
		if _, e = service.CompleteMultipart(context.Background(), p04Owner, u.ID, []int{1}); !errors.Is(e, errObjectCommitUnknown) {
			t.Fatal("UNKNOWN completion reentered", e)
		}
		r := httptest.NewRequest(http.MethodGet, "/", nil)
		r.SetPathValue("upload", u.ID)
		w := httptest.NewRecorder()
		NewServer(service).getMultipart(w, r, Session{Account: p04Owner, Product: "cloud", Scopes: []string{"files.write"}})
		if w.Code != http.StatusServiceUnavailable || !strings.Contains(w.Body.String(), `"outcome":"UNKNOWN"`) {
			t.Fatal("HTTP claimed definite upload state", w.Code, w.Body.String())
		}
	}
	check(s)
	dir := filepath.Dir(s.cfg.StatePath)
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
	reopened, err := New(Config{StatePath: filepath.Join(dir, "state.json"), ObjectDir: filepath.Join(dir, "objects")})
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	check(reopened)
	observation, err := reopened.ReconcileObjectCommit(context.Background())
	if err != nil || observation.Action != "multipart.reset" || observation.Outcome != "COMMITTED" {
		t.Fatal("original reset not reconciled", observation, err)
	}
	view, err := reopened.GetMultipart(p04Owner, u.ID)
	if err != nil || view.Status != "active" {
		t.Fatal("confirmed original reset unavailable", view.Status, err)
	}
}

func (s p04ResetReadFailure) Get(context.Context, string, string) ([]byte, error) {
	return nil, s.fail()
}

func TestP04MultipartResetDefiniteFailureRetainsOriginal(t *testing.T) {
	s := p04Service(t)
	dir := filepath.Dir(s.cfg.StatePath)
	defer func() { _ = os.Chmod(dir, 0700); _ = s.Close() }()
	body := []byte("PUBLIC original multipart")
	u, err := s.InitiateMultipart(p04Owner, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC.bin"}, int64(len(body)), hashBytes(body))
	if err != nil {
		t.Fatal(err)
	}
	if _, err = s.PutMultipartPart(context.Background(), p04Owner, u.ID, 1, body, hashBytes(body)); err != nil {
		t.Fatal(err)
	}
	cause := errors.New("PUBLIC original part read failure")
	s.cfg.ObjectStore = p04ResetReadFailure{ObjectStore: s.cfg.ObjectStore, fail: func() error {
		if err := os.Chmod(dir, 0500); err != nil {
			t.Error(err)
		}
		return cause
	}}
	_, err = s.CompleteMultipart(context.Background(), p04Owner, u.ID, []int{1})
	if !errors.Is(err, cause) || errors.Is(err, errObjectCommitUnknown) {
		t.Fatal("first cause or definite failure lost", err)
	}
	if err = os.Chmod(dir, 0700); err != nil {
		t.Fatal(err)
	}
	view, err := s.GetMultipart(p04Owner, u.ID)
	if err != nil || view.Status != "completing" {
		t.Fatal("memory did not retain original completing status", view.Status, err)
	}
	if _, err = s.CompleteMultipart(context.Background(), p04Owner, u.ID, []int{1}); !errors.Is(err, ErrInvalid) {
		t.Fatal("original completion could reenter", err)
	}
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
	reopened, err := New(Config{StatePath: filepath.Join(dir, "state.json"), ObjectDir: filepath.Join(dir, "objects")})
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	view, err = reopened.GetMultipart(p04Owner, u.ID)
	if err != nil || view.Status != "completing" {
		t.Fatal("cold original lost completing status", view.Status, err)
	}
	observed, err := reopened.GetMultipartCompletion(p04Owner, u.ID)
	if err != nil || observed.Outcome != "UNKNOWN" {
		t.Fatal("unbound original claimed completion", observed, err)
	}
}
