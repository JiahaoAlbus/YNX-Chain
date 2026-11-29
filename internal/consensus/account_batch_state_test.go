package consensus

import (
	"bytes"
	"context"
	"encoding/json"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/internal/chain"
	abcitypes "github.com/cometbft/cometbft/abci/types"
)

func copyWholeCommittedState(t *testing.T, state CommittedState) CommittedState {
	t.Helper()
	var out CommittedState
	if err := json.Unmarshal(mustJSON(t, state), &out); err != nil {
		t.Fatal(err)
	}
	return out
}

func TestPQProofHistoryWholeCarriesNativeAccountDelta(t *testing.T) {
	f := activeABCIWholeFixture(t)
	blockTime := time.Unix(3, 0).UTC()
	single := mustPQEnvelope(t, PQTransferType, f.transfer(t, false, 2, 3))
	prior, _, err := f.a.applyTransaction(f.a.committedExecutionStateView(), single, 3, blockTime)
	if err != nil || prior.nativeAccounts == nil {
		t.Fatalf("preceding single transfer must leave a native account delta: %v", err)
	}
	branch := f.a.cloneWholeTransactionState(prior)
	if branch.nativeAccounts != prior.nativeAccounts || &branch.accounts[0] != &prior.accounts[0] {
		t.Fatal("Whole entry materialized the immutable account view")
	}
	before := batchCandidateJSON(t, prior)
	whole := mustPQEnvelope(t, PQWholeType, abciWhole(t, f,
		f.transferMessage(t, false, 3, 4),
		f.transferMessage(t, false, 4, 999),
		f.transferMessage(t, false, 4, 2),
		f.transferMessage(t, false, 6, 1),
	))
	next, result, err := f.a.applyTransaction(prior, whole, 3, blockTime)
	if err != nil {
		t.Fatal(err)
	}
	materialized := prior
	materialized.accounts = cloneExecutionAccounts(prior)
	materialized.nativeAccounts = nil
	expected, expectedResult, err := f.a.applyTransaction(materialized, whole, 3, blockTime)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(result, expectedResult) || !bytes.Equal(batchCandidateJSON(t, next), batchCandidateJSON(t, expected)) {
		t.Fatal("incoming native account delta changed the Whole execution or results")
	}
	var execution PQBatchExecutionResult
	if err := json.Unmarshal(result.resultData, &execution); err != nil {
		t.Fatal(err)
	}
	wantOutcomes := []string{"admitted", "rejected", "admitted", "rejected"}
	if len(execution.Results) != len(wantOutcomes) {
		t.Fatalf("unexpected member count: %d", len(execution.Results))
	}
	for i, outcome := range wantOutcomes {
		if execution.Results[i].Outcome != outcome {
			t.Fatalf("member %d outcome = %q, want %q", i, execution.Results[i].Outcome, outcome)
		}
	}
	originalOwner, _ := nativeAccountAt(prior, f.owner)
	ownerIndex, found := accountIndex(next.accounts, f.owner)
	if !found || next.nativeAccounts != nil || next.accounts[ownerIndex].Nonce != 4 || next.accounts[ownerIndex].Balance != originalOwner.account.Balance-8 {
		t.Fatal("Whole failed to materialize both successful account updates")
	}
	for i := range next.accounts {
		for id := range next.accounts[i].Lots {
			next.accounts[i].Lots[id]++
		}
	}
	if !bytes.Equal(batchCandidateJSON(t, prior), before) {
		t.Fatal("Whole account output aliases the preceding candidate")
	}
	rejected := mustPQEnvelope(t, PQWholeType, abciWhole(t, f, f.transferMessage(t, false, 3, 999)))
	discarded, failed, err := f.a.applyTransaction(prior, rejected, 3, blockTime)
	if err == nil || discarded.accounts != nil || discarded.nativeAccounts != nil || len(failed.resultData) == 0 {
		t.Fatal("all-rejected Whole published accounts or dropped the original result")
	}
	if !bytes.Equal(batchCandidateJSON(t, prior), before) {
		t.Fatal("all-rejected Whole wrote through the borrowed account view")
	}
}

func TestPQProofHistoryWholeOwnsAppendedMemberHistory(t *testing.T) {
	f := activeABCIWholeFixture(t)
	seed := make([][]byte, 32)
	for i := range seed {
		seed[i] = f.transferMessage(t, false, uint64(i+2), 1)
	}
	commitSponsorBlock(t, f.a, 3, time.Unix(3, 0).UTC(), mustPQEnvelope(t, PQWholeType, abciWhole(t, f, seed...)))

	prior := f.a.cloneExecutionState()
	prefix := len(prior.pqHistory)
	backing := make([]PQCommittedAuthorization, prefix+1)
	copy(backing, prior.pqHistory)
	backing[prefix].ABCITransactionHash = "outside the visible history"
	prior.pqHistory = backing[:prefix]
	if newPQWholeMemberIndex(prior, 4) == nil {
		t.Fatal("seed must exercise the indexed history path")
	}
	before := batchCandidateJSON(t, prior)

	branch := func(amount uint64) executionState {
		wire := abciWhole(t, f,
			f.transferMessage(t, false, 34, amount),
			f.transferMessage(t, false, 35, 999),
			f.transferMessage(t, false, 35, 1),
			f.transferMessage(t, false, 37, 1),
		)
		payload := mustPQEnvelope(t, PQWholeType, wire)
		next, result, err := f.a.applyTransaction(prior, payload, 4, time.Unix(4, 0).UTC())
		if err != nil {
			t.Fatal(err)
		}
		if len(next.pqHistory) != prefix+2 ||
			!reflect.DeepEqual(next.pqHistory[:prefix], prior.pqHistory) ||
			len(next.nativeTransfers) != len(prior.nativeTransfers)+2 {
			t.Fatal("Whole changed prior history or recorded a rejected member")
		}
		var out PQBatchExecutionResult
		if err := json.Unmarshal(result.resultData, &out); err != nil {
			t.Fatal(err)
		}
		if len(out.Results) != 4 ||
			out.Results[1].Outcome != "rejected" || out.Results[3].Outcome != "rejected" ||
			out.Results[0].TransactionHash != next.pqHistory[prefix].Transaction.Hash ||
			out.Results[2].TransactionHash != next.pqHistory[prefix+1].Transaction.Hash ||
			next.pqHistory[prefix].Transaction.Amount != int64(amount) {
			t.Fatal("member outcomes do not match the appended history in order")
		}
		return next
	}
	left := branch(1)
	leftBefore := batchCandidateJSON(t, left)
	right := branch(2)
	right.pqHistory[0].ABCITransactionHash = "changed right history"
	right.nativeTransfers[0].Amount++
	for key, lot := range right.traceLots {
		lot.LastInbound = "changed right trace"
		right.traceLots[key] = lot
	}
	if backing[prefix].ABCITransactionHash != "outside the visible history" ||
		!bytes.Equal(before, batchCandidateJSON(t, prior)) ||
		!bytes.Equal(leftBefore, batchCandidateJSON(t, left)) {
		t.Fatal("Whole wrote through the caller or a sibling candidate")
	}
}

func TestPQProofHistoryWholeTracesOnlySuccessfulMembers(t *testing.T) {
	f := activeABCIWholeFixture(t)
	input := f.a.cloneExecutionState()
	ownerIndex, found := accountIndex(input.accounts, f.owner)
	if !found {
		t.Fatal("missing owner in execution fixture")
	}
	input.accounts[ownerIndex].Lots = map[string]int64{"lot-a": 1, "lot-b": 2}
	input.traceLots = map[string]chain.TrustTraceLot{
		"lot-a": {LastInbound: "original-a"},
		"lot-b": {LastInbound: "original-b"},
	}
	before := batchCandidateJSON(t, input)
	wire := abciWhole(t, f,
		f.transferMessage(t, false, 2, 1),
		f.transferMessage(t, false, 3, 1),
		f.transferMessage(t, false, 4, 2), // One traceable unit remains despite sufficient balance.
		f.transferMessage(t, false, 5, 1),
	)
	payload := mustPQEnvelope(t, PQWholeType, wire)
	next, result, err := f.a.applyTransaction(input, payload, 3, time.Unix(3, 0).UTC())
	if err != nil {
		t.Fatal(err)
	}
	var execution PQBatchExecutionResult
	if err := json.Unmarshal(result.resultData, &execution); err != nil {
		t.Fatal(err)
	}
	if len(execution.Results) != 4 {
		t.Fatalf("unexpected member result count: %d", len(execution.Results))
	}
	first, second, rejected, subsequent := execution.Results[0], execution.Results[1], execution.Results[2], execution.Results[3]
	if first.Outcome != "admitted" || second.Outcome != "admitted" ||
		rejected.Outcome != "rejected" || !strings.Contains(rejected.Error, "insufficient traceable YNXT lot balance") ||
		subsequent.Outcome != "rejected" || !strings.Contains(subsequent.Error, "must equal next account nonce 4") {
		t.Fatalf("unexpected member outcomes: %+v", execution.Results)
	}
	owner, _ := nativeAccountAt(next, f.owner)
	if owner.lot("lot-a") != 0 || owner.lot("lot-b") != 1 ||
		next.traceLots["lot-a"].LastInbound != first.TransactionHash ||
		next.traceLots["lot-b"].LastInbound != second.TransactionHash {
		t.Fatal("failed member changed a successful member's balance or lineage")
	}
	if !bytes.Equal(before, batchCandidateJSON(t, input)) {
		t.Fatal("Whole wrote through its input candidate")
	}
}

func TestABCIWholeHistoryProofEffectsAndAppendOnlyCoverage(t *testing.T) {
	f := activeABCIWholeFixture(t)
	wire := abciWhole(t, f, f.transferMessage(t, false, 2, 2), f.transferMessage(t, false, 4, 2), f.transferMessage(t, false, 3, 2), f.transferMessage(t, false, 5, 2))
	hash := SignedTransactionHash(wire)
	commitSponsorBlock(t, f.a, 3, time.Unix(3, 0).UTC(), mustPQEnvelope(t, PQWholeType, wire))
	original := f.a.committed
	for name, mutate := range map[string]func(*CommittedState){
		"reordered members":     func(s *CommittedState) { s.PQHistory[1], s.PQHistory[2] = s.PQHistory[2], s.PQHistory[1] },
		"missing proof":         func(s *CommittedState) { delete(s.PQBatches, hash) },
		"wrong full wire":       func(s *CommittedState) { p := s.PQBatches[hash]; p.Whole[len(p.Whole)-1] ^= 1; s.PQBatches[hash] = p },
		"wrong outer hash":      func(s *CommittedState) { p := s.PQBatches[hash]; p.ABCITransactionHash = hash; s.PQBatches[hash] = p },
		"wrong original height": func(s *CommittedState) { p := s.PQBatches[hash]; p.Height++; s.PQBatches[hash] = p },
		"omitted reference":     func(s *CommittedState) { s.PQHistory = s.PQHistory[:1] },
		"duplicate reference":   func(s *CommittedState) { s.PQHistory = append(s.PQHistory, s.PQHistory[1]) },
		"unexecuted sponsor":    func(s *CommittedState) { s.PQHistory[1].Transaction.Sponsor = f.other },
		"unexecuted logs":       func(s *CommittedState) { s.PQHistory[1].Transaction.Logs = []chain.EVMLog{{Address: f.other}} },
		"unexecuted fee lots": func(s *CommittedState) {
			s.PQHistory[1].Transaction.LotFlows = []chain.LotFlow{{LotID: "forged", From: f.owner, To: f.other, Amount: 1}}
		},
		"missing native receipt": func(s *CommittedState) { s.NativeTransfers = nil },
		"forged native amount":   func(s *CommittedState) { s.NativeTransfers[0].Amount++ },
		"missing member fee":     func(s *CommittedState) { s.FeeEvents = s.FeeEvents[:1] },
		"wrong member fee": func(s *CommittedState) {
			for i := range s.FeeEvents {
				if s.FeeEvents[i].TxHash == s.NativeTransfers[0].TransactionHash {
					s.FeeEvents[i].Payer = f.other
				}
			}
		},
		"rejected acquires receipt": func(s *CommittedState) {
			p := s.PQBatches[hash]
			h, _ := chain.PQBatchTransactionHash(hash, 1)
			p.Results[1].TransactionHash = h
			s.PQBatches[hash] = p
		},
		"result count":         func(s *CommittedState) { p := s.PQBatches[hash]; p.Results = p.Results[:1]; s.PQBatches[hash] = p },
		"owner nonce rollback": func(s *CommittedState) { i, _ := accountIndex(s.Accounts, f.owner); s.Accounts[i].Nonce = 1 },
	} {
		t.Run(name, func(t *testing.T) {
			bad := copyWholeCommittedState(t, original)
			mutate(&bad)
			var err error
			bad.AppHash, err = bad.calculateHash()
			if err != nil {
				t.Fatal(err)
			}
			if bad.Validate(f.m) == nil {
				t.Fatal("rehashed tampered Whole state accepted")
			}
		})
	}
	candidate := copyWholeCommittedState(t, original)
	p := candidate.PQBatches[hash]
	p.Results[1].Error = "changed rejection"
	candidate.PQBatches[hash] = p
	if validateConsensusPQContinuation(original, candidate) == nil {
		t.Fatal("existing original rejection result was mutable")
	}
	candidate = copyWholeCommittedState(t, original)
	delete(candidate.PQBatches, hash)
	if validateConsensusPQContinuation(original, candidate) == nil {
		t.Fatal("shared proof could be deleted")
	}
	cloned := f.a.cloneExecutionState()
	p = cloned.pqBatches[hash]
	p.Whole[0] ^= 1
	p.Results[0].Outcome = "rejected"
	cloned.pqBatches[hash] = p
	if !bytes.Equal(original.PQBatches[hash].Whole, wire) || original.PQBatches[hash].Results[0].Outcome != "admitted" {
		t.Fatal("execution clone aliases committed full proof/results")
	}
}

func TestABCIWholeRevocationKeepsHistoryAndRejectsCurrentOwner(t *testing.T) {
	f := activeABCIWholeFixture(t)
	wire := abciWhole(t, f, f.transferMessage(t, false, 2, 1), f.transferMessage(t, false, 3, 1))
	commitSponsorBlock(t, f.a, 3, time.Unix(3, 0).UTC(), mustPQEnvelope(t, PQWholeType, wire))
	history := cloneConsensusPQBatches(f.a.committed.PQBatches)
	commitSponsorBlock(t, f.a, 4, time.Unix(4, 0).UTC(), mustPQEnvelope(t, PQRevocationType, f.revocation(t, 4, 4, 1)))
	if err := f.a.committed.Validate(f.m); err != nil {
		t.Fatal("future tombstone invalidated original Whole height", err)
	}
	nextWire := abciWhole(t, f, f.transferMessage(t, false, 5, 1))
	check, err := f.a.CheckTx(context.Background(), &abcitypes.RequestCheckTx{Tx: mustPQEnvelope(t, PQWholeType, nextWire)})
	if err != nil || check.Code == 0 {
		t.Fatal("terminal owner acquired new Whole authorization")
	}
	admission, err := authenticateConsensusBatch(wire, f.a.committed.AccountPolicy, 3, f.m.Network.ChainID)
	if err != nil {
		t.Fatal(err)
	}
	defer admission.verifier.Clear()
	if _, err = admission.transfer(0); err != nil {
		t.Fatal("historical member lost original eligibility", err)
	}
	admission.height = 5
	if _, err = admission.transfer(1); err == nil {
		t.Fatal("verified Whole token bypassed per-member revocation resolution")
	}
	restarted, err := NewPersistentApplication(f.m, f.path)
	if err != nil || !reflect.DeepEqual(restarted.committed.PQBatches, history) {
		t.Fatalf("revocation/restart lost old shared proofs: %v", err)
	}
}

func TestABCIWholeSourceMigrationNeverRetriesRejectedIndices(t *testing.T) {
	f := activeABCIWholeFixture(t)
	wire := abciWhole(t, f, f.transferMessage(t, false, 2, 1), f.transferMessage(t, false, 4, 1))
	result, err := f.d.SubmitPQBatch(wire)
	if err != nil || result.Results[0].Outcome != "admitted" || result.Results[1].Outcome != "rejected" {
		t.Fatalf("source fixture: %+v %v", result, err)
	}
	f.d.ProduceBlock()
	m, err := f.d.ExportConsensusMigrationState()
	if err != nil {
		t.Fatal(err)
	}
	a, err := NewPersistentApplication(m, filepath.Join(t.TempDir(), "source-whole.json"))
	if err != nil {
		t.Fatal(err)
	}
	// Move the current nonce so the old rejected member would otherwise become
	// executable. The old Whole must remain one immutable source decision.
	fresh := mustPQEnvelope(t, PQTransferType, f.transfer(t, false, 3, 1))
	commitSponsorBlock(t, a, 4, time.Unix(4, 0).UTC(), fresh)
	before := mustJSON(t, a.committed)
	check, err := a.CheckTx(context.Background(), &abcitypes.RequestCheckTx{Tx: mustPQEnvelope(t, PQWholeType, wire)})
	if err != nil || check.Code == 0 || !bytes.Equal(before, mustJSON(t, a.committed)) {
		t.Fatal("imported rejected member was replayed under later nonce")
	}
	response, err := a.Query(context.Background(), &abcitypes.RequestQuery{Path: "/pq-batches/" + result.BatchHash})
	if err != nil || response.Code != 0 || !bytes.Equal(response.Value, mustJSON(t, m.Runtime.PQBatches[result.BatchHash])) {
		t.Fatal("source original Whole outcome no longer queryable")
	}
	if len(a.committed.PQBatches) != 0 || !reflect.DeepEqual(a.migration.Runtime.PQBatches, m.Runtime.PQBatches) {
		t.Fatal("source history was copied into newly executed batch state")
	}
}
