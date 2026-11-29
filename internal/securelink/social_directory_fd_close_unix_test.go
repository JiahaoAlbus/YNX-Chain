//go:build linux || darwin

package securelink

import (
	"context"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"sync/atomic"
	"testing"
	"time"

	"golang.org/x/sys/unix"
)

type socialDirectoryGoexitBinding struct {
	*socialDirectoryPUBLICBinding
	exit atomic.Bool
}

func (b *socialDirectoryGoexitBinding) Current(ctx context.Context) error {
	if b.exit.Load() {
		runtime.Goexit()
	}
	return b.socialDirectoryPUBLICBinding.Current(ctx)
}

func TestSocialDirectoryTransferredFDCloseFailureRetainsOriginal(t *testing.T) {
	for _, mode := range []string{"close-result-unknown", "revoked-after-rights", "goexit-after-rights", "goexit-during-close"} {
		t.Run(mode, func(t *testing.T) { testSocialDirectoryTransferredFDCustody(t, mode) })
	}
}

func testSocialDirectoryTransferredFDCustody(t *testing.T, mode string) {
	if os.Geteuid() == 0 {
		t.Fatal("nonzero actual registered principal required")
	}
	dir, err := os.MkdirTemp("", "sdf-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(dir) })
	path := filepath.Join(dir, "s")
	listener, err := net.ListenUnix("unix", &net.UnixAddr{Name: path, Net: "unix"})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = listener.Close() })
	if err := os.Chmod(path, 0600); err != nil {
		t.Fatal(err)
	}
	received := make(chan error, 1)
	peerResult := make(chan error, 1)
	go func() {
		conn, err := listener.AcceptUnix()
		if err != nil {
			received <- err
			return
		}
		defer conn.Close()
		data, oob := make([]byte, 1), make([]byte, unix.CmsgSpace(4))
		n, oobn, _, _, err := conn.ReadMsgUnix(data, oob)
		if err == nil && (n != 1 || data[0] != 'L') {
			err = ErrDenied
		}
		var fds []int
		if err == nil {
			var messages []unix.SocketControlMessage
			messages, err = unix.ParseSocketControlMessage(oob[:oobn])
			if err == nil && len(messages) == 1 {
				fds, err = unix.ParseUnixRights(&messages[0])
			} else if err == nil {
				err = ErrDenied
			}
		}
		if err == nil && len(fds) != 1 {
			err = ErrDenied
		}
		for _, fd := range fds {
			defer unix.Close(fd)
		}
		received <- err
		if err != nil {
			return
		}
		_ = conn.SetReadDeadline(time.Now().Add(2 * time.Second))
		var probe [1]byte
		n, err = conn.Read(probe[:])
		if n != 0 || (err != nil && !errors.Is(err, io.EOF) && !errors.Is(err, os.ErrDeadlineExceeded)) {
			peerResult <- errors.New("unexpected HTTP bytes after uncertain control close")
			return
		}
		peerResult <- nil
	}()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	r := httptest.NewRequest(http.MethodGet, SocialDirectoryPath, nil).WithContext(ctx)
	r.Host = "main-public.test"
	r.Header.Set(SocialDirectoryProofHeader, "PUBLIC-not-a-V4-proof")
	binding := &socialDirectoryPUBLICBinding{originals: SocialDirectoryOriginals{[]byte("PUBLIC request"), []byte("PUBLIC binding"), []byte("PUBLIC window")}}
	exiting := &socialDirectoryGoexitBinding{socialDirectoryPUBLICBinding: binding}
	var originalBinding SocialDirectoryReadBinding = binding
	if mode == "goexit-after-rights" {
		originalBinding = exiting
	}
	f, err := NewSocialDirectoryForwarderForOriginalBootstrap(SocialDirectoryForwarderConfig{
		Service: "social-public-main", SocketPath: path, PeerUID: uint32(os.Geteuid()), PeerPID: os.Getpid(), Timeout: 5 * time.Second,
		OpenOriginalReadBinding: func(context.Context, *http.Request, *OriginalSocialDirectoryCaller, SocialDirectoryOperation) (SocialDirectoryReadBinding, error) {
			return originalBinding, nil
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	first := errors.New("PUBLIC injected first close result")
	if mode == "revoked-after-rights" {
		first = errSocialDirectoryPUBLICCurrent
	} else if mode == "goexit-after-rights" || mode == "goexit-during-close" {
		first = ErrSocialDirectoryUnknown
	}
	var closeCalls atomic.Int32
	f.closeTransferredFD = func(file *os.File) error {
		closeCalls.Add(1)
		if err := <-received; err != nil {
			return err
		}
		if mode == "goexit-during-close" {
			runtime.Goexit()
		}
		if err := file.Close(); err != nil {
			return err
		}
		if mode == "revoked-after-rights" {
			binding.mu.Lock()
			binding.revoked = true
			binding.mu.Unlock()
			return nil
		}
		if mode == "goexit-after-rights" {
			exiting.exit.Store(true)
			return nil
		}
		return first // The actual close returned, but its observed result is uncertain.
	}
	var loan *SocialDirectoryResponseLoan
	if mode == "goexit-after-rights" || mode == "goexit-during-close" {
		done := make(chan struct{})
		go func() {
			defer close(done)
			_, _ = f.ForwardOriginal(ctx, r, SocialDirectoryCurrent)
		}()
		<-done
		f.mu.Lock()
		call := f.seen[r][SocialDirectoryCurrent]
		f.mu.Unlock()
		if call == nil {
			t.Fatal("original Goexit call was discarded")
		}
		loan = &SocialDirectoryResponseLoan{call: call}
		err = loan.FirstCause()
	} else {
		loan, err = f.ForwardOriginal(ctx, r, SocialDirectoryCurrent)
	}
	if loan == nil || !errors.Is(err, first) {
		t.Fatalf("original close cause/loan lost: loan=%v error=%v", loan, err)
	}
	for i := 0; i < 2; i++ {
		done, err := loan.Finish(context.Background())
		if done || !errors.Is(err, first) {
			t.Fatalf("unknown transfer was released: done=%v error=%v", done, err)
		}
	}
	closeUnknown := mode == "close-result-unknown" || mode == "goexit-during-close"
	if closeCalls.Load() != 1 || !loan.Lifetime().Unknown || loan.Lifetime().Closed || (closeUnknown && loan.Lifetime().LocalPhysicalDone) || (!closeUnknown && !loan.Lifetime().LocalPhysicalDone) {
		t.Fatalf("first close or debt lost: calls=%d life=%+v", closeCalls.Load(), loan.Lifetime())
	}
	if binding.closed {
		t.Fatal("original Source binding was released without a remote close witness")
	}
	if next, err := f.ForwardOriginal(ctx, r, SocialDirectoryCurrent); next != nil || !errors.Is(err, ErrDenied) {
		t.Fatalf("original unknown attempt was replayed: loan=%v error=%v", next, err)
	}
	if err := <-peerResult; err != nil {
		t.Fatal(err)
	}
}
