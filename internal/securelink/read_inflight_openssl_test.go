//go:build securelink_openssl && cgo

package securelink

import (
	"context"
	"errors"
	"net/http"
	"testing"
	"time"
)

type blockedReadAuthority struct {
	entered       chan struct{}
	release       chan struct{}
	panicOnReturn bool
}

var errSyntheticVerifierPanic = errors.New("synthetic verifier panic")

type gateObservingContext struct {
	context.Context
	gate *Gate
}

func (c gateObservingContext) Err() error {
	if !c.gate.mu.TryLock() {
		return context.Canceled
	}
	c.gate.mu.Unlock()
	return c.Context.Err()
}

func (a *blockedReadAuthority) VerifyReadProof(context.Context, ReadBinding, []byte) error {
	close(a.entered)
	<-a.release
	if a.panicOnReturn {
		panic(errSyntheticVerifierPanic)
	}
	return nil
}

func (*blockedReadAuthority) CheckRead(context.Context, ReadBinding, Tool, Ref) error {
	return nil
}

func TestReadChallengeVerificationRetainsCapacityAndRevokesOriginalConnection(t *testing.T) {
	for _, mode := range []string{"reservation", "capacity", "revocation", "cancellation", "forgotten", "reentrant-context", "verifier-panic"} {
		t.Run(mode, func(t *testing.T) { testReadChallengeVerification(t, mode) })
	}
}

func testReadChallengeVerification(t *testing.T, mode string) {
	f := newTLSFixture(t)
	r := startHTTP(t, f)
	client := clientHTTP(t, f, r)
	readHTTP(t, client, "/settlement")
	conn := <-r.conns
	authority := &blockedReadAuthority{entered: make(chan struct{}), release: make(chan struct{})}
	authority.panicOnReturn = mode == "verifier-panic"
	if err := r.gate.ConfigureReadFastPath(authority, []Tool{{ID: "lookup", Revision: "1", Method: http.MethodGet, Path: "/settlement", Risk: "read"}}, 1); err != nil {
		t.Fatal(err)
	}
	identity := ReadIdentity{Realm: "realm", Tenant: "tenant", Agent: "agent", AgentEpoch: "1", Grant: "grant", GrantRev: "1", Audience: "adapter.ynx.test"}
	challenge, err := r.gate.IssueReadChallenge(context.Background(), conn, "pay-adapter", http.MethodGet, "/settlement", identity, time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	var bindCtx context.Context = ctx
	if mode == "reentrant-context" {
		bindCtx = gateObservingContext{Context: ctx, gate: r.gate}
	}
	result := make(chan error, 1)
	go func() {
		defer func() {
			if value := recover(); value != nil {
				if err, ok := value.(error); ok {
					result <- err
				} else {
					result <- errors.New("unexpected verifier panic")
				}
			}
		}()
		_, err := r.gate.BindReadChannel(bindCtx, conn, challenge.ID, []byte("public synthetic proof"))
		result <- err
	}()
	<-authority.entered
	defer func() {
		select {
		case <-authority.release:
		default:
			close(authority.release)
		}
	}()
	switch mode {
	case "reservation":
		if _, err := r.gate.IssueReadChallenge(context.Background(), conn, "pay-adapter", http.MethodGet, "/settlement", identity, time.Minute); err == nil {
			t.Error("in-flight verification lost its connection reservation")
		}
	case "capacity":
		otherClient := clientHTTP(t, f, r)
		readHTTP(t, otherClient, "/settlement")
		other := <-r.conns
		if _, err := r.gate.IssueReadChallenge(context.Background(), other, "pay-adapter", http.MethodGet, "/settlement", identity, time.Minute); !errors.Is(err, ErrBounds) {
			t.Errorf("in-flight verification lost its global capacity: %v", err)
		}
	case "revocation":
		n, err := r.gate.CloseRevokedSessions(Ref{Realm: "realm", Tenant: "tenant", ID: "agent"}, "2")
		if err != nil || n != 1 {
			t.Errorf("revocation did not retire the original in-flight connection: count=%d error=%v", n, err)
		}
		n, err = r.gate.CloseRevokedSessions(Ref{Realm: "realm", Tenant: "tenant", ID: "agent"}, "3")
		if err != nil || n != 0 {
			t.Errorf("later revocation reselected the same retired connection: count=%d error=%v", n, err)
		}
	case "cancellation":
		cancel()
	case "forgotten":
		r.gate.ForgetConnection(conn)
		if _, err := r.gate.AuthenticateServicePeer(context.Background(), conn, "pay-adapter", http.MethodGet, "/settlement"); !errors.Is(err, ErrRevoked) {
			t.Fatalf("forgotten original transport must not reauthenticate: %v", err)
		}
	}
	close(authority.release)
	err = <-result
	if mode == "reservation" && err != nil {
		t.Fatalf("original verification failed: %v", err)
	}
	if mode == "reentrant-context" && err != nil {
		t.Fatalf("context callback ran under the Gate lock: %v", err)
	}
	if mode == "revocation" && err == nil {
		t.Fatal("revoked verification produced a session")
	}
	if mode == "forgotten" && err == nil {
		t.Fatal("forgotten verification revived after transport retirement")
	}
	if mode == "cancellation" && !errors.Is(err, context.Canceled) {
		t.Fatalf("canceled verification produced a session: %v", err)
	}
	if mode == "verifier-panic" && !errors.Is(err, errSyntheticVerifierPanic) {
		t.Fatalf("original verifier panic was not preserved: %v", err)
	}
	if mode == "cancellation" || mode == "verifier-panic" {
		if _, err := r.gate.IssueReadChallenge(context.Background(), conn, "pay-adapter", http.MethodGet, "/settlement", identity, time.Minute); err != nil {
			t.Fatalf("completed cancellation retained its reservation: %v", err)
		}
	}
}
