//! Offline integration of the newly built library callees, never a vendor run/init.
use nym_http_api_client::{reviewed_network as network, reviewed_policy::Stage};
use nym_http_api_client::reqwest::Url;
fn main() {
    let now=network::now();
    let runtime=tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
    runtime.block_on(async {
        let policy=serde_json::json!({"schema":"YNX_NYM_REVIEWED_NETWORK_V1","runID":"offline-source-callee","stage":"directory-bootstrap","issuedAt":now,"expiresAt":now+110,
          "networkDefaultsSHA256":network::NETWORK_DEFAULTS_SHA256,"endpoints":[
          {"purpose":"directoryHTTPS","scheme":"https","host":"validator.nymtech.net","port":443,"addresses":["92.39.63.14"]},
          {"purpose":"chainRPC","scheme":"https","host":"rpc.nymtech.net","port":443,"addresses":["194.182.169.49","91.92.200.116","2a04:c43:e00:6f28:400:d8ff:fe00:1483","2a04:c46:e00:6f28:4b3:68ff:fe00:460"]}]});
        let bytes=serde_json::to_vec(&policy).unwrap();let mut checks=0;
        assert!(network::install(&bytes,"wrong-operation",Stage::DirectoryBootstrap).is_err());checks+=1;
        let mut forged=policy.clone();forged["endpoints"][0]["addresses"]=serde_json::json!(["8.8.8.8"]);
        assert!(network::install(&serde_json::to_vec(&forged).unwrap(),"offline-source-callee",Stage::DirectoryBootstrap).is_err());checks+=1;
        network::install(&bytes,"offline-source-callee",Stage::DirectoryBootstrap).unwrap();checks+=1;
        let allowed=Url::parse("https://validator.nymtech.net/api/v1/epoch/current?page=0").unwrap();
        assert_eq!(network::http_map(&allowed).unwrap().unwrap().peers[0].ip().to_string(),"92.39.63.14");checks+=1;
        for rejected in ["http://validator.nymtech.net/api/","https://validator.nymtech.net:444/api/","https://92.39.63.14/api/","https://unreviewed.invalid/"] {
            let url=Url::parse(rejected).unwrap();assert!(network::http_map(&url).is_err());checks+=1;
            assert!(network::direct_http_client(&url).is_err());checks+=1;
        }
        // The actual separately versioned Tendermint0.11 constructor must reject before socket.
        assert!(nym_validator_client::rpc::http_client("https://unreviewed.invalid/").is_err());checks+=1;
        assert!(nym_validator_client::rpc::http_client("https://rpc.nymtech.net:444/").is_err());checks+=1;
        assert!(nym_validator_client::rpc::http_client("https://rpc.nymtech.net/").is_ok());checks+=1;
        // The actual direct reqwest0.13 legacy RPC path must also fail BEFORE any HTTP send.
        #[allow(deprecated)] let client=nym_validator_client::rpc::reqwest::ReqwestRpcClient::new(Url::parse("https://unreviewed.invalid/").unwrap());
        use nym_validator_client::nyxd::TendermintRpcClient;
        assert!(client.status().await.is_err());checks+=1;
        assert!(network::current().unwrap().gateway("wss://unreviewed.invalid:9001/","unreviewed").is_err());checks+=1;
        assert!(network::install(&bytes,"offline-source-callee",Stage::DirectoryBootstrap).is_err());checks+=1;
        println!("actual-source-callee checks={checks} public_network=NOT_RUN vendor=NOT_RUN keys=NOT_CREATED");
    });
}
