//go:build darwin || linux

package accountengine

import (
	"context"
	"errors"
	"os/exec"
	"testing"
)

func TestAccountEngineBootstrapLiveOriginalOnly(t *testing.T) {
	f := newFixture(t)
	if _, err := f.owner.BootstrapEndpoint(context.Background(), f.core.cmd); err == nil {
		t.Fatal("unstarted endpoint presented as live")
	}
	foreign := newFixture(t)
	if err := f.owner.CheckOriginalCommands(context.Background(), foreign.core.cmd, foreign.host.cmd); err == nil {
		t.Fatal("foreign original commands accepted")
	}
	if f.owner.sealed || f.owner.retired || f.owner.closed {
		t.Fatal("foreign constructor observation changed owner")
	}
	if err := f.owner.CheckOriginalCommands(context.Background(), f.core.cmd, f.host.cmd); err != nil {
		t.Fatal(err)
	}
	f.start(t)
	for side, cmd := range []*exec.Cmd{f.core.cmd, f.host.cmd} {
		data, err := f.owner.BootstrapEndpoint(context.Background(), cmd)
		if err != nil || data.Purpose != Purpose || data.Descriptor != 3 || data.Device != f.owner.ends[side].stamp.device || data.Inode != f.owner.ends[side].stamp.inode || data.Inode == 0 {
			t.Fatal("original live endpoint", data, err)
		}
	}
	if _, err := f.owner.BootstrapEndpoint(context.Background(), foreign.core.cmd); err == nil {
		t.Fatal("foreign command read endpoint")
	}
	if err := f.owner.Retire(); err != nil {
		t.Fatal(err)
	}
	if _, err := f.owner.BootstrapEndpoint(context.Background(), f.core.cmd); err == nil {
		t.Fatal("retired endpoint read")
	}
	f.wait(t, f.core)
	f.wait(t, f.host)
}

func TestAccountEngineLateRetireKeepsOriginalWaitDebt(t *testing.T) {
	for _, mode := range []string{"retired", "closed", "nil-context"} {
		t.Run(mode, func(t *testing.T) {
			f := newFixture(t)
			if err := f.owner.Seal(context.Background()); err != nil {
				t.Fatal(err)
			}
			for _, c := range []*childFixture{f.core, f.host} {
				if err := f.owner.BeforeStart(context.Background(), c.cmd); err != nil {
					t.Fatal(err)
				}
				if err := c.cmd.Start(); err != nil {
					t.Fatal(err)
				}
				c.started = true
			}
			ctx := context.Background()
			switch mode {
			case "retired":
				_ = f.owner.Retire()
			case "closed":
				if d, err := f.owner.Close(ctx); err != nil || !d.LocalComplete {
					t.Fatal(d, err)
				}
			case "nil-context":
				ctx = nil
			}
			if p, err := f.owner.Started(ctx, f.core.cmd); !errors.Is(err, ErrState) || p != nil {
				t.Fatal("late error minted port", p, err)
			}
			if err := f.owner.NativeStarted(ctx, f.host.cmd); !errors.Is(err, ErrState) {
				t.Fatal("late error presented ready host", err)
			}
			if f.owner.core.process != f.core.cmd.Process || f.owner.host.process != f.host.cmd.Process {
				t.Fatal("actual late process handles lost")
			}
			f.wait(t, f.core)
			f.wait(t, f.host)
			if !f.owner.core.waited || !f.owner.host.waited {
				t.Fatal("actual sole Wait debt not observed")
			}
		})
	}
}
