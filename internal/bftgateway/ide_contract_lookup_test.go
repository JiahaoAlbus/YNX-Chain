package bftgateway

import (
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/JiahaoAlbus/YNX-Chain/internal/accountaddress"
	"github.com/JiahaoAlbus/YNX-Chain/internal/chain"
	"github.com/JiahaoAlbus/YNX-Chain/internal/consensus"
)

func TestGatewayIDEContractDistinguishesMissingFromUnavailable(t *testing.T) {
	address := "0x" + strings.Repeat("a", 40)
	path := "/ide/contracts/" + address
	devnet := chain.NewDevnet(chain.DefaultNetworkConfig("testnet"))
	devnet.ProduceBlock()
	migration, err := devnet.ExportConsensusMigrationState()
	if err != nil {
		t.Fatal(err)
	}
	app, err := consensus.NewApplication(migration)
	if err != nil {
		t.Fatal(err)
	}
	application := newABCICometFixture(t, app, int64(migration.Height))
	payload := func(contractAddress string) string {
		t.Helper()
		document, err := json.Marshal(consensus.BFTContract{Address: contractAddress, Name: "PublicCounter"})
		if err != nil {
			t.Fatal(err)
		}
		return fmt.Sprintf(`{"result":{"response":{"value":%q}}}`, base64.StdEncoding.EncodeToString(document))
	}
	for _, tc := range []struct {
		name, body, message string
		upstream, status    int
	}{
		{"success", payload(address), "", http.StatusOK, http.StatusOK},
		{"missing", "", "IDE contract not found", 0, http.StatusNotFound},
		{"upstream-unavailable", "", "IDE contract lookup unavailable", http.StatusServiceUnavailable, http.StatusBadGateway},
		{"different-application-error", `{"result":{"response":{"code":1,"log":"contract state unavailable"}}}`, "IDE contract lookup unavailable", http.StatusOK, http.StatusBadGateway},
		{"different-application-code", `{"result":{"response":{"code":2,"log":"IDE contract not found"}}}`, "IDE contract lookup unavailable", http.StatusOK, http.StatusBadGateway},
		{"malformed-value", `{"result":{"response":{"value":"!"}}}`, "IDE contract lookup unavailable", http.StatusOK, http.StatusBadGateway},
		{"wrong-address", payload("0x" + strings.Repeat("b", 40)), "ABCI IDE contract address mismatch", http.StatusOK, http.StatusBadGateway},
	} {
		t.Run(tc.name, func(t *testing.T) {
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path != "/abci_query" || r.URL.Query().Get("path") != fmt.Sprintf("%q", path) || r.URL.Query().Has("data") {
					t.Errorf("unexpected upstream request: %s", r.URL)
					w.WriteHeader(http.StatusBadRequest)
					return
				}
				if tc.upstream == 0 {
					application.ServeHTTP(w, r)
					return
				}
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(tc.upstream)
				fmt.Fprint(w, tc.body)
			}))
			defer upstream.Close()
			gateway, err := New(Config{CometRPCURL: upstream.URL})
			if err != nil {
				t.Fatal(err)
			}
			response := httptest.NewRecorder()
			gateway.Handler().ServeHTTP(response, httptest.NewRequest(http.MethodGet, path, nil))
			if response.Code != tc.status {
				t.Fatalf("status = %d, want %d: %s", response.Code, tc.status, response.Body)
			}
			if tc.status == http.StatusOK {
				var got consensus.BFTContract
				if err := json.Unmarshal(response.Body.Bytes(), &got); err != nil || got.Address != address || got.Name != "PublicCounter" {
					t.Fatalf("contract = %+v: %v", got, err)
				}
			} else {
				var got map[string]string
				if err := json.Unmarshal(response.Body.Bytes(), &got); err != nil || len(got) != 1 || got["error"] != tc.message {
					t.Fatalf("error response = %s: %v", response.Body, err)
				}
			}
			full := httptest.NewRecorder()
			gateway.Handler().ServeHTTP(full, httptest.NewRequest(http.MethodGet, path+"?view=full", nil))
			if full.Code != response.Code || full.Body.String() != response.Body.String() {
				t.Fatalf("explicit full view returned %d %s, default returned %d %s", full.Code, full.Body, response.Code, response.Body)
			}
			t.Logf("HTTP status=%d response=%s", response.Code, strings.TrimSpace(response.Body.String()))
		})
	}
	nativeAddress, err := accountaddress.Encode(address)
	if err != nil {
		t.Fatal(err)
	}
	t.Run("native-detail", func(t *testing.T) {
		summary := consensus.IDEContractDetailSummary{
			Address: address, Name: "PublicCounter", Deployer: "0x" + strings.Repeat("b", 40),
			RuntimeMode: chain.BoundedContractRuntimeMode, BlockHeight: 1, LastUpdatedHeight: 2,
		}
		summaryJSON, err := json.Marshal(summary)
		if err != nil {
			t.Fatal(err)
		}
		badChecksum := nativeAddress[:len(nativeAddress)-1] + "q"
		if badChecksum == nativeAddress {
			badChecksum = nativeAddress[:len(nativeAddress)-1] + "p"
		}
		for _, tc := range []struct {
			name, input, query, data, reply, wantBody string
			status                                    int
		}{
			{name: "default", input: nativeAddress, reply: payload(address), status: http.StatusOK},
			{name: "full", input: strings.ToUpper(nativeAddress), query: "?view=full", reply: payload(address), status: http.StatusOK},
			{name: "summary", input: strings.ToUpper(nativeAddress), query: "?view=summary", data: "0x" + hex.EncodeToString([]byte(consensus.IDEContractSummaryView)),
				reply: fmt.Sprintf(`{"result":{"response":{"value":%q}}}`, base64.StdEncoding.EncodeToString(summaryJSON)), wantBody: string(summaryJSON), status: http.StatusOK},
			{name: "missing", input: nativeAddress, status: http.StatusNotFound, wantBody: `{"error":"IDE contract not found"}`},
			{name: "mixed-case", input: "Y" + nativeAddress[1:], status: http.StatusBadRequest, wantBody: `{"error":"canonical contract address is required"}`},
			{name: "bad-checksum", input: badChecksum, status: http.StatusBadRequest, wantBody: `{"error":"canonical contract address is required"}`},
		} {
			t.Run(tc.name, func(t *testing.T) {
				var calls atomic.Int32
				upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					calls.Add(1)
					if r.URL.Path != "/abci_query" || r.URL.Query().Get("path") != fmt.Sprintf("%q", path) || r.URL.Query().Get("data") != tc.data {
						t.Errorf("unexpected upstream request: %s", r.URL)
						w.WriteHeader(http.StatusBadRequest)
						return
					}
					if tc.reply == "" {
						application.ServeHTTP(w, r)
						return
					}
					fmt.Fprint(w, tc.reply)
				}))
				defer upstream.Close()
				gateway, err := New(Config{CometRPCURL: upstream.URL})
				if err != nil {
					t.Fatal(err)
				}
				response := httptest.NewRecorder()
				gateway.Handler().ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/ide/contracts/"+tc.input+tc.query, nil))
				wantCalls := int32(1)
				if tc.status == http.StatusBadRequest {
					wantCalls = 0
				}
				if response.Code != tc.status || calls.Load() != wantCalls {
					t.Fatalf("status = %d, calls = %d, want %d and %d: %s", response.Code, calls.Load(), tc.status, wantCalls, response.Body)
				}
				wantBody := tc.wantBody
				if wantBody == "" {
					fullJSON, err := json.Marshal(consensus.BFTContract{Address: address, Name: "PublicCounter"})
					if err != nil {
						t.Fatal(err)
					}
					wantBody = string(fullJSON)
				}
				if strings.TrimSpace(response.Body.String()) != wantBody {
					t.Fatalf("unexpected detail response %s, want %s", response.Body, wantBody)
				}
			})
		}
	})
	t.Run("catalog", func(t *testing.T) {
		first := consensus.BFTContract{Address: address, Name: "First"}
		second := consensus.BFTContract{Address: "0x" + strings.Repeat("b", 40), Name: "Second"}
		for _, tc := range []struct {
			name    string
			records []consensus.BFTContract
			status  int
		}{
			{"empty", nil, http.StatusOK},
			{"in-order", []consensus.BFTContract{first, second}, http.StatusOK},
			{"duplicate", []consensus.BFTContract{first, first}, http.StatusBadGateway},
			{"out-of-order", []consensus.BFTContract{second, first}, http.StatusBadGateway},
			{"invalid-address", []consensus.BFTContract{{Address: "unknown"}}, http.StatusBadGateway},
		} {
			t.Run(tc.name, func(t *testing.T) {
				document, err := json.Marshal(tc.records)
				if err != nil {
					t.Fatal(err)
				}
				upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					if r.URL.Path != "/abci_query" || r.URL.Query().Get("path") != `"/ide/contracts"` {
						t.Errorf("unexpected upstream request: %s", r.URL)
						w.WriteHeader(http.StatusBadRequest)
						return
					}
					fmt.Fprintf(w, `{"result":{"response":{"value":%q}}}`, base64.StdEncoding.EncodeToString(document))
				}))
				defer upstream.Close()
				gateway, err := New(Config{CometRPCURL: upstream.URL})
				if err != nil {
					t.Fatal(err)
				}
				response := httptest.NewRecorder()
				gateway.Handler().ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/ide/contracts", nil))
				want := string(document)
				if tc.status == http.StatusBadGateway {
					want = `{"error":"ABCI IDE contract list is invalid"}`
				} else if tc.records == nil {
					want = "[]"
				}
				if response.Code != tc.status || strings.TrimSpace(response.Body.String()) != want {
					t.Fatalf("status = %d, body = %s, want %d %s", response.Code, response.Body, tc.status, want)
				}
			})
		}
	})
	t.Run("catalog-cursor-address", func(t *testing.T) {
		upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			document, err := hex.DecodeString(strings.TrimPrefix(r.URL.Query().Get("data"), "0x"))
			var got consensus.IDEContractPageQuery
			if err != nil || json.Unmarshal(document, &got) != nil || got.After != address || got.Limit != 1 {
				t.Errorf("unexpected page query: %s (%v)", document, err)
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			encoded := base64.StdEncoding.EncodeToString([]byte(`{"contracts":[]}`))
			fmt.Fprintf(w, `{"result":{"response":{"value":%q}}}`, encoded)
		}))
		defer upstream.Close()
		gateway, err := New(Config{CometRPCURL: upstream.URL})
		if err != nil {
			t.Fatal(err)
		}
		for _, tc := range []struct{ name, after string }{
			{"hex", strings.ToUpper(address)},
			{"native", strings.ToUpper(nativeAddress)},
		} {
			t.Run(tc.name, func(t *testing.T) {
				response := httptest.NewRecorder()
				gateway.Handler().ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/ide/contracts?limit=1&after="+tc.after, nil))
				if response.Code != http.StatusOK || strings.TrimSpace(response.Body.String()) != `{"contracts":[]}` || response.Header().Get("Link") != "" {
					t.Fatalf("address cursor returned %d %s", response.Code, response.Body)
				}
			})
		}
	})
	t.Run("catalog-include-deployer", func(t *testing.T) {
		owner := "0x" + strings.Repeat("b", 40)
		first := `{"contracts":[{"address":"` + address + `","name":"First","deployer":"` + owner + `"}],"nextAfter":"` + address + `"}`
		upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			document, err := hex.DecodeString(strings.TrimPrefix(r.URL.Query().Get("data"), "0x"))
			var query struct {
				IncludeDeployer bool `json:"includeDeployer"`
			}
			if err != nil || json.Unmarshal(document, &query) != nil || !query.IncludeDeployer {
				t.Error("catalog did not forward the requested deployer field")
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			fmt.Fprintf(w, `{"result":{"response":{"value":%q}}}`, base64.StdEncoding.EncodeToString([]byte(first)))
		}))
		defer upstream.Close()
		gateway, err := New(Config{CometRPCURL: upstream.URL})
		if err != nil {
			t.Fatal(err)
		}
		response := httptest.NewRecorder()
		gateway.Handler().ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/ide/contracts?limit=1&includeDeployer=true", nil))
		wantLink := "</ide/contracts?after=" + address + `&includeDeployer=true&limit=1>; rel="next"`
		if response.Code != http.StatusOK || strings.TrimSpace(response.Body.String()) != first || response.Header().Get("Link") != wantLink {
			t.Fatalf("catalog deployer projection returned %d %s %q", response.Code, response.Body, response.Header().Get("Link"))
		}
	})
	t.Run("catalog-name-prefix", func(t *testing.T) {
		first := `{"contracts":[{"address":"` + address + `","name":"Counter"}],"nextAfter":"` + address + `"}`
		upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			document, err := hex.DecodeString(strings.TrimPrefix(r.URL.Query().Get("data"), "0x"))
			var query struct {
				NamePrefix string `json:"namePrefix"`
			}
			if err != nil || json.Unmarshal(document, &query) != nil || query.NamePrefix != "Count" {
				t.Error("catalog did not forward the contract name prefix")
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			fmt.Fprintf(w, `{"result":{"response":{"value":%q}}}`, base64.StdEncoding.EncodeToString([]byte(first)))
		}))
		defer upstream.Close()
		gateway, err := New(Config{CometRPCURL: upstream.URL})
		if err != nil {
			t.Fatal(err)
		}
		response := httptest.NewRecorder()
		gateway.Handler().ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/ide/contracts?limit=1&namePrefix=Count", nil))
		wantLink := "</ide/contracts?after=" + address + `&limit=1&namePrefix=Count>; rel="next"`
		if response.Code != http.StatusOK || strings.TrimSpace(response.Body.String()) != first || response.Header().Get("Link") != wantLink {
			t.Fatalf("catalog name prefix returned %d %s %q", response.Code, response.Body, response.Header().Get("Link"))
		}
	})
	t.Run("catalog-summary-view", func(t *testing.T) {
		records := []consensus.BFTContract{{Address: address, Name: "Counter", DeployedBytecode: "0x00"}}
		encoded, err := json.Marshal(records)
		if err != nil {
			t.Fatal(err)
		}
		material := string(encoded)
		summary := `{"contracts":[{"address":"` + address + `","name":"Counter"}]}`
		upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path != "/abci_query" || r.URL.Query().Get("path") != `"/ide/contracts"` {
				t.Errorf("unexpected catalog request: %s", r.URL)
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			body := material
			if encoded := r.URL.Query().Get("data"); encoded != "" {
				document, err := hex.DecodeString(strings.TrimPrefix(encoded, "0x"))
				var query consensus.IDEContractPageQuery
				if err != nil || json.Unmarshal(document, &query) != nil || query != (consensus.IDEContractPageQuery{Limit: 50}) {
					t.Errorf("bad default summary query: %q (%v)", document, err)
					w.WriteHeader(http.StatusBadRequest)
					return
				}
				body = summary
			}
			fmt.Fprintf(w, `{"result":{"response":{"value":%q}}}`, base64.StdEncoding.EncodeToString([]byte(body)))
		}))
		defer upstream.Close()
		gateway, err := New(Config{CometRPCURL: upstream.URL})
		if err != nil {
			t.Fatal(err)
		}
		for _, tc := range []struct{ query, body string }{
			{"", material},
			{"?view=full", material},
			{"?view=summary", summary},
		} {
			response := httptest.NewRecorder()
			gateway.Handler().ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/ide/contracts"+tc.query, nil))
			if response.Code != http.StatusOK || strings.TrimSpace(response.Body.String()) != tc.body || response.Header().Get("Link") != "" {
				t.Fatalf("catalog %q returned %d %s %q", tc.query, response.Code, response.Body, response.Header().Get("Link"))
			}
		}
	})
	t.Run("catalog-bad-query", func(t *testing.T) {
		var upstreamCalls atomic.Int32
		upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			upstreamCalls.Add(1)
			http.Error(w, "unexpected upstream call", http.StatusInternalServerError)
		}))
		defer upstream.Close()
		gateway, err := New(Config{CometRPCURL: upstream.URL})
		if err != nil {
			t.Fatal(err)
		}
		for _, tc := range []struct {
			name, query, message string
		}{
			{"bad-encoding", "limit=%", "invalid IDE contract list query"},
			{"mixed-case-native-cursor", "after=Y" + nativeAddress[1:], "after must be a canonical contract address"},
			{"unknown-view", "view=summry", "view must be full or summary"},
			{"empty-view", "view=", "view must be full or summary"},
			{"unknown-view-with-limit", "view=summry&limit=1", "view must be full or summary"},
		} {
			t.Run(tc.name, func(t *testing.T) {
				response := httptest.NewRecorder()
				gateway.Handler().ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/ide/contracts?"+tc.query, nil))
				want := fmt.Sprintf(`{"error":%q}`, tc.message)
				if response.Code != http.StatusBadRequest || strings.TrimSpace(response.Body.String()) != want || upstreamCalls.Load() != 0 {
					t.Fatalf("invalid catalog query returned %d %s with %d upstream calls, want 400 %s with 0 calls", response.Code, response.Body, upstreamCalls.Load(), want)
				}
			})
		}
	})
}
