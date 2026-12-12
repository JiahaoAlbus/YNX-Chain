//! Private ordinary FD successor; original holder declarations stay unchanged.
use super::*;
#[cfg(feature="predevice-initial-prekeys-v1")]
unsafe extern "C" {fn ynx_source_dedicated_protection_enter()->i32;}
impl FirstPreparedProtectedHolder {
    // Cleanup only before ANY original Native enter/sign selection. Cancelling
    // an unused ready attempt grants nothing and permanently prevents reuse.
    #[cfg(feature = "abi5-final-native-link")]
    pub(crate) fn ordinary_cancel_unentered(&mut self)->Result<(),FirstPreparedHolderError>{
        if self.pair.thread!=std::thread::current().id(){return Err(FirstPreparedHolderError::Custody(SourceError::Thread))}
        if self.pair.used||self.pair.unknown{return Err(FirstPreparedHolderError::Custody(SourceError::Unknown))}
        if self.pair.attempt.as_ref().is_some_and(|a|a.phase!=AttemptPhase::Ready){return Err(FirstPreparedHolderError::Custody(SourceError::Unknown))}
        self.pair.used=true;self.pair.unknown=true;self.pair.attempt=None;Ok(())
    }
    #[cfg(feature = "abi5-final-native-link")]
    pub(crate) fn ordinary_window(&mut self) -> Result<(u64, i64, i64), FirstPreparedHolderError> {
        self.ordinary_current()?;
        let sampled = message_monotonic_ns().map_err(FirstPreparedHolderError::Custody)?;
        let borrow = self
            .credential
            .sealed_borrow()
            .map_err(FirstPreparedHolderError::Credential)?;
        let (left, lower, upper) = borrow
            .fixed_window()
            .map_err(FirstPreparedHolderError::Credential)?;
        let deadline = sampled
            .checked_add(left)
            .ok_or(FirstPreparedHolderError::Custody(SourceError::Bounds))?;
        self.ordinary_current()?;
        Ok((deadline, lower, upper))
    }
    #[cfg(feature = "abi5-final-native-link")]
    pub(crate) fn ordinary_current(&mut self) -> Result<(), FirstPreparedHolderError> {
        self.checked_current()?;
        if let Some(g) = self.pair.role_guard.as_mut() {
            g.current().map_err(FirstPreparedHolderError::Platform)?;
        }
        self.checked_current()
    }
    #[cfg(feature = "abi5-final-native-link")]
    pub(crate) fn ordinary_binding(
        &mut self,
    ) -> Result<SourceAttemptBinding, FirstPreparedHolderError> {
        self.ordinary_current()?;
        let b = self
            .pair
            .attempt
            .as_ref()
            .ok_or(FirstPreparedHolderError::Custody(SourceError::Closed))?
            .original
            .clone();
        self.ordinary_current()?;
        Ok(b)
    }
    #[cfg(feature = "abi5-final-native-link")]
    pub(crate) fn pair_binding_original_for_ordinary(&self) -> Option<&SourceAttemptBinding> {
        self.pair.attempt.as_ref().map(|a| &a.original)
    }
    #[cfg(feature = "abi5-final-native-link")]
    pub(crate) fn ordinary_operate(&mut self) -> (Vec<u8>, Result<(), FirstPreparedHolderError>) {
        if let Err(e) = self.ordinary_current() {
            return (Vec::new(), Err(e));
        }
        let effect = self
            .pair
            .run_claimed_role()
            .map_err(FirstPreparedHolderError::Custody);
        // Save exact original PUBLIC partial BEFORE inspecting late current/errors.
        let attempt = self
            .pair
            .attempt
            .as_ref()
            .ok_or(FirstPreparedHolderError::Custody(SourceError::Closed));
        let first = attempt.as_ref().ok().and_then(|a| a.cause.map(|(_, error)| error));
        let signer = match &attempt {
            Ok(a) if a.phase == AttemptPhase::Complete && !a.uncertain && a.cause.is_none() => Ok(()),
            Ok(_) => Err(FirstPreparedHolderError::Custody(SourceError::Unknown)),
            Err(_) => Err(FirstPreparedHolderError::Custody(SourceError::Closed)),
        };
        let encoded = attempt.and_then(|a| a.encode_unverified_outcome().map_err(FirstPreparedHolderError::Custody));
        let encoding = encoded.as_ref().map(|_| ()).map_err(|_| FirstPreparedHolderError::Custody(SourceError::Unknown));
        let raw = encoded.unwrap_or_default();
        let after = self.ordinary_current();
        let result = match first {
            Some(error) => Err(FirstPreparedHolderError::Custody(error)),
            None => effect.and(signer).and(encoding).and(after),
        };
        (raw, result)
    }
    #[cfg(feature = "abi5-final-native-link")]
    pub(crate) fn ordinary_observe(&self) -> Result<Vec<u8>, FirstPreparedHolderError> {
        if self.pair.thread != std::thread::current().id() {
            return Err(FirstPreparedHolderError::Custody(SourceError::Thread));
        }
        self.pair
            .attempt
            .as_ref()
            .ok_or(FirstPreparedHolderError::Custody(SourceError::Closed))?
            .encode_unverified_outcome()
            .map_err(FirstPreparedHolderError::Custody)
    }
    // Disposal ONLY after the owning provider has durably retained EXACT output
    // in its physical same-op journal. UNKNOWN remains used/unknown; no rearm.
    #[cfg(feature = "abi5-final-native-link")]
    pub(crate) fn ordinary_release_retained_result(
        &mut self,
        expected: [u8; 32],
    ) -> Result<(), FirstPreparedHolderError> {
        use sha2::{Digest, Sha256};
        let raw = self.ordinary_observe()?;
        if <[u8; 32]>::from(Sha256::digest(&raw)) != expected {
            return Err(FirstPreparedHolderError::Custody(SourceError::Pair));
        }
        self.pair.used = true;
        self.pair.unknown = true;
        self.pair.attempt = None;
        Ok(())
    }
    // Explicit ordinary V4 entry, no strong-failure fallback. Caller is the
    // independent UID provider holding its OWN wrapping FD; Main never gets it.
    #[cfg(all(
        feature = "predevice-initial-prekeys-v1",
        feature = "abi5-final-native-link"
    ))]
    pub(crate) fn open_fd_initial_prekeys(
        fd: i32,
        role: SourceRole,
        purpose: u32,
        raw: &[u8],
        q: &SourcePqRecord,
        c: &SourceClassicRecord,
        original: &platform::RoleInputRaw,
    ) -> Result<Self, FirstPreparedHolderOpenFailure> {
        let credential = match purpose {
            1 => VerifiedDirectoryHolderCredential::verify_initial_prekeys(raw, role)
                .map(HolderCredential::Directory),
            2 => VerifiedFirstPreparedHolderCredential::verify_initial_prekeys(raw, role)
                .map(HolderCredential::FirstPrepared),
            _ => Err(EvidenceError::Binding),
        }
        .map_err(|error| FirstPreparedHolderOpenFailure {
            error: FirstPreparedHolderError::Credential(error),
            retained: None,
        })?;
        if let Err(e) = credential.recheck() {
            return Err(FirstPreparedHolderOpenFailure {
                error: FirstPreparedHolderError::Credential(e),
                retained: None,
            });
        }
        if original.purpose_value() != purpose {
            return Err(FirstPreparedHolderOpenFailure {
                error: FirstPreparedHolderError::Custody(SourceError::Pair),
                retained: None,
            });
        }
        let (r, custodian, _, _, classic, pq) = credential.storage();
        let pair = InfrastructurePair {
            classic: None,
            pq: std::ptr::null_mut(),
            wrapping: std::ptr::null_mut(),
            sealed: std::ptr::null_mut(),
            role: r,
            custodian: custodian.to_vec(),
            thread: std::thread::current().id(),
            used: false,
            unknown: false,
            local: PhantomData,
            expected: Some((*classic, Box::new(*pq))),
            attempt: None,
            role_guard: None,
        };
        let mut owner = Self {
            pair,
            credential,
            credential_raw: Zeroizing::new(raw.to_vec()),
            progress: RecoveryProgress::New,
        };
        // Adopt qualified original role debt BEFORE interpreting any foreign result.
        match unsafe { platform::ProtectedRole::acquire_ordinary_source_original(original, raw) } {
            Ok(g) => owner.pair.role_guard = Some(g),
            Err(f) => {
                owner.pair.role_guard = f.retained;
                let retained = if owner.pair.role_guard.is_some() {
                    Some(owner)
                } else {
                    None
                };
                return Err(FirstPreparedHolderOpenFailure {
                    error: FirstPreparedHolderError::Platform(f.error),
                    retained,
                });
            }
        }
        let bound = match owner.pair.role_guard.as_mut().unwrap().binding() {
            Ok(b) => b,
            Err(e) => {
                return Err(FirstPreparedHolderOpenFailure {
                    error: FirstPreparedHolderError::Platform(e),
                    retained: Some(owner),
                });
            }
        };
        let expected = owner.pair.expected.as_ref().unwrap();
        if bound.role != role
            || bound.custodian != owner.pair.custodian
            || bound.classic_public != expected.0
            || bound.pq_public.as_ref() != expected.1.as_ref()
        {
            return Err(FirstPreparedHolderOpenFailure {
                error: FirstPreparedHolderError::Custody(SourceError::Pair),
                retained: Some(owner),
            });
        }
        if let Err(error) = owner.ordinary_current() {
            return Err(FirstPreparedHolderOpenFailure {
                error,
                retained: Some(owner),
            });
        }
        let protection = unsafe { ynx_source_dedicated_protection_enter() };
        if protection != 0 {
            return Err(FirstPreparedHolderOpenFailure {
                error: FirstPreparedHolderError::Custody(SourceError::Foreign(protection)),
                retained: Some(owner),
            });
        }
        if let Err(error) = owner.ordinary_current() {
            return Err(FirstPreparedHolderOpenFailure {
                error,
                retained: Some(owner),
            });
        }
        let (r, custodian, alias, generation, classic, pq) = owner.credential.storage();
        let reloaded =
            InfrastructurePair::reload(fd, r, custodian, alias, generation, classic, pq, q, c);
        let guard = owner.pair.role_guard.take();
        match reloaded {
            Ok(mut pair) => {
                pair.role_guard = guard;
                owner.pair = pair
            }
            Err((error, mut pair)) => {
                pair.role_guard = guard;
                owner.pair = pair;
                return Err(FirstPreparedHolderOpenFailure {
                    error: FirstPreparedHolderError::Custody(error),
                    retained: Some(owner),
                });
            }
        }
        if let Err(error) = owner.pair.prepare_role_ready() {
            return Err(FirstPreparedHolderOpenFailure {
                error: FirstPreparedHolderError::Custody(error),
                retained: Some(owner),
            });
        }
        if let Err(error) = owner.ordinary_current() {
            return Err(FirstPreparedHolderOpenFailure {
                error,
                retained: Some(owner),
            });
        }
        Ok(owner)
    }
}
