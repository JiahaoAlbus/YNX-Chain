package aiproduct

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// A failure before rename must not leak an unacknowledged policy into an
// unrelated later save. The real state and all fault injection stay in TempDir.
func TestPolicyPreRenameFailureDoesNotLeakIntoLaterSave(t *testing.T) {
	path := filepath.Join(t.TempDir(), "state.json")
	key := make([]byte, 32)
	s, err := NewStore(path, key)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Date(2026, 1, 31, 0, 0, 0, 0, time.UTC)
	s.now = func() time.Time { return now }
	s.state.Conversations["test-conversation"] = Conversation{ID: "test-conversation", Account: "test-account", RetentionDays: 30, UpdatedAt: now.Add(-10 * 24 * time.Hour)}
	s.state.Messages["test-conversation"] = []storedMessage{{}}
	s.state.Conversations["other-conversation"] = Conversation{ID: "other-conversation", Account: "other-account", RetentionDays: 7, UpdatedAt: now.Add(-10 * 24 * time.Hour)}
	s.state.Messages["other-conversation"] = []storedMessage{{}}
	if err := s.saveLocked(); err != nil {
		t.Fatal(err)
	}
	s.path = filepath.Dir(path) // rename to an existing directory must fail
	_, err = s.SetPolicy("test-account", DataPolicy{RetentionDays: 7, SaveEncryptedBody: true, AllowedContextTypes: []string{"conversation"}})
	if err == nil {
		t.Fatal("expected rename failure")
	}
	s.path = path
	s.mu.Lock()
	err = s.saveLocked()
	s.mu.Unlock()
	if err != nil {
		t.Fatal(err)
	}
	reopened, err := NewStore(path, key)
	if err != nil {
		t.Fatal(err)
	}
	if p := reopened.Policy("test-account"); p.RetentionDays != 30 {
		t.Fatalf("failed write leaked into later save: retentionDays=%d", p.RetentionDays)
	}
	if _, ok := reopened.state.Conversations["test-conversation"]; !ok || len(reopened.state.Messages["test-conversation"]) != 1 {
		t.Fatal("failed policy write purged the original conversation or messages")
	}
	if _, ok := reopened.state.Conversations["other-conversation"]; !ok || len(reopened.state.Messages["other-conversation"]) != 1 || len(reopened.state.Audits) != 0 {
		t.Fatal("failed policy write leaked a cross-account purge or audit")
	}
}

func TestPolicyHTTPDistinguishesPersistenceFailure(t *testing.T) {
	for _, stage := range []string{"before-rename", "after-rename"} {
		t.Run(stage, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "state.json")
			store, err := NewStore(path, make([]byte, 32))
			if err != nil {
				t.Fatal(err)
			}
			if stage == "before-rename" {
				store.path = filepath.Dir(path)
			} else {
				store.syncStateDir = func(*os.File) error { return errors.New("private filesystem detail") }
			}
			server := &Server{store: store}
			req := httptest.NewRequest(http.MethodPut, "/api/privacy", strings.NewReader(`{"retentionDays":7,"saveEncryptedBody":true,"allowedContextTypes":["conversation"]}`))
			out := httptest.NewRecorder()
			server.handlePrivacyPut(out, req, ProductSession{Account: "test-account"})
			if out.Code != http.StatusServiceUnavailable || !strings.Contains(out.Body.String(), "unconfirmed") || strings.Contains(out.Body.String(), "private filesystem detail") {
				t.Fatalf("wrong persistence response: status=%d body=%s", out.Code, out.Body.String())
			}
		})
	}
	store, err := NewStore(filepath.Join(t.TempDir(), "state.json"), make([]byte, 32))
	if err != nil {
		t.Fatal(err)
	}
	out := httptest.NewRecorder()
	(&Server{store: store}).handlePrivacyPut(out, httptest.NewRequest(http.MethodPut, "/api/privacy", strings.NewReader(`{"retentionDays":0}`)), ProductSession{Account: "test-account"})
	if out.Code != http.StatusBadRequest {
		t.Fatalf("invalid policy should remain a client error, got %d", out.Code)
	}
}

func TestPolicyPostRenameFailureRemainsUncertain(t *testing.T) {
	path := filepath.Join(t.TempDir(), "state.json")
	key := make([]byte, 32)
	s, err := NewStore(path, key)
	if err != nil {
		t.Fatal(err)
	}
	first := errors.New("injected directory sync failure")
	s.syncStateDir = func(*os.File) error { return first }
	_, err = s.SetPolicy("test-account", DataPolicy{RetentionDays: 7, SaveEncryptedBody: true, AllowedContextTypes: []string{"conversation"}})
	var uncertain *stateAfterRenameError
	if !errors.Is(err, first) || !errors.As(err, &uncertain) {
		t.Fatalf("expected post-rename uncertain error preserving cause, got %v", err)
	}
	// Rename was observed; neither memory nor disk may be treated as the old
	// confirmed policy merely because the directory sync failed.
	if p := s.Policy("test-account"); p.RetentionDays != 7 {
		t.Fatalf("in-memory outcome incorrectly rolled back: %+v", p)
	}
	reopened, err := NewStore(path, key)
	if err != nil {
		t.Fatal(err)
	}
	if p := reopened.Policy("test-account"); p.RetentionDays != 7 {
		t.Fatalf("renamed state not visible on readback: %+v", p)
	}
	// A later save can persist that visible state; this observation does not
	// prove that the original operation's directory sync had succeeded.
	s.syncStateDir = nil
	s.mu.Lock()
	err = s.saveLocked()
	s.mu.Unlock()
	if err != nil {
		t.Fatal(err)
	}
	reopened, err = NewStore(path, key)
	if err != nil {
		t.Fatal(err)
	}
	if p := reopened.Policy("test-account"); p.RetentionDays != 7 {
		t.Fatalf("later save changed the visible renamed state: %+v", p)
	}
}
