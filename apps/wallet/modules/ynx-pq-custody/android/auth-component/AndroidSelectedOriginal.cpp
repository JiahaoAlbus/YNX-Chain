// Compile in the SAME private Auth archive as MobileQualifiedOriginal.cpp.
// No caller-supplied account, path, key, locator, approval or time source.
// Public original files are DATA until the independently pinned Root,
// registered records and three Source18 statements have all been verified.
#include "MobileQualifiedOriginal.hpp"
#include "NativeAccountPicker.h"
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
 std::atomic<bool> retired{false};
 picker::SelectionEpoch epoch=picker::snapshot();
 std::unique_ptr<d::NativeApplicationDirectory> app;
 std::string application;
 std::vector<std::unique_ptr<Candidate>> candidates;
 Candidate* selected=nullptr;
 uint64_t ticket=0;
 int32_t first=0;
 bool closed=false;
 Owner(bool r,uint32_t m):registration(r),mode(m){}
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
  // Only an inventory check and original-only query are implemented here.
  // No attempt to infer a Native review from the profile, picker or biometrics.
  if(phase!=1&&(registration||phase!=5))return fail(d::notSupplied);
  if(auto rc=appCurrent())return fail(rc);
  if(auto rc=selected->current())return fail(rc);
  if(auto rc=appCurrent())return fail(rc);
  if(steady_clock::now()>=selected->deadline)return fail(d::changed);
  return 0;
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
int32_t acquire(uint32_t mode,bool registration,YNXMobilePQSelectedOriginal**out)noexcept{
 if(!out||*out||mode<1||mode>3)return d::invalid;
 std::shared_ptr<Owner>owner;
 try{
  if(q::reviewedMobileReleases().empty())return d::notSupplied;
  owner=std::make_shared<Owner>(registration,mode);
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
