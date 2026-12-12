package cloud

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os/exec"
	"path/filepath"
	"testing"
	"time"
)

// Original observation routes and CLI client; all accounts, state and faults are PUBLIC fixtures.
func TestP04OriginalObservationNoStoreActualHTTP(t *testing.T) {
	if _, err := exec.LookPath("node"); err != nil {
		t.Skip("Node unavailable")
	}
	s, u := directCommitFixture(t)
	defer s.Close()
	s.cfg.WalletVerifier = acceptWallet{}
	ctx := context.Background()
	if _, err := s.CompleteDirectUpload(ctx, p04Owner, u.ID); err != nil {
		t.Fatal(err)
	}
	request := "PUBLIC_original_cache_request_01"
	obj, err := s.CreateObjectOnce(ctx, p04Owner, request, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC.txt", MIME: "text/plain", Content: []byte("PUBLIC")})
	if err != nil {
		t.Fatal(err)
	}
	env := testWalletEnvelope(t, s, "cloud", "PUBLIC_CACHE_OWNER", []string{"files.write"})
	env.WalletApproval.Account = p04Owner
	token, _, err := s.CreateSession(ctx, env)
	if err != nil {
		t.Fatal(err)
	}
	env2 := testWalletEnvelope(t, s, "cloud", "PUBLIC_CACHE_NOSCOPE", []string{"files.read"})
	env2.WalletApproval.Account = p04Owner
	limited, _, err := s.CreateSession(ctx, env2)
	if err != nil {
		t.Fatal(err)
	}
	h := NewServer(s).Handler()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPost && r.URL.Path == "/PUBLIC-unknown" {
			s.cfg.stateDirectorySync = func(string) error { return errors.New("PUBLIC sync failure") }
			_, e := s.CreateObjectOnce(r.Context(), p04Owner, "PUBLIC_original_cache_unknown_01", CreateObjectRequest{Kind: KindFile, Name: "PUBLIC2.txt", MIME: "text/plain", Content: []byte("PUBLIC2")})
			if !errors.Is(e, errObjectCommitUnknown) {
				http.Error(w, "fault unavailable", 500)
				return
			}
			w.WriteHeader(204)
			return
		}
		h.ServeHTTP(w, r)
	}))
	defer srv.Close()
	client, err := filepath.Abs("../../apps/cloud/client/object-client.mjs")
	if err != nil {
		t.Fatal(err)
	}
	input, err := json.Marshal(map[string]string{"base": srv.URL, "token": token, "limited": limited, "request": request, "upload": u.ID, "object": obj.ID, "client": client})
	if err != nil {
		t.Fatal(err)
	}
	const script = `
import {readFileSync} from 'node:fs';import {pathToFileURL} from 'node:url';const {base,token,limited,request,upload,object,client}=JSON.parse(readFileSync(0,'utf8'));const {CloudObjectClient}=await import(pathToFileURL(client));
const native=globalThis.fetch;let getCache;globalThis.fetch=async(url,options={})=>{if(String(url).includes('/object-operations/')&&options.method==='GET')getCache=options.cache;return native(url,options)};
const path='/api/v1/object-operations/'+request;async function check(url,auth,status){const r=await native(base+url,{headers:auth?{Authorization:'Bearer '+auth}:{}});if(r.status!==status||r.headers.get('cache-control')!=='no-store')throw Error('observation status/cache differs '+r.status+' '+r.headers.get('cache-control'));return r.json()}
let v=await check(path,token,200);if(v.outcome!=='COMMITTED'||v.objectId!==object)throw Error('original result missing');await check(path,'',401);await check(path,limited,403);await check('/api/v1/object-operations/PUBLIC_missing_request_001',token,404);await check('/api/v1/direct-uploads/'+upload,token,200);await check('/api/v1/direct-uploads/'+upload,'',401);
const c=new CloudObjectClient(base+'/api/v1',token,{allowLoopbackHTTP:true});v=await c.lookupOriginal(request);if(v.outcome!=='COMMITTED'||getCache!=='no-store')throw Error('original CLI recovery GET allowed cache');
const f=await native(base+'/PUBLIC-unknown',{method:'POST'});if(f.status!==204)throw Error('PUBLIC fault unavailable');const u=await check(path,token,200);if(u.outcome!=='UNKNOWN')throw Error('unknown lost');const d=await check('/api/v1/direct-uploads/'+upload,token,503);if(d.outcome!=='UNKNOWN')throw Error('direct unknown lost');
`
	testCtx, cancel := context.WithTimeout(ctx, 45*time.Second)
	defer cancel()
	cmd := exec.CommandContext(testCtx, "node", "--input-type=module", "-e", script)
	cmd.Stdin = bytes.NewReader(input)
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("PUBLIC observation HTTP: %v\n%s", err, out)
	}
}
