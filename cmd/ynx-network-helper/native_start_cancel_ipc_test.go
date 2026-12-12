package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"go/ast"
	"go/parser"
	"go/token"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/apps/network/localipc"
	"github.com/JiahaoAlbus/YNX-Chain/apps/network/ownednode"
)

func nativeCancelDigest(raw []byte) string {
	hash := sha256.Sum256(raw)
	return hex.EncodeToString(hash[:])
}

func TestNetworkStartingNodeCapabilitiesRemainObservations(t *testing.T) {
	for _, stage := range []string{"starting", "running", "stopped", "reconcile_required"} {
		for _, prompt := range []bool{false, true} {
			status := ownednode.Status{Stage: stage, Mode: "production", ProcessOwned: stage == "running"}
			caps := nodeCapabilitiesFromStatus(status, prompt)
			if caps.Stop != (prompt && (stage == "starting" || stage == "running")) || caps.Install || caps.Start || caps.Restart || !caps.Read || caps.VisibleConsent != prompt {
				t.Fatal("starting hint promoted release/consent or cold state into control", status, prompt, caps)
			}
		}
	}
}

// Reuse the already validated PUBLIC foreground/version opponent rather than
// adding another runtime ABI. The two instrumentation writes belong only to
// this test build: actual version PID readback and malformed-version negative.
func nativeCancelProgram(t *testing.T) string {
	t.Helper()
	p := filepath.Join("../..", "apps/network/ownednode/start_lifecycle_test.go")
	f, err := parser.ParseFile(token.NewFileSet(), p, nil, 0)
	if err != nil {
		t.Fatal(err)
	}
	var program string
	ast.Inspect(f, func(n ast.Node) bool {
		v, ok := n.(*ast.ValueSpec)
		if !ok || len(v.Names) != 1 || v.Names[0].Name != "startLifecycleProgram" || len(v.Values) != 1 {
			return true
		}
		lit, ok := v.Values[0].(*ast.BasicLit)
		if ok {
			program, err = strconv.Unquote(lit.Value)
		}
		return false
	})
	if err != nil || program == "" {
		t.Fatal("original PUBLIC lifecycle program not supplied", err)
	}
	program = strings.Replace(program, `import("fmt";`, `import("fmt";"strconv";`, 1)
	version := `if len(os.Args)==3&&os.Args[1]=="version"&&os.Args[2]=="--verbose"{`
	if strings.Count(program, version) != 1 {
		t.Fatal("original PUBLIC version contract changed")
	}
	return strings.Replace(program, version, version+`
 os.WriteFile("PUBLIC-version-pid",[]byte(strconv.Itoa(os.Getpid())),0600)
 if _,e:=os.Stat("PUBLIC-invalid-version");e==nil{fmt.Print("invalid PUBLIC version");return}
`, 1)
}

func nativeCancelRoot(t *testing.T) string {
	t.Helper()
	base, err := filepath.EvalSymlinks(os.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	for len(filepath.Join(base, "ynx-nc-0000000000", "ipc-approved-stop", localipc.SocketName)) > 103 {
		next := filepath.Dir(base)
		if next == base {
			t.Fatal("configured test temp root exceeds actual Unix socket limit")
		}
		base = next
	}
	root, err := os.MkdirTemp(base, "ynx-nc-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(root) })
	return root
}

func nativeCancelFixture(t *testing.T, artifact []byte, peer localipc.Peer) (*ownednode.Manager, ownednode.Config) {
	t.Helper()
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	cfg := ownednode.Config{Directory: filepath.Join(root, ownednode.DirectoryName), IsolatedFixture: true, MaxArtifactBytes: uint64(len(artifact)) + 1, StorageQuotaBytes: 32 << 20, StopGrace: time.Second}
	m, err := ownednode.New(cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = m.Close(context.Background()) })
	home := filepath.Join(cfg.Directory, "data")
	for _, name := range []string{"config", "bootstrap", "application"} {
		if err = os.Mkdir(filepath.Join(home, name), 0700); err != nil {
			t.Fatal(err)
		}
	}
	toml := []byte("[rpc]\nladdr = \"\"\n[p2p]\nladdr = \"\"\npex = false\nmax_num_outbound_peers = 0\n")
	genesis, migration := []byte(`{"PUBLIC":"not a Core genesis"}`), []byte(`{"PUBLIC":"not an initialized migration"}`)
	for name, raw := range map[string][]byte{"config/config.toml": toml, "config/genesis.json": genesis, "bootstrap/migration.json": migration, "application/state": []byte(`{"PUBLIC":"state fixture"}`)} {
		if err = os.WriteFile(filepath.Join(home, name), raw, 0600); err != nil {
			t.Fatal(err)
		}
	}
	network := ownednode.RuntimeNetwork{NetworkID32: strings.Repeat("1", 64), NativeChainID: "6423", NativeGenesisSHA256: strings.Repeat("2", 64), CometChainID: "PUBLIC-start-cancel", CometGenesisSHA256: nativeCancelDigest(genesis)}
	manifest := ownednode.RuntimeManifest{Version: ownednode.RuntimeManifestVersion, ReleaseVersion: "PUBLIC-cancel.1", OS: runtime.GOOS, Arch: runtime.GOARCH, ManagedFilename: "node", ArtifactBytes: strconv.Itoa(len(artifact)), ArtifactSHA256: nativeCancelDigest(artifact), SourceRevision: strings.Repeat("3", 40), SourceRepository: "https://example.invalid/PUBLIC", ArtifactSource: "https://example.invalid/PUBLIC-child", OriginalManifestSHA256: strings.Repeat("4", 64), RuntimeContractSHA256: ownednode.OriginalObserverContractSHA256, Role: "ordinary-observer", Network: network}
	raw, _ := json.Marshal(manifest)
	mp, ep := filepath.Join(root, "PUBLIC-manifest.json"), filepath.Join(root, "PUBLIC-artifact")
	if err = os.WriteFile(mp, raw, 0600); err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(ep, artifact, 0600); err != nil {
		t.Fatal(err)
	}
	candidate, err := ownednode.OpenRuntimeCandidate(mp, nativeCancelDigest(raw), ep)
	if err != nil {
		t.Fatal(err)
	}
	if err = m.ConfigureRuntimeCandidate(peer, candidate, network); err != nil {
		t.Fatal(err)
	}
	if err = m.ConfigureObserverRuntime(context.Background(), peer, ownednode.ObserverRuntimeConfig{OriginalContractSHA256: ownednode.OriginalObserverContractSHA256, ConfigSHA256: nativeCancelDigest(toml), MigrationSHA256: nativeCancelDigest(migration), BoundMigrationStateHash: strings.Repeat("a", 64), StateLayout: "atomic-json"}); err != nil {
		t.Fatal(err)
	}
	i, err := m.Prepare(peer, "install", nativeCancelDigest(artifact))
	if err != nil {
		t.Fatal(err)
	}
	a, err := m.Approve(peer, i, true, time.Second*15)
	if err != nil {
		t.Fatal(err)
	}
	if err = m.InstallConfiguredFixture(context.Background(), peer, i, a); err != nil {
		t.Fatal(err)
	}
	return m, cfg
}

func TestNetworkNativeStartCancellationThroughOriginalUnixIPC(t *testing.T) {
	if runtime.GOOS != "darwin" && runtime.GOOS != "linux" {
		t.Skip("original Unix process custody required")
	}
	dir := t.TempDir()
	source, binary := filepath.Join(dir, "PUBLIC-child.go"), filepath.Join(dir, "PUBLIC-child")
	if err := os.WriteFile(source, []byte(nativeCancelProgram(t)), 0600); err != nil {
		t.Fatal(err)
	}
	build := exec.Command(filepath.Join(runtime.GOROOT(), "bin", "go"), "build", "-p", "1", "-o", binary, source)
	build.Env = append(os.Environ(), "GOMAXPROCS=2", "GOTOOLCHAIN=local")
	if raw, err := build.CombinedOutput(); err != nil {
		t.Fatalf("original PUBLIC lifecycle opponent: %v %s", err, raw)
	}
	artifact, err := os.ReadFile(binary)
	if err != nil {
		t.Fatal(err)
	}
	root := nativeCancelRoot(t)
	seen := make(chan localipc.Peer, 1)
	identity, err := localipc.Start(context.Background(), localipc.Config{Directory: filepath.Join(root, "identity"), Handler: func(_ context.Context, p localipc.Peer, _ localipc.Request) (localipc.Result, error) {
		seen <- p
		return localipc.Result{Status: &localipc.Status{Service: "PUBLIC-cancel", NodeControl: "unavailable", ResourceContribution: "disabled"}}, nil
	}})
	if err != nil {
		t.Fatal(err)
	}
	defer identity.Close(context.Background())
	if _, err = localipc.Call(context.Background(), filepath.Join(root, "identity"), localipc.Request{Version: localipc.Version, ID: "peer", Operation: "status"}); err != nil {
		t.Fatal(err)
	}
	peer := <-seen
	for _, mode := range []string{"disconnect", "approved-stop", "cold-unknown"} {
		t.Run(mode, func(t *testing.T) {
			node, cfg := nativeCancelFixture(t, artifact, peer)
			home := filepath.Join(cfg.Directory, "data")
			flag := "PUBLIC-block-version"
			if mode == "cold-unknown" {
				flag = "PUBLIC-invalid-version"
			}
			if err = os.WriteFile(filepath.Join(home, flag), []byte("PUBLIC test-only mode"), 0600); err != nil {
				t.Fatal(err)
			}
			var prompts atomic.Int32
			prompt := testNodeDecision(func(_ context.Context, intent ownednode.Intent, mode string) error {
				if mode != "isolated-lifecycle-fixture" {
					return ownednode.ErrConsent
				}
				current, e := node.Prepare(peer, intent.Action, intent.ArtifactSHA256)
				if e != nil || current != intent {
					return ownednode.ErrConsent
				}
				prompts.Add(1)
				return nil // Isolated exact transport, not a visible person/Root.
			})
			ipcDir := filepath.Join(root, "ipc-"+mode)
			server, err := startNativeService(context.Background(), ipcDir, nil, node, nil, prompt)
			if err != nil {
				t.Fatal(err)
			}
			defer server.Close(context.Background())
			call := func(ctx context.Context, operation string, payload any) (localipc.Response, error) {
				raw, _ := json.Marshal(payload)
				return localipc.Call(ctx, ipcDir, localipc.Request{Version: localipc.Version, ID: "PUBLIC_" + operation, Operation: operation, Payload: raw})
			}
			prepare := func(action string) ownednode.Intent {
				t.Helper()
				r, e := call(context.Background(), "node_prepare", map[string]any{"action": action})
				var out struct {
					Code string
					Node ownednode.Intent
				}
				if e != nil || r.Result == nil || json.Unmarshal(r.Result.Payload, &out) != nil || out.Code != "PREPARED" {
					t.Fatal("original IPC intent unavailable", e, r)
				}
				return out.Node
			}
			read := func(ctx context.Context) (ownednode.Status, nodeCapabilitySet) {
				t.Helper()
				r, e := call(ctx, "node_status", map[string]any{})
				var out struct {
					Code            string
					Node            ownednode.Status
					Capabilities    nodeCapabilitySet
					ProductionGrant bool
				}
				if e != nil || r.Result == nil || !r.Peer.NativeIPCVerified || r.Peer.BrowserIdentityVerified || json.Unmarshal(r.Result.Payload, &out) != nil || out.Code != "OK" || out.ProductionGrant {
					t.Fatal("normal original status read unavailable/promoted", e, r)
				}
				return out.Node, out.Capabilities
			}
			intent := prepare("start")
			startCtx, cancel := context.WithCancel(context.Background())
			defer cancel()
			type outcome struct {
				response localipc.Response
				err      error
			}
			result := make(chan outcome, 1)
			go func() { r, e := call(startCtx, "node_start", intent); result <- outcome{r, e} }()
			if mode == "cold-unknown" {
				out := <-result
				if out.err != nil || out.response.Result == nil || !strings.Contains(string(out.response.Result.Payload), `"code":"RECONCILING"`) {
					t.Fatal("real invalid version did not preserve unknown attempt", out)
				}
				if err = server.Close(context.Background()); err != nil {
					t.Fatal(err)
				}
				if err = node.Close(context.Background()); err != nil {
					t.Fatal(err)
				}
				node, err = ownednode.New(cfg)
				if err != nil {
					t.Fatal(err)
				}
				defer node.Close(context.Background())
				server, err = startNativeService(context.Background(), ipcDir, nil, node, nil, prompt)
				if err != nil {
					t.Fatal(err)
				}
				defer server.Close(context.Background())
				state, caps := read(context.Background())
				if state.Stage != "reconcile_required" || state.ProcessOwned || caps.Stop || caps.Start {
					t.Fatal("cold unknown advertised ownership or retry", state, caps)
				}
				before := prompts.Load()
				stop := prepare("stop")
				for _, q := range []struct {
					op string
					i  ownednode.Intent
				}{{"node_start", intent}, {"node_stop", stop}} {
					r, e := call(context.Background(), q.op, q.i)
					if e != nil || r.Result == nil || strings.Contains(string(r.Result.Payload), `"code":"OK"`) || prompts.Load() != before {
						t.Fatal("unknown attempt replayed or cold history used as process control", e, r)
					}
				}
				return
			}
			deadline := time.Now().Add(4 * time.Second) // Local preflight readiness, not a Source/probe extension.
			for {
				if _, e := os.Stat(filepath.Join(home, "PUBLIC-version-entered")); e == nil {
					break
				}
				if time.Now().After(deadline) {
					t.Fatal("original actual version child did not reach its barrier")
				}
				select {
				case out := <-result:
					t.Fatal("original node_start finished before actual version barrier", out)
				default:
				}
				time.Sleep(time.Millisecond)
			}
			pidRaw, e := os.ReadFile(filepath.Join(home, "PUBLIC-version-pid"))
			pid, e2 := strconv.ParseInt(string(pidRaw), 10, 32)
			identity, e3 := localipc.ObserveProcessIdentity(context.Background(), int32(pid))
			if e != nil || e2 != nil || e3 != nil {
				t.Fatal("original version child identity unavailable", e, e2, e3)
			}
			state, caps := read(context.Background())
			if state.Stage != "starting" || state.ProcessOwned || !caps.Stop || caps.Start || caps.Restart {
				t.Fatal("actual starting owner not reflected in normal IPC capability", state, caps)
			}
			if mode == "disconnect" {
				cancel() // localipc.Call closes the original Unix HTTP connection.
			} else {
				stop := prepare("stop")
				r, e := call(context.Background(), "node_stop", stop)
				if e != nil || r.Result == nil || !strings.Contains(string(r.Result.Payload), `"code":"OK"`) || prompts.Load() != 2 {
					t.Fatal("advertised original starting Stop did not reach exact native consumer", e, r)
				}
			}
			select {
			case out := <-result:
				if mode == "disconnect" && !errors.Is(out.err, context.Canceled) || mode != "disconnect" && (out.err != nil || out.response.Result == nil || strings.Contains(string(out.response.Result.Payload), `"code":"OK"`)) {
					t.Fatal("original cancelled request falsely completed a node start", out)
				}
			case <-time.After(time.Second):
				t.Fatal("original Unix request did not cancel/complete")
			}
			wait, finish := context.WithTimeout(context.Background(), time.Second)
			defer finish()
			for {
				state, caps = read(wait)
				if state.Stage == "stopped" && !state.ProcessOwned {
					break
				}
				if wait.Err() != nil {
					t.Fatal("disconnected original Start was not joined", state)
				}
				time.Sleep(time.Millisecond)
			}
			if caps.Stop || localipc.CheckProcessIdentity(context.Background(), identity) == nil {
				t.Fatal("cancel left original version process live or advertised stopped ownership", caps)
			}
			if err = os.WriteFile(filepath.Join(home, "PUBLIC-release-version"), []byte("PUBLIC old barrier, no new approval"), 0600); err != nil {
				t.Fatal(err)
			}
			if _, e := os.Stat(filepath.Join(home, "PUBLIC-main-started")); !os.IsNotExist(e) {
				t.Fatal("late main exec after original request cancellation", e)
			}
		})
	}
}
