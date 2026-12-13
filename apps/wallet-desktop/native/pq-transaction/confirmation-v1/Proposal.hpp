#pragma once
#import <Foundation/Foundation.h>
#include "Admission.hpp"

namespace ynx::wallet::confirmation {
inline NSData* data(const string& s){return [NSData dataWithBytes:s.data() length:s.size()];}
inline NSString* ns(const string& s){
  auto out=[[NSString alloc] initWithData:data(s) encoding:NSUTF8StringEncoding];require(out!=nil);return out;
}
inline string bytes(NSData* v){
  require(v&&v.length<=originalLimit);return string(static_cast<const char*>(v.bytes),v.length);
}
inline string text(id value){
  require([value isKindOfClass:NSString.class]);return bytes([value dataUsingEncoding:NSUTF8StringEncoding]);
}
inline void keys(id value,NSString* names){
  require([value isKindOfClass:NSDictionary.class]);
  auto actual=[NSSet setWithArray:[value allKeys]],expected=[NSSet setWithArray:[names componentsSeparatedByString:@" "]];
  require([actual isEqualToSet:expected]);
}
inline bool boolean(id value,bool expected){
  return value&&CFGetTypeID((__bridge CFTypeRef)value)==CFBooleanGetTypeID()&&[value boolValue]==expected;
}
inline string canonical(id value,unsigned depth=0){
  require(value&&depth<=32);
  if([value isKindOfClass:NSDictionary.class]){
    NSArray* sorted=[[value allKeys] sortedArrayUsingComparator:^NSComparisonResult(NSString* a,NSString* b){
      return [a compare:b options:NSLiteralSearch];
    }];
    string result="{";
    for(NSString* name in sorted){
      if(result.size()>1)result+=',';
      result+=canonical(name,depth+1)+":"+canonical([value objectForKey:name],depth+1);
      require(result.size()<=originalLimit);
    }
    return result+"}";
  }
  if([value isKindOfClass:NSArray.class]){
    string result="[";
    for(id entry in value){
      if(result.size()>1)result+=',';
      result+=canonical(entry,depth+1);
      require(result.size()<=originalLimit);
    }
    return result+"]";
  }
  if([value isKindOfClass:NSNumber.class]&&!boolean(value,true)&&!boolean(value,false)){
    auto n=[value longLongValue];
    require(n>=-9007199254740991LL&&n<=9007199254740991LL&&[value doubleValue]==double(n));
  }
  NSError* err=nil;
  auto raw=[NSJSONSerialization dataWithJSONObject:value options:NSJSONWritingWithoutEscapingSlashes|NSJSONWritingFragmentsAllowed error:&err];
  require(raw&&!err);return bytes(raw);
}
inline NSDictionary* object(const string& raw){
  require(!raw.empty()&&raw.size()<=originalLimit);
  NSError* err=nil;id value=[NSJSONSerialization JSONObjectWithData:data(raw) options:0 error:&err];
  require(!err&&[value isKindOfClass:NSDictionary.class]&&canonical(value)==raw);
  return value;
}
inline uint64_t millis(NSString* value){
  require(text(value).size()==24);
  auto formatter=[NSISO8601DateFormatter new];
  formatter.formatOptions=NSISO8601DateFormatWithInternetDateTime|NSISO8601DateFormatWithFractionalSeconds;
  auto date=[formatter dateFromString:value];
  require(date&&[value isEqual:[formatter stringFromDate:date]]&&date.timeIntervalSince1970>=0);
  return uint64_t(llround(date.timeIntervalSince1970*1000.0));
}
inline string transferDigest(const string& from,const string& to,uint64_t amount,uint64_t fee,uint64_t nonce){
  auto u32=[](uint32_t n){uint32_t b=htonl(n);return string(reinterpret_cast<char*>(&b),4);};
  const auto net=raw(network,32);
  string payload=u32(13);
  const auto add=[&](const string& s){payload+=u32(uint32_t(s.size()));payload+=s;};
  const auto pair=[&](uint64_t n){add(u32(uint32_t(n>>32)));add(u32(uint32_t(n)));};
  add("YNX-NATIVE-TRANSFER/v2");add(u32(2));add(string(net.begin(),net.end()));pair(6423);
  add(from);add(to);pair(amount);pair(fee);pair(nonce);return hash(payload);
}
struct Review {
  string from,to,amount,fee,nonce;
  uint64_t start,end;
  NSString* display()const{
    const auto prompt=string("仅批准签署这笔 YNXT 测试链转账。广播另行确认。\n金额 ")+amount+
      " YNXT　手续费 "+fee+" YNXT\n收款方 "+to+"\n付款方 "+from+"\n链 ID 6423　序号 "+nonce;
    return ns(prompt);
  }
  void active(uint64_t now)const{require(start<=now&&now<end,expired);}
};
inline Review inspect(const string& op,const string& rawPacket,uint64_t now){
  require(operation(op)&&rawPacket.size()+128<=originalLimit,argument);
  NSDictionary* packet=object(rawPacket);
  keys(packet,@"version original salt proofHeader");
  require(canonical(packet[@"version"])=="2");
  NSDictionary* original=packet[@"original"];
  keys(original,@"version operationId intent reviewOriginal policyOriginal signingSnapshot");
  require(canonical(original[@"version"])=="2"&&text(original[@"operationId"])==op&&
    !text(original[@"policyOriginal"]).empty());
  NSDictionary* review=object(text(original[@"reviewOriginal"]));
  keys(review,@"action networkId nativeChainId account operationId origin transfer requestDigest policyRevision issuedAt expiresAt");
  require(text(review[@"action"])=="sign"&&text(review[@"operationId"])==op&&
    text(review[@"networkId"])==network&&text(review[@"nativeChainId"])=="6423"&&
    text(review[@"origin"])=="ynx-wallet:local-pq");
  NSDictionary* transfer=review[@"transfer"];
  keys(transfer,@"chainId nativeChainId from to amount fee nonce");
  Review r{text(transfer[@"from"]),text(transfer[@"to"]),text(transfer[@"amount"]),text(transfer[@"fee"]),
    text(transfer[@"nonce"]),millis(review[@"issuedAt"]),millis(review[@"expiresAt"])};
  r.active(now);
  auto address=[](const string& s){return s.size()==42&&s.substr(0,2)=="0x"&&digits(s.substr(2),40);};
  require(address(r.from)&&address(r.to)&&r.from!=r.to&&r.from==text(review[@"account"])&&
    text(transfer[@"chainId"])==network&&text(transfer[@"nativeChainId"])=="6423"&&r.fee=="1"&&
    r.end-r.start<=30000&&text(review[@"requestDigest"])==
      transferDigest(r.from,r.to,decimal(r.amount,INT64_MAX-1),1,decimal(r.nonce)));
  NSDictionary* intent=original[@"intent"];
  keys(intent,@"version id principal purpose networkId nativeChainId recipient amount fee nonce policyRevision createdAt expiresAt transactionBinding binding approved signed submitted");
  require(text(intent[@"version"])=="YNX-WALLET-PENDING-TRANSFER/v1"&&text(intent[@"purpose"])=="pq-native-transfer"&&
    text(intent[@"id"])==op&&text(intent[@"principal"])==r.from&&text(intent[@"recipient"])==r.to&&
    text(intent[@"networkId"])==network&&text(intent[@"nativeChainId"])=="6423"&&
    text(intent[@"amount"])==r.amount&&text(intent[@"fee"])==r.fee&&text(intent[@"nonce"])==r.nonce&&
    millis(intent[@"createdAt"])<=r.start&&r.end<=millis(intent[@"expiresAt"])&&
    boolean(intent[@"approved"],false)&&boolean(intent[@"signed"],false)&&boolean(intent[@"submitted"],false));
  NSString* revision=review[@"policyRevision"];
  NSDictionary* snapshot=original[@"signingSnapshot"];
  require([snapshot isKindOfClass:NSDictionary.class]&&text(snapshot[@"owner"])==r.from&&
    text(snapshot[@"networkId"])==network&&boolean(snapshot[@"enabled"],true)&&
    text(snapshot[@"algorithmVersion"])=="YNX-BATCH/v0.1"&&decimal(text(revision))&&
    text(intent[@"policyRevision"])==text(revision)&&text(snapshot[@"activeRevision"])==text(revision));
  const string prior=text(snapshot[@"ledgerNonce"]);
  const uint64_t sequence=prior=="0"?0:decimal(prior,UINT64_MAX-1);
  require(sequence+1==decimal(r.nonce)&&decimal(text(snapshot[@"executionHeight"]))>0);
  const auto policyText=text(original[@"policyOriginal"]);
  require(policyText.front()=='{'&&policyText.back()=='}');
  NSError* policyError=nil;
  NSDictionary* policy=[NSJSONSerialization JSONObjectWithData:data(policyText) options:0 error:&policyError];
  require(!policyError&&[policy isKindOfClass:NSDictionary.class]);
  const bool revocations=snapshot[@"revocations"]!=nil;
  keys(policy,revocations?@"version networkId enableAt records revocations":@"version networkId enableAt records");
  require(text(policy[@"networkId"])==network&&text(policy[@"version"])==text(snapshot[@"policyVersion"])&&
    text(policy[@"enableAt"])==text(snapshot[@"enableAt"])&&[policy[@"records"] isKindOfClass:NSArray.class]&&
    [policy[@"records"] count]&&[policy[@"records"] isEqual:snapshot[@"records"]]&&
    (!revocations||[policy[@"revocations"] isEqual:snapshot[@"revocations"]]));
  const string header=text(packet[@"proofHeader"]);
  require(header.size()<=196608);
  const auto decoded=decode(header,147456);
  NSDictionary* proof=object(string(decoded.begin(),decoded.end()));
  keys(proof,@"version sessionBinding productId clientId applicationId bundleId packageId origin callback account canonicalOwner deviceId deviceRegistrationId deviceRegistrationRevision deviceRegistrationDigest method path bodyDigest nonce issuedAt expiresAt member");
  const string session=text(proof[@"sessionBinding"]),salt=text(packet[@"salt"]);
  require(digits(session,64)&&decode(salt,32).size()==32&&!decode(text(proof[@"member"]),98304).empty());
  auto correlation=canonical(@[@"YNX-DEVICE-CURRENT-FOR-REVIEW/v1",ns(network),ns(session),ns(hash(canonical(original))),ns(salt)]);
  const auto digest=profile::raw(hash(correlation),32);
  require(text(proof[@"version"])=="4"&&text(proof[@"nonce"])==base64url(string(digest.begin(),digest.end()))&&
    text(proof[@"method"])=="GET"&&text(proof[@"path"])=="/v4/product-sessions/current"&&
    text(proof[@"bodyDigest"])==hash("")&&text(proof[@"canonicalOwner"])==r.from&&text(proof[@"productId"])=="wallet"&&
    text(proof[@"clientId"])=="ynx-wallet-macos-v1"&&text(proof[@"applicationId"])==wallet&&
    text(proof[@"bundleId"])==wallet&&[proof[@"packageId"] isEqual:NSNull.null]&&
    text(proof[@"origin"])=="app://macos/com.ynxweb4.wallet.macos"&&
    text(proof[@"callback"])=="ynxwallet://wallet-auth/callback");
  const auto issued=millis(proof[@"issuedAt"]),end=millis(proof[@"expiresAt"]);
  require(issued>=r.start&&issued<r.end&&end>issued&&end-issued<=30000,expired);
  r.start=issued;r.end=std::min(r.end,end);r.active(now);return r;
}
}
