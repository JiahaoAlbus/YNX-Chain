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

// The Cloud handler and Web functions are original; the PUBLIC session and DOM are fixtures.
func TestP04WebVersionHistoryActualHTTP(t *testing.T) {
	if _, err := exec.LookPath("node"); err != nil {
		t.Skip("Node unavailable")
	}
	s := testService(t, nil)
	defer s.Close()
	ctx := context.Background()
	a, err := s.Create(ctx, owner, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC A", MIME: "application/octet-stream", Content: []byte("PUBLIC old")})
	if err != nil {
		t.Fatal(err)
	}
	a, err = s.saveObjectContent(ctx, owner, "cloud", a.ID, nil, 1, bytes.NewReader([]byte("PUBLIC new")), nil, KindFile)
	if err != nil {
		t.Fatal(err)
	}
	b, err := s.Create(ctx, owner, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC B", MIME: "application/octet-stream", Content: []byte("PUBLIC B")})
	if err != nil {
		t.Fatal(err)
	}
	token, _, err := s.CreateSession(ctx, testWalletEnvelope(t, s, "cloud", "PUBLIC_WEB_VERSIONS", []string{"files.read"}))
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
		if r.Method == http.MethodGet && r.URL.Path == "/api/v1/objects/"+a.ID+"/versions" && armed.CompareAndSwap(true, false) {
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
	mod, err := filepath.Abs("../../apps/cloud/web/verified-download.js")
	if err != nil {
		t.Fatal(err)
	}
	payload, err := json.Marshal(map[string]any{"base": srv.URL, "token": token, "a": a, "b": b, "web": web, "module": mod})
	if err != nil {
		t.Fatal(err)
	}
	const script = `
import {readFileSync} from 'node:fs';import {pathToFileURL} from 'node:url';
const {base,token,a,b,web,module}=JSON.parse(readFileSync(0,'utf8'));const {validatedHistory,verifiedDownload}=await import(pathToFileURL(module));const source=readFileSync(web,'utf8');
const open=source.match(/^async function openDetails\(o\).*$/m)?.[0],versions=source.match(/^async function showVersions\(\).*$/m)?.[0];if(!open||!versions)throw Error('original Web functions missing');
class Element {constructor(){this.children=[];this._text='';this.hidden=false}set textContent(x){this._text=x;this.children=[]}get textContent(){return this._text}replaceChildren(...x){this._text='';this.children=[...x]}append(...x){this.children.push(...x)}}
const nodes=new Map(),$=key=>{if(!nodes.has(key))nodes.set(key,new Element());return nodes.get(key)},document={createElement:()=>new Element()},state={current:null};let currentToken=token,lastDownload,lastStatus='';
const api=async(path,options)=>{const r=await fetch(base+'/api/v1'+path,{headers:{Authorization:'Bearer '+options.token}});const body=await r.json();if(!r.ok)throw Error('HTTP '+r.status);return body};
const read=Function('state','workspaceContext','workspaceCurrent','$','document','verifiedDownload','validatedHistory','api','apiBase','bytes','downloadSelection','mutate','status','let detailGeneration=0,versionLoadGeneration=0;return {open:'+open+',versions:'+versions+'}');
const ui=read(state,()=>({token:currentToken}),ctx=>ctx.token===currentToken,$,document,verifiedDownload,validatedHistory,api,base+'/api/v1',n=>n+' B',(selection,owner,context)=>{lastDownload=verifiedDownload({endpoint:base+'/api/v1',token:context.token,selection,isCurrent:()=>state.current===owner})},()=>{throw Error('unexpected restore')},s=>lastStatus=s);
await ui.open(a);await ui.versions();let panel=$('#detail-panel');if(panel.children.length!==3)throw Error('actual versions missing');const old=panel.children[2];old.children[2].onclick();if(await (await lastDownload).text()!=='PUBLIC old')throw Error('old version content differs');
currentToken='PUBLIC_INVALID';await ui.versions();if(panel.textContent!=='Version history unavailable.'||panel.children.length!==0||!lastStatus.includes('HTTP'))throw Error('error retained stale history');
currentToken=token;await ui.versions();await fetch(base+'/PUBLIC-arm');const pending=ui.versions();await fetch(base+'/PUBLIC-wait');await ui.open(b);if(panel.children.length)throw Error('old history survived selection change');await fetch(base+'/PUBLIC-release');await pending;if(panel.children.length)throw Error('late history replaced new selection');
`
	testCtx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
	defer cancel()
	cmd := exec.CommandContext(testCtx, "node", "--input-type=module", "-e", script)
	cmd.Stdin = bytes.NewReader(payload)
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("PUBLIC version HTTP: %v\n%s", err, out)
	}
}
