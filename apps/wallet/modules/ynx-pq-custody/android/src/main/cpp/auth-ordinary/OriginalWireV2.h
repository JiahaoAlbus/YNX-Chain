#pragma once
#include "AndroidOriginalV2.h"
#include "tx_original.h"

namespace ynx::mobilepq::original {
static inline YNXTransactionBytesV1 wire(const Buffer& b){return {b.data(),b.size()};}
static inline YNXTransactionBytesV1 wire(YNXMobilePQSpan b){return {b.bytes,b.length};}
static inline YNXTransactionOriginalRequestV2 requestFor(const Context& held){
 YNXTransactionOriginalRequestV2 req{};
 req.abi_version=YNX_TRANSACTION_ORIGINAL_ABI_V2;
 req.struct_size=sizeof(req);
 req.profile_fd=held.fd;
 req.profile_device=held.device;
 req.profile_inode=held.inode;
 req.operation_id=wire(held.operation);
 req.review_original=wire(held.review);
 req.message_original=wire(held.message);
 req.policy_original=wire(held.policy);
 req.expected={wire(held.network),wire(held.owner),held.chain,wire(held.version),
               wire(held.height),wire(held.pkA),wire(held.pkB)};
 return req;
}
static inline bool complete(const YNXTransactionOutcomeV2& result){
 return result.original_status==YNX_TRANSACTION_OK_V1 &&
   result.original_cleanup==YNX_TRANSACTION_CLEANUP_LOGICAL_COMPLETE_V1 &&
   result.member_length>0 && result.member_length<=YNX_TRANSACTION_BATCH_MEMBER_CAPACITY_V1;
}
static inline int32_t freshStatus(int32_t rc,const YNXTransactionOutcomeV2& result){
 if(rc)return rc;
 return complete(result)?0:YNX_TRANSACTION_ORIGINAL_UNKNOWN_V2;
}
static inline bool observed(int32_t rc,const YNXTransactionOutcomeV2& result,
                     Buffer& data,const Buffer& retained){
 if(rc!=YNX_TRANSACTION_ORIGINAL_OBSERVED_V2||!complete(result)||
    data.size()!=YNX_TRANSACTION_BATCH_MEMBER_CAPACITY_V1)return false;
 data.resize(result.member_length);
 return retained.empty()||data==retained;
}
}
