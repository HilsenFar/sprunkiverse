// ============================================================
//  GOD MODE — HUD: toolbar, stat chips, the next-age checklist, the
//  event banner, the fear-love meter and the victory card. Everything is
//  built into #hud-god from here (index.html only holds the stat chips);
//  the CSS lives in the GOD HUD section of style.css.
//
//  Two toolbar layouts from one list of tools:
//    · wide screens: one row, grouped LOOK | BLESS | WRATH | BUILD | extras
//      with .gt-sep separators;
//    · narrow screens (<= 760 px): one row of group buttons, and tapping a
//      group opens its tools in a row above. Fifteen 58 px buttons do not
//      fit a phone, and a scrolling row hid half the build menu.
// ============================================================

const NARROW = '(max-width: 760px)';
const GROUPS = [
  { id: 'look', icon: '👁', label: 'LOOK' },
  { id: 'bless', icon: '✨', label: 'BLESS' },
  { id: 'wrath', icon: '⚡', label: 'WRATH' },
  { id: 'build', icon: '🏗', label: 'BUILD' },
];

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

export class GodHud {
  /**
   * @param {HTMLElement} root  #hud-god
   * @param {{ onTool(id, ev), onAction(id) }} cb
   */
  constructor(root, cb) {
    this.root = root;
    this.cb = cb;
    this.bar = document.getElementById('god-toolbar');
    this.stats = document.getElementById('god-stats');
    this._mq = typeof matchMedia !== 'undefined' ? matchMedia(NARROW) : null;
    this._open = null;          // narrow layout: the group whose tools are showing
    this._spec = null;

    // ---- the next-age chip, fear-love meter and event banner ride in the
    // stats box: it wraps, so full-width rows stack under the chips there
    // without a second hard-coded top offset for phones
    this.next = this._ensure('gs-next', 'span', this.stats, (el) => {
      el.setAttribute('aria-live', 'polite');
    });
    this.meter = this._ensure('god-meter', 'div', this.stats, (el) => {
      el.setAttribute('role', 'meter');
      el.setAttribute('aria-label', 'Fear and love');
      el.setAttribute('aria-valuemin', '-100');
      el.setAttribute('aria-valuemax', '100');
      el.innerHTML = '<i class="gm-l">FEAR</i><div class="gm-bar"><div class="gm-fear"></div><div class="gm-love"></div><div class="gm-mark"></div></div><i class="gm-r">LOVE</i>';
    });
    this.eventEl = this._ensure('god-event', 'div', this.stats, (el) => {
      el.className = 'hidden';
      el.setAttribute('role', 'status');
      el.innerHTML = '<b class="ge-icon"></b><div class="ge-text"><strong></strong><small></small></div><i class="ge-bar"></i>';
    });
    // the age chip carries the song's faces under ?sound=next
    const age = document.getElementById('gs-age');
    if (!age.querySelector('.ga-t')) age.innerHTML = '<em class="ga-t"></em><i class="gs-song"></i>';
    this.ageText = age.querySelector('.ga-t');
    this.songEl = age.querySelector('.gs-song');

    this.flyout = this._ensure('god-flyout', 'div', root, (el) => {
      el.className = 'hidden';
      el.setAttribute('role', 'toolbar');
    });
    this.victoryEl = this._ensure('god-victory', 'section', root, (el) => {
      el.className = 'hidden';
      el.setAttribute('role', 'dialog');
      el.setAttribute('aria-labelledby', 'gv-title');
      el.innerHTML = `
        <h2 id="gv-title">💎 CIVILIZATION COMPLETE</h2>
        <p class="gv-sub">The Neon Monument rises. Your tribe will keep living, and the island keeps surprising them.</p>
        <dl class="gv-stats"></dl>
        <div class="gv-buttons">
          <button type="button" data-act="continue">CONTINUE</button>
          <button type="button" data-act="newtribe">NEW TRIBE</button>
        </div>`;
    });

    this._onBar = (e) => this._click(e);
    this.bar.addEventListener('click', this._onBar);
    this.flyout.addEventListener('click', this._onBar);
    this._onVictory = (e) => {
      const act = e.target.closest('button')?.dataset.act;
      if (act) cb.onAction(act);
    };
    this.victoryEl.addEventListener('click', this._onVictory);
    this._onMq = () => { this._open = null; if (this._spec) this.buildToolbar(this._spec); };
    this._mq?.addEventListener?.('change', this._onMq);
    // a wider or narrower window may fit the flat row now, or no longer
    this._onResize = () => {
      clearTimeout(this._rt);
      this._rt = setTimeout(() => { if (this._spec && !root.classList.contains('hidden')) this.buildToolbar(this._spec); }, 150);
    };
    addEventListener('resize', this._onResize);
  }

  _ensure(id, tag, parent, init) {
    let el = document.getElementById(id);
    if (!el) {
      el = document.createElement(tag);
      el.id = id;
      init(el);
      parent.appendChild(el);
    }
    return el;
  }

  // narrow by the media query, or because the flat row did not fit (a laptop
  // in the Neon age holds 17 buttons); re-checked on every rebuild
  get narrow() { return !!this._mq?.matches || this._overflow; }

  dispose() {
    this.bar.removeEventListener('click', this._onBar);
    this.flyout.removeEventListener('click', this._onBar);
    this.victoryEl.removeEventListener('click', this._onVictory);
    this._mq?.removeEventListener?.('change', this._onMq);
    removeEventListener('resize', this._onResize);
  }

  // ------------------------------------------------------------
  //  Toolbar
  // ------------------------------------------------------------

  _toolButton(t, armed) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'gt' + (t.kind ? ` ${t.kind}` : '') + (t.id === armed ? ' active' : '');
    b.dataset.tool = t.id;
    if (t.locked) b.dataset.locked = 'true';
    b.innerHTML = `${t.icon}<i class="gl">${esc(t.label)}</i>${t.costText ? `<i class="gc">${esc(t.costText)}</i>` : ''}`;
    b.setAttribute('aria-label', t.aria);
    if (t.kind === 'wrath' || t.kind === 'build' || t.id === 'select' || t.id === 'anthem') {
      b.setAttribute('aria-pressed', String(t.id === armed));
    }
    b.title = t.aria;
    return b;
  }

  _actionButton(a) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'gt act' + (a.cls ? ` ${a.cls}` : '');
    b.dataset.action = a.id;
    b.innerHTML = `${a.icon}<i class="gl">${esc(a.label)}</i>${a.sub ? `<i class="gc">${esc(a.sub)}</i>` : ''}`;
    b.setAttribute('aria-label', a.aria ?? a.label);
    b.title = a.aria ?? a.label;
    return b;
  }

  _sep() {
    const s = document.createElement('span');
    s.className = 'gt-sep';
    s.setAttribute('aria-hidden', 'true');
    return s;
  }

  /**
   * spec: { tools: [{ id, icon, label, kind, group, costText, aria, locked }],
   *         armed, actions: [{ id, icon, label, sub, aria, cls }] }
   */
  buildToolbar(spec) {
    this._overflow = false;
    this._build(spec);
    // the flat row scrolls sideways when it does not fit, which hid the
    // build menu's far end: fall back to the grouped row instead
    if (!this.narrow && this.bar.scrollWidth > this.bar.clientWidth + 2) {
      this._overflow = true;
      this._build(spec);
    }
    // measured on screen: checkFit has nothing left to do until the next build
    this._fitOk = this.bar.clientWidth > 0;
  }

  _build(spec) {
    this._spec = spec;
    const bar = this.bar;
    // a rebuild must not throw a keyboard or pad user out of the bar: note
    // which control had focus and hand it to its replacement
    const act = document.activeElement;
    const had = (bar.contains(act) || this.flyout.contains(act)) && act.dataset
      ? ['tool', 'action', 'group'].map((k) => act.dataset[k] && `[data-${k}="${act.dataset[k]}"]`).find(Boolean)
      : null;
    bar.innerHTML = '';
    bar.classList.toggle('narrow', this.narrow);
    const byGroup = new Map(GROUPS.map((g) => [g.id, spec.tools.filter((t) => t.group === g.id)]));
    if (!this.narrow) {
      this.flyout.classList.add('hidden');
      let first = true;
      for (const g of GROUPS) {
        const list = byGroup.get(g.id);
        if (!list.length) continue;
        if (!first) bar.appendChild(this._sep());
        first = false;
        for (const t of list) bar.appendChild(this._toolButton(t, spec.armed));
      }
    } else {
      for (const g of GROUPS) {
        const list = byGroup.get(g.id);
        if (!list.length) continue;
        if (g.id === 'look') { bar.appendChild(this._toolButton(list[0], spec.armed)); continue; }
        // the group button wears the armed tool's face, so what is live stays visible
        const armed = list.find((t) => t.id === spec.armed);
        const b = document.createElement('button');
        b.type = 'button';
        b.className = `gt grp ${g.id === 'bless' ? 'bless' : g.id}` + (armed ? ' active' : '') + (this._open === g.id ? ' open' : '');
        if (armed?.kind) b.classList.add(armed.kind);
        b.dataset.group = g.id;
        b.innerHTML = `${armed?.icon ?? g.icon}<i class="gl">${esc(armed?.label ?? g.label)}</i><i class="gc">▴</i>`;
        b.setAttribute('aria-label', `${g.label} tools${armed ? `, ${armed.label} armed` : ''}`);
        b.setAttribute('aria-expanded', String(this._open === g.id));
        b.setAttribute('aria-controls', 'god-flyout');
        bar.appendChild(b);
      }
      const list = this._open ? byGroup.get(this._open) : null;
      this.flyout.innerHTML = '';
      if (list?.length) {
        this.flyout.setAttribute('aria-label', `${this._open} tools`);
        for (const t of list) this.flyout.appendChild(this._toolButton(t, spec.armed));
        this.flyout.classList.remove('hidden');
      } else this.flyout.classList.add('hidden');
    }
    if (spec.actions.length) {
      bar.appendChild(this._sep());
      for (const a of spec.actions) bar.appendChild(this._actionButton(a));
    }
    if (had) (bar.querySelector(had) ?? this.flyout.querySelector(had))?.focus({ preventScroll: true });
  }

  /** Rewrite an action button's small second line in place (no rebuild). */
  setActionSub(id, text) {
    const b = this.bar.querySelector(`[data-action="${id}"]`);
    if (!b) return;
    let gc = b.querySelector('.gc');
    if (!gc) {
      if (!text) return;
      gc = document.createElement('i');
      gc.className = 'gc';
      b.appendChild(gc);
    }
    if (gc.textContent !== text) gc.textContent = text;
  }

  /** A row built while the HUD was still hidden (behind the LOADING plate)
   *  measured 0 wide: re-check once it is on screen. */
  checkFit() {
    if (this._fitOk || !this._spec || !this.bar.clientWidth) return;
    this._fitOk = true;           // one real measurement is enough (no reflow 4x a second)
    if (!this.narrow && this.bar.scrollWidth > this.bar.clientWidth + 2) this.buildToolbar(this._spec);
  }

  /** Close the narrow layout's open tool row (Esc, a tap on the island). */
  closeFlyout() {
    if (!this._open) return false;
    this._open = null;
    if (this._spec) this.buildToolbar(this._spec);
    return true;
  }

  _click(e) {
    const btn = e.target.closest('button');
    if (!btn) return;
    if (btn.dataset.group) {
      this._open = this._open === btn.dataset.group ? null : btn.dataset.group;
      this.buildToolbar(this._spec);
      return;
    }
    if (btn.dataset.action) { this.cb.onAction(btn.dataset.action); return; }
    if (btn.dataset.tool) {
      this._open = null;
      this.cb.onTool(btn.dataset.tool, e);
    }
  }

  // ------------------------------------------------------------
  //  Stats
  // ------------------------------------------------------------

  /**
   * s: { ageLabel, pop, cap, housing, max, maestros, food, wood, joy, faith, faithCap,
   *      next: { label, items: [{ text, ok }] } | null }
   */
  setStats(s) {
    const set = (id, v) => { const el = document.getElementById(id); if (el && el.textContent !== v) el.textContent = v; };
    if (this.ageText.textContent !== s.ageLabel) this.ageText.textContent = s.ageLabel;
    set('gs-pop', `${s.pop}/${s.cap}` + (s.maestros ? ` ★${s.maestros}` : ''));
    const popChip = document.getElementById('gs-pop')?.parentElement;
    if (popChip) {
      const full = s.pop >= s.cap;
      popChip.classList.toggle('full', full);
      popChip.title = s.housing > s.max
        ? `Population ${s.pop} of ${s.cap} (the island's limit on this device)`
        : `Population ${s.pop} of ${s.cap}. Huts and houses raise the cap.`;
    }
    set('gs-food', String(Math.floor(s.food)));
    set('gs-wood', String(Math.floor(s.wood)));
    set('gs-joy', `${Math.round(s.joy * 100)}%`);
    set('gs-faith', String(Math.floor(s.faith)));
    const faithChip = document.getElementById('gs-faith')?.parentElement;
    faithChip?.classList.toggle('capped', s.faith >= s.faithCap);
    if (faithChip) faithChip.title = `Faith: your power (banks up to ${s.faithCap})`;

    const n = s.next;
    this.next.classList.toggle('hidden', !n);
    if (n) {
      const html = `<b class="gn-l">${esc(n.label)}</b>` +
        n.items.map((it) => `<em class="${it.ok ? 'ok' : ''}">${esc(it.text)}</em>`).join('');
      if (this._nextHtml !== html) {
        this._nextHtml = html;
        this.next.innerHTML = html;
        this.next.setAttribute('aria-label', `${n.label}: ` +
          n.items.map((it) => `${it.text}${it.ok ? ' done' : ''}`).join(', '));
      }
      this.next.classList.toggle('ready', n.items.every((it) => it.ok));
    }
  }

  /** fear, love: 0..100 */
  setMeter(fear, love) {
    const f = Math.min(1, fear / 100), l = Math.min(1, love / 100);
    const bar = this.meter;
    bar.style.setProperty('--fear', f.toFixed(3));
    bar.style.setProperty('--love', l.toFixed(3));
    bar.style.setProperty('--net', ((l - f + 1) / 2).toFixed(3));
    const net = Math.round(love - fear);
    if (this._net !== net) {
      this._net = net;
      bar.setAttribute('aria-valuenow', String(net));
      bar.setAttribute('aria-valuetext', `fear ${Math.round(fear)}, love ${Math.round(love)}`);
      bar.dataset.mood = fear > 50 ? 'fear' : love > 50 ? 'love' : 'calm';
    }
  }

  /** ev: { icon, name, hint, p (0..1 time left) } or null */
  setEvent(ev) {
    const el = this.eventEl;
    el.classList.toggle('hidden', !ev);
    if (!ev) { this._evKey = null; return; }
    const key = ev.icon + ev.name + ev.hint;
    if (this._evKey !== key) {
      this._evKey = key;
      el.querySelector('.ge-icon').textContent = ev.icon;
      el.querySelector('strong').textContent = ev.name;
      el.querySelector('small').textContent = ev.hint;
    }
    el.style.setProperty('--p', Math.max(0, Math.min(1, ev.p)).toFixed(3));
  }

  /** faces: [{ id, name, src }] of the loops the island plays (?sound=next), or null */
  setSong(faces) {
    const key = faces ? faces.map((f) => f.id).join(',') : '';
    if (this._songKey === key) return;
    this._songKey = key;
    this.songEl.innerHTML = (faces ?? []).map((f) =>
      f.src ? `<img src="${f.src}" alt="${esc(f.name)}" title="${esc(f.name)} is playing">` : '').join('');
  }

  showVictory(rows) {
    this.victoryEl.querySelector('.gv-stats').innerHTML =
      rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('');
    this.victoryEl.classList.remove('hidden');
    this.victoryEl.querySelector('[data-act="continue"]').focus({ preventScroll: true });
  }

  hideVictory() { this.victoryEl.classList.add('hidden'); }

  get victoryOpen() { return !this.victoryEl.classList.contains('hidden'); }
}
