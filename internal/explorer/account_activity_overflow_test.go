package explorer

import (
	"context"
	"encoding/json"
	"errors"
	"math"
	"net/http"
	"net/http/httptest"
	"reflect"
	"testing"

	"github.com/JiahaoAlbus/YNX-Chain/internal/chain"
)

func TestAccountActivityRejectsUnrepresentableTotals(t *testing.T) {
	const account = "0x7e5f4552091a69125d5dfcb7b8c2659029395bdf"
	incoming := func(amount int64) chain.Transaction { return chain.Transaction{To: account, Amount: amount} }
	outgoing := func(amount, fee int64) chain.Transaction {
		return chain.Transaction{From: account, Amount: amount, Fee: fee}
	}
	tests := []struct {
		name     string
		txs      []chain.Transaction
		want     FundsFlow
		overflow bool
	}{
		{"normal", []chain.Transaction{incoming(100), outgoing(30, 1)}, FundsFlow{InboundYNXT: 100, OutboundYNXT: 31, NetYNXT: 69, IncomingTxs: 1, OutgoingTxs: 1}, false},
		{"max boundary", []chain.Transaction{incoming(math.MaxInt64)}, FundsFlow{InboundYNXT: math.MaxInt64, NetYNXT: math.MaxInt64, IncomingTxs: 1}, false},
		{"min boundary", []chain.Transaction{incoming(math.MinInt64)}, FundsFlow{InboundYNXT: math.MinInt64, NetYNXT: math.MinInt64, IncomingTxs: 1}, false},
		{"single amount plus fee overflow", []chain.Transaction{outgoing(math.MaxInt64, 1)}, FundsFlow{}, true},
		{"single amount plus fee underflow", []chain.Transaction{outgoing(math.MinInt64, -1)}, FundsFlow{}, true},
		{"inbound accumulation overflow", []chain.Transaction{incoming(math.MaxInt64), incoming(1)}, FundsFlow{}, true},
		{"inbound accumulation underflow", []chain.Transaction{incoming(math.MinInt64), incoming(-1)}, FundsFlow{}, true},
		{"outbound accumulation overflow", []chain.Transaction{outgoing(math.MaxInt64, 0), outgoing(1, 0)}, FundsFlow{}, true},
		{"outbound accumulation underflow", []chain.Transaction{outgoing(math.MinInt64, 0), outgoing(-1, 0)}, FundsFlow{}, true},
		{"net subtraction overflow", []chain.Transaction{incoming(math.MaxInt64), outgoing(-1, 0)}, FundsFlow{}, true},
		{"net subtraction underflow", []chain.Transaction{incoming(math.MinInt64), outgoing(1, 0)}, FundsFlow{}, true},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			index := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				_ = json.NewEncoder(w).Encode(AccountActivity{Transactions: tc.txs, CursorVersion: 1, TruthfulStatus: "canonical-indexed-account-activity"})
			}))
			defer index.Close()
			service, err := New(Config{RPCURL: index.URL, IndexerURL: index.URL})
			if err != nil {
				t.Fatal(err)
			}
			result, err := service.AccountActivity(context.Background(), account, 25, "")
			if tc.overflow {
				if !errors.Is(err, ErrAccountActivityOverflow) || !reflect.DeepEqual(result, AccountActivity{}) {
					t.Fatalf("overflow returned partial or wrong result: %+v %v", result, err)
				}
				// The actual public handler must reject the whole page rather than
				// serializing wrapped or partially accumulated fundsFlow values.
				w := httptest.NewRecorder()
				NewServer(service).Handler().ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/accounts/"+account+"/activity", nil))
				if w.Code != http.StatusBadGateway {
					t.Fatalf("overflow response: %d %s", w.Code, w.Body.String())
				}
				var body map[string]any
				if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
					t.Fatal(err)
				}
				if _, exists := body["fundsFlow"]; exists {
					t.Fatalf("partial fundsFlow escaped: %s", w.Body.String())
				}
				return
			}
			if err != nil || result.Flow != tc.want {
				t.Fatalf("unexpected result: %+v, err %v", result.Flow, err)
			}
		})
	}
}
