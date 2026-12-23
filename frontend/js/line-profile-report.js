/* Line profile report (client-side PDF, jsPDF + autoTable, like the CCTV and WiFi
 * reports): inputs, verdict, the profile in sheets, spans, poles, sections and
 * load cases, stringing table, basis and limits. It prints the last result of
 * the Line profile dialog; nothing is recalculated here. */
const LineProfileReport = {
  _t(s) { return CctvReport._t(String(s)).replace(/√/g, 'sqrt').replace(/Ω/g, 'ohm'); },

  // Spans per sheet: whole spans, about `per` metres each.
  sheets(spans, per) {
    const out = [];
    for (const s of spans) {
      const last = out[out.length - 1];
      if (last && s.d0 + s.span_m - last.from <= per) last.to = s.d0 + s.span_m; else out.push({ from: s.d0, to: s.d0 + s.span_m });
    }
    return out;
  },

  export(comp, r, ground, objects) {
    const { jsPDF } = window.jspdf, t = (s) => this._t(s);
    const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
    const M = 12, PW = 297, PH = 210, W = PW - 2 * M, n = (v, d = 2) => (v == null ? '-' : Number(v).toFixed(d));
    // Headings follow the alignment of their column
    const tbl = (o) => { const own = o.didParseCell, cs = o.columnStyles || { 0: { halign: 'left' } }; doc.autoTable(Object.assign({ margin: { left: M, right: M, bottom: 14 }, styles: { fontSize: 8, cellPadding: 1.3, halign: 'right' },
      headStyles: { fillColor: [0, 120, 215], textColor: 255, fontStyle: 'bold', halign: 'right' }, columnStyles: { 0: { halign: 'left' } }, alternateRowStyles: { fillColor: [246, 247, 249] } }, o, { didParseCell: (d) => { if (d.section === 'head' && cs[d.column.index]) d.cell.styles.halign = cs[d.column.index].halign; if (own) own(d); } })); };
    const red = (test) => (d) => { if (d.section === 'body' && test(d.row.index)) { d.cell.styles.textColor = [179, 38, 30]; d.cell.styles.fontStyle = 'bold'; } };
    const head = (txt, y, need = 30) => {
      if (y > PH - need) { doc.addPage(); y = M + 6; }
      doc.setFont('helvetica', 'bold'); doc.setFontSize(11); doc.setTextColor(26, 26, 46); doc.text(t(txt), M, y); return y + 2;
    };
    const next = () => doc.lastAutoTable.finalY + 9;
    const pd = AppState.projectDetails || {}, bad = r.checks.filter(c => !c.ok);

    doc.setFont('helvetica', 'bold'); doc.setFontSize(15); doc.setTextColor(26, 26, 46); doc.text('Line profile report', M, M + 4);
    doc.setFont('helvetica', 'normal'); doc.setFontSize(9); doc.setTextColor(90);
    doc.text(t([AppState.projectName || 'Untitled Project', comp.props.name, new Date().toLocaleDateString(), pd.engineer && 'Prepared by ' + pd.engineer].filter(Boolean).join('  |  ')), M, M + 10);
    doc.setTextColor(179, 38, 30); doc.text('Preliminary design only. The final line design must be done and signed off separately.', M, M + 15);
    tbl({ startY: M + 19, styles: { fontSize: 9, cellPadding: 1.8, halign: 'center' }, headStyles: { fillColor: [0, 120, 215], halign: 'center' }, columnStyles: {},
      head: [['Conductor', 'Voltage', 'Route', 'Spans', 'Clearances', 'Clearances hold up to', 'Other checks']],
      body: [[t(r.conductor), `${n(r.voltage_kv, 1)} kV`, `${n(r.route_m, 0)} m`, String(r.spans.length),
        r.ok == null ? 'Not judged' : r.ok ? 'Met' : `NOT met on ${r.failing_spans}`, r.limit_temp_c == null ? '-' : `${r.limit_temp_c >= 99.9 ? 100 : Math.floor(r.limit_temp_c)} deg C`, bad.length ? `${bad.length} FAIL` : 'All pass']] });

    // Profile, in sheets of whole spans
    let y = next();
    const sheets = this.sheets(r.spans, 1000);
    sheets.forEach((s, i) => {
      if (i || y + 95 > PH) { doc.addPage(); y = M + 6; }
      y = head(`Profile${sheets.length > 1 ? `, sheet ${i + 1} of ${sheets.length}` : ''}: ${n(s.from, 0)} to ${n(s.to, 0)} m`, y, 95);
      this._plot(doc, r, ground, objects, s, { x: M + 10, y: y + 3, w: W - 12, h: Math.min(120, PH - y - 24) });
      y = PH;
    });

    doc.addPage(); y = head('Spans', M + 6);
    const rows = [], fail = [];
    for (const s of r.spans) {
      rows.push([t(`${s.from} to ${s.to}`), n(s.span_m, 1), n(s.rise_m, 1), n(s.sag_ref_m), n(s.sag_hot_m), n(s.clearance_m), n(s.required_m, 1), n(s.blowout_m, 1)]); fail.push(s.required_m != null && s.clearance_m < s.required_m - 1e-9);
      for (const o of s.objects) { rows.push([t(`   over ${o.name} at ${n(o.d, 1)} m`), '', '', '', '', n(o.clearance_m), n(o.required_m, 1), '']); fail.push(o.ok === false); }
    }
    tbl({ startY: y + 1, head: [['Span', 'Length (m)', 'Rise (m)', `Sag ${n(r.t_ref_c, 0)} deg C (m)`, `Sag ${n(r.t_max_c, 0)} deg C (m)`, 'Clearance (m)', 'Required (m)', 'Blowout (m)']], body: rows, didParseCell: red(i => fail[i]) });
    y = head('Poles', next());
    tbl({ startY: y + 1, head: [['Pole', 'Distance (m)', 'Ground (m)', 'Attachment (m)', 'Type', 'Structure', 'Angle (deg)', 'Wind span (m)', 'Weight span, hot (m)', 'Weight span, cold (m)', 'Uplift']],
      body: r.poles.map(p => [t(p.name), n(p.d, 1), n(p.ground), n(p.h, 1), p.strain ? 'Strain' : 'Intermediate', t(p.structure || '-'), n(p.angle, 1), n(p.wind_span_m, 1), n(p.weight_hot_m, 1), n(p.weight_cold_m, 1), p.uplift ? 'YES' : 'No']), didParseCell: red(i => r.poles[i].uplift && !r.poles[i].strain) });
    y = head('Checks', next());
    const worst = new Map();
    for (const c of r.checks) { const k = c.name, o = worst.get(k), m = (x) => (x.name.startsWith('Uplift') ? -x.value : x.value / x.limit); if (!o || (o.ok && !c.ok) || (o.ok === c.ok && m(c) > m(o))) worst.set(k, c); }
    const list = [...worst.values()];
    tbl({ startY: y + 1, head: [['Check (worst case)', 'Where', 'Value', 'Limit', 'Unit', 'Result', 'Basis']], columnStyles: { 0: { halign: 'left' }, 1: { halign: 'left' }, 6: { halign: 'left' } },
      body: list.map(c => [t(c.name), t(c.where), n(c.value, 1), n(c.limit, 1), t(c.unit), c.ok ? 'Pass' : 'FAIL', t(c.source)]), didParseCell: red(i => !list[i].ok) });

    doc.addPage(); y = head('Stringing table: sag in still air (m)', M + 6);
    const temps = r.sections[0].stringing.map(s => s.t);
    tbl({ startY: y + 1, head: [['Span', 'Length (m)', ...temps.map(x => `${x} deg C`)]], body: r.spans.map(s => [t(`${s.from} to ${s.to}`), n(s.span_m, 1), ...s.stringing_sag_m.map(v => n(v))]) });
    y = head('Stringing table: horizontal tension (kN)', next());
    tbl({ startY: y + 1, head: [['Strain section', 'Ruling span (m)', ...temps.map(x => `${x} deg C`)]], body: r.sections.map(s => [t(`${s.from} to ${s.to}`), n(s.ruling_span_m, 1), ...s.stringing.map(q => n(q.tension_kn))]) });
    y = next();
    doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5); doc.setTextColor(60);
    const lines = [r.creep_c > 0 ? `The stringing tables include a creep allowance of ${n(r.creep_c, 0)} deg C for new conductor.` : 'The stringing tables include NO creep allowance: they are the final (after creep) values. New conductor must be strung tighter.',
      ...r.notes.map(x => x.charAt(0).toUpperCase() + x.slice(1) + '.'),
      'Clearances: SANS 10280-1:2017 Table E.1 and E.2. Wind and tension limits: SANS 10280-1:2017 Tables 4 and 11, and Eskom 240-75883906.',
      'Method: inclined catenaries; one horizontal tension in each strain section; elastic and thermal change of state on the final modulus.',
      'Not covered: ice, wind at other angles, side slope, insulator swing, broken conductor, and pole, stay and foundation strength.'];
    for (const l of lines) for (const q of doc.splitTextToSize(t(l), W)) { if (y > PH - 14) { doc.addPage(); y = M + 6; } doc.text(q, M, y); y += 4.4; }
    const N = doc.internal.getNumberOfPages();
    for (let i = 1; i <= N; i++) { doc.setPage(i); doc.setFont('helvetica', 'normal'); doc.setFontSize(7.5); doc.setTextColor(120); doc.text(t(`ProtectionPro ${typeof APP_VERSION !== 'undefined' ? APP_VERSION : ''}`), M, PH - 6); doc.text(`Page ${i} of ${N}`, PW - M, PH - 6, { align: 'right' }); }
    return doc;
  },

  // One sheet of the profile, drawn as vectors.
  _plot(doc, r, ground, objects, s, b) {
    const cut = (pts) => {
      const at = (d) => { const i = pts.findIndex(p => p[0] >= d); if (i <= 0) return pts[i < 0 ? pts.length - 1 : 0][1]; const a = pts[i - 1], c = pts[i]; return c[0] === a[0] ? c[1] : a[1] + (c[1] - a[1]) * (d - a[0]) / (c[0] - a[0]); };
      return [[s.from, at(s.from)], ...pts.filter(p => p[0] > s.from && p[0] < s.to), [s.to, at(s.to)]];
    };
    const g = cut(ground), hot = r.curve_hot.filter(p => p[0] >= s.from - 1e-6 && p[0] <= s.to + 1e-6), poles = r.poles.filter(p => p.d >= s.from - 1e-6 && p.d <= s.to + 1e-6);
    const objs = (objects || []).filter(o => o.d >= s.from && o.d <= s.to);
    const zs = [...g.map(p => p[1]), ...poles.map(p => p.level), ...objs.map(o => o.top)];
    let z0 = Math.min(...zs) - 1, z1 = Math.max(...zs) + 2;
    const X = (d) => b.x + (d - s.from) / (s.to - s.from) * b.w, Y = (z) => b.y + b.h - (z - z0) / (z1 - z0) * b.h;
    const line = (pts) => { for (let i = 1; i < pts.length; i++) doc.line(X(pts[i - 1][0]), Y(pts[i - 1][1]), X(pts[i][0]), Y(pts[i][1])); };
    doc.setFont('helvetica', 'normal'); doc.setFontSize(7); doc.setTextColor(90); doc.setLineWidth(0.1); doc.setDrawColor(215);
    const dz = LineProfile.niceStep(z1 - z0, 6), dx = LineProfile.niceStep(s.to - s.from, 10);
    for (let z = Math.ceil(z0 / dz) * dz; z <= z1; z += dz) { doc.line(b.x, Y(z), b.x + b.w, Y(z)); doc.text(String(+z.toFixed(2)), b.x - 1.5, Y(z) + 1, { align: 'right' }); }
    for (let d = Math.ceil(s.from / dx) * dx; d <= s.to + 1e-6; d += dx) doc.text(String(+d.toFixed(1)), X(d), b.y + b.h + 4, { align: 'center' });
    doc.setDrawColor(110, 85, 60); doc.setLineWidth(0.45); line(g);
    doc.setDrawColor(200, 120, 20); doc.setLineWidth(0.2); doc.setLineDashPattern([0.6, 0.8], 0); line(r.clearance_line.filter(p => p[0] >= s.from - 1e-6 && p[0] <= s.to + 1e-6));
    doc.setLineDashPattern([2, 1.2], 0); doc.setDrawColor(130); line(r.curve_ref.filter(p => p[0] >= s.from - 1e-6 && p[0] <= s.to + 1e-6)); doc.setLineDashPattern([], 0);
    for (const sp of r.spans) {
      if (sp.d0 < s.from - 1e-6 || sp.d0 + sp.span_m > s.to + 1e-6) continue;
      if (sp.ok === false) doc.setDrawColor(190, 40, 30); else doc.setDrawColor(0, 100, 200);
      doc.setLineWidth(0.4); line(hot.filter(p => p[0] >= sp.d0 - 1e-6 && p[0] <= sp.d0 + sp.span_m + 1e-6));
    }
    doc.setDrawColor(30); doc.setTextColor(30);
    for (const p of poles) { doc.setLineWidth(p.strain ? 0.8 : 0.4); doc.line(X(p.d), Y(p.ground), X(p.d), Y(p.level)); doc.text(this._t(p.name), X(p.d), Y(p.level) - 1.5, { align: 'center' }); }
    doc.setDrawColor(190, 40, 30); doc.setLineWidth(0.4);
    for (const o of objs) { const x = X(o.d), y = Y(o.top); doc.line(x - 1.3, y - 1.3, x + 1.3, y + 1.3); doc.line(x - 1.3, y + 1.3, x + 1.3, y - 1.3); doc.setFontSize(6.5); doc.text(this._t(o.name), x + 2, y + 0.8); }
    doc.setFontSize(7); doc.setTextColor(90);
    doc.text(this._t(`Distance (m). Levels in m. Blue: ${r.t_max_c.toFixed(0)} deg C (red: clearance not met). Dashed: ${r.t_ref_c.toFixed(0)} deg C. Dotted: required clearance. Thick poles: strain. Vertical scale exaggerated ${((b.h / (z1 - z0)) / (b.w / (s.to - s.from))).toFixed(1)} times.`), b.x, b.y + b.h + 9);
  },
};
if (typeof module !== 'undefined' && module.exports) module.exports = LineProfileReport;
