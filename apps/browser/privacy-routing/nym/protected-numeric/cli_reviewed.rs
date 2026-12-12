use std::{error::Error, path::PathBuf, fs::File, io::Read};
use nym_crypto::{Digest, sha2::Sha256};
use nym_validator_client::reviewed_network::{self, current};
use nym_validator_client::reviewed_policy::Stage;

pub fn install(path:&PathBuf, digest:&str, run_id:&str, stage:Stage)->Result<(),Box<dyn Error+Send+Sync>> {
    use std::os::unix::fs::MetadataExt;
    unsafe extern "C" { fn geteuid()->u32; }
    let before=std::fs::symlink_metadata(path)?;
    if !before.is_file() || before.uid()!=unsafe{geteuid()} || before.nlink()!=1 || before.mode()&0o777!=0o600 || before.len()>65536 {return Err("Unsafe reviewed network file".into())}
    let mut file=File::open(path)?; let actual=file.metadata()?;
    if actual.ino()!=before.ino() || actual.dev()!=before.dev() || actual.uid()!=before.uid() || actual.mode()!=before.mode() || actual.nlink()!=1 {return Err("Changed reviewed network file".into())}
    let mut bytes=Vec::new(); file.by_ref().take(65537).read_to_end(&mut bytes)?;
    let computed=Sha256::digest(&bytes).iter().map(|x|format!("{x:02x}")).collect::<String>();
    if bytes.len()>65536 || digest.len()!=64 || computed!=digest {return Err("Reviewed network SHA mismatch".into())}
    reviewed_network::install(&bytes,run_id,stage)?;
    unsafe extern "C" { fn umask(mask:u32)->u32; }
    // This owned protected child only: every newly provisioned DB/key/config is private.
    unsafe { umask(0o077); }
    Ok(())
}
async fn get(path:&str,page:Option<u64>)->Result<serde_json::Value,Box<dyn Error+Send+Sync>> {
    let mut url=url::Url::parse(&format!("https://validator.nymtech.net/api/{path}"))?;
    if let Some(page)=page {url.query_pairs_mut().append_pair("page",&page.to_string()).append_pair("per_page","250");}
    let client=reviewed_network::direct_http_client(&url)?;
    let mut response=client.get(url).send().await?;
    if response.status().as_u16()!=200 {return Err("Directory HTTPS did not return 200".into())}
    let mut bytes=Vec::new();
    while let Some(chunk)=response.chunk().await? {
        if bytes.len()+chunk.len()>4_194_304 {return Err("Oversized directory page".into())};bytes.extend_from_slice(&chunk);
    }
    Ok(serde_json::from_slice(&bytes)?)
}
async fn pages(path:&str,wrapped:bool)->Result<serde_json::Value,Box<dyn Error+Send+Sync>> {
    let mut first=get(path,Some(0)).await?;
    let first_page=if wrapped {&first["nodes"]} else {&first};
    let total=first_page["pagination"]["total"].as_u64().ok_or("Missing directory total")?;
    if total==0 || total>20000 || first_page["pagination"]["page"]!=0 {return Err("Invalid directory pagination".into())}
    let mut rows=first_page["data"].as_array().ok_or("Missing directory rows")?.clone();
    let metadata=first.get("metadata").cloned();
    for page in 1..=80 {
        if rows.len() as u64==total {break}
        if rows.len() as u64>total {return Err("Directory count overflow".into())}
        let next=get(path,Some(page)).await?;
        if wrapped && next.get("metadata")!=metadata.as_ref() {return Err("Directory changed during pagination".into())}
        let value=if wrapped {&next["nodes"]} else {&next};
        if value["pagination"]["total"].as_u64()!=Some(total) || value["pagination"]["page"].as_u64()!=Some(page) {return Err("Directory page mismatch".into())}
        let additions=value["data"].as_array().ok_or("Missing directory page rows")?;
        if additions.is_empty() {return Err("Incomplete directory".into())}; rows.extend(additions.clone());
    }
    if rows.len() as u64!=total {return Err("Incomplete bounded directory".into())}
    let page=if wrapped {&mut first["nodes"]} else {&mut first};
    page["data"]=serde_json::Value::Array(rows); page["pagination"]["page"]=serde_json::json!(0);
    Ok(first)
}
pub async fn directory()->Result<(),Box<dyn Error+Send+Sync>> {
    if current().is_none_or(|x|x.stage!=Stage::DirectoryBootstrap) {return Err("Directory command requires its protected stage".into())}
    let basic=pages("v2/unstable/nym-nodes/skimmed",true).await?;
    let described=pages("v2/nym-nodes/described",false).await?;
    let epoch=get("v1/epoch/current",None).await?;
    let output=serde_json::to_vec(&serde_json::json!({"schema":"YNX_NYM_DIRECTORY_V1","basic":basic,"described":described,"epoch":epoch}))?;
    if output.len()>16_777_216 {return Err("Oversized directory snapshot".into())}
    use std::io::Write; let mut stdout=std::io::stdout().lock();stdout.write_all(&output)?;stdout.write_all(b"\n")?;Ok(())
}
