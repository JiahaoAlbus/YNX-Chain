package current4transport

import (
	"context"
	"encoding/binary"
	"errors"
	"os"
	"os/exec"

	"github.com/JiahaoAlbus/YNX-Chain/apps/network/internal/accountengine"
)

const SourceBrokerPurpose = "YNX_NETWORK_PRIVATE_FRESH_SCOPE_BROKER/v1"

var ErrBrokerUnknown = errors.New("FRESH_SCOPE_NATIVE_DRAIN_UNKNOWN_PRESERVE_ORIGINAL_SCOPE")

// BrokerDrain is local cooperating-runtime DATA. Graceful drain, local child
// reclamation and UNKNOWN are independent, never remote SDK/Source authority.
type BrokerDrain struct {
	GracefulNativeDrained      bool   `json:"gracefulNativeDrained"`
	LocalProcessReclaimed      bool   `json:"localProcessReclaimed"`
	Unknown                    bool   `json:"unknown"`
	NativeWaitComplete         bool   `json:"nativeWaitComplete"`
	StopRequested              bool   `json:"stopRequested"`
	OriginalAuthFailurePresent bool   `json:"originalAuthFailurePresent"`
	OriginalAuthFailureCode    int32  `json:"originalAuthFailureCode"`
	Reason                     uint32 `json:"reason"`
	FirstCause                 string `json:"firstCause,omitempty"`
}
type freshBrokerLaunch struct {
	pair    *Pair
	control *brokerStopControl
}

// NewLaunchOwnerWithSourceBroker is only the fixed normal owner entry. The
// caller already prepared the same original account EngineOwner/two Cmds.
// Existing v1/v2/v3 constructors do not select this explicit new purpose.
func NewLaunchOwnerWithSourceBroker(ctx context.Context, core, native ChildSpec, account *accountengine.EngineOwner) (*LaunchOwner, error) {
	if account == nil {
		return nil, accountengine.ErrState
	}
	return newLaunchOwnerPorts(ctx, core, native, account, true, true)
}
func (o *LaunchOwner) HasSourceBroker() bool { return o != nil && o.sourceBroker != nil }
func (o *LaunchOwner) newBroker(ctx context.Context, core, native ChildSpec) error {
	p, err := New(ctx)
	if err != nil {
		return err
	}
	o.sourceBroker = &freshBrokerLaunch{pair: p}
	for i, s := range []ChildSpec{core, native} {
		if _, err = p.AttachChild(ctx, Side(i), s.Command, s.ImageSHA256); err != nil {
			return err
		}
	}
	o.sourceBroker.control, err = newBrokerStopControl(ctx, o, native.Command)
	return err
}
func (o *LaunchOwner) sealBroker(ctx context.Context) error {
	if !o.HasSourceBroker() {
		return nil
	}
	if err := o.sourceBroker.control.seal(o); err != nil {
		return err
	}
	return o.sourceBroker.pair.Seal(ctx)
}
func (o *LaunchOwner) brokerBeforeStart(ctx context.Context, cmd *exec.Cmd) error {
	if !o.HasSourceBroker() {
		return nil
	}
	return o.sourceBroker.pair.BeforeStart(ctx, cmd)
}
func (o *LaunchOwner) brokerStarted(ctx context.Context, cmd *exec.Cmd) error {
	if !o.HasSourceBroker() {
		return nil
	}
	return o.sourceBroker.pair.Started(ctx, cmd)
}
func (o *LaunchOwner) brokerWaited(cmd *exec.Cmd, err error) error {
	if !o.HasSourceBroker() {
		return nil
	}
	return o.sourceBroker.pair.Waited(cmd, err)
}
func (o *LaunchOwner) brokerCheck(ctx context.Context) error {
	if !o.HasSourceBroker() {
		return nil
	}
	return o.sourceBroker.pair.Check(ctx)
}
func (o *LaunchOwner) brokerClose(ctx context.Context) error {
	if !o.HasSourceBroker() {
		return nil
	}
	return errors.Join(o.sourceBroker.pair.CloseLocal(ctx), o.sourceBroker.control.close(ctx, o))
}
func (o *LaunchOwner) writeBrokerBootstrap(ctx context.Context, w *os.File, side Side, frame []byte) error {
	if !o.HasSourceBroker() {
		return writeAccountBootstrap(ctx, w, frame)
	}
	p := o.sourceBroker.pair
	p.mu.Lock()
	e := &p.ends[side]
	err := e.checkSocket()
	fd, stamp := e.child.inherited, e.stamp
	p.mu.Unlock()
	if err != nil {
		return err
	}
	frame = binary.BigEndian.AppendUint32(frame, 3)
	frame = binary.BigEndian.AppendUint32(frame, uint32(fd))
	frame = binary.BigEndian.AppendUint64(frame, stamp.device)
	frame = binary.BigEndian.AppendUint64(frame, stamp.inode)
	frame = binary.BigEndian.AppendUint32(frame, 4)
	if side == Client {
		c := o.sourceBroker.control
		frame = binary.BigEndian.AppendUint32(frame, uint32(c.inherited))
		frame = binary.BigEndian.AppendUint64(frame, c.nativeStamp.device)
		frame = binary.BigEndian.AppendUint64(frame, c.nativeStamp.inode)
	} else {
		frame = append(frame, make([]byte, 20)...)
	}
	if len(frame)-bootstrapHeaderBytes > bootstrapBodyMax {
		return ErrBootstrap
	}
	binary.BigEndian.PutUint16(frame[8:10], 4)
	binary.BigEndian.PutUint32(frame[12:16], uint32(len(frame)-bootstrapHeaderBytes))
	return writeAccountBootstrap(ctx, w, frame)
}
func (o *LaunchOwner) DrainFreshScopesBeforeNodeClose(ctx context.Context) (BrokerDrain, error) {
	if !o.HasSourceBroker() {
		return BrokerDrain{GracefulNativeDrained: true}, nil
	}
	if ctx == nil {
		return BrokerDrain{}, ErrState
	}
	return o.sourceBroker.control.drain(ctx, o)
}
