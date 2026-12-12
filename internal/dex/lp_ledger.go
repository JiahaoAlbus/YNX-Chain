package dex

import (
	"errors"
	"math/big"
	"strings"
)

// replayLPTransfers calculates balances only from the provided original
// transfers. It does not prove that the input covers a pool's full history and
// must not by itself be used to authorize or publish a position.
func replayLPTransfers(events []Event) (map[string]map[string]*big.Int, error) {
	balances := make(map[string]map[string]*big.Int)
	var lastBlock, lastIndex uint64
	haveLast := false
	for _, event := range events {
		if event.Type != "lp-transfer" {
			continue
		}
		if err := event.Validate(); err != nil {
			return nil, err
		}
		if haveLast && (event.BlockNumber < lastBlock || (event.BlockNumber == lastBlock && event.LogIndex <= lastIndex)) {
			return nil, errors.New("LP transfer order is not strictly increasing")
		}
		lastBlock, lastIndex, haveLast = event.BlockNumber, event.LogIndex, true
		pool, from, to := strings.ToLower(event.Pool), strings.ToLower(event.Account), strings.ToLower(event.ToAccount)
		amount, ok := new(big.Int).SetString(event.LPAmount, 10)
		if !ok || amount.Sign() < 0 {
			return nil, errors.New("invalid LP transfer amount")
		}
		if balances[pool] == nil {
			balances[pool] = make(map[string]*big.Int)
		}
		ledger := balances[pool]
		if !isZeroAddress(from) {
			if ledger[from] == nil {
				ledger[from] = new(big.Int)
			}
			if ledger[from].Cmp(amount) < 0 {
				return nil, errors.New("LP transfer exceeds observed balance")
			}
			ledger[from].Sub(ledger[from], amount)
		}
		if !isZeroAddress(to) {
			if ledger[to] == nil {
				ledger[to] = new(big.Int)
			}
			ledger[to].Add(ledger[to], amount)
		}
	}
	return balances, nil
}
