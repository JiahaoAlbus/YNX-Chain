//go:build darwin && arm64 && cgo && ide_installer_review && ide_installer_receiver

package developerauthority

import (
	"context"
	"crypto/sha256"
	"errors"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"
)

type nodePublicOwner struct {
	held            heldInstallerOriginals
	reads, releases int
}

func (p *nodePublicOwner) currentInstallerOriginals(ctx context.Context) (heldInstallerOriginals, error) {
	p.reads++
	return p.held, ctx.Err()
}
func (p *nodePublicOwner) releaseInstallerOriginals() error { p.releases++; return nil }

func TestNodeOriginalRead(t *testing.T) {
	if os.Geteuid() == 0 {
		t.Fatal("unprivileged only")
	}
	for _, mode := range []string{"unknown", "withdraw", "wrong-id", "wrong-review", "operator", "host-recovery"} {
		t.Run(mode, func(t *testing.T) {
			root, err := os.MkdirTemp("/private/tmp", "node-go-")
			if err != nil {
				t.Fatal(err)
			}
			defer os.Remove(root)
			path := filepath.Join(root, "s")
			l, err := net.ListenUnix("unix", &net.UnixAddr{Name: path, Net: "unix"})
			if err != nil {
				t.Fatal(err)
			}
			defer l.Close()
			ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
			defer cancel()
			child := exec.CommandContext(ctx, "node", os.Getenv("E11_TEST_SCRIPT"), os.Getenv("E11_TEST_BUILD"), path, mode)
			child.Stderr = os.Stderr
			if err = child.Start(); err != nil {
				t.Fatal(err)
			}
			defer func() {
				cancel()
				if child.ProcessState == nil {
					child.Wait()
				}
			}()
			l.SetDeadline(time.Now().Add(5 * time.Second))
			c, err := l.AcceptUnix()
			if err != nil {
				t.Fatal(err)
			}
			defer c.Close()
			pin, err := observeMacPeer(c)
			if err != nil || pin.uid != uint32(os.Geteuid()) {
				t.Fatal("peer", err)
			}
			if mode == "host-recovery" {
				host, owner, probe := testHost(t)
				host.selected.initial = false
				owner.held = host.selected
				host.custody = &retainedPeer{conn: c, expected: pin, owner: owner}
				host.fence.spendLogin = ""
				host.fence.spendPool = nil
				err = host.serveRead(ctx)
				if e := child.Wait(); e != nil {
					t.Fatal(e, err)
				}
				if !errors.Is(err, ErrDenied) || probe.begins != 1 || probe.rollbacks != 1 || owner.reads != 1 || owner.releases != 1 || host.fence.attempted.Load() {
					t.Fatal(err, probe.begins, probe.rollbacks, owner.reads, owner.releases)
				}
				return
			}
			id := "PUBLIC-IDE<&>"
			var o installerOriginals
			o.Review[0] = sha256.Sum256([]byte(id))
			owner := &nodePublicOwner{held: heldInstallerOriginals{inputs: o, requestID: id, directory: [32]byte{1}, absolute: "/PUBLIC-unused"}}
			// No review transaction, decision, spend pool or store. The real review
			// must fail before touching storage and preserve the bound unknown.
			r := &originalInstaller{custody: &retainedPeer{conn: c, expected: pin, owner: owner}, reviews: &installReview{originals: o}}
			err = r.serveReservationRead(ctx, id)
			if e := child.Wait(); e != nil {
				t.Fatal(e, err)
			}
			want := map[string]int{"unknown": 2, "withdraw": 2, "wrong-review": 1}[mode]
			if err == nil || owner.releases != 1 || owner.reads != want || r.reviews.failed != (want == 2) {
				t.Fatal("unexpected custody", err, owner.reads, owner.releases, r.reviews.failed)
			}
			if want == 2 && !errors.Is(err, ErrUnknown) {
				t.Fatal(err)
			}
			if !errors.Is(r.serveReservationRead(ctx, id), ErrUnknown) || owner.releases != 1 {
				t.Fatal("replayed")
			}
		})
	}
}
