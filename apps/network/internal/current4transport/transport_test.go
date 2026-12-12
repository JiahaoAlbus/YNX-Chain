package current4transport

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"golang.org/x/sys/unix"
)

// Child roles are PUBLIC byte-pipe controls in the already-built Go test image.
// They are neither Core/App producers nor Native Current4 clients. No production
// entry, permission, policy, signer or alternate wire codec is implemented here.
func TestCurrent4TransportChild(t *testing.T) {
	role := os.Getenv("YNX_CURRENT4_TEST_ROLE")
	if role == "" {
		t.Skip("controlled child only")
	}
	if role == "creation-failure" {
		var old unix.Rlimit
		if err := unix.Getrlimit(unix.RLIMIT_NOFILE, &old); err != nil {
			t.Fatal(err)
		}
		low := old
		low.Cur = 3
		if err := unix.Setrlimit(unix.RLIMIT_NOFILE, &low); err != nil {
			t.Fatal(err)
		}
		_, _, err := createSocketPair()
		restore := unix.Setrlimit(unix.RLIMIT_NOFILE, &old)
		if err == nil || restore != nil {
			t.Fatal("controlled EMFILE guard not exercised", err, restore)
		}
		input, readErr := io.ReadAll(os.Stdin)
		if readErr != nil || string(input) != "stdin-survives" {
			t.Fatal("failed socketpair closed foreign stdin", readErr)
		}
		return
	}
	last := os.Args[len(os.Args)-1]
	fd, err := strconv.Atoi(strings.TrimPrefix(last, "fd:"))
	if err != nil || fd < 3 {
		t.Fatal("fixture inheritance metadata")
	}
	unix.CloseOnExec(fd)
	file := os.NewFile(uintptr(fd), "controlled-original-inherited-fd")
	defer file.Close()
	if err = os.WriteFile("ready", []byte("PUBLIC child alive"), 0600); err != nil {
		t.Fatal(err)
	}
	switch role {
	case "echo":
		_, _ = io.Copy(file, file)
	case "client":
		payload := []byte("YNC4 PUBLIC TRANSPORT BYTES ONLY")
		if _, err = file.Write(payload); err != nil {
			t.Fatal(err)
		}
		got := make([]byte, len(payload))
		if _, err = io.ReadFull(file, got); err != nil || !bytes.Equal(got, payload) {
			t.Fatal("original inherited endpoints did not connect", err)
		}
		if err = os.WriteFile("io-done", got, 0600); err != nil {
			t.Fatal(err)
		}
		_, _ = io.Copy(io.Discard, file)
	case "exit-error":
		waitMarker(t, "release-exit")
		os.Exit(23)
	default:
		_, _ = io.Copy(io.Discard, file)
	}
}
func canonicalTemp(t *testing.T) string {
	t.Helper()
	p, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	return p
}
func testImage(t *testing.T) (string, string) {
	t.Helper()
	path, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	path, err = filepath.EvalSymlinks(path)
	if err != nil {
		t.Fatal(err)
	}
	file, err := os.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	h := sha256.New()
	_, err = io.Copy(h, file)
	_ = file.Close()
	if err != nil {
		t.Fatal(err)
	}
	return path, hex.EncodeToString(h.Sum(nil))
}
func fixtureCommand(t *testing.T, image, role string) *exec.Cmd {
	t.Helper()
	cmd := exec.Command(image, "-test.run=^TestCurrent4TransportChild$", "--")
	cmd.Dir = canonicalTemp(t)
	cmd.Env = []string{"GOMAXPROCS=2", "YNX_CURRENT4_TEST_ROLE=" + role}
	cmd.Stdout = io.Discard
	cmd.Stderr = io.Discard
	return cmd
}
func waitMarker(t *testing.T, path string) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	for {
		if _, err := os.Stat(path); err == nil {
			return
		}
		select {
		case <-ctx.Done():
			t.Fatal("child barrier not observed", path)
		case <-time.After(2 * time.Millisecond):
		}
	}
}
func startChild(t *testing.T, p *Pair, c *exec.Cmd) {
	t.Helper()
	if err := p.BeforeStart(context.Background(), c); err != nil {
		t.Fatal(err)
	}
	if err := c.Start(); err != nil {
		t.Fatal(err)
	}
	if err := p.Started(context.Background(), c); err != nil {
		_ = c.Process.Kill()
		w := c.Wait()
		_ = p.Waited(c, w)
		t.Fatal(err)
	}
	waitMarker(t, filepath.Join(c.Dir, "ready"))
}
func ownerWait(t *testing.T, p *Pair, c *exec.Cmd) {
	t.Helper()
	err := c.Wait()
	if err != nil {
		t.Errorf("controlled child Wait: %v", err)
	}
	if e := p.Waited(c, err); e != nil {
		t.Error(e)
	}
}
func testPair(t *testing.T) (*Pair, string, string) {
	t.Helper()
	image, pin := testImage(t)
	p, err := New(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = p.CloseLocal(context.Background()) })
	return p, image, pin
}
func bindLocalChild(t *testing.T, p *Pair, image, pin string) (*exec.Cmd, Inheritance) {
	t.Helper()
	c := fixtureCommand(t, image, "echo")
	in, err := p.AttachChild(context.Background(), Producer, c, pin)
	if err != nil {
		t.Fatal(err)
	}
	c.Args = append(c.Args, "fd:"+strconv.Itoa(in.FD()))
	if err = p.BindLocal(context.Background(), Client, pin); err != nil {
		t.Fatal(err)
	}
	return c, in
}

type publicNativeCustody struct {
	file    *os.File
	entries atomic.Int32
	entered chan struct{}
	release chan struct{}
	failure error
}

func (n *publicNativeCustody) CloseLocal(ctx context.Context) (bool, error) {
	n.entries.Add(1)
	if n.entered != nil {
		close(n.entered)
	}
	if n.release != nil {
		select {
		case <-n.release:
		case <-ctx.Done():
			return false, ctx.Err()
		}
	}
	err := n.file.Close()
	return true, errors.Join(n.failure, err)
}

func TestCurrent4TransportModule(t *testing.T) {
	t.Run("actual-socket-stamps-cloexec-and-creation-failure", func(t *testing.T) {
		p, image, _ := testPair(t)
		t.Logf("actual stamps producer=%+v client=%+v", p.ends[0].stamp, p.ends[1].stamp)
		if p.ends[0].stamp.inode == 0 || p.ends[1].stamp.inode == 0 || p.ends[0].stamp == p.ends[1].stamp {
			t.Fatal("platform socket identity unavailable")
		}
		for _, e := range p.ends {
			if err := e.checkSocket(); err != nil {
				t.Fatal(err)
			}
		}
		c := fixtureCommand(t, image, "creation-failure")
		c.Stdin = strings.NewReader("stdin-survives")
		c.Stdout, c.Stderr = nil, nil
		if raw, err := c.CombinedOutput(); err != nil {
			t.Fatalf("isolated failure guard: %v %s", err, raw)
		}
	})
	t.Run("two-real-children-inherit-only-original-end-and-owner-waits", func(t *testing.T) {
		p, image, pin := testPair(t)
		producer, client := fixtureCommand(t, image, "echo"), fixtureCommand(t, image, "client")
		for _, v := range []struct {
			side Side
			cmd  *exec.Cmd
		}{{Producer, producer}, {Client, client}} {
			in, err := p.AttachChild(context.Background(), v.side, v.cmd, pin)
			if err != nil {
				t.Fatal(err)
			}
			v.cmd.Args = append(v.cmd.Args, "fd:"+strconv.Itoa(in.FD()))
		}
		if err := p.Seal(context.Background()); err != nil {
			t.Fatal(err)
		}
		startChild(t, p, producer)
		startChild(t, p, client)
		waitMarker(t, filepath.Join(client.Dir, "io-done"))
		if err := p.Check(context.Background()); err != nil {
			t.Fatal(err)
		}
		if err := p.Waited(producer, nil); !errors.Is(err, ErrCommand) {
			t.Fatal("unperformed Wait accepted", err)
		}
		if err := p.CloseLocal(context.Background()); err != nil {
			t.Fatal(err)
		}
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Millisecond)
		defer cancel()
		if err := p.JoinChildren(ctx); !errors.Is(err, ErrWaitPending) {
			t.Fatal("EOF/exit used as reap notification", err)
		}
		ownerWait(t, p, producer)
		ownerWait(t, p, client)
		if err := p.JoinChildren(context.Background()); err != nil {
			t.Fatal(err)
		}
		status := p.Status()
		if !status.LocalClosed || status.ChildWaitPending || status.RemoteCompletionKnown || status.ProductionAdmission {
			t.Fatalf("local close became remote authority %+v", status)
		}
		if _, err := p.AttachChild(context.Background(), Producer, fixtureCommand(t, image, "echo"), pin); err == nil {
			t.Fatal("closed pair reset")
		}
	})
	t.Run("normal-local-native-entry-missing-retains-original-custody", func(t *testing.T) {
		p, image, pin := testPair(t)
		child, _ := bindLocalChild(t, p, image, pin)
		if err := p.Seal(context.Background()); err != nil {
			t.Fatal(err)
		}
		startChild(t, p, child)
		if err := p.AdoptLocal(context.Background(), Client); !errors.Is(err, ErrNativeEntryMissing) {
			t.Fatal("missing actual six-function entry enabled", err)
		}
		if p.Status().LocalNativeDebt || p.ends[Client].fd < 0 {
			t.Fatal("deny transferred original FD")
		}
		if err := p.CloseLocal(context.Background()); err != nil {
			t.Fatal(err)
		}
		ownerWait(t, p, child)
	})
	t.Run("local-native-actual-fd-transfer-partial-before-error", func(t *testing.T) {
		p, image, pin := testPair(t)
		p.controlled = true
		var native *publicNativeCustody
		denied := errors.New("PUBLIC partial denial")
		p.factory = func(_ context.Context, fd int) (NativeCustody, error) {
			_ = unix.SetNonblock(fd, true)
			native = &publicNativeCustody{file: os.NewFile(uintptr(fd), "PUBLIC original native-owned FD")}
			return native, denied
		}
		child, _ := bindLocalChild(t, p, image, pin)
		if err := p.Seal(context.Background()); err != nil {
			t.Fatal(err)
		}
		startChild(t, p, child)
		if err := p.AdoptLocal(context.Background(), Client); !errors.Is(err, denied) {
			t.Fatal(err)
		}
		if !p.Status().LocalNativeDebt || p.ends[Client].fd != -1 {
			t.Fatal("partial native owner discarded")
		}
		if err := p.AdoptLocal(context.Background(), Client); !errors.Is(err, ErrState) {
			t.Fatal("same FD recaptured", err)
		}
		if err := p.CloseLocal(context.Background()); !errors.Is(err, denied) {
			t.Fatal("first denial lost", err)
		}
		ownerWait(t, p, child)
		s := p.Status()
		if !s.LocalClosed || s.LocalNativeDebt || s.RemoteCompletionKnown || native.entries.Load() != 1 {
			t.Fatalf("partial local cleanup state %+v", s)
		}
	})
	t.Run("concurrent-local-close-single-owner-and-timeout-debt", func(t *testing.T) {
		p, image, pin := testPair(t)
		p.controlled = true
		native := &publicNativeCustody{entered: make(chan struct{}), release: make(chan struct{}), failure: errors.New("PUBLIC sticky cleanup")}
		p.factory = func(_ context.Context, fd int) (NativeCustody, error) {
			native.file = os.NewFile(uintptr(fd), "PUBLIC blocking native custody")
			return native, nil
		}
		child, _ := bindLocalChild(t, p, image, pin)
		if err := p.Seal(context.Background()); err != nil {
			t.Fatal(err)
		}
		startChild(t, p, child)
		if err := p.AdoptLocal(context.Background(), Client); err != nil {
			t.Fatal(err)
		}
		done := make(chan error, 1)
		go func() { done <- p.CloseLocal(context.Background()) }()
		<-native.entered
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Millisecond)
		defer cancel()
		if err := p.CloseLocal(ctx); !errors.Is(err, context.DeadlineExceeded) {
			t.Fatal("concurrent cleanup did not wait", err)
		}
		if native.entries.Load() != 1 || !p.Status().LocalNativeDebt {
			t.Fatal("same native owner concurrently closed or debt dropped")
		}
		close(native.release)
		if err := <-done; !errors.Is(err, native.failure) {
			t.Fatal("sticky cleanup error lost", err)
		}
		ownerWait(t, p, child)
		if err := p.CloseLocal(context.Background()); !errors.Is(err, native.failure) || native.entries.Load() != 1 {
			t.Fatal("repeat local close reentered", err)
		}
		if s := p.Status(); !s.LocalClosed || s.LocalNativeDebt || s.RemoteCompletionKnown {
			t.Fatalf("physical and first error conflated %+v", s)
		}
	})
	t.Run("command-mutations-and-exclusive-extrafiles", func(t *testing.T) {
		for _, mode := range []string{"shrink-before-seal", "duplicate-own-file", "other-end-file", "other-end-dup", "own-end-dup", "args-after-seal", "env-after-seal", "cwd-after-seal", "path-after-seal", "extra-order-after-seal"} {
			t.Run(mode, func(t *testing.T) {
				p, image, pin := testPair(t)
				child, _ := bindLocalChild(t, p, image, pin)
				switch mode {
				case "shrink-before-seal":
					child.ExtraFiles = nil
				case "duplicate-own-file":
					child.ExtraFiles = append(child.ExtraFiles, p.ends[Producer].file)
				case "other-end-file":
					// This deliberately invalid raw alias must not gain an os.File
					// finalizer: the pair still owns this exact descriptor.
					alias := os.NewFile(uintptr(p.ends[Client].fd), "PUBLIC alias only")
					runtime.SetFinalizer(alias, nil)
					child.ExtraFiles = append(child.ExtraFiles, alias)
				case "other-end-dup", "own-end-dup":
					side := Client
					if mode == "own-end-dup" {
						side = Producer
					}
					fd, err := unix.Dup(p.ends[side].fd)
					if err != nil {
						t.Fatal(err)
					}
					f := os.NewFile(uintptr(fd), "PUBLIC duplicate")
					defer f.Close()
					child.ExtraFiles = append(child.ExtraFiles, f)
				}
				err := p.Seal(context.Background())
				if strings.Contains(mode, "before-seal") || mode == "duplicate-own-file" || mode == "other-end-file" || strings.HasSuffix(mode, "-dup") {
					if err == nil {
						t.Fatal("leaked/aliased socket frozen as expected")
					}
					return
				}
				if err != nil {
					t.Fatal(err)
				}
				switch mode {
				case "args-after-seal":
					child.Args = append(child.Args, "changed")
				case "env-after-seal":
					child.Env = append(child.Env, "UNREVIEWED=1")
				case "cwd-after-seal":
					child.Dir = canonicalTemp(t)
				case "path-after-seal":
					child.Path = "/bin/sh"
				case "extra-order-after-seal":
					child.ExtraFiles = append([]*os.File{child.ExtraFiles[0]}, child.ExtraFiles...)
				}
				if err = p.BeforeStart(context.Background(), child); err == nil {
					t.Fatal("post-seal command mutation accepted")
				}
			})
		}
	})
	t.Run("failed-started-still-adopts-held-child", func(t *testing.T) {
		for _, mode := range []string{"nil-context", "cancelled-context", "shutdown-before-started"} {
			t.Run(mode, func(t *testing.T) {
				p, image, pin := testPair(t)
				child, _ := bindLocalChild(t, p, image, pin)
				if err := p.Seal(context.Background()); err != nil {
					t.Fatal(err)
				}
				if err := p.BeforeStart(context.Background(), child); err != nil {
					t.Fatal(err)
				}
				if err := child.Start(); err != nil {
					t.Fatal(err)
				}
				ctx := context.Background()
				if mode == "nil-context" {
					ctx = nil
				}
				if mode == "cancelled-context" {
					c, cancel := context.WithCancel(ctx)
					cancel()
					ctx = c
				}
				if mode == "shutdown-before-started" {
					_ = p.Shutdown()
				}
				if err := p.Started(ctx, child); err == nil {
					t.Fatal("post-start negative accepted")
				}
				if !p.Status().ChildWaitPending {
					t.Fatal("post-start error discarded held process")
				}
				_ = child.Process.Kill()
				waitErr := child.Wait()
				if err := p.Waited(child, waitErr); err != nil {
					t.Fatal(err)
				}
				if err := p.JoinChildren(context.Background()); err != nil {
					t.Fatal(err)
				}
				_ = p.CloseLocal(context.Background())
				if s := p.Status(); s.ChildWaitPending || !s.LocalClosed || s.RemoteCompletionKnown {
					t.Fatalf("failed-start cleanup false completion %+v", s)
				}
			})
		}
	})
	t.Run("late-fd-change-latches-firstcause-after-physical-close", func(t *testing.T) {
		p, image, pin := testPair(t)
		child, _ := bindLocalChild(t, p, image, pin)
		if err := p.Seal(context.Background()); err != nil {
			t.Fatal(err)
		}
		startChild(t, p, child)
		fd := p.ends[Client].fd
		if _, err := unix.FcntlInt(uintptr(fd), unix.F_SETFD, 0); err != nil {
			t.Fatal(err)
		}
		checkErr := p.Check(context.Background())
		if !errors.Is(checkErr, ErrCustody) {
			t.Fatal("late FD changed without first cause", checkErr)
		}
		if _, err := unix.FcntlInt(uintptr(fd), unix.F_SETFD, unix.FD_CLOEXEC); err != nil {
			t.Fatal(err)
		}
		if err := p.CloseLocal(context.Background()); !errors.Is(err, ErrCustody) {
			t.Fatal("physical close erased prior invalid custody", err)
		}
		ownerWait(t, p, child)
		if s := p.Status(); !s.LocalClosed || s.RemoteCompletionKnown {
			t.Fatalf("first cause confused with local physical cleanup %+v", s)
		}
	})
	t.Run("actual-nonzero-wait-state-cannot-be-reported-success", func(t *testing.T) {
		p, image, pin := testPair(t)
		child := fixtureCommand(t, image, "exit-error")
		in, err := p.AttachChild(context.Background(), Producer, child, pin)
		if err != nil {
			t.Fatal(err)
		}
		child.Args = append(child.Args, "fd:"+strconv.Itoa(in.FD()))
		if err = p.BindLocal(context.Background(), Client, pin); err != nil {
			t.Fatal(err)
		}
		if err = p.Seal(context.Background()); err != nil {
			t.Fatal(err)
		}
		startChild(t, p, child)
		if err = os.WriteFile(filepath.Join(child.Dir, "release-exit"), []byte("exit"), 0600); err != nil {
			t.Fatal(err)
		}
		actualErr := child.Wait()
		var exit *exec.ExitError
		if !errors.As(actualErr, &exit) || exit.ExitCode() != 23 {
			t.Fatal("controlled exit not exercised", actualErr)
		}
		if err = p.Waited(child, nil); err != nil {
			t.Fatal(err)
		}
		if !errors.As(p.CloseLocal(context.Background()), &exit) || exit.ExitCode() != 23 {
			t.Fatal("actual failed Wait converted to success")
		}
		if err = p.JoinChildren(context.Background()); err != nil {
			t.Fatal(err)
		}
		if s := p.Status(); !s.LocalClosed || s.ChildWaitPending || s.RemoteCompletionKnown {
			t.Fatalf("nonzero Wait lost physical/remote separation %+v", s)
		}
	})
}
