//go:build ynx_original_cabi_probe && (darwin || linux)

package main

/*
#include <stdlib.h>
#include "../../consumer/ynx_wallet_original_read.h"
*/
import "C"

import (
	"bytes"
	"unsafe"

	"github.com/JiahaoAlbus/YNX-Chain/internal/ynxbatch"
)

// Test driver only. Cross both exported C functions with real C allocations.
// Nothing is linked into the ordinary archive from this file.
func probeOriginal(in txInputs, c originalContext, key *ynxbatch.KeyMaterial, overlap bool) (originalResult, resultCode) {
	var owned [][]byte
	defer func() {
		for _, b := range owned {
			clear(b)
			C.free(unsafe.Pointer(&b[0]))
		}
	}()
	span := func(b []byte) C.YNXTransactionBytesV1 {
		p := C.CBytes(b)
		owned = append(owned, unsafe.Slice((*byte)(p), len(b)))
		return C.YNXTransactionBytesV1{bytes: (*C.uint8_t)(p), length: C.size_t(len(b))}
	}
	e := in.expected
	req := C.YNXTransactionOriginalRequestV2{abi_version: 2, struct_size: C.sizeof_YNXTransactionOriginalRequestV2,
		profile_fd: C.int32_t(c.fd), profile_device: C.uint64_t(c.device), profile_inode: C.uint64_t(c.inode),
		operation_id: span(c.operation), review_original: span(c.review), message_original: span(in.message), policy_original: span(in.policy),
		expected: C.YNXTransactionExpectedV1{network_id: span(e.NetworkID), owner: span([]byte(e.Owner)), native_chain_id: C.uint64_t(e.NativeChainID), key_version: span([]byte(e.KeyVersion)), execution_height: span([]byte(e.ExecutionHeight)), pk_a: span(e.PKA), pk_b: span(e.PKB)}}
	buf := bytes.Repeat([]byte{0xbd}, txMemberCapacity)
	dest := (*C.uint8_t)(unsafe.Pointer(&buf[0]))
	outcome := C.YNXTransactionOutcomeV2{original_status: C.YNX_TRANSACTION_ORIGINAL_UNKNOWN_V2}
	out := &outcome
	var status C.int32_t
	if key != nil {
		k := C.YNXTransactionKeyBorrowV2{struct_size: C.sizeof_YNXTransactionKeyBorrowV2, pkcs8_a: span(key.PKCS8A), pkcs8_b: span(key.PKCS8B), pk_a: span(key.PKA), pk_b: span(key.PKB)}
		if overlap {
			out = (*C.YNXTransactionOutcomeV2)(unsafe.Pointer(k.pkcs8_a.bytes))
		}
		status = C.YNXTransactionBatchSignOnceV2(&req, &k, dest, txMemberCapacity, out)
		if !bytes.Equal(unsafe.Slice((*byte)(unsafe.Pointer(k.pkcs8_a.bytes)), int(k.pkcs8_a.length)), key.PKCS8A) {
			panic("input borrow modified")
		}
	} else if overlap {
		status = C.YNXTransactionBatchReadOriginalV2(&req, dest, txMemberCapacity, (*C.YNXTransactionOutcomeV2)(unsafe.Pointer(dest)))
	} else {
		view := C.YNXWalletObserveOriginalV2(&req, dest, txMemberCapacity)
		status = view.read_status
		outcome.member_length = view.retained_length
		outcome.original_status = view.original_status
		outcome.original_cleanup = view.original_cleanup
		want := C.YNX_WALLET_UNKNOWN_V2
		if status == C.YNX_TRANSACTION_ORIGINAL_OBSERVED_V2 {
			want = C.YNX_WALLET_RETAINED_FAILURE_V2
			if view.original_status == 0 {
				want = C.YNX_WALLET_RETAINED_MEMBER_V2
			}
		}
		if int(view.kind) != want {
			panic("read-only consumer changed disposition")
		}
	}
	if !bytes.Equal(buf[outcome.member_length:], bytes.Repeat([]byte{0xbd}, len(buf)-int(outcome.member_length))) {
		panic("member buffer changed beyond original output")
	}
	return originalResult{buf[:outcome.member_length], resultCode(outcome.original_status), cleanupCode(outcome.original_cleanup)}, resultCode(status)
}
