package dex

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/big"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"golang.org/x/crypto/sha3"
)

type EVMPollerConfig struct {
	RPCURL        string
	Factory       string
	StartBlock    uint64
	Confirmations uint64
	BlockRange    uint64
	ReorgDepth    uint64
	CursorPath    string
	CursorSecret  []byte
	PollInterval  time.Duration
	Client        *http.Client
}

type poolIdentity struct {
	Address      string `json:"address"`
	Token0       string `json:"token0"`
	Token1       string `json:"token1"`
	CreatedBlock uint64 `json:"createdBlock"`
}

type pollCursor struct {
	SchemaVersion int            `json:"schemaVersion"`
	ChainID       uint64         `json:"chainId,omitempty"`
	Factory       string         `json:"factory,omitempty"`
	StartBlock    uint64         `json:"startBlock,omitempty"`
	NextBlock     uint64         `json:"nextBlock"`
	LastBlockHash string         `json:"lastBlockHash"`
	Pools         []poolIdentity `json:"pools"`
	PendingRewind *rewindIntent  `json:"pendingRewind,omitempty"`
}

type rewindIntent struct {
	From       uint64 `json:"from"`
	AnchorHash string `json:"anchorHash"`
}

type cursorEnvelope struct {
	Cursor    pollCursor `json:"cursor"`
	Integrity string     `json:"integrity"`
}

type EVMPoller struct {
	mu                sync.Mutex
	store             *Store
	cfg               EVMPollerConfig
	cursor            pollCursor
	rewindIntentSaved bool
	verifiedAt        time.Time
}

// WithMarketRead keeps a read in the same critical section as polling. A
// partial event/cursor write is never observable through a guarded handler.
// This is a single-process boundary, not a cross-process or rollback fence.
func (poller *EVMPoller) WithMarketRead(read func()) bool {
	poller.mu.Lock()
	defer poller.mu.Unlock()
	maxAge := 3 * poller.cfg.PollInterval
	if maxAge < 30*time.Second {
		maxAge = 30 * time.Second
	}
	age := time.Since(poller.verifiedAt)
	if poller.verifiedAt.IsZero() || age < 0 || age > maxAge {
		return false
	}
	read()
	return true
}

type evmLog struct {
	Address     string   `json:"address"`
	Topics      []string `json:"topics"`
	Data        string   `json:"data"`
	BlockNumber string   `json:"blockNumber"`
	BlockHash   string   `json:"blockHash"`
	TxHash      string   `json:"transactionHash"`
	LogIndex    string   `json:"logIndex"`
	Removed     bool     `json:"removed"`
}

type evmBlock struct {
	Number    string `json:"number"`
	Hash      string `json:"hash"`
	Timestamp string `json:"timestamp"`
}

var eventTopics = map[string]string{
	"pool-created": eventTopic("PoolCreated(address,address,address,uint256)"),
	"mint":         eventTopic("Mint(address,uint256,uint256,address)"),
	"burn":         eventTopic("Burn(address,uint256,uint256,address)"),
	"swap":         eventTopic("Swap(address,address,uint256,uint256,address)"),
	"sync":         eventTopic("Sync(uint112,uint112)"),
	"fees":         eventTopic("ProtocolFeesClaimed(address,uint256,uint256)"),
	"transfer":     eventTopic("Transfer(address,address,uint256)"),
}
var cumulativePriceSelector = functionSelector("currentCumulativePrices()")
var baseSwapFeeSelector = functionSelector("baseSwapFeeBps()")
var lpProtectionSelector = functionSelector("lpProtection()")

func NewEVMPoller(store *Store, cfg EVMPollerConfig) (*EVMPoller, error) {
	if store == nil || strings.TrimSpace(cfg.RPCURL) == "" || !addressPattern.MatchString(cfg.Factory) || cfg.StartBlock == 0 {
		return nil, errors.New("store, RPC URL, factory, and positive start block are required")
	}
	for _, event := range store.Events() {
		if event.ContractVersion != "ynx-dex-cpmm-v1" {
			return nil, errors.New("EVM poller refuses a state store containing another authority source")
		}
	}
	if len(cfg.CursorSecret) < 32 || strings.TrimSpace(cfg.CursorPath) == "" {
		return nil, errors.New("cursor path and 32-byte cursor secret are required")
	}
	if cfg.Confirmations == 0 {
		cfg.Confirmations = 12
	}
	if cfg.BlockRange == 0 {
		cfg.BlockRange = 500
	}
	if cfg.BlockRange > 2_000 {
		return nil, errors.New("block range exceeds safety limit")
	}
	if cfg.ReorgDepth == 0 {
		cfg.ReorgDepth = 32
	}
	if cfg.PollInterval == 0 {
		cfg.PollInterval = 5 * time.Second
	}
	if cfg.Client == nil {
		cfg.Client = &http.Client{Timeout: 12 * time.Second}
	}
	poller := &EVMPoller{store: store, cfg: cfg, cursor: pollCursor{SchemaVersion: 4, ChainID: ChainID, Factory: strings.ToLower(cfg.Factory), StartBlock: cfg.StartBlock, NextBlock: cfg.StartBlock, Pools: []poolIdentity{}}}
	if err := poller.loadCursor(); err != nil {
		return nil, err
	}
	if poller.cursor.PendingRewind != nil {
		poller.rewindIntentSaved = true
		if err := poller.finishPendingRewind(); err != nil {
			return nil, err
		}
	}
	return poller, nil
}

func (poller *EVMPoller) Run(ctx context.Context) error {
	ticker := time.NewTicker(poller.cfg.PollInterval)
	defer ticker.Stop()
	for {
		if _, err := poller.PollOnce(ctx); err != nil {
			return err
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-ticker.C:
		}
	}
}

// PollOnce processes at most one bounded confirmed range. It returns true when
// the durable cursor advanced.
func (poller *EVMPoller) PollOnce(ctx context.Context) (advanced bool, resultErr error) {
	poller.mu.Lock()
	defer poller.mu.Unlock()
	poller.verifiedAt = time.Time{}
	defer func() {
		if recovered := recover(); recovered != nil {
			panic(recovered)
		}
		if resultErr != nil || poller.cursor.PendingRewind != nil {
			return
		}
		// Even a successful empty poll cannot clear a prior ambiguous write.
		for _, event := range poller.store.Events() {
			if event.ContractVersion == "ynx-dex-cpmm-v1" && event.BlockNumber >= poller.cursor.NextBlock {
				advanced = false
				resultErr = errors.New("unresolved EVM events beyond durable cursor")
				return
			}
		}
		poller.verifiedAt = time.Now()
	}()
	if err := poller.finishPendingRewind(); err != nil {
		return false, err
	}
	var chain string
	if err := poller.rpc(ctx, "eth_chainId", []any{}, &chain); err != nil {
		return false, err
	}
	chainID, err := parseQuantity(chain)
	if err != nil || chainID != ChainID {
		return false, errors.New("EVM RPC chain identity mismatch")
	}
	var headHex string
	if err := poller.rpc(ctx, "eth_blockNumber", []any{}, &headHex); err != nil {
		return false, err
	}
	head, err := parseQuantity(headHex)
	if err != nil {
		return false, err
	}
	if head < poller.cfg.Confirmations {
		return false, nil
	}
	safeHead := head - poller.cfg.Confirmations
	if err := poller.recoverReorg(ctx); err != nil {
		return false, err
	}
	if poller.cursor.NextBlock > safeHead {
		return false, nil
	}
	// Newly discovered pools and a speculative cursor belong to this poll. A
	// later RPC or persistence failure must not make them authoritative in RAM.
	// Any already persisted events remain and are replayed idempotently.
	before := poller.cursor
	before.Pools = append([]poolIdentity(nil), poller.cursor.Pools...)
	committed := false
	defer func() {
		if !committed {
			poller.cursor = before
		}
	}()
	end := safeHead
	if safeHead-poller.cursor.NextBlock >= poller.cfg.BlockRange-1 {
		end = poller.cursor.NextBlock + poller.cfg.BlockRange - 1
	}
	if end == ^uint64(0) {
		return false, errors.New("confirmed block cursor exceeds supported range")
	}
	// Pin an observed range endpoint before reading any logs or eth_call
	// results. A later endpoint check detects a moving honest RPC view before
	// any event file or cursor is changed; it is not a proof of RPC honesty.
	startAnchor, err := poller.block(ctx, end)
	if err != nil {
		return false, err
	}

	factoryLogs, err := poller.getLogs(ctx, poller.cursor.NextBlock, end, poller.cfg.Factory)
	if err != nil {
		return false, err
	}
	createdEvents := make([]Event, 0)
	for _, log := range factoryLogs {
		if len(log.Topics) == 0 || !strings.EqualFold(log.Topics[0], eventTopics["pool-created"]) {
			continue
		}
		pool, event, err := poller.decodePoolCreated(ctx, log)
		if err != nil {
			return false, err
		}
		if !poller.hasPool(pool.Address) {
			poller.cursor.Pools = append(poller.cursor.Pools, pool)
		}
		createdEvents = append(createdEvents, event)
	}
	sort.Slice(poller.cursor.Pools, func(i, j int) bool { return poller.cursor.Pools[i].Address < poller.cursor.Pools[j].Address })
	addresses := make([]string, 0, len(poller.cursor.Pools))
	for _, pool := range poller.cursor.Pools {
		addresses = append(addresses, pool.Address)
	}
	poolLogs := []evmLog{}
	for start := 0; start < len(addresses); start += 100 {
		stop := start + 100
		if stop > len(addresses) {
			stop = len(addresses)
		}
		chunk, readErr := poller.getLogs(ctx, poller.cursor.NextBlock, end, addresses[start:stop])
		poolLogs = append(poolLogs, chunk...)
		err = readErr
		if err != nil {
			return false, err
		}
	}
	events, err := poller.decodePoolLogs(ctx, poolLogs)
	if err != nil {
		return false, err
	}
	all := append(createdEvents, events...)
	sort.Slice(all, func(i, j int) bool {
		if all[i].BlockNumber == all[j].BlockNumber {
			return all[i].LogIndex < all[j].LogIndex
		}
		return all[i].BlockNumber < all[j].BlockNumber
	})
	block, err := poller.block(ctx, end)
	if err != nil {
		return false, err
	}
	if !strings.EqualFold(startAnchor.Hash, block.Hash) {
		return false, errors.New("EVM range endpoint changed during observation")
	}
	// The endpoint can be stable while a reorg happened immediately after the
	// earlier recoverReorg check. Do not attach this range to an old cursor.
	if poller.cursor.NextBlock > poller.cfg.StartBlock {
		previous, err := poller.block(ctx, poller.cursor.NextBlock-1)
		if err != nil {
			return false, err
		}
		if !strings.EqualFold(previous.Hash, poller.cursor.LastBlockHash) {
			return false, errors.New("EVM cursor anchor changed during observation")
		}
	}
	if _, err := poller.store.appendEVMRange(all, poller.cursor.NextBlock, end); err != nil {
		return false, err
	}
	poller.cursor.NextBlock = end + 1
	poller.cursor.LastBlockHash = block.Hash
	if err := poller.persistCursor(); err != nil {
		return false, err
	}
	committed = true
	return true, nil
}

func (poller *EVMPoller) recoverReorg(ctx context.Context) error {
	if poller.cursor.NextBlock <= poller.cfg.StartBlock || poller.cursor.LastBlockHash == "" {
		return nil
	}
	previous := poller.cursor.NextBlock - 1
	block, err := poller.block(ctx, previous)
	if err != nil {
		return err
	}
	if strings.EqualFold(block.Hash, poller.cursor.LastBlockHash) {
		return nil
	}
	// A configured depth is not evidence of a common ancestor. Find an
	// observed canonical block whose old hash was actually persisted with an
	// event; its hash commits to its ancestors. If no such anchor is available,
	// replay from the configured start rather than retaining unverified history.
	rewind := poller.cfg.StartBlock
	anchorHash := ""
	events := poller.store.Events()
	for i := len(events) - 1; i >= 0; i-- {
		event := events[i]
		if event.BlockNumber < poller.cfg.StartBlock || event.BlockNumber >= previous || !hashPattern.MatchString(event.BlockHash) {
			continue
		}
		anchor, readErr := poller.block(ctx, event.BlockNumber)
		if readErr != nil {
			return readErr
		}
		if strings.EqualFold(anchor.Hash, event.BlockHash) {
			rewind = event.BlockNumber + 1
			anchorHash = anchor.Hash
			break
		}
	}
	// Do not rewrite the store on observations spanning two different heads.
	// This detects a moving or inconsistent RPC during ancestor selection; it
	// is not a substitute for a trusted, atomic chain snapshot.
	confirmed, err := poller.block(ctx, previous)
	if err != nil {
		return err
	}
	if !strings.EqualFold(confirmed.Hash, block.Hash) {
		return errors.New("EVM block changed during reorg observation")
	}
	poller.cursor.PendingRewind = &rewindIntent{From: rewind, AnchorHash: anchorHash}
	poller.rewindIntentSaved = false
	return poller.finishPendingRewind()
}

// finishPendingRewind repeats only the already-selected local rewind. The
// marker and event store are separate files; this is process-crash recovery,
// not a power-loss, anti-rollback or multi-process transaction guarantee.
func (poller *EVMPoller) finishPendingRewind() error {
	intent := poller.cursor.PendingRewind
	if intent == nil {
		return nil
	}
	if !poller.rewindIntentSaved {
		if err := poller.persistCursor(); err != nil {
			return err
		}
		poller.rewindIntentSaved = true
	}
	if intent.From > poller.cfg.StartBlock {
		found := false
		for _, event := range poller.store.Events() {
			if event.ContractVersion == "ynx-dex-cpmm-v1" && event.BlockNumber == intent.From-1 && strings.EqualFold(event.BlockHash, intent.AnchorHash) {
				found = true
				break
			}
		}
		if !found {
			return errors.New("pending EVM rewind anchor is absent from event store")
		}
	}
	if err := poller.store.Rewind(intent.From); err != nil {
		return err
	}
	before := poller.cursor
	kept := make([]poolIdentity, 0, len(poller.cursor.Pools))
	for _, pool := range poller.cursor.Pools {
		if pool.CreatedBlock < intent.From {
			kept = append(kept, pool)
		}
	}
	poller.cursor.Pools = kept
	poller.cursor.NextBlock, poller.cursor.LastBlockHash = intent.From, intent.AnchorHash
	poller.cursor.PendingRewind = nil
	if err := poller.persistCursor(); err != nil {
		poller.cursor = before
		return err
	}
	poller.rewindIntentSaved = false
	return nil
}

func (poller *EVMPoller) decodePoolCreated(ctx context.Context, log evmLog) (poolIdentity, Event, error) {
	block, index, err := validateLog(log)
	if err != nil || len(log.Topics) != 3 {
		return poolIdentity{}, Event{}, errors.New("invalid PoolCreated log")
	}
	words, err := dataWords(log.Data)
	if err != nil || len(words) != 2 {
		return poolIdentity{}, Event{}, errors.New("invalid PoolCreated data")
	}
	token0, token1, poolAddress := topicAddress(log.Topics[1]), topicAddress(log.Topics[2]), wordAddress(words[0])
	if !addressPattern.MatchString(token0) || !addressPattern.MatchString(token1) || !addressPattern.MatchString(poolAddress) || strings.ToLower(token0) >= strings.ToLower(token1) {
		return poolIdentity{}, Event{}, errors.New("invalid PoolCreated identity")
	}
	timestamp, err := poller.blockTime(ctx, block, log.BlockHash)
	if err != nil {
		return poolIdentity{}, Event{}, err
	}
	pool := poolIdentity{Address: strings.ToLower(poolAddress), Token0: strings.ToLower(token0), Token1: strings.ToLower(token1), CreatedBlock: block}
	fee, err := poller.staticPoolFee(ctx, pool.Address, block)
	if err != nil {
		return poolIdentity{}, Event{}, err
	}
	event := baseEvent(log, block, index, timestamp, pool, "pool-created")
	event.FeeBps = fee
	return pool, event, nil
}

func (poller *EVMPoller) decodePoolLogs(ctx context.Context, logs []evmLog) ([]Event, error) {
	sort.Slice(logs, func(i, j int) bool {
		bi, _ := parseQuantity(logs[i].BlockNumber)
		bj, _ := parseQuantity(logs[j].BlockNumber)
		if bi == bj {
			li, _ := parseQuantity(logs[i].LogIndex)
			lj, _ := parseQuantity(logs[j].LogIndex)
			return li < lj
		}
		return bi < bj
	})
	reserves := map[string][2]string{}
	type lpMintTransfer struct{ to, amount string }
	lpMint, lpBurn := map[string]lpMintTransfer{}, map[string]string{}
	poolFees := map[string]uint16{}
	result := make([]Event, 0, len(logs))
	for _, log := range logs {
		if log.Removed || len(log.Topics) == 0 {
			continue
		}
		pool, ok := poller.pool(log.Address)
		if !ok {
			return nil, errors.New("log from unknown pool")
		}
		block, index, err := validateLog(log)
		if err != nil {
			return nil, err
		}
		timestamp, err := poller.blockTime(ctx, block, log.BlockHash)
		if err != nil {
			return nil, err
		}
		words, err := dataWords(log.Data)
		if err != nil {
			return nil, err
		}
		event := baseEvent(log, block, index, timestamp, pool, "")
		fee, found := poolFees[pool.Address]
		if !found {
			fee, err = poller.staticPoolFee(ctx, pool.Address, block)
			if err != nil {
				return nil, err
			}
			poolFees[pool.Address] = fee
		}
		event.FeeBps = fee
		key := strings.ToLower(log.TxHash + ":" + log.Address)
		switch strings.ToLower(log.Topics[0]) {
		case strings.ToLower(eventTopics["transfer"]):
			if len(log.Topics) != 3 || len(words) != 1 {
				return nil, errors.New("invalid LP Transfer log")
			}
			event.Type, event.Account, event.ToAccount, event.LPAmount = "lp-transfer", topicAddress(log.Topics[1]), topicAddress(log.Topics[2]), wordDecimal(words[0])
			if !addressPattern.MatchString(event.Account) || !addressPattern.MatchString(event.ToAccount) {
				return nil, errors.New("invalid LP Transfer address topic")
			}
			if isZeroAddress(event.Account) {
				lpMint[key] = lpMintTransfer{to: event.ToAccount, amount: event.LPAmount}
			} else if isZeroAddress(event.ToAccount) && strings.EqualFold(event.Account, pool.Address) {
				lpBurn[key] = event.LPAmount
			}
		case strings.ToLower(eventTopics["sync"]):
			if len(words) != 2 {
				return nil, errors.New("invalid Sync log")
			}
			reserves[key] = [2]string{wordDecimal(words[0]), wordDecimal(words[1])}
			event.Type = "sync"
			price0, price1, readErr := poller.cumulativePrices(ctx, pool.Address, block)
			if readErr != nil {
				return nil, readErr
			}
			event.Price0Cumulative, event.Price1Cumulative = price0, price1
		case strings.ToLower(eventTopics["mint"]):
			if len(log.Topics) != 3 || len(words) != 2 {
				return nil, errors.New("invalid Mint log")
			}
			event.Type, event.Account, event.Amount0, event.Amount1 = "liquidity-add", topicAddress(log.Topics[2]), wordDecimal(words[0]), wordDecimal(words[1])
			mint, ok := lpMint[key]
			if !ok || !strings.EqualFold(mint.to, event.Account) {
				return nil, errors.New("Mint has no matching preceding LP issuance")
			}
			event.LPAmount = mint.amount
			delete(lpMint, key)
		case strings.ToLower(eventTopics["burn"]):
			if len(log.Topics) != 3 || len(words) != 2 {
				return nil, errors.New("invalid Burn log")
			}
			event.Type, event.Account, event.Amount0, event.Amount1 = "liquidity-remove", topicAddress(log.Topics[2]), wordDecimal(words[0]), wordDecimal(words[1])
			amount, ok := lpBurn[key]
			if !ok {
				return nil, errors.New("Burn has no matching preceding pool LP burn")
			}
			event.LPAmount = amount
			delete(lpBurn, key)
		case strings.ToLower(eventTopics["swap"]):
			if len(log.Topics) != 4 || len(words) != 2 {
				return nil, errors.New("invalid Swap log")
			}
			tokenIn, amountIn, amountOut := topicAddress(log.Topics[2]), wordDecimal(words[0]), wordDecimal(words[1])
			event.Type, event.Account = "swap", topicAddress(log.Topics[3])
			fee := new(big.Int)
			fee.SetString(amountIn, 10)
			fee.Mul(fee, new(big.Int).SetUint64(uint64(event.FeeBps)))
			fee.Div(fee, big.NewInt(10_000))
			if strings.EqualFold(tokenIn, pool.Token0) {
				event.Amount0, event.Amount1, event.Fee0 = amountIn, "-"+amountOut, fee.String()
			} else if strings.EqualFold(tokenIn, pool.Token1) {
				event.Amount0, event.Amount1, event.Fee1 = "-"+amountOut, amountIn, fee.String()
			} else {
				return nil, errors.New("Swap token is outside pool")
			}
		case strings.ToLower(eventTopics["fees"]):
			if len(log.Topics) != 2 || len(words) != 2 {
				return nil, errors.New("invalid ProtocolFeesClaimed log")
			}
			event.Type, event.Account, event.Amount0, event.Amount1, event.Fee0, event.Fee1 = "protocol-fee-claimed", topicAddress(log.Topics[1]), wordDecimal(words[0]), wordDecimal(words[1]), wordDecimal(words[0]), wordDecimal(words[1])
			event.Reserve0, event.Reserve1 = "", ""
		default:
			continue
		}
		values, hasReserves := reserves[key]
		if hasReserves && (event.Type == "sync" || event.Type == "swap" || event.Type == "liquidity-add" || event.Type == "liquidity-remove") {
			event.Reserve0, event.Reserve1 = values[0], values[1]
		}
		if (event.Type == "swap" || event.Type == "liquidity-add" || event.Type == "liquidity-remove") && !hasReserves {
			return nil, errors.New("state-changing pool event is missing its preceding Sync")
		}
		if event.Type == "swap" || event.Type == "liquidity-add" || event.Type == "liquidity-remove" {
			delete(reserves, key)
		} else if event.Type != "sync" {
			// Only a directly preceding pool Sync can describe a subsequent
			// state-changing event. Other pool logs break that association.
			delete(reserves, key)
		}
		if err := event.Validate(); err != nil {
			return nil, fmt.Errorf("decoded event validation: %w", err)
		}
		result = append(result, event)
	}
	return result, nil
}

func baseEvent(log evmLog, block, index uint64, timestamp time.Time, pool poolIdentity, kind string) Event {
	return Event{ID: strings.ToLower(log.TxHash) + ":" + strconv.FormatUint(index, 10), ChainID: ChainID, ContractVersion: "ynx-dex-cpmm-v1", BlockNumber: block, BlockHash: strings.ToLower(log.BlockHash), TxHash: strings.ToLower(log.TxHash), LogIndex: index, Type: kind, Pool: strings.ToLower(pool.Address), Token0: strings.ToLower(pool.Token0), Token1: strings.ToLower(pool.Token1), Amount0: "0", Amount1: "0", LPAmount: "0", Fee0: "0", Fee1: "0", Timestamp: timestamp}
}

// The factory's CPMM pool exposes immutable base fee and protection fields.
// Protected pools assess a transaction-dependent fee; it cannot be inferred
// from Swap alone, so those pools require their original assessment evidence.
func (poller *EVMPoller) staticPoolFee(ctx context.Context, pool string, block uint64) (uint16, error) {
	read := func(selector string) (string, error) {
		var encoded string
		if err := poller.rpc(ctx, "eth_call", []any{map[string]string{"to": pool, "data": selector}, hexQuantity(block)}, &encoded); err != nil {
			return "", err
		}
		words, err := dataWords(encoded)
		if err != nil || len(words) != 1 {
			return "", errors.New("invalid pool fee metadata response")
		}
		return words[0], nil
	}
	protectionWord, err := read(lpProtectionSelector)
	if err != nil {
		return 0, err
	}
	protection := wordAddress(protectionWord)
	if !addressPattern.MatchString(protection) {
		return 0, errors.New("invalid pool protection address")
	}
	if !isZeroAddress(protection) {
		return 0, errors.New("protected pool requires original dynamic fee evidence")
	}
	feeWord, err := read(baseSwapFeeSelector)
	if err != nil {
		return 0, err
	}
	fee, ok := new(big.Int).SetString(feeWord, 16)
	if !ok || !fee.IsUint64() || fee.Uint64() > 100 {
		return 0, errors.New("invalid pool base fee")
	}
	return uint16(fee.Uint64()), nil
}

func (poller *EVMPoller) getLogs(ctx context.Context, from, to uint64, address any) ([]evmLog, error) {
	var logs []evmLog
	err := poller.rpc(ctx, "eth_getLogs", []any{map[string]any{"fromBlock": hexQuantity(from), "toBlock": hexQuantity(to), "address": address}}, &logs)
	if err != nil {
		return nil, err
	}
	if err := validateFetchedLogs(logs, from, to, address); err != nil {
		return nil, err
	}
	return logs, nil
}

// An RPC filter is a request, not evidence that the response obeyed it. Do
// not accept another range or contract into the confirmed index.
func validateFetchedLogs(logs []evmLog, from, to uint64, address any) error {
	if from == 0 || to < from {
		return errors.New("invalid confirmed log range")
	}
	allowed := make(map[string]struct{})
	add := func(value string) error {
		if !addressPattern.MatchString(value) {
			return errors.New("invalid requested log address")
		}
		allowed[strings.ToLower(value)] = struct{}{}
		return nil
	}
	switch value := address.(type) {
	case string:
		if err := add(value); err != nil {
			return err
		}
	case []string:
		if len(value) == 0 {
			return errors.New("empty requested log addresses")
		}
		for _, item := range value {
			if err := add(item); err != nil {
				return err
			}
		}
	default:
		return errors.New("unsupported requested log addresses")
	}
	for _, log := range logs {
		if log.Removed {
			return errors.New("RPC returned removed log inside confirmed range")
		}
		height, _, err := validateLog(log)
		if err != nil || height < from || height > to {
			return errors.New("RPC returned invalid or out-of-range log")
		}
		if _, ok := allowed[strings.ToLower(log.Address)]; !ok {
			return errors.New("RPC returned log from unrequested address")
		}
	}
	return nil
}

func (poller *EVMPoller) block(ctx context.Context, number uint64) (evmBlock, error) {
	var block evmBlock
	if err := poller.rpc(ctx, "eth_getBlockByNumber", []any{hexQuantity(number), false}, &block); err != nil {
		return block, err
	}
	observed, err := parseQuantity(block.Number)
	if err != nil || observed != number || !hashPattern.MatchString(block.Hash) {
		return block, errors.New("invalid EVM block identity")
	}
	return block, nil
}

func (poller *EVMPoller) blockTime(ctx context.Context, number uint64, expectedHash string) (time.Time, error) {
	block, err := poller.block(ctx, number)
	if err != nil {
		return time.Time{}, err
	}
	if !hashPattern.MatchString(expectedHash) || !strings.EqualFold(block.Hash, expectedHash) {
		return time.Time{}, errors.New("log block identity changed during observation")
	}
	seconds, err := parseQuantity(block.Timestamp)
	if err != nil {
		return time.Time{}, err
	}
	if seconds > uint64(1<<63-1) {
		return time.Time{}, errors.New("EVM block timestamp overflows signed seconds")
	}
	return time.Unix(int64(seconds), 0).UTC(), nil
}

func (poller *EVMPoller) cumulativePrices(ctx context.Context, pool string, block uint64) (string, string, error) {
	var encoded string
	if err := poller.rpc(ctx, "eth_call", []any{map[string]string{"to": pool, "data": cumulativePriceSelector}, hexQuantity(block)}, &encoded); err != nil {
		return "", "", err
	}
	words, err := dataWords(encoded)
	if err != nil || len(words) != 3 {
		return "", "", errors.New("invalid cumulative-price eth_call response")
	}
	return wordDecimal(words[0]), wordDecimal(words[1]), nil
}

func (poller *EVMPoller) rpc(ctx context.Context, method string, params any, output any) error {
	body, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": "ynx-dex", "method": method, "params": params})
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, poller.cfg.RPCURL, bytes.NewReader(body))
	if err != nil {
		return err
	}
	request.Header.Set("Content-Type", "application/json")
	response, err := poller.cfg.Client.Do(request)
	if err != nil {
		return err
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return fmt.Errorf("EVM RPC HTTP %d", response.StatusCode)
	}
	const maxRPCResponse = 8 << 20
	data, err := io.ReadAll(io.LimitReader(response.Body, maxRPCResponse+1))
	if err != nil {
		return err
	}
	if len(data) > maxRPCResponse {
		return errors.New("EVM RPC response exceeds 8 MiB")
	}
	var envelope struct {
		JSONRPC string          `json:"jsonrpc"`
		ID      any             `json:"id"`
		Result  json.RawMessage `json:"result"`
		Error   *struct {
			Code    int    `json:"code"`
			Message string `json:"message"`
		} `json:"error"`
	}
	if err := json.Unmarshal(data, &envelope); err != nil {
		return err
	}
	id, idOK := envelope.ID.(string)
	if envelope.JSONRPC != "2.0" || !idOK || id != "ynx-dex" || envelope.Error != nil || len(envelope.Result) == 0 {
		return fmt.Errorf("EVM RPC %s failed", method)
	}
	return json.Unmarshal(envelope.Result, output)
}

func (poller *EVMPoller) loadCursor() error {
	data, err := os.ReadFile(poller.cfg.CursorPath)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	var envelope cursorEnvelope
	if err := decodeExact(data, &envelope); err != nil {
		return err
	}
	payload, _ := json.Marshal(envelope.Cursor)
	mac := hmac.New(sha256.New, poller.cfg.CursorSecret)
	_, _ = mac.Write(payload)
	if !hmac.Equal([]byte(envelope.Integrity), []byte(hex.EncodeToString(mac.Sum(nil)))) {
		return errors.New("EVM cursor integrity verification failed")
	}
	// Version 2 may have persisted LP associations and reserve snapshots under
	// the older decoder. Its HMAC proves file integrity, not corrected semantics.
	if envelope.Cursor.SchemaVersion == 2 || envelope.Cursor.SchemaVersion == 3 {
		return errors.New("legacy EVM cursor requires explicit original-history recovery")
	}
	if envelope.Cursor.SchemaVersion != 4 || envelope.Cursor.ChainID != ChainID || !strings.EqualFold(envelope.Cursor.Factory, poller.cfg.Factory) || envelope.Cursor.StartBlock != poller.cfg.StartBlock || envelope.Cursor.NextBlock < poller.cfg.StartBlock {
		return errors.New("EVM cursor source binding unavailable or mismatched")
	}
	if envelope.Cursor.NextBlock > envelope.Cursor.StartBlock && !hashPattern.MatchString(envelope.Cursor.LastBlockHash) {
		return errors.New("EVM cursor lacks last block identity")
	}
	if intent := envelope.Cursor.PendingRewind; intent != nil {
		if intent.From < envelope.Cursor.StartBlock || intent.From >= envelope.Cursor.NextBlock || (intent.From == envelope.Cursor.StartBlock && intent.AnchorHash != "") || (intent.From > envelope.Cursor.StartBlock && !hashPattern.MatchString(intent.AnchorHash)) {
			return errors.New("invalid pending EVM rewind")
		}
	}
	seen := make(map[string]struct{}, len(envelope.Cursor.Pools))
	for _, pool := range envelope.Cursor.Pools {
		if !addressPattern.MatchString(pool.Address) || !addressPattern.MatchString(pool.Token0) || !addressPattern.MatchString(pool.Token1) || strings.ToLower(pool.Token0) >= strings.ToLower(pool.Token1) || pool.CreatedBlock < poller.cfg.StartBlock || pool.CreatedBlock >= envelope.Cursor.NextBlock {
			return errors.New("invalid pool in EVM cursor")
		}
		key := strings.ToLower(pool.Address)
		if _, ok := seen[key]; ok {
			return errors.New("duplicate pool in EVM cursor")
		}
		seen[key] = struct{}{}
	}
	poller.cursor = envelope.Cursor
	return nil
}

func (poller *EVMPoller) persistCursor() error {
	payload, _ := json.Marshal(poller.cursor)
	mac := hmac.New(sha256.New, poller.cfg.CursorSecret)
	_, _ = mac.Write(payload)
	data, err := json.MarshalIndent(cursorEnvelope{Cursor: poller.cursor, Integrity: hex.EncodeToString(mac.Sum(nil))}, "", "  ")
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(poller.cfg.CursorPath), 0o700); err != nil {
		return err
	}
	temp, err := os.CreateTemp(filepath.Dir(poller.cfg.CursorPath), ".dex-cursor-*")
	if err != nil {
		return err
	}
	name := temp.Name()
	defer os.Remove(name)
	if err := temp.Chmod(0o600); err != nil {
		temp.Close()
		return err
	}
	if _, err := temp.Write(data); err != nil {
		temp.Close()
		return err
	}
	if err := temp.Sync(); err != nil {
		temp.Close()
		return err
	}
	if err := temp.Close(); err != nil {
		return err
	}
	return os.Rename(name, poller.cfg.CursorPath)
}

func (poller *EVMPoller) hasPool(address string) bool { _, ok := poller.pool(address); return ok }
func (poller *EVMPoller) pool(address string) (poolIdentity, bool) {
	for _, pool := range poller.cursor.Pools {
		if strings.EqualFold(pool.Address, address) {
			return pool, true
		}
	}
	return poolIdentity{}, false
}
func validateLog(log evmLog) (uint64, uint64, error) {
	block, e1 := parseQuantity(log.BlockNumber)
	index, e2 := parseQuantity(log.LogIndex)
	if e1 != nil || e2 != nil || block == 0 || !hashPattern.MatchString(log.BlockHash) || !hashPattern.MatchString(log.TxHash) || !addressPattern.MatchString(log.Address) {
		return 0, 0, errors.New("invalid EVM log identity")
	}
	return block, index, nil
}
func dataWords(data string) ([]string, error) {
	raw := strings.TrimPrefix(data, "0x")
	if len(raw)%64 != 0 {
		return nil, errors.New("invalid ABI data")
	}
	result := make([]string, 0, len(raw)/64)
	for len(raw) > 0 {
		word := raw[:64]
		if _, err := hex.DecodeString(word); err != nil {
			return nil, err
		}
		result = append(result, word)
		raw = raw[64:]
	}
	return result, nil
}
func wordDecimal(word string) string {
	value := new(big.Int)
	value.SetString(word, 16)
	return value.String()
}
func wordAddress(word string) string {
	if len(word) != 64 || word[:24] != strings.Repeat("0", 24) {
		return ""
	}
	if _, err := hex.DecodeString(word); err != nil {
		return ""
	}
	return "0x" + word[24:]
}
func topicAddress(topic string) string {
	if !strings.HasPrefix(topic, "0x") {
		return ""
	}
	return wordAddress(topic[2:])
}
func isZeroAddress(value string) bool {
	return strings.EqualFold(value, "0x0000000000000000000000000000000000000000")
}
func parseQuantity(value string) (uint64, error) {
	if !strings.HasPrefix(value, "0x") || len(value) < 3 {
		return 0, errors.New("invalid hex quantity")
	}
	return strconv.ParseUint(value[2:], 16, 64)
}
func hexQuantity(value uint64) string { return fmt.Sprintf("0x%x", value) }
func eventTopic(signature string) string {
	hash := sha3.NewLegacyKeccak256()
	_, _ = hash.Write([]byte(signature))
	return "0x" + hex.EncodeToString(hash.Sum(nil))
}
func functionSelector(signature string) string {
	hash := sha3.NewLegacyKeccak256()
	_, _ = hash.Write([]byte(signature))
	return "0x" + hex.EncodeToString(hash.Sum(nil)[:4])
}
