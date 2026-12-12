package ownednode

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"testing"
)

// The original public-input binding is used against real private files and a
// real Manager. All manifests/images here are PUBLIC DATA, not an Auth profile,
// publisher signature, original Core runtime, Source or approval.
func managerCaptureDATAFixture(t *testing.T) (*Manager, string) {
	t.Helper()
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	m, err := New(Config{Directory: filepath.Join(root, DirectoryName), IsolatedFixture: true, StorageQuotaBytes: 16 << 20})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = m.Close(context.Background()) })
	for _, dir := range []string{"config", "bootstrap", "application"} {
		if err = os.Mkdir(filepath.Join(m.observerHome(), dir), 0700); err != nil {
			t.Fatal(err)
		}
	}
	toml := []byte("[rpc]\nladdr = \"\"\n[p2p]\nladdr = \"\"\npex = false\nmax_num_outbound_peers = 0\n")
	genesis := []byte(`{"public":"fixture only, not a Core genesis"}`)
	migration := []byte(`{"public":"not an initialized migration"}`)
	for name, raw := range map[string][]byte{"config/config.toml": toml, "config/genesis.json": genesis, "bootstrap/migration.json": migration, "application/state": []byte(`{"public":"fixture only"}`)} {
		if err = os.WriteFile(filepath.Join(m.observerHome(), name), raw, 0600); err != nil {
			t.Fatal(err)
		}
	}
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	// Real platform bytes are inspected only; this does not execute Core or
	// supply publisher, Auth, Root or Source qualification.
	artifact, err := os.ReadFile(exe)
	if err != nil {
		t.Fatal(err)
	}
	network := RuntimeNetwork{NetworkID32: strings.Repeat("1", 64), NativeChainID: "6423", NativeGenesisSHA256: strings.Repeat("2", 64), CometChainID: "PUBLIC-source-parent-instance", CometGenesisSHA256: hostTestPin(genesis)}
	manifest := RuntimeManifest{Version: RuntimeManifestVersion, ReleaseVersion: "public-data.1", OS: runtime.GOOS, Arch: runtime.GOARCH, ManagedFilename: "node", ArtifactBytes: strconv.Itoa(len(artifact)), ArtifactSHA256: hostTestPin(artifact), SourceRevision: strings.Repeat("3", 40), SourceRepository: "https://example.invalid/public", ArtifactSource: "https://example.invalid/public", OriginalManifestSHA256: strings.Repeat("4", 64), RuntimeContractSHA256: OriginalObserverContractSHA256, Role: "ordinary-observer", Network: network}
	raw, err := json.Marshal(manifest)
	if err != nil {
		t.Fatal(err)
	}
	publicManifest, publicArtifact := filepath.Join(root, "PUBLIC-manifest.json"), filepath.Join(root, "PUBLIC-unexecuted-node")
	if err = os.WriteFile(publicManifest, raw, 0600); err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(publicArtifact, artifact, 0600); err != nil {
		t.Fatal(err)
	}
	candidate, err := OpenRuntimeCandidate(publicManifest, hostTestPin(raw), publicArtifact)
	if err != nil {
		t.Fatal(err)
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if err = m.bindRuntimeCandidate(candidate, network); err != nil {
		t.Fatal(err)
	}
	cfg := ObserverRuntimeConfig{OriginalContractSHA256: OriginalObserverContractSHA256, ConfigSHA256: hostTestPin(toml), MigrationSHA256: hostTestPin(migration), BoundMigrationStateHash: strings.Repeat("a", 64), StateLayout: "atomic-json"}
	if err = m.bindObserverRuntime(context.Background(), cfg); err != nil {
		t.Fatal(err)
	}
	return m, filepath.Join(m.observerHome(), "config", "config.toml")
}

func TestSourceParentManagerDATAUsesSameActualInstance(t *testing.T) {
	images := [3][32]byte{{1}, {2}, {3}} // PUBLIC DATA: does not qualify itself
	m, _ := managerCaptureDATAFixture(t)
	m.mu.Lock()
	capture, err := m.captureOriginalSourceParentManagerLockedDATA(context.Background(), images)
	if err == nil {
		err = capture.recheckSameManagerLockedDATA(context.Background(), m, images)
	}
	m.mu.Unlock()
	if err != nil {
		t.Fatal(err)
	}
	args := capture.copyObserverArgumentsDATA()
	if len(args) < 3 || args[0] != "start-observer" || args[1] != "--observer-home" || args[2] != m.observerHome() {
		t.Fatal("capture lost this instance's actual original arguments", args)
	}
	args[2] = "PUBLIC changed detached copy"
	if capture.copyObserverArgumentsDATA()[2] != m.observerHome() || m.process != nil {
		t.Fatal("DATA copy changed live instance or launched a process")
	}
	other, _ := managerCaptureDATAFixture(t)
	other.mu.Lock()
	err = capture.recheckSameManagerLockedDATA(context.Background(), other, images)
	other.mu.Unlock()
	if !errors.Is(err, errOriginalSourceParentManagerDATA) {
		t.Fatal("a different real Manager substituted for original", err)
	}
	m.mu.Lock()
	err = capture.recheckSameManagerLockedDATA(context.Background(), m, images)
	m.mu.Unlock()
	if err == nil {
		t.Fatal("rejected original capture was reset/reused")
	}
}

func TestSourceParentManagerDATARejectsCurrentImageConfigAndLifetimeDrift(t *testing.T) {
	for _, mode := range []string{"images", "public-input-bytes", "closed", "canceled"} {
		t.Run(mode, func(t *testing.T) {
			m, config := managerCaptureDATAFixture(t)
			images := [3][32]byte{{1}, {2}, {3}}
			m.mu.Lock()
			capture, err := m.captureOriginalSourceParentManagerLockedDATA(context.Background(), images)
			m.mu.Unlock()
			if err != nil {
				t.Fatal(err)
			}
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			switch mode {
			case "images":
				images[2][31] = 1
			case "public-input-bytes":
				if err = os.WriteFile(config, []byte("# changed PUBLIC fixture\n"), 0600); err != nil {
					t.Fatal(err)
				}
			case "closed":
				if err = m.Close(context.Background()); err != nil {
					t.Fatal(err)
				}
			case "canceled":
				cancel()
			}
			m.mu.Lock()
			err = capture.recheckSameManagerLockedDATA(ctx, m, images)
			m.mu.Unlock()
			if err == nil {
				t.Fatal("stale original Manager/image/input/lifetime capture remained current")
			}
		})
	}
}
