//go:build darwin || linux

package current4transport

import (
	"context"
	"errors"
	"os/exec"
	"testing"
	"time"
)

func TestBrokerLocalCloseRetainsUnfinishedCheck(t *testing.T) {
	core, native, pin := publicAccountCommands(t, "native")
	account := prepareAccount(t, core, native, pin)
	owner, e := NewLaunchOwnerWithSourceBroker(context.Background(), ChildSpec{core, pin}, ChildSpec{native, pin}, account)
	if e != nil {
		t.Fatal(e)
	}
	c := owner.sourceBroker.control
	// Private controlled debt state only: no child exists, but the ONE original
	// local inspection/reader completion has not returned. It cannot be dropped
	// merely because Native is already absent. No successful ACK is fabricated.
	c.once.Do(func() {})
	c.mu.Lock()
	c.requested = true
	c.mu.Unlock()
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Millisecond)
	defer cancel()
	started := time.Now()
	err := c.close(ctx, owner)
	if !errors.Is(err, context.DeadlineExceeded) || !errors.Is(err, ErrWaitPending) || c.localComplete() || time.Since(started) > time.Second {
		t.Fatal("bounded close lost pending original reader/check", err)
	}
	if core.Process != nil || native.Process != nil {
		t.Fatal("local cleanup control spawned processes")
	}
	close(c.done) // test worker completion, not Native/SDK semantic completion
	cleanup, end := context.WithTimeout(context.Background(), time.Second)
	defer end()
	if err = c.close(cleanup, owner); err != nil {
		t.Fatal(err)
	}
	_ = owner.Stop(cleanup)
	if !owner.LocalPhysicalReleased() {
		t.Fatal("completed local check debt retained unrelated process/fd", owner.Status())
	}
	var _ *exec.Cmd = core
}
