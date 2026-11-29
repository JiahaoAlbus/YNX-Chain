package payproduct

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"
)

// Optional local browser integration; authority and central provider remain
// explicitly controlled fixtures, not a Wallet or real settlement.
func runControlledMerchantBrowser(t *testing.T, s *Service, server *Server, merchant Merchant, token, refundID string, writes func() int) {
	t.Helper()
	dir := os.Getenv("YNX_PAY_CONTROLLED_BROWSER_DIST")
	script := os.Getenv("YNX_PAY_CONTROLLED_BROWSER_SCRIPT")
	if dir == "" && script == "" {
		return
	}
	if dir == "" || script == "" {
		t.Fatal("both controlled browser inputs are required")
	}
	var original RefundRequest
	var refundReads atomic.Int32
	if err := s.store.View(func(data Snapshot) error { original = data.Refunds[refundID]; return nil }); err != nil {
		t.Fatal(err)
	}
	defer func() {
		if err := s.store.Update(func(data *Snapshot) error { data.Refunds[refundID] = original; return nil }); err != nil {
			t.Error(err)
		}
	}()
	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/merchant/runtime-config.js":
			body, _ := json.Marshal(map[string]any{"merchantId": merchant.ID, "account": merchant.PayoutAddress, "role": "owner", "token": token})
			w.Header().Set("Content-Type", "application/javascript")
			_, _ = w.Write([]byte("globalThis.YNX_PAY_API_URL=location.origin;globalThis.YNX_APP_GATEWAY_URL=location.origin;globalThis.__YNX_QA_SESSION__=" + string(body) + ";"))
			return
		case "/__controlled/unknown", "/__controlled/mismatch":
			if r.Method != "POST" {
				w.WriteHeader(405)
				return
			}
			err := s.store.Update(func(data *Snapshot) error {
				row := original
				if r.URL.Path == "/__controlled/unknown" {
					row.Status = "unknown"
					row.CentralRefundID = ""
					row.Evidence = nil
				} else {
					ev := *row.Evidence
					ev.IntentID = "controlled-foreign-intent"
					row.Evidence = &ev
				}
				data.Refunds[refundID] = row
				return nil
			})
			if err != nil {
				w.WriteHeader(500)
				return
			}
			w.WriteHeader(204)
			return
		}
		if len(r.URL.Path) >= 4 && r.URL.Path[:4] == "/v1/" {
			if r.Method == "POST" && r.URL.Path == "/v1/merchant/refunds/"+refundID+"/refresh" {
				refundReads.Add(1)
			}
			server.Handler().ServeHTTP(w, r)
			return
		}
		http.StripPrefix("/merchant/", http.FileServer(http.Dir(filepath.Clean(dir)))).ServeHTTP(w, r)
	})
	endpoint := httptest.NewServer(handler)
	defer endpoint.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "node", script)
	cmd.Env = append(os.Environ(), "QA_URL="+endpoint.URL)
	output, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("controlled browser failed: %v\n%s", err, output)
	}
	t.Log(string(output))
	if writes() != 1 {
		t.Fatal("browser recovery caused another provider submission")
	}
	if refundReads.Load() != 2 {
		t.Fatalf("browser did not read the same original refund twice: %d", refundReads.Load())
	}
}
