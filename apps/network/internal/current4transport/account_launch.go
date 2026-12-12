package current4transport

import (
	"context"
	"errors"
	"os"
	"os/exec"

	"github.com/JiahaoAlbus/YNX-Chain/apps/network/internal/accountengine"
)

// NewLaunchOwnerWithAccountEngine composes only the SAME original prepared
// EngineOwner and exact commands. It accepts no callbacks, selector, raw FD or
// proof provider. Caller first calls accountengine.Prepare/AttachNativeHost.
func NewLaunchOwnerWithAccountEngine(ctx context.Context, core, native ChildSpec, engine *accountengine.EngineOwner) (*LaunchOwner, error) {
	if engine == nil {
		return nil, accountengine.ErrState
	}
	return newLaunchOwner(ctx, core, native, engine)
}
func (o *LaunchOwner) accountStarted(ctx context.Context, side Side, cmd *exec.Cmd) error {
	if o.accountEngine == nil {
		return nil
	}
	if side == Client {
		return o.accountEngine.NativeStarted(ctx, cmd)
	}
	port, err := o.accountEngine.Started(ctx, cmd)
	o.mu.Lock()
	if port != nil {
		o.accountPort = port
	}
	o.mu.Unlock()
	return err
}
func (o *LaunchOwner) accountWaited(side Side, cmd *exec.Cmd, actual error) error {
	if o.accountEngine == nil {
		return nil
	}
	if side == Producer {
		return o.accountEngine.NodeWaited(cmd, actual)
	}
	return o.accountEngine.NativeWaited(cmd, actual)
}

// AccountEnginePort exposes only the original minted strong Port. The zero
// selector getter performs actual CurrentData checks and creates no new port,
// account, Application, proof stream, owner selection or Source authority.
func (o *LaunchOwner) AccountEnginePort(ctx context.Context) (*accountengine.Port, error) {
	if o == nil || ctx == nil {
		return nil, accountengine.ErrState
	}
	o.mu.Lock()
	port := o.accountPort
	o.mu.Unlock()
	if port == nil {
		return nil, accountengine.ErrState
	}
	if _, err := port.CurrentData(ctx); err != nil {
		return nil, err
	}
	return port, nil
}

// DrainAccountBeforeNodeClose is local-only. The normal Node Manager must call
// it BEFORE its original Interrupt/store-close step, not infer remote release
// from EOF/Wait. Deadline retains the same outstanding lease and endpoint debt.
func (o *LaunchOwner) DrainAccountBeforeNodeClose(ctx context.Context) (accountengine.Drain, error) {
	if o == nil || ctx == nil {
		return accountengine.Drain{}, accountengine.ErrState
	}
	if o.accountEngine == nil {
		return accountengine.Drain{LocalUsersDrained: true, LocalComplete: true}, nil
	}
	drain, err := o.accountEngine.DrainBeforeNodeClose(ctx)
	o.mu.Lock()
	o.accountDrain = drain
	o.mu.Unlock()
	return drain, o.withoutExpectedExit(err)
}
func (o *LaunchOwner) writeLaunchBootstrap(ctx context.Context, w *os.File, side Side, ids launchIdentities, stamp socketStamp) error {
	if o.accountEngine == nil {
		return writeOriginalBootstrap(ctx, w, side, ids, stamp, o.generation)
	}
	metadata, err := o.accountEngine.BootstrapEndpoint(ctx, o.children[side].command)
	if err != nil {
		return err
	}
	frame, err := encodeAccountBootstrap(side, ids, stamp, o.generation, metadata)
	if err != nil {
		return err
	}
	if _, err = o.AccountEnginePort(ctx); err != nil {
		return errors.Join(accountengine.ErrRetired, err)
	}
	return o.writeSourceParentBootstrap(ctx, w, side, frame)
}
