// Help: every link leads somewhere, no article is swallowed by its neighbour, every guide picture exists. node testing/unit/helplinks.test.js
const fs = require('fs'), path = require('path'), vm = require('vm'), assert = require('assert');
const J = path.join(__dirname, '../../frontend/js/'), read = (f) => fs.readFileSync(J + f, 'utf8');
const ctx = { document: { addEventListener() {} } };
vm.createContext(ctx);
const arts = ['cables', 'design', 'dynamics', 'faults', 'flow', 'protect', 'workflow'];
vm.runInContext('var HELP_ARTICLES = [];', ctx);
for (const a of arts) vm.runInContext(read(`help-${a}.js`), ctx);
vm.runInContext(read('help-guides.js').replace(/^const /gm, 'var '), ctx);
const A = ctx.HELP_ARTICLES, G = ctx.HELP_GUIDES, ids = [...A, ...G].map(x => x.id), known = new Set(ids);
assert.strictEqual(known.size, ids.length, 'an id is used twice');
const need = ['design-plan', 'design-admd', 'design-retic-vd', 'design-roomlight', 'design-types', 'cable-sizing', 'overhead-line'];
for (const id of need) assert(known.has(id), `help lost: ${id}`);
const buildingGuide = G.find(g => g.id === 'building-3d');
assert(buildingGuide && ctx.HELP_GUIDES_FOR_TYPE.building.includes(buildingGuide.id), 'Building 3D guide is missing');
assert(buildingGuide.steps.filter(s => s.shot).length >= 5, 'Show the main viewer controls');
const bad = [];
const count = (t, re) => (t.match(re) || []).length;
for (const a of A) if (count(a.html, /\\left(?![a-z])/g) !== count(a.html, /\\right(?![a-z])/g)) bad.push(`${a.id}: \\left without \\right`);
for (const a of A) if (/[\t\r\f\v\x08]/.test(a.html)) bad.push(`${a.id}: a control character, usually a broken \\theta or \\right`);
for (const a of A) for (const m of a.html.matchAll(/data-help="([^"]+)"/g)) if (!known.has(m[1])) bad.push(`${a.id} → ${m[1]}`);
for (const g of G) {
  for (const r of g.related || []) if (!known.has(r.help)) bad.push(`${g.id} → ${r.help}`);
  for (const s of g.steps) {
    for (const m of s.html.matchAll(/data-help="([^"]+)"/g)) if (!known.has(m[1])) bad.push(`${g.id} → ${m[1]}`);
    if (s.shot && !fs.existsSync(path.join(J, '../img/help', s.shot.file))) bad.push(`${g.id}: no picture ${s.shot.file}`);
  }
  if (!ctx.HELP_GUIDE_GROUPS.some(x => x.id === g.group)) bad.push(`${g.id}: no group ${g.group}`);
}
for (const [t, list] of Object.entries(ctx.HELP_GUIDES_FOR_TYPE)) for (const id of list) if (!G.some(g => g.id === id)) bad.push(`${t} lists ${id}`);
assert.deepStrictEqual(bad, []);
console.log(`ok   help links: ${A.length} articles, ${G.length} guides`);
