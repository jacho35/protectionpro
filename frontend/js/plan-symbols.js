/* ProtectionPro — Plan Markup device symbols.
 *
 * Glyph shapes replicated from the source apps so the markup canvas reads the
 * same as the originals: reticulation symbols from Retic Builder Pro's site-
 * plan renderer (kiosk = labelled filled box, minisub = diagonally-split
 * transformer box, erf = ✕, pole/rmu/manhole = lettered discs), and building
 * symbols from Distribution Designer Pro's `_seDefaultElements` (socket = disc
 * with a stub, switch = disc + angled throw, DB = rectangle, isolator, light =
 * disc with a cross, etc.).
 *
 * Each recipe is a list of primitives in a 40×40 art box centred at (20,20)
 * (the same space the source uses). `size` is the glyph's full extent in world
 * pixels — constant world size, so glyphs scale with zoom exactly as the
 * originals do. Colours resolve 'col' → element colour, 'bg' → canvas
 * background, 'faint' → col at ~20% alpha.
 */

const PlanSymbols = {
  // c=circle, l=line, r=rect, p=polygon, t=text. f=fill, s=stroke, lw=strokeWidth
  // (never `w`: that is a rect's width, and a duplicate key silently wins).
  RECIPES: {
    // ── Reticulation (Retic Builder Pro) ──
    kiosk: { size: 34, prims: [
      { k: 'r', x: 4, y: 8, w: 32, h: 24, f: 'col', s: 'faintLine', lw: 1 },
      { k: 't', x: 20, y: 20, str: 'K', size: 13, f: 'white', bold: 1 },
    ] },
    minisub: { size: 40, prims: [
      { k: 'p', pts: [[38, 6], [38, 34], [2, 34]], f: 'col' },
      { k: 'p', pts: [[2, 6], [38, 6], [2, 34]], f: 'bg' },
      { k: 'r', x: 2, y: 6, w: 36, h: 28, s: 'col', lw: 1.5 },
      { k: 'l', x1: 38, y1: 6, x2: 2, y2: 34, s: 'col', lw: 1.5 },
      { k: 't', x: 20, y: 20, str: 'TX', size: 9, f: 'col', bold: 1 },
    ] },
    rmu: { size: 26, prims: [
      { k: 'c', cx: 20, cy: 20, r: 13, f: 'col' },
      { k: 't', x: 20, y: 20, str: 'RMU', size: 8, f: 'white', bold: 1 },
    ] },
    manhole: { size: 26, prims: [
      { k: 'c', cx: 20, cy: 20, r: 13, f: 'col' },
      { k: 't', x: 20, y: 20, str: 'MH', size: 9, f: 'white', bold: 1 },
    ] },
    pole: { size: 16, prims: [
      { k: 'c', cx: 20, cy: 20, r: 8, f: 'col' },
      { k: 't', x: 20, y: 20, str: 'P', size: 9, f: 'white', bold: 1 },
    ] },
    erf: { size: 18, prims: [
      { k: 'l', x1: 12, y1: 12, x2: 28, y2: 28, s: 'col', lw: 2.5, cap: 'round' },
      { k: 'l', x1: 28, y1: 12, x2: 12, y2: 28, s: 'col', lw: 2.5, cap: 'round' },
    ] },

    // ── Building distribution (Distribution Designer Pro) ──
    // DB: enclosure card with an incomer stub, "DB" header and way rows —
    // matches the SLD distribution_board symbol so the two views read the same.
    bd_db: { size: 32, prims: [
      { k: 'l', x1: 20, y1: 3, x2: 20, y2: 7, s: 'col', lw: 1.6 },                 // incomer stub
      { k: 'r', x: 8, y: 7, w: 24, h: 28, f: 'faint', s: 'col', lw: 1.8 },         // enclosure
      { k: 'l', x1: 8, y1: 18, x2: 32, y2: 18, s: 'col', lw: 1.2 },                // header divider
      { k: 't', x: 20, y: 13, str: 'DB', size: 8, f: 'col', bold: 1 },            // label
      { k: 'l', x1: 12, y1: 23, x2: 28, y2: 23, s: 'col', lw: 1 },                 // way rows
      { k: 'l', x1: 12, y1: 28, x2: 28, y2: 28, s: 'col', lw: 1 },
      { k: 'l', x1: 12, y1: 33, x2: 28, y2: 33, s: 'col', lw: 1 },
    ] },
    // bd_switchboard is parametric (tiers / feeder bays) — see _switchboard().
    bd_transformer: { size: 30, prims: [
      { k: 'c', cx: 15, cy: 20, r: 8, s: 'col', lw: 1.5 },
      { k: 'c', cx: 25, cy: 20, r: 8, s: 'col', lw: 1.5 },
    ] },
    bd_generator: { size: 26, prims: [{ k: 'c', cx: 20, cy: 20, r: 12, s: 'col', lw: 1.5 }, { k: 't', x: 20, y: 20, str: 'G', size: 11, f: 'col', bold: 1 }] },
    bd_utility: { size: 26, prims: [{ k: 'c', cx: 20, cy: 20, r: 12, s: 'col', lw: 1.5 }, { k: 't', x: 20, y: 20, str: 'U', size: 11, f: 'col', bold: 1 }] },
    bd_riser: { size: 30, prims: [
      { k: 'r', x: 12, y: 8, w: 16, h: 24, s: 'col', lw: 1.5 },
      { k: 'l', x1: 20, y1: 8, x2: 20, y2: 32, s: 'col', lw: 1 },
    ] },
    bd_jb: { size: 16, prims: [{ k: 'c', cx: 20, cy: 20, r: 6, f: 'faint', s: 'col', lw: 1.5 }] },
    // bd_light / bd_socket / bd_switch are parametric "dynamic-block" families —
    // their glyph is computed from props by _light/_socket/_switch (below).
    bd_isolator: { size: 24, prims: '__isolator__' },
    bd_fcu: { size: 24, prims: [
      { k: 'r', x: 9, y: 14, w: 22, h: 12, s: 'col', lw: 1.5 },
      { k: 't', x: 20, y: 20, str: 'FU', size: 7, f: 'col', bold: 1 },
    ] },
    bd_smoke: { size: 24, prims: [{ k: 'c', cx: 20, cy: 20, r: 10, s: 'col', lw: 1.5 }, { k: 't', x: 20, y: 20, str: 'S', size: 9, f: 'col', bold: 1 }] },
    bd_heat: { size: 24, prims: [{ k: 'c', cx: 20, cy: 20, r: 10, s: 'col', lw: 1.5 }, { k: 't', x: 20, y: 20, str: 'H', size: 9, f: 'col', bold: 1 }] },
    bd_call: { size: 24, prims: [{ k: 'r', x: 8, y: 8, w: 24, h: 24, f: 'faint', s: 'col', lw: 1.5 }, { k: 't', x: 20, y: 20, str: 'MCP', size: 6, f: 'col', bold: 1 }] },
    bd_cctv: { size: 24, prims: [
      { k: 'c', cx: 15, cy: 20, r: 5, f: 'col' },
      { k: 'p', pts: [[20, 20], [36, 12], [36, 28]], f: 'faint', s: 'col', lw: 1 },
    ] },
    cam: { size: 24, prims: [
      { k: 'c', cx: 15, cy: 20, r: 5, f: 'col' },
      { k: 'p', pts: [[20, 20], [36, 12], [36, 28]], f: 'faint', s: 'col', lw: 1 },
    ] },
    camhub: { size: 26, prims: [{ k: 'r', x: 6, y: 12, w: 28, h: 16, s: 'col', lw: 1.5 }, { k: 't', x: 20, y: 20, str: 'CR', size: 7, f: 'col', bold: 1 }] },
    bd_datapoint: { size: 26, prims: [{ k: 'p', pts: [[20, 6], [34, 20], [20, 34], [6, 20]], s: 'col', lw: 1.5, close: 1 }] },
    bd_wap: { size: 22, prims: [{ k: 'c', cx: 20, cy: 20, r: 10, s: 'col', lw: 1.5 }, { k: 't', x: 20, y: 20, str: 'AP', size: 7, f: 'col', bold: 1 }] },
    bd_sensor: { size: 24, prims: [{ k: 'c', cx: 20, cy: 20, r: 10, s: 'col', lw: 1.5 }, { k: 't', x: 20, y: 20, str: 'PIR', size: 6, f: 'col', bold: 1 }] },
    bd_dali: { size: 30, prims: [{ k: 'r', x: 6, y: 10, w: 28, h: 20, s: 'col', lw: 1.5 }, { k: 't', x: 20, y: 20, str: 'DALI', size: 7, f: 'col', bold: 1 }] },
    // Outlet point — round outlet box + centre dot (matches AutoCAD LISP's OUTLETPOINT).
    bd_outlet: { size: 18, prims: [{ k: 'c', cx: 20, cy: 20, r: 8, s: 'col', lw: 1.4 }, { k: 'c', cx: 20, cy: 20, r: 2.2, f: 'col' }] },
    // Fire / security additions
    bd_firecombo: { size: 24, prims: [{ k: 'c', cx: 20, cy: 20, r: 10, s: 'col', lw: 1.5 }, { k: 't', x: 20, y: 20, str: 'S/H', size: 6.5, f: 'col', bold: 1 }] },
    bd_firedetector: { size: 24, prims: [{ k: 'c', cx: 20, cy: 20, r: 10, s: 'col', lw: 1.5 }, { k: 't', x: 20, y: 20, str: 'FD', size: 7, f: 'col', bold: 1 }] },
    bd_strobe: { size: 22, prims: [
      { k: 'r', x: 9, y: 9, w: 22, h: 22, f: 'faint', s: 'col', lw: 1.4 },
      { k: 'l', x1: 20, y1: 4, x2: 20, y2: 9, s: 'col', lw: 1.1 },
      { k: 'l', x1: 20, y1: 31, x2: 20, y2: 36, s: 'col', lw: 1.1 },
      { k: 'l', x1: 4, y1: 20, x2: 9, y2: 20, s: 'col', lw: 1.1 },
      { k: 'l', x1: 31, y1: 20, x2: 36, y2: 20, s: 'col', lw: 1.1 },
    ] },
    bd_sounder: { size: 22, prims: [{ k: 'r', x: 9, y: 9, w: 22, h: 22, f: 'faint', s: 'col', lw: 1.4 }, { k: 't', x: 20, y: 20, str: 'SND', size: 6, f: 'col', bold: 1 }] },
    bd_soundersstrobe: { size: 24, prims: [
      { k: 'r', x: 8, y: 8, w: 24, h: 24, f: 'faint', s: 'col', lw: 1.4 },
      { k: 'l', x1: 20, y1: 2, x2: 20, y2: 8, s: 'col', lw: 1 },
      { k: 'l', x1: 20, y1: 32, x2: 20, y2: 38, s: 'col', lw: 1 },
      { k: 'l', x1: 2, y1: 20, x2: 8, y2: 20, s: 'col', lw: 1 },
      { k: 'l', x1: 32, y1: 20, x2: 38, y2: 20, s: 'col', lw: 1 },
      { k: 't', x: 20, y: 20, str: 'S/S', size: 5.5, f: 'col', bold: 1 },
    ] },
    bd_nvr: { size: 26, prims: [{ k: 'r', x: 6, y: 12, w: 28, h: 16, s: 'col', lw: 1.5 }, { k: 't', x: 20, y: 20, str: 'NVR', size: 6, f: 'col', bold: 1 }] },
    // Earthing — IEC earth symbol (stem + decreasing horizontal bars).
    bd_groundbar: { size: 28, prims: [
      { k: 'r', x: 6, y: 15, w: 28, h: 5, f: 'col' },
      { k: 'l', x1: 12, y1: 25, x2: 28, y2: 25, s: 'col', lw: 1.3 },
      { k: 'l', x1: 15, y1: 29, x2: 25, y2: 29, s: 'col', lw: 1.1 },
      { k: 'l', x1: 18, y1: 33, x2: 22, y2: 33, s: 'col', lw: 0.9 },
    ] },
    bd_groundpoint: { size: 20, prims: [
      { k: 'l', x1: 20, y1: 8, x2: 20, y2: 20, s: 'col', lw: 1.5 },
      { k: 'l', x1: 12, y1: 20, x2: 28, y2: 20, s: 'col', lw: 1.4 },
      { k: 'l', x1: 15, y1: 24, x2: 25, y2: 24, s: 'col', lw: 1.1 },
      { k: 'l', x1: 18, y1: 28, x2: 22, y2: 28, s: 'col', lw: 0.9 },
    ] },
  },

  // Glyph extent (world px). Parametric families size by their variant.
  size(type, props) {
    props = props || {};
    if (type === 'bd_light') return { downlight: 20, batten: 34, floodlight: 26, exit: 30, highbay: 24, wall: 24, emergency: 24, ceiling: 24 }[props.kind] || 24;
    if (type === 'bd_socket') return (props.outlets === 'double' || props.outlets === 'double_usb') ? 24 : 22;
    if (type === 'bd_switch') return 22;
    if (type === 'bd_switchboard') return Math.min(64, 40 + (Math.max(1, parseInt(props.sections, 10) || 1) - 1) * 10);
    if (type === 'load') return 28;
    if (type === 'substation' && typeof PlanSubstation !== 'undefined') return PlanSubstation.sizeWorld(props);   // true size (plan-substation.js)
    const r = this.RECIPES[type];
    return r ? r.size : 24;
  },

  // ─── Parametric "dynamic-block" families (permutations from props) ───
  // Socket outlet: a circle on a diameter with a vertical prong per outlet
  // (single / double), plus a USB label for double+USB.
  _socket(props) {
    const c = 20, sw = 1.5, r = 9;
    const outlets = props.outlets || (props.gangs && props.gangs !== '1' ? 'double' : 'single');  // legacy fallback
    const dbl = outlets === 'double' || outlets === 'double_usb';
    const out = [
      { k: 'c', cx: c, cy: c, r, s: 'col', lw: sw },
      { k: 'l', x1: c - r, y1: c, x2: c + r, y2: c, s: 'col', lw: sw },
    ];
    for (const px of (dbl ? [c - 4, c + 4] : [c])) out.push({ k: 'l', x1: px, y1: c, x2: px, y2: c - 7, s: 'col', lw: sw });
    if (outlets === 'double_usb') out.push({ k: 't', x: c, y: c + 5, str: 'USB', size: 4.2, f: 'col', bold: 1 });
    if (props.weatherproof) out.push({ k: 't', x: c, y: 33, str: 'WP', size: 6, f: 'col' });
    return out;
  },
  _switch(props) {
    const c = 20, sw = 1.5, bR = 5, lineLen = 12, tipR = 4;
    const kind = props.kind || 'standard';
    const gangs = parseInt(props.gangs || '1', 10) || 1;
    const tw = kind === '2way', ii = kind === 'intermediate';
    const isPIR = kind === 'pir', isTimer = kind === 'timer', isKey = kind === 'key', isDim = kind === 'dimmer', isPhoto = kind === 'photocell';
    const special = isPIR || isTimer || isKey || isDim || isPhoto;
    const out = [];
    // Way-type convention: 1-way = open circle; 2-way = filled circle;
    // intermediate = filled circle with a line above it.
    const filled = tw || ii;
    out.push({ k: 'c', cx: c, cy: c, r: bR, ...(filled ? { f: 'col' } : {}), s: 'col', lw: sw });
    if (ii) out.push({ k: 'l', x1: c - bR, y1: c - bR - 4, x2: c + bR, y2: c - bR - 4, s: 'col', lw: sw });
    // Function switches (dimmer/PIR/timer/key/photocell) keep an actuator
    // throw + labelled tip off an open circle.
    if (special) {
      const a = -60 * Math.PI / 180;
      const sx = c + Math.cos(a) * bR, sy = c + Math.sin(a) * bR;
      const tx = c + Math.cos(a) * (bR + lineLen), ty = c + Math.sin(a) * (bR + lineLen);
      out.push({ k: 'l', x1: sx, y1: sy, x2: tx, y2: ty, s: 'col', lw: sw });
      if (isDim) {
        const dimR = 5, lcX = tx + Math.cos(a) * dimR, lcY = ty + Math.sin(a) * dimR;
        out.push({ k: 'c', cx: lcX, cy: lcY, r: dimR, s: 'col', lw: sw });
        out.push({ k: 't', x: lcX, y: lcY, str: 'D', size: 7, f: 'col' });
      } else {
        const lbl = isPIR ? 'P' : isTimer ? 'T' : isKey ? 'K' : '☀';
        const lcX = tx + Math.cos(a) * tipR, lcY = ty + Math.sin(a) * tipR;
        out.push({ k: 'c', cx: lcX, cy: lcY, r: tipR, s: 'col', lw: sw });
        out.push({ k: 't', x: lcX, y: lcY, str: lbl, size: isPhoto ? 5 : 6, f: 'col' });
      }
    }
    // Gangs: small ticks to the upper-right for 2/3-gang plates.
    if (gangs >= 2) out.push({ k: 'l', x1: c + bR + 3, y1: c - bR + 1, x2: c + bR + 3, y2: c - 1, s: 'col', lw: sw });
    if (gangs >= 3) out.push({ k: 'l', x1: c + bR + 6, y1: c - bR + 2, x2: c + bR + 6, y2: c - 1, s: 'col', lw: sw });
    return out;
  },
  // Switchboard: a rectangle divided into `sections` feeder bays, each with a
  // small diagonal (reads as switchgear cubicles / tiers).
  _switchboard(props) {
    const n = Math.max(1, parseInt(props && props.sections, 10) || 1);
    const x0 = 2, y0 = 12, w = 36, h = 16, bw = w / n;
    const out = [{ k: 'r', x: x0, y: y0, w, h, f: 'faint', s: 'col', lw: 1.8 }];
    for (let i = 1; i < n; i++) out.push({ k: 'l', x1: x0 + i * bw, y1: y0, x2: x0 + i * bw, y2: y0 + h, s: 'col', lw: 1 });
    for (let i = 0; i < n; i++) { const bx = x0 + i * bw; out.push({ k: 'l', x1: bx + 2, y1: y0 + h - 2, x2: bx + bw - 2, y2: y0 + 2, s: 'col', lw: 0.8 }); }
    out.push({ k: 't', x: 20, y: 33, str: 'SB', size: 7, f: 'col', bold: 1 });
    return out;
  },
  _light(props) {
    const c = 20, sw = 1.5, kind = props.kind || 'ceiling';
    if (kind === 'downlight') return [{ k: 'c', cx: c, cy: c, r: 8, f: 'col' }];
    if (kind === 'batten') return [{ k: 'r', x: 2, y: 16, w: 36, h: 8, f: 'col', s: 'col', lw: 0.7 }];
    if (kind === 'floodlight') return [{ k: 'p', pts: [[20, 8], [30, 28], [10, 28]], s: 'col', lw: sw, close: 1 }];
    if (kind === 'emergency') return [{ k: 'c', cx: c, cy: c, r: 10, s: 'col', lw: sw }, { k: 'c', cx: c, cy: c, r: 3, f: 'col' }];
    if (kind === 'exit') return [{ k: 'r', x: 8, y: 12, w: 24, h: 16, s: 'col', lw: sw }, { k: 't', x: c, y: 20, str: 'EXIT', size: 6, f: 'col', bold: 1 }];
    if (kind === 'wall') return [{ k: 'a', cx: c, cy: c, r: 12, a0: Math.PI, a1: 0, ccw: true, s: 'col', lw: sw }, { k: 'l', x1: 8, y1: 20, x2: 32, y2: 20, s: 'col', lw: sw }];
    if (kind === 'highbay') return [{ k: 'c', cx: c, cy: c, r: 10, s: 'col', lw: sw * 1.5 }, { k: 't', x: c, y: c, str: 'H', size: 10, f: 'col', bold: 1 }];
    // ceiling / surface (default)
    return [{ k: 'c', cx: c, cy: c, r: 10, s: 'col', lw: sw }, { k: 'l', x1: 13, y1: 13, x2: 27, y2: 27, s: 'col', lw: sw }, { k: 'l', x1: 27, y1: 13, x2: 13, y2: 27, s: 'col', lw: sw }];
  },

  // Procedural recipes ported verbatim from Distribution Designer's
  // _seDefaultElements (switch throws / isolator disconnect).
  _procedural(name) {
    const c = 20, sw = 1.5;
    if (name === '__isolator__') {
      const r2 = 9, ri = 4, sp2 = 3, ll2 = 5, sq2 = Math.SQRT2;
      const rot = (x, y) => [c + (x - y) / sq2, c + (x + y) / sq2];
      const out = [{ k: 'c', cx: c, cy: c, r: r2, s: 'col', lw: sw }, { k: 'c', cx: c, cy: c, r: ri, f: 'col' }];
      for (const dy of [-sp2, 0, sp2]) {
        let a = rot(-r2 - ll2, dy), b = rot(-r2, dy), d = rot(r2, dy), e = rot(r2 + ll2, dy);
        out.push({ k: 'l', x1: a[0], y1: a[1], x2: b[0], y2: b[1], s: 'col', lw: sw });
        out.push({ k: 'l', x1: d[0], y1: d[1], x2: e[0], y2: e[1], s: 'col', lw: sw });
      }
      return out;
    }
    // switch: circle base + one/two angled throws at -60°
    const bR = 5, lineLen = 12;
    const throwAt = (angleDeg) => {
      const a = angleDeg * Math.PI / 180;
      return { k: 'l', x1: c + Math.cos(a) * bR, y1: c + Math.sin(a) * bR, x2: c + Math.cos(a) * (bR + lineLen), y2: c + Math.sin(a) * (bR + lineLen), s: 'col', lw: sw };
    };
    if (name === '__sw1__') return [{ k: 'c', cx: c, cy: c, r: bR, s: 'col', lw: sw }, throwAt(-60)];
    if (name === '__sw2__') return [{ k: 'c', cx: c, cy: c, r: bR, s: 'col', lw: sw }, throwAt(-70), throwAt(-50)];
    if (name === '__dim__') {
      const a = -60 * Math.PI / 180;
      const tipX = c + Math.cos(a) * (bR + lineLen), tipY = c + Math.sin(a) * (bR + lineLen);
      const lc = 5, lcX = tipX + Math.cos(a) * lc, lcY = tipY + Math.sin(a) * lc;
      return [{ k: 'c', cx: c, cy: c, r: bR, s: 'col', lw: sw }, throwAt(-60),
        { k: 'c', cx: lcX, cy: lcY, r: lc, s: 'col', lw: sw }, { k: 't', x: lcX, y: lcY, str: 'D', size: 7, f: 'col' }];
    }
    return [{ k: 'c', cx: c, cy: c, r: 10, s: 'col', lw: sw }];
  },

  // A project load type: ringed disc carrying the type's symbol letter.
  _load(props) {
    const t = (typeof PlanLoads !== 'undefined') ? PlanLoads.get(props && props.loadType) : null;
    const letter = String((t && t.letter) || 'L').slice(0, 2);
    return [
      { k: 'c', cx: 20, cy: 20, r: 17, f: 'bg', s: 'col', lw: 2.4 },
      { k: 't', x: 20, y: 21, str: letter, size: letter.length > 1 ? 15 : 19, f: 'col', bold: 1 },
    ];
  },

  prims(type, props) {
    props = props || {};
    if (type === 'bd_light') return this._light(props);
    if (type === 'bd_socket') return this._socket(props);
    if (type === 'bd_switch') return this._switch(props);
    if (type === 'bd_switchboard') return this._switchboard(props);
    if (type === 'load') return this._load(props);
    if (type === 'substation' && typeof PlanSubstation !== 'undefined') return PlanSubstation.prims(props);
    const r = this.RECIPES[type];
    if (!r) return null;
    return (typeof r.prims === 'string') ? this._procedural(r.prims) : r.prims;
  },

  // Family types have no static RECIPE entry — report them as drawable.
  has(type) { return ['bd_light', 'bd_socket', 'bd_switch', 'bd_switchboard', 'load', 'substation'].includes(type) || !!this.RECIPES[type]; },

  _resolve(v, ctxCol, bg) {
    if (v === 'col') return ctxCol;
    if (v === 'bg') return bg;
    if (v === 'faint') return ctxCol + '2e';
    if (v === 'faintLine') return '#00000020';
    if (v === 'white') return '#ffffff';
    return v || 'none';
  },

  // True-size body of a fitting: the library entry's length x width (m). With the entry's
  // `drawToSize` ticked (every import since 2.700) any fitting with a size is drawn to it —
  // square panels and round downlights too; without it (older entries) only a clearly linear
  // one (length at least 2 x width). null = draw the usual glyph. Off for one fitting with
  // props.trueSize === false. Length lies along the fitting's own x axis (rotation 0).
  linearBody(el) {
    if (!el || el.type !== 'bd_light' || !el.props || el.props.trueSize === false) return null;
    const ph = typeof PhotoLib !== 'undefined' ? PhotoLib.get(el.props.photoId) : null;
    const s = ph && ph.sizeM;
    if (!s || !(s.length > 0)) return null;
    const width = s.width > 0 ? s.width : (s.round ? s.length : 0);
    if (!(width > 0)) return null;
    if (ph.drawToSize !== true && s.length < 2 * width) return null;
    return { length: s.length, width, round: !!s.round };
  },

  // Draw a glyph centred at the current context origin (already translated/
  // rotated to the element). `sizeWorld` is the full extent in world px.
  draw(ctx, type, opts) {
    const prims = this.prims(type, opts.props);
    if (!prims) return false;
    const col = opts.color || '#6b7280';
    const bg = opts.bg || '#ffffff';
    const sizeWorld = opts.sizeWorld || this.size(type, opts.props);
    const s = sizeWorld / 40;
    ctx.save();
    ctx.scale(s, s);
    ctx.translate(-20, -20);      // art box (0..40) centred on origin
    for (const p of prims) {
      const fill = p.f ? this._resolve(p.f, col, bg) : null;
      const stroke = p.s ? this._resolve(p.s, col, bg) : null;
      ctx.lineWidth = (p.lw || 1.2);
      ctx.lineCap = p.cap || 'butt';
      if (p.k === 'c') {
        ctx.beginPath(); ctx.arc(p.cx, p.cy, p.r, 0, Math.PI * 2);
        if (fill && fill !== 'none') { ctx.fillStyle = fill; ctx.fill(); }
        if (stroke && stroke !== 'none') { ctx.strokeStyle = stroke; ctx.stroke(); }
      } else if (p.k === 'a') {
        ctx.beginPath(); ctx.arc(p.cx, p.cy, p.r, p.a0, p.a1, !!p.ccw);
        if (fill && fill !== 'none') { ctx.fillStyle = fill; ctx.fill(); }
        if (stroke && stroke !== 'none') { ctx.strokeStyle = stroke; ctx.stroke(); }
      } else if (p.k === 'r') {
        if (fill && fill !== 'none') { ctx.fillStyle = fill; ctx.fillRect(p.x, p.y, p.w, p.h); }
        if (stroke && stroke !== 'none') { ctx.strokeStyle = stroke; ctx.strokeRect(p.x, p.y, p.w, p.h); }
      } else if (p.k === 'l') {
        ctx.beginPath(); ctx.moveTo(p.x1, p.y1); ctx.lineTo(p.x2, p.y2);
        ctx.strokeStyle = stroke || col; ctx.stroke();
      } else if (p.k === 'p') {
        ctx.beginPath();
        p.pts.forEach((pt, i) => i ? ctx.lineTo(pt[0], pt[1]) : ctx.moveTo(pt[0], pt[1]));
        if (p.close) ctx.closePath();
        if (fill && fill !== 'none') { ctx.fillStyle = fill; ctx.fill(); }
        if (stroke && stroke !== 'none') { ctx.strokeStyle = stroke; ctx.stroke(); }
      } else if (p.k === 't') {
        ctx.fillStyle = fill || col;
        ctx.font = `${p.bold ? 'bold ' : ''}${p.size || 8}px sans-serif`;
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(p.str, p.x, p.y);
      }
    }
    ctx.restore();
    return true;
  },
};
