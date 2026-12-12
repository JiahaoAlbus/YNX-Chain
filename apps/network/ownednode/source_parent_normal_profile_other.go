//go:build !cgo || (!darwin && !linux)

package ownednode

import (
	"context"
	"github.com/JiahaoAlbus/YNX-Chain/apps/network/internal/current4transport"
)

// Unsupported builds retain one failed partial. They never create a profile,
// Native process, Source grant or retry window; the ordinary Node may continue.
type originalSourceParentNormalProfile struct{ first error }

func (m *Manager) captureOriginalSourceParentNormalProfileLocked(context.Context) (*originalSourceParentNormalProfile, error) {
	p := &originalSourceParentNormalProfile{first: ErrUnsupported}
	m.originalSourceParentProfile = p
	return p, ErrUnsupported
}
func (p *originalSourceParentNormalProfile) currentLocked(context.Context, *Manager) error {
	return ErrUnsupported
}
func (p *originalSourceParentNormalProfile) matchesOriginalChildrenLocked(context.Context, *Manager) error {
	return ErrUnsupported
}
func (p *originalSourceParentNormalProfile) adoptOriginalLaunch(*current4transport.LaunchOwner) error {
	return ErrUnsupported
}
func (p *originalSourceParentNormalProfile) closeAfterOriginalLaunch(context.Context, *Manager) (bool, error) {
	if p == nil {
		return true, nil
	}
	return true, p.first
}
