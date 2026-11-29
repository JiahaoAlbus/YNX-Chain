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
	"sync"
	"syscall"
	"testing"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/internal/chain"
	cmtconfig "github.com/cometbft/cometbft/config"
	rpchttp "github.com/cometbft/cometbft/rpc/client/http"
)

func startLoopbackCometProcess(t *testing.T, ctx context.Context, binary string, args []string, rpc *rpchttp.HTTP) func() {
	t.Helper()
	logFile, err := os.CreateTemp(t.TempDir(), "comet-*.log")
	if err != nil {
		t.Fatal(err)
	}
	command := exec.CommandContext(ctx, binary, args...)
	command.Env = []string{} // Only the explicit test home and config apply.
	command.Stdout, command.Stderr = logFile, logFile
	err = command.Start()
	_ = logFile.Close()
	if err != nil {
		t.Fatal(err)
	}
	done := make(chan struct{})
	var exitErr error
	go func() {
		exitErr = command.Wait()
		close(done)
	}()
	readLog := func() []byte {
		raw, _ := os.ReadFile(logFile.Name())
		return raw
	}
	var once sync.Once
	stop := func() {
		t.Helper()
		once.Do(func() {
			if err := command.Process.Signal(syscall.SIGTERM); err != nil && !errors.Is(err, os.ErrProcessDone) {
				t.Errorf("stop ynx-comet: %v", err)
				_ = command.Process.Kill()
			}
			<-done
			if exitErr != nil {
				t.Errorf("ynx-comet exit: %v\n%s", exitErr, readLog())
			} else {
				t.Logf("normal ynx-comet pid=%d exited cleanly", command.Process.Pid)
			}
		})
	}
	t.Cleanup(stop)
	for {
		probe, cancel := context.WithTimeout(ctx, 500*time.Millisecond)
		_, err := rpc.Status(probe)
		cancel()
		if err == nil {
			return stop
		}
		select {
		case <-done:
			t.Fatalf("ynx-comet exited during normal startup: %v\n%s", exitErr, readLog())
		case <-ctx.Done():
			t.Fatalf("normal startup did not open loopback RPC: %v\n%s", err, readLog())
		case <-time.After(30 * time.Millisecond):
		}
	}
}

func TestBootstrapCometProcessCommitsAndColdRestarts(t *testing.T) {
	binary := os.Getenv("YNX_COMET_STARTUP_TEST_BINARY")
	if binary == "" {
		binary = filepath.Join(t.TempDir(), "ynx-comet")
		ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
		defer cancel()
		build := exec.CommandContext(ctx, "go", "build", "-mod=readonly", "-p", "1", "-o", binary, ".")
		if raw, err := build.CombinedOutput(); err != nil {
			t.Fatalf("build normal ynx-comet: %v\n%s", err, raw)
		}
	}
	f := newCometJournalFixture(t)
	if len(f.doc.Validators) != 1 {
		t.Fatal("expected one isolated test validator")
	}
	const layout = "block-journal"
	config, options := bootstrapStartupFixtureWithHRS(t, f, layout, false)
	reserved, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	config.RPC.ListenAddress = "tcp://" + reserved.Addr().String()
	if err := reserved.Close(); err != nil {
		t.Fatal(err)
	}
	config.P2P.ListenAddress = "tcp://127.0.0.1:0"
	config.P2P.PersistentPeers, config.P2P.Seeds = "", ""
	config.Consensus.CreateEmptyBlocks = false
	config.Consensus.TimeoutCommit = 100 * time.Millisecond
	config.LogLevel = "error"
	cmtconfig.WriteConfigFile(filepath.Join(config.RootDir, "config", "config.toml"), config)
	client, err := rpchttp.New(config.RPC.ListenAddress, "/websocket")
	if err != nil {
		t.Fatal(err)
	}
	args := []string{"start", "--home", config.RootDir, "--migration-state", options.migration,
		"--abci-state", options.state, "--abci-state-layout", layout,
		"--consensus-genesis-sha256", options.genesisHash, "--original-genesis-hash", options.originalGenesisHash,
		"--bound-migration-state-hash", options.migrationHash}
	ctx, cancel := context.WithTimeout(context.Background(), 35*time.Second)
	t.Cleanup(cancel)
	stop := startLoopbackCometProcess(t, ctx, binary, args, client)
	// Submit this fixture exactly once. Connection failure leaves the attempt
	// unresolved and fails the control without replaying the transaction.
	accepted, err := client.BroadcastTxSync(ctx, f.transfer)
	if err != nil {
		t.Fatalf("single submit outcome unresolved: %v", err)
	}
	if accepted.Code != 0 {
		t.Fatalf("normal CheckTx rejected the fixture: %d %s", accepted.Code, accepted.Log)
	}

	var included int64
	var applicationHeight int64
	var blockHash, appHash []byte
	for ctx.Err() == nil {
		info, err := client.ABCIInfo(ctx)
		if err != nil {
			t.Fatal(err)
		}
		for height := f.doc.InitialHeight; included == 0 && height <= info.Response.LastBlockHeight; height++ {
			block, err := client.Block(ctx, &height)
			if err != nil {
				t.Fatalf("read committed local block %d: %v", height, err)
			}
			for _, tx := range block.Block.Txs {
				if bytes.Equal(tx, f.transfer) {
					included = height
					blockHash = bytes.Clone(block.BlockID.Hash)
					break
				}
			}
		}
		// The original empty successor binds the updated app hash. With empty
		// blocks disabled, the local node then waits for more transactions.
		if included > 0 && info.Response.LastBlockHeight >= included+1 {
			applicationHeight, appHash = info.Response.LastBlockHeight, bytes.Clone(info.Response.LastBlockAppHash)
			break
		}
		select {
		case <-ctx.Done():
		case <-time.After(25 * time.Millisecond):
		}
	}
	if included == 0 || applicationHeight == 0 || len(blockHash) != 32 || len(appHash) != 32 {
		t.Fatalf("local transaction or app checkpoint did not become observable: included=%d application=%d", included, applicationHeight)
	}
	accountPath := "/accounts/" + f.owner
	readOwner := func() []byte {
		t.Helper()
		result, err := client.ABCIQuery(ctx, accountPath, nil)
		if err != nil || result.Response.Code != 0 {
			t.Fatalf("read local account: %v", err)
		}
		var account chain.Account
		if err := json.Unmarshal(result.Response.Value, &account); err != nil || account.Nonce != 1 || account.Balance != 992 {
			t.Fatalf("unexpected local account nonce=%d balance=%d: %v", account.Nonce, account.Balance, err)
		}
		return result.Response.Value
	}
	ownerBytes := readOwner()
	stop()
	committed, err := os.ReadFile(options.state)
	if err != nil || len(committed) == 0 {
		t.Fatalf("read committed block journal: %v", err)
	}
	stopCold := startLoopbackCometProcess(t, ctx, binary, args, client)
	cold, err := client.ABCIInfo(ctx)
	if err != nil || cold.Response.LastBlockHeight != applicationHeight || !bytes.Equal(cold.Response.LastBlockAppHash, appHash) {
		t.Fatalf("cold process changed application height or AppHash: %+v %v", cold, err)
	}
	if !bytes.Equal(ownerBytes, readOwner()) {
		t.Fatal("cold process changed the original account readback")
	}
	coldBlock, err := client.Block(ctx, &included)
	if err != nil || !bytes.Equal(coldBlock.BlockID.Hash, blockHash) {
		t.Fatalf("cold process changed the block that included the original transaction: %v", err)
	}
	stopCold()
	after, err := os.ReadFile(options.state)
	if err != nil || !bytes.Equal(committed, after) {
		t.Fatalf("cold startup changed the original block journal: %v", err)
	}
	t.Logf("single-node loopback transaction height=%d blockHash=%x applicationHeight=%d AppHash=%x", included, blockHash, applicationHeight, appHash)
}
