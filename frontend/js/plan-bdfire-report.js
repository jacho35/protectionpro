/* ProtectionPro — Fire detection design report (client-side PDF, jsPDF + autoTable, like the WiFi and Lighting reports).
 *
 * One document for the active floor, from what the Auto design — fire dialog shows now (PlanBdFireUI._result / _input): summary,
 * the floor preview (coverage circles, devices, exits, zones), the room schedule with each room's coverage proof, the device
 * schedule, fire zones against the area limit, the Checks, and the basis and assumptions the numbers rest on.
 * `rows(result, input)` is pure (node-testable: testing/unit/bdfireui.test.js).
 */
const PlanBdFireReport = {
  KIND_NAME: { smoke: 'Smoke detector', heat: 'Heat detector', combo: 'Smoke / heat detector', call: 'Call point', sounder: 'Sounder', strobe: 'Strobe', sounderstrobe: 'Sounder / strobe' },

  _t(s) { return String(s == null ? '' : s).replace(/−/g, '-').replace(/·/g, '|').replace(/×/g, 'x').replace(/²/g, '2').replace(/°/g, ' deg').replace(/—/g, '-').replace(/–/g, '-').replace(/…/g, '...').replace(/≥/g, '>=').replace(/≤/g, '<='); },

  // Pure: the tables of the report as arrays of cells.
  rows(res, input) {
    const rooms = new Map((input.rooms || []).map(r => [r.id, r]));
    const nm = id => (rooms.get(id) || {}).name || id || '';
    const count = (id, kinds) => res.devices.filter(d => d.room === id && kinds.includes(d.kind)).length;
    const roomRows = res.rooms.map(r => {
      const src = rooms.get(r.id) || {};
      return [r.name, src.use || '', r.detector || '', r.radius != null ? r.radius + ' m' : '-', String(count(r.id, ['smoke', 'heat', 'combo'])), String(count(r.id, ['call'])),
        String(count(r.id, ['sounder', 'sounderstrobe'])), r.coverage ? (r.coverage.pass ? 'Pass' : 'Fail') : '-'];
    });
    const deviceRows = res.devices.map(d => [d.name, this.KIND_NAME[d.kind] || d.kind, nm(d.room), d.zone || '-', d.x.toFixed(2) + ', ' + d.y.toFixed(2),
      d.mount && typeof d.mount === 'object' ? (d.mount.min * 1000) + '-' + (d.mount.max * 1000) + ' mm below ceiling' : d.mount ? d.mount + ' m above floor' : '-', d.ref || '']);
    const zoneRows = res.zones.map(z => [z.name, z.area.toFixed(0) + ' m2', String(z.devices)]);
    const checkRows = res.checks.filter(c => c.level !== 'info').map(c => [c.level === 'error' ? 'Fail' : 'Warn', c.text, c.ref || '']);
    const notes = res.checks.filter(c => c.level === 'info').map(c => c.text);
    const totals = ['smoke', 'heat', 'combo', 'call', 'sounder', 'strobe', 'sounderstrobe'].filter(k => res.summary[k]).map(k => [this.KIND_NAME[k], String(res.summary[k])]);
    return { roomRows, deviceRows, zoneRows, checkRows, notes, totals };
  },

  // the dialog's preview as a JPEG data URL (null when the browser cannot rasterise it)
  async _png(svgText, w) {
    try {
      const m = svgText.match(/viewBox="([-\d.]+) ([-\d.]+) ([\d.]+) ([\d.]+)"/); if (!m) return null;
      const ar = Number(m[4]) / Number(m[3]), h = Math.round(w * ar);
      const src = svgText.replace('<svg ', `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" `);
      const img = new Image(); img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(src);
      await new Promise((ok, no) => { img.onload = ok; img.onerror = no; });
      const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
      const cx = cv.getContext('2d'); cx.fillStyle = '#fff'; cx.fillRect(0, 0, w, h); cx.drawImage(img, 0, 0, w, h);
      return { url: cv.toDataURL('image/jpeg', 0.9), w, h };
    } catch (_) { return null; }
  },

  async export() {
    if (!window.jspdf) { await UI.alert('PDF library not loaded.'); return; }
    const res = PlanBdFireUI._result, input = PlanBdFireUI._input;
    if (!res || !input) { await UI.alert('Open Auto design — fire… and let it work out a proposal first.'); return; }
    if (!res.devices.length) { await UI.alert('There is nothing to report: the proposal has no devices.'); return; }
    const t = s => this._t(s), R = this.rows(res, input);
    const { jsPDF } = window.jspdf, doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
    const M = 14, W = 210 - 2 * M, PH = 297, red = [185, 28, 28];
    const tbl = o => doc.autoTable(Object.assign({ margin: { left: M, right: M }, styles: { fontSize: 8.5, cellPadding: 1.6, overflow: 'linebreak' },
      headStyles: { fillColor: red, textColor: 255, fontStyle: 'bold' }, alternateRowStyles: { fillColor: [246, 247, 249] } }, o));
    let y = M + 4;
    const next = (gap = 7) => (doc.lastAutoTable ? doc.lastAutoTable.finalY : y) + gap;
    const heading = (txt, at, need = 40) => { let yy = at; if (yy > PH - M - need) { doc.addPage(); yy = M + 4; doc.lastAutoTable = null; } doc.setFont('helvetica', 'bold'); doc.setFontSize(11); doc.setTextColor(26, 26, 46); doc.text(t(txt), M, yy); return yy + 2; };
    const verdict = idx => d => { if (d.section === 'body' && d.column.index === idx) d.cell.styles.textColor = String(d.cell.raw) === 'Pass' ? [46, 125, 50] : String(d.cell.raw) === 'Fail' ? [179, 38, 30] : [120, 120, 120]; };
    const af = (typeof AppState.planActiveFloor === 'function') && AppState.planActiveFloor(), basis = PlanBdRules.basis(res.basis);

    doc.setFont('helvetica', 'bold'); doc.setFontSize(16); doc.setTextColor(26, 26, 46); doc.text('Fire Detection Design Report', M, y);
    doc.setFont('helvetica', 'normal'); doc.setFontSize(9); doc.setTextColor(90);
    y += 6; doc.text(t(`${AppState.projectName || 'Untitled Project'}  |  ${af ? af.name + '  |  ' : ''}${new Date().toLocaleDateString()}`), M, y);
    y += 4.5; doc.text(t(`Design basis: ${basis ? basis.name : res.basis}. Layout and coverage proof by calculation; confirm against the manufacturer's data and the site.`), M, y, { maxWidth: W });
    const pd = AppState.projectDetails || {};
    if (pd.engineer || pd.checkedBy) { y += 4.5; doc.text(t([pd.engineer && 'Prepared by ' + pd.engineer, pd.checkedBy && 'Checked by ' + pd.checkedBy].filter(Boolean).join('   ')), M, y); }
    const fails = res.checks.filter(c => c.level === 'error').length, warns = res.checks.filter(c => c.level === 'warn').length;
    y += 7;
    tbl({ startY: y, head: [['Rooms', 'Devices', 'Zones', 'Fails', 'Warnings']], body: [[String(res.rooms.length), String(res.devices.length), String(res.zones.length), String(fails), String(warns)]], styles: { fontSize: 10, cellPadding: 2.2, halign: 'center' } });
    if (R.totals.length) tbl({ startY: next(4), head: [['Device', 'Count']], body: R.totals, tableWidth: 90 });

    let sec = 0;
    y = heading(`${++sec}. Floor plan`, next(9), 80);
    const svg = PlanBdFireUI.previewSvg(input, res), im = await this._png(svg, 1600);
    if (im) {
      let h = Math.min(W * im.h / im.w, 150), w = h * im.w / im.h; if (w > W) { w = W; h = W * im.h / im.w; }
      if (y + h + 12 > PH - M) { doc.addPage(); y = M + 4; }
      doc.addImage(im.url, 'JPEG', M, y + 2, w, h); y += h + 5;
      doc.setFontSize(7.5); doc.setTextColor(110);
      doc.text(t('Circles are each detector\'s coverage radius; squares are call points, triangles sounders and visual alarms, crosses exits; dashed outlines are fire zones. Red rings mark a failing point.'), M, y, { maxWidth: W });
      doc.lastAutoTable = null; y += 3;
    }

    y = heading(`${++sec}. Rooms`, doc.lastAutoTable ? next(9) : y + 6, 40);
    tbl({ startY: y + 1, head: [['Room', 'Use', 'Detector', 'Radius', 'Detectors', 'Call points', 'Sounders', 'Coverage proof']], body: R.roomRows, didParseCell: verdict(7) });

    y = heading(`${++sec}. Device schedule`, next(9), 40);
    tbl({ startY: y + 1, head: [['Ref', 'Device', 'Room', 'Zone', 'Position (m)', 'Mounting', 'Clause']], body: R.deviceRows, styles: { fontSize: 7.5, cellPadding: 1.4 } });

    if (R.zoneRows.length) { y = heading(`${++sec}. Fire zones`, next(9), 30); tbl({ startY: y + 1, head: [['Zone', 'Area', 'Devices']], body: R.zoneRows }); }

    y = heading(`${++sec}. Checks`, next(9), 30);
    if (R.checkRows.length) tbl({ startY: y + 1, head: [['', 'Finding', 'Clause']], body: R.checkRows, columnStyles: { 0: { cellWidth: 14 } }, didParseCell: d => { if (d.section === 'body' && d.column.index === 0) d.cell.styles.textColor = String(d.cell.raw) === 'Fail' ? [179, 38, 30] : [160, 100, 0]; } });
    else { doc.setFont('helvetica', 'normal'); doc.setFontSize(9); doc.setTextColor(46, 125, 50); doc.text('No failures or warnings.', M, y + 5); doc.lastAutoTable = null; y += 8; }

    y = heading(`${++sec}. Basis and assumptions`, next(9), 40);
    const notes = R.notes.slice();
    if (res.provisional.length) notes.push('Provisional values used (not yet checked against the standard text): ' + res.provisional.join('; '));
    doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5); doc.setTextColor(60);
    let yy = y + 5;
    for (const n of notes) { const lines = doc.splitTextToSize(t('- ' + n), W); if (yy + lines.length * 4 > PH - M) { doc.addPage(); yy = M + 4; } doc.text(lines, M, yy); yy += lines.length * 4 + 1; }

    doc.save(`${(AppState.projectName || 'project').replace(/[^\w-]+/g, '_')}_fire_detection.pdf`);
  },
};

if (typeof module !== 'undefined') module.exports = PlanBdFireReport;
