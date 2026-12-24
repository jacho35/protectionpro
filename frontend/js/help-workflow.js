/* Help articles — studies, scenarios & logic. Rendered by help.js; TeX between $…$ / $$…$$. */
HELP_ARTICLES.push(

{ id: 'wf-studies', group: 'workflow', title: 'Run All Studies, cases & load-flow cases',
  std: 'Analyse ▸ Run All Studies · Cases · Load Flow Study Manager',
  kw: 'study manager batch scenario scenarios cases compare case snapshot lf study attribute grid what if options',
  html: String.raw`
<h4>Run All Studies</h4>
<p>Batch-runs the enabled analyses (fault, load flow, arc flash, cable sizing, motor starting, duty check) in one call and returns a consolidated report with per-study results, timing and a summary — useful as a full design check after a change. Results appear as annotation badges on the diagram; the <em>Results</em> menu lists only studies that have results.</p>
<h4>Cases</h4>
<p>A <em>case</em> is a named copy of the network: which breakers are open, which sources are in service, load levels, equipment settings. <em>Cases ▸ Manage cases</em> saves the current network as a case and, for each case, can <em>Load</em> it (replace the network, or apply only the parts the case was saved to apply: switching, electrical settings, layout), <em>Preview</em> it on the diagram, <em>Edit values</em> in the load-flow grid, <em>Duplicate</em>, <em>Rename</em> or <em>Delete</em> it. <em>Compare cases</em> lists what differs between two cases, on screen and as a PDF, so normal, emergency, summer/winter and future-expansion networks can be judged together. Device names are never changed by loading a case.</p>
<h4>Studies on cases</h4>
<p>In <em>Run All Studies</em>, tick the studies, then tick the cases to <em>Run on</em>. The live network is always listed first, as <em>Current network</em>; its results are the project's own (on the diagram and in the Results panel). A saved case runs as the copy that was saved, and its results are kept for the session. With two or more ticked, a grid shows every study on every case: <em>All clear</em>, a count of fails or warnings, <em>Not run</em>, or <em>Out of date</em> (the case was edited after the run). Click a cell to open that result. <em>Compare</em> beside a study lines its rows up across the cases and marks the ones that differ. <em>Run out-of-date studies</em> runs what has not been run, or is out of date, on any ticked case.</p>
<h4>Load flow on cases</h4>
<p>The load-flow grid (<em>Analyse ▸ Load Flow Study Manager</em>, or <em>Edit values</em> on a case) edits the attributes that drive load flow (loads, generation, taps, set-points) in each case, runs load flow for every case at once and compares bus voltages, losses and overloads side by side. A chosen case can be applied back onto the live diagram.</p>
<p>The comparison metrics are those of <a href="#" data-help="flow-loadflow">Load flow</a>: bus voltage $|V|$, total loss $\sum P_{loss}$, and loading. Cases are saved with the project (older projects open with their scenarios and load flow cases together in one list); results of cases other than the current network are not saved.</p>
<h4>Study options</h4>
<p>How a study runs (the load flow method, the fault type, the simultaneous-fault types, and whether to show flow arrows) is set under <em>Options</em> beside <em>Analyse</em>, and is saved with the project.</p>
<h4>Python client</h4>
<p>For batch and parametric work, <code>clients/python</code> wraps the same API (<code>protectionpro_client.py</code>) so a script can vary a parameter and collect any study's results.</p>` },

{ id: 'wf-changeover', group: 'workflow', title: 'Changeover switches & voltage zones',
  std: 'Distribution ▸ Changeover · automatic voltage propagation',
  kw: 'changeover ats transfer switch in_1 in_2 off co_type interlocked breaker pair voltage zone propagation transformer',
  html: String.raw`
<h4>Changeover switch</h4>
<p>A three-port device (<code>in_1</code>, <code>in_2</code>, <code>out</code>) whose <em>state</em> is <code>in_1</code>, <code>off</code> or <code>in_2</code>, and whose type is manual I–0–II, manual I–II, ATS, or an interlocked breaker pair. No analysis engine knows a three-port switch. Before any study runs, the changeover is <em>rewritten</em> into things the engines already understand:</p>
$$\text{changeover}\ \longrightarrow\ \text{2-terminal switch (a CB for a breaker pair) from the selected input to }out\ +\ \text{an open stub on the other input}$$
<p>so load flow, fault, arc flash, reliability and every other study see a normal switching device and a normal open branch. The diagram's own walkers use the same semantics: the wire on the unselected input is ignored, and the device is treated as open when off.</p>
<h4>Voltage zones</h4>
<p>A <em>voltage zone</em> is the set of components at one voltage, bounded by transformers. When components are wired together or a bus voltage changes, the nominal voltage is propagated through the zone (each component type has the property that carries it), and a transformer sets the voltage on its two sides from its HV/LV ratings. The engines take each cable's per-unit base from its zone's bus voltage, so a stale default on a cable cannot mis-scale its impedance.</p>
<h4>Off-page connectors and pages</h4>
<p>Select an off-page connector and pick its partner from <em>Links to</em>, which lists the connectors on the other pages. The link is made from both ends, and a connector has one partner. Linked connectors are electrically joined, so the network is the union of every page. Projects saved before links existed still join connectors that share a label.</p>` },

{ id: 'wf-interlock', group: 'workflow', title: 'Interlocking logic',
  std: 'Interlock workspace',
  kw: 'interlock interlocking boolean gate and or not nand nor xor breaker key permissive conflict check truth table',
  html: String.raw`
<p>A workspace for expressing breaker interlocking rules as a boolean-gate diagram and proving them.</p>
<h4>Elements</h4>
<ul>
<li><strong>Inputs</strong> — a real circuit breaker's live position ($\text{closed}=\text{TRUE}$), or a manually defined signal (key switch, maintenance, SCADA).</li>
<li><strong>Gates</strong> — AND, OR, NOT, NAND, NOR, XOR.</li>
<li><strong>Outputs</strong> — block/allow-close permissive, trip command, alarm/indication, or an <em>interlock-violation</em> flag (a state that must never occur).</li>
</ul>
<p>The diagram is a directed acyclic graph, evaluated by a memoised depth-first walk with cycle detection.</p>
<h4>Three ways to simulate</h4>
<ol>
<li><strong>Interactive</strong> — toggle inputs and watch gates, wires and outputs update.</li>
<li><strong>Conflict check</strong> — sweeps every one of the $2^{n}$ input combinations and reports any that raises a violation flag. For $n$ inputs that is exhaustive, so a clean result <em>proves</em> the rule (for example, that two sources can never be paralleled).</li>
<li><strong>From live SLD</strong> — reads the breakers' present positions and evaluates the logic against the current network configuration.</li>
</ol>
<div class="hc-example"><span class="hc-label">Worked example</span>
<p>Two incomers $Q_1,Q_2$ and a bus-tie $Q_3$ must never all be closed at once. The violation flag is $Q_1\wedge Q_2\wedge Q_3$. The conflict check runs all $2^3=8$ combinations and reports exactly one — $(1,1,1)$ — confirming the rule flags only the forbidden state and no other.</p></div>
<p>Nothing here changes the single-line diagram; "From live SLD" only reads breaker states. The logic diagram is saved with the project.</p>` },

{ id: 'wf-control', group: 'workflow', title: 'Control-circuit simulation',
  std: 'IEC 60617 control schematic · Analyse ▸ Stability & dynamics ▸ control simulation',
  kw: 'control circuit schematic pushbutton coil contact relay timer seal-in lamp simulate ladder',
  html: String.raw`
<p>Operates a control schematic live: click pushbuttons and selector switches and watch coils, contacts and lamps respond. Esc exits.</p>
<h4>Model</h4>
<p>Every control device is a two-terminal series element. A load (coil, lamp) is <strong>energised iff its two terminals reach the L and N terminals of the same control supply</strong> through wires and <em>closed</em> contacts:</p>
$$\text{energised}(x)\iff \exists\ \text{path}\ L\rightsquigarrow x\rightsquigarrow N\ \text{through closed contacts}$$
<p>Contacts bind to coils by tag: a normally-open contact tagged <code>K1</code> closes while coil <code>K1</code> is energised (a normally-closed contact opens). The circuit is then re-evaluated <strong>to a fixed point</strong>, which is what resolves seal-in circuits: the start button energises K1, K1's contact closes across the button, and the state persists after the button is released.</p>
<p>A circuit that never settles — a relay wired through its own normally-closed contact — is flagged as oscillating and frozen at its last state. Timer coils (on-delay, off-delay) advance on a 200 ms tick. Momentary pushbuttons stay pressed only while held.</p>
<p>The simulation is fully transient: maintained-switch positions are restored when it stops and nothing is written to the project.</p>` },

{ id: 'wf-files', group: 'workflow', title: 'Saving, revisions & sharing',
  std: 'Project menu · Revision timeline · Share',
  kw: 'save autosave auto switch conflict combine merge another session browser copy backup history restore go back earlier version save chip saved unsaved offline revision timeline snapshot undo redo share collaborate export json project file stale out of date results re-run dimmed keep workspaces in sync automatic',
  html: String.raw`
<ul>
<li><strong>Save and autosave</strong> — the chip in the header shows where your work stands: <em>Saved · v13 · 2 min ago</em> (the version on the server), <em>Saving…</em>, <em>Unsaved changes</em> or <em>Unsaved · copy in this browser</em>, <em>Not saved yet</em> (a project that isn't on the server), <em>Offline: kept on this device</em>, <em>Newer version on server · Review</em> (someone saved it in another session; click to see what to do) or <em>Not saved: changed on the server</em>. <kbd>Ctrl+S</kbd> (or a click on the chip) saves at once. Autosave is off until you turn it on with the <em>Auto</em> switch beside the chip (or <em>Save automatically</em> in Settings › Preferences). With it on, a project on the server saves itself a moment after your last edit, never over someone else's save, and adds a revision at most every ten minutes. Unsaved work also keeps a copy in this browser, tied to its project and the version it started from. After you sign in, a copy left behind is checked against the server first: if nobody saved since, it is restored into its project; if someone did, you see which parts each of you changed and choose to combine them (where you both changed the same part, you pick whose to keep), save your copy as a new project with its own name, or discard it. A save refused because someone saved meanwhile offers the same: combine, save as a copy, or overwrite.</li>
<li><strong>Undo / redo</strong> — snapshot based (not diffs), up to 50 states.</li>
<li><strong>Keep workspaces in sync</strong> (File ▸ Project settings ▸ Electrical base &amp; standards, on by default) — after each edit the app brings the other workspaces up to date by itself, a moment after you finish (never during a drag): for example a sub-board feeder's breaker, cable and length drawn on the single line show in its board's schedule straight away, and kiosks and erven drawn on a site plan are Demand rows with their measured cable lengths. Deleting an item in one workspace removes it in the others; Undo where you deleted it puts it back everywhere. A value that another workspace sets carries a small mark beside it (<em>from plan</em>, <em>from Demand</em>, <em>typed · plan 38 m</em>, <em>SLD</em>): click it to go to the item that sets it, and <strong>← Back</strong> at the top returns you to where you were. The properties of a linked single-line part list what it is linked to in the same way. It adds no undo steps of its own: undoing the edit puts everything back. A value typed where another workspace owns it is kept as an override. A project saved before this setting existed switches it on when it opens and keeps every value it has, so no number changes.</li>
<li><strong>Revision history</strong> — the last 20 revisions of the project: one for every save, one at most every ten minutes from autosave, and one before each restore or AI-tool edit (auto-saves and those are dropped first when the 20 are full). Open them from the clock button beside the save chip, on any tab: pick one to see which parts of the project differ from now (single line, Demand, plans, study results …) and <em>Restore this revision</em>; the project as it was is kept as a <em>Before restore</em> revision, so a restore can be undone. On the single line the same revisions are dots in the strip above the status bar. Saved projects keep revisions on the server; a project not saved yet keeps them in this browser. For the steps of this session, <em>Undo history…</em> is at the foot of the panel.</li>
<li><strong>Sharing</strong> — the owner grants view or edit access to another user by email.</li>
<li><strong>Export</strong> — project JSON (re-importable), diagram as SVG / PNG / PDF / DXF, results CSV, settings schedule CSV, analysis report PDF, detailed-calculations PDF (step-by-step formulas with intermediate values), arc-flash labels PDF, plus BOQ, cable schedules and rates.</li>
<li><strong>DXF for CAD</strong> — the single line (Output › Diagram (DXF)), the Network overview (electrical and fibre), the street-light schematic, a board's single line and its GA layout (DXF buttons on each) export as AutoCAD 2010 DXF in millimetres. Every symbol — breaker, fuse, transformer, load, minisub, kiosk, LV string, street-light circuit, RMU, manhole, pole, GA device — is a block; the labels drawn beside it are visible attributes (move and edit with the symbol), and its data (ratings, settings, cable, load, check status, latest load-flow / fault results) are hidden attributes ready for CAD data extraction. The site and floor plans have their own DXF export that re-imports into ProtectionPro.</li>
</ul>
<div class="hc-note"><span class="hc-label">Out-of-date results</span>An edit no longer clears study results. A study's result boxes stay on the diagram but are dimmed as soon as the network differs from the one the study ran on, and an <strong>Out of date · Re-run</strong> chip appears above the diagram; it re-runs every out-of-date study you had run, with the same scope and options, without opening the result dialogs. Undoing back to the network a study ran on makes its results current again. Moving, rotating or renaming parts does not make results out of date. Out-of-date results are left out of reports and arc-flash labels, and checks that use them (compliance, under-rated markers, TCC fault levels, trip-unit suggestions, cable schedules) wait for the re-run. Dynamic motor starting and transient stability are re-run from their own screens. Results saved in a project are restored on load and are <em>not</em> recomputed; ones computed on an earlier version of the app are also shown as out of date.</div>` },

{ id: 'wf-ai', group: 'workflow', title: 'Connected AI apps',
  std: 'Account menu ▸ Account… ▸ Connected AI apps',
  kw: 'ai app assistant mcp connect claude chatgpt agent token permission read only edit disconnect revoke',
  html: String.raw`
<p>An AI app that supports MCP can work on your projects. It connects to this site’s address followed by <code>/mcp</code>, and you approve it on a page of this app while you are signed in.</p>
<ul>
<li><strong>What it can reach</strong> — only the projects you can open yourself. It can read the project data, run the studies, and, when you allow edits, change the project.</li>
<li><strong>Before it changes a project</strong> a revision is kept. Open <em>History</em> beside the save chip to compare and restore it.</li>
<li><strong>See and stop it</strong> — <em>Account…</em> lists each connected app, whether it can edit, and when it was last used. <em>Disconnect</em> ends its access.</li>
<li><strong>Your password</strong> — when you change or reset it, every connected AI app is disconnected. Logging out leaves them connected.</li>
</ul>
<p class="help-note">Check the work of an AI app as you would check any other design input.</p>` },

{ id: 'wf-deliverables', group: 'workflow', title: 'Build deliverables: the project as one PDF',
  std: 'Output ▸ Build deliverables',
  kw: 'deliverables pack issue one pdf combined report drawings schedules bill quantities cover contents revision floor plan sheets a3 scale legend title block',
  html: `
<p><strong>Output ▸ Build deliverables</strong> puts the design report, drawings, schedules and bill of quantities in one PDF, with a cover, contents, bookmarks and page numbers. Tick the sections you want: the choice is saved with the project. A grey section says why it cannot be made. Each part is the app's own export, so the figures are the same as on the screens.</p>
<ul><li><strong>Calculate all first</strong> brings the results up to date. If something fails or is out of date you are asked before the PDF is built, and the <em>Open findings</em> section lists it.</li>
<li><strong>Studies:</strong> a study you have never run is not run for you. Run Short circuit, Load flow and the others from the Analyse menu first if the report must show them.</li>
<li><strong>Floor plans:</strong> one A3 sheet for each floor and layer that has something on it, at the largest standard scale that fits (1:50, 1:100, 1:200 and so on). Each has a legend with counts, a scale bar and a title block. Boards show on every sheet. A layer hidden in <em>Layers…</em> gets no sheet. Set a layer's drawing number there, or one is made from the project number. A plan with no scale is marked <em>NTS</em>. A name that would cover another is moved, made smaller or left out, and the sheet says how many are left out.</li>
<li><strong>Detail:</strong> for a large or busy floor choose <em>In parts at 1:50, 1:100 or 1:200</em>. A floor that does not fit one A3 sheet at that scale is then split into parts that overlap by 10 mm, each with a small key that shows which part it is.</li>
<li><strong>Bill of quantities</strong> starts at <em>Quantities only</em>: no rate or amount is printed. Choose prices only for a copy that may show them.</li>
<li><strong>Revisions</strong> are one list for the whole pack: they print on the cover and in the floor plans' title blocks. A drawing set keeps its own list.</li>
<li><strong>Single line:</strong> the drawing sets of the diagram tab that is open, or the proposed sheets when there is no set.</li></ul>
<p>The limit is about 40 MB. If the pack is too big, the floor plans are made at a lower picture quality and the screen says so.</p>` },

{ id: 'wf-drawing-set', group: 'workflow', title: 'Drawing sets, selection export & print windows',
  std: 'Output ▸ Drawing set · Export selection · Draw print window',
  kw: 'drawing set sheets pdf print paginate pages key plan index off-page connector op tag title block formal drawing number revision issue status scale export selection part window viewport view saved vector a3 a4 a1',
  html: String.raw`
<p><strong>Output ▸ Drawing set</strong> prints the single line as a set of sheets. A set belongs to one diagram tab and is saved in the project, so the same set comes out every time; a project can hold several (an issued set, a review set…).</p>
<ul>
<li><strong>Sheets of buses.</strong> The first arrangement is a proposal: buses are packed onto sheets while the text stays above the minimum (8 pt by default), buses fed from the same board share a sheet, and a bus takes its loads and its feeders from the breaker down. Move a bus by dragging its chip onto another sheet, from the sheet's panel, or on <em>Whole diagram</em>: click a bus to put it on the selected sheet or take it off, drag a box to move several. Tick <em>Keep this sheet</em> and <em>Propose again</em> leaves it as it is.</li>
<li><strong>One scale.</strong> <em>Same on every sheet</em> draws every sheet at the scale of the tightest one, so symbols and text are the same size throughout; <em>Fit each sheet</em> fills each page. A sheet too big for the minimum text is flagged, with a larger paper or portrait offered. A bus too wide for any sheet continues on the next page through a busbar connector.</li>
<li><strong>Off-page connectors.</strong> A wire that leaves a sheet ends in an outlined flag numbered <code>OP-nn</code>, pointing the way power flows. Beside it: <em>TO SHEET 04 · B2</em> (the other sheet and the grid zone of the other end — columns are numbered, rows lettered on the frame) and the far bus, breaker and cable. The key plan lists every sheet and connector.</li>
<li><strong>Title block.</strong> <em>Standard</em> or <em>Formal</em>: the formal block adds the drawing number (from the set's pattern, e.g. <code>{project}-E-SLD-{nn}</code>, or typed per sheet), the revision table and issue status (Set tab), and client, company, logo and drawn / checked / approved from Project details.</li>
<li><strong>Vector PDF.</strong> Pages are drawn as lines and text, not pictures: they stay sharp when zoomed and the text can be searched — a search for OP-03 finds both ends.</li>
</ul>
<p><strong>Export selection</strong> (Output menu or right-click a part) exports the selected parts or a window as a PDF sheet, PNG, SVG or DXF. Wires that leave it end in a grey tag naming the next part, or stop at the edge. <em>Save as a view</em> keeps it in the project, and it can be added to a drawing set as a sheet of its own.</p>
<p><strong>Draw print window</strong> drags an area on the diagram that keeps the paper's shape (hold Shift for any shape). Handles resize it, dragging inside moves it, and orange marks show where wires cross its edge. A window prints the parts whose centre is inside it, whole; choose <em>Cut cleanly at the frame</em> for a CAD-style viewport. Saved windows show as dotted outlines while the tool is open.</p>` }

);
