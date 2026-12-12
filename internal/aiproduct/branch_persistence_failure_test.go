package aiproduct

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestBranchPreRenameFailureDoesNotLeakIntoLaterSave(t *testing.T) {
	path := filepath.Join(t.TempDir(), "state.json")
	key := make([]byte, 32)
	s, err := NewStore(path, key)
	if err != nil {
		t.Fatal(err)
	}
	source, err := s.CreateConversation("account", "source")
	if err != nil {
		t.Fatal(err)
	}
	_, err = s.AddMessage("account", source.ID, Message{Role: "user", Content: "original", Status: "complete"})
	if err != nil {
		t.Fatal(err)
	}
	beforeAudits := len(s.state.Audits)
	s.path = filepath.Dir(path)
	branch, err := s.BranchConversation("account", source.ID, "", "branch")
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
	if _, exists := reopened.state.Conversations[branch.ID]; exists {
		t.Fatal("failed branch leaked into a later save")
	}
	if len(reopened.state.Audits) != beforeAudits {
		t.Fatal("failed branch audit leaked into a later save")
	}
	_, messages, err := reopened.Conversation("account", source.ID)
	if err != nil || len(messages) != 1 || messages[0].Content != "original" {
		t.Fatal("source conversation changed")
	}
}

func TestBranchHTTPDistinguishesPersistenceFailure(t *testing.T) {
	for _, stage := range []string{"before-rename", "after-rename"} {
		t.Run(stage, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "state.json")
			store, err := NewStore(path, make([]byte, 32))
			if err != nil {
				t.Fatal(err)
			}
			source, err := store.CreateConversation("account", "source")
			if err != nil {
				t.Fatal(err)
			}
			if stage == "before-rename" {
				store.path = filepath.Dir(path)
			} else {
				store.syncStateDir = func(*os.File) error { return errors.New("private filesystem detail") }
			}
			req := httptest.NewRequest(http.MethodPost, "/api/conversations/"+source.ID+"/branch", strings.NewReader(`{"title":"branch"}`))
			req.SetPathValue("id", source.ID)
			out := httptest.NewRecorder()
			(&Server{store: store}).handleConversationBranch(out, req, ProductSession{Account: "account"})
			if out.Code != http.StatusServiceUnavailable || !strings.Contains(out.Body.String(), "unconfirmed") || strings.Contains(out.Body.String(), "private filesystem detail") {
				t.Fatalf("wrong persistence response: status=%d body=%s", out.Code, out.Body.String())
			}
			reopened, err := NewStore(path, make([]byte, 32))
			if err != nil {
				t.Fatal(err)
			}
			want := 1
			if stage == "after-rename" {
				want = 2 // visible does not prove the failed directory sync was durable
			}
			if len(reopened.state.Conversations) != want {
				t.Fatalf("unexpected readback after %s: got %d conversations, want %d", stage, len(reopened.state.Conversations), want)
			}
		})
	}
	store, err := NewStore(filepath.Join(t.TempDir(), "state.json"), make([]byte, 32))
	if err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest(http.MethodPost, "/api/conversations/missing/branch", strings.NewReader(`{"title":"branch"}`))
	req.SetPathValue("id", "missing")
	out := httptest.NewRecorder()
	(&Server{store: store}).handleConversationBranch(out, req, ProductSession{Account: "account"})
	if out.Code != http.StatusBadRequest {
		t.Fatalf("invalid branch should remain a client error, got %d", out.Code)
	}
}

func TestBranchPostRenameFailureRemainsUncertain(t *testing.T) {
	path := filepath.Join(t.TempDir(), "state.json")
	key := make([]byte, 32)
	s, err := NewStore(path, key)
	if err != nil {
		t.Fatal(err)
	}
	source, err := s.CreateConversation("account", "source")
	if err != nil {
		t.Fatal(err)
	}
	first := errors.New("injected directory sync failure")
	s.syncStateDir = func(*os.File) error { return first }
	branch, err := s.BranchConversation("account", source.ID, "", "branch")
	var uncertain *stateAfterRenameError
	if !errors.Is(err, first) || !errors.As(err, &uncertain) {
		t.Fatalf("expected uncertain error with cause: %v", err)
	}
	if _, ok := s.state.Conversations[branch.ID]; !ok {
		t.Fatal("visible renamed branch incorrectly rolled back")
	}
	reopened, err := NewStore(path, key)
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := reopened.state.Conversations[branch.ID]; !ok {
		t.Fatal("renamed branch not visible on readback")
	}
}
