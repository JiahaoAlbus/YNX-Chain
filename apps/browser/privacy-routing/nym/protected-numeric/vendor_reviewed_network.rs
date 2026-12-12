//! YNX protected control-plane policy. Numeric maps never authorize user-target DNS.
//! Installation is once-only and is mandatory before the protected CLI dispatches any client.
use std::{net::SocketAddr, sync::{Arc, OnceLock}, time::{Duration, SystemTime, UNIX_EPOCH}};
use reqwest::dns::{Addrs, Name, Resolve, Resolving};
use crate::reviewed_policy::{ExpectedPolicy, InstalledPolicy, Purpose, Stage};
use crate::reviewed_map::{GatewayBinding, ReviewedGatewayMap};

pub const NETWORK_DEFAULTS_SHA256: &str = "596d541b58fdfe26082f858437165969a3933316482c279efbd21f5494b55a7b";
pub struct Context {
    policy: InstalledPolicy, pub deadline: crate::expiry_deadline::AbsolutePolicyDeadline, pub run_id: String, pub stage: Stage, pub epoch: u64,
    pub hashes: [String;3], pub entry_identity: String, pub expires_at: u64,
    http: Vec<(String, u16, Vec<SocketAddr>)>,
}
static INSTALLED: OnceLock<Context> = OnceLock::new();
pub fn now() -> u64 { SystemTime::now().duration_since(UNIX_EPOCH).map(|x|x.as_secs()).unwrap_or(u64::MAX) }
pub fn current() -> Option<&'static Context> { INSTALLED.get() }
pub fn active() -> bool { current().is_some() }
fn invalid(s: &str) -> String { format!("YNX reviewed network: {s}") }
fn public(ip: std::net::IpAddr) -> bool {
    match ip { std::net::IpAddr::V4(x) => !x.is_private() && !x.is_loopback() && !x.is_link_local() && !x.is_unspecified() && !x.is_multicast() && x.octets()[0] != 0,
      std::net::IpAddr::V6(x) => (x.segments()[0] & 0xe000) == 0x2000 }
}
pub fn install(bytes: &[u8], expected_run: &str, stage: Stage) -> Result<(), String> {
    if bytes.len()>65536 || active() { return Err(invalid("oversize or repeated install")) }
    let value: serde_json::Value = serde_json::from_slice(bytes).map_err(|_|invalid("malformed JSON"))?;
    let expiry = value["expiresAt"].as_u64().ok_or_else(||invalid("expiry"))?;
    let epoch = value["directoryEpoch"].as_u64();
    let hashes: Option<[String;3]> = value.get("directorySHA256").map(|v|serde_json::from_value(v.clone())).transpose().map_err(|_|invalid("directory hashes"))?;
    let identity = value["entryIdentity"].as_str().map(str::to_owned);
    let clock = now();
    if expiry > clock.saturating_add(86400) { return Err(invalid("unbounded expiry")) }
    let policy = InstalledPolicy::install(bytes, &ExpectedPolicy { run_id: expected_run, stage, now_unix:clock,
        valid_until_unix: if stage==Stage::DirectoryBootstrap {clock.saturating_add(120)} else {expiry},
        epoch, directory_sha256:hashes.as_ref(), entry_identity:identity.as_deref(),
        network_defaults_sha256:Some(NETWORK_DEFAULTS_SHA256) })?;
    let rows = value["endpoints"].as_array().ok_or_else(||invalid("endpoints"))?;
    let mut http = Vec::new(); let mut gateway_count=0;
    for row in rows {
        let host=row["host"].as_str().ok_or_else(||invalid("host"))?;
        let port=u16::try_from(row["port"].as_u64().ok_or_else(||invalid("port"))?).map_err(|_|invalid("port"))?;
        let ips:Vec<std::net::IpAddr> = serde_json::from_value(row["addresses"].clone()).map_err(|_|invalid("addresses"))?;
        if ips.iter().any(|x|!public(*x)) {return Err(invalid("non-public peer"))}
        match row["purpose"].as_str() {
            Some("directoryHTTPS") | Some("chainRPC") => {
                // These numeric roots are from the pinned official mainnet source; normal CA,
                // SNI and hostname verification remain mandatory. No fronting/mirror learning.
                let allowed:Vec<std::net::IpAddr> = match host {
                    "validator.nymtech.net" if row["purpose"]=="directoryHTTPS" => vec!["92.39.63.14".parse().unwrap()],
                    "rpc.nymtech.net" if row["purpose"]=="chainRPC" => ["194.182.169.49","91.92.200.116","2a04:c43:e00:6f28:400:d8ff:fe00:1483","2a04:c46:e00:6f28:4b3:68ff:fe00:460"].iter().map(|x|x.parse().unwrap()).collect(),
                    _ => return Err(invalid("unreviewed infrastructure origin")),
                };
                if port!=443 || ips!=allowed {return Err(invalid("infrastructure map differs from fixed source"))}
                http.push((host.to_owned(),port,ips.iter().map(|x|SocketAddr::new(*x,port)).collect()));
            }
            Some("gatewayWSS") if stage==Stage::RouteRuntime => { gateway_count+=1; },
            _ => return Err(invalid("purpose")),
        }
    }
    if (stage==Stage::RouteRuntime && gateway_count!=1) || http.len()!=2 {return Err(invalid("incomplete control plane"))}
    let context=Context {deadline:crate::expiry_deadline::AbsolutePolicyDeadline::from_unix_seconds(expiry).map_err(|_|invalid("expired install"))?,policy,run_id:expected_run.into(),stage,epoch:epoch.unwrap_or(0),hashes:hashes.unwrap_or_default(),entry_identity:identity.unwrap_or_default(),expires_at:expiry,http};
    INSTALLED.set(context).map_err(|_|invalid("repeated install"))
}
impl Context {
    pub fn binding<'a>(&'a self, endpoint:&'a str, identity:&'a str) -> GatewayBinding<'a> {
        GatewayBinding {endpoint,gateway_identity:identity,run_id:&self.run_id,epoch:self.epoch,directory_sha256:&self.hashes,now_unix:now()}
    }
    pub fn gateway(&self, endpoint:&str, actual_identity:&str)->Result<ReviewedGatewayMap,String> {
        if self.stage!=Stage::RouteRuntime {return Err(invalid("gateway in directory stage"))}
        self.policy.map(endpoint,Purpose::GatewayWSS,actual_identity,now())
    }
}
pub fn http_map(url:&url::Url)->Result<Option<ReviewedGatewayMap>,String> {
    let Some(ctx)=current() else {return Ok(None)};
    if url.scheme()!="https" || !url.username().is_empty() || url.password().is_some() || url.fragment().is_some() {return Err(invalid("HTTP origin"))}
    let mut clean=url.clone(); clean.set_query(None);
    ctx.policy.map(clean.as_str(),Purpose::DirectoryHTTPS,"",now())
        .or_else(|_|ctx.policy.map(clean.as_str(),Purpose::ChainRPC,"",now())).map(Some)
}
pub fn guard_http(url:&url::Url)->Result<(),String> { http_map(url).map(|_|()) }
struct RejectUnknown;
impl Resolve for RejectUnknown {
    fn resolve(&self,name:Name)->Resolving {
        let url=url::Url::parse(&format!("https://{}/",name.as_str()));
        Box::pin(async move {
            let peers=url.ok().and_then(|url|http_map(&url).ok().flatten()).map(|map|map.peers);
            match peers {Some(peers)=>Ok(Box::new(peers.into_iter()) as Addrs),None=>Err(std::io::Error::new(std::io::ErrorKind::PermissionDenied,"Unreviewed or expired control-plane DNS").into())}
        })
    }
}
pub fn closed_builder(mut builder:reqwest::ClientBuilder)->reqwest::ClientBuilder {
    let Some(ctx)=current() else {return builder};
    builder=builder.use_preconfigured_tls((*crate::tls::rustls_client_config()).clone())
        .https_only(true).http1_only().no_proxy().redirect(reqwest::redirect::Policy::none())
        .retry(reqwest::retry::never()).connect_timeout(remaining_budget(Duration::from_secs(8)).unwrap_or(Duration::from_nanos(1))).timeout(remaining_budget(Duration::from_secs(20)).unwrap_or(Duration::from_nanos(1)))
        .pool_max_idle_per_host(0).dns_resolver(Arc::new(RejectUnknown));
    let _ = ctx;
    builder
}
pub fn direct_http_client(url:&url::Url)->Result<reqwest::Client,String> {
    guard_http(url)?; closed_builder(reqwest::Client::builder()).build().map_err(|_|invalid("HTTP client build"))
}

/// Exact wall-clock remainder, not an integer second snapshot. No caller can renew it.
pub fn remaining_budget(maximum: Duration)->Result<Duration,String> {
    let Some(context)=current() else {return Ok(maximum)};
    let remaining=context.deadline.remaining().map_err(|_|invalid("policy expired"))?;
    if remaining.is_zero() {return Err(invalid("policy expired"))} Ok(remaining.min(maximum))
}
/// Reqwest's request timeout includes response body consumption, even with a held client.
pub fn clamp_request(request:&mut reqwest::Request)->Result<(),String> {
    if !active() {return Ok(())}
    let budget=remaining_budget(Duration::from_secs(20))?;
    let existing=request.timeout().copied().unwrap_or(budget);
    *request.timeout_mut()=Some(existing.min(budget));Ok(())
}
