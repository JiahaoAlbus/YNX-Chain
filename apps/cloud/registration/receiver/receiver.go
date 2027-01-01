//go:build darwin && arm64 && cgo && ide_installer_review && ide_installer_receiver

// Private integration for the original authenticated Mac installer only.
package developerauthority

/*
#cgo CXXFLAGS: -std=c++17 -fvisibility=hidden
#cgo LDFLAGS: ${SRCDIR}/libynx-e11-directory.a ${SRCDIR}/libynx-e11-fenced.a
#include <stdlib.h>
#include "bridge.h"
*/
import "C"

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"os"
	"path/filepath"
	"runtime/cgo"
	"strings"
	"sync/atomic"
	"time"
	"unsafe"
)

// Private lease retained by the protected operator before dispatch. Implement
// only inside that operator. The signer and IDE cannot supply this type.
// The operator keeps the OS peer, original rollback fence, installed image,
// signer and account current until release, including partial failure.
type originalInstallCustody interface {
	currentInstallerOriginals(context.Context) (heldInstallerOriginals, error)
	releaseInstallerOriginals() error
}
type heldInstallerOriginals struct {
	inputs              installerOriginals
	requestID, absolute string
	directory, record   [32]byte
	generation          int64
	initial             bool
}

type receiverCall struct {
	ctx           context.Context
	custody       originalInstallCustody
	original      heldInstallerOriginals
	reviews       *installReview
	failure       error
	last          int64
	fence         *installerFenceStore
	entered       bool
	observedSpend bool
}

func (h *receiverCall) live() error {
	if h.custody == nil || h.ctx.Err() != nil {
		return ErrUnknown
	}
	got, e := h.custody.currentInstallerOriginals(h.ctx)
	if e != nil {
		return e
	}
	if got != h.original {
		return ErrDenied
	}
	return h.ctx.Err()
}

// Recheck the earliest independently observed expiry after a slow
// custody read or release. This never reacquires a released lease.
func (h *receiverCall) checkWindow(now int64) error {
	h.reviews.mu.Lock()
	defer h.reviews.mu.Unlock()
	if h.reviews.failed || now < h.reviews.floor || now < h.last || now >= h.reviews.until {
		return ErrDenied
	}
	return nil
}

func (h *receiverCall) snapshot(out *C.ynx_install_snapshot) error {
	if e := h.live(); e != nil {
		return e
	}
	o := h.original.inputs
	pair, e := h.reviews.current(h.ctx, o)
	if e != nil {
		return e
	}
	subject, e := o.binding()
	if e != nil {
		return e
	}
	var frame C.ynx_install_snapshot
	index := 0
	put := func(d [32]byte) {
		for j, v := range d {
			frame.digest[index][j] = C.uint8_t(v)
		}
		index++
	}
	for _, v := range o.Review {
		put(v)
	}
	for _, v := range [][32]byte{o.SourceCurrent, o.Scope, o.Project, o.Publisher, o.Issuer, o.LedgerCurrent, o.SignerProfile, o.JournalIdentity, o.SDKPrefix, o.Overlay, o.OriginalGroup, o.PackagedGroup, o.InstalledImage, o.SourceID, o.InstanceID, o.InstallationID, o.OperationID, o.ReceiverRole, o.SubmitterPrincipal, subject} {
		put(v)
	}
	frame.epochs[0] = C.uint64_t(o.PublisherEpoch)
	frame.epochs[1] = C.uint64_t(o.IssuerEpoch)
	for i, s := range pair {
		put(sha256.Sum256([]byte(h.reviews.decisions[i].raw)))
		for _, v := range []string{s.Authority, s.Revocation} {
			b, e := hex.DecodeString(v)
			if e != nil || len(b) != 32 {
				return ErrDenied
			}
			put([32]byte(b))
		}
		frame.validity[2*i] = C.uint64_t(s.Issued)
		frame.validity[2*i+1] = C.uint64_t(s.Expires)
	}
	put(h.original.record)
	if index != len(frame.digest) {
		return ErrDenied
	}
	if e = h.live(); e != nil {
		return e
	}
	now := time.Now().UnixMilli()
	if e := h.checkWindow(now); e != nil {
		return e
	}
	for _, s := range pair {
		if now < s.Issued || now >= s.Expires {
			return ErrDenied
		}
	}
	h.last = now
	frame.now = C.uint64_t(now)
	*out = frame
	return nil
}

//export ynx_cloud_held_current
func ynx_cloud_held_current(id C.uintptr_t, out *C.ynx_install_snapshot) (result C.int) {
	if id == 0 || out == nil {
		return 0
	}
	defer func() {
		if recover() != nil {
			result = 0
		}
	}()
	h, ok := cgo.Handle(id).Value().(*receiverCall)
	if !ok || h == nil || h.failure != nil {
		return 0
	}
	h.failure = ErrUnknown
	h.failure = h.snapshot(out)
	if h.failure != nil {
		return 0
	}
	return 1
}

// The native SDK supplies only correlation bytes. The separate store
// must already hold the same operation and a reviewed directory binding.
func (h *receiverCall) fenceKey() ([4][32]byte, error) {
	o := h.original.inputs
	subject, e := o.binding()
	return [4][32]byte{o.Review[0], o.OperationID, subject, h.original.record}, e
}

func (h *receiverCall) checkStore() error {
	f, a := h.fence, h.original
	key, e := h.fenceKey()
	if e != nil || f == nil || f.generation <= 0 || f.generation != a.generation || f.installation != a.inputs.InstallationID || f.directory != a.directory || f.original != key || f.readPool == nil || f.readLogin != "ynx_e11_read" || f.db == "" {
		return ErrUnknown
	}
	if !a.initial {
		if f.spendPool != nil || f.spendLogin != "" {
			return ErrDenied
		}
	} else if f.spendPool == nil || f.spendPool == f.readPool || f.spendLogin != "ynx_e11_spend" {
		return ErrDenied
	}
	return nil
}

// Only the initial path may reach the SDK's write entry. An already spent
// original is read-only even when local reservation files were restored.
// This observation is not a claim. The original SDK conditional spend remains
// the only durable transition and resolves competing preflights.
func (h *receiverCall) requireUnspent() error {
	if h.ctx == nil || h.ctx.Err() != nil || !h.original.initial || h.entered || h.checkStore() != nil {
		return ErrUnknown
	}
	if _, ok := h.ctx.Deadline(); !ok {
		return ErrDenied
	}
	f := h.fence
	tx, err := f.readPool.BeginTx(h.ctx, &sql.TxOptions{ReadOnly: true, Isolation: sql.LevelReadCommitted})
	if err != nil {
		return ErrUnknown
	}
	defer tx.Rollback()
	if _, err = tx.ExecContext(h.ctx, "SET LOCAL search_path=pg_catalog"); err != nil {
		return ErrUnknown
	}
	var ok, spent bool
	if tx.QueryRowContext(h.ctx, installerFenceCheck, f.db, f.readLogin, "on", false).Scan(&ok) != nil || !ok {
		return ErrUnknown
	}
	k := f.original
	if tx.QueryRowContext(h.ctx, "SELECT spent FROM ONLY ynx_e11.original_slot"+installerFenceMatch, k[0][:], k[1][:], k[2][:], k[3][:], f.installation[:], f.generation, f.directory[:]).Scan(&spent) != nil {
		return ErrUnknown
	}
	if tx.Commit() != nil || h.ctx.Err() != nil {
		return ErrUnknown
	}
	if spent {
		return errors.Join(ErrUnknown, errSpendWithoutResult)
	}
	return nil
}

// Local publication and a committed independent spend are different facts.
// Recheck the original slot after native cleanup, while the operator still
// holds the selection. This path never spends, repairs or retries a slot.
var errSpendWithoutResult = errors.New("E11 spend observed without a conclusive local result")

func (h *receiverCall) reconcileFence(outcome int) error {
	if err := h.checkStore(); err != nil {
		return errors.Join(ErrUnknown, err)
	}
	key, err := h.fenceKey()
	if err != nil {
		return errors.Join(ErrUnknown, err)
	}
	if err = h.fence.current(h.ctx, key); err != nil {
		return errors.Join(ErrUnknown, err)
	}
	if outcome == 0 {
		return errors.Join(ErrUnknown, errSpendWithoutResult)
	}
	if !h.observedSpend || h.entered != h.original.initial ||
		(h.original.initial && outcome != 1) || (!h.original.initial && outcome != 2 && outcome != 3) {
		return ErrUnknown
	}
	return nil
}

//export ynx_cloud_held_fence
func ynx_cloud_held_fence(id C.uintptr_t, initial C.int, raw *C.uint8_t) (ok C.int) {
	if id == 0 || raw == nil || os.Geteuid() != 0 || initial < 0 || initial > 1 {
		return 0
	}
	defer func() {
		if recover() != nil {
			ok = 0
		}
	}()
	h, valid := cgo.Handle(id).Value().(*receiverCall)
	if !valid || h == nil || h.failure != nil || h.fence == nil {
		return 0
	}
	h.failure = ErrUnknown
	key, err := h.fenceKey()
	if err != nil || h.checkStore() != nil || key != *(*[4][32]byte)(unsafe.Pointer(raw)) || h.live() != nil || h.checkWindow(time.Now().UnixMilli()) != nil {
		return 0
	}
	if initial == 1 {
		if !h.original.initial || h.entered {
			return 0
		}
		h.entered = true
		err = h.fence.spend(h.ctx, key)
	} else {
		if h.original.initial && !h.entered {
			return 0
		}
		err = h.fence.current(h.ctx, key)
	}
	if err != nil {
		h.failure = errors.Join(ErrUnknown, err)
		return 0
	}
	if h.live() != nil || h.checkWindow(time.Now().UnixMilli()) != nil {
		return 0
	}
	if initial == 0 {
		h.observedSpend = true
	}
	h.failure = nil
	return 1
}

type originalInstaller struct {
	once    atomic.Bool
	fence   *installerFenceStore
	custody originalInstallCustody
	reviews *installReview
}

func (o installerOriginals) reviewHash() [32]byte {
	h := sha256.New()
	h.Write([]byte("YNX-E11-INSTALL-REVIEW/v1\x00"))
	for _, d := range o.Review {
		h.Write(d[:])
	}
	return [32]byte(h.Sum(nil))
}

// Consume one independently acquired custody object. Only an already
// authenticated installer may use the write route. An installation success
// is never projected as an observation to the IDE.
func (r *originalInstaller) dispatch(ctx context.Context, request, requestSHA, reviewSHA string, write bool) (out reservationRead, err error) {
	if r == nil || !r.once.CompareAndSwap(false, true) {
		return out, ErrUnknown
	}
	return r.dispatchOwned(ctx, request, requestSHA, reviewSHA, write)
}

// Only called after claiming once. Also releases both leases on a rejected frame.
func (r *originalInstaller) dispatchOwned(ctx context.Context, request, requestSHA, reviewSHA string, write bool) (out reservationRead, err error) {
	out.Recovery = "unknown"
	h := receiverCall{ctx: ctx, fence: r.fence, custody: r.custody, reviews: r.reviews}
	defer func() {
		if r.reviews != nil && r.reviews.tx != nil {
			if e := r.reviews.tx.Rollback(); e != nil {
				out.Recovery = "unknown"
				err = errors.Join(err, e, ErrUnknown)
			}
		}
		if r.custody != nil {
			if e := r.custody.releaseInstallerOriginals(); e != nil {
				out.Recovery = "unknown"
				err = errors.Join(err, e, ErrUnknown)
			}
		}
		// Even a successful native read is unusable if the request was
		// cancelled or authority expired while relinquishing ownership.
		if h.last != 0 {
			if e := h.checkWindow(time.Now().UnixMilli()); e != nil {
				out.Recovery = "unknown"
				err = errors.Join(err, ErrUnknown, e)
			}
		}
		if ctx != nil && ctx.Err() != nil {
			out.Recovery = "unknown"
			err = errors.Join(err, ErrUnknown, ctx.Err())
		}
		if err != nil && out.Recovery != "reservedUnknown" && out.Recovery != "unavailable" {
			out.Recovery = "unknown"
		}
	}()
	if ctx == nil || ctx.Err() != nil || r.custody == nil || r.reviews == nil {
		return out, ErrDenied
	}
	if _, ok := ctx.Deadline(); !ok {
		return out, ErrDenied
	}
	h.original, err = r.custody.currentInstallerOriginals(ctx)
	if err != nil {
		return out, err
	}
	a := h.original
	if request != a.requestID || !text(request) || write != a.initial || a.inputs != r.reviews.originals ||
		sha256.Sum256([]byte(request)) != a.inputs.Review[0] || a.directory == [32]byte{} ||
		!filepath.IsAbs(a.absolute) || filepath.Clean(a.absolute) != a.absolute || strings.IndexByte(a.absolute, 0) >= 0 {
		return out, ErrDenied
	}
	id, review := a.inputs.Review[0], a.inputs.reviewHash()
	if hex.EncodeToString(id[:]) != requestSHA || hex.EncodeToString(review[:]) != reviewSHA {
		return out, ErrDenied
	}
	out.RequestID, out.RequestSHA, out.ReviewSHA = request, requestSHA, reviewSHA
	handle := cgo.NewHandle(&h)
	defer handle.Delete()
	if C.ynx_check_held_binding(C.uintptr_t(handle)) != 1 {
		return out, errors.Join(ErrUnknown, h.failure)
	}
	peer, _ := r.custody.(*retainedPeer)
	if os.Geteuid() != 0 || h.fence == nil || !peer.matchesMode(write) {
		out.Recovery = "unavailable"
		return out, ErrDenied
	}
	if e := h.checkStore(); e != nil {
		return out, e
	}
	if write {
		if e := h.requireUnspent(); e != nil {
			return out, e
		}
		if C.ynx_check_held_binding(C.uintptr_t(handle)) != 1 {
			return out, errors.Join(ErrUnknown, h.failure)
		}
	}
	path := C.CString(a.absolute)
	defer C.free(unsafe.Pointer(path))
	var initial C.int
	if write {
		initial = 1
	}
	chain := a.directory
	result := C.ynx_run_held_install(C.uintptr_t(handle), initial, path, (*C.uint8_t)(&chain[0]), (*C.uint8_t)(&id[0]), (*C.uint8_t)(&review[0]))
	if result.finished == 0 || result.attempted == 0 || h.failure != nil || ctx.Err() != nil {
		return out, errors.Join(ErrUnknown, h.failure, ctx.Err(), &installerFault{int(result.fault), int(result.first_error), int(result.cleanup_error)})
	}
	if e := h.reconcileFence(int(result.outcome)); e != nil {
		return out, errors.Join(e, &installerFault{int(result.fault), int(result.first_error), int(result.cleanup_error)})
	}
	var final C.ynx_install_snapshot
	if e := h.snapshot(&final); e != nil {
		return out, errors.Join(ErrUnknown, e)
	}
	switch {
	case write && result.outcome == 1:
		return out, nil
	case !write && result.outcome == 2:
		out.Recovery = "registrationObserved"
		return out, nil
	case !write && result.outcome == 3:
		out.Recovery = "reservedUnknown"
		return out, ErrUnknown
	}
	return out, ErrUnknown
}

// Separate entry points prevent a read adapter from forwarding an install flag.
func (r *originalInstaller) inspectSignerReservation(ctx context.Context, request, requestSHA, reviewSHA string) (reservationRead, error) {
	return r.dispatch(ctx, request, requestSHA, reviewSHA, false)
}
func (r *originalInstaller) installOriginalSigner(ctx context.Context, request, requestSHA, reviewSHA string) error {
	_, err := r.dispatch(ctx, request, requestSHA, reviewSHA, true)
	return err
}

type installerFault struct{ fault, first, cleanup int }

func (*installerFault) Error() string { return "E11 installation receiver did not finish cleanly" }
