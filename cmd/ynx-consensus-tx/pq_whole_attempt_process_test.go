package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/internal/consensus"
	"github.com/JiahaoAlbus/YNX-Chain/internal/ynxauth"
	abci "github.com/cometbft/cometbft/abci/types"
	cmtjson "github.com/cometbft/cometbft/libs/json"
	rpctypes "github.com/cometbft/cometbft/rpc/core/types"
)

func TestWholeAttemptReserveAtomicallyPreservesWinner(t *testing.T) {
	directory := t.TempDir()
	root, err := os.OpenRoot(directory)
	if err != nil {
		t.Fatal(err)
	}
	defer root.Close()
	const name = "attempt.json"
	original := pqWholeAttempt{Schema: pqWholeAttemptSchema, BatchHash: "batch", ABCITransactionHash: "abci", NativeGenesisHash: "genesis", Status: "unknown"}
	type result struct {
		cause string
		err   error
	}
	results := make(chan result, 2)
	start := make(chan struct{})
	for _, cause := range []string{"first writer", "second writer"} {
		go func() {
			attempt := original
			attempt.Error = cause
			<-start
			results <- result{cause: cause, err: publishWholeAttempt(root, name, attempt)}
		}()
	}
	close(start)
	first, second := <-results, <-results
	if first.err != nil {
		first, second = second, first
	}
	if first.err != nil || !errors.Is(second.err, os.ErrExist) {
		t.Fatalf("competing reservations must have one winner: %v / %v", first.err, second.err)
	}
	saved, err := readWholeAttempt(root, name, original)
	if err != nil || saved.Status != "unknown" || saved.Error != first.cause {
		t.Fatalf("published record differs from the complete winner: %+v %v", saved, err)
	}
}

func TestWholeAttemptRemainsInOpenedDirectory(t *testing.T) {
	parent := t.TempDir()
	configured := filepath.Join(parent, "configured")
	original := filepath.Join(parent, "original")
	if err := os.Mkdir(configured, 0700); err != nil {
		t.Fatal(err)
	}
	root, err := os.OpenRoot(configured)
	if err != nil {
		t.Fatal(err)
	}
	defer root.Close()
	if err := os.Rename(configured, original); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(configured, 0700); err != nil {
		t.Fatal(err)
	}
	record := pqWholeAttempt{Schema: pqWholeAttemptSchema, Status: "unknown", Error: "fixture"}
	if err := publishWholeAttempt(root, "attempt.json", record); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(configured, "attempt.json")); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("attempt was written to the replacement directory")
	}
	if _, err := os.Stat(filepath.Join(original, "attempt.json")); err != nil {
		t.Fatal("attempt was not written to the opened directory", err)
	}
}

func TestWholeAttemptReadsLegacyOutcomeAndHoldsOrphanOutcome(t *testing.T) {
	wirePath := filepath.Join(t.TempDir(), "signed-whole.wire")
	if err := os.WriteFile(wirePath, signedWholeFixture(t, ynxauth.TransactionPurpose), 0600); err != nil {
		t.Fatal(err)
	}
	for _, orphan := range []bool{false, true} {
		dir := t.TempDir()
		original, _, path, err := originalWholeAttempt(wirePath, dir)
		if err != nil {
			t.Fatal(err)
		}
		saved := original
		saved.Status, saved.Error, saved.CheckTxCode = "checktx_accepted", "", new(uint32)
		if orphan {
			path = filepath.Join(dir, wholeAttemptOutcomeName(filepath.Base(path)))
			saved.AttemptID = "unbound-attempt"
		}
		record, err := json.Marshal(saved)
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, record, 0600); err != nil {
			t.Fatal(err)
		}
		var observation bytes.Buffer
		err = runSubmitPQWhole([]string{"-wire", wirePath, "-rpc", "http://127.0.0.1:1", "-attempt-dir", dir}, &observation, &bytes.Buffer{})
		if (err != nil) != orphan {
			t.Fatalf("unexpected existing attempt result: %v", err)
		}
		var observed pqWholeAttempt
		if err := json.Unmarshal(observation.Bytes(), &observed); err != nil {
			t.Fatal(err)
		}
		if orphan {
			if observed.Status != "unknown" || observed.CheckTxCode != nil || observed.AttemptID != "" ||
				observed.RecordBinding != "unverified" || observed.ABCITransactionHash != original.ABCITransactionHash {
				t.Fatalf("orphan record conferred an outcome: %+v", observed)
			}
		} else if observed.Status != saved.Status || observed.CheckTxCode == nil || *observed.CheckTxCode != 0 {
			t.Fatalf("intact legacy outcome changed: %+v", observed)
		}
		after, err := os.ReadFile(path)
		if err != nil || !bytes.Equal(after, record) {
			t.Fatal("reading an existing attempt changed the record")
		}
	}
}

func wholeAttemptTestBinary(t *testing.T) string {
	t.Helper()
	binary := os.Getenv("YNX_CONSENSUS_TX_STARTUP_TEST_BINARY")
	if binary == "" {
		binary = filepath.Join(t.TempDir(), "ynx-consensus-tx")
		ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
		defer cancel()
		build := exec.CommandContext(ctx, "go", "build", "-mod=readonly", "-p", "1", "-o", binary, ".")
		if output, err := build.CombinedOutput(); err != nil {
			t.Fatalf("build transaction CLI: %v\n%s", err, output)
		}
	}
	return binary
}

func TestWholeAttemptNormalCLIReadWithUnavailableRecord(t *testing.T) {
	binary := wholeAttemptTestBinary(t)
	parent := t.TempDir()
	wirePath := filepath.Join(parent, "signed-whole.wire")
	wire := signedWholeFixture(t, ynxauth.TransactionPurpose)
	if err := os.WriteFile(wirePath, wire, 0600); err != nil {
		t.Fatal(err)
	}
	directory := filepath.Join(parent, "original-attempt")
	if err := os.Mkdir(directory, 0700); err != nil {
		t.Fatal(err)
	}
	original, _, recordPath, err := originalWholeAttempt(wirePath, directory)
	if err != nil {
		t.Fatal(err)
	}
	bound := original
	bound.AttemptID = "original-test-attempt"
	record, err := json.Marshal(bound)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(recordPath, record, 0600); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	read := func(phase, cause string) []byte {
		t.Helper()
		command := exec.CommandContext(ctx, binary, "read-pq-whole-attempt", "-wire", wirePath, "-attempt-dir", directory)
		var diagnostics bytes.Buffer
		command.Stderr = &diagnostics
		output, err := command.Output()
		var observed pqWholeAttempt
		if decodeErr := json.Unmarshal(output, &observed); decodeErr != nil {
			t.Fatalf("%s lost the original UNKNOWN receipt: stdout=%q stderr=%q error=%v", phase, output, diagnostics.String(), err)
		}
		if observed.Schema != original.Schema || observed.BatchHash != original.BatchHash ||
			observed.ABCITransactionHash != original.ABCITransactionHash || observed.NativeGenesisHash != original.NativeGenesisHash ||
			observed.Status != "unknown" || observed.CheckTxCode != nil || observed.CheckTxLog != "" {
			t.Fatalf("%s changed the original identity or invented a CheckTx result: %s", phase, output)
		}
		if cause == "" {
			if err != nil || observed != bound {
				t.Fatalf("%s changed the bound record: %s %v", phase, output, err)
			}
		} else {
			var exit *exec.ExitError
			if !errors.As(err, &exit) || exit.ExitCode() != 1 || !strings.Contains(diagnostics.String(), cause) ||
				observed.RecordBinding != "unverified" || observed.AttemptID != "" || !strings.Contains(observed.Error, cause) {
				t.Fatalf("%s did not retain the original unresolved observation and first cause: %s %q %v",
					phase, output, diagnostics.String(), err)
			}
		}
		t.Logf("offline Whole receipt %s: %s", phase, bytes.TrimSpace(output))
		return output
	}

	before := read("connected", "")
	unavailable := filepath.Join(parent, "disconnected-attempt")
	if err := os.Rename(directory, unavailable); err != nil {
		t.Fatal(err)
	}
	read("directory-unavailable", "open original Whole attempt directory")
	if err := os.Mkdir(directory, 0700); err != nil {
		t.Fatal(err)
	}
	read("record-unavailable", "read original Whole attempt record")
	if entries, err := os.ReadDir(directory); err != nil || len(entries) != 0 {
		t.Fatalf("read populated the empty attempt directory: %v %v", entries, err)
	}
	if err := os.Remove(directory); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(unavailable, directory); err != nil {
		t.Fatal(err)
	}
	if after := read("reconnected", ""); !bytes.Equal(before, after) {
		t.Fatal("reconnecting changed the bound observation")
	}
	for path, expected := range map[string][]byte{wirePath: wire, recordPath: record} {
		actual, err := os.ReadFile(path)
		if err != nil || !bytes.Equal(actual, expected) {
			t.Fatalf("recovery changed an original file: %v", err)
		}
	}
}

func TestWholeAttemptNormalCLIRecoversAfterProcessInterruption(t *testing.T) {
	binary := wholeAttemptTestBinary(t)
	wirePath := filepath.Join(t.TempDir(), "signed-whole.wire")
	if err := os.WriteFile(wirePath, signedWholeFixture(t, ynxauth.TransactionPurpose), 0600); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"legacy-truncated", "interrupted-checktx", "outcome-write-conflict"} {
		t.Run(name, func(t *testing.T) {
			dir := t.TempDir()
			original, payload, attemptPath, err := originalWholeAttempt(wirePath, dir)
			if err != nil {
				t.Fatal(err)
			}
			const truncatedRecord = `{"schema":"ynx-consensus-pq-whole-attempt/v1",`
			outcomePath := filepath.Join(dir, wholeAttemptOutcomeName(filepath.Base(attemptPath)))
			ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
			defer cancel()
			var queries, broadcasts atomic.Int32
			received, release := make(chan struct{}), make(chan struct{})
			identity, err := json.Marshal(consensus.PQWalletIdentityView{
				Version: consensus.PQWalletIdentityVersion, Source: "configured-abci-bootstrap", RecordsView: "committed", HashAlgorithm: "sha256",
				NativeChainID: 6423, NativeGenesisHash: original.NativeGenesisHash, CometChainID: "ynx_6423-1",
				CometGenesisSHA256: strings.Repeat("01", 32), MigrationStateHash: strings.Repeat("02", 32),
				MigrationHeight: 1, InitialHeight: 2, CurrentStateHeight: 20, CurrentStateAppHash: strings.Repeat("03", 32),
			})
			if err != nil {
				t.Fatal(err)
			}
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				var request struct {
					ID     json.RawMessage
					Method string
					Params struct {
						Path string
						Tx   []byte
					}
				}
				if err := json.NewDecoder(r.Body).Decode(&request); err != nil {
					t.Error(err)
					return
				}
				switch request.Method {
				case "abci_query":
					queries.Add(1)
					if request.Params.Path != consensus.PQWalletIdentityPath {
						t.Errorf("unexpected identity path %q", request.Params.Path)
					}
					raw, err := cmtjson.Marshal(rpctypes.ResultABCIQuery{Response: abci.ResponseQuery{Height: 20, Value: identity}})
					if err != nil {
						t.Error(err)
						return
					}
					_ = json.NewEncoder(w).Encode(map[string]any{"jsonrpc": "2.0", "id": request.ID, "result": json.RawMessage(raw)})
				case "broadcast_tx_sync":
					if broadcasts.Add(1) != 1 {
						t.Error("original was sent more than once")
						return
					}
					if !bytes.Equal(request.Params.Tx, payload) {
						t.Error("CLI changed the signed original")
					}
					if name == "outcome-write-conflict" {
						if err := os.WriteFile(outcomePath, []byte(truncatedRecord), 0600); err != nil {
							t.Error(err)
						}
						http.Error(w, "CheckTx response unavailable", http.StatusBadGateway)
						return
					}
					close(received)
					select {
					case <-r.Context().Done():
					case <-release:
					}
				default:
					t.Errorf("unexpected RPC method %q", request.Method)
				}
			}))
			defer server.Close()
			defer close(release)
			submitArgs := []string{"submit-pq-whole", "-wire", wirePath, "-rpc", server.URL, "-attempt-dir", dir}
			switch name {
			case "legacy-truncated":
				if err := os.WriteFile(attemptPath, []byte(truncatedRecord), 0600); err != nil {
					t.Fatal(err)
				}
			case "outcome-write-conflict":
				submit := exec.CommandContext(ctx, binary, submitArgs...)
				var diagnostics bytes.Buffer
				submit.Stderr = &diagnostics
				output, err := submit.Output()
				var exit *exec.ExitError
				if !errors.As(err, &exit) || exit.ExitCode() != 1 {
					t.Fatalf("unretained CheckTx outcome did not fail: %v", err)
				}
				var observed pqWholeAttempt
				if err := json.Unmarshal(output, &observed); err != nil || observed.Status != "unknown" ||
					observed.BatchHash != original.BatchHash || observed.ABCITransactionHash != original.ABCITransactionHash ||
					observed.NativeGenesisHash != original.NativeGenesisHash || observed.CheckTxCode != nil ||
					observed.CheckTxLog != "" || observed.RecordBinding != "unverified" || observed.AttemptID != "" {
					t.Fatalf("failed outcome write did not report the original UNKNOWN: stdout=%q stderr=%q", output, diagnostics.String())
				}
				for _, cause := range []string{"Status: 502 Bad Gateway", "could not retain CheckTx outcome"} {
					if !strings.Contains(observed.Error, cause) || !strings.Contains(diagnostics.String(), cause) {
						t.Fatalf("failed outcome write lost %q: %+v stderr=%q", cause, observed, diagnostics.String())
					}
				}
			default:
				submit := exec.CommandContext(ctx, binary, submitArgs...)
				if err := submit.Start(); err != nil {
					t.Fatal(err)
				}
				defer submit.Process.Kill()
				finished := make(chan error, 1)
				go func() { finished <- submit.Wait() }()
				select {
				case <-received:
				case err := <-finished:
					t.Fatalf("CLI exited before sending its test request: %v", err)
				case <-ctx.Done():
					t.Fatal("timed out waiting for the original test request")
				}
				if err := submit.Process.Kill(); err != nil {
					t.Fatal(err)
				}
				if err := <-finished; err == nil {
					t.Fatal("interrupted process unexpectedly succeeded")
				}
			}
			originalRecord, err := os.ReadFile(attemptPath)
			if err != nil {
				t.Fatal(err)
			}
			recover := exec.CommandContext(ctx, binary, "read-pq-whole-attempt", "-wire", wirePath, "-attempt-dir", dir)
			output, err := recover.Output()
			if err != nil {
				t.Fatalf("recover original attempt offline: %v", err)
			}
			var observed pqWholeAttempt
			if err := json.Unmarshal(output, &observed); err != nil || observed.Status != "unknown" || observed.CheckTxCode != nil ||
				observed.BatchHash != original.BatchHash || observed.ABCITransactionHash != original.ABCITransactionHash {
				t.Fatalf("offline recovery lost original unknown: %+v %v", observed, err)
			}
			if name != "interrupted-checktx" && (observed.RecordBinding != "unverified" || observed.AttemptID != "" ||
				!strings.Contains(observed.Error, "unexpected end of JSON input")) {
				t.Fatalf("stored truncation cause or unverified binding was lost: %+v", observed)
			}
			if name == "interrupted-checktx" && (observed.RecordBinding != "" || observed.AttemptID == "") {
				t.Fatalf("interrupted original lost its complete initial record: %+v", observed)
			}
			repeated, err := exec.CommandContext(ctx, binary, submitArgs...).Output()
			var exit *exec.ExitError
			if !errors.As(err, &exit) || exit.ExitCode() != 1 || !bytes.Equal(output, repeated) {
				t.Fatalf("reopened submit did not return the same unresolved record: %v", err)
			}
			wantCalls := int32(1)
			if name == "legacy-truncated" {
				wantCalls = 0
			}
			if broadcasts.Load() != wantCalls || queries.Load() != wantCalls {
				t.Fatalf("recovery made unexpected requests: identities=%d submissions=%d", queries.Load(), broadcasts.Load())
			}
			after, err := os.ReadFile(attemptPath)
			if err != nil || !bytes.Equal(originalRecord, after) {
				t.Fatalf("recovery changed the saved attempt bytes: %v", err)
			}
			if name == "outcome-write-conflict" {
				after, err := os.ReadFile(outcomePath)
				if err != nil || string(after) != truncatedRecord {
					t.Fatalf("recovery changed the conflicting outcome bytes: %v", err)
				}
			}
			t.Logf("original status=unknown identities=%d test submissions=%d unchanged record", queries.Load(), broadcasts.Load())
		})
	}
}
