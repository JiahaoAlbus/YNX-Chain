package bftgateway

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"

	"github.com/JiahaoAlbus/YNX-Chain/internal/accountaddress"
	"github.com/JiahaoAlbus/YNX-Chain/internal/chain"
)

// memoryAccountTransport stands in for the configured Comet RPC.  It opens no
// sockets and supplies no trusted chain identity, issuer or finality evidence.
type memoryAccountTransport struct {
	t               *testing.T
	account         chain.ConsensusAccount
	responseAddress string
	rawAccount      []byte
	missing         bool
	errorLog        string
	calls           int
}

func (m *memoryAccountTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	m.t.Helper()
	m.calls++
	path, err := strconv.Unquote(req.URL.Query().Get("path"))
	if err != nil || req.Method != http.MethodGet || req.URL.Path != "/abci_query" || path != "/accounts/"+m.account.Address {
		m.t.Fatalf("unexpected synthetic ABCI query: %s %s (%q, %v)", req.Method, req.URL, path, err)
	}
	var body string
	if m.missing || m.errorLog != "" {
		log := m.errorLog
		if m.missing {
			log = "YNX account not found"
		}
		raw, err := json.Marshal(map[string]any{"result": map[string]any{"response": map[string]any{"code": 1, "log": log}}})
		if err != nil {
			m.t.Fatal(err)
		}
		body = string(raw)
	} else {
		observed := m.account
		if m.responseAddress != "" {
			observed.Address = m.responseAddress
		}
		raw := m.rawAccount
		if raw == nil {
			var err error
			raw, err = json.Marshal(observed)
			if err != nil {
				m.t.Fatal(err)
			}
		}
		body = fmt.Sprintf(`{"result":{"response":{"code":0,"value":%q}}}`, base64.StdEncoding.EncodeToString(raw))
	}
	return &http.Response{StatusCode: http.StatusOK, Header: make(http.Header), Body: io.NopCloser(strings.NewReader(body)), Request: req}, nil
}

func TestGatewayWalletLegacyAccountAlias(t *testing.T) {
	// This is a public synthetic address, not a user's account.
	account := chain.ConsensusAccount{Address: "0x1212121212121212121212121212121212121212", Balance: 974, Staked: 3, Nonce: 42, Lots: map[string]int64{"synthetic": 974}}
	alias, err := accountaddress.Encode(account.Address)
	if err != nil {
		t.Fatal(err)
	}
	upstream := &memoryAccountTransport{t: t, account: account}
	gateway, err := New(Config{CometRPCURL: "http://synthetic.invalid", HTTPClient: &http.Client{Transport: upstream}})
	if err != nil {
		t.Fatal(err)
	}
	get := func(path string) *httptest.ResponseRecorder {
		t.Helper()
		rec := httptest.NewRecorder()
		gateway.Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, nil))
		return rec
	}
	verifyAccount := func(raw []byte) {
		t.Helper()
		var got chain.ConsensusAccount
		if err := json.Unmarshal(raw, &got); err != nil || got.Address != account.Address || got.Balance != account.Balance || got.Staked != account.Staked || got.Nonce != account.Nonce || got.Lots["synthetic"] != 974 {
			t.Fatalf("account differs: %s (%v)", raw, err)
		}
	}
	t.Run("ynx1 wrapped for wallet", func(t *testing.T) {
		rec := get("/accounts/" + alias)
		if rec.Code != http.StatusOK {
			t.Fatalf("alias status %d: %s", rec.Code, rec.Body)
		}
		var body map[string]json.RawMessage
		if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil || len(body) != 1 || body["account"] == nil {
			t.Fatalf("wallet account envelope differs: %s (%v)", rec.Body, err)
		}
		verifyAccount(body["account"])
	})
	t.Run("hex retains original bare response", func(t *testing.T) {
		rec := get("/accounts/" + account.Address)
		if rec.Code != http.StatusOK {
			t.Fatalf("hex status %d: %s", rec.Code, rec.Body)
		}
		var body map[string]json.RawMessage
		if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil || body["account"] != nil || body["address"] == nil {
			t.Fatalf("original bare account differs: %s (%v)", rec.Body, err)
		}
		verifyAccount(rec.Body.Bytes())
	})
	t.Run("bad checksum rejected before query", func(t *testing.T) {
		last := byte('q')
		if alias[len(alias)-1] == last {
			last = 'p'
		}
		before := upstream.calls
		rec := get("/accounts/" + alias[:len(alias)-1] + string(last))
		if rec.Code != http.StatusBadRequest || upstream.calls != before {
			t.Fatalf("invalid checksum status %d, upstream calls %d -> %d", rec.Code, before, upstream.calls)
		}
	})
	t.Run("noncanonical alias case rejected before query", func(t *testing.T) {
		for _, invalid := range []string{strings.ToUpper(alias), strings.ToUpper(alias[:3]) + alias[3:]} {
			before := upstream.calls
			rec := get("/accounts/" + invalid)
			if rec.Code != http.StatusBadRequest || upstream.calls != before {
				t.Fatalf("noncanonical alias %q status %d, upstream calls %d -> %d", invalid, rec.Code, before, upstream.calls)
			}
		}
	})
	t.Run("wrong upstream account rejected", func(t *testing.T) {
		upstream.responseAddress = "0x3434343434343434343434343434343434343434"
		defer func() { upstream.responseAddress = "" }()
		rec := get("/accounts/" + alias)
		if rec.Code != http.StatusBadGateway || strings.Contains(rec.Body.String(), `"account"`) {
			t.Fatalf("wrong-account response differs: %d %s", rec.Code, rec.Body)
		}
	})
	t.Run("wallet integer fields must be present and safe", func(t *testing.T) {
		for _, tc := range []struct{ name, fields string }{
			{"missing balance", `"nonce":1`},
			{"null balance", `"balance":null,"nonce":1`},
			{"negative balance", `"balance":-1,"nonce":1`},
			{"unsafe balance", `"balance":9007199254740992,"nonce":1`},
			{"missing nonce", `"balance":1`},
			{"null nonce", `"balance":1,"nonce":null`},
			{"negative nonce", `"balance":1,"nonce":-1`},
			{"unsafe nonce", `"balance":1,"nonce":9007199254740992`},
			{"duplicate balance", `"balance":1,"balance":1,"nonce":1`},
			{"duplicate nonce", `"balance":1,"nonce":1,"nonce":1`},
			{"duplicate address", `"address":"0x1212121212121212121212121212121212121212","balance":1,"nonce":1`},
			{"case-folded duplicate balance", `"balance":1,"Balance":1,"nonce":1`},
			{"case-folded duplicate nonce", `"balance":1,"nonce":1,"Nonce":1`},
		} {
			t.Run(tc.name, func(t *testing.T) {
				upstream.rawAccount = []byte(fmt.Sprintf(`{"address":%q,%s}`, account.Address, tc.fields))
				defer func() { upstream.rawAccount = nil }()
				rec := get("/accounts/" + alias)
				if rec.Code != http.StatusBadGateway || strings.Contains(rec.Body.String(), `"account"`) {
					t.Fatalf("unsafe wallet response accepted: %d %s", rec.Code, rec.Body)
				}
			})
		}
	})
	t.Run("wallet integer safe upper bound", func(t *testing.T) {
		upstream.rawAccount = []byte(fmt.Sprintf(`{"address":%q,"balance":9007199254740991,"nonce":9007199254740991}`, account.Address))
		defer func() { upstream.rawAccount = nil }()
		rec := get("/accounts/" + alias)
		if rec.Code != http.StatusOK {
			t.Fatalf("safe upper bound rejected: %d %s", rec.Code, rec.Body)
		}
		var body struct {
			Account struct {
				Balance json.Number `json:"balance"`
				Nonce   json.Number `json:"nonce"`
			} `json:"account"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil || body.Account.Balance != "9007199254740991" || body.Account.Nonce != "9007199254740991" {
			t.Fatalf("safe upper bound changed: %s (%v)", rec.Body, err)
		}
	})
	t.Run("wallet account address must use one exact field", func(t *testing.T) {
		for _, tc := range []struct{ name, raw string }{
			{"missing", `{"balance":1,"nonce":1}`},
			{"null", `{"address":null,"balance":1,"nonce":1}`},
			{"case-folded alias", fmt.Sprintf(`{"Address":%q,"balance":1,"nonce":1}`, account.Address)},
			{"case-folded duplicate", fmt.Sprintf(`{"address":%q,"Address":%q,"balance":1,"nonce":1}`, account.Address, account.Address)},
		} {
			t.Run(tc.name, func(t *testing.T) {
				upstream.rawAccount = []byte(tc.raw)
				defer func() { upstream.rawAccount = nil }()
				rec := get("/accounts/" + alias)
				if rec.Code != http.StatusBadGateway || strings.Contains(rec.Body.String(), `"account"`) {
					t.Fatalf("ambiguous account address accepted: %d %s", rec.Code, rec.Body)
				}
			})
		}
	})
	t.Run("hex retains original large integer handling", func(t *testing.T) {
		upstream.rawAccount = []byte(fmt.Sprintf(`{"address":%q,"balance":9007199254740992,"nonce":9007199254740992}`, account.Address))
		defer func() { upstream.rawAccount = nil }()
		rec := get("/accounts/" + account.Address)
		if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"balance":9007199254740992`) || !strings.Contains(rec.Body.String(), `"nonce":9007199254740992`) {
			t.Fatalf("original hex integer response changed: %d %s", rec.Code, rec.Body)
		}
	})
	t.Run("missing remains an upstream refusal", func(t *testing.T) {
		upstream.missing = true
		defer func() { upstream.missing = false }()
		rec := get("/accounts/" + alias)
		if rec.Code != http.StatusNotFound || strings.TrimSpace(rec.Body.String()) != `{"error":"account not found"}` {
			t.Fatalf("missing account response differs: %d %s", rec.Code, rec.Body)
		}
	})
	t.Run("other application errors are not account absence", func(t *testing.T) {
		upstream.errorLog = "synthetic state unavailable"
		defer func() { upstream.errorLog = "" }()
		wallet := get("/accounts/" + alias)
		if wallet.Code != http.StatusBadGateway || strings.Contains(wallet.Body.String(), `"error":"account not found"`) {
			t.Fatalf("application error reported as absence: %d %s", wallet.Code, wallet.Body)
		}
		legacy := get("/accounts/" + account.Address)
		if legacy.Code != http.StatusNotFound || strings.TrimSpace(legacy.Body.String()) != `{"error":"synthetic state unavailable"}` {
			t.Fatalf("original hex error response changed: %d %s", legacy.Code, legacy.Body)
		}
	})
}
