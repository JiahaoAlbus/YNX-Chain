#pragma once
#include "../profile-v2/Platform.hpp"

namespace ynx::wallet::confirmation {
using namespace ynx::wallet::profile;
using std::string;
enum class Action { create, read, sign, probe };
inline constexpr char authorization[]="YNX-DESKTOP-CONFIRMATION/v1";
inline constexpr char domain[]="YNX-DESKTOP-APPROVE-TRANSFER/v1";
struct Approval {
  string clientHash,pin;
  bool enrolling;
  Approval(const string& line,uid_t uid,Action action){
    const string prefix=string("[\"")+authorization+"\"";
    require(uid&&line.compare(0,prefix.size(),prefix)==0,identity);
    const auto f=parse(string("[\"")+version+"\""+line.substr(prefix.size()),4096);
    require(f.size()==6&&f[1]==to_string(uid)&&f[2]==wallet&&digits(f[3],40)&&
      f[3]!=string(40,'0'),identity);
    clientHash=f[3];pin=f[5];enrolling=f[4]=="enroll";
    if(enrolling)require(pin=="first"&&action!=Action::sign,identity);
    else require(f[4]=="active"&&action!=Action::create&&action!=Action::probe&&digits(pin,130)&&pin.substr(0,2)=="04",identity);
  }
};
inline string confirmationMessage(const string& uid,const string& digest,const string& op,const string& bytes){
  decimal(uid,INT32_MAX);
  require(operation(op)&&digits(digest,64)&&digest!=string(64,'0')&&
          !bytes.empty()&&bytes.size()<=originalLimit,argument);
  auto frame=encode({domain,wallet,uid,digest,op,hash(bytes)});
  frame.pop_back(); // review.mjs uses JSON.stringify, without the wire LF.
  return frame;
}
inline void hardened(const string& clientHash){
  codeIs(wallet,clientHash);
  Held<SecCodeRef> code;
  Held<CFDictionaryRef> meta;
  require(SecCodeCopySelf(kSecCSDefaultFlags,&code.value)==errSecSuccess&&code.value&&
    SecCodeCopySigningInformation(code.value,kSecCSSigningInformation,&meta.value)==errSecSuccess&&meta.value,identity);
  auto flags=static_cast<CFNumberRef>(CFDictionaryGetValue(meta.value,kSecCodeInfoFlags));
  int bits=0;
  require(flags&&CFGetTypeID(flags)==CFNumberGetTypeID()&&CFNumberGetValue(flags,kCFNumberIntType,&bits)&&
    (bits&kSecCodeSignatureRuntime),identity);
  auto entitlements=static_cast<CFDictionaryRef>(CFDictionaryGetValue(meta.value,kSecCodeInfoEntitlementsDict));
  if(entitlements){
    require(CFGetTypeID(entitlements)==CFDictionaryGetTypeID(),identity);
    const auto debug=CFDictionaryGetValue(entitlements,CFSTR("com.apple.security.get-task-allow"));
    require(!debug||debug==kCFBooleanFalse,identity);
  }
}
inline bool unchanged(const Node& a,const Node& b){
  return same(a,b)&&a.st_size==b.st_size&&a.st_nlink==b.st_nlink&&
    a.st_ctimespec.tv_sec==b.st_ctimespec.tv_sec&&a.st_ctimespec.tv_nsec==b.st_ctimespec.tv_nsec;
}
struct Admission {
  const uid_t uid=getuid();
  const pid_t pid=getpid();
  const std::array<string,6> names{{"/","Library","Application Support","YNX Wallet","PQ-V2",to_string(uid)}};
  int dirs[6]{-1,-1,-1,-1,-1,-1},approval=-1,admission=-1;
  Node permit{},reg{};
  string rawPermit,rawAdmission,clientHash,pin,digest;
  Admission()=default;
  Admission(const Admission&)=delete;
  void check(){
    require(getpid()==pid&&uid&&getuid()==uid&&geteuid()==uid&&getgid()==getegid(),identity);
    for(size_t i=0;i<names.size();i++){
      auto node=held(dirs[i]);
      require(safeRoot(node)&&same(node,named(i?dirs[i-1]:AT_FDCWD,names[i])),identity);
      noACL(dirs[i]);
    }
    require(unchanged(permit,named(dirs[5],"approval.json"))&&unchanged(permit,held(approval))&&
       readRow(approval)==rawPermit,changed);
    if(admission>=0){
      require(unchanged(reg,named(dirs[5],"admission.json"))&&unchanged(reg,held(admission))&&
        readRow(admission)==rawAdmission,changed);
    }else{
      Node absentRow{};
      require(fstatat(dirs[5],"admission.json",&absentRow,AT_SYMLINK_NOFOLLOW)<0&&errno==ENOENT,identity);
    }
    hardened(clientHash);
  }
  void open(Action action){
    require(uid&&geteuid()==uid&&getgid()==getegid(),identity);
    for(size_t i=0;i<names.size();i++){
      dirs[i]=openat(i?dirs[i-1]:AT_FDCWD,names[i].c_str(),O_RDONLY|O_DIRECTORY|O_CLOEXEC|O_NOFOLLOW);
      require(dirs[i]>=0,absent);
      require(safeRoot(held(dirs[i])),identity);
      noACL(dirs[i]);
    }
    constexpr int flags=O_RDONLY|O_CLOEXEC|O_NOFOLLOW|O_NONBLOCK;
    approval=openat(dirs[5],"approval.json",flags);
    require(approval>=0,absent);
    permit=held(approval);rawPermit=readRow(approval);
    const Approval selected(rawPermit,uid,action);
    clientHash=selected.clientHash;
    if(!selected.enrolling){
      pin=selected.pin;
      admission=openat(dirs[5],"admission.json",flags);
      require(admission>=0,absent);
      reg=held(admission);rawAdmission=readRow(admission);
      Row row{};
      row.load(rawAdmission,uid);
      require(row.clientHash==clientHash&&row.serviceHash!=string(40,'0'),identity);
      digest=row.digest;
    }
    check();
  }
  int32_t finish()noexcept{
    int32_t debt=0;
    drop(admission,debt);drop(approval,debt);
    for(int i=5;i>=0;i--)drop(dirs[i],debt);
    return debt;
  }
  ~Admission(){finish();}
};
}
