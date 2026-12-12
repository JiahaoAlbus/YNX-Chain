package cloud

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os/exec"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"
)

// PUBLIC session, real Cloud handler and original Web functions; DOM is a test driver.
func TestP04WebDownloadLifecycleActualHTTP(t *testing.T) {
	if _, err := exec.LookPath("node"); err != nil {
		t.Skip("Node unavailable")
	}
	s := testService(t, nil)
	defer s.Close()
	obj, err := s.Create(context.Background(), owner, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC lifecycle", MIME: "application/octet-stream", Content: []byte("PUBLIC download bytes")})
	if err != nil {
		t.Fatal(err)
	}
	token, _, err := s.CreateSession(context.Background(), testWalletEnvelope(t, s, "cloud", "PUBLIC_DOWNLOAD_LIFECYCLE", []string{"files.read"}))
	if err != nil {
		t.Fatal(err)
	}
	entered, release := make(chan struct{}, 2), make(chan struct{}, 2)
	var count atomic.Int32
	h := NewServer(s).Handler()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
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
		if r.Method == http.MethodGet && r.URL.Path == "/api/v1/objects/"+obj.ID+"/content" {
			n := count.Add(1)
			if n <= 2 {
				rr := httptest.NewRecorder()
				h.ServeHTTP(rr, r)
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
		}
		h.ServeHTTP(w, r)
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
	input, err := json.Marshal(map[string]any{"base": srv.URL, "token": token, "object": obj, "web": web, "module": mod})
	if err != nil {
		t.Fatal(err)
	}
	const script = `
import {readFileSync} from 'node:fs';import {pathToFileURL} from 'node:url';
const {base,token,object,web,module}=JSON.parse(readFileSync(0,'utf8'));
const {verifiedDownload}=await import(pathToFileURL(module));const source=readFileSync(web,'utf8');
const open=source.match(/^async function openDetails\(o\).*$/m)?.[0],download=source.match(/^async function downloadSelection\(selection,owner,context\).*$/m)?.[0],close=source.match(/\$\('#details-close'\)\.onclick=(.*?);\$\('#download'\)/)?.[1];
if(!open||!download||!close)throw Error('Original Web lifecycle missing');
const nodes=new Map(),$=k=>{if(!nodes.has(k))nodes.set(k,{hidden:false,textContent:'',replaceChildren(){},append(){}});return nodes.get(k)};
const state={current:null},ctx={token},created=[],document={createElement:()=>({click(){created.push(this.href)},append(){}})},url={createObjectURL(blob){created.push(blob);return 'blob:PUBLIC'},revokeObjectURL(){}};
const make=Function('state','workspaceContext','workspaceCurrent','$','document','verifiedDownload','apiBase','URL','setTimeout','status','let detailGeneration=0;return {open:'+open+',download:'+download+',close:'+close+'}');
const driver=make(state,()=>ctx,()=>true,$,document,verifiedDownload,base+'/api/v1',url,()=>{},()=>{});
for(const reopen of [false,true]){await driver.open(object);const run=driver.download(object,object,ctx);let w=await fetch(base+'/PUBLIC-wait');if(w.status!==204)throw Error('request not entered');driver.close();if(reopen)await driver.open(object);let r=await fetch(base+'/PUBLIC-release');if(r.status!==204)throw Error('release failed');await run;if(created.length!==0)throw Error('old download escaped closure');}
await driver.open(object);await driver.download(object,object,ctx);if(created.length!==2||created[1]!=='blob:PUBLIC'||await created[0].text()!=='PUBLIC download bytes')throw Error('current download failed');
`
	ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "node", "--input-type=module", "-e", script)
	cmd.Stdin = bytes.NewReader(input)
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("PUBLIC Web/Cloud HTTP: %v\n%s", err, out)
	}
	if got := count.Load(); got != 3 {
		t.Fatal(fmt.Sprintf("expected three original HTTP reads, got %d", got))
	}
}
