package current4transport

import (
	"context"
	"encoding/binary"
	"os"

	"github.com/JiahaoAlbus/YNX-Chain/apps/network/internal/accountengine"
)

// NewLaunchOwnerWithSourceParentTransport adds only a third independent,
// purpose-closed custody port. It cannot select/mint a Source, deadline or
// account. Only the original Native strong Source producer can send BIND.
func NewLaunchOwnerWithSourceParentTransport(ctx context.Context, core, native ChildSpec, account *accountengine.EngineOwner) (*LaunchOwner, error) {
	if account == nil {
		return nil, accountengine.ErrState
	}
	return newLaunchOwnerPorts(ctx, core, native, account, true)
}
func (o *LaunchOwner) writeSourceParentBootstrap(ctx context.Context, w *os.File, side Side, frame []byte) error {
	p := o.sourceParentPair
	if p == nil {
		return o.writeBrokerBootstrap(ctx, w, side, frame)
	}
	p.mu.Lock()
	e := &p.ends[side]
	err := e.checkSocket()
	fd := e.child.inherited
	stamp := e.stamp
	p.mu.Unlock()
	if err != nil {
		return err
	}
	frame = binary.BigEndian.AppendUint32(frame, 2)
	frame = binary.BigEndian.AppendUint32(frame, uint32(fd))
	frame = binary.BigEndian.AppendUint64(frame, stamp.device)
	frame = binary.BigEndian.AppendUint64(frame, stamp.inode)
	if len(frame)-bootstrapHeaderBytes > bootstrapBodyMax {
		return ErrBootstrap
	}
	binary.BigEndian.PutUint16(frame[8:10], 3)
	binary.BigEndian.PutUint32(frame[12:16], uint32(len(frame)-bootstrapHeaderBytes))
	return o.writeBrokerBootstrap(ctx, w, side, frame)
}

// LocalPhysicalReleased is only actual local custody/wait/debt completion. It
// does not settle a remote Source loan, SDK reader or account CLOSE receipt.
func (o *LaunchOwner) LocalPhysicalReleased() bool {
	if o == nil {
		return true
	}
	s := o.Status()
	if s.Transport.ChildWaitPending || !s.Transport.LocalClosed {
		return false
	}
	if s.SourceParent != nil && (s.SourceParent.ChildWaitPending || !s.SourceParent.LocalClosed) {
		return false
	}
	if s.SourceBroker != nil && (s.SourceBroker.ChildWaitPending || !s.SourceBroker.LocalClosed) {
		return false
	}
	if o.HasSourceBroker() && !o.sourceBroker.control.localComplete() {
		return false
	}
	if s.AccountEngineConfigured && (!s.AccountLocalDrain.LocalUsersDrained || !s.AccountLocalDrain.LocalComplete) {
		return false
	}
	return true
}
