mod reviewed_map;
mod numeric_gateway;
mod numeric_http;
mod reviewed_policy;
use futures_util::StreamExt;
use numeric_gateway::{GatewayBinding, ReviewedGatewayMap, connect_reviewed_gateway};
use serde_json::Value;
use std::{net::SocketAddr, sync::{Arc, atomic::{AtomicUsize, Ordering}}};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
unsafe extern "C" {
    fn ynx_fixture_resolver_calls() -> u32;
    fn ynx_fixture_resolver_negative_control() -> i32;
}
fn config(ca: Option<&str>) -> Arc<rustls::ClientConfig> {
    let mut roots = rustls::RootCertStore::empty();
    if let Some(path) = ca { roots.add(rustls::pki_types::CertificateDer::from(std::fs::read(path).unwrap())).unwrap(); }
    Arc::new(rustls::ClientConfig::builder_with_provider(Arc::new(rustls::crypto::ring::default_provider()))
        .with_safe_default_protocol_versions().unwrap().with_root_certificates(roots).with_no_client_auth())
}
async fn run(value: Value) -> Value {
    let action = value["action"].as_str().unwrap();
    if action == "policy-tests" {
        use reviewed_policy::{ExpectedPolicy, InstalledPolicy, Purpose, Stage};
        let hashes=["a".repeat(64),"b".repeat(64),"c".repeat(64)];
        let expectation=ExpectedPolicy{run_id:"fixture-policy",stage:Stage::RouteRuntime,now_unix:1000,valid_until_unix:4000,epoch:Some(42),directory_sha256:Some(&hashes),entry_identity:Some("synthetic-gateway"),network_defaults_sha256:None};
        let policy=serde_json::json!({"schema":"YNX_NYM_REVIEWED_NETWORK_V1","runID":"fixture-policy","stage":"route-runtime","issuedAt":990,"expiresAt":3600,"directoryEpoch":42,"directorySHA256":hashes,"entryIdentity":"synthetic-gateway","endpoints":[{"purpose":"gatewayWSS","scheme":"wss","host":"gateway.leak.test","port":9001,"addresses":["127.0.0.1","::1"]}]});
        let bytes=serde_json::to_vec(&policy).unwrap();let installed=InstalledPolicy::install(&bytes,&expectation).unwrap();
        assert_eq!(installed.map("wss://gateway.leak.test:9001/",Purpose::GatewayWSS,"synthetic-gateway",1300).unwrap().peers.len(),2); // Initial freshness does not kill a live route after two minutes.
        assert!(installed.map("wss://gateway.leak.test:9001/",Purpose::GatewayWSS,"synthetic-gateway",3600).is_err());
        assert!(installed.map("wss://user.leak.test:9001/",Purpose::GatewayWSS,"synthetic-gateway",1000).is_err());
        assert!(installed.map("wss://gateway.leak.test:9001/",Purpose::GatewayWSS,"other-gateway",1000).is_err());
        let mut checks=vec!["typed-route-install","initial-freshness-not-runtime-two-minute-cap","expiry-reject","user-domain-not-bootstrap-map","entry-identity-mismatch"];
        for (key,invalid) in [("issuedAt",serde_json::json!(800)),("issuedAt",serde_json::json!(1006)),("expiresAt",serde_json::json!(4001)),("directoryEpoch",serde_json::json!(41)),("entryIdentity",serde_json::json!("other")),("unknownField",serde_json::json!(true))] {
            let mut changed=policy.clone();changed[key]=invalid;assert!(InstalledPolicy::install(&serde_json::to_vec(&changed).unwrap(),&expectation).is_err());checks.push("invalid-field-rejected");
        }
        let duplicate=String::from_utf8(bytes.clone()).unwrap().replacen("\"runID\":", "\"runID\":\"duplicate\",\"runID\":",1);
        assert!(InstalledPolicy::install(duplicate.as_bytes(),&expectation).is_err());checks.push("duplicate-json-field-rejected");
        let mut boot=policy.clone();boot["stage"]=serde_json::json!("directory-bootstrap");boot["issuedAt"]=serde_json::json!(990);boot["expiresAt"]=serde_json::json!(1100);boot["networkDefaultsSHA256"]=serde_json::json!("d".repeat(64));boot["endpoints"][0]["purpose"]=serde_json::json!("directoryHTTPS");boot["endpoints"][0]["scheme"]=serde_json::json!("https");
        let defaults="d".repeat(64);let boot_expected=ExpectedPolicy{run_id:"fixture-policy",stage:Stage::DirectoryBootstrap,now_unix:1000,valid_until_unix:1120,epoch:None,directory_sha256:None,entry_identity:None,network_defaults_sha256:Some(&defaults)};
        InstalledPolicy::install(&serde_json::to_vec(&boot).unwrap(),&boot_expected).unwrap();checks.push("independent-directory-bootstrap-stage");
        boot["endpoints"][0]["purpose"]=serde_json::json!("gatewayWSS");boot["endpoints"][0]["scheme"]=serde_json::json!("wss");assert!(InstalledPolicy::install(&serde_json::to_vec(&boot).unwrap(),&boot_expected).is_err());checks.push("directory-stage-cannot-authorize-gateway");
        return serde_json::json!({"checks":checks,"resolverCalls":unsafe{ynx_fixture_resolver_calls()}});
    }
    if action == "resolver-negative" {
        // Actual Tokio HOSTNAME path must hit this executable's tripwire, without real DNS.
        let e = tokio::net::TcpStream::connect("only-own-resolver-negative.leak.test:443").await.unwrap_err();
        return serde_json::json!({"expectedFailure":e.to_string(),"resolverCalls":unsafe{ynx_fixture_resolver_calls()},"socketAttempts":0});
    }
    if action == "user-domain" {
        let proxy: SocketAddr = value["proxy"].as_str().unwrap().parse().unwrap();
        assert!(proxy.ip().is_loopback());
        let target = value["target"].as_str().unwrap();
        assert!(target.ends_with(".user.leak.test") && target.is_ascii() && target.len() < 255);
        let mut socket = tokio::net::TcpStream::connect(proxy).await.unwrap();
        socket.write_all(&[5,1,0]).await.unwrap(); let mut answer=[0;2];socket.read_exact(&mut answer).await.unwrap();assert_eq!(answer,[5,0]);
        let mut request=vec![5,1,0,3,target.len() as u8];request.extend_from_slice(target.as_bytes());request.extend_from_slice(&443u16.to_be_bytes());
        socket.write_all(&request).await.unwrap();let mut failure=[0;10];socket.read_exact(&mut failure).await.unwrap();
        return serde_json::json!({"atyp":3,"socksReply":failure[1],"resolverCalls":unsafe{ynx_fixture_resolver_calls()},"bootstrapMapConsulted":false});
    }
    let hashes: [String;3] = ["a".repeat(64),"b".repeat(64),"c".repeat(64)];
    let endpoint = value["endpoint"].as_str().unwrap();
    let binding = GatewayBinding {endpoint,gateway_identity:"synthetic-gateway-identity",run_id:"synthetic-owned-run",epoch:42,directory_sha256:&hashes,now_unix:100};
    let peers:Vec<SocketAddr> = value["peers"].as_array().unwrap().iter().map(|x| x.as_str().unwrap().parse().unwrap()).collect();
    // This executable can never be used to probe a real public endpoint.
    assert!(peers.iter().all(|x|x.ip().is_loopback()));
    let mut map = ReviewedGatewayMap{endpoint:endpoint.into(),gateway_identity:binding.gateway_identity.into(),run_id:binding.run_id.into(),epoch:42,directory_sha256:hashes.clone(),valid_until_unix:200,peers};
    match action {
        "expired"=>map.valid_until_unix=100,
        "wrong-epoch"=>map.epoch=41,
        "wrong-digest"=>map.directory_sha256[0]="d".repeat(64),
        "wrong-identity"=>map.gateway_identity="another-entry".into(),
        "wrong-endpoint"=>map.endpoint="wss://different.leak.test/".into(),
        _=>{},
    }
    let attempts = AtomicUsize::new(0);
    if action.starts_with("http-") {
        let denied=Arc::new(AtomicUsize::new(0));
        let client=numeric_http::strict_control_plane_client(&binding, if action=="http-missing-map" {None}else{Some(&map)}, (*config(value["caDER"].as_str())).clone(),denied.clone());
        let result=match client {
            Ok(client)=>match client.get(value["requestEndpoint"].as_str().unwrap_or(endpoint)).send().await {
                Ok(response)=>{let status=response.status().as_u16();let body=response.text().await.unwrap();serde_json::json!({"status":status,"body":body})},
                Err(e)=>serde_json::json!({"error":format!("{e:?}")}),
            },
            Err(e)=>serde_json::json!({"error":e}),
        };
        return serde_json::json!({"result":result,"deniedUnmappedDNS":denied.load(Ordering::Relaxed),"resolverCalls":unsafe{ynx_fixture_resolver_calls()}});
    }
    let result=connect_reviewed_gateway(&binding, if action=="missing-map" {None}else{Some(&map)},config(value["caDER"].as_str()), |_| {attempts.fetch_add(1,Ordering::Relaxed);}).await;
    let result=match result {
        Ok(mut stream)=>{
            let message=tokio::time::timeout(std::time::Duration::from_secs(2),stream.next()).await.unwrap().unwrap().unwrap();
            serde_json::json!({"connected":true,"message":message.into_text().unwrap().as_str()})
        },
        Err(error)=>serde_json::json!({"connected":false,"error":error}),
    };
    serde_json::json!({"result":result,"resolverCalls":unsafe{ynx_fixture_resolver_calls()},"socketAttempts":attempts.load(Ordering::Relaxed)})
}
fn main() {
    if std::env::args().nth(1).as_deref()==Some("--tripwire-self-check") {
        assert_ne!(unsafe{ynx_fixture_resolver_negative_control()},0);
        println!("{}",unsafe{ynx_fixture_resolver_calls()});return;
    }
    let path=std::env::args().nth(1).expect("Owned fixture input file required");
    let value:Value=serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
    let runtime=tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
    println!("{}",runtime.block_on(run(value)));
}
