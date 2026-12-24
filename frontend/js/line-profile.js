/* Line profile: an overhead feeder on its ground profile, with the sag and the
 * clearance of every span. Opened from the feeder's properties; the data live on
 * the feeder (`props.line_profile`: ground, poles, zones, objects, place).
 *
 * No physics here: POST /analysis/line-profile (analysis/line_profile.py) does
 * the catenaries, tensions and clearances. This file reads the survey text,
 * edits the poles and crossings and draws the result. The editor works on a
 * copy; nothing reaches the project until Save. */
const LineProfile = {
  _comp: null, _w: null, _base: '', _res: null, _err: '', _seq: 0, _timer: null, zoom: 1,

  // ── Survey text → [[distance, level], …] ────────────────────────────
  // Two columns: distance, level. Three: X, Y, level of points in order along
  // the line (a first column counting 1, 2, 3… is a point number). More: the
  // first number is the point number. Comma, semicolon, tab or space; decimal
  // commas are read unless the comma is the separator.
  parseGround(text) {
    const lines = String(text || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    const cells = (s) => {
      const parts = s.includes('\t') ? s.split('\t') : s.includes(';') ? s.split(';')
        : (/,\s/.test(s) || !/\s/.test(s)) ? s.split(',') : s.split(/\s+/);
      const commaSep = !s.includes('\t') && !s.includes(';') && (/,\s/.test(s) || !/\s/.test(s));
      return parts.map(t => { t = t.trim().replace(/^"|"$/g, ''); if (!commaSep) t = t.replace(',', '.'); return /^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(t) ? Number(t) : null; });
    };
    let rows = lines.map((s, i) => ({ line: i + 1, v: cells(s).filter(x => x !== null) }));
    if (rows.length && rows[0].v.length < 2) rows = rows.slice(1);          // heading
    if (rows.length < 2) return { error: 'Give at least two points, one on each line: distance, level.' };
    const n = Math.min(...rows.map(r => r.v.length)), bad = rows.find(r => r.v.length < 2);
    if (bad) return { error: `Line ${bad.line}: a distance and a level are needed.` };
    const uneven = rows.find(r => r.v.length !== rows[0].v.length);
    if (uneven) return { error: `Line ${uneven.line} has ${uneven.v.length} numbers; the first point has ${rows[0].v.length}.` };
    const counts = rows.every((r, i) => r.v[0] === rows[0].v[0] + i) && Number.isInteger(rows[0].v[0]);
    let pts, kind, route;
    if (n === 2 || (n === 3 && counts)) {
      kind = 'distance, level';
      pts = rows.map(r => r.v.slice(-2));
      if (n === 2) pts = rows.map(r => [r.v[0], r.v[1]]);
      const back = pts.findIndex((p, i) => i && p[0] <= pts[i - 1][0]);
      if (back > 0) return { error: `Line ${rows[back].line}: the distance must be more than that of the point before it.` };
    } else {
      kind = 'X, Y, level';
      const q = rows.map(r => (n === 3 ? r.v : r.v.slice(1, 4)));
      if (q.every(p => Math.abs(p[0]) <= 180 && Math.abs(p[1]) <= 180) && Math.hypot(q[q.length - 1][0] - q[0][0], q[q.length - 1][1] - q[0][1]) < 2) {
        return { error: 'These look like degrees. Give X and Y in metres (for example the Lo system).' };
      }
      let d = 0;
      pts = []; route = [];
      q.forEach((p, i) => {
        const step = i ? Math.hypot(p[0] - q[i - 1][0], p[1] - q[i - 1][1]) : 0;
        d += step;
        if (!i || step > 0.001) { const at = Math.round(d * 1000) / 1000; pts.push([at, p[2]]); route.push([at, Math.round((p[0] - q[0][0]) * 1000) / 1000, Math.round((p[1] - q[0][1]) * 1000) / 1000]); }
      });
      if (pts.length < 2) return { error: 'All the points are at the same place.' };
    }
    return route ? { points: pts, kind, route } : { points: pts, kind };
  },

  groundText(pts) { return (pts || []).map(p => `${p[0]}\t${p[1]}`).join('\n'); },

  // Poles at an even spacing no longer than `span`, dead ends at both ends.
  spacePoles(pts, span, h) {
    const a = pts[0][0], b = pts[pts.length - 1][0], n = Math.max(1, Math.ceil((b - a) / span - 1e-9));
    return Array.from({ length: n + 1 }, (_, i) => ({ d: Math.round((a + (b - a) * i / n) * 100) / 100, h, strain: i === 0 || i === n }));
  },

  levelAt(g, d) {
    const i = Math.min(Math.max(g.findIndex(p => p[0] >= d), 1), g.length - 1), a = g[i - 1], b = g[i];
    return a[1] + (b[1] - a[1]) * (d - a[0]) / (b[0] - a[0]);
  },

  // Working poles in line order, with their index in the working list and their class.
  ordered(poles) {
    const o = poles.map((p, i) => ({ i, p })).filter(x => x.p.d !== '' && x.p.d != null && Number.isFinite(Number(x.p.d))).sort((a, b) => a.p.d - b.p.d);
    return o.map((x, k) => ({ ...x, name: String(x.p.name || k + 1), kind: k === 0 || k === o.length - 1 ? 'end' : x.p.strain ? 'str' : 'int' }));
  },

  // Where a pole may go: inside the ground, at least 1 m from its neighbours.
  limitMove(g, list, k, d) {
    const lo = k > 0 ? Number(list[k - 1].p.d) + 1 : g[0][0], hi = k < list.length - 1 ? Number(list[k + 1].p.d) - 1 : g[g.length - 1][0];
    return Math.min(Math.max(d, lo), Math.max(lo, hi));
  },

  // Poles drawn almost on top of each other: the way the pointer goes says which one is meant.
  pickNear(list, k, reach, dir) {
    const near = list.map((x, i) => i).filter(i => Math.abs(list[i].p.d - list[k].p.d) <= reach);
    return dir < 0 ? near[0] : near[near.length - 1];
  },

  // ── Drawing ─────────────────────────────────────────────────────────
  niceStep(range, n) {
    const raw = range / n, p = Math.pow(10, Math.floor(Math.log10(raw)));
    return [1, 2, 5, 10].map(k => k * p).find(s => s >= raw) || 10 * p;
  },

  // `list` = ordered working poles (drawn with handles); `zr` = fixed level range, so the scale holds still in a drag.
  frame(ground, list, objects, width, height, zr) {
    const zs = ground.map(p => p[1]).concat(list.map(x => this.levelAt(ground, x.p.d) + (Number(x.p.h) || 0)), (objects || []).map(o => o.top));
    let z0 = Math.min(...zs), z1 = Math.max(...zs);
    const pad = Math.max(1, (z1 - z0) * 0.08);
    return { L: 48, R: 14, T: 22, B: 30, width, height, x0: ground[0][0], x1: ground[ground.length - 1][0], z0: zr ? zr[0] : z0 - pad, z1: zr ? zr[1] : z1 + pad };
  },

  svg(ground, r, objects, width, height, list, zr) {
    if (!ground || ground.length < 2) return '';
    const own = list || (r ? r.poles.map((p, i) => ({ i, p, name: p.name, kind: p.strain ? 'str' : 'int' })) : []);
    const { L, R, T, B, x0, x1, z0, z1 } = this.frame(ground, own, objects, width, height, zr), N = (v) => v.toFixed(1);
    const X = (d) => L + (d - x0) / (x1 - x0) * (width - L - R), Y = (z) => height - B - (z - z0) / (z1 - z0) * (height - T - B);
    const path = (pts) => pts.map((p, i) => `${i ? 'L' : 'M'}${N(X(p[0]))} ${N(Y(p[1]))}`).join('');
    let s = '';
    const dz = this.niceStep(z1 - z0, 6), dx = this.niceStep(x1 - x0, Math.max(4, width / 110));
    for (let z = Math.ceil(z0 / dz) * dz; z <= z1; z += dz) s += `<line class="lp-grid" x1="${L}" x2="${width - R}" y1="${N(Y(z))}" y2="${N(Y(z))}"/><text class="lp-ax" x="${L - 6}" y="${N(Y(z) + 4)}" text-anchor="end">${+z.toFixed(2)}</text>`;
    for (let d = Math.ceil(x0 / dx) * dx; d <= x1 + 1e-6; d += dx) s += `<text class="lp-ax" x="${N(X(d))}" y="${height - 10}" text-anchor="middle">${+d.toFixed(1)}</text>`;
    s += `<path class="lp-ground" d="${path(ground)}L${N(X(x1))} ${height - B}L${N(X(x0))} ${height - B}Z"/>`;
    if (r) {
      if (r.clearance_line.length) s += `<path class="lp-need" d="${path(r.clearance_line)}"/>`;
      s += `<path class="lp-ref" d="${path(r.curve_ref)}"/>`;
      for (const sp of r.spans) {
        const pts = r.curve_hot.filter(p => p[0] >= sp.d0 - 1e-6 && p[0] <= sp.d0 + sp.span_m + 1e-6);
        s += `<path class="${sp.ok === false ? 'lp-hot lp-bad' : 'lp-hot'}" d="${path(pts)}"><title>${escHtml(`${sp.from} to ${sp.to}: ${sp.clearance_m.toFixed(2)} m clearance`)}</title></path>`;
        if (sp.ok === false && sp.clearance_m < (sp.required_m || 0)) {
          const y = r.curve_hot.reduce((b, p) => (Math.abs(p[0] - sp.clearance_at_m) < Math.abs(b[0] - sp.clearance_at_m) ? p : b))[1];
          s += `<line class="lp-mark" x1="${N(X(sp.clearance_at_m))}" x2="${N(X(sp.clearance_at_m))}" y1="${N(Y(y))}" y2="${N(Y(y - sp.clearance_m))}"/><text class="lp-badtxt" x="${N(X(sp.clearance_at_m) + 5)}" y="${N(Y(y - sp.clearance_m / 2))}">${sp.clearance_m.toFixed(1)} m</text>`;
        }
      }
    }
    own.forEach((q, k) => {
      const g0 = this.levelAt(ground, q.p.d), x = N(X(q.p.d)), top = N(Y(g0 + (Number(q.p.h) || 0))), cls = q.kind === 'int' ? 'lp-pole' : 'lp-pole lp-strain';
      s += `<line class="${escHtml(cls)}" x1="${x}" x2="${x}" y1="${N(Y(g0))}" y2="${top}"/><text class="lp-name" x="${x}" y="${N(Y(g0 + (Number(q.p.h) || 0)) - 10)}" text-anchor="middle">${escHtml(q.name)}${Number(q.p.angle) > 0 ? ` (${+Number(q.p.angle).toFixed(1)}°)` : ''}</text>`;
      if (!list) return;
      s += `<line class="lp-grab" data-grab="d" data-n="${k}" x1="${x}" x2="${x}" y1="${N(Y(g0))}" y2="${top}"/><circle class="lp-top" data-grab="h" data-n="${k}" cx="${x}" cy="${top}" r="5" tabindex="0" role="button" aria-label="${escHtml(`Pole ${q.name}: arrow keys move it and change its height`)}"/>`;
    });
    for (const o of objects || []) s += `<path class="lp-obj" d="M${N(X(o.d) - 5)} ${N(Y(o.top) - 5)}l10 10m0 -10l-10 10"><title>${escHtml(o.name)}</title></path>`;
    return `<svg viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" class="lp-svg" role="img" aria-label="Line profile: ground, poles and conductor">${s}</svg>`;
  },

  // ── Dialog ──────────────────────────────────────────────────────────
  PLACES: [['rural', 'Ground'], ['road', 'Road or railway']],
  STRETCHES: [['road', 'Road or railway'], ['nopole', 'No pole here']],
  KINDS: [['line', 'Power or telecom line'], ['building', 'Building or trees'], ['', 'Other']],
  INPUTS: [['voltage_kv', 'Voltage (kV)', 22], ['sag_c_m', 'Stringing C value (m)', 1425], ['sag_ref_c', 'Stringing temperature (°C)', 15], ['rating_conductor_c', 'Maximum conductor temperature (°C)', 75]],

  _state() { return JSON.stringify(this._w); },
  _num(v) { const n = parseFloat(String(v).replace(',', '.')); return Number.isFinite(n) ? n : null; },

  open(comp) {
    if (!comp) return;
    const old = document.getElementById('line-profile-modal');
    if (old) { Line3D.close(); old.remove(); }
    this._comp = comp; this._structs = null; this._one = ''; this._drag = null; this._before = '';
    const p = comp.props.line_profile && typeof comp.props.line_profile === 'object' ? JSON.parse(JSON.stringify(comp.props.line_profile)) : {};
    this._w = { route: p.route || null, text: this.groundText(p.ground), poles: p.poles || [], zones: [...(p.zones || []).filter(z => z.place === 'road'), ...(p.no_poles || []).map(z => ({ from: z.from, to: z.to, place: 'nopole' }))], auto: Object.assign({ min: 50, max: '', drop: '', h: 9 }, p.auto), objects: p.objects || [], place: p.place === 'road' ? 'road' : 'rural', damped: !!p.damped, creep_c: p.creep_c ?? '', limits: Object.assign({}, p.limits), inputs: {} };
    for (const [k, , d] of this.INPUTS) this._w.inputs[k] = comp.props[k] ?? d;
    this._base = this._state(); this._res = null; this._err = ''; this.zoom = 1;
    const el = document.createElement('div');
    el.className = 'modal'; el.id = 'line-profile-modal';
    const opts = (sel) => this.PLACES.map(([v, l]) => `<option value="${v}"${sel === v ? ' selected' : ''}>${l}</option>`).join('');
    el.innerHTML = `<div class="modal-content lp-modal" role="dialog" aria-modal="true" aria-labelledby="lp-title" tabindex="-1">
      <div class="modal-header"><h3 id="lp-title">Line profile</h3><button class="modal-close" type="button" id="lp-x" aria-label="Close">&times;</button></div>
      <div class="modal-body lp-body"><div class="lp-side">
        <details open><summary>Conductor and rule</summary><div class="lg-form">
          ${this.INPUTS.map(([k, l]) => `<label>${l}<input type="number" step="any" data-in="${k}" value="${escHtml(String(this._w.inputs[k]))}"></label>`).join('')}
          <label>Ground along the line<select id="lp-place">${opts(this._w.place)}</select></label>
          <label>Vibration dampers fitted<input type="checkbox" id="lp-damped"${this._w.damped ? ' checked' : ''}></label>
          <label>Creep allowance for stringing (°C)<input type="number" id="lp-creep" min="0" max="60" step="1" placeholder="automatic" value="${escHtml(String(this._w.creep_c))}"></label></div></details>
        <details open><summary>Ground</summary>
          <p class="lg-help">One point on each line, in order along the line: distance and level, or X, Y and level, in metres. Paste from Excel, import a CSV file, or draw the line on a survey: a drawing with contours (DXF) or a point list (CSV).</p>
          <textarea id="lp-ground" rows="6" spellcheck="false" aria-label="Ground points" placeholder="0&#9;102.5&#10;25&#9;103.1">${escHtml(this._w.text)}</textarea>
          <div class="lg-btns"><button type="button" class="btn-small" id="lp-import">Import CSV…</button><input type="file" id="lp-file" accept=".csv,.txt" hidden><button type="button" class="btn-small" id="lp-dxf">From survey…</button><input type="file" id="lp-dxffile" accept=".dxf,.csv,.txt" hidden></div>
          <div id="lp-ginfo" class="prop-ampacity-summary"></div></details>
        <details open><summary>Poles</summary>
          <div class="lp-even"><label>Span up to (m)<input type="number" id="lp-span" min="5" step="5" value="100"></label><label>Attachment (m)<input type="number" id="lp-h" min="1" step="0.1" value="9"></label><button type="button" class="btn-small" id="lp-space">Space evenly</button></div>
          <table class="lg-edit-table"><thead><tr><th>Name</th><th>At (m)</th><th>Attach (m)</th><th>Angle (°)</th><th>Strain</th><th></th></tr></thead><tbody id="lp-poles"></tbody></table>
          <p class="lg-help">Or drag a pole on the drawing: the pole itself moves along the line, the circle on top changes the attachment height. Angle is the change of direction of the line at the pole.</p>
          <div class="lg-btns"><button type="button" class="btn-small" id="lp-addp">Add pole</button></div></details>
        <details><summary>Place poles automatically</summary><div id="lp-auto"></div></details>
        <details open><summary>Structures</summary>
          <div id="lp-structs"></div></details>
        <details><summary>Roads and stretches without poles</summary><table class="lg-edit-table"><thead><tr><th>From (m)</th><th>To (m)</th><th>Type</th><th></th></tr></thead><tbody id="lp-zones"></tbody></table>
          <div class="lg-btns"><button type="button" class="btn-small" id="lp-addz">Add stretch</button></div></details>
        <details><summary>Objects crossed</summary><table class="lg-edit-table"><thead><tr><th>Name</th><th>Type</th><th>At (m)</th><th>Top (m)</th><th>Clear (m)</th><th></th></tr></thead><tbody id="lp-objects"></tbody></table>
          <p class="lg-help">Top is the height above ground. Leave Clear blank to use SANS 10280-1 for the type. Owners such as Telkom or Transnet can ask for more.</p>
          <div class="lg-btns"><button type="button" class="btn-small" id="lp-addo">Add object</button></div></details>
      </div><div class="lp-main">
        <div class="lp-zoom"><button type="button" class="btn-small" id="lp-3dbtn" aria-pressed="false">3D view</button><label id="lp-zoomlab">Zoom <input type="range" id="lp-zoom" min="1" max="10" step="0.5" value="1"></label><span class="lp-key"><i class="k-hot"></i>Hottest <i class="k-ref"></i>Stringing <i class="k-need"></i>Required clearance</span></div>
        <div id="lp-3d" hidden></div><div id="lp-plot" tabindex="0" aria-label="Profile drawing"></div><div id="lp-res" aria-live="polite"></div></div></div>
      <div class="lp-foot"><p class="lg-help">For preliminary design: do the final line design in PLS-CADD. It does not cover ice, side slope, broken conductors, or stay and foundation strength. Clearances are from SANS 10280-1:2017, at 50 °C or more.</p>
        <button type="button" class="btn-small" id="lp-pdf" disabled>PDF report</button><button type="button" class="btn-small" id="lp-cancel">Cancel</button><button type="button" class="btn-primary" id="lp-save">Save</button></div></div>`;
    document.body.appendChild(el);
    this._bind(el);
    this._rows(); this._structRows(); this._changed(true);
    el.querySelector('.lp-modal').focus();
    API.lineStructures(comp.props.overhead_type).then((r) => { if (this._comp === comp) { const same = this._state() === this._base; this._structs = r; this._structRows(); if (same) this._base = this._state(); } }).catch(() => {});
  },

  async close(force) {
    const el = document.getElementById('line-profile-modal');
    if (!el) return;
    if (!force && this._state() !== this._base
        && !(await UI.confirm('The line profile has unsaved changes. Close and discard them?', { danger: true, okText: 'Discard' }))) return;
    clearTimeout(this._timer); this._seq++;
    Line3D.close(); this._drag = null; el.remove(); this._comp = this._w = this._res = null;
  },

  _rows() {
    const $ = (id) => document.getElementById(id), w = this._w;
    const inp = (list, i, k, label, type = 'number') => `<input type="${type}" step="any" data-l="${list}" data-i="${i}" data-k="${k}" aria-label="${escHtml(label)}" value="${escHtml(String(w[list][i][k] ?? ''))}"${k === 'name' && list === 'poles' ? ` placeholder="${i + 1}"` : ''}>`;
    const del = (list, i) => `<td><button type="button" class="lg-del" data-dl="${list}" data-i="${i}" aria-label="Remove row ${i + 1}">&times;</button></td>`;
    const none = (n, t) => `<tr><td colspan="${n}" class="lp-none">${t}</td></tr>`;
    $('lp-poles').innerHTML = w.poles.map((p, i) => `<tr><td>${inp('poles', i, 'name', `Pole ${i + 1} name`, 'text')}</td><td>${inp('poles', i, 'd', `Pole ${i + 1} distance`)}</td><td>${inp('poles', i, 'h', `Pole ${i + 1} attachment height`)}</td><td>${inp('poles', i, 'angle', `Pole ${i + 1} line angle`)}</td>
      <td><input type="checkbox" data-l="poles" data-i="${i}" data-k="strain" aria-label="Pole ${i + 1} is a strain pole"${p.strain ? ' checked' : ''}></td>${del('poles', i)}</tr>`).join('') || none(6, 'No poles yet. Use “Space evenly” to start.');
    $('lp-zones').innerHTML = w.zones.map((z, i) => `<tr><td>${inp('zones', i, 'from', `Stretch ${i + 1} from`)}</td><td>${inp('zones', i, 'to', `Stretch ${i + 1} to`)}</td>
      <td><select data-l="zones" data-i="${i}" data-k="place" aria-label="Stretch ${i + 1} type">${this.STRETCHES.map(([v, l]) => `<option value="${v}"${z.place === v ? ' selected' : ''}>${l}</option>`).join('')}</select></td>${del('zones', i)}</tr>`).join('') || none(4, 'None.');
    $('lp-objects').innerHTML = w.objects.map((o, i) => `<tr><td>${inp('objects', i, 'name', `Object ${i + 1} name`, 'text')}</td><td><select data-l="objects" data-i="${i}" data-k="kind" aria-label="Object ${i + 1} type">${this.KINDS.map(([v, l]) => `<option value="${v}"${(o.kind || '') === v ? ' selected' : ''}>${l}</option>`).join('')}</select></td><td>${inp('objects', i, 'd', `Object ${i + 1} distance`)}</td><td>${inp('objects', i, 'height', `Object ${i + 1} top`)}</td><td>${inp('objects', i, 'need', `Object ${i + 1} clearance`)}</td>${del('objects', i)}</tr>`).join('') || none(6, 'None.');
  },

  // ── Structures ──────────────────────────────────────────────────────
  CLASSES: [['int', 'Intermediate poles', 'int'], ['str', 'Strain poles', 'strain'], ['end', 'End poles', 'end']],

  _one: '',            // working index of the pole shown under "One pole"

  // Structure and pole selects for one choice. `key` = int / str / end, or p<index> for a pole's own.
  _pickHtml(key, title, kind, value, blank) {
    const all = (this._structs && this._structs.structures) || [], [sid, len, tip] = String(value || '').split('|');
    const opt = (v, l, on) => `<option value="${escHtml(v)}"${on ? ' selected' : ''}>${escHtml(l)}</option>`;
    const list = all.filter(s => s.kind === kind), cur = list.find(s => s.id === sid);
    const row = cur && cur.poles.find(p => String(p[0]) === len && String(p[1]) === tip), lost = sid && !row;
    if (!list.length && !sid) return '';
    return `<select data-st="${escHtml(key)}" aria-label="${escHtml(title)}: structure">${opt('', blank, !sid)}${lost ? opt(sid, `${sid} (not usable)`, true) : ''}${list.filter(s => !(lost && s.id === sid)).map(s => opt(s.id, `${s.id.replace('D-DT ', '')}: ${s.name}${s.calculated ? ' (limits calculated, not Eskom)' : ''}`, s.id === sid)).join('')}</select>
      ${cur ? `<select data-pole="${escHtml(key)}" aria-label="${escHtml(title)}: pole">${row ? '' : opt('', 'Choose a pole', true)}${cur.poles.map(p => opt(`${p[0]}|${p[1]}`, `${p[0]} m pole, ${p[1]} mm tip: ${p[2] == null ? 'strength not known' : `wind ${Math.round(p[2])} m, weight ${Math.round(p[3])} m${cur.calculated ? ' (calculated)' : ''}`}`, row === p)).join('')}</select>` : ''}`;
  },

  _structRows() {
    const box = document.getElementById('lp-structs'), lim = this._w && this._w.limits;
    if (!box || !lim) return;
    const all = (this._structs && this._structs.structures) || [];
    const opt = (v, l, on) => `<option value="${escHtml(v)}"${on ? ' selected' : ''}>${escHtml(l)}</option>`;
    const classes = this.CLASSES.map(([k, title, kind]) => {
      const [sid, len, tip] = String(lim[k + '_pick'] || '').split('|'), row = ((all.find(s => s.id === sid) || {}).poles || []).find(p => String(p[0]) === len && String(p[1]) === tip);
      const typed = lim[k + '_pick'] && !(row && row[2] == null) ? '' : `<div class="lp-even">${[['wind', 'Wind span (m)'], ['weight', 'Weight span (m)']].map(([q, l]) => `<label>${l}<input type="number" min="0" step="any" data-lim="${k}_${q}" placeholder="not checked" aria-label="${escHtml(title)}: ${q} span limit" value="${escHtml(String(lim[k + '_' + q] ?? ''))}"></label>`).join('')}</div>`;
      return `<div class="lp-struct"><strong>${escHtml(title)}</strong>${this._pickHtml(k, title, kind, lim[k + '_pick'], 'Type the limits')}${typed}</div>`;
    }).join('');
    const list = this.ordered(this._w.poles), sel = list.find(x => String(x.i) === String(this._one));
    const own = list.filter(x => x.p.pick), cls = sel && this.CLASSES.find(c => c[0] === sel.kind);
    const one = !list.length || (!all.length && !own.length) ? '' : `<div class="lp-struct"><strong>One pole with its own structure</strong>
      <select id="lp-one" aria-label="Pole with its own structure">${opt('', own.length ? `Choose a pole (${own.length} set: ${own.slice(0, 6).map(x => x.name).join(', ')}${own.length > 6 ? ', …' : ''})` : 'Choose a pole', !sel)}${list.map(x => opt(String(x.i), `Pole ${x.name}, ${x.p.d} m${x.p.pick ? `: ${String(x.p.pick).split('|')[0]}` : ''}`, x === sel)).join('')}</select>
      ${sel ? this._pickHtml('p' + sel.i, `Pole ${sel.name}`, cls[2], sel.p.pick, `Same as the other ${cls[1].toLowerCase()}`) : ''}</div>`;
    box.innerHTML = classes + one + `<p class="lg-help">${escHtml(all.length ? `Limits from ${this._structs.source}.${all.some(s => s.calculated) ? ' Structures marked as calculated have limits worked out from a similar structure.' : ''}${all.some(s => s.poles.some(p => p[2] == null)) ? ' Where the strength is not known, type the wind and weight span limits.' : ''} Poles that may not carry this conductor are left out. The line angle of a pole is checked against its structure.` : 'Largest wind and weight span the structure may carry, for this conductor, pole and line angle.')} End poles use the typed limits of the strain poles when they have none, but never a strain structure.</p>`;
    this._autoRows();
  },

  // ── Automatic placing (POST /analysis/line-spotting) ────────────────
  // Pole sizes of the chosen intermediate structure; 11 to 14 m poles of the chosen tip are ticked at first.
  _sizes() {
    const [sid, , tip] = String(this._w.limits.int_pick || '').split('|'), s = ((this._structs && this._structs.structures) || []).find(x => x.id === sid);
    if (!s) return null;
    const a = this._w.auto;
    if (a.sid !== sid) { a.sid = sid; a.sizes = s.poles.filter(p => String(p[1]) === tip && p[0] >= 11 && p[0] <= 14).map(p => ({ len: p[0], tip: p[1] })); }
    return s.poles.map(p => ({ p, on: a.sizes.find(q => q.len === p[0] && q.tip === p[1]) }));
  },

  _autoRows() {
    const box = document.getElementById('lp-auto');
    if (!box || !this._w) return;
    const a = this._w.auto, sizes = this._sizes(), msg = box.querySelector('#lp-auto-msg'), said = msg ? msg.outerHTML : '<div id="lp-auto-msg" aria-live="polite"></div>';
    const num = (k, l, more) => `<label>${escHtml(l)}<input type="number" step="any" min="0" data-auto="${escHtml(k)}" value="${escHtml(String(a[k] ?? ''))}" ${more ? 'placeholder="' + escHtml(more) + '"' : ''}></label>`;
    box.innerHTML = `<p class="lg-help">Places the intermediate poles again. The end poles, the strain poles, and poles with a line angle or their own structure stay where they are.</p>
      <div class="lg-form">${num('min', 'Shortest span (m)')}${num('max', 'Longest span (m)', 'no limit')}${sizes ? num('drop', 'Lowest conductor below pole top (m)', 'from the drawing') : num('h', 'Attachment height (m)')}</div>
      ${sizes ? `<table class="lg-edit-table"><thead><tr><th>Use</th><th>Pole</th><th>Price each</th></tr></thead><tbody>${sizes.map(({ p, on }) => `<tr><td><input type="checkbox" data-size="${escHtml(`${p[0]}|${p[1]}`)}" aria-label="${escHtml(`Use ${p[0]} m, ${p[1]} mm poles`)}"${on ? ' checked' : ''}></td><td>${escHtml(`${p[0]} m, ${p[1]} mm tip`)}</td><td><input type="number" min="0" step="any" data-rate="${escHtml(`${p[0]}|${p[1]}`)}" aria-label="${escHtml(`Price of a ${p[0]} m, ${p[1]} mm pole`)}" value="${escHtml(String(on && on.rate ? on.rate : ''))}"${on ? '' : ' disabled'}></td></tr>`).join('')}</tbody></table>
      <p class="lg-help">With no prices, it finds the fewest poles. With a price for every ticked pole (pole, assembly and planting together), it finds the lowest total.</p>` : '<p class="lg-help">Choose a structure for the intermediate poles to let it choose between pole sizes. Without one it uses the limits you typed.</p>'}
      ${said}<div class="lg-btns"><button type="button" class="btn-small btn-primary" id="lp-auto-go">Place poles</button><button type="button" class="btn-small" id="lp-auto-undo"${this._before ? '' : ' disabled'}>Undo placing</button></div>`;
  },

  _autoInput(t) {
    const a = this._w.auto, num = (v) => (v === '' ? '' : Number(v));
    if (t.dataset.auto) { a[t.dataset.auto] = num(t.value); return; }
    const [len, tip] = String(t.dataset.size || t.dataset.rate).split('|').map(Number), i = a.sizes.findIndex(q => q.len === len && q.tip === tip);
    if (t.dataset.rate) { if (i >= 0) { if (t.value === '') delete a.sizes[i].rate; else a.sizes[i].rate = Number(t.value); } return; }
    if (t.checked && i < 0) a.sizes.push({ len, tip }); else if (!t.checked && i >= 0) a.sizes.splice(i, 1);
    this._autoRows();
    const again = document.querySelector(`[data-size="${t.dataset.size}"]`); if (again) again.focus();
  },

  async _place() {
    const w = this._w, btn = document.getElementById('lp-auto-go'), say = (cls, txt) => { const m = document.getElementById('lp-auto-msg'); if (m) { m.className = cls; m.textContent = txt; } };
    const { ground, props } = this.build();
    if (ground.error) { say('lg-error', 'Enter the ground first. ' + ground.error); return; }
    const state = this._state(), was = props.line_profile.poles.length;
    btn.disabled = true; say('lg-note', 'Placing poles…');
    let r;
    try { r = await API.lineSpotting({ props: { overhead_type: this._comp.props.overhead_type, ...props, line_profile: { ...props.line_profile, auto: w.auto } } }); }
    catch (e) { r = { ok_input: false, error: 'The calculation could not be reached: ' + (e.message || e) }; }
    if (this._w !== w) return;
    btn.disabled = false;
    if (!r.ok_input) { say('lg-error', r.error); return; }
    if (this._state() !== state) { say('lg-note', 'The line was changed while the poles were being placed. Place them again.'); return; }
    this._before = JSON.stringify(w.poles); w.autoUsed = true;
    w.poles = r.poles; this._one = '';
    this._rows(); this._structRows(); this._changed(true);
    say(r.other_failures.length ? 'lg-error' : 'lg-pass', `${r.placed} poles placed, ${r.kept} kept: ${r.total} in total${was > 2 ? ` (before: ${was})` : ''}.${r.priced ? ` Price of the placed poles: ${Math.round(r.cost).toLocaleString('en-ZA')}.` : ''}${r.other_failures.length ? ` Pole positions cannot cure these checks: ${r.other_failures.join(', ').toLowerCase()}.` : ''}`);
  },

  _undoPlace() {
    if (!this._before) return;
    this._w.poles = JSON.parse(this._before); this._before = ''; this._one = '';
    const m = document.getElementById('lp-auto-msg'); m.className = ''; m.textContent = 'The poles are back where they were.';
    this._rows(); this._structRows(); this._changed(true);
  },

  _pick(t) {
    const k = t.dataset.st || t.dataset.pole, all = (this._structs && this._structs.structures) || [], own = k[0] === 'p' && this._w.poles[+k.slice(1)];
    const get = () => (own ? own.pick : this._w.limits[k + '_pick']) || '';
    const set = (v) => { const o = own || this._w.limits, f = own ? 'pick' : k + '_pick'; if (own) delete own.auto; if (v) o[f] = v; else delete o[f]; };
    // Automatic poles follow a new intermediate structure; a structure chosen by hand stays.
    if (k === 'int' && t.dataset.st) for (const p of this._w.poles) if (p.auto) delete p.pick;
    if (t.dataset.st) {
      const s = all.find(x => x.id === t.value), before = get() || (own && this._w.limits[(this.ordered(this._w.poles).find(x => x.p === own) || {}).kind + '_pick']) || '', [, len, tip] = String(before).split('|');
      if (!t.value) set('');
      else if (s) {            // keep the pole size when the new structure allows it, else its shortest, thinnest pole
        const p = s.poles.find(q => String(q[0]) === len && String(q[1]) === tip) || s.poles.find(q => q[0] >= 11) || s.poles[0];
        set(`${s.id}|${p[0]}|${p[1]}`);
      }
    } else if (t.value) set(`${String(get()).split('|')[0]}|${t.value}`);
    this._structRows(); this._changed();
    const again = document.querySelector(t.dataset.st ? `[data-st="${k}"]` : `[data-pole="${k}"]`);
    if (again) again.focus();
  },

  // A pole that changes class (strain ticked, or it becomes an end pole) cannot keep its own structure.
  _dropPicks() {
    const all = this._structs && this._structs.structures, gone = [];
    if (!all || !all.length) return;
    for (const x of this.ordered(this._w.poles)) {
      if (!x.p.pick) continue;
      const s = all.find(q => q.id === String(x.p.pick).split('|')[0]), kind = this.CLASSES.find(c => c[0] === x.kind)[2];
      if (s && s.kind !== kind) { delete x.p.pick; gone.push(x.name); }
    }
    if (gone.length) UI.toast(`Pole ${gone.join(', ')}: its own structure was removed, because the pole is now of another type.`, 'info');
  },

  // ── Moving poles on the drawing ─────────────────────────────────────
  _drag: null, _busy: false,

  _move(k, dd, dh, g) {
    const list = this.ordered(this._w.poles), x = list[k];
    if (!x) return;
    if (dd != null) x.p.d = Math.round(this.limitMove(g, list, k, dd) * 10) / 10;
    if (dh != null) x.p.h = Math.round(Math.min(Math.max(dh, 1), 100) * 10) / 10;
    for (const f of ['d', 'h']) { const e = document.querySelector(`#lp-poles [data-i="${x.i}"][data-k="${f}"]`); if (e) e.value = x.p[f]; }
  },

  _bindPlot(plot) {
    const sel = '[data-grab]';
    plot.addEventListener('pointerdown', (e) => {
      const t = e.target.closest(sel), g = this._w && this.parseGround(this._w.text).points;
      if (!t || !g || e.button) return;
      e.preventDefault();
      const list = this.ordered(this._w.poles), k = +t.dataset.n, svg = plot.querySelector('svg'), f = this.frame(g, list, this._objects(g), +svg.getAttribute('width'), 330);
      this._drag = { k, what: t.dataset.grab, g, f, x: e.clientX, y: e.clientY, d: Number(list[k].p.d), h: Number(list[k].p.h) || 0, from: { d: list[k].p.d, h: list[k].p.h }, id: e.pointerId, sl: plot.scrollLeft };
      plot.setPointerCapture(e.pointerId); plot.classList.add('lp-dragging');
    });
    plot.addEventListener('pointermove', (e) => {
      const q = this._drag;
      if (!q || e.pointerId !== q.id) return;
      const f = q.f, dx = e.clientX - q.x;
      if (q.what === 'd' && !q.sure) {
        if (Math.abs(dx) < 2) return;
        const list = this.ordered(this._w.poles), k = this.pickNear(list, q.k, 9 * (f.x1 - f.x0) / (f.width - f.L - f.R), dx);
        q.sure = true; q.k = k; q.d = Number(list[k].p.d); q.from = { d: list[k].p.d, h: list[k].p.h };
      }
      if (q.what === 'd') this._move(q.k, q.d + (e.clientX - q.x + plot.scrollLeft - q.sl) * (f.x1 - f.x0) / (f.width - f.L - f.R), null, q.g);
      else this._move(q.k, null, q.h - (e.clientY - q.y) * (f.z1 - f.z0) / (f.height - f.T - f.B), q.g);
      this._drawPlot(); this._live();
    });
    const end = (e) => {
      const q = this._drag;
      if (!q || (e.pointerId !== undefined && e.pointerId !== q.id)) return;
      this._drag = null; plot.classList.remove('lp-dragging');
      if (e.type === 'pointercancel') this._move(q.k, Number(q.from.d), Number(q.from.h), q.g);
      this._structRows(); this._changed(true);
    };
    plot.addEventListener('pointerup', end); plot.addEventListener('pointercancel', end);
    plot.addEventListener('keydown', (e) => {
      const t = e.target.closest(sel), step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 0.1], ArrowDown: [0, -0.1] }[e.key];
      const g = this._w && this.parseGround(this._w.text).points;
      if (!t || !step || !g) return;
      e.preventDefault(); e.stopPropagation();
      const k = +t.dataset.n, p = this.ordered(this._w.poles)[k].p;
      this._move(k, step[0] ? Number(p.d) + step[0] : null, step[1] ? (Number(p.h) || 0) + step[1] : null, g);
      this._drawPlot(); this._changed();
      const again = plot.querySelector(`.lp-top[data-n="${k}"]`); if (again) again.focus();
    });
  },

  // Escape during a drag puts the pole back.
  _cancelDrag() {
    const q = this._drag;
    if (!q) return false;
    this._drag = null; document.getElementById('lp-plot').classList.remove('lp-dragging');
    this._move(q.k, Number(q.from.d), Number(q.from.h), q.g); this._changed(true);
    return true;
  },

  // The ground cut from a survey drawing. Distances start again at 0, so older rows may no longer fit.
  async _useTerrain(r, atBends) {
    const w = this._w;
    if ((w.poles.length || w.zones.length || w.objects.length) && !(await UI.confirm(`This replaces the ground${atBends && w.poles.length ? ' and the poles' : ''}. Roads, objects and ${atBends ? 'other distances' : 'poles'} stay at the distances you gave. Check them after this. Continue?`, { okText: 'Replace' }))) return;
    if (this._w !== w) return;
    w.route = r.route; w.text = this.groundText(r.points); document.getElementById('lp-ground').value = w.text;
    if (atBends) { w.poles = LineTerrain.polesFor(r, this._num(document.getElementById('lp-h').value) || 9); this._one = ''; this._before = ''; }
    this._rows(); this._structRows(); this._changed(true);
  },

  // Results while dragging: one calculation at a time, always followed by the latest position.
  async _live() {
    if (this._busy) { this._again = true; return; }
    this._busy = true;
    try {
      do {
        this._again = false;
        const seq = ++this._seq, w = this._w, { props } = this.build();
        clearTimeout(this._timer);
        const r = await API.lineProfile({ props: { overhead_type: this._comp.props.overhead_type, length_km: this._comp.props.length_km, ...props } });
        if (!this._w || this._w !== w || seq !== this._seq) continue;
        this._res = r.ok_input ? this._withBends(r, props.line_profile) : null; this._err = r.ok_input ? '' : r.error; this._draw();
      } while (this._again && this._drag && this._w);
    } catch (_) { /* the calculation after the drag reports it */ } finally { this._busy = false; }
  },

  _bind(el) {
    const $ = (id) => el.querySelector('#' + id), w = () => this._w;
    el.addEventListener('input', (e) => {
      const t = e.target;
      if (t.dataset.auto || t.dataset.size || t.dataset.rate) { this._autoInput(t); return; }
      if (t.id === 'lp-one') { this._one = t.value; this._structRows(); return; }
      if (t.id === 'lp-ground') w().text = t.value;
      else if (t.id === 'lp-place') w().place = t.value;
      else if (t.id === 'lp-damped') w().damped = t.checked;
      else if (t.id === 'lp-creep') w().creep_c = t.value === '' ? '' : Number(t.value);
      else if (t.dataset.st || t.dataset.pole) { this._pick(t); return; }
      else if (t.dataset.lim) { if (t.value === '') delete w().limits[t.dataset.lim]; else w().limits[t.dataset.lim] = Number(t.value); }
      else if (t.id === 'lp-zoom') { this.zoom = Number(t.value); this._draw(); return; }
      else if (t.dataset.in) w().inputs[t.dataset.in] = t.value === '' ? '' : Number(t.value);
      else if (t.dataset.l) {
        const k = t.dataset.k;
        w()[t.dataset.l][+t.dataset.i][k] = t.type === 'checkbox' ? t.checked : t.type === 'number' ? (t.value === '' ? '' : Number(t.value)) : t.value;
        if (t.dataset.l === 'poles') { if (k === 'strain') this._dropPicks(); if (k !== 'h' && k !== 'angle') this._structRows(); }
      } else return;
      this._changed();
    });
    el.addEventListener('click', (e) => {
      if (e.target.id === 'lp-auto-go') { this._place(); return; }
      if (e.target.id === 'lp-auto-undo') { this._undoPlace(); return; }
      const b = e.target.closest('[data-dl]');
      if (!b) return;
      w()[b.dataset.dl].splice(+b.dataset.i, 1);
      if (b.dataset.dl === 'poles') { this._one = ''; this._dropPicks(); this._structRows(); }
      this._rows(); this._changed();
    });
    el.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); if (!this._cancelDrag()) this.close(); } });
    this._bindPlot($('lp-plot'));
    $('lp-import').addEventListener('click', () => $('lp-file').click());
    const survey = (f, comp = this._comp) => LineTerrain.open(f, (r, poles) => { if (this._comp === comp) this._useTerrain(r, poles); });
    $('lp-file').addEventListener('change', async (e) => {
      const f = e.target.files[0]; e.target.value = '';
      if (!f) return;
      if (f.size <= 5e6 && LinePoints.isSurvey(await f.text())) { UI.toast('This is a survey of a whole site. Draw the line on the map.', 'info'); survey(f); return; }
      if (f.size > 2e6) { UI.toast('That file is too large for a line profile (2 MB at most).', 'error'); return; }
      w().text = await f.text(); $('lp-ground').value = w().text; this._changed();
    });
    $('lp-3dbtn').addEventListener('click', () => this._show3d(!Line3D.on()));
    $('lp-dxf').addEventListener('click', () => $('lp-dxffile').click());
    $('lp-dxffile').addEventListener('change', (e) => {
      const f = e.target.files[0]; e.target.value = '';
      if (f) survey(f);
    });
    $('lp-space').addEventListener('click', async () => {
      const g = this.parseGround(w().text), span = this._num($('lp-span').value), h = this._num($('lp-h').value);
      if (g.error) { UI.toast('Enter the ground first. ' + g.error, 'error'); return; }
      if (!(span >= 5) || !(h > 0)) { UI.toast('Give a span of 5 m or more and an attachment height.', 'error'); return; }
      const poles = this.spacePoles(g.points, span, h);
      if (poles.length > 400) { UI.toast('That gives more than 400 poles. Use a longer span or split the line.', 'error'); return; }
      if (w().poles.length && !(await UI.confirm(`Replace the ${w().poles.length} poles on this line?`, { okText: 'Replace' }))) return;
      if (!this._w) return;
      w().poles = poles; this._one = ''; this._rows(); this._structRows(); this._changed();
    });
    $('lp-addp').addEventListener('click', () => {
      const p = w().poles, last = p[p.length - 1], prev = p[p.length - 2];
      const step = last && prev ? (Number(last.d) || 0) - (Number(prev.d) || 0) : 100;
      p.push({ d: last ? Math.round(((Number(last.d) || 0) + step) * 100) / 100 : 0, h: last ? last.h : this._num($('lp-h').value) || 9, strain: false });
      this._dropPicks(); this._rows(); this._structRows(); this._changed();
    });
    $('lp-addz').addEventListener('click', () => { w().zones.push({ from: '', to: '', place: 'road' }); this._rows(); this._changed(); });
    $('lp-addo').addEventListener('click', () => { w().objects.push({ name: '', kind: 'line', d: '', height: '', need: '' }); this._rows(); this._changed(); });
    $('lp-x').addEventListener('click', () => this.close());
    $('lp-cancel').addEventListener('click', () => this.close());
    $('lp-save').addEventListener('click', () => this.save());
    $('lp-pdf').addEventListener('click', () => this.pdf());
  },

  // The feeder props the working copy stands for (blank rows dropped).
  build() {
    const w = this._w, g = this.parseGround(w.text), full = (o, ks) => ks.every(k => o[k] !== '' && o[k] != null);
    const p = { line_profile: { ground: g.points || [], poles: w.poles.filter(x => full(x, ['d'])).slice().sort((a, b) => a.d - b.d),
      zones: w.zones.filter(z => z.place !== 'nopole' && full(z, ['from', 'to'])), objects: w.objects.filter(o => full(o, ['d', 'height'])), place: w.place } };
    const bars = w.zones.filter(z => z.place === 'nopole' && full(z, ['from', 'to'])).map(z => ({ from: z.from, to: z.to }));
    if (bars.length) p.line_profile.no_poles = bars;
    const route = g.route || w.route;          // the true path in plan, for the 3D view
    if (Line3D.routeFits(route, g.points)) p.line_profile.route = route;
    if (w.autoUsed || (this._comp.props.line_profile || {}).auto) p.line_profile.auto = w.auto;
    if (w.damped) p.line_profile.damped = true;
    if (w.creep_c !== '' && w.creep_c >= 0) p.line_profile.creep_c = w.creep_c;
    if (Object.keys(w.limits).length) p.line_profile.limits = w.limits;
    for (const [k] of this.INPUTS) if (w.inputs[k] !== '') p[k] = w.inputs[k];
    return { ground: g, props: p };
  },

  _changed(now) {
    const { ground, props } = this.build(), info = document.getElementById('lp-ginfo');
    const g = ground.points;
    info.className = ground.error && this._w.text.trim() ? 'prop-ampacity-summary lg-error' : 'prop-ampacity-summary';
    info.textContent = g ? `Read as ${ground.kind}: ${g.length} points, ${(g[g.length - 1][0] - g[0][0]).toFixed(0)} m.` : this._w.text.trim() ? ground.error : '';
    clearTimeout(this._timer);
    const seq = ++this._seq;
    if (!g || props.line_profile.poles.length < 2) {
      this._res = null; this._err = g ? 'Place at least two poles.' : 'Enter the ground profile to start.';
      this._draw(); return;
    }
    this._timer = setTimeout(async () => {
      let r;
      try { r = await API.lineProfile({ props: { overhead_type: this._comp.props.overhead_type, length_km: this._comp.props.length_km, ...props } }); }
      catch (e) { r = { ok_input: false, error: 'The calculation could not be reached: ' + (e.message || e) }; }
      if (seq !== this._seq || !this._w) return;
      this._res = r.ok_input ? this._withBends(r, props.line_profile) : null; this._err = r.ok_input ? '' : r.error;
      this._draw();
    }, now ? 0 : 300);
  },

  resultHtml(r) {
    const n = (v, d = 2) => Number(v).toFixed(d);
    const cls = r.ok === null ? 'lg-note' : r.ok ? 'lg-pass' : 'lg-error';
    const word = r.ok === null ? 'Clearance not judged' : r.ok ? 'Clearance met on every span' : `Clearance NOT met on ${r.failing_spans} of ${r.spans.length} spans`;
    const lim = r.limit_temp_c == null ? '' : r.limit_temp_c >= 99.9 ? ' The clearances hold up to 100 °C.' : r.limit_temp_c < 50 ? ` The clearances hold only up to ${Math.floor(r.limit_temp_c)} °C. SANS 10280-1 needs at least 50 °C: raise or add poles.` : ` The clearances hold up to a ${Math.floor(r.limit_temp_c)} °C conductor: rate the line at no more than that.`;
    const bad = r.checks.filter(c => !c.ok);
    // The worst case of each check: a failing one first, then the closest to its limit
    const near = (c) => (c.name.startsWith('Uplift') ? -c.value : c.value / c.limit), worst = new Map();
    for (const c of r.checks) { const o = worst.get(c.name); if (!o || (o.ok && !c.ok) || (o.ok === c.ok && near(c) > near(o))) worst.set(c.name, c); }
    const temps = r.sections[0].stringing.map(q => q.t);
    return `<div class="${escHtml(cls)}"><strong>${escHtml(word)}</strong> at ${n(r.t_max_c, 0)} °C.${escHtml(lim)}</div>
      <div class="${bad.length ? 'lg-error' : 'lg-pass'}"><strong>${escHtml(bad.length ? `${bad.length} other ${bad.length === 1 ? 'check fails' : 'checks fail'}` : 'All other checks pass')}</strong>${escHtml(bad.length ? `: ${[...new Set(bad.map(c => `${c.name.toLowerCase()} (${c.where})`))].slice(0, 6).join('; ')}${bad.length > 6 ? '; …' : ''}.` : ` (tension, vibration, uplift${r.checks.some(c => c.name === 'Wind span') ? ', structures' : ''}).`)}</div>
      ${r.notes.map(t => `<div class="lg-note">${escHtml(t.charAt(0).toUpperCase() + t.slice(1))}.</div>`).join('')}
      <details class="lp-out" open><summary>Spans</summary><div class="lp-tables"><table class="lp-table"><thead><tr><th>Span</th><th>Length (m)</th><th>Rise (m)</th><th>Sag, stringing (m)</th><th>Sag, hottest (m)</th><th>Least clearance (m)</th><th>At (m)</th><th>Required (m)</th><th>Blowout (m)</th></tr></thead><tbody>
      ${r.spans.map(s => `<tr class="${s.ok === false ? 'lp-fail' : ''}"><td>${escHtml(`${s.from} to ${s.to}`)}</td><td>${n(s.span_m, 1)}</td><td>${n(s.rise_m, 1)}</td><td>${n(s.sag_ref_m)}</td><td>${n(s.sag_hot_m)}</td><td>${n(s.clearance_m)}</td><td>${n(s.clearance_at_m, 1)}</td><td>${s.required_m == null ? 'not held' : n(s.required_m, 1)}</td><td>${n(s.blowout_m, 1)}</td></tr>
        ${s.objects.map(o => `<tr class="${o.ok === false ? 'lp-fail' : ''}"><td colspan="5">${escHtml(`Over ${o.name}`)}</td><td>${n(o.clearance_m)}</td><td>${n(o.d, 1)}</td><td>${o.required_m == null ? 'not given' : n(o.required_m, 1)}</td><td></td></tr>`).join('')}`).join('')}
      </tbody></table></div></details>
      <details class="lp-out" open><summary>Checks, worst case of each</summary><div class="lp-tables"><table class="lp-table"><thead><tr><th>Check</th><th>Where</th><th>Value</th><th>Limit</th><th>Basis</th></tr></thead><tbody>
      ${[...worst.values()].map(c => `<tr class="${c.ok ? '' : 'lp-fail'}"><td>${escHtml(c.name)}</td><td>${escHtml(c.where)}</td><td>${n(c.value, 1)}</td><td>${n(c.limit, 0)} ${escHtml(c.unit)}</td><td>${escHtml(c.source)}</td></tr>`).join('')}</tbody></table></div></details>
      <details class="lp-out"><summary>Poles</summary><div class="lp-tables"><table class="lp-table"><thead><tr><th>Pole</th><th>Structure</th><th>Angle (°)</th><th>Wind span (m)</th><th>Weight span, hottest (m)</th><th>Weight span, −5 °C (m)</th><th>Uplift</th></tr></thead><tbody>
      ${r.poles.map(p => `<tr class="${p.uplift && !p.strain ? 'lp-fail' : ''}"><td>${escHtml(p.name)}${p.strain ? ' (strain)' : ''}</td><td>${escHtml(p.structure || 'none chosen')}</td><td>${n(p.angle, 1)}</td><td>${n(p.wind_span_m, 1)}</td><td>${n(p.weight_hot_m, 1)}</td><td>${n(p.weight_cold_m, 1)}</td><td>${p.uplift ? 'Yes' : 'No'}</td></tr>`).join('')}</tbody></table></div></details>
      <details class="lp-out"><summary>Strain sections</summary><div class="lp-tables"><table class="lp-table"><thead><tr><th>Section</th><th>Spans</th><th>Ruling span (m)</th><th>C (m)</th><th>Stringing (kN)</th><th>Hottest (kN)</th><th>−5 °C (kN)</th><th>−5 °C, wind (kN)</th><th>Ultimate wind (kN)</th></tr></thead><tbody>
      ${r.sections.map(s => `<tr><td>${escHtml(`${s.from} to ${s.to}`)}</td><td>${n(s.spans, 0)}</td><td>${n(s.ruling_span_m, 1)}</td><td>${n(s.c_ref_m, 0)}</td><td>${n(s.tension_ref_kn)}</td><td>${n(s.tension_hot_kn)}</td><td>${n(s.tension_cold_kn)}</td><td>${n(s.tension_mv_kn)}</td><td>${n(s.tension_wind_kn)}</td></tr>`).join('')}</tbody></table></div></details>
      <details class="lp-out"><summary>Stringing table</summary><p class="lg-help">${escHtml(`${r.creep_text} Sag in m.`)}</p>
      <div class="lp-tables"><table class="lp-table"><thead><tr><th>Span</th>${temps.map(t => `<th>${n(t, 0)} °C</th>`).join('')}</tr></thead><tbody>
      ${r.spans.map(s => `<tr><td>${escHtml(`${s.from} to ${s.to}`)}</td>${s.stringing_sag_m.map(v => `<td>${n(v)}</td>`).join('')}</tr>`).join('')}
      ${r.sections.map(s => `<tr><td>${escHtml(`Tension ${s.from} to ${s.to} (kN)`)}</td>${s.stringing.map(q => `<td>${n(q.tension_kn)}</td>`).join('')}</tr>`).join('')}</tbody></table></div></details>
      <p class="lg-help">${escHtml(r.conductor)}, ${n(r.voltage_kv, 1)} kV. Route ${n(r.route_m, 0)} m, conductor ${n(r.conductor_m, 1)} m for each phase.</p>`;
  },

  // Objects of the working copy with the level of their top.
  _objects(g) {
    return this.build().props.line_profile.objects.filter(o => o.d >= g[0][0] && o.d <= g[g.length - 1][0]).map((o, i) => ({ d: o.d, top: this.levelAt(g, o.d) + o.height, name: o.name || `Object ${i + 1}` }));
  },

  async pdf() {
    if (!this._res) return;
    if (!window.jspdf) { await UI.alert('PDF library not loaded.'); return; }
    const g = this.parseGround(this._w.text).points;
    const doc = LineProfileReport.export(this._comp, this._res, g, this._objects(g));
    doc.save(`${String(AppState.projectName || 'Project').replace(/[^\w-]+/g, '_')}_${String(this._comp.props.name || 'line').replace(/[^\w-]+/g, '_')}_profile.pdf`);
  },

  _withBends(r, p) { r.notes = [...Line3D.bendNotes(p.route, p.ground, p.poles), ...r.notes]; return r; },

  _show3d(on) {
    const $ = (id) => document.getElementById(id);
    if (on && !this.parseGround(this._w.text).points) { UI.toast('Enter the ground profile first.', 'info'); return; }
    if (on) Line3D.open(this); else Line3D.close();
    $('lp-plot').hidden = $('lp-zoomlab').hidden = on; el3(on);
    if (!on) this._drawPlot();
    function el3(v) { const b = $('lp-3dbtn'); b.textContent = v ? 'Profile drawing' : '3D view'; b.setAttribute('aria-pressed', String(v)); document.querySelector('.lp-key').hidden = v; }
  },

  _drawPlot() {
    const plot = document.getElementById('lp-plot');
    if (!plot || !this._w) return;
    const g = this.parseGround(this._w.text).points, q = this._drag;
    const keep = plot.scrollWidth > plot.clientWidth ? plot.scrollLeft / plot.scrollWidth : 0;
    const list = g ? this.ordered(this._w.poles).filter(x => x.p.d >= g[0][0] && x.p.d <= g[g.length - 1][0]) : [];
    plot.innerHTML = g ? this.svg(g, this._res, this._objects(g), q ? q.f.width : Math.max(420, plot.clientWidth - 4) * this.zoom, 330, list, q && [q.f.z0, q.f.z1]) : '';
    plot.scrollLeft = keep * plot.scrollWidth;
  },

  _draw() {
    const res = document.getElementById('lp-res'), r = this._res;
    if (!res || !this._w) return;
    const on = document.activeElement, had = on && on.classList && on.classList.contains('lp-top') ? on.dataset.n : null;
    if (Line3D.on()) Line3D.refresh(); else this._drawPlot();
    if (had !== null) { const e = document.querySelector(`.lp-top[data-n="${had}"]`); if (e) e.focus(); }
    document.getElementById('lp-pdf').disabled = !r;
    const shut = [...res.querySelectorAll('details')].map(d => d.open);
    res.innerHTML = r ? this.resultHtml(r) : `<div class="prop-ampacity-summary">${escHtml(this._err)}</div>`;
    if (shut.length) res.querySelectorAll('details').forEach((d, i) => { d.open = shut[i]; });
  },

  save() {
    const { ground, props } = this.build(), c = this._comp;
    if (ground.error && this._w.text.trim()) { UI.toast('Correct the ground points first. ' + ground.error, 'error'); return; }
    for (const [k] of this.INPUTS) { if (props[k] === undefined) delete c.props[k]; else c.props[k] = props[k]; }
    if (props.line_profile.ground.length || props.line_profile.poles.length) c.props.line_profile = props.line_profile;
    else delete c.props.line_profile;
    LineGeometry._edited();
    this.close(true);
    LineGeometry.refresh(c, true);
    if (LineGeometry.ratingActive(c)) LineGeometry.refreshRating(c);
    if (typeof Canvas !== 'undefined') Canvas.render();
    if (typeof Properties !== 'undefined') Properties.show(c.id);
  },
};
if (typeof module !== 'undefined' && module.exports) module.exports = LineProfile;
