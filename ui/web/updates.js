/* Newer images: off until asked for in Settings → General. Once a day, while
   the page is open, the engine asks each registry what a container's tag stands
   for now, without a pull; an image without that digest is behind. What was
   found is kept in this browser, and only news is notified. */
"use strict";
const RubedoUpdates = ({ look, lists, store, stored, say }) => {
  const KEY = "rubedo.updates", HOUR = 3600e3, DAY = 24 * HOUR;
  const on = () => prefs.imageUpdates === true; // The page's, as are split, isBuildWorker, setPref, render, offOn, esc and ago.
  // {at: when the last check ended, tried: when it began, found: [[name, digest]], failed: [name]}
  const saved = () => ({ at: 0, tried: 0, found: [], failed: [], ...stored(localStorage, KEY) });
  let busy = false;

  /* The digests the engine has for `name`, or null if there is nothing to ask: built here, pinned, or its tag gone. */
  const repoOf = (name) => split(name)[0].replace(/^(index\.)?docker\.io\//, "").replace(/^library\//, "");
  function digests(name) {
    if (!name || name.includes("@")) return null;
    const c = lists()?.containers.find((x) => x.Image === name), i = c && lists().images.find((x) => x.Id === c.ImageID);
    const mine = (i?.RepoDigests || []).filter((d) => repoOf(d) === repoOf(name)).map((d) => d.slice(d.indexOf("@") + 1));
    return mine.length ? mine : null;
  }
  // Without those pulled or removed since.
  const behind = () => saved().found.filter(([name, digest]) => digests(name)?.includes(digest) === false);

  function notify(names) {
    const title = names.length === 1 ? "1 image has an update" : `${names.length} images have updates`;
    try {
      if (Notification.permission !== "granted") throw 0;
      const n = new Notification(title, { body: names.join("\n"), tag: "rubedo-updates", icon: document.querySelector('link[rel="icon"]')?.href });
      n.onclick = () => { focus(); setPref("tab", "general"); show("settings"); n.close(); };
    } catch { say("ok", `${title}: ${names.join(", ")}`); } // Not allowed, no HTTPS, or a phone's browser.
  }

  /* Checks if a day has gone by; after one that failed or was cut short, an hour. */
  async function due() {
    const was = saved(), now = Date.now(), since = (t) => Math.abs(now - t);
    if (!on() || busy || !lists() || since(was.at) < DAY || since(was.tried) < HOUR) return;
    busy = true;
    store(localStorage, KEY, { ...was, tried: now }); // Another tab needn't.
    try {
      const names = [...new Set(lists().containers.filter((c) => !isBuildWorker(c)).map((c) => c.Image))].filter(digests);
      const found = [], failed = [];
      // One at a time: nothing waits for this.
      for (const name of names) {
        if (!on()) return;
        try {
          const digest = (await look(name)).Descriptor.digest;
          if (digests(name)?.includes(digest) === false) found.push([name, digest]);
        } catch { failed.push(name); }
      }
      if (!on()) return;
      const known = new Set(was.found.map(String)), none = names.length > 0 && failed.length === names.length;
      // An image that couldn't be asked about is as it was.
      found.push(...was.found.filter(([name]) => failed.includes(name)));
      store(localStorage, KEY, { at: none ? was.at : Date.now(), tried: now, found, failed });
      const news = found.filter((f) => !known.has(String(f)));
      if (news.length) notify(news.map(([name]) => name));
    } finally { busy = false; if (ui.view === "settings") render(); }
  }

  async function turn(want) {
    setPref("imageUpdates", want);
    if (!want) return;
    // Asked only here, on a click: browsers refuse it otherwise.
    try { if (Notification.permission === "default") await Notification.requestPermission(); } catch { /* none here */ }
    const checking = due();
    render();
    await checking;
  }
  document.addEventListener("click", (e) => { const b = e.target.closest?.("[data-imageupdates]"); if (b) turn(b.dataset.imageupdates === "1"); });

  /* Its place in Settings → General. */
  function pref() {
    const { at, failed } = saved(), now = behind().map(([name]) => name), said = [];
    if (on()) {
      if (busy) said.push("Checking…");
      else if (at) said.push(`Checked ${esc(ago(at / 1000))}: ${now.length ? `newer ${now.map((n) => `<span class="mono">${esc(n)}</span>`).join(", ")}` : "nothing newer"}.`);
      if (!busy && failed.length) said.push(`Couldn't check ${failed.map((n) => `<span class="mono">${esc(n)}</span>`).join(", ")}.`);
      if (!window.isSecureContext) said.push("Notifications need HTTPS or localhost, so updates show inside this page.");
      else if (!window.Notification || Notification.permission !== "granted") said.push("This browser doesn't allow notifications from Rubedo, so updates show inside this page.");
    }
    return `<div class="pref"><span class="t">Check for image updates</span><span class="d">Once a day while Rubedo is open, ask the registries if your containers' image tags have changed, and notify you. Nothing is pulled.${said.length ? `<br>${said.join(" ")}` : ""}</span>
      ${offOn("data-imageupdates", on(), "Check for image updates")}</div>`;
  }
  return { due, pref };
};
