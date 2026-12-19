// Host only. Exercise the real private pairing routine, not Android identity.
#include "DirectoryReceipt.cpp"
#include "platform-digest.PUBLIC.hpp"
#include <cassert>
#include <iostream>
using namespace ynx::mobilepq;
int main(int argc,char** argv){
 assert(argc==2);
 const int p=open(argv[1],O_RDONLY|O_DIRECTORY|O_NOFOLLOW|O_CLOEXEC);
 assert(p>=0);
 commission::Roles held{};
 std::string bytes="must clear";
 std::array<std::string,3> leaves;
 for(unsigned i=0;i<3;++i){
  assert(!mkdirat(p,"fresh",0700));
  int fd=openat(p,"fresh",O_RDONLY|O_DIRECTORY|O_NOFOLLOW|O_CLOEXEC);
  assert(fd>=0);
  struct stat s{};assert(!fstat(fd,&s));
  held[i]={fd,"PUBLIC-"+std::to_string(i+1)};
  leaves[i]="ynx-pq-"+std::to_string(i+1)+"-"+std::to_string(s.st_dev)+"-"+std::to_string(s.st_ino);
  assert(!renameat(p,"fresh",p,leaves[i].c_str()));
 }
 assert(!commission::measureHeld(p,held,bytes));
 const auto original=bytes;
 const std::string request(64,'a'),badHash(64,'0');
 assert(commission::measureHeld(p,held,bytes,&badHash)&&bytes.empty());
 assert(!commission::measureHeld(p,held,bytes,&request));
 assert(bytes.find(original.substr(0,original.size()-1))!=std::string::npos);
 std::cout<<bytes;
 std::string demo;
 const directories::ApplicationDirectoryIdentity publicRoot{42,UINT64_MAX,10001,10002};
 assert(!commission::location(request,publicRoot,10001,10003,demo));
 std::cout<<demo<<"\n";
 assert(commission::location(request,publicRoot,10004,10003,demo)&&demo.empty());
 auto bad=held;bad[0].locator="../wrong";
 assert(commission::measureHeld(p,bad,bytes)&&bytes.empty());
 bad=held;bad[2]=held[1];assert(commission::measureHeld(p,bad,bytes)&&bytes.empty());
 bad=held;std::swap(bad[0],bad[1]);assert(commission::measureHeld(p,bad,bytes)&&bytes.empty());
 assert(!fchmod(held[2].fd,0755));assert(commission::measureHeld(p,held,bytes)&&bytes.empty());
 assert(!fchmod(held[2].fd,0700));
 assert(!renameat(p,leaves[1].c_str(),p,"old"));
 assert(commission::measureHeld(p,held,bytes)&&bytes.empty());
 assert(!symlinkat("old",p,leaves[1].c_str()));assert(commission::measureHeld(p,held,bytes)&&bytes.empty());
 assert(!unlinkat(p,leaves[1].c_str(),0));assert(!mkdirat(p,leaves[1].c_str(),0700));
 assert(commission::measureHeld(p,held,bytes)&&bytes.empty());
 for(auto&role:held)assert(!close(role.fd));
 assert(!close(p));
}
