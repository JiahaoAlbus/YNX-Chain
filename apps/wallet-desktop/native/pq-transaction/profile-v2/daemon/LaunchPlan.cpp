// Outputs one candidate document for independent review. No filesystem writes,
// accounts, launchctl invocation, signing, installation or service start.
#include "Launch.hpp"
#include <cstdio>
int main(int argc,char** argv){
  using namespace ynx::wallet::profile;
  try{
    require(getuid()>0&&getuid()==geteuid()&&getgid()==getegid()&&argc==1+int(daemon::launchFieldCount),argument);
    daemon::LaunchPlan approved(Fields(argv+1,argv+argc));
    const auto xml=approved.reviewedXML();
    require(fwrite(xml.data(),1,xml.size(),stdout)==xml.size()&&fflush(stdout)==0,io);
    return 0;
  }catch(const Failure& e){fprintf(stderr,"Wallet profile launch plan refused (%d)\n",e.code);}
   catch(...){fprintf(stderr,"Wallet profile launch plan refused (%d)\n",unknown);}
  return 1;
}
