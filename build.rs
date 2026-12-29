//! Builds the page from Kiri's own files (`ui/kiri`, unchanged), rubedo's
//! (`ui/web`) and wterm, and gzips everything into `$OUT_DIR/site`, which
//! rust-embed puts into the binary.

use base64::{engine::general_purpose::STANDARD, Engine};
use flate2::{write::GzEncoder, Compression};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    io::Write,
    path::Path,
};

include!("ui/patches.rs");

#[allow(dead_code)]
mod brands {
    include!("ui/kiri/brands.rs");
}

/// What an image of a brand is for in a Compose project (Kiri's composetech.rs).
const ROLES: &[(&str, &str)] = &[
    ("Cache", "redis"),
    ("Database", "arangodb clickhouse cockroachlabs couchbase etcd influxdb mariadb mongodb mysql neo4j postgresql qdrant surrealdb timescale"),
    ("Metrics", "grafana opentelemetry prometheus"),
    ("Proxy", "caddy envoyproxy kong nginx traefikproxy"),
    ("Queue", "apachekafka apachepulsar natsdotio rabbitmq"),
    ("Search", "apachesolr elasticsearch meilisearch opensearch"),
    ("Storage", "minio"),
];

fn main() {
    println!("cargo:rerun-if-changed=ui");
    println!("cargo:rerun-if-changed=build.rs");
    let site = Path::new(&std::env::var("OUT_DIR").unwrap()).join("site");
    let _ = fs::remove_dir_all(&site);
    fs::create_dir_all(site.join("lang")).unwrap();
    let put = |name: &str, bytes: &[u8]| {
        let mut gz = GzEncoder::new(Vec::new(), Compression::best());
        gz.write_all(bytes).unwrap();
        fs::write(site.join(format!("{name}.gz")), gz.finish().unwrap()).unwrap();
    };

    let mut keys = BTreeSet::new();
    let mut langs = Vec::new();
    for f in fs::read_dir("ui/kiri/lang").unwrap() {
        let path = f.unwrap().path();
        let words: BTreeMap<String, Value> = serde_json::from_str(&read(path.to_str().unwrap())).unwrap_or_else(|e| panic!("{}: {e}", path.display()));
        put(&format!("lang/{}", path.file_name().unwrap().to_str().unwrap()), serde_json::to_string(&words).unwrap().as_bytes());
        langs.push(path.file_stem().unwrap().to_str().unwrap().to_owned());
        keys.extend(words.into_keys());
    }
    assert!(!langs.is_empty(), "no languages in ui/kiri/lang");

    put("index.html", page(&keys).as_bytes());
    put("app.webmanifest", manifest().as_bytes());
    put("wterm.js", read("ui/wterm/wterm.js").as_bytes());
    put("brands.json", brands_json().as_bytes());
    let notices = [("Rubedo and Kiri", "LICENSE"), ("Attribution", "NOTICE"), ("wterm", "ui/wterm/LICENSE")];
    put("licenses.txt", notices.map(|(n, f)| format!("=== {n} ===\n\n{}\n", read(f))).concat().as_bytes());
}

fn read(path: &str) -> String {
    fs::read_to_string(path).unwrap_or_else(|e| panic!("{path}: {e}")).replace("\r\n", "\n")
}

fn once(page: &str, what: &str, why: &str) -> Result<usize, String> {
    match page.matches(what).count() {
        1 => Ok(page.find(what).unwrap()),
        n => Err(format!("{why}: found {n} times in Kiri's page, not once:\n    {what}")),
    }
}

/// Kiri's page with every patch made, or all those that no longer fit.
fn patched(mut page: String) -> String {
    let mut bad = Vec::new();
    for (why, from, to) in PATCHES {
        match once(&page, from, why) {
            Ok(at) => page.replace_range(at..at + from.len(), to),
            Err(e) => bad.push(e),
        }
    }
    for (why, start, end, to) in CUTS {
        match once(&page, start, why).and_then(|a| Ok((a, a + page[a..].find(end).ok_or_else(|| format!("{why}: the end isn't there:\n    {end}"))?))) {
            Ok((a, b)) => page.replace_range(a..b, to),
            Err(e) => bad.push(e),
        }
    }
    if !bad.is_empty() {
        eprintln!("\n{} of {} patches in ui/patches.rs don't fit ui/kiri/index.html:\n\n  {}\n", bad.len(), PATCHES.len() + CUTS.len(), bad.join("\n\n  "));
        std::process::exit(1);
    }
    page
}

fn page(keys: &BTreeSet<String>) -> String {
    let mut page = without_comments(&patched(read("ui/kiri/index.html")));
    // In a <script>, `</` could end it.
    let words = json!({ "en": keys }).to_string().replace("</", "<\\/");
    let script = ["terminal", "compose", "details", "builds", "updates", "bridge"].map(|f| read(&format!("ui/web/{f}.js"))).join("\n");
    let style = format!("{}\n{}", read("ui/wterm/terminal.css"), read("ui/web/web.css"));
    for (slot, with) in [
        ("/*ICONS*/", read("ui/kiri/icons.js")),
        ("/*LANGSTEP*/", read("ui/kiri/langstep.js")),
        ("/*XTERM_CSS*/", style),
        ("/*XTERM_JS*/", script),
        ("/*LANG*/", String::new()),
        ("/*STRINGS*/{}", words),
        // Parts of Kiri with nothing behind them on Docker; the page does without.
        ("/*MACHINES_JS*/", String::new()),
        ("/*PLUGINS_JS*/", String::new()),
        ("<script>/*CONFETTI_JS*/</script>", String::new()),
    ] {
        let at = once(&page, slot, "a slot").unwrap_or_else(|e| panic!("{e}"));
        page.replace_range(at..at + slot.len(), &with);
    }
    // Only the scripts the page was built with run, never one markup brings in.
    let hashes: Vec<String> = page.split("<script>").skip(1).map(|s| format!("'sha256-{}'", STANDARD.encode(Sha256::digest(s.split("</script>").next().unwrap())))).collect();
    let at = once(&page, "/*SCRIPT_HASHES*/", "a slot").unwrap_or_else(|e| panic!("{e}"));
    page.replace_range(at..at + "/*SCRIPT_HASHES*/".len(), &hashes.join(" "));
    page
}

/// Drops comments for whoever reads Kiri's source: the main stylesheet's, and
/// the script's whole-line `// ` ones (as Kiri's assemble.rs does).
fn without_comments(page: &str) -> String {
    let start = page.find("<style>").unwrap();
    let end = start + page[start..].find("</style>").unwrap();
    let mut out = page[..start].to_owned();
    let mut css = &page[start..end];
    while let Some(i) = css.find("/*") {
        let j = i + css[i..].find("*/").unwrap() + 2;
        out.push_str(&css[..i]);
        css = &css[j..];
    }
    out.push_str(css);
    out.extend(page[end..].split_inclusive('\n').filter(|l| !l.trim_start().starts_with("// ")));
    out
}

/// What a browser needs to install the page as an app, with the page's own icon.
fn manifest() -> String {
    let page = patched(read("ui/kiri/index.html"));
    let icon = page.split_once("<link rel=\"icon\" href=\"").and_then(|(_, r)| r.split_once('"')).expect("the page's icon").0;
    json!({
        "id": "/", "name": "Rubedo", "short_name": "Rubedo", "description": "Docker in the browser",
        "start_url": "/", "scope": "/", "display": "standalone", "background_color": "#0F1419", "theme_color": "#121920",
        "icons": [{ "src": icon, "type": "image/svg+xml", "sizes": "any" }],
    })
    .to_string()
}

fn brands_json() -> String {
    let brands: BTreeMap<_, _> = brands::BRANDS.iter().map(|(slug, hex, path)| (slug, [hex, path])).collect();
    let images: BTreeMap<_, _> = brands::IMAGES.iter().copied().collect();
    let roles: BTreeMap<_, _> = ROLES.iter().flat_map(|(role, slugs)| slugs.split(' ').map(move |s| (s, role))).collect();
    json!({ "brands": brands, "images": images, "roles": roles }).to_string()
}
