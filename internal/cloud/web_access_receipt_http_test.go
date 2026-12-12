package cloud

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"sync"
	"testing"
	"time"
)

// The Web is supplied a PUBLIC copy of an existing original receipt. It has
// no creation holder and is allowed only authenticated read requests.
func TestP04WebAccessReceiptObservationColdActualHTTP(t *testing.T) {
	if _, err := exec.LookPath("node"); err != nil {
		t.Skip("Node unavailable")
	}
	version, err := exec.Command("node", "--version").Output()
	var major int
	if err != nil {
		t.Skip("Node version unavailable")
	}
	if _, err = fmt.Sscanf(string(version), "v%d", &major); err != nil || major < 24 {
		t.Skip("Node 24 or newer required")
	}
	cfg := p04PrivateHostConfig(t)
	cfg.Cloud.WalletVerifier = acceptWallet{}
	h, err := OpenOriginalPrivateHost(context.Background(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		if h != nil {
			p04ClosePrivateHost(t, h)
		}
	}()
	s, _ := h.Service()
	obj, err := s.Create(context.Background(), owner, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC receipt", Content: []byte("PUBLIC")})
	if err != nil {
		t.Fatal(err)
	}
	token, _, err := s.CreateSession(context.Background(), testWalletEnvelope(t, s, "cloud", "PUBLIC_WEB_ACCESS_RECEIPT", []string{"permissions.manage"}))
	if err != nil {
		t.Fatal(err)
	}
	requestID := "PUBLIC_web_access_receipt_original"
	s.cfg.stateDirectorySync = func(string) error { return errors.New("PUBLIC injected directory sync failure") }
	_, err = s.SetShareAccessOnce(context.Background(), owner, obj.ID, viewer, true, 1, requestID)
	if !errors.Is(err, errObjectCommitUnknown) {
		t.Fatalf("original outcome: %v", err)
	}
	server, _ := h.Server()
	var mu sync.RWMutex
	var handler http.Handler = server.Handler()
	unexpected := false
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			mu.Lock()
			unexpected = true
			mu.Unlock()
			http.Error(w, "read only", http.StatusMethodNotAllowed)
			return
		}
		mu.RLock()
		current := handler
		mu.RUnlock()
		current.ServeHTTP(w, r)
	}))
	defer srv.Close()
	webPath, err := filepath.Abs("../../apps/cloud/web/app.js")
	if err != nil {
		t.Fatal(err)
	}
	modulePath, err := filepath.Abs("../../apps/cloud/web/access-original-observation.js")
	if err != nil {
		t.Fatal(err)
	}
	sources := map[string][32]byte{}
	for _, path := range []string{webPath, modulePath, "server.go", "service.go", "object_operations.go", "web_access_receipt_http_test.go"} {
		body, readErr := os.ReadFile(path)
		if readErr != nil {
			t.Fatal(readErr)
		}
		sources[path] = sha256.Sum256(body)
		t.Logf("PUBLIC source %s sha256=%x", filepath.Base(path), sources[path])
	}
	selection := ObjectMutationSelection{Action: "access", ObjectID: obj.ID, ExpectedRevision: "1", TargetSHA256: objectAccessTargetBinding(viewer)}
	allow := true
	selection.Allow = &allow
	receipt := map[string]any{"schemaVersion": 1, "kind": "object-access-mutation", "endpoint": srv.URL + "/api/v1", "account": owner, "product": "cloud", "selection": selection, "resultVersion": obj.Version, "requestID": requestID, "state": "UNKNOWN"}
	if obj.Binding != nil {
		receipt["resultBinding"] = obj.Binding
	}
	const script = `
import {readFileSync} from 'node:fs';import {pathToFileURL} from 'node:url';import vm from 'node:vm';
const {base,token,account,object,webPath,modulePath,receipt,want}=JSON.parse(readFileSync(0,'utf8'));
const {observeOriginalAccessReceipt}=await import(pathToFileURL(modulePath));
const line=readFileSync(webPath,'utf8').match(/^async function checkOriginalAccessReceipt\(.*$/m)?.[0];if(!line)throw Error('original Web receipt handler missing');
const selected={id:object},state={current:selected},context={token,account},dialog={open:true},file={size:JSON.stringify(receipt).length,text:async()=>JSON.stringify(receipt)},input={files:[file]},result={textContent:''};
const $=key=>({'#share-dialog':dialog,'#access-original-receipt':input,'#access-original-result':result})[key];
const make=vm.runInNewContext('(function(state,workspaceContext,workspaceCurrent,$,URL,location,apiBase,observeOriginalAccessReceipt){let shareLoadGeneration=1,accessObservationGeneration=0;return ('+line+')})',{URL});
const run=make(state,()=>context,()=>true,$,URL,{origin:base},'/api/v1',observeOriginalAccessReceipt);
await run();if(!result.textContent.includes(want)||!(/UNKNOWN/.test(want)||/Current access is not asserted/.test(result.textContent)))throw Error('receipt UI outcome differs');
`
	run := func(want string) {
		t.Helper()
		payload, e := json.Marshal(map[string]any{"base": srv.URL, "token": token, "account": owner, "object": obj.ID, "webPath": webPath, "modulePath": modulePath, "receipt": receipt, "want": want})
		if e != nil {
			t.Fatal(e)
		}
		testCtx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancel()
		cmd := exec.CommandContext(testCtx, "node", "--input-type=module", "-e", script)
		cmd.Stdin = bytes.NewReader(payload)
		out, e := cmd.CombinedOutput()
		if e != nil {
			t.Fatalf("isolated receipt observation: %v\n%s", e, out)
		}
	}
	run("UNKNOWN")
	p04ClosePrivateHost(t, h)
	h, err = OpenOriginalPrivateHost(context.Background(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	s, _ = h.Service()
	server, _ = h.Server()
	mu.Lock()
	handler = server.Handler()
	mu.Unlock()
	run("UNKNOWN")
	observed, err := s.ReconcileObjectCommit(context.Background())
	if err != nil || observed.Action != "permission.set" || observed.Outcome != "COMMITTED" {
		t.Fatalf("same original reconciliation: %#v %v", observed, err)
	}
	run("COMMITTED")
	mu.RLock()
	bad := unexpected
	mu.RUnlock()
	if bad {
		t.Fatal("Web attempted a mutation")
	}
	for path, expected := range sources {
		body, e := os.ReadFile(path)
		if e != nil || sha256.Sum256(body) != expected {
			t.Fatalf("source changed during isolated test: %s: %v", filepath.Base(path), e)
		}
	}
}
