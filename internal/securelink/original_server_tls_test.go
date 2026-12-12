package securelink

import (
	"context"
	"errors"
	"net"
	"runtime"
	"sync"
	"sync/atomic"
	"syscall"
	"testing"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/internal/securelink/native"
)

type publicServerTLSBorrow struct {
	mu                sync.Mutex
	profile           originalServerTLSProfile
	listener          net.Listener
	current           func(context.Context) error
	release           func() (bool, bool, error)
	retires, releases atomic.Int32
}

func (p *publicServerTLSBorrow) originalServerTLSBorrowHeld() bool { return p.releases.Load() == 0 }

func (p *publicServerTLSBorrow) currentOriginalServerTLSCredential(ctx context.Context) error {
	p.mu.Lock()
	f := p.current
	p.mu.Unlock()
	if f != nil {
		return f(ctx)
	}
	return ctx.Err()
}
func (p *publicServerTLSBorrow) setCurrent(f func(context.Context) error) {
	p.mu.Lock()
	p.current = f
	p.mu.Unlock()
}
func (p *publicServerTLSBorrow) originalServerTLSProfile(context.Context) (originalServerTLSProfile, error) {
	return p.profile, nil
}
func (p *publicServerTLSBorrow) retireOriginalServerTLSCredential() {
	p.retires.Add(1)
	if p.listener != nil {
		_ = p.listener.Close()
	}
}
func (p *publicServerTLSBorrow) releaseOriginalServerTLSCredential(context.Context) (bool, bool, error) {
	p.releases.Add(1)
	if p.release != nil {
		return p.release()
	}
	return true, true, nil
}

// PUBLIC transport lifecycle controls only. These private fake borrows are
// neither the concrete Auth normal adapter nor reviewed Root issuance.
func TestOriginalServerTLSZeroAndFirstCloseUnknown(t *testing.T) {
	var zero OriginalServerTLS
	if !errors.Is(zero.Current(context.Background()), ErrDenied) || !errors.Is(zero.CurrentOriginalRequest(nil), ErrDenied) || zero.Lifetime().PhysicalComplete {
		t.Fatal("zero transport capability minted identity")
	}
	a, b := net.Pipe()
	defer a.Close()
	defer b.Close()
	injected := errors.New("PUBLIC first close unknown")
	raw := &publicFirstCloseConn{Conn: a, first: injected}
	p := &publicServerTLSBorrow{}
	ctx, cancel := context.WithCancelCause(context.Background())
	defer cancel(nil)
	s := &originalServerTLSState{ctx: ctx, cancel: cancel, changed: make(chan struct{}), lease: p, borrowed: true, retired: true, connections: make(map[*originalServerTLSConn]struct{})}
	c := &originalServerTLSConn{state: s, httpExited: true}
	c.raw = &originalServerTLSRawConn{Conn: raw, state: s}
	s.connections[c] = struct{}{}
	o := &OriginalServerTLS{state: s}
	if !errors.Is(c.Close(), injected) || !errors.Is(c.Close(), injected) || raw.calls.Load() != 1 {
		t.Fatal("first raw close was replayed or overwritten")
	}
	if !errors.Is(o.Join(context.Background()), injected) || !errors.Is(o.Close(), injected) || !o.Lifetime().CleanupUnknown || o.Lifetime().PhysicalComplete || p.releases.Load() != 0 {
		t.Fatal("unknown accepted socket close released issuer debt")
	}
}

type publicFirstCloseConn struct {
	net.Conn
	first error
	calls atomic.Int32
}

func (c *publicFirstCloseConn) Close() error {
	if c.calls.Add(1) == 1 {
		return c.first
	}
	return net.ErrClosed
}

type publicInterruptedFirstCloseConn struct {
	net.Conn
	mode  string
	first error
	calls atomic.Int32
}

func (c *publicInterruptedFirstCloseConn) SyscallConn() (syscall.RawConn, error) {
	return c.Conn.(syscall.Conn).SyscallConn()
}

func (c *publicInterruptedFirstCloseConn) Close() error {
	c.calls.Add(1)
	// Close the real loopback connection first; the returned fault is an
	// injected observation and must not be treated as physical confirmation.
	if err := c.Conn.Close(); err != nil {
		return err
	}
	switch c.mode {
	case "closed":
		return net.ErrClosed
	case "panic":
		panic(c.first)
	case "goexit":
		runtime.Goexit()
	}
	return c.first
}

func TestOriginalServerTLSInterruptedFirstCloseRetainsOwner(t *testing.T) {
	for _, mode := range []string{"error", "closed", "panic", "goexit"} {
		for _, firstCaller := range []string{"connection", "raw"} {
			t.Run(mode+"/"+firstCaller, func(t *testing.T) {
				listener, err := net.Listen("tcp", "127.0.0.1:0")
				if err != nil {
					t.Fatal(err)
				}
				defer listener.Close()
				client, err := net.DialTimeout("tcp", listener.Addr().String(), time.Second)
				if err != nil {
					t.Fatal(err)
				}
				defer client.Close()
				accepted, err := listener.Accept()
				if err != nil {
					t.Fatal(err)
				}
				first := errors.New("PUBLIC injected first socket close")
				raw := &publicInterruptedFirstCloseConn{Conn: accepted, mode: mode, first: first}
				borrow := &publicServerTLSBorrow{}
				ctx, cancel := context.WithCancelCause(context.Background())
				defer cancel(nil)
				s := &originalServerTLSState{ctx: ctx, cancel: cancel, changed: make(chan struct{}), lease: borrow, borrowed: true, retired: true, serveStarted: true, serveExited: true, connections: make(map[*originalServerTLSConn]struct{})}
				originalServerTLSCustody.Lock()
				originalServerTLSCustody.owners[s] = struct{}{}
				originalServerTLSCustody.Unlock()
				c := &originalServerTLSConn{state: s, httpExited: true}
				c.raw = &originalServerTLSRawConn{Conn: raw, state: s}
				s.connections[c] = struct{}{}
				owner := &OriginalServerTLS{state: s}
				result, done := make(chan error, 1), make(chan struct{})
				go func() {
					defer close(done)
					if firstCaller == "raw" {
						result <- c.raw.Close()
					} else {
						result <- c.Close()
					}
				}()
				<-done
				if mode != "goexit" {
					observed := <-result
					want := first
					if mode == "closed" {
						want = net.ErrClosed
					}
					if !errors.Is(observed, want) {
						t.Fatalf("first close cause lost: %v", observed)
					}
				}
				want := first
				if mode == "closed" {
					want = net.ErrClosed
				} else if mode == "goexit" {
					want = native.ErrTransportCloseUnknown
				}
				if !errors.Is(c.Close(), want) || !errors.Is(c.raw.Close(), want) || raw.calls.Load() != 1 {
					t.Fatalf("original close retried or cause lost: calls=%d", raw.calls.Load())
				}
				if !errors.Is(owner.Join(context.Background()), want) || !errors.Is(owner.Close(), want) || !owner.Lifetime().CleanupUnknown || owner.Lifetime().PhysicalComplete || borrow.releases.Load() != 0 {
					t.Fatalf("unknown first close released owner: %+v", owner.Lifetime())
				}
				cancelled, stop := context.WithCancel(context.Background())
				stop()
				if !errors.Is(owner.Join(cancelled), want) {
					t.Fatal("cancelled join hid original first close failure")
				}
				originalServerTLSCustody.Lock()
				_, retained := originalServerTLSCustody.owners[s]
				originalServerTLSCustody.Unlock()
				if !retained {
					t.Fatal("unknown original owner lost custody")
				}
			})
		}
	}
}

type publicCloseBarrierConn struct {
	net.Conn
	entered, release chan struct{}
	once             sync.Once
}

func (c *publicCloseBarrierConn) Close() error {
	c.once.Do(func() { close(c.entered) })
	<-c.release
	return c.Conn.Close()
}
func TestOriginalServerTLSCloseMustFinishBeforeForget(t *testing.T) {
	a, b := net.Pipe()
	defer a.Close()
	defer b.Close()
	raw := &publicCloseBarrierConn{Conn: a, entered: make(chan struct{}), release: make(chan struct{})}
	var once sync.Once
	unblock := func() { once.Do(func() { close(raw.release) }) }
	defer unblock()
	p := &publicServerTLSBorrow{}
	ctx, cancel := context.WithCancelCause(context.Background())
	defer cancel(nil)
	s := &originalServerTLSState{ctx: ctx, cancel: cancel, changed: make(chan struct{}), lease: p, borrowed: true, retired: true, serveStarted: true, serveExited: true, connections: make(map[*originalServerTLSConn]struct{})}
	c := &originalServerTLSConn{state: s, httpExited: true, calls: 1}
	c.raw = &originalServerTLSRawConn{Conn: raw, state: s}
	s.connections[c] = struct{}{}
	o := &OriginalServerTLS{state: s}
	done := make(chan error, 1)
	go func() { done <- c.Close() }()
	<-raw.entered
	c.end()
	if o.Lifetime().Connections != 1 {
		t.Fatal("hijacked/IO-ended connection forgotten before real close returned")
	}
	cleanup, cancelCleanup := context.WithCancel(context.Background())
	cancelCleanup()
	if !errors.Is(o.Join(cleanup), context.Canceled) || o.Lifetime().PhysicalComplete || p.releases.Load() != 0 {
		t.Fatal("blocked close was counted as physical drain")
	}
	unblock()
	if e := <-done; e != nil {
		t.Fatal(e)
	}
	if e := o.Join(context.Background()); e != nil {
		t.Fatal(e)
	}
	if e := o.Close(); e != nil || !o.Lifetime().PhysicalComplete || p.releases.Load() != 1 {
		t.Fatalf("actual close did not release exactly once: %v", e)
	}
}

// This is a state/Once barrier control, not a claim that the real native
// callback was scheduled at this exact instruction boundary.
func TestOriginalServerTLSCloseCallbackReturnBarrier(t *testing.T) {
	for _, mode := range []string{"direct-completion", "observer-completion"} {
		t.Run(mode, func(t *testing.T) {
			s := &originalServerTLSState{changed: make(chan struct{}), connections: make(map[*originalServerTLSConn]struct{})}
			c := &originalServerTLSConn{state: s, httpExited: true}
			s.connections[c] = struct{}{}
			entered, release, callbackDone := make(chan struct{}), make(chan struct{}), make(chan struct{})
			var releaseOnce sync.Once
			unblock := func() { releaseOnce.Do(func() { close(release) }) }
			defer unblock()
			go func() {
				defer close(callbackDone)
				c.closeOnce.Do(func() {
					c.mu.Lock()
					c.closed = true
					if mode == "direct-completion" {
						c.closeCompleted = true
					}
					c.mu.Unlock()
					close(entered)
					<-release
				})
			}()
			<-entered
			if mode == "observer-completion" {
				c.mu.Lock()
				c.closeCompleted = true
				c.mu.Unlock()
			}
			c.forgetIfDone()
			s.mu.Lock()
			_, retained := s.connections[c]
			s.mu.Unlock()
			if !retained {
				t.Fatal("connection forgotten before the selected close callback returned")
			}
			closeDone := make(chan error, 1)
			go func() { closeDone <- c.Close() }()
			select {
			case <-closeDone:
				t.Fatal("Close passed an unfinished once callback")
			case <-time.After(25 * time.Millisecond):
			}
			unblock()
			<-callbackDone
			if err := <-closeDone; err != nil {
				t.Fatal(err)
			}
			s.mu.Lock()
			_, retained = s.connections[c]
			s.mu.Unlock()
			if retained {
				t.Fatal("finished close callback did not permit removal")
			}
		})
	}
}

// State-only control for the bounded observation wait. Actual native socket
// completion and its first-close outcome are exercised by the OpenSSL test.
func TestOriginalServerTLSClosePendingObservation(t *testing.T) {
	for _, mode := range []string{"completed", "still-pending"} {
		t.Run(mode, func(t *testing.T) {
			s := &originalServerTLSState{changed: make(chan struct{}), connections: make(map[*originalServerTLSConn]struct{})}
			observed := make(chan struct{})
			c := &originalServerTLSConn{state: s, closed: true, httpExited: true, closeErr: native.ErrTransportClosePending, closeObservationDone: observed}
			s.connections[c] = struct{}{}
			c.closeOnce.Do(func() {}) // The selected callback is modeled as returned.
			done := make(chan error, 1)
			go func() { done <- c.Close() }()
			select {
			case <-done:
				t.Fatal("Close returned before the observation opportunity")
			case <-time.After(25 * time.Millisecond):
			}
			if mode == "completed" {
				c.mu.Lock()
				c.closeErr = nil
				c.closeCompleted = true
				c.mu.Unlock()
				close(observed)
				if err := <-done; err != nil {
					t.Fatalf("confirmed original close returned %v", err)
				}
			} else if err := <-done; !errors.Is(err, native.ErrTransportClosePending) {
				t.Fatalf("unfinished original close returned %v", err)
			} else {
				s.mu.Lock()
				_, retained := s.connections[c]
				s.mu.Unlock()
				if !retained {
					t.Fatal("unfinished original close lost its connection")
				}
			}
		})
	}
}
