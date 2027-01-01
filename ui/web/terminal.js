/* Kiri's page draws its terminal through xterm.js's API. These are the parts
   of it the page uses, on wterm (github.com/vercel-labs/wterm), which is about
   half the size, and loaded only when the first terminal opens. */
"use strict";
(() => {
  let loading;
  const load = () => (loading ??= new Promise((ok, no) => {
    const s = document.createElement("script");
    s.src = `${location.origin}/wterm.js`;
    s.onload = () => ok();
    s.onerror = () => { loading = null; s.remove(); no(new Error("wterm didn't load")); };
    document.head.append(s);
  }));

  /* Colours the page has no names for: the ones a program picks by number. */
  const DARK = ["#3B434D", "#F1707A", "#5FC992", "#E5C07B", "#6EA8FE", "#C58AF9", "#56C7D9", "#C9D1D9", "#6E7781", "#FF8A93", "#7EE2AE", "#F2CF7B", "#93C0FF", "#D7A9FF", "#7ADCEB", "#FFFFFF"];
  const LIGHT = ["#24292F", "#C3303C", "#1A7F4B", "#8A6100", "#0B5BD3", "#8243C9", "#0B7285", "#6E7781", "#57606A", "#A40E26", "#116A3B", "#6B4A00", "#0A47A6", "#6733A6", "#085A69", "#8C959F"];
  const lum = (hex) => { const n = parseInt(String(hex).slice(1), 16); return (n >> 16 & 255) * .3 + (n >> 8 & 255) * .59 + (n & 255) * .11; };

  const hub = () => {
    const fns = new Set();
    return { on: (f) => { fns.add(f); return { dispose: () => fns.delete(f) }; }, fire: (v) => fns.forEach((f) => f(v)) };
  };

  class Terminal {
    constructor(options = {}) {
      const set = (t, k, v) => { t[k] = v; this._style(); return true; };
      this._o = { ...options };
      this.options = new Proxy(this._o, { set });
      this._data = hub(); this._bin = hub(); this._size = hub(); this._title = hub();
      this.onData = this._data.on; this.onBinary = this._bin.on; this.onResize = this._size.on; this.onTitleChange = this._title.on;
      this.cols = 80; this.rows = 24;
      this._early = [];
      this._found = hub();
      this.el = document.createElement("div");
      this.el.className = "xterm";
      // wterm keeps to the last line by itself, unless someone scrolled up.
      this.buffer = { active: { viewportY: 0, baseY: 0 } };
      this.textarea = { addEventListener: (type, f) => this.el.addEventListener(type === "focus" ? "focusin" : type, f) };
    }
    loadAddon(a) { a.activate?.(this); }
    attachCustomKeyEventHandler(f) { this._key = f; }
    open(parent) {
      parent.append(this.el);
      this._style();
      this._guess();
      this.el.addEventListener("keydown", (ev) => {
        // The browser's own paste: it needs no permission, and works without HTTPS.
        if (ev.ctrlKey && ev.shiftKey && !ev.altKey && ev.code === "KeyV") return ev.stopPropagation();
        if (this._key?.(ev) === false) ev.stopImmediatePropagation();
      }, true);
      this.el.addEventListener("click", (ev) => this._link?.(ev));
      load().then(() => this._start()).catch((e) => { if (!this._gone) this.el.textContent = String(e.message || e); });
    }
    async _start() {
      if (this._gone) return;
      const w = new WTerm(this.el, {
        scrollbackLines: this._o.scrollback || 5000,
        onData: (d) => this._data.fire(d),
        // xterm hands bytes over as a string of them.
        onBinary: (b) => this._bin.fire(String.fromCharCode(...b)),
        onTitle: (t) => this._title.fire(t),
        onResize: (cols, rows) => this._sized(cols, rows),
        onSearchChange: (s) => this._found.fire(s),
      });
      const before = document.activeElement;
      await w.init();
      if (this._gone) return w.destroy();
      this._w = w;
      // wterm takes the focus as it starts; only the pane it opened in may have it.
      if (before && before !== document.body && !before.closest(".htpane, .term")) before.focus();
      this._sized(w.cols, w.rows);
      for (const [d, cb] of this._early.splice(0)) { w.write(d); cb?.(); }
    }
    _sized(cols, rows) {
      if (cols === this.cols && rows === this.rows) return;
      this.cols = cols; this.rows = rows;
      this._size.fire({ cols, rows });
    }
    /* How big it will be, for the shell to start with, until wterm measures. */
    _guess() {
      const p = document.createElement("span");
      p.textContent = "0".repeat(20);
      p.style.cssText = "position:absolute;visibility:hidden;white-space:pre;font:inherit";
      this.el.append(p);
      const w = p.getBoundingClientRect().width / 20, h = this._fs() * 1.2;
      p.remove();
      if (w > 0 && this.el.clientWidth > w * 2) this.cols = Math.floor(this.el.clientWidth / w);
      if (this.el.clientHeight > h) this.rows = Math.max(1, Math.floor(this.el.clientHeight / h));
    }
    _fs() { return Number(this._o.fontSize) || 12; }
    _style() {
      const t = this._o.theme || {}, set = (k, v) => v && this.el.style.setProperty(k, v);
      set("--term-bg", t.background); set("--term-fg", t.foreground); set("--term-cursor", t.cursor); set("--term-selection-bg", t.selectionBackground);
      set("--term-font-family", this._o.fontFamily); set("--term-font-size", `${this._fs()}px`);
      (/^#[0-9a-f]{6}$/i.test(t.background) && lum(t.background) > 128 ? LIGHT : DARK).forEach((c, i) => set(`--term-color-${i}`, c));
      this._w?.fit();
    }
    write(data, cb) {
      if (!this._w) return void this._early.push([data, cb]);
      this._w.write(data);
      cb?.();
    }
    // A line ends as the Enter key does, as in xterm.js: to some programs a bare \n is Ctrl+J.
    paste(text) { this._w?.input?.sendPaste(text.replace(/\r?\n/g, "\r")); }
    getSelection() { return this._w?.getSelectionText() || ""; }
    hasSelection() { return !!this.getSelection(); }
    scrollToBottom() {}
    focus() { this._w ? this._w.focus() : (this._wantFocus = true); }
    dispose() { this._gone = true; this._w?.destroy(); this.el.remove(); }
  }

  const FitAddon = { FitAddon: class { activate(t) { this.t = t; } fit() { this.t._w?.fit(); } } };

  const SearchAddon = { SearchAddon: class {
    activate(t) {
      this.t = t;
      t._found.on((s) => this._f?.({ resultIndex: s.activeIndex, resultCount: s.count }));
    }
    onDidChangeResults(f) { this._f = f; }
    _go(q, back) {
      const w = this.t._w;
      if (!w) return false;
      // A new search shows its first match when it finds one, and tells onSearchChange.
      if (w.getSearchState().query !== q) w.search(q);
      else if (back) w.findPrevious(); else w.findNext();
      return true;
    }
    findNext(q) { return this._go(q, false); }
    findPrevious(q) { return this._go(q, true); }
    clearDecorations() { this.t._w?.clearSearch(); }
  } };

  /* Addresses in the output: Ctrl or ⌘ and a click opens one. */
  const URL_RE = /https?:\/\/[^\s"'<>`\\^{}|]+[^\s"'<>`\\^{}|.,;:!?)\]]/g;
  const WebLinksAddon = { WebLinksAddon: class {
    constructor(open) { this.open = open; }
    activate(t) {
      t._link = (ev) => {
        if (!ev.ctrlKey && !ev.metaKey) return;
        const row = ev.target.closest?.(".term-row"), at = document.caretPositionFromPoint?.(ev.clientX, ev.clientY) || document.caretRangeFromPoint?.(ev.clientX, ev.clientY);
        const node = at?.offsetNode || at?.startContainer;
        if (!row || ev.target.closest(".term-link") || !node || !row.contains(node)) return;
        const r = document.createRange();
        r.setStart(row, 0);
        r.setEnd(node, at.offset ?? at.startOffset);
        const i = r.toString().length;
        for (const m of row.textContent.matchAll(URL_RE)) if (m.index <= i && i <= m.index + m[0].length) return this.open(ev, m[0]);
      };
    }
  } };

  Object.assign(window, { Terminal, FitAddon, SearchAddon, WebLinksAddon });
})();
