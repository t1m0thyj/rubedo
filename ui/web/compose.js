/* Compose files. Docker's API has none: a project's containers only carry
   labels saying where its files are. A folder mounted in Rubedo's container is
   read and written there, by the path either side has for it. The socket
   reaches the rest, and docker compose, through containers of Rubedo's own:

   - to read or write a file in no mounted folder, one that mounts its folder
     and is never started, made from an image the project already has;
   - to preview and apply, docker compose itself, which Rubedo's own image has.

   Each has the label rubedo.helper, which keeps it out of the lists. */
"use strict";
const RubedoCompose = ({ call, get, post, stream, exec, demux, jsonLines, openFile, emit, enc, sleep, text, plain, tail, relist, last, place, auth, auths }) => {
  const P = "com.docker.compose.", HELPER = "rubedo.helper", IN = "/compose-run";
  // The page looks for these words.
  const NO_FILE = "Kiri can't find this project's compose file", MADE_WITHOUT = "Made without a compose file";
  const READ_ONLY = "Its folder is mounted read-only in Rubedo";
  const LIMIT = 1 << 20;
  const shq = (s) => `'${String(s).replace(/'/g, "'\\''")}'`;
  const dirOf = (p) => p.replace(/\/[^/]*$/, "") || "/";
  const utf8 = (s) => new TextEncoder().encode(s);

  /* Docker Desktop on Windows: where its VM has the PC's drives. */
  const onHost = (p) => { const m = /^([A-Za-z]):[\\/](.*)$/.exec(p); return m ? `/run/desktop/mnt/host/${m[1].toLowerCase()}/${m[2].replace(/\\/g, "/")}` : p; };
  const paths = (v) => (v || "").split(",").map((x) => x.trim()).filter(Boolean).map(onHost).filter((x) => x.startsWith("/"));

  /* The folders mounted in Rubedo's own container. A label may have a path of
     either side: another tool's container can have the folder where Rubedo
     has it, and not the host. */
  let own = { id: null, mounts: [] };
  async function look() {
    const id = place().container || null;
    if (own.id === id) return;
    const me = await mine();
    if (id && !me) return; // Not said this time: ask again.
    own = { id, mounts: (me?.Mounts || []).filter((m) => m.Source && m.Destination !== "/" && !/\.sock$/.test(m.Destination)).map((m) => ({ in: m.Destination.replace(/\/+$/, ""), host: onHost(m.Source).replace(/\/+$/, ""), ro: !m.RW })) };
  }
  /* A path as Rubedo's container has it (`in`) and as the host does. */
  function spot(path) {
    for (const side of ["in", "host"]) {
      const m = own.mounts.filter((x) => path === x[side] || path.startsWith(`${x[side]}/`)).sort((a, b) => b[side].length - a[side].length)[0];
      if (m) { const rest = path.slice(m[side].length); return { in: m.in + rest, host: m.host + rest, ro: m.ro }; }
    }
    return null;
  }
  const hostPath = (path) => spot(path)?.host || path;

  const members = (name) => (last()?.containers || []).filter((c) => c.Labels?.[`${P}project`] === name && c.Labels[`${P}oneoff`] !== "True");
  async function project(name) {
    await look();
    // Never run, or removed: known from the projects folder alone.
    const s = !members(name).length && stacks.get(name);
    if (s) return { name, cs: [], dir: s.dir, files: s.files, envs: [] };
    const cs = members(name), l = cs.reduce((a, c) => (c.Created > a.Created ? c : a), cs[0] || { Labels: {} }).Labels;
    const files = paths(l[`${P}project.config_files`]), dir = paths(l[`${P}project.working_dir`])[0] || (files[0] && dirOf(files[0]));
    // Compose finds the folder's own .env by itself, and minds if one it's told of has gone.
    const envs = paths(l[`${P}project.environment_file`]).filter((e) => e !== `${dir}/.env`);
    // From here on, the host's paths: Compose gives them to the engine for ./data.
    return { name, cs, was: dir, dir: dir && hostPath(dir), files: files.map(hostPath), envs: envs.map(hostPath), version: l[`${P}version`] };
  }

  // Rubedo's image has compose alone; docker:cli has it in the docker command.
  const DC = "dc() { if command -v docker-compose >/dev/null; then docker-compose \"$@\"; else docker compose \"$@\"; fi; }";
  // Room for a big project; the first is what Go's garbage collector aims for.
  const GO = "GOMEMLIMIT=48MiB", ROOM = { Memory: 64 << 20, MemorySwap: 128 << 20 };

  /* The projects folder (RUBEDO_PROJECTS): each folder in it with a compose
     file, by the project's name. */
  let stacks = new Map(), scanned = 0, scanning = false, complained = "";
  const FIND = `cd "$0" || exit 1
${DC}
i=0
for d in */; do
  d=\${d%/}; f=; o=
  for n in docker-compose.yaml docker-compose.yml compose.yml compose.yaml; do [ -f "$d/$n" ] && f=$n; done
  [ -n "$f" ] || continue
  for n in docker-compose.override.yaml docker-compose.override.yml compose.override.yaml compose.override.yml; do [ -f "$d/$n" ] && o=$n; done
  i=$((i + 1))
  { printf '@@%s\\t%s\\t%s\\n' "$d" "$f" "$o"
    cd "$d" && { dc config --format json 2>/dev/null || dc config --no-interpolate --format json 2>/dev/null; }; } > /tmp/$i
  cd "$0"
done
n=0
while [ $n -lt $i ]; do n=$((n + 1)); cat /tmp/$n; echo; done`;
  /* Compose's own rule for a folder's name. */
  const folderName = (d) => d.toLowerCase().replace(/[^a-z0-9_-]/g, "").replace(/^[-_]+/, "") || "project";
  async function scan(changed) {
    if (!place().projects || scanning || Date.now() - scanned < 60000) return;
    scanning = true;
    await look();
    const root = hostPath(onHost(place().projects).replace(/\/+$/, ""));
    try {
      if (!await have()) { emit("notice", { kind: "ok", text: `Downloading ${image()} to read the projects folder…` }); await pullHelper(); }
      const found = new Map(), out = await once(["sh", "-c", FIND, root], { ...ROOM, NetworkMode: "none", SecurityOpt: HOST.SecurityOpt, Mounts: mounts([root], true) });
      for (const part of (out || "").split(/^@@/m).slice(1)) {
        const nl = part.indexOf("\n"), [d, f, o] = part.slice(0, nl).split("\t"), dir = `${root}/${d}`;
        let conf = {};
        try { conf = JSON.parse(part.slice(nl)); } catch { /* invalid: the file's tab says why */ }
        const name = conf.name || folderName(d);
        if (!found.has(name)) found.set(name, { dir, files: [f, o].filter(Boolean).map((x) => `${dir}/${x}`), services: Object.entries(conf.services || {}).map(([n, s]) => view(n, s)) });
      }
      const was = JSON.stringify([...stacks]);
      stacks = found; complained = "";
      if (JSON.stringify([...found]) !== was) changed();
    } catch (e) {
      const t = gone(e) ? `The projects folder ${root} isn't on the Docker host.` : `Couldn't read the projects folder: ${text(e)}`;
      if (t !== complained) emit("notice", { kind: "error", text: t });
      complained = t;
    }
    scanned = Date.now(); scanning = false;
  }

  /* ---- Files on the host ---- */

  const mount = (dir, ro) => ({ Type: "bind", Source: dir, Target: dir, ReadOnly: ro });
  const mounts = (dirs, ro) => [...new Set(dirs)].filter((d) => d && d !== "/").map((d) => mount(d, ro));
  const LOG = { LogConfig: { Type: "json-file" } }; // Its output is read back, whatever the engine's default.
  const HOST = { NetworkMode: "none", SecurityOpt: ["label=disable"] };
  const gone = (e) => /bind source path does not exist|Could not find the file|no such file/i.test(text(e));
  /* The folder itself isn't there, as when only another tool's container has it. */
  const elsewhere = (e, p) => (/bind source path does not exist/i.test(text(e)) ? `${p.dir} isn't on the Docker host. If it's a path in another tool's container, mount the same folder there in Rubedo too: "/the/host/folder:${dirOf(p.dir)}"` : "");

  /* Gives `f` a container that has `path`, and its path there: Rubedo's own,
     or one that has its folder at the same path. */
  async function at(p, path, ro, f) {
    const s = spot(path), dir = dirOf(path);
    if (s && s.ro && !ro) throw new Error(READ_ONLY);
    if (s) return f(own.id, s.in);
    const { Id } = await post("/containers/create", { Image: p.cs[0]?.ImageID || image(), Entrypoint: [""], Cmd: ["-"], Labels: { [HELPER]: "files" }, HostConfig: { ...HOST, Mounts: mounts([dir], ro) } });
    try { return await f(Id, path); } finally { call("DELETE", `/containers/${Id}?force=1&v=1`).catch(() => {}); }
  }
  const read = (p, path) => at(p, path, true, async (id, there) => {
    const f = await openFile(id, there);
    if (f.dir) throw new Error(`${path} is a folder`);
    if (f.size > LIMIT) { f.stop(); throw new Error(`${path} is too large to edit here`); }
    const bytes = new Uint8Array(f.size);
    let n = 0;
    await f.take(f.size, (b) => { bytes.set(b, n); n += b.length; });
    f.stop();
    return { bytes, path: f.path, mode: f.mode, uid: f.uid, gid: f.gid };
  });

  /* A tar archive: [{name, data, mode, uid, gid}]. */
  function tar(files) {
    const parts = [];
    for (const { name, data, mode = 0o644, uid = 0, gid = 0 } of files) {
      const h = new Uint8Array(512), put = (s, o) => h.set(utf8(s), o), oct = (n, len) => n.toString(8).padStart(len - 1, "0");
      if (!(uid <= 0o7777777 && gid <= 0o7777777)) throw new Error(`${name}: can't keep its owner`);
      if (utf8(name).length > 99) throw new Error(`${name}: the name is too long`);
      put(name, 0); put(oct(mode & 0o7777, 8), 100); put(oct(uid, 8), 108); put(oct(gid, 8), 116); put(oct(data.length, 12), 124); put(oct(Math.floor(Date.now() / 1000), 12), 136);
      put("        0", 148); put("ustar\0", 257); put("00", 263);
      put(`${h.reduce((a, b) => a + b, 0).toString(8).padStart(6, "0")}\0 `, 148);
      parts.push(h, data, new Uint8Array((512 - data.length % 512) % 512));
    }
    return new Blob([...parts, new Uint8Array(1024)]);
  }
  const upload = (id, dir, files) => call("PUT", `/containers/${id}/archive?path=${enc(dir)}`, tar(files), { headers: { "Content-Type": "application/x-tar" } });
  /* Writes a file with the owner and mode it had. */
  const write = (p, path, data, like = {}) => at(p, path, false, (id, there) => upload(id, dirOf(there), [{ name: there.split("/").pop(), data, mode: like.mode, uid: like.uid, gid: like.gid }]));

  /* What was read, by a hash the page compares: crypto.subtle needs HTTPS. */
  const seen = new Map(), latest = new Map(), before = new Map(), owners = new Map();
  function hash(b) {
    let x = 0xdeadbeef, y = 0x41c6ce57;
    for (const c of b) { x = Math.imul(x ^ c, 2654435761); y = Math.imul(y ^ c, 1597334677); }
    return `${(x >>> 0).toString(16)}${(y >>> 0).toString(16)}${b.length.toString(16)}`;
  }
  const crlf = (b) => { const i = b.indexOf(10); return i > 0 && b[i - 1] === 13; };
  const decode = (b) => new TextDecoder("utf-8", { fatal: true }).decode(b);
  const encode = (t, like) => utf8(like && crlf(like) ? t.replace(/\r?\n/g, "\r\n") : t);

  const reading = new Set();
  async function file({ name }) {
    const had = latest.get(name);
    // The page asks at every change to a container. Apply checks the file itself.
    if (had && cmp.file && Date.now() - had.when < 60000) return emit("composefile", had.event);
    if (reading.has(name)) return;
    reading.add(name);
    const p = await project(name);
    let event;
    try {
      const f = await read(p, p.files[0]), h = hash(f.bytes);
      seen.set(h, f.bytes);
      owners.set(name, { uid: f.uid, gid: f.gid });
      event = { name, path: p.files[0], text: decode(f.bytes).replace(/\r\n/g, "\n"), hash: h, mtime: 0, restore: before.has(name), back: before.has(name) && hash(before.get(name)) === h };
    } catch (e) { event = { name, error: !p.files.length ? MADE_WITHOUT : elsewhere(e, p) ? elsewhere(e, p) : gone(e) ? NO_FILE : e instanceof TypeError ? "it isn't UTF-8 text" : text(e) }; }
    reading.delete(name);
    latest.set(name, { when: Date.now(), event });
    emit("composefile", event);
  }

  /* ---- docker compose ---- */

  const mine = async () => { const id = place().container; return id ? get(`/containers/${enc(id)}/json`).catch(() => null) : null; };
  /* RUBEDO_COMPOSE_IMAGE, or Rubedo's own image, or docker:cli where Rubedo
     isn't in a container on this engine. */
  let chosen = "";
  const image = () => chosen || "docker:cli";
  async function have() {
    if (!chosen) {
      const me = place().compose_image ? null : await mine();
      chosen = place().compose_image || (me?.Config.Labels?.["rubedo.compose"] ? me.Image : "docker:cli");
    }
    return get(`/images/${enc(image())}/json`).then(() => true, (e) => { if (e.status === 404) return false; throw e; });
  }

  /* Where the engine's socket is on its host: this server may have it under another path. */
  let socket;
  async function hostSocket() {
    if (socket) return socket;
    const h = place(), me = h.socket && await mine();
    // The nearest mount: the socket, or a folder it's in.
    const m = (me?.Mounts || []).filter((x) => x.Destination === h.socket || h.socket.startsWith(`${x.Destination}/`)).sort((a, b) => b.Destination.length - a.Destination.length)[0];
    return (socket = m ? m.Source + h.socket.slice(m.Destination.length) : h.socket || "/var/run/docker.sock");
  }
  const compose = (p, first, ...more) => ["--ansi", "never", ...more, "--project-directory", p.dir, "-p", p.name, ...p.envs.flatMap((e) => ["--env-file", e]), "-f", first, ...p.files.slice(1).flatMap((f) => ["-f", f])].map(shq).join(" ").replace(/^/, "dc ");

  /* A container with docker compose and the project's folders; to apply, with the socket too. */
  async function helper(p, kind, cmd, more) {
    const act = kind === "apply";
    return (await post("/containers/create", {
      Image: image(), Entrypoint: ["sh"], Cmd: cmd, WorkingDir: p.dir, Labels: { [HELPER]: kind }, Healthcheck: { Test: ["NONE"] },
      Env: [GO, `DOCKER_CONFIG=${IN}`, "DOCKER_HOST=unix:///var/run/docker.sock"],
      HostConfig: { SecurityOpt: HOST.SecurityOpt, ...(act ? { UsernsMode: "host" } : {}), ...LOG, ...ROOM, ...more,
        Mounts: [...mounts([p.dir, ...p.files.map(dirOf), ...p.envs.map(dirOf)], !act).map((m) => ({ ...m, ReadOnly: m.ReadOnly || !!spot(m.Source)?.ro })), ...(act ? [{ Type: "bind", Source: await hostSocket(), Target: "/var/run/docker.sock" }] : [])] },
    })).Id;
  }
  const inside = (o) => Object.entries(o).map(([k, data]) => ({ name: `${IN.slice(1)}/${k}`, data: typeof data === "string" ? utf8(data) : data, mode: 0o600 }));

  /* Runs one command in the image with compose, if it's here, and gives what it says. */
  async function once(cmd, host = {}) {
    if (!await have()) return null;
    const { Id } = await post("/containers/create", { Image: image(), Entrypoint: cmd, Cmd: [], Env: [GO], Labels: { [HELPER]: "once" }, Healthcheck: { Test: ["NONE"] }, HostConfig: { ...LOG, ...host } });
    try {
      let out = "";
      const td = new TextDecoder();
      await call("POST", `/containers/${Id}/start`);
      await stream(`/containers/${Id}/logs?follow=1&stdout=1&stderr=1`, demux((_, b) => { out += td.decode(b, { stream: true }); })).done;
      const { StatusCode } = await post(`/containers/${Id}/wait`);
      if (StatusCode) throw new Error(out.trim().split("\n").pop() || `ended with ${StatusCode}`);
      return out;
    } finally { call("DELETE", `/containers/${Id}?force=1&v=1`).catch(() => {}); }
  }

  /* Compose's own words, about the file and not the copy it checked. */
  const words = (out, p) => plain(out).replaceAll(`${IN}/draft.yaml`, p.files[0].split("/").pop()).split("\n").map((l) => /msg="((?:[^"\\]|\\.)*)"/.exec(l)?.[1].replace(/\\(.)/g, "$1") ?? l.trim()).filter(Boolean);
  const unset = (out) => [...new Set([...plain(out).matchAll(/\\?"([A-Za-z_]\w*)\\?" variable is not set/g)].map((m) => m[1]))];
  const problem = (out, p) => { const t = words(out, p).filter((l) => !/variable is not set|attribute `version` is obsolete/.test(l)).join("\n") || "docker compose refused this file"; return { text: t, line: +(/line (\d+)/.exec(t)?.[1] || 0) || undefined }; };
  const blank = (names) => `${names.join(", ")} ${names.length > 1 ? "have" : "has"} no value here and would be blank, so Apply stops. Give ${names.length > 1 ? "them one" : "it one"} on the Variables tab (the project's .env), or write \${${names[0]}:-} if blank is right.`;

  /* The preview asks a container that waits, and removes itself after a while. */
  let bench = null, turn = Promise.resolve();
  async function onBench(p, files, cmd) {
    for (let tries = 0; ; tries++) {
      if (bench?.name !== p.name || Date.now() - bench.when > 240000) {
        const id = await helper(p, "preview", ["-c", "sleep 300"], { AutoRemove: true, NetworkMode: "none" });
        if (bench) call("POST", `/containers/${bench.id}/kill`).catch(() => {});
        await call("POST", `/containers/${id}/start`);
        bench = { id, name: p.name, when: Date.now() };
      }
      try { await upload(bench.id, "/", inside(files)); return await exec(bench.id, ["sh", "-c", cmd]); }
      catch (e) { bench = null; if (tries || ![404, 409].includes(e.status)) throw e; }
    }
  }

  // Uninterpolated, compose leaves the short forms as they are.
  const keys = (x) => (Array.isArray(x) ? x : Object.keys(x || {}));
  const view = (name, s) => ({
    name, image: s.image || "", build: s.build ? s.build.context || "." : null, depends: keys(s.depends_on), networks: keys(s.networks),
    ports: (s.ports || []).map((x) => (typeof x !== "object" ? `${x}` : x.published ? `${x.published}:${x.target}` : `${x.target}`)),
    volumes: (s.volumes || []).map((v) => (typeof v === "string" ? v : `${v.source || ""}:${v.target}`)), kinds: (s.volumes || []).filter((v) => v.type === "volume" && v.source).map((v) => v.source),
  });
  /* Folders by a relative path, such as ./data, that running containers have
     where the label's path is on the host, and `up` would look for where the
     files are: the app would start with an empty one. */
  const strays = (p) => (p.was && p.was !== p.dir ? p.cs.flatMap((c) => (c.Mounts || []).filter((m) => m.Type === "bind" && hostPath(m.Source) !== m.Source).map((m) => ({ svc: c.Labels[`${P}service`], ...m }))) : []);
  function lost(p, conf) {
    for (const m of strays(p)) {
      const v = (conf.services?.[m.svc]?.volumes || []).find((x) => x.type === "bind" && x.target.replace(/\/+$/, "") === m.Destination.replace(/\/+$/, ""));
      if (v && v.source !== m.Source) return `${m.svc} has its data in ${m.Source} on the Docker host, and would start with ${v.source} instead, so Apply stops. To keep the data there, write ${m.Source} in the file. To move it: stop the project, copy the data over, remove the project here, then apply it again.`;
    }
    return "";
  }
  /* Pulled or built again since: `up` compares the image a container was made
     from, which Compose notes in a label, with the one its name means now. */
  const tagged = (n) => { const r = n.replace(/^(?:index\.)?docker\.io\//, "").replace(/^library\//, ""); return r.includes("@") || r.lastIndexOf(":") > r.lastIndexOf("/") ? r : `${r}:latest`; };
  function newer(p, n, s, c) {
    const was = c.Labels[`${P}image`], name = tagged(s.image || `${p.name}-${n}`);
    const now = was && (last()?.images || []).find((i) => (i.RepoTags || []).some((t) => tagged(t) === name));
    return !!now && now.Id !== was;
  }
  /* What `up` would do, by the hashes it goes by itself. */
  const PARTS = ["image", "ports", "environment", "volumes", "depends_on", "build"];
  /* What differs between a service as saved and as edited. */
  function changed(a, b) {
    if (!a || !b) return [];
    const j = JSON.stringify, rest = (s) => j(Object.entries(s).filter(([k]) => !PARTS.includes(k)));
    return [...PARTS.filter((k) => j(a[k]) !== j(b[k])), ...(rest(a) !== rest(b) ? ["settings"] : [])];
  }
  /* As Compose starts them: what a service depends on first. */
  function startOrder(services) {
    const out = new Set(), seen = new Set(), visit = (n) => {
      if (seen.has(n) || !services[n]) return;
      seen.add(n);
      keys(services[n].depends_on).forEach(visit);
      out.add(n);
    };
    Object.keys(services).forEach(visit);
    return [...out];
  }
  /* `was`: the saved file, as `conf`; `touched`: when the project's files last changed. */
  function steps(p, conf, hashes, all, same, was, touched) {
    const out = [];
    for (const n of startOrder(conf.services || {})) {
      const s = conf.services[n];
      const c = p.cs.find((x) => x.Labels[`${P}service`] === n);
      if (!c) { out.push({ n, act: "add", what: [], to: s.build ? "" : s.image }); continue; }
      const made = c.Labels[`${P}config-hash`];
      if (!same && made && hashes[n] && made !== hashes[n]) {
        const what = changed(was?.services?.[n], s);
        // The file is as saved: it changed since the container was made, or else a variable did.
        out.push({ n, act: "chg", what: what.length ? what : [touched && touched <= c.Created ? "vars" : "outside"], from: c.Image, to: s.image });
      }
      else if (newer(p, n, s, c)) out.push({ n, act: "chg", what: ["pulled"], from: s.image, to: s.image });
      else out.push({ n, act: c.State === "running" ? "same" : "start", what: [] });
    }
    for (const n of new Set(p.cs.map((c) => c.Labels[`${P}service`]))) if (!all.includes(n)) out.push({ n, act: "rm", what: [] });
    return [...out.filter((s) => s.act !== "same"), ...out.filter((s) => s.act === "same")];
  }
  const plan = (msg) => (turn = turn.then(() => planned(msg)));
  async function planned({ name, value: { text: draft, seq } }) {
    if (cmp.open !== name || cmp.seq !== seq) return; // Typed on since.
    const p = await project(name), saved = latest.get(name)?.event, dirty = draft !== saved?.text;
    const answer = (e) => emit("composeplan", { name, seq, ...e });
    // The Structure tab asks too; only an edit, or the file open, is worth a container. The file's tab asks again.
    if (!dirty && cmp.tab !== "file") return answer({ steps: [], lazy: true });
    try {
      if (!await have()) return answer({ steps: [], unchecked: `Rubedo checks and applies files with the ${image()} image, which isn't here yet. The first Apply downloads it (about 60 MB); from then on this lists what happens to each service.` });
      const c = compose(p, `${IN}/draft.yaml`);
      const { code, output } = await onBench(p, { "draft.yaml": draft }, `${DC}
${c} config --format json 2>${IN}/err >${IN}/out || { cat ${IN}/err; exit 1; }
cat ${IN}/out; echo; echo @@; ${c} config --hash '*' 2>/dev/null; echo @@; ${c} --profile '*' config --services 2>/dev/null; echo @@; dc version --short; echo @@; stat -L -c %Y ${p.files.map(shq).join(" ")} 2>/dev/null; echo @@; ${dirty ? `${compose(p, p.files[0])} config --format json 2>/dev/null; echo; ` : ""}echo @@; cat ${IN}/err`);
      if (code) return answer({ error: problem(output, p) });
      const [conf, hashes, all, version, times, old, err] = output.split(/^@@\n/m), j = JSON.parse(conf), none = unset(err);
      let was = dirty ? null : j;
      try { was ??= JSON.parse(old); } catch { /* the saved file isn't valid */ }
      const moved = lost(p, j);
      if (moved) return answer({ error: { text: moved } });
      // Another version's hashes differ by themselves; an untouched file isn't "changed" for that.
      const other = p.version && p.version !== version.trim();
      const list = steps(p, j, Object.fromEntries(hashes.trim().split("\n").map((l) => l.split(" "))), all.trim().split("\n"), other && !dirty, was, Math.max(0, ...times.trim().split("\n").map(Number)));
      answer({
        steps: list, runs: !dirty && !!list.length && list.every((s) => s.act === "same"),
        services: Object.entries(j.services || {}).map(([n, s]) => view(n, s)),
        warn: none.length ? { text: blank(none) } : other && dirty ? { text: `Compose ${p.version} made these containers and ${version.trim()} would apply this, so services you didn't change may be recreated too.` } : null,
      });
    } catch (e) { answer({ error: { text: text(e) } }); }
  }

  const WORD = { Pulling: "pulling", Pulled: "pulled", Building: "building", Built: "built", Recreate: "recreating", Recreated: "created", Creating: "creating", Created: "created", Starting: "starting", Started: "started", Running: "started", Healthy: "started", Stopping: "removing", Stopped: "removing", Removing: "removing", Removed: "removed" };
  /* The service a line of Compose's progress is about, and how far it is. */
  function progress(p, line) {
    const m = /^\s*(?:(?:Container|Service|Image)\s+)?(\S+)\s+([A-Z][a-z]+)\b/.exec(line), st = m && WORD[m[2]];
    if (!st) return null;
    const c = p.cs.find((x) => x.Names?.[0] === `/${m[1]}`), svc = c ? c.Labels[`${P}service`] : new RegExp(`^${p.name.replace(/[^\w]/g, "\\$&")}[-_](.+)[-_]\\d+$`).exec(m[1])?.[1];
    const svcs = svc ? [svc] : p.cs.filter((x) => x.Image === m[1]).map((x) => x.Labels[`${P}service`]);
    return { svc: svcs.length || !/^\s*Service/.test(line) ? svcs : [m[1]], state: st, as: m[2] };
  }

  /* Follows a helper's output until it ends, and gives its state. The stream
     can break off first, as when it makes or starts Rubedo itself again. */
  async function follow(id, take) {
    await stream(`/containers/${id}/logs?follow=1&stdout=1&stderr=1`, take).done.catch(() => {});
    for (let heard = Date.now(); ; await sleep(1000)) {
      try { const { State } = await get(`/containers/${id}/json`); if (!State.Running) return State; heard = Date.now(); } catch (e) { if (e.status === 404 || Date.now() - heard > 120000) throw e; }
    }
  }

  let running = null; // The Apply under way.
  async function pullHelper(me = {}) {
    const [from, tag] = split(image());
    let failed = "";
    const s = stream(`/images/create?fromImage=${enc(from)}&tag=${enc(tag)}`, jsonLines((m) => { failed = m.error || failed; }), { method: "POST", auth: auth(hostOf(from)) });
    me.stop = () => s.close();
    await s.done;
    if (failed) throw new Error(`Couldn't download ${image()}: ${failed}`);
  }
  async function apply({ name, value }) {
    if (running) return emit("composeapply", { name, done: true, ok: false, error: `${running.name} is already being applied` });
    const me = (running = { name, stop: null, cancelled: false }), p = await project(name), began = Date.now() / 1000 - 1;
    const base = seen.get(value.base), draft = encode(value.text, base);
    const line = (l) => emit("composeapply", { name, line: l });
    const end = (e) => emit("composeapply", { name, done: true, ok: false, error: null, saved: false, ...e });
    const touched = new Set();
    let id = null, saved = false, out = "";
    const over = () => { if (me.cancelled) throw new Error("cancelled"); };
    try {
      if (!base) throw new Error("the file hasn't been read yet");
      if (spot(p.files[0])?.ro && hash(draft) !== hash(base)) throw new Error(READ_ONLY);
      if (!await have()) { line(`Downloading ${image()}…`); await pullHelper(me); }
      over();
      if (strays(p).length) { // Not left to the plan, which may not have come yet.
        const { code, output } = await onBench(p, { "draft.yaml": draft }, `${DC}\n${compose(p, `${IN}/draft.yaml`)} config --format json 2>/dev/null`), moved = code ? "" : lost(p, JSON.parse(output));
        if (moved) throw new Error(moved);
      }
      over();
      id = await helper(p, "apply", [`${IN}/apply.sh`], {});
      const target = shq(p.files[0]);
      // In one container, so it goes on by itself if this page closes, or if it makes Rubedo again.
      await upload(id, "/", inside({
        "config.json": JSON.stringify({ auths: auths() }), "draft.yaml": draft, "base.yaml": base,
        "apply.sh": `${DC}
out=$(${compose(p, `${IN}/draft.yaml`)} config -q 2>&1) || { printf '%s\\n' "$out"; exit 91; }
case "$out" in *'variable is not set'*) printf '%s\\n' "$out"; exit 92;; esac
cmp -s ${IN}/base.yaml ${target} || exit 93
cmp -s ${IN}/draft.yaml ${IN}/base.yaml || {
  [ -w ${target} ] || { echo "The compose file is read-only"; exit 94; }
  cat ${IN}/draft.yaml > ${target} || { cat ${IN}/base.yaml > ${target}; exit 94; }
}
echo @saved
stop=
up() {
  ${compose(p, p.files[0], "--progress", "plain")} up -d --remove-orphans & pid=$!
  trap 'stop=1; pkill -TERM -P $pid || kill -TERM $pid' TERM
  wait $pid; code=$?
  while kill -0 $pid 2>/dev/null; do wait $pid; code=$?; done
  [ -z "$stop" ] && [ $code = 0 ] || exit $((code ? code : 1))
}
up
# After an Apply that was cut short, Compose tidies up first and starts the rest only the next time.
[ -z "$(${compose(p, p.files[0])} ps -aq --status created)" ] || up
`,
      }));
      over();
      let part = "";
      const td = new TextDecoder(), take = demux((_, b) => {
        part += td.decode(b, { stream: true });
        for (let i; (i = part.indexOf("\n")) >= 0;) {
          const l = plain(part.slice(0, i)).trimEnd();
          part = part.slice(i + 1);
          if (l === "@saved") { saved = true; continue; }
          if (!l.trim()) continue;
          out += `${l}\n`;
          const st = progress(p, l);
          if (st?.svc.length) { if (st.as !== "Running") st.svc.forEach((s) => touched.add(s)); emit("composeapply", { name, svc: st.svc, state: st.state }); }
          else if (!st) line(l.trim());
        }
      });
      await call("POST", `/containers/${id}/start`);
      me.stop = () => call("POST", `/containers/${id}/stop?t=10`).catch(() => {});
      const st = await follow(id, take);
      if (!saved) saved = /^@saved$/m.test(await tail(id, 1000).catch(() => ""));
      const code = st.ExitCode;
      if (saved) { seen.set(hash(draft), draft); latest.delete(name); if (!code) before.delete(name); else if (hash(draft) !== hash(base)) before.set(name, base); } // The same file again: what was before it stays.
      await relist();
      if (me.cancelled) end({ cancelled: true, saved, changed: [...touched], hash: saved ? hash(draft) : value.base });
      else if (code === 0) {
        await sleep(1500);
        await relist();
        const failed = members(name).filter((c) => touched.has(c.Labels[`${P}service`]) && (c.State === "restarting" || c.State === "created" || (c.State === "exited" && !/^Exited \(0\)/.test(c.Status) && c.Created >= began))).map((c) => ({ svc: c.Labels[`${P}service`], id: c.Id, status: c.Status }));
        end({ ok: true, hash: hash(draft), failed });
      } else if (code === 93) { latest.delete(name); end({ conflict: true }); }
      else if (code === 92) end({ error: blank(unset(out)) });
      else if (code === 91) end({ error: problem(out, p).text });
      else end({ saved, hash: saved ? hash(draft) : null, error: out.trim().split("\n").pop() || `docker compose ended with ${code}` });
    } catch (e) {
      end(me.cancelled ? { cancelled: true, saved, changed: [...touched] } : { saved, error: elsewhere(e, p) || text(e) });
    } finally {
      running = null; scanned = 0;
      if (id) call("DELETE", `/containers/${id}?force=1&v=1`).catch(() => {});
    }
  }
  /* Start all, Stop all, Restart all and Remove, by Compose itself: from the
     labels alone, so the file isn't needed, and in a container, so it goes on
     if this page closes or Rubedo is in the project. Restart isn't Compose's
     own, which doesn't wait for what depends_on says to. */
  const ACTIONS = { start: "c start", stop: "c stop", restart: "c stop; s=$?; c start && exit $s", remove: "c down --remove-orphans" };
  async function act(name, action) {
    if (!ACTIONS[action]) throw new Error("No such action");
    if (running?.name === name) throw new Error("it's being applied");
    if (!await have()) { emit("notice", { kind: "ok", text: `Downloading ${image()}, which has docker compose…` }); await pullHelper(); }
    const id = await helper({ dir: "/", files: [], envs: [] }, "apply", ["-c", `${DC}\nc() { dc --ansi never --progress plain -p ${shq(name)} "$@"; }\n${ACTIONS[action]}`], { NetworkMode: "none" });
    try {
      let out = "";
      const td = new TextDecoder();
      await call("POST", `/containers/${id}/start`);
      const { ExitCode } = await follow(id, demux((_, b) => { out += td.decode(b, { stream: true }); }));
      if (ExitCode) throw new Error(plain(out).trim().split("\n").pop() || `docker compose ended with ${ExitCode}`);
    } finally { call("DELETE", `/containers/${id}?v=1`).catch(() => {}); } // Not by force: one still at work goes on, and tidy() has it later.
  }
  function cancel() { if (running) { running.cancelled = true; running.stop?.(); } }
  /* Puts back the file an Apply saved and couldn't bring up. */
  async function restore({ name }) {
    const old = before.get(name), p = await project(name);
    try {
      if (!old) throw new Error("There's nothing to put back");
      const now = await read(p, p.files[0]);
      await write(p, now.path, old, now);
      before.delete(name); latest.delete(name);
      emit("composerestored", { name });
      await file({ name });
    } catch (e) { emit("composerestored", { name, error: text(e) }); }
  }

  /* ---- Variables: the project's .env ---- */

  const envSeen = new Map();
  const envOf = (p) => p.envs[0] || `${p.dir}/.env`;
  async function vars({ name, value }) {
    const p = await project(name);
    try {
      if (!p.dir) throw new Error(NO_FILE);
      const path = envOf(p), old = await read(p, path).catch((e) => { if (/Could not find the file/i.test(text(e))) return null; throw e; });
      let t = old ? decode(old.bytes).replace(/\r\n/g, "\n") : "";
      if (value && envSeen.get(name) !== t) throw new Error(`${path} changed since it was read here. Copy your edits, then open the project again.`);
      if (value) {
        t = value.text;
        // Secrets: a new one is its owner's alone.
        await write(p, old?.path || path, encode(t, old?.bytes), old || { mode: 0o600, ...owners.get(name) });
      }
      envSeen.set(name, t);
      const used = new Map();
      for (const m of (latest.get(name)?.event.text || "").replace(/^\s*#.*$/gm, "").matchAll(/\$\$|\$\{([A-Za-z_]\w*)(?:(:?[-?+])[^}]*)?\}|\$([A-Za-z_]\w*)/g)) if (m[1] || m[3]) used.set(m[1] || m[3], { name: m[1] || m[3], required: /\?/.test(m[2] || ""), default: /-/.test(m[2] || "") });
      emit("composevars", { name, vars: cmpVarParse(t), names: [...used.values()], text: t, path }); // The page's own parser.
    } catch (e) { emit("composevars", { name, error: elsewhere(e, p) || text(e) }); }
  }

  /* What `docker login` keeps, if its folder is mounted where Docker's command would have it here. */
  const CONFIG = "/root/.docker/config.json";
  async function signIns() {
    await look();
    if (!own.mounts.some((m) => CONFIG === m.in || CONFIG.startsWith(`${m.in}/`))) return {};
    return JSON.parse(new TextDecoder().decode((await read(null, CONFIG)).bytes)).auths || {};
  }

  /* Leftovers of a page that closed halfway. */
  async function tidy() {
    chosen = ""; // Another Rubedo may have taken this one's place.
    for (const c of await get(`/containers/json?all=1&filters=${enc(JSON.stringify({ label: [HELPER] }))}`)) if (c.State !== "running" && Date.now() / 1000 - c.Created > 60) call("DELETE", `/containers/${c.Id}?v=1`).catch(() => {});
  }

  return { HELPER, tidy, signIns, once, act, scan, look, hostPath, stacks: () => stacks, commands: { composefile: file, composeplan: plan, composeapply: apply, composecancel: cancel, composerestore: restore, composevars: vars } };
};
