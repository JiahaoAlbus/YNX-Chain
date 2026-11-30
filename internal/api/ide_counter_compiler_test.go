package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"github.com/JiahaoAlbus/YNX-Chain/internal/chain"
)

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

func TestIDECompileAcceptsSolidityWhitespace(t *testing.T) {
	t.Chdir(t.TempDir())
	server := httptest.NewServer(NewServer(chain.NewDevnet(chain.DefaultNetworkConfig("devnet"))))
	defer server.Close()
	const body = "SpacingDemo { function get() public pure returns (uint256) { return 7; } }"
	for _, test := range []struct {
		name, source string
		status       int
		wantWarning  bool
	}{
		{"ordinary", "pragma solidity ^0.8.24; contract " + body, http.StatusOK, false},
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
	t.Run("deploy-still-requires-contract", func(t *testing.T) {
		for _, source := range []string{"interface Example {}", "library Example {}"} {
			result := preflightContract("Example", "pragma solidity ^0.8.24; "+source, false)
			if result.OK || !reflect.DeepEqual(result.Errors, []string{"source must contain a Solidity contract declaration"}) {
				t.Fatalf("deployment preflight accepted %q: %+v", source, result)
			}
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
