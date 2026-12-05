package main

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strings"
	"testing"
	"testing/iotest"
)

type wholeBroadcastTestTransport func(*http.Request) (*http.Response, error)

func (f wholeBroadcastTestTransport) RoundTrip(request *http.Request) (*http.Response, error) {
	return f(request)
}

type wholeBroadcastTestBody struct {
	io.Reader
	closed bool
}

func (b *wholeBroadcastTestBody) Close() error {
	b.closed = true
	return nil
}

func TestWholeBroadcastResponseSizeAndReadFailure(t *testing.T) {
	readFailure := errors.New("fixture response read failure")
	for _, tc := range []struct {
		name        string
		logBytes    int
		totalBytes  int
		readerError error
		wantError   string
	}{
		{name: "normal", logBytes: 16},
		{name: "at-limit", totalBytes: maxWholeBroadcastResponseBytes},
		{name: "one-over-limit", totalBytes: maxWholeBroadcastResponseBytes + 1, wantError: "response exceeds"},
		{name: "oversized", logBytes: 2 << 20, wantError: "response exceeds"},
		{name: "read-error", readerError: readFailure, wantError: readFailure.Error()},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var body *wholeBroadcastTestBody
			httpClient := &http.Client{Transport: wholeBroadcastTestTransport(func(request *http.Request) (*http.Response, error) {
				var envelope struct {
					ID json.RawMessage `json:"id"`
				}
				if err := json.NewDecoder(request.Body).Decode(&envelope); err != nil {
					t.Fatal(err)
				}
				prefix := `{"jsonrpc":"2.0","id":` + string(envelope.ID) + `,"result":{"code":0,"log":"`
				const suffix = `","hash":"00"}}`
				logBytes := tc.logBytes
				if tc.totalBytes != 0 {
					logBytes = tc.totalBytes - len(prefix) - len(suffix)
				}
				var source io.Reader = strings.NewReader(prefix + strings.Repeat("a", logBytes) + suffix)
				if tc.readerError != nil {
					source = iotest.ErrReader(tc.readerError)
				}
				body = &wholeBroadcastTestBody{Reader: source}
				return &http.Response{StatusCode: http.StatusOK, Status: "200 OK", Proto: "HTTP/1.1", Header: make(http.Header), Body: body}, nil
			})}
			endpoint, err := url.Parse("http://fixture.invalid")
			if err != nil {
				t.Fatal(err)
			}
			client, err := newWholeBroadcastClient(endpoint, httpClient)
			if err != nil {
				t.Fatal(err)
			}
			var result struct {
				Code *uint32 `json:"code"`
			}
			_, err = client.Call(context.Background(), "broadcast_tx_sync", map[string]any{"tx": []byte("public fixture")}, &result)
			if tc.wantError == "" {
				if err != nil || result.Code == nil || *result.Code != 0 {
					t.Fatalf("normal reply lost: result=%+v err=%v", result, err)
				}
			} else if err == nil || !strings.Contains(err.Error(), tc.wantError) {
				t.Fatalf("error = %v, want %q", err, tc.wantError)
			}
			if body == nil || !body.closed {
				t.Fatal("response body not closed")
			}
		})
	}
}
