//go:build linux || darwin

package securelink

import (
	"errors"
	"io"
	"os"
	"runtime"
	"sync"
	"testing"
	"time"
)

func TestAuthorityPairPublicationFirstBeforeCleanupFailure(t *testing.T) {
	for _, mode := range []string{"panic", "goexit"} {
		for _, stage := range []int{0, 1, 2} {
			t.Run(mode+string(rune('0'+stage)), func(t *testing.T) {
				pair := newAuthorityControlPairOwner()
				ops := originalAuthorityControlPairOps()
				first := errors.New("PUBLIC original publication panic")
				later := errors.New("PUBLIC later cleanup failure")
				ops.transferHook = func(at int) {
					if at == stage {
						if mode == "panic" {
							panic(first)
						}
						runtime.Goexit()
					}
				}
				ops.close = func(c io.Closer) error {
					err := c.Close()
					if f, ok := c.(*os.File); ok && f.Name() == "authority-control-node" && err == nil {
						return later
					}
					return err
				}
				done := make(chan struct{})
				go func() { defer close(done); _, _, _ = pair.openWithOps(ops) }()
				select {
				case <-done:
				case <-time.After(3 * time.Second):
					t.Fatal("publication did not retire")
				}
				state := pair.status()
				if state.Transferred || state.Returned || state.PhysicalComplete || errors.Is(state.FirstError, later) {
					t.Fatalf("later cleanup replaced publication: %+v", state)
				}
				if mode == "panic" && !errors.Is(state.FirstError, first) {
					t.Fatalf("panic first missing: %+v", state)
				}
				if mode == "goexit" && !errors.Is(state.FirstError, errAuthorityControlPairUnknown) {
					t.Fatalf("Goexit unknown missing: %+v", state)
				}
			})
		}
	}
}

func TestAuthorityPairPublishedFirstBeforeCallerCleanup(t *testing.T) {
	for _, callerKind := range []string{"authority", "task"} {
		for _, mode := range []string{"panic", "goexit"} {
			t.Run(callerKind+"/"+mode, func(t *testing.T) {
				pair := newAuthorityControlPairOwner()
				ops := originalAuthorityControlPairOps()
				first := errors.New("PUBLIC original published panic")
				later := errors.New("PUBLIC later node close failure")
				pair.nodeClose = func(f *os.File) error {
					if err := f.Close(); err != nil {
						return err
					}
					return later
				}
				ops.transferHook = func(stage int) {
					if stage == 3 {
						if mode == "panic" {
							panic(first)
						}
						runtime.Goexit()
					}
				}
				done := make(chan struct{})
				go func() { defer close(done); _, _, _ = pair.openWithOps(ops) }()
				select {
				case <-done:
				case <-time.After(3 * time.Second):
					t.Fatal("publication did not retire")
				}
				if callerKind == "authority" {
					i := &AuthorityIPCIngress{active: make(map[*authorityIngressRequest]bool), drained: make(chan struct{})}
					s := &authorityIngressRequest{ingress: i, controlPair: pair}
					retainAuthorityControlPairCaller(s)
					i.settleControlPair(s, pair)
					if !s.pairUnknown.Load() || errors.Is(i.pairFirst, later) {
						t.Fatalf("authority first: %v", i.pairFirst)
					}
					if mode == "panic" && !errors.Is(i.pairFirst, first) {
						t.Fatalf("authority panic first: %v", i.pairFirst)
					}
					if mode == "goexit" && !errors.Is(i.pairFirst, errAuthorityControlPairUnknown) {
						t.Fatalf("authority Goexit first: %v", i.pairFirst)
					}
				} else {
					f := &OriginalTaskRuntimeForwarder{changed: make(chan struct{}, 1)}
					s := &taskRuntimeRequest{parent: f, controlPair: pair}
					retainAuthorityControlPairCaller(s)
					s.settleControlPair(pair)
					if got := s.first.Load(); got == nil || errors.Is(got.err, later) || (mode == "panic" && !errors.Is(got.err, first)) || (mode == "goexit" && !errors.Is(got.err, errAuthorityControlPairUnknown)) {
						t.Fatalf("task first: %+v", got)
					}
				}
			})
		}
	}
}

func TestAuthorityPairTransferPartialPublicationRetainsOriginals(t *testing.T) {
	for _, mode := range []string{"panic", "goexit"} {
		for _, stage := range []int{0, 1, 2} {
			t.Run(mode+string(rune('0'+stage)), func(t *testing.T) {
				pair := newAuthorityControlPairOwner()
				ops := originalAuthorityControlPairOps()
				first := errors.New("PUBLIC atomic transfer failure")
				var mu sync.Mutex
				calls := make(map[io.Closer]int)
				ops.close = func(c io.Closer) error { mu.Lock(); calls[c]++; mu.Unlock(); return c.Close() }
				ops.transferHook = func(at int) {
					if at == stage {
						if mode == "panic" {
							panic(first)
						}
						runtime.Goexit()
					}
				}
				type result struct {
					control *authorityTransferredControl
					node    *authorityTransferredNode
					err     error
				}
				results := make(chan result, 1)
				done := make(chan struct{})
				go func() { defer close(done); c, n, e := pair.openWithOps(ops); results <- result{c, n, e} }()
				select {
				case <-done:
				case <-time.After(3 * time.Second):
					t.Fatal("partial transfer did not retire")
				}
				if mode == "panic" {
					out := <-results
					if out.control != nil || out.node != nil || !errors.Is(out.err, first) || !errors.Is(out.err, errAuthorityControlPairUnknown) {
						t.Fatalf("partial outputs/cause: %+v", out)
					}
				} else {
					select {
					case out := <-results:
						t.Fatalf("Goexit unexpectedly returned: %+v", out)
					default:
					}
				}
				status := pair.status()
				if status.Transferred || status.Returned || status.PhysicalComplete || status.FirstError == nil {
					t.Fatalf("partial transfer status: %+v", status)
				}
				mu.Lock()
				if len(calls) != 3 {
					t.Errorf("originals closed %d", len(calls))
				}
				for original, count := range calls {
					if count != 1 {
						t.Errorf("original close count=%d", count)
					}
					authorityTransferredCloseCustody.Lock()
					for transferred := range authorityTransferredCloseCustody.live {
						if transferred.original == original {
							t.Error("rolled-back owner still registered")
						}
					}
					authorityTransferredCloseCustody.Unlock()
				}
				mu.Unlock()
				authorityControlPairCustody.Lock()
				_, held := authorityControlPairCustody.live[pair]
				authorityControlPairCustody.Unlock()
				if !held {
					t.Fatal("partial original pair custody lost")
				}
			})
		}
	}
}

func TestAuthorityPairTransferCommittedBeforeReturnRemainsOwned(t *testing.T) {
	for _, mode := range []string{"panic", "goexit"} {
		t.Run(mode, func(t *testing.T) {
			pair := newAuthorityControlPairOwner()
			caller := &struct{ pair *authorityControlPairOwner }{pair: pair}
			retainAuthorityControlPairCaller(caller)
			ops := originalAuthorityControlPairOps()
			first := errors.New("PUBLIC after transfer publication")
			ops.transferHook = func(stage int) {
				if stage == 3 {
					if mode == "panic" {
						panic(first)
					}
					runtime.Goexit()
				}
			}
			type result struct {
				control *authorityTransferredControl
				node    *authorityTransferredNode
				err     error
			}
			results := make(chan result, 1)
			done := make(chan struct{})
			go func() { defer close(done); c, n, e := pair.openWithOps(ops); results <- result{c, n, e} }()
			select {
			case <-done:
			case <-time.After(3 * time.Second):
				t.Fatal("postpublication did not retire")
			}
			if mode == "panic" {
				out := <-results
				if out.control != nil || out.node != nil || !errors.Is(out.err, first) {
					t.Fatalf("abnormal return: %+v", out)
				}
			} else {
				select {
				case out := <-results:
					t.Fatalf("Goexit unexpectedly returned: %+v", out)
				default:
				}
			}
			state := pair.status()
			if !state.Transferred || state.Returned || state.FirstError == nil {
				t.Fatalf("postpublication witness: %+v", state)
			}
			control, node, ok := pair.transferredHandles()
			if !ok {
				t.Fatal("exact transferred handles lost")
			}
			if _, err := node.Write([]byte{'X'}); err != nil {
				t.Fatal(err)
			}
			var one [1]byte
			if _, err := io.ReadFull(control, one[:]); err != nil || one[0] != 'X' {
				t.Fatalf("original pair: %q %v", one, err)
			}
			if err := node.Close(); err != nil {
				t.Fatal(err)
			}
			if err := control.Close(); err != nil {
				t.Fatal(err)
			}
			if done, err := releaseAuthorityControlPairCallerIfDone(caller, pair); done || !errors.Is(err, errAuthorityControlPairUnknown) {
				t.Fatalf("abnormal return became completion: done=%v err=%v", done, err)
			}
			authorityControlPairCallerCustody.Lock()
			_, held := authorityControlPairCallerCustody.live[caller]
			authorityControlPairCallerCustody.Unlock()
			if !held {
				t.Fatal("abnormal original caller lost custody")
			}
		})
	}
}
