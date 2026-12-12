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

// Executes the original Web share dialog against the original loopback handler.
// The fault, wallet verifier, account and data are isolated PUBLIC fixtures.
func TestP04WebShareListingUnknownActualHTTP(t *testing.T) {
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
	obj, err := s.Create(ctx, owner, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC share", Content: []byte("PUBLIC")})
	if err != nil {
		t.Fatal(err)
	}
	if _, err = s.Grant(owner, obj.ID, viewer, "viewer", nil); err != nil {
		t.Fatal(err)
	}
	token, _, err := s.CreateSession(ctx, testWalletEnvelope(t, s, "cloud", "PUBLIC_WEB_SHARE_UNKNOWN", []string{"permissions.manage"}))
	if err != nil {
		t.Fatal(err)
	}
	handler := NewServer(s).Handler()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPost && r.URL.Path == "/PUBLIC-test-trigger-unknown" && r.Header.Get("Authorization") == "Bearer "+token {
			s.cfg.stateDirectorySync = func(string) error { return errors.New("PUBLIC injected directory sync failure") }
			_, err := s.SetShareAccessOnce(r.Context(), owner, obj.ID, viewer, false, 1, "PUBLIC_web_share_unknown_original")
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
	for _, path := range []string{webPath, "server.go", "service.go", "web_share_listing_http_test.go"} {
		body, readErr := os.ReadFile(path)
		if readErr != nil {
			t.Fatal(readErr)
		}
		sources[path] = sha256.Sum256(body)
		t.Logf("PUBLIC source %s sha256=%x", filepath.Base(path), sources[path])
	}
	input, err := json.Marshal(map[string]string{"base": srv.URL, "token": token, "webPath": webPath, "account": owner, "object": obj.ID})
	if err != nil {
		t.Fatal(err)
	}
	const script = `
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const {base,token,webPath,account,object}=JSON.parse(readFileSync(0,'utf8'));
const source=readFileSync(webPath,'utf8'),api=source.match(/^async function api\(.*$/m)?.[0],show=source.match(/^async function showShare\(\).*$/m)?.[0];
if(!api||!show)throw Error('original Web functions missing');
const selected={id:object},state={token,account,current:selected},context={token,account},dialog={open:true};let text='';
const root={children:[],set textContent(v){text=v;this.children=[]},get textContent(){return text},replaceChildren(...items){this.children=items},append(...items){this.children.push(...items)}};
const document={createElement:()=>({children:[],append(...items){this.children.push(...items)},textContent:'',disabled:false}),createTextNode:content=>({textContent:content})};
const $=key=>key==='#share-dialog'?dialog:root,browserFetch=(input,options)=>fetch(new URL(input,base),options);
const sandbox=vm.createContext({state,apiBase:'/api/v1',location:{origin:base},fetch:browserFetch,FormData,URL,Date,Set,JSON,Error,document,$,workspaceContext:()=>context,workspaceCurrent:()=>true,status:()=>{}});
vm.runInContext('let shareLoadGeneration=0;const pendingRevocations=new Set();'+api+'\n'+show,sandbox);
await sandbox.showShare();if(root.children.length!==1)throw Error('normal actual share controls unavailable');
const fault=await fetch(base+'/PUBLIC-test-trigger-unknown',{method:'POST',headers:{Authorization:'Bearer '+token}});if(fault.status!==204)throw Error('test fault unavailable');
await sandbox.showShare();if(root.children.length!==0||!/UNKNOWN/.test(root.textContent))throw Error('actual UNKNOWN retained old controls');
`
	testCtx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
	defer cancel()
	cmd := exec.CommandContext(testCtx, "node", "--input-type=module", "-e", script)
	cmd.Stdin = bytes.NewReader(input)
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("isolated Web share HTTP: %v\n%s", err, out)
	}
	for path, expected := range sources {
		body, readErr := os.ReadFile(path)
		if readErr != nil || sha256.Sum256(body) != expected {
			t.Fatalf("source changed during isolated HTTP test: %s: %v", filepath.Base(path), readErr)
		}
	}
}
