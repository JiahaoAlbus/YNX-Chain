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

// BlockTransactionProjection contains the detached inputs needed to render
// a native Ethereum block without the full transaction bodies.
type BlockTransactionProjection struct {
	Block  Block // Transaction bodies are omitted.
	Hashes []string
	Fees   []int64
	Logs   []EVMLog
}

func blockTransactionProjection(block Block) BlockTransactionProjection {
	hashes := make([]string, len(block.Transactions))
	fees := make([]int64, len(block.Transactions))
	for i := range block.Transactions {
		hashes[i] = block.Transactions[i].Hash
		fees[i] = block.Transactions[i].Fee
	}
	logs := cloneReadBlockLogs(block)
	block.Transactions = nil
	return BlockTransactionProjection{Block: block, Hashes: hashes, Fees: fees, Logs: logs}
}

// DetachedCopy returns a block whose transaction details are owned by the caller.
// The caller must hold the source's read lock or own the original block.
func (block Block) DetachedCopy() Block {
	if block.Transactions == nil {
		return block
	}

	txs := make([]Transaction, len(block.Transactions))
	copy(txs, block.Transactions)
	DetachTransactionDetails(txs)
	block.Transactions = txs
	return block
}

// DetachTransactionDetails copies the nested fields in caller-owned rows.
// The caller must keep those fields stable until the copy completes.
func DetachTransactionDetails(txs []Transaction) {
	var flowCount, logCount, topicCount int
	for i := range txs {
		tx := &txs[i]
		flowCount += len(tx.LotFlows)
		logCount += len(tx.Logs)
		for j := range tx.Logs {
			topicCount += len(tx.Logs[j].Topics)
		}
	}

	flows := make([]LotFlow, flowCount)
	logs := make([]EVMLog, logCount)
	topics := make([]string, topicCount)
	for i := range txs {
		tx := &txs[i]
		// Limit each slice's capacity so appending cannot overwrite a neighbor.
		if count := len(tx.LotFlows); count > 0 {
			detached := flows[:count:count]
			copy(detached, tx.LotFlows)
			tx.LotFlows = detached
			flows = flows[count:]
		} else if tx.LotFlows != nil {
			tx.LotFlows = []LotFlow{}
		}
		if count := len(tx.Logs); count > 0 {
			detached := logs[:count:count]
			copy(detached, tx.Logs)
			tx.Logs = detached
			logs = logs[count:]
		} else if tx.Logs != nil {
			tx.Logs = []EVMLog{}
		}
		for j := range tx.Logs {
			log := &tx.Logs[j]
			if count := len(log.Topics); count > 0 {
				detached := topics[:count:count]
				copy(detached, log.Topics)
				log.Topics = detached
				topics = topics[count:]
			} else if log.Topics != nil {
				log.Topics = []string{}
			}
		}
	}
}
