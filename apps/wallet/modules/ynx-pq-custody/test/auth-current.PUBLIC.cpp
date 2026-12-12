// Host-only test of the patched capture type, original durable journal and
// exact predicates. No selected owner, Source approval, key or real Member.
#include "MobileRegisteredCapture.cpp"
#include <cassert>
#include <fcntl.h>
#include <iostream>
#include <unistd.h>

#include "AndroidTransferReview.hpp"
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

int main(int argc,char**argv) {
 checkReviewWire();
 assert(argc==2);
 int fd=open(argv[1],O_RDONLY|O_DIRECTORY|O_NOFOLLOW);assert(fd>=0);
 struct stat st{};assert(!fstat(fd,&st)&&(st.st_mode&0777)==0700);
 ynx::auth::mobile::storage_only::DirectoryIdentity dir{st.st_dev,st.st_ino,st.st_uid,st.st_gid};
 const std::string slot(64,'a'), operation="PUBLIC-only";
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
 assert(!p.journal->close());assert(!close(fd));
 std::cout<<"PASS final-r1 original journal and retained Member fences (PUBLIC DATA only)\n";
}
