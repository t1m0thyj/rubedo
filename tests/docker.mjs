// A Docker Engine for ui.mjs: just the API the page uses, with made-up
// containers and nothing behind them. It keeps every request, so a test can
// say what Docker was asked to do.
import http from "node:http";
import http2 from "node:http2";

export const digest = (c) => "sha256:" + c.repeat(64);
export const COMPOSE_FILE = "services:\n  web:\n    image: nginx:latest\n  db:\n    image: postgres:17\n";
const P = "com.docker.compose.", DIR = "/srv/shop";
// The container Rubedo runs in, for a test that has it in one.
export const SELF = "9".repeat(64);

/* ---- Tar, Docker's log frames, Protocol Buffers ---- */

function tar(name, data) {
  const h = Buffer.alloc(512);
  h.write(name, 0);
  for (const [at, s] of [[100, "0000644\0"], [108, "0000000\0"], [116, "0000000\0"], [124, data.length.toString(8).padStart(11, "0") + "\0"], [136, "00000000000\0"], [156, "0"], [257, "ustar\0"]]) h.write(s, at);
  return Buffer.concat([h, data, Buffer.alloc((512 - data.length % 512) % 512 + 1024)]);
}
function untar(b) {
  const files = {};
  for (let at = 0; b[at];) {
    const size = parseInt(b.toString("latin1", at + 124, at + 135), 8), name = b.toString("utf8", at, b.indexOf(0, at)).split("/").pop();
    files[name] = b.toString("utf8", at + 512, at + 512 + size);
    at += 512 + Math.ceil(size / 512) * 512;
  }
  return files;
}
function framed(text) {
  const b = Buffer.from(text), h = Buffer.alloc(8);
  h[0] = 1; h.writeUInt32BE(b.length, 4);
  return Buffer.concat([h, b]);
}
const varint = (n) => { const out = []; for (; n > 127; n = Math.floor(n / 128)) out.push(n % 128 | 128); return [...out, n]; };
const message = (...fields) => Buffer.concat(fields.flatMap(([n, v]) => {
  if (typeof v === "number") return [Buffer.from([...varint(n * 8), ...varint(v)])];
  return [Buffer.from([...varint(n * 8 + 2), ...varint(Buffer.byteLength(v))]), Buffer.from(v)];
}));

/* ---- The engine ---- */

export class Docker {
  #server = http.createServer((q, r) => this.#answer(q, r).catch((e) => { this.unknown.push(`${q.method} ${q.url}: ${e.stack}`); r.destroy(); }));
  #grpc = http2.createServer();
  #streams = new Set(); // The open /events.

  constructor() {
    this.reset();
    this.#server.on("upgrade", (q, socket, head) => this.#upgrade(q, socket, head));
    this.#grpc.on("stream", (s) => {
      const time = (n) => message([1, n]);
      const record = message([1, "build1"], [3, message([1, "build-arg:BUILDKIT_BUILD_NAME"], [2, "shop-image"])], [6, time(1767000000)], [7, time(1767000009)], [15, 1], [16, 4], [17, 4]);
      const event = message([1, 1], [2, record]), size = Buffer.alloc(5);
      size.writeUInt32BE(event.length, 1);
      s.respond({ ":status": 200, "content-type": "application/grpc" }, { waitForTrailers: true });
      s.on("wantTrailers", () => s.sendTrailers({ "grpc-status": "0" }));
      s.end(Buffer.concat([size, event]));
    });
  }
  listen() { return new Promise((ok) => this.#server.listen(0, "127.0.0.1", () => ok(this.#server.address().port))); }
  close() { this.#server.close(); this.#server.closeAllConnections(); }

  /* As new, for each test. */
  reset() {
    this.asked = [];     // "POST /containers/x/stop"
    this.unknown = [];   // What nothing here answers.
    this.helpers = [];   // The containers Rubedo made: {id, body, files, running}
    this.execs = new Map();
    this.shells = new Map(); // Those with a terminal: exec → container.
    this.file = COMPOSE_FILE;
    this.registry = { "nginx:latest": digest("b"), "postgres:17": digest("c"), "ghcr.io/x/app:1": digest("d") }; // What each tag is there.
    this.private = new Set(["ghcr.io/x/app:1"]); // For those signed in.
    this.pulledAs = null;
    this.login = null;   // The config.json of docker login, in the container Rubedo runs in: see SELF.
    const make = (n, name, Image, ImageID, more = {}) => ({ Id: n.repeat(64), Names: [`/${name}`], Image, ImageID, State: "running", Status: "Up 2 hours", Created: 1767000000, Command: "run", Ports: [], Labels: {}, Mounts: [], NetworkSettings: { Networks: { bridge: {} } }, HostConfig: { NetworkMode: "bridge" }, ...more });
    const shop = (service, image) => ({ Labels: {
      [`${P}project`]: "shop", [`${P}service`]: service, [`${P}oneoff`]: "False", [`${P}config-hash`]: `hash-${service}`, [`${P}image`]: image, [`${P}version`]: "5.8.1",
      [`${P}project.working_dir`]: DIR, [`${P}project.config_files`]: `${DIR}/compose.yaml`,
    } });
    this.containers = [
      make("a", "shop-web-1", "nginx:latest", digest("1"), shop("web", digest("1"))),
      make("b", "shop-db-1", "postgres:17", digest("2"), shop("db", digest("2"))),
      make("c", "cache", "redis:8", digest("3")),
      make("d", "pinned", `redis@${digest("a")}`, digest("3")),
      make("e", "built", "mine:latest", digest("4")),
      make("f", "private", "ghcr.io/x/app:1", digest("5"), { State: "exited", Status: "Exited (0) 2 hours ago" }),
    ];
    const image = (Id, tag, from) => ({ Id, RepoTags: [tag], RepoDigests: from ? [from] : [], Created: 1767000000, Size: 5e7, Labels: {} });
    this.images = [
      image(digest("1"), "nginx:latest", `nginx@${digest("a")}`), image(digest("2"), "postgres:17", `postgres@${digest("c")}`), image(digest("3"), "redis:8", `redis@${digest("a")}`),
      image(digest("4"), "mine:latest"), image(digest("5"), "ghcr.io/x/app:1", `ghcr.io/x/app@${digest("d")}`),
    ];
    this.registry["redis:8"] = digest("a");
  }
  /* Something changed: the page hears of it, as from Docker. */
  changed(Type, Action, ID) { for (const s of this.#streams) s.write(JSON.stringify({ Type, Action, Actor: { ID, Attributes: {} } }) + "\n"); }

  #inspect(c) {
    return {
      Id: c.Id, Name: c.Names[0], Image: c.ImageID, Created: "2026-01-01T00:00:00Z", RestartCount: 0, Mounts: c.Mounts, HostConfig: { ...c.HostConfig, RestartPolicy: { Name: "" } }, NetworkSettings: c.NetworkSettings,
      State: { Status: c.State, Running: c.State === "running", ExitCode: 0, StartedAt: "2026-01-01T00:00:00Z", FinishedAt: "0001-01-01T00:00:00Z" }, Config: { Image: c.Image, Env: [], Cmd: ["run"], Labels: c.Labels },
    };
  }
  /* What a helper with docker compose does, and says. */
  #run(h) {
    if (h.body.Labels["rubedo.helper"] === "preview") return; // It waits to be asked: see #plan.
    h.running = false;
    if (!h.files["apply.sh"]) return;
    if (h.files["base.yaml"] !== this.file) { h.code = 93; return; }
    this.file = h.files["draft.yaml"];
    this.containers[0].Image = /image: (nginx\S*)/.exec(this.file)[1];
    h.log = "@saved\n Container shop-web-1  Recreate\n Container shop-web-1  Recreated\n Container shop-web-1  Started\n";
    this.changed("container", "start", this.containers[0].Id);
  }
  /* The answer to the page's `compose config`, for the draft it uploaded. */
  #plan(draft) {
    const conf = (t) => JSON.stringify({ services: Object.fromEntries([...t.matchAll(/^ {2}(\w+):\n {4}image: (\S+)/gm)].map((m) => [m[1], { image: m[2] }])) });
    const same = draft === this.file;
    return [`${conf(draft)}\n\n`, `web hash-web${same ? "" : "-new"}\ndb hash-db\n`, "web\ndb\n", "5.8.1\n", "1700000000\n", same ? "" : `${conf(this.file)}\n\n`, ""].join("@@\n");
  }

  async #answer(q, r) {
    const url = new URL(q.url, "http://docker"), path = decodeURIComponent(url.pathname.replace(/^\/v\d+\.\d+/, "")), route = `${q.method} ${path}`;
    const parts = [];
    for await (const p of q) parts.push(p);
    const raw = Buffer.concat(parts), body = () => JSON.parse(raw.toString() || "{}");
    const say = (o, status = 200) => { r.writeHead(status, { "Content-Type": "application/json" }); r.end(status === 204 ? undefined : JSON.stringify(o)); };
    this.asked.push(route);

    let m = /^\/(containers|exec|images)\/(.+?)(?:\/(\w+))?$/.exec(path);
    const fixed = {
      "GET /version": { Version: "28.0.4", ApiVersion: "1.48", KernelVersion: "6.8", Platform: { Name: "Docker Engine" } },
      "GET /info": { NCPU: 2, MemTotal: 4e9, OSType: "linux", OperatingSystem: "Test" },
      "GET /images/json": this.images,
      "GET /volumes": { Volumes: [{ Name: "shop_data", Driver: "local", Mountpoint: "/v", Scope: "local", Labels: {}, CreatedAt: "2026-01-01T00:00:00Z" }] },
      "GET /networks": [{ Id: "n".repeat(64), Name: "bridge", Driver: "bridge", Scope: "local", IPAM: { Config: [] }, Containers: {}, Labels: {}, Created: "2026-01-01T00:00:00Z" }],
      "GET /system/df": { LayersSize: 5e7, Images: [], Containers: [], Volumes: [], BuildCache: [] },
    }[route];
    if (fixed) return say(fixed);
    if (route === "GET /events") { r.writeHead(200); r.flushHeaders(); this.#streams.add(r); r.on("close", () => this.#streams.delete(r)); return; }
    if (route === "GET /containers/json") {
      const mine = this.helpers.map((h) => ({ Id: h.id, Names: [`/helper-${h.id}`], Image: h.body.Image, ImageID: "", State: h.running ? "running" : "created", Status: "", Created: Date.now() / 1000, Ports: [], Labels: h.body.Labels, Mounts: [] }));
      return say(url.searchParams.has("filters") ? mine : [...this.containers, ...mine]);
    }
    if (route === "POST /containers/create") {
      const h = { id: `helper${this.helpers.length}`, body: body(), files: {}, running: false, code: 0, log: "" };
      this.helpers.push(h);
      return say({ Id: h.id }, 201);
    }
    if (route === "POST /images/create") { this.pulledAs = JSON.parse(Buffer.from(q.headers["x-registry-auth"] || "bnVsbA", "base64url")); return say({ status: "Done" }); }
    if (route === "POST /auth") return say({ Status: "Login Succeeded" });
    if (path.startsWith("/distribution/")) {
      const name = path.slice(14, -5), now = this.registry[name];
      if (this.private.has(name) && !q.headers["x-registry-auth"]) return say({ message: "unauthorized" }, 401);
      return now ? say({ Descriptor: { digest: now } }) : say({ message: "toomanyrequests: slow down" }, 429);
    }
    if (m?.[1] === "exec") return say({ ExitCode: 0 });
    if (m?.[1] === "images" && m[3] === "json") return say({ Id: this.images.find((i) => i.Id === m[2])?.Id || digest("0"), RepoTags: [], RepoDigests: [], Created: "2026-01-01T00:00:00Z", Config: { Env: [] }, RootFS: { Layers: [] } });
    if (m?.[1] === "containers") {
      const [, , id, what] = m, c = this.containers.find((x) => x.Id === id), h = this.helpers.find((x) => x.id === id);
      if (id === SELF && what === "json") return say({ Id: SELF, Config: { Labels: {} }, Mounts: [{ Source: "/home/me/.docker", Destination: "/root/.docker", RW: false }] });
      if (id === SELF && what === "archive" && url.searchParams.get("path") === "/root/.docker/config.json") return this.login ? r.end(tar("config.json", Buffer.from(JSON.stringify(this.login)))) : say({ message: "Could not find the file" }, 404);
      if (c && what === "json") return say(this.#inspect(c));
      if (c && (what === "start" || what === "stop")) {
        Object.assign(c, what === "start" ? { State: "running", Status: "Up 1 second" } : { State: "exited", Status: "Exited (0) 1 second ago" });
        say(null, 204);
        return this.changed("container", what === "start" ? "start" : "die", c.Id);
      }
      if (h && what === "json") return say({ Id: h.id, State: { Running: h.running, ExitCode: h.code } });
      if (h && what === "start") { h.running = true; this.#run(h); return say(null, 204); }
      if (h && what === "kill") return say(null, 204);
      if (h && what === "logs") return r.end(framed(h.log));
      if (h && what === "archive" && q.method === "PUT") { Object.assign(h.files, untar(raw)); return say(null); }
      if (h && what === "archive") return r.end(tar("compose.yaml", Buffer.from(this.file)));
      if (what === "exec") { const x = `exec${this.execs.size}`; this.execs.set(x, h?.files["draft.yaml"]); if (body().Tty) this.shells.set(x, id); return say({ Id: x }, 201); }
      if (c && what === "stats") { r.writeHead(200); return r.flushHeaders(); } // None yet.
      if (h && what === "wait") return say({ StatusCode: h.code });
      if (h && !what && q.method === "DELETE") return say(null, 204);
    }
    this.unknown.push(route);
    say({ message: `the test's Docker has no ${route}` }, 501);
  }
  #upgrade(q, socket, head) {
    this.asked.push(`${q.method} ${q.url}`);
    socket.on("error", () => {});
    const to = q.headers.upgrade;
    socket.write(`HTTP/1.1 101 UPGRADED\r\nConnection: Upgrade\r\nUpgrade: ${to}\r\n\r\n`);
    if (q.url === "/grpc") { if (head.length) socket.unshift(head); return this.#grpc.emit("connection", socket); }
    const id = q.url.split("/")[2], draft = this.execs.get(id);
    // A shell that only repeats what's typed, until "exit".
    if (this.shells.has(id)) {
      let typed = "";
      socket.write("\x1b]7331;42\x07shell$ ");
      return socket.on("data", (d) => { socket.write(d); typed += d; if (/exit\r/.test(typed)) socket.end(); });
    }
    // Other commands, in the containers themselves, say nothing.
    socket.end(framed(draft ? this.#plan(draft) : ""));
  }
}
