package dex

import (
	"bytes"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/big"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/internal/accountaddress"
)

type storePayload struct {
	SchemaVersion int     `json:"schemaVersion"`
	Sequence      uint64  `json:"sequence"`
	Events        []Event `json:"events"`
}

type storeEnvelope struct {
	Payload   storePayload `json:"payload"`
	Integrity string       `json:"integrity"`
}

type Store struct {
	mu     sync.RWMutex
	path   string
	secret []byte
	state  storePayload
}

func OpenStore(path string, secret []byte) (*Store, error) {
	if len(secret) < 32 {
		return nil, errors.New("DEX state HMAC secret must contain at least 32 bytes")
	}
	store := &Store{path: path, secret: append([]byte(nil), secret...), state: storePayload{SchemaVersion: 1, Events: []Event{}}}
	data, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return store, nil
	}
	if err != nil {
		return nil, err
	}
	var envelope storeEnvelope
	if err := decodeExact(data, &envelope); err != nil {
		return nil, fmt.Errorf("decode DEX state: %w", err)
	}
	if envelope.Payload.SchemaVersion != 1 || !hmac.Equal([]byte(envelope.Integrity), []byte(store.integrity(envelope.Payload))) {
		return nil, errors.New("DEX state integrity verification failed")
	}
	blocks := make(map[uint64]string)
	positions := make(map[uint64]map[uint64]struct{})
	ids := make(map[string]struct{})
	pools := make(map[string]Event)
	for _, event := range envelope.Payload.Events {
		if err := event.Validate(); err != nil {
			return nil, fmt.Errorf("invalid persisted event: %w", err)
		}
		if event.ContractVersion == "ynx-native-dex-cpmm-v1" && event.Type == "swap" {
			if err := validateNativeSwapFee(event); err != nil {
				return nil, fmt.Errorf("native swap history requires original recovery: %w", err)
			}
		}
		if _, exists := ids[event.ID]; exists {
			return nil, errors.New("duplicate persisted event ID")
		}
		ids[event.ID] = struct{}{}
		if prior, exists := pools[poolIdentityKey(event)]; exists && !samePoolTokens(prior, event) {
			return nil, errors.New("conflicting persisted pool identity")
		}
		pools[poolIdentityKey(event)] = event
		if hash, exists := blocks[event.BlockNumber]; exists && hash != event.BlockHash {
			return nil, errors.New("conflicting persisted block identities")
		}
		blocks[event.BlockNumber] = event.BlockHash
		// EVM supplies a block-scoped log index. The native ingester uses
		// locally synthesized indices, which are not an authoritative log ID.
		if event.ContractVersion == "ynx-dex-cpmm-v1" {
			if positions[event.BlockNumber] == nil {
				positions[event.BlockNumber] = make(map[uint64]struct{})
			}
			if _, exists := positions[event.BlockNumber][event.LogIndex]; exists {
				return nil, errors.New("duplicate persisted block log position")
			}
			positions[event.BlockNumber][event.LogIndex] = struct{}{}
		}
	}
	if envelope.Payload.Sequence != uint64(len(envelope.Payload.Events)) {
		return nil, errors.New("DEX state sequence mismatch")
	}
	store.state = envelope.Payload
	return store, nil
}

func validateNativeSwapFee(event Event) error {
	amount0, ok0 := new(big.Int).SetString(event.Amount0, 10)
	amount1, ok1 := new(big.Int).SetString(event.Amount1, 10)
	if !ok0 || !ok1 {
		return errors.New("invalid original swap amounts")
	}
	var input *big.Int
	var actual, other string
	switch {
	case amount0.Sign() > 0 && amount1.Sign() < 0:
		input, actual, other = amount0, event.Fee0, event.Fee1
	case amount1.Sign() > 0 && amount0.Sign() < 0:
		input, actual, other = amount1, event.Fee1, event.Fee0
	default:
		return errors.New("unresolved original swap direction")
	}
	want := new(big.Int).Mul(input, new(big.Int).SetUint64(uint64(event.FeeBps)))
	want.Add(want, big.NewInt(9_999))
	want.Quo(want, big.NewInt(10_000))
	if actual != want.String() || other != "0" {
		return errors.New("original swap fee differs from chain rounding")
	}
	return nil
}

func (store *Store) Append(event Event) (bool, error) {
	return store.AppendBatch([]Event{event})
}

// AppendBatch validates and commits the entire batch in one store replacement.
// A duplicate identical event is an idempotent replay, including within a batch.
func (store *Store) AppendBatch(events []Event) (bool, error) {
	return store.appendBatch(events, 0, 0, false, false)
}

// appendEVMRange refuses to advance past previously persisted EVM events that
// the replayed range did not reproduce exactly. This covers the ambiguous
// event-write / cursor-write window without deleting the original events.
func (store *Store) appendEVMRange(events []Event, from, through uint64) (bool, error) {
	if from == 0 || through < from {
		return false, errors.New("invalid EVM replay range")
	}
	return store.appendBatch(events, from, through, true, false)
}

func (store *Store) appendNativeObservation(events []Event) (bool, error) {
	return store.appendBatch(events, 0, 0, false, true)
}

func (store *Store) appendBatch(events []Event, from, through uint64, checkReplay, checkNative bool) (bool, error) {
	for _, event := range events {
		if err := event.Validate(); err != nil {
			return false, err
		}
		if event.ContractVersion == "ynx-native-dex-cpmm-v1" && event.Type == "swap" {
			if err := validateNativeSwapFee(event); err != nil {
				return false, err
			}
		}
		if checkReplay && (event.ContractVersion != "ynx-dex-cpmm-v1" || event.BlockNumber < from || event.BlockNumber > through) {
			return false, errors.New("event outside EVM replay range")
		}
		if checkNative && event.ContractVersion != "ynx-native-dex-cpmm-v1" {
			return false, errors.New("native observation contains another source")
		}
	}
	store.mu.Lock()
	defer store.mu.Unlock()
	if checkReplay {
		byID := make(map[string]Event, len(events))
		for _, event := range events {
			byID[event.ID] = event
		}
		for _, existing := range store.state.Events {
			if existing.ContractVersion != "ynx-dex-cpmm-v1" || existing.BlockNumber < from {
				continue
			}
			observed, ok := byID[existing.ID]
			if existing.BlockNumber > through || !ok {
				return false, errors.New("unresolved EVM events beyond durable cursor")
			}
			left, _ := json.Marshal(existing)
			right, _ := json.Marshal(observed)
			if !bytes.Equal(left, right) {
				return false, errors.New("EVM replay differs from persisted original")
			}
		}
	}
	if checkNative {
		byID := make(map[string]Event, len(events))
		for _, event := range events {
			byID[event.ID] = event
		}
		for _, existing := range store.state.Events {
			if existing.ContractVersion != "ynx-native-dex-cpmm-v1" {
				return false, errors.New("native observation has mixed source history")
			}
			if strings.HasPrefix(existing.ID, "native-sync:") {
				continue
			}
			if !strings.HasPrefix(existing.ID, "native:") {
				return false, errors.New("native original event identity is unavailable")
			}
			observed, ok := byID[existing.ID]
			if !ok {
				return false, errors.New("native observation omitted a previously recorded original event")
			}
			left, _ := json.Marshal(existing)
			right, _ := json.Marshal(observed)
			if !bytes.Equal(left, right) {
				return false, errors.New("native observation changed a previously recorded original event")
			}
		}
	}
	next := store.state
	next.Events = append([]Event(nil), store.state.Events...)
	changed := false
	for _, event := range events {
		duplicate := false
		for _, existing := range next.Events {
			if existing.ID == event.ID {
				left, _ := json.Marshal(existing)
				right, _ := json.Marshal(event)
				if bytes.Equal(left, right) {
					duplicate = true
					break
				}
				return false, errors.New("event replay conflicts with persisted event")
			}
			if poolIdentityKey(existing) == poolIdentityKey(event) && !samePoolTokens(existing, event) {
				return false, errors.New("conflicting pool identity requires explicit recovery")
			}
			if existing.BlockNumber == event.BlockNumber {
				if existing.BlockHash != event.BlockHash {
					return false, errors.New("chain reorganization conflict requires explicit recovery")
				}
				if existing.ContractVersion == "ynx-dex-cpmm-v1" && event.ContractVersion == "ynx-dex-cpmm-v1" && existing.LogIndex == event.LogIndex {
					return false, errors.New("conflicting event at the same block log position")
				}
			}
		}
		if !duplicate {
			next.Events = append(next.Events, event)
			changed = true
		}
	}
	if !changed {
		return false, nil
	}
	sort.Slice(next.Events, func(i, j int) bool {
		if next.Events[i].BlockNumber == next.Events[j].BlockNumber {
			return next.Events[i].LogIndex < next.Events[j].LogIndex
		}
		return next.Events[i].BlockNumber < next.Events[j].BlockNumber
	})
	next.Sequence = uint64(len(next.Events))
	if err := store.persist(next); err != nil {
		return false, err
	}
	store.state = next
	return true, nil
}

func poolIdentityKey(event Event) string {
	if event.ContractVersion == "ynx-dex-cpmm-v1" {
		return strings.ToLower(event.Pool)
	}
	return event.Pool
}

func samePoolTokens(left, right Event) bool {
	if left.ContractVersion != right.ContractVersion {
		return false
	}
	if left.ContractVersion == "ynx-dex-cpmm-v1" {
		// Pools() is keyed by the stored spelling. Refuse an alias rather than
		// presenting one address as two independent pools.
		return left.Pool == right.Pool && strings.EqualFold(left.Token0, right.Token0) && strings.EqualFold(left.Token1, right.Token1)
	}
	return left.Token0 == right.Token0 && left.Token1 == right.Token1
}

func (store *Store) Events() []Event {
	store.mu.RLock()
	defer store.mu.RUnlock()
	return append([]Event(nil), store.state.Events...)
}

// Rewind removes EVM events at and after a reorganization boundary and persists
// the result in one replacement. Native events belong to a different source.
func (store *Store) Rewind(fromBlock uint64) error {
	if fromBlock == 0 {
		return errors.New("rewind block must be positive")
	}
	store.mu.Lock()
	defer store.mu.Unlock()
	next := store.state
	next.Events = make([]Event, 0, len(store.state.Events))
	for _, event := range store.state.Events {
		if event.ContractVersion != "ynx-dex-cpmm-v1" || event.BlockNumber < fromBlock {
			next.Events = append(next.Events, event)
		}
	}
	next.Sequence = uint64(len(next.Events))
	if err := store.persist(next); err != nil {
		return err
	}
	store.state = next
	return nil
}

func (store *Store) Pools() []Pool {
	store.mu.RLock()
	defer store.mu.RUnlock()
	latest := map[string]Pool{}
	for _, event := range store.state.Events {
		pool := latest[event.Pool]
		pool.Address, pool.Token0, pool.Token1 = event.Pool, event.Token0, event.Token1
		pool.ContractVersion, pool.UpdatedBlock, pool.UpdatedAt = event.ContractVersion, event.BlockNumber, event.Timestamp
		// Zero is a valid contract fee, not evidence for a default tier.
		pool.FeeBps = event.FeeBps
		if event.Reserve0 != "" {
			pool.Reserve0, pool.Reserve1 = event.Reserve0, event.Reserve1
		}
		latest[event.Pool] = pool
	}
	result := make([]Pool, 0, len(latest))
	for _, pool := range latest {
		result = append(result, pool)
	}
	sort.Slice(result, func(i, j int) bool { return result[i].Address < result[j].Address })
	return result
}

func (store *Store) Positions(account string) ([]Position, error) {
	// EVM LP shares can be transferred independently, and Burn.to is the
	// underlying-asset recipient, not necessarily the LP owner. The current
	// event index does not retain a complete LP transfer ledger.
	store.mu.RLock()
	defer store.mu.RUnlock()
	if len(store.state.Events) == 0 {
		return nil, errors.New("LP position index has no verified coverage")
	}
	for _, event := range store.state.Events {
		if event.ContractVersion == "ynx-dex-cpmm-v1" {
			return nil, errors.New("EVM LP position requires complete transfer ledger")
		}
	}
	type totals struct{ lp, add0, add1, remove0, remove1 *big.Int }
	byPool := map[string]*totals{}
	for _, event := range store.state.Events {
		if !sameDEXAccount(event.Account, account) || (event.Type != "liquidity-add" && event.Type != "liquidity-remove") {
			continue
		}
		item := byPool[event.Pool]
		if item == nil {
			item = &totals{new(big.Int), new(big.Int), new(big.Int), new(big.Int), new(big.Int)}
			byPool[event.Pool] = item
		}
		lp, _ := new(big.Int).SetString(event.LPAmount, 10)
		amount0, _ := new(big.Int).SetString(event.Amount0, 10)
		amount1, _ := new(big.Int).SetString(event.Amount1, 10)
		if event.Type == "liquidity-add" {
			item.lp.Add(item.lp, lp)
			item.add0.Add(item.add0, amount0)
			item.add1.Add(item.add1, amount1)
		} else {
			item.lp.Sub(item.lp, lp)
			item.remove0.Add(item.remove0, amount0)
			item.remove1.Add(item.remove1, amount1)
		}
	}
	result := make([]Position, 0, len(byPool))
	for pool, item := range byPool {
		result = append(result, Position{account, pool, item.lp.String(), item.add0.String(), item.add1.String(), item.remove0.String(), item.remove1.String()})
	}
	sort.Slice(result, func(i, j int) bool { return result[i].Pool < result[j].Pool })
	return result, nil
}

func sameDEXAccount(left, right string) bool {
	leftNormalized, leftErr := accountaddress.Normalize(left)
	rightNormalized, rightErr := accountaddress.Normalize(right)
	if leftErr == nil && rightErr == nil {
		return leftNormalized == rightNormalized
	}
	return left == right
}

func (store *Store) Analytics() Analytics {
	events := store.Events()
	pools := store.Pools()
	result := Analytics{Source: "YNX Testnet EVM events", Pools: len(pools)}
	for _, event := range events {
		if strings.HasPrefix(event.ID, "native-sync:") {
			continue
		}
		result.IndexedEvents++
		if event.Type == "swap" {
			result.Swaps++
		}
		if event.Type == "liquidity-add" || event.Type == "liquidity-remove" {
			result.LiquidityEvents++
		}
		if event.BlockNumber > result.LatestBlock {
			result.LatestBlock = event.BlockNumber
		}
	}
	return result
}

func (store *Store) SpotPrices() []SpotPrice {
	return spotPricesForPools(store.Pools())
}

func spotPricesForPools(pools []Pool) []SpotPrice {
	result := make([]SpotPrice, 0, len(pools))
	for _, pool := range pools {
		if pool.Reserve0 == "" || pool.Reserve1 == "" || pool.Reserve0 == "0" || pool.Reserve1 == "0" {
			continue
		}
		result = append(result, SpotPrice{Pool: pool.Address, Token0: pool.Token0, Token1: pool.Token1, Price0Numerator: pool.Reserve1, Price0Denominator: pool.Reserve0, Price1Numerator: pool.Reserve0, Price1Denominator: pool.Reserve1, UpdatedBlock: pool.UpdatedBlock})
	}
	return result
}

func (store *Store) TWAPs() []TWAP {
	events := store.Events()
	type observations struct{ previous, latest *Event }
	byPool := map[string]observations{}
	for index := range events {
		event := &events[index]
		if event.Price0Cumulative == "" || event.Price1Cumulative == "" {
			continue
		}
		item := byPool[event.Pool]
		item.previous, item.latest = item.latest, event
		byPool[event.Pool] = item
	}
	result := make([]TWAP, 0, len(byPool))
	for pool, item := range byPool {
		if item.previous == nil || item.latest == nil || !item.latest.Timestamp.After(item.previous.Timestamp) {
			continue
		}
		price0Before, _ := new(big.Int).SetString(item.previous.Price0Cumulative, 10)
		price0After, _ := new(big.Int).SetString(item.latest.Price0Cumulative, 10)
		price1Before, _ := new(big.Int).SetString(item.previous.Price1Cumulative, 10)
		price1After, _ := new(big.Int).SetString(item.latest.Price1Cumulative, 10)
		seconds := uint64(item.latest.Timestamp.Sub(item.previous.Timestamp) / time.Second)
		if seconds < MinimumTWAPInterval || price0After.Cmp(price0Before) < 0 || price1After.Cmp(price1Before) < 0 {
			continue
		}
		average0 := new(big.Int).Sub(price0After, price0Before)
		average0.Div(average0, new(big.Int).SetUint64(seconds))
		average1 := new(big.Int).Sub(price1After, price1Before)
		average1.Div(average1, new(big.Int).SetUint64(seconds))
		result = append(result, TWAP{Pool: pool, Token0: item.latest.Token0, Token1: item.latest.Token1, Price0AverageX112: average0.String(), Price1AverageX112: average1.String(), IntervalSeconds: seconds, FromBlock: item.previous.BlockNumber, ToBlock: item.latest.BlockNumber})
	}
	sort.Slice(result, func(i, j int) bool { return result[i].Pool < result[j].Pool })
	return result
}

func (store *Store) Fees() []FeeSummary {
	events := store.Events()
	type totals struct {
		token0, token1                   string
		swap0, swap1, claimed0, claimed1 *big.Int
	}
	byPool := map[string]*totals{}
	for _, event := range events {
		item := byPool[event.Pool]
		if item == nil {
			item = &totals{event.Token0, event.Token1, new(big.Int), new(big.Int), new(big.Int), new(big.Int)}
			byPool[event.Pool] = item
		}
		fee0, _ := new(big.Int).SetString(event.Fee0, 10)
		fee1, _ := new(big.Int).SetString(event.Fee1, 10)
		if event.Type == "swap" {
			item.swap0.Add(item.swap0, fee0)
			item.swap1.Add(item.swap1, fee1)
		} else if event.Type == "protocol-fee-claimed" {
			item.claimed0.Add(item.claimed0, fee0)
			item.claimed1.Add(item.claimed1, fee1)
		}
	}
	result := make([]FeeSummary, 0, len(byPool))
	for pool, item := range byPool {
		result = append(result, FeeSummary{pool, item.token0, item.token1, item.swap0.String(), item.swap1.String(), item.claimed0.String(), item.claimed1.String()})
	}
	sort.Slice(result, func(i, j int) bool { return result[i].Pool < result[j].Pool })
	return result
}

func (store *Store) Candles(pool string, interval uint64, limit int) []Candle {
	if interval == 0 || limit <= 0 {
		return []Candle{}
	}
	type aggregate struct {
		pool, token0, token1   string
		bucket                 int64
		open, high, low, close *big.Rat
		volume0, volume1       *big.Int
		trades                 uint64
	}
	byBucket := map[int64]*aggregate{}
	for _, event := range store.Events() {
		if event.Type != "swap" || (pool != "" && event.Pool != pool) {
			continue
		}
		amount0, ok0 := new(big.Int).SetString(event.Amount0, 10)
		amount1, ok1 := new(big.Int).SetString(event.Amount1, 10)
		if !ok0 || !ok1 || amount0.Sign() == 0 || amount1.Sign() == 0 {
			continue
		}
		amount0.Abs(amount0)
		amount1.Abs(amount1)
		price := new(big.Rat).SetFrac(new(big.Int).Set(amount1), new(big.Int).Set(amount0))
		bucket := event.Timestamp.Unix() / int64(interval) * int64(interval)
		item := byBucket[bucket]
		if item == nil {
			item = &aggregate{pool: event.Pool, token0: event.Token0, token1: event.Token1, bucket: bucket, open: new(big.Rat).Set(price), high: new(big.Rat).Set(price), low: new(big.Rat).Set(price), close: new(big.Rat).Set(price), volume0: new(big.Int), volume1: new(big.Int)}
			byBucket[bucket] = item
		}
		if price.Cmp(item.high) > 0 {
			item.high.Set(price)
		}
		if price.Cmp(item.low) < 0 {
			item.low.Set(price)
		}
		item.close.Set(price)
		item.volume0.Add(item.volume0, amount0)
		item.volume1.Add(item.volume1, amount1)
		item.trades++
	}
	buckets := make([]int64, 0, len(byBucket))
	for bucket := range byBucket {
		buckets = append(buckets, bucket)
	}
	sort.Slice(buckets, func(i, j int) bool { return buckets[i] < buckets[j] })
	if len(buckets) > limit {
		buckets = buckets[len(buckets)-limit:]
	}
	result := make([]Candle, 0, len(buckets))
	for _, bucket := range buckets {
		item := byBucket[bucket]
		result = append(result, Candle{Pool: item.pool, Token0: item.token0, Token1: item.token1, IntervalSec: interval, OpenedAt: time.Unix(bucket, 0).UTC().Format(time.RFC3339), Open: decimalRat(item.open), High: decimalRat(item.high), Low: decimalRat(item.low), Close: decimalRat(item.close), Volume0: item.volume0.String(), Volume1: item.volume1.String(), Trades: item.trades})
	}
	return result
}

func decimalRat(value *big.Rat) string {
	formatted := value.FloatString(18)
	formatted = strings.TrimRight(strings.TrimRight(formatted, "0"), ".")
	if formatted == "" {
		return "0"
	}
	return formatted
}

func (store *Store) persist(payload storePayload) error {
	envelope := storeEnvelope{Payload: payload, Integrity: store.integrity(payload)}
	data, err := json.MarshalIndent(envelope, "", "  ")
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(store.path), 0o700); err != nil {
		return err
	}
	temp, err := os.CreateTemp(filepath.Dir(store.path), ".dex-state-*")
	if err != nil {
		return err
	}
	tempPath := temp.Name()
	defer os.Remove(tempPath)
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
	return os.Rename(tempPath, store.path)
}

func (store *Store) integrity(payload storePayload) string {
	data, _ := json.Marshal(payload)
	mac := hmac.New(sha256.New, store.secret)
	_, _ = mac.Write(data)
	return hex.EncodeToString(mac.Sum(nil))
}

func decodeExact(data []byte, output any) error {
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(output); err != nil {
		return err
	}
	var extra any
	if err := decoder.Decode(&extra); !errors.Is(err, io.EOF) {
		return errors.New("multiple JSON values")
	}
	return nil
}
