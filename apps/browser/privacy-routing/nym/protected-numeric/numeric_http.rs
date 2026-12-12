//! Candidate directory/chain-RPC builder contract. Caller must keep this separate from user
//! target traffic and carry a verified origin/epoch/purpose-bound numeric map.
use std::{sync::{Arc, atomic::{AtomicUsize, Ordering}}, time::Duration};
use reqwest::dns::{Name, Resolve, Resolving};
use crate::reviewed_map::{GatewayBinding, ReviewedGatewayMap};

struct DenyUnmappedDNS(Arc<AtomicUsize>);
impl Resolve for DenyUnmappedDNS {
    fn resolve(&self, _name: Name) -> Resolving {
        self.0.fetch_add(1, Ordering::Relaxed);
        // No fallback, upstream resolver, recursion, raw name logging or network operation.
        Box::pin(async { Err(std::io::Error::new(std::io::ErrorKind::PermissionDenied,
            "Unreviewed control-plane hostname").into()) })
    }
}

pub fn strict_control_plane_client(expected: &GatewayBinding<'_>, reviewed: Option<&ReviewedGatewayMap>,
    tls: rustls::ClientConfig, denied: Arc<AtomicUsize>) -> Result<reqwest::Client, String> {
    let map = reviewed.ok_or("missing-reviewed-control-plane-map")?;
    map.validate_for_scheme(expected, "https")?; // No socket before complete map validation.
    let uri = url::Url::parse(expected.endpoint).map_err(|_| "invalid-origin")?;
    reqwest::Client::builder()
        .use_preconfigured_tls(tls) // Original hostname verification; never danger_accept_*.
        .https_only(true).http1_only().no_proxy()
        .redirect(reqwest::redirect::Policy::none()).retry(reqwest::retry::never())
        .connect_timeout(Duration::from_secs(2)).timeout(Duration::from_secs(3))
        .dns_resolver(Arc::new(DenyUnmappedDNS(denied)))
        .resolve_to_addrs(uri.host_str().ok_or("missing-host")?, &map.peers)
        .build().map_err(|e| format!("closed-client:{e}"))
}
