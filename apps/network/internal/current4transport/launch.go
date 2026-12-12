package current4transport

import (
	"context"
	"crypto/rand"
	"encoding/binary"
	"errors"
	"os"
	"os/exec"
	"sync"

	"github.com/JiahaoAlbus/YNX-Chain/apps/network/internal/accountengine"
	"github.com/JiahaoAlbus/YNX-Chain/apps/network/localipc"
)

var (
	ErrBootstrap   = errors.New("CURRENT4_ORIGINAL_BOOTSTRAP_INVALID_OR_NOT_SUPPLIED")
	ErrChildExited = errors.New("CURRENT4_HELD_CHILD_EXITED")
)

// ChildSpec is accepted only from the normal original Go owner, never JSON.
// Command, cwd, args and environment are already fixed by that owner. No path,
// executable, callback, provider or FD selector is accepted by the bootstrap.
type ChildSpec struct {
	Command     *exec.Cmd
	ImageSHA256 string
}

type launchChild struct {
	command      *exec.Cmd
	inherited    Inheritance
	read, write  *os.File
	pipeOnce     sync.Once
	process      *os.Process
	done         chan struct{}
	waitErr      error
	waitComplete bool
	identity     localipc.ProcessIdentity
}

func (c *launchChild) closePipe() {
	c.pipeOnce.Do(func() {
		if c.read != nil {
			_ = c.read.Close()
		}
		if c.write != nil {
			_ = c.write.Close()
		}
	})
}

// LaunchOwner exclusively Starts, stops and Waits its TWO actual commands.
// Once constructed, a Manager must call this owner instead of independently
// invoking either command's Start/Wait or acting on a stored PID.
type LaunchOwner struct {
	mu                                                               sync.Mutex
	pair                                                             *Pair
	parent                                                           localipc.ProcessIdentity
	children                                                         [2]launchChild
	attempted, finished, stopping, bootstrapSent                     bool
	channelClosed                                                    bool
	startDone                                                        chan struct{}
	startupCancel                                                    context.CancelFunc
	firstErr                                                         error
	generation                                                       uint64
	expectedProducerStop, nativeStopExpected, unexpectedProducerExit bool
	channelFirstErr                                                  error
	accountEngine                                                    *accountengine.EngineOwner
	accountPort                                                      *accountengine.Port
	accountDrain                                                     accountengine.Drain
	sourceParentPair                                                 *Pair
	sourceBroker                                                     *freshBrokerLaunch
}

// LaunchStatus is private host DATA, not a Root, read permission, qualified
// original peer receipt or a remote owner completion result.
type LaunchStatus struct {
	Attempted, StartComplete, Stopping, BootstrapSent     bool
	ChannelClosed                                         bool
	CoreWaitComplete, NativeWaitComplete                  bool
	Transport                                             Status
	ParentCreator, CoreChild, NativeChild                 localipc.ProcessIdentity
	CoreInheritedFD, NativeInheritedFD                    int
	FirstError                                            string
	ProductionAdmission                                   bool
	Generation                                            uint64
	ExpectedProducerStop, UnexpectedProducerExit          bool
	ChannelFirstError, ProducerExitError, NativeExitError string
	AccountEngineConfigured                               bool
	AccountLocalDrain                                     accountengine.Drain
	SourceParent                                          *Status
	SourceBroker                                          *Status
	BrokerDrain                                           *BrokerDrain
}

// NewLaunchOwner returns a partial owner on errors after socketpair creation.
// The caller must retain and Close that same owner; it cannot retry either Cmd.
// Existing stdin is refused: this owner holds the only original bootstrap pipe.
func NewLaunchOwner(ctx context.Context, core, native ChildSpec) (*LaunchOwner, error) {
	return newLaunchOwner(ctx, core, native, nil)
}
func newLaunchOwner(ctx context.Context, core, native ChildSpec, account *accountengine.EngineOwner) (*LaunchOwner, error) {
	return newLaunchOwnerPorts(ctx, core, native, account, false)
}
func newLaunchOwnerPorts(ctx context.Context, core, native ChildSpec, account *accountengine.EngineOwner, sourceParent bool, broker ...bool) (*LaunchOwner, error) {
	if ctx == nil {
		return nil, ErrState
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if core.Command == nil || native.Command == nil || core.Command == native.Command || core.Command.Stdin != nil || native.Command.Stdin != nil {
		return nil, ErrCommand
	}
	if account != nil {
		if err := account.CheckOriginalCommands(ctx, core.Command, native.Command); err != nil {
			return nil, err
		}
	}
	p, err := New(ctx)
	if err != nil {
		return nil, err
	}
	o := &LaunchOwner{pair: p, startDone: make(chan struct{}), accountEngine: account}
	var generation [8]byte
	if _, err = rand.Read(generation[:]); err != nil {
		o.firstErr = err
		_ = o.Close(ctx)
		return o, err
	}
	o.generation = binary.BigEndian.Uint64(generation[:])
	if o.generation == 0 {
		o.generation = 1
	} // local launch label only
	o.parent, err = localipc.ObserveProcessIdentity(ctx, int32(os.Getpid()))
	if err != nil {
		o.firstErr = err
		_ = o.Close(ctx)
		return o, err
	}
	for i, spec := range []ChildSpec{core, native} {
		c := &o.children[i]
		c.command = spec.Command
		c.done = make(chan struct{})
		c.inherited, err = p.AttachChild(ctx, Side(i), spec.Command, spec.ImageSHA256)
		if err != nil {
			o.firstErr = err
			_ = o.Close(ctx)
			return o, err
		}
		c.read, c.write, err = os.Pipe()
		if err != nil {
			o.firstErr = err
			_ = o.Close(ctx)
			return o, err
		}
		spec.Command.Stdin = c.read
	}
	if sourceParent {
		o.sourceParentPair, err = New(ctx)
		if err == nil {
			for i, spec := range []ChildSpec{core, native} {
				_, err = o.sourceParentPair.AttachChild(ctx, Side(i), spec.Command, spec.ImageSHA256)
				if err != nil {
					break
				}
			}
		}
		if err != nil {
			o.firstErr = err
			_ = o.Close(ctx)
			return o, err
		}
	}
	if len(broker) > 0 && broker[0] {
		if err = o.newBroker(ctx, core, native); err == nil {
			err = o.sealBroker(ctx)
		}
		if err != nil {
			o.firstErr = err
			_ = o.Close(ctx)
			return o, err
		}
	}
	if sourceParent {
		if err = o.sourceParentPair.Seal(ctx); err != nil {
			o.firstErr = err
			_ = o.Close(ctx)
			return o, err
		}
	}
	if err = p.Seal(ctx); err != nil {
		o.firstErr = err
		_ = o.Close(ctx)
		return o, err
	}
	if account != nil {
		if err = account.Seal(ctx); err != nil {
			o.firstErr = err
			_ = o.Close(ctx)
			return o, err
		}
	}
	return o, nil
}
func (o *LaunchOwner) latchLocked(err error) {
	if err != nil && o.firstErr == nil {
		o.firstErr = err
	}
}

// A channel/Native failure does not own the ordinary Node's lifetime. Only
// explicit whole Stop may kill the held producer; its Manager waits separately.
func (o *LaunchOwner) requestChannelStop(cause error) {
	o.mu.Lock()
	o.channelClosed = true
	o.latchLocked(cause)
	if cause != nil && o.channelFirstErr == nil {
		o.channelFirstErr = cause
	}
	if o.startupCancel != nil {
		o.startupCancel()
	}
	native := o.children[Client].process
	if native != nil && !o.children[Client].waitComplete {
		o.nativeStopExpected = true
	}
	o.mu.Unlock()
	if o.accountEngine != nil {
		_ = o.accountEngine.Retire()
	}
	_ = o.pair.Shutdown()
	_ = o.sourceParentPair.Shutdown()
	if o.HasSourceBroker() {
		_ = o.sourceBroker.pair.Shutdown()
		o.sourceBroker.control.interrupt()
	}
	for i := range o.children {
		o.children[i].closePipe()
	}
	if native != nil {
		_ = native.Kill()
	}
}

// No method calls Wait except the single goroutine installed by spawn.
func (o *LaunchOwner) requestStop(cause error) {
	o.mu.Lock()
	o.stopping = true
	core := o.children[Producer].process
	if core != nil && !o.children[Producer].waitComplete {
		o.expectedProducerStop = true
	}
	o.mu.Unlock()
	o.requestChannelStop(cause)
	if core != nil {
		_ = core.Kill()
	}
}
func (o *LaunchOwner) spawn(ctx context.Context, index int) error {
	c := &o.children[index]
	if o.accountEngine != nil {
		if err := o.accountEngine.BeforeStart(ctx, c.command); err != nil {
			return err
		}
	}
	if err := o.brokerBeforeStart(ctx, c.command); err != nil {
		return err
	}
	if err := o.pair.BeforeStart(ctx, c.command); err != nil {
		return err
	}
	if o.sourceParentPair != nil {
		if err := o.sourceParentPair.BeforeStart(ctx, c.command); err != nil {
			return err
		}
	}
	o.mu.Lock()
	if o.stopping || o.channelClosed || ctx.Err() != nil {
		o.mu.Unlock()
		return errors.Join(ErrClosed, ctx.Err())
	}
	err := c.command.Start()
	if err == nil {
		c.process = c.command.Process
	}
	o.mu.Unlock()
	if err != nil {
		return err
	}
	// This must precede the only Wait, including on canceled ctx or Shutdown.
	err = o.pair.Started(ctx, c.command)
	if o.sourceParentPair != nil {
		err = errors.Join(err, o.sourceParentPair.Started(ctx, c.command))
	}
	err = errors.Join(err, o.brokerStarted(ctx, c.command))
	err = errors.Join(err, o.accountStarted(ctx, Side(index), c.command))
	o.pair.mu.Lock()
	_, binding := o.pair.findChild(c.command)
	var identity localipc.ProcessIdentity
	if binding != nil && binding.identityKnown {
		identity = binding.identity
	}
	o.pair.mu.Unlock()
	o.mu.Lock()
	c.identity = identity
	o.mu.Unlock()
	go func() {
		actual := c.command.Wait()
		recorded := o.pair.Waited(c.command, actual)
		if o.sourceParentPair != nil {
			recorded = errors.Join(recorded, o.sourceParentPair.Waited(c.command, actual))
		}
		recorded = errors.Join(recorded, o.brokerWaited(c.command, actual))
		recorded = errors.Join(recorded, o.accountWaited(Side(index), c.command, actual))
		o.mu.Lock()
		c.waitErr = actual
		c.waitComplete = true
		alreadyStopping := o.stopping
		expected := o.nativeStopExpected
		if index == int(Producer) {
			expected = o.expectedProducerStop
			if !expected {
				o.unexpectedProducerExit = true
			}
		}
		if !expected {
			o.latchLocked(actual)
		}
		o.latchLocked(recorded)
		close(c.done)
		o.mu.Unlock()
		if !alreadyStopping {
			cause := recorded
			if !expected {
				cause = errors.Join(actual, recorded)
			}
			if index == int(Producer) && !expected {
				cause = errors.Join(ErrChildExited, cause)
			}
			o.requestChannelStop(cause)
		}
	}()
	return err
}

// Start performs the actual owner launch, not an adoption of caller PID DATA.
// Successful Start has real process/image observations and a sent original
// bootstrap. It remains transport DATA; actual Source/Root admission is external.
func (o *LaunchOwner) Start(ctx context.Context) error {
	if o == nil || ctx == nil {
		return ErrState
	}
	o.mu.Lock()
	if o.attempted || o.stopping || o.channelClosed {
		o.mu.Unlock()
		return ErrState
	}
	if err := ctx.Err(); err != nil {
		o.mu.Unlock()
		return err
	}
	o.attempted = true
	runCtx, cancel := context.WithCancel(ctx)
	o.startupCancel = cancel
	done := o.startDone
	o.mu.Unlock()
	watcherDone := make(chan struct{})
	watcherStop := make(chan struct{})
	go func() {
		defer close(watcherDone)
		select {
		case <-runCtx.Done():
			o.mu.Lock()
			finished := o.finished
			o.mu.Unlock()
			if !finished {
				o.requestChannelStop(runCtx.Err())
			}
		case <-watcherStop:
		}
	}()
	defer func() {
		o.mu.Lock()
		o.finished = true
		o.startupCancel = nil
		close(done)
		o.mu.Unlock()
		close(watcherStop)
		<-watcherDone
		cancel()
	}()
	fail := func(err error) error {
		o.requestChannelStop(err)
		_, nativeErr := o.waitStartedChild(ctx, Client)
		o.mu.Lock()
		first := o.firstErr
		o.mu.Unlock()
		return errors.Join(first, err, o.withoutExpectedExit(errors.Join(nativeErr, o.pair.CloseLocal(ctx), o.sourceParentPair.CloseLocal(ctx), o.brokerClose(ctx))))
	}
	if err := localipc.CheckProcessIdentity(runCtx, o.parent); err != nil {
		return fail(errors.Join(ErrIdentity, err))
	}
	for i := range o.children {
		if err := o.spawn(runCtx, i); err != nil {
			return fail(err)
		}
	}
	if err := errors.Join(o.pair.Check(runCtx), o.brokerCheck(runCtx)); err != nil {
		return fail(err)
	}
	if o.sourceParentPair != nil {
		if err := o.sourceParentPair.Check(runCtx); err != nil {
			return fail(err)
		}
	}
	identities := o.bootstrapIdentities()
	for i := range o.children {
		if err := errors.Join(o.pair.Check(runCtx), o.brokerCheck(runCtx)); err != nil {
			return fail(err)
		}
		if o.sourceParentPair != nil {
			if err := o.sourceParentPair.Check(runCtx); err != nil {
				return fail(err)
			}
		}
		o.pair.mu.Lock()
		stamp := o.pair.ends[i].stamp
		o.pair.mu.Unlock()
		if err := o.writeLaunchBootstrap(runCtx, o.children[i].write, Side(i), identities, stamp); err != nil {
			return fail(err)
		}
		if err := errors.Join(o.pair.Check(runCtx), o.brokerCheck(runCtx)); err != nil {
			return fail(err)
		}
		if o.sourceParentPair != nil {
			if err := o.sourceParentPair.Check(runCtx); err != nil {
				return fail(err)
			}
		}
	}
	for i := range o.children {
		o.children[i].closePipe()
	}
	if err := errors.Join(o.pair.Check(runCtx), o.brokerCheck(runCtx)); err != nil {
		return fail(err)
	}
	if o.sourceParentPair != nil {
		if err := o.sourceParentPair.Check(runCtx); err != nil {
			return fail(err)
		}
	}
	if err := localipc.CheckProcessIdentity(runCtx, o.parent); err != nil {
		return fail(errors.Join(ErrIdentity, err))
	}
	o.mu.Lock()
	if o.stopping || o.channelClosed || runCtx.Err() != nil {
		o.mu.Unlock()
		return fail(errors.Join(ErrClosed, runCtx.Err()))
	}
	o.bootstrapSent = true
	o.finished = true
	o.mu.Unlock()
	return nil
}
func (o *LaunchOwner) joinChildren(ctx context.Context) error {
	if ctx == nil {
		return ErrState
	}
	o.mu.Lock()
	var pending []<-chan struct{}
	for i := range o.children {
		if c := &o.children[i]; c.process != nil {
			pending = append(pending, c.done)
		}
	}
	o.mu.Unlock()
	for _, done := range pending {
		select {
		case <-done:
		case <-ctx.Done():
			return errors.Join(ErrWaitPending, ctx.Err())
		}
	}
	return o.pair.JoinChildren(ctx)
}

func (o *LaunchOwner) waitStartedChild(ctx context.Context, side Side) (bool, error) {
	if ctx == nil {
		return false, ErrState
	}
	o.mu.Lock()
	c := &o.children[side]
	started := c.process != nil
	done := c.done
	o.mu.Unlock()
	if !started {
		return false, nil
	}
	select {
	case <-done:
		o.mu.Lock()
		err := c.waitErr
		o.mu.Unlock()
		return true, err
	case <-ctx.Done():
		return true, errors.Join(ErrWaitPending, ctx.Err())
	}
}

// ManagerProducerWait observes only the already-installed producer waiter. The
// ordinary Node Manager must never call Cmd.Wait a second time. Native failure
// is deliberately absent from this producer's actual Wait result.
func (o *LaunchOwner) ManagerProducerWait(ctx context.Context) error {
	if o == nil {
		return ErrState
	}
	started, err := o.waitStartedChild(ctx, Producer)
	if !started && err == nil {
		return ErrState
	}
	return err
}
func (o *LaunchOwner) NativeWait(ctx context.Context) error {
	if o == nil {
		return ErrState
	}
	started, err := o.waitStartedChild(ctx, Client)
	if !started && err == nil {
		return ErrState
	}
	return err
}

// ProducerWait is the Node Manager's same-waiter spelling; no second Wait runs.
func (o *LaunchOwner) ProducerWait(ctx context.Context) error { return o.ManagerProducerWait(ctx) }

// ExpectProducerStop is called by the Node Manager before its original
// Interrupt/grace operation. It seals this channel and Native host only; it
// neither kills the producer nor reclassifies an already-observed exit.
func (o *LaunchOwner) ExpectProducerStop() {
	if o == nil {
		return
	}
	o.mu.Lock()
	if !o.children[Producer].waitComplete {
		o.expectedProducerStop = true
	}
	o.mu.Unlock()
	if o.HasSourceBroker() {
		o.sourceBroker.control.request(o)
		return
	}
	o.requestChannelStop(nil)
}

// ProducerRunning checks the actual held producer's independent OS identity,
// then fences its original waiter again. Cached status alone is not liveness.
func (o *LaunchOwner) ProducerRunning(ctx context.Context) (bool, error) {
	if o == nil || ctx == nil {
		return false, ErrState
	}
	o.mu.Lock()
	c := &o.children[Producer]
	identity := c.identity
	if c.process == nil || c.waitComplete {
		o.mu.Unlock()
		return false, nil
	}
	if identity.PID == 0 {
		o.mu.Unlock()
		return false, ErrIdentity
	}
	o.mu.Unlock()
	if err := localipc.CheckProcessIdentity(ctx, identity); err != nil {
		return false, errors.Join(ErrIdentity, err)
	}
	o.mu.Lock()
	defer o.mu.Unlock()
	return !c.waitComplete && c.identity == identity, nil
}

// CloseChannel closes only this borrowed channel and its Native host. The
// producer stays held/running until the Node Manager explicitly calls Stop.
func (o *LaunchOwner) CloseChannel(ctx context.Context) error {
	if o == nil {
		return nil
	}
	if ctx == nil {
		return ErrState
	}
	o.requestChannelStop(nil)
	_, nativeErr := o.waitStartedChild(ctx, Client)
	return o.withoutExpectedExit(errors.Join(nativeErr, o.pair.CloseLocal(ctx), o.sourceParentPair.CloseLocal(ctx), o.brokerClose(ctx)))
}

// Intentional stop exit errors remain exact LastExit DATA. Remove ONLY those
// same Wait objects from a physical cleanup return, never custody/identity,
// transport errors or a prior channel first cause.
func (o *LaunchOwner) withoutExpectedExit(err error) error {
	o.mu.Lock()
	var expected []error
	if o.nativeStopExpected && o.children[Client].waitErr != nil {
		expected = append(expected, o.children[Client].waitErr)
	}
	if o.expectedProducerStop && o.children[Producer].waitErr != nil {
		expected = append(expected, o.children[Producer].waitErr)
	}
	o.mu.Unlock()
	var trim func(error) error
	trim = func(e error) error {
		if e == nil {
			return nil
		}
		for _, x := range expected {
			if e == x {
				return nil
			}
		}
		if joined, ok := e.(interface{ Unwrap() []error }); ok {
			var kept []error
			for _, part := range joined.Unwrap() {
				kept = append(kept, trim(part))
			}
			return errors.Join(kept...)
		}
		return e
	}
	return trim(err)
}

// Stop seals this launch permanently, stops only its held Process objects,
// joins actual sole Wait callbacks and closes only its original local channel.
// Timeout leaves the same owner and outstanding Wait debt; it cannot be reset.
func (o *LaunchOwner) Stop(ctx context.Context) error {
	if o == nil {
		return nil
	}
	if ctx == nil {
		return ErrState
	}
	var brokerErr error
	if o.HasSourceBroker() {
		_, brokerErr = o.DrainFreshScopesBeforeNodeClose(ctx)
	}
	var accountErr error
	if o.accountEngine != nil {
		o.requestChannelStop(nil)
		drain, err := o.DrainAccountBeforeNodeClose(ctx)
		accountErr = err
		if (!drain.LocalUsersDrained || !drain.LocalComplete) && !o.HasSourceBroker() {
			return errors.Join(err, accountengine.ErrBusy)
		}
	}
	o.requestStop(nil)
	o.mu.Lock()
	active := o.attempted && !o.finished
	done := o.startDone
	o.mu.Unlock()
	if active {
		select {
		case <-done:
		case <-ctx.Done():
			return errors.Join(ErrWaitPending, ctx.Err())
		}
	}
	joined := o.joinChildren(ctx)
	closed := errors.Join(o.pair.CloseLocal(ctx), o.sourceParentPair.CloseLocal(ctx), o.brokerClose(ctx))
	o.mu.Lock()
	first := o.firstErr
	o.mu.Unlock()
	return errors.Join(first, brokerErr, accountErr, joined, o.withoutExpectedExit(closed))
}
func (o *LaunchOwner) Close(ctx context.Context) error { return o.Stop(ctx) }

// Join does not signal a child. Only this same owner's actual cmd.Wait can
// release child debt. A deadline is never interpreted as remote completion.
func (o *LaunchOwner) Join(ctx context.Context) error {
	if o == nil {
		return nil
	}
	if ctx == nil {
		return ErrState
	}
	o.mu.Lock()
	active := o.attempted && !o.finished
	done := o.startDone
	o.mu.Unlock()
	if active {
		select {
		case <-done:
		case <-ctx.Done():
			return errors.Join(ErrWaitPending, ctx.Err())
		}
	}
	return o.joinChildren(ctx)
}
func (o *LaunchOwner) Status() LaunchStatus {
	out := LaunchStatus{}
	if o == nil {
		return out
	}
	o.mu.Lock()
	defer o.mu.Unlock()
	out.Attempted = o.attempted
	out.StartComplete = o.finished
	out.Stopping = o.stopping
	out.BootstrapSent = o.bootstrapSent
	out.ChannelClosed = o.channelClosed
	out.CoreWaitComplete = o.children[Producer].waitComplete
	out.NativeWaitComplete = o.children[Client].waitComplete
	out.ParentCreator = o.parent
	out.CoreChild = o.children[0].identity
	out.NativeChild = o.children[1].identity
	out.CoreInheritedFD = o.children[0].inherited.FD()
	out.NativeInheritedFD = o.children[1].inherited.FD()
	if o.firstErr != nil {
		out.FirstError = o.firstErr.Error()
	}
	out.Transport = o.pair.Status()
	out.Generation = o.generation
	out.AccountEngineConfigured = o.accountEngine != nil
	out.AccountLocalDrain = o.accountDrain
	if o.sourceParentPair != nil {
		status := o.sourceParentPair.Status()
		out.SourceParent = &status
	}
	if o.sourceBroker != nil {
		status := o.sourceBroker.pair.Status()
		out.SourceBroker = &status
		d := o.sourceBroker.control.snapshotLocked(o)
		out.BrokerDrain = &d
	}
	out.ExpectedProducerStop = o.expectedProducerStop
	out.UnexpectedProducerExit = o.unexpectedProducerExit
	if o.channelFirstErr != nil {
		out.ChannelFirstError = o.channelFirstErr.Error()
	}
	if o.children[Producer].waitErr != nil {
		out.ProducerExitError = o.children[Producer].waitErr.Error()
	}
	if o.children[Client].waitErr != nil {
		out.NativeExitError = o.children[Client].waitErr.Error()
	}
	return out
}
