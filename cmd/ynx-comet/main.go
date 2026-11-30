package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/internal/chain"
	"github.com/JiahaoAlbus/YNX-Chain/internal/consensus"
	"github.com/JiahaoAlbus/YNX-Chain/internal/ynxconsensusauth"
	commands "github.com/cometbft/cometbft/cmd/cometbft/commands"
	"github.com/cometbft/cometbft/cmd/cometbft/commands/debug"
	cfg "github.com/cometbft/cometbft/config"
	"github.com/cometbft/cometbft/libs/cli"
	cmtflags "github.com/cometbft/cometbft/libs/cli/flags"
	"github.com/cometbft/cometbft/libs/log"
	nm "github.com/cometbft/cometbft/node"
	"github.com/cometbft/cometbft/p2p"
	"github.com/spf13/cobra"
)

type pqOptions struct {
	startupTimings                                                    bool
	startupTiming                                                     *operatorStartupTimings
	mempoolLosslessHex                                                string
	migration, state, genesisHash, originalGenesisHash, migrationHash string
	schedule, scheduleHash, binding, vault                            string
	recoveryFD                                                        int
	remoteAddress, transportKey, peerPin                              string
	remoteTimeout                                                     time.Duration
	runtimePlan, runtimePlanHash                                      string
	invoiceSchedule, invoiceScheduleHash                              string
	stateLayout                                                       string
	heightHaltControl, heightHaltPlanHash, heightHaltSessionID        string
	proofLivePolicy, proofLivePolicyHash                              string
	proofLiveBind                                                     func(*consensus.Application) error
	checkpointAccess                                                  consensus.PQCheckpointAccess
	checkpointAccessRequested                                         bool
	wireObservationOutput, wireObservationScope                       string
	wireObservationLiveControl                                        string
	commitObservationOutput, commitObservationScope                   string
	commitMonotonicOutput                                             string
	commitHeaderStreamOutput                                          string
	syntheticCommitHeaderStreamOnly                                   bool
	finalizeObservationOutput                                         string
	commitValidationObservation                                       bool
	commitObservationBind                                             func(*consensus.Application, chain.ConsensusMigrationState) error
}

func (p pqOptions) enabled() bool {
	return p.startupTimings || p.losslessConfigured() || p.invoiceConfigured() || p.migration != "" || p.state != "" || p.genesisHash != "" || p.originalGenesisHash != "" || p.migrationHash != "" || p.schedule != "" || p.scheduleHash != "" || p.binding != "" || p.vault != "" || p.recoveryFD != -1 || p.remote() || p.runtimeConfigured() || p.applicationLayout() != "atomic-json" || p.heightHaltConfigured() || p.proofLiveConfigured() || p.checkpointAccessConfigured() || p.wireObservationConfigured() || p.commitObservationConfigured()
}

func (p pqOptions) remote() bool {
	return p.remoteAddress != "" || p.transportKey != "" || p.peerPin != "" || p.remoteTimeout != 0
}
func (p pqOptions) transport() consensus.PQRemoteTransport {
	timeout := p.remoteTimeout
	if timeout == 0 {
		timeout = 5 * time.Second
	}
	return consensus.PQRemoteTransport{Address: p.remoteAddress, TransportKey: p.transportKey, PeerPin: p.peerPin, Timeout: timeout}
}
func (p pqOptions) operatorFiles(config *cfg.Config) consensus.PQOperatorFiles {
	return consensus.PQOperatorFiles{Migration: p.migration, Genesis: config.GenesisFile(), State: p.state, Schedule: p.schedule, ScheduleHash: p.scheduleHash, Binding: p.binding, Pins: consensus.ConsensusBootstrapPins{CometGenesisSHA256: p.genesisHash, OriginalGenesisHash: p.originalGenesisHash, MigrationStateHash: p.migrationHash}}
}

func (p pqOptions) validate() error {
	if err := p.validateStartupTimings(); err != nil {
		return err
	}
	if err := p.validateLosslessHex(); err != nil {
		return err
	}
	if err := p.validateCommitObservation(); err != nil {
		return err
	}
	if err := p.validateWireObservation(); err != nil {
		return err
	}
	if err := p.validateInvoiceOptions(); err != nil {
		return err
	}
	if err := p.validateCheckpointAccess(); err != nil {
		return err
	}
	if err := p.validateProofHostLive(); err != nil {
		return err
	}
	if err := p.validateHeightHalt(); err != nil {
		return err
	}
	if err := p.validateApplicationLayout(); err != nil {
		return err
	}
	if (p.runtimePlan == "") != (p.runtimePlanHash == "") {
		return errors.New("runtime upgrade requires both independent plan and hash pin")
	}
	if p.runtimeOnly() {
		for _, value := range []string{p.migration, p.state, p.genesisHash, p.originalGenesisHash, p.migrationHash} {
			if value == "" {
				return errors.New("runtime upgrade requires original state and every independent genesis/migration pin")
			}
		}
		return nil
	}
	if p.bootstrapOnly() {
		return nil
	}
	for _, value := range []string{p.migration, p.state, p.genesisHash, p.originalGenesisHash, p.migrationHash, p.schedule, p.scheduleHash, p.binding} {
		if value == "" {
			return errors.New("PQ mode requires migration/state, all independent genesis/migration/schedule pins and public key binding")
		}
	}
	if p.remote() {
		if p.vault != "" || p.recoveryFD != -1 {
			return errors.New("remote node must not load a local PQ vault or recovery credential")
		}
		return p.transport().Validate()
	}
	if p.vault == "" {
		return errors.New("local PQ mode requires the existing encrypted key vault")
	}
	if p.recoveryFD < 3 {
		return errors.New("PQ recovery credential requires an inherited private file descriptor >= 3")
	}
	return nil
}

func readBounded(path string, maximum int64) ([]byte, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	raw, err := io.ReadAll(io.LimitReader(f, maximum+1))
	if err != nil || int64(len(raw)) > maximum {
		return nil, errors.New("configuration exceeds its bounded size or cannot be read")
	}
	return raw, nil
}

func decodeStrict(raw []byte, target any) error {
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(target); err != nil {
		return err
	}
	if decoder.Decode(new(any)) != io.EOF {
		return errors.New("configuration contains trailing data")
	}
	canonical, err := json.Marshal(target)
	if err != nil || !bytes.Equal(canonical, bytes.TrimSpace(raw)) {
		return errors.New("public operator binding must be canonical JSON without duplicate fields")
	}
	return nil
}

// readRecoveryCredential consumes exactly 32 raw bytes. Credentials are never
// command arguments, environment variables, logs or part of public bindings.
func readRecoveryCredential(fd int) ([]byte, error) {
	if fd < 3 {
		return nil, errors.New("private recovery descriptor must be >= 3")
	}
	f := os.NewFile(uintptr(fd), "pq-recovery-credential")
	if f == nil {
		return nil, errors.New("private recovery descriptor is unavailable")
	}
	defer f.Close()
	raw, err := io.ReadAll(io.LimitReader(f, 33))
	if err != nil || len(raw) != 32 {
		clear(raw)
		return nil, errors.New("private recovery descriptor must contain exactly 32 raw bytes")
	}
	return raw, nil
}

func existingPrivateFile(path string) error {
	info, err := os.Lstat(path)
	if err != nil || info == nil || !info.Mode().IsRegular() || info.Mode().Perm()&0o077 != 0 {
		return errors.New("existing validator key and signing state must be private regular files; no generation or reset is allowed")
	}
	return nil
}

func constructPQNode(config *cfg.Config, logger log.Logger, options pqOptions) (*nm.Node, *ynxconsensusauth.HostSigner, error) {
	losslessOptions, losslessErr := prepareOperatorLosslessHex(config, options)
	if losslessErr != nil {
		return nil, nil, losslessErr
	}
	if config == nil || logger == nil {
		return nil, nil, errors.New("node configuration and logger are required")
	}
	if err := options.validate(); err != nil {
		return nil, nil, err
	}
	if options.remote() {
		return nil, nil, errors.New("remote options cannot enter local private custody")
	}
	if config.PrivValidatorListenAddr != "" {
		return nil, nil, errors.New("explicit local PQ custody cannot be replaced with a socket signer")
	}
	// Load original identities before decrypting any new private material.
	for _, path := range []string{config.PrivValidatorKeyFile(), config.PrivValidatorStateFile(), config.NodeKeyFile()} {
		if err := existingPrivateFile(path); err != nil {
			return nil, nil, err
		}
	}
	nodeKey, err := p2p.LoadNodeKey(config.NodeKeyFile())
	if err != nil {
		return nil, nil, errors.New("cannot load original P2P node identity")
	}
	var migration chain.ConsensusMigrationState
	finishmigrationReadAndValidate := options.startupTiming.begin("local.migrationReadAndValidate")
	migration, err = readInitializationMigration(options.migration, 1<<30, nil)
	finishmigrationReadAndValidate(err)
	if err != nil {
		return nil, nil, err
	}
	rawGenesis, err := os.ReadFile(config.GenesisFile())
	if err != nil {
		return nil, nil, err
	}
	finishbootstrapFullValidation := options.startupTiming.begin("local.bootstrapFullValidation")
	bootstrap, err := consensus.NewConsensusBootstrap(rawGenesis, consensus.ConsensusBootstrapPins{CometGenesisSHA256: options.genesisHash, OriginalGenesisHash: options.originalGenesisHash, MigrationStateHash: options.migrationHash}, migration)
	finishbootstrapFullValidation(err)
	if err != nil {
		return nil, nil, err
	}
	legacy, err := consensus.LoadPQOriginalLegacyValidator(config.PrivValidatorKeyFile(), config.PrivValidatorStateFile(), fmt.Sprintf("ynx_%d-1", migration.Network.ChainID))
	if err != nil {
		return nil, nil, err
	}
	rawSchedule, err := readBounded(options.schedule, 32<<10)
	if err != nil {
		return nil, nil, err
	}
	authorization, err := consensus.NewPQEngineAuthorization(rawSchedule, options.scheduleHash)
	if err != nil {
		return nil, nil, err
	}
	rawBinding, err := readBounded(options.binding, 64<<10)
	if err != nil {
		return nil, nil, err
	}
	var binding ynxconsensusauth.HostKeyBinding
	if err := decodeStrict(rawBinding, &binding); err != nil {
		return nil, nil, fmt.Errorf("decode public host key binding: %w", err)
	}
	if err := binding.Validate(); err != nil {
		return nil, nil, err
	}
	if err := existingPrivateFile(binding.SignerStatePath); err != nil {
		return nil, nil, err
	}
	finishapplicationColdConstructor := options.startupTiming.begin("local.applicationColdConstructor")
	app, err := newOperatorApplication(migration, options.state, bootstrap, authorization, options)
	finishapplicationColdConstructor(err)
	if err != nil {
		return nil, nil, err
	}
	if options.proofLiveBind != nil {
		if err = options.proofLiveBind(app); err != nil {
			return nil, nil, err
		}
	}
	finishsignerRegistry := options.startupTiming.begin("local.signerRegistry")
	registry, err := consensus.NewPQCommittedSignerRegistry(app, bootstrap)
	finishsignerRegistry(err)
	if err != nil {
		return nil, nil, err
	}
	credential, err := readRecoveryCredential(options.recoveryFD)
	if err != nil {
		return nil, nil, err
	}
	defer clear(credential)
	finishoriginalCustodyResume := options.startupTiming.begin("local.originalCustodyResume")
	host, err := ynxconsensusauth.ResumeHostSigner(options.vault, credential, binding, registry)
	finishoriginalCustodyResume(err)
	if err != nil {
		return nil, nil, err
	}
	signer, err := host.Signer()
	if err != nil {
		return nil, nil, errors.Join(err, host.Close())
	}
	finishnormalPQNodeConstructor := options.startupTiming.begin("local.normalPQNodeConstructor")
	node, err := consensus.NewPQConsensusNode(config, app, legacy, signer, nodeKey, logger, losslessOptions...)
	finishnormalPQNodeConstructor(err)
	if err != nil {
		return nil, nil, errors.Join(err, host.Close())
	}
	return node, host, nil
}

func constructRemotePQNode(ctx context.Context, config *cfg.Config, logger log.Logger, options pqOptions) (*nm.Node, io.Closer, error) {
	losslessOptions, losslessErr := prepareOperatorLosslessHex(config, options)
	if losslessErr != nil {
		return nil, nil, losslessErr
	}
	if config == nil || logger == nil || !options.remote() {
		return nil, nil, errors.New("explicit remote node configuration is required")
	}
	if err := options.validate(); err != nil {
		return nil, nil, err
	}
	if config.PrivValidatorListenAddr != "" {
		return nil, nil, errors.New("stock remote socket setting cannot select the private PQ context ABI")
	}
	inputs, err := consensus.LoadPQOperatorInputs(options.operatorFiles(config))
	if err != nil {
		return nil, nil, err
	}
	nodeKey, err := consensus.LoadPQExistingNodeKey(config.NodeKeyFile())
	if err != nil {
		return nil, nil, err
	}
	app, err := newOperatorApplication(inputs.Migration, options.state, inputs.Bootstrap, inputs.Authorization, options)
	if err != nil {
		return nil, nil, err
	}
	if options.proofLiveBind != nil {
		if err = options.proofLiveBind(app); err != nil {
			return nil, nil, err
		}
	}
	// The signer can already be listening: its source constructor is lazy.
	// Bind the original-file capability before the ONE normal signer Dial.
	checkpoint, err := startOperatorCheckpointAccess(options)
	if err != nil {
		return nil, nil, err
	}
	keepCheckpoint := false
	defer func() {
		if !keepCheckpoint && checkpoint != nil {
			_ = checkpoint.Close()
		}
	}()
	conn, pin, err := consensus.DialPQRemoteConnection(ctx, options.transport())
	if err != nil {
		return nil, nil, err
	}
	n, session, err := consensus.NewPQRemoteConsensusNodeSession(config, app, conn, pin, options.transport().Timeout, inputs.Binding, nodeKey, logger, losslessOptions...)
	if err != nil {
		return nil, nil, errors.Join(err, conn.Close())
	}
	keepCheckpoint = true
	if checkpoint != nil {
		return n, &checkpointRemoteCustody{PQRemotePrivValidator: session, source: checkpoint}, nil
	}
	return n, session, nil
}

func runPQNode(command *cobra.Command, options pqOptions) (result error) {
	if err := options.validate(); err != nil {
		return err
	}
	options.startupTiming = newOperatorStartupTimings(options.startupTimings, command.ErrOrStderr())
	lease, err := consensus.AcquireApplicationStateWriterLease(options.state)
	if err != nil {
		return err
	}
	defer func() { result = errors.Join(result, lease.Close()) }()
	config, err := commands.ParseConfig(command)
	if err != nil {
		return err
	}
	finishprepareWireObservation := options.startupTiming.begin("startup.prepareWireObservation")
	observation, err := prepareOperatorWireObservation(config, options)
	finishprepareWireObservation(err)
	if err != nil {
		return err
	}
	defer func() { result = errors.Join(result, observation.close()) }()
	finishprepareCommitObservation := options.startupTiming.begin("startup.prepareCommitObservation")
	commitObservation, err := prepareOperatorCommitObservation(config, options)
	finishprepareCommitObservation(err)
	if err != nil {
		return err
	}
	defer func() { result = errors.Join(result, commitObservation.close()) }()
	if commitObservation != nil {
		options.commitObservationBind = commitObservation.bind
	}
	logger := log.NewTMLogger(log.NewSyncWriter(os.Stdout))
	if config.LogFormat == cfg.LogFormatJSON {
		logger = log.NewTMJSONLogger(log.NewSyncWriter(os.Stdout))
	}
	logger, err = cmtflags.ParseLogLevel(config.LogLevel, logger, cfg.DefaultLogLevel)
	if err != nil {
		return err
	}
	logger = wrapOperatorCommitLogger(logger, commitObservation)
	ctx, stop := signal.NotifyContext(command.Context(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	var node *nm.Node
	var custody io.Closer
	var liveApp *consensus.Application
	if options.proofLiveConfigured() {
		options.proofLiveBind = func(app *consensus.Application) error {
			if liveApp != nil || app == nil {
				return errors.New("live source requires exactly one original owning application")
			}
			liveApp = app
			return nil
		}
	}
	finishConstruct := options.startupTiming.begin("startup.normalNodeConstructor")
	if options.remote() {
		node, custody, err = constructRemotePQNode(ctx, config, logger, options)
	} else {
		legacyLease, e := consensus.AcquireApplicationStateWriterLease(config.PrivValidatorStateFile())
		if e != nil {
			finishConstruct(e)
			return e
		}
		defer func() { result = errors.Join(result, legacyLease.Close()) }()
		if options.runtimeOnly() {
			node, custody, err = constructRuntimeNode(config, logger, options)
		} else if options.bootstrapOnly() {
			node, custody, err = constructBootstrapNode(config, logger, options)
		} else {
			node, custody, err = constructPQNode(config, logger, options)
		}
	}
	finishConstruct(err)
	if err != nil {
		return err
	}
	defer func() { result = errors.Join(result, closePQCustody(custody)) }()
	finishprepareOperatorProofHostLive := options.startupTiming.begin("startup.prepareOperatorProofHostLive")
	live, err := prepareOperatorProofHostLive(node, liveApp, options)
	finishprepareOperatorProofHostLive(err)
	if err != nil {
		_ = closePQCustody(custody)
		node.OnStop()
		_ = node.ProxyApp().Stop()
		return err
	}
	if live != nil {
		defer func() { _ = live.Close() }()
	}
	if err := timedOperatorStartupCall(options.startupTiming, "startup.configureHeightHalt", func() error { return configureOperatorHeightHalt(node, options) }); err != nil {
		_ = closePQCustody(custody)
		node.OnStop()
		_ = node.ProxyApp().Stop()
		return err
	}
	if err := timedOperatorStartupCall(options.startupTiming, "startup.installWireObservation", func() error { return observation.install(node) }); err != nil {
		_ = closePQCustody(custody)
		node.OnStop()
		_ = node.ProxyApp().Stop()
		return err
	}
	if err := commitObservation.armHeaderBeforeStart(); err != nil {
		_ = closePQCustody(custody)
		node.OnStop()
		_ = node.ProxyApp().Stop()
		return err
	}
	if err := timedOperatorStartupCall(options.startupTiming, "startup.nodeStart", node.Start); err != nil {
		_ = closePQCustody(custody)
		node.OnStop()
		_ = node.ProxyApp().Stop()
		return err
	}
	observation.started()
	commitObservation.started()
	wireLiveDone, wireLiveErr := observation.startLive(ctx)
	if wireLiveErr != nil {
		logger.Error("live wire DATA producer unavailable/UNKNOWN; normal consensus continues", "err", wireLiveErr)
	}
	// After Start succeeds the original Node.OnStop owns the proxy shutdown.
	// Calling Stop again here returns ErrAlreadyStopped after every clean exit.
	// Pre-Start failure paths above still release their constructed resources.
	var liveDone <-chan struct{}
	if live != nil {
		if err = timedOperatorStartupCall(options.startupTiming, "startup.startProofHostLive", func() error { return live.Start(ctx) }); err != nil {
			_ = live.Close()
			return errors.Join(err, stopPQNodeWithObservations(node, observation, commitObservation))
		}
		liveDone = live.Done()
	}
	var remoteDone <-chan struct{}
	var heightHaltDone <-chan struct{}
	if options.heightHaltConfigured() {
		heightHaltDone = node.HeightHaltDone()
	}
	remote, isRemote := custody.(interface {
		Done() <-chan struct{}
		Err() error
	})
	if isRemote {
		remoteDone = remote.Done()
	}
waitForStop:
	for {
		select {
		case <-ctx.Done():
			break waitForStop
		case <-node.Quit():
			break waitForStop
		case <-remoteDone:
			result = remote.Err()
			break waitForStop
		case <-heightHaltDone:
			_, result = node.HeightHaltResult()
			break waitForStop
		case <-liveDone:
			if live.Err() != nil {
				logger.Error("live proof DATA capture refused or UNKNOWN; original attempt retained")
			} else {
				logger.Info("live proof DATA capture completed or retired; no Native authority granted")
			}
			liveDone = nil
		case <-wireLiveDone:
			logger.Info("live wire DATA endpoint session completed or UNKNOWN; original evidence retained")
			wireLiveDone = nil
		}
	}
	// Retire and join the DATA reader before normal Node.Stop closes its DBs.
	// A source failure never stops consensus and never replays its request.
	if live != nil {
		_ = live.Close()
	}
	_ = observation.closeLive()
	if options.remote() {
		_ = custody.Close()
	} // unblock any pending remote call before node shutdown
	return errors.Join(result, stopPQNodeWithObservations(node, observation, commitObservation))
}

func closePQCustody(custody io.Closer) error {
	err := custody.Close()
	if errors.Is(err, net.ErrClosed) {
		return nil
	}
	return err
}

func main() {
	root := commands.RootCmd
	root.AddCommand(newInitializeApplicationCommand(), newInspectFreshApplicationCommand())
	root.AddCommand(newInspectOperatorCheckpointCommand(), newEncodeValidatorRegistrationCommand(), newApproveFirstValidatorRegistrationCommand())
	root.AddCommand(newInspectWalletPolicyCommand())
	root.AddCommand(newObserverCommand())
	root.AddCommand(newCommitMonotonicBuildIdentityCommand())
	root.AddCommand(newRequestHeightHaltCommand())
	root.AddCommand(newExportProofHostSourceCommand())
	root.AddCommand(newExportLightSourceCommand())
	root.AddCommand(newInspectProofHostTargetCommand())
	root.AddCommand(newRequestProofHostSourceCommand())
	root.AddCommand(newRequestWireObservationCommand())
	root.AddCommand(newRegisterProofHostSourceCommand())
	root.AddCommand(commands.GenValidatorCmd, commands.InitFilesCmd, commands.LightCmd, commands.ReplayCmd, commands.ReplayConsoleCmd, commands.ResetAllCmd, commands.ResetPrivValidatorCmd, commands.ResetStateCmd, commands.ShowValidatorCmd, commands.TestnetFilesCmd, commands.ShowNodeIDCmd, commands.ReIndexEventCmd, commands.GenNodeKeyCmd, commands.VersionCmd, commands.RollbackStateCmd, commands.CompactGoLevelDBCmd, commands.InspectCmd, debug.DebugCmd, cli.NewCompletionCmd(root, true))
	start := commands.NewRunNodeCmd(nm.DefaultNewNode)
	start.Args = cobra.NoArgs
	// These protected maintenance controls are part of the independently pinned
	// operator launcher; they grant no transaction or consensus authority.
	legacyRun := start.RunE
	options := pqOptions{recoveryFD: -1}
	f := start.Flags()
	registerStartupTimingFlags(f, &options)
	registerHeightHaltFlags(f, &options)
	registerProofHostLiveFlags(f, &options)
	registerCheckpointAccessFlags(f, &options)
	registerWireObservationFlags(f, &options)
	registerLosslessHexFlags(f, &options)
	registerCommitObservationFlags(f, &options)
	f.StringVar(&options.runtimePlan, "runtime-upgrade-plan", "", "canonical independently pinned old-runtime upgrade plan")
	f.StringVar(&options.runtimePlanHash, "runtime-upgrade-plan-hash", "", "independent exact runtime upgrade plan hash")
	f.StringVar(&options.invoiceSchedule, "pq-invoice-schedule", "", "canonical independently pinned invoice activation schedule (default disabled)")
	f.StringVar(&options.invoiceScheduleHash, "pq-invoice-schedule-hash", "", "independent exact invoice schedule hash")
	f.StringVar(&options.migration, "migration-state", "", "original validated key-bound migration JSON")
	f.StringVar(&options.state, "abci-state", "", "existing durable application state for the in-process PQ node")
	f.StringVar(&options.stateLayout, "abci-state-layout", "atomic-json", "original application storage layout: atomic-json, snapshot-journal or block-journal")
	f.StringVar(&options.genesisHash, "consensus-genesis-sha256", "", "independent hash of the exact original Comet genesis")
	f.StringVar(&options.originalGenesisHash, "original-genesis-hash", "", "independent native genesis pin")
	f.StringVar(&options.migrationHash, "bound-migration-state-hash", "", "independent original bound migration pin")
	f.StringVar(&options.schedule, "pq-engine-schedule", "", "canonical independently authorized activation schedule")
	f.StringVar(&options.scheduleHash, "pq-engine-schedule-hash", "", "independent activation schedule hash")
	f.StringVar(&options.binding, "pq-host-key-binding", "", "canonical public expected validator key and existing HRS binding")
	f.StringVar(&options.vault, "pq-host-key-vault", "", "existing encrypted validator-specific key envelope")
	f.IntVar(&options.recoveryFD, "pq-recovery-fd", -1, "inherited private descriptor containing exactly 32 raw credential bytes")
	f.StringVar(&options.remoteAddress, "pq-remote-signer", "", "explicit tcp:// endpoint for pinned private PQ signer ABI")
	f.StringVar(&options.transportKey, "pq-transport-key", "", "existing private operator SecretConnection identity file")
	f.StringVar(&options.peerPin, "pq-signer-peer-pin", "", "file containing independently pinned full signer transport public key")
	f.DurationVar(&options.remoteTimeout, "pq-remote-timeout", 0, "remote connect/handshake/request timeout; default 5s, maximum 1m")
	start.RunE = func(command *cobra.Command, args []string) error {
		if !options.enabled() {
			return legacyRun(command, args)
		}
		return runPQNode(command, options)
	}
	root.AddCommand(start)
	command := cli.PrepareBaseCmd(root, "CMT", os.ExpandEnv(filepath.Join("$HOME", cfg.DefaultTendermintDir)))
	command.SetContext(context.Background())
	if err := command.Execute(); err != nil {
		os.Exit(1)
	}
}
