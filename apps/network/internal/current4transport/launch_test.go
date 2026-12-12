package current4transport

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/apps/network/localipc"
	"golang.org/x/sys/unix"
)

type publicBootstrap struct {
	role       byte
	fd         int
	generation uint64
	stamp      socketStamp
	identities [3]localipc.ProcessIdentity
}

// This test-only decoder independently inspects the fixed P09 launch capsule.
// It is not a production reader, Current4 codec, Root or Native six-function host.
func decodePublicBootstrap(raw []byte) (publicBootstrap, error) {
	var out publicBootstrap
	if len(raw) < 16 || string(raw[:8]) != "YNC4LCH1" || binary.BigEndian.Uint16(raw[8:10]) != 1 || raw[10] < 1 || raw[10] > 2 || raw[11] != 0 || int(binary.BigEndian.Uint32(raw[12:16])) != len(raw)-16 || len(raw) > 16+13312 {
		return out, ErrBootstrap
	}
	out.role = raw[10]
	r := bytes.NewReader(raw[16:])
	var fd uint32
	if binary.Read(r, binary.BigEndian, &fd) != nil || binary.Read(r, binary.BigEndian, &out.generation) != nil || binary.Read(r, binary.BigEndian, &out.stamp.device) != nil || binary.Read(r, binary.BigEndian, &out.stamp.inode) != nil {
		return out, ErrBootstrap
	}
	out.fd = int(fd)
	for i := range out.identities {
		var pid, uid uint32
		var start, path uint16
		var hash [32]byte
		if binary.Read(r, binary.BigEndian, &pid) != nil || binary.Read(r, binary.BigEndian, &uid) != nil || binary.Read(r, binary.BigEndian, &start) != nil || binary.Read(r, binary.BigEndian, &path) != nil {
			return out, ErrBootstrap
		}
		if _, err := io.ReadFull(r, hash[:]); err != nil {
			return out, err
		}
		b := make([]byte, int(start)+int(path))
		if _, err := io.ReadFull(r, b); err != nil {
			return out, err
		}
		out.identities[i] = localipc.ProcessIdentity{PID: int32(pid), UID: uid, StartIdentity: string(b[:start]), ImagePath: string(b[start:]), ImageSHA256: hex.EncodeToString(hash[:])}
	}
	if r.Len() != 0 {
		return out, ErrBootstrap
	}
	return out, nil
}
func TestCurrent4LaunchChild(t *testing.T) {
	role := os.Getenv("YNX_CURRENT4_LAUNCH_TEST_ROLE")
	if role == "" {
		t.Skip("PUBLIC original launch child only")
	}
	raw, err := io.ReadAll(io.LimitReader(os.Stdin, 16+13312+1))
	if err != nil {
		t.Fatal(err)
	}
	if role == "core" && len(raw) == 0 {
		waitMarker(t, "release-node")
		return
	} // PUBLIC ordinary process survives missing channel
	capsule, err := decodePublicBootstrap(raw)
	if err != nil {
		t.Fatal(err)
	}
	wantRole := byte(1)
	self := 1
	if role != "core" {
		wantRole = 2
		self = 2
	}
	if capsule.role != wantRole || capsule.fd < 3 || capsule.generation == 0 || capsule.identities[0].PID != int32(os.Getppid()) || capsule.identities[self].PID != int32(os.Getpid()) {
		t.Fatal("actual held child/bootstrap selection mismatch")
	}
	for _, identity := range capsule.identities {
		if err := localipc.CheckProcessIdentity(context.Background(), identity); err != nil {
			t.Fatal("actual process identity mismatch", err)
		}
	}
	unix.CloseOnExec(capsule.fd)
	stamp, err := inspectSocket(capsule.fd)
	if err != nil || stamp != capsule.stamp {
		t.Fatal("actual inherited socket stamp mismatch", err)
	}
	file := os.NewFile(uintptr(capsule.fd), "PUBLIC original launch inherited FD")
	defer file.Close()
	if err = os.WriteFile("observed-bootstrap.bin", raw, 0600); err != nil {
		t.Fatal(err)
	}
	if role == "core" {
		_, _ = io.Copy(file, file)
		waitMarker(t, "release-node") // channel EOF is not an ordinary Node quit
		return
	}
	if role == "exit" || role == "exit-zero" {
		waitMarker(t, "release-exit")
		if role == "exit-zero" {
			return
		}
		os.Exit(23)
	}
	payload := []byte("PUBLIC launch two actual children")
	if _, err = file.Write(payload); err != nil {
		t.Fatal(err)
	}
	got := make([]byte, len(payload))
	if _, err = io.ReadFull(file, got); err != nil || !bytes.Equal(got, payload) {
		t.Fatal("actual inherited channel I/O", err)
	}
	if err = os.WriteFile("io-done", got, 0600); err != nil {
		t.Fatal(err)
	}
	_, _ = io.Copy(io.Discard, file)
}
func publicLaunchCommand(t *testing.T, image, role string, extra int) *exec.Cmd {
	t.Helper()
	c := exec.Command(image, "-test.run=^TestCurrent4LaunchChild$", "--")
	c.Dir = canonicalTemp(t)
	c.Env = []string{"GOMAXPROCS=2", "YNX_CURRENT4_LAUNCH_TEST_ROLE=" + role}
	c.Stdout = io.Discard
	c.Stderr = io.Discard
	for range extra {
		f, err := os.Open(os.DevNull)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = f.Close() })
		c.ExtraFiles = append(c.ExtraFiles, f)
	}
	return c
}
func publicLaunch(t *testing.T, nativeRole string) (*LaunchOwner, *exec.Cmd, *exec.Cmd) {
	t.Helper()
	image, pin := testImage(t)
	core := publicLaunchCommand(t, image, "core", 2)
	native := publicLaunchCommand(t, image, nativeRole, 1)
	owner, err := NewLaunchOwner(context.Background(), ChildSpec{core, pin}, ChildSpec{native, pin})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = owner.Close(ctx)
	})
	return owner, core, native
}
func assertLaunchReleased(t *testing.T, o *LaunchOwner, core, native *exec.Cmd) {
	t.Helper()
	s := o.Status()
	if s.Transport.ChildWaitPending || !s.Transport.LocalClosed || s.Transport.RemoteCompletionKnown || s.ProductionAdmission {
		t.Fatalf("local release promoted or missing %+v", s)
	}
	for _, c := range []*exec.Cmd{core, native} {
		if c.Process != nil && c.ProcessState == nil {
			t.Fatal("held child was not actually Waited")
		}
	}
}
func TestCurrent4LaunchModule(t *testing.T) {
	t.Run("actual-launch-non3-FDs-identity-bootstrap-and-sole-owner-stop", func(t *testing.T) {
		owner, core, native := publicLaunch(t, "native")
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		if err := owner.Start(ctx); err != nil {
			cancel()
			t.Fatal(err)
		}
		cancel() // completed request cancellation must not auto-stop the persistent launch
		waitMarker(t, filepath.Join(native.Dir, "io-done"))
		s := owner.Status()
		if !s.BootstrapSent || s.CoreInheritedFD != 5 || s.NativeInheritedFD != 4 || s.Generation == 0 || s.ParentCreator.PID != int32(os.Getpid()) || s.CoreChild.PID != int32(core.Process.Pid) || s.NativeChild.PID != int32(native.Process.Pid) {
			t.Fatalf("actual launch DATA mismatch %+v", s)
		}
		for i, c := range []*exec.Cmd{core, native} {
			raw, err := os.ReadFile(filepath.Join(c.Dir, "observed-bootstrap.bin"))
			if err != nil {
				t.Fatal(err)
			}
			b, err := decodePublicBootstrap(raw)
			if err != nil || b.role != byte(i)+1 || b.generation != s.Generation || b.identities != [3]localipc.ProcessIdentity{s.ParentCreator, s.CoreChild, s.NativeChild} {
				t.Fatal("capsule differs from actual held identities", err)
			}
			if b.fd != []int{5, 4}[i] {
				t.Fatal("assumed descriptor3")
			}
		}
		stopCtx, stopCancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer stopCancel()
		_ = owner.Stop(stopCtx)
		if err := owner.Join(stopCtx); err != nil {
			t.Fatal(err)
		}
		assertLaunchReleased(t, owner, core, native)
		if err := owner.Start(context.Background()); !errors.Is(err, ErrState) {
			t.Fatal("launch replayed", err)
		}
	})
	t.Run("partial-first-child-start-command-mutation-preserves-firstcause", func(t *testing.T) {
		owner, core, native := publicLaunch(t, "native")
		native.Args = append(native.Args, "changed-after-seal")
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if err := owner.Start(ctx); !errors.Is(err, ErrCommand) {
			t.Fatal("changed original command accepted", err)
		}
		if core.Process == nil || native.Process != nil || owner.Status().FirstError != ErrCommand.Error() {
			t.Fatal("partial launch or first cause lost", owner.Status())
		}
		_ = owner.Stop(ctx)
		assertLaunchReleased(t, owner, core, native)
	})
	t.Run("native-channel-exit-preserves-ordinary-producer", func(t *testing.T) {
		for _, role := range []string{"exit-zero", "exit"} {
			t.Run(role, func(t *testing.T) {
				owner, core, native := publicLaunch(t, role)
				ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
				defer cancel()
				if err := owner.Start(ctx); err != nil {
					t.Fatal(err)
				}
				waitMarker(t, filepath.Join(native.Dir, "observed-bootstrap.bin"))
				if err := os.WriteFile(filepath.Join(native.Dir, "release-exit"), []byte("exit"), 0600); err != nil {
					t.Fatal(err)
				}
				waitErr := owner.NativeWait(ctx)
				if role == "exit" && (waitErr == nil || !strings.Contains(waitErr.Error(), "exit status 23")) {
					t.Fatal("actual native failure missing", waitErr)
				}
				if role == "exit-zero" && waitErr != nil {
					t.Fatal(waitErr)
				}
				_ = owner.CloseChannel(ctx)
				before := owner.Status()
				if before.Stopping || !before.ChannelClosed || !before.Transport.ChildWaitPending || before.Transport.RemoteCompletionKnown {
					t.Fatal("channel exit converted to ordinary Node stop", before)
				}
				if !before.NativeWaitComplete || before.CoreWaitComplete {
					t.Fatal("status converted native Wait into Core Wait", before)
				}
				live, liveErr := owner.ProducerRunning(ctx)
				if liveErr != nil || !live {
					t.Fatal("actual ProducerRunning failed", liveErr)
				}
				if err := localipc.CheckProcessIdentity(ctx, before.CoreChild); err != nil {
					t.Fatal("ordinary producer killed by native channel exit", err)
				}
				short, shortCancel := context.WithTimeout(ctx, 10*time.Millisecond)
				defer shortCancel()
				if err := owner.ManagerProducerWait(short); !errors.Is(err, ErrWaitPending) {
					t.Fatal("Native Wait reported producer completion", err)
				}
				if role == "exit" && !strings.Contains(owner.Status().FirstError, "exit status 23") {
					t.Fatal("actual peer failure lost", owner.Status())
				}
				_ = owner.Stop(ctx)
				assertLaunchReleased(t, owner, core, native)
			})
		}
	})
	t.Run("producer-exit-closes-and-reaps-native-only", func(t *testing.T) {
		owner, core, native := publicLaunch(t, "native")
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if err := owner.Start(ctx); err != nil {
			t.Fatal(err)
		}
		waitMarker(t, filepath.Join(native.Dir, "io-done"))
		// A real ordinary Node exit, not a channel EOF, ends its bound producer.
		if err := core.Process.Kill(); err != nil {
			t.Fatal(err)
		}
		if err := owner.ManagerProducerWait(ctx); err == nil {
			t.Fatal("actual producer failure lost")
		}
		_ = owner.NativeWait(ctx)
		_ = owner.CloseChannel(ctx)
		if err := owner.Join(ctx); err != nil {
			t.Fatal(err)
		}
		assertLaunchReleased(t, owner, core, native)
	})
	t.Run("manager-expected-producer-stop-zero-is-not-a-channel-firstcause", func(t *testing.T) {
		owner, core, native := publicLaunch(t, "native")
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if err := owner.Start(ctx); err != nil {
			t.Fatal(err)
		}
		waitMarker(t, filepath.Join(native.Dir, "io-done"))
		owner.ExpectProducerStop()
		live, err := owner.ProducerRunning(ctx)
		if err != nil || !live {
			t.Fatal("expect stop killed ordinary producer", err)
		}
		if err = os.WriteFile(filepath.Join(core.Dir, "release-node"), []byte("normal original node quit"), 0600); err != nil {
			t.Fatal(err)
		}
		if err = owner.ProducerWait(ctx); err != nil {
			t.Fatal("actual expected producer0 turned into failure", err)
		}
		if err = owner.Stop(ctx); err != nil {
			t.Fatal("expected Native forced LastExit became fake firstcause", err)
		}
		s := owner.Status()
		if !s.ExpectedProducerStop || s.UnexpectedProducerExit || s.FirstError != "" || s.ChannelFirstError != "" || s.ProducerExitError != "" {
			t.Fatal("normal expected stop classified as unexpected", s)
		}
		assertLaunchReleased(t, owner, core, native)
	})
	t.Run("constructor-wrong-pin-and-existing-stdin-do-not-start", func(t *testing.T) {
		image, pin := testImage(t)
		core := publicLaunchCommand(t, image, "core", 0)
		native := publicLaunchCommand(t, image, "native", 0)
		partial, err := NewLaunchOwner(context.Background(), ChildSpec{core, strings.Repeat("0", 64)}, ChildSpec{native, pin})
		if !errors.Is(err, ErrIdentity) || partial == nil || !partial.Status().Transport.LocalClosed || core.Process != nil || native.Process != nil {
			t.Fatal("bad pin lost partial or ran", err)
		}
		core = publicLaunchCommand(t, image, "core", 0)
		native = publicLaunchCommand(t, image, "native", 0)
		original := strings.NewReader("original stdin")
		core.Stdin = original
		refused, err := NewLaunchOwner(context.Background(), ChildSpec{core, pin}, ChildSpec{native, pin})
		if !errors.Is(err, ErrCommand) || refused != nil || core.Stdin != original || len(core.ExtraFiles) != 0 {
			t.Fatal("foreign stdin adopted", err)
		}
	})
	t.Run("cancelled-stop-retains-same-owner-until-actual-wait", func(t *testing.T) {
		owner, core, native := publicLaunch(t, "native")
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if err := owner.Start(ctx); err != nil {
			t.Fatal(err)
		}
		heldCore, heldNative := core.Process, native.Process
		already, cancelled := context.WithCancel(context.Background())
		cancelled()
		_ = owner.Stop(already)
		_ = owner.Stop(ctx)
		if err := owner.Join(ctx); err != nil {
			t.Fatal(err)
		}
		if core.Process != heldCore || native.Process != heldNative {
			t.Fatal("cleanup replaced original processes")
		}
		assertLaunchReleased(t, owner, core, native)
	})
	t.Run("bootstrap-exact-format-and-bounds", func(t *testing.T) {
		id := localipc.ProcessIdentity{PID: 1, UID: uint32(os.Geteuid()), StartIdentity: "PUBLIC:1", ImagePath: "/PUBLIC/executable", ImageSHA256: strings.Repeat("a", 64)}
		ids := launchIdentities{parent: id, core: id, native: id, inherited: [2]int{9, 17}}
		stamp := socketStamp{10, 20}
		raw, err := encodeOriginalBootstrap(Client, ids, stamp, 21)
		if err != nil {
			t.Fatal(err)
		}
		decoded, err := decodePublicBootstrap(raw)
		if err != nil || decoded.fd != 17 || decoded.role != 2 || decoded.stamp != stamp || decoded.generation != 21 {
			t.Fatal("mother field ordering/endian", err)
		}
		for _, mode := range []string{"role", "fd", "generation", "inode", "NUL", "control", "UTF8", "relative", "dotpath", "hash"} {
			t.Run(mode, func(t *testing.T) {
				bad := ids
				s := Client
				st := stamp
				g := uint64(21)
				switch mode {
				case "role":
					s = Side(8)
				case "fd":
					bad.inherited[Client] = 2
				case "generation":
					g = 0
				case "inode":
					st.inode = 0
				case "NUL":
					bad.parent.StartIdentity = "a\x00b"
				case "control":
					bad.core.ImagePath = "/a\nb"
				case "UTF8":
					bad.native.StartIdentity = string([]byte{255})
				case "relative":
					bad.core.ImagePath = "relative"
				case "dotpath":
					bad.native.ImagePath = "/a/../b"
				case "hash":
					bad.native.ImageSHA256 = strings.Repeat("A", 64)
				}
				if _, err := encodeOriginalBootstrap(s, bad, st, g); !errors.Is(err, ErrBootstrap) {
					t.Fatal("invalid capsule encoded", err)
				}
			})
		}
	})
}
