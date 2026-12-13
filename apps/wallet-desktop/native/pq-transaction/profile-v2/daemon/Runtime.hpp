#pragma once
#include "../Platform.hpp"
#include <dirent.h>
#include <libproc.h>
#include <map>

namespace ynx::wallet::profile::daemon {
inline constexpr char base[]="/Library/Application Support/YNX Wallet/PQ-V2";
inline constexpr char daemonPath[]="/Library/Application Support/YNX Wallet/PQ-V2/profiled";
inline constexpr char nodePath[]="/Library/Application Support/YNX Wallet/PQ-V2/runtime/node";
inline constexpr char scriptPath[]="/Library/Application Support/YNX Wallet/PQ-V2/runtime/service.mjs";

inline int32_t terminalDebt=0;
class FD {
  int value=-1;
public:
  explicit FD(int n=-1):value(n){}
  FD(const FD&)=delete;
  FD& operator=(const FD&)=delete;
  FD(FD&& other)noexcept:value(other.value){other.value=-1;}
  ~FD(){closeOnce();}
  int get()const{return value;}
  void closeOnce(){drop(value,terminalDebt);}
  void adopt(int fd){require(value<0&&fd>=0,io);value=fd;}
};

inline bool unmodified(const Node& a,const Node& b){
  return same(a,b)&&a.st_size==b.st_size&&a.st_nlink==b.st_nlink&&
    a.st_ctimespec.tv_sec==b.st_ctimespec.tv_sec&&a.st_ctimespec.tv_nsec==b.st_ctimespec.tv_nsec&&
    a.st_mtimespec.tv_sec==b.st_mtimespec.tv_sec&&a.st_mtimespec.tv_nsec==b.st_mtimespec.tv_nsec;
}
inline void immutableFile(const Node& n,mode_t mode){
  require(S_ISREG(n.st_mode)&&n.st_uid==0&&n.st_gid==0&&n.st_nlink==1&&(n.st_mode&07777)==mode,identity);
}
inline FD child(int parent,const string& name,bool directory){
  FD fd(openat(parent,name.c_str(),O_CLOEXEC|O_RDONLY|O_NOFOLLOW|O_NONBLOCK|(directory?O_DIRECTORY:0)));
  require(fd.get()>=0,absent);
  auto node=held(fd.get());
  require(same(node,named(parent,name))&&(directory?S_ISDIR(node.st_mode):S_ISREG(node.st_mode)),changed);
  noACL(fd.get());
  return fd;
}
inline bool safeRelative(const string& path){
  if(path.empty()||path.size()>1024||path.front()=='/'||path.back()=='/')return false;
  size_t part=0;
  unsigned depth=0;
  for(size_t i=0;i<=path.size();i++){
    if(i==path.size()||path[i]=='/'){
      const auto name=path.substr(part,i-part);
      if(name.empty()||name=="."||name==".."||name.size()>255||++depth>64)return false;
      part=i+1;
    }else if(!safe(path[i])&&path[i]!='@'&&path[i]!='+')return false;
  }
  return true;
}
using Inventory=std::map<string,string>;
inline Inventory inventory(const string& body){
  require(!body.empty()&&body.size()<=16*1024*1024&&body.back()=='\n',invalid);
  Inventory result;
  for(size_t start=0;start<body.size();){
    const auto end=body.find('\n',start);
    require(end!=string::npos&&end-start>=66&&end-start<=1024&&body[start+64]=='\t',invalid);
    auto expected=body.substr(start,64),name=body.substr(start+65,end-start-65);
    require(digits(expected,64)&&safeRelative(name)&&
      (result.empty()||result.rbegin()->first<name)&&result.size()<65536,invalid);
    result.emplace(std::move(name),std::move(expected));
    start=end+1;
  }
  require(result.count("node")&&result.count("service.mjs"),invalid);
  return result;
}
inline string readExact(int fd,size_t count){
  require(count<=16*1024*1024,invalid);
  string bytes(count,'\0');
  size_t have=0;
  while(have<count){
    auto n=pread(fd,bytes.data()+have,count-have,off_t(have));
    require(n>0,io);have+=size_t(n);
  }
  return bytes;
}
inline string fileHash(int fd,const Node& before){
  require(before.st_size>=0&&before.st_size<=1024LL*1024*1024,invalid);
  CC_SHA256_CTX ctx{};
  require(CC_SHA256_Init(&ctx)==1,io);
  std::array<uint8_t,65536> chunk{};
  off_t offset=0;
  while(offset<before.st_size){
    const auto n=pread(fd,chunk.data(),std::min<off_t>(before.st_size-offset,chunk.size()),offset);
    require(n>0&&CC_SHA256_Update(&ctx,chunk.data(),static_cast<CC_LONG>(n))==1,io);offset+=n;
  }
  uint8_t digest[CC_SHA256_DIGEST_LENGTH]{};
  require(CC_SHA256_Final(digest,&ctx)==1&&unmodified(before,held(fd)),changed);
  return hex(digest,sizeof(digest));
}

struct DirectoryEntries {
  DIR* dir;
  explicit DirectoryEntries(int parent):dir(nullptr){
    const int fd=openat(parent,".",O_RDONLY|O_DIRECTORY|O_NOFOLLOW|O_CLOEXEC);
    require(fd>=0,io);
    dir=fdopendir(fd);
    if(!dir&&close(fd)!=0)terminalDebt=cleanup;
    require(dir,io);
  }
  ~DirectoryEntries(){if(closedir(dir)!=0)terminalDebt=cleanup;}
};

struct InstalledGraph {
  FD root,daemon,manifest,runtime;
  Node anchor{},binary{},table{},directory{};
  std::map<string,Node> objects;
  void verifyTree(int fd,const string& prefix,Inventory& expected){
    DirectoryEntries entries(fd);
    for(;;){
      errno=0;
      auto item=readdir(entries.dir);
      if(!item){require(errno==0,io);break;}
      const string leaf=item->d_name;
      if(leaf=="."||leaf=="..")continue;
      auto name=prefix+leaf;
      require(safeRelative(name)&&objects.size()<131072,invalid);
      const auto n=named(fd,leaf);
      require(objects.emplace(name,n).second,invalid);
      if(S_ISDIR(n.st_mode)){
        require(safeRoot(n)&&n.st_gid==0,identity);
        auto nested=child(fd,leaf,true);
        require(same(n,held(nested.get())),changed);
        verifyTree(nested.get(),name+"/",expected);
      }else{
        immutableFile(n,name=="node"?0555:0444);
        const auto found=expected.find(name);
        require(found!=expected.end(),invalid);
        auto file=child(fd,leaf,false);
        require(unmodified(n,held(file.get()))&&fileHash(file.get(),n)==found->second,changed);
        expected.erase(found);
      }
      require(unmodified(n,named(fd,leaf)),changed);
    }
  }
  static FD selectRoot(){
    FD path[5];
    const char* names[]={"/","Library","Application Support","YNX Wallet","PQ-V2"};
    for(size_t i=0;i<5;i++){
      const auto parent=i?path[i-1].get():AT_FDCWD;
      path[i].adopt(openat(parent,names[i],O_RDONLY|O_DIRECTORY|O_CLOEXEC|O_NOFOLLOW));
      const auto s=held(path[i].get());
      require(safeRoot(s)&&same(s,named(parent,names[i])),identity);
      noACL(path[i].get());
    }
    return std::move(path[4]);
  }
  InstalledGraph():root(selectRoot()),daemon(child(root.get(),"profiled",false)),
      manifest(child(root.get(),"runtime.tsv",false)),runtime(child(root.get(),"runtime",true)){
    require(getuid()>0&&getuid()==geteuid()&&getgid()==getegid(),identity);
    anchor=held(root.get());binary=held(daemon.get());table=held(manifest.get());directory=held(runtime.get());
    immutableFile(binary,0555);immutableFile(table,0444);
    require(safeRoot(directory)&&directory.st_gid==0&&local(runtime.get()),identity);
    auto expected=inventory(readExact(manifest.get(),size_t(table.st_size)));
    verifyTree(runtime.get(),"",expected);
    require(expected.empty(),changed);
    check();
  }
  void check()const{
    require(!terminalDebt,cleanup);
    auto selected=selectRoot();
    require(same(anchor,held(selected.get()))&&same(anchor,held(root.get()))&&
      unmodified(binary,named(root.get(),"profiled"))&&unmodified(binary,held(daemon.get()))&&
      unmodified(table,named(root.get(),"runtime.tsv"))&&unmodified(table,held(manifest.get()))&&
      unmodified(directory,named(root.get(),"runtime"))&&unmodified(directory,held(runtime.get())),changed);
    for(auto& entry:objects)require(unmodified(entry.second,named(runtime.get(),entry.first)),changed);
  }
};

struct Runtime final : InstalledGraph {
  Runtime(){
    char path[PROC_PIDPATHINFO_MAXSIZE]{};
    require(proc_pidpath(getpid(),path,sizeof(path))>0&&string(path)==daemonPath,identity);
  }
};

struct Registration {
  FD dir,fd;
  Node parent{},file{};
  Row row;
  const uid_t client;
  Registration(Runtime& runtime,uid_t uid):dir(child(runtime.root.get(),to_string(uid),true)),
      fd(child(dir.get(),"admission.json",false)),client(uid){
    require(uid>0&&uid!=getuid(),identity);
    parent=held(dir.get());file=held(fd.get());
    require(safeRoot(parent),identity);
    row.load(readRow(fd.get()),uid);
    require(row.serviceUID==getuid(),identity);
    current(runtime);
  }
  void current(Runtime& runtime)const{
    require(same(parent,named(runtime.root.get(),to_string(client)))&&
      unmodified(file,named(dir.get(),"admission.json"))&&unmodified(file,held(fd.get()))&&
      hash(readRow(fd.get()))==row.digest,changed);
    codeIs(row.serviceId,row.serviceHash);
  }
};
}
