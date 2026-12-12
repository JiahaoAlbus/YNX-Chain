//! Fixed Contact policy/current production; no public raw signing interface.
//! The required Source/possession and key-custody hooks are actual owning
//! implementations, not booleans, public DeviceFinals, TLS or Go actor strings.
//! A completed production is a one-operation permission, NEVER a relation final.
use super::*;
use crate::source_infrastructure::{ContactCustodyPair,ContactRequestCustody,SourceError,SourceRole};

#[derive(Clone,Copy,Debug,PartialEq,Eq)]
pub(crate) enum ProductionError { Evidence(Error),Custody(SourceError),Duplicate,Output,Callback(i32) }
impl From<Error> for ProductionError { fn from(e:Error)->Self { Self::Evidence(e) } }
impl From<SourceError> for ProductionError { fn from(e:SourceError)->Self { Self::Custody(e) } }
type ResultOf<T> = Result<T,ProductionError>;

#[derive(Clone,PartialEq,Eq)]
struct FrozenRequest {
    actor:String,generation:u64,floor:u64,not_before_ms:i64,expires_ms:i64,
    monotonic_deadline:Instant,
}
impl FrozenRequest {
    fn observe(request:&mut ContactRequestCustody,source:&Rc<FixedStartupSourceEvidence>,input:&ContactOriginalInput<'_>)->ResultOf<Self> {
        let b=request.observe(source,input)?;
        if b.actor.is_empty() || b.actor.len()>256 || !b.actor.bytes().all(|c|(33..=126).contains(&c)) || b.generation==0 {
            return Err(Error::Binding.into());
        }
        window(now_ms()?,b.not_before_ms,b.expires_ms)?;
        if Instant::now()>=b.monotonic_deadline || b.monotonic_deadline>input.deadline {
            return Err(Error::Window.into());
        }
        Ok(Self{actor:b.actor,generation:b.generation,floor:b.floor,not_before_ms:b.not_before_ms,expires_ms:b.expires_ms,monotonic_deadline:b.monotonic_deadline})
    }
}
fn encode<T:Serialize+for<'d>Deserialize<'d>>(v:&T,limit:usize)->ResultOf<Vec<u8>> {
    let s=serde_json::to_string(v).map_err(|_|Error::Canonical)?;
    let s=s.replace('&',"\\u0026").replace('<',"\\u003c").replace('>',"\\u003e").replace('\u{2028}',"\\u2028").replace('\u{2029}',"\\u2029");
    let raw=s.into_bytes();let _:T=canonical(&raw,limit)?;Ok(raw)
}
fn approved_release(source:&Rc<FixedStartupSourceEvidence>)->ResultOf<(Box<[u8]>,ContactRelease)> {
    source.recheck_originals(&source.manifest,&source.issuer_raw,&source.anchor_raw)?;
    let mut rows=approved_contact_releases().iter().filter(|r|r.bootstrap==source.selected_bootstrap);
    let row=rows.next().ok_or(Error::ProfileRequired)?;
    if rows.next().is_some(){return Err(Error::Binding.into())}
    let profile=approved_profiles().iter().find(|p|p.bootstrap==source.selected_bootstrap).ok_or(Error::ProfileRequired)?;
    let env:Envelope=canonical(row.root_original,65536)?;
    let body=verify_envelope(&env,"credential",&Pair{classic:profile.classic.into(),pq:profile.pq.into()})?;
    let release:ContactRelease=canonical(&body,32768)?;release_shape(&release)?;
    if release.bootstrap!=source.selected_bootstrap || release.scope!=source.issuer.scope || release.scope!=source.anchor.scope || release.issuer_custodian!=source.issuer.custodian || release.anchor_custodian!=source.anchor.custodian {
        return Err(Error::Binding.into())
    }
    window(now_ms()?,release.not_before_ms,release.expires_ms)?;
    Ok((row.root_original.into(),release))
}

// This constructor and all frames remain private to this producer. A shared
// custody implementation can consume a guard but cannot mint one from bytes.
pub(crate) struct KeyGuard<'g,'i> {
    request:&'g mut ContactRequestCustody,source:&'g Rc<FixedStartupSourceEvidence>,
    input:&'g ContactOriginalInput<'i>,frozen:&'g FrozenRequest,
    state:&'g mut dispatch::Once,bit:u8,role:SourceRole,frame:&'g[u8],
    classic:[u8;33],pq:Box<[u8;2592]>,expires_ms:i64,deadline:Instant,
}
impl KeyGuard<'_,'_> {
    pub(crate) fn claim(&mut self,role:SourceRole,classic:&[u8;33],pq:&[u8;2592])->Result<(&[u8],bool),SourceError> {
        // Reject duplicate/wrong-role/public-key requests BEFORE any mutation.
        self.state.can_claim(self.bit).map_err(|_|SourceError::Pair)?;
        if role!=self.role || classic!=&self.classic || pq!=self.pq.as_ref(){return Err(SourceError::Pair)}
        self.source.recheck_originals(&self.source.manifest,&self.source.issuer_raw,&self.source.anchor_raw).map_err(|_|SourceError::Pair)?;
        let observed=FrozenRequest::observe(self.request,self.source,self.input).map_err(|_|SourceError::Pair)?;
        if &observed!=self.frozen || now_ms().map_err(|_|SourceError::Unknown)?>=self.expires_ms || Instant::now()>=self.deadline {
            return Err(SourceError::Pair)
        }
        self.state.claim(self.bit).map_err(|_|SourceError::Pair)?;
        // Reserve-before-dispatch is performed by the genuine durable device
        // request owner. Failure/unknown cannot create a fresh guard/retry.
        if let Err(e)=self.request.reserve_contact_key(self.source,self.input,self.bit,sha(self.frame)) {
            self.state.stop();return Err(e)
        }
        let observed=FrozenRequest::observe(self.request,self.source,self.input).map_err(|_|SourceError::Pair)?;
        if &observed!=self.frozen || now_ms().map_err(|_|SourceError::Unknown)?>=self.expires_ms || Instant::now()>=self.deadline {
            self.state.stop();return Err(SourceError::Unknown)
        }
        Ok((self.frame,self.bit&1==1))
    }
}

pub(crate) struct ContactProduction<'a,'i> {
    request:&'a mut ContactRequestCustody,source:&'a Rc<FixedStartupSourceEvidence>,input:&'a ContactOriginalInput<'i>,
    release_raw:Box<[u8]>,release:ContactRelease,policy:ContactPolicy,policy_body:Vec<u8>,
    frozen:FrozenRequest,thread:ThreadId,deadline:Instant,wall_floor:i64,state:dispatch::Once,
    signatures:[Option<Vec<u8>>;8],cause:Option<ProductionError>,unknown:bool,completion_selected:bool,
    policy_raw:Vec<u8>,issuer_current:Vec<u8>,anchor_current:Vec<u8>,permission:Option<ContactPermissionOwner>,
}
impl<'a,'i> ContactProduction<'a,'i> {
    pub(crate) fn begin(request:&'a mut ContactRequestCustody,source:&'a Rc<FixedStartupSourceEvidence>,input:&'a ContactOriginalInput<'i>)->ResultOf<Self> {
        let (release_raw,release)=approved_release(source)?;
        let frozen=FrozenRequest::observe(request,source,input)?;let issued=now_ms()?;
        let expires=issued.checked_add(release.max_policy_lifetime_ms).ok_or(Error::Window)?.min(release.expires_ms).min(frozen.expires_ms);
        let deadline=input.deadline.min(frozen.monotonic_deadline);
        let policy=ContactPolicy{
            version:1,plane:"OriginalSourceIdentity.Contact.Operation".into(),bootstrap:release.bootstrap.clone(),release_digest:sha(&release_raw),
            issuer_credential:sha(&source.issuer_raw),anchor_credential:sha(&source.anchor_raw),operation:input.operation,
            account_root:sha(input.account_root),account_registration:sha(input.account_registration),device_originals:sha(input.device_originals),
            source_reference:*input.source_reference,request_reference:decode_reference(input.request_reference)?,command:sha(input.command),context:sha(input.context),
            transport_original:sha(input.transport_original),nonce:*input.nonce,actor:frozen.actor.clone(),generation:frozen.generation,floor:frozen.floor,
            issued_ms:issued,expires_ms:expires,
        };
        policy_shape(&policy,&release,sha(&release_raw),issued)?;match_input(&policy,input)?;
        let policy_body=encode(&policy,32768)?;
        let mut out=Self{request,source,input,release_raw,release,policy,policy_body,frozen,thread:thread::current().id(),deadline,wall_floor:issued,state:dispatch::Once::default(),
            signatures:std::array::from_fn(|_|None),cause:None,unknown:false,completion_selected:false,policy_raw:Vec::new(),issuer_current:Vec::new(),anchor_current:Vec::new(),permission:None};
        out.current()?;Ok(out)
    }
    fn fail(&mut self,error:ProductionError)->ProductionError {
        self.unknown=true;self.state.stop();if self.cause.is_none(){self.cause=Some(error)}self.cause.unwrap_or(error)
    }
    fn current(&mut self)->ResultOf<()> {
        if self.thread!=thread::current().id(){return Err(SourceError::Thread.into())}
        if let Some(e)=self.cause{return Err(e)}
        let before=now_ms()?;
        if before<self.wall_floor || Instant::now()>=self.deadline{return Err(Error::Window.into())}
        self.source.recheck_originals(&self.source.manifest,&self.source.issuer_raw,&self.source.anchor_raw)?;
        if FrozenRequest::observe(self.request,self.source,self.input)?!=self.frozen{return Err(Error::Binding.into())}
        release_shape(&self.release)?;window(before,self.release.not_before_ms,self.release.expires_ms)?;
        policy_shape(&self.policy,&self.release,sha(&self.release_raw),before)?;match_input(&self.policy,self.input)?;
        let after=now_ms()?;if after<before || Instant::now()>=self.deadline{return Err(Error::Window.into())}
        window(after,self.policy.issued_ms,self.policy.expires_ms)?;self.wall_floor=after;Ok(())
    }
    fn envelope(&self,body:&[u8],role:&str,offset:usize)->ResultOf<Envelope> {
        let classic=self.signatures[offset].as_ref().ok_or(ProductionError::Output)?;
        let pq=self.signatures[offset+1].as_ref().ok_or(ProductionError::Output)?;
        if classic.len()!=64 || pq.len()!=4627{return Err(ProductionError::Output)}
        Ok(Envelope{version:1,role:role.into(),body:B64.encode(body),signature:Pair{classic:B64.encode(classic),pq:B64.encode(pq)}})
    }
    fn sign_phase(&mut self,body:&[u8],purpose:&str,offset:u8,issuer:&mut ContactCustodyPair,anchor:&mut ContactCustodyPair)->ResultOf<()> {
        let frame=signing_input(purpose,body)?;
        for local in 0..4u8 {
            self.current()?;let role=if local<2{SourceRole::Issuer}else{SourceRole::Anchor};
            let role_id=if local<2{1}else{2};let(_,classic,pq)=self.source.custody_public_binding(role_id)?;
            let bit=offset+local;let pair=if local<2{&mut *issuer}else{&mut *anchor};pair.current()?;
            let mut guard=KeyGuard{request:&mut *self.request,source:self.source,input:self.input,frozen:&self.frozen,state:&mut self.state,bit,role,frame:&frame,classic,pq,expires_ms:self.policy.expires_ms,deadline:self.deadline};
            let (bytes,status)=pair.sign_contact_guard(&mut guard);
            // Retain actual primitive output even after a late current refusal.
            self.signatures[usize::from(bit)]=Some(bytes);
            let post=pair.current().map_err(ProductionError::from).and_then(|_|self.current());
            status.map_err(ProductionError::from)?;post?;
            if self.signatures[usize::from(bit)].as_ref().map(Vec::len)!=Some(if bit&1==1{4627}else{64}){return Err(ProductionError::Output)}
            self.state.complete(bit).map_err(|_|ProductionError::Output)?;
        }
        Ok(())
    }
    pub(crate) fn run(&mut self,issuer:&mut ContactCustodyPair,anchor:&mut ContactCustodyPair)->ResultOf<()> {
        // In particular, a rejected duplicate NEVER poisons a prior success or
        // clears its retained signatures, permission, cause, or unknown state.
        self.state.begin().map_err(|_|ProductionError::Duplicate)?;
        let result=(||{
            self.current()?;issuer.current()?;anchor.current()?;
            self.request.reserve_contact(self.source,self.input,sha(&self.policy_body))?;
            self.current()?;
            let body=self.policy_body.clone();self.sign_phase(&body,"credential",0,issuer,anchor)?;
            let a=self.envelope(&body,"credential",0)?;let b=self.envelope(&body,"credential",2)?;
            if verify_envelope(&a,"credential",&self.source.issuer.public)?!=body || verify_envelope(&b,"credential",&self.source.anchor.public)?!=body{return Err(Error::Signature.into())}
            self.policy_raw=encode(&SignedPair{version:1,release_digest:sha(&self.release_raw),issuer:a,anchor:b},65536)?;
            self.current()?;let now=now_ms()?;
            let expires=now.checked_add(self.release.max_current_age_ms).ok_or(Error::Window)?.min(self.policy.expires_ms);
            let current=ContactCurrent{version:1,plane:"OriginalSourceIdentity.Contact.Current".into(),policy:sha(&self.policy_raw),generation:self.policy.generation,floor:self.policy.floor,revoked:false,issued_ms:now,expires_ms:expires};
            current_shape(&current,&self.policy,sha(&self.policy_raw),&self.release,now)?;
            let body=encode(&current,32768)?;self.sign_phase(&body,"current-history",4,issuer,anchor)?;
            let a=self.envelope(&body,"current-history",4)?;let b=self.envelope(&body,"current-history",6)?;
            if verify_envelope(&a,"current-history",&self.source.issuer.public)?!=body || verify_envelope(&b,"current-history",&self.source.anchor.public)?!=body{return Err(Error::Signature.into())}
            self.issuer_current=encode(&a,65536)?;self.anchor_current=encode(&b,65536)?;
            let permission=self.source.authenticate_contact_runtime(&self.policy_raw,&self.issuer_current,&self.anchor_current)?;
            if permission.actor(self.input)?!=self.frozen.actor{return Err(Error::Binding.into())}
            self.permission=Some(permission);self.current()?;
            if !self.state.done(){return Err(ProductionError::Output)}Ok(())
        })();
        result.map_err(|e|self.fail(e))
    }
    // The signed current can expire before the producer policy or request.
    // Check both same owners, then sample the producer clock after the
    // permission's final independent signature/current verification.
    fn completion_current(&mut self)->ResultOf<()> {
        self.current()?;
        let permission=self.permission.as_ref().ok_or(ProductionError::Output)?;
        if permission.actor(self.input)?!=self.frozen.actor{return Err(Error::Binding.into())}
        let after=now_ms()?;
        if after<self.wall_floor || Instant::now()>=self.deadline{return Err(Error::Window.into())}
        window(after,self.policy.issued_ms,self.policy.expires_ms)?;
        window(after,self.frozen.not_before_ms,self.frozen.expires_ms)?;
        // No foreign work after this last joint wall/monotonic fence.
        if after<permission.wall_floor.get() || permission.started.elapsed()>=permission.budget{return Err(Error::Window.into())}
        window(after,permission.current.issued_ms,permission.current.expires_ms)?;
        self.wall_floor=after;Ok(())
    }
}


mod dispatch {
    #[derive(Clone, Copy, Debug, PartialEq, Eq)]
    pub(super) enum Refusal { Duplicate, Order, Stopped }
    #[derive(Default)]
    pub(super) struct Once { started: bool, claimed: u8, completed: u8, stopped: bool }
    impl Once {
        pub(super) fn begin(&mut self) -> Result<(), Refusal> {
            if self.started { return Err(Refusal::Duplicate); }
            self.started = true;
            Ok(())
        }
        pub(super) fn can_claim(&self, bit: u8) -> Result<(), Refusal> {
            if bit >= 8 { return Err(Refusal::Order); }
            let mask = 1u8 << bit;
            if self.claimed & mask != 0 { return Err(Refusal::Duplicate); }
            if !self.started || self.stopped { return Err(Refusal::Stopped); }
            let earlier = mask.wrapping_sub(1);
            if self.claimed != earlier || self.completed != earlier { return Err(Refusal::Order); }
            Ok(())
        }
        // Local refusal is evaluated before invoking the real durable reserve.
        // A reserve with an unknown result cannot be dispatched or retried.
        pub(super) fn claim(&mut self, bit: u8) -> Result<(), Refusal> {
            self.can_claim(bit)?;
            self.claimed |= 1u8 << bit;
            Ok(())
        }
        pub(super) fn complete(&mut self, bit: u8) -> Result<(), Refusal> {
            if bit >= 8 { return Err(Refusal::Order); }
            let mask = 1u8 << bit;
            if self.completed & mask != 0 { return Err(Refusal::Duplicate); }
            if self.stopped || self.claimed != mask.wrapping_sub(1) | mask || self.completed != mask.wrapping_sub(1) {
                return Err(Refusal::Order);
            }
            self.completed |= mask;
            Ok(())
        }
        pub(super) fn stop(&mut self) { self.stopped = true; }
        pub(super) fn done(&self) -> bool { self.started && !self.stopped && self.completed == u8::MAX }
    }
    #[cfg(test)]
    mod tests {
        use super::*;
        #[test] fn exactly_eight_ordered_dispatches() {
            let mut s = Once::default();
            assert_eq!(s.can_claim(0), Err(Refusal::Stopped));
            s.begin().unwrap();
            for bit in 0..8 { s.claim(bit).unwrap(); s.complete(bit).unwrap(); }
            assert!(s.done());
        }
        #[test] fn duplicate_begin_preserves_success() {
            let mut s = Once::default(); s.begin().unwrap();
            for bit in 0..8 { s.claim(bit).unwrap(); s.complete(bit).unwrap(); }
            let before = (s.started, s.claimed, s.completed, s.stopped);
            assert_eq!(s.begin(), Err(Refusal::Duplicate));
            assert_eq!(s.claim(7), Err(Refusal::Duplicate));
            assert_eq!(s.complete(7), Err(Refusal::Duplicate));
            assert_eq!(before, (s.started, s.claimed, s.completed, s.stopped));
            assert!(s.done());
        }
        #[test] fn wrong_order_does_not_consume_a_key() {
            let mut s = Once::default(); s.begin().unwrap();
            for bit in [1, 7, 8, 255] { assert_eq!(s.claim(bit), Err(Refusal::Order)); }
            assert_eq!((s.claimed,s.completed),(0,0));
            s.claim(0).unwrap();
            assert_eq!(s.claim(1), Err(Refusal::Order));
            assert_eq!(s.complete(1), Err(Refusal::Order));
            s.complete(0).unwrap(); s.claim(1).unwrap();
        }
        #[test] fn unknown_reservation_never_retries_or_advances() {
            let mut s = Once::default(); s.begin().unwrap(); s.claim(0).unwrap(); s.stop();
            let before = (s.claimed,s.completed,s.stopped);
            assert_eq!(s.claim(0),Err(Refusal::Duplicate));
            assert_eq!(s.claim(1),Err(Refusal::Stopped));
            assert_eq!(s.complete(0),Err(Refusal::Order));
            assert_eq!(s.begin(),Err(Refusal::Duplicate));
            assert_eq!(before,(s.claimed,s.completed,s.stopped));
            assert!(!s.done());
        }
    }
}

#[path="producer/capture.rs"]mod capture;
pub(crate)use capture::ContactResultCapture;

#[path="producer/worker_v2.rs"]mod worker_v2;
pub(crate)use worker_v2::{ContactV2Original,ContactV2WorkerOutcome,ContactV2Callback,ContactV2CallbackView};
