//go:build securelink_openssl && cgo

package securelink

import (
	"context"
	"errors"
	"net"
	"syscall"
	"testing"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/internal/securelink/native"
)

// Real loopback refusal proves the original dial error, not a hidden FD or
// the result of any internal net.Dialer close.
func TestTransportRefusedOriginalDialRetainsUnknown(t *testing.T) {
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	address := l.Addr().String()
	if err = l.Close(); err != nil {
		t.Fatal(err)
	}
	f := newTLSFixture(t)
	gate, err := NewGate(f.policy(false))
	if err != nil {
		t.Fatal(err)
	}
	transport, err := NewTransport(HTTPClientConfig{TLS: f.config(false), Gate: gate, EdgeID: "pay-adapter", Address: address, Origin: "https://adapter.ynx.test", MaxConnections: 1})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), time.Second)
		defer cancel()
		_ = transport.CloseContext(ctx)
	})
	_, err = transport.acquire(context.Background())
	if !errors.Is(err, syscall.ECONNREFUSED) {
		t.Fatalf("actual loopback connect did not refuse: %v", err)
	}
	if !errors.Is(err, native.ErrTransportCloseUnknown) {
		t.Fatalf("original dial cleanup not UNKNOWN: %v", err)
	}
	if _, next := transport.acquire(context.Background()); !errors.Is(next, ErrUnavailable) || !errors.Is(next, syscall.ECONNREFUSED) || !errors.Is(next, native.ErrTransportCloseUnknown) {
		t.Fatalf("later acquire not fenced with original cause: %v", next)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	if closed := transport.CloseContext(ctx); !errors.Is(closed, syscall.ECONNREFUSED) || !errors.Is(closed, native.ErrTransportCloseUnknown) {
		t.Fatalf("CloseContext lost original UNKNOWN: %v", closed)
	}
	closingTransportCustody.Lock()
	_, retained := closingTransportCustody.live[transport]
	closingTransportCustody.Unlock()
	if !retained {
		t.Fatal("unknown original dial lost strong custody")
	}
}
