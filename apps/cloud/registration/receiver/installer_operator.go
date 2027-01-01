//go:build darwin && arm64 && cgo && ide_installer_review && ide_installer_receiver

package developerauthority

import (
	"context"
	"database/sql"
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
