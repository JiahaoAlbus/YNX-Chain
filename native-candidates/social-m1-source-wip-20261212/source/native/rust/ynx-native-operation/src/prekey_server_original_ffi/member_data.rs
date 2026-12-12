//! Pure bounded candidate DATA decoder, used on original MAC-verified rows.
//! Never installs a namespace member, refreshes Source or claims peer OTKs.
use super::*;
use base64::{Engine as _,engine::general_purpose::URL_SAFE_NO_PAD as B64};
#[repr(C)]pub(super)struct MemberData{
 pub(super)version:u32,pub(super)size:u32,pub(super)actor_size:u32,pub(super)device_size:u32,pub(super)actor:[u8;128],pub(super)device:[u8;128],
 pub(super)classic:[u8;33],pub(super)pq:[u8;2592],pub(super)bundle_digest:[u8;32],pub(super)padding:[u8;3],
}
const _:()=assert!(std::mem::size_of::<MemberData>()==2932);
unsafe fn write_stop(out:*mut MemberData){unsafe{out.write(MemberData{version:1,size:2932,actor_size:0,device_size:0,actor:[0;128],device:[0;128],classic:[0;33],pq:[0;2592],bundle_digest:[0;32],padding:[1,0,0]})}}
#[unsafe(no_mangle)]pub(crate)unsafe extern "C" fn ynx_sdk_prekey_member_candidate_data_v1(h:*mut c_void,raw:NativeOriginalSpan,out:*mut MemberData)->i32{
 if out.is_null()||(out as usize)%std::mem::align_of::<MemberData>()!=0||raw.size==0||raw.size>524288{return BOUND}let Some(output)=region(out.cast(),2932)else{return BOUND};
 guard(||{let input=region(raw.data,raw.size).ok_or(BOUND)?;if !disjoint(input,output){return Err(BOUND)}let copied=public_span(raw.data,raw.size)?;
  ORIGINALS.with(|rows|{let rows=rows.try_borrow().map_err(|_|UNKNOWN)?;let q=rows.get(&(h as usize)).ok_or(1)?;if !q.output_disjoint(output){return Err(BOUND)}if q.first!=OK{unsafe{write_stop(out)};return Err(q.first)}
   let mut must_stop=false;
   let result=(||{
    let d=q.owner.as_ref().ok_or(1)?.member_selection_data(&copied,&mut must_stop).map_err(evidence_status)?;
    if d.actor.is_empty()||d.actor.len()>128||d.device.is_empty()||d.device.len()>128{return Err(BOUND)}
    let classic=B64.decode(&d.classic).map_err(|_|MISMATCH)?;let pq=B64.decode(&d.pq).map_err(|_|MISMATCH)?;
    if classic.len()!=33||pq.len()!=2592||B64.encode(&classic)!=d.classic||B64.encode(&pq)!=d.pq{return Err(MISMATCH)}
    let mut data=MemberData{version:1,size:2932,actor_size:d.actor.len()as u32,device_size:d.device.len()as u32,actor:[0;128],device:[0;128],classic:[0;33],pq:[0;2592],bundle_digest:d.bundle_digest,padding:[0;3]};data.actor[..d.actor.len()].copy_from_slice(d.actor.as_bytes());data.device[..d.device.len()].copy_from_slice(d.device.as_bytes());data.classic.copy_from_slice(&classic);data.pq.copy_from_slice(&pq);
    // A pure final local fence, never the Source callback under C's fence.
    q.owner.as_ref().ok_or(1)?.local_current().map_err(evidence_status)?;Ok(data)
   })();
   match result{
    Ok(data)=>{unsafe{out.write(data)};Ok(OK)}
    Err(status)=>{
     // Partial failure fact only. The C selection owner must adopt it before
     // interpreting status; it may never use it as member data or a grant.
     if must_stop{unsafe{write_stop(out)}}
     Err(status)
    }
   }
  })
 })
}
