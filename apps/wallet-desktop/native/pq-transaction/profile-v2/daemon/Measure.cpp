// Run independently of the daemon under an unprivileged audit account.
// All three expected measurements come from the independent installer review.
// No CLI path, socket connection, daemon execution or changes to the installation.
#include "Runtime.hpp"
#include <cstdio>

namespace ynx::wallet::profile::daemon {
namespace {
void signedService(const char* path,const string& serviceHash){
  Held<CFURLRef> url;
  url.value=CFURLCreateFromFileSystemRepresentation(nullptr,
      reinterpret_cast<const UInt8*>(path),CFIndex(strlen(path)),false);
  Held<SecStaticCodeRef> code;
  require(url.value&&SecStaticCodeCreateWithPath(url.value,kSecCSDefaultFlags,&code.value)==errSecSuccess&&code.value,identity);
  require(SecStaticCodeCheckValidity(code.value,kSecCSStrictValidate|kSecCSCheckAllArchitectures,nullptr)==errSecSuccess,identity);
  Held<CFDictionaryRef> meta;
  require(SecCodeCopySigningInformation(code.value,kSecCSSigningInformation,&meta.value)==errSecSuccess&&meta.value,identity);
  codeMetadata(meta.value,serviceIdentifier,serviceHash);
}
void measure(int argc,char** argv){
  require(argc==5,argument);
  const auto uid=uint32_t(decimal(argv[1],INT32_MAX));
  for(int i=2;i<=4;i++)require(digits(argv[i],64)&&string(argv[i])!=string(64,'0'),argument);
  InstalledGraph graph;
  auto client=child(graph.root.get(),to_string(uid),true);
  auto parent=held(client.get());
  require(safeRoot(parent),identity);
  auto file=child(client.get(),"admission.json",false);
  auto record=held(file.get());
  Row row{};
  row.load(readRow(file.get()),uid);
  require(row.digest==argv[4]&&fileHash(graph.daemon.get(),graph.binary)==argv[2]&&
          fileHash(graph.manifest.get(),graph.table)==argv[3],identity);
  signedService(daemonPath,row.serviceHash);
  auto service=named(graph.root.get(),"service");
  require(S_ISDIR(service.st_mode)&&(service.st_mode&07777)==0710&&service.st_uid==row.serviceUID,identity);
  noACL(servicePath);
  const auto original=named(client.get(),"original");
  require(S_ISDIR(original.st_mode)&&original.st_uid==uid&&(original.st_mode&07777)==0700&&
    uint64_t(original.st_dev)==row.device&&uint64_t(original.st_ino)==row.inode,identity);
  graph.check();
  require(unmodified(parent,named(graph.root.get(),to_string(uid)))&&
    unmodified(record,named(client.get(),"admission.json"))&&hash(readRow(file.get()))==row.digest&&
    same(service,named(graph.root.get(),"service"))&&same(original,named(client.get(),"original")),changed);
}
}
}
#ifndef YNX_WALLET_PROFILE_PUBLIC_CHECK
int main(int argc,char** argv){
  using namespace ynx::wallet::profile;
  try{
    daemon::measure(argc,argv);
    require(!daemon::terminalDebt,cleanup);
    puts("Installed graph, measured daemon and admission matched. Runtime access not tested.");
    return 0;
  }catch(const Failure& failure){
    fprintf(stderr,"Wallet profile measurement refused (%d)\n",failure.code);
  }catch(...){}
  return 1;
}
#endif
