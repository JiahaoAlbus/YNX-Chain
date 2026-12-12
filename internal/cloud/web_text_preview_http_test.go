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

// Original Cloud HTTP and Web preview with PUBLIC fixture data and simulated DOM.
func TestP04WebTextPreviewActualHTTP(t *testing.T) {
	if _, err := exec.LookPath("node"); err != nil {
		t.Skip("Node unavailable")
	}
	s := testService(t, nil)
	defer s.Close()
	ctx := context.Background()
	obj, err := s.Create(ctx, owner, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC.txt", MIME: "text/plain; charset=iso-8859-1", Content: []byte{99, 97, 102, 233}})
	if err != nil {
		t.Fatal(err)
	}
	token, _, err := s.CreateSession(ctx, testWalletEnvelope(t, s, "cloud", "PUBLIC_WEB_TEXT_PREVIEW", []string{"files.read"}))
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
		if r.Method == http.MethodGet && r.URL.Path == "/api/v1/objects/"+obj.ID+"/content" && armed.CompareAndSwap(true, false) {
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
	input, err := json.Marshal(map[string]any{"base": srv.URL, "token": token, "account": owner, "object": obj, "web": web, "module": mod})
	if err != nil {
		t.Fatal(err)
	}
	const script = `
import {readFileSync} from 'node:fs';import {pathToFileURL} from 'node:url';const {base,token,account,object,web,module}=JSON.parse(readFileSync(0,'utf8'));const {verifiedDownload}=await import(pathToFileURL(module));const line=readFileSync(web,'utf8').match(/^async function openDetails\(o\).*$/m)?.[0];if(!line)throw Error('original UI preview missing');
const nodes=new Map(),$=key=>{if(!nodes.has(key))nodes.set(key,{hidden:false,textContent:'',replaceChildren(){},append(){}});return nodes.get(key)},document={createElement:()=>({textContent:''})},state={token,account,current:null};
const open=Function('state','workspaceContext','workspaceCurrent','$','document','verifiedDownload','apiBase','let detailGeneration=0;return ('+line+')')(state,()=>({token:state.token,account:state.account}),c=>state.token===c.token&&state.account===c.account,$,document,verifiedDownload,base+'/api/v1');
await open(object);if($('#preview').textContent!=='café')throw Error('declared charset preview missing');state.token='PUBLIC_INVALID';await open(object);if($('#preview').textContent==='café'||$('#preview').textContent==='Loading verified preview…')throw Error('401 left successful preview');state.token=token;
await fetch(base+'/PUBLIC-arm');const pending=open(object);await fetch(base+'/PUBLIC-wait');state.token='OTHER';state.account='OTHER';state.current={id:'OTHER'};$('#preview').textContent='NEW SESSION';await fetch(base+'/PUBLIC-release');await pending;if($('#preview').textContent!=='NEW SESSION')throw Error('old session replaced new preview');
`
	testCtx, cancel := context.WithTimeout(ctx, 45*time.Second)
	defer cancel()
	cmd := exec.CommandContext(testCtx, "node", "--input-type=module", "-e", script)
	cmd.Stdin = bytes.NewReader(input)
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("PUBLIC text preview HTTP: %v\n%s", err, out)
	}
}
