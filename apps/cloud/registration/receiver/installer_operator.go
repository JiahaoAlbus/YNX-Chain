//go:build darwin && arm64 && cgo && ide_installer_review && ide_installer_receiver

package developerauthority

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"net"
	"sync/atomic"
)

// Retained by the admitted operator before accepting application input.
// The fence key comes from the selected original slot, never from a frame.
// No secret, signing operation or authority is obtained from the connection.
type operatorSelection struct {
	// Independently selected channel role. An IDE connection is always false.
	operatorChannel             bool
	original                    heldInstallerOriginals
	expected                    macPeerFacts
	slot                        [4][32]byte
	decisions                   [2]selectedDecision
	review, read, spend         *sql.DB
	reviewDB, reviewer, fenceDB string
}

// Only the protected host can implement this same-package contract. Each
// read must revalidate live application and installation custody, including
// revocation and the independent generation. Pools remain host-owned.
type installerAdmission interface {
	currentSelection(context.Context) (operatorSelection, error)
	releaseSelection() error
}

type installerOperator struct {
	taken     atomic.Bool
	selected  operatorSelection
	admission installerAdmission
	stream    *net.UnixConn
}

// This adapter is reachable only after the OS peer has been checked.
// Changes to either service, the process pins, the decision pair or the
// selected generation invalidate the original operation, even on recovery.
type operatorCustody struct {
	selected  operatorSelection
	admission installerAdmission
}

func (c operatorCustody) currentInstallerOriginals(ctx context.Context) (heldInstallerOriginals, error) {
	var zero heldInstallerOriginals
	if c.admission == nil || ctx == nil || ctx.Err() != nil {
		return zero, ErrDenied
	}
	now, e := c.admission.currentSelection(ctx)
	if e != nil {
		return zero, errors.Join(ErrUnknown, e)
	}
	if now != c.selected {
		return zero, ErrDenied
	}
	return now.original, ctx.Err()
}
func (c operatorCustody) releaseInstallerOriginals() error {
	if c.admission == nil {
		return ErrDenied
	}
	return c.admission.releaseSelection()
}

// Separate host calls. Neither method accepts a requested mode, operation,
// destination, credentials or process identity from the IDE.
func (o *installerOperator) installSelected(ctx context.Context) error { return o.run(ctx, true) }
func (o *installerOperator) observeSelected(ctx context.Context) error { return o.run(ctx, false) }
func (o *installerOperator) run(ctx context.Context, install bool) error {
	if o == nil || !o.taken.CompareAndSwap(false, true) {
		return ErrUnknown
	}
	defer func() {
		o.selected = operatorSelection{}
		o.admission = nil
		o.stream = nil
	}()
	s := o.selected
	a := s.original
	// One SDK store for this entire operation. Never reset or reuse its spend
	// flag. The durable exclusion and generation are owned by PostgreSQL.
	f := &installerFenceStore{readPool: s.read, readLogin: "ynx_e11_read", spendPool: s.spend,
		db: s.fenceDB, installation: a.inputs.InstallationID, directory: a.directory,
		generation: a.generation, original: s.slot}
	if a.initial {
		f.spendLogin = "ynx_e11_spend"
	}
	peer := &retainedPeer{conn: o.stream, expected: s.expected, initialOperator: s.operatorChannel,
		owner: operatorCustody{selected: s, admission: o.admission}}
	h := installerHostLease{selected: a, custody: peer, fence: f, reviewPool: s.review,
		database: s.reviewDB, reader: s.reviewer, decisions: s.decisions}
	// The lease takes ownership even on mode mismatch or a missing deadline.
	if install {
		return h.install(ctx)
	}
	return h.serveRead(ctx)
}

// The application host transfers one independently selected application
// lease, the fixed service handles and the already accepted stream together.
// No field is populated from the socket, the database or a directory scan.
func retainInstallerOperator(s operatorSelection, owner originalInstallCustody, stream *net.UnixConn) *installerOperator {
	return &installerOperator{selected: s, admission: &retainedInstallerAdmission{selection: s, owner: owner}, stream: stream}
}

type retainedInstallerAdmission struct {
	selection operatorSelection
	owner     originalInstallCustody
	failed    bool
}

// Called serially by the one-shot operator, between the kernel peer checks.
// Re-read original application custody on every callback. The external owner
// remains responsible for live identity, revocation and generation continuity.
func (a *retainedInstallerAdmission) currentSelection(ctx context.Context) (operatorSelection, error) {
	var zero operatorSelection
	if a == nil || a.failed || a.owner == nil {
		return zero, ErrUnknown
	}
	a.failed = true
	if ctx == nil || ctx.Err() != nil {
		return zero, ErrUnknown
	}
	if _, ok := ctx.Deadline(); !ok {
		return zero, ErrDenied
	}
	s := a.selection
	current, err := a.owner.currentInstallerOriginals(ctx)
	if err != nil {
		return zero, errors.Join(ErrUnknown, err)
	}
	if current != s.original || current.initial != s.operatorChannel {
		return zero, ErrDenied
	}
	key, err := (&receiverCall{original: current}).fenceKey()
	if err != nil || key != s.slot || !s.matchesReviewedRecord(key[2]) {
		return zero, ErrDenied
	}
	if err = ctx.Err(); err != nil {
		return zero, errors.Join(ErrUnknown, err)
	}
	a.failed = false
	return s, nil
}

// Match the SDK R3 record encoding against the independently held digest.
// Never use the computed value to select, create or repair the original.
func (s operatorSelection) matchesReviewedRecord(subject [32]byte) bool {
	var pins [2][32]byte
	for i, d := range s.decisions {
		if !validInstallDigest(d.pin.SHA256) {
			return false
		}
		v, err := hex.DecodeString(d.pin.SHA256)
		if err != nil || len(v) != 32 {
			return false
		}
		pins[i] = [32]byte(v)
	}
	o := s.original.inputs
	h := sha256.New()
	h.Write([]byte("YNX-E11-SIGNER-REGISTRATION/v2\x00"))
	for _, d := range [18][32]byte{o.Review[0], o.reviewHash(), o.SourceCurrent, o.Scope, o.Project, o.Publisher, o.Issuer, o.LedgerCurrent, pins[0], pins[1], o.SignerProfile, o.JournalIdentity, o.SDKPrefix, o.Overlay, o.OriginalGroup, o.PackagedGroup, o.InstalledImage, subject} {
		h.Write(d[:])
	}
	return [32]byte(h.Sum(nil)) == s.original.record
}

func (a *retainedInstallerAdmission) releaseSelection() error {
	if a == nil || a.owner == nil {
		return ErrUnknown
	}
	owner := a.owner
	*a = retainedInstallerAdmission{failed: true}
	return owner.releaseInstallerOriginals()
}
