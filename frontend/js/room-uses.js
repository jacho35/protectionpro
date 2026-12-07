/* ProtectionPro — the room facts every building tool shares: what the space is used for, its ceiling height and
 * whether it is on an escape route.
 *
 * A room (`pm.rooms[]`, kind room) keeps them on itself:
 *   room.use     one id of USES below (absent = not set; tools then keep their own old defaults)
 *   room.ceilH   floor-to-ceiling height in m (a ceiling section sets it to its lowest point)
 *   room.escape  true / false; absent = from the use (corridors, stairs, lobbies are escape routes)
 *
 * Each tool keeps only what it alone needs and, where the user departs from the use, its own override:
 *   Lighting  room.lighting.task         (absent = the use's task)
 *   Fire      room.fire.detector         (auto = the use's detector, by PlanBdRules)
 *   WiFi      settings.wifi.uses[roomId] (absent = the use's target)
 *   CCTV      settings.cctv.uses[roomId] (absent = the use's level)
 * A tool asks `lightTask(room)`, `fireUse(room)`, `wifiUse(room)`, `cctvUse(room)`, `escapeOf(room)`, `ceilOf(room)`.
 *
 * `migrate(pm)` (state.js load) fills `use` and `ceilH` from the old per-tool fields without deleting them, and
 * freezes WiFi / CCTV's old default as an override on a room that gains a use, so no result changes on load.
 *
 * Pure (no DOM); node-tested: testing/unit/roomuses.test.js.
 */

const RoomUses = (() => {
  //   id           name                          lighting task    fire use     WiFi       CCTV        escape
  const USES = [
    { id: 'office',    name: 'Office',                      light: 'off_writing',   fire: 'office',    wifi: 'general', cctv: 'none',      escape: false },
    { id: 'meeting',   name: 'Meeting / boardroom',         light: 'off_meeting',   fire: 'office',    wifi: 'video',   cctv: 'none',      escape: false },
    { id: 'classroom', name: 'Classroom / training',        light: 'edu_class',     fire: 'office',    wifi: 'video',   cctv: 'none',      escape: false },
    { id: 'reception', name: 'Reception / entrance hall',   light: 'gen_lobby',     fire: 'stair',     wifi: 'general', cctv: 'recognise', escape: true },
    { id: 'corridor',  name: 'Corridor',                    light: 'gen_corridor',  fire: 'corridor',  wifi: 'low',     cctv: 'observe',   escape: true },
    { id: 'stair',     name: 'Stairway / lobby',            light: 'gen_stairs',    fire: 'stair',     wifi: 'none',    cctv: 'observe',   escape: true },
    { id: 'toilet',    name: 'Toilet / washroom',           light: 'gen_wc',        fire: 'other',     wifi: 'none',    cctv: 'none',      escape: false },
    { id: 'kitchen',   name: 'Kitchen / pantry / canteen',  light: 'gen_canteen',   fire: 'kitchen',   wifi: 'general', cctv: 'none',      escape: false },
    { id: 'store',     name: 'Store room',                  light: 'gen_store',     fire: 'warehouse', wifi: 'low',     cctv: 'detect',    escape: false },
    { id: 'plant',     name: 'Plant / switch room',         light: 'gen_plant',     fire: 'plant',     wifi: 'low',     cctv: 'observe',   escape: false },
    { id: 'it',        name: 'Server / IT room',            light: 'gen_plant',     fire: 'it',        wifi: 'general', cctv: 'recognise', escape: false },
    { id: 'workshop',  name: 'Workshop',                    light: 'ind_medium',    fire: 'workshop',  wifi: 'general', cctv: 'observe',   escape: false },
    { id: 'warehouse', name: 'Warehouse',                   light: 'gen_store',     fire: 'warehouse', wifi: 'general', cctv: 'observe',   escape: false },
    { id: 'sleeping',  name: 'Bedroom / sleeping',          light: 'off_filing',    fire: 'sleeping',  wifi: 'general', cctv: 'none',      escape: false },
    { id: 'retail',    name: 'Retail / sales',              light: 'retail_sales',  fire: 'other',     wifi: 'general', cctv: 'recognise', escape: false },
    { id: 'parking',   name: 'Indoor parking',              light: 'gen_parking',   fire: 'plant',     wifi: 'none',    cctv: 'recognise', escape: false },
    { id: 'other',     name: 'Other',                       light: 'off_writing',   fire: 'other',     wifi: 'general', cctv: 'observe',   escape: false },
  ];
  // The tools' defaults before a room had a use (kept for a room with none, so old projects read as they did).
  const OLD = { light: 'off_writing', fire: null, wifi: 'general', cctv: 'observe', ceilH: 2.7 };
  // A fire use (the old room.fire.use) → the shared use it came from.
  const FROM_FIRE = { office: 'office', corridor: 'corridor', stair: 'stair', sleeping: 'sleeping', kitchen: 'kitchen', plant: 'plant',
    workshop: 'workshop', warehouse: 'warehouse', it: 'it', other: 'other' };

  const byId = (id) => USES.find(u => u.id === id) || null;
  const isRoom = (r) => !!r && (!r.kind || r.kind === 'room');
  const useOf = (room) => (room && byId(room.use)) || null;
  const num = (v) => { const x = Number(v); return Number.isFinite(x) && x > 0 ? x : null; };

  /** The shared use, else the old room.fire.use read through FROM_FIRE (a file not yet migrated) → a USES row or null. */
  function rowOf(room) {
    const u = useOf(room); if (u) return u;
    const f = room && room.fire && FROM_FIRE[room.fire.use];
    return f ? byId(f) : null;
  }
  /** The ceiling height (m): the room's own, else the lighting or fire one of an older file, else `dflt` (null when none). */
  function ceilOf(room, dflt = null) {
    if (!room) return dflt;
    return num(room.ceilH) || num(room.lighting && room.lighting.ceilH) || num(room.fire && room.fire.ceilH) || dflt;
  }
  function escapeOf(room) {
    if (room && typeof room.escape === 'boolean') return room.escape;
    const u = rowOf(room); return !!(u && u.escape);
  }
  function lightTask(room) { const u = rowOf(room); return u ? u.light : OLD.light; }
  function fireUse(room) { const u = rowOf(room); return u ? u.fire : null; }
  function wifiUse(room, overrides) { const o = overrides && room && overrides[room.id]; if (o) return o; const u = rowOf(room); return u ? u.wifi : OLD.wifi; }
  function cctvUse(room, overrides) { const o = overrides && room && overrides[room.id]; if (o) return o; const u = rowOf(room); return u ? u.cctv : OLD.cctv; }
  /** Whether a tool's stored value departs from what the room's use gives (for "from use" / "set here" labels). */
  function isOverride(room, tool, value) {
    const u = rowOf(room);
    if (value == null || value === '') return false;
    return u ? u[tool] !== value : value !== OLD[tool];
  }

  /**
   * Set the room's use. A lighting task that still followed the old use (not edited, the old use's task) follows the
   * new one, so a change of use moves the lighting targets too; an edited or hand-picked task stays.
   * `applyTask(room, key)`: the lighting module's task setter (RoomLighting.applyTask), injected so this stays pure.
   */
  function setUse(room, id, applyTask) {
    const prev = rowOf(room), next = byId(id);
    const L = room.lighting;
    const followed = !L || !L.task || (!L.edited && L.task === (prev ? prev.light : OLD.light));
    if (next) room.use = next.id; else delete room.use;
    if (room.fire && room.fire.use) delete room.fire.use;   // the shared use replaces it
    if (followed && L && L.task && typeof applyTask === 'function') applyTask(room, next ? next.light : OLD.light);
    return room;
  }
  /** Set the ceiling height; the lighting copy follows for one release (older collaborators read it). */
  function setCeil(room, h) {
    const v = num(h);
    if (v == null) { delete room.ceilH; return room; }
    room.ceilH = +v.toFixed(3);
    if (room.lighting && typeof room.lighting === 'object') room.lighting.ceilH = room.ceilH;
    if (room.fire && room.fire.ceilH != null) delete room.fire.ceilH;
    return room;
  }
  function setEscape(room, v) {
    if (v === 'auto' || v == null || v === '') delete room.escape; else room.escape = v === true || v === 'yes' || v === 'true';
    return room;
  }

  /**
   * Fill the shared fields of every indoor room of a plan (every floor) from the old per-tool ones, deleting nothing.
   * A room that gains a use keeps WiFi's and CCTV's old default as an override where that tool is set up, so their
   * results do not change on load. → number of rooms changed.
   */
  function migrate(pm) {
    if (!pm) return 0;
    const floors = Array.isArray(pm.floors) && pm.floors.length ? pm.floors : [pm];
    const S = pm.settings || {};
    let n = 0;
    const seen = new Set();
    for (const fl of floors) for (const r of ((fl.data || fl).rooms || [])) {
      if (!isRoom(r) || seen.has(r)) continue; seen.add(r);
      let changed = false;
      if (!r.use && r.fire && FROM_FIRE[r.fire.use]) {
        r.use = FROM_FIRE[r.fire.use]; changed = true;
        const u = byId(r.use);
        for (const [tool, key] of [['wifi', 'wifi'], ['cctv', 'cctv']]) {
          const st = S[tool];
          if (st && typeof st === 'object') {
            if (!st.uses || typeof st.uses !== 'object') st.uses = {};
            if (!st.uses[r.id] && u[key] !== OLD[key]) st.uses[r.id] = OLD[key];
          }
        }
      }
      if (num(r.ceilH) == null) {
        const h = num(r.lighting && r.lighting.ceilH) || num(r.fire && r.fire.ceilH);
        if (h != null) { r.ceilH = h; changed = true; }
      }
      if (changed) n++;
    }
    return n;
  }

  function options(sel, blank = 'Not set') {
    const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
    return `<option value=""${sel ? '' : ' selected'}>${esc(blank)}</option>` + USES.map(u => `<option value="${u.id}"${u.id === sel ? ' selected' : ''}>${esc(u.name)}</option>`).join('');
  }
  const nameOf = (id) => { const u = byId(id); return u ? u.name : 'Not set'; };

  return { USES, OLD, FROM_FIRE, byId, rowOf, isRoom, ceilOf, escapeOf, lightTask, fireUse, wifiUse, cctvUse, isOverride,
    setUse, setCeil, setEscape, migrate, options, nameOf };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = RoomUses;
