//go:build linux || darwin

package securelink

import (
	"context"
	"errors"
	"io"
	"net"
	"os"
	"os/exec"
	"regexp"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"testing"
	"time"

	"golang.org/x/sys/unix"
)

var errPublicPairFixture = errors.New("PUBLIC injected control pair failure")

// Start the helper before its fault can quarantine ForkLock. A permanent
// UNKNOWN must never poison the main test process or an existing service.
func authorityPairIsolated(t *testing.T) bool {
	t.Helper()
	const key = "YNX_LINK_PAIR_ISOLATED_TEST"
	if os.Getenv(key) == t.Name() {
		return false
	}
	binary, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	parts := strings.Split(t.Name(), "/")
	for i := range parts {
		parts[i] = "^" + regexp.QuoteMeta(parts[i]) + "$"
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, binary, "-test.run="+strings.Join(parts, "/"), "-test.v", "-test.timeout=8s")
	for _, entry := range os.Environ() {
		if !strings.HasPrefix(entry, key+"=") {
			cmd.Env = append(cmd.Env, entry)
		}
	}
	cmd.Env = append(cmd.Env, key+"="+t.Name())
	cmd.WaitDelay = time.Second
	output, err := cmd.CombinedOutput()
	if err != nil || cmd.ProcessState == nil || !cmd.ProcessState.Success() {
		t.Fatalf("isolated original control failed (timeout=%v): %v\n%s", ctx.Err(), err, output)
	}
	t.Logf("isolated child pid=%d exited zero; original output:\n%s", cmd.ProcessState.Pid(), output)
	return true
}

func TestAuthorityControlPairOwnedOriginalSocket(t *testing.T) {
	if authorityPairIsolated(t) {
		return
	}
	owner := newAuthorityControlPairOwner()
	control, node, err := owner.open()
	if err != nil || control == nil || node == nil {
		t.Fatalf("original pair: control=%v node=%v err=%v", control, node, err)
	}
	t.Cleanup(func() { _ = control.Close(); _ = node.Close() })
	status := owner.status()
	if !status.Started || !status.Returned || !status.Transferred || status.PhysicalComplete || status.FirstError != nil {
		t.Fatalf("transfer witness: %+v", status)
	}
	if _, err := node.Write([]byte{'X'}); err != nil {
		t.Fatal(err)
	}
	var got [1]byte
	if _, err := io.ReadFull(control, got[:]); err != nil || got[0] != 'X' {
		t.Fatalf("same socket pair: %q %v", got, err)
	}
	if _, _, err := owner.open(); !errors.Is(err, ErrDenied) {
		t.Fatalf("owner reopened: %v", err)
	}
}

func TestAuthorityControlPairOwnedPartialCleanup(t *testing.T) {
	for _, mode := range []string{"fileconn-error", "fileconn-partial", "fileconn-typed-nil-error", "fileconn-typed-nil", "first-close-unknown", "first-close-panic", "fileconn-panic", "fileconn-panic-before-cleanup-error", "cloexec-error", "cloexec-panic-before-cleanup-error", "socketpair-partial", "socketpair-unknown", "socketpair-invalid", "socketpair-duplicate"} {
		t.Run(mode, func(t *testing.T) {
			if authorityPairIsolated(t) {
				return
			}
			owner := newAuthorityControlPairOwner()
			ops := originalAuthorityControlPairOps()
			var duplicatePeer *os.File
			var mu sync.Mutex
			calls := make(map[io.Closer]int)
			ops.close = func(c io.Closer) error {
				mu.Lock()
				calls[c]++
				mu.Unlock()
				if file, ok := c.(*os.File); ok && file.Name() == "authority-control-go" && mode == "first-close-panic" {
					panic(errPublicPairFixture)
				}
				err := c.Close()
				if file, ok := c.(*os.File); ok && file.Name() == "authority-control-node" && (mode == "fileconn-panic-before-cleanup-error" || mode == "cloexec-panic-before-cleanup-error") && err == nil {
					return errors.New("later PUBLIC close error")
				}
				if file, ok := c.(*os.File); ok && file.Name() == "authority-control-go" && mode == "first-close-unknown" && err == nil {
					return errPublicPairFixture // real Close completed, reported result is uncertain
				}
				return err
			}
			switch mode {
			case "fileconn-error":
				ops.fileConn = func(*os.File) (net.Conn, error) { return nil, errPublicPairFixture }
			case "fileconn-partial":
				ops.fileConn = func(f *os.File) (net.Conn, error) {
					conn, err := net.FileConn(f)
					if err != nil {
						return conn, err
					}
					return conn, errPublicPairFixture
				}
			case "fileconn-typed-nil-error", "fileconn-typed-nil":
				ops.fileConn = func(*os.File) (net.Conn, error) {
					var c *net.UnixConn
					if mode == "fileconn-typed-nil-error" {
						return c, errPublicPairFixture
					}
					return c, nil
				}
			case "fileconn-panic", "fileconn-panic-before-cleanup-error":
				ops.fileConn = func(*os.File) (net.Conn, error) { panic(errPublicPairFixture) }
			case "cloexec-error":
				ops.cloexec = func(int) error { return errPublicPairFixture }
			case "cloexec-panic-before-cleanup-error":
				ops.cloexec = func(int) error { panic(errPublicPairFixture) }
			case "socketpair-partial":
				original := ops.socketPair
				ops.socketPair = func() (authorityControlPairSocketResult, error) {
					pair, err := original()
					if err != nil {
						return pair, err
					}
					return pair, errPublicPairFixture
				}
			case "socketpair-unknown":
				ops.socketPair = func() (authorityControlPairSocketResult, error) {
					return authorityControlPairSocketResult{}, errPublicPairFixture
				}
			case "socketpair-invalid":
				ops.socketPair = func() (authorityControlPairSocketResult, error) {
					return authorityControlPairSocketResult{fds: [2]int{-1, -1}, visible: [2]bool{true, false}, complete: true}, errPublicPairFixture
				}
			case "socketpair-duplicate":
				original := ops.socketPair
				ops.socketPair = func() (authorityControlPairSocketResult, error) {
					pair, err := original()
					if err != nil {
						return pair, err
					}
					// Keep the other real endpoint as a separately owned PUBLIC
					// fixture peer. The pair recipient sees one original twice.
					peer := os.NewFile(uintptr(pair.fds[1]), "PUBLIC duplicate-result peer")
					duplicatePeer = peer
					t.Cleanup(func() {
						if err := peer.Close(); err != nil {
							t.Errorf("PUBLIC fixture peer close: %v", err)
						}
					})
					pair.fds[1] = pair.fds[0]
					return pair, nil
				}
			}
			control, node, err := owner.openWithOps(ops)
			if control != nil || node != nil || err == nil {
				t.Fatalf("partial was transferred: control=%v node=%v err=%v", control, node, err)
			}
			status := owner.status()
			if status.Transferred || status.FirstError == nil {
				t.Fatalf("lost original failure: %+v", status)
			}
			unknown := mode == "first-close-unknown" || mode == "first-close-panic" || mode == "fileconn-panic" || mode == "fileconn-panic-before-cleanup-error" || mode == "cloexec-panic-before-cleanup-error" || mode == "socketpair-unknown" || mode == "socketpair-invalid" || mode == "fileconn-typed-nil-error" || mode == "fileconn-typed-nil" || mode == "socketpair-duplicate"
			if status.PhysicalComplete == unknown {
				t.Fatalf("incorrect physical outcome: %+v", status)
			}
			if unknown && !errors.Is(err, errAuthorityControlPairUnknown) {
				t.Fatalf("unknown not reported: %v", err)
			}
			if mode == "socketpair-duplicate" && (!errors.Is(err, ErrDenied) || !errors.Is(status.FirstError, ErrDenied)) {
				t.Fatalf("duplicate original was not rejected before transfer: err=%v status=%+v", err, status)
			}
			if mode == "socketpair-duplicate" {
				flags, err := unix.FcntlInt(duplicatePeer.Fd(), unix.F_GETFD, 0)
				if err != nil || flags&unix.FD_CLOEXEC != 0 {
					t.Fatalf("PUBLIC hidden original is not still open without CLOEXEC: flags=%d err=%v", flags, err)
				}
				if syscall.ForkLock.TryRLock() {
					syscall.ForkLock.RUnlock()
					t.Fatal("duplicate hid a non-CLOEXEC original but released ForkLock")
				}
			}
			if mode != "fileconn-typed-nil" && mode != "socketpair-duplicate" && !errors.Is(status.FirstError, errPublicPairFixture) {
				t.Fatalf("first cause changed: %+v", status)
			}
			mu.Lock()
			for _, count := range calls {
				if count != 1 {
					t.Errorf("original closed %d times", count)
				}
			}
			count := len(calls)
			mu.Unlock()
			expect := 2
			if mode == "fileconn-partial" || mode == "first-close-unknown" || mode == "first-close-panic" {
				expect = 3
			}
			if mode == "socketpair-unknown" || mode == "socketpair-invalid" {
				expect = 0
			}
			if mode == "socketpair-duplicate" {
				expect = 1
			}
			if count != expect {
				t.Fatalf("closed %d originals; expected %d", count, expect)
			}
			if _, _, err := owner.openWithOps(ops); !errors.Is(err, ErrDenied) {
				t.Fatalf("reopened original owner: %v", err)
			}
		})
	}
}

func TestAuthorityControlPairOwnedGoexitRetainsFirstObject(t *testing.T) {
	if authorityPairIsolated(t) {
		return
	}
	owner := newAuthorityControlPairOwner()
	ops := originalAuthorityControlPairOps()
	var mu sync.Mutex
	calls := make(map[io.Closer]int)
	ops.close = func(c io.Closer) error {
		mu.Lock()
		calls[c]++
		mu.Unlock()
		if f, ok := c.(*os.File); ok && f.Name() == "authority-control-go" {
			runtime.Goexit() // first physical close has not been observed
		}
		return c.Close()
	}
	done := make(chan struct{})
	go func() { defer close(done); _, _, _ = owner.openWithOps(ops) }()
	<-done
	status := owner.status()
	if status.Returned || status.Transferred || status.PhysicalComplete || !errors.Is(status.FirstError, errAuthorityControlPairUnknown) {
		t.Fatalf("Goexit discarded uncertain original: %+v", status)
	}
	authorityControlPairCustody.Lock()
	_, retained := authorityControlPairCustody.live[owner]
	authorityControlPairCustody.Unlock()
	if !retained {
		t.Fatal("uncertain original not strongly held")
	}
	mu.Lock()
	defer mu.Unlock()
	if len(calls) != 3 {
		t.Fatalf("independent originals not all selected once: %d", len(calls))
	}
	for _, count := range calls {
		if count != 1 {
			t.Fatalf("original selected %d times", count)
		}
	}
}

func TestAuthorityControlPairOwnedGoexitDuringFailureCleanup(t *testing.T) {
	if authorityPairIsolated(t) {
		return
	}
	owner := newAuthorityControlPairOwner()
	ops := originalAuthorityControlPairOps()
	ops.fileConn = func(f *os.File) (net.Conn, error) {
		conn, err := net.FileConn(f)
		if err != nil {
			return conn, err
		}
		return conn, errPublicPairFixture
	}
	var mu sync.Mutex
	calls := make(map[io.Closer]int)
	ops.close = func(c io.Closer) error {
		mu.Lock()
		calls[c]++
		mu.Unlock()
		if _, ok := c.(*net.UnixConn); ok {
			runtime.Goexit()
		}
		return c.Close()
	}
	done := make(chan struct{})
	go func() { defer close(done); _, _, _ = owner.openWithOps(ops) }()
	<-done
	status := owner.status()
	if status.Returned || status.Transferred || status.PhysicalComplete || !errors.Is(status.FirstError, errPublicPairFixture) {
		t.Fatalf("failure cleanup fabricated completion or lost first error: %+v", status)
	}
	mu.Lock()
	defer mu.Unlock()
	if len(calls) != 3 {
		t.Fatalf("known originals were not each selected: %d", len(calls))
	}
	for _, count := range calls {
		if count != 1 {
			t.Fatalf("original selected %d times", count)
		}
	}
}

func TestAuthorityControlPairOwnedBlockedCloseIsNotCompletion(t *testing.T) {
	if authorityPairIsolated(t) {
		return
	}
	owner := newAuthorityControlPairOwner()
	ops := originalAuthorityControlPairOps()
	entered, release := make(chan struct{}), make(chan struct{})
	ops.close = func(c io.Closer) error {
		if f, ok := c.(*os.File); ok && f.Name() == "authority-control-go" {
			close(entered)
			<-release
		}
		return c.Close()
	}
	type result struct {
		control *authorityTransferredControl
		node    *authorityTransferredNode
		err     error
	}
	done := make(chan result, 1)
	go func() { c, n, err := owner.openWithOps(ops); done <- result{c, n, err} }()
	<-entered
	status := owner.status()
	if !status.Started || status.Returned || status.PhysicalComplete || status.Transferred {
		t.Fatalf("blocked close treated as completed: %+v", status)
	}
	if _, _, err := owner.open(); !errors.Is(err, ErrDenied) {
		t.Fatalf("concurrent open: %v", err)
	}
	close(release)
	r := <-done
	if r.err != nil {
		t.Fatal(r.err)
	}
	_ = r.control.Close()
	_ = r.node.Close()
}

func TestAuthorityControlPairOwnedSetupFirstCauseBeforeLaterPanic(t *testing.T) {
	if authorityPairIsolated(t) {
		return
	}
	owner := newAuthorityControlPairOwner()
	ops := originalAuthorityControlPairOps()
	original := ops.socketPair
	ops.socketPair = func() (authorityControlPairSocketResult, error) {
		pair, err := original()
		if err != nil {
			return pair, err
		}
		return pair, errPublicPairFixture
	}
	ops.cloexec = func(int) error { panic(errors.New("later PUBLIC panic")) }
	_, _, err := owner.openWithOps(ops)
	status := owner.status()
	if !errors.Is(err, errPublicPairFixture) || !errors.Is(err, errAuthorityControlPairUnknown) || !errors.Is(status.FirstError, errPublicPairFixture) || status.PhysicalComplete {
		t.Fatalf("setup lost first cause or fabricated completion: err=%v status=%+v", err, status)
	}
}

func TestAuthorityControlPairOwnedFirstCloexecErrorBeforeGoexit(t *testing.T) {
	if authorityPairIsolated(t) {
		return
	}
	owner := newAuthorityControlPairOwner()
	ops := originalAuthorityControlPairOps()
	checks := 0
	ops.cloexec = func(int) error {
		checks++
		if checks == 1 {
			return errPublicPairFixture
		}
		runtime.Goexit()
		return nil
	}
	var mu sync.Mutex
	closes := make(map[io.Closer]int)
	ops.close = func(c io.Closer) error {
		mu.Lock()
		closes[c]++
		mu.Unlock()
		return c.Close()
	}
	done := make(chan struct{})
	go func() { defer close(done); _, _, _ = owner.openWithOps(ops) }()
	<-done
	status := owner.status()
	if status.Returned || status.PhysicalComplete || !errors.Is(status.FirstError, errPublicPairFixture) {
		t.Fatalf("later Goexit hid earlier CLOEXEC failure: %+v", status)
	}
	mu.Lock()
	defer mu.Unlock()
	if len(closes) != 2 {
		t.Fatalf("original socketpair parts not both selected: %d", len(closes))
	}
	for _, count := range closes {
		if count != 1 {
			t.Fatalf("original close was selected %d times", count)
		}
	}
}

func TestAuthorityControlPairOwnedFailedSetupBoundsForkLock(t *testing.T) {
	if authorityPairIsolated(t) {
		return
	}
	owner := newAuthorityControlPairOwner()
	ops := originalAuthorityControlPairOps()
	ops.cloexec = func(int) error { return errPublicPairFixture }
	entered, release, closed := make(chan struct{}), make(chan struct{}), make(chan struct{})
	ops.close = func(c io.Closer) error {
		if f, ok := c.(*os.File); ok && f.Name() == "authority-control-go" {
			close(entered)
			<-release
			err := c.Close()
			close(closed)
			return err
		}
		return c.Close()
	}
	finished := make(chan error, 1)
	go func() { _, _, err := owner.openWithOps(ops); finished <- err }()
	<-entered
	started, acquired := make(chan struct{}), make(chan struct{})
	go func() {
		close(started)
		syscall.ForkLock.RLock()
		syscall.ForkLock.RUnlock()
		close(acquired)
	}()
	<-started
	select {
	case <-acquired:
		close(release)
		t.Fatal("ForkLock released while selected cleanup was still within its budget")
	default:
	}
	select {
	case err := <-finished:
		if !errors.Is(err, errPublicPairFixture) || !errors.Is(err, errAuthorityControlPairUnknown) {
			close(release)
			t.Fatalf("bounded setup lost first cause/UNKNOWN: %v", err)
		}
	case <-time.After(2 * time.Second):
		close(release)
		t.Fatal("failed setup did not return its UNKNOWN observation within the bound")
	}
	select {
	case <-acquired:
		close(release)
		t.Fatal("bounded setup return released ForkLock before the original Close completed")
	case <-time.After(50 * time.Millisecond):
	}
	if owner.status().PhysicalComplete {
		close(release)
		t.Fatal("blocked original close was treated as complete")
	}
	close(release)
	<-closed
	select {
	case <-acquired:
	case <-time.After(time.Second):
		t.Fatal("same original close completed but its ForkLock observer did not release")
	}
	deadline := time.After(time.Second)
	for !owner.status().PhysicalComplete {
		select {
		case <-deadline:
			t.Fatal("original worker did not report its eventual completion")
		default:
			runtime.Gosched()
		}
	}
}

func TestAuthorityControlPairOwnedForkQuarantine(t *testing.T) {
	for _, mode := range []string{"close-error", "close-panic", "close-goexit", "hidden-descriptors"} {
		t.Run(mode, func(t *testing.T) {
			if authorityPairIsolated(t) {
				return
			}
			owner := newAuthorityControlPairOwner()
			ops := originalAuthorityControlPairOps()
			ops.cloexec = func(int) error { return errPublicPairFixture }
			var calls atomic.Int32
			later := errors.New("PUBLIC later original close failure")
			if mode == "hidden-descriptors" {
				original := ops.socketPair
				ops.socketPair = func() (authorityControlPairSocketResult, error) {
					if _, err := original(); err != nil {
						return authorityControlPairSocketResult{}, err
					}
					// Real descriptors exist, but the caller did not receive their
					// identities. Neither the observer nor cleanup may guess them.
					return authorityControlPairSocketResult{}, errPublicPairFixture
				}
			}
			ops.close = func(c io.Closer) error {
				calls.Add(1)
				if f, ok := c.(*os.File); ok && f.Name() == "authority-control-go" {
					switch mode {
					case "close-panic":
						panic(later)
					case "close-goexit":
						runtime.Goexit()
					}
					if err := c.Close(); err != nil {
						return err
					}
					return later // Actual Close succeeded; its reported outcome is still UNKNOWN.
				}
				return c.Close()
			}
			_, _, err := owner.openWithOps(ops)
			if !errors.Is(err, errPublicPairFixture) || !errors.Is(err, errAuthorityControlPairUnknown) || owner.status().PhysicalComplete {
				t.Fatalf("failed setup lost its original cause or UNKNOWN: %v %+v", err, owner.status())
			}
			if syscall.ForkLock.TryRLock() {
				syscall.ForkLock.RUnlock()
				t.Fatal("unsafe originals allowed a Go fork/exec lock acquisition")
			}
			before := calls.Load()
			owner.closePart(&owner.a, ops.close)
			owner.closePart(&owner.b, ops.close)
			if calls.Load() != before || (mode != "hidden-descriptors" && before != 2) || (mode == "hidden-descriptors" && before != 0) {
				t.Fatalf("unknown originals were retried or guessed: before=%d after=%d", before, calls.Load())
			}
			authorityControlPairCustody.Lock()
			_, held := authorityControlPairCustody.live[owner]
			authorityControlPairCustody.Unlock()
			if !held {
				t.Fatal("fork quarantine lost the original UNKNOWN owner")
			}
			// The isolated helper exits with the lock quarantined. No further
			// process is spawned here, and the parent process's lock is untouched.
		})
	}
}

func TestAuthorityControlPairOwnedCloexecProofAllowsFork(t *testing.T) {
	if authorityPairIsolated(t) {
		return
	}
	owner := newAuthorityControlPairOwner()
	ops := originalAuthorityControlPairOps()
	original := ops.socketPair
	ops.socketPair = func() (authorityControlPairSocketResult, error) {
		pair, err := original()
		if err != nil {
			return pair, err
		}
		return pair, errPublicPairFixture
	}
	var calls atomic.Int32
	ops.close = func(c io.Closer) error {
		calls.Add(1)
		if err := c.Close(); err != nil {
			return err
		}
		return errors.New("PUBLIC close observation UNKNOWN despite pre-close CLOEXEC proof")
	}
	_, _, err := owner.openWithOps(ops)
	if !errors.Is(err, errPublicPairFixture) {
		t.Fatal(err)
	}
	deadline := time.After(time.Second)
	for {
		if syscall.ForkLock.TryRLock() {
			syscall.ForkLock.RUnlock()
			break
		}
		select {
		case <-deadline:
			t.Fatal("verified pre-close CLOEXEC did not permit Go fork/exec admission")
		default:
			runtime.Gosched()
		}
	}
	owner.mu.Lock()
	proved := owner.a.cloexecConfirmed && owner.b.cloexecConfirmed
	owner.mu.Unlock()
	if !proved || owner.status().PhysicalComplete {
		t.Fatal("inheritance safety was confused with physical close completion")
	}
	// Both original closes were selected independently even if fork safety was
	// already established. Wait for observations without making another Close.
	deadline = time.After(time.Second)
	for calls.Load() != 2 {
		select {
		case <-deadline:
			t.Fatalf("original cleanup calls=%d", calls.Load())
		default:
			runtime.Gosched()
		}
	}
}
