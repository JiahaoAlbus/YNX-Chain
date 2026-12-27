//go:build darwin && arm64 && cgo && ide_reservation_reader

package developerauthority

import (
	"bufio"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net"
	"time"
	"unicode/utf8"
)

// A private operator retains its own preselected process identity and original
// project lease. No untrusted message supplies a pin, dial address or callback.
type reservationReader struct {
	installer macPeerFacts
	current   func(context.Context) error
}

func (r reservationReader) inspect(ctx context.Context, c *net.UnixConn, id string, review [32]byte) (reservationRead, error) {
	if r.installer.uid != 0 {
		if c != nil {
			_ = c.Close()
		}
		return reservationRead{}, ErrDenied
	}
	return r.exchange(ctx, c, id, review)
}

func (r reservationReader) exchange(ctx context.Context, c *net.UnixConn, id string, review [32]byte) (out reservationRead, err error) {
	if c == nil {
		return out, ErrDenied
	}
	defer func() {
		err = errors.Join(err, c.Close())
		if ctx != nil && ctx.Err() != nil {
			err = errors.Join(err, ctx.Err())
		}
		if err != nil {
			out = reservationRead{}
			err = errors.Join(ErrUnknown, err)
		}
	}()
	if ctx == nil || ctx.Err() != nil || r.current == nil || !text(id) || !utf8.ValidString(id) || review == [32]byte{} || r.installer.audit == [32]byte{} || r.installer.cdhash == [20]byte{} {
		return out, ErrDenied
	}
	deadline, ok := ctx.Deadline()
	if !ok {
		return out, ErrDenied
	}
	if e := c.SetDeadline(deadline); e != nil {
		return out, e
	}
	stop := context.AfterFunc(ctx, func() { _ = c.SetDeadline(time.Now()) })
	defer stop()
	check := func() error {
		if e := r.current(ctx); e != nil {
			return e
		}
		if fact, e := observeMacPeer(c); e != nil || fact != r.installer || ctx.Err() != nil {
			return ErrDenied
		}
		return nil
	}
	if e := check(); e != nil {
		return out, e
	}
	req := sha256.Sum256([]byte(id))
	frame := append([]byte("E11READ2"), req[:]...)
	frame = append(frame, review[:]...)
	if n, e := c.Write(frame); e != nil || n != len(frame) {
		return out, errors.Join(ErrUnknown, e)
	}
	br := bufio.NewReaderSize(c, 4096)
	line, e := br.ReadSlice('\n')
	if e != nil {
		return out, e
	}
	var row reservationRead
	if json.Unmarshal(line, &row) != nil || row.RequestID != id || row.RequestSHA != hex.EncodeToString(req[:]) || row.ReviewSHA != hex.EncodeToString(review[:]) {
		return out, ErrDenied
	}
	canonical, e := json.Marshal(row)
	if e != nil || !bytes.Equal(line, append(canonical, '\n')) {
		return out, ErrDenied
	}
	switch row.Recovery {
	case "registrationObserved", "reservedUnknown", "unknown", "unavailable":
	default:
		return out, ErrDenied
	}
	if e := check(); e != nil {
		return out, e
	}
	if n, e := c.Write([]byte{6}); e != nil || n != 1 {
		return out, errors.Join(ErrUnknown, e)
	}
	if ack, e := br.ReadByte(); e != nil || ack != 6 {
		return out, ErrUnknown
	}
	if _, e := br.ReadByte(); e != io.EOF {
		return out, ErrUnknown
	}
	if e := r.current(ctx); e != nil {
		return out, e
	}
	return row, nil
}
