//! `/ws`: long streams for the page over WebSockets. Browsers allow six HTTP/1.1
//! connections to a host, which two tabs following logs would use up;
//! WebSockets don't count towards that.
//!
//! The first message says what to open:
//!   {"op":"http","method":"GET","path":"/containers/x/logs?follow=1"}
//!   {"op":"exec","id":"<exec id>","tty":true}
//!   {"op":"grpc"}
//! The answer is {"status":n}, then bytes as binary messages, then {"end":true}.
//! On an exec, binary messages from the page are the command's input; on grpc,
//! which is BuildKit inside the engine, they are HTTP/2 (ui/web/builds.js).

use crate::{config::Endpoint, docker};
use axum::{
    body::{Body, Bytes},
    extract::ws::{CloseFrame, Message, WebSocket},
    http::{header, HeaderValue, Method, Request},
};
use futures_util::{SinkExt, StreamExt};
use http_body_util::BodyExt;
use hyper_util::rt::TokioIo;
use serde_json::{json, Value};
use std::time::Duration;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    time::{interval_at, timeout, Instant, Interval},
};

const PING: Duration = Duration::from_secs(30);

fn pings() -> Interval {
    interval_at(Instant::now() + PING, PING)
}

fn text(v: Value) -> Message {
    Message::Text(v.to_string().into())
}

pub async fn serve(mut ws: WebSocket, ep: &Endpoint) {
    let Ok(Some(Ok(Message::Text(first)))) = timeout(Duration::from_secs(10), ws.recv()).await else { return };
    let ask: Value = serde_json::from_str(&first).unwrap_or_default();
    let done = match ask["op"].as_str() {
        Some("http") => stream(&mut ws, ep, &ask).await,
        Some("exec" | "grpc") => return both_ways(ws, ep, &ask).await,
        _ => Err("Unknown op".into()),
    };
    let last = match done {
        Ok(true) => json!({ "end": true }),
        Ok(false) => return,
        Err(e) => json!({ "error": e }),
    };
    let _ = ws.send(text(last)).await;
    let _ = ws.send(Message::Close(None::<CloseFrame>)).await;
}

/// One request whose answer goes on. `Ok(false)`: the page left.
async fn stream(ws: &mut WebSocket, ep: &Endpoint, ask: &Value) -> Result<bool, String> {
    let path = ask["path"].as_str().filter(|p| docker::is_route(p)).ok_or("Not a Docker route")?;
    let method = match ask["method"].as_str().unwrap_or("GET") {
        "GET" => Method::GET,
        "POST" => Method::POST,
        _ => return Err("Only GET and POST stream".into()),
    };
    let mut req = docker::build(method, path, ask.get("body").filter(|b| !b.is_null()).map(Value::to_string))?;
    if let Some(auth) = ask["auth"].as_str() {
        req.headers_mut().insert("x-registry-auth", HeaderValue::from_str(auth).map_err(|_| "Bad auth")?);
    }
    let mut ping = pings();
    // Headers can take a while (a pull resolving its name): the page may leave first.
    let sent = docker::send(ep, req);
    tokio::pin!(sent);
    let mut body = loop {
        tokio::select! {
            r = &mut sent => {
                let r = r?;
                if ws.send(text(json!({ "status": r.status().as_u16() }))).await.is_err() { return Ok(false) }
                break r.into_body();
            }
            m = ws.recv() => if gone(m.as_ref()) { return Ok(false) },
            _ = ping.tick() => if ws.send(Message::Ping(Bytes::new())).await.is_err() { return Ok(false) },
        }
    };
    loop {
        tokio::select! {
            f = body.frame() => match f {
                None => return Ok(true),
                Some(Err(e)) => return Err(format!("Docker's answer broke off: {e}")),
                Some(Ok(f)) => if let Ok(data) = f.into_data() {
                    if ws.send(Message::Binary(data)).await.is_err() { return Ok(false) }
                },
            },
            m = ws.recv() => if gone(m.as_ref()) { return Ok(false) },
            _ = ping.tick() => if ws.send(Message::Ping(Bytes::new())).await.is_err() { return Ok(false) },
        }
    }
}

fn gone<E>(m: Option<&Result<Message, E>>) -> bool {
    matches!(m, None | Some(Err(_) | Ok(Message::Close(_))))
}

fn is_id(s: &str) -> bool {
    !s.is_empty() && s.len() <= 128 && s.bytes().all(|c| c.is_ascii_alphanumeric())
}

fn upgrade(ask: &Value) -> Result<Request<Body>, String> {
    let (mut req, to) = if ask["op"] == "grpc" {
        (docker::build(Method::POST, "/grpc", None)?, "h2c")
    } else {
        let id = ask["id"].as_str().filter(|i| is_id(i)).ok_or("Bad exec id")?;
        let how = json!({ "Detach": false, "Tty": ask["tty"].as_bool().unwrap_or(false) });
        (docker::build(Method::POST, &format!("/exec/{id}/start"), Some(how.to_string()))?, "tcp")
    };
    req.headers_mut().insert(header::CONNECTION, HeaderValue::from_static("Upgrade"));
    req.headers_mut().insert(header::UPGRADE, HeaderValue::from_static(to));
    Ok(req)
}

/// A command in a container, with its input and output on the socket, or a
/// connection to BuildKit.
async fn both_ways(mut ws: WebSocket, ep: &Endpoint, ask: &Value) {
    let opened = async {
        let mut res = docker::send(ep, upgrade(ask)?).await?;
        if res.status().as_u16() != 101 {
            let status = res.status().as_u16();
            let body = res.into_body().collect().await.map(|b| b.to_bytes()).unwrap_or_default();
            let v: Value = serde_json::from_slice(&body).unwrap_or_default();
            return Err(v["message"].as_str().map_or_else(|| format!("Docker answered {status}"), Into::into));
        }
        hyper::upgrade::on(&mut res).await.map_err(|e| e.to_string())
    };
    let io = match opened.await {
        Ok(io) => io,
        Err(e) => {
            let e: String = e;
            let _ = ws.send(text(json!({ "error": e }))).await;
            let _ = ws.send(Message::Close(None)).await;
            return;
        }
    };
    if ws.send(text(json!({ "status": 101 }))).await.is_err() {
        return;
    }
    let (mut from_docker, mut to_docker) = tokio::io::split(TokioIo::new(io));
    let (mut to_page, mut from_page) = ws.split();
    let mut hup: Option<(String, u64)> = None;
    // Apart, so a big paste and its echo can't wait for each other.
    let output = async {
        let (mut buf, mut ping) = (vec![0u8; 16 * 1024], pings());
        loop {
            tokio::select! {
                n = from_docker.read(&mut buf) => match n {
                    Ok(0) | Err(_) => {
                        let _ = to_page.send(text(json!({ "end": true }))).await;
                        let _ = to_page.send(Message::Close(None)).await;
                        return true;
                    }
                    Ok(n) => if to_page.send(Message::Binary(Bytes::copy_from_slice(&buf[..n]))).await.is_err() { return false },
                },
                _ = ping.tick() => if to_page.send(Message::Ping(Bytes::new())).await.is_err() { return false },
            }
        }
    };
    let input = async {
        while let Some(Ok(m)) = from_page.next().await {
            match m {
                Message::Binary(b) => {
                    if to_docker.write_all(&b).await.is_err() || to_docker.flush().await.is_err() {
                        // The command ended; its last output still comes.
                        std::future::pending::<()>().await;
                    }
                }
                Message::Text(t) => {
                    let v: Value = serde_json::from_str(&t).unwrap_or_default();
                    if let (Some(c), Some(pid)) = (v["hup"]["container"].as_str().filter(|c| is_id(c)), v["hup"]["pid"].as_u64().filter(|p| *p > 1)) {
                        hup = Some((c.to_owned(), pid));
                    }
                }
                Message::Close(_) => break,
                _ => {}
            }
        }
    };
    let ended = tokio::select! {
        e = output => e,
        () = input => false,
    };
    if let (false, Some((container, pid))) = (ended, hup) {
        let _ = hang_up(ep, &container, pid).await;
    }
}

/// Docker leaves a shell running when its terminal goes away; end it as a
/// closed terminal window would.
async fn hang_up(ep: &Endpoint, container: &str, pid: u64) -> Result<(), String> {
    let cmd = json!({ "Cmd": ["sh", "-c", "kill -HUP \"$1\"", "sh", pid.to_string()] });
    let res = docker::send(ep, docker::build(Method::POST, &format!("/containers/{container}/exec"), Some(cmd.to_string()))?).await?;
    let body = res.into_body().collect().await.map_err(|e| e.to_string())?.to_bytes();
    let v: Value = serde_json::from_slice(&body).map_err(|e| e.to_string())?;
    let id = v["Id"].as_str().ok_or("no exec")?;
    docker::send(ep, docker::build(Method::POST, &format!("/exec/{id}/start"), Some(json!({ "Detach": true }).to_string()))?).await?;
    Ok(())
}
