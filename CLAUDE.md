# CLAUDE.md — ProtectionPro Reference Guide

## Development Workflow Instructions

**After building any feature**, always update `BACKLOG.md`:
1. Delete its line from the `## Outstanding Items — ordered` index at the top
2. Mark the completed item as done in its original section (strikethrough with `~~text~~`)
3. Add a concise entry to the `## Completed` section at the bottom

**Every PR sets the app version to its own PR number**: `APP_VERSION = '2.<PR number>'` in `frontend/js/constants.js` (PR #578 → `2.578`, PR #579 → `2.579`). The number is only known once the PR exists, so open the PR, then push a commit that bumps `APP_VERSION` to it. Bump the `?v=` cache-bust on `constants.js` (and on any other file the PR changes) in `index.html` to the same version in the same commit.

**Engine reviews, audits, method/validation write-ups and roadmaps** (`*_REVIEW.md`, `ENGINE_REVIEW_*.md`, `EARTH_GRID_METHOD.md`, `FEATURE_GAP_ANALYSIS.md`, `TRANSIENT_STABILITY_ROADMAP.md`, `QUANTITY_RULES_PLAN.md`, `audit-history/`) live in `reviews/` — local only, gitignored. Code comments refer to them as `reviews/<file>`; put new ones there, never in the repo root. **User-facing text (help articles, PDF reports, verification-template descriptions, UI strings) never cites a `.md` file** — users can't open them; state the result instead.

## What is ProtectionPro?

A browser-based power systems engineering tool for designing single-line diagrams (SLDs) and running electrical analysis. Think of it as a lightweight, web-based alternative to ETAP.

## Tech Stack

- **Frontend**: Vanilla JavaScript (ES6+), HTML5, CSS3, SVG — no framework, no bundler
- **Backend**: Python 3.12, FastAPI 0.115.0, SQLAlchemy ORM, SQLite
- **Analysis**: NumPy/SciPy for numerical solvers
- **Deployment**: Docker Compose (backend + nginx frontend)

## Project Structure

```
frontend/index.html, css/, js/   SPA; classic-script globals, no bundler; one js file per feature
frontend/samples/                start-screen sample projects — GENERATED (testing/samples/build_samples.mjs)
backend/main.py                  FastAPI app; routes/ (analysis, projects, reports, auth, libraries, collab WS)
backend/analysis/                one engine per study (fault, loadflow, arcflash, cable_sizing, plan/retic/lighting engines …)
backend/tests/                   pytest suite (test_regression.py = standards-anchored hand calcs)
clients/python, clients/mcp      API client + MCP server
testing/                         generators, verification cases, headless UI checks
docs/                            CODEMAP.md (every file, what it owns), ENGINES.md (endpoints + engine internals)
```

**Before changing a file, read its entry in `docs/CODEMAP.md`** (`grep -n '<file>' docs/CODEMAP.md`) — it records the

`docs/MODULE_MAP.md`: which file uses which, and which server address leads to which engine. Generated: after adding, renaming or reconnecting files run `cd testing/module-map && npm install && node build.mjs`. A new file needs a block in `blocks.json` (the script names the files that have none).
module's ownership rules, invariants and node tests. **Before changing an engine or endpoint, read its section in
`docs/ENGINES.md`.** Update the entry in the same PR when behaviour changes; a new file gets a new entry.

Solar roofs and arrays have their own tab, **Solar PV** (workspace `solar`: the plan in mode Solar, with Underlays beside it; Floor plans / Site plan never show that mode), and one toolbar across its top (`solar-bar.js`): every action on the plan or its 3D view goes there, not in the palette.

Frontend areas by file prefix: single line `canvas/wiring/symbols/properties/components/undo`; results `resultview/resultspanel/issues/fixes`;
site plan `plan-*.js`; Demand / reticulation `retic*.js`; street & road lighting `streetlight/sl-*/roadlight/roadplan*/roadsections*`;
indoor/outdoor lighting `lightws/roomcalc/areacalc/sportslight/emergcalc/obtrusive/light*`; boards & schedules `db*.js/schedules`;
libraries `cablelib/standard-data/libraries/shared-libs/submissions`; quantities `rates/boq/quantities/cableschedules`;
collaboration & sync `collab/collab-data/sync/links/history`; drawings & export `sheetprint/drawingset/sldexport/vectorpdf/dxfwriter/plan-dxf`.

## Application Flow

### Startup

1. Backend: `uvicorn backend.main:app` starts FastAPI on port 8000
2. Backend serves frontend static files from `./frontend` at root `/`
3. On startup, SQLite database is initialized via SQLAlchemy
4. Frontend loads `index.html` → `DOMContentLoaded` triggers module init in `app.js`
5. Modules initialize in order: Canvas → Sidebar → Wiring → Properties → Annotations → Project → StandardData → TCC → UndoManager → MiniMap

### User Workflow

1. **Draw**: Drag components from sidebar onto SVG canvas → snap to grid
2. **Connect**: Wire mode (W key) draws orthogonal connections between component ports
3. **Configure**: Select component → edit electrical parameters in properties panel
4. **Analyze**: Toolbar buttons send project data to backend analysis endpoints
5. **Review**: Results appear as draggable annotation badges on the diagram
6. **Export**: Save project to DB, or export as JSON/SVG/PNG/CSV/PDF

## State Management

All state lives in `state.js` as a global `AppState` object:

```javascript
AppState = {
  components: [],          // Array of {id, type, x, y, rotation, props, labelOffsets}
  wires: [],               // Array of {id, fromComponent, fromPort, toComponent, toPort}
  selection: Set,           // Selected component/wire IDs
  clipboard: [],            // Copy/paste buffer
  mode: 'select',          // MODE.SELECT | MODE.WIRE | MODE.PLACE | MODE.PAN ('select'/'wire'/'place'/'pan')
  faultResults: null,       // One field PER STUDY — loadFlowResults, arcFlashResults, cableSizingResults,
  loadFlowResults: null,    //   motorStartingResults, stabilityResults, dbCheckResults, … (see the
  // …                      //   RESULT_SLOTS in state.js). There is no analysisResults.
  projectName: string,
  baseMVA: 100,
  frequency: 50,
  scenarios: [],            // Named network configuration snapshots
  nextId: int               // Counter behind genId(prefix) → string ids like 'bus_3', 'motor_induction_7'
}
```

## Canvas Architecture

SVG-based rendering with 5 ordered layers:
1. **Diagram background** — grid lines
2. **Components** — IEC symbol SVG groups
3. **Wires** — orthogonal polyline connections
4. **Annotations** — result badges and labels
5. **Overlay** — selection box, drag preview

Key behaviors: snap-to-grid (20px), zoom 10%-500%, pan via middle-click/scroll, rotation (0/90/180/270), dynamic bus resizing via side handles.

## API Endpoints and Analysis Engines

All analysis endpoints are `POST /api/analysis/*` and accept ProjectData JSON (a few take their own form — noted per row).
The full endpoint table (analysis, projects, user / shared libraries, reports) and each engine's internals
(fault, load flow, voltage stability, contingency, time series, dynamic motor starting, arc flash) are in `docs/ENGINES.md`.
Rules that cut across engines:
- Changeover switches never reach an engine: every route calls `expand_changeovers`; extend that rewrite, never add `changeover` to engine code.
- Every AC engine runs `insert_implicit_load_buses`; chain walkers need `tag_transformer_hv_ports` after the other pre-passes.
- Breaker pickups go through `cbElementsA` / `cbPickupRefA` (constants.js) or `backend/analysis/cb_settings.py` — never `Ir × pickup` by hand.
- Engine results must be native Python types (cast numpy scalars) or FastAPI 500s.

## Database

SQLite; the main table is `Project` (plus users, folders, revisions, shares, plan images and `user_libraries`, `user_default_rates` — one row per user — and `shared_libraries` / `shared_library_members` / `shared_library_entries`):

```
Project:
  id          INTEGER PRIMARY KEY
  name        VARCHAR(255)
  data        TEXT          -- Full ProjectData as JSON string
  base_mva    FLOAT         -- Default 100.0
  frequency   INTEGER       -- Default 50 Hz
  created_at  DATETIME
  updated_at  DATETIME
```

DB path: `DATABASE_URL` env var, defaults to `sqlite:///./protectionpro.db`

## Component Types (43 — 34 power + 9 control-circuit)

| Category | Components |
|---|---|
| **Sources** | Utility Source, Generator, Solar PV, Wind Turbine, Battery Storage |
| **Distribution** | Bus, Transformer, Autotransformer, Cable/Feeder, Bus Duct |
| **Protection** | Circuit Breaker, Fuse, Relay, Switch, Changeover Switch (3-port: in_1 / in_2 / out) |
| **Instruments & Metering** | Current Transformer (CT), Potential Transformer (PT), Energy Meter, BMS Gateway and Plant Controller (no power ports, like a relay; the controller's dashed lines to the PCC device it measures and the sources it controls are drawn by `Canvas.renderControllerLinks`) |
| **Loads** | Induction Motor, Synchronous Motor, Static Load, Distribution Board, DC Load, Variable Frequency Drive |
| **DC systems** | UPS, Rectifier, Battery Charger, DC Battery |
| **Other** | SVC / STATCOM, Capacitor Bank, Surge Arrester, Off-page Connector |
| **Control** | Control Supply, Control Breaker (MCB), Pushbutton NO / NC, Selector Switch, Contact NO / NC, Coil / Relay, Pilot Lamp |

Component definitions (default props, ports, SVG dimensions) are in `constants.js` under `COMPONENT_DEFS`.

## Built-in Libraries

- **Cable Library** (~140 entries, the only cable library in the app — `STANDARD_CABLES`, read through `CableLib`): MV/LV armoured multicore Cu/Al XLPE/PVC 0.4-33kV (MV 3-core, LV 4-core), LV 2-core single-phase service cables, building wiring (T+E, H07V-R singles, Surfix, control) and insulated earth conductors (`construction: 'earth'`, Cu 1.5–300 mm² and Al 16–300 mm², offered only as the earth conductor in Demand's earth-fault / ECC checks). Each entry has `construction` + `cores`. Demand, plans, SLD and DB schedules all pick from it; rate/termination keys come from the entry's id. Never add a second cable list
- **Transformer Library** (22 entries): 100kVA-80MVA, vector groups, impedance values

Both are editable via the Settings modal and can be reset to defaults.

## Keyboard Shortcuts

| Key | Action |
|---|---|
| V | Select mode |
| W | Wire mode |
| Delete | Delete selected |
| Ctrl+K | Search every command, analysis, export and setting |
| Ctrl+S | Save project |
| Ctrl+Z | Undo |
| Ctrl+Shift+Z | Redo |
| Ctrl+C/V/X | Copy/Paste/Cut |
| Ctrl+A | Select all |
| Ctrl+D | Duplicate |
| R | Rotate selected 90° |
| Escape | Cancel / deselect |

## Running Locally

```bash
# Quick start
./run.sh

# Manual
pip install -r backend/requirements.txt
python -m uvicorn backend.main:app --host 0.0.0.0 --port 8000 --reload

# Docker
docker-compose up --build
```

Access at `http://localhost:8000`

## Authentication

JWT bearer auth (`backend/auth.py`, `routes/auth.py`, frontend `auth.js` login gate; `setup.js` wizard on a server with no users). Invites (`/auth/invites`, optionally emailed, expiry in days) and password reset (`/auth/forgot` → emailed 1-hour single-use link, `/auth/reset`; admin `/auth/users/{id}/reset-link` for servers without email) work with or without a mail server — links are `/#invite=<code>` and `/#reset=<token>`. Every `/api/*` route except `/api/auth/*` and `/api/health` needs `Authorization: Bearer <token>`. The first registered user is the admin; further users register with an admin-minted invite code. Projects are owned per user and can be shared (`/api/projects/{id}/shares`, view/edit). CORS allows all origins.

## Testing

Backend tests live in `backend/tests/` (35 modules, ~920 tests; CI runs all of them). The core is `test_regression.py` — standards-anchored hand calculations (IEC 60909, IEEE 1584-2002 and 1584-2018, IEEE 80, …) that pin the analysis engines; the other modules cover specific engines, review-finding fixes, auth, projects and libraries. `test_verification_templates.py` re-runs every in-app verification template (built from `testing/case-*/project.json`) and asserts its expected numbers, which live in `EXPECTED` in `testing/build_verification_templates.py` — change them there and regenerate `frontend/js/verification-templates.js` with `python testing/build_verification_templates.py`, never by hand. Which analyses have an independent reference and which only consistency tests: `testing/README.md` → Coverage. Run the suite inside the backend Docker image:

```bash
docker run --rm -v "$PWD":/work -w /work protectionpro-backend \
  sh -c "pip install pytest httpx -q && python -m pytest backend/tests/ -q"
```

Run these after any change to `backend/analysis/`. Frontend testing is mostly manual via the browser UI; `node --check frontend/js/*.js` catches syntax errors. The one automated UI check is `testing/ui/verify_templates_ui.mjs` (CI job `ui-templates`): it loads every verification template through Project → Templates in headless Chromium, runs its study from the Analyse menu and asserts the expected numbers — run it against a full stack on a throwaway DB (see its header). The `verify` skill (`.claude/skills/verify/SKILL.md`) is the playbook for driving the app headlessly. CI also runs `testing/case-new-features-verification/verify_new_features.py --no-results` (21 closed-form checks of the newer engines; exits 1 on any FAIL).

## Key Conventions

- Frontend files are classic scripts loaded by `index.html` (each module is a global, e.g. `AppState`, `Retic`) — no build step
- **GENERATED files are never hand-edited** — change the source data and re-run the generator named in their `docs/CODEMAP.md` entry: `frontend/samples/*.json`, `vendor-trip-units*.js`, `vendor-cascading.js`, `js/lib/pdf-fonts.js`, `iec-60364-data.js` / `iec_60364_data.py`, `cascading_data.py`, `vendor-aps.js` (testing/vendor-aps/build_vendor_aps.py), `vendor-cameras.js` (testing/vendor-cameras/build_vendor_cameras.py), `verification-templates.js`, `img/help/*.png`, `backend/mcp_catalog.json` (clients/mcp/build_catalog.mjs), `clients/mcp/protectionpro_mcp/tools.json` (clients/mcp/build_tools.py)
- One cable library (`STANDARD_CABLES` via `CableLib`); never add a second cable list
- All analysis requests send the full ProjectData JSON to the backend
- Each study's results are stored on their own AppState field (`faultResults`, `loadFlowResults`, …) and rendered as SVG annotations
- Component IDs are strings from `AppState.genId(type)`: type + `_` + the `nextId` counter (e.g. `bus_1`, `transformer_2`)
- The undo system takes full state snapshots (not diffs)
- Dark mode preference persists via `localStorage` key `'protectionpro-dark-mode'`

## Editing nodes and areas (one gesture set everywhere)

Every editor that has a polyline, polygon or picked region uses the same gestures. A new feature with nodes or areas must follow this table (and must not give Shift or Alt another meaning on that canvas):

| Gesture | Nodes of a line / outline | Picked areas (detect, kerbs, road reserve) |
|---|---|---|
| **Shift-click** on an edge | add a node there (then drag it) | Pick kerbs: take just that drawn piece; Detect: add to the staged set |
| **Alt-click** on a node | remove it (the two ends of a line stay; a polygon keeps at least 3 corners, a line 2) | subtract (Alt-click a street in the reserve tool drops it) |
| **Double-click** | alias: on an edge adds a node, on a node removes it | — |
| **Drag** a node | move it (snaps like the tool does) | — |
| Backspace / Enter / Esc | take the last point or pick back / finish or create / leave | same |

Where it is done: plan routes, trenches and rooms in `plan-tools.js` (select tool: `deleteVertexAt`, `_roomEdgeAt`; a midpoint drag also adds a corner to a room or trench), road crossings in `plan-tools.js` too (drag one to move it, drag an end handle of a selected one; drawn by duct size, `PLAN_DEFS.crossings.style`; a crossing of several ducts is `PlanCrossings`: ducts sharing `group` (or Auto layout's `trench`), laid side by side `sp` m apart, the first click selects all of them and a second click on the same spot one duct, the end handles of a whole one turn / stretch the bundle), Road plan alignment points in `roadplan.js` (`_insertIp`, `_deleteVertex`), the room shape and room section editors (`roomshape.js`, `roomsection.js`), picked areas in `plan-roomdetect.js`, `plan-layout-ui.js` (kerbs), `roadplan-kerbs.js`, `plan-reserve-ui.js`. Solar roofs (`plan-solar.js`, hooked into the select tool in `plan-tools.js` and the double-click in `plan-engine.js`; live without a selection: drag a corner or a midpoint, Shift-click an edge, Alt-click / double-click a corner, double-click an edge) follow the table too, and a click on a roof's body picks it (Shift-click adds / removes, a drag box picks several) so one or a group can be dragged without changing any shape; one picked gable, mono or flat roof has a round ridge handle off the end of its ridge (drag it to turn the ridge: it snaps to the roof's edges, else 15° steps; no Shift / Alt meaning), and a click on a plane's slope arrow puts panels on that plane or takes them off; roofs are made with the Detect roof tool (`plan-roomdetect.js`, target `roof`, with its Draw mode). Objects on a roof (vents, chimneys, skylights, parapets, air-con: `roof.objects`) are drawn on the plan whatever the slope-arrows setting, and are the same ones the 3D view draws: a click with the Select tool picks one, a drag moves it (3D follows live), and the Objects card's type chips arm the `roofobject` tool (click a roof to drop one; Esc stops). Every solar roof carries a status chip (top-left of the roof, `PlanSolar.chipAt` / `clickChip`): a click on it puts the roof in or out of the solar calculation (a picked roof flips every picked roof); the same switch is in the Roofs list and the selection bar. Solar maintenance aisles (the Row aisle / Column aisle / Remove aisle tools of the Solar toolbar, `solar-bar.js`: tool `solaraisle` in `plan-solar-array.js`, strips in `roof3d.js`) are picked gaps: a click on the gap between two panel rows or columns inserts one, Remove aisle or Alt-click removes it (the subtract meaning); Shift has no meaning there. Ground arrays (the Ground group of the Solar toolbar, tools in `plan-solar-ground.js`) are solar roofs with `shape: 'ground'`, so their fence corners follow the roof gestures; the Ground array tool draws the fence (Backspace / Enter / Esc as above), Station puts an inverter or MV station in an array (a drag moves one, Alt-click removes it) and Spot height adds a ground level (a click on one changes it, Alt-click removes it); Shift has no meaning in these tools. Rooms, walls (drawn, or detected from the DXF wall lines: `plan-walldetect.js`), doors, windows and outdoor areas are drawn with the one **Space** section (`plan-space.js`: four tools — Draw, Detect, Openings, Outdoor area — with one Building settings card) at the top of the Lighting, WiFi and CCTV panels and in the Space group of a Building plan's Draw tab; a room's use, ceiling height and escape route are shared by every tool (`room-uses.js`: tools keep only their own overrides; never add a per-tool copy); a wall's `material` is what WiFi (loss) and CCTV (sight) read. **Every indoor room has walls** (not on a reticulation plan): Room, Rectangle room and Room from a shape take the clicked corners / typed sizes as the room's inside and build the walls outside them (`PlanWalls.roomFromOutline`); walls never overlap (`PlanWalls.addSegment` absorbs a wall laid along another) — never add walls any other way. Walls (`plan-walls.js`, Lighting › Walls, hooked into the select tool in `plan-tools.js`) follow the table too: Shift-click (or double-click) a wall adds a corner, Alt-click (or double-click) a corner removes it (two walls join, a free end takes its wall, a junction of three stays), a selected wall's corners drag, and a drag on a wall slides its straight run square to itself; the rooms on the walls follow. A selected room on walls has the same handles on its own outline (`PlanWalls.pressRoom` / `roomShiftClick` / `roomAltClick`): drag a corner (its wall corner moves) or an edge (that wall slides), Shift-click an edge adds a corner in its wall, Alt-click / double-click a corner removes the wall corner. A door or window in a wall drags along it (no Shift / Alt meaning). While drawing walls along a face (outside / inside face), F flips the side the wall goes. The Detect preview (`plan-walldetect.js`) is a picked-areas case: on a found wall Alt-click / Alt-drag a box drops it, Shift-click / Shift-drag keeps; inside a found room a click takes it, Shift-click adds it to the one-room set, Alt-click takes it out; Backspace undoes. Draw › Envelope › Pick (`plan-walls.js`, tool `envelope`) is a picked-areas case: a click takes the lit building outline, Shift-click adds one to the set (Enter takes the set), Alt-click takes one out, Backspace drops the last; the taken outline is then edited before anything is built (`_edit`, helpers `envEditOf` / `envInsert` / `envRemove` / `envSlide`) with the node gestures: drag a corner, drag a side (slides square to itself), Shift-click / double-click a side adds a corner, Alt-click / double-click a corner removes it (3 kept), Backspace undoes, Enter builds, Esc goes back to picking. Fire zones on a Building plan (`plan-firezones.js`, Draw › Auto › Fire zones, hooked into the select tool in `plan-tools.js`) follow the table too: a selected zone's corners drag, a midpoint drag or Shift-click / double-click on an edge adds a corner, Alt-click / double-click a corner removes it (3 kept); the zone is picked by its name tag or its outline (a click inside picks the room). A site-plan Substation (`plan-substation.js`) is a rectangle drawn to scale, not a polyline: the selected one drags a corner (both sides) or a side (that side slides) with the opposite corner / side fixed, and the place tool drags a box to size a new one; it has no nodes, so Shift and Alt have no meaning on it. An MV erf's *Assign minisub · pick on plan* (`plan-mverf.js`, tool `mvepick`) is a picked-areas case: a click assigns a minisub and ends, Shift-click assigns and keeps picking (add to the set), Esc ends; Alt has no meaning there; from a bulk LV erf's *Fed from* target button the same tool takes one click on a minisub and ends (no Shift / Alt meaning). Street sides (`plan-sides-ui.js`) is a click tool on the verges, not nodes: a click sets a side, Alt-click puts it back on Auto (the subtract meaning); Shift has no meaning there yet. Pan is the middle button, Space-drag, or a drag on empty space, never Shift or Alt. The one deliberate exception is the single-line diagram (`canvas.js`): Alt-drag pans there, so a wire bend is added and removed by double-click (or the context menu); keep it that way unless the pan changes. A new gesture needs this table and the help text updated in the same PR.

## Where to Find Things

- **Adding a new component type**: `constants.js` (definition) → `symbols.js` (SVG) → `properties.js` (editor) → `sidebar.js` (palette category)
- **Adding a new analysis**: `backend/analysis/` (engine) → `backend/routes/analysis.py` (endpoint) → `backend/models/schemas.py` (Pydantic model) → `frontend/js/api.js` (client) → `frontend/js/app.js` (toolbar button)
- **Modifying export formats**: `frontend/js/project.js` (JSON/SVG/PNG), `frontend/js/dxfwriter.js` + `backend/analysis/drawing_dxf.py` (drawing DXF) or `backend/analysis/pdf_reports.py` (PDF) or `backend/routes/reports.py` (CSV)
- **Changing diagram rendering**: `frontend/js/canvas.js` (layout/interaction) or `frontend/js/symbols.js` (component visuals)
- **Editing TCC curves**: `frontend/js/tcc.js`
- **Standards/compliance checks**: `frontend/js/compliance.js`
