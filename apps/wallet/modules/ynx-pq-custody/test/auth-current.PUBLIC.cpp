// Host-only test of the patched capture type, original durable journal and
// exact predicates. No selected owner, Source approval, key or real Member.
#include "MobileRegisteredCapture.cpp"
#include <cassert>
#include <fcntl.h>
#include <iostream>
#include <unistd.h>
#include <sys/wait.h>
#include "platform-digest.PUBLIC.hpp"

#include "AndroidTransferReview.hpp"
#include "../android/src/main/cpp/auth-ordinary/OriginalWireV2.h"
#include <string>

// Produced with @ynx/batch-v01-candidate encodeFields/u32, commit
// 649d45db99c084bbffe98ceb73795784d4c89f9b. Public wire format only.
// The amount exceeds JS safe integer precision and the nonce is UINT64_MAX.
static void checkReviewWire(){
 using ynx::mobilepq::review::transfer;
 const std::string hex=
   "0000000d00000016594e582d4e41544956452d5452414e534645522f763200000004000000020000"
   "0020a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5000000040000"
   "000000000004000019170000002a3078313231323132313231323132313231323132313231323132"
   "313231323132313231323132313231320000002a3078333433343334333433343334333433343334"
   "33343334333433343334333433343334333433343334000000040020000000000004000000010000"
   "000400000000000000040000000300000004ffffffff00000004ffffffff";
 Bytes wire;
 for(size_t at=0;at<hex.size();at+=2)wire.push_back(uint8_t(std::stoul(hex.substr(at,2),nullptr,16)));
 std::string owner="0x",recipient="0x",chain;
 for(int i=0;i<20;i++){owner+="12";recipient+="34";}
 for(int i=0;i<32;i++)chain+="a5";
 auto t=transfer(wire,chain,owner,"6423");
 assert(t.to==recipient&&t.from==owner&&t.chain==6423&&t.nonce==UINT64_MAX);
 assert(t.summary()=="From "+owner+"\nTo "+recipient+
   "\nAmount 9007199254740993 YNXT\nFee 3 YNXT\nTotal 9007199254740996 YNXT\nNonce 18446744073709551615\nYNX chain 6423\nNetwork "+chain);
 // This wire has fee 3. Only its fee field is changed to the current 1 YNXT.
 using ynx::mobilepq::android_selection::TransferIntent;
 using ynx::mobilepq::review::matches;
 using ynx::mobilepq::review::reviewedNetwork;
 const TransferIntent displayed{owner,recipient,"9007199254740993","1","6423"};
 assert(!matches(t,displayed,chain));
 auto current=wire;current[current.size()-17]=1;
 const auto parsed=transfer(current,chain,owner,"6423");
 assert(matches(parsed,displayed,chain)&&!matches(parsed,displayed,std::string(64,'b')));
 auto altered=displayed;altered.from[5]='6';assert(!matches(parsed,altered,chain));
 altered=displayed;altered.to[5]='6';assert(!matches(parsed,altered,chain));
 altered=displayed;altered.chainId="6424";assert(!matches(parsed,altered,chain));
 altered=displayed;altered.fee="2";assert(!matches(parsed,altered,chain));
 altered=displayed;altered.amount="9007199254740992";assert(!matches(parsed,altered,chain));
 for(const auto& amount:{"0","01","+1","1.0","1e3","9223372036854775807","18446744073709551616"}){
  altered=displayed;altered.amount=amount;assert(!altered.valid());
 }
 altered=displayed;altered.amount="9223372036854775806";assert(altered.valid());
 altered=displayed;altered.to[5]='A';assert(!altered.valid());
 altered=displayed;altered.to=altered.from;assert(!altered.valid());
 using Row=ynx::auth::mobile::qualified::ReviewedMobileRelease;
 std::vector<Row> rows;
 const std::string app="com.example.wallet";
 assert(reviewedNetwork(rows,app).empty());
 Row row;row.policy.platform="android";row.policy.applicationId=app;
 row.policy.spki=std::string(64,'1');row.reference="public1";row.mode=1;
 row.transactionGateway={"test.example",std::string(64,'2'),chain,"6423"};
 rows.push_back(row);
 assert(reviewedNetwork(rows,app)==chain&&reviewedNetwork(rows,"com.other.app").empty());
 rows.push_back(row);assert(reviewedNetwork(rows,app).empty());
 rows.back().reference="public2";assert(reviewedNetwork(rows,app)==chain);
 rows.back().transactionGateway.networkID=std::string(64,'3');assert(reviewedNetwork(rows,app).empty());
 rows.back().mode=3;assert(reviewedNetwork(rows,app)==chain);
 rows.front().transactionGateway.nativeChainID="6424";assert(reviewedNetwork(rows,app).empty());
 rows.front().transactionGateway.nativeChainID="6423";
 rows.front().transactionGateway.spkiSHA256=row.policy.spki;assert(reviewedNetwork(rows,app).empty());
 std::cout<<"PASS Android independent reviewed network and exact five public transfer constraints\n";
 auto rejects=[](const Bytes& b,const std::string& n,const std::string& a,const std::string& id){
  try{(void)transfer(b,n,a,id);return false;}catch(const std::invalid_argument&){return true;}
 };
 assert(rejects(wire,chain,recipient,"6423")&&rejects(wire,chain,owner,"06423")&&rejects(wire,std::string(64,'a'),owner,"6423"));
 for(size_t size=0;size<wire.size();++size)assert(rejects(Bytes(wire.begin(),wire.begin()+size),chain,owner,"6423"));
 auto invalid=wire;invalid.push_back(0);assert(rejects(invalid,chain,owner,"6423"));
 invalid=wire;invalid[8]='A';assert(rejects(invalid,chain,owner,"6423"));
 invalid=wire;invalid[wire.size()-44]=0x80;assert(rejects(invalid,chain,owner,"6423"));
 invalid=wire;for(size_t i=0;i<4;++i){invalid[wire.size()-4+i]=0;invalid[wire.size()-12+i]=0;}
 assert(rejects(invalid,chain,owner,"6423"));
 std::cout<<"PASS Android native v2 public transfer review and strict amount, nonce, network checks\n";
}

// DATA-only ABI control. No credentials and no call to any signing primitive.
static void checkOriginalWire(int fd,const struct stat& st,const std::string& operation){
 using namespace ynx::mobilepq::original;
 assert(supportedID(operation)&&supportedID(std::string(128,'_')));
 assert(!supportedID("")&&!supportedID(std::string(129,'a'))&&!supportedID("old:ID"));
 assert(!supportedID(std::string("ab\0x",4)));
 Context held;
 held.fd=fd;held.device=st.st_dev;held.inode=st.st_ino;held.chain=6423;
 held.operation={reinterpret_cast<const uint8_t*>(operation.data()),operation.size()};
 const uint8_t review[]={37,0,225},message[]={33,2},policy[]={7},version[]={'2'},height[]={'4'};
 held.review={review,3};held.message={message,2};held.policy={policy,1};
 held.version={version,1};held.height={height,1};
 held.network.resize(32);held.owner.resize(42);held.pkA.resize(2592);held.pkB.resize(64);
 const auto req=requestFor(held);
 assert(req.abi_version==2&&req.struct_size==sizeof(req)&&req.profile_fd==fd);
 assert(req.profile_device==st.st_dev&&req.profile_inode==st.st_ino);
 assert(req.operation_id.bytes==held.operation.bytes&&req.operation_id.length==operation.size());
 assert(req.review_original.bytes==review&&req.review_original.length==3);
 assert(req.message_original.bytes==message&&req.policy_original.bytes==policy);
 assert(req.expected.key_version.bytes==version&&req.expected.execution_height.bytes==height);
 assert(req.expected.native_chain_id==6423&&req.expected.owner.bytes==held.owner.data());
 assert(req.expected.network_id.bytes==held.network.data());
 assert(req.expected.pk_a.bytes==held.pkA.data()&&req.expected.pk_b.bytes==held.pkB.data());
 auto data=[](){Buffer b(98304);b[0]=7;b[1]=9;return b;};
 const YNXTransactionOutcomeV2 completeData{2,0,2};
 const Buffer retained{7,9};
 for(int rc:{0,11,12}){
  auto got=data();
  assert((freshStatus(rc,completeData)==0)==(rc==0));
  assert(observed(rc,completeData,got,retained)==(rc==12));
 }
 auto missingOuter=data();
 assert(observed(12,completeData,missingOuter,{})&&missingOuter==retained);
 auto conflict=data();
 assert(!observed(12,completeData,conflict,Buffer{7,8}));
 for(const auto bad:{YNXTransactionOutcomeV2{0,0,2},{2,11,2},{2,0,0},{2,0,1},{2,0,3},{98305,0,2}}){
  auto got=data();
  assert(freshStatus(0,bad)!=0&&!observed(12,bad,got,retained));
 }
 std::cout<<"PASS Android V2 original request and result discriminators (PUBLIC DATA only)\n";
}

static void checkGatewayData(){
 using ynx::mobilepq::gateway::Destination;
 using ynx::mobilepq::gateway::eligible;
 const std::string network(64,'5');
 Destination d{"chain.test",std::string(64,'f'),network,"6423"};
 assert(eligible(d,network,"6423"));
 assert(!eligible(d,std::string(64,'6'),"6423")&&!eligible(d,network,"6424"));
 for(auto host:{"","wallet-auth.ynxweb4.com","chain.test/","a.test?p","a.test:443",
                "a.test@b.test","127.0.0.1","a..test","a.-test","*.test","xn.test."}){
  auto wrong=d;wrong.host=host;assert(!eligible(wrong,network,"6423"));
 }
 d.spkiSHA256=std::string(64,'0');assert(!eligible(d,network,"6423"));
 d.spkiSHA256="";assert(!eligible(d,network,"6423"));
 std::cout<<"PASS independent transaction gateway DATA boundaries only\n";
}

int main(int argc,char**argv) {
 checkGatewayData();
 checkReviewWire();
 assert(argc==2);
 int fd=open(argv[1],O_RDONLY|O_DIRECTORY|O_NOFOLLOW);assert(fd>=0);
 struct stat st{};assert(!fstat(fd,&st)&&(st.st_mode&0777)==0700);
 ynx::auth::mobile::storage_only::DirectoryIdentity dir{st.st_dev,st.st_ino,st.st_uid,st.st_gid};
 const std::string slot(64,'a'), operation="PUBLIC-only";
 checkOriginalWire(fd,st,operation);
 auto openOriginal=[&]{return std::make_shared<OriginalJournal>(fd,dir,slot,operation);};
 YNXMobilePQCapture p;
 p.mode=1;p.journal=openOriginal();p.original.originalOperationID=operation;
 p.signOwner=1;p.signAttempt=true;p.signAckDebt=true;p.flags=1;
 assert(!p.journal->transition(0,1,{}));assert(!retainedHere(p));
 // Merely observing a durable claim, or an in-memory result, is insufficient.
 p.outcomeCached=true;p.primitiveSelected=1;p.primitiveCleanup=2;
 p.primitiveMember=p.member=Bytes{42,43,44};
 auto matches=[&](bool signedHere=true,bool submitted=false){
  uint32_t flags=0;Bytes stored;assert(!p.journal->read(flags,stored));
  return signedJournalMatches(p.mode,true,signedHere,submitted,flags,stored,p.primitiveMember);
 };
 assert(!matches());
 assert(!p.journal->transition(1,3,p.member));
 p.flags=3;assert(!retainedHere(p));
 p.signAckDebt=false;assert(retainedHere(p)&&matches());
 assert(!matches(false)&&!matches(true,true));
 assert(!signedJournalMatches(1,false,true,false,3,p.member,p.primitiveMember));
 // Reach both native entry points directly. A missing producer has no
 // transport, so neither entry point may create IO debt or touch a journal.
 auto held=std::make_unique<YNXMobilePQCapture>();
 auto *raw=held.get();raw->mode=1;raw->flags=3;raw->member=p.member;
 raw->journal=p.journal;raw->original.originalOperationID=operation;
 captures.emplace(raw,std::move(held));
 assert(ynx_auth_mobile_pq_review_submit_v1(raw)==notSupplied);
 assert(submissionJournalMatches(3,false,p.member,p.member));
 assert(submissionJournalMatches(7,true,p.member,p.member));
 assert(!submissionJournalMatches(7,false,p.member,p.member));
 assert(!submissionJournalMatches(3,true,p.member,p.member));
 assert(!submissionJournalMatches(3,false,p.member,{}));
 auto changed=p.member;changed[0]^=1;
 assert(!submissionJournalMatches(3,false,changed,p.member));
 assert(!submissionJournalMatches(7,true,changed,p.member));
 assert(ynx_auth_mobile_pq_begin_submit_once_v1(raw)==notSupplied);
 assert(ynx_auth_mobile_pq_dispatch_once_v1(raw)==notSupplied);
 assert(!raw->submitAttempt&&!raw->dispatchAttempt&&!raw->ioDebt&&!raw->retired);
 uint32_t state=0;assert(!ynx_auth_mobile_pq_read_original_state_v1(raw,&state)&&state==3);
 assert(matches());captures.erase(raw);
 // Positive storage checks must never make an unqualified capture current.
 assert(live(&p,YNX_MOBILE_PQ_CURRENT_SIGNED_ORIGINAL)==binding);
 assert(!retainedHere(p));p.first=0;
 p.primitiveMember[1]++;assert(!retainedHere(p)&&!matches());p.primitiveMember=p.member;
 p.primitiveStatus=9;assert(!retainedHere(p));p.primitiveStatus=0;
 p.primitiveCleanup=3;assert(!retainedHere(p));p.primitiveCleanup=2;
 p.primitiveSelected=0;assert(!retainedHere(p));p.primitiveSelected=1;
 p.original.originalOperationID="other";assert(!retainedHere(p));p.original.originalOperationID=operation;
 p.mode=3;assert(!retainedHere(p)&&!matches());p.mode=1;
 p.submitAttempt=true;assert(!retainedHere(p));p.submitAttempt=false;
 assert(!p.journal->close());p.journal=openOriginal();
 assert(!matches(false)); // reopening is not a live originating signer
 assert(p.journal->transition(0,1,{})==binding); // cannot replay SIGN
 assert(!p.journal->transition(3,7,p.member));
 assert(!matches()); // no signed-only phase after submit admission
 // Reopen the actual original directory in a second process with a durable
 // SUBMIT_ENTERED and no response. No proof or signer is manufactured.
 YNXMobilePQProjection expected{};
 assert(ynx::mobilepq::original::matchOrFillHash(expected,p.member));
 assert(!p.journal->close());
 auto child=fork();assert(child>=0);
 if(!child){
  auto j=openOriginal();Bytes response;bool found=false;
  if(readSubmittedObservation(*j,operation,expected,response,found)||found||!response.empty())_exit(41);
  if(readSubmittedObservation(*j,"other",expected,response,found)!=binding)_exit(42);
  expected.transaction_hash[0]^=1;
  if(readSubmittedObservation(*j,operation,expected,response,found)!=binding)_exit(43);
  if(j->close())_exit(44);
  _exit(0);
 }
 int status=0;assert(waitpid(child,&status,0)==child&&WIFEXITED(status)&&WEXITSTATUS(status)==0);
 p.journal=openOriginal();
 Bytes snapshot;uint32_t stage=0;
 assert(!p.journal->read(stage,snapshot)&&stage==7&&snapshot==p.member);
 std::cout<<"PASS cross-process original SUBMIT_ENTERED without ACK, unchanged stage and exact hash\n";
 // No HTTP authority here. Verify the fixed observation survives a cold
 // journal reopen and cannot be swapped for different bytes or resubmitted.
 Bytes observation(71,0);observation[0]=0x59;
 assert(!p.journal->retainResponse(1,observation));
 assert(!p.journal->close());p.journal=openOriginal();
 Bytes retained;bool present=false;
 assert(!p.journal->readOriginalResponse(retained,present)&&present&&retained==observation);
 Bytes response;bool found=false;
 assert(!readSubmittedObservation(*p.journal,operation,expected,response,found)&&found&&response==observation);
 struct stat absent{};
 assert(fstatat(fd,(slot+".query-response").c_str(),&absent,AT_SYMLINK_NOFOLLOW)==-1&&errno==ENOENT);
 observation.back()^=1;
 assert(p.journal->retainResponse(1,observation)!=0);
 assert(p.journal->transition(3,7,p.member)!=0);
 assert(!p.journal->close());assert(!close(fd));
 std::cout<<"PASS final-r1 original journal and retained Member fences (PUBLIC DATA only)\n";
}
