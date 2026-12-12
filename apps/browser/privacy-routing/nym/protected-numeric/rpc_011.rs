//! Tendermint's distinct locked reqwest0.11 transport needs its own typed resolver.
use std::{sync::Arc,time::Duration};
struct RejectUnknown;
impl reqwest_011::dns::Resolve for RejectUnknown {
    fn resolve(&self,name:hyper_014::client::connect::dns::Name)->reqwest_011::dns::Resolving {
        let url=url::Url::parse(&format!("https://{}/",name.as_str()));
        Box::pin(async move {
            let peers=url.ok().and_then(|url|nym_http_api_client::reviewed_network::http_map(&url).ok().flatten()).map(|x|x.peers);
            match peers {Some(peers)=>Ok(Box::new(peers.into_iter()) as reqwest_011::dns::Addrs),None=>Err(std::io::Error::new(std::io::ErrorKind::PermissionDenied,"Unreviewed or expired RPC DNS").into())}
        })
    }
}
pub fn client(url:&url::Url)->Result<reqwest_011::Client,String> {
    let _map=nym_http_api_client::reviewed_network::http_map(url)?.ok_or("Missing protected RPC map")?;
    if url.host_str()!=Some("rpc.nymtech.net") {return Err("Protected RPC origin mismatch".into())}
    reqwest_011::Client::builder().use_rustls_tls().https_only(true).http1_only().no_proxy()
        .redirect(reqwest_011::redirect::Policy::none()).connect_timeout(Duration::from_secs(8)).timeout(Duration::from_secs(20))
        .pool_max_idle_per_host(0).dns_resolver(Arc::new(RejectUnknown))
        .build().map_err(|_|"Protected RPC client build failed".into())
}
