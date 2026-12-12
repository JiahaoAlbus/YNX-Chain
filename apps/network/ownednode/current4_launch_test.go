package ownednode

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"github.com/JiahaoAlbus/YNX-Chain/apps/network/internal/accountengine"
	"github.com/JiahaoAlbus/YNX-Chain/apps/network/internal/current4transport"
	"io"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"testing"
	"time"
)

func hostTestPin(b []byte) string { s := sha256.Sum256(b); return hex.EncodeToString(s[:]) }
func TestCurrent4FixedHostProfile(t *testing.T) {
	directory, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	helper := filepath.Join(directory, "ynx-network-helper")
	base := filepath.Join(directory, current4HostBundle, "Contents")
	if err = os.MkdirAll(filepath.Join(base, "MacOS"), 0700); err != nil {
		t.Fatal(err)
	}
	image := []byte("PUBLIC host bytes: provenance test only, never executed")
	info := []byte("PUBLIC independent Info bytes: not a Source grant")
	path := filepath.Join(base, "MacOS", current4HostExecutable)
	if err = os.WriteFile(path, image, 0700); err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(filepath.Join(base, "Info.plist"), info, 0600); err != nil {
		t.Fatal(err)
	}
	profile, err := OpenBundledCurrent4Host(helper, hostTestPin(image), hostTestPin(info))
	if err != nil {
		t.Fatal(err)
	}
	if profile.path != path || profile.unchanged() != nil {
		t.Fatal("fixed sibling binding failed")
	}
	if _, err = OpenBundledCurrent4Host(helper, hostTestPin(info), hostTestPin(info)); !errors.Is(err, ErrUnsafePath) {
		t.Fatal("wrong independent image admitted", err)
	}
	if err = os.Rename(path, path+".original"); err != nil {
		t.Fatal(err)
	}
	if err = os.Symlink(path+".original", path); err != nil {
		t.Fatal(err)
	}
	if err = profile.unchanged(); !errors.Is(err, ErrUnsafePath) {
		t.Fatal("replaced path admitted", err)
	}
	raw, err := os.ReadFile(path + ".original")
	if err != nil || string(raw) != string(image) {
		t.Fatal("original bytes not retained", err)
	}
}
func TestCurrent4NormalCallpointIsClosedWithoutObserver(t *testing.T) {
	ctx := context.Background()
	core := exec.Command("/not-executed")
	m := &Manager{}
	owner, err := m.prepareCurrent4Launch(ctx, core)
	if owner != nil || err != nil || core.Process != nil || core.Stdin != nil || len(core.ExtraFiles) != 0 {
		t.Fatal("absent optional host changed ordinary command", owner, err)
	}
	m.current4Host = &Current4Host{}
	owner, err = m.prepareCurrent4Launch(ctx, core)
	if owner != nil || !errors.Is(err, ErrOriginalReleaseMissing) || core.Process != nil || core.Stdin != nil || len(core.ExtraFiles) != 0 {
		t.Fatal("legacy CLI was guessed into a bootstrap", owner, err)
	}
}

// PUBLIC physical process only: no consensus App, account reader or Source is
// instantiated. This exercises the real normal Manager's stop/drain callpoint.
func TestOwnedNodeAccountPhysicalChild(t *testing.T) {
	if os.Getenv("YNX_PUBLIC_ACCOUNT_NODE_CHILD") != "1" {
		t.Skip("physical child only")
	}
	raw, err := io.ReadAll(io.LimitReader(os.Stdin, 14000))
	if err != nil || len(raw) < 16 || string(raw[:8]) != "YNC4LCH1" || raw[9] != 2 {
		t.Fatal("actual original v2 bootstrap missing", err)
	}
	stopped := make(chan os.Signal, 1)
	signal.Notify(stopped, os.Interrupt)
	defer signal.Stop(stopped)
	if err = os.WriteFile("PUBLIC-physical-alive", []byte("No App/Source/account proof"), 0600); err != nil {
		t.Fatal(err)
	}
	<-stopped
}
func TestCurrent4NormalAccountCallerDrainBeforeNodeStop(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	exe, err = filepath.EvalSymlinks(exe)
	if err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile(exe)
	if err != nil {
		t.Fatal(err)
	}
	pin := hostTestPin(raw)
	makeCmd := func() *exec.Cmd {
		dir, e := filepath.EvalSymlinks(t.TempDir())
		if e != nil {
			t.Fatal(e)
		}
		c := exec.Command(exe, "-test.run=^TestOwnedNodeAccountPhysicalChild$", "-test.count=1")
		c.Dir = dir
		c.Env = []string{"LC_ALL=C", "LANG=C", "YNX_PUBLIC_ACCOUNT_NODE_CHILD=1"}
		return c
	}
	core, native := makeCmd(), makeCmd()
	engine, err := accountengine.Prepare(ctx, core, pin)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = engine.AttachNativeHost(ctx, native, pin); err != nil {
		t.Fatal(err)
	}
	owner, err := current4transport.NewLaunchOwnerWithAccountEngine(ctx, current4transport.ChildSpec{Command: core, ImageSHA256: pin}, current4transport.ChildSpec{Command: native, ImageSHA256: pin}, engine)
	if owner != nil {
		defer owner.Stop(context.Background())
	}
	if err != nil {
		t.Fatal(err)
	}
	if err = owner.Start(ctx); err != nil {
		t.Fatal(err)
	}
	// Wait for the PUBLIC child to install its interrupt handler; startup pipe
	// delivery alone is not the handler's readiness acknowledgment.
	for _, c := range []*exec.Cmd{core, native} {
		for {
			if _, e := os.Stat(filepath.Join(c.Dir, "PUBLIC-physical-alive")); e == nil {
				break
			}
			select {
			case <-ctx.Done():
				t.Fatal(ctx.Err())
			case <-time.After(time.Millisecond):
			}
		}
	}
	running := &child{cmd: core, current4: owner, done: make(chan struct{})}
	m := &Manager{process: running, stopGrace: time.Second, accountEngine: true, state: persistentState{Stage: "running"}}
	port, err := m.OpenOriginalEnginePort(ctx)
	if err != nil {
		t.Fatal(err)
	}
	again, err := m.OpenOriginalEnginePort(ctx)
	if err != nil || again != port {
		t.Fatal("normal zero-selector getter replaced the owner", err)
	}
	lease, err := port.Borrow(ctx)
	if err != nil {
		t.Fatal(err)
	}
	blocked, stop := context.WithTimeout(ctx, 20*time.Millisecond)
	err = m.terminate(blocked, running)
	stop()
	if err == nil {
		t.Fatal("normal Node stopped before its original port user drained")
	}
	if alive, e := owner.ProducerRunning(ctx); !alive || e != nil {
		t.Fatal("drain timeout released/stopped original Node", alive, e)
	}
	if err = lease.Close(); err != nil {
		t.Fatal(err)
	}
	go func() { _ = owner.ProducerWait(context.Background()); close(running.done) }()
	if err = m.terminate(ctx, running); err != nil {
		t.Fatal(err)
	}
	select {
	case <-running.done:
	case <-ctx.Done():
		t.Fatal("sole actual producer Wait did not finish", ctx.Err())
	}
	t.Log("PUBLIC physical Node: actual normal getter retained SAME port; active local lease blocked Core interrupt; original lease drained before actual sole producer Wait. No account wire/Root/proof.")
}
