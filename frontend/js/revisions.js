/* ProtectionPro — Revision Timeline
 *
 * Keeps up to 20 project revisions (snapshots).
 * For saved projects (with projectId): persists to backend DB.
 * For unsaved projects: stores in localStorage.
 * Displays a compact horizontal timeline strip above the status bar (single line only) and,
 * on every tab, the History panel from the header button `#btn-top-history` (`openPanel`):
 * the same revisions newest first, which parts of the project differ from now
 * (`changedAreas`, pure) and Restore.
 */

const RevisionTimeline = {
  _revisions: [],         // Array of {id, label, created_at, data?} (newest first)
  _selectedId: null,       // Currently previewed revision id
  _maxLocal: 20,
  // localStorage keys are namespaced per project identity so revisions of
  // one project can never surface in another's timeline:
  //   <prefix>.p<projectId>    — saved projects (fallback store only)
  //   <prefix>.s<sessionToken> — unsaved projects (token per project session)
  _localKeyPrefix: 'protectionpro-local-revisions',
  _sessionToken: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`,

  _localKey() {
    return AppState.projectId
      ? `${this._localKeyPrefix}.p${AppState.projectId}`
      : `${this._localKeyPrefix}.s${this._sessionToken}`;
  },

  // Called by AppState.reset() whenever the project identity changes (new
  // project, import, DB load, template, …): rotate the unsaved-project
  // namespace so even a switch path that misses clearLocal() cannot leak
  // the previous project's local revisions into the next one.
  onProjectIdentityReset() {
    this._sessionToken = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    this._revisions = [];
    this._selectedId = null;
  },

  init() {
    // Garbage-collect unreachable revision stores: the legacy un-namespaced
    // key, and session-scoped keys from previous sessions (their tokens are
    // gone). Saved-project keys (.p<id>) are kept.
    try {
      localStorage.removeItem(this._localKeyPrefix);
      for (let i = localStorage.length - 1; i >= 0; i--) {
        const k = localStorage.key(i);
        if (k && k.startsWith(`${this._localKeyPrefix}.s`)) localStorage.removeItem(k);
      }
    } catch { /* localStorage unavailable */ }

    const strip = document.getElementById('revision-timeline');
    const toggleBtn = document.getElementById('btn-revision-toggle');
    const restoreBtn = document.getElementById('btn-revision-restore');
    const cancelBtn = document.getElementById('btn-revision-cancel');

    toggleBtn.addEventListener('click', () => {
      strip.classList.toggle('expanded');
      const detail = document.getElementById('revision-detail');
      if (!strip.classList.contains('expanded')) {
        detail.style.display = 'none';
        this._selectedId = null;
        this._renderDots();
      }
    });

    restoreBtn.addEventListener('click', () => this._confirmRestore());
    cancelBtn.addEventListener('click', () => this._cancelPreview());
  },

  // Show the timeline strip (called when a project is loaded or saved)
  async show() {
    document.getElementById('revision-timeline').style.display = '';
    await this.refresh();
  },

  hide() {
    document.getElementById('revision-timeline').style.display = 'none';
    this._revisions = [];
    this._selectedId = null;
  },

  // Refresh the revision list from backend or localStorage
  async refresh() {
    if (AppState.projectId) {
      try {
        this._revisions = await API.listRevisions(AppState.projectId);
      } catch {
        this._revisions = [];
      }
    } else {
      this._loadLocal();
    }
    this._renderDots();
  },

  // Create a new revision snapshot
  // `includeUnsaved`: snapshot the diagram as it is on screen, not the project
  // as last saved (the server only knows the saved state)
  async createRevision(label = 'Manual save', includeUnsaved = false) {
    if (AppState.projectId) {
      try {
        await API.createRevision(AppState.projectId, label,
          includeUnsaved ? AppState.toJSON() : undefined);
      } catch (e) {
        console.error('Failed to create revision:', e);
        // Fall back to local
        this._saveLocal(label);
      }
    } else {
      this._saveLocal(label);
    }
    await this.refresh();
  },

  // ── localStorage fallback for unsaved projects ──

  _loadLocal() {
    try {
      const raw = localStorage.getItem(this._localKey());
      this._revisions = raw ? JSON.parse(raw) : [];
    } catch {
      this._revisions = [];
    }
  },

  _saveLocal(label) {
    this._loadLocal();
    const snapshot = {
      id: Date.now(),
      label: label || '',
      created_at: new Date().toISOString(),
      data: JSON.stringify(AppState.toJSON()),
    };
    this._revisions.unshift(snapshot);
    if (this._revisions.length > this._maxLocal) {
      this._revisions.length = this._maxLocal;
    }
    try {
      localStorage.setItem(this._localKey(), JSON.stringify(this._revisions));
    } catch (e) {
      // localStorage full — drop oldest
      while (this._revisions.length > 1) {
        this._revisions.pop();
        try {
          localStorage.setItem(this._localKey(), JSON.stringify(this._revisions));
          break;
        } catch { /* keep trimming */ }
      }
    }
  },

  // Drop the current project's local revisions. Call from every path that
  // switches to a DIFFERENT project (new project, JSON import, DB load) —
  // BEFORE the state is replaced, so the outgoing project's key is the one
  // removed.
  clearLocal() {
    try {
      localStorage.removeItem(this._localKey());
    } catch { /* localStorage unavailable */ }
    this._revisions = [];
    this._selectedId = null;
  },

  // ── Rendering ──

  _renderDots() {
    const container = document.getElementById('revision-dots');
    container.innerHTML = '';
    if (this._revisions.length === 0) {
      container.innerHTML = '<span style="font-size:10px;color:var(--text-muted);">No revisions yet</span>';
      return;
    }

    // Render in chronological order (oldest → newest, left → right)
    const chronological = [...this._revisions].reverse();

    chronological.forEach((rev, i) => {
      if (i > 0) {
        const line = document.createElement('span');
        line.className = 'revision-dot-line';
        container.appendChild(line);
      }

      const dot = document.createElement('button');
      const isAuto = !/^manual/i.test(rev.label || '');   // grey: auto-save and safety snapshots
      dot.className = 'revision-dot' + (isAuto ? ' auto-save' : '');
      if (rev.id === this._selectedId) dot.classList.add('active');
      dot.dataset.revId = rev.id;
      dot.title = '';

      // Tooltip on hover
      dot.addEventListener('mouseenter', (e) => {
        const existing = dot.querySelector('.revision-dot-tooltip');
        if (existing) existing.remove();
        const tip = document.createElement('div');
        tip.className = 'revision-dot-tooltip';
        tip.textContent = `${rev.label || 'Revision'} — ${this._formatTime(rev.created_at)}`;
        dot.appendChild(tip);
      });
      dot.addEventListener('mouseleave', () => {
        const tip = dot.querySelector('.revision-dot-tooltip');
        if (tip) tip.remove();
      });

      dot.addEventListener('click', () => this._selectRevision(rev));
      container.appendChild(dot);
    });
  },

  async _selectRevision(rev) {
    this._selectedId = rev.id;
    this._renderDots();

    // Fetch full revision data if needed (backend revisions don't include data in list)
    let revData;
    if (rev.data) {
      // Local revision — data is already embedded
      revData = typeof rev.data === 'string' ? JSON.parse(rev.data) : rev.data;
    } else if (AppState.projectId) {
      try {
        const full = await API.getRevision(AppState.projectId, rev.id);
        revData = JSON.parse(full.data);
      } catch (e) {
        console.error('Failed to load revision data:', e);
        return;
      }
    }

    this._showDetailPanel(rev, revData);
  },

  _showDetailPanel(rev, revData) {
    const detail = document.getElementById('revision-detail');
    const labelEl = document.getElementById('revision-detail-label');
    const timeEl = document.getElementById('revision-detail-time');
    const statsEl = document.getElementById('revision-detail-stats');

    labelEl.textContent = rev.label || 'Revision';
    timeEl.textContent = this._formatTime(rev.created_at);

    // Show diff stats comparing revision to current state
    const currentComps = AppState.components.size;
    const currentWires = AppState.wires.size;
    const revComps = revData?.components?.length ?? 0;
    const revWires = revData?.wires?.length ?? 0;
    const compDiff = currentComps - revComps;
    const wireDiff = currentWires - revWires;

    let stats = `Revision: ${revComps} component(s), ${revWires} wire(s)`;
    stats += ` · Current: ${currentComps} component(s), ${currentWires} wire(s)`;
    if (compDiff !== 0 || wireDiff !== 0) {
      const parts = [];
      if (compDiff !== 0) parts.push(`${compDiff > 0 ? '+' : ''}${compDiff} components`);
      if (wireDiff !== 0) parts.push(`${wireDiff > 0 ? '+' : ''}${wireDiff} wires`);
      stats += ` · Δ ${parts.join(', ')} since this revision`;
    }
    statsEl.textContent = stats;

    // Store for restore
    this._pendingRestoreData = revData;
    this._pendingRestoreRev = rev;

    detail.style.display = '';

    // Ensure timeline is expanded
    document.getElementById('revision-timeline').classList.add('expanded');
  },

  _cancelPreview() {
    document.getElementById('revision-detail').style.display = 'none';
    this._selectedId = null;
    this._pendingRestoreData = null;
    this._pendingRestoreRev = null;
    this._renderDots();
  },

  async _confirmRestore() {
    const revData = this._pendingRestoreData;
    if (!revData) return;
    await this.restore(revData);
  },

  // Put the project back to a revision's data (the strip and the History panel)
  async restore(revData) {
    if (!revData) return;

    // Save current state as a revision before restoring (so user can go back)
    await this.createRevision('Before restore', true);

    // Apply the revision data, preserving the current project identity:
    // projectId, and the session token (fromJSON → reset() rotates it, but a
    // restore is the SAME project, so its local revision timeline must survive)
    const savedProjectId = AppState.projectId;
    const savedToken = this._sessionToken;
    AppState.fromJSON(revData);
    // The pre-restore diagram must not be reachable via Ctrl+Z (and then
    // silently saveable) — same rule as every other load path.
    UndoManager.clear();
    AppState.projectId = savedProjectId;
    this._sessionToken = savedToken;
    AppState.dirty = true;

    Canvas.updateTransform();
    if (typeof renderPageTabs === 'function') renderPageTabs();
    Canvas.render();
    Properties.clear();
    document.title = `ProtectionPro — ${AppState.projectName}`;
    if (typeof updateProjectNameDisplay === 'function') updateProjectNameDisplay();

    // Close detail panel
    const detail = document.getElementById('revision-detail');
    if (detail) detail.style.display = 'none';
    this.closePanel();
    this._selectedId = null;
    this._pendingRestoreData = null;
    this._pendingRestoreRev = null;

    // Refresh timeline
    await this.refresh();

    Project._statusMsg('Restored revision.');
  },

  // ── History panel (header button, every tab) ──

  // Pure: which parts of the project differ between two saved projects. Keys that only
  // record where the view was are ignored; empty values ([], {}, '', null) count as absent.
  AREAS: [
    [/^(components|wires|pages|groups|sldViews|sldShapes|wireRouteMode|annotationOffsets|raceways)$/, 'Single line'],
    [/^reticulation$|^roadCircuits$/, 'Demand'],
    [/^planMarkup$/, 'Plans'],
    [/^(projectName|projectDetails|projectType|extraWorkspaces|hiddenWorkspaces)$/, 'Project details'],
    [/^(baseMVA|frequency|voltageFactor|keepInSync|syncOverrides|cascading|symbolSet|defaultLengthUnit|voltageDisplayUnit)$/, 'Project settings'],
    [/Results$|Results[A-Z]|^resultsMeta$|^cases$|^stabilityCases$|^dynamicMotor/, 'Study results'],
    [/^tcc/, 'TCC'],
    [/^(rateLibrary|libraryItems|libraryOrigins|customCables|quoted|quotedLibrary|quoteLog)$/, 'Libraries & rates'],
    [/^drawingSets$/, 'Drawings'],
    [/^interlockLogic$/, 'Interlocking'],
    [/^earthGrids$/, 'Earth grids'],
    [/^lightning/, 'Lightning'],
  ],
  IGNORE: /^(dataVersion|nextId|lastView|activePageId|viewSettings|showResultBoxes|resultBoxFields|hiddenResultBoxes|faultedBusId)$/,

  _stable(v) {
    if (v === null || v === undefined || v === '') return '';
    if (Array.isArray(v)) return v.length ? '[' + v.map(x => this._stable(x)).join(',') + ']' : '';
    if (typeof v === 'object') {
      const keys = Object.keys(v).filter(k => this._stable(v[k]) !== '').sort();
      return keys.length ? '{' + keys.map(k => JSON.stringify(k) + ':' + this._stable(v[k])).join(',') + '}' : '';
    }
    return JSON.stringify(v);
  },

  changedAreas(a, b) {
    a = a || {}; b = b || {};
    const out = [];
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const k of keys) {
      if (this.IGNORE.test(k)) continue;
      if (this._stable(a[k]) === this._stable(b[k])) continue;
      const hit = this.AREAS.find(([re]) => re.test(k));
      const name = hit ? hit[1] : 'Other settings';
      if (!out.includes(name)) out.push(name);
    }
    const order = this.AREAS.map(x => x[1]).concat('Other settings');
    return out.sort((x, y) => order.indexOf(x) - order.indexOf(y));
  },

  _panel: null,
  _panelSel: null,

  togglePanel() { if (this._panel && !this._panel.hidden) this.closePanel(); else this.openPanel(); },

  async openPanel() {
    const btn = document.getElementById('btn-top-history');
    if (!this._panel) {
      const p = document.createElement('div');
      p.id = 'history-panel';
      p.className = 'history-panel';
      p.setAttribute('role', 'dialog');
      p.setAttribute('aria-label', 'Revision history');
      p.hidden = true;
      document.body.appendChild(p);
      p.addEventListener('click', (e) => this._panelClick(e));
      document.addEventListener('mousedown', (e) => {
        if (!p.hidden && !p.contains(e.target) && !btn?.contains(e.target)) this.closePanel();
      });
      document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !p.hidden) { this.closePanel(); btn?.focus(); } });
      this._panel = p;
    }
    if (btn) {
      const r = btn.getBoundingClientRect();
      this._panel.style.top = (r.bottom + 6) + 'px';
      this._panel.style.right = Math.max(8, window.innerWidth - r.right) + 'px';
      btn.setAttribute('aria-expanded', 'true');
      btn.classList.add('active');
    }
    this._panelSel = null;
    this._panel.hidden = false;
    this._panel.innerHTML = '<div class="hp-empty">Loading…</div>';
    await this.refresh();
    this._renderPanel();
  },

  closePanel() {
    if (this._panel) this._panel.hidden = true;
    this._panelSel = null;
    const btn = document.getElementById('btn-top-history');
    if (btn) { btn.setAttribute('aria-expanded', 'false'); btn.classList.remove('active'); }
  },

  _renderPanel(preview) {
    const p = this._panel;
    if (!p || p.hidden) return;
    const where = AppState.projectId ? 'kept on the server' : 'kept in this browser until the project is saved';
    let html = `<div class="hp-head"><strong>Revision history</strong><span>Last ${this._maxLocal}, ${where}</span></div>`;
    if (!this._revisions.length) {
      html += '<div class="hp-empty">No revisions yet. Each save adds one' + (SaveState.autoOn() ? ', and autosave adds one at most every ten minutes.' : '.') + '</div>';
    } else {
      html += '<ul class="hp-list">' + this._revisions.map(rev => {
        const auto = !/^manual/i.test(rev.label || '');
        const sel = String(rev.id) === String(this._panelSel);
        let item = `<li><button type="button" class="hp-item${sel ? ' active' : ''}${auto ? ' auto' : ''}" data-rev="${escHtml(String(rev.id))}">`
          + `<span class="hp-dot" aria-hidden="true"></span><span class="hp-label">${escHtml(rev.label || 'Revision')}</span>`
          + `<span class="hp-time">${escHtml(this._formatTime(rev.created_at))}</span></button>`;
        if (sel) {
          item += '<div class="hp-preview">' + (preview === undefined ? 'Loading…'
            : preview === null ? 'This revision could not be read.'
            : (preview.length ? 'Different from now: ' + escHtml(preview.join(', ')) + '.' : 'Same as the project now.'))
            + (preview && preview.length ? '<div class="hp-actions"><button type="button" class="hp-restore">Restore this revision</button><button type="button" class="hp-cancel">Cancel</button></div>' : '')
            + (preview && preview.length ? '<div class="hp-note">The project as it is now is kept as a "Before restore" revision.</div>' : '')
            + '</div>';
        }
        return item + '</li>';
      }).join('') + '</ul>';
    }
    html += '<div class="hp-foot"><button type="button" class="hp-undo">Undo history (this session)…</button></div>';
    p.innerHTML = html;
  },

  async _panelClick(e) {
    const t = e.target;
    if (t.closest('.hp-undo')) { this.closePanel(); ProjectHistory.open(); return; }
    if (t.closest('.hp-cancel')) { this._panelSel = null; this._panelData = null; this._renderPanel(); return; }
    if (t.closest('.hp-restore')) {
      if (AppState.readOnly) { UI.toast('This project is shared with you to view only.', 'error'); return; }
      const data = this._panelData;
      this.closePanel();
      await this.restore(data);
      return;
    }
    const item = t.closest('.hp-item');
    if (!item) return;
    const rev = this._revisions.find(r => String(r.id) === item.dataset.rev);
    if (!rev) return;
    this._panelSel = rev.id;
    this._panelData = null;
    this._renderPanel(undefined);
    let data = null;
    try {
      if (rev.data) data = typeof rev.data === 'string' ? JSON.parse(rev.data) : rev.data;
      else if (AppState.projectId) data = JSON.parse((await API.getRevision(AppState.projectId, rev.id)).data);
    } catch (err) { console.error('Failed to load revision data:', err); }
    if (String(this._panelSel) !== String(rev.id)) return;   // another one was picked meanwhile
    this._panelData = data;
    this._renderPanel(data ? this.changedAreas(data, AppState.toJSON()) : null);
  },

  // ── Helpers ──

  _formatTime(isoStr) {
    if (!isoStr) return '';
    // The server sends UTC without a zone designator
    const d = Notifications._date(isoStr);
    const now = new Date();
    const diffMs = now - d;
    const diffMin = Math.floor(diffMs / 60000);
    const diffHr = Math.floor(diffMs / 3600000);

    if (diffMin < 1) return 'Just now';
    if (diffMin < 60) return `${diffMin}m ago`;
    if (diffHr < 24) return `${diffHr}h ago`;

    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) +
      ' ' + d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  },
};

if (typeof module !== 'undefined') module.exports = RevisionTimeline;
