package aiproduct

import (
	"strings"
	"testing"
)

func TestConsumeProviderSSEHandlesCRLFAndPartialFinalFrame(t *testing.T) {
	stream := ": keepalive\r\nevent: metadata\r\ndata: {\"requestId\":\"request-1\"}\r\n\r\nevent: token\r\ndata: {\"text\":\"hello\"}\r\n\r\nevent: done\r\ndata: {}"
	var tokens strings.Builder
	result, err := consumeProviderSSE(strings.NewReader(stream), "conversation-1", "", func(token string) { tokens.WriteString(token) })
	if err != nil || result.RequestID != "request-1" || tokens.String() != "hello" {
		t.Fatalf("unexpected provider stream result=%+v tokens=%q err=%v", result, tokens.String(), err)
	}
}

func TestConsumeProviderSSEAcceptsMatchingTerminalRequest(t *testing.T) {
	stream := "event: metadata\ndata: {\"requestId\":\"request-1\",\"sessionId\":\"conversation-1\"}\n\nevent: token\ndata: {\"text\":\"hello\"}\n\nevent: done\ndata: {\"requestId\":\"request-1\"}\n\n"
	result, err := consumeProviderSSE(strings.NewReader(stream), "conversation-1", "request-1", func(string) {})
	if err != nil || result.RequestID != "request-1" {
		t.Fatalf("matching terminal rejected: %+v %v", result, err)
	}
}

func TestConsumeProviderSSERejectsUntruthfulTerminalStates(t *testing.T) {
	tests := map[string]string{
		"malformed token":               "event: metadata\ndata: {\"requestId\":\"request-1\"}\n\nevent: token\ndata: nope\n\nevent: done\ndata: {}\n\n",
		"missing done":                  "event: metadata\ndata: {\"requestId\":\"request-1\"}\n\nevent: token\ndata: {\"text\":\"partial\"}\n\n",
		"post terminal":                 "event: metadata\ndata: {\"requestId\":\"request-1\"}\n\nevent: done\ndata: {}\n\nevent: token\ndata: {\"text\":\"false success\"}\n\n",
		"provider error":                "event: metadata\ndata: {\"requestId\":\"request-1\"}\n\nevent: error\ndata: {\"error\":\"quota\"}\n\n",
		"duplicate metadata":            "event: metadata\ndata: {\"requestId\":\"request-1\"}\n\nevent: metadata\ndata: {\"requestId\":\"request-2\"}\n\nevent: token\ndata: {\"text\":\"answer\"}\n\nevent: done\ndata: {}\n\n",
		"token before metadata":         "event: token\ndata: {\"text\":\"answer\"}\n\nevent: metadata\ndata: {\"requestId\":\"request-1\"}\n\nevent: done\ndata: {}\n\n",
		"mismatched terminal request":   "event: metadata\ndata: {\"requestId\":\"request-1\"}\n\nevent: token\ndata: {\"text\":\"answer\"}\n\nevent: done\ndata: {\"requestId\":\"request-2\"}\n\n",
		"invalid terminal request type": "event: metadata\ndata: {\"requestId\":\"request-1\"}\n\nevent: done\ndata: {\"requestId\":123}\n\n",
		"null session":                  "event: metadata\ndata: {\"requestId\":\"request-1\",\"sessionId\":null}\n\nevent: done\ndata: {}\n\n",
		"wrong session":                 "event: metadata\ndata: {\"requestId\":\"request-1\",\"sessionId\":\"wrong\"}\n\nevent: done\ndata: {}\n\n",
		"terminal null":                 "event: metadata\ndata: {\"requestId\":\"request-1\"}\n\nevent: token\ndata: {\"text\":\"answer\"}\n\nevent: done\ndata: null\n\n",
		"terminal string":               "event: metadata\ndata: {\"requestId\":\"request-1\"}\n\nevent: token\ndata: {\"text\":\"answer\"}\n\nevent: done\ndata: \"unconfirmed\"\n\n",
		"terminal array":                "event: metadata\ndata: {\"requestId\":\"request-1\"}\n\nevent: token\ndata: {\"text\":\"answer\"}\n\nevent: done\ndata: []\n\n",
	}
	for name, stream := range tests {
		t.Run(name, func(t *testing.T) {
			if _, err := consumeProviderSSE(strings.NewReader(stream), "conversation-1", "", func(string) {}); err == nil {
				t.Fatal("invalid provider stream was accepted")
			}
		})
	}
}
