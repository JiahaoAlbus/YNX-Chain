// Exercise the Android implementation with PUBLIC read-only DATA. The link has
// neither a signing primitive nor a credential / registration implementation.
#include "OriginalWireV2.h"
#include <cassert>
#include <functional>
#include <iostream>
using namespace ynx::mobilepq::original;
namespace {
struct Input {
 Buffer op{'O','P'},review{1,0,3},message{3},policy{4},version{'7'},height{'9'};
 Context ctx;
 int reads=0,captures=0,secondError=0,rc=12;
 YNXTransactionOutcomeV2 result{2,0,2};
 std::function<void()> change;
 void borrow(){
  auto span=[](const Buffer& b)->YNXMobilePQSpan{return {b.data(),b.size()};};
  ctx.operation=span(op);ctx.review=span(review);ctx.message=span(message);ctx.policy=span(policy);
  ctx.version=span(version);ctx.height=span(height);
 }
 void reset(){
  *this=Input{};
  ctx.fd=6;ctx.device=1;ctx.inode=2;ctx.chain=6423;
  ctx.network.assign(32,7);ctx.owner.assign(42,8);ctx.pkA.assign(2592,9);ctx.pkB.assign(64,10);
  borrow();
 }
 void miss(){rc=11;result={0,11,1};}
 void check(bool recover=false,bool legacy=false){
  bool retained=!legacy;
  Buffer data;
  ynx::mobilepq::gateway::Destination gateway;
  gateway.host="stale.invalid";
  Buffer operation{1};
  auto status=readOriginalV2(nullptr,data,retained,gateway,operation);
  assert(operation==(recover?op:Buffer{}));
  assert(gateway.host==(recover?ctx.readback.host:""));
  assert(status==(recover?0:secondError?secondError:11));
  assert(data==(recover?Buffer{45,46}:Buffer{}));
  assert(retained==legacy&&reads==1&&captures==2);
 }
} input;
}
int32_t ynx::mobilepq::original::transactionOriginal(YNXMobilePQCapture*,uint64_t owner,Context& c){
 assert(!owner);
 if(++input.captures==2&&input.secondError)return input.secondError;
 c=input.ctx;
 return 0;
}
extern "C" int32_t YNXTransactionBatchReadOriginalV2(YNXTransactionOriginalRequestV2* request,
 uint8_t* data,size_t size,YNXTransactionOutcomeV2*out){
 assert(++input.reads==1&&input.captures==1&&size==98304);
 if(input.change)input.change();
 // The request still owns the exact originals when Auth reuses its storage.
 assert(request->operation_id.bytes[1]=='P'&&request->review_original.bytes[2]==3);
 assert(request->message_original.bytes[0]==3&&request->policy_original.bytes[0]==4);
 assert(request->expected.key_version.bytes[0]=='7'&&request->expected.execution_height.bytes[0]=='9');
 data[0]=45;data[1]=46;*out=input.result;return input.rc;
}
int main(){
 auto& f=input;
 f.reset();f.check(true);
 f.reset();f.ctx.outerMember={45,46};f.ctx.readback.host="test.invalid";f.check(true);
 using D=ynx::mobilepq::gateway::Destination;
 for(auto field:{&D::host,&D::networkID,&D::nativeChainID,&D::spkiSHA256}){
  f.reset();f.ctx.outerMember={45,46};f.change=[&]{(f.ctx.readback.*field)="changed";};f.check();
 }
 f.reset();f.ctx.outerMember={45,47};f.check();
 f.reset();f.secondError=91;f.check();
 for(auto field:{&Input::op,&Input::review,&Input::message,&Input::policy,&Input::version,&Input::height}){
  f.reset();f.change=[&]{(f.*field).back()^=1;};f.check();
  f.reset();f.change=[&]{(f.*field).push_back(1);f.borrow();};f.check();
 }
 for(auto field:{&Context::owner,&Context::network,&Context::pkA,&Context::pkB,&Context::outerMember}){
  f.reset();f.ctx.outerMember={45,46};f.change=[&]{(f.ctx.*field).back()^=1;};f.check();
 }
 for(auto field:{&Context::chain,&Context::device,&Context::inode}){
  f.reset();f.change=[&]{++(f.ctx.*field);};f.check();
 }
 f.reset();f.change=[&]{++f.ctx.fd;};f.check();
 f.reset();f.change=[&]{f.ctx.review.bytes=nullptr;};f.check();
 f.reset();f.miss();f.check();
 f.reset();f.miss();f.ctx.outerMember={45,46};f.check(false,true);
 f.reset();f.miss();f.ctx.outerMember={45,46};f.change=[&]{f.policy[0]++;};f.check();
 f.reset();f.miss();f.ctx.outerMember={45,46};f.result.original_cleanup=0;f.check();
 f.reset();f.miss();f.ctx.outerMember={45,46};f.result.original_status=0;f.check();
 f.reset();f.miss();f.ctx.outerMember={45,46};f.rc=12;f.check();
 f.reset();f.ctx.review.length=8388609;
 Buffer result;bool retained=true;
 ynx::mobilepq::gateway::Destination gateway;
 Buffer operation{9};
 assert(readOriginalV2(nullptr,result,retained,gateway,operation)==11&&operation.empty()&&result.empty()&&!retained&&!f.reads);
 std::cout<<"PASS V2 read snapshots all borrowed bytes and fences changed originals, revocation and retained ACK lookup\n";
}
