/* ProtectionPro — Plan › Lighting: run the room calculation and show it.
 *
 * Collects each room's outline and the fittings inside it (bd_light elements
 * bound to a library luminaire), sends them to /api/analysis/room-lighting,
 * keeps the answer for the session and draws it on the plan as a false-colour
 * work-plane grid (isolux lines at the target and the minimum point value),
 * labelled isolux lines at a step, point values, or both (`display`). With
 * `showDist` each fitting also shows the top view of its photometric solid. The
 * result is stamped with a signature of its inputs, so a room whose fittings
 * or settings have changed since reads "out of date" instead of lying.
 */

const RoomCalc = {
  results: {},          // room id → { res, sig }
  enabled: true,        // draw the grid for rooms that have a result
  _busy: false,
  _pmRef: null,
  quiet: false,         // the Lighting workspace's Calculate all silences the per-run toasts
  live: false,          // a live recalculation (LightingWS.liveKick): no busy overlay, failures as a toast
  layouts: {},          // room id → { lumId, cands, sel, seed }
  display: 'fc',        // results on the plan: 'fc' false colour · 'iso' isolux lines · 'isoval' lines + values · 'val' values
  isoStep: 0,           // lx between isolux lines; 0 = automatic
  showWalls: false,     // the lux on each wall, printed on the plan (Results step) and in the 3D view
  showDist: false,      // the light distribution of every fitting, seen from above
  _distCache: new Map(),

  // Every lighting calculator's busy overlay and failure message, so a live run stays out of the way.
  busy(on, label) { if (!this.live && UI.setBusy) UI.setBusy(on, label); },
  fail(msg) { if (this.live) UI.toast(msg, 'warn', 6000); else UI.alert(msg); },

  // Results belong to the project in memory; a different project object means a new project.
  _sync() { if (this._pmRef !== AppState.planMarkup) { this._pmRef = AppState.planMarkup; this.results = {}; this.layouts = {}; if (typeof AreaCalc !== 'undefined') AreaCalc.layouts = {}; } },

  _isCalcLight(el) {
    const def = PLAN_DEFS.element(el.type);
    if (!def || def.group !== 'Lighting') return false;
    const k = el.props && el.props.kind;
    return k !== 'emergency' && k !== 'exit' && k !== 'floodlight' && k !== 'area';
  },

  hasPhoto(el) { return !!(el.props && el.props.photoId && PhotoLib.get(el.props.photoId)); },
  // One fitting of a request (metres, y up).
  lumOf(el, f) {
    const pr = el.props || {};
    return {
      id: el.id, x: +(el.x * f).toFixed(4), y: +(-el.y * f).toFixed(4), photometryId: pr.photoId,
      mount: pr.mount || 'recessed', drop: Number(pr.drop) || 0, rotate: -(el.rotation || 0),
      mountH: Number(pr.hangH) > 0 ? Number(pr.hangH) : undefined, tilt: pr.mount === 'wall' ? (Number(pr.wallAim) || 0) : undefined,
      fluxPct: pr.fluxPct != null && pr.fluxPct !== '' ? Number(pr.fluxPct) : 100,
      lumens: Number(pr.lumens) > 0 ? Number(pr.lumens) : undefined,
      watts: Number(pr.watts) > 0 ? Number(pr.watts) : undefined,
    };
  },
  // Every fitting of a room's request, with those of the other floors of a stair.
  _allLums(req) { return req.luminaires.concat(...((req.stair && req.stair.levels) || []).map(l => l.luminaires.concat(l.emerg))); },

  // Request for one room (metres, y up) + the photometry it needs.
  buildRoom(room, f) {
    const pm = AppState.planMarkup;
    const L = RoomLighting.read(room);
    const poly = room.points.map(p => [p.x * f, -p.y * f]);
    const P = room.points;
    const lums = [], skipped = [];
    for (const el of pm.elements) {
      if (!this._isCalcLight(el)) continue;
      if (!PlanEngine._pointInPoly({ x: el.x, y: el.y }, P)) continue;
      const pr = el.props || {};
      if (!pr.photoId || !PhotoLib.get(pr.photoId)) { skipped.push(el.name || el.id); continue; }
      lums.push(this.lumOf(el, f));
    }
    return {
      req: {
        id: room.id, name: room.name, polygon: poly, ceilH: L.ceilH, workH: L.workH, wallZone: L.wallZone,
        rhoC: L.rhoC, rhoW: L.rhoW, rhoF: L.rhoF, mf: L.mf,
        targets: { em: L.em, uo: L.uo, ugr: L.ugr, wallE: L.wallE, ceilE: L.ceilE, ez: L.ez || undefined },
        gridStep: L.grid > 0 ? L.grid : undefined,
        ceiling: typeof RoomSection !== 'undefined' ? RoomSection.request(room, poly, L.ceilH) : undefined,
        luminaires: lums,
        // objects, windows / doors and calculation surfaces from the 3D view
        ...((typeof Light3D !== 'undefined' && Light3D.requestParts(room, f)) || {}),
        ...(typeof StairLight !== 'undefined' && StairLight.on(room) ? { stair: StairLight.request(room) } : {}),   // treads and landings instead of a flat floor
      },
      skipped,
    };
  },

  signature(room) {
    if ((room.kind === 'outdoor' || room.kind === 'perimeter') && typeof AreaCalc !== 'undefined') return AreaCalc.signature(room);
    if (room.kind === 'sports' && typeof SportsCalc !== 'undefined') return SportsCalc.signature(room);
    if (room.kind === 'obtrusive' && typeof ObtrusiveCalc !== 'undefined') return ObtrusiveCalc.signature(room);
    const f = PlanEngine.factor();
    if (!f) return '';
    const b = this.buildRoom(room, f).req;
    const web = {};
    for (const l of this._allLums(b)) { const p = PhotoLib.get(l.photometryId); if (p) web[l.photometryId] = [p.lumens, p.watts, p.name]; }
    return JSON.stringify([b, web]);
  },

  isCurrent(room) {
    this._sync();
    const r = this.results[room.id];
    return !!r && r.sig === this.signature(room);
  },

  async run(rooms) {
    this._sync();
    const f = PlanEngine.factor();
    if (!f) { UI.alert('Calibrate the plan first — the calculation needs real distances.'); return; }
    const pm = AppState.planMarkup;
    const list = (rooms || pm.rooms || []).filter(r => r.points && r.points.length >= 3 && r.kind !== 'outdoor' && r.kind !== 'perimeter' && r.kind !== 'escape' && r.kind !== 'sports' && r.kind !== 'obtrusive');
    if (!list.length) {
      if (!(pm.rooms || []).some(r => r.kind === 'outdoor' || r.kind === 'perimeter' || r.kind === 'sports' || r.kind === 'obtrusive')) UI.toast('Draw or detect a room first.', 'info');
      return;
    }
    if (this._busy) return;
    const built = list.map(r => ({ room: r, ...this.buildRoom(r, f) })).filter(b => b.req.luminaires.length || true);
    const photometry = {};
    for (const b of built) for (const l of this._allLums(b.req)) photometry[l.photometryId] = PhotoLib.get(l.photometryId);
    const sigs = new Map(built.map(b => [b.room.id, this.signature(b.room)]));   // what this result belongs to: taken before the request, so an edit made while it runs shows as out of date
    this._busy = true;
    RoomCalc.busy(true, 'Calculating lighting…');
    let out;
    try {
      // the 3D view's rendered light needs every surface patch of the room it shows
      const patches = (r) => typeof Light3D !== 'undefined' && (Light3D._wantPatches || Light3D._active) && r.id === Light3D.roomId;
      out = await API.request('/analysis/room-lighting', 'POST', { rooms: built.map(b => (patches(b.req) ? Object.assign({}, b.req, { patches: true }) : b.req)), photometry, detail: 'full' });
    } catch (e) {
      RoomCalc.fail('Lighting calculation failed: ' + (e && e.message ? e.message : e));
      return;
    } finally {
      this._busy = false;
      RoomCalc.busy(false);
    }
    const obsIds = new Map(built.map(b => [b.room.id, (b.req.obstacles || []).map(o => o.id)]));
    const obsGeo = new Map(built.map(b => [b.room.id, (b.req.obstacles || []).map(o => JSON.stringify(o))]));
    let pass = 0, fail = 0, none = 0;
    for (const r of out.rooms) {
      if (r.error) { UI.toast(`${r.name}: ${r.error}`, 'warn', 6000); continue; }
      this.results[r.id] = { res: r, sig: sigs.get(r.id), obsIds: obsIds.get(r.id), obsGeo: obsGeo.get(r.id) };
      if (r.pass === true) pass++; else if (r.pass === false) fail++; else none++;
    }
    const skipped = built.reduce((n, b) => n + b.skipped.length, 0);
    if (!RoomCalc.quiet) UI.toast(`Lighting: ${pass} pass, ${fail} fail${none ? `, ${none} without fittings` : ''}${skipped ? ` · ${skipped} fitting${skipped === 1 ? ' has' : 's have'} no library luminaire (pick one in its properties)` : ''}.`,
      fail ? 'warn' : 'success', 6000);
    PlanEngine.requestDraw({ fg: true });
    PlanMarkup.refreshProps();
  },

  // ─── Results block for the room panel ───
  resultHtml(room) {
    this._sync();
    const r = this.results[room.id];
    const btn = `<button type="button" class="plan-circuit-btn" data-rc-run>${r ? '↻ Recalculate' : '▶ Calculate lighting'}</button>`;
    if (!r) return `<div class="rc-res" style="margin-top:8px">${btn}</div>`;
    const res = r.res, cur = r.sig === this.signature(room);
    const fmt = (c) => {
      const v = c.value;
      const val = v >= 1e8 ? '∞' : (c.unit === 'lx') ? (v < 10 ? v.toFixed(1) : Math.round(v)) : (c.key === 'uo' ? v.toFixed(2) : v.toFixed(1));
      const cls = c.pass === true ? '#1d6b3a' : c.pass === false ? '#a61b1b' : '#616e7c';
      return `<tr><td>${escHtml(c.label)}</td><td style="text-align:right;font-family:monospace">${val}</td>
        <td style="text-align:right;color:var(--text-muted);font-family:monospace">${c.op === '>=' ? '≥' : '≤'} ${c.req}</td>
        <td style="color:${escHtml(cls)};font-weight:600">${c.pass === true ? 'Pass' : c.pass === false ? 'Fail' : '—'}</td></tr>`;
    };
    const wp = res.workplane || {};
    return `<div class="rc-res" style="margin-top:8px">
      ${cur ? '' : '<div style="color:#8a5a00;font-size:12px;margin-bottom:4px">Out of date — the room or its fittings changed.</div>'}
      <table style="width:100%;font-size:12px;border-collapse:collapse"><tbody>${(res.checks || []).map(fmt).join('')}</tbody></table>
      <div style="font-size:12px;color:var(--text-muted);margin:6px 0">${res.luminaires} fitting${res.luminaires === 1 ? '' : 's'} · grid ${wp.step} m, ${wp.n} points · Emin ${Math.round(wp.Emin || 0)} / Emax ${Math.round(wp.Emax || 0)} lx · ${res.power.wm2} W/m²${res.power.wm2per100lx != null ? ` · ${res.power.wm2per100lx} W/m²/100 lx` : ''}${res.cylindrical ? ` · Ēz ${Math.round(res.cylindrical.Ez)} lx` : ''}</div>
      ${(() => { const en = RoomLighting.energy(room, res); return en ? `<div style="font-size:12px;margin:2px 0">LENI <b>${en.leni.toFixed(1)}</b> kWh/m²·yr · ${en.kwh.toFixed(0)} kWh/yr${en.lpdPass == null ? '' : ` · <span style="color:${en.lpdPass ? '#1d6b3a' : '#a61b1b'};font-weight:600">${en.wm2.toFixed(1)} W/m² ${en.lpdPass ? '≤' : '>'} ${en.lpd} limit</span>`}</div>` : ''; })()}
      ${(() => { const W = this.wallRows(res); return W.length ? `<div style="font-size:12px;margin:6px 0 2px;font-weight:600">Walls (lx)</div><table style="width:100%;font-size:12px;border-collapse:collapse"><thead><tr style="color:var(--text-muted);text-align:right"><th style="text-align:left;font-weight:400">Wall</th><th style="font-weight:400">Length m</th><th style="font-weight:400">Ēm</th><th style="font-weight:400">Emin</th><th style="font-weight:400">Emax</th></tr></thead><tbody>${W.map(w => `<tr style="text-align:right;font-family:monospace"><td style="text-align:left">W${w.edge}</td><td>${w.length.toFixed(2)}</td><td>${Math.round(w.Em)}</td><td>${Math.round(w.Emin)}</td><td>${Math.round(w.Emax)}</td></tr>`).join('')}</tbody></table><div style="font-size:11px;color:var(--text-muted)">W1 starts at the first outline edge. The labels on the plan use the same numbers.</div>` : ''; })()}
      ${typeof StairLight !== 'undefined' && res.stair ? `<table style="width:100%;font-size:12px;border-collapse:collapse;margin:4px 0"><tbody>${StairLight.rows(res).map(([k, v]) => `<tr><td>${escHtml(k)}</td><td style="text-align:right">${escHtml(v)}</td></tr>`).join('')}</tbody></table>` : ''}
      ${this.refHtml(room, res)}
      ${(res.warnings || []).concat(res.notes || []).map(w => `<div style="font-size:11px;color:#8a5a00">${escHtml(w)}</div>`).join('')}
      ${btn}</div>`;
  },

  bind(propsEl) {
    if (this._bound || !propsEl) return;
    this._bound = true;
    propsEl.addEventListener('click', (e) => {
      if (!e.target.closest('[data-rc-run]')) return;
      const wrap = propsEl.querySelector('[data-rl-room]');
      const room = wrap && (AppState.planMarkup.rooms || []).find(r => r.id === wrap.dataset.rlRoom);
      if (room) this.run([room]);
    });
    propsEl.addEventListener('click', (e) => {
      const wrap = propsEl.querySelector('[data-rl-room]');
      const room = wrap && (AppState.planMarkup.rooms || []).find(r => r.id === wrap.dataset.rlRoom);
      if (!room) return;
      const lay = this.layouts[room.id];
      if (e.target.closest('[data-rc-suggest]')) {
        const sel = propsEl.querySelector('[data-rc-lum]');
        this.suggest(room, sel && sel.value);
      } else if (e.target.closest('[data-rc-pick]') && lay) {
        lay.sel = +e.target.closest('[data-rc-pick]').dataset.rcPick;
        PlanMarkup.refreshProps(); PlanEngine.requestDraw({ fg: true });
      } else if (e.target.closest('[data-rc-place]')) this.place(room);
      else if (e.target.closest('[data-rc-discard]')) { delete this.layouts[room.id]; PlanMarkup.refreshProps(); PlanEngine.requestDraw({ fg: true }); }
    });
  },

  // ─── Auto layout ───
  async suggest(room, lumId) {
    this._sync();
    const f = PlanEngine.factor();
    if (!f) { UI.alert('Calibrate the plan first — the layout needs real distances.'); return; }
    const ph = PhotoLib.get(lumId);
    if (!ph) { UI.toast('Pick a luminaire from the library first (Luminaire library on the Lighting tab).', 'info'); return; }
    if (typeof StairLight !== 'undefined' && StairLight.on(room)) { UI.toast('Suggested layouts are for level rooms. Place the fittings of a stair by hand, over the landings and on the walls, then calculate.', 'info', 7000); return; }
    const { req } = this.buildRoom(room, f);
    req.luminaires = [];
    if (UI.setBusy) UI.setBusy(true, 'Finding layouts…');
    try {
      const out = await API.request('/analysis/room-lighting/layout', 'POST', {
        room: req, photometry: { [lumId]: ph }, photometryId: lumId, mount: 'recessed', fluxPct: 100,
      });
      this.layouts[room.id] = { lumId, cands: out.candidates, sel: 0, seed: out.seed };
    } catch (e) {
      UI.alert('Could not suggest a layout: ' + (e && e.message ? e.message : e));
      delete this.layouts[room.id];
    } finally {
      if (UI.setBusy) UI.setBusy(false);
    }
    PlanMarkup.refreshProps();
    PlanEngine.requestDraw({ fg: true });
  },

  _fittingsIn(room) {
    const P = room.points;
    return AppState.planMarkup.elements.filter(el => this._isCalcLight(el) && PlanEngine._pointInPoly({ x: el.x, y: el.y }, P));
  },

  async place(room) {
    const lay = this.layouts[room.id];
    const f = PlanEngine.factor();
    if (!lay || !f) return;
    const cand = lay.cands[lay.sel];
    const ph = PhotoLib.get(lay.lumId);
    if (!cand || !ph) return;
    const old = this._fittingsIn(room);
    if (old.length) {
      const ok = await UI.confirm(`Replace the ${old.length} fitting${old.length === 1 ? '' : 's'} already in ${room.name || 'this room'} with this layout?`, { okText: 'Replace', cancelText: 'Cancel' });
      if (!ok) return;
      PlanMarkup.selectedIds.clear();
      old.forEach(e => PlanMarkup.selectedIds.add(e.id));
      PlanMarkup.deleteSelected();
    }
    const pm = AppState.planMarkup;
    const base = PLAN_DEFS.defaults('bd_light');
    for (const [x, y] of cand.positions) {
      pm.elements.push({
        id: AppState.planGenId('pmel'), type: 'bd_light', x: x / f, y: -y / f,
        rotation: -(cand.rotate || 0), name: PlanMarkup.nextName('bd_light'), reticId: null,
        props: Object.assign({}, base, { photoId: lay.lumId, watts: Math.round(ph.watts || base.watts || 0), lumens: '', mount: 'recessed', fluxPct: 100 }),
      });
    }
    delete this.layouts[room.id];
    PlanMarkup.selectOnly(room.id);
    PlanMarkup.snapshot(); PlanMarkup.markDirty();
    PlanEngine.requestDraw({ all: true });
    await this.run([room]);
  },

  layoutHtml(room) {
    this._sync();
    const lay = this.layouts[room.id];
    const libs = PhotoLib.list();
    const cur = (lay && lay.lumId) || (libs[0] && libs[0].id) || '';
    const sel = `<select data-rc-lum style="width:100%">${libs.length ? libs.map(p => `<option value="${escHtml(p.id)}"${p.id === cur ? ' selected' : ''}>${escHtml(PhotoLib.label(p))}</option>`).join('') : '<option value="">Add a luminaire in the Luminaire library first</option>'}</select>`;
    let cards = '';
    if (lay) {
      cards = lay.cands.map((c, i) => {
        const r = c.result, ok = r.pass === true;
        return `<button type="button" data-rc-pick="${i}" style="display:block;width:100%;text-align:left;margin-top:6px;padding:8px;border-radius:8px;cursor:pointer;
            border:${i === lay.sel ? '2px solid #1d4ed8' : '1px solid var(--border,#d9dee4)'};background:${i === lay.sel ? 'rgba(29,78,216,.08)' : 'transparent'};color:inherit">
          <b style="color:${ok ? '#1d6b3a' : '#a61b1b'}">${String.fromCharCode(65 + i)} · ${c.cols} × ${c.rows} = ${c.count}${ok ? ' · passes' : ' · short'}</b><br>
          <span style="font-family:monospace;font-size:11px">${Math.round(r.Em)} lx · U₀ ${r.U0.toFixed(2)}${r.ugr != null ? ` · UGR ${r.ugr.toFixed(1)}` : ''} · ${r.wm2} W/m²</span><br>
          <span style="font-size:11px;color:var(--text-muted)">spacing ${c.spacingX} × ${c.spacingY} m</span></button>`;
      }).join('');
      cards += `<div style="display:flex;gap:6px;margin-top:8px">
        <button type="button" class="plan-circuit-btn" data-rc-place style="flex:1">Place layout ${String.fromCharCode(65 + lay.sel)}</button>
        <button type="button" class="plan-circuit-btn" data-rc-discard>Discard</button></div>
        <div style="font-size:11px;color:var(--text-muted);margin-top:4px">Layouts are checked with a coarse mesh; placing runs the full calculation.</div>`;
    }
    return `<div class="rc-layout" style="margin-top:10px;border-top:1px solid var(--border,#d9dee4);padding-top:8px">
      <div class="plan-props-title" style="font-size:13px">Auto layout</div>${sel}
      <button type="button" class="plan-circuit-btn" data-rc-suggest style="margin-top:6px">${lay ? '↻ Suggest again' : 'Suggest layouts'}</button>${cards}</div>`;
  },

  // ─── Drawing ───
  _color(v) {
    const hue = 240 - 240 * Math.max(0, Math.min(1, v));
    return `hsl(${hue}, 80%, 50%)`;
  },

  // ─── Reference results (a Relux results PDF), shown beside the app's own figures ───
  // Rows [label, app, reference, unit, kind]: kind 'pct' = difference in %, 'abs' = difference as a number.
  refRows(room, res) {
    const ref = room && room.reference, wp = (res && res.workplane) || {};
    if (!ref || !res) return [];
    const mean = (a) => (a && a.length) ? a.reduce((s, v) => s + v, 0) / a.length : null;
    const rows = [
      ['Ēm work plane', wp.Em, ref.em, 'lx', 'pct'], ['Emin', wp.Emin, ref.emin, 'lx', 'pct'],
      ['U₀', wp.U0, ref.uo, '', 'abs'], ['Ud (Emin/Emax)', wp.Ud, ref.ud, '', 'abs'],
      ['Ēm walls (mean)', res.walls && res.walls.Em, mean(ref.wallEm), 'lx', 'pct'],
      ['Ēm ceiling', res.ceiling && res.ceiling.Em, ref.ceilEm, 'lx', 'pct'],
      ['Ēz cylindrical', res.cylindrical && res.cylindrical.Ez, ref.emCyl, 'lx', 'pct'],
      ['UGR (max) / RUG', res.ugr && res.ugr.max, ref.rug, '', 'abs'],
      ['W/m²', res.power && res.power.wm2, ref.wm2, '', 'pct'],
      ['Fittings', res.luminaires, ref.luminaires, '', 'abs'],
    ];
    return rows.filter(r => r[2] != null && r[1] != null).map(r => {
      const d = r[4] === 'pct' ? (r[2] ? (r[1] / r[2] - 1) * 100 : null) : r[1] - r[2];
      return { label: r[0], app: r[1], ref: r[2], unit: r[3], kind: r[4], diff: d };
    });
  },
  _refName(n) { return String(n || '').replace(/\s*\[.*$/, '').trim().toLowerCase(); },
  // Put each Relux room on the room with the same name (a trailing "[note]" in the name is ignored).
  attachReference(rooms, parsed, source) {
    const byName = {}; Object.keys(parsed.rooms || {}).forEach(k => { byName[this._refName(k)] = k; });
    let hit = 0; const missed = [];
    for (const room of rooms) {
      const k = byName[this._refName(room.name)];
      if (!k) { missed.push(room.name); continue; }
      room.reference = Object.assign({ source, date: parsed.date, project: parsed.project, name: k }, parsed.rooms[k]);
      hit++;
    }
    return { hit, missed, unused: Object.keys(parsed.rooms || {}).filter(k => !rooms.some(r => this._refName(r.name) === this._refName(k))) };
  },
  importRelux() {
    const inp = document.createElement('input');
    inp.type = 'file'; inp.accept = '.pdf,application/pdf';
    inp.onchange = async () => {
      const file = inp.files && inp.files[0];
      if (!file) return;
      try {
        const buf = new Uint8Array(await file.arrayBuffer());
        let bin = ''; for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
        const parsed = await API.request('/analysis/relux-reference', 'POST', { pdf: btoa(bin) });
        const rooms = (AppState.planMarkup.rooms || []).filter(r => r.points && r.points.length >= 3);
        const out = this.attachReference(rooms, parsed, file.name);
        PlanMarkup.snapshot(); PlanMarkup.markDirty(); PlanMarkup.refreshProps(); PlanEngine.requestDraw({ fg: true });
        if (typeof LightingWS !== 'undefined') LightingWS.render();
        UI.alert(`Relux results read: ${Object.keys(parsed.rooms).length} rooms in the PDF, ${out.hit} matched by name on this floor.` +
          (out.missed.length ? ` No Relux room for: ${out.missed.join(', ')}.` : '') + (out.unused.length ? ` Relux rooms not on this floor: ${out.unused.join(', ')}.` : ''));
      } catch (e) { UI.alert('Relux PDF: ' + (e && e.message ? e.message : e)); }
    };
    inp.click();
  },
  refHtml(room, res) {
    const rows = this.refRows(room, res);
    if (!rows.length) return '';
    const f = (v, u) => v == null ? '—' : (u === 'lx' ? Math.round(v) : (Math.abs(v) >= 100 ? Math.round(v) : (+v).toFixed(2).replace(/\.?0+$/, '')));
    const ref = room.reference;
    return `<div style="font-size:12px;margin:6px 0 2px;font-weight:600">Reference: ${escHtml(ref.source || 'Relux')}${ref.date ? ' · ' + escHtml(ref.date) : ''}</div>
      <table style="width:100%;font-size:12px;border-collapse:collapse"><thead><tr style="color:var(--text-muted);text-align:right"><th style="text-align:left;font-weight:400"></th><th style="font-weight:400">App</th><th style="font-weight:400">Ref.</th><th style="font-weight:400">Diff</th></tr></thead><tbody>${rows.map(r => {
      const bad = r.label === 'Fittings' && r.diff !== 0;
      const d = r.diff == null ? '—' : (r.kind === 'pct' ? (r.diff >= 0 ? '+' : '') + r.diff.toFixed(1) + '%' : (r.diff >= 0 ? '+' : '') + (Math.abs(r.diff) < 10 ? r.diff.toFixed(2).replace(/\.?0+$/, '') : r.diff.toFixed(0)));
      return `<tr style="text-align:right;font-family:monospace${bad ? ';color:#a61b1b;font-weight:600' : ''}"><td style="text-align:left;font-family:inherit">${escHtml(r.label)}</td><td>${f(r.app, r.unit)}</td><td>${f(r.ref, r.unit)}</td><td>${d}</td></tr>`;
    }).join('')}</tbody></table>${rows.some(r => r.label === 'Fittings' && r.diff !== 0) ? '<div style="font-size:11px;color:#a61b1b">The fitting counts differ: the layouts are not the same, so the other figures are not comparable.</div>' : ''}`;
  },

  // Per-wall illuminance (res.walls.perEdge, metres, y up): Em of each wall at its mid-point, just inside the room.
  wallRows(res) { return (res && res.walls && res.walls.perEdge) || []; },
  _drawWalls(ctx, zoom, f, room, res, cur) {
    const rows = this.wallRows(res);
    if (!rows.length) return;
    ctx.save();
    ctx.globalAlpha = cur ? 1 : 0.5;
    ctx.font = `bold ${11 / zoom}px sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    for (const w of rows) {
      const ax = w.a[0] / f, ay = -w.a[1] / f, bx = w.b[0] / f, by = -w.b[1] / f;
      const mx = (ax + bx) / 2, my = (ay + by) / 2, L = Math.hypot(bx - ax, by - ay) || 1;
      let nx = -(by - ay) / L, ny = (bx - ax) / L;
      const off = 14 / zoom;
      if (!PlanEngine._pointInPoly({ x: mx + nx * off, y: my + ny * off }, room.points)) { nx = -nx; ny = -ny; }
      const x = mx + nx * off, y = my + ny * off, t = `W${w.edge} ${Math.round(w.Em)}`;
      ctx.lineWidth = 3 / zoom; ctx.strokeStyle = 'rgba(255,255,255,.9)'; ctx.strokeText(t, x, y);
      ctx.fillStyle = '#1a1a2e'; ctx.fillText(t, x, y);
    }
    ctx.restore();
  },

  // Results show on the plan when switched on and the Lighting workspace is on its Results step.
  shown() { return this.enabled && (typeof LightingWS === 'undefined' || LightingWS.resultsVisible()); },

  draw(ctx, zoom) {
    this._sync();
    if (typeof StairLight !== 'undefined') StairLight.drawPlan(ctx, zoom);
    if (typeof Light3D !== 'undefined') Light3D.drawPlan(ctx, zoom);   // objects, windows, doors from the 3D view
    const on = this.shown();
    if (typeof SportsCalc !== 'undefined') SportsCalc.draw(ctx, zoom, on);   // masts always; the pitch grid with the results
    if (typeof ObtrusiveCalc !== 'undefined') ObtrusiveCalc.draw(ctx, zoom);
    const f = PlanEngine.factor();
    if (f && this.showDist) this._drawDist(ctx, zoom, f);
    if (typeof LightSection !== 'undefined') LightSection.drawPlan(ctx, zoom);
    if (!on || !f) { this.updateLegend(); if (f) this._drawLayouts(ctx, zoom, f); return; }
    const pm = AppState.planMarkup;
    const mode = this.display;
    for (const room of (pm.rooms || [])) {
      const r = this.results[room.id];
      if (!r || !r.res.grid) continue;
      const g = r.res.grid, wp = r.res.workplane || {};
      const top = Math.max(wp.Emax || 0, 1);
      const cur = r.sig === this.signature(room);
      if (!cur && r.res.stair) continue;                   // the steps may have moved
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(room.points[0].x, room.points[0].y);
      for (let i = 1; i < room.points.length; i++) ctx.lineTo(room.points[i].x, room.points[i].y);
      ctx.closePath(); ctx.clip();
      const L = room.kind === 'outdoor' && typeof AreaCalc !== 'undefined' ? AreaCalc.readArea(room) : RoomLighting.read(room);
      if (mode === 'fc') {
        ctx.globalAlpha = cur ? 0.5 : 0.22;
        const dxp = g.dx / f, dyp = g.dy / f, cells = r.res.stair && r.res.stair.cells;
        for (const c of cells || []) {                     // a stair: the cells themselves, so the colours end on the step lines
          ctx.fillStyle = this._color(c.E / top); ctx.beginPath();
          c.p.forEach((q, k) => (k ? ctx.lineTo(q[0] / f, -q[1] / f) : ctx.moveTo(q[0] / f, -q[1] / f))); ctx.closePath(); ctx.fill();
        }
        if (!cells) for (let j = 0; j < g.ny; j++) for (let i = 0; i < g.nx; i++) {
          const v = g.values[j * g.nx + i];
          if (v == null) continue;
          ctx.fillStyle = this._color(v / top);
          const gx = g.x0 + i * g.dx, gy = g.y0 + j * g.dy;           // metres, y up (cell lower-left)
          ctx.fillRect(gx / f, -(gy + g.dy) / f, dxp + 0.5, dyp + 0.5);
        }
        ctx.globalAlpha = 1;
        this._contour(ctx, g, f, L.em, zoom, false);
        this._contour(ctx, g, f, L.em * L.uo, zoom, true);
      } else {
        ctx.globalAlpha = cur ? 1 : 0.45;
        if (mode === 'iso' || mode === 'isoval') this._isoLines(ctx, g, f, zoom, L.em);
        if (mode === 'val' || mode === 'isoval') this._values(ctx, g, f, zoom, mode === 'isoval');
        ctx.globalAlpha = 1;
      }
      ctx.restore();
      if (this.showWalls) this._drawWalls(ctx, zoom, f, room, r.res, cur);
    }
    if (typeof AreaCalc !== 'undefined') AreaCalc.draw(ctx, zoom);
    if (typeof EmergCalc !== 'undefined') EmergCalc.draw(ctx, zoom);
    this.updateLegend();
    this._drawLayouts(ctx, zoom, f);
  },

  // The suggested layout being looked at, as ghosts.
  _drawLayouts(ctx, zoom, f) {
    for (const room of (AppState.planMarkup.rooms || [])) {
      const lay = this.layouts[room.id];
      if (!lay || !lay.cands[lay.sel]) continue;
      ctx.save();
      ctx.strokeStyle = '#1d4ed8'; ctx.fillStyle = 'rgba(29,78,216,0.18)'; ctx.lineWidth = 1.5 / zoom;
      const r = Math.max(0.15 / f, 5 / zoom);
      for (const [x, y] of lay.cands[lay.sel].positions) {
        ctx.beginPath(); ctx.arc(x / f, -y / f, r, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      }
      ctx.restore();
    }
  },

  // ─── Legend (over the canvas, Lighting tab only) ───
  // Each zone is coloured from 0 lx (blue) to its own maximum (red), so the
  // legend reads the selected zone — or, with none selected, the first one
  // with a result on this floor.
  _legendZone() {
    const pm = AppState.planMarkup;
    const has = (r) => {
      const a = this.results[r.id], e = this.results['em:' + r.id];
      return (a && (a.res.grid || a.res.profile || a.res.horizontal)) || (r.kind === 'escape' && e && e.res.profile);
    };
    const rooms = (pm.rooms || []).filter(has);
    const sel = rooms.find(r => PlanMarkup.selectedIds.has(r.id));
    return { zone: sel || rooms[0] || null, picked: !!sel, many: rooms.length > 1 };
  },

  updateLegend() {
    const stage = document.getElementById('plan-stage');
    if (!stage) return;
    let el = document.getElementById('plan-legend');
    const { zone, picked, many } = this.shown() ? this._legendZone() : { zone: null };
    if (!zone) { if (el) el.hidden = true; this._legendKey = ''; return; }
    if (!el) {
      el = document.createElement('div');
      el.id = 'plan-legend'; el.className = 'plan-legend';
      el.setAttribute('role', 'group'); el.setAttribute('aria-label', 'Lighting legend');
      stage.appendChild(el);
    }
    const r = this.results[zone.id], e = this.results['em:' + zone.id];
    const fmt = (v) => v >= 100 ? Math.round(v) : v >= 10 ? v.toFixed(0) : v.toFixed(1);
    const dot = (c, t) => `<span class="plan-legend-dot" style="background:${c}"></span>${t}`;
    let body, title;
    const name = escHtml(zone.name || 'Zone');
    if (zone.kind === 'escape') {
      title = `Escape route — ${name}`;
      body = `<div class="plan-legend-rows">${dot('#16a34a', '≥ 1 lx on the centre line')}${dot('#f59e0b', '0.5 – 1 lx')}${dot('#dc2626', 'below 0.5 lx')}</div>`;
    } else if (zone.kind === 'perimeter') {
      const L = AreaCalc.readPerim(zone);
      title = `Fence — ${name}`;
      body = `<div class="plan-legend-rows">${dot('#16a34a', `Ev ≥ ${L.evMin} lx`)}${dot('#dc2626', `below ${L.evMin} lx`)}</div>`;
    } else if (zone.kind === 'obtrusive') {
      const lim = ObtrusiveCalc.limit(zone);
      title = `Obtrusive light — ${name}`;
      body = `<div class="plan-legend-rows">${dot('#16a34a', `${lim.label} ≤ ${lim.v} ${lim.unit}`)}${dot('#dc2626', `above ${lim.v} ${lim.unit}`)}</div>`;
    } else if (zone.kind === 'sports') {
      const hz = r.res.horizontal, L = SportsCalc.read(zone);
      const top = Math.max(hz.Emax || 0, 1);
      const tick = (v, label) => v > 0 && v <= top ? `<span class="plan-legend-mark" style="left:${(v / top * 100).toFixed(1)}%" title="${escHtml(label)}"></span>` : '';
      title = `Pitch illuminance Ēh — ${name}`;
      body = `<div class="plan-legend-bar" aria-hidden="true">${tick(L.em, 'Target Ēh')}${tick(L.em * L.u2, 'Required Emin')}</div>
        <div class="plan-legend-scale"><span>0</span><span>${fmt(top / 2)}</span><span>${fmt(top)} lx</span></div>
        <small>Ēh ${fmt(hz.Eav)} lx · U₂ ${hz.U2.toFixed(2)} · target ${fmt(L.em)} lx, U₂ ${L.u2}${r.sig === this.signature(zone) ? '' : ' · out of date'}</small>`;
    } else if (this.display !== 'fc' && r.res.grid) {
      const res = r.res, wp = res.workplane || {}, g = res.grid;
      const L = zone.kind === 'outdoor' ? AreaCalc.readArea(zone) : RoomLighting.read(zone);
      const st = this._isoSet(g, L.em), vs = this._valueStride(g);
      title = `${zone.kind === 'outdoor' ? 'Ground' : 'Work plane'} illuminance — ${name}`;
      const rows = [];
      if (this.display !== 'val') {
        rows.push(`<span><span class="plan-legend-line"></span>Isolux line every ${fmt(st.step)} lx</span>`);
        rows.push(`<span><span class="plan-legend-line target"></span>Target Ēm ${fmt(L.em)} lx</span>`);
      }
      if (this.display !== 'iso') rows.push(`<span>Values in lx every ${fmt(Math.max(vs.sx, Math.ceil(vs.sy * g.dy / g.dx)) * g.dx)} m</span>`);
      body = `<div class="plan-legend-rows">${rows.join('')}</div>
        <small>Grid ${wp.step} m · Ēm ${fmt(wp.Em || 0)} lx · Emin ${fmt(wp.Emin || 0)} lx · Emax ${fmt(wp.Emax || 0)} lx${r.sig === this.signature(zone) ? '' : ' · out of date'}</small>`;
    } else {
      const res = r.res, wp = res.workplane || {};
      const top = Math.max(wp.Emax || 0, 1);
      const L = zone.kind === 'outdoor' ? AreaCalc.readArea(zone) : RoomLighting.read(zone);
      const tick = (v, label) => v > 0 && v <= top ? `<span class="plan-legend-mark" style="left:${(v / top * 100).toFixed(1)}%" title="${escHtml(label)}"></span>` : '';
      title = `${zone.kind === 'outdoor' ? 'Ground' : 'Work plane'} illuminance — ${name}`;
      body = `<div class="plan-legend-bar" aria-hidden="true">${tick(L.em, 'Target Ēm')}${tick(L.em * L.uo, 'Required Emin')}</div>
        <div class="plan-legend-scale"><span>0</span><span>${fmt(top / 2)}</span><span>${fmt(top)} lx</span></div>
        <div class="plan-legend-rows"><span><span class="plan-legend-line"></span>Target Ēm ${fmt(L.em)} lx</span>
          <span><span class="plan-legend-line dashed"></span>Required Emin ${fmt(L.em * L.uo)} lx</span></div>
        <small>Grid ${wp.step} m · Ēm ${fmt(wp.Em || 0)} lx · Emin ${fmt(wp.Emin || 0)} lx${r.sig === this.signature(zone) ? '' : ' · out of date'}</small>`;
    }
    const foot = many && !picked ? '<small>Each zone has its own scale — select one to read it.</small>' : '';
    const html = `<div class="plan-legend-title">${title}</div>${body}${foot}`;
    if (html !== this._legendKey) { el.innerHTML = html; this._legendKey = html; }
    el.hidden = false;
  },

  // Marching squares on cell centres at one level → segments [[x0, y0], [x1, y1]] in plan px.
  _segs(g, f, level) {
    const out = [];
    const at = (i, j) => { const v = g.values[j * g.nx + i]; return v == null ? NaN : v; };
    const X = (i) => (g.x0 + (i + 0.5) * g.dx) / f, Y = (j) => -(g.y0 + (j + 0.5) * g.dy) / f;
    const lerp = (a, b, va, vb) => a + (b - a) * ((level - va) / (vb - va));
    for (let j = 0; j + 1 < g.ny; j++) for (let i = 0; i + 1 < g.nx; i++) {
      const v = [at(i, j), at(i + 1, j), at(i + 1, j + 1), at(i, j + 1)];
      if (v.some(Number.isNaN)) continue;
      const pts = [];
      const edge = (a, b, ax, ay, bx, by) => {
        if ((v[a] < level) !== (v[b] < level)) pts.push([lerp(ax, bx, v[a], v[b]), lerp(ay, by, v[a], v[b])]);
      };
      const x0 = X(i), x1 = X(i + 1), y0 = Y(j), y1 = Y(j + 1);
      edge(0, 1, x0, y0, x1, y0); edge(1, 2, x1, y0, x1, y1); edge(2, 3, x1, y1, x0, y1); edge(3, 0, x0, y1, x0, y0);
      if (pts.length === 2) out.push([pts[0], pts[1]]);
      else if (pts.length === 4) out.push([pts[0], pts[1]], [pts[2], pts[3]]);
    }
    return out;
  },

  _contour(ctx, g, f, level, zoom, dashed) {
    if (!(level > 0)) return;
    ctx.save();
    ctx.strokeStyle = dashed ? 'rgba(17,24,39,0.7)' : '#111827';
    ctx.lineWidth = 1.2 / zoom;
    if (dashed) ctx.setLineDash([5 / zoom, 4 / zoom]);
    ctx.beginPath();
    for (const [a, b] of this._segs(g, f, level)) { ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); }
    ctx.stroke();
    ctx.restore();
  },

  // Isolux levels for a result grid: every `step` lx between its lowest and highest
  // point (step = isoStep, or a 1-2-5 value giving about eight lines), plus the target.
  _isoSet(g, target) {
    let lo = Infinity, hi = -Infinity;
    for (const v of g.values) if (v != null) { if (v < lo) lo = v; if (v > hi) hi = v; }
    if (!(hi > lo)) return { step: this.isoStep || 100, levels: [] };
    const step = this.isoStep > 0 ? this.isoStep : PhotoView._nice((hi - lo) / 8);
    const levels = [];
    for (let L = Math.floor(lo / step + 1) * step; L < hi && levels.length < 60; L += step) levels.push(+L.toFixed(6));
    if (target > lo && target < hi && !levels.some(L => Math.abs(L - target) < 1e-6)) levels.push(target);
    return { step, levels: levels.sort((a, b) => a - b) };
  },

  _halo(ctx, text, x, y, zoom, color) {
    ctx.lineWidth = 3 / zoom; ctx.strokeStyle = 'rgba(255,255,255,0.92)'; ctx.lineJoin = 'round';
    ctx.strokeText(text, x, y);
    ctx.fillStyle = color; ctx.fillText(text, x, y);
  },

  // Labelled isolux lines; the target level drawn heavier in blue.
  _isoLines(ctx, g, f, zoom, target) {
    const { levels } = this._isoSet(g, target);
    const placed = [], gap = 120 / zoom;
    ctx.save();
    ctx.lineCap = 'round';
    const lines = levels.map(L => ({ L, segs: this._segs(g, f, L), tgt: Math.abs(L - target) < 1e-6 }));
    for (const ln of lines) {
      ctx.strokeStyle = ln.tgt ? '#0b63b6' : '#111827';
      ctx.lineWidth = (ln.tgt ? 2.4 : 1.1) / zoom;
      ctx.beginPath();
      for (const [a, b] of ln.segs) { ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); }
      ctx.stroke();
    }
    ctx.font = `600 ${11 / zoom}px system-ui, sans-serif`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    // target first, so it always gets a label; up to three per line, spread out
    for (const ln of lines.slice().sort((a, b) => b.tgt - a.tgt)) {
      let n = 0;
      const stride = Math.max(1, Math.floor(ln.segs.length / 12));
      for (let k = Math.floor(stride / 2); k < ln.segs.length && n < 3; k += stride) {
        const [a, b] = ln.segs[k], x = (a[0] + b[0]) / 2, y = (a[1] + b[1]) / 2;
        if (placed.some(q => Math.hypot(q[0] - x, q[1] - y) < gap)) continue;
        placed.push([x, y]); n++;
        this._halo(ctx, PhotoView._num(ln.L), x, y, zoom, ln.tgt ? '#0b63b6' : '#111827');
      }
    }
    ctx.restore();
  },

  // Grid points to print: every n-th, so neighbouring values sit at least 34 px apart on screen.
  // Among isolux lines the values are spread further (48 px), so both stay readable.
  _valueStride(g, zoom) {
    const z = zoom || (PlanEngine.view && PlanEngine.view.zoom) || 1, f = PlanEngine.factor() || 1;
    const gap = this.display === 'isoval' ? 48 : 34;
    return { sx: Math.max(1, Math.ceil(gap / (g.dx / f * z))), sy: Math.max(1, Math.ceil(18 / (g.dy / f * z))) };
  },

  _values(ctx, g, f, zoom, withLines) {
    const { sx, sy } = this._valueStride(g, zoom);
    const step = Math.max(sx, Math.ceil(sy * g.dy / g.dx));     // square spacing
    ctx.save();
    ctx.font = `${10 / zoom}px ui-monospace, Consolas, monospace`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    const o = Math.floor(step / 2);
    for (let j = o; j < g.ny; j += step) for (let i = o; i < g.nx; i += step) {
      const v = g.values[j * g.nx + i];
      if (v == null) continue;
      const x = (g.x0 + (i + 0.5) * g.dx) / f, y = -(g.y0 + (j + 0.5) * g.dy) / f;
      this._halo(ctx, String(Math.round(v)), x, y, zoom, withLines ? '#4b5563' : '#111827');
    }
    ctx.restore();
  },

  // ─── Light distribution of each fitting (top view of its photometric solid) ───
  // The fitting's photometric frame in plan metres (y up), as the engine builds it:
  // rows = C0, C90 and up. A wall fitting faces into the room from its nearest wall.
  _planFrame(el, f) {
    const pr = el.props || {}, D = Math.PI / 180;
    if (pr.mount === 'wall') {
      const room = (AppState.planMarkup.rooms || []).find(r => r.points && r.points.length >= 3 && PlanEngine._pointInPoly({ x: el.x, y: el.y }, r.points));
      if (room) {
        const P = room.points.map(p => [p.x * f, -p.y * f]), c = [el.x * f, -el.y * f];
        let best = Infinity, nIn = [0, 1];
        P.forEach((a, i) => {
          const b = P[(i + 1) % P.length], L = Math.hypot(b[0] - a[0], b[1] - a[1]);
          if (L < 1e-9) return;
          const u = [(b[0] - a[0]) / L, (b[1] - a[1]) / L];
          const t = Math.min(Math.max((c[0] - a[0]) * u[0] + (c[1] - a[1]) * u[1], 0), L);
          const q = [a[0] + u[0] * t, a[1] + u[1] * t], d = Math.hypot(c[0] - q[0], c[1] - q[1]);
          if (d < best) {
            best = d;
            let n = [-u[1], u[0]];
            const probe = { x: (q[0] + n[0] * 0.05) / f, y: -(q[1] + n[1] * 0.05) / f };
            if (!PlanEngine._pointInPoly(probe, room.points)) n = [-n[0], -n[1]];
            nIn = n;
          }
        });
        const th = Math.min(Math.max(Number(pr.wallAim) || 0, 0), 180) * D;
        const ey0 = [nIn[0], nIn[1], 0];
        return [[nIn[1], -nIn[0], 0], [ey0[0] * Math.cos(th), ey0[1] * Math.cos(th), Math.sin(th)],
          [-ey0[0] * Math.sin(th), -ey0[1] * Math.sin(th), Math.cos(th)]];
      }
    }
    // outdoors (in no room): the pose the area calculation uses — on an outside wall it faces out
    if (typeof AreaCalc !== 'undefined' && AreaCalc._isOutdoorLight(el)) {
      const P = AreaCalc.pose(el, f), r = P.rotate * D, th = P.tilt * D, ey0 = [-Math.sin(r), Math.cos(r), 0];
      return [[Math.cos(r), Math.sin(r), 0], [ey0[0] * Math.cos(th), ey0[1] * Math.cos(th), Math.sin(th)],
        [-ey0[0] * Math.sin(th), -ey0[1] * Math.sin(th), Math.cos(th)]];
    }
    const ph0 = PhotoLib.get(pr.photoId);
    const a = -((el.rotation || 0) + (ph0 && ph0.lengthAxis === 'C90' ? 90 : 0)) * D;   // C90 along the length: turn the web 90°
    return [[Math.cos(a), Math.sin(a), 0], [-Math.sin(a), Math.cos(a), 0], [0, 0, 1]];
  },

  // Flux scale of one fitting against its web (rated lumens override × flux %).
  _fluxScale(el, ph) {
    const pr = el.props || {};
    const lm = Number(pr.lumens) > 0 ? Number(pr.lumens) : ph.lumens;
    const pct = pr.fluxPct != null && pr.fluxPct !== '' ? Number(pr.fluxPct) : 100;
    return (lm / (ph.lumens || 1)) * Math.max(pct, 0) / 100;
  },

  _distFittings() {
    return (AppState.planMarkup.elements || []).filter(el => {
      const def = PLAN_DEFS.element(el.type);
      const k = el.props && el.props.kind;
      return def && def.group === 'Lighting' && k !== 'floodlight' && k !== 'area' && PhotoLib.get(el.props.photoId);
    });
  },

  // Every fitting on the floor to one scale: the widest-reaching one is drawn 1.2 m across its
  // furthest throw, so a stronger or wider fitting reads bigger than its neighbours.
  _drawDist(ctx, zoom, f) {
    const items = [];
    let maxR = 0;
    for (const el of this._distFittings()) {
      const ph = PhotoLib.get(el.props.photoId), F = this._planFrame(el, f), k = this._fluxScale(el, ph);
      const key = JSON.stringify([F.map(r => r.map(v => +v.toFixed(4))), k]);
      let c = this._distCache.get(el.id);
      if (!c || c.key !== key || c.ph !== ph || c.cd !== ph.cd) {
        c = { key, ph, cd: ph.cd, pts: PhotoView.outline(ph, F).map(([x, y]) => [x * k, y * k]) };
        this._distCache.set(el.id, c);
      }
      for (const [x, y] of c.pts) maxR = Math.max(maxR, Math.hypot(x, y));
      items.push({ el, F, pts: c.pts });
    }
    if (!(maxR > 0)) return;
    const s = 1.2 / maxR / f;            // cd·m → plan px
    ctx.save();
    ctx.fillStyle = 'rgba(245,158,11,0.14)'; ctx.strokeStyle = 'rgba(180,83,9,0.9)';
    for (const it of items) {
      const { el, pts, F } = it;
      ctx.lineWidth = 1.2 / zoom;
      ctx.beginPath();
      pts.forEach(([x, y], i) => (i ? ctx.lineTo(el.x + x * s, el.y - y * s) : ctx.moveTo(el.x + x * s, el.y - y * s)));
      ctx.closePath(); ctx.fill(); ctx.stroke();
      // C0 direction, where it lies in the plan
      const hx = F[0][0], hy = F[0][1], hl = Math.hypot(hx, hy);
      if (hl > 0.3) {
        const L = 16 / zoom, ux = hx / hl, uy = -hy / hl, tx = el.x + ux * L, ty = el.y + uy * L, a = 5 / zoom;
        ctx.lineWidth = 1 / zoom;
        ctx.beginPath(); ctx.moveTo(el.x, el.y); ctx.lineTo(tx, ty);
        ctx.moveTo(tx, ty); ctx.lineTo(tx - ux * a - uy * a * 0.6, ty - uy * a + ux * a * 0.6);
        ctx.moveTo(tx, ty); ctx.lineTo(tx - ux * a + uy * a * 0.6, ty - uy * a - ux * a * 0.6);
        ctx.stroke();
      }
    }
    ctx.restore();
  },
};
