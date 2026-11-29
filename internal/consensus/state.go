package consensus

import (
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"reflect"
	"sort"
	"strings"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/internal/assetauth"
	"github.com/JiahaoAlbus/YNX-Chain/internal/chain"
	"github.com/JiahaoAlbus/YNX-Chain/internal/ynxauth"
)

const CommittedStateVersion = 18

type BFTNativeTransfer struct {
	TransactionHash string    `json:"transactionHash"`
	From            string    `json:"from"`
	To              string    `json:"to"`
	Amount          int64     `json:"amount"`
	Fee             int64     `json:"fee"`
	BlockHeight     int64     `json:"blockHeight"`
	CommittedAt     time.Time `json:"committedAt"`
}

// Native transfer execution borrows committed records. Inserting into a slice
// with spare capacity must not shift that committed backing array during
// CheckTx, proposal execution, or an unacknowledged Commit.
func insertNativeTransferReceipt(records []BFTNativeTransfer, receipt BFTNativeTransfer) []BFTNativeTransfer {
	index := sort.Search(len(records), func(i int) bool { return records[i].TransactionHash >= receipt.TransactionHash })
	owned := make([]BFTNativeTransfer, len(records)+1)
	copy(owned, records[:index])
	owned[index] = receipt
	copy(owned[index+1:], records[index:])
	return owned
}

// CommittedState is the durable ABCI application state. Height is persisted
// for restart recovery but excluded from AppHash because empty blocks do not
// change application state.
type CommittedState struct {
	bootstrap                  *ConsensusBootstrap
	ValidatorRegistry          *ValidatorRegistryState         `json:"validatorRegistry,omitempty"`
	PQEngineSchedule           *PQEngineSchedule               `json:"pqEngineSchedule,omitempty"`
	InvoiceLedger              *PQInvoiceLedger                `json:"invoiceLedger,omitempty"`
	LegacyContracts            *LegacyContracts                `json:"legacyContracts,omitempty"`
	LegacyResourceMarket       *LegacyResourceMarket           `json:"legacyResourceMarket,omitempty"`
	LegacyResourceSponsor      *LegacyResourceSponsor          `json:"legacyResourceSponsor,omitempty"`
	LegacyPaySource            *LegacyPaySource                `json:"legacyPaySource,omitempty"`
	LegacyAISource             *LegacyAISource                 `json:"legacyAISource,omitempty"`
	LegacyTrustSource          *LegacyTrustSource              `json:"legacyTrustSource,omitempty"`
	TraceLots                  map[string]chain.TrustTraceLot  `json:"traceLots,omitempty"`
	AccountPolicy              *ynxauth.State                  `json:"accountPolicy,omitempty"`
	PQHistory                  []PQCommittedAuthorization      `json:"pqHistory,omitempty"`
	PQBatches                  map[string]PQCommittedBatch     `json:"pqBatches,omitempty"`
	Version                    int                             `json:"version"`
	ChainID                    int64                           `json:"chainId"`
	MigrationStateHash         string                          `json:"migrationStateHash"`
	Initialized                bool                            `json:"initialized"`
	Height                     int64                           `json:"height"`
	Accounts                   []chain.ConsensusAccount        `json:"accounts"`
	FeeEvents                  []BFTFeeEvent                   `json:"feeEvents"`
	NativeTransfers            []BFTNativeTransfer             `json:"nativeTransfers,omitempty"`
	StrategyMandates           []assetauth.StrategyMandate     `json:"strategyMandates"`
	StrategyVaults             []assetauth.StrategyVault       `json:"strategyVaults"`
	AssetAuditEvents           []BFTAssetAuditEvent            `json:"assetAuditEvents"`
	SmartAccounts              []assetauth.SmartAccount        `json:"smartAccounts"`
	Paymasters                 []BFTPaymaster                  `json:"paymasters"`
	UserOperationEvents        []BFTUserOperationEvent         `json:"userOperationEvents"`
	StakeDelegations           []BFTStakeDelegation            `json:"stakeDelegations"`
	Unbondings                 []BFTUnbondingEntry             `json:"unbondings"`
	AIPermissions              []BFTAIPermission               `json:"aiPermissions"`
	AIActions                  []BFTAIAction                   `json:"aiActions"`
	AIAuditEvents              []BFTAIAuditEvent               `json:"aiAuditEvents"`
	PayIntents                 []BFTPayIntent                  `json:"payIntents"`
	PayInvoices                []BFTPayInvoice                 `json:"payInvoices"`
	PaySettlements             []BFTPaySettlement              `json:"paySettlements,omitempty"`
	PayRefunds                 []BFTPayRefund                  `json:"payRefunds"`
	PayWebhooks                []BFTPayWebhook                 `json:"payWebhooks"`
	PayEvents                  []BFTPayEvent                   `json:"payEvents"`
	PayIdempotency             []BFTPayIdempotency             `json:"payIdempotency"`
	ResourceQuotes             []BFTResourceQuote              `json:"resourceQuotes"`
	ResourceDelegations        []BFTResourceDelegation         `json:"resourceDelegations"`
	ResourceRentals            []BFTResourceRental             `json:"resourceRentals"`
	ResourceIncome             []BFTResourceIncome             `json:"resourceIncome"`
	ResourceEvents             []BFTResourceEvent              `json:"resourceEvents"`
	ResourceIdempotency        []BFTResourceIdempotency        `json:"resourceIdempotency"`
	ResourcePools              []BFTResourcePool               `json:"resourcePools,omitempty"`
	ResourceSponsorships       []BFTResourceSponsorship        `json:"resourceSponsorships,omitempty"`
	ResourceSponsorIdempotency []BFTResourceSponsorIdempotency `json:"resourceSponsorIdempotency,omitempty"`
	ResourceSponsorActionRefs  []BFTResourceSponsorActionRef   `json:"resourceSponsorActionRefs,omitempty"`
	ResourceSponsorAudit       []BFTResourceSponsorAudit       `json:"resourceSponsorAudit,omitempty"`
	GovernanceRequests         []BFTGovernanceRequest          `json:"governanceRequests"`
	TrustAppeals               []BFTTrustAppeal                `json:"trustAppeals"`
	TrustCorrections           []BFTTrustCorrection            `json:"trustCorrections"`
	TrustLabels                []BFTTrustLabel                 `json:"trustLabels"`
	TrustEvidence              []BFTTrustEvidence              `json:"trustEvidence"`
	TrackingReviews            []BFTTrackingReview             `json:"trackingReviews"`
	Transparency               []BFTTransparencyEntry          `json:"transparencyEntries"`
	Contracts                  []BFTContract                   `json:"contracts"`
	EVMReceipts                []BFTEVMReceipt                 `json:"evmReceipts"`
	EVMLogs                    []BFTEVMLog                     `json:"evmLogs"`
	IDEIdempotency             []BFTIDEIdempotency             `json:"ideIdempotency"`
	GovernanceExecutions       []BFTGovernanceExecution        `json:"governanceExecutions"`
	GovernanceExecutionAudit   []BFTGovernanceExecutionAudit   `json:"governanceExecutionAudit"`
	DexAssets                  []BFTDexAsset                   `json:"dexAssets,omitempty"`
	DexBalances                []BFTDexBalance                 `json:"dexBalances,omitempty"`
	DexPools                   []BFTDexPool                    `json:"dexPools,omitempty"`
	DexEvents                  []BFTDexEvent                   `json:"dexEvents,omitempty"`
	AppHash                    string                          `json:"appHash"`
}

type committedStateHashDocument struct {
	ValidatorRegistry          *ValidatorRegistryState         `json:"validatorRegistry,omitempty"`
	PQEngineSchedule           *PQEngineSchedule               `json:"pqEngineSchedule,omitempty"`
	InvoiceLedger              *PQInvoiceLedger                `json:"invoiceLedger,omitempty"`
	LegacyContracts            *LegacyContracts                `json:"legacyContracts,omitempty"`
	LegacyResourceMarket       *LegacyResourceMarket           `json:"legacyResourceMarket,omitempty"`
	LegacyResourceSponsor      *LegacyResourceSponsor          `json:"legacyResourceSponsor,omitempty"`
	LegacyPaySource            *LegacyPaySource                `json:"legacyPaySource,omitempty"`
	LegacyAISource             *LegacyAISource                 `json:"legacyAISource,omitempty"`
	LegacyTrustSource          *LegacyTrustSource              `json:"legacyTrustSource,omitempty"`
	TraceLots                  map[string]chain.TrustTraceLot  `json:"traceLots,omitempty"`
	AccountPolicy              *ynxauth.State                  `json:"accountPolicy,omitempty"`
	PQHistory                  []PQCommittedAuthorization      `json:"pqHistory,omitempty"`
	PQBatches                  map[string]PQCommittedBatch     `json:"pqBatches,omitempty"`
	Domain                     string                          `json:"domain"`
	Version                    int                             `json:"version"`
	ChainID                    int64                           `json:"chainId"`
	MigrationStateHash         string                          `json:"migrationStateHash"`
	Accounts                   []chain.ConsensusAccount        `json:"accounts"`
	FeeEvents                  []BFTFeeEvent                   `json:"feeEvents,omitempty"`
	NativeTransfers            []BFTNativeTransfer             `json:"nativeTransfers,omitempty"`
	StrategyMandates           []assetauth.StrategyMandate     `json:"strategyMandates,omitempty"`
	StrategyVaults             []assetauth.StrategyVault       `json:"strategyVaults,omitempty"`
	AssetAuditEvents           []BFTAssetAuditEvent            `json:"assetAuditEvents,omitempty"`
	SmartAccounts              []assetauth.SmartAccount        `json:"smartAccounts,omitempty"`
	Paymasters                 []BFTPaymaster                  `json:"paymasters,omitempty"`
	UserOperationEvents        []BFTUserOperationEvent         `json:"userOperationEvents,omitempty"`
	StakeDelegations           []BFTStakeDelegation            `json:"stakeDelegations,omitempty"`
	Unbondings                 []BFTUnbondingEntry             `json:"unbondings,omitempty"`
	AIPermissions              []BFTAIPermission               `json:"aiPermissions"`
	AIActions                  []BFTAIAction                   `json:"aiActions"`
	AIAuditEvents              []BFTAIAuditEvent               `json:"aiAuditEvents"`
	PayIntents                 []BFTPayIntent                  `json:"payIntents"`
	PayInvoices                []BFTPayInvoice                 `json:"payInvoices"`
	PaySettlements             []BFTPaySettlement              `json:"paySettlements,omitempty"`
	PayRefunds                 []BFTPayRefund                  `json:"payRefunds"`
	PayWebhooks                []BFTPayWebhook                 `json:"payWebhooks"`
	PayEvents                  []BFTPayEvent                   `json:"payEvents"`
	PayIdempotency             []BFTPayIdempotency             `json:"payIdempotency"`
	ResourceQuotes             []BFTResourceQuote              `json:"resourceQuotes"`
	ResourceDelegations        []BFTResourceDelegation         `json:"resourceDelegations"`
	ResourceRentals            []BFTResourceRental             `json:"resourceRentals"`
	ResourceIncome             []BFTResourceIncome             `json:"resourceIncome"`
	ResourceEvents             []BFTResourceEvent              `json:"resourceEvents"`
	ResourceIdempotency        []BFTResourceIdempotency        `json:"resourceIdempotency"`
	ResourcePools              []BFTResourcePool               `json:"resourcePools,omitempty"`
	ResourceSponsorships       []BFTResourceSponsorship        `json:"resourceSponsorships,omitempty"`
	ResourceSponsorIdempotency []BFTResourceSponsorIdempotency `json:"resourceSponsorIdempotency,omitempty"`
	ResourceSponsorActionRefs  []BFTResourceSponsorActionRef   `json:"resourceSponsorActionRefs,omitempty"`
	ResourceSponsorAudit       []BFTResourceSponsorAudit       `json:"resourceSponsorAudit,omitempty"`
	GovernanceRequests         []BFTGovernanceRequest          `json:"governanceRequests"`
	TrustAppeals               []BFTTrustAppeal                `json:"trustAppeals"`
	TrustCorrections           []BFTTrustCorrection            `json:"trustCorrections"`
	TrustLabels                []BFTTrustLabel                 `json:"trustLabels"`
	TrustEvidence              []BFTTrustEvidence              `json:"trustEvidence"`
	TrackingReviews            []BFTTrackingReview             `json:"trackingReviews"`
	Transparency               []BFTTransparencyEntry          `json:"transparencyEntries"`
	Contracts                  []BFTContract                   `json:"contracts"`
	EVMReceipts                []BFTEVMReceipt                 `json:"evmReceipts"`
	EVMLogs                    []BFTEVMLog                     `json:"evmLogs"`
	IDEIdempotency             []BFTIDEIdempotency             `json:"ideIdempotency"`
	GovernanceExecutions       []BFTGovernanceExecution        `json:"governanceExecutions"`
	GovernanceExecutionAudit   []BFTGovernanceExecutionAudit   `json:"governanceExecutionAudit"`
	DexAssets                  []BFTDexAsset                   `json:"dexAssets,omitempty"`
	DexBalances                []BFTDexBalance                 `json:"dexBalances,omitempty"`
	DexPools                   []BFTDexPool                    `json:"dexPools,omitempty"`
	DexEvents                  []BFTDexEvent                   `json:"dexEvents,omitempty"`
}

func initialCommittedState(migration chain.ConsensusMigrationState) CommittedState {
	dexAssets, dexBalances, dexPools, dexEvents := dexStateFromMigration(migration)
	contracts, _ := migrationContracts(migration)     // Constructor validates closure before this projection.
	trustSource, _ := migrationTrustSource(migration) // Validate propagates source errors; this is not execution admission.
	if contracts == nil {
		contracts = []BFTContract{}
	}
	return CommittedState{
		LegacyContracts:            migrationLegacyContracts(migration),
		LegacyResourceMarket:       migrationResourceMarket(migration),
		LegacyResourceSponsor:      migrationResourceSponsor(migration),
		LegacyPaySource:            migrationPaySource(migration),
		LegacyAISource:             migrationAISource(migration),
		LegacyTrustSource:          trustSource,
		TraceLots:                  migrationTraceLots(migration),
		AccountPolicy:              cloneConsensusAccountPolicy(migration.AccountPolicy),
		Version:                    CommittedStateVersion,
		ChainID:                    migration.Network.ChainID,
		MigrationStateHash:         migration.StateHash,
		Initialized:                false,
		Height:                     int64(migration.Height),
		Accounts:                   cloneAccounts(migration.Accounts),
		FeeEvents:                  []BFTFeeEvent{},
		NativeTransfers:            []BFTNativeTransfer{},
		StrategyMandates:           []assetauth.StrategyMandate{},
		StrategyVaults:             []assetauth.StrategyVault{},
		AssetAuditEvents:           []BFTAssetAuditEvent{},
		SmartAccounts:              []assetauth.SmartAccount{},
		Paymasters:                 []BFTPaymaster{},
		UserOperationEvents:        []BFTUserOperationEvent{},
		StakeDelegations:           []BFTStakeDelegation{},
		Unbondings:                 []BFTUnbondingEntry{},
		AIPermissions:              []BFTAIPermission{},
		AIActions:                  []BFTAIAction{},
		AIAuditEvents:              []BFTAIAuditEvent{},
		PayIntents:                 []BFTPayIntent{},
		PayInvoices:                []BFTPayInvoice{},
		PaySettlements:             []BFTPaySettlement{},
		PayRefunds:                 []BFTPayRefund{},
		PayWebhooks:                []BFTPayWebhook{},
		PayEvents:                  []BFTPayEvent{},
		PayIdempotency:             []BFTPayIdempotency{},
		ResourceQuotes:             []BFTResourceQuote{},
		ResourceDelegations:        []BFTResourceDelegation{},
		ResourceRentals:            []BFTResourceRental{},
		ResourceIncome:             []BFTResourceIncome{},
		ResourceEvents:             []BFTResourceEvent{},
		ResourceIdempotency:        []BFTResourceIdempotency{},
		ResourcePools:              migrationResourcePools(migration),
		ResourceSponsorships:       []BFTResourceSponsorship{},
		ResourceSponsorIdempotency: []BFTResourceSponsorIdempotency{},
		ResourceSponsorActionRefs:  []BFTResourceSponsorActionRef{},
		ResourceSponsorAudit:       []BFTResourceSponsorAudit{},
		GovernanceRequests:         []BFTGovernanceRequest{},
		TrustAppeals:               []BFTTrustAppeal{},
		TrustCorrections:           []BFTTrustCorrection{},
		TrustLabels:                []BFTTrustLabel{},
		TrustEvidence:              []BFTTrustEvidence{},
		TrackingReviews:            []BFTTrackingReview{},
		Transparency:               []BFTTransparencyEntry{},
		Contracts:                  contracts,
		EVMReceipts:                []BFTEVMReceipt{},
		EVMLogs:                    []BFTEVMLog{},
		IDEIdempotency:             []BFTIDEIdempotency{},
		GovernanceExecutions:       []BFTGovernanceExecution{},
		GovernanceExecutionAudit:   []BFTGovernanceExecutionAudit{},
		DexAssets:                  dexAssets,
		DexBalances:                dexBalances,
		DexPools:                   dexPools,
		DexEvents:                  dexEvents,
		AppHash:                    migration.StateHash,
	}
}

func sealCommittedState(migration chain.ConsensusMigrationState, height int64, execution executionState) (CommittedState, error) {
	witness, err := newValidatedMigration(migration, execution.bootstrap)
	if err != nil {
		return CommittedState{}, err
	}
	execution.bootstrap = witness.bootstrap
	return sealCommittedStateOwned(witness, height, execution)
}

func sealCommittedStateOwned(witness *validatedMigration, height int64, execution executionState) (CommittedState, error) {
	return sealCommittedStateOwnedWithTimings(witness, height, execution, nil)
}

func sealCommittedStateOwnedWithTimings(witness *validatedMigration, height int64, execution executionState, timing *finalizeTimings) (CommittedState, error) {
	if err := witness.binds(execution.bootstrap); err != nil {
		return CommittedState{}, err
	}
	migration := witness.migration
	state := CommittedState{
		bootstrap:                  execution.bootstrap,
		ValidatorRegistry:          cloneValidatorRegistry(execution.validatorRegistry),
		PQEngineSchedule:           clonePQEngineSchedule(execution.pqEngineSchedule),
		InvoiceLedger:              clonePQInvoiceLedger(execution.invoiceLedger),
		LegacyContracts:            cloneLegacyContracts(execution.legacyContracts),
		LegacyResourceMarket:       cloneLegacyResourceMarket(execution.legacyResourceMarket),
		LegacyResourceSponsor:      cloneLegacyResourceSponsor(execution.legacyResourceSponsor),
		LegacyPaySource:            cloneLegacyPaySource(execution.legacyPaySource),
		LegacyAISource:             cloneLegacyAISource(execution.legacyAISource),
		LegacyTrustSource:          cloneLegacyTrustSource(execution.legacyTrustSource),
		TraceLots:                  cloneTraceLots(execution.traceLots),
		AccountPolicy:              cloneConsensusAccountPolicy(execution.accountPolicy),
		PQHistory:                  clonePQHistory(execution.pqHistory),
		PQBatches:                  cloneExecutionPQBatches(execution),
		Version:                    CommittedStateVersion,
		ChainID:                    migration.Network.ChainID,
		MigrationStateHash:         migration.StateHash,
		Initialized:                true,
		Height:                     height,
		Accounts:                   timing.accounts(execution, "seal.accounts_materialize"),
		NativeTransfers:            append([]BFTNativeTransfer(nil), execution.nativeTransfers...),
		FeeEvents:                  timing.fees(execution.feeEvents),
		StrategyMandates:           cloneStrategyMandates(execution.strategyMandates),
		StrategyVaults:             cloneStrategyVaults(execution.strategyVaults),
		AssetAuditEvents:           append([]BFTAssetAuditEvent(nil), execution.assetAuditEvents...),
		SmartAccounts:              cloneSmartAccounts(execution.smartAccounts),
		Paymasters:                 clonePaymasters(execution.paymasters),
		UserOperationEvents:        append([]BFTUserOperationEvent(nil), execution.userOperationEvents...),
		StakeDelegations:           append([]BFTStakeDelegation(nil), execution.stakeDelegations...),
		Unbondings:                 cloneUnbondings(execution.unbondings),
		AIPermissions:              cloneAIPermissions(execution.permissions),
		AIActions:                  cloneAIActions(execution.actions),
		AIAuditEvents:              append([]BFTAIAuditEvent(nil), execution.auditEvents...),
		PayIntents:                 append([]BFTPayIntent(nil), execution.payIntents...),
		PayInvoices:                append([]BFTPayInvoice(nil), execution.payInvoices...),
		PaySettlements:             append([]BFTPaySettlement(nil), execution.paySettlements...),
		PayRefunds:                 append([]BFTPayRefund(nil), execution.payRefunds...),
		PayWebhooks:                append([]BFTPayWebhook(nil), execution.payWebhooks...),
		PayEvents:                  append([]BFTPayEvent(nil), execution.payEvents...),
		PayIdempotency:             append([]BFTPayIdempotency(nil), execution.payIdempotency...),
		ResourceQuotes:             append([]BFTResourceQuote(nil), execution.resourceQuotes...),
		ResourceDelegations:        append([]BFTResourceDelegation(nil), execution.resourceDelegations...),
		ResourceRentals:            append([]BFTResourceRental(nil), execution.resourceRentals...),
		ResourceIncome:             append([]BFTResourceIncome(nil), execution.resourceIncome...),
		ResourceEvents:             append([]BFTResourceEvent(nil), execution.resourceEvents...),
		ResourceIdempotency:        append([]BFTResourceIdempotency(nil), execution.resourceIdempotency...),
		ResourcePools:              cloneBFTResourcePools(execution.resourcePools),
		ResourceSponsorships:       append([]BFTResourceSponsorship(nil), execution.resourceSponsorships...),
		ResourceSponsorIdempotency: cloneBFTResourceSponsorIdempotency(execution.resourceSponsorIdempotency),
		ResourceSponsorActionRefs:  append([]BFTResourceSponsorActionRef(nil), execution.resourceSponsorActionRefs...),
		ResourceSponsorAudit:       append([]BFTResourceSponsorAudit(nil), execution.resourceSponsorAudit...),
		GovernanceRequests:         cloneGovernanceRequests(execution.governanceRequests),
		TrustAppeals:               cloneTrustAppeals(execution.trustAppeals),
		TrustCorrections:           append([]BFTTrustCorrection(nil), execution.trustCorrections...),
		TrustLabels:                cloneTrustLabels(execution.trustLabels),
		TrustEvidence:              cloneTrustEvidence(execution.trustEvidence),
		TrackingReviews:            cloneTrackingReviews(execution.trackingReviews),
		Transparency:               cloneTransparencyEntries(execution.transparency),
		Contracts:                  cloneBFTContracts(execution.contracts),
		EVMReceipts:                cloneBFTEVMReceipts(execution.evmReceipts),
		EVMLogs:                    cloneBFTEVMLogs(execution.evmLogs),
		IDEIdempotency:             append([]BFTIDEIdempotency(nil), execution.ideIdempotency...),
		GovernanceExecutions:       append([]BFTGovernanceExecution(nil), execution.governanceExecutions...),
		GovernanceExecutionAudit:   append([]BFTGovernanceExecutionAudit(nil), execution.governanceExecutionAudit...),
		DexAssets:                  append([]BFTDexAsset(nil), execution.dexAssets...),
		DexBalances:                append([]BFTDexBalance(nil), execution.dexBalances...),
		DexPools:                   cloneDexPools(execution.dexPools),
		DexEvents:                  cloneBFTDexEvents(execution.dexEvents),
	}
	if execution.hashVersion != 0 {
		if execution.hashVersion < 7 || execution.hashVersion > 13 || state.InvoiceLedger != nil || state.ValidatorRegistry != nil || state.PQEngineSchedule != nil || state.TraceLots != nil || state.AccountPolicy != nil || state.LegacyPaySource != nil || state.LegacyAISource != nil || state.LegacyTrustSource != nil || len(state.PQHistory)+len(state.PQBatches)+len(state.NativeTransfers) != 0 {
			return CommittedState{}, errors.New("historical replay cannot activate or erase protocol state")
		}
		state.Version = execution.hashVersion
	}
	if state.ValidatorRegistry != nil {
		state.Version = ValidatorRegistryStateVersion
	}
	if state.PQEngineSchedule != nil {
		state.Version = PQEngineScheduleStateVersion
	}
	if state.InvoiceLedger != nil {
		state.Version = PQInvoiceLedgerStateVersion
	}
	if accountsEqual(state.Accounts, migration.Accounts) && !state.hasApplicationRecords() && sameConsensusPolicy(state.AccountPolicy, migration.AccountPolicy) {
		state.AppHash = migration.StateHash
	} else {
		started := timing.childStart()
		hash, err := state.calculateHash()
		timing.childFinish("seal.hash", started, err)
		if err != nil {
			return CommittedState{}, err
		}
		state.AppHash = hash
	}
	started := timing.childStart()
	err := state.validateOwned(witness)
	timing.childFinish("seal.validate", started, err)
	if err != nil {
		return CommittedState{}, err
	}
	return state, nil
}

func (s CommittedState) Validate(migration chain.ConsensusMigrationState) error {
	witness, err := newValidatedMigration(migration, s.bootstrap)
	if err != nil {
		return fmt.Errorf("invalid migration anchor: %w", err)
	}
	s.bootstrap = witness.bootstrap
	return s.validateOwned(witness)
}

// This entry accepts only the owned anchor, never an external migration plus a flag.
func (s CommittedState) validateOwned(witness *validatedMigration) error {
	return s.validateOwnedWithTimings(witness, nil)
}

func (s CommittedState) validateOwnedWithTimings(witness *validatedMigration, timings *commitValidationTimings) (result error) {
	timings.begin("anchor")
	if timings != nil {
		defer func() { timings.finish(result == nil) }()
	}
	if err := witness.binds(s.bootstrap); err != nil {
		return err
	}
	migration := witness.migration
	if err := validateHistoricalStateFields(s, migration); err != nil {
		return err
	}
	if !supportedCommittedStateVersion(s.Version) {
		return fmt.Errorf("unsupported committed state version %d", s.Version)
	}
	if (s.PQEngineSchedule != nil && s.Version != 17 && s.Version != PQEngineScheduleStateVersion && s.Version != PQInvoiceLedgerStateVersion) || ((s.Version == 17 || s.Version == PQEngineScheduleStateVersion) && s.PQEngineSchedule == nil) {
		return errors.New("committed engine schedule requires its explicit state version")
	}
	if (s.InvoiceLedger != nil) != (s.Version == PQInvoiceLedgerStateVersion) {
		return errors.New("invoice ledger requires its explicit state version")
	}
	if s.InvoiceLedger != nil {
		if err := validatePQInvoiceSchedule(s.InvoiceLedger.Schedule, s.bootstrap, migration, s.Height); err != nil {
			return err
		}
	}
	if err := validatePQInvoiceLedger(s, migration); err != nil {
		return err
	}
	timings.enter("validator_registry")
	var validatedRegistry *validatedValidatorRegistry
	var err error
	if s.PQEngineSchedule == nil {
		// No snapshot consumes a registry fact on the unscheduled legacy path.
		// Keep its original complete replay without adding a detached copy.
		if err := validateValidatorRegistryStateOwned(s, witness); err != nil {
			return err
		}
	} else {
		validatedRegistry, err = validateValidatorRegistryStateOwnedHistory(s, witness)
		if err != nil {
			return err
		}
	}
	timings.enter("engine_schedule")
	var validatedSchedule *validatedPQEngineSchedule
	if validatedRegistry != nil {
		validatedSchedule, err = validatedRegistry.validateSchedule(s.PQEngineSchedule)
		if err != nil {
			return err
		}
	}
	timings.enter("engine_snapshot")
	if s.PQEngineSchedule != nil {
		if _, err := validatedSchedule.newSnapshot(); err != nil {
			return err
		}
	}
	timings.enter("pq_state")
	if err := validateConsensusPQStateWithCaches(s, migration, witness.initialCertificates, witness.initialScope, witness.historyCertificates); err != nil {
		return err
	}
	timings.enter("migration_trace_lots")
	if err := validateMigrationTraceLots(s, migration); err != nil {
		return err
	}
	timings.enter("legacy_sponsor")
	if err := validateLegacyResourceSponsor(s, migration); err != nil {
		return err
	}
	timings.enter("legacy_resource_market")
	if err := validateLegacyResourceMarket(s.LegacyResourceMarket, s, migration); err != nil {
		return err
	}
	timings.enter("legacy_contracts")
	if err := validateLegacyContracts(s, migration); err != nil {
		return err
	}
	timings.enter("legacy_pay")
	if err := validateLegacyPaySource(s.LegacyPaySource, s, migration); err != nil {
		return err
	}
	timings.enter("legacy_ai")
	if err := validateLegacyAISource(s.LegacyAISource, s, migration); err != nil {
		return err
	}
	timings.enter("legacy_trust")
	if err := validateLegacyTrustSource(s.LegacyTrustSource, s, migration); err != nil {
		return err
	}
	timings.enter("ledger_records")
	if s.ChainID != migration.Network.ChainID || s.MigrationStateHash != migration.StateHash {
		return errors.New("committed state does not match its YNX migration anchor")
	}
	if s.Height < int64(migration.Height) {
		return fmt.Errorf("committed height %d precedes migrated height %d", s.Height, migration.Height)
	}
	if !s.Initialized && (s.Height != int64(migration.Height) || !accountsEqual(s.Accounts, migration.Accounts) || (s.Version >= 15 && !sameInitialTraceLots(s.TraceLots, migrationTraceLots(migration))) || s.hasNonMigrationApplicationRecords() || !committedDexMatchesMigration(s, migration) || !strings.EqualFold(s.AppHash, migration.StateHash)) {
		return errors.New("uninitialized committed state must exactly match the migration anchor")
	}
	if len(s.Accounts) == 0 {
		return errors.New("committed state requires accounts")
	}
	var liquid, staked int64
	previous := ""
	for _, account := range s.Accounts {
		if strings.TrimSpace(account.Address) == "" || (previous != "" && account.Address <= previous) {
			return errors.New("committed accounts must have unique sorted addresses")
		}
		if account.Balance < 0 || account.Staked < 0 {
			return fmt.Errorf("committed account %s has negative YNXT", account.Address)
		}
		if account.ResourceUsage.BandwidthUsed < 0 || account.ResourceUsage.ComputeUsed < 0 || account.ResourceUsage.AICreditsUsed < 0 || account.ResourceUsage.TrustUsed < 0 || account.ResourceUsage.PayCreditsUsed < 0 {
			return fmt.Errorf("committed account %s has negative resource usage", account.Address)
		}
		if account.Balance > math.MaxInt64-liquid || account.Staked > math.MaxInt64-staked {
			return errors.New("committed YNXT totals overflow int64")
		}
		for lotID, amount := range account.Lots {
			if strings.TrimSpace(lotID) == "" || amount < 0 {
				return fmt.Errorf("committed account %s has invalid lot state", account.Address)
			}
		}
		liquid += account.Balance
		staked += account.Staked
		previous = account.Address
	}
	previous = ""
	for _, transfer := range s.NativeTransfers {
		if !payNativeTransactionHashPattern.MatchString(transfer.TransactionHash) || (previous != "" && transfer.TransactionHash <= previous) || !IsNativeAddress(transfer.From) || !IsNativeAddress(transfer.To) || transfer.Amount <= 0 || transfer.Fee != 1 || transfer.BlockHeight <= 0 || (!transfer.CommittedAt.IsZero() && transfer.CommittedAt.Location() != time.UTC) {
			return errors.New("committed native transfer receipts must be complete and sorted")
		}
		previous = transfer.TransactionHash
	}
	previous = ""
	for _, permission := range s.AIPermissions {
		if permission.ID == "" || (previous != "" && permission.ID <= previous) || !IsNativeAddress(permission.Signer) || permission.SessionID == "" || permission.Requester == "" || permission.Scope == "" || permission.Purpose == "" || permission.Status != "active" || permission.CreatedAt.IsZero() || !permission.ExpiresAt.After(permission.CreatedAt) || permission.BlockHeight <= 0 || permission.TxHash == "" || permission.AuditHash == "" {
			return errors.New("committed AI permissions must be complete and sorted by unique ID")
		}
		previous = permission.ID
	}
	previous = ""
	for _, action := range s.AIActions {
		if action.ID == "" || (previous != "" && action.ID <= previous) || !IsNativeAddress(action.Signer) || action.SessionID == "" || action.Requester == "" || action.Scope == "" || action.ActionType == "" || action.Description == "" || action.Status == "" || action.CreatedAt.IsZero() || !action.ExpiresAt.After(action.CreatedAt) || action.BlockHeight <= 0 || action.TxHash == "" || action.AuditHash == "" {
			return errors.New("committed AI actions must be complete and sorted by unique ID")
		}
		previous = action.ID
	}
	seenAudit := make(map[string]struct{}, len(s.AIAuditEvents))
	for _, event := range s.AIAuditEvents {
		if event.ID == "" || event.RecordID == "" || event.Type == "" || !IsNativeAddress(event.Signer) || event.BlockHeight <= 0 || event.CreatedAt.IsZero() || event.TxHash == "" || event.AuditHash == "" {
			return errors.New("committed AI audit event is incomplete")
		}
		if _, exists := seenAudit[event.ID]; exists {
			return errors.New("committed AI audit event IDs must be unique")
		}
		seenAudit[event.ID] = struct{}{}
	}
	timings.enter("pay")
	if err := validatePayCommittedState(s); err != nil {
		return err
	}
	timings.enter("resource")
	if err := validateResourceCommittedState(s, migration); err != nil {
		return err
	}
	timings.enter("resource_sponsor")
	if err := validateResourceSponsorCommittedState(s); err != nil {
		return err
	}
	timings.enter("trust")
	if err := validateTrustCommittedState(s); err != nil {
		return err
	}
	timings.enter("ide")
	if err := validateIDECommittedState(s); err != nil {
		return err
	}
	timings.enter("pq_resources")
	if err := validateConsensusPQResources(s, migration); err != nil {
		return err
	}
	timings.enter("pq_dex")
	if err := validateConsensusPQDex(s, migration); err != nil {
		return err
	}
	timings.enter("pq_contracts")
	if err := validateConsensusPQContracts(s, migration); err != nil {
		return err
	}
	timings.enter("pq_native_actions")
	if err := validateConsensusPQNativeActions(s, migration); err != nil {
		return err
	}
	timings.enter("pq_ethereum")
	if err := validateConsensusPQEthereumValues(s, migration); err != nil {
		return err
	}
	timings.enter("pq_ordered_resources")
	if err := validatePQOrderedResourceUsage(s, migration); err != nil {
		return err
	}
	timings.enter("fee_events")
	if err := validateFeeEvents(s.FeeEvents); err != nil {
		return err
	}
	timings.enter("governance")
	if err := validateGovernanceExecutionCommittedState(s); err != nil {
		return err
	}
	timings.enter("dex")
	dexNativeEscrow, err := validateDexState(s.DexAssets, s.DexBalances, s.DexPools, s.DexEvents)
	if err != nil {
		return err
	}
	timings.enter("asset_auth")
	if err := validateAssetAuthorizationState(s.StrategyMandates, s.StrategyVaults, s.AssetAuditEvents); err != nil {
		return err
	}
	timings.enter("account_abstraction")
	paymasterLocked, err := validateAccountAbstractionState(s.SmartAccounts, s.Paymasters, s.UserOperationEvents, s.FeeEvents)
	if err != nil {
		return err
	}
	timings.enter("account_abstraction_policy")
	if err := validateAccountAbstractionPolicyState(s); err != nil {
		return err
	}
	timings.enter("ownership_and_vault_supply")
	for _, account := range s.SmartAccounts {
		if _, exists := accountIndex(s.Accounts, account.Address); !exists {
			return errors.New("smart account does not have a chain account")
		}
	}
	for _, paymaster := range s.Paymasters {
		if _, exists := accountIndex(s.Accounts, paymaster.Policy.Sponsor); !exists {
			return errors.New("paymaster sponsor does not have a chain account")
		}
	}
	var vaultLiquid int64
	for _, vault := range s.StrategyVaults {
		if vault.BalanceYNXT > math.MaxInt64 || vaultLiquid > math.MaxInt64-int64(vault.BalanceYNXT) {
			return errors.New("strategy vault YNXT total overflows int64")
		}
		vaultLiquid += int64(vault.BalanceYNXT)
	}
	timings.enter("staking")
	if err := validateStakingState(s, migration); err != nil {
		return err
	}
	timings.enter("supply")
	unbonding, err := pendingUnbondingSupply(s.Unbondings)
	if err != nil {
		return err
	}
	if paymasterLocked > math.MaxInt64 || liquid > math.MaxInt64-staked || liquid+staked > math.MaxInt64-vaultLiquid || liquid+staked+vaultLiquid > math.MaxInt64-unbonding || liquid+staked+vaultLiquid+unbonding > math.MaxInt64-int64(paymasterLocked) || liquid+staked+vaultLiquid+unbonding+int64(paymasterLocked) > math.MaxInt64-dexNativeEscrow || migration.LiquidSupplyYNXT > math.MaxInt64-migration.StakedSupplyYNXT {
		return errors.New("committed or migration total YNXT supply overflows int64")
	}
	if liquid+staked+vaultLiquid+unbonding+int64(paymasterLocked)+dexNativeEscrow != migration.LiquidSupplyYNXT+migration.StakedSupplyYNXT {
		return errors.New("committed state changed total liquid plus staked YNXT supply")
	}
	timings.enter("app_hash")
	expected := migration.StateHash
	if s.Initialized && (!accountsEqual(s.Accounts, migration.Accounts) || s.hasApplicationRecords() || !sameConsensusPolicy(s.AccountPolicy, migration.AccountPolicy)) {
		var err error
		expected, err = s.calculateHashWithTimings(timings)
		if err != nil {
			return err
		}
	}
	if !strings.EqualFold(s.AppHash, expected) {
		return fmt.Errorf("committed app hash mismatch: expected %s", expected)
	}
	return nil
}

// TraceLots is omitempty: an empty source inventory serializes identically to
// nil and decodes as nil. This equivalence is limited to zero entries; a
// nonempty initial inventory must preserve every source field exactly.
func sameInitialTraceLots(left, right map[string]chain.TrustTraceLot) bool {
	if len(left) == 0 && len(right) == 0 {
		return true
	}
	return reflect.DeepEqual(left, right)
}

func (s CommittedState) calculateHash() (string, error) {
	return s.calculateHashWithTimings(nil)
}

func (s CommittedState) calculateHashWithTimings(timings *commitValidationTimings) (string, error) {
	if !supportedCommittedStateVersion(s.Version) {
		return "", fmt.Errorf("unsupported committed state version %d", s.Version)
	}
	return s.calculateHashForWithTimings(fmt.Sprintf("YNX_ABCI_STATE_V%d", s.Version), s.Version, timings)
}

func supportedCommittedStateVersion(version int) bool {
	return version >= 7 && version <= PQInvoiceLedgerStateVersion
}

func (s CommittedState) calculateHashFor(domain string, version int) (string, error) {
	return s.calculateHashForWithTimings(domain, version, nil)
}

func (s CommittedState) calculateHashForWithTimings(domain string, version int, timings *commitValidationTimings) (string, error) {
	started := timings.clock()
	document := s.hashDocument(domain, version)
	if timings != nil {
		now := timings.clock()
		timings.hashDocument += now.Sub(started)
		started = now
	}
	// The original streaming encoder feeds the digest directly. This interval
	// measures that combined operation, not two independently measured costs.
	value, err := hashCommittedStateDocument(document)
	if timings != nil {
		timings.hashEncodeDigest += timings.clock().Sub(started)
	}
	if err != nil {
		return "", fmt.Errorf("encode committed state hash document: %w", err)
	}
	return value, nil
}

func (s CommittedState) hashDocument(domain string, version int) committedStateHashDocument {
	return committedStateHashDocument{
		ValidatorRegistry: s.ValidatorRegistry, PQEngineSchedule: s.PQEngineSchedule, InvoiceLedger: s.InvoiceLedger,
		LegacyContracts: s.LegacyContracts, LegacyResourceMarket: s.LegacyResourceMarket, LegacyResourceSponsor: s.LegacyResourceSponsor,
		LegacyPaySource: s.LegacyPaySource, LegacyAISource: s.LegacyAISource, LegacyTrustSource: s.LegacyTrustSource,
		TraceLots: s.TraceLots, AccountPolicy: s.AccountPolicy, PQHistory: s.PQHistory, PQBatches: s.PQBatches,

		Domain:                     domain,
		Version:                    version,
		ChainID:                    s.ChainID,
		MigrationStateHash:         s.MigrationStateHash,
		Accounts:                   s.Accounts,
		FeeEvents:                  s.FeeEvents,
		NativeTransfers:            s.NativeTransfers,
		StrategyMandates:           s.StrategyMandates,
		StrategyVaults:             s.StrategyVaults,
		AssetAuditEvents:           s.AssetAuditEvents,
		SmartAccounts:              s.SmartAccounts,
		Paymasters:                 s.Paymasters,
		UserOperationEvents:        s.UserOperationEvents,
		StakeDelegations:           s.StakeDelegations,
		Unbondings:                 s.Unbondings,
		AIPermissions:              s.AIPermissions,
		AIActions:                  s.AIActions,
		AIAuditEvents:              s.AIAuditEvents,
		PayIntents:                 s.PayIntents,
		PayInvoices:                s.PayInvoices,
		PaySettlements:             s.PaySettlements,
		PayRefunds:                 s.PayRefunds,
		PayWebhooks:                s.PayWebhooks,
		PayEvents:                  s.PayEvents,
		PayIdempotency:             s.PayIdempotency,
		ResourceQuotes:             s.ResourceQuotes,
		ResourceDelegations:        s.ResourceDelegations,
		ResourceRentals:            s.ResourceRentals,
		ResourceIncome:             s.ResourceIncome,
		ResourceEvents:             s.ResourceEvents,
		ResourceIdempotency:        s.ResourceIdempotency,
		ResourcePools:              s.ResourcePools,
		ResourceSponsorships:       s.ResourceSponsorships,
		ResourceSponsorIdempotency: s.ResourceSponsorIdempotency,
		ResourceSponsorActionRefs:  s.ResourceSponsorActionRefs,
		ResourceSponsorAudit:       s.ResourceSponsorAudit,
		GovernanceRequests:         s.GovernanceRequests,
		TrustAppeals:               s.TrustAppeals,
		TrustCorrections:           s.TrustCorrections,
		TrustLabels:                s.TrustLabels,
		TrustEvidence:              s.TrustEvidence,
		TrackingReviews:            s.TrackingReviews,
		Transparency:               s.Transparency,
		Contracts:                  s.Contracts,
		EVMReceipts:                s.EVMReceipts,
		EVMLogs:                    s.EVMLogs,
		IDEIdempotency:             s.IDEIdempotency,
		GovernanceExecutions:       s.GovernanceExecutions,
		GovernanceExecutionAudit:   s.GovernanceExecutionAudit,
		DexAssets:                  s.DexAssets,
		DexBalances:                s.DexBalances,
		DexPools:                   s.DexPools,
		DexEvents:                  s.DexEvents,
	}
}

func (s CommittedState) hasApplicationRecords() bool {
	resourcePools := 0
	for _, pool := range s.ResourcePools {
		if pool.SourceAnchor == "" || pool.LastAction != "" {
			resourcePools++
		}
	}
	if s.InvoiceLedger != nil || s.ValidatorRegistry != nil || s.PQEngineSchedule != nil || len(s.PQHistory) != 0 || len(s.PQBatches) != 0 || s.LegacyTrustSource != nil && len(s.LegacyTrustSource.Updates) != 0 {
		return true
	}
	return len(s.StrategyMandates)+len(s.StrategyVaults)+len(s.AssetAuditEvents)+len(s.SmartAccounts)+len(s.Paymasters)+len(s.UserOperationEvents)+len(s.StakeDelegations)+len(s.Unbondings)+len(s.FeeEvents)+len(s.NativeTransfers)+len(s.AIPermissions)+len(s.AIActions)+len(s.AIAuditEvents)+len(s.PayIntents)+len(s.PayInvoices)+len(s.PaySettlements)+len(s.PayRefunds)+len(s.PayWebhooks)+len(s.PayEvents)+len(s.PayIdempotency)+len(s.ResourceQuotes)+len(s.ResourceDelegations)+len(s.ResourceRentals)+len(s.ResourceIncome)+len(s.ResourceEvents)+len(s.ResourceIdempotency)+resourcePools+len(s.ResourceSponsorships)+len(s.ResourceSponsorIdempotency)+len(s.ResourceSponsorActionRefs)+len(s.ResourceSponsorAudit)+len(s.GovernanceRequests)+len(s.TrustAppeals)+len(s.TrustCorrections)+len(s.TrustLabels)+len(s.TrustEvidence)+len(s.TrackingReviews)+len(s.Transparency)+len(s.Contracts)+len(s.EVMReceipts)+len(s.EVMLogs)+len(s.IDEIdempotency)+len(s.GovernanceExecutions)+len(s.GovernanceExecutionAudit)+len(s.DexAssets)+len(s.DexBalances)+len(s.DexPools)+len(s.DexEvents) != 0
}

func (s CommittedState) hasNonMigrationApplicationRecords() bool {
	copy := s
	copy.DexAssets, copy.DexBalances, copy.DexPools, copy.DexEvents = nil, nil, nil, nil
	copy.ResourcePools = nil
	for _, pool := range s.ResourcePools {
		if pool.SourceAnchor == "" || pool.LastAction != "" {
			return true
		}
	}
	copy.Contracts = nil
	for _, contract := range s.Contracts {
		if contract.SourceAnchor == "" || contract.LastCallTxHash != "" {
			return true
		}
	}
	return copy.hasApplicationRecords()
}

func validateFeeEvents(events []BFTFeeEvent) error {
	seen := make(map[string]struct{}, len(events))
	for _, event := range events {
		isEthereumType := event.TransactionType == EthereumLegacyTransferType || event.TransactionType == EthereumAccessListTransferType || event.TransactionType == EthereumDynamicFeeTransferType || event.TransactionType == PQEthereumValueType
		sourceValid := (event.TransactionType == EthereumLegacyTransferType && event.Source == EthereumLegacyGasFeeSource) ||
			(event.TransactionType == EthereumAccessListTransferType && event.Source == EthereumAccessListGasFeeSource) ||
			(event.TransactionType == EthereumDynamicFeeTransferType && event.Source == EthereumDynamicFeeGasFeeSource) ||
			(event.TransactionType == PQEthereumValueType && event.Source == PQEthereumGasFeeSource) ||
			(!isEthereumType && event.Source == FixedFeeSource)
		if event.ID == "" || event.PolicyVersion != FeePolicyVersion || event.TxHash == "" || event.TransactionType == "" || !IsNativeAddress(event.Payer) || strings.TrimSpace(event.Recipient) == "" || event.GrossFeeYNXT <= 0 || event.BurnYNXT < 0 || event.ValidatorYNXT < 0 || event.ProviderYNXT < 0 || event.ProtocolYNXT < 0 || event.TreasuryYNXT < 0 || !sourceValid || event.BlockHeight <= 0 || event.RecordedAt.IsZero() || event.AuditHash != feeEventAuditHash(event) {
			return errors.New("committed fee events must be complete and audit-bound")
		}
		if event.BurnYNXT+event.ValidatorYNXT+event.ProviderYNXT+event.ProtocolYNXT+event.TreasuryYNXT != event.GrossFeeYNXT {
			return errors.New("committed fee event allocation must reconcile to gross fee")
		}
		if _, exists := seen[event.ID]; exists {
			return errors.New("committed fee event IDs must be unique")
		}
		seen[event.ID] = struct{}{}
	}
	return nil
}

func validatePayCommittedState(s CommittedState) error {
	previous := ""
	for _, value := range s.PayIntents {
		if !payIDPattern.MatchString(value.ID) || (previous != "" && value.ID <= previous) || !IsNativeAddress(value.Signer) || value.Merchant == "" || value.Amount <= 0 || value.Currency != "YNXT" || !intentPayStatus(value.Status) || value.CreatedAt.IsZero() || value.IdempotencyKey == "" || !payHashPattern.MatchString(value.RequestHash) || value.BlockHeight <= 0 || value.TxHash == "" || value.AuditHash == "" {
			return errors.New("committed Pay intents must be complete and sorted")
		}
		previous = value.ID
	}
	previous = ""
	for _, value := range s.PayInvoices {
		if !payIDPattern.MatchString(value.ID) || (previous != "" && value.ID <= previous) || !payIDPattern.MatchString(value.IntentID) || !IsNativeAddress(value.Signer) || (value.PayoutAddress != "" && value.PayoutAddress != value.Signer) || value.Merchant == "" || value.Amount <= 0 || value.Currency != "YNXT" || !invoicePayStatus(value.Status) || value.CreatedAt.IsZero() || !value.DueAt.After(value.CreatedAt) || value.IdempotencyKey == "" || !payHashPattern.MatchString(value.RequestHash) || value.BlockHeight <= 0 || value.TxHash == "" || value.AuditHash == "" {
			return errors.New("committed Pay invoices must be complete and sorted")
		}
		if value.Status != "issued" && (!IsNativeAddress(value.Payer) || !payIDPattern.MatchString(value.SettlementID) || !payNativeTransactionHashPattern.MatchString(value.TransactionHash) || value.SettledAt == nil || value.SettledAt.IsZero()) {
			return errors.New("settled Pay invoice authority is incomplete")
		}
		previous = value.ID
	}
	previous = ""
	for _, value := range s.PaySettlements {
		if !payIDPattern.MatchString(value.ID) || (previous != "" && value.ID <= previous) || !payIDPattern.MatchString(value.IntentID) || !payIDPattern.MatchString(value.InvoiceID) || !IsNativeAddress(value.Signer) || value.PayoutAddress != value.Signer || !IsNativeAddress(value.Payer) || value.Merchant == "" || value.Amount <= 0 || value.Currency != "YNXT" || !settlementStatus(value.Status) || !payNativeTransactionHashPattern.MatchString(value.TransactionHash) || value.CreatedAt.IsZero() || value.IdempotencyKey == "" || !payHashPattern.MatchString(value.RequestHash) || value.BlockHeight <= 0 || !payNativeTransactionHashPattern.MatchString(value.TxHash) || value.AuditHash == "" {
			return errors.New("committed Pay settlements must be complete and sorted")
		}
		previous = value.ID
	}
	previous = ""
	for _, value := range s.PayRefunds {
		if !payIDPattern.MatchString(value.ID) || (previous != "" && value.ID <= previous) || !payIDPattern.MatchString(value.IntentID) || !IsNativeAddress(value.Signer) || value.Merchant == "" || value.Amount <= 0 || value.Currency != "YNXT" || (value.Status != "recorded" && value.Status != "completed") || value.CreatedAt.IsZero() || value.IdempotencyKey == "" || !payHashPattern.MatchString(value.RequestHash) || value.BlockHeight <= 0 || value.TxHash == "" || value.AuditHash == "" {
			return errors.New("committed Pay refunds must be complete and sorted")
		}
		if value.Status == "completed" && (!payIDPattern.MatchString(value.InvoiceID) || !payIDPattern.MatchString(value.SettlementID) || value.PayoutAddress != value.Signer || !IsNativeAddress(value.Payer) || !payNativeTransactionHashPattern.MatchString(value.TransactionHash) || value.CompletedAt == nil || value.CompletedAt.IsZero() || value.CompletionIdempotencyKey == "" || !payHashPattern.MatchString(value.CompletionRequestHash) || value.CompletionBlockHeight <= 0 || !payNativeTransactionHashPattern.MatchString(value.CompletionTxHash)) {
			return errors.New("completed Pay refund authority is incomplete")
		}
		previous = value.ID
	}
	claimedTransfers := make(map[string]string, len(s.PaySettlements)+len(s.PayRefunds))
	completedBySettlement := make(map[string]int64, len(s.PaySettlements))
	for _, settlement := range s.PaySettlements {
		_, invoice, invoiceExists := findPayRecord(s.PayInvoices, settlement.InvoiceID, func(v BFTPayInvoice) string { return v.ID })
		_, transfer, transferExists := findPayRecord(s.NativeTransfers, settlement.TransactionHash, func(v BFTNativeTransfer) string { return v.TransactionHash })
		if !invoiceExists || invoice.IntentID != settlement.IntentID || invoice.SettlementID != settlement.ID || invoice.Status != settlement.Status || invoice.Payer != settlement.Payer || invoice.PayoutAddress != settlement.PayoutAddress || invoice.TransactionHash != settlement.TransactionHash || invoice.Amount != settlement.Amount || invoice.Currency != settlement.Currency {
			return errors.New("committed Pay settlement contradicts its invoice")
		}
		if !transferExists || transfer.From != settlement.Payer || transfer.To != settlement.PayoutAddress || transfer.Amount != settlement.Amount || transfer.Fee != 1 || transfer.BlockHeight <= invoice.BlockHeight {
			return errors.New("committed Pay settlement contradicts its native transfer")
		}
		if prior := claimedTransfers[settlement.TransactionHash]; prior != "" {
			return errors.New("committed Pay transfer is claimed more than once")
		}
		claimedTransfers[settlement.TransactionHash] = settlement.ID
	}
	for _, refund := range s.PayRefunds {
		if refund.Status != "completed" {
			continue
		}
		_, settlement, settlementExists := findPayRecord(s.PaySettlements, refund.SettlementID, func(v BFTPaySettlement) string { return v.ID })
		_, transfer, transferExists := findPayRecord(s.NativeTransfers, refund.TransactionHash, func(v BFTNativeTransfer) string { return v.TransactionHash })
		if !settlementExists || refund.IntentID != settlement.IntentID || refund.InvoiceID != settlement.InvoiceID || refund.Signer != settlement.Signer || refund.Merchant != settlement.Merchant || refund.PayoutAddress != settlement.PayoutAddress || refund.Payer != settlement.Payer || refund.Currency != settlement.Currency {
			return errors.New("completed Pay refund contradicts its settlement")
		}
		if !transferExists || transfer.From != settlement.PayoutAddress || transfer.To != settlement.Payer || transfer.Amount != refund.Amount || transfer.Fee != 1 || transfer.BlockHeight <= refund.BlockHeight || transfer.BlockHeight <= settlement.BlockHeight {
			return errors.New("completed Pay refund contradicts its native transfer")
		}
		if prior := claimedTransfers[refund.TransactionHash]; prior != "" {
			return errors.New("committed Pay transfer is claimed more than once")
		}
		claimedTransfers[refund.TransactionHash] = refund.ID
		if refund.Amount > math.MaxInt64-completedBySettlement[settlement.ID] {
			return errors.New("completed Pay refund total overflows")
		}
		completedBySettlement[settlement.ID] += refund.Amount
	}
	for _, settlement := range s.PaySettlements {
		completed := completedBySettlement[settlement.ID]
		expectedStatus := "paid"
		if completed > 0 {
			expectedStatus = "partially_refunded"
		}
		if completed == settlement.Amount {
			expectedStatus = "refunded"
		}
		if completed > settlement.Amount || settlement.Status != expectedStatus {
			return errors.New("committed Pay settlement refund status is inconsistent")
		}
	}
	previous = ""
	for _, value := range s.PayWebhooks {
		if !payIDPattern.MatchString(value.EventID) || (previous != "" && value.EventID <= previous) || !payIDPattern.MatchString(value.IntentID) || !IsNativeAddress(value.Signer) || value.Merchant == "" || value.EventType == "" || !payHashPattern.MatchString(value.Signature) || !payHashPattern.MatchString(value.PayloadHash) || value.SignedAt.IsZero() || value.Algorithm != "hmac-sha256" || value.IdempotencyKey == "" || !value.ReplaySafe || !payHashPattern.MatchString(value.RequestHash) || value.BlockHeight <= 0 || value.TxHash == "" || value.AuditHash == "" {
			return errors.New("committed Pay webhooks must be complete and sorted")
		}
		previous = value.EventID
	}
	seenEvents := make(map[string]struct{}, len(s.PayEvents))
	for _, value := range s.PayEvents {
		if !payIDPattern.MatchString(value.ID) || !payIDPattern.MatchString(value.IntentID) || value.ObjectID == "" || !IsNativeAddress(value.Signer) || value.Merchant == "" || value.Currency != "YNXT" || value.IdempotencyKey == "" || value.BlockHeight <= 0 || value.TxHash == "" || value.AuditHash == "" || value.CreatedAt.IsZero() {
			return errors.New("committed Pay event is incomplete")
		}
		if _, exists := seenEvents[value.ID]; exists {
			return errors.New("committed Pay event IDs must be unique")
		}
		seenEvents[value.ID] = struct{}{}
	}
	previous = ""
	for _, value := range s.PayIdempotency {
		if !payIDPattern.MatchString(value.ID) || (previous != "" && value.ID <= previous) || !IsNativeAddress(value.Signer) || value.Merchant == "" || value.IdempotencyKey == "" || !isPayAction(value.Action) || !payHashPattern.MatchString(value.RequestHash) || value.ObjectType == "" || value.ObjectID == "" || value.TxHash == "" {
			return errors.New("committed Pay idempotency records must be complete and sorted")
		}
		previous = value.ID
	}
	return nil
}

func intentPayStatus(value string) bool {
	return value == "created" || value == "paid" || value == "partially_refunded" || value == "refunded"
}

func invoicePayStatus(value string) bool {
	return value == "issued" || value == "paid" || value == "partially_refunded" || value == "refunded"
}

func settlementStatus(value string) bool {
	return value == "paid" || value == "partially_refunded" || value == "refunded"
}

func loadCommittedState(path string, migration chain.ConsensusMigrationState) (CommittedState, error) {
	return loadCommittedStateWithBootstrap(path, migration, nil)
}

func loadCommittedStateWithBootstrap(path string, migration chain.ConsensusMigrationState, bootstrap *ConsensusBootstrap) (CommittedState, error) {
	witness, err := newValidatedMigration(migration, bootstrap)
	if err != nil {
		return CommittedState{}, err
	}
	return loadCommittedStateOwned(path, witness)
}

func loadCommittedStateOwned(path string, witness *validatedMigration) (CommittedState, error) {
	if err := witness.valid(); err != nil {
		return CommittedState{}, err
	}
	migration, bootstrap := witness.migration, witness.bootstrap
	if strings.TrimSpace(path) == "" {
		state := initialCommittedState(migration)
		state.bootstrap = bootstrap
		return state, nil
	}
	info, err := os.Stat(path)
	if errors.Is(err, os.ErrNotExist) {
		state := initialCommittedState(migration)
		state.bootstrap = bootstrap
		return state, nil
	}
	if err != nil {
		return CommittedState{}, fmt.Errorf("stat committed state: %w", err)
	}
	if info.Mode().Perm()&0o077 != 0 {
		return CommittedState{}, fmt.Errorf("committed state permissions must not allow group or other access: %o", info.Mode().Perm())
	}
	payload, err := os.ReadFile(path)
	if err != nil {
		return CommittedState{}, fmt.Errorf("read committed state: %w", err)
	}
	var state CommittedState
	if err := json.Unmarshal(payload, &state); err != nil {
		return CommittedState{}, fmt.Errorf("decode committed state: %w", err)
	}
	state.bootstrap = bootstrap
	if err := validateHistoricalStateFields(state, migration); err != nil {
		return CommittedState{}, err
	}
	if err := state.validateOwned(witness); err != nil {
		return CommittedState{}, fmt.Errorf("validate committed state: %w", err)
	}
	return state, nil
}

func saveCommittedState(path string, state CommittedState, migration chain.ConsensusMigrationState) error {
	return saveCommittedStateWithHooksAndTimings(path, state, migration, nil, nil)
}

func saveCommittedStateWithHooks(path string, state CommittedState, migration chain.ConsensusMigrationState, hooks *committedPersistenceHooks) error {
	return saveCommittedStateWithHooksAndTimings(path, state, migration, hooks, nil)
}

func saveCommittedStateWithTimings(path string, state CommittedState, migration chain.ConsensusMigrationState, timings *commitTimings) error {
	return saveCommittedStateWithHooksAndTimings(path, state, migration, nil, timings)
}

// commitTimings is opt-in, local instrumentation of the actual durable write.
// A nil recorder avoids clock reads and allocation in normal operation.
type commitTimings struct {
	stages            map[string]time.Duration
	bytes             int
	onStage           func(string) // nil except explicit owned resource probes
	validationEnabled bool
	validationClock   func() time.Time // nil except deterministic owned tests
	validation        *commitValidationTimings
}

func (t *commitTimings) start() time.Time {
	if t == nil {
		return time.Time{}
	}
	return time.Now()
}

func (t *commitTimings) mark(stage string, started time.Time) time.Time {
	if t == nil {
		return time.Time{}
	}
	now := time.Now()
	if t.stages == nil {
		t.stages = make(map[string]time.Duration)
	}
	t.stages[stage] = now.Sub(started)
	if t.onStage != nil {
		t.onStage(stage)
	}
	return now
}

func saveCommittedStateWithHooksAndTimings(path string, state CommittedState, migration chain.ConsensusMigrationState, hooks *committedPersistenceHooks, timings *commitTimings) error {
	if strings.TrimSpace(path) == "" {
		return nil
	}
	witness, err := newValidatedMigration(migration, state.bootstrap)
	if err != nil {
		return err
	}
	state.bootstrap = witness.bootstrap
	return saveCommittedStateOwned(path, state, witness, hooks, timings)
}

func saveCommittedStateOwned(path string, state CommittedState, witness *validatedMigration, hooks *committedPersistenceHooks, timings *commitTimings) error {
	if strings.TrimSpace(path) == "" {
		return nil
	}
	started := timings.start()
	if err := timings.validateStateOwned(state, witness); err != nil {
		return err
	}
	started = timings.mark("validate", started)
	payload, err := encodeCommittedStateJSON(state)
	if err != nil {
		return fmt.Errorf("encode committed state: %w", err)
	}
	if timings != nil {
		timings.bytes = len(payload)
	}
	started = timings.mark("json_encode", started)
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return fmt.Errorf("create committed state directory: %w", err)
	}
	temp, err := os.CreateTemp(dir, ".ynx-abci-state-*")
	if err != nil {
		return fmt.Errorf("create committed state temp file: %w", err)
	}
	tempPath := temp.Name()
	defer os.Remove(tempPath)
	if err := temp.Chmod(0o600); err != nil {
		_ = temp.Close()
		return fmt.Errorf("secure committed state temp file: %w", err)
	}
	started = timings.mark("prepare_file", started)
	if _, err := temp.Write(payload); err != nil {
		_ = temp.Close()
		return fmt.Errorf("write committed state temp file: %w", err)
	}
	started = timings.mark("write", started)
	if err := temp.Sync(); err != nil {
		_ = temp.Close()
		return fmt.Errorf("sync committed state temp file: %w", err)
	}
	started = timings.mark("file_sync", started)
	if err := temp.Close(); err != nil {
		return fmt.Errorf("close committed state temp file: %w", err)
	}
	started = timings.mark("close_file", started)
	if hooks != nil && hooks.beforeRename != nil {
		if err := hooks.beforeRename(); err != nil {
			return fmt.Errorf("before committed state rename: %w", err)
		}
	}
	if err := os.Rename(tempPath, path); err != nil {
		return fmt.Errorf("replace committed state: %w", err)
	}
	started = timings.mark("rename", started)
	if err := syncCommittedDirectory(dir, hooks); err != nil {
		return fmt.Errorf("%w: sync committed state directory: %w", ErrCommittedStateDurabilityUncertain, err)
	}
	timings.mark("directory_sync", started)
	return nil
}

func cloneAccounts(accounts []chain.ConsensusAccount) []chain.ConsensusAccount {
	out := make([]chain.ConsensusAccount, len(accounts))
	for i, account := range accounts {
		out[i] = account
		out[i].Lots = make(map[string]int64, len(account.Lots))
		for lotID, amount := range account.Lots {
			out[i].Lots[lotID] = amount
		}
	}
	return out
}

func cloneAIPermissions(permissions []BFTAIPermission) []BFTAIPermission {
	return append([]BFTAIPermission(nil), permissions...)
}

func cloneUnbondings(values []BFTUnbondingEntry) []BFTUnbondingEntry {
	out := append([]BFTUnbondingEntry(nil), values...)
	for i := range out {
		if out[i].WithdrawnAt != nil {
			value := *out[i].WithdrawnAt
			out[i].WithdrawnAt = &value
		}
	}
	return out
}

func cloneAIActions(actions []BFTAIAction) []BFTAIAction {
	out := make([]BFTAIAction, len(actions))
	for i, action := range actions {
		out[i] = action
		out[i].Reasons = append([]string(nil), action.Reasons...)
		if action.ApprovedAt != nil {
			approvedAt := *action.ApprovedAt
			out[i].ApprovedAt = &approvedAt
		}
		if action.RejectedAt != nil {
			rejectedAt := *action.RejectedAt
			out[i].RejectedAt = &rejectedAt
		}
	}
	return out
}

func accountsEqual(left, right []chain.ConsensusAccount) bool {
	leftJSON, leftErr := json.Marshal(left)
	rightJSON, rightErr := json.Marshal(right)
	return leftErr == nil && rightErr == nil && string(leftJSON) == string(rightJSON)
}

func accountIndex(accounts []chain.ConsensusAccount, address string) (int, bool) {
	index := sort.Search(len(accounts), func(i int) bool { return accounts[i].Address >= address })
	return index, index < len(accounts) && accounts[index].Address == address
}

func ensureAccount(accounts []chain.ConsensusAccount, address string) ([]chain.ConsensusAccount, int) {
	index, ok := accountIndex(accounts, address)
	if ok {
		return accounts, index
	}
	accounts = append(accounts, chain.ConsensusAccount{})
	copy(accounts[index+1:], accounts[index:])
	accounts[index] = chain.ConsensusAccount{Address: address, Lots: map[string]int64{}}
	return accounts, index
}
