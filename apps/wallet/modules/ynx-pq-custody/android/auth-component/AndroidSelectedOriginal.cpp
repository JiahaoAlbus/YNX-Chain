// Compile in the SAME private Auth archive as MobileQualifiedOriginal.cpp.
// No caller-supplied account, path, key, locator, approval or time source.
// Public original files are DATA until the independently pinned Root,
// registered records and three Source18 statements have all been verified.
#include "MobileQualifiedOriginal.hpp"
#include "NativeAccountPicker.h"
#include "AndroidTransferReview.hpp"
#include "AndroidReviewBind.h"
#include "AndroidOriginalSubmit.h"
#include <cstring>
#include "SelectedAppDirectoryPrivate.h"
#include <chrono>
#include "AndroidOriginalDirectory.h"
#include <algorithm>
#include <limits>
#include <mutex>
#include <set>


namespace ynx::mobilepq::android_selection {
namespace q = ynx::auth::mobile::qualified;
namespace d = directories;
using namespace std::chrono;
namespace {
uint64_t wall() {
 return duration_cast<milliseconds>(system_clock::now().time_since_epoch()).count();
}
YNXMobileSelectedPublicSpan span(const std::string& value) {
 return {reinterpret_cast<const uint8_t*>(value.data()),value.size()};
}
struct Candidate {
 const q::ReviewedMobileRelease& row;
 Physical physical;
 std::shared_ptr<d::SelectedDirectoryInventory> inventory;
 std::shared_ptr<q::physical::HeldOriginals> held;
 q::SourceMetadata source;
 uint64_t last=0;
 steady_clock::time_point deadline;
 explicit Candidate(const q::ReviewedMobileRelease& r):row(r){}
 int32_t inspect(int parent,YNXMobilePQSelectedOriginal* token,bool registration) {
  const auto& spec=row.publicOriginals;
  if(!spec.canonicalPath.empty()||spec.borrowedNativeFD>=0||!row.journalDirectory.empty()||
     !row.registeredSlotDirectory.empty()||row.policy.platform!="android")return d::invalid;
  if(auto rc=physical.openRole(parent,1,row.policy.currentLocator,spec.device,spec.inode,spec.uid,spec.gid))return rc;
  if(registration){
   if(auto rc=d::SelectedDirectoryInventory::pinRegisteredSourceOnly(token,physical.dirs[0],inventory))return rc;
  }else{
   if(auto rc=physical.openRole(parent,2,row.journalLocator,row.journalDevice,row.journalInode,row.directoryUID,row.directoryGID))return rc;
   if(auto rc=physical.openRole(parent,3,row.registeredSlotLocator,row.slotDevice,row.slotInode,row.directoryUID,row.directoryGID))return rc;
   if(auto rc=d::SelectedDirectoryInventory::pin(token,physical.dirs,inventory))return rc;
  }
  // Pre-capture selection never opens the credential, backup or journal
  // records. Auth separately opens the entire original set after selection.
  auto copy=spec;
  copy.borrowedNativeFD=physical.dirs[0].directory_fd;
  copy.files={{"root.original",16384},{"enrollment.original",393216},{"profile.original",393216},
              {"current.original",393216},{"registered-root.original",8388608},
              {"registered-profile.original",8388608},{"registered-current.original",8388608},
              {"registered-subject.original",8388608}};
  if(!row.policy.originalRegistrationDigest.empty())
   copy.files.push_back({"registered-original-subject.original",8388608});
  if(!registration&&row.mode!=3){
   copy.files.push_back({"review.original",2097152});
   if(row.mode==1)copy.files.push_back({"message.original",8192});
  }
  auto opened=q::physical::openSelectedPublicOriginals(std::move(copy));
  held=opened.owner;
  if(opened.error||!held)return opened.error?opened.error:d::io;
  if(auto rc=physical.close())return rc;
  q::SourceOriginals bytes;
  if(held->copyCaptured("root.original",bytes.root)||
     held->copyCaptured("enrollment.original",bytes.enrollment)||
     held->copyCaptured("profile.original",bytes.profile)||
     held->copyCaptured("current.original",bytes.current))return d::changed;
  const char*keys[]={"registered-root.original","registered-profile.original",
                     "registered-current.original","registered-subject.original"};
  for(size_t i=0;i<4;i++)if(held->copyCaptured(keys[i],bytes.registered[i]))return d::changed;
  if(!row.policy.originalRegistrationDigest.empty()&&
     held->copyCaptured("registered-original-subject.original",bytes.originalRegisteredSubject))return d::changed;
  const auto began=steady_clock::now();
  last=wall();source=q::verifySourceOriginals(bytes,row.policy,last);
  if(source.mode!=row.mode||source.reference!=row.reference||source.expires<=last||
     source.expires-last>30000)return d::changed;
  deadline=began+milliseconds(source.expires-last);
  return current();
 }
 int32_t current(){
  if(!held||!inventory)return d::closed;
  if(auto rc=inventory->current())return rc;
  if(auto rc=held->current())return rc; // includes named identity and exact held bytes
  if(auto rc=inventory->current())return rc;
  auto now=wall();
  if(now<last||now>=source.expires||steady_clock::now()>=deadline)return d::changed;
  last=now;return 0;
 }
 int32_t close(){
  if(held){auto rc=held->close();if(!held->closed())return rc?rc:d::debt;held.reset();}
  if(inventory){auto rc=inventory->close();if(!inventory->isClosed())return rc?rc:d::debt;inventory.reset();}
  return physical.close();
 }
};
struct Owner {
 const std::thread::id actor=std::this_thread::get_id();
 const bool registration;
 const uint32_t mode;
 const TransferIntent expected;
 std::atomic<bool> retired{false};
 picker::SelectionEpoch epoch=picker::snapshot();
 std::unique_ptr<d::NativeApplicationDirectory> app;
 std::string application;
 std::vector<std::unique_ptr<Candidate>> candidates;
 Candidate* selected=nullptr;
 uint64_t ticket=0;
 review::Child approval,submission;
 bool claimAttempt=false,submitAttempt=false;
 std::string summary;
 int32_t first=0;
 bool closed=false;
 Owner(bool r,uint32_t m,const TransferIntent* request):registration(r),mode(m),
  expected(request?*request:TransferIntent{}){}
 int32_t fail(int32_t rc){if(!first)first=rc;retired.store(true);return first;}
 int32_t appCurrent(){
  if(retired.load()||!picker::current(epoch)||!app)return d::closed;
  if(auto rc=app->current())return rc;
  std::string package;
  if(auto rc=d::androidApplicationId(package))return rc;
  return package==application&&picker::current(epoch)&&!retired.load()?0:d::changed;
 }
 int32_t check(uint32_t phase){
  if(first)return first;
  if(closed||!selected)return d::closed;
  if(phase<1||phase>6||(registration&&phase!=1)||
     (mode==3&&phase!=1&&phase!=5)||(phase==4&&mode!=2)||
     ((phase==2||phase==3||phase==6)&&mode!=1))return fail(d::invalid);
  // Current checks never prompt, sign or consume. An original-only query
  // does not need fresh approval and cannot turn into an effect phase.
  if(phase!=1&&phase!=5){
   if(!approval.current()||(phase==3&&!submission.current()))return fail(d::changed);
  }
  if(auto rc=appCurrent())return fail(rc);
  if(auto rc=selected->current())return fail(rc);
  if(auto rc=appCurrent())return fail(rc);
  if(steady_clock::now()>=selected->deadline)return fail(d::changed);
  return 0;
 }
 int32_t confirm(review::Child& child,const std::string& purpose,const std::string& suffix){
  if(auto rc=check(1))return rc;
  const auto& row=selected->row;
  const auto& src=selected->source;
  // The SPKI is supplied only by the independent, commissioned Auth row.
  // Neither the signed scope, a local certificate nor the approval UI
  // is allowed to select or mint its own trust anchor.
  if(!q::data::hex(row.androidApprovalSpkiSHA256)||row.minimumProtection>3||
     !row.minimumProtection||row.uiTimeoutMS<1000)return fail(d::notSupplied);
  const auto remaining=duration_cast<milliseconds>(selected->deadline-steady_clock::now()).count();
  if(remaining<1000)return fail(d::closed);
  auto prompt=purpose+"\n"+summary+"\nOperation "+src.operationID+suffix;
  // Domain separated and length prefixed. scopeOriginal includes the original
  // operation, account, network, nonce, budget, review and every input digest.
  q::Bytes input;
  auto add=[&](const std::string&v){
   for(int shift=24;shift>=0;shift-=8)input.push_back(uint8_t(v.size()>>shift));
   input.insert(input.end(),v.begin(),v.end());
  };
  add("YNX-ANDROID-PROTECTED-REVIEW/v1");add(src.scopeOriginal);
  add(row.policy.rootDigest);add(row.policy.enrollmentDigest);add(row.androidApprovalSpkiSHA256);
  if(&child==&submission){
   add("YNX-PQ-GATEWAY-POST/v1");add(row.transactionGateway.host);
   add(row.transactionGateway.spkiSHA256);add("/transactions/pq/broadcast");
  }
  add(std::to_string(epoch.runtime));add(std::to_string(epoch.generation));add(prompt);
  auto rc=child.confirm(prompt,row.androidApprovalSpkiSHA256,q::originalSHA256(input),
    std::max<uint32_t>(2,row.minimumProtection),std::min<uint32_t>(row.uiTimeoutMS,uint32_t(remaining)));
  if(rc)return fail(rc);
  if(!child.current())return fail(d::changed);
  return check(1);
 }
 int32_t claim(YNXMobileSelectedPublicSpan scope,YNXMobileSelectedPublicSpan original){
  if(auto rc=check(1))return rc;
  if(registration||mode==3||claimAttempt)return fail(d::invalid);
  claimAttempt=true; // never renew a child after decline, expiry or lost response
  const auto&src=selected->source;
  if(!scope.bytes||scope.length!=src.scopeOriginal.size()||
      memcmp(scope.bytes,src.scopeOriginal.data(),scope.length))return fail(d::changed);
  auto read=[&](const std::string&name,q::Bytes&bytes){
   if(selected->held->copyCaptured(name+".original",bytes)||bytes.empty())return false;
   const auto&ref=src.scope.at("originals").at(name);
   return ref.at("bytes").number()==bytes.size()&&ref.at("sha256").text()==q::originalSHA256(bytes);
  };
  q::Bytes raw;
  if(!read("review",raw)||!original.bytes||original.length!=raw.size()||
     memcmp(original.bytes,raw.data(),raw.size()))return fail(d::changed);
  const auto&ctx=src.context;
  auto&account=ctx.at("account").text();auto&network=ctx.at("networkId").text();
  const auto& chain=ctx.at("nativeChainID").text();
  if(mode==2){
   summary="Registered account "+account+"\nYNX chain "+chain+"\nNetwork "+network+
     "\nKey version "+ctx.at("keyVersion").text()+"\nVault revision "+ctx.at("vaultRevision").text();
   return confirm(approval,"Restore registered account to empty slot","");
  }
  q::Bytes wire;
  if(!read("message",wire))return fail(d::changed);
  const auto transfer=review::transfer(wire,network,account,chain);
  // 760a30fcb consensus.SignedTransactionFeeYNXT. No alternate fee
  // schedule is admitted until the release cohort itself is updated.
  if(transfer.fee!=1)return fail(d::invalid);
  // The verified original, not the displayed draft, supplies the prompt.
  // Recheck the independent network before any protected UI is invoked.
  if(!review::matches(transfer,expected,reviewedTransferNetwork())||
     !gateway::available())return fail(d::changed);
  summary=transfer.summary();
  return confirm(approval,"Sign transfer only. Do not send.","");
 }
 int32_t claimSubmit(YNXMobileSelectedPublicSpan member){
  if(auto rc=check(6))return rc;
  if(submitAttempt||!member.bytes||!member.length||member.length>gateway::MaxMember)return fail(d::invalid);
  submitAttempt=true;
  const auto digest=q::originalSHA256(q::Bytes(member.bytes,member.bytes+member.length));
  const auto& gateway=selected->row.transactionGateway;
  if(auto rc=confirm(submission,"Send signed transfer","\nSigned member SHA256 "+digest+"\nGateway "+gateway.host))return rc;
  return check(3);
 }
 int32_t initialize(YNXMobilePQSelectedOriginal*token){
  if(!picker::current(epoch))return d::closed;
  if(auto rc=d::NativeApplicationDirectory::acquire(app))return rc;
  if(auto rc=d::androidApplicationId(application))return rc;
  int parent=-1;d::ApplicationDirectoryIdentity id{};
  if(auto rc=app->borrowForNativeInventory(parent,id))return rc;
  std::set<std::string> refs;
  std::vector<picker::AccountChoice> choices;
  uint32_t timeout=120000;
  for(const auto&row:q::reviewedMobileReleases()){
   if(row.mode!=mode||row.policy.applicationId!=application||row.policy.platform!="android")continue;
   if(!refs.insert(row.reference).second||refs.size()>20)return d::bounds;
   if(auto rc=appCurrent())return rc;
   candidates.push_back(std::make_unique<Candidate>(row));
   auto&candidate=*candidates.back();
   if(auto rc=candidate.inspect(parent,token,registration))return rc;
   const auto&s=candidate.source;
   choices.push_back({s.context.at("account").text(),s.context.at("networkId").text(),s.operationID});
   if(!registration)timeout=std::min(timeout,row.uiTimeoutMS);
  }
  if(choices.empty())return d::notSupplied;
  for(auto&c:candidates){
   if(auto rc=c->current())return rc;
   timeout=std::min<uint64_t>(timeout,c->source.expires-c->last);
  }
  if(auto rc=appCurrent())return rc;
  if(timeout<1000)return picker::expired;
  if(auto rc=picker::open(epoch.runtime,choices,timeout,&ticket))return rc;
  uint32_t index=0;
  if(auto rc=picker::takeDismissed(ticket,epoch,&index))return rc;
  if(auto rc=picker::close(ticket))return rc;
  if(auto rc=picker::releaseClosed(ticket))return rc;
  ticket=0;
  if(index>=candidates.size())return d::invalid;
  selected=candidates[index].get();
  for(auto&c:candidates)if(c.get()!=selected)if(auto rc=c->close())return rc;
  return check(1);
 }
 int32_t close(){
  retired.store(true);
  if(closed)return first;
  if(ticket){
   // Auth selects close once. A negative-button or background callback
   // may return before the Activity actually dismisses its UI.
   auto rc=picker::closeAwaitDismissal(ticket,5000);if(rc)return rc;
   if((rc=picker::releaseClosed(ticket)))return rc;
   ticket=0;
  }
  if(!submission.close()||!approval.close())return d::debt;
  for(auto&c:candidates)if(auto rc=c->close())return rc;
  if(app){auto rc=app->close();if(!app->isClosed())return rc?rc:d::debt;}
  closed=true;return first;
 }
};
// Private owner inventory, not a caller-registered map. A never-reused token
// holds its exact app + reviewed originals + physical children until close.
std::mutex mutex;
std::map<uintptr_t,std::shared_ptr<Owner>> owners;
uintptr_t nextToken=1;
std::shared_ptr<Owner> get(YNXMobilePQSelectedOriginal*t){
 std::lock_guard<std::mutex>guard(mutex);
 auto it=owners.find(reinterpret_cast<uintptr_t>(t));
 return it==owners.end()?nullptr:it->second;
}
int32_t actor(const std::shared_ptr<Owner>&o){
 return !o?d::invalid:o->actor!=std::this_thread::get_id()?d::wrongThread:0;
}
int32_t acquire(uint32_t mode,bool registration,YNXMobilePQSelectedOriginal**out,
                const TransferIntent* intent=nullptr)noexcept{
 if(!out||*out||mode<1||mode>3)return d::invalid;
 std::shared_ptr<Owner>owner;
 try{
  if(q::reviewedMobileReleases().empty())return d::notSupplied;
  if(mode==YNX_MOBILE_PQ_TRANSACTION){
   if(registration||!intent||!intent->valid())return d::invalid;
   if(reviewedTransferNetwork().empty())return d::notSupplied;
  }else if(intent)return d::invalid;
  owner=std::make_shared<Owner>(registration,mode,intent);
  {
   std::lock_guard<std::mutex>guard(mutex);
   if(owners.size()>=64||nextToken==UINTPTR_MAX)return d::bounds;
   auto serial=nextToken++;owners.emplace(serial,owner);
   *out=reinterpret_cast<YNXMobilePQSelectedOriginal*>(serial);
  }
  if(auto rc=owner->initialize(*out))return owner->fail(rc);
  return 0;
 }catch(...){return owner?owner->fail(d::changed):d::io;}
}
}
}
namespace ynx::mobilepq::android_selection {
std::string reviewedTransferNetwork()noexcept{
 try{
  std::string application;
  if(d::androidApplicationId(application))return {};
  return review::reviewedNetwork(q::reviewedMobileReleases(),application);
 }catch(...){return {};}
}
int32_t selectTransfer(const TransferIntent& intent,YNXMobilePQSelectedOriginal** out)noexcept{
 return acquire(YNX_MOBILE_PQ_TRANSACTION,false,out,&intent);
}
}
using namespace ynx::mobilepq::android_selection;
extern "C" int32_t ynx_mobile_pq_registered_account_acquire_v1(YNXMobilePQSelectedOriginal**out){
 return acquire(2,true,out);
}
extern "C" int32_t ynx_mobile_pq_selected_original_acquire_v1(uint32_t mode,YNXMobilePQSelectedOriginal**out){
 return acquire(mode,false,out);
}
extern "C" int32_t ynx_mobile_pq_selected_original_current_v1(YNXMobilePQSelectedOriginal*t,uint32_t phase){
 try{auto o=get(t);if(auto rc=actor(o))return rc;return o->check(phase);}
 catch(...){return d::io;}
}
extern "C" int32_t ynx_mobile_pq_selected_original_read_v1(YNXMobilePQSelectedOriginal*t,YNXMobilePQSelectedOriginalDATA*out){
 if(!out||out->version!=1||out->size!=sizeof(*out))return d::invalid;
 *out={};out->version=1;out->size=sizeof(*out);
 try{
  auto o=get(t);if(auto rc=actor(o))return rc;if(auto rc=o->check(1))return rc;
  const auto&s=o->selected->source;
  const auto&c=s.context;
  YNXMobilePQSelectedOriginalDATA value{1,sizeof(value),s.mode,span(s.reference),span(s.operationID),
   span(c.at("networkId").text()),span(c.at("account").text()),span(c.at("platform").text()),
   span(c.at("applicationId").text()),span(c.at("protectedResourceRef").text()),
   span(c.at("nativeChainID").text()),span(c.at("vaultRevision").text()),span(c.at("registrationDigest").text()),
   span(c.at("keyVersion").text()),span(c.at("executionHeight").text()),span(c.at("nonce").text()),
   span(c.at("spendingBudgetOriginalDigest").text()),s.issued,s.scope.at("expiresAtMs").number()};
  if(auto rc=o->check(1))return rc;
  *out=value;return 0;
 }catch(...){return d::changed;}
}
extern "C" int32_t ynx_mobile_pq_selected_original_claim_review_v1(
 YNXMobilePQSelectedOriginal*t,YNXMobileSelectedPublicSpan scope,YNXMobileSelectedPublicSpan original){
 auto o=get(t);if(auto rc=actor(o))return rc;
 try{return o->claim(scope,original);}catch(...){return o->fail(d::changed);}
}
extern "C" int32_t ynx_mobile_pq_selected_original_claim_submit_review_v1(
 YNXMobilePQSelectedOriginal*t,YNXMobileSelectedPublicSpan member){
 auto o=get(t);if(auto rc=actor(o))return rc;
 try{return o->claimSubmit(member);}catch(...){return o->fail(d::changed);}
}
extern "C" void ynx_mobile_pq_selected_original_retire_v1(YNXMobilePQSelectedOriginal*t){
 if(auto o=get(t))o->retired.store(true);
}
extern "C" int32_t ynx_mobile_pq_selected_original_close_v1(YNXMobilePQSelectedOriginal*t){
 try{auto o=get(t);if(auto rc=actor(o))return rc;return o->close();}
 catch(...){return d::io;}
}
extern "C" int32_t ynx_mobile_pq_selected_original_release_closed_v1(YNXMobilePQSelectedOriginal*t){
 try{
  auto o=get(t);if(auto rc=actor(o))return rc;if(!o->closed)return d::debt;
  std::lock_guard<std::mutex>guard(mutex);owners.erase(reinterpret_cast<uintptr_t>(t));return 0;
 }catch(...){return d::io;}
}
namespace ynx::mobilepq::directories {
std::shared_ptr<SelectedDirectoryInventory> selectedDirectoryInventory(YNXMobilePQSelectedOriginal*t){
 using namespace ynx::mobilepq::android_selection;
 auto o=get(t);if(actor(o)||o->check(1))return {};
 auto pins=o->selected->inventory;
 return pins&&pins->belongsTo(t)?pins:nullptr;
}
}
