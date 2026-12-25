/* ProtectionPro — Component Helpers & Validation */

const Components = {
  // ── Changeover switches (3 terminals: in_1 / in_2 / out) ──
  // Walkers build component-level adjacency from wires, which can't say
  // "out joins in_1 but not in_2". So, mirroring the backend rewrite
  // (analysis/changeover.py): a wire on the input a changeover is NOT set to
  // carries nothing (topologyWires drops it), and the changeover itself is a
  // switching device that is open only in position 0 (isOpenSwitching).
  SWITCHING_TYPES: new Set(['cb', 'switch', 'changeover']),

  // Off-page connector pairs [idA, idB]. A connector joins the one it links to
  // (`linked_to`, set from either end). Projects saved before links existed
  // paired connectors by identical label; connectors with no link at either
  // end still do, so those projects keep their connections.
  offpagePairs() {
    const conns = [...AppState.components.values()].filter(c => c.type === 'offpage_connector');
    const byId = new Map(conns.map(c => [c.id, c]));
    const pairs = [];
    const seen = new Set();
    const linked = new Set();
    for (const c of conns) {
      const t = c.props && c.props.linked_to;
      if (!t || !byId.has(t) || t === c.id) continue;
      linked.add(c.id); linked.add(t);
      const key = [c.id, t].sort().join('|');
      if (seen.has(key)) continue;
      seen.add(key);
      pairs.push([c.id, t]);
    }
    const byLabel = new Map();
    for (const c of conns) {
      if (linked.has(c.id) || (c.props && c.props.linked_to)) continue;
      const lbl = (c.props && c.props.name) || '';
      if (!byLabel.has(lbl)) byLabel.set(lbl, []);
      byLabel.get(lbl).push(c.id);
    }
    for (const ids of byLabel.values()) {
      for (let i = 0; i < ids.length; i++) {
        for (let j = i + 1; j < ids.length; j++) pairs.push([ids[i], ids[j]]);
      }
    }
    return pairs;
  },

  // True for a wire end on a changeover input the blade isn't on. In
  // position 0 both inputs stay wired — the open device blocks them.
  isDeadChangeoverEnd(compId, portId) {
    const c = AppState.components.get(compId);
    if (!c || c.type !== 'changeover' || !(portId === 'in_1' || portId === 'in_2')) return false;
    const pos = (c.props && c.props.state) || 'in_1';
    return pos !== 'off' && portId !== pos;
  },

  // Wires as the network actually conducts them (see above).
  topologyWires() {
    const out = [];
    for (const w of AppState.wires.values()) {
      if (this.isDeadChangeoverEnd(w.fromComponent, w.fromPort)
          || this.isDeadChangeoverEnd(w.toComponent, w.toPort)) continue;
      out.push(w);
    }
    return out;
  },

  // A changeover built as two interlocked breakers — it carries trip units
  // (cb1_* / cb2_*) and plots on the TCC.
  isBreakerPair(c) {
    return !!c && c.type === 'changeover' && c.props?.co_type === 'breaker_pair';
  },

  // An open CB / switch, or a changeover in position 0.
  isOpenSwitching(c) {
    if (!c || !c.props) return false;
    if (c.type === 'changeover') return c.props.state === 'off';
    return (c.type === 'cb' || c.type === 'switch') && c.props.state === 'open';
  },

  // Get all buses from the network
  getBuses() {
    return [...AppState.components.values()].filter(c => c.type === 'bus');
  },

  // Resolve the two bus endpoints of a cable/transformer by its port order
  // (port[0] = 'from', port[1] = 'to'), walking through transparent closed
  // devices. Mirrors the backend's port-based branch orientation so the
  // properties-panel direction display matches the reported load-flow signs.
  // Returns { fromBus, toBus } — bus/board components or null.
  cableEndpointBuses(compId) {
    const comp = AppState.components.get(compId);
    const def = comp && COMPONENT_DEFS[comp.type];
    if (!def || !def.ports || def.ports.length < 2) return { fromBus: null, toBus: null };

    const adj = new Map(); // id -> [{ id, localPort }]
    for (const wire of this.topologyWires()) {
      if (!adj.has(wire.fromComponent)) adj.set(wire.fromComponent, []);
      if (!adj.has(wire.toComponent)) adj.set(wire.toComponent, []);
      adj.get(wire.fromComponent).push({ id: wire.toComponent, localPort: wire.fromPort });
      adj.get(wire.toComponent).push({ id: wire.fromComponent, localPort: wire.toPort });
    }
    const TRANSPARENT = new Set(['cb', 'switch', 'changeover', 'fuse', 'ct', 'pt', 'surge_arrester', 'offpage_connector', 'bus_duct']);
    const isClosed = (c) => TRANSPARENT.has(c.type) && !this.isOpenSwitching(c);

    const walk = (portId) => {
      const visited = new Set([compId]);
      const queue = (adj.get(compId) || []).filter(n => n.localPort === portId).map(n => n.id);
      while (queue.length) {
        const id = queue.shift();
        if (visited.has(id)) continue;
        visited.add(id);
        const c = AppState.components.get(id);
        if (!c) continue;
        if (c.type === 'bus' || c.type === 'distribution_board') return c;
        if (isClosed(c)) for (const { id: nid } of (adj.get(id) || [])) if (!visited.has(nid)) queue.push(nid);
      }
      return null;
    };
    return { fromBus: walk(def.ports[0].id), toBus: walk(def.ports[1].id) };
  },

  // Resolve a distribution board's incomer from the SLD — the device that
  // actually feeds it, rather than a rating typed onto the board a second time.
  //
  // Walks out of the board's 'in' port through the passive/transparent chain
  // until it reaches whatever supplies the board (a bus, another board, a
  // transformer or a source). The nearest circuit breaker or fuse on that path
  // is the incomer device; a switch on the path is the board's main isolator.
  //
  // A board drawn only in the Plan workspace has no SLD wiring, so it falls
  // back to the parent board's feeder way — the same `feedsDbId` relationship
  // db_circuit_check._feeder_parent_map() chains supply impedance through.
  //
  // Returns { basis, device, rating_a, device_label, isolator, cable, source }
  // with basis 'sld' | 'feeder_way' | 'unknown'. Rating is null when unknown —
  // callers must not read that as "small enough", the >125 A SPD backup-fuse
  // rule reports it as unevaluated instead.
  boardIncomer(boardId) {
    const empty = { basis: 'unknown', device: null, rating_a: null, device_label: null,
                    isolator: null, cable: null, source: null, way: null };
    const board = AppState.components.get(boardId);
    if (!board) return empty;

    const PASS_THROUGH = new Set(['cable', 'cb', 'fuse', 'switch', 'changeover', 'ct', 'pt',
                                  'surge_arrester', 'offpage_connector', 'bus_duct']);
    const SUPPLY = new Set(['bus', 'distribution_board', 'transformer', 'utility',
                            'generator', 'solar_pv', 'wind_turbine', 'battery', 'ups']);

    const adj = new Map();
    for (const wire of this.topologyWires()) {
      if (!adj.has(wire.fromComponent)) adj.set(wire.fromComponent, []);
      if (!adj.has(wire.toComponent)) adj.set(wire.toComponent, []);
      adj.get(wire.fromComponent).push({ id: wire.toComponent, localPort: wire.fromPort });
      adj.get(wire.toComponent).push({ id: wire.fromComponent, localPort: wire.toPort });
    }

    // Breadth-first so the supply found is the electrically nearest one; the
    // predecessor map reconstructs the path the annotations are read off.
    const prev = new Map();
    const visited = new Set([boardId]);
    const queue = (adj.get(boardId) || []).filter(n => n.localPort === 'in').map(n => n.id);
    for (const id of queue) prev.set(id, boardId);
    let supplyId = null;
    while (queue.length) {
      const id = queue.shift();
      if (visited.has(id)) continue;
      visited.add(id);
      const c = AppState.components.get(id);
      if (!c) continue;
      if (SUPPLY.has(c.type)) { supplyId = id; break; }
      if (!PASS_THROUGH.has(c.type)) continue;
      for (const n of (adj.get(id) || [])) {
        if (visited.has(n.id)) continue;
        if (!prev.has(n.id)) prev.set(n.id, id);
        queue.push(n.id);
      }
    }

    if (supplyId) {
      const path = [];
      for (let id = prev.get(supplyId); id && id !== boardId; id = prev.get(id)) {
        path.push(AppState.components.get(id));
      }
      const chain = path.filter(Boolean);   // ordered board → supply
      const device = chain.find(c => c.type === 'cb' || c.type === 'fuse') || null;
      const source = AppState.components.get(supplyId);
      return {
        basis: 'sld',
        device,
        rating_a: device ? this._deviceRatingA(device) : null,
        device_label: device ? this._deviceLabel(device) : null,
        isolator: chain.find(c => c.type === 'switch' || c.type === 'changeover') || null,
        cable: this._feedCableInfo(chain.find(c => c.type === 'cable') || null),
        source: source ? { id: source.id, name: source.props.name || source.id, type: source.type } : null,
        // Fed from another board: that board's feeder way (DBFeeders keeps it).
        way: (() => {
          if (!source || source.type !== 'distribution_board') return null;
          const w = (source.props.circuits || []).find(x => x.type === 'feeder_db' && x.feedsDbId === boardId);
          return w && w.way != null ? String(w.way) : null;
        })(),
      };
    }

    // No SLD path — is this board fed from another board's feeder way?
    for (const parent of AppState.components.values()) {
      if (parent.type !== 'distribution_board') continue;
      const way = (parent.props.circuits || []).find(w => w.feedsDbId === boardId);
      if (!way) continue;
      const amps = Number(way.breaker_a) || null;
      return {
        basis: 'feeder_way',
        device: null,
        rating_a: amps,
        device_label: amps ? `${amps} A ${way.curve ? 'MCB curve ' + way.curve : 'breaker'}` : null,
        isolator: null,
        cable: way.cable_mm2 ? { mm2: Number(way.cable_mm2) || null, m: Number(way.cable_m) || null, name: way.cable || null } : null,
        source: { id: parent.id, name: parent.props.name || parent.id, type: 'distribution_board' },
        way: way.way != null ? String(way.way) : null,
      };
    }

    return empty;
  },

  // Trip setting wins over the frame/nameplate rating — an MCCB with a 250 A
  // frame set to 160 A protects the board at 160 A.
  _deviceRatingA(device) {
    const p = device.props || {};
    return Number(p.trip_rating_a) || Number(p.rated_current_a) || null;
  },

  _deviceLabel(device) {
    const p = device.props || {};
    const a = this._deviceRatingA(device);
    const amps = a ? `${a} A` : '';
    if (device.type === 'fuse') return `${p.fuse_type || 'gG'} fuse ${amps}`.trim();
    const kind = String(p.cb_type || 'mccb').toUpperCase();
    const curve = (p.cb_type === 'mcb' && p.mcb_curve) ? ` curve ${p.mcb_curve}` : '';
    return `${kind} ${amps}${curve}`.trim();
  },

  // Size/length caption for the supply cable. The size lives in the cable
  // library entry, not on the component, so it resolves through STANDARD_CABLES.
  _feedCableInfo(cable) {
    if (!cable) return null;
    const p = cable.props || {};
    // standard_type is the library id (older data may hold the name).
    const lib = (typeof CableLib !== 'undefined' && p.standard_type)
      ? (CableLib.byId(p.standard_type) || CableLib.byName(p.standard_type)) : null;
    return {
      mm2: lib ? lib.size_mm2 : null,
      m: p.length_km != null ? Math.round(Number(p.length_km) * 1000) : null,
      name: lib ? lib.name : (p.standard_type || p.name || null),
    };
  },

  // Get all components connected to a given component via wires
  getConnectedComponents(compId) {
    const connected = [];
    for (const wire of AppState.wires.values()) {
      if (wire.fromComponent === compId) {
        connected.push({ wire, componentId: wire.toComponent, port: wire.toPort, localPort: wire.fromPort });
      }
      if (wire.toComponent === compId) {
        connected.push({ wire, componentId: wire.fromComponent, port: wire.fromPort, localPort: wire.toPort });
      }
    }
    return connected;
  },

  // Trace from sources to a target component, collecting all protection and
  // thermal devices on the source-to-target paths. Returns a Set of component IDs.
  traceUpstreamProtection(targetId) {
    const PROTECTION_TYPES = new Set(['cb', 'fuse', 'relay']);
    const THERMAL_TYPES = new Set(['transformer', 'cable']);
    // [PROT-10] CTs are collected too: they anchor unwired relays to the path
    const MEASUREMENT_TYPES = new Set(['ct']);

    // [PROT-10] Relays are never wired (ports: []) — when tracing from a
    // relay, anchor the trace at its measuring CT (or the CB it trips), so
    // "View TCC Grading" on a relay shows its real upstream devices instead
    // of only the relay itself.
    const targetComp = AppState.components.get(targetId);
    let traceTarget = targetId;
    if (targetComp?.type === 'relay') {
      const p = targetComp.props || {};
      const anchor = (p.associated_ct && AppState.components.has(p.associated_ct)) ? p.associated_ct
        : (p.trip_cb && AppState.components.has(p.trip_cb)) ? p.trip_cb
        : null;
      if (anchor) traceTarget = anchor;
    }

    // Build adjacency from wires
    const adj = new Map();
    for (const wire of AppState.wires.values()) {
      if (!adj.has(wire.fromComponent)) adj.set(wire.fromComponent, []);
      if (!adj.has(wire.toComponent)) adj.set(wire.toComponent, []);
      adj.get(wire.fromComponent).push(wire.toComponent);
      adj.get(wire.toComponent).push(wire.fromComponent);
    }
    // Linked off-page connectors join their two ends like a wire
    for (const [a, b] of this.offpagePairs()) {
      if (!adj.has(a)) adj.set(a, []);
      if (!adj.has(b)) adj.set(b, []);
      adj.get(a).push(b);
      adj.get(b).push(a);
    }

    // Find all sources
    const sources = [];
    for (const [id, comp] of AppState.components) {
      if (comp.type === 'utility' || comp.type === 'generator') sources.push(id);
    }

    // DFS from each source; collect paths that reach the target.
    // Simple-path enumeration is exponential on meshed networks. Cap BOTH the
    // number of completed paths AND the number of node expansions — on a
    // meshed/source-isolated graph almost no path reaches the target, so a
    // path-count cap alone never fires while the traversal blows up.
    const MAX_PATHS = 500;
    const MAX_EXPANSIONS = 20000;
    let pathsFound = 0;
    let expansions = 0;
    const relevant = new Set([targetId, traceTarget]);
    for (const srcId of sources) {
      if (pathsFound >= MAX_PATHS || expansions >= MAX_EXPANSIONS) break;
      const stack = [{ node: srcId, visited: new Set([srcId]), trail: [] }];
      while (stack.length > 0) {
        if (expansions >= MAX_EXPANSIONS) break;
        expansions++;
        const { node, visited, trail } = stack.pop();
        const comp = AppState.components.get(node);
        if (!comp) continue;

        const currentTrail = [...trail, node];

        // Found the target — add all protection/thermal/measurement devices on this path
        if (node === traceTarget) {
          for (const id of currentTrail) {
            const c = AppState.components.get(id);
            if (c && (PROTECTION_TYPES.has(c.type) || THERMAL_TYPES.has(c.type) ||
                      MEASUREMENT_TYPES.has(c.type) || this.isBreakerPair(c))) {
              relevant.add(id);
            }
          }
          pathsFound++;
          if (pathsFound >= MAX_PATHS) break;
          continue; // don't traverse past the target
        }

        for (const neighbor of (adj.get(node) || [])) {
          if (!visited.has(neighbor)) {
            const newVisited = new Set(visited);
            newVisited.add(neighbor);
            stack.push({ node: neighbor, visited: newVisited, trail: currentTrail });
          }
        }
      }
    }

    // [PROT-10] Relays are not on wire paths (ports: []) — add any relay whose
    // measuring CT or tripped CB lies on the traced paths, so grading opened
    // from a CB (or any downstream device) includes the upstream relay curves.
    for (const [id, comp] of AppState.components) {
      if (comp.type !== 'relay') continue;
      const p = comp.props || {};
      if ((p.associated_ct && relevant.has(p.associated_ct)) ||
          (p.trip_cb && relevant.has(p.trip_cb))) {
        relevant.add(id);
      }
    }

    return relevant;
  },

  // Check if a specific port on a component has a wire connected
  isPortConnected(compId, portId) {
    for (const wire of AppState.wires.values()) {
      if ((wire.fromComponent === compId && wire.fromPort === portId) ||
          (wire.toComponent === compId && wire.toPort === portId)) {
        return true;
      }
    }
    return false;
  },

  // Get the effective ports for a component (dynamic for buses, static otherwise)
  getEffectivePorts(comp) {
    const def = COMPONENT_DEFS[comp.type];
    if (!def || !def.ports) return [];
    if (comp.type === 'bus' && typeof Symbols !== 'undefined' && Symbols.getBusPorts) {
      return Symbols.getBusPorts(comp);
    }
    return def.ports;
  },

  // Get all unconnected ports across all components
  // For buses, only show warnings when the bus has no connections at all
  getUnconnectedPorts() {
    const unconnected = [];
    const pageComps = AppState.getActivePageComponents();
    for (const comp of pageComps.values()) {
      const ports = this.getEffectivePorts(comp);
      if (comp.type === 'bus') {
        // Buses use free-position 'at_<x>' attachments, which never match
        // the generated port ids — connected means ANY wire touches the bus
        let hasAnyConnection = false;
        for (const wire of AppState.wires.values()) {
          if (wire.fromComponent === comp.id || wire.toComponent === comp.id) {
            hasAnyConnection = true;
            break;
          }
        }
        if (hasAnyConnection) continue;
        // Unconnected bus: a single marker at the bar centre
        unconnected.push({ comp, port: { id: 'at_0', side: 'top' } });
        continue;
      }
      for (const port of ports) {
        if (!this.isPortConnected(comp.id, port.id)) {
          unconnected.push({ comp, port });
        }
      }
    }
    return unconnected;
  },

  // Build network adjacency for analysis
  buildNetworkGraph() {
    const graph = {
      buses: [],
      branches: [],
      sources: [],
      loads: [],
    };

    // "Transparent" elements: zero-impedance pass-through components
    const TRANSPARENT = new Set(['cb', 'switch', 'changeover', 'fuse', 'ct', 'pt', 'surge_arrester', 'offpage_connector', 'bus_duct']);

    // Check if a component is transparent and in closed state
    const isTransparentClosed = (comp) => TRANSPARENT.has(comp.type) && !this.isOpenSwitching(comp);

    for (const comp of AppState.components.values()) {
      if (comp.type === 'bus') {
        graph.buses.push(comp);
      }
    }

    // Build adjacency from wires: compId -> [{id, localPort}]
    const adj = new Map();
    for (const wire of this.topologyWires()) {
      if (!adj.has(wire.fromComponent)) adj.set(wire.fromComponent, []);
      if (!adj.has(wire.toComponent)) adj.set(wire.toComponent, []);
      adj.get(wire.fromComponent).push({ id: wire.toComponent, localPort: wire.fromPort });
      adj.get(wire.toComponent).push({ id: wire.fromComponent, localPort: wire.toPort });
    }

    // Join linked off-page connectors as virtual wires
    for (const [a, b] of this.offpagePairs()) {
      if (!adj.has(a)) adj.set(a, []);
      if (!adj.has(b)) adj.set(b, []);
      adj.get(a).push({ id: b, localPort: 'port' });
      adj.get(b).push({ id: a, localPort: 'port' });
    }

    // BFS from a component port through transparent elements to find a bus
    const findBusFromPort = (startId, portId) => {
      const visited = new Set([startId]);
      const startNeighbors = (adj.get(startId) || [])
        .filter(n => n.localPort === portId)
        .map(n => n.id);
      const queue = [...startNeighbors];
      while (queue.length > 0) {
        const id = queue.shift();
        if (visited.has(id)) continue;
        visited.add(id);
        const comp = AppState.components.get(id);
        if (!comp) continue;
        if (comp.type === 'bus') return comp;
        if (isTransparentClosed(comp)) {
          for (const { id: nid } of (adj.get(id) || [])) {
            if (!visited.has(nid)) queue.push(nid);
          }
        }
      }
      return null;
    };

    // For each bus, find sources/loads connected (walking through transparent elements)
    for (const bus of graph.buses) {
      const visited = new Set([bus.id]);
      const queue = (adj.get(bus.id) || []).map(n => n.id);
      while (queue.length > 0) {
        const id = queue.shift();
        if (visited.has(id)) continue;
        visited.add(id);
        const comp = AppState.components.get(id);
        if (!comp) continue;
        if (['utility', 'generator', 'solar_pv', 'wind_turbine', 'battery'].includes(comp.type)) {
          graph.sources.push({ bus, source: comp });
        } else if (['static_load', 'motor_induction', 'motor_synchronous', 'capacitor_bank'].includes(comp.type)) {
          graph.loads.push({ bus, load: comp });
        } else if (isTransparentClosed(comp)) {
          for (const { id: nid } of (adj.get(id) || [])) {
            if (!visited.has(nid)) queue.push(nid);
          }
        }
        // Don't walk through other buses, transformers, or cables
      }
    }

    // Find bus-to-bus branches: for each transformer/cable, find the bus reachable from each port
    const foundBranches = new Set();
    for (const comp of AppState.components.values()) {
      if (!['transformer', 'cable'].includes(comp.type)) continue;
      const def = COMPONENT_DEFS[comp.type];
      if (!def || !def.ports || def.ports.length < 2) continue;

      const port1 = def.ports[0]; // primary / from
      const port2 = def.ports[1]; // secondary / to
      const bus1 = findBusFromPort(comp.id, port1.id);
      const bus2 = findBusFromPort(comp.id, port2.id);

      if (bus1 && bus2 && bus1.id !== bus2.id) {
        const key = [bus1.id, bus2.id, comp.id].sort().join('-');
        if (!foundBranches.has(key)) {
          foundBranches.add(key);
          graph.branches.push({
            from: bus1,
            to: bus2,
            fromPort: port1.id,
            toPort: port2.id,
            element: comp,
          });
        }
      }
    }

    // Find direct bus-to-bus connections (solid links / bus couplers)
    // Walk from each bus through transparent elements; if we reach another bus, add a branch
    const busSet = new Set(graph.buses.map(b => b.id));
    for (const bus of graph.buses) {
      const visited = new Set([bus.id]);
      const queue = (adj.get(bus.id) || []).map(n => n.id);
      while (queue.length > 0) {
        const id = queue.shift();
        if (visited.has(id)) continue;
        visited.add(id);
        const comp = AppState.components.get(id);
        if (!comp) continue;
        if (comp.type === 'bus') {
          // Direct bus-to-bus connection (possibly through CBs/switches)
          const key = [bus.id, comp.id].sort().join('-link-');
          if (!foundBranches.has(key)) {
            foundBranches.add(key);
            graph.branches.push({
              from: bus,
              to: comp,
              fromPort: 'link',
              toPort: 'link',
              element: null, // zero-impedance solid link
            });
          }
        } else if (isTransparentClosed(comp)) {
          for (const { id: nid } of (adj.get(id) || [])) {
            if (!visited.has(nid)) queue.push(nid);
          }
        }
        // Don't walk through transformers, cables, sources, loads
      }
    }

    return graph;
  },

  // ─── Comprehensive Validation ───
  validate() {
    const errors = [];   // blocking errors
    const warnings = []; // non-blocking warnings
    const buses = this.getBuses();

    // 1. Must have at least one bus
    if (buses.length === 0) {
      errors.push({ type: 'error', msg: 'No buses found. Add at least one bus to the network.', compId: null });
      return { errors, warnings };
    }

    // 1b. Changeovers: a manual I–II has no off position, and a supply wired
    // to both inputs from the same bus makes the changeover pointless.
    for (const c of AppState.components.values()) {
      if (c.type !== 'changeover') continue;
      const name = c.props.name || 'Changeover';
      if (c.props.co_type === 'manual_i_ii' && c.props.state === 'off') {
        warnings.push({ type: 'warning', compId: c.id,
          msg: `${name} is a manual I–II changeover (no off position) but is set to 0 — its load side is modelled de-energized.` });
      }
      if (!this.isPortConnected(c.id, 'out')) {
        warnings.push({ type: 'warning', compId: c.id,
          msg: `${name} has nothing wired to its output — it feeds no load.` });
      }
    }

    // 1c. [O4] An overhead line with no conductor still has the default cable
    // impedance: fault current about three times too high. Same rule as
    // backend conductor_temp.conductor_missing.
    for (const c of AppState.components.values()) {
      const p = c.props || {};
      if (c.type !== 'cable' || p.construction !== 'overhead' || p.overhead_type) continue;
      if (Math.abs(Number(p.r_per_km) - 0.1) < 1e-9 && Math.abs(Number(p.x_per_km) - 0.08) < 1e-9) {
        errors.push({ type: 'error', compId: c.id,
          msg: `${p.name || 'Overhead line'} has no conductor chosen. Choose a conductor, or enter its impedance.` });
      }
    }

    // 1d. Bundled conductor is a 0.6/1 kV product
    for (const c of AppState.components.values()) {
      const p = c.props || {};
      if (c.type === 'cable' && p.construction === 'overhead' && String(p.overhead_type || '').startsWith('abc_') && Number(p.voltage_kv) > 1) {
        warnings.push({ type: 'warning', compId: c.id, msg: `${p.name || 'Overhead line'} is LV bundled conductor (0.6/1 kV) on ${p.voltage_kv} kV.` });
      }
    }

    // 2. Check for isolated components (no connections at all)
    for (const comp of AppState.components.values()) {
      if (comp.type === 'relay') continue;
      const ports = this.getEffectivePorts(comp);
      if (ports.length === 0) continue;
      let hasAnyConnection = false;
      if (comp.type === 'bus') {
        // Free-position 'at_<x>' attachments don't match generated port ids
        for (const wire of AppState.wires.values()) {
          if (wire.fromComponent === comp.id || wire.toComponent === comp.id) {
            hasAnyConnection = true;
            break;
          }
        }
      } else {
        for (const port of ports) {
          if (this.isPortConnected(comp.id, port.id)) {
            hasAnyConnection = true;
            break;
          }
        }
      }
      if (!hasAnyConnection) {
        errors.push({
          type: 'error',
          msg: `${comp.props.name || comp.type} is not connected to anything.`,
          compId: comp.id,
        });
      }
    }

    // 3. Check for swing bus (load flow only, fault-only studies don't need one).
    // A connected utility is the reference whatever the buses are labelled, so
    // the warning is only for a network without one (generators, inverters).
    const swingBus = buses.find(b => b.props.bus_type === 'Swing');
    const grid = [...AppState.components.values()].some(c => c.type === 'utility' && [...AppState.wires.values()].some(w => w.fromComponent === c.id || w.toComponent === c.id));
    if (!swingBus && !grid) {
      warnings.push({ type: 'warning', msg: 'No Swing bus defined. Load flow will auto-select a slack bus; set one bus to "Swing" for deterministic results.', compId: null });
    }

    // 4. Check each bus has at least one source path
    //    Use full wire-graph BFS from every source, walking through all
    //    element types (transparent, cables, transformers, buses) to find
    //    every reachable bus — not limited to pre-built branches.
    const graph = this.buildNetworkGraph();

    // Build simple adjacency (component id -> [neighbor ids]) for reachability
    const reachAdj = new Map();
    for (const wire of this.topologyWires()) {
      if (!reachAdj.has(wire.fromComponent)) reachAdj.set(wire.fromComponent, []);
      if (!reachAdj.has(wire.toComponent)) reachAdj.set(wire.toComponent, []);
      reachAdj.get(wire.fromComponent).push(wire.toComponent);
      reachAdj.get(wire.toComponent).push(wire.fromComponent);
    }
    // Linked off-page connectors join their two ends like a wire
    for (const [a, b] of this.offpagePairs()) {
      if (!reachAdj.has(a)) reachAdj.set(a, []);
      if (!reachAdj.has(b)) reachAdj.set(b, []);
      reachAdj.get(a).push(b);
      reachAdj.get(b).push(a);
    }

    // BFS from all sources through the full wire graph
    const busesWithSource = new Set();
    const SOURCE_TYPES_FOR_REACH = new Set(['utility', 'generator', 'solar_pv', 'wind_turbine', 'battery']);
    const sourceIds = [...AppState.components.values()]
      .filter(c => SOURCE_TYPES_FOR_REACH.has(c.type))
      .map(c => c.id);

    const reachVisited = new Set();
    const reachQueue = [...sourceIds];
    for (const id of reachQueue) reachVisited.add(id);

    while (reachQueue.length > 0) {
      const id = reachQueue.shift();
      const comp = AppState.components.get(id);
      if (!comp) continue;
      if (comp.type === 'bus') busesWithSource.add(id);

      // Walk through everything except open CBs/switches
      if (this.isOpenSwitching(comp)) continue; // open device blocks path

      for (const nid of (reachAdj.get(id) || [])) {
        if (!reachVisited.has(nid)) {
          reachVisited.add(nid);
          reachQueue.push(nid);
        }
      }
    }

    for (const bus of buses) {
      if (!busesWithSource.has(bus.id)) {
        // Not an error: load flow reports sourceless islands as de-energized
        // (0 V) instead of failing, so the user can study switching states.
        warnings.push({
          type: 'warning',
          msg: `${bus.props.name || 'Bus'} has no closed path to any source ` +
            '(utility, generator, solar or wind) — it will be reported de-energized (0 V).',
          compId: bus.id,
        });
      }
    }

    // 4b. DC loads behind a terminal cable/transformer with no intervening bus
    // never enter the analysis graph — warn so they aren't silently dropped.
    // AC loads AND sources in the same position are NOT flagged: the backend
    // auto-handles them by synthesizing a terminal bus at solve time
    // (loadflow.py `insert_implicit_load_buses`, run by every AC engine), so
    // the element is modelled — along with the feeder's impedance, voltage
    // drop and loading — and the old "will be excluded" warning was stale.
    // That synthesizer skips DC loads (they belong to the DC solver, which
    // does not insert terminal buses), so DC loads still warrant the warning.
    {
      const DC_LOAD_TYPES = ['static_load', 'motor_induction', 'motor_synchronous', 'capacitor_bank'];
      const TRANSPARENT_TYPES = new Set(['cb', 'switch', 'changeover', 'fuse', 'ct', 'pt', 'surge_arrester', 'offpage_connector', 'bus_duct']);
      const includedIds = new Set(graph.loads.map(l => l.load.id));
      for (const comp of AppState.components.values()) {
        const isDcLoad = DC_LOAD_TYPES.includes(comp.type)
          && String(comp.props.system || 'ac').toLowerCase() === 'dc';
        if (!isDcLoad) continue;
        if (includedIds.has(comp.id)) continue;
        // Walk from the dropped element through transparent elements to
        // find the cable/transformer it hangs off
        const visited = new Set([comp.id]);
        const queue = [...(reachAdj.get(comp.id) || [])];
        let blocker = null;
        while (queue.length > 0) {
          const id = queue.shift();
          if (visited.has(id)) continue;
          visited.add(id);
          const c = AppState.components.get(id);
          if (!c) continue;
          if (c.type === 'cable' || c.type === 'transformer') { blocker = c; break; }
          if (TRANSPARENT_TYPES.has(c.type)) {
            for (const nid of (reachAdj.get(id) || [])) {
              if (!visited.has(nid)) queue.push(nid);
            }
          }
        }
        if (blocker) {
          warnings.push({
            type: 'warning',
            msg: `${comp.props.name || comp.type} connects through ${blocker.props.name || blocker.type} without an intervening bus — it will be excluded from DC analysis; insert a bus node between them.`,
            compId: comp.id,
          });
        }
      }
    }

    // 5. Voltage consistency: transformer secondary should match downstream bus voltage
    for (const branch of graph.branches) {
      if (!branch.element || branch.element.type !== 'transformer') continue;
      const xfmr = branch.element;
      const isStepUp = xfmr.props.winding_config === 'step_up';
      // Determine which bus is HV and which is LV based on port and winding config
      // Step-down (default): primary (top) = HV, secondary (bottom) = LV
      // Step-up: primary (top) = LV, secondary (bottom) = HV
      let primaryBus, secondaryBus;
      if (branch.fromPort === 'primary') {
        primaryBus = branch.from;
        secondaryBus = branch.to;
      } else if (branch.fromPort === 'secondary') {
        primaryBus = branch.to;
        secondaryBus = branch.from;
      } else if (branch.toPort === 'primary') {
        primaryBus = branch.to;
        secondaryBus = branch.from;
      } else {
        primaryBus = branch.from;
        secondaryBus = branch.to;
      }
      let hvBus, lvBus;
      if (isStepUp) {
        hvBus = secondaryBus;
        lvBus = primaryBus;
      } else {
        hvBus = primaryBus;
        lvBus = secondaryBus;
      }

      const xfmrHV = xfmr.props.voltage_hv_kv;
      const xfmrLV = xfmr.props.voltage_lv_kv;
      const tapPct = xfmr.props.tap_percent || 0;
      const tolerance = 0.15; // 15% tolerance for tap range

      // Check HV bus voltage matches transformer HV
      if (hvBus) {
        const busV = hvBus.props.voltage_kv;
        if (busV && xfmrHV && Math.abs(busV - xfmrHV) / xfmrHV > tolerance) {
          warnings.push({
            type: 'warning',
            msg: `${hvBus.props.name} voltage (${busV} kV) doesn't match ${xfmr.props.name} HV rating (${xfmrHV} kV).`,
            compId: hvBus.id,
          });
        }
      }

      // Check LV bus voltage matches transformer LV (accounting for tap)
      if (lvBus) {
        const busV = lvBus.props.voltage_kv;
        const expectedLV = xfmrLV * (1 + tapPct / 100);
        if (busV && xfmrLV && Math.abs(busV - expectedLV) / expectedLV > tolerance) {
          warnings.push({
            type: 'warning',
            msg: `${lvBus.props.name} voltage (${busV} kV) doesn't match ${xfmr.props.name} LV rating (${xfmrLV} kV). Expected ~${expectedLV.toFixed(2)} kV.`,
            compId: lvBus.id,
          });
        }
      }
    }

    // 6. Check cables connect buses at same voltage level
    for (const branch of graph.branches) {
      if (!branch.element || branch.element.type !== 'cable') continue;
      const cable = branch.element;
      const v1 = branch.from.props.voltage_kv;
      const v2 = branch.to.props.voltage_kv;
      if (v1 && v2 && Math.abs(v1 - v2) / Math.max(v1, v2) > 0.01) {
        warnings.push({
          type: 'warning',
          msg: `${cable.props.name} connects buses at different voltages: ${branch.from.props.name} (${v1} kV) and ${branch.to.props.name} (${v2} kV).`,
          compId: cable.id,
        });
      }
      // Check cable voltage rating matches bus voltage
      const cableV = cable.props.voltage_kv;
      if (cableV && v1 && Math.abs(cableV - v1) / v1 > 0.15) {
        warnings.push({
          type: 'warning',
          msg: `${cable.props.name} rated voltage (${cableV} kV) doesn't match connected bus voltage (${v1} kV).`,
          compId: cable.id,
        });
      }
      // Only armoured distribution cable belongs on the SLD. The picker now
      // filters these out, so this catches what the picker cannot: projects
      // saved before the filter, and cables carried over by a Plan sync.
      // Beyond being the wrong cable class, none of them carry r0/x0, so the
      // fault engines fall back to an assumed zero-sequence impedance.
      if (typeof CableLib !== 'undefined' && cable.props.standard_type) {
        const std = CableLib.byId(cable.props.standard_type);
        const why = std ? CableLib.sldIneligibleReason(std) : '';
        if (why) {
          warnings.push({
            type: 'warning',
            msg: `${cable.props.name} uses ${std.name}, a ${why} cable — not intended as an SLD power branch. It carries no zero-sequence data, so fault studies will assume one. Use an armoured distribution cable here, and keep final circuits in the DB schedule.`,
            compId: cable.id,
          });
        }
      }
    }

    // 6b. Check generator and utility source voltages match their connected bus
    for (const { bus, source } of graph.sources) {
      const busV = bus.props.voltage_kv;
      const srcV = source.props.voltage_kv;
      if (busV && srcV) {
        const tolerance = 0.15;
        if (Math.abs(busV - srcV) / srcV > tolerance) {
          const typeName = source.type === 'utility' ? 'Utility source' : 'Generator';
          warnings.push({
            type: 'warning',
            msg: `${source.props.name} voltage (${srcV} kV) doesn't match ${bus.props.name} voltage (${busV} kV).`,
            compId: source.id,
          });
        }
      }
    }

    // 6c. Check load voltages match their connected bus (e.g. a 400 V motor
    // wired to an 11 kV bus). graph.loads pairs each load with the bus it sits
    // on, walking through closed transparent devices (CB/switch/fuse) — the
    // same node resolution the fault/load-flow engines use.
    for (const { bus, load } of graph.loads) {
      const busV = bus.props.voltage_kv;
      const loadV = load.props.voltage_kv;
      if (busV && loadV && Math.abs(busV - loadV) / busV > 0.15) {
        const kind = load.type === 'motor_induction' ? 'Induction motor'
          : load.type === 'motor_synchronous' ? 'Synchronous motor'
          : load.type === 'static_load' ? 'Load'
          : 'Component';
        warnings.push({
          type: 'warning',
          msg: `${kind} ${load.props.name} rated voltage (${loadV} kV) doesn't match ${bus.props.name} voltage (${busV} kV).`,
          compId: load.id,
        });
      }
    }

    // 7. Check for missing/zero critical properties
    for (const comp of AppState.components.values()) {
      const p = comp.props;
      const name = p.name || comp.type;

      if (comp.type === 'transformer') {
        if (!p.rated_mva || p.rated_mva <= 0) {
          errors.push({ type: 'error', msg: `${name}: Rating (MVA) must be greater than zero.`, compId: comp.id });
        }
        if (!p.z_percent || p.z_percent <= 0) {
          errors.push({ type: 'error', msg: `${name}: Z% must be greater than zero.`, compId: comp.id });
        }
      }
      if (comp.type === 'utility') {
        if (!p.fault_mva || p.fault_mva <= 0) {
          errors.push({ type: 'error', msg: `${name}: Fault level (MVA) must be greater than zero.`, compId: comp.id });
        }
        if (p.x_r_ratio !== undefined && p.x_r_ratio <= 0) {
          errors.push({ type: 'error', msg: `${name}: X/R ratio must be greater than zero.`, compId: comp.id });
        }
      }
      if (comp.type === 'generator') {
        if (!p.rated_mva || p.rated_mva <= 0) {
          errors.push({ type: 'error', msg: `${name}: Rating (MVA) must be greater than zero.`, compId: comp.id });
        }
        if (p.xd_pp !== undefined && p.xd_pp <= 0) {
          errors.push({ type: 'error', msg: `${name}: Xd'' (sub-transient reactance) must be greater than zero.`, compId: comp.id });
        }
      }
      if (comp.type === 'cable') {
        if (!p.length_km || p.length_km <= 0) {
          warnings.push({ type: 'warning', msg: `${name}: Cable length is zero or not set.`, compId: comp.id });
        }
        if ((p.r_per_km || 0) <= 0 && (p.x_per_km || 0) <= 0) {
          errors.push({ type: 'error', msg: `${name}: Cable impedance is zero or negative (R₁ and X₁ both ≤ 0).`, compId: comp.id });
        }
      }
      if (comp.type === 'bus') {
        if (!p.voltage_kv || p.voltage_kv <= 0) {
          errors.push({ type: 'error', msg: `${name}: Bus voltage must be greater than zero.`, compId: comp.id });
        }
      }
    }

    // 8. Check components downstream of transformer match its secondary voltage
    // Walk from each transformer's secondary bus downstream through cables/CBs/etc.
    for (const branch of graph.branches) {
      if (!branch.element || branch.element.type !== 'transformer') continue;
      const xfmr = branch.element;
      const isStepUp8 = xfmr.props.winding_config === 'step_up';
      // For step-down: secondary (bottom) is LV side, check downstream matches LV voltage
      // For step-up: secondary (bottom) is HV side, check downstream matches HV voltage
      let downstreamBus;
      if (branch.fromPort === 'secondary') {
        downstreamBus = branch.from;
      } else if (branch.toPort === 'secondary') {
        downstreamBus = branch.to;
      } else {
        // Fallback: use the bus with lower voltage
        downstreamBus = (branch.from.props.voltage_kv || 0) <= (branch.to.props.voltage_kv || 0) ? branch.from : branch.to;
      }

      const expectedV = isStepUp8 ? xfmr.props.voltage_hv_kv : xfmr.props.voltage_lv_kv;
      if (!expectedV || !downstreamBus) continue;

      // BFS downstream from the secondary-side bus through non-transformer branches
      const visited = new Set([downstreamBus.id]);
      const queue = [downstreamBus.id];
      while (queue.length > 0) {
        const busId = queue.shift();
        for (const br of graph.branches) {
          if (br.element && br.element.type === 'transformer') continue; // don't cross transformers
          let nextBus = null;
          if (br.from.id === busId && !visited.has(br.to.id)) nextBus = br.to;
          if (br.to.id === busId && !visited.has(br.from.id)) nextBus = br.from;
          if (nextBus) {
            visited.add(nextBus.id);
            queue.push(nextBus.id);
            if (nextBus.props.voltage_kv && Math.abs(nextBus.props.voltage_kv - expectedV) / expectedV > 0.15) {
              warnings.push({
                type: 'warning',
                msg: `${nextBus.props.name} (${nextBus.props.voltage_kv} kV) is downstream of ${xfmr.props.name} but doesn't match secondary voltage (${expectedV} kV).`,
                compId: nextBus.id,
              });
            }
          }
        }
      }
    }

    return { errors, warnings };
  },

  // Simple validate for backward compat (returns string array)
  validateSimple() {
    const { errors, warnings } = this.validate();
    return [...errors.map(e => e.msg), ...warnings.map(w => '⚠ ' + w.msg)];
  },
};
