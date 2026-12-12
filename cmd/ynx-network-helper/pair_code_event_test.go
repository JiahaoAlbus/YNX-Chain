package main

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// The actual helper, not a page message, reports irreversible consumption.
// Its event is presentation only: it conveys no code, ticket or grant.
func TestNetworkPairCodeConsumptionEvent(t *testing.T) {
	h, server := fixture(t, "https://rpc.example")
	var events bytes.Buffer
	h.pairCodeEvents = &events
	_, challenge := call(t, server, "/api/pair/challenge", server.URL, "", nil)
	bad := map[string]any{"challenge": challenge["challenge"], "code": "wrong-code"}
	if status, _ := call(t, server, "/api/pair", server.URL, "", bad); status != 403 || events.Len() != 0 {
		t.Fatal("a refused approval consumed or announced the code", status, events.String())
	}
	ticket := pair(t, server)
	if events.String() != pairCodeConsumedLine || strings.Contains(events.String(), ticket) || strings.Contains(events.String(), "operator-code") {
		t.Fatal("consumption event is not the single fixed non-secret line", events.String())
	}
	if status, reply := call(t, server, "/api/status", server.URL, ticket, nil); status != 200 || reply["paired"] != true || reply["callerOsIdentityVerified"] != false {
		t.Fatal("presentation event changed actual session scope", status, reply)
	}
	if status, _ := call(t, server, "/api/revoke", server.URL, ticket, nil); status != 200 {
		t.Fatal(status)
	}
	if status, _ := call(t, server, "/api/pair/challenge", server.URL, "", nil); status != 403 || events.String() != pairCodeConsumedLine {
		t.Fatal("revocation restored or re-announced the used code", status, events.String())
	}
}

func TestNetworkPairCodeExhaustedEvent(t *testing.T) {
	h, server := fixture(t, "https://rpc.example")
	var events bytes.Buffer
	h.pairCodeEvents = &events
	for attempt := 1; attempt <= 5; attempt++ {
		status, challenge := call(t, server, "/api/pair/challenge", server.URL, "", nil)
		if status != 200 {
			t.Fatal("original challenge unavailable early", attempt, status)
		}
		status, _ = call(t, server, "/api/pair", server.URL, "", map[string]any{"challenge": challenge["challenge"], "code": "wrong-code"})
		if status != 403 {
			t.Fatal("wrong code was accepted", attempt, status)
		}
		if attempt < 5 && events.Len() != 0 {
			t.Fatal("remaining original code was hidden early", attempt)
		}
	}
	if events.String() != pairCodeUnavailableLine {
		t.Fatal("exhausted code was not announced exactly once as unavailable", events.String())
	}
	if status, _ := call(t, server, "/api/pair/challenge", server.URL, "", nil); status != 403 || events.String() != pairCodeUnavailableLine {
		t.Fatal("exhausted state was renewed/re-announced", status, events.String())
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.attempts != 5 || h.bootCode != "operator-code" || h.ticket != "" {
		t.Fatal("presentation event changed the original refusal/account state")
	}
}

type pairEventBrokenWriter struct{}

func (pairEventBrokenWriter) Write([]byte) (int, error) { return 0, io.ErrClosedPipe }

type pairEventLostReply struct{ header http.Header }

func (w pairEventLostReply) Header() http.Header       { return w.header }
func (w pairEventLostReply) WriteHeader(int)           {}
func (w pairEventLostReply) Write([]byte) (int, error) { return 0, io.ErrClosedPipe }

func TestNetworkPairCodeConsumptionSurvivesLostPresentation(t *testing.T) {
	for _, lost := range []string{"http-reply", "event-pipe"} {
		t.Run(lost, func(t *testing.T) {
			h, server := fixture(t, "https://rpc.example")
			var events bytes.Buffer
			h.pairCodeEvents = &events
			if lost == "event-pipe" {
				h.pairCodeEvents = pairEventBrokenWriter{}
			}
			_, challenge := call(t, server, "/api/pair/challenge", server.URL, "", nil)
			body, _ := json.Marshal(map[string]any{"challenge": challenge["challenge"], "code": "operator-code"})
			request := httptest.NewRequest(http.MethodPost, server.URL+"/api/pair", bytes.NewReader(body))
			request.RemoteAddr = "127.0.0.1:49152"
			request.Header.Set("Content-Type", "application/json")
			request.Header.Set("Origin", server.URL)
			var writer http.ResponseWriter = httptest.NewRecorder()
			if lost == "http-reply" {
				writer = pairEventLostReply{make(http.Header)}
			}
			h.ServeHTTP(writer, request)
			h.mu.Lock()
			consumed, ticket := h.bootCode == "", h.ticket
			h.mu.Unlock()
			if !consumed || ticket == "" {
				t.Fatal("lost presentation rolled back actual consumption")
			}
			if lost == "http-reply" && events.String() != pairCodeConsumedLine {
				t.Fatal("lost HTTP acknowledgement suppressed original helper event")
			}
			if status, _ := call(t, server, "/api/pair/challenge", server.URL, "", nil); status != 403 {
				t.Fatal("lost acknowledgement made the original code reusable", status)
			}
			if status, _ := call(t, server, "/api/revoke", server.URL, ticket, nil); status != 200 {
				t.Fatal("original ticket cannot be reconciled/revoked", status)
			}
		})
	}
}
