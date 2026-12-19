// Independent operator, static inspection only. No code in the inspected
// bundle is imported. No privilege change, private file read or socket open.
#include "../daemon/Launch.hpp"
#include <cstdio>

namespace ynx::wallet::profile::registration {
using namespace daemon;
inline constexpr char installed[]="/Library/Application Support/YNX Wallet/Application/YNX Wallet.app";
inline constexpr char registryFile[]="5f2ea2546573903d684c2d19f0b568185f043130e44d50e537612deeac579bb6";
inline bool team(const string& x){
  return x.size()==10&&std::all_of(x.begin(),x.end(),[](char c){return (c>='A'&&c<='Z')||(c>='0'&&c<='9');});
}
inline bool equals(CFDictionaryRef dict,CFStringRef key,CFStringRef expected){
  const auto value=CFDictionaryGetValue(dict,key);
  return value&&CFGetTypeID(value)==CFStringGetTypeID()&&CFEqual(value,expected);
}
inline void releaseFlags(CFDictionaryRef metadata){
  auto flags=static_cast<CFNumberRef>(CFDictionaryGetValue(metadata,kSecCodeInfoFlags));
  int bits=0;
  require(flags&&CFGetTypeID(flags)==CFNumberGetTypeID()&&CFNumberGetValue(flags,kCFNumberIntType,&bits)&&
    !(bits&kSecCodeSignatureAdhoc)&&(bits&kSecCodeSignatureRuntime),identity);
  auto entitlements=static_cast<CFDictionaryRef>(CFDictionaryGetValue(metadata,kSecCodeInfoEntitlementsDict));
  if(entitlements){
    require(CFGetTypeID(entitlements)==CFDictionaryGetTypeID(),identity);
    auto debug=CFDictionaryGetValue(entitlements,CFSTR("com.apple.security.get-task-allow"));
    require(!debug||debug==kCFBooleanFalse,identity);
  }
}
inline void ordinaryApp(CFDictionaryRef info){
  require(info&&CFGetTypeID(info)==CFDictionaryGetTypeID()&&
    equals(info,CFSTR("CFBundleIdentifier"),CFSTR("com.ynxweb4.wallet.macos"))&&
    equals(info,CFSTR("CFBundleExecutable"),CFSTR("YNX Wallet"))&&
    equals(info,CFSTR("CFBundleName"),CFSTR("YNX Wallet"))&&
    (!CFDictionaryContainsKey(info,CFSTR("CFBundleDisplayName"))||
     equals(info,CFSTR("CFBundleDisplayName"),CFSTR("YNX Wallet"))),identity);
}
inline std::pair<string,string> metadata(const string& path,bool app){
  Held<CFURLRef> url;
  url.value=CFURLCreateFromFileSystemRepresentation(nullptr,reinterpret_cast<const UInt8*>(path.data()),path.size(),app);
  Held<SecStaticCodeRef> code;
  require(url.value&&SecStaticCodeCreateWithPath(url.value,kSecCSDefaultFlags,&code.value)==errSecSuccess&&code.value,identity);
  Held<CFDictionaryRef> info;
  require(SecCodeCopySigningInformation(code.value,kSecCSSigningInformation,&info.value)==errSecSuccess&&info.value,identity);
  releaseFlags(info.value);
  auto teamString=static_cast<CFStringRef>(CFDictionaryGetValue(info.value,kSecCodeInfoTeamIdentifier));
  auto cd=static_cast<CFDataRef>(CFDictionaryGetValue(info.value,kSecCodeInfoUnique));
  char text[11]{};
  require(teamString&&CFGetTypeID(teamString)==CFStringGetTypeID()&&CFStringGetLength(teamString)==10&&
    CFStringGetCString(teamString,text,sizeof(text),kCFStringEncodingASCII)&&team(text)&&
    cd&&CFGetTypeID(cd)==CFDataGetTypeID()&&CFDataGetLength(cd)==20,identity);
  return {text,hex(CFDataGetBytePtr(cd),20)};
}
inline void signedRole(const string& path,bool app,const string& teamId,const string& digest){
  require(team(teamId)&&digits(digest,40)&&digest!=string(40,'0'),argument);
  const string id=app?wallet:serviceIdentifier;
  const string source="identifier \""+id+"\" and anchor apple generic and "
      "certificate leaf[subject.OU] = \""+teamId+"\"";
  Held<CFStringRef> text;
  text.value=CFStringCreateWithCString(nullptr,source.c_str(),kCFStringEncodingASCII);
  Held<SecRequirementRef> rule;
  require(text.value&&SecRequirementCreateWithString(text.value,kSecCSDefaultFlags,&rule.value)==errSecSuccess&&rule.value,invalid);
  Held<CFURLRef> url;
  url.value=CFURLCreateFromFileSystemRepresentation(nullptr,reinterpret_cast<const UInt8*>(path.data()),path.size(),app);
  Held<SecStaticCodeRef> code;
  require(url.value&&SecStaticCodeCreateWithPath(url.value,kSecCSDefaultFlags,&code.value)==errSecSuccess&&code.value,identity);
  SecCSFlags flags=kSecCSNoNetworkAccess|kSecCSCheckAllArchitectures|kSecCSStrictValidate;
  if(app)flags|=kSecCSCheckNestedCode|kSecCSRestrictSymlinks;
  require(SecStaticCodeCheckValidity(code.value,flags,rule.value)==errSecSuccess,identity);
  Held<CFDictionaryRef> info;
  require(SecCodeCopySigningInformation(code.value,kSecCSSigningInformation,&info.value)==errSecSuccess&&info.value,identity);
  codeMetadata(info.value,id,digest);
  releaseFlags(info.value);
  Held<CFStringRef> expected;
  expected.value=CFStringCreateWithCString(nullptr,teamId.c_str(),kCFStringEncodingASCII);
  require(expected.value&&equals(info.value,kSecCodeInfoTeamIdentifier,expected.value),identity);
  if(app)ordinaryApp(static_cast<CFDictionaryRef>(CFDictionaryGetValue(info.value,kSecCodeInfoPList)));
}
inline void appPath(const string& app){
  require(app==installed,argument);
}
inline Node protectedBundle(const string& app){
  appPath(app);
  string path=app;
  Node selected{};
  if(lstat(path.c_str(),&selected)!=0)throw Failure{errno==ENOENT?absent:io};
  for(;;){
    require(safeRoot(named(AT_FDCWD,path)),identity);
    noACL(path.c_str());
    if(path=="/")break;
    path.resize(std::max<size_t>(1,path.find_last_of('/')));
  }
  require(unmodified(selected,named(AT_FDCWD,app)),changed);
  return selected;
}
inline void sameUsers(uid_t uid,uid_t role,gid_t gid){
  require(uid>0&&role>0&&uid!=role&&getuid()==uid&&geteuid()==uid&&getgid()==getegid(),identity);
  auto user=getpwuid(uid);
  require(user&&user->pw_uid==uid,identity);
  auto service=getpwuid(role);
  require(service&&service->pw_uid==role&&service->pw_name&&simpleName(service->pw_name),identity);
  const string name=service->pw_name;
  service=getpwnam(name.c_str());require(service&&service->pw_uid==role,identity);
  auto group=getgrgid(gid);
  require(group&&group->gr_gid==gid&&group->gr_name&&simpleName(group->gr_name),identity);
  const string label=group->gr_name;
  group=getgrnam(label.c_str());require(group&&group->gr_gid==gid,identity);
  uuid_t account{},traverse{};int member=0;
  require(mbr_uid_to_uuid(uid,account)==0&&mbr_gid_to_uuid(gid,traverse)==0&&
    mbr_check_membership(account,traverse,&member)==0&&member==1,identity);
}
inline void noExisting(int dir,const char* name){
  Node unused{};
  require(fstatat(dir,name,&unused,AT_SYMLINK_NOFOLLOW)<0&&errno==ENOENT,concurrent);
}
inline void inspectRuntime(const Inventory& content){
  // Keep preflight compatible with the actual installer and its first-use
  // journal. A module-only graph or the earlier 109-leaf runtime is incomplete.
  const auto registry=content.find("node_modules/@ynx-chain/wallet-auth/product-session-registry.json");
  require(registry!=content.end()&&registry->second==registryFile,identity);
  for(const auto* required:{"commission","first-use","entry","channel","ledger","review","wire","selection","live"})
    require(content.count(string("apps/wallet-desktop/scripts/auth-service/transaction-profile/")+required+".mjs"),absent);
}
inline void inspectAdmission(const string& line,const Fields& in,const Node& original){
  Row row{};
  row.load(line,uid_t(decimal(in.at(1),INT32_MAX)));
  require(row.digest==in.at(10)&&row.clientHash==in.at(6)&&row.serviceHash==in.at(7)&&
          to_string(row.serviceUID)==in.at(2)&&row.device==uint64_t(original.st_dev)&&
          row.inode==uint64_t(original.st_ino),identity);
}
inline Fields observe(const Fields& in){
  // The only self-measurement mode is informational. Its distinct label
  // must never be accepted as an independently selected measurement.
  const bool facts=in.size()==1&&in[0]=="--facts";
  const bool compare=in.size()==11;
  require(facts||in.size()==10||compare,argument);
  if(compare)require(digits(in[10],64)&&in[10]!=string(64,'0'),argument);
  const string app=installed;
  if(!facts){
    appPath(in[0]);
    require(team(in[4])&&team(in[5])&&in[6]!=in[7],argument);
    for(size_t i=6;i<10;i++)require(digits(in[i],i<8?40:64)&&in[i]!=string(in[i].size(),'0'),argument);
  }
  const auto uid=getuid();
  require(uid&&uid<=INT32_MAX&&getuid()==geteuid()&&getgid()==getegid(),identity);
  const auto user=to_string(uid);
  const auto appID=protectedBundle(app);
  InstalledGraph graph;
  require(graph.binary.st_size>0&&graph.binary.st_size<67108864&&graph.table.st_size>0&&graph.table.st_size<=1048576,identity);
  inspectRuntime(inventory(readExact(graph.manifest.get(),size_t(graph.table.st_size))));
  const auto roleHash=fileHash(graph.daemon.get(),graph.binary),runtimeHash=fileHash(graph.manifest.get(),graph.table);
  auto dir=child(graph.root.get(),user,true);
  const auto parent=held(dir.get());
  require(safeRoot(parent)&&local(dir.get()),identity);
  auto original=child(dir.get(),"original",true);
  const auto n=held(original.get()),svc=named(graph.root.get(),"service");
  const auto role=svc.st_uid,gid=svc.st_gid;
  require(n.st_uid==uid&&(n.st_mode&07777)==0700&&local(original.get())&&n.st_birthtimespec.tv_sec>0&&
    S_ISDIR(svc.st_mode)&&role>0&&role<=INT32_MAX&&gid>0&&gid<=INT32_MAX&&(svc.st_mode&07777)==0710,identity);
  require(n.st_dev==named(AT_FDCWD,"/System/Volumes/Data").st_dev&&svc.st_dev==n.st_dev,identity);
  sameUsers(uid,role,gid);
  FD admission;
  Node prior{};
  if(compare){
    admission.adopt(openat(dir.get(),"admission.json",O_RDONLY|O_NONBLOCK|O_CLOEXEC|O_NOFOLLOW));
    prior=held(admission.get());
  }
  if(!facts)require(user==in[1]&&to_string(role)==in[2]&&to_string(gid)==in[3]&&roleHash==in[8]&&runtimeHash==in[9],identity);
  const auto current=[&]{
    if(compare){
      require(unmodified(prior,named(dir.get(),"admission.json"))&&unmodified(prior,held(admission.get())),changed);
      inspectAdmission(readRow(admission.get()),in,n);
    }else noExisting(dir.get(),"admission.json");
    noExisting(dir.get(),"selection.json");
    noExisting(graph.root.get(),"service/profile.sock");
    noACL(servicePath);noACL(original.get());noACL(dir.get());
    require(unmodified(appID,protectedBundle(app))&&unmodified(parent,named(graph.root.get(),user))&&
      unmodified(svc,named(graph.root.get(),"service"))&&unmodified(n,named(dir.get(),"original"))&&
      unmodified(n,held(original.get())),changed);
    graph.check();
  };
  current();
  const auto client=metadata(app,true);
  const auto service=metadata(daemonPath,false);
  require(client.second!=service.second,identity);
  if(!facts)require(client.first==in[4]&&service.first==in[5]&&client.second==in[6]&&service.second==in[7],identity);
  signedRole(app,true,client.first,client.second);
  signedRole(daemonPath,false,service.first,service.second);
  auto contents=child(AT_FDCWD,app+"/Contents",true);
  auto resources=child(contents.get(),"Resources",true);
  auto packages=child(resources.get(),"packages",true);
  auto sdk=child(packages.get(),"wallet-auth",true);
  for(int fd:{contents.get(),resources.get(),packages.get(),sdk.get()})require(safeRoot(held(fd)),identity);
  auto registry=child(sdk.get(),"product-session-registry.json",false);
  const auto r=held(registry.get());
  require(r.st_uid==0&&!(r.st_mode&0022)&&r.st_nlink==1&&fileHash(registry.get(),r)==registryFile,identity);
  current();
  sameUsers(uid,role,gid);
  Fields report={version,facts?"unapproved-facts":compare?"comparison":"measurement",user,to_string(role),to_string(gid),
    client.first,service.first,client.second,service.second,roleHash,runtimeHash,
    to_string(n.st_dev),to_string(n.st_ino),to_string(n.st_birthtimespec.tv_sec),to_string(n.st_birthtimespec.tv_nsec),
    registryFile};
  if(compare)report.push_back(in[10]);
  return report;
}
} // namespace
#ifndef YNX_WALLET_REGISTRATION_PUBLIC_CHECK
int main(int argc,char** argv){
  using namespace ynx::wallet::profile;
  try{
    const auto data=registration::observe(Fields(argv+1,argv+argc));
    require(!daemon::terminalDebt,cleanup);
    const auto line=encode(data);
    return fwrite(line.data(),1,line.size(),stdout)==line.size()&&fflush(stdout)==0?0:1;
  }catch(const Failure& e){fprintf(stderr,"PQ_PROFILE_MEASUREMENT_REFUSED (%d)\n",e.code);}
  catch(...){fputs("PQ_PROFILE_MEASUREMENT_REFUSED\n",stderr);}
  return 1;
}
#endif
