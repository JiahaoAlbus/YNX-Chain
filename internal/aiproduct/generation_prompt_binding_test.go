package aiproduct

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"
)

func TestGeneratedRepliesRetainTheirOwnInputAcrossRestart(t *testing.T) {
	gateway := newGatewayFixture(t, true)
	defer gateway.Close()
	store, product := testProduct(t, gateway.URL)
	defer product.Close()
	session := authenticate(t, product.URL, store, newTestIdentity(t))
	raw := authedJSON(t, http.MethodPost, product.URL+"/api/conversations", map[string]any{"title": "prompt binding"}, session, http.StatusCreated)
	var conversation Conversation
	if err := json.Unmarshal(raw, &conversation); err != nil {
		t.Fatal(err)
	}
	for i, prompt := range []string{"first distinct prompt", "second distinct prompt"} {
		id := []string{"binding-generation-1", "binding-generation-2"}[i]
		payload := map[string]any{"generationId": id, "prompt": prompt, "model": "ynx-test-model", "includedContext": []string{"conversation"}, "retryOf": "caller-supplied-unrelated-id"}
		stream := authedJSON(t, http.MethodPost, product.URL+"/api/conversations/"+conversation.ID+"/generate", payload, session, http.StatusOK)
		if !bytes.Contains(stream, []byte("event: done")) {
			t.Fatalf("generation did not complete: %s", stream)
		}
	}
	reopened, err := NewStore(store.path, bytes.Repeat([]byte{9}, 32))
	if err != nil {
		t.Fatal(err)
	}
	_, messages, err := reopened.Conversation(session.Account, conversation.ID)
	if err != nil || len(messages) != 4 {
		t.Fatalf("reopen messages: count=%d err=%v", len(messages), err)
	}
	for i := 0; i < len(messages); i += 2 {
		input, reply := messages[i], messages[i+1]
		if input.Role != "user" || reply.Role != "assistant" || input.ID == "" || reply.InputMessageID != input.ID {
			t.Fatalf("reply did not preserve its actual input: input=%+v reply=%+v", input, reply)
		}
		if reply.InputMessageID == reply.RetryOf {
			t.Fatal("caller-supplied retry reference was mistaken for the original input")
		}
	}
	branch, err := reopened.BranchConversation(session.Account, conversation.ID, messages[1].ID, "first reply branch")
	if err != nil {
		t.Fatal(err)
	}
	_, copied, err := reopened.Conversation(session.Account, branch.ID)
	if err != nil || len(copied) != 2 {
		t.Fatalf("branch messages: count=%d err=%v", len(copied), err)
	}
	if copied[0].ID == messages[0].ID || copied[1].InputMessageID != copied[0].ID {
		t.Fatalf("branch reply did not bind to its copied input: %+v", copied)
	}
}

func TestBranchDoesNotGuessAmbiguousOrMissingPromptBinding(t *testing.T) {
	for _, kind := range []string{"missing", "duplicate", "foreign-reply"} {
		t.Run(kind, func(t *testing.T) {
			store, err := NewStore(filepath.Join(t.TempDir(), "state.json"), make([]byte, 32))
			if err != nil {
				t.Fatal(err)
			}
			conversation, err := store.CreateConversation("test-account", "source")
			if err != nil {
				t.Fatal(err)
			}
			input, err := store.AddMessage("test-account", conversation.ID, Message{Role: "user", Content: "original", Status: "complete"})
			if err != nil {
				t.Fatal(err)
			}
			ref := "not-in-this-conversation"
			if kind == "duplicate" || kind == "foreign-reply" {
				ref = input.ID
			}
			replyConversation := conversation.ID
			if kind == "foreign-reply" {
				other, err := store.CreateConversation("test-account", "other")
				if err != nil {
					t.Fatal(err)
				}
				replyConversation = other.ID
			}
			_, err = store.AddMessage("test-account", replyConversation, Message{Role: "assistant", Content: "answer", Status: "complete", InputMessageID: ref})
			if err != nil {
				t.Fatal(err)
			}
			if kind == "foreign-reply" {
				store.mu.Lock()
				store.state.Messages[conversation.ID] = append(store.state.Messages[conversation.ID], store.state.Messages[replyConversation][0])
				store.mu.Unlock()
			}
			if kind == "duplicate" {
				// Duplicate an encrypted source record to model ambiguous restored
				// data. Both occurrences retain the original authenticated ID.
				store.mu.Lock()
				store.state.Messages[conversation.ID] = append(store.state.Messages[conversation.ID], store.state.Messages[conversation.ID][0])
				store.mu.Unlock()
			}
			branch, err := store.BranchConversation("test-account", conversation.ID, "", "branch")
			if err != nil {
				t.Fatal(err)
			}
			_, messages, err := store.Conversation("test-account", branch.ID)
			if err != nil {
				t.Fatal(err)
			}
			if messages[1].Role != "assistant" || messages[1].InputMessageID != "" {
				t.Fatalf("branch guessed an uncertain input: %+v", messages[1])
			}
		})
	}
}

func TestConcurrentOutOfOrderRepliesRetainTheirOwnInput(t *testing.T) {
	firstEntered := make(chan struct{})
	secondDone := make(chan struct{})
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/health" {
			_ = json.NewEncoder(w).Encode(map[string]any{"ok": true, "model": "ynx-test-model", "providerConfigured": true, "upstreamOk": true})
			return
		}
		if r.URL.Path != "/ai/stream" || r.Header.Get("X-YNX-AI-Key") != testGatewayKey {
			http.Error(w, "unexpected request", http.StatusBadRequest)
			return
		}
		var in struct {
			Prompt string `json:"prompt"`
		}
		if json.NewDecoder(r.Body).Decode(&in) != nil {
			http.Error(w, "invalid request", http.StatusBadRequest)
			return
		}
		if in.Prompt == "first" {
			close(firstEntered)
			select {
			case <-secondDone:
			case <-r.Context().Done():
				return
			}
		}
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = fmt.Fprintf(w, "event: metadata\ndata: {\"requestId\":\"test-%s\"}\n\nevent: token\ndata: {\"text\":\"answer-%s\"}\n\nevent: done\ndata: {}\n\n", in.Prompt, in.Prompt)
	}))
	defer gateway.Close()
	store, product := testProduct(t, gateway.URL)
	defer product.Close()
	session := authenticate(t, product.URL, store, newTestIdentity(t))
	raw := authedJSON(t, http.MethodPost, product.URL+"/api/conversations", map[string]any{"title": "concurrent binding"}, session, http.StatusCreated)
	var conversation Conversation
	if err := json.Unmarshal(raw, &conversation); err != nil {
		t.Fatal(err)
	}
	request := func(id, prompt string) error {
		body, _ := json.Marshal(map[string]any{"generationId": id, "prompt": prompt, "model": "ynx-test-model", "includedContext": []string{"conversation"}})
		req, err := http.NewRequest(http.MethodPost, product.URL+"/api/conversations/"+conversation.ID+"/generate", bytes.NewReader(body))
		if err != nil {
			return err
		}
		req.Header.Set("Authorization", "Bearer "+session.Token)
		req.Header.Set("X-YNX-Device-ID", session.DeviceID)
		req.Header.Set("Content-Type", "application/json")
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			return err
		}
		defer resp.Body.Close()
		data, err := io.ReadAll(resp.Body)
		if err != nil {
			return err
		}
		if resp.StatusCode != http.StatusOK || !bytes.Contains(data, []byte("event: done")) {
			return fmt.Errorf("generation failed: status=%d", resp.StatusCode)
		}
		return nil
	}
	firstResult := make(chan error, 1)
	go func() { firstResult <- request("concurrent-1", "first") }()
	select {
	case <-firstEntered:
	case <-time.After(time.Second):
		t.Fatal("first generation did not reach gateway")
	}
	// The first gateway response stays blocked until the second request has
	// returned its persisted completion event, forcing out-of-order replies.
	if err := request("concurrent-2", "second"); err != nil {
		close(secondDone)
		t.Fatal(err)
	}
	close(secondDone)
	if err := <-firstResult; err != nil {
		t.Fatal(err)
	}
	_, messages, err := store.Conversation(session.Account, conversation.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(messages) != 4 || messages[2].Content != "answer-second" || messages[3].Content != "answer-first" {
		t.Fatalf("test did not exercise out-of-order replies: %+v", messages)
	}
	inputs := make(map[string]string)
	for _, m := range messages {
		if m.Role == "user" {
			inputs[m.ID] = m.Content
		}
	}
	replies := 0
	for _, m := range messages {
		if m.Role == "assistant" {
			replies++
			if prompt := inputs[m.InputMessageID]; prompt == "" || m.Content != "answer-"+prompt {
				t.Fatalf("reply bound to wrong input: %+v", m)
			}
		}
	}
	if replies != 2 {
		t.Fatalf("expected two replies, got %d", replies)
	}
}
