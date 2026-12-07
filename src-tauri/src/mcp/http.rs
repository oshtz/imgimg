//! The HTTP transport: one endpoint, `POST /mcp`, on the loopback interface.

use std::net::{Ipv4Addr, SocketAddr};
use std::sync::Arc;
use std::time::Duration;

use http_body_util::{BodyExt, Full, Limited};
use hyper::body::{Bytes, Incoming};
use hyper::header::{
    HeaderMap, HeaderValue, ALLOW, AUTHORIZATION, CACHE_CONTROL, CONTENT_TYPE, HOST, ORIGIN,
};
use hyper::server::conn::http1;
use hyper::service::service_fn;
use hyper::{Method, Request, Response, StatusCode};
use hyper_util::rt::{TokioIo, TokioTimer};
use serde_json::Value;
use tokio::net::{TcpListener, TcpSocket};
use tokio::sync::{watch, Semaphore};
use tokio::task::JoinHandle;

use super::protocol::{error_response, handle_message, ToolBackend, PARSE_ERROR};

pub const ENDPOINT_PATH: &str = "/mcp";
/// Requests carry prompts and ids, never media, so they are small.
const MAX_BODY_BYTES: usize = 1024 * 1024;
const MAX_CONNECTIONS: usize = 32;
const HEADER_TIMEOUT: Duration = Duration::from_secs(10);

/// Why a request was turned away before its body was read.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Rejection {
    ForbiddenHost,
    ForbiddenOrigin,
    NotFound,
    MethodNotAllowed,
    Unauthorized,
    UnsupportedMediaType,
}

impl Rejection {
    fn status(self) -> StatusCode {
        match self {
            Rejection::ForbiddenHost | Rejection::ForbiddenOrigin => StatusCode::FORBIDDEN,
            Rejection::NotFound => StatusCode::NOT_FOUND,
            Rejection::MethodNotAllowed => StatusCode::METHOD_NOT_ALLOWED,
            Rejection::Unauthorized => StatusCode::UNAUTHORIZED,
            Rejection::UnsupportedMediaType => StatusCode::UNSUPPORTED_MEDIA_TYPE,
        }
    }

    fn message(self) -> &'static str {
        match self {
            Rejection::ForbiddenHost => "This server only answers to its loopback address",
            Rejection::ForbiddenOrigin => "Requests from web pages are not accepted",
            Rejection::NotFound => "Not found",
            Rejection::MethodNotAllowed => "Use POST",
            Rejection::Unauthorized => "Missing or wrong bearer token",
            Rejection::UnsupportedMediaType => "Content-Type must be application/json",
        }
    }
}

/// Compare two strings without stopping at the first difference, so response
/// timing does not reveal how much of a guessed token was right.
pub fn constant_time_eq(a: &str, b: &str) -> bool {
    let (a, b) = (a.as_bytes(), b.as_bytes());
    let mut diff = a.len() ^ b.len();
    for index in 0..a.len().max(b.len()) {
        let x = a.get(index).copied().unwrap_or(0);
        let y = b.get(index).copied().unwrap_or(0);
        diff |= usize::from(x ^ y);
    }
    diff == 0
}

/// The `Host` header must name this machine's loopback address and our port.
/// A page on another site that has been re-pointed at 127.0.0.1 (DNS
/// rebinding) still sends its own host name, and is refused here.
pub fn is_loopback_host(host: &str, port: u16) -> bool {
    let Some((name, host_port)) = host.rsplit_once(':') else {
        return false;
    };
    host_port == port.to_string() && (name == "127.0.0.1" || name.eq_ignore_ascii_case("localhost"))
}

/// Everything that can be decided from the request line and headers.
pub fn check_request(
    method: &Method,
    path: &str,
    headers: &HeaderMap,
    token: &str,
    port: u16,
) -> Result<(), Rejection> {
    let host = headers
        .get(HOST)
        .and_then(|value| value.to_str().ok())
        .unwrap_or("");
    if !is_loopback_host(host, port) {
        return Err(Rejection::ForbiddenHost);
    }
    // Browsers attach Origin to cross-site requests; local tools do not.
    if headers.contains_key(ORIGIN) {
        return Err(Rejection::ForbiddenOrigin);
    }
    if path != ENDPOINT_PATH {
        return Err(Rejection::NotFound);
    }
    if method != Method::POST {
        return Err(Rejection::MethodNotAllowed);
    }
    let presented = headers
        .get(AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.strip_prefix("Bearer "))
        .unwrap_or("");
    if token.is_empty() || !constant_time_eq(presented.trim(), token) {
        return Err(Rejection::Unauthorized);
    }
    let content_type = headers
        .get(CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .unwrap_or("");
    let media_type = content_type.split(';').next().unwrap_or("").trim();
    if !media_type.eq_ignore_ascii_case("application/json") {
        return Err(Rejection::UnsupportedMediaType);
    }
    Ok(())
}

fn respond(status: StatusCode, body: Option<&Value>) -> Response<Full<Bytes>> {
    let bytes = body
        .map(|value| Bytes::from(value.to_string()))
        .unwrap_or_default();
    let mut response = Response::new(Full::new(bytes));
    *response.status_mut() = status;
    let headers = response.headers_mut();
    if body.is_some() {
        headers.insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));
    }
    headers.insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));
    headers.insert(
        "x-content-type-options",
        HeaderValue::from_static("nosniff"),
    );
    response
}

async fn serve_request(
    request: Request<Incoming>,
    token: Arc<str>,
    port: u16,
    backend: Arc<dyn ToolBackend>,
) -> Response<Full<Bytes>> {
    if let Err(rejection) = check_request(
        request.method(),
        request.uri().path(),
        request.headers(),
        &token,
        port,
    ) {
        let mut response = respond(
            rejection.status(),
            Some(&serde_json::json!({ "error": rejection.message() })),
        );
        if rejection == Rejection::MethodNotAllowed {
            response
                .headers_mut()
                .insert(ALLOW, HeaderValue::from_static("POST"));
        }
        if rejection == Rejection::Unauthorized {
            response
                .headers_mut()
                .insert("www-authenticate", HeaderValue::from_static("Bearer"));
        }
        return response;
    }

    let body = match Limited::new(request.into_body(), MAX_BODY_BYTES)
        .collect()
        .await
    {
        Ok(collected) => collected.to_bytes(),
        Err(_) => {
            return respond(
                StatusCode::PAYLOAD_TOO_LARGE,
                Some(&serde_json::json!({ "error": "Request body is too large" })),
            )
        }
    };
    let message: Value = match serde_json::from_slice(&body) {
        Ok(message) => message,
        Err(_) => {
            return respond(
                StatusCode::BAD_REQUEST,
                Some(&error_response(
                    Value::Null,
                    PARSE_ERROR,
                    "Body is not valid JSON",
                )),
            )
        }
    };
    match handle_message(backend.as_ref(), message).await {
        Some(reply) => respond(StatusCode::OK, Some(&reply)),
        None => respond(StatusCode::ACCEPTED, None),
    }
}

/// A running server. Dropping it without calling `stop` leaves it running.
pub struct ServerHandle {
    pub addr: SocketAddr,
    shutdown: watch::Sender<bool>,
    task: JoinHandle<()>,
}

impl ServerHandle {
    /// Stop accepting connections and drop the open ones.
    pub async fn stop(self) {
        let _ = self.shutdown.send(true);
        let _ = self.task.await;
    }
}

/// Listen on the loopback interface. Restarting the server (a new token, a
/// re-enable) drops its connections, which the OS keeps on the port for a while
/// in TIME_WAIT. Without SO_REUSEADDR binding the same port again then fails
/// with "address in use" on macOS and Linux. It still refuses a port another
/// program is listening on. Windows does not block the re-bind, and there the
/// option would let another socket take over a port in use, so it is not set.
fn bind_loopback(port: u16) -> std::io::Result<TcpListener> {
    let socket = TcpSocket::new_v4()?;
    #[cfg(not(windows))]
    socket.set_reuseaddr(true)?;
    socket.bind(SocketAddr::from((Ipv4Addr::LOCALHOST, port)))?;
    socket.listen(1024)
}

/// Bind to the loopback interface and start serving. Port 0 picks a free port.
pub async fn start(
    port: u16,
    token: String,
    backend: Arc<dyn ToolBackend>,
) -> std::io::Result<ServerHandle> {
    let listener = bind_loopback(port)?;
    let addr = listener.local_addr()?;
    let bound_port = addr.port();
    let token: Arc<str> = Arc::from(token);
    let (shutdown, mut stopped) = watch::channel(false);
    let slots = Arc::new(Semaphore::new(MAX_CONNECTIONS));

    let task = tokio::spawn(async move {
        loop {
            let accepted = tokio::select! {
                _ = stopped.changed() => break,
                accepted = listener.accept() => accepted,
            };
            let Ok((stream, peer)) = accepted else {
                continue;
            };
            // Bound to loopback already; this guards against surprises.
            if !peer.ip().is_loopback() {
                continue;
            }
            let Ok(permit) = slots.clone().try_acquire_owned() else {
                // Too many connections open: drop this one.
                continue;
            };
            let token = token.clone();
            let backend = backend.clone();
            let mut stopped = stopped.clone();
            tokio::spawn(async move {
                let _permit = permit;
                let service = service_fn(move |request| {
                    let token = token.clone();
                    let backend = backend.clone();
                    async move {
                        Ok::<_, std::convert::Infallible>(
                            serve_request(request, token, bound_port, backend).await,
                        )
                    }
                });
                let connection = http1::Builder::new()
                    .timer(TokioTimer::new())
                    .header_read_timeout(HEADER_TIMEOUT)
                    .serve_connection(TokioIo::new(stream), service);
                tokio::select! {
                    _ = stopped.changed() => {}
                    _ = connection => {}
                }
            });
        }
    });

    Ok(ServerHandle {
        addr,
        shutdown,
        task,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mcp::protocol::ToolError;
    use futures::future::BoxFuture;
    use serde_json::json;

    const TOKEN: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

    struct EchoBackend;

    impl ToolBackend for EchoBackend {
        fn call_tool<'a>(
            &'a self,
            name: &'a str,
            args: Value,
        ) -> BoxFuture<'a, Result<Value, ToolError>> {
            Box::pin(async move { Ok(json!({ "tool": name, "args": args })) })
        }
    }

    fn headers(pairs: &[(&str, &str)]) -> HeaderMap {
        let mut map = HeaderMap::new();
        for (name, value) in pairs {
            map.insert(
                hyper::header::HeaderName::from_bytes(name.as_bytes()).unwrap(),
                HeaderValue::from_str(value).unwrap(),
            );
        }
        map
    }

    fn good_headers() -> Vec<(&'static str, String)> {
        vec![
            ("host", "127.0.0.1:4000".to_string()),
            ("authorization", format!("Bearer {TOKEN}")),
            ("content-type", "application/json".to_string()),
        ]
    }

    fn check(method: Method, path: &str, pairs: &[(&str, String)]) -> Result<(), Rejection> {
        let borrowed: Vec<(&str, &str)> = pairs.iter().map(|(k, v)| (*k, v.as_str())).collect();
        check_request(&method, path, &headers(&borrowed), TOKEN, 4000)
    }

    #[test]
    fn constant_time_eq_matches_only_identical_strings() {
        assert!(constant_time_eq("abc", "abc"));
        assert!(!constant_time_eq("abc", "abd"));
        assert!(!constant_time_eq("abc", "abcd"));
        assert!(!constant_time_eq("", "a"));
        assert!(constant_time_eq("", ""));
    }

    #[test]
    fn only_loopback_hosts_on_our_port_are_accepted() {
        assert!(is_loopback_host("127.0.0.1:4000", 4000));
        assert!(is_loopback_host("localhost:4000", 4000));
        assert!(is_loopback_host("LOCALHOST:4000", 4000));
        assert!(!is_loopback_host("127.0.0.1:4001", 4000));
        assert!(!is_loopback_host("127.0.0.1", 4000));
        assert!(!is_loopback_host("evil.example:4000", 4000));
        assert!(!is_loopback_host("127.0.0.1.evil.example:4000", 4000));
        assert!(!is_loopback_host("", 4000));
    }

    #[test]
    fn accepts_a_well_formed_request() {
        assert_eq!(check(Method::POST, "/mcp", &good_headers()), Ok(()));
        let mut with_charset = good_headers();
        with_charset[2].1 = "application/json; charset=utf-8".into();
        assert_eq!(check(Method::POST, "/mcp", &with_charset), Ok(()));
    }

    #[test]
    fn refuses_rebinding_and_browser_requests_before_looking_at_the_token() {
        let mut rebound = good_headers();
        rebound[0].1 = "attacker.example:4000".into();
        assert_eq!(
            check(Method::POST, "/mcp", &rebound),
            Err(Rejection::ForbiddenHost)
        );

        let mut from_page = good_headers();
        from_page.push(("origin", "https://attacker.example".into()));
        assert_eq!(
            check(Method::POST, "/mcp", &from_page),
            Err(Rejection::ForbiddenOrigin)
        );

        // Even a same-machine page is refused: nothing in a browser should call this.
        let mut local_page = good_headers();
        local_page.push(("origin", "http://localhost:4000".into()));
        assert_eq!(
            check(Method::POST, "/mcp", &local_page),
            Err(Rejection::ForbiddenOrigin)
        );
    }

    #[test]
    fn refuses_wrong_paths_methods_tokens_and_content_types() {
        assert_eq!(
            check(Method::POST, "/", &good_headers()),
            Err(Rejection::NotFound)
        );
        assert_eq!(
            check(Method::GET, "/mcp", &good_headers()),
            Err(Rejection::MethodNotAllowed)
        );
        assert_eq!(
            check(Method::OPTIONS, "/mcp", &good_headers()),
            Err(Rejection::MethodNotAllowed)
        );

        let mut wrong = good_headers();
        wrong[1].1 = "Bearer nope".into();
        assert_eq!(
            check(Method::POST, "/mcp", &wrong),
            Err(Rejection::Unauthorized)
        );

        let mut basic = good_headers();
        basic[1].1 = format!("Basic {TOKEN}");
        assert_eq!(
            check(Method::POST, "/mcp", &basic),
            Err(Rejection::Unauthorized)
        );

        let missing: Vec<(&str, String)> = good_headers()
            .into_iter()
            .filter(|(k, _)| *k != "authorization")
            .collect();
        assert_eq!(
            check(Method::POST, "/mcp", &missing),
            Err(Rejection::Unauthorized)
        );

        let mut form = good_headers();
        form[2].1 = "text/plain".into();
        assert_eq!(
            check(Method::POST, "/mcp", &form),
            Err(Rejection::UnsupportedMediaType)
        );
    }

    #[test]
    fn an_empty_configured_token_never_matches() {
        let pairs = [
            ("host", "127.0.0.1:4000"),
            ("authorization", "Bearer "),
            ("content-type", "application/json"),
        ];
        assert_eq!(
            check_request(&Method::POST, "/mcp", &headers(&pairs), "", 4000),
            Err(Rejection::Unauthorized)
        );
    }

    async fn running() -> (ServerHandle, String) {
        let server = start(0, TOKEN.to_string(), Arc::new(EchoBackend))
            .await
            .unwrap();
        let url = format!("http://127.0.0.1:{}/mcp", server.addr.port());
        (server, url)
    }

    #[tokio::test]
    async fn serves_json_rpc_over_http_end_to_end() {
        let (server, url) = running().await;
        assert!(server.addr.ip().is_loopback());
        let client = reqwest::Client::new();

        let reply: Value = client
            .post(&url)
            .bearer_auth(TOKEN)
            .json(&json!({
                "jsonrpc": "2.0", "id": 1, "method": "tools/call",
                "params": { "name": "generate", "arguments": { "prompt": "a cat" } }
            }))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(reply["result"]["structuredContent"]["tool"], "generate");
        assert_eq!(
            reply["result"]["structuredContent"]["args"]["prompt"],
            "a cat"
        );

        // Notifications are accepted without a body.
        let notified = client
            .post(&url)
            .bearer_auth(TOKEN)
            .json(&json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }))
            .send()
            .await
            .unwrap();
        assert_eq!(notified.status(), 202);
        assert!(notified.bytes().await.unwrap().is_empty());

        server.stop().await;
    }

    #[tokio::test]
    async fn refuses_unauthenticated_cross_site_and_oversized_requests() {
        let (server, url) = running().await;
        let client = reqwest::Client::new();
        let body = json!({ "jsonrpc": "2.0", "id": 1, "method": "ping" });

        let no_token = client.post(&url).json(&body).send().await.unwrap();
        assert_eq!(no_token.status(), 401);
        assert!(no_token
            .headers()
            .get("access-control-allow-origin")
            .is_none());

        let wrong_token = client
            .post(&url)
            .bearer_auth("wrong")
            .json(&body)
            .send()
            .await
            .unwrap();
        assert_eq!(wrong_token.status(), 401);

        let from_page = client
            .post(&url)
            .bearer_auth(TOKEN)
            .header("origin", "https://attacker.example")
            .json(&body)
            .send()
            .await
            .unwrap();
        assert_eq!(from_page.status(), 403);

        let rebound = client
            .post(&url)
            .bearer_auth(TOKEN)
            .header("host", "attacker.example")
            .json(&body)
            .send()
            .await
            .unwrap();
        assert_eq!(rebound.status(), 403);

        let get = client
            .get(&url)
            .bearer_auth(TOKEN)
            .header("content-type", "application/json")
            .send()
            .await
            .unwrap();
        assert_eq!(get.status(), 405);
        assert_eq!(get.headers().get("allow").unwrap(), "POST");

        let garbage = client
            .post(&url)
            .bearer_auth(TOKEN)
            .header("content-type", "application/json")
            .body("{not json")
            .send()
            .await
            .unwrap();
        assert_eq!(garbage.status(), 400);

        let huge = client
            .post(&url)
            .bearer_auth(TOKEN)
            .header("content-type", "application/json")
            .body(vec![b' '; MAX_BODY_BYTES + 1])
            .send()
            .await
            .unwrap();
        assert_eq!(huge.status(), 413);

        server.stop().await;
    }

    /// The bundled CLI is a different HTTP stack (Node) from the tests above
    /// (reqwest); this checks the two actually interoperate.
    #[tokio::test]
    async fn the_bundled_cli_can_talk_to_the_server() {
        let cli = concat!(env!("CARGO_MANIFEST_DIR"), "/../cli/imgimg.mjs");
        let node_available = tokio::process::Command::new("node")
            .arg("--version")
            .output()
            .await
            .is_ok_and(|output| output.status.success());
        if !node_available {
            eprintln!("skipping: node is not installed");
            return;
        }
        let (server, url) = running().await;
        let run = |token: &'static str| {
            tokio::process::Command::new("node")
                .args([cli, "library", "red car", "--limit", "3", "--json"])
                .env("IMGIMG_MCP_URL", &url)
                .env("IMGIMG_MCP_TOKEN", token)
                .output()
        };

        let ok = run(TOKEN).await.unwrap();
        assert!(
            ok.status.success(),
            "{}",
            String::from_utf8_lossy(&ok.stderr)
        );
        let printed: Value = serde_json::from_slice(&ok.stdout).unwrap();
        assert_eq!(printed["tool"], "search_library");
        assert_eq!(printed["args"]["query"], "red car");
        assert_eq!(printed["args"]["limit"], 3);

        let refused = run("wrong-token").await.unwrap();
        assert_eq!(refused.status.code(), Some(1));
        assert!(String::from_utf8_lossy(&refused.stderr).contains("refused the token"));

        server.stop().await;
    }

    #[tokio::test]
    async fn stops_listening_when_stopped() {
        let (server, url) = running().await;
        server.stop().await;
        let result = reqwest::Client::new()
            .post(&url)
            .bearer_auth(TOKEN)
            .json(&json!({ "jsonrpc": "2.0", "id": 1, "method": "ping" }))
            .send()
            .await;
        assert!(result.is_err());
    }
}
