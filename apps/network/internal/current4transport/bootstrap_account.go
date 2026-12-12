package current4transport

import (
	"context"
	"encoding/binary"
	"io"
	"math"
	"os"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/apps/network/internal/accountengine"
)

// PurposeKind is fixed by the private P09 launch contract, not a generic
// selector or the SDK account proof wire. No canonical owner is sent here.
const accountPurposeKind = uint32(1)

func encodeAccountBootstrap(side Side, ids launchIdentities, stamp socketStamp, generation uint64, account accountengine.BootstrapData) ([]byte, error) {
	if !validSide(side) || account.Purpose != accountengine.Purpose || account.Descriptor < 3 || int64(account.Descriptor) > math.MaxInt32 || account.Descriptor == ids.inherited[side] || account.Inode == 0 || (account.Device == stamp.device && account.Inode == stamp.inode) {
		return nil, ErrBootstrap
	}
	frame, err := encodeOriginalBootstrap(side, ids, stamp, generation)
	if err != nil {
		return nil, err
	}
	frame = binary.BigEndian.AppendUint32(frame, accountPurposeKind)
	frame = binary.BigEndian.AppendUint32(frame, uint32(account.Descriptor))
	frame = binary.BigEndian.AppendUint64(frame, account.Device)
	frame = binary.BigEndian.AppendUint64(frame, account.Inode)
	if len(frame)-bootstrapHeaderBytes > bootstrapBodyMax {
		return nil, ErrBootstrap
	}
	binary.BigEndian.PutUint16(frame[8:10], 2)
	binary.BigEndian.PutUint32(frame[12:16], uint32(len(frame)-bootstrapHeaderBytes))
	return frame, nil
}
func writeAccountBootstrap(ctx context.Context, w *os.File, frame []byte) error {
	if ctx == nil || w == nil || len(frame) > bootstrapHeaderBytes+bootstrapBodyMax {
		return ErrBootstrap
	}
	deadline := time.Now().Add(5 * time.Second)
	if original, ok := ctx.Deadline(); ok && original.Before(deadline) {
		deadline = original
	}
	if err := w.SetWriteDeadline(deadline); err != nil {
		return err
	}
	for len(frame) > 0 {
		if err := ctx.Err(); err != nil {
			return err
		}
		n, err := w.Write(frame)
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
