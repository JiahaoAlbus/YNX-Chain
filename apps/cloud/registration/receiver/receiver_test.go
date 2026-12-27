//go:build darwin && arm64 && cgo && ide_installer_review && ide_installer_receiver && ide_publisher_review && ide_ledger_custodian

package developerauthority

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"os"
	"testing"
)

// Test-only peer supplying PUBLIC facts. Never run under a privileged identity.
type publicInstaller struct {
	held                      heldInstallerOriginals
	reads, releases, changeAt int
	cleanup                   error
	onRelease                 context.CancelFunc
}

func (p *publicInstaller) currentInstallerOriginals(ctx context.Context) (heldInstallerOriginals, error) {
	p.reads++
	if p.reads == p.changeAt {
		p.held.directory[0] ^= 1
	}
	return p.held, ctx.Err()
}
func (p *publicInstaller) releaseInstallerOriginals() error {
	p.releases++
	if p.onRelease != nil {
		p.onRelease()
	}
	return p.cleanup
}

// PUBLIC vector only. A real host must already hold this value before
// opening the receiver and must never derive it from an applicant.
func publicRecord(t *testing.T, o installerOriginals, h *installReview) [32]byte {
	subject, e := o.binding()
	if e != nil {
		t.Fatal(e)
	}
	sum := sha256.New()
	sum.Write([]byte("YNX-E11-SIGNER-REGISTRATION/v2\x00"))
	for _, v := range [18][32]byte{o.Review[0], o.reviewHash(), o.SourceCurrent, o.Scope, o.Project, o.Publisher, o.Issuer, o.LedgerCurrent, sha256.Sum256([]byte(h.decisions[0].raw)), sha256.Sum256([]byte(h.decisions[1].raw)), o.SignerProfile, o.JournalIdentity, o.SDKPrefix, o.Overlay, o.OriginalGroup, o.PackagedGroup, o.InstalledImage, subject} {
		sum.Write(v[:])
	}
	return [32]byte(sum.Sum(nil))
}

func TestHeldInstallerPG(t *testing.T) {
	if os.Geteuid() == 0 || os.Getenv("YNX_REVIEW_QA_CONTAINER") == "" {
		t.Fatal("only unprivileged isolated QA")
	}
	exerciseInstallDecisions(t, func(ctx context.Context, o installerOriginals, acquire func() *installReview) {
		review := o.reviewHash()
		req := hex.EncodeToString(o.Review[0][:])
		digest := hex.EncodeToString(review[:])
		for _, name := range []string{"read", "write", "changed", "wrongReview", "purpose", "cancel", "cleanup", "cancelAtRelease", "expiryAtRelease", "mismatchedRecord"} {
			p := &publicInstaller{held: heldInstallerOriginals{inputs: o, requestID: "PUBLIC-operation", absolute: "/PUBLIC-unused", directory: [32]byte{2}, initial: name == "write" || name == "purpose"}}
			r := &originalInstaller{custody: p, reviews: acquire()}
			p.held.record = publicRecord(t, o, r.reviews)
			if name == "mismatchedRecord" {
				p.held.record[15] ^= 1
			}
			sub, stop := context.WithCancel(ctx)
			input := digest
			switch name {
			case "wrongReview":
				input = req
			case "changed":
				p.changeAt = 4
			case "cancel":
				stop()
			case "expiryAtRelease":
				p.onRelease = func() { r.reviews.mu.Lock(); defer r.reviews.mu.Unlock(); r.reviews.until = r.reviews.floor }
			case "cancelAtRelease":
				p.onRelease = stop
			case "cleanup":
				p.cleanup = errors.New("PUBLIC cleanup")
			}
			var result reservationRead
			var err error
			if name == "write" {
				err = r.installOriginalSigner(sub, p.held.requestID, req, input)
			} else {
				result, err = r.inspectSignerReservation(sub, p.held.requestID, req, input)
			}
			stop()
			if err == nil || p.releases != 1 || result.Recovery == "registrationObserved" {
				t.Fatal(name, err, p.releases, result.Recovery)
			}
			switch name {
			case "mismatchedRecord":
				if p.reads != 3 || result.Recovery != "unknown" || !errors.Is(err, ErrUnknown) {
					t.Fatal(name, p.reads, result.Recovery, err)
				}
			case "read", "write":
				if p.reads != 5 || !errors.Is(err, ErrDenied) {
					t.Fatal(name, p.reads, err)
				}
				if name == "read" && (result.RequestID != p.held.requestID || result.RequestSHA != req || result.ReviewSHA != digest || result.Recovery != "unavailable") {
					t.Fatal("read binding", result)
				}
			case "changed":
				if p.reads != 4 || !errors.Is(err, ErrUnknown) {
					t.Fatal(name, p.reads, err)
				}
			case "cancel":
				if p.reads != 0 {
					t.Fatal(name)
				}
			case "wrongReview", "purpose":
				if p.reads != 1 {
					t.Fatal(name)
				}
			case "expiryAtRelease":
				if result.Recovery != "unknown" || !errors.Is(err, ErrUnknown) || result.RequestID != p.held.requestID {
					t.Fatal(name, result.Recovery, err)
				}
			case "cancelAtRelease":
				if result.Recovery != "unknown" || !errors.Is(err, context.Canceled) || !errors.Is(err, ErrUnknown) || result.RequestID != p.held.requestID || result.RequestSHA != req || result.ReviewSHA != digest {
					t.Fatal(name, result.Recovery, err)
				}
			case "cleanup":
				if result.Recovery != "unknown" || result.RequestID != p.held.requestID || result.RequestSHA != req || result.ReviewSHA != digest || !errors.Is(err, p.cleanup) || !errors.Is(err, ErrUnknown) {
					t.Fatal(name, err)
				}
			}
			if _, e := r.inspectSignerReservation(ctx, p.held.requestID, req, digest); !errors.Is(e, ErrUnknown) || p.releases != 1 {
				t.Fatal("reentry", name)
			}
			t.Log(name, "current reads", p.reads, "release", p.releases)
		}
	})
}
