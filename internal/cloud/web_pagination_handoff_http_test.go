package cloud

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os/exec"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"
)

// Uses original Web functions and Cloud handler with PUBLIC accounts. The proxy
// caps each requested page at two items to exercise pagination with small fixtures.
func TestP04WebPaginationHandoffActualHTTP(t *testing.T) {
	if _, err := exec.LookPath("node"); err != nil {
		t.Skip("Node unavailable")
	}
	s := testService(t, nil)
	defer s.Close()
	ctx := context.Background()
	for _, account := range []string{owner, viewer} {
		for i := 0; i < 4; i++ {
			if _, err := s.Create(ctx, account, CreateObjectRequest{Kind: KindFolder, Name: "PUBLIC pagination"}); err != nil {
				t.Fatal(err)
			}
		}
	}
	tokenA, _, err := s.CreateSession(ctx, testWalletEnvelope(t, s, "cloud", "PUBLIC_PAGINATION_A", []string{"files.read"}))
	if err != nil {
		t.Fatal(err)
	}
	env := testWalletEnvelope(t, s, "cloud", "PUBLIC_PAGINATION_B", []string{"files.read"})
	env.WalletApproval.Account = viewer
	tokenB, _, err := s.CreateSession(ctx, env)
	if err != nil {
		t.Fatal(err)
	}
	entered, release := make(chan struct{}, 2), make(chan struct{}, 2)
	var gates atomic.Int32
	handler := NewServer(s).Handler()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/PUBLIC-arm":
			gates.Store(2)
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
		if r.URL.Path == "/api/v1/objects" {
			q := r.URL.Query()
			q.Set("limit", "2")
			r.URL.RawQuery = q.Encode()
			if q.Get("cursor") != "" && gates.Load() > 0 && gates.Add(-1) >= 0 {
				entered <- struct{}{}
				select {
				case <-release:
				case <-r.Context().Done():
					return
				}
			}
		}
		handler.ServeHTTP(w, r)
	}))
	defer srv.Close()
	web, err := filepath.Abs("../../apps/cloud/web/app.js")
	if err != nil {
		t.Fatal(err)
	}
	input, err := json.Marshal(map[string]string{"base": srv.URL, "web": web, "tokenA": tokenA, "tokenB": tokenB, "accountA": owner, "accountB": viewer})
	if err != nil {
		t.Fatal(err)
	}
	const script = `
import {readFileSync} from 'node:fs';import vm from 'node:vm';const {base,web,tokenA,tokenB,accountA,accountB}=JSON.parse(readFileSync(0,'utf8'));const source=readFileSync(web,'utf8');
const line=name=>{const f=source.match(new RegExp('^(?:async )?function '+name+'\\(.*$','m'))?.[0];if(!f)throw Error('missing '+name);return f};
class Node{constructor(){this.value='';this.textContent='';this.hidden=false;this.disabled=false;this.open=false;this.dataset={};this.classList={toggle(){}}}close(){this.open=false}}
const nodes=new Map(),$=key=>{if(!nodes.has(key))nodes.set(key,new Node());return nodes.get(key)};const state={token:tokenA,account:accountA,view:'files',parentId:'',objects:[],selected:new Set(),current:null,folderPath:[]};let lastStatus='';
const sandbox=vm.createContext({state,$,location:{origin:base},apiBase:'/api/v1',fetch:(url,options)=>fetch(new URL(url,base),options),FormData,URL,URLSearchParams,Date,Set,JSON,Error,Object,render:()=>{},loadQuota:async()=>{},status:message=>lastStatus=message});
vm.runInContext('let workspaceEpoch=0,workspacePage=null,workspaceLoadGeneration=0;'+['workspaceContext','workspaceCurrent','clearWorkspace','api','discoverListSnapshot','load','loadMore'].map(line).join('\n'),sandbox);
await sandbox.load();if(state.objects.length!==2||$('#load-more').hidden)throw Error('initial page missing');await fetch(base+'/PUBLIC-arm');const old=sandbox.loadMore();await fetch(base+'/PUBLIC-wait');await sandbox.load();if($('#load-more').disabled||$('#load-more').hidden)throw Error('new page inherited old disabled state');const current=sandbox.loadMore();await fetch(base+'/PUBLIC-wait');if(!$('#load-more').disabled)throw Error('current request was not locked');await fetch(base+'/PUBLIC-release');await old;if(!$('#load-more').disabled)throw Error('old response unlocked new request');await fetch(base+'/PUBLIC-release');await current;if($('#load-more').disabled||state.objects.length!==4)throw Error('current page failed');
state.token='PUBLIC_INVALID';await sandbox.load();if(state.token!==''||!lastStatus)throw Error('invalid session did not fail closed');state.token=tokenA;state.account=accountA;await sandbox.load();await fetch(base+'/PUBLIC-arm');const beforeSwitch=sandbox.loadMore();await fetch(base+'/PUBLIC-wait');sandbox.clearWorkspace();state.token=tokenB;state.account=accountB;await sandbox.load();const ids=state.objects.map(x=>x.id).join(',');await fetch(base+'/PUBLIC-release');await beforeSwitch;if(state.account!==accountB||state.objects.map(x=>x.id).join(',')!==ids||$('#load-more').disabled)throw Error('old session affected new page');
`
	testCtx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
	defer cancel()
	cmd := exec.CommandContext(testCtx, "node", "--input-type=module", "-e", script)
	cmd.Stdin = bytes.NewReader(input)
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("PUBLIC pagination HTTP: %v\n%s", err, out)
	}
}
