/* ProtectionPro — the browser copy of unsaved work, and settling a save against a newer server version.
 *
 * A browser copy remembers the project it belongs to: its id, the server version it was based on and,
 * per part of the project, a hash of what that version held (`baseHashes`). It is kept per project and
 * per tab (`protectionpro-backup:<project id | new>:<tab>`), so two tabs never overwrite each other's
 * copy and a declined copy is never offered as another project's.
 *
 * Restoring a copy keeps it linked to its project. Before it is offered, the server's version is
 * asked for (`GET /projects/{id}/meta`):
 *   - same version      → restored in place; the next save is an ordinary checked save;
 *   - newer on server   → the parts each side changed are listed; they are combined (both changed
 *                         the same part: the user picks), or the copy is saved as a named new
 *                         project, or discarded;
 *   - never saved       → restored as a new project (the only case a save then creates one);
 *   - gone / view only  → offered as a new project;
 *   - server unreachable→ restored linked; the save checks it later.
 * A save refused with 409 offers the same combine / save as a copy / overwrite choice.
 *
 * Parts are the History panel's areas (RevisionTimeline.AREAS) and compare the same way (`_stable`:
 * key order and empty values don't count). Combining is three-way per part: a part only one side
 * changed takes that side; both changed it differently → the user's pick. View keys (where each
 * person was looking) stay mine; `nextId` takes the larger. Pure functions: `hashes`, `compare`,
 * `merge` (node test: frontend/tests/test_savebackup.mjs).
 */
const SaveBackup = {
  PREFIX: 'protectionpro-backup:',
  LEGACY_KEY: 'protectionpro-auto-save-backup',
  TABS_KEY: 'protectionpro-tabs',
  TAB_ALIVE_MS: 90000,
  CHECK_MS: 120000,
  // Kept from my side when combining: where I was looking, my result-box choices.
  MINE_KEYS: /^(lastView|activePageId|viewSettings|showResultBoxes|resultBoxFields|hiddenResultBoxes|faultedBusId)$/,
  MAX_KEYS: /^(nextId|dataVersion)$/,

  // The server version this tab's project was loaded at or last saved as, with its part hashes.
  _base: null,          // { projectId, version, hashes }
  hasCopy: false,       // a copy of the open project's unsaved work is in this browser
  newer: null,          // meta of a newer server version seen while this project was open

  // ── Pure ──
  hash(str) {
    // cyrb53: two 32-bit lanes, plenty to tell versions of a part apart
    let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
    for (let i = 0; i < str.length; i++) {
      const c = str.charCodeAt(i);
      h1 = Math.imul(h1 ^ c, 2654435761);
      h2 = Math.imul(h2 ^ c, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (h2 >>> 0).toString(16).padStart(8, '0') + (h1 >>> 0).toString(16).padStart(8, '0');
  },
  _areas() { return RevisionTimeline.AREAS.map(a => a[1]).concat('Other settings'); },
  // The part a top-level key belongs to; null = not compared (view keys, id counters).
  partOf(k) {
    if (this.MINE_KEYS.test(k) || this.MAX_KEYS.test(k)) return null;
    const hit = RevisionTimeline.AREAS.find(([re]) => re.test(k));
    return hit ? hit[1] : 'Other settings';
  },
  _grouped(data) {
    const out = {};
    for (const k of Object.keys(data || {}).sort()) {
      const p = this.partOf(k);
      if (!p) continue;
      const s = RevisionTimeline._stable(data[k]);
      if (s === '') continue;
      (out[p] = out[p] || []).push(JSON.stringify(k) + ':' + s);
    }
    return out;
  },
  // { part: hash } for every part (an empty part hashes the same as a missing one).
  hashes(data) {
    const g = this._grouped(data);
    const out = {};
    for (const p of this._areas()) out[p] = this.hash((g[p] || []).join(','));
    return out;
  },
  // One row per part either side changed since the base. No base (a copy made before copies knew
  // their version): every part that differs counts as changed on both sides.
  compare(baseH, mineH, theirsH) {
    const rows = [];
    for (const p of this._areas()) {
      const same = mineH[p] === theirsH[p];
      const mine = baseH ? mineH[p] !== baseH[p] : !same;
      const theirs = baseH ? theirsH[p] !== baseH[p] : !same;
      if (!mine && !theirs) continue;
      rows.push({ part: p, mine, theirs, same, conflict: mine && theirs && !same });
    }
    return rows;
  },
  // Theirs, with every part only I changed (or a clash I picked 'mine' for) taken from mine.
  // picks: { part: 'mine' | 'theirs' }; an unpicked clash keeps mine.
  merge(mine, theirs, rows, picks = {}) {
    const clone = (v) => v === undefined ? undefined : JSON.parse(JSON.stringify(v));
    const out = clone(theirs) || {};
    const takeMine = new Set(rows.filter(r => !r.same && r.mine && (!r.theirs || (picks[r.part] || 'mine') === 'mine')).map(r => r.part));
    const keys = new Set([...Object.keys(mine || {}), ...Object.keys(theirs || {})]);
    for (const k of keys) {
      const has = mine && Object.prototype.hasOwnProperty.call(mine, k) && mine[k] !== undefined;
      if (this.MAX_KEYS.test(k)) {
        const n = Math.max(Number(mine && mine[k]) || 0, Number(theirs && theirs[k]) || 0);
        if (n) out[k] = n;
        continue;
      }
      if (this.MINE_KEYS.test(k) || takeMine.has(this.partOf(k))) {
        if (has) out[k] = clone(mine[k]); else delete out[k];
      }
    }
    return out;
  },

  // ── The base: what this tab last had from / gave to the server ──
  safeHashes(data) {
    try { return this.hashes(data); } catch (e) { console.error('SaveBackup: hashing failed', e); return null; }
  },
  markBase(projectId, version, data) { this.setBase(projectId, version, this.safeHashes(data)); },
  setBase(projectId, version, hashes) {
    this._base = projectId ? { projectId: String(projectId), version: version != null ? Number(version) : null, hashes: hashes || null } : null;
    this.newer = null;
  },
  // Just opened: hash the project as the editor holds it, so the defaults and upgrades the
  // app fills in on load don't count as my changes.
  rebase() {
    if (this._base && String(this._base.projectId) === String(AppState.projectId)) {
      const h = this.safeHashes(AppState.toJSON());
      if (h) this._base.hashes = h;
    }
  },
  // A save by someone in the same live session: we already hold their edits, so our copy is
  // based on their version now (what the parts held stays the last we compared).
  followVersion(v) {
    if (this._base && String(this._base.projectId) === String(AppState.projectId) && v != null) this._base.version = Number(v);
  },
  _baseFor(pid) { return this._base && pid != null && this._base.projectId === String(pid) ? this._base : null; },

  // ── Storage ──
  tabId() {
    if (this._tab) return this._tab;
    let t = null;
    try { t = sessionStorage.getItem('protectionpro-tab'); } catch (_) { /* none */ }
    if (!t) {
      t = Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
      try { sessionStorage.setItem('protectionpro-tab', t); } catch (_) { /* private mode */ }
    }
    return (this._tab = t);
  },
  key(pid) { return this.PREFIX + (pid ? String(pid) : 'new') + ':' + this.tabId(); },

  write() {
    if (!AppState.dirty) return false;
    const pid = AppState.projectId ? String(AppState.projectId) : null;
    const base = this._baseFor(pid);
    const rec = {
      v: 1, projectId: pid, tab: this.tabId(), savedAt: Date.now(), name: AppState.projectName,
      baseVersion: base ? base.version : (pid ? AppState.projectVersion ?? null : null),
      baseHashes: base ? base.hashes : null,
      data: AppState.toJSON(),
    };
    const k = this.key(pid);
    let raw;
    try { raw = JSON.stringify(rec); } catch (e) { console.error('SaveBackup: copy failed', e); return false; }
    // A project that got its id since the last copy: its "new" copy is this one now.
    if (pid) this._remove(this.key(null));
    try {
      localStorage.setItem(k, raw);
    } catch (e) {
      // Full: drop this tab's copies of other projects, then the old single-slot copy, and try once more.
      for (const other of this._keys()) if (other !== k && other.endsWith(':' + this.tabId())) this._remove(other);
      this._remove(this.LEGACY_KEY);
      try { localStorage.setItem(k, raw); } catch (e2) { console.error('SaveBackup: browser storage is full', e2); return false; }
    }
    this.hasCopy = true;
    if (typeof SaveState !== 'undefined') SaveState.render();
    return true;
  },
  // This tab's copy of the open project is no longer needed (saved, or the user discarded the work).
  clear(pid = AppState.projectId) {
    if (pid) this._remove(this.key(pid));
    this._remove(this.key(null));
    this.hasCopy = false;
  },
  _remove(k) { try { localStorage.removeItem(k); } catch (_) { /* none */ } },
  _keys() {
    const out = [];
    try { for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k && k.startsWith(this.PREFIX)) out.push(k); } } catch (_) { /* none */ }
    return out;
  },

  // Tabs still open: their copies are theirs, not offered to another tab.
  _beat() {
    try {
      const now = Date.now();
      const tabs = JSON.parse(localStorage.getItem(this.TABS_KEY) || '{}');
      for (const t of Object.keys(tabs)) if (now - tabs[t] > this.TAB_ALIVE_MS) delete tabs[t];
      tabs[this.tabId()] = now;
      localStorage.setItem(this.TABS_KEY, JSON.stringify(tabs));
    } catch (_) { /* private mode */ }
  },
  _leave() {
    try {
      const tabs = JSON.parse(localStorage.getItem(this.TABS_KEY) || '{}');
      delete tabs[this.tabId()];
      localStorage.setItem(this.TABS_KEY, JSON.stringify(tabs));
    } catch (_) { /* private mode */ }
  },
  _liveTabs() {
    try {
      const now = Date.now();
      const tabs = JSON.parse(localStorage.getItem(this.TABS_KEY) || '{}');
      return new Set(Object.keys(tabs).filter(t => t !== this.tabId() && now - tabs[t] <= this.TAB_ALIVE_MS));
    } catch (_) { return new Set(); }
  },

  // Copies waiting to be offered, newest first. The single-slot copy older builds kept has no
  // project id or version.
  records() {
    const live = this._liveTabs();
    const out = [];
    for (const k of this._keys()) {
      try {
        const r = JSON.parse(localStorage.getItem(k));
        if (!r || !r.data || live.has(r.tab)) continue;
        out.push({ ...r, key: k });
      } catch (_) { /* unreadable: leave it */ }
    }
    try {
      const raw = localStorage.getItem(this.LEGACY_KEY);
      if (raw) {
        const data = JSON.parse(raw);
        out.push({ v: 0, legacy: true, key: this.LEGACY_KEY, projectId: null, name: data.projectName, savedAt: null, data });
      }
    } catch (_) { /* unreadable */ }
    return out.sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0));
  },
  any() { return this._keys().length > 0 || (() => { try { return !!localStorage.getItem(this.LEGACY_KEY); } catch (_) { return false; } })(); },

  // ── Server ──
  async _meta(pid) {
    try { return { meta: await API.projectMeta(pid) }; } catch (e) {
      if (e && (e.status === 404 || e.status === 403)) return { gone: true };
      return { offline: true, error: e };
    }
  },

  // ── Start-up: offer the copies left in this browser ──
  async offerAtStartup() {
    for (const r of this.records()) {
      const done = await this._offer(r);
      if (done === 'restored') return true;
    }
    return false;
  },

  async _offer(r) {
    const name = r.name || (r.data && r.data.projectName) || 'Untitled Project';
    const when = r.savedAt ? new Date(r.savedAt).toLocaleString() : null;
    if (!r.projectId) {
      const choice = await this._dialog({
        title: `Unsaved work found for “${name}”`,
        lead: r.legacy
          ? 'This browser kept a copy of unsaved work from before copies remembered their project. It can’t be checked against the server, so it opens as a new, unsaved project.'
          : 'This browser kept a copy of a project that was never saved to the server.',
        cards: [{ label: 'Your browser copy', title: r.legacy ? 'Version unknown' : 'Not on the server yet', lines: [when ? 'Last change ' + when : ''] }],
        foot: r.legacy ? 'Compare it with the original before you save it, or use Save As with a new name.' : 'Nothing is saved until you save.',
        buttons: [['discard', 'Discard my copy', 'danger'], ['later', 'Later'], ['restore', 'Restore', 'primary']],
      });
      return this._settle(choice, r, () => this._restore(r.data, { projectId: null }));
    }
    const m = await this._meta(r.projectId);
    if (m.gone || (m.meta && m.meta.access === 'view')) {
      const choice = await this._dialog({
        title: `Unsaved work found for “${name}”`,
        lead: m.gone ? 'The project is no longer on the server, or it is no longer shared with you.'
          : 'The project is now shared with you to view only, so this copy can’t be saved into it.',
        cards: [{ label: 'Your browser copy', title: r.baseVersion ? `Based on version ${r.baseVersion}` : 'Version unknown', lines: [when ? 'Last change ' + when : ''] }],
        foot: 'Restoring opens it as a new project; save it to keep it.',
        buttons: [['discard', 'Discard my copy', 'danger'], ['later', 'Later'], ['restore', 'Restore as a new project', 'primary']],
      });
      return this._settle(choice, r, () => this._restore(r.data, { projectId: null, name: `${name} (recovered)` }));
    }
    if (m.offline) {
      const choice = await this._dialog({
        title: `Unsaved work found for “${name}”`,
        lead: 'The server can’t be reached to check whether someone saved this project since. Restoring keeps the copy linked to its project; saving checks it and asks if the server has moved on.',
        cards: [{ label: 'Your browser copy', title: r.baseVersion ? `Based on version ${r.baseVersion}` : 'Version unknown', lines: [when ? 'Last change ' + when : ''] }],
        buttons: [['discard', 'Discard my copy', 'danger'], ['later', 'Later'], ['restore', 'Restore', 'primary']],
      });
      return this._settle(choice, r, () => this._restore(r.data, { projectId: r.projectId, version: r.baseVersion, hashes: r.baseHashes }));
    }
    const meta = m.meta;
    const mineCard = { label: 'Your browser copy', title: r.baseVersion ? `Based on version ${r.baseVersion}` : 'Version unknown', lines: [when ? 'Last change ' + when + ' · this browser' : 'This browser'] };
    if (r.baseVersion != null && meta.version === r.baseVersion) {
      const choice = await this._dialog({
        title: `Unsaved work found for “${meta.name || name}”`,
        lead: 'This browser kept a copy of changes that never reached the server.',
        cards: [mineCard, { label: 'On the server', title: `Version ${meta.version}, the same`, lines: ['No one has saved since'] }],
        foot: `Restoring keeps this linked to “${meta.name || name}”. Nothing is saved until you save.`,
        buttons: [['discard', 'Discard my copy', 'danger'], ['later', 'Later'], ['restore', 'Restore', 'primary']],
      });
      return this._settle(choice, r, () => this._restore(r.data, { projectId: r.projectId, version: meta.version, hashes: r.baseHashes, access: meta.access }));
    }
    // The server moved on: see what each side changed.
    let theirs;
    try { theirs = await API.fetchProject(r.projectId); } catch (e) {
      UI.toast('Could not load the server’s version: ' + e.message + ' Your copy is kept.', 'error', 6000);
      return 'later';
    }
    const rows = this.compare(r.baseHashes, this.hashes(r.data), this.hashes(theirs.data));
    const res = await this._dialog({
      title: `Unsaved work found for “${meta.name || name}”`,
      lead: 'This browser kept a copy of changes that never reached the server.',
      cards: [mineCard, { label: 'On the server', title: `Version ${theirs.version}, newer`, warn: true, lines: [this._who(meta)] }],
      warning: 'Someone saved the project after your copy was made. Choose how to bring the two together; nothing is saved until you save.',
      rows, review: true,
      foot: 'Combining loads the server’s version with your changes on top. Undo starts again from there.',
      buttons: [['discard', 'Discard my copy', 'danger'], ['copy', `Save mine as “${name} (copy)”`], ['combine', 'Review changes', 'primary']],
    });
    if (!res || res.choice === 'later') return 'later';
    if (res.choice === 'discard') return this._settle('discard', r);
    if (res.choice === 'copy') {
      const ok = await this._restoreAsCopy(r.data, `${name} (copy)`, r.key);
      return ok ? 'restored' : 'later';
    }
    const merged = this.merge(r.data, theirs.data, rows, res.picks);
    // Removed first: the restore writes a fresh copy, possibly under the same key (same tab).
    this._remove(r.key);
    this._restore(merged, { projectId: r.projectId, version: theirs.version, baseData: theirs.data, access: meta.access });
    UI.toast('Combined with version ' + theirs.version + '. Save to keep it.', 'success', 5000);
    return 'restored';
  },

  _who(meta) {
    const when = meta.updated_at ? new Date(meta.updated_at).toLocaleString() : '';
    return ['Saved' + (when ? ' ' + when : ''), meta.updated_by ? 'by ' + meta.updated_by : ''].filter(Boolean).join(' ');
  },

  async _settle(choice, r, restore) {
    const c = choice && typeof choice === 'object' ? choice.choice : choice;
    if (c === 'discard') {
      if (await UI.confirm('Discard this copy of your unsaved work? It can’t be recovered.', { danger: true, okText: 'Discard' })) {
        this._remove(r.key);
        return 'discarded';
      }
      return 'later';
    }
    // Removed first: the restore writes a fresh copy, possibly under the same key (same tab).
    if (c === 'restore' && restore) { this._remove(r.key); restore(); return 'restored'; }
    return 'later';
  },

  // Open `data` in the editor. opts: projectId (null = a new project), version, hashes | baseData
  // (the base the next save is checked against), access, name.
  _restore(data, opts) {
    if (opts.name) data = { ...data, projectName: opts.name };
    Project.loadData(data, { projectId: opts.projectId, version: opts.version ?? null, access: opts.access || 'owner' });
    if (opts.projectId) {
      if (opts.baseData) this.markBase(opts.projectId, opts.version, opts.baseData);
      else this.setBase(opts.projectId, opts.version, opts.hashes);
    }
    AppState.dirty = true;
    this.write();
    Project._statusMsg('Restored unsaved work from this browser.');
  },

  async _restoreAsCopy(data, name, oldKey) {
    const n = await UI.prompt('Save your copy as a new project named:', name);
    if (!n) return false;
    this._remove(oldKey);
    this._restore(data, { projectId: null, name: n });
    await Project.saveAsProject(n);
    return true;
  },

  // ── A save refused because the server has a newer version ──
  // Returns { action: 'combine', merged, version, theirs } | { action: 'copy' } | { action: 'overwrite' } | null.
  async resolveConflict() {
    const pid = AppState.projectId;
    let theirs, meta;
    try {
      [theirs, meta] = await Promise.all([API.fetchProject(pid), API.projectMeta(pid).catch(() => null)]);
    } catch (e) {
      UI.toast('Could not load the server’s version: ' + e.message, 'error', 6000);
      return null;
    }
    const mine = JSON.parse(JSON.stringify(AppState.toJSON()));
    const base = this._baseFor(pid);
    const rows = this.compare(base && base.hashes, this.hashes(mine), this.hashes(theirs.data));
    const name = AppState.projectName;
    const who = meta && meta.updated_by ? meta.updated_by : 'Someone';
    const when = meta && meta.updated_at ? ' at ' + new Date(meta.updated_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
    const mineV = base && base.version != null ? base.version : AppState.projectVersion;
    const res = await this._dialog({
      title: `Not saved: “${name}” changed in another session`,
      lead: `${who} saved version ${theirs.version}${when}. You're editing version ${mineV ?? '?'}. Your changes are safe in this tab and in this browser.`,
      rows, choose: true,
      foot: 'Autosave waits until this is settled. Not now leaves the save chip on “Not saved: changed on the server”.',
      buttons: [['later', 'Not now']],
      theirsVersion: theirs.version,
    });
    if (!res || res.choice === 'later') return null;
    if (res.choice === 'combine') return { action: 'combine', merged: this.merge(mine, theirs.data, rows, res.picks), version: theirs.version, theirs: theirs.data };
    return { action: res.choice };
  },

  // ── Watching for a newer version while a project is open (not needed in a live session: saves
  // arrive there as they happen) ──
  async check() {
    const pid = AppState.projectId;
    if (!pid || (typeof Collab !== 'undefined' && Collab.live) || document.visibilityState === 'hidden') return;
    if (typeof SaveState !== 'undefined' && SaveState.status === 'saving') return;
    let meta;
    try { meta = await API.projectMeta(pid); } catch (_) { return; }
    if (String(AppState.projectId) !== String(pid)) return;
    const have = AppState.projectVersion;
    const was = this.newer;
    this.newer = (have != null && meta.version > have) ? meta : null;
    if (!!was !== !!this.newer && typeof SaveState !== 'undefined') SaveState.render();
  },

  // The chip's "Newer version on server" was clicked.
  async reviewNewer() {
    if (AppState.dirty) return Project.saveProject();   // the save meets the 409 and asks what to keep
    const m = this.newer;
    if (!m) return;
    const ok = await UI.confirm(`${this._who(m)} — version ${m.version} is on the server. You have no unsaved changes here.\n\nLoad version ${m.version}?`, { okText: `Load version ${m.version}` });
    if (ok) await Project.openById(AppState.projectId);
  },

  init() {
    this.tabId();
    this._beat();
    setInterval(() => this._beat(), 30000);
    setInterval(() => this.check(), this.CHECK_MS);
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') this.check(); });
    window.addEventListener('beforeunload', () => this._leave());
    // A project opened or replaced: forget what was seen of the last one.
    let pid = AppState.projectId;
    setInterval(() => {
      if (pid !== AppState.projectId) { pid = AppState.projectId; this.newer = null; this.hasCopy = false; }
    }, 2000);
  },

  // ── The dialog ──
  // spec: title, lead, cards [{label,title,lines,warn}], warning, rows, review (rows shown on
  // "Review changes", then the primary button reads "Combine and restore"), choose (the three-way
  // save choice), foot, buttons [[id, label, 'primary'|'danger']]. Resolves { choice, picks } or null.
  _dialog(spec) {
    return new Promise((resolve) => {
      const prevFocus = document.activeElement;
      const overlay = document.createElement('div');
      overlay.className = 'modal ui-dialog sb-dialog';
      overlay.style.zIndex = '3000';
      const box = document.createElement('div');
      box.className = 'modal-content ui-dialog-content sb-box';
      box.setAttribute('role', 'dialog');
      box.setAttribute('aria-modal', 'true');
      box.setAttribute('aria-labelledby', 'sb-title');
      overlay.appendChild(box);
      const picks = {};
      for (const r of spec.rows || []) if (r.conflict) picks[r.part] = 'mine';
      let reviewing = false;
      let choice = spec.choose ? 'combine' : null;
      const esc = (s) => escHtml(String(s ?? ''));
      const card = (c) => `<div class="sb-card${c.warn ? ' sb-warn' : ''}"><div class="sb-card-label">${esc(c.label)}</div>
        <div class="sb-card-title">${esc(c.title)}</div>${(c.lines || []).filter(Boolean).map(l => `<div class="sb-card-line">${esc(l)}</div>`).join('')}</div>`;
      const side = (b) => b ? 'Changed' : 'Unchanged';
      const table = () => {
        const rows = spec.rows || [];
        if (!rows.length) return '<p class="sb-note">Nothing differs between the two: combining keeps everything.</p>';
        return `<table class="sb-table"><thead><tr><th>Part of the project</th><th>Yours</th><th>Server</th><th>Result</th></tr></thead><tbody>${rows.map(r => {
          const res = r.same ? 'Same on both' : r.conflict
            ? `<span class="sb-pick" role="group" aria-label="Keep for ${esc(r.part)}"><button type="button" data-pick="${esc(r.part)}" data-side="mine" aria-pressed="${picks[r.part] === 'mine'}">Mine</button><button type="button" data-pick="${esc(r.part)}" data-side="theirs" aria-pressed="${picks[r.part] === 'theirs'}">Theirs</button></span>`
            : r.mine ? 'Yours' : 'Theirs';
          return `<tr class="${r.conflict ? 'sb-clash' : ''}"><td>${esc(r.part)}</td><td>${side(r.mine)}</td><td>${side(r.theirs)}</td><td>${res}</td></tr>`;
        }).join('')}</tbody></table>
        ${rows.some(r => r.conflict) ? '<p class="sb-note">Parts changed on one side are combined automatically. Where you both changed a part, pick whose to keep; the other side’s changes to that part are left out.</p>' : ''}`;
      };
      const options = () => {
        const v = spec.theirsVersion;
        const o = [
          ['combine', 'Combine both (recommended)', `Load version ${v}, put your changes on top, and ask only where you both changed the same part. Undo starts again from there.`],
          ['copy', 'Save mine as a new project', `Creates a copy with your changes under a new name. The original keeps version ${v}; you continue in the copy.`],
          ['overwrite', `Overwrite version ${v}`, `Their changes leave the current project. Version ${v} can be found in History only if a revision of it was kept.`],
        ];
        return `<fieldset class="sb-options"><legend>What should happen</legend>${o.map(([id, t, b]) => `<label class="sb-option${choice === id ? ' sb-on' : ''}${id === 'overwrite' ? ' sb-danger' : ''}">
          <input type="radio" name="sb-choice" value="${id}"${choice === id ? ' checked' : ''}><span><b>${esc(t)}</b><small>${esc(b)}</small></span></label>`).join('')}</fieldset>
          ${choice === 'combine' ? table() : ''}`;
      };
      const buttons = () => {
        const list = spec.buttons.map(b => b.slice());
        if (spec.choose) {
          const go = { combine: 'Combine and save', copy: 'Save as copy', overwrite: `Overwrite version ${spec.theirsVersion}` }[choice];
          list.push([choice, go, choice === 'overwrite' ? 'danger-primary' : 'primary']);
        }
        if (spec.review && reviewing) { const p = list.find(b => b[0] === 'combine'); if (p) p[1] = 'Combine and restore'; }
        return list.map(([id, label, kind], i) => `<button type="button" data-act="${esc(id)}" class="${kind === 'primary' ? 'btn-primary' : kind === 'danger-primary' ? 'btn-primary ui-dialog-danger' : 'btn-small'}${kind === 'danger' ? ' sb-danger-text' : ''}${i === 0 ? ' sb-first' : ''}">${esc(label)}</button>`).join('');
      };
      const draw = () => {
        box.innerHTML = `<div class="modal-header"><h3 id="sb-title">${esc(spec.title)}</h3></div>
          <div class="modal-body sb-body">
            ${spec.lead ? `<p class="sb-lead">${esc(spec.lead)}</p>` : ''}
            ${spec.cards ? `<div class="sb-cards">${spec.cards.map(card).join('')}</div>` : ''}
            ${spec.warning ? `<div class="sb-warning" role="note">${esc(spec.warning)}</div>` : ''}
            ${spec.review && reviewing ? table() : ''}
            ${spec.choose ? options() : ''}
            <div class="ui-dialog-actions sb-actions">${buttons()}</div>
            ${spec.foot ? `<p class="sb-foot">${esc(spec.foot)}</p>` : ''}
          </div>`;
      };
      draw();
      document.body.appendChild(overlay);
      let settled = false;
      const done = (v) => {
        if (settled) return;
        settled = true;
        document.removeEventListener('keydown', onKey, true);
        overlay.remove();
        try { prevFocus && prevFocus.focus && prevFocus.focus(); } catch (_) { /* gone */ }
        resolve(v);
      };
      box.addEventListener('change', (e) => {
        if (e.target.name === 'sb-choice') { choice = e.target.value; draw(); box.querySelector(`input[value="${choice}"]`)?.focus(); }
      });
      box.addEventListener('click', (e) => {
        const p = e.target.closest('[data-pick]');
        if (p) { picks[p.dataset.pick] = p.dataset.side; draw(); return; }
        const b = e.target.closest('[data-act]');
        if (!b) return;
        const act = b.dataset.act;
        if (spec.review && act === 'combine' && !reviewing) { reviewing = true; draw(); box.querySelector('[data-act="combine"]')?.focus(); return; }
        done({ choice: act, picks: { ...picks } });
      });
      const onKey = (e) => {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done({ choice: 'later' }); return; }
        if (e.key !== 'Tab') return;
        const items = [...box.querySelectorAll('button, input')].filter(el => !el.disabled);
        if (!items.length) return;
        const first = items[0], last = items[items.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      };
      document.addEventListener('keydown', onKey, true);
      requestAnimationFrame(() => (box.querySelector('.btn-primary') || box.querySelector('button'))?.focus());
    });
  },
};
