//go:build securelink_openssl && cgo

package securelink

import (
	"context"
	"errors"
	"io"
	"net"
	"sync"
	"sync/atomic"
	"syscall"
	"testing"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/internal/securelink/native"
)

// Only the first Close's scheduling and reported result are controlled. The
// socket, mTLS handshake, peer evidence, and underlying socket Close are real.
// A reported error after a successful OS Close is deliberately still UNKNOWN;
// it is not evidence of an actual kernel close failure or business authority.
type gateRetirementFaultConn struct {
	net.Conn
	armed     atomic.Bool
	calls     atomic.Int32
	entered   chan struct{}
	release   chan struct{}
	actual    chan error
	first     error
	enterOnce sync.Once
	freeOnce  sync.Once
}

func (c *gateRetirementFaultConn) SyscallConn() (syscall.RawConn, error) {
	return c.Conn.(syscall.Conn).SyscallConn()
}

func (c *gateRetirementFaultConn) unblock() {
	c.freeOnce.Do(func() { close(c.release) })
}

func (c *gateRetirementFaultConn) Close() error {
	c.calls.Add(1)
	if c.armed.Load() {
		c.enterOnce.Do(func() { close(c.entered) })
		<-c.release
	}
	err := c.Conn.Close()
	c.actual <- err
	if err != nil {
		return err
	}
	return c.first
}

type gateRetirementPair struct {
	gate           *Gate
	server, client *native.Conn
	fault          *gateRetirementFaultConn
}

func gateRetirementAwait[T any](t *testing.T, ch <-chan T, what string) T {
	t.Helper()
	select {
	case value := <-ch:
		return value
	case <-time.After(3 * time.Second):
		t.Fatalf("%s did not finish while the original close was controlled", what)
		var zero T
		return zero
	}
}

func newGateRetirementPair(t *testing.T, f tlsFixture, first error) gateRetirementPair {
	t.Helper()
	return newGateRetirementPairForGate(t, f, first, nil)
}

func newGateRetirementPairForGate(t *testing.T, f tlsFixture, first error, gate *Gate) gateRetirementPair {
	t.Helper()
	serverContext, err := native.NewContext(f.config(true))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = serverContext.Close() })
	clientContext, err := native.NewContext(f.config(false))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = clientContext.Close() })
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = listener.Close() })
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	type result struct {
		conn  *native.Conn
		fault *gateRetirementFaultConn
		err   error
	}
	accepted := make(chan result, 1)
	go func() {
		raw, err := listener.Accept()
		if err != nil {
			accepted <- result{err: err}
			return
		}
		fault := &gateRetirementFaultConn{Conn: raw, entered: make(chan struct{}), release: make(chan struct{}), actual: make(chan error, 8), first: first}
		owned, err := native.OwnTransport(fault)
		if err != nil {
			if owned != nil {
				_ = owned.Close()
			}
			accepted <- result{fault: fault, err: err}
			return
		}
		conn, err := serverContext.Server(ctx, owned)
		accepted <- result{conn: conn, fault: fault, err: err}
	}()
	raw, err := (&net.Dialer{}).DialContext(ctx, "tcp", listener.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	client, clientErr := clientContext.Client(ctx, raw)
	if client != nil {
		t.Cleanup(func() { _ = client.Close() })
	}
	server := gateRetirementAwait(t, accepted, "actual server handshake")
	if server.fault != nil {
		t.Cleanup(server.fault.unblock)
	}
	if server.conn != nil {
		t.Cleanup(func() {
			server.fault.unblock()
			_ = server.conn.Close()
		})
	}
	if clientErr != nil || server.err != nil || client == nil || server.conn == nil {
		t.Fatalf("actual mTLS handshake: client=%v server=%v", clientErr, server.err)
	}
	snapshot := server.conn.Snapshot()
	if !snapshot.Verified || !snapshot.Mutual || !snapshot.AllChainMLDSA87 || snapshot.Group != Group || snapshot.Cipher != Cipher {
		t.Fatalf("missing original mTLS evidence: %+v", snapshot)
	}
	if err := server.conn.SetDeadline(time.Now().Add(3 * time.Second)); err != nil {
		t.Fatal(err)
	}
	if _, err := client.Write([]byte{'G'}); err != nil {
		t.Fatal(err)
	}
	var one [1]byte
	if _, err := io.ReadFull(server.conn, one[:]); err != nil || one[0] != 'G' {
		t.Fatalf("original TLS application bytes: %q %v", one, err)
	}
	if gate == nil {
		gate, err = NewGate(f.policy(true))
		if err != nil {
			t.Fatal(err)
		}
	}
	if _, err := gate.AuthenticateServicePeer(context.Background(), server.conn, "pay-adapter", "GET", "/settlement"); err != nil {
		t.Fatal(err)
	}
	if server.fault.calls.Load() != 0 {
		t.Fatal("original close ran before retirement")
	}
	server.fault.armed.Store(true)
	return gateRetirementPair{gate: gate, server: server.conn, client: client, fault: server.fault}
}

func assertGateRetirementCustody(t *testing.T, p gateRetirementPair, want bool) {
	t.Helper()
	p.gate.mu.Lock()
	held, retired := p.gate.retired[p.server.ID()]
	_, active := p.gate.connections[p.server.ID()]
	p.gate.mu.Unlock()
	retiredGateCustody.Lock()
	original, custody := retiredGateCustody.live[retiredGateConnection{gate: p.gate, id: p.server.ID()}]
	retiredGateCustody.Unlock()
	if active || retired != want || custody != want || (want && (held != p.server || original != p.server)) {
		t.Fatalf("original retirement custody: active=%v retired=%v retained=%v want=%v", active, retired, custody, want)
	}
}

func assertGateRetirementDenied(t *testing.T, p gateRetirementPair) {
	t.Helper()
	alias := *p.server
	done := make(chan error, 1)
	go func() {
		_, err := p.gate.AuthenticateServicePeer(context.Background(), &alias, "pay-adapter", "GET", "/settlement")
		done <- err
	}()
	if err := gateRetirementAwait(t, done, "same original authorization"); !errors.Is(err, ErrRevoked) {
		t.Fatalf("retired connection was not rejected before physical close: %v", err)
	}
}

func TestGateRetirementLogicalFenceBeforeFirstClose(t *testing.T) {
	f := newTLSFixture(t)
	for _, action := range []string{"service", "certificate", "policy"} {
		for _, outcome := range []string{"success", "reported-error"} {
			t.Run(action+"/"+outcome, func(t *testing.T) {
				var first error
				if outcome == "reported-error" {
					first = errors.New("PUBLIC first socket close result")
				}
				p := newGateRetirementPair(t, f, first)
				certificate := p.server.Snapshot().PeerFingerprint
				changed := make(chan error, 1)
				go func() {
					switch action {
					case "service":
						n, err := p.gate.RevokeService("pay.ynx.test", 1)
						if n != 1 {
							err = errors.Join(err, errors.New("did not select exactly one original service connection"))
						}
						changed <- err
					case "certificate":
						n, err := p.gate.RevokeCertificate(certificate)
						if n != 1 {
							err = errors.Join(err, errors.New("did not select exactly one original certificate connection"))
						}
						changed <- err
					case "policy":
						policy := f.policy(true)
						policy.Edges[0].Epoch++
						changed <- p.gate.ReplacePolicy(policy)
					}
				}()
				gateRetirementAwait(t, p.fault.entered, "first socket close entry")
				assertGateRetirementDenied(t, p)
				assertGateRetirementCustody(t, p, true)
				status, err := p.gate.ObserveRetiredConnection(p.server)
				if err != nil || !status.Transport.Started || status.Transport.Returned || status.Transport.Confirmed || status.Transport.FirstError != nil || status.NativeReleased {
					t.Fatalf("blocked original close was falsely complete: status=%+v err=%v", status, err)
				}
				if _, err := p.gate.ObserveRetiredConnection(p.client); !errors.Is(err, ErrDenied) {
					t.Fatalf("different endpoint supplied a retirement witness: %v", err)
				}
				alias := *p.server
				if err := alias.Close(); !errors.Is(err, native.ErrTransportClosePending) || p.fault.calls.Load() != 1 {
					t.Fatalf("concurrent close retried the original: calls=%d err=%v", p.fault.calls.Load(), err)
				}
				// A second control-plane selection cannot repeat the first Close or
				// remove its debt. Its zero selected count is no physical witness.
				if n, err := p.gate.RevokeCertificate(certificate); n != 0 || err != nil {
					t.Fatalf("retired original was selected again: n=%d err=%v", n, err)
				}
				p.gate.ForgetConnection(p.server)
				assertGateRetirementCustody(t, p, true)
				p.fault.unblock()
				err = gateRetirementAwait(t, changed, "original control-plane change")
				if actual := gateRetirementAwait(t, p.fault.actual, "actual underlying socket close"); actual != nil {
					t.Fatalf("unexpected real socket close error: %v", actual)
				}
				if p.fault.calls.Load() != 1 {
					t.Fatal("original socket closed more than once")
				}
				if first != nil {
					if !errors.Is(err, first) || !errors.Is(err, native.ErrTransportCloseUnknown) {
						t.Fatalf("first close error/UNKNOWN lost: %v", err)
					}
					status, err = p.gate.ObserveRetiredConnection(p.server)
					if err != nil || !status.Transport.Returned || status.Transport.Confirmed || status.NativeReleased || !errors.Is(status.Transport.FirstError, first) || !errors.Is(status.Transport.FirstError, native.ErrTransportCloseUnknown) {
						t.Fatalf("reported close failure lost custody: status=%+v err=%v", status, err)
					}
					if err := alias.Close(); !errors.Is(err, first) || !errors.Is(err, native.ErrTransportCloseUnknown) || p.fault.calls.Load() != 1 {
						t.Fatalf("later close lost first error or retried: %v", err)
					}
					p.gate.ForgetConnection(p.server)
					assertGateRetirementDenied(t, p)
					assertGateRetirementCustody(t, p, true)
				} else {
					if err != nil {
						t.Fatal(err)
					}
					status = p.server.CloseStatus()
					if !status.Transport.Confirmed || !status.NativeReleased || status.Transport.FirstError != nil {
						t.Fatalf("successful original close was not physically complete: %+v", status)
					}
					assertGateRetirementCustody(t, p, false)
					if _, err := p.gate.AuthenticateServicePeer(context.Background(), p.server, "pay-adapter", "GET", "/settlement"); err == nil {
						t.Fatal("physically closed connection was authorized again")
					}
					if err := alias.Close(); err != nil || p.fault.calls.Load() != 1 {
						t.Fatalf("successful close was repeated: %v", err)
					}
				}
			})
		}
	}
}

func TestGateRetirementForgetRequiresOriginalPhysicalWitness(t *testing.T) {
	p := newGateRetirementPair(t, newTLSFixture(t), nil)
	p.gate.ForgetConnection(p.server)
	p.gate.ForgetConnection(p.server)
	assertGateRetirementDenied(t, p)
	assertGateRetirementCustody(t, p, true)
	status, err := p.gate.ObserveRetiredConnection(p.server)
	if err != nil || status.Transport.Started || status.Transport.Confirmed || status.NativeReleased || p.fault.calls.Load() != 0 || !p.server.Snapshot().Verified {
		t.Fatalf("logical forget invented a physical close: status=%+v calls=%d err=%v", status, p.fault.calls.Load(), err)
	}
	done := make(chan error, 1)
	go func() { done <- p.server.Close() }()
	gateRetirementAwait(t, p.fault.entered, "original close after forget")
	assertGateRetirementDenied(t, p)
	p.fault.unblock()
	if err := gateRetirementAwait(t, done, "original close after forget"); err != nil {
		t.Fatal(err)
	}
	if err := gateRetirementAwait(t, p.fault.actual, "actual socket close after forget"); err != nil {
		t.Fatal(err)
	}
	status, err = p.gate.ObserveRetiredConnection(p.server)
	if err != nil || !status.Transport.Confirmed || !status.NativeReleased || p.fault.calls.Load() != 1 {
		t.Fatalf("original physical witness missing: status=%+v calls=%d err=%v", status, p.fault.calls.Load(), err)
	}
	assertGateRetirementCustody(t, p, false)
}

// Challenge issuance does not call these methods. Keep both denied so this
// transport-only race cannot silently become a synthetic business grant.
type gateRetirementDenyAuthority struct{}

func (gateRetirementDenyAuthority) VerifyReadProof(context.Context, ReadBinding, []byte) error {
	return ErrDenied
}

func (gateRetirementDenyAuthority) CheckRead(context.Context, ReadBinding, Tool, Ref) error {
	return ErrDenied
}

type gateRetirementChallengeContext struct {
	context.Context
	calls   atomic.Int32
	entered chan struct{}
	release chan struct{}
}

func (c *gateRetirementChallengeContext) Err() error {
	if c.calls.Add(1) == 2 {
		close(c.entered)
		<-c.release
	}
	return c.Context.Err()
}

func TestGateRetirementChallengeCannotPublishAfterForget(t *testing.T) {
	p := newGateRetirementPair(t, newTLSFixture(t), nil)
	if err := p.gate.ConfigureReadFastPath(gateRetirementDenyAuthority{}, []Tool{{ID: "PUBLIC-lookup", Revision: "1", Method: "GET", Path: "/settlement", Risk: "read"}}, 1); err != nil {
		t.Fatal(err)
	}
	ctx := &gateRetirementChallengeContext{Context: context.Background(), entered: make(chan struct{}), release: make(chan struct{})}
	var once sync.Once
	unblock := func() { once.Do(func() { close(ctx.release) }) }
	t.Cleanup(unblock)
	type result struct {
		challenge ReadChallenge
		err       error
	}
	issued := make(chan result, 1)
	go func() {
		challenge, err := p.gate.IssueReadChallenge(ctx, p.server, "pay-adapter", "GET", "/settlement", ReadIdentity{Realm: "PUBLIC", Tenant: "PUBLIC", Agent: "PUBLIC", AgentEpoch: "1", Grant: "PUBLIC-NOT-AUTHORITY", GrantRev: "1", Audience: "adapter.ynx.test"}, time.Minute)
		issued <- result{challenge, err}
	}()
	gateRetirementAwait(t, ctx.entered, "challenge post-authentication boundary")
	forgotten := make(chan struct{})
	go func() {
		p.gate.ForgetConnection(p.server)
		close(forgotten)
	}()
	gateRetirementAwait(t, forgotten, "logical retirement before challenge publication")
	if !p.server.Snapshot().Verified || p.fault.calls.Load() != 0 {
		t.Fatal("race relied on a physically closed transport instead of logical retirement")
	}
	unblock()
	got := gateRetirementAwait(t, issued, "challenge after logical retirement")
	if !errors.Is(got.err, ErrRevoked) || got.challenge.ID != "" || len(got.challenge.Payload) != 0 {
		t.Fatalf("challenge escaped the retirement fence: challenge=%+v err=%v", got.challenge, got.err)
	}
	p.gate.mu.Lock()
	pending := len(p.gate.read.pending)
	p.gate.mu.Unlock()
	if pending != 0 {
		t.Fatal("retired original retained a newly published challenge")
	}
	assertGateRetirementCustody(t, p, true)
	p.fault.unblock()
	if err := p.server.Close(); err != nil {
		t.Fatal(err)
	}
	status, err := p.gate.ObserveRetiredConnection(p.server)
	if err != nil || !status.Transport.Confirmed || !status.NativeReleased {
		t.Fatalf("challenge race cleanup lacked the original witness: status=%+v err=%v", status, err)
	}
	assertGateRetirementCustody(t, p, false)
}

// The existing PUBLIC Auth fixture tests LINK's call-through only: this is not
// dual-signature verification, an original Auth Source, or business authority.
// The session is acquired through the actual challenge/bind APIs and expires
// against the actual clock. No production expiry or session state is changed.
func gateRetirementPublicSession(t *testing.T, p gateRetirementPair) (string, ReadBinding, *readAuthorityFixture, Ref) {
	t.Helper()
	authority := &readAuthorityFixture{}
	if err := p.gate.ConfigureReadFastPath(authority, []Tool{{ID: "PUBLIC-lookup", Revision: "1", Method: "GET", Path: "/settlement", Risk: "read"}}, 8); err != nil {
		t.Fatal(err)
	}
	identity := ReadIdentity{Realm: "PUBLIC", Tenant: "PUBLIC", Agent: "PUBLIC", AgentEpoch: "1", Grant: "PUBLIC-NOT-AUTHORITY", GrantRev: "1", Audience: "adapter.ynx.test"}
	challenge, err := p.gate.IssueReadChallenge(context.Background(), p.server, "pay-adapter", "GET", "/settlement", identity, 500*time.Millisecond)
	if err != nil {
		t.Fatal(err)
	}
	handle, err := p.gate.BindReadChannel(context.Background(), p.server, challenge.ID, []byte("isolated-auth-fixture-A-and-B"))
	if err != nil {
		t.Fatal(err)
	}
	resource := Ref{Realm: "PUBLIC", Tenant: "PUBLIC", Kind: "PUBLIC-fixture", ID: "PUBLIC-resource", Rev: "1"}
	if _, err := p.gate.CheckReadFastPath(context.Background(), p.server, handle, "PUBLIC-lookup", resource, "1"); err != nil || authority.checks.Load() != 1 {
		t.Fatalf("PUBLIC fixture session was not usable before expiry: checks=%d err=%v", authority.checks.Load(), err)
	}
	return handle, challenge.Binding, authority, resource
}

func gateRetirementWaitForExpiry(t *testing.T, expires time.Time) {
	t.Helper()
	timer := time.NewTimer(time.Until(expires))
	defer timer.Stop()
	<-timer.C
	if time.Now().Before(expires) {
		t.Fatal("expiry control ran before the original session deadline")
	}
}

func assertGateRetirementExpiredPending(t *testing.T, p gateRetirementPair, handle string, authority *readAuthorityFixture, resource Ref) {
	t.Helper()
	gateRetirementAwait(t, p.fault.entered, "expired original's first physical close")
	assertGateRetirementDenied(t, p)
	assertGateRetirementCustody(t, p, true)
	status, err := p.gate.ObserveRetiredConnection(p.server)
	if err != nil || !status.Transport.Started || status.Transport.Returned || status.Transport.Confirmed || status.NativeReleased {
		t.Fatalf("expired close became a false completion: status=%+v err=%v", status, err)
	}
	checked := make(chan error, 1)
	go func() {
		_, err := p.gate.CheckReadFastPath(context.Background(), p.server, handle, "PUBLIC-lookup", resource, "2")
		checked <- err
	}()
	if err := gateRetirementAwait(t, checked, "retired session lookup"); !errors.Is(err, ErrDenied) || authority.checks.Load() != 1 {
		t.Fatalf("expired session was reused or reached PUBLIC authority: checks=%d err=%v", authority.checks.Load(), err)
	}
	if err := p.server.Close(); !errors.Is(err, native.ErrTransportClosePending) || p.fault.calls.Load() != 1 {
		t.Fatalf("expiry repeated an in-flight physical close: calls=%d err=%v", p.fault.calls.Load(), err)
	}
}

func assertGateRetirementExpiredUnknown(t *testing.T, p gateRetirementPair, first error) {
	t.Helper()
	if err := gateRetirementAwait(t, p.fault.actual, "expired original's actual socket close"); err != nil {
		t.Fatalf("unexpected real socket close failure: %v", err)
	}
	status, err := p.gate.ObserveRetiredConnection(p.server)
	if err != nil || !status.Transport.Returned || status.Transport.Confirmed || status.NativeReleased || !errors.Is(status.Transport.FirstError, first) || !errors.Is(status.Transport.FirstError, native.ErrTransportCloseUnknown) {
		t.Fatalf("expired original lost first close error or UNKNOWN: status=%+v err=%v", status, err)
	}
	p.gate.ForgetConnection(p.server)
	if err := p.server.Close(); !errors.Is(err, first) || !errors.Is(err, native.ErrTransportCloseUnknown) || p.fault.calls.Load() != 1 {
		t.Fatalf("expired original close was retried or first error lost: calls=%d err=%v", p.fault.calls.Load(), err)
	}
	assertGateRetirementDenied(t, p)
	assertGateRetirementCustody(t, p, true)
}

func TestGateRetirementExpiredReadFastPath(t *testing.T) {
	first := errors.New("PUBLIC expired fast-path first close result")
	p := newGateRetirementPair(t, newTLSFixture(t), first)
	handle, binding, authority, resource := gateRetirementPublicSession(t, p)
	gateRetirementWaitForExpiry(t, binding.Expires)
	type result struct {
		ref Ref
		err error
	}
	checked := make(chan result, 1)
	go func() {
		ref, err := p.gate.CheckReadFastPath(context.Background(), p.server, handle, "PUBLIC-lookup", resource, "2")
		checked <- result{ref, err}
	}()
	assertGateRetirementExpiredPending(t, p, handle, authority, resource)
	p.fault.unblock()
	got := gateRetirementAwait(t, checked, "expired fast-path result")
	if got.ref != (Ref{}) || !errors.Is(got.err, ErrExpired) || !errors.Is(got.err, first) || !errors.Is(got.err, native.ErrTransportCloseUnknown) {
		t.Fatalf("expiry/first close error lost or read granted: ref=%+v err=%v", got.ref, got.err)
	}
	assertGateRetirementExpiredUnknown(t, p, first)
}

func TestGateRetirementExpiredSessionPrunedByChallenge(t *testing.T) {
	f := newTLSFixture(t)
	first := errors.New("PUBLIC pruned session first close result")
	p := newGateRetirementPair(t, f, first)
	handle, binding, authority, resource := gateRetirementPublicSession(t, p)
	other := newGateRetirementPairForGate(t, f, nil, p.gate)
	gateRetirementWaitForExpiry(t, binding.Expires)
	type result struct {
		challenge ReadChallenge
		err       error
	}
	issued := make(chan result, 1)
	go func() {
		challenge, err := p.gate.IssueReadChallenge(context.Background(), other.server, "pay-adapter", "GET", "/settlement", binding.Identity, time.Minute)
		issued <- result{challenge, err}
	}()
	assertGateRetirementExpiredPending(t, p, handle, authority, resource)
	// Pruning an expired original must not hold the Gate dispatch mutex while
	// its first physical Close is blocked. This is another real mTLS original,
	// not a synthetic State or replacement for the expired connection.
	authenticated := make(chan error, 1)
	go func() {
		_, err := p.gate.AuthenticateServicePeer(context.Background(), other.server, "pay-adapter", "GET", "/settlement")
		authenticated <- err
	}()
	if err := gateRetirementAwait(t, authenticated, "other original authentication during prune"); err != nil {
		t.Fatal(err)
	}
	if !other.server.Snapshot().Verified || other.fault.calls.Load() != 0 {
		t.Fatal("prune retired an unrelated actual connection")
	}
	p.fault.unblock()
	got := gateRetirementAwait(t, issued, "challenge-triggered prune result")
	if got.challenge.ID != "" || len(got.challenge.Payload) != 0 || !errors.Is(got.err, first) || !errors.Is(got.err, native.ErrTransportCloseUnknown) {
		t.Fatalf("prune lost its first close error or published a challenge: challenge=%+v err=%v", got.challenge, got.err)
	}
	assertGateRetirementExpiredUnknown(t, p, first)
	p.gate.mu.Lock()
	pending, sessions, byConn := len(p.gate.read.pending), len(p.gate.read.sessions), len(p.gate.read.byConn)
	p.gate.mu.Unlock()
	if pending != 0 || sessions != 0 || byConn != 0 || authority.checks.Load() != 1 {
		t.Fatalf("prune retained/reused read state: pending=%d sessions=%d byConn=%d checks=%d", pending, sessions, byConn, authority.checks.Load())
	}
}
