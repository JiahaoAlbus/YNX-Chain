package api

import (
	"bytes"
	"compress/gzip"
	"crypto/hmac"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/internal/accountaddress"
	"github.com/JiahaoAlbus/YNX-Chain/internal/chain"
	"github.com/JiahaoAlbus/YNX-Chain/internal/consensus"
	"github.com/JiahaoAlbus/YNX-Chain/internal/mutationfreeze"
)

type Server struct {
	devnet                     *chain.Devnet
	mux                        *http.ServeMux
	networkConfig              chain.NetworkConfig
	truthfulStatus             string
	aiGatewayUpstreamKey       string
	payGatewayUpstreamKey      string
	trustGatewayUpstreamKey    string
	resourceGatewayUpstreamKey string
	replicationKey             string
	faucetBatchMu              sync.Mutex
	faucetBatchQueue           []*faucetBatchJob
	faucetBatchRunning         bool
	faucetCoreAuthToken        string
	readOnlyReplica            bool
	replicationCacheMu         sync.Mutex
	replicationCache           replicationResponseCache
	statusCacheMu              sync.RWMutex
	statusCache                []byte
	statusCacheObservedAt      time.Time
	statusRefreshInFlight      atomic.Bool
}

const (
	replicationResponseCacheTTL = 5 * time.Second
	// A status read gets a short chance to refresh while the node is idle. If a
	// complete replicated state currently owns the Devnet write lock, callers
	// get the last complete observation instead of joining that long critical
	// section.
	statusRefreshMaxWait = 25 * time.Millisecond
)

type replicationResponseCache struct {
	createdAt time.Time
	payload   []byte
	gzip      []byte
	digest    string
}

func NewServer(devnet *chain.Devnet) http.Handler {
	return NewServerWithConfig(devnet, ServerConfig{})
}

type ServerConfig struct {
	AIGatewayUpstreamKey       string
	PayGatewayUpstreamKey      string
	TrustGatewayUpstreamKey    string
	ResourceGatewayUpstreamKey string
	ReplicationKey             string
	FaucetCoreAuthToken        string
	ReadOnlyReplica            bool
}

func NewServerWithConfig(devnet *chain.Devnet, cfg ServerConfig) http.Handler {
	s := newServerWithConfig(devnet, cfg)
	return s.withHeaders(s.mux)
}

func newServerWithConfig(devnet *chain.Devnet, cfg ServerConfig) *Server {
	networkConfig := devnet.Config()
	s := &Server{
		devnet:                     devnet,
		mux:                        http.NewServeMux(),
		networkConfig:              networkConfig,
		truthfulStatus:             chain.TruthfulStatus(networkConfig),
		aiGatewayUpstreamKey:       strings.TrimSpace(cfg.AIGatewayUpstreamKey),
		payGatewayUpstreamKey:      strings.TrimSpace(cfg.PayGatewayUpstreamKey),
		trustGatewayUpstreamKey:    strings.TrimSpace(cfg.TrustGatewayUpstreamKey),
		resourceGatewayUpstreamKey: strings.TrimSpace(cfg.ResourceGatewayUpstreamKey),
		replicationKey:             strings.TrimSpace(cfg.ReplicationKey),
		faucetCoreAuthToken:        cfg.FaucetCoreAuthToken,
		readOnlyReplica:            cfg.ReadOnlyReplica,
	}
	// Seed the cache before the server accepts requests. Subsequent refreshes are
	// intentionally asynchronous: applying a complete bounded replication state
	// holds the Devnet write lock while it validates and persists, but a public
	// status read must remain available and clearly identify its observation time.
	s.refreshStatusCache()
	s.routes()
	return s
}

func (s *Server) routes() {
	s.mux.HandleFunc("GET /health", s.handleHealth)
	s.mux.HandleFunc("GET /status", s.handleStatus)
	s.mux.HandleFunc("GET /node/identity", s.handleNodeIdentity)
	s.mux.HandleFunc("GET /node/native-transfer-metadata", s.handleNativeTransferMetadata)
	s.mux.HandleFunc("GET /internal/replication/snapshot", s.handleReplicationSnapshot)
	s.mux.HandleFunc("POST /evm", s.handleEVM)
	s.mux.HandleFunc("POST /", s.handleEVM)
	s.mux.HandleFunc("GET /blocks/latest", s.handleLatestBlock)
	s.mux.HandleFunc("GET /blocks/{height}", s.handleBlockByHeight)
	s.mux.HandleFunc("GET /accounts", s.handleAccounts)
	s.mux.HandleFunc("GET /accounts/{address}", s.handleAccount)
	s.mux.HandleFunc("GET /validators", s.handleValidators)
	s.mux.HandleFunc("GET /validators/peers", s.handleValidatorPeers)
	s.mux.HandleFunc("GET /validators/peer-sync", s.handleValidatorPeerSyncs)
	s.mux.HandleFunc("POST /validators/{address}/heartbeat", s.handleValidatorHeartbeat)
	s.mux.HandleFunc("POST /validators/{address}/peers/observe", s.handleValidatorPeerObserve)
	s.mux.HandleFunc("POST /validators/{address}/peer-sync", s.handleValidatorPeerSync)
	s.mux.HandleFunc("GET /txs", s.handleRecentTransactions)
	s.mux.HandleFunc("GET /txs/{hash}", s.handleTransaction)
	s.mux.HandleFunc("POST /transactions/broadcast", s.handleSignedTransactionBroadcast)
	s.mux.HandleFunc("POST /transactions/pq/broadcast", s.handlePQTransfer)
	s.mux.HandleFunc("POST /transactions/pq/batches/broadcast", s.handlePQBatch)
	s.mux.HandleFunc("POST /transactions/pq/actions/broadcast", s.handlePQAction)
	s.mux.HandleFunc("GET /accounts/{address}/authorization", s.handleAccountAuthorization)
	s.mux.HandleFunc("POST /accounts/{address}/authorization/migrate", s.handleAccountMigration)
	s.mux.HandleFunc("POST /accounts/{address}/authorization/revoke", s.handleAccountRevocation)
	s.mux.HandleFunc("GET /explorer/summary", s.handleExplorerSummary)
	s.mux.HandleFunc("POST /faucet", s.handleFaucet)
	s.mux.HandleFunc("POST /faucet/requests", s.handleFaucet)
	s.unsignedDevnetRoute("POST /transfer", s.handleTransfer)
	s.unsignedDevnetRoute("POST /staking/stake", s.handleStake)
	s.mux.HandleFunc("GET /resources/{address}", s.handleResources)
	s.trustRoute("GET /trust/trace/{address}", s.handleTrustTrace)
	s.trustRoute("POST /trust/labels", s.handleTrustLabel)
	s.trustRoute("POST /trust/evidence", s.handleEvidencePacket)
	s.trustRoute("GET /trust/evidence/{id}", s.handleEvidenceLookup)
	s.trustRoute("POST /governance/requests", s.handleGovernanceRequest)
	s.trustRoute("GET /governance/requests/{id}", s.handleGovernanceRequestLookup)
	s.trustRoute("POST /governance/requests/{id}/review", s.handleGovernanceRequestReview)
	s.trustRoute("POST /governance/requests/{id}/reject", s.handleGovernanceRequestReject)
	s.trustRoute("GET /governance/request-validity-rules", s.handleRequestValidityRules)
	s.trustRoute("GET /governance/transparency", s.handleTransparencyReport)
	s.trustRoute("POST /trust/appeals", s.handleTrustAppeal)
	s.trustRoute("GET /trust/appeals/{id}", s.handleTrustAppealLookup)
	s.trustRoute("POST /trust/appeals/{id}/resolve", s.handleTrustAppealResolve)
	s.trustRoute("POST /trust/tracking-reviews", s.handleTrackingPolicyReview)
	s.trustRoute("GET /trust/tracking-reviews/{id}", s.handleTrackingPolicyReviewLookup)
	s.payRoute("POST /pay/intents", s.handlePayIntent)
	s.payRoute("GET /pay/intents/{id}", s.handlePayIntentLookup)
	s.payRoute("POST /pay/invoices", s.handleInvoice)
	s.payRoute("GET /pay/invoices/{id}", s.handleInvoiceLookup)
	s.payRoute("POST /pay/invoices/{id}/settle", s.handleInvoiceSettlement)
	s.payRoute("GET /pay/invoices/{id}/settlement", s.handleInvoiceSettlementLookup)
	s.payRoute("POST /pay/refunds", s.handleRefund)
	s.payRoute("GET /pay/refunds/{id}", s.handleRefundLookup)
	s.payRoute("POST /pay/refunds/{id}/complete", s.handleRefundCompletion)
	s.payRoute("POST /pay/webhook-signatures", s.handleWebhookSignature)
	s.payRoute("GET /pay/webhook-signatures/{eventId}", s.handleWebhookSignatureLookup)
	s.payRoute("GET /pay/events", s.handlePayEvents)
	s.payRoute("GET /pay/events/{id}", s.handlePayEventLookup)
	s.resourceRoute("GET /resource-market/policy", s.handleResourcePolicy)
	s.resourceRoute("GET /resource-market/quote", s.handleResourceQuote)
	s.resourceRoute("GET /resource-market/analytics", s.handleResourceAnalytics)
	s.resourceRoute("POST /resource-market/delegations", s.handleResourceDelegation)
	s.resourceRoute("GET /resource-market/delegations/{address}", s.handleResourceDelegations)
	s.resourceRoute("POST /resource-market/rent", s.handleResourceRent)
	s.resourceRoute("GET /resource-market/income/{address}", s.handleResourceIncome)
	s.resourceRoute("POST /resource-market/pools", s.handleResourcePoolCreate)
	s.resourceRoute("GET /resource-market/pools", s.handleResourcePools)
	s.resourceRoute("GET /resource-market/pools/{id}", s.handleResourcePoolLookup)
	s.resourceRoute("POST /resource-market/pools/{id}/fund", s.handleResourcePoolFund)
	s.resourceRoute("POST /resource-market/pools/{id}/policy", s.handleResourcePoolPolicy)
	s.resourceRoute("POST /resource-market/pools/{id}/status", s.handleResourcePoolStatus)
	s.resourceRoute("POST /resource-market/sponsorships", s.handleResourceSponsorshipCreate)
	s.resourceRoute("GET /resource-market/sponsorships", s.handleResourceSponsorships)
	s.resourceRoute("GET /resource-market/sponsorships/{id}", s.handleResourceSponsorshipLookup)
	s.resourceRoute("GET /resource-market/sponsor-audit", s.handleResourceSponsorAudit)
	s.mux.HandleFunc("POST /dex/assets", s.handleNativeDexMutation)
	s.mux.HandleFunc("GET /dex/assets", s.handleNativeDexAssets)
	s.mux.HandleFunc("GET /dex/assets/{id}", s.handleNativeDexAsset)
	s.mux.HandleFunc("POST /dex/assets/{id}/mint", s.handleNativeDexMutation)
	s.mux.HandleFunc("POST /dex/assets/{id}/transfer", s.handleNativeDexMutation)
	s.mux.HandleFunc("GET /dex/balances/{address}", s.handleNativeDexBalances)
	s.mux.HandleFunc("POST /dex/pools", s.handleNativeDexMutation)
	s.mux.HandleFunc("GET /dex/pools", s.handleNativeDexPools)
	s.mux.HandleFunc("GET /dex/pools/{id}", s.handleNativeDexPool)
	s.mux.HandleFunc("POST /dex/pools/{id}/liquidity/add", s.handleNativeDexMutation)
	s.mux.HandleFunc("POST /dex/pools/{id}/liquidity/remove", s.handleNativeDexMutation)
	s.mux.HandleFunc("POST /dex/pools/{id}/swaps/exact-input", s.handleNativeDexMutation)
	s.mux.HandleFunc("POST /dex/pools/{id}/swaps/exact-output", s.handleNativeDexMutation)
	s.mux.HandleFunc("GET /dex/events", s.handleNativeDexEvents)
	s.mux.HandleFunc("GET /v1/native-snapshot", s.handleNativeFinanceSnapshot)
	s.mux.HandleFunc("GET /v1/native-transactions/{hash}", s.handleNativeFinanceTransaction)
	s.aiRoute("GET /ai/stream", s.handleAIStream)
	s.aiRoute("POST /ai/permissions", s.handleAIPermission)
	s.aiRoute("GET /ai/permissions", s.handleAIPermissions)
	s.aiRoute("GET /ai/permissions/{id}", s.handleAIPermissionLookup)
	s.aiRoute("POST /ai/actions", s.handleAIActionProposal)
	s.aiRoute("GET /ai/actions", s.handleAIActions)
	s.aiRoute("GET /ai/actions/{id}", s.handleAIActionLookup)
	s.aiRoute("POST /ai/actions/{id}/approve", s.handleAIActionApprove)
	s.aiRoute("POST /ai/actions/{id}/reject", s.handleAIActionReject)
	s.mux.HandleFunc("GET /ide/compiler", s.handleIDECompiler)
	s.mux.HandleFunc("POST /ide/compile", s.handleIDECompile)
	s.unsignedDevnetRoute("POST /ide/deploy", s.handleIDEDeploy)
	s.mux.HandleFunc("POST /ide/call", s.handleIDECall)
	s.unsignedDevnetRoute("POST /ide/execute", s.handleIDEExecute)
	s.mux.HandleFunc("POST /ide/verify", s.handleIDEVerify)
	s.mux.HandleFunc("GET /ide/verifier/{address}", s.handleIDEVerifier)
	s.mux.HandleFunc("GET /contracts/{address}", s.handleContractLookup)
	s.mux.HandleFunc("GET /monitoring/health", s.handleMonitoring)
	s.mux.HandleFunc("GET /metrics", s.handleMetrics)
}

// Local devnet helpers have no account-ownership proof. A public node must not
// treat an address supplied in JSON as authorization to change its state.
func (s *Server) unsignedDevnetRoute(pattern string, handler http.HandlerFunc) {
	s.mux.HandleFunc(pattern, func(w http.ResponseWriter, r *http.Request) {
		if s.networkConfig.IsPublicNet {
			writeError(w, http.StatusForbidden, "unsigned account mutations are disabled on public networks; native transfers require /transactions/broadcast or eth_sendRawTransaction")
			return
		}
		handler(w, r)
	})
}

func (s *Server) handleAccounts(w http.ResponseWriter, r *http.Request) {
	limit := 25
	if raw := r.URL.Query().Get("limit"); raw != "" {
		parsed, err := strconv.Atoi(raw)
		if err != nil {
			writeError(w, http.StatusBadRequest, "invalid limit")
			return
		}
		limit = parsed
	}
	accounts, total := s.devnet.AccountsByBalance(limit)
	writeJSON(w, http.StatusOK, map[string]any{
		"accounts":       accounts,
		"total":          total,
		"ranking":        "liquid-ynxt-balance-descending",
		"truthfulStatus": "authoritative-public-ledger-account-ranking",
	})
}

func (s *Server) aiRoute(pattern string, handler http.HandlerFunc) {
	s.mux.HandleFunc(pattern, func(w http.ResponseWriter, r *http.Request) {
		if s.aiGatewayUpstreamKey != "" && !constantTimeEqual(r.Header.Get("X-YNX-AI-Gateway-Upstream-Key"), s.aiGatewayUpstreamKey) {
			writeError(w, http.StatusUnauthorized, "AI routes require the authenticated YNX AI Gateway")
			return
		}
		handler(w, r)
	})
}

func (s *Server) payRoute(pattern string, handler http.HandlerFunc) {
	s.mux.HandleFunc(pattern, func(w http.ResponseWriter, r *http.Request) {
		if s.payGatewayUpstreamKey != "" && !constantTimeEqual(r.Header.Get("X-YNX-Pay-Gateway-Upstream-Key"), s.payGatewayUpstreamKey) {
			writeError(w, http.StatusUnauthorized, "Pay routes require the authenticated YNX Pay Gateway")
			return
		}
		handler(w, r)
	})
}

func (s *Server) trustRoute(pattern string, handler http.HandlerFunc) {
	s.mux.HandleFunc(pattern, func(w http.ResponseWriter, r *http.Request) {
		if s.trustGatewayUpstreamKey != "" && !constantTimeEqual(r.Header.Get("X-YNX-Trust-Gateway-Upstream-Key"), s.trustGatewayUpstreamKey) {
			writeError(w, http.StatusUnauthorized, "Trust and governance routes require the authenticated YNX Trust Gateway")
			return
		}
		handler(w, r)
	})
}

func (s *Server) resourceRoute(pattern string, handler http.HandlerFunc) {
	s.mux.HandleFunc(pattern, func(w http.ResponseWriter, r *http.Request) {
		if s.resourceGatewayUpstreamKey != "" && !constantTimeEqual(r.Header.Get("X-YNX-Resource-Gateway-Upstream-Key"), s.resourceGatewayUpstreamKey) {
			writeError(w, http.StatusUnauthorized, "Resource Market routes require the authenticated YNX Resource Gateway")
			return
		}
		handler(w, r)
	})
}

func constantTimeEqual(a, b string) bool {
	aHash := sha256.Sum256([]byte(a))
	bHash := sha256.Sum256([]byte(b))
	return subtle.ConstantTimeCompare(aHash[:], bHash[:]) == 1
}

func normalizeAccountInput(value string) (string, error) {
	value = strings.TrimSpace(value)
	lower := strings.ToLower(value)
	if strings.HasPrefix(lower, accountaddress.HRP+"1") || strings.HasPrefix(lower, "0x") {
		return accountaddress.Normalize(value)
	}
	return value, nil
}

func (s *Server) withHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-YNX-Network", s.networkConfig.Slug)
		w.Header().Set("X-YNX-Truthful-Status", s.truthfulStatus)
		// JSON-RPC is a public, credential-free transport. Browser wallets and
		// extensions must be able to reach it from arbitrary dApp origins, while
		// every state mutation remains protected by signed transaction validation.
		// Keep this wildcard scoped to the two EVM RPC paths so authenticated REST
		// products do not accidentally inherit a broad cross-origin policy.
		if r.URL.Path == "/" || r.URL.Path == "/evm" {
			w.Header().Set("Access-Control-Allow-Origin", "*")
			w.Header().Set("Access-Control-Allow-Methods", "POST, OPTIONS")
			w.Header().Set("Access-Control-Allow-Headers", "Content-Type")
			w.Header().Set("Access-Control-Max-Age", "600")
			if r.Method == http.MethodOptions {
				w.WriteHeader(http.StatusNoContent)
				return
			}
		}
		if s.readOnlyReplica && !mutationfreeze.IsReadOnlyRequest(r) {
			writeError(w, http.StatusConflict, "replicated follower is read-only; submit mutations to the authoritative producer")
			return
		}
		next.ServeHTTP(w, r)
	})
}

func (s *Server) handleHealth(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "service": "ynx-chaind", "network": s.networkConfig, "timestamp": time.Now().UTC()})
}
func (s *Server) handleStatus(w http.ResponseWriter, r *http.Request) {
	s.refreshStatusCacheBounded(statusRefreshMaxWait)
	s.statusCacheMu.RLock()
	payload := append([]byte(nil), s.statusCache...)
	observedAt := s.statusCacheObservedAt
	s.statusCacheMu.RUnlock()
	if len(payload) == 0 {
		writeError(w, http.StatusServiceUnavailable, "status cache is not initialized")
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-YNX-Status-Observed-At", observedAt.Format(time.RFC3339Nano))
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(payload)
}

func (s *Server) refreshStatusCacheBounded(wait time.Duration) {
	if !s.statusRefreshInFlight.CompareAndSwap(false, true) {
		return
	}
	done := make(chan struct{})
	go func() {
		defer s.statusRefreshInFlight.Store(false)
		defer close(done)
		s.refreshStatusCache()
	}()
	timer := time.NewTimer(wait)
	defer timer.Stop()
	select {
	case <-done:
	case <-timer.C:
	}
}

func (s *Server) refreshStatusCache() {
	payload, err := json.Marshal(s.devnet.Status())
	if err != nil {
		return
	}
	payload = append(payload, '\n')
	now := time.Now().UTC()
	s.statusCacheMu.Lock()
	s.statusCache = payload
	s.statusCacheObservedAt = now
	s.statusCacheMu.Unlock()
}
func (s *Server) handleNodeIdentity(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, s.devnet.NodeIdentity())
}
func (s *Server) handleReplicationSnapshot(w http.ResponseWriter, r *http.Request) {
	if s.replicationKey == "" || !constantTimeEqual(r.Header.Get("X-YNX-Replication-Key"), s.replicationKey) {
		writeError(w, http.StatusUnauthorized, "replication snapshot requires node authentication")
		return
	}
	afterValue := strings.TrimSpace(r.URL.Query().Get("afterHeight"))
	if afterValue == "" {
		cached, err := s.replicationResponse()
		if err != nil {
			writeError(w, http.StatusConflict, "replication snapshot unavailable: "+err.Error())
			return
		}
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("X-YNX-Replication-SHA256", cached.digest)
		if strings.Contains(r.Header.Get("Accept-Encoding"), "gzip") {
			w.Header().Set("Content-Encoding", "gzip")
			w.Header().Set("Vary", "Accept-Encoding")
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write(cached.gzip)
			return
		}
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(cached.payload)
		return
	}

	afterHeight, parseErr := strconv.ParseUint(afterValue, 10, 64)
	afterHash := strings.TrimSpace(r.URL.Query().Get("afterHash"))
	afterHashBytes, hashErr := hex.DecodeString(afterHash)
	if parseErr != nil || hashErr != nil || len(afterHashBytes) != sha256.Size {
		writeError(w, http.StatusBadRequest, "replication batch requires valid afterHeight and afterHash")
		return
	}
	payload, err := s.devnet.ReplicationBatchJSON(afterHeight, afterHash)
	if err != nil {
		writeError(w, http.StatusConflict, "replication batch unavailable: "+err.Error())
		return
	}
	mac := hmac.New(sha256.New, []byte(s.replicationKey))
	_, _ = mac.Write(payload)
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("X-YNX-Replication-SHA256", hex.EncodeToString(mac.Sum(nil)))
	if strings.Contains(r.Header.Get("Accept-Encoding"), "gzip") {
		var compressed bytes.Buffer
		gzipWriter := gzip.NewWriter(&compressed)
		if _, err := gzipWriter.Write(payload); err != nil || gzipWriter.Close() != nil {
			writeError(w, http.StatusInternalServerError, "replication batch compression failed")
			return
		}
		w.Header().Set("Content-Encoding", "gzip")
		w.Header().Set("Vary", "Accept-Encoding")
		_, _ = w.Write(compressed.Bytes())
		return
	}
	_, _ = w.Write(payload)
}

func (s *Server) replicationResponse() (replicationResponseCache, error) {
	s.replicationCacheMu.Lock()
	defer s.replicationCacheMu.Unlock()
	if len(s.replicationCache.payload) > 0 && time.Since(s.replicationCache.createdAt) < replicationResponseCacheTTL {
		return s.replicationCache, nil
	}
	payload, err := s.devnet.ReplicationSnapshotJSON()
	if err != nil {
		return replicationResponseCache{}, err
	}
	mac := hmac.New(sha256.New, []byte(s.replicationKey))
	_, _ = mac.Write(payload)
	var compressed bytes.Buffer
	gzipWriter, err := gzip.NewWriterLevel(&compressed, gzip.DefaultCompression)
	if err != nil {
		return replicationResponseCache{}, err
	}
	if _, err := gzipWriter.Write(payload); err != nil {
		_ = gzipWriter.Close()
		return replicationResponseCache{}, err
	}
	if err := gzipWriter.Close(); err != nil {
		return replicationResponseCache{}, err
	}
	s.replicationCache = replicationResponseCache{
		createdAt: time.Now(),
		payload:   payload,
		gzip:      compressed.Bytes(),
		digest:    hex.EncodeToString(mac.Sum(nil)),
	}
	return s.replicationCache, nil
}
func (s *Server) handleLatestBlock(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, s.devnet.LatestBlock())
}
func (s *Server) handleBlockByHeight(w http.ResponseWriter, r *http.Request) {
	height, err := strconv.ParseUint(r.PathValue("height"), 10, 64)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid block height")
		return
	}
	block, ok := s.devnet.BlockByHeight(height)
	if !ok {
		writeError(w, http.StatusNotFound, "block not found")
		return
	}
	writeJSON(w, http.StatusOK, block)
}
func (s *Server) handleTransaction(w http.ResponseWriter, r *http.Request) {
	hash := r.PathValue("hash")
	tx, durability, ok := s.devnet.TransactionWithDurability(hash)
	w.Header().Set("Cache-Control", "no-store")
	if !ok {
		writeJSON(w, http.StatusNotFound, map[string]any{"error": "transaction not found", "status": "not_found", "transactionHash": hash, "source": "authoritative_producer", "consensusFinality": false, "ynxDurability": transactionDurabilityRPC(hash, tx, durability)})
		return
	}
	writeJSON(w, http.StatusOK, transactionReadResponse(tx, durability))
}
func (s *Server) handleRecentTransactions(w http.ResponseWriter, r *http.Request) {
	limit := 25
	if raw := r.URL.Query().Get("limit"); raw != "" {
		parsed, err := strconv.Atoi(raw)
		if err != nil {
			writeError(w, http.StatusBadRequest, "invalid limit")
			return
		}
		limit = parsed
	}
	writeJSON(w, http.StatusOK, map[string]any{"transactions": s.devnet.RecentTransactions(limit)})
}
func (s *Server) handleAccount(w http.ResponseWriter, r *http.Request) {
	address, err := normalizeAccountInput(r.PathValue("address"))
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	account, ok := s.devnet.Account(address)
	if !ok {
		writeError(w, http.StatusNotFound, "account not found")
		return
	}
	resources, _ := s.devnet.Resources(account.Address)
	trace, _ := s.devnet.TrustTrace(account.Address)
	writeJSON(w, http.StatusOK, map[string]any{"account": account, "resources": resources, "trace": trace})
}
func (s *Server) handleValidators(w http.ResponseWriter, r *http.Request) {
	validators := s.devnet.Validators()
	writeJSON(w, http.StatusOK, map[string]any{
		"validators":             validators,
		"expectedValidatorCount": len(validators),
	})
}
func (s *Server) handleValidatorPeers(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"peers": s.devnet.ValidatorPeers()})
}
func (s *Server) handleValidatorPeerSyncs(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"syncs": s.devnet.ValidatorPeerSyncs()})
}
func (s *Server) handleValidatorHeartbeat(w http.ResponseWriter, r *http.Request) {
	var req chain.ValidatorPeerHeartbeatInput
	if !decodeJSON(w, r, &req) {
		return
	}
	req.Address = r.PathValue("address")
	validator, err := s.devnet.UpdateValidatorPeerState(req)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, validator)
}
func (s *Server) handleValidatorPeerObserve(w http.ResponseWriter, r *http.Request) {
	var req chain.ValidatorPeerObservationInput
	if !decodeJSON(w, r, &req) {
		return
	}
	req.Address = r.PathValue("address")
	peer, err := s.devnet.ObserveValidatorPeer(req)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, peer)
}
func (s *Server) handleValidatorPeerSync(w http.ResponseWriter, r *http.Request) {
	var req chain.ValidatorPeerSyncInput
	if !decodeJSON(w, r, &req) {
		return
	}
	req.Source = r.PathValue("address")
	sync, err := s.devnet.RecordValidatorPeerSync(req)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, sync)
}
func (s *Server) handleExplorerSummary(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, s.devnet.ExplorerSummary())
}
func (s *Server) handleFaucet(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if !s.authorizeFaucet(w, r) {
		return
	}
	var req struct {
		Address   string `json:"address"`
		Amount    int64  `json:"amount"`
		RequestID string `json:"requestId,omitempty"`
	}
	if !decodeJSON(w, r, &req) {
		return
	}
	if r.URL.Path == "/faucet/requests" && req.RequestID == "" {
		writeError(w, http.StatusBadRequest, "requestId is required by the durable faucet endpoint")
		return
	}
	address, err := normalizeAccountInput(req.Address)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	var tx chain.Transaction
	var replayed bool
	if req.RequestID != "" {
		tx, replayed, err = s.submitFaucetRequest(chain.FaucetRequestInput{Address: address, Amount: req.Amount, RequestID: req.RequestID})
		w.Header().Set("X-YNX-Faucet-Idempotency", chain.FaucetRequestVersion)
	} else {
		tx, err = s.devnet.Faucet(address, req.Amount)
	}
	if err != nil {
		if errors.Is(err, errFaucetQueueFull) {
			w.Header().Set("Retry-After", "2")
			hash, _ := chain.FaucetRequestHash(s.networkConfig.ChainID, req.RequestID)
			writeJSON(w, http.StatusServiceUnavailable, map[string]any{"status": "faucet_queue_full", "error": "retain this request ID and retry after backoff", "requestId": req.RequestID, "transactionHash": hash, "accepted": false})
			return
		}
		if errors.Is(err, chain.ErrSnapshotDurabilityUncertain) {
			writeJSON(w, http.StatusServiceUnavailable, map[string]any{
				"error":  "faucet result needs confirmation; retain this request ID and query its transaction hash",
				"status": "transaction_durability_uncertain", "requestId": req.RequestID,
				"transactionHash": tx.Hash, "durabilityVersion": chain.TransactionDurabilityVersion,
				"ynxDurability": transactionDurabilityRPC(tx.Hash, tx, chain.TransactionDurability{Status: "uncertain"}),
			})
			return
		}
		if errors.Is(err, chain.ErrFaucetRequestConflict) {
			writeError(w, http.StatusConflict, err.Error())
			return
		}
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	status := http.StatusCreated
	if replayed {
		status = http.StatusOK
	}
	writeJSON(w, status, tx)
}
func (s *Server) handleTransfer(w http.ResponseWriter, r *http.Request) {
	var req struct {
		From, To string
		Amount   int64
	}
	if !decodeJSON(w, r, &req) {
		return
	}
	from, err := normalizeAccountInput(req.From)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	to, err := normalizeAccountInput(req.To)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	tx, err := s.devnet.Transfer(from, to, req.Amount)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, tx)
}
func (s *Server) handleSignedTransactionBroadcast(w http.ResponseWriter, r *http.Request) {
	if mediaType := strings.ToLower(strings.TrimSpace(strings.Split(r.Header.Get("Content-Type"), ";")[0])); mediaType != "application/json" {
		writeError(w, http.StatusUnsupportedMediaType, "Content-Type application/json is required")
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, consensus.MaxSignedTransactionSize)
	payload, err := io.ReadAll(r.Body)
	if err != nil {
		writeError(w, http.StatusRequestEntityTooLarge, "signed transaction exceeds maximum size")
		return
	}
	tx, replayed, err := s.submitSignedTransaction(payload)
	if err != nil {
		if writeUncertainMutation(w, tx, err) {
			return
		}
		writeError(w, signedTransactionHTTPStatus(err), err.Error())
		return
	}
	status := http.StatusCreated
	if replayed {
		status = http.StatusOK
	}
	writeJSON(w, status, map[string]any{"transaction": tx, "replayed": replayed, "truthfulStatus": "signature-verified-authoritative-native-transfer"})
}

func (s *Server) submitSignedTransaction(payload []byte) (chain.Transaction, bool, error) {
	tx, err := consensus.DecodeSignedTransaction(payload)
	if err != nil {
		return chain.Transaction{}, false, err
	}
	if err := tx.Verify(s.devnet.Config().ChainID); err != nil {
		return chain.Transaction{}, false, err
	}
	return s.devnet.SubmitSignedTransfer(chain.SignedTransferInput{
		Hash: consensus.SignedTransactionHash(payload), From: tx.From, To: tx.To,
		Amount: tx.Amount, Fee: tx.Fee, Nonce: tx.Nonce,
	})
}

func signedTransactionHTTPStatus(err error) int {
	message := err.Error()
	if strings.Contains(message, "nonce") || strings.Contains(message, "conflicts") {
		return http.StatusConflict
	}
	if strings.Contains(message, "decode signed transaction") || strings.Contains(message, "encoding is not canonical") || strings.Contains(message, "size must be") {
		return http.StatusBadRequest
	}
	return http.StatusUnprocessableEntity
}
func (s *Server) handleStake(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Address string `json:"address"`
		Amount  int64  `json:"amount"`
	}
	if !decodeJSON(w, r, &req) {
		return
	}
	address, err := normalizeAccountInput(req.Address)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	tx, resources, err := s.devnet.Stake(address, req.Amount)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"transaction": tx, "resources": resources})
}
func (s *Server) handleResources(w http.ResponseWriter, r *http.Request) {
	address, err := normalizeAccountInput(r.PathValue("address"))
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	resources, err := s.devnet.Resources(address)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, resources)
}
func (s *Server) handleTrustTrace(w http.ResponseWriter, r *http.Request) {
	address, err := normalizeAccountInput(r.PathValue("address"))
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	trace, err := s.devnet.TrustTrace(address)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, trace)
}
func (s *Server) handleTrustLabel(w http.ResponseWriter, r *http.Request) {
	var req chain.RiskLabelInput
	if !decodeJSON(w, r, &req) {
		return
	}
	label, err := s.devnet.AddRiskLabelFromInput(req)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, label)
}
func (s *Server) handleEvidencePacket(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Subject string `json:"subject"`
	}
	if !decodeJSON(w, r, &req) {
		return
	}
	packet, err := s.devnet.EvidencePacket(req.Subject)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, packet)
}
func (s *Server) handleEvidenceLookup(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	asPDF := strings.HasSuffix(id, ".pdf")
	if asPDF {
		id = strings.TrimSuffix(id, ".pdf")
	}
	packet, ok := s.devnet.StoredEvidencePacket(id)
	if !ok {
		writeError(w, http.StatusNotFound, "evidence packet not found")
		return
	}
	if asPDF {
		w.Header().Set("Content-Type", "application/pdf")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(minimalEvidencePDF(packet))
		return
	}
	writeJSON(w, http.StatusOK, packet)
}
func (s *Server) handleGovernanceRequest(w http.ResponseWriter, r *http.Request) {
	var req chain.GovernanceRequestInput
	if !decodeJSON(w, r, &req) {
		return
	}
	request, err := s.devnet.CreateGovernanceRequest(req)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, request)
}
func (s *Server) handleGovernanceRequestLookup(w http.ResponseWriter, r *http.Request) {
	request, ok := s.devnet.GovernanceRequest(r.PathValue("id"))
	if !ok {
		writeError(w, http.StatusNotFound, "governance request not found")
		return
	}
	writeJSON(w, http.StatusOK, request)
}
func (s *Server) handleGovernanceRequestReview(w http.ResponseWriter, r *http.Request) {
	request, err := s.devnet.ReviewGovernanceRequest(r.PathValue("id"))
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, request)
}
func (s *Server) handleGovernanceRequestReject(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Reason string `json:"reason"`
	}
	if !decodeJSON(w, r, &req) {
		return
	}
	request, err := s.devnet.RejectGovernanceRequest(r.PathValue("id"), req.Reason)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, request)
}
func (s *Server) handleTransparencyReport(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, s.devnet.TransparencyReport())
}
func (s *Server) handleRequestValidityRules(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"rules": chain.RequestValidityRules()})
}
func (s *Server) handleTrustAppeal(w http.ResponseWriter, r *http.Request) {
	var req chain.TrustAppealInput
	if !decodeJSON(w, r, &req) {
		return
	}
	appeal, err := s.devnet.CreateTrustAppeal(req)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, appeal)
}
func (s *Server) handleTrustAppealLookup(w http.ResponseWriter, r *http.Request) {
	appeal, ok := s.devnet.TrustAppeal(r.PathValue("id"))
	if !ok {
		writeError(w, http.StatusNotFound, "trust appeal not found")
		return
	}
	writeJSON(w, http.StatusOK, appeal)
}
func (s *Server) handleTrustAppealResolve(w http.ResponseWriter, r *http.Request) {
	var req chain.TrustAppealDecisionInput
	if !decodeJSON(w, r, &req) {
		return
	}
	appeal, err := s.devnet.ResolveTrustAppeal(r.PathValue("id"), req)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, appeal)
}
func (s *Server) handleTrackingPolicyReview(w http.ResponseWriter, r *http.Request) {
	var req chain.TrackingPolicyReviewInput
	if !decodeJSON(w, r, &req) {
		return
	}
	review, err := s.devnet.CreateTrackingPolicyReview(req)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, review)
}
func (s *Server) handleTrackingPolicyReviewLookup(w http.ResponseWriter, r *http.Request) {
	review, ok := s.devnet.TrackingPolicyReview(r.PathValue("id"))
	if !ok {
		writeError(w, http.StatusNotFound, "tracking policy review not found")
		return
	}
	writeJSON(w, http.StatusOK, review)
}
func (s *Server) handlePayIntent(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Merchant       string `json:"merchant"`
		PayoutAddress  string `json:"payoutAddress"`
		Amount         int64  `json:"amount"`
		CallbackURL    string `json:"callbackUrl"`
		IdempotencyKey string `json:"idempotencyKey"`
	}
	if !decodeJSON(w, r, &req) {
		return
	}
	intent, err := s.devnet.CreatePayIntentForPayoutWithIdempotency(req.Merchant, req.PayoutAddress, req.Amount, req.CallbackURL, req.IdempotencyKey)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, intent)
}
func (s *Server) handlePayIntentLookup(w http.ResponseWriter, r *http.Request) {
	intent, ok := s.devnet.PayIntent(r.PathValue("id"))
	if !ok {
		writeError(w, http.StatusNotFound, "payment intent not found")
		return
	}
	writeJSON(w, http.StatusOK, intent)
}
func (s *Server) handleInvoice(w http.ResponseWriter, r *http.Request) {
	var req struct {
		IntentID       string `json:"intentId"`
		DueInHours     int64  `json:"dueInHours"`
		IdempotencyKey string `json:"idempotencyKey"`
	}
	if !decodeJSON(w, r, &req) {
		return
	}
	invoice, err := s.devnet.CreateInvoiceWithIdempotency(req.IntentID, req.DueInHours, req.IdempotencyKey)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, invoice)
}
func (s *Server) handleInvoiceLookup(w http.ResponseWriter, r *http.Request) {
	invoice, ok := s.devnet.Invoice(r.PathValue("id"))
	if !ok {
		writeError(w, http.StatusNotFound, "invoice not found")
		return
	}
	writeJSON(w, http.StatusOK, invoice)
}

func (s *Server) handleInvoiceSettlement(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Payer           string `json:"payer"`
		TransactionHash string `json:"transactionHash"`
		IdempotencyKey  string `json:"idempotencyKey"`
	}
	if !decodeJSON(w, r, &req) {
		return
	}
	settlement, err := s.devnet.SettleInvoice(r.PathValue("id"), req.Payer, req.TransactionHash, req.IdempotencyKey)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, settlement)
}

func (s *Server) handleInvoiceSettlementLookup(w http.ResponseWriter, r *http.Request) {
	settlement, ok := s.devnet.PaySettlementByInvoice(r.PathValue("id"))
	if !ok {
		writeError(w, http.StatusNotFound, "invoice settlement not found")
		return
	}
	writeJSON(w, http.StatusOK, settlement)
}
func (s *Server) handleRefund(w http.ResponseWriter, r *http.Request) {
	var req struct {
		IntentID       string `json:"intentId"`
		Amount         int64  `json:"amount"`
		Reason         string `json:"reason"`
		IdempotencyKey string `json:"idempotencyKey"`
	}
	if !decodeJSON(w, r, &req) {
		return
	}
	refund, err := s.devnet.CreateRefundWithIdempotency(req.IntentID, req.Amount, req.Reason, req.IdempotencyKey)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, refund)
}
func (s *Server) handleRefundLookup(w http.ResponseWriter, r *http.Request) {
	refund, ok := s.devnet.Refund(r.PathValue("id"))
	if !ok {
		writeError(w, http.StatusNotFound, "refund not found")
		return
	}
	writeJSON(w, http.StatusOK, refund)
}
func (s *Server) handleRefundCompletion(w http.ResponseWriter, r *http.Request) {
	var req struct {
		TransactionHash string `json:"transactionHash"`
		IdempotencyKey  string `json:"idempotencyKey"`
	}
	if !decodeJSON(w, r, &req) {
		return
	}
	refund, err := s.devnet.CompleteRefund(r.PathValue("id"), req.TransactionHash, req.IdempotencyKey)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, refund)
}
func (s *Server) handleWebhookSignature(w http.ResponseWriter, r *http.Request) {
	var req struct {
		IntentID       string `json:"intentId"`
		EventType      string `json:"eventType"`
		SigningKey     string `json:"signingKey"`
		IdempotencyKey string `json:"idempotencyKey"`
	}
	if !decodeJSON(w, r, &req) {
		return
	}
	signature, err := s.devnet.SignWebhookWithIdempotency(req.IntentID, req.EventType, req.SigningKey, req.IdempotencyKey)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, signature)
}
func (s *Server) handleWebhookSignatureLookup(w http.ResponseWriter, r *http.Request) {
	signature, ok := s.devnet.WebhookSignature(r.PathValue("eventId"))
	if !ok {
		writeError(w, http.StatusNotFound, "webhook signature not found")
		return
	}
	writeJSON(w, http.StatusOK, signature)
}
func (s *Server) handlePayEvents(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"events": s.devnet.PayEvents(r.URL.Query().Get("intentId"))})
}
func (s *Server) handlePayEventLookup(w http.ResponseWriter, r *http.Request) {
	event, ok := s.devnet.PayEvent(r.PathValue("id"))
	if !ok {
		writeError(w, http.StatusNotFound, "pay event not found")
		return
	}
	writeJSON(w, http.StatusOK, event)
}
func (s *Server) handleResourceQuote(w http.ResponseWriter, r *http.Request) {
	bandwidth, err := int64Query(r, "bandwidth")
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	compute, err := int64Query(r, "compute")
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	aiCredits, err := int64Query(r, "aiCredits")
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	trustCredits, err := int64Query(r, "trustCredits")
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	quote, err := s.devnet.ResourceQuote(r.URL.Query().Get("address"), bandwidth, compute, aiCredits, trustCredits)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, quote)
}
func (s *Server) handleResourcePolicy(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, s.devnet.ResourceMarketPolicy())
}
func (s *Server) handleResourceAnalytics(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, s.devnet.ResourceAnalytics())
}
func (s *Server) handleResourceDelegation(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Provider    string `json:"provider"`
		Beneficiary string `json:"beneficiary"`
		Amount      int64  `json:"amount"`
	}
	if !decodeJSON(w, r, &req) {
		return
	}
	delegation, tx, resources, err := s.devnet.DelegateResources(req.Provider, req.Beneficiary, req.Amount)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"delegation": delegation, "transaction": tx, "resources": resources})
}
func (s *Server) handleResourceDelegations(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"delegations": s.devnet.ResourceDelegations(r.PathValue("address"))})
}
func (s *Server) handleResourceRent(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Address      string `json:"address"`
		Provider     string `json:"provider"`
		Bandwidth    int64  `json:"bandwidth"`
		Compute      int64  `json:"compute"`
		AICredits    int64  `json:"aiCredits"`
		TrustCredits int64  `json:"trustCredits"`
	}
	if !decodeJSON(w, r, &req) {
		return
	}
	rental, resources, err := s.devnet.RentResources(req.Address, req.Provider, req.Bandwidth, req.Compute, req.AICredits, req.TrustCredits)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"rental": rental, "resources": resources})
}
func (s *Server) handleResourceIncome(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"income": s.devnet.ResourceIncome(r.PathValue("address"))})
}

func (s *Server) handleResourcePoolCreate(w http.ResponseWriter, r *http.Request) {
	var input chain.ResourcePoolCreateInput
	if !decodeJSON(w, r, &input) {
		return
	}
	pool, tx, err := s.devnet.CreateResourcePool(input)
	if err != nil {
		if writeUncertainMutation(w, tx, err) {
			return
		}
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"pool": pool, "transaction": tx})
}

func (s *Server) handleResourcePools(w http.ResponseWriter, r *http.Request) {
	owner := strings.TrimSpace(r.URL.Query().Get("owner"))
	if owner != "" {
		var err error
		owner, err = accountaddress.Normalize(owner)
		if err != nil {
			writeError(w, http.StatusBadRequest, "owner must be a canonical or ynx1 account")
			return
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"pools": s.devnet.ResourcePools(owner, strings.ToLower(strings.TrimSpace(r.URL.Query().Get("type"))), strings.ToLower(strings.TrimSpace(r.URL.Query().Get("status"))))})
}

func (s *Server) handleResourcePoolLookup(w http.ResponseWriter, r *http.Request) {
	pool, ok := s.devnet.ResourcePool(r.PathValue("id"))
	if !ok {
		writeError(w, http.StatusNotFound, "resource pool not found")
		return
	}
	writeJSON(w, http.StatusOK, pool)
}

func (s *Server) handleResourcePoolFund(w http.ResponseWriter, r *http.Request) {
	var input chain.ResourcePoolFundInput
	if !decodeJSON(w, r, &input) || !bindResourcePoolPath(w, r.PathValue("id"), &input.PoolID) {
		return
	}
	pool, tx, err := s.devnet.FundResourcePool(input)
	if err != nil {
		if writeUncertainMutation(w, tx, err) {
			return
		}
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"pool": pool, "transaction": tx})
}

func (s *Server) handleResourcePoolPolicy(w http.ResponseWriter, r *http.Request) {
	var input chain.ResourcePoolPolicyInput
	if !decodeJSON(w, r, &input) || !bindResourcePoolPath(w, r.PathValue("id"), &input.PoolID) {
		return
	}
	pool, tx, err := s.devnet.UpdateResourcePoolPolicy(input)
	if err != nil {
		if writeUncertainMutation(w, tx, err) {
			return
		}
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"pool": pool, "transaction": tx})
}

func (s *Server) handleResourcePoolStatus(w http.ResponseWriter, r *http.Request) {
	var input chain.ResourcePoolStatusInput
	if !decodeJSON(w, r, &input) || !bindResourcePoolPath(w, r.PathValue("id"), &input.PoolID) {
		return
	}
	pool, tx, err := s.devnet.UpdateResourcePoolStatus(input)
	if err != nil {
		if writeUncertainMutation(w, tx, err) {
			return
		}
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"pool": pool, "transaction": tx})
}

func (s *Server) handleResourceSponsorshipCreate(w http.ResponseWriter, r *http.Request) {
	var input chain.ResourceSponsorshipInput
	if !decodeJSON(w, r, &input) {
		return
	}
	sponsorship, tx, err := s.devnet.SponsorResource(input)
	if err != nil {
		if writeUncertainMutation(w, tx, err) {
			return
		}
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"sponsorship": sponsorship, "transaction": tx})
}

func (s *Server) handleResourceSponsorships(w http.ResponseWriter, r *http.Request) {
	beneficiary := strings.TrimSpace(r.URL.Query().Get("beneficiary"))
	if beneficiary != "" {
		var err error
		beneficiary, err = accountaddress.Normalize(beneficiary)
		if err != nil {
			writeError(w, http.StatusBadRequest, "beneficiary must be a canonical or ynx1 account")
			return
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"sponsorships": s.devnet.ResourceSponsorships(strings.TrimSpace(r.URL.Query().Get("poolId")), beneficiary)})
}

func (s *Server) handleResourceSponsorshipLookup(w http.ResponseWriter, r *http.Request) {
	value, ok := s.devnet.ResourceSponsorship(r.PathValue("id"))
	if !ok {
		writeError(w, http.StatusNotFound, "resource sponsorship not found")
		return
	}
	writeJSON(w, http.StatusOK, value)
}

func (s *Server) handleResourceSponsorAudit(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"events": s.devnet.ResourceSponsorAudit()})
}

func (s *Server) handleNativeDexMutation(w http.ResponseWriter, r *http.Request) {
	if mediaType := strings.ToLower(strings.TrimSpace(strings.Split(r.Header.Get("Content-Type"), ";")[0])); mediaType != "application/json" {
		writeError(w, http.StatusUnsupportedMediaType, "Content-Type application/json is required")
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, consensus.MaxSignedActionSize)
	payload, err := io.ReadAll(r.Body)
	if err != nil {
		writeError(w, http.StatusRequestEntityTooLarge, "signed DEX action exceeds maximum size")
		return
	}
	action, err := consensus.DecodeSignedApplicationAction(payload)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if err := action.Verify(s.devnet.Config().ChainID); err != nil {
		writeError(w, http.StatusUnprocessableEntity, err.Error())
		return
	}
	expected := map[string]string{
		"POST /dex/assets":                        consensus.ActionDexAssetCreate,
		"POST /dex/assets/{id}/mint":              consensus.ActionDexAssetMint,
		"POST /dex/assets/{id}/transfer":          consensus.ActionDexAssetTransfer,
		"POST /dex/pools":                         consensus.ActionDexPoolCreate,
		"POST /dex/pools/{id}/liquidity/add":      consensus.ActionDexLiquidityAdd,
		"POST /dex/pools/{id}/liquidity/remove":   consensus.ActionDexLiquidityRemove,
		"POST /dex/pools/{id}/swaps/exact-input":  consensus.ActionDexSwapExactInput,
		"POST /dex/pools/{id}/swaps/exact-output": consensus.ActionDexSwapExactOutput,
	}[r.Pattern]
	if expected == "" || action.Action != expected {
		writeError(w, http.StatusBadRequest, "signed DEX action does not match the requested route")
		return
	}
	if err := bindNativeDexPath(r.PathValue("id"), action.Action, action.Payload); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	tx, mutation, replayed, err := s.devnet.SubmitNativeDexAction(chain.NativeDexSignedActionInput{
		Hash: consensus.ApplicationActionHash(payload), Signer: action.Signer, Action: action.Action,
		Nonce: action.Nonce, Fee: action.Fee, Payload: action.Payload,
	})
	if err != nil {
		if writeUncertainMutation(w, tx, err) {
			return
		}
		writeError(w, signedTransactionHTTPStatus(err), err.Error())
		return
	}
	status := http.StatusOK
	if !replayed && (action.Action == consensus.ActionDexAssetCreate || action.Action == consensus.ActionDexPoolCreate) {
		status = http.StatusCreated
	}
	writeJSON(w, status, map[string]any{"transaction": tx, "result": mutation, "replayed": replayed, "source": "authoritative chain-native YNX Testnet state", "mainnet": false})
}

func bindNativeDexPath(pathID, action string, payload json.RawMessage) error {
	pathID = strings.TrimSpace(pathID)
	if pathID == "" {
		return nil
	}
	var bodyID string
	switch action {
	case consensus.ActionDexAssetMint:
		var value chain.NativeDexAssetAmountPayload
		if err := json.Unmarshal(payload, &value); err != nil {
			return err
		}
		bodyID = value.AssetID
	case consensus.ActionDexAssetTransfer:
		var value chain.NativeDexAssetTransferPayload
		if err := json.Unmarshal(payload, &value); err != nil {
			return err
		}
		bodyID = value.AssetID
	case consensus.ActionDexLiquidityAdd:
		var value chain.NativeDexLiquidityPayload
		if err := json.Unmarshal(payload, &value); err != nil {
			return err
		}
		bodyID = value.PoolID
	case consensus.ActionDexLiquidityRemove:
		var value chain.NativeDexLiquidityRemovePayload
		if err := json.Unmarshal(payload, &value); err != nil {
			return err
		}
		bodyID = value.PoolID
	case consensus.ActionDexSwapExactInput:
		var value chain.NativeDexSwapExactInputPayload
		if err := json.Unmarshal(payload, &value); err != nil {
			return err
		}
		bodyID = value.PoolID
	case consensus.ActionDexSwapExactOutput:
		var value chain.NativeDexSwapExactOutputPayload
		if err := json.Unmarshal(payload, &value); err != nil {
			return err
		}
		bodyID = value.PoolID
	}
	if !strings.EqualFold(strings.TrimSpace(bodyID), pathID) {
		return errors.New("DEX route identifier and signed payload identifier must match")
	}
	return nil
}

func (s *Server) handleNativeDexAssets(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"items": s.devnet.NativeDexAssets(), "nativeAsset": chain.NativeDexAssetID, "source": "authoritative chain-native YNX Testnet state"})
}
func (s *Server) handleNativeDexAsset(w http.ResponseWriter, r *http.Request) {
	value, ok := s.devnet.NativeDexAsset(r.PathValue("id"))
	if !ok {
		writeError(w, http.StatusNotFound, "DEX asset not found")
		return
	}
	writeJSON(w, http.StatusOK, value)
}
func (s *Server) handleNativeDexBalances(w http.ResponseWriter, r *http.Request) {
	address, err := normalizeAccountInput(r.PathValue("address"))
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	account, _ := s.devnet.Account(address)
	writeJSON(w, http.StatusOK, map[string]any{"account": address, "nativeYNXT": account.Balance, "items": s.devnet.NativeDexBalances(address), "source": "authoritative chain-native YNX Testnet state"})
}
func (s *Server) handleNativeDexPools(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"items": s.devnet.NativeDexPools(), "source": "authoritative chain-native YNX Testnet state"})
}
func (s *Server) handleNativeDexPool(w http.ResponseWriter, r *http.Request) {
	value, ok := s.devnet.NativeDexPool(r.PathValue("id"))
	if !ok {
		writeError(w, http.StatusNotFound, "DEX pool not found")
		return
	}
	writeJSON(w, http.StatusOK, value)
}
func (s *Server) handleNativeDexEvents(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"items": s.devnet.NativeDexEvents(), "source": "authoritative chain-native YNX Testnet state"})
}

func bindResourcePoolPath(w http.ResponseWriter, pathID string, inputID *string) bool {
	pathID = strings.TrimSpace(pathID)
	if pathID == "" || strings.TrimSpace(*inputID) != "" && strings.TrimSpace(*inputID) != pathID {
		writeError(w, http.StatusBadRequest, "resource pool path and body identifiers must match")
		return false
	}
	*inputID = pathID
	return true
}
func (s *Server) handleAIStream(w http.ResponseWriter, r *http.Request) {
	session, query := r.URL.Query().Get("session"), r.URL.Query().Get("q")
	if session == "" || query == "" {
		writeError(w, http.StatusBadRequest, "session and q are required")
		return
	}
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")
	status := s.devnet.Status()
	chunks := []string{fmt.Sprintf("session %s", session), fmt.Sprintf("query: %s", query), fmt.Sprintf("network: %s", status["network"]), fmt.Sprintf("latest height: %v", status["height"]), "AI actions that move value require explicit user confirmation and scoped permissions."}
	for _, chunk := range chunks {
		_, _ = fmt.Fprintf(w, "event: token\ndata: %s\n\n", sanitizeSSE(chunk))
		if flusher, ok := w.(http.Flusher); ok {
			flusher.Flush()
		}
		time.Sleep(10 * time.Millisecond)
	}
	_, _ = fmt.Fprint(w, "event: done\ndata: ok\n\n")
}
func (s *Server) handleAIPermission(w http.ResponseWriter, r *http.Request) {
	var req chain.AIPermissionInput
	if !decodeJSON(w, r, &req) {
		return
	}
	grant, err := s.devnet.RequestAIPermission(req)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, grant)
}
func (s *Server) handleAIPermissionLookup(w http.ResponseWriter, r *http.Request) {
	grant, ok := s.devnet.AIPermission(r.PathValue("id"))
	if !ok {
		writeError(w, http.StatusNotFound, "AI permission not found")
		return
	}
	writeJSON(w, http.StatusOK, grant)
}
func (s *Server) handleAIPermissions(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"permissions": s.devnet.AIPermissions(r.URL.Query().Get("sessionId"))})
}
func (s *Server) handleAIActionProposal(w http.ResponseWriter, r *http.Request) {
	var req chain.AIActionProposalInput
	if !decodeJSON(w, r, &req) {
		return
	}
	proposal, err := s.devnet.ProposeAIAction(req)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, proposal)
}
func (s *Server) handleAIActions(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"actions": s.devnet.AIActions(r.URL.Query().Get("sessionId"))})
}
func (s *Server) handleAIActionLookup(w http.ResponseWriter, r *http.Request) {
	proposal, ok := s.devnet.AIAction(r.PathValue("id"))
	if !ok {
		writeError(w, http.StatusNotFound, "AI action proposal not found")
		return
	}
	writeJSON(w, http.StatusOK, proposal)
}
func (s *Server) handleAIActionApprove(w http.ResponseWriter, r *http.Request) {
	var req chain.AIActionApprovalInput
	if !decodeJSON(w, r, &req) {
		return
	}
	proposal, err := s.devnet.ApproveAIAction(r.PathValue("id"), req)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, proposal)
}
func (s *Server) handleAIActionReject(w http.ResponseWriter, r *http.Request) {
	var req chain.AIActionApprovalInput
	if !decodeJSON(w, r, &req) {
		return
	}
	proposal, err := s.devnet.RejectAIAction(r.PathValue("id"), req)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, proposal)
}
func (s *Server) handleIDECompiler(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, chain.SolidityCompilerConfig())
}
func (s *Server) handleIDECompile(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Source string `json:"source"`
		Name   string `json:"name"`
	}
	if !decodeJSON(w, r, &req) {
		return
	}
	result := preflightContract(strings.TrimSpace(req.Name), req.Source, true)
	status := http.StatusOK
	if !result.OK {
		status = http.StatusBadRequest
	}
	writeJSON(w, status, result)
}
func (s *Server) handleIDEDeploy(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Deployer        string   `json:"deployer"`
		Name            string   `json:"name"`
		Source          string   `json:"source"`
		ConstructorArgs []string `json:"constructorArgs"`
	}
	if !decodeJSON(w, r, &req) {
		return
	}
	name := strings.TrimSpace(req.Name)
	result := preflightContract(name, req.Source, false)
	if !result.OK {
		writeJSON(w, http.StatusBadRequest, result)
		return
	}
	artifact, tx, err := s.devnet.DeployContractWithArgs(req.Deployer, name, req.Source, req.ConstructorArgs)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"contract": artifact, "transaction": tx})
}
func (s *Server) handleIDEVerify(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Address string `json:"address"`
		Source  string `json:"source"`
	}
	if !decodeJSON(w, r, &req) {
		return
	}
	artifact, err := s.devnet.VerifyContract(req.Address, req.Source)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, artifact)
}

var ideSignatureSpacing = regexp.MustCompile(`[ \t\r\n]*([(),\[\]])[ \t\r\n]*`)

func isIDENativeAddress(target string) bool {
	const prefix = accountaddress.HRP + "1"
	return len(target) >= len(prefix) && strings.EqualFold(target[:len(prefix)], prefix)
}

func normalizeIDEReadAddress(target string) (string, error) {
	target = strings.TrimSpace(target)
	address := strings.ToLower(target)
	if strings.HasPrefix(address, accountaddress.HRP+"1") {
		return accountaddress.Decode(target)
	}
	return address, nil
}

func (s *Server) handleIDECall(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Address  string          `json:"address"`
		Function string          `json:"function"`
		Calldata json.RawMessage `json:"calldata"`
		Caller   json.RawMessage `json:"caller"`
	}
	if !decodeJSON(w, r, &req) {
		return
	}
	function := strings.TrimSpace(req.Function)
	if req.Calldata != nil {
		if function != "" {
			writeError(w, http.StatusBadRequest, "IDE call accepts either function or calldata")
			return
		}
		var input string
		err := json.Unmarshal(req.Calldata, &input)
		input = strings.TrimSpace(input)
		digits := stripIDECalldataPrefix(input)
		if err != nil || !validIDECalldataDigits(digits) {
			writeError(w, http.StatusBadRequest, "IDE call calldata must be hex bytes including a 4-byte selector")
			return
		}
		// Keep calldata distinct from Solidity function names that look like hex.
		function = input
		if len(digits) == len(input) {
			function = "0x" + input
		}
	} else if strings.Contains(function, "(") && strings.ContainsAny(function, " \t\r\n") {
		function = ideSignatureSpacing.ReplaceAllString(function, "$1")
	}
	var caller [20]byte
	if req.Caller != nil {
		if s.networkConfig.IsPublicNet {
			writeError(w, http.StatusBadRequest, "IDE call caller is supported only on the local devnet")
			return
		}
		var input string
		if err := json.Unmarshal(req.Caller, &input); err != nil {
			writeError(w, http.StatusBadRequest, "IDE call caller must be a 20-byte hex address")
			return
		}
		var ok bool
		caller, ok = parseIDECallAddress(input)
		if !ok {
			writeError(w, http.StatusBadRequest, "IDE call caller must be a 20-byte hex address")
			return
		}
	}

	address, err := normalizeIDEReadAddress(req.Address)
	if err != nil {
		writeError(w, http.StatusBadRequest, "contract not found")
		return
	}
	var result chain.ContractCallResult
	if req.Caller == nil {
		result, err = s.devnet.CallContract(address, function)
	} else {
		result, err = s.devnet.CallContractAs(address, function, caller)
	}
	if err != nil {
		var revert *chain.IDEStaticRevertError
		if errors.As(err, &revert) {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error(), "revertData": revert.Data})
			return
		}
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, result)
}
func (s *Server) handleIDEExecute(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Caller   string `json:"caller"`
		Address  string `json:"address"`
		Calldata string `json:"calldata"`
	}
	if !decodeJSON(w, r, &req) {
		return
	}
	result, tx, err := s.devnet.ExecuteContract(req.Caller, req.Address, req.Calldata)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"result": result, "transaction": tx})
}
func (s *Server) handleIDEVerifier(w http.ResponseWriter, r *http.Request) {
	address := strings.ToLower(strings.TrimSpace(r.PathValue("address")))
	evidence, ok := s.devnet.ContractVerification(address)
	if !ok {
		writeError(w, http.StatusNotFound, "contract not found")
		return
	}
	writeJSON(w, http.StatusOK, evidence)
}
func (s *Server) handleContractLookup(w http.ResponseWriter, r *http.Request) {
	address, err := normalizeIDEReadAddress(r.PathValue("address"))
	if err != nil {
		writeError(w, http.StatusNotFound, "contract not found")
		return
	}
	artifact, ok := s.devnet.Contract(address)
	if !ok {
		writeError(w, http.StatusNotFound, "contract not found")
		return
	}
	writeJSON(w, http.StatusOK, artifact)
}
func (s *Server) handleMonitoring(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "height": s.devnet.LatestHeight(), "service": "ynx-monitoring-local"})
}
func (s *Server) handleMetrics(w http.ResponseWriter, r *http.Request) {
	cfg := s.devnet.Config()
	summary := s.devnet.ExplorerSummary()
	resourceAnalytics := s.devnet.ResourceAnalytics()
	replication := s.devnet.NodeIdentity().Replication
	labels := fmt.Sprintf(`network="%s",chain_id="%d",native_symbol="%s"`, prometheusLabel(cfg.Slug), cfg.ChainID, prometheusLabel(cfg.NativeCurrencySymbol))
	persistenceError := 0
	if summary.PersistenceError != "" {
		persistenceError = 1
	}
	w.Header().Set("Content-Type", "text/plain; version=0.0.4; charset=utf-8")
	_, _ = fmt.Fprint(w, "# HELP ynx_chain_height Latest indexed YNX Chain block height.\n")
	_, _ = fmt.Fprint(w, "# TYPE ynx_chain_height gauge\n")
	_, _ = fmt.Fprintf(w, "ynx_chain_height{%s} %d\n", labels, summary.Height)
	_, _ = fmt.Fprint(w, "# HELP ynx_chain_transactions_total Total transactions known to the local node.\n")
	_, _ = fmt.Fprint(w, "# TYPE ynx_chain_transactions_total counter\n")
	_, _ = fmt.Fprintf(w, "ynx_chain_transactions_total{%s} %d\n", labels, summary.TotalTransactions)
	_, _ = fmt.Fprint(w, "# HELP ynx_chain_validators Active validator records known to the local node.\n")
	_, _ = fmt.Fprint(w, "# TYPE ynx_chain_validators gauge\n")
	_, _ = fmt.Fprintf(w, "ynx_chain_validators{%s} %d\n", labels, summary.ValidatorCount)
	_, _ = fmt.Fprint(w, "# HELP ynx_chain_pending_transactions Pending transaction count.\n")
	_, _ = fmt.Fprint(w, "# TYPE ynx_chain_pending_transactions gauge\n")
	_, _ = fmt.Fprintf(w, "ynx_chain_pending_transactions{%s} %d\n", labels, summary.PendingTxCount)
	_, _ = fmt.Fprint(w, "# HELP ynx_chain_known_accounts Known account count.\n")
	_, _ = fmt.Fprint(w, "# TYPE ynx_chain_known_accounts gauge\n")
	_, _ = fmt.Fprintf(w, "ynx_chain_known_accounts{%s} %d\n", labels, summary.KnownAccounts)
	_, _ = fmt.Fprint(w, "# HELP ynx_chain_pay_intents_total Pay intents recorded by the local node.\n")
	_, _ = fmt.Fprint(w, "# TYPE ynx_chain_pay_intents_total counter\n")
	_, _ = fmt.Fprintf(w, "ynx_chain_pay_intents_total{%s} %d\n", labels, summary.PayIntentCount)
	_, _ = fmt.Fprint(w, "# HELP ynx_chain_trust_evidence_total Trust evidence packets recorded by the local node.\n")
	_, _ = fmt.Fprint(w, "# TYPE ynx_chain_trust_evidence_total counter\n")
	_, _ = fmt.Fprintf(w, "ynx_chain_trust_evidence_total{%s} %d\n", labels, summary.TrustEvidenceCount)
	_, _ = fmt.Fprint(w, "# HELP ynx_chain_contracts_total Contracts recorded by the local node.\n")
	_, _ = fmt.Fprint(w, "# TYPE ynx_chain_contracts_total counter\n")
	_, _ = fmt.Fprintf(w, "ynx_chain_contracts_total{%s} %d\n", labels, summary.ContractCount)
	_, _ = fmt.Fprint(w, "# HELP ynx_chain_persistence_error Whether the node reports a persistence error.\n")
	_, _ = fmt.Fprint(w, "# TYPE ynx_chain_persistence_error gauge\n")
	_, _ = fmt.Fprintf(w, "ynx_chain_persistence_error{%s} %d\n", labels, persistenceError)
	replicationConfigured := boolMetric(replication.Configured)
	replicationCatchingUp := boolMetric(replication.CatchingUp)
	replicationFresh := boolMetric(replication.Fresh)
	lastSuccessTimestamp := int64(0)
	if replication.LastSuccessAt != nil {
		lastSuccessTimestamp = replication.LastSuccessAt.Unix()
	}
	_, _ = fmt.Fprint(w, "# HELP ynx_chain_replication_configured Whether authoritative follower replication is configured on this node.\n")
	_, _ = fmt.Fprint(w, "# TYPE ynx_chain_replication_configured gauge\n")
	_, _ = fmt.Fprintf(w, "ynx_chain_replication_configured{%s} %d\n", labels, replicationConfigured)
	_, _ = fmt.Fprint(w, "# HELP ynx_chain_replication_status_info Current bounded authoritative replication lifecycle state.\n")
	_, _ = fmt.Fprint(w, "# TYPE ynx_chain_replication_status_info gauge\n")
	_, _ = fmt.Fprintf(w, "ynx_chain_replication_status_info{%s,status=\"%s\"} 1\n", labels, prometheusLabel(replication.Status))
	_, _ = fmt.Fprint(w, "# HELP ynx_chain_replication_catching_up Whether this follower is awaiting fresh exact source convergence.\n")
	_, _ = fmt.Fprint(w, "# TYPE ynx_chain_replication_catching_up gauge\n")
	_, _ = fmt.Fprintf(w, "ynx_chain_replication_catching_up{%s} %d\n", labels, replicationCatchingUp)
	_, _ = fmt.Fprint(w, "# HELP ynx_chain_replication_fresh Whether the latest authenticated replication success is fresh.\n")
	_, _ = fmt.Fprint(w, "# TYPE ynx_chain_replication_fresh gauge\n")
	_, _ = fmt.Fprintf(w, "ynx_chain_replication_fresh{%s} %d\n", labels, replicationFresh)
	_, _ = fmt.Fprint(w, "# HELP ynx_chain_replication_lag_blocks Authenticated source height minus local follower height.\n")
	_, _ = fmt.Fprint(w, "# TYPE ynx_chain_replication_lag_blocks gauge\n")
	_, _ = fmt.Fprintf(w, "ynx_chain_replication_lag_blocks{%s} %d\n", labels, replication.LagBlocks)
	_, _ = fmt.Fprint(w, "# HELP ynx_chain_replication_attempts_total Replication attempts since process start.\n")
	_, _ = fmt.Fprint(w, "# TYPE ynx_chain_replication_attempts_total counter\n")
	_, _ = fmt.Fprintf(w, "ynx_chain_replication_attempts_total{%s} %d\n", labels, replication.Attempts)
	_, _ = fmt.Fprint(w, "# HELP ynx_chain_replication_successes_total Successful authenticated replication applications since process start.\n")
	_, _ = fmt.Fprint(w, "# TYPE ynx_chain_replication_successes_total counter\n")
	_, _ = fmt.Fprintf(w, "ynx_chain_replication_successes_total{%s} %d\n", labels, replication.Successes)
	_, _ = fmt.Fprint(w, "# HELP ynx_chain_replication_failures_total Failed replication attempts since process start.\n")
	_, _ = fmt.Fprint(w, "# TYPE ynx_chain_replication_failures_total counter\n")
	_, _ = fmt.Fprintf(w, "ynx_chain_replication_failures_total{%s} %d\n", labels, replication.Failures)
	_, _ = fmt.Fprint(w, "# HELP ynx_chain_replication_consecutive_failures Current consecutive replication failure count.\n")
	_, _ = fmt.Fprint(w, "# TYPE ynx_chain_replication_consecutive_failures gauge\n")
	_, _ = fmt.Fprintf(w, "ynx_chain_replication_consecutive_failures{%s} %d\n", labels, replication.ConsecutiveFailures)
	_, _ = fmt.Fprint(w, "# HELP ynx_chain_replication_last_success_timestamp_seconds Unix time of the latest authenticated replication success, or zero before success.\n")
	_, _ = fmt.Fprint(w, "# TYPE ynx_chain_replication_last_success_timestamp_seconds gauge\n")
	_, _ = fmt.Fprintf(w, "ynx_chain_replication_last_success_timestamp_seconds{%s} %d\n", labels, lastSuccessTimestamp)
	_, _ = fmt.Fprint(w, "# HELP ynx_resource_delegated_ynxt Total YNXT delegated into resource capacity.\n")
	_, _ = fmt.Fprint(w, "# TYPE ynx_resource_delegated_ynxt gauge\n")
	_, _ = fmt.Fprintf(w, "ynx_resource_delegated_ynxt{%s} %d\n", labels, resourceAnalytics.DelegatedYNXT)
	_, _ = fmt.Fprint(w, "# HELP ynx_resource_rental_volume_ynxt Total YNXT paid for resource rentals.\n")
	_, _ = fmt.Fprint(w, "# TYPE ynx_resource_rental_volume_ynxt counter\n")
	_, _ = fmt.Fprintf(w, "ynx_resource_rental_volume_ynxt{%s} %d\n", labels, resourceAnalytics.RentalVolumeYNXT)
	_, _ = fmt.Fprint(w, "# HELP ynx_resource_provider_income_ynxt Total YNXT income paid to resource providers.\n")
	_, _ = fmt.Fprint(w, "# TYPE ynx_resource_provider_income_ynxt counter\n")
	_, _ = fmt.Fprintf(w, "ynx_resource_provider_income_ynxt{%s} %d\n", labels, resourceAnalytics.ProviderIncomeYNXT)
	_, _ = fmt.Fprint(w, "# HELP ynx_resource_protocol_fee_ynxt Total YNXT protocol fee from resource rentals.\n")
	_, _ = fmt.Fprint(w, "# TYPE ynx_resource_protocol_fee_ynxt counter\n")
	_, _ = fmt.Fprintf(w, "ynx_resource_protocol_fee_ynxt{%s} %d\n", labels, resourceAnalytics.ProtocolFeeYNXT)
}

type rpcRequest struct {
	JSONRPC string `json:"jsonrpc"`
	ID      any    `json:"id"`
	Method  string `json:"method"`
	Params  []any  `json:"params"`
}

// rpcWireRequest keeps the incoming ID token out of the float64 params decoder.
type rpcWireRequest struct {
	rpcRequest
	ID json.RawMessage `json:"id"`
}

type rpcResponse struct {
	JSONRPC string
	ID      any
	Result  any
	Error   any
}

const (
	maxRPCBatchSize = 100
	maxRPCBodyBytes = 1 << 20
)

func (r rpcResponse) MarshalJSON() ([]byte, error) {
	return json.Marshal(r.wireValue())
}

func (r rpcResponse) wireValue() any {
	if r.Error != nil {
		return struct {
			JSONRPC string `json:"jsonrpc"`
			ID      any    `json:"id"`
			Error   any    `json:"error"`
		}{JSONRPC: r.JSONRPC, ID: r.ID, Error: r.Error}
	}
	return struct {
		JSONRPC string `json:"jsonrpc"`
		ID      any    `json:"id"`
		Result  any    `json:"result"`
	}{JSONRPC: r.JSONRPC, ID: r.ID, Result: r.Result}
}

func (s *Server) handleEVM(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "EVM JSON-RPC requires POST")
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, maxRPCBodyBytes)
	defer r.Body.Close()
	var payload json.RawMessage
	decoder := json.NewDecoder(r.Body)
	if err := decoder.Decode(&payload); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON: "+err.Error())
		return
	}
	trimmed := bytes.TrimSpace(payload)
	if len(trimmed) == 0 {
		writeError(w, http.StatusBadRequest, "invalid JSON-RPC request")
		return
	}
	if trimmed[0] == '[' {
		var requests []rpcWireRequest
		if err := json.Unmarshal(trimmed, &requests); err != nil {
			writeError(w, http.StatusBadRequest, "invalid JSON-RPC batch: "+err.Error())
			return
		}
		if len(requests) == 0 || len(requests) > maxRPCBatchSize {
			writeError(w, http.StatusBadRequest, fmt.Sprintf("JSON-RPC batch must contain 1..%d requests", maxRPCBatchSize))
			return
		}
		responses := make([]any, len(requests))
		for i, req := range requests {
			responses[i] = s.rpcWireResponse(req).wireValue()
		}
		writeJSON(w, http.StatusOK, responses)
		return
	}
	var req rpcWireRequest
	if err := json.Unmarshal(trimmed, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON-RPC request: "+err.Error())
		return
	}
	writeJSON(w, http.StatusOK, s.rpcWireResponse(req).wireValue())
}

func (s *Server) rpcWireResponse(req rpcWireRequest) rpcResponse {
	if len(req.ID) != 0 {
		// The decoder has already parsed the JSON token. IDs may be strings, numbers, or null.
		switch req.ID[0] {
		case '[', '{', 't', 'f':
			return rpcResponse{
				JSONRPC: "2.0",
				Error:   map[string]any{"code": -32600, "message": "JSON-RPC id must be a string, number, or null"},
			}
		}
		req.rpcRequest.ID = req.ID
	}
	return s.rpcResponse(req.rpcRequest)
}

func (s *Server) rpcResponse(req rpcRequest) rpcResponse {
	result, err := s.evmResult(req.Method, req.Params)
	resp := rpcResponse{JSONRPC: "2.0", ID: req.ID}
	if err != nil {
		code := -32603
		var data any
		if rpcErr, ok := err.(*rpcMethodError); ok {
			code = rpcErr.code
			data = rpcErr.data
		} else if req.Method == "eth_call" {
			var revert *chain.IDEStaticRevertError
			if errors.As(err, &revert) {
				data = revert.Data
			}
		}
		rpcError := map[string]any{"code": code, "message": err.Error()}
		if data != nil {
			rpcError["data"] = data
		}
		resp.Error = rpcError
	} else {
		resp.Result = result
	}
	return resp
}

func (s *Server) evmResult(method string, params []any) (any, error) {
	// These identifiers are fixed by the network config captured at server
	// construction. Keep them available while replicated state owns Devnet's
	// write lock; even checking the native-transfer flag would wait on it.
	switch method {
	case "eth_chainId":
		if len(params) != 0 {
			return nil, rpcInvalidParams("eth_chainId accepts no parameters")
		}
		return hexQuantity(uint64(s.networkConfig.ChainID)), nil
	case "net_version":
		if len(params) != 0 {
			return nil, rpcInvalidParams("net_version accepts no parameters")
		}
		return fmt.Sprint(s.networkConfig.ChainID), nil
	}
	// The Faucet probes this static, chain-bound capability before admitting a
	// request. Serve it without taking the Devnet state lock: authoritative
	// snapshot persistence can hold that lock while serializing long public
	// history, but the capability only depends on immutable Server config.
	if method == "ynx_getFaucetModel" {
		return s.faucetModel(params)
	}
	// The local contract registry exposes the same deployed code in the latest
	// and pending views. Code discovery does not depend on native transfer admission.
	if method == "eth_getCode" && !s.networkConfig.IsPublicNet {
		if len(params) < 1 || len(params) > 2 {
			return nil, rpcInvalidParams("eth_getCode requires an address and optional latest/pending tag")
		}
		// Preserve Ethereum address validation for addresses other than YNX aliases.
		target, _ := params[0].(string)
		target = strings.TrimSpace(target)
		var address string
		var err error
		if isIDENativeAddress(target) {
			address, err = accountaddress.Decode(target)
		} else {
			if digits, upperPrefix := strings.CutPrefix(target, "0X"); upperPrefix {
				target = "0x" + digits
			}
			address, err = ethereumAddress(target)
		}
		if err != nil {
			return nil, rpcInvalidParams(err.Error())
		}
		if len(params) == 2 && params[1] != "latest" && params[1] != "pending" {
			return nil, rpcInvalidParams("only latest/pending state is supported")
		}
		code, err := s.devnet.IDEContractCode(address)
		if err != nil {
			return nil, rpcUnsupported(err.Error())
		}
		return code, nil
	}
	// The native adapter does not handle contract previews.
	if method != "eth_call" && (method == "ynx_getFeeModel" || s.devnet.EthereumNativeTransfersEnabled()) {
		if result, handled, err := s.ethereumNativeResult(method, params); handled {
			return result, err
		}
	}
	return s.legacyEVMResult(method, params)
}

func (s *Server) legacyEVMResult(method string, params []any) (any, error) {
	switch method {
	case "eth_blockNumber":
		if len(params) != 0 {
			return nil, rpcInvalidParams("eth_blockNumber accepts no parameters")
		}
		return hexQuantity(s.devnet.LatestHeight()), nil
	case "eth_getBalance", "eth_getTransactionCount":
		if len(params) < 1 || len(params) > 2 {
			return nil, rpcInvalidParams(method + " requires an address and optional latest/pending block tag")
		}
		addr, ok := params[0].(string)
		if !ok || !accountaddress.IsCanonical(addr) {
			return nil, rpcInvalidParams(method + " requires a canonical lowercase EVM address")
		}
		if len(params) == 2 && params[1] != "latest" && params[1] != "pending" {
			return nil, rpcInvalidParams(method + " currently supports only latest or pending state")
		}
		acct, ok := s.devnet.Account(addr)
		if !ok {
			return "0x0", nil
		}
		if method == "eth_getTransactionCount" {
			return hexQuantity(acct.Nonce), nil
		}
		return hexQuantity(uint64(acct.Balance)), nil
	case "eth_getTransactionByBlockNumberAndIndex", "eth_getTransactionByBlockHashAndIndex":
		return s.evmTransactionByBlockIndex(method, params)
	case "eth_getBlockTransactionCountByNumber", "eth_getBlockTransactionCountByHash":
		return s.evmBlockTransactionCount(method, params)
	case "eth_getBlockByNumber", "eth_getBlockByHash":
		lookup, full, err := parseEVMBlockLookup(method, params)
		if err != nil {
			return nil, err
		}
		if !full {
			block, hashes, found := lookup.transactionHashes(s.devnet)
			if !found {
				return nil, nil
			}
			count := len(hashes)
			return evmBlockProjection(block, hashes, count, hexQuantity(uint64(count)*21_000), "0x1c9c380"), nil
		}
		block, found := lookup.block(s.devnet)
		if !found {
			return nil, nil
		}
		return evmBlock(block), nil
	case "eth_getTransactionByHash":
		hash, err := rpcTransactionHash(params)
		if err != nil {
			return nil, err
		}
		tx, _, ok := s.devnet.TransactionFieldsWithIndex(hash)
		if !ok {
			return nil, nil
		}
		return evmTx(tx), nil
	case "ynx_getFaucetModel":
		return s.faucetModel(params)
	case "ynx_getDurabilityModel":
		if len(params) != 0 {
			return nil, rpcInvalidParams("ynx_getDurabilityModel accepts no parameters")
		}
		return durabilityModel(), nil
	case "ynx_getTransactionDurability":
		return s.transactionDurabilityResult(params)
	case "eth_getTransactionReceipt":
		return s.transactionReceiptResult(params, false)
	case "eth_sendRawTransaction":
		if len(params) != 1 {
			return nil, rpcInvalidParams("eth_sendRawTransaction requires one signed transaction data value")
		}
		payload, err := decodeRPCData(fmt.Sprint(params[0]), consensus.MaxSignedTransactionSize)
		if err != nil {
			return nil, rpcInvalidParams(err.Error())
		}
		tx, _, err := s.submitSignedTransaction(payload)
		if err != nil {
			return nil, rpcBroadcastFailure(tx, err)
		}
		return tx.Hash, nil
	case "eth_sendTransaction":
		if s.networkConfig.IsPublicNet {
			return nil, rpcMethodNotFound("node does not hold signing keys; use eth_sendRawTransaction with a supported signed transaction")
		}
		if len(params) == 0 {
			return nil, rpcInvalidParams("transaction object is required")
		}
		call, ok := params[0].(map[string]any)
		if !ok {
			return nil, rpcInvalidParams("transaction parameter must be an object")
		}
		from := strings.TrimSpace(fmt.Sprint(call["from"]))
		to := strings.TrimSpace(fmt.Sprint(call["to"]))
		data := strings.TrimSpace(fmt.Sprint(call["data"]))
		if from == "" || to == "" || data == "" || data == "<nil>" {
			return nil, rpcInvalidParams("from, to, and data are required")
		}
		_, tx, err := s.devnet.ExecuteContract(from, to, data)
		if err != nil {
			return nil, rpcTransactionRejected(err.Error())
		}
		s.devnet.ProduceBlock()
		return tx.Hash, nil
	case "eth_estimateGas":
		return "0x5208", nil
	case "eth_call":
		if len(params) == 0 {
			return nil, rpcInvalidParams("eth_call requires a call object")
		}
		call, ok := params[0].(map[string]any)
		if !ok {
			return nil, rpcInvalidParams("eth_call requires a call object")
		}
		if len(params) > 2 {
			return nil, rpcInvalidParams("eth_call accepts a call object and optional latest block tag")
		}
		if len(params) == 2 {
			tag, _ := params[1].(string)
			if tag != "latest" {
				return nil, rpcInvalidParams("eth_call supports only latest state")
			}
		}
		to, _ := call["to"].(string)
		to = strings.TrimSpace(to)
		if to == "" {
			return nil, rpcInvalidParams("eth_call to must be a non-empty string")
		}
		var data string
		if rawData := call["data"]; rawData != nil {
			data, ok = rawData.(string)
			if !ok {
				return nil, rpcInvalidParams("eth_call data must be a string")
			}
			data = strings.TrimSpace(data)
		}
		calldataChecked := false
		if rawInput, present := call["input"]; present {
			input, _ := rawInput.(string)
			input = strings.TrimSpace(input)
			if input == "" {
				return nil, rpcInvalidParams("eth_call input must be a non-empty string")
			}
			if data != "" && data != input {
				if !sameIDEHexCalldata(data, input) {
					return nil, rpcInvalidParams("eth_call data and input differ")
				}
				calldataChecked = true
			}
			data = input
		}
		if data == "" {
			return nil, rpcInvalidParams("eth_call requires data or input")
		}
		digits := stripIDECalldataPrefix(data)
		if !calldataChecked && !validIDECalldataDigits(digits) {
			return nil, rpcInvalidParams("eth_call calldata must be hex bytes including a 4-byte selector")
		}
		// A bare selector is still calldata, even if a function has that name.
		if len(digits) == len(data) {
			data = "0x" + data
		}
		// The local static interpreter always uses a zero call value.
		if rawValue, present := call["value"]; present {
			value, _ := rawValue.(string)
			if value != "0x0" {
				return nil, rpcInvalidParams("eth_call value must be omitted or 0x0")
			}
		}
		var caller [20]byte
		rawFrom, hasCaller := call["from"]
		if hasCaller {
			if s.networkConfig.IsPublicNet {
				return nil, rpcInvalidParams("eth_call from is supported only on the local devnet")
			}
			from, _ := rawFrom.(string)
			var ok bool
			caller, ok = parseIDECallAddress(from)
			if !ok {
				return nil, rpcInvalidParams("eth_call from must be a 20-byte hex address")
			}
		}
		if !s.networkConfig.IsPublicNet && isIDENativeAddress(to) {
			address, err := accountaddress.Decode(to)
			if err != nil {
				return nil, errors.New("contract not found")
			}
			to = address
		}
		if hasCaller {
			return s.devnet.CallContractABI(to, data, &caller)
		}
		return s.devnet.CallContractABI(to, data, nil)
	case "eth_getLogs":
		filter, err := parseEVMLogFilter(params, s.devnet.LatestHeight())
		if err != nil {
			return nil, rpcInvalidParams(err.Error())
		}
		if filter.blockHash != "" {
			logs, found := s.devnet.EVMLogsByBlockHash(filter.blockHash, filter.EVMLogFilter)
			if !found {
				return nil, &rpcMethodError{code: -32000, message: "Block not found.", data: filter.blockHash}
			}
			return evmLogs(logs), nil
		}
		return evmLogs(s.devnet.EVMLogs(filter.EVMLogFilter)), nil
	default:
		return nil, rpcMethodNotFound(fmt.Sprintf("method %s is not implemented by the local YNX devnet RPC", method))
	}
}

func (s *Server) faucetModel(params []any) (any, error) {
	if len(params) != 0 {
		return nil, rpcInvalidParams("ynx_getFaucetModel accepts no parameters")
	}
	return map[string]any{
		"version": chain.FaucetRequestVersion, "chainId": hexQuantity(uint64(s.networkConfig.ChainID)),
		"requestIdPattern":      "^[A-Za-z0-9_-]{32,128}$",
		"transactionHashScheme": "sha256-nul-domain-decimal-chain-id-request-id",
		"idempotencyScope":      "retained-chain-transaction-history", "legacyRequestSafeRetry": false,
		"consensusFinality": false, "durability": durabilityModel(),
		"authority": s.faucetAuthorityModel(),
		"batching":  map[string]any{"maxBatchSize": chain.MaxFaucetBatchSize, "maxQueuedRequests": faucetQueueCapacity, "collectionWindowMs": 25, "acceptance": "after-durable-shared-checkpoint", "statusPath": "/v1/native-transactions/{hash}"},
	}, nil
}

func (s *Server) evmBlockTransactionCount(method string, params []any) (any, error) {
	if len(params) != 1 {
		return nil, rpcInvalidParams(method + " requires one block identifier")
	}
	identifier, ok := params[0].(string)
	if !ok {
		return nil, rpcInvalidParams(method + " block identifier must be a string")
	}
	if method == "eth_getBlockTransactionCountByHash" {
		if !isCanonicalData(identifier, 32) {
			return nil, rpcInvalidParams(method + " requires a 32-byte block hash")
		}
		count, found := s.devnet.BlockTransactionCountByHash(identifier)
		if !found {
			return nil, nil
		}
		return hexQuantity(count), nil
	}

	if identifier == "latest" {
		return hexQuantity(s.devnet.LatestBlockTransactionCount()), nil
	}
	height, selected, err := evmTransactionBlockHeight(method, identifier)
	if err != nil || !selected {
		return nil, err
	}
	count, found := s.devnet.BlockTransactionCountByHeight(height)
	if !found {
		return nil, nil
	}
	return hexQuantity(count), nil
}

func evmTransactionBlockHeight(method, identifier string) (uint64, bool, error) {
	switch identifier {
	case "earliest":
		return 0, true, nil
	case "pending":
		return 0, false, nil
	case "safe", "finalized":
		return 0, false, &rpcMethodError{code: -39001, message: "Unknown block"}
	default:
		height, err := parseCanonicalQuantity(identifier)
		if err != nil {
			return 0, false, rpcInvalidParams(method + " requires a block tag or a canonical quantity")
		}
		return height, true, nil
	}
}

func (s *Server) evmTransactionByBlockIndex(method string, params []any) (any, error) {
	if len(params) != 2 {
		return nil, rpcInvalidParams(method + " requires a block identifier and transaction index")
	}
	identifier, ok := params[0].(string)
	if !ok {
		return nil, rpcInvalidParams(method + " block identifier must be a string")
	}
	indexText, ok := params[1].(string)
	if !ok {
		return nil, rpcInvalidParams(method + " transaction index must be a string")
	}
	index, err := parseCanonicalQuantity(indexText)
	if err != nil {
		return nil, rpcInvalidParams(method + " transaction index must be a canonical quantity")
	}

	var tx chain.Transaction
	var found bool
	switch {
	case method == "eth_getTransactionByBlockHashAndIndex":
		if !isCanonicalData(identifier, 32) {
			return nil, rpcInvalidParams(method + " requires a 32-byte block hash")
		}
		tx, found = s.devnet.BlockTransactionFieldsAtHash(identifier, index)
	case identifier == "latest":
		tx, found = s.devnet.LatestBlockTransactionFieldsAt(index)
	default:
		height, selected, err := evmTransactionBlockHeight(method, identifier)
		if err != nil || !selected {
			return nil, err
		}
		tx, found = s.devnet.BlockTransactionFieldsAtHeight(height, index)
	}
	if !found {
		return nil, nil
	}
	if s.devnet.EthereumNativeTransfersEnabled() {
		return s.ethereumTransaction(tx, index)
	}
	result := evmTx(tx)
	result.TransactionIndex = hexQuantity(index)
	return result, nil
}

type evmBlockLookup struct {
	height uint64
	hash   string
	latest bool
}

func parseEVMBlockLookup(method string, params []any) (evmBlockLookup, bool, error) {
	if method == "eth_getBlockByHash" {
		const invalidHash = "eth_getBlockByHash requires a 32-byte hash and full-transaction boolean"
		if len(params) != 2 {
			return evmBlockLookup{}, false, rpcInvalidParams(invalidHash)
		}
		hash, ok := params[0].(string)
		if !ok || !isCanonicalData(hash, 32) {
			return evmBlockLookup{}, false, rpcInvalidParams(invalidHash)
		}
		full, ok := params[1].(bool)
		if !ok {
			return evmBlockLookup{}, false, rpcInvalidParams("eth_getBlockByHash full-transaction parameter must be boolean")
		}
		return evmBlockLookup{hash: hash}, full, nil
	}

	if len(params) != 2 {
		return evmBlockLookup{}, false, rpcInvalidParams("eth_getBlockByNumber requires a block tag and full-transaction boolean")
	}
	full, ok := params[1].(bool)
	if !ok {
		return evmBlockLookup{}, false, rpcInvalidParams("eth_getBlockByNumber full-transaction parameter must be boolean")
	}
	tag, ok := params[0].(string)
	if !ok {
		return evmBlockLookup{}, false, rpcInvalidParams("eth_getBlockByNumber block tag must be a string")
	}
	switch tag {
	case "latest", "pending":
		return evmBlockLookup{latest: true}, full, nil
	case "earliest":
		return evmBlockLookup{}, full, nil
	default:
		height, err := parseCanonicalQuantity(tag)
		if err != nil {
			return evmBlockLookup{}, false, rpcInvalidParams("eth_getBlockByNumber requires latest, pending, earliest, or a canonical quantity")
		}
		return evmBlockLookup{height: height}, full, nil
	}
}

func (lookup evmBlockLookup) block(devnet *chain.Devnet) (chain.Block, bool) {
	switch {
	case lookup.latest:
		return devnet.LatestBlock(), true
	case lookup.hash != "":
		return devnet.BlockByHash(lookup.hash)
	default:
		return devnet.BlockByHeight(lookup.height)
	}
}

func (lookup evmBlockLookup) transactionHashes(devnet *chain.Devnet) (chain.Block, []string, bool) {
	switch {
	case lookup.latest:
		block, hashes := devnet.LatestBlockTransactionHashes()
		return block, hashes, true
	case lookup.hash != "":
		return devnet.BlockTransactionHashesByHash(lookup.hash)
	default:
		return devnet.BlockTransactionHashesByHeight(lookup.height)
	}
}

func evmBlock(block chain.Block) map[string]any {
	count := len(block.Transactions)
	transactions := make([]evmTransactionResponse, count)
	location := newEVMBlockLocation(block)
	for i, tx := range block.Transactions {
		transactions[i] = evmTxWithValueAndGas(tx, hexQuantity(uint64(tx.Amount)), "0x5208", "0x1", &location)
	}
	return evmBlockProjection(block, transactions, count, hexQuantity(uint64(count)*21_000), "0x1c9c380")
}

const evmZeroHash = "0x0000000000000000000000000000000000000000000000000000000000000000"

func evmBlockProjection(block chain.Block, transactions any, transactionCount int, gasUsed, gasLimit string) map[string]any {
	return map[string]any{
		"number": hexQuantity(block.Height), "hash": evmHash(block.Hash), "parentHash": evmHash(block.ParentHash),
		"timestamp": hexQuantity(uint64(block.Time.Unix())), "transactions": transactions,
		"transactionsRoot": evmZeroHash, "stateRoot": evmZeroHash,
		"receiptsRoot": evmZeroHash, "miner": "0x0000000000000000000000000000000000000000",
		"gasUsed": gasUsed, "gasLimit": gasLimit,
		"transactionCount": transactionCount,
	}
}

type evmTransactionResponse struct {
	BlockHash              any                       `json:"blockHash"`
	BlockNumber            any                       `json:"blockNumber"`
	ChainID                string                    `json:"chainId,omitempty"`
	From                   string                    `json:"from"`
	Gas                    string                    `json:"gas"`
	GasPrice               string                    `json:"gasPrice"`
	Hash                   string                    `json:"hash"`
	Input                  string                    `json:"input"`
	Nonce                  string                    `json:"nonce"`
	R                      string                    `json:"r,omitempty"`
	S                      string                    `json:"s,omitempty"`
	To                     any                       `json:"to"`
	TransactionIndex       any                       `json:"transactionIndex,omitzero"`
	Type                   string                    `json:"type,omitempty"`
	V                      string                    `json:"v,omitempty"`
	Value                  string                    `json:"value"`
	YnxNativeTransaction   nativeTransactionMetadata `json:"ynxNativeTransaction"`
	YnxTransactionEncoding string                    `json:"ynxTransactionEncoding,omitempty"`
}

// evmBlockLocation holds the encoded location shared by rows that reference
// the enclosing block. Rows with other recorded locations use their own fields.
type evmBlockLocation struct {
	hash   string
	height uint64
	number any
	digest any
}

func newEVMBlockLocation(block chain.Block) evmBlockLocation {
	return evmBlockLocation{
		hash: block.Hash, height: block.Height,
		digest: evmHash(block.Hash), number: hexQuantity(block.Height),
	}
}

func evmTx(tx chain.Transaction) evmTransactionResponse {
	return evmTxWithValueAndGas(tx, hexQuantity(uint64(tx.Amount)), "0x5208", "0x1", nil)
}

// A nil interface omits the index in legacy responses. A typed nil emits null
// for a pending transaction in the Ethereum adapter.
func evmTxWithValueAndGas(tx chain.Transaction, value, gas, gasPrice string, location *evmBlockLocation) evmTransactionResponse {
	from, fromSystem := projectNativeEVMIdentity(tx.From)
	to, toSystem := projectNativeEVMRecipient(tx.To)
	native := nativeTransactionProjectionWithIdentities(tx, fromSystem, toSystem)
	result := evmTransactionResponse{
		Hash: tx.Hash, From: from, To: to,
		YnxNativeTransaction: native,
		Value:                value, Nonce: native.Nonce,
		Gas: gas, GasPrice: gasPrice, Input: "0x",
	}
	if tx.BlockNum != 0 && tx.BlockHash != "" {
		if location != nil && tx.BlockNum == location.height && tx.BlockHash == location.hash {
			result.BlockHash, result.BlockNumber = location.digest, location.number
		} else {
			result.BlockHash, result.BlockNumber = evmHash(tx.BlockHash), hexQuantity(tx.BlockNum)
		}
	}
	return result
}

func parseIDECallAddress(input string) ([20]byte, bool) {
	var address [20]byte
	input = strings.TrimSpace(input)
	if isIDENativeAddress(input) {
		normalized, err := accountaddress.Decode(input)
		if err != nil {
			return address, false
		}
		input = normalized
	}
	digits, prefixed := strings.CutPrefix(input, "0x")
	if !prefixed {
		digits, prefixed = strings.CutPrefix(input, "0X")
	}
	if !prefixed || len(digits) != hex.EncodedLen(len(address)) {
		return address, false
	}
	_, err := hex.Decode(address[:], []byte(digits))
	return address, err == nil
}

func stripIDECalldataPrefix(data string) string {
	if len(data) >= 2 && strings.EqualFold(data[:2], "0x") {
		return data[2:]
	}
	return data
}

// sameIDEHexCalldata compares byte-aligned hexadecimal calldata regardless of
// digit case or the optional prefix accepted by the local RPC.
func sameIDEHexCalldata(a, b string) bool {
	a, b = stripIDECalldataPrefix(a), stripIDECalldataPrefix(b)
	const selectorDigits = 2 * 4
	if len(a) != len(b) || len(a) < selectorDigits || len(a)%2 != 0 {
		return false
	}
	for i := range len(a) {
		digit := a[i] | 0x20
		if digit != b[i]|0x20 || (digit < '0' || digit > '9') && (digit < 'a' || digit > 'f') {
			return false
		}
	}
	return true
}

func validIDECalldataDigits(digits string) bool {
	const selectorDigits = 2 * 4
	if len(digits) < selectorDigits || len(digits)%2 != 0 {
		return false
	}
	for i := range len(digits) {
		digit := digits[i]
		lower := digit | 0x20
		if (digit < '0' || digit > '9') && (lower < 'a' || lower > 'f') {
			return false
		}
	}
	return true
}

type rpcMethodError struct {
	code    int
	message string
	data    any
}

func (e *rpcMethodError) Error() string { return e.message }

func rpcInvalidParams(message string) error  { return &rpcMethodError{code: -32602, message: message} }
func rpcMethodNotFound(message string) error { return &rpcMethodError{code: -32601, message: message} }
func rpcTransactionRejected(message string) error {
	return &rpcMethodError{code: -32003, message: message}
}

func writeUncertainMutation(w http.ResponseWriter, tx chain.Transaction, err error) bool {
	if !errors.Is(err, chain.ErrSnapshotDurabilityUncertain) {
		return false
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusServiceUnavailable, map[string]any{
		"error":  "transaction durability needs confirmation; retry the identical signed request and require a durable mined receipt",
		"status": "transaction_durability_uncertain", "transactionHash": tx.Hash, "durabilityVersion": chain.TransactionDurabilityVersion,
		"ynxDurability": transactionDurabilityRPC(tx.Hash, tx, chain.TransactionDurability{Status: "uncertain"}),
	})
	return true
}

func rpcBroadcastFailure(tx chain.Transaction, err error) error {
	if errors.Is(err, chain.ErrSnapshotDurabilityUncertain) {
		return &rpcMethodError{
			code:    -32002,
			message: "transaction durability needs confirmation; retry the identical signed transaction and require a durable mined receipt",
			data:    map[string]any{"status": "transaction_durability_uncertain", "transactionHash": tx.Hash, "durabilityVersion": chain.TransactionDurabilityVersion, "ynxDurability": transactionDurabilityRPC(tx.Hash, tx, chain.TransactionDurability{Status: "uncertain"})},
		}
	}
	return rpcTransactionRejected(err.Error())
}

func parseCanonicalQuantity(value string) (uint64, error) {
	if !strings.HasPrefix(value, "0x") || len(value) < 3 || (len(value) > 3 && value[2] == '0') {
		return 0, errors.New("quantity must be minimally encoded 0x-prefixed hex")
	}
	for _, character := range value[2:] {
		if !((character >= '0' && character <= '9') || (character >= 'a' && character <= 'f')) {
			return 0, errors.New("quantity must use lowercase hexadecimal digits")
		}
	}
	return strconv.ParseUint(value[2:], 16, 64)
}

func isCanonicalData(value string, byteLength int) bool {
	if len(value) != 2+byteLength*2 || !strings.HasPrefix(value, "0x") || value != strings.ToLower(value) {
		return false
	}
	_, err := hex.DecodeString(value[2:])
	return err == nil
}

func decodeRPCData(value string, maximumBytes int) ([]byte, error) {
	if !strings.HasPrefix(value, "0x") || len(value) <= 2 || len(value)%2 != 0 {
		return nil, errors.New("signed transaction data must be non-empty, 0x-prefixed, and byte-aligned")
	}
	if (len(value)-2)/2 > maximumBytes {
		return nil, errors.New("signed transaction data exceeds maximum size")
	}
	payload, err := hex.DecodeString(value[2:])
	if err != nil {
		return nil, errors.New("signed transaction data must be hexadecimal")
	}
	return payload, nil
}

func rpcTransactionHash(params []any) (string, error) {
	if len(params) == 1 {
		hash := fmt.Sprint(params[0])
		if isCanonicalData(hash, 32) {
			return hash, nil
		}
	}
	return "", rpcInvalidParams("eth_getTransactionByHash requires one 32-byte transaction hash")
}

func transactionIndex(devnet *chain.Devnet, tx chain.Transaction) uint64 {
	block, ok := devnet.BlockByHeight(tx.BlockNum)
	if !ok {
		return 0
	}
	for index, candidate := range block.Transactions {
		if candidate.Hash == tx.Hash {
			return uint64(index)
		}
	}
	return 0
}

func evmHash(value string) string {
	value = strings.ToLower(strings.TrimPrefix(strings.TrimSpace(value), "0x"))
	if len(value) != 64 {
		return evmZeroHash
	}
	return "0x" + value
}

type evmLogResponse struct {
	Address          string   `json:"address"`
	BlockHash        string   `json:"blockHash"`
	BlockNumber      string   `json:"blockNumber"`
	Data             string   `json:"data"`
	LogIndex         string   `json:"logIndex"`
	Removed          bool     `json:"removed"`
	Topics           []string `json:"topics"`
	TransactionHash  string   `json:"transactionHash"`
	TransactionIndex string   `json:"transactionIndex"`
}

func evmLogs(logs []chain.EVMLog) []evmLogResponse {
	out := make([]evmLogResponse, len(logs))
	var previousBlockNumber uint64
	var blockNumber string
	for i, log := range logs {
		if i == 0 || log.BlockNumber != previousBlockNumber {
			previousBlockNumber = log.BlockNumber
			blockNumber = hexQuantity(log.BlockNumber)
		}
		logIndex := hexQuantity(log.LogIndex)
		transactionIndex := logIndex
		if log.TransactionIndex != log.LogIndex {
			transactionIndex = hexQuantity(log.TransactionIndex)
		}
		out[i] = evmLogResponse{
			Address:          log.Address,
			BlockHash:        log.BlockHash,
			BlockNumber:      blockNumber,
			Data:             log.Data,
			LogIndex:         logIndex,
			Removed:          log.Removed,
			Topics:           log.Topics,
			TransactionHash:  log.TransactionHash,
			TransactionIndex: transactionIndex,
		}
	}
	return out
}
func hexQuantity(v uint64) string {
	var buffer [2 + 16]byte
	buffer[0], buffer[1] = '0', 'x'
	return string(strconv.AppendUint(buffer[:2], v, 16))
}

type evmLogQuery struct {
	chain.EVMLogFilter
	blockHash string
}

func parseEVMLogFilter(params []any, latestHeight uint64) (evmLogQuery, error) {
	if len(params) == 0 || params[0] == nil {
		return evmLogQuery{}, nil
	}
	raw, ok := params[0].(map[string]any)
	if !ok {
		return evmLogQuery{}, fmt.Errorf("eth_getLogs filter must be an object")
	}
	filter := evmLogQuery{}
	if value, present := raw["blockHash"]; present {
		hash, ok := value.(string)
		if !ok || !isCanonicalData(hash, 32) {
			return filter, fmt.Errorf("eth_getLogs blockHash must be a 32-byte hash")
		}
		_, hasFrom := raw["fromBlock"]
		_, hasTo := raw["toBlock"]
		if hasFrom || hasTo {
			return filter, fmt.Errorf("eth_getLogs blockHash cannot be combined with fromBlock or toBlock")
		}
		filter.blockHash = hash
	}
	if value, ok := raw["fromBlock"]; ok {
		height, err := parseBlockTag(value, latestHeight)
		if err != nil {
			return filter, err
		}
		filter.FromBlock = &height
	}
	if value, ok := raw["toBlock"]; ok {
		height, err := parseBlockTag(value, latestHeight)
		if err != nil {
			return filter, err
		}
		filter.ToBlock = &height
	}
	if value, ok := raw["address"]; ok && value != nil {
		switch typed := value.(type) {
		case string:
			if typed != "" {
				filter.Addresses = []string{typed}
			}
		case []any:
			for _, item := range typed {
				if address := strings.TrimSpace(fmt.Sprint(item)); address != "" && address != "<nil>" {
					filter.Addresses = append(filter.Addresses, address)
				}
			}
		default:
			return filter, fmt.Errorf("eth_getLogs address must be a string or array")
		}
	}
	if value, ok := raw["topics"]; ok && value != nil {
		topics, ok := value.([]any)
		if !ok {
			return filter, fmt.Errorf("eth_getLogs topics must be an array")
		}
		filter.Topics = make([][]string, 0, len(topics))
		for _, topic := range topics {
			switch typed := topic.(type) {
			case nil:
				filter.Topics = append(filter.Topics, nil)
			case string:
				filter.Topics = append(filter.Topics, []string{strings.ToLower(typed)})
			case []any:
				accepted := make([]string, 0, len(typed))
				for _, item := range typed {
					if item == nil {
						// A wildcard in an OR list matches any topic at this position.
						accepted = nil
						break
					}
					accepted = append(accepted, strings.ToLower(fmt.Sprint(item)))
				}
				filter.Topics = append(filter.Topics, accepted)
			default:
				return filter, fmt.Errorf("eth_getLogs topic entries must be strings, null, or arrays")
			}
		}
	}
	return filter, nil
}
func parseBlockTag(value any, latestHeight uint64) (uint64, error) {
	switch typed := value.(type) {
	case string:
		switch strings.ToLower(strings.TrimSpace(typed)) {
		case "", "latest", "safe", "finalized":
			return latestHeight, nil
		case "earliest":
			return 0, nil
		case "pending":
			return latestHeight + 1, nil
		}
		if strings.HasPrefix(typed, "0x") {
			height, err := strconv.ParseUint(strings.TrimPrefix(typed, "0x"), 16, 64)
			if err != nil {
				return 0, fmt.Errorf("invalid block tag")
			}
			return height, nil
		}
		height, err := strconv.ParseUint(typed, 10, 64)
		if err != nil {
			return 0, fmt.Errorf("invalid block tag")
		}
		return height, nil
	case float64:
		if typed < 0 {
			return 0, fmt.Errorf("invalid block tag")
		}
		return uint64(typed), nil
	default:
		return 0, fmt.Errorf("invalid block tag")
	}
}
func trim0x(v string) string {
	v = strings.TrimPrefix(v, "0x")
	if v == "" {
		return strings.Repeat("0", 64)
	}
	if _, err := hex.DecodeString(v); err != nil {
		return fmt.Sprintf("%064x", v)
	}
	return v
}

type compileResult struct {
	OK                               bool                            `json:"ok"`
	Name                             string                          `json:"name"`
	SourceHash                       string                          `json:"sourceHash,omitempty"`
	BytecodeHash                     string                          `json:"bytecodeHash,omitempty"`
	DeployedBytecodeHash             string                          `json:"deployedBytecodeHash,omitempty"`
	ArtifactHash                     string                          `json:"artifactHash,omitempty"`
	ArtifactKind                     string                          `json:"artifactKind,omitempty"`
	CompilerMode                     string                          `json:"compilerMode,omitempty"`
	CompilerConfigHash               string                          `json:"compilerConfigHash,omitempty"`
	Compiler                         chain.ContractCompilerConfig    `json:"compiler,omitempty"`
	CompilerArtifact                 *chain.ContractCompilerArtifact `json:"compilerArtifact,omitempty"`
	CompilerExecutionStatus          string                          `json:"compilerExecutionStatus,omitempty"`
	RuntimeMode                      string                          `json:"runtimeMode,omitempty"`
	VerifierMode                     string                          `json:"verifierMode,omitempty"`
	ReproducibleBuild                bool                            `json:"reproducibleBuild"`
	ReproducibilityStatus            string                          `json:"reproducibilityStatus,omitempty"`
	DeployedBytecodeComparisonStatus string                          `json:"deployedBytecodeComparisonStatus,omitempty"`
	ABI                              []chain.ContractABIEntry        `json:"abi,omitempty"`
	Events                           []chain.ContractEventABI        `json:"events,omitempty"`
	Functions                        []chain.ContractFunctionABI     `json:"functions,omitempty"`
	Limitations                      []string                        `json:"limitations,omitempty"`
	Warnings                         []string                        `json:"warnings,omitempty"`
	Errors                           []string                        `json:"errors,omitempty"`
	TruthfulNote                     string                          `json:"truthfulNote"`
}

type solidityDeclarations struct {
	firstContract        string
	firstNonContract     string
	multipleContracts    bool
	multipleNonContracts bool
	hasPragma            bool
	hasRequestedName     bool
	requestedAbstract    bool
	duplicateTarget      bool
	unbalancedBraces     bool
	unbalancedDelimiter  byte
	unterminatedToken    string
	missingBody          string
	duplicateDeclaration string
}

func solidityPreflightDeclarations(source, requestedName string, checkTarget bool) (declarations solidityDeclarations) {
	var previous string
	var abstractContract bool
	var braceDepth, headerParens int
	var delimiterBuffer [16]byte
	compileDelimiters := delimiterBuffer[:0]
	var pendingDeclaration string
	var pendingAbstract bool
	completedDeclarations := make(map[string]struct{})
	for {
		source = strings.TrimLeft(source, " \t\r\n")
		if source == "" {
			declarations.unbalancedBraces = declarations.unbalancedBraces || braceDepth != 0
			if checkTarget {
				if declarations.unbalancedDelimiter == 0 && len(compileDelimiters) != 0 {
					declarations.unbalancedDelimiter = compileDelimiters[len(compileDelimiters)-1]
				}
				declarations.missingBody = pendingDeclaration
			}
			return declarations
		}
		switch {
		case strings.HasPrefix(source, "//"):
			end := strings.IndexAny(source, "\r\n")
			if end < 0 {
				source = ""
				continue
			}
			source = source[end:]
			continue
		case strings.HasPrefix(source, "/*"):
			_, rest, found := strings.Cut(source[2:], "*/")
			if !found {
				declarations.unterminatedToken = "block comment"
				return declarations
			}
			source = rest
			continue
		case source[0] == '"' || source[0] == '\'':
			rest, closed := skipSolidityPreflightString(source)
			if !closed {
				declarations.unterminatedToken = "string"
				return declarations
			}
			source = rest
			previous, abstractContract = "", false
			continue
		case !solidityIdentifierByte(source[0]):
			token := source[0]
			if checkTarget && declarations.unbalancedDelimiter == 0 {
				switch token {
				case '(':
					compileDelimiters = append(compileDelimiters, ')')
				case '[':
					compileDelimiters = append(compileDelimiters, ']')
				case '{':
					compileDelimiters = append(compileDelimiters, '}')
				case ')', ']', '}':
					last := len(compileDelimiters) - 1
					if last < 0 {
						declarations.unbalancedDelimiter = token
					} else if expected := compileDelimiters[last]; expected != token {
						// Report a stray closer itself. If it closes an outer
						// delimiter early, report what should have closed first.
						declarations.unbalancedDelimiter = token
						if bytes.IndexByte(compileDelimiters[:last], token) >= 0 {
							declarations.unbalancedDelimiter = expected
						}
					} else {
						compileDelimiters = compileDelimiters[:last]
					}
				}
			}
			switch token {
			case '(':
				if braceDepth == 0 && pendingDeclaration != "" {
					headerParens++
				}
			case ')':
				if braceDepth == 0 && headerParens > 0 {
					headerParens--
				}
			case ';':
				if braceDepth == 0 && headerParens == 0 {
					if checkTarget && pendingDeclaration != "" {
						declarations.missingBody = pendingDeclaration
						return declarations
					}
					pendingDeclaration = ""
				}
			case '{':
				// An inheritance argument can contain braces inside parentheses.
				if braceDepth == 0 && headerParens == 0 && pendingDeclaration != "" {
					if checkTarget {
						if _, seen := completedDeclarations[pendingDeclaration]; seen && declarations.duplicateDeclaration == "" {
							declarations.duplicateDeclaration = pendingDeclaration
						}
						completedDeclarations[pendingDeclaration] = struct{}{}
					} else {
						if declarations.firstContract == "" {
							declarations.firstContract = pendingDeclaration
						}
						if pendingDeclaration == requestedName {
							if declarations.hasRequestedName {
								declarations.duplicateTarget = true
							} else {
								declarations.hasRequestedName = true
								declarations.requestedAbstract = pendingAbstract
							}
						}
					}
					pendingDeclaration = ""
				}
				braceDepth++
			case '}':
				if braceDepth > 0 {
					braceDepth--
				} else {
					declarations.unbalancedBraces = true
				}
			}
			source = source[1:]
			previous, abstractContract = "", false
			continue
		}

		end := 1
		for end < len(source) && solidityIdentifierByte(source[end]) {
			end++
		}
		word := source[:end]
		if braceDepth != 0 {
			source = source[end:]
			continue
		}
		if word[0] < '0' || word[0] > '9' {
			if headerParens == 0 && (previous == "contract" ||
				checkTarget && (previous == "interface" || previous == "library")) {
				if checkTarget && pendingDeclaration != "" {
					declarations.missingBody = pendingDeclaration
					return declarations
				}
				pendingDeclaration, pendingAbstract = word, abstractContract
			}
			switch previous {
			case "contract":
				if !checkTarget {
					break
				}
				if declarations.firstContract == "" {
					declarations.firstContract = word
				} else {
					declarations.multipleContracts = true
				}
				if word == requestedName {
					declarations.hasRequestedName = true
					declarations.requestedAbstract = abstractContract
				}
			case "interface", "library":
				if checkTarget {
					if declarations.firstNonContract == "" {
						declarations.firstNonContract = word
					} else {
						declarations.multipleNonContracts = true
					}
					declarations.hasRequestedName = declarations.hasRequestedName || word == requestedName
				}
			}
		}
		declarations.hasPragma = declarations.hasPragma || previous == "pragma" && word == "solidity"
		abstractContract = previous == "abstract" && word == "contract"
		previous, source = word, source[end:]
	}
}

func solidityIdentifierByte(c byte) bool {
	return c == '_' || c == '$' || 'a' <= c && c <= 'z' || 'A' <= c && c <= 'Z' || '0' <= c && c <= '9'
}

func skipSolidityPreflightString(source string) (string, bool) {
	quote := source[0]
	for i := 1; i < len(source); i++ {
		switch source[i] {
		case '\\':
			i++
		case quote:
			return source[i+1:], true
		}
	}
	return "", false
}

func preflightContract(name, source string, checkTarget bool) compileResult {
	result := compileResult{Name: name, TruthfulNote: "Local devnet deterministic source preflight and artifact analysis with pinned Solidity compiler configuration. Bytecode is analyzer metadata until production solc execution and remote verifier are wired."}
	trimmed := strings.TrimSpace(source)
	findUniqueName := checkTarget && name == ""
	declarations := solidityPreflightDeclarations(trimmed, name, checkTarget)
	inferredName, ambiguous := declarations.firstContract, declarations.multipleContracts
	if inferredName == "" && checkTarget {
		inferredName, ambiguous = declarations.firstNonContract, declarations.multipleNonContracts
	}
	switch {
	case trimmed == "":
		result.Errors = []string{"source is required"}
	case inferredName == "":
		result.Errors = []string{"source must contain a Solidity contract declaration"}
	case !checkTarget && name != "" && !declarations.hasRequestedName:
		result.Errors = []string{"source does not declare the requested contract " + name}
	case !checkTarget && declarations.duplicateTarget:
		result.Errors = []string{"source declares more than one contract named " + name}
	case !checkTarget && declarations.requestedAbstract:
		result.Errors = []string{"abstract contract " + name + " cannot be deployed"}
	case declarations.unterminatedToken != "":
		result.Errors = []string{"source has an unterminated Solidity " + declarations.unterminatedToken}
	case declarations.unbalancedBraces || declarations.unbalancedDelimiter == '}':
		result.Errors = []string{"source has unbalanced Solidity braces"}
	case declarations.unbalancedDelimiter == ')':
		result.Errors = []string{"source has unbalanced Solidity parentheses"}
	case declarations.unbalancedDelimiter == ']':
		result.Errors = []string{"source has unbalanced Solidity square brackets"}
	case declarations.missingBody != "":
		result.Errors = []string{"Solidity declaration " + declarations.missingBody + " requires a body"}
	case declarations.duplicateDeclaration != "":
		result.Errors = []string{"source declares more than one Solidity declaration named " + declarations.duplicateDeclaration}
	}
	if len(result.Errors) != 0 {
		result.Compiler = chain.SolidityCompilerConfig()
		return result
	}
	result.OK = true
	if !checkTarget {
		// Deployment assembles its artifact after checking the deployer.
		return result
	}
	if !declarations.hasPragma {
		result.Warnings = append(result.Warnings, "missing pragma solidity declaration")
	}
	if findUniqueName {
		switch {
		case !ambiguous:
			name, result.Name = inferredName, inferredName
		case declarations.firstContract != "":
			result.Warnings = append(result.Warnings, "source declares multiple contracts. Provide a contract name for a targeted artifact lookup.")
		default:
			result.Warnings = append(result.Warnings, "source declares multiple interfaces or libraries. Provide a name for a targeted artifact lookup.")
		}
	}
	artifact := chain.AnalyzeContractSource(name, source)
	result.SourceHash = artifact.SourceHash
	result.BytecodeHash = artifact.BytecodeHash
	result.DeployedBytecodeHash = artifact.DeployedBytecodeHash
	result.ArtifactHash = artifact.ArtifactHash
	result.ArtifactKind = artifact.ArtifactKind
	result.CompilerMode = artifact.CompilerMode
	result.CompilerConfigHash = artifact.CompilerConfigHash
	result.Compiler = artifact.Compiler
	result.CompilerArtifact = artifact.CompilerArtifact
	if result.CompilerArtifact != nil {
		result.TruthfulNote = "Local devnet source preflight matched bytecode from an existing pinned Solidity compiler artifact."
	} else if !findUniqueName && !declarations.hasRequestedName {
		result.Warnings = append(result.Warnings, "source does not declare the requested name "+name)
	}
	result.CompilerExecutionStatus = artifact.CompilerExecutionStatus
	result.RuntimeMode = artifact.RuntimeMode
	result.VerifierMode = artifact.VerifierMode
	result.ReproducibleBuild = artifact.ReproducibleBuild
	result.ReproducibilityStatus = artifact.ReproducibilityStatus
	result.DeployedBytecodeComparisonStatus = artifact.DeployedBytecodeComparisonStatus
	result.ABI = artifact.ABI
	result.Events = artifact.Events
	result.Functions = artifact.Functions
	result.Limitations = artifact.Limitations
	return result
}
func decodeJSON(w http.ResponseWriter, r *http.Request, dest any) bool {
	defer r.Body.Close()
	decoder := json.NewDecoder(r.Body)
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(dest); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON: "+err.Error())
		return false
	}
	return true
}
func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}
func writeError(w http.ResponseWriter, status int, message string) {
	writeJSON(w, status, map[string]any{"error": message})
}
func sanitizeSSE(value string) string {
	value = strings.ReplaceAll(value, "\n", " ")
	value = strings.ReplaceAll(value, "\r", " ")
	return value
}
func prometheusLabel(value string) string {
	value = strings.ReplaceAll(value, "\\", "\\\\")
	value = strings.ReplaceAll(value, "\n", "")
	value = strings.ReplaceAll(value, "\r", "")
	value = strings.ReplaceAll(value, `"`, `\"`)
	return value
}

func boolMetric(value bool) int {
	if value {
		return 1
	}
	return 0
}

func int64Query(r *http.Request, key string) (int64, error) {
	raw := r.URL.Query().Get(key)
	if raw == "" {
		return 0, nil
	}
	value, err := strconv.ParseInt(raw, 10, 64)
	if err != nil {
		return 0, fmt.Errorf("invalid %s", key)
	}
	return value, nil
}

func minimalEvidencePDF(packet chain.EvidencePacket) []byte {
	line := fmt.Sprintf("YNX Trust evidence packet %s subject %s json %s generated %s conclusion %s effectiveRiskBps %d assetEffect %s",
		packet.ID, packet.Subject, packet.JSONHash, packet.GeneratedAt.Format(time.RFC3339), packet.RiskSummary.Conclusion, packet.RiskSummary.EffectiveRiskWeightBps, packet.RiskSummary.AssetEffect)
	line = strings.NewReplacer("\\", "\\\\", "(", "\\(", ")", "\\)").Replace(line)
	stream := fmt.Sprintf("BT /F1 12 Tf 72 720 Td (%s) Tj ET", line)
	objects := []string{
		"1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n",
		"2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n",
		"3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >> endobj\n",
		"4 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\n",
		fmt.Sprintf("5 0 obj << /Length %d >> stream\n%s\nendstream endobj\n", len(stream), stream),
	}
	var buf bytes.Buffer
	buf.WriteString("%PDF-1.4\n")
	offsets := []int{0}
	for _, obj := range objects {
		offsets = append(offsets, buf.Len())
		buf.WriteString(obj)
	}
	xrefOffset := buf.Len()
	buf.WriteString(fmt.Sprintf("xref\n0 %d\n0000000000 65535 f \n", len(offsets)))
	for i := 1; i < len(offsets); i++ {
		buf.WriteString(fmt.Sprintf("%010d 00000 n \n", offsets[i]))
	}
	buf.WriteString(fmt.Sprintf("trailer << /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n", len(offsets), xrefOffset))
	return buf.Bytes()
}
