package consensus

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/apps/network/internal/accountengine"
	transport "github.com/JiahaoAlbus/YNX-Chain/apps/network/internal/current4transport"
)

// Core re-execs this already-built package test image. This is the actual
// private context receiver, not a pretend Core Application or account handler.
func TestSourceParentCoreChild(t *testing.T) {
	if os.Getenv("YNX_SOURCE_PARENT_CORE_CHILD") == "" {
		t.Skip("controlled actual context child only")
	}
	args := os.Args[len(os.Args)-3:]
	profile := pqOriginalSourceProfile{images: [3]string{args[0], args[1], args[2]}}
	process, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	original, err := captureOriginalSourceLaunch(process, profile)
	if err != nil {
		t.Fatal(err)
	}
	defer original.closeUnused()
	p, err := receiveOriginalSourceParent(process, original)
	if err != nil {
		t.Fatal(err)
	}
	defer p.closeLocal()
	deadline, ok := p.Deadline()
	if !ok || !deadline.Equal(time.UnixMilli(int64(p.originalSourceDeadlineMs()))) {
		t.Fatal("source deadline replaced/renewed")
	}
	record := map[string]any{"deadlineMs": p.originalSourceDeadlineMs(), "minimumHeight": p.selection.minimumHeight, "sourceId": p.selection.sourceID, "instanceId": p.selection.instanceID, "canonicalOwner": p.selection.canonicalOwner, "chainId": p.selection.chainID, "generation": p.selection.generation, "authority": false}
	raw, _ := json.Marshal(record)
	if err = os.WriteFile("source-bound.json", raw, 0600); err != nil {
		t.Fatal(err)
	}
	<-p.Done()
	cause := p.cause()
	tag := "CANCELED"
	if errors.Is(p.Err(), context.DeadlineExceeded) {
		tag = "DEADLINE_EXCEEDED"
	}
	if err = os.WriteFile("source-done", []byte(tag+" "+cause.Error()), 0600); err != nil {
		t.Fatal(err)
	}
	// Keep the actual original Core process held for the Node owner's Stop.
	<-process.Done()
}
func sourceTestImage(t *testing.T) (string, string) {
	t.Helper()
	p, e := os.Executable()
	if e != nil {
		t.Fatal(e)
	}
	p, e = filepath.EvalSymlinks(p)
	if e != nil {
		t.Fatal(e)
	}
	b, e := os.ReadFile(p)
	if e != nil {
		t.Fatal(e)
	}
	s := sha256.Sum256(b)
	return p, hex.EncodeToString(s[:])
}
func sourceTemp(t *testing.T) string {
	t.Helper()
	p, e := filepath.EvalSymlinks(t.TempDir())
	if e != nil {
		t.Fatal(e)
	}
	return p
}
func TestSourceParentCPPContextInterop(t *testing.T) {
	fixture, pin := os.Getenv("YNX_SOURCE_ACCOUNT_FIXTURE"), os.Getenv("YNX_SOURCE_ACCOUNT_PIN")
	if fixture == "" || pin == "" {
		t.Skip("actual original CPP producer supplied by narrow wrapper")
	}
	self, selfPin := sourceTestImage(t)
	for _, mode := range []string{"source-parent-cancel", "source-parent-deadline", "source-parent-loss"} {
		t.Run(mode, func(t *testing.T) {
			core := exec.Command(self, "-test.run=^TestSourceParentCoreChild$", "--", selfPin, selfPin, pin)
			core.Env = []string{"GOMAXPROCS=2", "YNX_SOURCE_PARENT_CORE_CHILD=1"}
			core.Dir = sourceTemp(t)
			native := exec.Command(fixture, "native", selfPin, selfPin, pin, mode)
			native.Env = []string{"ASAN_OPTIONS=halt_on_error=1", "UBSAN_OPTIONS=halt_on_error=1"}
			native.Dir = sourceTemp(t)
			var logs [2]string
			for i, c := range []*exec.Cmd{core, native} {
				logs[i] = filepath.Join(c.Dir, "process.log")
				f, e := os.OpenFile(logs[i], os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
				if e != nil {
					t.Fatal(e)
				}
				t.Cleanup(func() { _ = f.Close() })
				c.Stdout = f
				c.Stderr = f
			}
			account, e := accountengine.Prepare(context.Background(), core, selfPin)
			if e != nil {
				t.Fatal(e)
			}
			if _, e = account.AttachNativeHost(context.Background(), native, pin); e != nil {
				t.Fatal(e)
			}
			owner, e := transport.NewLaunchOwnerWithSourceParentTransport(context.Background(), transport.ChildSpec{Command: core, ImageSHA256: selfPin}, transport.ChildSpec{Command: native, ImageSHA256: pin}, account)
			if e != nil {
				t.Fatal(e)
			}
			t.Cleanup(func() {
				ctx, c := context.WithTimeout(context.Background(), 5*time.Second)
				defer c()
				_ = owner.Stop(ctx)
			})
			ctx, cancel := context.WithTimeout(context.Background(), 12*time.Second)
			defer cancel()
			startErr := owner.Start(ctx)
			for {
				if _, e = os.Stat(filepath.Join(core.Dir, "source-bound.json")); e == nil {
					break
				}
				select {
				case <-ctx.Done():
					a, _ := os.ReadFile(logs[0])
					b, _ := os.ReadFile(logs[1])
					t.Fatalf("real Core context not bound start=%v core=%s native=%s", startErr, a, b)
				case <-time.After(2 * time.Millisecond):
				}
			}
			raw, e := os.ReadFile(filepath.Join(core.Dir, "source-bound.json"))
			if e != nil {
				t.Fatal(e)
			}
			t.Logf("actual original Source context %s", raw)
			if e = os.WriteFile(filepath.Join(native.Dir, "release-source-parent"), []byte("PUBLIC original Go context observed"), 0600); e != nil {
				t.Fatal(e)
			}
			var done []byte
			for {
				done, e = os.ReadFile(filepath.Join(core.Dir, "source-done"))
				if e == nil {
					break
				}
				select {
				case <-ctx.Done():
					a, _ := os.ReadFile(logs[0])
					b, _ := os.ReadFile(logs[1])
					t.Fatalf("original context did not cancel core=%s native=%s", a, b)
				case <-time.After(2 * time.Millisecond):
				}
			}
			if mode == "source-parent-deadline" && !strings.HasPrefix(string(done), "DEADLINE_EXCEEDED") {
				t.Fatal("original absolute deadline not respected", string(done))
			}
			if mode != "source-parent-deadline" && !strings.HasPrefix(string(done), "CANCELED") {
				t.Fatal("actual original Source signal did not cancel", string(done))
			}
			t.Logf("actual context done: %s", done)
			if mode == "source-parent-deadline" {
				if e = os.WriteFile(filepath.Join(native.Dir, "release-source-deadline"), []byte("PUBLIC actual original deadline observed"), 0600); e != nil {
					t.Fatal(e)
				}
			}
			wanted := "PUBLIC_SOURCE_ACCOUNT_" + mode + "_BOUNDARY_COMPLETE_NOT_ROOT"
			for {
				b, _ := os.ReadFile(logs[1])
				if strings.Contains(string(b), wanted) {
					t.Log(string(b))
					break
				}
				select {
				case <-ctx.Done():
					t.Fatal("real CPP Source producer cleanup missing", string(b))
				case <-time.After(2 * time.Millisecond):
				}
			}
			_ = owner.Stop(ctx)
			if e = owner.Join(ctx); e != nil {
				t.Fatal(e)
			}
			s := owner.Status()
			if s.Transport.ChildWaitPending || !s.Transport.LocalClosed || s.ProductionAdmission {
				t.Fatal("physical lifecycle promoted or lost", s)
			}
		})
	}
}
func TestSourceParentFrameBounds(t *testing.T) {
	b := make([]byte, 72)
	binary.BigEndian.PutUint64(b[:8], 4)
	binary.BigEndian.PutUint64(b[8:16], 1893456000000)
	binary.BigEndian.PutUint64(b[16:24], 41)
	copy(b[24:66], "0x"+strings.Repeat("a", 40))
	binary.BigEndian.PutUint16(b[66:68], 1)
	binary.BigEndian.PutUint16(b[68:70], 1)
	binary.BigEndian.PutUint16(b[70:72], 1)
	b = append(b, 'c', 's', 'i')
	if s, e := decodeSourceBind(b, 4); e != nil || s.deadlineMs != 1893456000000 {
		t.Fatal(e)
	}
	for _, mode := range []string{"generation", "height", "owner", "length", "UTF8", "trailing"} {
		t.Run(mode, func(t *testing.T) {
			x := append([]byte(nil), b...)
			switch mode {
			case "generation":
				x[7] = 5
			case "height":
				clear(x[16:24])
			case "owner":
				x[25] = 'X'
			case "length":
				x[67] = 0
			case "UTF8":
				x[len(x)-1] = 255
			case "trailing":
				x = append(x, 0)
			}
			if _, e := decodeSourceBind(x, 4); e == nil {
				t.Fatal("bad source bind accepted")
			}
		})
	}
	cancel := make([]byte, 20)
	binary.BigEndian.PutUint64(cancel[:8], 4)
	binary.BigEndian.PutUint32(cancel[8:12], 1)
	binary.BigEndian.PutUint32(cancel[16:20], 5)
	f, e := decodeSourceCancel(cancel, 4)
	if e != nil || !f.present || f.code != 0 {
		t.Fatal("original failure0 lost", e)
	}
	var head [16]byte
	copy(head[:8], "YNXSPAR1")
	binary.BigEndian.PutUint16(head[8:10], 1)
	head[10] = 1
	binary.BigEndian.PutUint32(head[12:16], 1025)
	if _, _, e = readSourceFrame(bytes.NewReader(head[:])); e == nil {
		t.Fatal("oversize frame accepted")
	}
	_, _, e = readSourceFrame(io.LimitReader(bytes.NewReader(head[:]), 2))
	if e == nil {
		t.Fatal("truncated header accepted")
	}
}

// Isolated clock/lock controls AFTER qualification, not genuine Source grants.
func TestSourceParentOriginalClockRace(t *testing.T) {
	for _, mode := range []string{"already-expired", "near-expiry", "earlier-process-deadline", "actual-process-cancel"} {
		t.Run(mode, func(t *testing.T) {
			process, cancel := context.WithCancel(context.Background())
			defer cancel()
			originalMs := uint64(time.Now().Add(time.Second).UnixMilli())
			if mode == "already-expired" {
				originalMs = uint64(time.Now().Add(-time.Millisecond).UnixMilli())
			}
			if mode == "near-expiry" {
				originalMs = uint64(time.Now().Add(time.Millisecond).UnixMilli())
			}
			if mode == "earlier-process-deadline" {
				var end context.CancelFunc
				process, end = context.WithDeadline(process, time.Now().Add(time.Millisecond))
				defer end()
			}
			p := armOriginalSourceClock(process, sourceParentSelection{generation: 1, deadlineMs: originalMs}, nil)
			if p.originalSourceDeadlineMs() != originalMs {
				t.Fatal("original Source deadline changed")
			}
			if mode == "actual-process-cancel" {
				cancel()
			}
			select {
			case <-p.Done():
			case <-time.After(2 * time.Second):
				t.Fatal("original clock/process signal failed")
			}
			if mode == "actual-process-cancel" && !errors.Is(p.Err(), context.Canceled) {
				t.Fatal(p.Err())
			}
			if mode != "actual-process-cancel" && !errors.Is(p.Err(), context.DeadlineExceeded) {
				t.Fatal(p.Err())
			}
			if mode == "already-expired" && p.Err() == nil {
				t.Fatal("expired initial BIND treated ready")
			}
			if p.stopProcess != nil {
				p.stopProcess()
			}
		})
	}
}
