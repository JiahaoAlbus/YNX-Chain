// Actual file descriptors under an isolated temporary root. No Source,
// approval, account, or registry is supplied by these storage-only tests.
#include "AndroidOriginalDirectory.h"
#include <cassert>
#include <iostream>
using ynx::mobilepq::android_selection::Physical;
namespace d=ynx::mobilepq::directories;
int main(int argc,char**argv) {
 assert(argc==2);
 int parent=open(argv[1],O_RDONLY|O_DIRECTORY|O_NOFOLLOW|O_CLOEXEC);assert(parent>=0);
 assert(mkdirat(parent,"provisioned",0700)==0);
 struct stat st{};assert(fstatat(parent,"provisioned",&st,AT_SYMLINK_NOFOLLOW)==0);
 const std::string name="ynx-pq-1-"+std::to_string(st.st_dev)+"-"+std::to_string(st.st_ino);
 const auto open=[&](Physical& p){return p.openRole(parent,1,"locator",st.st_dev,st.st_ino,st.st_uid,st.st_gid);};
 Physical p;
 assert(open(p)==d::notSupplied);
 assert(symlinkat("provisioned",parent,name.c_str())==0);
 assert(open(p)!=0);assert(unlinkat(parent,name.c_str(),0)==0);
 assert(mkdirat(parent,name.c_str(),0700)==0);
 assert(open(p)==d::changed);assert(!p.close());
 assert(unlinkat(parent,name.c_str(),AT_REMOVEDIR)==0);
 assert(renameat(parent,"provisioned",parent,name.c_str())==0);
 assert(fchmodat(parent,name.c_str(),0755,0)==0);assert(open(p)==d::changed);assert(!p.close());
 assert(fchmodat(parent,name.c_str(),0700,0)==0);
 assert(!open(p));assert(p.dirs[0].leaf==name);
 assert(open(p)==d::invalid);
 assert(p.openRole(parent,2,"locator",st.st_dev,st.st_ino,st.st_uid,st.st_gid)==d::notSupplied);
 assert(!p.close()&&!p.close());
 assert(fstatat(parent,name.c_str(),&st,AT_SYMLINK_NOFOLLOW)==0);
 assert(close(parent)==0);
 std::cout<<"PASS Android original directory: exact identity and role; absent, symlink, replacement, permission drift refuse\n";
}
