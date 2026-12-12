//! Synchronous same-thread entry. Only the Rust owning worker can install
//! a live invocation; C supplies neither a handle nor authorization bytes.
use super::*;
use std::{cell::Cell, ffi::c_void, panic::{catch_unwind, AssertUnwindSafe}};

type Run = unsafe fn(*mut c_void, usize, ContactV2Callback) -> i32;
#[derive(Clone, Copy)]
struct Slot { data: *mut c_void, run: Run }
thread_local! { static LIVE: Cell<Option<Slot>> = const { Cell::new(None) }; }
struct Clear;
impl Drop for Clear { fn drop(&mut self) { LIVE.with(|s| s.set(None)); } }

struct Frame<F> { run: Option<F>, result: Option<ContactV2WorkerOutcome<()>> }
unsafe fn invoke<F: FnOnce(usize, ContactV2Callback) -> ContactV2WorkerOutcome<()>>(
    raw: *mut c_void, cookie: usize, sink: ContactV2Callback
) -> i32 {
    // Only the private Rust scope makes the slot. C cannot supply raw.
    let frame = unsafe { &mut *raw.cast::<Frame<F>>() };
    let Some(run) = frame.run.take() else { return -1 };
    let out = run(cookie, sink);
    let outcome = if !out.physical_closed { 2 }
        else if out.producer_first.is_none() && out.first.is_ok() && out.capture.status.is_ok() &&
                matches!(out.capture.post_current, Some(Ok(()))) && out.capture.value.is_some() { 0 }
        else { 1 };
    frame.result = Some(out);
    outcome
}

struct ScopeOutcome { entered: bool, panicked: bool, result: Option<ContactV2WorkerOutcome<()>> }
fn scope<F: FnOnce(usize, ContactV2Callback) -> ContactV2WorkerOutcome<()>>(
    run: F, call_c: impl FnOnce()
) -> ScopeOutcome {
    let mut frame = Frame { run: Some(run), result: None };
    if LIVE.with(|s| {
        if s.get().is_some() { return false; }
        s.set(Some(Slot { data: (&mut frame as *mut Frame<F>).cast(), run: invoke::<F> }));
        true
    }) {
        let _clear = Clear;
        // Adopt a completed callback outcome even if the enclosing dispatcher
        // panics later. Scope remains occupied until the clear guard runs.
        let panicked = catch_unwind(AssertUnwindSafe(call_c)).is_err();
        ScopeOutcome { entered: true, panicked, result: frame.result.take() }
    } else { ScopeOutcome { entered: false, panicked: false, result: None } }
}

// While running/after consumption, mark the slot occupied with a sentinel
// so a sink cannot install a second frame or re-enter the current one.
unsafe fn consumed(_: *mut c_void, _: usize, _: ContactV2Callback) -> i32 { -1 }
#[unsafe(no_mangle)]
pub extern "C" fn ynx_contact_v2_run_on_owning_worker_v1(
    cookie: usize, callback: Option<ContactV2Callback>
) -> i32 {
    let Some(sink) = callback.filter(|_| cookie != 0) else { return -1 };
    LIVE.with(|s| {
        let Some(slot) = s.get() else { return -1 };
        s.set(Some(Slot { data: std::ptr::null_mut(), run: consumed }));
        catch_unwind(AssertUnwindSafe(|| unsafe { (slot.run)(slot.data, cookie, sink) })).unwrap_or(2)
    })
}

impl ContactProduction<'_, '_> {
    /// Own the genuine request and both selected resources through call_c.
    /// Call synchronously on this worker; do not dispatch to another thread.
    /// A missing Rust outcome is not a release receipt.
    pub(crate) unsafe fn with_original_contact_v2_c_entry(
        &mut self, original: &ContactV2Original<'_>,
        issuer: &mut ContactCustodyPair, anchor: &mut ContactCustodyPair,
        call_c: impl FnOnce()
    ) -> Option<ContactV2WorkerOutcome<()>> {
        let mut selected = scope(|cookie, sink| unsafe {
            self.run_original_contact_v2_to_callback(original, issuer, anchor, cookie, Some(sink))
        }, call_c);
        // No scope was installed on reentrant refusal, so do not poison the
        // pre-existing operation. Once installed, a missing/late-panicked
        // result is unknown and must not permit a second production attempt.
        if selected.entered && (selected.panicked || selected.result.is_none()) {
            let original = selected.result.as_ref().and_then(|result| result.first.err().or(result.capture.status.err())).unwrap_or(ProductionError::Output);
            let cause = self.fail(original);
            if let Some(result) = selected.result.as_mut() {
                result.producer_first = Some(cause);
                if result.first.is_ok() { result.first = Err(cause); }
                if result.capture.status.is_ok() { result.capture.status = Err(cause); }
            }
        }
        selected.result
    }
}
