package chain

import (
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"math/big"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"golang.org/x/crypto/sha3"
)

func TestContractABIDynamicReturn(t *testing.T) {
	abiWord := func(value int) string { return fmt.Sprintf("%064x", value) }
	encode := func(value string) string {
		data := hex.EncodeToString([]byte(value))
		return "0x" + abiWord(32) + abiWord(len(value)) + data + strings.Repeat("00", (32-len(value)%32)%32)
	}
	t.Run("encoding-padding", func(t *testing.T) {
		for size := 0; size <= 65; size++ {
			data := strings.Repeat("\xAB", size)
			if got, want := encodeABIDynamicBytes([]byte(data)), encode(data); got != want {
				t.Errorf("encoded %d bytes as %q, want %q", size, got, want)
			}
		}
	})
	for _, plaintext := range []string{"hello", "你好", "", strings.Repeat("a", 32), strings.Repeat("a", 33)} {
		word := encode(plaintext)
		if got := decodeContractReturn(word, []string{"string"}); got != plaintext {
			t.Errorf("decode %q = %q, want %q", word, got, plaintext)
		}
	}
	for _, data := range []string{"", string([]byte{0x00, 0xff, 0x7f}), strings.Repeat("b", 33), strings.Repeat("\xab", 2048)} {
		word := encode(data)
		want := "0x" + hex.EncodeToString([]byte(data))
		for _, encoded := range []string{word, "0x" + strings.ToUpper(word[2:]), strings.ToUpper(word[2:])} {
			if got := decodeContractReturn(encoded, []string{"bytes"}); got != want {
				t.Errorf("decode dynamic bytes of length %d failed canonical hex comparison", len(data))
			}
		}
	}
	t.Run("nonempty-short-result", func(t *testing.T) {
		const raw = "0x7d"
		for _, output := range []string{"string", "bytes", "uint256", "int8", "bool", "address"} {
			if got := decodeContractReturn(raw, []string{output}); got != raw {
				t.Errorf("display of short %s result = %q, want %s", output, got, raw)
			}
		}
		if got := (evmStaticResult{EncodedResult: raw}).dynamicBytesReturn(); got != raw {
			t.Errorf("interpreter bytes display = %q, want %s", got, raw)
		}
	})
	valid := encode("abc")
	for _, tc := range []struct {
		name, data string
		outputs    []string
	}{
		{"offset", "0x" + abiWord(64) + valid[66:], []string{"string"}},
		{"length", valid[:66] + abiWord(33) + valid[130:], []string{"string"}},
		{"length-high-word", valid[:66] + strings.Repeat("0", 47) + "1" + strings.Repeat("0", 16) + valid[130:], []string{"bytes"}},
		{"padding", valid[:len(valid)-2] + "01", []string{"string"}},
		{"utf8", encode(string([]byte{0xff})), []string{"string"}},
		{"extra-word", valid + abiWord(0), []string{"string"}},
		{"multiple-outputs", valid, []string{"string", "uint256"}},
		{"bytes-padding", valid[:len(valid)-2] + "01", []string{"bytes"}},
		{"bytes-multiple-outputs", valid, []string{"bytes", "uint256"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := decodeContractReturn(tc.data, tc.outputs); got != tc.data {
				t.Errorf("decode %q = %q, want raw ABI bytes", tc.data, got)
			}
		})
	}

	t.Run("interpreter-bytes-display", func(t *testing.T) {
		for _, encoded := range []string{
			"0x", abiZeroWord[:len(abiZeroWord)-2], abiZeroWord,
			encode(""), encode("\x00\xff"), encode(strings.Repeat("\xab", 2048)),
			"0x" + abiWord(64) + valid[66:],
			valid[:66] + abiWord(33) + valid[130:],
			valid[:66] + strings.Repeat("0", 47) + "1" + strings.Repeat("0", 16) + valid[130:],
			valid[:len(valid)-2] + "01", valid + abiWord(0), valid[:len(valid)-2],
		} {
			want := decodeContractReturn(encoded, []string{"bytes"})
			if got := (evmStaticResult{EncodedResult: encoded}).dynamicBytesReturn(); got != want {
				t.Errorf("interpreter display of %d bytes differs from the ABI decoder", len(encoded)/2-1)
			}
		}
	})

	t.Run("local-static-call", func(t *testing.T) {
		t.Chdir(t.TempDir())
		if err := os.WriteFile(contractCompilerConfigPath, nil, 0o600); err != nil {
			t.Fatal(err)
		}
		const artifactPath = "string-fixture.json"
		// The fixture only returns three ABI words for the text "hello".
		bytecode := "0x602060005260056020527f68656c6c6f" + strings.Repeat("00", 27) + "60405260606000f3"
		if err := os.WriteFile(artifactPath, []byte(fmt.Sprintf(`{"deployedBytecode":%q}`, bytecode)), 0o600); err != nil {
			t.Fatal(err)
		}
		devnet := NewDevnet(DefaultNetworkConfig("devnet"))
		const address = "0x0000000000000000000000000000000000000001"
		devnet.contracts[address] = ContractArtifact{
			Address: address, ArtifactKind: contractPinnedArtifactKind,
			CompilerArtifact: &ContractCompilerArtifact{ArtifactPath: artifactPath},
			Functions: []ContractFunctionABI{
				{Name: "greeting", Signature: "greeting()", Selector: "0x12345678",
					StateMutability: "pure", BytecodeSelectorMatched: true, Outputs: []string{"string"}},
				{Name: "greetingBytes", Signature: "greetingBytes()", Selector: "0x87654321",
					StateMutability: "pure", BytecodeSelectorMatched: true, Outputs: []string{"bytes"}},
			},
		}
		got, err := devnet.CallContract(address, "greeting")
		if err != nil || got.ReturnValue != "hello" || got.EncodedResult != encode("hello") ||
			got.ExecutionStatus != "evm_opcode_interpreter_staticcall_subset" {
			t.Fatalf("unexpected local string return: %+v (%v)", got, err)
		}
		got, err = devnet.CallContract(address, "greetingBytes")
		if err != nil || got.ReturnValue != "0x68656c6c6f" || got.EncodedResult != encode("hello") ||
			got.ExecutionStatus != "evm_opcode_interpreter_staticcall_subset" {
			t.Fatalf("unexpected local bytes return: %+v (%v)", got, err)
		}
	})
	t.Run("local-source-literals", func(t *testing.T) {
		long := strings.Repeat("b", 33)
		source := fmt.Sprintf(`pragma solidity ^0.8.24; contract LiteralBytes {
    function shortValue() public pure returns (bytes memory) { return hex"00" hex'FF_7F'; }
    function emptyValue() public pure returns (bytes memory) { return hex""; }
    function longValue() public pure returns (bytes memory) { return hex"%x"; }
}`, long)
		const address = "0x0000000000000000000000000000000000000001"
		devnet := NewDevnet(DefaultNetworkConfig("devnet"))
		artifact := AnalyzeContractSource("LiteralBytes", source)
		artifact.Address = address
		devnet.contracts[address] = artifact
		for _, tc := range []struct{ name, literal, data string }{
			{"shortValue", `hex"00" hex'FF_7F'`, string([]byte{0x00, 0xff, 0x7f})},
			{"emptyValue", `hex""`, ""},
			{"longValue", fmt.Sprintf(`hex"%x"`, long), long},
		} {
			got, err := devnet.CallContract(address, tc.name)
			if err != nil || got.ReturnValue != tc.literal || got.EncodedResult != encode(tc.data) ||
				got.ExecutionStatus != "source_analyzer_literal_return" {
				t.Errorf("unexpected source literal return for %s: %+v (%v)", tc.name, got, err)
			}
		}
		for _, expr := range []string{`hex"AB`, `hex"AB_"`, `hex"AB" + hex"CD"`, "0xAB", "compute()"} {
			if got, want := encodeContractReturn(expr, []string{"bytes"}), evmHexData(expr); got != want {
				t.Errorf("encode unsupported byte expression %q = %q, want original fallback %q", expr, got, want)
			}
		}
	})
}

func TestIDETupleArtifactCall(t *testing.T) {
	fixture, err := os.ReadFile("testdata/ide-tuple.json")
	if err != nil {
		t.Fatal(err)
	}
	var compiled struct {
		hardhatArtifactFile
		Source            string
		MethodIdentifiers map[string]string
		Events            []selectorEventMetadata
	}
	if err := json.Unmarshal(fixture, &compiled); err != nil {
		t.Fatal(err)
	}
	t.Chdir(t.TempDir())
	writeFixture := func(name string, data []byte) {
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
		writeFixture(name, data)
	}
	const artifactPath = "artifacts/contracts/TuplePreview.sol/TuplePreview.json"
	writeFixture(contractCompilerConfigPath, nil)
	writeFixture(artifactPath, fixture)
	writeJSON("artifacts/build-info/tuple-fixture.json", map[string]any{
		"solcVersion": "0.8.24",
		"input":       map[string]any{"sources": map[string]any{compiled.SourceName: map[string]string{"content": compiled.Source}}},
	})
	var metadata selectorArtifactMetadata
	metadata.RuntimeSelectorMode = "fixture"
	metadata.Events = compiled.Events
	for signature, selector := range compiled.MethodIdentifiers {
		metadata.Functions = append(metadata.Functions, selectorFunctionMetadata{
			Signature: signature, Selector: "0x" + selector,
			BytecodeSelectorMatched: strings.Contains(compiled.DeployedBytecode, selector),
		})
	}
	writeJSON("artifacts/ynx-selector-metadata.json", selectorMetadataFile{
		Artifacts: map[string]selectorArtifactMetadata{artifactPath: metadata},
	})
	artifact := AnalyzeContractSource("TuplePreview", compiled.Source)
	if artifact.ArtifactKind != contractPinnedArtifactKind || len(artifact.Functions) != 3 {
		t.Fatalf("expected pinned artifact with three functions, got kind %s, count %d", artifact.ArtifactKind, len(artifact.Functions))
	}
	t.Run("renamed-compiler-artifact", func(t *testing.T) {
		const renamed = "artifacts/contracts/TuplePreview.sol/Z-Renamed.json"
		if err := os.Rename(artifactPath, renamed); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() {
			if err := os.Rename(renamed, artifactPath); err != nil {
				t.Error(err)
			}
			writeJSON("artifacts/ynx-selector-metadata.json", selectorMetadataFile{
				Artifacts: map[string]selectorArtifactMetadata{artifactPath: metadata},
			})
		})
		// A file named like the target still has to match its declared name.
		const otherPath = "artifacts/contracts/Other.sol/TuplePreview.json"
		other := compiled
		other.ContractName = "Different"
		writeJSON(otherPath, other)
		writeJSON("artifacts/ynx-selector-metadata.json", selectorMetadataFile{
			Artifacts: map[string]selectorArtifactMetadata{renamed: metadata},
		})
		got := AnalyzeContractSource("TuplePreview", compiled.Source)
		if got.CompilerArtifact == nil || got.CompilerArtifact.ArtifactPath != renamed ||
			got.DeployedBytecodeHash != artifact.DeployedBytecodeHash ||
			got.CompilerArtifact.DeployedBytecodeSelectorMatches != len(compiled.MethodIdentifiers) {
			t.Fatalf("renamed compiler artifact did not preserve runtime identity: %+v", got.CompilerArtifact)
		}
	})
	t.Run("event-topics", func(t *testing.T) {
		if len(artifact.Events) != 3 || len(compiled.Events) != 3 {
			t.Fatalf("expected three compiled events, got %d and %d", len(artifact.Events), len(compiled.Events))
		}
		for _, want := range compiled.Events {
			found := false
			for _, event := range artifact.Events {
				if event.Name != want.Name {
					continue
				}
				found = true
				if event.Signature != want.Signature || event.Topic != want.Topic {
					t.Errorf("%s = %s / %s, want %s / %s", event.Name, event.Signature, event.Topic, want.Signature, want.Topic)
				}
				if event.Name == "Captured" && (len(event.Inputs) != 2 || event.Inputs[0].Type != "tuple" ||
					event.Inputs[0].Indexed || event.Inputs[1].Type != "uint256" || !event.Inputs[1].Indexed) {
					t.Errorf("Captured inputs = %+v, want the original ABI parameter types and indexing", event.Inputs)
				}
			}
			if !found {
				t.Errorf("missing compiled event %s", want.Name)
			}
		}
	})
	t.Run("event-topic-fallback", func(t *testing.T) {
		const legacySignature = "Captured(tuple,uint256)"
		want := evmTopic("event:" + legacySignature)
		legacy := hardhatABIEvents(compiled.ABI, metadata)
		writeJSON("artifacts/ynx-selector-metadata.json", selectorMetadataFile{
			Artifacts: map[string]selectorArtifactMetadata{artifactPath: {Functions: metadata.Functions}},
		})
		fallback := AnalyzeContractSource("TuplePreview", compiled.Source)
		for _, events := range [][]ContractEventABI{legacy, fallback.Events} {
			found := false
			for _, event := range events {
				if event.Name != "Captured" {
					continue
				}
				found = true
				if event.Signature != legacySignature || event.Topic != want {
					t.Errorf("fallback returned %+v, want %s / %s", event, legacySignature, want)
				}
			}
			if !found {
				t.Error("missing Captured event")
			}
		}
	})
	// The shared projection used by other runtimes keeps its original signature contract.
	for _, method := range hardhatABIFunctions(compiled.ABI, metadata) {
		if method.Name == "sample" && (method.Signature != "sample(tuple)" || method.Selector != "") {
			t.Errorf("shared projection returned %+v, want the original tuple metadata", method)
		}
	}
	const address = "0x0000000000000000000000000000000000000001"
	artifact.Address = address
	devnet := NewDevnet(DefaultNetworkConfig("devnet"))
	devnet.contracts[address] = artifact
	for _, tc := range []struct {
		name, signature, inputType string
		args                       []int
	}{
		{"sample", "sample((uint256,bool))", "tuple", []int{42, 1}},
		{"first", "first(((uint256,bool)[2]))", "tuple", []int{42, 1, 13, 0}},
		{"plain", "plain(uint256)", "uint256", []int{42}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			selector := compiled.MethodIdentifiers[tc.signature]
			if len(selector) != 8 {
				t.Fatalf("missing Solidity method identifier for %s", tc.signature)
			}
			found := false
			for _, method := range artifact.Functions {
				if method.Name != tc.name {
					continue
				}
				found = true
				if method.Signature != tc.signature ||
					method.Selector != "0x"+selector || !method.BytecodeSelectorMatched ||
					len(method.Inputs) != 1 || method.Inputs[0].Type != tc.inputType {
					t.Errorf("compiled method metadata = %+v, want %s with selector %s and input %s",
						method, tc.signature, selector, tc.inputType)
				}
			}
			if !found {
				t.Fatalf("missing compiled method %s", tc.name)
			}
			calldata := "0x" + selector
			for _, arg := range tc.args {
				calldata += fmt.Sprintf("%064x", arg)
			}
			got, err := devnet.CallContract(address, calldata)
			if err != nil || got.ReturnValue != "42" || got.EncodedResult != fmt.Sprintf("0x%064x", 42) ||
				got.ExecutionStatus != "evm_opcode_interpreter_staticcall_subset" {
				t.Fatalf("compiled call returned %+v (%v), want ABI-encoded 42", got, err)
			}
		})
	}
}

func ideCompiledABIFixture(t *testing.T, artifactPath string, methodCount int) (*Devnet, string, map[string]string) {
	t.Helper()
	fixture, err := os.ReadFile("testdata/" + artifactPath)
	if err != nil {
		t.Fatal(err)
	}
	var compiled struct {
		ABI               json.RawMessage
		MethodIdentifiers map[string]string
	}
	if err := json.Unmarshal(fixture, &compiled); err != nil {
		t.Fatal(err)
	}
	var metadata selectorArtifactMetadata
	for signature, selector := range compiled.MethodIdentifiers {
		metadata.Functions = append(metadata.Functions, selectorFunctionMetadata{
			Signature: signature, Selector: "0x" + selector, BytecodeSelectorMatched: true,
		})
	}
	functions := hardhatABIFunctions(compiled.ABI, metadata)
	if len(functions) != methodCount {
		t.Fatalf("expected %d compiler ABI functions, got %d", methodCount, len(functions))
	}
	t.Chdir(t.TempDir())
	if err := os.WriteFile(contractCompilerConfigPath, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(artifactPath, fixture, 0o600); err != nil {
		t.Fatal(err)
	}
	const address = "0x0000000000000000000000000000000000000001"
	devnet := NewDevnet(DefaultNetworkConfig("devnet"))
	devnet.contracts[address] = ContractArtifact{
		Address: address, ArtifactKind: contractPinnedArtifactKind,
		CompilerArtifact: &ContractCompilerArtifact{ArtifactPath: artifactPath}, Functions: functions,
	}
	return devnet, address, compiled.MethodIdentifiers
}

func TestIDECompiledValidationPanics(t *testing.T) {
	devnet, address, methods := ideCompiledABIFixture(t, "ide-validation.json", 2)
	for _, tc := range []struct {
		name, signature string
		input           int
		panicReason     string
	}{
		{"assert-pass", "check(uint256)", 1, ""},
		{"assert-failure", "check(uint256)", 2, "Panic(0x01): assertion failed"},
		{"enum-pass", "mode(uint256)", 1, ""},
		{"enum-out-of-range", "mode(uint256)", 2, "Panic(0x21): enum conversion out of bounds"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			selector := methods[tc.signature]
			if len(selector) != 8 {
				t.Fatalf("missing compiler selector for %s", tc.signature)
			}
			word := fmt.Sprintf("%064x", tc.input)
			got, err := devnet.CallContract(address, "0x"+selector+word)
			if tc.panicReason != "" {
				if !errors.Is(err, errEVMExecutionReverted) || !strings.HasSuffix(err.Error(), tc.panicReason) ||
					got.EncodedResult != "" || got.ExecutionStatus != "" {
					t.Fatalf("compiled call returned %+v (%v), want %s", got, err, tc.panicReason)
				}
				return
			}
			if err != nil || got.ReturnValue != strconv.Itoa(tc.input) || got.EncodedResult != "0x"+word ||
				got.ExecutionStatus != "evm_opcode_interpreter_staticcall_subset" {
				t.Fatalf("compiled call returned %+v (%v), want ABI-encoded %d", got, err, tc.input)
			}
		})
	}
}

func TestIDECompiledHexFunctionName(t *testing.T) {
	devnet, address, methods := ideCompiledABIFixture(t, "ide-hex-function.json", 2)
	selector := methods["deadbeef()"]
	revertedSelector := methods["decafbad()"]
	if len(selector) != 8 || len(revertedSelector) != 8 {
		t.Fatal("missing compiler method identifiers")
	}
	for _, function := range []string{"deadbeef", "deadbeef()", selector, "0x" + selector} {
		t.Run(function, func(t *testing.T) {
			got, err := devnet.CallContract(address, function)
			if err != nil || got.ReturnValue != "42" || got.EncodedResult != fmt.Sprintf("0x%064x", 42) ||
				got.ExecutionStatus != "evm_opcode_interpreter_staticcall_subset" {
				t.Fatalf("compiled call returned %+v (%v), want ABI-encoded 42", got, err)
			}
		})
	}
	for _, function := range []string{"decafbad", "decafbad()", revertedSelector, "0x" + revertedSelector} {
		t.Run(function, func(t *testing.T) {
			got, err := devnet.CallContract(address, function)
			if !errors.Is(err, errEVMExecutionReverted) || !strings.HasSuffix(err.Error(), `execution reverted: "preview stopped"`) ||
				got.EncodedResult != "" || got.ExecutionStatus != "" {
				t.Fatalf("compiled call returned %+v (%v), want the Solidity revert reason", got, err)
			}
		})
	}
}

func TestIDECompiledMissingBytecode(t *testing.T) {
	const artifactPath = "ide-bytes-echo.json"
	devnet, address, methods := ideCompiledABIFixture(t, artifactPath, 1)
	selector := methods["echo(bytes)"]
	if len(selector) != 8 {
		t.Fatal("missing compiler selector for echo(bytes)")
	}
	want := fmt.Sprintf("0x%064x%064x", 32, 0)
	calldata := "0x" + selector + want[2:]
	checkCall := func() {
		t.Helper()
		got, err := devnet.CallContract(address, calldata)
		if err != nil || got.ReturnValue != "0x" || got.EncodedResult != want ||
			got.ExecutionStatus != "evm_opcode_interpreter_staticcall_subset" {
			t.Fatalf("compiled echo returned %+v (%v), want %s", got, err, want)
		}
	}
	checkCall()
	const backup = artifactPath + ".saved"
	if err := os.Rename(artifactPath, backup); err != nil {
		t.Fatal(err)
	}
	checkUnavailable := func() {
		t.Helper()
		got, err := devnet.CallContract(address, calldata)
		if err == nil || err.Error() != "local deployed bytecode artifact is unavailable" ||
			got.EncodedResult != "" || got.ExecutionStatus != "" {
			t.Errorf("call with unavailable bytecode returned %+v (%v), want an unavailable artifact error", got, err)
		}
	}
	t.Run("missing-file", func(t *testing.T) {
		checkUnavailable()
	})
	t.Run("missing-bytecode", func(t *testing.T) {
		if err := os.WriteFile(artifactPath, []byte(`{"deployedBytecode":""}`), 0o600); err != nil {
			t.Fatal(err)
		}
		checkUnavailable()
	})
	if err := os.Rename(backup, artifactPath); err != nil {
		t.Fatal(err)
	}
	checkCall()
	t.Run("missing-compiler-metadata", func(t *testing.T) {
		original := devnet.contracts[address]
		withoutMetadata := original
		withoutMetadata.CompilerArtifact = nil
		devnet.contracts[address] = withoutMetadata
		t.Cleanup(func() { devnet.contracts[address] = original })
		checkUnavailable()
	})
	checkCall()
}

func TestIDECompiledMissingNamedBytecode(t *testing.T) {
	const path = "ide-named-runtime.json"
	devnet, address, methods := ideCompiledABIFixture(t, path, 2)
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var compiled struct{ Source, DeployedBytecode string }
	if err := json.Unmarshal(raw, &compiled); err != nil {
		t.Fatal(err)
	}
	artifact := devnet.contracts[address]
	artifact.Functions = mergeCompilerArtifactFunctions(artifact.Functions,
		extractContractFunctions(compiled.Source, false), compiled.Source)
	devnet.contracts[address] = artifact
	size := (len(compiled.DeployedBytecode) - 2) / 2
	checkSize := func() {
		t.Helper()
		got, err := devnet.CallContract(address, "runtimeSize")
		if err != nil || got.ReturnValue != strconv.Itoa(size) ||
			got.ExecutionStatus != "evm_opcode_interpreter_staticcall_subset" {
			t.Fatalf("normal compiled read returned %+v (%v), want bytecode size %d", got, err, size)
		}
	}
	checkSize()
	const backup = path + ".saved"
	if err := os.Rename(path, backup); err != nil {
		t.Fatal(err)
	}
	for _, call := range []string{"runtimeSize", "runtimeSize()", "0x" + methods["runtimeSize()"]} {
		t.Run(call, func(t *testing.T) {
			got, err := devnet.CallContract(address, call)
			if err == nil || err.Error() != "local deployed bytecode artifact is unavailable" ||
				got.EncodedResult != "" || got.ExecutionStatus != "" {
				t.Errorf("missing named runtime returned %+v (%v), want an unavailable artifact error", got, err)
			}
		})
	}
	t.Run("recorded-source-preview", func(t *testing.T) {
		got, err := devnet.CallContract(address, "constantValue")
		if err != nil || got.ReturnValue != "7" || got.EncodedResult != fmt.Sprintf("0x%064x", 7) ||
			got.ExecutionStatus != "hardhat_abi_selector_matched_deployed_bytecode_staticcall_subset" {
			t.Fatalf("recorded constant preview returned %+v (%v)", got, err)
		}
	})
	if err := os.Rename(backup, path); err != nil {
		t.Fatal(err)
	}
	checkSize()
}

func TestIDECompiledMissingNamedPreview(t *testing.T) {
	const fixturePath = "ide-named-unsupported-read.json"
	devnet, address, methods := ideCompiledABIFixture(t, fixturePath, 2)
	raw, err := os.ReadFile(fixturePath)
	if err != nil {
		t.Fatal(err)
	}
	var compiled struct{ Source string }
	if err := json.Unmarshal(raw, &compiled); err != nil {
		t.Fatal(err)
	}
	artifact := devnet.contracts[address]
	artifact.Functions = mergeCompilerArtifactFunctions(artifact.Functions,
		extractContractFunctions(compiled.Source, false), compiled.Source)
	devnet.contracts[address] = artifact

	const signature = "remainingGas()"
	selector := methods[signature]
	if len(selector) != 8 {
		t.Fatal("missing compiler selector for " + signature)
	}
	const wantErr = "artifact-backed local EVM subset does not support this calldata/staticcall path: unsupported opcode 0x5a in local EVM subset"
	for _, tc := range []struct{ name, function string }{
		{"name", "remainingGas"},
		{"signature", signature},
		{"selector", "0x" + selector},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, err := devnet.CallContract(address, tc.function)
			if err == nil || err.Error() != wantErr || got.ExecutionStatus != "" || got.EncodedResult != "" {
				t.Fatalf("compiled call returned %+v (%v), want %q", got, err, wantErr)
			}
		})
	}
	t.Run("supported-getter", func(t *testing.T) {
		got, err := devnet.CallContract(address, "constantValue")
		if err != nil || got.ReturnValue != "7" || got.EncodedResult != fmt.Sprintf("0x%064x", 7) ||
			got.ExecutionStatus != "evm_opcode_interpreter_staticcall_subset" {
			t.Fatalf("compiled call returned %+v (%v), want ABI-encoded 7", got, err)
		}
	})
}

func TestIDECompiledAddressAndBytesPreview(t *testing.T) {
	const fixture = "ide-composite-preview.json"
	devnet, address, methods := ideCompiledABIFixture(t, fixture, 7)
	raw, err := os.ReadFile(fixture)
	if err != nil {
		t.Fatal(err)
	}
	var compiled struct{ Source string }
	if err := json.Unmarshal(raw, &compiled); err != nil {
		t.Fatal(err)
	}
	artifact := devnet.contracts[address]
	artifact.Functions = mergeCompilerArtifactFunctions(artifact.Functions,
		extractContractFunctions(compiled.Source, false), compiled.Source)
	devnet.contracts[address] = artifact

	checkRejected := func(t *testing.T, want string) {
		t.Helper()
		for _, tc := range []struct{ name, opcode string }{
			{"beneficiary", "41"}, {"fixedData", "5a"}, {"dynamicData", "5a"}, {"pair", "5a"},
		} {
			wantError := want
			if wantError == "" {
				wantError = "artifact-backed local EVM subset does not support this calldata/staticcall path: unsupported opcode 0x" + tc.opcode + " in local EVM subset"
			}
			signature := tc.name + "()"
			for _, input := range []string{tc.name, signature, "0x" + methods[signature]} {
				got, err := devnet.CallContract(address, input)
				if err == nil || err.Error() != wantError || got.EncodedResult != "" || got.ExecutionStatus != "" {
					t.Errorf("read %s returned %+v (%v), want %s", input, got, err, wantError)
				}
			}
		}
	}
	t.Run("unsupported-expressions", func(t *testing.T) {
		checkRejected(t, "")
	})
	t.Run("missing-runtime", func(t *testing.T) {
		if err := os.Rename(fixture, fixture+".saved"); err != nil {
			t.Fatal(err)
		}
		checkRejected(t, "local deployed bytecode artifact is unavailable")
	})
	for _, tc := range []struct{ name, value, encoded string }{
		{"zeroAddress", "address(0)", abiZeroWord},
		{"twoBytes", `hex"a5ff"`, "0xa5ff" + strings.Repeat("0", 60)},
		{"smallBytes", `hex"a5ff"`, fmt.Sprintf("0x%064x%064xa5ff", 32, 2) + strings.Repeat("0", 60)},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, err := devnet.CallContract(address, tc.name)
			if err != nil || got.ReturnValue != tc.value || got.EncodedResult != tc.encoded ||
				got.ExecutionStatus != "hardhat_abi_selector_matched_deployed_bytecode_staticcall_subset" {
				t.Fatalf("named read returned %+v (%v), want recorded preview %s", got, err, tc.encoded)
			}
		})
	}
}

func TestIDECompiledBoolAndSignedPreview(t *testing.T) {
	const fixture = "ide-scalar-preview.json"
	devnet, address, methods := ideCompiledABIFixture(t, fixture, 5)
	raw, err := os.ReadFile(fixture)
	if err != nil {
		t.Fatal(err)
	}
	var compiled struct{ Source string }
	if err := json.Unmarshal(raw, &compiled); err != nil {
		t.Fatal(err)
	}
	artifact := devnet.contracts[address]
	artifact.Functions = mergeCompilerArtifactFunctions(artifact.Functions,
		extractContractFunctions(compiled.Source, false), compiled.Source)
	devnet.contracts[address] = artifact

	checkRejected := func(t *testing.T, want string) {
		t.Helper()
		for _, name := range []string{"enoughGas", "remaining"} {
			signature := name + "()"
			for _, input := range []string{name, signature, "0x" + methods[signature]} {
				got, err := devnet.CallContract(address, input)
				if err == nil || err.Error() != want || got.EncodedResult != "" || got.ExecutionStatus != "" {
					t.Errorf("read %s returned %+v (%v), want %s", input, got, err, want)
				}
			}
		}
	}
	t.Run("unsupported-expressions", func(t *testing.T) {
		checkRejected(t, "artifact-backed local EVM subset does not support this calldata/staticcall path: unsupported opcode 0x5a in local EVM subset")
	})
	t.Run("missing-runtime", func(t *testing.T) {
		if err := os.Rename(fixture, fixture+".saved"); err != nil {
			t.Fatal(err)
		}
		checkRejected(t, "local deployed bytecode artifact is unavailable")
	})
	for _, tc := range []struct{ name, value, encoded string }{
		{"approval", "true", fmt.Sprintf("0x%064x", 1)},
		{"denied", "false", abiZeroWord},
		{"offset", "-128", "0x" + strings.Repeat("ff", 31) + "80"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, err := devnet.CallContract(address, tc.name)
			if err != nil || got.ReturnValue != tc.value || got.EncodedResult != tc.encoded ||
				got.ExecutionStatus != "hardhat_abi_selector_matched_deployed_bytecode_staticcall_subset" {
				t.Fatalf("named read returned %+v (%v), want recorded preview %s", got, err, tc.encoded)
			}
		})
	}
}

func TestIDECompiledUnsignedPreview(t *testing.T) {
	const fixture = "ide-uint-preview.json"
	devnet, address, methods := ideCompiledABIFixture(t, fixture, 2)
	raw, err := os.ReadFile(fixture)
	if err != nil {
		t.Fatal(err)
	}
	var compiled struct{ Source string }
	if err := json.Unmarshal(raw, &compiled); err != nil {
		t.Fatal(err)
	}
	artifact := devnet.contracts[address]
	artifact.Functions = mergeCompilerArtifactFunctions(artifact.Functions,
		extractContractFunctions(compiled.Source, false), compiled.Source)
	devnet.contracts[address] = artifact

	checkRejected := func(t *testing.T, want string) {
		t.Helper()
		for _, input := range []string{"remaining", "remaining()", "0x" + methods["remaining()"]} {
			got, err := devnet.CallContract(address, input)
			if err == nil || err.Error() != want || got.EncodedResult != "" || got.ExecutionStatus != "" {
				t.Errorf("read %s returned %+v (%v), want %s", input, got, err, want)
			}
		}
	}
	t.Run("unsupported-expression", func(t *testing.T) {
		checkRejected(t, "artifact-backed local EVM subset does not support this calldata/staticcall path: unsupported opcode 0x5a in local EVM subset")
	})
	t.Run("missing-runtime", func(t *testing.T) {
		if err := os.Rename(fixture, fixture+".saved"); err != nil {
			t.Fatal(err)
		}
		checkRejected(t, "local deployed bytecode artifact is unavailable")
	})
	t.Run("literal-zero-preview", func(t *testing.T) {
		got, err := devnet.CallContract(address, "zero")
		if err != nil || got.ReturnValue != "0" || got.EncodedResult != abiZeroWord ||
			got.ExecutionStatus != "hardhat_abi_selector_matched_deployed_bytecode_staticcall_subset" {
			t.Fatalf("named read returned %+v (%v), want recorded zero preview", got, err)
		}
	})
}

func TestIDECompiledVoidRead(t *testing.T) {
	const fixture = "ide-void-read.json"
	devnet, address, methods := ideCompiledABIFixture(t, fixture, 3)
	for _, tc := range []struct {
		name, signature, wantError string
	}{
		{"checkGas", "checkGas()", "artifact-backed local EVM subset does not support this calldata/staticcall path: unsupported opcode 0x5a in local EVM subset"},
		{"succeeds", "succeeds()", ""},
		{"fails", "fails()", errEVMExecutionReverted.Error() + `: "check failed"`},
	} {
		selector := methods[tc.signature]
		if len(selector) != 8 {
			t.Fatalf("missing compiler selector for %s", tc.signature)
		}
		for _, call := range []string{tc.name, tc.signature, "0x" + selector} {
			t.Run(call, func(t *testing.T) {
				got, err := devnet.CallContract(address, call)
				if tc.wantError != "" {
					if err == nil || err.Error() != tc.wantError || got.ExecutionStatus != "" || got.EncodedResult != "" {
						t.Fatalf("compiled call returned %+v (%v), want %q", got, err, tc.wantError)
					}
					return
				}
				if err != nil || got.ReturnValue != "" || got.EncodedResult != "0x" ||
					got.ExecutionStatus != "evm_opcode_interpreter_staticcall_subset" {
					t.Fatalf("compiled call returned %+v (%v), want genuine empty output", got, err)
				}
			})
		}
	}
	t.Run("missing-runtime", func(t *testing.T) {
		if err := os.Rename(fixture, fixture+".saved"); err != nil {
			t.Fatal(err)
		}
		for _, call := range []string{"succeeds", "succeeds()", "0x" + methods["succeeds()"]} {
			got, err := devnet.CallContract(address, call)
			if err == nil || err.Error() != "local deployed bytecode artifact is unavailable" ||
				got.ExecutionStatus != "" || got.EncodedResult != "" {
				t.Errorf("compiled call %s returned %+v (%v), want unavailable runtime", call, got, err)
			}
		}
	})
}

func TestIDECompiledCustomErrors(t *testing.T) {
	const fixture = "ide-custom-errors.json"
	devnet, address, methods := ideCompiledABIFixture(t, fixture, 2)
	value := "0x" + methods["value(uint256)"]
	got, err := devnet.CallContract(address, value+fmt.Sprintf("%064x", 9))
	if err != nil || got.ReturnValue != "9" || got.EncodedResult != fmt.Sprintf("0x%064x", 9) {
		t.Fatalf("successful local read returned %+v (%v), want 9", got, err)
	}

	tooHigh := value + fmt.Sprintf("%064x", 11)
	var revert *IDEStaticRevertError
	for _, tc := range []struct{ call, signature, data string }{
		{tooHigh, "LimitReached((uint256,uint256))", fmt.Sprintf("0x15b857f2%064x%064x", 11, 10)},
		{"unavailable", "Unavailable()", "0xa3b8915f"},
		{"0x" + methods["unavailable()"], "Unavailable()", "0xa3b8915f"},
	} {
		_, err := devnet.CallContract(address, tc.call)
		if !errors.Is(err, errEVMExecutionReverted) || !errors.As(err, &revert) ||
			revert.Data != tc.data || err.Error() != errEVMExecutionReverted.Error()+": custom error "+tc.signature {
			t.Errorf("call %s returned (%v), want %s with %s", tc.call, err, tc.signature, tc.data)
		}
	}

	// A runtime-only compiler artifact can report bytes without naming an error.
	raw, err := os.ReadFile(fixture)
	if err != nil {
		t.Fatal(err)
	}
	var artifact map[string]json.RawMessage
	if err := json.Unmarshal(raw, &artifact); err != nil {
		t.Fatal(err)
	}
	delete(artifact, "abi")
	raw, err = json.Marshal(artifact)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(fixture, raw, 0o600); err != nil {
		t.Fatal(err)
	}
	_, err = devnet.CallContract(address, "unavailable")
	if !errors.As(err, &revert) || revert.Data != "0xa3b8915f" || err.Error() != errEVMExecutionReverted.Error() {
		t.Fatalf("runtime-only artifact returned %v, want the original generic revert with its bytes", err)
	}
}

func TestIDEStaticInvalidOpcodeScope(t *testing.T) {
	const code = "0xfe"
	const selector = "0x12345678"
	const unsupported = "unsupported opcode 0xfe in local EVM subset"
	if _, err := runStaticEVMSubset(code, selector, nil, true); !errors.Is(err, errEVMIDEInvalidOpcode) {
		t.Errorf("IDE execution returned %v", err)
	}
	if _, _, err := CallBoundedContract(code, selector, nil); err == nil || err.Error() != unsupported {
		t.Errorf("ordinary bounded read returned %v", err)
	}
	if _, err := runStatefulEVMSubset(code, selector, "0x0000000000000000000000000000000000000001", nil); err == nil || err.Error() != unsupported {
		t.Errorf("stateful subset returned %v", err)
	}
}

func TestIDECompiledRevertReporting(t *testing.T) {
	devnet, address, methods := ideCompiledABIFixture(t, "ide-revert.json", 2)
	selector := methods["fails()"]
	if len(selector) != 8 {
		t.Fatal("missing compiler selector for fails()")
	}
	for _, function := range []string{"fails", "fails()", "0x" + selector} {
		t.Run(function, func(t *testing.T) {
			got, err := devnet.CallContract(address, function)
			if !errors.Is(err, errEVMExecutionReverted) ||
				err.Error() != errEVMExecutionReverted.Error()+`: "preview stopped"` ||
				got.EncodedResult != "" || got.ExecutionStatus != "" {
				t.Fatalf("compiled revert returned %+v (%v), want the Solidity reason", got, err)
			}
		})
	}
	t.Run("successful-getter", func(t *testing.T) {
		got, err := devnet.CallContract(address, "value")
		if err != nil || got.ReturnValue != "42" || got.EncodedResult != fmt.Sprintf("0x%064x", 42) ||
			got.ExecutionStatus != "evm_opcode_interpreter_staticcall_subset" {
			t.Fatalf("compiled success returned %+v (%v), want ABI-encoded 42", got, err)
		}
	})
	t.Run("unsupported-opcode-preview", func(t *testing.T) {
		artifact := devnet.contracts[address]
		for i := range artifact.Functions {
			if artifact.Functions[i].Name == "value" {
				artifact.Functions[i].ReturnValue = "42"
			}
		}
		devnet.contracts[address] = artifact
		const artifactPath = "ide-revert.json"
		if err := os.WriteFile(artifactPath, []byte(`{"deployedBytecode":"0x58"}`), 0o600); err != nil {
			t.Fatal(err)
		}
		got, err := devnet.CallContract(address, "value")
		if err != nil || got.ReturnValue != "42" || got.EncodedResult != fmt.Sprintf("0x%064x", 42) ||
			got.ExecutionStatus != "hardhat_abi_selector_matched_deployed_bytecode_staticcall_subset" {
			t.Fatalf("unsupported instruction returned %+v (%v), want recorded preview", got, err)
		}
		_, err = devnet.CallContract(address, "0x"+methods["value()"])
		const want = "artifact-backed local EVM subset does not support this calldata/staticcall path: unsupported opcode 0x58 in local EVM subset"
		if err == nil || errors.Is(err, errEVMExecutionReverted) || err.Error() != want {
			t.Fatalf("explicit unsupported instruction error = %v, want %q", err, want)
		}
	})
}

func TestIDECompiledAllocationAndCallPanics(t *testing.T) {
	devnet, address, methods := ideCompiledABIFixture(t, "ide-preview-panics.json", 2)
	allocate := methods["allocationSize(uint256)"]
	callback := methods["callBeforeAssignment()"]
	if len(allocate) != 8 || len(callback) != 8 {
		t.Fatal("missing compiler selectors")
	}
	t.Run("ordinary-allocation", func(t *testing.T) {
		got, err := devnet.CallContract(address, "0x"+allocate+fmt.Sprintf("%064x", 9))
		if err != nil || got.ReturnValue != "9" || got.EncodedResult != fmt.Sprintf("0x%064x", 9) ||
			got.ExecutionStatus != "evm_opcode_interpreter_staticcall_subset" {
			t.Fatalf("compiled allocation returned %+v (%v), want 9", got, err)
		}
	})
	// The compiler rejects lengths that do not fit uint64 before allocation.
	tooWide := new(big.Int).Lsh(big.NewInt(1), 64)
	for _, tc := range []struct{ name, call, want string }{
		{"allocation-limit", "0x" + allocate + fmt.Sprintf("%064x", tooWide), "Panic(0x41): memory allocation exceeds Solidity limits"},
		{"uninitialized-function-name", "callBeforeAssignment", "Panic(0x51): uninitialized internal function pointer"},
		{"uninitialized-function-selector", "0x" + callback, "Panic(0x51): uninitialized internal function pointer"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, err := devnet.CallContract(address, tc.call)
			if !errors.Is(err, errEVMExecutionReverted) || !strings.Contains(err.Error(), tc.want) ||
				got.EncodedResult != "" || got.ExecutionStatus != "" {
				t.Fatalf("compiled call returned %+v (%v), want %s", got, err, tc.want)
			}
		})
	}
}

func TestIDERevertReasonFallback(t *testing.T) {
	reason := func(value string) []byte {
		t.Helper()
		data, err := hex.DecodeString("08c379a0" + encodeABIDynamicBytes([]byte(value))[2:])
		if err != nil {
			t.Fatal(err)
		}
		return data
	}
	panicWord := func(code byte) []byte {
		var data [36]byte
		copy(data[:4], []byte{0x4e, 0x48, 0x7b, 0x71})
		data[35] = code
		return data[:]
	}
	widePanic := panicWord(0x11)
	widePanic[4] = 1
	for _, tc := range []struct {
		name string
		data []byte
		want string
	}{
		{"empty", nil, ""},
		{"empty-string", reason(""), ""},
		{"unknown-selector", []byte{0xde, 0xad, 0xbe, 0xef}, ""},
		{"short-payload", []byte{0xda, 0x7a}, ""},
		{"truncated-panic", panicWord(0x11)[:35], ""},
		{"oversized-panic", append(panicWord(0x11), 0), ""},
		{"wide-panic-code", widePanic, ""},
		{"unknown-panic-code", panicWord(0xff), ""},
		{"truncated", reason("preview stopped")[:68], ""},
		{"invalid-utf8", reason("\xff"), ""},
		{"quoted-unicode", reason("检查\n失败"), strconv.Quote("检查\n失败")},
		{"ends-outside-limit", reason("preview stopped"), ""},
		{"oversized", reason(strings.Repeat("x", 4096)), ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			offset := int64(0)
			if tc.name == "ends-outside-limit" {
				offset = maxIDEMemory - 4
			}
			vm := evmSubsetVM{
				memory: tc.data,
				stack:  []*big.Int{big.NewInt(int64(len(tc.data))), big.NewInt(offset)},
			}
			want := errEVMExecutionReverted.Error()
			if tc.want != "" {
				want += ": " + tc.want
			}
			err := vm.ideRevertError()
			if !errors.Is(err, errEVMExecutionReverted) || err.Error() != want {
				t.Fatalf("REVERT error = %v, want %q", err, want)
			}
			var revert *IDEStaticRevertError
			if tc.name == "ends-outside-limit" || tc.name == "oversized" {
				if errors.As(err, &revert) {
					t.Fatalf("out-of-range revert returned API-visible data")
				}
			} else if !errors.As(err, &revert) || revert.Data != "0x"+hex.EncodeToString(tc.data) {
				t.Fatalf("expected the exact bounded revert data for %s, got %+v", tc.name, revert)
			}
		})
	}
	t.Run("ordinary-static-call", func(t *testing.T) {
		// Store the Panic selector and its 0x32 argument, then revert with that data.
		const code = "0x634e487b7160e01b5f52603260045260245ffd"
		if _, _, err := CallBoundedContract(code, "0x12345678", nil); err != errEVMExecutionReverted {
			t.Fatalf("ordinary static call returned %v, want the generic revert error", err)
		}
	})
}

func TestIDECompiledReturnDataCopy(t *testing.T) {
	const fixture = "ide-return-data-copy.json"
	devnet, address, methods := ideCompiledABIFixture(t, fixture, 2)
	raw, err := os.ReadFile(fixture)
	if err != nil {
		t.Fatal(err)
	}
	var compiled struct{ Source string }
	if err := json.Unmarshal(raw, &compiled); err != nil {
		t.Fatal(err)
	}
	artifact := devnet.contracts[address]
	artifact.Functions = mergeCompilerArtifactFunctions(artifact.Functions,
		extractContractFunctions(compiled.Source, false), compiled.Source)
	devnet.contracts[address] = artifact
	selector := methods["copyEmpty(uint256,uint256,uint256)"]
	if len(selector) != 8 {
		t.Fatal("missing compiler selector for copyEmpty")
	}
	for _, tc := range []struct {
		name, destination, offset, length string
		wantError                         bool
	}{
		{"empty-copy", "0", "0", "0", false},
		{"empty-copy-outside-memory", strings.Repeat("f", 64), "0", "0", false},
		{"nonzero-source-offset", "0", "1", "0", true},
		{"nonzero-length", "0", "0", "1", true},
		{"wide-source-offset", "0", "10000000000000000", "0", true},
		{"wide-length", "0", "0", "10000000000000000", true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			data := fmt.Sprintf("0x%s%064s%064s%064s", selector, tc.destination, tc.offset, tc.length)
			got, err := devnet.CallContract(address, data)
			if tc.wantError {
				if err == nil || !strings.HasSuffix(err.Error(), "RETURNDATACOPY range exceeds empty return data") ||
					errors.Is(err, errEVMExecutionReverted) || got.EncodedResult != "" || got.ExecutionStatus != "" {
					t.Fatalf("copy from empty return data returned %+v (%v), want bounds error", got, err)
				}
				return
			}
			if err != nil || got.ReturnValue != "7" || got.EncodedResult != fmt.Sprintf("0x%064x", 7) ||
				got.ExecutionStatus != "evm_opcode_interpreter_staticcall_subset" {
				t.Fatalf("compiled read returned %+v (%v), want ABI-encoded 7", got, err)
			}
		})
	}
	t.Run("named-bounds-error", func(t *testing.T) {
		for _, method := range []string{"outOfBounds", "outOfBounds()", "0x" + methods["outOfBounds()"]} {
			got, err := devnet.CallContract(address, method)
			if err == nil || !strings.HasSuffix(err.Error(), "RETURNDATACOPY range exceeds empty return data") ||
				errors.Is(err, errEVMExecutionReverted) || got.EncodedResult != "" || got.ExecutionStatus != "" {
				t.Errorf("read %s returned %+v (%v), want bounds error", method, got, err)
			}
		}
	})
	t.Run("opcode-scope", func(t *testing.T) {
		const calldata = "0x12345678"
		const code = "0x5f5f5f3e60006000f3"
		const unsupported = "unsupported opcode 0x3e in local EVM subset"
		if _, err := runStaticEVMSubset("0x5f5f3e", calldata, nil, true); err == nil || err.Error() != "stack underflow" {
			t.Errorf("IDE short stack returned %v", err)
		}
		if _, _, err := CallBoundedContract(code, calldata, nil); err == nil || err.Error() != unsupported {
			t.Errorf("ordinary static call returned %v", err)
		}
		if _, _, err := CallBoundedContractAs(code, calldata, address, nil); err == nil || err.Error() != unsupported {
			t.Errorf("ordinary static call with caller returned %v", err)
		}
		if _, err := runStatefulEVMSubset(code, calldata, address, nil); err == nil || err.Error() != unsupported {
			t.Errorf("stateful call returned %v", err)
		}
	})
}

func TestIDECompiledTransientRead(t *testing.T) {
	devnet, address, methods := ideCompiledABIFixture(t, "ide-transient-read.json", 2)
	artifact := devnet.contracts[address]
	slot := fmt.Sprintf("%064x", 7)
	wideSlot := strings.Repeat("f", 64)
	artifact.RuntimeStorage = map[string]string{
		"0x" + slot:     fmt.Sprintf("0x%064x", 11),
		"0x" + wideSlot: fmt.Sprintf("0x%064x", 23),
	}
	devnet.contracts[address] = artifact
	if len(methods["readCurrent()"]) != 8 || len(methods["readSlot(bytes32)"]) != 8 {
		t.Fatal("missing compiler selectors")
	}
	for _, tc := range []struct{ name, method string }{
		{"named-read", "readCurrent"},
		{"known-slot", "0x" + methods["readSlot(bytes32)"] + slot},
		{"wide-slot", "0x" + methods["readSlot(bytes32)"] + wideSlot},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, err := devnet.CallContract(address, tc.method)
			if err != nil || got.EncodedResult != abiZeroWord || got.ReturnValue != "0" ||
				got.ExecutionStatus != "evm_opcode_interpreter_staticcall_subset" {
				t.Fatalf("compiled read returned %+v (%v), want ABI-encoded zero", got, err)
			}
		})
	}
	t.Run("opcode-scope", func(t *testing.T) {
		const code = "0x60075c5f5260205ff3"
		const calldata = "0x12345678"
		const unsupported = "unsupported opcode 0x5c in local EVM subset"
		if _, err := runStaticEVMSubset("0x5c", calldata, nil, true); err == nil || err.Error() != "stack underflow" {
			t.Errorf("IDE read without a slot returned %v", err)
		}
		if _, err := runStaticEVMSubset("0x600160075d00", calldata, nil, true); err == nil || err.Error() != "unsupported opcode 0x5d in local EVM subset" {
			t.Errorf("IDE static execution accepted TSTORE: %v", err)
		}
		if _, _, err := CallBoundedContract(code, calldata, nil); err == nil || err.Error() != unsupported {
			t.Errorf("bounded static call returned %v", err)
		}
		if _, err := runStatefulEVMSubset(code, calldata, address, nil); err == nil || err.Error() != unsupported {
			t.Errorf("stateful call returned %v", err)
		}
	})
}

func TestIDECompiledMemorySize(t *testing.T) {
	devnet, address, methods := ideCompiledABIFixture(t, "ide-memory-size.json", 5)
	for _, tc := range []struct {
		method, firstWord string
		size              int
	}{
		{"size()", "", 96},
		{"afterStore()", "", 288},
		{"afterLoad()", strings.Repeat("0", 64), 320},
		{"afterHash()", hex.EncodeToString(legacyKeccak256([]byte{0})), 288},
		{"afterEmptyHash()", hex.EncodeToString(legacyKeccak256(nil)), 96},
	} {
		t.Run(tc.method, func(t *testing.T) {
			selector := methods[tc.method]
			if len(selector) != 8 {
				t.Fatalf("missing compiler selector for %s", tc.method)
			}
			want := fmt.Sprintf("0x%s%064x", tc.firstWord, tc.size)
			got, err := devnet.CallContract(address, "0x"+selector)
			if err != nil || got.EncodedResult != want ||
				got.ExecutionStatus != "evm_opcode_interpreter_staticcall_subset" {
				t.Fatalf("compiled read returned %+v (%v), want %s", got, err, want)
			}
		})
	}

	t.Run("empty-memory-and-opcode-scope", func(t *testing.T) {
		const code = "0x595f5260205ff3"
		const calldata = "0x12345678"
		got, err := runStaticEVMSubset(code, calldata, nil, true)
		if err != nil || got.EncodedResult != abiZeroWord {
			t.Errorf("IDE static call returned %+v (%v), want zero before the first memory access", got, err)
		}
		const unsupported = "unsupported opcode 0x59 in local EVM subset"
		if _, _, err := CallBoundedContract(code, calldata, nil); err == nil || err.Error() != unsupported {
			t.Errorf("bounded static call returned %v", err)
		}
		if _, _, err := CallBoundedContractAs(code, calldata, address, nil); err == nil || err.Error() != unsupported {
			t.Errorf("bounded static call with caller returned %v", err)
		}
		if _, err := runStatefulEVMSubset(code, calldata, address, nil); err == nil || err.Error() != unsupported {
			t.Errorf("stateful call returned %v", err)
		}
	})
}

func TestIDECompiledReturnDataSize(t *testing.T) {
	devnet, address, methods := ideCompiledABIFixture(t, "ide-return-data-size.json", 1)
	selector := methods["size()"]
	if len(selector) != 8 {
		t.Fatal("missing compiler selector for size()")
	}
	for _, method := range []string{"size", "size()", "0x" + selector} {
		t.Run(method, func(t *testing.T) {
			got, err := devnet.CallContract(address, method)
			if err != nil || got.ReturnValue != "0" || got.EncodedResult != abiZeroWord ||
				got.ExecutionStatus != "evm_opcode_interpreter_staticcall_subset" {
				t.Fatalf("compiled read returned %+v (%v), want ABI-encoded zero", got, err)
			}
		})
	}
	t.Run("ordinary-runtimes", func(t *testing.T) {
		const code = "0x3d60005260206000f3"
		const calldata = "0x12345678"
		const unsupported = "unsupported opcode 0x3d in local EVM subset"
		if _, _, err := CallBoundedContract(code, calldata, nil); err == nil || err.Error() != unsupported {
			t.Errorf("ordinary static call returned %v", err)
		}
		if _, _, err := CallBoundedContractAs(code, calldata, address, nil); err == nil || err.Error() != unsupported {
			t.Errorf("ordinary static call with caller returned %v", err)
		}
		if _, err := runStatefulEVMSubset(code, calldata, address, nil); err == nil || err.Error() != unsupported {
			t.Errorf("stateful call returned %v", err)
		}
	})
}

func TestIDECompiledSelfCodeSize(t *testing.T) {
	const artifactPath = "ide-self-code-size.json"
	devnet, address, methods := ideCompiledABIFixture(t, artifactPath, 7)
	bytecode, ok := hardhatDeployedBytecode(artifactPath)
	if !ok || len(bytecode) < 4 {
		t.Fatal("missing fixture runtime bytecode")
	}
	for _, signature := range []string{"size()", "operandSize(uint256)", "otherSize()", "codeBytes()", "codeSlice(uint256)", "codeHash()", "operandCodeHash(uint256)"} {
		if len(methods[signature]) != 8 {
			t.Fatalf("missing compiler selector for %s", signature)
		}
	}
	size := (len(bytecode) - 2) / 2
	paddedAddress := strings.Repeat("0", 24) + address[2:]
	for _, tc := range []struct{ name, method string }{
		{"named", "size"},
		{"selector", "0x" + methods["size()"]},
		{"self-operand", "0x" + methods["operandSize(uint256)"] + paddedAddress},
		{"masked-self-operand", "0x" + methods["operandSize(uint256)"] + strings.Repeat("f", 24) + address[2:]},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, err := devnet.CallContract(address, tc.method)
			if err != nil || got.ReturnValue != strconv.Itoa(size) || got.EncodedResult != fmt.Sprintf("0x%064x", size) ||
				got.ExecutionStatus != "evm_opcode_interpreter_staticcall_subset" {
				t.Fatalf("compiled read returned %+v (%v), want length %d", got, err, size)
			}
		})
	}
	t.Run("hash-runtime", func(t *testing.T) {
		runtime, err := hex.DecodeString(bytecode[2:])
		if err != nil {
			t.Fatal(err)
		}
		digest := sha3.NewLegacyKeccak256()
		_, _ = digest.Write(runtime)
		want := "0x" + hex.EncodeToString(digest.Sum(nil))
		for _, method := range []string{
			"codeHash", "0x" + methods["codeHash()"],
			"0x" + methods["operandCodeHash(uint256)"] + strings.Repeat("f", 24) + address[2:],
		} {
			got, err := devnet.CallContract(address, method)
			if err != nil || got.EncodedResult != want || got.ReturnValue != want ||
				got.ExecutionStatus != "evm_opcode_interpreter_staticcall_subset" {
				t.Errorf("runtime hash for %s returned %+v (%v), want %s", method, got, err, want)
			}
		}
	})
	t.Run("hash-scope", func(t *testing.T) {
		method := "0x" + methods["operandCodeHash(uint256)"] + fmt.Sprintf("%064x", 2)
		got, err := devnet.CallContract(address, method)
		if err == nil || err.Error() != "external contract code is unavailable in local IDE preview" || got.EncodedResult != "" {
			t.Errorf("other-address hash returned %+v (%v)", got, err)
		}
		const code = "0x60013f5f5260205ff3"
		const calldata = "0x12345678"
		const unsupported = "unsupported opcode 0x3f in local EVM subset"
		if _, _, err := CallBoundedContract(code, calldata, nil); err == nil || err.Error() != unsupported {
			t.Errorf("bounded static call returned %v", err)
		}
		if _, err := runStatefulEVMSubset(code, calldata, address, nil); err == nil || err.Error() != unsupported {
			t.Errorf("stateful call returned %v", err)
		}
	})
	t.Run("copy-self-code", func(t *testing.T) {
		raw, err := hex.DecodeString(bytecode[2:])
		if err != nil {
			t.Fatal(err)
		}
		got, err := devnet.CallContract(address, "codeBytes")
		if err != nil || got.ReturnValue != bytecode || got.EncodedResult != encodeABIDynamicBytes(raw) ||
			got.ExecutionStatus != "evm_opcode_interpreter_staticcall_subset" {
			t.Fatalf("compiled copy returned %d displayed bytes (%v), want %d", len(got.ReturnValue)/2-1, err, len(raw))
		}
	})
	t.Run("copy-padding", func(t *testing.T) {
		for _, tc := range []struct {
			offset int
			want   string
		}{
			{0, bytecode[:10] + strings.Repeat("0", 56)},
			{size - 1, "0x" + bytecode[len(bytecode)-2:] + strings.Repeat("0", 62)},
			{size, abiZeroWord},
		} {
			calldata := fmt.Sprintf("0x%s%064x", methods["codeSlice(uint256)"], tc.offset)
			got, err := devnet.CallContract(address, calldata)
			if err != nil || got.ReturnValue != tc.want || got.EncodedResult != tc.want {
				t.Errorf("copy at offset %d returned %+v (%v), want %q", tc.offset, got, err, tc.want)
			}
		}
	})
	t.Run("copy-scope", func(t *testing.T) {
		const calldata = "0x12345678"
		const empty = "0x5f5f5f60023c00"
		if got, err := runStaticEVMSubset(empty, calldata, nil, true); err != nil || got.EncodedResult != "0x" {
			t.Errorf("empty copy returned %+v (%v), want an empty successful result", got, err)
		}
		const other = "0x60015f5f60023c00"
		vm := evmSubsetVM{allowIDEOpcodes: true, contractAddress: address}
		if _, err := vm.runStatic(other, calldata); err == nil || err.Error() != "external contract code is unavailable in local IDE preview" {
			t.Errorf("copy from another address returned %v", err)
		}
		const self = "0x60015f5f60013c00"
		if _, _, err := CallBoundedContract(self, calldata, nil); err == nil || err.Error() != "unsupported opcode 0x3c in local EVM subset" {
			t.Errorf("bounded copy returned %v", err)
		}
		if _, err := runStatefulEVMSubset(self, calldata, address, nil); err == nil || err.Error() != "unsupported opcode 0x3c in local EVM subset" {
			t.Errorf("stateful copy returned %v", err)
		}
	})
	t.Run("external-context-unavailable", func(t *testing.T) {
		for _, method := range []string{"otherSize", "0x" + methods["otherSize()"]} {
			got, err := devnet.CallContract(address, method)
			if err == nil || err.Error() != "external contract code is unavailable in local IDE preview" || got.EncodedResult != "" {
				t.Errorf("compiled read %s returned %+v (%v), want unavailable external context", method, got, err)
			}
		}
	})
	t.Run("opcode-scope", func(t *testing.T) {
		const calldata = "0x12345678"
		const code = "0x60013b5f5260205ff3"
		if _, err := runStaticEVMSubset(code, calldata, nil, true); !errors.Is(err, errEVMStaticAddressUnavailable) {
			t.Errorf("IDE call without address context returned %v", err)
		}
		const unsupported = "unsupported opcode 0x3b in local EVM subset"
		if _, _, err := CallBoundedContract(code, calldata, nil); err == nil || err.Error() != unsupported {
			t.Errorf("bounded static call returned %v", err)
		}
		if _, err := runStatefulEVMSubset(code, calldata, address, nil); err == nil || err.Error() != unsupported {
			t.Errorf("stateful call returned %v", err)
		}
	})
}

func TestIDECompiledCodeSize(t *testing.T) {
	const artifactPath = "ide-codesize.json"
	devnet, address, methods := ideCompiledABIFixture(t, artifactPath, 2)
	bytecode, ok := hardhatDeployedBytecode(artifactPath)
	if !ok || len(bytecode) < 4 {
		t.Fatal("missing fixture bytecode")
	}
	size := (len(bytecode) - 2) / 2
	last := bytecode[len(bytecode)-2:]
	for _, tc := range []struct{ method, display, encoded string }{
		{"size()", strconv.Itoa(size), fmt.Sprintf("0x%064x", size)},
		{"lastByte()", "0x" + last, "0x" + last + strings.Repeat("00", 31)},
	} {
		t.Run(tc.method, func(t *testing.T) {
			selector := methods[tc.method]
			if len(selector) != 8 {
				t.Fatalf("missing compiler selector for %s", tc.method)
			}
			got, err := devnet.CallContract(address, "0x"+selector)
			if err != nil || got.ReturnValue != tc.display || got.EncodedResult != tc.encoded ||
				got.ExecutionStatus != "evm_opcode_interpreter_staticcall_subset" {
				t.Fatalf("compiled call returned %+v (%v), want %s / %s", got, err, tc.display, tc.encoded)
			}
		})
	}
	t.Run("existing-runtimes", func(t *testing.T) {
		const calldata = "0x12345678"
		const code = "0x3860005260206000f3"
		const unsupported = "unsupported opcode 0x38 in local EVM subset"
		if _, _, err := CallBoundedContract(code, calldata, nil); err == nil || err.Error() != unsupported {
			t.Errorf("ordinary static call returned %v", err)
		}
		if _, _, err := CallBoundedContractAs(code, calldata, address, nil); err == nil || err.Error() != unsupported {
			t.Errorf("static call with caller returned %v", err)
		}
		if _, err := runStatefulEVMSubset(code, calldata, address, nil); err == nil || err.Error() != unsupported {
			t.Errorf("stateful call returned %v", err)
		}
	})
}

func TestIDECompiledBlockTime(t *testing.T) {
	devnet, address, methods := ideCompiledABIFixture(t, "ide-block-time.json", 1)
	selector := methods["observedTime()"]
	if len(selector) != 8 {
		t.Fatal("missing compiler selector for observedTime()")
	}
	check := func(blockTime time.Time) {
		t.Helper()
		for _, call := range []string{"observedTime", "observedTime()", "0x" + selector} {
			got, err := devnet.CallContract(address, call)
			if err != nil || got.ReturnValue != strconv.FormatInt(blockTime.Unix(), 10) ||
				got.EncodedResult != fmt.Sprintf("0x%064x", blockTime.Unix()) ||
				got.ExecutionStatus != "evm_opcode_interpreter_staticcall_subset" {
				t.Errorf("block time %s via %s returned %+v (%v)", blockTime, call, got, err)
			}
		}
	}

	epoch := time.Unix(0, 0)
	devnet.blocks[len(devnet.blocks)-1].Time = epoch
	check(epoch)
	next := time.Unix(1_700_000_123, 987_000_000)
	devnet.blocks = append(devnet.blocks, Block{Time: next})
	check(next)

	devnet.blocks = nil
	for _, call := range []string{"observedTime", "0x" + selector} {
		if _, err := devnet.CallContract(address, call); !errors.Is(err, errEVMStaticBlockTimeUnavailable) {
			t.Errorf("call without a current block via %s returned %v", call, err)
		}
	}
}

func TestIDEStaticBlockTimeRequiresContext(t *testing.T) {
	const code = "0x425f5260205ff3"
	const selector = "0x12345678"
	for _, blockTime := range []time.Time{{}, time.Unix(-1, 0)} {
		vm := evmSubsetVM{blockTime: blockTime, allowIDEOpcodes: true}
		if _, err := vm.runStatic(code, selector); !errors.Is(err, errEVMStaticBlockTimeUnavailable) {
			t.Errorf("TIMESTAMP with unavailable time %s returned %v", blockTime, err)
		}
	}
	if _, _, err := CallBoundedContract(code, selector, nil); err == nil ||
		err.Error() != "unsupported opcode 0x42 in local EVM subset" {
		t.Errorf("ordinary bounded read returned %v", err)
	}
}

func TestIDECompiledLocalChainID(t *testing.T) {
	fixture, address, methods := ideCompiledABIFixture(t, "ide-local-chain-id.json", 1)
	selector := "0x" + methods["localChainId()"]
	if len(selector) != 10 {
		t.Fatal("missing compiler selector for localChainId()")
	}
	artifact := fixture.contracts[address]
	for _, chainID := range []int64{7425, 1<<40 + 123} {
		t.Run(strconv.FormatInt(chainID, 10), func(t *testing.T) {
			cfg := DefaultNetworkConfig("devnet")
			cfg.ChainID = chainID
			devnet := NewDevnet(cfg)
			devnet.contracts[address] = artifact
			for _, call := range []string{"localChainId", "localChainId()", selector} {
				got, err := devnet.CallContract(address, call)
				if err != nil || got.ReturnValue != strconv.FormatInt(chainID, 10) ||
					got.EncodedResult != fmt.Sprintf("0x%064x", chainID) ||
					got.ExecutionStatus != "evm_opcode_interpreter_staticcall_subset" {
					t.Errorf("configured chain ID %d via %s returned %+v (%v)", chainID, call, got, err)
				}
			}
		})
	}
	for _, chainID := range []int64{0, -1} {
		cfg := DefaultNetworkConfig("devnet")
		cfg.ChainID = chainID
		devnet := NewDevnet(cfg)
		devnet.contracts[address] = artifact
		if _, err := devnet.CallContract(address, "localChainId"); !errors.Is(err, errEVMStaticChainIDUnavailable) {
			t.Errorf("named call with chain ID %d returned %v", chainID, err)
		}
	}
}

func TestIDEStaticChainIDRequiresConfig(t *testing.T) {
	const code = "0x465f5260205ff3"
	const selector = "0x12345678"
	if _, err := runStaticEVMSubset(code, selector, nil, true); !errors.Is(err, errEVMStaticChainIDUnavailable) {
		t.Errorf("CHAINID without a network returned %v", err)
	}
	if _, _, err := CallBoundedContract(code, selector, nil); err == nil ||
		err.Error() != "unsupported opcode 0x46 in local EVM subset" {
		t.Errorf("ordinary bounded read returned %v", err)
	}
}

func TestIDECompiledCallerContext(t *testing.T) {
	devnet, address, methods := ideCompiledABIFixture(t, "ide-caller-context.json", 2)
	selector := methods["currentCaller()"]
	if len(selector) != 8 {
		t.Fatal("missing compiler selector for currentCaller()")
	}
	got, err := devnet.CallContract(address, "value")
	if err != nil || got.ReturnValue != "7" || got.EncodedResult != fmt.Sprintf("0x%064x", 7) ||
		got.ExecutionStatus != "evm_opcode_interpreter_staticcall_subset" {
		t.Fatalf("context-independent getter returned %+v (%v), want 7", got, err)
	}
	for _, tc := range []struct{ name, call string }{
		{"name", "currentCaller"}, {"signature", "currentCaller()"}, {"selector", "0x" + selector},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, err := devnet.CallContract(address, tc.call)
			if err == nil || !strings.Contains(err.Error(), "static caller context unavailable") ||
				got.ReturnValue != "" || got.EncodedResult != "" || got.ExecutionStatus != "" {
				t.Fatalf("caller-dependent read returned %+v (%v), want a missing context error", got, err)
			}
		})
	}
	t.Run("repeated-words", func(t *testing.T) {
		// Store caller, caller + 1, and a fresh CALLER as three return words.
		const code = "0x33806001016020526000523360405260606000f3"
		const selector = "0x12345678"
		addressWord := "89" + strings.Repeat("ab", 19)
		address, ok := new(big.Int).SetString(addressWord, 16)
		if !ok {
			t.Fatal("invalid caller fixture")
		}
		overflow := new(big.Int).Lsh(big.NewInt(1), 256)
		overflow.Add(overflow, big.NewInt(7))
		for _, tc := range []struct {
			name              string
			caller            *big.Int
			word, incremented string
		}{
			{"explicit-zero", new(big.Int), "0", "1"},
			{"address", address, addressWord, addressWord[:len(addressWord)-2] + "ac"},
			{"negative", big.NewInt(-1), strings.Repeat("f", 64), "0"},
			{"overflow", overflow, "7", "8"},
		} {
			t.Run(tc.name, func(t *testing.T) {
				before := new(big.Int).Set(tc.caller)
				want := fmt.Sprintf("0x%064s%064s%064s", tc.word, tc.incremented, tc.word)
				for _, ide := range []bool{false, true} {
					got, err := runStaticEVMSubsetWithCaller(code, selector, nil, tc.caller, ide)
					if err != nil || got.EncodedResult != want || got.StepCount != 14 {
						t.Fatalf("IDE=%t: got %+v (%v), want %s in 14 steps", ide, got, err, want)
					}
					if tc.caller.Cmp(before) != 0 {
						t.Fatalf("IDE=%t: caller changed from %x to %x", ide, before, tc.caller)
					}
				}
			})
		}
	})
}

func TestIDECompiledSelfAddress(t *testing.T) {
	devnet, address, methods := ideCompiledABIFixture(t, "ide-self-address.json", 1)
	selector := "0x" + methods["self()"]
	if len(selector) != 10 {
		t.Fatal("missing compiler selector for self()")
	}
	artifact := devnet.contracts[address]
	const secondAddress = "0x00112233445566778899aabbccddeeff00112233"
	artifact.Address = secondAddress
	devnet.contracts[secondAddress] = artifact
	for _, deployment := range []string{address, secondAddress} {
		wantABI := "0x" + strings.Repeat("0", 24) + deployment[2:]
		for _, call := range []string{"self", "self()", selector} {
			got, err := devnet.CallContract(deployment, call)
			if err != nil || got.ReturnValue != deployment || got.EncodedResult != wantABI ||
				got.ExecutionStatus != "evm_opcode_interpreter_staticcall_subset" {
				t.Errorf("self at %s via %s returned %+v (%v), want %s", deployment, call, got, err, wantABI)
			}
		}
	}
	copied := " " + strings.ToUpper(secondAddress) + " "
	result, err := devnet.CallContract(copied, selector)
	if err != nil || result.Address != secondAddress || result.ReturnValue != secondAddress ||
		result.EncodedResult != "0x"+strings.Repeat("0", 24)+secondAddress[2:] {
		t.Errorf("copied address returned %+v (%v), want %s", result, err, secondAddress)
	}
	artifact.Address = ""
	devnet.contracts[secondAddress] = artifact
	if _, err := devnet.CallContract(secondAddress, "self"); !errors.Is(err, errEVMStaticAddressUnavailable) {
		t.Errorf("named call without contract metadata returned %v", err)
	}
}

func TestIDEStaticAddressRequiresContractContext(t *testing.T) {
	const code = "0x305f5260205ff3"
	const selector = "0x12345678"
	for _, address := range []string{"", "0x01", "0x000000000000000000000000000000000000000g"} {
		vm := evmSubsetVM{contractAddress: address, allowIDEOpcodes: true}
		if _, err := vm.runStatic(code, selector); !errors.Is(err, errEVMStaticAddressUnavailable) {
			t.Errorf("ADDRESS with invalid contract metadata %q returned %v", address, err)
		}
	}
	if _, _, err := CallBoundedContract(code, selector, nil); err == nil ||
		err.Error() != "unsupported opcode 0x30 in local EVM subset" {
		t.Errorf("ordinary bounded read returned %v", err)
	}
}

func TestIDEStaticArtifactBytecodeReadCompatibility(t *testing.T) {
	t.Chdir(t.TempDir())
	if err := os.WriteFile(contractCompilerConfigPath, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	const artifactPath = "runtime.json"
	for _, tc := range []struct{ name, artifact string }{
		{"compiled", `{"contractName":"Example","sourceName":"contracts/Example.sol","abi":[{"type":"function","name":"value"}],"bytecode":"0x60","deployedBytecode":"0x5f00"}`},
		{"null-ABI", `{"abi":null,"deployedBytecode":"0x00"}`},
		{"null-creation-code", `{"bytecode": null,"deployedBytecode":"0x5f00"}`},
		{"escaped-creation-code", `{"bytecode": "\u0030x60","deployedBytecode":"0x5f00"}`},
		{"non-string-creation-code", `{"bytecode":{"object":"0x60"},"deployedBytecode":"0x5f00"}`},
		{"duplicate-invalid-creation-code", `{"BYTECODE":false,"bytecode":"0x60","deployedBytecode":"0x5f00"}`},
		{"missing-code", `{"abi":[],"bytecode":"0x5f00"}`},
		{"bad-metadata", `{"deployedBytecode":"0x5f00","sourceName":7}`},
		{"truncated-file", `{"deployedBytecode":"0x5f00","abi":[`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if err := os.WriteFile(artifactPath, []byte(tc.artifact), 0o600); err != nil {
				t.Fatal(err)
			}
			var full hardhatArtifactFile
			wantOK := json.Unmarshal([]byte(tc.artifact), &full) == nil && full.DeployedBytecode != ""
			got, ok := hardhatDeployedBytecode(artifactPath)
			if ok != wantOK || ok && got != full.DeployedBytecode || !ok && got != "" {
				t.Fatalf("got (%q, %v), full artifact reader returned (%q, %v)", got, ok, full.DeployedBytecode, wantOK)
			}
		})
	}
	t.Run("project-discovery-and-file-replacement", func(t *testing.T) {
		write := func(name, content string) {
			t.Helper()
			if err := os.WriteFile(name, []byte(content), 0o600); err != nil {
				t.Fatal(err)
			}
		}
		expect := func(want string, wantOK bool) {
			t.Helper()
			got, ok := hardhatDeployedBytecode(artifactPath)
			if got != want || ok != wantOK {
				t.Errorf("runtime file = (%q, %v), want (%q, %v)", got, ok, want, wantOK)
			}
		}
		parent := t.TempDir()
		nested := filepath.Join(parent, "workspace")
		if err := os.Mkdir(nested, 0o700); err != nil {
			t.Fatal(err)
		}
		parentArtifact := filepath.Join(parent, artifactPath)
		nestedMarker := filepath.Join(nested, contractCompilerConfigPath)
		write(filepath.Join(parent, contractCompilerConfigPath), "")
		write(parentArtifact, `{"deployedBytecode":"0x5f00"}`)
		write(filepath.Join(nested, artifactPath), `{"deployedBytecode":"0x6000"}`)
		t.Chdir(nested)

		expect("0x5f00", true)
		write(nestedMarker, "")
		expect("0x6000", true)
		write(artifactPath, `{"deployedBytecode":"0x6001"}`)
		expect("0x6001", true)
		if err := os.Remove(artifactPath); err != nil {
			t.Fatal(err)
		}
		expect("", false)
		if err := os.Remove(nestedMarker); err != nil {
			t.Fatal(err)
		}
		expect("0x5f00", true)
	})
}

func TestIDECompiledCodeCopy(t *testing.T) {
	devnet, address, methods := ideCompiledABIFixture(t, "ide-codecopy.json", 1)
	selector := methods["word(uint256)"]
	if len(selector) != 8 {
		t.Fatal("missing compiler selector for word(uint256)")
	}
	bytecode, ok := hardhatDeployedBytecode("ide-codecopy.json")
	if !ok || len(bytecode) < 66 {
		t.Fatal("missing fixture bytecode")
	}
	codeSize := (len(bytecode) - 2) / 2
	for _, tc := range []struct{ name, index, want string }{
		{"first-word", fmt.Sprintf("%064x", 0), bytecode[:66]},
		{"crossing-end", fmt.Sprintf("%064x", codeSize-3), "0x" + bytecode[len(bytecode)-6:] + strings.Repeat("00", 29)},
		{"at-end", fmt.Sprintf("%064x", codeSize), abiZeroWord},
		{"wide-index", strings.Repeat("f", 64), abiZeroWord},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, err := devnet.CallContract(address, "0x"+selector+tc.index)
			if err != nil || got.ReturnValue != tc.want || got.EncodedResult != tc.want ||
				got.ExecutionStatus != "evm_opcode_interpreter_staticcall_subset" {
				t.Fatalf("compiled CODECOPY returned %+v (%v), want %s", got, err, tc.want)
			}
		})
	}
}

func TestIDEStaticCodeCopy(t *testing.T) {
	const calldata = "0x12345678"
	const caller = "0x0000000000000000000000000000000000000001"
	const code = "0x60015f5f39"
	const unsupported = "unsupported opcode 0x39 in local EVM subset"
	if _, err := runStaticEVMSubset("0x5f5f39", calldata, nil, true); err == nil || err.Error() != "stack underflow" {
		t.Errorf("IDE short stack returned %v", err)
	}
	if _, err := runStaticEVMSubset("0x60025f620fffff39", calldata, nil, true); err == nil ||
		err.Error() != "CODECOPY range exceeds local IDE memory limit" {
		t.Errorf("IDE copy crossing the memory limit returned %v", err)
	}
	if _, _, err := CallBoundedContract(code, calldata, nil); err == nil || err.Error() != unsupported {
		t.Errorf("ordinary static call returned %v", err)
	}
	if _, _, err := CallBoundedContractAs(code, calldata, caller, nil); err == nil || err.Error() != unsupported {
		t.Errorf("static call with caller returned %v", err)
	}
	if _, err := runStatefulEVMSubset(code, calldata, caller, nil); err == nil || err.Error() != unsupported {
		t.Errorf("stateful call returned %v", err)
	}
}

func TestIDECompiledBytesEcho(t *testing.T) {
	testIDECompiledBytesEcho(t, "ide-bytes-echo.json")
}

func TestIDECompiledMemoryEcho(t *testing.T) {
	testIDECompiledBytesEcho(t, "ide-memory-echo.json")
}

func testIDECompiledBytesEcho(t *testing.T, artifactPath string) {
	t.Helper()
	devnet, address, methods := ideCompiledABIFixture(t, artifactPath, 1)
	selector := methods["echo(bytes)"]
	if len(selector) != 8 {
		t.Fatal("missing compiler selector for echo(bytes)")
	}
	for _, tc := range []struct{ name, data string }{
		{"empty", ""},
		{"binary", "\x00\xff\x80"},
		{"one-word", strings.Repeat("\xa5", 32)},
		{"two-words", strings.Repeat("\xa5", 32) + "\xff"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			raw := hex.EncodeToString([]byte(tc.data))
			want := fmt.Sprintf("0x%064x%064x%s", 32, len(tc.data), raw)
			want += strings.Repeat("00", (32-len(tc.data)%32)%32)
			got, err := devnet.CallContract(address, "0x"+selector+want[2:])
			if err != nil || got.ReturnValue != "0x"+raw || got.EncodedResult != want ||
				got.ExecutionStatus != "evm_opcode_interpreter_staticcall_subset" {
				t.Fatalf("compiled echo returned %+v (%v), want %s", got, err, want)
			}
		})
	}
	t.Run("truncated-input", func(t *testing.T) {
		calldata := fmt.Sprintf("0x%s%064x%064x", selector, 32, 1)
		if _, err := devnet.CallContract(address, calldata); err == nil || !strings.Contains(err.Error(), "execution reverted") {
			t.Fatalf("expected compiler ABI validation to revert, got %v", err)
		}
	})
	t.Run("invalid-hex-spelling", func(t *testing.T) {
		for _, tc := range []struct{ input, want string }{
			{"0X" + strings.ToUpper(selector) + "G0", "function not found in local contract artifact"},
			{"0X" + strings.ToUpper(selector) + "F", "odd length hex string"},
			{selector + "g0", "function not found in local contract artifact"},
			{strings.ToUpper(selector) + "F", "odd length hex string"},
		} {
			_, err := devnet.CallContract(address, tc.input)
			if err == nil || !strings.Contains(err.Error(), tc.want) {
				t.Errorf("invalid calldata %q returned %v, want %q", tc.input, err, tc.want)
			}
		}
	})
	t.Run("uppercase-calldata", func(t *testing.T) {
		want := fmt.Sprintf("0x%064x%064xa5%s", 32, 1, strings.Repeat("00", 31))
		bareCalldata := strings.ToUpper(selector + want[2:])
		for _, calldata := range []string{
			"  0X" + bareCalldata + "  ", bareCalldata, selector + want[2:],
			"0x" + selector + strings.ToUpper(want[2:]), selector + strings.ToUpper(want[2:]),
		} {
			got, err := devnet.CallContract(address, calldata)
			if err != nil || got.ReturnValue != "0xa5" || got.EncodedResult != want ||
				got.ExecutionStatus != "evm_opcode_interpreter_staticcall_subset" {
				t.Fatalf("compiled echo returned %+v (%v), want %s", got, err, want)
			}
		}
	})
}

func TestIDEStaticDupPreservesOperands(t *testing.T) {
	// Duplicate seven, transform the copy, and return both words.
	// The arithmetic result occupies offset zero and the original occupies offset 32.
	const returnBoth = "5f5260205260405ff3"
	for _, tc := range []struct{ name, opcodes, firstWord string }{
		{"add", "600780600301", fmt.Sprintf("%064x", 10)},
		{"not", "60078019", strings.Repeat("f", 63) + "8"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, err := runStaticEVMSubset("0x"+tc.opcodes+returnBoth, "0x12345678", nil, true)
			want := "0x" + tc.firstWord + fmt.Sprintf("%064x", 7)
			if err != nil || got.EncodedResult != want {
				t.Fatalf("DUP followed by %s returned %+v (%v), want %s", tc.name, got, err, want)
			}
		})
	}
}

func TestIDEStaticStackConstants(t *testing.T) {
	// Store the transformed result at offset zero and the original at offset 32.
	const returnBoth = "5f5260205260405ff3"
	for _, tc := range []struct{ name, opcodes, firstWord, secondWord string }{
		{"false-not", "5f60011519", strings.Repeat("f", 64), fmt.Sprintf("%064x", 0)},
		{"true-add", "60015f15600101", fmt.Sprintf("%064x", 2), fmt.Sprintf("%064x", 1)},
		{"max-push1-not", "60ff8019", strings.Repeat("f", 62) + "00", fmt.Sprintf("%064x", 255)},
		{"push2-zero", "6100008019", strings.Repeat("f", 64), fmt.Sprintf("%064x", 0)},
		{"push2-last-shared-word", "6100ff8019", strings.Repeat("f", 62) + "00", fmt.Sprintf("%064x", 255)},
		{"push2-first-wide-word", "6101008019", strings.Repeat("f", 61) + "eff", fmt.Sprintf("%064x", 256)},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			want := "0x" + tc.firstWord + tc.secondWord
			for range 32 {
				got, err := runStaticEVMSubset("0x"+tc.opcodes+returnBoth, "0x12345678", nil, true)
				if err != nil || got.EncodedResult != want {
					t.Fatalf("returned %+v (%v), want %s", got, err, want)
				}
			}
		})
	}
	t.Run("grows-past-initial-capacity", func(t *testing.T) {
		const words = 24
		code := "0x" + strings.Repeat("6001", words) + strings.Repeat("01", words-1) + "5f5260205ff3"
		const calldata = "0x12345678ab"
		got, err := runStaticEVMSubset(code, calldata, nil, true)
		if want := fmt.Sprintf("0x%064x", words); err != nil || got.EncodedResult != want {
			t.Fatalf("large stack returned %q (%v), want %s", got.EncodedResult, err, want)
		}
	})
}

func TestIDEStaticCallMetadataWords(t *testing.T) {
	// Return the input size and call value as two separate ABI words.
	const code = "0x34365f5260205260405ff3"
	for _, size := range []int{4, 255, 256, 2048} {
		t.Run(strconv.Itoa(size), func(t *testing.T) {
			t.Parallel()
			calldata := "0x" + strings.Repeat("ab", size)
			want := fmt.Sprintf("0x%064x%064x", size, 0)
			for _, ide := range []bool{false, true} {
				got, err := runStaticEVMSubset(code, calldata, nil, ide)
				if err != nil || got.EncodedResult != want {
					t.Fatalf("IDE mode %v returned %+v (%v), want %s", ide, got, err, want)
				}
			}
		})
	}
}

func TestIDEStaticMemoryCopy(t *testing.T) {
	const calldata = "0x12345678"
	const caller = "0x0000000000000000000000000000000000000001"
	const initialize = "0x640102030405601b52"
	const read = "60056036f3"
	for _, tc := range []struct{ name, code, want string }{
		{"forward-overlap", initialize + "6004603660375e" + read, "0x0101020304"},
		{"backward-overlap", initialize + "6004603760365e" + read, "0x0203040505"},
		{"zero-filled-source", initialize + "6004603a60365e" + read, "0x0500000005"},
		{"zero-length", initialize + "5f62100000621000005e" + read, "0x0102030405"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, err := runStaticEVMSubset(tc.code, calldata, nil, true)
			if err != nil || got.EncodedResult != tc.want {
				t.Fatalf("MCOPY returned %+v (%v), want %s", got, err, tc.want)
			}
		})
	}
	if _, err := runStaticEVMSubset("0x5f5f5e", calldata, nil, true); err == nil || err.Error() != "stack underflow" {
		t.Errorf("IDE short stack returned %v", err)
	}
	for _, code := range []string{"0x60025f620fffff5e", "0x6002620fffff5f5e"} {
		if _, err := runStaticEVMSubset(code, calldata, nil, true); err == nil ||
			err.Error() != "MCOPY range exceeds local IDE memory limit" {
			t.Errorf("IDE out-of-range copy returned %v", err)
		}
	}
	const code = "0x60015f5f5e"
	const unsupported = "unsupported opcode 0x5e in local EVM subset"
	if _, _, err := CallBoundedContract(code, calldata, nil); err == nil || err.Error() != unsupported {
		t.Errorf("ordinary static call returned %v", err)
	}
	if _, _, err := CallBoundedContractAs(code, calldata, caller, nil); err == nil || err.Error() != unsupported {
		t.Errorf("static call with caller returned %v", err)
	}
	if _, err := runStatefulEVMSubset(code, calldata, caller, nil); err == nil || err.Error() != unsupported {
		t.Errorf("stateful call returned %v", err)
	}
}

func TestIDEStaticCalldataCopy(t *testing.T) {
	const calldata = "0x12345678"
	const caller = "0x0000000000000000000000000000000000000001"
	// Fill memory with ff, then copy one available byte and two zero bytes.
	const code = "0x5f195f526003600360013760055ff3"
	for _, tc := range []struct{ name, code, want string }{
		{"partial-source", code, "0xff780000ff"},
		{"outside-source", "0x5f195f5260036801000000000000000060013760055ff3", "0xff000000ff"},
		{"zero-length", "0x5f5f621000003760015ff3", "0x00"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, err := runStaticEVMSubset(tc.code, calldata, nil, true)
			if err != nil || got.EncodedResult != tc.want {
				t.Fatalf("CALLDATACOPY returned %+v (%v), want %s", got, err, tc.want)
			}
		})
	}
	if _, err := runStaticEVMSubset("0x5f5f37", calldata, nil, true); err == nil || err.Error() != "stack underflow" {
		t.Errorf("IDE short stack returned %v", err)
	}
	if _, err := runStaticEVMSubset("0x60025f620fffff37", calldata, nil, true); err == nil ||
		err.Error() != "CALLDATACOPY range exceeds local IDE memory limit" {
		t.Errorf("IDE copy crossing the memory limit returned %v", err)
	}
	const isolatedCopy = "0x60015f5f37"
	const unsupported = "unsupported opcode 0x37 in local EVM subset"
	if _, _, err := CallBoundedContract(isolatedCopy, calldata, nil); err == nil || err.Error() != unsupported {
		t.Errorf("ordinary static call returned %v", err)
	}
	if _, _, err := CallBoundedContractAs(isolatedCopy, calldata, caller, nil); err == nil || err.Error() != unsupported {
		t.Errorf("static call with caller returned %v", err)
	}
	if _, err := runStatefulEVMSubset(isolatedCopy, calldata, caller, nil); err == nil || err.Error() != unsupported {
		t.Errorf("stateful call returned %v", err)
	}
}

func TestIDECompiledMemoryByte(t *testing.T) {
	devnet, address, methods := ideCompiledABIFixture(t, "ide-memory-byte.json", 1)
	selector := methods["buffer(uint8)"]
	if len(selector) != 8 {
		t.Fatal("missing compiler selector for buffer(uint8)")
	}
	for _, input := range []string{"00", "42", "ff"} {
		t.Run(input, func(t *testing.T) {
			want := "0x" + strings.Repeat("ff", 31) + input
			got, err := devnet.CallContract(address, "0x"+selector+strings.Repeat("00", 31)+input)
			if err != nil || got.ReturnValue != want || got.EncodedResult != want ||
				got.ExecutionStatus != "evm_opcode_interpreter_staticcall_subset" {
				t.Fatalf("compiled call returned %+v (%v), want %s", got, err, want)
			}
		})
	}
	t.Run("noncanonical-calldata", func(t *testing.T) {
		_, err := devnet.CallContract(address, "0x"+selector+strings.Repeat("00", 30)+"0100")
		if err == nil || !strings.Contains(err.Error(), "execution reverted") {
			t.Fatalf("expected compiler ABI validation to revert, got %v", err)
		}
	})
}

func TestIDEStaticMemoryByte(t *testing.T) {
	const calldata = "0x12345678"
	const caller = "0x0000000000000000000000000000000000000001"
	const code = "0x7f01000000000000000000000000000000000000000000000000000000000000ab60215360036020f3"
	got, err := runStaticEVMSubset(code, calldata, nil, true)
	if err != nil || got.EncodedResult != "0x00ab00" || got.StepCount != 6 {
		t.Fatalf("MSTORE8 returned %+v (%v), want 0x00ab00 in six steps", got, err)
	}
	if _, err := runStaticEVMSubset("0x5f53", calldata, nil, true); err == nil || err.Error() != "stack underflow" {
		t.Errorf("IDE short stack returned %v", err)
	}
	if _, err := runStaticEVMSubset("0x5f6210000053", calldata, nil, true); err == nil || err.Error() != "MSTORE8 offset exceeds local IDE memory limit" {
		t.Errorf("IDE byte store at the memory limit returned %v", err)
	}
	const unsupported = "unsupported opcode 0x53 in local EVM subset"
	if _, _, err := CallBoundedContract(code, calldata, nil); err == nil || err.Error() != unsupported {
		t.Errorf("ordinary static call returned %v", err)
	}
	if _, _, err := CallBoundedContractAs(code, calldata, caller, nil); err == nil || err.Error() != unsupported {
		t.Errorf("static call with caller returned %v", err)
	}
	if _, err := runStatefulEVMSubset(code, calldata, caller, nil); err == nil || err.Error() != unsupported {
		t.Errorf("stateful call returned %v", err)
	}
}

func TestIDECompiledByteIndex(t *testing.T) {
	devnet, address, methods := ideCompiledABIFixture(t, "ide-byte-index.json", 1)
	selector := methods["at(bytes32,uint256)"]
	if len(selector) != 8 {
		t.Fatal("missing compiler selector for at(bytes32,uint256)")
	}
	input := "ab00ff" + strings.Repeat("11", 28) + "80"
	word := func(digits string) string { return strings.Repeat("0", 64-len(digits)) + digits }
	for _, tc := range []struct{ name, index, want string }{
		{"first", word("0"), "ab"},
		{"zero-byte", word("1"), "00"},
		{"third", word("2"), "ff"},
		{"last", word("1f"), "80"},
		{"out-of-range", word("20"), ""},
		{"wide-index", strings.Repeat("f", 64), ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, err := devnet.CallContract(address, "0x"+selector+input+tc.index)
			if tc.want == "" {
				const wantPanic = "Panic(0x32): index out of bounds"
				if !errors.Is(err, errEVMExecutionReverted) || !strings.HasSuffix(err.Error(), wantPanic) ||
					got.EncodedResult != "" || got.ExecutionStatus != "" {
					t.Fatalf("compiled byte access returned %+v (%v), want %s", got, err, wantPanic)
				}
				return
			}
			if err != nil || got.ReturnValue != "0x"+tc.want || got.EncodedResult != "0x"+tc.want+strings.Repeat("0", 62) ||
				got.ExecutionStatus != "evm_opcode_interpreter_staticcall_subset" {
				t.Fatalf("compiled byte access returned %+v (%v), want byte %s", got, err, tc.want)
			}
		})
	}
}

func TestIDEStaticByte(t *testing.T) {
	const calldata = "0x12345678"
	const caller = "0x0000000000000000000000000000000000000001"
	const returnWord = "60005260206000f3"
	for _, index := range []string{"6020", "68010000000000000000"} {
		code := "0x60ff" + index + "1a" + returnWord
		got, err := runStaticEVMSubset(code, calldata, nil, true)
		if err != nil || got.EncodedResult != abiZeroWord || got.StepCount != 8 {
			t.Errorf("BYTE with index instruction %s returned %+v (%v), want zero in eight steps", index, got, err)
		}
	}
	if _, err := runStaticEVMSubset("0x5f1a", calldata, nil, true); err == nil || err.Error() != "stack underflow" {
		t.Errorf("IDE short stack returned %v", err)
	}
	const code = "0x60ff601f1a" + returnWord
	const unsupported = "unsupported opcode 0x1a in local EVM subset"
	if _, _, err := CallBoundedContract(code, calldata, nil); err == nil || err.Error() != unsupported {
		t.Errorf("ordinary static call returned %v", err)
	}
	if _, _, err := CallBoundedContractAs(code, calldata, caller, nil); err == nil || err.Error() != unsupported {
		t.Errorf("static call with caller returned %v", err)
	}
	if _, err := runStatefulEVMSubset(code, calldata, caller, nil); err == nil || err.Error() != unsupported {
		t.Errorf("stateful call returned %v", err)
	}
}

func TestIDECompiledPower(t *testing.T) {
	devnet, address, methods := ideCompiledABIFixture(t, "ide-power.json", 1)
	selector := methods["power(uint256,uint256)"]
	if len(selector) != 8 {
		t.Fatal("missing compiler selector for power(uint256,uint256)")
	}
	word := func(digits string) string { return strings.Repeat("0", 64-len(digits)) + digits }
	highestBit := "8" + strings.Repeat("0", 63)
	maximum := strings.Repeat("f", 64)
	for _, tc := range []struct{ name, base, exponent, want string }{
		{"small", word("3"), word("4"), word("51")},
		{"zero-to-zero", word("0"), word("0"), word("1")},
		{"zero-base", word("0"), word("1"), word("0")},
		{"highest-bit", word("2"), word("ff"), highestBit},
		{"wrap-to-zero", word("2"), word("100"), word("0")},
		{"large-odd-exponent", maximum, maximum, maximum},
		{"large-even-exponent", maximum, maximum[:63] + "e", word("1")},
	} {
		t.Run(tc.name, func(t *testing.T) {
			value, ok := new(big.Int).SetString(tc.want, 16)
			if !ok {
				t.Fatal("invalid expected word")
			}
			got, err := devnet.CallContract(address, "0x"+selector+tc.base+tc.exponent)
			if err != nil || got.ReturnValue != value.String() || got.EncodedResult != "0x"+tc.want ||
				got.ExecutionStatus != "evm_opcode_interpreter_staticcall_subset" {
				t.Fatalf("compiled call returned %+v (%v), want ABI word %s", got, err, tc.want)
			}
		})
	}
	t.Run("opcode-boundary", func(t *testing.T) {
		const calldata = "0x12345678"
		const code = "0x600460030a60005260206000f3"
		const unsupported = "unsupported opcode 0x0a in local EVM subset"
		if _, err := runStaticEVMSubset("0x5f0a", calldata, nil, true); err == nil || err.Error() != "stack underflow" {
			t.Errorf("IDE short stack returned %v", err)
		}
		if _, _, err := CallBoundedContract(code, calldata, nil); err == nil || err.Error() != unsupported {
			t.Errorf("ordinary static call returned %v", err)
		}
		if _, _, err := CallBoundedContractAs(code, calldata, address, nil); err == nil || err.Error() != unsupported {
			t.Errorf("static call with caller returned %v", err)
		}
		if _, err := runStatefulEVMSubset(code, calldata, address, nil); err == nil || err.Error() != unsupported {
			t.Errorf("stateful call returned %v", err)
		}
	})
}

func TestIDECompiledModularArithmetic(t *testing.T) {
	devnet, address, methods := ideCompiledABIFixture(t, "ide-modular.json", 2)
	word := func(n int64) string { return hexWord(big.NewInt(n))[2:] }
	maximum := strings.Repeat("f", 64)
	for _, tc := range []struct {
		name, method, left, right, modulus string
		want                               int64
	}{
		{"add", "add", word(8), word(3), word(7), 4},
		{"multiply", "multiply", word(8), word(3), word(7), 3},
		{"add-overflow", "add", maximum, word(2), word(7), 3},
		{"multiply-overflow", "multiply", maximum, maximum, word(7), 1},
		{"multiply-modulus-one", "multiply", maximum, maximum, word(1), 0},
		{"add-zero-modulus", "add", word(8), word(3), word(0), -1},
		{"multiply-zero-modulus", "multiply", word(8), word(3), word(0), -1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			selector := methods[tc.method+"(uint256,uint256,uint256)"]
			if len(selector) != 8 {
				t.Fatalf("missing compiler selector for %s", tc.method)
			}
			got, err := devnet.CallContract(address, "0x"+selector+tc.left+tc.right+tc.modulus)
			if tc.want < 0 {
				if err == nil || !strings.Contains(err.Error(), "execution reverted") {
					t.Fatalf("compiled call returned %+v (%v), want revert", got, err)
				}
				return
			}
			if err != nil || got.ReturnValue != strconv.FormatInt(tc.want, 10) ||
				got.EncodedResult != "0x"+word(tc.want) || got.ExecutionStatus != "evm_opcode_interpreter_staticcall_subset" {
				t.Fatalf("compiled call returned %+v (%v), want %d", got, err, tc.want)
			}
		})
	}
}

func TestIDEStaticModularArithmetic(t *testing.T) {
	const calldata = "0x12345678"
	const caller = "0x0000000000000000000000000000000000000001"
	for _, opcode := range []string{"08", "09"} {
		t.Run(opcode, func(t *testing.T) {
			const returnWord = "60005260206000f3"
			code := "0x5f60036008" + opcode + returnWord
			got, err := runStaticEVMSubset(code, calldata, nil, true)
			if err != nil || got.EncodedResult != abiZeroWord || got.StepCount != 9 {
				t.Fatalf("zero modulus returned %+v (%v), want zero in nine steps", got, err)
			}
			if _, err := runStaticEVMSubset("0x5f5f"+opcode, calldata, nil, true); err == nil || err.Error() != "stack underflow" {
				t.Errorf("IDE short stack returned %v", err)
			}
			unsupported := "unsupported opcode 0x" + opcode + " in local EVM subset"
			if _, _, err := CallBoundedContract(code, calldata, nil); err == nil || err.Error() != unsupported {
				t.Errorf("ordinary static call returned %v", err)
			}
			if _, _, err := CallBoundedContractAs(code, calldata, caller, nil); err == nil || err.Error() != unsupported {
				t.Errorf("static call with caller returned %v", err)
			}
			if _, err := runStatefulEVMSubset(code, calldata, caller, nil); err == nil || err.Error() != unsupported {
				t.Errorf("stateful call returned %v", err)
			}
		})
	}
}

func TestIDECompiledSignedDivision(t *testing.T) {
	devnet, address, methods := ideCompiledABIFixture(t, "ide-signed-division.json", 1)
	selector := methods["divide(int256,int256)"]
	if len(selector) != 8 {
		t.Fatal("missing compiler selector for divide(int256,int256)")
	}
	word := func(n int64) string { return hexWord(big.NewInt(n))[2:] }
	minimum := "8" + strings.Repeat("0", 63)
	for _, tc := range []struct{ name, left, right, encoded, display string }{
		{"positive", word(10), word(3), word(3), "3"},
		{"negative-dividend", word(-10), word(3), word(-3), "-3"},
		{"negative-divisor", word(10), word(-3), word(-3), "-3"},
		{"both-negative", word(-10), word(-3), word(3), "3"},
		{"minimum-by-one", minimum, word(1), minimum, "-57896044618658097711785492504343953926634992332820282019728792003956564819968"},
		{"minimum-by-minus-one", minimum, word(-1), "", "Panic(0x11): arithmetic overflow or underflow"},
		{"zero-divisor", word(1), word(0), "", "Panic(0x12): division or modulo by zero"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, err := devnet.CallContract(address, "0x"+selector+tc.left+tc.right)
			if tc.encoded == "" {
				if !errors.Is(err, errEVMExecutionReverted) || !strings.HasSuffix(err.Error(), tc.display) ||
					got.EncodedResult != "" || got.ExecutionStatus != "" {
					t.Fatalf("compiled call returned %+v (%v), want %s", got, err, tc.display)
				}
				return
			}
			if err != nil || got.ReturnValue != tc.display || got.EncodedResult != "0x"+tc.encoded ||
				got.ExecutionStatus != "evm_opcode_interpreter_staticcall_subset" {
				t.Fatalf("compiled call returned %+v (%v), want %s in ABI word %s", got, err, tc.display, tc.encoded)
			}
		})
	}
}

func TestIDEStaticSignedDivide(t *testing.T) {
	const calldata = "0x12345678"
	const caller = "0x0000000000000000000000000000000000000001"
	const returnWord = "60005260206000f3"
	minimum := "8" + strings.Repeat("0", 63)
	for _, tc := range []struct{ name, operands, want string }{
		{"zero-divisor", "5f600a", abiZeroWord},
		{"minimum-by-minus-one", "7f" + strings.Repeat("f", 64) + "7f" + minimum, "0x" + minimum},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, err := runStaticEVMSubset("0x"+tc.operands+"05"+returnWord, calldata, nil, true)
			if err != nil || got.EncodedResult != tc.want || got.StepCount != 8 {
				t.Fatalf("SDIV returned %+v (%v), want %s in eight steps", got, err, tc.want)
			}
		})
	}
	if _, err := runStaticEVMSubset("0x5f05", calldata, nil, true); err == nil || err.Error() != "stack underflow" {
		t.Errorf("IDE short stack returned %v", err)
	}
	const code = "0x6003600a05" + returnWord
	const unsupported = "unsupported opcode 0x05 in local EVM subset"
	if _, _, err := CallBoundedContract(code, calldata, nil); err == nil || err.Error() != unsupported {
		t.Errorf("ordinary static call returned %v", err)
	}
	if _, _, err := CallBoundedContractAs(code, calldata, caller, nil); err == nil || err.Error() != unsupported {
		t.Errorf("static call with caller returned %v", err)
	}
	if _, err := runStatefulEVMSubset(code, calldata, caller, nil); err == nil || err.Error() != unsupported {
		t.Errorf("stateful call returned %v", err)
	}
}

func TestIDECompiledMultiplicationLoop(t *testing.T) {
	devnet, address, methods := ideCompiledABIFixture(t, "ide-multiplication-loop.json", 1)
	selector := methods["sumScaled(uint256,uint256)"]
	if len(selector) != 8 {
		t.Fatal("missing compiler selector")
	}
	for _, tc := range []struct {
		name               string
		value, count, want uint64
	}{
		{"small-words", 2, 64, 4032},
		{"wide-words", 1 << 34, 64, (1 << 34) * 2016},
		{"no-loop", 2, 0, 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			input := fmt.Sprintf("0x%s%064x%064x", selector, tc.value, tc.count)
			got, err := devnet.CallContract(address, input)
			if err != nil || got.ReturnValue != strconv.FormatUint(tc.want, 10) ||
				got.EncodedResult != fmt.Sprintf("0x%064x", tc.want) ||
				got.ExecutionStatus != "evm_opcode_interpreter_staticcall_subset" {
				t.Fatalf("compiled multiplication returned %+v (%v), want %d", got, err, tc.want)
			}
		})
	}
}

func TestIDEStaticMultiplicationWords(t *testing.T) {
	word := func(value string) string { return strings.Repeat("0", 64-len(value)) + value }
	for _, tc := range []struct{ name, a, b, want string }{
		{"zero", "ffffffffffffffff", "0", "0"},
		{"small-word-limit", "55", "3", "ff"},
		{"first-wide-word", "80", "2", "100"},
		{"uint64-limit", "ffffffffffffffff", "1", "ffffffffffffffff"},
		{"over-uint64", "8000000000000000", "2", "10000000000000000"},
		{"wrap-uint256", "8" + strings.Repeat("0", 63), "2", "0"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			code := "0x7f" + word(tc.a) + "7f" + word(tc.b) + "025f5260205ff3"
			got, err := runStaticEVMSubset(code, "0x12345678", nil, true)
			if want := "0x" + word(tc.want); err != nil || got.EncodedResult != want || got.StepCount != 8 {
				t.Fatalf("MUL returned %q after %d steps (%v), want %s", got.EncodedResult, got.StepCount, err, want)
			}
		})
	}
}

func TestIDECompiledSignedDivModLoop(t *testing.T) {
	devnet, address, methods := ideCompiledABIFixture(t, "ide-signed-divmod-loop.json", 1)
	selector := methods["sumParts(int256,int256,uint256)"]
	if len(selector) != 8 {
		t.Fatal("missing compiler selector")
	}
	check := func(value, divisor *big.Int, count uint64, want *big.Int) {
		t.Helper()
		input := fmt.Sprintf("0x%s%064x%064x%064x", selector, u256(value), u256(divisor), count)
		got, err := devnet.CallContract(address, input)
		if err != nil || got.ReturnValue != want.String() ||
			got.EncodedResult != fmt.Sprintf("0x%064x", u256(want)) ||
			got.ExecutionStatus != "evm_opcode_interpreter_staticcall_subset" {
			t.Fatalf("signed division and remainder loop returned %+v (%v), want %s", got, err, want)
		}
	}
	for _, tc := range []struct {
		name           string
		value, divisor int64
		count          uint64
		want           int64
	}{
		{"small-words", 128, 7, 48, 1164},
		{"wide-words", 1 << 42, 1 << 40, 48, 1320},
		{"negative-dividend", -256, 7, 48, -1716},
		{"negative-divisor", 13, -3, 1, -3},
		{"both-negative", -13, -3, 1, 3},
		{"zero-divisor", 128, 0, 1, 0},
		{"negative-with-zero-divisor", -128, 0, 1, 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			check(big.NewInt(tc.value), big.NewInt(tc.divisor), tc.count, big.NewInt(tc.want))
		})
	}
	t.Run("above-signed-64", func(t *testing.T) {
		check(new(big.Int).SetUint64(^uint64(0)), big.NewInt(2), 1, new(big.Int).SetUint64(1<<63))
	})
	t.Run("minimum-int64-divided-by-minus-one", func(t *testing.T) {
		check(big.NewInt(-1<<63), big.NewInt(-1), 1, new(big.Int).SetUint64(1<<63))
	})
	t.Run("below-int64", func(t *testing.T) {
		value := new(big.Int).Sub(big.NewInt(-1<<63), big.NewInt(1))
		check(value, big.NewInt(2), 1, big.NewInt((-1<<62)-1))
	})
	t.Run("large-positive-with-negative-divisor", func(t *testing.T) {
		check(new(big.Int).SetUint64(^uint64(0)), big.NewInt(-2), 1, big.NewInt((-1<<63)+2))
	})
}

func TestIDECompiledDivModLoop(t *testing.T) {
	devnet, address, methods := ideCompiledABIFixture(t, "ide-divmod-loop.json", 1)
	selector := methods["sumParts(uint256,uint256,uint256)"]
	if len(selector) != 8 {
		t.Fatal("missing compiler selector")
	}
	check := func(value *big.Int, divisor, count uint64, want *big.Int) {
		t.Helper()
		input := fmt.Sprintf("0x%s%064x%064x%064x", selector, value, divisor, count)
		got, err := devnet.CallContract(address, input)
		if err != nil || got.ReturnValue != want.String() ||
			got.EncodedResult != fmt.Sprintf("0x%064x", want) ||
			got.ExecutionStatus != "evm_opcode_interpreter_staticcall_subset" {
			t.Fatalf("division and remainder loop returned %+v (%v), want %s", got, err, want)
		}
	}
	for _, tc := range []struct {
		name                        string
		value, divisor, count, want uint64
	}{
		{"small-words", 128, 7, 48, 1164},
		{"wide-words", 1 << 42, 1 << 40, 48, 1320},
		{"maximum-uint64", ^uint64(0), 2, 1, 1 << 63},
		{"zero-divisor", 128, 0, 1, 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			check(new(big.Int).SetUint64(tc.value), tc.divisor, tc.count, new(big.Int).SetUint64(tc.want))
		})
	}
	t.Run("above-uint64", func(t *testing.T) {
		check(new(big.Int).Lsh(big.NewInt(1), 80), 2, 1, new(big.Int).Lsh(big.NewInt(1), 79))
	})
}

func TestIDECompiledSubtractionLoop(t *testing.T) {
	devnet, address, methods := ideCompiledABIFixture(t, "ide-subtraction-loop.json", 1)
	selector := methods["remainder(uint256,uint256)"]
	if len(selector) != 8 {
		t.Fatal("missing compiler selector")
	}
	for _, tc := range []struct {
		name                string
		start, stride, want uint64
	}{
		{"small-words", 253, 3, 1},
		{"wide-words", 1<<45 + 9, 1 << 40, 9},
		{"no-loop", 3, 3, 3},
	} {
		t.Run(tc.name, func(t *testing.T) {
			input := fmt.Sprintf("0x%s%064x%064x", selector, tc.start, tc.stride)
			got, err := devnet.CallContract(address, input)
			if err != nil || got.ReturnValue != strconv.FormatUint(tc.want, 10) ||
				got.EncodedResult != fmt.Sprintf("0x%064x", tc.want) ||
				got.ExecutionStatus != "evm_opcode_interpreter_staticcall_subset" {
				t.Fatalf("compiled subtraction returned %+v (%v), want %d", got, err, tc.want)
			}
		})
	}
}

func TestIDECompiledRemainder(t *testing.T) {
	devnet, address, methods := ideCompiledABIFixture(t, "ide-remainder.json", 2)
	word := func(n int64) string { return hexWord(big.NewInt(n))[2:] }
	unsigned := "unsignedRemainder(uint256,uint256)"
	signed := "signedRemainder(int256,int256)"
	for _, tc := range []struct {
		name, signature, left, right string
		want                         int64
		revert                       bool
	}{
		{"unsigned", unsigned, word(10), word(3), 1, false},
		{"unsigned-maximum", unsigned, strings.Repeat("f", 64), word(2), 1, false},
		{"unsigned-zero-divisor", unsigned, word(10), word(0), 0, true},
		{"negative-dividend", signed, word(-10), word(3), -1, false},
		{"negative-divisor", signed, word(10), word(-3), 1, false},
		{"both-negative", signed, word(-10), word(-3), -1, false},
		{"signed-minimum", signed, "8" + strings.Repeat("0", 63), word(-1), 0, false},
		{"signed-zero-divisor", signed, word(-10), word(0), 0, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			selector := methods[tc.signature]
			if len(selector) != 8 {
				t.Fatalf("missing compiler selector for %s", tc.signature)
			}
			got, err := devnet.CallContract(address, "0x"+selector+tc.left+tc.right)
			if tc.revert {
				if err == nil || !strings.Contains(err.Error(), "execution reverted") {
					t.Fatalf("compiled call returned %+v (%v), want revert", got, err)
				}
				return
			}
			if err != nil || got.ReturnValue != strconv.FormatInt(tc.want, 10) ||
				got.EncodedResult != "0x"+word(tc.want) || got.ExecutionStatus != "evm_opcode_interpreter_staticcall_subset" {
				t.Fatalf("compiled call returned %+v (%v), want remainder %d", got, err, tc.want)
			}
		})
	}
}

func TestIDEStaticRemainder(t *testing.T) {
	const calldata = "0x12345678"
	const caller = "0x0000000000000000000000000000000000000001"
	for _, opcode := range []string{"06", "07"} {
		t.Run(opcode, func(t *testing.T) {
			const returnWord = "60005260206000f3"
			code := "0x5f600a" + opcode + returnWord
			got, err := runStaticEVMSubset(code, calldata, nil, true)
			if err != nil || got.EncodedResult != abiZeroWord || got.StepCount != 8 {
				t.Fatalf("zero divisor returned %+v (%v), want zero in eight steps", got, err)
			}
			if _, err := runStaticEVMSubset("0x5f"+opcode, calldata, nil, true); err == nil || err.Error() != "stack underflow" {
				t.Errorf("IDE short stack returned %v", err)
			}
			unsupported := "unsupported opcode 0x" + opcode + " in local EVM subset"
			if _, _, err := CallBoundedContract(code, calldata, nil); err == nil || err.Error() != unsupported {
				t.Errorf("ordinary static call returned %v", err)
			}
			if _, _, err := CallBoundedContractAs(code, calldata, caller, nil); err == nil || err.Error() != unsupported {
				t.Errorf("static call with caller returned %v", err)
			}
			if _, err := runStatefulEVMSubset(code, calldata, caller, nil); err == nil || err.Error() != unsupported {
				t.Errorf("stateful call returned %v", err)
			}
		})
	}
}

func TestIDECompiledMultipleReturns(t *testing.T) {
	const artifactPath = "ide-multiple-returns.json"
	fixture, err := os.ReadFile("testdata/" + artifactPath)
	if err != nil {
		t.Fatal(err)
	}
	var compiled struct {
		ABI               json.RawMessage
		MethodIdentifiers map[string]string
	}
	if err := json.Unmarshal(fixture, &compiled); err != nil {
		t.Fatal(err)
	}
	var metadata selectorArtifactMetadata
	for signature, selector := range compiled.MethodIdentifiers {
		metadata.Functions = append(metadata.Functions, selectorFunctionMetadata{
			Signature: signature, Selector: "0x" + selector, BytecodeSelectorMatched: true,
		})
	}
	functions := hardhatABIFunctions(compiled.ABI, metadata)
	if len(functions) != 4 {
		t.Fatalf("expected four compiler ABI functions, got %d", len(functions))
	}
	t.Chdir(t.TempDir())
	if err := os.WriteFile(contractCompilerConfigPath, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(artifactPath, fixture, 0o600); err != nil {
		t.Fatal(err)
	}
	const address = "0x0000000000000000000000000000000000000001"
	devnet := NewDevnet(DefaultNetworkConfig("devnet"))
	devnet.contracts[address] = ContractArtifact{
		Address: address, ArtifactKind: contractPinnedArtifactKind,
		CompilerArtifact: &ContractCompilerArtifact{ArtifactPath: artifactPath}, Functions: functions,
	}
	zero := strings.Repeat("0", 64)
	one := zero[:63] + "1"
	fortyTwo := zero[:62] + "2a"
	minusSeven := strings.Repeat("f", 63) + "9"
	for _, tc := range []struct{ name, words, display string }{
		{"readyAndCount", one + fortyTwo, "0x" + one + fortyTwo},
		{"countAndReady", fortyTwo + one, "0x" + fortyTwo + one},
		{"deltaAndReady", minusSeven + zero, "0x" + minusSeven + zero},
		{"count", fortyTwo, "42"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, err := devnet.CallContract(address, tc.name)
			if err != nil || got.ReturnValue != tc.display || got.EncodedResult != "0x"+tc.words ||
				got.ExecutionStatus != "evm_opcode_interpreter_staticcall_subset" {
				t.Fatalf("compiled call returned %+v (%v), want display %q and ABI words %s", got, err, tc.display, tc.words)
			}
		})
	}
}

func TestIDECompiledCheckedProduct(t *testing.T) {
	devnet, address, selector := ideProductFixture(t, "ide-checked-product.json")
	word := func(digits string) string { return strings.Repeat("0", 64-len(digits)) + digits }
	maximum := strings.Repeat("f", 64)
	top := "8" + strings.Repeat("0", 63)
	for _, tc := range []struct{ name, left, right, want string }{
		{"small", word("6"), word("7"), word("2a")},
		{"zero-left", word("0"), maximum, word("0")},
		{"zero-right", maximum, word("0"), word("0")},
		{"maximum", maximum, word("1"), maximum},
		{"overflow", top, word("2"), ""},
		{"overflow-both-maximum", maximum, maximum, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, err := devnet.CallContract(address, selector+tc.left+tc.right)
			if tc.want == "" {
				if err == nil || !strings.Contains(err.Error(), "execution reverted") {
					t.Fatalf("compiled overflow returned %+v (%v), want revert", got, err)
				}
				return
			}
			decimal, ok := new(big.Int).SetString(tc.want, 16)
			if !ok {
				t.Fatal("invalid expected word")
			}
			if err != nil || got.ReturnValue != decimal.String() || got.EncodedResult != "0x"+tc.want ||
				got.ExecutionStatus != "evm_opcode_interpreter_staticcall_subset" {
				t.Fatalf("compiled call returned %+v (%v), want ABI word %s", got, err, tc.want)
			}
		})
	}
}

func TestIDEStaticDivide(t *testing.T) {
	const calldata = "0x12345678"
	const caller = "0x0000000000000000000000000000000000000001"
	const returnWord = "60005260206000f3"
	const divide = "0x6003600a04" + returnWord
	for _, tc := range []struct{ name, code, lastDigit string }{
		{"unsigned-quotient", divide, "3"},
		{"zero-divisor", "0x5f600a04" + returnWord, "0"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, err := runStaticEVMSubset(tc.code, calldata, nil, true)
			want := "0x" + strings.Repeat("0", 63) + tc.lastDigit
			if err != nil || got.EncodedResult != want || got.StepCount != 8 {
				t.Fatalf("DIV returned %+v (%v), want %s in eight steps", got, err, want)
			}
		})
	}
	if _, err := runStaticEVMSubset("0x5f04", calldata, nil, true); err == nil || err.Error() != "stack underflow" {
		t.Errorf("IDE short stack returned %v", err)
	}
	const unsupported = "unsupported opcode 0x04 in local EVM subset"
	if _, _, err := CallBoundedContract(divide, calldata, nil); err == nil || err.Error() != unsupported {
		t.Errorf("ordinary static call returned %v", err)
	}
	if _, _, err := CallBoundedContractAs(divide, calldata, caller, nil); err == nil || err.Error() != unsupported {
		t.Errorf("static call with caller returned %v", err)
	}
	if _, err := runStatefulEVMSubset(divide, calldata, caller, nil); err == nil || err.Error() != unsupported {
		t.Errorf("stateful call returned %v", err)
	}
}

func ideProductFixture(t *testing.T, artifactPath string) (*Devnet, string, string) {
	t.Helper()
	const signature = "product(uint256,uint256)"
	fixture, err := os.ReadFile("testdata/" + artifactPath)
	if err != nil {
		t.Fatal(err)
	}
	var compiled struct{ MethodIdentifiers map[string]string }
	if err := json.Unmarshal(fixture, &compiled); err != nil {
		t.Fatal(err)
	}
	selector := compiled.MethodIdentifiers[signature]
	if len(selector) != 8 {
		t.Fatalf("missing compiler selector for %s", signature)
	}
	t.Chdir(t.TempDir())
	if err := os.WriteFile(contractCompilerConfigPath, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(artifactPath, fixture, 0o600); err != nil {
		t.Fatal(err)
	}
	const address = "0x0000000000000000000000000000000000000001"
	devnet := NewDevnet(DefaultNetworkConfig("devnet"))
	devnet.contracts[address] = ContractArtifact{
		Address: address, ArtifactKind: contractPinnedArtifactKind,
		CompilerArtifact: &ContractCompilerArtifact{ArtifactPath: artifactPath},
		Functions: []ContractFunctionABI{{
			Name: "product", Signature: signature, Selector: "0x" + selector,
			StateMutability: "pure", BytecodeSelectorMatched: true,
			Inputs: []ContractEventInput{{Type: "uint256"}, {Type: "uint256"}}, Outputs: []string{"uint256"},
		}},
	}
	return devnet, address, "0x" + selector
}

func TestIDECompiledProduct(t *testing.T) {
	devnet, address, selector := ideProductFixture(t, "ide-product.json")
	word := func(digits string) string { return strings.Repeat("0", 64-len(digits)) + digits }
	top := "8" + strings.Repeat("0", 63)
	max := strings.Repeat("f", 64)
	for _, tc := range []struct{ name, left, right, want string }{
		{"small", word("6"), word("7"), word("2a")},
		{"zero", max, word("0"), word("0")},
		{"preserve-high-word", top, word("1"), top},
		{"wrap-to-zero", top, word("2"), word("0")},
		{"wrap-to-one", max, max, word("1")},
	} {
		t.Run(tc.name, func(t *testing.T) {
			decimal, ok := new(big.Int).SetString(tc.want, 16)
			if !ok {
				t.Fatal("invalid expected word")
			}
			got, err := devnet.CallContract(address, selector+tc.left+tc.right)
			if err != nil || got.ReturnValue != decimal.String() || got.EncodedResult != "0x"+tc.want ||
				got.ExecutionStatus != "evm_opcode_interpreter_staticcall_subset" {
				t.Fatalf("compiled call returned %+v (%v), want ABI word %s", got, err, tc.want)
			}
		})
	}
	t.Run("opcode-boundary", func(t *testing.T) {
		const calldata = "0x12345678"
		const code = "0x600260030260005260206000f3"
		const unsupported = "unsupported opcode 0x02 in local EVM subset"
		if _, err := runStaticEVMSubset("0x5f02", calldata, nil, true); err == nil || err.Error() != "stack underflow" {
			t.Errorf("IDE short stack returned %v", err)
		}
		if _, _, err := CallBoundedContract(code, calldata, nil); err == nil || err.Error() != unsupported {
			t.Errorf("ordinary static call returned %v", err)
		}
		if _, _, err := CallBoundedContractAs(code, calldata, address, nil); err == nil || err.Error() != unsupported {
			t.Errorf("static call with caller returned %v", err)
		}
		if _, err := runStatefulEVMSubset(code, calldata, address, nil); err == nil || err.Error() != unsupported {
			t.Errorf("stateful call returned %v", err)
		}
	})
}

func TestIDECompiledMask(t *testing.T) {
	devnet, address, methods := ideCompiledABIFixture(t, "ide-mask-read.json", 1)
	selector := methods["intersect(uint256,uint256)"]
	if len(selector) != 8 {
		t.Fatal("missing compiler selector for intersect(uint256,uint256)")
	}
	wide := "8" + strings.Repeat("0", 61) + "ab"
	high := "8" + strings.Repeat("0", 63)
	for _, tc := range []struct{ name, left, right, want string }{
		{"byte-result", "ab", "ff", "ab"},
		{"wide-left", wide, "ff", "ab"},
		{"wide-right", "ff", wide, "ab"},
		{"last-uint64-bit", "ffffffffffffffff", "8000000000000000", "8000000000000000"},
		{"wide-both", wide, high, high},
		{"zero-result", wide, "100", "0"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			input := fmt.Sprintf("0x%s%064s%064s", selector, tc.left, tc.right)
			want := fmt.Sprintf("0x%064s", tc.want)
			decimal, ok := new(big.Int).SetString(tc.want, 16)
			if !ok {
				t.Fatal("invalid expected word")
			}
			got, err := devnet.CallContract(address, input)
			if err != nil || got.EncodedResult != want || got.ReturnValue != decimal.String() ||
				got.ExecutionStatus != "evm_opcode_interpreter_staticcall_subset" {
				t.Fatalf("compiled mask read returned %+v (%v), want %s", got, err, want)
			}
		})
	}
}

func TestIDECompiledBitmask(t *testing.T) {
	const artifactPath = "ide-bitmask.json"
	fixture, err := os.ReadFile("testdata/" + artifactPath)
	if err != nil {
		t.Fatal(err)
	}
	var compiled struct{ MethodIdentifiers map[string]string }
	if err := json.Unmarshal(fixture, &compiled); err != nil {
		t.Fatal(err)
	}
	t.Chdir(t.TempDir())
	if err := os.WriteFile(contractCompilerConfigPath, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(artifactPath, fixture, 0o600); err != nil {
		t.Fatal(err)
	}
	const address = "0x0000000000000000000000000000000000000001"
	artifact := ContractArtifact{
		Address: address, ArtifactKind: contractPinnedArtifactKind,
		CompilerArtifact: &ContractCompilerArtifact{ArtifactPath: artifactPath},
	}
	for _, name := range []string{"merge", "toggle"} {
		signature := name + "(uint256,uint256)"
		selector := compiled.MethodIdentifiers[signature]
		if len(selector) != 8 {
			t.Fatalf("missing compiler selector for %s", signature)
		}
		artifact.Functions = append(artifact.Functions, ContractFunctionABI{
			Name: name, Signature: signature, Selector: "0x" + selector,
			StateMutability: "pure", BytecodeSelectorMatched: true,
			Inputs: []ContractEventInput{{Type: "uint256"}, {Type: "uint256"}}, Outputs: []string{"uint256"},
		})
	}
	devnet := NewDevnet(DefaultNetworkConfig("devnet"))
	devnet.contracts[address] = artifact
	word := func(suffix string) string { return strings.Repeat("0", 64-len(suffix)) + suffix }
	top := "8" + strings.Repeat("0", 63)
	max := strings.Repeat("f", 64)
	for _, tc := range []struct{ name, method, left, right, want string }{
		{"merge-overlap", "merge", word("aa"), word("cc"), word("ee")},
		{"toggle-overlap", "toggle", word("aa"), word("cc"), word("66")},
		{"merge-top-bit", "merge", top, word("1"), top[:63] + "1"},
		{"toggle-top-bit", "toggle", top, max, "7" + max[1:]},
		{"toggle-self", "toggle", max, max, word("0")},
	} {
		t.Run(tc.name, func(t *testing.T) {
			selector := compiled.MethodIdentifiers[tc.method+"(uint256,uint256)"]
			decimal, ok := new(big.Int).SetString(tc.want, 16)
			if !ok {
				t.Fatal("invalid expected word")
			}
			got, err := devnet.CallContract(address, "0x"+selector+tc.left+tc.right)
			if err != nil || got.ReturnValue != decimal.String() || got.EncodedResult != "0x"+tc.want ||
				got.ExecutionStatus != "evm_opcode_interpreter_staticcall_subset" {
				t.Fatalf("compiled call returned %+v (%v), want ABI word %s", got, err, tc.want)
			}
		})
	}
	t.Run("opcode-boundary", func(t *testing.T) {
		const selector = "0x12345678"
		const caller = "0x0000000000000000000000000000000000000001"
		for _, opcode := range []string{"17", "18"} {
			if _, err := runStaticEVMSubset("0x5f"+opcode, selector, nil, true); err == nil || err.Error() != "stack underflow" {
				t.Errorf("IDE short stack for 0x%s returned %v", opcode, err)
			}
			code := "0x5f5f" + opcode + "60005260206000f3"
			want := "unsupported opcode 0x" + opcode + " in local EVM subset"
			if _, _, err := CallBoundedContract(code, selector, nil); err == nil || err.Error() != want {
				t.Errorf("ordinary static call for 0x%s returned %v", opcode, err)
			}
			if _, _, err := CallBoundedContractAs(code, selector, caller, nil); err == nil || err.Error() != want {
				t.Errorf("static call with caller for 0x%s returned %v", opcode, err)
			}
			if _, err := runStatefulEVMSubset(code, selector, caller, nil); err == nil || err.Error() != want {
				t.Errorf("stateful call for 0x%s returned %v", opcode, err)
			}
		}
	})
}

func TestIDECompiledLogicalShift(t *testing.T) {
	devnet, address, methods := ideCompiledABIFixture(t, "ide-logical-shift.json", 2)
	top := "8" + strings.Repeat("0", 63)
	for _, tc := range []struct{ method, name, value, distance, want string }{
		{"left", "small", "a", "1", "14"},
		{"left", "zero-distance", top, "0", top},
		{"left", "last-uint64-bit", "1", "3f", "8000000000000000"},
		{"left", "first-bit-above-uint64", "1", "40", "10000000000000000"},
		{"left", "wrap-256", top, "1", "0"},
		{"left", "last-bit", "1", "ff", top},
		{"left", "above-width", "1", "100", "0"},
		{"right", "small", "28", "2", "a"},
		{"right", "zero-distance", top, "0", top},
		{"right", "wide-word", top, "1", "4" + top[1:]},
		{"right", "last-bit", top, "ff", "1"},
		{"right", "word-width", "ffffffffffffffff", "40", "0"},
		{"right", "wide-distance", top, "10000000000000000", "0"},
	} {
		t.Run(tc.method+"/"+tc.name, func(t *testing.T) {
			selector := methods[tc.method+"(uint256,uint256)"]
			if len(selector) != 8 {
				t.Fatal("missing compiler selector")
			}
			calldata := fmt.Sprintf("0x%s%064s%064s", selector, tc.value, tc.distance)
			want := fmt.Sprintf("0x%064s", tc.want)
			decimal, ok := new(big.Int).SetString(tc.want, 16)
			if !ok {
				t.Fatal("invalid expected word")
			}
			got, err := devnet.CallContract(address, calldata)
			if err != nil || got.EncodedResult != want || got.ReturnValue != decimal.String() ||
				got.ExecutionStatus != "evm_opcode_interpreter_staticcall_subset" {
				t.Fatalf("compiled shift returned %+v (%v), want %s", got, err, want)
			}
		})
	}
}

func TestIDECompiledSignedShift(t *testing.T) {
	const artifactPath = "ide-signed-shift.json"
	const signature = "sample(int256,uint256)"
	fixture, err := os.ReadFile("testdata/" + artifactPath)
	if err != nil {
		t.Fatal(err)
	}
	var compiled struct{ MethodIdentifiers map[string]string }
	if err := json.Unmarshal(fixture, &compiled); err != nil {
		t.Fatal(err)
	}
	selector := compiled.MethodIdentifiers[signature]
	if len(selector) != 8 {
		t.Fatalf("missing compiler selector for %s", signature)
	}
	t.Chdir(t.TempDir())
	if err := os.WriteFile(contractCompilerConfigPath, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(artifactPath, fixture, 0o600); err != nil {
		t.Fatal(err)
	}
	const address = "0x0000000000000000000000000000000000000001"
	devnet := NewDevnet(DefaultNetworkConfig("devnet"))
	devnet.contracts[address] = ContractArtifact{
		Address: address, ArtifactKind: contractPinnedArtifactKind,
		CompilerArtifact: &ContractCompilerArtifact{ArtifactPath: artifactPath},
		Functions: []ContractFunctionABI{{
			Name: "sample", Signature: signature, Selector: "0x" + selector,
			StateMutability: "pure", BytecodeSelectorMatched: true,
			Inputs: []ContractEventInput{{Type: "int256"}, {Type: "uint256"}}, Outputs: []string{"int256"},
		}},
	}
	word := func(suffix string) string { return strings.Repeat("0", 64-len(suffix)) + suffix }
	minimum := "8" + strings.Repeat("0", 63)
	maximum := "7" + strings.Repeat("f", 63)
	minusOne := strings.Repeat("f", 64)
	for _, tc := range []struct{ name, input, shift, encoded, value string }{
		{"positive", word("b"), word("1"), word("5"), "5"},
		{"negative", strings.Repeat("f", 63) + "9", word("1"), strings.Repeat("f", 63) + "c", "-4"},
		{"int64-minimum", strings.Repeat("f", 48) + "8000000000000000", word("0"), strings.Repeat("f", 48) + "8000000000000000", "-9223372036854775808"},
		{"int64-maximum", word("7fffffffffffffff"), word("0"), word("7fffffffffffffff"), "9223372036854775807"},
		{"below-int64", strings.Repeat("f", 48) + "7fffffffffffffff", word("0"), strings.Repeat("f", 48) + "7fffffffffffffff", "-9223372036854775809"},
		{"above-int64", word("8000000000000000"), word("0"), word("8000000000000000"), "9223372036854775808"},
		{"negative-with-small-low-word", strings.Repeat("f", 48) + "0000000000000001", word("0"), strings.Repeat("f", 48) + "0000000000000001", "-18446744073709551615"},
		{"positive-with-small-low-word", word("10000000000000001"), word("0"), word("10000000000000001"), "18446744073709551617"},
		{"minimum-no-shift", minimum, word("0"), minimum, "-57896044618658097711785492504343953926634992332820282019728792003956564819968"},
		{"minimum-shift-once", minimum, word("1"), "c" + minimum[1:], "-28948022309329048855892746252171976963317496166410141009864396001978282409984"},
		{"maximum-shift-once", maximum, word("1"), "3" + maximum[1:], "28948022309329048855892746252171976963317496166410141009864396001978282409983"},
		{"minimum-254", minimum, word("fe"), strings.Repeat("f", 63) + "e", "-2"},
		{"minimum-255", minimum, word("ff"), minusOne, "-1"},
		{"maximum-255", maximum, word("ff"), word("0"), "0"},
		{"negative-256", minimum, word("100"), minusOne, "-1"},
		{"positive-wide-shift", maximum, word("10000000000000000"), word("0"), "0"},
		{"negative-wide-shift", minimum, word("10000000000000000"), minusOne, "-1"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, err := devnet.CallContract(address, "0x"+selector+tc.input+tc.shift)
			if err != nil || got.ReturnValue != tc.value || got.EncodedResult != "0x"+tc.encoded ||
				got.ExecutionStatus != "evm_opcode_interpreter_staticcall_subset" {
				t.Fatalf("compiled call returned %+v (%v), want %s in ABI word %s", got, err, tc.value, tc.encoded)
			}
		})
	}
	t.Run("opcode-boundary", func(t *testing.T) {
		const selector = "0x12345678"
		const code = "0x5f5f1d60005260206000f3"
		const unsupported = "unsupported opcode 0x1d in local EVM subset"
		if _, err := runStaticEVMSubset("0x5f1d", selector, nil, true); err == nil || err.Error() != "stack underflow" {
			t.Errorf("IDE short stack returned %v", err)
		}
		if _, _, err := CallBoundedContract(code, selector, nil); err == nil || err.Error() != unsupported {
			t.Errorf("ordinary static call returned %v", err)
		}
		if _, _, err := CallBoundedContractAs(code, selector, address, nil); err == nil || err.Error() != unsupported {
			t.Errorf("static call with caller returned %v", err)
		}
		if _, err := runStatefulEVMSubset(code, selector, address, nil); err == nil || err.Error() != unsupported {
			t.Errorf("stateful call returned %v", err)
		}
	})
}

func TestIDECompiledSignedGetter(t *testing.T) {
	const artifactPath = "ide-signed-getter.json"
	const signature = "sample(int8)"
	fixture, err := os.ReadFile("testdata/" + artifactPath)
	if err != nil {
		t.Fatal(err)
	}
	var compiled struct {
		MethodIdentifiers map[string]string
	}
	if err := json.Unmarshal(fixture, &compiled); err != nil {
		t.Fatal(err)
	}
	selector := compiled.MethodIdentifiers[signature]
	if len(selector) != 8 {
		t.Fatal("missing compiler selector for " + signature)
	}
	t.Chdir(t.TempDir())
	if err := os.WriteFile(contractCompilerConfigPath, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(artifactPath, fixture, 0o600); err != nil {
		t.Fatal(err)
	}
	const address = "0x0000000000000000000000000000000000000001"
	devnet := NewDevnet(DefaultNetworkConfig("devnet"))
	devnet.contracts[address] = ContractArtifact{
		Address: address, ArtifactKind: contractPinnedArtifactKind,
		CompilerArtifact: &ContractCompilerArtifact{ArtifactPath: artifactPath},
		Functions: []ContractFunctionABI{{
			Name: "sample", Signature: signature, Selector: "0x" + selector,
			StateMutability: "pure", BytecodeSelectorMatched: true,
			Inputs: []ContractEventInput{{Name: "value", Type: "int8"}}, Outputs: []string{"int8"},
		}},
	}
	for _, tc := range []struct{ decimal, word string }{
		{"-128", strings.Repeat("ff", 31) + "80"},
		{"-1", strings.Repeat("ff", 32)},
		{"0", strings.Repeat("00", 32)},
		{"127", strings.Repeat("00", 31) + "7f"},
	} {
		t.Run(tc.decimal, func(t *testing.T) {
			got, err := devnet.CallContract(address, "0x"+selector+tc.word)
			if err != nil || got.ReturnValue != tc.decimal || got.EncodedResult != "0x"+tc.word ||
				got.ExecutionStatus != "evm_opcode_interpreter_staticcall_subset" {
				t.Fatalf("compiled call returned %+v (%v), want %s in ABI word %s", got, err, tc.decimal, tc.word)
			}
		})
	}
	t.Run("noncanonical-calldata", func(t *testing.T) {
		_, err := devnet.CallContract(address, "0x"+selector+strings.Repeat("00", 31)+"ff")
		if err == nil || !strings.Contains(err.Error(), "execution reverted") {
			t.Fatalf("expected compiler ABI validation to revert, got %v", err)
		}
	})
}

func TestIDEStaticSignExtend(t *testing.T) {
	const selector = "0x12345678"
	const returnWord = "60005260206000f3"
	prefix := strings.Repeat("ab", 30)
	for _, tc := range []struct{ name, indexPush, suffix, want string }{
		{"positive-byte", "5f", "ff7f", strings.Repeat("00", 31) + "7f"},
		{"negative-byte", "5f", "0080", strings.Repeat("ff", 31) + "80"},
		{"negative-two-bytes", "6001", "8001", strings.Repeat("ff", 30) + "8001"},
		{"last-byte-index", "601f", "8080", prefix + "8080"},
		{"outside-word", "6020", "0001", prefix + "0001"},
		{"wide-index", "68010000000000000000", "0080", prefix + "0080"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			code := "0x7f" + prefix + tc.suffix + tc.indexPush + "0b" + returnWord
			got, err := runStaticEVMSubset(code, selector, nil, true)
			if err != nil || got.EncodedResult != "0x"+tc.want || got.StepCount != 8 {
				t.Fatalf("SIGNEXTEND returned %+v (%v), want %s in eight steps", got, err, tc.want)
			}
		})
	}
	if _, err := runStaticEVMSubset("0x5f0b", selector, nil, true); err == nil || err.Error() != "stack underflow" {
		t.Fatalf("short SIGNEXTEND stack returned %v", err)
	}
	const code = "0x5f5f0b" + returnWord
	const unsupported = "unsupported opcode 0x0b in local EVM subset"
	if _, _, err := CallBoundedContract(code, selector, nil); err == nil || err.Error() != unsupported {
		t.Errorf("ordinary static call returned %v", err)
	}
	const caller = "0x0000000000000000000000000000000000000001"
	if _, _, err := CallBoundedContractAs(code, selector, caller, nil); err == nil || err.Error() != unsupported {
		t.Errorf("static call with caller returned %v", err)
	}
	if _, err := runStatefulEVMSubset(code, selector, caller, nil); err == nil || err.Error() != unsupported {
		t.Errorf("stateful runtime returned %v", err)
	}
}

func TestIDECompiledStringPreviewRequiresExecution(t *testing.T) {
	const fixture = "ide-string-preview.json"
	devnet, address, methods := ideCompiledABIFixture(t, fixture, 3)
	raw, err := os.ReadFile(fixture)
	if err != nil {
		t.Fatal(err)
	}
	var compiled struct{ Source string }
	if err := json.Unmarshal(raw, &compiled); err != nil {
		t.Fatal(err)
	}
	artifact := devnet.contracts[address]
	artifact.Functions = mergeCompilerArtifactFunctions(artifact.Functions,
		extractContractFunctions(compiled.Source, false), compiled.Source)
	devnet.contracts[address] = artifact

	for _, tc := range []struct{ name, value string }{{"literal", "你好"}, {"empty", ""}} {
		t.Run(tc.name, func(t *testing.T) {
			want := fmt.Sprintf("0x%064x%064x%x", 32, len(tc.value), tc.value)
			want += strings.Repeat("00", (32-len(tc.value)%32)%32)
			got, err := devnet.CallContract(address, tc.name)
			if err != nil || got.ReturnValue != tc.value || got.EncodedResult != want ||
				got.ExecutionStatus != "evm_opcode_interpreter_staticcall_subset" {
				t.Fatalf("compiled call returned %+v (%v), want %q in %s", got, err, tc.value, want)
			}
		})
	}
	checkRejected := func(t *testing.T, name, want string) {
		t.Helper()
		signature := name + "()"
		for _, input := range []string{name, signature, "0x" + methods[signature]} {
			got, err := devnet.CallContract(address, input)
			if err == nil || err.Error() != want || got.EncodedResult != "" || got.ExecutionStatus != "" {
				t.Errorf("read %s returned %+v (%v), want %s", input, got, err, want)
			}
		}
	}
	t.Run("unsupported-expression", func(t *testing.T) {
		checkRejected(t, "expression", "artifact-backed local EVM subset does not support this calldata/staticcall path: unsupported opcode 0x5a in local EVM subset")
	})
	t.Run("missing-runtime", func(t *testing.T) {
		if err := os.Rename(fixture, fixture+".saved"); err != nil {
			t.Fatal(err)
		}
		for _, name := range []string{"literal", "empty", "expression"} {
			checkRejected(t, name, "local deployed bytecode artifact is unavailable")
		}
	})
}

func TestIDECompiledStringEcho(t *testing.T) {
	devnet, address, methods := ideCompiledABIFixture(t, "ide-string-echo.json", 1)
	selector := methods["echo(string)"]
	if len(selector) != 8 {
		t.Fatal("missing compiler selector for echo(string)")
	}
	for _, tc := range []struct{ name, value string }{
		{"empty", ""},
		{"short", "你好"},
		{"short-boundary", strings.Repeat("a", 32)},
		{"long-boundary", strings.Repeat("a", 33)},
		{"across-decode-chunks", strings.Repeat("a", 255) + "🙂" + strings.Repeat("世界", 60)},
		{"long-invalid-utf8", strings.Repeat("b", 255) + "\xff" + strings.Repeat("c", 30)},
	} {
		t.Run(tc.name, func(t *testing.T) {
			encoded := fmt.Sprintf("0x%064x%064x%x", 32, len(tc.value), tc.value)
			encoded += strings.Repeat("00", (32-len(tc.value)%32)%32)
			input := "0x" + selector + encoded[2:]
			want := tc.value
			if tc.name == "long-invalid-utf8" {
				want = encoded
			}
			result, err := devnet.CallContract(address, input)
			if err != nil || result.EncodedResult != encoded || result.ReturnValue != want ||
				result.ExecutionStatus != "evm_opcode_interpreter_staticcall_subset" {
				t.Fatalf("compiled text preview returned %+v (%v), want %q and %s", result, err, want, encoded)
			}
			encodedOnly, err := devnet.CallContractABI(address, input, nil)
			if err != nil || encodedOnly != encoded {
				t.Fatalf("compiled ABI read returned %q (%v), want %s", encodedOnly, err, encoded)
			}
		})
	}
}

func TestIDECompiledStringReturn(t *testing.T) {
	const artifactPath = "ide-literal-strings.json"
	// Runtime bytecode and selectors come from the pinned Solidity compiler.
	fixture, err := os.ReadFile("testdata/" + artifactPath)
	if err != nil {
		t.Fatal(err)
	}
	var compiled struct {
		MethodIdentifiers map[string]string
	}
	if err := json.Unmarshal(fixture, &compiled); err != nil {
		t.Fatal(err)
	}
	t.Chdir(t.TempDir())
	if err := os.WriteFile(contractCompilerConfigPath, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(artifactPath, fixture, 0o600); err != nil {
		t.Fatal(err)
	}
	const address = "0x0000000000000000000000000000000000000001"
	artifact := ContractArtifact{
		Address: address, ArtifactKind: contractPinnedArtifactKind,
		CompilerArtifact: &ContractCompilerArtifact{ArtifactPath: artifactPath},
	}
	cases := []struct{ name, value string }{
		{"plain", "hello"}, {"empty", ""}, {"single", "left; right"}, {"unicodeText", "你好"},
	}
	for _, tc := range cases {
		signature := tc.name + "()"
		selector := compiled.MethodIdentifiers[signature]
		if len(selector) != 8 {
			t.Fatalf("missing compiler selector for %s", signature)
		}
		artifact.Functions = append(artifact.Functions, ContractFunctionABI{
			Name: tc.name, Signature: signature, Selector: "0x" + selector,
			StateMutability: "pure", BytecodeSelectorMatched: true, Outputs: []string{"string"},
		})
	}
	devnet := NewDevnet(DefaultNetworkConfig("devnet"))
	devnet.contracts[address] = artifact
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			want := fmt.Sprintf("0x%064x%064x%x", 32, len(tc.value), tc.value)
			want += strings.Repeat("00", (32-len(tc.value)%32)%32)
			result, err := devnet.CallContract(address, "0x"+compiled.MethodIdentifiers[tc.name+"()"])
			if err != nil || result.ExecutionStatus != "evm_opcode_interpreter_staticcall_subset" ||
				result.ReturnValue != tc.value || result.EncodedResult != want {
				t.Fatalf("compiled call returned %+v (%v), want %q and ABI bytes %s", result, err, tc.value, want)
			}
		})
	}
}

func TestIDECompiledWordComplement(t *testing.T) {
	devnet, address, methods := ideCompiledABIFixture(t, "ide-word-complement.json", 1)
	selector := methods["invert(uint256)"]
	if len(selector) != 8 {
		t.Fatal("missing compiler selector for invert(uint256)")
	}
	for _, tc := range []struct{ name, input, want string }{
		{"zero", strings.Repeat("0", 64), strings.Repeat("f", 64)},
		{"all-bits", strings.Repeat("f", 64), strings.Repeat("0", 64)},
		{"one-byte", strings.Repeat("0", 62) + "a5", strings.Repeat("f", 62) + "5a"},
		{"upper-bit", "8" + strings.Repeat("0", 63), "7" + strings.Repeat("f", 63)},
	} {
		t.Run(tc.name, func(t *testing.T) {
			word, ok := new(big.Int).SetString(tc.want, 16)
			if !ok {
				t.Fatal("invalid expected word")
			}
			got, err := devnet.CallContract(address, "0x"+selector+tc.input)
			if err != nil || got.EncodedResult != "0x"+tc.want || got.ReturnValue != word.String() ||
				got.ExecutionStatus != "evm_opcode_interpreter_staticcall_subset" {
				t.Fatalf("compiled call returned %+v (%v), want %s", got, err, tc.want)
			}
		})
	}
}

func TestIDEStaticBitwiseNot(t *testing.T) {
	const selector = "0x12345678"
	const returnWord = "60005260206000f3"
	zero := strings.Repeat("0", 64)
	max := strings.Repeat("f", 64)
	topBit := "8" + zero[1:]
	for _, tc := range []struct{ name, input, want string }{
		{"zero", zero, max},
		{"all-bits", max, zero},
		{"top-bit", topBit, "7" + max[1:]},
	} {
		t.Run(tc.name, func(t *testing.T) {
			code := "0x7f" + tc.input + "19" + returnWord
			result, err := runStaticEVMSubset(code, selector, nil, true)
			if err != nil || result.EncodedResult != "0x"+tc.want || result.StepCount != 7 {
				t.Fatalf("NOT returned %+v (%v), want %s in seven steps", result, err, tc.want)
			}
		})
	}
	t.Run("underflow", func(t *testing.T) {
		if _, err := runStaticEVMSubset("0x19", selector, nil, true); err == nil || err.Error() != "stack underflow" {
			t.Fatalf("empty NOT stack returned %v", err)
		}
	})
	t.Run("existing-runtimes", func(t *testing.T) {
		const code = "0x5f19" + returnWord
		const unsupported = "unsupported opcode 0x19 in local EVM subset"
		if _, _, err := CallBoundedContract(code, selector, nil); err == nil || err.Error() != unsupported {
			t.Errorf("ordinary static call returned %v", err)
		}
		const caller = "0x0000000000000000000000000000000000000001"
		if _, _, err := CallBoundedContractAs(code, selector, caller, nil); err == nil || err.Error() != unsupported {
			t.Errorf("static call with caller returned %v", err)
		}
		if _, err := runStatefulEVMSubset(code, selector, caller, nil); err == nil || err.Error() != unsupported {
			t.Errorf("stateful runtime returned %v", err)
		}
	})
}

func TestContractSourceStringLiteralReturn(t *testing.T) {
	const source = `pragma solidity ^0.8.24; contract LiteralStrings {
		function plain() external pure returns (string memory) { return "hello"; }
		function empty() external pure returns (string memory) { return ""; }
		function single() external pure returns (string memory) { return 'left; right'; }
		function unicodeText() external pure returns (string memory) { return unicode"你好"; }
		function expression(string memory text) public pure returns (string memory) { return text; }
		function escaped() external pure returns (string memory) { return "left\nright"; }
		function adjacent() external pure returns (string memory) { return "left" 'right'; }
		function adjacentUnicode() external pure returns (string memory) { return unicode"你" unicode'好'; }
		function adjacentThroughComment() external pure returns (string memory) { return "" /* join */ 'mid' ""; }
		function adjacentEscaped() external pure returns (string memory) { return "left\n" "right"; }
		function quoted() external pure returns (string memory) { return unicode"你\"好\"\t\r\\" unicode'\''; }
		function hexEscaped() external pure returns (string memory) { return "A\x00\x42"; }
		function unicodeEscaped() external pure returns (string memory) { return "hello \u4F60\u597d"; }
		function splitUTF8() external pure returns (string memory) { return "\xE4" "\xB8\xAD"; }
	}`
	const address = "0x0000000000000000000000000000000000000001"
	artifact := AnalyzeContractSource("LiteralStrings", source)
	artifact.Address = address
	serialized, err := json.Marshal(artifact)
	if err != nil {
		t.Fatal(err)
	}
	var restored ContractArtifact
	if err := json.Unmarshal(serialized, &restored); err != nil {
		t.Fatal(err)
	}
	devnet := NewDevnet(DefaultNetworkConfig("devnet"))
	devnet.contracts[address] = restored
	for _, tc := range []struct{ name, value string }{
		{"plain", "hello"}, {"empty", ""}, {"single", "left; right"}, {"unicodeText", "你好"},
		{"adjacent", "leftright"}, {"adjacentUnicode", "你好"}, {"adjacentThroughComment", "mid"},
		{"escaped", "left\nright"}, {"adjacentEscaped", "left\nright"},
		{"quoted", "你\"好\"\t\r\\'"},
		{"hexEscaped", "A\x00B"}, {"unicodeEscaped", "hello 你好"}, {"splitUTF8", "中"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			want := fmt.Sprintf("0x%064x%064x%x", 32, len(tc.value), tc.value)
			want += strings.Repeat("00", (32-len(tc.value)%32)%32)
			got, err := devnet.CallContract(address, tc.name)
			if err != nil || got.ReturnValue != tc.value || got.EncodedResult != want ||
				got.ExecutionStatus != "source_analyzer_literal_return" {
				t.Fatalf("source call = %+v (%v), want %q and ABI bytes %s", got, err, tc.value, want)
			}
		})
	}
	t.Run("line-continuation", func(t *testing.T) {
		for _, tc := range []struct{ name, literal, text string }{
			{"lf", "\"left\\\nright\"", "leftright"},
			{"crlf", "\"left\\\r\nright\"", "leftright"},
			{"bare-cr", "\"left\\\rright\"", "leftright"},
			{"adjacent-unicode", "unicode\"你\\\n\" unicode\"好\"", "你好"},
		} {
			t.Run(tc.name, func(t *testing.T) {
				source := "pragma solidity ^0.8.24; contract Continuation { function text() external pure returns (string memory) { return " + tc.literal + "; } }"
				artifact := AnalyzeContractSource("Continuation", source)
				artifact.Address = address
				d := NewDevnet(DefaultNetworkConfig("devnet"))
				d.contracts[address] = artifact
				got, err := d.CallContract(address, "text")
				want := encodeABIDynamicBytes([]byte(tc.text))
				if err != nil || got.ReturnValue != tc.text || got.EncodedResult != want ||
					got.ExecutionStatus != "source_analyzer_literal_return" {
					t.Fatalf("source call = %+v (%v), want %q and ABI bytes %s", got, err, tc.text, want)
				}
			})
		}
		if value, ok := simpleSolidityStringLiteral("\"left\nright\""); ok {
			t.Errorf("unexpectedly accepted raw newline as %q", value)
		}
	})
	t.Run("fallback", func(t *testing.T) {
		for _, value := range []string{`unicode"你" "hi"`, `"hi" unicode"你"`, `"left" + "right"`, `"\xff"`, `"\x4"`, `"\uD800"`, `"\u12g4"`} {
			if got, ok := simpleSolidityStringLiteral(value); ok {
				t.Errorf("incorrectly decoded %q as %q", value, got)
			}
		}
		for _, tc := range []struct{ name, value string }{
			{"expression", "text"},
		} {
			got, err := devnet.CallContract(address, tc.name)
			if err != nil || got.ReturnValue != tc.value || got.EncodedResult != evmHexData(tc.value) {
				t.Errorf("source fallback = %+v (%v), want original result for %q", got, err, tc.name)
			}
		}
		// A previously saved artifact has no marker that distinguishes a literal from an expression.
		const oldAddress = "0x0000000000000000000000000000000000000002"
		devnet.contracts[oldAddress] = ContractArtifact{
			Address: oldAddress, ArtifactKind: contractArtifactKind,
			Functions: []ContractFunctionABI{
				{Name: "plain", StateMutability: "pure", Outputs: []string{"string"}, ReturnValue: "hello"},
			},
		}
		got, err := devnet.CallContract(oldAddress, "plain")
		if err != nil || got.ReturnValue != "hello" || got.EncodedResult != evmHexData("hello") {
			t.Errorf("historical artifact returned %+v (%v)", got, err)
		}
	})
}

func TestContractABIAddressReturn(t *testing.T) {
	const address = "0x1200000000000000000000000000000000000123"
	const word = "0x0000000000000000000000001200000000000000000000000000000000000123"
	outputs := []string{"address"}
	t.Run("word", func(t *testing.T) {
		const zeroAddress = "0x0000000000000000000000000000000000000000"
		const zeroWord = "0x0000000000000000000000000000000000000000000000000000000000000000"
		for _, tc := range []struct{ address, word string }{{address, word}, {zeroAddress, zeroWord}} {
			if got := encodeContractReturn(tc.address, outputs); got != tc.word {
				t.Errorf("encode %q = %q, want %q", tc.address, got, tc.word)
			}
			if got := decodeContractReturn(tc.word, outputs); got != tc.address {
				t.Errorf("decode %q = %q, want %q", tc.word, got, tc.address)
			}
		}
	})
	t.Run("fallback", func(t *testing.T) {
		for _, expr := range []string{"compute()", "address(variable)", "0x123", address + "00", address[:len(address)-1] + "g"} {
			if got, want := encodeContractReturn(expr, outputs), evmHexData(expr); got != want {
				t.Errorf("encode %q = %q, want original fallback %q", expr, got, want)
			}
		}
		multi := []string{"address", "uint256"}
		if got, want := encodeContractReturn(address, multi), evmHexData(address); got != want {
			t.Errorf("encode multiple outputs = %q, want %q", got, want)
		}
		for _, raw := range []string{"0x01" + word[4:], word + strings.Repeat("00", 32)} {
			if got := decodeContractReturn(raw, outputs); got != raw {
				t.Errorf("decode %q = %q, want the raw result", raw, got)
			}
		}
		if got := decodeContractReturn(word, multi); got != word {
			t.Errorf("decode multiple outputs = %q, want %q", got, word)
		}
	})
	const fixtureAddress = "0x0000000000000000000000000000000000000001"
	t.Run("local-source-literal", func(t *testing.T) {
		source := `pragma solidity ^0.8.24; contract TestTypedValue {
			function sample() public pure returns (address) { return ` + address + `; }
		}`
		devnet := NewDevnet(DefaultNetworkConfig("devnet"))
		artifact := AnalyzeContractSource("TestTypedValue", source)
		artifact.Address = fixtureAddress
		devnet.contracts[fixtureAddress] = artifact
		got, err := devnet.CallContract(fixtureAddress, "sample")
		if err != nil || got.ReturnValue != address || got.EncodedResult != word ||
			got.ExecutionStatus != "source_analyzer_literal_return" {
			t.Fatalf("unexpected source address return: %+v (%v)", got, err)
		}
	})
	t.Run("local-static-call", func(t *testing.T) {
		t.Chdir(t.TempDir())
		if err := os.WriteFile(contractCompilerConfigPath, nil, 0o600); err != nil {
			t.Fatal(err)
		}
		const artifactPath = "address-fixture.json"
		// Store the ABI word at memory offset zero and return its 32 bytes.
		bytecode := "0x7f" + word[2:] + "60005260206000f3"
		if err := os.WriteFile(artifactPath, []byte(fmt.Sprintf(`{"deployedBytecode":%q}`, bytecode)), 0o600); err != nil {
			t.Fatal(err)
		}
		devnet := NewDevnet(DefaultNetworkConfig("devnet"))
		devnet.contracts[fixtureAddress] = ContractArtifact{
			Address: fixtureAddress, ArtifactKind: contractPinnedArtifactKind,
			CompilerArtifact: &ContractCompilerArtifact{ArtifactPath: artifactPath},
			Functions: []ContractFunctionABI{
				{Name: "sample", Signature: "sample()", Selector: "0x12345678",
					StateMutability: "pure", BytecodeSelectorMatched: true, Outputs: outputs},
			},
		}
		got, err := devnet.CallContract(fixtureAddress, "sample")
		if err != nil || got.ReturnValue != address || got.EncodedResult != word ||
			got.ExecutionStatus != "evm_opcode_interpreter_staticcall_subset" {
			t.Fatalf("unexpected local address return: %+v (%v)", got, err)
		}
	})
}

func TestContractSourceAddressCasts(t *testing.T) {
	const source = `pragma solidity ^0.8.24;
		contract AddressPreview {
			function zero() external pure returns (address) { return address(0); }
			function hexSmall() external pure returns (address) { return address ( 0x12_ab ); }
			function decimalSmall() external pure returns (address) { return address(1_234); }
			function top() external pure returns (address) { return address(1461501637330902918203684832716283019655932542975); }
			function zeroPayable() external pure returns (address payable) { return payable(0); }
		}`
	const fixtureAddress = "0x0000000000000000000000000000000000000001"
	devnet := NewDevnet(DefaultNetworkConfig("devnet"))
	artifact := AnalyzeContractSource("AddressPreview", source)
	artifact.Address = fixtureAddress
	devnet.contracts[fixtureAddress] = artifact
	for _, tc := range []struct{ function, expression, digits string }{
		{"zero", "address(0)", "0"},
		{"hexSmall", "address ( 0x12_ab )", "12ab"},
		{"decimalSmall", "address(1_234)", "4d2"},
		{"top", "address(1461501637330902918203684832716283019655932542975)", strings.Repeat("f", 40)},
		{"zeroPayable", "payable(0)", "0"},
	} {
		t.Run(tc.function, func(t *testing.T) {
			want := "0x" + strings.Repeat("0", 64-len(tc.digits)) + tc.digits
			got, err := devnet.CallContract(fixtureAddress, tc.function)
			if err != nil || got.ReturnValue != tc.expression || got.EncodedResult != want ||
				got.ExecutionStatus != "source_analyzer_literal_return" {
				t.Fatalf("source call returned %+v (%v), want ABI word %s", got, err, want)
			}
		})
	}
	t.Run("fallback", func(t *testing.T) {
		for _, expr := range []string{
			"address()", "address(1) + 1", "address(1 + 1)", "address(uint160(1))", "address(-1)",
			"address(12__34)", "address(0xg)", "address(1461501637330902918203684832716283019655932542976)",
			"payable(1)", "unpayable(0)",
		} {
			if got, want := encodeContractReturn(expr, []string{"address"}), evmHexData(expr); got != want {
				t.Errorf("encode unsupported expression %q = %q, want original fallback %q", expr, got, want)
			}
		}
	})
}

func TestContractUnsignedABIReturnWidths(t *testing.T) {
	const zeroWord = "0x0000000000000000000000000000000000000000000000000000000000000000"
	for width := 8; width <= 256; width += 8 {
		name := "uint" + strconv.Itoa(width)
		t.Run(name, func(t *testing.T) {
			outputs := []string{name}
			max := new(big.Int).Lsh(big.NewInt(1), uint(width))
			max.Sub(max, big.NewInt(1))
			value := max.Text(10)
			want := "0x" + strings.Repeat("0", 64-width/4) + strings.Repeat("f", width/4)
			if got := encodeContractReturn(value, outputs); got != want {
				t.Errorf("encode %s: %q, want %q", value, got, want)
			}
			if got := decodeContractReturn(want, outputs); got != value {
				t.Errorf("decode %s: %q, want %q", want, got, value)
			}
			aboveMax := max.Add(max, big.NewInt(1)).Text(10)
			if got := encodeContractReturn(aboveMax, outputs); got != zeroWord {
				t.Errorf("encode out-of-range %s: %q, want %q", aboveMax, got, zeroWord)
			}
			if width < 256 {
				overflowWord := fmt.Sprintf("0x%064x", max)
				if got := decodeContractReturn(overflowWord, outputs); got != overflowWord {
					t.Errorf("decode out-of-range %s: %q, want raw word %q", aboveMax, got, overflowWord)
				}
			}
		})
	}
	for _, name := range []string{"uint0", "uint016", "uint+16", "uint7", "uint264", "uint16[]"} {
		outputs := []string{name}
		if got, want := encodeContractReturn("7", outputs), evmHexData("7"); got != want {
			t.Errorf("encode non-scalar %s: %q, want original fallback %q", name, got, want)
		}
		if got := decodeContractReturn(zeroWord, outputs); got != zeroWord {
			t.Errorf("decode non-scalar %s: %q, want the original word", name, got)
		}
	}
	t.Run("numeric-literals", func(t *testing.T) {
		for _, tc := range []struct{ literal, output, hexDigits string }{
			{"65_535", "uint16", "ffff"}, {"0x0_Ff", "uint8", "ff"},
			{"0x1_0000000000000000", "uint128", "10000000000000000"},
			{"0x" + strings.Repeat("ff_", 31) + "ff", "uint256", strings.Repeat("f", 64)},
		} {
			want := "0x" + strings.Repeat("0", 64-len(tc.hexDigits)) + tc.hexDigits
			if got := encodeContractReturn(tc.literal, []string{tc.output}); got != want {
				t.Errorf("encode %s as %s: %q, want %q", tc.literal, tc.output, got, want)
			}
		}
		for _, value := range []string{"0x", "0x_FF", "0xFF_", "0XFF", "65__535", "1_", "_1", "0+1", "0x100", "-0x01"} {
			if got := encodeContractReturn(value, []string{"uint8"}); got != zeroWord {
				t.Errorf("encode unsupported or out-of-range %s: %q, want %q", value, got, zeroWord)
			}
		}
	})
	t.Run("scalar-word-projection", func(t *testing.T) {
		for _, tc := range []struct{ output, word, want string }{
			{"bool", zeroWord, "false"},
			{"bool", "0x" + strings.Repeat("0", 63) + "1", "true"},
			{"uint256", "0x" + strings.Repeat("0", 60) + "ffff", "65535"},
			{"uint256", "0x" + strings.Repeat("0", 48) + strings.Repeat("f", 16), "18446744073709551615"},
			{"uint256", "0x" + strings.Repeat("0", 47) + "1" + strings.Repeat("0", 16), "18446744073709551616"},
		} {
			if got := decodeContractReturn(tc.word, []string{tc.output}); got != tc.want {
				t.Errorf("decode %s %q = %q, want %q", tc.output, tc.word, got, tc.want)
			}
		}
	})
}

func TestContractFixedBytesABIReturn(t *testing.T) {
	for width := 1; width <= 32; width++ {
		name := "bytes" + strconv.Itoa(width)
		t.Run(name, func(t *testing.T) {
			outputs := []string{name}
			literal := "0x" + strings.Repeat("aB", width)
			normalized := strings.ToLower(literal)
			want := normalized + strings.Repeat("00", 32-width)
			if got := encodeContractReturn(literal, outputs); got != want {
				t.Errorf("encoded %s: %q, want %q", literal, got, want)
			}
			if got := decodeContractReturn(want, outputs); got != normalized {
				t.Errorf("decoded %s: %q, want %q", want, got, normalized)
			}
			if width < 32 {
				badPadding := want[:len(want)-2] + "01"
				if got := decodeContractReturn(badPadding, outputs); got != badPadding {
					t.Errorf("decoded word with nonzero padding: %q, want original %q", got, badPadding)
				}
			}
			for _, value := range []string{literal + "00", "render()", literal[:len(literal)-1] + "z"} {
				if got, fallback := encodeContractReturn(value, outputs), evmHexData(value); got != fallback {
					t.Errorf("encoded unsupported literal %s: %q, want original fallback %q", value, got, fallback)
				}
			}
		})
	}
	for _, name := range []string{"bytes", "bytes0", "bytes04", "bytes+4", "bytes33", "bytes4[]"} {
		outputs := []string{name}
		const literal = "0x1a2b3c4d"
		word := literal + strings.Repeat("00", 28)
		if got, want := encodeContractReturn(literal, outputs), evmHexData(literal); got != want {
			t.Errorf("encode unsupported %s: %q, want original fallback %q", name, got, want)
		}
		if got := decodeContractReturn(word, outputs); got != word {
			t.Errorf("decode unsupported %s: %q, want original word %q", name, got, word)
		}
	}
	multi := "0x1a2b3c4d" + strings.Repeat("00", 60)
	if got := decodeContractReturn(multi, []string{"bytes4", "bool"}); got != multi {
		t.Errorf("decode multiple outputs: %q, want original bytes %q", got, multi)
	}
	t.Run("numeric-separators", func(t *testing.T) {
		outputs := []string{"bytes4"}
		for _, tc := range []struct{ literal, digits string }{
			{"0x12_34_56_78", "12345678"}, {"0x1_2345678", "12345678"},
			{"0x00_01_02_03", "00010203"}, {"0x12_ab_CD_ef", "12abcdef"},
		} {
			want := "0x" + tc.digits + strings.Repeat("00", 28)
			if got := encodeContractReturn(tc.literal, outputs); got != want {
				t.Errorf("encode %s: %q, want %q", tc.literal, got, want)
			}
		}
		for _, value := range []string{
			"0x12_34", "0x12_34_56_78_90", "0x_12345678", "0x1234__5678", "0x12345678_", "0x12_34_56_7z",
		} {
			if got, want := encodeContractReturn(value, outputs), evmHexData(value); got != want {
				t.Errorf("encode unsupported %s: %q, want original fallback %q", value, got, want)
			}
		}
	})
}

func TestContractQuotedHexABIReturn(t *testing.T) {
	outputs := []string{"bytes4"}
	for _, tc := range []struct{ literal, digits string }{
		{`hex"1A2B3C4D"`, "1a2b3c4d"}, {"hex'1a2b3c4d'", "1a2b3c4d"},
		{`hex"1A2B"`, "1a2b"}, {"hex'12_34_AB'", "1234ab"}, {`hex""`, ""},
		{`hex"12_34_AB_CD"`, "1234abcd"},
		{`hex"12" hex"34"`, "1234"}, {`hex"12"hex"34"`, "1234"},
		{`hex'12' hex"34_AB"`, "1234ab"}, {`hex"" hex"34"`, "34"},
		{`hex"12_34" hex'AB_CD'`, "1234abcd"},
	} {
		want := "0x" + tc.digits + strings.Repeat("0", 64-len(tc.digits))
		if got := encodeContractReturn(tc.literal, outputs); got != want {
			t.Errorf("encode %s: %q, want %q", tc.literal, got, want)
		}
	}
	// A persisted result with a missing delimiter has no original source to reparse.
	for _, value := range []string{
		`hex"1A2B3C4D`, `hex"1a2b3c4d'`, `hex"1a2b3c4z"`, `hex"1a2b3c4d" + hex"00"`,
		`hex"1234ABCDFF"`, `hex"1_234"`, `hex"12__34"`, `hex"1234_"`, `hex"_1234"`, `hex"123"`,
		"0x1234",
		`hex"1234" hex"ABCDFF"`, `hex"12" "34"`, `hex"12" hex"34`, `hex"12_" hex"34"`,
	} {
		if got, fallback := encodeContractReturn(value, outputs), evmHexData(value); got != fallback {
			t.Errorf("encode unsupported %s: %q, want original fallback %q", value, got, fallback)
		}
	}
}

func TestContractSignedABIReturnWidths(t *testing.T) {
	zeroWord := "0x" + strings.Repeat("0", 64)
	for width := 8; width <= 256; width += 8 {
		name := "int" + strconv.Itoa(width)
		t.Run(name, func(t *testing.T) {
			outputs := []string{name}
			bound := new(big.Int).Lsh(big.NewInt(1), uint(width-1))
			max := new(big.Int).Sub(bound, big.NewInt(1)).Text(10)
			digits := width / 4
			for _, tc := range []struct{ value, word string }{
				{max, "0x" + strings.Repeat("0", 64-digits) + "7" + strings.Repeat("f", digits-1)},
				{"-" + bound.Text(10), "0x" + strings.Repeat("f", 64-digits) + "8" + strings.Repeat("0", digits-1)},
				{"-1", "0x" + strings.Repeat("f", 64)},
				{"0", zeroWord},
			} {
				if got := encodeContractReturn(tc.value, outputs); got != tc.word {
					t.Errorf("encode %s: %q, want %q", tc.value, got, tc.word)
				}
				if got := decodeContractReturn(tc.word, outputs); got != tc.value {
					t.Errorf("decode %s: %q, want %q", tc.word, got, tc.value)
				}
			}
			belowMin := "-" + new(big.Int).Add(bound, big.NewInt(1)).Text(10)
			for _, value := range []string{bound.Text(10), belowMin, "2 ** 4"} {
				if got, want := encodeContractReturn(value, outputs), evmHexData(value); got != want {
					t.Errorf("encode unsupported or out-of-range %s: %q, want original fallback %q", value, got, want)
				}
			}
		})
	}
	for _, word := range []string{
		"0x" + strings.Repeat("0", 62) + "80",
		"0x" + strings.Repeat("f", 62) + "7f",
	} {
		if got := decodeContractReturn(word, []string{"int8"}); got != word {
			t.Errorf("decode word without canonical sign extension: %q, want original %q", got, word)
		}
	}
	for _, name := range []string{"int0", "int016", "int+16", "int7", "int264", "int16[]"} {
		outputs := []string{name}
		if got, want := encodeContractReturn("-7", outputs), evmHexData("-7"); got != want {
			t.Errorf("encode unsupported %s: %q, want original fallback %q", name, got, want)
		}
		if got := decodeContractReturn(zeroWord, outputs); got != zeroWord {
			t.Errorf("decode unsupported %s: %q, want original word %q", name, got, zeroWord)
		}
	}
	t.Run("numeric-literals", func(t *testing.T) {
		for _, tc := range []struct{ literal, output, word string }{
			{"-0x80", "int8", "0x" + strings.Repeat("f", 62) + "80"},
			{"-1_024", "int16", "0x" + strings.Repeat("f", 60) + "fc00"},
			{"0x7F", "int8", "0x" + strings.Repeat("0", 62) + "7f"},
			{"-0x8" + strings.Repeat("0", 63), "int256", "0x8" + strings.Repeat("0", 63)},
		} {
			if got := encodeContractReturn(tc.literal, []string{tc.output}); got != tc.word {
				t.Errorf("encode %s as %s: %q, want %q", tc.literal, tc.output, got, tc.word)
			}
		}
		for _, value := range []string{"-0x_80", "-0x81", "0x80", "-1__2", "-0+1", "-0x"} {
			if got, want := encodeContractReturn(value, []string{"int8"}), evmHexData(value); got != want {
				t.Errorf("encode unsupported or out-of-range %s: %q, want %q", value, got, want)
			}
		}
	})
}
