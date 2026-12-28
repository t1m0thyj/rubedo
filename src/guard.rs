//! Who may talk to the server. The Docker socket is root on the host, and any
//! website a visitor has open can send requests to a server on their network,
//! so requests other sites make are refused, with or without a password.

use crate::config::Config;
use axum::{
    body::Body,
    http::{header, HeaderMap, HeaderValue, Method, Response, StatusCode},
};
use base64::{engine::general_purpose::STANDARD, Engine};
use std::net::{IpAddr, Ipv6Addr};

const COOKIE: &str = "rubedo";

pub struct Guard {
    hosts: Vec<String>,
    auth: Option<Auth>,
}

struct Auth {
    basic: String,
    /// Stands in for the password where a browser won't send it (Safari's
    /// WebSockets); new at every start.
    session: String,
}

pub enum Verdict {
    Pass,
    /// Signed in with the password: hand out the session cookie.
    PassWithCookie(HeaderValue),
    Refuse(Response<Body>),
}

impl Guard {
    pub fn new(c: &Config) -> Self {
        let auth = c.auth.as_ref().map(|a| {
            let mut r = [0u8; 32];
            getrandom::fill(&mut r).expect("the system's random source");
            Auth { basic: STANDARD.encode(a), session: r.iter().map(|b| format!("{b:02x}")).collect() }
        });
        Self { hosts: c.hosts.clone(), auth }
    }

    pub fn check(&self, method: &Method, path: &str, h: &HeaderMap) -> Verdict {
        let get = |n: header::HeaderName| h.get(n).and_then(|v| v.to_str().ok());
        let host = get(header::HOST).unwrap_or("");
        // DNS rebinding: a site's own name pointed at this server's address.
        // With a password the browser has none to send for that name.
        if self.auth.is_none() && !self.known_host(host) {
            return Verdict::Refuse(plain(
                StatusCode::FORBIDDEN,
                &format!(
                    "rubedo doesn't answer to the name \"{}\".\nTo open it under this name, set RUBEDO_HOSTS={0} or a password in RUBEDO_AUTH.\n",
                    name_of(host).chars().filter(|c| c.is_ascii_graphic()).take(253).collect::<String>()
                ),
            ));
        }
        if !self.same_site(method, path, host, get(header::ORIGIN), h) {
            return Verdict::Refuse(plain(StatusCode::FORBIDDEN, "Requests from other sites are refused.\n"));
        }
        let Some(auth) = &self.auth else { return Verdict::Pass };
        let cookie = h
            .get_all(header::COOKIE)
            .iter()
            .filter_map(|v| v.to_str().ok())
            .flat_map(|v| v.split(';'))
            .filter_map(|c| c.trim().split_once('='))
            .any(|(k, v)| k == COOKIE && same(v, &auth.session));
        if cookie {
            return Verdict::Pass;
        }
        if get(header::AUTHORIZATION).and_then(|v| v.split_once(' ')).is_some_and(|(k, v)| k.eq_ignore_ascii_case("basic") && same(v.trim(), &auth.basic)) {
            let c = format!("{COOKIE}={}; Path=/; HttpOnly; SameSite=Strict", auth.session);
            return Verdict::PassWithCookie(HeaderValue::from_str(&c).expect("ascii"));
        }
        let mut r = plain(StatusCode::UNAUTHORIZED, "Sign in to use rubedo.\n");
        r.headers_mut().insert(header::WWW_AUTHENTICATE, HeaderValue::from_static("Basic realm=\"rubedo\", charset=\"UTF-8\""));
        Verdict::Refuse(r)
    }

    fn listed(&self, name: &str) -> bool {
        self.hosts.iter().any(|h| h == "*" || h == name)
    }

    /// Names no outsider can point here: addresses, and names only a local network has.
    fn known_host(&self, host: &str) -> bool {
        let name = name_of(host);
        !name.is_empty()
            && (name.parse::<IpAddr>().is_ok()
                || name.trim_matches(['[', ']']).parse::<Ipv6Addr>().is_ok()
                || !name.contains('.')
                || [".localhost", ".local", ".lan", ".internal", ".home.arpa"].iter().any(|s| name.ends_with(s))
                || self.listed(&name))
    }

    fn same_site(&self, method: &Method, path: &str, host: &str, origin: Option<&str>, h: &HeaderMap) -> bool {
        let safe = matches!(*method, Method::GET | Method::HEAD) && !h.contains_key(header::UPGRADE);
        if let Some(o) = origin {
            let at = o.split_once("://").map_or("", |(_, a)| a);
            if at.eq_ignore_ascii_case(host) && !at.is_empty() {
                return true;
            }
            // Behind a proxy that rewrites Host, the page's own name differs from it.
            let name = name_of(at);
            return !name.is_empty() && self.hosts.contains(&name);
        }
        match h.get("sec-fetch-site").and_then(|v| v.to_str().ok()) {
            // Following a link here is fine; fetching the API from there isn't.
            Some("cross-site" | "same-site") => safe && path == "/",
            _ => true,
        }
    }
}

/// The name in a Host or an origin's authority, without its port, in lower case.
fn name_of(host: &str) -> String {
    let h = match host.rfind(':') {
        Some(i) if !host[i..].contains(']') && (host.starts_with('[') || host.matches(':').count() == 1) => &host[..i],
        _ => host,
    };
    h.trim_end_matches('.').to_ascii_lowercase()
}

/// Compares in a time that doesn't tell how much matched.
fn same(a: &str, b: &str) -> bool {
    a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0, |d, (x, y)| d | (x ^ y)) == 0
}

fn plain(status: StatusCode, text: &str) -> Response<Body> {
    let mut r = Response::new(Body::from(text.to_owned()));
    *r.status_mut() = status;
    r.headers_mut().insert(header::CONTENT_TYPE, HeaderValue::from_static("text/plain; charset=utf-8"));
    r
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::Endpoint;

    fn guard(auth: Option<&str>, hosts: &[&str]) -> Guard {
        Guard::new(&Config {
            compose_image: None,
            projects: None,
            listen: "127.0.0.1:1".parse().unwrap(),
            docker: Endpoint::Unix("/x".into()),
            auth: auth.map(Into::into),
            hosts: hosts.iter().map(|h| h.to_string()).collect(),
        })
    }

    fn status(g: &Guard, m: Method, path: &str, h: &[(&'static str, &str)]) -> u16 {
        let mut map = HeaderMap::new();
        for (k, v) in h {
            map.insert(*k, HeaderValue::from_str(v).unwrap());
        }
        match g.check(&m, path, &map) {
            Verdict::Refuse(r) => r.status().as_u16(),
            _ => 200,
        }
    }

    #[test]
    fn hosts() {
        let g = guard(None, &["docker.example.com"]);
        for ok in
            ["localhost:8080", "127.0.0.1", "192.168.1.5:8080", "[::1]:8080", "[::1]", "nas", "nas:80", "nas.local", "a.localhost", "docker.example.com:443", "Docker.Example.com."]
        {
            assert_eq!(status(&g, Method::GET, "/", &[("host", ok)]), 200, "{ok}");
        }
        for bad in ["evil.com", "evil.com:8080", "", "example.com", "127.0.0.1.evil.com", "local.evil.com"] {
            assert_eq!(status(&g, Method::GET, "/", &[("host", bad)]), 403, "{bad}");
        }
    }

    #[test]
    fn other_sites() {
        let g = guard(None, &["docker.example.com"]);
        let at = ("host", "localhost:8080");
        assert_eq!(status(&g, Method::POST, "/containers/x/start", &[at, ("origin", "http://localhost:8080")]), 200);
        assert_eq!(status(&g, Method::POST, "/containers/x/start", &[at, ("origin", "https://docker.example.com")]), 200);
        assert_eq!(status(&g, Method::POST, "/containers/x/start", &[at]), 200, "curl");
        for o in ["http://evil.com", "null", "http://localhost:9999"] {
            assert_eq!(status(&g, Method::POST, "/containers/x/start", &[at, ("origin", o)]), 403, "{o}");
            assert_eq!(status(&g, Method::GET, "/ws", &[at, ("origin", o), ("upgrade", "websocket")]), 403, "{o}");
        }
        assert_eq!(status(&g, Method::GET, "/", &[at, ("sec-fetch-site", "cross-site")]), 200, "a link");
        assert_eq!(status(&g, Method::GET, "/containers/json", &[at, ("sec-fetch-site", "cross-site")]), 403);
        assert_eq!(status(&g, Method::POST, "/", &[at, ("sec-fetch-site", "same-site")]), 403);
    }

    #[test]
    fn password() {
        let g = guard(Some("me:pa:ss"), &[]);
        let at = ("host", "docker.example.com");
        let basic = |s: &str| format!("Basic {}", STANDARD.encode(s));
        assert_eq!(status(&g, Method::GET, "/", &[at]), 401);
        assert_eq!(status(&g, Method::GET, "/", &[at, ("authorization", &basic("me:wrong"))]), 401);
        assert_eq!(status(&g, Method::GET, "/", &[at, ("authorization", &basic("me:pa:ss"))]), 200);
        assert_eq!(status(&g, Method::GET, "/", &[at, ("cookie", "rubedo=x")]), 401);
        let c = format!("a=b; rubedo={}", g.auth.as_ref().unwrap().session);
        assert_eq!(status(&g, Method::GET, "/", &[at, ("cookie", &c)]), 200);
        assert_eq!(status(&g, Method::POST, "/", &[at, ("cookie", &c), ("origin", "http://evil.com")]), 403, "a password doesn't excuse another site");
    }
}
