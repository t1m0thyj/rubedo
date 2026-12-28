//! The page and what it loads, built and gzipped by build.rs.

use axum::{
    body::Body,
    http::{header, HeaderMap, HeaderValue, Response, StatusCode},
};
use rust_embed::RustEmbed;
use std::{borrow::Cow, io::Read};

#[derive(RustEmbed)]
#[folder = "$OUT_DIR/site"]
struct Site;

/// The asset at `path`, or `None` when there is none.
pub fn get(path: &str, h: &HeaderMap) -> Option<Response<Body>> {
    let name = if path == "/" { "index.html" } else { path.strip_prefix('/')? };
    let file = Site::get(&format!("{name}.gz"))?;
    let kind = match name.rsplit_once('.').map_or("", |(_, e)| e) {
        "html" => "text/html; charset=utf-8",
        "js" => "text/javascript; charset=utf-8",
        "json" => "application/json",
        "webmanifest" => "application/manifest+json",
        "svg" => "image/svg+xml",
        _ => "text/plain; charset=utf-8",
    };
    let etag = format!("\"{}\"", file.metadata.sha256_hash()[..12].iter().map(|b| format!("{b:02x}")).collect::<String>());
    let has = |n: header::HeaderName, what: &str| h.get(n).and_then(|v| v.to_str().ok()).is_some_and(|v| v.contains(what));
    let mut r = if has(header::IF_NONE_MATCH, &etag) {
        let mut r = Response::new(Body::empty());
        *r.status_mut() = StatusCode::NOT_MODIFIED;
        r
    } else if has(header::ACCEPT_ENCODING, "gzip") {
        let mut r = Response::new(match file.data {
            Cow::Borrowed(b) => Body::from(b),
            Cow::Owned(v) => Body::from(v),
        });
        r.headers_mut().insert(header::CONTENT_ENCODING, HeaderValue::from_static("gzip"));
        r
    } else {
        let mut plain = Vec::new();
        flate2::read::GzDecoder::new(&file.data[..]).read_to_end(&mut plain).ok()?;
        Response::new(Body::from(plain))
    };
    let out = r.headers_mut();
    for (k, v) in [
        (header::CONTENT_TYPE, kind),
        (header::CACHE_CONTROL, "no-cache"),
        (header::VARY, "Accept-Encoding"),
        (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        (header::X_FRAME_OPTIONS, "DENY"),
        (header::REFERRER_POLICY, "no-referrer"),
        (header::CONTENT_SECURITY_POLICY, "frame-ancestors 'none'"),
    ] {
        out.insert(k, HeaderValue::from_static(v));
    }
    out.insert(header::ETAG, HeaderValue::from_str(&etag).ok()?);
    Some(r)
}
