// Rubedo's page in a real browser, against a made-up Docker (docker.mjs).
// Mostly for updates of Kiri: a patch that no longer fits stops the build, but
// a function or an event of Kiri's that changed only shows here.
//
//   cargo build && node tests/ui.mjs [path to rubedo]
//
// It needs Node 22 and Chrome, Chromium or Edge; BROWSER says where, if it
// isn't found. No packages.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { COMPOSE_FILE, digest, Docker, SELF } from "./docker.mjs";

const WAIT = 15000;
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url))), exe = process.platform === "win32" ? ".exe" : "";
const rubedo = path.resolve(process.argv[2] || path.join(process.env.CARGO_TARGET_DIR || path.join(root, "target"), "debug", `rubedo${exe}`));

function browser() {
  if (process.env.BROWSER) return process.env.BROWSER;
  const { PATH = "", ProgramFiles = "", "ProgramFiles(x86)": x86 = "" } = process.env;
  const found = [
    ...["google-chrome", "chromium", "chromium-browser", "microsoft-edge"].flatMap((n) => PATH.split(path.delimiter).map((d) => path.join(d, n))),
    ...[ProgramFiles, x86].flatMap((d) => [path.join(d, "Google/Chrome/Application/chrome.exe"), path.join(d, "Microsoft/Edge/Application/msedge.exe")]),
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  ].find((f) => path.isAbsolute(f) && fs.existsSync(f));
  return found || assert.fail("No browser found: set BROWSER to Chrome, Chromium or Edge");
}
async function until(what, f) {
  let why = "";
  for (const end = Date.now() + WAIT; Date.now() < end; await sleep(50)) try { const v = await f(); if (v) return v; } catch (e) { why = `\n  ${e.message}`; }
  throw new Error(`Waited in vain: ${what}${why}`);
}

/* The browser's DevTools protocol, over its WebSocket. */
class DevTools {
  #ws; #n = 0; #waiting = new Map(); #hears = new Map();
  static async at(url) {
    const d = new DevTools();
    d.#ws = new WebSocket(url);
    d.#ws.onmessage = ({ data }) => {
      const m = JSON.parse(data), w = d.#waiting.get(m.id);
      if (!w) return d.#hears.get(m.sessionId)?.(m.method, m.params);
      d.#waiting.delete(m.id);
      m.error ? w.no(new Error(m.error.message)) : w.ok(m.result);
    };
    await new Promise((ok, no) => { d.#ws.onopen = ok; d.#ws.onerror = () => no(new Error("Can't reach the browser")); });
    return d;
  }
  send(method, params = {}, sessionId) {
    return new Promise((ok, no) => { const id = ++this.#n; this.#waiting.set(id, { ok, no }); this.#ws.send(JSON.stringify({ id, method, params, sessionId })); });
  }
  hear(sessionId, f) { this.#hears.set(sessionId, f); }
}

/* One window with nothing stored. Its functions run in the page, where Kiri's own names are in reach. */
class Page {
  errors = [];
  static async open(tools, url, before = "") {
    const p = new Page();
    p.tools = tools;
    p.context = (await tools.send("Target.createBrowserContext")).browserContextId;
    const { targetId } = await tools.send("Target.createTarget", { url: "about:blank", browserContextId: p.context, width: 1280, height: 800 });
    p.session = (await tools.send("Target.attachToTarget", { targetId, flatten: true })).sessionId;
    tools.hear(p.session, (method, e) => {
      if (method === "Runtime.exceptionThrown") p.errors.push(e.exceptionDetails.exception?.description || e.exceptionDetails.text);
      if (method === "Runtime.consoleAPICalled" && e.type === "error") p.errors.push(e.args.map((a) => a.value ?? a.description).join(" "));
      // The page's security policy among them. An answer such as 404 isn't one: Docker's `unknown` has those that matter.
      if (method === "Log.entryAdded" && e.entry.level === "error" && e.entry.source !== "network") p.errors.push(e.entry.text);
    });
    for (const on of ["Runtime", "Log", "Page"]) await p.send(`${on}.enable`);
    if (before) await p.send("Page.addScriptToEvaluateOnNewDocument", { source: before });
    await p.send("Page.navigate", { url });
    return p;
  }
  send(method, params) { return this.tools.send(method, params, this.session); }
  async run(f, ...args) {
    const { result, exceptionDetails: e } = await this.send("Runtime.evaluate", { expression: `(${f})(...${JSON.stringify(args)})`, awaitPromise: true, returnByValue: true, userGesture: true });
    if (e) throw new Error(e.exception?.description || e.text);
    return result.value;
  }
  until(what, f, ...args) { return until(what, () => this.run(f, ...args)); }
  /* Clicks what's there now, or comes. */
  click(selector) { return this.until(`${selector} to click`, (s) => { const el = document.querySelector(s); if (!el || el.disabled) return false; el.click(); return true; }, selector); }
  shows(text, selector = "#content") { return this.until(`"${text}" in ${selector}`, (s, t) => document.querySelector(s)?.textContent.includes(t), selector, text); }
  close() { return this.tools.send("Target.disposeBrowserContext", { browserContextId: this.context }); }
}

/* ---- The tests ---- */

const docker = new Docker();
// For a page whose Rubedo is in a container of its own.
const INSIDE = `{ const f = fetch; window.fetch = async (u, o) => { const r = await f(u, o); if (!String(u).endsWith("/api/host")) return r; const v = await r.json(); v.docker.container = "${SELF}"; return Response.json(v); }; }`;
const tests = {
  async "every page opens, and the sidebar counts"({ open }) {
    const page = await open();
    await page.shows("cache");
    // Before any page but Containers was opened. The six containers are two of a project, counted there, and four others.
    for (const [view, n] of Object.entries({ containers: 4, compose: 1, images: 5, volumes: 1, networks: 1, builds: 1 })) {
      await page.until(`${n} beside ${view}`, (v, x) => document.getElementById(`n-${v}`).textContent === String(x), view, n);
    }
    for (const [view, text] of Object.entries({ compose: "shop", images: "postgres", volumes: "shop_data", networks: "bridge", builds: "shop-image", containers: "cache" })) {
      await page.click(`button[data-view="${view}"]`);
      await page.shows(text);
    }
    await page.run(() => show("settings"));
    for (const [tab, text] of Object.entries({ appearance: "Theme", storage: "Storage", registries: "Registries", about: "Rubedo", general: "Check for image updates" })) {
      await page.click(`button[data-stab="${tab}"]`);
      await page.shows(text, ".settings-body");
    }
  },

  async "a container stops and starts"({ open }) {
    const page = await open(), id = "c".repeat(64), asked = () => docker.asked.filter((a) => a.startsWith("POST"));
    await page.click(`[data-c="stop"][data-id="${id}"]`);
    await page.click(`[data-c="start"][data-id="${id}"]`); // There once the list has it stopped.
    await page.until("it running again", (i) => ui.containers.find((c) => c.Id === i).State === "running", id);
    assert.deepEqual(asked().filter((a) => a.includes(id)), [`POST /containers/${id}/stop`, `POST /containers/${id}/start`]);
  },

  async "a terminal opens in the container shown, or else Rubedo's"({ open }) {
    docker.containers.push({ ...docker.containers[2], Id: SELF, Names: ["/rubedo"] });
    const page = await open("", INSIDE), opens = (id) => page.until(`terminals to open in ${id[0]}`, (x) => ht.def === x, id);
    await page.until("the lists", () => ui.containers.length === 7);
    await page.run(() => send("term", { name: "shells" }));
    await opens(SELF);
    for (const id of ["a".repeat(64), "c".repeat(64)]) {
      await page.run((x) => openDetail(x), id);
      await opens(id);
    }
    await page.run((x) => openDetail(x), "f".repeat(64)); // Not running.
    await opens(SELF);
  },

  async "a container's Terminal tab is a shell in it"({ open }) {
    const page = await open("#/containers/cache/terminal"), has = (t) => page.shows(t, ".term");
    const type = async (text) => { await page.run(() => ct.term.focus()); await page.send("Input.insertText", { text }); };
    const enter = () => page.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" });
    await has("shell$");
    assert.deepEqual([...docker.shells.values()], ["c".repeat(64)]);
    await type("hello");
    await has("shell$ hello");
    await page.click('[data-dtab="overview"]');
    await page.click('[data-dtab="terminal"]');
    await has("shell$ hello"); // The same one.
    await enter();
    await type("exit");
    await enter();
    await has("Shell exited");
    await page.click("[data-ctreconnect]");
    await page.until("a new shell", () => /shell\$/.test(document.querySelector(".term").textContent) && !/hello|exited/.test(document.querySelector(".term").textContent));
    assert.equal(docker.shells.size, 2);
  },

  async "a project's compose file is edited and applied"({ open }) {
    const page = await open("#/compose/shop/file"), edited = COMPOSE_FILE.replace("nginx:latest", "nginx:1.29");
    await page.until("the file", (t) => document.getElementById("cmp-ta")?.value === t, COMPOSE_FILE);
    await page.run((t) => { const ta = document.getElementById("cmp-ta"); ta.value = t; ta.dispatchEvent(new Event("input", { bubbles: true })); }, edited);
    await page.shows("nginx:1.29", "#cmp-plan");
    await page.click("[data-cmpapply]");
    await until("the file to be saved", () => docker.file === edited);
    await page.until("Apply to end", () => !cmp.applying && !cmpDirty());
    assert.equal(await page.run(() => cmp.failed?.error || cmp.unapplied?.error || ""), "");

    const { body, files } = docker.helpers.find((h) => h.body.Labels["rubedo.helper"] === "apply"), { Mounts, Memory } = body.HostConfig;
    assert.deepEqual([body.Image, Memory, files["base.yaml"], files["draft.yaml"]], ["test/compose", 64 << 20, COMPOSE_FILE, edited]);
    assert.deepEqual(Mounts.map((m) => [m.Target, !!m.ReadOnly]), [["/srv/shop", false], ["/var/run/docker.sock", false]]);
    assert.match(files["apply.sh"], /'-p' 'shop' '-f' '\/srv\/shop\/compose\.yaml' up -d --remove-orphans/);
    await page.run(() => show("containers"));
    assert.equal(await page.run(() => ui.containers.some((c) => /helper/.test(c.Names[0]))), false, "Rubedo's own containers aren't listed");
  },

  async "a project restarts by Compose"({ open }) {
    const page = await open("#/compose/shop");
    await page.click('[data-g="restart"][data-project="shop"]');
    const h = await until("a helper", () => docker.helpers.find((x) => x.body.Labels["rubedo.helper"] === "apply"));
    assert.match(h.body.Cmd.at(-1), /-p 'shop'[^]*c stop; s=\$\?; c start && exit \$s$/);
    await until("it to be cleared away", () => docker.asked.includes(`DELETE /containers/${h.id}`));
    assert.equal(docker.asked.some((a) => /\/containers\/[ab]{64}\/(re)?st(art|op)$/.test(a)), false, "not container by container");
  },

  async "image updates are checked once a day, when asked for"({ open }) {
    const page = await open("#/settings/general");
    // What the page says of updates, from the start.
    await page.until("the page", () => { window.said = []; const on = kiri.on; kiri.on = (e) => { if (e.type === "notice") said.push(e.text); return on(e); }; return true; });
    const KEY = "rubedo.updates", looked = () => docker.asked.filter((a) => a.includes("/distribution/")).map((a) => a.slice(18, -5)).sort();
    const turn = (on) => page.click(`[data-imageupdates="${+on}"]`), state = () => page.run((k) => JSON.parse(localStorage.getItem(k)), KEY);
    const status = (t) => page.until(`"${t}" in Settings`, (x) => document.querySelector("[data-imageupdates]").closest(".pref").textContent.includes(x), t);
    // Off and on again, `ago` after the last check.
    const later = async (ago) => { await turn(false); await page.run((k, t) => { const s = JSON.parse(localStorage.getItem(k)); localStorage.setItem(k, JSON.stringify({ ...s, at: t, tried: t })); }, KEY, Date.now() - ago); await turn(true); };
    const HOUR = 3600e3, TAGS = ["ghcr.io/x/app:1", "nginx:latest", "postgres:17", "redis:8"];
    await page.until("the lists", () => ui.containers.length === 6);
    await sleep(300);
    assert.deepEqual(looked(), [], "off by default");

    docker.private.add("redis:8");
    await turn(true);
    await status("Checked just now: 1 image has an update.");
    await status("Docker Hub refused redis:8: if it's private");
    await status("refused ghcr.io/x/app:1: if it's private, sign in under Registries.");
    assert.deepEqual(looked(), TAGS, "each tag once; none pinned or built here");
    assert.deepEqual(await page.run(() => said), ["1 image has an update: nginx:latest"]);
    await page.shows("1 image has an update: nginx:latest", "body");

    // Which of the list's containers have a dot, once `has` is there.
    const dots = async (view, has, want) => {
      await page.run((v) => show(v), view);
      await page.shows(has);
      await page.until(`dots in ${view} on: ${want || "none"}`, (w) => [...document.querySelectorAll("#content tr.row:has(.upd-dot)")].map((r) => r.dataset.key[0]).join() === w, want);
    };
    await dots("containers", "cache", "");
    await dots("compose", "shop-web-1", "a");
    await page.run((id) => openDetail(id), "a".repeat(64));
    await page.until("the dot on its page", () => document.querySelector(".dhead .upd-dot"));
    await page.run(() => { setPref("tab", "general"); show("settings"); });

    await later(23 * HOUR);
    await sleep(300);
    assert.equal(looked().length, 4, "not twice in a day");
    await later(25 * HOUR);
    await until("the next day's check", () => looked().length === 8);
    await status("Checked just now");
    assert.equal(await page.run(() => said.length), 1, "no news, so nothing said");

    docker.images[0].RepoDigests = [`nginx@${digest("b")}`];
    docker.changed("image", "pull", "nginx:latest");
    await status("nothing newer.");
    await dots("compose", "shop-web-1", "");
    await page.run(() => show("settings"));

    // The way there, and signing in asks again without waiting a day.
    await page.click(".pref [data-stab=\"registries\"]");
    await page.shows("Sign in to a registry", ".settings-body");
    const HUB = "https://index.docker.io/v1/", still = async () => (await state()).failed.map(([name]) => name).join();
    for (const [server, left] of [[HUB, "ghcr.io/x/app:1"], ["ghcr.io", ""]]) {
      await page.run((name) => send("login", { name, value: { username: "me", secret: "s" } }), server);
      await until(`the check after signing in to ${server}`, async () => (await still()) === left);
    }
    await page.run(() => send("pull", { name: "redis:8" }));
    await until("a pull as who signed in", () => docker.pulledAs?.username === "me" && docker.pulledAs.serveraddress === HUB);
    await page.click('button[data-stab="general"]');
    await page.until("no more of it", () => !document.querySelector(".settings-body").textContent.includes("refused"));

    docker.registry = {};
    await later(25 * HOUR);
    await until("a check that fails", async () => (await state()).failed.length === 4);
    await status("toomanyrequests: slow down");
    assert.ok(Date.now() - (await state()).at > 24 * HOUR, "tried again in an hour, not a day");
  },

  async "docker login's sign-ins are used, and left alone"({ open }) {
    const page = await open("#/settings/general", INSIDE); // With Docker's folder mounted.
    const settings = (tab, t) => page.click(`button[data-stab="${tab}"]`).then(() => page.shows(t, ".settings-body"));
    const HUB = "https://index.docker.io/v1/", auth = Buffer.from("me:a:b").toString("base64");
    await page.click('[data-imageupdates="1"]');
    await page.shows("refused ghcr.io/x/app:1: if it's private", ".settings-body");

    docker.login = { auths: { [HUB]: { auth }, [`${HUB}access-token`]: { auth: Buffer.from("no:no").toString("base64") }, "ghcr.io": { auth }, "quay.io": {} } };
    await settings("registries", "Signed in as me · in config.json"); // Read anew.
    assert.deepEqual(await page.run(() => ui.logins.items.map((i) => i.server)), [HUB, "ghcr.io"]);
    await settings("general", "Checked just now");
    await page.until("the private image to be asked about again", () => !document.querySelector(".settings-body").textContent.includes("refused"));
    await page.run(() => send("pull", { name: "redis:8" }));
    await until("a pull with it", () => docker.pulledAs?.password === "a:b" && docker.pulledAs.username === "me" && docker.pulledAs.serveraddress === HUB);

    await settings("registries", "ghcr.io");
    await page.click('[data-logout="ghcr.io"]');
    await page.shows("docker logout ghcr.io", "body");
    await page.until("it still there", () => document.querySelector('[data-logout="ghcr.io"]:not(:disabled)'));
  },
};

/* ---- Running them ---- */

const freePort = () => new Promise((ok) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => ok(port)); }); });
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "rubedo-ui-")), started = [];
function start(cmd, args, env) {
  const p = spawn(cmd, args, { stdio: ["ignore", "ignore", "pipe"], env: { ...process.env, ...env } });
  p.said = "";
  p.stderr.on("data", (d) => { p.said = (p.said + d).slice(-4000); });
  p.on("error", (e) => { p.said += e.message; });
  started.push(p);
  return p;
}
const alive = (p) => { if (p.exitCode !== null || !p.pid) { console.error(`${p.spawnfile} didn't start: ${p.said || "no such program?"}`); process.exit(1); } };

// However this ends.
process.on("exit", () => {
  for (const p of started) p.kill();
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* left in the temp folder */ }
});

let failed = 0;
try {
  const port = await freePort(), url = `http://127.0.0.1:${port}/`;
  // Nothing of this shell's settings for a real Rubedo.
  const server = start(rubedo, [], { DOCKER_HOST: `tcp://127.0.0.1:${await docker.listen()}`, RUBEDO_LISTEN: `127.0.0.1:${port}`, RUBEDO_COMPOSE_IMAGE: "test/compose", RUBEDO_AUTH: "", RUBEDO_HOSTS: "", RUBEDO_PROJECTS: "" });
  await until("Rubedo to answer", async () => { alive(server); return (await fetch(`${url}healthz`)).ok; });
  // No sandbox: a CI runner may not allow one, and only this page is opened.
  const chrome = start(browser(), ["--headless=new", "--no-sandbox", "--disable-gpu", "--no-first-run", "--lang=en-US", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "about:blank"]);
  const at = await until("the browser", () => { alive(chrome); const [p, id] = fs.readFileSync(path.join(profile, "DevToolsActivePort"), "utf8").split("\n"); return id && `ws://127.0.0.1:${p}${id}`; });
  const tools = await DevTools.at(at);

  for (const [name, test] of Object.entries(tests)) {
    docker.reset();
    const pages = [], began = Date.now();
    const open = async (hash = "", before) => { const p = await Page.open(tools, url + hash, before); pages.push(p); return p; };
    let why = "";
    try { await test({ open }); } catch (e) { why = e.stack; }
    const wrong = [...new Set([...pages.flatMap((p) => p.errors.map((e) => `The page: ${e}`)), ...docker.unknown.map((u) => `Not answered: ${u}`)])].slice(0, 10);
    if (why || wrong.length) { failed++; console.log(`FAIL ${name}\n${[why, ...wrong].filter(Boolean).join("\n").replace(/^/gm, "  ")}`); } else console.log(`ok   ${name} (${Date.now() - began} ms)`);
    for (const p of pages) await p.close();
  }
} finally {
  for (const p of started) p.kill();
  docker.close();
  await sleep(500); // The browser still writes to its profile as it ends.
}
console.log(failed ? `${failed} failed` : `All ${Object.keys(tests).length} passed`);
process.exit(failed ? 1 : 0);
