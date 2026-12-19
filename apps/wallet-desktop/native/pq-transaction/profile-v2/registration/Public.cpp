// Public syntax controls. Does not execute Wallet, create state or sign.
#define YNX_WALLET_REGISTRATION_PUBLIC_CHECK
#include "Inspect.cpp"
#include <cassert>
#include <iostream>
#ifdef NDEBUG
#error tests require assertions
#endif
namespace {
using namespace ynx::wallet::profile;
namespace r=ynx::wallet::profile::registration;
template<class F>void rejects(F run,int32_t code){
  try{run();}catch(const Failure& e){assert(e.code==code);return;}
  assert(false);
}
void clientFlags(int bits,bool debug){
  const void* keys[]={CFSTR("com.apple.security.get-task-allow")};
  const void* values[]={debug?kCFBooleanTrue:kCFBooleanFalse};
  Held<CFDictionaryRef> ent;
  ent.value=CFDictionaryCreate(nullptr,keys,values,1,&kCFTypeDictionaryKeyCallBacks,&kCFTypeDictionaryValueCallBacks);
  Held<CFNumberRef> flags;
  flags.value=CFNumberCreate(nullptr,kCFNumberIntType,&bits);
  const void* metaKeys[]={kSecCodeInfoFlags,kSecCodeInfoEntitlementsDict};
  const void* metaValues[]={flags.value,ent.value};
  Held<CFDictionaryRef> meta;
  meta.value=CFDictionaryCreate(nullptr,metaKeys,metaValues,2,&kCFTypeDictionaryKeyCallBacks,&kCFTypeDictionaryValueCallBacks);
  r::releaseFlags(meta.value);
}
void plist(CFStringRef id,CFStringRef launcher){
  const void* keys[]={CFSTR("CFBundleIdentifier"),CFSTR("CFBundleExecutable"),CFSTR("CFBundleName")};
  const void* values[]={id,launcher,CFSTR("YNX Wallet")};
  Held<CFDictionaryRef> meta;
  meta.value=CFDictionaryCreate(nullptr,keys,values,3,&kCFTypeDictionaryKeyCallBacks,&kCFTypeDictionaryValueCallBacks);
  r::ordinaryApp(meta.value);
}
}
int main(int argc,char** argv){
  assert(argc==1);
  auto runtime=kSecCodeSignatureRuntime;
  clientFlags(runtime,false);
  rejects([&]{clientFlags(runtime|kSecCodeSignatureAdhoc,false);},identity);
  rejects([&]{clientFlags(runtime,true);},identity);
  rejects([&]{clientFlags(0,false);},identity);
  plist(CFSTR("com.ynxweb4.wallet.macos"),CFSTR("YNX Wallet"));
  rejects([]{plist(CFSTR("com.ynxweb4.wallet.accountqa"),CFSTR("YNX Wallet"));},identity);
  rejects([]{plist(CFSTR("com.ynxweb4.wallet.macos"),CFSTR("WalletLocal"));},identity);
  rejects([]{plist(CFSTR("com.ynxweb4.developer.macos"),CFSTR("YNX Wallet"));},identity);
  rejects([]{r::appPath("/Applications/YNX Wallet.app");},argument);
  rejects([]{r::appPath(string(r::installed)+"/..");},argument);
  rejects([]{r::sameUsers(getuid(),getuid(),getgid());},identity);
  rejects([]{r::observe({"--other"});},argument);
  rejects([&]{r::metadata(argv[0],false);},identity);
  // Exercise the actual Apple requirement compiler and reject this control
  // executable on both paths. A bad expression would raise invalid.
  for(bool app:{false,true})
    rejects([&]{r::signedRole(argv[0],app,"PUBLIC0001",string(40,'a'));},identity);
  if(std::cin.peek()!=EOF){
    string line;
    std::getline(std::cin,line);
    Row row;
    line+='\n';
    row.load(line,501);
    Node directory{};directory.st_dev=16777240;directory.st_ino=9007199254740993ULL;
    Fields in={r::installed,"501","503","504","PUBLIC0001","PUBLIC0002",string(40,'a'),string(40,'b'),
      string(64,'c'),string(64,'d'),hash(line)};
    r::inspectAdmission(line,in,directory);
    for(auto index:{1,2,6,7,10}){
      auto other=in;
      other[index]=index<6?"777":string(in.at(index).size(),'e');
      rejects([&]{r::inspectAdmission(line,other,directory);},identity);
    }
    directory.st_ino++;
    rejects([&]{r::inspectAdmission(line,in,directory);},identity);
    auto table=daemon::Inventory{{"node_modules/@ynx-chain/wallet-auth/product-session-registry.json",r::registryFile}};
    for(const auto* module:{"entry","channel","ledger","review","wire","selection","live"})
      table[string("apps/wallet-desktop/scripts/auth-service/transaction-profile/")+module+".mjs"]=string(64,'b');
    rejects([&]{r::inspectRuntime(table);},absent);
    for(const auto* module:{"commission","first-use"})
      table[string("apps/wallet-desktop/scripts/auth-service/transaction-profile/")+module+".mjs"]=string(64,'c');
    r::inspectRuntime(table);
    std::cout<<row.digest<<"\n";
  }
  return 0;
}
