// Draws the module map from the source.   npm install && node build.mjs [--page <folder>]
//   docs/MODULE_MAP.md   the text map (always)
//   <folder>/index.html  the visual page (with --page); it is for the LAN and is not kept in the repository
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readScripts } from './scripts.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url)), ROOT = path.resolve(HERE, '../..');
const cfg = JSON.parse(fs.readFileSync(path.join(HERE, 'blocks.json'), 'utf8'));
const S = readScripts(ROOT);
const P = JSON.parse(execFileSync('python3', [path.join(HERE, 'extract.py'), ROOT], { maxBuffer: 1e8 }));
const version = fs.readFileSync(path.join(ROOT, 'frontend/js/constants.js'), 'utf8').match(/^const APP_VERSION = '([^']+)'/m)[1];
const BUILTIN = new Set('Date document window Boolean Object setTimeout Map Set CSS navigator Math String localStorage undefined AbortController JSON fetch Error Array console clearTimeout FormData encodeURIComponent Number URLSearchParams location URL Infinity KeyboardEvent parseFloat parseInt FileReader XMLSerializer decodeURIComponent history TextEncoder Promise Blob HTMLAnchorElement XLSX WeakSet Element Uint8Array btoa eval isFinite RegExp isNaN Float32Array Int16Array module Image requestAnimationFrame WeakMap setInterval WebSocket clearInterval performance ResizeObserver DOMParser getComputedStyle Float64Array NaN cancelAnimationFrame Event MutationObserver renderMathInElement NodeFilter Int32Array queueMicrotask require atob File Path2D pdfjsLib Symbol DOMMatrix matchMedia TypeError unescape TextDecoder sessionStorage CustomEvent structuredClone Proxy crypto alert confirm prompt globalThis self Intl Reflect BigInt RangeError SyntaxError HTMLElement HTMLInputElement HTMLSelectElement HTMLCanvasElement OffscreenCanvas createImageBitmap ImageData Uint16Array Uint32Array Int8Array Uint8ClampedArray ArrayBuffer DataView Node Worker screen innerWidth innerHeight devicePixelRatio addEventListener removeEventListener dispatchEvent getSelection scrollTo open close print jspdf katex svg2pdf opentype MouseEvent PointerEvent InputEvent DataTransfer ClipboardItem IntersectionObserver Notification SVGElement escape encodeURI decodeURI requestIdleCallback AbortSignal DOMRect DOMPoint EventTarget XMLHttpRequest Headers Request Response WheelEvent FocusEvent'.split(' '));

// ── files ──────────────────────────────────────────────────────────
const cut = (s, n) => (s.length <= n ? s : s.slice(0, n).replace(/\s+\S*$/, '') + '…');
const plain = (s) => s.replace(/\s+[—–]\s+/g, ', ');
function describe(raw, name) {
  let t = raw.replace(/^\s*\/\*+/, '').replace(/\*+\/\s*$/, '').split('\n').map(l => l.replace(/^\s*(\*|\/\/)? ?/, '').trimEnd()).join('\n').trim();
  t = t.replace(/^ProtectionPro\s*[—–-]\s*/, '').replace(/^─+\s*|\s*─+(?=\n|$)/g, '').replace(new RegExp('^' + name.replace(/[.]/g, '\\.') + '\\s*[—–-]\\s*', 'i'), '');
  if (/^GENERATED/i.test(t)) { const maker = t.split('\n').slice(1).join(' ').replace(/\s+/g, ' ').trim(); return { name: '', text: cut('Made by a script, not edited by hand. ' + maker, 300), generated: true }; }
  const paras = t.split(/\n\s*\n/).map(p => p.replace(/\s+/g, ' ').trim()).filter(Boolean), one = paras[0] || '';
  const tidy = (s) => s.replace(/\s*\((?:pure|node-testable|client-side PDF|client\))[^)]*\)?/gi, '').replace(/Plan Markup/g, 'Plan').replace(/[*`]/g, '').replace(/\s*\((UX plan|UI integration|top-menu|phases?|stage)[^)]*\)/gi, '').replace(/\s*\[[A-Z]\d+\]/g, '');
  let head = tidy(one).replace(/^([A-Z][A-Za-z0-9]+)(?::|\s+—)\s+/, (all, w) => (S.owner.has(w) ? '' : all));
  const m = head.match(/^(.{12,}?)(?:(?<!\bvs|\bEd|— Part \d|\be\.g)[.;](?=\s|$)|$)/); head = m ? m[1] : head;
  if (head.length > 70) { const c = head.match(/^(.{14,70}?)(?: — |: )/); if (c) head = c[1]; }
  const title = head.replace(/ UI(?= \(|$)/, ' screen').replace(/\s+[—–]\s+/g, ': ').replace(/ Uses jsPDF.*$/, '').replace(/\s*\([^)]*$/, '').trim();
  const rest = tidy(paras.join(' ')).trim();
  return { name: cut(title.charAt(0).toUpperCase() + title.slice(1), 100), text: cut(plain(rest), 420), generated: false };
}
const blockOf = (file) => {
  const js = file.startsWith('frontend/js/'), key = js ? file.slice(12, -3) : file.slice(8, -3);
  const i = cfg.blocks.findIndex(b => (js ? b.js : b.py).some(p => new RegExp('^(?:' + p + ')$').test(key)));
  return i;
};
const files = [], at = new Map();
const addFile = (o) => { at.set(o.file, files.length); files.push(o); };
for (const f of S.files) addFile({ file: f.file, side: 'screen', lines: f.lines, block: blockOf(f.file), ...describe(f.head, f.name), src: f });
for (const f of P.files) if (!f.test) addFile({ file: f.file, side: 'server', lines: f.lines, block: blockOf(f.file), ...describe(f.doc, path.basename(f.file)), src: f });
for (const f of files) if (cfg.names && cfg.names[f.file.replace(/^(frontend\/js|backend)\//, '')]) f.name = cfg.names[f.file.replace(/^(frontend\/js|backend)\//, '')];
for (const f of files) for (const [p, to] of cfg.patterns || []) { const k = f.file.replace(/^(frontend\/js|backend)\//, ''), m = k.match(new RegExp('^(?:' + p + ')$')); if (m) f.name = to.replace('$1', (m[1] || '').replace(/-/g, ' ').toUpperCase()).trim(); }
for (const f of files) if (!f.name) f.name = path.basename(f.file).replace(/\.\w+$/, '').replace(/[-_]/g, ' ');

// ── links ──────────────────────────────────────────────────────────
// kind: 'use' (uses a name or import), 'calc' (asks the server for a calculation), 'route' (a server address handing on)
const links = new Map();
const link = (a, b, names, kind, late) => {
  if (a === b || a == null || b == null) return;
  const k = `${a}|${b}|${kind}`; if (!links.has(k)) links.set(k, { a, b, kind, late: !!late, names: new Set() });
  for (const n of names) links.get(k).names.add(n);
};
for (const f of S.files) for (const [g, ms] of f.refs) link(at.get(f.file), at.get(S.owner.get(g)), ms.size ? [...ms].map(m => `${g}.${m}`) : [g], 'use');
const isRoute = (file) => file.startsWith('backend/routes/') && !/_http|__init__/.test(file);
for (const f of P.files) if (!f.test) for (const [t, e] of Object.entries(f.imports)) if (at.has(t)) link(at.get(f.file), at.get(t), e.names, isRoute(f.file) && t.startsWith('backend/analysis/') ? 'route' : 'use', e.late);

// ── who calls what inside the screen code, to find the button behind a call ──
const key = (f, fn) => (fn === '(at start-up)' ? f.name + ':' + fn : fn);
const callers = new Map(), fnFile = new Map();
for (const f of S.files) for (const [fn, set] of f.calls) { const from = key(f, fn); fnFile.set(from, f.file); for (const c of set) { if (!callers.has(c)) callers.set(c, new Set()); if (c !== from) callers.get(c).add(from); } }
function starts(fn) {                                    // shortest ways back to a button
  const found = [], seen = new Set([fn]); let level = [[fn, []]];
  for (let d = 0; d < 3 && level.length && !found.length; d++) {      // the nearest buttons only: longer ways pass through shared code
    const next = [];
    for (const [f, via] of level) {
      if (f.startsWith('button:')) { found.push({ button: f.slice(7), label: S.buttons.get(f.slice(7)), via }); continue; }
      for (const c of [...(callers.get(f) || [])].sort()) if (!seen.has(c)) { seen.add(c); next.push([c, [f, ...via]]); }
    }
    level = next;
  }
  return found.slice(0, 4);
}

// ── server addresses ───────────────────────────────────────────────
const shape = (p) => p.replace(/\{[^}]+\}/g, '*').replace(/\/$/, '');
const calcs = P.routes.filter(r => /^(GET|POST|PUT|PATCH|DELETE|WEBSOCKET)$/.test(r.method)).map(r => ({ ...r, shape: shape(r.path), from: [] }));
const same = (a, b) => { const x = a.split('/'), y = b.split('/'); return x.length === y.length && x.every((s, i) => s === y[i] || y[i] === '*' || (s === '*' && y[i] !== '')); };
const lost = [];
const reach = (url, method) => {
  const u = url.replace('\u0001', '').split('?')[0].replace(/\/$/, '');
  for (const v of [u, u.replace(/([^/])\*$/, '$1')]) {
    const hit = calcs.filter(c => (method === '*' || c.method === method) && same(v, c.shape));
    const exact = hit.filter(c => c.shape === v); if (hit.length) return exact.length ? exact : hit;
  }
  return method === '*' ? [] : reach(url, '*');          // the helper for files and PDFs passes its method another way
};
for (const f of S.files) for (const u of f.urls) {
  if (/^\u0001\*/.test(u.url)) continue;                 // the general request function itself
  const hit = reach(u.url, u.method);
  if (!hit.length) { lost.push({ file: f.file, fn: u.fn, url: u.method + ' ' + u.url.replace('\u0001', '') }); continue; }
  const ends = u.fn.startsWith('API.') && f.name === 'api.js'
    ? S.files.flatMap(g => [...(g.apiMethods.get(u.fn.slice(4)) || [])].map(fn => [g, fn])).filter(([g]) => g !== f) : [[f, u.fn]];
  for (const c of hit) for (const [g, fn] of ends) if (!c.from.some(q => q.file === g.file && q.fn === fn)) c.from.push({ file: g.file, fn, api: u.fn.startsWith('API.') ? u.fn : '', starts: starts(key(g, fn)) });
}
// programs of our own that sign in from outside (clients/), and pages other than index.html
const texts = (d, re) => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => (e.isDirectory() ? texts(path.join(d, e.name), re) : re.test(e.name) ? [fs.readFileSync(path.join(d, e.name), 'utf8')] : []));
const clients = texts(path.join(ROOT, 'clients'), /\.py$/).join('\n'), pages = texts(path.join(ROOT, 'frontend'), /\.html$/).join('\n');
const mcp = fs.readFileSync(path.join(ROOT, 'backend/mcp_server.py'), 'utf8') + fs.readFileSync(path.join(ROOT, 'backend/mcp_catalog.json'), 'utf8');
for (const c of calcs) {
  c.engines = Object.entries(c.uses).filter(([f, n]) => f.startsWith('backend/analysis/') && n.some(x => !/Error$/.test(x))).map(([f, n]) => ({ file: f, names: n.filter(x => !/Error$/.test(x)) }));
  for (const q of c.from) for (const e of c.engines) link(at.get(q.file), at.get(e.file), [`${c.method} ${c.path}`], 'calc');
  c.tool = mcp.includes(c.path.replace(/\{.*$/, '')) || clients.includes(`"/api${c.path}"`);
  c.note = (cfg.planned || {})[c.path] || (cfg.kept || {})[`${c.method} ${c.path}`] || '';
}

// ── project data ───────────────────────────────────────────────────
const stateFile = S.files.find(f => f.name === 'state.js');
const saved = new Map(); let methods = new Set();
for (const s of stateFile.ast.body) if (s.type === 'VariableDeclaration') for (const d of s.declarations) if (d.id.name === 'AppState') for (const p of d.init.properties) {
  const k = p.key && (p.key.name || p.key.value); if (p.value && /Function/.test(p.value.type)) methods.add(k);
  if (k === 'toJSON') (function find(n) { if (n && n.type === 'ReturnStatement' && n.argument && n.argument.type === 'ObjectExpression') { for (const q of n.argument.properties) if (q.key) saved.set(q.key.name || q.key.value, true); return; } for (const x of Object.values(n || {})) if (x && typeof x === 'object') Array.isArray(x) ? x.forEach(find) : x.type && find(x); })(p.value);
}
const uses = new Map();
for (const f of S.files) for (const [k, v] of f.data) {
  const top = k.split('.')[0]; if (methods.has(top) || (f !== stateFile && !saved.has(top) && !saved.has(top.replace(/^_/, '')))) continue;
  const id = top === 'planMarkup' && k.includes('.') ? k : top;
  if (!uses.has(id)) uses.set(id, new Map());
  const e = uses.get(id).get(f.file) || { write: false }; e.write = e.write || v.write > 0; uses.get(id).set(f.file, e);
}
const human = (s) => { const t = s.replace(/^.*\./, '').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/_/g, ' ').toLowerCase(); return t.charAt(0).toUpperCase() + t.slice(1); };
const builtinMember = new Set(['map', 'filter', 'find', 'forEach', 'length', 'some', 'includes', 'get', 'values', 'keys']);
const data = [...uses].filter(([k]) => saved.has(k) || (k.startsWith('planMarkup.') && !builtinMember.has(k.slice(11)))).map(([k, m]) => ({
  key: k, name: (cfg.data || {})[k] || human(k), users: [...m].map(([f, e]) => [at.get(f), e.write ? 1 : 0]).sort((a, b) => b[1] - a[1] || a[0] - b[0]) }))
  .filter(d => !d.key.includes('.') || d.users.length > 1).sort((a, b) => b.users.length - a.users.length || (a.key < b.key ? -1 : 1));
const tables = Object.values(P.tables).map(t => ({ table: t.table, doc: cut(plain(t.doc || ''), 200), columns: t.columns, users: Object.keys(t.users).filter(f => at.has(f)).map(f => at.get(f)) }));
const stores = new Map(); for (const f of S.files) for (const k of f.stores) { if (!stores.has(k)) stores.set(k, []); stores.get(k).push(at.get(f.file)); }

// ── tests ──────────────────────────────────────────────────────────
const tests = new Map(files.map((f, i) => [i, new Set()]));
for (const f of P.files) if (f.test) for (const t of Object.keys(f.imports)) if (at.has(t)) tests.get(at.get(t)).add(f.file);
(function walk(d) {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === 'module-map' || e.name.startsWith('.')) continue;
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p);
    else if (/\.test\.(js|mjs)$|^test_.*\.mjs$/.test(e.name)) { const t = fs.readFileSync(p, 'utf8'); for (const m of t.matchAll(/([\w-]+\.js)\b/g)) { const i = at.get('frontend/js/' + m[1]); if (i != null) tests.get(i).add(path.relative(ROOT, p)); } }
  }
})(path.join(ROOT, 'testing'));
const feTests = path.join(ROOT, 'frontend/tests'); if (fs.existsSync(feTests)) for (const n of fs.readdirSync(feTests)) { const t = fs.readFileSync(path.join(feTests, n), 'utf8'); for (const m of t.matchAll(/([\w-]+\.js)\b/g)) { const i = at.get('frontend/js/' + m[1]); if (i != null) tests.get(i).add('frontend/tests/' + n); } }

// ── things to look at ──────────────────────────────────────────────
const L = [...links.values()], usedBy = new Set(L.map(l => l.b));
function loops(pick) {
  const g = new Map(); for (const l of L) if (pick(l)) { if (!g.has(l.a)) g.set(l.a, []); g.get(l.a).push(l.b); }
  const idx = new Map(), low = new Map(), st = [], on = new Set(), out = []; let n = 0;
  const go = (v) => { idx.set(v, n); low.set(v, n++); st.push(v); on.add(v); for (const w of g.get(v) || []) { if (!idx.has(w)) { go(w); low.set(v, Math.min(low.get(v), low.get(w))); } else if (on.has(w)) low.set(v, Math.min(low.get(v), idx.get(w))); } if (low.get(v) === idx.get(v)) { const c = []; let w; do { w = st.pop(); on.delete(w); c.push(w); } while (w !== v); if (c.length > 1) out.push(c.sort((a, b) => a - b)); } };
  for (const v of g.keys()) if (!idx.has(v)) go(v);
  return out.sort((a, b) => b.length - a.length);
}
const server = (l) => files[l.a].side === 'server' && files[l.b].side === 'server' && l.kind !== 'calc';
const baseBlock = (i) => files[i].block >= 0 && cfg.blocks[files[i].block].base;
const pairs = L.filter(l => l.kind === 'use' && l.a < l.b && files[l.a].side === 'screen' && links.has(`${l.b}|${l.a}|use`) && files[l.a].block !== files[l.b].block && !baseBlock(l.a) && !baseBlock(l.b))
  .map(l => ({ a: l.a, b: l.b, n: l.names.size + links.get(`${l.b}|${l.a}|use`).names.size })).sort((x, y) => y.n - x.n || x.a - y.a);
const winNames = new Set(S.files.flatMap(f => [...f.src.matchAll(/window\.([A-Za-z_$][\w$]*)\s*=(?!=)/g)].map(m => m[1])));
const unknown = S.files.flatMap(f => [...f.unknown].filter(([k]) => !BUILTIN.has(k) && !winNames.has(k)).map(([k, lines]) => ({ file: at.get(f.file), name: k, lines: lines.slice(0, 5) })));
const problems = {
  unplaced: files.map((f, i) => i).filter(i => files[i].block < 0),
  unused: files.map((f, i) => i).filter(i => !usedBy.has(i) && !/__init__|main\.py$/.test(files[i].file) && !(files[i].side === 'screen' && files[i].src.startup)),
  selfStart: files.map((f, i) => i).filter(i => !usedBy.has(i) && files[i].side === 'screen' && files[i].src.startup).length,
  notLoaded: S.files.filter(f => f.order === null && !pages.includes(`js/${f.name}"`)).map(f => at.get(f.file)),
  unknown, lost: lost.map(l => ({ ...l, file: at.get(l.file) })),
  planned: calcs.map((c, i) => [i, c.note]).filter(([i, n]) => n && !calcs[i].from.length && (cfg.planned || {})[calcs[i].path]),
  kept: calcs.map((c, i) => [i, c.note]).filter(([i, n]) => n && !calcs[i].from.length && !(cfg.planned || {})[calcs[i].path]),
  uncalled: calcs.map((c, i) => i).filter(i => !calcs[i].from.length && !calcs[i].note && !calcs[i].tool && calcs[i].method !== 'WEBSOCKET' && !/oauth|\.well-known|automation|^\/mcp/.test(calcs[i].path)),
  loops: loops(l => server(l) && !l.late), lateLoops: loops(server), screenLoop: (loops(l => l.kind === 'use' && files[l.a].side === 'screen')[0] || []).length,
  pairs: pairs.slice(0, 15), pairCount: pairs.length,
  large: files.map((f, i) => i).filter(i => files[i].lines > 2000 && !files[i].generated).sort((a, b) => files[b].lines - files[a].lines),
};

// ── the page's data ────────────────────────────────────────────────
const short = (c) => ({ m: c.method, p: '/api' + c.path, d: cut(plain(c.doc || human(c.fn)).replace(/\.$/, ''), 180), r: at.get(c.file), fn: c.fn, tool: c.tool ? 1 : 0, e: c.engines.map(e => [at.get(e.file), e.names]),
  from: c.from.map(q => ({ f: at.get(q.file), fn: q.fn, s: q.starts.map(s => [s.label || s.button, s.via]) })) });
const model = { version, blocks: cfg.blocks.map(b => ({ id: b.id, name: b.name, text: b.text, base: !!b.base })),
  files: files.map((f, i) => ({ f: f.file, n: f.name, d: f.text, b: f.block, s: f.side === 'screen' ? 0 : 1, l: f.lines, g: f.generated ? 1 : 0, t: [...tests.get(i)].sort() })),
  links: L.map(l => [l.a, l.b, l.kind === 'use' ? 0 : l.kind === 'calc' ? 1 : 2, [...l.names].sort().slice(0, 40), l.names.size]), calcs: calcs.map(short), data, tables, stores: [...stores].sort(), problems };
if (process.argv.includes('--json')) fs.writeFileSync(process.argv[process.argv.indexOf('--json') + 1], JSON.stringify(model));

// ── docs/MODULE_MAP.md ─────────────────────────────────────────────
const base = (i) => '`' + files[i].file.replace(/^(frontend\/js|backend)\//, '') + '`', bn = (i) => (cfg.blocks[i] ? cfg.blocks[i].name : 'Not placed');
const between = new Map();
for (const l of L) if (l.kind !== 'route') { const a = files[l.a].block, b = files[l.b].block; if (a !== b) { const k = a + '|' + b; between.set(k, (between.get(k) || 0) + 1); } }
const near = (i, out) => [...between].map(([k, n]) => [...k.split('|').map(Number), n]).filter(([a, b]) => (out ? a : b) === i && !(cfg.blocks[out ? b : a] || {}).base).sort((x, y) => y[2] - x[2]).map(([a, b, n]) => `${bn(out ? b : a)} (${n})`).join(', ') || 'none';
const cell = (s) => String(s).replace(/\|/g, '\\|').replace(/\s+/g, ' ');
const md = ['# Module map', '', 'Made from the source by `testing/module-map/build.mjs`: do not edit by hand. What each file does in detail: [CODEMAP.md](CODEMAP.md). The engines: [ENGINES.md](ENGINES.md).', '',
  'The browser scripts share one global scope, so a link means "this file uses a name that the other file declares". A link made only at run time (a name built from text, an event) is not seen.', '',
  '## Blocks', '', '| Block | Files | Uses (links) | Used by (links) |', '|---|---|---|---|',
  ...cfg.blocks.map((b, i) => `| ${b.name} | ${files.filter(f => f.block === i).length} | ${b.base ? '' : near(i, true)} | ${b.base ? 'almost every block' : near(i, false)} |`), ''];
cfg.blocks.forEach((b, bi) => {
  md.push(`## ${b.name}`, '', b.text, '', '| File | What it is | Used by | Uses, outside the core |', '|---|---|---|---|');
  files.forEach((f, i) => { if (f.block !== bi) return; const out = [...new Set(L.filter(l => l.a === i && l.kind !== 'route' && !baseBlock(l.b)).map(l => l.b))];
    md.push(`| ${base(i)} | ${cell(f.name)} | ${new Set(L.filter(l => l.b === i).map(l => l.a)).size} files | ${out.slice(0, 8).map(base).join(', ')}${out.length > 8 ? ` and ${out.length - 8} more` : ''} |`); });
  md.push('');
});
md.push('## Server addresses', '', '| Address | Engine | Called from |', '|---|---|---|', ...calcs.map(c => `| \`${c.method} /api${c.path}\` | ${c.engines.map(e => base(at.get(e.file))).join(', ')} | ${[...new Set(c.from.map(q => base(at.get(q.file))))].join(', ') || (c.tool ? 'MCP tools' : c.note || 'no screen')} |`), '');
fs.writeFileSync(path.join(ROOT, 'docs/MODULE_MAP.md'), md.join('\n'));
const p = process.argv.indexOf('--page');
if (p > 0) {
  const out = path.resolve(process.argv[p + 1]); fs.mkdirSync(out, { recursive: true });
  const built = new Date().toLocaleDateString('en-ZA', { day: 'numeric', month: 'long', year: 'numeric' });
  fs.writeFileSync(path.join(out, 'index.html'), fs.readFileSync(path.join(HERE, 'page.html'), 'utf8').replace('/*DATA*/null', () => JSON.stringify({ ...model, built }).replace(/</g, '\\u003c')));
}
console.log(`${files.length} files, ${L.length} links, ${calcs.length} server addresses, ${problems.unplaced.length} not placed${problems.unplaced.length ? ': ' + problems.unplaced.map(i => files[i].file).join(' ') : ''}`);
if (process.argv.includes('--problems')) {
  const n = (i) => files[i].file.replace(/^(frontend\/js|backend)\//, '');
  console.log(JSON.stringify({ ...problems, unused: problems.unused.map(n), notLoaded: problems.notLoaded.map(n), unknown: problems.unknown.map(u => `${n(u.file)}:${u.lines} ${u.name}`), lost: problems.lost.map(u => `${n(u.file)} ${u.fn} ${u.url}`), uncalled: problems.uncalled.map(i => calcs[i].method + ' ' + calcs[i].path), loops: problems.loops.map(c => c.map(n)), lateLoops: problems.lateLoops.map(c => c.map(n)), pairs: problems.pairs.map(q => `${n(q.a)} <> ${n(q.b)} ${q.n}`), large: problems.large.map(i => n(i) + ' ' + files[i].lines) }, null, 1));
}
