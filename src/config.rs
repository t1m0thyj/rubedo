//! Settings, all from the environment.

use std::net::SocketAddr;

pub const DEFAULT_LISTEN: &str = "0.0.0.0:8080";
const DEFAULT_SOCKET: &str = "/var/run/docker.sock";

/// Where the Docker Engine API is.
#[derive(Clone, Debug, PartialEq)]
pub enum Endpoint {
    Unix(String),
    Tcp(String),
}

impl Endpoint {
    /// Reads a `DOCKER_HOST` value, as the docker command does.
    pub fn parse(v: &str) -> Result<Self, String> {
        let v = v.trim();
        if v.is_empty() {
            return Ok(Self::Unix(DEFAULT_SOCKET.into()));
        }
        if let Some(path) = v.strip_prefix("unix://") {
            return if path.starts_with('/') { Ok(Self::Unix(path.into())) } else { Err(format!("{v}: a unix socket needs an absolute path")) };
        }
        if v.starts_with('/') {
            return Ok(Self::Unix(v.into()));
        }
        if let Some(addr) = v.strip_prefix("tcp://").or_else(|| v.strip_prefix("http://")) {
            let addr = addr.trim_end_matches('/');
            if addr.is_empty() || addr.contains('/') {
                return Err(format!("{v}: expected tcp://host:port"));
            }
            let has_port = addr.rsplit_once(':').is_some_and(|(_, p)| p.parse::<u16>().is_ok());
            return Ok(Self::Tcp(if has_port { addr.into() } else { format!("{addr}:2375") }));
        }
        Err(format!("{v}: only unix:// and tcp:// (without TLS) are supported"))
    }
}

pub struct Config {
    pub listen: SocketAddr,
    pub docker: Endpoint,
    /// `user:password` for HTTP Basic sign-in; none when unset.
    pub auth: Option<String>,
    /// More host names the UI may be opened under; `*` allows any.
    pub hosts: Vec<String>,
    /// The image with docker compose, for compose files; `docker:cli` when unset.
    pub compose_image: Option<String>,
    /// A folder on the Docker host with a folder for each Compose project.
    pub projects: Option<String>,
}

impl Config {
    pub fn from_env() -> Result<Self, String> {
        let var = |k: &str| std::env::var(k).ok().map(|v| v.trim().to_owned()).filter(|v| !v.is_empty());
        let auth = var("RUBEDO_AUTH");
        if auth.as_deref().is_some_and(|a| a.split_once(':').is_none_or(|(u, p)| u.is_empty() || p.is_empty())) {
            return Err("RUBEDO_AUTH must be user:password".into());
        }
        let projects = var("RUBEDO_PROJECTS");
        if projects.as_deref().is_some_and(|p| p.trim_matches('/').is_empty() || !(p.starts_with('/') || p.as_bytes().get(1) == Some(&b':'))) {
            return Err("RUBEDO_PROJECTS must be a folder's full path on the Docker host, such as /opt/stacks".into());
        }
        let listen = var("RUBEDO_LISTEN").unwrap_or_else(|| DEFAULT_LISTEN.into());
        Ok(Self {
            listen: listen.parse().map_err(|_| format!("RUBEDO_LISTEN={listen}: expected address:port"))?,
            docker: Endpoint::parse(&var("DOCKER_HOST").unwrap_or_default()).map_err(|e| format!("DOCKER_HOST={e}"))?,
            auth,
            compose_image: var("RUBEDO_COMPOSE_IMAGE"),
            projects,
            hosts: var("RUBEDO_HOSTS").unwrap_or_default().split(',').map(|h| h.trim().to_ascii_lowercase()).filter(|h| !h.is_empty()).collect(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn docker_host() {
        let unix = |p: &str| Ok(Endpoint::Unix(p.into()));
        assert_eq!(Endpoint::parse(""), unix("/var/run/docker.sock"));
        assert_eq!(Endpoint::parse("unix:///run/user/1000/docker.sock"), unix("/run/user/1000/docker.sock"));
        assert_eq!(Endpoint::parse("tcp://proxy:2375"), Ok(Endpoint::Tcp("proxy:2375".into())));
        assert_eq!(Endpoint::parse("tcp://proxy"), Ok(Endpoint::Tcp("proxy:2375".into())));
        for bad in ["ssh://host", "unix://relative", "tcp://", "npipe:////./pipe/docker_engine"] {
            assert!(Endpoint::parse(bad).is_err(), "{bad}");
        }
    }
}
