package main_test

// Only the exact public CLI/data contract is exercised here. The compiled Go
// process is an isolated argument/version fixture: not Core, a node, signing
// custody, native approval or original release qualification. No listeners or
// keys are created. Core's independent constructor evidence is reused, not run.
import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"runtime"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/apps/network/localipc"
	"github.com/JiahaoAlbus/YNX-Chain/apps/network/ownednode"
)

func observerDataDigest(b []byte) string { s := sha256.Sum256(b); return hex.EncodeToString(s[:]) }
func observerPrivateTemp(t *testing.T) string {
	t.Helper()
	p, e := filepath.EvalSymlinks(t.TempDir())
	if e != nil {
		t.Fatal(e)
	}
	if e = os.Chmod(p, 0700); e != nil {
		t.Fatal(e)
	}
	return p
}

type observerDataFixture struct {
	manager   *ownednode.Manager
	config    ownednode.Config
	selection ownednode.ObserverRuntimeConfig
	network   ownednode.RuntimeNetwork
	pin       string
	home      string
	peer      localipc.Peer
	candidate *ownednode.RuntimeCandidate
}

func newObserverDataFixture(t *testing.T, artifact []byte, peer localipc.Peer, production bool, toml string) *observerDataFixture {
	t.Helper()
	root := observerPrivateTemp(t)
	return newObserverDataFixtureAt(t, root, artifact, peer, production, toml)
}

func newObserverDataFixtureAt(t *testing.T, root string, artifact []byte, peer localipc.Peer, production bool, toml string) *observerDataFixture {
	t.Helper()
	cfg := ownednode.Config{Directory: filepath.Join(root, ownednode.DirectoryName), IsolatedFixture: !production, MaxArtifactBytes: uint64(len(artifact)) + 1, StorageQuotaBytes: 64 << 20, StopGrace: time.Second}
	m, e := ownednode.New(cfg)
	if e != nil {
		t.Fatal(e)
	}
	t.Cleanup(func() { diagnosticsClose(t, m) })
	home := filepath.Join(cfg.Directory, "data")
	for _, name := range []string{"config", "bootstrap", "application"} {
		if e = os.Mkdir(filepath.Join(home, name), 0700); e != nil {
			t.Fatal(e)
		}
	}
	genesis := []byte(`{"public":"DATA fixture; not a Core genesis"}`)
	migration := []byte(`{"public":"DATA fixture; not initialized migration","stateHash":"` + strings.Repeat("a", 64) + `"}`)
	if toml == "" {
		toml = "[rpc]\nladdr = \"\"\n[p2p]\nladdr = \"\"\npex = false\nmax_num_outbound_peers = 0\n"
	}
	for path, data := range map[string][]byte{"config/config.toml": []byte(toml), "config/genesis.json": genesis, "bootstrap/migration.json": migration, "application/state": []byte(`{"public":"already supplied state DATA fixture"}`)} {
		if e = os.WriteFile(filepath.Join(home, path), data, 0600); e != nil {
			t.Fatal(e)
		}
	}
	pin := observerDataDigest(artifact)
	network := ownednode.RuntimeNetwork{NetworkID32: strings.Repeat("1", 64), NativeChainID: "6423", NativeGenesisSHA256: strings.Repeat("2", 64), CometChainID: "ynx_6423-1", CometGenesisSHA256: observerDataDigest(genesis)}
	manifest := ownednode.RuntimeManifest{Version: ownednode.RuntimeManifestVersion, ReleaseVersion: "isolated-observer-data.1", OS: runtime.GOOS, Arch: runtime.GOARCH, ManagedFilename: "node", ArtifactBytes: strconv.Itoa(len(artifact)), ArtifactSHA256: pin, SourceRevision: strings.Repeat("3", 40), SourceRepository: "https://example.invalid/isolated-source", ArtifactSource: "https://example.invalid/argument-fixture", OriginalManifestSHA256: strings.Repeat("4", 64), RuntimeContractSHA256: ownednode.OriginalObserverContractSHA256, Role: "ordinary-observer", Network: network}
	public := observerPrivateTemp(t)
	manifestPath := filepath.Join(public, "manifest.json")
	executablePath := filepath.Join(public, "downloaded-node")
	raw, _ := json.Marshal(manifest)
	if e = os.WriteFile(manifestPath, raw, 0600); e != nil {
		t.Fatal(e)
	}
	if e = os.WriteFile(executablePath, artifact, 0600); e != nil {
		t.Fatal(e)
	}
	candidate, e := ownednode.OpenRuntimeCandidate(manifestPath, observerDataDigest(raw), executablePath)
	if e != nil {
		t.Fatal(e)
	}
	if e = m.ConfigureRuntimeCandidate(peer, candidate, network); e != nil {
		t.Fatal(e)
	}
	selection := ownednode.ObserverRuntimeConfig{OriginalContractSHA256: ownednode.OriginalObserverContractSHA256, ConfigSHA256: observerDataDigest([]byte(toml)), MigrationSHA256: observerDataDigest(migration), BoundMigrationStateHash: strings.Repeat("a", 64), StateLayout: "atomic-json"}
	return &observerDataFixture{m, cfg, selection, network, pin, home, peer, candidate}
}
func (f *observerDataFixture) configure(t *testing.T) {
	t.Helper()
	if e := f.manager.ConfigureObserverRuntime(context.Background(), f.peer, f.selection); e != nil {
		t.Fatal(e)
	}
}
func (f *observerDataFixture) install(t *testing.T) {
	t.Helper()
	i, a := diagnosticsApproval(t, f.manager, f.peer, "install", f.pin)
	if e := f.manager.InstallConfiguredFixture(context.Background(), f.peer, i, a); e != nil {
		t.Fatal(e)
	}
}
func (f *observerDataFixture) start(t *testing.T) (string, error) {
	t.Helper()
	i, a := diagnosticsApproval(t, f.manager, f.peer, "start", "")
	return f.manager.Start(context.Background(), f.peer, i, a)
}
func observerWaitFile(t *testing.T, path string) {
	t.Helper()
	end := time.Now().Add(3 * time.Second)
	for {
		if _, e := os.Stat(path); e == nil {
			return
		}
		if time.Now().After(end) {
			t.Fatal("actual owned fixture did not reach barrier", path)
		}
		time.Sleep(5 * time.Millisecond)
	}
}

func TestNetworkObserverRuntimeConsumer(t *testing.T) {
	if runtime.GOOS != "darwin" && runtime.GOOS != "linux" {
		t.Skip("actual Unix ownership required")
	}
	root := observerPrivateTemp(t)
	source := filepath.Join(root, "observer_data_fixture.go")
	binary := filepath.Join(root, "observer-data-fixture")
	const program = `package main
import("encoding/json";"fmt";"os";"os/signal";"syscall";"strings")
func main(){if len(os.Args)==3&&os.Args[1]=="version"&&os.Args[2]=="--verbose"{mode,_:=os.ReadFile("version-mode");switch string(mode){case "block":os.WriteFile("probe-entered",[]byte("public barrier"),0600);c:=make(chan os.Signal,1);signal.Notify(c,os.Interrupt,syscall.SIGTERM);<-c;return;case "overflow":fmt.Print(strings.Repeat("x",8192));return;case "duplicate":fmt.Print("{\"cometbft\":\"a\",\"cometbft\":\"b\",\"abci\":\"fixture\",\"block_protocol\":1,\"p2p_protocol\":8}");return;case "bad-number":fmt.Print("{\"cometbft\":\"fixture\",\"abci\":\"fixture\",\"block_protocol\":18446744073709551616,\"p2p_protocol\":8}");return};fmt.Println("{\"cometbft\":\"isolated-argument-fixture\",\"abci\":\"fixture\",\"block_protocol\":9007199254740993,\"p2p_protocol\":8}");return};if len(os.Args)<2||os.Args[1]!="start-observer"{os.Exit(3)};args,_:=json.Marshal(os.Args[1:]);if os.WriteFile("actual-argv.json",args,0600)!=nil{os.Exit(4)};env,_:=json.Marshal(os.Environ());os.WriteFile("actual-env.json",env,0600);os.WriteFile("fixture-ready",[]byte("isolated arguments only; no node"),0600);done:=make(chan os.Signal,1);signal.Notify(done,os.Interrupt,syscall.SIGTERM);<-done}`
	if e := os.WriteFile(source, []byte(program), 0600); e != nil {
		t.Fatal(e)
	}
	build := exec.Command(filepath.Join(runtime.GOROOT(), "bin", "go"), "build", "-p", "1", "-trimpath", "-o", binary, source)
	build.Dir = root
	build.Env = append(os.Environ(), "GOMAXPROCS=2", "GOWORK=off")
	if raw, e := build.CombinedOutput(); e != nil {
		t.Fatalf("actual standalone fixture build: %v %s", e, raw)
	}
	artifact, e := os.ReadFile(binary)
	if e != nil {
		t.Fatal(e)
	}
	peer := diagnosticsPeer(t)

	t.Run("fixed-argv-version-owned-stop-cold-readback", func(t *testing.T) {
		f := newObserverDataFixture(t, artifact, peer, false, "")
		// Original canonical schedule/plan hashes are deliberately distinct from
		// whole-file SHA256. The consumer forwards both without inventing semantics.
		files := []struct {
			path                 string
			filePin, semanticPin *string
		}{{"engine-schedule.json", &f.selection.EngineScheduleSHA256, &f.selection.EngineScheduleHash}, {"runtime-upgrade-plan.json", &f.selection.RuntimePlanSHA256, &f.selection.RuntimePlanHash}, {"invoice-schedule.json", &f.selection.InvoiceScheduleSHA256, &f.selection.InvoiceScheduleHash}}
		for i, x := range files {
			raw := []byte(`{"public":"original DATA fixture"}`)
			if e := os.WriteFile(filepath.Join(f.home, "bootstrap", x.path), raw, 0600); e != nil {
				t.Fatal(e)
			}
			*x.filePin = observerDataDigest(raw)
			*x.semanticPin = strings.Repeat(strconv.Itoa(i+5), 64)
		}
		f.configure(t)
		f.install(t)
		args, e := f.manager.ObserverArguments(context.Background(), peer)
		if e != nil {
			t.Fatal(e)
		}
		if args[0] != "start-observer" || len(args) != 27 {
			t.Fatalf("unexpected original argv: %q", args)
		}
		byFlag := map[string]string{}
		for i := 1; i < len(args); i += 2 {
			byFlag[args[i]] = args[i+1]
		}
		if byFlag["--bound-migration-state-hash"] != f.selection.BoundMigrationStateHash || byFlag["--bound-migration-state-hash"] == f.selection.MigrationSHA256 || byFlag["--pq-engine-schedule-hash"] != f.selection.EngineScheduleHash || byFlag["--runtime-upgrade-plan-hash"] != f.selection.RuntimePlanHash || byFlag["--pq-invoice-schedule-hash"] != f.selection.InvoiceScheduleHash {
			t.Fatal("file SHA substituted for original canonical pin")
		}
		intent, e := f.manager.Prepare(peer, "start", "")
		if e != nil {
			t.Fatal(e)
		}
		if _, e = f.manager.Start(context.Background(), peer, intent, nil); !errors.Is(e, ownednode.ErrConsent) {
			t.Fatal("no approval launched code", e)
		}
		if _, e = os.Stat(filepath.Join(f.home, "fixture-ready")); !errors.Is(e, os.ErrNotExist) {
			t.Fatal("unapproved effect")
		}
		run, e := f.start(t)
		if e != nil || run == "" {
			t.Fatal(e)
		}
		observerWaitFile(t, filepath.Join(f.home, "fixture-ready"))
		raw, e := os.ReadFile(filepath.Join(f.home, "actual-argv.json"))
		if e != nil {
			t.Fatal(e)
		}
		var actual []string
		if json.Unmarshal(raw, &actual) != nil || !reflect.DeepEqual(args, actual) {
			t.Fatalf("actual exec argv mismatch %q", actual)
		}
		raw, e = os.ReadFile(filepath.Join(f.home, "actual-env.json"))
		if e != nil {
			t.Fatal(e)
		}
		var env []string
		_ = json.Unmarshal(raw, &env)
		if !reflect.DeepEqual(env, []string{"LC_ALL=C", "LANG=C", "GOMAXPROCS=1"}) {
			t.Fatalf("injected runtime environment: %q", env)
		}
		status, e := f.manager.Status(peer)
		if e != nil {
			t.Fatal(e)
		}
		v := status.ObserverRuntime.Version
		if status.ProductionSupported || status.ObserverRuntime.Authority || status.ObserverRuntime.OriginalReleaseAdmitted || status.ObserverRuntime.OriginalRuntimePrerequisitesVerified || v == nil || v.BlockProtocol != "9007199254740993" || v.Authority || !v.Historical {
			t.Fatalf("DATA became authority or lost precision: %+v", status.ObserverRuntime)
		}
		si, sa := diagnosticsApproval(t, f.manager, peer, "stop", "")
		if e = f.manager.Stop(context.Background(), peer, si, sa); e != nil {
			t.Fatal(e)
		}
		if e = f.manager.Close(context.Background()); e != nil {
			t.Fatal(e)
		}
		reopened, e := ownednode.New(f.config)
		if e != nil {
			t.Fatal(e)
		}
		defer diagnosticsClose(t, reopened)
		cold, e := reopened.Status(peer)
		if e != nil || cold.ProcessOwned || cold.Stage != "stopped" || !reflect.DeepEqual(cold.ObserverRuntime.Version, v) {
			t.Fatalf("cold version/original changed %+v %v", cold, e)
		}
	})

	t.Run("production-data-and-zero-peer-do-not-execute", func(t *testing.T) {
		f := newObserverDataFixture(t, artifact, peer, true, "")
		f.configure(t)
		if _, e := f.manager.ObserverArguments(context.Background(), localipc.Peer{}); !errors.Is(e, localipc.ErrPeerDenied) {
			t.Fatal("zero peer admitted", e)
		}
		if _, e := f.manager.ObserverArguments(context.Background(), peer); e != nil {
			t.Fatal(e)
		}
		before, _ := os.ReadFile(filepath.Join(f.config.Directory, "manager.json"))
		if e := f.manager.Install(context.Background(), peer, ownednode.Intent{}, nil); !errors.Is(e, ownednode.ErrOriginalReleaseMissing) {
			t.Fatal(e)
		}
		if _, e := f.manager.Start(context.Background(), peer, ownednode.Intent{}, nil); !errors.Is(e, ownednode.ErrOriginalReleaseMissing) {
			t.Fatal(e)
		}
		after, _ := os.ReadFile(filepath.Join(f.config.Directory, "manager.json"))
		if !bytes.Equal(before, after) {
			t.Fatal("production metadata changed effect journal")
		}
		if _, e := os.Stat(filepath.Join(f.home, "actual-argv.json")); !errors.Is(e, os.ErrNotExist) {
			t.Fatal("metadata executed observer")
		}
	})

	t.Run("private-endpoint-and-role-input-rejections", func(t *testing.T) {
		tests := map[string]string{
			"default-public-p2p":          "[rpc]\nladdr = \"\"\n[p2p]\npex = false\nmax_num_outbound_peers = 0\n",
			"public-rpc":                  "[rpc]\nladdr = \"tcp://0.0.0.0:26657\"\n[p2p]\nladdr = \"\"\npex = false\nmax_num_outbound_peers = 0\n",
			"hostname-not-loopback-proof": "[rpc]\nladdr = \"tcp://localhost:26657\"\n[p2p]\nladdr = \"\"\npex = false\nmax_num_outbound_peers = 0\n",
			"external-seed":               "[rpc]\nladdr = \"\"\n[p2p]\nladdr = \"\"\npex = false\nmax_num_outbound_peers = 0\nseeds = \"abc@public.example:26656\"\n",
			"pex-enabled":                 "[rpc]\nladdr = \"\"\n[p2p]\nladdr = \"\"\npex = true\nmax_num_outbound_peers = 0\n",
			"remote-signer":               "priv_validator_laddr = \"tcp://127.0.0.1:1234\"\n[rpc]\nladdr = \"\"\n[p2p]\nladdr = \"\"\npex = false\nmax_num_outbound_peers = 0\n",
		}
		for name, toml := range tests {
			t.Run(name, func(t *testing.T) {
				f := newObserverDataFixture(t, artifact, peer, false, toml)
				before, _ := os.ReadFile(filepath.Join(f.config.Directory, "manager.json"))
				if e := f.manager.ConfigureObserverRuntime(context.Background(), peer, f.selection); !errors.Is(e, ownednode.ErrObserverInputs) {
					t.Fatal("unsafe original config admitted", e)
				}
				after, _ := os.ReadFile(filepath.Join(f.config.Directory, "manager.json"))
				if !bytes.Equal(before, after) {
					t.Fatal("invalid selection changed journal")
				}
			})
		}
	})

	t.Run("original-pins-path-inodes-and-layout", func(t *testing.T) {
		for _, layout := range []string{"atomic-json", "snapshot-journal", "block-journal"} {
			t.Run(layout, func(t *testing.T) {
				f := newObserverDataFixture(t, artifact, peer, false, "")
				f.selection.StateLayout = layout
				f.configure(t)
				args, e := f.manager.ObserverArguments(context.Background(), peer)
				if e != nil || args[8] != layout {
					t.Fatalf("original layout mismatch %q %v", args, e)
				}
			})
		}
		for _, mode := range []string{"wrong-contract", "half-optional-pin", "symlink-input", "same-bytes-new-inode", "application-dir-replaced", "cancelled-before-binding"} {
			t.Run(mode, func(t *testing.T) {
				f := newObserverDataFixture(t, artifact, peer, false, "")
				switch mode {
				case "wrong-contract":
					f.selection.OriginalContractSHA256 = strings.Repeat("0", 64)
				case "half-optional-pin":
					f.selection.EngineScheduleSHA256 = strings.Repeat("0", 64)
				case "symlink-input":
					p := filepath.Join(f.home, "bootstrap", "migration.json")
					if e := os.Rename(p, p+".retained"); e != nil {
						t.Fatal(e)
					}
					if e := os.Symlink(p+".retained", p); e != nil {
						t.Fatal(e)
					}
				}
				if mode == "same-bytes-new-inode" || mode == "application-dir-replaced" {
					f.configure(t)
					p := filepath.Join(f.home, "bootstrap", "migration.json")
					if mode == "application-dir-replaced" {
						p = filepath.Join(f.home, "application")
					}
					if e := os.Rename(p, p+".retained"); e != nil {
						t.Fatal(e)
					}
					if mode == "application-dir-replaced" {
						if e := os.Mkdir(p, 0700); e != nil {
							t.Fatal(e)
						}
						_ = os.WriteFile(filepath.Join(p, "state"), []byte("public replacement"), 0600)
					} else {
						raw, _ := os.ReadFile(p + ".retained")
						_ = os.WriteFile(p, raw, 0600)
					}
					if _, e := f.manager.ObserverArguments(context.Background(), peer); !errors.Is(e, ownednode.ErrUnsafePath) {
						t.Fatal("replaced owned input adopted", e)
					}
					return
				}
				ctx := context.Background()
				if mode == "cancelled-before-binding" {
					cancelCtx, cancel := context.WithCancel(ctx)
					cancel()
					ctx = cancelCtx
				}
				if e := f.manager.ConfigureObserverRuntime(ctx, peer, f.selection); e == nil {
					t.Fatal("invalid/missing original admitted")
				}
			})
		}
	})

	t.Run("version-probe-failures-and-close-drain", func(t *testing.T) {
		for _, mode := range []string{"overflow", "duplicate", "bad-number", "block"} {
			t.Run(mode, func(t *testing.T) {
				f := newObserverDataFixture(t, artifact, peer, false, "")
				f.configure(t)
				f.install(t)
				_ = os.WriteFile(filepath.Join(f.home, "version-mode"), []byte(mode), 0600)
				intent, approval := diagnosticsApproval(t, f.manager, peer, "start", "")
				if mode != "block" {
					if _, e := f.manager.Start(context.Background(), peer, intent, approval); e == nil {
						t.Fatal("bad version launched observer")
					}
				} else {
					done := make(chan error, 1)
					go func() { _, e := f.manager.Start(context.Background(), peer, intent, approval); done <- e }()
					observerWaitFile(t, filepath.Join(f.home, "probe-entered"))
					ctx, cancel := context.WithTimeout(context.Background(), time.Second)
					defer cancel()
					if e := f.manager.Close(ctx); e != nil {
						t.Fatal("normal Close did not cancel/join probe", e)
					}
					if e := <-done; e == nil {
						t.Fatal("cancelled probe advanced")
					}
				}
				if _, e := os.Stat(filepath.Join(f.home, "actual-argv.json")); !errors.Is(e, os.ErrNotExist) {
					t.Fatal("failed probe launched runtime")
				}
			})
		}
	})
	t.Run("network-metadata-binding-and-cold-refusal", func(t *testing.T) {
		f := newObserverDataFixture(t, artifact, peer, false, "")
		f.configure(t)
		manifest := f.candidate.View().Manifest
		manifest.Network.NetworkID32 = strings.Repeat("9", 64)
		public := observerPrivateTemp(t)
		mp, ep := filepath.Join(public, "changed-network.json"), filepath.Join(public, "same-bytes")
		raw, _ := json.Marshal(manifest)
		if e := os.WriteFile(mp, raw, 0600); e != nil {
			t.Fatal(e)
		}
		if e := os.WriteFile(ep, artifact, 0600); e != nil {
			t.Fatal(e)
		}
		changed, e := ownednode.OpenRuntimeCandidate(mp, observerDataDigest(raw), ep)
		if e != nil {
			t.Fatal(e)
		}
		if e = f.manager.ConfigureRuntimeCandidate(peer, changed, manifest.Network); e != nil {
			t.Fatal(e)
		}
		if _, e = f.manager.ObserverArguments(context.Background(), peer); !errors.Is(e, ownednode.ErrObserverInputs) {
			t.Fatal("same executable replaced bound network domain", e)
		}
		status, e := f.manager.Status(peer)
		if e != nil || status.ObserverRuntime.Code != "UNAVAILABLE" || status.ProductionSupported {
			t.Fatal("mismatching public metadata became ready", e)
		}
		// Installing exact public bytes does not authorize the mismatching launch.
		f.install(t)
		if _, e = f.start(t); !errors.Is(e, ownednode.ErrObserverInputs) {
			t.Fatal("mismatched installed manifest launched", e)
		}
		if e = f.manager.Close(context.Background()); e != nil {
			t.Fatal(e)
		}
		before, _ := os.ReadFile(filepath.Join(f.config.Directory, "manager.json"))
		if reopened, e := ownednode.New(f.config); !errors.Is(e, ownednode.ErrObserverInputs) {
			if reopened != nil {
				_ = reopened.Close(context.Background())
			}
			t.Fatal("cold source/network mismatch adopted", e)
		}
		after, _ := os.ReadFile(filepath.Join(f.config.Directory, "manager.json"))
		if !bytes.Equal(before, after) {
			t.Fatal("cold refusal rewrote original history")
		}
	})
}

// No standalone binary build or code execution is needed for these additional
// intake guards. A bounded header of this already-built test image is DATA only;
// every branch stops at Configure/Arguments. No real key material is used.
func TestNetworkObserverRuntimePrivateInputs(t *testing.T) {
	if runtime.GOOS != "darwin" && runtime.GOOS != "linux" {
		t.Skip("actual Unix metadata required")
	}
	executable, e := os.Executable()
	if e != nil {
		t.Fatal(e)
	}
	image, e := os.Open(executable)
	if e != nil {
		t.Fatal(e)
	}
	header, e := io.ReadAll(io.LimitReader(image, 64<<10))
	closeErr := image.Close()
	if e != nil || closeErr != nil {
		t.Fatal(e, closeErr)
	}
	peer := diagnosticsPeer(t)
	baseRPC := "[rpc]\nladdr = \"tcp://127.0.0.1:0\"\n"
	baseP2P := "[p2p]\nladdr = \"\"\npex = false\nmax_num_outbound_peers = 0\n"
	for _, tt := range []struct{ name, fields string }{
		{"rpc-unsafe", "unsafe = true\n"},
		{"tls-certificate-only", "tls_cert_file = \"public-cert.pem\"\n"},
		{"tls-key-only", "tls_key_file = \"caller-key.pem\"\n"},
		{"absolute-tls-files", "tls_cert_file = \"/outside/public-cert.pem\"\ntls_key_file = \"/outside/caller-key.pem\"\n"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			f := newObserverDataFixture(t, header, peer, false, baseRPC+tt.fields+baseP2P)
			before, _ := os.ReadFile(filepath.Join(f.config.Directory, "manager.json"))
			if e := f.manager.ConfigureObserverRuntime(context.Background(), peer, f.selection); !errors.Is(e, ownednode.ErrObserverInputs) {
				t.Fatal("unneeded RPC privilege/private-key path admitted", e)
			}
			after, _ := os.ReadFile(filepath.Join(f.config.Directory, "manager.json"))
			if !bytes.Equal(before, after) {
				t.Fatal("rejection changed original journal")
			}
		})
	}
	for _, mode := range []string{"missing-key", "private-single-link", "symlink", "hardlink", "public-mode", "directory", "late-symlink", "late-hardlink"} {
		t.Run(mode, func(t *testing.T) {
			f := newObserverDataFixture(t, header, peer, false, baseRPC+baseP2P)
			nodeKey := filepath.Join(f.home, "config", "node_key.json")
			// Marker is intentionally invalid as a Core key. Successful metadata-only
			// intake must not read/parse it or turn it into authenticated P2P custody.
			marker := []byte("PUBLIC metadata fixture, not a key\x00\xff")
			target := ""
			if strings.HasPrefix(mode, "late-") {
				f.configure(t)
			}
			switch mode {
			case "private-single-link", "public-mode":
				if e := os.WriteFile(nodeKey, marker, 0600); e != nil {
					t.Fatal(e)
				}
				if mode == "public-mode" {
					if e := os.Chmod(nodeKey, 0644); e != nil {
						t.Fatal(e)
					}
				}
			case "symlink", "hardlink", "late-symlink", "late-hardlink":
				target = filepath.Join(observerPrivateTemp(t), "public-marker")
				if e := os.WriteFile(target, marker, 0600); e != nil {
					t.Fatal(e)
				}
				var e error
				if strings.HasSuffix(mode, "symlink") {
					e = os.Symlink(target, nodeKey)
				} else {
					e = os.Link(target, nodeKey)
				}
				if e != nil {
					t.Fatal(e)
				}
			case "directory":
				if e := os.Mkdir(nodeKey, 0700); e != nil {
					t.Fatal(e)
				}
			}
			before, _ := os.ReadFile(filepath.Join(f.config.Directory, "manager.json"))
			var err error
			if strings.HasPrefix(mode, "late-") {
				_, err = f.manager.ObserverArguments(context.Background(), peer)
			} else {
				err = f.manager.ConfigureObserverRuntime(context.Background(), peer, f.selection)
			}
			positive := mode == "missing-key" || mode == "private-single-link"
			if positive {
				if err != nil {
					t.Fatal("minimal normal metadata rejected", err)
				}
				if _, err = f.manager.ObserverArguments(context.Background(), peer); err != nil {
					t.Fatal(err)
				}
				status, e := f.manager.Status(peer)
				if e != nil || status.ProductionSupported || status.ObserverRuntime == nil || status.ObserverRuntime.OriginalRuntimePrerequisitesVerified || status.ObserverRuntime.Authority {
					t.Fatal("metadata gained runtime or Source authority", e)
				}
				if mode == "missing-key" {
					if _, e = os.Lstat(nodeKey); !errors.Is(e, os.ErrNotExist) {
						t.Fatal("missing key was generated")
					}
				}
			} else {
				if !errors.Is(err, ownednode.ErrObserverInputs) {
					t.Fatal("aliased/foreign-mode node key metadata admitted", err)
				}
				after, _ := os.ReadFile(filepath.Join(f.config.Directory, "manager.json"))
				if !bytes.Equal(before, after) {
					t.Fatal("metadata refusal changed original journal")
				}
			}
			// Read only this test's known non-key marker to prove refusal preserved it.
			if target != "" {
				raw, e := os.ReadFile(target)
				if e != nil || !bytes.Equal(raw, marker) {
					t.Fatal("alias target modified", e)
				}
				if _, e = os.Lstat(nodeKey); e != nil {
					t.Fatal("unknown alias removed", e)
				}
			}
			if _, e := os.Stat(filepath.Join(f.home, "actual-argv.json")); !errors.Is(e, os.ErrNotExist) {
				t.Fatal("metadata path executed code")
			}
		})
	}
}

func TestNetworkObserverRuntimeStateSyncPolicy(t *testing.T) {
	if runtime.GOOS != "darwin" && runtime.GOOS != "linux" {
		t.Skip("actual Unix ownership required")
	}
	executable, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	image, err := os.Open(executable)
	if err != nil {
		t.Fatal(err)
	}
	header, err := io.ReadAll(io.LimitReader(image, 64<<10))
	closeErr := image.Close()
	if err != nil || closeErr != nil {
		t.Fatal(err, closeErr)
	}
	peer := diagnosticsPeer(t)
	const listeners = "[rpc]\nladdr = \"tcp://127.0.0.1:0\"\n[p2p]\nladdr = \"\"\npex = false\nmax_num_outbound_peers = 0\n"
	// Use the comma-separated RPC servers from Core's generated TOML format.
	// Neither these PUBLIC endpoints nor the sample trust hash is used by Core.
	stateSync := "[statesync]\nrpc_servers = \"https://primary.example.invalid,https://witness.example.invalid\"\ntrust_height = 42\ntrust_hash = \"" + strings.Repeat("ab", 32) + "\"\n"
	t.Run("disabled-with-inert-settings", func(t *testing.T) {
		f := newObserverDataFixture(t, header, peer, false, listeners+stateSync+"enable = false\n")
		f.configure(t)
		args, err := f.manager.ObserverArguments(context.Background(), peer)
		if err != nil || len(args) == 0 || args[0] != "start-observer" {
			t.Fatalf("ordinary observer arguments unavailable: %v %q", err, args)
		}
		status, err := f.manager.Status(peer)
		if err != nil || status.ProductionSupported || status.ObserverRuntime == nil || status.ObserverRuntime.Authority {
			t.Fatalf("DATA binding changed release or authority: %v %+v", err, status.ObserverRuntime)
		}
	})
	t.Run("enabled-refused-before-binding", func(t *testing.T) {
		f := newObserverDataFixture(t, header, peer, false, listeners+stateSync+"enable = true\n")
		journal := filepath.Join(f.config.Directory, "manager.json")
		before, err := os.ReadFile(journal)
		if err != nil {
			t.Fatal(err)
		}
		err = f.manager.ConfigureObserverRuntime(context.Background(), peer, f.selection)
		if !errors.Is(err, ownednode.ErrObserverInputs) {
			t.Errorf("observer state sync admitted without an original trust binding: %v", err)
		}
		after, err := os.ReadFile(journal)
		if err != nil {
			t.Fatal(err)
		}
		if !bytes.Equal(before, after) {
			t.Error("refusal changed the original journal")
		}
		args, err := f.manager.ObserverArguments(context.Background(), peer)
		if err != nil || len(args) != 0 {
			t.Errorf("refused config exposed observer arguments: %v %q", err, args)
		}
		status, err := f.manager.Status(peer)
		if err != nil || status.ProductionSupported || status.ObserverRuntime != nil {
			t.Errorf("refused config was projected as bound DATA: %v %+v", err, status.ObserverRuntime)
		}
	})
}

func TestNetworkObserverRuntimeStatusBinding(t *testing.T) {
	if runtime.GOOS != "darwin" && runtime.GOOS != "linux" {
		t.Skip("actual Unix ownership required")
	}
	executable, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	image, err := os.Open(executable)
	if err != nil {
		t.Fatal(err)
	}
	header, err := io.ReadAll(io.LimitReader(image, 64<<10))
	closeErr := image.Close()
	if err != nil || closeErr != nil {
		t.Fatal(err, closeErr)
	}
	peer := diagnosticsPeer(t)
	const recheck = "FIXED_PUBLIC_INPUTS_RECHECK_REQUIRED"
	for _, test := range []struct {
		name, relative, mutation, code string
		wantArgErr                     error
	}{
		{"missing-config", "config/config.toml", "remove", "UNAVAILABLE", ownednode.ErrObserverInputs},
		{"replacement-genesis", "config/genesis.json", "replace", "UNAVAILABLE", ownednode.ErrUnsafePath},
		{"same-inode-migration-change", "bootstrap/migration.json", "edit", recheck, ownednode.ErrObserverInputs},
		{"missing-state", "application/state", "remove", "UNAVAILABLE", ownednode.ErrObserverInputs},
	} {
		t.Run(test.name, func(t *testing.T) {
			f := newObserverDataFixture(t, header, peer, false, "")
			f.configure(t)
			journal := filepath.Join(f.config.Directory, "manager.json")
			prior, err := os.ReadFile(journal)
			if err != nil {
				t.Fatal(err)
			}
			assertStatus := func(label string, manager *ownednode.Manager, code string) {
				t.Helper()
				status, err := manager.Status(peer)
				view := status.ObserverRuntime
				if err != nil || view == nil || view.Code != code || view.Authority || view.OriginalReleaseAdmitted ||
					view.OriginalRuntimePrerequisitesVerified || status.ProductionSupported || status.ProcessOwned {
					t.Errorf("%s status: want %s without capability, got %+v, %v", label, code, view, err)
				}
			}
			assertStatus("original", f.manager, recheck)
			path := filepath.Join(f.home, test.relative)
			raw, err := os.ReadFile(path)
			if err != nil {
				t.Fatal(err)
			}
			if test.mutation == "edit" {
				info, err := os.Lstat(path)
				if err != nil {
					t.Fatal(err)
				}
				edited := bytes.Clone(raw)
				edited[0] ^= 1
				if err = os.WriteFile(path, edited, 0600); err != nil {
					t.Fatal(err)
				}
				after, err := os.Lstat(path)
				if err != nil || !os.SameFile(info, after) || after.Size() != info.Size() {
					t.Fatal("edit must preserve the recorded file identity", err)
				}
			} else {
				if err = os.Rename(path, path+".retained"); err != nil {
					t.Fatal(err)
				}
				if test.mutation == "replace" {
					if err = os.WriteFile(path, raw, 0600); err != nil {
						t.Fatal(err)
					}
				}
			}
			assertStatus("open manager", f.manager, test.code)
			if err = f.manager.Close(context.Background()); err != nil {
				t.Fatal(err)
			}
			reopened, err := ownednode.New(f.config)
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { diagnosticsClose(t, reopened) })
			assertStatus("cold open", reopened, test.code)
			if args, err := reopened.ObserverArguments(context.Background(), peer); !errors.Is(err, test.wantArgErr) || len(args) != 0 {
				t.Errorf("preflight accepted invalid current inputs: %q %v", args, err)
			}
			if test.mutation == "edit" {
				err = os.WriteFile(path, raw, 0600)
			} else {
				err = os.Rename(path+".retained", path)
			}
			if err != nil {
				t.Fatal(err)
			}
			assertStatus("restored original", reopened, recheck)
			if args, err := reopened.ObserverArguments(context.Background(), peer); err != nil || len(args) == 0 || args[0] != "start-observer" {
				t.Errorf("original preflight no longer works: %q %v", args, err)
			}
			after, err := os.ReadFile(journal)
			if err != nil || !bytes.Equal(prior, after) {
				t.Errorf("status or argument preflight rewrote the bound record: %v", err)
			}
		})
	}
}

// This is a defensive closed-session regression, not a reproduction of a
// successful-Wait/Close bug: the original probe already checked cancellation
// and closed state at its return boundary. No probe or main process is run.
func TestNetworkObserverClosedStartFence(t *testing.T) {
	if runtime.GOOS != "darwin" && runtime.GOOS != "linux" {
		t.Skip("actual Unix ownership required")
	}
	executable, e := os.Executable()
	if e != nil {
		t.Fatal(e)
	}
	image, e := os.Open(executable)
	if e != nil {
		t.Fatal(e)
	}
	header, e := io.ReadAll(io.LimitReader(image, 64<<10))
	closeErr := image.Close()
	if e != nil || closeErr != nil {
		t.Fatal(e, closeErr)
	}
	peer := diagnosticsPeer(t)
	f := newObserverDataFixture(t, header, peer, false, "")
	f.configure(t)
	if e = f.manager.Close(context.Background()); e != nil {
		t.Fatal(e)
	}
	path := filepath.Join(f.config.Directory, "manager.json")
	before, e := os.ReadFile(path)
	if e != nil {
		t.Fatal(e)
	}
	if _, e = f.manager.Start(context.Background(), peer, ownednode.Intent{}, nil); !errors.Is(e, ownednode.ErrClosed) {
		t.Fatal("closed receiver did not fence launch", e)
	}
	after, e := os.ReadFile(path)
	if e != nil || !bytes.Equal(before, after) {
		t.Fatal("closed refusal rewrote original journal", e)
	}
	reopened, e := ownednode.New(f.config)
	if e != nil {
		t.Fatal(e)
	}
	defer diagnosticsClose(t, reopened)
	status, e := reopened.Status(peer)
	if e != nil || status.ProcessOwned || status.Stage != "not_installed" || status.ProductionSupported || status.ObserverRuntime == nil || status.ObserverRuntime.Version != nil {
		t.Fatal("cold reopening created a runtime effect", e)
	}
	if _, e = os.Stat(filepath.Join(f.home, "actual-argv.json")); !errors.Is(e, os.ErrNotExist) {
		t.Fatal("closed data receiver executed code")
	}
}
