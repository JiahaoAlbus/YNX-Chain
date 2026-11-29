package bftgateway

import (
	"encoding/json"

	"github.com/JiahaoAlbus/YNX-Chain/internal/chain"
)

// exact-v2 is an observation format only. It does not add a proof, alter
// transaction identities or change any state/authorization decisions. Values
// whose original Go type is 64-bit are decimal strings, including nested
// transaction values. uint32 coordinates remain exact JSON numbers.
type activityExactLotFlow struct {
	chain.LotFlow
	Amount int64 `json:"amount,string"`
}

type activityExactLog struct {
	chain.EVMLog
	BlockNumber      uint64 `json:"blockNumber,string"`
	TransactionIndex uint64 `json:"transactionIndex,string"`
	LogIndex         uint64 `json:"logIndex,string"`
}

type activityExactTransaction struct {
	chain.Transaction
	Amount           int64                  `json:"amount,string,omitempty"`
	Fee              int64                  `json:"fee,string"`
	Nonce            uint64                 `json:"nonce,string"`
	BlockNum         uint64                 `json:"blockNumber,string,omitempty"`
	ResourceConsumed int64                  `json:"resourceConsumed,string,omitempty"`
	LotFlows         []activityExactLotFlow `json:"lotFlows,omitempty"`
	Logs             []activityExactLog     `json:"logs,omitempty"`
}

func activityViewToken(position activityPosition, exact bool) string {
	if exact {
		return "exact-v2:" + position.token()
	}
	return position.token()
}

func marshalActivityPage(page accountActivityPage, exact bool) ([]byte, error) {
	if !exact {
		return json.Marshal(page)
	}
	page.Version = "ynx-account-activity-observation-v2"
	transactions := make([]activityExactTransaction, 0, len(page.Transactions))
	for _, tx := range page.Transactions {
		exactTx := activityExactTransaction{
			Transaction: tx, Amount: tx.Amount, Fee: tx.Fee, Nonce: tx.Nonce,
			BlockNum: tx.BlockNum, ResourceConsumed: tx.ResourceConsumed,
		}
		for _, flow := range tx.LotFlows {
			exactTx.LotFlows = append(exactTx.LotFlows, activityExactLotFlow{LotFlow: flow, Amount: flow.Amount})
		}
		for _, log := range tx.Logs {
			exactTx.Logs = append(exactTx.Logs, activityExactLog{EVMLog: log, BlockNumber: log.BlockNumber, TransactionIndex: log.TransactionIndex, LogIndex: log.LogIndex})
		}
		transactions = append(transactions, exactTx)
	}
	return json.Marshal(struct {
		accountActivityPage
		Transactions []activityExactTransaction `json:"transactions"`
	}{accountActivityPage: page, Transactions: transactions})
}
