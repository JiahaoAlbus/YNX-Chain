#pragma once
#include "SelectedDirectoryInventory.h"
#include <cerrno>
#include <fcntl.h>
#include <sys/stat.h>
#include <unistd.h>

namespace ynx::mobilepq::android_selection {
namespace d = directories;
struct Physical {
 std::array<d::NativeDirectory,3> dirs;
 std::array<bool,3> uncertain{};
 Physical()=default;
 Physical(const Physical&)=delete;
 Physical& operator=(const Physical&)=delete;
 ~Physical(){(void)close();}
 // A private Android name for a provisioned object. Never parse any Root
 // locator, account, resourceRef or caller input into a path. Do not walk
 // the container or create, move, chmod or repair any registered object.
 int32_t openRole(int parent,uint32_t role,const std::string&locator,
                  uint64_t dev,uint64_t ino,uint32_t uid,uint32_t gid) {
  if(role<1||role>3)return d::invalid;
  auto& dir=dirs.at(role-1);
  if(dir.directory_fd>=0||!ino||uid!=geteuid()||gid!=getegid())return d::invalid;
  dir.kind=role;dir.root_locator=locator;dir.parent_fd=parent;
  dir.leaf="ynx-pq-"+std::to_string(role)+"-"+std::to_string(dev)+"-"+std::to_string(ino);
  dir.directory_fd=openat(parent,dir.leaf.c_str(),O_RDONLY|O_DIRECTORY|O_CLOEXEC|O_NOFOLLOW);
  if(dir.directory_fd<0)return errno==ENOENT?d::notSupplied:d::io;
  struct stat st{};
  if(fstat(dir.directory_fd,&st)||!S_ISDIR(st.st_mode)||(st.st_mode&07777)!=0700||
     uint64_t(st.st_dev)!=dev||uint64_t(st.st_ino)!=ino||st.st_uid!=uid||st.st_gid!=gid)
   return d::changed;
  return 0;
 }
 int32_t close() {
  int32_t result=0;
  for(size_t i=0;i<dirs.size();++i){
   auto&fd=dirs[i].directory_fd;
   if(fd<0)continue;
   if(uncertain[i]||::close(fd)){uncertain[i]=true;result=d::io;}
   else fd=-1;
  }
  return result;
 }
};

}
