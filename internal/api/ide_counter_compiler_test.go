package api

import (
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"github.com/JiahaoAlbus/YNX-Chain/internal/accountaddress"
	"github.com/JiahaoAlbus/YNX-Chain/internal/chain"
	"golang.org/x/crypto/sha3"
)

func TestIDEDevnetEthCallReadCompatibility(t *testing.T) {
	t.Chdir(t.TempDir())
	d := chain.NewDevnet(chain.DefaultNetworkConfig("devnet"))
	const deployer = "ynx_test_ide_copied_address"
	if _, err := d.Faucet(deployer, 10); err != nil {
		t.Fatal(err)
	}
	const source = "contract CopiedAddress { function ping() external pure returns (uint256) { return 7; } }"
	artifact, _, err := d.DeployContract(deployer, "CopiedAddress", source)
	if err != nil || len(artifact.Functions) != 1 {
		t.Fatalf("deploy copied-address fixture: %v (%d functions)", err, len(artifact.Functions))
	}
	selector := artifact.Functions[0].Selector
	server := httptest.NewServer(NewServer(d))
	defer server.Close()

	want := "0x" + strings.Repeat("0", 63) + "7"
	for _, tc := range []struct{ name, to string }{
		{"canonical", artifact.Address},
		{"copied", " 0x" + strings.ToUpper(artifact.Address[2:]) + " "},
		{"uppercase-prefix", strings.ToUpper(artifact.Address)},
	} {
		t.Run(tc.name, func(t *testing.T) {
			assertRPCResultValue(t, server.URL, "eth_call", []any{map[string]string{"to": tc.to, "data": selector}, "latest"}, want)
		})
	}
	t.Run("call-value", func(t *testing.T) {
		zero := map[string]any{"to": artifact.Address, "data": selector, "value": "0x0"}
		assertRPCResultValue(t, server.URL, "eth_call", []any{zero, "latest"}, want)
		for _, tc := range []struct {
			name  string
			value any
		}{
			{"nonzero", "0x1"},
			{"wide-nonzero", "0x1" + strings.Repeat("0", 16)},
			{"malformed", "0x00"},
			{"number", 0},
			{"null", nil},
		} {
			t.Run(tc.name, func(t *testing.T) {
				call := map[string]any{"to": artifact.Address, "data": selector, "value": tc.value}
				var response map[string]any
				doRPC(t, server.URL, "eth_call", []any{call, "latest"}, &response)
				rpcError, ok := response["error"].(map[string]any)
				if _, hasResult := response["result"]; hasResult || !ok || rpcError["code"] != float64(-32602) ||
					rpcError["message"] != "eth_call value must be omitted or 0x0" {
					t.Fatalf("unexpected response: %v, want invalid call value", response)
				}
			})
		}
	})
	t.Run("calldata-format", func(t *testing.T) {
		assertRPCResultValue(t, server.URL, "eth_call", []any{map[string]string{
			"to": artifact.Address, "data": selector[2:],
		}, "latest"}, want)
		for _, tc := range []struct{ name, field, data string }{
			{"function-name", "data", "ping"},
			{"signature", "input", "ping()"},
			{"odd-length", "data", selector + "f"},
			{"non-hex", "input", selector + "gg"},
			{"empty-bytes", "data", "0x"},
			{"short-selector", "data", "0x123456"},
		} {
			t.Run(tc.name, func(t *testing.T) {
				var response map[string]any
				doRPC(t, server.URL, "eth_call", []any{map[string]string{
					"to": artifact.Address, tc.field: tc.data,
				}, "latest"}, &response)
				rpcError, ok := response["error"].(map[string]any)
				if _, hasResult := response["result"]; hasResult || !ok || rpcError["code"] != float64(-32602) ||
					rpcError["message"] != "eth_call calldata must be hex bytes including a 4-byte selector" {
					t.Fatalf("unexpected calldata response: %v", response)
				}
			})
		}
		var preview chain.ContractCallResult
		doJSON(t, http.MethodPost, server.URL+"/ide/call", map[string]string{
			"address": artifact.Address, "function": "ping",
		}, http.StatusOK, &preview)
		if preview.EncodedResult != want {
			t.Fatalf("unexpected named IDE preview: %+v", preview)
		}
	})
	t.Run("state-selection", func(t *testing.T) {
		call := map[string]string{"to": artifact.Address, "data": selector}
		assertRPCResultValue(t, server.URL, "eth_call", []any{call}, want)
		for _, tc := range []struct {
			name string
			args []any
			want string
		}{
			{"earliest", []any{"earliest"}, "eth_call supports only latest state"},
			{"historical-quantity", []any{"0x0"}, "eth_call supports only latest state"},
			{"pending", []any{"pending"}, "eth_call supports only latest state"},
			{"safe", []any{"safe"}, "eth_call supports only latest state"},
			{"finalized", []any{"finalized"}, "eth_call supports only latest state"},
			{"hash-object", []any{map[string]any{"blockHash": "0x" + strings.Repeat("ab", 32)}}, "eth_call supports only latest state"},
			{"null-tag", []any{nil}, "eth_call supports only latest state"},
			{"numeric-tag", []any{0}, "eth_call supports only latest state"},
			{"overrides", []any{"latest", map[string]any{}}, "eth_call accepts a call object and optional latest block tag"},
		} {
			t.Run(tc.name, func(t *testing.T) {
				var response map[string]any
				doRPC(t, server.URL, "eth_call", append([]any{call}, tc.args...), &response)
				rpcError, ok := response["error"].(map[string]any)
				if _, hasResult := response["result"]; hasResult || !ok || rpcError["code"] != float64(-32602) || rpcError["message"] != tc.want {
					t.Fatalf("unexpected response: %v, want invalid params %q", response, tc.want)
				}
			})
		}
	})
	t.Run("data-alias", func(t *testing.T) {
		for _, tc := range []struct {
			name   string
			fields map[string]any
			err    string
		}{
			{name: "input-only", fields: map[string]any{"input": selector}},
			{name: "input-with-null-data", fields: map[string]any{"data": nil, "input": selector}},
			{name: "input-with-blank-data", fields: map[string]any{"data": " ", "input": selector}},
			{name: "both-match", fields: map[string]any{"data": selector, "input": selector}},
			{name: "bare-data", fields: map[string]any{"data": selector[2:], "input": selector}},
			{name: "bare-input", fields: map[string]any{"data": selector, "input": selector[2:]}},
			{name: "bare-different-case", fields: map[string]any{"data": selector[2:], "input": strings.ToUpper(selector[2:])}},
			{name: "different-bare-bytes", fields: map[string]any{"data": selector, "input": "00000000"}, err: "eth_call data and input differ"},
			{name: "same-hex-different-case", fields: map[string]any{"data": selector, "input": strings.ToUpper(selector)}},
			{name: "non-hex-case-difference", fields: map[string]any{"data": "0x0000000g", "input": "0X0000000G"}, err: "eth_call data and input differ"},
			{name: "identical-malformed-aliases", fields: map[string]any{"data": "0x0000000g", "input": "0x0000000g"}, err: "eth_call calldata must be hex bytes including a 4-byte selector"},
			{name: "odd-length-case-difference", fields: map[string]any{"data": selector + "f", "input": strings.ToUpper(selector) + "F"}, err: "eth_call data and input differ"},
			{name: "both-differ", fields: map[string]any{"data": selector, "input": "0x00000000"}, err: "eth_call data and input differ"},
			{name: "input-type", fields: map[string]any{"input": 123}, err: "eth_call input must be a non-empty string"},
		} {
			t.Run(tc.name, func(t *testing.T) {
				tc.fields["to"] = artifact.Address
				params := []any{tc.fields, "latest"}
				if tc.err == "" {
					assertRPCResultValue(t, server.URL, "eth_call", params, want)
					return
				}
				var response map[string]any
				doRPC(t, server.URL, "eth_call", params, &response)
				rpcError, ok := response["error"].(map[string]any)
				if response["result"] != nil || !ok || rpcError["code"] != float64(-32602) || rpcError["message"] != tc.err {
					t.Fatalf("unexpected response: %v, want invalid params %q", response, tc.err)
				}
			})
		}
	})
	t.Run("invalid-call-parameters", func(t *testing.T) {
		for _, tc := range []struct {
			name   string
			params []any
			want   string
		}{
			{"missing-object", []any{}, "eth_call requires a call object"},
			{"non-object", []any{"latest"}, "eth_call requires a call object"},
			{"missing-to", []any{map[string]any{"data": selector}}, "eth_call to must be a non-empty string"},
			{"non-string-to", []any{map[string]any{"to": 123, "data": selector}}, "eth_call to must be a non-empty string"},
			{"blank-to", []any{map[string]any{"to": " ", "data": selector}}, "eth_call to must be a non-empty string"},
			{"missing-calldata", []any{map[string]any{"to": artifact.Address}}, "eth_call requires data or input"},
			{"null-calldata", []any{map[string]any{"to": artifact.Address, "data": nil}}, "eth_call requires data or input"},
			{"blank-calldata", []any{map[string]any{"to": artifact.Address, "data": " "}}, "eth_call requires data or input"},
			{"non-string-data", []any{map[string]any{"to": artifact.Address, "data": 123}}, "eth_call data must be a string"},
		} {
			t.Run(tc.name, func(t *testing.T) {
				var response map[string]any
				doRPC(t, server.URL, "eth_call", tc.params, &response)
				rpcError, ok := response["error"].(map[string]any)
				if response["result"] != nil || !ok || rpcError["code"] != float64(-32602) || rpcError["message"] != tc.want {
					t.Fatalf("unexpected response: %v, want invalid params %q", response, tc.want)
				}
			})
		}
	})
	t.Run("missing", func(t *testing.T) {
		var response map[string]any
		doRPC(t, server.URL, "eth_call", []any{map[string]string{"to": "0x" + strings.Repeat("0", 40), "data": selector}, "latest"}, &response)
		rpcError, ok := response["error"].(map[string]any)
		if response["result"] != nil || !ok || rpcError["message"] != "contract not found" {
			t.Fatalf("unexpected unknown-contract response: %v", response)
		}
	})
}

type ideReadFixture struct {
	ContractName, Source, SourceName, BuildInfoID, DeployedBytecode string
	MethodIdentifiers                                               map[string]string
}

func registerIDEReadFixture(t *testing.T, filename, name string) (*chain.Devnet, chain.ContractArtifact, map[string]string) {
	t.Helper()
	raw, err := os.ReadFile("../chain/testdata/" + filename)
	if err != nil {
		t.Fatal(err)
	}
	var fixture ideReadFixture
	if err := json.Unmarshal(raw, &fixture); err != nil {
		t.Fatal(err)
	}
	if name != "" {
		fixture.ContractName = name
		fixture.SourceName = "contracts/" + name + ".sol"
		fixture.BuildInfoID = name
	}
	t.Chdir(t.TempDir())
	write := func(name string, data []byte) {
		t.Helper()
		if err := os.MkdirAll(filepath.Dir(name), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(name, data, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	writeJSON := func(name string, value any) {
		t.Helper()
		data, err := json.Marshal(value)
		if err != nil {
			t.Fatal(err)
		}
		write(name, data)
	}
	artifactPath := "artifacts/" + fixture.SourceName + "/" + fixture.ContractName + ".json"
	write("hardhat.config.ts", nil)
	var diskArtifact map[string]any
	if err := json.Unmarshal(raw, &diskArtifact); err != nil {
		t.Fatal(err)
	}
	diskArtifact["contractName"] = fixture.ContractName
	diskArtifact["sourceName"] = fixture.SourceName
	diskArtifact["buildInfoId"] = fixture.BuildInfoID
	writeJSON(artifactPath, diskArtifact)
	writeJSON("artifacts/build-info/"+fixture.BuildInfoID+".json", map[string]any{
		"solcVersion": "0.8.24",
		"input":       map[string]any{"sources": map[string]any{fixture.SourceName: map[string]string{"content": fixture.Source}}},
	})
	var functions []map[string]any
	for signature, selector := range fixture.MethodIdentifiers {
		functions = append(functions, map[string]any{
			"signature": signature, "selector": "0x" + selector,
			"bytecodeSelectorMatched": strings.Contains(fixture.DeployedBytecode, selector),
		})
	}
	writeJSON("artifacts/ynx-selector-metadata.json", map[string]any{
		"artifacts": map[string]any{artifactPath: map[string]any{"functions": functions}},
	})
	d := chain.NewDevnet(chain.DefaultNetworkConfig("devnet"))
	const deployer = "ynx_test_ide_compiled_read"
	if _, err := d.Faucet(deployer, 10); err != nil {
		t.Fatal(err)
	}
	artifact, _, err := d.DeployContract(deployer, fixture.ContractName, fixture.Source)
	if err != nil || artifact.CompilerArtifact == nil || !artifact.CompilerArtifact.CompilerExecuted {
		t.Fatalf("expected compiler-backed fixture, got %s (%v)", artifact.ArtifactKind, err)
	}
	return d, artifact, fixture.MethodIdentifiers
}

func TestIDEDevnetEthCallUsesCaller(t *testing.T) {
	d, artifact, methods := registerIDEReadFixture(t, "ide-caller-context.json", "PreviewCaller")
	server := httptest.NewServer(NewServer(d))
	defer server.Close()

	selector := methods["currentCaller()"]
	if len(selector) != 8 {
		t.Fatal("missing compiler selector for currentCaller()")
	}
	const caller = "0x000102030405060708090a0b0c0d0e0f10111213"
	nativeCaller, err := accountaddress.Encode(caller)
	if err != nil {
		t.Fatal(err)
	}
	nativeTarget, err := accountaddress.Encode(artifact.Address)
	if err != nil {
		t.Fatal(err)
	}
	badChecksum := nativeCaller[:len(nativeCaller)-1] + "q"
	if badChecksum == nativeCaller {
		badChecksum = nativeCaller[:len(nativeCaller)-1] + "p"
	}
	zeroAddress := "0x" + strings.Repeat("0", 40)
	for _, tc := range []struct{ name, from, target, want string }{
		{"explicit-caller", caller, artifact.Address, caller[2:]},
		{"copied-address", " " + strings.ToUpper(caller) + " ", artifact.Address, caller[2:]},
		{"zero-address", zeroAddress, artifact.Address, zeroAddress[2:]},
		{"native-caller", nativeCaller, artifact.Address, caller[2:]},
		{"native-caller-and-target", " " + strings.ToUpper(nativeCaller) + " ", nativeTarget, caller[2:]},
	} {
		t.Run(tc.name, func(t *testing.T) {
			call := map[string]string{"to": tc.target, "data": "0x" + selector, "from": tc.from}
			assertRPCResultValue(t, server.URL, "eth_call", []any{call, "latest"}, "0x"+strings.Repeat("0", 24)+tc.want)
		})
	}
	t.Run("omitted-caller", func(t *testing.T) {
		var response map[string]any
		call := map[string]string{"to": artifact.Address, "data": "0x" + selector}
		doRPC(t, server.URL, "eth_call", []any{call, "latest"}, &response)
		rpcError, ok := response["error"].(map[string]any)
		if _, hasResult := response["result"]; hasResult || !ok || rpcError["code"] != float64(-32603) ||
			!strings.HasSuffix(strings.TrimSpace(fmt.Sprint(rpcError["message"])), "static caller context unavailable") {
			t.Fatalf("unexpected response without caller: %v", response)
		}
	})
	for _, tc := range []struct {
		name string
		from any
	}{
		{"blank-caller", " "}, {"short-caller", "0x1234"}, {"non-hex-caller", "0xg" + caller[3:]}, {"number-caller", 123}, {"null-caller", nil},
		{"native-caller-mixed-case", "Y" + nativeCaller[1:]}, {"native-caller-bad-checksum", badChecksum},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var response map[string]any
			call := map[string]any{"to": artifact.Address, "data": "0x" + selector, "from": tc.from}
			doRPC(t, server.URL, "eth_call", []any{call, "latest"}, &response)
			rpcError, ok := response["error"].(map[string]any)
			if _, hasResult := response["result"]; hasResult || !ok || rpcError["code"] != float64(-32602) ||
				rpcError["message"] != "eth_call from must be a 20-byte hex address" {
				t.Fatalf("unexpected response for invalid caller: %v", response)
			}
		})
	}
	t.Run("public-network", func(t *testing.T) {
		cfg := chain.DefaultNetworkConfig("devnet")
		cfg.IsPublicNet = true
		public := httptest.NewServer(NewServer(chain.NewDevnet(cfg)))
		defer public.Close()
		for _, from := range []string{caller, nativeCaller} {
			var response map[string]any
			call := map[string]string{"to": artifact.Address, "data": "0x" + selector, "from": from}
			doRPC(t, public.URL, "eth_call", []any{call, "latest"}, &response)
			rpcError, ok := response["error"].(map[string]any)
			if _, hasResult := response["result"]; hasResult || !ok || rpcError["code"] != float64(-32602) ||
				rpcError["message"] != "eth_call from is supported only on the local devnet" {
				t.Fatalf("unexpected response on public-network configuration: %v", response)
			}
		}
	})

}

func TestIDEDevnetReadWithCalldata(t *testing.T) {
	d, artifact, methods := registerIDEReadFixture(t, "ide-caller-context.json", "PreviewCaller")
	server := httptest.NewServer(NewServer(d))
	defer server.Close()

	const caller = "0x000102030405060708090a0b0c0d0e0f10111213"
	selector := methods["currentCaller()"]
	if len(selector) != 8 {
		t.Fatal("missing compiler selector for currentCaller()")
	}
	calldata := "0x" + selector
	var want chain.ContractCallResult
	doJSON(t, http.MethodPost, server.URL+"/ide/call", map[string]string{
		"address": artifact.Address, "function": calldata, "caller": caller,
	}, http.StatusOK, &want)
	for _, input := range []string{calldata, strings.ToUpper(selector), " \t" + strings.ToUpper(calldata) + "\r\n"} {
		var got chain.ContractCallResult
		doJSON(t, http.MethodPost, server.URL+"/ide/call", map[string]string{
			"address": artifact.Address, "calldata": input, "caller": caller,
		}, http.StatusOK, &got)
		if !reflect.DeepEqual(got, want) {
			t.Fatalf("calldata preview differs from function preview: %+v vs %+v", got, want)
		}
	}

	for _, tc := range []struct {
		name     string
		calldata any
		function string
		message  string
	}{
		{"conflicting-inputs", calldata, "currentCaller", "IDE call accepts either function or calldata"},
		{"short", "0xab", "", "IDE call calldata must be hex bytes including a 4-byte selector"},
		{"odd-length", calldata + "f", "", "IDE call calldata must be hex bytes including a 4-byte selector"},
		{"non-hex", "0x1234567z", "", "IDE call calldata must be hex bytes including a 4-byte selector"},
		{"null", nil, "", "IDE call calldata must be hex bytes including a 4-byte selector"},
		{"number", 7, "", "IDE call calldata must be hex bytes including a 4-byte selector"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var response map[string]string
			doJSON(t, http.MethodPost, server.URL+"/ide/call", map[string]any{
				"address": artifact.Address, "calldata": tc.calldata, "function": tc.function,
			}, http.StatusBadRequest, &response)
			if len(response) != 1 || response["error"] != tc.message {
				t.Fatalf("unexpected calldata error: %v", response)
			}
		})
	}
}

func TestIDEDevnetReadUsesCaller(t *testing.T) {
	d, artifact, methods := registerIDEReadFixture(t, "ide-caller-context.json", "PreviewCaller")
	server := httptest.NewServer(NewServer(d))
	defer server.Close()

	const caller = "0x000102030405060708090a0b0c0d0e0f10111213"
	nativeCaller, err := accountaddress.Encode(caller)
	if err != nil {
		t.Fatal(err)
	}
	badCallerChecksum := nativeCaller[:len(nativeCaller)-1] + "q"
	if badCallerChecksum == nativeCaller {
		badCallerChecksum = nativeCaller[:len(nativeCaller)-1] + "p"
	}
	selector := methods["currentCaller()"]
	if len(selector) != 8 {
		t.Fatal("missing compiler selector for currentCaller()")
	}
	for _, tc := range []struct{ name, function, callerInput, want string }{
		{"name", "currentCaller", caller, caller},
		{"native-caller-lowercase", "currentCaller", nativeCaller, caller},
		{"native-caller-uppercase", " currentCaller ( ) ", " " + strings.ToUpper(nativeCaller) + " ", caller},
		{"signature", " currentCaller ( ) ", " " + strings.ToUpper(caller) + " ", caller},
		{"selector", "0x" + selector, "0x" + strings.Repeat("0", 40), "0x" + strings.Repeat("0", 40)},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var got chain.ContractCallResult
			doJSON(t, http.MethodPost, server.URL+"/ide/call", map[string]string{
				"address": artifact.Address, "function": tc.function, "caller": tc.callerInput,
			}, http.StatusOK, &got)
			if got.ReturnValue != tc.want || got.EncodedResult != "0x"+strings.Repeat("0", 24)+tc.want[2:] ||
				got.ExecutionStatus != "evm_opcode_interpreter_staticcall_subset" {
				t.Fatalf("unexpected caller preview: %+v", got)
			}
		})
	}
	t.Run("native-contract-detail", func(t *testing.T) {
		alias, err := accountaddress.Encode(artifact.Address)
		if err != nil {
			t.Fatal(err)
		}
		missing, err := accountaddress.Encode("0x" + strings.Repeat("0", 40))
		if err != nil {
			t.Fatal(err)
		}
		badChecksum := alias[:len(alias)-1] + "q"
		if badChecksum == alias {
			badChecksum = alias[:len(alias)-1] + "p"
		}
		var canonical json.RawMessage
		doJSON(t, http.MethodGet, server.URL+"/contracts/"+artifact.Address, nil, http.StatusOK, &canonical)
		var contract chain.ContractArtifact
		if err := json.Unmarshal(canonical, &contract); err != nil || contract.Address != artifact.Address || contract.CompilerArtifact == nil {
			t.Fatalf("unexpected canonical contract: %s (%v)", canonical, err)
		}
		for _, tc := range []struct {
			name, address string
			status        int
		}{
			{"copied-hex", " " + strings.ToUpper(artifact.Address) + " ", http.StatusOK},
			{"lowercase", alias, http.StatusOK},
			{"uppercase-padded", " " + strings.ToUpper(alias) + " ", http.StatusOK},
			{"mixed-case", "Y" + alias[1:], http.StatusNotFound},
			{"wrong-checksum", badChecksum, http.StatusNotFound},
			{"absent", missing, http.StatusNotFound},
		} {
			t.Run(tc.name, func(t *testing.T) {
				var got json.RawMessage
				doJSON(t, http.MethodGet, server.URL+"/contracts/"+url.PathEscape(tc.address), nil, tc.status, &got)
				want := string(canonical)
				if tc.status == http.StatusNotFound {
					want = `{"error":"contract not found"}`
				}
				if string(got) != want {
					t.Fatalf("unexpected contract detail: %s, want %s", got, want)
				}
			})
		}
	})
	t.Run("native-target", func(t *testing.T) {
		alias, err := accountaddress.Encode(artifact.Address)
		if err != nil {
			t.Fatal(err)
		}
		badChecksum := alias[:len(alias)-1] + "q"
		if badChecksum == alias {
			badChecksum = alias[:len(alias)-1] + "p"
		}
		for _, tc := range []struct {
			name    string
			address string
			status  int
		}{
			{"lowercase", alias, http.StatusOK},
			{"uppercase-padded", " " + strings.ToUpper(alias) + " ", http.StatusOK},
			{"mixed-case", "Y" + alias[1:], http.StatusBadRequest},
			{"bad-checksum", badChecksum, http.StatusBadRequest},
		} {
			t.Run(tc.name, func(t *testing.T) {
				input := map[string]string{"address": tc.address, "function": "currentCaller", "caller": caller}
				if tc.status == http.StatusBadRequest {
					var body map[string]string
					doJSON(t, http.MethodPost, server.URL+"/ide/call", input, tc.status, &body)
					if len(body) != 1 || body["error"] != "contract not found" {
						t.Fatalf("unexpected invalid-target response: %v", body)
					}
					return
				}
				var got chain.ContractCallResult
				doJSON(t, http.MethodPost, server.URL+"/ide/call", input, tc.status, &got)
				if got.ReturnValue != caller || got.EncodedResult != "0x"+strings.Repeat("0", 24)+caller[2:] {
					t.Fatalf("unexpected native target preview: %+v", got)
				}
			})
		}
	})
	t.Run("omitted-caller", func(t *testing.T) {
		var body map[string]string
		doJSON(t, http.MethodPost, server.URL+"/ide/call", map[string]string{
			"address": artifact.Address, "function": "currentCaller",
		}, http.StatusBadRequest, &body)
		if body["error"] != "static caller context unavailable" {
			t.Fatalf("unexpected missing-caller response %v", body)
		}
	})
	for _, tc := range []struct {
		name   string
		caller any
	}{
		{"blank-caller", " "}, {"short-caller", "0x1234"}, {"non-hex-caller", "0xg" + caller[3:]},
		{"numeric-caller", 123}, {"null-caller", nil},
		{"native-caller-mixed-case", "Y" + nativeCaller[1:]},
		{"native-caller-bad-checksum", badCallerChecksum},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var body map[string]string
			doJSON(t, http.MethodPost, server.URL+"/ide/call", map[string]any{
				"address": artifact.Address, "function": "currentCaller", "caller": tc.caller,
			}, http.StatusBadRequest, &body)
			if len(body) != 1 || body["error"] != "IDE call caller must be a 20-byte hex address" {
				t.Fatalf("unexpected invalid-caller response %v", body)
			}
		})
	}
	t.Run("public-network", func(t *testing.T) {
		cfg := chain.DefaultNetworkConfig("devnet")
		cfg.IsPublicNet = true
		public := httptest.NewServer(NewServer(chain.NewDevnet(cfg)))
		defer public.Close()
		for _, input := range []string{caller, nativeCaller} {
			var body map[string]string
			doJSON(t, http.MethodPost, public.URL+"/ide/call", map[string]string{
				"address": artifact.Address, "function": "currentCaller", "caller": input,
			}, http.StatusBadRequest, &body)
			if body["error"] != "IDE call caller is supported only on the local devnet" {
				t.Fatalf("unexpected public-network response %v", body)
			}
		}
	})
}

func TestIDEDevnetEthCallNativeTarget(t *testing.T) {
	d, artifact, methods := registerIDEReadFixture(t, "ide-block-time.json", "PreviewBlockTime")
	alias, err := accountaddress.Encode(artifact.Address)
	if err != nil {
		t.Fatal(err)
	}
	absent, err := accountaddress.Encode("0x0000000000000000000000000000000000000000")
	if err != nil {
		t.Fatal(err)
	}
	badChecksum := alias[:len(alias)-1] + "q"
	if badChecksum == alias {
		badChecksum = alias[:len(alias)-1] + "p"
	}
	server := httptest.NewServer(NewServer(d))
	defer server.Close()
	selector := methods["observedTime()"]
	if len(selector) != 8 {
		t.Fatal("missing compiler selector for observedTime()")
	}
	params := func(target string) []any {
		return []any{map[string]string{"to": target, "data": "0x" + selector}, "latest"}
	}
	var preview chain.ContractCallResult
	doJSON(t, http.MethodPost, server.URL+"/ide/call", map[string]string{
		"address": alias, "function": "observedTime",
	}, http.StatusOK, &preview)
	want := fmt.Sprintf("0x%064x", d.LatestBlock().Time.Unix())
	if preview.EncodedResult != want {
		t.Fatalf("unexpected named preview: %+v", preview)
	}
	checkMissing := func(t *testing.T, serverURL, target string) {
		t.Helper()
		var response map[string]any
		doRPC(t, serverURL, "eth_call", params(target), &response)
		rpcErr, ok := response["error"].(map[string]any)
		if _, result := response["result"]; result || !ok || rpcErr["code"] != float64(-32603) ||
			rpcErr["message"] != "contract not found" {
			t.Fatalf("unexpected unresolved target response: %v", response)
		}
	}
	t.Run("canonical", func(t *testing.T) {
		assertRPCResultValue(t, server.URL, "eth_call", params(artifact.Address), want)
	})
	t.Run("native-address", func(t *testing.T) {
		assertRPCResultValue(t, server.URL, "eth_call", params(alias), want)
	})
	t.Run("uppercase-padded", func(t *testing.T) {
		assertRPCResultValue(t, server.URL, "eth_call", params(" "+strings.ToUpper(alias)+" "), want)
	})
	for _, tc := range []struct{ name, target string }{
		{"mixed-case", "Y" + alias[1:]},
		{"wrong-checksum", badChecksum},
		{"absent-contract", absent},
	} {
		t.Run(tc.name, func(t *testing.T) {
			checkMissing(t, server.URL, tc.target)
		})
	}
	t.Run("public-rpc", func(t *testing.T) {
		public := newServerWithConfig(d, ServerConfig{})
		public.networkConfig.IsPublicNet = true
		endpoint := httptest.NewServer(public.withHeaders(public.mux))
		defer endpoint.Close()
		assertRPCResultValue(t, endpoint.URL, "eth_call", params(artifact.Address), want)
		checkMissing(t, endpoint.URL, alias)
	})
}

func TestIDEDevnetDeployRejectsAbstractTarget(t *testing.T) {
	t.Chdir(t.TempDir())
	d := chain.NewDevnet(chain.DefaultNetworkConfig("devnet"))
	server := httptest.NewServer(NewServer(d))
	defer server.Close()

	const source = `pragma solidity ^0.8.24;
abstract /* base class */ contract Base {
    function marker() external pure returns (uint256) { return 7; }
}
contract Concrete is Base {
    function value() external pure returns (uint256) { return 9; }
}`
	const deployer = "ynx_test_abstract_target"
	if _, err := d.Faucet(deployer, 10); err != nil {
		t.Fatal(err)
	}

	t.Run("abstract-target", func(t *testing.T) {
		var result compileResult
		doJSON(t, http.MethodPost, server.URL+"/ide/compile", map[string]string{
			"name": "Base", "source": source,
		}, http.StatusOK, &result)
		if !result.OK || result.Name != "Base" || len(result.Warnings) != 0 {
			t.Fatalf("unexpected source analysis: %+v", result)
		}
		doJSON(t, http.MethodPost, server.URL+"/ide/deploy", map[string]string{
			"name": "Base", "source": source, "deployer": deployer,
		}, http.StatusBadRequest, &result)
		if result.OK || result.Name != "Base" ||
			!reflect.DeepEqual(result.Errors, []string{"abstract contract Base cannot be deployed"}) {
			t.Fatalf("unexpected abstract deployment response: %+v", result)
		}
	})

	t.Run("concrete-subclass", func(t *testing.T) {
		// The original fixture credit must still cover the concrete deployment.
		var result struct{ Contract chain.ContractArtifact }
		doJSON(t, http.MethodPost, server.URL+"/ide/deploy", map[string]string{
			"name": "Concrete", "source": source, "deployer": deployer,
		}, http.StatusCreated, &result)
		if result.Contract.Name != "Concrete" {
			t.Fatalf("unexpected deployed contract: %q", result.Contract.Name)
		}
		var preview chain.ContractCallResult
		doJSON(t, http.MethodPost, server.URL+"/ide/call", map[string]string{
			"address": result.Contract.Address, "function": "value",
		}, http.StatusOK, &preview)
		if preview.ReturnValue != "9" {
			t.Fatalf("unexpected concrete subclass preview: %+v", preview)
		}
	})
}

func TestIDEDevnetDeployRejectsUnterminatedSource(t *testing.T) {
	t.Chdir(t.TempDir())
	d := chain.NewDevnet(chain.DefaultNetworkConfig("devnet"))
	server := httptest.NewServer(NewServer(d))
	defer server.Close()
	const valid = `pragma solidity ^0.8.24;
contract Draft {
    string private constant Label = "an \"escaped\" quote";
    function value() external pure returns (uint256) { return 7; }
}`
	for _, tc := range []struct{ name, suffix, message string }{
		{"block-comment", " /* unfinished", "source has an unterminated Solidity block comment"},
		{"double-quote", " \"unfinished", "source has an unterminated Solidity string"},
		{"single-quote", " 'unfinished\\", "source has an unterminated Solidity string"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			deployer := "ynx_test_complete_source_" + tc.name
			if _, err := d.Faucet(deployer, 10); err != nil {
				t.Fatal(err)
			}
			request := map[string]string{"name": "Draft", "deployer": deployer, "source": valid + tc.suffix}
			t.Run("draft", func(t *testing.T) {
				var rejected compileResult
				doJSON(t, http.MethodPost, server.URL+"/ide/deploy", request, http.StatusBadRequest, &rejected)
				if rejected.OK || !reflect.DeepEqual(rejected.Errors, []string{tc.message}) {
					t.Fatalf("unexpected draft response: %+v", rejected)
				}
			})
			t.Run("corrected", func(t *testing.T) {
				request["source"] = valid + " /* complete */ // end of file"
				var deployed struct{ Contract chain.ContractArtifact }
				doJSON(t, http.MethodPost, server.URL+"/ide/deploy", request, http.StatusCreated, &deployed)
				var preview chain.ContractCallResult
				doJSON(t, http.MethodPost, server.URL+"/ide/call", map[string]string{
					"address": deployed.Contract.Address, "function": "value",
				}, http.StatusOK, &preview)
				if preview.ReturnValue != "7" {
					t.Fatalf("unexpected corrected preview: %+v", preview)
				}
			})
		})
	}
}

func TestIDEDevnetDeployRejectsUnbalancedBraces(t *testing.T) {
	t.Chdir(t.TempDir())
	d := chain.NewDevnet(chain.DefaultNetworkConfig("devnet"))
	server := httptest.NewServer(NewServer(d))
	defer server.Close()

	const source = `pragma solidity ^0.8.24;
contract Draft {
    string private constant Marker = "{";
    /* } */
    function value() external pure returns (uint256) { return 7; }
}`
	for _, tc := range []struct{ name, source string }{
		{"missing-close", strings.TrimSuffix(source, "}")},
		{"extra-close", source + "}"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			deployer := "ynx_test_balanced_source_" + tc.name
			if _, err := d.Faucet(deployer, 10); err != nil {
				t.Fatal(err)
			}
			t.Run("draft", func(t *testing.T) {
				var rejected compileResult
				doJSON(t, http.MethodPost, server.URL+"/ide/deploy", map[string]string{
					"name": "Draft", "source": tc.source, "deployer": deployer,
				}, http.StatusBadRequest, &rejected)
				if rejected.OK || !reflect.DeepEqual(rejected.Errors, []string{"source has unbalanced Solidity braces"}) {
					t.Fatalf("unexpected draft response: %+v", rejected)
				}
			})
			t.Run("corrected", func(t *testing.T) {
				var deployed struct{ Contract chain.ContractArtifact }
				doJSON(t, http.MethodPost, server.URL+"/ide/deploy", map[string]string{
					"name": "Draft", "source": source, "deployer": deployer,
				}, http.StatusCreated, &deployed)
				var preview chain.ContractCallResult
				doJSON(t, http.MethodPost, server.URL+"/ide/call", map[string]string{
					"address": deployed.Contract.Address, "function": "value",
				}, http.StatusOK, &preview)
				if preview.ReturnValue != "7" {
					t.Fatalf("unexpected corrected preview: %+v", preview)
				}
			})
		})
	}
}

func TestIDEDevnetDeployRejectsDuplicateContractTarget(t *testing.T) {
	t.Chdir(t.TempDir())
	d := chain.NewDevnet(chain.DefaultNetworkConfig("devnet"))
	server := httptest.NewServer(NewServer(d))
	defer server.Close()

	const valid = "pragma solidity ^0.8.24; contract Draft { function value() external pure returns (uint256) { return 7; } }"
	for _, tc := range []struct{ name, source string }{
		{"concrete", valid + " contract Draft {}"},
		{"abstract-first", "abstract contract Draft {} " + valid},
		{"abstract-last", valid + " abstract contract Draft {}"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			deployer := "ynx_test_unique_contract_" + tc.name
			if _, err := d.Faucet(deployer, 10); err != nil {
				t.Fatal(err)
			}
			request := map[string]string{"name": "Draft", "source": tc.source, "deployer": deployer}
			t.Run("duplicate", func(t *testing.T) {
				var rejected compileResult
				doJSON(t, http.MethodPost, server.URL+"/ide/deploy", request, http.StatusBadRequest, &rejected)
				if rejected.OK || !reflect.DeepEqual(rejected.Errors, []string{"source declares more than one contract named Draft"}) {
					t.Fatalf("unexpected duplicate declaration response: %+v", rejected)
				}
			})
			t.Run("corrected", func(t *testing.T) {
				request["source"] = valid + " contract Other {}"
				var deployed struct{ Contract chain.ContractArtifact }
				doJSON(t, http.MethodPost, server.URL+"/ide/deploy", request, http.StatusCreated, &deployed)
				var read chain.ContractCallResult
				doJSON(t, http.MethodPost, server.URL+"/ide/call", map[string]string{
					"address": deployed.Contract.Address, "function": "value",
				}, http.StatusOK, &read)
				if deployed.Contract.Name != "Draft" || read.ReturnValue != "7" {
					t.Fatalf("unexpected corrected deployment or preview: %q %+v", deployed.Contract.Name, read)
				}
			})
		})
	}
}

func TestIDEDevnetDeployRequiresContractBody(t *testing.T) {
	t.Chdir(t.TempDir())
	d := chain.NewDevnet(chain.DefaultNetworkConfig("devnet"))
	server := httptest.NewServer(NewServer(d))
	defer server.Close()

	const deployer = "ynx_test_complete_contract_body"
	if _, err := d.Faucet(deployer, 10); err != nil {
		t.Fatal(err)
	}
	const header = "pragma solidity ^0.8.24; contract Draft"
	var rejected compileResult
	doJSON(t, http.MethodPost, server.URL+"/ide/deploy", map[string]string{
		"name": "Draft", "source": header + "; contract Other {}", "deployer": deployer,
	}, http.StatusBadRequest, &rejected)
	if rejected.OK || !reflect.DeepEqual(rejected.Errors, []string{"source does not declare the requested contract Draft"}) {
		t.Fatalf("unexpected deployment preflight: %+v", rejected)
	}

	var deployed struct{ Contract chain.ContractArtifact }
	const corrected = "pragma solidity ^0.8.24; abstract contract Base {} contract Draft is Base /* body follows */ { function value() external pure returns (uint256) { return 7; } }"
	doJSON(t, http.MethodPost, server.URL+"/ide/deploy", map[string]string{
		"name": "Draft", "source": corrected, "deployer": deployer,
	}, http.StatusCreated, &deployed)
	var preview chain.ContractCallResult
	doJSON(t, http.MethodPost, server.URL+"/ide/call", map[string]string{
		"address": deployed.Contract.Address, "function": "value",
	}, http.StatusOK, &preview)
	if deployed.Contract.Name != "Draft" || preview.ReturnValue != "7" {
		t.Fatalf("unexpected corrected deployment: %q %+v", deployed.Contract.Name, preview)
	}
}

func TestIDEDevnetDeployRequiresTopLevelContract(t *testing.T) {
	t.Chdir(t.TempDir())
	d := chain.NewDevnet(chain.DefaultNetworkConfig("devnet"))
	server := httptest.NewServer(NewServer(d))
	defer server.Close()

	const deployer = "ynx_test_top_level_declaration"
	if _, err := d.Faucet(deployer, 10); err != nil {
		t.Fatal(err)
	}
	const draft = `pragma solidity ^0.8.24;
contract Outer {
    contract Nested {}
}`
	t.Run("nested-draft", func(t *testing.T) {
		var result compileResult
		doJSON(t, http.MethodPost, server.URL+"/ide/deploy", map[string]string{
			"name": "Nested", "source": draft, "deployer": deployer,
		}, http.StatusBadRequest, &result)
		if result.OK || !reflect.DeepEqual(result.Errors, []string{"source does not declare the requested contract Nested"}) {
			t.Fatalf("unexpected nested declaration response: %+v", result)
		}
	})

	const valid = `pragma solidity ^0.8.24;
contract Outer {
    string private constant Marker = "{";
    /* { */
}
contract Selected {
    function value() external pure returns (uint256) { return 7; }
}`
	t.Run("later-top-level-contract", func(t *testing.T) {
		var deployed struct{ Contract chain.ContractArtifact }
		doJSON(t, http.MethodPost, server.URL+"/ide/deploy", map[string]string{
			"name": "Selected", "source": valid, "deployer": deployer,
		}, http.StatusCreated, &deployed)
		var preview chain.ContractCallResult
		doJSON(t, http.MethodPost, server.URL+"/ide/call", map[string]string{
			"address": deployed.Contract.Address, "function": "value",
		}, http.StatusOK, &preview)
		if deployed.Contract.Name != "Selected" || preview.ReturnValue != "7" {
			t.Fatalf("unexpected top-level deployment and preview: %q %+v", deployed.Contract.Name, preview)
		}
	})
}

func TestIDEDevnetDeployRequiresDeclaredContract(t *testing.T) {
	t.Chdir(t.TempDir())
	d := chain.NewDevnet(chain.DefaultNetworkConfig("devnet"))
	server := httptest.NewServer(NewServer(d))
	defer server.Close()

	const source = `pragma solidity ^0.8.24;
interface PreviewInterface {}
contract First {}
// contract PreviousName {}
contract /* selected target */ Second {
    function value() external pure returns (uint256) { return 7; }
}`
	for _, name := range []string{"PreviousName", "PreviewInterface", "second"} {
		t.Run(name, func(t *testing.T) {
			deployer := "ynx_test_deploy_preflight_" + name
			if _, err := d.Faucet(deployer, 10); err != nil {
				t.Fatal(err)
			}
			var result compileResult
			doJSON(t, http.MethodPost, server.URL+"/ide/deploy", map[string]string{
				"name": name, "source": source, "deployer": deployer,
			}, http.StatusBadRequest, &result)
			if result.OK || result.Name != name ||
				!reflect.DeepEqual(result.Errors, []string{"source does not declare the requested contract " + name}) {
				t.Fatalf("unexpected deployment preflight: %+v", result)
			}
		})
	}

	t.Run("later-declaration", func(t *testing.T) {
		const deployer = "ynx_test_deploy_preflight"
		if _, err := d.Faucet(deployer, 10); err != nil {
			t.Fatal(err)
		}
		var result struct{ Contract chain.ContractArtifact }
		doJSON(t, http.MethodPost, server.URL+"/ide/deploy", map[string]string{
			"name": "Second", "source": source, "deployer": deployer,
		}, http.StatusCreated, &result)
		if result.Contract.Name != "Second" || result.Contract.Address == "" {
			t.Fatalf("unexpected deployment: %+v", result)
		}
		var preview chain.ContractCallResult
		doJSON(t, http.MethodPost, server.URL+"/ide/call", map[string]string{
			"address": result.Contract.Address, "function": "value",
		}, http.StatusOK, &preview)
		if preview.ReturnValue != "7" {
			t.Fatalf("unexpected preview: %+v", preview)
		}
	})
}

func TestIDEDevnetDeployUsesCompiledName(t *testing.T) {
	d, registered, _ := registerIDEReadFixture(t, "ide-block-time.json", "PreviewBlockTime")
	payload, err := os.ReadFile(registered.CompilerArtifact.ArtifactPath)
	if err != nil {
		t.Fatal(err)
	}
	var fixture ideReadFixture
	if err := json.Unmarshal(payload, &fixture); err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(NewServer(d))
	defer server.Close()

	const deployer = "ynx_test_compiled_deployment"
	if _, err := d.Faucet(deployer, 10); err != nil {
		t.Fatal(err)
	}
	t.Run("padded-name", func(t *testing.T) {
		request := map[string]string{"deployer": deployer, "name": "  PreviewBlockTime \t", "source": fixture.Source}
		var compiled compileResult
		doJSON(t, http.MethodPost, server.URL+"/ide/compile", map[string]string{"name": request["name"], "source": fixture.Source}, http.StatusOK, &compiled)
		if compiled.Name != "PreviewBlockTime" || compiled.CompilerArtifact == nil {
			t.Fatalf("compile did not find the pinned artifact: %+v", compiled)
		}
		var response struct{ Contract chain.ContractArtifact }
		doJSON(t, http.MethodPost, server.URL+"/ide/deploy", request, http.StatusCreated, &response)
		deployed := response.Contract
		if deployed.Name != compiled.Name || deployed.CompilerArtifact == nil ||
			deployed.ArtifactHash != compiled.ArtifactHash || deployed.SourceHash != compiled.SourceHash ||
			deployed.DeployedBytecodeHash != compiled.DeployedBytecodeHash {
			t.Fatalf("deployment differs from compiler result: name=%q artifact=%q", deployed.Name, deployed.ArtifactKind)
		}
		assertRPCResultValue(t, server.URL, "eth_getCode", []any{deployed.Address, "latest"}, fixture.DeployedBytecode)
		var preview chain.ContractCallResult
		doJSON(t, http.MethodPost, server.URL+"/ide/call", map[string]string{
			"address": deployed.Address, "function": "observedTime",
		}, http.StatusOK, &preview)
		if preview.EncodedResult != fmt.Sprintf("0x%064x", d.LatestBlock().Time.Unix()) ||
			preview.ExecutionStatus != "evm_opcode_interpreter_staticcall_subset" {
			t.Fatalf("unexpected preview: %+v", preview)
		}
	})
	t.Run("missing-name", func(t *testing.T) {
		var response map[string]string
		doJSON(t, http.MethodPost, server.URL+"/ide/deploy", map[string]string{
			"deployer": deployer, "name": " \t ", "source": fixture.Source,
		}, http.StatusBadRequest, &response)
		if response["error"] != "deployer, name, and source are required" {
			t.Fatalf("unexpected missing-name response: %v", response)
		}
	})
}

func TestIDEDevnetDeployWithSourcePadding(t *testing.T) {
	d, original, _ := registerIDEReadFixture(t, "ide-block-time.json", "PreviewBlockTime")
	raw, err := os.ReadFile(original.CompilerArtifact.ArtifactPath)
	if err != nil {
		t.Fatal(err)
	}
	var fixture ideReadFixture
	if err := json.Unmarshal(raw, &fixture); err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(NewServer(d))
	defer server.Close()

	pasted := " \r\n" + strings.TrimSpace(fixture.Source) + "\n\t "
	var compiled compileResult
	doJSON(t, http.MethodPost, server.URL+"/ide/compile", map[string]string{
		"name": original.Name, "source": pasted,
	}, http.StatusOK, &compiled)
	if compiled.CompilerArtifact == nil || compiled.DeployedBytecodeHash != original.DeployedBytecodeHash ||
		compiled.SourceHash == original.SourceHash {
		t.Fatalf("padded source compiled as %q with source hash %q, want original bytecode with the submitted source hash", compiled.ArtifactKind, compiled.SourceHash)
	}

	const deployer = "ynx_test_pasted_source"
	if _, err := d.Faucet(deployer, 10); err != nil {
		t.Fatal(err)
	}
	var deployed struct{ Contract chain.ContractArtifact }
	doJSON(t, http.MethodPost, server.URL+"/ide/deploy", map[string]string{
		"name": original.Name, "source": pasted, "deployer": deployer,
	}, http.StatusCreated, &deployed)
	if deployed.Contract.CompilerArtifact == nil || deployed.Contract.ArtifactHash != compiled.ArtifactHash ||
		deployed.Contract.SourceHash != compiled.SourceHash {
		t.Fatalf("padded deployment does not match preflight: %+v", deployed.Contract)
	}
	assertRPCResultValue(t, server.URL, "eth_getCode", []any{deployed.Contract.Address, "latest"}, fixture.DeployedBytecode)
	var preview chain.ContractCallResult
	doJSON(t, http.MethodPost, server.URL+"/ide/call", map[string]string{
		"address": deployed.Contract.Address, "function": "observedTime",
	}, http.StatusOK, &preview)
	if preview.EncodedResult != fmt.Sprintf("0x%064x", d.LatestBlock().Time.Unix()) {
		t.Fatalf("padded source preview: %+v", preview)
	}

	edited := strings.Replace(pasted, "return block.timestamp;", "return block.timestamp + 1;", 1)
	if edited == pasted {
		t.Fatal("fixture does not contain the expected return expression")
	}
	var unmatched compileResult
	doJSON(t, http.MethodPost, server.URL+"/ide/compile", map[string]string{
		"name": original.Name, "source": edited,
	}, http.StatusOK, &unmatched)
	if unmatched.CompilerArtifact != nil || unmatched.ArtifactKind != "source-analyzer-artifact" {
		t.Fatalf("edited source matched the original compiler artifact: %+v", unmatched)
	}

	// A second matching artifact makes the padding-only fallback ambiguous.
	otherPath := filepath.Join(filepath.Dir(original.CompilerArtifact.ArtifactPath), "z-second.json")
	var other map[string]any
	if err := json.Unmarshal(raw, &other); err != nil {
		t.Fatal(err)
	}
	const otherBuildID = "PreviewBlockTimeSecond"
	other["buildInfoId"] = otherBuildID
	writeJSONFile := func(path string, value any) {
		t.Helper()
		payload, err := json.Marshal(value)
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, payload, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	writeJSONFile(otherPath, other)
	buildInfoPath := filepath.Join("artifacts", "build-info", otherBuildID+".json")
	writeBuildInfo := func(source string) {
		t.Helper()
		writeJSONFile(buildInfoPath, map[string]any{
			"solcVersion": "0.8.24",
			"input": map[string]any{"sources": map[string]map[string]string{
				original.CompilerArtifact.SourceName: {"content": source},
			}},
		})
	}
	t.Run("ambiguous-padding", func(t *testing.T) {
		writeBuildInfo(fixture.Source)
		var result compileResult
		doJSON(t, http.MethodPost, server.URL+"/ide/compile", map[string]string{
			"name": original.Name, "source": pasted,
		}, http.StatusOK, &result)
		if result.CompilerArtifact != nil || result.ArtifactKind != "source-analyzer-artifact" {
			t.Fatalf("ambiguous padding selected a compiler artifact: %+v", result)
		}
	})
	t.Run("exact-match-takes-priority", func(t *testing.T) {
		writeBuildInfo(pasted)
		var result compileResult
		doJSON(t, http.MethodPost, server.URL+"/ide/compile", map[string]string{
			"name": original.Name, "source": pasted,
		}, http.StatusOK, &result)
		if result.CompilerArtifact == nil || result.CompilerArtifact.ArtifactPath != filepath.ToSlash(otherPath) {
			t.Fatalf("exact source match did not take priority: %+v", result.CompilerArtifact)
		}
	})
}

func TestIDEDevnetReadCompiledCode(t *testing.T) {
	d, artifact, methods := registerIDEReadFixture(t, "ide-block-time.json", "PreviewBlockTime")
	path := artifact.CompilerArtifact.ArtifactPath
	original, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var fixture ideReadFixture
	if err := json.Unmarshal(original, &fixture); err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(NewServer(d))
	defer server.Close()

	t.Run("latest", func(t *testing.T) {
		assertRPCResultValue(t, server.URL, "eth_getCode", []any{artifact.Address, "latest"}, fixture.DeployedBytecode)
		assertRPCResultValue(t, server.URL, "eth_getCode", []any{artifact.Address}, fixture.DeployedBytecode)
		assertRPCResultValue(t, server.URL, "eth_getCode", []any{artifact.Address, "pending"}, fixture.DeployedBytecode)
		assertRPCResultValue(t, server.URL, "eth_call", []any{map[string]string{
			"to": artifact.Address, "data": "0x" + methods["observedTime()"],
		}, "latest"}, fmt.Sprintf("0x%064x", d.LatestBlock().Time.Unix()))
	})
	t.Run("copied-hex-address", func(t *testing.T) {
		for _, tc := range []struct{ name, target, tag, want string }{
			{"padded", " \t" + artifact.Address + "\r\n", "latest", fixture.DeployedBytecode},
			{"uppercase-prefix", "0X" + artifact.Address[2:], "latest", fixture.DeployedBytecode},
			{"padded-uppercase", " " + strings.ToUpper(artifact.Address) + " ", "pending", fixture.DeployedBytecode},
			{"absent", " 0X0000000000000000000000000000000000000123 ", "latest", "0x"},
		} {
			t.Run(tc.name, func(t *testing.T) {
				assertRPCResultValue(t, server.URL, "eth_getCode", []any{tc.target, tc.tag}, tc.want)
			})
		}
		for _, target := range []any{" 0X000000000000000000000000000000000000012g ", "0X01", 123} {
			var response map[string]any
			doRPC(t, server.URL, "eth_getCode", []any{target, "latest"}, &response)
			assertRPCErrorCode(t, response, -32602)
			if _, ok := response["result"]; ok {
				t.Fatalf("invalid hex address returned a result: %v", response)
			}
		}
	})
	t.Run("native-target", func(t *testing.T) {
		alias, err := accountaddress.Encode(artifact.Address)
		if err != nil {
			t.Fatal(err)
		}
		absent, err := accountaddress.Encode("0x0000000000000000000000000000000000000123")
		if err != nil {
			t.Fatal(err)
		}
		t.Run("compiled-code", func(t *testing.T) {
			for _, target := range []string{alias, " " + strings.ToUpper(alias) + " "} {
				assertRPCResultValue(t, server.URL, "eth_getCode", []any{target, "latest"}, fixture.DeployedBytecode)
			}
		})
		t.Run("absent-contract", func(t *testing.T) {
			assertRPCResultValue(t, server.URL, "eth_getCode", []any{absent, "pending"}, "0x")
		})
		badChecksum := alias[:len(alias)-1] + "q"
		if badChecksum == alias {
			badChecksum = alias[:len(alias)-1] + "p"
		}
		for _, tc := range []struct{ name, address string }{
			{"mixed-case", "Y" + alias[1:]},
			{"invalid-checksum", badChecksum},
		} {
			t.Run(tc.name, func(t *testing.T) {
				var response map[string]any
				doRPC(t, server.URL, "eth_getCode", []any{tc.address, "latest"}, &response)
				assertRPCErrorCode(t, response, -32602)
				if _, hasResult := response["result"]; hasResult {
					t.Fatalf("invalid address returned a result: %v", response)
				}
			})
		}
	})
	t.Run("absent", func(t *testing.T) {
		const unused = "0x0000000000000000000000000000000000000123"
		assertRPCResultValue(t, server.URL, "eth_getCode", []any{unused, "latest"}, "0x")
	})
	t.Run("unsupported-state", func(t *testing.T) {
		var response map[string]any
		doRPC(t, server.URL, "eth_getCode", []any{artifact.Address, "0x0"}, &response)
		rpcErr, ok := response["error"].(map[string]any)
		if _, result := response["result"]; result || !ok || rpcErr["code"] != float64(-32602) {
			t.Fatalf("historical query returned %v", response)
		}
	})
	checkUnavailable := func(t *testing.T, address, message string) {
		t.Helper()
		var response map[string]any
		doRPC(t, server.URL, "eth_getCode", []any{address, "latest"}, &response)
		rpcErr, ok := response["error"].(map[string]any)
		if _, result := response["result"]; result || !ok || rpcErr["code"] != float64(-32004) || rpcErr["message"] != message {
			t.Fatalf("expected %q, got %v", message, response)
		}
	}
	t.Run("source-only", func(t *testing.T) {
		const source = "contract SourceOnly { function ping() external pure returns (uint256) { return 7; } }"
		const deployer = "ynx_test_source_only"
		if _, err := d.Faucet(deployer, 10); err != nil {
			t.Fatal(err)
		}
		local, _, err := d.DeployContract(deployer, "SourceOnly", source)
		if err != nil || local.CompilerArtifact != nil {
			t.Fatalf("deploy source-only fixture: %v", err)
		}
		checkUnavailable(t, local.Address, "contract has no Ethereum runtime bytecode representation")
	})
	t.Run("rebuilt-or-missing", func(t *testing.T) {
		var changed map[string]any
		if err := json.Unmarshal(original, &changed); err != nil {
			t.Fatal(err)
		}
		changed["deployedBytecode"] = fixture.DeployedBytecode + "00"
		rebuilt, err := json.Marshal(changed)
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, rebuilt, 0o600); err != nil {
			t.Fatal(err)
		}
		checkUnavailable(t, artifact.Address, "local runtime bytecode does not match the deployed artifact")
		const mismatch = "local runtime bytecode does not match the deployed artifact"
		t.Run("named-preview", func(t *testing.T) {
			var preview map[string]any
			doJSON(t, http.MethodPost, server.URL+"/ide/call", map[string]string{
				"address": artifact.Address, "function": "observedTime",
			}, http.StatusBadRequest, &preview)
			if preview["error"] != mismatch || preview["encodedResult"] != nil {
				t.Fatalf("unexpected preview of rebuilt bytecode: %v", preview)
			}
		})
		t.Run("eth-call", func(t *testing.T) {
			var response map[string]any
			doRPC(t, server.URL, "eth_call", []any{map[string]string{
				"to": artifact.Address, "data": "0x" + methods["observedTime()"],
			}, "latest"}, &response)
			rpcErr, ok := response["error"].(map[string]any)
			if _, result := response["result"]; result || !ok || rpcErr["message"] != mismatch {
				t.Fatalf("unexpected eth_call of rebuilt bytecode: %v", response)
			}
		})
		if err := os.Remove(path); err != nil {
			t.Fatal(err)
		}
		checkUnavailable(t, artifact.Address, "local deployed bytecode artifact is unavailable")
		if err := os.WriteFile(path, original, 0o600); err != nil {
			t.Fatal(err)
		}
		assertRPCResultValue(t, server.URL, "eth_getCode", []any{artifact.Address, "latest"}, fixture.DeployedBytecode)
		assertRPCResultValue(t, server.URL, "eth_call", []any{map[string]string{
			"to": artifact.Address, "data": "0x" + methods["observedTime()"],
		}, "latest"}, fmt.Sprintf("0x%064x", d.LatestBlock().Time.Unix()))
	})
}

func TestIDEDevnetReadBlockTime(t *testing.T) {
	d, artifact, methods := registerIDEReadFixture(t, "ide-block-time.json", "PreviewBlockTime")
	selector := methods["observedTime()"]
	if len(selector) != 8 {
		t.Fatal("missing compiler selector for observedTime()")
	}
	server := httptest.NewServer(NewServer(d))
	defer server.Close()

	timestamp := d.LatestBlock().Time.Unix()
	encoded := fmt.Sprintf("0x%064x", timestamp)
	var got chain.ContractCallResult
	doJSON(t, http.MethodPost, server.URL+"/ide/call", map[string]string{
		"address": artifact.Address, "function": "observedTime",
	}, http.StatusOK, &got)
	if got.ReturnValue != fmt.Sprint(timestamp) || got.EncodedResult != encoded ||
		got.ExecutionStatus != "evm_opcode_interpreter_staticcall_subset" {
		t.Fatalf("unexpected preview: %+v", got)
	}
	assertRPCResultValue(t, server.URL, "eth_call", []any{map[string]string{
		"to": artifact.Address, "data": "0x" + selector,
	}, "latest"}, encoded)
}

func TestIDEDevnetReadSelfCodeSize(t *testing.T) {
	const filename = "ide-self-code-size.json"
	payload, err := os.ReadFile("../chain/testdata/" + filename)
	if err != nil {
		t.Fatal(err)
	}
	var fixture ideReadFixture
	if err := json.Unmarshal(payload, &fixture); err != nil {
		t.Fatal(err)
	}
	size := (len(fixture.DeployedBytecode) - 2) / 2
	d, artifact, methods := registerIDEReadFixture(t, filename, "PreviewSelfCodeSize")
	server := httptest.NewServer(NewServer(d))
	defer server.Close()

	t.Run("ide-preview", func(t *testing.T) {
		var get chain.ContractCallResult
		doJSON(t, http.MethodPost, server.URL+"/ide/call", map[string]string{
			"address": artifact.Address, "function": "size",
		}, http.StatusOK, &get)
		if get.ReturnValue != fmt.Sprint(size) || get.EncodedResult != fmt.Sprintf("0x%064x", size) {
			t.Fatalf("unexpected preview: %+v", get)
		}
	})
	t.Run("rpc", func(t *testing.T) {
		assertRPCResultValue(t, server.URL, "eth_call", []any{map[string]string{
			"to": artifact.Address, "data": "0x" + methods["size()"],
		}, "latest"}, fmt.Sprintf("0x%064x", size))
	})
	t.Run("bytecode-hash", func(t *testing.T) {
		code, err := hex.DecodeString(strings.TrimPrefix(fixture.DeployedBytecode, "0x"))
		if err != nil {
			t.Fatal(err)
		}
		digest := sha3.NewLegacyKeccak256()
		_, _ = digest.Write(code)
		want := "0x" + hex.EncodeToString(digest.Sum(nil))
		var got chain.ContractCallResult
		doJSON(t, http.MethodPost, server.URL+"/ide/call", map[string]string{
			"address": artifact.Address, "function": "codeHash",
		}, http.StatusOK, &got)
		if got.ReturnValue != want || got.EncodedResult != want {
			t.Fatalf("unexpected hash preview: %+v", got)
		}
		assertRPCResultValue(t, server.URL, "eth_call", []any{map[string]string{
			"to": artifact.Address, "data": "0x" + methods["codeHash()"],
		}, "latest"}, want)
	})
	t.Run("complete-bytecode", func(t *testing.T) {
		var got chain.ContractCallResult
		doJSON(t, http.MethodPost, server.URL+"/ide/call", map[string]string{
			"address": artifact.Address, "function": "codeBytes",
		}, http.StatusOK, &got)
		if got.ReturnValue != fixture.DeployedBytecode || got.ExecutionStatus != "evm_opcode_interpreter_staticcall_subset" {
			t.Fatalf("unexpected bytecode preview (%d bytes, status %q)", len(got.ReturnValue)/2-1, got.ExecutionStatus)
		}
		selector := methods["codeBytes()"]
		if len(selector) != 8 {
			t.Fatal("missing codeBytes compiler selector")
		}
		padding := (32 - size%32) % 32
		abi := fmt.Sprintf("0x%064x%064x%s%s", 32, size, fixture.DeployedBytecode[2:], strings.Repeat("00", padding))
		if got.EncodedResult != abi {
			t.Fatal("preview did not retain the complete ABI encoding")
		}
		var rawPreview chain.ContractCallResult
		doJSON(t, http.MethodPost, server.URL+"/ide/call", map[string]string{
			"address": artifact.Address, "calldata": "0x" + selector,
		}, http.StatusOK, &rawPreview)
		if !reflect.DeepEqual(rawPreview, got) {
			t.Fatal("explicit calldata preview differed from the named preview")
		}
		assertRPCResultValue(t, server.URL, "eth_call", []any{map[string]string{
			"to": artifact.Address, "data": "0x" + selector,
		}, "latest"}, abi)
	})
}

func TestIDEDevnetReadScalarReturn(t *testing.T) {
	d, artifact, methods := registerIDEReadFixture(t, "ide-scalar-return.json", "PreviewScalarReturn")
	server := httptest.NewServer(NewServer(d))
	defer server.Close()

	word := func(value uint64) string { return fmt.Sprintf("%064x", value) }
	for _, tc := range []struct{ name, signature, input, raw, display string }{
		{"bool-false", "flagWord(uint256)", word(0), word(0), "false"},
		{"bool-true", "flagWord(uint256)", word(1), word(1), "true"},
		{"bool-noncanonical", "flagWord(uint256)", word(2), word(2), "0x" + word(2)},
		{"uint8-max", "narrowWord(uint256)", word(255), word(255), "255"},
		{"uint8-overflow", "narrowWord(uint256)", word(256), word(256), "0x" + word(256)},
		{"uint256-trailing-word", "extendedWord()", "", word(7) + word(9), "0x" + word(7) + word(9)},
		{"int8-trailing-word", "extendedSigned()", "", strings.Repeat("f", 64) + word(9), "0x" + strings.Repeat("f", 64) + word(9)},
		{"short-scalar", "shortScalar()", "", "7d", "0x7d"},
		{"short-bytes", "shortBytes()", "", "7d", "0x7d"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			selector := methods[tc.signature]
			if len(selector) != 8 {
				t.Fatalf("missing compiler selector for %s", tc.signature)
			}
			calldata := "0x" + selector + tc.input
			raw := "0x" + tc.raw
			assertRPCResultValue(t, server.URL, "eth_call", []any{map[string]string{
				"to": artifact.Address, "data": calldata,
			}, "latest"}, raw)
			var got chain.ContractCallResult
			doJSON(t, http.MethodPost, server.URL+"/ide/call", map[string]string{
				"address": artifact.Address, "function": calldata,
			}, http.StatusOK, &got)
			if got.EncodedResult != raw || got.ReturnValue != tc.display ||
				got.ExecutionStatus != "evm_opcode_interpreter_staticcall_subset" {
				t.Fatalf("preview returned %+v, want display %q with raw bytes %q", got, tc.display, raw)
			}
		})
	}
}

func TestIDEDevnetReadTransientStorage(t *testing.T) {
	d, artifact, methods := registerIDEReadFixture(t, "ide-transient-read.json", "PreviewTransientRead")
	server := httptest.NewServer(NewServer(d))
	defer server.Close()

	want := "0x" + strings.Repeat("0", 64)
	t.Run("named-preview", func(t *testing.T) {
		var got chain.ContractCallResult
		doJSON(t, http.MethodPost, server.URL+"/ide/call", map[string]string{
			"address": artifact.Address, "function": "readCurrent",
		}, http.StatusOK, &got)
		if got.ReturnValue != "0" || got.EncodedResult != want || got.ExecutionStatus != "evm_opcode_interpreter_staticcall_subset" {
			t.Fatalf("unexpected preview: %+v", got)
		}
	})
	t.Run("calldata-rpc", func(t *testing.T) {
		selector := methods["readSlot(bytes32)"]
		if len(selector) != 8 {
			t.Fatal("missing readSlot compiler selector")
		}
		assertRPCResultValue(t, server.URL, "eth_call", []any{map[string]string{
			"to": artifact.Address, "data": "0x" + selector + strings.Repeat("0", 63) + "7",
		}, "latest"}, want)
	})
}

func TestIDEDevnetReadStepBudget(t *testing.T) {
	d, artifact, methods := registerIDEReadFixture(t, "ide-step-budget.json", "PreviewStepBudget")
	server := httptest.NewServer(NewServer(d))
	defer server.Close()
	const budget = "local EVM subset exceeded step limit"
	selector := methods["longPreview()"]
	if len(selector) != 8 {
		t.Fatal("missing compiler selector for longPreview()")
	}

	t.Run("within-budget", func(t *testing.T) {
		var preview chain.ContractCallResult
		doJSON(t, http.MethodPost, server.URL+"/ide/call", map[string]string{
			"address": artifact.Address, "function": "shortPreview",
		}, http.StatusOK, &preview)
		if preview.EncodedResult != fmt.Sprintf("0x%064x", 7) || preview.OpcodeStepCount == 0 ||
			preview.ExecutionStatus != "evm_opcode_interpreter_staticcall_subset" {
			t.Fatalf("unexpected short preview: %+v", preview)
		}
	})
	t.Run("named-preview", func(t *testing.T) {
		var response map[string]any
		doJSON(t, http.MethodPost, server.URL+"/ide/call", map[string]string{
			"address": artifact.Address, "function": "longPreview",
		}, http.StatusBadRequest, &response)
		if len(response) != 1 || response["error"] != budget {
			t.Fatalf("unexpected named budget response: %v", response)
		}
	})
	t.Run("rpc", func(t *testing.T) {
		var response map[string]any
		doRPC(t, server.URL, "eth_call", []any{map[string]string{
			"to": artifact.Address, "data": "0x" + selector,
		}, "latest"}, &response)
		assertRPCErrorCode(t, response, -32603)
		rpcErr := response["error"].(map[string]any)
		_, hasResult := response["result"]
		_, hasData := rpcErr["data"]
		const rpcMessage = "artifact-backed local EVM subset does not support this calldata/staticcall path: " + budget
		if hasResult || hasData || rpcErr["message"] != rpcMessage {
			t.Fatalf("unexpected RPC budget response: %v", response)
		}
	})
}

func TestIDEDevnetReadInvalidOpcode(t *testing.T) {
	d, artifact, methods := registerIDEReadFixture(t, "ide-invalid.json", "PreviewInvalid")
	server := httptest.NewServer(NewServer(d))
	defer server.Close()
	if len(methods["check(bool)"]) != 8 || len(methods["stop()"]) != 8 {
		t.Fatal("missing compiler selectors")
	}

	const fault = "local IDE execution halted on INVALID opcode"
	check := "0x" + methods["check(bool)"]
	assertRPCResultValue(t, server.URL, "eth_call", []any{map[string]string{
		"to": artifact.Address, "data": check + fmt.Sprintf("%064x", 0),
	}, "latest"}, fmt.Sprintf("0x%064x", 7))

	t.Run("named-preview", func(t *testing.T) {
		var result map[string]any
		doJSON(t, http.MethodPost, server.URL+"/ide/call", map[string]string{
			"address": artifact.Address, "function": "stop",
		}, http.StatusBadRequest, &result)
		if len(result) != 1 || result["error"] != fault {
			t.Fatalf("unexpected named INVALID result: %v", result)
		}
	})
	t.Run("rpc", func(t *testing.T) {
		var response map[string]any
		doRPC(t, server.URL, "eth_call", []any{map[string]string{
			"to": artifact.Address, "data": check + fmt.Sprintf("%064x", 1),
		}, "latest"}, &response)
		assertRPCErrorCode(t, response, -32603)
		rpcErr := response["error"].(map[string]any)
		_, hasResult := response["result"]
		_, hasData := rpcErr["data"]
		if hasResult || hasData || rpcErr["message"] != fault {
			t.Fatalf("unexpected RPC INVALID result: %v", response)
		}
	})
}

func TestIDEDevnetReadReturnsRevertData(t *testing.T) {
	d, artifact, methods := registerIDEReadFixture(t, "ide-preview-panics.json", "")
	server := httptest.NewServer(NewServer(d))
	defer server.Close()

	const word9 = "0000000000000000000000000000000000000000000000000000000000000009"
	allocation := "0x" + methods["allocationSize(uint256)"]
	assertRPCResultValue(t, server.URL, "eth_call", []any{map[string]string{"to": artifact.Address, "data": allocation + word9}, "latest"}, "0x"+word9)
	t.Run("ide-success", func(t *testing.T) {
		var got chain.ContractCallResult
		doJSON(t, http.MethodPost, server.URL+"/ide/call", map[string]string{
			"address": artifact.Address, "function": allocation + word9,
		}, http.StatusOK, &got)
		if got.ReturnValue != "9" || got.EncodedResult != "0x"+word9 {
			t.Fatalf("unexpected successful IDE read: %+v", got)
		}
	})
	oversized := allocation + strings.Repeat("0", 47) + "1" + strings.Repeat("0", 16)
	for _, tc := range []struct{ name, calldata, function, code, reason string }{
		{"allocation", oversized, oversized, "41", "memory allocation exceeds Solidity limits"},
		{"callback", "0x" + methods["callBeforeAssignment()"], "callBeforeAssignment", "51", "uninitialized internal function pointer"},
	} {
		want := "0x4e487b71" + strings.Repeat("0", 62) + tc.code
		message := "local EVM subset execution reverted: Panic(0x" + tc.code + "): " + tc.reason
		t.Run("rpc-"+tc.name, func(t *testing.T) {
			var response map[string]any
			doRPC(t, server.URL, "eth_call", []any{map[string]string{"to": artifact.Address, "data": tc.calldata}, "latest"}, &response)
			rpcError, ok := response["error"].(map[string]any)
			if !ok || response["result"] != nil || rpcError["code"] != float64(-32603) ||
				rpcError["message"] != message || rpcError["data"] != want {
				t.Fatalf("unexpected RPC response: %v, want ABI payload %s", response, want)
			}
		})
		t.Run("ide-"+tc.name, func(t *testing.T) {
			var response map[string]string
			doJSON(t, http.MethodPost, server.URL+"/ide/call", map[string]string{
				"address": artifact.Address, "function": tc.function,
			}, http.StatusBadRequest, &response)
			if response["error"] != message || response["revertData"] != want {
				t.Fatalf("unexpected IDE response: %v, want ABI payload %s", response, want)
			}
		})
	}
	t.Run("ide-unknown-function", func(t *testing.T) {
		var response map[string]string
		doJSON(t, http.MethodPost, server.URL+"/ide/call", map[string]string{
			"address": artifact.Address, "function": "unknownFunction",
		}, http.StatusBadRequest, &response)
		if len(response) != 1 || response["error"] != "function not found in local contract artifact" {
			t.Fatalf("unexpected unknown function response: %v", response)
		}
	})
}

func TestIDECounterCompileRequiresShanghai(t *testing.T) {
	const sourcePath = "contracts/devtools/SampleEVMWriteCounter.sol"
	const artifactPath = "artifacts/" + sourcePath + "/SampleEVMWriteCounter.json"
	root := testRepoRoot(t)
	artifact, err := os.ReadFile(filepath.Join(root, artifactPath))
	if os.IsNotExist(err) {
		t.Skip("Hardhat counter artifact not built")
	}
	if err != nil {
		t.Fatal(err)
	}
	var artifactInfo struct {
		BuildInfoID string `json:"buildInfoId"`
	}
	if err := json.Unmarshal(artifact, &artifactInfo); err != nil {
		t.Fatal(err)
	}
	buildPath := filepath.Join("artifacts", "build-info", artifactInfo.BuildInfoID+".json")
	build, err := os.ReadFile(filepath.Join(root, buildPath))
	if err != nil {
		t.Fatal(err)
	}
	outputPath := filepath.Join("artifacts", "build-info", artifactInfo.BuildInfoID+".output.json")
	compilerOutput, err := os.ReadFile(filepath.Join(root, outputPath))
	if err != nil {
		t.Fatal(err)
	}
	source, err := os.ReadFile(filepath.Join(root, sourcePath))
	if err != nil {
		t.Fatal(err)
	}

	t.Chdir(t.TempDir())
	for name, contents := range map[string][]byte{"hardhat.config.ts": {}, artifactPath: artifact} {
		if err := os.MkdirAll(filepath.Dir(name), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(name, contents, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.MkdirAll(filepath.Dir(buildPath), 0o700); err != nil {
		t.Fatal(err)
	}

	server := httptest.NewServer(NewServer(chain.NewDevnet(chain.DefaultNetworkConfig("devnet"))))
	defer server.Close()
	for _, tc := range []struct {
		name   string
		target string
		output []byte
		change string
		want   string
	}{
		{"shanghai", "shanghai", compilerOutput, "", "pinned-solc-bytecode-artifact"},
		{"paris", "paris", compilerOutput, "", "source-analyzer-artifact"},
		{"missing-target", "", compilerOutput, "", "source-analyzer-artifact"},
		{"mismatched-output", "shanghai", []byte(`{"id":"different-build","output":{}}`), "", "source-analyzer-artifact"},
		{"missing-output", "shanghai", nil, "", "source-analyzer-artifact"},
		{"mismatched-abi", "shanghai", compilerOutput, "abi", "source-analyzer-artifact"},
		{"mismatched-creation-bytecode", "shanghai", compilerOutput, "bytecode", "source-analyzer-artifact"},
		{"mismatched-runtime-bytecode", "shanghai", compilerOutput, "deployedBytecode", "source-analyzer-artifact"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			data := build
			if tc.target != "shanghai" {
				var changed map[string]any
				if err := json.Unmarshal(build, &changed); err != nil {
					t.Fatal(err)
				}
				settings := changed["input"].(map[string]any)["settings"].(map[string]any)
				if tc.target == "" {
					delete(settings, "evmVersion")
				} else {
					settings["evmVersion"] = tc.target
				}
				var err error
				data, err = json.Marshal(changed)
				if err != nil {
					t.Fatal(err)
				}
			}
			if err := os.WriteFile(buildPath, data, 0o600); err != nil {
				t.Fatal(err)
			}
			if tc.output != nil {
				if err := os.WriteFile(outputPath, tc.output, 0o600); err != nil {
					t.Fatal(err)
				}
			} else if err := os.Remove(outputPath); err != nil && !os.IsNotExist(err) {
				t.Fatal(err)
			}
			artifactBytes := artifact
			if tc.change != "" {
				var changed map[string]json.RawMessage
				if err := json.Unmarshal(artifact, &changed); err != nil {
					t.Fatal(err)
				}
				changed[tc.change] = json.RawMessage(`"0x6000"`)
				if tc.change == "abi" {
					changed[tc.change] = json.RawMessage(`[]`)
				}
				var err error
				artifactBytes, err = json.Marshal(changed)
				if err != nil {
					t.Fatal(err)
				}
			}
			if err := os.WriteFile(artifactPath, artifactBytes, 0o600); err != nil {
				t.Fatal(err)
			}
			var result compileResult
			doJSON(t, http.MethodPost, server.URL+"/ide/compile", map[string]string{
				"name": "SampleEVMWriteCounter", "source": string(source),
			}, http.StatusOK, &result)
			if result.ArtifactKind != tc.want || (result.CompilerArtifact != nil) != (tc.want == "pinned-solc-bytecode-artifact") {
				t.Fatalf("artifact kind = %q, want %q (compiler status = %s)", result.ArtifactKind, tc.want, result.CompilerExecutionStatus)
			}
			wantNote := "Bytecode is analyzer metadata"
			if result.CompilerArtifact != nil {
				wantNote = "matched bytecode from an existing pinned Solidity compiler artifact"
			}
			if !strings.Contains(result.TruthfulNote, wantNote) {
				t.Fatalf("preflight note = %q, want it to describe %q", result.TruthfulNote, wantNote)
			}
			if tc.name == "shanghai" {
				var copiedNameResult compileResult
				doJSON(t, http.MethodPost, server.URL+"/ide/compile", map[string]string{
					"name": " \tSampleEVMWriteCounter\r\n", "source": string(source),
				}, http.StatusOK, &copiedNameResult)
				if !reflect.DeepEqual(copiedNameResult, result) {
					t.Fatalf("copied contract name returned %q / %q, canonical name returned %q / %q",
						copiedNameResult.Name, copiedNameResult.ArtifactKind, result.Name, result.ArtifactKind)
				}
				var inferred compileResult
				doJSON(t, http.MethodPost, server.URL+"/ide/compile", map[string]string{"source": string(source)}, http.StatusOK, &inferred)
				if !reflect.DeepEqual(inferred, result) {
					t.Fatalf("compile without a name returned %q / %q, explicit name returned %q / %q",
						inferred.Name, inferred.ArtifactKind, result.Name, result.ArtifactKind)
				}
				// A direct local lookup also accepts the compiler's original, untrimmed source.
				for _, text := range []string{string(source), strings.TrimSpace(string(source))} {
					if inspected := chain.AnalyzeContractSource("SampleEVMWriteCounter", text); inspected.CompilerArtifact == nil ||
						inspected.BytecodeHash != result.BytecodeHash || inspected.DeployedBytecodeHash != result.DeployedBytecodeHash {
						t.Fatalf("source form lost the pinned bytecode: %q", inspected.ArtifactKind)
					}
				}
				exact := chain.AnalyzeContractSource("SampleEVMWriteCounter", string(source))
				if result.SourceHash != exact.SourceHash || result.ArtifactHash != exact.ArtifactHash {
					t.Fatalf("preflight changed the original pinned source identity: source=%s artifact=%s", result.SourceHash, result.ArtifactHash)
				}
				var edited compileResult
				editedSource := strings.Replace(string(source), "\n", "\n\n", 1)
				doJSON(t, http.MethodPost, server.URL+"/ide/compile", map[string]string{
					"name": "SampleEVMWriteCounter", "source": editedSource,
				}, http.StatusOK, &edited)
				if edited.CompilerArtifact != nil || edited.ArtifactKind != "source-analyzer-artifact" || edited.SourceHash == result.SourceHash {
					t.Fatalf("edited source did not fall back to the analyzer: %+v", edited)
				}
			}
		})
	}
}

func TestIDECompileRejectsIncompleteSolidity(t *testing.T) {
	t.Chdir(t.TempDir())
	server := httptest.NewServer(NewServer(chain.NewDevnet(chain.DefaultNetworkConfig("devnet"))))
	defer server.Close()
	const source = `pragma solidity ^0.8.24;
contract Draft {
    string private constant Label = "brace } and escaped \" quote";
    /* this brace is not structural: { */
    function value() external pure returns (uint256) { return 7; }
}`
	for _, target := range []struct{ name, input string }{
		{"named", "Draft"}, {"inferred", ""},
	} {
		t.Run(target.name, func(t *testing.T) {
			request := map[string]string{"source": source}
			if target.input != "" {
				request["name"] = target.input
			}
			for _, draft := range []struct{ name, source, want string }{
				{"missing-close", strings.TrimSuffix(source, "}"), "source has unbalanced Solidity braces"},
				{"extra-close", source + "}", "source has unbalanced Solidity braces"},
				{"open-comment", source + " /* unfinished", "source has an unterminated Solidity block comment"},
				{"open-string", strings.TrimSuffix(source, "}") + `string constant Incomplete = "not yet`, "source has an unterminated Solidity string"},
			} {
				t.Run(draft.name, func(t *testing.T) {
					request["source"] = draft.source
					var result compileResult
					doJSON(t, http.MethodPost, server.URL+"/ide/compile", request, http.StatusBadRequest, &result)
					if result.OK || !reflect.DeepEqual(result.Errors, []string{draft.want}) ||
						result.SourceHash != "" || result.CompilerArtifact != nil ||
						!reflect.DeepEqual(result.Compiler, chain.SolidityCompilerConfig()) {
						t.Fatalf("unexpected draft diagnostic: %+v", result)
					}
				})
			}
			t.Run("corrected", func(t *testing.T) {
				request["source"] = source + "\n// unmatched text: }"
				var result compileResult
				doJSON(t, http.MethodPost, server.URL+"/ide/compile", request, http.StatusOK, &result)
				want := chain.AnalyzeContractSource("Draft", request["source"])
				if !result.OK || result.Name != "Draft" || len(result.Warnings) != 0 ||
					result.SourceHash != want.SourceHash || result.ArtifactKind != "source-analyzer-artifact" {
					t.Fatalf("unexpected corrected preflight: %+v", result)
				}
			})
		})
	}

	t.Run("parentheses", func(t *testing.T) {
		const prefix = "pragma solidity ^0.8.24; "
		for _, tc := range []struct {
			name, target, source string
			wantStatus           int
		}{
			{"unfinished-parameters", "Draft", "contract Draft { function value(uint256 a { return a; } }", http.StatusBadRequest},
			{"unfinished-return-expression", "", "contract Draft { function value() external pure returns (uint256) { return (1 + 2; } }", http.StatusBadRequest},
			{"unmatched-close", "Draft", "contract Draft { function value() external pure returns (uint256) { return 7); } }", http.StatusBadRequest},
			{"unfinished-inheritance", "Draft", "contract Base { constructor(uint256 number) {} } contract Draft is Base((1+2) {}", http.StatusBadRequest},
			{"repaired-with-comments", "", `contract Draft {
				string private constant Label = "(";
				/* extra ) */ function value() external pure returns (uint256) { return (1 + (2 * 3)); }
			}`, http.StatusOK},
			{"nested-inheritance", "Draft", "contract Base { constructor(uint256 number) {} } contract Draft is Base((1+2)) {}", http.StatusOK},
		} {
			t.Run(tc.name, func(t *testing.T) {
				source := prefix + tc.source
				var result compileResult
				doJSON(t, http.MethodPost, server.URL+"/ide/compile", map[string]string{
					"name": tc.target, "source": source,
				}, tc.wantStatus, &result)
				if tc.wantStatus == http.StatusBadRequest {
					if result.OK || !reflect.DeepEqual(result.Errors, []string{"source has unbalanced Solidity parentheses"}) ||
						result.SourceHash != "" || result.CompilerArtifact != nil {
						t.Fatalf("unbalanced parentheses returned %+v", result)
					}
					return
				}
				if !result.OK || result.Name != "Draft" || len(result.Warnings) != 0 ||
					result.SourceHash != chain.AnalyzeContractSource("Draft", source).SourceHash {
					t.Fatalf("balanced source returned %+v", result)
				}
			})
		}
	})
	t.Run("array-brackets", func(t *testing.T) {
		const prefix = "pragma solidity ^0.8.24; "
		for _, tc := range []struct{ name, target, fragment string }{
			{"array-type", "Draft", "uint256[2 values;"},
			{"array-index", "", "uint256[2] values; function read() external view returns (uint256) { return values[0; }"},
			{"unmatched-close", "Draft", "uint256[2]] values;"},
			{"crossed-delimiters", "Draft", "uint256[2] values; function read() external view returns (uint256) { return (values[0)]; }"},
		} {
			t.Run(tc.name, func(t *testing.T) {
				var result compileResult
				doJSON(t, http.MethodPost, server.URL+"/ide/compile", map[string]string{
					"name": tc.target, "source": prefix + "contract Draft {" + tc.fragment + "}",
				}, http.StatusBadRequest, &result)
				if result.OK || !reflect.DeepEqual(result.Errors, []string{"source has unbalanced Solidity square brackets"}) ||
					result.SourceHash != "" || result.CompilerArtifact != nil {
					t.Fatalf("invalid array syntax returned %+v", result)
				}
			})
		}
		const source = prefix + `contract Draft {
			string private constant Label = "[";
			uint256[2][3] values; /* unmatched ] in a comment */
			function read() external view returns (uint256) { return (values[0][1]); }
		}`
		var result compileResult
		doJSON(t, http.MethodPost, server.URL+"/ide/compile", map[string]string{"source": source}, http.StatusOK, &result)
		if !result.OK || result.Name != "Draft" || len(result.Warnings) != 0 ||
			result.SourceHash != chain.AnalyzeContractSource("Draft", source).SourceHash {
			t.Fatalf("valid array syntax returned %+v", result)
		}
	})
	t.Run("code-block-delimiters", func(t *testing.T) {
		const prefix = "pragma solidity ^0.8.24; "
		for _, tc := range []struct{ name, fragment, want string }{
			{"if-condition", "function read() external pure returns (uint256) { if (true { return 1; ) } return 0; }", "braces"},
			{"array-index", "uint256[2] values; function read() external view returns (uint256) { return values[0 } ];", "square brackets"},
			{"return-expression", "function read() external pure returns (uint256) { return (1 + 2 } );", "parentheses"},
		} {
			t.Run(tc.name, func(t *testing.T) {
				var result compileResult
				doJSON(t, http.MethodPost, server.URL+"/ide/compile", map[string]string{
					"name": "Draft", "source": prefix + "contract Draft {" + tc.fragment + "}",
				}, http.StatusBadRequest, &result)
				want := "source has unbalanced Solidity " + tc.want
				if result.OK || result.SourceHash != "" || result.CompilerArtifact != nil ||
					!reflect.DeepEqual(result.Errors, []string{want}) {
					t.Fatalf("crossed code block delimiters returned %+v", result)
				}
			})
		}
		const source = prefix + `contract Draft {
			uint256[2] values;
			string private constant Label = "})]";
			function pick(uint256 x) internal pure returns (uint256) { return x; }
			function read() external view returns (uint256) {
				/* ignored ([{ */ return pick({x: (values[0])});
			}
		}`
		var result compileResult
		doJSON(t, http.MethodPost, server.URL+"/ide/compile", map[string]string{"source": source}, http.StatusOK, &result)
		if !result.OK || result.Name != "Draft" || len(result.Warnings) != 0 ||
			result.SourceHash != chain.AnalyzeContractSource("Draft", source).SourceHash {
			t.Fatalf("valid named arguments returned %+v", result)
		}
	})
	t.Run("declaration-body", func(t *testing.T) {
		const pragma = "pragma solidity ^0.8.24; "
		for _, tc := range []struct {
			caseName, target, draft, corrected, missing string
		}{
			{"contract", "", "contract Draft", "contract Draft {}", "Draft"},
			{"interface", "Reading", "interface Reading;", "interface Reading {}", "Reading"},
			{"library", "", "library Helpers // body to follow", "library Helpers {}", "Helpers"},
			{"inheritance", "Draft", "contract Base { constructor(uint256 x) {} } contract Draft is Base((1 + 2))", "contract Base { constructor(uint256 x) {} } contract Draft is Base((1 + 2)) {}", "Draft"},
			{"followed-by-another-declaration", "Complete", "contract Draft contract Complete {}", "contract Draft {} contract Complete {}", "Draft"},
		} {
			t.Run(tc.caseName, func(t *testing.T) {
				request := map[string]string{"name": tc.target, "source": pragma + tc.draft}
				var rejected compileResult
				doJSON(t, http.MethodPost, server.URL+"/ide/compile", request, http.StatusBadRequest, &rejected)
				want := "Solidity declaration " + tc.missing + " requires a body"
				if rejected.OK || !reflect.DeepEqual(rejected.Errors, []string{want}) || rejected.SourceHash != "" ||
					rejected.CompilerArtifact != nil {
					t.Fatalf("bodyless declaration returned %+v, want %q", rejected, want)
				}
				request["source"] = pragma + tc.corrected
				var result compileResult
				doJSON(t, http.MethodPost, server.URL+"/ide/compile", request, http.StatusOK, &result)
				name := tc.target
				if name == "" {
					name = tc.missing
				}
				wantArtifact := chain.AnalyzeContractSource(name, request["source"])
				if !result.OK || result.Name != name || len(result.Warnings) != 0 || result.SourceHash != wantArtifact.SourceHash {
					t.Fatalf("corrected declaration returned %+v, want %s", result, name)
				}
			})
		}
	})

	t.Run("duplicate-declaration", func(t *testing.T) {
		const pragma = "pragma solidity ^0.8.24; "
		for _, tc := range []struct {
			name, target, declarations string
		}{
			{"named-contract", "Draft", "contract Draft {} contract Draft {}"},
			{"inferred-contract", "", "contract Draft {} contract Draft {}"},
			{"contract-and-interface", "Draft", "interface Draft {} contract Draft {}"},
			{"unselected-library", "Selected", "library Draft {} contract Selected {} library Draft {}"},
		} {
			t.Run(tc.name, func(t *testing.T) {
				var rejected compileResult
				doJSON(t, http.MethodPost, server.URL+"/ide/compile", map[string]string{
					"name": tc.target, "source": pragma + tc.declarations,
				}, http.StatusBadRequest, &rejected)
				want := "source declares more than one Solidity declaration named Draft"
				if rejected.OK || !reflect.DeepEqual(rejected.Errors, []string{want}) ||
					rejected.SourceHash != "" || rejected.CompilerArtifact != nil {
					t.Fatalf("duplicate declaration returned %+v, want %q", rejected, want)
				}
			})
		}
		t.Run("distinct-case-sensitive-names", func(t *testing.T) {
			const source = pragma + `interface draft {} contract Draft {
				string private constant Label = "library Draft {}";
				/* contract Draft {} */
			} library Helpers {}`
			var result compileResult
			doJSON(t, http.MethodPost, server.URL+"/ide/compile", map[string]string{
				"name": "Draft", "source": source,
			}, http.StatusOK, &result)
			if !result.OK || result.Name != "Draft" || len(result.Warnings) != 0 ||
				result.SourceHash != chain.AnalyzeContractSource("Draft", source).SourceHash {
				t.Fatalf("valid declarations returned %+v", result)
			}
		})
	})

}

func TestIDECompileAcceptsSolidityWhitespace(t *testing.T) {
	t.Chdir(t.TempDir())
	devnet := chain.NewDevnet(chain.DefaultNetworkConfig("devnet"))
	server := httptest.NewServer(NewServer(devnet))
	defer server.Close()
	const body = "SpacingDemo { function get() public pure returns (uint256) { return 7; } }"
	for _, test := range []struct {
		name, source string
		status       int
		wantWarning  bool
	}{
		{"ordinary", "pragma solidity ^0.8.24; contract " + body, http.StatusOK, false},
		{"source-file-boundary-whitespace", " \npragma solidity ^0.8.24; contract " + body + "\r\n", http.StatusOK, false},
		{"multiline-contract", "pragma solidity ^0.8.24;\ncontract\r\n\t" + body, http.StatusOK, false},
		{"multiline-pragma", "pragma\t\nsolidity ^0.8.24;\ncontract " + body, http.StatusOK, false},
		{"comment-after-contract", "pragma solidity ^0.8.24; contract/* example */" + body, http.StatusOK, false},
		{"comment-between-pragma-words", "pragma // compiler profile\nsolidity ^0.8.24; contract " + body, http.StatusOK, false},
		{"bare-cr-ends-comment", "pragma solidity ^0.8.24; contract// example\r" + body, http.StatusOK, false},
		{"quoted-pragma", "contract SpacingDemo { string constant Label = 'pragma solidity'; }", http.StatusOK, true},
		{"continued-string-pragma", "contract SpacingDemo { string constant Label = 'example\\\npragma solidity'; }", http.StatusOK, true},
		{"commented-pragma", "// pragma solidity ^0.8.24;\r\ncontract " + body, http.StatusOK, true},
		{"commented-contract", "/* contract " + body + " */", http.StatusBadRequest, false},
		{"missing-pragma", "contract " + body, http.StatusOK, true},
		{"missing-contract", "pragma solidity ^0.8.24;", http.StatusBadRequest, false},
	} {
		t.Run(test.name, func(t *testing.T) {
			var result compileResult
			doJSON(t, http.MethodPost, server.URL+"/ide/compile", map[string]string{"name": "SpacingDemo", "source": test.source}, test.status, &result)
			if test.status == http.StatusBadRequest {
				if result.OK || len(result.Errors) != 1 || result.Errors[0] != "source must contain a Solidity contract declaration" ||
					!reflect.DeepEqual(result.Compiler, chain.SolidityCompilerConfig()) {
					t.Fatalf("missing contract result: %+v", result)
				}
				return
			}
			expectedSource := chain.AnalyzeContractSource("SpacingDemo", test.source).SourceHash
			if !result.OK || result.SourceHash != expectedSource || result.ArtifactKind != "source-analyzer-artifact" || result.CompilerArtifact != nil {
				t.Fatalf("ordinary preflight did not retain the original source and analyzer result: %+v", result)
			}
			if test.wantWarning {
				if len(result.Warnings) != 1 || result.Warnings[0] != "missing pragma solidity declaration" {
					t.Fatalf("missing pragma warning: %v", result.Warnings)
				}
			} else if len(result.Warnings) != 0 {
				t.Fatalf("unexpected preflight warning: %v", result.Warnings)
			}
		})
	}
	t.Run("empty-source", func(t *testing.T) {
		var result compileResult
		doJSON(t, http.MethodPost, server.URL+"/ide/compile", map[string]string{"name": "SpacingDemo", "source": " \t\n"}, http.StatusBadRequest, &result)
		if result.OK || result.Name != "SpacingDemo" || len(result.Errors) != 1 || result.Errors[0] != "source is required" ||
			!reflect.DeepEqual(result.Compiler, chain.SolidityCompilerConfig()) {
			t.Fatalf("empty source result: %+v", result)
		}
	})
	t.Run("deploy-preflight", func(t *testing.T) {
		const deployer = "ynx_ide_preflight_fixture"
		baseURL := server.URL + "/ide/deploy"
		for _, tc := range []struct{ source, message string }{
			{" \t", "source is required"},
			{"pragma solidity ^0.8.24; interface Example {}", "source must contain a Solidity contract declaration"},
			{"pragma solidity ^0.8.24; library Example {}", "source must contain a Solidity contract declaration"},
			{"// contract Example {}", "source must contain a Solidity contract declaration"},
		} {
			var result compileResult
			doJSON(t, http.MethodPost, baseURL, map[string]string{"deployer": deployer, "name": "Example", "source": tc.source}, http.StatusBadRequest, &result)
			if result.OK || result.Name != "Example" || !reflect.DeepEqual(result.Errors, []string{tc.message}) ||
				!reflect.DeepEqual(result.Compiler, chain.SolidityCompilerConfig()) || !strings.Contains(result.TruthfulNote, "preflight") {
				t.Fatalf("unexpected deployment preflight response: %+v", result)
			}
		}
		const source = "  contract Example { uint256 public count; constructor(uint256 initial) { count = initial; } function ping() public pure returns (uint256) { return 7; } }\n"
		var compiled compileResult
		doJSON(t, http.MethodPost, server.URL+"/ide/compile", map[string]string{"name": "Example", "source": source}, http.StatusOK, &compiled)
		var rejected struct{ Error string }
		doJSON(t, http.MethodPost, baseURL, map[string]string{"deployer": deployer, "name": "Example", "source": source}, http.StatusBadRequest, &rejected)
		if rejected.Error != "insufficient balance for contract deployment fee" {
			t.Fatalf("unexpected valid-source rejection: %+v", rejected)
		}
		if _, err := devnet.Faucet(deployer, 100); err != nil {
			t.Fatal(err)
		}
		var deployed struct {
			Contract    chain.ContractArtifact
			Transaction chain.Transaction
		}
		doJSON(t, http.MethodPost, baseURL, map[string]any{"deployer": deployer, "name": "Example", "source": source, "constructorArgs": []string{"7"}}, http.StatusCreated, &deployed)
		contract := deployed.Contract
		word := "0x" + strings.Repeat("0", 64)
		if contract.Address == "" || contract.Name != "Example" || contract.SourceHash != chain.AnalyzeContractSource("Example", source).SourceHash ||
			contract.RuntimeStorage[word] != word[:len(word)-1]+"7" || deployed.Transaction.Fee != 10 {
			t.Fatalf("unexpected deployment: %+v", deployed)
		}
		if compiled.SourceHash != contract.SourceHash || compiled.ArtifactHash != contract.ArtifactHash ||
			compiled.BytecodeHash != contract.BytecodeHash || compiled.DeployedBytecodeHash != contract.DeployedBytecodeHash {
			t.Fatalf("compiling and deploying the same source produced different artifact identities: compile source=%s artifact=%s, deploy source=%s artifact=%s",
				compiled.SourceHash, compiled.ArtifactHash, contract.SourceHash, contract.ArtifactHash)
		}
		var stored chain.ContractArtifact
		doJSON(t, http.MethodGet, server.URL+"/contracts/"+contract.Address, nil, http.StatusOK, &stored)
		if !reflect.DeepEqual(stored, contract) {
			t.Fatalf("stored contract differs from deployment: %+v", stored)
		}
		t.Run("copied-address", func(t *testing.T) {
			copied := strings.ToUpper(contract.Address)
			pathAddress := "%20" + copied + "%20"
			var copyLookup chain.ContractArtifact
			doJSON(t, http.MethodGet, server.URL+"/contracts/"+pathAddress, nil, http.StatusOK, &copyLookup)
			if !reflect.DeepEqual(stored, copyLookup) {
				t.Fatalf("copied address returned a different contract: %+v", copyLookup)
			}
			var evidence chain.ContractVerificationEvidence
			doJSON(t, http.MethodGet, server.URL+"/ide/verifier/"+pathAddress, nil, http.StatusOK, &evidence)
			if evidence.Address != contract.Address || evidence.SourceHash != contract.SourceHash {
				t.Fatalf("copied address changed the verifier record: %+v", evidence)
			}
			var call chain.ContractCallResult
			doJSON(t, http.MethodPost, server.URL+"/ide/call", map[string]string{"address": " " + copied + " ", "function": "ping"}, http.StatusOK, &call)
			if call.Address != contract.Address || call.ReturnValue != "7" {
				t.Fatalf("copied address returned a different call result: %+v", call)
			}
			for _, path := range []string{"/contracts/", "/ide/verifier/"} {
				var missing map[string]string
				doJSON(t, http.MethodGet, server.URL+path+"not-an-address", nil, http.StatusNotFound, &missing)
				if missing["error"] != "contract not found" {
					t.Fatalf("unexpected lookup error: %v", missing)
				}
			}
		})
	})
	t.Run("overloaded-read", func(t *testing.T) {
		const deployer = "ynx_ide_overload_fixture"
		const source = "pragma solidity ^0.8.24; contract Counter { " +
			"function read() public pure returns (uint256) { return 7; } " +
			"function read(uint256 x) public pure returns (uint256) { return 9; } " +
			"function read(uint256 x, bool enabled) public pure returns (uint256) { return 11; } " +
			"function unique() public pure returns (uint256) { return 4; } }"
		if _, err := devnet.Faucet(deployer, 100); err != nil {
			t.Fatal(err)
		}
		var deployed struct{ Contract chain.ContractArtifact }
		doJSON(t, http.MethodPost, server.URL+"/ide/deploy", map[string]string{
			"deployer": deployer, "name": "Counter", "source": source,
		}, http.StatusCreated, &deployed)

		params := map[string]string{"address": deployed.Contract.Address, "function": " read "}
		var ambiguity map[string]string
		doJSON(t, http.MethodPost, server.URL+"/ide/call", params, http.StatusBadRequest, &ambiguity)
		if ambiguity["error"] != "function name is overloaded; use a full signature or selector" {
			t.Fatalf("unexpected ambiguity response: %v", ambiguity)
		}

		for _, function := range deployed.Contract.Functions {
			argument, spaced, want := function.Signature, "read ( )", "7"
			switch function.Signature {
			case "read(uint256)":
				spaced, want = "read( uint256 )", "9"
			case "read(uint256,bool)":
				spaced, want = "read ( uint256 , bool )", "11"
			case "unique()":
				argument, spaced, want = "unique", "unique ( )", "4"
			}
			for _, form := range []string{argument, spaced, strings.ToUpper(function.Selector)} {
				params["function"] = form
				var result chain.ContractCallResult
				doJSON(t, http.MethodPost, server.URL+"/ide/call", params, http.StatusOK, &result)
				if result.Signature != function.Signature || result.ReturnValue != want {
					t.Fatalf("call %q returned %q = %q, want %q = %q", form, result.Signature, result.ReturnValue, function.Signature, want)
				}
			}
		}
		for _, form := range []string{"re ad(uint256)", "read(uint 256)", "Read( uint256 )", "read( uint )"} {
			params["function"] = form
			var missing map[string]string
			doJSON(t, http.MethodPost, server.URL+"/ide/call", params, http.StatusBadRequest, &missing)
			if missing["error"] != "function not found in local contract artifact" {
				t.Fatalf("unexpected result for %q: %v", form, missing)
			}
		}
	})
	t.Run("integer-abi-result", func(t *testing.T) {
		const deployer = "ynx_ide_uint256_fixture"
		const source = `pragma solidity ^0.8.24;
contract WideResult {
    function carry() public pure returns (uint256) { return 18446744073709551616; }
    function aliasValue() public pure returns (uint) { return 18446744073709551616; }
    function max() public pure returns (uint256) { return 115792089237316195423570985008687907853269984665640564039457584007913129639935; }
    function small() public pure returns (uint256) { return 7; }
    function smallUint64() public pure returns (uint64) { return 7; }
    function narrow() public pure returns (uint16) { return 65535; }
    function wide() public pure returns (uint128) { return 340282366920938463463374607431768211455; }
    function signedNarrow() public pure returns (int8) { return -128; }
    function signedWide() public pure returns (int128) { return -170141183460469231731687303715884105728; }
    function signedAlias() public pure returns (int) { return -7; }
    function outsideAnalyzer() public pure returns (uint256) { return 2 ** 128; }
}`
		if _, err := devnet.Faucet(deployer, 100); err != nil {
			t.Fatal(err)
		}
		var deployed struct{ Contract chain.ContractArtifact }
		doJSON(t, http.MethodPost, server.URL+"/ide/deploy", map[string]string{
			"deployer": deployer, "name": "WideResult", "source": source,
		}, http.StatusCreated, &deployed)
		for _, tc := range []struct{ name, value, word string }{
			{"carry", "18446744073709551616", strings.Repeat("0", 47) + "1" + strings.Repeat("0", 16)},
			{"aliasValue", "18446744073709551616", strings.Repeat("0", 47) + "1" + strings.Repeat("0", 16)},
			{"max", "115792089237316195423570985008687907853269984665640564039457584007913129639935", strings.Repeat("f", 64)},
			{"small", "7", strings.Repeat("0", 63) + "7"},
			{"smallUint64", "7", strings.Repeat("0", 63) + "7"},
			{"narrow", "65535", strings.Repeat("0", 60) + "ffff"},
			{"wide", "340282366920938463463374607431768211455", strings.Repeat("0", 32) + strings.Repeat("f", 32)},
			{"signedNarrow", "-128", strings.Repeat("f", 62) + "80"},
			{"signedWide", "-170141183460469231731687303715884105728", strings.Repeat("f", 32) + "8" + strings.Repeat("0", 31)},
			{"signedAlias", "-7", strings.Repeat("f", 63) + "9"},
			{"outsideAnalyzer", "2 ** 128", strings.Repeat("0", 64)},
		} {
			t.Run(tc.name, func(t *testing.T) {
				var result chain.ContractCallResult
				doJSON(t, http.MethodPost, server.URL+"/ide/call", map[string]string{
					"address": deployed.Contract.Address, "function": tc.name,
				}, http.StatusOK, &result)
				if result.ReturnValue != tc.value || result.EncodedResult != "0x"+tc.word ||
					result.ExecutionStatus != "source_analyzer_literal_return" {
					t.Fatalf("unexpected local ABI result: value=%q encoded=%q mode=%q", result.ReturnValue, result.EncodedResult, result.ExecutionStatus)
				}
			})
		}
	})
	t.Run("fixed-bytes-abi-result", func(t *testing.T) {
		const deployer = "ynx_ide_fixed_bytes_fixture"
		const source = `pragma solidity ^0.8.24;
contract FixedBytesResult {
    function magicWord() public pure returns (bytes4) { return 0x1A2B3C4D; }
    function marker() public pure returns (bytes1) { return 0x00; }
    function quotedMagic() public pure returns (bytes4) { return hex"1A2B3C4D"; }
    function singleQuotedMagic() public pure returns (bytes4) { return hex'1a2b3c4d'; }
}`
		if _, err := devnet.Faucet(deployer, 100); err != nil {
			t.Fatal(err)
		}
		var deployed struct{ Contract chain.ContractArtifact }
		doJSON(t, http.MethodPost, server.URL+"/ide/deploy", map[string]string{
			"deployer": deployer, "name": "FixedBytesResult", "source": source,
		}, http.StatusCreated, &deployed)
		for _, tc := range []struct{ name, value, word string }{
			{"magicWord", "0x1A2B3C4D", "0x1a2b3c4d" + strings.Repeat("0", 56)},
			{"marker", "0x00", "0x" + strings.Repeat("0", 64)},
			{"quotedMagic", `hex"1A2B3C4D"`, "0x1a2b3c4d" + strings.Repeat("0", 56)},
			{"singleQuotedMagic", "hex'1a2b3c4d'", "0x1a2b3c4d" + strings.Repeat("0", 56)},
		} {
			t.Run(tc.name, func(t *testing.T) {
				var result chain.ContractCallResult
				doJSON(t, http.MethodPost, server.URL+"/ide/call", map[string]string{
					"address": deployed.Contract.Address, "function": tc.name,
				}, http.StatusOK, &result)
				if result.ReturnValue != tc.value || result.EncodedResult != tc.word ||
					result.ExecutionStatus != "source_analyzer_literal_return" {
					t.Fatalf("unexpected local ABI result: value=%q encoded=%q mode=%q", result.ReturnValue, result.EncodedResult, result.ExecutionStatus)
				}
			})
		}
	})
	t.Run("return-statement-token", func(t *testing.T) {
		const deployer = "ynx_ide_return_token_fixture"
		const source = `pragma solidity ^0.8.24;
contract ReturnTokens {
    function lineComment() public pure returns (uint256) {
        // return 91;
        return 7;
    }
    function blockComment() public pure returns (uint256) {
        /* return 92; */
        return 7;
    }
    function quotedText() public pure returns (uint256) {
        string memory example = "return 93;";
        return 7;
    }
    function literalText() public pure returns (string memory) {
        return "left; right";
    }
    function commentOnly() public pure {
        // return 95;
    }
    function nestedBlock() public pure returns (uint256) {
        { uint256 ignored = 3; }
        return 7;
    }
    function commentBrace() public pure returns (uint256) {
        /* } { noise } */
        return 7;
    }
    function quotedBrace() public pure returns (string memory) {
        return "braces: { }";
    }
    // function documentedExample() public pure returns (uint256) { return 98; }
    string constant example = "function quotedExample() public pure returns (uint256) { return 99; }";
    function sibling() public pure returns (uint256) { return 7; }
}`
		if _, err := devnet.Faucet(deployer, 100); err != nil {
			t.Fatal(err)
		}
		var deployed struct{ Contract chain.ContractArtifact }
		doJSON(t, http.MethodPost, server.URL+"/ide/deploy", map[string]string{
			"deployer": deployer, "name": "ReturnTokens", "source": source,
		}, http.StatusCreated, &deployed)
		t.Run("catalog", func(t *testing.T) {
			var names []string
			for _, function := range deployed.Contract.Functions {
				names = append(names, function.Name)
			}
			want := []string{"lineComment", "blockComment", "quotedText", "literalText", "commentOnly",
				"nestedBlock", "commentBrace", "quotedBrace", "sibling"}
			if !reflect.DeepEqual(names, want) {
				t.Fatalf("analyzed functions = %v, want %v", names, want)
			}
		})
		for _, tc := range []struct{ name, value string }{
			{"lineComment", "7"}, {"blockComment", "7"}, {"quotedText", "7"},
			{"literalText", "left; right"}, {"commentOnly", ""},
			{"nestedBlock", "7"}, {"commentBrace", "7"}, {"quotedBrace", "braces: { }"}, {"sibling", "7"},
		} {
			t.Run(tc.name, func(t *testing.T) {
				var result chain.ContractCallResult
				doJSON(t, http.MethodPost, server.URL+"/ide/call", map[string]string{
					"address": deployed.Contract.Address, "function": tc.name,
				}, http.StatusOK, &result)
				if result.ReturnValue != tc.value || result.ExecutionStatus != "source_analyzer_literal_return" {
					t.Fatalf("analyzed return for %s = %q, want %q (mode %q)", tc.name, result.ReturnValue, tc.value, result.ExecutionStatus)
				}
				if tc.value == "7" && result.EncodedResult != "0x"+strings.Repeat("0", 63)+"7" {
					t.Fatalf("unexpected ABI result for %s: %q", tc.name, result.EncodedResult)
				}
			})
		}
	})
	t.Run("declaration-before-implementation", func(t *testing.T) {
		for _, tc := range []struct{ name, prefix string }{
			{"interface", "interface Description { function declared(uint256 value) external view returns (uint256); }"},
			{"abstract", "abstract contract Description { function declared() public pure virtual returns (uint256); }"},
		} {
			t.Run(tc.name, func(t *testing.T) {
				source := "pragma solidity ^0.8.24; " + tc.prefix + `
contract MixedSource {
    function sample(uint256 /* declaration delimiter ; and brace } */ value) public pure returns (uint256) { return 7; }
    function sibling() external pure returns (uint256) { return 8; }
}`
				var result compileResult
				doJSON(t, http.MethodPost, server.URL+"/ide/compile", map[string]string{
					"name": "MixedSource", "source": source,
				}, http.StatusOK, &result)
				if !result.OK || len(result.Functions) != 2 {
					t.Fatalf("unexpected analyzed functions: %+v", result.Functions)
				}
				for i, want := range []struct{ signature, value string }{{"sample(uint256)", "7"}, {"sibling()", "8"}} {
					got := result.Functions[i]
					if got.Signature != want.signature || got.ReturnValue != want.value ||
						got.StateMutability != "pure" || !reflect.DeepEqual(got.Outputs, []string{"uint256"}) {
						t.Errorf("analyzed function %d = %+v, want %s returning %s", i, got, want.signature, want.value)
					}
				}
			})
		}
	})
	t.Run("event-statement-token", func(t *testing.T) {
		const source = `pragma solidity ^0.8.24;
contract EventTokens {
    // event Documented(uint256 value);
    /* event Example(bool ready); */
    string constant Description = "event TextExample(uint256 value);";
    event Reading(uint256 indexed /* brace } and semicolon ; */ sequence, bool ready);
    event Reset();
    function sample() public pure returns (uint256) { return 7; }
}`
		var result compileResult
		doJSON(t, http.MethodPost, server.URL+"/ide/compile", map[string]string{
			"name": "EventTokens", "source": source,
		}, http.StatusOK, &result)
		if !result.OK || len(result.Events) != 2 || len(result.ABI) != 3 || len(result.Functions) != 1 {
			t.Fatalf("unexpected preflight projections: events=%+v ABI=%+v functions=%+v", result.Events, result.ABI, result.Functions)
		}
		reading, reset := result.Events[0], result.Events[1]
		wantInputs := []chain.ContractEventInput{
			{Name: "sequence", Type: "uint256", Indexed: true},
			{Name: "ready", Type: "bool"},
		}
		if reading.Signature != "Reading(uint256,bool)" || reading.Topic == "" || !reflect.DeepEqual(reading.Inputs, wantInputs) ||
			reset.Signature != "Reset()" || reset.Topic == "" || len(reset.Inputs) != 0 {
			t.Fatalf("unexpected declared events: %+v", result.Events)
		}
		for i, event := range result.Events {
			if result.ABI[i].Signature != event.Signature || result.ABI[i].Topic != event.Topic {
				t.Fatalf("ABI event differs from the source event: ABI=%+v source=%+v", result.ABI[i], event)
			}
		}
	})
	t.Run("abi-parameter-comments", func(t *testing.T) {
		const source = `pragma solidity ^0.8.24;
contract ParameterComments {
    event Reading(uint256 indexed sequence, bool ready /* indexed, uint256 phantom */);
    function sample(uint256 /* , bool bogus */ value, bool ready // before a delimiter , indexed
    ) public pure returns (/* bool ignored, */ uint256) { return 7; }
}`
		replacer := strings.NewReplacer(
			"/* indexed, uint256 phantom */", "",
			"/* , bool bogus */", "",
			"// before a delimiter , indexed", "",
			"/* bool ignored, */", "",
		)
		var plain, commented compileResult
		for _, tc := range []struct {
			source string
			result *compileResult
		}{
			{replacer.Replace(source), &plain},
			{source, &commented},
		} {
			doJSON(t, http.MethodPost, server.URL+"/ide/compile", map[string]string{
				"name": "ParameterComments", "source": tc.source,
			}, http.StatusOK, tc.result)
		}
		if !plain.OK || len(plain.Events) != 1 || len(plain.Functions) != 1 ||
			plain.Events[0].Signature != "Reading(uint256,bool)" || plain.Functions[0].Signature != "sample(uint256,bool)" {
			t.Fatalf("unexpected uncommented result: events=%+v functions=%+v", plain.Events, plain.Functions)
		}
		if !commented.OK || !reflect.DeepEqual(plain.Events, commented.Events) ||
			!reflect.DeepEqual(plain.Functions, commented.Functions) || !reflect.DeepEqual(plain.ABI, commented.ABI) {
			t.Fatalf("comments changed ABI metadata: events=%+v functions=%+v", commented.Events, commented.Functions)
		}
	})
	t.Run("declaration-and-return-comments", func(t *testing.T) {
		for _, tc := range []struct{ name, declaration string }{
			{"event-header", "event/* declaration */Reading(uint256 value)/* terminator */;"},
			{"function-header", "function/* name */sample() public/* qualifier */pure returns (uint256)/* body */{ return 7; }"},
			{"return-literal", "function sample() public pure returns (uint256) { return/* value */7 /* notes */; }"},
			{"return-quoted", `function sample() public pure returns (string memory) { return /* explanation */ "/* text */ // literal"; }`},
		} {
			t.Run(tc.name, func(t *testing.T) {
				source := "pragma solidity ^0.8.24; contract CommentPlacement { " + tc.declaration + " }"
				var result compileResult
				doJSON(t, http.MethodPost, server.URL+"/ide/compile", map[string]string{
					"name": "CommentPlacement", "source": source,
				}, http.StatusOK, &result)
				if tc.name == "event-header" {
					if !result.OK || len(result.Events) != 1 || result.Events[0].Signature != "Reading(uint256)" {
						t.Fatalf("unexpected event declaration: %+v", result.Events)
					}
					return
				}
				want := "7"
				if tc.name == "return-quoted" {
					want = "/* text */ // literal"
				}
				if !result.OK || len(result.Functions) != 1 || result.Functions[0].Signature != "sample()" ||
					result.Functions[0].ReturnValue != want || result.Functions[0].StateMutability != "pure" {
					t.Fatalf("unexpected function declaration or return, want %q: %+v", want, result.Functions)
				}
			})
		}
	})
	t.Run("function-inheritance-qualifiers", func(t *testing.T) {
		const source = `pragma solidity ^0.8.24;
interface First { function reading(uint256 value) external view returns (uint256); }
interface Second { function reading(uint256 value) external view returns (uint256); }
contract InheritedRead is First, Second {
    modifier hint(uint256 value) { _; }
    function reading(uint256 value) public pure virtual override(First, Second) returns (uint256) { return 7; }
    function virtualRead() public view virtual returns (uint256) { return 8; }
    function withHint() public pure hint(3) returns (uint256) { return 9; }
    function sibling() external pure returns (uint256) { return 10; }
}`
		var result compileResult
		doJSON(t, http.MethodPost, server.URL+"/ide/compile", map[string]string{
			"name": "InheritedRead", "source": source,
		}, http.StatusOK, &result)
		want := []struct{ signature, mutability, value string }{
			{"reading(uint256)", "pure", "7"}, {"virtualRead()", "view", "8"}, {"sibling()", "pure", "10"},
		}
		if !result.OK || len(result.Functions) != len(want) {
			t.Fatalf("unexpected analyzed functions: %+v", result.Functions)
		}
		for i, want := range want {
			got := result.Functions[i]
			if got.Signature != want.signature || got.StateMutability != want.mutability ||
				got.ReturnValue != want.value || !reflect.DeepEqual(got.Outputs, []string{"uint256"}) {
				t.Errorf("analyzed function = %+v, want %+v", got, want)
			}
		}
	})
	t.Run("short-quoted-hex-literals", func(t *testing.T) {
		const source = `pragma solidity ^0.8.24;
contract ShortHex {
    function shortValue() public pure returns (bytes4) { return hex"1A2B"; }
    function separated() public pure returns (bytes4) { return hex"12_34_AB"; }
    function empty() public pure returns (bytes4) { return hex""; }
}`
		var result compileResult
		doJSON(t, http.MethodPost, server.URL+"/ide/compile", map[string]string{
			"name": "ShortHex", "source": source,
		}, http.StatusOK, &result)
		want := []string{`hex"1A2B"`, `hex"12_34_AB"`, `hex""`}
		if !result.OK || len(result.Functions) != len(want) {
			t.Fatalf("unexpected preflight result: %+v", result.Functions)
		}
		for i, literal := range want {
			if result.Functions[i].ReturnValue != literal ||
				!reflect.DeepEqual(result.Functions[i].Outputs, []string{"bytes4"}) {
				t.Errorf("preflight did not retain the fixed-byte literal %q: %+v", literal, result.Functions[i])
			}
		}
	})
	t.Run("adjacent-quoted-hex-literals", func(t *testing.T) {
		const source = `pragma solidity ^0.8.24;
contract JoinedHex {
    function read() public pure returns (bytes4) { return hex'12' hex"34_AB"; }
    function withComment() public pure returns (bytes4) { return hex"12"/* next fragment */hex"34"; }
}`
		var result compileResult
		doJSON(t, http.MethodPost, server.URL+"/ide/compile", map[string]string{
			"name": "JoinedHex", "source": source,
		}, http.StatusOK, &result)
		want := []string{`hex'12' hex"34_AB"`, `hex"12" hex"34"`}
		if !result.OK || len(result.Functions) != len(want) {
			t.Fatalf("unexpected preflight result: %+v", result.Functions)
		}
		for i, literal := range want {
			if result.Functions[i].ReturnValue != literal ||
				!reflect.DeepEqual(result.Functions[i].Outputs, []string{"bytes4"}) {
				t.Errorf("preflight did not retain both fragments %q: %+v", literal, result.Functions[i])
			}
		}
	})
	t.Run("integer-literal-spelling", func(t *testing.T) {
		const source = `pragma solidity ^0.8.24; contract NumericLiterals {
    function unsignedValue() public pure returns (uint16) { return 65_535; }
    function signedValue() public pure returns (int8) { return -0x80; }
}`
		var result compileResult
		doJSON(t, http.MethodPost, server.URL+"/ide/compile", map[string]string{
			"name": "NumericLiterals", "source": source,
		}, http.StatusOK, &result)
		if !result.OK || len(result.Functions) != 2 ||
			result.Functions[0].ReturnValue != "65_535" || result.Functions[1].ReturnValue != "-0x80" {
			t.Fatalf("preflight did not preserve the source literals: %+v", result.Functions)
		}
	})
	t.Run("fixed-hex-numeric-spelling", func(t *testing.T) {
		const source = `pragma solidity ^0.8.24; contract GroupedHex {
    function leadingZero() public pure returns (bytes4) { return 0x00_01_02_03; }
    function unevenGroups() public pure returns (bytes4) { return 0x1_2345678; }
}`
		var result compileResult
		doJSON(t, http.MethodPost, server.URL+"/ide/compile", map[string]string{
			"name": "GroupedHex", "source": source,
		}, http.StatusOK, &result)
		if !result.OK || len(result.Functions) != 2 ||
			result.Functions[0].ReturnValue != "0x00_01_02_03" || result.Functions[1].ReturnValue != "0x1_2345678" {
			t.Fatalf("preflight did not preserve the source literals: %+v", result.Functions)
		}
	})
	t.Run("array-type-spacing", func(t *testing.T) {
		const source = `pragma solidity ^0.8.24; contract ArraySpacing {
    event Reading(uint256 [ 2 ] indexed sequence, bytes4 [ ] tags);
    function sample(uint256 [ 2 ] memory readings, bytes4 [ ] memory tags)
        public pure returns (bytes4 [ 2 ] memory) {
        return [bytes4(0x11223344), bytes4(0x55667788)];
    }
}`
		compact := strings.NewReplacer(" [ 2 ]", "[2]", " [ ]", "[]").Replace(source)
		var plain, spaced compileResult
		for _, tc := range []struct {
			source string
			result *compileResult
		}{{compact, &plain}, {source, &spaced}} {
			doJSON(t, http.MethodPost, server.URL+"/ide/compile", map[string]string{
				"name": "ArraySpacing", "source": tc.source,
			}, http.StatusOK, tc.result)
		}
		if !plain.OK || len(plain.Events) != 1 || len(plain.Functions) != 1 ||
			plain.Events[0].Signature != "Reading(uint256[2],bytes4[])" ||
			plain.Functions[0].Signature != "sample(uint256[2],bytes4[])" ||
			!reflect.DeepEqual(plain.Functions[0].Outputs, []string{"bytes4[2]"}) {
			t.Fatalf("unexpected compact ABI: events=%+v functions=%+v", plain.Events, plain.Functions)
		}
		if !spaced.OK || !reflect.DeepEqual(plain.Events, spaced.Events) ||
			!reflect.DeepEqual(plain.Functions, spaced.Functions) || !reflect.DeepEqual(plain.ABI, spaced.ABI) {
			t.Fatalf("array spacing changed ABI: events=%+v functions=%+v", spaced.Events, spaced.Functions)
		}
	})
	t.Run("array-dimension-literals", func(t *testing.T) {
		const source = `pragma solidity ^0.8.24; contract DimensionLiterals {
    event Reading(uint256[0x2] indexed sequence, bytes4[1_0] tags);
    function sample(uint256 [ 0x2 ] memory sequence, bytes4 [ 1_0 ] memory tags)
        public pure returns (bytes4 [ 0xA ] memory) {
        return tags;
    }
}`
		canonical := strings.NewReplacer("0x2", "2", "1_0", "10", "0xA", "10").Replace(source)
		var plain, literal compileResult
		for _, tc := range []struct {
			source string
			result *compileResult
		}{{canonical, &plain}, {source, &literal}} {
			doJSON(t, http.MethodPost, server.URL+"/ide/compile", map[string]string{
				"name": "DimensionLiterals", "source": tc.source,
			}, http.StatusOK, tc.result)
		}
		if !plain.OK || len(plain.Events) != 1 || len(plain.Functions) != 1 ||
			plain.Events[0].Signature != "Reading(uint256[2],bytes4[10])" ||
			plain.Functions[0].Signature != "sample(uint256[2],bytes4[10])" ||
			!reflect.DeepEqual(plain.Functions[0].Outputs, []string{"bytes4[10]"}) {
			t.Fatalf("unexpected decimal ABI: events=%+v functions=%+v", plain.Events, plain.Functions)
		}
		if !literal.OK || !reflect.DeepEqual(plain.Events, literal.Events) ||
			!reflect.DeepEqual(plain.Functions, literal.Functions) || !reflect.DeepEqual(plain.ABI, literal.ABI) {
			t.Fatalf("dimension literals changed ABI: events=%+v functions=%+v", literal.Events, literal.Functions)
		}
	})
	t.Run("unnamed-qualified-parameters", func(t *testing.T) {
		const source = `pragma solidity ^0.8.24; contract ParameterNames {
    event Reading(uint256 indexed, bool ready);
    function sample(bytes calldata, string memory label, address payable)
        external pure returns (uint256) { return 7; }
}`
		var result compileResult
		doJSON(t, http.MethodPost, server.URL+"/ide/compile", map[string]string{
			"name": "ParameterNames", "source": source,
		}, http.StatusOK, &result)
		if !result.OK || len(result.Events) != 1 || len(result.Functions) != 1 {
			t.Fatalf("unexpected source projection: events=%+v functions=%+v", result.Events, result.Functions)
		}
		wantEvent := []chain.ContractEventInput{
			{Name: "arg0", Type: "uint256", Indexed: true}, {Name: "ready", Type: "bool"},
		}
		wantFunction := []chain.ContractEventInput{
			{Name: "arg0", Type: "bytes"}, {Name: "label", Type: "string"}, {Name: "arg2", Type: "address"},
		}
		if !reflect.DeepEqual(result.Events[0].Inputs, wantEvent) ||
			result.Functions[0].Signature != "sample(bytes,string,address)" ||
			!reflect.DeepEqual(result.Functions[0].Inputs, wantFunction) {
			t.Fatalf("unexpected parameter metadata: events=%+v functions=%+v", result.Events, result.Functions)
		}
	})
	t.Run("name-discovery", func(t *testing.T) {
		const ambiguous = "source declares multiple contracts. Provide a contract name for a targeted artifact lookup."
		const noPragma = "missing pragma solidity declaration"
		const multi = "contract " + body + " contract Other {}"
		for _, test := range []struct {
			name, source, requestName, want string
			warnings                        []string
		}{
			{"single", "pragma solidity ^0.8.24; /* contract Example {} */ contract " + body, "", "SpacingDemo", nil},
			{"multiple", "pragma solidity ^0.8.24; " + multi, "", "", []string{ambiguous}},
			{"multiple-and-missing-pragma", multi, "", "", []string{noPragma, ambiguous}},
			{"multiple-explicit", "pragma solidity ^0.8.24; " + multi, "Other", "Other", nil},
			{"stale-explicit", "pragma solidity ^0.8.24; /* contract OldName {} */ contract " + body, "OldName", "OldName", []string{"source does not declare the requested name OldName"}},
			{"string-mentions-stale-name", "pragma solidity ^0.8.24; contract Demo { string constant Example = 'contract OldName {}'; }", "OldName", "OldName", []string{"source does not declare the requested name OldName"}},
			{"case-sensitive-name", "pragma solidity ^0.8.24; contract " + body, "spacingdemo", "spacingdemo", []string{"source does not declare the requested name spacingdemo"}},
			{"explicit-interface", "pragma solidity ^0.8.24; interface Example { function get() external view returns (uint256); } contract " + body, "Example", "Example", nil},
			{"explicit-library", "pragma solidity ^0.8.24; contract " + body + " library Example {}", "Example", "Example", nil},
			{"standalone-interface-explicit", "pragma solidity ^0.8.24; interface Example { function get() external view returns (uint256); }", "Example", "Example", nil},
			{"standalone-interface-inferred", "pragma solidity ^0.8.24; interface Example { function get() external view returns (uint256); }", "", "Example", nil},
			{"standalone-library-explicit", "pragma solidity ^0.8.24; library Example {}", "Example", "Example", nil},
			{"standalone-library-inferred", "pragma solidity ^0.8.24; library Example {}", "", "Example", nil},
			{"standalone-library-stale-name", "pragma solidity ^0.8.24; library Example {}", "OldName", "OldName", []string{"source does not declare the requested name OldName"}},
			{"multiple-non-contracts", "pragma solidity ^0.8.24; interface Example {} library Helpers {}", "", "", []string{"source declares multiple interfaces or libraries. Provide a name for a targeted artifact lookup."}},
			{"standalone-library-before-contract", "pragma solidity ^0.8.24; library Example {} contract " + body, "", "SpacingDemo", nil},
		} {
			t.Run(test.name, func(t *testing.T) {
				var result compileResult
				doJSON(t, http.MethodPost, server.URL+"/ide/compile", map[string]string{"source": test.source, "name": test.requestName}, http.StatusOK, &result)
				if !result.OK || result.Name != test.want || result.ArtifactKind != "source-analyzer-artifact" {
					t.Fatalf("compile selected %q / %q, want %q / analyzer", result.Name, result.ArtifactKind, test.want)
				}
				if !reflect.DeepEqual(result.Warnings, test.warnings) {
					t.Fatalf("compile warnings = %v, want %v", result.Warnings, test.warnings)
				}
			})
		}
	})
}
