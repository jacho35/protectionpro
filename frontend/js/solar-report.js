/* ProtectionPro — the Solar PV report as a view of its own (Plan › Solar, View: 2D · Split · 3D · Report).
 *
 * Read only: it shows the results saved with the project (`Solar._res` / `_str` / `_prot` / `_shade`, kept in
 * `settings.solar.results`) in the order the PDF prints them — summary, roofs and planes, energy by month, losses,
 * strings, protection, shading, 25 years — and says when they no longer match the design (`Solar.staleReasons`).
 * The inputs stay in Design settings (the drawer `Solar.open`). A check that has not run shows its run button in
 * its own section. The view replaces the plan stage inside #plan-main (`.sr-on`); styles css/solarreport.css.
 */
const SolarReport = {
  on: false,
  _busy: false,
  _err: null,

  el() { return document.getElementById('solar-report'); },
  _mount() {
    let el = this.el(); if (el) return el;
    const main = document.getElementById('plan-main'); if (!main) return null;
    el = document.createElement('section');
    el.id = 'solar-report'; el.className = 'sr'; el.hidden = true; el.setAttribute('aria-label', 'Solar PV report');
    main.appendChild(el);
    el.addEventListener('click', (e) => this._click(e));
    el.addEventListener('keydown', (e) => {                                    // Esc in the report goes back to the plan (the drawer takes its own Esc first)
      if (e.key !== 'Escape' || e.defaultPrevented || [...document.querySelectorAll('.modal')].some(m => m.style.display !== 'none' && !m.hidden)) return;
      if (typeof Solar !== 'undefined' && Solar.isOpen && Solar.isOpen()) return;
      e.preventDefault(); this.close();
    });
    return el;
  },

  async open() {
    if (typeof window.switchWorkspace === 'function' && (window.activeWorkspace !== 'solar' || typeof PlanMarkup === 'undefined' || PlanMarkup.context !== 'plan' || document.getElementById('plan-main')?.offsetParent == null)) window.switchWorkspace('solar');   // the report sits on the Solar PV tab
    if (typeof PlanMarkup !== 'undefined' && PlanMarkup.mode !== 'solar') PlanMarkup.setMode('solar');
    if (typeof RoofEditor !== 'undefined' && RoofEditor.on) RoofEditor.close();
    const el = this._mount(); if (!el) return;
    this.on = true; el.hidden = false;
    document.getElementById('plan-main').classList.add('sr-on');
    this.render();
    if (typeof SolarBar !== 'undefined') SolarBar.render();
    try { await Solar._locations(); } catch (e) { /* the report still shows; running needs the locations */ }
    const h = el.querySelector('h1'); if (h) { h.tabIndex = -1; h.focus({ preventScroll: true }); }
  },
  close() {
    if (!this.on) return;
    this.on = false;
    const el = this.el(); if (el) el.hidden = true;
    const main = document.getElementById('plan-main'); if (main) main.classList.remove('sr-on');
    if (typeof PlanEngine !== 'undefined' && PlanEngine.resize) setTimeout(() => PlanEngine.resize(), 0);
    if (typeof SolarBar !== 'undefined') SolarBar.render();
  },

  // ── Formatting ──
  // A value from the saved results (they travel with shared projects): a number as it is, anything else escaped.
  _v(x) { return x == null || x === '' ? '–' : isFinite(+x) ? String(+x) : escHtml(String(x)); },
  _n(v, d = 0) { return v == null || !isFinite(+v) ? '–' : (+v).toLocaleString(undefined, { minimumFractionDigits: d, maximumFractionDigits: d }); },
  when(t) {
    if (!t) return '';
    const d = new Date(t), now = new Date(), hm = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    return d.toDateString() === now.toDateString() ? 'today ' + hm : d.toLocaleDateString() + ' ' + hm;
  },
  // The plan roof an engine array belongs to ('Roof' or 'Roof · North plane').
  roofOf(name) {
    if (typeof PlanSolar === 'undefined' || !name) return null;
    const rs = PlanSolar.roofs();
    return rs.find(r => r.name === name) || rs.filter(r => name.startsWith(r.name + ' · ')).sort((a, b) => b.name.length - a.name.length)[0] || null;
  },

  // ── Drawing ──
  render() {
    if (!this.on) return;
    const el = this.el(); if (!el) return;
    const top = el.scrollTop;
    el.innerHTML = `<nav class="sr-nav" aria-label="Report sections">${this._nav()}</nav><div class="sr-main">${this._body()}</div>`;
    el.scrollTop = top;
  },
  _nav() {
    const res = Solar._res, str = Solar._str, prot = Solar._prot;
    const mark = (n, ok) => n == null ? '' : `<span class="${ok ? 'sr-ok' : 'sr-bad'}">${n} ${ok ? '✓' : '✕'}</span>`;
    const sf = str ? str.items.filter(i => i.status === 'fail').length : null, pf = prot ? prot.items.filter(i => !i.ok).length : null;
    const items = [['sum', 'Summary'], ['roofs', 'Roofs and planes'], ['energy', 'Energy by month'], ['loss', 'Losses'],
      ['str', 'Strings', str ? (sf ? mark(sf, false) : mark(str.items.length, true)) : ''], ['prot', 'Protection', prot ? (pf ? mark(pf, false) : mark(prot.items.length, true)) : ''],
      ['shade', 'Shading'], ['life', '25 years']];
    return `<div class="sr-navlab">On this report</div>${res ? items.map(([k, l, m]) => `<button type="button" class="sr-navi" data-sr-go="${k}"><span>${l}</span>${m || ''}</button>`).join('') : '<div class="sr-navnote">The sections appear once the design is calculated.</div>'}
      <div class="sr-navsep"></div><button type="button" class="sr-navi" data-sr-act="settings"><span>Design settings…</span></button>`;
  },
  _btn(act, label, primary, extra = '') {
    return `<button type="button" class="sr-btn${primary ? ' sr-primary' : ''}" data-sr-act="${act}"${this._busy ? ' disabled' : ''}${extra}>${label}</button>`;
  },
  _body() {
    const res = Solar._res, ri = Solar.runInfo(), why = Solar.staleReasons(), c = Solar.cfg();
    const name = (typeof AppState !== 'undefined' && AppState.projectName) || 'Untitled project';
    const inp = (ri && ri.inputs) || {};
    let chip;
    if (!res) chip = '<span class="sr-chip">Not calculated</span>';
    else if (why && why.length) chip = `<span class="sr-chip sr-chip-old">Out of date · calculated ${escHtml(this.when(ri.at))}</span>`;
    else chip = `<span class="sr-chip sr-chip-ok">✓ Up to date${ri && ri.at ? ' · calculated ' + escHtml(this.when(ri.at)) : ''}</span>`;
    const sub = res ? [inp.location, res.irradiance_source, inp.module ? res.modules + ' × ' + inp.module : '', inp.inverter].filter(Boolean).map(escHtml).join(' · ') : '';
    let h = `<header class="sr-head"><div class="sr-titles"><div class="sr-kicker">Solar PV design report</div><h1>${escHtml(name)}</h1>${sub ? `<div class="sr-sub">${sub}</div>` : ''}</div>
      <div class="sr-acts"><div class="sr-row">${chip}<button type="button" class="sr-btn sr-back" data-sr-act="close" title="Back to the plan (Esc)">Back to the plan</button></div><div class="sr-row">${this._busy ? '<span class="sr-working" role="status">Working…</span>' : ''}${res ? this._btn('recalc', 'Recalculate', !!(why && why.length)) + this._btn('pdf', 'Export PDF', !(why && why.length)) : ''}</div></div></header>`;
    if (this._err) h += `<div class="sr-err" role="alert">${escHtml(this._err)}</div>`;
    if (!res) return h + this._empty(c);
    if (why && why.length) {
      const list = why.slice(0, 5).join(', ') + (why.length > 5 ? ` and ${why.length - 5} more` : '');
      h += `<div class="sr-stale" role="status"><div><b>Out of date</b><span>Since it was calculated: ${escHtml(list)}.</span></div>${this._btn('recalc', 'Recalculate', true)}</div>`;
    }
    return h + `<div class="sr-body${why && why.length ? ' sr-old' : ''}">${this._summary(res, c)}<div class="sr-grid2">${this._roofs(res)}${this._energy(res)}</div>
      <div class="sr-grid3">${this._losses(res)}${this._strings()}${this._protection()}</div><div class="sr-grid2">${this._shading(res, c)}${this._life(res)}</div>
      ${res.model_note ? `<div class="sr-note sr-warn" role="status">${escHtml(res.model_note)}</div>` : ''}
      ${res.data_note ? `<div class="sr-note">${escHtml(res.data_note)}</div>` : ''}</div>`;
  },
  // Nothing calculated yet: what is set already, and the way to calculate.
  _empty(c) {
    const li = (ok, t) => `<li class="${ok ? 'sr-ok' : 'sr-todo'}">${ok ? '✓' : '•'} ${t}</li>`;
    const items = [];
    if (c.roofShape === 'plan' && typeof PlanSolar !== 'undefined') {
      const rs = PlanSolar.roofs().filter(r => r.points && r.points.length >= 3 && !r.keepout), inUse = rs.filter(r => r.use !== false);
      const tot = typeof PlanSolarArray !== 'undefined' ? PlanSolarArray.totals() : { n: 0 };
      items.push(li(inUse.length > 0, rs.length ? `${rs.length} roof${rs.length > 1 ? 's' : ''} drawn, ${inUse.length} in the calculation${tot.n ? ', ' + tot.n + ' panels placed' : ''}` : 'No roofs yet: draw them in 2D'));
    }
    items.push(li(true, `Module ${escHtml(Solar.panel(c).name)}, inverter ${escHtml(Solar.inverter(c).name)}`));
    const raw = Solar._raw() || {};
    items.push(li(raw.location !== undefined, raw.location !== undefined ? 'Location ' + escHtml(c.location) : `Location: ${escHtml(c.location)} (the default). Check it in Design settings`));
    return `<section class="sr-card sr-empty"><h2>No design to report yet</h2><p>The report fills in once the system is sized. Set so far:</p><ul>${items.join('')}</ul>
      <div class="sr-row">${this._btn('recalc', 'Calculate', true)}${this._btn('settings', 'Design settings')}</div></section>`;
  },
  _tile(l, v, s) { return `<div class="sr-tile"><div class="sr-tl">${l}</div><div class="sr-tv">${v}</div>${s ? `<div class="sr-ts">${s}</div>` : ''}</div>`; },
  DAYS: [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31],
  // Average AC energy per day: the year / 365 (the engine's typical year), and the best and worst month per day (that month's kWh / its days).
  daily(r) {
    const yr = +r.annual_kwh;
    if (!(yr > 0)) return null;
    const m = (r.months || []).map(x => +(x && x.kwh) || 0), out = { avg: yr / 365 };
    if (m.length === 12) {
      const d = m.map((k, i) => k / this.DAYS[i]);
      const hi = d.indexOf(Math.max(...d)), lo = d.indexOf(Math.min(...d));
      out.best = { month: hi, kwh: d[hi] }; out.worst = { month: lo, kwh: d[lo] };
    }
    return out;
  },
  _summary(r, c) {
    const day = this.daily(r), mo = i => this.MONTHS[i].slice(0, 3);
    const lim = { roof: 'what the roof holds', load: 'the load target', target: 'the kWp target' }[r.limited_by];
    const laid = r.arrays && r.arrays.length && r.arrays.every(a => a.laid_out);
    return `<section id="sr-sum" class="sr-tiles" aria-label="Summary">
      ${this._tile('Array', this._n(r.kwp, 1) + ' kWp', r.mode === 'kwp' && r.target_kwp ? 'target ' + this._n(r.target_kwp, 1) + ' kWp' : 'fill the roof')}
      ${this._tile('Panels', this._n(r.modules), laid ? 'as laid out' : r.modules_roof != null ? 'the roof holds ' + this._n(r.modules_roof) : '')}
      ${this._tile('Annual yield', this._n(r.annual_kwh / 1000, 1) + ' MWh', 'year 1')}
      ${day ? this._tile('Average per day', this._n(day.avg) + ' kWh', day.best ? `best ${mo(day.best.month)} ${this._n(day.best.kwh)} kWh<br>worst ${mo(day.worst.month)} ${this._n(day.worst.kwh)} kWh` : 'over the year') : ''}
      ${this._tile('Specific yield', this._n(r.specific_yield_kwh_kwp), 'kWh/kWp')}
      ${this._tile('Performance ratio', this._v(r.performance_ratio), r.dc_ac_ratio ? 'DC/AC ' + this._v(r.dc_ac_ratio) : '')}
      ${this._tile('Load covered', r.load_share_pct != null ? this._v(r.load_share_pct) + ' %' : '–', +c.annualKwh ? 'of ' + this._n(c.annualKwh / 1000, 1) + ' MWh' : 'no consumption given')}
    </section>${lim ? `<div class="sr-lim">Size set by ${lim}${r.mode === 'kwp' && r.limited_by === 'roof' && r.modules_target > r.modules ? ': the roofs hold ' + this._n(r.kwp, 1) + ' kWp of the ' + this._n(r.target_kwp, 1) + ' kWp target' : ''}.</div>` : ''}`;
  },
  _roofs(r) {
    const rows = r.arrays && r.arrays.length ? r.arrays : [{ name: 'Array', modules: r.modules, kwp: r.kwp, tilt_deg: r.tilt_deg, azimuth_deg: r.azimuth_deg, annual_kwh: r.annual_kwh }];
    const comp = (az) => typeof PlanSolar !== 'undefined' && PlanSolar.compass && az != null ? ' ' + PlanSolar.compass(+az) : '';
    const tr = rows.map(a => {
      const rf = this.roofOf(a.name);
      const nm = rf ? `<button type="button" class="sr-link" data-sr-roof="${escHtml(rf.id)}" title="Show ${escHtml(rf.name)} on the plan">${escHtml(a.name)}</button>` : escHtml(a.name || 'Roof');
      const trk = a.mount === 'tracker';
      return `<tr><td>${nm}</td><td>${this._n(a.modules)}</td><td>${this._n(a.kwp, 2)}</td><td>${trk ? 'tracker' : this._n(a.tilt_deg) + '°'}</td><td>${trk ? 'east–west' : this._n(a.azimuth_deg) + '°' + comp(a.azimuth_deg)}</td><td>${this._n(a.annual_kwh)}</td></tr>`;
    }).join('');
    const mounts = rows.filter(a => a.mount).map(a => `${escHtml(a.name)}: ${a.mount === 'tracker' ? 'single-axis tracker' : 'fixed ground mount'}${a.bifacial_gain_pct != null ? ', bifacial gain ' + this._n(a.bifacial_gain_pct, 1) + ' %' : ''}${a.row_shading_loss_pct != null ? ', row-to-row shading ' + this._n(a.row_shading_loss_pct, 1) + ' %' : ''}.`);
    return `<section id="sr-roofs" class="sr-card"><h2>Roofs and planes</h2><div class="sr-scroll"><table class="sr-table"><thead><tr><th>Roof / plane</th><th>Panels</th><th>kWp</th><th>Tilt</th><th>Faces</th><th>kWh/yr</th></tr></thead><tbody>${tr}</tbody></table></div>
      ${mounts.length ? '<div class="sr-note">' + mounts.join(' ') + '</div>' : ''}${r.arrays ? '<div class="sr-note">A click on a roof shows it on the plan.</div>' : ''}</section>`;
  },
  _bars(vals, names, cls, unit) {
    const mx = Math.max(...vals, 1e-9);
    return vals.map((v, i) => `<div class="sr-bar" title="${escHtml(names[i])}: ${this._n(v, unit === '%' ? 1 : 0)} ${escHtml(unit)}"><div class="${escHtml(cls)}" style="height:${Math.max(2, Math.round(100 * v / mx))}%"></div><span>${names[i].slice(0, 1)}</span></div>`).join('');
  },
  MONTHS: ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'],
  _energy(r) {
    const m = (r.months || []).map(x => +x.kwh || 0); if (!m.length) return '';
    const hi = m.indexOf(Math.max(...m)), lo = m.indexOf(Math.min(...m));
    return `<section id="sr-energy" class="sr-card"><h2>Energy by month <small>kWh, AC</small></h2>
      <div class="sr-bars" role="img" aria-label="Monthly AC energy: highest in ${escHtml(this.MONTHS[hi])} (${this._n(m[hi])} kWh), lowest in ${escHtml(this.MONTHS[lo])} (${this._n(m[lo])} kWh)">${this._bars(m, this.MONTHS, 'sr-fill', 'kWh')}</div>
      <div class="sr-note">Point at a bar for its kWh.</div></section>`;
  },
  _losses(r) {
    const sh = Solar._shade, row = (l, v) => `<div class="sr-kv"><span>${l}</span><b>${v}</b></div>`;
    return `<section id="sr-loss" class="sr-card"><h2>Losses</h2>
      ${r.clipping_loss_pct != null ? row('Inverter clipping', this._v(r.clipping_loss_pct) + ' %') : ''}
      ${r.shading_loss_pct != null ? row('Shading, obstruction', this._v(r.shading_loss_pct) + ' %') : ''}
      ${sh ? row('Shading, 3D roofs', this._v(sh.loss_pct) + ' %') : ''}
      ${row('Temperature, incidence', String(r.model || '').startsWith('hourly') ? 'hour by hour' : 'by month')}
      ${row('Performance ratio', this._v(r.performance_ratio))}</section>`;
  },
  _check(status, text) {
    const m = { pass: ['PASS', 'sr-ok'], ok: ['OK', 'sr-ok'], fail: ['FAIL', 'sr-bad'], warn: ['WARN', 'sr-warnt'], info: ['INFO', ''] }[status] || ['INFO', ''];
    return `<div class="sr-chk"><span class="sr-tag ${escHtml(m[1])}">${m[0]}</span><span>${escHtml(text)}</span></div>`;
  },
  _strings() {
    const s = Solar._str, c = Solar.cfg();
    if (!s) return `<section id="sr-str" class="sr-card"><h2>Strings</h2><p class="sr-note">Not checked yet. This puts the array on the single line (or updates it there) and runs the IEC 62548 string checks.</p>${this._btn('strings', 'Place on the single line and check strings')}</section>`;
    const fails = s.items.filter(i => i.status === 'fail').length;
    return `<section id="sr-str" class="sr-card"><h2>Strings <span class="${fails ? 'sr-bad' : 'sr-ok'}">${fails ? fails + ' fail' : s.items.length + ' pass'}</span></h2>
      <div>${this._v(s.strings)} string${+s.strings === 1 ? '' : 's'} × ${escHtml(c.perString)} panels on ${escHtml(s.name)}${s.left ? `; <b>${this._v(s.left)} panel${+s.left === 1 ? '' : 's'} left over</b>` : ''}</div>
      ${s.items.map(i => this._check(i.status, i.message)).join('')}</section>`;
  },
  _protection() {
    const p = Solar._prot;
    if (!p) return `<section id="sr-prot" class="sr-card"><h2>Protection</h2><p class="sr-note">String fuses, DC isolator and DC cable are not sized yet.</p>${Solar._str ? this._btn('protect', 'Size protection') : '<p class="sr-note">Check the strings first.</p>'}</section>`;
    const fails = p.items.filter(i => !i.ok).length;
    return `<section id="sr-prot" class="sr-card"><h2>Protection <span class="${fails ? 'sr-bad' : 'sr-ok'}">${fails ? fails + ' fail' + (fails > 1 ? '' : 's') : 'all OK'}</span></h2>
      ${p.items.map(i => this._check(i.ok ? 'ok' : 'fail', i.label)).join('')}${p.export_note ? `<div class="sr-note">${escHtml(p.export_note)}</div>` : ''}
      ${fails ? `<button type="button" class="sr-btn" data-sr-act="settings" data-sr-tab="protect">Change in Design settings › Protection</button>` : ''}</section>`;
  },
  _shading(r, c) {
    const sh = Solar._shade;
    if (!sh) {
      const can = r.arrays && c.roofShape === 'plan';
      return `<section id="sr-shade" class="sr-card"><h2>Shading</h2>${r.shading_loss_pct != null ? `<div>Obstruction above the array: <b>${this._v(r.shading_loss_pct)} %</b> of the yield.</div>` : ''}
        <p class="sr-note">${can ? 'The annual shading from the 3D roofs, objects and racks has not been run.' : 'The annual shading run needs roofs drawn on the plan.'}</p>${can ? this._btn('shade', 'Run annual shading') : ''}</section>`;
    }
    const worst = (sh.strings || []).slice().sort((a, b) => b.loss_pct - a.loss_pct)[0];
    const m = (sh.months || []).map(x => +x.loss_pct || 0);
    return `<section id="sr-shade" class="sr-card"><h2>Shading</h2>
      <div>Annual loss <b>${this._v(sh.loss_pct)} %</b> (${this._n(sh.unshaded_kwh)} → ${this._n(sh.shaded_kwh)} kWh).${worst ? ` Worst string: ${escHtml(worst.array || '')} · ${this._v(worst.string)}, ${this._v(worst.loss_pct)} %.` : ''}</div>
      ${m.length ? `<div class="sr-bars sr-bars-s" role="img" aria-label="Shading loss by month, highest in ${this.MONTHS[m.indexOf(Math.max(...m))]}">${this._bars(m, this.MONTHS, 'sr-fill2', '%')}</div>` : ''}
      <div class="sr-note">${escHtml(sh.note || '')} ${escHtml(sh.attribution || '')}</div></section>`;
  },
  _life(r) {
    const life = r.lifetime; if (!life || life.length < 25) return '';
    return `<section id="sr-life" class="sr-card"><h2>25 years <small>MWh a year after degradation</small></h2><div class="sr-life">${[1, 5, 10, 20, 25].map(y => `<div><span>${y === 1 ? 'Year 1' : y}</span><b>${this._n(life[y - 1].kwh / 1000, 1)}</b></div>`).join('')}</div></section>`;
  },

  // ── Actions ──
  _click(e) {
    const go = e.target.closest('[data-sr-go]');
    if (go) { const t = document.getElementById('sr-' + go.dataset.srGo); if (t) t.scrollIntoView({ behavior: 'smooth', block: 'start' }); return; }
    const rf = e.target.closest('[data-sr-roof]');
    if (rf) { const id = rf.dataset.srRoof; SolarBar.view('2d'); PlanSolar.selectRoofs([id]); return; }
    const a = e.target.closest('[data-sr-act]'); if (!a || this._busy) return;
    const k = a.dataset.srAct;
    if (k === 'close') { this.close(); return; }
    if (k === 'settings') { Solar.open(a.dataset.srTab || undefined); return; }
    this._run(k);
  },
  async _run(k) {
    if (k === 'pdf') {
      const why = Solar.staleReasons();
      if (why && why.length) {
        const ok = typeof UI !== 'undefined' && UI.confirm ? await UI.confirm(`The design changed since it was calculated (${why.slice(0, 3).join(', ')}${why.length > 3 ? '…' : ''}). Export the figures calculated ${this.when(Solar.runInfo().at)} anyway? Recalculate first to export the current design.`, { title: 'Out of date', okText: 'Export anyway' }) : window.confirm('The design changed since it was calculated. Export anyway?');
        if (!ok) return;
      }
    }
    this._busy = true; this._err = null; this.render();
    try {
      await Solar._locations();
      if (k === 'recalc') await Solar.recalculate();
      else if (k === 'strings') await Solar.runStrings();
      else if (k === 'protect') await Solar.runProtection();
      else if (k === 'shade') await Solar.runShading();
      else if (k === 'pdf') await Solar.exportReport();
    } catch (e) { this._err = String(e && e.message || e); }
    finally { this._busy = false; }
    Solar.render();
    this.render();
  },
};

if (typeof module !== 'undefined' && module.exports) module.exports = SolarReport;
