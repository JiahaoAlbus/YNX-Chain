//! Synchronous completion on the existing owning worker. This does not admit
//! a device, create a request, open either role, or export a cross-language handle.
use super::*;
use crate::contact_request_codec::{
    encode_contact_request, encode_contact_transport_original, verify_contact_request_possession,
};
#[path="callback_v2.rs"]
mod callback_v2;
#[path="worker_entry.rs"]
mod worker_entry;
pub(crate) use callback_v2::{ContactV2Callback, ContactV2CallbackView};

// Main supplies the whole body digest and registered public pair from its
// already-verified device/evidence capture, and exporter from the same live
// physical connection. These values alone do not construct ContactProduction.
pub(crate) struct ContactV2Original<'a> {
    pub(crate) body: &'a [u8],
    pub(crate) accepted_body_digest: &'a [u8; 32],
    pub(crate) origin: &'a str,
    pub(crate) exporter: &'a [u8; 32],
    pub(crate) classic: &'a [u8; 33],
    pub(crate) pq: &'a [u8; 2592],
}

#[derive(Serialize,Deserialize)]
#[serde(rename_all="camelCase",deny_unknown_fields)]
struct Packet {
    version:u32, source_reference:String, request_reference:String, nonce:String,
    account_root:String, account_registration:String, device_originals:String, command:String,
    context:String, request_frame:String, classic_signature:String, pq_signature:String,
    independent_originals:String,
}

pub(crate) struct ContactV2WorkerOutcome<T> {
    pub(crate) capture: ContactResultCapture<T>,
    pub(crate) first: ResultOf<()>,
    /// Sticky earliest producer cause, separate from callback/cleanup facts.
    pub(crate) producer_first: Option<ProductionError>,
    pub(crate) physical_closed: bool,
}

impl ContactProduction<'_, '_> {
    fn check_v2_original(&mut self, original:&ContactV2Original<'_>)->ResultOf<()> {
        let p:Packet=canonical(original.body,2*1024*1024)?;
        if p.version!=2 || !nonzero(original.accepted_body_digest) ||
            sha(original.body)!=*original.accepted_body_digest ||
            decode_reference(p.source_reference.as_bytes().try_into().map_err(|_|Error::Binding)?)?!=*self.input.source_reference ||
            p.request_reference.as_bytes()!=self.input.request_reference.as_slice() ||
            decode(&p.nonce,32,32)?.as_slice()!=self.input.nonce ||
            p.independent_originals.is_empty() {
            return Err(Error::Binding.into())
        }
        for (text,bytes,max) in [
            (&p.account_root,self.input.account_root,393216),
            (&p.account_registration,self.input.account_registration,393216),
            (&p.device_originals,self.input.device_originals,393216),
            (&p.command,self.input.command,280000),
            (&p.context,self.input.context,8192),
        ] {
            if decode(text,1,max)?.as_slice()!=bytes { return Err(Error::Binding.into()) }
        }
        let transport=encode_contact_transport_original(original.origin,original.exporter)
            .map_err(|_|Error::Binding)?;
        if transport.as_slice()!=self.input.transport_original { return Err(Error::Binding.into()) }
        let snapshot=self.request.original_contact_snapshot()?;
        if encode_contact_request(&snapshot).map_err(|_|Error::Binding)?!=decode(&p.request_frame,1,1024)? {
            return Err(Error::Binding.into())
        }
        let classic=decode(&p.classic_signature,64,64)?.try_into().map_err(|_|Error::Binding)?;
        let pq=decode(&p.pq_signature,4627,4627)?.try_into().map_err(|_|Error::Binding)?;
        verify_contact_request_possession(&snapshot,original.classic,original.pq,&classic,&pq)
            .map_err(|_|Error::Signature)?;
        self.current()
    }

    pub(crate) fn finish_original_contact_v2<T>(
        &mut self, original:&ContactV2Original<'_>, issuer:&mut ContactCustodyPair,
        anchor:&mut ContactCustodyPair,
        run:impl FnOnce(&str,&[u8;64],&[u8],&[u8],&[u8])->(Option<T>,ResultOf<()>),
    )->ContactV2WorkerOutcome<T> {
        if self.thread!=thread::current().id() ||
            !issuer.matches_contact_request(self.request,SourceRole::Issuer) ||
            !anchor.matches_contact_request(self.request,SourceRole::Anchor) {
            let first=Err(ProductionError::from(SourceError::Pair));
            return ContactV2WorkerOutcome{capture:ContactResultCapture{value:None,status:first,post_current:None},first,producer_first:self.cause,physical_closed:false}
        }
        let mut capture=if self.completion_selected {
            ContactResultCapture{value:None,status:Err(self.cause.unwrap_or(ProductionError::Duplicate)),post_current:None}
        } else if !self.state.done() || self.unknown {
            ContactResultCapture{value:None,status:Err(self.fail(self.cause.unwrap_or(ProductionError::Output))),post_current:None}
        } else if let Err(e)=self.check_v2_original(original) {
            ContactResultCapture{value:None,status:Err(self.fail(e)),post_current:None}
        } else {
            let input=self.input;
            self.with_current_result_capture(|permission,policy,issuer,anchor|{
                let actor=match permission.actor(input).and_then(|actor|permission.enter_once(input).map(|()|actor)){
                    Ok(actor)=>actor,
                    Err(e)=>return (None,Err(e.into())),
                };
                run(actor,input.request_reference,policy,issuer,anchor)
            })
        };
        // Always adopt the callback's optional original before either status
        // or cleanup; later close debt must not discard the same result.
        let permission_close=self.permission.as_ref().map_or(Ok(()), |p|p.close()).map_err(ProductionError::from);
        let issuer_close=issuer.close().map_err(ProductionError::from);
        let anchor_close=anchor.close().map_err(ProductionError::from);
        let roles_done=issuer.contact_physical_closed()&&anchor.contact_physical_closed();
        let request_close=if roles_done {self.request.close().map_err(ProductionError::from)}
            else {Err(SourceError::Unknown.into())};
        let physical_closed=roles_done&&self.request.contact_physical_closed();
        let cleanup=permission_close.and(issuer_close).and(anchor_close)
            .and(request_close).and(if physical_closed{Ok(())}else{Err(SourceError::Unknown.into())});
        // Duplicate is not an operation first cause, but it must not mask a
        // sticky cleanup failure on the original owner.
        let first=if capture.status==Err(ProductionError::Duplicate) {
            cleanup.and(capture.status)
        } else {
            capture.status.and(cleanup)
        };
        if let Err(e)=first {
            if e!=ProductionError::Duplicate {capture.status=Err(self.fail(e));}
        }
        ContactV2WorkerOutcome{capture,first,producer_first:self.cause,physical_closed}
    }
}
