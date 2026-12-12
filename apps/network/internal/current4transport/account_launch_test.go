package current4transport

import (
	"context"
	"encoding/binary"
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/apps/network/internal/accountengine"
	"github.com/JiahaoAlbus/YNX-Chain/apps/network/localipc"
	"golang.org/x/sys/unix"
)

type publicAccountBootstrap struct {
	original publicBootstrap
	account  accountengine.BootstrapData
}

func decodePublicAccountBootstrap(raw []byte) (publicAccountBootstrap, error) {
	var out publicAccountBootstrap
	if len(raw) < 16+24 || binary.BigEndian.Uint16(raw[8:10]) != 2 || int(binary.BigEndian.Uint32(raw[12:16])) != len(raw)-16 {
		return out, ErrBootstrap
	}
	suffix := raw[len(raw)-24:]
	if binary.BigEndian.Uint32(suffix[:4]) != 1 {
		return out, ErrBootstrap
	}
	copyV1 := append([]byte(nil), raw[:len(raw)-24]...)
	binary.BigEndian.PutUint16(copyV1[8:10], 1)
	binary.BigEndian.PutUint32(copyV1[12:16], uint32(len(copyV1)-16))
	original, err := decodePublicBootstrap(copyV1)
	if err != nil {
		return out, err
	}
	out.original = original
	out.account = accountengine.BootstrapData{Purpose: accountengine.Purpose, Descriptor: int(binary.BigEndian.Uint32(suffix[4:8])), Device: binary.BigEndian.Uint64(suffix[8:16]), Inode: binary.BigEndian.Uint64(suffix[16:24])}
	return out, nil
}

// PUBLIC two-port child only: no account selector, OPEN or proof request is
// sent by this Go fixture. The account descriptor is identity/custody checked.
func TestCurrent4AccountLaunchChild(t *testing.T) {
	role := os.Getenv("YNX_CURRENT4_ACCOUNT_TEST_ROLE")
	if role == "" {
		t.Skip("PUBLIC account launch child only")
	}
	raw, err := io.ReadAll(io.LimitReader(os.Stdin, 16+13312+1))
	if err != nil {
		t.Fatal(err)
	}
	b, err := decodePublicAccountBootstrap(raw)
	if err != nil {
		t.Fatal(err)
	}
	self := 2
	wantRole := byte(2)
	if role == "core" {
		self = 1
		wantRole = 1
	}
	if b.original.role != wantRole || b.original.identities[self].PID != int32(os.Getpid()) || b.original.identities[0].PID != int32(os.Getppid()) || b.original.fd == b.account.Descriptor {
		t.Fatal("same-child bootstrap identity mismatch")
	}
	for _, id := range b.original.identities {
		if err := localipc.CheckProcessIdentity(context.Background(), id); err != nil {
			t.Fatal(err)
		}
	}
	for _, entry := range []struct {
		fd    int
		stamp socketStamp
	}{{b.original.fd, b.original.stamp}, {b.account.Descriptor, socketStamp{b.account.Device, b.account.Inode}}} {
		unix.CloseOnExec(entry.fd)
		stamp, err := inspectSocket(entry.fd)
		if err != nil || stamp != entry.stamp {
			t.Fatal("actual separate purpose descriptor/stamp", err)
		}
	}
	if b.original.stamp == (socketStamp{b.account.Device, b.account.Inode}) {
		t.Fatal("account inherited Current4 socket alias")
	}
	c4 := os.NewFile(uintptr(b.original.fd), "PUBLIC Current4 inherited endpoint")
	defer c4.Close()
	account := os.NewFile(uintptr(b.account.Descriptor), "PUBLIC account inherited endpoint")
	defer account.Close()
	if err = os.WriteFile("observed-bootstrap.bin", raw, 0600); err != nil {
		t.Fatal(err)
	}
	if role == "core" {
		done := make(chan struct{})
		go func() { _, _ = io.Copy(io.Discard, account); close(done) }()
		_, _ = io.Copy(c4, c4)
		<-done
		waitMarker(t, "release-node")
		return
	}
	if role == "exit" {
		waitMarker(t, "release-exit")
		os.Exit(23)
	}
	payload := []byte("PUBLIC C4 bytes; account wire untouched")
	if _, err = c4.Write(payload); err != nil {
		t.Fatal(err)
	}
	got := make([]byte, len(payload))
	if _, err = io.ReadFull(c4, got); err != nil || string(got) != string(payload) {
		t.Fatal(err)
	}
	if err = os.WriteFile("io-done", got, 0600); err != nil {
		t.Fatal(err)
	}
	_, _ = io.Copy(io.Discard, c4)
}
func publicAccountCommands(t *testing.T, role string) (*exec.Cmd, *exec.Cmd, string) {
	t.Helper()
	image, pin := testImage(t)
	var out [2]*exec.Cmd
	for i, r := range []string{"core", role} {
		c := exec.Command(image, "-test.run=^TestCurrent4AccountLaunchChild$", "--")
		c.Dir = canonicalTemp(t)
		c.Env = []string{"GOMAXPROCS=2", "YNX_CURRENT4_ACCOUNT_TEST_ROLE=" + r}
		c.Stdout = io.Discard
		c.Stderr = io.Discard
		for range i + 1 {
			f, err := os.Open(os.DevNull)
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { _ = f.Close() })
			c.ExtraFiles = append(c.ExtraFiles, f)
		}
		out[i] = c
	}
	return out[0], out[1], pin
}
func prepareAccount(t *testing.T, core, native *exec.Cmd, pin string) *accountengine.EngineOwner {
	t.Helper()
	a, err := accountengine.Prepare(context.Background(), core, pin)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = a.AttachNativeHost(context.Background(), native, pin); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_, _ = a.Close(ctx)
	})
	return a
}
func composedAccount(t *testing.T, role string) (*LaunchOwner, *exec.Cmd, *exec.Cmd, *accountengine.EngineOwner) {
	t.Helper()
	core, native, pin := publicAccountCommands(t, role)
	a := prepareAccount(t, core, native, pin)
	o, err := NewLaunchOwnerWithAccountEngine(context.Background(), ChildSpec{core, pin}, ChildSpec{native, pin}, a)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = o.Stop(ctx)
	})
	return o, core, native, a
}
func TestCurrent4AccountLaunchModule(t *testing.T) {
	t.Run("actual-v2-two-purpose-FDs-and-strong-zero-selector-port", func(t *testing.T) {
		o, core, native, a := composedAccount(t, "native")
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if _, err := o.AccountEnginePort(ctx); err == nil {
			t.Fatal("port minted before actual child")
		}
		if err := o.Start(ctx); err != nil {
			t.Fatal(err)
		}
		waitMarker(t, filepath.Join(native.Dir, "io-done"))
		port, err := o.AccountEnginePort(ctx)
		if err != nil {
			t.Fatal(err)
		}
		same, err := o.AccountEnginePort(ctx)
		if err != nil || same != port {
			t.Fatal("getter replaced original Port", err)
		}
		data, err := port.CurrentData(ctx)
		if err != nil || data.Purpose != accountengine.Purpose || !data.NativeHostStarted || data.RootAdmission || data.SourceAdmission || data.ReadProofAvailable {
			t.Fatal("port DATA promoted or not actual", err, data)
		}
		for i, c := range []*exec.Cmd{core, native} {
			raw, err := os.ReadFile(filepath.Join(c.Dir, "observed-bootstrap.bin"))
			if err != nil {
				t.Fatal(err)
			}
			b, err := decodePublicAccountBootstrap(raw)
			if err != nil {
				t.Fatal(err)
			}
			meta, err := a.BootstrapEndpoint(ctx, c)
			if err != nil || meta != b.account {
				t.Fatal("capsule differs from actual original account endpoint", err)
			}
			if b.account.Descriptor != []int{4, 5}[i] || b.original.fd != []int{5, 6}[i] {
				t.Fatal("assumed FD3 or purpose collision", b)
			}
		}
		_ = o.Stop(ctx)
		assertLaunchReleased(t, o, core, native)
		drain := o.Status().AccountLocalDrain
		if !drain.LocalUsersDrained || !drain.LocalComplete || drain.RemoteCompletionKnown || drain.RemotePhysicalComplete {
			t.Fatal("local physical drain promoted", drain)
		}
	})
	t.Run("local-borrow-must-really-close-before-producer-stop", func(t *testing.T) {
		o, core, native, _ := composedAccount(t, "native")
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if err := o.Start(ctx); err != nil {
			t.Fatal(err)
		}
		port, err := o.AccountEnginePort(ctx)
		if err != nil {
			t.Fatal(err)
		}
		lease, err := port.Borrow(ctx)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = lease.Close() })
		short, shortCancel := context.WithTimeout(ctx, 10*time.Millisecond)
		defer shortCancel()
		if err = o.Stop(short); !errors.Is(err, accountengine.ErrBusy) {
			t.Fatal("unreturned local borrow treated as drained", err)
		}
		select {
		case <-lease.Context().Done():
		default:
			t.Fatal("stop did not cancel same original lease")
		}
		if live, err := o.ProducerRunning(ctx); err != nil || !live {
			t.Fatal("Core stopped before same lease Close", err)
		}
		if _, err = o.AccountEnginePort(ctx); err == nil {
			t.Fatal("retired port made current")
		}
		if err = lease.Close(); err != nil {
			t.Fatal(err)
		}
		_ = o.Stop(ctx)
		assertLaunchReleased(t, o, core, native)
	})
	t.Run("native-exit-retires-account-without-stopping-ordinary-core", func(t *testing.T) {
		o, core, native, _ := composedAccount(t, "exit")
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if err := o.Start(ctx); err != nil {
			t.Fatal(err)
		}
		waitMarker(t, filepath.Join(native.Dir, "observed-bootstrap.bin"))
		port, err := o.AccountEnginePort(ctx)
		if err != nil {
			t.Fatal(err)
		}
		lease, err := port.Borrow(ctx)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = lease.Close() })
		if err = os.WriteFile(filepath.Join(native.Dir, "release-exit"), []byte("exit"), 0600); err != nil {
			t.Fatal(err)
		}
		if err = o.NativeWait(ctx); err == nil {
			t.Fatal("actual Native23 exit lost")
		}
		select {
		case <-lease.Context().Done():
		case <-ctx.Done():
			t.Fatal("account borrow not retired by native exit")
		}
		if _, err = o.AccountEnginePort(ctx); err == nil {
			t.Fatal("Native exited but account Port still current")
		}
		if live, err := o.ProducerRunning(ctx); err != nil || !live {
			t.Fatal("ordinary Core killed by Native23", err)
		}
		_ = lease.Close()
		_ = o.Stop(ctx)
		assertLaunchReleased(t, o, core, native)
	})
	t.Run("foreign-owner-refused-without-seal-or-close", func(t *testing.T) {
		core, native, pin := publicAccountCommands(t, "native")
		foreignCore, foreignNative, _ := publicAccountCommands(t, "native")
		foreign := prepareAccount(t, foreignCore, foreignNative, pin)
		before := len(core.ExtraFiles)
		got, err := NewLaunchOwnerWithAccountEngine(context.Background(), ChildSpec{core, pin}, ChildSpec{native, pin}, foreign)
		if got != nil || err == nil || len(core.ExtraFiles) != before || core.Stdin != nil {
			t.Fatal("foreign owner adopted or commands mutated", err)
		}
		if err = foreign.CheckOriginalCommands(context.Background(), foreignCore, foreignNative); err != nil {
			t.Fatal("foreign owner sealed/closed on refused composition", err)
		}
	})
	t.Run("duplicate-account-endpoint-refused-before-any-child", func(t *testing.T) {
		core, native, pin := publicAccountCommands(t, "native")
		a := prepareAccount(t, core, native, pin)
		index := a.CoreInheritance().FD() - 3
		core.ExtraFiles = append(core.ExtraFiles, core.ExtraFiles[index])
		o, err := NewLaunchOwnerWithAccountEngine(context.Background(), ChildSpec{core, pin}, ChildSpec{native, pin}, a)
		if err == nil || o == nil || core.Process != nil || native.Process != nil {
			t.Fatal("account alias launched or partial owner lost", err)
		}
		_ = o.Stop(context.Background())
	})
	t.Run("v1-exact-preserved-and-v2-exact24-boundaries", func(t *testing.T) {
		id := localipc.ProcessIdentity{PID: 1, UID: uint32(os.Geteuid()), StartIdentity: "PUBLIC", ImagePath: "/PUBLIC/image", ImageSHA256: strings.Repeat("a", 64)}
		ids := launchIdentities{id, id, id, [2]int{7, 8}}
		stamp := socketStamp{9, 10}
		a := accountengine.BootstrapData{Descriptor: 4, Device: 11, Inode: 12, Purpose: accountengine.Purpose}
		old, err := encodeOriginalBootstrap(Producer, ids, stamp, 13)
		if err != nil {
			t.Fatal(err)
		}
		v2, err := encodeAccountBootstrap(Producer, ids, stamp, 13, a)
		if err != nil {
			t.Fatal(err)
		}
		if len(v2) != len(old)+24 || binary.BigEndian.Uint16(old[8:10]) != 1 || binary.BigEndian.Uint16(v2[8:10]) != 2 {
			t.Fatal("v1 format changed or v2 not24")
		}
		prefix := append([]byte(nil), v2[:len(old)]...)
		binary.BigEndian.PutUint16(prefix[8:10], 1)
		binary.BigEndian.PutUint32(prefix[12:16], uint32(len(old)-16))
		if string(prefix) != string(old) {
			t.Fatal("v2 changed original identity prefix")
		}
		b, err := decodePublicAccountBootstrap(v2)
		if err != nil || b.account != a {
			t.Fatal("v2 exact endpoint bytes", err)
		}
		for _, mode := range []string{"purpose", "small-fd", "same-fd", "zero-inode", "same-socket"} {
			t.Run(mode, func(t *testing.T) {
				bad := a
				switch mode {
				case "purpose":
					bad.Purpose = "other"
				case "small-fd":
					bad.Descriptor = 2
				case "same-fd":
					bad.Descriptor = 7
				case "zero-inode":
					bad.Inode = 0
				case "same-socket":
					bad.Device = stamp.device
					bad.Inode = stamp.inode
				}
				if _, err := encodeAccountBootstrap(Producer, ids, stamp, 13, bad); !errors.Is(err, ErrBootstrap) {
					t.Fatal("invalid account capsule encoded", err)
				}
			})
		}
	})
}
