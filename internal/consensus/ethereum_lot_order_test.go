package consensus

import (
	"bytes"
	"encoding/json"
	"fmt"
	"reflect"
	"testing"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/internal/chain"
)

func TestClassicEthereumAmountAndFeeLotOrder(t *testing.T) {
	key := deterministicPrivateKey(35)
	sender := mustNativeAddress(t, key)
	recipient := mustNativeAddress(t, deterministicPrivateKey(36))
	network := chain.DefaultNetworkConfig("testnet")
	raw, tx, err := NewEthereumLegacyTransfer(key, network.ChainID, 0, 2, recipient, 3)
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		name          string
		feeAddress    string
		first, second int64
	}{
		{"partial-first-lot-then-fee-crosses", "ynx_validator_fee", 5, 42_000},
		{"first-lot-covers-both", "ynx_validator_fee", 50_000, 3},
		{"fee-sender", sender, 5, 42_000},
		{"fee-recipient", recipient, 5, 42_000},
		{"fee-insufficient-after-value", "ynx_validator_fee", 5, 41_000},
	} {
		t.Run(tc.name, func(t *testing.T) {
			lots := map[string]int64{"c-second": tc.second, "a-spent": 0, "b-first": tc.first}
			for i := 39; i >= 0; i-- {
				lots[fmt.Sprintf("z-spent-%02d", i)] = 0
			}
			traces := make(map[string]chain.TrustTraceLot, len(lots))
			for key := range lots {
				traces[key] = chain.TrustTraceLot{LotID: key, LastInbound: "original"}
			}
			app := &Application{
				migration:    chain.ConsensusMigrationState{Network: network},
				feeRecipient: tc.feeAddress,
				committed: CommittedState{
					Height: 2, Version: CommittedStateVersion, TraceLots: traces,
					Accounts: []chain.ConsensusAccount{{Address: sender, Balance: 200_000, Lots: lots}},
				},
			}
			before, err := json.Marshal(app.committed)
			if err != nil {
				t.Fatal(err)
			}
			from := chain.ConsensusAccount{Address: sender, Lots: cloneInt64Map(lots)}
			to := chain.ConsensusAccount{Address: recipient, Lots: map[string]int64{}}
			fee := &chain.ConsensusAccount{Address: tc.feeAddress, Lots: map[string]int64{}}
			switch tc.feeAddress {
			case sender:
				fee = &from
			case recipient:
				fee = &to
			}
			// The original mover rebuilds the ascending order independently for
			// each operation. Its two results are the reference here.
			if err := moveTraceableLots(&from, &to, 3); err != nil {
				t.Fatal(err)
			}
			wantErr := moveTraceableLots(&from, fee, int64(EthereumTransferGasLimit)*2)
			next, _, gotErr := app.applyTransaction(app.committedExecutionStateView(), raw, 3, time.Unix(100, 0))
			if (wantErr == nil) != (gotErr == nil) {
				t.Fatalf("reference and classic Ethereum errors differ: %v / %v", wantErr, gotErr)
			}
			if wantErr != nil {
				if transactionCode(gotErr) != CodeInsufficientYNXT || gotErr.Error() != wantErr.Error() {
					t.Fatalf("fee error differs: %v / %v", wantErr, gotErr)
				}
				// An earlier block transaction may already own this map.
				// The rejected fee must leave it ready for the next transaction.
				state := app.committedExecutionStateView()
				state.traceLots = cloneTraceLots(state.traceLots)
				ownsTrace := true
				_, _, err := app.executeTransactionAt(state, raw, 3, time.Unix(100, 0), 0, false, &ownsTrace)
				if err == nil || transactionCode(err) != CodeInsufficientYNXT || err.Error() != wantErr.Error() {
					t.Fatalf("fee error with a private trace map differs: %v / %v", wantErr, err)
				}
				if !ownsTrace || !reflect.DeepEqual(state.traceLots, traces) {
					t.Fatalf("rejected fee changed the block's private trace map")
				}
				retry, retryTx, err := NewEthereumLegacyTransfer(key, network.ChainID, 0, 1, recipient, 3)
				if err != nil {
					t.Fatal(err)
				}
				retryState, _, err := app.executeTransactionAt(state, retry, 3, time.Unix(100, 0), 1, false, &ownsTrace)
				if err != nil {
					t.Fatalf("next valid transaction failed: %v", err)
				}
				for lotID, original := range traces {
					want := original.LastInbound
					if originalAmount := lots[lotID]; originalAmount > 0 {
						want = retryTx.Hash
					}
					if got := retryState.traceLots[lotID].LastInbound; got != want {
						t.Fatalf("next transaction trace for %s = %s, want %s", lotID, got, want)
					}
				}
			} else {
				for _, account := range []*chain.ConsensusAccount{&from, &to, fee} {
					got, ok := nativeAccountAt(next, account.Address)
					if !ok || !reflect.DeepEqual(got.account.Lots, account.Lots) {
						t.Fatalf("lots for %s differ from original amount and fee movements", account.Address)
					}
				}
				for key, original := range lots {
					want := "original"
					if from.Lots[key] < original {
						want = tx.Hash
					}
					if next.traceLots[key].LastInbound != want {
						t.Fatalf("trace for %s differs from the original ordering", key)
					}
				}
			}
			after, err := json.Marshal(app.committed)
			if err != nil || !bytes.Equal(after, before) {
				t.Fatalf("attempt changed committed input: %v", err)
			}
		})
	}
}
