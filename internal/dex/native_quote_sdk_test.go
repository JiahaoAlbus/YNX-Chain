package dex

import (
	"context"
	"encoding/json"
	"os/exec"
	"path/filepath"
	"strconv"
	"testing"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/internal/chain"
)

func TestNativeSDKQuotesMatchChainFunctions(t *testing.T) {
	node, err := exec.LookPath("node")
	if err != nil {
		t.Skip("Node is required for cross-language SDK comparison")
	}
	type vector struct {
		ReserveIn  string `json:"reserveIn"`
		ReserveOut string `json:"reserveOut"`
		Amount     string `json:"amount"`
		Fee        uint16 `json:"fee"`
		Expected   string `json:"expected"`
		Kind       string `json:"kind"`
	}
	var vectors []vector
	for _, fee := range []uint16{1, 30, 999} {
		for _, amount := range []int64{2, 3, 17, 100, 10001} {
			if output, err := chain.NativeDexExactInputQuote(10000, 20000, amount, fee); err == nil && output > 0 {
				vectors = append(vectors, vector{"10000", "20000", strconv.FormatInt(amount, 10), fee, strconv.FormatInt(output, 10), "input"})
			}
			if input, err := chain.NativeDexExactOutputQuote(10000, 20000, amount, fee); err == nil {
				vectors = append(vectors, vector{"10000", "20000", strconv.FormatInt(amount, 10), fee, strconv.FormatInt(input, 10), "output"})
			}
		}
	}
	if len(vectors) < 20 {
		t.Fatal("insufficient chain vectors")
	}
	input, err := json.Marshal(vectors)
	if err != nil {
		t.Fatal(err)
	}
	module, err := filepath.Abs("../../sdk/dex/src/index.js")
	if err != nil {
		t.Fatal(err)
	}
	script := `
import { pathToFileURL } from 'node:url';
const sdk = await import(pathToFileURL(process.argv[1]));
const vectors = JSON.parse(process.argv[2]);
const token = (address) => ({address,chainId:6423,decimals:0,name:address,symbol:address,verified:true});
for (const v of vectors) {
  const pool = {address:'dex_test',feeBps:v.fee,reserve0:v.reserveIn,reserve1:v.reserveOut,token0:token('YNXT'),token1:token('test-asset'),updatedAt:'2026-01-01T00:00:00Z'};
  const args = {tokenIn:'YNXT',tokenOut:'test-asset',pools:[pool]};
  const result = v.kind === 'input' ? sdk.quoteExactInput({...args,amountIn:v.amount}).amountOut : sdk.quoteExactOutput({...args,amountOut:v.amount}).amountIn;
  if (result.toString() !== v.expected) throw new Error(JSON.stringify({v, actual:result.toString()}));
}`
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	command := exec.CommandContext(ctx, node, "--input-type=module", "-e", script, module, string(input))
	if output, err := command.CombinedOutput(); err != nil {
		t.Fatalf("chain/SDK mismatch: %v\n%s", err, output)
	}
}
