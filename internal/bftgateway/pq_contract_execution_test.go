package bftgateway

import (
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"

	"github.com/JiahaoAlbus/YNX-Chain/internal/buildinfo"
	"github.com/JiahaoAlbus/YNX-Chain/internal/consensus"
)

func TestGatewayPQContractExecutionObservation(t *testing.T) {
	const address = "0x1212121212121212121212121212121212121212"
	const path = "/ide/contracts/" + address + "/pq-execution-state"
	const identityPath = "/pq-wallet/identity"
	pins := PQContractObserverPins{
		CometNodeID: strings.Repeat("1", 40), NativeGenesisHash: strings.Repeat("2", 64),
		CometGenesisSHA256: strings.Repeat("3", 64), MigrationStateHash: strings.Repeat("4", 64),
	}
	build := buildinfo.Normalize(buildinfo.Info{Commit: strings.Repeat("a", 40)})
	identity := consensus.PQWalletIdentityView{
		Version: consensus.PQWalletIdentityVersion, Source: "configured-abci-bootstrap", RecordsView: "committed", HashAlgorithm: "sha256",
		NativeChainID: 6423, NativeGenesisHash: pins.NativeGenesisHash, CometChainID: "ynx_6423-1",
		CometGenesisSHA256: pins.CometGenesisSHA256, MigrationStateHash: pins.MigrationStateHash,
		MigrationHeight: 8, InitialHeight: 9, CurrentStateHeight: 12, CurrentStateAppHash: strings.Repeat("5", 64),
	}
	execution := consensus.PQContractExecutionState{
		Height: 12, AppHash: identity.CurrentStateAppHash, NativeGenesisHash: pins.NativeGenesisHash, Target: address, Name: "SampleEVMWriteCounter",
		SourceHash: strings.Repeat("6", 64), DeployedBytecodeHash: strings.Repeat("7", 64), CompilerConfigHash: strings.Repeat("8", 64),
		ExpectedStorageCommitment: strings.Repeat("9", 64),
	}
	tests := []struct {
		name   string
		query  string
		status int
		reads  int
	}{
		{"exact", "?height=12", 200, 4},
		{"unconfigured", "?height=12", 503, 0},
		{"caller-pins-rejected", "?height=12&nodeId=" + pins.CometNodeID, 400, 0},
		{"noncanonical-height", "?height=012", 400, 0},
		{"wrong-node", "?height=12", 502, 1},
		{"stale-height", "?height=11", 502, 1},
		{"single-validator", "?height=12", 502, 2},
		{"wrong-genesis", "?height=12", 502, 3},
		{"changed-app-hash", "?height=12", 502, 4},
		{"changed-target-key", "?height=12", 502, 4},
		{"refused", "?height=12", 502, 4},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			reads := 0
			transport := pqContractObserverTransport(func(r *http.Request) (*http.Response, error) {
				reads++
				w := httptest.NewRecorder()
				var result any
				switch reads {
				case 1:
					if r.URL.Path != "/status" {
						t.Fatalf("first read requested %s", r.URL.Path)
					}
					id := pins.CometNodeID
					if tc.name == "wrong-node" {
						id = strings.Repeat("a", 40)
					}
					result = map[string]any{
						"node_info": map[string]any{"id": id, "network": "ynx_6423-1"},
						"sync_info": map[string]any{"latest_block_height": "12", "catching_up": false},
					}
				case 2:
					q := r.URL.Query()
					if r.URL.Path != "/validators" || q.Get("height") != "12" || q.Get("page") != "1" || q.Get("per_page") != "100" {
						t.Fatalf("validator read lost the selected snapshot: %s", r.URL)
					}
					if tc.name == "single-validator" {
						result = map[string]any{"block_height": "12", "count": "1", "total": "1", "validators": []any{map[string]any{}}}
					} else {
						result = map[string]any{"block_height": "12", "count": "4", "total": "4", "validators": make([]struct{}, 4)}
					}
				case 3, 4:
					expectedPath := `"` + identityPath + `"`
					key := ""
					var data any = identity
					if reads == 3 && tc.name == "wrong-genesis" {
						foreign := identity
						foreign.CometGenesisSHA256 = strings.Repeat("b", 64)
						data = foreign
					}
					if reads == 4 {
						expectedPath = `"` + consensus.PQContractExecutionStatePath + address + `"`
						key = address
						value := execution
						if tc.name == "changed-app-hash" {
							value.AppHash = strings.Repeat("b", 64)
						}
						if tc.name == "changed-target-key" {
							key = "0x1111111111111111111111111111111111111111"
						}
						data = value
					}
					if r.URL.Path != "/abci_query" || r.URL.Query().Get("path") != expectedPath || r.URL.Query().Get("height") != "12" {
						t.Fatalf("ABCI query path or height changed: %s", r.URL)
					}
					raw, err := json.Marshal(data)
					if err != nil {
						t.Fatal(err)
					}
					response := map[string]any{"height": "12", "key": []byte(key), "value": base64.StdEncoding.EncodeToString(raw)}
					if reads == 4 && tc.name == "refused" {
						response = map[string]any{"code": 1, "height": "12", "log": "PQ contract target does not exist"}
					}
					result = map[string]any{"response": response}
				default:
					t.Fatalf("unexpected additional upstream read %s", r.URL)
				}
				writeJSON(w, http.StatusOK, map[string]any{"jsonrpc": "2.0", "id": 1, "result": result})
				return w.Result(), nil
			})
			cfgPins := pins
			cfg := Config{CometRPCURL: "http://observer.invalid", HTTPClient: &http.Client{Transport: transport}, Build: build}
			if tc.name != "unconfigured" {
				cfg.PQContractObserverPins = &cfgPins
			}
			g, err := New(cfg)
			if err != nil {
				t.Fatal(err)
			}
			// Configuration is owned by the Gateway once constructed.
			cfgPins.CometNodeID = strings.Repeat("f", 40)
			reply := httptest.NewRecorder()
			g.Handler().ServeHTTP(reply, httptest.NewRequest(http.MethodGet, path+tc.query, nil))
			if reply.Code != tc.status || reads != tc.reads || reply.Header().Get("Cache-Control") != "no-store" {
				t.Fatalf("unexpected observation status=%d reads=%d body=%s", reply.Code, reads, reply.Body)
			}
			if tc.status != http.StatusOK {
				var failure map[string]string
				if json.Unmarshal(reply.Body.Bytes(), &failure) != nil || len(failure) != 1 || failure["error"] == "" || strings.Contains(reply.Body.String(), "expectedStorageCommitment") {
					t.Fatalf("refusal returned observation data: %s", reply.Body)
				}
				return
			}
			var got pqContractExecutionObservation
			want := pqContractExecutionObservation{Version: "ynx-pq-contract-execution-observation-v1", Source: "configured-comet-rpc",
				GatewayBuild: build, CometNodeID: pins.CometNodeID, Identity: identity, ExecutionState: execution}
			if json.Unmarshal(reply.Body.Bytes(), &got) != nil || !reflect.DeepEqual(got, want) {
				t.Fatalf("execution observation changed: %s", reply.Body)
			}
		})
	}
}

type pqContractObserverTransport func(*http.Request) (*http.Response, error)

func (f pqContractObserverTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }
