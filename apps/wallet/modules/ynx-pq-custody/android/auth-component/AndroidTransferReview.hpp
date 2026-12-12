#pragma once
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
