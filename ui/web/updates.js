/* Newer images: off until asked for in Settings → General. Once a day, while
   the page is open, the engine asks each registry what a container's tag stands
   for now, without a pull; an image without that digest is behind. What was
   found is kept in this browser: a dot marks it, and a message says it once. */
"use strict";
const RubedoUpdates = ({ look, lists, store, stored, say, signed }) => {
  const KEY = "rubedo.updates", HOUR = 3600e3, DAY = 24 * HOUR;
  const on = () => prefs.imageUpdates === true; // The page's, as are split, isBuildWorker, hostOf, setPref, render, offOn, esc and ago.
  // {at: when the last check ended, tried: when it began, found: [[name, digest]], failed: [[name, why]]}; why is SIGN_IN, REFUSED (signed in, and still not let in) or the error
  const SIGN_IN = "sign in", REFUSED = "refused";
  const host = (name) => hostOf(split(name)[0]);
  const saved = () => ({ at: 0, tried: 0, found: [], failed: [], ...stored(localStorage, KEY) });
  let busy = false, found = new Map(saved().found); // Read for every row, so not from storage each time.
  const keep = (s) => { store(localStorage, KEY, s); found = new Map(s.found); };
  addEventListener("storage", (e) => { if (e.key === KEY) { found = new Map(saved().found); render(); } }); // Another tab checked.

  /* The digests the engine has for `name`, or null if there is nothing to ask: built here, pinned, or its tag gone. */
  const repoOf = (name) => split(name)[0].replace(/^(index\.)?docker\.io\//, "").replace(/^library\//, "");
  function digests(name) {
    if (!name || name.includes("@")) return null;
    const c = lists()?.containers.find((x) => x.Image === name), i = c && lists().images.find((x) => x.Id === c.ImageID);
    const mine = (i?.RepoDigests || []).filter((d) => repoOf(d) === repoOf(name)).map((d) => d.slice(d.indexOf("@") + 1));
    return mine.length ? mine : null;
  }
  // Without those pulled or removed since.
  const waits = (name) => found.has(name) && digests(name)?.includes(found.get(name)) === false;
  const count = (n) => (n === 1 ? "1 image has an update" : `${n} images have updates`);
  /* On a container's icon, in place of the mark Kiri has there for one with an address. */
  const dot = (c) => (on() && waits(c.Image) ? `<span class="kbadge" role="img" title="Newer ${esc(c.Image)} available" aria-label="Update available"><i class="upd-dot"></i></span>` : "");

  /* Checks if a day has gone by; after one that failed or was cut short, an hour. `soon`: at once. */
  async function due(soon) {
    const was = saved(), now = Date.now(), since = (t) => Math.abs(now - t);
    if (!on() || busy || !lists() || (!soon && (since(was.at) < DAY || since(was.tried) < HOUR))) return;
    busy = true;
    keep({ ...was, tried: now }); // Another tab needn't.
    try {
      const names = [...new Set(lists().containers.filter((c) => !isBuildWorker(c)).map((c) => c.Image))].filter(digests);
      const news = [], failed = [];
      // One at a time: nothing waits for this.
      for (const name of names) {
        if (!on()) return;
        try {
          const digest = (await look(name)).Descriptor.digest;
          if (digests(name)?.includes(digest) === false) news.push([name, digest]);
        } catch (e) { failed.push([name, e.status === 401 || e.status === 403 ? (signed(host(name)) ? REFUSED : SIGN_IN) : String(e.message || e)]); }
      }
      if (!on()) return;
      const known = new Set(was.found.map(String)), none = names.length > 0 && failed.length === names.length;
      // An image that couldn't be asked about is as it was.
      news.push(...was.found.filter(([name]) => failed.some((f) => f[0] === name)));
      keep({ at: none ? was.at : Date.now(), tried: now, found: news, failed });
      const unsaid = news.filter((f) => !known.has(String(f)));
      if (unsaid.length) say("ok", `${count(unsaid.length)}: ${unsaid.map(([name]) => name).join(", ")}`);
    } finally { busy = false; render(); }
  }

  function turn(want) {
    setPref("imageUpdates", want);
    due();
    render(); // Now checking.
  }
  document.addEventListener("click", (e) => { const b = e.target.closest?.("[data-imageupdates]"); if (b) turn(b.dataset.imageupdates === "1"); });

  /* Signed in to a registry that refused: asked again. `anew`: also if it refused an earlier sign-in. */
  const signedIn = (its, anew) => { if (saved().failed.some(([name, why]) => (why === SIGN_IN || (anew && why === REFUSED)) && its(host(name)))) due(true); };

  /* What couldn't be checked, by why. */
  function troubles(failed) {
    const by = new Map();
    for (const [name, why] of failed) { const k = why === SIGN_IN || why === REFUSED ? `${why} ${host(name)}` : why; by.set(k, [...(by.get(k) || []), name]); }
    return [...by].map(([k, names]) => {
      const link = (t) => `<button class="link" data-stab="registries">${t} under Registries</button>.`;
      const list = names.map((n) => `<span class="mono">${esc(n)}</span>`).join(", ");
      if (k === `${SIGN_IN} ${host(names[0])}`) return `${esc(host(names[0]))} refused ${list}: if it's private, ${link("sign in")}`;
      if (k === `${REFUSED} ${host(names[0])}`) return `${esc(host(names[0]))} refused ${list}, though you're signed in: ${link("see the sign-in")}`;
      return `Couldn't check ${list}: ${esc(k)}`;
    });
  }

  /* Its place in Settings → General. */
  function pref() {
    const { at, failed } = saved(), now = [...found.keys()].filter(waits).length, said = [];
    if (on()) {
      if (busy) said.push("Checking…");
      else if (at) said.push(`Checked ${esc(ago(at / 1000))}: ${now ? count(now) : "nothing newer"}.`);
      if (!busy) said.push(...troubles(failed.filter(Array.isArray))); // Once names alone.
    }
    return `<div class="pref"><span class="t">Check for image updates</span><span class="d">Once a day while Rubedo is open, ask the registries if your containers' image tags have changed. A blue dot marks containers with a newer image. Nothing is pulled.${said.length ? `<br>${said.join("<br>")}` : ""}</span>
      ${offOn("data-imageupdates", on(), "Check for image updates")}</div>`;
  }
  return { due, signedIn, pref, dot };
};
