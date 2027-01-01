//go:build darwin && arm64 && cgo && ide_installer_review && ide_installer_receiver

package developerauthority

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"time"
	"unicode/utf8"
)

// One already admitted, dedicated Unix stream. The host selects requestID
// independently. The peer can neither select another record nor request a write.
func (r *originalInstaller) serveReservationRead(ctx context.Context, requestID string) (err error) {
	if r == nil || !r.once.CompareAndSwap(false, true) {
		return ErrUnknown
	}
	dispatched := false
	defer func() {
		if !dispatched {
			_, cleanup := r.dispatchOwned(nil, "", "", "", false)
			err = errors.Join(err, cleanup)
		}
	}()
	p, ok := r.custody.(*retainedPeer)
	if !ok || p == nil || p.conn == nil {
		return ErrDenied
	}
	c := p.conn
	defer func() { err = errors.Join(err, c.Close()) }()
	if !p.matchesMode(false) || ctx == nil || ctx.Err() != nil || !text(requestID) || !utf8.ValidString(requestID) {
		return ErrDenied
	}
	deadline, ok := ctx.Deadline()
	if !ok {
		return ErrDenied
	}
	if e := c.SetDeadline(deadline); e != nil {
		return e
	}
	stop := context.AfterFunc(ctx, func() { _ = c.SetDeadline(time.Now()) })
	defer stop()
	if fact, e := observeMacPeer(c); e != nil || fact != p.expected {
		return ErrDenied
	}
	var frame [72]byte
	if _, e := io.ReadFull(c, frame[:]); e != nil {
		return errors.Join(ErrUnknown, e)
	}
	duplex := string(frame[:8]) == "E11READ2"
	if (!duplex && string(frame[:8]) != "E11READ1") || [32]byte(frame[8:40]) != sha256.Sum256([]byte(requestID)) {
		return ErrDenied
	}
	dispatched = true
	row, e := r.dispatchOwned(ctx, requestID, hex.EncodeToString(frame[8:40]), hex.EncodeToString(frame[40:]), false)
	if row.RequestID != requestID || ctx.Err() != nil {
		return errors.Join(ErrUnknown, e, ctx.Err())
	}
	switch row.Recovery {
	case "registrationObserved":
		if e != nil {
			return errors.Join(ErrUnknown, e)
		}
	case "reservedUnknown", "unknown", "unavailable":
	default:
		return errors.Join(ErrUnknown, e)
	}
	data, marshalErr := json.Marshal(row)
	if marshalErr != nil {
		return errors.Join(ErrUnknown, e, marshalErr)
	}
	data = append(data, '\n')
	if fact, fault := observeMacPeer(c); fault != nil || fact != p.expected || ctx.Err() != nil {
		return errors.Join(ErrUnknown, e)
	}
	n, sendErr := c.Write(data)
	if sendErr != nil || n != len(data) || ctx.Err() != nil {
		return errors.Join(ErrUnknown, e, sendErr, ctx.Err())
	}
	if duplex {
		var ack [1]byte
		if _, fault := io.ReadFull(c, ack[:]); fault != nil || ack[0] != 6 {
			return errors.Join(ErrUnknown, e, fault)
		}
		if fact, fault := observeMacPeer(c); fault != nil || fact != p.expected || ctx.Err() != nil {
			return errors.Join(ErrUnknown, e)
		}
		if n, fault := c.Write([]byte{6}); fault != nil || n != 1 {
			return errors.Join(ErrUnknown, e, fault)
		}
	}
	return e
}
