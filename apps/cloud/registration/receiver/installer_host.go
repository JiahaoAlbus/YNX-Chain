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
	decisions        [2]installDecision
}

// Keep the host's original selection across transaction acquisition. No
// refreshed directory, account, operation or generation may replace it.
type selectedInstallation struct {
	originalInstallCustody
	selected heldInstallerOriginals
}

func (s selectedInstallation) currentInstallerOriginals(ctx context.Context) (heldInstallerOriginals, error) {
	v, e := s.originalInstallCustody.currentInstallerOriginals(ctx)
	if e != nil {
		return heldInstallerOriginals{}, e
	}
	if v != s.selected {
		return heldInstallerOriginals{}, ErrDenied
	}
	return v, ctx.Err()
}

// Only the authenticated host, never the wire decoder, selects this method.
func (h *installerHostLease) install(ctx context.Context) error   { return h.consume(ctx, true) }
func (h *installerHostLease) serveRead(ctx context.Context) error { return h.consume(ctx, false) }

func (h *installerHostLease) consume(ctx context.Context, initial bool) (err error) {
	if h == nil || !h.taken.CompareAndSwap(false, true) {
		return ErrUnknown
	}
	owner := h.custody
	peer, isPeer := owner.(*retainedPeer)
	var tx *sql.Tx
	transferred := false
	defer func() {
		if transferred {
			return
		}
		cleanup := func(e error) {
			if e != nil {
				err = errors.Join(ErrUnknown, err, e)
			}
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
	if ctx == nil || ctx.Err() != nil || owner == nil || initial != a.initial || initial == isPeer ||
		!text(a.requestID) || !utf8.ValidString(a.requestID) || sha256.Sum256([]byte(a.requestID)) != a.inputs.Review[0] ||
		!filepath.IsAbs(a.absolute) || filepath.Clean(a.absolute) != a.absolute || strings.IndexByte(a.absolute, 0) >= 0 ||
		a.directory == [32]byte{} || a.record == [32]byte{} {
		return ErrDenied
	}
	if _, ok := ctx.Deadline(); !ok {
		return ErrDenied
	}
	if !initial && (peer == nil || peer.conn == nil || peer.owner == nil || peer.failed || peer.closed) {
		return ErrDenied
	}
	call := receiverCall{original: a, fence: h.fence}
	if e := call.checkStore(); e != nil {
		return e
	}
	if h.reviewPool == nil || h.reviewPool == h.fence.readPool || h.reviewPool == h.fence.spendPool || !text(h.database) || !text(h.reader) {
		return ErrDenied
	}
	pinned := selectedInstallation{owner, a}
	if _, e := pinned.currentInstallerOriginals(ctx); e != nil {
		return e
	}
	tx, err = h.reviewPool.BeginTx(ctx, &sql.TxOptions{ReadOnly: true, Isolation: sql.LevelReadCommitted})
	if err != nil {
		return errors.Join(ErrUnknown, err)
	}
	review, e := acquireInstallReview(ctx, tx, h.database, h.reader, a.inputs, h.decisions)
	if e != nil {
		return e
	}
	if _, e = pinned.currentInstallerOriginals(ctx); e != nil {
		return e
	}
	r := originalInstaller{custody: pinned, fence: h.fence, reviews: review}
	if !initial {
		// Preserve the concrete retainedPeer for the kernel checks on both sides
		// of the read. Pin the underlying application lease for all later checks.
		peer.owner = selectedInstallation{peer.owner, a}
		r.custody = peer
		transferred = true
		return r.serveReservationRead(ctx, a.requestID)
	}
	digest := a.inputs.reviewHash()
	transferred = true
	return r.installOriginalSigner(ctx, a.requestID, hex.EncodeToString(a.inputs.Review[0][:]), hex.EncodeToString(digest[:]))
}
