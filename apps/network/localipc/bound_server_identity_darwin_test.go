//go:build darwin && cgo

package localipc

import (
	"context"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
)

// Fixture starts a real same-process Unix server, checks its real peer PID and
// independently observed incarnation. It never authorizes a node operation.
func TestBoundServerIdentityOriginalIncarnation(t *testing.T) {
	ctx := context.Background()
	base, err := filepath.EvalSymlinks(os.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	for len(filepath.Join(base, "p09-id-0000000000", "ipc", SocketName)) > 103 {
		next := filepath.Dir(base)
		if next == base {
			t.Fatal("no short private socket parent")
		}
		base = next
	}
	root, err := os.MkdirTemp(base, "p09-id-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if !t.Failed() {
			_ = os.RemoveAll(root)
		}
	})
	dir := filepath.Join(root, "ipc")
	var entered atomic.Int32
	server, err := Start(ctx, Config{Directory: dir, Handler: func(context.Context, Peer, Request) (Result, error) {
		entered.Add(1)
		return Result{Status: &Status{Service: "PUBLIC_CONTROLLED", NodeControl: "disabled", ResourceContribution: "disabled"}}, nil
	}})
	if err != nil {
		t.Fatal(err)
	}
	defer server.Close(ctx)
	identity, err := ObserveProcessIdentity(ctx, int32(os.Getpid()))
	if err != nil {
		t.Fatal(err)
	}
	req := Request{Version: Version, ID: "original_status", Operation: "status"}
	if _, err = CallBoundServer(ctx, dir, req, identity); err != nil {
		t.Fatal(err)
	}
	if entered.Load() != 1 {
		t.Fatal("actual owned server was not observed")
	}
	for _, mutate := range []func(*ProcessIdentity){
		func(v *ProcessIdentity) { v.PID++ },
		func(v *ProcessIdentity) { v.StartIdentity += "-replacement" },
		func(v *ProcessIdentity) {
			v.ImageSHA256 = "0000000000000000000000000000000000000000000000000000000000000000"
		},
		func(v *ProcessIdentity) { v.UID++ },
	} {
		wrong := identity
		mutate(&wrong)
		if _, err = CallBoundServer(ctx, dir, req, wrong); err == nil {
			t.Fatal("foreign identity accepted")
		}
		if entered.Load() != 1 {
			t.Fatal("foreign identity reached handler")
		}
	}
}
