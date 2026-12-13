#pragma once
#include "ProtectedMobilePQ.h"
#include <string>
#include <functional>
#include <vector>

namespace ynx::mobilepq::gateway {
// Independently commissioned chain Gateway. Never take the Source18 service
// origin/SPKI, a UI URL, a redirect or endpoint bytes from a transaction.
struct Destination {
 std::string host,spkiSHA256,networkID,nativeChainID;
};
inline bool eligible(const Destination& d,const std::string& network,const std::string& chain) {
 const auto hash=[](const std::string& s){
  return s.size()==64&&s.find_first_not_of("0123456789abcdef")==std::string::npos&&
    s.find_first_not_of('0')!=std::string::npos;
 };
 if(!hash(d.spkiSHA256)||!hash(network)||network!=d.networkID||d.nativeChainID!=chain||
    chain.empty()||chain.size()>19||chain[0]=='0'||chain.find_first_not_of("0123456789")!=std::string::npos)
  return false;
 const auto& host=d.host;
 if(host.empty()||host.size()>253||host=="wallet-auth.ynxweb4.com"||
    host.find_first_not_of("abcdefghijklmnopqrstuvwxyz0123456789-.")!=std::string::npos||
    host.find('.')==std::string::npos||host.back()=='.')return false;
 size_t start=0;
 while(start<host.size()){
  size_t end=host.find('.',start);
  if(end==std::string::npos)end=host.size();
  if(end==start||end-start>63||host[start]=='-'||host[end-1]=='-')return false;
  if(end==host.size()&&(host[start]<'a'||host[start]>'z'))return false;
  start=end+1;
 }
 return true;
}
using Bytes=std::vector<uint8_t>;
// Synchronous read on the original actor. Receives no endpoint from JS.
__attribute__((visibility("hidden"))) bool lookup(const Destination&,const Bytes&,
 const std::function<bool()>& current)noexcept;
constexpr size_t MaxMember=65536;
__attribute__((visibility("hidden"))) bool available()noexcept;
__attribute__((visibility("hidden"))) int32_t send(YNXMobilePQCapture*,const Destination&,
 const Bytes&,Bytes&,bool&)noexcept;
}
