package cloud

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os/exec"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"
)

// Original HTTP and Web view handlers; PUBLIC identities and DOM are fixtures.
func TestP04WebAuditClearsFileSelectionActualHTTP(t *testing.T) {
	if _, err := exec.LookPath("node"); err != nil {
		t.Skip("Node unavailable")
	}
	s := testService(t, nil)
	defer s.Close()
	ctx := context.Background()
	a, err := s.Create(ctx, owner, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC A", Content: []byte("PUBLIC")})
	if err != nil {
		t.Fatal(err)
	}
	if _, err = s.Create(ctx, viewer, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC B", Content: []byte("PUBLIC")}); err != nil {
		t.Fatal(err)
	}
	tokenA, _, err := s.CreateSession(ctx, testWalletEnvelope(t, s, "cloud", "PUBLIC_AUDIT_VIEW_A", []string{"audit.read", "files.read"}))
	if err != nil {
		t.Fatal(err)
	}
	tokenNoAudit, _, err := s.CreateSession(ctx, testWalletEnvelope(t, s, "cloud", "PUBLIC_AUDIT_VIEW_DENIED", []string{"files.read"}))
	if err != nil {
		t.Fatal(err)
	}
	env := testWalletEnvelope(t, s, "cloud", "PUBLIC_AUDIT_VIEW_B", []string{"audit.read", "files.read"})
	env.WalletApproval.Account = viewer
	tokenB, _, err := s.CreateSession(ctx, env)
	if err != nil {
		t.Fatal(err)
	}
	entered, release := make(chan struct{}, 1), make(chan struct{}, 1)
	var armed atomic.Bool
	handler := NewServer(s).Handler()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/PUBLIC-arm":
			armed.Store(true)
			w.WriteHeader(204)
			return
		case "/PUBLIC-wait":
			select {
			case <-entered:
				w.WriteHeader(204)
			case <-r.Context().Done():
			}
			return
		case "/PUBLIC-release":
			release <- struct{}{}
			w.WriteHeader(204)
			return
		}
		if r.Method == http.MethodGet && r.URL.Path == "/api/v1/audit" && armed.CompareAndSwap(true, false) {
			rr := httptest.NewRecorder()
			handler.ServeHTTP(rr, r)
			entered <- struct{}{}
			select {
			case <-release:
			case <-r.Context().Done():
				return
			}
			for k, v := range rr.Header() {
				for _, item := range v {
					w.Header().Add(k, item)
				}
			}
			w.WriteHeader(rr.Code)
			_, _ = io.Copy(w, rr.Body)
			return
		}
		handler.ServeHTTP(w, r)
	}))
	defer srv.Close()
	web, err := filepath.Abs("../../apps/cloud/web/app.js")
	if err != nil {
		t.Fatal(err)
	}
	input, err := json.Marshal(map[string]any{"base": srv.URL, "web": web, "tokenA": tokenA, "tokenNoAudit": tokenNoAudit, "tokenB": tokenB, "accountA": owner, "accountB": viewer, "object": a})
	if err != nil {
		t.Fatal(err)
	}
	const script = `
import {readFileSync} from 'node:fs';import vm from 'node:vm';const {base,web,tokenA,tokenNoAudit,tokenB,accountA,accountB,object}=JSON.parse(readFileSync(0,'utf8'));const source=readFileSync(web,'utf8'),line=name=>{const f=source.match(new RegExp('^(?:async )?function '+name+'\\(.*$','m'))?.[0];if(!f)throw Error('missing '+name);return f};
class Node{constructor(){this.value='';this.textContent='';this.hidden=false;this.disabled=false;this.open=false;this.dataset={};this.children=[];this.classList={toggle(){}}}close(){this.open=false}replaceChildren(...items){this.children=items}append(...items){this.children.push(...items)}setAttribute(){}addEventListener(){}}
const nodes=new Map(),$=k=>{if(!nodes.has(k))nodes.set(k,new Node());return nodes.get(k)},document={createElement:()=>new Node()},state={token:tokenA,account:accountA,view:'audit',parentId:'',objects:[object],selected:new Set([object.id]),current:object,folderPath:[]};let lastStatus='';$('#details').hidden=false;
const sandbox=vm.createContext({state,$,document,location:{origin:base},apiBase:'/api/v1',fetch:(u,o)=>fetch(new URL(u,base),o),FormData,URL,URLSearchParams,Date,Set,JSON,Error,Object,bytes:n=>String(n),loadQuota:async()=>{},updateAIContext:()=>{},status:m=>lastStatus=m});
vm.runInContext('let workspaceEpoch=0,workspacePage=null,workspaceLoadGeneration=0;'+['workspaceContext','workspaceCurrent','clearWorkspace','api','render','renderAudit','load'].map(line).join('\n'),sandbox);
await sandbox.load();if(state.current!==null||state.selected.size||state.objects.length||!$('#details').hidden||!lastStatus.includes('audit events')||!$('#files').children.length)throw Error('normal audit retained file selection or failed');
state.token=tokenNoAudit;state.current=object;state.objects=[object];state.selected.add(object.id);$('#details').hidden=false;await sandbox.load();if(state.current!==null||state.selected.size||state.objects.length||!$('#details').hidden||!lastStatus)throw Error('denied audit retained file selection');
state.token=tokenA;state.current=object;state.objects=[object];state.selected.add(object.id);$('#details').hidden=false;await fetch(base+'/PUBLIC-arm');const old=sandbox.load();await fetch(base+'/PUBLIC-wait');if(state.current!==null||!$('#details').hidden)throw Error('pending audit retained file selection');sandbox.clearWorkspace();state.token=tokenB;state.account=accountB;state.view='audit';await sandbox.load();const rows=$('#files').children;await fetch(base+'/PUBLIC-release');await old;if(state.account!==accountB||$('#files').children!==rows||state.current!==null)throw Error('old audit replaced new session');
`
	testCtx, cancel := context.WithTimeout(ctx, 45*time.Second)
	defer cancel()
	cmd := exec.CommandContext(testCtx, "node", "--input-type=module", "-e", script)
	cmd.Stdin = bytes.NewReader(input)
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("PUBLIC audit view HTTP: %v\n%s", err, out)
	}
}
