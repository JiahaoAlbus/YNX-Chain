package ownednode

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"
)

// PUBLIC provenance/custody only. No child executes, genuine Source is minted,
// Core App is constructed, or production runtime/Wallet permission is admitted.
func TestNormalAccountProfileOwnsIndependentSourceParentPort(t *testing.T) {
	dir, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	base := filepath.Join(dir, current4HostBundle, "Contents")
	if err = os.MkdirAll(filepath.Join(base, "MacOS"), 0700); err != nil {
		t.Fatal(err)
	}
	image := []byte("PUBLIC unexecuted independent Native profile bytes")
	info := []byte("PUBLIC original profile; no Source qualification")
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
	core := exec.Command(exe) // the normal owner still supplies the actual Cmd
	core.Dir = dir
	core.Env = []string{"LC_ALL=C", "LANG=C", "GOMAXPROCS=1"}
	m := &Manager{current4Host: host, accountEngine: true, state: persistentState{ArtifactSHA256: hostTestPin(raw), Observer: &observerRuntimeRecord{}}}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	owner, err := m.prepareCurrent4Launch(ctx, core)
	if owner != nil {
		defer owner.Stop(ctx)
	}
	if err != nil || owner == nil || core.Process != nil {
		t.Fatal("normal protected profile did not prepare its original ports", err)
	}
	if len(core.ExtraFiles) != 3 {
		t.Fatal("account, Source parent and Current4 must have separate endpoints", len(core.ExtraFiles))
	}
	var identities []os.FileInfo
	for _, file := range core.ExtraFiles {
		id, e := file.Stat()
		if e != nil {
			t.Fatal(e)
		}
		for _, prior := range identities {
			if os.SameFile(prior, id) {
				t.Fatal("normal profile reused an endpoint across purposes")
			}
		}
		identities = append(identities, id)
	}
	if err = owner.Stop(ctx); err != nil {
		t.Fatal("same original unstarted owner failed local cleanup", err)
	}
	if core.Process != nil || m.pendingAccount != nil || m.pendingCurrent4 != nil {
		t.Fatal("custody-only preparation started a process or lost a partial owner")
	}
}
