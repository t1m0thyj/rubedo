// The changes to Kiri's index.html for a browser and a standard Docker Engine.
// Each `from` must be in the page exactly once, or the build stops.

/// (why, from, to)
const PATCHES: &[(&str, &str, &str)] = &[
    ("the page talks to its own server, and wterm runs WebAssembly", "script-src /*SCRIPT_HASHES*/;", "script-src 'self' 'wasm-unsafe-eval' /*SCRIPT_HASHES*/;"),
    ("the same, for fetch and WebSockets", "connect-src 'none';", "connect-src 'self';"),
    ("title and icon", "<title>Kiri</title>", "<title>Rubedo</title><link rel=\"icon\" href=\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 30 32'%3E%3Cpath d='M15 1 28 9v14l-13 8-13-8V9z' fill='%23C8323C'/%3E%3Cpath d='M15 1 28 9l-13 8L2 9z' fill='%23EE6A62'/%3E%3Cpath d='M15 17v14L2 23V9z' fill='%23A3202F'/%3E%3C/svg%3E\">"),
    // Installed as an app. The browser fetches the manifest without the password unless told to send it.
    ("installable", "manifest-src 'none';", "manifest-src 'self';"),
    ("the same: the manifest", "<meta http-equiv=\"Content-Security-Policy\"", "<link rel=\"manifest\" href=\"/app.webmanifest\" crossorigin=\"use-credentials\">\n<meta name=\"theme-color\" content=\"#121920\">\n<meta http-equiv=\"Content-Security-Policy\""),
    // No router gives containers names here: their published ports are where they answer.
    ("a container's address", "function localUrl(c, name) {\n", "function localUrl(c, name) {\n  return Rubedo.localUrl(c);\n"),
    ("a port is on the Docker host, not on the computer looking", "const portHref = (p) => `http://localhost:${Number(p.PublicPort)}`;", "const portHref = (p) => Rubedo.portUrl(p.PublicPort);"),
    ("no docker context to switch", "function ctxStatusItem() {\n", "function ctxStatusItem() {\n  return \"\";\n"),
    ("its own name", "return trFill(w || trBare(s), vars, w && RTL.test(LANG)); }", "return trFill((w || trBare(s)).replace(/\\bKiri\\b/g, \"Rubedo\"), vars, w && RTL.test(LANG)); }"),
    ("the same, in plurals", "return trFill(w || trBare(s), { n, ...vars }, w && RTL.test(LANG)); }", "return trFill((w || trBare(s)).replace(/\\bKiri\\b/g, \"Rubedo\"), { n, ...vars }, w && RTL.test(LANG)); }"),
    // Compose files (ui/web/compose.js). Plans come from the docker:cli image, which may not be here yet.
    ("why a compose file can't be read", "tr(\"The compose file isn't on this computer: {error}\", { error: esc(e) });", "`Can't read the compose file: ${esc(e)}`;"),
    ("plan: only made for the file's tab", "  if (!cmp.plan) cmpPlanSoon();\n  cmpJump();", "  if (!cmp.plan || cmp.plan.lazy) cmpPlanSoon();\n  cmpJump();"),
    ("plan: not made yet", "${!d ? tr(\"Nothing yet: the file matches", "${pl0?.unchecked ? pl0.unchecked : !d ? tr(\"Nothing yet: the file matches"),
    ("the same, read whether or not the file is edited", "  const steps = pl?.steps || [], n = (a) =>", "  const pl0 = cmp.plan, steps = pl?.steps || [], n = (a) =>"),
    ("the same: Apply works without it", "(cmpDirty() || cmpFresh() || cmpPending() || !!cmpUnapplied());\n// Apply waits", "(cmpDirty() || cmpFresh() || cmpPending() || !!cmpUnapplied() || !!cmp.plan?.unchecked);\n// Apply waits"),
    ("the same: the file's state", ": cmp.plan ? tr(\"Saved, matches what runs\")", ": cmp.plan && !cmp.plan.unchecked ? tr(\"Saved, matches what runs\")"),
    // Variables are the project's own .env file, where docker compose reads them too.
    ("variables: always there", "const cmpVarsOn = () => prefs.composeVars === true;", "const cmpVarsOn = () => true;"),
    ("variables: where they are", "${tr(\"Values are kept in Kiri's state folder in plain text.\")}", "Kept in <span class=\"mono\">${esc(cmp.vars.path)}</span>; Apply the compose file to use them."),
    ("variables: why they can't be read", "return setHTML(el, `<p>${cmpSpin()}</p>`);\n  }", "return setHTML(el, cmp.varErr ? `<p class=\"warn\">${esc(cmp.varErr)}</p>` : `<p>${cmpSpin()}</p>`);\n  }"),
    ("variables: read again with the project", "cmp.map = { z: null, focus, q: \"\" };\n  send(\"composefile\"", "cmp.map = { z: null, focus, q: \"\" };\n  cmp.vars = null; cmp.varAsked = cmp.varErr = \"\";\n  send(\"composefile\""),
    // The tab is drawn again at every change to a container.
    ("variables: keep what's typed", "  ta.value = typeof cmp.vars.text === \"string\"", "  ta.value = typeof cmp.vars.draft === \"string\" ? cmp.vars.draft : typeof cmp.vars.text === \"string\""),
    ("the same, as it's typed", "  const ta = $(\"cmp-vars-ta\"); if (!ta) return;\n  $(\"cmp-vars-pre\").innerHTML", "  const ta = $(\"cmp-vars-ta\"); if (!ta) return;\n  if (cmp.vars) cmp.vars.draft = ta.value;\n  $(\"cmp-vars-pre\").innerHTML"),
    // Keys: Ctrl or ⌘, as the visitor's computer has it. Ctrl+F stays the browser's own outside logs.
    (
        "find",
        "if ((WIN ? ev.ctrlKey : ev.metaKey) && !ev.altKey && !ev.shiftKey && (ev.key.toLowerCase() === \"k\" || ev.key.toLowerCase() === \"f\")) {",
        "if ((ev.ctrlKey || ev.metaKey) && !ev.altKey && !ev.shiftKey && !ev.target.closest?.(\".htx\") && (ev.key.toLowerCase() === \"k\" || (ev.key.toLowerCase() === \"f\" && $(\"log-filter\")?.isConnected))) {",
    ),
    ("the find key's name", "$(\"gkbd\").textContent = WIN ? \"Ctrl K\" : \"⌘K\";", "$(\"gkbd\").textContent = Rubedo.mac ? \"⌘K\" : \"Ctrl K\";"),
    ("the sidebar's key", "if ((WIN ? ev.ctrlKey : ev.metaKey) && !ev.altKey && !ev.shiftKey && ev.key.toLowerCase() === \"b\"", "if ((ev.ctrlKey || ev.metaKey) && !ev.altKey && !ev.shiftKey && ev.key.toLowerCase() === \"b\""),
    // Browsers keep Ctrl+Shift+T and Ctrl+Shift+W for themselves.
    ("terminal tab keys", "{ toggle: \"F4\", zin: \"Ctrl+=\", zout: \"Ctrl+−\", z0: \"Ctrl+0\", newtab: \"Ctrl+Shift+T\", close: \"Ctrl+Shift+W\",", "{ toggle: \"F4\", zin: \"Ctrl+=\", zout: \"Ctrl+−\", z0: \"Ctrl+0\", newtab: \"Alt+Shift+T\", close: \"Alt+Shift+W\","),
    ("the same, pressed", "  if (WIN || LINUX) {\n    if (ev.ctrlKey && ev.shiftKey && !ev.altKey) {", "  if (ev.altKey && ev.shiftKey && !ev.ctrlKey && !ev.metaKey && (ev.code === \"KeyT\" || ev.code === \"KeyW\")) return ev.code === \"KeyT\" ? \"newtab\" : \"close\";\n  if (WIN || LINUX) {\n    if (ev.ctrlKey && ev.shiftKey && !ev.altKey) {"),
    ("insecure registries and mirrors are in dockerd's own daemon.json", "${regListPane(\"insecure\")}${regListPane(\"mirrors\")}</div>` : curTab === \"kubernetes\"", "</div>` : curTab === \"kubernetes\""),
    ("where a sign-in goes", "${tr(\"Signed in to a registry, Kiri pulls its private images, and docker uses the same sign-in.\")}", "Signed in to a registry, Rubedo pulls its private images. A sign-in made here is forgotten when this tab closes. For one that lasts, use docker login on the Docker host and mount its folder, as Rubedo's user guide says."),
    ("signing in to registries works", "const loginsOn = () => ui.loginsOn === true;", "const loginsOn = () => true;"),
    // Docker can't change a container in place: rubedo makes it again, and says what that loses.
    (
        "what changing the environment does",
        "${raw(tr(\"<b>Kept:</b> the container itself, its files, image, ports, volumes, network and restart policy.\"))}</span>",
        "<b>Kept:</b> its name, image, ports, volumes, networks and restart policy.</span>\n      <span class=\"warn\">Docker makes the container again, with a new ID: files written in it outside its volumes are lost.</span>",
    ),
    ("what changing ports does", "${c.State === \"running\" ? \" \" + tr(\"The container keeps running.\") : \"\"}</p>", " Docker makes the container again, with a new ID: files written in it outside its volumes are lost.</p>"),
    ("publishing a port a container listens on: Docker makes it again, so ask first", "  if (!ports?.length) return;\n  ui.listening.delete(id);\n  send(\"ports\", { id, ports: ports.map((p) => ({ container_port: p.container_port, host_port: p.host_port, proto: \"tcp\", host_ip: \"\" })) });\n  render();", "  if (!ports?.length) return;\n  confirmRemove(`Publish ${esc(listenPorts(ports))}?`, `On the Docker host, open to its network: ${esc(listenTargets(ports))}. Docker makes the container again, with a new ID: files written in it outside its volumes are lost.`, tr(\"Publish\"), () => {\n    ui.listening.delete(id);\n    send(\"ports\", { id, ports: ports.map((p) => ({ container_port: p.container_port, host_port: p.host_port, proto: \"tcp\", host_ip: \"\" })) });\n    render();\n  });"),
    ("the same: where", "(p.host_port ? `localhost:${p.host_port}` : tr(\"a free port\"))", "(p.host_port ? `port ${p.host_port}` : tr(\"a free port\"))"),
    ("ports: localhost", "tr(\"Port on your {host} (localhost) → port inside the container. Leave the {host} side empty to pick a free one.\", { host: tr(HOST) })", "\"Port on the Docker host → port inside the container. Leave the host side empty to pick a free one.\""),
    ("Docker counts an image unpacked", "<b>${size(im.size)}</b> <span class=\"muted\">${tr(\"compressed\")}</span>", "<b>${size(im.size)}</b> <span class=\"muted\">on disk</span>"),
    // Its own name, so its own mark: a red stone, for the last stage of the alchemists' work.
    ("search", "tr(\"Search Kiri…\")", "\"Search…\""),
    ("mark", "<g transform=\"skewX(-10) translate(5 0)\"><rect x=\"2\" y=\"1\" width=\"26\" height=\"30\" rx=\"8\" fill=\"#E0B420\"/>\n  <path d=\"M2 9a8 8 0 0 1 8-8h10a8 8 0 0 1 8 8v-.5H2z\" fill=\"#F2CF5B\"/>\n  <ellipse cx=\"12\" cy=\"15\" rx=\"2.6\" ry=\"3\" fill=\"#0F1419\"/><ellipse cx=\"20\" cy=\"15\" rx=\"2.6\" ry=\"3\" fill=\"#0F1419\"/></g></svg>`;", "<path d=\"M15 1 28 9v14l-13 8-13-8V9z\" fill=\"#C8323C\"/><path d=\"M15 1 28 9l-13 8L2 9z\" fill=\"#EE6A62\"/><path d=\"M15 17v14L2 23V9z\" fill=\"#A3202F\"/></svg>`;"),
    // Kiri's mark there says a container has an address, which is under its name too.
    ("a waiting update on a container's icon: in the lists", "${reach ? `<span class=\"kbadge\" title=\"${tr(\"Reachable at {addr}\", { addr: esc(domain) })}\">${KDOT}</span>` : \"\"}", "${Rubedo.updateDot(c)}"),
    ("the same: on its page", "${reachable ? `<span class=\"kbadge\" title=\"${tr(\"Reachable at {url}\", { url: esc(domain) })}\">${KDOT}</span>` : \"\"}", "${Rubedo.updateDot(c)}"),
    ("the visitor's system, not the server's", "const OS = WIN ? \"Windows\" : LINUX ? \"Linux\" : \"macOS\",", "const OS = \"the browser\","),
    ("about: kernel", "<dt>${tr(VM)}</dt><dd>${a?.running ? `${a.awake ? tr(\"Running\") : tr(\"Asleep\")} · ${tr(\"kernel {version}\", { version: esc(a.kernel) })}` : \"—\"}</dd>", "<dt>Kernel</dt><dd>${esc(a?.kernel || \"—\")}</dd>"),
    ("about: name", "<div class=\"n\">Kiri <span class=\"devband\">DEV</span></div><div class=\"muted\">${tr(\"A small, fast container runtime.\")}</div>", "<div class=\"n\">Rubedo</div><div class=\"muted\">Kiri's window as a web page, on any Docker Engine.</div>"),
    ("about: version", "    ${aboutUpdate(a?.app)}\n", "    <p class=\"muted\">${tr(\"Version {version}\", { version: esc(a?.app || \"\") })}</p>\n"),
    ("about: the engine is Docker", "`Kiri ${esc(a.engine)} · Docker API ${esc(a.api)}`", "`${esc(a.engine)} · Docker API ${esc(a.api)}`"),
    ("status bar: name", "<span>Kiri ${esc(ui.status?.version || \"\")}</span>", "<span>Rubedo ${esc(ui.status?.version || \"\")}</span>"),
    // The sidebar's card says that it runs, and what else.
    ("status bar: which Docker", "running: tr(\"{vm} running\", { vm: tr(VM) }), stopped: tr(\"{vm} off\", { vm: tr(VM) }), booting:", "running: `Docker ${Rubedo.docker()}`.trim(), stopped: \"Can't reach Docker\", booting:"),
    ("Kiri's feedback menu isn't for this port", "    `<span class=\"sep\">·</span><button class=\"item\" data-feedback aria-haspopup=\"menu\"", "    \"\" && `<span class=\"sep\">·</span><button class=\"item\" data-feedback aria-haspopup=\"menu\""),
    ("the docker command's default context", "vars: { context: \"kiri\" }, art: \"cube\"", "vars: { context: \"default\" }, art: \"cube\""),
    ("engine unreachable", "stopped: { title: \"Kiri is not running\", body: \"Start it to run containers. It starts in a fraction of a second and sleeps when idle.\"", "stopped: { title: \"Can't reach Docker\", body: \"rubedo tries again every few seconds. Check that dockerd is running and its socket is mounted at <code>/var/run/docker.sock</code>, or set <code>DOCKER_HOST</code>.\""),
    ("the same: its button", "id=\"empty-start\">${tr(\"Start Kiri\")}</button>", "id=\"empty-start\">${tr(\"Try again\")}</button>"),
    ("whose space it is", "<span class=\"muted\">${tr(\"used by Kiri\")}</span>", "<span class=\"muted\">used by Docker</span>"),
    ("no VM disk to shrink", "    ${!unavail ? storageDiskRow(s, moving) : \"\"}\n", ""),
    // A tab has no title bar to say whose window it is, and an installed app no Back and Forward: web.css shows what's missing.
    ("Back's keys", "(${k}${WIN ? \"Left\" : \"[\"})", "(${Rubedo.mac ? \"⌘[\" : \"Alt+Left\"})"),
    ("Forward's keys", "(${k}${WIN ? \"Right\" : \"]\"})", "(${Rubedo.mac ? \"⌘]\" : \"Alt+Right\"})"),
    ("name", "  <span class=\"gap\"></span>\n  <button class=\"sb chev back\" id=\"nav-back\"", "  <a class=\"brand\" href=\"#/containers\"><svg viewBox=\"0 0 30 32\" aria-hidden=\"true\"><path d=\"M15 1 28 9v14l-13 8-13-8V9z\" fill=\"#C8323C\"/><path d=\"M15 1 28 9l-13 8L2 9z\" fill=\"#EE6A62\"/><path d=\"M15 17v14L2 23V9z\" fill=\"#A3202F\"/></svg><span>Rubedo</span></a>\n  <button class=\"sb chev back\" id=\"nav-back\""),
    // Memory: a container's own limit, or the Docker host's. There's no VM to give more.
    ("out of memory: what it says", "ui.mem?.ceiling ? tr(\"Stopped {when}: its memory ran out (the VM has {mem})\", { when, mem: memText(ui.mem.ceiling) }) : tr(\"Stopped {when}: its memory ran out\", { when })", "tr(\"Stopped {when}: its memory ran out\", { when })"),
    ("the same, on its page", "c.KiriFinishedAt ? tr(\"{time} ago, when the VM's {mem} ran out.\", { time: since(c.KiriFinishedAt), mem: memText(ui.mem?.ceiling || 0) }) : tr(\"when the VM's {mem} ran out.\", { mem: memText(ui.mem?.ceiling || 0) })", "`${c.KiriFinishedAt ? `${tr(\"{time} ago\", { time: since(c.KiriFinishedAt) })}. ` : \"\"}It reached its memory limit, or the Docker host ran out.`"),
    ("the same, as it happens", "tr(\"and was stopped. The VM has {mem}.\", { mem: memText(ui.mem?.ceiling || 0) })", "\"and was stopped: it reached its memory limit, or the Docker host ran out.\""),
    ("the same, for the host", "tr(\"Slow because the VM is out of memory\")", "\"Slow because the Docker host is out of memory\""),
    // Kiri has two functions named spark. The second, the cubes' twinkle, replaced the one that draws the live charts, so they stayed blank.
    ("live charts: the twinkle's own name", "function spark() {", "function twinkle() {"),
    ("the same, where it's called", "++beats % 5 === 0) spark();", "++beats % 5 === 0) twinkle();"),
    // The place shown is in the address (ui/web/bridge.js), so Back, Forward and reload work.
    ("history: the browser's", "const navState = () => (ui.nav ||= { list: [], at: -1, going: false });", "const navState = () => Rubedo.nav;"),
    ("history: noted in the address", "function navNote() {\n", "function navNote() {\n  return Rubedo.place();\n"),
    ("history: Back and Forward", "function navGo(step) {\n", "function navGo(step) {\n  return history.go(step);\n"),
    // Views of Kiri's own engine: nothing links to them, and an old saved one opens Containers.
    ("hidden views", "function show(view) {\n", "function show(view) {\n  if (Rubedo.hidden.has(view)) view = \"containers\";\n"),
    // From machines.js, which is left out: naming it would stop every page.
    ("no machines to draw", "builds: renderBuilds, machines: renderMachines }", "builds: renderBuilds }"),
    // BuildKit is part of the engine here: it doesn't sleep.
    ("build history: nothing to wake", "${tr(\"Reading build history…\")}</h3>${oomWait() || `<p>${tr(\"BuildKit starts if it's asleep.\")}</p>`}</div></div>`);\n    return;", "${tr(\"Reading build history…\")}</h3>${oomWait()}</div></div>`);\n    return;"),
    ("the same, in Split view", "${tr(\"Reading build history…\")}</h3>${oomWait() || `<p>${tr(\"BuildKit starts if it's asleep.\")}</p>`}</div></div>`);\n      return false;", "${tr(\"Reading build history…\")}</h3>${oomWait()}</div></div>`);\n      return false;"),
    // Split view calls every exit but 0 failed; the table knows what was stopped.
    ("split: a stopped container isn't failed", "\n      const failed = x.State === \"dead\" || /Exited \\([1-9]/.test(x.Status || \"\");", "\n      const failed = x.State === \"dead\" || (x.State === \"exited\" && exitCode(x) !== 0 && !stoppedNotFailed(x));"),
    ("the same, in a project", "\n        const failed = x.State === \"dead\" || /Exited \\([1-9]/.test(x.Status || \"\");", "\n        const failed = x.State === \"dead\" || (x.State === \"exited\" && exitCode(x) !== 0 && !stoppedNotFailed(x));"),
    ("the same, for the project", "g.allCs.some((x) => x.State === \"dead\" || /Exited \\([1-9]/.test(x.Status || \"\"))", "g.allCs.some((x) => x.State === \"dead\" || (x.State === \"exited\" && exitCode(x) !== 0 && !stoppedNotFailed(x)))"),
    ("hidden settings", "  const curTab = prefs.tab || \"general\";\n", "  const curTab = Rubedo.tabs.has(prefs.tab) ? prefs.tab : \"general\";\n"),
];

/// (why, start, end, to): from `start` up to `end`, which stays.
const CUTS: &[(&str, &str, &str, &str)] = &[
    (
        "settings of Kiri's own app and VM",
        "    <div class=\"pref\"><span class=\"t\">${tr(\"Closing the window\")}</span>",
        "  </div>`;\n  };\n  const appearancePane",
        "    ${Rubedo.updatesPref()}\n",
    ),
    ("their tabs", "${tab(\"resources\", \"stack\", tr(\"Resources\"))}", "${tab(\"registries\", \"lock\"", "${tab(\"storage\", \"harddrive\", tr(\"Storage\"))}"),
    ("moving Kiri's data folder", "    <div class=\"pref st-pref\">\n      <span class=\"t st-t\"><span>${tr(\"Storage location\")}", "  </div>`;\n}\n\nfunction storageConfirm", ""),
    ("and the rest", "${tab(\"kubernetes\", \"k8s\", \"Kubernetes\")}", "${tab(\"about\", \"info\"", ""),
    ("showing Kubernetes, Machines and USB in the sidebar", "    <h4 class=\"apg\">${tr(\"Sidebar\")}</h4>", "    <h4 class=\"apg\">${tr(\"Lists and text\")}</h4>", ""),
    // Kiri's makers made Kiri, not this: say so, and don't send its users to their support.
    (
        "about: credits",
        "      <dt>${tr(\"Website\")}</dt><dd><a data-open-site=\"https://runkiri.com\">",
        "    ${canUninstall ? `",
        "      <dt>Built from</dt><dd><a data-open-site=\"https://github.com/libracoder/kiri\">Kiri</a> by Canestack Labs, Apache-2.0. Rubedo is an independent port.</dd>\n      <dt>Licences</dt><dd><a href=\"/licenses.txt\" target=\"_blank\" rel=\"noopener\">licenses.txt</a></dd>\n    </dl>\n",
    ),
    ("about: mark", "      <svg viewBox=\"0 0 64 64\" aria-hidden=\"true\"><g transform=\"translate(6 0) skewX(-10)\"><clipPath id=\"lid2\">", "      <div><div class=\"n\">Rubedo</div>", "      ${KDOT.replace('class=\"kdot\"', \"\")}\n"),
];
