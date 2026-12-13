#include "NativePQCustody.h"
#include "NativeBackupFormat.h"
#include "OriginalWireV2.h"
#include <algorithm>
#include <map>
#include <memory>
#include <mutex>
#include <thread>
#include <limits>
using namespace ynx::auth::android_ordinary;
namespace {
struct Owner{
 OpenedBackup backup;std::thread::id thread=std::this_thread::get_id();
 bool retired=false,selected=false,primitiveEntered=false,closed=false;
 int32_t first=0,closeResult=0,status=-1;uint32_t cleanup=0;size_t length=0;
 std::vector<uint8_t> member;
 explicit Owner(OpenedBackup b):backup(std::move(b)){}
 void sameThread(){if(thread!=std::this_thread::get_id())throw Failure(6);}
 void current(){sameThread();if(closed||retired)throw Failure(6);if(first)throw Failure(first);}
 int32_t close(){sameThread();if(closed)return closeResult;retired=true;wipe(backup.keys.bytes.data(),backup.keys.bytes.size());closed=true;closeResult=first;return closeResult;}
};
std::mutex ownersLock;std::map<uint64_t,std::shared_ptr<Owner>> owners;uint64_t nextID=1;
std::shared_ptr<Owner> owned(uint64_t id){std::lock_guard<std::mutex>l(ownersLock);auto it=owners.find(id);if(!id||it==owners.end())throw Failure(6);auto result=it->second;result->sameThread();return result;}
bool overlap(const void*a,size_t n,const void*b,size_t m){auto x=reinterpret_cast<uintptr_t>(a),y=reinterpret_cast<uintptr_t>(b);if(n>UINTPTR_MAX-x||m>UINTPTR_MAX-y)return true;return n&&m&&x<y+m&&y<x+n;}
bool aligned(const void*p,size_t n){return p&&reinterpret_cast<uintptr_t>(p)%n==0;}
template<class F>int32_t boundary(F call){try{return call();}catch(const Failure&e){return e.code;}catch(...){return 1;}}
}
extern "C" int32_t ynx_auth_pq_native_open_v1(const uint8_t*w,size_t wn,const uint8_t*c,size_t cn,const uint8_t*b,size_t bn,uint32_t purpose,uint64_t*out){return boundary([&]()->int32_t{
 if(!aligned(out,alignof(uint64_t))||*out||!w||!wn||wn>196608||!c||cn!=43||!b||!bn||bn>8192||overlap(out,8,w,wn)||overlap(out,8,c,cn)||overlap(out,8,b,bn))return 1;
 if(purpose!=1)return 7;
 auto owner=std::make_shared<Owner>(decodeOriginalBackup(w,wn,c,cn,b,bn));
 std::lock_guard<std::mutex>l(ownersLock);if(owners.size()>=256||nextID==UINT64_MAX)return 2;auto id=nextID++;owners.emplace(id,owner);*out=id;return 0;
});}
extern "C" int32_t ynx_auth_pq_native_current_v1(uint64_t id){return boundary([&]{owned(id)->current();return 0;});}
extern "C" int32_t ynx_auth_pq_native_retire_v1(uint64_t id){return boundary([&]{owned(id)->retired=true;return 0;});}
extern "C" int32_t ynx_auth_pq_native_assert_binding_v1(uint64_t id,const uint8_t*b,size_t n){return boundary([&]{auto o=owned(id);o->current();if(!b||!n||n>8192)return 2;if(o->backup.binding.canonical.size()!=n||!std::equal(b,b+n,o->backup.binding.canonical.begin()))return 4;o->current();return 0;});}
extern "C" int32_t ynx_auth_pq_native_closed_witness_v1(uint64_t id,uint32_t*out){return boundary([&]{if(!aligned(out,4))return 1;auto o=owned(id);*out=o->closed?1:0;return 0;});}
extern "C" int32_t ynx_auth_pq_native_close_v1(uint64_t id){return boundary([&]{return owned(id)->close();});}
extern "C" int32_t ynx_auth_pq_native_release_closed_v1(uint64_t id){return boundary([&]{auto o=owned(id);if(!o->closed||(o->primitiveEntered&&o->cleanup!=1&&o->cleanup!=2))return 6;std::lock_guard<std::mutex>l(ownersLock);auto it=owners.find(id);if(it==owners.end()||it->second!=o)return 6;owners.erase(it);return 0;});}
extern "C" uint32_t ynx_auth_pq_native_capabilities_v1(){return 1;}
namespace ynx::mobilepq::original {
int32_t signOriginalV2(YNXMobilePQCapture* capture,uint64_t id){return boundary([&]()->int32_t{
 auto o=owned(id);o->current();if(o->selected)return 8;
 try{
  // Reserve output first. The outer journal's SIGN_ENTERED is already durable.
  o->member.resize(YNX_TRANSACTION_BATCH_MEMBER_CAPACITY_V1);
  Context held;
  if(auto rc=transactionOriginal(capture,id,held))throw Failure(rc);
  const auto& b=o->backup.binding;
  auto& secret=o->backup.keys.bytes;
  if(secret.size()!=204||held.network!=b.network||held.owner!=b.owner||
     held.pkA!=b.pkA||held.pkB!=b.pkB||!held.outerMember.empty())throw Failure(4);
  auto req=requestFor(held);
  YNXTransactionKeyBorrowV2 borrow{sizeof(YNXTransactionKeyBorrowV2),
    {secret.data(),54},{secret.data()+54,150},wire(b.pkA),wire(b.pkB)};
  YNXTransactionOutcomeV2 result{0,YNX_TRANSACTION_ORIGINAL_UNKNOWN_V2,0};
  o->current();
  o->selected=true;o->primitiveEntered=true;
  const auto rc=YNXTransactionBatchSignOnceV2(&req,&borrow,o->member.data(),o->member.size(),&result);
  wipe(secret.data(),secret.size());
  // A lost persistence ACK can carry original_status=0 but returns UNKNOWN.
  // Never cache it as a successful Member or select a second primitive.
  o->cleanup=result.original_cleanup;
  o->status=freshStatus(rc,result);
  if(o->status)throw Failure(100+std::max(0,std::min(o->status,11)));
  o->length=result.member_length;
  o->current();return 0;
 }catch(const Failure&e){wipe(o->backup.keys.bytes.data(),o->backup.keys.bytes.size());if(!o->first)o->first=e.code;throw;}
 catch(...){wipe(o->backup.keys.bytes.data(),o->backup.keys.bytes.size());if(!o->first)o->first=1;throw;}
});}

// transactionOriginal returns six spans borrowed from the Auth capture. A
// shallow copy could compare a changed operation with itself. Pin their bytes
// before Core reads them; the other Context fields already own their data.
namespace {
struct ReadInputs {
 Buffer operation,review,message,policy,version,height;
 static bool pin(YNXMobilePQSpan& span,Buffer& storage,size_t max){
  if(!span.bytes||!span.length||span.length>max)return false;
  storage.assign(span.bytes,span.bytes+span.length);
  span={storage.data(),storage.size()};
  return true;
 }
 bool pinAll(Context& c){
  return pin(c.operation,operation,128)&&pin(c.review,review,8388608)&&
   pin(c.message,message,YNX_TRANSACTION_BATCH_MESSAGE_MAX_V1)&&
   pin(c.policy,policy,YNX_TRANSACTION_BATCH_POLICY_MAX_V1)&&
   pin(c.version,version,20)&&pin(c.height,height,20);
 }
 static bool same(const Buffer& bytes,YNXMobilePQSpan span){
  return span.bytes&&bytes.size()==span.length&&std::equal(bytes.begin(),bytes.end(),span.bytes);
 }
 bool unchanged(const Context& first,const Context& last)const{
  return first.fd==last.fd&&first.device==last.device&&first.inode==last.inode&&
   first.readback.host==last.readback.host&&first.readback.spkiSHA256==last.readback.spkiSHA256&&
   first.readback.networkID==last.readback.networkID&&first.readback.nativeChainID==last.readback.nativeChainID&&
   first.chain==last.chain&&first.network==last.network&&first.owner==last.owner&&
   first.pkA==last.pkA&&first.pkB==last.pkB&&first.outerMember==last.outerMember&&
   same(operation,last.operation)&&same(review,last.review)&&same(message,last.message)&&
   same(policy,last.policy)&&same(version,last.version)&&same(height,last.height);
 }
};
}
int32_t readOriginalV2(YNXMobilePQCapture* capture,Buffer& member,bool& allowRetainedSubmission,gateway::Destination& readback,Buffer& operation){
 operation.clear();
 readback={};
 allowRetainedSubmission=false;
 return boundary([&]()->int32_t{
 if(!member.empty())return 1;
 Buffer data(YNX_TRANSACTION_BATCH_MEMBER_CAPACITY_V1);
 Context held;
 if(auto rc=transactionOriginal(capture,0,held))return rc;
 ReadInputs pinned;
 if(!pinned.pinAll(held))return YNX_TRANSACTION_ORIGINAL_UNKNOWN_V2;
 auto req=requestFor(held);
 YNXTransactionOutcomeV2 result{0,YNX_TRANSACTION_ORIGINAL_UNKNOWN_V2,0};
 const auto rc=YNXTransactionBatchReadOriginalV2(&req,data.data(),data.size(),&result);
 // Check even on a Core miss. Only a stable, already submitted original may
 // read a pre-V2 receipt. A conflict, revoked source or observed failed sign
 // must never be treated as a missing V2 record.
 Context after;
 if(auto e=transactionOriginal(capture,0,after))return e;
 if(!pinned.unchanged(held,after))return YNX_TRANSACTION_ORIGINAL_UNKNOWN_V2;
 if(!observed(rc,result,data,held.outerMember)){
  allowRetainedSubmission=rc==YNX_TRANSACTION_ORIGINAL_UNKNOWN_V2&&
   result.original_status==YNX_TRANSACTION_ORIGINAL_UNKNOWN_V2&&!result.member_length&&
   result.original_cleanup==YNX_TRANSACTION_CLEANUP_NOT_REQUIRED_V1&&!held.outerMember.empty();
  return YNX_TRANSACTION_ORIGINAL_UNKNOWN_V2;
 }
 // Propagate only the original bytes retained across both live checks.
 // The capture actor derives a public, domain-separated comparison digest.
 operation=std::move(pinned.operation);
 readback=std::move(held.readback);
 member=std::move(data);
 return 0;
});}
}
extern "C" int32_t ynx_auth_pq_native_copy_outcome_v1(uint64_t id,uint8_t*out,size_t capacity,size_t*length,int32_t*status,uint32_t*cleanup,uint32_t*selected){return boundary([&]{
 if(capacity>98304||!aligned(length,alignof(size_t))||!aligned(status,4)||!aligned(cleanup,4)||!aligned(selected,4)||((out==nullptr)!=(capacity==0)))return 1;
 const void*ptrs[]={length,status,cleanup,selected,out};size_t sizes[]={sizeof(size_t),4,4,4,capacity};
 for(size_t i=0;i<5;++i)for(size_t j=i+1;j<5;++j)if(overlap(ptrs[i],sizes[i],ptrs[j],sizes[j]))return 1;
 auto o=owned(id);const size_t n=o->status==0&&o->cleanup==2&&o->length&&o->length<=o->member.size()?o->length:0;
 if(out&&capacity<n)return 2;if(out&&n)std::copy_n(o->member.data(),n,out);*length=n;*status=o->status;*cleanup=o->cleanup;*selected=o->selected?1:0;return 0;
});}
// Android ordinary build has no account-birth role. Refuse BEFORE any secret IO.
extern "C" int32_t ynx_auth_pq_native_open_initial_v1(const uint8_t*,size_t,const uint8_t*,size_t,const uint8_t*,size_t,const uint8_t*,size_t,const uint8_t*,size_t,const uint8_t*,size_t,uint64_t,const uint8_t*,size_t,uint64_t*){return 7;}
extern "C" int32_t ynx_auth_pq_native_account_initial_once_v1(uint64_t){return 7;}
