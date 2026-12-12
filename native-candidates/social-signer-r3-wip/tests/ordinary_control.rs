#[derive(Debug,Clone,Copy,PartialEq,Eq)] enum SourceError { Unknown, Closed, Pair, Foreign(i32) }
#[derive(Debug,PartialEq,Eq)] enum FirstPreparedHolderError { Custody(SourceError) }
#[derive(Clone,Copy,PartialEq,Eq)] enum AttemptPhase { Ready, Unknown, Partial, Complete }
#[derive(Clone,Copy)] enum AttemptStage { Classic, Pq, Panic }
struct Attempt { phase: AttemptPhase, cause: Option<(AttemptStage, SourceError)>, uncertain: bool, raw: Result<Vec<u8>, SourceError> }
impl Attempt { fn encode_unverified_outcome(&self)->Result<Vec<u8>,SourceError>{self.raw.clone()} }
struct Pair { attempt: Option<Attempt>, effect: Result<(),SourceError> }
impl Pair { fn run_claimed_role(&mut self)->Result<(),SourceError>{self.effect} }
struct FirstPreparedProtectedHolder { pair: Pair, checks: usize, late_fail: bool }
impl FirstPreparedProtectedHolder { fn ordinary_current(&mut self)->Result<(),FirstPreparedHolderError>{self.checks+=1;if self.late_fail&&self.checks==2{Err(FirstPreparedHolderError::Custody(SourceError::Unknown))}else{Ok(())}}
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
}
#[cfg(test)] mod tests { use super::*;
fn owner(phase:AttemptPhase,cause:Option<(AttemptStage,SourceError)>,uncertain:bool,raw:Result<Vec<u8>,SourceError>,effect:Result<(),SourceError>,late_fail:bool)->FirstPreparedProtectedHolder{FirstPreparedProtectedHolder{pair:Pair{attempt:Some(Attempt{phase,cause,uncertain,raw}),effect},checks:0,late_fail}}
#[test] fn complete_only_success(){let mut h=owner(AttemptPhase::Complete,None,false,Ok(vec![7]),Ok(()),false);assert_eq!(h.ordinary_operate(),(vec![7],Ok(())));}
#[test] fn pq_failure_preserves_partial_and_cause(){let mut h=owner(AttemptPhase::Partial,Some((AttemptStage::Pq,SourceError::Foreign(17))),false,Ok(vec![5]),Ok(()),false);assert_eq!(h.ordinary_operate(),(vec![5],Err(FirstPreparedHolderError::Custody(SourceError::Foreign(17)))));}
#[test] fn classic_failure_no_success(){let mut h=owner(AttemptPhase::Unknown,Some((AttemptStage::Classic,SourceError::Pair)),false,Ok(vec![9]),Ok(()),false);assert_eq!(h.ordinary_operate(),(vec![9],Err(FirstPreparedHolderError::Custody(SourceError::Pair))));}
#[test] fn late_current_keeps_signing_cause(){let mut h=owner(AttemptPhase::Partial,Some((AttemptStage::Pq,SourceError::Foreign(17))),false,Ok(vec![5]),Err(SourceError::Unknown),true);assert_eq!(h.ordinary_operate(),(vec![5],Err(FirstPreparedHolderError::Custody(SourceError::Foreign(17)))));}
#[test] fn panic_and_incomplete_are_not_success(){for (phase,cause,uncertain) in [(AttemptPhase::Unknown,Some((AttemptStage::Panic,SourceError::Unknown)),true),(AttemptPhase::Partial,None,false),(AttemptPhase::Complete,None,true)]{let mut h=owner(phase,cause,uncertain,Ok(vec![2]),Ok(()),false);assert_eq!(h.ordinary_operate().1,Err(FirstPreparedHolderError::Custody(SourceError::Unknown)));}}
#[test] fn unencoded_complete_is_not_success(){let mut h=owner(AttemptPhase::Complete,None,false,Err(SourceError::Pair),Ok(()),false);assert_eq!(h.ordinary_operate(),(vec![],Err(FirstPreparedHolderError::Custody(SourceError::Unknown))));}
#[test] fn preeffect_error_not_overwritten(){let mut h=owner(AttemptPhase::Ready,None,false,Err(SourceError::Closed),Err(SourceError::Closed),false);assert_eq!(h.ordinary_operate().1,Err(FirstPreparedHolderError::Custody(SourceError::Closed)));}
#[test] fn complete_with_late_failure_is_not_success(){let mut h=owner(AttemptPhase::Complete,None,false,Ok(vec![7]),Ok(()),true);assert_eq!(h.ordinary_operate(),(vec![7],Err(FirstPreparedHolderError::Custody(SourceError::Unknown))));}
}
