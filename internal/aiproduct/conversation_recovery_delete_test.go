package aiproduct

import (
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
)

func TestDeleteConversationPreservesUnresolvedTaskRecovery(t *testing.T) {
	for _, kind := range []string{"tool", "run", "original-operation"} {
		t.Run(kind, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "state.json")
			key := make([]byte, 32)
			s, err := NewStore(path, key)
			if err != nil {
				t.Fatal(err)
			}
			c, err := s.CreateConversation("account", "history")
			if err != nil {
				t.Fatal(err)
			}
			task, err := s.CreateTask("account", c.ID, "holder")
			if err != nil {
				t.Fatal(err)
			}
			s.mu.Lock()
			if s.state.TaskRuns == nil {
				s.state.TaskRuns = make(map[string]taskModelRun)
			}
			if s.state.TaskActionOutcomes == nil {
				s.state.TaskActionOutcomes = make(map[string]storedTaskActionOutcome)
			}
			switch kind {
			case "tool":
				s.state.Actions["step"] = ActionRecord{ID: "step", Account: "account", Status: "UNKNOWN", ToolStep: &ToolStepBinding{TaskID: task.ID, OperationID: "original-op"}}
			case "run":
				s.state.TaskRuns["run"] = taskModelRun{ID: "run", TaskID: task.ID, Account: "account", Holder: "holder", Status: "UNKNOWN"}
			case "original-operation":
				s.state.TaskActionOutcomes["op"] = storedTaskActionOutcome{View: TaskActionOutcomeView{ConversationID: c.ID, TaskID: task.ID, State: "PENDING"}}
			}
			err = s.saveLocked()
			s.mu.Unlock()
			if err != nil {
				t.Fatal(err)
			}
			req := httptest.NewRequest(http.MethodDelete, "/api/conversations/"+c.ID+"?confirm=delete", nil)
			req.SetPathValue("id", c.ID)
			out := httptest.NewRecorder()
			(&Server{store: s}).handleConversationDelete(out, req, ProductSession{Account: "account"})
			if out.Code != http.StatusConflict || !strings.Contains(out.Body.String(), "unconfirmed") {
				t.Fatalf("delete should preserve recovery: %d %s", out.Code, out.Body.String())
			}
			reopened, err := NewStore(path, key)
			if err != nil {
				t.Fatal(err)
			}
			if _, err = reopened.ReadTaskProjection("account", task.ID, 0); err != nil {
				t.Fatalf("original task recovery lost: %v", err)
			}
		})
	}
}

func TestDeleteConversationIgnoresOtherConversationsAndResolvedTasks(t *testing.T) {
	s, err := NewStore(filepath.Join(t.TempDir(), "state.json"), make([]byte, 32))
	if err != nil {
		t.Fatal(err)
	}
	a, err := s.CreateConversation("account", "first")
	if err != nil {
		t.Fatal(err)
	}
	b, err := s.CreateConversation("account", "second")
	if err != nil {
		t.Fatal(err)
	}
	resolved, err := s.CreateTask("account", a.ID, "holder")
	if err != nil {
		t.Fatal(err)
	}
	other, err := s.CreateTask("account", b.ID, "holder")
	if err != nil {
		t.Fatal(err)
	}
	s.mu.Lock()
	s.state.TaskRuns = map[string]taskModelRun{"resolved": {ID: "resolved", TaskID: resolved.ID, Account: "account", Status: "COMPLETED"}}
	s.state.Actions["other-step"] = ActionRecord{ID: "other-step", Account: "account", Status: "UNKNOWN", ToolStep: &ToolStepBinding{TaskID: other.ID}}
	err = s.saveLocked()
	s.mu.Unlock()
	if err != nil {
		t.Fatal(err)
	}
	if err = s.DeleteConversation("account", a.ID); err != nil {
		t.Fatalf("resolved/other task blocked deletion: %v", err)
	}
	if _, err = s.ReadTaskProjection("account", other.ID, 0); err != nil {
		t.Fatalf("other task affected: %v", err)
	}
}
