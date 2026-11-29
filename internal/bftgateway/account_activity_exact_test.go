package bftgateway

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"net/http"
	"net/http/httptest"
	"net/url"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/internal/chain"
)

func TestGatewayAccountActivityExactIntegers(t *testing.T) {
	t.Run("closed_original_schema", func(t *testing.T) {
		matches := func(typ reflect.Type, expected []string) bool {
			var actual []string
			for i := 0; i < typ.NumField(); i++ {
				field := typ.Field(i)
				actual = append(actual, field.Name+"|"+field.Type.String()+"|"+field.Tag.Get("json"))
			}
			return reflect.DeepEqual(actual, expected)
		}
		transaction := []string{
			"Hash|string|hash", "Type|string|type", "From|string|from,omitempty", "To|string|to,omitempty",
			"Amount|int64|amount,omitempty", "Fee|int64|fee", "Nonce|uint64|nonce", "BlockHash|string|blockHash,omitempty",
			"BlockNum|uint64|blockNumber,omitempty", "Timestamp|time.Time|timestamp", "LotFlows|[]chain.LotFlow|lotFlows,omitempty",
			"Logs|[]chain.EVMLog|logs,omitempty", "Memo|string|memo,omitempty", "Sponsor|string|sponsor,omitempty",
			"SponsorPoolID|string|sponsorPoolId,omitempty", "ResourceSource|string|resourceSource,omitempty", "ResourceType|string|resourceType,omitempty",
			"ResourceConsumed|int64|resourceConsumed,omitempty", "ActionReference|string|actionReference,omitempty",
		}
		lot := []string{"LotID|string|lotId", "Amount|int64|amount", "From|string|from", "To|string|to"}
		log := []string{"Address|string|address", "Topics|[]string|topics", "Data|string|data", "BlockHash|string|blockHash", "BlockNumber|uint64|blockNumber", "TransactionHash|string|transactionHash", "TransactionIndex|uint64|transactionIndex", "LogIndex|uint64|logIndex", "Removed|bool|removed"}
		for _, schema := range []struct {
			typ      reflect.Type
			expected []string
		}{{reflect.TypeOf(chain.Transaction{}), transaction}, {reflect.TypeOf(chain.LotFlow{}), lot}, {reflect.TypeOf(chain.EVMLog{}), log}} {
			if !matches(schema.typ, schema.expected) {
				t.Fatalf("%s schema changed; explicitly review its exact-v2 representation", schema.typ)
			}
		}
		base := reflect.TypeOf(chain.Transaction{})
		fields := make([]reflect.StructField, base.NumField(), base.NumField()+1)
		for i := range fields {
			fields[i] = base.Field(i)
		}
		for _, extra := range []reflect.Type{reflect.TypeOf((*int64)(nil)), reflect.TypeOf(int(0)), reflect.TypeOf(uint(0)), reflect.TypeOf(struct{ Value uint64 }{}), reflect.TypeOf(map[string]uint64{})} {
			modified := append(append([]reflect.StructField(nil), fields...), reflect.StructField{Name: "Future", Type: extra, Tag: `json:"future,omitempty"`})
			if matches(reflect.StructOf(modified), transaction) {
				t.Fatalf("schema guard accepted new field of type %s", extra)
			}
		}
	})
	t.Run("all_original_fields_and_boundaries", func(t *testing.T) {
		check64 := func(typ reflect.Type, expected ...string) {
			t.Helper()
			var found []string
			for i := 0; i < typ.NumField(); i++ {
				field := typ.Field(i)
				if field.Type.Kind() == reflect.Int64 || field.Type.Kind() == reflect.Uint64 {
					found = append(found, field.Name)
				}
			}
			if !reflect.DeepEqual(found, expected) {
				t.Fatalf("%s 64-bit schema changed: %v", typ, found)
			}
		}
		check64(reflect.TypeOf(chain.Transaction{}), "Amount", "Fee", "Nonce", "BlockNum", "ResourceConsumed")
		check64(reflect.TypeOf(chain.LotFlow{}), "Amount")
		check64(reflect.TypeOf(chain.EVMLog{}), "BlockNumber", "TransactionIndex", "LogIndex")
		tx := chain.Transaction{
			Hash: "0x" + strings.Repeat("a", 64), Type: "unknown-future-type", From: "sender", To: "recipient",
			Amount: math.MinInt64, Fee: math.MaxInt64, Nonce: math.MaxUint64, BlockHash: strings.Repeat("b", 64), BlockNum: math.MaxUint64,
			Timestamp: time.Date(2026, 11, 29, 12, 0, 1, 0, time.UTC), Memo: "original", Sponsor: "sponsor", SponsorPoolID: "pool",
			ResourceSource: "source", ResourceType: "kind", ResourceConsumed: -9007199254740993, ActionReference: "action",
			LotFlows: []chain.LotFlow{{LotID: "original-lot", Amount: 9007199254740993, From: "a", To: "b"}},
			Logs:     []chain.EVMLog{{Address: "log-address", Topics: []string{"original-topic"}, Data: "original-data", BlockHash: "log-block", BlockNumber: math.MaxUint64, TransactionHash: "log-tx", TransactionIndex: 9007199254740993, LogIndex: math.MaxUint64, Removed: true}},
		}
		page := accountActivityPage{Version: "ynx-account-activity-observation-v1", Account: "original-account", Observation: "configured-rpc-only", Completeness: "unknown", Transactions: []chain.Transaction{tx, {Hash: "zero-case", Type: "other"}}, PQMembers: []accountActivityMember{{Amount: math.MaxUint64, Fee: 9007199254740993, Nonce: math.MaxUint64}}, Unresolved: []accountActivityUnresolved{{Height: math.MaxUint64, Index: math.MaxUint32, Reason: "original-unknown"}}}
		original, err := json.Marshal(page)
		if err != nil {
			t.Fatal(err)
		}
		v1, err := marshalActivityPage(page, false)
		if err != nil || !bytes.Equal(v1, original) {
			t.Fatal("v1 bytes changed", err, string(v1), string(original))
		}
		v2, err := marshalActivityPage(page, true)
		if err != nil {
			t.Fatal(err)
		}
		decode := func(raw []byte) map[string]any {
			t.Helper()
			var result map[string]any
			decoder := json.NewDecoder(bytes.NewReader(raw))
			decoder.UseNumber()
			if err := decoder.Decode(&result); err != nil {
				t.Fatal(err)
			}
			return result
		}
		old, exact := decode(v1), decode(v2)
		if exact["version"] != "ynx-account-activity-observation-v2" || old["version"] != page.Version || page.Transactions[0].Amount != math.MinInt64 {
			t.Fatal("format version or original page changed", old, exact)
		}
		// Compare every original transaction field recursively. This also fails
		// if a future 64-bit field is added without an exact representation.
		var compare func(any, any, string)
		compare = func(a, b any, path string) {
			t.Helper()
			switch original := a.(type) {
			case map[string]any:
				current, ok := b.(map[string]any)
				if !ok || len(original) != len(current) {
					t.Fatalf("%s fields changed: %v / %v", path, a, b)
				}
				for key, value := range original {
					other, exists := current[key]
					if !exists {
						t.Fatalf("%s missing %s", path, key)
					}
					compare(value, other, path+"."+key)
				}
			case []any:
				current, ok := b.([]any)
				if !ok || len(original) != len(current) {
					t.Fatalf("%s list changed", path)
				}
				for i := range original {
					compare(original[i], current[i], fmt.Sprintf("%s[%d]", path, i))
				}
			case json.Number:
				if text, ok := b.(string); !ok || text != original.String() {
					t.Fatalf("%s not exact: %v / %v", path, a, b)
				}
			default:
				if !reflect.DeepEqual(a, b) {
					t.Fatalf("%s changed: %v / %v", path, a, b)
				}
			}
		}
		compare(old["transactions"], exact["transactions"], "transactions")
		if !reflect.DeepEqual(old["pqMembers"], exact["pqMembers"]) || !reflect.DeepEqual(old["unresolved"], exact["unresolved"]) {
			t.Fatal("existing exact PQ/unknown fields changed")
		}
	})

	t.Run("loopback_negotiation_and_continuation", func(t *testing.T) {
		fixture := newTransactionHistoryPageFixture(t)
		server := httptest.NewServer(fixture.gateway.Handler())
		defer server.Close()
		client := &http.Client{Timeout: 5 * time.Second}
		defer client.CloseIdleConnections()
		account := "0x" + strings.Repeat("2", 40)
		base := "/accounts/" + account + "/activity"
		get := func(path string) (int, []byte) {
			t.Helper()
			response, err := client.Get(server.URL + path)
			if err != nil {
				t.Fatal(err)
			}
			defer response.Body.Close()
			body, err := io.ReadAll(io.LimitReader(response.Body, activityMaxResponse+1))
			if err != nil || len(body) > activityMaxResponse {
				t.Fatal("unbounded response", err)
			}
			return response.StatusCode, body
		}
		status, oldRaw := get(base)
		if status != 200 {
			t.Fatal(status, string(oldRaw))
		}
		var old accountActivityPage
		if json.Unmarshal(oldRaw, &old) != nil {
			t.Fatal(string(oldRaw))
		}
		oldEncoded, _ := json.Marshal(old)
		if !bytes.Equal(oldRaw, append(oldEncoded, '\n')) {
			t.Fatal("v1 wire bytes changed", string(oldRaw))
		}
		status, raw := get(base + "?view=exact-v2")
		if status != 200 {
			t.Fatal(status, string(raw))
		}
		var value map[string]any
		d := json.NewDecoder(bytes.NewReader(raw))
		d.UseNumber()
		if d.Decode(&value) != nil || value["version"] != "ynx-account-activity-observation-v2" || value["account"] != old.Account || value["completeness"] != "unknown" {
			t.Fatal(string(raw))
		}
		rows, ok := value["transactions"].([]any)
		if !ok || len(rows) != 1 {
			t.Fatal(string(raw))
		}
		row := rows[0].(map[string]any)
		if row["hash"] != old.Transactions[0].Hash || row["amount"] != fmt.Sprint(old.Transactions[0].Amount) || row["fee"] != fmt.Sprint(old.Transactions[0].Fee) || row["nonce"] != fmt.Sprint(old.Transactions[0].Nonce) {
			t.Fatal("actual gateway transaction changed", string(raw))
		}
		next, ok := value["nextPageURL"].(string)
		if !ok || next == "" {
			t.Fatal("missing v2 continuation")
		}
		continuation, err := url.Parse(next)
		if err != nil || continuation.IsAbs() || continuation.Host != "" || continuation.Path != base || continuation.Query().Get("view") != "exact-v2" {
			t.Fatal("v2 continuation changed origin or format", next, err)
		}
		status, second := get(next)
		if status != 200 || !bytes.Contains(second, []byte(`"version":"ynx-account-activity-observation-v2"`)) {
			t.Fatal(status, string(second))
		}
		for _, mutate := range []func(url.Values){func(q url.Values) { q.Del("view") }, func(q url.Values) { q.Set("view", "other") }, func(q url.Values) { q.Add("view", "exact-v2") }} {
			u := *continuation
			q := u.Query()
			mutate(q)
			u.RawQuery = q.Encode()
			if status, body := get(u.String()); status == 200 {
				t.Fatal("changed format accepted", string(body))
			}
		}
		oldNext, err := url.Parse(old.NextPageURL)
		if err != nil {
			t.Fatal(err)
		}
		q := oldNext.Query()
		q.Set("view", "exact-v2")
		oldNext.RawQuery = q.Encode()
		if status, body := get(oldNext.String()); status == 200 {
			t.Fatal("v1 continuation silently changed format", string(body))
		}
		for _, suffix := range []string{"?view=", "?view=exact-v3", "?view=exact-v2&view=exact-v2", "?view=exact-v2;foo=bar", "?view=exact-v2&bad;key=x", "?view=exact-v2&bad=%zz"} {
			if status, body := get(base + suffix); status != 400 {
				t.Fatal("invalid view accepted", status, string(body))
			}
		}
		if status, body := get(base + "?view=exact%2Dv2"); status != 200 {
			t.Fatal("valid percent encoding rejected", status, string(body))
		}
	})
}
