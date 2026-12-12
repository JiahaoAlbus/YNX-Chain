//! Delta against actual successor libraries; never public network or a vendor run.
use nym_http_api_client::{reviewed_network as network,reviewed_policy::Stage,reqwest::Url};
use std::time::Duration;
fn main(){let rt=tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();rt.block_on(async{
 let now=network::now();let value=serde_json::json!({"schema":"YNX_NYM_REVIEWED_NETWORK_V1","runID":"expiry-actual-callee","stage":"directory-bootstrap","issuedAt":now,"expiresAt":now+3,"networkDefaultsSHA256":network::NETWORK_DEFAULTS_SHA256,"endpoints":[
 {"purpose":"directoryHTTPS","scheme":"https","host":"validator.nymtech.net","port":443,"addresses":["92.39.63.14"]},
 {"purpose":"chainRPC","scheme":"https","host":"rpc.nymtech.net","port":443,"addresses":["194.182.169.49","91.92.200.116","2a04:c43:e00:6f28:400:d8ff:fe00:1483","2a04:c46:e00:6f28:4b3:68ff:fe00:460"]}]});
 network::install(&serde_json::to_vec(&value).unwrap(),"expiry-actual-callee",Stage::DirectoryBootstrap).unwrap();let mut checks=0;
 let policy=network::current().unwrap();let http=network::direct_http_client(&Url::parse("https://validator.nymtech.net/api/").unwrap()).unwrap();
 let rpc=nym_validator_client::rpc::http_client("https://rpc.nymtech.net/").unwrap();
 let mut req=http.get("https://validator.nymtech.net/api/v1/epoch/current").build().unwrap();network::clamp_request(&mut req).unwrap();assert!(req.timeout().unwrap().as_secs()<4);checks+=1;
 let remaining=policy.deadline.remaining().unwrap();tokio::time::sleep(remaining+Duration::from_millis(5)).await;
 assert!(policy.deadline.remaining().is_err());checks+=1;
 let mut factories=0;let result=policy.deadline.run(Duration::from_secs(20),||{factories+=1;async{7}}).await;assert!(result.is_err()&&factories==0);checks+=1;
 let mut late=http.get("https://validator.nymtech.net/api/").build().unwrap();assert!(network::clamp_request(&mut late).is_err());checks+=1;
 use nym_validator_client::nyxd::TendermintRpcClient;
 let started=std::time::Instant::now();assert!(rpc.status().await.is_err());assert!(started.elapsed()<Duration::from_millis(100));checks+=1;
 assert!(nym_validator_client::rpc::http_client("https://rpc.nymtech.net/").is_err());checks+=1;
 assert!(network::direct_http_client(&Url::parse("https://validator.nymtech.net/api/").unwrap()).is_err());checks+=1;
 println!("actual-expiry checks={checks} late_factory_calls={factories} public_network=NOT_RUN vendor=NOT_RUN keys=NOT_CREATED");
});}
