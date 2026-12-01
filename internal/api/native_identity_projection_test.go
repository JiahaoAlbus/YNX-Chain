package api

import (
	"encoding/json"
	"reflect"
	"strings"
	"testing"

	"github.com/JiahaoAlbus/YNX-Chain/internal/accountaddress"
	"github.com/JiahaoAlbus/YNX-Chain/internal/chain"
)

func TestNativeIdentityProjectionPreservesAccountsAndSeparatesSystems(t *testing.T) {
	address := "0x1234567890123456789012345678901234567890"
	alias, err := accountaddress.Encode(address)
	if err != nil {
		t.Fatal(err)
	}
	for _, value := range []string{address, alias, "0X" + strings.ToUpper(address[2:])} {
		if got := nativeEVMIdentity(value); got != address {
			t.Fatalf("account payload changed: %s", got)
		}
	}
	faucet := nativeEVMIdentity("ynx_faucet")
	if !accountaddress.IsCanonical(faucet) || faucet == nativeEVMIdentity("ynx_faucet ") || faucet == nativeEVMIdentity("ynx_rewards") {
		t.Fatal("system identity domain is not exact or distinct")
	}
	tx := chain.Transaction{From: "ynx_faucet", To: alias}
	projected := evmTx(tx)
	if projected.From != faucet || projected.To != address {
		t.Fatal("transaction identity mapping disagrees")
	}
	native := projected.YnxNativeTransaction
	if native.From != "ynx_faucet" || native.To != alias || tx.To != alias {
		t.Fatal("native identity was lost or mutated")
	}
	if nativeEVMRecipient("") != nil {
		t.Fatal("empty recipient must remain null")
	}
}

func TestNativeTransactionIdentityMetadataMatchesOriginal(t *testing.T) {
	address := "0x1234567890123456789012345678901234567890"
	alias, err := accountaddress.Encode(address)
	if err != nil {
		t.Fatal(err)
	}
	for _, tx := range []chain.Transaction{
		{From: "ynx_faucet", To: alias},
		{From: alias, To: "ynx_rewards"},
		{From: strings.ToUpper(address)},
		{},
	} {
		got := evmTx(tx)
		if got.From != nativeEVMIdentity(tx.From) || got.To != nativeEVMRecipient(tx.To) ||
			!reflect.DeepEqual(got.YnxNativeTransaction, nativeTransactionProjection(tx)) {
			t.Errorf("unexpected projection for %q to %q: %+v", tx.From, tx.To, got)
		}
	}
}

func TestNativeFaucetReceiptAndFullBlockUseSameIdentityProjection(t *testing.T) {
	dir := t.TempDir()
	d, err := chain.NewPersistentDevnet(chain.DefaultNetworkConfig("testnet"), dir)
	if err != nil {
		t.Fatal(err)
	}
	address := "0x1234567890123456789012345678901234567890"
	tx, err := d.Faucet(address, 100)
	if err != nil {
		t.Fatal(err)
	}
	d.ProduceBlock()
	if err = d.SetEthereumNativeTransfers(true); err != nil {
		t.Fatal(err)
	}
	s := newServerWithConfig(d, ServerConfig{})
	receipt, err := s.transactionReceiptResult([]any{tx.Hash}, true)
	if err != nil {
		t.Fatal(err)
	}
	r := receipt.(map[string]any)
	if !accountaddress.IsCanonical(r["from"].(string)) || r["from"] != nativeEVMIdentity(tx.From) || r["to"] != address {
		t.Fatal("invalid receipt addresses")
	}
	native := r["ynxNativeTransaction"].(nativeTransactionMetadata)
	if native.From != tx.From {
		t.Fatal("system identity missing")
	}
	got, _, err := s.ethereumNativeResult("eth_getTransactionByHash", []any{tx.Hash})
	if err != nil {
		t.Fatal(err)
	}
	if got.(evmTransactionResponse).From != r["from"] {
		t.Fatal("transaction/receipt mismatch")
	}
	block, _, err := s.ethereumNativeResult("eth_getBlockByNumber", []any{"latest", true})
	if err != nil {
		t.Fatal(err)
	}
	blockResult := block.(map[string]any)
	receiptBloom, ok := r["logsBloom"].(string)
	if !ok || receiptBloom == emptyNativeLogBloom || receiptBloom != blockResult["logsBloom"] {
		t.Fatalf("receipt/block log bloom mismatch: %v / %v", r["logsBloom"], blockResult["logsBloom"])
	}
	found := false
	for _, v := range blockResult["transactions"].([]any) {
		item := v.(evmTransactionResponse)
		if item.Hash == tx.Hash {
			found = true
			if item.From != r["from"] {
				t.Fatal("block/receipt mismatch")
			}
		}
	}
	if !found {
		t.Fatal("faucet missing from full block")
	}
	if a, _ := d.Account(address); a.Balance != 100 {
		t.Fatal("projection changed balance")
	}
	cold, err := chain.NewPersistentDevnet(chain.DefaultNetworkConfig("testnet"), dir)
	if err != nil {
		t.Fatal(err)
	}
	saved, _ := cold.Transaction(tx.Hash)
	if saved.From != tx.From || saved.To != tx.To {
		t.Fatal("projection changed persisted identity")
	}
}

func TestNativeTransactionMetadataWireEncoding(t *testing.T) {
	tx := chain.Transaction{Type: "transfer", From: "ynx_<source>", Amount: -2, Fee: 1, Nonce: 16}
	want := `{"amountYNXT":"-2","feeYNXT":"1","from":"ynx_\u003csource\u003e","identityProjection":{"fromSystemIdentity":true,"systemAddressDomain":"YNX_NATIVE_IDENTITY_PROJECTION_V1","systemAddressScheme":"last-20-bytes-sha256-nul-domain-exact-native-identity","systemAddressesAreDisplayOnly":true,"toSystemIdentity":false,"version":"ynx-native-identity-projection-v1"},"nonce":"0x10","to":"","type":"transfer"}`
	for _, projected := range []any{nativeTransactionProjection(tx), evmTx(tx).YnxNativeTransaction} {
		got, err := json.Marshal(projected)
		if err != nil || string(got) != want {
			t.Fatalf("metadata bytes = %s (%v), want %s", got, err, want)
		}
	}
}
