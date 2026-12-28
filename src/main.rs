//! rubedo: Kiri's Docker UI in the browser. Serves the page and passes its
//! requests to the Docker Engine; everything else happens in the page.

mod assets;
mod config;
mod docker;
mod guard;
mod host;
mod ws;

use axum::{
    body::Body,
    extract::{ws::WebSocketUpgrade, FromRequestParts, Request, State},
    http::{header, HeaderValue, Method, StatusCode},
    response::{IntoResponse, Response},
    Router,
};
use config::{Config, Endpoint};
use guard::{Guard, Verdict};
use std::{process::ExitCode, sync::Arc};

struct App {
    docker: Endpoint,
    guard: Guard,
    compose_image: Option<String>,
    projects: Option<String>,
}

fn main() -> ExitCode {
    let arg = std::env::args().nth(1);
    let done = match arg.as_deref() {
        None => run(),
        Some("healthcheck") => healthcheck(),
        Some("--version" | "-V") => {
            println!("rubedo {}", env!("CARGO_PKG_VERSION"));
            Ok(())
        }
        Some(a) => Err(format!("unknown argument {a}\nusage: rubedo [healthcheck | --version]")),
    };
    match done {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("rubedo: {e}");
            ExitCode::FAILURE
        }
    }
}

/// One thread: it only moves bytes, and each thread would cost memory.
#[tokio::main(flavor = "current_thread")]
async fn run() -> Result<(), String> {
    let cfg = Config::from_env()?;
    let listener = tokio::net::TcpListener::bind(cfg.listen).await.map_err(|e| format!("can't listen on {}: {e}", cfg.listen))?;
    println!("rubedo {} on http://{} → {:?}", env!("CARGO_PKG_VERSION"), cfg.listen, cfg.docker);
    if cfg.auth.is_none() && !cfg.listen.ip().is_loopback() {
        println!("No password set (RUBEDO_AUTH): anyone who can reach this port controls Docker, which is root on its host.");
    }
    let app = Arc::new(App { guard: Guard::new(&cfg), docker: cfg.docker, compose_image: cfg.compose_image, projects: cfg.projects });
    let router = Router::new().fallback(handle).with_state(app);
    // Open streams don't hold up a stop.
    tokio::select! {
        r = async { axum::serve(listener, router).await } => r.map_err(|e| e.to_string()),
        () = stopped() => Ok(()),
    }
}

/// As PID 1 in a container, no signal has a default action.
async fn stopped() {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{signal, SignalKind};
        if let Ok(mut term) = signal(SignalKind::terminate()) {
            tokio::select! { _ = term.recv() => {}, _ = tokio::signal::ctrl_c() => {} }
            return;
        }
    }
    let _ = tokio::signal::ctrl_c().await;
}

async fn handle(State(app): State<Arc<App>>, req: Request) -> Response {
    let path = req.uri().path().to_owned();
    if path == "/healthz" {
        return "ok\n".into_response();
    }
    let cookie = match app.guard.check(req.method(), &path, req.headers()) {
        Verdict::Pass => None,
        Verdict::PassWithCookie(c) => Some(c),
        Verdict::Refuse(r) => return r,
    };
    let mut res = route(app, &path, req).await;
    if let Some(c) = cookie {
        res.headers_mut().insert(header::SET_COOKIE, c);
    }
    res
}

async fn route(app: Arc<App>, path: &str, req: Request) -> Response<Body> {
    if docker::is_route(path) {
        return docker::proxy(&app.docker, req).await;
    }
    if path == "/ws" {
        let (mut parts, _) = req.into_parts();
        return match WebSocketUpgrade::from_request_parts(&mut parts, &()).await {
            // Small buffers: a page holds a few of these open.
            Ok(up) => up.read_buffer_size(8 << 10).write_buffer_size(0).max_message_size(1 << 20).on_upgrade(move |s| async move { ws::serve(s, &app.docker).await }),
            Err(e) => e.into_response(),
        };
    }
    // Kiri's own daemon (Kubernetes, machines, the Forge builder, Share…): dockerd has none of it.
    if path == "/kiri" || path.starts_with("/kiri/") {
        return docker::message(StatusCode::NOT_IMPLEMENTED, "This is a feature of Kiri's own engine; Docker doesn't have it");
    }
    if !matches!(*req.method(), Method::GET | Method::HEAD) {
        return docker::message(StatusCode::NOT_FOUND, "Not a route rubedo forwards");
    }
    if path == "/api/host" {
        let mut r = Response::new(Body::from(host::stats(&app.docker, app.compose_image.as_deref(), app.projects.as_deref()).to_string()));
        r.headers_mut().insert(header::CONTENT_TYPE, HeaderValue::from_static("application/json"));
        r.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
        return r;
    }
    assets::get(path, req.headers()).unwrap_or_else(|| docker::message(StatusCode::NOT_FOUND, "Not found"))
}

/// For Docker's HEALTHCHECK: an image from scratch has no curl.
fn healthcheck() -> Result<(), String> {
    use std::{
        io::{Read, Write},
        net::{IpAddr, Ipv4Addr, Ipv6Addr, TcpStream},
        time::Duration,
    };
    let mut at = Config::from_env()?.listen;
    if at.ip().is_unspecified() {
        at.set_ip(if at.is_ipv4() { IpAddr::V4(Ipv4Addr::LOCALHOST) } else { IpAddr::V6(Ipv6Addr::LOCALHOST) });
    }
    let wait = Duration::from_secs(3);
    let ask = || -> std::io::Result<String> {
        let mut s = TcpStream::connect_timeout(&at, wait)?;
        s.set_read_timeout(Some(wait))?;
        s.write_all(b"GET /healthz HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n")?;
        let mut out = String::new();
        s.read_to_string(&mut out)?;
        Ok(out)
    };
    match ask() {
        Ok(r) if r.starts_with("HTTP/1.1 200") => Ok(()),
        Ok(_) => Err("unhealthy".into()),
        Err(e) => Err(e.to_string()),
    }
}
