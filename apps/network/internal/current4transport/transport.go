// Package current4transport owns one private, single-use inherited AF_UNIX
// channel. It is custody/lifetime code, not a Current4 codec, reader, authority
// factory or process launcher. Original owners alone construct/Start/Wait Cmds.
package current4transport

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"sync"

	"github.com/JiahaoAlbus/YNX-Chain/apps/network/localipc"
)

const WireContractSHA256 = "1197965ac26958a39f65b0314c2779f6046bafbe583a9959c78b6a335b460487"

var (
	ErrUnsupported        = errors.New("CURRENT4_TRANSPORT_UNSUPPORTED")
	ErrCustody            = errors.New("CURRENT4_LOCAL_FD_CUSTODY_CHANGED")
	ErrIdentity           = errors.New("CURRENT4_HELD_PROCESS_IDENTITY_MISMATCH")
	ErrCommand            = errors.New("CURRENT4_ORIGINAL_COMMAND_CHANGED_OR_ALREADY_STARTED")
	ErrState              = errors.New("CURRENT4_SINGLE_PAIR_STATE_CONFLICT")
	ErrClosed             = errors.New("CURRENT4_PAIR_SEALED_FOR_CLEANUP")
	ErrNativeEntryMissing = errors.New("CURRENT4_ORIGINAL_NATIVE_ENTRY_NOT_SUPPLIED")
	ErrNativeDebt         = errors.New("CURRENT4_LOCAL_NATIVE_CUSTODY_UNRESOLVED")
	ErrWaitPending        = errors.New("CURRENT4_ORIGINAL_CHILD_WAIT_PENDING")
)

type Side uint8

const (
	Producer Side = iota
	Client
)

func validSide(s Side) bool { return s == Producer || s == Client }

// Inheritance is host-only metadata for the original private child entry. It
// cannot select an endpoint, path, image, argv or read permission from JSON.
type Inheritance struct{ descriptor int }

func (i Inheritance) FD() int { return i.descriptor }

// NativeCustody closes only the same original local FD after joining its local
// users. Released and first error are independent. Neither is a remote owner
// JOIN/CLOSE receipt. Original Auth retains all semantic partial/UNKNOWN debt.
type NativeCustody interface {
	CloseLocal(context.Context) (released bool, err error)
}

// nativeFactory is private. Isolated tests may install it on their own pair.
// It adopts the
// original FD unconditionally once called, returning partial custody BEFORE
// error. A nil result leaves an explicit unrecoverable local transfer debt.
// This is a local fixture seam, never a producing Source/provider/Root grant.
type nativeFactory func(context.Context, int) (NativeCustody, error)

// A real normal entry must be integrated here by its original owner when its
// exact private callee/closure is supplied. There is no setter or callback in
// the normal public factory. Merely binding the current helper is insufficient.
var originalNativeFactory nativeFactory

type childBinding struct {
	command               *exec.Cmd
	image                 imagePin
	spec                  commandSpec
	inherited             int
	process               *os.Process
	identity              localipc.ProcessIdentity
	identityKnown, waited bool
	waitDone              chan struct{}
	waitErr               error
}
type localBinding struct {
	identity                   localipc.ProcessIdentity
	pin                        string
	entered, released, unknown bool
	custody                    NativeCustody
}
type endpoint struct {
	fd    int
	stamp socketStamp
	file  *os.File
	child *childBinding
	local *localBinding
}

func (e *endpoint) checkSocket() error {
	if e.fd < 0 {
		return ErrCustody
	}
	if e.file != nil && e.file.Fd() != uintptr(e.fd) {
		return ErrCustody
	}
	now, err := inspectSocket(e.fd)
	if err != nil || now != e.stamp {
		return ErrCustody
	}
	return nil
}

type Pair struct {
	mu                            sync.Mutex
	ends                          [2]endpoint
	sealed, shutdown, localClosed bool
	controlled                    bool
	factory                       nativeFactory
	adopting                      bool
	adoptDone                     chan struct{}
	closing                       bool
	closeDone                     chan struct{}
	firstErr                      error
}
type Status struct {
	Class                 string
	Sealed                bool
	Shutdown              bool
	LocalClosed           bool
	LocalNativeDebt       bool
	ChildWaitPending      bool
	ChildrenObserved      []localipc.ProcessIdentity
	RemoteCompletionKnown bool
	ProductionAdmission   bool
	WireContractSHA256    string
}

func New(ctx context.Context) (*Pair, error) { return newPair(ctx, false, nil) }
func newPair(ctx context.Context, controlled bool, factory nativeFactory) (*Pair, error) {
	if ctx == nil {
		return nil, ErrState
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	fds, stamps, err := createSocketPair()
	if err != nil {
		return nil, err
	}
	return &Pair{ends: [2]endpoint{{fd: fds[0], stamp: stamps[0]}, {fd: fds[1], stamp: stamps[1]}}, controlled: controlled, factory: factory}, nil
}
func (p *Pair) latch(err error) {
	if err != nil && p.firstErr == nil {
		p.firstErr = err
	}
}
func (p *Pair) AttachChild(ctx context.Context, side Side, cmd *exec.Cmd, independentImageSHA256 string) (Inheritance, error) {
	if p == nil || ctx == nil || !validSide(side) || cmd == nil {
		return Inheritance{}, ErrState
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	e := &p.ends[side]
	if p.sealed || p.shutdown || e.child != nil || e.local != nil {
		return Inheritance{}, ErrState
	}
	if cmd.Process != nil || cmd.ProcessState != nil || cmd.Err != nil {
		return Inheritance{}, ErrCommand
	}
	for i := range p.ends {
		if p.ends[i].child != nil && p.ends[i].child.command == cmd {
			return Inheritance{}, ErrCommand
		}
	}
	image, err := readImage(ctx, cmd.Path, independentImageSHA256, nil)
	if err != nil {
		return Inheritance{}, err
	}
	if stamp, err := inspectSocket(e.fd); err != nil || stamp != e.stamp {
		return Inheritance{}, ErrCustody
	}
	e.file = os.NewFile(uintptr(e.fd), "current4-private-inheritance")
	descriptor := 3 + len(cmd.ExtraFiles)
	cmd.ExtraFiles = append(cmd.ExtraFiles, e.file)
	e.child = &childBinding{command: cmd, image: image, inherited: descriptor, waitDone: make(chan struct{})}
	return Inheritance{descriptor}, nil
}
func (p *Pair) BindLocal(ctx context.Context, side Side, independentSelfImageSHA256 string) error {
	if p == nil || ctx == nil || !validSide(side) {
		return ErrState
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	e := &p.ends[side]
	if p.sealed || p.shutdown || e.child != nil || e.local != nil || p.ends[1-int(side)].local != nil {
		return ErrState
	}
	identity, err := localipc.ObserveProcessIdentity(ctx, int32(os.Getpid()))
	if err != nil || identity.ImageSHA256 != independentSelfImageSHA256 {
		return errors.Join(ErrIdentity, err)
	}
	if stamp, err := inspectSocket(e.fd); err != nil || stamp != e.stamp {
		return ErrCustody
	}
	e.local = &localBinding{identity: identity, pin: independentSelfImageSHA256}
	return nil
}
func (p *Pair) Seal(ctx context.Context) error {
	if p == nil || ctx == nil {
		return ErrState
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.sealed || p.shutdown {
		return ErrState
	}
	for i := range p.ends {
		e := &p.ends[i]
		if e.child == nil && e.local == nil {
			return ErrState
		}
		if e.child != nil {
			c := e.child
			spec, err := freezeCommand(c.command)
			if err != nil {
				return err
			}
			if c.inherited < 3 || c.inherited-3 >= len(spec.extra) || spec.extra[c.inherited-3] != e.file {
				return ErrCommand
			}
			own := 0
			for index, file := range spec.extra {
				info, err := file.Stat()
				if err != nil {
					return ErrCommand
				}
				if info.Mode()&os.ModeSocket == 0 {
					continue
				}
				stamp, err := rawSocketStamp(int(file.Fd()))
				if err != nil {
					return ErrCustody
				}
				for end := range p.ends {
					if stamp != p.ends[end].stamp {
						continue
					}
					if end != i || index != c.inherited-3 || file != e.file {
						return ErrCustody
					}
					own++
				}
			}
			if own != 1 {
				return ErrCustody
			}
			if _, err = readImage(ctx, c.image.path, c.image.sha, &c.image); err != nil {
				return err
			}
			c.spec = spec
		} else if err := localipc.CheckProcessIdentity(ctx, e.local.identity); err != nil {
			return errors.Join(ErrIdentity, err)
		}
	}
	p.sealed = true
	return nil
}
func (p *Pair) findChild(cmd *exec.Cmd) (*endpoint, *childBinding) {
	for i := range p.ends {
		e := &p.ends[i]
		if e.child != nil && e.child.command == cmd {
			return e, e.child
		}
	}
	return nil, nil
}
func (p *Pair) BeforeStart(ctx context.Context, cmd *exec.Cmd) error {
	if p == nil || ctx == nil {
		return ErrState
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	if !p.sealed || p.shutdown {
		return ErrClosed
	}
	e, c := p.findChild(cmd)
	if c == nil || c.process != nil || cmd.Process != nil || cmd.ProcessState != nil {
		return ErrCommand
	}
	if err := c.spec.check(cmd); err != nil {
		return err
	}
	if _, err := readImage(ctx, c.image.path, c.image.sha, &c.image); err != nil {
		return err
	}
	stamp, err := inspectSocket(e.fd)
	if err != nil || stamp != e.stamp || e.file != nil && e.file.Fd() != uintptr(e.fd) {
		return ErrCustody
	}
	return ctx.Err()
}

// Started MUST be called even if its identity observation fails: the original
// owner still owns this exact Process and must stop/reap it and call Waited.
func (p *Pair) Started(ctx context.Context, cmd *exec.Cmd) error {
	if p == nil {
		return ErrState
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	_, c := p.findChild(cmd)
	if c == nil || c.process != nil || cmd.Process == nil {
		return ErrCommand
	}
	c.process = cmd.Process // adopt held process BEFORE any post-Start error
	if ctx == nil {
		p.latch(ErrState)
		return ErrState
	}
	if !p.sealed {
		p.latch(ErrState)
		return ErrState
	}
	if err := ctx.Err(); err != nil {
		p.latch(err)
		return err
	}
	if p.shutdown {
		p.latch(ErrClosed)
		return ErrClosed
	}
	if err := c.spec.check(cmd); err != nil {
		p.latch(err)
		return err
	}
	actual, err := localipc.ObserveProcessIdentity(ctx, int32(c.process.Pid))
	if err != nil || actual.ImageSHA256 != c.image.sha || actual.ImagePath != c.image.path {
		err = errors.Join(ErrIdentity, err)
		p.latch(err)
		return err
	}
	c.identity = actual
	c.identityKnown = true
	return nil
}

// Waited records the sole normal owner's actual Wait. It never calls Wait and
// never turns process exit/EOF into a remote owner physical-completion receipt.
func (p *Pair) Waited(cmd *exec.Cmd, waitErr error) error {
	if p == nil {
		return ErrState
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	e, c := p.findChild(cmd)
	if c == nil || c.process == nil || cmd.Process != c.process || cmd.ProcessState == nil || cmd.ProcessState.Pid() != c.process.Pid {
		return ErrCommand
	}
	if c.waited {
		return ErrState
	}
	// The actual state returned by the owner's sole Wait cannot be converted
	// into success by an accidentally omitted error argument.
	if waitErr == nil && !cmd.ProcessState.Success() {
		waitErr = &exec.ExitError{ProcessState: cmd.ProcessState}
	}
	c.waited = true
	c.waitErr = waitErr
	p.latch(waitErr)
	close(c.waitDone)
	// Parent copies intentionally retain shutdown custody. An actual child exit
	// must wake the peer even while that parent copy remains held for cleanup.
	if e.fd >= 0 {
		err := e.checkSocket()
		if err == nil {
			err = shutdownSocket(e.fd, e.stamp)
		}
		if err != nil {
			p.latch(err)
			return err
		}
	}
	return nil
}
func (p *Pair) checkLocked(ctx context.Context) error {
	if !p.sealed || p.shutdown {
		return ErrClosed
	}
	for i := range p.ends {
		e := &p.ends[i]
		if e.fd >= 0 {
			if err := e.checkSocket(); err != nil {
				return ErrCustody
			}
		}
		if e.child != nil {
			c := e.child
			if c.process == nil || !c.identityKnown || c.waited || c.command.Process != c.process {
				return ErrIdentity
			}
			if err := localipc.CheckProcessIdentity(ctx, c.identity); err != nil {
				return errors.Join(ErrIdentity, err)
			}
		} else if e.local != nil {
			if err := localipc.CheckProcessIdentity(ctx, e.local.identity); err != nil {
				return errors.Join(ErrIdentity, err)
			}
		} else {
			return ErrState
		}
	}
	return ctx.Err()
}
func (p *Pair) Check(ctx context.Context) error {
	if p == nil || ctx == nil {
		return ErrState
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	err := p.checkLocked(ctx)
	if p.sealed && !p.shutdown {
		p.latch(err)
	}
	return err
}

// AdoptLocal transfers the original FD once. Normal entry has no replaceable
// factory; until the original Auth entry exists it denies without transferring.
// This operation grants no permission to CAPTURE/READ: original protected
// principal, Root, peer receipt, registration and current fences are external.
func (p *Pair) AdoptLocal(ctx context.Context, side Side) error {
	if p == nil || ctx == nil || !validSide(side) {
		return ErrState
	}
	p.mu.Lock()
	e := &p.ends[side]
	if e.local == nil || e.local.entered || p.adopting {
		p.mu.Unlock()
		return ErrState
	}
	factory := originalNativeFactory
	if p.controlled {
		factory = p.factory
	}
	if factory == nil {
		p.mu.Unlock()
		return ErrNativeEntryMissing
	}
	if err := p.checkLocked(ctx); err != nil {
		p.latch(err)
		p.mu.Unlock()
		return err
	}
	local := e.local
	fd := e.fd
	e.fd = -1
	local.entered = true
	p.adopting = true
	p.adoptDone = make(chan struct{})
	done := p.adoptDone
	p.mu.Unlock()
	custody, err := factory(ctx, fd) // factory owns original fd even on partial error
	p.mu.Lock()
	local.custody = custody
	local.unknown = custody == nil
	p.adopting = false
	close(done)
	p.latch(err)
	if custody == nil {
		err = errors.Join(err, ErrNativeDebt)
		p.latch(err)
	}
	if !p.shutdown {
		if post := p.checkLocked(ctx); post != nil {
			err = errors.Join(err, post)
			p.latch(post)
		}
	} else {
		err = errors.Join(err, ErrClosed)
	}
	p.mu.Unlock()
	return err
}
func (p *Pair) Shutdown() error {
	if p == nil {
		return nil
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	p.shutdown = true
	var joined error
	for i := range p.ends {
		e := &p.ends[i]
		if e.fd >= 0 {
			err := e.checkSocket()
			if err == nil {
				err = shutdownSocket(e.fd, e.stamp)
			}
			if err != nil {
				joined = errors.Join(joined, err)
				p.latch(err)
			}
		}
	}
	return joined
}

// CloseLocal shuts down original endpoints and local native custody only. It
// neither stops a persistent Node nor Waits it. Root shutdown must separately
// stop the held child through its original owner, Wait once, call Waited and
// JoinChildren. Remote semantic debt stays in actual Auth/Core owners.
func (p *Pair) CloseLocal(ctx context.Context) error {
	if p == nil {
		return nil
	}
	if ctx == nil {
		return ErrState
	}
	shutdownErr := p.Shutdown()
	p.mu.Lock()
	if p.closing {
		done := p.closeDone
		p.mu.Unlock()
		select {
		case <-done:
			return p.CloseLocal(ctx)
		case <-ctx.Done():
			return ctx.Err()
		}
	}
	if p.localClosed {
		err := p.firstErr
		p.mu.Unlock()
		return err
	}
	p.closing = true
	p.closeDone = make(chan struct{})
	closeDone := p.closeDone
	defer func() { p.mu.Lock(); p.closing = false; close(closeDone); p.mu.Unlock() }()
	if p.adopting {
		done := p.adoptDone
		p.mu.Unlock()
		select {
		case <-done:
		case <-ctx.Done():
			return errors.Join(shutdownErr, ctx.Err())
		}
		p.mu.Lock()
	}
	for i := range p.ends {
		e := &p.ends[i]
		l := e.local
		if l == nil || !l.entered || l.released {
			continue
		}
		if l.unknown || l.custody == nil {
			p.mu.Unlock()
			return errors.Join(shutdownErr, ErrNativeDebt)
		}
		custody := l.custody
		p.mu.Unlock()
		released, err := custody.CloseLocal(ctx)
		p.mu.Lock()
		p.latch(err)
		if released {
			l.released = true
		}
		if !released {
			p.mu.Unlock()
			return errors.Join(err, ErrNativeDebt)
		}
	}
	var closeErr error
	for i := range p.ends {
		e := &p.ends[i]
		if e.fd >= 0 {
			err := e.checkSocket()
			if err == nil {
				err = closeSocket(e.fd, e.stamp, e.file)
			}
			if err != nil {
				closeErr = errors.Join(closeErr, err)
				p.latch(err)
				continue
			}
			e.fd = -1
		}
	}
	all := true
	for i := range p.ends {
		if p.ends[i].fd >= 0 {
			all = false
		}
	}
	p.localClosed = all
	err := errors.Join(shutdownErr, closeErr, p.firstErr)
	p.mu.Unlock()
	return err
}

// JoinChildren waits only for actual owner Waited notifications. Calling it
// cannot reap a PID, reset a pair or settle any remote Current4 owner debt.
func (p *Pair) JoinChildren(ctx context.Context) error {
	if p == nil {
		return nil
	}
	if ctx == nil {
		return ErrState
	}
	p.mu.Lock()
	var pending []<-chan struct{}
	for i := range p.ends {
		if c := p.ends[i].child; c != nil {
			if c.process == nil && c.command.Process != nil {
				p.mu.Unlock()
				return ErrCommand
			}
			if c.process != nil && !c.waited {
				pending = append(pending, c.waitDone)
			}
		}
	}
	p.mu.Unlock()
	for _, done := range pending {
		select {
		case <-done:
		case <-ctx.Done():
			return errors.Join(ErrWaitPending, ctx.Err())
		}
	}
	return nil
}
func (p *Pair) Status() Status {
	out := Status{Class: "TRANSPORT_CUSTODY_ONLY", WireContractSHA256: WireContractSHA256}
	if p == nil {
		return out
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.controlled {
		out.Class = "CONTROLLED_TRANSPORT_FIXTURE"
	}
	out.Sealed = p.sealed
	out.Shutdown = p.shutdown
	out.LocalClosed = p.localClosed
	for i := range p.ends {
		e := &p.ends[i]
		if l := e.local; l != nil && l.entered && !l.released {
			out.LocalNativeDebt = true
		}
		if c := e.child; c != nil {
			if c.process != nil && !c.waited {
				out.ChildWaitPending = true
			}
			if c.identityKnown {
				out.ChildrenObserved = append(out.ChildrenObserved, c.identity)
			}
		}
	}
	return out
}
