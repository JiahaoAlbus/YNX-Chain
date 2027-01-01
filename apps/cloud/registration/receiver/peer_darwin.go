//go:build darwin && arm64 && cgo && ide_installer_review && ide_installer_receiver

package developerauthority

import (
	"context"
	"net"
)

// Keep the authenticated application scope separate from the OS observation.
// Neither a valid process signature nor the Unix uid grants approval.
type retainedPeer struct {
	conn     *net.UnixConn
	expected macPeerFacts
	owner    originalInstallCustody
	// Set only by the admitted operator on its own dedicated channel.
	initialOperator bool
	failed, closed  bool
}

func (p *retainedPeer) currentInstallerOriginals(ctx context.Context) (heldInstallerOriginals, error) {
	var zero heldInstallerOriginals
	if p == nil || p.failed || p.closed || p.owner == nil {
		return zero, ErrUnknown
	}
	p.failed = true
	if ctx == nil || ctx.Err() != nil || p.expected.audit == [32]byte{} || p.expected.cdhash == [20]byte{} {
		return zero, ErrDenied
	}
	before, e := observeMacPeer(p.conn)
	if e != nil || before != p.expected {
		return zero, ErrDenied
	}
	value, e := p.owner.currentInstallerOriginals(ctx)
	if e != nil {
		return zero, e
	}
	after, e := observeMacPeer(p.conn)
	if e != nil || before != after || ctx.Err() != nil {
		return zero, ErrUnknown
	}
	p.failed = false
	return value, nil
}
func (p *retainedPeer) releaseInstallerOriginals() error {
	if p == nil || p.closed {
		return ErrUnknown
	}
	p.closed = true
	if p.owner == nil {
		return ErrUnknown
	}
	// The operator retains the connection to deliver the read-only result.
	return p.owner.releaseInstallerOriginals()
}

func (p *retainedPeer) matchesMode(initial bool) bool {
	return p != nil && p.conn != nil && p.owner != nil && !p.failed && !p.closed && p.initialOperator == initial
}
