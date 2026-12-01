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

func cloneReadBlockLogs(block Block) []EVMLog {
	var logCount, topicCount int
	for i := range block.Transactions {
		logs := block.Transactions[i].Logs
		logCount += len(logs)
		for j := range logs {
			topicCount += len(logs[j].Topics)
		}
	}

	logs := make([]EVMLog, 0, logCount)
	topics := make([]string, topicCount)
	for i := range block.Transactions {
		for _, log := range block.Transactions[i].Logs {
			if count := len(log.Topics); count > 0 {
				// Clip capacity so appending to one log cannot change another.
				detached := topics[:count:count]
				copy(detached, log.Topics)
				log.Topics = detached
				topics = topics[count:]
			} else if log.Topics != nil {
				log.Topics = []string{}
			}
			logs = append(logs, log)
		}
	}
	return logs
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
