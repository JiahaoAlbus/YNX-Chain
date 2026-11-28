package bftgateway

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/JiahaoAlbus/YNX-Chain/internal/accountaddress"
	"github.com/JiahaoAlbus/YNX-Chain/internal/chain"
)

// walletBridgeOutput preserves the original semantic bridge schema. These are
// in-memory synthetic handler observations, not issuer or finality evidence.
type walletBridgeOutput struct {
	Name   string          `json:"name"`
	Path   string          `json:"path"`
	Status int             `json:"status"`
	Body   json.RawMessage `json:"body"`
}

type walletBridgeFixture struct {
	Alias   string               `json:"alias"`
	Address string               `json:"address"`
	Items   []walletBridgeOutput `json:"items"`
}

func validateWalletBridgeFixture(f walletBridgeFixture) error {
	const address = "0x1212121212121212121212121212121212121212"
	const alias = "ynx1zgfpyysjzgfpyysjzgfpyysjzgfpyysjte2j78"
	if f.Address != address || f.Alias != alias {
		return fmt.Errorf("synthetic account identity differs")
	}
	const queryError = `{"error":"invalid ABCI account response"}`
	expected := map[string]struct {
		path   string
		status int
		body   string
	}{
		"wrapped":            {"/accounts/" + alias, 200, "wrapped"},
		"bare":               {"/accounts/" + address, 200, "bare"},
		"wrong-address":      {"/accounts/" + alias, 502, queryError},
		"missing-balance":    {"/accounts/" + alias, 502, queryError},
		"missing-nonce":      {"/accounts/" + alias, 502, queryError},
		"null-balance":       {"/accounts/" + alias, 502, queryError},
		"negative-balance":   {"/accounts/" + alias, 502, queryError},
		"duplicate-balance":  {"/accounts/" + alias, 502, queryError},
		"ambiguous-nonce":    {"/accounts/" + alias, 502, queryError},
		"unsafe-balance":     {"/accounts/" + alias, 502, queryError},
		"unsafe-nonce":       {"/accounts/" + alias, 502, queryError},
		"fractional-balance": {"/accounts/" + alias, 502, queryError},
		"safe-max":           {"/accounts/" + alias, 200, "safe-max"},
		"missing-account":    {"/accounts/" + alias, 404, `{"error":"account not found"}`},
		"upstream-error":     {"/accounts/" + alias, 502, `{"error":"ABCI account query rejected"}`},
		"chain-id":           {"/evm", 200, `{"id":1,"jsonrpc":"2.0","result":"0x1917"}`},
		"durability":         {"/evm", 200, `{"error":{"code":-32601,"message":"method not yet backed by CometBFT application state"},"id":2,"jsonrpc":"2.0"}`},
	}
	if len(f.Items) != len(expected) {
		return fmt.Errorf("synthetic fixture item count differs")
	}
	seen := make(map[string]bool, len(expected))
	for _, item := range f.Items {
		want, ok := expected[item.Name]
		if !ok || seen[item.Name] || item.Path != want.path || item.Status != want.status || !json.Valid(item.Body) {
			return fmt.Errorf("synthetic fixture item identity differs")
		}
		seen[item.Name] = true
		switch want.body {
		case "wrapped", "bare", "safe-max":
			var account chain.ConsensusAccount
			if want.body == "bare" {
				if json.Unmarshal(item.Body, &account) != nil {
					return fmt.Errorf("synthetic bare account differs")
				}
			} else {
				var envelope struct {
					Account json.RawMessage `json:"account"`
				}
				var fields map[string]json.RawMessage
				if json.Unmarshal(item.Body, &fields) != nil || len(fields) != 1 || fields["account"] == nil || json.Unmarshal(item.Body, &envelope) != nil || json.Unmarshal(envelope.Account, &account) != nil {
					return fmt.Errorf("synthetic account envelope differs")
				}
			}
			balance, staked, nonce := int64(974), int64(3), uint64(42)
			if want.body == "safe-max" {
				balance, staked, nonce = (1<<53)-1, 0, (1<<53)-1
			}
			if account.Address != address || account.Balance != balance || account.Staked != staked || account.Nonce != nonce {
				return fmt.Errorf("synthetic account values differ")
			}
		default:
			if string(item.Body) != want.body+"\n" {
				return fmt.Errorf("synthetic fixture body differs")
			}
		}
	}
	return nil
}

func makeWalletBridgeFixture(t *testing.T) walletBridgeFixture {
	t.Helper()
	// Public fixed data only; the HTTP transport below never opens a socket.
	account := chain.ConsensusAccount{Address: "0x1212121212121212121212121212121212121212", Balance: 974, Staked: 3, Nonce: 42}
	alias, err := accountaddress.Encode(account.Address)
	if err != nil {
		t.Fatal(err)
	}
	upstream := &memoryAccountTransport{t: t, account: account}
	gateway, err := New(Config{CometRPCURL: "http://synthetic.invalid", HTTPClient: &http.Client{Transport: upstream}})
	if err != nil {
		t.Fatal(err)
	}
	f := walletBridgeFixture{Alias: alias, Address: account.Address}
	get := func(name, path string) {
		t.Helper()
		r := httptest.NewRecorder()
		gateway.Handler().ServeHTTP(r, httptest.NewRequest(http.MethodGet, path, nil))
		f.Items = append(f.Items, walletBridgeOutput{name, path, r.Code, append([]byte(nil), r.Body.Bytes()...)})
	}
	get("wrapped", "/accounts/"+alias)
	get("bare", "/accounts/"+account.Address)
	upstream.responseAddress = "0x3434343434343434343434343434343434343434"
	get("wrong-address", "/accounts/"+alias)
	upstream.responseAddress = ""
	for _, c := range []struct{ name, fields string }{
		{"missing-balance", `"nonce":1`}, {"missing-nonce", `"balance":1`},
		{"null-balance", `"balance":null,"nonce":1`}, {"negative-balance", `"balance":-1,"nonce":1`},
		{"duplicate-balance", `"balance":1,"balance":1,"nonce":1`}, {"ambiguous-nonce", `"balance":1,"nonce":1,"Nonce":1`},
		{"unsafe-balance", `"balance":9007199254740992,"nonce":1`}, {"unsafe-nonce", `"balance":1,"nonce":9007199254740992`},
		{"fractional-balance", `"balance":1.2,"nonce":1`}, {"safe-max", `"balance":9007199254740991,"nonce":9007199254740991`},
	} {
		upstream.rawAccount = []byte(fmt.Sprintf(`{"address":%q,%s}`, account.Address, c.fields))
		get(c.name, "/accounts/"+alias)
	}
	upstream.rawAccount = nil
	upstream.missing = true
	get("missing-account", "/accounts/"+alias)
	upstream.missing = false
	upstream.errorLog = "synthetic state unavailable"
	get("upstream-error", "/accounts/"+alias)
	upstream.errorLog = ""
	for _, c := range []struct{ name, request string }{
		{"chain-id", `{"jsonrpc":"2.0","id":1,"method":"eth_chainId","params":[]}`},
		{"durability", `{"jsonrpc":"2.0","id":2,"method":"ynx_getDurabilityModel","params":[]}`},
	} {
		r := httptest.NewRecorder()
		gateway.Handler().ServeHTTP(r, httptest.NewRequest(http.MethodPost, "/evm", strings.NewReader(c.request)))
		f.Items = append(f.Items, walletBridgeOutput{c.name, "/evm", r.Code, append([]byte(nil), r.Body.Bytes()...)})
	}
	return f
}

func TestWalletSameSourceBridgeFixture(t *testing.T) {
	f := makeWalletBridgeFixture(t)
	if err := validateWalletBridgeFixture(f); err != nil {
		t.Fatal(err)
	}
	raw, err := json.Marshal(f)
	if err != nil || len(raw) > 16<<10 {
		t.Fatal("synthetic fixture encoding or bound differs", err)
	}
	t.Logf("YNX_WALLET_GATEWAY_SYNTHETIC_V1 %s", raw)
}

func TestWalletSameSourceBridgeFixtureValidation(t *testing.T) {
	f := makeWalletBridgeFixture(t)
	if err := validateWalletBridgeFixture(f); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		name   string
		mutate func(*walletBridgeFixture)
	}{
		{"duplicate", func(v *walletBridgeFixture) { v.Items[1] = v.Items[0] }},
		{"missing", func(v *walletBridgeFixture) { v.Items = v.Items[:len(v.Items)-1] }},
		{"status", func(v *walletBridgeFixture) { v.Items[0].Status = 502 }},
		{"body", func(v *walletBridgeFixture) {
			v.Items[0].Body = json.RawMessage(`{"account":{"address":"0x1212121212121212121212121212121212121212","balance":0,"staked":3,"nonce":42}}`)
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			changed := f
			changed.Items = append([]walletBridgeOutput(nil), f.Items...)
			tc.mutate(&changed)
			if validateWalletBridgeFixture(changed) == nil {
				t.Fatal("changed synthetic fixture was accepted")
			}
		})
	}
}
