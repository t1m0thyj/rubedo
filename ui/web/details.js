/* What Kiri's engine and app tell its page and Docker's lists leave out: when
   a container stopped and why, its GPUs, when an image was pulled, what a
   service is written in, and what an image won't start without. The rules are
   Kiri's (gpu.rs, composetech.rs, needs.rs), under its licence, Apache-2.0. */
"use strict";
const RubedoDetails = (() => {
  const unix = (t) => { const s = Math.floor(Date.parse(t) / 1000); return s > 0 ? s : null; }; // Docker's "never" is year 1.
  const base = (s) => s.split(/[\\/]/).pop();

  /* ---- A container ---- */

  function gpus(h) {
    const out = [];
    for (const d of h.DeviceRequests || []) {
      const ids = d.DeviceIDs || [];
      if (d.Driver === "cdi") out.push(...ids.filter((x) => /^[^/]+\/gpu=/.test(x)));
      else if (d.Driver === "nvidia" || (d.Capabilities || []).flat().includes("gpu")) { if (ids.length) out.push(`--gpus device=${ids.join(",")}`); else if (d.Count) out.push(d.Count < 0 ? "--gpus all" : `--gpus ${d.Count}`); }
    }
    // A NAS shares its GPU as plain devices, which Kiri's rule doesn't count.
    for (const { PathOnHost: p = "" } of h.Devices || []) if (/^\/dev\/(dri|kfd|nvidia)/.test(p)) out.push(p);
    if (h.Runtime === "nvidia" && !out.length) out.push("nvidia");
    return [...new Set(out)];
  }
  /* The fields Kiri's list has, from Docker's inspect. */
  function container({ State: s = {}, HostConfig: h = {} }) {
    const gpu = gpus(h);
    return {
      KiriStartedAt: unix(s.StartedAt), KiriFinishedAt: unix(s.FinishedAt), KiriExitCode: s.ExitCode, KiriOOMKilled: !!s.OOMKilled,
      // Docker doesn't keep who stopped it. An app that ends at docker stop's own signals (SIGTERM, SIGINT) was stopped; it didn't fail.
      KiriStoppedByUser: s.ExitCode === 143 || s.ExitCode === 130,
      ...(gpu.length ? { KiriGpu: gpu } : {}),
    };
  }

  /* ---- An image ---- */

  const image = (i) => ({ pulled: unix(i.Metadata?.LastTagTime), config: i.Config || {} });

  const LANGS = { bun: "Bun", deno: "Deno", dotnet: ".NET", elixir: "Elixir", go: "Go", kotlin: "Kotlin", nodedotjs: "Node.js", openjdk: "Java", php: "PHP", python: "Python", ruby: "Ruby", rust: "Rust" };
  const ENVS = { NODE_VERSION: "nodedotjs", GOLANG_VERSION: "go", PYTHON_VERSION: "python", DOTNET_VERSION: "dotnet", ASPNET_VERSION: "dotnet", ASPNETCORE_HTTP_PORTS: "dotnet", JAVA_VERSION: "openjdk", JAVA_HOME: "openjdk", RUBY_VERSION: "ruby", PHP_VERSION: "php", RUST_VERSION: "rust", BUN_INSTALL: "bun", DENO_VERSION: "deno", ELIXIR_VERSION: "elixir" };
  const PROGRAMS = { nodedotjs: "node npm npx yarn pnpm", python: "python python3 gunicorn uvicorn celery flask django-admin", dotnet: "dotnet", openjdk: "java", ruby: "ruby bundle rails puma", php: "php php-fpm apache2-foreground", deno: "deno", bun: "bun" };
  const FRAMEWORKS = [["celery", "Celery"], ["gunicorn", "Gunicorn"], ["uvicorn", "Uvicorn"], ["rails", "Rails"], ["next start", "Next.js"]];
  /* The language an image's own settings give away. */
  function language(config) {
    const cmd = [...(config.Entrypoint || []), ...(config.Cmd || [])], line = cmd.join(" "), short = cmd.slice(0, 4).join(" ").slice(0, 48);
    const fw = FRAMEWORKS.find(([w]) => line.includes(w))?.[1] || null;
    for (const [k, slug] of Object.entries(ENVS)) {
      const e = (config.Env || []).find((x) => x.startsWith(`${k}=`));
      if (e) return { slug, fw, how: `image ENV ${e}${cmd.length ? ` · CMD ${short}` : ""}` };
    }
    for (const a of cmd) { const slug = Object.keys(PROGRAMS).find((k) => PROGRAMS[k].split(" ").includes(base(a))); if (slug) return { slug, fw, how: `CMD ${short}` }; }
    return null;
  }
  function role(name, command, ports, fw) {
    const t = `${name} ${command}`.toLowerCase(), any = (...w) => w.some((x) => t.includes(x));
    if (any("scheduler", "cron", "beat")) return "Scheduler";
    if (any("worker", "consumer", "job", "queue") || fw === "Celery") return "Worker";
    if (fw === "Next.js" || ["web", "frontend", "ui", "site", "admin"].includes(name.toLowerCase())) return "Web";
    return ports ? "API" : "Service";
  }
  /* What a service is: a brand and its role, or your own code and its language. */
  function tech({ name, slug, brandRole, local, config, command = "", ports = false, repo = "" }) {
    if (slug && !LANGS[slug]) return { slug, lang: null, fw: null, role: brandRole || "Service", app: false, how: `the image is ${repo}` };
    if (!slug && !local) return { slug: null, lang: null, fw: null, role: "Image", app: false, how: repo ? `the image is ${repo}` : "" };
    const l = (config && language(config)) || (slug ? { slug, fw: null, how: `the image is ${repo}` } : null);
    return { slug: l?.slug || null, lang: LANGS[l?.slug] || null, fw: l?.fw || null, role: role(name, command, ports, l?.fw), app: true, how: l?.how || "" };
  }

  /* ---- What an image won't start without, read from its start script ----
     Only checks that stop the script count: `if [ -z "$VAR" ]` (or `[ -z … ] &&
     …`) whose block exits or calls a function that does, and `${VAR:?message}`. */

  /* The script a container starts with, past init wrappers and a shell running it. */
  function script(config) {
    const argv = [...(config.Entrypoint || []), ...(config.Cmd || [])], flags = () => { while (argv[i]?.startsWith("-")) i++; };
    let i = 0;
    while (i < argv.length && ["tini", "tini-static", "dumb-init", "gosu", "su-exec", "catatonit"].includes(base(argv[i]))) { i++; flags(); }
    if (i < argv.length && ["sh", "bash", "ash", "dash"].includes(base(argv[i]))) {
      i++;
      while (argv[i]?.startsWith("-")) { if (argv[i] === "-c") return argv[i + 1] === undefined ? null : { text: argv[i + 1] }; i++; }
    }
    const p = argv[i];
    if (!p) return null;
    if (p.startsWith("/")) return { paths: [p] };
    if (p.includes("/")) return { paths: [`${(config.WorkingDir || "").replace(/\/+$/, "")}/${p}`] };
    const path = (config.Env || []).find((e) => e.startsWith("PATH="))?.slice(5) || "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin";
    return { paths: path.split(":").filter(Boolean).map((d) => `${d.replace(/\/+$/, "")}/${p}`) };
  }

  const envName = (s) => /^[A-Z][A-Z0-9_]+$/.test(s);
  const varAt = (s) => /^\{?(\w*)/.exec(s)[1];
  const word = (s) => s.trim().split(/\s+/)[0];
  const statements = (code) => code.replace(/&&|\|\|/g, ";").split(/[;{}]/).map((s) => s.trim()).filter(Boolean);
  const exits = (s) => { const m = /^exit\s+["']?(-?\d+)["']?(?:\s|$)/.exec(s); return !!m && Number(m[1]) !== 0; };

  /* Continuations joined, comments left out, and the heredoc a line opens beside it. */
  function lines(text) {
    const raw = text.split(/\r?\n/), out = [];
    for (let i = 0; i < raw.length; i++) {
      let code = raw[i];
      while (code.endsWith("\\") && i + 1 < raw.length) code = code.slice(0, -1) + raw[++i];
      const here = [], term = /<<(?!<)-?\s*["']?(\w+)/.exec(code)?.[1];
      if (term) while (++i < raw.length && raw[i].trim() !== term) here.push(raw[i].trim());
      if (!code.trimStart().startsWith("#")) out.push({ code, here });
    }
    return out;
  }
  /* Functions that end the script: they exit, or call one that does. */
  function fatalFunctions(ls) {
    const bodies = [], fatal = new Set();
    let cur = null;
    for (const { code } of ls) {
      const t = code.trim(), name = /^(?:function\s+)?([\w-]+)\s*\(\)\s*\{$/.exec(t)?.[1];
      if (name) cur = [name, []];
      else if (code.startsWith("}")) { if (cur) bodies.push(cur); cur = null; }
      else cur?.[1].push(...statements(t));
    }
    for (let n = 0; n < 3; n++) for (const [name, body] of bodies) if (body.some((s) => exits(s) || fatal.has(word(s)))) fatal.add(name);
    return fatal;
  }
  /* The -z variables of a condition that fails only when they're empty; null when it depends on something set or equal too. */
  function zeroTests(cond) {
    const toks = cond.trim().split(/\s+/), vars = [], instead = [], unq = (t = "") => t.replace(/^["']+|["']+$/g, "");
    for (let i = 0; i < toks.length; i++) {
      const t = toks[i];
      if (t === "-z") {
        const v = unq(toks[++i]);
        if (toks[i - 2] === "!" || !v.startsWith("$")) return null;
        vars.push(varAt(v.slice(1)));
      } else if (t === "-n" || t === "=" || t === "==") return null;
      else if (t === "!=") { // `[ 'trust' != "$VAR" ]`: setting it is another way past.
        const a = unq(toks[i - 1]), b = unq(toks[++i]), [v, lit] = a.startsWith("$") ? [a, b] : [b, a], name = v.startsWith("$") ? varAt(v.slice(1)) : "";
        if (!envName(name) || !lit || lit.startsWith("$")) return null;
        instead.push(`${name}=${lit}`);
      } else if (/^"*\$/.test(t) && toks[i + 1]?.startsWith("]")) return null; // `[ "$VAR" ]`: only when it's set.
    }
    return vars.length ? { vars, any: cond.includes("||") || toks.includes("-o"), instead } : null;
  }
  /* What the script says when it stops: the heredoc, or the first quoted text. */
  function message(block) {
    let t = block.flatMap((l) => l.here).find((l) => l.trim());
    if (!t) for (const { code } of block) { const m = /(["'])(.*?)\1/.exec(code)?.[2]; if (m && /\p{L}/u.test(m) && !m.startsWith("$")) { t = m; break; } }
    return (t || "").trim().replace(/^error:\s*/i, "").slice(0, 240);
  }

  function needs(text, env = []) {
    const ls = lines(text), fatal = fatalFunctions(ls), own = new Set(), found = [];
    // Its own (`declare VAR`), or given a default (`${VAR:=x}`).
    for (const { code } of ls) {
      for (const s of statements(code)) if (/^(local|declare|typeset|readonly)$/.test(word(s))) for (const w of s.split(/\s+/).slice(1)) if (!w.startsWith("-")) own.add(w.split("=")[0]);
      for (const m of code.matchAll(/\$\{(\w+):=/g)) own.add(m[1]);
    }
    const given = (n) => env.some((e) => e.startsWith(`${n}=`) && e.length > n.length + 1), ends = (st) => st.some((s) => exits(s) || fatal.has(word(s)));
    const add = ({ vars, any, instead }, why) => {
      vars = vars.filter((v) => envName(v) && !own.has(v));
      if (!vars.length || (!any && vars.some(given))) return;
      for (const [name, ...alts] of any ? vars.filter((v) => !given(v)).map((v) => [v]) : [vars]) if (!found.some((n) => n.name === name)) found.push({ name, alts, instead, why });
    };
    for (let i = 0; i < ls.length; i++) {
      const { code } = ls[i], t = code.trim();
      if (t.startsWith("if ")) {
        let cond = t.slice(3), j = i;
        while (!cond.includes("then") && j + 1 < ls.length) cond += ` ${ls[++j].code.trim()}`;
        const at = cond.indexOf("then"), inline = at < 0 ? "" : cond.slice(at + 4).trim();
        if (at >= 0) cond = cond.slice(0, at);
        cond = cond.trim().replace(/;+$/, "");
        let block = [];
        if (/fi$/.test(inline)) { block = [{ code: inline.slice(0, -2), here: [] }]; i = j; } // On one line.
        else {
          for (let k = j + 1, depth = 0; k < ls.length; k++) {
            const c = ls[k].code, w = word(c);
            if (w === "if" && !/;?\s+fi\s*$/.test(c)) depth++;
            else if (w === "fi" || (!depth && (w === "else" || w === "elif"))) { if (!depth) break; depth--; }
            else if (!depth) block.push(ls[k]);
          }
        }
        const z = ends(block.flatMap((l) => statements(l.code))) && zeroTests(cond);
        if (z) add(z, message(block));
      } else if (/^(\[|test )/.test(t) && t.includes("&&")) {
        const at = t.indexOf("&&"), rest = t.slice(at + 2), block = [ls[i]];
        if (rest.trim() === "{") for (let k = i + 1; k < ls.length && ls[k].code.trim() !== "}"; k++) block.push(ls[k]);
        const z = ends([...statements(rest), ...block.slice(1).flatMap((l) => statements(l.code))]) && zeroTests(t.slice(0, at));
        if (z) add(z, message(block));
      }
      for (const m of code.matchAll(/\$\{(\w+):?\?([^}]*)/g)) add({ vars: [m[1]], any: false, instead: [] }, m[2].replace(/^["']+|["']+$/g, ""));
    }
    return found;
  }

  return { container, image, tech, script, needs };
})();
