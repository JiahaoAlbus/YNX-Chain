#include "normal_native_backend_private.hpp"
#include <cstdio>
// Dedicated qualified Native process; the Cocoa C25 entry is unchanged.
int main(){
 using namespace ynx::network::normalnative;
 auto started=startupOriginalNormalNativeBackend();
 if(started.failed())return started.failure==Failure::NotSupplied?78:79;
#ifdef YNX_NETWORK_QUALIFIED_NORMAL_NATIVE_HOST
 const int result=qualified::runOriginalNativeAccountHost();
 auto closed=closeOriginalNormalNativeBackend();
 if(closed.failed()){
  // An abnormal process exit closes OS endpoints. It does NOT preserve a live
  // process/Source debt or prove a remote release. Parent's original sole Wait
  // must retain UNKNOWN and reconcile, never auto-replay/restart the operation.
  std::fputs("YNX_NORMAL_NATIVE_ABNORMAL_EXIT_UNKNOWN_CLOSE_FAILURE; parent original Wait/reconcile required; local physical release and remote completion require original results\n",stderr);
  return 80;
 }
 return result;
#else
 return 78;
#endif
}
