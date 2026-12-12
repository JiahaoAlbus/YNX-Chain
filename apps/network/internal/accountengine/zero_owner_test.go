package accountengine

import (
	"context"
	"errors"
	"sync"
	"testing"
)

// EngineOwner is opaque but exported to its original launcher. Its Go zero
// value is not a minted transport owner and must fail closed during cleanup.
func TestAccountEngineUnmintedLifecycleRejected(t *testing.T) {
	t.Run("retire", func(t *testing.T) {
		var owner EngineOwner
		if err := owner.Retire(); !errors.Is(err, ErrState) {
			t.Fatal("unminted owner retired as genuine", err)
		}
	})
	t.Run("close", func(t *testing.T) {
		var owner EngineOwner
		drain, err := owner.Close(context.Background())
		if !errors.Is(err, ErrState) || drain.LocalUsersDrained || drain.LocalComplete || drain.RemoteCompletionKnown || drain.RemotePhysicalComplete {
			t.Fatal("unminted owner completed physical lifecycle", drain, err)
		}
	})
	t.Run("concurrent-unminted-close-retire", func(t *testing.T) {
		var owner EngineOwner
		var tasks sync.WaitGroup
		for range 4 {
			tasks.Add(1)
			go func() {
				defer tasks.Done()
				if err := owner.Retire(); !errors.Is(err, ErrState) {
					t.Error(err)
				}
				drain, err := owner.Close(context.Background())
				if !errors.Is(err, ErrState) || drain != (Drain{}) {
					t.Error(drain, err)
				}
			}()
		}
		tasks.Wait()
	})
	t.Run("nil-owner-has-no-physical-allocation", func(t *testing.T) {
		var owner *EngineOwner
		if err := owner.Retire(); !errors.Is(err, ErrState) {
			t.Fatal(err)
		}
		drain, err := owner.Close(context.Background())
		if err != nil || !drain.LocalUsersDrained || !drain.LocalComplete || drain.RemoteCompletionKnown || drain.RemotePhysicalComplete {
			t.Fatal(drain, err)
		}
	})
}
