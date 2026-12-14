/* ProtectionPro — Reticulation Demand & Cable Schedule Report (PDF)
 * Uses jsPDF + autoTable (loaded globally as window.jspdf), matching reports.js.
 */

const ReticReport = {
  async export() {
    const res = AppState.reticResults;
    if (!res || !res.total || !res.kiosks.length) {
      await UI.alert('Nothing to report yet — add kiosks and erven first.');
      return;
    }
    if (!window.jspdf) { await UI.alert('PDF library not loaded.'); return; }

    const { jsPDF } = window.jspdf;
    const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
    const margin = 12;
    const s = Retic.settings;
    const projName = AppState.projectName || 'Untitled Project';

    // ── Header ──
    doc.setFontSize(16); doc.setFont('helvetica', 'bold');
    doc.text('ProtectionPro — Reticulation Demand Report', margin, margin + 4);
    doc.setFontSize(10); doc.setFont('helvetica', 'normal');
    doc.text(`Project: ${projName}    Date: ${new Date().toLocaleDateString()}`, margin, margin + 11);
    doc.text(
      `Method: ${res.settings.estimationMethod}`
      + (res.settings.estimationMethod === 'Empirical' ? `  (correction: ${s.correctionMethod})` : '')
      + `    Default class: ${Retic._classLabel(s.loadClass)}    Standard: NRS 034-1 / CTEF100`,
      margin, margin + 16);

    // ── Summary line ──
    const t = res.total;
    const ndf = t.networkDiversity != null ? t.networkDiversity : 1;
    const sumTxt = (res.minisubs || []).length > 1 && t.sumKVA != null
      ? `Σ minisubs ${t.sumKVA} kVA × ${ndf} = ` : '';
    doc.setFont('helvetica', 'bold');
    doc.text(
      `Network total after diversity: ${sumTxt}${t.totalKVA} kVA  |  ${t.currentA} A  |  ${t.conns} connections  |  ${t.numKiosks} kiosks`,
      margin, margin + 23);
    doc.setFont('helvetica', 'normal');

    // ── Per-minisub demand & transformer sizing ──
    // Diversity is applied per minisub across all its downstream loads.
    if ((res.minisubs || []).length) {
      const msRows = res.minisubs.map(m => {
        // Honour the per-minisub transformer selection; "auto" marks a size that
        // was left to the ADMD-based suggestion rather than chosen explicitly.
        const ms = (Retic.minisubs || []).find(x => x.id === m.minisubId);
        const xf = m.totalKVA > 0 ? Retic._minisubTx(ms, m.totalKVA) : null;
        return [
          m.name || m.minisubId,
          String(m.numKiosks),
          String(m.conns),
          m.totalKVA.toFixed(2),
          m.currentA.toFixed(1),
          xf ? `${xf.label} (${xf.util}%)${xf.auto ? ' auto' : ''}` : '—',
        ];
      });
      doc.autoTable({
        startY: margin + 28,
        margin: { left: margin, right: margin },
        head: [['Minisub', 'Kiosks', 'Conns', 'Diversified kVA', 'Current (A)', 'Transformer']],
        body: msRows,
        styles: { fontSize: 8, cellPadding: 1.5 },
        headStyles: { fillColor: [0, 120, 215], textColor: 255, fontStyle: 'bold' },
        alternateRowStyles: { fillColor: [245, 245, 245] },
        columnStyles: { 1: { halign: 'right' }, 2: { halign: 'right' }, 3: { halign: 'right' }, 4: { halign: 'right' } },
      });
    }

    // ── MV networks schedule (plan-mvnet.js): each ring / radial drawn on the site plan, in network order ──
    const mvRows = typeof PlanMvNet !== 'undefined' ? PlanMvNet.scheduleRows() : [];
    if (mvRows.length) {
      const y0 = doc.lastAutoTable ? doc.lastAutoTable.finalY + 8 : margin + 28;
      doc.setFontSize(12); doc.setFont('helvetica', 'bold');
      doc.text('MV Networks', margin, y0);
      doc.setFontSize(10); doc.setFont('helvetica', 'normal');
      const rgb = (h) => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
      doc.autoTable({
        startY: y0 + 3,
        margin: { left: margin, right: margin },
        head: [['Network', 'Type', 'Minisubs, in order (‖ = open point)', 'Installed', 'Open point', 'Erven supplied at MV']],
        body: mvRows.map(r => [r.network, r.type, r.path.replace(/→/g, '>').replace(/‖/g, '||'), r.installed, r.open, r.erven || '—']),
        styles: { fontSize: 8, cellPadding: 1.5 },
        headStyles: { fillColor: [0, 120, 215], textColor: 255, fontStyle: 'bold' },
        alternateRowStyles: { fillColor: [245, 245, 245] },
        columnStyles: { 0: { fontStyle: 'bold' }, 2: { cellWidth: 100 }, 3: { halign: 'right' } },
        didParseCell: (d) => { if (d.section === 'body' && d.column.index === 0 && mvRows[d.row.index]) d.cell.styles.textColor = rgb(mvRows[d.row.index].colour); },
      });
    }

    // ── Bulk LV erven (plan-mverf.js): one cable straight off a minisub, their NMD and the checks on the cable ──
    const bulk = typeof PlanMvErf !== 'undefined' ? PlanMvErf.bulkList() : [];
    if (bulk.length) {
      const y0 = doc.lastAutoTable ? doc.lastAutoTable.finalY + 8 : margin + 28;
      doc.setFontSize(12); doc.setFont('helvetica', 'bold');
      doc.text('Bulk LV Erven', margin, y0);
      doc.setFontSize(10); doc.setFont('helvetica', 'normal');
      doc.autoTable({
        startY: y0 + 3,
        margin: { left: margin, right: margin },
        head: [['Erf', 'Fed from', 'NMD (kVA)', 'Current (A)', 'Supply cable', 'Length (m)', 'Volt drop', 'Earth-fault loop']],
        body: bulk.map(b => {
          const vd = PlanMvErf.bulkVd(b), e = PlanMvErf.bulkEarth(b.erf), l = e && e.loop;
          return [PlanMvErf.erfLabel(b.erf), b.ms ? b.ms.name || 'Minisub' : '—', b.nmd ? String(Math.round(b.nmd)) : '—', b.nmd ? String(Math.round(b.amps)) : '—',
            b.cable || '—', b.len ? String(Math.round(b.len.m)) : '—', vd ? `${vd.vd.toFixed(2)}% (${vd.ok ? 'OK' : 'over'} ${vd.lim}%)` : '—',
            l ? `${l.status === 'pass' ? 'Pass' : l.status === 'fail' ? 'FAIL' : '—'}${l.zsOhm != null ? ` · Zs ${l.zsOhm} Ω` : ''}` : '—'];
        }),
        styles: { fontSize: 8, cellPadding: 1.5 },
        headStyles: { fillColor: [0, 120, 215], textColor: 255, fontStyle: 'bold' },
        alternateRowStyles: { fillColor: [245, 245, 245] },
        columnStyles: { 2: { halign: 'right' }, 3: { halign: 'right' }, 5: { halign: 'right' } },
      });
    }

    // ── Per-kiosk demand schedule ──
    const byId = {};
    for (const kr of res.kiosks) byId[kr.kioskId] = kr;
    const msName = {};
    for (const m of Retic.minisubs) msName[m.id] = m.name;
    const kioskRows = res.kiosks.map(kr => {
      const cum = Retic._cumulativeFeederVD(kr.kioskId, byId);
      return [
        kr.name || 'Kiosk',
        msName[Retic._rootOf(kr.kioskId)] || '',
        kr.cls || '',
        String(kr.conns),
        String(kr.admdKVA),
        kr.totalKVA.toFixed(2),
        (kr.feederKVA != null ? kr.feederKVA : kr.totalKVA).toFixed(2),
        (kr.streetLightKVA || 0).toFixed(2),
        cum == null ? '—' : cum.toFixed(2) + '%',
      ];
    });
    doc.autoTable({
      startY: doc.lastAutoTable ? doc.lastAutoTable.finalY + 4 : margin + 28,
      margin: { left: margin, right: margin },
      head: [['Kiosk', 'Minisub', 'Load Class', 'Conns', 'ADMD', 'Demand kVA', 'Feeder kVA', 'St.Light kVA', 'Cum. VD']],
      body: kioskRows,
      styles: { fontSize: 8, cellPadding: 1.5 },
      headStyles: { fillColor: [0, 120, 215], textColor: 255, fontStyle: 'bold' },
      alternateRowStyles: { fillColor: [245, 245, 245] },
      columnStyles: { 3: { halign: 'right' }, 4: { halign: 'right' }, 5: { halign: 'right' }, 6: { halign: 'right' }, 7: { halign: 'right' }, 8: { halign: 'right' } },
    });

    // ── Erf / service cable schedule ──
    const erfRows = [];
    for (const k of Retic.kiosks) {
      for (const e of k.erfs) {
        if (!(e.length > 0)) continue;
        const is3ph = Retic._erfIs3ph(k, e);   // 3Φ class ⇒ 3-phase, except an override erf (its own phase)
        const vd = Retic._vdPercent(e.cableType, Retic._erfDesignAmps(k, e), e.length, is3ph);
        erfRows.push([
          k.name || 'Kiosk',
          e.erfNumber || '',
          e.phase || '',
          String(e.length || 0),
          e.cableType || '—',
          (() => { const o = Retic._erfOverride(e); return o ? `${o.amps.toFixed(1)} A / ${o.kva.toFixed(2)} kVA` : '—'; })(),
          vd == null ? '—' : vd.toFixed(2) + '%',
        ]);
      }
    }
    if (erfRows.length) {
      const startY = doc.lastAutoTable ? doc.lastAutoTable.finalY + 8 : margin + 60;
      doc.setFontSize(12); doc.setFont('helvetica', 'bold');
      doc.text('Erf / Service Cable Schedule', margin, startY);
      doc.autoTable({
        startY: startY + 3,
        margin: { left: margin, right: margin },
        head: [['Kiosk', 'Erf #', 'Phase', 'Length (m)', 'Service Cable', 'Override', 'Service VD']],
        body: erfRows,
        styles: { fontSize: 8, cellPadding: 1.5 },
        headStyles: { fillColor: [0, 120, 215], textColor: 255, fontStyle: 'bold' },
        alternateRowStyles: { fillColor: [245, 245, 245] },
        columnStyles: { 3: { halign: 'right' }, 5: { halign: 'right' }, 6: { halign: 'right' } },
      });
    }

    // ── Topology diagram (own page) ──
    // Rasterized from the same SVG the Diagram modal shows, always in the
    // light palette so it prints legibly. Skipped silently if unavailable.
    const dg = (typeof ReticDiagram !== 'undefined' && ReticDiagram.rasterize)
      ? await ReticDiagram.rasterize(2) : null;
    if (dg) {
      doc.addPage();
      doc.setFontSize(12); doc.setFont('helvetica', 'bold');
      doc.text('Network Overview — Volt Drop & Connections', margin, margin + 4);
      doc.setFontSize(8); doc.setFont('helvetica', 'normal');
      doc.text(
        'Each LV string is a band headed by its breaker; street-light circuits hang off the kiosk or minisub that feeds them.'
        + ' Leg labels show that segment\'s volt drop; the pill on each kiosk is the cumulative drop from its minisub'
        + ` (limit ${s.maxFeederVD}%; red outline over it, amber within 10 %). Downstream figures include the kiosk itself; connection counts weight a three-phase erf as 3.`,
        margin, margin + 10, { maxWidth: doc.internal.pageSize.getWidth() - margin * 2 });

      const pageW = doc.internal.pageSize.getWidth();
      const pageH = doc.internal.pageSize.getHeight();
      const availW = pageW - margin * 2;
      const top = margin + 15;
      const availH = pageH - top - margin;
      const fit = Math.min(availW / dg.w, availH / dg.h);
      const imgW = dg.w * fit, imgH = dg.h * fit;
      doc.setDrawColor(200);
      doc.rect(margin, top, imgW, imgH);
      // 'FAST' = Flate; a flat-colour schematic compresses hard, and without it
      // the raster lands in the PDF near-raw (megabytes for one page).
      doc.addImage(dg.dataUrl, 'PNG', margin, top, imgW, imgH, 'retic-topology', 'FAST');
    }

    // ── Fibre network (own page, when fibre is drawn on the plan) ──
    const fg = (typeof ReticDiagram !== 'undefined' && ReticDiagram.rasterize)
      ? await ReticDiagram.rasterize(2, 'fibre') : null;
    if (fg) {
      ReticDiagram.addPage(doc, fg, 'Network Overview — Fibre',
        'From the fibre entry along the backbone to every manhole: erf ducts and road crossings per manhole, trunk lengths on the lines.');
    }

    const safe = projName.replace(/[^a-z0-9]+/gi, '_');
    doc.save(`${safe}_reticulation_demand.pdf`);
  },
};
