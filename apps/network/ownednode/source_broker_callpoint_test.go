package ownednode

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/apps/network/internal/accountengine"
	"github.com/JiahaoAlbus/YNX-Chain/apps/network/internal/current4transport"
)

func TestFreshScopeProfileRequiresSeparateOriginalBuildSelection(t *testing.T) {
	for _, cfg := range []Config{
		{SourceBrokerPurpose: current4transport.SourceBrokerPurpose},
		{SourceBrokerPurpose: current4transport.SourceBrokerPurpose, AccountEnginePurpose: accountengine.Purpose},
		{SourceBrokerPurpose: "PUBLIC_UNSUPPORTED_PROFILE", AccountEnginePurpose: accountengine.Purpose, Current4Host: &Current4Host{}},
		{SourceBrokerPurpose: current4transport.SourceBrokerPurpose, Current4Host: &Current4Host{}},
	} {
		cfg.Directory = filepath.Join(t.TempDir(), DirectoryName)
		if m, err := New(cfg); m != nil || !errors.Is(err, ErrOriginalReleaseMissing) {
			t.Fatalf("unsupported/incomplete broker profile reached manager: %v %v", m, err)
		}
		if _, err := os.Lstat(cfg.Directory); !os.IsNotExist(err) {
			t.Fatal("rejected broker profile changed managed data", err)
		}
	}
}

// PUBLIC unexecuted bytes only. The actual manager selects one explicitly new
// profile; it cannot turn old account-purpose configuration into v4 custody.
func TestFreshScopeRootEmptyCannotMintNormalLaunchAndTransportStaysIndependent(t *testing.T) {
	dir, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	base := filepath.Join(dir, current4HostBundle, "Contents")
	if err = os.MkdirAll(filepath.Join(base, "MacOS"), 0700); err != nil {
		t.Fatal(err)
	}
	image, info := []byte("PUBLIC unexecuted v4 Native bytes"), []byte("PUBLIC independently supplied metadata bytes")
	if err = os.WriteFile(filepath.Join(base, "MacOS", current4HostExecutable), image, 0700); err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(filepath.Join(base, "Info.plist"), info, 0600); err != nil {
		t.Fatal(err)
	}
	host, err := OpenBundledCurrent4Host(filepath.Join(dir, "ynx-network-helper"), hostTestPin(image), hostTestPin(info))
	if err != nil {
		t.Fatal(err)
	}
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	exe, err = filepath.EvalSymlinks(exe)
	if err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile(exe)
	if err != nil {
		t.Fatal(err)
	}
	core := exec.Command(exe)
	core.Dir, core.Env = dir, []string{"LC_ALL=C", "LANG=C", "GOMAXPROCS=1"}
	m := &Manager{current4Host: host, accountEngine: true, sourceBroker: true, state: persistentState{Stage: "running", ArtifactSHA256: hostTestPin(raw), Observer: &observerRuntimeRecord{}}}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	m.mu.Lock()
	owner, err := m.prepareCurrent4Launch(ctx, core)
	if owner != nil || err != nil || m.originalSourceParentProfile == nil || m.state.FirstCause == "" || len(core.ExtraFiles) != 0 {
		t.Fatal("unqualified Root reached optional Native or blocked ordinary Node", owner, err)
	}
	partial := m.originalSourceParentProfile
	owner, err = m.prepareCurrent4Launch(ctx, core)
	if owner != nil || err != nil || m.originalSourceParentProfile != partial || len(core.ExtraFiles) != 0 {
		t.Fatal("repeated entry retried the original profile or minted transport", err)
	}
	if done, e := partial.closeAfterOriginalLaunch(ctx, m); !done || e == nil {
		t.Fatal("unqualified original partial lost physical close or first cause", done, e)
	}
	m.mu.Unlock()
	// A PUBLIC transport fixture can independently exercise descriptor custody;
	// it does not inject a producer or enable the normal qualified callpoint.
	native := exec.Command(exe)
	native.Dir, native.Env = core.Dir, append([]string(nil), core.Env...)
	account, err := accountengine.Prepare(ctx, core, hostTestPin(raw))
	if err != nil {
		t.Fatal(err)
	}
	if _, err = account.AttachNativeHost(ctx, native, hostTestPin(raw)); err != nil {
		t.Fatal(err)
	}
	owner, err = current4transport.NewLaunchOwnerWithSourceBroker(ctx, current4transport.ChildSpec{Command: core, ImageSHA256: hostTestPin(raw)}, current4transport.ChildSpec{Command: native, ImageSHA256: hostTestPin(raw)}, account)
	if owner != nil {
		defer owner.Stop(ctx)
	}
	if err != nil || owner == nil || !owner.HasSourceBroker() || core.Process != nil {
		t.Fatal("explicit fresh-scope normal callpoint failed preparation", err)
	}
	// The Core receives one additional broker endpoint. Parent STOP is a
	// separate Go/Native-only pair, with no fake Core descriptor.
	if len(core.ExtraFiles) != 4 {
		t.Fatal("Core broker reused a prior purpose or inherited Native STOP", len(core.ExtraFiles))
	}
	for i, fd := range core.ExtraFiles {
		id, e := fd.Stat()
		if e != nil {
			t.Fatal(e)
		}
		for _, prior := range core.ExtraFiles[:i] {
			before, e := prior.Stat()
			if e != nil || os.SameFile(before, id) {
				t.Fatal("fresh broker shares another purpose endpoint", e)
			}
		}
	}
	m.process = &child{current4: owner}
	if port, e := m.OpenOriginalEnginePort(ctx); port != nil || !errors.Is(e, ErrOriginalReleaseMissing) {
		t.Fatal("fresh profile exposed obsolete initial one-scope port", port, e)
	}
	_ = owner.Stop(ctx)
	if !owner.LocalPhysicalReleased() || core.Process != nil {
		t.Fatal("unstarted broker preparation retained local custody or executed a child")
	}
}
