package consensus

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/internal/chain"
	"github.com/JiahaoAlbus/YNX-Chain/internal/ynxauth"
	abci "github.com/cometbft/cometbft/abci/types"
)

func BenchmarkCommittedPQContractExecutionObservation(b *testing.B) {
	ctx := context.Background()
	const address = "0x1111111111111111111111111111111111111111"
	word := fmt.Sprintf("0x%064x", 7)
	artifact := chain.ContractArtifact{
		Address: address, Name: ynxauth.ContractCounterName, Deployer: address,
		SourceHash: strings.Repeat("2", 64), DeployedBytecodeHash: strings.Repeat("3", 64),
		CompilerConfigHash: strings.Repeat("4", 64),
	}
	for _, size := range []int{0, 16384} {
		b.Run(fmt.Sprint(size), func(b *testing.B) {
			history := make([]PQCommittedAuthorization, size)
			for i := range history {
				history[i].Transaction.To = "0x2222222222222222222222222222222222222222"
			}
			app := &Application{committed: CommittedState{
				Height: 5, Initialized: true, AppHash: strings.Repeat("5", 64),
				AccountPolicy: &ynxauth.State{EnableAt: 1}, PQHistory: history,
				LegacyContracts: &LegacyContracts{Contracts: map[string]chain.ContractArtifact{address: artifact}},
				Contracts: []BFTContract{{Address: address, Name: artifact.Name, Deployer: address,
					SourceHash: artifact.SourceHash, DeployedBytecodeHash: artifact.DeployedBytecodeHash,
					RuntimeStorage: map[string]string{fmt.Sprintf("0x%064x", 0): word}}},
			}}
			req := &abci.RequestQuery{Path: PQContractExecutionStatePath + address, Height: 5}
			first, err := app.Query(ctx, req)
			if err != nil || first.Code != 0 {
				b.Fatalf("warm committed route: %+v, %v", first, err)
			}
			b.ReportAllocs()
			for b.Loop() {
				got, err := app.Query(ctx, req)
				if err != nil || got.Code != 0 || len(got.Value) != len(first.Value) {
					b.Fatalf("read committed route: %+v, %v", got, err)
				}
			}
		})
	}
}

func TestCommittedPQContractExecutionObservationLifecycle(t *testing.T) {
	f := newABCIRevocationFixture(t)
	pqABCIContractBlock(t, f.a, 2, mustPQEnvelope(t, PQMigrationType, f.registration(t, false, 3)))
	artifact, _ := pqABCIContractDeploy(t, f, ynxauth.ContractCounterName)
	ctx := context.Background()
	path := PQContractExecutionStatePath + artifact.Address
	read := func(app *Application, height int64) ([]byte, PQContractExecutionState) {
		t.Helper()
		reply, err := app.Query(ctx, &abci.RequestQuery{Path: path, Height: height})
		if err != nil || reply.Code != 0 || reply.Height != height || string(reply.Key) != artifact.Address {
			t.Fatalf("read committed contract at %d: %+v, %v", height, reply, err)
		}
		var view PQContractExecutionState
		if err := json.Unmarshal(reply.Value, &view); err != nil || view.Height != height ||
			view.AppHash != app.committed.AppHash || view.Target != artifact.Address {
			t.Fatalf("contract read differs from committed checkpoint: %+v, %v", view, err)
		}
		return reply.Value, view
	}

	before, oldView := read(f.a, 3)
	detached, _ := read(f.a, 3)
	detached[0] ^= 1
	if again, _ := read(f.a, 3); !bytes.Equal(again, before) {
		t.Fatal("caller mutated the cached observation")
	}
	if proof, err := f.a.Query(ctx, &abci.RequestQuery{Path: path, Height: 3, Prove: true}); err != nil || proof.Code == 0 || len(proof.Value) != 0 {
		t.Fatalf("cached data bypassed proof-mode refusal: %+v, %v", proof, err)
	}

	// A classic write changes the same storage without a new PQ history row.
	wire := pqABCIClassicCall(t, f, artifact.Address, pqABCIContractData(artifact.Name, f.owner, 5), 1, "pq-observer-warm-classic")
	result, err := f.a.FinalizeBlock(ctx, &abci.RequestFinalizeBlock{
		Height: 4, Time: time.Date(2030, 1, 1, 0, 0, 4, 0, time.UTC), Txs: [][]byte{wire},
	})
	if err != nil || len(result.TxResults) != 1 || result.TxResults[0].Code != 0 {
		t.Fatalf("normal contract finalize: %+v, %v", result, err)
	}
	injected := errors.New("wallet observation fixture pre-rename checkpoint failure")
	f.a.persistenceHooks = &committedPersistenceHooks{beforeRename: func() error { return injected }}
	if _, err := f.a.Commit(ctx, &abci.RequestCommit{}); !errors.Is(err, injected) {
		t.Fatalf("expected original persistence failure: %v", err)
	}
	if again, _ := read(f.a, 3); !bytes.Equal(again, before) {
		t.Fatal("failed commit changed the exposed observation")
	}
	if future, err := f.a.Query(ctx, &abci.RequestQuery{Path: path, Height: 4}); err != nil || future.Code == 0 || len(future.Value) != 0 {
		t.Fatalf("pending observation escaped before committed persistence: %+v, %v", future, err)
	}

	f.a.persistenceHooks = nil
	if _, err := f.a.Commit(ctx, &abci.RequestCommit{}); err != nil {
		t.Fatal(err)
	}
	after, newView := read(f.a, 4)
	if newView.ExpectedStorageCommitment == oldView.ExpectedStorageCommitment || newView.AppHash == oldView.AppHash {
		t.Fatal("cache carried forward the old storage or app hash")
	}
	if stale, err := f.a.Query(ctx, &abci.RequestQuery{Path: path, Height: 3}); err != nil || stale.Code == 0 || len(stale.Value) != 0 {
		t.Fatalf("cache served a stale snapshot: %+v, %v", stale, err)
	}
	cold, err := NewPersistentApplication(f.m, f.path)
	if err != nil {
		t.Fatal(err)
	}
	if original, _ := read(cold, 4); !bytes.Equal(original, after) {
		t.Fatal("cold and previously warmed observations differ")
	}
}
