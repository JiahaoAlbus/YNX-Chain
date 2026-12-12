package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"testing"

	"github.com/JiahaoAlbus/YNX-Chain/apps/network/localipc"
	"github.com/JiahaoAlbus/YNX-Chain/apps/network/ownednode"
)

func publicIntakeDigest(b []byte) string { s := sha256.Sum256(b); return hex.EncodeToString(s[:]) }
func TestPublicRuntimeIntakeRequiresIndependentPinnedInputs(t *testing.T) {
	if runtime.GOOS != "darwin" && runtime.GOOS != "linux" {
		t.Skip("Unix runtime intake required")
	}
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if c, n, e := openRuntimeIntake(runtimeIntakeSelection{}); e != nil || c != nil || n != nil {
		t.Fatal("empty selection changed service", e)
	}
	if _, _, e := openRuntimeIntake(runtimeIntakeSelection{Manifest: "/public"}); e == nil {
		t.Fatal("partial independent pins accepted")
	}
	executable, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	code, err := os.ReadFile(executable)
	if err != nil || len(code) == 0 || len(code) > 64<<20 {
		t.Fatal("bounded controlled test executable required", err)
	}
	network := ownednode.RuntimeNetwork{NetworkID32: strings.Repeat("4", 64), NativeChainID: "6423", NativeGenesisSHA256: strings.Repeat("5", 64), CometChainID: "PUBLIC-independent", CometGenesisSHA256: strings.Repeat("6", 64)}
	manifest := ownednode.RuntimeManifest{Version: ownednode.RuntimeManifestVersion, ReleaseVersion: "PUBLIC-test.1", OS: runtime.GOOS, Arch: runtime.GOARCH, ManagedFilename: "node", ArtifactBytes: strconv.Itoa(len(code)), ArtifactSHA256: publicIntakeDigest(code), SourceRevision: strings.Repeat("1", 40), SourceRepository: "https://example.invalid/source", ArtifactSource: "https://example.invalid/artifact", OriginalManifestSHA256: strings.Repeat("2", 64), RuntimeContractSHA256: strings.Repeat("3", 64), Role: "ordinary-observer", Network: network}
	manifestRaw, err := json.Marshal(manifest)
	if err != nil {
		t.Fatal(err)
	}
	networkRaw, err := json.Marshal(network)
	if err != nil {
		t.Fatal(err)
	}
	mp, ep, np := filepath.Join(root, "manifest.json"), filepath.Join(root, "runtime"), filepath.Join(root, "network.json")
	for p, b := range map[string][]byte{mp: manifestRaw, ep: code, np: networkRaw} {
		if err = os.WriteFile(p, b, 0600); err != nil {
			t.Fatal(err)
		}
	}
	selection := runtimeIntakeSelection{Manifest: mp, ManifestSHA256: publicIntakeDigest(manifestRaw), Executable: ep, Network: np, NetworkSHA256: publicIntakeDigest(networkRaw)}
	candidate, independent, err := openRuntimeIntake(selection)
	if err != nil || candidate == nil || independent == nil {
		t.Fatal("public intake", err)
	}
	if err := checkPublicRuntimeIntake(runtimeIntakeSelection{}); err == nil {
		t.Fatal("empty check accepted")
	}
	if err := checkPublicRuntimeIntake(selection); err != nil {
		t.Fatal("read-only check", err)
	}
	badCheck := selection
	badCheck.NetworkSHA256 = strings.Repeat("0", 64)
	if err := checkPublicRuntimeIntake(badCheck); err == nil {
		t.Fatal("wrong independent network pin accepted")
	}
	identity := func(path string) publicFileIdentity {
		id, ok := publicFileIdentityFromPath(path)
		if !ok {
			t.Fatal("file identity unavailable")
		}
		return id
	}
	input := publicRuntimeCheckInput{Manifest: mp, ManifestSHA256: selection.ManifestSHA256, Executable: ep, Network: np, NetworkSHA256: selection.NetworkSHA256, ManifestIdentity: identity(mp), ExecutableIdentity: identity(ep), NetworkIdentity: identity(np)}
	wire, _ := json.Marshal(input)
	result, err := nativeNode(context.Background(), nil, localipc.Peer{}, localipc.Request{Operation: "node_public_runtime_check", Payload: wire}, nil)
	var resultBody struct {
		Code            string                   `json:"code"`
		ProductionGrant bool                     `json:"productionGrant"`
		Node            publicRuntimeCheckResult `json:"node"`
	}
	if err != nil || json.Unmarshal(result.Payload, &resultBody) != nil || resultBody.Code != "PUBLIC_BYTES_CHECKED_NO_AUTHORITY" || resultBody.ProductionGrant || resultBody.Node.Selection != input || resultBody.Node.Summary.ManifestSHA256 != selection.ManifestSHA256 || resultBody.Node.Summary.ReleaseVersion != manifest.ReleaseVersion || resultBody.Node.Summary.ArtifactSHA256 != manifest.ArtifactSHA256 || resultBody.Node.Summary.NetworkID32 != network.NetworkID32 || resultBody.Node.Summary.NativeChainID != network.NativeChainID || resultBody.Node.Summary.CometChainID != network.CometChainID {
		t.Fatal("typed check not read-only", err)
	}
	badInput := input
	badInput.NetworkSHA256 = strings.Repeat("0", 64)
	badWire, _ := json.Marshal(badInput)
	result, err = nativeNode(context.Background(), nil, localipc.Peer{}, localipc.Request{Operation: "node_public_runtime_check", Payload: badWire}, nil)
	if err != nil || json.Unmarshal(result.Payload, &resultBody) != nil || resultBody.Code != "PUBLIC_CHECK_REJECTED" || resultBody.ProductionGrant {
		t.Fatal("bad pin accepted", err)
	}
	badInput = input
	badInput.ManifestIdentity.Ino = "0"
	badWire, _ = json.Marshal(badInput)
	result, err = nativeNode(context.Background(), nil, localipc.Peer{}, localipc.Request{Operation: "node_public_runtime_check", Payload: badWire}, nil)
	if err != nil || json.Unmarshal(result.Payload, &resultBody) != nil || resultBody.Code != "PUBLIC_CHECK_REJECTED" {
		t.Fatal("changed selection accepted", err)
	}
	if err = os.Rename(mp, mp+".original"); err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(mp, manifestRaw, 0600); err != nil {
		t.Fatal(err)
	}
	result, err = nativeNode(context.Background(), nil, localipc.Peer{}, localipc.Request{Operation: "node_public_runtime_check", Payload: wire}, nil)
	if err != nil || json.Unmarshal(result.Payload, &resultBody) != nil || resultBody.Code != "PUBLIC_CHECK_REJECTED" {
		t.Fatal("replacement with identical bytes accepted", err)
	}
	if err = os.Remove(mp); err != nil {
		t.Fatal(err)
	}
	if err = os.Rename(mp+".original", mp); err != nil {
		t.Fatal(err)
	}
	if _, err = nativeNode(context.Background(), nil, localipc.Peer{}, localipc.Request{Operation: "node_public_runtime_check", Payload: []byte(`{ "extra": true }`)}, nil); err == nil {
		t.Fatal("unknown field accepted")
	}
	view := candidate.View()
	if view.Authority || view.OriginalReleaseAdmitted || view.Code != "PUBLIC_BYTES_CHECKED_NO_AUTHORITY" || *independent != network {
		t.Fatal("public bytes became authority")
	}
	// A selected artifact can change after intake but before manager construction.
	// A rejected fresh selection must not create an orphan manager marker.
	staleRoot := filepath.Join(root, "stale-selection")
	if e := os.Mkdir(staleRoot, 0700); e != nil {
		t.Fatal(e)
	}
	altered, e := os.OpenFile(ep, os.O_WRONLY|os.O_APPEND, 0)
	if e != nil {
		t.Fatal(e)
	}
	if _, e = altered.Write([]byte{0}); e != nil {
		t.Fatal(e)
	}
	if e = altered.Close(); e != nil {
		t.Fatal(e)
	}
	staleCfg := ownednode.Config{Directory: filepath.Join(staleRoot, ownednode.DirectoryName), RuntimeCandidate: candidate, ExpectedRuntimeNetwork: &network}
	if opened, e := ownednode.New(staleCfg); opened != nil || e == nil {
		t.Fatalf("changed candidate accepted: %v", e)
	}
	if _, e := os.Lstat(filepath.Join(staleCfg.Directory, "manager.lock")); !errors.Is(e, os.ErrNotExist) {
		t.Fatalf("rejected selection stranded marker: %v", e)
	}
	if _, e := os.Lstat(staleCfg.Directory); !errors.Is(e, os.ErrNotExist) {
		t.Fatalf("stale input created manager directory: %v", e)
	}
	if e = os.Truncate(ep, int64(len(code))); e != nil {
		t.Fatal(e)
	}
	candidate, independent, e = openRuntimeIntake(selection)
	if e != nil {
		t.Fatal("recapture original bytes", e)
	}
	reopened, e := ownednode.New(ownednode.Config{Directory: staleCfg.Directory})
	if e != nil {
		t.Fatal("fresh owner could not reopen", e)
	}
	if e = reopened.Close(context.Background()); e != nil {
		t.Fatal(e)
	}
	unknownRoot := filepath.Join(root, "unknown-marker")
	if e = os.Mkdir(unknownRoot, 0700); e != nil {
		t.Fatal(e)
	}
	unknownDir := filepath.Join(unknownRoot, ownednode.DirectoryName)
	if e = os.Mkdir(unknownDir, 0700); e != nil {
		t.Fatal(e)
	}
	marker := filepath.Join(unknownDir, "manager.lock")
	if e = os.WriteFile(marker, []byte("PUBLIC foreign original"), 0600); e != nil {
		t.Fatal(e)
	}
	if opened, e := ownednode.New(ownednode.Config{Directory: unknownDir, RuntimeCandidate: candidate, ExpectedRuntimeNetwork: &network}); opened != nil || e == nil {
		t.Fatal("unknown marker accepted")
	}
	markerAfter, e := os.ReadFile(marker)
	if e != nil || string(markerAfter) != "PUBLIC foreign original" {
		t.Fatal("unknown marker modified")
	}
	peer := publicIntakePeer(t)

	cfg := ownednode.Config{Directory: filepath.Join(root, ownednode.DirectoryName)}
	initial, e := ownednode.New(cfg)
	if e != nil {
		t.Fatal(e)
	}
	if e = initial.Close(context.Background()); e != nil {
		t.Fatal(e)
	}
	journal := filepath.Join(cfg.Directory, "manager.json")
	before, e := os.ReadFile(journal)
	if e != nil {
		t.Fatal(e)
	}
	wrong := network
	wrong.CometChainID = "PUBLIC-different"
	cfg.RuntimeCandidate = candidate
	cfg.ExpectedRuntimeNetwork = &wrong
	if rejected, e := ownednode.New(cfg); rejected != nil || !errors.Is(e, ownednode.ErrOriginalReleaseMissing) {
		t.Fatalf("wrong network manager: %v", e)
	}
	after, e := os.ReadFile(journal)
	if e != nil || string(after) != string(before) {
		t.Fatal("rejected manager changed original journal")
	}
	cfg.ExpectedRuntimeNetwork = &network
	mgr, e := ownednode.New(cfg)
	if e != nil {
		t.Fatal(e)
	}
	defer mgr.Close(context.Background())
	state, e := mgr.Status(peer)
	if e != nil || state.RuntimeCandidate == nil || state.RuntimeCandidate.Authority || state.RuntimeCandidate.OriginalReleaseAdmitted || state.ProductionSupported || state.ProcessOwned {
		t.Fatalf("candidate status gained authority: %+v %v", state, e)
	}
	if e = mgr.Install(context.Background(), peer, ownednode.Intent{}, nil); !errors.Is(e, ownednode.ErrOriginalReleaseMissing) {
		t.Fatalf("production install opened: %v", e)
	}
	if _, e = mgr.Start(context.Background(), peer, ownednode.Intent{}, nil); !errors.Is(e, ownednode.ErrOriginalReleaseMissing) {
		t.Fatalf("production start opened: %v", e)
	}
	changed := selection

	changed.NetworkSHA256 = strings.Repeat("0", 64)
	if _, _, e := openRuntimeIntake(changed); e == nil {
		t.Fatal("wrong independent network pin accepted")
	}
	other := network
	other.CometChainID = "PUBLIC-other"
	otherRaw, _ := json.Marshal(other)
	if err = os.WriteFile(np, otherRaw, 0600); err != nil {
		t.Fatal(err)
	}
	changed = selection
	changed.NetworkSHA256 = publicIntakeDigest(otherRaw)
	if _, _, e := openRuntimeIntake(changed); e == nil {
		t.Fatal("different independent network accepted")
	}
	if got, e := os.ReadFile(mp); e != nil || string(got) != string(manifestRaw) {
		t.Fatal("manifest modified")
	}
	if got, e := os.ReadFile(ep); e != nil || publicIntakeDigest(got) != publicIntakeDigest(code) {
		t.Fatal("artifact modified")
	}
}

func TestPublicRuntimeNetworkSnapshotCanonicalAndReadOnly(t *testing.T) {
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	n := ownednode.RuntimeNetwork{NetworkID32: strings.Repeat("4", 64), NativeChainID: "6423", NativeGenesisSHA256: strings.Repeat("5", 64), CometChainID: "PUBLIC-independent", CometGenesisSHA256: strings.Repeat("6", 64)}
	raw, err := json.Marshal(n)
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(root, "network.json")
	if err = os.WriteFile(path, raw, 0600); err != nil {
		t.Fatal(err)
	}
	got, err := ownednode.OpenRuntimeNetworkSnapshot(path, publicIntakeDigest(raw))
	if err != nil || got != n {
		t.Fatal("public network", err)
	}
	for _, bad := range [][]byte{append(append([]byte(nil), raw[:len(raw)-1]...), []byte(`,"unexpected":true}`)...), []byte(`{"nativeChainId":"01"}`), []byte(`null`)} {
		if err = os.WriteFile(path, bad, 0600); err != nil {
			t.Fatal(err)
		}
		if _, e := ownednode.OpenRuntimeNetworkSnapshot(path, publicIntakeDigest(bad)); e == nil {
			t.Fatal("noncanonical or invalid network accepted")
		}
		after, e := os.ReadFile(path)
		if e != nil || string(after) != string(bad) {
			t.Fatal("rejected file changed")
		}
	}
}

func publicIntakePeer(t *testing.T) localipc.Peer {
	t.Helper()
	base, err := filepath.EvalSymlinks(os.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	for len(filepath.Join(base, "p09-peer-0000000000", "ipc", localipc.SocketName)) > 103 {
		next := filepath.Dir(base)
		if next == base {
			t.Fatal("no short local socket directory")
		}
		base = next
	}
	root, err := os.MkdirTemp(base, "p09-peer-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if !t.Failed() {
			_ = os.RemoveAll(root)
		}
	})
	peers := make(chan localipc.Peer, 1)
	server, err := localipc.Start(context.Background(), localipc.Config{Directory: filepath.Join(root, "ipc"), Handler: func(_ context.Context, p localipc.Peer, _ localipc.Request) (localipc.Result, error) {
		peers <- p
		return localipc.Result{Status: &localipc.Status{Service: "PUBLIC-intake", NodeControl: "disabled", ResourceContribution: "disabled"}}, nil
	}})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = server.Close(context.Background()) })
	_, err = localipc.Call(context.Background(), filepath.Join(root, "ipc"), localipc.Request{Version: localipc.Version, ID: "PUBLIC-intake", Operation: "status"})
	if err != nil {
		t.Fatal(err)
	}
	return <-peers
}

func TestPublicRuntimeIntakeMissingFlagsDoNotOpenData(t *testing.T) {
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	data := filepath.Join(root, "existing-data")
	if err = os.Mkdir(data, 0700); err != nil {
		t.Fatal(err)
	}
	marker := filepath.Join(data, "original")
	if err = os.WriteFile(marker, []byte("PRESERVE"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, _, err = openRuntimeIntake(runtimeIntakeSelection{Manifest: filepath.Join(root, "missing")}); err == nil {
		t.Fatal("partial intake accepted")
	}
	got, err := os.ReadFile(marker)
	if err != nil || string(got) != "PRESERVE" {
		t.Fatal("existing data modified")
	}
}
