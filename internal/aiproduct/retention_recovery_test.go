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

func TestRetentionAndAccountDeletionPreserveUnresolvedRecovery(t *testing.T) {
	path := filepath.Join(t.TempDir(), "state.json")
	key := make([]byte, 32)
	s, err := NewStore(path, key)
	if err != nil {
		t.Fatal(err)
	}
	old, err := s.CreateConversation("account-a", "pending task")
	if err != nil {
		t.Fatal(err)
	}
	ordinary, err := s.CreateConversation("account-b", "ordinary old")
	if err != nil {
		t.Fatal(err)
	}
	task, err := s.CreateTask("account-a", old.ID, "holder")
	if err != nil {
		t.Fatal(err)
	}
	s.mu.Lock()
	s.state.Actions["original-step"] = ActionRecord{ID: "original-step", Account: "account-a", Status: "UNKNOWN", ToolStep: &ToolStepBinding{TaskID: task.ID, OperationID: "original-operation"}}
	for _, id := range []string{old.ID, ordinary.ID} {
		c := s.state.Conversations[id]
		c.UpdatedAt = time.Now().Add(-60 * 24 * time.Hour)
		s.state.Conversations[id] = c
	}
	err = s.saveLocked()
	s.mu.Unlock()
	if err != nil {
		t.Fatal(err)
	}
	list := s.ListConversations("account-a", false)
	if len(list) != 1 || !list[0].RetentionDeferred {
		t.Fatalf("retention delay not visible: %+v", list)
	}
	visible, _, err := s.Conversation("account-a", old.ID)
	if err != nil || !visible.RetentionDeferred {
		t.Fatalf("conversation does not disclose retention delay: %+v %v", visible, err)
	}
	search, err := s.SearchConversations("account-a", "pending", false)
	if err != nil || len(search) != 1 || !search[0].RetentionDeferred {
		t.Fatalf("search does not disclose retention delay: %+v %v", search, err)
	}
	if _, err = s.ReadTaskProjection("account-a", task.ID, 0); err != nil {
		t.Fatalf("retention removed original task recovery: %v", err)
	}
	if _, _, err = s.Conversation("account-b", ordinary.ID); err == nil {
		t.Fatal("unrelated expired conversation was not purged")
	}
	policyReq := httptest.NewRequest(http.MethodPut, "/api/privacy", strings.NewReader(`{"retentionDays":1,"saveEncryptedBody":true,"allowedContextTypes":["conversation"]}`))
	policyOut := httptest.NewRecorder()
	(&Server{store: s}).handlePrivacyPut(policyOut, policyReq, ProductSession{Account: "account-a"})
	if policyOut.Code != http.StatusConflict || s.Policy("account-a").RetentionDays != 30 {
		t.Fatalf("retention change should be explicitly rejected: %d %s", policyOut.Code, policyOut.Body.String())
	}
	// Independent privacy controls must remain usable while the already-due
	// retention cleanup is explicitly deferred.
	policy := s.Policy("account-a")
	policy.SaveEncryptedBody = false
	if _, err = s.SetPolicy("account-a", policy); err != nil {
		t.Fatalf("independent privacy update blocked: %v", err)
	}
	if _, err = s.ReadTaskProjection("account-a", task.ID, 0); err != nil {
		t.Fatalf("privacy update lost recovery: %v", err)
	}
	before := len(s.state.Audits)
	if err = s.DeleteAccount("account-a"); !errors.Is(err, errTaskEffectUnresolved) {
		t.Fatalf("unresolved account deletion should be rejected: %v", err)
	}
	if len(s.state.Audits) != before {
		t.Fatal("rejected account deletion changed audit")
	}
	if _, err = s.ReadTaskProjection("account-a", task.ID, 0); err != nil {
		t.Fatalf("deletion removed recovery: %v", err)
	}
	if err = s.saveLocked(); err != nil {
		t.Fatal(err)
	}
	reopened, err := NewStore(path, key)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = reopened.ReadTaskProjection("account-a", task.ID, 0); err != nil {
		t.Fatalf("restart lost original recovery: %v", err)
	}
	req := httptest.NewRequest(http.MethodDelete, "/api/privacy/data?confirm=delete-all", nil)
	out := httptest.NewRecorder()
	(&Server{store: reopened}).handleDataDelete(out, req, ProductSession{Account: "account-a"})
	if out.Code != http.StatusConflict {
		t.Fatalf("expected clear conflict, got %d %s", out.Code, out.Body.String())
	}
	// Simulate settlement only to verify that the user's deletion intent can
	// proceed afterwards; this test does not claim an external outcome.
	reopened.mu.Lock()
	record := reopened.state.Actions["original-step"]
	record.Status = "CANCELLED"
	reopened.state.Actions["original-step"] = record
	err = reopened.saveLocked()
	reopened.mu.Unlock()
	if err != nil {
		t.Fatal(err)
	}
	_ = reopened.ListConversations("account-a", false)
	if _, _, err = reopened.Conversation("account-a", old.ID); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("retention did not resume after simulated settlement: %v", err)
	}
	if err = reopened.DeleteAccount("account-a"); err != nil {
		t.Fatalf("settled operation should not block deletion: %v", err)
	}
}

func TestAccountDeletionPreservesOrphanUnknownOperation(t *testing.T) {
	for _, kind := range []string{"action", "run", "original", "webdav"} {
		t.Run(kind, func(t *testing.T) {
			s, err := NewStore(filepath.Join(t.TempDir(), "state.json"), make([]byte, 32))
			if err != nil {
				t.Fatal(err)
			}
			s.mu.Lock()
			switch kind {
			case "action":
				s.state.Actions["orphan"] = ActionRecord{ID: "orphan", Account: "account-a", Status: "UNKNOWN", ToolStep: &ToolStepBinding{TaskID: "missing-task", OperationID: "original-operation"}}
			case "run":
				s.state.TaskRuns = map[string]taskModelRun{"orphan": {ID: "orphan", TaskID: "missing-task", Account: "account-a", Status: "UNKNOWN"}}
			case "original":
				s.state.TaskActionOutcomes = map[string]storedTaskActionOutcome{"orphan": {View: TaskActionOutcomeView{Principal: TaskStorePrincipal{Account: "account-a"}, State: "PENDING"}}}
			case "webdav":
				s.state.WebDAVDeliveries = map[string]storedTaskWebDAVDelivery{"orphan": {Account: "account-a", TaskID: "missing-task"}}
			}
			err = s.saveLocked()
			s.mu.Unlock()
			if err != nil {
				t.Fatal(err)
			}
			if err = s.DeleteAccount("account-b"); err != nil {
				t.Fatalf("other account was blocked: %v", err)
			}
			if err = s.DeleteAccount("account-a"); !errors.Is(err, errTaskEffectUnresolved) {
				t.Fatalf("orphan original operation lost: %v", err)
			}
		})
	}
}
