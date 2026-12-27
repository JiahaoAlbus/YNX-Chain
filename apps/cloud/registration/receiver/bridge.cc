//go:build darwin && arm64 && cgo && ide_installer_review && ide_installer_receiver

#include "bridge.h"
#include "r5-fence/fence.hpp"
#include "r5-fence/original-data.hpp"
#include "r4-directory/reviewed-directory.hpp"
#include <algorithm>
#include <cerrno>
#include <cstring>
#include <unistd.h>

namespace ynx::sdk::e11::host {
struct Lease {
    uintptr_t id;
    Purpose purpose;
    ReviewedDirectory directory;
    DirectoryHold hold;
    Registration row{};
    DecisionSet decisions{};
    std::array<Digest,6> fields{};
    ynx_install_snapshot snapshot{};
    int fd=-1;
    bool entered=false, acquired=false, failed=false, closed=false;
    Lease(uintptr_t h, Purpose p, ReviewedDirectory d) : id(h),purpose(p),directory(d) {}
    bool refresh(bool initial) noexcept;
    bool fail() noexcept {failed=true; return false;}
};
// The SDK's zero-context acquire must consume exactly this synchronous call.
// The pointer cannot be set by the IDE, a process-global setter or a plugin.
static thread_local Lease* active=nullptr;

static Digest copyDigest(const uint8_t* in) noexcept {
    Digest d{};
    std::copy_n(in,d.size(),d.begin());
    return d;
}
bool Lease::refresh(bool initial) noexcept {
    if(failed||closed||!id)return fail();
    ynx_install_snapshot next{};
    if(ynx_cloud_held_current(id,&next)!=1||!next.now)return fail();
    if(!initial){
        if(next.now<snapshot.now||std::memcmp(snapshot.digest,next.digest,sizeof(next.digest))||
           std::memcmp(snapshot.epochs,next.epochs,sizeof(next.epochs))||
           std::memcmp(snapshot.validity,next.validity,sizeof(next.validity)))return fail();
        snapshot.now=next.now;
        return true;
    }
    snapshot=next;
    for(unsigned i=0;i<fields.size();++i)fields[i]=copyDigest(next.digest[i]);
    row.request=fields[0];
    row.review=reviewDigest(fields);
    auto& s=decisions.subject;
    unsigned i=6;
    for(auto* d:{&row.sourceCurrent,&row.scope,&row.project,&row.publisher,&row.issuer,
            &row.ledgerCurrent,&row.signerProfile,&row.journalIdentity,&row.sdkPrefix,
            &row.overlay,&row.originalGroup,&row.packagedGroup,&row.installedImage,
            &s.sourceID,&s.instanceID,&s.installationID,&s.operationID,&s.receiverRole,
            &s.submitterPrincipal})*d=copyDigest(next.digest[i++]);
    s.publisherEpoch=next.epochs[0];s.issuerEpoch=next.epochs[1];
    const Digest expected=copyDigest(next.digest[i++]);
    if(subjectDigest(row,s)!=expected)return fail();
    unsigned j=0;
    for(auto* v:{&decisions.installation,&decisions.release}){
        v->use=j==0?DecisionUse::signerInstallation:DecisionUse::nativeRelease;
        v->original=copyDigest(next.digest[i++]);
        v->issuerPrincipal=copyDigest(next.digest[i++]);
        v->revocationRef=copyDigest(next.digest[i++]);
        v->subjectBinding=expected;
        v->issuedMs=next.validity[j++];v->expiresMs=next.validity[j++];
        if(v->issuedMs>next.now||next.now>=v->expiresMs)return fail();
    }
    row.installationDecision=decisions.installation.original;
    row.releaseDecision=decisions.release.original;
    return i==32 && matchesOriginalDATA(row,s,copyDigest(next.digest[i]));
}

Held acquire(Purpose p,const Digest& request) noexcept {
    auto* h=active;
    if(!h||geteuid()!=0||h->acquired||h->closed||h->purpose!=p)return {nullptr,EPERM};
    h->acquired=true;
    if(!h->refresh(true)||h->row.request!=request||!h->hold.select(h->directory)||
        (h->fd=h->hold.borrow())<0||!h->refresh(false)||!h->hold.current(h->fd)){
        h->fail();return {h,EPERM};
    }
    return {h,0};
}
bool originals(Lease& h,Registration& r,std::array<Digest,6>& fields,DecisionSet& decisions,int& fd) noexcept {
    if(active!=&h||!h.acquired||h.failed||h.closed||h.fd<0||h.hold.borrow()!=h.fd)return h.fail();
    r=h.row;fields=h.fields;decisions=h.decisions;fd=h.fd;
    return true;
}
static bool same(const DecisionView& a,const DecisionView& b) noexcept {
    return a.use==b.use&&a.original==b.original&&a.issuerPrincipal==b.issuerPrincipal&&
        a.revocationRef==b.revocationRef&&a.subjectBinding==b.subjectBinding&&
        a.issuedMs==b.issuedMs&&a.expiresMs==b.expiresMs;
}
bool current(Lease& h,Purpose p,const Registration& r,const DecisionSet& d,uint64_t& now,int fd) noexcept {
    if(active!=&h||!h.acquired||h.failed||h.closed||h.purpose!=p||h.fd<0||fd!=h.fd||
       !h.hold.current(fd)||!same(h.decisions.installation,d.installation)||
       !same(h.decisions.release,d.release)||r.installationDecision!=d.installation.original||
       r.releaseDecision!=d.release.original||subjectDigest(r,d.subject)!=d.installation.subjectBinding||
       !h.refresh(false)||!h.hold.current(fd))return h.fail();
    now=h.snapshot.now;return true;
}
DirectoryHold& directory(Lease& h) noexcept { return h.hold; }

static bool checkFence(Lease& h,const FenceKey& key,bool spend) noexcept {
    if(active!=&h||!h.acquired||h.closed||h.failed||h.fd<0||!h.hold.current(h.fd)||
       key.request!=h.row.request||key.operation!=h.decisions.subject.operationID||
       key.subject!=h.decisions.installation.subjectBinding||key.record!=copyDigest(h.snapshot.digest[32])||
       !h.refresh(false))return h.fail();
    if(spend){
        if(h.entered||h.purpose!=Purpose::initialInstall)return h.fail();
        h.entered=true;
    }else if(h.purpose==Purpose::initialInstall&&!h.entered)return h.fail();
    std::array<uint8_t,128> frame{};
    auto p=frame.begin();
    for(const auto* field:{&key.request,&key.operation,&key.subject,&key.record})
        p=std::copy(field->begin(),field->end(),p);
    if(ynx_cloud_held_fence(h.id,spend?1:0,frame.data())!=1||
       !h.hold.current(h.fd)||!h.refresh(false))return h.fail();
    return true;
}
bool spendOriginal(Lease& h,const FenceKey& key) noexcept {return checkFence(h,key,true);}
bool currentSpend(Lease& h,const FenceKey& key) noexcept {return checkFence(h,key,false);}
bool finish(Lease& h) noexcept {
    if(active!=&h||h.closed)return false;
    h.closed=true;
    return h.hold.finish()&&!h.failed;
}
}

using namespace ynx::sdk::e11;
extern "C" int ynx_check_held_binding(uintptr_t id){
    host::Lease h(id,host::Purpose::readOriginal,{});
    return h.refresh(true)&&h.refresh(false);
}
extern "C" ynx_install_result ynx_run_held_install(uintptr_t id,int write,const char* path,
    const uint8_t* directory,const uint8_t* request,const uint8_t* review){
    ynx_install_result result{};
    if(!id||!path||!directory||!request||!review||host::active||geteuid()!=0)return result;
    host::Lease h(id,write?host::Purpose::initialInstall:host::Purpose::readOriginal,
        {path,host::copyDigest(directory)});
    host::active=&h;
    result.attempted=1;
    if(write){
        auto outcome=installOnce({host::copyDigest(request),host::copyDigest(review)});
        if(outcome==Outcome::installed)result.outcome=1;
    }else{
        auto recovery=inspectReservation(host::copyDigest(request));
        if(recovery==Recovery::registrationObserved)result.outcome=2;
        if(recovery==Recovery::reservedUnknown)result.outcome=3;
    }
    if(!h.closed){(void)host::finish(h);result.outcome=0;}
    result.fault=static_cast<int>(h.hold.fault());
    result.first_error=h.hold.firstErrno();
    result.cleanup_error=h.hold.cleanupErrno();
    result.finished=h.closed&&!h.failed&&!result.fault&&!result.cleanup_error;
    host::active=nullptr;
    return result;
}
