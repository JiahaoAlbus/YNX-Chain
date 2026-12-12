//go:build linux || darwin

package securelink

import (
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"reflect"
	"sync"
	"syscall"
	"time"

	"golang.org/x/sys/unix"
)

var errAuthorityControlPairUnknown = errors.New("secure link: original control pair outcome unknown")

// A pair is registered before any descriptor can be created. Unconfirmed
// originals stay reachable even if a caller loses its own reference.
var authorityControlPairCustody = struct {
	sync.Mutex
	live map[*authorityControlPairOwner]struct{}
}{live: make(map[*authorityControlPairOwner]struct{})}

type authorityControlPairStatus struct {
	Started, Returned, Transferred, PhysicalComplete bool
	FirstError                                       error
}

type authorityControlPairPart struct {
	object             io.Closer
	selected, returned bool
	cloexecConfirmed   bool // proved while this original was exclusive, before Close
	err                error
}

type authorityControlPairOwner struct {
	mu                                  sync.Mutex
	started, returned                   bool
	transferred                         bool
	fileConnStarted                     bool
	fileConnReturned                    bool
	fileConnUnknown                     bool
	interrupted                         bool
	socketPairUnknown                   bool
	forkDescriptorsKnown                bool
	first                               error
	a, b, c                             authorityControlPairPart
	nodeClose                           func(*os.File) error
	transferredControl, transferredNode *authorityTransferredClose
	controlHandle                       *authorityTransferredControl
	nodeHandle                          *authorityTransferredNode
}

func (o *authorityControlPairOwner) transferredHandles() (control *authorityTransferredControl, node *authorityTransferredNode, ok bool) {
	if o == nil {
		return nil, nil, false
	}
	o.mu.Lock()
	defer o.mu.Unlock()
	return o.controlHandle, o.nodeHandle, o.transferred && o.controlHandle != nil && o.nodeHandle != nil
}

func (o *authorityControlPairOwner) transferredOwners() (control, node *authorityTransferredClose, ok bool) {
	if o == nil {
		return nil, nil, false
	}
	o.mu.Lock()
	defer o.mu.Unlock()
	return o.transferredControl, o.transferredNode, o.transferred && o.transferredControl != nil && o.transferredNode != nil
}

// Select both originals independently. A hung close never causes the other
// original to be retried or incorrectly reported as complete.
func (o *authorityControlPairOwner) retireAndJoinTransferred() error {
	control, node, ok := o.transferredOwners()
	if !ok {
		return errAuthorityControlPairUnknown
	}
	go func() { _ = control.close() }()
	go func() { _ = node.close() }()
	<-control.closeDone()
	<-node.closeDone()
	cs, ns := control.status(), node.status()
	if !cs.Confirmed || !ns.Confirmed {
		return errors.Join(errAuthorityControlPairUnknown, cs.FirstError, ns.FirstError)
	}
	return nil
}

func newAuthorityControlPairOwner() *authorityControlPairOwner {
	return &authorityControlPairOwner{}
}

func (o *authorityControlPairOwner) status() authorityControlPairStatus {
	if o == nil {
		return authorityControlPairStatus{FirstError: ErrDenied}
	}
	o.mu.Lock()
	defer o.mu.Unlock()
	return authorityControlPairStatus{Started: o.started, Returned: o.returned,
		Transferred: o.transferred, PhysicalComplete: o.physicalCompleteLocked(), FirstError: o.first}
}

func (o *authorityControlPairOwner) physicalCompleteLocked() bool {
	if o.transferred || !o.started || !o.returned || o.socketPairUnknown || o.fileConnUnknown || (o.fileConnStarted && !o.fileConnReturned) {
		return false
	}
	for _, p := range []*authorityControlPairPart{&o.a, &o.b, &o.c} {
		if p.object != nil && (!p.selected || !p.returned || p.err != nil) {
			return false
		}
	}
	return true
}

// Keep a non-error panic value privately without formatting its contents.
type authorityControlPairPanic struct{ value any }

func (p *authorityControlPairPanic) Error() string {
	return fmt.Sprintf("secure link: control pair callback panic (%T)", p.value)
}

func (o *authorityControlPairOwner) rememberPanic(value any) {
	if value == nil {
		o.remember(errAuthorityControlPairUnknown)
	} else if err, ok := value.(error); ok {
		o.remember(err)
	} else {
		o.remember(&authorityControlPairPanic{value: value})
	}
}

func (o *authorityControlPairOwner) remember(err error) {
	if err == nil {
		return
	}
	o.mu.Lock()
	if o.first == nil {
		o.first = err
	}
	o.mu.Unlock()
}

// Record callback failure before outer cleanup observes any later failures.
// Goexit continues unwinding, but its original attempt remains UNKNOWN.
func (o *authorityControlPairOwner) callSocketPair(fn func() (authorityControlPairSocketResult, error)) (result authorityControlPairSocketResult, err error, observed bool) {
	defer func() {
		if !observed {
			o.rememberPanic(recover())
			err = errAuthorityControlPairUnknown
		}
	}()
	result, err = fn()
	observed = true
	return
}

func (o *authorityControlPairOwner) callCloexec(fn func(int) error, fd int) (err error) {
	returned := false
	defer func() {
		if !returned {
			o.rememberPanic(recover())
			o.mu.Lock()
			o.socketPairUnknown = true
			o.mu.Unlock()
			err = errAuthorityControlPairUnknown
		}
	}()
	err = fn(fd)
	returned = true
	return
}

func (o *authorityControlPairOwner) callFileConn(fn func(*os.File) (net.Conn, error), file *os.File) (conn net.Conn, err error, observed bool) {
	defer func() {
		if !observed {
			o.rememberPanic(recover())
			err = errAuthorityControlPairUnknown
		}
	}()
	conn, err = fn(file)
	observed = true
	return
}

// closePart selects each original once. A panic, Goexit, or error never causes
// a retry of that original. The caller does not hold the owner/custody locks.
func (o *authorityControlPairOwner) closePart(p *authorityControlPairPart, closeFn func(io.Closer) error) {
	object := o.selectPart(p)
	if object != nil {
		o.closeSelected(p, object, closeFn, true)
	}
}

func (o *authorityControlPairOwner) selectPart(p *authorityControlPairPart) io.Closer {
	o.mu.Lock()
	if o.transferred || p.object == nil || p.selected {
		o.mu.Unlock()
		return nil
	}
	p.selected = true
	object := p.object
	o.mu.Unlock()
	return object
}

func (o *authorityControlPairOwner) closeSelected(p *authorityControlPairPart, object io.Closer, closeFn func(io.Closer) error, sameGoroutine bool) {
	returned := false
	defer func() {
		if !returned {
			value := recover()
			if value == nil && sameGoroutine { // Goexit continues unwinding instead of returning.
				o.mu.Lock()
				o.interrupted = true
				o.mu.Unlock()
			}
			o.rememberPanic(value)
		}
	}()
	err := closeFn(object)
	returned = true
	o.mu.Lock()
	p.returned, p.err = true, err
	if err != nil && o.first == nil {
		o.first = err
	}
	o.mu.Unlock()
}

// Select each known original once. Worker completion is not a successful close:
// panic and Goexit also close done, while returned/err retain the real outcome.
func (o *authorityControlPairOwner) startClosePart(p *authorityControlPairPart, closeFn func(io.Closer) error) <-chan struct{} {
	done := make(chan struct{})
	object := o.selectPart(p)
	if object == nil {
		close(done)
		return done
	}
	go func() {
		defer close(done)
		defer o.releaseIfComplete()
		o.closeSelected(p, object, closeFn, false)
	}()
	return done
}

func (o *authorityControlPairOwner) releaseIfComplete() {
	o.mu.Lock()
	done := o.returned && o.physicalCompleteLocked()
	o.mu.Unlock()
	if done {
		authorityControlPairCustody.Lock()
		delete(authorityControlPairCustody.live, o)
		authorityControlPairCustody.Unlock()
	}
}

func (o *authorityControlPairOwner) forkSafe() bool {
	o.mu.Lock()
	defer o.mu.Unlock()
	if !o.forkDescriptorsKnown {
		return false
	}
	for _, part := range []*authorityControlPairPart{&o.a, &o.b} {
		if part.object != nil && !part.cloexecConfirmed && (!part.returned || part.err != nil) {
			return false
		}
	}
	return true
}

// This sole observer receives the already-held Go ForkLock without an unlock
// gap. It never closes or probes a numeric fd. An error, Goexit, or unobserved
// descriptor can quarantine the lock for process lifetime. That blocks Go
// fork/exec (and lock-taking fd creation); C fork/posix_spawn do not obey this
// Go lock automatically. Neither a timeout nor UNKNOWN permits unlocking it.
func (o *authorityControlPairOwner) observeForkSafety(aDone, bDone <-chan struct{}) {
	for {
		if o.forkSafe() {
			syscall.ForkLock.Unlock()
			return
		}
		if aDone == nil && bDone == nil {
			return // No remaining worker can supply the missing proof. Keep locked.
		}
		select {
		case <-aDone:
			aDone = nil
		case <-bDone:
			bDone = nil
		}
	}
}

// Test-only injection is per-open and never alters another connection.
type authorityControlPairSocketResult struct {
	fds      [2]int
	visible  [2]bool
	complete bool // no additional unobserved descriptor can exist
}

type authorityControlPairOps struct {
	socketPair   func() (authorityControlPairSocketResult, error)
	cloexec      func(int) error
	fileConn     func(*os.File) (net.Conn, error)
	close        func(io.Closer) error
	transferHook func(int)
}

func originalAuthorityControlPairOps() authorityControlPairOps {
	return authorityControlPairOps{
		socketPair: func() (authorityControlPairSocketResult, error) {
			fds, err := unix.Socketpair(unix.AF_UNIX, unix.SOCK_STREAM, 0)
			if err != nil {
				// x/sys returns default zeroes on failure, not fd ownership.
				return authorityControlPairSocketResult{}, err
			}
			return authorityControlPairSocketResult{fds: fds, visible: [2]bool{true, true}, complete: true}, nil
		},
		cloexec: func(fd int) error {
			unix.CloseOnExec(fd)
			flags, err := unix.FcntlInt(uintptr(fd), unix.F_GETFD, 0)
			if err != nil {
				return err
			}
			if flags&unix.FD_CLOEXEC == 0 {
				return ErrDenied
			}
			return nil
		},
		fileConn: net.FileConn,
		close:    func(c io.Closer) error { return c.Close() },
	}
}

func (o *authorityControlPairOwner) open() (*authorityTransferredControl, *authorityTransferredNode, error) {
	return o.openWithOps(originalAuthorityControlPairOps())
}

// openWithOps consumes this owner once. On failure it cleans only observed
// originals, once each. No callback is run while holding the owner lock.
// FileConn that does not return may have an unobservable duplicate; physical
// completion must remain false even if every visible original was closed.
func (o *authorityControlPairOwner) openWithOps(ops authorityControlPairOps) (control *authorityTransferredControl, node *authorityTransferredNode, err error) {
	if o == nil || ops.socketPair == nil || ops.cloexec == nil || ops.fileConn == nil || ops.close == nil {
		return nil, nil, ErrDenied
	}
	o.mu.Lock()
	if o.started {
		o.mu.Unlock()
		return nil, nil, ErrDenied
	}
	o.started = true
	authorityControlPairCustody.Lock()
	authorityControlPairCustody.live[o] = struct{}{}
	authorityControlPairCustody.Unlock()
	o.mu.Unlock()
	returned := false
	defer func() {
		if !returned {
			o.rememberPanic(recover())
			control, node = nil, nil
		}
		o.mu.Lock()
		o.returned = returned && !o.interrupted
		complete, transferred, first := o.physicalCompleteLocked(), o.transferred, o.first
		o.mu.Unlock()
		if complete || transferred {
			authorityControlPairCustody.Lock()
			delete(authorityControlPairCustody.live, o)
			authorityControlPairCustody.Unlock()
		}
		if !returned {
			err = errors.Join(first, errAuthorityControlPairUnknown)
		} else if !transferred && !complete {
			err = errors.Join(first, errAuthorityControlPairUnknown)
		} else if first != nil {
			err = first
		}
	}()
	// Separate defers ensure Goexit in one close does not skip the others.
	defer o.closePart(&o.a, ops.close)
	defer o.closePart(&o.b, ops.close)
	defer o.closePart(&o.c, ops.close)

	// The runtime fork lock covers both creation and confirmed CLOEXEC.
	var files [2]*os.File
	var createErr error
	func() {
		syscall.ForkLock.Lock()
		unlockHere := true
		defer func() {
			if unlockHere {
				syscall.ForkLock.Unlock()
			}
		}()
		setupComplete := false
		defer func() {
			if setupComplete {
				return
			}
			aDone := o.startClosePart(&o.a, ops.close)
			bDone := o.startClosePart(&o.b, ops.close)
			originalA, originalB := aDone, bDone
			timer := time.NewTimer(250 * time.Millisecond)
			defer timer.Stop()
			for aDone != nil || bDone != nil {
				select {
				case <-aDone:
					aDone = nil
				case <-bDone:
					bDone = nil
				case <-timer.C:
					o.remember(errAuthorityControlPairUnknown)
					if o.forkSafe() {
						return
					}
					unlockHere = false
					go o.observeForkSafety(originalA, originalB)
					return
				}
			}
			if !o.forkSafe() {
				o.remember(errAuthorityControlPairUnknown)
				unlockHere = false
				go o.observeForkSafety(originalA, originalB)
			}
		}()
		pair, pairErr, observed := o.callSocketPair(ops.socketPair)
		createErr = pairErr
		if pairErr != nil {
			o.remember(pairErr)
		}
		if pair.visible[0] && pair.visible[1] && pair.fds[0] >= 0 && pair.fds[0] == pair.fds[1] {
			// Adopt this original once, even for a malformed private result.
			// A second os.File would become a second close owner for the same fd.
			pair.visible[1] = false
			// A malformed result cannot prove that another created descriptor
			// was not hidden by the duplicate. Retain the original ForkLock.
			pair.complete = false
			duplicateErr := fmt.Errorf("%w: duplicate socketpair descriptor", ErrDenied)
			o.remember(duplicateErr)
			if createErr == nil {
				createErr = duplicateErr
			}
		}
		if !observed || !pair.complete {
			o.mu.Lock()
			o.socketPairUnknown = true
			o.mu.Unlock()
		}
		o.mu.Lock()
		o.forkDescriptorsKnown = observed && pair.complete
		o.mu.Unlock()
		if pair.visible[0] && pair.fds[0] >= 0 {
			files[0] = os.NewFile(uintptr(pair.fds[0]), "authority-control-go")
		}
		if pair.visible[1] && pair.fds[1] >= 0 {
			files[1] = os.NewFile(uintptr(pair.fds[1]), "authority-control-node")
		}
		o.mu.Lock()
		if files[0] != nil {
			o.a.object = files[0]
		}
		if files[1] != nil {
			o.b.object = files[1]
		}
		o.mu.Unlock()
		for i := range files {
			if pair.visible[i] && files[i] == nil {
				o.mu.Lock()
				o.socketPairUnknown = true
				o.forkDescriptorsKnown = false
				o.mu.Unlock()
				if createErr == nil {
					createErr = fmt.Errorf("%w: socketpair ownership", errAuthorityControlPairUnknown)
					o.remember(createErr)
				}
			}
		}
		for i, file := range files {
			if file != nil {
				if e := o.callCloexec(ops.cloexec, pair.fds[i]); e != nil {
					o.remember(e)
					if createErr == nil {
						createErr = e
					}
				} else {
					o.mu.Lock()
					if i == 0 {
						o.a.cloexecConfirmed = true
					} else {
						o.b.cloexecConfirmed = true
					}
					o.mu.Unlock()
				}
			}
		}
		if createErr == nil && (!pair.complete || files[0] == nil || files[1] == nil) {
			createErr = fmt.Errorf("%w: incomplete socketpair", errAuthorityControlPairUnknown)
			o.remember(createErr)
		}
		setupComplete = createErr == nil
	}()
	if createErr != nil {
		o.remember(createErr)
		returned = true
		return nil, nil, createErr
	}
	o.mu.Lock()
	o.fileConnStarted = true
	o.mu.Unlock()
	c, fileErr, fileObserved := o.callFileConn(ops.fileConn, files[0])
	if !fileObserved {
		returned = true
		return nil, nil, fileErr
	}
	// A typed-nil interface is not an owned connection, and its claimed
	// acquisition outcome cannot witness the absence of an unobserved one.
	invalidConn := false
	if c != nil {
		v := reflect.ValueOf(c)
		switch v.Kind() {
		case reflect.Chan, reflect.Func, reflect.Interface, reflect.Map, reflect.Pointer, reflect.Slice:
			invalidConn = v.IsNil()
		}
	} else if fileErr == nil {
		invalidConn = true
	}
	o.mu.Lock()
	o.fileConnReturned = true
	if invalidConn {
		o.fileConnUnknown = true
	} else if c != nil {
		o.c.object = c
	}
	o.mu.Unlock()
	if invalidConn && fileErr == nil {
		fileErr = errAuthorityControlPairUnknown
	}
	if fileErr != nil {
		o.remember(fileErr)
	}
	o.closePart(&o.a, ops.close)
	o.mu.Lock()
	first := o.first
	o.mu.Unlock()
	if first != nil {
		returned = true
		return nil, nil, first
	}
	u, ok := c.(*net.UnixConn)
	if !ok || u == nil {
		o.remember(ErrDenied)
		returned = true
		return nil, nil, ErrDenied
	}
	controlOwner, e := prepareAuthorityTransferredClose(u, nil)
	if e != nil {
		o.remember(e)
		returned = true
		return nil, nil, e
	}
	var nodeClose func() error
	if o.nodeClose != nil {
		nodeClose = func() error { return o.nodeClose(files[1]) }
	}
	nodeOwner, e := prepareAuthorityTransferredClose(files[1], nodeClose)
	if e != nil {
		o.remember(e)
		returned = true
		return nil, nil, e
	}
	control = &authorityTransferredControl{original: u, owner: controlOwner}
	node = &authorityTransferredNode{original: files[1], owner: nodeOwner}
	// The pair stays the sole selecting owner until both new owners are
	// registered. A failed/panicking partial publication rolls back before the
	// original pair's existing cleanup defers run.
	func() {
		o.mu.Lock()
		authorityTransferredCloseCustody.Lock()
		committed := false
		publishReturned := false
		defer func() {
			value := recover()
			if !publishReturned && o.first == nil {
				if value == nil {
					o.first = errAuthorityControlPairUnknown
				} else if cause, ok := value.(error); ok {
					o.first = cause
				} else {
					o.first = &authorityControlPairPanic{value: value}
				}
			}
			if !committed {
				delete(authorityTransferredCloseCustody.live, controlOwner)
				delete(authorityTransferredCloseCustody.live, nodeOwner)
			}
			authorityTransferredCloseCustody.Unlock()
			o.mu.Unlock()
			if value != nil {
				panic(value)
			}
		}()
		if ops.transferHook != nil {
			ops.transferHook(0)
		}
		authorityTransferredCloseCustody.live[controlOwner] = struct{}{}
		if ops.transferHook != nil {
			ops.transferHook(1)
		}
		authorityTransferredCloseCustody.live[nodeOwner] = struct{}{}
		if ops.transferHook != nil {
			ops.transferHook(2)
		}
		o.transferredControl, o.transferredNode = controlOwner, nodeOwner
		o.controlHandle, o.nodeHandle = control, node
		o.transferred = true
		committed = true
		if ops.transferHook != nil {
			ops.transferHook(3)
		}
		publishReturned = true
	}()
	returned = true
	return control, node, nil
}
