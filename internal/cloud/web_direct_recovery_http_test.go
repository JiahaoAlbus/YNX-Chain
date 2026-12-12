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
	"sync/atomic"
	"testing"
	"time"
)

// PUBLIC retained record and session are fixtures. Cloud GET and Web observers are original.
func TestP04WebDirectRecoveryOrderingActualHTTP(t *testing.T) {
	if _, err := exec.LookPath("node"); err != nil {
		t.Skip("Node unavailable")
	}
	s, u := directCommitFixture(t)
	defer s.Close()
	s.cfg.WalletVerifier = acceptWallet{}
	obj, err := s.CompleteDirectUpload(context.Background(), p04Owner, u.ID)
	if err != nil {
		t.Fatal(err)
	}
	env := testWalletEnvelope(t, s, "cloud", "PUBLIC_WEB_DIRECT_RECOVERY", []string{"files.write"})
	env.WalletApproval.Account = p04Owner
	token, _, err := s.CreateSession(context.Background(), env)
	if err != nil {
		t.Fatal(err)
	}
	entered, release := make(chan struct{}, 1), make(chan struct{}, 1)
	var armed atomic.Bool
	var mutations atomic.Int32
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
		if r.Method != http.MethodGet {
			mutations.Add(1)
			http.Error(w, "read only", 405)
			return
		}
		if r.URL.Path == "/api/v1/direct-uploads/"+u.ID && armed.CompareAndSwap(true, false) {
			rr := httptest.NewRecorder()
			handler.ServeHTTP(rr, r)
			if rr.Code != 200 {
				http.Error(w, "original handler failed", 500)
				return
			}
			entered <- struct{}{}
			select {
			case <-release:
			case <-r.Context().Done():
				return
			}
			http.Error(w, "PUBLIC delayed read unavailable", 503)
			return
		}
		handler.ServeHTTP(w, r)
	}))
	defer srv.Close()
	web, err := filepath.Abs("../../apps/cloud/web/app.js")
	if err != nil {
		t.Fatal(err)
	}
	input, err := json.Marshal(map[string]string{"base": srv.URL, "web": web, "token": token, "account": p04Owner, "upload": u.ID, "object": obj.ID})
	if err != nil {
		t.Fatal(err)
	}
	const script = `
import {readFileSync} from 'node:fs';import vm from 'node:vm';const {base,web,token,account,upload,object}=JSON.parse(readFileSync(0,'utf8'));const source=readFileSync(web,'utf8');
const line=name=>{const f=source.match(new RegExp('^(?:async )?function '+name+'\\(.*$','m'))?.[0];if(!f)throw Error('missing '+name);return f};
const state={token,account},record={localId:'PUBLIC_RECORD',uploadId:upload,account,service:base+'/api/v1',phase:'provider-pending'},events=[];let writes=0;
const sandbox=vm.createContext({state,apiBase:'/api/v1',location:{origin:base},fetch:(url,options)=>fetch(new URL(url,base),options),FormData,URL,Date,Set,JSON,Error,encodeURIComponent,status:message=>events.push(message),directRecoveryList:async()=>[record],directRecoveryWrite:async()=>{writes++;throw Error('unexpected write')}});
vm.runInContext('let workspaceEpoch=0,directRecoveryGeneration=0;'+['workspaceContext','workspaceCurrent','api','directResolveUpload','directObserve','describeDirectObservation','checkDirectRecoveries'].map(line).join('\n'),sandbox);
await sandbox.checkDirectRecoveries();if(!events.at(-1).includes('COMMITTED')||!events.at(-1).includes(object))throw Error('original committed observation missing');
state.token='PUBLIC_INVALID';await sandbox.checkDirectRecoveries();if(!events.at(-1).includes('UNKNOWN'))throw Error('401 did not remain unknown');state.token=token;
await fetch(base+'/PUBLIC-arm');const old=sandbox.checkDirectRecoveries();await fetch(base+'/PUBLIC-wait');await sandbox.checkDirectRecoveries();if(!events.at(-1).includes('COMMITTED'))throw Error('new committed observation missing');await fetch(base+'/PUBLIC-release');await old;if(!events.at(-1).includes('COMMITTED'))throw Error('stale failure overwrote new observation');
await fetch(base+'/PUBLIC-arm');const switching=sandbox.checkDirectRecoveries();await fetch(base+'/PUBLIC-wait');state.token='OTHER';state.account='OTHER';events.push('NEW ACCOUNT');await fetch(base+'/PUBLIC-release');await switching;if(events.at(-1)!=='NEW ACCOUNT')throw Error('old observation leaked to new session');if(writes||record.phase!=='provider-pending')throw Error('original record mutated');
`
	testCtx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
	defer cancel()
	cmd := exec.CommandContext(testCtx, "node", "--input-type=module", "-e", script)
	cmd.Stdin = bytes.NewReader(input)
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("PUBLIC Web recovery HTTP: %v\n%s", err, out)
	}
	if mutations.Load() != 0 {
		t.Fatal(errors.New("recovery sent a mutation"))
	}
}
