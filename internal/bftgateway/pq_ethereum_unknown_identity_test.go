package bftgateway

import (
	"bytes"
	"testing"

	"github.com/JiahaoAlbus/YNX-Chain/internal/consensus"
)

// The index is an independent configured-RPC read, not a signing callback.
// On any inconsistent response, keep the caller's original read identity and
// UNKNOWN state without issuing a second transaction submission.
func TestPQEthereumUnknownPreservesRequestedReadIdentity(t *testing.T) {
	f, m, server, _, _ := newEthereumGateway(t)
	wire := gatewayEthereumWire(t, f, gatewayEthereumIntent(f, 0, 1), 2)
	setGatewayEthereum(t, m, wire, 4)
	code, original := ethereumHTTP(t, server.URL+"/transactions/pq/ethereum/broadcast", "application/octet-stream", wire)
	if code != 200 || !original.Committed || !original.Submitted {
		t.Fatalf("synthetic original not committed: %d %s", code, original.Error)
	}
	otherWire := gatewayEthereumWire(t, f, gatewayEthereumIntent(f, 0, 2), 2)
	otherEnvelope, err := consensus.EncodePQTransaction(consensus.PQEthereumValueType, otherWire)
	if err != nil || bytes.Equal(otherEnvelope, original.Transport) {
		t.Fatal("failed to construct independent synthetic envelope", err)
	}
	for _, tc := range []struct {
		name string
		tx   []byte
	}{
		{"empty", nil},
		{"malformed", []byte("invalid original envelope")},
		{"other-valid-envelope", otherEnvelope},
	} {
		for _, route := range []struct {
			name, path, native, abci, readback, abciReadback string
		}{
			{"native", original.ReadbackURL, original.NativeTransactionHash, "", original.ReadbackURL, ""},
			{"abci", original.ABCIReadbackURL, "", original.ABCITransactionHash, "", original.ABCIReadbackURL},
		} {
			t.Run(tc.name+"_"+route.name, func(t *testing.T) {
				m.mu.Lock()
				m.lookupMutation = func(tx *cometTx) { tx.Tx = bytes.Clone(tc.tx) }
				m.mu.Unlock()
				defer func() { m.mu.Lock(); m.lookupMutation = nil; m.mu.Unlock() }()
				status, result := ethereumHTTP(t, server.URL+route.path, "", nil)
				if status != 202 || result.Status != "unknown" || result.Committed || result.Submitted || result.Original != nil || result.Error == "" ||
					result.NativeTransactionHash != route.native || result.ABCITransactionHash != route.abci || result.ReadbackURL != route.readback || result.ABCIReadbackURL != route.abciReadback || len(result.Wire) != 0 || len(result.Transport) != 0 {
					t.Fatalf("UNKNOWN lost or substituted the requested read identity: HTTP %d status=%q native=%q abci=%q", status, result.Status, result.NativeTransactionHash, result.ABCITransactionHash)
				}
			})
		}
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.posts != 1 {
		t.Fatalf("original read unexpectedly resubmitted: %d", m.posts)
	}
}
