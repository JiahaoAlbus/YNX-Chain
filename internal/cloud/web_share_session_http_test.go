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

// The PUBLIC accounts and DOM are fixtures; sharing reads use the original handler and UI functions.
func TestP04WebShareSessionSwitchActualHTTP(t *testing.T) {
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
	b, err := s.Create(ctx, viewer, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC B", Content: []byte("PUBLIC")})
	if err != nil {
		t.Fatal(err)
	}
	if _, err = s.Grant(owner, a.ID, viewer, "viewer", nil); err != nil {
		t.Fatal(err)
	}
	tokenA, _, err := s.CreateSession(ctx, testWalletEnvelope(t, s, "cloud", "PUBLIC_SHARE_SESSION_A", []string{"permissions.manage"}))
	if err != nil {
		t.Fatal(err)
	}
	env := testWalletEnvelope(t, s, "cloud", "PUBLIC_SHARE_SESSION_B", []string{"permissions.manage"})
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
		if r.Method == http.MethodGet && r.URL.Path == "/api/v1/objects/"+a.ID+"/grants" && armed.CompareAndSwap(true, false) {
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
	input, err := json.Marshal(map[string]string{"base": srv.URL, "web": web, "tokenA": tokenA, "tokenB": tokenB, "accountA": owner, "accountB": viewer, "objectA": a.ID, "objectB": b.ID})
	if err != nil {
		t.Fatal(err)
	}
	const script = `
import {readFileSync} from 'node:fs';import vm from 'node:vm';const {base,web,tokenA,tokenB,accountA,accountB,objectA,objectB}=JSON.parse(readFileSync(0,'utf8'));const source=readFileSync(web,'utf8');
const line=name=>{const found=source.match(new RegExp('^(?:async )?function '+name+'\\(.*$','m'))?.[0];if(!found)throw Error('missing '+name);return found};
class Node {constructor(){this.children=[];this._text='';this.value='';this.open=false;this.hidden=false;this.dataset={}}set textContent(v){this._text=v;this.children=[]}get textContent(){return this._text}append(...v){this.children.push(...v)}replaceChildren(...v){this.children=v;this._text=''}showModal(){this.open=true}close(){this.open=false}}
const nodes=new Map(),$=k=>{if(!nodes.has(k))nodes.set(k,new Node());return nodes.get(k)},document={createElement:()=>new Node(),createTextNode:text=>({textContent:text})};
const state={token:tokenA,account:accountA,current:{id:objectA},objects:[],selected:new Set(),folderPath:[]};
const api=async(path,options)=>{const r=await fetch(base+'/api/v1'+path,{headers:{Authorization:'Bearer '+options.token},method:options.method||'GET'});const body=await r.json();if(!r.ok)throw Error('HTTP '+r.status);return body};
const sandbox=vm.createContext({state,$,document,api,render:()=>{},status:()=>{},Date,Set,JSON,Error});vm.runInContext('let workspaceEpoch=0,workspacePage=null,shareLoadGeneration=0;const pendingRevocations=new Set();'+['workspaceContext','workspaceCurrent','clearWorkspace','showShare'].map(line).join('\n'),sandbox);
await sandbox.showShare();if($('#grant-list').children.length!==1)throw Error('normal A share listing missing');
state.token='PUBLIC_INVALID';await sandbox.showShare();if($('#grant-list').children.length||!$('#grant-list').textContent.includes('401'))throw Error('failed sharing read retained controls');
state.token=tokenA;await sandbox.showShare();await fetch(base+'/PUBLIC-arm');const pending=sandbox.showShare();await fetch(base+'/PUBLIC-wait');$('#access-original-receipt').value='PUBLIC private selection';$('#access-original-result').textContent='PUBLIC old result';sandbox.clearWorkspace();state.token=tokenB;state.account=accountB;state.current={id:objectB};if($('#share-dialog').open||$('#grant-list').textContent||$('#grant-list').children.length||$('#access-original-receipt').value||$('#access-original-result').textContent)throw Error('old session share data retained');await fetch(base+'/PUBLIC-release');await pending;if($('#share-dialog').open||$('#grant-list').children.length)throw Error('late old session share data returned');await sandbox.showShare();if(!$('#share-dialog').open||$('#grant-list').children.length!==1||$('#grant-list').children[0].textContent!=='No additional grants or links.')throw Error('normal B empty share listing missing');
`
	testCtx, cancel := context.WithTimeout(ctx, 45*time.Second)
	defer cancel()
	cmd := exec.CommandContext(testCtx, "node", "--input-type=module", "-e", script)
	cmd.Stdin = bytes.NewReader(input)
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("PUBLIC Web sharing HTTP: %v\n%s", err, out)
	}
}
