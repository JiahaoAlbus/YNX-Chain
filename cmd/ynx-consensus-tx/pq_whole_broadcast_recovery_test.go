package main

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"testing/iotest"
	"time"

	cmttypes "github.com/cometbft/cometbft/types"
)

func TestWholeBroadcastPersistsOutcomeAndColdRead(t *testing.T) {
	// The research-only fixture contains public wire bytes, not signing keys.
	fixtureBytes, err := os.ReadFile("../../internal/ynxbatch/testdata/js-interop.json")
	if err != nil {
		t.Fatal(err)
	}
	var fixture struct {
		Whole string `json:"whole"`
	}
	if err := json.Unmarshal(fixtureBytes, &fixture); err != nil {
		t.Fatal(err)
	}
	wire, err := base64.StdEncoding.DecodeString(fixture.Whole)
	if err != nil {
		t.Fatal(err)
	}
	binary := wholeAttemptTestBinary(t)
	for _, tc := range []struct {
		name, status, wantError string
	}{
		{"accepted", "checktx_accepted", ""},
		{"oversized", "unknown", "response exceeds"},
		{"read-error", "unknown", "fixture read failure"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			directory := t.TempDir()
			wirePath := filepath.Join(t.TempDir(), "public-whole.wire")
			if err := os.WriteFile(wirePath, wire, 0600); err != nil {
				t.Fatal(err)
			}
			original, payload, attemptPath, err := originalWholeAttempt(wirePath, directory)
			if err != nil {
				t.Fatal(err)
			}
			root, err := os.OpenRoot(directory)
			if err != nil {
				t.Fatal(err)
			}
			name := filepath.Base(attemptPath)
			var calls int
			httpClient := &http.Client{Transport: wholeBroadcastTestTransport(func(request *http.Request) (*http.Response, error) {
				calls++
				var reservation pqWholeAttempt
				raw, err := os.ReadFile(filepath.Join(directory, name))
				if err != nil || json.Unmarshal(raw, &reservation) != nil || reservation.Status != "unknown" || reservation.AttemptID == "" {
					t.Fatalf("missing durable reservation before broadcast: %s %v", raw, err)
				}
				var requestBody struct {
					ID     json.RawMessage `json:"id"`
					Method string          `json:"method"`
					Params struct {
						Tx []byte `json:"tx"`
					} `json:"params"`
				}
				if err := json.NewDecoder(request.Body).Decode(&requestBody); err != nil || requestBody.Method != "broadcast_tx_sync" || !bytes.Equal(requestBody.Params.Tx, payload) {
					t.Fatalf("unexpected request: %+v %v", requestBody, err)
				}
				log := "accepted fixture"
				if tc.name == "oversized" {
					log = strings.Repeat("a", maxWholeBroadcastResponseBytes)
				}
				response, err := json.Marshal(map[string]any{
					"jsonrpc": "2.0", "id": requestBody.ID,
					"result": map[string]any{"code": 0, "hash": strings.ToUpper(hex.EncodeToString(cmttypes.Tx(payload).Hash())), "log": log},
				})
				if err != nil {
					t.Fatal(err)
				}
				var source io.Reader = bytes.NewReader(response)
				if tc.name == "read-error" {
					source = iotest.ErrReader(errors.New("fixture read failure"))
				}
				return &http.Response{StatusCode: http.StatusOK, Status: "200 OK", Proto: "HTTP/1.1", Header: make(http.Header), Body: io.NopCloser(source)}, nil
			})}
			endpoint, err := url.Parse("http://fixture.invalid")
			if err != nil {
				t.Fatal(err)
			}
			client, err := newWholeBroadcastClient(endpoint, httpClient)
			if err != nil {
				t.Fatal(err)
			}
			var output bytes.Buffer
			err = submitOriginalWhole(context.Background(), client, root, name, original, payload, &output)
			if (tc.wantError == "" && err != nil) || (tc.wantError != "" && (err == nil || !strings.Contains(err.Error(), tc.wantError))) {
				t.Fatalf("submit result = %v, want error containing %q", err, tc.wantError)
			}
			var first pqWholeAttempt
			if err := json.Unmarshal(output.Bytes(), &first); err != nil || first.Status != tc.status || first.ABCITransactionHash != original.ABCITransactionHash {
				t.Fatalf("unexpected output: %s %v", output.Bytes(), err)
			}
			if tc.wantError != "" && (first.CheckTxCode != nil || first.CheckTxLog != "" || !strings.Contains(first.Error, tc.wantError)) {
				t.Fatalf("UNKNOWN lost failure cause: %+v", first)
			}
			initial, err := os.ReadFile(filepath.Join(directory, name))
			if err != nil {
				t.Fatal(err)
			}
			outcome, err := os.ReadFile(filepath.Join(directory, wholeAttemptOutcomeName(name)))
			if err != nil {
				t.Fatal(err)
			}
			if err := root.Close(); err != nil {
				t.Fatal(err)
			}

			root, err = os.OpenRoot(directory)
			if err != nil {
				t.Fatal(err)
			}
			defer root.Close()
			recovered, err := readWholeAttempt(root, name, original)
			if err != nil || !reflect.DeepEqual(recovered, first) {
				t.Fatalf("cold read changed outcome: %+v vs %+v: %v", recovered, first, err)
			}
			ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			defer cancel()
			command := exec.CommandContext(ctx, binary, "read-pq-whole-attempt", "-wire", wirePath, "-attempt-dir", directory)
			var diagnostics bytes.Buffer
			command.Stderr = &diagnostics
			readback, err := command.Output()
			if err != nil || !bytes.Equal(output.Bytes(), readback) {
				t.Fatalf("CLI cold read differs: stdout=%s stderr=%s err=%v", readback, diagnostics.String(), err)
			}
			var repeated bytes.Buffer
			repeatErr := submitOriginalWhole(context.Background(), client, root, name, original, payload, &repeated)
			if (tc.wantError == "" && repeatErr != nil) || (tc.wantError != "" && repeatErr == nil) || !bytes.Equal(output.Bytes(), repeated.Bytes()) || calls != 1 {
				t.Fatalf("repeat changed result or retried broadcast: calls=%d err=%v", calls, repeatErr)
			}
			initialAfter, err := os.ReadFile(filepath.Join(directory, name))
			if err != nil || !bytes.Equal(initial, initialAfter) {
				t.Fatal("initial record changed")
			}
			outcomeAfter, err := os.ReadFile(filepath.Join(directory, wholeAttemptOutcomeName(name)))
			if err != nil || !bytes.Equal(outcome, outcomeAfter) {
				t.Fatal("outcome record changed")
			}
			wireAfter, err := os.ReadFile(wirePath)
			if err != nil || !bytes.Equal(wire, wireAfter) {
				t.Fatal("original public wire changed")
			}
		})
	}
}
