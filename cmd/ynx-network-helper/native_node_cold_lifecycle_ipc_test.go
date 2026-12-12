package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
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

// Reuse the same controlled foreground child and read-only Comet wire shapes
// as TestNetworkNativeNodeSynchronization, which is in package main_test.
func coldNodeSyncProgram(t *testing.T) string {
	t.Helper()
	parsed, err := parser.ParseFile(token.NewFileSet(), "native_node_sync_test.go", nil, 0)
	if err != nil {
		t.Fatal(err)
	}
	for _, decl := range parsed.Decls {
		group, ok := decl.(*ast.GenDecl)
		if !ok || group.Tok != token.CONST {
			continue
		}
		for _, spec := range group.Specs {
			value := spec.(*ast.ValueSpec)
			if len(value.Names) == 1 && value.Names[0].Name == "nodeSyncFixture" {
				if len(value.Values) != 1 {
					t.Fatal("controlled child source is no longer a single literal")
				}
				literal, ok := value.Values[0].(*ast.BasicLit)
				if !ok || literal.Kind != token.STRING {
					t.Fatal("controlled child source is no longer a string literal")
				}
				source, err := strconv.Unquote(literal.Value)
				if err != nil {
					t.Fatal(err)
				}
				return source
			}
		}
	}
	t.Fatal("original controlled node fixture unavailable")
	return ""
}

func TestNativeNodeColdLifecycleIPC(t *testing.T) {
	if runtime.GOOS != "darwin" && runtime.GOOS != "linux" {
		t.Skip("original Unix peer and owned child required")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 35*time.Second)
	defer cancel()

	// Keep the actual Unix socket path within the existing sockaddr bound.
	base := "/tmp"
	if runtime.GOOS == "darwin" {
		base = "/private/tmp"
	}
	root, err := os.MkdirTemp(base, "p09n-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(root) })
	source, binary := filepath.Join(root, "observer.go"), filepath.Join(root, "observer")
	if err = os.WriteFile(source, []byte(coldNodeSyncProgram(t)), 0600); err != nil {
		t.Fatal(err)
	}
	build := exec.CommandContext(ctx, "go", "build", "-p", "1", "-trimpath", "-o", binary, source)
	if raw, err := build.CombinedOutput(); err != nil {
		t.Fatalf("build existing controlled child: %v\n%s", err, raw)
	}
	artifact, err := os.ReadFile(binary)
	if err != nil {
		t.Fatal(err)
	}
	sum := sha256.Sum256(artifact)
	pin := hex.EncodeToString(sum[:])
	network := ownednode.RuntimeNetwork{
		NetworkID32:         strings.Repeat("4", 64),
		NativeChainID:       "6423",
		NativeGenesisSHA256: strings.Repeat("5", 64),
		CometChainID:        "ynx_6423-1",
		CometGenesisSHA256:  strings.Repeat("6", 64),
	}
	cfg := ownednode.Config{
		Directory:                     filepath.Join(root, ownednode.DirectoryName),
		IsolatedFixture:               true,
		MaxArtifactBytes:              uint64(len(artifact)),
		StorageQuotaBytes:             32 << 20,
		StopGrace:                     time.Second,
		FixtureSynchronizationNetwork: &network,
	}
	home, ipcDir := filepath.Join(cfg.Directory, "data"), filepath.Join(root, "ipc")
	type decision struct {
		intent ownednode.Intent
		mode   string
	}
	decisions := make(chan decision, 8)
	prompt := testNodeDecision(func(_ context.Context, i ownednode.Intent, mode string) error {
		select {
		case decisions <- decision{i, mode}:
			return nil
		default:
			return errors.New("unexpected native review")
		}
	})
	open := func() (*ownednode.Manager, *localipc.Server) {
		t.Helper()
		m, err := ownednode.New(cfg)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() {
			closeCtx, done := context.WithTimeout(context.Background(), 3*time.Second)
			defer done()
			if err := m.Close(closeCtx); err != nil {
				t.Error(err)
			}
		})
		server, err := startNativeService(ctx, ipcDir, nil, m, nil, prompt)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() {
			closeCtx, done := context.WithTimeout(context.Background(), 3*time.Second)
			defer done()
			if err := server.Close(closeCtx); err != nil {
				t.Error(err)
			}
		})
		return m, server
	}
	m, server := open()
	// Only the controlled fixture installer uses an in-process peer. Obtain
	// that peer from a genuine kernel-authenticated Unix request as well.
	setupDir := filepath.Join(root, "prepare")
	peers := make(chan localipc.Peer, 1)
	setup, err := localipc.Start(ctx, localipc.Config{Directory: setupDir, Handler: func(_ context.Context, p localipc.Peer, _ localipc.Request) (localipc.Result, error) {
		peers <- p
		return localipc.Result{Status: &localipc.Status{Service: "fixture setup", NodeControl: "unavailable", ResourceContribution: "disabled"}}, nil
	}})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = setup.Close(context.Background()) })
	if _, err := localipc.Call(ctx, setupDir, localipc.Request{Version: localipc.Version, ID: "setup", Operation: "status"}); err != nil {
		t.Fatal(err)
	}
	peer := <-peers
	if err := setup.Close(ctx); err != nil {
		t.Fatal(err)
	}
	install, err := m.Prepare(peer, "install", pin)
	if err != nil {
		t.Fatal(err)
	}
	approval, err := m.Approve(peer, install, true, time.Second)
	if err != nil {
		t.Fatal(err)
	}
	if err := m.InstallFixture(ctx, peer, install, approval, artifact); err != nil {
		t.Fatal(err)
	}
	seed, err := json.Marshal(network)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(home, "sync-seed.json"), seed, 0600); err != nil {
		t.Fatal(err)
	}

	type nodeReply struct {
		Code            string
		Node            json.RawMessage
		ProductionGrant *bool
		Capabilities    nodeCapabilitySet
	}
	requestCount := 0
	call := func(operation string, payload any, expectedCode string) nodeReply {
		t.Helper()
		raw, err := json.Marshal(payload)
		if err != nil {
			t.Fatal(err)
		}
		requestCount++
		response, err := localipc.Call(ctx, ipcDir, localipc.Request{Version: localipc.Version, ID: fmt.Sprintf("cold_%d", requestCount), Operation: operation, Payload: raw})
		if err != nil {
			t.Fatal(err)
		}
		var reply nodeReply
		if response.Code != "OK" || response.Result == nil || !response.Peer.NativeIPCVerified || response.Peer.BrowserIdentityVerified ||
			json.Unmarshal(response.Result.Payload, &reply) != nil || reply.ProductionGrant == nil || *reply.ProductionGrant ||
			reply.Code != expectedCode || reply.Capabilities.Install || reply.Capabilities.Start || reply.Capabilities.Restart {
			t.Fatalf("%s/%s invalid native response %+v", operation, expectedCode, response)
		}
		return reply
	}
	status := func(stage string) ownednode.Status {
		t.Helper()
		reply := call("node_status", struct{}{}, "OK")
		var node ownednode.Status
		owned := stage == "running"
		if err := json.Unmarshal(reply.Node, &node); err != nil || node.NodeID != ownednode.NodeID ||
			node.Mode != "isolated-lifecycle-fixture" || node.Stage != stage || node.ProcessOwned != owned ||
			node.ProductionSupported || node.Diagnostics.Authority || node.Diagnostics.Recovery.AutoRestart ||
			node.Diagnostics.Recovery.StoredPIDIsControlHandle || !reply.Capabilities.Read || !reply.Capabilities.VisibleConsent ||
			reply.Capabilities.Stop != owned {
			t.Fatalf("%s lifecycle mismatches capabilities: %s %+v %v", stage, reply.Node, reply.Capabilities, err)
		}
		return node
	}
	prepare := func(action string, node ownednode.Status) ownednode.Intent {
		t.Helper()
		reply := call("node_prepare", map[string]string{"action": action, "artifactSHA256": ""}, "PREPARED")
		var intent ownednode.Intent
		if err := json.Unmarshal(reply.Node, &intent); err != nil || intent.ManagerID == "" || intent.NodeID != ownednode.NodeID ||
			intent.Action != action || intent.Generation != node.Generation || intent.ArtifactSHA256 != pin {
			t.Fatalf("%s intent does not target this snapshot: %s %v", action, reply.Node, err)
		}
		return intent
	}
	perform := func(intent ownednode.Intent) {
		t.Helper()
		call("node_"+intent.Action, intent, "OK")
		select {
		case got := <-decisions:
			if got != (decision{intent, "isolated-lifecycle-fixture"}) {
				t.Fatalf("native decision changed original intent: %+v", got)
			}
		default:
			t.Fatalf("%s completed without native decision", intent.Action)
		}
	}
	noDecision := func() {
		t.Helper()
		select {
		case got := <-decisions:
			t.Fatalf("read or denied intent reached review: %+v", got)
		default:
		}
	}
	emptySync := func(node ownednode.Status) {
		t.Helper()
		s := node.Diagnostics.Synchronization
		if !reflect.DeepEqual(s, ownednode.Synchronization{Code: "NOT_RUNNING"}) {
			t.Fatalf("finished run still exposes live synchronization: %+v", s)
		}
	}
	ready := filepath.Join(home, "sync-ready")
	start := func(node ownednode.Status, peerMode, peerCount string) (ownednode.Intent, ownednode.Status) {
		t.Helper()
		if err := os.Remove(ready); err != nil && !errors.Is(err, os.ErrNotExist) {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(home, "sync-mode"), []byte(peerMode), 0600); err != nil {
			t.Fatal(err)
		}
		intent := prepare("start", node)
		perform(intent)
		readyCtx, stop := context.WithTimeout(ctx, 3*time.Second)
		defer stop()
		tick := time.NewTicker(5 * time.Millisecond)
		defer tick.Stop()
		for {
			if _, err := os.Stat(ready); err == nil {
				break
			}
			select {
			case <-readyCtx.Done():
				t.Fatal("same owned child did not create the private socket")
			case <-tick.C:
			}
		}
		running := status("running")
		s := running.Diagnostics.Synchronization
		if running.RunID == "" || running.RunID == node.RunID || running.Generation <= node.Generation ||
			running.LastPID <= 0 || running.ArtifactSHA256 != pin || running.Diagnostics.Logs.RunID != running.RunID ||
			s.Code != "ISOLATED_PROCESS_REPORTED" || !s.IsolatedFixture || s.Authority || s.RunID == nil || *s.RunID != running.RunID ||
			s.Generation == nil || *s.Generation != strconv.FormatUint(running.Generation, 10) ||
			s.LocalHeight == nil || *s.LocalHeight != "9007199254740993" || s.PeerCount == nil || *s.PeerCount != peerCount ||
			s.NetworkIdentity == nil || s.NetworkIdentity.CometChainID != network.CometChainID {
			t.Fatalf("fresh kernel read was not bound to this child: %+v", running)
		}
		noDecision()
		return intent, running
	}
	stop := func(running ownednode.Status) (ownednode.Intent, ownednode.Status) {
		t.Helper()
		intent := prepare("stop", running)
		perform(intent)
		stopped := status("stopped")
		emptySync(stopped)
		logs := stopped.Diagnostics.Logs
		if stopped.RunID != running.RunID || stopped.LastExit != "exit 0" || stopped.Generation <= running.Generation ||
			logs.RunID != running.RunID || logs.Code != "CAPTURED" || logs.Stdout == nil || !logs.Stdout.Complete ||
			logs.Stderr == nil || !logs.Stderr.Complete {
			t.Fatalf("original Wait or sealed logs lost: %+v", stopped)
		}
		noDecision()
		return intent, stopped
	}

	oldStart, first := start(status("installed"), "peers-positive", "1")
	oldStop, stopped := stop(first)
	recordPath := filepath.Join(cfg.Directory, "manager.json")
	before, err := os.ReadFile(recordPath)
	if err != nil {
		t.Fatal(err)
	}
	if err := server.Close(ctx); err != nil {
		t.Fatal(err)
	}
	if err := m.Close(ctx); err != nil || !m.PhysicalReleased() {
		t.Fatalf("original manager did not release physical custody: %v", err)
	}
	if _, err := os.Lstat(filepath.Join(ipcDir, localipc.SocketName)); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("old native endpoint survived Close: %v", err)
	}
	oldManager := m
	m, server = open()
	if _, err := oldManager.Status(peer); !errors.Is(err, ownednode.ErrClosed) {
		t.Fatalf("retired manager still accepts reads: %v", err)
	}
	cold := status("stopped")
	emptySync(cold)
	call("node_start", oldStart, "DENIED")
	call("node_stop", oldStop, "DENIED")
	noDecision()
	unchanged, err := os.ReadFile(recordPath)
	if err != nil || !bytes.Equal(before, unchanged) || cold.RunID != first.RunID || cold.Generation != stopped.Generation ||
		cold.LastExit != stopped.LastExit || !reflect.DeepEqual(cold.Diagnostics.Logs, stopped.Diagnostics.Logs) {
		t.Fatalf("cold reads or stale effects changed original history: %+v %v", cold, err)
	}

	newStart, second := start(cold, "peers-zero", "0")
	if newStart == oldStart || newStart.ManagerID != oldStart.ManagerID {
		t.Fatalf("fresh decision lost the persistent owner or replayed an intent: %+v", newStart)
	}
	_, _ = stop(second)
	oldLogs, err := m.ReadLogs(peer, first.RunID)
	if err != nil || !reflect.DeepEqual(oldLogs, stopped.Diagnostics.Logs) {
		t.Fatalf("new run changed first sealed capture: %+v %v", oldLogs, err)
	}
	if err := server.Close(ctx); err != nil {
		t.Fatal(err)
	}
	if err := m.Close(ctx); err != nil || !m.PhysicalReleased() {
		t.Fatalf("reopened manager did not release physical custody: %v", err)
	}
}
