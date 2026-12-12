//! Candidate typed policy for the original Nym owner to install before any protected network
//! callee. SHA/file/CLI binding is the caller's mandatory boundary; JSON is not an NE grant.
use serde::Deserialize;
use std::net::{IpAddr, SocketAddr};
use crate::reviewed_map::ReviewedGatewayMap;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
pub enum Stage { #[serde(rename="directory-bootstrap")] DirectoryBootstrap, #[serde(rename="route-runtime")] RouteRuntime }
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
pub enum Purpose { #[serde(rename="directoryHTTPS")] DirectoryHTTPS, #[serde(rename="chainRPC")] ChainRPC, #[serde(rename="gatewayWSS")] GatewayWSS }
#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Endpoint {
    pub purpose: Purpose, pub scheme: String, pub host: String, pub port: u16, pub addresses: Vec<IpAddr>,
}
#[derive(Debug, Deserialize)]
#[serde(rename_all="camelCase", deny_unknown_fields)]
struct Input {
    schema: String, #[serde(rename="runID")] run_id: String, stage: Stage, issued_at: u64, expires_at: u64,
    directory_epoch: Option<u64>, #[serde(rename="directorySHA256")] directory_sha256: Option<[String;3]>,
    entry_identity: Option<String>, #[serde(rename="networkDefaultsSHA256")] network_defaults_sha256: Option<String>, endpoints: Vec<Endpoint>,
}
pub struct ExpectedPolicy<'a> {
    pub run_id: &'a str, pub stage: Stage, pub now_unix: u64, pub valid_until_unix: u64,
    pub epoch: Option<u64>, pub directory_sha256: Option<&'a [String;3]>,
    pub entry_identity: Option<&'a str>, pub network_defaults_sha256: Option<&'a str>,
}
pub struct InstalledPolicy { input: Input }
fn digest(value:&str)->bool {value.len()==64 && value.bytes().all(|x|x.is_ascii_digit() || (b'a'..=b'f').contains(&x))}
impl InstalledPolicy {
    pub fn install(bytes:&[u8], expected:&ExpectedPolicy<'_>)->Result<Self,String> {
        if bytes.len()>65536 {return Err("oversized-reviewed-policy".into())}
        let input:Input=serde_json::from_slice(bytes).map_err(|_|"malformed-reviewed-policy")?;
        if input.schema!="YNX_NYM_REVIEWED_NETWORK_V1" || input.run_id!=expected.run_id || input.run_id.is_empty()
            || input.run_id.len()>80 || input.stage!=expected.stage || input.issued_at>expected.now_unix+5
            || expected.now_unix.saturating_sub(input.issued_at)>120 || input.expires_at<=expected.now_unix
            || input.expires_at>expected.valid_until_unix || input.endpoints.is_empty() || input.endpoints.len()>128
        {return Err("stale-or-mismatched-reviewed-policy".into())}
        match input.stage {
            Stage::DirectoryBootstrap=>{
                if input.expires_at.saturating_sub(input.issued_at)>120 || input.network_defaults_sha256.as_deref()!=expected.network_defaults_sha256
                    || !input.network_defaults_sha256.as_deref().is_some_and(digest)
                    || input.endpoints.iter().any(|x|x.purpose==Purpose::GatewayWSS)
                {return Err("invalid-directory-bootstrap-policy".into())}
            },
            Stage::RouteRuntime=>{
                if input.directory_epoch.is_none() || expected.epoch.is_none() || input.directory_epoch!=expected.epoch || input.directory_sha256.as_ref()!=expected.directory_sha256
                    || input.entry_identity.as_deref()!=expected.entry_identity || input.entry_identity.as_deref().is_none_or(str::is_empty)
                    || input.directory_sha256.as_ref().is_none_or(|x| !x.iter().all(|h|digest(h)))
                {return Err("invalid-current-directory-binding".into())}
            },
        }
        for (index, endpoint) in input.endpoints.iter().enumerate() {
            let scheme=if endpoint.purpose==Purpose::GatewayWSS {"wss"}else{"https"};
            let uri=url::Url::parse(&format!("{scheme}://{}:{}/",endpoint.host,endpoint.port)).map_err(|_|"invalid-reviewed-origin")?;
            if endpoint.scheme!=scheme || endpoint.port==0 || endpoint.host.len()>253 || !endpoint.host.is_ascii()
                || endpoint.host!=endpoint.host.to_ascii_lowercase() || uri.host_str()!=Some(endpoint.host.as_str())
                || uri.username()!="" || uri.password().is_some() || endpoint.host.parse::<IpAddr>().is_ok()
                || endpoint.addresses.is_empty() || endpoint.addresses.len()>8
                || endpoint.addresses.iter().any(|x|x.is_unspecified() || x.is_multicast())
                || input.endpoints[..index].iter().any(|old|old.host==endpoint.host && (old.addresses!=endpoint.addresses || (old.purpose==endpoint.purpose && old.port==endpoint.port)))
            {return Err("ambiguous-or-unreviewed-numeric-origin".into())}
        }
        Ok(Self{input})
    }
    pub fn map(&self, endpoint:&str, purpose:Purpose, gateway_identity:&str, now:u64)->Result<ReviewedGatewayMap,String> {
        if now>=self.input.expires_at {return Err("reviewed-policy-expired".into())}
        let uri=url::Url::parse(endpoint).map_err(|_|"invalid-request-origin")?;
        if !uri.username().is_empty() || uri.password().is_some() || uri.query().is_some() || uri.fragment().is_some()
            || (purpose==Purpose::GatewayWSS && self.input.entry_identity.as_deref()!=Some(gateway_identity))
        {return Err("request-not-in-reviewed-scope".into())}
        let entry=self.input.endpoints.iter().find(|x|x.purpose==purpose && x.scheme==uri.scheme() && Some(x.host.as_str())==uri.host_str() && Some(x.port)==uri.port_or_known_default()).ok_or("missing-reviewed-origin")?;
        Ok(ReviewedGatewayMap{endpoint:endpoint.into(),gateway_identity:gateway_identity.into(),run_id:self.input.run_id.clone(),epoch:self.input.directory_epoch.unwrap_or(0),directory_sha256:self.input.directory_sha256.clone().unwrap_or_default(),valid_until_unix:self.input.expires_at,peers:entry.addresses.iter().map(|ip|SocketAddr::new(*ip,entry.port)).collect()})
    }
}
