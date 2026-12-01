package chain

import (
	"bytes"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
)

const (
	contractCompilerVersion       = "0.8.24"
	contractCompilerPackage       = "hardhat/solc-wasm"
	contractCompilerConfigPath    = "hardhat.config.ts"
	contractArtifactKind          = "source-analyzer-artifact"
	contractPinnedArtifactKind    = "pinned-solc-bytecode-artifact"
	contractCompilerMode          = "deterministic-devnet-source-analyzer-with-pinned-solidity-config"
	contractPinnedCompilerMode    = "pinned-solidity-hardhat-artifact"
	contractVerifierMode          = "source-hash-and-pinned-config-local-verifier"
	contractReproducibilityStatus = "pinned-solidity-config-recorded; bytecode is deterministic devnet analyzer output until production solc execution is wired"
	migratedCounterSource         = "contracts/devtools/SampleEVMWriteCounter.sol"
)

var solidityCompilerConfigHash = hashParts(
	"solidity-compiler",
	contractCompilerVersion,
	contractCompilerPackage,
	contractCompilerConfigPath,
	"preferWasm=true",
	"optimizer=true",
	"runs=200",
)

func SolidityCompilerConfig() ContractCompilerConfig {
	return ContractCompilerConfig{
		ID:                        "solidity-" + contractCompilerVersion,
		Language:                  "Solidity",
		Version:                   contractCompilerVersion,
		Package:                   contractCompilerPackage,
		ConfigPath:                contractCompilerConfigPath,
		Source:                    "repo-pinned-hardhat-config",
		PreferWasm:                true,
		OptimizerEnabled:          true,
		OptimizerRuns:             200,
		Pinned:                    true,
		ConfigHash:                solidityCompilerConfigHash,
		ArtifactKind:              contractArtifactKind,
		CompilerMode:              contractCompilerMode,
		VerifierMode:              contractVerifierMode,
		ProductionCompilerEnabled: false,
		ReproducibilityStatus:     contractReproducibilityStatus,
		Limitations: []string{
			"compiler version and settings are pinned from hardhat.config.ts",
			"devnet artifact bytecode is deterministic analyzer metadata, not production solc bytecode",
			"production verification requires executing the pinned compiler and comparing deployed bytecode",
		},
	}
}

type hardhatArtifactFile struct {
	ContractName     string          `json:"contractName"`
	SourceName       string          `json:"sourceName"`
	ABI              json.RawMessage `json:"abi"`
	Bytecode         string          `json:"bytecode"`
	DeployedBytecode string          `json:"deployedBytecode"`
	InputSourceName  string          `json:"inputSourceName"`
	BuildInfoID      string          `json:"buildInfoId"`
}

type hardhatABIEntry struct {
	Type            string            `json:"type"`
	Name            string            `json:"name"`
	StateMutability string            `json:"stateMutability"`
	Inputs          []hardhatABIInput `json:"inputs"`
	Outputs         []struct {
		Type string `json:"type"`
	} `json:"outputs"`
}

type hardhatABIInput struct {
	Name       string            `json:"name"`
	Type       string            `json:"type"`
	Indexed    bool              `json:"indexed"`
	Components []hardhatABIInput `json:"components"`
}

// writeSelectorType renders a tuple's component types before its array suffixes.
func (input hardhatABIInput) writeSelectorType(signature *strings.Builder) bool {
	suffix, tuple := strings.CutPrefix(input.Type, "tuple")
	if !tuple {
		signature.WriteString(input.Type)
		return input.Type != ""
	}
	if input.Components == nil || (suffix != "" && suffix[0] != '[') {
		return false
	}
	signature.WriteByte('(')
	for i, component := range input.Components {
		if i > 0 {
			signature.WriteByte(',')
		}
		if !component.writeSelectorType(signature) {
			return false
		}
	}
	signature.WriteByte(')')
	signature.WriteString(suffix)
	return true
}

type hardhatBuildInfoFile struct {
	ID          string `json:"id"`
	SolcVersion string `json:"solcVersion"`
	Input       struct {
		Sources map[string]struct {
			Content string `json:"content"`
		} `json:"sources"`
		Settings json.RawMessage `json:"settings"`
	} `json:"input"`
}

type selectorMetadataFile struct {
	Artifacts map[string]selectorArtifactMetadata `json:"artifacts"`
}

type selectorArtifactMetadata struct {
	RuntimeSelectorMode string                     `json:"runtimeSelectorMode"`
	Functions           []selectorFunctionMetadata `json:"functions"`
	Events              []selectorEventMetadata    `json:"events"`
}

type selectorFunctionMetadata struct {
	Name                    string `json:"name"`
	Signature               string `json:"signature"`
	Selector                string `json:"selector"`
	BytecodeSelectorMatched bool   `json:"bytecodeSelectorMatched"`
}

type selectorEventMetadata struct {
	Name      string `json:"name"`
	Signature string `json:"signature"`
	Topic     string `json:"topic"`
}

func resolvePinnedCompilerArtifact(name, source string) (*ContractCompilerArtifact, bool) {
	root, ok := repoRoot()
	if !ok {
		return nil, false
	}
	artifactsRoot := filepath.Join(root, "artifacts", "contracts")
	var matched *ContractCompilerArtifact
	var paddedPath string
	var paddedArtifact hardhatArtifactFile
	var ambiguousPadding bool
	const solidityBoundaryWhitespace = " \t\r\n"
	trimmedSource := strings.Trim(source, solidityBoundaryWhitespace)
	expectedFilename := name + ".json"
	_ = filepath.WalkDir(artifactsRoot, func(path string, entry os.DirEntry, err error) error {
		if err != nil || entry.IsDir() || !strings.HasSuffix(entry.Name(), ".json") || entry.Name() == "artifacts.d.ts" {
			return nil
		}
		payload, err := os.ReadFile(path)
		if err != nil {
			return nil
		}
		if entry.Name() != expectedFilename {
			// Most differently named files are unrelated. Check their metadata
			// before allocating ABI and bytecode, including for renamed artifacts.
			var header struct {
				ContractName string `json:"contractName"`
			}
			if err := json.Unmarshal(payload, &header); err != nil || header.ContractName != name {
				return nil
			}
		}
		var artifact hardhatArtifactFile
		if err := json.Unmarshal(payload, &artifact); err != nil {
			return nil
		}
		if artifact.ContractName != name || artifact.SourceName == "" || artifact.Bytecode == "" || artifact.DeployedBytecode == "" {
			return nil
		}
		compiledSource, ok := hardhatBuildInfoSource(root, artifact.BuildInfoID, artifact.SourceName)
		if !ok {
			return nil
		}
		originalMatch := compiledSource == source || strings.TrimSpace(compiledSource) == source
		if !originalMatch {
			// Keep the original Counter eligibility and prefer existing source
			// matches. Boundary whitespace alone can recover one local artifact.
			if artifact.SourceName != migratedCounterSource && strings.Trim(compiledSource, solidityBoundaryWhitespace) == trimmedSource {
				if paddedPath == "" {
					paddedPath, paddedArtifact = path, artifact
				} else {
					ambiguousPadding = true
				}
			}
			return nil
		}
		if artifact.SourceName == migratedCounterSource && !matchesCounterCompilerOutput(root, artifact) {
			return nil
		}
		matched = pinnedHardhatCompilerArtifact(root, path, artifact)
		return fs.SkipAll
	})
	if matched == nil && paddedPath != "" && !ambiguousPadding {
		matched = pinnedHardhatCompilerArtifact(root, paddedPath, paddedArtifact)
	}
	return matched, matched != nil
}

func pinnedHardhatCompilerArtifact(root, path string, artifact hardhatArtifactFile) *ContractCompilerArtifact {
	relPath, _ := filepath.Rel(root, path)
	relPath = filepath.ToSlash(relPath)
	selectorMetadata, _ := hardhatSelectorMetadata(root, relPath)
	var abiEvents []ContractEventABI
	var abiFunctions []ContractFunctionABI
	var entries []hardhatABIEntry
	if json.Unmarshal(artifact.ABI, &entries) == nil {
		abiEvents = projectHardhatABIEvents(entries, selectorMetadata, true)
		abiFunctions = projectHardhatABIFunctions(entries, selectorMetadata, true)
	}
	selectors := make([]string, 0, len(abiFunctions))
	matches := 0
	for _, function := range abiFunctions {
		selectors = append(selectors, function.Selector)
		if function.BytecodeSelectorMatched {
			matches++
		}
	}
	return &ContractCompilerArtifact{
		SourceName:                      artifact.SourceName,
		ContractName:                    artifact.ContractName,
		BuildInfoID:                     artifact.BuildInfoID,
		ArtifactPath:                    relPath,
		BytecodeHash:                    hashParts("solc-bytecode", artifact.Bytecode),
		DeployedBytecodeHash:            hashParts("solc-deployed-bytecode", artifact.DeployedBytecode),
		ABIHash:                         hashParts("solc-abi", string(artifact.ABI)),
		RuntimeSelectorMode:             selectorMetadata.RuntimeSelectorMode,
		RuntimeSelectors:                selectors,
		DeployedBytecodeSelectorMatches: matches,
		ABIFunctions:                    abiFunctions,
		ABIEvents:                       abiEvents,
		CompilerExecuted:                true,
		Status:                          "matched_hardhat_artifact",
	}
}

func hardhatABIEvents(raw json.RawMessage, selectorMetadata selectorArtifactMetadata) []ContractEventABI {
	var entries []hardhatABIEntry
	if err := json.Unmarshal(raw, &entries); err != nil {
		return nil
	}
	return projectHardhatABIEvents(entries, selectorMetadata, false)
}

func projectHardhatABIEvents(entries []hardhatABIEntry, selectorMetadata selectorArtifactMetadata, expandTuples bool) []ContractEventABI {
	topics := map[string]selectorEventMetadata{}
	for _, event := range selectorMetadata.Events {
		topics[event.Signature] = event
	}
	events := make([]ContractEventABI, 0, len(entries))
	for _, entry := range entries {
		if entry.Type != "event" || entry.Name == "" {
			continue
		}
		inputs := make([]ContractEventInput, 0, len(entry.Inputs))
		inputTypes := make([]string, 0, len(entry.Inputs))
		for i, input := range entry.Inputs {
			name := input.Name
			if name == "" {
				name = fmt.Sprintf("arg%d", i)
			}
			inputs = append(inputs, ContractEventInput{Name: name, Type: input.Type, Indexed: input.Indexed})
			inputTypes = append(inputTypes, input.Type)
		}
		signature := entry.Name + "(" + strings.Join(inputTypes, ",") + ")"
		if expandTuples {
			expanded := hardhatABISignature(entry, signature)
			if topics[expanded].Topic != "" {
				signature = expanded
			}
		}
		topic := topics[signature].Topic
		if topic == "" {
			topic = evmTopic("event:" + signature)
		}
		events = append(events, ContractEventABI{
			Name:      entry.Name,
			Signature: signature,
			Topic:     topic,
			Inputs:    inputs,
			Source:    "hardhat-ethers-event-topic-metadata",
		})
	}
	return events
}

func hardhatABIFunctions(raw json.RawMessage, selectorMetadata selectorArtifactMetadata) []ContractFunctionABI {
	var entries []hardhatABIEntry
	if err := json.Unmarshal(raw, &entries); err != nil {
		return nil
	}
	return projectHardhatABIFunctions(entries, selectorMetadata, false)
}

func projectHardhatABIFunctions(entries []hardhatABIEntry, selectorMetadata selectorArtifactMetadata, expandTuples bool) []ContractFunctionABI {
	selectors := map[string]selectorFunctionMetadata{}
	for _, function := range selectorMetadata.Functions {
		selectors[function.Signature] = function
	}
	functions := make([]ContractFunctionABI, 0, len(entries))
	for _, entry := range entries {
		if entry.Type != "function" || entry.Name == "" {
			continue
		}
		inputs := make([]ContractEventInput, 0, len(entry.Inputs))
		inputTypes := make([]string, 0, len(entry.Inputs))
		for i, input := range entry.Inputs {
			name := input.Name
			if name == "" {
				name = fmt.Sprintf("arg%d", i)
			}
			inputs = append(inputs, ContractEventInput{Name: name, Type: input.Type, Indexed: input.Indexed})
			inputTypes = append(inputTypes, input.Type)
		}
		outputs := make([]string, 0, len(entry.Outputs))
		for _, output := range entry.Outputs {
			outputs = append(outputs, output.Type)
		}
		signature := entry.Name + "(" + strings.Join(inputTypes, ",") + ")"
		if expandTuples {
			signature = hardhatABISignature(entry, signature)
		}
		selector := selectors[signature]
		functions = append(functions, ContractFunctionABI{
			Name:                    entry.Name,
			Signature:               signature,
			Selector:                selector.Selector,
			SelectorSource:          "hardhat-ethers-keccak-selector-metadata",
			BytecodeSelectorMatched: selector.BytecodeSelectorMatched,
			Inputs:                  inputs,
			Outputs:                 outputs,
			StateMutability:         entry.StateMutability,
		})
	}
	return functions
}

func hardhatABISignature(entry hardhatABIEntry, fallback string) string {
	for _, input := range entry.Inputs {
		if strings.HasPrefix(input.Type, "tuple") {
			var signature strings.Builder
			signature.WriteString(entry.Name)
			signature.WriteByte('(')
			for i, parameter := range entry.Inputs {
				if i > 0 {
					signature.WriteByte(',')
				}
				if !parameter.writeSelectorType(&signature) {
					return fallback
				}
			}
			signature.WriteByte(')')
			return signature.String()
		}
	}
	return fallback
}

func hardhatSelectorMetadata(root, artifactPath string) (selectorArtifactMetadata, bool) {
	payload, err := os.ReadFile(filepath.Join(root, "artifacts", "ynx-selector-metadata.json"))
	if err != nil {
		return selectorArtifactMetadata{RuntimeSelectorMode: "missing-hardhat-selector-metadata"}, false
	}
	var metadata selectorMetadataFile
	if err := json.Unmarshal(payload, &metadata); err != nil {
		return selectorArtifactMetadata{RuntimeSelectorMode: "invalid-hardhat-selector-metadata"}, false
	}
	artifact, ok := metadata.Artifacts[artifactPath]
	if !ok {
		return selectorArtifactMetadata{RuntimeSelectorMode: "missing-artifact-selector-metadata"}, false
	}
	return artifact, true
}

type discardedHardhatABI struct{}

// The JSON decoder validates the value before calling UnmarshalJSON.
func (*discardedHardhatABI) UnmarshalJSON([]byte) error { return nil }

type discardedHardhatCreationCode struct{}

// The decoder validates JSON syntax. Retain the string type check without
// allocating storage for creation bytecode during runtime artifact reads.
func (*discardedHardhatCreationCode) UnmarshalJSON(raw []byte) error {
	if raw[0] == '"' || bytes.Equal(raw, []byte("null")) {
		return nil
	}
	return errors.New("creation bytecode must be a JSON string or null")
}

type hardhatRuntimeArtifact struct {
	bytecode string
	payload  []byte
}

var errIDEDeployedBytecodeMismatch = errors.New("local runtime bytecode does not match the deployed artifact")

func (artifact hardhatRuntimeArtifact) matchesDeployedBytecode(compiled *ContractCompilerArtifact) bool {
	return hashParts("solc-deployed-bytecode", artifact.bytecode) == compiled.DeployedBytecodeHash
}

func hardhatDeployedBytecode(artifactPath string) (string, bool) {
	artifact, ok := readHardhatRuntimeArtifact(artifactPath)
	return artifact.bytecode, ok
}

func readHardhatRuntimeArtifact(artifactPath string) (hardhatRuntimeArtifact, bool) {
	if artifactPath == "" {
		return hardhatRuntimeArtifact{}, false
	}
	path := filepath.FromSlash(artifactPath)
	// Starting from a project root is common for the IDE daemon. A relative
	// read can use that root directly after checking its current config marker.
	if _, err := os.Stat(contractCompilerConfigPath); err == nil && filepath.IsLocal(path) {
		path = filepath.Clean(path)
	} else {
		root, ok := repoRoot()
		if !ok {
			return hardhatRuntimeArtifact{}, false
		}
		path = filepath.Join(root, path)
	}
	payload, err := os.ReadFile(path)
	if err != nil {
		return hardhatRuntimeArtifact{}, false
	}
	// Only deployed bytecode is needed to execute the registered contract.
	// Keep the original payload available for decoding custom errors.
	var artifact struct {
		hardhatArtifactFile
		ABI      discardedHardhatABI          `json:"abi"`
		Bytecode discardedHardhatCreationCode `json:"bytecode"`
	}
	if err := json.Unmarshal(payload, &artifact); err != nil || artifact.DeployedBytecode == "" {
		return hardhatRuntimeArtifact{}, false
	}
	return hardhatRuntimeArtifact{bytecode: artifact.DeployedBytecode, payload: payload}, true
}

// customErrorSignature matches the revert selector to a unique ABI declaration.
// The ABI is decoded from the same artifact bytes used for execution.
func (artifact hardhatRuntimeArtifact) customErrorSignature(data string) string {
	const selectorEnd = len("0x") + 2*4
	const wordHexLength = 2 * 32
	if len(data) < selectorEnd || (len(data)-selectorEnd)%wordHexLength != 0 {
		return ""
	}
	selector := data[:selectorEnd]
	switch selector {
	case "0x00000000", "0xffffffff", "0x08c379a0", "0x4e487b71":
		return ""
	}
	var compiled struct {
		ABI []hardhatABIEntry `json:"abi"`
	}
	if json.Unmarshal(artifact.payload, &compiled) != nil {
		return ""
	}
	words := (len(data) - selectorEnd) / wordHexLength
	var match string
	for _, entry := range compiled.ABI {
		if entry.Type != "error" || entry.Name == "" || len(entry.Inputs) > words ||
			(len(entry.Inputs) == 0 && words != 0) {
			continue
		}
		signature := hardhatErrorSignature(entry)
		if signature == "" || "0x"+hex.EncodeToString(legacyKeccak256([]byte(signature))[:4]) != selector {
			continue
		}
		if match != "" && match != signature {
			return ""
		}
		match = signature
	}
	return match
}

func hardhatErrorSignature(entry hardhatABIEntry) string {
	var signature strings.Builder
	signature.WriteString(entry.Name)
	signature.WriteByte('(')
	for i, input := range entry.Inputs {
		if i > 0 {
			signature.WriteByte(',')
		}
		if !input.writeSelectorType(&signature) {
			return ""
		}
	}
	signature.WriteByte(')')
	return signature.String()
}

func hardhatBuildInfoSource(root, buildInfoID, sourceName string) (string, bool) {
	if buildInfoID == "" || sourceName == "" {
		return "", false
	}
	var payload []byte
	var err error
	if sourceName == migratedCounterSource {
		if !consensusBuildID.MatchString(buildInfoID) {
			return "", false
		}
		payload, err = readConfinedConsensusArtifact(root, "artifacts/build-info", "artifacts/build-info/"+buildInfoID+".json", consensusBuildInfoLimit)
	} else {
		payload, err = os.ReadFile(filepath.Join(root, "artifacts", "build-info", buildInfoID+".json"))
	}
	if err != nil {
		return "", false
	}
	var buildInfo hardhatBuildInfoFile
	if err := json.Unmarshal(payload, &buildInfo); err != nil || buildInfo.SolcVersion != contractCompilerVersion {
		return "", false
	}
	if sourceName == migratedCounterSource {
		var settings struct {
			EVMVersion string `json:"evmVersion"`
		}
		if err := json.Unmarshal(buildInfo.Input.Settings, &settings); err != nil || buildInfo.ID != buildInfoID || settings.EVMVersion != "shanghai" {
			return "", false
		}
	}
	for key, source := range buildInfo.Input.Sources {
		if key == sourceName || strings.TrimPrefix(key, "project/") == sourceName {
			return source.Content, source.Content != ""
		}
	}
	return "", false
}

func matchesCounterCompilerOutput(root string, artifact hardhatArtifactFile) bool {
	if artifact.InputSourceName != migratedCounterSource && artifact.InputSourceName != "project/"+migratedCounterSource {
		return false
	}
	relative := "artifacts/build-info/" + artifact.BuildInfoID + ".output.json"
	payload, err := readConfinedConsensusArtifact(root, "artifacts/build-info", relative, consensusBuildInfoLimit)
	if err != nil {
		return false
	}
	type bytecode struct {
		Object string `json:"object"`
	}
	type contract struct {
		ABI json.RawMessage `json:"abi"`
		EVM struct {
			Bytecode         bytecode `json:"bytecode"`
			DeployedBytecode bytecode `json:"deployedBytecode"`
		} `json:"evm"`
	}
	var info struct {
		ID     string `json:"id"`
		Output struct {
			Contracts map[string]map[string]contract `json:"contracts"`
		} `json:"output"`
	}
	if err := json.Unmarshal(payload, &info); err != nil || info.ID != artifact.BuildInfoID {
		return false
	}
	compiled, found := info.Output.Contracts[artifact.InputSourceName][artifact.ContractName]
	if !found || compiled.EVM.Bytecode.Object == "" || compiled.EVM.DeployedBytecode.Object == "" ||
		artifact.Bytecode != "0x"+compiled.EVM.Bytecode.Object || artifact.DeployedBytecode != "0x"+compiled.EVM.DeployedBytecode.Object {
		return false
	}
	var artifactABI, compiledABI bytes.Buffer
	return json.Compact(&artifactABI, artifact.ABI) == nil && json.Compact(&compiledABI, compiled.ABI) == nil &&
		bytes.Equal(artifactABI.Bytes(), compiledABI.Bytes())
}

func repoRoot() (string, bool) {
	dir, err := os.Getwd()
	if err != nil {
		return "", false
	}
	for {
		if _, err := os.Stat(filepath.Join(dir, contractCompilerConfigPath)); err == nil {
			return dir, true
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			return "", false
		}
		dir = parent
	}
}
