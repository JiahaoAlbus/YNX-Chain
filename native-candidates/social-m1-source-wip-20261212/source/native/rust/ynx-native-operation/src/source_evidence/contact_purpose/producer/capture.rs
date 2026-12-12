//! Same real ContactProduction, not a new producer/owner or signing path.
//! Retain callback output before a late current refusal; DATA is never success
//! unless status is Ok. Caller must keep the same owner/UNKNOWN and never rerun.
use super::*;
pub(crate)struct ContactResultCapture<T>{
 pub(crate)value:Option<T>,pub(crate)status:ResultOf<()>,
 pub(crate)post_current:Option<ResultOf<()>>,
}
impl<'a,'i> ContactProduction<'a,'i>{
 // The private caller must still enter the original permission and verify
 // the business result independently. A retained value is DATA, not success.
 // Partial plus error is intentional and must keep the original owner.
 pub(crate)fn with_current_result_capture<T>(&mut self,consume:impl FnOnce(&ContactPermissionOwner,&[u8],&[u8],&[u8])->(Option<T>,ResultOf<()>))->ContactResultCapture<T>{
  if !self.state.done()||self.unknown{return ContactResultCapture{value:None,status:Err(self.cause.unwrap_or(ProductionError::Output)),post_current:None}}
  if self.completion_selected{return ContactResultCapture{value:None,status:Err(ProductionError::Duplicate),post_current:None}}
  if let Err(e)=self.completion_current(){return ContactResultCapture{value:None,status:Err(self.fail(e)),post_current:None}}
  let permission=match self.permission.as_ref(){Some(p)=>p,None=>return ContactResultCapture{value:None,status:Err(self.fail(ProductionError::Output)),post_current:None}};
  self.completion_selected=true;
  let (value,reported)=consume(permission,&self.policy_raw,&self.issuer_current,&self.anchor_current);
  // The returned value stays owned here before the final actual fence. Do not
  // drop it merely because the protected state expired after real business.
  let post=self.completion_current();
  let status=reported.and_then(|()|if value.is_some(){post}else{Err(ProductionError::Output)}).map_err(|e|self.fail(e));
  ContactResultCapture{value,status,post_current:Some(post)}
 }
}
