// Unprivileged public framing only. No service, signature, enrollment, original
// operation, protected path or business approval is created by this program.
#define YNX_WALLET_PROFILE_PUBLIC_CHECK 1
#include "Profile.cpp"
#include "daemon/Service.cpp"
#include <thread>
#include <iostream>
#include <cassert>

#ifdef NDEBUG
#error assertions must remain enabled
#endif

namespace {
using namespace ynx::wallet::profile;
namespace d=ynx::wallet::profile::daemon;
template<class F> void refuses(F f){
  try{f();assert(false);}catch(const Failure& e){assert(e.code>0);}
}
void publicTransport(){
  Row row{};
  row.clientHash=string(40,'2');
  row.digest=string(64,'1');
  const auto challenge=string(64,'a');
  const auto op=string("public-framing");
  // An opaque blob, deliberately unsuitable for business acceptance.
  const string body="{\"public\":\""+string(originalLimit-13,'x')+"\"}";
  assert(body.size()==originalLimit);
  const Fields request{version,"publish",op,challenge,row.digest,base64url(body)};
  const auto target=encode(request,publishLimit);
  const auto expected=expectedPublishAck(op,challenge,row.digest,hash(body));
  refuses([&]{encode(request);});
  refuses([&]{parse(target,1024);});
  refuses([&]{decode(base64url(body+"!"),originalLimit);});
  assert(validatePublish(request,row.digest)==expected);
  refuses([&]{validatePublish(request,string(64,'0'));});
  for(auto bytes:{"_","e31","e30=","YQ","e30/"}){
    Fields bad{version,"publish",op,challenge,row.digest,bytes};
    refuses([&]{validatePublish(bad,row.digest);});
  }
  const auto bound=Clock::now()+Milliseconds(3000);
  int pair[2]{},p[2]{};
  assert(socketpair(AF_UNIX,SOCK_STREAM,0,pair)==0&&pipe(p)==0);
  for(int fd:{pair[0],pair[1],p[0],p[1]})d::nonblocking(fd);
  Channel client;
  client.fd=pair[0];
  d::FD receiving(pair[1]),pipeIn(p[0]),pipeOut(p[1]);
  std::thread reader([&]{
    auto outer=d::readLine(pipeIn.get(),envelopeLimit,bound);
    assert(outer==d::childEnvelope(501,222,row,target,true));
  });
  std::thread relay([&]{
    const auto line=d::readLine(receiving.get(),publishLimit,bound);
    assert(target==line);
    auto ack=validatePublish(parse(line,publishLimit),row.digest);
    auto message=d::childEnvelope(501,222,row,line,true);
    assert(message.size()<=envelopeLimit);
    d::sendAll(pipeOut.get(),message,bound);
    reader.join();
    d::sendAll(receiving.get(),encode(ack),bound);
    d::waitFor(receiving.get(),POLLIN,bound);
    char extra;
    assert(read(receiving.get(),&extra,1)==0);
  });
  const auto receipt=parse(client.exchange(request,1024,bound),1024);
  assert(receipt==expected);
  for(size_t i=1;i<receipt.size();i++){
    auto bad=receipt;bad[i]+="0";assert(parse(encode(bad),1024)!=expected);
  }
  assert(close(client.fd)==0);
  relay.join();
  assert(!d::terminalDebt);
}
}
int main(){
  publicTransport();
  std::cout<<"PASS 8 MiB public envelope over local socket and private pipe, exact ack and EOF\n";
}
