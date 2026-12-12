import fs from 'node:fs'; import path from 'node:path'; import crypto from 'node:crypto'; import {fileURLToPath} from 'node:url';
const source=process.argv[2], backup=process.argv[3];if(!source||!backup)throw Error('source and private backup required');
const own=path.dirname(fileURLToPath(import.meta.url));
// Apply once to the verified original11-file overlay. For an interrupted application use
// the saved exact before-images; never replay the patch script over an ambiguous mixed tree.
if(fs.existsSync(path.join(source,'common/http-api-client/src/reviewed_network.rs')))throw Error('Protected overlay already/partially applied; preserve tree and reconcile exact before-images, do not replay');
function edit(rel, before, after) {const p=path.join(source,rel),s=fs.readFileSync(p,'utf8');if(s.includes(after))return;if(s.split(before).length!==2)throw Error('nonunique/changed '+rel+' :: '+before.slice(0,40)); const b=path.join(backup,rel);fs.mkdirSync(path.dirname(b),{recursive:true});if(!fs.existsSync(b))fs.copyFileSync(p,b);fs.writeFileSync(p,s.replace(before,after));}
function put(rel,local,transform=x=>x){const p=path.join(source,rel),expected=transform(fs.readFileSync(path.join(own,local),'utf8'));if(fs.existsSync(p)){if(fs.readFileSync(p,'utf8')===expected)return;throw Error('new file already exists '+rel)}fs.mkdirSync(path.dirname(p),{recursive:true});fs.writeFileSync(p,expected);}
put('common/http-api-client/src/reviewed_map.rs','reviewed_map.rs');put('common/http-api-client/src/reviewed_policy.rs','reviewed_policy.rs');put('common/http-api-client/src/reviewed_network.rs','vendor_reviewed_network.rs');
edit('common/http-api-client/src/lib.rs','pub mod registry;','pub mod registry;\n#[cfg(not(target_arch = "wasm32"))] pub mod reviewed_map;\n#[cfg(not(target_arch = "wasm32"))] pub mod reviewed_policy;\n#[cfg(not(target_arch = "wasm32"))] pub mod reviewed_network;\n#[cfg(not(target_arch="wasm32"))] pub use rustls;');
edit('common/http-api-client/src/lib.rs','pub enum HttpClientError {','pub enum HttpClientError {\n    #[error("Protected network rejected: {0}")]\n    ReviewedNetworkRejected(String),');
edit('common/http-api-client/src/lib.rs','builder = builder.dns_resolver(Arc::new(HickoryDnsResolver::new()));\n\n            builder','if !reviewed_network::active() { builder = builder.dns_resolver(Arc::new(HickoryDnsResolver::new())); }\n            builder = reviewed_network::closed_builder(builder);\n\n            builder');
edit('common/http-api-client/src/lib.rs','    pub fn build(self) -> Result<Client, HttpClientError> {','    pub fn build(mut self) -> Result<Client, HttpClientError> {\n        #[cfg(not(target_arch = "wasm32"))]\n        if reviewed_network::active() {\n            for url in &self.urls { reviewed_network::guard_http(&::url::Url::parse(url.as_str())?).map_err(HttpClientError::ReviewedNetworkRejected)?; }\n            self.reqwest_client_builder = Some(reviewed_network::closed_builder(self.reqwest_client_builder.take().unwrap_or_else(default_builder)));\n            self.use_secure_dns = false; self.retry_limit = 0;\n            #[cfg(feature="tunneling")] { self.front = fronted::Front::off(); }\n        }');
edit('common/http-api-client/src/lib.rs','        let urls = urls\n            .into_iter()\n            .map(|api_url| {','        #[cfg(not(target_arch="wasm32"))]\n        if reviewed_network::active() {\n            let approved = urls.into_iter().filter_map(|item| { let url = ::url::Url::parse(&item.url).ok()?; if reviewed_network::guard_http(&url).is_ok() { Url::parse(&item.url).ok() } else { None } }).collect::<Vec<_>>();\n            return Self::new_with_urls(approved);\n        }\n        let urls = urls\n            .into_iter()\n            .map(|api_url| {');
edit('common/http-api-client/src/lib.rs','        self.apply_hosts_to_req(&mut req);\n\n        let client','        self.apply_hosts_to_req(&mut req);\n        #[cfg(not(target_arch="wasm32"))] reviewed_network::guard_http(req.url()).map_err(HttpClientError::ReviewedNetworkRejected)?;\n\n        let client');
edit('common/http-api-client/src/lib.rs','            let (domain, _front_used) = self.apply_hosts_to_req(&mut req);','            let (domain, _front_used) = self.apply_hosts_to_req(&mut req);\n            #[cfg(not(target_arch="wasm32"))] reviewed_network::guard_http(req.url()).map_err(HttpClientError::ReviewedNetworkRejected)?;');
edit('common/client-libs/validator-client/src/lib.rs','pub use nym_http_api_client::UserAgent;','pub use nym_http_api_client::UserAgent;\n#[cfg(not(target_arch="wasm32"))] pub use nym_http_api_client::{reviewed_network, reviewed_policy};');
put('common/client-libs/gateway-client/src/client/numeric_gateway.rs','numeric_gateway.rs',s=>s.replace('crate::reviewed_map','nym_http_api_client::reviewed_map').replace('Arc<rustls::ClientConfig>','Arc<nym_http_api_client::rustls::ClientConfig>'));
edit('common/client-libs/gateway-client/src/client/mod.rs','use crate::client::websockets::connect_async_with_fallback;','use crate::client::websockets::connect_async_with_fallback;\n#[cfg(not(target_arch="wasm32"))] mod numeric_gateway;');
edit('common/client-libs/gateway-client/src/client/mod.rs','        let (ws_stream, _) = connect_async_with_fallback(','        if let Some(policy) = nym_http_api_client::reviewed_network::current() {\n            let fail = |message: String| GatewayClientError::NetworkConnectionFailed { address: "reviewed WSS".into(), source: Box::new(tungstenite::Error::Io(std::io::Error::new(std::io::ErrorKind::PermissionDenied,message))) };\n            if self.gateway_addresses.fallback.is_some() { return Err(fail("Protected gateway has fallback listener".into())); }\n            let identity = self.gateway_identity.to_base58_string();\n            let endpoint = self.gateway_addresses.primary.as_ref();\n            let map = policy.gateway(endpoint, &identity).map_err(fail)?;\n            let expected = policy.binding(endpoint, &identity);\n            let callback = self.connection_fd_callback.clone();\n            let stream = numeric_gateway::connect_reviewed_gateway(&expected, Some(&map), nym_http_api_client::tls::rustls_client_config(), |fd| { if let Some(callback)=callback.as_ref() { callback(fd); } }).await.map_err(fail)?;\n            self.connection = SocketState::Available(Box::new(stream));\n            return Ok(());\n        }\n        let (ws_stream, _) = connect_async_with_fallback(');
put('clients/socks5/src/commands/reviewed.rs','cli_reviewed.rs');
edit('clients/socks5/src/commands/mod.rs','mod switch_gateway;','mod switch_gateway;\npub(crate) mod reviewed;');
edit('clients/socks5/src/commands/mod.rs','    pub(crate) no_banner: bool,','    pub(crate) no_banner: bool,\n    #[clap(long)] pub(crate) ynx_reviewed_network: Option<std::path::PathBuf>,\n    #[clap(long)] pub(crate) ynx_reviewed_network_sha256: Option<String>,\n    #[clap(long)] pub(crate) ynx_reviewed_run_id: Option<String>,');
edit('clients/socks5/src/commands/mod.rs','    Init(init::Init),','    Init(init::Init),\n    /// Fetch only the pinned official public directory, with no profile/key operations.\n    #[clap(hide=true)] YnxReviewedDirectory,');
edit('clients/socks5/src/commands/mod.rs','        Commands::Init(m) => init::execute(m).await?,','        Commands::Init(m) => init::execute(m).await?,\n        Commands::YnxReviewedDirectory => reviewed::directory().await?,');
edit('clients/socks5/src/commands/mod.rs','pub(crate) async fn execute(args: Cli)',`impl Cli {
    pub(crate) fn install_reviewed(&self)->Result<(),Box<dyn std::error::Error+Send+Sync>> {
        use nym_validator_client::reviewed_policy::Stage;
        match (&self.ynx_reviewed_network,&self.ynx_reviewed_network_sha256,&self.ynx_reviewed_run_id) {
            (None,None,None)=>{ if matches!(self.command,Commands::YnxReviewedDirectory) {return Err("Directory requires reviewed policy".into())} Ok(()) },
            (Some(path),Some(hash),Some(run))=>{
                if self.config_env_file.is_some() {return Err("Protected network forbids custom environment file".into())}
                let stage=match self.command { Commands::YnxReviewedDirectory=>Stage::DirectoryBootstrap, Commands::Init(_)|Commands::Run(_)=>Stage::RouteRuntime, _=>return Err("Unsupported protected command".into()) };
                reviewed::install(path,hash,run,stage)
            },
            _=>Err("Incomplete reviewed network arguments".into()),
        }
    }
}
pub(crate) async fn execute(args: Cli)`);
edit('clients/socks5/src/main.rs','    let args = commands::Cli::parse();','    let args = commands::Cli::parse();\n    args.install_reviewed()?;');
edit('clients/socks5/src/commands/run.rs','value_parser = ["ynx-mixnet-v1"]','value_parser = ["ynx-mixnet-v1", "ynx-protected-numeric-v2"]');
edit('clients/socks5/src/commands/run.rs','    eprintln!("Starting client {}...", args.common_args.id);','    if args.ynx_runtime_contract.as_deref()==Some("ynx-protected-numeric-v2") && nym_validator_client::reviewed_network::current().is_none_or(|x|x.stage!=nym_validator_client::reviewed_policy::Stage::RouteRuntime) { return Err("Protected numeric contract requires installed runtime policy".into()); }\n    eprintln!("Starting client {}...", args.common_args.id);');
put('common/client-libs/validator-client/src/rpc/protected_011.rs','rpc_011.rs');
{
const rel='common/client-libs/validator-client/Cargo.toml',p=path.join(source,rel),text='\n[target.\'cfg(not(target_arch = "wasm32"))\'.dependencies.reqwest_011]\npackage="reqwest"\nversion="=0.11.27"\ndefault-features=false\nfeatures=["rustls-tls-native-roots"]\n\n[target.\'cfg(not(target_arch = "wasm32"))\'.dependencies.hyper_014]\npackage="hyper"\nversion="=0.14.32"\nfeatures=["client"]\n';
if(!fs.readFileSync(p,'utf8').includes(text)){const b=path.join(backup,rel);fs.mkdirSync(path.dirname(b),{recursive:true});if(!fs.existsSync(b))fs.copyFileSync(p,b);fs.appendFileSync(p,text);}
}
edit('common/client-libs/validator-client/src/rpc/mod.rs','pub mod reqwest;','pub mod reqwest;\n#[cfg(not(target_arch="wasm32"))] mod protected_011;');
edit('common/client-libs/validator-client/src/rpc/mod.rs','    HttpRpcClient::builder(url.try_into()?)','    let url: HttpClientUrl = url.try_into()?;\n    #[cfg(not(target_arch="wasm32"))]\n    if nym_http_api_client::reviewed_network::active() {\n        let parsed: url::Url = url.clone().into();\n        let client=protected_011::client(&parsed).map_err(|_| Error::invalid_network_address())?;\n        return HttpRpcClient::builder(url).compat_mode(CompatMode::V0_37).client(client).build();\n    }\n    HttpRpcClient::builder(url)');
edit('common/client-libs/validator-client/src/rpc/reqwest.rs','            inner: reqwest::Client::new(),','            inner: if nym_http_api_client::reviewed_network::active() {\n                nym_http_api_client::reviewed_network::closed_builder(reqwest::Client::builder()).build().expect("Protected RPC client configuration")\n            } else { reqwest::Client::new() },');
edit('common/client-libs/validator-client/src/rpc/reqwest.rs','        let request = self.build_request(request);','        #[cfg(not(target_arch="wasm32"))] nym_http_api_client::reviewed_network::guard_http(&self.url).map_err(|_| Error::invalid_network_address())?;\n        let request = self.build_request(request);');
console.log(JSON.stringify({source,backup,stage:'source-applied; no build/run',lockSHA256:crypto.createHash('sha256').update(fs.readFileSync(path.join(source,'Cargo.lock'))).digest('hex')}));
edit('common/http-api-client/src/registry.rs','    b\n}','    #[cfg(not(target_arch="wasm32"))] let b = crate::reviewed_network::closed_builder(b);\n    b\n}');
edit('clients/socks5/src/commands/run.rs','    if args.ynx_runtime_contract.as_deref()==Some("ynx-protected-numeric-v2")','    if nym_validator_client::reviewed_network::active() && args.ynx_runtime_contract.as_deref()!=Some("ynx-protected-numeric-v2") { return Err("Installed protected policy requires numeric-v2 final-config contract".into()); }\n    if args.ynx_runtime_contract.as_deref()==Some("ynx-protected-numeric-v2")');
edit('clients/socks5/src/commands/init.rs','    eprintln!("Initialising client...");',`    if let Some(policy) = nym_validator_client::reviewed_network::current() {
        let chosen=args.common_args.gateway.as_ref().map(|x|x.to_base58_string());
        let id=&args.common_args.id;
        let valid_id=id.len()==54 && id.starts_with("ynx-route-bundled-") && id[18..].bytes().enumerate().all(|(i,b)| if [8,13,18,23].contains(&i) {b==b'-'} else {b.is_ascii_digit() || (b'a'..=b'f').contains(&b)});
        if policy.stage!=nym_validator_client::reviewed_policy::Stage::RouteRuntime || args.resume_unconfigured || !valid_id || chosen.as_deref()!=Some(policy.entry_identity.as_str())
            || !args.common_args.force_tls_gateway || args.common_args.enabled_credentials_mode!=Some(false) || args.use_reply_surbs!=Some(true)
            || args.common_args.fastmode || args.common_args.no_cover || args.common_args.custom_mixnet.is_some()
            || args.host!=Some(std::net::IpAddr::V4(std::net::Ipv4Addr::LOCALHOST)) || args.port.is_none_or(|p|p<1024) {
            return Err(std::io::Error::new(std::io::ErrorKind::PermissionDenied,"Protected init requires a new dedicated profile, current gateway, TLS, free anonymous replies and loopback").into());
        }
    }
    eprintln!("Initialising client...");`);
edit('clients/socks5/src/commands/mod.rs','Commands::Init(_)|Commands::Run(_)=>Stage::RouteRuntime','Commands::Init(_)|Commands::Run(_)|Commands::AddGateway(_)|Commands::SwitchGateway(_)|Commands::ListGateways(_)=>Stage::RouteRuntime');
edit('clients/socks5/src/commands/reviewed.rs','    reviewed_network::install(&bytes,run_id,stage).map_err(Into::into)','    reviewed_network::install(&bytes,run_id,stage)?;\n    unsafe extern "C" { fn umask(mask:u32)->u32; }\n    // This owned protected child only: every newly provisioned DB/key/config is private.\n    unsafe { umask(0o077); }\n    Ok(())');
edit('clients/socks5/src/commands/add_gateway.rs','    let user_agent = nym_bin_common::bin_info!().into();',`    if let Some(policy)=nym_validator_client::reviewed_network::current() {
        let selected=args.common_args.gateway_id.as_ref().map(|x|x.to_base58_string());
        let config=super::try_load_current_config(&args.common_args.id).await?;
        if policy.stage!=nym_validator_client::reviewed_policy::Stage::RouteRuntime || selected.as_deref()!=Some(policy.entry_identity.as_str())
            || !args.common_args.force_tls_gateway || args.common_args.latency_based_selection || args.common_args.custom_mixnet.is_some()
            || !config.core.base.client.disabled_credentials_mode || !config.core.socks5.send_anonymously {
            return Err(std::io::Error::new(std::io::ErrorKind::PermissionDenied,"Protected gateway append requires existing free anonymous profile and exact current TLS gateway").into());
        }
    }
    let user_agent = nym_bin_common::bin_info!().into();`);
edit('clients/socks5/src/commands/switch_gateway.rs','    switch_gateway::<CliSocks5Client, _>(args).await','    if let Some(policy)=nym_validator_client::reviewed_network::current() {\n        if policy.stage!=nym_validator_client::reviewed_policy::Stage::RouteRuntime || args.common_args.gateway_id.to_base58_string()!=policy.entry_identity { return Err(std::io::Error::new(std::io::ErrorKind::PermissionDenied,"Protected switch requires exact current gateway").into()); }\n    }\n    switch_gateway::<CliSocks5Client, _>(args).await');
