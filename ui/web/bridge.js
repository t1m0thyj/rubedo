/* Kiri's window asks its app for things with send(cmd, …) and hears back
   through window.kiri.on(event). This is that app, in the browser: it answers
   the same commands with the Docker Engine API, which rubedo passes on.

   Commands with nothing behind them on a standard engine (Kubernetes,
   machines, USB, Share, Forge builds, updates…) are ignored, or get the empty
   answer Kiri itself gives when a feature is off. */
"use strict";
const pagePrefs = () => prefs; // The page's own, which the one below hides.
const Rubedo = (() => {
  window.KIRI_OS = "linux"; // Ctrl shortcuts, and no Mac or Windows wording.
  const mac = /Mac|iPhone|iPad/.test(navigator.platform);
  const PREFS = "rubedo.prefs", LOGINS = "rubedo.logins";
  const stored = (area, key) => { try { return JSON.parse(area.getItem(key)) || {}; } catch { return {}; } };
  const store = (area, key, v) => { try { area.setItem(key, JSON.stringify(v)); } catch { /* private window: this visit only */ } };
  // Settings that would only advertise a change in Kiri's own window start as seen.
  const prefs = { listLayoutSeen: true, ...stored(localStorage, PREFS) };
  window.KIRI_LANG = { os: [...(navigator.languages || [navigator.language || "en"])], pick: prefs.lang || "system" };

  const emit = (type, e = {}) => {
    window.kiri.on({ type, ...e });
    if (type === "lists" && asked) { composeprojects(asked); asked = null; }
    if (type === "lists" || type === "composeprojects" || type === "builds") arrive();
  };
  const say = (kind, text, more = {}) => emit("notice", { kind, text, ...more });
  const enc = encodeURIComponent;
  // Not a relative address: opened as http://user:password@…, the page couldn't fetch one.
  const url = (path) => location.origin + path;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const bare = (name) => String(name || "").replace(/^\//, "");
  const text = (e) => String(e?.message || e);

  /* ---- The Docker API ---- */

  class ApiError extends Error { constructor(message, status) { super(message); this.status = status; } }

  async function call(method, path, body, { headers = {}, signal } = {}) {
    let r;
    try {
      r = await fetch(url(path), { method, signal, headers: body === undefined ? headers : { "Content-Type": "application/json", ...headers }, body: body === undefined || body instanceof Blob ? body : JSON.stringify(body) });
    } catch (e) {
      if (e.name === "AbortError") throw e;
      throw new ApiError("Can't reach rubedo", 0);
    }
    if (!r.ok) {
      const t = await r.text().catch(() => "");
      let m = t.trim();
      try { m = JSON.parse(t).message || m; } catch { /* plain text */ }
      throw new ApiError(m || `Docker answered ${r.status}`, r.status);
    }
    return r;
  }
  const json = async (method, path, body) => { const t = await (await call(method, path, body)).text(); return t ? JSON.parse(t) : null; };
  const get = (path) => json("GET", path);
  const post = (path, body) => json("POST", path, body);

  /* A long answer or a command's terminal, over /ws (ws.rs). `done` resolves
     when it ends and rejects when it fails or breaks off. */
  function open(first, onData) {
    const ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`);
    ws.binaryType = "arraybuffer";
    let closed = false, status = 0, over = false, early = [], errBody = "";
    const td = new TextDecoder();
    const h = {
      close() { closed = true; ws.close(); },
      send(v) { if (ws.readyState === 1 && !early) ws.send(v); else early?.push(v); },
    };
    h.done = new Promise((ok, no) => {
      ws.onopen = () => { ws.send(JSON.stringify(first)); };
      ws.onmessage = (ev) => {
        if (closed) return;
        if (typeof ev.data !== "string") {
          if (status >= 400) errBody += td.decode(ev.data, { stream: true });
          else onData(new Uint8Array(ev.data));
          return;
        }
        const m = JSON.parse(ev.data);
        if (m.status) { status = m.status; for (const v of early || []) ws.send(v); early = null; }
        if (m.error) { over = true; no(new ApiError(m.error, status || 502)); }
        if (m.end) {
          over = true;
          if (status < 400) return ok();
          let msg = errBody.trim();
          try { msg = JSON.parse(errBody).message || msg; } catch { /* plain text */ }
          no(new ApiError(msg || `Docker answered ${status}`, status));
        }
      };
      ws.onclose = () => { early = null; if (!over) closed ? ok() : no(new ApiError("The connection to rubedo broke off", 0)); };
    });
    h.done.catch(() => {});
    return h;
  }
  const stream = (path, onData, more = {}) => open({ op: "http", method: "GET", path, ...more }, onData);

  /* Lines of JSON as they come. */
  function jsonLines(each) {
    const td = new TextDecoder();
    let buf = "";
    return (bytes) => {
      buf += td.decode(bytes, { stream: true });
      for (let i; (i = buf.indexOf("\n")) >= 0;) { const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (l) each(JSON.parse(l)); }
    };
  }

  /* Without a terminal, output comes in frames: [stream, 0, 0, 0, length ×4], bytes. */
  function demux(each) {
    let buf = new Uint8Array(0);
    return (bytes) => {
      const b = new Uint8Array(buf.length + bytes.length);
      b.set(buf); b.set(bytes, buf.length);
      let at = 0;
      while (b.length - at >= 8) {
        const n = new DataView(b.buffer, at + 4, 4).getUint32(0);
        if (b.length - at - 8 < n) break;
        each(b[at] === 2, b.subarray(at + 8, at + 8 + n));
        at += 8 + n;
      }
      buf = b.slice(at);
    };
  }

  /* Runs a command in a container and waits for it. */
  async function exec(id, cmd, { user, env, onText } = {}) {
    const x = await post(`/containers/${enc(id)}/exec`, { Cmd: cmd, AttachStdout: true, AttachStderr: true, ...(user ? { User: user } : {}), ...(env ? { Env: env } : {}) });
    let output = "";
    const td = [new TextDecoder(), new TextDecoder()];
    await open({ op: "exec", id: x.Id, tty: false }, demux((err, b) => { const t = td[+err].decode(b, { stream: true }); output += t; onText?.(t); })).done;
    const { ExitCode } = await get(`/exec/${x.Id}/json`);
    return { code: ExitCode, output };
  }

  /* ---- The lists, the engine's state ---- */

  let engine = null;   // /version and /info while the engine answers
  let last = null;     // the last lists
  let events = null, starting = null, retry = 1000, listTimer = 0, listing = null, again = false;

  const brands = (() => { let p; return () => (p ??= fetch(url("/brands.json")).then((r) => r.json()).catch(() => { p = null; return { brands: {}, images: {}, roles: {} }; })); })();
  const repoOf = (name) => { const n = String(name || "").split("@")[0], i = n.lastIndexOf(":"); return i > n.lastIndexOf("/") ? n.slice(0, i) : n; };
  const own = (o, k) => (Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined);
  const slugOf = (b, name) => { const repo = repoOf(name); return own(b.images, repo) || own(b.images, repo.split("/").pop()); };
  const iconOf = (b, name) => own(b.brands, slugOf(b, name) || "") || null;

  /* What Docker's lists leave out of a container or an image (details.js).
     Each is asked once, and again after an event about it. */
  const details = new Map();
  async function ask(kind, items, key) {
    const keys = new Map(items.map((x) => [`${kind}/${key(x)}`, x.Id])), todo = [...keys].filter(([k]) => !details.has(k));
    for (const k of details.keys()) if (k.startsWith(`${kind}/`) && !keys.has(k)) details.delete(k);
    await Promise.all([0, 1, 2, 3, 4].map(async () => {
      for (let t; (t = todo.pop());) {
        const mine = {}; // An event meanwhile takes it out, and what was read is old.
        details.set(t[0], mine);
        try { Object.assign(mine, RubedoDetails[kind](await get(`/${kind}s/${enc(t[1])}/json`))); } catch { if (details.get(t[0]) === mine) details.delete(t[0]); }
      }
    }));
    return (x) => details.get(`${kind}/${key(x)}`) || {};
  }
  function forget({ Type, Action = "", Actor }) {
    if (Type === "container" && !Action.startsWith("health_status")) for (const k of details.keys()) if (k.startsWith(`container/${Actor?.ID}`)) details.delete(k);
    if (Type === "image" && /^(pull|tag|load|import)$/.test(Action)) for (const k of details.keys()) if (k.startsWith("image/")) details.delete(k);
  }
  const imageKey = (i) => `${i.Id} ${(i.RepoTags || []).join()}`;
  async function describeImages(images) {
    const of = await ask("image", images, imageKey);
    let news = false;
    for (const i of images) { const { pulled } = of(i); if (pulled && i.Pulled !== pulled) { i.Pulled = pulled; news = true; } }
    if (last?.images !== images) return;
    if (news) emit("lists", last);
    if (images.length && ui.view === "compose" && cmp.list) composeprojects({}); // Now known: what each service is written in.
  }

  /* Now, or once the read under way is done: never two at a time. */
  async function lists() {
    clearTimeout(listTimer); listTimer = 0;
    if (listing) { again = true; return listing; }
    listing = (async () => {
      do {
        again = false;
        const [all, images, volumes, networks, b] = await Promise.all([get("/containers/json?all=1"), get("/images/json"), get("/volumes"), get("/networks"), brands()]);
        const containers = all.filter((c) => !c.Labels?.[projectFiles.HELPER]);
        for (const c of containers) c.icon = iconOf(b, c.Image);
        for (const i of images) i.icon = iconOf(b, i.RepoTags?.[0] || i.RepoDigests?.[0]);
        const of = await ask("container", containers, (c) => `${c.Id} ${c.State}`);
        for (const c of containers) Object.assign(c, of(c));
        for (const i of images) i.Pulled = details.get(`image/${imageKey(i)}`)?.pulled;
        last = { containers, images, volumes: volumes.Volumes || [], networks };
        emit("lists", last);
        describeImages(images);
        vm();
      } while (again);
    })();
    try { await listing; } finally { listing = null; }
  }
  const soon = (ms = 60) => { listTimer ||= setTimeout(() => { listTimer = 0; lists().catch(lost); }, ms); };
  const relist = () => lists().catch(lost);

  /* The engine went away (or was never there): say so once, and keep trying. */
  function lost(e) {
    if (e?.status > 0 && e.status !== 502 && e.status !== 401) return say("error", text(e));
    if (engine || !starting) emit("state", { state: "stopped", error: text(e) });
    engine = null;
    events?.close(); events = null;
    if (!starting) { starting = setTimeout(() => { starting = null; connect(); }, retry); retry = Math.min(retry * 1.6, 10000); }
  }
  async function connect() {
    if (engine || document.hidden) return;
    clearTimeout(starting); starting = null;
    try {
      const [version, info] = await Promise.all([get("/version"), get("/info")]);
      engine = { version, info };
    } catch (e) { return lost(e); }
    retry = 1000;
    emit("state", { state: "running" });
    emit("status", { version: self.version || "", dev: false, share: false, app: "Docker", ours: "default", context: "default" });
    emit("domains", { on: false, suffix: "localhost", https: false });
    listen();
    await relist();
    about();
    countBuilds();
    loginList().then(() => updates.due()); // For private images, it needs them.
    projectFiles.tidy().catch(() => {});
  }
  /* Changes as they happen, instead of asking every few seconds. */
  function listen() {
    events?.close();
    details.clear(); // Events were missed.
    const mine = (events = stream("/events", jsonLines((e) => { if (!/^exec_|^top$|^archive-path$|^extract-to-dir$/.test(e.Action || "") && !e.Actor?.Attributes?.[projectFiles.HELPER]) { forget(e); soon(); } })));
    mine.done.then(() => { if (events === mine) lost(new ApiError("Docker stopped", 502)); }, (e) => { if (events === mine) lost(e); });
  }
  // The sidebar's number of builds; the Builds page itself asks more often.
  const countBuilds = () => { if (ui.view !== "builds") COMMANDS.builds(); };
  setInterval(() => { if (engine && !document.hidden) { relist(); countBuilds(); } if (engine) updates.due(); }, 30000);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) return;
    if (engine) { relist(); vitals(); } else connect();
  });

  /* The host's memory and CPU, and rubedo's own (host.rs). */
  let host = null, place = {}, self = {}, was = null, hostCpu = null, selfCpu = 0;
  async function vitals() {
    if (document.hidden) return;
    try {
      const v = await get("/api/host");
      host = v.host; place = v.docker; self = { ...v.self, version: v.version };
      const total = host?.cpu_total, now = { total, idle: host?.cpu_idle, self: v.self.cpu };
      if (was && total > was.total) {
        const d = total - was.total;
        hostCpu = Math.max(0, Math.min(100, (1 - (now.idle - was.idle) / d) * 100));
        selfCpu = Math.max(0, Math.round((now.self - was.self) / d * 1000) / 10);
      }
      if (host) was = now;
    } catch { return; }
    vm();
    if (self.rss) emit("usage", { mem: self.rss, cpu: selfCpu, cores: engine?.info.NCPU || 1, parts: [{ name: "rubedo", mem: self.rss, cpu: selfCpu, n: 1 }] });
  }
  setInterval(vitals, 5000);
  function vm() {
    if (!engine) return;
    const mib = (b) => Math.round((b || 0) / 1048576), all = host?.mem_total || engine.info.MemTotal || 1;
    emit("vm", { awake: true, target_mib: mib(all), ceiling_mib: Math.max(1, mib(all)), used_mib: host ? mib(all - host.mem_available) : 0, stall_pct: 0, oom_kills: null,
      running: (last?.containers || []).filter((c) => c.State === "running").length, cpus: engine.info.NCPU, cpu_pct: hostCpu });
  }
  function about() {
    const { version: v, info: i } = engine || {};
    emit("about", v ? { app: self.version || "", running: true, engine: `${i.OperatingSystem?.includes("Docker") ? i.OperatingSystem : v.Platform?.Name || "Docker Engine"} ${v.Version}`, api: v.ApiVersion, kernel: v.KernelVersion || i.KernelVersion, cpus: i.NCPU, memory: i.MemTotal, awake: true, os: i.OSType, can_uninstall: false }
      : { app: self.version || "", running: false, can_uninstall: false });
  }

  /* ---- Containers ---- */

  const nameOf = (id) => bare(last?.containers.find((c) => c.Id === id)?.Names?.[0]) || String(id).slice(0, 12);

  async function container({ action, id, name }) {
    const at = `/containers/${enc(id)}`;
    try {
      if (action === "remove") await call("DELETE", `${at}?force=1&v=1`);
      else if (action === "rename") await call("POST", `${at}/rename?name=${enc(name)}`);
      else if (["start", "stop", "restart", "pause", "unpause", "kill"].includes(action)) await call("POST", `${at}/${action}`);
      else return;
    } catch (e) {
      const gone = e.status === 404 && (action === "stop" || action === "remove");
      if (!gone) {
        if (action === "start" || action === "restart") emit("startfailed", { id, error: text(e) });
        if (action === "remove") emit("removefailed", { id, error: text(e) });
        say("error", text(e));
      }
    }
    await relist();
  }

  /* Docker can't change a container's ports or environment, so this makes it
     again from its own settings. The old one is kept under another name until
     the new one runs, and put back if it doesn't. */
  async function remake(id, change) {
    const i = await get(`/containers/${enc(id)}/json`), name = bare(i.Name), up = !!i.State?.Running;
    if (i.HostConfig.AutoRemove) throw new Error(`${name} removes itself when it stops (--rm), so it can't be made again with changes.`);
    const body = { ...i.Config, HostConfig: { ...i.HostConfig } };
    const image = await get(`/images/${enc(i.Config.Image)}/json`).catch(() => null);
    if (image?.Id !== i.Image) body.Image = i.Image; // The tag has moved on since; keep what runs.
    // Made up by Docker from the old ID, or refused beside another container's network.
    if (body.Hostname === id.slice(0, 12) || /^(container:|host$)/.test(i.HostConfig.NetworkMode)) { delete body.Hostname; delete body.Domainname; }
    if (!body.MacAddress) delete body.MacAddress;
    // Volumes without a name would be new, empty ones.
    const kept = new Set([...(i.HostConfig.Binds || []).map((b) => b.split(":").slice(1).find((p) => p.startsWith("/"))), ...(i.HostConfig.Mounts || []).map((m) => m.Target)]);
    const anon = (i.Mounts || []).filter((m) => m.Type === "volume" && !kept.has(m.Destination)).map((m) => `${m.Name}:${m.Destination}${m.RW ? "" : ":ro"}`);
    if (anon.length) body.HostConfig.Binds = [...(i.HostConfig.Binds || []), ...anon];
    change(body, i);
    const nets = /^(container:|host$|none$)/.test(i.HostConfig.NetworkMode) ? [] : Object.entries(i.NetworkSettings.Networks || {}).map(([n, s]) => [n, ["bridge", "default"].includes(n) ? {}
      : { IPAMConfig: s.IPAMConfig, Links: s.Links, Aliases: (s.Aliases || []).filter((a) => a !== id.slice(0, 12)), DriverOpts: s.DriverOpts }]);
    if (nets.length) body.NetworkingConfig = { EndpointsConfig: Object.fromEntries(nets.slice(0, 1)) };
    const old = `${name}-before-${Date.now().toString(36)}`;
    let made = null;
    if (up) await call("POST", `/containers/${id}/stop`);
    await call("POST", `/containers/${id}/rename?name=${enc(old)}`);
    try {
      made = (await post(`/containers/create?name=${enc(name)}`, body)).Id;
      for (const [n, s] of nets.slice(1)) await call("POST", `/networks/${enc(n)}/connect`, { Container: made, EndpointConfig: s });
      if (up) await call("POST", `/containers/${made}/start`);
    } catch (e) {
      if (made) await call("DELETE", `/containers/${made}?force=1`).catch(() => {});
      await call("POST", `/containers/${id}/rename?name=${enc(name)}`);
      if (up) await call("POST", `/containers/${id}/start`);
      throw new Error(`${name} is as it was: ${text(e)}`);
    }
    // Not its volumes (v=1): the new one has them.
    await call("DELETE", `/containers/${id}?force=1`);
    return { id: made, name };
  }
  async function change(id, how, done) {
    const shown = typeof ui !== "undefined" && ui.detail?.id === id, fixing = shown && ui.detail.fixing;
    try {
      const n = await remake(id, how);
      await relist();
      if (shown) emit("detail", { id: n.id });
      const d = shown && ui.detail;
      if (fixing && d?.id === n.id) { // "Save and start": the page starts it once it sees the variable.
        d.fixing = fixing;
        setTimeout(() => { if (d.fixing) { d.fixing = null; render(); } }, 30000);
      }
      say("ok", done(n.name));
    } catch (e) { say("error", text(e)); await relist(); }
  }
  const ports = ({ id, ports: want }) => change(id, (body, i) => {
    const had = i.HostConfig.PortBindings || {}, next = {};
    body.ExposedPorts = { ...body.ExposedPorts };
    for (const p of want) {
      const k = `${p.container_port}/${p.proto}`, port = p.host_port ? String(p.host_port) : "";
      body.ExposedPorts[k] = {};
      // The page doesn't show addresses: a port published on 127.0.0.1 alone stays so.
      const same = (had[k] || []).filter((b) => b.HostPort === port);
      (next[k] ??= []).push(...(same.length ? same : [{ HostIp: p.host_ip || had[k]?.[0]?.HostIp || "", HostPort: port }]));
    }
    body.HostConfig.PortBindings = next;
    body.HostConfig.PublishAllPorts = false;
  }, (n) => `Changed ${n}'s ports`);
  const env = ({ id, value }) => change(id, (body) => { body.Env = value; }, (n) => `Changed ${n}'s environment`);

  /* The TCP ports a container listens on that publishing would reach: not
     those on its loopback alone. As Kiri's, read from /proc/net/tcp and tcp6. */
  function listeners(proc) {
    const ports = new Set();
    for (const l of proc.split("\n")) {
      const [, at = "", , state] = l.trim().split(/\s+/), [addr, port] = at.split(":");
      if (state !== "0A" || !port) continue; // 0A: listening.
      // Little-endian words: 127.x.x.x ends in 7F. In IPv6, only :: and IPv4's own addresses.
      const v4 = addr.length === 8 ? addr : /^0{16}FFFF0000(.{8})$/i.exec(addr)?.[1];
      if (v4 ? !/7F$/i.test(v4) : /^0{32}$/.test(addr)) ports.add(parseInt(port, 16));
    }
    ports.delete(0);
    return [...ports].sort((a, b) => a - b);
  }
  const PROC = ["cat", "/proc/net/tcp", "/proc/net/tcp6"];
  async function listening({ id }, offer = false) {
    const c = last?.containers.find((x) => x.Id === id), mode = c?.HostConfig?.NetworkMode || "";
    // Without a network of its own, nothing can be published.
    if (c?.State !== "running" || /^(host$|none$|container:)/.test(mode)) return null;
    let out = await exec(id, PROC).then((r) => (r.output.includes("local_address") ? r.output : null)).catch(() => null);
    // No cat in it: from beside it, in its network.
    if (out == null && !offer) out = await projectFiles.once(PROC, { NetworkMode: `container:${id}` }).catch(() => null);
    if (out == null) return null;
    const taken = new Set(last.containers.flatMap((x) => (x.Ports || []).map((p) => p.PublicPort)));
    const found = listeners(out).map((p) => ({ container_port: p, host_port: taken.has(p) ? 0 : p }));
    if (found.length || !offer) emit("listening", { id, name: nameOf(id), ports: found, offer });
    return found;
  }
  /* A container just run that publishes nothing: apps take a moment to listen. */
  async function offerListening(id) {
    for (let i = 0; i < 10; i++) {
      await sleep(1000);
      const found = await listening({ id }, true);
      if (!found || found.length) return;
    }
  }

  /* What the container's page follows: one of each at a time. */
  const live = { logs: null, stats: null };
  const stop = (k) => { const s = live[k]; live[k] = null; s?.close(); };

  async function logs({ id }) {
    stop("logs");
    let parts = [], timer = 0, mine = null, quit = false;
    live.logs = { close() { quit = true; clearTimeout(timer); mine?.close(); } };
    const me = live.logs;
    const flush = () => { clearTimeout(timer); timer = 0; if (parts.length && !quit) emit("logs", { id, parts }); parts = []; };
    try {
      const tty = (await get(`/containers/${enc(id)}/json`)).Config.Tty;
      if (quit) return;
      const td = [new TextDecoder(), new TextDecoder()];
      const add = (e, b) => { const t = td[+e].decode(b, { stream: true }), l = parts[parts.length - 1]; if (l?.e === e) l.t += t; else parts.push({ e, t }); timer ||= setTimeout(flush, 50); };
      mine = stream(`/containers/${enc(id)}/logs?follow=1&stdout=1&stderr=1&tail=5000`, tty ? (b) => add(false, b) : demux(add));
      await mine.done;
    } catch (e) { if (!quit && e.status !== 404) say("error", text(e)); }
    if (quit) return;
    flush();
    if (live.logs === me) live.logs = null;
    emit("logs-end", { id });
  }
  /* The last lines, as text. */
  async function tail(id, n, more = "") {
    const tty = (await get(`/containers/${enc(id)}/json`)).Config.Tty, td = [new TextDecoder(), new TextDecoder()];
    const b = new Uint8Array(await (await call("GET", `/containers/${enc(id)}/logs?stdout=1&stderr=1&tail=${n}${more}`)).arrayBuffer());
    if (tty) return td[0].decode(b);
    let out = "";
    demux((e, x) => { out += td[+e].decode(x, { stream: true }); })(b);
    return out;
  }
  // eslint-disable-next-line no-control-regex
  const plain = (s) => s.replace(/\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\r/g, "");

  function stats({ id }) {
    stop("stats");
    let first = true;
    const mine = (live.stats = stream(`/containers/${enc(id)}/stats?stream=1`, jsonLines((s) => {
      if (live.stats !== mine) return;
      const c = s.cpu_stats || {}, p = s.precpu_stats || {}, cpus = c.online_cpus || c.cpu_usage?.percpu_usage?.length || engine?.info.NCPU || 1;
      const used = (c.cpu_usage?.total_usage || 0) - (p.cpu_usage?.total_usage || 0), sys = (c.system_cpu_usage || 0) - (p.system_cpu_usage || 0);
      const sum = (o, k) => Object.values(o || {}).reduce((t, n) => t + (n[k] || 0), 0);
      const io = (op) => (s.blkio_stats?.io_service_bytes_recursive || []).filter((x) => x.op?.toLowerCase() === op).reduce((t, x) => t + x.value, 0);
      const m = s.memory_stats || {};
      emit("stats", { id, first, cpu: p.system_cpu_usage && sys > 0 && used > 0 ? used / sys * 100 : 0, cpus, mem: Math.max(0, (m.usage || 0) - (m.stats?.inactive_file ?? m.stats?.total_inactive_file ?? 0)), limit: m.limit || 0,
        rx: sum(s.networks, "rx_bytes"), tx: sum(s.networks, "tx_bytes"), read: io("read"), write: io("write"), pids: s.pids_stats?.current || 0 });
      first = false;
    })));
    const end = () => { if (live.stats === mine) { live.stats = null; emit("stats-end", { id }); } };
    mine.done.then(end, end);
  }

  /* ---- A container's files ---- */

  const LIST = `cd -- "$1" || exit 2
for f in .* *; do
  case "$f" in .|..) continue;; esac
  [ -e "$f" ] || [ -L "$f" ] || continue
  if [ -L "$f" ]; then l=L; else l=-; fi
  s=$(stat -L -c '%F|%s|%Y' -- "$f" 2>/dev/null || stat -c '%F|%s|%Y' -- "$f") && printf '%s|%s|%s\\n' "$l" "$s" "$f"
done`;
  async function files({ name, path }) {
    try {
      const { code, output } = await exec(name, ["sh", "-c", LIST, "sh", path]);
      if (code) throw new Error(output.trim() || "Can't open this folder");
      const entries = output.split("\n").flatMap((l) => {
        const m = /^([L-])\|([^|]*)\|(\d+)\|(\d*)\|(.+)$/.exec(l.replace(/\r$/, ""));
        return m ? [{ link: m[1] === "L", dir: m[2] === "directory", size: +m[3], mtime: +m[4], name: m[5] }] : [];
      }).sort((a, b) => b.dir - a.dir || (a.name < b.name ? -1 : 1));
      emit("files", { name, path, entries });
    } catch (e) { emit("files", { name, path, entries: [], error: `${text(e)}${e.status === 409 ? " (a container's files can be browsed while it runs)" : ""}` }); }
  }

  /* Docker hands files over as a tar archive: read by the piece, never whole. */
  function reader(body) {
    const r = body.getReader();
    let have = new Uint8Array(0);
    const more = async () => { const { done, value } = await r.read(); if (!done) have = value; return !done; };
    return {
      /** Up to `n` bytes, given to `each` as they come. */
      async take(n, each) {
        while (n > 0) {
          if (!have.length && !await more()) throw new Error("The archive broke off");
          const part = have.subarray(0, n);
          have = have.subarray(part.length); n -= part.length;
          each?.(part);
        }
      },
      async block() { const out = new Uint8Array(512); let at = 0; await this.take(512, (p) => { out.set(p, at); at += p.length; }); return out; },
      stop: () => r.cancel().catch(() => {}),
    };
  }
  const field = (b, at, n) => { const s = b.subarray(at, at + n), z = s.indexOf(0); return new TextDecoder().decode(z < 0 ? s : s.subarray(0, z)); };
  const sizeIn = (b) => (b[124] & 0x80 ? b.subarray(125, 136).reduce((t, x) => t * 256 + x, 0) : parseInt(field(b, 124, 12).trim() || "0", 8));
  const resolvePath = (from, to) => {
    const out = [];
    for (const p of (to.startsWith("/") ? to : `${from.replace(/[^/]*$/, "")}${to}`).split("/")) if (p === "..") out.pop(); else if (p && p !== ".") out.push(p);
    return `/${out.join("/")}`;
  };
  /* The file at `path`, links followed: {size, take, stop}, or {dir, path}. */
  async function openFile(name, path) {
    for (let hop = 0; hop < 8; hop++) {
      const res = await call("GET", `/containers/${enc(name)}/archive?path=${enc(path)}`), r = reader(res.body);
      let long = "";
      for (;;) {
        const h = await r.block(), kind = String.fromCharCode(h[156] || 48), size = sizeIn(h), pad = (512 - size % 512) % 512;
        if ("xgLK".includes(kind)) { // A long name or link comes before its file.
          const parts = [];
          await r.take(size, (p) => parts.push(p.slice()));
          await r.take(pad);
          const t = await new Blob(parts).text();
          if (kind === "K") long = t.replace(/\0+$/, "");
          if (kind === "x") long = /(?:^|\n)\d+ linkpath=([^\n]*)/.exec(t)?.[1] || long;
          continue;
        }
        if (kind === "2") { r.stop(); path = resolvePath(path, long || field(h, 157, 100)); break; }
        if (kind === "5") { r.stop(); return { dir: true, path }; }
        if (kind !== "0" && kind !== "7") { r.stop(); throw new Error("Not a regular file"); }
        const num = (at) => parseInt(field(h, at, 8).trim() || "0", 8);
        return { size, path, mode: num(100), uid: num(108), gid: num(116), ...r };
      }
    }
    throw new Error("Too many links");
  }
  async function preview({ name, path }) {
    try {
      const f = await openFile(name, path);
      if (f.dir) throw new Error("This is a folder");
      if (f.size > 262144) { f.stop(); return emit("preview", { name, path, binary: true }); }
      const b = new Uint8Array(f.size);
      let at = 0;
      await f.take(f.size, (p) => { b.set(p, at); at += p.length; });
      f.stop();
      let t = null;
      try { t = new TextDecoder("utf-8", { fatal: true }).decode(b); } catch { /* not text */ }
      emit("preview", t == null || t.includes("\0") ? { name, path, binary: true } : { name, path, text: t });
    } catch (e) { emit("preview", { name, path, error: text(e) }); }
  }
  function saveAs(blob, name) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  }
  async function download({ name, path }) {
    const file = path.split("/").pop() || "file";
    try {
      const f = await openFile(name, path);
      if (f.dir) return saveAs(await (await call("GET", `/containers/${enc(name)}/archive?path=${enc(f.path)}`)).blob(), `${file}.tar`);
      const parts = [];
      await f.take(f.size, (p) => parts.push(p.slice()));
      f.stop();
      saveAs(new Blob(parts), file);
    } catch (e) { say("error", text(e)); }
  }

  /* The Terminal tab on a container's page: one command at a time. */
  async function run1({ id, path: cmd, value }) {
    try {
      const { code, output } = await exec(id, ["sh", "-c", cmd], { user: value?.uid != null ? String(value.uid) : value?.user, env: value?.home ? [`HOME=${value.home}`] : undefined, onText: (chunk) => emit("exec-out", { id, cmd, chunk }) });
      emit("exec", { id, cmd, code, output });
    } catch (e) { emit("exec", { id, cmd, code: -1, output: text(e) }); }
  }

  /* ---- The terminal: a shell in a container ---- */

  const terms = new Map();
  const b64 = (bytes) => { let s = ""; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000)); return btoa(s); };
  const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  // Says its process ID first, in a sequence terminals don't show, so the
  // server can end it with its terminal: Docker would leave it running.
  const SHELL = 'printf "\\033]7331;%s\\007" "$$"; for s in bash ash sh; do p=$(command -v $s) && exec "$p"; done';

  async function openTerm(id, { shell, cols, rows }) {
    const t = { cols, rows, exec: null, h: null, gone: false };
    terms.set(id, t);
    const fail = (error) => { if (!t.gone) emit("term", { ev: "exit", id, code: -1, error }); terms.delete(id); };
    if (!shell) return fail("start a container first");
    try {
      const x = await post(`/containers/${enc(shell)}/exec`, { Cmd: ["sh", "-c", SHELL], Tty: true, AttachStdin: true, AttachStdout: true, AttachStderr: true, Env: ["TERM=xterm-256color", "COLORTERM=truecolor"], ...(rows && cols ? { ConsoleSize: [rows, cols] } : {}) });
      if (t.gone) return;
      t.exec = x.Id;
      let head = new Uint8Array(0);
      const show = (b) => { if (b.length && !t.gone) emit("term", { ev: "data", id, b64: b64(b) }); };
      t.h = open({ op: "exec", id: x.Id, tty: true }, (b) => {
        if (!head) return show(b);
        const j = new Uint8Array(head.length + b.length); j.set(head); j.set(b, head.length);
        const s = String.fromCharCode(...j.subarray(0, 64)), m = /\x1b\]7331;(\d+)\x07/.exec(s);
        if (!m && j.length < 64 && !s.includes("\n")) { head = j; return; }
        head = null;
        if (!m) return show(j);
        t.h.send(JSON.stringify({ hup: { container: shell, pid: +m[1] } }));
        resize(t);
        show(j.slice(0, m.index)); show(j.slice(m.index + m[0].length));
      });
      await t.h.done;
      if (head?.length) show(head);
      if (t.gone) return;
      const { ExitCode } = await get(`/exec/${x.Id}/json`).catch(() => ({ ExitCode: 0 }));
      if (ExitCode === 126 || ExitCode === 127) return fail("this container has no shell");
      terms.delete(id);
      emit("term", { ev: "exit", id, code: ExitCode });
    } catch (e) { fail(text(e)); }
  }
  const resize = (t) => { if (t.exec && t.cols && t.rows) call("POST", `/exec/${t.exec}/resize?h=${t.rows}&w=${t.cols}`).catch(() => {}); };
  function closeTerm(id) { const t = terms.get(id); if (t) { t.gone = true; t.h?.close(); terms.delete(id); } }

  async function copy(t) {
    if (navigator.clipboard && isSecureContext) return navigator.clipboard.writeText(t).catch(() => {});
    // Over plain http on a network there is no clipboard API.
    const a = document.createElement("textarea"), had = document.activeElement;
    a.value = t; a.style.cssText = "position:fixed;opacity:0";
    document.body.append(a); a.select();
    try { document.execCommand("copy"); } finally { a.remove(); had?.focus?.(); }
  }
  async function paste(id) {
    try { emit("term", { ev: "paste", id, text: await navigator.clipboard.readText() }); }
    catch { say("error", `Your browser keeps the clipboard to itself here: paste with ${mac ? "⌘V" : "Ctrl+Shift+V"}.`); }
  }
  function openUrl(u) {
    let to;
    try { to = new URL(u); } catch { return; }
    if (!/^https?:$/.test(to.protocol)) return;
    window.open(to.href, "_blank", "noopener,noreferrer");
  }

  /* The containers a terminal can open in, and the one it does unless told: `id`, else the one shown,
     else Rubedo's own. The page asks once, so it hears again when that changes. */
  let offered = "";
  function offer(id) {
    const shells = (last?.containers || []).filter((c) => c.State === "running").map((c) => ({ id: c.Id, label: bare(c.Names?.[0]) }));
    const up = (x) => shells.some((s) => s.id === x) && x, e = { shells, default: up(id) || up(ui.detail?.id) || up(place.container) || shells[0]?.id || "" };
    const was = offered;
    offered = JSON.stringify(e);
    if (offered !== was && shells.length) emit("term", { ev: "shells", ...e });
    return shells.length > 0;
  }

  function term({ name, id, value }) {
    if (name === "shells") { offered = ""; if (!offer()) say("error", "Start a container to open a terminal in it."); return; }
    const t = terms.get(id);
    if (name === "open") openTerm(id, value);
    else if (name === "input") t?.h?.send(unb64(value));
    else if (name === "resize") { if (t) { Object.assign(t, value); resize(t); } }
    else if (name === "close") closeTerm(id);
    else if (name === "closeall") for (const k of [...terms.keys()]) closeTerm(k);
    else if (name === "copy") copy(value);
    else if (name === "paste") paste(id);
    else if (name === "link") openUrl(value);
  }

  /* ---- Images ---- */

  /* Kept in this tab only: a password belongs in no shared or lasting place.
     Those of `docker login` on the host stay in its own file, and are only read. */
  const logins = stored(sessionStorage, LOGINS);
  let dockers = {};
  const signedIn = () => ({ ...dockers, ...logins });
  const HUB_API = "https://index.docker.io/v1/";
  // HUB is what the page's hostOf() calls it.
  const isHub = (s) => !s || s === HUB || /^(https?:\/\/)?(index\.|registry-1\.)?docker\.io(\/|$)/.test(s);
  const keyOf = (s) => (isHub(s) ? "docker.io" : s);
  const b64url = (o) => b64(new TextEncoder().encode(JSON.stringify(o))).replace(/\+/g, "-").replace(/\//g, "_");
  function authFor(server) {
    const l = signedIn()[keyOf(server)];
    return l ? b64url({ ...(l.token ? { identitytoken: l.token } : { username: l.username, password: l.secret }), serveraddress: isHub(server) ? HUB_API : server }) : undefined;
  }
  async function readDockers() {
    try {
      if (!("container" in place)) place = (await get("/api/host")).docker; // Not asked yet.
      const now = {};
      for (const [at, { auth, identitytoken: token }] of Object.entries(await projectFiles.signIns())) {
        // Empty if a keychain has it; and Docker Hub's has two more, for Docker's command alone.
        if (!auth || /\/(access|refresh)-token$/.test(at)) continue;
        const [username, ...secret] = new TextDecoder().decode(unb64(auth)).split(":");
        now[keyOf(at.toLowerCase().replace(/^https?:\/\//, "").split("/")[0])] = { username, secret: secret.join(":"), token, docker: true };
      }
      dockers = now;
    } catch (e) {
      if (e.status === 404) dockers = {}; // Never signed in.
      else if (!(e instanceof ApiError)) say("error", `Couldn't read docker login's sign-ins: ${text(e)}`);
    }
    updates.signedIn((host) => keyOf(host) in dockers);
  }
  async function loginList() {
    const [b] = await Promise.all([brands(), readDockers()]);
    emit("logins", { items: Object.entries(signedIn()).map(([server, l]) => ({ server: isHub(server) ? HUB_API : server, username: l.username, via: l.docker ? "config.json" : "this browser tab", icon: isHub(server) ? own(b.brands, "docker") || null : null })), store: "this browser tab", stores: {} });
  }
  async function login({ name, value }) {
    const server = keyOf(name);
    try {
      await post("/auth", { username: value.username, password: value.secret, serveraddress: isHub(name) ? HUB_API : name });
      logins[server] = value;
      store(sessionStorage, LOGINS, logins);
      emit("login", { server: name, username: value.username, store: "this browser tab" });
      updates.signedIn((host) => keyOf(host) === server, true);
    } catch (e) { emit("login", { server: name, error: text(e) }); }
    loginList();
  }
  function logout({ name }) {
    const server = keyOf(name);
    if (logins[server]) { delete logins[server]; store(sessionStorage, LOGINS, logins); } else if (dockers[server]) say("error", `This sign-in is from docker login. To end it, run on the Docker host: docker logout${isHub(server) ? "" : ` ${server}`}`);
    loginList();
  }

  // The registry's own answer for a tag, by way of the engine: updates.js.
  const updates = RubedoUpdates({
    lists: () => last, store, stored, say, signed: (host) => !!signedIn()[keyOf(host)],
    async look(name) {
      const auth = authFor(hostOf(split(name)[0]));
      return (await call("GET", `/distribution/${name}/json`, undefined, { headers: auth ? { "X-Registry-Auth": auth } : {}, signal: AbortSignal.timeout(60000) })).json();
    },
  });

  const pulls = new Map();
  function pullError(e, from, tag) {
    if (/^(Error response from daemon: )?pull access denied for /.test(e) || /repository does not exist/.test(e)) return `Couldn't find an image called ${from}. Check the name; if it's private, sign in to its registry first.`;
    if (/manifest unknown|manifest for .* not found|: not found$/.test(e)) return `${from} has no tag ${tag}.`;
    return e;
  }
  async function pull({ name }) {
    if (pulls.has(name)) return;
    const [from, tag] = split(name), layers = new Map(), began = Date.now(); // split() is the page's.
    let failed = "", shown = 0, cancelled = false;
    emit("pull", { state: "started", name });
    const h = stream(`/images/create?fromImage=${enc(from)}&tag=${enc(tag)}`, jsonLines((m) => {
      if (m.error) failed = m.error;
      if (!m.id) return;
      const l = layers.get(m.id) || { got: 0, total: 0 };
      if (m.status === "Downloading" && m.progressDetail?.total) layers.set(m.id, { got: m.progressDetail.current || 0, total: m.progressDetail.total });
      else if (/^(Download complete|Pull complete)/.test(m.status) && l.total) layers.set(m.id, { got: l.total, total: l.total });
      else return;
      if (Date.now() - shown < 150) return;
      shown = Date.now();
      let got = 0, total = 0;
      for (const x of layers.values()) { got += x.got; total += x.total; }
      emit("pull", { state: "progress", name, got, total });
    }), { method: "POST", auth: authFor(hostOf(from)) });
    pulls.set(name, () => { cancelled = true; h.close(); });
    try { await h.done; } catch (e) { failed = text(e); }
    pulls.delete(name);
    if (cancelled) return emit("pull", { state: "done", name, cancelled: true });
    if (failed) return emit("pull", { state: "done", name, error: pullError(failed, from, tag) });
    await relist();
    emit("pull", { state: "done", name });
    emit("pulled", { name, ms: Date.now() - began, icon: iconOf(await brands(), name) });
  }

  /* Play on an image: its declared ports on the same ports here, or on free ones. */
  /* What an image won't start without, so Run can ask first. Its start script
     is read from a container that is made and never started. */
  async function needs({ name }) {
    let id = "", vars = [];
    try {
      const { Id, Config } = await get(`/images/${enc(name)}/json`), start = RubedoDetails.script(Config || {});
      id = Id;
      let script = start?.text;
      if (start?.paths) {
        const made = (await post("/containers/create", { Image: name, Entrypoint: ["true"], Cmd: [], Labels: { [projectFiles.HELPER]: "needs" }, HostConfig: { NetworkMode: "none" } })).Id;
        try {
          for (const p of start.paths) {
            const f = await openFile(made, p).catch(() => null);
            if (!f || f.dir) continue;
            if (f.size < 1 << 20) { const b = new Uint8Array(f.size); let n = 0; await f.take(f.size, (x) => { b.set(x, n); n += x.length; }); const t = new TextDecoder().decode(b); if (/^#!.*sh/.test(t)) script = t; }
            f.stop();
            break;
          }
        } finally { call("DELETE", `/containers/${made}?force=1&v=1`).catch(() => {}); }
      }
      if (script) vars = RubedoDetails.needs(script, Config.Env || []);
    } catch { /* Run says what's wrong. */ }
    emit("needs", { image: name, id, vars });
  }
  async function run({ name, value }) {
    const began = Date.now();
    try {
      const image = await get(`/images/${enc(name)}/json`), exposed = Object.keys(image.Config?.ExposedPorts || {});
      const make = async (same) => {
        const { Id } = await post("/containers/create", { Image: name, Tty: true, OpenStdin: true, Env: value || [], HostConfig: { PublishAllPorts: !same, PortBindings: same ? Object.fromEntries(exposed.map((p) => [p, [{ HostPort: p.split("/")[0] }]])) : {} } });
        try { await call("POST", `/containers/${Id}/start`); } catch (e) { await call("DELETE", `/containers/${Id}?force=1&v=1`).catch(() => {}); throw e; }
        return Id;
      };
      let id;
      try { id = await make(true); } catch (e) {
        if (!exposed.length || !/port is already allocated|address already in use|bind|ports are not available/i.test(text(e))) throw e;
        id = await make(false);
      }
      await relist();
      emit("ran", { name, error: false });
      say("ok", tr("Started {name}", { name: nameOf(id) }), { open: id, image: name, ms: Date.now() - began });
      if (!last?.containers.find((c) => c.Id === id)?.Ports?.some((p) => p.PublicPort)) offerListening(id);
    } catch (e) {
      emit("ran", { name, error: true });
      say("error", text(e));
      relist();
    }
  }
  async function rmi({ name, value }) {
    try {
      for (const id of value || []) await call("DELETE", `/containers/${enc(id)}?v=1`);
      const gone = await json("DELETE", `/images/${enc(name)}`);
      emit("removed", { name, deleted: (gone || []).some((x) => x.Deleted) });
    } catch (e) {
      const by = /container ([0-9a-f]{12,64})/.exec(text(e))?.[1], c = by && last?.containers.find((x) => x.Id.startsWith(by));
      say("error", c ? tr("{name} is still used by the container {container}. Remove the container first.", { name, container: bare(c.Names?.[0]) }) : text(e));
    }
    await relist();
  }
  async function imageLayers(name) {
    const [h, i] = await Promise.all([get(`/images/${enc(name)}/history`), get(`/images/${enc(name)}/json`)]), c = i.Config || {}, dig = [...(i.RootFS?.Layers || [])], made = Date.parse(i.Created) / 1000;
    let base = made > 0; // As Kiri tells: the first lines, if dated an hour or more before the image.
    const rows = h.reverse().map((l) => {
      // History doesn't say which lines made a layer: one with a size did.
      const empty = !l.Size, by = (l.CreatedBy || "").replace(/^\/bin\/sh -c #\(nop\)\s*/, "").replace(/^\/bin\/sh -c /, "RUN ").replace(/\s*# buildkit$/, "");
      base &&= l.Created < made - 3600;
      return { by, size: l.Size, digest: empty ? "" : dig.shift() || "", empty, created: l.Created, base };
    });
    return { platform: [i.Os, i.Architecture, i.Variant].filter(Boolean).join("/"), size: i.Size, config_digest: i.Id, layers: rows,
      config: { cmd: c.Cmd, entrypoint: c.Entrypoint, workdir: c.WorkingDir, user: c.User, env: c.Env, ports: Object.keys(c.ExposedPorts || {}), labels: c.Labels, volumes: Object.keys(c.Volumes || {}), healthcheck: c.Healthcheck?.Test, stopsignal: c.StopSignal } };
  }
  async function layers({ name }) {
    try { emit("imagelayers", { name, materials: [], images: [await imageLayers(name)] }); } catch (e) { emit("imagelayers", { name, error: text(e), images: [] }); }
  }
  async function hubsearch({ name }) {
    try {
      const [found, b] = await Promise.all([get(`/images/search?term=${enc(name)}&limit=50`), brands()]);
      const items = (found || []).map((r) => ({ name: r.name, description: r.description, stars: r.star_count, official: r.is_official, icon: iconOf(b, r.name) })).sort((x, y) => y.official - x.official || y.stars - x.stars);
      emit("hub", { kind: "search", key: name, items });
    } catch (e) { emit("hub", { kind: "search", key: name, error: text(e) }); }
  }

  /* Docker Hub's tags, as Kiri has them: latest, then the newest, then the
     unfinished. The Engine API has no such list and Docker Hub answers no
     other site's page, so a container with wget asks (compose.js). */
  async function hubtags({ name }) {
    const say = (e) => emit("hub", { kind: "tags", key: name, items: [], ...e }), repo = name.includes("/") ? name : `library/${name}`;
    if (hostOf(name) !== HUB || !/^[\w.-]+\/[\w.-]+$/.test(repo)) return say(); // Both the page's.
    try {
      const out = await projectFiles.once(["wget", "-T", "15", "-qO-", `https://hub.docker.com/v2/repositories/${repo}/tags?page_size=100&ordering=last_updated`]);
      if (!out) return say();
      const rank = (t) => (t === "latest" ? 0 : /rc|beta|alpha|unstable|nightly|dev|edge|preview/.test(t) ? 2 : 1);
      say({ items: JSON.parse(out).results.map((t) => t.name).sort((a, b) => rank(a) - rank(b)) });
    } catch (e) { say({ error: text(e) }); }
  }

  /* ---- Volumes, networks ---- */

  /* API 1.52 reshaped its answer; engines that have it still give the old one. */
  const df = (query = "") => get(`${+(engine?.version.ApiVersion || "").split(".")[1] >= 52 ? "/v1.51" : ""}/system/df${query}`);
  async function volumesizes() {
    try {
      const v = (await df("?type=volume")).Volumes || [];
      emit("volumesizes", { sizes: Object.fromEntries(v.filter((x) => x.UsageData?.Size >= 0).map((x) => [x.Name, x.UsageData.Size])) });
    } catch { emit("volumesizes", { sizes: {} }); }
  }
  async function diskusage() { try { emit("diskusage", await df()); } catch (e) { emit("diskusage", { error: text(e) }); } }
  /* What Kiri's Clean up removes, in its order: the build cache first. */
  async function storageprune() {
    let freed = 0;
    try {
      for (const what of ["/build/prune?all=1", "/containers/prune", "/images/prune"]) freed += (await post(what))?.SpaceReclaimed || 0;
      emit("storagepruned", { freed });
    } catch (e) { emit("storagepruned", { error: text(e) }); }
    await relist();
  }
  async function remove(path, done) {
    try { await call("DELETE", path); done?.(); } catch (e) { say("error", text(e)); }
    await relist();
  }

  /* ---- Compose, by the labels it leaves ---- */

  const P = "com.docker.compose.";
  const members = (project) => (last?.containers || []).filter((c) => c.Labels?.[`${P}project`] === project && c.Labels[`${P}oneoff`] !== "True");
  const needsOf = (c) => (c.Labels[`${P}depends_on`] || "").split(",").map((d) => d.split(":")[0]).filter(Boolean);
  let asked = null;
  async function composeprojects({ value }) {
    if (!last) { asked = { value }; return; } // Opened on Compose: answered with the first lists.
    if (ui.view === "compose") projectFiles.scan(() => composeprojects({}));
    await projectFiles.look();
    const b = await brands(), logos = {};
    const tech = (s, c) => {
      const image = s.image, slug = slugOf(b, image) || null, i = last.images.find((x) => (c ? x.Id === c.ImageID : (x.RepoTags || []).includes(image)));
      const t = RubedoDetails.tech({ name: s.name, slug, brandRole: slug && own(b.roles, slug), local: !!s.build || (!!i && !i.RepoDigests?.length), config: i && details.get(`image/${imageKey(i)}`)?.config, command: c?.Command, ports: !!s.ports?.length, repo: repoOf(image) });
      if (t.slug && own(b.brands, t.slug)) logos[t.slug] = b.brands[t.slug];
      return t;
    };
    const names = [...new Set(last.containers.map((c) => c.Labels?.[`${P}project`]).filter(Boolean))].sort();
    const projects = names.map((name) => {
      const cs = members(name), l = cs[0]?.Labels || {}, svcs = new Map();
      for (const c of cs) {
        const n = c.Labels[`${P}service`] || bare(c.Names?.[0]);
        const s = svcs.get(n) || { name: n, image: c.Image, build: null, ports: [], volumes: [], depends: needsOf(c), networks: [], kinds: [] };
        s.ports = [...new Set([...s.ports, ...(c.Ports || []).map((p) => (p.PublicPort ? `${p.PublicPort}:${p.PrivatePort}` : `${p.PrivatePort}`))])];
        s.volumes = [...new Set([...s.volumes, ...(c.Mounts || []).filter((m) => m.Type === "volume" || m.Type === "bind").map((m) => `${m.Name || m.Source}:${m.Destination}`)])];
        s.kinds = [...new Set([...s.kinds, ...(c.Mounts || []).filter((m) => m.Type === "volume").map((m) => m.Name)])];
        s.networks = [...new Set([...s.networks, ...Object.keys(c.NetworkSettings?.Networks || {})])];
        s.tech = tech(s, c);
        svcs.set(n, s);
      }
      return { name, dir: projectFiles.hostPath(l[`${P}project.working_dir`] || ""), files: (l[`${P}project.config_files`] || "").split(",").filter(Boolean).map(projectFiles.hostPath), services: [...svcs.values()].sort((x, y) => (x.name < y.name ? -1 : 1)),
        containers: cs.map((c) => ({ service: c.Labels[`${P}service`], id: c.Id, name: bare(c.Names?.[0]), image: c.Image, state: c.State, status: c.Status, created: c.Created })),
        networks: [...new Set([...svcs.values()].flatMap((s) => s.networks))], readable: false, updated: Math.max(0, ...cs.map((c) => c.Created)), fresh: false };
    });
    // In the projects folder and not run: Kiri's page has these as "Not started".
    for (const [name, s] of projectFiles.stacks()) if (!names.includes(name)) projects.push({ name, dir: s.dir, files: s.files, services: s.services.map((x) => ({ ...x, tech: tech(x) })), containers: [], networks: [], readable: true, updated: 0, fresh: true });
    projects.sort((x, y) => (x.name < y.name ? -1 : 1));
    emit("composeprojects", { projects, logos, ask: value?.ask });
  }
  async function composelogs({ name }) {
    const lines = [];
    await Promise.all(members(name).map(async (c) => {
      const svc = c.Labels[`${P}service`] || bare(c.Names?.[0]);
      try {
        for (const l of plain(await tail(c.Id, 200, "&timestamps=1")).split("\n")) {
          const m = /^(\d{4}-\d\d-\d\dT\S+) ?(.*)$/.exec(l);
          if (m) lines.push({ svc, t: m[1], text: m[2] });
        }
      } catch { /* gone, or its log driver can't be read */ }
    }));
    lines.sort((a, b) => (a.t < b.t ? -1 : a.t > b.t ? 1 : 0));
    emit("composelogs", { name, lines });
  }
  async function composeaction({ name, value }) {
    const action = value?.action, cs = members(name), up = (c) => ["running", "paused", "restarting"].includes(c.State);
    try {
      // Compose passes over containers without these labels, as another tool may make them.
      if (cs.every((c) => ["service", "config-hash", "oneoff"].every((l) => c.Labels[P + l]))) await projectFiles.act(name, action);
      else if (action !== "remove") await Promise.all(cs.filter((c) => (action === "start" ? !up(c) : up(c))).map((c) => call("POST", `/containers/${c.Id}/${action}`)));
      else {
        for (const c of cs) await call("DELETE", `/containers/${c.Id}?force=1`);
        for (const n of last.networks.filter((x) => x.Labels?.[`${P}project`] === name)) await call("DELETE", `/networks/${n.Id}`);
      }
      await relist();
      emit("composeaction", { name, done: true, ...(action === "remove" ? { removed: true } : {}) });
      if (action === "remove") composeprojects({}); // One in the projects folder stays, as not started.
    } catch (e) { await relist(); emit("composeaction", { name, error: text(e) }); }
  }

  // The projects' files: compose.js.
  const projectFiles = RubedoCompose({ call, get, post, stream, exec, demux, jsonLines, openFile, emit, enc, sleep, text, plain, tail, relist, last: () => last, place: () => place, auth: authFor,
    auths: () => Object.fromEntries(Object.entries(signedIn()).map(([s, l]) => [isHub(s) ? HUB_API : s, { auth: b64(new TextEncoder().encode(`${l.username}:${l.secret}`)), identitytoken: l.token }])) });

  /* ---- The commands ---- */

  const COMMANDS = {
    async ready() { emit("prefs", { prefs }); go(); await vitals(); connect(); },
    start: () => { if (!engine) connect(); },
    refresh: () => (engine ? relist() : connect()),
    setpref({ name, value }) { prefs[name] = value; store(localStorage, PREFS, prefs); },
    async langwords({ name }) {
      const words = /^[a-zA-Z-]+$/.test(name) && await fetch(url(`/lang/${name}.json`)).then((r) => (r.ok ? r.json() : null)).catch(() => null);
      if (words) kiriWords({ [name]: KEYS.map((k) => words[k] ?? null) }); // Both the page's.
    },
    about, container, ports, env, listening: (m) => listening(m), logs, stats, files, preview, download, exec: run1, term,
    logsstop: () => stop("logs"),
    statsstop: () => stop("stats"),
    async lastlogs({ id }) { try { emit("lastlogs", { id, lines: plain(await tail(id, 60)).replace(/\n$/, "").split("\n") }); } catch (e) { emit("lastlogs", { id, lines: [], error: text(e) }); } },
    async inspect({ id, value }) { try { emit("inspect", { id, info: await get(`/containers/${enc(id)}/json`), req: value }); } catch (e) { if (e.status !== 404) say("error", text(e)); } },
    terminal({ name }) { const c = last?.containers.find((x) => x.Id === name || bare(x.Names?.[0]) === name); if (c && offer(c.Id)) htNewTab(c.Id); },
    pull, run, rmi,
    cancelpull: ({ name }) => pulls.get(name)?.(),
    needs,
    imagelayers: layers, hubsearch, hubtags,
    logins: loginList, login, logout,
    volumesizes, diskusage, storageprune,
    storage: () => emit("storage", { state: "ok" }),
    rmvol: ({ name }) => remove(`/volumes/${enc(name)}`),
    rmnet: ({ id, name }) => remove(`/networks/${enc(id)}`, () => emit("networkremoved", { id, name: name || last?.networks.find((n) => n.Id === id)?.Name })),
    composeprojects, composelogs, composeaction,
    ...projectFiles.commands,
    ...RubedoBuilds({ open, emit, text, imageLayers }), // The history of docker build: builds.js.
    copy: ({ name, value }) => copy(String(name || value || "")),
    open: ({ name }) => openUrl(name),
    importsources: () => emit("importsources", { sources: [] }),
    k8s: () => emit("k8s", { state: "absent" }),
    routerports: () => emit("routerports", { http: { port: 80, default: 80, running: false }, https: { port: 443, default: 443, running: false } }),
  };
  window.webkit = { messageHandlers: { kiri: { postMessage(m) {
    const msg = JSON.parse(m), f = own(COMMANDS, msg.cmd);
    // After the page's own code that asked, as from another process.
    if (f) setTimeout(async () => { try { await f(msg); } catch (e) { console.error(msg.cmd, e); say("error", text(e)); } }, 0);
  } } } };

  /* ---- The address: #/compose/web/file ----
     Kiri's Back and Forward are the browser's, and a reload opens the same
     place. As in Kiri, a tab isn't a place of its own: Back skips it. Neither
     is what a page is narrowed to or sorted by, after a "?": show, gpu, search
     and sort, a log's level and newest, a folder's path. */

  const VIEWS = new Set(["containers", "compose", "images", "volumes", "networks", "builds", "settings"]);
  const TOP = "rubedo.top"; // How far Forward goes, which a page can't ask.
  const nav = { going: true, at: history.state?.at || 0, list: { length: 1 + (history.state ? stored(sessionStorage, TOP).at || 0 : 0) } }; // Kiri's own shape; going until go() has read the address.
  let want = null, placed = null; // An address still to open, and the place shown.

  function where() {
    const d = ui.detail, full = !!ui.drawer?.full;
    if (d) return { view: "containers", item: d.name, tab: d.tab === "overview" ? "" : d.tab, full };
    if (ui.view === "compose") return { view: "compose", item: cmp.open || "", tab: cmp.open && cmp.tab !== "structure" ? cmp.tab : "", full: !!cmp.open && full };
    if (ui.view === "builds") return { view: "builds", item: ui.bl.sel?.id || "", tab: ui.bl.sel && ui.bl.tab === "layers" ? "layers" : "", full: !!ui.bl.sel && full };
    if (ui.view === "settings") return { view: "settings", item: "", tab: Rubedo.tabs.has(pagePrefs().tab) ? pagePrefs().tab : "general" };
    const item = ui.imgd?.name || ui.vold?.name || (ui.netd && (ui.networks.find((n) => n.Id === ui.netd.id)?.Name || ui.netd.id)) || "";
    return { view: ui.view, item, tab: "", full: !!item && full };
  }

  const query = (o) => String(new URLSearchParams(Object.entries(o).filter(([, v]) => v)));
  const SORTED = { images: "-pulled" }; // Kiri's own order, left out.
  const order = (list) => { const s = ui.sort[list], k = s?.key ? (s.desc ? "-" : "") + s.key : ""; return k === SORTED[list] ? "" : k; };
  const setOrder = (list, k = SORTED[list]) => { if (k) ui.sort[list] = { key: k.replace(/^-/, ""), desc: k.startsWith("-") }; else delete ui.sort[list]; };
  const STATES = ["running", "stopped", "failed"];

  // A list's filter, search and order.
  const listQuery = (v) => query({ show: tabOf(v) === "all" ? "" : tabOf(v), gpu: ui.gpuOnly[v] ? 1 : "", search: ui.filter, sort: order(v) });
  function setList(v, q) {
    const k = q.get("show");
    if (LISTS[v]?.tabs?.some(([x]) => x === k)) ui.tab[v] = k; else delete ui.tab[v];
    if (v in ui.gpuOnly) ui.gpuOnly[v] = q.has("gpu");
    setOrder(v, q.get("sort") || undefined);
    ui.filter = (q.get("search") || "").trim();
    document.getElementById("gq").value = ui.filter;
  }
  // The same for the page of one container or project.
  function itemQuery() {
    const d = ui.detail;
    if (d?.tab === "logs") return query({ search: d.logFilter, level: d.logLevel, newest: d.logNewest ? 1 : "" });
    if (d?.tab === "files") return query({ path: d.files.path === "/" ? "" : d.files.path });
    if (d || ui.view !== "compose") return "";
    if (cmp.tab === "services") return query({ show: STATES.includes(cmp.sfilter) ? cmp.sfilter : "", sort: order("cmpsvcs") });
    return cmp.tab === "logs" ? query({ newest: cmp.logNewest ? 1 : "" }) : "";
  }

  function note(replace) {
    if (typeof ht !== "undefined" && ht?.shells) offer();
    if (nav.going) return;
    const h = where();
    if (want) { if (h.view === want.view && !h.item) return; want = null; }
    // An item's address is its own; the list it was opened from is kept beside it.
    const list = LISTS[ui.view] ? listQuery(ui.view) : "", q = h.item ? itemQuery() : list;
    const hash = `#/${[h.view, h.item, h.tab].filter(Boolean).map((x) => enc(x).replace(/%3A/g, ":").replace(/%2F/g, h.view === "images" ? "/" : "%2F")).join("/")}${q && `?${q}`}`;
    const key = `${h.view}|${h.item}|${!!h.full}`, same = replace || placed === null || key === placed;
    if (key === placed && hash === location.hash && list === history.state?.list) return;
    if (!same) { nav.at++; nav.list.length = nav.at + 1; store(sessionStorage, TOP, { at: nav.at }); }
    placed = key;
    history[same ? "replaceState" : "pushState"]({ at: nav.at, full: !!h.full, list }, "", hash);
    navButtons();
  }

  function go() {
    let p = [];
    const [path, ...q] = location.hash.replace(/^#\/?/, "").split("?");
    try { p = path.split("/").map(decodeURIComponent); } catch { /* not one of ours */ }
    const view = VIEWS.has(p[0]) ? p[0] : "containers", w = { view, item: "", tab: "", drawer: !history.state?.full, by: Date.now() + 5000, q: new URLSearchParams(q.join("?")), list: history.state?.list };
    if (view === "settings") pagePrefs().tab = p[1] || "general";
    else if (view === "images") w.item = p.slice(1).join("/");
    else if (view === p[0]) [, w.item = "", w.tab = ""] = p;
    want = null;
    quietly(() => show(view));
    if (view === "settings") return note(true);
    want = w;
    arrive();
  }
  // What the address names opens once the lists have it; when they don't, its list stays.
  function arrive() {
    if (!want || (want.view === "builds" ? !ui.bl.items : !last || (want.view === "compose" && !cmp.list))) return;
    const { view, item, tab, drawer, by, q, list } = want;
    if (view === "compose" && item && !cmpProject(item) && Date.now() < by) return; // Its list can come in parts.
    want = null;
    quietly(() => {
      if (!item) { setList(view, q); render(); }
      else if (view === "containers") {
        const c = ui.containers.find((x) => bare(x.Names?.[0]) === item);
        if (c) {
          openDetail(c.Id, { drawer });
          const d = ui.detail, path = q.get("path") || "";
          if (tab === "logs") {
            d.logFilter = q.get("search") || ""; d.logNewest = q.has("newest");
            if (LOG_LEVEL_OPTS().some(([k]) => k === q.get("level"))) d.logLevel = q.get("level");
          }
          if (tab === "files" && path.startsWith("/")) { d.tab = tab; watchStats(); browse(path); }
          else if (["logs", "terminal", "files"].includes(tab)) setTab(tab);
        }
      } else if (view === "compose") {
        if (cmpProject(item)) { cmpOpen(item, null, { drawer }); if (CMP_TABS.some(([k]) => k === tab)) {
          cmp.tab = tab;
          if (tab === "services") { if (STATES.includes(q.get("show"))) cmp.sfilter = q.get("show"); setOrder("cmpsvcs", q.get("sort") || undefined); }
          if (tab === "logs") cmp.logNewest = q.has("newest");
          render();
        } }
      } else if (view === "images") { if (ui.images.some((x) => imgKey(x) === item || x.Id === item)) openImage(item, { drawer }); }
      else if (view === "volumes") { if (ui.volumes.some((x) => x.Name === item)) openVolume(item, { drawer }); }
      else if (view === "networks") { const n = ui.networks.find((x) => x.Name === item || x.Id === item); if (n) openNetwork(n.Id, { drawer }); }
      else if (view === "builds") { const b = blFind(item); if (b) { ui.bl.tab = tab === "layers" ? tab : "steps"; openBuild(b, { drawer }); } }
      if (item && list != null) { setList(ui.view, new URLSearchParams(list)); render(); }
    });
    note(true);
  }
  function quietly(f) { nav.going = true; try { f(); } finally { nav.going = false; } }
  addEventListener("popstate", () => {
    // No state: an address typed over this one, which is a new entry.
    if (history.state) nav.at = history.state.at; else { nav.at++; nav.list.length = nav.at + 1; store(sessionStorage, TOP, { at: nav.at }); }
    go();
  });

  // The log's own search, level and order change without the page drawing again.
  for (const on of ["input", "change", "click"]) document.addEventListener(on, (e) => { if (e.target.closest?.(".logbar")) setTimeout(note, 0); });

  // Closing or reloading loses edits not applied or saved: the browser asks first.
  addEventListener("beforeunload", (e) => {
    const vars = document.getElementById("cmp-vars-ta"), was = cmp.vars?.text;
    if (cmpDirty() || cmp.drafts?.size || (vars && typeof was === "string" && vars.value !== was.replace(/\r\n?/g, "\n"))) e.preventDefault();
  });

  // An installed app's title bar has the top bar's colour.
  const tint = () => { document.querySelector('meta[name="theme-color"]').content = getComputedStyle(document.documentElement).getPropertyValue("--side").trim(); };
  new MutationObserver(tint).observe(document.documentElement, { attributeFilter: ["data-theme", "data-tone"] });
  matchMedia("(prefers-color-scheme: light)").addEventListener("change", tint);
  tint();

  /* ---- What the patched page asks (ui/patches.rs) ---- */

  const here = () => (location.hostname.includes(":") && !location.hostname.startsWith("[") ? `[${location.hostname}]` : location.hostname);
  const portUrl = (port) => `${Number(port) === 443 || Number(port) === 8443 ? "https" : "http"}://${here()}:${Number(port)}`;
  return {
    mac, portUrl, nav, place: () => note(), updatesPref: updates.pref, updateDot: updates.dot,
    docker: () => /^\d+\.\d+/.exec(engine?.version.Version)?.[0] || "",
    localUrl(c) { const p = (c.Ports || []).filter((x) => x.PublicPort && x.Type === "tcp").sort((a, b) => a.PrivatePort - b.PrivatePort)[0]; return p ? portUrl(p.PublicPort) : ""; },
    hidden: new Set(["pods", "services", "machines", "usb", "share"]),
    tabs: new Set(["general", "appearance", "storage", "registries", "about"]),
  };
})();
