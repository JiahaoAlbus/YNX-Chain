//go:build darwin && arm64 && cgo && ide_installer_review && ide_installer_receiver

package developerauthority

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"path/filepath"
	"strings"
	"sync/atomic"
	"unicode/utf8"
)

// Selected outside the IDE from the original independent review records.
// Only the file pins cross the host boundary, never inline approvals.
type selectedDecision struct {
	pin    OriginalVerifierFile
	anchor string
	height uint64
}

// Construct exactly once inside the admitted operator. All inputs are retained
// by the operator independently of the IDE stream, including the original
// choice of mode. Ownership transfers even if preflight fails.
type installerHostLease struct {
	taken            atomic.Bool
	selected         heldInstallerOriginals
	custody          originalInstallCustody
	fence            *installerFenceStore
	reviewPool       *sql.DB
	database, reader string
	decisions        [2]selectedDecision
}

// Keep the host's original selection across transaction acquisition. No
// refreshed directory, account, operation or generation may replace it.
type selectedInstallation struct {
	originalInstallCustody
	selected heldInstallerOriginals
	pins     [2]OriginalVerifierFile
	held     heldDecisions
	ctx      context.Context
}

func (s *selectedInstallation) currentInstallerOriginals(ctx context.Context) (heldInstallerOriginals, error) {
	v, e := s.originalInstallCustody.currentInstallerOriginals(ctx)
	if e != nil {
		return heldInstallerOriginals{}, e
	}
	if v != s.selected {
		return heldInstallerOriginals{}, ErrDenied
	}
	if s.held.files == nil {
		e = s.held.openSelected(ctx, s.pins[:]...)
	} else {
		e = s.held.current(ctx)
	}
	if e != nil {
		return heldInstallerOriginals{}, e
	}
	return v, ctx.Err()
}

// The original files remain open through the final SDK and transaction
// checks. A late change or close failure prevents a positive wire reply.
func (s *selectedInstallation) releaseInstallerOriginals() (err error) {
	defer s.held.release(&err)
	err = s.originalInstallCustody.releaseInstallerOriginals()
	if len(s.held.files) == 2 && s.held.current(s.ctx) != nil {
		err = errors.Join(ErrUnknown, err)
	}
	return err
}

// Only the authenticated host, never the wire decoder, selects this method.
func (h *installerHostLease) install(ctx context.Context) error   { return h.consume(ctx, true) }
func (h *installerHostLease) serveRead(ctx context.Context) error { return h.consume(ctx, false) }

func (h *installerHostLease) consume(ctx context.Context, initial bool) (err error) {
	if h == nil || !h.taken.CompareAndSwap(false, true) {
		return ErrUnknown
	}
	owner := h.custody
	peer, _ := owner.(*retainedPeer)
	var tx *sql.Tx
	transferred := false
	defer func() {
		cleanup := func(e error) {
			if e != nil {
				err = errors.Join(ErrUnknown, err, e)
			}
		}
		// The read handler owns its stream after transfer. Installation
		// never speaks the read protocol and keeps the stream until release.
		if transferred {
			if initial {
				cleanup(peer.conn.Close())
			}
			return
		}
		if tx != nil {
			cleanup(tx.Rollback())
		}
		if peer != nil && peer.conn != nil {
			cleanup(peer.conn.Close())
		}
		if owner != nil {
			cleanup(owner.releaseInstallerOriginals())
		}
		if ctx != nil {
			cleanup(ctx.Err())
		}
	}()
	a := h.selected
	if ctx == nil || ctx.Err() != nil || owner == nil || initial != a.initial || !peer.matchesMode(initial) ||
		!text(a.requestID) || !utf8.ValidString(a.requestID) || sha256.Sum256([]byte(a.requestID)) != a.inputs.Review[0] ||
		!filepath.IsAbs(a.absolute) || filepath.Clean(a.absolute) != a.absolute || strings.IndexByte(a.absolute, 0) >= 0 ||
		a.directory == [32]byte{} || a.record == [32]byte{} {
		return ErrDenied
	}
	if _, ok := ctx.Deadline(); !ok {
		return ErrDenied
	}
	call := receiverCall{original: a, fence: h.fence}
	if e := call.checkStore(); e != nil {
		return e
	}
	if h.reviewPool == nil || h.reviewPool == h.fence.readPool || h.reviewPool == h.fence.spendPool || !text(h.database) || !text(h.reader) {
		return ErrDenied
	}
	// Preserve the OS peer at dispatch. Pin only the application lease.
	bound := &selectedInstallation{originalInstallCustody: peer.owner, selected: a, ctx: ctx,
		pins: [2]OriginalVerifierFile{h.decisions[0].pin, h.decisions[1].pin}}
	peer.owner = bound
	if _, e := peer.currentInstallerOriginals(ctx); e != nil {
		return e
	}
	tx, err = h.reviewPool.BeginTx(ctx, &sql.TxOptions{ReadOnly: true, Isolation: sql.LevelReadCommitted})
	if err != nil {
		return errors.Join(ErrUnknown, err)
	}
	var decisions [2]installDecision
	for i, d := range h.decisions {
		decisions[i] = installDecision{raw: bound.held.raw[i], anchor: d.anchor, height: d.height}
	}
	review, e := acquireInstallReview(ctx, tx, h.database, h.reader, a.inputs, decisions)
	if e != nil {
		return e
	}
	if _, e = peer.currentInstallerOriginals(ctx); e != nil {
		return e
	}
	r := originalInstaller{custody: peer, fence: h.fence, reviews: review}
	transferred = true
	if !initial {
		return r.serveReservationRead(ctx, a.requestID)
	}
	digest := a.inputs.reviewHash()
	return r.installOriginalSigner(ctx, a.requestID, hex.EncodeToString(a.inputs.Review[0][:]), hex.EncodeToString(digest[:]))
}
