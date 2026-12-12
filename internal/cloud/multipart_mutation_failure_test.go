package cloud

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

type p04MultipartPostPut struct {
	ObjectStore
	scoped ScopedObjectStore
	after  func()
	ref    string
}

func TestP04MultipartMutationUnknownColdObservation(t *testing.T) {
	for _, stage := range []string{"part", "cancel"} {
		t.Run(stage, func(t *testing.T) {
			s := p04Service(t)
			body := []byte("PUBLIC multipart")
			u, err := s.InitiateMultipart(p04Owner, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC.bin"}, int64(len(body)), hashBytes(body))
			if err != nil {
				t.Fatal(err)
			}
			failure := errors.New("PUBLIC multipart metadata sync failure")
			if stage == "part" {
				scoped, ok := s.cfg.ObjectStore.(ScopedObjectStore)
				if !ok {
					t.Fatal("scoped store required")
				}
				s.cfg.ObjectStore = &p04MultipartPostPut{ObjectStore: s.cfg.ObjectStore, scoped: scoped, after: func() { s.cfg.stateDirectorySync = func(string) error { return failure } }}
				_, err = s.PutMultipartPart(context.Background(), p04Owner, u.ID, 1, body, hashBytes(body))
			} else {
				s.cfg.stateDirectorySync = func(string) error { return failure }
				err = s.CancelMultipart(p04Owner, u.ID)
			}
			if !errors.Is(err, errObjectCommitUnknown) || !errors.Is(err, failure) {
				t.Fatal("original UNKNOWN or cause lost", err)
			}
			check := func(service *Service) {
				t.Helper()
				if _, e := service.GetMultipart(p04Owner, u.ID); !errors.Is(e, errObjectCommitUnknown) {
					t.Fatal("unknown status became definite", e)
				}
				if e := service.CancelMultipart(p04Owner, u.ID); !errors.Is(e, errObjectCommitUnknown) {
					t.Fatal("unknown mutation reentered", e)
				}
				r := httptest.NewRequest(http.MethodGet, "/", nil)
				r.SetPathValue("upload", u.ID)
				w := httptest.NewRecorder()
				NewServer(service).getMultipart(w, r, Session{Account: p04Owner, Product: "cloud", Scopes: []string{"files.write"}})
				if w.Code != http.StatusServiceUnavailable || !strings.Contains(w.Body.String(), `"outcome":"UNKNOWN"`) {
					t.Fatal("HTTP returned definite status", w.Code, w.Body.String())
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
			if err != nil || observation.Outcome != "COMMITTED" || observation.Action != "multipart."+stage {
				t.Fatal("original mutation did not reconcile", observation, err)
			}
			view, err := reopened.GetMultipart(p04Owner, u.ID)
			if stage == "part" {
				if err != nil || len(view.Parts) != 1 {
					t.Fatal("confirmed part missing", view, err)
				}
			} else if !errors.Is(err, ErrNotFound) {
				t.Fatal("confirmed cancellation not reflected", err)
			}
		})
	}
}

func (s *p04MultipartPostPut) PutScoped(ctx context.Context, scope, hash string, body []byte) (string, error) {
	ref, err := s.scoped.PutScoped(ctx, scope, hash, body)
	if err == nil {
		s.ref = ref
		s.after()
	}
	return ref, err
}

func TestP04MultipartMutationDefiniteFailureRestoresOriginal(t *testing.T) {
	for _, stage := range []string{"new-part", "replace-part", "cancel"} {
		t.Run(stage, func(t *testing.T) {
			s := p04Service(t)
			dir := filepath.Dir(s.cfg.StatePath)
			defer func() { _ = os.Chmod(dir, 0700); _ = s.Close() }()
			body := []byte("PUBLIC original multipart")
			u, err := s.InitiateMultipart(p04Owner, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC.bin"}, int64(len(body)), hashBytes(body))
			if err != nil {
				t.Fatal(err)
			}
			if stage == "replace-part" {
				if _, err = s.PutMultipartPart(context.Background(), p04Owner, u.ID, 1, body, hashBytes(body)); err != nil {
					t.Fatal(err)
				}
			}
			original, err := s.GetMultipart(p04Owner, u.ID)
			if err != nil {
				t.Fatal(err)
			}
			before, err := os.ReadFile(s.cfg.StatePath)
			if err != nil {
				t.Fatal(err)
			}
			var provider *p04MultipartPostPut
			if stage == "cancel" {
				if err = os.Chmod(dir, 0500); err != nil {
					t.Fatal(err)
				}
				err = s.CancelMultipart(p04Owner, u.ID)
			} else {
				scoped, ok := s.cfg.ObjectStore.(ScopedObjectStore)
				if !ok {
					t.Fatal("owned local scoped store required")
				}
				provider = &p04MultipartPostPut{ObjectStore: s.cfg.ObjectStore, scoped: scoped, after: func() {
					if e := os.Chmod(dir, 0500); e != nil {
						t.Error(e)
					}
				}}
				s.cfg.ObjectStore = provider
				input := []byte("PUBLIC new multipart part")
				_, err = s.PutMultipartPart(context.Background(), p04Owner, u.ID, 1, input, hashBytes(input))
			}
			if err == nil || errors.Is(err, errObjectCommitUnknown) {
				t.Fatal("expected definite metadata failure", err)
			}
			if err = os.Chmod(dir, 0700); err != nil {
				t.Fatal(err)
			}
			view, err := s.GetMultipart(p04Owner, u.ID)
			if err != nil || !reflect.DeepEqual(view, original) {
				t.Fatal("in-memory original changed", view, err)
			}
			after, err := os.ReadFile(s.cfg.StatePath)
			if err != nil || string(before) != string(after) {
				t.Fatal("durable original changed", err)
			}
			if provider != nil {
				if provider.ref == "" {
					t.Fatal("controlled blob was not published")
				}
				if _, err = os.Stat(provider.ref); err != nil {
					t.Fatal("published blob was removed", err)
				}
			}
			if err = s.Close(); err != nil {
				t.Fatal(err)
			}
			reopened, err := New(Config{StatePath: filepath.Join(dir, "state.json"), ObjectDir: filepath.Join(dir, "objects")})
			if err != nil {
				t.Fatal(err)
			}
			defer reopened.Close()
			cold, err := reopened.GetMultipart(p04Owner, u.ID)
			if err != nil || !reflect.DeepEqual(cold, original) {
				t.Fatal("cold original differs", cold, err)
			}
		})
	}
}
