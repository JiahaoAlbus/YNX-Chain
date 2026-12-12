package ownednode

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/apps/network/internal/accountengine"
	"github.com/JiahaoAlbus/YNX-Chain/apps/network/internal/current4transport"
)

// Current4Host is a sealed normal bundle profile, not a request DTO or a Source
// grant. Only independently pinned normal build inputs select this executable.
// The old C-only25 package has no such host and therefore never selects it.
type Current4Host struct {
	path, infoPath, imageSHA, infoSHA string
	imageInfo, plistInfo              os.FileInfo
}

const current4HostBundle = "YNX Network Resource Host.app"
const current4HostExecutable = "ynx-network-resource-host"

// OpenBundledCurrent4Host resolves only the fixed sibling in the SAME helper
// package. Image/Info pins are original build inputs, never runtime CLI/JSON.
// This validates DATA provenance, not the separate Root/Source admission.
func OpenBundledCurrent4Host(helperExecutable, independentImageSHA, independentInfoSHA string) (*Current4Host, error) {
	if !filepath.IsAbs(helperExecutable) || filepath.Clean(helperExecutable) != helperExecutable || !lowerHex(independentImageSHA, 32) || !lowerHex(independentInfoSHA, 32) {
		return nil, ErrOriginalReleaseMissing
	}
	base := filepath.Join(filepath.Dir(helperExecutable), current4HostBundle, "Contents")
	h := &Current4Host{path: filepath.Join(base, "MacOS", current4HostExecutable), infoPath: filepath.Join(base, "Info.plist"), imageSHA: independentImageSHA, infoSHA: independentInfoSHA}
	var err error
	h.imageInfo, err = readPinnedHost(h.path, h.imageSHA, nil, true)
	if err != nil {
		return nil, err
	}
	h.plistInfo, err = readPinnedHost(h.infoPath, h.infoSHA, nil, false)
	if err != nil {
		return nil, err
	}
	return h, nil
}
func readPinnedHost(path, pin string, prior os.FileInfo, executable bool) (os.FileInfo, error) {
	real, err := filepath.EvalSymlinks(path)
	if err != nil || real != path {
		return nil, ErrUnsafePath
	}
	info, err := os.Lstat(path)
	if err != nil || !info.Mode().IsRegular() || info.Mode().Perm()&0022 != 0 || info.Mode()&(os.ModeSetuid|os.ModeSetgid) != 0 || info.Size() < 1 || info.Size() > 512<<20 {
		return nil, ErrUnsafePath
	}
	uid, err := ownerUID(info)
	if err != nil || uid != uint32(os.Geteuid()) && uid != 0 || executable && info.Mode().Perm()&0111 == 0 {
		return nil, ErrUnsafePath
	}
	if prior != nil && (!os.SameFile(info, prior) || info.Mode() != prior.Mode() || info.Size() != prior.Size() || !info.ModTime().Equal(prior.ModTime())) {
		return nil, ErrUnsafePath
	}
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	opened, err := f.Stat()
	if err != nil || !os.SameFile(info, opened) {
		return nil, ErrUnsafePath
	}
	hash := sha256.New()
	n, err := io.Copy(hash, io.LimitReader(f, (512<<20)+1))
	if err != nil || n != info.Size() || hex.EncodeToString(hash.Sum(nil)) != pin {
		return nil, ErrUnsafePath
	}
	after, err := os.Lstat(path)
	if err != nil || !os.SameFile(info, after) || after.Mode() != info.Mode() || after.Size() != info.Size() || !after.ModTime().Equal(info.ModTime()) {
		return nil, ErrUnsafePath
	}
	return info, nil
}
func (h *Current4Host) unchanged() error {
	if h == nil {
		return ErrOriginalReleaseMissing
	}
	if _, err := readPinnedHost(h.path, h.imageSHA, h.imageInfo, true); err != nil {
		return err
	}
	_, err := readPinnedHost(h.infoPath, h.infoSHA, h.plistInfo, false)
	return err
}
func (m *Manager) prepareCurrent4Launch(ctx context.Context, core *exec.Cmd) (*current4transport.LaunchOwner, error) {
	if m.current4Host == nil {
		return nil, nil
	}
	// The original Core owner must consume the private stdin mother inside its
	// fixed observer constructor before Start. Do not retarget the legacy CLI.
	if m.state.Observer == nil {
		return nil, ErrOriginalReleaseMissing
	}
	// Source-only qualification cannot prevent the ordinary Node start. Keep
	// the same failed partial until actual Manager cleanup; never reacquire it.
	if m.sourceBroker {
		if m.originalSourceParentProfile == nil {
			_, _ = m.captureOriginalSourceParentNormalProfileLocked(ctx)
		}
		if err := m.originalSourceParentProfile.matchesOriginalChildrenLocked(ctx, m); err != nil {
			m.firstCause(err)
			return nil, nil
		}
	}
	if err := m.current4Host.unchanged(); err != nil {
		return nil, err
	}
	native := exec.Command(m.current4Host.path) // dedicated original entry; no FD/path args
	native.Dir = filepath.Dir(m.current4Host.path)
	native.Env = []string{"LC_ALL=C", "LANG=C", "GOMAXPROCS=1"}
	native.Stdout = io.Discard
	native.Stderr = io.Discard
	native.WaitDelay = 250 * time.Millisecond
	coreSpec := current4transport.ChildSpec{Command: core, ImageSHA256: m.state.ArtifactSHA256}
	nativeSpec := current4transport.ChildSpec{Command: native, ImageSHA256: m.current4Host.imageSHA}
	if !m.accountEngine {
		return current4transport.NewLaunchOwner(ctx, coreSpec, nativeSpec)
	}
	// The account socketpair is created FIRST, separately. The resource owner
	// then assigns its own actual descriptor. No hardcoded slot or shared FD.
	account, err := accountengine.Prepare(ctx, core, coreSpec.ImageSHA256)
	if err != nil {
		m.pendingAccount = account
		return nil, err
	}
	if _, err = account.AttachNativeHost(ctx, native, nativeSpec.ImageSHA256); err != nil {
		m.pendingAccount = account
		return nil, err
	}
	// The protected account profile also owns the separate original Source
	// parent control port. Only the genuine Native Source producer supplies its
	// immutable selection, deadline and cancellation; the v3 capsule carries
	// custody alone. The legacy/default C25 profile never enters this branch.
	var owner *current4transport.LaunchOwner
	if m.sourceBroker {
		// A separate original build profile selects the new private broker.
		// Existing v3 account profiles retain their one-scope constructor.
		owner, err = current4transport.NewLaunchOwnerWithSourceBroker(ctx, coreSpec, nativeSpec, account)
	} else {
		owner, err = current4transport.NewLaunchOwnerWithSourceParentTransport(ctx, coreSpec, nativeSpec, account)
	}
	if err != nil && owner == nil {
		m.pendingAccount = account
	}
	if m.sourceBroker && owner != nil {
		if e := m.originalSourceParentProfile.adoptOriginalLaunch(owner); e != nil {
			err = errors.Join(err, e)
		}
	}
	return owner, err
}

// OpenOriginalEnginePort has no selector. Only the actual live node held by
// this manager can provide the same opaque transport to the original protected
// EngineSource backend. The backend must retain this handle beside its original
// selection; engineReference text is never resolved through a global map.
func (m *Manager) OpenOriginalEnginePort(ctx context.Context) (*accountengine.Port, error) {
	if ctx == nil {
		return nil, ErrConsent
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed || m.sourceBroker || m.process == nil || m.process.stopRequested || m.process.current4 == nil || m.state.Stage != "running" {
		return nil, ErrOriginalReleaseMissing
	}
	if m.originalSourceParentProfile != nil {
		if err := m.originalSourceParentProfile.currentLocked(ctx, m); err != nil {
			return nil, err
		}
	}
	port, err := m.process.current4.AccountEnginePort(ctx)
	if err == nil && m.originalSourceParentProfile != nil {
		err = m.originalSourceParentProfile.currentLocked(ctx, m)
	}
	return port, err
}

// PhysicalReleased is a local lifecycle observation, not a remote Reader ACK.
// The normal helper must keep this owner alive across a bounded Close timeout.
func (m *Manager) PhysicalReleased() bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.released
}
func (m *Manager) retainFailedCurrent4(owner *current4transport.LaunchOwner, cause error) error {
	if owner == nil {
		return cause
	}
	// Cleanup-only context never renews a Source/principal permission window.
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	err := owner.Stop(ctx)
	if !owner.LocalPhysicalReleased() {
		m.pendingCurrent4 = owner
	}
	return errors.Join(cause, err)
}
