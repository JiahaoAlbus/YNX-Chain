#pragma once
#include "../Proposal.hpp"

namespace ynx::wallet::confirmation::enrollment {
inline constexpr char domainProof[]="YNX-DESKTOP-CONFIRMATION-POSSESSION/v1";
inline constexpr char challengeName[]="approval-challenge.json";
inline constexpr size_t reviewLimit=32768;
inline bool digest(const string& value){
  return digits(value,64)&&value!=string(64,'0');
}
inline void checkProbe(const string& challenge,const string& expected){
  require(digest(expected)&&hash(challenge)==expected,changed);
}
inline string initial(const string& uid,const string& cd){
  return encode({authorization,uid,wallet,cd,"enroll","first"});
}
struct Challenge {
  string point,op,account,owner,permit,admission,message;
  uint64_t start,end;
  Challenge(const string& challenge,const string& packet,const string& uid,const string& cd){
    decimal(uid,INT32_MAX);
    const auto f=parse(challenge,4096);
    require(f.size()==15&&f[1]=="key-possession"&&f[2]==uid&&f[3]==wallet&&
      f[4]==cd&&digits(cd,40)&&cd!=string(40,'0')&&f[5]==network,identity);
    permit=hash(initial(uid,cd));op=f[7];point=f[10];admission=f[11];
    require(f[6]==permit&&digest(op)&&digest(f[8])&&
      packet.size()<=reviewLimit&&
      f[9]==hash(packet)&&digits(point,130)&&point.substr(0,2)=="04"&&
      digest(admission)&&digest(f[12]),changed);
    start=decimal(f[13],9007199254740991ULL);end=decimal(f[14],9007199254740991ULL);
    require(end>start&&end-start<=600000,expired);
    // Only the already-pinned packet can reach the Foundation parser.
    auto x=object(packet);
    keys(x,@"kind profile original receipt confirmationPoint");
    require(text(x[@"kind"])=="YNX_TESTNET_DEVICE_REVIEW/v1"&&text(x[@"profile"])=="installed-application"&&
      text(x[@"confirmationPoint"])==point,changed);
    auto orig=text(x[@"original"]);
    auto receipt=object(text(x[@"receipt"])),application=object(orig);
    keys(receipt,@"version operationId digest received");keys(application,@"body operationId");
    require(canonical(receipt[@"version"])=="1"&&boolean(receipt[@"received"],true)&&
      text(receipt[@"operationId"])==op&&text(receipt[@"digest"])==hash(orig)&&
      text(application[@"operationId"])==op,changed);
    NSDictionary *body=application[@"body"];
    keys(body,@"kind profile registrySHA256 chainId identity deviceIdentitySHA256 publicBinding publicBindingSHA256");
    require(hash(canonical(body))==op&&text(body[@"kind"])=="YNX_WALLET_DEVICE_APPLICATION/v1"&&
      text(body[@"profile"])=="installed-application"&&text(body[@"chainId"])=="ynx_6423-1"&&
      text(body[@"registrySHA256"])=="5f2ea2546573903d684c2d19f0b568185f043130e44d50e537612deeac579bb6",changed);
    NSDictionary *idn=body[@"identity"];
    keys(idn,@"productId clientId platform applicationId bundleId packageId origin callback account networkId canonicalOwner deviceId");
    owner=text(idn[@"canonicalOwner"]);account=text(idn[@"account"]);
    require(text(idn[@"productId"])=="wallet"&&text(idn[@"clientId"])=="ynx-wallet-macos-v1"&&
      text(idn[@"applicationId"])==wallet&&text(idn[@"bundleId"])==wallet&&text(idn[@"platform"])=="macos"&&
      idn[@"packageId"]==NSNull.null&&text(idn[@"origin"])==string("app://macos/")+wallet&&
      text(idn[@"callback"])=="ynxwallet://wallet-auth/callback"&&text(idn[@"networkId"])==network&&
      owner.size()==42&&owner.substr(0,2)=="0x"&&digits(owner.substr(2),40)&&owner.substr(2)!=string(40,'0')&&hash(owner)==f[8]&&account.substr(0,4)=="ynx1"&&account.size()<=90&&
      std::all_of(account.begin(),account.end(),[](char c){return (c>='a'&&c<='z')||(c>='0'&&c<='9');}),changed);
    message=encode({domainProof,wallet,uid,cd,op,hash(challenge),hash(packet),point},4096);
  }
  void active(uint64_t now)const{require(now>=start&&now<end,expired);}
  NSString* reason()const{
    return ns("仅证明这台 Mac 持有申请的确认密钥。不会签署交易或启用付款。\n账户 "+account+
        "\n原地址 "+owner+"\n申请 "+op+"\n本机用户 "+to_string(getuid()));
  }
};
}
