/* The Builds page: the history BuildKit keeps of `docker build`, asked of the
   engine itself. Kiri runs `docker buildx history` for this. BuildKit speaks
   gRPC, which a page can't, so here is the little of it that takes: one call
   per connection, over /ws (ws.rs), and messages read by field number. */
"use strict";
const RubedoBuilds = ({ open, emit, text, imageLayers }) => {
  /* ---- Protocol Buffers ---- */

  const utf8 = new TextEncoder(), str = (b) => (b ? new TextDecoder().decode(b) : "");
  const join = (...parts) => {
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of parts) { out.set(p, at); at += p.length; }
    return out;
  };
  const varint = (n) => { const out = []; for (; n > 127; n = Math.floor(n / 128)) out.push(n % 128 | 128); return [...out, n]; };
  // Fields to send: [[number, text or whole number], …].
  const message = (fields) => join(...fields.map(([n, v]) => {
    if (typeof v !== "string") return varint(n * 8).concat(varint(Number(v)));
    const b = utf8.encode(v);
    return join(varint(n * 8 + 2), varint(b.length), b);
  }));
  /* A message's fields: numbers, or bytes to read further. */
  function read(b) {
    const got = new Map();
    let at = 0;
    const int = () => { let n = 0, by = 1, c; do { c = b[at++]; n += (c & 127) * by; by *= 128; } while (c > 127); return n; };
    while (b && at < b.length) {
      const key = int(), kind = key & 7, n = key >>> 3;
      let v = null;
      if (kind === 0) v = int();
      else if (kind === 2) { const len = int(); v = b.subarray(at, at += len); }
      else if (kind === 1 || kind === 5) at += kind === 1 ? 8 : 4;
      else throw new Error("BuildKit's answer can't be read");
      if (got.has(n)) got.get(n).push(v); else got.set(n, [v]);
    }
    const one = (n) => got.get(n)?.at(-1);
    return {
      all: (n) => got.get(n) || [], has: (n) => got.has(n),
      num: (n) => one(n) || 0, bytes: one, text: (n) => str(one(n)), in: (n) => read(one(n)),
      time(n) { if (!got.has(n)) return null; const t = read(one(n)); return new Date(t.num(1) * 1000 + t.num(2) / 1e6).toISOString(); },
      map: (n) => Object.fromEntries((got.get(n) || []).map((e) => { const m = read(e); return [m.text(1), m.text(2)]; })),
    };
  }

  /* ---- HTTP/2, as far as one call needs it ---- */

  const DATA = 0, HEADERS = 1, RESET = 3, SETTINGS = 4, PING = 6, GOAWAY = 7, WINDOW = 8, CONTINUATION = 9;
  const END = 1, ACK = 1, END_HEADERS = 4, PADDED = 8, PRIORITY = 32;
  const u32 = (n) => [n >>> 24, n >>> 16 & 255, n >>> 8 & 255, n & 255];
  const at32 = (b, i) => (b[i] * 2 ** 24) + (b[i + 1] << 16 | b[i + 2] << 8 | b[i + 3]);
  const frame = (type, flags, stream, body = []) => join(u32(body.length).slice(1), [type, flags], u32(stream), body);
  const literal = (name, value) => join([0, name.length], utf8.encode(name), [value.length], utf8.encode(value));

  // Header text is Huffman-coded. The codes follow from their lengths; these reach every letter an error is written in.
  const HUFFMAN = (() => {
    const codes = new Map(), by = { 5: "012aceiost", 6: " %-./3456789=A_bdfghlmnpru", 7: ":BCDEFGHIJKLMNOPQRSTUVWYjkqvwxyz", 8: "&*,;XZ", 10: "!\"()?", 11: "'+|", 12: "#>", 13: "\0$@[]~", 14: "^}", 15: "<`{" };
    let code = 0;
    for (let len = 5; len <= 15; len++) { for (const c of by[len] || "") codes.set(`${len} ${code++}`, c); code *= 2; }
    return codes;
  })();
  function unpack(b) {
    let out = "", code = 0, len = 0;
    for (const c of b) for (let i = 7; i >= 0; i--) {
      code = code * 2 + (c >> i & 1);
      const hit = HUFFMAN.get(`${++len} ${code}`);
      if (hit !== undefined) { out += hit; code = len = 0; } else if (len > 15) return out;
    }
    return out;
  }
  /* The headers written out by name, which gRPC's own always are here: we
     allow no table to look others up in, and need none of HTTP's. */
  function headers(b) {
    const out = {};
    let at = 0;
    const int = (bits) => { const top = 2 ** bits - 1; let n = b[at++] & top; if (n === top) for (let by = 1, c = 128; c > 127; by *= 128) { c = b[at++]; n += (c & 127) * by; } return n; };
    const word = () => { const packed = b[at] > 127, n = int(7), w = b.subarray(at, at += n); return packed ? unpack(w) : str(w); };
    while (at < b.length) {
      const c = b[at];
      if (c > 127) { int(7); continue; }
      if (c >> 5 === 1) { int(5); continue; }
      const known = int(c & 64 ? 6 : 4), name = known ? "" : word(), value = word();
      if (name) out[name] = value;
    }
    return out;
  }

  const CONTROL = "/moby.buildkit.v1.Control/", CONTENT = "/containerd.services.content.v1.Content/";
  /* Calls `path` and gives `each` the messages of its answer. Ends early, without an error, after `ms`. */
  function call(path, fields, each = () => {}, ms = 0) {
    let buf = new Uint8Array(0), body = new Uint8Array(0), head = null, ended = false, failed = null;
    const finish = (e) => { if (ended) return; ended = true; failed = e || null; h.close(); };
    function trailers(b, last) {
      const { "grpc-status": status, "grpc-message": why = "" } = headers(b);
      if (status === undefined && !last) return;
      if (!Number(status)) return finish();
      let said = why;
      try { said = decodeURIComponent(why); } catch { /* as it came */ }
      finish(Object.assign(new Error(said || `BuildKit answered ${status}`), { code: Number(status) }));
    }
    function got(type, flags, b) {
      if (type === SETTINGS && !(flags & ACK)) h.send(frame(SETTINGS, ACK, 0));
      if (type === PING && !(flags & ACK)) h.send(frame(PING, ACK, 0, b));
      if (type === RESET || type === GOAWAY) finish(new Error("BuildKit ended the connection"));
      if (type === HEADERS) {
        const pad = flags & PADDED ? b[0] : 0;
        head = { last: flags & END, b: b.slice((flags & PADDED ? 1 : 0) + (flags & PRIORITY ? 5 : 0), b.length - pad) };
      }
      if (type === CONTINUATION && head) head.b = join(head.b, b);
      if ((type === HEADERS || type === CONTINUATION) && flags & END_HEADERS && head) { const { b: all, last } = head; head = null; trailers(all, last); }
      if (type === DATA) {
        body = join(body, flags & PADDED ? b.subarray(1, b.length - b[0]) : b);
        let at = 0;
        for (let n; body.length - at >= 5 && body.length - at - 5 >= (n = at32(body, at + 1)); at += 5 + n) each(read(body.subarray(at + 5, at + 5 + n)));
        body = body.slice(at);
        if (flags & END) finish();
      }
    }
    const h = open({ op: "grpc" }, (bytes) => {
      buf = join(buf, bytes);
      let at = 0;
      try {
        while (!ended && buf.length - at >= 9) {
          const n = buf[at] << 16 | buf[at + 1] << 8 | buf[at + 2];
          if (buf.length - at - 9 < n) break;
          got(buf[at + 3], buf[at + 4], buf.subarray(at + 9, at + 9 + n));
          at += 9 + n;
        }
      } catch (e) { finish(e); }
      buf = buf.slice(at);
    });
    const ask = message(fields), most = u32(2 ** 31 - 1);
    h.send(join(
      utf8.encode("PRI * HTTP/2.0\r\n\r\nSM\r\n\r\n"),
      // No header table, no pushes, and a window as big as they come, so nothing waits for us.
      frame(SETTINGS, 0, 0, [0, 1, 0, 0, 0, 0, 0, 2, 0, 0, 0, 0, 0, 4, ...most]),
      frame(WINDOW, 0, 0, u32(2 ** 31 - 65536)),
      frame(HEADERS, END_HEADERS, 1, join([0x83, 0x86, 4, path.length], utf8.encode(path), [1, 6], utf8.encode("docker"), literal("content-type", "application/grpc"), literal("te", "trailers"))),
      frame(DATA, END, 1, join([0], u32(ask.length), ask)),
    ));
    const timer = ms && setTimeout(finish, ms);
    return h.done.then(() => { if (failed) throw failed; if (!ended) throw new Error("BuildKit broke off"); }, (e) => { throw failed || e; }).finally(() => clearTimeout(timer));
  }

  /* ---- The history ---- */

  // A build record's fields (BuildKit's control.proto).
  const REF = 1, ATTRS = 3, EXPORTERS = 4, ERROR = 5, CREATED = 6, COMPLETED = 7, RESPONSE = 9, RESULT = 10, RESULTS = 11, CACHED = 15, TOTAL = 16, DONE = 17, EXTERNAL = 18;
  const CANCELED = 1, UNIMPLEMENTED = 12;
  const dirs = (p) => p.replace(/\\/g, "/").replace(/\/+$/, "").split("/");

  /* What a build is called. buildx has its folder's name from files on the
     computer that built it; here it is the image's, which the record has. */
  function nameOf(r) {
    const a = r.map(ATTRS), named = a["build-arg:BUILDKIT_BUILD_NAME"];
    if (named) return named;
    const image = r.all(EXPORTERS).map((e) => read(e).map(2).name).find(Boolean) || r.map(RESPONSE)["image.name"];
    if (image) return image.split(",").map((n) => n.replace(/^docker\.io\/(library\/)?/, "").replace(/:latest$/, "")).join(", ");
    const file = [a["vcs:localdir:dockerfile"], a.filename].filter((x) => x && x !== "." && x !== "Dockerfile").join("/"), folder = a["vcs:localdir:context"];
    const from = a.context || (folder && folder !== "." ? folder : "") || (a["vcs:source"] || "").replace(/\.git$/, "") && dirs(a["vcs:source"].replace(/\.git$/, "")).at(-1) || file;
    return from && a.target ? `${from} (${a.target})` : from || a.target || "";
  }
  const row = (r) => ({
    builder: "docker", source: "buildx", id: r.text(REF), name: nameOf(r),
    status: !r.has(COMPLETED) ? "Running" : !r.has(ERROR) ? "Completed" : r.in(ERROR).num(1) === CANCELED || /context canceled/.test(r.in(ERROR).text(2)) ? "Canceled" : "Error",
    started: r.time(CREATED), completed: r.time(COMPLETED), steps: r.num(TOTAL), done: r.num(DONE), cached: r.num(CACHED),
  });
  async function records(ref = "") {
    const found = new Map();
    await call(`${CONTROL}ListenBuildHistory`, [...(ref ? [[2, ref]] : []), [3, true]], (e) => {
      const r = e.in(2), id = r.text(REF);
      if (e.num(1) === 2) found.delete(id); else if (id) found.set(id, r);
    });
    return found;
  }
  async function record(id) {
    const r = (await records(id)).get(id);
    if (!r) throw new Error("This build is no longer in the history");
    return r;
  }
  const why = (e) => (e.code === UNIMPLEMENTED ? "This Docker Engine is too old to keep a history of its builds." : text(e));

  async function builds() {
    try {
      const all = [...(await records()).values()].map(row).sort((a, b) => (a.started < b.started ? 1 : -1));
      emit("builds", { builds: all.slice(0, 300) });
    } catch (e) { emit("builds", { error: why(e) }); }
  }

  /* Something kept beside a record, by its digest. */
  async function blob(digest) {
    const parts = [];
    await call(`${CONTENT}Read`, [[1, digest]], (m) => parts.push(m.bytes(2)?.slice() || new Uint8Array(0)));
    return join(...parts);
  }

  /* Where a failed build stopped: its step, and the Dockerfile around it. The
     record's own error is one line; the rest is kept beside it. */
  async function failure(r, steps) {
    const e = r.in(ERROR), out = { message: e.text(2), step: "", source: "" };
    if (r.has(EXTERNAL)) try {
      for (const d of read(await blob(r.in(EXTERNAL).text(2))).all(3).map(read)) {
        const type = d.text(1), what = type.split("errdefs.")[1]; // Vertex or Source, in JSON or not.
        if (!/^(Vertex|Source)\b/.test(what)) continue;
        const json = what.endsWith("+json") ? JSON.parse(d.text(2)) : null, m = json || d.in(2);
        if (what.startsWith("Vertex")) out.step = steps.get(json ? m.digest : m.text(1))?.name || "";
        else if (json) out.source = lines(m.info?.filename, str(Uint8Array.from(atob(m.info?.data || ""), (c) => c.charCodeAt(0))), (m.ranges || []).map((x) => [x.start?.line || 0, x.end?.line || 0]));
        else out.source = lines(m.in(1).text(1), m.in(1).text(2), m.all(2).map(read).map((x) => [x.in(1).num(1), x.in(2).num(1)]));
      }
    } catch { /* the message will do */ }
    return out;
  }
  function lines(file, all, at) {
    if (!at.length) return "";
    const first = Math.min(...at.map(([a]) => a)), last = Math.max(...at.flat()), hit = (n) => at.some(([a, b]) => n >= a && n <= Math.max(a, b));
    const shown = all.split("\n").map((l, i) => [i + 1, l]).slice(Math.max(0, first - 3), last + 2);
    return `${file}:${first}\n${shown.map(([n, l]) => `${String(n).padStart(4)} | ${hit(n) ? ">>>" : "   "} ${l}`.trimEnd()).join("\n")}`;
  }

  const MOST = 256 * 1024; // Of one step's output, as in Kiri.
  async function build({ id }) {
    try {
      const r = await record(id), running = !r.has(COMPLETED), steps = new Map(), warnings = [];
      const step = (d) => { if (!steps.has(d)) steps.set(d, { name: "", started: null, completed: null, cached: false, error: null, log: "", td: new TextDecoder() }); return steps.get(d); };
      // A running build's goes on until it ends: what it has so far, and the page asks again.
      await call(`${CONTROL}Status`, [[1, id]], (s) => {
        for (const v of s.all(1).map(read)) {
          const x = step(v.text(1)), from = v.time(5), to = v.time(6);
          x.name = v.text(3) || x.name;
          if (from && (!x.started || from < x.started)) x.started = from;
          if (to && (!x.completed || to > x.completed)) x.completed = to;
          if (v.num(4) && !v.num(9)) x.cached = true;
          x.error = v.text(7) || x.error;
        }
        for (const l of s.all(3).map(read)) { const x = step(l.text(1)); if (x.log.length < MOST) x.log += x.td.decode(l.bytes(4), { stream: true }); }
        for (const w of s.all(4).map(read)) warnings.push({ text: w.text(3), detail: w.all(4).map(str).join(" "), url: w.text(5), line: w.in(7).in(1).num(1) || null });
      }, running ? 1000 : 0);
      const a = r.map(ATTRS), all = [...steps.values()].filter((x) => x.name);
      emit("build", {
        ...row(r), total: r.num(TOTAL) || all.length, done: r.num(DONE) || all.filter((x) => x.completed).length, context: a.context || a["vcs:source"] || "", dockerfile: a.filename || "", warnings,
        error: r.has(ERROR) ? await failure(r, steps) : null,
        // Steps in the order they ran; those never reached last.
        steps: all.map(({ td, ...x }) => x).sort((x, y) => (x.started || "~") < (y.started || "~") ? -1 : (x.started || "~") > (y.started || "~") ? 1 : 0),
      });
    } catch (e) { emit("build", { id, source: "buildx", status: "", steps: [], warnings: [], waiting: why(e) }); }
  }

  /* What it was made from, by the provenance kept with it. */
  async function materials(made) {
    const p = made.flatMap((m) => m.all(2).map(read)).find((d) => Object.values(d.map(5)).some((t) => t.startsWith("https://slsa.dev/provenance/")));
    if (!p) return [];
    const said = JSON.parse(str(await blob(p.text(2))));
    return (said.buildDefinition?.resolvedDependencies || said.materials || []).map((m) => ({ URI: m.uri }));
  }

  /* The image a build made, if the engine still has it. */
  async function buildlayers({ id }) {
    const say = (e) => emit("buildlayers", { id, source: "buildx", images: [], materials: [], ...e });
    try {
      const r = await record(id), status = row(r).status;
      const made = [...r.all(RESULT).map(read), ...r.all(RESULTS).map((e) => read(e).in(2))]; // The second, one for each platform.
      const ids = made.flatMap((m) => m.all(3).map((e) => read(e).in(2).text(2)));
      if (status === "Running") return say({ status, unavailable: "The image is made when the build ends." });
      if (!ids.length) return say({ status });
      for (const digest of ids) {
        const image = await imageLayers(digest).catch((e) => { if (e.status !== 404) throw e; });
        if (image) return say({ status, images: [image], materials: await materials(made).catch(() => []) });
      }
      say({ status, unavailable: "This build's image isn't on this Docker Engine: it was removed or replaced since, or sent elsewhere." });
    } catch (e) { say({ error: why(e) }); }
  }

  async function rmbuild({ name, id }) {
    try { await call(`${CONTROL}UpdateBuildHistory`, [[1, id], [3, true]]); } catch (e) {
      // Another removal may have got to it first.
      if (await records(id).then((r) => r.has(id), () => true)) emit("notice", { kind: "error", text: `Couldn't remove the build: ${why(e)}` });
    }
    builds();
  }

  return { builds, build, buildlayers, rmbuild };
};
