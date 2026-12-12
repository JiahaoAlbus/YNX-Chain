//! Shared pure typed numeric endpoint map. No Tokio/WebSocket dependency.
use std::net::SocketAddr;
use url::Url;

#[derive(Clone, Debug)]
pub struct ReviewedGatewayMap {
    pub endpoint: String,
    pub gateway_identity: String,
    pub run_id: String,
    pub epoch: u64,
    pub directory_sha256: [String; 3],
    pub valid_until_unix: u64,
    pub peers: Vec<SocketAddr>,
}
pub struct GatewayBinding<'a> {
    pub endpoint: &'a str,
    pub gateway_identity: &'a str,
    pub run_id: &'a str,
    pub epoch: u64,
    pub directory_sha256: &'a [String; 3],
    pub now_unix: u64,
}
impl ReviewedGatewayMap {
    pub fn validate(&self, expected: &GatewayBinding<'_>) -> Result<(), String> {
        self.validate_for_scheme(expected, "wss")
    }
    pub(crate) fn validate_for_scheme(&self, expected: &GatewayBinding<'_>, scheme: &str) -> Result<(), String> {
        let uri = Url::parse(expected.endpoint).map_err(|_| "invalid-endpoint")?;
        if uri.scheme() != scheme || uri.host_str().is_none() || !uri.username().is_empty()
            || uri.password().is_some() || uri.fragment().is_some() || uri.query().is_some()
            || self.endpoint != expected.endpoint || self.gateway_identity != expected.gateway_identity
            || self.run_id != expected.run_id || self.epoch != expected.epoch
            || &self.directory_sha256 != expected.directory_sha256
            || expected.now_unix >= self.valid_until_unix
            || self.peers.is_empty() || self.peers.len() > 8
            || self.peers.iter().any(|peer| peer.port() != uri.port_or_known_default().unwrap_or(443)
                || peer.ip().is_unspecified() || peer.ip().is_multicast())
        { return Err("unreviewed-or-expired-gateway-map".into()); }
        Ok(())
    }
}

