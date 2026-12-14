// ─── PlanMvNet — MV networks on the site plan ───
// Each connected group of MV routes (with the substations, RMUs, minisubs and
// joints they join) is one network: a **ring** when it closes a loop, else a
// **radial**. Everything here is derived from the drawn plan on each call and
// never stored, except a typed network name (settings.mvNet.names, keyed by
// the network's supply element) and the "Colour the plan by MV network"
// switch (settings.mvNet.colour).
//
// The walk starts at the network's supply: a substation, else an RMU at the
// end of a line (the MV intake), else any RMU, else the first minisub (the one
// no other minisub feeds, then Demand order). It never walks on past an
// element marked as the open point (props.openPoint on an RMU or minisub), so
// a ring splits where it is open, not wherever the walk happens to meet.
// PlanSync._walkMvFeeds takes each minisub's MV "fed from", length and cable
// from here, so the plan, Demand and the network overview agree.
const PlanMvNet = {
  PALETTE: ['#1d4ed8', '#c2410c', '#047857', '#7e22ce', '#0e7490', '#b45309', '#be185d', '#4d7c0f', '#334155', '#9f1239'],
  NODE_TYPES: ['substation', 'rmu', 'minisub'],   // the named plant in a network path; anything else an MV route joins (a joint) is walked through
  focus: null,      // network key hovered in the MV networks panel (session): the others dim
  pinned: null,     // network key clicked in the panel (session)
  _cache: null,

  // ── Pure: the networks of a drawn plan ──
  // opts: { elements, routes, rank(el, compEls) → sort key (lower = more likely the supply when no plant feeds it),
  //         lenM(route) → m, names: { [supplyElId]: name }, kvaOf(el) → kVA | null }
  build(opts) {
    const els = opts.elements || [], byId = {};
    for (const e of els) byId[e.id] = e;
    const adj = {}, mvRoutes = [];
    for (const r of opts.routes || []) {
      if (r.type !== 'mv' || !r.fromId || !r.toId || !byId[r.fromId] || !byId[r.toId] || r.fromId === r.toId) continue;
      mvRoutes.push(r);
      (adj[r.fromId] = adj[r.fromId] || []).push({ other: r.toId, route: r });
      (adj[r.toId] = adj[r.toId] || []).push({ other: r.fromId, route: r });
    }
    const lenM = opts.lenM || (() => 0), rank = opts.rank || (() => 0), names = opts.names || {};
    const isOpen = (id) => { const e = byId[id]; return !!(e && e.props && e.props.openPoint && (e.type === 'rmu' || e.type === 'minisub')); };
    const nameOf = (id) => (byId[id] && byId[id].name) || id;
    // A substation is where feeders start, so it splits the networks: each group of everything else joined
    // by MV routes is one network, and the substations it touches are its supplies.
    const isSub = (id) => byId[id].type === 'substation';
    const seen = new Set(), nets = [];
    const starts = [];
    for (const r of mvRoutes) for (const id of [r.fromId, r.toId]) if (!isSub(id)) starts.push(id);
    for (const start of starts) {
      if (seen.has(start)) continue;
      const comp = [], stack = [start]; seen.add(start);
      while (stack.length) {
        const id = stack.pop(); comp.push(id);
        for (const e of adj[id]) if (!isSub(e.other) && !seen.has(e.other)) { seen.add(e.other); stack.push(e.other); }
      }
      const inComp = new Set(comp), supSet = new Set(), routeIds = new Set();
      for (const id of comp) for (const e of adj[id]) { routeIds.add(e.route.id); if (isSub(e.other)) supSet.add(e.other); }
      const compEls = comp.map(id => byId[id]);
      const ring = routeIds.size >= comp.length + supSet.size;   // a connected graph with as many edges as nodes closes a loop
      // The supply: a substation, else an RMU at the end of a line, else any RMU, else a minisub by rank.
      const byName = (a, b) => String(a.name || '').localeCompare(String(b.name || ''), undefined, { numeric: true }) || String(a.id).localeCompare(String(b.id));
      const subs = [...supSet].map(id => byId[id]).sort(byName);
      const rmus = compEls.filter(e => e.type === 'rmu').sort(byName);
      const leafRmus = rmus.filter(e => adj[e.id].length === 1 && !isOpen(e.id));
      const mss = compEls.filter(e => e.type === 'minisub');
      let root = subs[0] || leafRmus[0] || rmus.find(e => !isOpen(e.id)) || null;
      if (!root) {
        const ranked = mss.slice().sort((a, b) => { const ka = rank(a, compEls), kb = rank(b, compEls); return ka < kb ? -1 : ka > kb ? 1 : 0; });
        root = ranked[0] || compEls[0];
      }
      // The network's key (what a typed name is stored against): its supply, and from a substation the first of its feeder routes.
      const outIds = isSub(root.id) ? adj[root.id].filter(e => comp.includes(e.other)).map(e => e.route.id).sort() : [];
      const key = outIds.length ? root.id + '/' + outIds[0] : root.id;
      // Breadth-first from the supply; an open point is reached but not walked past.
      const info = {}, order = [root.id], children = { [root.id]: [] };
      info[root.id] = { parent: null, via: null, depth: 0 };
      const q = [root.id];
      while (q.length) {
        const id = q.shift();
        if (id !== root.id && isOpen(id)) continue;
        for (const e of adj[id]) {
          if (info[e.other]) continue;
          if (isSub(e.other) && e.other !== root.id) continue;      // another substation: a tie to it, not walked into
          if (!isSub(e.other) && !inComp.has(e.other)) continue;    // the substation's other feeders are other networks
          info[e.other] = { parent: id, via: e.route, depth: info[id].depth + 1 };
          (children[id] = children[id] || []).push(e.other); children[e.other] = children[e.other] || [];
          order.push(e.other); q.push(e.other);
        }
      }
      // Each minisub's MV feed: the nearest minisub back towards the supply (null = straight from the supply),
      // the length from there and the cable of the first route leaving it (what Demand's minisub row holds).
      const feeds = {};
      for (const id of order) {
        const el = byId[id]; if (!el || el.type !== 'minisub' || id === root.id) continue;
        let cur = id, len = 0, cable = '', via = info[id].via;
        while (info[cur].parent != null) {
          const step = info[cur].via; len += lenM(step) || 0; cable = step.cableType || cable;
          cur = info[cur].parent;
          if (byId[cur].type === 'minisub') break;
        }
        feeds[id] = { parent: byId[cur].type === 'minisub' ? cur : null, len: +len.toFixed(2), cable, via: via && via.id, fromSupply: byId[cur].type !== 'minisub' };
      }
      if (root.type === 'minisub') feeds[root.id] = { parent: null, len: 0, cable: '', via: adj[root.id][0] ? adj[root.id][0].route.id : null, fromSupply: false, root: true };
      // The legs: every path from the supply to a leaf of the walk, plant only. On a ring split at one place the
      // two legs read as one line: out along the first to the open point ‖ back along the second to the supply.
      const plant = (path) => path.filter(id => this.NODE_TYPES.includes(byId[id].type));
      const leaves = order.filter(id => id !== root.id && !(children[id] || []).length);
      const pathTo = (id) => { const p = []; for (let c = id; c != null; c = info[c].parent) p.unshift(c); return p; };
      let legs = leaves.map(pathTo).map(plant).filter(p => p.length > 1);
      const openIds = comp.filter(isOpen);
      legs.sort((a, b) => (openIds.includes(b[b.length - 1]) - openIds.includes(a[a.length - 1])) || (order.indexOf(a[1]) - order.indexOf(b[1])));
      const unreached = comp.filter(id => !info[id]);                       // only past an open point at the far end of a radial
      let path;
      if (ring && legs.length === 2 && legs[0][1] !== legs[1][1]) {
        path = { parts: [legs[0], legs[1].slice().reverse()], ringBack: true };
      } else path = { parts: legs.length ? legs : [plant([root.id])], ringBack: false };
      // Minisubs in network order, each tagged A1, A2 … (along the path as read).
      const msOrder = [];
      for (const part of path.parts) for (const id of part) if (byId[id].type === 'minisub' && !msOrder.includes(id)) msOrder.push(id);
      for (const id of order) if (byId[id].type === 'minisub' && !msOrder.includes(id)) msOrder.push(id);
      for (const id of unreached) if (byId[id].type === 'minisub' && !msOrder.includes(id)) msOrder.push(id);
      const kvaOf = opts.kvaOf || (() => null);
      let installed = 0, kvaKnown = false;
      for (const id of msOrder) { const k = kvaOf(byId[id]); if (k > 0) { installed += k; kvaKnown = true; } }
      const volt = (() => { const v = subs[0] && subs[0].props && String(subs[0].props.voltage || ''); const m = v && v.match(/^\s*([\d.,]+)/); return m ? m[1].replace(',', '.') + ' kV' : ''; })();
      nets.push({
        key, root: root.id, supply: root.type === 'minisub' ? null : root.id, supplies: subs.map(e => e.id), ring, elIds: comp, routeIds: [...routeIds],
        minisubs: msOrder, openIds, feeds, info, path, installedKva: kvaKnown ? Math.round(installed) : null, voltage: volt,
        firstRank: Math.min(...msOrder.map(id => { const k = rank(byId[id], compEls); return Array.isArray(k) ? k[k.length - 1] : k; }), Infinity),
        pathText: path.parts.map(p => p.map(nameOf).join(' → ')).join(' ‖ '),
      });
    }
    // Stable letters: by supply name (networks from a substation / RMU first), then the first minisub's Demand order.
    nets.sort((a, b) => ((a.supply ? 0 : 1) - (b.supply ? 0 : 1)) || (a.supply && b.supply ? String(nameOf(a.supply)).localeCompare(String(nameOf(b.supply)), undefined, { numeric: true }) : 0)
      || (a.firstRank - b.firstRank) || String(a.key).localeCompare(String(b.key)));
    const byEl = {}, byRoute = {};
    nets.forEach((n, i) => {
      n.letter = this.letter(i);
      n.colour = this.PALETTE[i % this.PALETTE.length];
      n.defaultName = (n.ring ? 'Ring ' : 'Radial ') + n.letter;
      n.name = (names[n.key] || '').trim() || n.defaultName;
      n.tags = {};
      n.minisubs.forEach((id, j) => { n.tags[id] = n.letter + (j + 1); });
      for (const id of n.elIds) byEl[id] = n;
      for (const id of n.supplies) if (!byEl[id]) byEl[id] = n;
      for (const id of n.routeIds) byRoute[id] = n;
    });
    const noMv = els.filter(e => e.type === 'minisub' && !adj[e.id]);
    return { nets, byEl, byRoute, noMv };
  },

  letter(i) { let s = ''; i += 1; while (i > 0) { const r = (i - 1) % 26; s = String.fromCharCode(65 + r) + s; i = Math.floor((i - 1) / 26); } return s; },

  // ── The project's networks (cached by what they depend on) ──
  current() {
    const pm = typeof AppState !== 'undefined' && AppState.planMarkup;
    if (!pm || ((pm.settings && pm.settings.domain) || 'retic') === 'building') return { nets: [], byEl: {}, byRoute: {}, noMv: [] };
    const routes = (pm.routes || []).filter(r => r.type === 'mv');
    const ends = new Set(); for (const r of routes) { ends.add(r.fromId); ends.add(r.toId); }
    const els = (pm.elements || []).filter(e => this.NODE_TYPES.includes(e.type) || ends.has(e.id));
    const R = AppState.reticulation, res = AppState.reticResults;
    const names = (pm.settings.mvNet && pm.settings.mvNet.names) || {};
    const sig = JSON.stringify([els.map(e => [e.id, e.type, e.name, e.reticId, !!(e.props && e.props.openPoint), e.props && e.props.voltage]),
      routes.map(r => [r.id, r.fromId, r.toId, r.cableType, (r.points || []).length, r.points && r.points.length ? r.points[0].x + r.points[r.points.length - 1].y : 0]),
      names, R ? R.minisubs.map(m => [m.id, m.mvFedFrom, m.txTypeId]) : [], res ? res.minisubs : null, pm.scale && pm.scale.factor]);
    if (this._cache && this._cache.sig === sig) return this._cache.val;
    const val = this.build({ elements: els, routes, names, rank: (el, compEls) => this._rank(el, compEls), lenM: (r) => this._lenM(r), kvaOf: (el) => this._kva(el) });
    this._cache = { sig, val };
    return val;
  },
  invalidate() { this._cache = null; },
  _row(el) { const R = AppState.reticulation; return el && el.reticId && R ? R.minisubs.find(m => m.id === el.reticId) || null : null; },
  // Without a substation or RMU the supply is the minisub no other minisub of the network feeds (a choice made in Demand stays), then Demand order.
  _rank(el, compEls) {
    const R = AppState.reticulation, row = this._row(el);
    if (!row || !R) return [2, 1e9];
    const inComp = new Set(compEls.map(e => e.reticId).filter(Boolean));
    return [inComp.has(row.mvFedFrom) ? 1 : 0, R.minisubs.indexOf(row)];
  },
  _lenM(r) {
    const f = AppState.planMarkup.scale && AppState.planMarkup.scale.factor;
    return f && AppState.planRoutePx ? AppState.planRoutePx(r) * f : 0;
  },
  _kva(el) {
    const row = this._row(el); if (!row || typeof Retic === 'undefined' || !Retic._minisubTx) return null;
    const res = AppState.reticResults, r = res && res.minisubs && res.minisubs.find(x => x.minisubId === row.id);
    const tx = Retic._minisubTx(row, r ? r.totalKVA : 0);
    return tx ? tx.kva : null;
  },

  // ── Settings ──
  settings() {
    const s = AppState.planMarkup.settings;
    if (!s.mvNet || typeof s.mvNet !== 'object') s.mvNet = {};
    if (!s.mvNet.names || typeof s.mvNet.names !== 'object') s.mvNet.names = {};
    return s.mvNet;
  },
  // The plan is coloured by network in the MV networks mode, and on the MV layer, unless the switch is off.
  colourOn() {
    if (typeof AppState === 'undefined' || !AppState.planMarkup) return false;
    const s = AppState.planMarkup.settings || {};
    if ((s.domain || 'retic') === 'building' || (s.mvNet && s.mvNet.colour === false)) return false;
    if (typeof PlanMarkup === 'undefined' || PlanMarkup.context !== 'plan') return false;
    if (PlanMarkup.mode === 'mv') return true;
    const L = typeof PlanLayers !== 'undefined' && PlanLayers.active ? PlanLayers.active(AppState.planMarkup) : null;
    return !!(L && (L.discipline === 'mv' || L.id === 'mv'));
  },
  rename(key, name) {
    const s = this.settings();
    if ((name || '').trim()) s.names[key] = name.trim(); else delete s.names[key];
    this.invalidate();
  },

  // ── What the plan engine asks ──
  routeColour(r) {
    if (r.type !== 'mv' || !this.colourOn()) return null;
    const n = this.current().byRoute[r.id];
    return n ? n.colour : null;
  },
  elementColour(el) {
    if ((el.type !== 'minisub' && el.type !== 'rmu') || !this.colourOn()) return null;
    const n = this.current().byEl[el.id];
    return n ? n.colour : null;
  },
  // Hovering or pinning a network dims the others.
  _export: false,   // set by PlanEngine.renderExport: sheets and PNGs are never dimmed
  _hl() { return this._export ? null : (this.focus || this.pinned); },
  alphaOfRoute(r) { const k = this._hl(); if (!k || r.type !== 'mv' || !this.colourOn()) return 1; const n = this.current().byRoute[r.id]; return n && n.key === k ? 1 : 0.18; },
  alphaOfElement(el) {
    const k = this._hl(); if (!k || !this.colourOn() || !this.NODE_TYPES.includes(el.type)) return 1;
    const n = this.current().byEl[el.id]; return n && n.key === k ? 1 : 0.25;
  },

  // Drawn over the elements: open points always (they are part of the design), and with the colouring on,
  // each minisub's position tag and a dashed amber box round a minisub with no MV cable.
  draw(ctx, z) {
    const pm = AppState.planMarkup; if (!pm || ((pm.settings && pm.settings.domain) || 'retic') === 'building') return;
    const N = this.current(), u = 1 / z, on = this.colourOn();
    const half = (el) => (typeof PlanEngine !== 'undefined' ? PlanEngine.glyphHalf(el.type, el.props, el) : 12);
    const lay = (el) => (typeof PlanLayers !== 'undefined' ? PlanLayers.alpha('visibleElementTypes', PlanLayers.elementKeys(el)) : 1);
    ctx.save();
    for (const el of pm.elements) {
      if (!(el.props && el.props.openPoint) || (el.type !== 'rmu' && el.type !== 'minisub')) continue;
      const n = N.byEl[el.id], c = (on && n) ? n.colour : '#b91c1c', r = half(el) + 5 * u;
      ctx.globalAlpha = lay(el) * this.alphaOfElement(el);
      ctx.lineWidth = 2.2 * u; ctx.strokeStyle = c; ctx.fillStyle = 'rgba(255,255,255,0.55)';
      ctx.beginPath(); ctx.arc(el.x, el.y, r, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(el.x - r * 0.7, el.y + r * 0.7); ctx.lineTo(el.x + r * 0.7, el.y - r * 0.7); ctx.stroke();
      ctx.font = `600 ${10 * u}px system-ui, sans-serif`; ctx.fillStyle = c; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
      ctx.fillText('open', el.x + r + 3 * u, el.y - r * 0.6);
    }
    if (on) {
      for (const n of N.nets) {
        for (const id of n.minisubs) {
          const el = pm.elements.find(e => e.id === id); if (!el) continue;
          const h = half(el);
          ctx.globalAlpha = lay(el) * this.alphaOfElement(el);
          ctx.font = `700 ${11 * u}px system-ui, sans-serif`; ctx.fillStyle = n.colour; ctx.textAlign = 'right'; ctx.textBaseline = 'bottom';
          ctx.fillText(n.tags[id], el.x - h - 3 * u, el.y - h);
        }
      }
      for (const el of N.noMv) {
        const h = half(el) + 4 * u;
        ctx.globalAlpha = lay(el);
        ctx.strokeStyle = '#d97706'; ctx.lineWidth = 1.8 * u; ctx.setLineDash([4 * u, 3 * u]);
        ctx.strokeRect(el.x - h, el.y - h, h * 2, h * 2); ctx.setLineDash([]);
        ctx.font = `600 ${10 * u}px system-ui, sans-serif`; ctx.fillStyle = '#b45309'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
        ctx.fillText('no MV', el.x + h + 3 * u, el.y);
      }
    }
    ctx.restore();
  },

  // ── What a selected minisub / RMU / substation shows: its network, position and neighbours ──
  propsHtml(item) {
    if (!item || !this.NODE_TYPES.includes(item.type)) return '';
    const pm = AppState.planMarkup; if (((pm.settings && pm.settings.domain) || 'retic') === 'building') return '';
    const N = this.current(), n = N.byEl[item.id], esc = escHtml;
    const name = (id) => { const e = pm.elements.find(x => x.id === id); return (e && e.name) || id; };
    const row = (k, v) => `<div class="plan-demand-row"><span>${esc(k)}</span><b>${v}</b></div>`;
    if (item.type === 'substation') {   // a substation starts one network per feeder
      const fed = N.nets.filter(x => x.supplies.includes(item.id));
      if (!fed.length) return '';
      return `<div class="plan-demand mvn-block"><div class="plan-demand-title">MV networks from here</div>${fed.map(x => row(x.ring ? 'Ring' : 'Radial',
        `<button type="button" class="mvn-link mvn-chip" style="--mvc:${esc(x.colour)}" data-mvn-act="show" data-key="${esc(x.key)}">${esc(x.name)} · ${x.minisubs.length} minisub${x.minisubs.length === 1 ? '' : 's'}</button>`)).join('')}</div>`;
    }
    if (!n) {
      if (item.type !== 'minisub') return '';
      return `<div class="plan-demand mvn-block"><div class="plan-demand-title">MV network</div>${row('Supply', '<span class="mvn-warn">No MV cable drawn to it</span>')}</div>`;
    }
    const chip = `<span class="mvn-chip" style="--mvc:${esc(n.colour)}">${esc(n.name)}${n.tags[item.id] ? ' · ' + esc(n.tags[item.id]) : ''}</span>`;
    const rows = [row('Network', chip), row('Type', `${n.ring ? 'Ring' : 'Radial'}${n.voltage ? ' · ' + esc(n.voltage) : ''}`)];
    if (item.id === n.supply) rows.push(row('Supplies', `${n.minisubs.length} minisub${n.minisubs.length === 1 ? '' : 's'}`));
    else {
      const inf = n.info[item.id];
      if (inf && inf.parent != null) {
        const via = inf.via, len = via ? this._lenM(via) : 0;
        rows.push(row('MV fed from', esc(name(inf.parent)) + (len ? ` · ${Math.round(len)} m` : '') + (via && via.cableType ? ` · ${esc(via.cableType)}` : '')));
      } else if (!inf) rows.push(row('MV fed from', '<span class="mvn-warn">Not reached: past an open point</span>'));
      // On to: what it feeds on the walk, and across a link the walk did not take (the ring's open link): "(open)"
      const on = [], openNb = new Set(), inf0 = n.info[item.id] || {};
      for (const id of n.elIds) { const i = n.info[id]; if (i && i.parent === item.id) on.push(id); }
      for (const rid of n.routeIds) {
        const r = pm.routes.find(x => x.id === rid); if (!r) continue;
        const other = r.fromId === item.id ? r.toId : r.toId === item.id ? r.fromId : null;
        if (!other || on.includes(other) || other === inf0.parent) continue;
        on.push(other); openNb.add(other);
      }
      const isOpenEl = (id) => { const e = pm.elements.find(x => x.id === id); return !!(e && e.props && e.props.openPoint); };
      if (on.length) rows.push(row('MV on to', on.map(id => esc(name(id)) + (isOpenEl(id) || (openNb.has(id) && isOpenEl(item.id)) ? ' (open)' : openNb.has(id) ? ' (ring tie)' : '')).join(', ')));
    }
    if (n.ring && !n.openIds.length) rows.push(row('Open point', '<span class="mvn-warn">None set on this ring</span>'));
    else if (n.openIds.length) rows.push(row('Open point', n.openIds.map(id => esc(name(id))).join(', ')));
    const go = `<button type="button" class="plan-btn mvn-go" data-mvn-act="show" data-key="${esc(n.key)}">Show in MV networks</button>`;
    return `<div class="plan-demand mvn-block"><div class="plan-demand-title">MV network</div>${rows.join('')}${go}</div>`;
  },

  // ── The MV networks panel (Plan › MV networks mode) ──
  panelHtml() {
    const N = this.current(), s = this.settings(), esc = escHtml, pm = AppState.planMarkup;
    const name = (id) => { const e = pm.elements.find(x => x.id === id); return (e && e.name) || id; };
    const cards = N.nets.map(n => {
      const ms = n.minisubs.length;
      const meta = [n.supply ? 'From ' + esc(name(n.supply)) : 'No substation or RMU', `${ms} minisub${ms === 1 ? '' : 's'}`]
        .concat(n.installedKva != null ? [`${n.installedKva.toLocaleString('en-ZA')} kVA`] : [])
        .concat(n.ring ? [n.openIds.length ? 'open at ' + n.openIds.map(id => esc(name(id))).join(', ') : '<span class="mvn-warn">no open point</span>'] : []);
      const editing = this._editing === n.key;
      const title = editing
        ? `<input class="mvn-name-in" data-mvn-name="${esc(n.key)}" value="${esc(n.name)}" aria-label="Network name" placeholder="${esc(n.defaultName)}">`
        : `<b class="mvn-name">${esc(n.name)}</b><button type="button" class="mvn-ren" data-mvn-act="rename" data-key="${esc(n.key)}" title="Rename this network" aria-label="Rename ${esc(n.name)}">✎</button>`;
      return `<div class="mvn-card${this.pinned === n.key ? ' pinned' : ''}" data-mvn-key="${esc(n.key)}" style="--mvc:${esc(n.colour)}" tabindex="0" role="button" aria-pressed="${this.pinned === n.key}">
        <div class="mvn-head"><span class="mvn-sw"></span>${title}<span class="mvn-type">${n.ring ? 'Ring' : 'Radial'}${n.voltage ? ' · ' + esc(n.voltage) : ''}</span></div>
        <div class="mvn-meta">${meta.join(' · ')}</div>
        <div class="mvn-path">${esc(n.pathText)}</div></div>`;
    }).join('');
    const noMv = N.noMv.length ? `<div class="mvn-alert"><b>No MV supply</b><p>${N.noMv.map(e => `${esc(e.name || 'Minisub')} has no MV cable. <button type="button" class="mvn-link" data-mvn-act="locate" data-id="${esc(e.id)}">Show on plan</button>`).join('<br>')}</p></div>` : '';
    const empty = !N.nets.length && !N.noMv.length ? `<div class="pf-empty">No MV cables yet. Draw MV routes between the substation, RMUs and minisubs (Draw › Route › MV cable): each connected group becomes a network here.</div>` : '';
    const body = `<label class="mvn-toggle"><input type="checkbox" data-mvn-act="colour"${s.colour === false ? '' : ' checked'}> Colour the plan by MV network</label>${cards}${noMv}${empty}`;
    const foot = `<p class="mvn-foot">Hover a network to pick it out on the plan; click it to keep it picked. A ring's open point is set on the RMU or minisub where it is open (its Properties).</p>`;
    const count = N.nets.reduce((a, n) => a + n.minisubs.length, 0);
    return PlanUI._frame('MV networks', { right: `<span class="pf-n mvn-count">${N.nets.length} · ${count} minisub${count === 1 ? '' : 's'}</span>`, body, footer: foot });
  },
  _editing: null,
  // Panel events (bound once on the palette element by PlanUI.bindMvPanel).
  onPanelClick(e) {
    const act = e.target.closest('[data-mvn-act]');
    if (act) {
      const a = act.dataset.mvnAct;
      if (a === 'rename') { this._editing = act.dataset.key; PlanUI.renderPalette(); const i = PlanUI.paletteEl.querySelector('[data-mvn-name]'); if (i) { i.focus(); i.select(); } return true; }
      if (a === 'locate') { this._locate([act.dataset.id]); return true; }
      if (a === 'colour') return false;   // the change event handles it
      if (a === 'show') { PlanMarkup.setMode('mv'); this.pinned = act.dataset.key; PlanUI.renderPalette(); PlanEngine.requestDraw({ fg: true }); return true; }
    }
    if (e.target.closest('[data-mvn-name]')) return true;
    const card = e.target.closest('[data-mvn-key]');
    if (card) {
      const k = card.dataset.mvnKey;
      this.pinned = this.pinned === k ? null : k;
      PlanUI.renderPalette(); PlanEngine.requestDraw({ fg: true });
      return true;
    }
    return false;
  },
  onPanelChange(e) {
    if (e.target.matches('[data-mvn-act="colour"]')) {
      this.settings().colour = e.target.checked;
      if (typeof PlanMarkup !== 'undefined' && PlanMarkup.markDirty) PlanMarkup.markDirty();
      PlanEngine.requestDraw({ fg: true }); return true;
    }
    return false;
  },
  commitName(input) {
    const key = input.dataset.mvnName; this._editing = null;
    const before = (this.settings().names[key] || '');
    if (before !== input.value.trim()) {
      if (typeof PlanMarkup !== 'undefined' && PlanMarkup.snapshot) PlanMarkup.snapshot();
      this.rename(key, input.value);
      if (typeof PlanMarkup !== 'undefined' && PlanMarkup.markDirty) PlanMarkup.markDirty();
    }
    PlanUI.renderPalette(); PlanEngine.requestDraw({ fg: true });
  },
  onPanelHover(e) {
    const card = e.target.closest && e.target.closest('[data-mvn-key]');
    const k = card ? card.dataset.mvnKey : null;
    if (k !== this.focus) { this.focus = k; PlanEngine.requestDraw({ fg: true }); }
  },
  _locate(ids) {
    const pm = AppState.planMarkup, els = ids.map(id => pm.elements.find(e => e.id === id)).filter(Boolean);
    if (!els.length) return;
    PlanMarkup.selectedIds = new Set(els.map(e => e.id));
    if (PlanEngine.zoomToPoints) PlanEngine.zoomToPoints(els.map(e => ({ x: e.x, y: e.y })));
    PlanUI.renderProps(); PlanEngine.requestDraw({ fg: true });
  },

  // ── The MV networks schedule (Demand report, CSV): one row per network, then the minisubs with no MV cable ──
  scheduleRows() {
    const N = this.current(), pm = AppState.planMarkup;
    const name = (id) => { const e = pm.elements.find(x => x.id === id); return (e && e.name) || id; };
    const rows = N.nets.map(n => ({
      network: n.name, colour: n.colour, type: (n.ring ? 'Ring' : 'Radial') + (n.voltage ? ' · ' + n.voltage : ''),
      path: n.pathText, minisubs: n.minisubs.map(name), installed: n.installedKva != null ? `${n.installedKva.toLocaleString('en-ZA')} kVA` : '—',
      open: n.openIds.length ? n.openIds.map(name).join(', ') : (n.ring ? 'None set' : '—'),
      erven: this._ervenOf(n.minisubs),
    }));
    if (N.nets.length && N.noMv.length) rows.push({ network: 'None', colour: '#b45309', type: 'Not connected', path: N.noMv.map(e => e.name || 'Minisub').join(', '),
      minisubs: N.noMv.map(e => e.name || 'Minisub'), installed: (() => { let t = 0, k = false; for (const e of N.noMv) { const v = this._kva(e); if (v > 0) { t += v; k = true; } } return k ? `${Math.round(t).toLocaleString('en-ZA')} kVA` : '—'; })(), open: '—', erven: this._ervenOf(N.noMv.map(e => e.id)), none: true });
    return rows;
  },

  // The erven a set of minisubs supplies at MV (PlanMvErf), e.g. "Erf 1204 (MV), Erf 1205 (MV)"; '—' when none.
  _ervenOf(msIds) {
    if (typeof PlanMvErf === 'undefined') return '—';
    const pm = AppState.planMarkup, seen = [];
    for (const id of msIds) { const ms = pm.elements.find(e => e.id === id), erf = ms && PlanMvErf.erfOf(ms); if (erf && PlanMvErf.isMv(erf) && !seen.includes(erf)) seen.push(erf); }
    return seen.length ? seen.map(e => PlanMvErf.erfLabel(e) + ' (MV)').join(', ') : '—';
  },

  // ── Issues: a ring with no open point, a minisub with no MV cable ──
  issues() {
    const out = [], N = this.current();
    for (const n of N.nets) if (n.ring && !n.openIds.length) {
      out.push({ key: 'mvnet-open:' + n.key, sev: 'warn', text: `${n.name} is a ring with no open point: set "Open point" on the RMU or minisub where it is open`, go: 'plan:' + n.root });
    }
    // only once MV is drawn on the plan at all: a project that keeps MV off the plan is not flooded
    if (N.nets.length) for (const el of N.noMv) out.push({ key: 'mvnet-nomv:' + el.id, sev: 'warn', text: `${el.name || 'Minisub'} has no MV cable drawn to it`, go: 'plan:' + el.id });
    return out;
  },
};
if (typeof module !== 'undefined' && module.exports) module.exports = PlanMvNet;
