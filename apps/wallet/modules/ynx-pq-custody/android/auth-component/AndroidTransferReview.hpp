#pragma once
#include "AndroidTransferIntent.h"
#include "AndroidGateway.h"
#include <set>
#include <cstdint>
#include <stdexcept>
#include <string>
#include <vector>

namespace ynx::mobilepq::review {
// Exact SDK decodePQNativeTransfer v2 grammar. No JS strings, doubles or
// untrusted presentation fields are used to construct the protected prompt.
struct Transfer {
 std::string network,from,to;
 uint64_t chain,amount,fee,nonce;
 std::string summary()const{
  return "From "+from+"\nTo "+to+"\nAmount "+std::to_string(amount)+" YNXT\nFee "+
    std::to_string(fee)+" YNXT\nTotal "+std::to_string(amount+fee)+" YNXT\nNonce "+std::to_string(nonce)+
    "\nYNX chain "+std::to_string(chain)+"\nNetwork "+network;
 }
};
// A public policy hint only. This never authorizes a transaction, selects
// an account or exposes the reviewed row, endpoint or key to JavaScript.
template<class Rows>
std::string reviewedNetwork(const Rows& rows,const std::string& application){
 if(application.empty())return {};
 std::string network;
 std::set<std::string> references;
 for(const auto& row:rows){
  if(row.mode!=YNX_MOBILE_PQ_TRANSACTION||row.policy.platform!="android"||
     row.policy.applicationId!=application)continue;
  const auto& d=row.transactionGateway;
  if(row.reference.empty()||!references.insert(row.reference).second||references.size()>20||
     d.spkiSHA256==row.policy.spki||!gateway::eligible(d,d.networkID,"6423")||
     (!network.empty()&&network!=d.networkID))return {};
  network=d.networkID;
 }
 return network;
}
inline bool matches(const Transfer& t,const android_selection::TransferIntent& intent,
                    const std::string& reviewed){
 return intent.valid()&&!reviewed.empty()&&t.network==reviewed&&t.from==intent.from&&
    t.to==intent.to&&std::to_string(t.amount)==intent.amount&&
    std::to_string(t.fee)==intent.fee&&std::to_string(t.chain)==intent.chainId;
}
inline Transfer transfer(const std::vector<uint8_t>& b,const std::string& network,
                         const std::string& account,const std::string& chain){
 auto require=[](bool ok){if(!ok)throw std::invalid_argument("MOBILE_TRANSFER_REVIEW_INVALID");};
 require(b.size()<=1024);
 size_t at=0;
 auto word=[&](){
  require(b.size()-at>=4);
  uint32_t n=0;for(int i=0;i<4;i++)n=n*256+b[at++];return n;
 };
 auto field=[&](size_t length){
  require(word()==length&&length<=b.size()-at);
  std::string out(reinterpret_cast<const char*>(b.data()+at),length);at+=length;return out;
 };
 auto number=[&](){
  require(word()==4);uint64_t high=word();require(word()==4);return high<<32|word();
 };
 auto address=[&](){
  auto value=field(42);
  require(value.compare(0,2,"0x")==0&&value.find_first_not_of("0123456789abcdef",2)==std::string::npos);
  return value;
 };
 const std::string domain="YNX-NATIVE-TRANSFER/v2";
 require(word()==13&&field(domain.size())==domain&&word()==4&&word()==2);
 const auto raw=field(32);
 std::string hex;
 for(unsigned char c:raw){hex+="0123456789abcdef"[c>>4];hex+="0123456789abcdef"[c&15];}
 Transfer t{};t.network=hex;t.chain=number();t.from=address();t.to=address();
 t.amount=number();t.fee=number();t.nonce=number();
 require(at==b.size()&&hex==network&&t.chain&&t.chain<=INT64_MAX&&std::to_string(t.chain)==chain);
 require(t.from==account&&t.to!=account&&t.to!="0x"+std::string(40,'0')&&t.nonce);
 require(t.amount&&t.amount<=INT64_MAX&&t.fee<=INT64_MAX-t.amount);
 return t;
}
}
