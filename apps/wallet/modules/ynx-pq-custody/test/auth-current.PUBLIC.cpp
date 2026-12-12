// Host-only test of the patched capture type, original durable journal and
// exact predicates. No selected owner, Source approval, key or real Member.
#include "MobileRegisteredCapture.cpp"
#include <cassert>
#include <fcntl.h>
#include <iostream>
#include <unistd.h>

int main(int argc,char**argv) {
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
