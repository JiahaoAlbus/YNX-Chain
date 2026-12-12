package main_test

import (
	"bufio"
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"

	cmtjson "github.com/cometbft/cometbft/libs/json"
	"github.com/cometbft/cometbft/types"
)

// This process is the normal compiled macOS launcher, not direct helper flags.
// Its task-specific QA directory and original CORE materials are isolated.
func qaNativeStart(t *testing.T, launcher, qaDirectory, rpc string) qaClientProcess {
	t.Helper()
	cmd := exec.Command(launcher, "--headless", "--rpc", rpc)
	cmd.Env = append(os.Environ(), "YNX_NETWORK_QA_DIRECTORY="+qaDirectory)
	stdout, e := cmd.StdoutPipe()
	if e != nil {
		t.Fatal(e)
	}
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	if e = cmd.Start(); e != nil {
		t.Fatal(e)
	}
	done := make(chan error, 1)
	go func() { done <- cmd.Wait() }()
	var once sync.Once
	stop := func() {
		once.Do(func() {
			_ = cmd.Process.Signal(syscall.SIGTERM)
			select {
			case e := <-done:
				if e != nil {
					t.Errorf("native normal stop: %v %s", e, stderr.String())
				}
			case <-time.After(8 * time.Second):
				_ = cmd.Process.Kill()
				<-done
				t.Error("native owned helper stop timed out")
			}
		})
	}
	crash := func() {
		once.Do(func() {
			_ = cmd.Process.Kill()
			select {
			case <-done:
			case <-time.After(8 * time.Second):
				t.Fatal("native owned crash timed out")
			}
		})
	}
	t.Cleanup(stop)
	ready := make(chan qaClientProcess, 1)
	go func() {
		var p qaClientProcess
		s := bufio.NewScanner(stdout)
		for s.Scan() {
			line := s.Text()
			if strings.HasPrefix(line, "Open: ") {
				p.origin = strings.TrimPrefix(line, "Open: ")
			}
			if strings.HasPrefix(line, "One-use pairing code: ") {
				p.code = strings.TrimPrefix(line, "One-use pairing code: ")
				ready <- p
				return
			}
		}
		ready <- p
	}()
	select {
	case p := <-ready:
		if p.origin == "" || p.code == "" {
			stop()
			t.Fatalf("normal native profile startup failed: %s", stderr.String())
		}
		p.stop, p.crash = stop, crash
		return p
	case <-time.After(15 * time.Second):
		crash()
		t.Fatalf("normal native profile startup timed out: %s", stderr.String())
	}
	return qaClientProcess{}
}

func TestP09QANativeProofConfigurationFlow(t *testing.T) {
	if runtime.GOOS != "darwin" || runtime.GOARCH != "arm64" {
		t.Skip("native QA launcher requires macOS ARM64; no GUI is opened")
	}
	short, e := os.MkdirTemp("/tmp", "ynx-npc-")
	if e != nil {
		t.Fatal(e)
	}
	t.Cleanup(func() { _ = os.RemoveAll(short) })
	dir, e := filepath.EvalSymlinks(short)
	if e != nil {
		t.Fatal(e)
	}
	root, _ := filepath.Abs("../..")
	contents := filepath.Join(dir, "QA.app", "Contents")
	for _, d := range []string{"Helpers", "MacOS", "Resources"} {
		if e = os.MkdirAll(filepath.Join(contents, d), 0700); e != nil {
			t.Fatal(e)
		}
	}
	physicalQADirectory := filepath.Join(dir, "qa")
	if e = os.Mkdir(physicalQADirectory, 0700); e != nil {
		t.Fatal(e)
	}
	// Intentionally exercise /tmp's macOS alias through the dedicated QA root;
	// the launcher must use its POSIX physical path, without changing user home.
	qaDirectory := strings.TrimPrefix(physicalQADirectory, "/private")
	helper, proof := filepath.Join(contents, "Helpers", "ynx-network-helper"), filepath.Join(contents, "Helpers", "ynx-consensus-proof-verify")
	run := func(name string, args ...string) []byte {
		t.Helper()
		c := exec.Command(name, args...)
		c.Dir = root
		c.Env = append(os.Environ(), "GOMAXPROCS=2")
		out, e := c.CombinedOutput()
		if e != nil {
			t.Fatalf("native config %s: %v\n%s", name, e, out)
		}
		return out
	}
	for _, pair := range [][2]string{{helper, "./cmd/ynx-network-helper"}, {proof, "./cmd/ynx-consensus-proof-verify"}} {
		run("go", "build", "-mod=readonly", "-p", "1", "-o", pair[0], pair[1])
	}
	monitor := filepath.Join(contents, "Helpers", "ynx-network-resource-monitor")
	run("xcrun", "--sdk", "macosx", "clang", "-arch", "arm64", "-mmacosx-version-min=12.0", "-Wall", "-Wextra", "-Werror", filepath.Join(root, "apps/network/qa/resource_monitor.c"), "-o", monitor)
	monitorCode, e := os.ReadFile(monitor)
	if e != nil {
		t.Fatal(e)
	}
	launcher := filepath.Join(contents, "MacOS", "ynx-network-qa")
	run("xcrun", "--sdk", "macosx", "clang", "-arch", "arm64", "-mmacosx-version-min=12.0", "-fobjc-arc", "-Wno-deprecated-declarations", "-framework", "Cocoa", "-framework", "WebKit", filepath.Join(root, "apps/network/qa/launcher.m"), filepath.Join(root, "apps/network/qa/proof_profile.m"), "-o", launcher)
	fixture := filepath.Join(dir, "original-public-fixture.json")
	generate := exec.Command("go", "test", "-mod=readonly", "-p", "1", "./internal/consensus", "-run", "^TestPQConsensusTransactionProofPublicFixture$", "-count=1")
	generate.Dir = root
	generate.Env = append(os.Environ(), "GOMAXPROCS=2", "YNX_PQ_TRANSACTION_PROOF_FIXTURE_OUT="+fixture)
	if out, e := generate.CombinedOutput(); e != nil {
		t.Fatalf("original CORE isolated signed fixture export: %v %s", e, out)
	}
	raw, e := os.ReadFile(fixture)
	if e != nil {
		t.Fatal(e)
	}
	var f struct {
		SyntheticOnly bool `json:"syntheticOnly"`
		Materials     []struct {
			Name   string `json:"name"`
			Bytes  []byte `json:"bytes"`
			SHA256 string `json:"sha256"`
		} `json:"materials"`
		Parameters map[string]string `json:"trustContextParameters"`
		Files      map[string]string `json:"trustContextFiles"`
		Cases      []struct {
			Expected json.RawMessage `json:"expectedTransaction"`
			Request  json.RawMessage `json:"request"`
		} `json:"cases"`
	}
	if json.Unmarshal(raw, &f) != nil || !f.SyntheticOnly || len(f.Cases) != 3 {
		t.Fatal("not original isolated public fixture")
	}
	for _, m := range f.Materials {
		if filepath.Base(m.Name) != m.Name || qaDigest(m.Bytes) != m.SHA256 {
			t.Fatal("original material binding")
		}
		if e = os.WriteFile(filepath.Join(dir, m.Name), m.Bytes, 0600); e != nil {
			t.Fatal(e)
		}
	}
	for key, name := range f.Files {
		f.Parameters[key] = filepath.Join(dir, name)
	}
	selected := f.Cases[0]
	contextRaw, _ := json.Marshal(map[string]any{"version": "YNX-CONSENSUS-TRANSACTION-PROOF-TRUST/v1", "lightTrust": f.Parameters, "expectedTransaction": json.RawMessage(selected.Expected)})
	contextPath, secondPath := filepath.Join(dir, "original-context.json"), filepath.Join(dir, "second-public-context.json")
	for _, p := range []string{contextPath, secondPath} {
		if e = os.WriteFile(p, contextRaw, 0600); e != nil {
			t.Fatal(e)
		}
	}
	var target struct {
		TransactionHash string `json:"transactionHash"`
		NativeWireHash  string `json:"nativeWireHash"`
		Index           string `json:"index"`
		Block           struct {
			HeaderHeight string `json:"headerHeight"`
		} `json:"block"`
	}
	var request struct {
		Proof json.RawMessage `json:"proof"`
	}
	if json.Unmarshal(selected.Expected, &target) != nil || json.Unmarshal(selected.Request, &request) != nil {
		t.Fatal("original target")
	}
	index, _ := strconv.ParseUint(target.Index, 10, 32)
	collector, _ := json.Marshal(map[string]any{"version": "YNX-PQ-RPC-TRANSACTION-PROOF/v1", "source": "isolated-original-CORE-native-config-fixture", "status": "collected", "nativeTransactionHash": target.NativeWireHash, "abciTransactionHash": target.TransactionHash, "executionHeight": target.Block.HeaderHeight, "cometIndex": index, "independentFinality": false, "proofVerification": "not-performed", "proof": request.Proof})
	tx := "0x" + strings.TrimPrefix(target.TransactionHash, "0x")
	report := `{"hash":"` + tx + `","nonce":9007199254740993,"memo":"escaped \\\"quote\\\" and slash\\\\","source":"isolated-native-configuration"}`
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/txs/" + tx:
			io.WriteString(w, report)
		case "/txs/" + tx + "/pq-finality-proof":
			w.Write(collector)
		default:
			http.NotFound(w, r)
		}
	}))
	defer upstream.Close()
	helperCode, _ := os.ReadFile(helper)
	proofCode, _ := os.ReadFile(proof)
	buildID := "qa-" + qaDigest([]byte(dir))[:16]
	revision := strings.TrimSpace(string(run("git", "rev-parse", "HEAD")))
	buildRaw, _ := json.Marshal(map[string]any{"version": "YNX-NETWORK-LOCAL-QA/v1", "buildID": buildID, "sourceRevision": revision, "helperSHA256": qaDigest(helperCode), "proofSHA256": qaDigest(proofCode), "resourceMonitorSHA256": qaDigest(monitorCode), "defaultRPC": upstream.URL, "publisherSigned": false, "installed": false})
	if e = os.WriteFile(filepath.Join(contents, "Resources", "qa-build.json"), buildRaw, 0600); e != nil {
		t.Fatal(e)
	}
	cli := func(wantOK bool, args ...string) []byte {
		t.Helper()
		c := exec.Command(launcher, args...)
		c.Env = append(os.Environ(), "YNX_NETWORK_QA_DIRECTORY="+qaDirectory)
		out, e := c.CombinedOutput()
		if (e == nil) != wantOK {
			t.Fatalf("native config options %v wantOK=%v: %v %s", args, wantOK, e, out)
		}
		return out
	}
	probeDirectory := func(directory string) {
		t.Helper()
		c := exec.Command(launcher, "--proof-profile")
		c.Env = append(os.Environ(), "YNX_NETWORK_QA_DIRECTORY="+directory)
		out, err := c.CombinedOutput()
		if err == nil || bytes.Contains(out, []byte("Open: ")) {
			t.Fatalf("unsafe task-specific QA root accepted: %s %v %s", directory, err, out)
		}
	}
	probeDirectory(filepath.Join(dir, "not-created"))
	probeDirectory(contextPath)
	if e = os.Chmod(physicalQADirectory, 0755); e != nil {
		t.Fatal(e)
	}
	probeDirectory(qaDirectory)
	if e = os.Chmod(physicalQADirectory, 0700); e != nil {
		t.Fatal(e)
	}
	if out := cli(true, "--proof-profile"); !bytes.Contains(out, []byte(`"configured":false`)) {
		t.Fatalf("new profile inferred authority: %s", out)
	}
	data := filepath.Join(physicalQADirectory, buildID)
	profilePath := filepath.Join(data, "proof-profile.json")
	if _, e = os.Stat(data); e != nil {
		t.Fatalf("native task-specific QA directory not honored: %v", e)
	}
	pin := qaDigest(contextRaw)
	cli(false, "--configure-proof-context", contextPath, "--context-sha256", strings.Repeat("0", 64))
	cli(false, "--configure-proof-context", contextPath, "--context-sha256", pin[:63])
	cli(false, "--configure-proof-context", contextPath)
	if _, e = os.Stat(profilePath); !os.IsNotExist(e) {
		t.Fatal("failed configuration created a profile")
	}
	cli(true, "--configure-proof-context", contextPath, "--context-sha256", strings.ToUpper(pin))
	firstProfile, e := os.ReadFile(profilePath)
	if e != nil {
		t.Fatal(e)
	}
	if bytes.Contains(firstProfile, []byte("verifier")) || bytes.Contains(firstProfile, []byte("executable")) || !bytes.Contains(firstProfile, []byte(pin)) {
		t.Fatalf("profile can select executable or lost independent input: %s", firstProfile)
	}

	// Exercise the same local candidate API used before the native alert's Apply.
	// Abandoning the candidate models Cancel and never stops or changes a session.
	harnessSource := filepath.Join(dir, "cancel.m")
	harness := `#import <Foundation/Foundation.h>
#import "proof_profile.h"
int main(int argc,const char**argv){@autoreleasepool{NSString *dir=@(argv[1]);NSDictionary *build=@{@"buildID":@(argv[2]),@"sourceRevision":@(argv[3])};QAProofProfile *store=[[QAProofProfile alloc]initWithDirectory:dir build:build];NSError *error=nil;NSDictionary *old=[store load:&error];if(!old||error)return 11;NSData *before=[NSData dataWithContentsOfFile:[dir stringByAppendingPathComponent:@"proof-profile.json"]];NSDictionary *candidate=[store candidateForPath:@(argv[4]) independentSHA256:@(argv[5]) error:&error];if(!candidate||error)return 12;/* Cancel: no save and no lifecycle callback. */NSDictionary *after=[store load:&error];NSData *bytes=[NSData dataWithContentsOfFile:[dir stringByAppendingPathComponent:@"proof-profile.json"]];if(error||![old isEqual:after]||![bytes isEqual:before])return 13;puts("CANCEL_PRESERVED");return 0;}}`
	if e = os.WriteFile(harnessSource, []byte(harness), 0600); e != nil {
		t.Fatal(e)
	}
	harnessBinary := filepath.Join(dir, "cancel-check")
	run("xcrun", "--sdk", "macosx", "clang", "-fobjc-arc", "-Wno-deprecated-declarations", "-framework", "Foundation", "-I", filepath.Join(root, "apps/network/qa"), harnessSource, filepath.Join(root, "apps/network/qa/proof_profile.m"), "-o", harnessBinary)
	p := qaNativeStart(t, launcher, qaDirectory, upstream.URL)
	ticket := qaClientPair(t, p)
	run(harnessBinary, data, buildID, revision, secondPath, pin)
	cli(false, "--configure-proof-context", secondPath, "--context-sha256", pin)
	if now, _ := os.ReadFile(profilePath); !bytes.Equal(now, firstProfile) {
		t.Fatal("cancel or concurrent configuration changed the running profile")
	}
	status, saved := qaClientAPI(t, p, "/api/client-receipt", ticket, map[string]string{"txId": tx})
	view, ok := saved["view"].(map[string]any)
	if status != 200 || !ok || view["level"] != "INCLUSION_VERIFIED" || view["abciResultVerified"] != true || view["fundsVerified"] != false || view["nativeGrant"] != false {
		t.Fatalf("normal native profile did not reach original CORE: %d %+v", status, saved)
	}
	if saved["contextPin"] != qaDigest([]byte(":"+pin+":"+qaDigest(proofCode))) || saved["reportText"] != report || saved["report"].(map[string]any)["nonce"].(json.Number).String() != "9007199254740993" {
		t.Fatalf("independent input or original large integer report lost: %+v", saved)
	}
	id := saved["receiptId"].(string)
	qaClientSaved(t, p, ticket, id, saved)
	p.stop()

	// Reconfiguration is allowed only after this native process has exited. It
	// reuses no browser ticket, and the previous receipt remains historical only.
	cli(true, "--configure-proof-context", secondPath, "--context-sha256", pin)
	if previous, e := os.ReadFile(filepath.Join(data, "proof-profile.previous-"+qaDigest(firstProfile)+".json")); e != nil || !bytes.Equal(previous, firstProfile) {
		t.Fatal("previous configuration was not preserved")
	}
	second := qaNativeStart(t, launcher, qaDirectory, upstream.URL)
	if second.code == p.code {
		t.Fatal("reconfiguration reused old pairing code")
	}
	if status, _ := qaClientAPI(t, second, "/api/receipts", ticket, map[string]any{}); status != 401 {
		t.Fatal("reconfiguration restored old ticket")
	}
	secondTicket := qaClientPair(t, second)
	qaClientSaved(t, second, secondTicket, id, saved)
	second.crash()
	third := qaNativeStart(t, launcher, qaDirectory, upstream.URL)
	thirdTicket := qaClientPair(t, third)
	qaClientSaved(t, third, thirdTicket, id, saved)
	third.stop()

	// Missing/replaced public input prevents startup, while an explicit new
	// independently pinned choice can recover without deleting the old bytes.
	changedContext := []byte(`{"changed":true,"nonce":9007199254740993}`)
	if e = os.WriteFile(secondPath, changedContext, 0600); e != nil {
		t.Fatal(e)
	}
	cli(false, "--headless", "--rpc", upstream.URL)
	cli(true, "--configure-proof-context", contextPath, "--context-sha256", pin)
	if preserved, _ := os.ReadFile(secondPath); !bytes.Equal(preserved, changedContext) {
		t.Fatal("explicit recovery deleted or rewrote the replaced public material")
	}
	if e = os.WriteFile(secondPath, contextRaw, 0600); e != nil {
		t.Fatal(e)
	}
	cli(true, "--configure-proof-context", secondPath, "--context-sha256", pin)
	goodProfile, _ := os.ReadFile(profilePath)
	cases := []struct {
		name   string
		change func()
	}{
		{"damaged-profile", func() { _ = os.WriteFile(profilePath, append(append([]byte{}, goodProfile...), byte(' ')), 0600) }},
		{"wrong-owner-large-integer", func() {
			var doc map[string]any
			_ = json.Unmarshal(goodProfile, &doc)
			doc["ownerUID"] = json.Number("9007199254740993")
			raw, _ := json.Marshal(doc)
			_ = os.WriteFile(profilePath, raw, 0600)
		}},
		{"foreign-build", func() {
			var doc map[string]any
			_ = json.Unmarshal(goodProfile, &doc)
			doc["buildID"] = "qa-0000000000000000"
			raw, _ := json.Marshal(doc)
			_ = os.WriteFile(profilePath, raw, 0600)
		}},
		{"executable-injection", func() {
			var doc map[string]any
			_ = json.Unmarshal(goodProfile, &doc)
			doc["pqVerifier"] = "/bin/sh"
			raw, _ := json.Marshal(doc)
			_ = os.WriteFile(profilePath, raw, 0600)
		}},
		{"duplicate-profile-key", func() {
			raw := append(append([]byte{}, goodProfile[:len(goodProfile)-1]...), []byte(`,"ownerUID":"9007199254740993"}`)...)
			_ = os.WriteFile(profilePath, raw, 0600)
		}},
		{"unsafe-profile-permissions", func() { _ = os.Chmod(profilePath, 0666) }},
		{"context-replaced", func() { _ = os.WriteFile(secondPath, []byte(`{"changed":true}`), 0600) }},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			tc.change()
			badProfile, _ := os.ReadFile(profilePath)
			badContext, _ := os.ReadFile(secondPath)
			out := cli(false, "--headless", "--rpc", upstream.URL)
			if bytes.Contains(out, []byte("Open: ")) {
				t.Fatalf("failed profile still started helper: %s", out)
			}
			after, _ := os.ReadFile(profilePath)
			contextAfter, _ := os.ReadFile(secondPath)
			if !bytes.Equal(after, badProfile) || !bytes.Equal(contextAfter, badContext) {
				t.Fatal("fail-closed path rewrote damaged input")
			}
			_ = os.WriteFile(profilePath, goodProfile, 0600)
			_ = os.Chmod(profilePath, 0600)
			_ = os.WriteFile(secondPath, contextRaw, 0600)
		})
	}
	// The local profile is only byte/path configuration: an accurately pinned
	// non-CORE JSON file reaches the real helper, which rejects its original schema.
	invalid := filepath.Join(dir, "not-a-CORE-context.json")
	bad := []byte(`{"version":"not-original-CORE","nonce":9007199254740993}`)
	_ = os.WriteFile(invalid, bad, 0600)
	cli(true, "--configure-proof-context", invalid, "--context-sha256", qaDigest(bad))
	out := cli(false, "--headless", "--rpc", upstream.URL)
	if bytes.Contains(out, []byte("Open: ")) || !bytes.Contains(out, []byte("original transaction trust context required")) {
		t.Fatalf("local wrapper replaced original CORE context validation: %s", out)
	}
	cli(true, "--configure-proof-context", secondPath, "--context-sha256", pin)
	final := qaNativeStart(t, launcher, qaDirectory, upstream.URL)
	finalTicket := qaClientPair(t, final)
	qaClientSaved(t, final, finalTicket, id, saved)
	final.stop()
	t.Run("independently-pinned-classic-retirement-preserves-PQ", func(t *testing.T) {
		f := newFixture(t) // Controlled QA fixture only.
		now := time.Now().UTC()
		txs := types.Txs{types.Tx("fixture-other"), types.Tx("fixture-test-transfer-member-0")}
		trusted := f.block(t, 10, now.Add(-2*time.Minute), txs, types.BlockID{})
		f.doc.TrustUntil, f.doc.LightBlock = now.Add(time.Hour), trusted
		f.proof.Header = f.block(t, 11, now.Add(-time.Minute), txs, trusted.Commit.BlockID)
		raw, err := cmtjson.Marshal(f.doc)
		if err != nil {
			t.Fatal(err)
		}
		classic := filepath.Join(dir, "classic.json")
		if err = os.WriteFile(classic, raw, 0600); err != nil {
			t.Fatal(err)
		}
		classicProfile := filepath.Join(data, "classic-anchor-profile.json")
		pqBefore, err := os.ReadFile(profilePath)
		if err != nil {
			t.Fatal(err)
		}
		source := "independent classic QA"
		cli(false, "--configure-classic-anchor", classic, "--anchor-sha256", strings.Repeat("0", 64), "--anchor-source", source)
		cli(false, "--configure-classic-anchor", classic, "--anchor-sha256", qaDigest(raw))
		cli(false, "--configure-classic-anchor", invalid, "--anchor-sha256", qaDigest(bad), "--anchor-source", source)
		if _, err := os.Stat(classicProfile); !os.IsNotExist(err) {
			t.Fatalf("rejected classic import created configuration: %v", err)
		}
		cli(true, "--configure-classic-anchor", classic, "--anchor-sha256", qaDigest(raw), "--anchor-source", source)
		if out := cli(true, "--proof-profile"); !bytes.Contains(out, []byte(`"classicAnchor":`)) || !bytes.Contains(out, []byte(`"profile":`)) {
			t.Fatalf("separate proof profiles were not visible in readback: %s", out)
		}
		accepted, err := os.ReadFile(classicProfile)
		if err != nil {
			t.Fatal(err)
		}
		f.doc.TrustUntil = now.Add(-time.Minute)
		expiredRaw, err := cmtjson.Marshal(f.doc)
		if err != nil {
			t.Fatal(err)
		}
		expired := filepath.Join(dir, "expired-classic.json")
		if err = os.WriteFile(expired, expiredRaw, 0600); err != nil {
			t.Fatal(err)
		}
		cli(false, "--configure-classic-anchor", expired, "--anchor-sha256", qaDigest(expiredRaw), "--anchor-source", source)
		if prior, _ := os.ReadFile(classicProfile); !bytes.Equal(prior, accepted) {
			t.Fatalf("expired input replaced the active profile")
		}
		run := qaNativeStart(t, launcher, qaDirectory, upstream.URL)
		token := qaClientPair(t, run)
		if status, doc := qaClientAPI(t, run, "/api/status", token, map[string]any{}); status != 200 || doc["anchorConfigured"] != true || doc["pqIndependentTrustConfigured"] != true {
			t.Fatalf("startup failed to carry independent classic and PQ profiles: %d %v", status, doc)
		}
		cli(false, "--clear-classic-anchor") // The actual running helper holds the current session lock.
		proof, err := cmtjson.Marshal(f.proof)
		if err != nil {
			t.Fatal(err)
		}
		req := map[string]any{"txId": f.txID, "proof": json.RawMessage(proof)}
		if status, doc := qaClientAPI(t, run, "/api/verify", token, req); status != 200 || doc["level"] != "INCLUSION_VERIFIED" || doc["executionVerified"] != false {
			t.Fatalf("original classic verification did not complete within its limits: %d %v", status, doc)
		}
		run.stop()
		cli(true, "--clear-classic-anchor")
		after, err := os.ReadFile(classicProfile)
		if err != nil || !bytes.Contains(after, []byte(`"state":"cleared"`)) {
			t.Fatalf("explicit clear has no durable tombstone: %v %s", err, after)
		}
		archive := filepath.Join(data, "classic-anchor-profile.previous-"+qaDigest(accepted)+".json")
		if original, _ := os.ReadFile(archive); !bytes.Equal(accepted, original) {
			t.Fatal("clear lost the original configured bytes")
		}
		if original, _ := os.ReadFile(profilePath); !bytes.Equal(pqBefore, original) {
			t.Fatal("classic clear changed the original PQ profile")
		}
		restarted := qaNativeStart(t, launcher, qaDirectory, upstream.URL)
		defer restarted.stop()
		if status, _ := qaClientAPI(t, restarted, "/api/status", token, map[string]any{}); status != 401 {
			t.Fatal("prior pairing survived retirement")
		}
		fresh := qaClientPair(t, restarted)
		if status, doc := qaClientAPI(t, restarted, "/api/verify", fresh, req); status != 200 || doc["level"] != "RPC_ONLY" {
			t.Fatalf("classic verification survived explicit removal: %d %v", status, doc)
		}
		qaClientSaved(t, restarted, fresh, id, saved)
	})
	t.Log("native configuration -> packaged helper -> original CORE signed isolated proof -> exact large-integer receipt -> configuration/session/crash recovery PASS; no GUI, deployed Source, Wallet approval or funds authority")
}

// This harness exercises the normal launcher's lifecycle methods with real
// NSTask termination and a write-counting profile. It never opens a window.
func TestP09QAClassicOwnedHelperLifecycle(t *testing.T) {
	if runtime.GOOS != "darwin" || runtime.GOARCH != "arm64" {
		t.Skip("native QA launcher lifecycle requires macOS ARM64")
	}
	dir := t.TempDir()
	qa, err := filepath.Abs("../../apps/network/qa")
	if err != nil {
		t.Fatal(err)
	}
	source, binary := filepath.Join(dir, "classic-owned-helper.m"), filepath.Join(dir, "classic-owned-helper")
	if err = os.WriteFile(source, []byte(`
#define main YNXOriginalQALauncherMain
#import "launcher.m"
#undef main
#import <signal.h>

@interface ClassicLifecycleProfile : QAClassicAnchorProfile
@property NSUInteger saves;
@property NSUInteger clears;
@end
@implementation ClassicLifecycleProfile
-(BOOL)save:(NSDictionary*)candidate error:(NSError**)error { self.saves++;return YES; }
-(BOOL)clear:(NSError**)error { self.clears++;return YES; }
@end

@interface ClassicLifecycleApp : QAApp
@property NSUInteger starts;
@property NSUInteger errors;
@property BOOL quitContinued;
@end
@implementation ClassicLifecycleApp
-(void)startHelper { self.starts++; }
-(void)showError:(NSString*)error { self.errors++; }
-(void)finishDeferredTerminationIfNeeded {
  if(self.terminationPending&&!self.changing)self.quitContinued=YES;
}
@end

static void require(BOOL ok,NSString *message) {
  if(!ok){fprintf(stderr,"%s\n",message.UTF8String);exit(1);}
}

static ClassicLifecycleApp *makeApp(void) {
  ClassicLifecycleApp *app=[ClassicLifecycleApp new];
  app.changing=YES;
  app.classicProfiles=[[ClassicLifecycleProfile alloc]initWithDirectory:@"/unused" build:@{}];
  return app;
}

static NSTask *launchOwned(ClassicLifecycleApp *app,NSString *fixture,NSString *mode) {
  NSTask *task=[NSTask new];
  task.executableURL=[NSURL fileURLWithPath:fixture];
  task.arguments=@[mode];
  task.standardOutput=[NSPipe pipe];
  [app watchOwnedHelper:task generation:app.generation];
  require([task launchAndReturnError:NULL],@"could not launch real owned NSTask");
  return task;
}

static void waitWithoutMainCallback(NSTask *task) {
  double until=QANativeClock()+3;
  while(task.running&&QANativeClock()<until)usleep(1000);
  require(!task.running,@"owned process did not exit");
}

static void drainTerminalCallback(ClassicLifecycleApp *app) {
  double until=QANativeClock()+3;
  while(app.ownedHelperState==QAOwnedHelperAwaitingExit&&QANativeClock()<until){
    [NSRunLoop.currentRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.01]];
  }
  require(app.ownedHelperState!=QAOwnedHelperAwaitingExit,@"original termination callback did not drain");
}

int main(int argc,const char **argv) {
  if(argc==2){
    if(!strcmp(argv[1],"--clean"))return 0;
    if(!strcmp(argv[1],"--nonzero"))return 7;
    if(!strcmp(argv[1],"--graceful")){
      alarm(5);
      sigset_t pending;
      sigemptyset(&pending);sigaddset(&pending,SIGTERM);
      if(sigprocmask(SIG_BLOCK,&pending,NULL)!=0||write(STDOUT_FILENO,"r",1)!=1)return 2;
      int signal=0;
      return sigwait(&pending,&signal)==0&&signal==SIGTERM?0:2;
    }
    return 2;
  }
  @autoreleasepool {
    NSString *fixture=[NSString stringWithUTF8String:argv[0]];
    NSDictionary *candidate=@{@"state":@"configured"};
    for(NSNumber *alreadyObserved in @[@NO,@YES]){
      ClassicLifecycleApp *app=makeApp();
      ClassicLifecycleProfile *profile=(ClassicLifecycleProfile*)app.classicProfiles;
      NSTask *task=launchOwned(app,fixture,@"--nonzero");
      waitWithoutMainCallback(task);
      require(app.ownedHelperState==QAOwnedHelperAwaitingExit,@"main observer unexpectedly ran");
      if(alreadyObserved.boolValue)drainTerminalCallback(app);
      [app finishClassicChange:candidate];
      if(!alreadyObserved.boolValue){
        require(app.changing&&!profile.saves&&!app.errors,@"exit before callback committed or failed the change early");
        drainTerminalCallback(app);
      }
      require(app.ownedHelperState==QAOwnedHelperExitedUnclean&&task.terminationStatus==7&&!app.changing&&app.errors==1&&!app.starts&&!profile.saves&&!profile.clears,@"nonzero old helper allowed a profile change");
    }

    ClassicLifecycleApp *app=makeApp();
    ClassicLifecycleProfile *profile=(ClassicLifecycleProfile*)app.classicProfiles;
    NSTask *task=launchOwned(app,fixture,@"--graceful");
    int fd=((NSPipe*)task.standardOutput).fileHandleForReading.fileDescriptor;
    struct pollfd descriptor={fd,POLLIN,0};char byte=0;
    require(poll(&descriptor,1,3000)==1&&read(fd,&byte,1)==1&&byte=='r',@"owned helper graceful-stop fixture did not become ready");
    [app finishClassicChange:nil];
    require(app.changing&&app.ownedHelperStopRequested&&!profile.clears&&!app.starts,@"profile was cleared before the old helper completed");
    drainTerminalCallback(app);
    require(app.ownedHelperState==QAOwnedHelperExitedClean&&!app.changing&&!app.errors&&profile.clears==1&&app.starts==1,@"one clean owned exit did not release exactly one classic clear");

    app=makeApp();
    profile=(ClassicLifecycleProfile*)app.classicProfiles;
    task=launchOwned(app,fixture,@"--clean");
    waitWithoutMainCallback(task);
    [app finishClassicChange:candidate];
    require(app.changing&&!profile.saves,@"already exited helper was treated as already observed");
    app.terminationPending=YES;
    drainTerminalCallback(app);
    require(app.ownedHelperState==QAOwnedHelperExitedClean&&app.quitContinued&&!app.changing&&!profile.saves&&!app.starts,@"pending quit allowed profile save or a new helper");
    puts("actual NSTask: observed/unobserved nonzero preserved, clean retirement cleared once, pending quit cancelled save");
  }
  return 0;
}
`), 0600); err != nil {
		t.Fatal(err)
	}
	compile := exec.Command("xcrun", "--sdk", "macosx", "clang", "-arch", "arm64",
		"-mmacosx-version-min=12.0", "-fobjc-arc", "-Wno-deprecated-declarations",
		"-framework", "Cocoa", "-framework", "WebKit", "-I", qa,
		source, filepath.Join(qa, "proof_profile.m"), "-o", binary)
	if out, err := compile.CombinedOutput(); err != nil {
		t.Fatalf("compile real launcher lifecycle harness: %v\n%s", err, out)
	}
	if out, err := exec.Command(binary).CombinedOutput(); err != nil {
		t.Fatalf("run real launcher lifecycle harness: %v\n%s", err, out)
	} else {
		t.Logf("%s", out)
	}
}
