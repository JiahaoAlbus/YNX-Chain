// Public controls only. No production socket, role selection, private app,
// Node subprocess, signature, credential or approval is used.
#define YNX_WALLET_PROFILE_PUBLIC_CHECK 1
#include "Service.cpp"
#include "Measure.cpp"
#include <cassert>
#include <iostream>

#ifdef NDEBUG
#error assertions must remain enabled
#endif
namespace {
using namespace ynx::wallet::profile;
namespace d=ynx::wallet::profile::daemon;
using std::string;
template<class F> void refuses(F f){
  try{f();assert(false);}catch(const Failure& error){assert(error.code>0);}
}
void manifest(){
  string a=hash("public sample"),b=hash("public service");
  string header=a+"\tnode\n",footer=b+"\tservice.mjs\n";
  auto set=d::inventory(header+footer);
  assert(set.size()==2&&set.at("node")==a);
  for(const auto& changed:{header,footer,header+header+footer,footer+header,header+footer+"\n",
      header+b+"\t../service.mjs\n"+footer,header+footer.substr(0,footer.size()-1)})
    refuses([&]{d::inventory(changed);});
  for(const auto& path:{"/etc/other","a/../b","a/./b","a//b","a\\q","a\t","a ","."})assert(!d::safeRelative(path));
  assert(d::safeRelative("node_modules/@ynx-chain/wallet-auth/src/index.js"));
  Node node{};
  node.st_uid=0;node.st_gid=0;node.st_nlink=1;node.st_mode=S_IFREG|0444;
  d::immutableFile(node,0444);
  node.st_uid=501;refuses([&]{d::immutableFile(node,0444);});
  node.st_uid=0;node.st_nlink=2;refuses([&]{d::immutableFile(node,0444);});
  node.st_nlink=1;node.st_mode|=0020;refuses([&]{d::immutableFile(node,0444);});
}
void file(){
  char path[]="/private/tmp/ynx-runtime-fd.XXXXXXXX";
  d::FD file(mkstemp(path));
  assert(file.get()>=0&&fchmod(file.get(),0600)==0);
  const string payload(123456,'Y');
  assert(write(file.get(),payload.data(),payload.size())==ssize_t(payload.size()));
  const auto before=held(file.get());
  assert(d::fileHash(file.get(),before)==hash(payload));
  assert(d::readExact(file.get(),payload.size())==payload);
  assert(ftruncate(file.get(),0)==0);
  assert(!d::unmodified(before,held(file.get())));
  refuses([&]{d::fileHash(file.get(),before);});
  file.closeOnce();file.closeOnce();
  assert(unlink(path)==0&&!d::terminalDebt);
}
void framing(){
  auto deadline=[](){return Clock::now()+Milliseconds(100);};
  auto challenge=string(64,'a');
  auto line=encode({version,"acquire","2","public_original",challenge,string(64,'b')});
  auto outer=encode({"501","222",string(40,'1'),wallet,string(64,'b'),base64url(line)});
  assert(decode(base64url(line),1024)==Bytes(line.begin(),line.end()));
  const string expected="[\"501\",\"222\",\""+string(40,'1')+"\",\""+wallet+"\",\""+string(64,'b')+"\",\""+base64url(line)+"\"]\n";
  assert(outer==expected);
  int p[2];
  assert(pipe(p)==0);d::FD reader(p[0]),writer(p[1]);
  d::nonblocking(reader.get());d::nonblocking(writer.get());
  d::sendAll(writer.get(),outer,deadline());
  assert(d::readLine(reader.get(),1024,deadline())==outer);
  d::sendAll(writer.get(),line+line,deadline());
  refuses([&]{d::readLine(reader.get(),1024,deadline());});
  d::sendAll(writer.get(),"truncated",deadline());writer.closeOnce();
  refuses([&]{d::readLine(reader.get(),1024,deadline());});
}
void launch(){
  // In-memory XML and original-file metadata only, no accounts or installation.
  Fields raw={"501","502","505",string(64,'a'),string(64,'b'),string(64,'c'),string(64,'d'),
    "41","42","1700000000","0","41","43","1700000123","999999999"};
  d::LaunchPlan plan(raw);
  for(auto index:{0,1,2,3,4,5,6,7,8,9,10,11,12,13,14}){
    auto bad=raw;bad[index]="0x1";refuses([&]{d::LaunchPlan changed(bad);});
  }
  for(auto change:{std::pair<size_t,string>{1,"501"},{2,"0"},{4,string(64,'0')},{10,"1000000000"},{11,"7"},{12,"42"}}){
    auto bad=raw;bad[change.first]=change.second;refuses([&]{d::LaunchPlan changed(bad);});
  }
  refuses([&]{d::LaunchPlan missing(Fields(raw.begin(),raw.end()-1));});
  refuses([&]{plan.xml("<role>","public_group");});
  refuses([&]{plan.xml("public","group&extra");});
  const auto xml=plan.xml("_public_process","_public_traversal");
  Held<CFDataRef> bytes;
  bytes.value=CFDataCreate(nullptr,reinterpret_cast<const UInt8*>(xml.data()),xml.size());
  assert(bytes.value);
  Held<CFPropertyListRef> plist;
  CFPropertyListFormat format{};
  plist.value=CFPropertyListCreateWithData(nullptr,bytes.value,kCFPropertyListImmutable,&format,nullptr);
  assert(plist.value&&format==kCFPropertyListXMLFormat_v1_0&&CFGetTypeID(plist.value)==CFDictionaryGetTypeID());
  auto dict=static_cast<CFDictionaryRef>(plist.value);
  assert(!CFDictionaryContainsKey(dict,CFSTR("Sockets"))&&!CFDictionaryContainsKey(dict,CFSTR("EnvironmentVariables")));
  auto args=static_cast<CFArrayRef>(CFDictionaryGetValue(dict,CFSTR("ProgramArguments")));
  assert(args&&CFGetTypeID(args)==CFArrayGetTypeID()&&CFArrayGetCount(args)==CFIndex(raw.size()+2));
  raw.insert(raw.begin(),{d::daemonPath,"--serve"});
  for(size_t i=0;i<raw.size();i++){
    auto value=static_cast<CFStringRef>(CFArrayGetValueAtIndex(args,CFIndex(i)));
    char text[512]{};
    assert(value&&CFStringGetCString(value,text,sizeof(text),kCFStringEncodingASCII)&&text==raw[i]);
  }
  Node file{};
  file.st_mode=S_IFREG|0600;file.st_size=4096;file.st_nlink=1;file.st_uid=502;
  file.st_dev=41;file.st_ino=43;file.st_birthtimespec={1700000123,999999999};
  plan.database.match(file,502,true);
  auto reject=[&](Node candidate){refuses([&]{plan.database.match(candidate,502,true);});};
  auto altered=file;altered.st_mode|=0004;reject(altered);
  altered=file;altered.st_mode=S_IFLNK|0600;reject(altered);
  altered=file;altered.st_ino+=1;reject(altered);
  altered=file;altered.st_size=0;reject(altered);
  altered=file;altered.st_nlink=2;reject(altered);
  altered=file;altered.st_uid=501;reject(altered);
  altered=file;altered.st_birthtimespec.tv_nsec-=1;reject(altered);
  Node dir=file;dir.st_mode=S_IFDIR|0700;dir.st_ino=42;dir.st_birthtimespec={1700000000,0};
  plan.directory.match(dir,502,false);
  dir.st_mode|=0020;refuses([&]{plan.directory.match(dir,502,false);});
}
void controls(){
  refuses([]{d::measure(1,nullptr);});
  char path[PROC_PIDPATHINFO_MAXSIZE]{};
  assert(proc_pidpath(getpid(),path,sizeof(path))>0);
  refuses([&]{d::signedService(path,string(40,'1'));});
  const auto fd=open("/Library/Application Support",O_RDONLY|O_DIRECTORY|O_NOFOLLOW|O_CLOEXEC);
  assert(fd>=0);d::FD root(fd);
  noACL(fd);assert(safeRoot(held(fd)));
  int p[2];
  assert(socketpair(AF_UNIX,SOCK_STREAM,0,p)==0);
  d::FD peer(p[0]),other(p[1]);
  // Same UID cannot stand in for the independent service identity.
  refuses([&]{d::Peer unauthorized(peer.get());});
  refuses([&]{d::waitFor(peer.get(),POLLIN,Clock::now()+Milliseconds(15));});
}
}
int main(){
  const char* stage="manifest";
  try{
    manifest();stage="file";file();stage="frames";framing();stage="launch";launch();stage="controls";controls();
    assert(!d::terminalDebt);
    std::cout<<"PASS runtime inventory, exact file, launch plist, UID, DB identity, pipe frames, timeout, peer refusal\n";
  }catch(const Failure& error){
    std::cerr<<stage<<" failed with "<<error.code<<" errno "<<errno<<"\n";return 1;
  }
}
