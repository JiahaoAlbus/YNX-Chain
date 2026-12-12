//go:build !cgo || (!darwin && !linux)

package ownednode

import (
	"context"
	"errors"
	"os/exec"
	"testing"
)

func TestUnsupportedOriginalProfileKeepsOrdinaryNodeUnqualified(t *testing.T) {
	m := &Manager{sourceBroker: true, accountEngine: true, current4Host: &Current4Host{}, state: persistentState{Observer: &observerRuntimeRecord{}}}
	m.mu.Lock()
	defer m.mu.Unlock()
	core := exec.Command("PUBLIC-never-executed")
	owner, err := m.prepareCurrent4Launch(context.Background(), core)
	if owner != nil || err != nil || m.originalSourceParentProfile == nil || core.Process != nil || len(core.ExtraFiles) != 0 || m.pendingAccount != nil {
		t.Fatal("unsupported profile blocked ordinary Node or minted optional custody", err)
	}
	p := m.originalSourceParentProfile
	_, _ = m.prepareCurrent4Launch(context.Background(), core)
	if m.originalSourceParentProfile != p {
		t.Fatal("unsupported profile was reacquired")
	}
	if done, e := p.closeAfterOriginalLaunch(context.Background(), m); !done || !errors.Is(e, ErrUnsupported) {
		t.Fatal("unsupported partial did not remain explicit", done, e)
	}
}
