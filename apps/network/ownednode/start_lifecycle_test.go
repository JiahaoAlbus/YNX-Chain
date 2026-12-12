//go:build darwin || linux

package ownednode

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/apps/network/localipc"
)

// This is a compiled PUBLIC ordinary-process/CLI opponent, never Core, a
// signed release, a Source or a node with keys/listeners. Its real version
// process supplies the barrier; there is no production scheduling hook.
const startLifecycleProgram = `package main
import("fmt";"os";"os/signal";"time")
func main(){
 if len(os.Args)==3&&os.Args[1]=="version"&&os.Args[2]=="--verbose"{
  if _,e:=os.Stat("PUBLIC-block-version");e==nil{
   os.WriteFile("PUBLIC-version-entered",[]byte("actual version child"),0600)
   for {if _,e=os.Stat("PUBLIC-release-version");e==nil{break};time.Sleep(time.Millisecond)}
  }
  fmt.Println("{\"cometbft\":\"PUBLIC-lifecycle-fixture\",\"abci\":\"PUBLIC\",\"block_protocol\":1,\"p2p_protocol\":8}");return
 }
 if len(os.Args)<2||os.Args[1]!="start-observer"{os.Exit(3)}
 c:=make(chan os.Signal,1);signal.Notify(c,os.Interrupt)
 os.WriteFile("PUBLIC-main-started",[]byte("actual held child, no node"),0600)
 fmt.Println("PUBLIC actual owned foreground process")
 <-c
}`

func startLifecyclePeer(t *testing.T) localipc.Peer {
	t.Helper()
	// Keep the actual Unix socket below its byte limit without depending on a
	// particular machine's volume. Long configured test temp paths use only
	// their nearest short ancestor for this private, disposable peer fixture.
	base, err := filepath.EvalSymlinks(os.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	for len(filepath.Join(base, "ynx-lc-0000000000", "ipc", localipc.SocketName)) > 103 {
		next := filepath.Dir(base)
		if next == base {
			t.Fatal("configured test temp root cannot hold a bounded Unix socket")
		}
		base = next
	}
	root, err := os.MkdirTemp(base, "ynx-lc-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(root) }) // Only this test's private root.
	seen := make(chan localipc.Peer, 1)
	s, err := localipc.Start(context.Background(), localipc.Config{Directory: filepath.Join(root, "ipc"), Handler: func(_ context.Context, p localipc.Peer, _ localipc.Request) (localipc.Result, error) {
		seen <- p
		return localipc.Result{Status: &localipc.Status{Service: "PUBLIC-lifecycle", NodeControl: "unavailable", ResourceContribution: "disabled"}}, nil
	}})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		_ = s.Close(ctx)
	})
	if _, err = localipc.Call(context.Background(), filepath.Join(root, "ipc"), localipc.Request{Version: localipc.Version, ID: "PUBLIC-lifecycle", Operation: "status"}); err != nil {
		t.Fatal(err)
	}
	return <-seen
}

func startLifecycleApproval(t *testing.T, m *Manager, peer localipc.Peer, action, pin string) (Intent, *Approval) {
	t.Helper()
	i, err := m.Prepare(peer, action, pin)
	if err != nil {
		t.Fatal(err)
	}
	a, err := m.Approve(peer, i, true, time.Second*15)
	if err != nil {
		t.Fatal(err)
	}
	return i, a
}

// PUBLIC exact-decision transport only, not an actual visible approval or a
// production publisher. It exercises the normal ApproveNative consumer gate.
type startLifecycleDecision struct {
	expected Intent
	calls    int
}

func (d *startLifecycleDecision) Confirm(_ context.Context, intent Intent, mode string) error {
	d.calls++
	if intent != d.expected || mode != "isolated-lifecycle-fixture" {
		return ErrConsent
	}
	return nil
}

func startLifecycleFixture(t *testing.T, artifact []byte, peer localipc.Peer) (*Manager, Config) {
	t.Helper()
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	cfg := Config{Directory: filepath.Join(root, DirectoryName), IsolatedFixture: true, MaxArtifactBytes: uint64(len(artifact)) + 1, StorageQuotaBytes: 32 << 20, StopGrace: time.Second}
	m, err := New(cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
		defer cancel()
		_ = m.Close(ctx)
	})
	for _, name := range []string{"config", "bootstrap", "application"} {
		if err = os.Mkdir(filepath.Join(m.observerHome(), name), 0700); err != nil {
			t.Fatal(err)
		}
	}
	toml := []byte("[rpc]\nladdr = \"\"\n[p2p]\nladdr = \"\"\npex = false\nmax_num_outbound_peers = 0\n")
	genesis, migration := []byte(`{"PUBLIC":"not a Core genesis"}`), []byte(`{"PUBLIC":"not an initialized migration"}`)
	for name, raw := range map[string][]byte{"config/config.toml": toml, "config/genesis.json": genesis, "bootstrap/migration.json": migration, "application/state": []byte(`{"PUBLIC":"state fixture"}`)} {
		if err = os.WriteFile(filepath.Join(m.observerHome(), name), raw, 0600); err != nil {
			t.Fatal(err)
		}
	}
	network := RuntimeNetwork{NetworkID32: strings.Repeat("1", 64), NativeChainID: "6423", NativeGenesisSHA256: strings.Repeat("2", 64), CometChainID: "PUBLIC-start-lifecycle", CometGenesisSHA256: hostTestPin(genesis)}
	manifest := RuntimeManifest{Version: RuntimeManifestVersion, ReleaseVersion: "PUBLIC-lifecycle.1", OS: runtime.GOOS, Arch: runtime.GOARCH, ManagedFilename: "node", ArtifactBytes: strconv.Itoa(len(artifact)), ArtifactSHA256: hostTestPin(artifact), SourceRevision: strings.Repeat("3", 40), SourceRepository: "https://example.invalid/PUBLIC", ArtifactSource: "https://example.invalid/PUBLIC-child", OriginalManifestSHA256: strings.Repeat("4", 64), RuntimeContractSHA256: OriginalObserverContractSHA256, Role: "ordinary-observer", Network: network}
	raw, _ := json.Marshal(manifest)
	mp, ep := filepath.Join(root, "PUBLIC-manifest.json"), filepath.Join(root, "PUBLIC-artifact")
	if err = os.WriteFile(mp, raw, 0600); err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(ep, artifact, 0600); err != nil {
		t.Fatal(err)
	}
	candidate, err := OpenRuntimeCandidate(mp, hostTestPin(raw), ep)
	if err != nil {
		t.Fatal(err)
	}
	if err = m.ConfigureRuntimeCandidate(peer, candidate, network); err != nil {
		t.Fatal(err)
	}
	if err = m.ConfigureObserverRuntime(context.Background(), peer, ObserverRuntimeConfig{OriginalContractSHA256: OriginalObserverContractSHA256, ConfigSHA256: hostTestPin(toml), MigrationSHA256: hostTestPin(migration), BoundMigrationStateHash: strings.Repeat("a", 64), StateLayout: "atomic-json"}); err != nil {
		t.Fatal(err)
	}
	i, a := startLifecycleApproval(t, m, peer, "install", hostTestPin(artifact))
	if err = m.InstallConfiguredFixture(context.Background(), peer, i, a); err != nil {
		t.Fatal(err)
	}
	return m, cfg
}

func startLifecycleWait(t *testing.T, path string) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
	defer cancel()
	for {
		if _, err := os.Stat(path); err == nil {
			return
		}
		select {
		case <-ctx.Done():
			t.Fatal("actual PUBLIC child barrier missing", path)
		case <-time.After(time.Millisecond):
		}
	}
}

// The existing original cmd CI wrapper selects the NormalCallpoint prefix.
// Only this new root is selected during this module's targeted regression.
func TestCurrent4NormalCallpointStartStopRecovery(t *testing.T) {
	root := t.TempDir()
	source, binary := filepath.Join(root, "PUBLIC-child.go"), filepath.Join(root, "PUBLIC-child")
	if err := os.WriteFile(source, []byte(startLifecycleProgram), 0600); err != nil {
		t.Fatal(err)
	}
	build := exec.Command(filepath.Join(runtime.GOROOT(), "bin", "go"), "build", "-p", "1", "-o", binary, source)
	build.Env = append(os.Environ(), "GOMAXPROCS=2", "GOTOOLCHAIN=local")
	if raw, err := build.CombinedOutput(); err != nil {
		t.Fatalf("PUBLIC foreground fixture compile: %v %s", err, raw)
	}
	artifact, err := os.ReadFile(binary)
	if err != nil {
		t.Fatal(err)
	}
	peer := startLifecyclePeer(t)
	for _, mode := range []string{"stop-before-main", "request-cancel", "close-before-main"} {
		t.Run(mode, func(t *testing.T) {
			m, cfg := startLifecycleFixture(t, artifact, peer)
			home := m.observerHome()
			if err = os.WriteFile(filepath.Join(home, "PUBLIC-block-version"), []byte("PUBLIC actual child barrier"), 0600); err != nil {
				t.Fatal(err)
			}
			i, a := startLifecycleApproval(t, m, peer, "start", "")
			startCtx, cancelStart := context.WithCancel(context.Background())
			defer cancelStart()
			result := make(chan error, 1)
			go func() { _, err := m.Start(startCtx, peer, i, a); result <- err }()
			startLifecycleWait(t, filepath.Join(home, "PUBLIC-version-entered"))
			switch mode {
			case "stop-before-main":
				i, e := m.Prepare(peer, "stop", "")
				if e != nil {
					t.Fatal(e)
				}
				decision := &startLifecycleDecision{expected: i}
				a, e := m.ApproveNative(context.Background(), peer, i, decision)
				if e != nil || decision.calls != 1 {
					t.Fatal("normal exact native stop consumer rejected actual starting owner", e, decision.calls)
				}
				ctx, cancel := context.WithTimeout(context.Background(), time.Second)
				err = m.Stop(ctx, peer, i, a)
				cancel()
				if err != nil {
					t.Fatal("Stop of original in-flight start did not actually join", err)
				}
			case "request-cancel":
				cancelStart()
			case "close-before-main":
				ctx, cancel := context.WithTimeout(context.Background(), time.Second)
				err = m.Close(ctx)
				cancel()
				if err != nil {
					t.Fatal("Close did not join original start before releasing managed directory", err)
				}
			}
			// On the original bug Stop already returned while this original
			// version child was still live, so releasing it starts a late main.
			if err = os.WriteFile(filepath.Join(home, "PUBLIC-release-version"), []byte("PUBLIC old barrier released, not new consent"), 0600); err != nil {
				t.Fatal(err)
			}
			select {
			case err = <-result:
				if err == nil {
					t.Fatal("cancelled/stopped original Start launched a late main child")
				}
			case <-time.After(4 * time.Second):
				t.Fatal("original Start completion was lost")
			}
			if _, e := os.Stat(filepath.Join(home, "PUBLIC-main-started")); !os.IsNotExist(e) {
				t.Fatal("main ran after original stop/cancel", e)
			}
			if err = m.Close(context.Background()); err != nil || !m.PhysicalReleased() {
				t.Fatal("known cancelled start retained unmanaged directory/log custody", err)
			}
			originalArtifact, err := os.ReadFile(filepath.Join(cfg.Directory, "bin", artifactName))
			if err != nil || hostTestPin(originalArtifact) != hostTestPin(artifact) {
				t.Fatal("cancel changed installed original artifact", err)
			}
			reopened, err := New(cfg)
			if err != nil {
				t.Fatal("known pre-start cancellation could not cold reopen", err)
			}
			t.Cleanup(func() { _ = reopened.Close(context.Background()) })
			status, err := reopened.Status(peer)
			if err != nil || status.Stage != "stopped" || status.ProcessOwned || len(reopened.state.Logs) != 1 || !reopened.state.Logs[0].Complete {
				t.Fatal("known cancelled attempt cold-recovered as replay/unknown or lost logs", status, err)
			}
			if _, err = reopened.Start(context.Background(), peer, i, a); !errors.Is(err, ErrConsent) {
				t.Fatal("old consumed start approval replayed after cold reopen", err)
			}
			if err = os.Remove(filepath.Join(home, "PUBLIC-block-version")); err != nil {
				t.Fatal(err)
			}
			i, a = startLifecycleApproval(t, reopened, peer, "start", "")
			if _, err = reopened.Start(context.Background(), peer, i, a); err != nil {
				t.Fatal("fresh explicit consent could not recover stopped ordinary process", err)
			}
			startLifecycleWait(t, filepath.Join(home, "PUBLIC-main-started"))
			i, a = startLifecycleApproval(t, reopened, peer, "stop", "")
			if err = reopened.Stop(context.Background(), peer, i, a); err != nil {
				t.Fatal(err)
			}
		})
	}
}
