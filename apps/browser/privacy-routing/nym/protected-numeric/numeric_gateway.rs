//! Executable callee proposal, independent of Nym. The caller must supply the already reviewed
//! epoch/identity-bound map, never learn peers by attempting DNS or observing a connection.
use std::{sync::Arc, time::Duration};
use tokio::net::{TcpSocket, TcpStream};
use tokio_tungstenite::{Connector, MaybeTlsStream, WebSocketStream};
pub use crate::reviewed_map::{GatewayBinding, ReviewedGatewayMap};

/// Uses only typed SocketAddr at the TCP boundary. Original endpoint is preserved for TLS SNI,
/// certificate hostname verification and HTTP Host. No getaddrinfo/Hickory/hostname fallback.
/// Caller supplies the unchanged production Rustls config; test roots belong only to the fixture.
pub async fn connect_reviewed_gateway(
    expected: &GatewayBinding<'_>,
    reviewed: Option<&ReviewedGatewayMap>,
    connector: Arc<rustls::ClientConfig>,
    deadline: &nym_http_api_client::expiry_deadline::AbsolutePolicyDeadline,
    on_socket_created: impl Fn(i32),
) -> Result<WebSocketStream<MaybeTlsStream<TcpStream>>, String> {
    use std::os::fd::AsRawFd;
    let map = reviewed.ok_or("missing-reviewed-gateway-map")?;
    map.validate(expected)?; // Before creating a socket, including on every reconnect.
    let mut failure = "no-reviewed-peer".to_string();
    for &peer in &map.peers {
        deadline.remaining().map_err(|_|"reviewed-policy-expired")?;
        let socket = if peer.is_ipv4() { TcpSocket::new_v4() } else { TcpSocket::new_v6() }
            .map_err(|e| format!("socket:{e}"))?;
        on_socket_created(socket.as_raw_fd()); // Nym's existing callback runs BEFORE connect.
        match deadline.run(Duration::from_secs(2), || socket.connect(peer)).await {
            Ok(Ok(stream)) => {
                // Reject TLS/HTTP failure rather than retry another hostname or downgrade ws.
                return deadline.run(Duration::from_secs(3), ||
                    tokio_tungstenite::client_async_tls_with_config(expected.endpoint, stream,
                        None, Some(Connector::Rustls(connector))))
                    .await.map_err(|_| "tls-handshake-timeout".to_string())?
                    .map(|(stream, _)| stream).map_err(|e| format!("normal-tls-or-wss:{e}"));
            }
            Ok(Err(error)) => failure = format!("numeric-connect:{error}"),
            Err(_) => { deadline.remaining().map_err(|_|"reviewed-policy-expired")?; failure = "numeric-connect-timeout".into(); },
        }
    }
    Err(failure)
}
