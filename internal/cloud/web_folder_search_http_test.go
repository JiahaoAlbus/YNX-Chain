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

// PUBLIC fixture, original Cloud HTTP and Web navigation; the DOM is simulated.
func TestP04WebFolderSearchActualHTTP(t *testing.T) {
	if _, err := exec.LookPath("node"); err != nil {
		t.Skip("Node unavailable")
	}
	s := testService(t, nil)
	defer s.Close()
	ctx := context.Background()
	folder, err := s.Create(ctx, owner, CreateObjectRequest{Kind: KindFolder, Name: "PUBLIC project"})
	if err != nil {
		t.Fatal(err)
	}
	child, err := s.Create(ctx, owner, CreateObjectRequest{Kind: KindFile, ParentID: folder.ID, Name: "readme.txt", MIME: "text/plain", Content: []byte("PUBLIC")})
	if err != nil {
		t.Fatal(err)
	}
	other, err := s.Create(ctx, viewer, CreateObjectRequest{Kind: KindFolder, Name: "PUBLIC other"})
	if err != nil {
		t.Fatal(err)
	}
	tokenA, _, err := s.CreateSession(ctx, testWalletEnvelope(t, s, "cloud", "PUBLIC_FOLDER_SEARCH_A", []string{"files.read"}))
	if err != nil {
		t.Fatal(err)
	}
	env := testWalletEnvelope(t, s, "cloud", "PUBLIC_FOLDER_SEARCH_B", []string{"files.read"})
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
		if r.Method == http.MethodGet && r.URL.Path == "/api/v1/objects" && r.URL.Query().Get("parentId") == folder.ID && armed.CompareAndSwap(true, false) {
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
	input, err := json.Marshal(map[string]string{"base": srv.URL, "web": web, "tokenA": tokenA, "tokenB": tokenB, "accountA": owner, "accountB": viewer, "folder": folder.ID, "child": child.ID, "other": other.ID})
	if err != nil {
		t.Fatal(err)
	}
	const script = `
import {readFileSync} from 'node:fs';import vm from 'node:vm';const {base,web,tokenA,tokenB,accountA,accountB,folder,child,other}=JSON.parse(readFileSync(0,'utf8'));const source=readFileSync(web,'utf8');const line=name=>{const f=source.match(new RegExp('^(?:async )?function '+name+'\\(.*$','m'))?.[0];if(!f)throw Error('missing '+name);return f};
class Node{constructor(){this.value='';this.textContent='';this.hidden=false;this.disabled=false;this.open=false;this.dataset={};this.classList={toggle(){}}}close(){this.open=false}}
const nodes=new Map(),$=k=>{if(!nodes.has(k))nodes.set(k,new Node());return nodes.get(k)},state={token:tokenA,account:accountA,view:'files',parentId:'',objects:[],selected:new Set(),current:null,folderPath:[]};let lastStatus='';
const sandbox=vm.createContext({state,$,$$:()=>[],location:{origin:base},apiBase:'/api/v1',fetch:(u,o)=>fetch(new URL(u,base),o),FormData,URL,URLSearchParams,Date,Set,JSON,Error,Object,render:()=>{},loadQuota:async()=>{},status:m=>lastStatus=m});
vm.runInContext('let workspaceEpoch=0,workspacePage=null,workspaceLoadGeneration=0;'+['workspaceContext','workspaceCurrent','clearWorkspace','api','discoverListSnapshot','load','enterFolder','leaveFolder'].map(line).join('\n')+'\nconst originalLoad=load;load=()=>globalThis.pendingLoad=originalLoad();',sandbox);
$('#search').value='PUBLIC project';await sandbox.load();if(state.objects.length!==1||state.objects[0].id!==folder)throw Error('original folder search failed');sandbox.enterFolder(state.objects[0]);await sandbox.pendingLoad;if($('#search').value!==''||state.objects.length!==1||state.objects[0].id!==child)throw Error('search prevented child browsing');sandbox.leaveFolder();await sandbox.pendingLoad;if($('#search').value!=='PUBLIC project'||state.objects.length!==1||state.objects[0].id!==folder)throw Error('parent search was not restored');
state.token='PUBLIC_INVALID';sandbox.enterFolder(state.objects[0]);await sandbox.pendingLoad;if(state.token!==''||!lastStatus||state.objects.length)throw Error('invalid session did not fail closed');
state.token=tokenA;state.account=accountA;$('#search').value='PUBLIC project';await sandbox.load();await fetch(base+'/PUBLIC-arm');sandbox.enterFolder(state.objects[0]);const old=sandbox.pendingLoad;await fetch(base+'/PUBLIC-wait');$('#search').value='PUBLIC project';sandbox.clearWorkspace();if($('#search').value!=='')throw Error('old account search remained');state.token=tokenB;state.account=accountB;await sandbox.load();if(state.objects.length!==1||state.objects[0].id!==other)throw Error('new session folder missing');await fetch(base+'/PUBLIC-release');await old;if(state.objects.length!==1||state.objects[0].id!==other||state.account!==accountB)throw Error('late old folder replaced new session');
`
	testCtx, cancel := context.WithTimeout(ctx, 45*time.Second)
	defer cancel()
	cmd := exec.CommandContext(testCtx, "node", "--input-type=module", "-e", script)
	cmd.Stdin = bytes.NewReader(input)
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("PUBLIC folder HTTP: %v\n%s", err, out)
	}
}
