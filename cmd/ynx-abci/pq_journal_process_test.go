//go:build unix

package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/internal/chain"
	"github.com/JiahaoAlbus/YNX-Chain/internal/consensus"
	abciclient "github.com/cometbft/cometbft/abci/client"
	abci "github.com/cometbft/cometbft/abci/types"
)

func startJournalABCIProcess(t *testing.T, binary, socket string, args []string) (abciclient.Client, func()) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	t.Cleanup(cancel)
	logFile, err := os.CreateTemp(t.TempDir(), "process-*.log")
	if err != nil {
		t.Fatal(err)
	}
	cmd := exec.CommandContext(ctx, binary, args...)
	cmd.Stdout, cmd.Stderr = logFile, logFile
	err = cmd.Start()
	_ = logFile.Close()
	if err != nil {
		t.Fatal(err)
	}
	done := make(chan struct{})
	var result error
	go func() {
		result = cmd.Wait()
		close(done)
	}()
	readLog := func() string {
		raw, _ := os.ReadFile(logFile.Name())
		return string(raw)
	}
	var once sync.Once
	stop := func() {
		t.Helper()
		once.Do(func() {
			if err := cmd.Process.Signal(syscall.SIGTERM); err != nil && !errors.Is(err, os.ErrProcessDone) {
				t.Errorf("signal ABCI process: %v", err)
				cancel()
			}
			<-done
			log := readLog()
			if result != nil {
				t.Errorf("ABCI process exit: %v\n%s", result, log)
			} else {
				t.Logf("ynx-abci pid=%d exited cleanly\n%s", cmd.Process.Pid, log)
			}
		})
	}
	t.Cleanup(stop)
	ticker := time.NewTicker(20 * time.Millisecond)
	defer ticker.Stop()
	for {
		select {
		case <-done:
			t.Fatalf("ABCI exited before readiness: %v\n%s", result, readLog())
		case <-ctx.Done():
			t.Fatalf("ABCI socket did not become ready: %v\n%s", ctx.Err(), readLog())
		case <-ticker.C:
			conn, err := net.DialTimeout("unix", socket, 50*time.Millisecond)
			if err != nil {
				continue
			}
			_ = conn.Close()
			client := abciclient.NewSocketClient("unix://"+socket, true)
			if err := client.Start(); err != nil {
				t.Fatalf("start ABCI client: %v\n%s", err, readLog())
			}
			t.Cleanup(func() { _ = client.Stop() })
			return client, stop
		}
	}
}

func queryJournalABCI(t *testing.T, ctx context.Context, client abciclient.Client, path string) []byte {
	t.Helper()
	response, err := client.Query(ctx, &abci.RequestQuery{Path: path})
	if err != nil {
		t.Fatalf("query %s over ABCI: %v", path, err)
	}
	if response.Code != 0 {
		t.Fatalf("query %s over ABCI: code %d: %s", path, response.Code, response.Log)
	}
	return response.Value
}

func TestPQJournalABCIProcessCommittedAndPendingRecovery(t *testing.T) {
	binary := os.Getenv("YNX_ABCI_STARTUP_TEST_BINARY")
	if binary == "" {
		binary = filepath.Join(t.TempDir(), "ynx-abci")
		ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
		defer cancel()
		build := exec.CommandContext(ctx, "go", "build", "-mod=readonly", "-p", "1", "-o", binary, ".")
		if raw, err := build.CombinedOutput(); err != nil {
			t.Fatalf("build normal ynx-abci command: %v\n%s", err, raw)
		}
	}
	sockets, err := os.MkdirTemp("", "ynx-abci-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Remove(sockets) })
	f := newPQJournalStartupFixture(t)
	for _, layout := range []string{"snapshot-journal", "block-journal"} {
		t.Run(layout, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(context.Background(), 25*time.Second)
			defer cancel()
			path := filepath.Join(t.TempDir(), "chain.state")
			socket := filepath.Join(sockets, layout[:1]+".sock")
			args := []string{
				"-listen", "unix://" + socket, "-transport", "socket",
				"-migration-state", f.migrationPath, "-state", path, "-state-layout", layout,
				"-consensus-genesis", f.genesisPath, "-original-genesis-hash", f.pins.OriginalGenesisHash,
				"-bound-migration-state-hash", f.pins.MigrationStateHash, "-consensus-genesis-sha256", f.pins.CometGenesisSHA256,
			}
			client, stop := startJournalABCIProcess(t, binary, socket, args)
			f.init(t, client)
			check, err := client.CheckTx(ctx, &abci.RequestCheckTx{Tx: f.transfer})
			if err != nil || check.Code != 0 {
				t.Fatalf("normal socket CheckTx: %+v %v", check, err)
			}
			height := f.doc.InitialHeight
			txs := append(append([][]byte{}, f.registrations...), f.transfer, f.transfer)
			result, err := client.FinalizeBlock(ctx, &abci.RequestFinalizeBlock{
				Height: height, Time: f.doc.GenesisTime.Add(time.Second), NextValidatorsHash: f.validatorHash, Txs: txs,
			})
			if err != nil || len(result.TxResults) != len(txs) || len(result.AppHash) == 0 {
				t.Fatalf("normal socket FinalizeBlock: %+v %v", result, err)
			}
			for i, execution := range result.TxResults {
				want := uint32(0)
				if i == len(txs)-1 {
					want = consensus.CodeInvalidNonce
				}
				if execution.Code != want {
					t.Fatalf("transaction %d code = %d, want %d: %s", i, execution.Code, want, execution.Log)
				}
			}
			if _, err := client.Commit(ctx, &abci.RequestCommit{}); err != nil {
				t.Fatal(err)
			}
			accountPath := "/accounts/" + f.owner
			accountBefore := queryJournalABCI(t, ctx, client, accountPath)
			registryBefore := queryJournalABCI(t, ctx, client, "/validator-registry")
			committed, err := os.ReadFile(path)
			if err != nil {
				t.Fatal(err)
			}
			if _, err := client.FinalizeBlock(ctx, &abci.RequestFinalizeBlock{
				Height: height + 1, Time: f.doc.GenesisTime.Add(2 * time.Second), NextValidatorsHash: f.validatorHash,
			}); err != nil {
				t.Fatalf("create successor candidate: %v", err)
			}
			_ = client.Stop()
			stop()

			// Check the original state through the real CLI's failure path before reopening.
			wrongPin := "0" + f.pins.CometGenesisSHA256[1:]
			if wrongPin == f.pins.CometGenesisSHA256 {
				wrongPin = "1" + f.pins.CometGenesisSHA256[1:]
			}
			badArgs := append([]string(nil), args...)
			badArgs[len(badArgs)-1] = wrongPin
			denied, err := exec.CommandContext(ctx, binary, badArgs...).CombinedOutput()
			var exit *exec.ExitError
			if !errors.As(err, &exit) || exit.ExitCode() != 1 || !strings.Contains(string(denied), "validate operator-pinned consensus bootstrap") {
				t.Fatalf("wrong independent pin did not refuse normal startup: %v\n%s", err, denied)
			}
			t.Logf("incorrect genesis pin refused: %s", strings.TrimSpace(string(denied)))
			current, err := os.ReadFile(path)
			if err != nil || !bytes.Equal(committed, current) {
				t.Fatalf("pending shutdown or pin refusal changed persisted state: %v", err)
			}

			cold, stopCold := startJournalABCIProcess(t, binary, socket, args)
			info, err := cold.Info(ctx, &abci.RequestInfo{})
			if err != nil || info.LastBlockHeight != height || !bytes.Equal(info.LastBlockAppHash, result.AppHash) {
				t.Fatalf("cold process changed committed height or AppHash: %+v %v", info, err)
			}
			account := queryJournalABCI(t, ctx, cold, accountPath)
			var owner chain.Account
			if !bytes.Equal(accountBefore, account) || json.Unmarshal(account, &owner) != nil || owner.Nonce != 1 || owner.Balance != 992 {
				t.Fatalf("cold process changed committed account readback: balance=%d nonce=%d", owner.Balance, owner.Nonce)
			}
			registry := queryJournalABCI(t, ctx, cold, "/validator-registry")
			var registryState consensus.ValidatorRegistryState
			if !bytes.Equal(registryBefore, registry) || json.Unmarshal(registry, &registryState) != nil || len(registryState.Events) != len(f.registrations) {
				t.Fatal("cold process changed committed PQ registry")
			}
			_ = cold.Stop()
			stopCold()
			t.Logf("committed height=%d AppHash=%x PQ registry events=%d", height, result.AppHash, len(registryState.Events))
		})
	}
}
