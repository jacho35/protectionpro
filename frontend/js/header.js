/* ProtectionPro — two-row header behaviours (top-menu redesign, phase C).
 *
 *  • Results menu: "Open results" lists the result window of each study that
 *    has results (which boxes show is the switch over the canvas, resultview.js).
 *  • Command search (Ctrl K, or the Search button in the app bar): finds any
 *    command, analysis, export, setting or workspace by name and runs it.
 *
 * The search index is built from the menus themselves every time it opens —
 * each enabled `.dropdown-item` in #toolbar, located by its menu and group
 * heading — so it can never drift from what the menus contain. Running an
 * entry clicks the real button (switching to the Single-line workspace first
 * when the button lives on its toolbar row).
 */

const Header = {
  // Results menu → "Open results": every study with results opens on its tab
  // of the results panel (which boxes show on the diagram is the results view
  // switch over the canvas, resultview.js).
  _openHtml: null,
  syncResultsMenu() {
    const list = document.getElementById('results-open-list');
    if (!list || typeof ResultsPanel === 'undefined') return;
    const keys = ResultsPanel.available();
    const html = keys.map(k => {
      const label = ResultsPanel.LABELS[k];
      return `<button type="button" class="dropdown-item" id="btn-open-results-${escHtml(k)}" data-open-results="${escHtml(k)}" title="Open the ${escHtml(label.toLowerCase())} results">`
        + `<span class="rv-dot rv-${ResultsPanel.verdict(k)}" aria-hidden="true"></span>${escHtml(label)}</button>`;
    }).join('');
    if (html !== this._openHtml) {
      list.innerHTML = html;
      this._openHtml = html;
    }
    const note = document.getElementById('results-none-note');
    if (note) note.hidden = keys.length > 0;
  },
  _openResults(key) { ResultsPanel.open(key); },

  // ── Command search ─────────────────────────────────────────────────
  _index() {
    const out = [];
    const seen = new Set();
    const text = (el) => {
      const c = el.cloneNode(true);
      c.querySelectorAll('.dropdown-shortcut, .tb-sr, .k, .notif-badge, svg, select').forEach(n => n.remove());
      return c.textContent.replace(/\s+/g, ' ').trim();
    };
    const add = (btn, where, labelOverride) => {
      if (!btn || !btn.id || seen.has(btn.id) || btn.disabled || btn.hidden || btn.hasAttribute('data-search-skip')) return;
      const label = labelOverride || text(btn.querySelector('.q-t') || btn);   // rich items: title only
      if (!label) return;
      seen.add(btn.id);
      const sc = btn.querySelector('.dropdown-shortcut, .k');
      out.push({
        id: btn.id, label, where,
        shortcut: sc ? sc.textContent.trim() : '',
        hay: (label + ' ' + where + ' ' + (btn.title || '')).toLowerCase(),
        sld: !!btn.closest('#sld-toolbar'),
      });
    };
    // Every menu, in reading order, with its group heading.
    for (const menu of document.querySelectorAll('#toolbar .toolbar-menu')) {
      const menuName = text(menu.querySelector('.toolbar-menu-btn'));
      let group = '';
      for (const el of menu.querySelectorAll('.toolbar-menu-panel .dropdown-label, .toolbar-menu-panel .dropdown-item')) {
        if (el.classList.contains('dropdown-label')) { group = el.textContent.trim(); continue; }
        const g = group && !/^recent/i.test(group) ? ' › ' + group.charAt(0) + group.slice(1).toLowerCase() : '';
        add(el, menuName + g);
      }
    }
    // Workspaces (visible tabs only), then the loose toolbar buttons.
    for (const tab of document.querySelectorAll('#toolbar .workspace-tab')) {
      if (!tab.hidden) add(tab, 'Workspace', 'Go to ' + text(tab).replace(/^\d+\s*/, ''));
    }
    const loose = [
      ['btn-select', 'Single-line toolbar › Mode'], ['btn-wire', 'Single-line toolbar › Mode'],
      ['btn-undo', 'Single-line toolbar'], ['btn-redo', 'Single-line toolbar'],
      ['btn-study-manager', 'Single-line toolbar'], ['btn-zoom-fit', 'Single-line toolbar › Zoom'],
      ['btn-zoom-reset', 'Single-line toolbar › Zoom'],
      ['btn-dark-mode', 'Account menu'], ['btn-settings', 'Account menu'], ['btn-help', 'Project bar'],
      ['btn-account', 'Account menu'], ['btn-road-sections', 'Site plan › Roads'],
    ];
    const names = { 'btn-zoom-fit': 'Zoom to fit', 'btn-zoom-reset': 'Actual size (1:1)',
      'btn-dark-mode': 'Toggle dark mode', 'btn-help': 'Help & documentation' };
    for (const [id, where] of loose) add(document.getElementById(id), where, names[id]);
    return out;
  },

  // Placed devices, searchable by name / type / page. Only shown once the user
  // types (they would drown the command list otherwise).
  _deviceIndex() {
    const pageName = (id) => (AppState.pages.find(p => p.id === id) || {}).name || '';
    const out = [];
    for (const c of AppState.components.values()) {
      const def = COMPONENT_DEFS[c.type];
      const name = (c.props && c.props.name) || c.id;
      const typeName = def ? def.name : c.type;
      const page = pageName(c.pageId || 'page_1');
      let where = typeName + (AppState.pages.length > 1 && page ? ' · ' + page : '');
      if (c.type === 'offpage_connector' && c.props.linked_to) {
        const t = AppState.components.get(c.props.linked_to);
        if (t) where += ' → ' + ((t.props && t.props.name) || t.id) + ' on ' + pageName(t.pageId || 'page_1');
      }
      out.push({
        device: c.id, label: name, where, shortcut: '',
        hay: (name + ' ' + c.id + ' ' + typeName + ' ' + page).toLowerCase(),
      });
    }
    return out;
  },

  // How-to guides (Help ▸ Guides), found by title, where they live, what they
  // cover and their step headings. Like devices, shown only once the user types.
  _guideIndex() {
    if (typeof HELP_GUIDES === 'undefined') return [];
    const strip = (h) => String(h || '').replace(/<[^>]+>/g, ' ').replace(/&[a-z]+;/g, ' ');
    const grp = (id) => ((typeof HELP_GUIDE_GROUPS !== 'undefined' && HELP_GUIDE_GROUPS.find(x => x.id === id)) || {}).title || '';
    return HELP_GUIDES.map(g => ({
      guide: g.id, label: g.title, where: 'Guide · ' + grp(g.group), shortcut: '',
      hay: ('guide how to ' + g.title + ' ' + g.where + ' ' + grp(g.group) + ' ' + strip(g.intro) + ' '
        + g.steps.map(s => s.title).join(' ')).replace(/\s+/g, ' ').toLowerCase(),
    }));
  },

  // Items inside the workspaces the project shows: minisubs, kiosks, erven,
  // street-light circuits, boards, ways, rooms and areas. Built from the data
  // each workspace holds (never runs anything); shown only once the user types.
  // `go` is a Links address (Links.go) or a `board:` / `room:` address.
  _itemIndex() {
    const out = [];
    const vis = (ws) => typeof Workspaces === 'undefined' || Workspaces.isVisible(ws);
    const add = (go, label, where, extra) => {
      label = String(label || '').trim();
      if (!label) return;
      out.push({ item: go, label, where, shortcut: '', hay: (label + ' ' + where + ' ' + (extra || '')).toLowerCase() });
    };
    const R = AppState.reticulation;
    if (R && vis('retic')) {
      const wsName = Workspaces.label('retic');
      for (const m of R.minisubs || []) {
        add('retic:' + m.id, m.name || 'Minisub', wsName + ' · Minisub');
        for (const l of m.loads || []) add('retic:' + l.id, l.name || 'Custom load', wsName + ' · Custom load on ' + (m.name || 'minisub'), (PlanLoads.get(l.loadType) || {}).name || '');
      }
      for (const k of R.kiosks || []) {
        add('retic:' + k.id, k.name || 'Kiosk', wsName + ' · Kiosk');
        for (const l of k.loads || []) add('retic:' + l.id, l.name || 'Custom load', wsName + ' · Custom load on ' + (k.name || 'kiosk'), (PlanLoads.get(l.loadType) || {}).name || '');
        for (const e of k.erfs || []) {
          const num = String(e.erfNumber || '').trim();
          const n = /^erf\b/i.test(num) ? num : 'Erf ' + num;
          add('retic:' + e.id, n.trim(), wsName + ' · Erf on ' + (k.name || 'kiosk'), e.address || e.name || '');
        }
      }
    }
    const sl = R && R.streetLighting;
    if (sl && vis('streetlight')) {
      for (const c of sl.circuits || []) add('sl:' + c.id, c.name || 'Circuit', Workspaces.label('streetlight') + ' · Circuit');
    }
    if (vis('schedules')) {
      for (const c of AppState.components.values()) {
        if (c.type !== 'distribution_board') continue;
        const bn = c.props.name || c.id;
        add('board:' + c.id, bn, 'Schedules · Board');
        for (const w of c.props.circuits || []) {
          const d = (w.description || '').trim();
          add('way:' + c.id + '/' + w.id, `${bn} way ${w.way || ''}${d ? ' · ' + d : ''}`.trim(), 'Schedules · Way', d);
        }
      }
    }
    if (typeof Issues !== 'undefined' && Issues.lightRows && vis('lighting')) {
      for (const r of Issues.lightRows()) {
        if (r.kind === 'obtrusive') continue;
        add(`room:${r.floorId}:${r.id}`, r.name, Workspaces.label('lighting') + ' · ' + [r.task, r.floor].filter(Boolean).join(' · '));
      }
    }
    return out;
  },

  // Go to a workspace item picked in the search.
  goItem(addr) {
    const [kind, ...rest] = addr.split(':');
    if (kind === 'board') {
      switchWorkspace('schedules');
      if (typeof Schedules !== 'undefined' && Schedules.selectBoard) Schedules.selectBoard(rest[0]);
    } else if (kind === 'room') {
      switchWorkspace('lighting');
      if (typeof LightingWS !== 'undefined') { LightingWS.view = 'plan'; LightingWS.locate(rest.slice(1).join(':'), rest[0]); }
    } else if (typeof Links !== 'undefined') {
      Links.go(addr, null);
    }
  },

  // Take the user to a placed device: its workspace, its page, selected + centred.
  locateComponent(id) {
    const comp = AppState.components.get(id);
    if (!comp) return;
    if (document.body.classList.contains('ws-secondary-active') && typeof window.switchWorkspace === 'function') {
      window.switchWorkspace('sld');
    }
    const page = comp.pageId || 'page_1';
    if (page !== AppState.activePageId) {
      AppState.activePageId = page;
      if (typeof window.renderPageTabs === 'function') window.renderPageTabs();
    }
    AppState.select(id);
    Canvas.render();
    Canvas.centerOnComponent(id);
    Properties.show(id);
    const st = document.getElementById('status-info');
    if (st) st.textContent = `Found ${(comp.props && comp.props.name) || comp.id}.`;
  },

  _rank(items, q) {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return items.filter(it => !it.device && !it.guide && !it.item).slice(0, 60);
    const scored = [];
    for (const it of items) {
      // Guides match on word starts, so "arc" does not hit "search" in their text.
      const ok = it.guide
        ? words.every(w => new RegExp('(^|[^a-z0-9])' + w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).test(it.hay))
        : words.every(w => it.hay.includes(w));
      if (!ok) continue;
      const l = it.label.toLowerCase();
      const score = l.startsWith(words[0]) ? 0 : l.includes(words[0]) ? 1 : 2;
      scored.push([score, it]);
    }
    scored.sort((a, b) => a[0] - b[0]);
    return scored.slice(0, 60).map(s => s[1]);
  },

  openSearch() {
    if (document.getElementById('cmd-search')) return;
    if (typeof window.closeAllToolbarMenus === 'function') window.closeAllToolbarMenus();
    // Commands first so an exact command name outranks a guide of the same score.
    const items = this._index().concat(this._guideIndex(), this._itemIndex(), this._deviceIndex());
    const prevFocus = document.activeElement;
    // A `.modal` overlay: the global shortcut handler already stands down while
    // one is open, so typing here can never edit the diagram behind it.
    const overlay = document.createElement('div');
    overlay.id = 'cmd-search';
    overlay.className = 'modal cmd-search-overlay';
    overlay.style.display = 'flex';
    overlay.innerHTML = `
      <div class="cmd-search" role="dialog" aria-modal="true" aria-label="Search commands">
        <div class="cmd-search-input-row">
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><circle cx="7" cy="7" r="4.5"/><path d="M10.5 10.5L14 14"/></svg>
          <input type="text" class="cmd-search-input" placeholder="Search commands, analyses, exports, settings, guides, kiosks, boards, rooms, devices…"
            aria-label="Search commands" role="combobox" aria-expanded="true" aria-controls="cmd-search-list" aria-autocomplete="list">
          <kbd class="cmd-kbd">Esc</kbd>
        </div>
        <ul class="cmd-search-list" id="cmd-search-list" role="listbox"></ul>
        <div class="cmd-search-foot"><span><kbd class="cmd-kbd">↑</kbd> <kbd class="cmd-kbd">↓</kbd> move</span><span><kbd class="cmd-kbd">↵</kbd> run / go to</span><span><kbd class="cmd-kbd">Esc</kbd> close</span></div>
      </div>`;
    document.body.appendChild(overlay);
    const input = overlay.querySelector('.cmd-search-input');
    const list = overlay.querySelector('.cmd-search-list');
    let shown = [], sel = 0;

    const render = () => {
      shown = this._rank(items, input.value);
      sel = Math.min(sel, Math.max(0, shown.length - 1));
      if (!shown.length) {
        list.innerHTML = `<li class="cmd-search-empty">Nothing matches “${escHtml(input.value)}”.</li>`;
        input.removeAttribute('aria-activedescendant');
        return;
      }
      list.innerHTML = shown.map((it, i) => `
        <li id="cmd-opt-${i}" class="cmd-search-item${i === sel ? ' sel' : ''}" role="option" aria-selected="${i === sel}" data-i="${i}">
          <span class="cmd-search-text"><span class="cmd-search-label">${escHtml(it.label)}</span>
          <span class="cmd-search-where">${escHtml(it.where)}</span></span>
          ${it.shortcut ? `<kbd class="cmd-kbd">${escHtml(it.shortcut)}</kbd>` : ''}
        </li>`).join('');
      input.setAttribute('aria-activedescendant', 'cmd-opt-' + sel);
      const cur = list.querySelector('.sel');
      if (cur && cur.scrollIntoView) cur.scrollIntoView({ block: 'nearest' });
    };
    const close = () => {
      document.removeEventListener('keydown', onKey, true);
      overlay.remove();
      if (prevFocus && prevFocus.focus) { try { prevFocus.focus(); } catch (_) { /* gone */ } }
    };
    const run = (it) => {
      if (!it) return;
      close();
      if (it.item) { this.goItem(it.item); return; }
      if (it.device) { this.locateComponent(it.device); return; }
      if (it.guide) { if (typeof HelpGuides !== 'undefined') HelpGuides.openGuide(it.guide); return; }
      const btn = document.getElementById(it.id);
      if (!btn) return;
      // Row-2 buttons belong to the Single-line workspace.
      if (it.sld && document.body.classList.contains('ws-secondary-active') && typeof window.switchWorkspace === 'function') {
        window.switchWorkspace('sld');
      }
      btn.click();
    };
    const onKey = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
      else if (e.key === 'ArrowDown') { e.preventDefault(); sel = Math.min(sel + 1, shown.length - 1); render(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); sel = Math.max(sel - 1, 0); render(); }
      else if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); run(shown[sel]); }
    };
    document.addEventListener('keydown', onKey, true);
    input.addEventListener('input', () => { sel = 0; render(); });
    list.addEventListener('mousemove', (e) => {
      const li = e.target.closest('[data-i]');
      if (li && +li.dataset.i !== sel) { sel = +li.dataset.i; render(); }
    });
    list.addEventListener('click', (e) => {
      const li = e.target.closest('[data-i]');
      if (li) run(shown[+li.dataset.i]);
    });
    overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) close(); });
    render();
    input.focus();
  },

  init() {
    const resultsBtn = document.querySelector('#menu-results .toolbar-menu-btn');
    if (resultsBtn) resultsBtn.addEventListener('click', () => this.syncResultsMenu());
    document.getElementById('results-open-list')?.addEventListener('click', (e) => {
      const b = e.target.closest('[data-open-results]');
      if (b) this._openResults(b.dataset.openResults);
    });
    this.syncResultsMenu();
    document.getElementById('btn-command-search')?.addEventListener('click', () => this.openSearch());
    // Ctrl/Cmd+K anywhere, including while typing in a field.
    document.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && (e.key === 'k' || e.key === 'K')) {
        e.preventDefault();
        e.stopPropagation();
        this.openSearch();
      }
    }, true);
  },
};
