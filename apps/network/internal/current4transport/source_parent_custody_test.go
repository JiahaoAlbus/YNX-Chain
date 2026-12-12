package current4transport

import (
	"context"
	"testing"
)

func TestSourceParentSeparateCleanupDebtRetained(t *testing.T) {
	core, native, pin := publicAccountCommands(t, "native")
	account := prepareAccount(t, core, native, pin)
	o, err := NewLaunchOwnerWithSourceParentTransport(context.Background(), ChildSpec{core, pin}, ChildSpec{native, pin}, account)
	if err != nil {
		t.Fatal(err)
	}
	// Real original file is closed outside its owner. Never close a replacement
	// descriptor or discard this same owner just because resource C4 is closed.
	if err = o.sourceParentPair.ends[Producer].file.Close(); err != nil {
		t.Fatal(err)
	}
	_ = o.Stop(context.Background())
	s := o.Status()
	if !s.Transport.LocalClosed || s.Transport.ChildWaitPending || s.SourceParent == nil || s.SourceParent.LocalClosed || o.LocalPhysicalReleased() {
		t.Fatal("third-purpose debt hidden by C4 close", s)
	}
	if core.Process != nil || native.Process != nil {
		t.Fatal("cleanup-only control spawned a process")
	}
}
