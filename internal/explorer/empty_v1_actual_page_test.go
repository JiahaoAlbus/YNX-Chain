//go:build explorer_dom_e2e

package explorer

import (
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os/exec"
	"strings"
	"testing"
)

// Both pagination responses come from the real Indexer Store and Explorer
// handlers. Only the account RPC and the unrelated dashboard feeds are fixtures.
func TestActualV1EmptyPagesRender(t *testing.T) {
	service, server := accountFlowTestServer(t, nil)
	rpc := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/accounts/alice" {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"account":{"address":"alice","balance":0,"staked":0}}`)
	}))
	defer rpc.Close()
	service.rpcClient = newClient(rpc.URL)

	for _, tc := range []struct{ name, path string }{
		{"dashboard", "/api/txs?limit=12"},
		{"account", "/api/accounts/alice"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			w := httptest.NewRecorder()
			server.Handler().ServeHTTP(w, httptest.NewRequest(http.MethodGet, tc.path, nil))
			if w.Code != http.StatusOK {
				t.Fatalf("status=%d body=%s", w.Code, w.Body.String())
			}
			var out map[string]any
			if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
				t.Fatal(err)
			}
			page := out
			if tc.name == "account" {
				page = out["activity"].(map[string]any)
			}
			if page["cursorVersion"] != float64(1) {
				t.Fatalf("not v1: %v", page)
			}
			t.Logf("actual Explorer handler body: %s", w.Body.String())
			cmd := exec.Command("node", "-e", emptyPageNode, tc.name, base64.StdEncoding.EncodeToString(w.Body.Bytes()))
			result, err := cmd.CombinedOutput()
			if err != nil {
				t.Fatalf("actual page rejected %s response: %v\n%s", tc.name, err, result)
			}
			if !strings.Contains(string(result), "PAGE_ACCEPTED") {
				t.Fatalf("missing page result: %s", result)
			}
		})
	}
}

const emptyPageNode = `
const fs=require('fs'), vm=require('vm'), assert=require('assert');
const {parseHTML}=require('linkedom');
const html=fs.readFileSync('web.go','utf8').match(/const indexHTML = ` + "`" + `([\s\S]*?)` + "`" + `\s*$/)[1];
const script=html.match(/<script>([\s\S]*?)<\/script>/)[1];
const mode=process.argv[1], actual=JSON.parse(Buffer.from(process.argv[2], 'base64').toString('utf8'));
const {window}=parseHTML(html), {document}=window, location={pathname:'/'};
Object.assign(window,{location,setTimeout:()=>1,clearTimeout(){},setInterval:()=>1,clearInterval(){}});
const ok=data=>({ok:true,status:200,json:async()=>data});
const fetch=async path=> {
 if(path.startsWith('/api/txs?')) return ok(mode==='dashboard'?actual:{cursorVersion:1,transactions:[]});
 if(path.startsWith('/api/search?')) return ok({type:'account',path:'/api/accounts/alice'});
 if(path==='/api/accounts/alice') return ok(actual);
 if(path.startsWith('/api/summary')) return ok({network:{},wallet:{},ok:true});
 if(path.startsWith('/api/blocks/latest')) return ok({blocks:[]});
 if(path.startsWith('/api/accounts?')) return ok({accounts:[],total:0});
 return ok({});
};
const ctx={window,document,location,fetch,history:{pushState(){},replaceState(){}},navigator:{},localStorage:{getItem:()=> 'en',setItem(){}},URL,Intl,Date,console,requestAnimationFrame(){}};
vm.createContext(ctx); vm.runInContext(script+'\n;globalThis.testAPI={load,search};',ctx);
(async()=>{
 if(mode==='dashboard') { await ctx.testAPI.load(); assert.match(document.getElementById('txsBody').textContent,/no matching|no transactions/i); }
 else { await ctx.testAPI.search('alice',false); assert.equal(document.querySelector('.result-error'),null); assert.match(document.getElementById('detailContent').textContent,/alice/i); }
 console.log('PAGE_ACCEPTED');
})().catch(err=>{console.error(err);process.exitCode=1});
`
