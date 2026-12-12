//go:build !darwin && !linux

package current4transport

import (
	"context"
	"os/exec"
)

// Preserve the package's existing unsupported-platform compile contract.
// No endpoint, process, Source, or positive drain result can be created here.
type brokerStopControl struct {
	inherited   int
	nativeStamp socketStamp
}

func newBrokerStopControl(context.Context, *LaunchOwner, *exec.Cmd) (*brokerStopControl, error) {
	return nil, ErrUnsupported
}
func (*brokerStopControl) seal(*LaunchOwner) error                   { return ErrUnsupported }
func (*brokerStopControl) request(*LaunchOwner)                      {}
func (*brokerStopControl) interrupt()                                {}
func (*brokerStopControl) close(context.Context, *LaunchOwner) error { return ErrUnsupported }
func (*brokerStopControl) localComplete() bool                       { return false }
func (*brokerStopControl) snapshotLocked(*LaunchOwner) BrokerDrain {
	return BrokerDrain{Unknown: true, FirstCause: ErrUnsupported.Error()}
}
func (*brokerStopControl) drain(context.Context, *LaunchOwner) (BrokerDrain, error) {
	return BrokerDrain{Unknown: true, FirstCause: ErrUnsupported.Error()}, ErrUnsupported
}
