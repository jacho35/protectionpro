/* Overhead line geometry: the Line Impedance block of an overhead feeder and the
 * conductor-position dialog. The arithmetic is the backend's
 * (analysis/line_geometry.py, POST /analysis/line-constants), never repeated
 * here: this file asks for it, shows it, and writes R, X, R0, X0 back to the
 * feeder so labels, reports and exports show what the studies use. */
const LineGeometry = {
  INPUTS: ['construction', 'line_method', 'line_structure', 'line_conductors', 'line_gmd_m', 'line_height_m',
    'line_ew_type', 'line_ew_r_per_km', 'line_ew_od_mm', 'overhead_type', 'voltage_kv', 'soil_resistivity_ohm_m', 'num_parallel'],
  OUTPUTS: ['r_per_km', 'x_per_km', 'r0_per_km', 'x0_per_km'],
  _cache: new Map(),
  _busy: new Set(),

  isAbc(comp) { return !!comp && String(comp.props.overhead_type || '').startsWith('abc_'); },

  active(comp) {
    return !!comp && !this.isAbc(comp) && comp.type === 'cable' && comp.props.construction === 'overhead'
      && ['preset', 'custom', 'gmd'].includes(comp.props.line_method);
  },

  _payload(props) {
    const p = {};
    for (const k of this.INPUTS) if (props[k] !== undefined) p[k] = props[k];
    return p;
  },

  sig(props) { return JSON.stringify([this._payload(props), AppState.frequency || 50]); },

  async fetch(props) {
    const s = this.sig(props);
    if (this._cache.has(s)) return this._cache.get(s);
    const r = await API.lineConstants({ props: this._payload(props), frequency: AppState.frequency || 50 });
    if (this._cache.size > 200) this._cache.clear();
    this._cache.set(s, r);
    return r;
  },

  // After a dialog has changed the feeder: old results go, and undo records the
  // new state (UndoManager keeps the state AFTER each change).
  _edited() {
    AppState.dirty = true;
    if (typeof AppState.invalidateResults === 'function') AppState.invalidateResults();
    if (typeof UndoManager !== 'undefined') UndoManager.snapshot();
  },

  // Recalculate a feeder. `write` puts the result on the feeder (after an edit);
  // without it only the panel summary is refreshed.
  async refresh(comp, write) {
    if (!this.active(comp) || typeof API === 'undefined') return;
    const s = this.sig(comp.props);
    const key = comp.id + s + (write ? 'w' : '');
    if (this._busy.has(key)) return;
    this._busy.add(key);
    try {
      const r = await this.fetch(comp.props);
      if (this.sig(comp.props) !== s) return;   // edited again while waiting
      if (write && r && r.ok) {
        for (const k of this.OUTPUTS) comp.props[k] = Number(r[k].toFixed(5));
        AppState.dirty = true;
        if (typeof UndoManager !== 'undefined') UndoManager.amend();
        if (typeof Canvas !== 'undefined' && Canvas.render) Canvas.render();
      }
      if (typeof Properties !== 'undefined' && Properties.currentId === comp.id) Properties.show(comp.id);
    } catch (e) {
      this._cache.delete(s);
    } finally {
      this._busy.delete(key);
    }
  },

  RATING: ['construction', 'rating_basis', 'rating_conductor_c', 'rating_ambient_c', 'rating_wind_ms', 'rating_sun_w_m2', 'rating_altitude_m', 'overhead_type'],

  ratingActive(comp) {
    return !!comp && !this.isAbc(comp) && comp.type === 'cable' && comp.props.construction === 'overhead' && ['calc', 'sans'].includes(comp.props.rating_basis);
  },

  // Recalculate the heat-balance rating after an edit and put it on the feeder.
  async refreshRating(comp) {
    if (!comp || comp.type !== 'cable' || comp.props.construction !== 'overhead') return;
    if (!this.ratingActive(comp)) {
      const lib = STANDARD_OVERHEAD_LINES.find(c => c.id === comp.props.overhead_type);
      if (lib) comp.props.rated_amps = lib.rated_amps;
      if (typeof UndoManager !== 'undefined') UndoManager.amend();
      if (Properties.currentId === comp.id) Properties.show(comp.id);
      return;
    }
    const pick = () => { const p = {}; for (const k of this.RATING) if (comp.props[k] !== undefined && comp.props[k] !== '') p[k] = comp.props[k]; return p; };
    const p = pick(), s = JSON.stringify(p);
    try {
      const r = await API.lineRating({ props: p });
      if (JSON.stringify(pick()) !== s) return;
      if (r.ok) { comp.props.rated_amps = Math.round(r.amps); AppState.dirty = true; if (typeof UndoManager !== 'undefined') UndoManager.amend(); }
      else if (typeof UI !== 'undefined' && UI.toast) UI.toast(r.error, 'error');
      if (Properties.currentId === comp.id) Properties.show(comp.id);
    } catch (e) { /* offline: the backend rates the line again in every study */ }
  },

  resultHtml(r) {
    if (!r) return '<div class="prop-ampacity-summary prop-ampacity-summary--empty">Calculating…</div>';
    if (!r.ok) return `<div class="prop-ampacity-summary lg-error">${escHtml(r.error)}</div>`;
    const n = (v, d = 3) => Number(v).toFixed(d);
    const notes = (r.notes || []).map(t => `<div class="lg-note">${escHtml(t.charAt(0).toUpperCase() + t.slice(1))}.</div>`).join('');
    return `<table class="lg-table"><tbody>
        <tr><td>R1 + jX1 (20 °C)</td><td>${n(r.r_per_km)} + j${n(r.x_per_km)} Ω/km</td></tr>
        <tr><td>R0 + jX0 (20 °C)</td><td>${n(r.r0_per_km)} + j${n(r.x0_per_km)} Ω/km</td></tr>
        <tr><td>C1 / C0</td><td>${n(r.c1_nf_per_km, 2)} / ${n(r.c0_nf_per_km, 2)} nF/km</td></tr>
        <tr><td>GMD / GMR</td><td>${n(r.gmd_m, 2)} m / ${n(r.gmr_mm, 2)} mm</td></tr>
        <tr><td>Untransposed unbalance</td><td>${n(r.unbalance_pct, 1)} %</td></tr>
        ${r.earth_wire ? `<tr><td>Earth wire</td><td>${escHtml(r.earth_wire)}</td></tr>` : ''}
      </tbody></table>
      <div class="prop-ampacity-summary">${escHtml(r.label.charAt(0).toUpperCase() + r.label.slice(1))}. Soil ${escHtml(String(r.soil_resistivity_ohm_m))} Ω·m.</div>${notes}`;
  },

  // The panel row (field type 'line_geometry').
  rowHtml(comp) {
    if (comp && comp.props.construction === 'overhead' && this.isAbc(comp)) {
      return '<div class="prop-row prop-row--ampacity"><div class="prop-ampacity-summary">Bundled conductor: datasheet impedance. The structure and geometry settings do not apply.</div></div>';
    }
    if (!this.active(comp)) return '';
    const r = this._cache.get(this.sig(comp.props));
    if (!r) setTimeout(() => this.refresh(comp, false), 0);
    const btn = comp.props.line_method === 'custom'
      ? '<div class="prop-ampacity-btns"><button class="lg-edit" type="button">Edit conductor positions…</button></div>' : '';
    return `<div class="prop-row prop-row--ampacity">${this.resultHtml(r)}${btn}</div>`;
  },

  // "A -0.6 9; …" <-> rows
  parse(text) {
    return String(text || '').split(/[;\n]/).map(t => t.trim()).filter(Boolean).map(t => {
      const [k, x, y] = t.replace(/,/g, ' ').split(/\s+/);
      return { k: (k || '').toUpperCase(), x: x === undefined ? '' : x, y: y === undefined ? '' : y };
    });
  },
  format(rows) { return rows.filter(r => r.k && r.x !== '' && r.y !== '').map(r => `${r.k} ${r.x} ${r.y}`).join('; '); },

  START: 'A -0.6 9; B 0.6 9; C 0 9.6',

  previewSvg(rows) {
    const pts = rows.map(r => ({ k: r.k, x: Number(r.x), y: Number(r.y) })).filter(p => p.k && isFinite(p.x) && isFinite(p.y) && p.y > 0);
    const W = 260, H = 260, pad = 26;
    if (!pts.length) return `<svg viewBox="0 0 ${W} ${H}" class="lg-svg" role="img" aria-label="No conductors"></svg>`;
    const half = Math.max(1, ...pts.map(p => Math.abs(p.x))) * 1.15, top = Math.max(...pts.map(p => p.y)) * 1.05;
    const s = Math.min((W - 2 * pad) / (2 * half), (H - 2 * pad) / top);
    const X = x => W / 2 + x * s, Y = y => H - pad - y * s;
    return `<svg viewBox="0 0 ${W} ${H}" class="lg-svg" role="img" aria-label="Conductor positions, to scale">
      <line x1="8" y1="${Y(0)}" x2="${W - 8}" y2="${Y(0)}" class="lg-ground"/>
      <line x1="${X(0)}" y1="${Y(0)}" x2="${X(0)}" y2="${Y(top)}" class="lg-pole"/>
      ${pts.map(p => `<circle cx="${X(p.x).toFixed(1)}" cy="${Y(p.y).toFixed(1)}" r="4" class="${/^[EN]/.test(p.k) ? 'lg-ew' : 'lg-ph'}"/>
        <text x="${(X(p.x) + 7).toFixed(1)}" y="${(Y(p.y) + 4).toFixed(1)}">${escHtml(p.k)}</text>`).join('')}
    </svg>`;
  },

  SAG: [['sag_span_m', 'Span (m)', 5, 5, 100], ['sag_attach_m', 'Lowest attachment height (m)', 0, 0.1, ''],
    ['sag_c_m', 'Stringing C value (m)', 100, 25, 1425], ['sag_ref_c', 'At conductor temperature (°C)', -10, 1, 15],
    ['rating_conductor_c', 'Maximum conductor temperature (°C)', 0, 5, 75]],

  sagHtml(r) {
    if (!r.ok) return `<div class="prop-ampacity-summary lg-error">${escHtml(r.error)}</div>`;
    const n = (v, d = 2) => Number(v).toFixed(d);
    const pct = v => v == null ? '' : ` (${n(v, 0)} % of strength)`;
    let verdict = '<div class="lg-note">Enter the attachment height to check the clearance.</div>';
    if (r.clearance_m != null) {
      const need = r.required_m == null ? '' : `, ${n(r.required_m, 1)} m required ${escHtml(r.place)}`;
      const cls = r.clearance_ok == null ? 'lg-note' : r.clearance_ok ? 'lg-pass' : 'lg-error';
      verdict = `<div class="${escHtml(cls)}"><strong>${r.clearance_ok == null ? 'Clearance' : r.clearance_ok ? 'Clearance met' : 'Clearance NOT met'}:</strong> ${n(r.clearance_m)} m${need}.</div>`;
      if (r.limit_temp_c != null) verdict += `<div class="prop-ampacity-summary">${r.limit_temp_c >= 99.9 ? 'The clearance holds up to 100 °C.' : r.limit_temp_c < 50 ? `The clearance holds only up to ${n(Math.floor(r.limit_temp_c), 0)} °C. SANS 10280-1 needs at least 50 °C: raise the attachment or shorten the span.` : `The clearance holds up to a ${n(Math.floor(r.limit_temp_c), 0)} °C conductor. Rate the line at no more than that.`}</div>`;
    }
    return `<table class="lg-table"><tbody>
      <tr><td>Stringing, ${n(r.t_ref_c, 0)} °C</td><td>${n(r.sag_ref_m)} m, ${n(r.tension_ref_kn)} kN${pct(r.tension_ref_pct)}</td></tr>
      <tr><td>Hottest, ${n(r.t_max_c, 0)} °C</td><td>${n(r.sag_max_temp_m)} m, ${n(r.tension_max_temp_kn)} kN</td></tr>
      <tr><td>Cold, −5 °C, no wind</td><td>${n(r.sag_cold_m)} m, ${n(r.tension_cold_kn)} kN${pct(r.tension_cold_pct)}</td></tr>
    </tbody></table>${verdict}${(r.notes || []).map(t => `<div class="lg-note">${escHtml(t.charAt(0).toUpperCase() + t.slice(1))}.</div>`).join('')}`;
  },

  openSag(comp) {
    if (!comp) return;
    const old = document.getElementById('line-sag-modal');
    if (old) old.remove();
    const el = document.createElement('div');
    el.className = 'modal';
    el.id = 'line-sag-modal';
    const places = [['rural', 'Ground'], ['road', 'Roads and railways']];
    el.innerHTML = `<div class="modal-content lg-modal" role="dialog" aria-modal="true" aria-labelledby="ls-title">
      <div class="modal-header"><h3 id="ls-title">Sag and clearance</h3><button class="modal-close" type="button" id="ls-x" aria-label="Close">&times;</button></div>
      <div class="modal-body"><div class="lg-cols"><div class="lg-form">
        ${this.SAG.map(([k, l, mn, st, d]) => `<label>${l}<input type="number" data-k="${k}" min="${mn}" step="${st}" value="${escHtml(String(comp.props[k] ?? d))}"></label>`).join('')}
        <label>Crossing<select data-k="sag_place">${places.map(([v, l]) => `<option value="${v}"${(comp.props.sag_place || 'rural') === v ? ' selected' : ''}>${l}</option>`).join('')}</select></label>
      </div><div id="ls-res"></div></div>
      <p class="lg-help">One level span in still air. It does not cover uneven spans, sloping ground, wind, ice, creep or pole strength. Clearances are from SANS 10280-1:2017, at 50 °C or more.</p>
      <div class="lg-foot"><button type="button" class="btn-small" id="ls-cancel">Cancel</button><button type="button" class="btn-primary" id="ls-ok">Save</button></div></div></div>`;
    document.body.appendChild(el);
    const vals = () => { const o = {}; el.querySelectorAll('[data-k]').forEach(i => { o[i.dataset.k] = i.tagName === 'SELECT' ? i.value : i.value === '' ? '' : Number(i.value); }); return o; };
    let timer = null;
    const recalc = () => {
      clearTimeout(timer);
      timer = setTimeout(async () => {
        const v = vals(), s = JSON.stringify(v), p = { overhead_type: comp.props.overhead_type, voltage_kv: comp.props.voltage_kv };
        for (const k in v) if (v[k] !== '') p[k] = v[k];
        let html;
        try { html = this.sagHtml(await API.lineSag({ props: p })); }
        catch (e) { html = `<div class="prop-ampacity-summary lg-error">${escHtml('The calculation could not be reached: ' + (e.message || e))}</div>`; }
        if (document.body.contains(el) && JSON.stringify(vals()) === s) el.querySelector('#ls-res').innerHTML = html;
      }, 200);
    };
    const close = () => el.remove();
    el.addEventListener('input', recalc);
    el.addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); close(); } });
    el.querySelector('#ls-x').addEventListener('click', close);
    el.querySelector('#ls-cancel').addEventListener('click', close);
    el.querySelector('#ls-ok').addEventListener('click', () => {
      const v = vals();
      for (const k in v) { if (v[k] === '') delete comp.props[k]; else comp.props[k] = v[k]; }
      this._edited();
      close();
      if (this.ratingActive(comp)) this.refreshRating(comp); else Properties.show(comp.id);
    });
    recalc();
    el.querySelector('input').focus();
  },

  open(comp) {
    if (!comp) return;
    const old = document.getElementById('line-geometry-modal');
    if (old) old.remove();
    let rows = this.parse(comp.props.line_conductors || this.START);
    const ews = [['steel_7_3.35', 'Steel 7/3.35 (typical)'], ['opgw_typical', 'OPGW 14 mm (typical)'], ['phase', 'Same as the phase conductor']];
    const el = document.createElement('div');
    el.className = 'modal';
    el.id = 'line-geometry-modal';
    el.innerHTML = `<div class="modal-content lg-modal" role="dialog" aria-modal="true" aria-labelledby="lg-title">
      <div class="modal-header"><h3 id="lg-title">Conductor positions</h3><button class="modal-close" type="button" id="lg-x" aria-label="Close">&times;</button></div>
      <div class="modal-body"><div class="lg-cols"><div>
        <p class="lg-help">x is measured from the pole. Height is the average height above ground (attachment height less two thirds of the sag). E is an earth wire, or a neutral earthed at many points. A2, B2 and C2 are a second circuit.</p>
        <table class="lg-edit-table"><thead><tr><th>Conductor</th><th>x (m)</th><th>Height (m)</th><th></th></tr></thead><tbody id="lg-rows"></tbody></table>
        <div class="lg-btns"><button type="button" class="btn-small" id="lg-add-e">Add earth wire</button><button type="button" class="btn-small" id="lg-add-2">Add second circuit</button></div>
        <div class="lg-ewrow"><label>Earth wire <select id="lg-ew">${ews.map(([v, l]) => `<option value="${v}"${(comp.props.line_ew_type || 'steel_7_3.35') === v ? ' selected' : ''}>${l}</option>`).join('')}</select></label>
          <label>R (Ω/km) <input type="number" id="lg-ewr" min="0" step="0.1" placeholder="typical" value="${escHtml(String(comp.props.line_ew_r_per_km || ''))}"></label>
          <label>Diameter (mm) <input type="number" id="lg-ewd" min="0" step="0.1" placeholder="typical" value="${escHtml(String(comp.props.line_ew_od_mm || ''))}"></label></div>
        </div><div><div id="lg-prev"></div><div id="lg-res"></div></div></div>
        <div class="lg-foot"><button type="button" class="btn-small" id="lg-cancel">Cancel</button><button type="button" class="btn-primary" id="lg-ok">Apply</button></div>
      </div></div>`;
    document.body.appendChild(el);
    const $ = id => el.querySelector('#' + id);
    const draft = () => Object.assign({}, comp.props, {
      line_method: 'custom', line_conductors: this.format(rows), line_ew_type: $('lg-ew').value,
      line_ew_r_per_km: Number($('lg-ewr').value) || 0, line_ew_od_mm: Number($('lg-ewd').value) || 0,
    });
    let timer = null;
    const recalc = () => {
      $('lg-prev').innerHTML = this.previewSvg(rows);
      clearTimeout(timer);
      timer = setTimeout(async () => {
        const d = draft(), s = this.sig(d);
        try {
          const r = await this.fetch(d);
          if (document.body.contains(el) && this.sig(draft()) === s) { $('lg-res').innerHTML = this.resultHtml(r); $('lg-ok').disabled = !r.ok; }
        } catch (e) {
          $('lg-res').innerHTML = `<div class="prop-ampacity-summary lg-error">${escHtml('The calculation could not be reached: ' + (e.message || e))}</div>`;
        }
      }, 250);
    };
    const draw = () => {
      $('lg-rows').innerHTML = rows.map((r, i) => `<tr><td>${escHtml(r.k)}</td>
        <td><input type="number" step="0.1" data-i="${i}" data-k="x" aria-label="${escHtml(r.k)} x" value="${escHtml(String(r.x))}"></td>
        <td><input type="number" step="0.1" min="0" data-i="${i}" data-k="y" aria-label="${escHtml(r.k)} height" value="${escHtml(String(r.y))}"></td>
        <td>${/^[ABC]$/.test(r.k) ? '' : `<button type="button" class="lg-del" data-del="${i}" aria-label="Remove ${escHtml(r.k)}">&times;</button>`}</td></tr>`).join('');
      $('lg-add-2').disabled = rows.some(r => /2$/.test(r.k));
      recalc();
    };
    const close = () => el.remove();
    $('lg-rows').addEventListener('input', e => { const t = e.target; if (t.dataset.i !== undefined) { rows[+t.dataset.i][t.dataset.k] = t.value; recalc(); } });
    $('lg-rows').addEventListener('click', e => {
      const b = e.target.closest('[data-del]');
      if (!b) return;
      const k = rows[+b.dataset.del].k;
      rows = /2$/.test(k) ? rows.filter(r => !/2$/.test(r.k)) : rows.filter((_, i) => i !== +b.dataset.del);
      draw();
    });
    $('lg-add-e').addEventListener('click', () => { rows.push({ k: 'E', x: 0, y: Math.max(...rows.map(r => Number(r.y) || 0)) + 2 }); draw(); });
    $('lg-add-2').addEventListener('click', () => {
      const ph = rows.filter(r => /^[ABC]$/.test(r.k));
      const off = 2 * Math.max(1, ...ph.map(r => Math.abs(Number(r.x) || 0))) + 1;
      rows.push(...ph.map(r => ({ k: r.k + '2', x: Number(((Number(r.x) || 0) + off).toFixed(2)), y: r.y })));
      draw();
    });
    ['lg-ew', 'lg-ewr', 'lg-ewd'].forEach(id => $(id).addEventListener('input', recalc));
    $('lg-x').addEventListener('click', close);
    $('lg-cancel').addEventListener('click', close);
    el.addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); close(); } });
    $('lg-ok').addEventListener('click', () => {
      const d = draft();
      for (const k of ['line_method', 'line_conductors', 'line_ew_type', 'line_ew_r_per_km', 'line_ew_od_mm']) comp.props[k] = d[k];
      this._edited();
      close();
      this.refresh(comp, true);
    });
    draw();
    const first = $('lg-rows').querySelector('input');
    if (first) first.focus();
  },
};
if (typeof module !== 'undefined' && module.exports) module.exports = LineGeometry;
