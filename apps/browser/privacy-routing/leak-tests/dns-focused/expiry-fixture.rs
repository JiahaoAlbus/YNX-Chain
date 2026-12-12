mod expiry_deadline;
use expiry_deadline::{AbsolutePolicyDeadline, DeadlineFailure};
use std::{net::SocketAddr, sync::{Arc, atomic::{AtomicUsize, Ordering}}, time::{Duration, SystemTime, UNIX_EPOCH}};
use serde_json::{Value,json};
use tokio::io::AsyncReadExt;
unsafe extern "C" {fn ynx_fixture_resolver_calls()->u32;}
fn unix_ms()->u128 {SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_millis()}
fn unix_secs()->u64 {SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_secs()}
async fn execute(input:Value)->Value {
    let action=input["action"].as_str().unwrap();
    let endpoint:SocketAddr=input["endpoint"].as_str().unwrap().parse().unwrap();assert!(endpoint.ip().is_loopback());
    let attempts=AtomicUsize::new(0);
    if action=="expired-entry" {
        let deadline=AbsolutePolicyDeadline::from_unix_seconds(unix_secs().saturating_sub(1));
        assert!(matches!(deadline,Err(DeadlineFailure::PolicyExpired)));
        return json!({"attempts":attempts.load(Ordering::Relaxed),"expiredBeforeFactory":true,"resolverCalls":unsafe{ynx_fixture_resolver_calls()}})
    }
    let expiry=unix_secs()+2;
    let deadline=AbsolutePolicyDeadline::from_unix_seconds(expiry).unwrap();
    if action=="pending-first-peer" {
        // Explicit future-only synthetic stall, not a fabricated TCP blackhole/OS capture.
        let first=deadline.run(Duration::from_secs(3),||async {attempts.fetch_add(1,Ordering::Relaxed);tokio::time::sleep(Duration::from_secs(4)).await;}).await;
        assert_eq!(first,Err(DeadlineFailure::PolicyExpired));
        let second=deadline.run(Duration::from_secs(2),||async {attempts.fetch_add(1,Ordering::Relaxed);tokio::net::TcpStream::connect(endpoint).await}).await;
        assert!(matches!(second,Err(DeadlineFailure::PolicyExpired)));
        return json!({"first":"PolicyExpired","second":"PolicyExpired","attempts":attempts.load(Ordering::Relaxed),"secondFactoryInvoked":false,"expiresAt":expiry,"finishedUnixMs":unix_ms(),"resolverCalls":unsafe{ynx_fixture_resolver_calls()}})
    }
    if action=="before-deadline-secondary" {
        let first=deadline.run(Duration::from_secs(1),||async {attempts.fetch_add(1,Ordering::Relaxed);tokio::time::sleep(Duration::from_millis(10)).await;Err::<(),_>("numeric-refusal")}).await;
        assert_eq!(first,Ok(Err("numeric-refusal")));
        let mut second=deadline.run(Duration::from_secs(1),||async {attempts.fetch_add(1,Ordering::Relaxed);tokio::net::TcpStream::connect(endpoint).await}).await.unwrap().unwrap();
        let mut marker=[0;16];deadline.run(Duration::from_secs(1),||second.read_exact(&mut marker)).await.unwrap().unwrap();
        assert_eq!(&marker,b"P05-expiry-live\n");
        return json!({"attempts":attempts.load(Ordering::Relaxed),"secondConnected":true,"expiresAt":expiry,"finishedUnixMs":unix_ms(),"resolverCalls":unsafe{ynx_fixture_resolver_calls()}})
    }
    // Prepared clients are deliberately held until only ~200ms remains. A builder-time TTL
    // default would start a new full timeout here; per-request remaining time must not do that.
    let roots=rustls::RootCertStore::empty();
    let tls=rustls::ClientConfig::builder_with_provider(Arc::new(rustls::crypto::ring::default_provider())).with_safe_default_protocol_versions().unwrap().with_root_certificates(roots).with_no_client_auth();
    let client13=reqwest::Client::builder().use_preconfigured_tls(tls).https_only(true).http1_only().no_proxy().timeout(Duration::from_secs(20)).build().unwrap();
    let client11=reqwest_011::Client::builder().use_rustls_tls().https_only(true).http1_only().no_proxy().timeout(Duration::from_secs(20)).build().unwrap();
    while deadline.remaining().unwrap_or_default()>Duration::from_millis(200) {tokio::time::sleep(Duration::from_millis(10)).await;}
    let start=unix_ms();let remaining=deadline.remaining().unwrap();
    let url=format!("https://{endpoint}/owned-expiry-negative");
    let result = if action=="held-http-013" {
        deadline.run(Duration::from_secs(20),||client13.get(url).timeout(remaining).send()).await.map(|v|v.map(|r|r.status().as_u16()).map_err(|e|e.to_string()))
    } else {
        assert_eq!(action,"held-http-011");
        deadline.run(Duration::from_secs(20),||client11.get(url).timeout(remaining).send()).await.map(|v|v.map(|r|r.status().as_u16()).map_err(|e|e.to_string()))
    };
    assert!(!matches!(result,Ok(Ok(_))));
    assert!(deadline.remaining().is_err());
    let retry=deadline.run(Duration::from_secs(2),||async {attempts.fetch_add(1,Ordering::Relaxed);tokio::net::TcpStream::connect(endpoint).await}).await;
    assert!(matches!(retry,Err(DeadlineFailure::PolicyExpired)));
    json!({"action":action,"result":format!("{result:?}"),"expiresAt":expiry,"startedUnixMs":start,"finishedUnixMs":unix_ms(),"requestBudgetMs":remaining.as_millis(),"lateRetryFactories":attempts.load(Ordering::Relaxed),"normalTLSHandshakeWasIntentionallyStalled":true,"resolverCalls":unsafe{ynx_fixture_resolver_calls()}})
}
fn main(){let input:Value=serde_json::from_slice(&std::fs::read(std::env::args().nth(1).unwrap()).unwrap()).unwrap();let rt=tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();println!("{}",rt.block_on(execute(input)));}
