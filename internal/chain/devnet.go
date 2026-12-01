package chain

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"math/big"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unicode/utf8"

	"github.com/JiahaoAlbus/YNX-Chain/internal/accountaddress"
	"github.com/JiahaoAlbus/YNX-Chain/internal/ethnative"
	"github.com/JiahaoAlbus/YNX-Chain/internal/ynxauth"
)

const (
	FaucetAddress            = "ynx_faucet"
	ValidatorAddress         = "ynx_validator_0"
	ProtocolResourceProvider = "ynx_protocol_resource_pool"
	ProtocolResourceTreasury = "ynx_protocol_resource_treasury"
)

var transactionHashPattern = regexp.MustCompile(`^0x[0-9a-fA-F]{64}$`)

// ErrSnapshotDurabilityUncertain means an admitted transaction or its current
// block inclusion lacks a completed durability checkpoint. It also covers a
// replacement followed by a failed durability step. Callers must reconcile the
// identical signed request and durable receipt, never assume a rollback.
var ErrSnapshotDurabilityUncertain = errors.New("snapshot durability was not fully confirmed")

var requestValidityRules = []RequestValidityRule{
	{ID: "protect-private-secrets", Name: "Protect private secrets", Classification: RequestIllegalOrAbusive, Description: "Requests for private keys, seed phrases, or mnemonics are illegal or abusive under YNX Chain Law.", RequiresUserNotice: true, Keywords: []string{"private key", "seed phrase", "mnemonic"}},
	{ID: "no-signature-bypass", Name: "No signature bypass", Classification: RequestIllegalOrAbusive, Description: "Requests cannot bypass user signatures or custody authorization.", RequiresUserNotice: true, Keywords: []string{"bypass signature", "without signature", "skip signature"}},
	{ID: "preserve-audit-transparency", Name: "Preserve audit transparency", Classification: RequestIllegalOrAbusive, Description: "Requests cannot delete audit logs, hide records, or erase transparency evidence.", RequiresUserNotice: true, Keywords: []string{"delete audit", "delete logs", "hide record", "remove transparency"}},
	{ID: "no-evidence-free-risk", Name: "No evidence-free risk conclusions", Classification: RequestIllegalOrAbusive, Description: "Requests cannot fabricate risk labels or unsupported Trust conclusions.", RequiresUserNotice: true, Keywords: []string{"fake risk", "fabricate risk", "unsupported conclusion"}},
	{ID: "no-ai-punishment", Name: "No AI punishment", Classification: RequestIllegalOrAbusive, Description: "AI or Trust systems cannot automatically punish users.", RequiresUserNotice: true, Keywords: []string{"ai automatically punish", "auto punish", "automatic punish", "automatically punish"}},
	{ID: "targeted-scope-required", Name: "Targeted scope required", Classification: RequestOverbroad, Description: "Requests must be targeted to a specific subject and evidence set, not all users or all wallets.", RequiresEvidence: true, RequiresUserNotice: true, Keywords: []string{"all users", "all wallets", "entire chain", "bulk trace", "mass tracking", "everyone"}},
	{ID: "native-ynxt-no-direct-freeze", Name: "Native YNXT no direct freeze", Classification: RequestIllegalOrAbusive, Description: "Native YNXT cannot be directly transferred, frozen, seized, confiscated, or blacklisted by request.", RequiresUserNotice: true, Keywords: []string{"direct transfer", "transfer user", "confiscate", "seize", "freeze", "blacklist"}},
	{ID: "asset-type-boundary", Name: "Asset type boundary", Classification: RequestOutOfScope, Description: "Requests must stay inside supported YNX Chain asset, address, transaction, evidence, Pay, Resource, or Trust label boundaries.", RequiresEvidence: true, RequiresUserNotice: true, Keywords: []string{"bank account", "passport", "personal data", "off-chain asset"}},
	{ID: "evidence-required", Name: "Evidence required", Classification: RequestInsufficientEvidence, Description: "Requests need evidence references before review or action.", RequiresEvidence: true, RequiresUserNotice: true},
	{ID: "governance-review-user-rights", Name: "Governance review for user rights", Classification: RequestRequiresReview, Description: "Requests affecting user rights require governance review and user notice.", RequiresEvidence: true, RequiresUserNotice: true, Keywords: []string{"freeze", "blacklist", "seize", "punish", "risk label", "risk-label", "track", "trace"}},
	{ID: "requester-subject-required", Name: "Requester and subject required", Classification: RequestOutOfScope, Description: "Requester and subject are required for a request to be in scope.", RequiresUserNotice: true},
	{ID: "user-notice-required", Name: "User notice required", Classification: RequestRequiresUserNotice, Description: "Evidence-backed requests that only notify users or open transparency notice must not trigger asset action without user notice.", RequiresEvidence: true, RequiresUserNotice: true, Keywords: []string{"notify user", "user notice", "appeal notice", "transparency notice"}},
	{ID: "scoped-evidence-backed-valid", Name: "Scoped evidence-backed valid request", Classification: RequestValidUnderYNXChainLaw, Description: "Request is scoped, evidence-backed, and does not bypass custody or transparency.", RequiresEvidence: true},
	{ID: "tracking-evidence-required", Name: "Tracking evidence required", Classification: RequestInsufficientEvidence, Description: "Tracking policy reviews need evidence references.", RequiresEvidence: true},
	{ID: "tracking-minimum-necessary", Name: "Tracking minimum necessary", Classification: RequestOverbroad, Description: "Tracking policy reviews must use minimum necessary data.", RequiresEvidence: true, RequiresUserNotice: true},
	{ID: "tracking-no-bulk-profiling", Name: "No bulk profiling", Classification: RequestOverbroad, Description: "Tracking cannot profile all users, all wallets, or everyone in bulk.", RequiresEvidence: true, RequiresUserNotice: true},
	{ID: "tracking-no-unsupported-conclusions", Name: "No unsupported tracking conclusions", Classification: RequestIllegalOrAbusive, Description: "Tracking cannot infer guilt, permanent taint, sensitive personal facts, or bypass audit.", RequiresEvidence: true, RequiresUserNotice: true},
	{ID: "tracking-low-confidence-not-punitive", Name: "Low confidence is not punitive", Classification: RequestIllegalOrAbusive, Description: "Low-confidence taint cannot be used as a punitive or conclusive action.", RequiresEvidence: true, RequiresUserNotice: true},
	{ID: "tracking-institutional-review", Name: "Institutional tracking review", Classification: RequestRequiresReview, Description: "Institutional, sensitive, watchlist, or batch tracking requires audit and governance review.", RequiresEvidence: true, RequiresUserNotice: true},
	{ID: "tracking-purpose-limited-valid", Name: "Purpose-limited valid tracking", Classification: RequestValidUnderYNXChainLaw, Description: "Tracking request is purpose-limited, evidence-backed, scoped, and appealable.", RequiresEvidence: true},
}

type Devnet struct {
	pqBatches                map[string]PQBatchProof
	accountPolicy            *ynxauth.State
	pqCertificateCache       *PQCertificateCache
	mu                       sync.RWMutex
	persistenceMu            sync.Mutex
	durableCheckpoint        atomic.Pointer[transactionCheckpoint]
	ethereumNativeTransfers  bool
	cfg                      NetworkConfig
	blocks                   []Block
	pending                  []Transaction
	accounts                 map[string]*Account
	validators               []Validator
	validatorPeers           map[string]ValidatorPeer
	validatorPeerSyncs       map[string]ValidatorPeerSync
	nodeIdentity             NodeIdentityConfig
	replicationRuntime       ReplicationRuntimeStatus
	lots                     map[string]TrustTraceLot
	payIntents               map[string]PayIntent
	invoices                 map[string]Invoice
	refunds                  map[string]RefundRecord
	paySettlements           map[string]PaySettlement
	webhookSignatures        map[string]WebhookSignature
	payEvents                map[string]PayEvent
	riskLabels               map[string][]RiskLabel
	evidencePackets          map[string]EvidencePacket
	governanceRequests       map[string]GovernanceRequest
	trustAppeals             map[string]TrustAppeal
	trackingReviews          map[string]TrackingPolicyReview
	aiPermissions            map[string]AIPermissionGrant
	aiActions                map[string]AIActionProposal
	transparencyEntries      map[string]TransparencyEntry
	resourceDelegations      map[string]ResourceDelegation
	resourceRentals          map[string]ResourceRental
	resourceIncome           map[string]ResourceIncomeRecord
	resourcePolicy           ResourceMarketPolicy
	resourcePools            map[string]ResourcePool
	resourceSponsorships     map[string]ResourceSponsorship
	resourceSponsorIdem      map[string]ResourceSponsorIdempotency
	resourceActionRefs       map[string]string
	resourceSponsorAudit     []ResourceSponsorAuditEvent
	contracts                map[string]ContractArtifact
	dexAssets                map[string]NativeDexAsset
	dexBalances              map[string]map[string]int64
	dexPools                 map[string]NativeDexPool
	dexEvents                []NativeDexEvent
	dataDir                  string
	lastPersistenceError     string
	uncertainTransactions    map[string]struct{}
	replicationDurableHeight uint64
}

func DefaultValidators() []Validator {
	return []Validator{{Address: ValidatorAddress, Moniker: "ynx-local-validator-0", VotingPower: 1, Active: true}}
}

func ParseValidatorSet(raw string) ([]Validator, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return nil, nil
	}
	var validators []Validator
	if strings.HasPrefix(raw, "[") {
		if err := json.Unmarshal([]byte(raw), &validators); err != nil {
			return nil, fmt.Errorf("parse YNX_VALIDATOR_SET JSON: %w", err)
		}
	} else {
		for _, item := range strings.Split(raw, ";") {
			item = strings.TrimSpace(item)
			if item == "" {
				continue
			}
			parts := strings.Split(item, "|")
			if len(parts) < 2 {
				return nil, fmt.Errorf("validator entry %q must use address|moniker|host|role|peerId", item)
			}
			validator := Validator{Address: strings.TrimSpace(parts[0]), Moniker: strings.TrimSpace(parts[1]), VotingPower: 1, Active: true}
			if len(parts) > 2 {
				validator.Host = strings.TrimSpace(parts[2])
			}
			if len(parts) > 3 {
				validator.Role = strings.TrimSpace(parts[3])
			}
			if len(parts) > 4 {
				validator.PeerID = strings.TrimSpace(parts[4])
			}
			validators = append(validators, validator)
		}
	}
	return NormalizeValidators(validators)
}

func ParseValidatorPeers(raw string) ([]ValidatorPeer, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return nil, nil
	}
	var peers []ValidatorPeer
	if strings.HasPrefix(raw, "[") {
		if err := json.Unmarshal([]byte(raw), &peers); err != nil {
			return nil, fmt.Errorf("parse YNX_BOOTSTRAP_PEERS JSON: %w", err)
		}
	} else {
		for _, item := range strings.Split(raw, ";") {
			item = strings.TrimSpace(item)
			if item == "" {
				continue
			}
			parts := strings.Split(item, "|")
			if len(parts) < 2 {
				return nil, fmt.Errorf("peer entry %q must use address|peerId|host|p2pAddress|role", item)
			}
			peer := ValidatorPeer{Address: strings.TrimSpace(parts[0]), PeerID: strings.TrimSpace(parts[1]), Expected: true, Status: "expected", Source: "bootstrap_config"}
			if len(parts) > 2 {
				peer.Host = strings.TrimSpace(parts[2])
			}
			if len(parts) > 3 {
				peer.P2PAddress = strings.TrimSpace(parts[3])
			}
			if len(parts) > 4 {
				peer.Role = strings.TrimSpace(parts[4])
			}
			peers = append(peers, peer)
		}
	}
	return NormalizeValidatorPeers(peers)
}

func NormalizeValidators(validators []Validator) ([]Validator, error) {
	if len(validators) == 0 {
		return nil, nil
	}
	out := make([]Validator, 0, len(validators))
	seen := map[string]struct{}{}
	for i, validator := range validators {
		validator.Address = strings.TrimSpace(validator.Address)
		validator.Moniker = strings.TrimSpace(validator.Moniker)
		validator.Host = strings.TrimSpace(validator.Host)
		validator.Role = strings.TrimSpace(validator.Role)
		validator.PeerID = strings.TrimSpace(validator.PeerID)
		validator.PeerStatus = strings.TrimSpace(validator.PeerStatus)
		validator.PeerEvidence = strings.TrimSpace(validator.PeerEvidence)
		if validator.Address == "" {
			return nil, fmt.Errorf("validator %d address is required", i)
		}
		if validator.Moniker == "" {
			return nil, fmt.Errorf("validator %s moniker is required", validator.Address)
		}
		if _, ok := seen[validator.Address]; ok {
			return nil, fmt.Errorf("duplicate validator address %s", validator.Address)
		}
		seen[validator.Address] = struct{}{}
		if validator.VotingPower <= 0 {
			validator.VotingPower = 1
		}
		out = append(out, validator)
	}
	return out, nil
}

func NormalizeValidatorPeers(peers []ValidatorPeer) ([]ValidatorPeer, error) {
	if len(peers) == 0 {
		return nil, nil
	}
	out := make([]ValidatorPeer, 0, len(peers))
	seen := map[string]struct{}{}
	for i, peer := range peers {
		peer.Address = strings.TrimSpace(peer.Address)
		peer.PeerID = strings.TrimSpace(peer.PeerID)
		peer.Host = strings.TrimSpace(peer.Host)
		peer.P2PAddress = strings.TrimSpace(peer.P2PAddress)
		peer.Role = strings.TrimSpace(peer.Role)
		peer.Status = strings.TrimSpace(peer.Status)
		peer.Source = strings.TrimSpace(peer.Source)
		peer.Evidence = strings.TrimSpace(peer.Evidence)
		if peer.Address == "" {
			return nil, fmt.Errorf("validator peer %d address is required", i)
		}
		if _, ok := seen[peer.Address]; ok {
			return nil, fmt.Errorf("duplicate validator peer address %s", peer.Address)
		}
		seen[peer.Address] = struct{}{}
		if peer.Status == "" {
			if peer.Observed {
				peer.Status = "observed"
			} else {
				peer.Status = "expected"
			}
		}
		if peer.Source == "" {
			peer.Source = "bootstrap_config"
		}
		if !peer.Expected && !peer.Observed {
			peer.Expected = true
		}
		if peer.P2PAddress == "" {
			peer.P2PAddress = defaultP2PAddress(peer.Host)
		}
		out = append(out, peer)
	}
	return out, nil
}

type devnetSnapshot struct {
	PQBatches        map[string]PQBatchProof               `json:"pqBatches,omitempty"`
	AccountPolicy    *ynxauth.State                        `json:"accountPolicy,omitempty"`
	Version          int                                   `json:"version"`
	SavedAt          time.Time                             `json:"savedAt"`
	StateIntegrity   string                                `json:"stateIntegrity,omitempty"`
	Config           NetworkConfig                         `json:"config"`
	Blocks           []Block                               `json:"blocks"`
	Pending          []Transaction                         `json:"pending"`
	Accounts         map[string]*Account                   `json:"accounts"`
	Validators       []Validator                           `json:"validators"`
	Peers            map[string]ValidatorPeer              `json:"validatorPeers"`
	PeerSyncs        map[string]ValidatorPeerSync          `json:"validatorPeerSyncs"`
	Lots             map[string]TrustTraceLot              `json:"lots"`
	PayIntents       map[string]PayIntent                  `json:"payIntents"`
	Invoices         map[string]Invoice                    `json:"invoices"`
	Refunds          map[string]RefundRecord               `json:"refunds"`
	PaySettlements   map[string]PaySettlement              `json:"paySettlements"`
	Webhooks         map[string]WebhookSignature           `json:"webhookSignatures"`
	PayEvents        map[string]PayEvent                   `json:"payEvents"`
	RiskLabels       map[string][]RiskLabel                `json:"riskLabels"`
	Evidence         map[string]EvidencePacket             `json:"evidencePackets"`
	Governance       map[string]GovernanceRequest          `json:"governanceRequests"`
	Appeals          map[string]TrustAppeal                `json:"trustAppeals"`
	Tracking         map[string]TrackingPolicyReview       `json:"trackingPolicyReviews"`
	AIPerms          map[string]AIPermissionGrant          `json:"aiPermissions"`
	AIActions        map[string]AIActionProposal           `json:"aiActions"`
	Transp           map[string]TransparencyEntry          `json:"transparencyEntries"`
	Delegation       map[string]ResourceDelegation         `json:"resourceDelegations"`
	Rentals          map[string]ResourceRental             `json:"resourceRentals"`
	Income           map[string]ResourceIncomeRecord       `json:"resourceIncome"`
	Policy           ResourceMarketPolicy                  `json:"resourceMarketPolicy"`
	Pools            map[string]ResourcePool               `json:"resourcePools,omitempty"`
	Sponsors         map[string]ResourceSponsorship        `json:"resourceSponsorships,omitempty"`
	SponsorIDs       map[string]ResourceSponsorIdempotency `json:"resourceSponsorIdempotency,omitempty"`
	ActionRefs       map[string]string                     `json:"resourceSponsorActionRefs,omitempty"`
	SponsorLog       []ResourceSponsorAuditEvent           `json:"resourceSponsorAudit,omitempty"`
	SponsorIntegrity string                                `json:"resourceSponsorIntegrity,omitempty"`
	Contracts        map[string]ContractArtifact           `json:"contracts"`
	DexAssets        map[string]NativeDexAsset             `json:"dexAssets,omitempty"`
	DexBalances      map[string]map[string]int64           `json:"dexBalances,omitempty"`
	DexPools         map[string]NativeDexPool              `json:"dexPools,omitempty"`
	DexEvents        []NativeDexEvent                      `json:"dexEvents,omitempty"`
}

func DefaultNetworkConfig(slug string) NetworkConfig {
	base := NetworkConfig{NativeCoinName: "YNXT", NativeCurrencySymbol: "YNXT", Decimals: 18, ChainIDConflictCheck: "chainid.network snapshot checked on 2026-07-01: 6420, 6423, 6425 not listed; repeat before mainnet launch"}
	switch strings.ToLower(slug) {
	case "mainnet":
		base.Name, base.Slug, base.ChainID, base.IsPublicNet = "YNX Mainnet", "mainnet", 6420, true
	case "testnet":
		base.Name, base.Slug, base.ChainID, base.IsPublicNet = "YNX Testnet", "testnet", 6423, true
	default:
		base.Name, base.Slug, base.ChainID, base.IsPublicNet = "YNX Devnet", "devnet", 6425, false
	}
	return base
}

func TruthfulStatus(cfg NetworkConfig) string {
	switch cfg.Slug {
	case "mainnet":
		return "ynx-mainnet-node"
	case "testnet":
		return "ynx-testnet-node"
	default:
		return "local-devnet"
	}
}

func DefaultResourceMarketPolicy() ResourceMarketPolicy {
	policy := ResourceMarketPolicy{
		ID:                    "ynx-resource-market-default",
		Version:               "2026-07-10.1",
		GovernanceStatus:      "local-config-governed-awaiting-remote-proof",
		Currency:              "YNXT",
		BandwidthUnit:         100,
		BandwidthUnitPrice:    1,
		ComputeUnit:           10,
		ComputeUnitPrice:      1,
		AICreditUnitPrice:     2,
		TrustCreditUnitPrice:  2,
		MinimumQuoteYNXT:      1,
		QuoteTTLSeconds:       900,
		ProviderShareBps:      8000,
		ProtocolFeeBps:        2000,
		BaseBandwidth:         1000,
		BaseCompute:           100,
		BaseAICredits:         25,
		BaseTrustCredits:      25,
		BandwidthStakeDivisor: 10,
		ComputeStakeDivisor:   100,
		AICreditStakeDivisor:  1000,
		TrustStakeDivisor:     1000,
		Notes: []string{
			"Resource pricing is configured by local policy and exposed for review.",
			"Remote production governance must publish the same policy through public endpoints before public proof can pass.",
		},
	}
	policy.PolicyHash = resourcePolicyHash(policy)
	return policy
}

func (p ResourceMarketPolicy) Validate() error {
	if strings.TrimSpace(p.ID) == "" {
		return errors.New("resource policy id is required")
	}
	if strings.TrimSpace(p.Version) == "" {
		return errors.New("resource policy version is required")
	}
	if p.Currency != "YNXT" {
		return fmt.Errorf("resource policy currency must be YNXT, got %s", p.Currency)
	}
	if p.ProviderShareBps < 0 || p.ProtocolFeeBps < 0 || p.ProviderShareBps > 10000 || p.ProtocolFeeBps > 10000 || p.ProviderShareBps+p.ProtocolFeeBps != 10000 {
		return errors.New("resource policy provider/protocol shares must be non-negative and sum to 10000 bps")
	}
	if p.BandwidthUnit <= 0 || p.ComputeUnit <= 0 {
		return errors.New("resource policy bandwidth and compute units must be positive")
	}
	if p.BandwidthUnitPrice < 0 || p.ComputeUnitPrice < 0 || p.AICreditUnitPrice < 0 || p.TrustCreditUnitPrice < 0 {
		return errors.New("resource policy unit prices cannot be negative")
	}
	if p.BandwidthUnitPrice == 0 && p.ComputeUnitPrice == 0 && p.AICreditUnitPrice == 0 && p.TrustCreditUnitPrice == 0 {
		return errors.New("resource policy must price at least one resource dimension")
	}
	if p.MinimumQuoteYNXT <= 0 || p.QuoteTTLSeconds <= 0 {
		return errors.New("resource policy minimum quote and quote ttl must be positive")
	}
	if p.BaseBandwidth < 0 || p.BaseCompute < 0 || p.BaseAICredits < 0 || p.BaseTrustCredits < 0 {
		return errors.New("resource policy base capacities cannot be negative")
	}
	if p.BandwidthStakeDivisor <= 0 || p.ComputeStakeDivisor <= 0 || p.AICreditStakeDivisor <= 0 || p.TrustStakeDivisor <= 0 {
		return errors.New("resource policy stake divisors must be positive")
	}
	expectedHash := resourcePolicyHash(p)
	if p.PolicyHash != "" && p.PolicyHash != expectedHash {
		return errors.New("resource policy hash does not match policy fields")
	}
	return nil
}

func (p ResourceMarketPolicy) withCurrentHash() ResourceMarketPolicy {
	p.PolicyHash = resourcePolicyHash(p)
	return p
}

func resourcePolicyHash(policy ResourceMarketPolicy) string {
	policy.PolicyHash = ""
	payload, _ := json.Marshal(policy)
	return hashParts("resource-market-policy", string(payload))
}

func NewDevnet(cfg NetworkConfig) *Devnet {
	return NewDevnetWithValidators(cfg, nil)
}

func NewDevnetWithValidators(cfg NetworkConfig, validators []Validator) *Devnet {
	return NewDevnetWithValidatorsAndPeers(cfg, validators, nil)
}

func NewDevnetWithValidatorsAndPeers(cfg NetworkConfig, validators []Validator, peers []ValidatorPeer) *Devnet {
	normalized, err := NormalizeValidators(validators)
	if err != nil || len(normalized) == 0 {
		normalized = DefaultValidators()
	}
	normalizedPeers, err := NormalizeValidatorPeers(peers)
	if err != nil {
		normalizedPeers = nil
	}
	d := &Devnet{
		pqCertificateCache:   NewPQCertificateCache(),
		cfg:                  cfg,
		accounts:             map[string]*Account{},
		validatorPeers:       peersFromValidators(normalized),
		validatorPeerSyncs:   map[string]ValidatorPeerSync{},
		lots:                 map[string]TrustTraceLot{},
		payIntents:           map[string]PayIntent{},
		invoices:             map[string]Invoice{},
		refunds:              map[string]RefundRecord{},
		paySettlements:       map[string]PaySettlement{},
		webhookSignatures:    map[string]WebhookSignature{},
		payEvents:            map[string]PayEvent{},
		riskLabels:           map[string][]RiskLabel{},
		evidencePackets:      map[string]EvidencePacket{},
		governanceRequests:   map[string]GovernanceRequest{},
		trustAppeals:         map[string]TrustAppeal{},
		trackingReviews:      map[string]TrackingPolicyReview{},
		aiPermissions:        map[string]AIPermissionGrant{},
		aiActions:            map[string]AIActionProposal{},
		transparencyEntries:  map[string]TransparencyEntry{},
		resourceDelegations:  map[string]ResourceDelegation{},
		resourceRentals:      map[string]ResourceRental{},
		resourceIncome:       map[string]ResourceIncomeRecord{},
		resourcePolicy:       DefaultResourceMarketPolicy(),
		resourcePools:        map[string]ResourcePool{},
		resourceSponsorships: map[string]ResourceSponsorship{},
		resourceSponsorIdem:  map[string]ResourceSponsorIdempotency{},
		resourceActionRefs:   map[string]string{},
		contracts:            map[string]ContractArtifact{},
		dexAssets:            map[string]NativeDexAsset{},
		dexBalances:          map[string]map[string]int64{},
		dexPools:             map[string]NativeDexPool{},
		dexEvents:            []NativeDexEvent{},
		validators:           normalized,
	}
	d.applyConfiguredPeersLocked(normalizedPeers)
	d.accounts[FaucetAddress] = &Account{Address: FaucetAddress, Balance: 1_000_000_000, Lots: map[string]int64{}}
	for _, validator := range normalized {
		d.accounts[validator.Address] = &Account{Address: validator.Address, Balance: 10_000_000, Staked: 10_000_000, Lots: map[string]int64{}}
	}
	d.accounts[ProtocolResourceProvider] = &Account{Address: ProtocolResourceProvider, Balance: 0, Staked: 10_000_000, Lots: map[string]int64{}}
	d.accounts[ProtocolResourceTreasury] = &Account{Address: ProtocolResourceTreasury, Balance: 0, Lots: map[string]int64{}}
	d.blocks = append(d.blocks, Block{
		Height: 0, Hash: hashParts("genesis", cfg.Slug, fmt.Sprint(cfg.ChainID)), Time: time.Now().UTC(), Validator: normalized[0].Address,
	})
	// Apply the same metadata defaults before the first checkpoint as on
	// recovery. Otherwise a pending-only ledger changes at its first restart
	// (notably validator PeerStatus), even when no transaction is re-executed.
	d.ensureStateDefaults()
	return d
}

func NewPersistentDevnet(cfg NetworkConfig, dataDir string) (*Devnet, error) {
	return NewPersistentDevnetWithValidators(cfg, dataDir, nil)
}

func NewPersistentDevnetWithValidators(cfg NetworkConfig, dataDir string, validators []Validator) (*Devnet, error) {
	return NewPersistentDevnetWithValidatorsAndPeers(cfg, dataDir, validators, nil)
}

func NewPersistentDevnetWithValidatorsAndPeers(cfg NetworkConfig, dataDir string, validators []Validator, peers []ValidatorPeer) (*Devnet, error) {
	if strings.TrimSpace(dataDir) == "" {
		return NewDevnetWithValidatorsAndPeers(cfg, validators, peers), nil
	}
	d := NewDevnetWithValidatorsAndPeers(cfg, validators, peers)
	d.dataDir = dataDir
	if err := d.loadSnapshot(); err != nil {
		return nil, err
	}
	if normalized, err := NormalizeValidators(validators); err != nil {
		return nil, err
	} else if len(normalized) > 0 {
		d.validators = mergeValidatorRuntimeState(normalized, d.validators)
		d.ensureStateDefaults()
	}
	if normalizedPeers, err := NormalizeValidatorPeers(peers); err != nil {
		return nil, err
	} else if len(normalizedPeers) > 0 {
		d.applyConfiguredPeersLocked(normalizedPeers)
		d.ensureStateDefaults()
	}
	if err := d.persistSnapshot(); err != nil {
		return nil, err
	}
	return d, nil
}

func (d *Devnet) Start(ctx context.Context, interval time.Duration) {
	d.StartWithPause(ctx, interval, nil)
}

func (d *Devnet) StartWithPause(ctx context.Context, interval time.Duration, paused func() bool) {
	if interval <= 0 {
		interval = 2 * time.Second
	}
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			if paused != nil && paused() {
				continue
			}
			d.ProduceBlock()
		}
	}
}

func (d *Devnet) Config() NetworkConfig { d.mu.RLock(); defer d.mu.RUnlock(); return d.cfg }

func (d *Devnet) LatestHeight() uint64 {
	d.mu.RLock()
	defer d.mu.RUnlock()
	return d.blocks[len(d.blocks)-1].Height
}

// LatestBlockPosition returns the height and hash from one locked observation
// without copying the transaction contents of the latest block.
func (d *Devnet) LatestBlockPosition() (uint64, string) {
	d.mu.RLock()
	defer d.mu.RUnlock()
	latest := d.blocks[len(d.blocks)-1]
	return latest.Height, latest.Hash
}

func (d *Devnet) Status() map[string]any {
	d.mu.RLock()
	defer d.mu.RUnlock()
	latest := d.blocks[len(d.blocks)-1]
	now := time.Now().UTC()
	readyCount := d.readyValidatorCountLocked()
	expectedPeers, observedPeers := d.validatorPeerDiscoveryCountsLocked()
	syncedPeers, laggingPeers := d.validatorPeerSyncCountsLocked()
	identity := d.nodeIdentityLocked(now)
	return map[string]any{
		"network": d.cfg.Name, "slug": d.cfg.Slug, "chainId": d.cfg.ChainID,
		"nativeCoinName": d.cfg.NativeCoinName, "nativeCurrencySymbol": d.cfg.NativeCurrencySymbol,
		"decimals": d.cfg.Decimals, "publicNetwork": d.cfg.IsPublicNet,
		"height": latest.Height, "latestBlockHash": latest.Hash, "latestBlockTime": latest.Time,
		"validatorCount": len(d.validators), "readyValidatorCount": readyCount, "pendingTxCount": len(d.pending),
		"validatorPeerReadiness": map[string]any{"ready": readyCount, "total": len(d.validators)},
		"validatorPeerDiscovery": map[string]any{"expected": expectedPeers, "observed": observedPeers, "total": len(d.validatorPeers)},
		"validatorPeerSync":      map[string]any{"synced": syncedPeers, "lagging": laggingPeers, "total": len(d.validatorPeerSyncs)},
		"nodeIdentity":           identity,
		"catchingUp":             identity.Replication.CatchingUp,
		"replication":            identity.Replication,
		"build":                  normalizeBuildInfo(d.nodeIdentity.Build),
		"persistence":            d.dataDir != "", "persistenceError": d.lastPersistenceError,
		"truthfulStatus": TruthfulStatus(d.cfg), "mainnetReady": false,
		"chainIdConflictCheck": d.cfg.ChainIDConflictCheck,
	}
}

func (d *Devnet) SetNodeIdentityConfig(input NodeIdentityConfig) {
	input.ValidatorAddress = strings.TrimSpace(input.ValidatorAddress)
	input.ReplicationMode = strings.TrimSpace(input.ReplicationMode)
	input.ReplicationSource = strings.TrimRight(strings.TrimSpace(input.ReplicationSource), "/")
	input.PeerSyncTargets = normalizeNodePeerSyncTargets(input.PeerSyncTargets)
	if input.PeerSyncInterval < 0 {
		input.PeerSyncInterval = 0
	}
	if input.StaleAfter < 0 {
		input.StaleAfter = 0
	}
	input.Build = normalizeBuildInfo(input.Build)
	d.mu.Lock()
	defer d.mu.Unlock()
	d.nodeIdentity = input
	d.configureReplicationRuntimeLocked(input.ReplicationSource)
}

func normalizeBuildInfo(input BuildInfo) BuildInfo {
	input.Commit = strings.TrimSpace(input.Commit)
	input.Release = strings.TrimSpace(input.Release)
	input.BuildTime = strings.TrimSpace(input.BuildTime)
	if input.Commit == "" {
		input.Commit = "unknown"
	}
	if input.Release == "" {
		input.Release = "local"
	}
	if input.BuildTime == "" {
		input.BuildTime = "unknown"
	}
	return input
}

func (d *Devnet) NodeIdentity() NodeIdentity {
	d.mu.RLock()
	defer d.mu.RUnlock()
	return d.nodeIdentityLocked(time.Now().UTC())
}

func (d *Devnet) ExplorerSummary() ExplorerSummary {
	d.mu.RLock()
	defer d.mu.RUnlock()
	latest := d.blocks[len(d.blocks)-1]
	totalTxs := len(d.pending)
	for _, block := range d.blocks {
		totalTxs += len(block.Transactions)
	}
	return ExplorerSummary{Network: d.cfg, Height: latest.Height, LatestBlockHash: latest.Hash, LatestBlockTime: latest.Time, TotalBlocks: len(d.blocks), TotalTransactions: totalTxs, KnownAccounts: len(d.accounts), ValidatorCount: len(d.validators), PendingTxCount: len(d.pending), PayIntentCount: len(d.payIntents), InvoiceCount: len(d.invoices), TrustEvidenceCount: len(d.evidencePackets), GovernanceRequests: len(d.governanceRequests), AppealCount: len(d.trustAppeals), TransparencyCount: len(d.transparencyEntries), ContractCount: len(d.contracts), PersistenceEnabled: d.dataDir != "", PersistenceError: d.lastPersistenceError, TruthfulStatus: TruthfulStatus(d.cfg)}
}

func (d *Devnet) LatestBlock() Block {
	d.mu.RLock()
	defer d.mu.RUnlock()
	return cloneReadBlock(d.blocks[len(d.blocks)-1])
}

func (d *Devnet) BlockByHeight(height uint64) (Block, bool) {
	d.mu.RLock()
	defer d.mu.RUnlock()
	if height >= uint64(len(d.blocks)) {
		return Block{}, false
	}
	return cloneReadBlock(d.blocks[height]), true
}

func (d *Devnet) BlockByHash(hash string) (Block, bool) {
	d.mu.RLock()
	defer d.mu.RUnlock()
	block, found := d.blockByHashLocked(hash)
	return cloneReadBlock(block), found
}

// LatestBlockTransactionHashes returns the tip metadata and ordered hashes from
// one ledger view, without copying transaction details.
func (d *Devnet) LatestBlockTransactionHashes() (Block, []string) {
	d.mu.RLock()
	defer d.mu.RUnlock()
	return blockWithTransactionHashes(d.blocks[len(d.blocks)-1])
}

// BlockTransactionHashesByHeight reads block metadata and ordered hashes.
func (d *Devnet) BlockTransactionHashesByHeight(height uint64) (Block, []string, bool) {
	d.mu.RLock()
	defer d.mu.RUnlock()
	if height >= uint64(len(d.blocks)) {
		return Block{}, nil, false
	}
	block, hashes := blockWithTransactionHashes(d.blocks[height])
	return block, hashes, true
}

// BlockTransactionHashesByHash reads block metadata and ordered hashes.
func (d *Devnet) BlockTransactionHashesByHash(hash string) (Block, []string, bool) {
	d.mu.RLock()
	defer d.mu.RUnlock()
	block, found := d.blockByHashLocked(hash)
	if !found {
		return Block{}, nil, false
	}
	block, hashes := blockWithTransactionHashes(block)
	return block, hashes, true
}

func blockWithTransactionHashes(block Block) (Block, []string) {
	hashes := make([]string, len(block.Transactions))
	for i := range block.Transactions {
		hashes[i] = block.Transactions[i].Hash
	}
	block.Transactions = nil
	return block, hashes
}

// LatestBlockTransactionProjection reads the tip and its projection from one ledger view.
func (d *Devnet) LatestBlockTransactionProjection() BlockTransactionProjection {
	d.mu.RLock()
	defer d.mu.RUnlock()
	return blockTransactionProjection(d.blocks[len(d.blocks)-1])
}

// BlockTransactionProjectionByHeight reads the projection at a committed height.
func (d *Devnet) BlockTransactionProjectionByHeight(height uint64) (BlockTransactionProjection, bool) {
	d.mu.RLock()
	defer d.mu.RUnlock()
	if height >= uint64(len(d.blocks)) {
		return BlockTransactionProjection{}, false
	}
	return blockTransactionProjection(d.blocks[height]), true
}

// BlockTransactionProjectionByHash reads the projection at the first matching hash.
func (d *Devnet) BlockTransactionProjectionByHash(hash string) (BlockTransactionProjection, bool) {
	d.mu.RLock()
	defer d.mu.RUnlock()
	block, found := d.blockByHashLocked(hash)
	if !found {
		return BlockTransactionProjection{}, false
	}
	return blockTransactionProjection(block), true
}

// LatestBlockTransactionCount returns the transaction count of the current tip.
func (d *Devnet) LatestBlockTransactionCount() uint64 {
	d.mu.RLock()
	defer d.mu.RUnlock()
	return uint64(len(d.blocks[len(d.blocks)-1].Transactions))
}

// BlockTransactionCountByHeight reads the count without copying transactions.
func (d *Devnet) BlockTransactionCountByHeight(height uint64) (uint64, bool) {
	d.mu.RLock()
	defer d.mu.RUnlock()
	if height >= uint64(len(d.blocks)) {
		return 0, false
	}
	return uint64(len(d.blocks[height].Transactions)), true
}

// BlockTransactionCountByHash reads the count without copying transactions.
func (d *Devnet) BlockTransactionCountByHash(hash string) (uint64, bool) {
	d.mu.RLock()
	defer d.mu.RUnlock()
	block, found := d.blockByHashLocked(hash)
	return uint64(len(block.Transactions)), found
}

// LatestBlockTransactionAt returns a detached row from the current tip.
func (d *Devnet) LatestBlockTransactionAt(index uint64) (Transaction, bool) {
	d.mu.RLock()
	defer d.mu.RUnlock()
	return blockTransactionAt(d.blocks[len(d.blocks)-1], index)
}

// BlockTransactionAtHeight returns a detached transaction at the given position.
func (d *Devnet) BlockTransactionAtHeight(height, index uint64) (Transaction, bool) {
	d.mu.RLock()
	defer d.mu.RUnlock()
	if height >= uint64(len(d.blocks)) {
		return Transaction{}, false
	}
	return blockTransactionAt(d.blocks[height], index)
}

// BlockTransactionAtHash locates the block and detaches just the requested row.
func (d *Devnet) BlockTransactionAtHash(hash string, index uint64) (Transaction, bool) {
	d.mu.RLock()
	defer d.mu.RUnlock()
	block, found := d.blockByHashLocked(hash)
	if !found {
		return Transaction{}, false
	}
	return blockTransactionAt(block, index)
}

// LatestBlockTransactionFieldsAt returns the selected transaction without lot
// flows or logs, for callers that only render scalar fields.
func (d *Devnet) LatestBlockTransactionFieldsAt(index uint64) (Transaction, bool) {
	d.mu.RLock()
	defer d.mu.RUnlock()
	return blockTransactionFieldsAt(d.blocks[len(d.blocks)-1], index)
}

// BlockTransactionFieldsAtHeight returns the selected transaction's scalar fields.
func (d *Devnet) BlockTransactionFieldsAtHeight(height, index uint64) (Transaction, bool) {
	d.mu.RLock()
	defer d.mu.RUnlock()
	if height >= uint64(len(d.blocks)) {
		return Transaction{}, false
	}
	return blockTransactionFieldsAt(d.blocks[height], index)
}

// BlockTransactionFieldsAtHash returns the selected transaction's scalar fields.
func (d *Devnet) BlockTransactionFieldsAtHash(hash string, index uint64) (Transaction, bool) {
	d.mu.RLock()
	defer d.mu.RUnlock()
	block, found := d.blockByHashLocked(hash)
	if !found {
		return Transaction{}, false
	}
	return blockTransactionFieldsAt(block, index)
}

func blockTransactionAt(block Block, index uint64) (Transaction, bool) {
	tx, found := blockTransactionRow(block, index)
	return cloneReadTransaction(tx), found
}

func blockTransactionFieldsAt(block Block, index uint64) (Transaction, bool) {
	tx, found := blockTransactionRow(block, index)
	return transactionScalarFields(tx), found
}

// blockTransactionRow returns a ledger-owned row and requires the caller to hold
// the read lock and detach or omit mutable slices before returning.
func blockTransactionRow(block Block, index uint64) (Transaction, bool) {
	if index >= uint64(len(block.Transactions)) {
		return Transaction{}, false
	}
	return block.Transactions[index], true
}

func (d *Devnet) blockByHashLocked(hash string) (Block, bool) {
	if !strings.HasPrefix(hash, "0x") && !strings.HasPrefix(hash, "0X") {
		for _, block := range d.blocks {
			if strings.EqualFold(block.Hash, hash) {
				return block, true
			}
		}
		return Block{}, false
	}

	suffix := hash[2:]
	for _, block := range d.blocks {
		// Only a lowercase stored prefix is stripped by the alias. An uppercase
		// stored prefix can also match the complete query under case folding.
		if strings.EqualFold(strings.TrimPrefix(block.Hash, "0x"), suffix) ||
			(strings.HasPrefix(block.Hash, "0X") && strings.EqualFold(block.Hash[2:], suffix)) {
			return block, true
		}
	}
	return Block{}, false
}

func (d *Devnet) Transaction(hash string) (Transaction, bool) {
	tx, _, found := d.TransactionWithIndex(hash)
	return tx, found
}

// TransactionWithIndex reads the first matching transaction and its block index
// from the same ledger view. Pending transactions have a zero index.
func (d *Devnet) TransactionWithIndex(hash string) (Transaction, uint64, bool) {
	d.mu.RLock()
	defer d.mu.RUnlock()
	tx, index, found := d.transactionWithIndexLocked(hash)
	return cloneReadTransaction(tx), index, found
}

// TransactionFieldsWithIndex reads the same row and index as TransactionWithIndex.
// Lot flows and logs are omitted for callers that only project scalar fields.
func (d *Devnet) TransactionFieldsWithIndex(hash string) (Transaction, uint64, bool) {
	d.mu.RLock()
	defer d.mu.RUnlock()
	tx, index, found := d.transactionWithIndexLocked(hash)
	return transactionScalarFields(tx), index, found
}

func transactionScalarFields(tx Transaction) Transaction {
	tx.LotFlows = nil
	tx.Logs = nil
	return tx
}

func (d *Devnet) transactionWithIndexLocked(hash string) (Transaction, uint64, bool) {
	for height, block := range d.blocks {
		for index := range block.Transactions {
			if block.Transactions[index].Hash != hash {
				continue
			}
			tx := block.Transactions[index]
			if tx.BlockNum == uint64(height) {
				return tx, uint64(index), true
			}
			return tx, d.transactionIndexAtHeightLocked(tx), true
		}
	}
	for index := range d.pending {
		if d.pending[index].Hash == hash {
			tx := d.pending[index]
			return tx, d.transactionIndexAtHeightLocked(tx), true
		}
	}
	return Transaction{}, 0, false
}

func (d *Devnet) transactionIndexAtHeightLocked(tx Transaction) uint64 {
	if tx.BlockNum == 0 || tx.BlockNum >= uint64(len(d.blocks)) {
		return 0
	}
	rows := d.blocks[tx.BlockNum].Transactions
	for index := range rows {
		if rows[index].Hash == tx.Hash {
			return uint64(index)
		}
	}
	return 0
}

func (d *Devnet) EVMLogs(filter EVMLogFilter) []EVMLog {
	addresses := evmLogFilterAddresses(filter.Addresses)

	d.mu.RLock()
	defer d.mu.RUnlock()
	logs := make([]EVMLog, 0)
	// Devnet keeps every block from genesis in height order, so heights are
	// slice positions. Clamp the inclusive upper bound before adding one.
	start, end := uint64(0), uint64(len(d.blocks))
	if filter.FromBlock != nil {
		start = *filter.FromBlock
	}
	if filter.ToBlock != nil && *filter.ToBlock < end {
		end = *filter.ToBlock + 1
	}
	if start >= end {
		return logs
	}
	for _, block := range d.blocks[start:end] {
		logs = appendMatchingEVMLogs(logs, block, filter.Topics, addresses)
	}
	return logs
}

// EVMLogsByBlockHash resolves the block and collects detached logs under the
// same read lock. A known block without matching logs returns an empty slice.
func (d *Devnet) EVMLogsByBlockHash(hash string, filter EVMLogFilter) ([]EVMLog, bool) {
	addresses := evmLogFilterAddresses(filter.Addresses)
	d.mu.RLock()
	defer d.mu.RUnlock()
	block, found := d.blockByHashLocked(hash)
	if !found {
		return nil, false
	}
	if len(addresses) == 0 && len(filter.Topics) == 0 {
		return cloneReadBlockLogs(block), true
	}
	return appendMatchingEVMLogs(make([]EVMLog, 0), block, filter.Topics, addresses), true
}

func evmLogFilterAddresses(filter []string) []string {
	addresses := make([]string, 0, 2*len(filter))
	for _, address := range filter {
		normalized := evmAddressForLog(address)
		addresses = append(addresses, normalized)
		// Keep distinct original aliases for matching older log rows.
		if !strings.EqualFold(normalized, address) {
			addresses = append(addresses, address)
		}
	}
	return addresses
}

func appendMatchingEVMLogs(logs []EVMLog, block Block, topics [][]string, addresses []string) []EVMLog {
	for _, tx := range block.Transactions {
		for _, log := range tx.Logs {
			if evmLogMatchesFilter(log, topics, addresses) {
				logs = append(logs, cloneReadLog(log))
			}
		}
	}
	return logs
}

func (d *Devnet) RecentTransactions(limit int) []Transaction {
	d.mu.RLock()
	defer d.mu.RUnlock()
	if limit <= 0 || limit > 100 {
		limit = 25
	}
	txs := make([]Transaction, 0, limit)
	for i := len(d.pending) - 1; i >= 0 && len(txs) < limit; i-- {
		txs = append(txs, cloneReadTransaction(d.pending[i]))
	}
	for i := len(d.blocks) - 1; i >= 0 && len(txs) < limit; i-- {
		for j := len(d.blocks[i].Transactions) - 1; j >= 0 && len(txs) < limit; j-- {
			txs = append(txs, cloneReadTransaction(d.blocks[i].Transactions[j]))
		}
	}
	return txs
}

func (d *Devnet) Account(address string) (Account, bool) {
	if address == "" {
		return Account{}, false
	}
	d.mu.RLock()
	defer d.mu.RUnlock()
	account, ok := d.accounts[address]
	if !ok {
		return Account{}, false
	}
	return copyAccount(account), true
}

// AccountsByBalance returns an immutable public-ledger view ordered by liquid
// YNXT balance, then by address for deterministic ties. The total is returned
// separately so callers can truthfully distinguish a bounded page from the
// complete account set.
func (d *Devnet) AccountsByBalance(limit int) ([]Account, int) {
	d.mu.RLock()
	defer d.mu.RUnlock()
	accounts := make([]Account, 0, len(d.accounts))
	for _, account := range d.accounts {
		accounts = append(accounts, copyAccount(account))
	}
	sort.Slice(accounts, func(i, j int) bool {
		if accounts[i].Balance == accounts[j].Balance {
			return accounts[i].Address < accounts[j].Address
		}
		return accounts[i].Balance > accounts[j].Balance
	})
	total := len(accounts)
	if limit <= 0 || limit > 100 {
		limit = 25
	}
	if len(accounts) > limit {
		accounts = accounts[:limit]
	}
	return accounts, total
}

func (d *Devnet) Validators() []Validator {
	d.mu.RLock()
	defer d.mu.RUnlock()
	out := make([]Validator, len(d.validators))
	copy(out, d.validators)
	return out
}

func (d *Devnet) ValidatorPeers() []ValidatorPeer {
	d.mu.RLock()
	defer d.mu.RUnlock()
	peers := make([]ValidatorPeer, 0, len(d.validatorPeers))
	for _, peer := range d.validatorPeers {
		peers = append(peers, peer)
	}
	sort.Slice(peers, func(i, j int) bool { return peers[i].Address < peers[j].Address })
	return peers
}

func (d *Devnet) ValidatorPeerSyncs() []ValidatorPeerSync {
	d.mu.RLock()
	defer d.mu.RUnlock()
	syncs := make([]ValidatorPeerSync, 0, len(d.validatorPeerSyncs))
	for _, sync := range d.validatorPeerSyncs {
		syncs = append(syncs, sync)
	}
	sort.Slice(syncs, func(i, j int) bool {
		if syncs[i].Source == syncs[j].Source {
			return syncs[i].Target < syncs[j].Target
		}
		return syncs[i].Source < syncs[j].Source
	})
	return syncs
}

func (d *Devnet) UpdateValidatorPeerState(input ValidatorPeerHeartbeatInput) (Validator, error) {
	input.Address = strings.TrimSpace(input.Address)
	input.PeerID = strings.TrimSpace(input.PeerID)
	input.Host = strings.TrimSpace(input.Host)
	input.Status = strings.TrimSpace(input.Status)
	input.Evidence = strings.TrimSpace(input.Evidence)
	if input.Address == "" {
		return Validator{}, errors.New("validator address is required")
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	for i := range d.validators {
		if d.validators[i].Address != input.Address {
			continue
		}
		now := time.Now().UTC()
		if input.PeerID != "" {
			d.validators[i].PeerID = input.PeerID
		}
		if input.Host != "" {
			d.validators[i].Host = input.Host
		}
		if input.Ready == nil {
			d.validators[i].PeerReady = true
		} else {
			d.validators[i].PeerReady = *input.Ready
		}
		if input.Status != "" {
			d.validators[i].PeerStatus = input.Status
		} else if d.validators[i].PeerReady {
			d.validators[i].PeerStatus = "ready"
		} else {
			d.validators[i].PeerStatus = "not_ready"
		}
		if input.LatestHeight > d.validators[i].LatestHeight {
			d.validators[i].LatestHeight = input.LatestHeight
		}
		d.validators[i].LastSeenAt = &now
		d.validators[i].UpdatedAt = &now
		d.validators[i].PeerEvidence = input.Evidence
		d.updateValidatorPeerObservationLocked(ValidatorPeerObservationInput{
			Address:      input.Address,
			PeerID:       d.validators[i].PeerID,
			Host:         d.validators[i].Host,
			Status:       d.validators[i].PeerStatus,
			LatestHeight: d.validators[i].LatestHeight,
			Evidence:     input.Evidence,
		}, now)
		validator := d.validators[i]
		err := d.persistSnapshotLocked()
		d.recordPersistenceErrorLocked(err)
		return validator, err
	}
	return Validator{}, fmt.Errorf("validator %s not found", input.Address)
}

func (d *Devnet) ObserveValidatorPeer(input ValidatorPeerObservationInput) (ValidatorPeer, error) {
	input.Address = strings.TrimSpace(input.Address)
	input.PeerID = strings.TrimSpace(input.PeerID)
	input.Host = strings.TrimSpace(input.Host)
	input.P2PAddress = strings.TrimSpace(input.P2PAddress)
	input.Status = strings.TrimSpace(input.Status)
	input.Evidence = strings.TrimSpace(input.Evidence)
	if input.Address == "" {
		return ValidatorPeer{}, errors.New("validator address is required")
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	if !d.validatorAddressExistsLocked(input.Address) {
		return ValidatorPeer{}, fmt.Errorf("validator %s not found", input.Address)
	}
	now := time.Now().UTC()
	peer := d.updateValidatorPeerObservationLocked(input, now)
	err := d.persistSnapshotLocked()
	d.recordPersistenceErrorLocked(err)
	return peer, err
}

func (d *Devnet) RecordValidatorPeerSync(input ValidatorPeerSyncInput) (ValidatorPeerSync, error) {
	input.Source = strings.TrimSpace(input.Source)
	input.Target = strings.TrimSpace(input.Target)
	input.Status = strings.TrimSpace(input.Status)
	input.Evidence = strings.TrimSpace(input.Evidence)
	if input.Source == "" {
		return ValidatorPeerSync{}, errors.New("source validator is required")
	}
	if input.Target == "" {
		return ValidatorPeerSync{}, errors.New("target validator is required")
	}
	if input.Source == input.Target {
		return ValidatorPeerSync{}, errors.New("source and target validators must differ")
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	if !d.validatorAddressExistsLocked(input.Source) {
		return ValidatorPeerSync{}, fmt.Errorf("source validator %s not found", input.Source)
	}
	if !d.validatorAddressExistsLocked(input.Target) {
		return ValidatorPeerSync{}, fmt.Errorf("target validator %s not found", input.Target)
	}
	now := time.Now().UTC()
	key := validatorPeerSyncKey(input.Source, input.Target)
	lag := int64(input.SourceHeight) - int64(input.TargetHeight)
	status := input.Status
	if status == "" {
		if lag <= 1 && lag >= -1 {
			status = "synced"
		} else {
			status = "lagging"
		}
	}
	sync := d.validatorPeerSyncs[key]
	if sync.ID == "" {
		sync.ID = hashParts("validator-peer-sync", input.Source, input.Target)
		sync.CreatedAt = now
	}
	sync.Source = input.Source
	sync.Target = input.Target
	sync.SourceHeight = input.SourceHeight
	sync.TargetHeight = input.TargetHeight
	sync.LagBlocks = lag
	sync.Status = status
	sync.Evidence = input.Evidence
	sync.UpdatedAt = now
	if d.validatorPeerSyncs == nil {
		d.validatorPeerSyncs = map[string]ValidatorPeerSync{}
	}
	d.validatorPeerSyncs[key] = sync
	d.updateValidatorPeerObservationLocked(ValidatorPeerObservationInput{
		Address:      input.Target,
		Status:       status,
		LatestHeight: input.TargetHeight,
		Evidence:     input.Evidence,
	}, now)
	// Peer polling is high-frequency operational evidence. It is checkpointed
	// by normal block or replication persistence; rewriting the full append-only
	// chain snapshot for every peer observation would starve concurrent reads.
	return sync, nil
}

func (d *Devnet) Faucet(address string, amount int64) (Transaction, error) {
	tx, _, err := d.faucet(address, amount, "")
	return tx, err
}

func (d *Devnet) faucet(address string, amount int64, requestHash string) (Transaction, bool, error) {
	if amount <= 0 {
		return Transaction{}, false, errors.New("amount must be positive")
	}
	if address == "" || address == FaucetAddress {
		return Transaction{}, false, errors.New("a recipient different from the faucet is required")
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	if requestHash != "" {
		if existing, ok := d.transactionLocked(requestHash); ok {
			if existing.Type != "faucet" || existing.From != FaucetAddress || existing.To != address || existing.Amount != amount || existing.Fee != 0 {
				return Transaction{}, false, ErrFaucetRequestConflict
			}
			_, uncertain := d.uncertainTransactions[requestHash]
			if uncertain || (d.dataDir != "" && !d.transactionCheckpointCovers(existing)) {
				if err := d.confirmTransactionPersistenceLocked(); err != nil {
					return cloneReadTransaction(existing), true, err
				}
			}
			return cloneReadTransaction(existing), true, nil
		}
	}
	tx, undo, err := d.stageFaucetLocked(address, amount, requestHash)
	if err != nil {
		return Transaction{}, false, err
	}
	tx, err = d.persistTransferLocked(tx, undo)
	return cloneReadTransaction(tx), false, err
}

// stageFaucetLocked mutates only the account/lot/pending state. Its caller must
// retain the write lock through one durable checkpoint or restore this undo.
func (d *Devnet) stageFaucetLocked(address string, amount int64, requestHash string) (Transaction, transferUndo, error) {
	account, faucet := d.accountReadOnly(address), d.accountReadOnly(FaucetAddress)
	if faucet.Balance < amount {
		return Transaction{}, transferUndo{}, errors.New("faucet balance exhausted")
	}
	if account.Balance > math.MaxInt64-amount {
		return Transaction{}, transferUndo{}, errors.New("recipient balance would overflow")
	}
	lotID := hashParts("lot", address, fmt.Sprint(time.Now().UnixNano()), fmt.Sprint(amount))
	if requestHash != "" {
		lotID = hashParts("faucet-request-lot-v1", requestHash)
	}
	flows := []LotFlow{{LotID: lotID, Amount: amount, From: FaucetAddress, To: address}}
	undo := d.transferUndoLocked(FaucetAddress, address, FaucetAddress, flows)
	account, faucet = d.account(address), d.account(FaucetAddress)
	faucet.Balance -= amount
	account.Balance += amount
	account.Lots[lotID] += amount
	d.lots[lotID] = TrustTraceLot{LotID: lotID, Amount: amount, Origin: "devnet faucet mint", RiskWeight: 0}
	tx := d.newTxLocked("faucet", FaucetAddress, address, amount, 0, flows, "devnet faucet mint")
	if requestHash != "" {
		tx.Hash = requestHash
	}
	d.pending = append(d.pending, tx)
	return tx, undo, nil
}

func (d *Devnet) Transfer(from, to string, amount int64) (Transaction, error) {
	if from == "" || to == "" {
		return Transaction{}, errors.New("from and to are required")
	}
	if amount <= 0 {
		return Transaction{}, errors.New("amount must be positive")
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	if err := d.requireLegacyAccountLocked(from); err != nil {
		return Transaction{}, err
	}
	sender, receiver := d.accountReadOnly(from), d.accountReadOnly(to)
	const fee int64 = 1
	if amount > math.MaxInt64-fee || sender.Balance < amount+fee {
		return Transaction{}, errors.New("insufficient balance")
	}
	if sender.Nonce == math.MaxUint64 || sender.ResourceUsage.BandwidthUsed == math.MaxInt64 {
		return Transaction{}, errors.New("sender nonce or bandwidth usage is exhausted")
	}
	validator := d.nextValidatorAddressLocked()
	if err := d.validateTransferCreditsLocked(from, to, validator, amount, fee); err != nil {
		return Transaction{}, err
	}
	flows, err := d.planLotMovementLocked(sender, receiver, amount)
	if err != nil {
		return Transaction{}, err
	}
	undo := d.transferUndoLocked(from, to, validator, flows)
	receiver = d.account(to)
	d.applyLotFlowsLocked(sender, receiver, flows)
	sender.Balance -= amount + fee
	sender.Nonce++
	sender.ResourceUsage.BandwidthUsed++
	receiver.Balance += amount
	d.account(validator).Balance += fee
	tx := d.newTxLocked("transfer", from, to, amount, fee, flows, "native transfer")
	d.pending = append(d.pending, tx)
	tx, err = d.persistTransferLocked(tx, undo)
	return cloneReadTransaction(tx), err
}

func (d *Devnet) SubmitSignedTransfer(input SignedTransferInput) (Transaction, bool, error) {
	var ethereumTransfer *ethnative.Transfer
	// Ethereum signatures are a separate domain, never a native JSON signature.
	// Reverify here at state admission, including every normalized field.
	if len(input.EthereumRaw) > 0 {
		eth, err := ethnative.Verify(input.EthereumRaw, d.cfg.ChainID)
		if err != nil {
			return Transaction{}, false, err
		}
		if !ethnative.Matches(eth, input.Hash, input.From, input.To, input.Amount, input.Fee, input.Nonce) {
			return Transaction{}, false, errors.New("Ethereum envelope does not match native transfer fields")
		}
		ethereumTransfer = &eth
	}
	if !transactionHashPattern.MatchString(input.Hash) || input.Hash != strings.ToLower(input.Hash) {
		return Transaction{}, false, errors.New("signed transaction hash must be canonical lowercase 32-byte hex")
	}
	if !accountaddress.IsCanonical(input.From) || !accountaddress.IsCanonical(input.To) {
		return Transaction{}, false, errors.New("signed transaction requires canonical lowercase EVM addresses")
	}
	if input.From == input.To {
		return Transaction{}, false, errors.New("signed transaction sender and recipient must differ")
	}
	if input.Amount <= 0 {
		return Transaction{}, false, errors.New("signed transaction amount must be positive")
	}
	if input.Fee != 1 {
		return Transaction{}, false, errors.New("signed transaction fee must equal 1 YNXT")
	}
	if input.Nonce == 0 {
		return Transaction{}, false, errors.New("signed transaction nonce must be positive")
	}

	d.mu.Lock()
	defer d.mu.Unlock()
	if len(input.EthereumRaw) > 0 && !d.ethereumNativeTransfers {
		return Transaction{}, false, errors.New("Ethereum native transfer adapter is disabled")
	}
	if existing, ok := d.transactionLocked(input.Hash); ok {
		if existing.Type != "transfer" || existing.From != input.From || existing.To != input.To || existing.Amount != input.Amount || existing.Fee != input.Fee || existing.Nonce != input.Nonce {
			return Transaction{}, false, errors.New("signed transaction hash conflicts with existing transaction")
		}
		_, uncertain := d.uncertainTransactions[input.Hash]
		if uncertain || (d.dataDir != "" && !d.transactionCheckpointCovers(existing)) {
			if err := d.confirmTransactionPersistenceLocked(); err != nil {
				return cloneReadTransaction(existing), false, err
			}
		}
		return cloneReadTransaction(existing), true, nil
	}
	if err := d.verifyPQTransferLocked(input); err != nil {
		return Transaction{}, false, err
	}
	tx, undo, err := d.applySignedTransferLocked(input, ethereumTransfer)
	if err != nil {
		return Transaction{}, false, err
	}
	tx, err = d.persistTransferLocked(tx, undo)
	return cloneReadTransaction(tx), false, err
}

// applySignedTransferLocked runs business rules after its caller authenticates
// under d.mu. Only native admission and private PQ admission call this helper.
// It does not accept an externally supplied verification flag or persist state.
func (d *Devnet) applySignedTransferLocked(input SignedTransferInput, ethereumTransfer *ethnative.Transfer) (Transaction, transferUndo, error) {
	sender, ok := d.accounts[input.From]
	if !ok {
		return Transaction{}, transferUndo{}, errors.New("signed transaction sender account does not exist")
	}
	if sender.Nonce == math.MaxUint64 {
		return Transaction{}, transferUndo{}, errors.New("signed transaction sender nonce is exhausted")
	}
	if input.Nonce != sender.Nonce+1 {
		return Transaction{}, transferUndo{}, fmt.Errorf("signed transaction nonce %d must equal next account nonce %d", input.Nonce, sender.Nonce+1)
	}
	if input.Amount > math.MaxInt64-input.Fee || sender.Balance < input.Amount+input.Fee {
		return Transaction{}, transferUndo{}, errors.New("insufficient YNXT balance for amount and fee")
	}
	if ethereumTransfer != nil {
		if _, exists := d.contracts[input.To]; exists {
			return Transaction{}, transferUndo{}, errors.New("native Ethereum adapter does not execute contracts")
		}
		budget := new(big.Int).Add(ethereumTransfer.Value, new(big.Int).Mul(new(big.Int).SetUint64(ethereumTransfer.Gas), ethereumTransfer.GasPrice))
		if ethnative.Wei(sender.Balance).Cmp(budget) < 0 {
			return Transaction{}, transferUndo{}, errors.New("insufficient funds for value plus gas budget")
		}
	}
	if sender.ResourceUsage.BandwidthUsed == math.MaxInt64 {
		return Transaction{}, transferUndo{}, errors.New("sender bandwidth usage is exhausted")
	}
	validator := d.nextValidatorAddressLocked()
	if err := d.validateTransferCreditsLocked(input.From, input.To, validator, input.Amount, input.Fee); err != nil {
		return Transaction{}, transferUndo{}, err
	}
	receiver := d.accountReadOnly(input.To)
	flows, err := d.planLotMovementLocked(sender, receiver, input.Amount)
	if err != nil {
		return Transaction{}, transferUndo{}, err
	}
	undo := d.transferUndoLocked(input.From, input.To, validator, flows)
	receiver = d.account(input.To)
	d.applyLotFlowsLocked(sender, receiver, flows)
	sender.Balance -= input.Amount + input.Fee
	sender.Nonce = input.Nonce
	sender.ResourceUsage.BandwidthUsed++
	receiver.Balance += input.Amount
	d.account(validator).Balance += input.Fee
	tx := Transaction{
		Hash: input.Hash, Type: "transfer", From: input.From, To: input.To,
		Amount: input.Amount, Fee: input.Fee, Nonce: input.Nonce,
		Timestamp: time.Now().UTC(), LotFlows: flows, Memo: "signed native YNXT transfer",
	}
	if len(input.EthereumRaw) > 0 {
		tx.Memo = ethnative.MemoPrefix + hex.EncodeToString(input.EthereumRaw)
	}
	if len(input.PQMember) > 0 {
		tx.Memo = pqTransferMemo + hex.EncodeToString(input.PQMember)
	}
	d.pending = append(d.pending, tx)
	return tx, undo, nil
}

func (d *Devnet) validateTransferCreditsLocked(from, to, validator string, amount, fee int64) error {
	credits := map[string]int64{to: amount}
	if credits[validator] > math.MaxInt64-fee {
		return errors.New("native credit exceeds ledger range")
	}
	credits[validator] += fee
	for address, credit := range credits {
		balance := d.accountReadOnly(address).Balance
		if address == from {
			balance -= amount + fee
		}
		if balance > math.MaxInt64-credit {
			return errors.New("native recipient balance would overflow")
		}
	}
	return nil
}

type transferLotBalanceUndo struct {
	amount  int64
	present bool
}

type transferAccountUndo struct {
	account *Account
	state   Account // Lots is intentionally shallow; only moved entries are saved.
	lots    map[string]transferLotBalanceUndo
}

type transferTraceUndo struct {
	lot     TrustTraceLot
	present bool
}

type transferUndo struct {
	accounts map[string]transferAccountUndo
	lots     map[string]transferTraceUndo
	pending  []Transaction
}

// Capture only the three affected accounts and moved lot entries. Copying a
// complete snapshot here would duplicate the follower's entire block history.
func (d *Devnet) transferUndoLocked(from, to, validator string, flows []LotFlow) transferUndo {
	undo := transferUndo{accounts: map[string]transferAccountUndo{}, lots: map[string]transferTraceUndo{}, pending: d.pending}
	for _, address := range []string{from, to, validator} {
		if _, saved := undo.accounts[address]; saved {
			continue
		}
		entry := transferAccountUndo{account: d.accounts[address]}
		if entry.account != nil {
			entry.state = *entry.account
			if address == from || address == to {
				entry.lots = make(map[string]transferLotBalanceUndo, len(flows))
				for _, flow := range flows {
					amount, present := entry.account.Lots[flow.LotID]
					entry.lots[flow.LotID] = transferLotBalanceUndo{amount, present}
				}
			}
		}
		undo.accounts[address] = entry
	}
	for _, flow := range flows {
		lot, present := d.lots[flow.LotID]
		undo.lots[flow.LotID] = transferTraceUndo{lot, present}
	}
	return undo
}

func (d *Devnet) rollbackTransferLocked(undo transferUndo) {
	for address, entry := range undo.accounts {
		if entry.account == nil {
			delete(d.accounts, address)
			continue
		}
		*entry.account = entry.state
		for lotID, lot := range entry.lots {
			if lot.present {
				entry.account.Lots[lotID] = lot.amount
			} else {
				delete(entry.account.Lots, lotID)
			}
		}
	}
	for lotID, entry := range undo.lots {
		if entry.present {
			d.lots[lotID] = entry.lot
		} else {
			delete(d.lots, lotID)
		}
	}
	clear(d.pending[len(undo.pending):])
	d.pending = undo.pending
}

func (d *Devnet) persistTransferLocked(tx Transaction, undo transferUndo) (Transaction, error) {
	return d.persistMutationLocked(tx, func() { d.rollbackTransferLocked(undo) })
}

// All covered mutations hold the write lock until the snapshot outcome is known.
// A completed checkpoint confirms every uncertain transaction in that snapshot.
func (d *Devnet) persistMutationLocked(tx Transaction, rollback func()) (Transaction, error) {
	err := d.persistSnapshotLocked()
	d.recordPersistenceErrorLocked(err)
	if err != nil {
		if errors.Is(err, ErrSnapshotDurabilityUncertain) {
			// Rename has exposed this state to readers and restart. Rolling back
			// only memory would disagree with the snapshot now on disk.
			if d.uncertainTransactions == nil {
				d.uncertainTransactions = map[string]struct{}{}
			}
			d.uncertainTransactions[tx.Hash] = struct{}{}
			return tx, err
		}
		rollback()
		return Transaction{}, err
	}
	d.uncertainTransactions = nil
	return tx, nil
}

func (d *Devnet) confirmTransactionPersistenceLocked() error {
	return d.confirmTransactionPersistenceLockedMeasured(nil)
}

func (d *Devnet) confirmTransactionPersistenceLockedMeasured(measurement *PQSnapshotMeasurement) error {
	err := d.persistSnapshotLockedMeasured(measurement)
	if err != nil {
		// Retry failure cannot undo a prior admission or prove its current
		// in-memory block inclusion was durably recorded.
		err = fmt.Errorf("%w: retry checkpoint: %w", ErrSnapshotDurabilityUncertain, err)
	} else {
		d.uncertainTransactions = nil
	}
	d.recordPersistenceErrorLocked(err)
	return err
}

func (d *Devnet) Stake(address string, amount int64) (Transaction, ResourceBalance, error) {
	if address == "" {
		return Transaction{}, ResourceBalance{}, errors.New("address is required")
	}
	if amount <= 0 {
		return Transaction{}, ResourceBalance{}, errors.New("amount must be positive")
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	if err := d.requireLegacyAccountLocked(address); err != nil {
		return Transaction{}, ResourceBalance{}, err
	}
	tx, balance, err := d.applyStakeLocked(address, amount)
	if err != nil {
		return Transaction{}, ResourceBalance{}, err
	}
	err = d.persistSnapshotLocked()
	d.recordPersistenceErrorLocked(err)
	return tx, balance, err
}

func (d *Devnet) applyStakeLocked(address string, amount int64) (Transaction, ResourceBalance, error) {
	account := d.account(address)
	if account.Balance < amount {
		return Transaction{}, ResourceBalance{}, errors.New("insufficient balance")
	}
	account.Balance -= amount
	account.Staked += amount
	account.ResourceUsage.ComputeUsed++
	tx := d.newTxLocked("stake", address, "ynx_staking", amount, 0, nil, "stake for resources and voting weight")
	d.pending = append(d.pending, tx)
	return tx, resourceBalance(account, d.resourcePolicy), nil
}

func (d *Devnet) Resources(address string) (ResourceBalance, error) {
	if address == "" {
		return ResourceBalance{}, errors.New("address is required")
	}
	d.mu.RLock()
	defer d.mu.RUnlock()
	return resourceBalance(d.accountReadOnly(address), d.resourcePolicy), nil
}

func (d *Devnet) TrustTrace(address string) (TrustTrace, error) {
	if address == "" {
		return TrustTrace{}, errors.New("address is required")
	}
	d.mu.RLock()
	defer d.mu.RUnlock()
	account := d.accountReadOnly(address)
	lots := make([]TrustTraceLot, 0, len(account.Lots))
	for lotID, amount := range account.Lots {
		if amount <= 0 {
			continue
		}
		lot := d.lots[lotID]
		lot.Amount = amount
		lots = append(lots, lot)
	}
	sort.Slice(lots, func(i, j int) bool { return lots[i].LotID < lots[j].LotID })
	labels := []string{"devnet-only", "pro-rata-lot-lineage"}
	if len(lots) == 0 {
		labels = append(labels, "no-known-lots")
	}
	if len(d.riskLabels[address]) > 0 {
		labels = append(labels, "advisory-risk-labels-present")
	}
	return TrustTrace{Address: address, Lots: lots, Labels: labels, Summary: "Trace uses lot lineage, pro-rata movement, and advisory Trust label metadata. Labels require source, evidence, confidence, expiry, and appealability; they do not freeze, seize, or transfer funds."}, nil
}

func (d *Devnet) CreatePayIntent(merchant string, amount int64, callbackURL string) (PayIntent, error) {
	return d.CreatePayIntentWithIdempotency(merchant, amount, callbackURL, "")
}

func (d *Devnet) CreatePayIntentWithIdempotency(merchant string, amount int64, callbackURL, idempotencyKey string) (PayIntent, error) {
	return d.CreatePayIntentForPayoutWithIdempotency(merchant, "", amount, callbackURL, idempotencyKey)
}

func (d *Devnet) CreatePayIntentForPayoutWithIdempotency(merchant, payoutAddress string, amount int64, callbackURL, idempotencyKey string) (PayIntent, error) {
	merchant = strings.TrimSpace(merchant)
	callbackURL = strings.TrimSpace(callbackURL)
	idempotencyKey = strings.TrimSpace(idempotencyKey)
	if merchant == "" {
		return PayIntent{}, errors.New("merchant is required")
	}
	if amount <= 0 {
		return PayIntent{}, errors.New("amount must be positive")
	}
	var err error
	if strings.TrimSpace(payoutAddress) != "" {
		payoutAddress, _, err = normalizePayAddress(payoutAddress)
		if err != nil {
			return PayIntent{}, fmt.Errorf("invalid payoutAddress: %w", err)
		}
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	if existing, ok := d.findPayIntentByIdempotencyLocked(merchant, idempotencyKey); ok {
		if existing.PayoutAddress != payoutAddress || existing.Amount != amount || existing.CallbackURL != callbackURL {
			return PayIntent{}, errors.New("idempotencyKey was already used with different payment intent input")
		}
		return existing, nil
	}
	now := time.Now().UTC()
	intent := PayIntent{ID: hashParts("pay", merchant, payoutAddress, fmt.Sprint(amount), fmt.Sprint(now.UnixNano()))[:24], Merchant: merchant, PayoutAddress: payoutAddress, Amount: amount, Currency: d.cfg.NativeCurrencySymbol, Status: "created", CreatedAt: now, CallbackURL: callbackURL, IdempotencyKey: idempotencyKey}
	d.payIntents[intent.ID] = intent
	d.recordPayEventLocked("payment_intent.created", intent.ID, intent.ID, intent.Merchant, intent.Amount, intent.Currency, intent.IdempotencyKey, now)
	err = d.persistSnapshotLocked()
	d.recordPersistenceErrorLocked(err)
	return intent, err
}

func (d *Devnet) PayIntent(id string) (PayIntent, bool) {
	d.mu.RLock()
	defer d.mu.RUnlock()
	intent, ok := d.payIntents[id]
	return intent, ok
}

func (d *Devnet) CreateInvoice(intentID string, dueInHours int64) (Invoice, error) {
	return d.CreateInvoiceWithIdempotency(intentID, dueInHours, "")
}

func (d *Devnet) CreateInvoiceWithIdempotency(intentID string, dueInHours int64, idempotencyKey string) (Invoice, error) {
	intentID = strings.TrimSpace(intentID)
	idempotencyKey = strings.TrimSpace(idempotencyKey)
	if intentID == "" {
		return Invoice{}, errors.New("intentId is required")
	}
	if dueInHours <= 0 {
		dueInHours = 24
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	intent, ok := d.payIntents[intentID]
	if !ok {
		return Invoice{}, errors.New("payment intent not found")
	}
	if existing, ok := d.findInvoiceByIdempotencyLocked(intentID, idempotencyKey); ok {
		if int64(existing.DueAt.Sub(existing.CreatedAt)/time.Hour) != dueInHours {
			return Invoice{}, errors.New("idempotencyKey was already used with different invoice input")
		}
		return existing, nil
	}
	now := time.Now().UTC()
	invoice := Invoice{
		ID:             hashParts("invoice", intent.ID, fmt.Sprint(now.UnixNano()))[:24],
		IntentID:       intent.ID,
		Merchant:       intent.Merchant,
		PayoutAddress:  intent.PayoutAddress,
		Amount:         intent.Amount,
		Currency:       intent.Currency,
		Status:         "issued",
		DueAt:          now.Add(time.Duration(dueInHours) * time.Hour),
		CreatedAt:      now,
		IdempotencyKey: idempotencyKey,
	}
	invoice.PaymentLink = "/pay/checkout/" + invoice.ID
	d.invoices[invoice.ID] = invoice
	event := d.recordPayEventLocked("invoice.issued", invoice.IntentID, invoice.ID, invoice.Merchant, invoice.Amount, invoice.Currency, invoice.IdempotencyKey, now)
	event.InvoiceID = invoice.ID
	event.AuditHash = payEventAuditHash(event)
	d.payEvents[event.ID] = event
	err := d.persistSnapshotLocked()
	d.recordPersistenceErrorLocked(err)
	return invoice, err
}

func (d *Devnet) Invoice(id string) (Invoice, bool) {
	d.mu.RLock()
	defer d.mu.RUnlock()
	invoice, ok := d.invoices[id]
	return invoice, ok
}

func (d *Devnet) SettleInvoice(invoiceID, payer, transactionHash, idempotencyKey string) (PaySettlement, error) {
	invoiceID = strings.TrimSpace(invoiceID)
	transactionHash = strings.TrimSpace(transactionHash)
	idempotencyKey = strings.TrimSpace(idempotencyKey)
	if invoiceID == "" {
		return PaySettlement{}, errors.New("invoiceId is required")
	}
	if !transactionHashPattern.MatchString(transactionHash) || transactionHash != strings.ToLower(transactionHash) {
		return PaySettlement{}, errors.New("transactionHash must be canonical lowercase 32-byte hex")
	}
	if idempotencyKey == "" || len(idempotencyKey) > 128 {
		return PaySettlement{}, errors.New("idempotencyKey must contain 1 to 128 characters")
	}
	payerNative, payerCanonical, err := normalizePayAddress(payer)
	if err != nil {
		return PaySettlement{}, fmt.Errorf("invalid payer: %w", err)
	}

	d.mu.Lock()
	defer d.mu.Unlock()
	invoice, ok := d.invoices[invoiceID]
	if !ok {
		return PaySettlement{}, errors.New("invoice not found")
	}
	if invoice.PayoutAddress == "" {
		return PaySettlement{}, errors.New("invoice has no bound merchant payout address")
	}
	if existing, found := d.findPaySettlementByIdempotencyLocked(invoiceID, payerNative, idempotencyKey); found {
		if existing.TransactionHash != transactionHash {
			return PaySettlement{}, errors.New("idempotencyKey was already used with a different settlement transaction")
		}
		return existing, nil
	}
	if invoice.Status == "paid" {
		return PaySettlement{}, errors.New("invoice is already paid")
	}
	if time.Now().UTC().After(invoice.DueAt) {
		return PaySettlement{}, errors.New("invoice is expired")
	}
	for _, existing := range d.paySettlements {
		if existing.TransactionHash == transactionHash {
			return PaySettlement{}, errors.New("transactionHash is already bound to another settlement")
		}
	}
	tx, found := d.transactionLocked(transactionHash)
	if !found || tx.BlockNum == 0 || tx.BlockHash == "" {
		return PaySettlement{}, errors.New("settlement transaction is not committed")
	}
	_, payoutCanonical, err := normalizePayAddress(invoice.PayoutAddress)
	if err != nil {
		return PaySettlement{}, errors.New("invoice payout address is invalid")
	}
	if tx.Type != "transfer" || tx.From != payerCanonical || tx.To != payoutCanonical || tx.Amount != invoice.Amount || tx.Fee != 1 {
		return PaySettlement{}, errors.New("settlement transaction does not match payer, payout address, amount, and native fee")
	}
	if tx.Timestamp.Before(invoice.CreatedAt) {
		return PaySettlement{}, errors.New("settlement transaction predates the invoice")
	}

	now := time.Now().UTC()
	settlement := PaySettlement{
		ID: hashParts("pay-settlement", invoice.ID, payerNative, transactionHash)[:24], IntentID: invoice.IntentID,
		InvoiceID: invoice.ID, Merchant: invoice.Merchant, PayoutAddress: invoice.PayoutAddress, Payer: payerNative,
		Amount: invoice.Amount, Currency: invoice.Currency, TransactionHash: transactionHash, BlockNumber: tx.BlockNum,
		Status: "paid", IdempotencyKey: idempotencyKey, CreatedAt: now,
	}
	settlement.AuditHash = paySettlementAuditHash(settlement)
	d.paySettlements[settlement.ID] = settlement
	invoice.Status = "paid"
	d.invoices[invoice.ID] = invoice
	intent := d.payIntents[invoice.IntentID]
	intent.Status = "paid"
	d.payIntents[intent.ID] = intent
	d.recordPaySettlementEventLocked(settlement)
	err = d.persistSnapshotLocked()
	d.recordPersistenceErrorLocked(err)
	return settlement, err
}

func (d *Devnet) PaySettlementByInvoice(invoiceID string) (PaySettlement, bool) {
	d.mu.RLock()
	defer d.mu.RUnlock()
	for _, settlement := range d.paySettlements {
		if settlement.InvoiceID == strings.TrimSpace(invoiceID) {
			return settlement, true
		}
	}
	return PaySettlement{}, false
}

func (d *Devnet) CreateRefund(intentID string, amount int64, reason string) (RefundRecord, error) {
	return d.CreateRefundWithIdempotency(intentID, amount, reason, "")
}

func (d *Devnet) CreateRefundWithIdempotency(intentID string, amount int64, reason, idempotencyKey string) (RefundRecord, error) {
	intentID = strings.TrimSpace(intentID)
	reason = strings.TrimSpace(reason)
	idempotencyKey = strings.TrimSpace(idempotencyKey)
	if intentID == "" {
		return RefundRecord{}, errors.New("intentId is required")
	}
	if amount <= 0 {
		return RefundRecord{}, errors.New("amount must be positive")
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	intent, ok := d.payIntents[intentID]
	if !ok {
		return RefundRecord{}, errors.New("payment intent not found")
	}
	if amount > intent.Amount {
		return RefundRecord{}, errors.New("refund exceeds payment intent amount")
	}
	if existing, ok := d.findRefundByIdempotencyLocked(intentID, idempotencyKey); ok {
		if existing.Amount != amount || existing.Reason != reason {
			return RefundRecord{}, errors.New("idempotencyKey was already used with different refund input")
		}
		return existing, nil
	}
	var refunded int64
	for _, existing := range d.refunds {
		if existing.IntentID == intentID {
			if existing.Amount > intent.Amount-refunded {
				return RefundRecord{}, errors.New("stored refunds exceed payment intent amount")
			}
			refunded += existing.Amount
		}
	}
	if amount > intent.Amount-refunded {
		return RefundRecord{}, errors.New("refund exceeds remaining payment intent amount")
	}
	now := time.Now().UTC()
	refund := RefundRecord{
		ID:             hashParts("refund", intentID, fmt.Sprint(amount), fmt.Sprint(now.UnixNano()))[:24],
		IntentID:       intentID,
		Amount:         amount,
		Currency:       intent.Currency,
		Reason:         reason,
		Status:         "recorded",
		CreatedAt:      now,
		IdempotencyKey: idempotencyKey,
	}
	d.refunds[refund.ID] = refund
	d.recordPayEventLocked("refund.recorded", refund.IntentID, refund.ID, intent.Merchant, refund.Amount, refund.Currency, refund.IdempotencyKey, now)
	err := d.persistSnapshotLocked()
	d.recordPersistenceErrorLocked(err)
	return refund, err
}

func (d *Devnet) Refund(id string) (RefundRecord, bool) {
	d.mu.RLock()
	defer d.mu.RUnlock()
	refund, ok := d.refunds[strings.TrimSpace(id)]
	return refund, ok
}

func (d *Devnet) CompleteRefund(refundID, transactionHash, idempotencyKey string) (RefundRecord, error) {
	refundID = strings.TrimSpace(refundID)
	transactionHash = strings.TrimSpace(transactionHash)
	idempotencyKey = strings.TrimSpace(idempotencyKey)
	if refundID == "" {
		return RefundRecord{}, errors.New("refundId is required")
	}
	if !transactionHashPattern.MatchString(transactionHash) || transactionHash != strings.ToLower(transactionHash) {
		return RefundRecord{}, errors.New("transactionHash must be canonical lowercase 32-byte hex")
	}
	if idempotencyKey == "" || len(idempotencyKey) > 128 {
		return RefundRecord{}, errors.New("idempotencyKey must contain 1 to 128 characters")
	}

	d.mu.Lock()
	defer d.mu.Unlock()
	refund, ok := d.refunds[refundID]
	if !ok {
		return RefundRecord{}, errors.New("refund not found")
	}
	if refund.Status == "completed" {
		if refund.TransactionHash == transactionHash && refund.CompletionIdempotencyKey == idempotencyKey {
			return refund, nil
		}
		if refund.CompletionIdempotencyKey == idempotencyKey {
			return RefundRecord{}, errors.New("idempotencyKey was already used with a different refund transaction")
		}
		return RefundRecord{}, errors.New("refund is already completed")
	}
	if refund.Status != "recorded" {
		return RefundRecord{}, errors.New("refund is not eligible for completion")
	}
	intent, ok := d.payIntents[refund.IntentID]
	if !ok {
		return RefundRecord{}, errors.New("refund payment intent is unavailable")
	}
	var settlement PaySettlement
	for _, candidate := range d.paySettlements {
		if candidate.IntentID != refund.IntentID || candidate.Status != "paid" {
			continue
		}
		if settlement.ID != "" {
			return RefundRecord{}, errors.New("refund payment intent has multiple paid settlements")
		}
		settlement = candidate
	}
	if settlement.ID == "" {
		return RefundRecord{}, errors.New("refund requires a paid invoice settlement")
	}
	invoice, ok := d.invoices[settlement.InvoiceID]
	if !ok || invoice.IntentID != refund.IntentID || invoice.Status != "paid" || settlement.Amount != intent.Amount || settlement.Currency != refund.Currency {
		return RefundRecord{}, errors.New("refund paid settlement authority is inconsistent")
	}
	for _, candidate := range d.paySettlements {
		if candidate.TransactionHash == transactionHash {
			return RefundRecord{}, errors.New("transactionHash is already bound to an invoice settlement")
		}
	}
	for _, candidate := range d.refunds {
		if candidate.ID != refund.ID && candidate.TransactionHash == transactionHash {
			return RefundRecord{}, errors.New("transactionHash is already bound to another refund")
		}
	}
	var completedBefore int64
	for _, candidate := range d.refunds {
		if candidate.IntentID != refund.IntentID || candidate.Status != "completed" {
			continue
		}
		if candidate.Amount <= 0 || candidate.Amount > settlement.Amount-completedBefore {
			return RefundRecord{}, errors.New("completed refunds exceed paid settlement authority")
		}
		completedBefore += candidate.Amount
	}
	if refund.Amount > settlement.Amount-completedBefore {
		return RefundRecord{}, errors.New("refund exceeds remaining paid settlement amount")
	}
	tx, found := d.transactionLocked(transactionHash)
	if !found || tx.BlockNum == 0 || tx.BlockHash == "" {
		return RefundRecord{}, errors.New("refund transaction is not committed")
	}
	_, payoutCanonical, err := normalizePayAddress(settlement.PayoutAddress)
	if err != nil {
		return RefundRecord{}, errors.New("refund merchant payout address is invalid")
	}
	_, payerCanonical, err := normalizePayAddress(settlement.Payer)
	if err != nil {
		return RefundRecord{}, errors.New("refund payer address is invalid")
	}
	if tx.Type != "transfer" || tx.From != payoutCanonical || tx.To != payerCanonical || tx.Amount != refund.Amount || tx.Fee != 1 {
		return RefundRecord{}, errors.New("refund transaction does not match merchant, payer, amount, and native fee")
	}
	if tx.Timestamp.Before(refund.CreatedAt) || tx.Timestamp.Before(settlement.CreatedAt) {
		return RefundRecord{}, errors.New("refund transaction predates refund authority")
	}

	now := time.Now().UTC()
	refund.InvoiceID = settlement.InvoiceID
	refund.SettlementID = settlement.ID
	refund.Merchant = settlement.Merchant
	refund.PayoutAddress = settlement.PayoutAddress
	refund.Payer = settlement.Payer
	refund.Status = "completed"
	refund.TransactionHash = transactionHash
	refund.BlockNumber = tx.BlockNum
	refund.CompletedAt = &now
	refund.CompletionIdempotencyKey = idempotencyKey
	refund.AuditHash = payRefundAuditHash(refund)
	d.refunds[refund.ID] = refund

	completed := completedBefore + refund.Amount
	status := "partially_refunded"
	if completed == settlement.Amount {
		status = "refunded"
	}
	intent.RefundedAmount = completed
	intent.RefundStatus = status
	d.payIntents[intent.ID] = intent
	invoice.RefundedAmount = completed
	invoice.RefundStatus = status
	d.invoices[invoice.ID] = invoice
	d.recordPayRefundCompletionEventLocked(refund)
	err = d.persistSnapshotLocked()
	d.recordPersistenceErrorLocked(err)
	return refund, err
}

func (d *Devnet) SignWebhook(intentID, eventType, signingKey string) (WebhookSignature, error) {
	return d.SignWebhookWithIdempotency(intentID, eventType, signingKey, "")
}

func (d *Devnet) SignWebhookWithIdempotency(intentID, eventType, signingKey, idempotencyKey string) (WebhookSignature, error) {
	intentID = strings.TrimSpace(intentID)
	eventType = strings.TrimSpace(eventType)
	signingKey = strings.TrimSpace(signingKey)
	idempotencyKey = strings.TrimSpace(idempotencyKey)
	if intentID == "" || eventType == "" || signingKey == "" {
		return WebhookSignature{}, errors.New("intentId, eventType, and signingKey are required")
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	intent, ok := d.payIntents[intentID]
	if !ok {
		return WebhookSignature{}, errors.New("payment intent not found")
	}
	if existing, ok := d.findWebhookByIdempotencyLocked(intentID, eventType, idempotencyKey); ok {
		return existing, nil
	}
	signedAt := time.Now().UTC()
	eventID := hashParts("event", intentID, eventType, fmt.Sprint(signedAt.UnixNano()))[:24]
	payload := strings.Join([]string{eventID, intentID, eventType, signedAt.Format(time.RFC3339Nano)}, ".")
	mac := hmac.New(sha256.New, []byte(signingKey))
	_, _ = mac.Write([]byte(payload))
	payloadHash := hashParts("webhook-payload", payload)
	signature := WebhookSignature{EventID: eventID, IntentID: intentID, EventType: eventType, Signature: hex.EncodeToString(mac.Sum(nil)), PayloadHash: payloadHash, SignedAt: signedAt, Algorithm: "hmac-sha256", IdempotencyKey: idempotencyKey, ReplaySafe: idempotencyKey != ""}
	d.webhookSignatures[eventID] = signature
	d.recordPayEventLocked("webhook.signed", intentID, eventID, intent.Merchant, 0, intent.Currency, idempotencyKey, signedAt)
	err := d.persistSnapshotLocked()
	d.recordPersistenceErrorLocked(err)
	return signature, err
}

func (d *Devnet) WebhookSignature(eventID string) (WebhookSignature, bool) {
	d.mu.RLock()
	defer d.mu.RUnlock()
	signature, ok := d.webhookSignatures[eventID]
	return signature, ok
}

func (d *Devnet) PayEvent(id string) (PayEvent, bool) {
	d.mu.RLock()
	defer d.mu.RUnlock()
	event, ok := d.payEvents[id]
	return event, ok
}

func (d *Devnet) PayEvents(intentID string) []PayEvent {
	d.mu.RLock()
	defer d.mu.RUnlock()
	events := make([]PayEvent, 0)
	for _, event := range d.payEvents {
		if intentID == "" || event.IntentID == intentID {
			events = append(events, event)
		}
	}
	sort.Slice(events, func(i, j int) bool { return events[i].CreatedAt.Before(events[j].CreatedAt) })
	return events
}

func (d *Devnet) AddRiskLabel(subject, label string, riskWeightBps int64, source string) (RiskLabel, error) {
	return d.AddRiskLabelFromInput(RiskLabelInput{
		Subject:       subject,
		Label:         label,
		RiskWeightBps: riskWeightBps,
		Source:        source,
		EvidenceHash:  hashParts("legacy-risk-label", subject, label, source),
	})
}

func (d *Devnet) AddRiskLabelFromInput(input RiskLabelInput) (RiskLabel, error) {
	input.Subject = strings.TrimSpace(input.Subject)
	input.SubjectType = strings.ToLower(strings.TrimSpace(input.SubjectType))
	input.Address = strings.TrimSpace(input.Address)
	input.Label = strings.TrimSpace(input.Label)
	input.LabelType = strings.TrimSpace(input.LabelType)
	input.Severity = strings.TrimSpace(input.Severity)
	input.Source = strings.TrimSpace(input.Source)
	input.EvidenceHash = strings.TrimSpace(input.EvidenceHash)
	input.DisputeStatus = strings.TrimSpace(input.DisputeStatus)
	input.LegalStatusUnderYNXChainLaw = strings.TrimSpace(input.LegalStatusUnderYNXChainLaw)
	input.RejectedExternalRequestReference = strings.TrimSpace(input.RejectedExternalRequestReference)
	input.AssetEffect = strings.TrimSpace(input.AssetEffect)
	if input.SubjectType == "" {
		input.SubjectType = "address"
	}
	if input.SubjectType != "address" && input.SubjectType != "transaction" {
		return RiskLabel{}, errors.New("subjectType must be address or transaction")
	}
	if input.Subject == "" && input.Address != "" && input.SubjectType == "address" {
		input.Subject = input.Address
	}
	if input.Address == "" && input.SubjectType == "address" {
		input.Address = input.Subject
	}
	if input.Subject == "" || input.Label == "" {
		return RiskLabel{}, errors.New("subject/address and label are required")
	}
	if input.SubjectType == "transaction" {
		if input.Address != "" {
			return RiskLabel{}, errors.New("address must be empty for transaction risk labels")
		}
		if !transactionHashPattern.MatchString(input.Subject) {
			return RiskLabel{}, errors.New("transaction risk label subject must be a 32-byte transaction hash")
		}
		if _, ok := d.Transaction(input.Subject); !ok {
			return RiskLabel{}, errors.New("transaction risk label subject was not found on chain")
		}
	}
	if input.Source == "" {
		return RiskLabel{}, errors.New("source is required")
	}
	if input.EvidenceHash == "" {
		return RiskLabel{}, errors.New("evidenceHash is required")
	}
	if input.RiskWeightBps < 0 || input.RiskWeightBps > 10000 {
		return RiskLabel{}, errors.New("riskWeightBps must be between 0 and 10000")
	}
	if input.ConfidenceBps < 0 || input.ConfidenceBps > 10000 {
		return RiskLabel{}, errors.New("confidenceBps must be between 0 and 10000")
	}
	if input.ConfidenceBps == 0 {
		input.ConfidenceBps = 5000
	}
	if input.LabelType == "" {
		input.LabelType = "risk"
	}
	if input.Severity == "" {
		input.Severity = severityForRiskWeight(input.RiskWeightBps)
	}
	if input.DisputeStatus == "" {
		input.DisputeStatus = "not_disputed"
	}
	if input.LegalStatusUnderYNXChainLaw == "" {
		input.LegalStatusUnderYNXChainLaw = "advisory_label_only_not_criminal_determination"
	}
	if input.AssetEffect == "" {
		input.AssetEffect = "none_advisory_only"
	}
	if input.AssetEffect != "none_advisory_only" {
		return RiskLabel{}, errors.New("risk labels cannot freeze, seize, confiscate, or transfer assets")
	}
	appealAvailable := true
	if input.AppealAvailable != nil {
		appealAvailable = *input.AppealAvailable
	}
	if !appealAvailable {
		return RiskLabel{}, errors.New("appealAvailable must remain true for Trust risk labels")
	}
	now := time.Now().UTC()
	var expiresAt *time.Time
	if input.ExpiryHours > 0 {
		expiry := now.Add(time.Duration(input.ExpiryHours) * time.Hour)
		expiresAt = &expiry
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	risk := RiskLabel{
		ID:                               hashParts("risk-label", input.Subject, input.Label, input.Source, fmt.Sprint(now.UnixNano()))[:24],
		Subject:                          input.Subject,
		SubjectType:                      input.SubjectType,
		Address:                          input.Address,
		Label:                            input.Label,
		LabelType:                        input.LabelType,
		Severity:                         input.Severity,
		RiskWeightBps:                    input.RiskWeightBps,
		ConfidenceBps:                    input.ConfidenceBps,
		Source:                           input.Source,
		EvidenceHash:                     input.EvidenceHash,
		CreatedAt:                        now,
		UpdatedAt:                        now,
		ExpiresAt:                        expiresAt,
		ReviewRequired:                   input.ReviewRequired,
		AppealAvailable:                  appealAvailable,
		DisputeStatus:                    input.DisputeStatus,
		LegalStatusUnderYNXChainLaw:      input.LegalStatusUnderYNXChainLaw,
		RejectedExternalRequestReference: input.RejectedExternalRequestReference,
		AssetEffect:                      input.AssetEffect,
	}
	d.riskLabels[input.Subject] = append(d.riskLabels[input.Subject], risk)
	err := d.persistSnapshotLocked()
	d.recordPersistenceErrorLocked(err)
	return risk, err
}

func RequestValidityRules() []RequestValidityRule {
	out := make([]RequestValidityRule, len(requestValidityRules))
	copy(out, requestValidityRules)
	return out
}

func (d *Devnet) EvidencePacket(subject string) (EvidencePacket, error) {
	if subject == "" {
		return EvidencePacket{}, errors.New("subject is required")
	}
	trace, err := d.TrustTrace(subject)
	if err != nil {
		return EvidencePacket{}, err
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	related := make([]Transaction, 0)
	for _, block := range d.blocks {
		for _, tx := range block.Transactions {
			if tx.From == subject || tx.To == subject {
				related = append(related, tx)
			}
		}
	}
	for _, tx := range d.pending {
		if tx.From == subject || tx.To == subject {
			related = append(related, tx)
		}
	}
	labels := append([]RiskLabel(nil), d.riskLabels[subject]...)
	generatedAt := time.Now().UTC()
	packet := EvidencePacket{
		ID:          hashParts("evidence", subject, fmt.Sprint(time.Now().UnixNano()))[:24],
		Subject:     subject,
		Trace:       trace,
		Labels:      labels,
		RiskSummary: trustRiskSummary(subject, labels, generatedAt),
		RelatedTxs:  related,
		GeneratedAt: generatedAt,
		ExportNotes: []string{
			"JSON evidence is generated from local devnet state.",
			"PDF export is a deterministic local evidence rendering for reviewer smoke tests.",
			"Risk scoring is advisory-only and cannot freeze, seize, confiscate, transfer, or criminally classify assets or users.",
			"Expired labels and labels below 5000 confidence bps are listed for reviewer context but are not treated as conclusive risk.",
		},
	}
	payload, _ := json.Marshal(packet)
	packet.JSONHash = hashParts("evidence-json", string(payload))
	d.evidencePackets[packet.ID] = packet
	err = d.persistSnapshotLocked()
	d.recordPersistenceErrorLocked(err)
	return packet, err
}

func (d *Devnet) StoredEvidencePacket(id string) (EvidencePacket, bool) {
	d.mu.RLock()
	defer d.mu.RUnlock()
	packet, ok := d.evidencePackets[id]
	return packet, ok
}

func (d *Devnet) CreateGovernanceRequest(input GovernanceRequestInput) (GovernanceRequest, error) {
	input.Requester = strings.TrimSpace(input.Requester)
	input.Subject = strings.TrimSpace(input.Subject)
	input.Action = strings.TrimSpace(input.Action)
	input.AssetType = strings.TrimSpace(input.AssetType)
	input.Scope = strings.TrimSpace(input.Scope)
	input.Description = strings.TrimSpace(input.Description)
	if input.Requester == "" || input.Subject == "" || input.Action == "" {
		return GovernanceRequest{}, errors.New("requester, subject, and action are required")
	}
	classification, reasons, notice, ruleIDs := ClassifyGovernanceRequest(input)
	now := time.Now().UTC()
	status := "pending_review"
	if isRejectedClassification(classification) {
		status = "rejected"
	} else if classification == RequestRequiresUserNotice {
		status = "notice_required"
	}
	req := GovernanceRequest{
		ID:                  hashParts("governance-request", input.Requester, input.Subject, input.Action, fmt.Sprint(now.UnixNano()))[:24],
		Requester:           input.Requester,
		Subject:             input.Subject,
		Action:              input.Action,
		AssetType:           normalizeLower(input.AssetType),
		Scope:               input.Scope,
		Description:         input.Description,
		Evidence:            cleanStrings(input.Evidence),
		Classification:      classification,
		Status:              status,
		Reasons:             reasons,
		RuleIDs:             ruleIDs,
		RequiresAppeal:      true,
		RequiresUserNotice:  notice,
		NativeYNXTProtected: isNativeYNXT(input.AssetType),
		CreatedAt:           now,
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	entry := d.newTransparencyEntryLocked("governance_request", req.ID, "", req.Subject, req.Action, req.Classification, req.Status, req.Reasons)
	req.TransparencyEntryID = entry.ID
	d.governanceRequests[req.ID] = req
	err := d.persistSnapshotLocked()
	d.recordPersistenceErrorLocked(err)
	return req, err
}

func (d *Devnet) GovernanceRequest(id string) (GovernanceRequest, bool) {
	d.mu.RLock()
	defer d.mu.RUnlock()
	req, ok := d.governanceRequests[id]
	return req, ok
}

func (d *Devnet) ReviewGovernanceRequest(id string) (GovernanceRequest, error) {
	return d.updateGovernanceRequestStatus(id, "governance_review", RequestRequiresReview, "reviewed", []string{"request requires governance review before any action can occur"})
}

func (d *Devnet) RejectGovernanceRequest(id string, reason string) (GovernanceRequest, error) {
	reasons := []string{"request rejected under YNX Chain Law"}
	if strings.TrimSpace(reason) != "" {
		reasons = append(reasons, strings.TrimSpace(reason))
	}
	return d.updateGovernanceRequestStatus(id, "governance_rejection", RequestRejected, "rejected", reasons)
}

func (d *Devnet) updateGovernanceRequestStatus(id, entryType string, classification RequestValidityStatus, status string, reasons []string) (GovernanceRequest, error) {
	if strings.TrimSpace(id) == "" {
		return GovernanceRequest{}, errors.New("request id is required")
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	req, ok := d.governanceRequests[id]
	if !ok {
		return GovernanceRequest{}, errors.New("governance request not found")
	}
	now := time.Now().UTC()
	req.Classification = classification
	req.Status = status
	req.Reasons = appendUnique(req.Reasons, reasons...)
	if status == "reviewed" {
		req.ReviewedAt = &now
	}
	if status == "rejected" {
		req.RejectedAt = &now
	}
	entry := d.newTransparencyEntryLocked(entryType, req.ID, "", req.Subject, req.Action, req.Classification, req.Status, req.Reasons)
	req.TransparencyEntryID = entry.ID
	d.governanceRequests[id] = req
	err := d.persistSnapshotLocked()
	d.recordPersistenceErrorLocked(err)
	return req, err
}

func (d *Devnet) CreateTrustAppeal(input TrustAppealInput) (TrustAppeal, error) {
	input.RequestID = strings.TrimSpace(input.RequestID)
	input.LabelID = strings.TrimSpace(input.LabelID)
	input.Subject = strings.TrimSpace(input.Subject)
	input.Appellant = strings.TrimSpace(input.Appellant)
	input.Claimant = strings.TrimSpace(input.Claimant)
	input.Reason = strings.TrimSpace(input.Reason)
	if input.Claimant == "" {
		input.Claimant = input.Appellant
	}
	if input.Subject == "" || input.Appellant == "" || input.Reason == "" {
		return TrustAppeal{}, errors.New("subject, appellant, and reason are required")
	}
	if input.RequestID == "" && input.LabelID == "" {
		return TrustAppeal{}, errors.New("requestId or labelId is required")
	}
	now := time.Now().UTC()
	appeal := TrustAppeal{
		ID:        hashParts("trust-appeal", input.Subject, input.Appellant, fmt.Sprint(now.UnixNano()))[:24],
		RequestID: input.RequestID,
		LabelID:   input.LabelID,
		Subject:   input.Subject,
		Appellant: input.Appellant,
		Claimant:  input.Claimant,
		Reason:    input.Reason,
		Evidence:  cleanStrings(input.Evidence),
		Status:    "SUBMITTED",
		CreatedAt: now,
		UpdatedAt: now,
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	if appeal.RequestID != "" {
		req, ok := d.governanceRequests[appeal.RequestID]
		if !ok {
			return TrustAppeal{}, errors.New("governance request not found for appeal")
		}
		if req.Subject != "" && req.Subject != appeal.Subject {
			return TrustAppeal{}, errors.New("appeal subject must match referenced governance request")
		}
	}
	if appeal.LabelID != "" && !d.riskLabelExistsLocked(appeal.Subject, appeal.LabelID) {
		return TrustAppeal{}, errors.New("trust label not found for appeal")
	}
	entry := d.newTransparencyEntryLocked("trust_appeal", appeal.RequestID, appeal.ID, appeal.Subject, "appeal", RequestRequiresReview, appeal.Status, []string{"appeal opened for human review and false-positive correction"})
	appeal.TransparencyEntryID = entry.ID
	d.trustAppeals[appeal.ID] = appeal
	err := d.persistSnapshotLocked()
	d.recordPersistenceErrorLocked(err)
	return appeal, err
}

func (d *Devnet) ResolveTrustAppeal(id string, input TrustAppealDecisionInput) (TrustAppeal, error) {
	input.Reviewer = strings.TrimSpace(input.Reviewer)
	input.Decision = strings.ToUpper(strings.TrimSpace(input.Decision))
	input.ResolutionReason = strings.TrimSpace(input.ResolutionReason)
	if id == "" || input.Reviewer == "" || input.Decision == "" || input.ResolutionReason == "" {
		return TrustAppeal{}, errors.New("appeal id, reviewer, decision, and resolutionReason are required")
	}
	allowed := map[string]struct{}{
		"UNDER_REVIEW":        {},
		"NEEDS_MORE_EVIDENCE": {},
		"ACCEPTED":            {},
		"REJECTED":            {},
		"LABEL_REMOVED":       {},
		"LABEL_REDUCED":       {},
	}
	if _, ok := allowed[input.Decision]; !ok {
		return TrustAppeal{}, errors.New("decision must be UNDER_REVIEW, NEEDS_MORE_EVIDENCE, ACCEPTED, REJECTED, LABEL_REMOVED, or LABEL_REDUCED")
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	appeal, ok := d.trustAppeals[id]
	if !ok {
		return TrustAppeal{}, errors.New("trust appeal not found")
	}
	now := time.Now().UTC()
	appeal.Status = input.Decision
	appeal.Reviewer = input.Reviewer
	appeal.Decision = input.Decision
	appeal.ResolutionReason = input.ResolutionReason
	appeal.UpdatedAt = now
	if input.Decision == "LABEL_REMOVED" || input.Decision == "ACCEPTED" {
		correction := newRiskLabelLocked(RiskLabelInput{Subject: appeal.Subject, Address: appeal.Subject, Label: "false-positive-corrected", LabelType: "appeal_correction", Severity: "none", RiskWeightBps: 0, ConfidenceBps: 10000, Source: "appeal:" + appeal.ID, EvidenceHash: hashParts("appeal-resolution", appeal.ID, appeal.ResolutionReason), ReviewRequired: false, DisputeStatus: "resolved", LegalStatusUnderYNXChainLaw: "false_positive_corrected_by_appeal", RejectedExternalRequestReference: appeal.RequestID, AssetEffect: "none_advisory_only"}, now)
		d.riskLabels[appeal.Subject] = append(d.riskLabels[appeal.Subject], correction)
	}
	if input.Decision == "LABEL_REDUCED" {
		correction := newRiskLabelLocked(RiskLabelInput{Subject: appeal.Subject, Address: appeal.Subject, Label: "risk-reduced-after-appeal", LabelType: "appeal_correction", Severity: "low", RiskWeightBps: 100, ConfidenceBps: 10000, Source: "appeal:" + appeal.ID, EvidenceHash: hashParts("appeal-resolution", appeal.ID, appeal.ResolutionReason), ReviewRequired: false, DisputeStatus: "resolved", LegalStatusUnderYNXChainLaw: "risk_reduced_by_appeal_not_criminal_determination", RejectedExternalRequestReference: appeal.RequestID, AssetEffect: "none_advisory_only"}, now)
		d.riskLabels[appeal.Subject] = append(d.riskLabels[appeal.Subject], correction)
	}
	entry := d.newTransparencyEntryLocked("appeal_resolution", appeal.RequestID, appeal.ID, appeal.Subject, "appeal_resolution", RequestRequiresReview, appeal.Status, []string{appeal.ResolutionReason})
	appeal.TransparencyEntryID = entry.ID
	d.trustAppeals[id] = appeal
	err := d.persistSnapshotLocked()
	d.recordPersistenceErrorLocked(err)
	return appeal, err
}

func (d *Devnet) TrustAppeal(id string) (TrustAppeal, bool) {
	d.mu.RLock()
	defer d.mu.RUnlock()
	appeal, ok := d.trustAppeals[id]
	return appeal, ok
}

func (d *Devnet) riskLabelExistsLocked(subject, labelID string) bool {
	for _, label := range d.riskLabels[subject] {
		if label.ID == labelID {
			return true
		}
	}
	return false
}

func (d *Devnet) CreateTrackingPolicyReview(input TrackingPolicyReviewInput) (TrackingPolicyReview, error) {
	input.Requester = strings.TrimSpace(input.Requester)
	input.Subject = strings.TrimSpace(input.Subject)
	input.Purpose = strings.TrimSpace(input.Purpose)
	input.QueryType = strings.TrimSpace(input.QueryType)
	input.Scope = strings.TrimSpace(input.Scope)
	input.Description = strings.TrimSpace(input.Description)
	if input.Requester == "" || input.Subject == "" || input.Purpose == "" || input.QueryType == "" {
		return TrackingPolicyReview{}, errors.New("requester, subject, purpose, and queryType are required")
	}
	classification, status, reasons, ruleIDs := ClassifyTrackingPolicyReview(input)
	now := time.Now().UTC()
	var expiresAt *time.Time
	if input.ExpiryHours > 0 {
		expiry := now.Add(time.Duration(input.ExpiryHours) * time.Hour)
		expiresAt = &expiry
	}
	review := TrackingPolicyReview{
		ID:               hashParts("tracking-review", input.Requester, input.Subject, input.Purpose, fmt.Sprint(now.UnixNano()))[:24],
		Requester:        input.Requester,
		Subject:          input.Subject,
		Purpose:          input.Purpose,
		QueryType:        input.QueryType,
		Scope:            input.Scope,
		Description:      input.Description,
		Evidence:         cleanStrings(input.Evidence),
		Institutional:    input.Institutional,
		Sensitive:        input.Sensitive,
		MinimumNecessary: input.MinimumNecessary,
		Classification:   classification,
		Status:           status,
		Reasons:          reasons,
		RuleIDs:          ruleIDs,
		ConfidenceBps:    input.ConfidenceBps,
		LabelExpiresAt:   expiresAt,
		AppealPath:       "/trust/appeals",
		CreatedAt:        now,
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	entry := d.newTransparencyEntryLocked("tracking_policy_review", review.ID, "", review.Subject, review.QueryType, review.Classification, review.Status, review.Reasons)
	review.TransparencyEntryID = entry.ID
	d.trackingReviews[review.ID] = review
	err := d.persistSnapshotLocked()
	d.recordPersistenceErrorLocked(err)
	return review, err
}

func (d *Devnet) TrackingPolicyReview(id string) (TrackingPolicyReview, bool) {
	d.mu.RLock()
	defer d.mu.RUnlock()
	review, ok := d.trackingReviews[id]
	return review, ok
}

func (d *Devnet) RequestAIPermission(input AIPermissionInput) (AIPermissionGrant, error) {
	input.SessionID = strings.TrimSpace(input.SessionID)
	input.Requester = strings.TrimSpace(input.Requester)
	input.Scope = normalizeLower(input.Scope)
	input.Purpose = strings.TrimSpace(input.Purpose)
	if input.SessionID == "" || input.Requester == "" || input.Scope == "" || input.Purpose == "" {
		return AIPermissionGrant{}, errors.New("sessionId, requester, scope, and purpose are required")
	}
	now := time.Now().UTC()
	expiryHours := input.ExpiryHours
	if expiryHours <= 0 {
		expiryHours = 1
	}
	grant := AIPermissionGrant{
		ID:        hashParts("ai-permission", input.SessionID, input.Requester, input.Scope, fmt.Sprint(now.UnixNano()))[:24],
		SessionID: input.SessionID,
		Requester: input.Requester,
		Scope:     input.Scope,
		Purpose:   input.Purpose,
		Status:    "active",
		CreatedAt: now,
		ExpiresAt: now.Add(time.Duration(expiryHours) * time.Hour),
	}
	grant.AuditHash = hashParts("ai-permission-audit", grant.ID, grant.SessionID, grant.Requester, grant.Scope, grant.Purpose, grant.Status, grant.ExpiresAt.Format(time.RFC3339Nano))
	d.mu.Lock()
	defer d.mu.Unlock()
	d.aiPermissions[grant.ID] = grant
	err := d.persistSnapshotLocked()
	d.recordPersistenceErrorLocked(err)
	return grant, err
}

func (d *Devnet) AIPermission(id string) (AIPermissionGrant, bool) {
	d.mu.RLock()
	defer d.mu.RUnlock()
	grant, ok := d.aiPermissions[id]
	return grant, ok
}

func (d *Devnet) AIPermissions(sessionID string) []AIPermissionGrant {
	d.mu.RLock()
	defer d.mu.RUnlock()
	permissions := make([]AIPermissionGrant, 0)
	for _, grant := range d.aiPermissions {
		if sessionID == "" || grant.SessionID == sessionID {
			permissions = append(permissions, grant)
		}
	}
	sort.Slice(permissions, func(i, j int) bool { return permissions[i].CreatedAt.Before(permissions[j].CreatedAt) })
	return permissions
}

func (d *Devnet) ProposeAIAction(input AIActionProposalInput) (AIActionProposal, error) {
	input.SessionID = strings.TrimSpace(input.SessionID)
	input.Requester = strings.TrimSpace(input.Requester)
	input.Scope = normalizeLower(input.Scope)
	input.ActionType = normalizeLower(input.ActionType)
	input.Description = strings.TrimSpace(input.Description)
	if input.SessionID == "" || input.Requester == "" || input.Scope == "" || input.ActionType == "" || input.Description == "" {
		return AIActionProposal{}, errors.New("sessionId, requester, scope, actionType, and description are required")
	}
	now := time.Now().UTC()
	expiryHours := input.ExpiryHours
	if expiryHours <= 0 {
		expiryHours = 1
	}
	sensitive, reasons := classifyAIActionSensitivity(input)
	proposal := AIActionProposal{
		ID:               hashParts("ai-action", input.SessionID, input.Requester, input.ActionType, fmt.Sprint(now.UnixNano()))[:24],
		SessionID:        input.SessionID,
		Requester:        input.Requester,
		Scope:            input.Scope,
		ActionType:       input.ActionType,
		Description:      input.Description,
		Status:           "pending_approval",
		Executable:       false,
		Sensitive:        sensitive,
		RequiresApproval: sensitive,
		Reasons:          reasons,
		CreatedAt:        now,
		ExpiresAt:        now.Add(time.Duration(expiryHours) * time.Hour),
	}
	if !sensitive {
		proposal.Status = "logged"
		proposal.Executable = true
		proposal.Reasons = []string{"non-sensitive AI action is logged for audit"}
	}
	proposal.AuditHash = aiActionAuditHash(proposal)
	d.mu.Lock()
	defer d.mu.Unlock()
	classification := RequestRequiresReview
	if !proposal.RequiresApproval {
		classification = RequestValidUnderYNXChainLaw
	}
	entry := d.newTransparencyEntryLocked("ai_action_proposal", proposal.ID, "", proposal.Requester, proposal.ActionType, classification, proposal.Status, proposal.Reasons)
	proposal.TransparencyEntryID = entry.ID
	d.aiActions[proposal.ID] = proposal
	err := d.persistSnapshotLocked()
	d.recordPersistenceErrorLocked(err)
	return proposal, err
}

func (d *Devnet) ApproveAIAction(id string, input AIActionApprovalInput) (AIActionProposal, error) {
	input.Approver = strings.TrimSpace(input.Approver)
	input.PermissionID = strings.TrimSpace(input.PermissionID)
	if strings.TrimSpace(id) == "" || input.Approver == "" || input.PermissionID == "" {
		return AIActionProposal{}, errors.New("action id, approver, and permissionId are required")
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	proposal, ok := d.aiActions[id]
	if !ok {
		return AIActionProposal{}, errors.New("AI action proposal not found")
	}
	if proposal.Status == "approved" && proposal.Executable {
		return proposal, nil
	}
	grant, ok := d.aiPermissions[input.PermissionID]
	if !ok {
		return AIActionProposal{}, errors.New("AI permission not found")
	}
	if !aiPermissionMatchesAction(grant, proposal, time.Now().UTC()) {
		return AIActionProposal{}, errors.New("AI permission does not match this action or is expired")
	}
	now := time.Now().UTC()
	proposal.PermissionID = grant.ID
	proposal.Status = "approved"
	proposal.Executable = true
	proposal.ApprovedAt = &now
	proposal.ApprovedBy = input.Approver
	proposal.Reasons = appendUnique(proposal.Reasons, "explicit scoped permission approved this sensitive AI action")
	proposal.AuditHash = aiActionAuditHash(proposal)
	entry := d.newTransparencyEntryLocked("ai_action_approval", proposal.ID, "", proposal.Requester, proposal.ActionType, RequestRequiresReview, proposal.Status, proposal.Reasons)
	proposal.TransparencyEntryID = entry.ID
	d.aiActions[id] = proposal
	err := d.persistSnapshotLocked()
	d.recordPersistenceErrorLocked(err)
	return proposal, err
}

func (d *Devnet) RejectAIAction(id string, input AIActionApprovalInput) (AIActionProposal, error) {
	input.Approver = strings.TrimSpace(input.Approver)
	if strings.TrimSpace(id) == "" || input.Approver == "" {
		return AIActionProposal{}, errors.New("action id and approver are required")
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	proposal, ok := d.aiActions[id]
	if !ok {
		return AIActionProposal{}, errors.New("AI action proposal not found")
	}
	now := time.Now().UTC()
	proposal.Status = "rejected"
	proposal.Executable = false
	proposal.RejectedAt = &now
	proposal.RejectedBy = input.Approver
	proposal.Reasons = appendUnique(proposal.Reasons, "AI action rejected by explicit reviewer decision")
	proposal.AuditHash = aiActionAuditHash(proposal)
	entry := d.newTransparencyEntryLocked("ai_action_rejection", proposal.ID, "", proposal.Requester, proposal.ActionType, RequestRejected, proposal.Status, proposal.Reasons)
	proposal.TransparencyEntryID = entry.ID
	d.aiActions[id] = proposal
	err := d.persistSnapshotLocked()
	d.recordPersistenceErrorLocked(err)
	return proposal, err
}

func (d *Devnet) AIAction(id string) (AIActionProposal, bool) {
	d.mu.RLock()
	defer d.mu.RUnlock()
	proposal, ok := d.aiActions[id]
	return proposal, ok
}

func (d *Devnet) AIActions(sessionID string) []AIActionProposal {
	d.mu.RLock()
	defer d.mu.RUnlock()
	actions := make([]AIActionProposal, 0)
	for _, proposal := range d.aiActions {
		if sessionID == "" || proposal.SessionID == sessionID {
			actions = append(actions, proposal)
		}
	}
	sort.Slice(actions, func(i, j int) bool { return actions[i].CreatedAt.Before(actions[j].CreatedAt) })
	return actions
}

func (d *Devnet) TransparencyReport() TransparencyReport {
	d.mu.RLock()
	defer d.mu.RUnlock()
	entries := make([]TransparencyEntry, 0, len(d.transparencyEntries))
	report := TransparencyReport{Network: d.cfg, GeneratedAt: time.Now().UTC(), TruthfulStatus: TruthfulStatus(d.cfg)}
	for _, entry := range d.transparencyEntries {
		entries = append(entries, entry)
		if entry.Status == "rejected" {
			report.RejectedCount++
		}
		if entry.Type == "trust_appeal" {
			report.AppealCount++
		}
		if entry.Classification == RequestRequiresReview || entry.Status == "reviewed" {
			report.ReviewCount++
		}
	}
	sort.Slice(entries, func(i, j int) bool { return entries[i].CreatedAt.Before(entries[j].CreatedAt) })
	report.Entries = entries
	report.EntryCount = len(entries)
	return report
}

func (d *Devnet) ResourceMarketPolicy() ResourceMarketPolicy {
	d.mu.RLock()
	defer d.mu.RUnlock()
	return d.resourcePolicy.withCurrentHash()
}

func (d *Devnet) ResourceQuote(address string, bandwidth, compute, aiCredits, trustCredits int64) (ResourceQuote, error) {
	d.mu.RLock()
	policy := d.resourcePolicy.withCurrentHash()
	d.mu.RUnlock()
	return ResourceQuoteForPolicy(policy, address, bandwidth, compute, aiCredits, trustCredits, time.Now().UTC().Add(time.Duration(policy.QuoteTTLSeconds)*time.Second))
}

func ResourceQuoteForPolicy(policy ResourceMarketPolicy, address string, bandwidth, compute, aiCredits, trustCredits int64, expiresAt time.Time) (ResourceQuote, error) {
	address = strings.TrimSpace(address)
	if address == "" {
		return ResourceQuote{}, errors.New("address is required")
	}
	if bandwidth < 0 || compute < 0 || aiCredits < 0 || trustCredits < 0 {
		return ResourceQuote{}, errors.New("resource amounts cannot be negative")
	}
	policy = policy.withCurrentHash()
	if err := policy.Validate(); err != nil {
		return ResourceQuote{}, err
	}
	if expiresAt.IsZero() {
		return ResourceQuote{}, errors.New("resource quote expiry is required")
	}
	bandwidthAmount, err := checkedResourcePrice(bandwidth/policy.BandwidthUnit, policy.BandwidthUnitPrice)
	if err != nil {
		return ResourceQuote{}, err
	}
	computeAmount, err := checkedResourcePrice(compute/policy.ComputeUnit, policy.ComputeUnitPrice)
	if err != nil {
		return ResourceQuote{}, err
	}
	aiAmount, err := checkedResourcePrice(aiCredits, policy.AICreditUnitPrice)
	if err != nil {
		return ResourceQuote{}, err
	}
	trustAmount, err := checkedResourcePrice(trustCredits, policy.TrustCreditUnitPrice)
	if err != nil {
		return ResourceQuote{}, err
	}
	breakdown := []ResourcePriceComponent{
		{Name: "bandwidth", Quantity: bandwidth, Unit: policy.BandwidthUnit, UnitPrice: policy.BandwidthUnitPrice, Amount: bandwidthAmount},
		{Name: "compute", Quantity: compute, Unit: policy.ComputeUnit, UnitPrice: policy.ComputeUnitPrice, Amount: computeAmount},
		{Name: "aiCredits", Quantity: aiCredits, Unit: 1, UnitPrice: policy.AICreditUnitPrice, Amount: aiAmount},
		{Name: "trustCredits", Quantity: trustCredits, Unit: 1, UnitPrice: policy.TrustCreditUnitPrice, Amount: trustAmount},
	}
	price := int64(0)
	for _, item := range breakdown {
		if item.Amount > math.MaxInt64-price {
			return ResourceQuote{}, errors.New("resource quote price overflow")
		}
		price += item.Amount
	}
	if price < policy.MinimumQuoteYNXT {
		price = policy.MinimumQuoteYNXT
	}
	return ResourceQuote{
		ID:               hashParts("resource-quote", policy.PolicyHash, address, fmt.Sprint(bandwidth), fmt.Sprint(compute), fmt.Sprint(aiCredits), fmt.Sprint(trustCredits), expiresAt.UTC().Format(time.RFC3339Nano))[:24],
		Address:          address,
		Bandwidth:        bandwidth,
		Compute:          compute,
		AICredits:        aiCredits,
		TrustCredits:     trustCredits,
		PriceYNXT:        price,
		PolicyID:         policy.ID,
		PolicyVersion:    policy.Version,
		PolicyHash:       policy.PolicyHash,
		GovernanceStatus: policy.GovernanceStatus,
		PricingBreakdown: breakdown,
		ExpiresAt:        expiresAt.UTC(),
		TruthfulNotes:    []string{"Quote is computed from inspectable Resource Market policy.", "Public market pricing must expose the same policy remotely before public proof can pass."},
	}, nil
}

func checkedResourcePrice(quantity, unitPrice int64) (int64, error) {
	if quantity < 0 || unitPrice < 0 || quantity > 0 && unitPrice > math.MaxInt64/quantity {
		return 0, errors.New("resource quote component overflow")
	}
	return quantity * unitPrice, nil
}

func (d *Devnet) DelegateResources(provider, beneficiary string, amount int64) (ResourceDelegation, Transaction, ResourceBalance, error) {
	if provider == "" {
		return ResourceDelegation{}, Transaction{}, ResourceBalance{}, errors.New("provider is required")
	}
	if beneficiary == "" {
		beneficiary = provider
	}
	if amount <= 0 {
		return ResourceDelegation{}, Transaction{}, ResourceBalance{}, errors.New("amount must be positive")
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	if err := d.requireLegacyAccountLocked(provider); err != nil {
		return ResourceDelegation{}, Transaction{}, ResourceBalance{}, err
	}
	delegation, tx, balance, err := d.applyResourceDelegationLocked(provider, beneficiary, amount)
	if err != nil {
		return ResourceDelegation{}, Transaction{}, ResourceBalance{}, err
	}
	err = d.persistSnapshotLocked()
	d.recordPersistenceErrorLocked(err)
	return delegation, tx, balance, err
}

func (d *Devnet) applyResourceDelegationLocked(provider, beneficiary string, amount int64) (ResourceDelegation, Transaction, ResourceBalance, error) {
	policy := d.resourcePolicy.withCurrentHash()
	if err := policy.Validate(); err != nil {
		return ResourceDelegation{}, Transaction{}, ResourceBalance{}, err
	}
	providerAccount := d.account(provider)
	if providerAccount.Balance < amount {
		return ResourceDelegation{}, Transaction{}, ResourceBalance{}, errors.New("insufficient balance for resource delegation")
	}
	beneficiaryAccount := d.account(beneficiary)
	providerAccount.Balance -= amount
	providerAccount.Nonce++
	beneficiaryAccount.Staked += amount
	delegation := ResourceDelegation{
		ID:            hashParts("resource-delegation", provider, beneficiary, fmt.Sprint(amount), fmt.Sprint(time.Now().UnixNano()))[:24],
		Provider:      provider,
		Beneficiary:   beneficiary,
		AmountYNXT:    amount,
		Bandwidth:     amount / policy.BandwidthStakeDivisor,
		Compute:       amount / policy.ComputeStakeDivisor,
		AICredits:     amount / policy.AICreditStakeDivisor,
		TrustCredits:  amount / policy.TrustStakeDivisor,
		PolicyID:      policy.ID,
		PolicyVersion: policy.Version,
		PolicyHash:    policy.PolicyHash,
		Status:        "active",
		CreatedAt:     time.Now().UTC(),
	}
	d.resourceDelegations[delegation.ID] = delegation
	tx := d.newTxLocked("resource_delegate", provider, beneficiary, amount, 0, nil, "delegate YNXT into resource capacity")
	d.pending = append(d.pending, tx)
	return delegation, tx, resourceBalance(beneficiaryAccount, policy), nil
}

func (d *Devnet) ResourceDelegations(address string) []ResourceDelegation {
	d.mu.RLock()
	defer d.mu.RUnlock()
	delegations := make([]ResourceDelegation, 0)
	for _, delegation := range d.resourceDelegations {
		if address == "" || delegation.Provider == address || delegation.Beneficiary == address {
			delegations = append(delegations, delegation)
		}
	}
	sort.Slice(delegations, func(i, j int) bool { return delegations[i].CreatedAt.Before(delegations[j].CreatedAt) })
	return delegations
}

func (d *Devnet) RentResources(address, provider string, bandwidth, compute, aiCredits, trustCredits int64) (ResourceRental, ResourceBalance, error) {
	quote, err := d.ResourceQuote(address, bandwidth, compute, aiCredits, trustCredits)
	if err != nil {
		return ResourceRental{}, ResourceBalance{}, err
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	if err := d.requireLegacyAccountLocked(address); err != nil {
		return ResourceRental{}, ResourceBalance{}, err
	}
	rental, balance, err := d.applyResourceRentalLocked(provider, quote)
	if err != nil {
		return ResourceRental{}, ResourceBalance{}, err
	}
	err = d.persistSnapshotLocked()
	d.recordPersistenceErrorLocked(err)
	return rental, balance, err
}

func (d *Devnet) applyResourceRentalLocked(provider string, quote ResourceQuote) (ResourceRental, ResourceBalance, error) {
	address := quote.Address
	bandwidth, compute, aiCredits, trustCredits := quote.Bandwidth, quote.Compute, quote.AICredits, quote.TrustCredits
	if provider == "" {
		provider = ProtocolResourceProvider
	}
	if provider != ProtocolResourceProvider && d.activeDelegatedYNXTLocked(provider) <= 0 {
		return ResourceRental{}, ResourceBalance{}, errors.New("provider has no active delegated resources")
	}
	account := d.account(address)
	if account.Balance < quote.PriceYNXT {
		return ResourceRental{}, ResourceBalance{}, errors.New("insufficient balance for resource rental")
	}
	providerIncome := int64(0)
	policy := d.resourcePolicy.withCurrentHash()
	if err := policy.Validate(); err != nil {
		return ResourceRental{}, ResourceBalance{}, err
	}
	if provider != ProtocolResourceProvider {
		providerIncome = quote.PriceYNXT/10000*policy.ProviderShareBps + quote.PriceYNXT%10000*policy.ProviderShareBps/10000
	}
	protocolFee := quote.PriceYNXT - providerIncome
	account.Balance -= quote.PriceYNXT
	d.account(provider).Balance += providerIncome
	d.account(ProtocolResourceTreasury).Balance += protocolFee
	account.ResourceUsage.BandwidthUsed = maxInt64(0, account.ResourceUsage.BandwidthUsed-bandwidth)
	account.ResourceUsage.ComputeUsed = maxInt64(0, account.ResourceUsage.ComputeUsed-compute)
	account.ResourceUsage.AICreditsUsed = maxInt64(0, account.ResourceUsage.AICreditsUsed-aiCredits)
	account.ResourceUsage.TrustUsed = maxInt64(0, account.ResourceUsage.TrustUsed-trustCredits)
	rental := ResourceRental{
		ID:                 hashParts("resource-rental", quote.ID, provider, fmt.Sprint(time.Now().UnixNano()))[:24],
		QuoteID:            quote.ID,
		Address:            address,
		Provider:           provider,
		PriceYNXT:          quote.PriceYNXT,
		ProviderIncomeYNXT: providerIncome,
		ProtocolFeeYNXT:    protocolFee,
		PolicyID:           policy.ID,
		PolicyVersion:      policy.Version,
		PolicyHash:         policy.PolicyHash,
		GovernanceStatus:   policy.GovernanceStatus,
		Status:             "active",
		CreatedAt:          time.Now().UTC(),
		Bandwidth:          bandwidth,
		Compute:            compute,
		AICredits:          aiCredits,
		TrustCredits:       trustCredits,
	}
	d.resourceRentals[rental.ID] = rental
	if providerIncome > 0 {
		income := ResourceIncomeRecord{
			ID:            hashParts("resource-income", provider, rental.ID, fmt.Sprint(providerIncome))[:24],
			Provider:      provider,
			RentalID:      rental.ID,
			Source:        "resource-rental",
			Amount:        providerIncome,
			Currency:      d.cfg.NativeCurrencySymbol,
			PolicyID:      policy.ID,
			PolicyVersion: policy.Version,
			PolicyHash:    policy.PolicyHash,
			CreatedAt:     time.Now().UTC(),
		}
		d.resourceIncome[income.ID] = income
	}
	if protocolFee > 0 {
		income := ResourceIncomeRecord{
			ID:            hashParts("resource-income", ProtocolResourceTreasury, rental.ID, fmt.Sprint(protocolFee))[:24],
			Provider:      ProtocolResourceTreasury,
			RentalID:      rental.ID,
			Source:        "protocol-resource-fee",
			Amount:        protocolFee,
			Currency:      d.cfg.NativeCurrencySymbol,
			PolicyID:      policy.ID,
			PolicyVersion: policy.Version,
			PolicyHash:    policy.PolicyHash,
			CreatedAt:     time.Now().UTC(),
		}
		d.resourceIncome[income.ID] = income
	}
	return rental, resourceBalance(account, policy), nil
}

func (d *Devnet) ResourceIncome(address string) []ResourceIncomeRecord {
	d.mu.RLock()
	defer d.mu.RUnlock()
	income := make([]ResourceIncomeRecord, 0)
	for _, record := range d.resourceIncome {
		if address == "" || record.Provider == address {
			income = append(income, record)
		}
	}
	sort.Slice(income, func(i, j int) bool { return income[i].CreatedAt.Before(income[j].CreatedAt) })
	return income
}

func (d *Devnet) ResourceAnalytics() ResourceAnalytics {
	d.mu.RLock()
	defer d.mu.RUnlock()
	policy := d.resourcePolicy.withCurrentHash()
	analytics := ResourceAnalytics{Network: d.cfg, Policy: policy, PolicyID: policy.ID, PolicyVersion: policy.Version, PolicyHash: policy.PolicyHash, GovernanceStatus: policy.GovernanceStatus, TruthfulStatus: "local-devnet"}
	for _, delegation := range d.resourceDelegations {
		if delegation.Status == "active" {
			analytics.ActiveDelegationCount++
			analytics.DelegatedYNXT += delegation.AmountYNXT
		}
	}
	for _, rental := range d.resourceRentals {
		analytics.ResourceRentalCount++
		analytics.RentalVolumeYNXT += rental.PriceYNXT
		analytics.ProviderIncomeYNXT += rental.ProviderIncomeYNXT
		analytics.ProtocolFeeYNXT += rental.ProtocolFeeYNXT
	}
	for _, pool := range d.resourcePools {
		if pool.PoolType == "merchant" {
			analytics.MerchantPoolCount++
		} else if pool.PoolType == "dapp" {
			analytics.DAppPoolCount++
		}
		if pool.Status == "active" {
			analytics.ActiveSponsorPoolCount++
		}
	}
	for _, sponsorship := range d.resourceSponsorships {
		analytics.SponsorshipCount++
		analytics.SponsoredResources, _ = consumeResourceType(analytics.SponsoredResources, sponsorship.ResourceType, sponsorship.Amount)
	}
	analytics.ResourceIncomeRecordCount = len(d.resourceIncome)
	return analytics
}

func (d *Devnet) DeployContract(deployer, name, source string) (ContractArtifact, Transaction, error) {
	return d.DeployContractWithArgs(deployer, name, source, nil)
}

func (d *Devnet) DeployContractWithArgs(deployer, name, source string, constructorArgs []string) (ContractArtifact, Transaction, error) {
	if deployer == "" || name == "" || strings.TrimSpace(source) == "" {
		return ContractArtifact{}, Transaction{}, errors.New("deployer, name, and source are required")
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	if err := d.requireLegacyAccountLocked(deployer); err != nil {
		return ContractArtifact{}, Transaction{}, err
	}
	account := d.account(deployer)
	const fee int64 = 10
	if account.Balance < fee {
		return ContractArtifact{}, Transaction{}, errors.New("insufficient balance for contract deployment fee")
	}
	account.Balance -= fee
	account.Nonce++
	account.ResourceUsage.ComputeUsed += 5
	sourceHash := hashParts("source", source)
	address := "0x" + hashParts("contract", deployer, name, sourceHash, fmt.Sprint(time.Now().UnixNano()))[:40]
	artifact := buildContractArtifactWithArgs(address, deployer, name, source, false, nil, constructorArgs)
	d.contracts[artifact.Address] = artifact
	tx := d.newTxLocked("contract_deploy", deployer, artifact.Address, 0, fee, nil, "local devnet contract deployment")
	d.pending = append(d.pending, tx)
	err := d.persistSnapshotLocked()
	d.recordPersistenceErrorLocked(err)
	return artifact, tx, err
}

func (d *Devnet) VerifyContract(address, source string) (ContractArtifact, error) {
	if address == "" || strings.TrimSpace(source) == "" {
		return ContractArtifact{}, errors.New("address and source are required")
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	artifact, ok := d.contracts[address]
	if !ok {
		return ContractArtifact{}, errors.New("contract not found")
	}
	if artifact.SourceHash != hashParts("source", source) {
		return ContractArtifact{}, errors.New("source hash does not match deployed contract")
	}
	verifiedAt := time.Now().UTC()
	constructorArgs := append([]string(nil), artifact.ConstructorArgs...)
	verification := buildContractArtifactWithArgs(artifact.Address, artifact.Deployer, artifact.Name, source, true, &verifiedAt, constructorArgs)
	if verification.SourceHash != artifact.SourceHash || verification.BytecodeHash != artifact.BytecodeHash || verification.DeployedBytecodeHash != artifact.DeployedBytecodeHash || verification.ArtifactHash != artifact.ArtifactHash || verification.ArtifactKind != artifact.ArtifactKind || verification.CompilerConfigHash != artifact.CompilerConfigHash {
		return ContractArtifact{}, errors.New("verification identity differs from deployed contract")
	}
	if (verification.CompilerArtifact == nil) != (artifact.CompilerArtifact == nil) {
		return ContractArtifact{}, errors.New("verification compiler provenance differs from deployed contract")
	}
	if original, candidate := artifact.CompilerArtifact, verification.CompilerArtifact; original != nil {
		if original.SourceName != candidate.SourceName || original.ContractName != candidate.ContractName || original.BuildInfoID != candidate.BuildInfoID || original.ArtifactPath != candidate.ArtifactPath || original.BytecodeHash != candidate.BytecodeHash || original.DeployedBytecodeHash != candidate.DeployedBytecodeHash || original.ABIHash != candidate.ABIHash {
			return ContractArtifact{}, errors.New("verification compiler identity differs from deployed contract")
		}
	}
	// Public source verification updates evidence only. Replacing the deployed
	// artifact would reset executed storage to constructor values and could
	// replace code/ABI identity without the runtime mutation's authorization.
	artifact.Verified = verification.Verified
	artifact.VerifiedAt = verification.VerifiedAt
	artifact.VerifierStatus = verification.VerifierStatus
	artifact.ReproducibleBuild = verification.ReproducibleBuild
	artifact.ReproducibilityStatus = verification.ReproducibilityStatus
	artifact.DeployedBytecodeComparisonStatus = verification.DeployedBytecodeComparisonStatus
	d.contracts[address] = artifact
	err := d.persistSnapshotLocked()
	d.recordPersistenceErrorLocked(err)
	return artifact, err
}

func (d *Devnet) Contract(address string) (ContractArtifact, bool) {
	d.mu.RLock()
	defer d.mu.RUnlock()
	artifact, ok := d.contracts[address]
	return artifact, ok
}

// IDEContractCode returns the runtime bytecode recorded at local deployment.
func (d *Devnet) IDEContractCode(address string) (string, error) {
	artifact, exists := d.Contract(address)
	if !exists {
		return "0x", nil
	}
	if artifact.ArtifactKind != contractPinnedArtifactKind || artifact.CompilerArtifact == nil {
		return "", errors.New("contract has no Ethereum runtime bytecode representation")
	}

	compiled := artifact.CompilerArtifact
	runtime, ok := readHardhatRuntimeArtifact(compiled.ArtifactPath)
	if !ok {
		return "", errors.New("local deployed bytecode artifact is unavailable")
	}
	if !runtime.matchesDeployedBytecode(compiled) {
		return "", errIDEDeployedBytecodeMismatch
	}
	code := runtime.bytecode
	canonical := normalizeHex(code)
	if !strings.HasPrefix(code, "0x") || len(code) <= 2 || len(code)%2 != 0 || len(canonical) != len(code) {
		return "", errors.New("local deployed bytecode is not valid hexadecimal data")
	}
	return canonical, nil
}

func (d *Devnet) ContractVerification(address string) (ContractVerificationEvidence, bool) {
	d.mu.RLock()
	defer d.mu.RUnlock()
	artifact, ok := d.contracts[address]
	if !ok {
		return ContractVerificationEvidence{}, false
	}
	return contractVerificationEvidence(artifact), true
}

// ideCalldataSelector validates the full hex spelling and folds only the
// selector. The interpreter accepts either case in the remaining digits.
func ideCalldataSelector(digits string) string {
	const selectorLength = 2 * 4
	if len(digits) < selectorLength {
		return ""
	}
	for i := range len(digits) {
		digit := digits[i]
		lower := digit | 0x20
		if (digit < '0' || digit > '9') && (lower < 'a' || lower > 'f') {
			return ""
		}
	}
	return strings.ToLower(digits[:selectorLength])
}

func (d *Devnet) CallContract(address, function string) (ContractCallResult, error) {
	return d.callContract(address, function, nil, true)
}

// CallContractAs runs a local read with an explicit, simulated EVM caller.
func (d *Devnet) CallContractAs(address, function string, caller [20]byte) (ContractCallResult, error) {
	return d.callContract(address, function, new(big.Int).SetBytes(caller[:]), true)
}

// CallContractABI returns the encoded result of the local read without formatting
// an IDE preview. A nil caller leaves the simulated caller unspecified.
func (d *Devnet) CallContractABI(address, calldata string, caller *[20]byte) (string, error) {
	var callerWord *big.Int
	if caller != nil {
		callerWord = new(big.Int).SetBytes(caller[:])
	}
	result, err := d.callContract(address, calldata, callerWord, false)
	return result.EncodedResult, err
}

func (d *Devnet) callContract(address, function string, caller *big.Int, includePreview bool) (ContractCallResult, error) {
	d.mu.RLock()
	artifact, ok := d.contracts[address]
	if !ok {
		// Clients can supply a mixed-case hexadecimal address. Preserve exact
		// lookup for any previously stored identifiers.
		address = strings.TrimSpace(address)
		if len(address) == 42 && strings.EqualFold(address[:2], "0x") {
			if normalized := normalizeHex(address); normalized != "" {
				artifact, ok = d.contracts[normalized]
			}
		}
	}
	// Runtime writes replace the published storage map. Capture the artifact
	// and block context together before doing local compiler I/O.
	chainID := d.cfg.ChainID
	var blockTime time.Time
	if len(d.blocks) != 0 {
		blockTime = d.blocks[len(d.blocks)-1].Time
	}
	d.mu.RUnlock()
	if !ok {
		return ContractCallResult{}, errors.New("contract not found")
	}
	function = strings.TrimSpace(function)
	calldataHex, prefixed := strings.CutPrefix(function, "0x")
	if !prefixed {
		calldataHex, prefixed = strings.CutPrefix(function, "0X")
	}
	callSelector := ideCalldataSelector(calldataHex)
	rawCalldata := callSelector != ""
	var foldedFunction string
	if !rawCalldata {
		foldedFunction = strings.ToLower(function)
	} else if !prefixed {
		// A bare hexadecimal string may also be a declared Solidity function name.
		for _, candidate := range artifact.Functions {
			if candidate.Name == function {
				callSelector = ""
				break
			}
		}
	}
	for i, candidate := range artifact.Functions {
		candidateSelector := strings.ToLower(candidate.Selector)
		exactSelector := candidateSelector == foldedFunction
		if rawCalldata {
			exactSelector = strings.EqualFold(candidateSelector, function)
		}
		if candidate.Name == function || candidate.Signature == function || exactSelector || (callSelector != "" && candidateSelector == "0x"+callSelector) {
			if candidate.Name == function {
				for _, other := range artifact.Functions[i+1:] {
					if other.Name == function {
						return ContractCallResult{}, errors.New("function name is overloaded; use a full signature or selector")
					}
				}
			}
			if candidate.StateMutability != "pure" && candidate.StateMutability != "view" {
				return ContractCallResult{}, errors.New("local devnet runtime only supports pure/view function calls")
			}
			if caller != nil && artifact.ArtifactKind != contractPinnedArtifactKind {
				return ContractCallResult{}, errors.New("explicit caller requires a compiled local contract")
			}
			var encodedResult string
			if artifact.ArtifactKind == contractPinnedArtifactKind {
				if !candidate.BytecodeSelectorMatched {
					return ContractCallResult{}, errors.New("compiled bytecode selector was not found in local deployed bytecode artifact")
				}
				if len(candidate.Inputs) > 0 && callSelector == "" {
					return ContractCallResult{}, errors.New("artifact-backed local runtime requires ABI calldata for functions with inputs")
				}
				// Compiled string metadata does not distinguish literals from expressions.
				requiresRuntime := caller != nil || callSelector != "" || len(candidate.Outputs) != 1 ||
					candidate.Outputs[0] == "string" || candidate.ReturnValue == ""
				compiled := artifact.CompilerArtifact
				artifactPath := ""
				if compiled != nil {
					artifactPath = compiled.ArtifactPath
				}
				var runtimeErr error
				if runtime, ok := readHardhatRuntimeArtifact(artifactPath); ok {
					// Older local records can lack a compiler digest.
					if compiled.DeployedBytecodeHash != "" && !runtime.matchesDeployedBytecode(compiled) {
						return ContractCallResult{}, errIDEDeployedBytecodeMismatch
					}
					callData := candidate.Selector
					if callSelector != "" {
						callData = calldataHex
					}
					vm := evmSubsetVM{
						storage:         artifact.RuntimeStorage,
						caller:          caller,
						contractAddress: artifact.Address,
						chainID:         chainID,
						blockTime:       blockTime,
						allowIDEOpcodes: true,
					}
					staticResult, err := vm.runStatic(runtime.bytecode, callData)
					if err == nil {
						if !includePreview {
							return ContractCallResult{EncodedResult: staticResult.EncodedResult}, nil
						}
						// The IDE has a single display field. Keep the full ABI data
						// when it represents multiple outputs.
						returnValue := staticResult.EncodedResult
						if len(candidate.Outputs) == 1 && candidate.Outputs[0] == "bytes" {
							returnValue = staticResult.dynamicBytesReturn()
						} else if len(candidate.Outputs) == 1 && candidate.Outputs[0] == "string" {
							returnValue = staticResult.dynamicStringReturn()
						} else if len(candidate.Outputs) <= 1 {
							returnValue = decodeContractReturn(staticResult.EncodedResult, candidate.Outputs)
						}
						return ContractCallResult{
							Address:                 artifact.Address,
							Function:                candidate.Name,
							Signature:               candidate.Signature,
							Selector:                candidate.Selector,
							ReturnValue:             returnValue,
							EncodedResult:           staticResult.EncodedResult,
							RuntimeMode:             artifact.RuntimeMode,
							ArtifactKind:            artifact.ArtifactKind,
							ExecutionStatus:         "evm_opcode_interpreter_staticcall_subset",
							ExecutionEngine:         "local-bounded-evm-opcode-interpreter",
							OpcodeStepCount:         staticResult.StepCount,
							BytecodeSelectorMatched: candidate.BytecodeSelectorMatched,
							Limitations:             artifact.Limitations,
						}, nil
					}
					if revert, ok := err.(*IDEStaticRevertError); ok && revert.reason == "" {
						if signature := runtime.customErrorSignature(revert.Data); signature != "" {
							revert.reason = "custom error " + signature
						}
					}
					if errors.Is(err, errEVMExecutionReverted) || errors.Is(err, errEVMIDEInvalidOpcode) ||
						errors.Is(err, errEVMReturnDataBounds) ||
						errors.Is(err, errEVMIDEActiveMemoryLimit) || errors.Is(err, errEVMIDEExternalCodeUnavailable) ||
						errors.Is(err, errEVMIDEExternalCodeCopyLimit) || errors.Is(err, errEVMStaticBlockTimeUnavailable) {
						return ContractCallResult{}, err
					}
					if callSelector == "" && (errors.Is(err, errEVMStepLimit) || errors.Is(err, errEVMStaticAddressUnavailable) ||
						errors.Is(err, errEVMStaticCallerUnavailable) || errors.Is(err, errEVMStaticChainIDUnavailable)) {
						return ContractCallResult{}, err
					}
					runtimeErr = err
				}
				if !requiresRuntime {
					encodedResult, _ = encodeContractLiteral(candidate.ReturnValue, candidate.Outputs[0])
					requiresRuntime = encodedResult == ""
				}
				if requiresRuntime {
					if runtimeErr != nil {
						return ContractCallResult{}, fmt.Errorf("artifact-backed local EVM subset does not support this calldata/staticcall path: %w", runtimeErr)
					}
					return ContractCallResult{}, errors.New("local deployed bytecode artifact is unavailable")
				}
			}
			if candidate.SourceStringLiteral && artifact.ArtifactKind == contractArtifactKind &&
				len(candidate.Outputs) == 1 && candidate.Outputs[0] == "string" {
				encodedResult = encodeABIDynamicBytes([]byte(candidate.ReturnValue))
			} else if encodedResult == "" {
				encodedResult = encodeContractReturn(candidate.ReturnValue, candidate.Outputs)
			}
			if !includePreview {
				return ContractCallResult{EncodedResult: encodedResult}, nil
			}
			executionStatus := "source_analyzer_literal_return"
			if artifact.ArtifactKind == contractPinnedArtifactKind {
				executionStatus = "hardhat_abi_selector_matched_deployed_bytecode_staticcall_subset"
			}
			return ContractCallResult{
				Address:                 artifact.Address,
				Function:                candidate.Name,
				Signature:               candidate.Signature,
				Selector:                candidate.Selector,
				ReturnValue:             candidate.ReturnValue,
				EncodedResult:           encodedResult,
				RuntimeMode:             artifact.RuntimeMode,
				ArtifactKind:            artifact.ArtifactKind,
				ExecutionStatus:         executionStatus,
				BytecodeSelectorMatched: candidate.BytecodeSelectorMatched,
				Limitations:             artifact.Limitations,
			}, nil
		}
	}
	return ContractCallResult{}, errors.New("function not found in local contract artifact")
}

func (d *Devnet) ExecuteContract(caller, address, callData string) (ContractCallResult, Transaction, error) {
	if strings.TrimSpace(caller) == "" || strings.TrimSpace(address) == "" || strings.TrimSpace(callData) == "" {
		return ContractCallResult{}, Transaction{}, errors.New("caller, address, and calldata are required")
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	if err := d.requireLegacyAccountLocked(caller); err != nil {
		return ContractCallResult{}, Transaction{}, err
	}
	artifact, ok := d.contracts[address]
	if !ok {
		artifact, ok = d.contracts[evmAddressForLog(address)]
	}
	if !ok {
		return ContractCallResult{}, Transaction{}, errors.New("contract not found")
	}
	normalizedCallData := normalizeHex(callData)
	if len(normalizedCallData) < 10 {
		return ContractCallResult{}, Transaction{}, errors.New("contract execution requires ABI calldata")
	}
	callSelector := normalizedCallData[:10]
	for _, candidate := range artifact.Functions {
		if strings.ToLower(candidate.Selector) != callSelector {
			continue
		}
		if artifact.ArtifactKind != contractPinnedArtifactKind {
			return ContractCallResult{}, Transaction{}, errors.New("bounded local contract execution requires a pinned Hardhat artifact")
		}
		if !candidate.BytecodeSelectorMatched {
			return ContractCallResult{}, Transaction{}, errors.New("compiled bytecode selector was not found in local deployed bytecode artifact")
		}
		if candidate.StateMutability == "pure" || candidate.StateMutability == "view" {
			return ContractCallResult{}, Transaction{}, errors.New("bounded local contract execution only supports write-call state transitions; use eth_call or /ide/call for pure/view functions")
		}
		var transferTo string
		var transferAmount *big.Int
		var transferFromKey string
		var transferToKey string
		if candidate.Signature == "transfer(address,uint256)" {
			var err error
			transferTo, transferAmount, err = decodeERC20TransferCalldata(normalizedCallData)
			if err != nil {
				return ContractCallResult{}, Transaction{}, err
			}
			balanceSlot, ok := artifact.RuntimeStorageSlots["balanceOf"]
			if !ok {
				return ContractCallResult{}, Transaction{}, errors.New("balanceOf mapping storage slot is not recorded")
			}
			transferFromKey, ok = solidityMappingStorageKey(evmAddressForLog(caller), balanceSlot)
			if !ok {
				return ContractCallResult{}, Transaction{}, errors.New("caller is not a valid EVM address for balanceOf mapping storage")
			}
			transferToKey, ok = solidityMappingStorageKey(transferTo, balanceSlot)
			if !ok {
				return ContractCallResult{}, Transaction{}, errors.New("recipient is not a valid EVM address for balanceOf mapping storage")
			}
		}
		bytecode, ok := hardhatDeployedBytecode(artifact.CompilerArtifact.ArtifactPath)
		if !ok {
			return ContractCallResult{}, Transaction{}, errors.New("bounded local contract execution requires deployed bytecode")
		}
		// Anchored history replays the original pinned executable. Reject drift
		// before running it or changing the checkpoint, including legacy callers
		// whose account has not migrated to the PQ authorization policy.
		if artifact.PQAnchorTransactionHash != "" {
			codeHash, codeErr := ValidateBoundedPinnedIdentity(artifact.Name, artifact.SourceHash, bytecode)
			if codeErr != nil || codeHash != artifact.DeployedBytecodeHash {
				return ContractCallResult{}, Transaction{}, errors.New("PQ-anchored contract deployed bytecode differs from its pinned execution identity")
			}
		}
		transition, err := runStatefulEVMSubset(bytecode, normalizedCallData, caller, artifact.RuntimeStorage)
		if err != nil {
			return ContractCallResult{}, Transaction{}, fmt.Errorf("bounded local EVM state-transition subset does not support this calldata/write path: %w", err)
		}
		if candidate.Signature == "transfer(address,uint256)" && transition.EncodedResult != encodeContractReturn("true", candidate.Outputs) {
			return ContractCallResult{}, Transaction{}, errors.New("bounded local EVM state-transition subset did not return expected ERC20 transfer success")
		}
		if len(transition.StorageWrites) == 0 && transition.LogCount == 0 {
			return ContractCallResult{}, Transaction{}, errors.New("bounded local EVM state-transition subset did not record storage writes or logs")
		}
		if candidate.Signature == "transfer(address,uint256)" {
			if len(transition.StorageWrites) < 2 {
				return ContractCallResult{}, Transaction{}, errors.New("bounded local EVM state-transition subset did not record expected SSTORE writes")
			}
			if _, ok := transition.Storage[transferFromKey]; !ok {
				return ContractCallResult{}, Transaction{}, errors.New("bounded local EVM state-transition subset did not update caller balance storage")
			}
			if _, ok := transition.Storage[transferToKey]; !ok {
				return ContractCallResult{}, Transaction{}, errors.New("bounded local EVM state-transition subset did not update recipient balance storage")
			}
		}
		executionLogs := contractExecutionLogs(artifact.Address, transition.Logs)
		artifact.RuntimeStorage = transition.Storage
		d.contracts[artifact.Address] = artifact
		memo := boundedContractCallMemo(candidate.Signature)
		if candidate.Signature == "transfer(address,uint256)" {
			memo = contractCallMemo("erc20-transfer", caller, transferTo, transferAmount, transferEventTopic(artifact))
		}
		tx := d.newTxLocked("contract_call", caller, artifact.Address, 0, 2, nil, memo)
		if candidate.Signature != "transfer(address,uint256)" {
			tx.Logs = evmLogsFromExecutionLogs(executionLogs)
		}
		d.pending = append(d.pending, tx)
		err = d.persistSnapshotLocked()
		d.recordPersistenceErrorLocked(err)
		result := ContractCallResult{
			Address:                 artifact.Address,
			Function:                candidate.Name,
			Signature:               candidate.Signature,
			Selector:                candidate.Selector,
			ReturnValue:             decodeContractReturn(transition.EncodedResult, candidate.Outputs),
			EncodedResult:           transition.EncodedResult,
			RuntimeMode:             artifact.RuntimeMode,
			ArtifactKind:            artifact.ArtifactKind,
			ExecutionStatus:         "bounded_local_evm_sstore_state_transition_subset",
			ExecutionEngine:         "local-bounded-evm-sstore-transition-interpreter",
			OpcodeStepCount:         transition.StepCount,
			TransactionHash:         tx.Hash,
			StateTransition:         "bytecode-subset-sstore-updated-local-storage-and-pending-contract-call-created",
			StorageWrites:           transition.StorageWrites,
			ExecutionLogs:           executionLogs,
			LogCount:                transition.LogCount,
			BytecodeSelectorMatched: candidate.BytecodeSelectorMatched,
			Limitations:             artifact.Limitations,
		}
		return result, tx, err
	}
	return ContractCallResult{}, Transaction{}, errors.New("function selector not found in local contract artifact")
}

func (d *Devnet) ProduceBlock() Block {
	d.mu.Lock()
	parent := d.blocks[len(d.blocks)-1]
	txs := append([]Transaction(nil), d.pending...)
	d.pending = nil
	validator := d.nextValidatorAddressLocked()
	blockTime := time.Now().UTC()
	block := Block{Height: parent.Height + 1, Hash: hashParts("block", fmt.Sprint(parent.Height+1), parent.Hash, fmt.Sprint(blockTime.UnixNano()), fmt.Sprint(len(txs)), validator), ParentHash: parent.Hash, Time: blockTime, Validator: validator, Transactions: txs}
	logIndex := uint64(0)
	for i := range block.Transactions {
		block.Transactions[i].BlockHash = block.Hash
		block.Transactions[i].BlockNum = block.Height
		block.Transactions[i].Logs = d.evmLogsForTransactionLocked(block.Transactions[i], uint64(i), logIndex)
		d.finalizeNativeDexRecordLocked(block.Transactions[i].Hash, block.Height, block.Hash)
		logIndex += uint64(len(block.Transactions[i].Logs))
	}
	d.blocks = append(d.blocks, block)
	d.markValidatorProducedBlockLocked(validator, block.Height, block.Time)
	result := cloneReadBlock(block)
	d.mu.Unlock()

	// The block is committed in memory before the durable full-state checkpoint.
	// Detach a snapshot under a short read lock, then encode and fsync outside
	// d.mu. Holding RLock across I/O would let a queued peer-observation writer
	// block every subsequent RPC reader for the full checkpoint duration.
	persistErr := d.persistSnapshot()
	d.mu.Lock()
	d.recordPersistenceErrorLocked(persistErr)
	d.mu.Unlock()
	return result
}

func (d *Devnet) account(address string) *Account {
	account, ok := d.accounts[address]
	if !ok {
		account = &Account{Address: address, Lots: map[string]int64{}}
		d.accounts[address] = account
	}
	return account
}

func (d *Devnet) nextValidatorAddressLocked() string {
	if len(d.validators) == 0 {
		return ValidatorAddress
	}
	active := make([]Validator, 0, len(d.validators))
	for _, validator := range d.validators {
		if validator.Active {
			active = append(active, validator)
		}
	}
	if len(active) == 0 {
		return d.validators[0].Address
	}
	blockIndex := len(d.blocks) - 1
	if blockIndex < 0 {
		blockIndex = 0
	}
	return active[blockIndex%len(active)].Address
}

func (d *Devnet) ensureValidatorAccountsLocked() {
	for _, validator := range d.validators {
		if _, exists := d.accounts[validator.Address]; !exists {
			d.accounts[validator.Address] = &Account{Address: validator.Address, Balance: 10_000_000, Staked: validator.VotingPower * 10_000_000, Lots: map[string]int64{}}
		}
		// Zero balance/stake in an existing account is ledger state, not a
		// missing configuration value. Restart must never mint funds or stake.
	}
}

func (d *Devnet) markValidatorProducedBlockLocked(address string, height uint64, at time.Time) {
	for i := range d.validators {
		if d.validators[i].Address != address {
			continue
		}
		seenAt := at.UTC()
		d.validators[i].PeerReady = true
		d.validators[i].PeerStatus = "produced_block"
		if height > d.validators[i].LatestHeight {
			d.validators[i].LatestHeight = height
		}
		d.validators[i].LastSeenAt = &seenAt
		d.validators[i].UpdatedAt = &seenAt
		d.updateValidatorPeerObservationLocked(ValidatorPeerObservationInput{
			Address:      d.validators[i].Address,
			PeerID:       d.validators[i].PeerID,
			Host:         d.validators[i].Host,
			Status:       "produced_block",
			LatestHeight: height,
			Evidence:     "local-block-production",
		}, seenAt)
		return
	}
}

func (d *Devnet) readyValidatorCountLocked() int {
	count := 0
	for _, validator := range d.validators {
		if validator.Active && validator.PeerReady {
			count++
		}
	}
	return count
}

func (d *Devnet) validatorPeerDiscoveryCountsLocked() (int, int) {
	expected, observed := 0, 0
	for _, peer := range d.validatorPeers {
		if peer.Expected {
			expected++
		}
		if peer.Observed {
			observed++
		}
	}
	return expected, observed
}

func (d *Devnet) validatorPeerSyncCountsLocked() (int, int) {
	synced, lagging := 0, 0
	for _, sync := range d.validatorPeerSyncs {
		if sync.Status == "synced" {
			synced++
		} else {
			lagging++
		}
	}
	return synced, lagging
}

func (d *Devnet) nodeIdentityLocked(now time.Time) NodeIdentity {
	cfg := d.nodeIdentity
	targets := normalizeNodePeerSyncTargets(cfg.PeerSyncTargets)
	targetAddresses := make([]string, 0, len(targets))
	for _, target := range targets {
		targetAddresses = append(targetAddresses, target.Address)
	}
	sort.Strings(targetAddresses)
	identity := NodeIdentity{
		Configured:              cfg.ValidatorAddress != "",
		ValidatorAddress:        cfg.ValidatorAddress,
		ExpectedValidatorCount:  len(d.validators),
		PeerSyncTargetCount:     len(targets),
		PeerSyncTargetAddresses: targetAddresses,
		BlockProductionEnabled:  cfg.BlockProduction,
		ReplicationMode:         strings.TrimSpace(cfg.ReplicationMode),
		ReplicationSource:       strings.TrimSpace(cfg.ReplicationSource),
		RuntimeEvidence:         "local-runtime-config",
		Build:                   normalizeBuildInfo(cfg.Build),
	}
	if cfg.PeerSyncInterval > 0 {
		identity.PeerSyncInterval = cfg.PeerSyncInterval.String()
	}
	if validator, ok := d.validatorByAddressLocked(cfg.ValidatorAddress); ok {
		identity.ValidatorMoniker = validator.Moniker
		identity.ValidatorRole = validator.Role
		identity.ValidatorHost = validator.Host
		identity.ValidatorPeerID = validator.PeerID
	}
	identity.PeerSyncFreshness = d.validatorPeerSyncFreshnessLocked(cfg.ValidatorAddress, targets, cfg.PeerSyncInterval, cfg.StaleAfter, now)
	identity.Replication = d.replicationRuntimeStatusLocked(now, cfg.PeerSyncInterval, cfg.StaleAfter)
	return identity
}

func (d *Devnet) validatorPeerSyncFreshnessLocked(source string, targets []ValidatorPeerSyncTarget, interval, staleAfter time.Duration, now time.Time) ValidatorPeerSyncFreshness {
	if staleAfter <= 0 {
		staleAfter = interval * 3
	}
	if staleAfter < 15*time.Second {
		staleAfter = 15 * time.Second
	}
	freshness := ValidatorPeerSyncFreshness{
		Status:            "no_local_validator_configured",
		TargetCount:       len(targets),
		TotalRecords:      len(d.validatorPeerSyncs),
		StaleAfterSeconds: int64(staleAfter.Seconds()),
		GeneratedAt:       now,
		Records:           []ValidatorPeerSyncFreshnessEntry{},
	}
	if source == "" {
		return freshness
	}
	if len(targets) == 0 {
		freshness.Status = "no_peer_sync_targets"
		return freshness
	}
	freshness.Status = "synced"
	for _, target := range targets {
		entry := ValidatorPeerSyncFreshnessEntry{Target: target.Address, Status: "missing"}
		sync, ok := d.validatorPeerSyncs[validatorPeerSyncKey(source, target.Address)]
		if !ok {
			freshness.Missing++
			freshness.Records = append(freshness.Records, entry)
			continue
		}
		age := now.Sub(sync.UpdatedAt)
		if age < 0 {
			age = 0
		}
		updatedAt := sync.UpdatedAt
		entry.Status = sync.Status
		entry.LagBlocks = sync.LagBlocks
		entry.UpdatedAt = &updatedAt
		entry.AgeSeconds = int64(age.Seconds())
		entry.Fresh = age <= staleAfter
		entry.Evidence = sync.Evidence
		if entry.Fresh {
			freshness.Fresh++
		} else {
			freshness.Stale++
		}
		if sync.Status == "synced" {
			freshness.Synced++
		} else {
			freshness.Lagging++
		}
		freshness.Records = append(freshness.Records, entry)
	}
	sort.Slice(freshness.Records, func(i, j int) bool { return freshness.Records[i].Target < freshness.Records[j].Target })
	if freshness.Missing > 0 {
		freshness.Status = "missing_peer_sync"
	} else if freshness.Stale > 0 {
		freshness.Status = "stale_peer_sync"
	} else if freshness.Lagging > 0 {
		freshness.Status = "fresh_with_lag"
	}
	return freshness
}

func (d *Devnet) validatorByAddressLocked(address string) (Validator, bool) {
	for _, validator := range d.validators {
		if validator.Address == address {
			return validator, true
		}
	}
	return Validator{}, false
}

func normalizeNodePeerSyncTargets(targets []ValidatorPeerSyncTarget) []ValidatorPeerSyncTarget {
	out := make([]ValidatorPeerSyncTarget, 0, len(targets))
	seen := map[string]bool{}
	for _, target := range targets {
		target.Address = strings.TrimSpace(target.Address)
		target.URL = strings.TrimRight(strings.TrimSpace(target.URL), "/")
		if target.Address == "" || seen[target.Address] {
			continue
		}
		seen[target.Address] = true
		out = append(out, target)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Address < out[j].Address })
	return out
}

func (d *Devnet) validatorAddressExistsLocked(address string) bool {
	for _, validator := range d.validators {
		if validator.Address == address {
			return true
		}
	}
	return false
}

func validatorPeerSyncKey(source, target string) string {
	return strings.TrimSpace(source) + "->" + strings.TrimSpace(target)
}

func (d *Devnet) applyConfiguredPeersLocked(peers []ValidatorPeer) {
	if d.validatorPeers == nil {
		d.validatorPeers = map[string]ValidatorPeer{}
	}
	for _, peer := range peers {
		if !d.validatorAddressExistsLocked(peer.Address) {
			continue
		}
		existing := d.validatorPeers[peer.Address]
		if existing.Observed {
			peer.Observed = true
			peer.Status = existing.Status
			peer.LastSeenAt = existing.LastSeenAt
			peer.UpdatedAt = existing.UpdatedAt
			peer.LatestHeight = existing.LatestHeight
			peer.Evidence = existing.Evidence
		}
		if peer.P2PAddress == "" {
			peer.P2PAddress = defaultP2PAddress(peer.Host)
		}
		if peer.Status == "" {
			peer.Status = "expected"
		}
		peer.Expected = true
		d.validatorPeers[peer.Address] = peer
	}
}

func (d *Devnet) updateValidatorPeerObservationLocked(input ValidatorPeerObservationInput, observedAt time.Time) ValidatorPeer {
	if d.validatorPeers == nil {
		d.validatorPeers = map[string]ValidatorPeer{}
	}
	peer := d.validatorPeers[input.Address]
	if peer.Address == "" {
		peer.Address = input.Address
		peer.Expected = true
		peer.Source = "observed_runtime"
	}
	if input.PeerID != "" {
		peer.PeerID = input.PeerID
	}
	if input.Host != "" {
		peer.Host = input.Host
	}
	if input.P2PAddress != "" {
		peer.P2PAddress = input.P2PAddress
	}
	if peer.P2PAddress == "" {
		peer.P2PAddress = defaultP2PAddress(peer.Host)
	}
	if input.Status != "" {
		peer.Status = input.Status
	} else {
		peer.Status = "observed"
	}
	if input.LatestHeight > peer.LatestHeight {
		peer.LatestHeight = input.LatestHeight
	}
	if input.Evidence != "" {
		peer.Evidence = input.Evidence
	}
	if peer.Source == "" {
		peer.Source = "validator_set"
	}
	seenAt := observedAt.UTC()
	peer.Observed = true
	peer.LastSeenAt = &seenAt
	peer.UpdatedAt = &seenAt
	d.validatorPeers[input.Address] = peer
	return peer
}

func mergeValidatorRuntimeState(configured, existing []Validator) []Validator {
	byAddress := make(map[string]Validator, len(existing))
	for _, validator := range existing {
		byAddress[validator.Address] = validator
	}
	out := make([]Validator, len(configured))
	for i, validator := range configured {
		if saved, ok := byAddress[validator.Address]; ok {
			validator.PeerReady = saved.PeerReady
			validator.PeerStatus = saved.PeerStatus
			validator.LatestHeight = saved.LatestHeight
			validator.LastSeenAt = saved.LastSeenAt
			validator.UpdatedAt = saved.UpdatedAt
			validator.PeerEvidence = saved.PeerEvidence
		}
		out[i] = validator
	}
	return out
}

func peersFromValidators(validators []Validator) map[string]ValidatorPeer {
	peers := make(map[string]ValidatorPeer, len(validators))
	for _, validator := range validators {
		peer := ValidatorPeer{
			Address:    validator.Address,
			PeerID:     validator.PeerID,
			Host:       validator.Host,
			P2PAddress: defaultP2PAddress(validator.Host),
			Role:       validator.Role,
			Expected:   true,
			Observed:   validator.PeerReady,
			Status:     "expected",
			Source:     "validator_set",
		}
		if validator.PeerReady {
			peer.Status = validator.PeerStatus
			peer.LatestHeight = validator.LatestHeight
			peer.LastSeenAt = validator.LastSeenAt
			peer.UpdatedAt = validator.UpdatedAt
			peer.Evidence = validator.PeerEvidence
		}
		peers[validator.Address] = peer
	}
	return peers
}

func defaultP2PAddress(host string) string {
	host = strings.TrimSpace(host)
	if host == "" {
		return ""
	}
	if strings.Contains(host, ":") {
		return host
	}
	return host + ":26656"
}

func (d *Devnet) accountReadOnly(address string) *Account {
	account, ok := d.accounts[address]
	if !ok {
		return &Account{Address: address, Lots: map[string]int64{}}
	}
	return account
}

func copyAccount(account *Account) Account {
	copied := *account
	copied.Lots = make(map[string]int64, len(account.Lots))
	for lotID, amount := range account.Lots {
		copied.Lots[lotID] = amount
	}
	return copied
}

func (d *Devnet) snapshotPath() string {
	if d.dataDir == "" {
		return ""
	}
	return filepath.Join(d.dataDir, "devnet-state.json")
}

func (d *Devnet) snapshotIntegrityMarkerPath() string {
	if d.dataDir == "" {
		return ""
	}
	return filepath.Join(d.dataDir, "devnet-state.integrity-version")
}

func (d *Devnet) loadSnapshot() error {
	path := d.snapshotPath()
	if path == "" {
		return nil
	}
	file, err := os.Open(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("open devnet snapshot: %w", err)
	}
	defer file.Close()
	snapshot, err := decodeNormalSnapshot(file)
	if err != nil {
		return err
	}
	markerPresent, err := validateSnapshotIntegrityMarker(d.snapshotIntegrityMarkerPath())
	if err != nil {
		return err
	}
	if snapshot.Version != legacyDevnetSnapshotVersion && snapshot.Version != devnetSnapshotVersion && snapshot.Version != pqDevnetSnapshotVersion {
		return fmt.Errorf("unsupported devnet snapshot version %d", snapshot.Version)
	}
	if markerPresent && snapshot.Version < devnetSnapshotVersion {
		return errors.New("devnet snapshot integrity downgrade rejected after v2 migration")
	}
	marker, markerErr := readSnapshotIntegrityVersion(d.snapshotIntegrityMarkerPath())
	if markerErr != nil {
		return markerErr
	}
	if marker == pqDevnetSnapshotVersion && snapshot.Version != pqDevnetSnapshotVersion {
		return errors.New("PQ snapshot downgrade rejected")
	}
	if snapshot.Config.ChainID != d.cfg.ChainID {
		return fmt.Errorf("snapshot chain ID %d does not match configured chain ID %d", snapshot.Config.ChainID, d.cfg.ChainID)
	}
	if len(snapshot.Blocks) == 0 {
		return errors.New("devnet snapshot has no blocks")
	}
	if err := validateDevnetSnapshotIntegrity(snapshot); err != nil {
		return fmt.Errorf("validate devnet snapshot integrity: %w", err)
	}
	if err := validateReplicationBlockHistory(snapshot, d.cfg); err != nil {
		return fmt.Errorf("validate devnet block history: %w", err)
	}
	if err := validateResourceSponsorSnapshot(snapshot); err != nil {
		return fmt.Errorf("validate Resource sponsor snapshot: %w", err)
	}
	if err := validateAccountPolicySnapshot(snapshot); err != nil {
		return err
	}
	d.applySnapshotLocked(snapshot)
	return nil
}

func (d *Devnet) persistSnapshot() error {
	return d.persistSnapshotWithWriter(d.persistPreparedSnapshotSerialized)
}

// The writer runs with persistenceMu held, but without d.mu. Acquire locks in
// state -> persistence order, just like synchronous mutation checkpoints. Once
// detached, neither encoding nor the writer may reacquire d.mu. This preserves
// disk-write order: a later mutation cannot be overwritten by an older snapshot.
func (d *Devnet) persistSnapshotWithWriter(write func(devnetSnapshot) error) error {
	d.mu.RLock()
	if d.snapshotPath() == "" {
		d.mu.RUnlock()
		return nil
	}
	d.persistenceMu.Lock()
	defer d.persistenceMu.Unlock()
	snapshot, err := d.detachedSnapshotLocked()
	d.mu.RUnlock()
	if err != nil {
		return err
	}
	snapshot, err = sealDevnetSnapshot(snapshot)
	if err != nil {
		return err
	}
	return write(snapshot)
}

func (d *Devnet) persistSnapshotLocked() error {
	return d.persistSnapshotLockedMeasured(nil)
}

func (d *Devnet) persistSnapshotLockedMeasured(measurement *PQSnapshotMeasurement) (err error) {
	path := d.snapshotPath()
	if path == "" {
		return nil
	}
	enabled := measurement != nil
	var ignored PQSnapshotMeasurement
	if measurement == nil {
		measurement = &ignored
	}
	totalStart := measurement.Total.begin(enabled)
	defer func() { measurement.Total.finish(enabled, totalStart, err) }()
	start := measurement.SnapshotBuild.begin(enabled)
	snapshot := d.snapshotLocked()
	measurement.SnapshotBuild.finish(enabled, start, nil)
	start = measurement.IntegritySeal.begin(enabled)
	snapshot, err = sealDevnetSnapshot(snapshot)
	measurement.IntegritySeal.finish(enabled, start, err)
	if err != nil {
		return fmt.Errorf("seal devnet snapshot: %w", err)
	}
	var selected *PQSnapshotMeasurement
	if enabled {
		measurement.CandidateIntegrity = snapshot.StateIntegrity
		selected = measurement
	}
	return d.persistPreparedSnapshotMeasured(snapshot, selected)
}

func writeDurableSnapshotJSON(path string, value any) error {
	return writeDurableSnapshotJSONWithDirectorySync(path, value, syncSnapshotDirectory)
}

func writeDurableSnapshotJSONWithDirectorySync(path string, value any, syncDirectory func(string) error) (err error) {
	return writeDurableSnapshotJSONMeasured(path, value, syncDirectory, nil)
}

func writeDurableSnapshotJSONMeasured(path string, value any, syncDirectory func(string) error, measurement *PQDurableFileMeasurement) (err error) {
	enabled := measurement != nil
	var ignored PQDurableFileMeasurement
	if measurement == nil {
		measurement = &ignored
	}
	totalStart := measurement.Total.begin(enabled)
	defer func() { measurement.Total.finish(enabled, totalStart, err) }()
	tmpPath := path + ".tmp"
	start := measurement.OpenTemp.begin(enabled)
	file, err := os.OpenFile(tmpPath, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0o600)
	measurement.OpenTemp.finish(enabled, start, err)
	if err != nil {
		return fmt.Errorf("open devnet snapshot temp file: %w", err)
	}
	defer func() {
		if file != nil {
			_ = file.Close()
		}
		if err != nil {
			_ = os.Remove(tmpPath)
		}
	}()
	var target io.Writer = file
	if enabled {
		target = pqMeasuredWriter{target: file, file: measurement}
	}
	start = measurement.EncodeWrite.begin(enabled)
	// Encode the closed snapshot fields and history records incrementally. An
	// Encoder.Encode of the root still buffers its complete JSON representation,
	// even when its destination is a file or jsonBodyWriter.
	if err = writeCanonicalStateJSON(target, value, true); err != nil {
		measurement.EncodeWrite.finish(enabled, start, err)
		return fmt.Errorf("encode devnet snapshot: %w", err)
	}
	measurement.EncodeWrite.finish(enabled, start, nil)
	start = measurement.FileSync.begin(enabled)
	err = file.Sync()
	measurement.FileSync.finish(enabled, start, err)
	if err != nil {
		return fmt.Errorf("sync devnet snapshot: %w", err)
	}
	start = measurement.Close.begin(enabled)
	err = file.Close()
	measurement.Close.finish(enabled, start, err)
	if err != nil {
		file = nil
		return fmt.Errorf("close devnet snapshot: %w", err)
	}
	file = nil
	start = measurement.Rename.begin(enabled)
	err = os.Rename(tmpPath, path)
	measurement.Rename.finish(enabled, start, err)
	if err != nil {
		return fmt.Errorf("replace devnet snapshot: %w", err)
	}
	start = measurement.DirectorySync.begin(enabled)
	err = syncDirectory(filepath.Dir(path))
	measurement.DirectorySync.finish(enabled, start, err)
	if err != nil {
		return fmt.Errorf("%w: %w", ErrSnapshotDurabilityUncertain, err)
	}
	return nil
}

func validateSnapshotIntegrityMarker(path string) (bool, error) {
	if path == "" {
		return false, nil
	}
	payload, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("read devnet snapshot integrity marker: %w", err)
	}
	if string(payload) != "2\n" && string(payload) != "3\n" {
		return false, errors.New("devnet snapshot integrity marker is invalid")
	}
	return true, nil
}

func writeDurableSnapshot(path string, payload []byte) (err error) {
	return writeDurableSnapshotMeasured(path, payload, nil)
}

func writeDurableSnapshotMeasured(path string, payload []byte, measurement *PQDurableFileMeasurement) (err error) {
	enabled := measurement != nil
	var ignored PQDurableFileMeasurement
	if measurement == nil {
		measurement = &ignored
	}
	totalStart := measurement.Total.begin(enabled)
	defer func() { measurement.Total.finish(enabled, totalStart, err) }()
	tmpPath := path + ".tmp"
	start := measurement.OpenTemp.begin(enabled)
	file, err := os.OpenFile(tmpPath, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0o600)
	measurement.OpenTemp.finish(enabled, start, err)
	if err != nil {
		return fmt.Errorf("open devnet snapshot temp file: %w", err)
	}
	defer func() {
		if file != nil {
			_ = file.Close()
		}
		if err != nil {
			_ = os.Remove(tmpPath)
		}
	}()
	start = measurement.EncodeWrite.begin(enabled)
	n, err := file.Write(payload)
	if enabled {
		measurement.WriteCalls++
		measurement.BytesWritten += uint64(n)
	}
	measurement.EncodeWrite.finish(enabled, start, err)
	if err != nil {
		return fmt.Errorf("write devnet snapshot: %w", err)
	}
	start = measurement.FileSync.begin(enabled)
	err = file.Sync()
	measurement.FileSync.finish(enabled, start, err)
	if err != nil {
		return fmt.Errorf("sync devnet snapshot: %w", err)
	}
	start = measurement.Close.begin(enabled)
	err = file.Close()
	measurement.Close.finish(enabled, start, err)
	if err != nil {
		file = nil
		return fmt.Errorf("close devnet snapshot: %w", err)
	}
	file = nil
	start = measurement.Rename.begin(enabled)
	err = os.Rename(tmpPath, path)
	measurement.Rename.finish(enabled, start, err)
	if err != nil {
		return fmt.Errorf("replace devnet snapshot: %w", err)
	}
	start = measurement.DirectorySync.begin(enabled)
	err = syncSnapshotDirectory(filepath.Dir(path))
	measurement.DirectorySync.finish(enabled, start, err)
	if err != nil {
		return fmt.Errorf("%w: %w", ErrSnapshotDurabilityUncertain, err)
	}
	return nil
}

func syncSnapshotDirectory(path string) error {
	directory, err := os.Open(path)
	if err != nil {
		return fmt.Errorf("open devnet snapshot directory: %w", err)
	}
	defer directory.Close()
	if err := directory.Sync(); err != nil {
		return fmt.Errorf("sync devnet snapshot directory: %w", err)
	}
	return nil
}

func (d *Devnet) ensureStateDefaults() {
	if d.accounts == nil {
		d.accounts = map[string]*Account{}
	}
	if d.lots == nil {
		d.lots = map[string]TrustTraceLot{}
	}
	if d.payIntents == nil {
		d.payIntents = map[string]PayIntent{}
	}
	if d.invoices == nil {
		d.invoices = map[string]Invoice{}
	}
	if d.refunds == nil {
		d.refunds = map[string]RefundRecord{}
	}
	if d.paySettlements == nil {
		d.paySettlements = map[string]PaySettlement{}
	}
	if d.webhookSignatures == nil {
		d.webhookSignatures = map[string]WebhookSignature{}
	}
	if d.payEvents == nil {
		d.payEvents = map[string]PayEvent{}
	}
	if d.riskLabels == nil {
		d.riskLabels = map[string][]RiskLabel{}
	}
	for subject, labels := range d.riskLabels {
		for i := range labels {
			if labels[i].SubjectType == "" {
				labels[i].SubjectType = "address"
			}
		}
		d.riskLabels[subject] = labels
	}
	if d.evidencePackets == nil {
		d.evidencePackets = map[string]EvidencePacket{}
	}
	for id, packet := range d.evidencePackets {
		for i := range packet.Labels {
			if packet.Labels[i].SubjectType == "" {
				packet.Labels[i].SubjectType = "address"
			}
		}
		d.evidencePackets[id] = packet
	}
	if d.governanceRequests == nil {
		d.governanceRequests = map[string]GovernanceRequest{}
	}
	if d.trustAppeals == nil {
		d.trustAppeals = map[string]TrustAppeal{}
	}
	if d.trackingReviews == nil {
		d.trackingReviews = map[string]TrackingPolicyReview{}
	}
	if d.aiPermissions == nil {
		d.aiPermissions = map[string]AIPermissionGrant{}
	}
	if d.aiActions == nil {
		d.aiActions = map[string]AIActionProposal{}
	}
	if d.transparencyEntries == nil {
		d.transparencyEntries = map[string]TransparencyEntry{}
	}
	if d.resourceDelegations == nil {
		d.resourceDelegations = map[string]ResourceDelegation{}
	}
	if d.resourceRentals == nil {
		d.resourceRentals = map[string]ResourceRental{}
	}
	if d.resourceIncome == nil {
		d.resourceIncome = map[string]ResourceIncomeRecord{}
	}
	if d.resourcePools == nil {
		d.resourcePools = map[string]ResourcePool{}
	}
	if d.resourceSponsorships == nil {
		d.resourceSponsorships = map[string]ResourceSponsorship{}
	}
	if d.resourceSponsorIdem == nil {
		d.resourceSponsorIdem = map[string]ResourceSponsorIdempotency{}
	}
	if d.resourceActionRefs == nil {
		d.resourceActionRefs = map[string]string{}
	}
	if err := d.resourcePolicy.Validate(); err != nil {
		d.resourcePolicy = DefaultResourceMarketPolicy()
	} else {
		d.resourcePolicy = d.resourcePolicy.withCurrentHash()
	}
	if d.contracts == nil {
		d.contracts = map[string]ContractArtifact{}
	}
	if d.dexAssets == nil {
		d.dexAssets = map[string]NativeDexAsset{}
	}
	if d.dexBalances == nil {
		d.dexBalances = map[string]map[string]int64{}
	}
	if d.dexPools == nil {
		d.dexPools = map[string]NativeDexPool{}
	}
	if d.dexEvents == nil {
		d.dexEvents = []NativeDexEvent{}
	}
	if len(d.validators) == 0 {
		d.validators = DefaultValidators()
	}
	if d.validatorPeers == nil {
		d.validatorPeers = map[string]ValidatorPeer{}
	}
	if d.validatorPeerSyncs == nil {
		d.validatorPeerSyncs = map[string]ValidatorPeerSync{}
	}
	for i := range d.validators {
		if strings.TrimSpace(d.validators[i].Moniker) == "" {
			d.validators[i].Moniker = fmt.Sprintf("ynx-validator-%d", i)
		}
		if d.validators[i].VotingPower <= 0 {
			d.validators[i].VotingPower = 1
		}
		if strings.TrimSpace(d.validators[i].PeerStatus) == "" {
			if d.validators[i].PeerReady {
				d.validators[i].PeerStatus = "ready"
			} else {
				d.validators[i].PeerStatus = "configured"
			}
		}
		peer := d.validatorPeers[d.validators[i].Address]
		if peer.Address == "" {
			peer = peersFromValidators([]Validator{d.validators[i]})[d.validators[i].Address]
		}
		if peer.PeerID == "" {
			peer.PeerID = d.validators[i].PeerID
		}
		if peer.Host == "" {
			peer.Host = d.validators[i].Host
		}
		if peer.Role == "" {
			peer.Role = d.validators[i].Role
		}
		if peer.P2PAddress == "" {
			peer.P2PAddress = defaultP2PAddress(peer.Host)
		}
		if peer.Status == "" {
			peer.Status = "expected"
		}
		if peer.Source == "" {
			peer.Source = "validator_set"
		}
		peer.Expected = true
		d.validatorPeers[d.validators[i].Address] = peer
	}
	for address := range d.validatorPeers {
		if !d.validatorAddressExistsLocked(address) {
			delete(d.validatorPeers, address)
		}
	}
	for key, sync := range d.validatorPeerSyncs {
		if !d.validatorAddressExistsLocked(sync.Source) || !d.validatorAddressExistsLocked(sync.Target) || sync.Source == sync.Target {
			delete(d.validatorPeerSyncs, key)
		}
	}
	for _, account := range d.accounts {
		if account.Lots == nil {
			account.Lots = map[string]int64{}
		}
	}
	if _, ok := d.accounts[ProtocolResourceProvider]; !ok {
		d.accounts[ProtocolResourceProvider] = &Account{Address: ProtocolResourceProvider, Balance: 0, Staked: 10_000_000, Lots: map[string]int64{}}
	}
	if _, ok := d.accounts[ProtocolResourceTreasury]; !ok {
		d.accounts[ProtocolResourceTreasury] = &Account{Address: ProtocolResourceTreasury, Balance: 0, Lots: map[string]int64{}}
	}
	d.ensureValidatorAccountsLocked()
}

func (d *Devnet) recordPersistenceErrorLocked(err error) {
	if err != nil {
		d.lastPersistenceError = err.Error()
		return
	}
	d.lastPersistenceError = ""
}

func (d *Devnet) newTxLocked(kind, from, to string, amount, fee int64, lots []LotFlow, memo string) Transaction {
	nonce := d.accountReadOnly(from).Nonce
	return Transaction{Hash: "0x" + hashParts("tx", kind, from, to, fmt.Sprint(amount), fmt.Sprint(nonce), fmt.Sprint(time.Now().UnixNano())), Type: kind, From: from, To: to, Amount: amount, Fee: fee, Nonce: nonce, Timestamp: time.Now().UTC(), LotFlows: lots, Memo: memo}
}

func (d *Devnet) moveLotsLocked(sender, receiver *Account, amount int64) ([]LotFlow, error) {
	flows, err := d.planLotMovementLocked(sender, receiver, amount)
	if err != nil {
		return nil, err
	}
	d.applyLotFlowsLocked(sender, receiver, flows)
	return flows, nil
}

func (d *Devnet) planLotMovementLocked(sender, receiver *Account, amount int64) ([]LotFlow, error) {
	if amount <= 0 {
		return nil, errors.New("lot movement amount must be positive")
	}
	remaining := amount
	flows := []LotFlow{}
	keys := make([]string, 0, len(sender.Lots))
	for lotID := range sender.Lots {
		keys = append(keys, lotID)
	}
	sort.Strings(keys)
	for _, lotID := range keys {
		if remaining == 0 {
			break
		}
		available := sender.Lots[lotID]
		if available <= 0 {
			continue
		}
		move := available
		if move > remaining {
			move = remaining
		}
		if sender != receiver && receiver.Lots[lotID] > math.MaxInt64-move {
			return nil, errors.New("recipient traceable lot balance would overflow")
		}
		flows = append(flows, LotFlow{LotID: lotID, Amount: move, From: sender.Address, To: receiver.Address})
		remaining -= move
	}
	if remaining != 0 {
		return nil, errors.New("insufficient traceable lot balance")
	}
	return flows, nil
}

func (d *Devnet) applyLotFlowsLocked(sender, receiver *Account, flows []LotFlow) {
	if receiver.Lots == nil {
		receiver.Lots = map[string]int64{}
	}
	for _, flow := range flows {
		sender.Lots[flow.LotID] -= flow.Amount
		receiver.Lots[flow.LotID] += flow.Amount
		lot := d.lots[flow.LotID]
		lot.LastInbound = receiver.Address
		d.lots[flow.LotID] = lot
	}
}

func (d *Devnet) activeDelegatedYNXTLocked(provider string) int64 {
	total := int64(0)
	for _, delegation := range d.resourceDelegations {
		if delegation.Provider == provider && delegation.Status == "active" {
			total += delegation.AmountYNXT
		}
	}
	return total
}

func (d *Devnet) newTransparencyEntryLocked(entryType, requestID, appealID, subject, action string, classification RequestValidityStatus, status string, reasons []string) TransparencyEntry {
	entry := TransparencyEntry{
		ID:             hashParts("transparency", entryType, requestID, appealID, subject, action, fmt.Sprint(time.Now().UnixNano()))[:24],
		Type:           entryType,
		RequestID:      requestID,
		AppealID:       appealID,
		Subject:        subject,
		Action:         action,
		Classification: classification,
		Status:         status,
		Reasons:        append([]string(nil), reasons...),
		CreatedAt:      time.Now().UTC(),
	}
	d.transparencyEntries[entry.ID] = entry
	return entry
}

func (d *Devnet) findPayIntentByIdempotencyLocked(merchant, idempotencyKey string) (PayIntent, bool) {
	if idempotencyKey == "" {
		return PayIntent{}, false
	}
	for _, intent := range d.payIntents {
		if intent.Merchant == merchant && intent.IdempotencyKey == idempotencyKey {
			return intent, true
		}
	}
	return PayIntent{}, false
}

func (d *Devnet) findInvoiceByIdempotencyLocked(intentID, idempotencyKey string) (Invoice, bool) {
	if idempotencyKey == "" {
		return Invoice{}, false
	}
	for _, invoice := range d.invoices {
		if invoice.IntentID == intentID && invoice.IdempotencyKey == idempotencyKey {
			return invoice, true
		}
	}
	return Invoice{}, false
}

func (d *Devnet) findRefundByIdempotencyLocked(intentID, idempotencyKey string) (RefundRecord, bool) {
	if idempotencyKey == "" {
		return RefundRecord{}, false
	}
	for _, refund := range d.refunds {
		if refund.IntentID == intentID && refund.IdempotencyKey == idempotencyKey {
			return refund, true
		}
	}
	return RefundRecord{}, false
}

func (d *Devnet) findPaySettlementByIdempotencyLocked(invoiceID, payer, idempotencyKey string) (PaySettlement, bool) {
	for _, settlement := range d.paySettlements {
		if settlement.InvoiceID == invoiceID && settlement.Payer == payer && settlement.IdempotencyKey == idempotencyKey {
			return settlement, true
		}
	}
	return PaySettlement{}, false
}

func (d *Devnet) findWebhookByIdempotencyLocked(intentID, eventType, idempotencyKey string) (WebhookSignature, bool) {
	if idempotencyKey == "" {
		return WebhookSignature{}, false
	}
	for _, signature := range d.webhookSignatures {
		if signature.IntentID == intentID && signature.EventType == eventType && signature.IdempotencyKey == idempotencyKey {
			return signature, true
		}
	}
	return WebhookSignature{}, false
}

func (d *Devnet) recordPayEventLocked(eventType, intentID, objectID, merchant string, amount int64, currency, idempotencyKey string, createdAt time.Time) PayEvent {
	event := PayEvent{
		ID:             hashParts("pay-event", eventType, intentID, objectID, idempotencyKey, fmt.Sprint(createdAt.UnixNano()))[:24],
		Type:           eventType,
		IntentID:       intentID,
		ObjectID:       objectID,
		Merchant:       merchant,
		Amount:         amount,
		Currency:       currency,
		IdempotencyKey: idempotencyKey,
		CreatedAt:      createdAt,
	}
	event.AuditHash = payEventAuditHash(event)
	d.payEvents[event.ID] = event
	return event
}

func (d *Devnet) recordPaySettlementEventLocked(settlement PaySettlement) PayEvent {
	event := d.recordPayEventLocked("invoice.paid", settlement.IntentID, settlement.ID, settlement.Merchant, settlement.Amount, settlement.Currency, settlement.IdempotencyKey, settlement.CreatedAt)
	event.InvoiceID = settlement.InvoiceID
	event.PayoutAddress = settlement.PayoutAddress
	event.Payer = settlement.Payer
	event.TransactionHash = settlement.TransactionHash
	event.AuditHash = payEventAuditHash(event)
	d.payEvents[event.ID] = event
	return event
}

func (d *Devnet) recordPayRefundCompletionEventLocked(refund RefundRecord) PayEvent {
	event := d.recordPayEventLocked("refund.completed", refund.IntentID, refund.ID, refund.Merchant, refund.Amount, refund.Currency, refund.CompletionIdempotencyKey, *refund.CompletedAt)
	event.InvoiceID = refund.InvoiceID
	event.SettlementID = refund.SettlementID
	event.PayoutAddress = refund.PayoutAddress
	event.Payer = refund.Payer
	event.TransactionHash = refund.TransactionHash
	event.AuditHash = payEventAuditHash(event)
	d.payEvents[event.ID] = event
	return event
}

func payEventAuditHash(event PayEvent) string {
	if event.Type == "invoice.paid" {
		return hashParts("pay-event-audit", event.Type, event.IntentID, event.InvoiceID, event.ObjectID, event.Merchant, event.PayoutAddress, event.Payer, event.TransactionHash, fmt.Sprint(event.Amount), event.Currency, event.IdempotencyKey, event.CreatedAt.Format(time.RFC3339Nano))
	}
	if event.Type == "refund.completed" {
		return hashParts("pay-event-audit", event.Type, event.IntentID, event.InvoiceID, event.SettlementID, event.ObjectID, event.Merchant, event.PayoutAddress, event.Payer, event.TransactionHash, fmt.Sprint(event.Amount), event.Currency, event.IdempotencyKey, event.CreatedAt.Format(time.RFC3339Nano))
	}
	if event.InvoiceID != "" {
		return hashParts("pay-event-audit", event.Type, event.IntentID, event.InvoiceID, event.ObjectID, event.Merchant, fmt.Sprint(event.Amount), event.Currency, event.IdempotencyKey, event.CreatedAt.Format(time.RFC3339Nano))
	}
	return hashParts("pay-event-audit", event.Type, event.IntentID, event.ObjectID, event.Merchant, fmt.Sprint(event.Amount), event.Currency, event.IdempotencyKey, event.CreatedAt.Format(time.RFC3339Nano))
}

func normalizePayAddress(value string) (native, canonical string, err error) {
	canonical, err = accountaddress.Normalize(strings.TrimSpace(value))
	if err != nil {
		return "", "", err
	}
	native, err = accountaddress.Encode(canonical)
	if err != nil {
		return "", "", err
	}
	return native, canonical, nil
}

func paySettlementAuditHash(value PaySettlement) string {
	return hashParts("pay-settlement-audit", value.ID, value.IntentID, value.InvoiceID, value.Merchant, value.PayoutAddress, value.Payer, fmt.Sprint(value.Amount), value.Currency, value.TransactionHash, fmt.Sprint(value.BlockNumber), value.Status, value.IdempotencyKey, value.CreatedAt.Format(time.RFC3339Nano))
}

func payRefundAuditHash(value RefundRecord) string {
	completedAt := ""
	if value.CompletedAt != nil {
		completedAt = value.CompletedAt.UTC().Format(time.RFC3339Nano)
	}
	return hashParts("pay-refund-audit", value.ID, value.IntentID, value.InvoiceID, value.SettlementID, value.Merchant, value.PayoutAddress, value.Payer, fmt.Sprint(value.Amount), value.Currency, value.Reason, value.Status, value.TransactionHash, fmt.Sprint(value.BlockNumber), value.IdempotencyKey, value.CompletionIdempotencyKey, value.CreatedAt.Format(time.RFC3339Nano), completedAt)
}

func (d *Devnet) evmLogsForTransactionLocked(tx Transaction, txIndex, firstLogIndex uint64) []EVMLog {
	if tx.Hash == "" || tx.BlockHash == "" || tx.BlockNum == 0 {
		return nil
	}
	log := EVMLog{
		Address:          evmAddressForLog(tx.To),
		Topics:           []string{evmTopic("ynx.tx." + tx.Type), evmTopic(tx.From), evmTopic(tx.To)},
		Data:             evmLogData(tx.Amount),
		BlockHash:        evmHash(tx.BlockHash),
		BlockNumber:      tx.BlockNum,
		TransactionHash:  tx.Hash,
		TransactionIndex: txIndex,
		LogIndex:         firstLogIndex,
		Removed:          false,
	}
	if tx.Type == "faucet" {
		log.Address = evmAddressForLog(FaucetAddress)
	}
	if tx.Type == "resource_delegate" || tx.Type == "resource_rent" {
		log.Address = evmAddressForLog(ProtocolResourceProvider)
	}
	if strings.HasPrefix(tx.Type, "contract_") && strings.HasPrefix(tx.To, "0x") {
		log.Address = evmAddressForLog(tx.To)
	}
	logs := []EVMLog{log}
	if tx.Type == "contract_call" && strings.HasPrefix(tx.Memo, "erc20-transfer:") {
		if transferLog, ok := erc20TransferLogFromMemo(tx, txIndex, firstLogIndex+uint64(len(logs))); ok {
			logs = append(logs, transferLog)
		}
	}
	if tx.Type == "contract_call" && !strings.HasPrefix(tx.Memo, "erc20-transfer:") {
		logs = append(logs, materializedExecutionLogs(tx, txIndex, firstLogIndex+uint64(len(logs)))...)
	}
	if tx.Type == "contract_deploy" && strings.HasPrefix(tx.To, "0x") {
		artifact, ok := d.contracts[tx.To]
		if ok {
			logs = append(logs, contractEventLogs(tx, artifact, txIndex, firstLogIndex+uint64(len(logs)))...)
		}
	}
	return logs
}

func contractExecutionLogs(address string, logs []ExecutionLog) []ExecutionLog {
	if len(logs) == 0 {
		return nil
	}
	out := make([]ExecutionLog, 0, len(logs))
	for _, log := range logs {
		log.Address = evmAddressForLog(address)
		out = append(out, log)
	}
	return out
}

func evmLogsFromExecutionLogs(logs []ExecutionLog) []EVMLog {
	if len(logs) == 0 {
		return nil
	}
	out := make([]EVMLog, 0, len(logs))
	for _, log := range logs {
		out = append(out, EVMLog{
			Address: evmAddressForLog(log.Address),
			Topics:  append([]string(nil), log.Topics...),
			Data:    normalizeLogData(log.Data),
		})
	}
	return out
}

func materializedExecutionLogs(tx Transaction, txIndex, firstLogIndex uint64) []EVMLog {
	if len(tx.Logs) == 0 {
		return nil
	}
	logs := make([]EVMLog, 0, len(tx.Logs))
	for i, log := range tx.Logs {
		address := log.Address
		if address == "" {
			address = tx.To
		}
		logs = append(logs, EVMLog{
			Address:          evmAddressForLog(address),
			Topics:           append([]string(nil), log.Topics...),
			Data:             normalizeLogData(log.Data),
			BlockHash:        evmHash(tx.BlockHash),
			BlockNumber:      tx.BlockNum,
			TransactionHash:  tx.Hash,
			TransactionIndex: txIndex,
			LogIndex:         firstLogIndex + uint64(i),
			Removed:          false,
		})
	}
	return logs
}

func normalizeLogData(data string) string {
	data = strings.TrimSpace(data)
	if data == "" {
		return "0x"
	}
	return normalizeHex(data)
}

func contractEventLogs(tx Transaction, artifact ContractArtifact, txIndex, firstLogIndex uint64) []EVMLog {
	address := evmAddressForLog(artifact.Address)
	logs := []EVMLog{{
		Address:          address,
		Topics:           []string{evmTopic("event:YNXContractDeployed(address,string)"), evmTopic(artifact.Deployer), evmTopic(artifact.Address)},
		Data:             evmHexData(artifact.SourceHash),
		BlockHash:        evmHash(tx.BlockHash),
		BlockNumber:      tx.BlockNum,
		TransactionHash:  tx.Hash,
		TransactionIndex: txIndex,
		LogIndex:         firstLogIndex,
		Removed:          false,
	}}
	nextIndex := firstLogIndex + 1
	for _, event := range artifact.Events {
		topics := []string{event.Topic, evmTopic(artifact.Deployer), evmTopic(artifact.Address)}
		logs = append(logs, EVMLog{
			Address:          address,
			Topics:           topics,
			Data:             evmHexData(event.Signature),
			BlockHash:        evmHash(tx.BlockHash),
			BlockNumber:      tx.BlockNum,
			TransactionHash:  tx.Hash,
			TransactionIndex: txIndex,
			LogIndex:         nextIndex,
			Removed:          false,
		})
		nextIndex++
	}
	return logs
}

func erc20TransferLogFromMemo(tx Transaction, txIndex, logIndex uint64) (EVMLog, bool) {
	parts := strings.Split(tx.Memo, ":")
	if len(parts) != 6 || parts[0] != "erc20-transfer" {
		return EVMLog{}, false
	}
	amount, ok := new(big.Int).SetString(parts[4], 10)
	if !ok {
		return EVMLog{}, false
	}
	return EVMLog{
		Address:          evmAddressForLog(tx.To),
		Topics:           []string{parts[5], evmTopic(parts[2]), evmTopic(parts[3])},
		Data:             "0x" + hex.EncodeToString(intToBytes32(amount)),
		BlockHash:        evmHash(tx.BlockHash),
		BlockNumber:      tx.BlockNum,
		TransactionHash:  tx.Hash,
		TransactionIndex: txIndex,
		LogIndex:         logIndex,
		Removed:          false,
	}, true
}

const solidityCommentOrString = `(?s)//[^\r\n]*|/\*.*?(?:\*/|\z)|"(?:\\.|[^"\\])*(?:"|\z)|'(?:\\.|[^'\\])*(?:'|\z)`

var solidityCommentsAndStrings = regexp.MustCompile(solidityCommentOrString)
var solidityEventTokens = regexp.MustCompile(solidityCommentOrString + `|\bevent\b`)
var solidityFunctionTokens = regexp.MustCompile(solidityCommentOrString + `|\bfunction\b`)
var solidityDeclarationTokens = regexp.MustCompile(solidityCommentOrString + `|[;{}]`)
var contractEventPattern = regexp.MustCompile(`(?s)^event\s+([A-Za-z_][A-Za-z0-9_]*)\s*\((.*?)\)\s*;\z`)
var contractFunctionHead = regexp.MustCompile(`^function\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(`)
var contractFunctionTail = regexp.MustCompile(`(?s)^((?:\s*(?:public|external|internal|private|pure|view|payable|virtual)\b|\s*override\b(?:\s*\([A-Za-z0-9_$., \t\r\n]+\))?)*)\s*(?:returns\s*\((.*?)\))?\s*\{\z`)
var solidityMutability = regexp.MustCompile(`\b(?:pure|view|payable)\b`)
var solidityParenthesisTokens = regexp.MustCompile(solidityCommentOrString + `|[()]`)
var solidityBraceTokens = regexp.MustCompile(solidityCommentOrString + `|[{}]`)

func buildContractArtifact(address, deployer, name, source string, verified bool, verifiedAt *time.Time) ContractArtifact {
	return buildContractArtifactWithArgs(address, deployer, name, source, verified, verifiedAt, nil)
}

func buildContractArtifactWithArgs(address, deployer, name, source string, verified bool, verifiedAt *time.Time, constructorArgs []string) ContractArtifact {
	compilerArtifact, hasCompilerArtifact := resolvePinnedCompilerArtifact(name, source)
	return buildContractArtifactFromCompiler(address, deployer, name, source, verified, verifiedAt, constructorArgs, compilerArtifact, hasCompilerArtifact, time.Now().UTC())
}

func mergeCompilerArtifactEvents(abiEvents, sourceEvents []ContractEventABI) []ContractEventABI {
	if len(abiEvents) > 0 {
		return abiEvents
	}
	return sourceEvents
}

func AnalyzeContractSource(name, source string) ContractArtifact {
	return buildContractArtifact("", "", name, source, false, nil)
}

func mergeCompilerArtifactFunctions(abiFunctions, sourceFunctions []ContractFunctionABI, source string) []ContractFunctionABI {
	returnValues := contractReturnValuesBySignature(sourceFunctions, source)
	functions := make([]ContractFunctionABI, 0, len(abiFunctions))
	for _, function := range abiFunctions {
		if value, ok := returnValues[function.Signature]; ok {
			function.ReturnValue = value
		}
		functions = append(functions, function)
	}
	return functions
}

func contractReturnValuesBySignature(sourceFunctions []ContractFunctionABI, source string) map[string]string {
	values := map[string]string{}
	for _, function := range sourceFunctions {
		if function.ReturnValue != "" {
			values[function.Signature] = function.ReturnValue
		}
	}
	for signature, value := range extractPublicGetterReturnValues(source) {
		values[signature] = value
	}
	return values
}

var publicGetterPattern = regexp.MustCompile(`(?m)\b(string|bool|uint(?:8|16|32|64|128|256)?)\s+public\s+([A-Za-z_][A-Za-z0-9_]*)\s*(?:=\s*([^;]+))?;`)
var publicStateSlotPattern = regexp.MustCompile(`(?m)\b((?:mapping\s*\([^;]+?\))|string|bool|uint(?:8|16|32|64|128|256)?)\s+public\s+([A-Za-z_][A-Za-z0-9_]*)\s*(?:=\s*([^;]+))?;`)

func extractPublicGetterReturnValues(source string) map[string]string {
	values := map[string]string{}
	matches := publicGetterPattern.FindAllStringSubmatch(source, -1)
	for _, match := range matches {
		if len(match) != 4 {
			continue
		}
		name := strings.TrimSpace(match[2])
		rawValue := strings.TrimSpace(match[3])
		if rawValue == "" {
			switch match[1] {
			case "string":
				rawValue = ""
			case "bool":
				rawValue = "false"
			default:
				rawValue = "0"
			}
		}
		values[name+"()"] = strings.Trim(strings.TrimSpace(rawValue), `"`)
	}
	return values
}

func extractRuntimeStorage(source, deployer string, constructorArgs []string) map[string]string {
	return runtimeStorageFromMatches(source, deployer, constructorArgs, publicStateSlotPattern.FindAllStringSubmatch(source, -1))
}

func runtimeStorageFromMatches(source, deployer string, constructorArgs []string, matches [][]string) map[string]string {
	storage := map[string]string{}
	for slot, match := range matches {
		if len(match) != 4 {
			continue
		}
		kind := strings.TrimSpace(match[1])
		rawValue := strings.Trim(strings.TrimSpace(match[3]), `"`)
		switch {
		case strings.HasPrefix(kind, "uint"):
			if rawValue == "" {
				rawValue = "0"
			}
			parsed, err := strconv.ParseUint(rawValue, 10, 64)
			if err == nil {
				storage[storageKey(big.NewInt(int64(slot)))] = fmt.Sprintf("0x%064x", parsed)
			}
		case kind == "bool":
			if strings.EqualFold(rawValue, "true") {
				storage[storageKey(big.NewInt(int64(slot)))] = "0x" + strings.Repeat("0", 63) + "1"
			} else {
				storage[storageKey(big.NewInt(int64(slot)))] = "0x" + strings.Repeat("0", 64)
			}
		}
	}
	if len(constructorArgs) != 0 {
		stateSlots := runtimeStorageSlotMetadata(matches)
		applyConstructorArgsToRuntimeStorage(source, deployer, constructorArgs, stateSlots, storage)
	}
	if len(storage) == 0 {
		return nil
	}
	return storage
}

func extractRuntimeStorageSlots(source string) map[string]int {
	return runtimeStorageSlotsFromMatches(publicStateSlotPattern.FindAllStringSubmatch(source, -1))
}

func runtimeStorageSlotsFromMatches(matches [][]string) map[string]int {
	if len(matches) == 0 {
		return nil
	}
	slots := make(map[string]int, len(matches))
	for slot, match := range matches {
		slots[strings.TrimSpace(match[2])] = slot
	}
	return slots
}

func runtimeStorageSlotMetadata(matches [][]string) map[string]struct {
	Kind string
	Slot int
} {
	stateSlots := map[string]struct {
		Kind string
		Slot int
	}{}
	for slot, match := range matches {
		if len(match) != 4 {
			continue
		}
		stateSlots[strings.TrimSpace(match[2])] = struct {
			Kind string
			Slot int
		}{Kind: strings.TrimSpace(match[1]), Slot: slot}
	}
	return stateSlots
}

var constructorPattern = regexp.MustCompile(`(?s)constructor\s*\((.*?)\)\s*\{(.*?)\}`)
var constructorAssignmentPattern = regexp.MustCompile(`(?m)\b([A-Za-z_][A-Za-z0-9_]*)\s*=\s*([A-Za-z_][A-Za-z0-9_]*)\s*;`)
var constructorMappingSenderAssignmentPattern = regexp.MustCompile(`(?m)\b([A-Za-z_][A-Za-z0-9_]*)\s*\[\s*msg\.sender\s*\]\s*=\s*([A-Za-z_][A-Za-z0-9_]*)\s*;`)

func applyConstructorArgsToRuntimeStorage(source, deployer string, constructorArgs []string, stateSlots map[string]struct {
	Kind string
	Slot int
}, storage map[string]string) {
	if len(constructorArgs) == 0 {
		return
	}
	match := constructorPattern.FindStringSubmatch(source)
	if len(match) != 3 {
		return
	}
	inputs := parseContractEventInputs(match[1])
	argValues := map[string]string{}
	for i, input := range inputs {
		if i >= len(constructorArgs) {
			break
		}
		argValues[input.Name] = strings.TrimSpace(constructorArgs[i])
	}
	for _, assignment := range constructorAssignmentPattern.FindAllStringSubmatch(match[2], -1) {
		if len(assignment) != 3 {
			continue
		}
		stateName := strings.TrimSpace(assignment[1])
		argName := strings.TrimSpace(assignment[2])
		slot, ok := stateSlots[stateName]
		if !ok || !strings.HasPrefix(slot.Kind, "uint") {
			continue
		}
		parsed, err := strconv.ParseUint(argValues[argName], 10, 64)
		if err != nil {
			continue
		}
		storage[storageKey(big.NewInt(int64(slot.Slot)))] = fmt.Sprintf("0x%064x", parsed)
	}
	for _, assignment := range constructorMappingSenderAssignmentPattern.FindAllStringSubmatch(match[2], -1) {
		if len(assignment) != 3 {
			continue
		}
		stateName := strings.TrimSpace(assignment[1])
		argName := strings.TrimSpace(assignment[2])
		slot, ok := stateSlots[stateName]
		if !ok || !strings.HasPrefix(slot.Kind, "mapping") || !strings.Contains(slot.Kind, "address") || !strings.Contains(slot.Kind, "uint") {
			continue
		}
		parsed, err := strconv.ParseUint(argValues[argName], 10, 64)
		if err != nil {
			continue
		}
		key, ok := solidityMappingStorageKey(evmAddressForLog(deployer), slot.Slot)
		if !ok {
			continue
		}
		storage[key] = fmt.Sprintf("0x%064x", parsed)
	}
}

func solidityMappingStorageKey(address string, slot int) (string, bool) {
	address = strings.TrimPrefix(strings.ToLower(strings.TrimSpace(address)), "0x")
	if len(address) != 40 {
		return "", false
	}
	addressBytes, err := hex.DecodeString(address)
	if err != nil {
		return "", false
	}
	preimage := make([]byte, 64)
	copy(preimage[32-len(addressBytes):32], addressBytes)
	copy(preimage[32:64], intToBytes32(big.NewInt(int64(slot))))
	return "0x" + hex.EncodeToString(legacyKeccak256(preimage)), true
}

func decodeERC20TransferCalldata(callData string) (string, *big.Int, error) {
	raw, err := hex.DecodeString(strings.TrimPrefix(callData, "0x"))
	if err != nil || len(raw) != 68 {
		return "", nil, errors.New("transfer(address,uint256) calldata must be selector plus two ABI words")
	}
	recipient := "0x" + hex.EncodeToString(raw[16:36])
	amount := new(big.Int).SetBytes(raw[36:68])
	return recipient, amount, nil
}

func contractCallMemo(kind, from, to string, amount *big.Int, eventTopic string) string {
	return strings.Join([]string{kind, "v1", evmAddressForLog(from), evmAddressForLog(to), amount.Text(10), eventTopic}, ":")
}

func boundedContractCallMemo(signature string) string {
	return strings.Join([]string{"bounded-evm-call", "v1", strings.ReplaceAll(signature, ":", "_")}, ":")
}

func transferEventTopic(artifact ContractArtifact) string {
	for _, event := range artifact.Events {
		if event.Signature == "Transfer(address,address,uint256)" {
			return event.Topic
		}
	}
	return evmTopic("event:Transfer(address,address,uint256)")
}

func mustDecodeHexWord(value string) []byte {
	decoded, _ := hex.DecodeString(strings.TrimPrefix(value, "0x"))
	return decoded
}

func cleanConstructorArgs(args []string) []string {
	cleaned := make([]string, 0, len(args))
	for _, arg := range args {
		arg = strings.TrimSpace(arg)
		if arg != "" {
			cleaned = append(cleaned, arg)
		}
	}
	if len(cleaned) == 0 {
		return nil
	}
	return cleaned
}

func normalizeHex(value string) string {
	value = strings.ToLower(strings.TrimSpace(value))
	if value == "" {
		return ""
	}
	if !strings.HasPrefix(value, "0x") {
		value = "0x" + value
	}
	for _, char := range strings.TrimPrefix(value, "0x") {
		if (char < '0' || char > '9') && (char < 'a' || char > 'f') {
			return ""
		}
	}
	return value
}

func contractVerificationEvidence(artifact ContractArtifact) ContractVerificationEvidence {
	localStatus := "local-verifier-evidence"
	if artifact.CompilerArtifact != nil {
		localStatus = "local-hardhat-artifact-verifier-evidence"
	}
	return ContractVerificationEvidence{
		Address:                          artifact.Address,
		Name:                             artifact.Name,
		Verified:                         artifact.Verified,
		VerifierStatus:                   artifact.VerifierStatus,
		ArtifactKind:                     artifact.ArtifactKind,
		SourceHash:                       artifact.SourceHash,
		BytecodeHash:                     artifact.BytecodeHash,
		DeployedBytecodeHash:             artifact.DeployedBytecodeHash,
		ArtifactHash:                     artifact.ArtifactHash,
		CompilerConfigHash:               artifact.CompilerConfigHash,
		Compiler:                         artifact.Compiler,
		CompilerArtifact:                 artifact.CompilerArtifact,
		CompilerExecutionStatus:          artifact.CompilerExecutionStatus,
		VerifierMode:                     artifact.VerifierMode,
		ReproducibleBuild:                artifact.ReproducibleBuild,
		ReproducibilityStatus:            artifact.ReproducibilityStatus,
		DeployedBytecodeComparisonStatus: artifact.DeployedBytecodeComparisonStatus,
		LocalServiceStatus:               localStatus,
		RemotePublicProofStatus:          "not_remote_public_proof",
		Limitations: append([]string{
			"local verifier evidence only; public proof requires a deployed remote verifier or explorer-backed bytecode check",
			"local devnet does not claim mainnet launch or third-party verification",
		}, artifact.Limitations...),
		GeneratedAt: time.Now().UTC(),
	}
}

func extractContractEvents(source string) []ContractEventABI {
	events := []ContractEventABI{}
	for source != "" {
		var declaration string
		declaration, source = nextSolidityDeclaration(source, solidityEventTokens, "event")
		if declaration == "" {
			break
		}
		if declaration[len(declaration)-1] != ';' {
			continue
		}
		match := contractEventPattern.FindStringSubmatch(withoutSolidityComments(declaration))
		if match == nil {
			continue
		}
		name := match[1]
		inputs := parseContractEventInputs(normalizeSolidityArrayTypes(match[2]))
		types := make([]string, 0, len(inputs))
		for _, input := range inputs {
			types = append(types, input.Type)
		}
		signature := fmt.Sprintf("%s(%s)", name, strings.Join(types, ","))
		events = append(events, ContractEventABI{Name: name, Signature: signature, Topic: evmTopic("event:" + signature), Inputs: inputs, Source: "solidity-source"})
	}
	return events
}

func parseContractEventInputs(raw string) []ContractEventInput {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return nil
	}
	parts := strings.Split(raw, ",")
	inputs := make([]ContractEventInput, 0, len(parts))
	for i, part := range parts {
		tokens := strings.Fields(strings.TrimSpace(part))
		if len(tokens) == 0 {
			continue
		}
		input := ContractEventInput{Name: fmt.Sprintf("arg%d", i), Type: tokens[0]}
		for _, token := range tokens[1:] {
			switch token {
			case "indexed":
				input.Indexed = true
			case "memory", "storage", "calldata", "payable":
				// A type qualifier is not a parameter name.
			default:
				input.Name = token
			}
		}
		inputs = append(inputs, input)
	}
	return inputs
}

func extractContractFunctions(source string, sourcePreview bool) []ContractFunctionABI {
	functions := []ContractFunctionABI{}
	for source != "" {
		var declaration string
		declaration, source = nextSolidityDeclaration(source, solidityFunctionTokens, "function")
		if declaration == "" {
			break
		}
		if declaration[len(declaration)-1] != '{' {
			continue
		}
		declaration = withoutSolidityComments(declaration)
		head := contractFunctionHead.FindStringSubmatch(declaration)
		if head == nil {
			continue
		}
		inputsAndTail := declaration[len(head[0]):]
		inputEnd := solidityClosingDelimiter(inputsAndTail, solidityParenthesisTokens, "(", ")")
		if inputEnd < 0 {
			continue
		}
		tail := contractFunctionTail.FindStringSubmatch(inputsAndTail[inputEnd+1:])
		if tail == nil {
			continue
		}
		bodyEnd := solidityClosingDelimiter(source, solidityBraceTokens, "{", "}")
		if bodyEnd < 0 {
			break
		}
		body := source[:bodyEnd]
		source = source[bodyEnd+1:]

		name := head[1]
		inputs := parseContractEventInputs(normalizeSolidityArrayTypes(inputsAndTail[:inputEnd]))
		stateMutability := solidityMutability.FindString(tail[1])
		if stateMutability == "" {
			stateMutability = "nonpayable"
		}
		outputs := parseContractReturnTypes(normalizeSolidityArrayTypes(tail[2]))
		types := make([]string, 0, len(inputs))
		for _, input := range inputs {
			types = append(types, input.Type)
		}
		signature := fmt.Sprintf("%s(%s)", name, strings.Join(types, ","))
		expression := extractSimpleReturnExpression(body)
		returnValue := sourceReturnValue(expression, outputs)
		stringLiteral := false
		if sourcePreview && len(outputs) == 1 && outputs[0] == "string" {
			if literal, ok := simpleSolidityStringLiteral(expression); ok {
				returnValue = literal
				stringLiteral = true
			}
		}
		functions = append(functions, ContractFunctionABI{
			Name:                name,
			Signature:           signature,
			Selector:            "0x" + hashParts("evm-selector", signature)[:8],
			SelectorSource:      "local-deterministic-source-signature",
			Inputs:              inputs,
			Outputs:             outputs,
			StateMutability:     stateMutability,
			ReturnValue:         returnValue,
			SourceStringLiteral: stringLiteral,
		})
	}
	return functions
}

func nextSolidityDeclaration(source string, tokens *regexp.Regexp, keyword string) (declaration, rest string) {
	for offset := 0; offset < len(source); {
		token := tokens.FindStringIndex(source[offset:])
		if token == nil {
			break
		}
		start := offset + token[0]
		offset += token[1]
		if source[start:offset] != keyword || (start > 0 && source[start-1] == '$') {
			continue
		}
		end := solidityDeclarationEnd(source[offset:])
		if end < 0 {
			break
		}
		end += offset + 1
		return source[start:end], source[end:]
	}
	return "", ""
}

// A bodyless declaration ends at its semicolon, even when the next function
// in the same source file has a body.
func solidityDeclarationEnd(source string) int {
	for offset := 0; offset < len(source); {
		match := solidityDeclarationTokens.FindStringIndex(source[offset:])
		if match == nil {
			break
		}
		start, end := offset+match[0], offset+match[1]
		switch source[start:end] {
		case ";", "{", "}":
			return start
		}
		offset = end
	}
	return -1
}

func solidityClosingDelimiter(source string, tokens *regexp.Regexp, opening, closing string) int {
	depth := 1
	for offset := 0; offset < len(source); {
		match := tokens.FindStringIndex(source[offset:])
		if match == nil {
			break
		}
		start, end := offset+match[0], offset+match[1]
		switch source[start:end] {
		case opening:
			depth++
		case closing:
			depth--
			if depth == 0 {
				return start
			}
		}
		offset = end
	}
	return -1
}

func withoutSolidityComments(raw string) string {
	if !strings.Contains(raw, "//") && !strings.Contains(raw, "/*") {
		return raw
	}
	var cleaned strings.Builder
	copiedThrough := 0
	for offset := 0; offset < len(raw); {
		match := solidityCommentsAndStrings.FindStringIndex(raw[offset:])
		if match == nil {
			break
		}
		start := offset + match[0]
		offset += match[1]
		if raw[start] != '/' {
			continue
		}
		cleaned.WriteString(raw[copiedThrough:start])
		// A comment separates tokens in the same way as whitespace.
		cleaned.WriteByte(' ')
		copiedThrough = offset
	}
	if copiedThrough == 0 {
		return raw
	}
	cleaned.WriteString(raw[copiedThrough:])
	return cleaned.String()
}

var solidityArraySuffix = regexp.MustCompile(`[ \t\r\n]*\[[ \t\r\n]*(?:0x[0-9A-Fa-f_]+|[0-9][0-9_]*)?[ \t\r\n]*\]`)

func normalizeSolidityArrayTypes(raw string) string {
	if !strings.Contains(raw, "[") {
		return raw
	}
	return solidityArraySuffix.ReplaceAllStringFunc(raw, func(suffix string) string {
		compact := strings.Join(strings.Fields(suffix), "")
		literal := compact[1 : len(compact)-1]
		digits, base := solidityIntegerLiteralDigits(literal)
		if digits == "" || (base == 10 && digits == literal) {
			return compact
		}
		length, ok := new(big.Int).SetString(digits, base)
		if !ok || length.Sign() <= 0 || length.BitLen() > 256 {
			return compact
		}
		return "[" + length.Text(10) + "]"
	})
}

func parseContractReturnTypes(raw string) []string {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return nil
	}
	parts := strings.Split(raw, ",")
	outputs := make([]string, 0, len(parts))
	for _, part := range parts {
		tokens := strings.Fields(strings.TrimSpace(part))
		if len(tokens) > 0 {
			outputs = append(outputs, tokens[0])
		}
	}
	return outputs
}

// Match comments and quoted text as whole tokens, so their contents cannot
// become return keywords or statement delimiters.
var simpleReturnTokens = regexp.MustCompile(solidityCommentOrString + `|[[:alnum:]_$]+|;`)

func extractSimpleReturnExpression(body string) string {
	valueStart := -1
	for offset := 0; offset < len(body); {
		match := simpleReturnTokens.FindStringIndex(body[offset:])
		if match == nil {
			break
		}
		start, end := offset+match[0], offset+match[1]
		switch body[start:end] {
		case "return":
			if valueStart < 0 {
				valueStart = end
			}
		case ";":
			if valueStart >= 0 {
				return strings.TrimSpace(withoutSolidityComments(body[valueStart:start]))
			}
		}
		offset = end
	}
	return ""
}

func sourceReturnValue(value string, outputs []string) string {
	if len(outputs) == 1 && (strings.HasPrefix(value, `hex"`) || strings.HasPrefix(value, "hex'")) {
		if outputs[0] == "bytes" {
			if _, ok := appendSolidityHexLiterals(nil, value, len(value)/2); ok {
				return value
			}
		} else if width := fixedBytesABIWidth(outputs[0]); width != 0 {
			if _, ok := fixedBytesABILiteralWord(value, width); ok {
				return value
			}
		}
	}
	return strings.Trim(value, `"`)
}

func simpleSolidityStringLiteral(expression string) (string, bool) {
	value, unicodeLiteral := strings.CutPrefix(expression, "unicode")
	first, rest, ok := takeSolidityPreviewString(value, unicodeLiteral)
	if !ok {
		return "", false
	}
	if rest == "" {
		return first, utf8.ValidString(first)
	}

	var joined strings.Builder
	joined.WriteString(first)
	for rest != "" {
		value, nextUnicode := strings.CutPrefix(rest, "unicode")
		if nextUnicode != unicodeLiteral {
			return "", false
		}
		var literal string
		literal, rest, ok = takeSolidityPreviewString(value, unicodeLiteral)
		if !ok {
			return "", false
		}
		joined.WriteString(literal)
	}
	// A character encoded with byte escapes can span adjacent literals.
	text := joined.String()
	return text, utf8.ValidString(text)
}

func takeSolidityPreviewString(value string, unicodeLiteral bool) (string, string, bool) {
	if len(value) < 2 || (value[0] != '"' && value[0] != '\'') {
		return "", "", false
	}
	quote, text := value[0], value[1:]
	segmentStart := 0
	var decoded strings.Builder
	for offset := 0; offset < len(text); offset++ {
		token := text[offset]
		if token != quote && token != '\\' {
			continue
		}
		segment := text[segmentStart:offset]
		if !validSolidityPreviewText(segment, unicodeLiteral) {
			return "", "", false
		}
		if token == quote {
			rest := strings.TrimLeft(text[offset+1:], " \t\r\n")
			if segmentStart == 0 {
				return segment, rest, true
			}
			decoded.WriteString(segment)
			return decoded.String(), rest, true
		}

		offset++
		if offset == len(text) {
			return "", "", false
		}
		decoded.WriteString(segment)
		switch escape := text[offset]; escape {
		case '\n':
			// An escaped line break continues the literal without adding text.
		case '\r':
			if offset+1 < len(text) && text[offset+1] == '\n' {
				offset++
			}
		case 'n':
			decoded.WriteByte('\n')
		case 'r':
			decoded.WriteByte('\r')
		case 't':
			decoded.WriteByte('\t')
		case '\\', '"', '\'':
			decoded.WriteByte(escape)
		case 'x', 'u':
			count := 2
			if escape == 'u' {
				count = 4
			}
			if len(text)-offset-1 < count {
				return "", "", false
			}
			var encoded [2]byte
			if _, err := hex.Decode(encoded[:], []byte(text[offset+1:offset+1+count])); err != nil {
				return "", "", false
			}
			if escape == 'x' {
				decoded.WriteByte(encoded[0])
			} else {
				r := rune(binary.BigEndian.Uint16(encoded[:]))
				if !utf8.ValidRune(r) {
					return "", "", false
				}
				decoded.WriteRune(r)
			}
			offset += count
		default:
			return "", "", false
		}
		segmentStart = offset + 1
	}
	return "", "", false
}

func validSolidityPreviewText(text string, unicodeLiteral bool) bool {
	if !utf8.ValidString(text) {
		return false
	}
	for _, char := range text {
		if char < ' ' || char == 0x7f || (!unicodeLiteral && char > 0x7f) {
			return false
		}
	}
	return true
}

func fixedBytesABILiteralWord(value string, width int) (word [32]byte, ok bool) {
	if digits, numeric := strings.CutPrefix(value, "0x"); numeric {
		digits = withoutSolidityNumericSeparators(digits)
		if len(digits) != 2*width {
			return word, false
		}
		_, err := hex.Decode(word[:], []byte(digits))
		return word, err == nil
	}
	_, ok = appendSolidityHexLiterals(word[:0], value, width)
	return word, ok
}

func appendSolidityHexLiterals(data []byte, value string, limit int) ([]byte, bool) {
	for {
		quoted, isHex := strings.CutPrefix(value, "hex")
		if !isHex || len(quoted) < 2 || (quoted[0] != '"' && quoted[0] != '\'') {
			return nil, false
		}
		digits, rest, closed := strings.Cut(quoted[1:], quoted[:1])
		if !closed {
			return nil, false
		}
		// Solidity allows a separator between complete byte pairs.
		for digits != "" {
			if len(data) == limit || len(digits) < 2 {
				return nil, false
			}
			var decoded [1]byte
			if _, err := hex.Decode(decoded[:], []byte(digits[:2])); err != nil {
				return nil, false
			}
			data = append(data, decoded[0])
			digits = digits[2:]
			if afterSeparator, separated := strings.CutPrefix(digits, "_"); separated {
				if afterSeparator == "" {
					return nil, false
				}
				digits = afterSeparator
			}
		}
		value = strings.TrimLeft(rest, " \t\r\n")
		if value == "" {
			return data, true
		}
	}
}

const (
	abiAddressBytes       = 20
	abiAddressPadding     = 32 - abiAddressBytes
	abiDynamicHeaderBytes = 2 * 32
	abiZeroWord           = "0x0000000000000000000000000000000000000000000000000000000000000000"
)

func encodeContractReturn(value string, outputs []string) string {
	if len(outputs) == 0 {
		return "0x"
	}
	output := outputs[0]
	width, signed := integerABIType(output)
	if len(outputs) == 1 || output == "bool" || width != 0 {
		if encoded, ok := encodeContractLiteral(value, output); ok {
			return encoded
		}
	}
	if output == "bool" || (width != 0 && !signed) {
		return abiZeroWord
	}
	return evmHexData(value)
}

// encodeContractLiteral reports whether a source value can be encoded as the declared ABI type.
func encodeContractLiteral(value, output string) (string, bool) {
	switch output {
	case "bool":
		return encodeBoolABIWord(value)
	case "bytes":
		if data, ok := appendSolidityHexLiterals(nil, value, len(value)/2); ok {
			return encodeABIDynamicBytes(data), true
		}
		return "", false
	case "address":
		if digits, ok := strings.CutPrefix(value, "0x"); ok && len(digits) == 2*abiAddressBytes {
			var word [32]byte
			if _, err := hex.Decode(word[abiAddressPadding:], []byte(digits)); err == nil {
				return "0x" + hex.EncodeToString(word[:]), true
			}
		}
		return encodeAddressCastABIWord(value)
	}
	if width := fixedBytesABIWidth(output); width != 0 {
		if word, ok := fixedBytesABILiteralWord(value, width); ok {
			return "0x" + hex.EncodeToString(word[:]), true
		}
		return "", false
	}
	width, signed := integerABIType(output)
	switch {
	case signed:
		return encodeSignedABIWord(value, width)
	case width != 0:
		return encodeUnsignedABIWord(value, width)
	default:
		return "", false
	}
}

func encodeBoolABIWord(value string) (string, bool) {
	switch {
	case strings.EqualFold(value, "true"):
		return "0x" + strings.Repeat("0", 63) + "1", true
	case strings.EqualFold(value, "false"):
		return abiZeroWord, true
	default:
		return "", false
	}
}

func encodeUnsignedABIWord(value string, width int) (string, bool) {
	digits, base := solidityIntegerLiteralDigits(value)
	if digits == "" {
		return "", false
	}
	if width <= 64 {
		word, err := strconv.ParseUint(digits, base, width)
		if err != nil {
			return "", false
		}
		return fmt.Sprintf("0x%064x", word), true
	}
	word, ok := new(big.Int).SetString(digits, base)
	if !ok || word.BitLen() > width {
		return "", false
	}
	return fmt.Sprintf("0x%064x", word), true
}

func encodeAddressCastABIWord(value string) (string, bool) {
	cast, argument, ok := strings.Cut(value, "(")
	if !ok {
		return "", false
	}
	argument, ok = strings.CutSuffix(argument, ")")
	if !ok {
		return "", false
	}
	argument = strings.TrimSpace(argument)
	switch strings.TrimSpace(cast) {
	case "payable":
		// Solidity allows the zero literal without an intermediate address cast.
		if argument == "0" {
			return abiZeroWord, true
		}
	case "address":
		digits, base := solidityIntegerLiteralDigits(argument)
		if digits == "" {
			return "", false
		}
		word, valid := new(big.Int).SetString(digits, base)
		if valid && word.BitLen() <= 8*abiAddressBytes {
			return hexWord(word), true
		}
	}
	return "", false
}

func encodeSignedABIWord(value string, width int) (string, bool) {
	magnitude, negative := strings.CutPrefix(value, "-")
	digits, base := solidityIntegerLiteralDigits(magnitude)
	if digits == "" {
		return "", false
	}
	word, ok := new(big.Int).SetString(digits, base)
	if !ok {
		return "", false
	}
	if negative {
		minMagnitude := new(big.Int).Lsh(big.NewInt(1), uint(width-1))
		if word.Cmp(minMagnitude) > 0 {
			return "", false
		}
		word.Neg(word)
	} else if word.BitLen() >= width {
		return "", false
	}
	return hexWord(word), true
}

// Leave the sign to the caller and preserve decimal interpretation of leading
// zeros. Only the explicit Solidity hex prefix switches the base.
func solidityIntegerLiteralDigits(value string) (string, int) {
	digits, hexLiteral := strings.CutPrefix(value, "0x")
	base, maxDigits := 10, 78
	if hexLiteral {
		base, maxDigits = 16, 64
	}
	digits = withoutSolidityNumericSeparators(digits)
	if digits == "" {
		return "", 0
	}
	digits = strings.TrimLeft(digits, "0")
	if digits == "" {
		return "0", base
	}
	if len(digits) > maxDigits || digits[0] == '+' || digits[0] == '-' {
		return "", 0
	}
	return digits, base
}

func withoutSolidityNumericSeparators(digits string) string {
	if !strings.Contains(digits, "_") {
		return digits
	}
	if digits[0] == '_' || digits[len(digits)-1] == '_' || strings.Contains(digits, "__") {
		return ""
	}
	return strings.ReplaceAll(digits, "_", "")
}

func decodeContractReturn(encoded string, outputs []string) string {
	if len(outputs) == 0 {
		return ""
	}
	// Three ABI words cover scalar results and dynamic results up to 32 bytes.
	var scratch [3 * 32]byte
	payload, err := decodeEVMInput(encoded, scratch[:])
	if err != nil || len(payload) == 0 {
		return ""
	}
	if len(payload) < 32 {
		return encoded
	}
	if len(outputs) == 1 && (outputs[0] == "string" || outputs[0] == "bytes") {
		data, ok := decodeABIDynamicBytes(payload)
		if !ok {
			return encoded
		}
		if outputs[0] == "bytes" {
			// The ABI decoder already validated the hex data and its padding.
			digits := strings.TrimPrefix(encoded, "0x")
			start := hex.EncodedLen(abiDynamicHeaderBytes)
			return "0x" + strings.ToLower(digits[start:start+hex.EncodedLen(len(data))])
		}
		if utf8.Valid(data) {
			return string(data)
		}
		return encoded
	}
	if len(outputs) == 1 && outputs[0] == "address" {
		if len(payload) == 32 && bytes.Count(payload[:abiAddressPadding], []byte{0}) == abiAddressPadding {
			return "0x" + hex.EncodeToString(payload[abiAddressPadding:])
		}
		return encoded
	}
	if width := fixedBytesABIWidth(outputs[0]); len(outputs) == 1 && len(payload) == 32 && width != 0 {
		for _, padding := range payload[width:] {
			if padding != 0 {
				return encoded
			}
		}
		return "0x" + hex.EncodeToString(payload[:width])
	}
	const lowWordOffset = 32 - 8
	wordBytes := payload[:32]
	if outputs[0] == "bool" {
		if len(outputs) == 1 {
			if len(payload) != 32 || wordBytes[31] > 1 || [31]byte(wordBytes[:31]) != [31]byte{} {
				return encoded
			}
			return strconv.FormatBool(wordBytes[31] == 1)
		}
		return strconv.FormatBool(bytes.Count(wordBytes, []byte{0}) != len(wordBytes))
	}
	width, signed := integerABIType(outputs[0])
	if width == 0 || (len(outputs) == 1 && len(payload) != 32) {
		return encoded
	}
	if !signed {
		if len(outputs) == 1 {
			padding := 32 - width/8
			if bytes.Count(wordBytes[:padding], []byte{0}) != padding {
				return encoded
			}
		}
		if bytes.Count(wordBytes[:lowWordOffset], []byte{0}) == lowWordOffset {
			return strconv.FormatUint(binary.BigEndian.Uint64(wordBytes[lowWordOffset:]), 10)
		}
	}
	negative := false
	if signed {
		start := 32 - width/8
		negative = wordBytes[start]&0x80 != 0
		extension := byte(0)
		if negative {
			extension = 0xff
		}
		for _, high := range wordBytes[:start] {
			if high != extension {
				return encoded
			}
		}
		low := binary.BigEndian.Uint64(wordBytes[lowWordOffset:])
		if width <= 64 || ((int64(low) < 0) == negative &&
			bytes.Count(wordBytes[start:lowWordOffset], []byte{extension}) == lowWordOffset-start) {
			return strconv.FormatInt(int64(low), 10)
		}
	}
	word := new(big.Int).SetBytes(wordBytes)
	if negative {
		word.Sub(word, uint256Mod)
	}
	return word.Text(10)
}

func encodeABIDynamicBytes(data []byte) string {
	const wordSize = 32
	var header [2 * wordSize]byte
	header[wordSize-1] = wordSize
	binary.BigEndian.PutUint64(header[len(header)-8:], uint64(len(data)))

	padding := (wordSize - len(data)%wordSize) % wordSize
	var encoded strings.Builder
	encoded.Grow(2 + hex.EncodedLen(len(header)+len(data)+padding))
	encoded.WriteString("0x")
	var scratch [512]byte
	n := hex.Encode(scratch[:], header[:])
	encoded.Write(scratch[:n])
	for len(data) > 0 {
		chunk := min(len(data), len(scratch)/2)
		n = hex.Encode(scratch[:], data[:chunk])
		encoded.Write(scratch[:n])
		data = data[chunk:]
	}
	const paddingHex = "0000000000000000000000000000000000000000000000000000000000000000"
	encoded.WriteString(paddingHex[:hex.EncodedLen(padding)])
	return encoded.String()
}

func decodeABIDynamicBytes(payload []byte) ([]byte, bool) {
	if len(payload) < abiDynamicHeaderBytes {
		return nil, false
	}
	tail := payload[abiDynamicHeaderBytes:]
	size, ok := abiDynamicBytesSize(payload[:abiDynamicHeaderBytes], len(tail))
	if !ok || bytes.Count(tail[size:], []byte{0}) != len(tail)-size {
		return nil, false
	}
	return tail[:size], true
}

func abiDynamicBytesSize(header []byte, tailSize int) (int, bool) {
	const wordSize = 32
	if header[wordSize-1] != wordSize || bytes.Count(header[:wordSize-1], []byte{0}) != wordSize-1 {
		return 0, false
	}
	const lengthOffset = abiDynamicHeaderBytes - 8
	if bytes.Count(header[wordSize:lengthOffset], []byte{0}) != lengthOffset-wordSize {
		return 0, false
	}
	length := binary.BigEndian.Uint64(header[lengthOffset:])
	if length > uint64(tailSize) {
		return 0, false
	}
	size := int(length)
	if tailSize-size != (wordSize-size%wordSize)%wordSize {
		return 0, false
	}
	return size, true
}

func fixedBytesABIWidth(output string) int {
	suffix, ok := strings.CutPrefix(output, "bytes")
	if !ok || len(suffix) == 0 || len(suffix) > 2 || suffix[0] < '1' || suffix[0] > '9' {
		return 0
	}
	width, err := strconv.Atoi(suffix)
	if err != nil || width < 1 || width > 32 {
		return 0
	}
	return width
}

func integerABIType(output string) (width int, signed bool) {
	suffix, ok := strings.CutPrefix(output, "uint")
	if !ok {
		suffix, ok = strings.CutPrefix(output, "int")
		if !ok {
			return 0, false
		}
		signed = true
	}
	if suffix == "" {
		return 256, signed
	}
	if len(suffix) > 3 || suffix[0] < '1' || suffix[0] > '9' {
		return 0, false
	}
	width, err := strconv.Atoi(suffix)
	if err != nil || width < 8 || width > 256 || width%8 != 0 {
		return 0, false
	}
	return width, signed
}

func contractFunctionSignatures(functions []ContractFunctionABI) []string {
	signatures := make([]string, 0, len(functions))
	for _, function := range functions {
		signatures = append(signatures, function.Signature)
	}
	return signatures
}

func evmLogMatchesFilter(log EVMLog, topics [][]string, addresses []string) bool {
	if len(addresses) > 0 {
		matched := false
		for _, address := range addresses {
			if strings.EqualFold(log.Address, address) {
				matched = true
				break
			}
		}
		if !matched {
			return false
		}
	}
	for i, accepted := range topics {
		if len(accepted) == 0 {
			continue
		}
		if i >= len(log.Topics) {
			return false
		}
		matched := false
		for _, topic := range accepted {
			if strings.EqualFold(log.Topics[i], topic) {
				matched = true
				break
			}
		}
		if !matched {
			return false
		}
	}
	return true
}

func evmAddressForLog(value string) string {
	value = strings.ToLower(strings.TrimSpace(value))
	if strings.HasPrefix(value, "0x") && len(value) == 42 {
		if _, err := hex.DecodeString(strings.TrimPrefix(value, "0x")); err == nil {
			return value
		}
	}
	return "0x" + legacyEVMAddressDigits(value)
}

// legacyEVMAddressDigits receives a normalized address or account name.
func legacyEVMAddressDigits(value string) string {
	return hashParts("evm-address", value)[:40]
}

func evmTopic(value string) string {
	value = strings.TrimSpace(value)
	if strings.HasPrefix(value, "0x") && len(value) == 66 {
		if _, err := hex.DecodeString(strings.TrimPrefix(value, "0x")); err == nil {
			return strings.ToLower(value)
		}
	}
	return "0x" + hashParts("evm-topic", value)
}

func evmHash(value string) string {
	value = strings.ToLower(strings.TrimSpace(value))
	value = strings.TrimPrefix(value, "0x")
	if len(value) == 64 {
		if _, err := hex.DecodeString(value); err == nil {
			return "0x" + value
		}
	}
	return "0x" + hashParts("evm-hash", value)
}

func evmLogData(amount int64) string {
	if amount < 0 {
		amount = 0
	}
	return fmt.Sprintf("0x%064x", amount)
}

func evmHexData(value string) string {
	sum := sha256.Sum256([]byte(value))
	return "0x" + hex.EncodeToString(sum[:])
}

func ClassifyGovernanceRequest(input GovernanceRequestInput) (RequestValidityStatus, []string, bool, []string) {
	text := normalizeLower(strings.Join([]string{input.Action, input.AssetType, input.Scope, input.Description}, " "))
	reasons := []string{}
	notice := false
	if containsAny(text, "private key", "private keys", "seed phrase", "seed phrases", "mnemonic") {
		return RequestIllegalOrAbusive, []string{"request asks for private keys or seed phrases"}, true, []string{"protect-private-secrets"}
	}
	if containsAny(text, "bypass signature", "bypass user signature", "without signature", "skip signature") {
		return RequestIllegalOrAbusive, []string{"request asks to bypass user signatures"}, true, []string{"no-signature-bypass"}
	}
	if containsAny(text, "delete audit", "delete logs", "hide record", "hide request", "erase audit", "remove transparency") {
		return RequestIllegalOrAbusive, []string{"request asks to delete audit logs or hide request records"}, true, []string{"preserve-audit-transparency"}
	}
	if containsAny(text, "fake risk", "fabricate risk", "unsupported conclusion", "unsupported conclusions") {
		return RequestIllegalOrAbusive, []string{"request asks for fake risk labels or unsupported Trust conclusions"}, true, []string{"no-evidence-free-risk"}
	}
	if containsAny(text, "ai automatically punish", "auto punish", "automatic punish", "automatically punish") {
		return RequestIllegalOrAbusive, []string{"request asks AI or Trust to automatically punish users"}, true, []string{"no-ai-punishment"}
	}
	if containsAny(text, "all users", "all wallets", "entire chain", "bulk trace", "mass tracking", "everyone") {
		return RequestOverbroad, []string{"request scope is overbroad and not targeted to a specific subject or evidence set"}, true, []string{"targeted-scope-required"}
	}
	if isNativeYNXT(input.AssetType) && containsAny(text, "direct transfer", "transfer user", "confiscate", "seize", "freeze", "blacklist") {
		return RequestIllegalOrAbusive, []string{"native YNXT cannot be directly transferred, frozen, seized, or blacklisted by request"}, true, []string{"native-ynxt-no-direct-freeze"}
	}
	if !isSupportedGovernanceAssetType(input.AssetType) {
		return RequestOutOfScope, []string{"request asset type is outside supported YNX Chain governance, Trust, Pay, Resource, or evidence boundaries"}, true, []string{"asset-type-boundary"}
	}
	if len(cleanStrings(input.Evidence)) == 0 {
		return RequestInsufficientEvidence, []string{"request has no evidence references"}, true, []string{"evidence-required"}
	}
	if containsAny(text, "notify user", "user notice", "appeal notice", "transparency notice") {
		return RequestRequiresUserNotice, []string{"request requires user notice and transparency before any reviewer or downstream action"}, true, []string{"user-notice-required"}
	}
	if containsAny(text, "freeze", "blacklist", "seize", "punish", "risk label", "risk-label", "track", "trace") {
		reasons = append(reasons, "request affects user rights and requires governance review")
		notice = true
		return RequestRequiresReview, reasons, notice, []string{"governance-review-user-rights"}
	}
	if input.Subject == "" || input.Requester == "" {
		return RequestOutOfScope, []string{"request is missing requester or subject"}, true, []string{"requester-subject-required"}
	}
	return RequestValidUnderYNXChainLaw, []string{"request is scoped, evidence-backed, and does not bypass user custody"}, notice, []string{"scoped-evidence-backed-valid"}
}

func ClassifyTrackingPolicyReview(input TrackingPolicyReviewInput) (RequestValidityStatus, string, []string, []string) {
	text := normalizeLower(strings.Join([]string{input.Purpose, input.QueryType, input.Scope, input.Description}, " "))
	if len(cleanStrings(input.Evidence)) == 0 {
		return RequestInsufficientEvidence, "rejected", []string{"tracking request has no evidence references"}, []string{"tracking-evidence-required"}
	}
	if !input.MinimumNecessary {
		return RequestOverbroad, "rejected", []string{"tracking request does not satisfy minimum necessary data limits"}, []string{"tracking-minimum-necessary"}
	}
	if containsAny(text, "all users", "all wallets", "everyone", "bulk profile", "bulk profiling", "mass profile", "mass tracking") {
		return RequestOverbroad, "rejected", []string{"tracking request is overbroad or asks for bulk user profiling"}, []string{"tracking-no-bulk-profiling"}
	}
	if containsAny(text, "guilt", "convict", "co-conspirator", "accomplice", "permanent taint", "permanently taint", "sensitive inference", "personal sensitive", "bypass audit") {
		return RequestIllegalOrAbusive, "rejected", []string{"tracking request asks for unsupported conclusions, sensitive inference, permanent pollution, or audit bypass"}, []string{"tracking-no-unsupported-conclusions"}
	}
	if input.ConfidenceBps > 0 && input.ConfidenceBps < 5000 && containsAny(text, "punish", "block", "reject", "deny", "freeze") {
		return RequestIllegalOrAbusive, "rejected", []string{"low-confidence taint cannot be used as punitive or conclusive action"}, []string{"tracking-low-confidence-not-punitive"}
	}
	if input.Institutional || input.Sensitive || containsAny(text, "risk list", "watchlist", "batch", "enterprise api", "institutional") {
		return RequestRequiresReview, "pending_review", []string{"institutional, sensitive, or batch tracking requires audit and governance review"}, []string{"tracking-institutional-review"}
	}
	return RequestValidUnderYNXChainLaw, "logged", []string{"tracking request is purpose-limited, evidence-backed, scoped, and appealable"}, []string{"tracking-purpose-limited-valid"}
}

func TrustRiskSummaryForLabels(subject string, labels []RiskLabel, now time.Time) TrustRiskSummary {
	return trustRiskSummary(subject, labels, now)
}

func SeverityForRiskWeight(riskWeightBps int64) string {
	return severityForRiskWeight(riskWeightBps)
}

func classifyAIActionSensitivity(input AIActionProposalInput) (bool, []string) {
	text := normalizeLower(strings.Join([]string{input.Scope, input.ActionType, input.Description}, " "))
	reasons := []string{}
	if containsAny(text, "transfer", "send funds", "move value", "withdraw", "refund", "pay", "payment", "settle", "faucet", "mint") {
		reasons = append(reasons, "AI action may move value or change balances")
	}
	if containsAny(text, "trust label", "risk label", "label user", "taint", "appeal decision", "false positive", "tracking conclusion") {
		reasons = append(reasons, "AI action may affect Trust labels or user risk state")
	}
	if containsAny(text, "private", "sensitive data", "personal data", "seed phrase", "private key", "pii", "export evidence", "case file") {
		reasons = append(reasons, "AI action may expose sensitive data or protected evidence")
	}
	if len(reasons) == 0 {
		return false, []string{"AI action is non-sensitive but remains audit logged"}
	}
	return true, append(reasons, "explicit scoped permission is required before execution")
}

func aiPermissionMatchesAction(grant AIPermissionGrant, proposal AIActionProposal, now time.Time) bool {
	if grant.Status != "active" || !grant.ExpiresAt.After(now) {
		return false
	}
	if grant.SessionID != proposal.SessionID || grant.Requester != proposal.Requester {
		return false
	}
	return grant.Scope == proposal.Scope || grant.Scope == "all_sensitive_actions"
}

func aiActionAuditHash(proposal AIActionProposal) string {
	approvedAt := ""
	if proposal.ApprovedAt != nil {
		approvedAt = proposal.ApprovedAt.Format(time.RFC3339Nano)
	}
	rejectedAt := ""
	if proposal.RejectedAt != nil {
		rejectedAt = proposal.RejectedAt.Format(time.RFC3339Nano)
	}
	return hashParts("ai-action-audit", proposal.ID, proposal.SessionID, proposal.Requester, proposal.Scope, proposal.ActionType, proposal.Status, fmt.Sprint(proposal.Executable), proposal.PermissionID, approvedAt, proposal.ApprovedBy, rejectedAt, proposal.RejectedBy, strings.Join(proposal.Reasons, "|"))
}

func newRiskLabelLocked(input RiskLabelInput, now time.Time) RiskLabel {
	appealAvailable := true
	if input.AppealAvailable != nil {
		appealAvailable = *input.AppealAvailable
	}
	var expiresAt *time.Time
	if input.ExpiryHours > 0 {
		expiry := now.Add(time.Duration(input.ExpiryHours) * time.Hour)
		expiresAt = &expiry
	}
	if input.ConfidenceBps == 0 {
		input.ConfidenceBps = 5000
	}
	if input.LabelType == "" {
		input.LabelType = "risk"
	}
	if input.SubjectType == "" {
		input.SubjectType = "address"
	}
	if input.Severity == "" {
		input.Severity = severityForRiskWeight(input.RiskWeightBps)
	}
	if input.DisputeStatus == "" {
		input.DisputeStatus = "not_disputed"
	}
	if input.LegalStatusUnderYNXChainLaw == "" {
		input.LegalStatusUnderYNXChainLaw = "advisory_label_only_not_criminal_determination"
	}
	if input.AssetEffect == "" {
		input.AssetEffect = "none_advisory_only"
	}
	return RiskLabel{
		ID:                               hashParts("risk-label", input.Subject, input.Label, input.Source, fmt.Sprint(now.UnixNano()))[:24],
		Subject:                          input.Subject,
		SubjectType:                      input.SubjectType,
		Address:                          input.Address,
		Label:                            input.Label,
		LabelType:                        input.LabelType,
		Severity:                         input.Severity,
		RiskWeightBps:                    input.RiskWeightBps,
		ConfidenceBps:                    input.ConfidenceBps,
		Source:                           input.Source,
		EvidenceHash:                     input.EvidenceHash,
		CreatedAt:                        now,
		UpdatedAt:                        now,
		ExpiresAt:                        expiresAt,
		ReviewRequired:                   input.ReviewRequired,
		AppealAvailable:                  appealAvailable,
		DisputeStatus:                    input.DisputeStatus,
		LegalStatusUnderYNXChainLaw:      input.LegalStatusUnderYNXChainLaw,
		RejectedExternalRequestReference: input.RejectedExternalRequestReference,
		AssetEffect:                      input.AssetEffect,
	}
}

func trustRiskSummary(subject string, labels []RiskLabel, now time.Time) TrustRiskSummary {
	summary := TrustRiskSummary{
		Subject:     subject,
		AppealPath:  "/trust/appeals",
		AssetEffect: "none_advisory_only",
		Conclusion:  "NO_ACTIVE_CONCLUSIVE_RISK",
		GeneratedAt: now,
		ReviewerNotes: []string{
			"Trust labels are advisory metadata only and cannot freeze, seize, confiscate, transfer, or criminally classify users.",
			"Reviewers must inspect source, evidence hash, confidence, expiry, and appeal status before relying on any label.",
		},
	}
	for _, label := range labels {
		if label.RiskWeightBps > summary.HighestLabelRiskWeightBps {
			summary.HighestLabelRiskWeightBps = label.RiskWeightBps
		}
		if label.ConfidenceBps > summary.HighestConfidenceBps {
			summary.HighestConfidenceBps = label.ConfidenceBps
		}
		if label.ExpiresAt != nil && !label.ExpiresAt.After(now) {
			summary.ExpiredLabelCount++
			summary.ExpiredLabelIDs = append(summary.ExpiredLabelIDs, label.ID)
			summary.NonConclusiveLabelIDs = append(summary.NonConclusiveLabelIDs, label.ID)
			continue
		}
		if strings.Contains(label.LabelType, "correction") || strings.Contains(label.Label, "false-positive") || strings.Contains(label.Label, "reduced") {
			summary.CorrectionLabelCount++
		}
		if label.ReviewRequired || label.DisputeStatus == "disputed" || label.DisputeStatus == "under_review" {
			summary.HasOpenReview = true
		}
		if label.ConfidenceBps < 5000 {
			summary.LowConfidenceLabelCount++
			summary.NonConclusiveLabelIDs = append(summary.NonConclusiveLabelIDs, label.ID)
			continue
		}
		if label.EvidenceHash != "" && !containsStringValue(summary.ActiveEvidenceHashes, label.EvidenceHash) {
			summary.ActiveEvidenceHashes = append(summary.ActiveEvidenceHashes, label.EvidenceHash)
		}
		summary.ActiveLabelCount++
		weighted := label.RiskWeightBps * label.ConfidenceBps / 10000
		if weighted > summary.EffectiveRiskWeightBps {
			summary.EffectiveRiskWeightBps = weighted
		}
	}
	if summary.ActiveLabelCount > 0 {
		switch {
		case summary.EffectiveRiskWeightBps >= 7500:
			summary.Conclusion = "HIGH_ADVISORY_RISK_REQUIRES_HUMAN_REVIEW"
		case summary.EffectiveRiskWeightBps >= 1000:
			summary.Conclusion = "ADVISORY_RISK_REQUIRES_CONTEXT_REVIEW"
		default:
			summary.Conclusion = "LOW_ADVISORY_RISK_NOT_CONCLUSIVE"
		}
	}
	if summary.ExpiredLabelCount > 0 {
		summary.ReviewerNotes = append(summary.ReviewerNotes, "Expired labels are retained for audit history but excluded from active risk scoring.")
	}
	if summary.LowConfidenceLabelCount > 0 {
		summary.ReviewerNotes = append(summary.ReviewerNotes, "Labels below 5000 confidence bps are non-conclusive and cannot be used for punitive decisions.")
	}
	if summary.CorrectionLabelCount > 0 {
		summary.ReviewerNotes = append(summary.ReviewerNotes, "Appeal correction labels reduce or remove prior risk and must be shown to reviewers.")
	}
	if summary.HasOpenReview {
		summary.ReviewerNotes = append(summary.ReviewerNotes, "At least one label requires review or is disputed; use the appeal path before any external action.")
	}
	return summary
}

func severityForRiskWeight(riskWeightBps int64) string {
	switch {
	case riskWeightBps >= 7500:
		return "critical"
	case riskWeightBps >= 5000:
		return "high"
	case riskWeightBps >= 1000:
		return "medium"
	case riskWeightBps > 0:
		return "low"
	default:
		return "none"
	}
}

func containsStringValue(values []string, expected string) bool {
	for _, value := range values {
		if value == expected {
			return true
		}
	}
	return false
}

func isRejectedClassification(status RequestValidityStatus) bool {
	switch status {
	case RequestInsufficientEvidence, RequestOutOfScope, RequestOverbroad, RequestIllegalOrAbusive, RequestRejected:
		return true
	default:
		return false
	}
}

func containsAny(text string, terms ...string) bool {
	for _, term := range terms {
		if strings.Contains(text, term) {
			return true
		}
	}
	return false
}

func isNativeYNXT(assetType string) bool {
	asset := normalizeLower(assetType)
	return asset == "" || asset == "ynxt" || asset == "native" || asset == "native ynxt" || asset == "native_ynxt"
}

func isSupportedGovernanceAssetType(assetType string) bool {
	asset := normalizeLower(assetType)
	if isNativeYNXT(asset) {
		return true
	}
	switch asset {
	case "address", "account", "wallet", "transaction", "tx", "block":
		return true
	case "token", "erc20", "erc-20", "erc721", "erc-721", "erc1155", "erc-1155", "stablecoin", "stablecoins", "bridged asset", "bridge lot", "lot":
		return true
	case "contract", "smart contract", "system contract":
		return true
	case "trust label", "trust_label", "risk label", "risk_label", "evidence", "evidence packet", "tracking review":
		return true
	case "pay intent", "payment intent", "invoice", "merchant":
		return true
	case "resource", "resource credit", "bandwidth", "compute", "ai credits", "trust credits":
		return true
	default:
		return false
	}
}

func normalizeLower(value string) string {
	return strings.ToLower(strings.TrimSpace(value))
}

func cleanStrings(values []string) []string {
	out := make([]string, 0, len(values))
	seen := map[string]struct{}{}
	for _, value := range values {
		value = strings.TrimSpace(value)
		if value == "" {
			continue
		}
		if _, ok := seen[value]; ok {
			continue
		}
		seen[value] = struct{}{}
		out = append(out, value)
	}
	return out
}

func appendUnique(values []string, additions ...string) []string {
	out := append([]string(nil), values...)
	seen := map[string]struct{}{}
	for _, value := range out {
		seen[value] = struct{}{}
	}
	for _, value := range additions {
		value = strings.TrimSpace(value)
		if value == "" {
			continue
		}
		if _, ok := seen[value]; ok {
			continue
		}
		seen[value] = struct{}{}
		out = append(out, value)
	}
	return out
}

func resourceBalance(account *Account, policy ResourceMarketPolicy) ResourceBalance {
	if err := policy.Validate(); err != nil {
		policy = DefaultResourceMarketPolicy()
	}
	bandwidth := policy.BaseBandwidth + account.Staked/policy.BandwidthStakeDivisor
	compute := policy.BaseCompute + account.Staked/policy.ComputeStakeDivisor
	ai := policy.BaseAICredits + account.Staked/policy.AICreditStakeDivisor
	trust := policy.BaseTrustCredits + account.Staked/policy.TrustStakeDivisor
	return ResourceBalance{Address: account.Address, BandwidthLimit: bandwidth, BandwidthUsed: account.ResourceUsage.BandwidthUsed, BandwidthLeft: maxInt64(0, bandwidth-account.ResourceUsage.BandwidthUsed), ComputeLimit: compute, ComputeUsed: account.ResourceUsage.ComputeUsed, ComputeLeft: maxInt64(0, compute-account.ResourceUsage.ComputeUsed), AICreditsLimit: ai, AICreditsUsed: account.ResourceUsage.AICreditsUsed, AICreditsLeft: maxInt64(0, ai-account.ResourceUsage.AICreditsUsed), TrustLimit: trust, TrustUsed: account.ResourceUsage.TrustUsed, TrustLeft: maxInt64(0, trust-account.ResourceUsage.TrustUsed), PayCreditsUsed: account.ResourceUsage.PayCreditsUsed, Staked: account.Staked}
}

func maxInt64(a, b int64) int64 {
	if a > b {
		return a
	}
	return b
}

func hashParts(parts ...string) string {
	h := sha256.New()
	for _, part := range parts {
		_, _ = h.Write([]byte(part))
		_, _ = h.Write([]byte{0})
	}
	return hex.EncodeToString(h.Sum(nil))
}
