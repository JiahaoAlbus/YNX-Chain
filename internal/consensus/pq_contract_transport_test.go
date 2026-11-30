package consensus

import (
	"bytes"
	"encoding/json"
	"reflect"
	"strings"
	"testing"

	"github.com/JiahaoAlbus/YNX-Chain/internal/ynxauth"
	"github.com/JiahaoAlbus/YNX-Chain/internal/ynxbatch"
)

func pqSignedContractCallTransport(t testing.TB) ([]byte, []byte, ynxauth.Action) {
	t.Helper()
	const owner = "0x1111111111111111111111111111111111111111"
	network := []byte(strings.Repeat("n", 32))
	payload, err := ynxauth.EncodeActionPayload(ynxauth.ActionContractExecute, ynxauth.ContractExecutePayload{
		Name: ynxauth.ContractCounterName, Target: "0x2222222222222222222222222222222222222222",
		SourceHash: strings.Repeat("1", 64), CompilerConfigHash: strings.Repeat("2", 64),
		DeployedBytecodeHash: strings.Repeat("3", 64), ExpectedStorageCommitment: strings.Repeat("4", 64),
		Calldata: "0x7cf5dab0" + strings.Repeat("0", 63) + "1",
	})
	if err != nil {
		t.Fatal(err)
	}
	action := ynxauth.Action{ChainID: network, NativeChainID: 6423, Owner: owner, Kind: ynxauth.ActionContractExecute,
		Payload: payload, Nonce: 2, Fee: ynxauth.ContractExecuteFee}
	message, err := action.SigningBytes()
	if err != nil {
		t.Fatal(err)
	}
	key, _, err := ynxbatch.KeyGen()
	if err != nil {
		t.Fatal(err)
	}
	defer key.Destroy()
	batch, err := ynxbatch.BatchSign(key, ynxbatch.Metadata{ChainID: network, Owner: owner, Purpose: ynxauth.TransactionPurpose},
		[][]byte{message}, ynxbatch.SignOptions{Optimized: true})
	if err != nil {
		t.Fatal(err)
	}
	defer batch.Discard()
	member, err := ynxbatch.Extract(batch, 0)
	if err != nil {
		t.Fatal(err)
	}
	wire, err := ynxbatch.EncodeMember(member)
	if err != nil {
		t.Fatal(err)
	}
	raw, err := EncodePQContractTransaction(wire, "", nil)
	if err != nil {
		t.Fatal(err)
	}
	return raw, wire, action
}

func BenchmarkDecodePQContractCallTransport(b *testing.B) {
	raw, wire, _ := pqSignedContractCallTransport(b)
	b.ReportAllocs()
	b.SetBytes(int64(len(raw)))
	for b.Loop() {
		_, got, action, err := DecodePQContractTransaction(raw)
		if err != nil || len(got) != len(wire) || action.Kind != ynxauth.ActionContractExecute {
			b.Fatalf("decode valid contract call: %v", err)
		}
	}
}

func TestPQContractCallTransportPreservesOriginalBytes(t *testing.T) {
	original, wire, action := pqSignedContractCallTransport(t)
	envelope, recoveredWire, recoveredAction, err := DecodePQContractTransaction(original)
	if err != nil || !bytes.Equal(recoveredWire, wire) || !reflect.DeepEqual(recoveredAction, action) {
		t.Fatalf("original contract member changed at decode: %v", err)
	}
	canonical, err := EncodePQContractTransaction(recoveredWire, envelope.Source, envelope.Material)
	if err != nil || !bytes.Equal(canonical, original) ||
		SignedTransactionHash(canonical) != SignedTransactionHash(original) ||
		SignedTransactionHash(recoveredWire) != SignedTransactionHash(wire) {
		t.Fatalf("original contract transport changed after encoding: %v", err)
	}
	upper := envelope
	upper.WireHex = strings.ToUpper(upper.WireHex)
	noncanonical, err := json.Marshal(upper)
	if err != nil {
		t.Fatal(err)
	}
	if _, _, _, err := DecodePQContractTransaction(noncanonical); err == nil || err.Error() != "noncanonical PQ contract envelope" {
		t.Fatalf("uppercase display spelling lost its original refusal: %v", err)
	}
	withSpace := append(bytes.Clone(original), '\n')
	if _, _, _, err := DecodePQContractTransaction(withSpace); err == nil || err.Error() != "noncanonical PQ contract transport" {
		t.Fatalf("noncanonical file framing lost its original refusal: %v", err)
	}
}
