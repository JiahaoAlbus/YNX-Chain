package chain

import (
	"bytes"
	"encoding/json"
	"os"
	"reflect"
	"strings"
	"testing"
	"time"
)

func TestQueryResultsDoNotAliasLedger(t *testing.T) {
	for _, kind := range []string{"transaction", "durability", "recent", "latest", "height", "hash", "logs", "produced"} {
		t.Run(kind, func(t *testing.T) {
			dir := t.TempDir()
			cfg := DefaultNetworkConfig("devnet")
			d, err := NewPersistentDevnet(cfg, dir)
			if err != nil {
				t.Fatal(err)
			}
			if _, err := d.Faucet("ynx_query_alice", 100); err != nil {
				t.Fatal(err)
			}
			transfer, err := d.Transfer("ynx_query_alice", "ynx_query_bob", 10)
			if err != nil {
				t.Fatal(err)
			}
			produced := d.ProduceBlock()
			original, proof, ok := d.TransactionWithDurability(transfer.Hash)
			if !ok || proof.Status != "durable" || len(original.LotFlows) == 0 || len(original.Logs) == 0 || len(original.Logs[0].Topics) == 0 {
				t.Fatalf("incomplete durable fixture: %+v %+v", original, proof)
			}
			want, err := json.Marshal(original)
			if err != nil {
				t.Fatal(err)
			}
			onDisk, err := os.ReadFile(d.snapshotPath())
			if err != nil {
				t.Fatal(err)
			}
			mutate := func(tx *Transaction) {
				t.Helper()
				tx.LotFlows[0].Amount++
				tx.Logs[0].Data = "changed"
				tx.Logs[0].Topics[0] = "changed"
			}
			mutateBlock := func(block *Block) {
				t.Helper()
				for i := range block.Transactions {
					if block.Transactions[i].Hash == transfer.Hash {
						mutate(&block.Transactions[i])
						block.Transactions[i].Hash = "changed"
						return
					}
				}
				t.Fatal("transaction absent from block")
			}
			switch kind {
			case "transaction":
				tx, ok := d.Transaction(transfer.Hash)
				if !ok {
					t.Fatal("transaction absent")
				}
				mutate(&tx)
			case "durability":
				tx, _, ok := d.TransactionWithDurability(transfer.Hash)
				if !ok {
					t.Fatal("transaction absent")
				}
				mutate(&tx)
			case "recent":
				txs := d.RecentTransactions(25)
				found := false
				for i := range txs {
					if txs[i].Hash == transfer.Hash {
						mutate(&txs[i])
						found = true
						break
					}
				}
				if !found {
					t.Fatal("transaction absent from recent")
				}
			case "latest":
				block := d.LatestBlock()
				mutateBlock(&block)
			case "height":
				block, ok := d.BlockByHeight(produced.Height)
				if !ok {
					t.Fatal("block absent")
				}
				mutateBlock(&block)
			case "hash":
				block, ok := d.BlockByHash(produced.Hash)
				if !ok {
					t.Fatal("block absent")
				}
				mutateBlock(&block)
			case "logs":
				logs := d.EVMLogs(EVMLogFilter{Addresses: []string{original.Logs[0].Address}, Topics: [][]string{{original.Logs[0].Topics[0]}}})
				if len(logs) != 1 {
					t.Fatalf("expected one original log: %d", len(logs))
				}
				logs[0].Data = "changed"
				logs[0].Topics[0] = "changed"
			case "produced":
				mutateBlock(&produced)
			}
			after, state, ok := d.TransactionWithDurability(transfer.Hash)
			got, err := json.Marshal(after)
			if err != nil || !ok || !bytes.Equal(want, got) || state.Status != "durable" {
				t.Fatalf("returned %s changed original: %s / %s status=%s err=%v", kind, want, got, state.Status, err)
			}
			afterDisk, err := os.ReadFile(d.snapshotPath())
			if err != nil || !bytes.Equal(onDisk, afterDisk) {
				t.Fatal("read result changed disk", err)
			}
			cold, err := NewPersistentDevnet(cfg, dir)
			if err != nil {
				t.Fatal(err)
			}
			restored, status, ok := cold.TransactionWithDurability(transfer.Hash)
			restoredJSON, err := json.Marshal(restored)
			if err != nil || !ok || status.Status != "durable" || !bytes.Equal(want, restoredJSON) {
				t.Fatalf("cold original changed: %s status=%s err=%v", restoredJSON, status.Status, err)
			}
		})
	}
}

func TestPendingQueryResultsDoNotAliasLedger(t *testing.T) {
	d, err := NewPersistentDevnet(DefaultNetworkConfig("devnet"), t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	tx, err := d.Faucet("ynx_pending_alice", 10)
	if err != nil {
		t.Fatal(err)
	}
	want, state, ok := d.TransactionWithDurability(tx.Hash)
	if !ok || state.Status != "pending_durable" || len(want.LotFlows) != 1 {
		t.Fatalf("pending fixture: %+v %+v", want, state)
	}
	wantAmount := want.LotFlows[0].Amount
	read, ok := d.Transaction(tx.Hash)
	if !ok {
		t.Fatal("pending missing")
	}
	read.LotFlows[0].Amount++
	again, state, ok := d.TransactionWithDurability(tx.Hash)
	if !ok || state.Status != "pending_durable" || again.LotFlows[0].Amount != wantAmount {
		t.Fatalf("pending result aliased ledger: %+v %+v", again, state)
	}
}

func TestNonDurableQueryResultsDoNotAliasLedger(t *testing.T) {
	for _, status := range []string{"memory_only", "uncertain"} {
		t.Run(status, func(t *testing.T) {
			var d *Devnet
			var err error
			if status == "memory_only" {
				d = NewDevnet(DefaultNetworkConfig("devnet"))
			} else {
				d, err = NewPersistentDevnet(DefaultNetworkConfig("devnet"), t.TempDir())
				if err != nil {
					t.Fatal(err)
				}
			}
			tx, err := d.Faucet("ynx_unconfirmed_alice", 10)
			if err != nil {
				t.Fatal(err)
			}
			if status == "uncertain" {
				d = readTransferSnapshot(t, d)
			}
			got, before, ok := d.TransactionWithDurability(tx.Hash)
			if !ok || before.Status != status || len(got.LotFlows) != 1 {
				t.Fatalf("fixture: %+v %+v", got, before)
			}
			amount := got.LotFlows[0].Amount
			got.LotFlows[0].Amount++
			again, after, ok := d.TransactionWithDurability(tx.Hash)
			if !ok || after.Status != status || again.LotFlows[0].Amount != amount {
				t.Fatalf("%s changed original: %+v %+v", status, again, after)
			}
		})
	}
}

func TestQueryClonePreservesNilAndTime(t *testing.T) {
	now := time.Now()
	for _, original := range []Transaction{
		{Timestamp: now},
		{Timestamp: now, LotFlows: []LotFlow{}, Logs: []EVMLog{}},
		{Timestamp: now, LotFlows: []LotFlow{{Amount: 1}}, Logs: []EVMLog{{Topics: nil}, {Topics: []string{}}, {Topics: []string{"x"}}}},
	} {
		got := cloneReadTransaction(original)
		if !reflect.DeepEqual(original, got) {
			t.Fatalf("transaction changed shape or value: %#v / %#v", original, got)
		}
		if len(got.LotFlows) > 0 {
			got.LotFlows[0].Amount++
			got.Logs[2].Topics[0] = "changed"
			if original.LotFlows[0].Amount != 1 || original.Logs[2].Topics[0] != "x" {
				t.Fatal("nested clone shares state")
			}
		}
	}
	for _, original := range []Block{{}, {Transactions: []Transaction{}}} {
		if got := cloneReadBlock(original); !reflect.DeepEqual(original, got) {
			t.Fatalf("block shape changed: %#v / %#v", original, got)
		}
	}
	d := NewDevnet(DefaultNetworkConfig("devnet"))
	if d.RecentTransactions(1) == nil || d.EVMLogs(EVMLogFilter{}) == nil {
		t.Fatal("empty public query slices changed to nil")
	}
}

func TestBlockClonePreservesShapesAndIsolatesAdjacentSlices(t *testing.T) {
	original := Block{Transactions: []Transaction{
		{LotFlows: []LotFlow{{Amount: 1}}, Logs: []EVMLog{{Topics: []string{"first"}}, {Topics: []string{"second"}}}},
		{LotFlows: []LotFlow{{Amount: 2}}, Logs: []EVMLog{{Topics: []string{"third"}}}},
		{LotFlows: []LotFlow{}, Logs: []EVMLog{{Topics: []string{}}, {Topics: nil}}},
		{Logs: []EVMLog{}},
		{},
	}}
	got := cloneReadBlock(original)
	if !reflect.DeepEqual(got, original) {
		t.Fatalf("block clone changed nested values or nil shapes: %#v", got)
	}

	first, second := &got.Transactions[0], &got.Transactions[1]
	first.LotFlows = append(first.LotFlows, LotFlow{Amount: 42})
	first.Logs[0].Topics = append(first.Logs[0].Topics, "caller")
	first.Logs = append(first.Logs, EVMLog{Data: "caller"})
	if second.LotFlows[0].Amount != 2 || first.Logs[1].Topics[0] != "second" || second.Logs[0].Topics[0] != "third" {
		t.Fatal("appending to one row changed adjacent values")
	}
	first.LotFlows[0].Amount++
	first.Logs[1].Topics[0] = "changed"
	second.Logs[0].Data = "changed"
	if original.Transactions[0].LotFlows[0].Amount != 1 ||
		original.Transactions[0].Logs[1].Topics[0] != "second" || original.Transactions[1].Logs[0].Data != "" {
		t.Fatal("changing returned values modified the source block")
	}
}

func TestBlockTransactionProjectionDetachesOrderedData(t *testing.T) {
	d := NewDevnet(DefaultNetworkConfig("devnet"))
	block := Block{Height: 1, Hash: "1234", Transactions: []Transaction{
		{Hash: "a", Fee: 0, Logs: []EVMLog{{Topics: []string{"first"}}}},
		{Hash: "b", Fee: 2},
		{Hash: "c", Fee: -1, Logs: []EVMLog{{Topics: []string{"last"}}}},
	}}
	d.blocks = append(d.blocks, block)
	byHeight, foundHeight := d.BlockTransactionProjectionByHeight(1)
	byHash, foundHash := d.BlockTransactionProjectionByHash("0x1234")
	if !foundHeight || !foundHash || !reflect.DeepEqual(byHeight, byHash) ||
		!reflect.DeepEqual(d.LatestBlockTransactionProjection(), byHeight) {
		t.Fatal("projection differed across selectors")
	}
	if byHeight.Block.Height != 1 || byHeight.Block.Hash != block.Hash || byHeight.Block.Transactions != nil ||
		!reflect.DeepEqual(byHeight.Hashes, []string{"a", "b", "c"}) ||
		!reflect.DeepEqual(byHeight.Fees, []int64{0, 2, -1}) || len(byHeight.Logs) != 2 ||
		byHeight.Logs[0].Topics[0] != "first" || byHeight.Logs[1].Topics[0] != "last" {
		t.Fatalf("projection lost metadata or ordering: %#v", byHeight)
	}

	byHeight.Hashes[0] = "changed"
	byHeight.Fees[0] = 100
	byHeight.Logs[0].Topics[0] = "changed"
	if got := d.LatestBlockTransactionProjection(); !reflect.DeepEqual(got, byHash) {
		t.Fatal("editing a returned projection changed the ledger")
	}
}

func TestMutationResultsDoNotAliasLedger(t *testing.T) {
	for _, kind := range []string{"faucet", "faucet_replay", "faucet_batch", "transfer", "signed", "signed_replay"} {
		t.Run(kind, func(t *testing.T) {
			dir := t.TempDir()
			cfg := DefaultNetworkConfig("testnet")
			d, err := NewPersistentDevnet(cfg, dir)
			if err != nil {
				t.Fatal(err)
			}
			var tx Transaction
			switch kind {
			case "faucet":
				tx, err = d.Faucet("ynx_mutation_alice", 100)
			case "faucet_replay":
				const request = "same-original-operation-0000000000000000"
				_, _, err = d.FaucetWithRequest("ynx_mutation_alice", 100, request)
				if err == nil {
					tx, _, err = d.FaucetWithRequest("ynx_mutation_alice", 100, request)
				}
			case "faucet_batch":
				result := d.FaucetRequestsBatch(batchInputs(1))[0]
				tx, err = result.Transaction, result.Err
			case "transfer":
				_, err = d.Faucet("ynx_mutation_alice", 100)
				if err == nil {
					tx, err = d.Transfer("ynx_mutation_alice", "ynx_mutation_bob", 10)
				}
			default:
				in := nativeTransferInput()
				_, err = d.Faucet(in.From, 100)
				if err == nil {
					tx, _, err = d.SubmitSignedTransfer(in)
				}
				if err == nil && kind == "signed_replay" {
					tx, _, err = d.SubmitSignedTransfer(in)
				}
			}
			if err != nil || len(tx.LotFlows) == 0 {
				t.Fatalf("fixture failed: %+v %v", tx, err)
			}
			amount := tx.LotFlows[0].Amount
			tx.LotFlows[0].Amount++
			got, proof, ok := d.TransactionWithDurability(tx.Hash)
			if !ok || proof.Status != "pending_durable" || got.LotFlows[0].Amount != amount {
				t.Fatalf("%s mutated original: %+v %+v", kind, got, proof)
			}
			cold, err := NewPersistentDevnet(cfg, dir)
			if err != nil {
				t.Fatal(err)
			}
			restored, status, ok := cold.TransactionWithDurability(tx.Hash)
			if !ok || status.Status != "pending_durable" || restored.LotFlows[0].Amount != amount {
				t.Fatalf("%s cold original differs: %+v %+v", kind, restored, status)
			}
		})
	}
}

func TestDetachedQueryConcurrentMutation(t *testing.T) {
	d := NewDevnet(DefaultNetworkConfig("devnet"))
	tx, err := d.Faucet("ynx_race_alice", 10)
	if err != nil {
		t.Fatal(err)
	}
	d.ProduceBlock()
	returned, ok := d.Transaction(tx.Hash)
	if !ok || len(returned.LotFlows) == 0 || len(returned.Logs) == 0 || len(returned.Logs[0].Topics) == 0 {
		t.Fatal("missing original transaction slices")
	}
	wantAmount, wantTopic := returned.LotFlows[0].Amount, returned.Logs[0].Topics[0]
	done := make(chan struct{})
	go func() {
		defer close(done)
		for i := 0; i < 1000; i++ {
			returned.LotFlows[0].Amount++
			returned.Logs[0].Topics[0] = "caller-only"
		}
	}()
	for i := 0; i < 1000; i++ {
		original, status, found := d.TransactionWithDurability(tx.Hash)
		if !found || status.Status != "memory_only" || original.LotFlows[0].Amount != wantAmount || original.Logs[0].Topics[0] != wantTopic {
			<-done
			t.Fatal("caller mutation reached live ledger")
		}
	}
	<-done
}

func TestLatestBlockPositionMatchesCommitted(t *testing.T) {
	d := NewDevnet(DefaultNetworkConfig("devnet"))
	done := make(chan struct{})
	go func() {
		defer close(done)
		for i := 0; i < 20; i++ {
			d.ProduceBlock()
		}
	}()
	for i := 0; i < 100; i++ {
		height, hash := d.LatestBlockPosition()
		block, found := d.BlockByHeight(height)
		if !found || block.Hash != hash {
			<-done
			t.Fatal("height and hash did not describe the same committed block")
		}
	}
	<-done
}

func TestTransactionWithIndexReturnsDetachedLedgerRow(t *testing.T) {
	d := NewDevnet(DefaultNetworkConfig("devnet"))
	for _, address := range []string{"ynx_lookup_alice", "ynx_lookup_bob"} {
		if _, err := d.Faucet(address, 10); err != nil {
			t.Fatal(err)
		}
	}
	block := d.ProduceBlock()
	want := block.Transactions[1]
	tx, index, found := d.TransactionWithIndex(want.Hash)
	if !found || index != 1 || !reflect.DeepEqual(tx, want) {
		t.Fatalf("mined index %d, found %v, row %+v", index, found, tx)
	}
	tx.LotFlows[0].Amount++
	tx.Logs[0].Topics[0] = "changed"
	if again, index, ok := d.TransactionWithIndex(want.Hash); !ok || index != 1 || !reflect.DeepEqual(again, want) {
		t.Fatalf("modified result changed the original row: %+v", again)
	}
	pending, err := d.Faucet("ynx_lookup_cora", 10)
	if err != nil {
		t.Fatal(err)
	}
	if tx, index, ok := d.TransactionWithIndex(pending.Hash); !ok || tx.BlockNum != 0 || index != 0 || !reflect.DeepEqual(tx, pending) {
		t.Fatalf("pending index %d, found %v, row %+v", index, ok, tx)
	}
	if tx, index, ok := d.TransactionWithIndex("missing"); ok || index != 0 || !reflect.DeepEqual(tx, Transaction{}) {
		t.Fatalf("missing index %d, found %v, row %+v", index, ok, tx)
	}
}

func TestTransactionFieldsWithIndexMatchesFullLookup(t *testing.T) {
	d := NewDevnet(DefaultNetworkConfig("devnet"))
	for _, address := range []string{"ynx_fields_alice", "ynx_fields_bob"} {
		if _, err := d.Faucet(address, 10); err != nil {
			t.Fatal(err)
		}
	}
	block := d.ProduceBlock()
	pending, err := d.Faucet("ynx_fields_cora", 10)
	if err != nil {
		t.Fatal(err)
	}
	for _, hash := range []string{block.Transactions[0].Hash, block.Transactions[1].Hash, pending.Hash, "missing"} {
		want, wantIndex, wantFound := d.TransactionWithIndex(hash)
		want.LotFlows, want.Logs = nil, nil
		got, index, found := d.TransactionFieldsWithIndex(hash)
		if index != wantIndex || found != wantFound || !reflect.DeepEqual(got, want) {
			t.Fatalf("field lookup differs for %q: row %+v index %d found %t", hash, got, index, found)
		}
	}
}

func TestIndexedTransactionFieldsMatchFullRows(t *testing.T) {
	d := NewDevnet(DefaultNetworkConfig("devnet"))
	for _, address := range []string{"ynx_index_alice", "ynx_index_bob"} {
		if _, err := d.Faucet(address, 10); err != nil {
			t.Fatal(err)
		}
	}
	block := d.ProduceBlock()
	for _, index := range []uint64{0, 1, 2, ^uint64(0)} {
		want, wantFound := d.BlockTransactionAtHeight(block.Height, index)
		if wantFound != (index < uint64(len(block.Transactions))) {
			t.Fatalf("unexpected full row presence at index %d", index)
		}
		if wantFound && (len(want.LotFlows) == 0 || len(want.Logs) == 0) {
			t.Fatalf("full row lost mutable details at index %d", index)
		}
		want.LotFlows, want.Logs = nil, nil
		check := func(got Transaction, found bool) {
			t.Helper()
			if found != wantFound || !reflect.DeepEqual(got, want) {
				t.Fatalf("indexed fields differ at %d: %+v, found %t", index, got, found)
			}
		}
		check(d.LatestBlockTransactionFieldsAt(index))
		check(d.BlockTransactionFieldsAtHeight(block.Height, index))
		check(d.BlockTransactionFieldsAtHash(block.Hash, index))
	}
}

func TestBlockByHashKeepsFirstMatchAndPrefixAliases(t *testing.T) {
	d := NewDevnet(DefaultNetworkConfig("devnet"))
	const raw = "ab0102"
	d.blocks = append(d.blocks, Block{Height: 1, Hash: raw}, Block{Height: 2, Hash: "0x" + raw})
	for _, hash := range []string{raw, "AB0102", "0x" + raw, "0XAB0102"} {
		if block, ok := d.BlockByHash(hash); !ok || block.Height != 1 {
			t.Errorf("BlockByHash(%q) returned height %d, found %v", hash, block.Height, ok)
		}
	}
	d.blocks = append(d.blocks, Block{Height: 3, Hash: "0xab0304"})
	if block, ok := d.BlockByHash("0XAB0304"); !ok || block.Height != 3 {
		t.Fatalf("stored prefix lookup returned height %d, found %v", block.Height, ok)
	}
	d.blocks = append(d.blocks, Block{Height: 4, Hash: "0Xab0506"})
	for _, hash := range []string{"0xAB0506", "0x0xAB0506"} {
		if block, ok := d.BlockByHash(hash); !ok || block.Height != 4 {
			t.Errorf("BlockByHash(%q) returned height %d, found %v", hash, block.Height, ok)
		}
	}
	for _, hash := range []string{"", "0", "0x", "ab0304", "0xab9999", " 0x" + raw, "0x0xab0304", "ab0506"} {
		if block, ok := d.BlockByHash(hash); ok {
			t.Errorf("BlockByHash(%q) unexpectedly returned %+v", hash, block)
		}
	}
}

func TestEVMLogsByBlockHashReturnsDetachedLogs(t *testing.T) {
	d := NewDevnet(DefaultNetworkConfig("devnet"))
	want := []EVMLog{
		{Address: "first"},
		{Address: "second", Topics: []string{"original-topic"}},
		{Address: "third", Topics: []string{}},
		{Address: "fourth", Topics: []string{"next-topic"}},
	}
	d.blocks = append(d.blocks, Block{
		Hash: "fixture-block",
		Transactions: []Transaction{
			{},
			{Logs: want[:1]},
			{Logs: want[1:]},
		},
	})
	logs, found := d.EVMLogsByBlockHash("fixture-block", EVMLogFilter{})
	if !found || !reflect.DeepEqual(logs, want) {
		t.Fatalf("unexpected logs: %v, found %v", logs, found)
	}
	logs[0].Address = "caller-only"
	logs[1].Topics[0] = "caller-only"
	logs[1].Topics = append(logs[1].Topics, "appended-topic")
	if logs[3].Topics[0] != "next-topic" {
		t.Fatalf("appending to one log changed the next log: %v", logs)
	}
	again, found := d.EVMLogsByBlockHash("fixture-block", EVMLogFilter{})
	if !found || len(again) != len(want) || again[0].Address != "first" || again[1].Topics[0] != "original-topic" {
		t.Fatalf("returned logs alias the ledger: %v, found %v", again, found)
	}
}

func TestEVMLogsMatchesAddressAliasesAndTopics(t *testing.T) {
	d := NewDevnet(DefaultNetworkConfig("devnet"))
	if _, err := d.Faucet("ynx_filter_alice", 20); err != nil {
		t.Fatal(err)
	}
	if _, err := d.Transfer("ynx_filter_alice", "ynx_filter_bob", 5); err != nil {
		t.Fatal(err)
	}
	if _, err := d.Transfer("ynx_filter_alice", "ynx_filter_bob", 3); err != nil {
		t.Fatal(err)
	}
	block := d.ProduceBlock()
	first := block.Transactions[1].Logs[0]
	second := block.Transactions[2].Logs[0]
	for _, addresses := range [][]string{
		{"ynx_unrelated", " YNX_FILTER_BOB "},
		{strings.ToUpper(first.Address)},
		nil,
	} {
		filter := EVMLogFilter{
			FromBlock: &block.Height, ToBlock: &block.Height,
			Addresses: addresses,
			Topics:    [][]string{nil, nil, {"0x00", strings.ToUpper(first.Topics[2])}},
		}
		if got := d.EVMLogs(filter); !reflect.DeepEqual(got, []EVMLog{first, second}) {
			t.Errorf("addresses %v: unexpected logs %+v", addresses, got)
		}
	}
	if got := d.EVMLogs(EVMLogFilter{Addresses: []string{"ynx_unrelated"}}); len(got) != 0 {
		t.Fatalf("unmatched address returned %+v", got)
	}
}
