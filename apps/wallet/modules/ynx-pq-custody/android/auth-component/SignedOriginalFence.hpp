#pragma once
#include "MobileOriginalJournal.hpp"
#include "SignedOriginalCurrent.h"
#include "AndroidMemberDigest.h"

namespace ynx::auth::mobile::capture {
// The durable signed state is 3 (SIGN_ENTERED + SIGNED_ACK). It confers no
// current(SIGN) or submit right, and is never reconstructed from caller DATA.
inline bool signedJournalMatches(uint32_t mode, bool claimed, bool signedHere,
                                 bool submitAttempt, uint32_t flags,
                                 const Bytes& stored, const Bytes& original) {
 return mode==YNX_MOBILE_PQ_TRANSACTION && claimed && signedHere && !submitAttempt &&
        flags==(YNX_MOBILE_PQ_SIGN_ENTERED|YNX_MOBILE_PQ_SIGNED_ACK) &&
        !original.empty() && original.size()<=98304 && stored==original;
}

// A separate broadcast approval never follows a replacement signed Member.
// Before admission require state 3. After the journal transition require 7.
inline bool submissionJournalMatches(uint32_t flags,bool submitSelected,
                                     const Bytes& stored,const Bytes& reviewed){
 constexpr uint32_t signedFlags=YNX_MOBILE_PQ_SIGN_ENTERED|YNX_MOBILE_PQ_SIGNED_ACK;
 const uint32_t expected=submitSelected?(signedFlags|YNX_MOBILE_PQ_SUBMIT_ENTERED):signedFlags;
 return flags==expected&&!reviewed.empty()&&reviewed.size()<=98304&&stored==reviewed;
}

template<class Capture>
bool retainedHere(const Capture& p) {
 return p.mode==YNX_MOBILE_PQ_TRANSACTION && !p.first && p.signAttempt && p.signOwner &&
        !p.signAckDebt && !p.submitAttempt && !p.dispatchAttempt &&
        p.flags==(YNX_MOBILE_PQ_SIGN_ENTERED|YNX_MOBILE_PQ_SIGNED_ACK) &&
        p.outcomeCached && p.primitiveSelected==1 && !p.primitiveStatus &&
        p.primitiveCleanup==2 && !p.primitiveMember.empty() &&
        p.primitiveMember.size()<=98304 && p.primitiveMember==p.member &&
        p.journal && p.journal->matchesOperation(p.original.originalOperationID);
}
}

namespace ynx::auth::mobile::capture {
// Cold mode 3 observes local bytes only. An absent ACK is a valid observation
// of UNKNOWN. A partial or unreadable record is an error. Neither path
// selects transport or incurs a write obligation to a second response file.
inline int32_t readSubmittedObservation(OriginalJournal& journal,
                                       const std::string& operation,
                                       YNXMobilePQProjection expected,
                                       Bytes& out, bool& selected) {
 if(!journal.matchesOperation(operation)||expected.transaction_hash_present!=1||
    !out.empty()||selected)return binding;
 uint32_t flags=0;Bytes before,after,response;bool found=false;
 if(auto rc=journal.read(flags,before))return rc;
 if(flags!=7||!ynx::mobilepq::original::matchOrFillHash(expected,before))return binding;
 if(auto rc=journal.readOriginalResponse(response,found))return rc;
 if(auto rc=journal.read(flags,after))return rc;
 if(flags!=7||before!=after||response.size()>2097152||(!found&&!response.empty()))return unknown;
 out=std::move(response);selected=found;return 0;
}
}
