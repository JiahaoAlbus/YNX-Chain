#include "DirectoryReceipt.hpp"
#include "AndroidOriginalDirectory.h"
#include "SelectedAppDirectoryPrivate.h"
#include "OS43Private.h"
#include <utility>

namespace ynx::mobilepq::commission {
namespace {
namespace d=directories;
bool permitted(const std::string& v){
 constexpr char alnum[]="abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
 return !v.empty()&&v.size()<=128&&v.find_first_of(alnum)==0&&
        v.find_first_not_of(std::string(alnum)+"._:-")==std::string::npos;
}
bool appDirectory(const struct stat& s){
 return S_ISDIR(s.st_mode)&&(s.st_mode&07777)==0700&&s.st_nlink>0&&
        s.st_uid==geteuid()&&s.st_ino;
}
bool same(int fd,const struct stat& expected){
 struct stat s{};
 return !fstat(fd,&s)&&appDirectory(s)&&s.st_gid==expected.st_gid&&
        s.st_dev==expected.st_dev&&s.st_ino==expected.st_ino;
}
bool validHash(const std::string& value){
 return value.size()==64&&value.find_first_not_of("0123456789abcdef")==std::string::npos&&
        value.find_first_not_of('0')!=std::string::npos;
}
int location(const std::string& request,const d::ApplicationDirectoryIdentity& parent,
             uint32_t uid,uint32_t gid,std::string& digest){
 digest.clear();
 if(!validHash(request)||!uid||!gid||!parent.device||!parent.inode||parent.uid!=uid)return d::invalid;
 const auto body="YNX-ANDROID-REQUEST-LOCATION/v1\ncom.ynxweb4.wallet\n"+request+"\n"+
   std::to_string(uid)+" "+std::to_string(gid)+" "+std::to_string(parent.device)+" "+
   std::to_string(parent.inode)+" "+std::to_string(parent.gid)+"\n";
 uint8_t hash[32]{};
 if(os43::platformSHA256(reinterpret_cast<const uint8_t*>(body.data()),body.size(),hash))return d::io;
 constexpr char digits[]="0123456789abcdef";
 for(uint8_t b:hash){digest+=digits[b>>4];digest+=digits[b&15];}
 return validHash(digest)?d::ok:d::changed;
}
int measureHeld(int parent,const Roles& held,std::string& out,const std::string* request=nullptr){
 out.clear();
 struct stat root{};
 if(fstat(parent,&root)||!appDirectory(root))return d::changed;
 android_selection::Physical opened;
 std::array<struct stat,3> before{};
 const auto inspect=[&]()->int{
  for(size_t i=0;i<held.size();++i){
   const auto& r=held[i];
   if(!permitted(r.locator)||r.fd<0)return d::invalid;
   auto&s=before[i];
   if(fstat(r.fd,&s)||!appDirectory(s)||s.st_gid!=getegid()||!s.st_dev)return d::changed;
   for(size_t j=0;j<i;++j)if(before[j].st_dev==s.st_dev&&before[j].st_ino==s.st_ino)return d::invalid;
   if(auto e=opened.openRole(parent,i+1,r.locator,s.st_dev,s.st_ino,s.st_uid,s.st_gid))return e;
  }
  return d::ok;
 };
 // No directory walk. Reopen each exact derived name through the production
 // reader, then compare the installer's descriptor, name and reopened object.
 int result=inspect();
 std::string bytes;
 if(!result){
  bytes="{\"uid\":\""+std::to_string(before[0].st_uid)+"\",\"gid\":\""+std::to_string(before[0].st_gid)+"\"";
  const char* names[]={"source","journal","slot"};
  for(size_t i=0;i<held.size();++i){
   const auto& r=held[i];const auto& s=before[i];const auto& n=opened.dirs[i];
   struct stat named{};
   if(!same(r.fd,s)||!same(n.directory_fd,s)||fstatat(parent,n.leaf.c_str(),&named,AT_SYMLINK_NOFOLLOW)||
      !appDirectory(named)||named.st_gid!=s.st_gid||named.st_dev!=s.st_dev||named.st_ino!=s.st_ino){result=d::changed;break;}
   bytes+=",\""+std::string(names[i])+"\":[\""+r.locator+"\",\""+std::to_string(uint64_t(s.st_dev))+
          "\",\""+std::to_string(uint64_t(s.st_ino))+"\"]";
  }
  bytes+="}\n";
  if(!result&&request){
   std::string digest;
   result=location(*request,{uint64_t(root.st_dev),uint64_t(root.st_ino),uint32_t(root.st_uid),uint32_t(root.st_gid)},
                   before[0].st_uid,before[0].st_gid,digest);
   if(!result)bytes="{\"requestSHA256\":\""+*request+"\",\"installationSHA256\":\""+digest+
                    "\",\"measurement\":"+bytes.substr(0,bytes.size()-1)+"}\n";
  }
  if(!same(parent,root))result=d::changed;
 }
 const int closed=opened.close();
 if(result||closed)return result?result:closed;
 out=std::move(bytes);
 return d::ok;
}
}
#ifdef __ANDROID__
static int measure(const Roles& held,const std::string* request,std::string& out) noexcept {
 out.clear();
 std::unique_ptr<directories::NativeApplicationDirectory> app;
 auto checkPackage=[](){
  std::string pkg;
  if(auto rc=directories::androidApplicationId(pkg))return rc;
  return int(pkg=="com.ynxweb4.wallet"?directories::ok:directories::changed);
 };
 std::string receipt;
 auto read=[&]()->int{
  if(auto rc=checkPackage())return rc;
  if(auto rc=directories::NativeApplicationDirectory::acquire(app))return rc;
  int fd=-1;directories::ApplicationDirectoryIdentity id{};
  if(auto rc=app->borrowForNativeInventory(fd,id))return rc;
  if(auto rc=measureHeld(fd,held,receipt,request))return rc;
  if(auto rc=checkPackage())return rc;
  return app->current();
 };
 int status=directories::io;
 try{status=read();}catch(...){/* still settle the owner below */}
 if(app){
  int rc=app->close();
  if(!status)status=rc?rc:app->isClosed()?directories::ok:directories::debt;
 }
 if(!status)out=std::move(receipt);
 return status;
}
int measureInstalled(const Roles& held,std::string& out) noexcept {
 return measure(held,nullptr,out);
}
int measureForRequest(const Roles& held,const std::string& request,std::string& out) noexcept {
 return measure(held,&request,out);
}
#endif
}
