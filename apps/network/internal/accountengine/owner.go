// Package accountengine owns the independently inherited account-engine port.
// It contains no account proof codec, Root/Source factory, string registry or
// Application constructor. Only normal launcher code supplies original Cmds.
package accountengine

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"sync"

	"github.com/JiahaoAlbus/YNX-Chain/apps/network/localipc"
)

const Purpose = "wallet-mobile-committed-account-proof-v1"

var (
	ErrState           = errors.New("ACCOUNT_ENGINE_ORIGINAL_OWNER_STATE")
	ErrIdentity        = errors.New("ACCOUNT_ENGINE_HELD_PROCESS_CHANGED")
	ErrCustody         = errors.New("ACCOUNT_ENGINE_ORIGINAL_ENDPOINT_CHANGED")
	ErrRetired         = errors.New("ACCOUNT_ENGINE_PORT_RETIRED")
	ErrBusy            = errors.New("ACCOUNT_ENGINE_LOCAL_LEASE_PENDING")
	ErrWireNotSupplied = errors.New("ACCOUNT_ENGINE_PROOF_WIRE_NOT_SUPPLIED")
)

// Inheritance is normal-host metadata, not a caller FD selector or proof grant.
type Inheritance struct{ descriptor int }

func (i Inheritance) FD() int         { return i.descriptor }
func (i Inheritance) Purpose() string { return Purpose }

type child struct {
	command         *exec.Cmd
	image           imagePin
	spec            commandPin
	process         *os.Process
	identity        localipc.ProcessIdentity
	inherited       Inheritance
	started, waited bool
	waitErr         error
}
type endpoint struct {
	fd     int
	stamp  socketStamp
	file   *os.File
	closed bool
}

// EngineOwner never Starts, kills or Waits a child. The original launcher owns
// those operations. It must notify Started/NodeWaited on this SAME Cmd handle.
// A pointer/copy of EngineOwner cannot select another Node or account.
type EngineOwner struct {
	mu                      sync.Mutex
	creator                 localipc.ProcessIdentity
	core, host              child
	ends                    [2]endpoint
	sealed, retired, closed bool
	port                    *Port
	leases                  map[*Lease]struct{}
	joined                  chan struct{}
	joinOnce                sync.Once
	first                   error
}

// Port has no public constructor, engineReference input, ReadProof, raw stream,
// FD adopter or setter. It is minted only after this original Core child's
// actual PID/UID/start/image were independently observed. It proves custody
// only; Auth's original opaque EngineSource still supplies selected authority.
type Port struct{ owner *EngineOwner }

type PortData struct {
	Purpose                                            string
	Creator, Node, NativeHost                          localipc.ProcessIdentity
	NodeFD, NativeHostFD                               int
	NativeHostStarted                                  bool
	Retired, LocalClosed                               bool
	ReadProofAvailable, RootAdmission, SourceAdmission bool
}
type Drain struct {
	LocalUsersDrained      bool
	LocalComplete          bool
	RemoteCompletionKnown  bool
	RemotePhysicalComplete bool
}

// BootstrapData is a read-only projection of an already held, live original
// child's endpoint. Only the original launch bootstrap producer consumes it.
// It cannot adopt a descriptor or select a process/account.
type BootstrapData struct {
	Descriptor    int
	Device, Inode uint64
	Purpose       string
}

// CheckOriginalCommands transfers nothing. A composing original launcher uses
// it before acquiring any account-owner cleanup responsibility. In particular,
// a foreign owner must not be sealed/closed on this constructor's failure.
func (o *EngineOwner) CheckOriginalCommands(ctx context.Context, coreCmd, nativeCmd *exec.Cmd) error {
	if o == nil || ctx == nil {
		return ErrState
	}
	o.mu.Lock()
	defer o.mu.Unlock()
	if err := ctx.Err(); err != nil {
		return err
	}
	if o.sealed || o.retired || o.closed || coreCmd == nil || nativeCmd == nil || o.core.command != coreCmd || o.host.command != nativeCmd {
		return ErrState
	}
	for side, c := range []*child{&o.core, &o.host} {
		if c.started || c.command.Process != nil || c.command.ProcessState != nil {
			return ErrState
		}
		i := c.inherited.FD() - 3
		if i < 0 || i >= len(c.command.ExtraFiles) || c.command.ExtraFiles[i] != o.ends[side].file {
			return ErrCustody
		}
		if err := o.checkEndpoint(ctx, side); err != nil {
			return err
		}
	}
	return nil
}

func (o *EngineOwner) BootstrapEndpoint(ctx context.Context, originalCmd *exec.Cmd) (BootstrapData, error) {
	if o == nil || ctx == nil {
		return BootstrapData{}, ErrState
	}
	o.mu.Lock()
	defer o.mu.Unlock()
	c, side := o.find(originalCmd)
	if c == nil || !o.sealed || o.retired || o.closed || !c.started || c.waited || c.process == nil || c.command.Process != c.process || c.identity.PID != int32(c.process.Pid) {
		return BootstrapData{}, ErrState
	}
	for _, held := range []*child{&o.core, &o.host} {
		if !held.started || held.waited || held.process == nil || held.command.Process != held.process || held.identity.PID != int32(held.process.Pid) {
			return BootstrapData{}, ErrState
		}
		if err := localipc.CheckProcessIdentity(ctx, held.identity); err != nil {
			o.latch(err)
			o.retireLocked()
			return BootstrapData{}, errors.Join(ErrIdentity, err)
		}
	}
	if err := o.checkEndpoint(ctx, side); err != nil {
		o.latch(err)
		o.retireLocked()
		return BootstrapData{}, err
	}
	e := o.ends[side]
	return BootstrapData{Descriptor: c.inherited.FD(), Device: e.stamp.device, Inode: e.stamp.inode, Purpose: Purpose}, nil
}

// Prepare appends exactly one independent account-purpose endpoint to the
// original, unstarted Node command. No account wire bytes are written. Errors
// after pair acquisition return the partial owner for same-owner Close.
func Prepare(ctx context.Context, originalCoreCmd *exec.Cmd, independentImageSHA256 string) (*EngineOwner, error) {
	if ctx == nil || originalCoreCmd == nil {
		return nil, ErrState
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	image, err := captureImage(ctx, originalCoreCmd.Path, independentImageSHA256, nil)
	if err != nil {
		return nil, err
	}
	if _, err = freezeCommand(originalCoreCmd); err != nil {
		return nil, err
	}
	fds, stamps, err := createPair()
	if err != nil {
		return nil, err
	}
	o := &EngineOwner{ends: [2]endpoint{{fd: fds[0], stamp: stamps[0]}, {fd: fds[1], stamp: stamps[1]}}, joined: make(chan struct{}), leases: make(map[*Lease]struct{})}
	o.creator, err = localipc.ObserveProcessIdentity(ctx, int32(os.Getpid()))
	if err != nil {
		o.first = err
		return o, err
	}
	o.core = child{command: originalCoreCmd, image: image}
	o.attach(&o.core, 0)
	return o, nil
}
func (o *EngineOwner) attach(c *child, side int) {
	e := &o.ends[side]
	e.file = os.NewFile(uintptr(e.fd), "private-account-engine-inheritance")
	c.inherited = Inheritance{3 + len(c.command.ExtraFiles)}
	c.command.ExtraFiles = append(c.command.ExtraFiles, e.file)
}
func (o *EngineOwner) latch(err error) {
	if o.first == nil && err != nil {
		o.first = err
	}
}
func (o *EngineOwner) CoreInheritance() Inheritance {
	if o == nil {
		return Inheritance{}
	}
	o.mu.Lock()
	defer o.mu.Unlock()
	return o.core.inherited
}

// AttachNativeHost is a normal pre-Start launch hook, not a raw FD setter. The
// independent client endpoint is inherited ONLY by this exact original Cmd.
func (o *EngineOwner) AttachNativeHost(ctx context.Context, originalUnstartedCmd *exec.Cmd, independentImageSHA256 string) (Inheritance, error) {
	if o == nil || ctx == nil || originalUnstartedCmd == nil {
		return Inheritance{}, ErrState
	}
	o.mu.Lock()
	defer o.mu.Unlock()
	if o.retired || o.closed || o.sealed || o.host.command != nil || originalUnstartedCmd == o.core.command {
		return Inheritance{}, ErrState
	}
	image, err := captureImage(ctx, originalUnstartedCmd.Path, independentImageSHA256, nil)
	if err != nil {
		return Inheritance{}, err
	}
	if _, err = freezeCommand(originalUnstartedCmd); err != nil {
		return Inheritance{}, err
	}
	if err = o.checkEndpoint(ctx, 1); err != nil {
		o.latch(err)
		return Inheritance{}, err
	}
	o.host = child{command: originalUnstartedCmd, image: image}
	o.attach(&o.host, 1)
	return o.host.inherited, nil
}

// Seal runs AFTER every original private launch port (including Current4) was
// independently appended, but BEFORE either Cmd.Start. It freezes the complete
// original command, inherited positions and both account endpoint identities.
func (o *EngineOwner) Seal(ctx context.Context) error {
	if o == nil || ctx == nil {
		return ErrState
	}
	o.mu.Lock()
	defer o.mu.Unlock()
	if o.sealed || o.retired || o.closed || o.core.command == nil || o.host.command == nil {
		return ErrState
	}
	for side, c := range []*child{&o.core, &o.host} {
		if err := o.checkEndpoint(ctx, side); err != nil {
			o.latch(err)
			return err
		}
		spec, err := freezeCommand(c.command)
		if err != nil {
			return err
		}
		if c.inherited.descriptor < 3 || c.inherited.descriptor-3 >= len(spec.extra) || spec.extra[c.inherited.descriptor-3] != o.ends[side].file {
			return ErrCustody
		}
		for i, file := range spec.extra {
			stamp, err := socketIdentity(file)
			if err != nil {
				continue
			}
			for end := range o.ends {
				if stamp == o.ends[end].stamp && (end != side || i != c.inherited.descriptor-3 || file != o.ends[side].file) {
					return ErrCustody
				}
			}
		}
		c.spec = spec
	}
	if err := localipc.CheckProcessIdentity(ctx, o.creator); err != nil {
		return errors.Join(ErrIdentity, err)
	}
	o.sealed = true
	return nil
}
func (o *EngineOwner) find(cmd *exec.Cmd) (*child, int) {
	if o.core.command == cmd {
		return &o.core, 0
	}
	if o.host.command == cmd {
		return &o.host, 1
	}
	return nil, -1
}
func (o *EngineOwner) BeforeStart(ctx context.Context, originalCmd *exec.Cmd) error {
	if o == nil || ctx == nil {
		return ErrState
	}
	o.mu.Lock()
	defer o.mu.Unlock()
	c, side := o.find(originalCmd)
	if c == nil || !o.sealed || o.retired || o.closed || c.started || originalCmd.Process != nil || originalCmd.ProcessState != nil {
		return ErrState
	}
	if err := c.spec.check(originalCmd); err != nil {
		return err
	}
	if err := o.checkEndpoint(ctx, side); err != nil {
		return err
	}
	_, err := captureImage(ctx, c.image.path, c.image.sha, &c.image)
	return err
}
func (o *EngineOwner) observeStarted(ctx context.Context, c *child) error {
	if c == nil || c.command == nil || c.process == nil || c.command.Process != c.process || !c.started {
		return ErrState
	}
	if c.process.Pid == os.Getpid() {
		return ErrIdentity
	}
	id, err := localipc.ObserveProcessIdentity(ctx, int32(c.process.Pid))
	if err != nil {
		return errors.Join(ErrIdentity, err)
	}
	if id.UID != o.creator.UID || id.ImagePath != c.image.path || id.ImageSHA256 != c.image.sha {
		return ErrIdentity
	}
	if _, err = captureImage(ctx, c.image.path, c.image.sha, &c.image); err != nil {
		return err
	}
	c.identity = id
	return localipc.CheckProcessIdentity(ctx, id)
}
func (o *EngineOwner) Started(ctx context.Context, originalCoreCmd *exec.Cmd) (*Port, error) {
	if o == nil {
		return nil, ErrState
	}
	o.mu.Lock()
	defer o.mu.Unlock()
	if err := o.adoptStarted(originalCoreCmd, &o.core); err != nil {
		return nil, err
	}
	if ctx == nil || !o.sealed || o.retired || o.closed || o.port != nil {
		return nil, ErrState
	}
	if err := o.observeStarted(ctx, &o.core); err != nil {
		o.latch(err)
		return nil, err
	}
	if err := o.checkEndpoint(ctx, 0); err != nil {
		o.latch(err)
		return nil, err
	}
	if err := o.checkEndpoint(ctx, 1); err != nil {
		o.latch(err)
		return nil, err
	}
	o.port = &Port{owner: o}
	return o.port, nil
}
func (o *EngineOwner) NativeStarted(ctx context.Context, originalNativeCmd *exec.Cmd) error {
	if o == nil {
		return ErrState
	}
	o.mu.Lock()
	defer o.mu.Unlock()
	if err := o.adoptStarted(originalNativeCmd, &o.host); err != nil {
		return err
	}
	if ctx == nil || !o.sealed || o.retired || o.closed {
		return ErrState
	}
	if err := o.observeStarted(ctx, &o.host); err != nil {
		o.latch(err)
		return err
	}
	err := o.checkEndpoint(ctx, 1)
	o.latch(err)
	return err
}

// Even retirement/cancellation racing immediately after the original Start
// must not drop its physical process/Wait debt. Adoption is not readiness.
func (o *EngineOwner) adoptStarted(original *exec.Cmd, c *child) error {
	if original == nil || original != c.command || original.Process == nil || c.started {
		return ErrState
	}
	c.process = original.Process
	c.started = true
	return nil
}
func (o *EngineOwner) waited(original *exec.Cmd, c *child, waitErr error) error {
	if original == nil || c.command != original || !c.started || c.process == nil || original.Process != c.process || original.ProcessState == nil || original.ProcessState.Pid() != c.process.Pid {
		return ErrState
	}
	if c.waited {
		return ErrState
	}
	c.waited = true
	c.waitErr = waitErr
	o.latch(waitErr)
	o.retireLocked()
	return nil
}
func (o *EngineOwner) NodeWaited(original *exec.Cmd, waitErr error) error {
	if o == nil {
		return ErrState
	}
	o.mu.Lock()
	defer o.mu.Unlock()
	return o.waited(original, &o.core, waitErr)
}
func (o *EngineOwner) NativeWaited(original *exec.Cmd, waitErr error) error {
	if o == nil {
		return ErrState
	}
	o.mu.Lock()
	defer o.mu.Unlock()
	return o.waited(original, &o.host, waitErr)
}

func (o *EngineOwner) checkEndpoint(ctx context.Context, side int) error {
	e := o.ends[side]
	if e.closed || e.fd < 0 || e.file != nil && e.file.Fd() != uintptr(e.fd) {
		return ErrCustody
	}
	stamp, err := inspectSocket(e.fd)
	if err != nil || stamp != e.stamp {
		return ErrCustody
	}
	uid, pid, err := kernelPeer(e.fd)
	if err != nil || uid != o.creator.UID {
		return ErrCustody
	}
	if pid != o.creator.PID {
		// Darwin may update inherited socket credentials after the actual peer
		// starts reading. Only this exact opposite held child is an alternative
		// to the original creator, never an arbitrary same-user PID.
		peer := &o.host
		if side == 1 {
			peer = &o.core
		}
		if !peer.started || peer.waited || peer.process == nil || peer.command.Process != peer.process || peer.identity.PID != pid || int32(peer.process.Pid) != pid || peer.identity.UID != uid {
			return ErrCustody
		}
		if err := localipc.CheckProcessIdentity(ctx, peer.identity); err != nil {
			return errors.Join(ErrCustody, ErrIdentity, err)
		}
	}
	return nil
}
func (p *Port) CurrentData(ctx context.Context) (PortData, error) {
	var out PortData
	if p == nil || p.owner == nil || ctx == nil {
		return out, ErrState
	}
	o := p.owner
	o.mu.Lock()
	defer o.mu.Unlock()
	if o.port != p || !o.sealed || o.retired || o.closed || o.core.waited || o.core.identity.PID == 0 {
		return out, ErrRetired
	}
	if o.core.process == nil || o.core.identity.PID != int32(o.core.process.Pid) || o.core.command.Process != o.core.process {
		o.latch(ErrIdentity)
		o.retireLocked()
		return out, ErrIdentity
	}
	for side := range o.ends {
		if err := o.checkEndpoint(ctx, side); err != nil {
			o.latch(err)
			o.retireLocked()
			return out, err
		}
	}
	if err := localipc.CheckProcessIdentity(ctx, o.core.identity); err != nil {
		o.latch(err)
		o.retireLocked()
		return out, errors.Join(ErrIdentity, err)
	}
	if o.host.started {
		if o.host.process == nil || o.host.identity.PID != int32(o.host.process.Pid) || o.host.command.Process != o.host.process {
			o.latch(ErrIdentity)
			o.retireLocked()
			return out, ErrIdentity
		}
		if o.host.waited {
			return out, ErrRetired
		}
		if err := localipc.CheckProcessIdentity(ctx, o.host.identity); err != nil {
			o.latch(err)
			o.retireLocked()
			return out, errors.Join(ErrIdentity, err)
		}
	}
	return PortData{Purpose: Purpose, Creator: o.creator, Node: o.core.identity, NativeHost: o.host.identity, NodeFD: o.core.inherited.FD(), NativeHostFD: o.host.inherited.FD(), NativeHostStarted: o.host.started}, nil
}

// Lease holds only a normal local callpoint's port lifetime, never a proof,
// raw FD, selected account, currentness grant or expiry extension.
type Lease struct {
	port   *Port
	once   sync.Once
	ctx    context.Context
	cancel context.CancelFunc
}

func (l *Lease) Context() context.Context {
	if l == nil {
		return nil
	}
	return l.ctx
}
func (p *Port) Borrow(ctx context.Context) (*Lease, error) {
	if _, err := p.CurrentData(ctx); err != nil {
		return nil, err
	}
	o := p.owner
	o.mu.Lock()
	defer o.mu.Unlock()
	if o.retired || o.closed || o.port != p {
		return nil, ErrRetired
	}
	held, cancel := context.WithCancel(ctx)
	l := &Lease{port: p, ctx: held, cancel: cancel}
	o.leases[l] = struct{}{}
	return l, nil
}
func (l *Lease) Close() error {
	if l == nil || l.port == nil || l.port.owner == nil {
		return ErrState
	}
	o := l.port.owner
	l.once.Do(func() { o.mu.Lock(); defer o.mu.Unlock(); l.cancel(); delete(o.leases, l); o.finishJoinLocked() })
	return nil
}
func (o *EngineOwner) finishJoinLocked() {
	if o.retired && len(o.leases) == 0 {
		o.joinOnce.Do(func() { close(o.joined) })
	}
}
func (o *EngineOwner) retireLocked() {
	o.retired = true
	for lease := range o.leases {
		lease.cancel()
	}
	o.finishJoinLocked()
}

func (o *EngineOwner) Retire() error {
	if o == nil {
		return ErrState
	}
	o.mu.Lock()
	defer o.mu.Unlock()
	if o.joined == nil || o.leases == nil {
		return ErrState
	}
	o.retireLocked()
	return nil
}
func (p *Port) Retire() error {
	if p == nil || p.owner == nil {
		return ErrState
	}
	o := p.owner
	o.mu.Lock()
	defer o.mu.Unlock()
	if o.port != p {
		return ErrState
	}
	o.retireLocked()
	return nil
}
func (p *Port) Join(ctx context.Context) (Drain, error) {
	if p == nil || p.owner == nil || ctx == nil {
		return Drain{}, ErrState
	}
	o := p.owner
	o.mu.Lock()
	if !o.retired {
		o.mu.Unlock()
		return Drain{}, ErrState
	}
	done := o.joined
	o.mu.Unlock()
	select {
	case <-done:
		o.mu.Lock()
		complete := o.closed
		o.mu.Unlock()
		return Drain{LocalUsersDrained: true, LocalComplete: complete}, nil
	case <-ctx.Done():
		return Drain{}, errors.Join(ErrBusy, ctx.Err())
	}
}
func (p *Port) Close(ctx context.Context) (Drain, error) {
	if err := p.Retire(); err != nil {
		return Drain{}, err
	}
	if _, err := p.Join(ctx); err != nil {
		return Drain{}, err
	}
	return p.owner.Close(ctx)
}

// Close releases OUR endpoint copies only after local borrows drain. It never
// claims remote/account-reader completion, never kills/waits the Node, and is
// not permission to close its stores before the original Native/Core owners
// independently settle their own account proof/Source debt.
func (o *EngineOwner) Close(ctx context.Context) (Drain, error) {
	if o == nil {
		return Drain{LocalUsersDrained: true, LocalComplete: true}, nil
	}
	if ctx == nil {
		return Drain{}, ErrState
	}
	o.mu.Lock()
	if o.joined == nil || o.leases == nil {
		o.mu.Unlock()
		return Drain{}, ErrState
	}
	o.retireLocked()
	done := o.joined
	o.mu.Unlock()
	select {
	case <-done:
	case <-ctx.Done():
		return Drain{}, errors.Join(ErrBusy, ctx.Err())
	}
	o.mu.Lock()
	defer o.mu.Unlock()
	if o.closed {
		return Drain{LocalUsersDrained: true, LocalComplete: true}, o.first
	}
	var err error
	for i := range o.ends {
		e := &o.ends[i]
		if e.closed {
			continue
		}
		if x := closeEndpoint(e); x != nil {
			err = errors.Join(err, x)
			o.latch(x)
		}
	}
	complete := o.ends[0].closed && o.ends[1].closed
	o.closed = complete
	return Drain{LocalUsersDrained: true, LocalComplete: complete}, errors.Join(o.first, err)
}
func (o *EngineOwner) DrainBeforeNodeClose(ctx context.Context) (Drain, error) { return o.Close(ctx) }
