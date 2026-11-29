package main

import (
	"bytes"
	"reflect"
	"runtime"
	"strconv"
	"strings"
	"testing"
	"unsafe"

	"github.com/JiahaoAlbus/YNX-Chain/internal/ynxauth"
)

// Exercise the same preflight called by the original C export; no signing or
// source/holder creation occurs. All keys and messages are synthetic fixtures.
func TestTransactionPolicyBoundedPreflight(t *testing.T) {
	in, state, _ := transactionFixture(t)
	original := state.Records[0]
	state.Records = make([]ynxauth.Record, ynxauth.MaxWalletPolicyProjectionRecords)
	for i := range state.Records {
		r := ynxauth.Record{AlgorithmVersion: original.AlgorithmVersion, Owner: in.expected.Owner, PKA: bytes.Clone(in.expected.PKA), PKB: bytes.Clone(in.expected.PKB), Revision: uint64(i + 1), RegisteredAt: uint64(2*i + 1), ActiveFrom: uint64(2*i + 2), LedgerNonce: uint64(i + 1)}
		state.Records[i] = r
	}
	var err error
	in.policy, err = ynxauth.EncodeWalletPolicyProjection(state, in.expected.Owner)
	if err != nil {
		t.Fatal(err)
	}
	in.expected.KeyVersion = strconv.Itoa(len(state.Records))
	in.expected.ExecutionHeight = strconv.Itoa(len(state.Records) * 2)
	if _, code := prepareTransaction(in, txMemberCapacity); code != resultOK {
		t.Fatalf("maximum valid history rejected: %v", code)
	}
	in.policy = []byte(`{"records":[` + strings.Repeat("{},", 32767) + `{}]}`)
	if _, code := prepareTransaction(in, txMemberCapacity); code != resultPublicBinding {
		t.Fatalf("oversized history result=%v", code)
	}
	t.Run("original C export refuses without writing member", func(t *testing.T) {
		span := func(data []byte) walletAliasSpan {
			return walletAliasSpan{unsafe.Pointer(&data[0]), uintptr(len(data))}
		}
		owner, revision, height := []byte(in.expected.Owner), []byte(in.expected.KeyVersion), []byte(in.expected.ExecutionHeight)
		privateA, privateB := make([]byte, 54), make([]byte, 150)
		req := &walletAliasTxRequest{Version: 1, Size: unsafe.Sizeof(walletAliasTxRequest{}), Message: span(in.message), Policy: span(in.policy),
			Expected: walletAliasTxExpected{span(in.expected.NetworkID), span(owner), in.expected.NativeChainID, span(revision), span(height), span(in.expected.PKA), span(in.expected.PKB)},
			PrivateA: span(privateA), PrivateB: span(privateB), PublicA: span(in.expected.PKA), PublicB: span(in.expected.PKB)}
		buffer := bytes.Repeat([]byte{0xa5}, txMemberCapacity)
		before := bytes.Clone(buffer)
		length, cleanup := uintptr(777), uint32(999)
		f := reflect.ValueOf(YNXTransactionBatchSignV1)
		if reflect.TypeOf(req).Elem().Size() != f.Type().In(0).Elem().Size() {
			t.Fatal("fixture ABI extent differs")
		}
		args := []reflect.Value{reflect.NewAt(f.Type().In(0).Elem(), unsafe.Pointer(req)),
			reflect.NewAt(f.Type().In(1).Elem(), unsafe.Pointer(&buffer[0])), reflect.ValueOf(uintptr(txMemberCapacity)).Convert(f.Type().In(2)),
			reflect.NewAt(f.Type().In(3).Elem(), unsafe.Pointer(&length)), reflect.NewAt(f.Type().In(4).Elem(), unsafe.Pointer(&cleanup))}
		got := resultCode(f.Call(args)[0].Int())
		runtime.KeepAlive(req)
		runtime.KeepAlive(in)
		runtime.KeepAlive(owner)
		runtime.KeepAlive(revision)
		runtime.KeepAlive(height)
		runtime.KeepAlive(privateA)
		runtime.KeepAlive(privateB)
		if got != resultPublicBinding || length != 0 || cleanup != uint32(cleanupNotRequired) || !bytes.Equal(buffer, before) {
			t.Fatalf("ABI result=%v length=%d cleanup=%d member_modified=%t", got, length, cleanup, !bytes.Equal(buffer, before))
		}
	})
}
