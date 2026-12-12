//go:build darwin || linux

package accountengine

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/apps/network/localipc"
	"golang.org/x/sys/unix"
)

// PUBLIC process-custody fixture. It is not a Core Node/Application, account,
// original Native EngineSource or proof handler; no account bytes are sent.
func TestPUBLICAccountEngineChild(t *testing.T) {
	if os.Getenv("YNX_PUBLIC_ACCOUNT_ENGINE_CHILD") != "1" {
		return
	}
	_, _ = io.Copy(io.Discard, os.Stdin)
	os.Exit(0)
}

type childFixture struct {
	cmd             *exec.Cmd
	read, write     *os.File
	started, waited bool
}
type fixture struct {
	owner      *EngineOwner
	core, host *childFixture
	pin        string
	port       *Port
}

func testImage(t *testing.T) (string, string) {
	t.Helper()
	file, e := os.Executable()
	if e != nil {
		t.Fatal(e)
	}
	file, e = filepath.EvalSymlinks(file)
	if e != nil {
		t.Fatal(e)
	}
	raw, e := os.ReadFile(file)
	if e != nil {
		t.Fatal(e)
	}
	sum := sha256.Sum256(raw)
	return file, hex.EncodeToString(sum[:])
}
func testChild(t *testing.T, path string) *childFixture {
	t.Helper()
	dir, e := filepath.EvalSymlinks(t.TempDir())
	if e != nil {
		t.Fatal(e)
	}
	read, write, e := os.Pipe()
	if e != nil {
		t.Fatal(e)
	}
	cmd := exec.Command(path, "-test.run=^TestPUBLICAccountEngineChild$")
	cmd.Dir = dir
	cmd.Env = []string{"PATH=/usr/bin:/bin", "YNX_PUBLIC_ACCOUNT_ENGINE_CHILD=1"}
	cmd.Stdin = read
	cmd.Stdout = io.Discard
	cmd.Stderr = io.Discard
	return &childFixture{cmd: cmd, read: read, write: write}
}
func newFixture(t *testing.T) *fixture {
	t.Helper()
	image, pin := testImage(t)
	f := &fixture{core: testChild(t, image), host: testChild(t, image), pin: pin}
	var e error
	f.owner, e = Prepare(context.Background(), f.core.cmd, pin)
	if e != nil {
		t.Fatal(e)
	}
	if _, e = f.owner.AttachNativeHost(context.Background(), f.host.cmd, pin); e != nil {
		t.Fatal(e)
	}
	t.Cleanup(func() {
		for _, c := range []*childFixture{f.core, f.host} {
			_ = c.write.Close()
			_ = c.read.Close()
			if c.started && !c.waited {
				_ = c.cmd.Process.Kill()
				err := c.cmd.Wait()
				c.waited = true
				if c == f.core {
					_ = f.owner.NodeWaited(c.cmd, err)
				} else {
					_ = f.owner.NativeWaited(c.cmd, err)
				}
			}
		}
		_, _ = f.owner.Close(context.Background())
	})
	return f
}
func (f *fixture) start(t *testing.T) {
	t.Helper()
	if e := f.owner.Seal(context.Background()); e != nil {
		t.Fatal(e)
	}
	for _, c := range []*childFixture{f.core, f.host} {
		if e := f.owner.BeforeStart(context.Background(), c.cmd); e != nil {
			t.Fatal(e)
		}
		if e := c.cmd.Start(); e != nil {
			t.Fatal(e)
		}
		c.started = true
		var e error
		if c == f.core {
			f.port, e = f.owner.Started(context.Background(), c.cmd)
		} else {
			e = f.owner.NativeStarted(context.Background(), c.cmd)
		}
		if e != nil {
			t.Fatal(e)
		}
	}
}
func (f *fixture) wait(t *testing.T, c *childFixture) {
	t.Helper()
	_ = c.write.Close()
	err := c.cmd.Wait()
	c.waited = true
	if err != nil {
		t.Fatal(err)
	}
	if c == f.core {
		err = f.owner.NodeWaited(c.cmd, err)
	} else {
		err = f.owner.NativeWaited(c.cmd, err)
	}
	if err != nil {
		t.Fatal(err)
	}
}

func TestAccountEnginePortRealChildrenPurposeAndSeparateEndpoint(t *testing.T) {
	f := newFixture(t)
	// An unrelated private purpose is appended afterwards, as Current4 is by
	// the normal launcher. It must not alias either account endpoint.
	fds, stamps, e := createPair()
	if e != nil {
		t.Fatal(e)
	}
	a, b := os.NewFile(uintptr(fds[0]), "PUBLIC-other-private-purpose"), os.NewFile(uintptr(fds[1]), "PUBLIC-other-private-purpose")
	defer a.Close()
	defer b.Close()
	f.core.cmd.ExtraFiles = append(f.core.cmd.ExtraFiles, a)
	f.host.cmd.ExtraFiles = append(f.host.cmd.ExtraFiles, b)
	coreFD, hostFD := f.owner.core.inherited.FD(), f.owner.host.inherited.FD()
	if coreFD != 3 || hostFD != 3 || stamps[0] == f.owner.ends[0].stamp || stamps[1] == f.owner.ends[1].stamp {
		t.Fatal("purposes not distinct")
	}
	f.start(t)
	data, e := f.port.CurrentData(context.Background())
	if e != nil {
		t.Fatal(e)
	}
	if data.Purpose != Purpose || data.Node.PID != int32(f.core.cmd.Process.Pid) || data.NativeHost.PID != int32(f.host.cmd.Process.Pid) || data.Node.PID == data.NativeHost.PID || data.Creator.PID != int32(os.Getpid()) || data.Node.StartIdentity == "" || data.Node.ImageSHA256 != f.pin || data.RootAdmission || data.SourceAdmission || data.ReadProofAvailable {
		t.Fatal("physical port fabricated authority or child", data)
	}
	buf := make([]byte, 1)
	if _, _, e = unix.Recvfrom(f.owner.ends[1].fd, buf, unix.MSG_DONTWAIT); e != unix.EAGAIN && e != unix.EWOULDBLOCK {
		t.Fatal("account proof bytes were invented", e)
	}
	drain, e := f.owner.DrainBeforeNodeClose(context.Background())
	if e != nil || !drain.LocalComplete || !drain.LocalUsersDrained || drain.RemoteCompletionKnown || drain.RemotePhysicalComplete {
		t.Fatal("local close promoted to remote completion", drain, e)
	}
	if e = localipc.CheckProcessIdentity(context.Background(), data.Node); e != nil {
		t.Fatal("port close killed/Waited ordinary Node", e)
	}
	if _, e = inspectSocket(int(a.Fd())); e != nil {
		t.Fatal("other purpose endpoint closed", e)
	}
	f.wait(t, f.core)
	f.wait(t, f.host)
	t.Log("PUBLIC owned Exec/Wait callbacks and independent account socketpair; no actual Core/account/Native/Root or proof protocol")
}

func TestAccountEngineLeaseCancellationAndPendingDebt(t *testing.T) {
	f := newFixture(t)
	f.start(t)
	lease, e := f.port.Borrow(context.Background())
	if e != nil {
		t.Fatal(e)
	}
	if _, e = f.port.Join(context.Background()); !errors.Is(e, ErrState) {
		t.Fatal("join before retire", e)
	}
	if e = f.port.Retire(); e != nil {
		t.Fatal(e)
	}
	select {
	case <-lease.Context().Done():
	case <-time.After(time.Second):
		t.Fatal("retire did not cancel actual local borrower")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Millisecond)
	defer cancel()
	drain, e := f.owner.DrainBeforeNodeClose(ctx)
	if !errors.Is(e, context.DeadlineExceeded) || drain.LocalComplete {
		t.Fatal("pending borrower debt hidden", drain, e)
	}
	if _, e = inspectSocket(f.owner.ends[1].fd); e != nil {
		t.Fatal("FD closed while caller still held lease", e)
	}
	if e = lease.Close(); e != nil {
		t.Fatal(e)
	}
	if e = lease.Close(); e != nil {
		t.Fatal(e)
	}
	drain, e = f.port.Join(context.Background())
	if e != nil || !drain.LocalUsersDrained || drain.LocalComplete {
		t.Fatal("Join silently closed endpoints", drain, e)
	}
	drain, e = f.port.Close(context.Background())
	if e != nil || !drain.LocalComplete || drain.RemoteCompletionKnown {
		t.Fatal(drain, e)
	}
	if _, e = f.port.Borrow(context.Background()); !errors.Is(e, ErrRetired) {
		t.Fatal("retired port rearmed", e)
	}
	f.wait(t, f.core)
	f.wait(t, f.host)
}

func TestAccountEngineSealedOriginalCommandsAndAliasRejection(t *testing.T) {
	t.Run("mutations-and-clone", func(t *testing.T) {
		f := newFixture(t)
		if e := f.owner.Seal(context.Background()); e != nil {
			t.Fatal(e)
		}
		original := append([]string{}, f.core.cmd.Args...)
		f.core.cmd.Args = append(f.core.cmd.Args, "PUBLIC-unreviewed")
		if e := f.owner.BeforeStart(context.Background(), f.core.cmd); e == nil {
			t.Fatal("argv mutated")
		}
		f.core.cmd.Args = original
		clone := *f.core.cmd
		if e := f.owner.BeforeStart(context.Background(), &clone); e == nil {
			t.Fatal("Cmd identity replaced")
		}
		if _, e := f.owner.Started(context.Background(), f.host.cmd); e == nil {
			t.Fatal("wrong original Core child accepted")
		}
		if e := f.owner.NodeWaited(f.core.cmd, nil); e == nil {
			t.Fatal("Wait fabricated before real process")
		}
		if e := f.owner.BeforeStart(context.Background(), f.core.cmd); e != nil {
			t.Fatal(e)
		}
	})
	t.Run("duplicate-and-opposite-extra", func(t *testing.T) {
		f := newFixture(t)
		f.core.cmd.ExtraFiles = append(f.core.cmd.ExtraFiles, f.owner.ends[1].file)
		if e := f.owner.Seal(context.Background()); e == nil {
			t.Fatal("opposite purpose side leaked to Core")
		}
	})
	t.Run("wrong-pin-zero-port", func(t *testing.T) {
		image, _ := testImage(t)
		c := testChild(t, image)
		defer c.read.Close()
		defer c.write.Close()
		if o, e := Prepare(context.Background(), c.cmd, "0000000000000000000000000000000000000000000000000000000000000000"); e == nil || o != nil || len(c.cmd.ExtraFiles) != 0 {
			t.Fatal("wrong image acquired port", e)
		}
		var forged Port
		if e := json.Unmarshal([]byte(`{"engineReference":"invented","owner":{}}`), &forged); e != nil {
			t.Fatal(e)
		}
		if _, e := forged.CurrentData(context.Background()); e == nil {
			t.Fatal("JSON minted opaque port")
		}
	})
}

func TestAccountEnginePartialStartAndOriginalExit(t *testing.T) {
	t.Run("canceled-after-exec-retains-owner", func(t *testing.T) {
		f := newFixture(t)
		if e := f.owner.Seal(context.Background()); e != nil {
			t.Fatal(e)
		}
		if e := f.owner.BeforeStart(context.Background(), f.core.cmd); e != nil {
			t.Fatal(e)
		}
		if e := f.core.cmd.Start(); e != nil {
			t.Fatal(e)
		}
		f.core.started = true
		ctx, cancel := context.WithCancel(context.Background())
		cancel()
		if port, e := f.owner.Started(ctx, f.core.cmd); e == nil || port != nil || f.owner.core.process != f.core.cmd.Process {
			t.Fatal("late partial process lost", e)
		}
		if d, _ := f.owner.Close(context.Background()); !d.LocalComplete || d.RemoteCompletionKnown {
			t.Fatal(d)
		}
		f.wait(t, f.core)
	})
	t.Run("actual-node-exit-cancels-lease", func(t *testing.T) {
		f := newFixture(t)
		f.start(t)
		lease, e := f.port.Borrow(context.Background())
		if e != nil {
			t.Fatal(e)
		}
		f.wait(t, f.core)
		select {
		case <-lease.Context().Done():
		case <-time.After(time.Second):
			t.Fatal("Node exit failed to retire old port")
		}
		lease.Close()
		if _, e = f.port.CurrentData(context.Background()); !errors.Is(e, ErrRetired) {
			t.Fatal("exited original node still current", e)
		}
		if _, e = f.owner.Started(context.Background(), f.core.cmd); e == nil {
			t.Fatal("same owner rebound after exit")
		}
		f.wait(t, f.host)
	})
}

func TestAccountEngineWrongHeldIdentityCreatorAndConcurrentRetire(t *testing.T) {
	for _, mode := range []string{"held-actual-other-child", "kernel-creator"} {
		t.Run(mode, func(t *testing.T) {
			f := newFixture(t)
			f.start(t)
			if mode == "held-actual-other-child" {
				original := f.owner.core.identity
				f.owner.core.identity = f.owner.host.identity
				if _, e := f.port.CurrentData(context.Background()); !errors.Is(e, ErrIdentity) {
					t.Fatal("same-UID other actual child accepted as Node", e)
				}
				f.owner.core.identity = original
			} else {
				creator := f.owner.creator
				f.owner.creator.PID++
				if _, e := f.port.CurrentData(context.Background()); !errors.Is(e, ErrCustody) {
					t.Fatal("wrong kernel creator PID accepted", e)
				}
				f.owner.creator = creator
			}
			// A detected mismatch is terminal. No reset/rebind or current call renews it.
			if _, e := f.port.CurrentData(context.Background()); !errors.Is(e, ErrRetired) {
				t.Fatal("identity failure rearmed port", e)
			}
			var wg sync.WaitGroup
			for i := 0; i < 4; i++ {
				wg.Add(1)
				go func() { defer wg.Done(); _ = f.port.Retire(); _, _ = f.port.Join(context.Background()) }()
			}
			wg.Wait()
			f.wait(t, f.core)
			f.wait(t, f.host)
		})
	}
}
