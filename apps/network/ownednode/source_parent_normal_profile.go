//go:build cgo && (darwin || linux)

package ownednode

import (
	"context"
	"encoding/hex"
	"errors"

	"github.com/JiahaoAlbus/YNX-Chain/apps/network/internal/current4transport"
	profile "github.com/JiahaoAlbus/YNX-Chain/packages/wallet-auth/go/sourceparentprofile"
)

// This private worker retains the genuine actor/partial through cancelled waits.
// No Manager pointer enters the actor, C, Native or a public provider. Physical
// image reads run outside the Manager mutex; only immutable results return.
type originalSourceParentProfileResult struct {
	code      *profile.Owner
	images    profile.Images
	hasImages bool
	drain     profile.Drain
	closing   bool
	err       error
}
type originalSourceParentProfileWork struct {
	done   chan struct{}
	result originalSourceParentProfileResult
}

func beginOriginalSourceParentProfileWork(fn func() originalSourceParentProfileResult) *originalSourceParentProfileWork {
	w := &originalSourceParentProfileWork{done: make(chan struct{})}
	go func() { w.result = fn(); close(w.done) }()
	return w
}

type originalSourceParentNormalProfile struct {
	code             *profile.Owner
	manager          *originalSourceParentManagerCaptureDATA
	launch           *current4transport.LaunchOwner
	first            error
	work             *originalSourceParentProfileWork
	images           profile.Images
	physicallyClosed bool
}

func (p *originalSourceParentNormalProfile) remember(err error) error {
	if err != nil && p.first == nil {
		p.first = err
	}
	return p.first
}

// Caller holds m.mu on entry and return. Close can retire the same Manager while
// this wait is unlocked; the original worker is never replaced after timeout.
func (p *originalSourceParentNormalProfile) awaitLocked(ctx context.Context, m *Manager) error {
	w := p.work
	if w == nil {
		return nil
	}
	m.mu.Unlock()
	var waitErr error
	select {
	case <-w.done:
	case <-ctx.Done():
		waitErr = ctx.Err()
	}
	m.mu.Lock()
	if waitErr != nil {
		p.remember(waitErr)
		return waitErr
	}
	if p.work == w {
		r := w.result
		if r.code != nil {
			p.code = r.code
		}
		if r.hasImages {
			p.images = r.images
		}
		if r.closing {
			p.physicallyClosed = r.drain.PhysicalDone
		}
		p.remember(r.err)
		p.work = nil
	}
	return p.first
}
func (m *Manager) captureOriginalSourceParentNormalProfileLocked(ctx context.Context) (*originalSourceParentNormalProfile, error) {
	p := &originalSourceParentNormalProfile{}
	// Publish custody before unlocking, including an acquisition still in flight.
	m.originalSourceParentProfile = p
	p.work = beginOriginalSourceParentProfileWork(func() originalSourceParentProfileResult {
		code, err := profile.AcquireOriginalParentProfile()
		r := originalSourceParentProfileResult{code: code, err: err}
		if err == nil {
			r.images, r.err = code.ReadOriginalImagesDATA()
			r.hasImages = r.err == nil
		}
		return r
	})
	if err := p.awaitLocked(ctx, m); err != nil {
		return p, err
	}
	if m.closed || ctx.Err() != nil {
		return p, p.remember(errors.Join(ErrClosed, ctx.Err()))
	}
	var err error
	p.manager, err = m.captureOriginalSourceParentManagerLockedDATA(ctx, [3][32]byte(p.images))
	if err == nil {
		err = p.currentLocked(ctx, m)
	}
	return p, p.remember(err)
}
func (p *originalSourceParentNormalProfile) currentLocked(ctx context.Context, m *Manager) error {
	if p == nil {
		return errOriginalSourceParentManagerDATA
	}
	if p.first != nil {
		return p.first
	}
	if p.code == nil || p.manager == nil || p.physicallyClosed || p.work != nil {
		return p.remember(errOriginalSourceParentManagerDATA)
	}
	code := p.code
	p.work = beginOriginalSourceParentProfileWork(func() originalSourceParentProfileResult {
		images, err := code.ReadOriginalImagesDATA()
		if err == nil {
			err = code.Current()
		}
		if err != nil {
			code.Retire()
		}
		return originalSourceParentProfileResult{images: images, hasImages: err == nil, err: err}
	})
	if err := p.awaitLocked(ctx, m); err != nil {
		return err
	}
	if m.closed || ctx.Err() != nil {
		return p.remember(errors.Join(ErrClosed, ctx.Err()))
	}
	if err := p.manager.recheckSameManagerLockedDATA(ctx, m, [3][32]byte(p.images)); err != nil {
		p.manager.retireDATA()
		return p.remember(err)
	}
	return nil
}
func (p *originalSourceParentNormalProfile) matchesOriginalChildrenLocked(ctx context.Context, m *Manager) error {
	// One captured profile belongs to one original launch. A normal Node restart
	// may continue, but cannot renew the original optional Source window.
	if p != nil && p.launch != nil {
		return p.remember(ErrOriginalReleaseMissing)
	}
	if err := p.currentLocked(ctx, m); err != nil {
		return err
	}
	if hex.EncodeToString(p.images[1][:]) != m.state.ArtifactSHA256 || m.current4Host == nil || hex.EncodeToString(p.images[2][:]) != m.current4Host.imageSHA {
		return p.remember(errOriginalSourceParentManagerDATA)
	}
	return p.currentLocked(ctx, m)
}
func (p *originalSourceParentNormalProfile) adoptOriginalLaunch(launch *current4transport.LaunchOwner) error {
	if p == nil || launch == nil || p.launch != nil || p.first != nil {
		return errOriginalSourceParentManagerDATA
	}
	p.launch = launch
	return nil
}
func (p *originalSourceParentNormalProfile) closeAfterOriginalLaunch(ctx context.Context, m *Manager) (bool, error) {
	if p == nil {
		return true, nil
	}
	if p.manager != nil {
		p.manager.retireDATA()
	}
	// Even cancelled acquisition/read retains the same worker until it returns.
	for p.work != nil {
		w := p.work
		_ = p.awaitLocked(ctx, m)
		if p.work == w {
			return false, errors.Join(p.first, ctx.Err(), ErrReconcile)
		}
		// A concurrent Close may have adopted this result and started the
		// same actor cleanup. Await that held job, never start another one.
	}
	if p.launch != nil && !p.launch.LocalPhysicalReleased() {
		return false, errors.Join(p.first, ErrReconcile)
	}
	if p.physicallyClosed {
		return true, p.first
	}
	if p.code == nil {
		return true, p.first
	}
	code := p.code
	p.work = beginOriginalSourceParentProfileWork(func() originalSourceParentProfileResult {
		code.Retire()
		d := code.Close()
		var err error
		if d.Failure.Present {
			err = d.Failure
		}
		return originalSourceParentProfileResult{closing: true, drain: d, err: err}
	})
	_ = p.awaitLocked(ctx, m)
	if p.work != nil {
		return false, errors.Join(p.first, ctx.Err(), ErrReconcile)
	}
	return p.physicallyClosed, p.first
}
