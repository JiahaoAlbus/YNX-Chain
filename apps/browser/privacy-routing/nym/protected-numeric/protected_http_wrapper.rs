//! Private raw transport prevents direct upstream calls from escaping per-request expiry.
use async_trait::async_trait;
use cosmrs::rpc::HttpClient as RawHttpClient;
use tendermint_rpc::{Client,Error,SimpleRequest,HttpClientUrl};
use std::{time::Duration,future::Future};
use cosmrs::tendermint::{self,block::Height,evidence::Evidence,Hash};
use tendermint_rpc::{endpoint,query::Query,Order};
#[derive(Clone,Debug)]
pub struct HttpClient { inner: RawHttpClient, url:url::Url }
pub struct Builder { inner:tendermint_rpc::client::http::Builder, url:url::Url }
impl HttpClient {
    pub fn set_compat_mode(&mut self,value:tendermint_rpc::client::CompatMode) {self.inner.set_compat_mode(value)}
    async fn guarded<T,F:Future<Output=Result<T,Error>>+Send>(&self,factory:impl FnOnce()->F+Send)->Result<T,Error> {
        if let Some(policy)=nym_http_api_client::reviewed_network::current() {
            nym_http_api_client::reviewed_network::guard_http(&self.url).map_err(|_|Error::invalid_network_address())?;
            policy.deadline.run(Duration::from_secs(20),factory).await.map_err(|_|Error::timeout(Duration::from_secs(20)))?
        } else {factory().await}
    }
    pub fn builder(url:HttpClientUrl)->Builder {Builder{url:url.clone().into(),inner:RawHttpClient::builder(url)}}
    pub fn new<U>(url:U)->Result<Self,Error> where U:TryInto<HttpClientUrl,Error=Error> {Self::builder(url.try_into()?).build()}
}
impl Builder {
    pub fn compat_mode(mut self,value:tendermint_rpc::client::CompatMode)->Self {self.inner=self.inner.compat_mode(value);self}
    pub fn timeout(mut self,value:Duration)->Self {self.inner=self.inner.timeout(value);self}
    pub fn client(mut self,value:reqwest_011::Client)->Self {self.inner=self.inner.client(value);self}
    pub fn proxy_url(mut self,value:HttpClientUrl)->Self {self.inner=self.inner.proxy_url(value);self}
    pub fn user_agent(mut self,value:String)->Self {self.inner=self.inner.user_agent(value);self}
    pub fn build(mut self)->Result<HttpClient,Error> {
        if nym_http_api_client::reviewed_network::active() { self.inner=self.inner.client(super::protected_011::client(&self.url).map_err(|_|Error::invalid_network_address())?); }
        Ok(HttpClient{inner:self.inner.build()?,url:self.url})
    }
}
// Forward every upstream override, preserving CompatMode and the private raw inner.
#[async_trait]
impl Client for HttpClient {
    async fn perform<R>(&self, request: R) -> Result<R::Output, Error>
    where
        R: SimpleRequest,{
        self.guarded(||self.inner.perform(request)).await
    }

    async fn block<H>(&self, height: H) -> Result<endpoint::block::Response, Error>
    where
        H: Into<Height> + Send,{
        self.guarded(||self.inner.block(height)).await
    }

    async fn block_by_hash(
        &self,
        hash: tendermint::Hash,
    ) -> Result<endpoint::block_by_hash::Response, Error>{
        self.guarded(||self.inner.block_by_hash(hash)).await
    }

    async fn latest_block(&self) -> Result<endpoint::block::Response, Error>{
        self.guarded(||self.inner.latest_block()).await
    }

    async fn block_results<H>(&self, height: H) -> Result<endpoint::block_results::Response, Error>
    where
        H: Into<Height> + Send,{
        self.guarded(||self.inner.block_results(height)).await
    }

    async fn latest_block_results(&self) -> Result<endpoint::block_results::Response, Error>{
        self.guarded(||self.inner.latest_block_results()).await
    }

    async fn block_search(
        &self,
        query: Query,
        page: u32,
        per_page: u8,
        order: Order,
    ) -> Result<endpoint::block_search::Response, Error>{
        self.guarded(||self.inner.block_search(query,page,per_page,order)).await
    }

    async fn header<H>(&self, height: H) -> Result<endpoint::header::Response, Error>
    where
        H: Into<Height> + Send,{
        self.guarded(||self.inner.header(height)).await
    }

    async fn header_by_hash(
        &self,
        hash: Hash,
    ) -> Result<endpoint::header_by_hash::Response, Error>{
        self.guarded(||self.inner.header_by_hash(hash)).await
    }

    async fn broadcast_evidence(
        &self,
        evidence: Evidence,
    ) -> Result<endpoint::evidence::Response, Error>{
        self.guarded(||self.inner.broadcast_evidence(evidence)).await
    }

    async fn tx(&self, hash: Hash, prove: bool) -> Result<endpoint::tx::Response, Error>{
        self.guarded(||self.inner.tx(hash,prove)).await
    }

    async fn tx_search(
        &self,
        query: Query,
        prove: bool,
        page: u32,
        per_page: u8,
        order: Order,
    ) -> Result<endpoint::tx_search::Response, Error>{
        self.guarded(||self.inner.tx_search(query,prove,page,per_page,order)).await
    }

    async fn broadcast_tx_commit<T>(
        &self,
        tx: T,
    ) -> Result<endpoint::broadcast::tx_commit::Response, Error>
    where
        T: Into<Vec<u8>> + Send,{
        self.guarded(||self.inner.broadcast_tx_commit(tx)).await
    }
}
