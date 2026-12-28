//! The pipe to the Docker Engine: one connection per request, bodies streamed
//! both ways and never held in memory.

use crate::config::Endpoint;
use axum::{
    body::Body,
    http::{header, HeaderMap, HeaderName, HeaderValue, Method, Request, Response, StatusCode},
};
use hyper::{body::Incoming, client::conn::http1};
use hyper_util::rt::TokioIo;
use tokio::{io::copy_bidirectional, net::TcpStream};

/// The API's top-level routes the UI may reach, with or without a version in front.
const ROUTES: [&str; 13] = ["containers", "images", "volumes", "networks", "events", "exec", "info", "version", "_ping", "system", "build", "distribution", "auth"];

/// Whether `path` is a Docker Engine route rubedo forwards.
pub fn is_route(path: &str) -> bool {
    let path = path.split('?').next().unwrap_or("");
    let mut parts = path.strip_prefix('/').unwrap_or("").split('/');
    let mut first = parts.next().unwrap_or("");
    let version = first.strip_prefix('v').is_some_and(|v| v.split_once('.').is_some_and(|(a, b)| [a, b].iter().all(|n| !n.is_empty() && n.bytes().all(|c| c.is_ascii_digit()))));
    if version {
        first = parts.next().unwrap_or("");
    }
    ROUTES.contains(&first)
}

/// Sends one request to the engine. `Err` says why it can't be reached.
pub async fn send(ep: &Endpoint, req: Request<Body>) -> Result<Response<Incoming>, String> {
    match ep {
        #[cfg(unix)]
        Endpoint::Unix(path) => {
            let io = tokio::net::UnixStream::connect(path).await.map_err(|e| format!("Can't connect to Docker at {path}: {e}"))?;
            request(io, req).await
        }
        #[cfg(not(unix))]
        Endpoint::Unix(path) => Err(format!("Can't connect to {path}: unix sockets need Linux or macOS; set DOCKER_HOST=tcp://…")),
        Endpoint::Tcp(addr) => {
            let io = TcpStream::connect(addr).await.map_err(|e| format!("Can't connect to Docker at {addr}: {e}"))?;
            let _ = io.set_nodelay(true);
            request(io, req).await
        }
    }
}

async fn request<T>(io: T, req: Request<Body>) -> Result<Response<Incoming>, String>
where
    T: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + Send + 'static,
{
    let (mut tx, conn) = http1::Builder::new().max_buf_size(64 * 1024).handshake(TokioIo::new(io)).await.map_err(|e| format!("Docker didn't answer: {e}"))?;
    // Ends with the response's body, or when whoever wanted it goes away.
    tokio::spawn(conn.with_upgrades());
    tx.send_request(req).await.map_err(|e| format!("Docker didn't answer: {e}"))
}

/// A request of rubedo's own.
pub fn build(method: Method, path: &str, json: Option<String>) -> Result<Request<Body>, String> {
    let mut b = Request::builder().method(method).uri(path).header(header::HOST, "docker");
    if json.is_some() {
        b = b.header(header::CONTENT_TYPE, "application/json");
    }
    b.body(json.map_or_else(Body::empty, Body::from)).map_err(|e| e.to_string())
}

/// `{"message": …}`, the shape of the engine's own errors.
pub fn message(status: StatusCode, text: &str) -> Response<Body> {
    let mut r = Response::new(Body::from(serde_json::json!({ "message": text }).to_string()));
    *r.status_mut() = status;
    r.headers_mut().insert(header::CONTENT_TYPE, HeaderValue::from_static("application/json"));
    r
}

/// Drops what belongs to one hop, or to rubedo alone, not to the engine.
fn strip(h: &mut HeaderMap) {
    let named: Vec<HeaderName> = h.get_all(header::CONNECTION).iter().filter_map(|v| v.to_str().ok()).flat_map(|v| v.split(',')).filter_map(|n| n.trim().parse().ok()).collect();
    for n in named {
        h.remove(n);
    }
    for n in ["connection", "keep-alive", "proxy-connection", "proxy-authorization", "te", "trailer", "transfer-encoding", "upgrade", "cookie", "authorization", "expect"] {
        h.remove(n);
    }
}

/// Forwards a browser's request to the engine as it is, upgrades included
/// (`/containers/{id}/attach/ws`, `/exec/{id}/start`).
pub async fn proxy(ep: &Endpoint, mut req: Request<Body>) -> Response<Body> {
    let upgrade = req.headers().get(header::UPGRADE).cloned();
    let client = upgrade.is_some().then(|| hyper::upgrade::on(&mut req));
    let path = req.uri().path_and_query().map_or("/", |p| p.as_str()).to_owned();
    let (mut parts, body) = req.into_parts();
    strip(&mut parts.headers);
    parts.headers.insert(header::HOST, HeaderValue::from_static("docker"));
    if let Some(u) = &upgrade {
        parts.headers.insert(header::CONNECTION, HeaderValue::from_static("Upgrade"));
        parts.headers.insert(header::UPGRADE, u.clone());
    }
    let mut out = Request::new(body);
    *out.method_mut() = parts.method;
    *out.headers_mut() = parts.headers;
    match path.parse() {
        Ok(uri) => *out.uri_mut() = uri,
        Err(_) => return message(StatusCode::BAD_REQUEST, "Bad path"),
    }
    let mut res = match send(ep, out).await {
        Ok(r) => r,
        Err(e) => return message(StatusCode::BAD_GATEWAY, &e),
    };
    if res.status() == StatusCode::SWITCHING_PROTOCOLS {
        let Some(client) = client else { return message(StatusCode::BAD_GATEWAY, "Docker switched protocols unasked") };
        let engine = hyper::upgrade::on(&mut res);
        tokio::spawn(async move {
            if let (Ok(c), Ok(e)) = tokio::join!(client, engine) {
                let _ = copy_bidirectional(&mut TokioIo::new(c), &mut TokioIo::new(e)).await;
            }
        });
        let (parts, _) = res.into_parts();
        return Response::from_parts(parts, Body::empty());
    }
    let (mut parts, body) = res.into_parts();
    strip(&mut parts.headers);
    // A container's files come through here: never let one run as a page of this origin.
    parts.headers.insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    parts.headers.insert(header::CONTENT_SECURITY_POLICY, HeaderValue::from_static("default-src 'none'; sandbox"));
    parts.headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    Response::from_parts(parts, Body::new(body))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn routes() {
        for ok in ["/containers/json", "/v1.47/containers/json?all=1", "/_ping", "/events", "/exec/abc/start"] {
            assert!(is_route(ok), "{ok}");
        }
        for no in ["/", "/kiri/shares", "/v1.47", "/v1.47/swarm", "/swarm/init", "/plugins", "/vx.1/info", "containers"] {
            assert!(!is_route(no), "{no}");
        }
    }

    #[test]
    fn strips_hop_and_own_headers() {
        let mut h = HeaderMap::new();
        for (k, v) in [("connection", "close, X-Hop"), ("x-hop", "1"), ("cookie", "a=b"), ("authorization", "Basic x"), ("x-registry-auth", "keep")] {
            h.insert(k, HeaderValue::from_static(v));
        }
        strip(&mut h);
        assert_eq!(h.len(), 1);
        assert_eq!(h["x-registry-auth"], "keep");
    }
}
