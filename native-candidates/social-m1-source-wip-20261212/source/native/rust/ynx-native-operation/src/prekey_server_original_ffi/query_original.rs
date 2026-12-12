//! Separate fresh readonly Native inventory. It cannot reserve/sign/retire a
//! write request. Generic Source child lifetime plumbing recognizes this exact
//! inventory, without casting it to Original/PrekeyRequestOwner/login state.
use super::*;
use crate::source_evidence::prekey_request::server_query::QueryAuthorityOriginal;
#[repr(C)]pub(crate)struct QueryInput{pub(super)version:u32,pub(super)size:u32,pub(super)deadline_ns:u64,pub(super)request:NativeOriginalSpan,pub(super)method:NativeOriginalSpan,pub(super)authority:NativeOriginalSpan,pub(super)origin:NativeOriginalSpan,pub(super)path:NativeOriginalSpan,pub(super)proof:NativeOriginalSpan}
#[repr(C)]pub(crate)struct QueryBinding{pub(super)version:u32,pub(super)size:u32,pub(super)actor:NativeOriginalSpan,pub(super)device:NativeOriginalSpan,pub(super)original_request:[u8;32]}
const _:()=assert!(std::mem::size_of::<QueryInput>()==112);
const _:()=assert!(std::mem::size_of::<QueryBinding>()==72);
pub(super)struct QueryOriginal{
 pub(super)startup:usize,pub(super)source:Rc<FixedStartupSourceEvidence>,pub(super)bytes:[Box<[u8]>;6],
 pub(super)deadline_ns:u64,pub(super)owner:Option<QueryAuthorityOriginal>,pub(super)binding:Option<(Box<str>,Box<str>,[u8;32])>,
 pub(super)retains:u32,pub(super)startup_roles:u8,pub(super)first:i32,
 pub(super)physical_selected:bool,pub(super)physical_held:bool,
 pub(super)physical_records:Option<Box<crate::message_evidence::prekey_server_physical_records::PhysicalRecords>>,
 pub(super)physical_roles:[Option<super::super::r5_source_policy::RoleView>;2],pub(super)physical_credentials:Option<[Box<[u8]>;2]>,
}
impl QueryOriginal{
 pub(super)fn fail(&mut self,s:i32)->i32{if self.first==OK{self.first=if s==OK{UNKNOWN}else{s}}self.first}
 fn parent(&self)->Result<(),i32>{STARTUP_EVIDENCE.with(|rows|{let mut rows=rows.try_borrow_mut().map_err(|_|UNKNOWN)?;let p=rows.get_mut(&self.startup).ok_or(UNKNOWN)?;if !p.selected||!Rc::ptr_eq(&p.source,&self.source)||SELECTED_STARTUP.with(|s|s.get())!=Some(self.startup){return Err(MISMATCH)}selected_current(p)})}
 pub(super)fn current(&mut self)->i32{if self.first!=OK{return self.first}let r=catch_unwind(AssertUnwindSafe(||{self.parent()?;self.owner.as_ref().ok_or(1)?.current().map_err(evidence_status)?;self.parent()?;self.owner.as_ref().ok_or(1)?.local_current().map_err(evidence_status)}));match r{Ok(Ok(()))=>OK,Ok(Err(s))=>self.fail(s),Err(_)=>self.fail(UNKNOWN)}}
 pub(super)fn output_disjoint(&self,out:(usize,usize))->bool{
  let separate=|raw:&[u8]|raw.is_empty()||region(raw.as_ptr(),raw.len()).is_some_and(|r|disjoint(r,out));
  if !region((self as*const Self).cast(),std::mem::size_of::<Self>()).is_some_and(|r|disjoint(r,out))||!self.bytes.iter().all(|b|separate(b)){return false}
  if self.binding.as_ref().is_some_and(|(a,d,_)|!separate(a.as_bytes())||!separate(d.as_bytes())){return false}
  if self.owner.as_ref().is_some_and(|o|!region((o as*const QueryAuthorityOriginal).cast(),std::mem::size_of::<QueryAuthorityOriginal>()).is_some_and(|r|disjoint(r,out))||o.retained_public_buffers().iter().any(|b|!separate(b))){return false}
  if self.physical_credentials.iter().flatten().any(|b|!separate(b))||self.physical_roles.iter().flatten().any(|r|r.fields.iter().chain(std::iter::once(&r.enrollment)).any(|b|!separate(b))){return false}
  if let Some(p)=&self.physical_records{if !region((&**p as*const crate::message_evidence::prekey_server_physical_records::PhysicalRecords).cast(),std::mem::size_of_val(&**p)).is_some_and(|r|disjoint(r,out))||p.records.iter().flat_map(|r|[r.body.as_ref(),r.frame.as_ref(),r.parts.as_ref()]).chain([p.final_original.as_ref(),p.checkpoint_original.as_ref()]).any(|b|!separate(b)){return false}}true
 }
}
thread_local!{pub(super)static QUERIES:RefCell<BTreeMap<usize,Box<QueryOriginal>>>=const{RefCell::new(BTreeMap::new())};}
#[unsafe(no_mangle)]pub(crate)unsafe extern "C" fn ynx_sdk_prekey_query_original_acquire_v1(input:*const QueryInput,out:*mut*mut c_void)->i32{
 if input.is_null()||out.is_null()||(input as usize)%std::mem::align_of::<QueryInput>()!=0||(out as usize)%std::mem::align_of::<*mut c_void>()!=0{return BOUND}let Some(output)=region(out.cast(),std::mem::size_of::<*mut c_void>())else{return BOUND};let Some(object)=region(input.cast(),112)else{return BOUND};if !disjoint(output,object)||unsafe{!(*out).is_null()}{return BOUND}
 guard(||{let r=unsafe{&*input};if r.version!=1||r.size!=112{return Err(BOUND)}let mut total=0;let mut raw=Vec::new();for(s,cap)in[(&r.request,256),(&r.method,8),(&r.authority,128),(&r.origin,128),(&r.path,128),(&r.proof,655360)]{if !region(s.data,s.size).is_some_and(|p|disjoint(p,object)){return Err(BOUND)}raw.push(Box::<[u8]>::from(core_origin_span(s,output,cap,&mut total)?));}let bytes:[Box<[u8]>;6]=raw.try_into().map_err(|_|BOUND)?;
  let mut now=0;let s=unsafe{ynx_source_monotonic_now_v1(&mut now)};if s!=0{return Err(s)}let n=r.deadline_ns.checked_sub(now).filter(|n|*n>0&&*n<=30_000_000_000).ok_or(5)?;let deadline=Instant::now().checked_add(Duration::from_nanos(n)).ok_or(BOUND)?;let startup=SELECTED_STARTUP.with(|s|s.get()).ok_or(1)?;
  QUERIES.with(|rows|{let mut rows=rows.try_borrow_mut().map_err(|_|UNKNOWN)?;if rows.len()>=32{return Err(BOUND)}let token=next_prekey_owner_token()?;if rows.contains_key(&token){return Err(UNKNOWN)}let source=STARTUP_EVIDENCE.with(|parents|{let mut parents=parents.try_borrow_mut().map_err(|_|UNKNOWN)?;let p=parents.get_mut(&startup).ok_or(1)?;if !p.selected||p.sdk_held||p.core_borrows!=0{return Err(MISMATCH)}selected_current(p)?;p.core_borrows+=1;Ok(Rc::clone(&p.source))})?;
   let q=Box::new(QueryOriginal{startup,source,bytes,deadline_ns:r.deadline_ns,owner:None,binding:None,retains:1,startup_roles:0,first:0,physical_selected:false,physical_held:false,physical_records:None,physical_roles:[None,None],physical_credentials:None});rows.insert(token,q);unsafe{*out=token as*mut c_void};let q=rows.get_mut(&token).ok_or(UNKNOWN)?;
   let text=|i:usize|std::str::from_utf8(&q.bytes[i]).map_err(|_|BOUND);
   let opened=catch_unwind(AssertUnwindSafe(||QueryAuthorityOriginal::capture(Rc::clone(&q.source),&q.bytes[0],text(1)?,text(2)?,text(3)?,text(4)?,&q.bytes[5],deadline).map_err(evidence_status)));
   match opened{Ok(Ok(owner))=>q.owner=Some(owner),Ok(Err(s))=>return Ok(q.fail(s)),Err(_)=>return Ok(q.fail(UNKNOWN))}Ok(q.current())
  })
 })
}
#[unsafe(no_mangle)]pub(crate)extern "C" fn ynx_sdk_prekey_query_original_current_v1(h:*mut c_void)->i32{guard(||QUERIES.with(|rows|{let mut rows=rows.try_borrow_mut().map_err(|_|UNKNOWN)?;Ok(rows.get_mut(&(h as usize)).ok_or(1)?.current())}))}
#[unsafe(no_mangle)]pub(crate)extern "C" fn ynx_sdk_prekey_query_original_retain_v1(h:*mut c_void)->i32{guard(||QUERIES.with(|rows|{let mut rows=rows.try_borrow_mut().map_err(|_|UNKNOWN)?;let q=rows.get_mut(&(h as usize)).ok_or(1)?;if q.retains!=1{return Err(MISMATCH)}let status=q.current();if status!=OK{return Ok(status)}q.retains=2;Ok(OK)}))}
#[unsafe(no_mangle)]pub(crate)extern "C" fn ynx_sdk_prekey_query_original_release_v1(h:*mut c_void)->i32{guard(||QUERIES.with(|rows|{let mut rows=rows.try_borrow_mut().map_err(|_|UNKNOWN)?;let q=rows.get_mut(&(h as usize)).ok_or(1)?;if q.retains!=2||q.startup_roles!=0||q.physical_held{return Err(MISMATCH)}q.retains=1;Ok(0)}))}
#[unsafe(no_mangle)]pub(crate)unsafe extern "C" fn ynx_sdk_prekey_query_original_output_disjoint_v1(h:*mut c_void,out:*const u8,n:usize)->i32{let Some(output)=region(out,n)else{return BOUND};guard(||QUERIES.with(|rows|{let rows=rows.try_borrow().map_err(|_|UNKNOWN)?;if rows.get(&(h as usize)).ok_or(1)?.output_disjoint(output){Ok(0)}else{Err(BOUND)}}))}
#[unsafe(no_mangle)]pub(crate)unsafe extern "C" fn ynx_sdk_prekey_query_original_binding_v1(h:*mut c_void,out:*mut QueryBinding)->i32{
 if out.is_null()||(out as usize)%std::mem::align_of::<QueryBinding>()!=0{return BOUND}let Some(output)=region(out.cast(),72)else{return BOUND};guard(||QUERIES.with(|rows|{let mut rows=rows.try_borrow_mut().map_err(|_|UNKNOWN)?;let q=rows.get_mut(&(h as usize)).ok_or(1)?;if !q.output_disjoint(output){return Err(BOUND)}let s=q.current();if s!=0{return Ok(s)}if q.binding.is_none(){let data=catch_unwind(AssertUnwindSafe(||{let(a,d,r)=q.owner.as_ref().ok_or(1)?.binding_data().map_err(evidence_status)?;Ok::<_,i32>((Box::<str>::from(a),Box::<str>::from(d),r))}));match data{Ok(Ok(data))=>q.binding=Some(data),Ok(Err(s))=>return Ok(q.fail(s)),Err(_)=>return Ok(q.fail(UNKNOWN))}}let s=q.current();if s!=0{return Ok(s)}let(a,d,r)=q.binding.as_ref().ok_or(UNKNOWN)?;unsafe{out.write(QueryBinding{version:1,size:72,actor:NativeOriginalSpan{data:a.as_ptr(),size:a.len()},device:NativeOriginalSpan{data:d.as_ptr(),size:d.len()},original_request:*r})};Ok(0)}))
}
#[unsafe(no_mangle)]pub(crate)unsafe extern "C" fn ynx_sdk_prekey_query_original_match_v1(h:*mut c_void,manifest:*const u8,release:*const u8,root:*const u8,out:*mut u64)->i32{
 if out.is_null()||(out as usize)%std::mem::align_of::<u64>()!=0{return BOUND}let Some(output)=region(out.cast(),8)else{return BOUND};guard(||{let m:[u8;32]=public_span(manifest,32)?.try_into().map_err(|_|BOUND)?;let r:[u8;32]=public_span(release,32)?.try_into().map_err(|_|BOUND)?;let a:[u8;32]=public_span(root,32)?.try_into().map_err(|_|BOUND)?;for p in[manifest,release,root]{if !region(p,32).is_some_and(|p|disjoint(p,output)){return Err(BOUND)}}QUERIES.with(|rows|{let mut rows=rows.try_borrow_mut().map_err(|_|UNKNOWN)?;let q=rows.get_mut(&(h as usize)).ok_or(1)?;if !q.output_disjoint(output){return Err(BOUND)}let s=q.current();if s!=0{return Ok(s)}match catch_unwind(AssertUnwindSafe(||q.owner.as_ref().ok_or(1)?.match_resource_profile(&m,&r,&a).map_err(evidence_status))){Ok(result)=>result?,Err(_)=>return Ok(q.fail(UNKNOWN))};let s=q.current();if s==0{unsafe{out.write(q.deadline_ns)}}Ok(s)})})
}
#[unsafe(no_mangle)]pub(crate)unsafe extern "C" fn ynx_sdk_prekey_query_original_close_v1(out:*mut*mut c_void)->i32{
 if out.is_null()||(out as usize)%std::mem::align_of::<*mut c_void>()!=0{return BOUND}let Some(output)=region(out.cast(),std::mem::size_of::<*mut c_void>())else{return BOUND};let h=unsafe{*out}as usize;if h==0{return 0}guard(||QUERIES.with(|rows|{let mut rows=rows.try_borrow_mut().map_err(|_|UNKNOWN)?;let q=rows.get_mut(&h).ok_or(1)?;if !q.output_disjoint(output){return Err(BOUND)}if q.retains!=1||q.startup_roles!=0||q.physical_held{return Ok(q.fail(MISMATCH))}let s=q.first;STARTUP_EVIDENCE.with(|parents|{let mut parents=parents.try_borrow_mut().map_err(|_|UNKNOWN)?;let p=parents.get_mut(&q.startup).ok_or(UNKNOWN)?;if !Rc::ptr_eq(&p.source,&q.source)||p.core_borrows!=1{return Err(UNKNOWN)}p.core_borrows-=1;Ok(())})?;rows.remove(&h);unsafe{*out=std::ptr::null_mut()};Ok(s)}))
}
pub(super)fn startup_parent_current(h:usize,startup:usize,role:u32)->Result<Option<i32>,i32>{QUERIES.with(|rows|{let mut rows=rows.try_borrow_mut().map_err(|_|UNKNOWN)?;let Some(q)=rows.get_mut(&h)else{return Ok(None)};if !(1..=2).contains(&role)||q.startup!=startup||q.retains!=2||q.startup_roles&(1<<(role-1))==0{return Err(MISMATCH)}Ok(Some(q.current()))})}
pub(super)fn release_startup_child(h:usize,startup:usize,role:u32)->Result<Option<bool>,i32>{QUERIES.with(|rows|{let mut rows=rows.try_borrow_mut().map_err(|_|UNKNOWN)?;let Some(q)=rows.get_mut(&h)else{return Ok(None)};if !(1..=2).contains(&role)||q.startup!=startup||q.retains!=2||q.startup_roles&(1<<(role-1))==0||q.physical_held{return Err(MISMATCH)}q.startup_roles&=!(1<<(role-1));Ok(Some(q.startup_roles==0))})}
#[unsafe(no_mangle)]pub(crate)unsafe extern "C" fn ynx_sdk_prekey_query_startup_borrow_v1(h:*mut c_void,role:u32,out:*mut *mut c_void)->i32{
 if !(1..=2).contains(&role)||out.is_null()||(out as usize)%std::mem::align_of::<*mut c_void>()!=0{return BOUND}
 let Some(output)=region(out.cast(),std::mem::size_of::<*mut c_void>())else{return BOUND};if unsafe{!(*out).is_null()}{return BOUND}
 guard(||QUERIES.with(|all|{let mut all=all.try_borrow_mut().map_err(|_|UNKNOWN)?;let q=all.get_mut(&(h as usize)).ok_or(1)?;
  if !q.output_disjoint(output){return Err(BOUND)}let s=q.current();if s!=OK{return Ok(s)}
  let bit=1u8<<(role-1);if q.retains<2||q.startup_roles&bit!=0{return Err(MISMATCH)}
  STARTUP_EVIDENCE.with(|parents|{let mut parents=parents.try_borrow_mut().map_err(|_|UNKNOWN)?;let p=parents.get_mut(&q.startup).ok_or(UNKNOWN)?;
   if !p.selected||!Rc::ptr_eq(&p.source,&q.source)||p.core_borrows!=1||p.sdk_held!=(q.startup_roles!=0){return Err(MISMATCH)}
   selected_current(p)?;if p.pairs.iter().any(Option::is_none){return Err(1)}
   SERVER_STARTUP_BORROWS.with(|children|{let mut children=children.try_borrow_mut().map_err(|_|UNKNOWN)?;
    if children.len()>=2||children.values().any(|c|c.startup!=q.startup||c.prekey_original!=Some(h as usize)){return Err(MISMATCH)}
    let token=next_prekey_owner_token()?;if children.contains_key(&token){return Err(UNKNOWN)}
    let child=Box::new(ServerStartupBorrow{startup:q.startup,role,first:OK,unknown:false,prekey_original:Some(h as usize)});
    children.insert(token,child);q.startup_roles|=bit;p.sdk_held=true;unsafe{*out=token as *mut c_void};
    if let Err(s)=selected_current(p){let child=children.get_mut(&token).ok_or(UNKNOWN)?;child.first=s;child.unknown=true;return Ok(q.fail(s))}Ok(OK)
   })
  })
 }))
}

#[unsafe(no_mangle)]pub(crate)unsafe extern "C" fn ynx_sdk_prekey_query_registered_match_v1(h:*mut c_void,role:u32,row:NativeOriginalSpan)->i32{
 if !(1..=2).contains(&role){return BOUND}
 guard(||{
  let raw=public_span(row.data,row.size)?;if raw.len()>28+15*(4+65536){return Err(BOUND)}
  QUERIES.with(|all|{let mut all=all.try_borrow_mut().map_err(|_|UNKNOWN)?;let q=all.get_mut(&(h as usize)).ok_or(1)?;let s=q.current();if s!=OK{return Ok(s)}
   STARTUP_EVIDENCE.with(|parents|{let mut parents=parents.try_borrow_mut().map_err(|_|UNKNOWN)?;let p=parents.get_mut(&q.startup).ok_or(UNKNOWN)?;
    if !Rc::ptr_eq(&p.source,&q.source){return Err(MISMATCH)}selected_current(p)?;
    let registered=p.server_registered[(role-1)as usize].as_ref().ok_or(1)?;
    if registered.row.as_ref()!=raw{return Err(MISMATCH)}server_registered_row(raw,role,registered.kinds)?;selected_current(p)
   })?;
   Ok(q.current())
  })
 })
}
#[repr(C)]struct QueryRegisteredDevice{version:u32,size:u32,record:NativeOriginalSpan,scope:NativeOriginalSpan,classic_public:[u8;33],pq_public:[u8;2592]}
#[unsafe(no_mangle)]pub(crate)unsafe extern "C" fn ynx_sdk_prekey_query_device_match_v1(h:*mut c_void,span:NativeOriginalSpan)->i32{
 if span.data.is_null()||span.size!=2672||(span.data as usize)%std::mem::align_of::<QueryRegisteredDevice>()!=0||region(span.data,span.size).is_none(){return BOUND}
 guard(||{
  let r=unsafe{&*span.data.cast::<QueryRegisteredDevice>()};if r.version!=1||r.size!=2672{return Err(BOUND)}
  // All public input bytes are owned copies before any foreign current call.
  let mut total=0;let object=region(span.data,span.size).ok_or(BOUND)?;
  let record=Box::<[u8]>::from(core_origin_span(&r.record,object,524288,&mut total)?);
  let scope=Box::<[u8]>::from(core_origin_span(&r.scope,object,8192,&mut total)?);
  let classic=r.classic_public;let pq=r.pq_public;
  QUERIES.with(|all|{let mut all=all.try_borrow_mut().map_err(|_|UNKNOWN)?;let q=all.get_mut(&(h as usize)).ok_or(1)?;
   let s=q.current();if s!=OK{return Ok(s)}
   match catch_unwind(AssertUnwindSafe(||q.owner.as_ref().ok_or(1)?.match_registered_device(&record,&scope,&classic,&pq).map_err(evidence_status))){Ok(Ok(()))=>{},Ok(Err(s))=>return Ok(q.fail(s)),Err(_)=>return Ok(q.fail(UNKNOWN))};
   Ok(q.current())
  })
 })
}

#[unsafe(no_mangle)]pub(crate)unsafe extern "C" fn ynx_sdk_prekey_query_device_observation_v1(h:*mut c_void,out:*mut ServerDeviceObservation)->i32{
 if out.is_null()||(out as usize)%std::mem::align_of::<ServerDeviceObservation>()!=0{return BOUND}
 let Some(output)=region(out.cast(),std::mem::size_of::<ServerDeviceObservation>())else{return BOUND};
 guard(||QUERIES.with(|all|{let mut all=all.try_borrow_mut().map_err(|_|UNKNOWN)?;let q=all.get_mut(&(h as usize)).ok_or(1)?;
  if !q.output_disjoint(output){return Err(BOUND)}let s=q.current();if s!=OK{return Ok(s)}
  let observed=match catch_unwind(AssertUnwindSafe(||q.owner.as_ref().ok_or(1)?.physical_device_observation().map_err(evidence_status))){Ok(Ok(v))=>v,Ok(Err(s))=>return Ok(q.fail(s)),Err(_)=>return Ok(q.fail(UNKNOWN))};
  let s=q.current();if s!=OK{return Ok(s)}unsafe{out.write(observed)};Ok(OK)
 }))
}
