#pragma once
#include "Wire.hpp"
#include <CoreFoundation/CoreFoundation.h>
#include <Security/Security.h>
#include <bsm/audit.h>
#include <sys/acl.h>
#include <sys/file.h>
#include <sys/mount.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/un.h>
#include <fcntl.h>
#include <poll.h>
#include <pthread.h>
#include <unistd.h>
#include <array>
#include <cerrno>
#include <chrono>
#include <cstring>
#include <memory>
#include <mutex>

namespace ynx::wallet::profile {
namespace {
using Clock=std::chrono::steady_clock;
using Milliseconds=std::chrono::milliseconds;
using Node=struct stat;
using std::string;
using std::to_string;
constexpr char servicePath[]="/Library/Application Support/YNX Wallet/PQ-V2/service";

inline uint64_t wall(){
  const auto ms=std::chrono::duration_cast<Milliseconds>(std::chrono::system_clock::now().time_since_epoch()).count();
  require(ms>0,expired);
  return uint64_t(ms);
}

template<class T> struct Held {
  T value=nullptr;
  ~Held(){if(value)CFRelease(value);}
};
inline void runningStatus(int status){
  require((status&kSecCodeStatusValid)&&!(status&kSecCodeStatusDebugged),identity);
}
inline void codeMetadata(CFDictionaryRef metadata,const string& identifier,const string& cdHash){
  auto name=static_cast<CFStringRef>(CFDictionaryGetValue(metadata,kSecCodeInfoIdentifier));
  auto hashBytes=static_cast<CFDataRef>(CFDictionaryGetValue(metadata,kSecCodeInfoUnique));
  auto flags=static_cast<CFNumberRef>(CFDictionaryGetValue(metadata,kSecCodeInfoFlags));
  std::array<char,256> text{};
  int flagWord=0;
  require(name&&CFGetTypeID(name)==CFStringGetTypeID()&&CFStringGetLength(name)==CFIndex(identifier.size())&&
    CFStringGetCString(name,text.data(),text.size(),kCFStringEncodingASCII)&&identifier==text.data()&&
    hashBytes&&CFGetTypeID(hashBytes)==CFDataGetTypeID()&&CFDataGetLength(hashBytes)==20&&
    hex(CFDataGetBytePtr(hashBytes),20)==cdHash&&flags&&CFGetTypeID(flags)==CFNumberGetTypeID()&&
    CFNumberGetValue(flags,kCFNumberIntType,&flagWord)&&!(flagWord&kSecCodeSignatureAdhoc),identity);
  if(identifier==serviceIdentifier)require(flagWord&kSecCodeSignatureRuntime,identity);
}
inline void codeIs(const string& identifier,const string& cdHash,const audit_token_t* peer=nullptr){
  Held<SecCodeRef> code;
  if(peer){
    Held<CFDataRef> audit;
    audit.value=CFDataCreate(nullptr,reinterpret_cast<const UInt8*>(peer),sizeof(*peer));
    require(audit.value,identity);
    const void* key=kSecGuestAttributeAudit;
    const void* value=audit.value;
    Held<CFDictionaryRef> attributes;
    attributes.value=CFDictionaryCreate(nullptr,&key,&value,1,&kCFTypeDictionaryKeyCallBacks,&kCFTypeDictionaryValueCallBacks);
    require(attributes.value&&SecCodeCopyGuestWithAttributes(nullptr,attributes.value,kSecCSDefaultFlags,&code.value)==errSecSuccess,identity);
  }else require(SecCodeCopySelf(kSecCSDefaultFlags,&code.value)==errSecSuccess,identity);
  require(code.value&&SecCodeCheckValidity(code.value,kSecCSStrictValidate,nullptr)==errSecSuccess,identity);
  Held<CFDictionaryRef> meta;
  require(SecCodeCopySigningInformation(code.value,kSecCSSigningInformation|kSecCSDynamicInformation,&meta.value)==errSecSuccess&&meta.value,identity);
  auto status=static_cast<CFNumberRef>(CFDictionaryGetValue(meta.value,kSecCodeInfoStatus));
  int statusWord=0;
  require(status&&CFGetTypeID(status)==CFNumberGetTypeID()&&
          CFNumberGetValue(status,kCFNumberIntType,&statusWord),identity);
  runningStatus(statusWord);
  codeMetadata(meta.value,identifier,cdHash);
}

inline bool same(const Node& a,const Node& b){
  return a.st_dev==b.st_dev&&a.st_ino==b.st_ino&&a.st_uid==b.st_uid&&a.st_gid==b.st_gid&&
    a.st_mode==b.st_mode&&a.st_nlink>0&&b.st_nlink>0;
}
inline Node held(int fd){
  Node n{};require(fd>=0&&fstat(fd,&n)==0&&n.st_nlink>0,io);return n;
}
inline Node named(int fd,const string& leaf){
  Node n{};require(fstatat(fd,leaf.c_str(),&n,AT_SYMLINK_NOFOLLOW)==0&&n.st_nlink>0,changed);return n;
}
inline void noACL(acl_t acl){
  if(!acl){require(errno==ENOENT,identity);return;}
  // Darwin reports -1/ENOENT on an empty ACL. Any entry fails closed.
  acl_entry_t entry=nullptr;
  errno=0;
  const int rc=acl_get_entry(acl,ACL_FIRST_ENTRY,&entry);
  const int reason=errno;
  require(acl_free(acl)==0&&rc==-1&&reason==ENOENT,identity);
}
inline void noACL(int fd){errno=0;noACL(acl_get_fd_np(fd,ACL_TYPE_EXTENDED));}
inline void noACL(const char* path){errno=0;noACL(acl_get_link_np(path,ACL_TYPE_EXTENDED));}
inline bool safeRoot(const Node& n){return S_ISDIR(n.st_mode)&&n.st_uid==0&&!(n.st_mode&0022);}
inline bool local(int fd){
  struct statfs info{};
  return fstatfs(fd,&info)==0&&(info.f_flags&MNT_LOCAL)&&!(info.f_flags&MNT_RDONLY)&&
    !strcmp(info.f_fstypename,"apfs");
}
inline string readRow(int fd){
  const auto a=held(fd);
  require(S_ISREG(a.st_mode)&&a.st_uid==0&&a.st_gid==0&&(a.st_mode&07777)==0444&&
    a.st_nlink==1&&a.st_size>0&&a.st_size<=4096,identity);
  noACL(fd);
  string line(size_t(a.st_size),'\0');
  require(pread(fd,line.data(),line.size(),0)==a.st_size,io);
  const auto b=held(fd);
  require(same(a,b)&&b.st_nlink==1&&a.st_size==b.st_size&&a.st_mtimespec.tv_sec==b.st_mtimespec.tv_sec&&
    a.st_mtimespec.tv_nsec==b.st_mtimespec.tv_nsec,changed);
  return line;
}
inline void drop(int& fd,int32_t& debt)noexcept{
  int original=fd;fd=-1;
  if(original>=0&&close(original)!=0&&!debt)debt=cleanup;
}

// A connected Darwin socket FD has no filesystem links. Its endpoint name
// is checked separately above and MUST still have one link.
inline Node connected(int fd){
  Node n{};
  require(fd>=0&&fstat(fd,&n)==0&&S_ISSOCK(n.st_mode),identity);
  return n;
}
inline bool sameConnection(int fd,const Node& old){
  const auto n=connected(fd);
  return n.st_dev==old.st_dev&&n.st_ino==old.st_ino&&n.st_uid==old.st_uid&&
    n.st_gid==old.st_gid&&n.st_mode==old.st_mode;
}
} // namespace
} // namespace ynx::wallet::profile
