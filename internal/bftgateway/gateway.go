package bftgateway

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/internal/accountaddress"
	"github.com/JiahaoAlbus/YNX-Chain/internal/buildinfo"
	"github.com/JiahaoAlbus/YNX-Chain/internal/chain"
	"github.com/JiahaoAlbus/YNX-Chain/internal/consensus"
)

var implementedCapabilities = []string{
	"status",
	"block-by-height",
	"account-query",
	"validator-set",
	"evm-chain-id",
	"evm-network-version",
	"evm-block-number",
	"evm-minimum-gas-price-suggestions",
	"evm-committed-zero-base-fee-history",
	"evm-block-by-number-and-hash",
	"evm-block-transaction-count-and-index-lookup",
	"evm-account-balance-and-nonce",
	"evm-signed-raw-transaction-broadcast",
	"evm-bounded-contract-code-storage-call-and-gas",
	"native-signed-transaction-http-broadcast",
	"transaction-lookup-and-history",
	"faucet-state-transition",
	"ai-permission-and-action-state-transitions",
	"pay-state-transitions",
	"trust-and-chain-law-state-transitions",
	"resource-market-state-transitions",
	"evm-transaction-receipts-and-logs",
	"ide-contract-state-transitions",
	"quant-mandate-and-vault-state-transitions",
	"dex-asset-pool-liquidity-and-swap-state-transitions",
	"staking-delegation-and-exit-state-transitions",
	"treasury-observation-snapshot",
	"smart-account-and-sponsored-user-operation-state-transitions",
	"native-liability-solvency-snapshot-and-merkle-proof",
}

var missingCutoverCapabilities = []string{}

var (
	transactionHashPattern = regexp.MustCompile(`^0x[0-9a-f]{64}$`)
	blockHashPattern       = regexp.MustCompile(`^[0-9A-Fa-f]{64}$`)
	aiRecordIDPattern      = regexp.MustCompile(`^[0-9a-f]{24}$`)
	quantRecordIDPattern   = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$`)
	// A public build identifies its complete Git source object. An abbreviated
	// display label cannot bind the node to independently pinned source bytes.
	buildCommitPattern = regexp.MustCompile(`^[0-9a-f]{40}$`)
)

type Config struct {
	CometRPCURL             string
	HTTPClient              *http.Client
	Build                   buildinfo.Info
	PublicCutoverAuthorized bool
	MigrationHeight         uint64
	MigrationBlockHash      string
	PQContractObserverPins  *PQContractObserverPins
}

type Gateway struct {
	client                  *client
	activitySlot            chan struct{}
	build                   buildinfo.Info
	publicCutoverAuthorized bool
	migrationHeight         uint64
	migrationBlockHash      string
	pqContractObserverPins  *PQContractObserverPins
	mux                     *http.ServeMux
}

type client struct {
	baseURL    string
	httpClient *http.Client
}

type Health struct {
	OK                 bool           `json:"ok"`
	Service            string         `json:"service"`
	Mode               string         `json:"mode"`
	ChainID            int64          `json:"chainId"`
	NativeSymbol       string         `json:"nativeSymbol"`
	CometChainID       string         `json:"cometChainId"`
	Height             uint64         `json:"height"`
	ValidatorCount     int            `json:"validatorCount"`
	PublicCutoverReady bool           `json:"publicCutoverReady"`
	Implemented        []string       `json:"implementedCapabilities"`
	Missing            []string       `json:"missingCutoverCapabilities"`
	TruthfulStatus     string         `json:"truthfulStatus"`
	Build              buildinfo.Info `json:"build"`
	LastCheckedAt      time.Time      `json:"lastCheckedAt"`
	MigrationHeight    uint64         `json:"migrationHeight,omitempty"`
	MigrationBlockHash string         `json:"migrationBlockHash,omitempty"`
}

type Status struct {
	Network                string                                `json:"network"`
	Slug                   string                                `json:"slug"`
	ChainID                int64                                 `json:"chainId"`
	NativeCoinName         string                                `json:"nativeCoinName"`
	NativeCurrencySymbol   string                                `json:"nativeCurrencySymbol"`
	Decimals               int                                   `json:"decimals"`
	PublicNetwork          bool                                  `json:"publicNetwork"`
	Height                 uint64                                `json:"height"`
	LatestBlockHash        string                                `json:"latestBlockHash"`
	LatestBlockTime        time.Time                             `json:"latestBlockTime"`
	EarliestBlockHeight    uint64                                `json:"earliestBlockHeight"`
	EarliestBlockHash      string                                `json:"earliestBlockHash"`
	EarliestBlockTime      time.Time                             `json:"earliestBlockTime"`
	ValidatorCount         int                                   `json:"validatorCount"`
	PendingTxCount         int                                   `json:"pendingTxCount"`
	TruthfulStatus         string                                `json:"truthfulStatus"`
	ConsensusEngine        string                                `json:"consensusEngine"`
	CometChainID           string                                `json:"cometChainId"`
	PublicCutoverReady     bool                                  `json:"publicCutoverReady"`
	MigrationHeight        uint64                                `json:"migrationHeight,omitempty"`
	MigrationBlockHash     string                                `json:"migrationBlockHash,omitempty"`
	CatchingUp             bool                                  `json:"catchingUp"`
	Persistence            bool                                  `json:"persistence"`
	PersistenceError       string                                `json:"persistenceError"`
	Build                  buildinfo.Info                        `json:"build"`
	PersistenceObservation *consensus.ApplicationPersistenceView `json:"persistenceObservation,omitempty"`
}

type cometStatus struct {
	Result struct {
		NodeInfo struct {
			Network string `json:"network"`
		} `json:"node_info"`
		SyncInfo struct {
			EarliestBlockHash   string    `json:"earliest_block_hash"`
			EarliestBlockHeight string    `json:"earliest_block_height"`
			EarliestBlockTime   time.Time `json:"earliest_block_time"`
			LatestBlockHash     string    `json:"latest_block_hash"`
			LatestBlockHeight   string    `json:"latest_block_height"`
			LatestBlockTime     time.Time `json:"latest_block_time"`
			CatchingUp          *bool     `json:"catching_up"`
		} `json:"sync_info"`
	} `json:"result"`
}

type cometValidators struct {
	Result struct {
		BlockHeight string `json:"block_height"`
		Validators  []struct {
			Address          string `json:"address"`
			VotingPower      string `json:"voting_power"`
			ProposerPriority string `json:"proposer_priority"`
			PubKey           struct {
				Type  string `json:"type"`
				Value string `json:"value"`
			} `json:"pub_key"`
		} `json:"validators"`
	} `json:"result"`
}

type cometBlock struct {
	Result struct {
		BlockID struct {
			Hash string `json:"hash"`
		} `json:"block_id"`
		Block struct {
			Header struct {
				Height      string    `json:"height"`
				Time        time.Time `json:"time"`
				Proposer    string    `json:"proposer_address"`
				AppHash     string    `json:"app_hash"`
				DataHash    string    `json:"data_hash"`
				LastBlockID struct {
					Hash string `json:"hash"`
				} `json:"last_block_id"`
			} `json:"header"`
			Data struct {
				Txs [][]byte `json:"txs"`
			} `json:"data"`
		} `json:"block"`
	} `json:"result"`
	Error *cometRPCError `json:"error,omitempty"`
}

type cometABCIQuery struct {
	Result struct {
		Response struct {
			Code   uint32 `json:"code"`
			Log    string `json:"log"`
			Height string `json:"height"`
			Value  string `json:"value"`
		} `json:"response"`
	} `json:"result"`
}

type cometRPCError struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
	Data    string `json:"data"`
}

type cometTxResult struct {
	Data    []byte `json:"data"`
	Code    uint32 `json:"code"`
	Log     string `json:"log"`
	GasUsed string `json:"gas_used"`
}

type cometBroadcast struct {
	Result struct {
		CheckTx  cometTxResult `json:"check_tx"`
		TxResult cometTxResult `json:"tx_result"`
		Hash     string        `json:"hash"`
		Height   string        `json:"height"`
	} `json:"result"`
	Error *cometRPCError `json:"error,omitempty"`
}

type cometTx struct {
	Hash     string        `json:"hash"`
	Height   string        `json:"height"`
	Index    uint32        `json:"index"`
	TxResult cometTxResult `json:"tx_result"`
	Tx       []byte        `json:"tx"`
}

type cometTxLookup struct {
	Result cometTx        `json:"result"`
	Error  *cometRPCError `json:"error,omitempty"`
}

type cometTxSearch struct {
	Result struct {
		Txs        []cometTx `json:"txs"`
		TotalCount string    `json:"total_count"`
	} `json:"result"`
	Error *cometRPCError `json:"error,omitempty"`
}

type cometBlockResults struct {
	Result struct {
		Height     string          `json:"height"`
		TxsResults []cometTxResult `json:"txs_results"`
	} `json:"result"`
	Error *cometRPCError `json:"error,omitempty"`
}

type cometConsensusParams struct {
	Result struct {
		BlockHeight     string `json:"block_height"`
		ConsensusParams struct {
			Block struct {
				MaxGas string `json:"max_gas"`
			} `json:"block"`
		} `json:"consensus_params"`
	} `json:"result"`
	Error *cometRPCError `json:"error,omitempty"`
}

type BroadcastResponse struct {
	Transaction    chain.Transaction `json:"transaction"`
	Committed      bool              `json:"committed"`
	Height         uint64            `json:"height"`
	CometHash      string            `json:"cometHash"`
	TruthfulStatus string            `json:"truthfulStatus"`
}

type TransactionList struct {
	ImportedTransactionOrder []ImportedTransactionReference    `json:"importedTransactionOrder,omitempty"`
	ImportedHistory          *consensus.MigrationHistoryAnchor `json:"importedHistory,omitempty"`
	CometHistoryUpperHeight  int64                             `json:"cometHistoryUpperHeight,string,omitempty"`
	UnmappedTransactions     []CometTransactionReference       `json:"unmappedTransactions,omitempty"`
	PQBatches                []PQWholeView                     `json:"pqBatches,omitempty"`
	TransactionOrder         []CometTransactionReference       `json:"transactionOrder,omitempty"`
	Transactions             []chain.Transaction               `json:"transactions"`
	Page                     int                               `json:"page"`
	Limit                    int                               `json:"limit"`
	Total                    uint64                            `json:"total"`
	NextPage                 *int                              `json:"nextPage"`
	NextPageURL              string                            `json:"nextPageURL,omitempty"`
	TruthfulStatus           string                            `json:"truthfulStatus"`
}

func New(cfg Config) (*Gateway, error) {
	baseURL := strings.TrimRight(strings.TrimSpace(cfg.CometRPCURL), "/")
	if baseURL == "" {
		return nil, errors.New("CometBFT RPC URL is required")
	}
	if cfg.HTTPClient == nil {
		cfg.HTTPClient = &http.Client{Timeout: 8 * time.Second}
	}
	migrationHash := strings.ToLower(strings.TrimSpace(cfg.MigrationBlockHash))
	if (cfg.MigrationHeight == 0) != (migrationHash == "") {
		return nil, errors.New("migration height and block hash must be configured together")
	}
	if migrationHash != "" && !blockHashPattern.MatchString(migrationHash) {
		return nil, errors.New("migration block hash must be 64 hexadecimal characters")
	}
	pins := cfg.PQContractObserverPins
	if pins != nil {
		candidate := *pins
		if !candidate.valid() {
			return nil, errors.New("PQ contract observer requires a canonical node ID and three explicit network digests")
		}
		pins = &candidate
	}
	g := &Gateway{
		client:                  &client{baseURL: baseURL, httpClient: cfg.HTTPClient},
		activitySlot:            make(chan struct{}, 1),
		build:                   buildinfo.Normalize(cfg.Build),
		publicCutoverAuthorized: cfg.PublicCutoverAuthorized,
		migrationHeight:         cfg.MigrationHeight,
		migrationBlockHash:      migrationHash,
		pqContractObserverPins:  pins,
		mux:                     http.NewServeMux(),
	}
	g.routes()
	return g, nil
}

func (g *Gateway) Handler() http.Handler { return g.mux }

func (g *Gateway) routes() {
	g.mux.HandleFunc("GET /health", g.handleHealth)
	g.mux.HandleFunc("GET /status", g.handleStatus)
	g.mux.HandleFunc("GET /node/pq-identity", g.handlePQIdentity)
	g.mux.HandleFunc("GET /node/native-transfer-metadata", g.handleNativeTransferMetadata)
	g.mux.HandleFunc("GET /node/consensus-genesis", g.handlePQConsensusGenesis)
	g.mux.HandleFunc("GET /blocks/{height}", g.handleBlock)
	g.mux.HandleFunc("POST /transactions/broadcast", g.handleBroadcastTransaction)
	g.mux.HandleFunc("POST /transactions/pq/broadcast", g.handlePQMemberBroadcast)
	g.mux.HandleFunc("POST /transactions/pq/ethereum/broadcast", g.handlePQEthereumBroadcast)
	g.mux.HandleFunc("GET /transactions/pq/ethereum/{hash}", g.handlePQEthereumTransaction)
	g.mux.HandleFunc("GET /transactions/pq/ethereum/originals/{hash}", g.handlePQEthereumOriginal)
	g.mux.HandleFunc("POST /transactions/pq/actions/broadcast", g.handlePQActionBroadcast)
	g.mux.HandleFunc("GET /invoices/pq/{merchant}/{invoice}", g.handlePQInvoice)
	g.mux.HandleFunc("GET /transactions/pq/actions/{hash}", g.handlePQActionTransaction)
	g.mux.HandleFunc("GET /transactions/pq/actions/originals/{hash}", g.handlePQActionOriginal)
	g.mux.HandleFunc("GET /txs/{hash}/pq-action-finality-proof", g.handlePQActionABCIFinality)
	g.mux.HandleFunc("GET /transactions/pq/actions/originals/{hash}/pq-finality-proof", g.handlePQActionFinality)
	g.mux.HandleFunc("POST /transactions/pq/batches/broadcast", g.handlePQWholeBroadcast)
	g.mux.HandleFunc("GET /transactions/pq/batches/{hash}", g.handlePQBatch)
	g.mux.HandleFunc("GET /transactions/pq/wholes/{hash}", g.handlePQWhole)
	g.mux.HandleFunc("GET /transactions/pq/originals/{hash}", g.handlePQOriginal)
	g.mux.HandleFunc("GET /transactions/pq/originals/{hash}/finality-proof", g.handlePQFinality)
	g.mux.HandleFunc("GET /txs", g.handleTransactions)
	g.mux.HandleFunc("GET /txs/{hash}", g.handleTransaction)
	g.mux.HandleFunc("GET /txs/{hash}/pq-finality-proof", g.handlePQABCIFinality)
	g.mux.HandleFunc("GET /accounts/{address}", g.handleAccount)
	g.mux.HandleFunc("GET /accounts/{address}/committed-observation", g.handleWalletCommittedAccount)
	g.mux.HandleFunc("GET /accounts/{address}/activity", g.handleAccountActivity)
	g.mux.HandleFunc("GET /accounts/{address}/authorization", g.handlePQAuthorization)
	g.mux.HandleFunc("POST /accounts/{address}/authorization/register", g.handlePQInitialRegistrationBroadcast)
	g.mux.HandleFunc("POST /accounts/{address}/authorization/migrate", g.handlePQMigrationBroadcast)
	g.mux.HandleFunc("POST /accounts/{address}/authorization/revoke", g.handlePQRevocationBroadcast)
	g.mux.HandleFunc("GET /economics/fees", g.handleEconomicsFees)
	g.mux.HandleFunc("GET /economics/fees/{id}", g.handleEconomicsFee)
	g.mux.HandleFunc("POST /quant/mandates", g.handleQuantMutation)
	g.mux.HandleFunc("GET /quant/mandates", g.handleQuantMandates)
	g.mux.HandleFunc("GET /quant/mandates/{id}", g.handleQuantMandate)
	g.mux.HandleFunc("POST /quant/mandates/{id}/revoke", g.handleQuantMutation)
	g.mux.HandleFunc("POST /quant/mandates/{id}/kill", g.handleQuantMutation)
	g.mux.HandleFunc("POST /quant/vaults", g.handleQuantMutation)
	g.mux.HandleFunc("GET /quant/vaults", g.handleQuantVaults)
	g.mux.HandleFunc("GET /quant/vaults/{id}", g.handleQuantVault)
	g.mux.HandleFunc("POST /quant/vaults/{id}/deposit", g.handleQuantMutation)
	g.mux.HandleFunc("POST /quant/vaults/{id}/withdraw", g.handleQuantMutation)
	g.mux.HandleFunc("POST /quant/vaults/{id}/emergency-exit", g.handleQuantMutation)
	g.mux.HandleFunc("GET /quant/audit", g.handleQuantAudit)
	g.mux.HandleFunc("POST /dex/assets", g.handleDEXMutation)
	g.mux.HandleFunc("GET /dex/assets", g.handleDEXAssets)
	g.mux.HandleFunc("GET /dex/assets/{id}", g.handleDEXAsset)
	g.mux.HandleFunc("POST /dex/assets/{id}/mint", g.handleDEXMutation)
	g.mux.HandleFunc("POST /dex/assets/{id}/transfer", g.handleDEXMutation)
	g.mux.HandleFunc("GET /dex/balances/{address}", g.handleDEXBalances)
	g.mux.HandleFunc("POST /dex/pools", g.handleDEXMutation)
	g.mux.HandleFunc("GET /dex/pools", g.handleDEXPools)
	g.mux.HandleFunc("GET /dex/pools/{id}", g.handleDEXPool)
	g.mux.HandleFunc("POST /dex/pools/{id}/liquidity/add", g.handleDEXMutation)
	g.mux.HandleFunc("POST /dex/pools/{id}/liquidity/remove", g.handleDEXMutation)
	g.mux.HandleFunc("POST /dex/pools/{id}/swaps/exact-input", g.handleDEXMutation)
	g.mux.HandleFunc("POST /dex/pools/{id}/swaps/exact-output", g.handleDEXMutation)
	g.mux.HandleFunc("GET /dex/events", g.handleDEXEvents)
	g.mux.HandleFunc("POST /aa/accounts", g.handleAccountAbstractionMutation)
	g.mux.HandleFunc("GET /aa/accounts", g.handleSmartAccounts)
	g.mux.HandleFunc("GET /aa/accounts/{address}", g.handleSmartAccount)
	g.mux.HandleFunc("POST /aa/paymasters", g.handleAccountAbstractionMutation)
	g.mux.HandleFunc("GET /aa/paymasters", g.handlePaymasters)
	g.mux.HandleFunc("GET /aa/paymasters/{id}", g.handlePaymaster)
	g.mux.HandleFunc("POST /aa/user-operations", g.handleAccountAbstractionMutation)
	g.mux.HandleFunc("GET /aa/user-operations", g.handleUserOperations)
	g.mux.HandleFunc("GET /aa/user-operations/{id}", g.handleUserOperation)
	g.mux.HandleFunc("POST /staking/delegations", g.handleStakingMutation)
	g.mux.HandleFunc("GET /staking/delegations", g.handleStakeDelegations)
	g.mux.HandleFunc("GET /staking/delegations/{id}", g.handleStakeDelegation)
	g.mux.HandleFunc("POST /staking/unbondings", g.handleStakingMutation)
	g.mux.HandleFunc("GET /staking/unbondings", g.handleUnbondings)
	g.mux.HandleFunc("GET /staking/unbondings/{id}", g.handleUnbonding)
	g.mux.HandleFunc("POST /staking/withdrawals", g.handleStakingMutation)
	g.mux.HandleFunc("GET /staking/summary", g.handleStakingSummary)
	g.mux.HandleFunc("GET /treasury/snapshot", g.handleTreasurySnapshot)
	g.mux.HandleFunc("GET /solvency/snapshot", g.handleSolvencySnapshot)
	g.mux.HandleFunc("GET /solvency/liabilities/{address}", g.handleSolvencyLiabilityProof)
	g.mux.HandleFunc("POST /ai/permissions", g.handleAIMutation)
	g.mux.HandleFunc("GET /ai/permissions", g.handleAIPermissions)
	g.mux.HandleFunc("GET /ai/permissions/{id}", g.handleAIPermission)
	g.mux.HandleFunc("POST /ai/actions", g.handleAIMutation)
	g.mux.HandleFunc("GET /ai/actions", g.handleAIActions)
	g.mux.HandleFunc("GET /ai/actions/{id}", g.handleAIAction)
	g.mux.HandleFunc("POST /ai/actions/{id}/approve", g.handleAIMutation)
	g.mux.HandleFunc("POST /ai/actions/{id}/reject", g.handleAIMutation)
	g.mux.HandleFunc("GET /ai/audit", g.handleAIAudit)
	g.mux.HandleFunc("POST /pay/intents", g.handlePayMutation)
	g.mux.HandleFunc("GET /pay/intents/{id}", g.handlePayIntent)
	g.mux.HandleFunc("POST /pay/invoices", g.handlePayMutation)
	g.mux.HandleFunc("GET /pay/invoices/{id}", g.handlePayInvoice)
	g.mux.HandleFunc("POST /pay/refunds", g.handlePayMutation)
	g.mux.HandleFunc("GET /pay/refunds/{id}", g.handlePayRefund)
	g.mux.HandleFunc("POST /pay/webhook-signatures", g.handlePayMutation)
	g.mux.HandleFunc("GET /pay/webhook-signatures/{eventId}", g.handlePayWebhook)
	g.mux.HandleFunc("GET /pay/events", g.handlePayEvents)
	g.mux.HandleFunc("GET /pay/events/{id}", g.handlePayEvent)
	g.mux.HandleFunc("GET /pay/idempotency", g.handlePayIdempotency)
	g.mux.HandleFunc("GET /resource-market/policy", g.handleResourcePolicy)
	g.mux.HandleFunc("GET /resource-market/quote", g.handleResourceQuote)
	g.mux.HandleFunc("GET /resource-market/analytics", g.handleResourceAnalytics)
	g.mux.HandleFunc("POST /resource-market/delegations", g.handleResourceMutation)
	g.mux.HandleFunc("GET /resource-market/delegations/{address}", g.handleResourceDelegations)
	g.mux.HandleFunc("POST /resource-market/rent", g.handleResourceMutation)
	g.mux.HandleFunc("GET /resource-market/rentals/{id}", g.handleResourceRental)
	g.mux.HandleFunc("GET /resource-market/income/{address}", g.handleResourceIncome)
	g.mux.HandleFunc("GET /resource-market/idempotency", g.handleResourceIdempotency)
	g.mux.HandleFunc("POST /resource-market/pools", g.handleResourceSponsorMutation)
	g.mux.HandleFunc("GET /resource-market/pools", g.handleResourcePools)
	g.mux.HandleFunc("GET /resource-market/pools/{id}", g.handleResourcePool)
	g.mux.HandleFunc("POST /resource-market/pools/{id}/fund", g.handleResourceSponsorMutation)
	g.mux.HandleFunc("POST /resource-market/pools/{id}/policy", g.handleResourceSponsorMutation)
	g.mux.HandleFunc("POST /resource-market/pools/{id}/status", g.handleResourceSponsorMutation)
	g.mux.HandleFunc("POST /resource-market/sponsorships", g.handleResourceSponsorMutation)
	g.mux.HandleFunc("GET /resource-market/sponsorships", g.handleResourceSponsorships)
	g.mux.HandleFunc("GET /resource-market/sponsorships/{id}", g.handleResourceSponsorship)
	g.mux.HandleFunc("GET /resource-market/sponsor-audit", g.handleResourceSponsorAudit)
	g.mux.HandleFunc("GET /resources/{address}", g.handleResourceBalance)
	g.mux.HandleFunc("POST /governance/requests", g.handleTrustMutation)
	g.mux.HandleFunc("GET /governance/requests/{id}", g.handleGovernanceRequest)
	g.mux.HandleFunc("POST /governance/requests/{id}/review", g.handleTrustMutation)
	g.mux.HandleFunc("POST /governance/requests/{id}/reject", g.handleTrustMutation)
	g.mux.HandleFunc("GET /governance/request-validity-rules", g.handleRequestValidityRules)
	g.mux.HandleFunc("GET /governance/transparency", g.handleTransparencyReport)
	g.mux.HandleFunc("POST /trust/appeals", g.handleTrustMutation)
	g.mux.HandleFunc("GET /trust/appeals/{id}", g.handleTrustAppeal)
	g.mux.HandleFunc("POST /trust/appeals/{id}/resolve", g.handleTrustMutation)
	g.mux.HandleFunc("POST /trust/labels", g.handleTrustMutation)
	g.mux.HandleFunc("GET /trust/labels/{id}", g.handleTrustLabel)
	g.mux.HandleFunc("GET /trust/trace/{address}", g.handleTrustTrace)
	g.mux.HandleFunc("POST /trust/evidence", g.handleTrustMutation)
	g.mux.HandleFunc("GET /trust/evidence/{id}", g.handleTrustEvidence)
	g.mux.HandleFunc("POST /trust/tracking-reviews", g.handleTrustMutation)
	g.mux.HandleFunc("GET /trust/tracking-reviews/{id}", g.handleTrackingReview)
	g.mux.HandleFunc("POST /ide/deploy", g.handleIDEMutation)
	g.mux.HandleFunc("POST /ide/execute", g.handleIDEMutation)
	g.mux.HandleFunc("POST /ide/call", g.handleIDECall)
	g.mux.HandleFunc("GET /ide/contracts", g.handleIDEContractList)
	g.mux.HandleFunc("GET /ide/contracts/{address}", g.handleIDEContract)
	g.mux.HandleFunc("GET /ide/contracts/{address}/pq-execution-state", g.handlePQContractExecutionState)
	g.mux.HandleFunc("GET /ide/verifier/{address}", g.handleIDEVerifier)
	g.mux.HandleFunc("GET /validators", g.handleValidators)
	g.mux.HandleFunc("GET /node/identity", g.handleNodeIdentity)
	g.mux.HandleFunc("POST /evm", g.handleEVM)
	g.mux.HandleFunc("POST /{$}", g.handleEVM)
}

func (c *client) get(ctx context.Context, path string, query url.Values, out any) error {
	return c.getBounded(ctx, path, query, out, 4<<20)
}

func (c *client) getBounded(ctx context.Context, path string, query url.Values, out any, limit int64) error {
	endpoint := c.baseURL + path
	if len(query) > 0 {
		endpoint += "?" + query.Encode()
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return err
	}
	httpClient := c.httpClient
	if path == "/broadcast_tx_commit" {
		// This legacy Comet GET performs a write. Like postBroadcast, keep the
		// configured authority and never redirect/replay the signed request.
		// Copy the client so ordinary read behavior remains unchanged.
		writeClient := *httpClient
		writeClient.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
		httpClient = &writeClient
	}
	resp, err := httpClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	payload, err := readCometBody(resp.Body, limit)
	if err != nil {
		return fmt.Errorf("read CometBFT %s: %w", path, err)
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		var envelope struct {
			Error *cometRPCError `json:"error"`
		}
		if json.Unmarshal(payload, &envelope) != nil || envelope.Error == nil {
			return fmt.Errorf("CometBFT %s returned HTTP %d", path, resp.StatusCode)
		}
	}
	if err := json.Unmarshal(payload, out); err != nil {
		return fmt.Errorf("decode CometBFT %s: %w", path, err)
	}
	return nil
}

func (g *Gateway) status(ctx context.Context) (Status, error) {
	var upstream struct {
		cometStatus
		Error *cometRPCError `json:"error"`
	}
	if err := g.client.get(ctx, "/status", nil, &upstream); err != nil {
		return Status{}, err
	}
	if upstream.Error != nil {
		return Status{}, fmt.Errorf("CometBFT /status RPC error code %d", upstream.Error.Code)
	}
	return g.mapStatus(ctx, upstream.cometStatus, false)
}

func (g *Gateway) mapStatus(ctx context.Context, upstream cometStatus, pinValidators bool) (Status, error) {
	if upstream.Result.NodeInfo.Network != "ynx_6423-1" {
		return Status{}, fmt.Errorf("unexpected CometBFT chain ID %q", upstream.Result.NodeInfo.Network)
	}
	height, err := strconv.ParseUint(upstream.Result.SyncInfo.LatestBlockHeight, 10, 64)
	if err != nil || height == 0 {
		return Status{}, fmt.Errorf("invalid CometBFT height %q", upstream.Result.SyncInfo.LatestBlockHeight)
	}
	earliestHeight, err := strconv.ParseUint(upstream.Result.SyncInfo.EarliestBlockHeight, 10, 64)
	if err != nil || earliestHeight == 0 || earliestHeight > height {
		return Status{}, fmt.Errorf("invalid CometBFT earliest height %q", upstream.Result.SyncInfo.EarliestBlockHeight)
	}
	if !blockHashPattern.MatchString(upstream.Result.SyncInfo.EarliestBlockHash) || !blockHashPattern.MatchString(upstream.Result.SyncInfo.LatestBlockHash) {
		return Status{}, fmt.Errorf("invalid CometBFT earliest/latest block hash")
	}
	if upstream.Result.SyncInfo.EarliestBlockTime.IsZero() || upstream.Result.SyncInfo.LatestBlockTime.IsZero() || upstream.Result.SyncInfo.EarliestBlockTime.After(upstream.Result.SyncInfo.LatestBlockTime) {
		return Status{}, fmt.Errorf("invalid CometBFT earliest/latest block time")
	}
	var validatorCount int
	if pinValidators {
		// The default Comet validators query can use the next block's set.
		validatorCount, err = g.walletValidatorCountAtHeight(ctx, strconv.FormatUint(height, 10))
	} else {
		var validators cometValidators
		validators, err = g.validators(ctx)
		validatorCount = len(validators.Result.Validators)
	}
	if err != nil {
		return Status{}, err
	}
	return Status{
		Network:              "YNX Testnet",
		Slug:                 "testnet",
		ChainID:              6423,
		NativeCoinName:       "YNXT",
		NativeCurrencySymbol: "YNXT",
		Decimals:             18,
		PublicNetwork:        true,
		Height:               height,
		LatestBlockHash:      strings.ToLower(upstream.Result.SyncInfo.LatestBlockHash),
		LatestBlockTime:      upstream.Result.SyncInfo.LatestBlockTime,
		EarliestBlockHeight:  earliestHeight,
		EarliestBlockHash:    strings.ToLower(upstream.Result.SyncInfo.EarliestBlockHash),
		EarliestBlockTime:    upstream.Result.SyncInfo.EarliestBlockTime,
		ValidatorCount:       validatorCount,
		PendingTxCount:       0,
		TruthfulStatus:       "cometbft-rpc-and-abci-backed",
		ConsensusEngine:      "cometbft",
		CometChainID:         upstream.Result.NodeInfo.Network,
		PublicCutoverReady:   g.publicCutoverReady(),
		MigrationHeight:      g.migrationHeight,
		MigrationBlockHash:   g.migrationBlockHash,
		CatchingUp:           upstream.Result.SyncInfo.CatchingUp != nil && *upstream.Result.SyncInfo.CatchingUp,
		Build:                g.build,
	}, nil
}

func (g *Gateway) validators(ctx context.Context) (cometValidators, error) {
	var upstream struct {
		cometValidators
		Error *cometRPCError `json:"error"`
	}
	query := url.Values{"page": {"1"}, "per_page": {"100"}}
	if err := g.client.get(ctx, "/validators", query, &upstream); err != nil {
		return cometValidators{}, err
	}
	if upstream.Error != nil {
		return cometValidators{}, fmt.Errorf("CometBFT /validators RPC error code %d", upstream.Error.Code)
	}
	if len(upstream.Result.Validators) != 4 {
		return cometValidators{}, fmt.Errorf("expected 4 CometBFT validators, got %d", len(upstream.Result.Validators))
	}
	return upstream.cometValidators, nil
}

func (g *Gateway) handleHealth(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	if budget := g.client.httpClient.Timeout; budget > 0 {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, budget)
		defer cancel()
	}
	status, err := g.status(ctx)
	if err != nil {
		message := err.Error()
		var requestErr *url.Error
		if errors.As(err, &requestErr) {
			// The HTTP client's diagnostic may include the configured private URL.
			message = "configured CometBFT RPC request failed"
			if requestErr.Timeout() || errors.Is(err, context.DeadlineExceeded) {
				message = "configured CometBFT RPC request timed out"
			}
		}
		writeJSON(w, http.StatusBadGateway, map[string]any{"ok": false, "service": "ynx-bft-gatewayd", "error": message, "publicCutoverReady": false})
		return
	}
	writeJSON(w, http.StatusOK, Health{
		OK:                 true,
		Service:            "ynx-bft-gatewayd",
		Mode:               "cometbft-backed",
		ChainID:            status.ChainID,
		NativeSymbol:       status.NativeCurrencySymbol,
		CometChainID:       status.CometChainID,
		Height:             status.Height,
		ValidatorCount:     status.ValidatorCount,
		PublicCutoverReady: g.publicCutoverReady(),
		Implemented:        implementedCapabilities,
		Missing:            missingCutoverCapabilities,
		TruthfulStatus:     status.TruthfulStatus,
		Build:              g.build,
		LastCheckedAt:      time.Now().UTC(),
		MigrationHeight:    g.migrationHeight,
		MigrationBlockHash: g.migrationBlockHash,
	})
}

func (g *Gateway) publicCutoverReady() bool {
	if !g.publicCutoverAuthorized || len(missingCutoverCapabilities) != 0 || !buildCommitPattern.MatchString(g.build.Commit) || g.build.Commit == strings.Repeat("0", 40) {
		return false
	}
	// The v1 operation/release label remains a display alias. The complete
	// commit above is retained in every observation for independent pin checks.
	if g.build.Release != "ynx-bft-gateway-"+g.build.Commit[:12] {
		return false
	}
	parsed, err := time.Parse(time.RFC3339, g.build.BuildTime)
	if err != nil {
		return false
	}
	_, offset := parsed.Zone()
	return offset == 0
}

func (g *Gateway) handleStatus(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	status, err := g.walletStatus(r.Context())
	if err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, status)
}

// Wallet's existing health contract requires a real sync observation and a
// recoverable committed application state. Neither a successful RPC response
// nor /abci_info's height alone proves persistence: an in-memory application
// returns the same Info fields. Keep /health's existing observations separate.
// These are configured-RPC storage observations, never consensus finality or a
// replacement for the Wallet's independently supplied network/build pins.
func (g *Gateway) walletStatus(ctx context.Context) (Status, error) {
	// Bound the whole observation, including a resample, to the configured
	// upstream time budget. A shorter caller deadline still takes precedence.
	if budget := g.client.httpClient.Timeout; budget > 0 {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, budget)
		defer cancel()
	}
	status, advancedTo, err := g.walletStatusObservation(ctx)
	if advancedTo == 0 || ctx.Err() != nil {
		return status, err
	}
	// When the chain advances between reads, collect one complete replacement
	// observation within the same request budget.
	replacement, _, retryErr := g.walletStatusObservation(ctx)
	if retryErr != nil {
		return Status{}, errors.Join(err, retryErr)
	}
	if replacement.Height < advancedTo {
		return Status{}, err
	}
	return replacement, nil
}

// The second return value is the minimum replacement height from a
// well-formed forward advance. Other mismatches fail the observation.
func (g *Gateway) walletStatusObservation(ctx context.Context) (Status, uint64, error) {
	raw, err := g.identityRPCResult(ctx, "/status", nil, 64<<10)
	if err != nil {
		return Status{}, 0, err
	}
	var upstream cometStatus
	if err = json.Unmarshal(raw, &upstream.Result); err != nil {
		return Status{}, 0, errors.New("invalid CometBFT status observation")
	}
	if upstream.Result.SyncInfo.CatchingUp == nil {
		return Status{}, 0, errors.New("CometBFT status lacks explicit synchronization state")
	}
	status, err := g.mapStatus(ctx, upstream, true)
	if err != nil {
		return Status{}, 0, err
	}
	// /status.latest_app_hash belongs to the latest block HEADER (H-1 state).
	// /abci_info reports the application's current committed H/hash instead.
	infoRaw, err := g.identityRPCResult(ctx, "/abci_info", nil, 64<<10)
	if err != nil {
		return Status{}, 0, err
	}
	var info struct {
		Response struct {
			Data             string `json:"data"`
			Version          string `json:"version"`
			AppVersion       string `json:"app_version"`
			LastBlockHeight  string `json:"last_block_height"`
			LastBlockAppHash []byte `json:"last_block_app_hash"`
		} `json:"response"`
	}
	if err = json.Unmarshal(infoRaw, &info); err != nil {
		return Status{}, 0, errors.New("invalid ABCI Info observation")
	}
	infoHeight, err := strconv.ParseInt(info.Response.LastBlockHeight, 10, 64)
	if err != nil || infoHeight <= 0 || strconv.FormatInt(infoHeight, 10) != info.Response.LastBlockHeight || len(info.Response.LastBlockAppHash) != 32 || info.Response.Data != consensus.ApplicationName {
		return Status{}, 0, errors.New("CometBFT and ABCI Info observations disagree")
	}
	if uint64(infoHeight) != status.Height {
		advancedTo := uint64(0)
		if uint64(infoHeight) > status.Height {
			advancedTo = uint64(infoHeight)
		}
		return Status{}, advancedTo, errors.New("CometBFT and ABCI Info observations disagree")
	}
	view, height, err := g.queryApplicationPersistence(ctx)
	if err != nil {
		return Status{}, 0, err
	}
	if err = consensus.ValidateApplicationPersistenceView(view); err != nil {
		return Status{}, 0, err
	}
	if height != view.StateHeight || view.StateHeight != infoHeight || view.StateAppHash != fmt.Sprintf("%x", info.Response.LastBlockAppHash) {
		advancedTo := uint64(0)
		if height == view.StateHeight && height > infoHeight {
			advancedTo = uint64(height)
		}
		return Status{}, advancedTo, errors.New("CometBFT and ABCI persistence observations disagree")
	}
	status.Persistence = view.Persistence
	status.PersistenceError = view.PersistenceError
	status.PersistenceObservation = &view
	return status, 0, nil
}

func (g *Gateway) queryApplicationPersistence(ctx context.Context) (consensus.ApplicationPersistenceView, int64, error) {
	var view consensus.ApplicationPersistenceView
	raw, err := g.identityRPCResult(ctx, "/abci_query", url.Values{"path": {strconv.Quote(consensus.ApplicationPersistencePath)}}, 64<<10)
	if err != nil {
		return view, 0, err
	}
	var result cometABCIQuery
	if err = json.Unmarshal(raw, &result.Result); err != nil || result.Result.Response.Code != 0 {
		return view, 0, errors.New("ABCI persistence query unavailable")
	}
	response := result.Result.Response
	height, err := strconv.ParseInt(response.Height, 10, 64)
	if err != nil || height <= 0 || strconv.FormatInt(height, 10) != response.Height {
		return view, 0, errors.New("invalid ABCI persistence response height")
	}
	value, err := base64.StdEncoding.DecodeString(response.Value)
	if err != nil || len(value) == 0 || len(value) > 4<<10 || base64.StdEncoding.EncodeToString(value) != response.Value {
		return view, 0, errors.New("invalid bounded ABCI persistence value")
	}
	if err = strictPQJSON(value, &view); err != nil {
		return view, 0, err
	}
	return view, height, nil
}

func (g *Gateway) handleBlock(w http.ResponseWriter, r *http.Request) {
	height, err := strconv.ParseUint(r.PathValue("height"), 10, 64)
	if err != nil || strconv.FormatUint(height, 10) != r.PathValue("height") || height == 0 && g.migrationHeight == 0 {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "positive block height is required"})
		return
	}
	if g.migrationHeight != 0 && height <= g.migrationHeight {
		g.handleImportedBlock(w, r, height)
		return
	}
	block, err := g.block(r.Context(), height)
	if err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, block)
}

type committedBlockEvidence struct {
	Block           chain.Block
	Projection      ProjectedBlock
	AppHash         string
	DataHash        string
	RawTransactions [][]byte
	// Original Comet position -> ordinary projection position, or -1 for a
	// native PQ container. This avoids scanning the shorter slice per lookup.
	MappedTransactionIndexes []int
}

func (g *Gateway) block(ctx context.Context, height uint64) (ProjectedBlock, error) {
	evidence, err := g.blockAtHeight(ctx, height)
	if err != nil {
		return ProjectedBlock{}, err
	}
	return evidence.Projection, nil
}

func (g *Gateway) blockAtHeight(ctx context.Context, height uint64) (committedBlockEvidence, error) {
	var upstream cometBlock
	if err := g.client.getBounded(ctx, "/block", url.Values{"height": {strconv.FormatUint(height, 10)}}, &upstream, cometBlockReadBytes); err != nil {
		return committedBlockEvidence{}, err
	}
	if upstream.Error != nil {
		return committedBlockEvidence{}, errors.New(cometError(upstream.Error))
	}
	return g.mapCometBlock(ctx, upstream, height, "")
}

func (g *Gateway) blockByHash(ctx context.Context, hash string) (committedBlockEvidence, bool, error) {
	var upstream cometBlock
	if err := g.client.getBounded(ctx, "/block_by_hash", url.Values{"hash": {hash}}, &upstream, cometBlockReadBytes); err != nil {
		return committedBlockEvidence{}, false, err
	}
	if upstream.Error != nil {
		message := cometError(upstream.Error)
		if strings.Contains(strings.ToLower(message), "not found") {
			return committedBlockEvidence{}, false, nil
		}
		return committedBlockEvidence{}, false, errors.New(message)
	}
	height, err := strconv.ParseUint(upstream.Result.Block.Header.Height, 10, 64)
	if err != nil || height == 0 {
		return committedBlockEvidence{}, false, errors.New("CometBFT block-by-hash returned an invalid height")
	}
	evidence, err := g.mapCometBlock(ctx, upstream, height, hash)
	if err != nil {
		return committedBlockEvidence{}, false, err
	}
	return evidence, true, nil
}

func (g *Gateway) mapCometBlock(ctx context.Context, upstream cometBlock, expectedHeight uint64, expectedHash string) (committedBlockEvidence, error) {
	parsedHeight, err := strconv.ParseUint(upstream.Result.Block.Header.Height, 10, 64)
	if err != nil || parsedHeight != expectedHeight {
		return committedBlockEvidence{}, errors.New("CometBFT block height mismatch")
	}
	blockHash := strings.ToLower(upstream.Result.BlockID.Hash)
	if !blockHashPattern.MatchString(blockHash) {
		return committedBlockEvidence{}, errors.New("CometBFT block hash is invalid")
	}
	if expectedHash != "" && blockHash != strings.TrimPrefix(expectedHash, "0x") {
		return committedBlockEvidence{}, errors.New("CometBFT block-by-hash evidence mismatch")
	}
	proposer := strings.ToLower(upstream.Result.Block.Header.Proposer)
	if len(proposer) != 40 || !blockHashPattern.MatchString(strings.Repeat("0", 24)+proposer) {
		return committedBlockEvidence{}, errors.New("CometBFT proposer address is invalid")
	}
	transactions := make([]chain.Transaction, 0, len(upstream.Result.Block.Data.Txs))
	var batches []PQWholeView
	var unmapped []CometTransactionReference
	order := make([]CometTransactionReference, 0, len(upstream.Result.Block.Data.Txs))
	var results []cometTxResult
	mappedIndexes := make([]int, len(upstream.Result.Block.Data.Txs))
	for index, payload := range upstream.Result.Block.Data.Txs {
		mappedIndexes[index] = -1
		if isPQEthereumEnvelope(payload) {
			if results == nil {
				results, err = g.wholeBlockResults(ctx, expectedHeight, len(upstream.Result.Block.Data.Txs))
				if err != nil {
					return committedBlockEvidence{}, err
				}
			}
			view, err := g.projectPQEthereum(ctx, cometTx{Hash: strings.TrimPrefix(consensus.SignedTransactionHash(payload), "0x"), Height: strconv.FormatUint(expectedHeight, 10), Index: uint32(index), Tx: payload, TxResult: results[index]}, nil, 0)
			if err != nil {
				return committedBlockEvidence{}, err
			}
			if !view.Committed || view.transaction.BlockHash != blockHash {
				return committedBlockEvidence{}, errors.New("PQ Ethereum block projection lacks matching committed execution")
			}
			mappedIndexes[index] = len(transactions)
			transactions = append(transactions, view.transaction)
			order = append(order, CometTransactionReference{Hash: view.NativeTransactionHash, Type: consensus.PQEthereumValueType, CometIndex: uint32(index), Height: expectedHeight})
			continue
		}
		if isWholeEnvelope(payload) {
			if results == nil {
				results, err = g.wholeBlockResults(ctx, expectedHeight, len(upstream.Result.Block.Data.Txs))
				if err != nil {
					return committedBlockEvidence{}, err
				}
			}
			hash := consensus.SignedTransactionHash(payload)
			view, err := g.projectPQWhole(ctx, cometTx{Hash: strings.TrimPrefix(hash, "0x"), Height: strconv.FormatUint(expectedHeight, 10), Index: uint32(index), Tx: payload, TxResult: results[index]})
			if err != nil {
				return committedBlockEvidence{}, err
			}
			batches = append(batches, compactWhole(view))
			order = append(order, CometTransactionReference{Hash: hash, Type: consensus.PQWholeType, CometIndex: uint32(index), Height: expectedHeight})
			continue
		}
		ref, unsupported, err := unmappedPQTransaction(cometTx{Hash: strings.TrimPrefix(consensus.SignedTransactionHash(payload), "0x"), Height: strconv.FormatUint(expectedHeight, 10), Index: uint32(index), Tx: payload})
		if err != nil {
			return committedBlockEvidence{}, err
		}
		if unsupported {
			unmapped = append(unmapped, ref)
			order = append(order, ref)
			continue
		}
		tx, err := mappedTransaction(payload, parsedHeight, upstream.Result.BlockID.Hash, upstream.Result.Block.Header.Time)
		if err != nil {
			return committedBlockEvidence{}, errors.New("block contains an unsupported transaction envelope")
		}
		if tx.Type == consensus.ActionResourceSponsor {
			id := "rss_" + consensus.ApplicationActionRecordID("resource-sponsorship", tx.Hash)
			var record consensus.BFTResourceSponsorship
			if err := g.queryABCIJSON(ctx, "/resource/sponsorships/"+id, &record); err != nil || record.TxHash != tx.Hash || record.Beneficiary != tx.From {
				return committedBlockEvidence{}, errors.New("committed Resource sponsorship evidence mismatch")
			}
			tx.Sponsor, tx.SponsorPoolID, tx.ResourceSource = record.Sponsor, record.PoolID, record.ResourceSource
			tx.ResourceType, tx.ResourceConsumed, tx.ActionReference = record.ResourceType, record.Amount, record.ActionReference
		}
		mappedIndexes[index] = len(transactions)
		transactions = append(transactions, tx)
		order = append(order, CometTransactionReference{Hash: tx.Hash, Type: tx.Type, CometIndex: uint32(index), Height: expectedHeight})
	}
	parentHash := strings.ToLower(upstream.Result.Block.Header.LastBlockID.Hash)
	if parentHash != "" && !blockHashPattern.MatchString(parentHash) {
		return committedBlockEvidence{}, errors.New("CometBFT parent block hash is invalid")
	}
	if g.migrationHeight > 0 && expectedHeight == g.migrationHeight+1 {
		if parentHash != "" && parentHash != g.migrationBlockHash {
			return committedBlockEvidence{}, errors.New("candidate first block parent differs from the approved migration anchor")
		}
		parentHash = g.migrationBlockHash
	}
	appHash := strings.ToLower(upstream.Result.Block.Header.AppHash)
	if appHash != "" && !blockHashPattern.MatchString(appHash) {
		return committedBlockEvidence{}, errors.New("CometBFT AppHash is invalid")
	}
	dataHash := strings.ToLower(upstream.Result.Block.Header.DataHash)
	if dataHash != "" && !blockHashPattern.MatchString(dataHash) {
		return committedBlockEvidence{}, errors.New("CometBFT data hash is invalid")
	}
	block := chain.Block{
		Height:       parsedHeight,
		Hash:         blockHash,
		ParentHash:   parentHash,
		Time:         upstream.Result.Block.Header.Time,
		Validator:    proposer,
		Transactions: transactions,
	}
	return committedBlockEvidence{Block: block,
		Projection: ProjectedBlock{Block: block, UnmappedTransactions: unmapped, PQBatches: batches, CometTransactionCount: len(upstream.Result.Block.Data.Txs), TransactionOrder: order},
		AppHash:    appHash, DataHash: dataHash, RawTransactions: upstream.Result.Block.Data.Txs, MappedTransactionIndexes: mappedIndexes}, nil
}

func mappedTransaction(payload []byte, height uint64, blockHash string, blockTime time.Time) (chain.Transaction, error) {
	kind, err := consensus.TransactionEnvelopeType(payload)
	if err != nil {
		return chain.Transaction{}, err
	}
	if kind == consensus.EthereumLegacyTransferType || kind == consensus.EthereumAccessListTransferType || kind == consensus.EthereumDynamicFeeTransferType {
		tx, err := consensus.DecodeEthereumValueTransfer(payload)
		if err != nil || tx.Verify(6423) != nil || tx.EnvelopeType != kind {
			return chain.Transaction{}, errors.New("invalid bounded Ethereum value transfer")
		}
		memo := "EIP-155 legacy Ethereum value transfer"
		if kind == consensus.EthereumAccessListTransferType {
			memo = "EIP-2930 empty-access-list Ethereum value transfer"
		} else if kind == consensus.EthereumDynamicFeeTransferType {
			memo = "EIP-1559 zero-base-fee Ethereum value transfer"
		}
		return chain.Transaction{
			Hash: tx.Hash, Type: kind, From: tx.From, To: tx.To,
			Amount: tx.Value, Fee: tx.Fee, Nonce: tx.Nonce, BlockHash: strings.ToLower(blockHash),
			BlockNum: height, Timestamp: blockTime, Memo: memo,
		}, nil
	}
	if kind == consensus.SignedActionType {
		tx, err := consensus.DecodeSignedApplicationAction(payload)
		if err != nil || tx.Verify(6423) != nil {
			return chain.Transaction{}, errors.New("invalid signed application action")
		}
		mapped := chain.Transaction{
			Hash: consensus.ApplicationActionHash(payload), Type: tx.Action, From: tx.Signer,
			Fee: tx.Fee, Nonce: tx.Nonce, BlockHash: strings.ToLower(blockHash), BlockNum: height,
			Timestamp: blockTime, Memo: "signed BFT application action",
		}
		if tx.Action == consensus.ActionIDEContractCall {
			var call consensus.IDEContractCallPayload
			if json.Unmarshal(tx.Payload, &call) != nil {
				return chain.Transaction{}, errors.New("invalid IDE contract call payload")
			}
			mapped.To = call.Address
		}
		if tx.Action == consensus.ActionResourceSponsor {
			var sponsor consensus.ResourceSponsorshipPayload
			if json.Unmarshal(tx.Payload, &sponsor) != nil {
				return chain.Transaction{}, errors.New("invalid Resource sponsorship payload")
			}
			mapped.SponsorPoolID, mapped.ResourceType, mapped.ResourceConsumed, mapped.ActionReference = sponsor.PoolID, sponsor.ResourceType, sponsor.Amount, sponsor.ActionReference
		}
		return mapped, nil
	}
	tx, err := consensus.DecodeSignedTransaction(payload)
	if err != nil {
		return chain.Transaction{}, err
	}
	if err := tx.Verify(6423); err != nil {
		return chain.Transaction{}, err
	}
	return chain.Transaction{
		Hash:      consensus.SignedTransactionHash(payload),
		Type:      tx.Type,
		From:      tx.From,
		To:        tx.To,
		Amount:    tx.Amount,
		Fee:       tx.Fee,
		Nonce:     tx.Nonce,
		BlockHash: strings.ToLower(blockHash),
		BlockNum:  height,
		Timestamp: blockTime,
	}, nil
}

func mappedTransactionHash(payload []byte) (string, error) {
	kind, err := consensus.TransactionEnvelopeType(payload)
	if err != nil {
		return "", err
	}
	switch kind {
	case consensus.EthereumLegacyTransferType, consensus.EthereumAccessListTransferType, consensus.EthereumDynamicFeeTransferType:
		tx, err := consensus.DecodeEthereumValueTransfer(payload)
		if err != nil {
			return "", err
		}
		if err := tx.Verify(6423); err != nil || tx.EnvelopeType != kind {
			return "", errors.New("invalid bounded Ethereum value transfer")
		}
		return tx.Hash, nil
	case consensus.SignedActionType:
		tx, err := consensus.DecodeSignedApplicationAction(payload)
		if err != nil {
			return "", err
		}
		if err := tx.Verify(6423); err != nil {
			return "", err
		}
		return consensus.ApplicationActionHash(payload), nil
	case consensus.SignedTransactionType:
		tx, err := consensus.DecodeSignedTransaction(payload)
		if err != nil {
			return "", err
		}
		if err := tx.Verify(6423); err != nil {
			return "", err
		}
		return consensus.SignedTransactionHash(payload), nil
	default:
		return "", errors.New("unsupported committed transaction envelope")
	}
}

func (g *Gateway) transactionAtHeight(ctx context.Context, hash string, height uint64) (chain.Transaction, error) {
	block, err := g.block(ctx, height)
	if err != nil {
		return chain.Transaction{}, err
	}
	for _, tx := range block.Transactions {
		if tx.Hash == hash {
			return tx, nil
		}
	}
	return chain.Transaction{}, errors.New("CometBFT transaction is not present in its reported block")
}

type signedTransactionBroadcastError struct {
	Status  int
	Message string
}

func (e *signedTransactionBroadcastError) Error() string { return e.Message }

func broadcastTransactionIdentity(payload []byte) (string, int, error) {
	kind, err := consensus.TransactionEnvelopeType(payload)
	if err != nil {
		return "", http.StatusBadRequest, err
	}
	if kind == consensus.EthereumLegacyTransferType || kind == consensus.EthereumAccessListTransferType || kind == consensus.EthereumDynamicFeeTransferType {
		tx, err := consensus.DecodeEthereumValueTransfer(payload)
		if err != nil {
			return "", http.StatusBadRequest, err
		}
		if err := tx.Verify(6423); err != nil || tx.EnvelopeType != kind {
			return "", http.StatusUnprocessableEntity, errors.New("invalid bounded Ethereum value transfer")
		}
		return tx.Hash, http.StatusOK, nil
	}
	if kind != consensus.SignedTransactionType {
		return "", http.StatusBadRequest, errors.New("broadcast endpoint accepts native transfers or bounded Ethereum value transfers")
	}
	tx, err := consensus.DecodeSignedTransaction(payload)
	if err != nil {
		return "", http.StatusBadRequest, err
	}
	if err := tx.Verify(6423); err != nil {
		return "", http.StatusUnprocessableEntity, err
	}
	return consensus.SignedTransactionHash(payload), http.StatusOK, nil
}

func (g *Gateway) broadcastSignedTransaction(ctx context.Context, payload []byte) (BroadcastResponse, error) {
	if len(payload) == 0 {
		return BroadcastResponse{}, &signedTransactionBroadcastError{Status: http.StatusBadRequest, Message: "signed transaction payload is required"}
	}
	if len(payload) > consensus.MaxSignedTransactionSize {
		return BroadcastResponse{}, &signedTransactionBroadcastError{Status: http.StatusRequestEntityTooLarge, Message: "signed transaction exceeds maximum size"}
	}
	externalHash, validationStatus, err := broadcastTransactionIdentity(payload)
	if err != nil {
		return BroadcastResponse{}, &signedTransactionBroadcastError{Status: validationStatus, Message: err.Error()}
	}
	envelopeType, err := consensus.TransactionEnvelopeType(payload)
	if err != nil {
		return BroadcastResponse{}, &signedTransactionBroadcastError{Status: http.StatusBadRequest, Message: err.Error()}
	}
	cometHash := consensus.SignedTransactionHash(payload)
	var upstream cometBroadcast
	if err := g.client.get(ctx, "/broadcast_tx_commit", url.Values{"tx": {"0x" + fmt.Sprintf("%x", payload)}}, &upstream); err != nil {
		return BroadcastResponse{}, &signedTransactionBroadcastError{Status: http.StatusBadGateway, Message: err.Error()}
	}
	if upstream.Error != nil {
		message := cometError(upstream.Error)
		if strings.Contains(strings.ToLower(message), "tx already exists in cache") {
			return BroadcastResponse{}, &signedTransactionBroadcastError{Status: http.StatusUnprocessableEntity, Message: "CometBFT rejected duplicate signed transaction (" + envelopeType + "): " + message}
		}
		return BroadcastResponse{}, &signedTransactionBroadcastError{Status: http.StatusBadGateway, Message: message}
	}
	if upstream.Result.CheckTx.Code != 0 || upstream.Result.TxResult.Code != 0 {
		message := strings.TrimSpace(upstream.Result.CheckTx.Log + " " + upstream.Result.TxResult.Log)
		if message == "" {
			message = "unspecified transaction rejection"
		}
		return BroadcastResponse{}, &signedTransactionBroadcastError{Status: http.StatusUnprocessableEntity, Message: "CometBFT rejected signed transaction: " + message}
	}
	if !strings.EqualFold(strings.TrimPrefix(cometHash, "0x"), upstream.Result.Hash) {
		return BroadcastResponse{}, &signedTransactionBroadcastError{Status: http.StatusBadGateway, Message: "CometBFT transaction hash mismatch"}
	}
	height, err := strconv.ParseUint(upstream.Result.Height, 10, 64)
	if err != nil || height == 0 {
		return BroadcastResponse{}, &signedTransactionBroadcastError{Status: http.StatusBadGateway, Message: "CometBFT returned an invalid transaction height"}
	}
	mapped, err := g.transactionAtHeight(ctx, externalHash, height)
	if err != nil {
		return BroadcastResponse{}, &signedTransactionBroadcastError{Status: http.StatusBadGateway, Message: err.Error()}
	}
	if envelopeType == consensus.EthereumLegacyTransferType || envelopeType == consensus.EthereumAccessListTransferType || envelopeType == consensus.EthereumDynamicFeeTransferType {
		committed, receiptMapped, found, err := g.committedEthereumTransaction(ctx, externalHash)
		if err != nil {
			return BroadcastResponse{}, &signedTransactionBroadcastError{Status: http.StatusBadGateway, Message: "committed Ethereum evidence validation failed: " + err.Error()}
		}
		if !found {
			return BroadcastResponse{}, &signedTransactionBroadcastError{Status: http.StatusBadGateway, Message: "committed Ethereum receipt evidence is missing"}
		}
		committedHeight, parseErr := strconv.ParseUint(committed.Height, 10, 64)
		broadcastGas, broadcastGasErr := parseCometGas(upstream.Result.TxResult.GasUsed)
		committedGas, committedGasErr := parseCometGas(committed.TxResult.GasUsed)
		if parseErr != nil || committedHeight != height || broadcastGasErr != nil || committedGasErr != nil || broadcastGas != committedGas ||
			!strings.EqualFold(strings.TrimPrefix(cometHash, "0x"), committed.Hash) || !bytes.Equal(committed.Tx, payload) {
			return BroadcastResponse{}, &signedTransactionBroadcastError{Status: http.StatusBadGateway, Message: "committed Ethereum CometBFT evidence does not match broadcast result"}
		}
		if receiptMapped.Hash != mapped.Hash || receiptMapped.Type != mapped.Type || receiptMapped.From != mapped.From || receiptMapped.To != mapped.To ||
			receiptMapped.Amount != mapped.Amount || receiptMapped.Fee != mapped.Fee || receiptMapped.Nonce != mapped.Nonce ||
			receiptMapped.BlockHash != mapped.BlockHash || receiptMapped.BlockNum != mapped.BlockNum {
			return BroadcastResponse{}, &signedTransactionBroadcastError{Status: http.StatusBadGateway, Message: "committed Ethereum receipt evidence does not match broadcast transaction"}
		}
	}
	return BroadcastResponse{Transaction: mapped, Committed: true, Height: height, CometHash: strings.ToLower(upstream.Result.Hash), TruthfulStatus: "cometbft-broadcast-commit"}, nil
}

func (g *Gateway) handleBroadcastTransaction(w http.ResponseWriter, r *http.Request) {
	if mediaType := strings.ToLower(strings.TrimSpace(strings.Split(r.Header.Get("Content-Type"), ";")[0])); mediaType != "application/json" {
		writeJSON(w, http.StatusUnsupportedMediaType, map[string]string{"error": "Content-Type application/json is required"})
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, consensus.MaxSignedTransactionSize)
	payload, err := io.ReadAll(r.Body)
	if err != nil {
		writeJSON(w, http.StatusRequestEntityTooLarge, map[string]string{"error": "signed transaction exceeds maximum size"})
		return
	}
	if !json.Valid(payload) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "native transaction endpoint requires one canonical JSON envelope"})
		return
	}
	result, err := g.broadcastSignedTransaction(r.Context(), payload)
	if err != nil {
		failure, ok := err.(*signedTransactionBroadcastError)
		if !ok {
			writeJSON(w, http.StatusBadGateway, map[string]string{"error": err.Error()})
			return
		}
		writeJSON(w, failure.Status, map[string]string{"error": failure.Message})
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (g *Gateway) handleTransaction(w http.ResponseWriter, r *http.Request) {
	hash := strings.TrimSpace(r.PathValue("hash"))
	if !transactionHashPattern.MatchString(hash) && !(g.migrationHeight != 0 && sourceTransactionHash(hash)) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "canonical lowercase transaction hash is required"})
		return
	}
	if g.migrationHeight != 0 {
		original, found, err := g.importedTransaction(r.Context(), hash)
		if err != nil {
			writeJSON(w, http.StatusBadGateway, map[string]string{"error": err.Error()})
			return
		}
		if found {
			writeJSON(w, http.StatusOK, original)
			return
		}
		if !transactionHashPattern.MatchString(hash) {
			writeJSON(w, http.StatusNotFound, map[string]string{"error": "original source transaction not found"})
			return
		}
	}
	var upstream cometTxLookup
	if err := g.client.get(r.Context(), "/tx", url.Values{"hash": {hash}, "prove": {"true"}}, &upstream); err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": err.Error()})
		return
	}
	if upstream.Error != nil {
		message := cometError(upstream.Error)
		if !strings.Contains(strings.ToLower(message), "not found") {
			writeJSON(w, http.StatusBadGateway, map[string]string{"error": message})
			return
		}
		_, mapped, found, err := g.committedEthereumTransaction(r.Context(), hash)
		if err != nil {
			writeJSON(w, http.StatusBadGateway, map[string]string{"error": err.Error()})
			return
		}
		if !found {
			writeJSON(w, http.StatusNotFound, map[string]string{"error": "transaction not found"})
			return
		}
		writeJSON(w, http.StatusOK, mapped)
		return
	}
	if isWholeEnvelope(upstream.Result.Tx) {
		view, err := g.projectPQWhole(r.Context(), upstream.Result)
		if err != nil || view.ABCITransactionHash != hash {
			writeJSON(w, http.StatusBadGateway, map[string]string{"error": "Whole lookup evidence mismatch"})
			return
		}
		writeJSON(w, http.StatusOK, view)
		return
	}
	if isPQMemberTransaction(upstream.Result.Tx) {
		view, err := g.projectPQMember(r.Context(), upstream.Result)
		if view.ABCITransactionHash != hash {
			writeJSON(w, http.StatusAccepted, map[string]any{"status": "unknown", "committed": false, "source": "comet-rpc", "abciTransactionHash": hash, "error": "PQ original lookup hash mismatch"})
			return
		}
		if err != nil {
			view.Status, view.Committed, view.Transaction, view.Error = "unknown", false, nil, err.Error()
			writeJSON(w, http.StatusAccepted, view)
			return
		}
		writeJSON(w, http.StatusOK, view)
		return
	}
	if isPQEthereumEnvelope(upstream.Result.Tx) {
		view, err := g.lookupPQEthereumABCI(r.Context(), hash)
		if err != nil || view.ABCITransactionHash != hash {
			view.Status, view.Committed, view.Original = "unknown", false, nil
			view.Error = "PQ Ethereum lookup evidence mismatch"
			if err != nil {
				view.Error = err.Error()
			}
			writeJSON(w, http.StatusAccepted, view)
			return
		}
		writeJSON(w, http.StatusOK, view)
		return
	}
	ref, unsupported, err := unmappedPQTransaction(upstream.Result)
	if err != nil || unsupported && ref.Hash != hash {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": "PQ outer lookup mismatch"})
		return
	}
	if unsupported {
		writeJSON(w, http.StatusOK, ref)
		return
	}
	mapped, err := g.mapCometTransaction(r.Context(), upstream.Result)
	if err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": err.Error()})
		return
	}
	if mapped.Hash != hash {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": "CometBFT transaction lookup hash mismatch"})
		return
	}
	writeJSON(w, http.StatusOK, mapped)
}

func (g *Gateway) handleTransactions(w http.ResponseWriter, r *http.Request) {
	page, ok := boundedPositiveInt(r.URL.Query().Get("page"), 1, int(^uint(0)>>1))
	if !ok {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "page must be a positive integer within the platform range"})
		return
	}
	limit, ok := boundedPositiveInt(r.URL.Query().Get("limit"), 25, 100)
	if !ok {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "limit must be between 1 and 100"})
		return
	}
	if page > maxTransactionHistoryPage(limit) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "page and limit exceed the supported transaction offset"})
		return
	}
	var historyUpper int64
	if values, specified := r.URL.Query()["cometHistoryUpperHeight"]; specified {
		var err error
		if len(values) == 1 {
			historyUpper, err = strconv.ParseInt(values[0], 10, 64)
		}
		if len(values) != 1 || err != nil || historyUpper <= 0 || strconv.FormatInt(historyUpper, 10) != values[0] || g.migrationHeight == 0 || uint64(historyUpper) < g.migrationHeight {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "cometHistoryUpperHeight must be one canonical committed migration-history height"})
			return
		}
	}
	if g.migrationHeight > 0 {
		result, err := g.transactionHistoryPage(r.Context(), page, limit, historyUpper)
		if err != nil {
			status := http.StatusBadGateway
			if errors.Is(err, errTransactionHistoryHeight) {
				status = http.StatusBadRequest
			}
			writeJSON(w, status, map[string]string{"error": err.Error()})
			return
		}
		writeJSON(w, http.StatusOK, result)
		return
	}
	var upstream cometTxSearch
	query := url.Values{"query": {`"tx.height > 0"`}, "prove": {"true"}, "page": {strconv.Itoa(page)}, "per_page": {strconv.Itoa(limit)}, "order_by": {`"desc"`}}
	// Each requested row has at most a 1 MiB mempool envelope (base64 on RPC),
	// plus bounded Whole results. Budget this operation per row; keep ordinary
	// account/status/proof queries at 4 MiB and reject overflow explicitly.
	if err := g.client.getBounded(r.Context(), "/tx_search", query, &upstream, int64(limit)*(2<<20)+(64<<10)); err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": err.Error()})
		return
	}
	if upstream.Error != nil {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": cometError(upstream.Error)})
		return
	}
	total, err := strconv.ParseUint(upstream.Result.TotalCount, 10, 64)
	if err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": "CometBFT returned an invalid transaction total"})
		return
	}
	sort.SliceStable(upstream.Result.Txs, func(i, j int) bool {
		iHeight, _ := strconv.ParseUint(upstream.Result.Txs[i].Height, 10, 64)
		jHeight, _ := strconv.ParseUint(upstream.Result.Txs[j].Height, 10, 64)
		return iHeight > jHeight || (iHeight == jHeight && upstream.Result.Txs[i].Index > upstream.Result.Txs[j].Index)
	})
	if len(upstream.Result.Txs) > limit {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": "Comet search exceeded requested page size"})
		return
	}
	result, err := g.projectTransactionRows(r.Context(), upstream.Result.Txs)
	if err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": err.Error()})
		return
	}
	var nextPage *int
	if uint64(page)*uint64(limit) < total {
		if page >= maxTransactionHistoryPage(limit) {
			writeJSON(w, http.StatusBadGateway, map[string]string{"error": "transaction history continuation exceeds the supported offset"})
			return
		}
		next := page + 1
		nextPage = &next
	}
	result.Page, result.Limit, result.Total, result.NextPage, result.TruthfulStatus = page, limit, total, nextPage, "cometbft-tx-search-backed"
	writeJSON(w, http.StatusOK, result)
}

// Comet's page offset uses int arithmetic: (page - 1) * limit. The last
// partially filled page is valid when the offset itself fits. Limit one must
// not add one to MaxInt while computing the bound.
func maxTransactionHistoryPage(limit int) int {
	maxInt := int(^uint(0) >> 1)
	maxPage := maxInt / limit
	if limit > 1 {
		maxPage++
	}
	return maxPage
}

func (g *Gateway) mapCometTransaction(ctx context.Context, upstream cometTx) (chain.Transaction, error) {
	if isPQEthereumEnvelope(upstream.Tx) {
		view, err := g.projectPQEthereum(ctx, upstream, nil, 0)
		if err != nil {
			return chain.Transaction{}, err
		}
		if !view.Committed {
			return chain.Transaction{}, errors.New("PQ Ethereum transaction is not committed success")
		}
		return view.transaction, nil
	}
	if upstream.TxResult.Code != 0 {
		return chain.Transaction{}, fmt.Errorf("CometBFT transaction result code %d is not committed success", upstream.TxResult.Code)
	}
	height, err := strconv.ParseUint(upstream.Height, 10, 64)
	if err != nil || height == 0 {
		return chain.Transaction{}, errors.New("CometBFT transaction has an invalid height")
	}
	cometHash := consensus.SignedTransactionHash(upstream.Tx)
	if !strings.EqualFold(strings.TrimPrefix(cometHash, "0x"), upstream.Hash) {
		return chain.Transaction{}, errors.New("CometBFT transaction payload hash mismatch")
	}
	externalHash, err := mappedTransactionHash(upstream.Tx)
	if err != nil {
		return chain.Transaction{}, err
	}
	return g.transactionAtHeight(ctx, externalHash, height)
}

func boundedPositiveInt(raw string, fallback, maximum int) (int, bool) {
	if raw == "" {
		return fallback, true
	}
	value, err := strconv.Atoi(raw)
	return value, err == nil && value > 0 && value <= maximum
}

func cometError(upstream *cometRPCError) string {
	message := strings.TrimSpace(upstream.Message + " " + upstream.Data)
	if message == "" {
		message = "unspecified CometBFT RPC error"
	}
	return message
}

func (g *Gateway) handleAIMutation(w http.ResponseWriter, r *http.Request) {
	if mediaType := strings.ToLower(strings.TrimSpace(strings.Split(r.Header.Get("Content-Type"), ";")[0])); mediaType != "application/json" {
		writeJSON(w, http.StatusUnsupportedMediaType, map[string]string{"error": "Content-Type application/json is required"})
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, consensus.MaxSignedActionSize)
	payload, err := io.ReadAll(r.Body)
	if err != nil {
		writeJSON(w, http.StatusRequestEntityTooLarge, map[string]string{"error": "signed application action exceeds maximum size"})
		return
	}
	tx, err := consensus.DecodeSignedApplicationAction(payload)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}
	if err := tx.Verify(6423); err != nil {
		writeJSON(w, http.StatusUnprocessableEntity, map[string]string{"error": err.Error()})
		return
	}
	expectedAction := ""
	recordID := ""
	status := http.StatusOK
	switch {
	case r.URL.Path == "/ai/permissions":
		expectedAction, status = consensus.ActionAIPermissionCreate, http.StatusCreated
		recordID = consensus.ApplicationActionRecordID("ai-permission", consensus.ApplicationActionHash(payload))
	case r.URL.Path == "/ai/actions":
		expectedAction, status = consensus.ActionAIProposalCreate, http.StatusCreated
		recordID = consensus.ApplicationActionRecordID("ai-action", consensus.ApplicationActionHash(payload))
	case strings.HasSuffix(r.URL.Path, "/approve"):
		expectedAction = consensus.ActionAIProposalApprove
	case strings.HasSuffix(r.URL.Path, "/reject"):
		expectedAction = consensus.ActionAIProposalReject
	}
	if tx.Action != expectedAction {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "signed application action does not match the requested AI route"})
		return
	}
	if expectedAction == consensus.ActionAIProposalApprove || expectedAction == consensus.ActionAIProposalReject {
		var decision consensus.AIActionDecisionPayload
		if err := json.Unmarshal(tx.Payload, &decision); err != nil || decision.ActionID != r.PathValue("id") {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "signed AI decision actionId does not match its route"})
			return
		}
		recordID = decision.ActionID
	}
	if _, err := g.broadcastApplicationAction(r.Context(), payload, tx); err != nil {
		var txErr *gatewayTransactionError
		if errors.As(err, &txErr) {
			writeJSON(w, txErr.status, map[string]string{"error": txErr.Error()})
		} else {
			writeJSON(w, http.StatusBadGateway, map[string]string{"error": err.Error()})
		}
		return
	}
	if expectedAction == consensus.ActionAIPermissionCreate {
		var record consensus.BFTAIPermission
		if err := g.queryABCIJSON(r.Context(), "/ai/permissions/"+recordID, &record); err != nil || record.ID != recordID || record.Signer != tx.Signer || record.TxHash != consensus.ApplicationActionHash(payload) {
			writeJSON(w, http.StatusBadGateway, map[string]string{"error": "committed AI permission evidence mismatch"})
			return
		}
		writeJSON(w, status, record)
		return
	}
	var record consensus.BFTAIAction
	if err := g.queryABCIJSON(r.Context(), "/ai/actions/"+recordID, &record); err != nil || record.ID != recordID || record.Signer != tx.Signer || record.TxHash != consensus.ApplicationActionHash(payload) {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": "committed AI action evidence mismatch"})
		return
	}
	if (expectedAction == consensus.ActionAIProposalApprove && record.Status != "approved") || (expectedAction == consensus.ActionAIProposalReject && record.Status != "rejected") {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": "committed AI action state mismatch"})
		return
	}
	writeJSON(w, status, record)
}

type gatewayTransactionError struct {
	status  int
	message string
}

func (e *gatewayTransactionError) Error() string { return e.message }

func (g *Gateway) broadcastApplicationAction(ctx context.Context, payload []byte, tx consensus.SignedApplicationAction) (chain.Transaction, error) {
	hash := consensus.ApplicationActionHash(payload)
	var upstream cometBroadcast
	if err := g.client.get(ctx, "/broadcast_tx_commit", url.Values{"tx": {"0x" + fmt.Sprintf("%x", payload)}}, &upstream); err != nil {
		return chain.Transaction{}, err
	}
	if upstream.Error != nil {
		message := cometError(upstream.Error)
		if strings.Contains(strings.ToLower(message), "tx already exists in cache") {
			return chain.Transaction{}, &gatewayTransactionError{status: http.StatusUnprocessableEntity, message: "CometBFT rejected duplicate signed application action: " + message}
		}
		return chain.Transaction{}, errors.New(message)
	}
	if upstream.Result.CheckTx.Code != 0 || upstream.Result.TxResult.Code != 0 {
		message := strings.TrimSpace(upstream.Result.CheckTx.Log + " " + upstream.Result.TxResult.Log)
		return chain.Transaction{}, &gatewayTransactionError{status: http.StatusUnprocessableEntity, message: "CometBFT rejected signed application action: " + message}
	}
	if !strings.EqualFold(strings.TrimPrefix(hash, "0x"), upstream.Result.Hash) {
		return chain.Transaction{}, errors.New("CometBFT application action hash mismatch")
	}
	height, err := strconv.ParseUint(upstream.Result.Height, 10, 64)
	if err != nil || height == 0 {
		return chain.Transaction{}, errors.New("CometBFT returned an invalid application action height")
	}
	mapped, err := g.transactionAtHeight(ctx, hash, height)
	if err != nil {
		return chain.Transaction{}, err
	}
	if mapped.Type != tx.Action || mapped.From != tx.Signer || mapped.Fee != tx.Fee || mapped.Nonce != tx.Nonce {
		return chain.Transaction{}, errors.New("committed application action block evidence mismatch")
	}
	return mapped, nil
}

type abciQueryError struct {
	code uint32
	log  string
}

func (e *abciQueryError) Error() string { return e.log }

func (g *Gateway) queryABCIJSON(ctx context.Context, path string, out any) error {
	return g.queryABCIJSONWithData(ctx, path, nil, out)
}

func (g *Gateway) queryABCIJSONWithData(ctx context.Context, path string, data []byte, out any) error {
	payload, err := g.queryABCIValue(ctx, path, data)
	if err != nil {
		return err
	}
	decoder := json.NewDecoder(bytes.NewReader(payload))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(out); err != nil {
		return fmt.Errorf("decode ABCI %s response: %w", path, err)
	}
	if decoder.Decode(&struct{}{}) != io.EOF {
		return errors.New("ABCI query returned multiple JSON values")
	}
	return nil
}

func (g *Gateway) queryABCIValue(ctx context.Context, path string, data []byte) ([]byte, error) {
	var upstream cometABCIQuery
	params := url.Values{"path": {fmt.Sprintf("%q", path)}}
	if len(data) != 0 {
		params.Set("data", "0x"+hex.EncodeToString(data))
	}
	if err := g.client.get(ctx, "/abci_query", params, &upstream); err != nil {
		return nil, err
	}
	if upstream.Result.Response.Code != 0 {
		return nil, &abciQueryError{code: upstream.Result.Response.Code, log: strings.TrimSpace(upstream.Result.Response.Log)}
	}
	payload, err := base64.StdEncoding.DecodeString(upstream.Result.Response.Value)
	if err != nil {
		return nil, errors.New("invalid ABCI query value encoding")
	}
	return payload, nil
}

func (g *Gateway) handleAIPermissions(w http.ResponseWriter, r *http.Request) {
	var records []consensus.BFTAIPermission
	if err := g.queryABCIJSON(r.Context(), "/ai/permissions", &records); err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"permissions": records})
}

func (g *Gateway) handleAIPermission(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	if !aiRecordIDPattern.MatchString(id) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "canonical AI permission ID is required"})
		return
	}
	var record consensus.BFTAIPermission
	if err := g.queryABCIJSON(r.Context(), "/ai/permissions/"+id, &record); err != nil {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "AI permission not found"})
		return
	}
	if record.ID != id {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": "ABCI AI permission ID mismatch"})
		return
	}
	writeJSON(w, http.StatusOK, record)
}

func (g *Gateway) handleAIActions(w http.ResponseWriter, r *http.Request) {
	var records []consensus.BFTAIAction
	if err := g.queryABCIJSON(r.Context(), "/ai/actions", &records); err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": err.Error()})
		return
	}
	sessionID := strings.TrimSpace(r.URL.Query().Get("sessionId"))
	if len(sessionID) > 128 {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "sessionId exceeds limit"})
		return
	}
	filtered := make([]consensus.BFTAIAction, 0, len(records))
	for _, record := range records {
		if sessionID == "" || record.SessionID == sessionID {
			filtered = append(filtered, record)
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"actions": filtered})
}

func (g *Gateway) handleAIAction(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	if !aiRecordIDPattern.MatchString(id) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "canonical AI action ID is required"})
		return
	}
	var record consensus.BFTAIAction
	if err := g.queryABCIJSON(r.Context(), "/ai/actions/"+id, &record); err != nil {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "AI action not found"})
		return
	}
	if record.ID != id {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": "ABCI AI action ID mismatch"})
		return
	}
	writeJSON(w, http.StatusOK, record)
}

func (g *Gateway) handleAIAudit(w http.ResponseWriter, r *http.Request) {
	var records []consensus.BFTAIAuditEvent
	if err := g.queryABCIJSON(r.Context(), "/ai/audit", &records); err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"events": records, "truthfulStatus": "cometbft-abci-backed-append-only-audit"})
}

// walletAccountJSON checks the original numeric fields before Go's decoder can
// silently substitute zero for missing fields or accept case-folded aliases.
// A successful result is an RPC observation, not a trusted account proof.
func walletAccountJSON(payload []byte) bool {
	d := json.NewDecoder(bytes.NewReader(payload))
	token, err := d.Token()
	if err != nil || token != json.Delim('{') {
		return false
	}
	seen := make(map[string]bool)
	for d.More() {
		token, err = d.Token()
		name, ok := token.(string)
		if err != nil || !ok || seen[name] {
			return false
		}
		seen[name] = true
		var raw json.RawMessage
		if d.Decode(&raw) != nil {
			return false
		}
		for _, required := range []string{"address", "balance", "nonce"} {
			if strings.EqualFold(name, required) && name != required {
				return false
			}
		}
		switch name {
		case "address":
			var address string
			if json.Unmarshal(raw, &address) != nil || !consensus.IsNativeAddress(address) {
				return false
			}
		case "balance", "nonce":
			value, err := strconv.ParseUint(string(raw), 10, 64)
			if err != nil || value > (1<<53)-1 || strconv.FormatUint(value, 10) != string(raw) {
				return false
			}
		}
	}
	if token, err = d.Token(); err != nil || token != json.Delim('}') {
		return false
	}
	var trailing any
	return d.Decode(&trailing) == io.EOF && seen["address"] && seen["balance"] && seen["nonce"]
}

func (g *Gateway) handleAccount(w http.ResponseWriter, r *http.Request) {
	requested := r.PathValue("address")
	address := strings.ToLower(strings.TrimSpace(requested))
	bech32 := strings.HasPrefix(requested, "ynx1")
	if bech32 {
		decoded, err := accountaddress.Decode(requested)
		if err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "canonical lowercase account address is required"})
			return
		}
		canonical, err := accountaddress.Encode(decoded)
		if err != nil || canonical != requested {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "canonical lowercase account address is required"})
			return
		}
		address = decoded
	}
	if !consensus.IsNativeAddress(address) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "canonical lowercase account address is required"})
		return
	}
	var upstream cometABCIQuery
	query := url.Values{"path": {fmt.Sprintf("\"/accounts/%s\"", address)}}
	if err := g.client.get(r.Context(), "/abci_query", query, &upstream); err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": err.Error()})
		return
	}
	if upstream.Result.Response.Code != 0 {
		if bech32 {
			if upstream.Result.Response.Code == 1 && upstream.Result.Response.Log == "YNX account not found" {
				writeJSON(w, http.StatusNotFound, map[string]string{"error": "account not found"})
			} else {
				writeJSON(w, http.StatusBadGateway, map[string]string{"error": "ABCI account query rejected"})
			}
			return
		}
		writeJSON(w, http.StatusNotFound, map[string]string{"error": upstream.Result.Response.Log})
		return
	}
	payload, err := base64.StdEncoding.DecodeString(upstream.Result.Response.Value)
	if err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": "invalid ABCI account encoding"})
		return
	}
	if bech32 && !walletAccountJSON(payload) {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": "invalid ABCI account response"})
		return
	}
	var account chain.ConsensusAccount
	if err := json.Unmarshal(payload, &account); err != nil || account.Address != address {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": "invalid ABCI account response"})
		return
	}
	if bech32 {
		writeJSON(w, http.StatusOK, map[string]any{"account": account})
		return
	}
	writeJSON(w, http.StatusOK, account)
}

func (g *Gateway) handleValidators(w http.ResponseWriter, r *http.Request) {
	upstream, err := g.validators(r.Context())
	if err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": err.Error()})
		return
	}
	validators := make([]map[string]any, 0, len(upstream.Result.Validators))
	for _, validator := range upstream.Result.Validators {
		power, err := strconv.ParseInt(validator.VotingPower, 10, 64)
		if err != nil || power <= 0 {
			writeJSON(w, http.StatusBadGateway, map[string]string{"error": "invalid CometBFT validator voting power"})
			return
		}
		validators = append(validators, map[string]any{
			"address":       strings.ToLower(validator.Address),
			"votingPower":   power,
			"active":        true,
			"peerReady":     true,
			"peerStatus":    "cometbft-validator",
			"latestHeight":  upstream.Result.BlockHeight,
			"publicKeyType": validator.PubKey.Type,
			"publicKey":     validator.PubKey.Value,
		})
	}
	writeJSON(w, http.StatusOK, map[string]any{"expectedValidatorCount": 4, "validators": validators, "truthfulStatus": "cometbft-rpc-backed"})
}

func (g *Gateway) handleNodeIdentity(w http.ResponseWriter, r *http.Request) {
	status, err := g.status(r.Context())
	if err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"service":            "ynx-bft-gatewayd",
		"chainId":            status.ChainID,
		"cometChainId":       status.CometChainID,
		"consensusEngine":    status.ConsensusEngine,
		"validatorCount":     status.ValidatorCount,
		"publicCutoverReady": false,
		"build":              g.build,
		"truthfulStatus":     status.TruthfulStatus,
	})
}

type jsonRPCRequest struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id"`
	Method  string          `json:"method"`
	Params  json.RawMessage `json:"params,omitempty"`
}

func (g *Gateway) handleEVM(w http.ResponseWriter, r *http.Request) {
	var request jsonRPCRequest
	decoder := json.NewDecoder(io.LimitReader(r.Body, 1<<20))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&request); err != nil || request.JSONRPC != "2.0" || len(bytes.TrimSpace(request.ID)) == 0 {
		writeJSON(w, http.StatusBadRequest, map[string]any{"jsonrpc": "2.0", "id": nil, "error": map[string]any{"code": -32600, "message": "invalid JSON-RPC request"}})
		return
	}
	var result any
	switch request.Method {
	case "eth_chainId":
		result = "0x1917"
	case "ynx_getFeeModel":
		var code int
		var err error
		result, code, err = g.evmOriginalFeeModel(r.Context(), request.Params)
		if err != nil {
			writeJSON(w, http.StatusOK, map[string]any{"jsonrpc": "2.0", "id": request.ID, "error": map[string]any{"code": code, "message": err.Error()}})
			return
		}
	case "net_version":
		result = "6423"
	case "eth_blockNumber":
		status, err := g.status(r.Context())
		if err != nil {
			writeJSON(w, http.StatusBadGateway, map[string]any{"jsonrpc": "2.0", "id": request.ID, "error": map[string]any{"code": -32000, "message": err.Error()}})
			return
		}
		result = fmt.Sprintf("0x%x", status.Height)
	case "eth_maxPriorityFeePerGas", "eth_feeHistory":
		writeJSON(w, http.StatusOK, map[string]any{"jsonrpc": "2.0", "id": request.ID, "error": map[string]any{"code": -32004, "message": "standard EIP-1559 submission is unavailable; original native adapter uses fixed legacy fees"}})
		return
	case "eth_gasPrice":
		var err error
		result, err = evmFeeSuggestionResult(request.Method, request.Params)
		if err != nil {
			writeJSON(w, http.StatusOK, map[string]any{"jsonrpc": "2.0", "id": request.ID, "error": map[string]any{"code": -32602, "message": err.Error()}})
			return
		}
	case "eth_sendRawTransaction":
		var code int
		var err error
		result, code, err = g.evmSendRawTransaction(r.Context(), request.Params)
		if err != nil {
			writeJSON(w, http.StatusOK, map[string]any{"jsonrpc": "2.0", "id": request.ID, "error": map[string]any{"code": code, "message": err.Error()}})
			return
		}
	case "eth_getCode":
		var code int
		var err error
		result, code, err = g.evmCommittedContractCode(r.Context(), request.Params)
		if err != nil {
			writeJSON(w, http.StatusOK, map[string]any{"jsonrpc": "2.0", "id": request.ID, "error": map[string]any{"code": code, "message": err.Error()}})
			return
		}
	case "eth_getStorageAt":
		var code int
		var err error
		result, code, err = g.evmCommittedContractStorage(r.Context(), request.Params)
		if err != nil {
			writeJSON(w, http.StatusOK, map[string]any{"jsonrpc": "2.0", "id": request.ID, "error": map[string]any{"code": code, "message": err.Error()}})
			return
		}
	case "eth_call", "eth_estimateGas":
		var code int
		var err error
		result, code, err = g.evmCommittedContractCall(r.Context(), request.Method, request.Params)
		if err != nil {
			writeJSON(w, http.StatusOK, map[string]any{"jsonrpc": "2.0", "id": request.ID, "error": map[string]any{"code": code, "message": err.Error()}})
			return
		}
	case "eth_getBlockByNumber", "eth_getBlockByHash":
		var err error
		result, err = g.evmCommittedBlockResult(r.Context(), request.Method, request.Params)
		if err != nil {
			writeJSON(w, http.StatusOK, map[string]any{"jsonrpc": "2.0", "id": request.ID, "error": map[string]any{"code": -32602, "message": err.Error()}})
			return
		}
	case "eth_getBlockTransactionCountByNumber", "eth_getBlockTransactionCountByHash", "eth_getTransactionByBlockNumberAndIndex", "eth_getTransactionByBlockHashAndIndex":
		var code int
		var err error
		result, code, err = g.evmCommittedBlockTransactionResult(r.Context(), request.Method, request.Params)
		if err != nil {
			writeJSON(w, http.StatusOK, map[string]any{"jsonrpc": "2.0", "id": request.ID, "error": map[string]any{"code": code, "message": err.Error()}})
			return
		}
	case "eth_getBalance", "eth_getTransactionCount":
		var err error
		result, err = g.evmCommittedAccountResult(r.Context(), request.Method, request.Params)
		if err != nil {
			writeJSON(w, http.StatusOK, map[string]any{"jsonrpc": "2.0", "id": request.ID, "error": map[string]any{"code": -32602, "message": err.Error()}})
			return
		}
	case "eth_getTransactionByHash", "eth_getTransactionReceipt", "eth_getLogs":
		var err error
		result, err = g.evmCommittedResult(r.Context(), request.Method, request.Params)
		if err != nil {
			writeJSON(w, http.StatusOK, map[string]any{"jsonrpc": "2.0", "id": request.ID, "error": map[string]any{"code": -32602, "message": err.Error()}})
			return
		}
	default:
		writeJSON(w, http.StatusOK, map[string]any{"jsonrpc": "2.0", "id": request.ID, "error": map[string]any{"code": -32601, "message": "method not yet backed by CometBFT application state"}})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"jsonrpc": "2.0", "id": request.ID, "result": result})
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}
