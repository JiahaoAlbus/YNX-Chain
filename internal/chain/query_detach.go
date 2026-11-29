package chain

// cloneReadTransaction detaches mutable slices without changing their values,
// nil/empty shape, timestamp, or the original ledger-owned record.
func cloneReadTransaction(tx Transaction) Transaction {
	if tx.LotFlows != nil {
		flows := make([]LotFlow, len(tx.LotFlows))
		copy(flows, tx.LotFlows)
		tx.LotFlows = flows
	}
	if tx.Logs != nil {
		logs := make([]EVMLog, len(tx.Logs))
		for i, log := range tx.Logs {
			logs[i] = cloneReadLog(log)
		}
		tx.Logs = logs
	}
	return tx
}

func cloneReadLog(log EVMLog) EVMLog {
	if log.Topics != nil {
		topics := make([]string, len(log.Topics))
		copy(topics, log.Topics)
		log.Topics = topics
	}
	return log
}

func cloneReadBlock(block Block) Block {
	if block.Transactions != nil {
		txs := make([]Transaction, len(block.Transactions))
		for i, tx := range block.Transactions {
			txs[i] = cloneReadTransaction(tx)
		}
		block.Transactions = txs
	}
	return block
}
