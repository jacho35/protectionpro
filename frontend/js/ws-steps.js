/* ProtectionPro — WsSteps: one step control for the WiFi and CCTV tabs (UI integration spec D4), in the look of the Solar steps.
 *
 * Space > Access points (or Cameras) > Results. A step is ticked from the plan's own data (rooms or areas drawn, devices placed); the
 * current step is the Results view, else the first one not ticked. The buttons carry the attributes the tab's click handler already reads
 * (`data-wf="view" data-v="plan|results"` or `data-ct=...`), so the tab needs no new handler: Space and the device step show the plan,
 * Results shows the results page. `stepsFor` is pure (node test testing/unit/wssteps.test.js).
 */
const WsSteps = (() => {
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  /** kind 'wifi' | 'cctv'; f = { spaces: rooms or areas on this floor, devices: access points / cameras on this floor, view: 'plan' | 'results' }
   *  → [{ id, label, done, current, v }] */
  function stepsFor(kind, f) {
    const results = f.view === 'results';
    const s = [
      { id: 'space', label: 'Space', done: f.spaces > 0, v: 'plan', hint: f.spaces > 0 ? 'Rooms and areas are drawn on this floor' : 'Draw the rooms or areas first: they are what is covered' },
      { id: 'place', label: kind === 'wifi' ? 'Access points' : 'Cameras', done: f.devices > 0, v: 'plan', hint: f.devices > 0 ? 'Placed on this floor' : 'Place them, or use auto-place' },
      { id: 'results', label: 'Results', done: false, v: 'results', hint: 'Coverage, compliance by room, cabling and PoE' },
    ];
    const next = results ? 2 : s.findIndex(x => !x.done);
    s.forEach((x, i) => { x.current = i === (next < 0 ? 2 : next); });
    return s;
  }
  /** The control as HTML. `attr` is the handler attribute of the tab, e.g. 'data-wf="view"'. */
  function html(kind, f, attr, label) {
    const st = stepsFor(kind, f);
    return `<nav class="wss-steps" aria-label="${esc(label || 'Steps')}"><ol>${st.map((x, i) => `<li><button type="button" class="wss-step${x.done ? ' done' : ''}${x.current ? ' cur' : ''}" ${attr} data-v="${escHtml(x.v)}" data-step="${x.id}" title="${esc(x.hint)}"${x.current ? ' aria-current="step"' : ''}><span class="wss-stepn" aria-hidden="true">${x.done ? '✓' : i + 1}</span>${esc(x.label)}</button></li>`).join('<li class="wss-stepsep" aria-hidden="true"></li>')}</ol></nav>`;
  }
  return { stepsFor, html };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = WsSteps;
