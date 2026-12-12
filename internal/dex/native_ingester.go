package dex

import (
	"context"
	"crypto/sha256"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/big"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/internal/accountaddress"
)

const NativeSource = "indexed unverified chain-native YNX Testnet observation"
const NativeSnapshotSource = "unverified chain-native YNX Testnet observation"

type NativePollerConfig struct {
	RESTURL string
	Client  *http.Client
}

type NativePoller struct {
	store    *Store
	base     *url.URL
	client   *http.Client
	pollMu   sync.Mutex
	mu       sync.RWMutex
	tokens   []Token
	snapshot NativeSnapshot
}

type nativePool struct {
	ID          string           `json:"id"`
	Asset0      string           `json:"asset0"`
	Asset1      string           `json:"asset1"`
	Reserve0    int64            `json:"reserve0"`
	Reserve1    int64            `json:"reserve1"`
	FeeBps      uint16           `json:"feeBps"`
	TotalShares int64            `json:"totalShares"`
	Shares      map[string]int64 `json:"shares,omitempty"`
	UpdatedAt   time.Time        `json:"updatedAt"`
	TxHash      string           `json:"transactionHash"`
	BlockHeight uint64           `json:"blockHeight"`
	BlockHash   string           `json:"blockHash"`
	AuditHash   string           `json:"auditHash"`
}

type nativeEvent struct {
	ID          string    `json:"id"`
	Type        string    `json:"type"`
	PoolID      string    `json:"poolId"`
	Signer      string    `json:"signer"`
	Asset0      string    `json:"asset0"`
	Asset1      string    `json:"asset1"`
	Amount0     int64     `json:"amount0"`
	Amount1     int64     `json:"amount1"`
	Shares      int64     `json:"shares"`
	OccurredAt  time.Time `json:"occurredAt"`
	TxHash      string    `json:"transactionHash"`
	BlockHeight uint64    `json:"blockHeight"`
	BlockHash   string    `json:"blockHash"`
	AuditHash   string    `json:"auditHash"`
}

type nativeAsset struct {
	ID          string `json:"id"`
	Symbol      string `json:"symbol"`
	Name        string `json:"name"`
	Decimals    uint8  `json:"decimals"`
	Issuer      string `json:"issuer"`
	MaxSupply   int64  `json:"maxSupply"`
	TotalSupply int64  `json:"totalSupply"`
	TxHash      string `json:"transactionHash"`
	BlockHeight uint64 `json:"blockHeight"`
	AuditHash   string `json:"auditHash"`
}

type NativeSnapshot struct {
	Assets             []nativeAsset `json:"assets"`
	Pools              []nativePool  `json:"pools"`
	Events             []nativeEvent `json:"events"`
	UpdatedAt          time.Time     `json:"updatedAt"`
	Source             string        `json:"source"`
	Fresh              bool          `json:"fresh"`
	SnapshotAgeSeconds int64         `json:"snapshotAgeSeconds"`
}

func NewNativePoller(store *Store, cfg NativePollerConfig) (*NativePoller, error) {
	if store == nil || strings.TrimSpace(cfg.RESTURL) == "" {
		return nil, errors.New("store and native DEX REST URL are required")
	}
	for _, event := range store.Events() {
		if event.ContractVersion != "ynx-native-dex-cpmm-v1" {
			return nil, errors.New("native DEX poller refuses a state store containing another authority source")
		}
	}
	base, err := url.Parse(strings.TrimRight(strings.TrimSpace(cfg.RESTURL), "/"))
	if err != nil || (base.Scheme != "http" && base.Scheme != "https") || base.Host == "" || base.User != nil || base.RawQuery != "" || base.Fragment != "" {
		return nil, errors.New("native DEX REST URL must be an absolute HTTP(S) origin")
	}
	client := cfg.Client
	if client == nil {
		client = &http.Client{Timeout: 15 * time.Second}
	}
	return &NativePoller{store: store, base: base, client: client}, nil
}

func (poller *NativePoller) PollOnce(ctx context.Context) (advanced bool, resultErr error) {
	poller.pollMu.Lock()
	defer poller.pollMu.Unlock()
	poller.mu.Lock()
	poller.snapshot.Fresh = false
	poller.mu.Unlock()
	defer func() {
		if resultErr != nil {
			poller.mu.Lock()
			poller.snapshot.Fresh = false
			poller.mu.Unlock()
		}
	}()
	var assetEnvelope struct {
		Items []nativeAsset `json:"items"`
	}
	if err := poller.get(ctx, "/dex/assets", &assetEnvelope); err != nil {
		return false, err
	}
	if assetEnvelope.Items == nil {
		return false, errors.New("native DEX assets list missing")
	}
	tokens := []Token{{ChainID: ChainID, Address: "YNXT", Symbol: "YNXT", Name: "YNX Testnet", Decimals: 0, Standard: "YNX-NATIVE", ReviewStatus: "observed-unverified-chain-native-testnet"}}
	seenAssets := map[string]struct{}{"YNXT": {}}
	for _, asset := range assetEnvelope.Items {
		token := Token{ChainID: ChainID, Address: asset.ID, Symbol: asset.Symbol, Name: asset.Name, Decimals: asset.Decimals, Standard: "YNX-NATIVE", ReviewStatus: "observed-unverified-chain-native-testnet"}
		if err := token.Validate(); err != nil {
			return false, fmt.Errorf("native DEX asset %q: %w", asset.ID, err)
		}
		if _, exists := seenAssets[asset.ID]; exists {
			return false, fmt.Errorf("duplicate native DEX asset %q", asset.ID)
		}
		seenAssets[asset.ID] = struct{}{}
		tokens = append(tokens, token)
	}
	var poolEnvelope struct {
		Items []nativePool `json:"items"`
	}
	if err := poller.get(ctx, "/dex/pools", &poolEnvelope); err != nil {
		return false, err
	}
	if poolEnvelope.Items == nil {
		return false, errors.New("native DEX pools list missing")
	}
	pools := make(map[string]nativePool, len(poolEnvelope.Items))
	for _, pool := range poolEnvelope.Items {
		if !nativePoolPattern.MatchString(pool.ID) || !nativeAssetPattern.MatchString(pool.Asset0) || !nativeAssetPattern.MatchString(pool.Asset1) || pool.Asset0 >= pool.Asset1 || pool.BlockHeight == 0 || pool.BlockHash == "" || pool.TxHash == "" || pool.FeeBps == 0 || pool.FeeBps > 1000 || pool.Reserve0 < 0 || pool.Reserve1 < 0 || pool.TotalShares < 0 || pool.UpdatedAt.IsZero() {
			return false, fmt.Errorf("native DEX pool %q is invalid", pool.ID)
		}
		if _, ok := seenAssets[pool.Asset0]; !ok {
			return false, fmt.Errorf("native DEX pool %q references an unobserved asset", pool.ID)
		}
		if _, ok := seenAssets[pool.Asset1]; !ok {
			return false, fmt.Errorf("native DEX pool %q references an unobserved asset", pool.ID)
		}
		if _, exists := pools[pool.ID]; exists {
			return false, fmt.Errorf("duplicate native DEX pool %q", pool.ID)
		}
		pools[pool.ID] = pool
	}
	poolItems := make([]nativePool, 0, len(pools))
	for _, pool := range pools {
		poolItems = append(poolItems, pool)
	}
	sort.Slice(poolItems, func(i, j int) bool { return poolItems[i].ID < poolItems[j].ID })
	var eventEnvelope struct {
		Items []nativeEvent `json:"items"`
	}
	if err := poller.get(ctx, "/dex/events", &eventEnvelope); err != nil {
		return false, err
	}
	if eventEnvelope.Items == nil {
		return false, errors.New("native DEX events list missing")
	}
	pending := make([]Event, 0, len(eventEnvelope.Items)+len(poolEnvelope.Items))
	heads := make(map[string]nativeEvent, len(poolEnvelope.Items))
	for index, native := range eventEnvelope.Items {
		pool, ok := pools[native.PoolID]
		if !ok {
			if isNativePoolEvent(native.Type) {
				return false, fmt.Errorf("native DEX event %s references unknown pool", native.ID)
			}
			continue // Asset lifecycle events are not pool market events.
		}
		event, ok := nativeIndexedEvent(native, pool, uint64(index+1))
		if !ok {
			return false, fmt.Errorf("unsupported or invalid native DEX pool event %s", native.ID)
		}
		if err := event.Validate(); err != nil {
			return false, fmt.Errorf("validate native DEX event %s: %w", native.ID, err)
		}
		pending = append(pending, event)
		if previous, ok := heads[native.PoolID]; ok && native.BlockHeight < previous.BlockHeight {
			return false, fmt.Errorf("native DEX events for pool %s are out of order", native.PoolID)
		}
		heads[native.PoolID] = native
	}
	for _, pool := range poolEnvelope.Items {
		head, ok := heads[pool.ID]
		if !ok || head.TxHash != pool.TxHash || head.BlockHeight != pool.BlockHeight || head.BlockHash != pool.BlockHash || !head.OccurredAt.Equal(pool.UpdatedAt) {
			return false, fmt.Errorf("native DEX pool %q and original event head differ", pool.ID)
		}
		event := nativePoolSyncEvent(pool)
		if err := event.Validate(); err != nil {
			return false, fmt.Errorf("validate native DEX pool sync %s: %w", pool.ID, err)
		}
		pending = append(pending, event)
	}
	advanced, err := poller.store.appendNativeObservation(pending)
	if err != nil {
		return false, fmt.Errorf("append native DEX batch: %w", err)
	}
	poller.mu.Lock()
	poller.tokens = tokens
	poller.snapshot = NativeSnapshot{
		Assets:    append([]nativeAsset(nil), assetEnvelope.Items...),
		Pools:     append([]nativePool(nil), poolItems...),
		Events:    append([]nativeEvent(nil), eventEnvelope.Items...),
		UpdatedAt: time.Now().UTC(),
		Source:    NativeSnapshotSource,
		Fresh:     true,
	}
	poller.mu.Unlock()
	return advanced, nil
}

// WithNativeMarketRead serializes store-backed reads with a poll. The source
// freshness check is local observation only, not a consensus or rollback proof.
func (poller *NativePoller) WithNativeMarketRead(read func()) bool {
	poller.pollMu.Lock()
	defer poller.pollMu.Unlock()
	poller.mu.RLock()
	snapshot := poller.snapshot
	poller.mu.RUnlock()
	age := time.Since(snapshot.UpdatedAt)
	if snapshot.Source != NativeSnapshotSource || !snapshot.Fresh || snapshot.UpdatedAt.IsZero() || age < 0 || age > 30*time.Second {
		return false
	}
	read()
	return true
}

func isNativePoolEvent(kind string) bool {
	switch kind {
	case "dex_pool_create", "dex_liquidity_add", "dex_liquidity_remove", "dex_swap_exact_input", "dex_swap_exact_output":
		return true
	default:
		return false
	}
}

func (poller *NativePoller) Tokens() []Token {
	poller.mu.RLock()
	defer poller.mu.RUnlock()
	return append([]Token(nil), poller.tokens...)
}

func (poller *NativePoller) NativeSnapshot() NativeSnapshot {
	poller.mu.RLock()
	defer poller.mu.RUnlock()
	value := poller.snapshot
	value.Assets = append([]nativeAsset(nil), value.Assets...)
	value.Pools = append([]nativePool(nil), value.Pools...)
	// The account-scoped endpoint below is the only consumer of individual
	// share entries; do not amplify the upstream map in this public projection.
	for i := range value.Pools {
		value.Pools[i].Shares = nil
	}
	value.Events = append([]nativeEvent(nil), value.Events...)
	return value
}

type NativeLPBalance struct {
	Account string `json:"account"`
	Pool    string `json:"pool"`
	Shares  string `json:"shares"`
}

// NativeLPBalances reads the original observed pool map; it does not claim
// event-history coverage, consensus finality or authenticated source identity.
// Call under WithNativeMarketRead when serving it to avoid crossing a poll.
func (poller *NativePoller) NativeLPBalances(account string) ([]NativeLPBalance, error) {
	selected, err := accountaddress.Normalize(account)
	if err != nil {
		return nil, errors.New("invalid account identity")
	}
	poller.mu.RLock()
	defer poller.mu.RUnlock()
	age := time.Since(poller.snapshot.UpdatedAt)
	if poller.snapshot.Source != NativeSnapshotSource || !poller.snapshot.Fresh || poller.snapshot.UpdatedAt.IsZero() || age < 0 || age > 30*time.Second {
		return nil, errors.New("native pool observation is stale")
	}
	result := make([]NativeLPBalance, 0)
	for _, pool := range poller.snapshot.Pools {
		if pool.Shares == nil || pool.TotalShares < 0 {
			return nil, errors.New("pool share map unavailable")
		}
		seen := make(map[string]struct{}, len(pool.Shares))
		total := new(big.Int)
		var own int64
		for original, shares := range pool.Shares {
			normalized, err := accountaddress.Normalize(original)
			if err != nil || shares < 0 {
				return nil, errors.New("invalid observed share entry")
			}
			if _, ok := seen[normalized]; ok {
				return nil, errors.New("duplicate observed share identity")
			}
			seen[normalized] = struct{}{}
			total.Add(total, big.NewInt(shares))
			if normalized == selected {
				own = shares
			}
		}
		if total.Cmp(big.NewInt(pool.TotalShares)) != 0 {
			return nil, errors.New("observed pool share supply mismatch")
		}
		if own > 0 {
			result = append(result, NativeLPBalance{Account: account, Pool: pool.ID, Shares: strconv.FormatInt(own, 10)})
		}
	}
	return result, nil
}

func nativeIndexedEvent(value nativeEvent, pool nativePool, logIndex uint64) (Event, bool) {
	typeName := ""
	switch value.Type {
	case "dex_pool_create":
		typeName = "pool-created"
	case "dex_liquidity_add":
		typeName = "liquidity-add"
	case "dex_liquidity_remove":
		typeName = "liquidity-remove"
	case "dex_swap_exact_input", "dex_swap_exact_output":
		typeName = "swap"
	default:
		return Event{}, false
	}
	if typeName != "swap" && (value.Asset0 != pool.Asset0 || value.Asset1 != pool.Asset1) {
		return Event{}, false
	}
	amount0, amount1 := value.Amount0, value.Amount1
	fee0, fee1 := "0", "0"
	if typeName == "swap" {
		if value.Amount0 < 0 || value.Amount1 < 0 || pool.FeeBps > 1000 {
			return Event{}, false
		}
		fee := new(big.Int).Mul(big.NewInt(value.Amount0), big.NewInt(int64(pool.FeeBps)))
		// NativeDexExactInputQuote floors the effective input, so the
		// corresponding input reduction is ceil(amount*fee/10000).
		fee.Add(fee, big.NewInt(9_999))
		fee.Quo(fee, big.NewInt(10_000))
		if value.Asset0 == pool.Asset0 && value.Asset1 == pool.Asset1 {
			amount1 = -amount1
			fee0 = fee.String()
		} else if value.Asset0 == pool.Asset1 && value.Asset1 == pool.Asset0 {
			amount0, amount1 = -value.Amount1, value.Amount0
			fee1 = fee.String()
		} else {
			return Event{}, false
		}
	}
	event := Event{
		ID: "native:" + value.ID, ChainID: ChainID, ContractVersion: "ynx-native-dex-cpmm-v1",
		BlockNumber: value.BlockHeight, BlockHash: value.BlockHash, TxHash: value.TxHash, LogIndex: logIndex,
		Type: typeName, Pool: pool.ID, Account: value.Signer, Token0: pool.Asset0, Token1: pool.Asset1,
		Amount0: strconv.FormatInt(amount0, 10), Amount1: strconv.FormatInt(amount1, 10), LPAmount: strconv.FormatInt(value.Shares, 10),
		Fee0: fee0, Fee1: fee1, FeeBps: pool.FeeBps, Timestamp: value.OccurredAt,
	}
	// Historical events must not depend on the mutable current pool snapshot.
	// Pool creation retains a canonical zero snapshot for compatibility with
	// already persisted native events. Current reserves use a separate sync.
	if typeName == "pool-created" {
		event.Reserve0, event.Reserve1 = "0", "0"
	}
	return event, true
}

func nativePoolSyncEvent(pool nativePool) Event {
	digest := sha256.Sum256([]byte(pool.ID))
	return Event{
		ID:              "native-sync:" + pool.ID + ":" + strings.TrimPrefix(pool.TxHash, "0x"),
		ChainID:         ChainID,
		ContractVersion: "ynx-native-dex-cpmm-v1",
		BlockNumber:     pool.BlockHeight,
		BlockHash:       pool.BlockHash,
		TxHash:          pool.TxHash,
		LogIndex:        (uint64(1) << 63) | (binary.BigEndian.Uint64(digest[:8]) >> 1),
		Type:            "sync",
		Pool:            pool.ID,
		Token0:          pool.Asset0,
		Token1:          pool.Asset1,
		Amount0:         "0",
		Amount1:         "0",
		LPAmount:        "0",
		Fee0:            "0",
		Fee1:            "0",
		FeeBps:          pool.FeeBps,
		Reserve0:        strconv.FormatInt(pool.Reserve0, 10),
		Reserve1:        strconv.FormatInt(pool.Reserve1, 10),
		Timestamp:       pool.UpdatedAt,
	}
}

func (poller *NativePoller) get(ctx context.Context, path string, output any) error {
	endpoint := *poller.base
	endpoint.Path = strings.TrimRight(endpoint.Path, "/") + path
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint.String(), nil)
	if err != nil {
		return err
	}
	request.Header.Set("Accept", "application/json")
	response, err := poller.client.Do(request)
	if err != nil {
		return fmt.Errorf("native DEX GET %s: %w", path, err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return fmt.Errorf("native DEX GET %s returned HTTP %d", path, response.StatusCode)
	}
	payload, err := io.ReadAll(io.LimitReader(response.Body, 8<<20))
	if err != nil {
		return err
	}
	if len(payload) == 8<<20 {
		return errors.New("native DEX response exceeds 8 MiB")
	}
	decoder := json.NewDecoder(strings.NewReader(string(payload)))
	if err := decoder.Decode(output); err != nil {
		return fmt.Errorf("decode native DEX %s: %w", path, err)
	}
	if err := decoder.Decode(&struct{}{}); !errors.Is(err, io.EOF) {
		return fmt.Errorf("decode native DEX %s: trailing or malformed JSON", path)
	}
	return nil
}
