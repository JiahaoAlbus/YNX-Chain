//go:build linux || darwin

package securelink

import (
	"context"
	"errors"
	"io"
	"os"
	"testing"
)

// This control exercises the three original caller cleanup decisions using a
// real socket pair and an injected close result. It does not claim to execute
// an actual Auth service, task, or Social Source.
func TestAuthorityControlPairCallerRetainsPartialDebt(t *testing.T) {
	for _, kind := range []string{"authority", "task", "social"} {
		t.Run(kind, func(t *testing.T) {
			first := errors.New("PUBLIC original control close failure")
			pair := newAuthorityControlPairOwner()
			ops := originalAuthorityControlPairOps()
			calls := make(map[io.Closer]int)
			ops.close = func(c io.Closer) error {
				calls[c]++
				err := c.Close()
				if f, ok := c.(*os.File); ok && f.Name() == "authority-control-go" && err == nil {
					return first // actual Close returned; injected observation is uncertain
				}
				return err
			}
			control, node, err := pair.openWithOps(ops)
			if control != nil || node != nil || !errors.Is(err, first) || pair.status().PhysicalComplete {
				t.Fatalf("partial was lost or transferred: control=%v node=%v err=%v state=%+v", control, node, err, pair.status())
			}
			switch kind {
			case "authority":
				i := &AuthorityIPCIngress{active: make(map[*authorityIngressRequest]bool), drained: make(chan struct{})}
				s := &authorityIngressRequest{ingress: i, cancel: func() {}}
				i.active[s] = true
				retainAuthorityControlPairCaller(s)
				i.settleControlPair(s, pair)
				if err := i.Retire(); err != nil {
					t.Fatal(err)
				}
				if err := i.Join(context.Background()); !errors.Is(err, first) || !s.pairUnknown.Load() {
					t.Fatalf("authority Join lost original debt: %v", err)
				}
				if err := i.Close(); !errors.Is(err, first) {
					t.Fatalf("authority Close lost original cause: %v", err)
				}
			case "task":
				f := &OriginalTaskRuntimeForwarder{active: make(map[*taskRuntimeRequest]bool), changed: make(chan struct{}, 1)}
				s := &taskRuntimeRequest{parent: f, cancel: func() {}}
				s.finished.Store(true)
				f.active[s] = true
				retainAuthorityControlPairCaller(s)
				s.settleControlPair(pair)
				if err := f.Retire(); err != nil {
					t.Fatal(err)
				}
				if err := f.Join(context.Background()); !errors.Is(err, first) {
					t.Fatalf("task Join lost original debt: %v", err)
				}
			case "social":
				_, originalCancel := context.WithCancelCause(context.Background())
				binding := &socialDirectoryPUBLICBinding{}
				s := &socialDirectoryCall{original: &socialDirectoryOriginalRequest{cancel: originalCancel}, ctx: context.Background(), cancel: func() {}, binding: binding, forwardDone: make(chan struct{}), changed: make(chan struct{})}
				close(s.forwardDone)
				retainAuthorityControlPairCaller(s)
				s.settleControlPair(pair)
				loan := &SocialDirectoryResponseLoan{call: s}
				if done, err := loan.Finish(context.Background()); done || !errors.Is(err, first) || binding.closed {
					t.Fatalf("Social released original Source: done=%v err=%v", done, err)
				}
			}
			for _, count := range calls {
				if count != 1 {
					t.Fatalf("original physical close selected %d times", count)
				}
			}
		})
	}
}
