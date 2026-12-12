package current4transport

import (
	"context"
	"encoding/binary"
	"encoding/hex"
	"io"
	"math"
	"os"
	"path/filepath"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/JiahaoAlbus/YNX-Chain/apps/network/localipc"
)

// This original P09 launch DATA envelope is separate from SDK YNC4 frames.
// It transports no Root, principal, read permission, policy or time authority.
const bootstrapMagic = "YNC4LCH1"
const bootstrapBodyMax = 13312
const bootstrapHeaderBytes = 16

type launchIdentities struct {
	parent, core, native localipc.ProcessIdentity
	inherited            [2]int
}

func (o *LaunchOwner) bootstrapIdentities() launchIdentities {
	o.mu.Lock()
	defer o.mu.Unlock()
	return launchIdentities{o.parent, o.children[0].identity, o.children[1].identity, [2]int{o.children[0].inherited.FD(), o.children[1].inherited.FD()}}
}
func safeBootstrapText(s string, min, max int) bool {
	if len(s) < min || len(s) > max || !utf8.ValidString(s) {
		return false
	}
	for _, r := range s {
		if r == 0 || unicode.IsControl(r) {
			return false
		}
	}
	return true
}
func appendBootstrapIdentity(body []byte, id localipc.ProcessIdentity) ([]byte, error) {
	if id.PID < 1 || !safeBootstrapText(id.StartIdentity, 1, 160) || !safeBootstrapText(id.ImagePath, 1, 4096) || !filepath.IsAbs(id.ImagePath) || filepath.Clean(id.ImagePath) != id.ImagePath {
		return nil, ErrBootstrap
	}
	hash, err := hex.DecodeString(id.ImageSHA256)
	if err != nil || len(hash) != 32 || hex.EncodeToString(hash) != id.ImageSHA256 {
		return nil, ErrBootstrap
	}
	body = binary.BigEndian.AppendUint32(body, uint32(id.PID))
	body = binary.BigEndian.AppendUint32(body, id.UID)
	body = binary.BigEndian.AppendUint16(body, uint16(len(id.StartIdentity)))
	body = binary.BigEndian.AppendUint16(body, uint16(len(id.ImagePath)))
	body = append(body, hash...)
	body = append(body, id.StartIdentity...)
	body = append(body, id.ImagePath...)
	return body, nil
}

// encodeOriginalBootstrap is private and only receives same-owner OS readback.
// It must never be used to turn a caller-constructed record into expected pins.
func encodeOriginalBootstrap(side Side, ids launchIdentities, stamp socketStamp, generation uint64) ([]byte, error) {
	if !validSide(side) || ids.inherited[side] < 3 || int64(ids.inherited[side]) > math.MaxInt32 || generation == 0 || stamp.inode == 0 {
		return nil, ErrBootstrap
	}
	body := make([]byte, 0, 512)
	body = binary.BigEndian.AppendUint32(body, uint32(ids.inherited[side]))
	body = binary.BigEndian.AppendUint64(body, generation)
	body = binary.BigEndian.AppendUint64(body, stamp.device)
	body = binary.BigEndian.AppendUint64(body, stamp.inode)
	var err error
	for _, id := range []localipc.ProcessIdentity{ids.parent, ids.core, ids.native} {
		body, err = appendBootstrapIdentity(body, id)
		if err != nil {
			return nil, err
		}
	}
	if len(body) > bootstrapBodyMax {
		return nil, ErrBootstrap
	}
	frame := make([]byte, bootstrapHeaderBytes, bootstrapHeaderBytes+len(body))
	copy(frame, bootstrapMagic)
	binary.BigEndian.PutUint16(frame[8:10], 1)
	frame[10] = byte(side) + 1
	binary.BigEndian.PutUint32(frame[12:16], uint32(len(body)))
	return append(frame, body...), nil
}
func writeOriginalBootstrap(ctx context.Context, w *os.File, side Side, ids launchIdentities, stamp socketStamp, generation uint64) error {
	if ctx == nil || w == nil {
		return ErrBootstrap
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	frame, err := encodeOriginalBootstrap(side, ids, stamp, generation)
	if err != nil {
		return err
	}
	deadline := time.Now().Add(5 * time.Second)
	if original, ok := ctx.Deadline(); ok && original.Before(deadline) {
		deadline = original
	}
	if err = w.SetWriteDeadline(deadline); err != nil {
		return err
	}
	for len(frame) > 0 {
		if err = ctx.Err(); err != nil {
			return err
		}
		var n int
		n, err = w.Write(frame)
		if n > 0 {
			frame = frame[n:]
		}
		if err != nil {
			return err
		}
		if n == 0 {
			return io.ErrShortWrite
		}
	}
	return ctx.Err()
}
