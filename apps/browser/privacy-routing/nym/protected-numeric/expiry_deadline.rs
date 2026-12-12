//! Additive absolute-expiry guard. No change to the five previously frozen DNS candidates.
//! Future factories are invoked only after the deadline check. Every subsequent poll is also
//! checked, since a timeout combinator alone can poll an already-expired inner future first.
use std::{future::Future, pin::pin, task::Poll, time::{Duration, SystemTime, UNIX_EPOCH}};
use tokio::time::Instant;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DeadlineFailure { PolicyExpired, StepTimedOut }
#[derive(Clone, Copy)]
pub struct AbsolutePolicyDeadline { wall: SystemTime, monotonic: Instant }
impl AbsolutePolicyDeadline {
    pub fn from_unix_seconds(expires_at: u64) -> Result<Self, DeadlineFailure> {
        let wall = UNIX_EPOCH.checked_add(Duration::from_secs(expires_at)).ok_or(DeadlineFailure::PolicyExpired)?;
        let remaining = wall.duration_since(SystemTime::now()).map_err(|_|DeadlineFailure::PolicyExpired)?;
        if remaining.is_zero() {return Err(DeadlineFailure::PolicyExpired)}
        Ok(Self {wall, monotonic: Instant::now().checked_add(remaining).ok_or(DeadlineFailure::PolicyExpired)?})
    }
    pub fn remaining(&self) -> Result<Duration, DeadlineFailure> {
        let wall = self.wall.duration_since(SystemTime::now()).map_err(|_|DeadlineFailure::PolicyExpired)?;
        let monotonic = self.monotonic.checked_duration_since(Instant::now()).ok_or(DeadlineFailure::PolicyExpired)?;
        let value = wall.min(monotonic);
        if value.is_zero() {Err(DeadlineFailure::PolicyExpired)} else {Ok(value)}
    }
    /// Share this one deadline across all numeric peers/TLS/body work. Do not restart it per peer.
    pub async fn run<T, F: Future<Output=T>>(&self, step_cap: Duration, factory: impl FnOnce()->F) -> Result<T, DeadlineFailure> {
        let remaining=self.remaining()?;
        let step_deadline=Instant::now()+remaining.min(step_cap);
        let guarded=async {
            self.remaining()?;
            let mut operation=pin!(factory());
            std::future::poll_fn(|cx| {
                if self.remaining().is_err() {return Poll::Ready(Err(DeadlineFailure::PolicyExpired))}
                if Instant::now()>=step_deadline {return Poll::Ready(Err(DeadlineFailure::StepTimedOut))}
                operation.as_mut().poll(cx).map(Ok)
            }).await
        };
        match tokio::time::timeout_at(step_deadline,guarded).await {
            Ok(result)=>result,
            Err(_)=>Err(if self.remaining().is_err() {DeadlineFailure::PolicyExpired}else{DeadlineFailure::StepTimedOut}),
        }
    }
}
