//! Private synchronous C callback sink. No exported constructor, registry,
//! raw signing oracle, or Go pointer stored in Rust.
use super::*;

#[repr(C)]
pub(crate) struct ContactV2CallbackView {
    version: u32,
    size: u32,
    actor: *const u8,
    actor_size: usize,
    reference: *const u8,
    reference_size: usize,
    policy: *const u8,
    policy_size: usize,
    issuer: *const u8,
    issuer_size: usize,
    anchor: *const u8,
    anchor_size: usize,
}
pub(crate) type ContactV2Callback =
    unsafe extern "C" fn(usize, *const ContactV2CallbackView) -> i32;
const _: () = assert!(std::mem::size_of::<ContactV2CallbackView>() == 88);

impl ContactProduction<'_, '_> {
    /// Called only by the normal native worker after independently obtaining
    /// the verified request and both sealed Source roles. The owner keeps
    /// those partials and the returned outcome before interpreting status.
    /// The synchronous sink may use only the scoped view and the original
    /// operation context; it must not unwind, re-enter or keep a span.
    pub(crate) unsafe fn run_original_contact_v2_to_callback(
        &mut self,
        original: &ContactV2Original<'_>,
        issuer: &mut ContactCustodyPair,
        anchor: &mut ContactCustodyPair,
        cookie: usize,
        callback: Option<ContactV2Callback>,
    ) -> ContactV2WorkerOutcome<()> {
        if self.thread != thread::current().id()
            || !issuer.matches_contact_request(self.request, SourceRole::Issuer)
            || !anchor.matches_contact_request(self.request, SourceRole::Anchor)
        {
            let first = Err(SourceError::Pair.into());
            return ContactV2WorkerOutcome {
                capture: ContactResultCapture { value: None, status: first, post_current: None },
                first, producer_first: self.cause, physical_closed: false,
            };
        }
        // Refuse malformed transport and absent callback BEFORE reserving or
        // signing. finish preserves the first cause and drains the same owners.
        if self.completion_selected || self.unknown {
            return self.finish_original_contact_v2(original, issuer, anchor, |_, _, _, _, _| {
                (None, Err(ProductionError::Output))
            });
        }
        if let Some(callback) = callback.filter(|_| cookie != 0) {
            if let Err(e) = self.check_v2_original(original) {
                self.fail(e);
            } else if let Err(e) = self.run(issuer, anchor) {
                self.fail(e);
            }
            self.finish_original_contact_v2(original, issuer, anchor, |actor, reference, policy, issuer, anchor| {
                if actor.is_empty() || actor.len() > 256 ||
                    [policy, issuer, anchor].iter().any(|v| v.is_empty() || v.len() > 65536)
                {
                    return (None, Err(ProductionError::Output));
                }
                let view = ContactV2CallbackView {
                    version: 1, size: 88,
                    actor: actor.as_ptr(), actor_size: actor.len(),
                    reference: reference.as_ptr(), reference_size: reference.len(),
                    policy: policy.as_ptr(), policy_size: policy.len(),
                    issuer: issuer.as_ptr(), issuer_size: issuer.len(),
                    anchor: anchor.as_ptr(), anchor_size: anchor.len(),
                };
                // The sink retains its actual partial/durable outcome before
                // reporting status. Some(()) is a callback-entry observation,
                // never a journal result or effect proof.
                let rc = unsafe { callback(cookie, &view) };
                (Some(()), if rc == 0 { Ok(()) } else { Err(ProductionError::Callback(rc)) })
            })
        } else {
            self.fail(ProductionError::Output);
            self.finish_original_contact_v2(original, issuer, anchor, |_, _, _, _, _| {
                (None, Err(ProductionError::Output))
            })
        }
    }
}
