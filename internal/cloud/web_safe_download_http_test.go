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

// PUBLIC fixture, original HTTP handler and Web download functions; DOM is simulated.
func TestP04WebSafeDownloadActualHTTP(t *testing.T) {
	if _, err := exec.LookPath("node"); err != nil {
		t.Skip("Node unavailable")
	}
	s := testService(t, nil)
	defer s.Close()
	ctx := context.Background()
	html, err := s.Create(ctx, owner, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC.html", MIME: "text/html", Content: []byte("<script>PUBLIC</script>")})
	if err != nil {
		t.Fatal(err)
	}
	plain, err := s.Create(ctx, owner, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC.txt", MIME: "text/plain", Content: []byte("PUBLIC plain")})
	if err != nil {
		t.Fatal(err)
	}
	token, _, err := s.CreateSession(ctx, testWalletEnvelope(t, s, "cloud", "PUBLIC_WEB_SAFE_DOWNLOAD", []string{"files.read"}))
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
		if r.Method == http.MethodGet && r.URL.Path == "/api/v1/objects/"+html.ID+"/content" && armed.CompareAndSwap(true, false) {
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
	input, err := json.Marshal(map[string]any{"base": srv.URL, "token": token, "account": owner, "html": html, "plain": plain, "web": web, "module": mod})
	if err != nil {
		t.Fatal(err)
	}
	const script = `
import {readFileSync} from 'node:fs';import {pathToFileURL} from 'node:url';const {base,token,account,html,plain,web,module}=JSON.parse(readFileSync(0,'utf8'));const {verifiedDownload}=await import(pathToFileURL(module));const line=readFileSync(web,'utf8').match(/^async function downloadSelection\(.*$/m)?.[0];if(!line)throw Error('original UI handler missing');
const state={token,account,current:html},ctx={token,account},blobs=[],statuses=[],url={createObjectURL:b=>{blobs.push(b);return 'blob:PUBLIC'},revokeObjectURL(){}},document={createElement:()=>({click(){}})};
const make=Function('state','workspaceCurrent','verifiedDownload','apiBase','URL','document','setTimeout','status','let detailGeneration=0;return ('+line+')');const download=make(state,c=>state.token===c.token&&state.account===c.account,verifiedDownload,base+'/api/v1',url,document,()=>{},m=>statuses.push(m));
await download(html,html,ctx);if(blobs.length!==1||blobs[0].type!=='application/octet-stream'||await blobs[0].text()!=='<script>PUBLIC</script>')throw Error('active MIME was restored');
state.current=plain;await download(plain,plain,ctx);if(blobs.length!==2||blobs[1].type!=='text/plain'||await blobs[1].text()!=='PUBLIC plain')throw Error('safe text download changed');
state.token='PUBLIC_INVALID';state.current=html;await download(html,html,{token:'PUBLIC_INVALID',account});if(blobs.length!==2||!statuses.length)throw Error('401 produced a download');
state.token=token;await fetch(base+'/PUBLIC-arm');const pending=download(html,html,ctx);await fetch(base+'/PUBLIC-wait');state.token='OTHER';state.account='OTHER';await fetch(base+'/PUBLIC-release');await pending;if(blobs.length!==2)throw Error('old session created a download');
`
	testCtx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
	defer cancel()
	cmd := exec.CommandContext(testCtx, "node", "--input-type=module", "-e", script)
	cmd.Stdin = bytes.NewReader(input)
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("PUBLIC safe download HTTP: %v\n%s", err, out)
	}
}
