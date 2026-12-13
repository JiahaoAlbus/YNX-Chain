#pragma once
#include <CommonCrypto/CommonDigest.h>
#include <algorithm>
#include <cstdint>
#include <limits>
#include <string>
#include <vector>

namespace ynx::wallet::profile {
using Bytes=std::vector<uint8_t>;
using Fields=std::vector<std::string>;
inline constexpr char version[]="YNX-DESKTOP-PQ-PROFILE/v2";
inline constexpr char wallet[]="com.ynxweb4.wallet.macos";
inline constexpr char serviceIdentifier[]="com.ynxweb4.wallet.isolated.profile-v2";
inline constexpr char network[]="16366ff25bcc73c6bb95d12733be74d1ac885d3daf518ddd0e4bd4438cff243f";
inline constexpr char registry[]="3a14a20e835778b1baa690367256d5dff0a6457df20571a1a6042845a7dfed68";
inline constexpr char socketPath[]="/Library/Application Support/YNX Wallet/PQ-V2/service/profile.sock";
enum Status : int32_t { argument=2201, absent=2202, identity=2203, changed=2204,
  io=2205, unavailable=2206, expired=2207, invalid=2208, concurrent=2209,
  cleanup=2210, unknown=2211, protocol=2212 };
struct Failure { int32_t code; };
inline void require(bool ok,int32_t code=invalid){if(!ok)throw Failure{code};}

inline std::string hex(const uint8_t* p,size_t n){
  constexpr char alphabet[]="0123456789abcdef";
  std::string s;
  for(size_t i=0;i<n;i++){s+=alphabet[p[i]>>4];s+=alphabet[p[i]&15];}
  return s;
}
inline std::string hash(const std::string& s){
  require(s.size()<=UINT32_MAX);
  uint8_t d[CC_SHA256_DIGEST_LENGTH];
  require(CC_SHA256(s.data(),static_cast<CC_LONG>(s.size()),d)!=nullptr,io);
  return hex(d,sizeof(d));
}
inline bool digits(const std::string& s,size_t n){
  return s.size()==n&&std::all_of(s.begin(),s.end(),[](char c){return (c>='0'&&c<='9')||(c>='a'&&c<='f');});
}
inline Bytes raw(const std::string& s,size_t n){
  require(digits(s,2*n));
  Bytes b(n);
  auto digit=[](char c){return c>='a'?c-'a'+10:c-'0';};
  for(size_t i=0;i<n;i++)b[i]=static_cast<uint8_t>(digit(s[2*i])*16+digit(s[2*i+1]));
  return b;
}
inline uint64_t decimal(const std::string& s,uint64_t maximum=UINT64_MAX){
  require(!s.empty()&&s.front()!='0'&&s.size()<=20);
  uint64_t v=0;
  for(char c:s){
    require(c>='0'&&c<='9');
    const auto d=uint64_t(c-'0');
    require(d<=maximum&&v<=(maximum-d)/10);
    v=v*10+d;
  }
  return v;
}
inline constexpr size_t originalLimit=8*1024*1024;
inline constexpr size_t publishLimit=12*1024*1024;
inline constexpr size_t envelopeLimit=16*1024*1024;
inline std::string base64url(const std::string& bytes){
  static const char alphabet[]="ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  std::string result;result.reserve((bytes.size()*4+2)/3);
  unsigned bits=0,buf=0;
  for(unsigned char c:bytes){
    buf=(buf<<8)|c;bits+=8;
    while(bits>=6){bits-=6;result+=alphabet[(buf>>bits)&63u];}
  }
  if(bits)result+=alphabet[(buf<<(6-bits))&63u];
  return result;
}
inline int b64digit(char c){
  if(c>='A'&&c<='Z')return c-'A';
  if(c>='a'&&c<='z')return c-'a'+26;
  if(c>='0'&&c<='9')return c-'0'+52;
  return c=='-'?62:c=='_'?63:-1;
}
inline bool operation(const std::string& s){
  return !s.empty()&&s.size()<=128&&std::all_of(s.begin(),s.end(),[](char c){return b64digit(c)>=0;});
}
inline Bytes decode(const std::string& s,size_t maximum){
  require(!s.empty()&&s.size()<=(maximum*4+2)/3&&s.size()%4!=1);
  Bytes bytes;bytes.reserve(s.size()*3/4);
  unsigned bits=0,value=0;
  for(char c:s){
    int d=b64digit(c);require(d>=0);
    value=(value<<6)|unsigned(d);bits+=6;
    if(bits>=8){
      bits-=8;bytes.push_back(uint8_t(value>>bits));
      value&=(1u<<bits)-1;
    }
  }
  require(value==0&&!bytes.empty()&&bytes.size()<=maximum);
  return bytes;
}
// Only canonical ASCII positional frames. No general JSON object, escape,
// framing ambiguity, empty field, trailing byte or extension is accepted.
inline bool safe(char c){return c=='.'||c=='/'||b64digit(c)>=0;}
inline Fields parse(const std::string& frame,size_t limit){
  require(frame.size()>=6&&frame.size()<=limit&&frame.front()=='['&&frame.compare(frame.size()-2,2,"]\n")==0,protocol);
  Fields f;
  for(size_t p=1;;){
    require(f.size()<20&&p<frame.size()-2&&frame[p++]=='"',protocol);
    size_t a=p;
    while(p<frame.size()-2&&safe(frame[p]))p++;
    require(a<p&&p<frame.size()-2&&frame[p]=='"',protocol);
    f.emplace_back(frame,a,p-a);p++;
    if(p==frame.size()-2)break;
    require(frame[p++]==',',protocol);
  }
  require(f.size()>=2&&f[0]==version,protocol);
  return f;
}
inline std::string encode(const Fields& f,size_t limit=1024){
  std::string frame="[";
  for(const auto& s:f){
    require(!s.empty()&&std::all_of(s.begin(),s.end(),safe),protocol);
    if(frame.size()!=1)frame+=',';
    frame+='"';frame+=s;frame+='"';
  }
  frame+="]\n";require(frame.size()<=limit,protocol);return frame;
}
inline Fields expectedPublishAck(const std::string& id,const std::string& challenge,
                                 const std::string& registration,const std::string& digest){
  return {version,"published",id,challenge,registration,digest};
}
inline Fields validatePublish(const Fields& f,const std::string& registration){
  require(f.size()==6&&f[0]==version&&f[1]=="publish"&&operation(f[2])&&digits(f[3],64)&&
          f[4]==registration&&digits(registration,64),protocol);
  const auto bytes=decode(f[5],originalLimit);
  require(bytes.front()=='{'&&bytes.back()=='}',protocol);
  // Only the independently authenticated owner can validate canonical JSON,
  // exact intent, original approval, ledger, installation and one-shot state.
  return expectedPublishAck(f[2],f[3],registration,hash(std::string(bytes.begin(),bytes.end())));
}
inline void checkError(const Fields& f){
  if(f[1]=="error"){
    require(f.size()==3,protocol);
    throw Failure{int32_t(decimal(f[2],INT32_MAX))};
  }
}
struct Row {
  std::string clientHash,serviceId,serviceHash,digest;
  uint32_t serviceUID;
  uint64_t device,inode;
  void load(const std::string& line,uint32_t uid){
    const auto f=parse(line,4096);
    require(f.size()==17&&f[1]=="registration"&&uid>0&&f[2]==std::to_string(uid)&&
      f[3]==wallet&&digits(f[4],40)&&f[5]==serviceIdentifier&&digits(f[6],40)&&f[4]!=f[6],identity);
    serviceUID=uint32_t(decimal(f[7],INT32_MAX));
    require(serviceUID!=uid,identity);
    for(int k=8;k<=12;k++)require(digits(f[k],64)&&f[k]!=std::string(64,'0'),identity);
    require(f[12]==registry&&f[13]==network&&f[14]=="6423",identity);
    clientHash=f[4];serviceId=f[5];serviceHash=f[6];digest=hash(line);
    device=decimal(f[15]);inode=decimal(f[16]);
  }
};
struct Selection {
  std::string lease,wireHash,owner,keyVersion,height;
  uint64_t deadline=0;
  Bytes networkID,pkA,pkB,review,message,policy;
  void load(const std::string& line,const Fields& request,const Row& row,uint64_t now){
    const auto f=parse(line,24*1024*1024);
    checkError(f);
    require(f.size()==20&&f[1]=="acquired"&&request.size()==6&&
      std::equal(f.begin()+2,f.begin()+6,request.begin()+2)&&digits(f[6],64)&&
      f[6]!=std::string(64,'0')&&f[8]==network&&f[9].size()==42&&
      f[9].compare(0,2,"0x")==0&&digits(f[9].substr(2),40)&&f[10]=="6423"&&
      decimal(f[18])==row.device&&decimal(f[19])==row.inode,changed);
    const auto end=decimal(f[7],INT64_MAX);
    require(end>now&&end-now<=30000,expired);
    decimal(f[11]);decimal(f[12]);
    networkID=raw(f[8],32);owner=f[9];keyVersion=f[11];height=f[12];
    pkA=raw(f[13],2592);pkB=raw(f[14],64);
    review=decode(f[15],8388608);message=decode(f[16],8192);policy=decode(f[17],8388608);
    require(review.front()=='{'&&review.back()=='}'&&policy.front()=='{'&&policy.back()=='}');
    // Only ordinary transfers. Swift binds both keys on sign. Core validates
    // the full policy/message on both calls, including the retained Member.
    constexpr char tag[]="YNX-NATIVE-TRANSFER/v2";
    const Bytes prefix{0,0,0,13,0,0,0,sizeof(tag)-1};
    require(message.size()>=prefix.size()+sizeof(tag)-1&&
      std::equal(prefix.begin(),prefix.end(),message.begin())&&
      std::equal(tag,tag+sizeof(tag)-1,message.begin()+prefix.size()),invalid);
    wireHash=hash(line);lease=f[6];deadline=end;
  }
};
}
