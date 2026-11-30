package consensus

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/internal/chain"
	abci "github.com/cometbft/cometbft/abci/types"
)

func TestFeeHistoryPageKeepsCommittedHeightDuringWrites(t *testing.T) {
	key := deterministicPrivateKey(85)
	payer := mustNativeAddress(t, key)
	recipient := mustNativeAddress(t, deterministicPrivateKey(86))
	devnet := chain.NewDevnet(chain.DefaultNetworkConfig("testnet"))
	if _, err := devnet.Faucet(payer, 1_000); err != nil {
		t.Fatal(err)
	}
	devnet.ProduceBlock()
	migration, err := devnet.ExportConsensusMigrationState()
	if err != nil {
		t.Fatal(err)
	}
	baseHeight := int64(migration.Height)
	path := filepath.Join(t.TempDir(), "state.json")
	app, err := NewPersistentApplication(migration, path)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := app.InitChain(t.Context(), &abci.RequestInitChain{ChainId: "ynx_6423-1", InitialHeight: baseHeight + 1}); err != nil {
		t.Fatal(err)
	}
	sign := func(nonce int64) []byte {
		t.Helper()
		tx, err := NewSignedTransfer(key, migration.Network.ChainID, recipient, 2, uint64(nonce))
		if err != nil {
			t.Fatal(err)
		}
		wire, err := EncodeSignedTransaction(tx)
		if err != nil {
			t.Fatal(err)
		}
		return wire
	}
	first := sign(1)
	firstFee := newCurrentFeeEvent(SignedTransactionHash(first), SignedTransactionType, payer, app.feeRecipient, SignedTransactionFeeYNXT, baseHeight+1, time.Unix(101, 0))
	detail := &abci.RequestQuery{Path: "/economics/fees/ " + firstFee.ID + " "}
	queries := []*abci.RequestQuery{
		{Path: "/economics/fees"},
		{Path: "/economics/fees", Data: []byte(`{"payer":"` + payer + `","limit":2,"cursor":true}`)},
		detail,
	}
	check := func(ctx context.Context, app *Application, req *abci.RequestQuery) (*abci.ResponseQuery, error) {
		response, err := app.Query(ctx, req)
		if err != nil {
			return nil, err
		}
		if req == detail {
			if response.Height == baseHeight {
				if response.Code == 1 && response.Log == "Fee event not found" && len(response.Key) == 0 && len(response.Value) == 0 {
					return response, nil
				}
				return nil, fmt.Errorf("uncommitted detail visible at height %d: %+v", response.Height, response)
			}
			var event BFTFeeEvent
			if response.Height < baseHeight || response.Code != 0 || string(response.Key) != firstFee.ID ||
				json.Unmarshal(response.Value, &event) != nil || event != firstFee {
				return nil, fmt.Errorf("wrong detail at height %d: %+v", response.Height, response)
			}
			return response, nil
		}
		if response.Code != 0 {
			return nil, fmt.Errorf("fee read rejected at height %d: %s", response.Height, response.Log)
		}
		commits := int(response.Height - baseHeight)
		var page FeeHistoryPage
		if len(req.Data) == 0 {
			if err := json.Unmarshal(response.Value, &page.Events); err != nil {
				return nil, err
			}
			page.Matched, page.Total = len(page.Events), len(page.Events)
		} else if err := json.Unmarshal(response.Value, &page); err != nil {
			return nil, err
		}
		if commits < 0 || page.Total != commits || page.Matched != commits ||
			(len(req.Data) != 0 && len(page.Events) != min(2, commits)) {
			return nil, fmt.Errorf("height %d returned fee coverage %d/%d", response.Height, page.Matched, page.Total)
		}
		for i, event := range page.Events {
			wantHeight := response.Height - int64(len(page.Events)-1-i)
			if event.BlockHeight != wantHeight || event.Payer != payer {
				return nil, fmt.Errorf("height %d returned a mismatched fee at height %d", response.Height, event.BlockHeight)
			}
		}
		return response, nil
	}
	stop := make(chan struct{})
	ready := make(chan struct{}, len(queries))
	var readers sync.WaitGroup
	for _, req := range queries {
		readers.Go(func() {
			_, err := check(t.Context(), app, req)
			ready <- struct{}{}
			for err == nil {
				select {
				case <-stop:
					return
				default:
					_, err = check(t.Context(), app, req)
				}
			}
			t.Error(err)
		})
	}
	defer func() {
		close(stop)
		readers.Wait()
	}()
	for range queries {
		<-ready
	}
	for i := int64(1); i <= 6; i++ {
		wire := first
		if i > 1 {
			wire = sign(i)
		}
		height := baseHeight + i
		block, err := app.FinalizeBlock(t.Context(), &abci.RequestFinalizeBlock{
			Height: height, Time: time.Unix(100+i, 0), Txs: [][]byte{wire},
		})
		if err != nil || len(block.TxResults) != 1 || block.TxResults[0].Code != 0 {
			t.Fatalf("fixture finalization: %v (%v)", block, err)
		}
		if response, err := check(t.Context(), app, queries[1]); err != nil || response.Height != height-1 {
			t.Fatalf("pending fees became visible: %v (%v)", response, err)
		}
		if i == 1 {
			if response, err := check(t.Context(), app, detail); err != nil || response.Height != baseHeight {
				t.Fatalf("pending fee detail became visible: %v (%v)", response, err)
			}
			blocker := filepath.Join(t.TempDir(), "regular-file")
			if err := os.WriteFile(blocker, nil, 0o600); err != nil {
				t.Fatal(err)
			}
			app.mu.Lock()
			app.statePath = filepath.Join(blocker, "state.json")
			app.mu.Unlock()
			if _, err := app.Commit(t.Context(), &abci.RequestCommit{}); err == nil {
				t.Fatal("fixture commit unexpectedly wrote through a regular file")
			}
			app.mu.Lock()
			app.statePath = path
			app.mu.Unlock()
			if response, err := check(t.Context(), app, queries[0]); err != nil || response.Height != height-1 {
				t.Fatalf("failed commit exposed fees: %v (%v)", response, err)
			}
			if response, err := check(t.Context(), app, detail); err != nil || response.Height != baseHeight {
				t.Fatalf("failed commit exposed fee detail: %v (%v)", response, err)
			}
		}
		if _, err := app.Commit(t.Context(), &abci.RequestCommit{}); err != nil {
			t.Fatal(err)
		}
	}
	recovered, err := NewPersistentApplication(migration, path)
	if err != nil {
		t.Fatal(err)
	}
	canceled, cancel := context.WithCancel(t.Context())
	cancel()
	for i, req := range queries {
		live, err := check(t.Context(), app, req)
		if err != nil {
			t.Fatal(err)
		}
		cold, err := check(canceled, recovered, req)
		if err != nil || live.Height != cold.Height || !bytes.Equal(live.Value, cold.Value) {
			t.Fatalf("cold or canceled read changed the reply: %v", err)
		}
		t.Logf("mode=%d height=%d body=%x", i, live.Height, sha256.Sum256(live.Value))
		live.Value[0] ^= 1
		again, err := check(t.Context(), app, req)
		if err != nil || !bytes.Equal(again.Value, cold.Value) {
			t.Fatalf("editing a returned response changed committed fees: %v", err)
		}
	}
}
