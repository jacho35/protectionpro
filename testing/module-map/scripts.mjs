// Browser side of the module map. The scripts share one global scope (no imports), so a link is
// "this file uses a name that another file declares". Parsed with acorn and resolved with a scope analysis:
// a local variable that happens to share a global's name is not a link.
import fs from 'node:fs';
import path from 'node:path';
import * as acorn from 'acorn';

const MUTATORS = new Set(['push', 'splice', 'set', 'delete', 'clear', 'pop', 'shift', 'unshift', 'sort', 'reverse', 'add', 'fill']);
const isFn = (n) => n && (n.type === 'FunctionExpression' || n.type === 'ArrowFunctionExpression' || n.type === 'FunctionDeclaration');
const kids = (n) => { const o = []; for (const k in n) { if (k === 'type' || k === 'start' || k === 'end' || k === 'loc') continue; const v = n[k]; if (Array.isArray(v)) { for (const x of v) if (x && x.type) o.push(x); } else if (v && v.type) o.push(v); } return o; };
const keyOf = (k) => (k.type === 'Identifier' || k.type === 'PrivateIdentifier' ? k.name : k.type === 'Literal' ? String(k.value) : null);

function patNames(p, out = []) {
  if (!p) return out;
  if (p.type === 'Identifier') out.push(p.name);
  else if (p.type === 'ObjectPattern') p.properties.forEach(q => patNames(q.type === 'RestElement' ? q.argument : q.value, out));
  else if (p.type === 'ArrayPattern') p.elements.forEach(q => patNames(q, out));
  else if (p.type === 'AssignmentPattern') patNames(p.left, out);
  else if (p.type === 'RestElement') patNames(p.argument, out);
  return out;
}
function vars(n, out) {                                     // var declarations, not into nested functions
  if (isFn(n)) return out;
  if (n.type === 'VariableDeclaration' && n.kind === 'var') n.declarations.forEach(d => patNames(d.id, out));
  kids(n).forEach(k => vars(k, out));
  return out;
}
function lexical(body) {
  const out = [];
  for (const s of body) {
    if (s.type === 'VariableDeclaration' && s.kind !== 'var') s.declarations.forEach(d => patNames(d.id, out));
    else if ((s.type === 'FunctionDeclaration' || s.type === 'ClassDeclaration') && s.id) out.push(s.id.name);
  }
  return out;
}

export function readScripts(root) {
  const dir = path.join(root, 'frontend/js');
  const html = fs.readFileSync(path.join(root, 'frontend/index.html'), 'utf8');
  const loaded = new Map([...html.matchAll(/<script[^>]*\bsrc="js\/([^"?]+)/g)].map((m, i) => [m[1], i]));
  const files = fs.readdirSync(dir).filter(f => f.endsWith('.js')).sort().map(f => {
    const src = fs.readFileSync(path.join(dir, f), 'utf8');
    return { file: 'frontend/js/' + f, name: f, src, ast: acorn.parse(src, { ecmaVersion: 'latest', sourceType: 'script', locations: true }), order: loaded.has(f) ? loaded.get(f) : null };
  });
  // ── who declares which global ──
  const owner = new Map(), twice = [];
  const own = (g, f) => { if (owner.has(g) && owner.get(g) !== f) twice.push([g, owner.get(g), f]); else owner.set(g, f); };
  for (const F of files) {
    [...lexical(F.ast.body), ...vars(F.ast, [])].forEach(g => own(g, F.file));
    const wins = (n) => { if (n.type === 'AssignmentExpression' && n.left.type === 'MemberExpression' && !n.left.computed && n.left.object.name === 'window' && !n.left.property.name.startsWith('on') && !owner.has(n.left.property.name)) own(n.left.property.name, F.file); kids(n).forEach(wins); };
    wins(F.ast);
  }
  const buttons = new Map();
  for (const m of html.matchAll(/<(button|a)\b([^>]*)>([\s\S]*?)<\/\1>/g)) {
    const id = (m[2].match(/\bid="([^"]+)"/) || [])[1]; if (!id) continue;
    const text = m[3].replace(/<svg[\s\S]*?<\/svg>/g, '').replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&[a-z#0-9]+;/g, ' ').replace(/\s+/g, ' ').trim();
    buttons.set(id, text || (m[2].match(/\btitle="([^"]+)"/) || [])[1] || id);
  }
  const res = files.map(F => analyse(F, owner, buttons));
  return { files: res, owner, twice, buttons, loaded };
}

function analyse(F, owner, buttons) {
  const refs = new Map(), calls = new Map(), data = new Map(), urls = [], stores = new Set(), unknown = new Map(), apiMethods = new Map();
  let startup = false;
  const inner = new Set();                                    // functions declared inside the start-up code
  const src = (n) => F.src.slice(n.start, n.end);
  const add = (map, k, v) => { if (!map.has(k)) map.set(k, new Set()); if (v != null) map.get(k).add(v); };
  const find = (sc, name) => { for (let s = sc; s; s = s.up) if (s.names.has(name)) return s; return null; };
  const scope = (up, names) => ({ up, names: new Map(names.map(n => [n, null])) });
  // A path into AppState: ['planMarkup', 'rooms'], also through `const pm = AppState.planMarkup`.
  const state = (n, sc) => {
    if (!n) return null;
    if (n.type === 'ChainExpression' || n.type === 'ParenthesizedExpression') return state(n.expression, sc);
    if (n.type === 'LogicalExpression') return state(n.left, sc) || (n.operator === '&&' ? state(n.right, sc) : null);
    if (n.type === 'Identifier') { const s = find(sc, n.name); return s && s.up ? s.names.get(n.name) : n.name === 'AppState' ? [] : null; }
    if (n.type === 'ThisExpression') return F.name === 'state.js' ? [] : null;
    if (n.type === 'MemberExpression') { const b = state(n.object, sc); return b && (n.computed ? b : [...b, n.property.name]); }
    return null;
  };
  const touch = (p, write, fn) => { if (!p || !p.length) return; const k = p.slice(0, 2).join('.'); if (!data.has(k)) data.set(k, { read: 0, write: 0, fns: new Set() }); data.get(k)[write ? 'write' : 'read']++; if (write) data.get(k).fns.add(fn); };
  const template = (n) => n.type === 'Literal' && typeof n.value === 'string' ? n.value : n.type === 'TemplateLiteral' ? n.quasis.map((q, i) => q.value.cooked + (n.expressions[i] ? (src(n.expressions[i]) === 'API_BASE' ? '\u0001' : '*') : '')).join('') : n.type === 'BinaryExpression' && n.operator === '+' ? (template(n.left) || '') + (template(n.right) || '*') : null;

  function visit(n, sc, fn, obj) {
    if (!n) return;
    switch (n.type) {
      case 'Identifier': {
        const s = find(sc, n.name);
        if (s && s.up) { if (inner.has(n.name)) add(calls, fn, F.name + ':' + n.name); return; }      // a local variable, or a function inside the start-up code
        const o = owner.get(n.name);
        if (o && o !== F.file) add(refs, n.name, null);
        else if (o) add(calls, fn, n.name);                                         // own function used by name
        else if (!s) { if (!unknown.has(n.name)) unknown.set(n.name, []); unknown.get(n.name).push(n.loc.start.line); }
        return;
      }
      case 'MemberExpression': {
        const p = state(n, sc); if (p) touch(p, false, fn);
        if (n.object.type === 'Identifier' && !n.computed) {
          const g = n.object.name, s = find(sc, g), m = n.property.name;
          if (g === 'window' && !s && owner.has(m) && owner.get(m) !== F.file) add(refs, m, null);
          if (!(s && s.up) && owner.has(g)) { add(calls, fn, `${g}.${m}`); if (owner.get(g) !== F.file) add(refs, g, m); if (g === 'API') { if (!apiMethods.has(m)) apiMethods.set(m, new Set()); apiMethods.get(m).add(fn); } }
        }
        if (n.object.type === 'ThisExpression' && obj && !n.computed) add(calls, fn, `${obj}.${n.property.name}`);
        visit(n.object, sc, fn, obj); if (n.computed) visit(n.property, sc, fn, obj);
        return;
      }
      case 'AssignmentExpression': case 'UpdateExpression': {
        const t = n.left || n.argument, p = t.type === 'MemberExpression' ? state(t, sc) : null; if (p) touch(p, true, fn);
        // el.onclick = handler
        if (n.right && t.type === 'MemberExpression' && t.property.name === 'onclick') { const id = button(t.object); if (id) { visit(t, sc, fn, obj); visit(n.right, sc, 'button:' + id, obj); return; } }
        break;
      }
      case 'UnaryExpression': if (n.operator === 'typeof' && n.argument.type === 'Identifier') return;   // only asks whether it is there
        if (n.operator === 'delete') { const p = state(n.argument, sc); if (p) touch(p, true, fn); } break;
      case 'CallExpression': {
        const c = n.callee.type === 'ChainExpression' ? n.callee.expression : n.callee;
        if (c.type === 'MemberExpression' && !c.computed) {
          const m = c.property.name;
          if (MUTATORS.has(m)) { const p = state(c.object, sc); if (p) touch(p, true, fn); }
          if (m === 'assign' && c.object.name === 'Object' && n.arguments[0]) { const p = state(n.arguments[0], sc); if (p) touch(p, true, fn); }
          if ((m === 'setItem' || m === 'getItem') && c.object.name === 'localStorage' && n.arguments[0]) { const t = template(n.arguments[0]); if (t) stores.add(t); }
          if (m === 'addEventListener') { const id = button(c.object); if (id) { visit(c, sc, fn, obj); n.arguments.forEach(a => visit(a, sc, 'button:' + id, obj)); return; } }
          if (((F.name === 'api.js' && c.object.type === 'ThisExpression') || c.object.name === 'API') && /^request/.test(m) && n.arguments[0]) { const t = template(n.arguments[0]); if (t) urls.push({ fn, url: '\u0001' + t, method: (n.arguments[1] && template(n.arguments[1])) || 'GET' }); }
        }
        if (c.type === 'Identifier' && c.name === 'fetch' && n.arguments[0]) { const t = template(n.arguments[0]), o = n.arguments[1] ? src(n.arguments[1]) : ''; if (t && t.startsWith('\u0001')) urls.push({ fn, url: t, method: (o.match(/method:\s*'([A-Z]+)'/) || [])[1] || (/\bmethod\b/.test(o) ? '*' : 'GET') }); }
        break;
      }
      case 'VariableDeclaration':
        for (const d of n.declarations) {
          const p = d.init && state(d.init, sc);
          if (p) {
            if (d.id.type === 'Identifier') { const s = find(sc, d.id.name); if (s && s.up) s.names.set(d.id.name, p); }
            else if (d.id.type === 'ObjectPattern') for (const q of d.id.properties) if (q.key && q.value && q.value.type === 'Identifier') { const s = find(sc, q.value.name), pp = [...p, keyOf(q.key)]; touch(pp, false, fn); if (s && s.up) s.names.set(q.value.name, pp); }
          }
          // const Name = { … } at the top level: its methods are Name.method
          const g = !sc.up && d.id.type === 'Identifier' ? d.id.name : null;
          pattern(d.id, sc, fn, obj);
          if (d.init) { if (g && d.init.type === 'ObjectExpression') members(d.init, sc, g); else if (g && isFn(d.init)) visit(d.init, sc, g, null); else if (!g && isFn(d.init) && fn === '(at start-up)' && d.id.type === 'Identifier') visit(d.init, sc, `${F.name}:${d.id.name}`, obj); else visit(d.init, sc, fn, obj); }
        }
        return;
      case 'FunctionDeclaration': case 'FunctionExpression': case 'ArrowFunctionExpression': {
        const name = n.type === 'FunctionDeclaration' && !(sc.up) ? n.id.name : n.type === 'FunctionDeclaration' && fn === '(at start-up)' ? `${F.name}:${n.id.name}` : fn;
        const s = scope(sc, [...n.params.flatMap(q => patNames(q)), ...vars(n.body, []), ...(n.id && n.type === 'FunctionExpression' ? [n.id.name] : []), ...(n.type !== 'ArrowFunctionExpression' ? ['arguments'] : [])]);
        n.params.forEach(q => pattern(q, s, name, obj));
        visit(n.body, s, name, obj);
        return;
      }
      case 'ClassDeclaration': case 'ClassExpression': {
        const o = n.id ? n.id.name : obj; visit(n.superClass, sc, fn, obj);
        for (const m of n.body.body) { if (m.computed) visit(m.key, sc, fn, obj); visit(m.type === 'StaticBlock' ? null : m.value, sc, o && m.key ? `${o}.${keyOf(m.key)}` : fn, o); if (m.type === 'StaticBlock') m.body.forEach(b => visit(b, sc, fn, o)); }
        return;
      }
      case 'BlockStatement': { const s = scope(sc, lexical(n.body)); n.body.forEach(b => visit(b, s, fn, obj)); return; }
      case 'ForStatement': case 'ForInStatement': case 'ForOfStatement': {
        const d = n.init || n.left, s = scope(sc, d && d.type === 'VariableDeclaration' && d.kind !== 'var' ? d.declarations.flatMap(q => patNames(q.id)) : []);
        kids(n).forEach(k => visit(k, s, fn, obj)); return;
      }
      case 'SwitchStatement': { visit(n.discriminant, sc, fn, obj); const s = scope(sc, lexical(n.cases.flatMap(c => c.consequent))); n.cases.forEach(c => { visit(c.test, s, fn, obj); c.consequent.forEach(b => visit(b, s, fn, obj)); }); return; }
      case 'CatchClause': { const s = scope(sc, patNames(n.param)); visit(n.body, s, fn, obj); return; }
      case 'Property': if (n.computed) visit(n.key, sc, fn, obj); visit(n.value, sc, fn, obj); return;
      case 'LabeledStatement': visit(n.body, sc, fn, obj); return;
      case 'BreakStatement': case 'ContinueStatement': case 'MetaProperty': return;
    }
    kids(n).forEach(k => visit(k, sc, fn, obj));
  }
  function pattern(p, sc, fn, obj) {                          // defaults and computed keys inside a pattern
    if (!p || p.type === 'Identifier') return;
    if (p.type === 'AssignmentPattern') { pattern(p.left, sc, fn, obj); visit(p.right, sc, fn, obj); }
    else if (p.type === 'ObjectPattern') p.properties.forEach(q => { if (q.computed) visit(q.key, sc, fn, obj); pattern(q.type === 'RestElement' ? q.argument : q.value, sc, fn, obj); });
    else if (p.type === 'ArrayPattern') p.elements.forEach(q => pattern(q, sc, fn, obj));
    else if (p.type === 'RestElement') pattern(p.argument, sc, fn, obj);
  }
  function members(o, sc, g) {
    for (const p of o.properties) {
      if (p.type === 'SpreadElement') { visit(p.argument, sc, g, g); continue; }
      if (p.computed) visit(p.key, sc, g, g);
      visit(p.value, sc, `${g}.${keyOf(p.key) || '…'}`, g);
    }
  }
  function button(n) { const m = src(n).match(/^(?:document\.getElementById|\$|document\.querySelector)\(\s*['"]#?([\w-]+)['"]\s*\)$/); return m && buttons.has(m[1]) ? m[1] : null; }

  const top = scope(null, [...lexical(F.ast.body), ...vars(F.ast, [])]);
  (function names(n, deep) {
    if (deep && n.type === 'FunctionDeclaration') inner.add(n.id.name);
    if (deep && n.type === 'VariableDeclarator' && isFn(n.init) && n.id.type === 'Identifier') inner.add(n.id.name);
    kids(n).forEach(k => names(k, true));
  })({ type: 'Program', body: F.ast.body.filter(b => b.type === 'ExpressionStatement') }, false);
  for (const s of F.ast.body) {
    if (s.type === 'ExpressionStatement' && s.expression.type !== 'Literal') startup = true;
    visit(s, top, '(at start-up)', null);
  }
  const head = F.src.slice(0, 3000).match(/^\s*(?:\/\*[\s\S]*?\*\/|(?:\/\/[^\n]*\n?)+)/);
  return { file: F.file, name: F.name, order: F.order, lines: F.src.split('\n').length, head: head ? head[0] : '', startup, refs, calls, data, urls, stores, unknown, apiMethods, ast: F.ast, src: F.src };
}
