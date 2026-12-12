package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/apps/network/receipt"
)

// PUBLIC historical projection fixtures only: no independent source/anchor,
// re-verification, chain effects, keys, accounts or fresh trust is involved.
func TestReceiptOwnerReadNormalClosedStores(t *testing.T) {
	for _, route := range []string{"/api/history", "/api/receipts", "/api/receipt"} {
		t.Run(route, func(t *testing.T) {
			h, server := fixture(t, "https://rpc.example")
			dir := filepath.Join(t.TempDir(), "private")
			history, err := receipt.OpenHistory(filepath.Join(dir, "proof-history.json"))
			if err != nil {
				t.Fatal(err)
			}
			defer history.Close()
			h.history = history
			store, err := receipt.OpenReceiptStore(filepath.Join(dir, "client-receipts.json"))
			if err != nil {
				t.Fatal(err)
			}
			defer store.Close()
			h.receipts = store
			view := receipt.ProofView{Level: receipt.RPCOnly, TxID: knownTx, Height: "19", Source: "PUBLIC original report", Reason: "NOT_SUPPLIED", Detail: "PUBLIC preserved original first cause"}
			if err = history.Observe(view, "PUBLIC-context"); err != nil {
				t.Fatal(err)
			}
			raw, _ := json.Marshal(view)
			original, err := store.Save(receipt.ClientReceipt{TxID: knownTx, ContextPin: "PUBLIC-context", View: raw})
			if err != nil {
				t.Fatal(err)
			}
			ticket := pair(t, server)
			codeWant := "RECEIPTS_UNAVAILABLE"
			if route == "/api/history" {
				if err = history.Close(); err != nil {
					t.Fatal(err)
				}
				codeWant = "HISTORY_UNAVAILABLE"
			} else {
				if err = store.Close(); err != nil {
					t.Fatal(err)
				}
			}
			input := any(struct{}{})
			if route == "/api/receipt" {
				input = map[string]string{"id": original.ReceiptID}
			}
			status, body := call(t, server, route, server.URL, ticket, input)
			if status != 503 || body["error"] != codeWant || body["observations"] != nil || body["receipts"] != nil || body["receipt"] != nil {
				t.Fatalf("closed original owner returned a successful stale read: route=%s HTTP%d body=%v", route, status, body)
			}
		})
	}
}

func receiptOwnerReadHTTP(t *testing.T, server *httptest.Server, route, ticket string, input any) (int, map[string]any, []byte) {
	t.Helper()
	payload, _ := json.Marshal(input)
	req, err := http.NewRequest(http.MethodPost, server.URL+route, bytes.NewReader(payload))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Origin", server.URL)
	req.Header.Set("Authorization", "Bearer "+ticket)
	response, err := server.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	raw, err := io.ReadAll(response.Body)
	if err != nil {
		t.Fatal(err)
	}
	var value map[string]any
	if json.Unmarshal(raw, &value) != nil {
		t.Fatal("bad actual HTTP response")
	}
	return response.StatusCode, value, raw
}
func TestReceiptOwnerReadNormalLockLoss(t *testing.T) {
	for _, route := range []string{"/api/history", "/api/receipts", "/api/receipt"} {
		t.Run(route, func(t *testing.T) {
			h, server := fixture(t, "https://rpc.example")
			dir := filepath.Join(t.TempDir(), "private")
			hp, rp := filepath.Join(dir, "history.json"), filepath.Join(dir, "receipts.json")
			history, err := receipt.OpenHistory(hp)
			if err != nil {
				t.Fatal(err)
			}
			defer history.Close()
			h.history = history
			store, err := receipt.OpenReceiptStore(rp)
			if err != nil {
				t.Fatal(err)
			}
			defer store.Close()
			h.receipts = store
			view := receipt.ProofView{Level: receipt.RPCOnly, TxID: knownTx, Height: "19", Source: "PUBLIC source", Reason: "NOT_SUPPLIED", Detail: "PUBLIC original first cause"}
			if err = history.Observe(view, "PUBLIC context"); err != nil {
				t.Fatal(err)
			}
			raw, _ := json.Marshal(view)
			original, err := store.Save(receipt.ClientReceipt{TxID: knownTx, View: raw})
			if err != nil {
				t.Fatal(err)
			}
			path, code := rp, "RECEIPTS_UNAVAILABLE"
			if route == "/api/history" {
				path, code = hp, "HISTORY_UNAVAILABLE"
			}
			before, _ := os.ReadFile(path)
			lock := path + ".owner.lock"
			held := lock + ".PUBLIC-held"
			if err = os.Rename(lock, held); err != nil {
				t.Fatal(err)
			}
			// Only this same fixture inode is restored for normal cleanup; there is no
			// authority/review/replay call after the read while its name is absent.
			defer func() {
				if err := os.Rename(held, lock); err != nil {
					t.Error(err)
				}
			}()
			ticket := pair(t, server)
			input := any(struct{}{})
			if route == "/api/receipt" {
				input = map[string]string{"id": original.ReceiptID}
			}
			status, body, _ := receiptOwnerReadHTTP(t, server, route, ticket, input)
			after, _ := os.ReadFile(path)
			if status != 503 || body["error"] != code || !bytes.Equal(before, after) {
				t.Fatal("lost owner returned old/changed record", status, body)
			}
		})
	}
}

func TestReceiptOwnerReadNormalColdOriginalAndReadTicket(t *testing.T) {
	h, server := fixture(t, "https://rpc.example")
	dir := filepath.Join(t.TempDir(), "private")
	hp, rp := filepath.Join(dir, "history.json"), filepath.Join(dir, "receipts.json")
	history, err := receipt.OpenHistory(hp)
	if err != nil {
		t.Fatal(err)
	}
	defer history.Close()
	store, err := receipt.OpenReceiptStore(rp)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	view := receipt.ProofView{Level: receipt.RPCOnly, TxID: knownTx, Height: "19", Source: "PUBLIC original fixed source", Reason: "NOT_SUPPLIED", Detail: "PUBLIC original first cause"}
	raw, _ := json.Marshal(view)
	report := "{\n \"amount\":9007199254740993,\"status\":\"reported\"\n}"
	original, err := store.Save(receipt.ClientReceipt{TxID: knownTx, ObservedAt: "2030-01-01T01:00:00+01:00", ContextPin: "old readable context", View: raw, Report: json.RawMessage(report), ReportText: report, ReportedBy: "PUBLIC fixture"})
	if err != nil {
		t.Fatal(err)
	}
	if err = history.Observe(view, original.ContextPin); err != nil {
		t.Fatal(err)
	}
	if err = history.Close(); err != nil {
		t.Fatal(err)
	}
	if err = store.Close(); err != nil {
		t.Fatal(err)
	}
	coldHistory, err := receipt.OpenHistory(hp)
	if err != nil {
		t.Fatal(err)
	}
	defer coldHistory.Close()
	h.history = coldHistory
	coldStore, err := receipt.OpenReceiptStore(rp)
	if err != nil {
		t.Fatal(err)
	}
	defer coldStore.Close()
	h.receipts = coldStore
	beforeHistory, _ := os.ReadFile(hp)
	beforeReceipt, _ := os.ReadFile(rp)
	var upstream atomic.Int32
	h.client = &http.Client{Transport: lifecycleTransport(func(*http.Request) (*http.Response, error) {
		upstream.Add(1)
		return nil, errors.New("PUBLIC read must not query or reverify")
	})}
	ticket := pair(t, server)
	for _, route := range []string{"/api/history", "/api/receipts", "/api/receipt"} {
		input := any(struct{}{})
		if route == "/api/receipt" {
			input = map[string]string{"id": original.ReceiptID}
		}
		status, body, actual := receiptOwnerReadHTTP(t, server, route, ticket, input)
		if status != 200 || body["authority"] != false {
			t.Fatal(status, body)
		}
		if route == "/api/receipt" {
			var result struct {
				Historical bool                  `json:"historical"`
				Receipt    receipt.ClientReceipt `json:"receipt"`
			}
			if json.Unmarshal(actual, &result) != nil || !result.Historical || !reflect.DeepEqual(result.Receipt, original) {
				t.Fatal("cold original bytes/firstcause changed", string(actual))
			}
		} else if body["classification"] != "historical-local-projection" {
			t.Fatal(body)
		}
		if out := os.Getenv("YNX_NETWORK_RECEIPT_READ_EVIDENCE_DIR"); out != "" {
			name := "PUBLIC_API_" + strings.ToUpper(strings.TrimPrefix(route, "/api/")) + ".json"
			if err = os.WriteFile(filepath.Join(out, name), actual, 0600); err != nil {
				t.Fatal(err)
			}
		}
	}
	if status, body, _ := receiptOwnerReadHTTP(t, server, "/api/receipt", ticket, map[string]string{"id": strings.Repeat("f", 64)}); status != 404 || body["error"] != "RECEIPT_NOT_FOUND" {
		t.Fatal("missing live record confused with owner failure", status, body)
	}
	if status, _ := call(t, server, "/api/revoke", server.URL, ticket, nil); status != 200 {
		t.Fatal(status)
	}
	for _, route := range []string{"/api/history", "/api/receipts", "/api/receipt"} {
		input := any(struct{}{})
		if route == "/api/receipt" {
			input = map[string]string{"id": original.ReceiptID}
		}
		status, _, _ := receiptOwnerReadHTTP(t, server, route, ticket, input)
		if status != 401 {
			t.Fatal("revoked ticket read history", route, status)
		}
	}
	afterHistory, _ := os.ReadFile(hp)
	afterReceipt, _ := os.ReadFile(rp)
	if !bytes.Equal(beforeHistory, afterHistory) || !bytes.Equal(beforeReceipt, afterReceipt) || upstream.Load() != 0 || h.anchor != nil || h.pqCommand != nil {
		t.Fatal("historical read rewrote/replayed/reverified or granted trust")
	}
}

// Original cmd-only CI executes this exact new receipt owner module as well.
func TestReceiptOwnerReadModule(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	command := exec.CommandContext(ctx, filepath.Join(runtime.GOROOT(), "bin/go"), "test", "-mod=readonly", "-p", "1", "-race", "-count=1", "-v", "./apps/network/receipt", "-run", "^TestReceiptOwnerRead")
	command.Dir = "../.."
	if raw, err := command.CombinedOutput(); err != nil {
		t.Fatalf("original receipt owner read module: %v %s", err, raw)
	} else {
		t.Log(string(raw))
	}
}
