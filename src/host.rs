//! `/api/host`: what the Docker API doesn't tell, from /proc: the host's memory
//! and CPU in use (a container's /proc shows the host's), and rubedo's own.

use crate::config::Endpoint;
use serde_json::{json, Value};
use std::fs::read_to_string;

/// The number after `key` in a `key: 123 kB` file.
fn field(text: &str, key: &str) -> Option<u64> {
    text.lines().find_map(|l| l.strip_prefix(key)?.strip_prefix(':')?.split_whitespace().next()?.parse().ok())
}

/// The container rubedo runs in, by the files Docker mounts into each.
fn container(mountinfo: &str) -> Option<&str> {
    // A mounted folder of the user's may be called containers too.
    let id = |s: &str| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit());
    mountinfo.split("/containers/").skip(1).filter_map(|s| s.split('/').next()).find(|s| id(s))
}

pub fn stats(docker: &Endpoint, compose_image: Option<&str>, projects: Option<&str>) -> Value {
    // On a unix socket the engine is on this machine, so its /proc is the one to read.
    let socket = if let Endpoint::Unix(path) = docker { Some(path) } else { None };
    let local = socket.is_some();
    let kib = |v: Option<u64>| v.map(|v| v * 1024);
    let host = local.then(|| {
        let mem = read_to_string("/proc/meminfo").ok()?;
        let stat = read_to_string("/proc/stat").ok()?;
        let (total, idle) = cpu(&stat)?;
        Some(json!({ "mem_total": kib(field(&mem, "MemTotal")), "mem_available": kib(field(&mem, "MemAvailable")), "cpu_total": total, "cpu_idle": idle }))
    });
    let status = read_to_string("/proc/self/status").unwrap_or_default();
    let own = read_to_string("/proc/self/stat").unwrap_or_default();
    let mounts = read_to_string("/proc/self/mountinfo").unwrap_or_default();
    let docker = json!({ "socket": socket, "container": container(&mounts), "compose_image": compose_image, "projects": projects });
    json!({ "version": env!("CARGO_PKG_VERSION"), "docker": docker, "host": host.flatten(), "self": { "rss": kib(field(&status, "VmRSS")), "cpu": own_ticks(&own) } })
}

/// Clock ticks since boot over all CPUs: all, and idle.
fn cpu(stat: &str) -> Option<(u64, u64)> {
    let n: Vec<u64> = stat.lines().next()?.strip_prefix("cpu ")?.split_whitespace().filter_map(|v| v.parse().ok()).collect();
    // user nice system idle iowait irq softirq steal; guest time is in user's already.
    Some((n.iter().take(8).sum(), n.get(3)? + n.get(4)?))
}

/// This process's user and system ticks. Its name, in brackets, may hold spaces.
fn own_ticks(stat: &str) -> Option<u64> {
    let f: Vec<&str> = stat.rsplit_once(')')?.1.split_whitespace().collect();
    Some(f.get(11)?.parse::<u64>().ok()? + f.get(12)?.parse::<u64>().ok()?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_proc() {
        assert_eq!(field("MemTotal:       16 kB\nMemAvailable:  8 kB\n", "MemAvailable"), Some(8));
        assert_eq!(cpu("cpu  1 2 3 4 5 6 7 8 9 9\ncpu0 1"), Some((36, 9)));
        let id = "a".repeat(64);
        assert_eq!(container(&format!("1 2 8:1 /var/lib/docker/containers/{id}/hostname /etc/hostname rw")), Some(id.as_str()));
        assert_eq!(container(&format!("1 2 8:1 /volume1/containers/web /web rw\n1 2 8:1 /containers/{id}/hostname /etc/hostname rw")), Some(id.as_str()));
        assert_eq!(container("1 2 8:1 / / rw"), None);
        assert_eq!(own_ticks("7 (a b) c) S 1 2 3 4 5 6 7 8 9 10 40 2 0"), Some(42));
    }
}
