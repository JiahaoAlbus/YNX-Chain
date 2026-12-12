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
	"strings"
	"testing"
	"time"
)

type p04LegacyProtocolWriter struct{ http.ResponseWriter }

func (w p04LegacyProtocolWriter) WriteHeader(status int) {
	var kept []string
	for _, protocol := range strings.Fields(w.Header().Get("X-Cloud-Object-Protocols")) {
		if protocol != "list-snapshot-v1" {
			kept = append(kept, protocol)
		}
	}
	if len(kept) == 0 {
		w.Header().Del("X-Cloud-Object-Protocols")
	} else {
		w.Header().Set("X-Cloud-Object-Protocols", strings.Join(kept, " "))
	}
	w.ResponseWriter.WriteHeader(status)
}

// The browser's original loadQuota runs against the actual loopback handler.
// The isolated PUBLIC wallet verifier and fault hook are test fixtures only.
func TestP04WebQuotaActualHTTP(t *testing.T) {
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
	s := testService(t, func(cfg *Config) { cfg.QuotaBytes = 10 })
	defer s.Close()
	ctx := context.Background()
	if _, err = s.Create(ctx, owner, CreateObjectRequest{Product: "docs", Kind: KindDoc, Name: "PUBLIC docs", Content: []byte("123456")}); err != nil {
		t.Fatal(err)
	}
	token, _, err := s.CreateSession(ctx, testWalletEnvelope(t, s, "cloud", "PUBLIC_WEB_QUOTA_HTTP", []string{"files.read"}))
	if err != nil {
		t.Fatal(err)
	}
	handler := NewServer(s).Handler()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPost && r.URL.Path == "/PUBLIC-test-trigger-unknown" && r.Header.Get("Authorization") == "Bearer "+token {
			s.cfg.stateDirectorySync = func(string) error { return errors.New("PUBLIC injected directory sync failure") }
			_, err := s.Create(r.Context(), owner, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC UNKNOWN", Content: []byte("abcd")})
			if !errors.Is(err, errObjectCommitUnknown) {
				http.Error(w, "PUBLIC fault did not produce UNKNOWN", 500)
				return
			}
			w.WriteHeader(http.StatusNoContent)
			return
		}
		handler.ServeHTTP(w, r)
	}))
	defer srv.Close()
	webPath, err := filepath.Abs("../../apps/cloud/web/app.js")
	if err != nil {
		t.Fatal(err)
	}
	sources := map[string][32]byte{}
	for _, path := range []string{webPath, "server.go", "service.go", "web_quota_http_test.go"} {
		body, readErr := os.ReadFile(path)
		if readErr != nil {
			t.Fatal(readErr)
		}
		sources[path] = sha256.Sum256(body)
		t.Logf("PUBLIC source %s sha256=%x", filepath.Base(path), sources[path])
	}
	input, err := json.Marshal(map[string]string{"base": srv.URL, "token": token, "webPath": webPath})
	if err != nil {
		t.Fatal(err)
	}
	const script = `
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const {base,token,webPath}=JSON.parse(readFileSync(0,'utf8'));
const source=readFileSync(webPath,'utf8'),line=source.match(/^async function loadQuota\(.*$/m)?.[0];
if(!line)throw Error('original Web quota function missing');
const nodes=new Map(),$=key=>{if(!nodes.has(key))nodes.set(key,{textContent:''});return nodes.get(key)};
const context={token,account:'PUBLIC'};
const api=async(path,options)=>{const r=await fetch(base+'/api/v1'+path,{headers:{Authorization:'Bearer '+options.token},cache:options.cache,redirect:options.redirect});const body=await r.json();if(!r.ok){const e=Error(body.error||'request failed');e.status=r.status;e.body=body;throw e}return body};
const load=vm.runInNewContext('('+line+')',{api,$,bytes:n=>n+' B',workspaceContext:()=>context,workspaceCurrent:()=>true,Number,Error});
await load();
if($('#quota-used').textContent!=='0 B'||$('#quota-limit').textContent!=='10 B'||$('#quota-status').textContent!=='')throw Error('actual product quota display invalid');
const f=await fetch(base+'/PUBLIC-test-trigger-unknown',{method:'POST',headers:{Authorization:'Bearer '+token}});
if(f.status!==204)throw Error('test fault unavailable');
let threw=false;try{await load()}catch{threw=true}
if(!threw||$('#quota-used').textContent!=='—'||$('#quota-limit').textContent!=='—'||!$('#quota-status').textContent.includes('UNKNOWN'))throw Error('actual UNKNOWN display invalid');
`
	testCtx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
	defer cancel()
	cmd := exec.CommandContext(testCtx, "node", "--input-type=module", "-e", script)
	cmd.Stdin = bytes.NewReader(input)
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("isolated Web/Cloud HTTP: %v\n%s", err, out)
	}
	for path, expected := range sources {
		body, readErr := os.ReadFile(path)
		if readErr != nil || sha256.Sum256(body) != expected {
			t.Fatalf("source changed during isolated HTTP test: %s: %v", filepath.Base(path), readErr)
		}
	}
}

func TestP04WebLivePaginationDuplicateActualHTTP(t *testing.T) {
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
	s := testService(t, nil)
	defer s.Close()
	ctx := context.Background()
	token, _, err := s.CreateSession(ctx, testWalletEnvelope(t, s, "cloud", "PUBLIC_WEB_LIVE_LIST", []string{"files.read", "files.write"}))
	if err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"PUBLIC old", "PUBLIC middle", "PUBLIC new"} {
		if _, err = s.Create(ctx, owner, CreateObjectRequest{Kind: KindFolder, Name: name}); err != nil {
			t.Fatal(err)
		}
	}
	srv := httptest.NewServer(NewServer(s).Handler())
	defer srv.Close()
	webPath, err := filepath.Abs("../../apps/cloud/web/app.js")
	if err != nil {
		t.Fatal(err)
	}
	sources := map[string][32]byte{}
	for _, path := range []string{webPath, "server.go", "service.go", "web_quota_http_test.go"} {
		body, readErr := os.ReadFile(path)
		if readErr != nil {
			t.Fatal(readErr)
		}
		sources[path] = sha256.Sum256(body)
		t.Logf("PUBLIC source %s sha256=%x", filepath.Base(path), sources[path])
	}
	input, err := json.Marshal(map[string]string{"base": srv.URL, "token": token, "webPath": webPath})
	if err != nil {
		t.Fatal(err)
	}
	const script = `
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const {base,token,webPath}=JSON.parse(readFileSync(0,'utf8'));
const line=readFileSync(webPath,'utf8').match(/^async function loadMore\(\).*$/m)?.[0];
if(!line)throw Error('original Web loadMore missing');
const api=async(path,options={})=>{const r=await fetch(base+'/api/v1'+path,{method:options.method||'GET',headers:{Authorization:'Bearer '+token,...(options.body?{'Content-Type':'application/json'}:{})},body:options.body});const body=await r.json();if(!r.ok)throw Error(body.error||'request failed');return body};
const first=await api('/objects?limit=2');
if(first.items.length!==2||!first.nextCursor)throw Error('first page unavailable');
await api('/objects/'+first.nextCursor+'/star',{method:'POST',body:JSON.stringify({starred:true})});
const context={token,account:'PUBLIC'},state={view:'files',parentId:'',objects:first.items,selected:new Set([first.items[0].id]),current:first.items[0]},nodes=new Map(),messages=[];
const $=key=>{if(!nodes.has(key))nodes.set(key,{value:'',disabled:false,hidden:false});return nodes.get(key)};
const page={context,generation:1,scope:{view:'files',parentId:'',query:''},cursor:first.nextCursor,query:'limit=2'};
const make=vm.runInNewContext('(function(state,$,api,workspaceCurrent,render,status,initial){let workspacePage=initial,workspaceLoadGeneration=1;return ('+line+')})',{URLSearchParams,Object,Error,Set});
const load=make(state,$,api,()=>true,()=>{},(message,error)=>messages.push({message,error}),page);
await load();
if(state.objects.length!==0||state.selected.size!==0||state.current!==null||!$('#load-more').hidden||!messages.at(-1)?.error||!/refresh/i.test(messages.at(-1).message))throw Error('actual duplicate page was not discarded');
`
	testCtx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
	defer cancel()
	cmd := exec.CommandContext(testCtx, "node", "--input-type=module", "-e", script)
	cmd.Stdin = bytes.NewReader(input)
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("isolated Web pagination HTTP: %v\n%s", err, out)
	}
	for path, expected := range sources {
		body, readErr := os.ReadFile(path)
		if readErr != nil || sha256.Sum256(body) != expected {
			t.Fatalf("source changed during isolated HTTP test: %s: %v", filepath.Base(path), readErr)
		}
	}
}

func TestP04WebSnapshotActualHTTP(t *testing.T) {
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
	s := testService(t, nil)
	defer s.Close()
	ctx := context.Background()
	token, _, err := s.CreateSession(ctx, testWalletEnvelope(t, s, "cloud", "PUBLIC_WEB_SNAPSHOT", []string{"files.read", "files.write"}))
	if err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"PUBLIC old", "PUBLIC middle", "PUBLIC new"} {
		if _, err = s.Create(ctx, owner, CreateObjectRequest{Kind: KindFolder, Name: name}); err != nil {
			t.Fatal(err)
		}
	}
	handler := NewServer(s).Handler()
	srv := httptest.NewServer(handler)
	defer srv.Close()
	legacy := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { handler.ServeHTTP(p04LegacyProtocolWriter{w}, r) }))
	defer legacy.Close()
	webPath, err := filepath.Abs("../../apps/cloud/web/app.js")
	if err != nil {
		t.Fatal(err)
	}
	sources := map[string][32]byte{}
	for _, path := range []string{webPath, "server.go", "service.go", "web_quota_http_test.go"} {
		body, readErr := os.ReadFile(path)
		if readErr != nil {
			t.Fatal(readErr)
		}
		sources[path] = sha256.Sum256(body)
		t.Logf("PUBLIC source %s sha256=%x", filepath.Base(path), sources[path])
	}
	input, err := json.Marshal(map[string]string{"base": srv.URL, "legacyBase": legacy.URL, "token": token, "webPath": webPath, "account": owner})
	if err != nil {
		t.Fatal(err)
	}
	const script = `
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const {base,legacyBase,token,webPath,account}=JSON.parse(readFileSync(0,'utf8'));
const source=readFileSync(webPath,'utf8'),api=source.match(/^async function api\(.*$/m)?.[0],discover=source.match(/^async function discoverListSnapshot\(.*$/m)?.[0],load=source.match(/^async function load\(\).*$/m)?.[0],more=source.match(/^async function loadMore\(\).*$/m)?.[0];
if(!api||!discover||!load||!more)throw Error('original Web functions unavailable');
const context={token,account,epoch:1},state={token,account,view:'files',parentId:'',objects:[],selected:new Set(),current:null},nodes=new Map(),messages=[];
const $=key=>{if(!nodes.has(key))nodes.set(key,{value:'',disabled:false,hidden:false});return nodes.get(key)};
let activeOrigin=base;const browserFetch=(input,options)=>fetch(new URL(input,activeOrigin),options);
const sandbox=vm.createContext({state,apiBase:'/api/v1',location:{origin:base},fetch:browserFetch,FormData,URL,URLSearchParams,Set,Number,Date,Math,Error,Object,$,workspaceContext:()=>context,workspaceCurrent:()=>true,render:()=>{},renderAudit:()=>{},loadQuota:async()=>{},status:(message,error)=>messages.push({message,error})});
vm.runInContext('let workspacePage=null,workspaceLoadGeneration=0;'+api+'\n'+discover+'\n'+load+'\n'+more+';globalThis.setPage=p=>workspacePage=p;globalThis.getGeneration=()=>workspaceLoadGeneration',sandbox);
if(!await sandbox.discoverListSnapshot(context,()=>true))throw Error('actual session did not advertise snapshot');
await sandbox.load();if(state.objects.length!==3||!/Snapshot listing/.test(messages.at(-1)?.message||''))throw Error('actual snapshot initial load invalid');
activeOrigin=legacyBase;sandbox.location.origin=legacyBase;
await sandbox.load();if(state.objects.length!==3||!/Live listing/.test(messages.at(-1)?.message||''))throw Error('legacy session fallback invalid');
activeOrigin=base;sandbox.location.origin=base;
const first=await sandbox.api('/objects?limit=2&snapshot=begin',{token,completeJSON:true,cache:'no-store',redirect:'error'});
if(first.items.length!==2||!first.nextCursor||!/^v1_[0-9a-f]{64}$/.test(first.snapshot))throw Error('first snapshot page invalid');
const page=()=>({context,generation:sandbox.getGeneration(),scope:{view:'files',parentId:'',query:''},cursor:first.nextCursor,query:'limit=2&snapshot=begin',snapshot:first.snapshot});
sandbox.setPage(page());state.objects=[...first.items];
await sandbox.loadMore();if(state.objects.length!==3||!$('#load-more').hidden)throw Error('normal actual snapshot page invalid');
await sandbox.api('/objects/'+first.nextCursor+'/star',{token,method:'POST',body:JSON.stringify({starred:true})});
state.objects=[...first.items];state.selected=new Set([first.items[0].id]);state.current=first.items[0];$('#load-more').hidden=false;sandbox.setPage(page());
await sandbox.loadMore();
if(state.objects.length!==0||state.selected.size!==0||state.current!==null||!$('#load-more').hidden||!messages.at(-1)?.error||!/refresh/i.test(messages.at(-1).message))throw Error('actual snapshot conflict did not discard partial list');
`
	testCtx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
	defer cancel()
	cmd := exec.CommandContext(testCtx, "node", "--input-type=module", "-e", script)
	cmd.Stdin = bytes.NewReader(input)
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("isolated Web snapshot HTTP: %v\n%s", err, out)
	}
	for path, expected := range sources {
		body, readErr := os.ReadFile(path)
		if readErr != nil || sha256.Sum256(body) != expected {
			t.Fatalf("source changed during isolated HTTP test: %s: %v", filepath.Base(path), readErr)
		}
	}
}
