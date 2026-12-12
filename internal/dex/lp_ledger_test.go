package dex

import (
	"strings"
	"testing"
)

func TestReplayLPTransfersMintTransferBurn(t *testing.T) {
	zero := "0x" + strings.Repeat("0", 40)
	alice := "0x" + strings.Repeat("a", 40)
	bob := "0x" + strings.Repeat("b", 40)
	makeTransfer := func(index uint64, from, to, amount string) Event {
		e := fixture(index, "lp-transfer")
		e.Account, e.ToAccount, e.LPAmount = from, to, amount
		return e
	}
	events := []Event{
		makeTransfer(1, zero, alice, "100"),
		makeTransfer(2, alice, bob, "40"),
		makeTransfer(3, bob, bob, "10"),
		makeTransfer(4, bob, zero, "15"),
		makeTransfer(5, zero, bob, "0"),
	}
	balances, err := replayLPTransfers(events)
	if err != nil {
		t.Fatal(err)
	}
	ledger := balances[strings.ToLower(events[0].Pool)]
	if ledger[alice].String() != "60" || ledger[bob].String() != "25" {
		t.Fatalf("unexpected LP balances: %#v", ledger)
	}
	if _, ok := ledger[zero]; ok {
		t.Fatal("zero address treated as an owner")
	}
	if _, err := replayLPTransfers([]Event{events[1]}); err == nil {
		t.Fatal("accepted a spend without an observed balance")
	}
	if _, err := replayLPTransfers([]Event{events[0], events[1], events[0]}); err == nil {
		t.Fatal("accepted unordered transfers")
	}
}
