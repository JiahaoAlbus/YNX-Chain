//go:build darwin || linux

package main

/*
#include "tx_original.h"
*/
import "C"

import (
	"unsafe"

	"github.com/JiahaoAlbus/YNX-Chain/internal/ynxbatch"
)

// As in V1, layout errors must not write even a scalar: an invalid output
// may overlap the original secret borrow, public buffers, or descriptor.
func checkOriginalRequest(req *C.YNXTransactionOriginalRequestV2, key *C.YNXTransactionKeyBorrowV2, buffer *C.uint8_t, capacity C.size_t, out *C.YNXTransactionOutcomeV2) resultCode {
	if req == nil || buffer == nil || out == nil {
		return resultInvalidArgument
	}
	request := memoryRange{uintptr(unsafe.Pointer(req)), unsafe.Sizeof(*req)}
	if !request.valid() || request.start%unsafe.Alignof(*req) != 0 || uintptr(unsafe.Pointer(out))%unsafe.Alignof(*out) != 0 {
		return resultBounds
	}
	if req.abi_version != C.YNX_TRANSACTION_ORIGINAL_ABI_V2 || req.struct_size != C.size_t(unsafe.Sizeof(*req)) {
		return resultInvalidArgument
	}
	if capacity != txMemberCapacity {
		return resultCapacity
	}
	type span struct {
		value    C.YNXTransactionBytesV1
		min, max uintptr
	}
	spans := []span{
		{req.operation_id, 1, 128}, {req.review_original, 1, txOriginalReviewLimit},
		{req.message_original, 1, txMessageMaximum}, {req.policy_original, 1, txPolicyMaximum},
		{req.expected.network_id, 32, 32}, {req.expected.owner, 42, 42},
		{req.expected.key_version, 1, 20}, {req.expected.execution_height, 1, 20},
		{req.expected.pk_a, ynxbatch.PublicKeyASize, ynxbatch.PublicKeyASize},
		{req.expected.pk_b, ynxbatch.PublicKeyBSize, ynxbatch.PublicKeyBSize},
	}
	inputs := make([]memoryRange, 0, len(spans)+5)
	if key != nil {
		keys := memoryRange{uintptr(unsafe.Pointer(key)), unsafe.Sizeof(*key)}
		if !keys.valid() || keys.start%unsafe.Alignof(*key) != 0 {
			return resultBounds
		}
		if key.struct_size != C.size_t(unsafe.Sizeof(*key)) {
			return resultInvalidArgument
		}
		inputs = append(inputs, keys)
		spans = append(spans, span{key.pkcs8_a, ynxbatch.PKCS8ASize, ynxbatch.PKCS8ASize}, span{key.pkcs8_b, ynxbatch.PKCS8BSize, ynxbatch.PKCS8BSize},
			span{key.pk_a, ynxbatch.PublicKeyASize, ynxbatch.PublicKeyASize}, span{key.pk_b, ynxbatch.PublicKeyBSize, ynxbatch.PublicKeyBSize})
	}
	for _, s := range spans {
		if uintptr(s.value.length) < s.min || uintptr(s.value.length) > s.max {
			return resultBounds
		}
		inputs = append(inputs, transactionSpanRange(s.value))
	}
	return checkMemoryLayout(request, inputs, []memoryRange{
		{uintptr(unsafe.Pointer(buffer)), uintptr(capacity)},
		{uintptr(unsafe.Pointer(out)), unsafe.Sizeof(*out)},
	})
}

func transactionOriginalCall(req *C.YNXTransactionOriginalRequestV2, k *C.YNXTransactionKeyBorrowV2, buffer *C.uint8_t, capacity C.size_t, out *C.YNXTransactionOutcomeV2) (status C.int32_t) {
	if code := checkOriginalRequest(req, k, buffer, capacity, out); code != resultOK {
		return C.int32_t(code)
	}
	out.member_length = 0
	out.original_status = C.int32_t(txOriginalUnknown)
	out.original_cleanup = C.uint32_t(cleanupUnknown)
	var r originalResult
	defer func() {
		if recover() != nil {
			status = C.int32_t(txOriginalUnknown)
			out.member_length = 0
			out.original_status = C.int32_t(txOriginalUnknown)
			out.original_cleanup = C.uint32_t(cleanupUnknown)
		}
		clear(r.member)
	}()
	c := originalContext{int(req.profile_fd), uint64(req.profile_device), uint64(req.profile_inode), copyTransactionPublic(req.operation_id), copyTransactionPublic(req.review_original)}
	e := req.expected
	in := txInputs{copyTransactionPublic(req.message_original), copyTransactionPublic(req.policy_original),
		txExpected{NetworkID: copyTransactionPublic(e.network_id), Owner: string(copyTransactionPublic(e.owner)), NativeChainID: uint64(e.native_chain_id),
			KeyVersion: string(copyTransactionPublic(e.key_version)), ExecutionHeight: string(copyTransactionPublic(e.execution_height)),
			PKA: copyTransactionPublic(e.pk_a), PKB: copyTransactionPublic(e.pk_b)}}
	var key *ynxbatch.KeyMaterial
	if k != nil {
		key = &ynxbatch.KeyMaterial{PKCS8A: borrowTransaction(k.pkcs8_a), PKCS8B: borrowTransaction(k.pkcs8_b),
			PKA: borrowTransaction(k.pk_a), PKB: borrowTransaction(k.pk_b)}
	}
	var code resultCode
	r, code = originalTransaction(in, c, key)
	out.original_status = C.int32_t(r.code)
	out.original_cleanup = C.uint32_t(r.cleanup)
	if code == resultOK || code == txOriginalObserved {
		if r.code == resultOK {
			if r.cleanup != cleanupLogicalComplete || len(r.member) == 0 || len(r.member) > int(capacity) {
				return C.int32_t(txOriginalUnknown)
			}
			copy(unsafe.Slice((*byte)(unsafe.Pointer(buffer)), int(capacity)), r.member)
			out.member_length = C.size_t(len(r.member))
		}
	}
	return C.int32_t(code)
}

//export YNXTransactionBatchSignOnceV2
func YNXTransactionBatchSignOnceV2(req *C.YNXTransactionOriginalRequestV2, key *C.YNXTransactionKeyBorrowV2, buffer *C.uint8_t, capacity C.size_t, out *C.YNXTransactionOutcomeV2) C.int32_t {
	if key == nil {
		return C.int32_t(resultInvalidArgument)
	}
	return transactionOriginalCall(req, key, buffer, capacity, out)
}

//export YNXTransactionBatchReadOriginalV2
func YNXTransactionBatchReadOriginalV2(req *C.YNXTransactionOriginalRequestV2, buffer *C.uint8_t, capacity C.size_t, out *C.YNXTransactionOutcomeV2) C.int32_t {
	return transactionOriginalCall(req, nil, buffer, capacity, out)
}
