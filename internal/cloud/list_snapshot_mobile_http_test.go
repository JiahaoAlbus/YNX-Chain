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
	"testing"
	"time"
)

// A real loopback HTTP server and the checked-in mobile API run in the same
// test. The wallet verifier and account are PUBLIC fixtures, not an issuer.
func TestP04PaginationSnapshotMobileActualHTTP(t *testing.T) {
	if _, err := exec.LookPath("node"); err != nil {
		t.Skip("Node with native TypeScript support is unavailable")
	}
	version, err := exec.Command("node", "--version").Output()
	var major int
	if err != nil || func() bool {
		_, scanErr := fmt.Sscanf(string(version), "v%d", &major)
		return scanErr != nil || major < 24
	}() {
		t.Skip("Node 24 or newer is required for the actual mobile TypeScript source")
	}
	s := testService(t, nil)
	t.Cleanup(func() { _ = s.Close() })
	ctx := context.Background()
	token, _, err := s.CreateSession(ctx, testWalletEnvelope(t, s, "cloud", "PUBLIC_MOBILE_LIST_SNAPSHOT", []string{"files.read", "files.write", "permissions.manage"}))
	if err != nil {
		t.Fatal(err)
	}
	readOnly, _, err := s.CreateSession(ctx, testWalletEnvelope(t, s, "cloud", "PUBLIC_MOBILE_READ_ONLY", []string{"files.read"}))
	if err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 201; i++ {
		if _, err = s.Create(ctx, owner, CreateObjectRequest{Kind: KindFolder, Name: fmt.Sprintf("PUBLIC folder %03d", i)}); err != nil {
			t.Fatal(err)
		}
	}
	handler := NewServerWithLimits(s, ServerLimits{MaxConcurrent: 8, RequestsPerMinute: 1000}).Handler()
	// Only this loopback test handler can inject the original snapshot fault.
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPost && r.URL.Path == "/PUBLIC-test-trigger-unknown" && r.Header.Get("Authorization") == "Bearer "+token {
			s.cfg.stateDirectorySync = func(string) error { return errors.New("PUBLIC injected directory sync failure") }
			_, err := s.Create(r.Context(), owner, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC UNKNOWN", Content: []byte("PUBLIC")})
			if !errors.Is(err, errObjectCommitUnknown) {
				http.Error(w, "PUBLIC fault did not produce UNKNOWN", http.StatusInternalServerError)
				return
			}
			w.WriteHeader(http.StatusNoContent)
			return
		}
		handler.ServeHTTP(w, r)
	}))
	defer srv.Close()
	apiPath, err := filepath.Abs("../../apps/cloud/mobile/src/api.ts")
	if err != nil {
		t.Fatal(err)
	}
	sources := map[string][32]byte{}
	for _, path := range []string{apiPath, "service.go", "server.go", "types.go", "session_view.go", "owned_telemetry.go", "owned_recovery.go", "list_snapshot_test.go", "list_snapshot_mobile_http_test.go"} {
		body, readErr := os.ReadFile(path)
		if readErr != nil {
			t.Fatal(readErr)
		}
		sources[path] = sha256.Sum256(body)
		t.Logf("PUBLIC source %s sha256=%x", filepath.Base(path), sources[path])
	}
	input, err := json.Marshal(map[string]string{"base": srv.URL + "/api/v1", "token": token, "readOnly": readOnly, "apiPath": apiPath})
	if err != nil {
		t.Fatal(err)
	}
	const script = `
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
const {base,token,readOnly,apiPath}=JSON.parse(readFileSync(0,'utf8'));
const {API,ListSnapshotConflict}=await import(pathToFileURL(apiPath));
const api=new API(base,token), before=await api.listSession();
if(!before.snapshot) throw Error('snapshot protocol absent');
const quotaBefore=await api.quotaSession(),quota=await api.quota(),quotaAfter=await api.quotaSession();
if(quota.kind!=='KNOWN'||quota.usedBytes!==0||quota.limitBytes<=0||quotaBefore.account!==before.account||quotaAfter.account!==before.account) throw Error('quota/session integration invalid');
const first=await api.listPage('files','','','',undefined,'begin');
if(first.items.length!==200 || !first.nextCursor || first.nextCursor!==first.items.at(-1).id) throw Error('first page invalid');
const shareID=first.items[0].id,readOnlyAPI=new API(base,readOnly);
for(const kind of ['grants','links']){
 const path='/objects/'+shareID+'/'+kind,items=await api.call(path,{redirect:'error',cache:'no-store'},true,true);
 if(!Array.isArray(items)||items.length!==0)throw Error('normal sharing list invalid');
 let denied=false;try{await readOnlyAPI.call(path,{redirect:'error',cache:'no-store'},true,true)}catch{denied=true}if(!denied)throw Error('read-only session acquired sharing permission');
}
const second=await api.listPage('files',first.nextCursor,'','',undefined,first.snapshot);
if(second.items.length!==1 || second.nextCursor || second.snapshot!==first.snapshot) throw Error('second page invalid');
if(new Set([...first.items,...second.items].map(x=>x.id)).size!==201) throw Error('duplicate or missing object');
await api.mutate(first.items[0].id,'star',{starred:true});
let conflict=false;
try { await api.listPage('files',first.nextCursor,'','',undefined,first.snapshot) } catch(e) { if(e instanceof ListSnapshotConflict) conflict=true; else throw e }
if(!conflict) throw Error('changed listing did not conflict');
const after=await api.listSession();
if(after.account!==before.account || after.product!==before.product || !after.snapshot) throw Error('session changed');
const fault=await fetch(new URL('/PUBLIC-test-trigger-unknown',base),{method:'POST',headers:{Authorization:'Bearer '+token}});
if(fault.status!==204) throw Error('test fault injection failed');
for(const kind of ['grants','links']){let unknown=false;try{await api.call('/objects/'+shareID+'/'+kind,{redirect:'error',cache:'no-store'},true,true)}catch(e){unknown=e instanceof Error&&e.message==='Sharing status unavailable; original outcome UNKNOWN'}if(!unknown)throw Error('mobile sharing outcome not retained as UNKNOWN')}
if((await api.quota()).kind!=='UNKNOWN') throw Error('mobile failed to retain unknown quota');
let sessionUnknown=false;
try { await api.quotaSession() } catch { sessionUnknown=true }
if(!sessionUnknown) throw Error('unknown original session reported definite');
`
	testCtx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
	defer cancel()
	cmd := exec.CommandContext(testCtx, "node", "--input-type=module", "-e", script)
	cmd.Stdin = bytes.NewReader(input)
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("isolated mobile/Cloud HTTP: %v\n%s", err, out)
	}
	for path, expected := range sources {
		body, readErr := os.ReadFile(path)
		if readErr != nil || sha256.Sum256(body) != expected {
			t.Fatalf("source changed during isolated HTTP test: %s: %v", filepath.Base(path), readErr)
		}
	}
}
