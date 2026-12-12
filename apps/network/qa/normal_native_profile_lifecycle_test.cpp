// New PUBLIC profile-boundary lifecycle controls. Reuse the original explicit
// Auth/Native inventory; do not substitute these doubles for the real producer.
#define main ynxUnusedOriginalNormalFixtureMain
#include "normal_native_backend_private_test.cpp"
#undef main

int main(int argc,char**argv){
 if(argc!=6)return 120;
 if(!parse(argv[2],qualifiedPins.parentCreator)||!parse(argv[3],qualifiedPins.coreChild)||!parse(argv[4],qualifiedPins.nativeChild))return 121;
 testMode=argv[5];
 if(strcmp(argv[1],"core")==0){
  auto captured=launch::captureOriginalLaunch(launch::Role::CoreProducer,qualifiedPins,deadline());
  if(!captured.owner||captured.failure!=launch::Failure::None)return 122;
  sleep(15);return 0;
 }
 if(strcmp(argv[1],"native"))return 123;
 if(normal::startupOriginalNormalNativeBackend().failed())return 124;
 if(testMode=="profile-close-reentry"){
  auto held=normal::borrowOriginalNormalNativeBackend();
  if(!held.owner||held.failure.failed())return 125;
  if(normal::closeOriginalNormalNativeBackend().failure!=normal::Failure::Pending||publicProfileCloseCalls)return 126;
  if(held.owner->close().failed())return 127;
  if(normal::closeOriginalNormalNativeBackend().failed()||!publicProfileCloseReentered||!publicProfileClosed||publicProfileCloseCalls!=1)return 128;
  if(normal::closeOriginalNormalNativeBackend().failed()||publicProfileCloseCalls!=1)return 129;
 }else if(testMode=="profile-pre-acquire-failure"||testMode=="profile-post-acquire-failure"){
  // Startup has already asserted the selected profile. Reject exactly the
  // next check, or the post-Source check after the two pre-acquire checks.
  publicProfileRejectAt=publicProfileCurrentCalls+(testMode=="profile-pre-acquire-failure"?1u:3u);
  auth::OriginalEngineSource source;auth::publicInventory=&source;
  auto acquired=normal::acquireOriginalNormalSourceAccount(&source);
  printf("PUBLIC_PROFILE_ACQUIRE_OBSERVED failed=%u sourceCurrent=%zu getter=%zu retain=%zu borrowers=%zu profileCurrent=%zu profileClose=%zu\n",unsigned(acquired.failure.failed()),source.currentCalls,source.getterCalls,source.retainCalls,source.borrowers,publicProfileCurrentCalls,publicProfileCloseCalls);fflush(stdout);
  if(!acquired.backend||!acquired.failure.failed()||publicProfileCloseCalls)return 130;
  if(testMode=="profile-pre-acquire-failure"){
   if(acquired.account.owner||source.currentCalls||source.getterCalls||source.retainCalls||source.borrowers)return 131;
  }else{
   if(!acquired.account.owner||!source.getterCalls||source.retainCalls!=1||source.borrowers!=1)return 132;
   if(normal::closeOriginalNormalNativeBackend().failure!=normal::Failure::Pending||publicProfileCloseCalls)return 133;
   ynx::native::accountproof::OriginalAccountPurposeChild child;
   if(child.bind(acquired.account.owner,&source).failed())return 134;
   if(!child.releaseBackend(*acquired.backend).failed())return 135;
   if(child.settle().failed())return 136;
   auto drained=acquired.account.owner->close(deadline());
   if(!drained.complete||drained.sourceBorrowHeld||drained.remoteCompletionKnown||source.borrowers||source.releaseCalls!=1)return 137;
   if(child.releaseBackend(*acquired.backend).failed())return 138;
   acquired.account.owner=nullptr;
  }
  if(acquired.backend->close().failed()||normal::closeOriginalNormalNativeBackend().failed()||!publicProfileClosed||publicProfileCloseCalls!=1)return 139;
 }else return 140;
 if(normal::borrowOriginalNormalNativeBackend().owner)return 141;
 printf("PUBLIC_NORMAL_PROFILE_%s_LIFETIME_DRAINED_NOT_ROOT\n",testMode.c_str());fflush(stdout);sleep(1);return 0;
}
