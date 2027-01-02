"""Server-side PDF report generation using fpdf2."""

import base64
import io
import math
import tempfile
from datetime import date
from fpdf import FPDF

from .cable_sizing import STANDARD_CABLES as _CABLE_LIB
from .arcflash import min_arc_rating_text
from .cb_settings import pickup_base


# Unicode the core (latin-1) PDF fonts cannot encode, mapped to an ASCII
# equivalent. The analysis engines write real symbols into their messages \u2014
# "Ib <= In <= Iz", "IdN 30 mA", "Zs 0.8 ohm" all arrive as U+2264 / U+0394 /
# U+03A9 \u2014 and fpdf2 raises FPDFUnicodeEncodingException on the first one it
# meets, which took the whole report down rather than degrading one glyph.
_UNICODE_FALLBACKS = {
    "\u2014": "-", "\u2013": "-", "\u2212": "-", "\u2022": "-", "\u00b7": ".",
    "\u2500": "-", "\u2550": "=", "\u2026": "...", "\u2018": "'", "\u2019": "'",
    "\u201c": '"', "\u201d": '"',
    "\u00b2": "2", "\u00b3": "3", "\u2070": "0", "\u2074": "4", "\u2075": "5",
    "\u2076": "6", "\u207b": "-", "\u2080": "0", "\u2081": "1", "\u2082": "2",
    "\u00b0": " deg", "\u00b1": "+/-", "\u00d7": "x", "\u00f7": "/",
    "\u00bd": "1/2", "\u00a7": "Sect. ",
    "\u2264": "<=", "\u2265": ">=", "\u2260": "!=", "\u2248": "~=",
    "\u2261": "=", "\u226b": ">>", "\u221d": "prop to", "\u221e": "inf",
    "\u221a": "sqrt", "\u2220": "angle ", "\u222b": "int ", "\u2208": " in ",
    "\u2192": "->", "\u2194": "<->", "\u21d2": "=>", "\u2016": "||",
    "\u2032": "'", "\u2033": '"',
    "\u0394": "d", "\u03a3": "sum", "\u03a6": "Phi", "\u03a9": " ohm",
    "\u03b1": "alpha", "\u03b2": "beta", "\u03b3": "gamma", "\u03b4": "delta",
    "\u03b7": "eta", "\u03b8": "theta", "\u03ba": "kappa", "\u03bb": "lambda",
    "\u03bc": "u", "\u00b5": "u", "\u03c0": "pi", "\u03c1": "rho",
    "\u03c3": "sigma", "\u03c4": "tau", "\u03c6": "phi", "\u03c9": "omega",
    "\u2113": "l", "\u26a0": "!", "\u26a1": "*",
    "\u00c9": "E", "\u00e8": "e", "\u00e9": "e",
}



def _ppe_text(cat):
    """PPE category for a table cell: -1 is DANGER (> 40 cal/cm², no category)."""
    if cat is None or cat == "—":
        return "—"
    return "DANGER (>40)" if cat == -1 else str(cat)

def _safe(text):
    """Replace Unicode chars that core fonts can't handle.

    Anything still outside latin-1 after the table above is dropped rather than
    raised on \u2014 a missing glyph is a cosmetic loss, a raised exception loses the
    entire report.
    """
    out = str(text)
    for bad, good in _UNICODE_FALLBACKS.items():
        if bad in out:
            out = out.replace(bad, good)
    return out.encode("latin-1", "ignore").decode("latin-1")


class SafePDF(FPDF):
    """FPDF subclass that sanitizes Unicode text for core fonts."""

    def cell(self, *args, **kwargs):
        # Sanitize text argument (3rd positional or 'text'/'txt' keyword)
        args = list(args)
        if len(args) > 2 and isinstance(args[2], str):
            args[2] = _safe(args[2])
        for k in ("text", "txt"):
            if k in kwargs and isinstance(kwargs[k], str):
                kwargs[k] = _safe(kwargs[k])
        return super().cell(*args, **kwargs)

    def text(self, x, y, txt=""):
        return super().text(x, y, _safe(txt))

    def multi_cell(self, *args, **kwargs):
        # [PR1] cell() and text() were sanitised but multi_cell() was not, so
        # any wrapped text with an em dash (the fault study assumptions)
        # raised FPDFUnicodeEncodingException and lost the whole report.
        args = list(args)
        if len(args) > 2 and isinstance(args[2], str):
            args[2] = _safe(args[2])
        for k in ("text", "txt"):
            if k in kwargs and isinstance(kwargs[k], str):
                kwargs[k] = _safe(kwargs[k])
        return super().multi_cell(*args, **kwargs)


class ReportPDF(SafePDF):
    """Custom PDF with header/footer for ProtectionPro reports."""

    def __init__(self, project_name="Untitled Project", project_number="", **kwargs):
        super().__init__(orientation="landscape", unit="mm", format="A4", **kwargs)
        self.project_name = project_name
        self.project_number = project_number
        self.set_auto_page_break(auto=True, margin=15)

    def header(self):
        if self.page_no() == 1:
            return  # Title page has custom header
        self.set_font("Helvetica", "I", 8)
        self.set_text_color(150, 150, 150)
        header_text = f"ProtectionPro - {self.project_name}"
        if self.project_number:
            header_text += f" ({self.project_number})"
        self.cell(0, 5, header_text, align="L")
        self.ln(8)
        self.set_text_color(0, 0, 0)

    def footer(self):
        self.set_y(-10)
        self.set_font("Helvetica", "I", 8)
        self.set_text_color(150, 150, 150)
        self.cell(0, 5, f"Page {self.page_no()}/{{nb}}", align="C")
        self.set_text_color(0, 0, 0)

    def section_title(self, title):
        self.set_font("Helvetica", "B", 14)
        self.cell(0, 8, title, new_x="LMARGIN", new_y="NEXT")
        self.ln(2)


def _table(pdf, headers, rows, col_widths=None, header_color=(0, 120, 215)):
    """Render a table with alternating row colors."""
    if col_widths is None:
        avail = pdf.w - pdf.l_margin - pdf.r_margin
        col_widths = [avail / len(headers)] * len(headers)

    # Header
    pdf.set_font("Helvetica", "B", 8)
    pdf.set_fill_color(*header_color)
    pdf.set_text_color(255, 255, 255)
    for i, h in enumerate(headers):
        pdf.cell(col_widths[i], 6, h, border=1, fill=True, align="C")
    pdf.ln()
    pdf.set_text_color(0, 0, 0)

    # Rows
    pdf.set_font("Helvetica", "", 8)
    for ri, row in enumerate(rows):
        if ri % 2 == 1:
            pdf.set_fill_color(245, 245, 245)
        else:
            pdf.set_fill_color(255, 255, 255)
        for i, val in enumerate(row):
            align = "L" if i == 0 else "R"
            pdf.cell(col_widths[i], 5, str(val), border=1, fill=True, align=align)
        pdf.ln()
        # Page break check
        if pdf.get_y() > pdf.h - 20:
            pdf.add_page()


def generate_full_report(project_name, base_mva, frequency,
                         fault_results=None, loadflow_results=None,
                         arcflash_results=None, components=None,
                         sections=None, diagram_image=None,
                         project_details=None, db_check_results=None,
                         db_diagrams=None):
    """Generate a full analysis report PDF.

    Args:
        sections: list of section IDs to include. If None, include all available.
        diagram_image: base64-encoded PNG of the single-line diagram.
        db_diagrams: {board component id: base64 PNG} of per-board single lines,
            rendered client-side by DBDrawing from each board's own schedule.
    """
    pd = project_details or {}
    pdf = ReportPDF(project_name=project_name, project_number=pd.get("projectNumber", ""))
    pdf.alias_nb_pages()

    all_sections = sections or ["title", "fault", "fault_branches", "voltage_depression",
                                "loadflow_bus", "loadflow_branch", "equipment",
                                "settings_schedule", "db_schedules", "arcflash"]

    comp_map = {}
    if components:
        for c in components:
            comp_map[c.get("id", c.get("bus_id", ""))] = c

    for sec in all_sections:
        if sec == "title":
            _render_title(pdf, project_name, base_mva, frequency, project_details)
        elif sec == "diagram":
            _render_diagram(pdf, diagram_image)
        elif sec == "fault":
            _render_fault_table(pdf, fault_results, comp_map)
        elif sec == "fault_branches":
            _render_fault_branches(pdf, fault_results, comp_map)
        elif sec == "voltage_depression":
            _render_voltage_depression(pdf, fault_results, comp_map)
        elif sec == "loadflow_bus":
            _render_loadflow_bus(pdf, loadflow_results)
        elif sec == "loadflow_branch":
            _render_loadflow_branch(pdf, loadflow_results)
        elif sec == "equipment":
            _render_equipment(pdf, components)
        elif sec == "settings_schedule":
            _render_settings_schedule(pdf, components)
        elif sec == "db_schedules":
            _render_db_schedules(pdf, components, db_check_results)
        elif sec == "db_diagrams":
            _render_db_diagrams(pdf, components, db_diagrams)
        elif sec == "arcflash":
            _render_arcflash(pdf, arcflash_results, comp_map)

    buf = io.BytesIO()
    pdf.output(buf)
    buf.seek(0)
    return buf


def _render_title(pdf, project_name, base_mva, frequency, project_details=None):
    pd = project_details or {}
    pdf.add_page()

    # Company logo
    logo_data = pd.get("companyLogo")
    if logo_data and "," in logo_data:
        try:
            logo_bytes = base64.b64decode(logo_data.split(",", 1)[1])
            with tempfile.NamedTemporaryFile(suffix=".png", delete=False) as tmp:
                tmp.write(logo_bytes)
                tmp.flush()
                pdf.image(tmp.name, x=(pdf.w - 50) / 2, y=12, w=50)
            pdf.ln(30)
        except Exception:
            pdf.ln(15)
    else:
        pdf.ln(15)

    # Title
    pdf.set_font("Helvetica", "B", 22)
    pdf.cell(0, 12, "ProtectionPro - Analysis Report", align="C", new_x="LMARGIN", new_y="NEXT")
    pdf.ln(6)

    # Project name and number
    pdf.set_font("Helvetica", "B", 14)
    proj_num = pd.get("projectNumber", "")
    title_line = f"Project: {project_name}"
    if proj_num:
        title_line += f"   |   No: {proj_num}"
    pdf.cell(0, 8, title_line, align="C", new_x="LMARGIN", new_y="NEXT")

    # Company and Client
    company = pd.get("company", "")
    client = pd.get("client", "")
    pdf.set_font("Helvetica", "", 12)
    if company:
        pdf.cell(0, 8, f"Company: {company}", align="C", new_x="LMARGIN", new_y="NEXT")
    if client:
        pdf.cell(0, 8, f"Client: {client}", align="C", new_x="LMARGIN", new_y="NEXT")

    # Revision and date
    rev = pd.get("revisionNumber", "")
    report_date = pd.get("date", "") or date.today().isoformat()
    pdf.set_font("Helvetica", "", 11)
    info_line = f"Base MVA: {base_mva}   |   Frequency: {frequency} Hz   |   Date: {report_date}"
    if rev:
        info_line += f"   |   Rev: {rev}"
    pdf.cell(0, 8, info_line, align="C", new_x="LMARGIN", new_y="NEXT")
    pdf.ln(8)

    # Personnel block
    engineer = pd.get("engineerName", "")
    checked = pd.get("checkedBy", "")
    approved = pd.get("approvedBy", "")
    if engineer or checked or approved:
        pdf.set_font("Helvetica", "", 11)
        if engineer:
            pdf.cell(0, 7, f"Prepared by: {engineer}", align="C", new_x="LMARGIN", new_y="NEXT")
        if checked:
            pdf.cell(0, 7, f"Checked by: {checked}", align="C", new_x="LMARGIN", new_y="NEXT")
        if approved:
            pdf.cell(0, 7, f"Approved by: {approved}", align="C", new_x="LMARGIN", new_y="NEXT")
        pdf.ln(4)

    # Description
    desc = pd.get("description", "")
    if desc:
        pdf.set_font("Helvetica", "I", 10)
        pdf.set_text_color(80, 80, 80)
        pdf.multi_cell(0, 6, desc, align="C")
        pdf.set_text_color(0, 0, 0)


def _png_dimensions(data: bytes):
    """Read width and height from a PNG file's IHDR chunk."""
    import struct
    # PNG header: 8 bytes signature, then IHDR chunk: 4 len + 4 type + 4 width + 4 height
    if data[:8] != b'\x89PNG\r\n\x1a\n':
        return None, None
    w = struct.unpack('>I', data[16:20])[0]
    h = struct.unpack('>I', data[20:24])[0]
    return w, h


def _render_diagram(pdf, diagram_image):
    """Render the single-line diagram from a base64-encoded PNG.

    For tall diagrams the image is scaled to fit the page width and
    allowed to overflow onto subsequent pages via fpdf2's automatic
    page-break handling.
    """
    if not diagram_image:
        return
    # Strip data URL prefix if present
    if "," in diagram_image:
        diagram_image = diagram_image.split(",", 1)[1]
    try:
        img_bytes = base64.b64decode(diagram_image)
    except Exception:
        return

    import os
    with tempfile.NamedTemporaryFile(suffix=".png", delete=False) as tmp:
        tmp.write(img_bytes)
        tmp_path = tmp.name

    try:
        img_w_px, img_h_px = _png_dimensions(img_bytes)
        if not img_w_px or not img_h_px:
            return

        margin = pdf.l_margin
        avail_w = pdf.w - margin - pdf.r_margin

        # Calculate rendered height at full page width
        scale = avail_w / img_w_px
        rendered_h = img_h_px * scale

        pdf.add_page()
        pdf.section_title("Single Line Diagram")
        top_y = pdf.get_y()
        avail_h = pdf.h - top_y - 15

        if rendered_h <= avail_h:
            # Fits on one page — render at full page width
            pdf.image(tmp_path, x=margin, y=top_y, w=avail_w, h=rendered_h)
        else:
            # Tall diagram — fit entire image on one page by scaling to
            # the available height, centering horizontally
            fit_scale_w = avail_w / img_w_px
            fit_scale_h = avail_h / img_h_px
            fit_scale = min(fit_scale_w, fit_scale_h)
            fit_w = img_w_px * fit_scale
            fit_h = img_h_px * fit_scale
            x_offset = margin + (avail_w - fit_w) / 2
            pdf.image(tmp_path, x=x_offset, y=top_y, w=fit_w, h=fit_h)
    except Exception:
        pdf.set_font("Helvetica", "", 10)
        pdf.cell(0, 8, "Diagram image could not be rendered.", new_x="LMARGIN", new_y="NEXT")
    finally:
        try:
            os.unlink(tmp_path)
        except OSError:
            pass


def _render_fault_table(pdf, fault_results, comp_map):
    if not fault_results or not fault_results.get("buses"):
        return
    pdf.add_page()
    pdf.section_title("Fault Analysis — IEC 60909")

    headers = ["Bus", "V (kV)", "I\"k3 (kA)", "ip (kA)", "I\"k1 (kA)", "I\"kLL (kA)", "I\"kLLG (kA)"]
    avail = pdf.w - pdf.l_margin - pdf.r_margin
    widths = [avail * 0.22, avail * 0.11, avail * 0.13, avail * 0.13, avail * 0.13, avail * 0.13, avail * 0.15]

    rows = []
    for bus_id, r in fault_results["buses"].items():
        name = r.get("bus_name", bus_id)
        rows.append([
            name,
            f"{r['voltage_kv']:.1f}" if r.get("voltage_kv") is not None else "—",
            f"{r['ik3']:.3f}" if r.get("ik3") is not None else "—",
            f"{r['ip']:.3f}" if r.get("ip") is not None else "—",
            f"{r['ik1']:.3f}" if r.get("ik1") is not None else "—",
            f"{r['ikLL']:.3f}" if r.get("ikLL") is not None else "—",
            f"{r['ikLLG']:.3f}" if r.get("ikLLG") is not None else "—",
        ])
    _table(pdf, headers, rows, widths)

    # [PS-10/PS-11] Print the engine's fixed study conventions on the report
    # — a condition of the 2026-07 verification sign-off for signable output.
    assumptions = fault_results.get("study_assumptions") or []
    if assumptions:
        pdf.ln(3)
        pdf.set_font("Helvetica", "B", 9)
        pdf.cell(0, 5, "Study assumptions", new_x="LMARGIN", new_y="NEXT")
        pdf.set_font("Helvetica", "", 8)
        for a in assumptions:
            pdf.multi_cell(0, 4, _pdf_safe(f"- {a}"), new_x="LMARGIN", new_y="NEXT")


def _render_fault_branches(pdf, fault_results, comp_map):
    if not fault_results or not fault_results.get("buses"):
        return
    rows = []
    for bus_id, r in fault_results["buses"].items():
        branches = r.get("branches", [])
        if not branches:
            continue
        bus_name = r.get("bus_name", bus_id)
        for br in branches:
            el_name = br.get("element_name", br.get("element_id", ""))
            rows.append([
                bus_name, el_name, br.get("element_type", "").replace("_", " "),
                f"{br['ik_ka']:.3f}" if br.get("ik_ka") else "—",
                f"{br['contribution_pct']:.1f}%" if br.get("contribution_pct") else "—",
                br.get("source_name", "—"),
            ])
    if not rows:
        return

    pdf.add_page()
    pdf.section_title("Branch Fault Current Contributions")
    headers = ["Faulted Bus", "Element", "Type", "If (kA)", "%", "Source"]
    avail = pdf.w - pdf.l_margin - pdf.r_margin
    widths = [avail * 0.2, avail * 0.2, avail * 0.15, avail * 0.15, avail * 0.1, avail * 0.2]
    _table(pdf, headers, rows, widths, header_color=(183, 28, 28))


def _render_voltage_depression(pdf, fault_results, comp_map):
    if not fault_results or not fault_results.get("buses"):
        return
    rows = []
    for bus_id, r in fault_results["buses"].items():
        dep = r.get("voltage_depression")
        if not dep:
            continue
        fault_name = r.get("bus_name", bus_id)
        for dep_id, d in dep.items():
            if dep_id == bus_id:
                continue
            v_sub = d.get("subtransient_pu", 1.0)
            v_tr = d.get("transient_pu", v_sub)
            v_ss = d.get("steadystate_pu", v_tr)
            worst = min(v_sub, v_tr, v_ss)
            status = "Normal" if worst >= 0.8 else "Moderate Sag" if worst >= 0.5 else "Severe Sag" if worst >= 0.3 else "Near Collapse"
            rows.append([
                fault_name,
                d.get("bus_name", dep_id),
                f"{d.get('voltage_kv', 0):.1f}",
                f"{v_sub * 100:.1f}%",
                f"{v_tr * 100:.1f}%",
                f"{v_ss * 100:.1f}%",
                f"{d.get('retained_kv', 0):.2f}",
                status,
            ])
    if not rows:
        return

    pdf.add_page()
    pdf.section_title("Voltage Depression During Fault")
    headers = ["Faulted Bus", "Affected Bus", "Rated kV", "Sub-trans", "Transient", "Steady-state", "Retained kV", "Status"]
    avail = pdf.w - pdf.l_margin - pdf.r_margin
    widths = [avail * 0.15, avail * 0.15, avail * 0.1, avail * 0.12, avail * 0.12, avail * 0.12, avail * 0.12, avail * 0.12]
    _table(pdf, headers, rows, widths)


def _render_loadflow_bus(pdf, loadflow_results):
    if not loadflow_results or not loadflow_results.get("buses"):
        return
    pdf.add_page()
    method = "Newton-Raphson" if loadflow_results.get("method") == "newton_raphson" else "Gauss-Seidel"
    conv = "Converged" if loadflow_results.get("converged") else "Not Converged"
    pdf.section_title(f"Load Flow — {method} ({conv})")

    headers = ["Bus", "V (p.u.)", "V (kV)", "Angle (°)", "P (MW)", "Q (MVAr)"]
    avail = pdf.w - pdf.l_margin - pdf.r_margin
    widths = [avail * 0.25, avail * 0.15, avail * 0.15, avail * 0.15, avail * 0.15, avail * 0.15]

    rows = []
    for bus_id, r in loadflow_results["buses"].items():
        rows.append([
            r.get("bus_name", bus_id),
            f"{r.get('voltage_pu', 0):.4f}",
            f"{r.get('voltage_kv', 0):.2f}",
            f"{r.get('angle_deg', 0):.2f}",
            f"{r.get('p_mw', 0):.4f}",
            f"{r.get('q_mvar', 0):.4f}",
        ])
    _table(pdf, headers, rows, widths, header_color=(46, 125, 50))


def _render_loadflow_branch(pdf, loadflow_results):
    if not loadflow_results or not loadflow_results.get("branches"):
        return
    branches = loadflow_results["branches"]
    if not branches:
        return

    # Don't add page if loadflow_bus just added one and there's space
    if pdf.get_y() > pdf.h - 40:
        pdf.add_page()
    pdf.ln(4)
    pdf.section_title("Branch Flows")

    headers = ["Element", "From", "To", "P (MW)", "Q (MVAr)", "Loading (%)", "I (A)"]
    avail = pdf.w - pdf.l_margin - pdf.r_margin
    widths = [avail * 0.2, avail * 0.15, avail * 0.15, avail * 0.13, avail * 0.13, avail * 0.12, avail * 0.12]

    names = {bid: b.get("bus_name", bid)
             for bid, b in (loadflow_results.get("buses") or {}).items()}
    rows = []
    for br in branches:
        rows.append([
            br.get("element_name", br.get("elementId", "")),
            names.get(br.get("from_bus"), br.get("from_bus", "—")),
            names.get(br.get("to_bus"), br.get("to_bus", "—")),
            f"{br.get('p_mw', 0):.4f}",
            f"{br.get('q_mvar', 0):.4f}",
            f"{br.get('loading_pct', 0):.1f}%",
            f"{br.get('i_amps', 0):.1f}",
        ])
    _table(pdf, headers, rows, widths, header_color=(46, 125, 50))


def _render_equipment(pdf, components):
    if not components:
        return
    pdf.add_page()
    pdf.section_title("Equipment Summary")

    headers = ["Name", "Type", "Key Parameters"]
    avail = pdf.w - pdf.l_margin - pdf.r_margin
    widths = [avail * 0.25, avail * 0.2, avail * 0.55]

    type_labels = {
        "bus": "Bus", "transformer": "Transformer", "generator": "Generator",
        "utility": "Utility Source", "cable": "Cable/Feeder", "cb": "Circuit Breaker",
        "fuse": "Fuse", "relay": "Relay", "motor_induction": "Induction Motor",
        "distribution_board": "Distribution board",
        "load": "Load", "capacitor": "Capacitor", "ct": "CT", "pt": "PT",
        "arrester": "Surge Arrester", "solar_pv": "Solar PV", "wind_turbine": "Wind Turbine",
    }

    rows = []
    for c in components:
        props = c.get("props", {})
        label = type_labels.get(c.get("type", ""), c.get("type", ""))
        name = props.get("name", c.get("id", ""))
        params = []
        if props.get("voltage_kv") is not None:
            params.append(f"{props['voltage_kv']} kV")
        if props.get("rated_mva") is not None:
            params.append(f"{props['rated_mva']} MVA")
        if props.get("z_percent") is not None:
            params.append(f"Z: {props['z_percent']}%")
        if props.get("length_km") is not None:
            n = props.get("num_parallel", 1) or 1
            pstr = f"{n}×" if n > 1 else ""
            params.append(f"{pstr}{props['length_km']} km")
        if props.get("rated_current_a") is not None:
            params.append(f"{props['rated_current_a']} A")
        if props.get("rated_amps") is not None:
            n = props.get("num_parallel", 1) or 1
            total = props["rated_amps"] * n
            params.append(f"{total} A" + (f" ({n}×{props['rated_amps']})" if n > 1 else ""))
        rows.append([name, label, ", ".join(params)])

    _table(pdf, headers, rows, widths, header_color=(80, 80, 80))


def _cb_setting_text(p, label, which, key, default):
    """'Mag: 11.9×In (190 A)' — a breaker pickup with the reference current it
    is a multiple of (Ir, or In where the trip unit fixes it against In) and
    the amps it stands for. ``which`` None = the thermal pickup (× In)."""
    try:
        mult = float(p.get(key, default) or default)
        in_a = float(p.get("trip_rating_a") or p.get("rated_current_a") or 0)
        ir = in_a * (float(p.get("thermal_pickup", 1.0) or 1.0))
    except (TypeError, ValueError):
        return f"{label}: {p.get(key, default)}"
    base = "In" if which is None else pickup_base(p, which)
    ref = in_a if base == "In" else ir
    amps = f" ({mult * ref:.0f} A)" if ref > 0 else ""
    return f"{label}: {mult:g}×{base}{amps}"


def _render_settings_schedule(pdf, components):
    if not components:
        return
    rows = []
    for c in components:
        p = c.get("props", {})
        name = p.get("name", c.get("id", ""))
        ctype = c.get("type", "")

        if ctype == "relay":
            rows.append([
                name, "Relay", p.get("relay_type", "50/51"),
                f"Curve: {p.get('curve', 'IEC SI')}",
                f"Pickup: {p.get('pickup_a', '—')} A",
                f"TDS: {p.get('time_dial', '—')}",
            ])
        elif ctype == "cb":
            sub_type = (p.get("cb_type", "mccb") or "mccb").upper()
            rows.append([
                name, "CB", sub_type,
                f"Rating: {p.get('trip_rating_a') or p.get('rated_current_a', '—')} A",
                _cb_setting_text(p, "Thermal", None, "thermal_pickup", 1.0),
                _cb_setting_text(p, "Mag", "magnetic", "magnetic_pickup", 10),
            ])
        elif ctype == "fuse":
            rows.append([
                name, "Fuse", p.get("fuse_type", "gG"),
                f"Rating: {p.get('rated_current_a', '—')} A",
                f"Breaking: {p.get('breaking_capacity_ka', '—')} kA",
                "—",
            ])

    if not rows:
        return

    pdf.add_page()
    pdf.section_title("Protection Device Settings Schedule")
    headers = ["Device", "Type", "Sub-Type", "Setting 1", "Setting 2", "Setting 3"]
    avail = pdf.w - pdf.l_margin - pdf.r_margin
    widths = [avail * 0.18, avail * 0.1, avail * 0.12, avail * 0.2, avail * 0.2, avail * 0.2]
    _table(pdf, headers, rows, widths, header_color=(106, 27, 154))


def _cable_ampacity_a(mm2):
    """Base (undegraded) ampacity for a bare cable size, looked up against
    the Cu/PVC LV general-wiring table shared with cable_sizing.py — no
    grouping/ambient/burial derating, that's the job of the dedicated
    cable-sizing engine for an explicit cable component. Exact size match,
    else the next size up; never credit a smaller table entry."""
    try:
        sz = float(mm2)
    except (TypeError, ValueError):
        return None
    if not sz:
        return None
    lv = [c for c in _CABLE_LIB
          if c["conductor"] == "Cu" and c["insulation"] == "PVC" and not (c["voltage_kv"] > 1)]
    exact = next((c for c in lv if c["size_mm2"] == sz), None)
    if exact:
        return exact["rated_amps"]
    larger = sorted((c for c in lv if c["size_mm2"] > sz), key=lambda c: c["size_mm2"])
    return larger[0]["rated_amps"] if larger else None


def _render_db_diagrams(pdf, components, db_diagrams=None):
    """One page per distribution board single-line drawing.

    The drawings are rasterized client-side (DBDrawing.rasterize) and arrive as
    base64 PNGs keyed by board component id — this renderer only places them,
    so the figure in the report is byte-identical to the one on screen.
    """
    if not db_diagrams or not components:
        return
    boards = [c for c in components if c.get("type") == "distribution_board"]
    boards.sort(key=lambda c: str(c.get("props", {}).get("name") or c.get("id") or ""))

    for board in boards:
        data = db_diagrams.get(board.get("id"))
        if not data:
            continue
        if "," in data:
            data = data.split(",", 1)[1]
        try:
            img_bytes = base64.b64decode(data)
        except Exception:
            continue

        p = board.get("props", {})
        name = p.get("name", board.get("id", "DB"))
        ways = len(p.get("circuits") or [])
        accessories = len(p.get("accessories") or [])

        import os
        with tempfile.NamedTemporaryFile(suffix=".png", delete=False) as tmp:
            tmp.write(img_bytes)
            tmp_path = tmp.name
        try:
            img_w_px, img_h_px = _png_dimensions(img_bytes)
            if not img_w_px or not img_h_px:
                continue
            pdf.add_page()
            pdf.section_title(f"Single Line — {name}")
            pdf.set_font("Helvetica", "", 9)
            caption = f"{ways} way{'' if ways == 1 else 's'}"
            if accessories:
                caption += f", {accessories} accessor{'y' if accessories == 1 else 'ies'}"
            pdf.cell(0, 6, caption, new_x="LMARGIN", new_y="NEXT")

            margin = pdf.l_margin
            top_y = pdf.get_y() + 2
            avail_w = pdf.w - margin - pdf.r_margin
            avail_h = pdf.h - top_y - 15
            scale = min(avail_w / img_w_px, avail_h / img_h_px)
            w = img_w_px * scale
            h = img_h_px * scale
            pdf.image(tmp_path, x=margin + (avail_w - w) / 2, y=top_y, w=w, h=h)
        except Exception:
            pdf.set_font("Helvetica", "", 10)
            pdf.cell(0, 8, f"Single line for {name} could not be rendered.",
                     new_x="LMARGIN", new_y="NEXT")
        finally:
            try:
                os.unlink(tmp_path)
            except OSError:
                pass



def _db_board_summary(board_id, db_check_results):
    """Board-level circuit-check summary for the PDF schedule block.

    Returns a dict {standard, counts, verdict, unresolved}:

    - standard: 'sans' (default) or 'iec' — an IEC-mode board is
      never presented as a SANS 10142-1 pass.
    - verdict: 'pass' only when every way passed; a way whose status is
      'info' (e.g. an unestablished ECC) makes it 'info', never a pass.
    - unresolved: (way, reason) pairs for the ways that could not be
      fully evaluated, so the report lists them rather than claiming compliance.
    """
    boards = {b.get("id"): b for b in (db_check_results or {}).get("boards") or []}
    board = boards.get(board_id)
    ways = [w for w in (db_check_results or {}).get("ways") or []
            if w.get("board_id") == board_id]
    if not board:
        return {"standard": "sans", "counts": {}, "verdict": None, "unresolved": []}
    counts = board.get("counts") or {}
    standard = (board.get("install") or {}).get("standard") or "sans"
    unresolved = []
    for w in ways:
        if w.get("status") == "info":
            reason = (w.get("ecc_message")
                      or (w.get("messages") or [None])[0]
                      or "not fully evaluated")
            unresolved.append((str(w.get("way") or ""), reason))
    if counts.get("fail"):
        verdict = "fail"
    elif counts.get("warn"):
        verdict = "warn"
    elif counts.get("info"):
        verdict = "info"
    else:
        verdict = "pass"
    return {"standard": standard, "counts": counts, "verdict": verdict,
            "unresolved": unresolved}


def _render_db_schedules(pdf, components, db_check_results=None):
    """Distribution board legend cards: one schedule table per board.

    When ``db_check_results`` is supplied (the db-circuit-check engine's output,
    sent through with the report request) each way carries its derated Iz,
    voltage drop and ECC verdict, and the summary block lists every failing or
    warned way. Without it the renderer falls back to the base (undegraded)
    ampacity-vs-breaker check, so a report produced before the check has been
    run still says something useful rather than nothing.
    """
    if not components:
        return
    boards = [c for c in components
              if c.get("type") == "distribution_board"
              and (c.get("props", {}).get("circuits") or [])]
    if not boards:
        return

    check_by_way = {}
    if isinstance(db_check_results, dict):
        for w in (db_check_results.get("ways") or []):
            if w.get("way_id"):
                check_by_way[(w.get("board_id"), w.get("way_id"))] = w

    for board in boards:
        p = board.get("props", {})
        circuits = p.get("circuits", [])
        name = p.get("name", board.get("id", "DB"))
        connected_va = sum(float(c.get("load_va") or 0) for c in circuits)
        board_df = float(p.get("board_diversity") or 1.0)
        demand_va = sum(float(c.get("load_va") or 0) * float(c.get("demand_factor") or 1)
                        for c in circuits) * board_df
        vkv = float(p.get("voltage_kv") or 0.4)
        amps = (demand_va / 1000) / (3 ** 0.5 * vkv) if vkv > 0 else 0

        pdf.add_page()
        pdf.section_title(f"Distribution Board Schedule — {_safe(name)}")
        pdf.set_font("Helvetica", "", 9)
        pdf.cell(0, 5, _safe(
            f"Voltage: {vkv} kV   PF: {p.get('power_factor', 0.85)}   "
            f"Board diversity: {board_df}"), ln=1)
        pdf.cell(0, 5, _safe(
            f"Connected: {connected_va / 1000:.2f} kVA   "
            f"Demand (diversified): {demand_va / 1000:.2f} kVA   ({amps:.1f} A)"), ln=1)
        pdf.ln(2)

        checked = bool(check_by_way)
        rows = []
        findings = []
        for c in circuits:
            br = c.get("breaker_a")
            cable_cell = f"{c.get('cable_mm2', '—')}mm² / {c.get('cable_m', '—')}m"
            try:
                br_val = float(br)
            except (TypeError, ValueError):
                br_val = None
            row = check_by_way.get((board.get("id"), c.get("id")))

            if row is not None:
                iz = row.get("iz_derated_a")
                vd = row.get("vd_total_pct")
                if vd is None:
                    vd = row.get("vd_pct")
                if row.get("ecc_mm2") is not None:
                    ecc_cell = f"{row['ecc_mm2']:g}"
                elif row.get("ecc_required_mm2") is not None:
                    ecc_cell = f"{row['ecc_required_mm2']:g} min"
                else:
                    ecc_cell = "—"
                extra = [f"{iz:.1f}" if iz is not None else "—",
                         f"{vd:.2f}" if vd is not None else "—",
                         ecc_cell]
                if row.get("status") in ("fail", "warn"):
                    findings.append(
                        f"[{row['status'].upper()}] Way {c.get('way', '')} "
                        f"({c.get('description') or '—'}): "
                        + " ".join(row.get("messages") or []))
            else:
                # No engine row for this way — fall back to the base
                # (undegraded) ampacity check so the cell is never blank.
                ampacity = _cable_ampacity_a(c.get("cable_mm2"))
                if ampacity is not None and br_val is not None and br_val > ampacity + 1e-6:
                    cable_cell += " [undersized]"
                    findings.append(
                        f"Way {c.get('way', '')} ({c.get('description') or '—'}): "
                        f"{c.get('cable_mm2')}mm2 cable (Iz ~{ampacity}A, undegraded) "
                        f"undersized for the {br_val:.0f}A breaker")
                extra = ["—", "—", "—"] if checked else []

            rows.append([
                str(c.get("way", "")),
                str(c.get("description", "") or "—"),
                f"{c.get('poles', '1P')} {c.get('phase', '') if c.get('poles') != '3P' else 'RWB'}",
                f"{c.get('breaker_a', '—')}A {c.get('curve', '')}",
                str(c.get("el_group", "") or "—"),
                cable_cell,
                f"{float(c.get('load_va') or 0):.0f}",
                f"{float(c.get('demand_factor') or 1):.2f}",
                f"{float(c.get('power_factor') or p.get('power_factor') or 0.85):.2f}",
            ] + extra)

        avail = pdf.w - pdf.l_margin - pdf.r_margin
        if checked:
            headers = ["Way", "Description", "Poles/Ph", "Breaker", "EL Grp",
                       "Cable", "Load (VA)", "DF", "PF", "Iz (A)", "%VD", "ECC"]
            widths = [avail * 0.04, avail * 0.17, avail * 0.08, avail * 0.09,
                      avail * 0.06, avail * 0.12, avail * 0.08, avail * 0.06,
                      avail * 0.06, avail * 0.08, avail * 0.08, avail * 0.08]
        else:
            headers = ["Way", "Description", "Poles/Ph", "Breaker", "EL Grp",
                       "Cable", "Load (VA)", "DF", "PF"]
            widths = [avail * 0.05, avail * 0.26, avail * 0.10, avail * 0.12,
                      avail * 0.08, avail * 0.16, avail * 0.11, avail * 0.06,
                      avail * 0.06]
        _table(pdf, headers, rows, widths, header_color=(46, 125, 50))

        # Per-way verdicts from the circuit-check engine when the study has
        # been run, else the base (undegraded) Iz >= In fallback.
        pdf.ln(2)
        pdf.set_font("Helvetica", "B", 9)
        pdf.cell(0, 5, "Circuit check (SANS 10142-1 / IEC 60364):" if checked
                 else "Cable adequacy (Iz >= In - SANS 10142-1):", ln=1)
        pdf.set_font("Helvetica", "", 9)
        if findings:
            # new_x/new_y are not optional here: multi_cell leaves the cursor at
            # the END of the last line it wrote, so a following full-width
            # multi_cell computes its width from that x and fpdf raises
            # "Not enough horizontal space to render a single character".
            for line in findings:
                pdf.multi_cell(0, 5, _safe("  " + line), new_x="LMARGIN", new_y="NEXT")
        elif checked:
            summ = _db_board_summary(board.get("id"), db_check_results)
            if summ["standard"] == "iec":
                # B2: an IEC-mode board is not assessed to SANS 10142-1.
                pdf.cell(0, 5, _safe(
                    "  IEC 60364 mode — not assessed to SANS 10142-1."), ln=1)
            elif summ["verdict"] is None:
                # N7: the board is absent from the check results (e.g. edited
                # since the check ran) — never claim compliance.
                pdf.cell(0, 5, _safe("  Circuit check not available — not checked."), ln=1)
            elif summ["verdict"] == "info":
                # B1: a way not fully evaluated (e.g. unestablished ECC) is
                # never a pass — list the unresolved ways and reasons.
                n_info = summ["counts"].get("info", 0)
                pdf.cell(0, 5, _safe(
                    f"  {n_info} way(s) not fully evaluated — not a SANS 10142-1 pass:"), ln=1)
                for way_label, reason in summ["unresolved"]:
                    pdf.multi_cell(0, 5, _safe(
                        f"  Way {way_label}: {reason}"),
                        new_x="LMARGIN", new_y="NEXT")
            else:
                pdf.cell(0, 5, _safe(
                    "  All ways comply: Ib <= In <= Iz, voltage drop, "
                    "ECC size and earth-fault loop."), ln=1)
        else:
            pdf.cell(0, 5, "  All ways: cable adequately sized for their breaker.", ln=1)

        if checked:
            basis = (db_check_results or {}).get("basis") or {}
            pdf.set_font("Helvetica", "I", 8)
            pdf.multi_cell(0, 4, _safe(
                "  Basis: " + str(basis.get("ampacity_basis", "IEC 60364-5-52"))
                + ". " + str(basis.get("vd_convention", ""))
                + " Disconnection on " + str(basis.get("fault_basis", "")) + "."),
                new_x="LMARGIN", new_y="NEXT")
            pdf.set_font("Helvetica", "", 9)

        # Standing earth leakage per EL group: device leakage plus cable
        # insulation leakage (~0.5 mA per 100 m). IEC 60364-5-53 531.3.2:
        # standing leakage should stay below 30% of the group's rated IDn.
        cable_leak_ma_per_m = 0.005
        el_ratings = p.get("el_ratings") or {}
        el_groups = {}
        for c in circuits:
            g = str(c.get("el_group") or "").strip()
            if not g:
                continue
            ma = (float(c.get("leakage_ma") or 0)
                  + float(c.get("cable_m") or 0) * cable_leak_ma_per_m)
            el_groups[g] = el_groups.get(g, 0.0) + ma
        if el_groups:
            pdf.ln(2)
            pdf.set_font("Helvetica", "B", 9)
            pdf.cell(0, 5, "Standing earth leakage per EL group "
                           "(limit 30% of IDn - IEC 60364-5-53):", ln=1)
            pdf.set_font("Helvetica", "", 9)
            for g in sorted(el_groups):
                idn = float(el_ratings.get(g) or 30)
                limit = idn * 0.3
                total = el_groups[g]
                verdict = ("OK" if total <= limit
                           else "EXCEEDED - nuisance-trip risk, split ways across more EL units")
                pdf.cell(0, 5, _safe(
                    f"  EL {g} (IDn {idn:.0f} mA): {total:.1f} mA standing, "
                    f"limit {limit:.1f} mA - {verdict}"), ln=1)


def _render_arcflash(pdf, arcflash_results, comp_map):
    if not arcflash_results or not arcflash_results.get("buses"):
        return
    pdf.add_page()
    pdf.section_title(f"Arc Flash Analysis — {arcflash_results.get('method', 'IEEE 1584')}")

    headers = ["Bus", "V (kV)", "Ibf (kA)", "Iarc (kA)", "E (cal/cm²)", "PPE Cat", "AFB (m)", "WD (mm)", "Ed."]
    avail = pdf.w - pdf.l_margin - pdf.r_margin
    widths = [avail * 0.18, avail * 0.09, avail * 0.11, avail * 0.11, avail * 0.12, avail * 0.09, avail * 0.11, avail * 0.1, avail * 0.09]

    rows = []
    for bus_id, r in arcflash_results["buses"].items():
        rows.append([
            r.get("bus_name", bus_id),
            f"{r.get('voltage_kv', 0):.1f}",
            f"{r.get('bolted_fault_ka', 0):.2f}",
            f"{r.get('arcing_current_ka', 0):.2f}",
            f"{r.get('incident_energy_cal', 0):.2f}",
            _ppe_text(r.get("ppe_category")),
            f"{r.get('arc_flash_boundary_mm', 0) / 1000:.2f}",
            str(r.get("working_distance_mm", "—")),
            r.get("method", "—").replace("IEEE 1584-", ""),
        ])
    _table(pdf, headers, rows, widths, header_color=(213, 0, 0))

    # Recommendations
    for bus_id, r in arcflash_results["buses"].items():
        recs = r.get("recommendations", [])
        if recs:
            pdf.ln(4)
            pdf.set_font("Helvetica", "B", 9)
            pdf.cell(0, 5, f"Recommendations for {r.get('bus_name', bus_id)}:", new_x="LMARGIN", new_y="NEXT")
            pdf.set_font("Helvetica", "", 8)
            for rec in recs:
                pdf.cell(5)
                pdf.cell(0, 4, f"• {rec}", new_x="LMARGIN", new_y="NEXT")


def generate_calculations_report(project_name, base_mva, frequency,
                                  fault_results=None, loadflow_results=None,
                                  arcflash_results=None, cable_results=None,
                                  motor_results=None, dynamic_motor_results=None,
                                  stability_results=None,
                                  duty_results=None,
                                  load_diversity_results=None, grounding_results=None,
                                  components=None, project_details=None):
    """Generate a detailed calculations report showing formulas and intermediate values."""
    pd = project_details or {}
    pdf = ReportPDF(project_name=project_name, project_number=pd.get("projectNumber", ""))
    pdf.set_left_margin(15)
    pdf.set_right_margin(15)
    pdf.alias_nb_pages()

    _calc_title(pdf, project_name, base_mva, frequency, project_details)

    if fault_results and fault_results.get("buses"):
        _calc_fault(pdf, fault_results, base_mva)

    if loadflow_results and loadflow_results.get("buses"):
        _calc_loadflow(pdf, loadflow_results, base_mva)

    if arcflash_results and arcflash_results.get("buses"):
        _calc_arcflash(pdf, arcflash_results)

    if cable_results and cable_results.get("cables"):
        _calc_cable(pdf, cable_results)

    if motor_results and motor_results.get("motors"):
        _calc_motor(pdf, motor_results)

    if dynamic_motor_results and dynamic_motor_results.get("motors"):
        _calc_dynamic_motor(pdf, dynamic_motor_results)

    if stability_results and stability_results.get("machines"):
        _calc_transient_stability(pdf, stability_results)

    if duty_results and duty_results.get("devices"):
        _calc_duty(pdf, duty_results)

    if load_diversity_results and load_diversity_results.get("buses"):
        _calc_load_diversity(pdf, load_diversity_results)

    if grounding_results:
        _calc_grounding(pdf, grounding_results)

    buf = io.BytesIO()
    pdf.output(buf)
    buf.seek(0)
    return buf


def _calc_label(pdf, text):
    """Print a formula/label line in bold italic."""
    pdf.set_font("Helvetica", "BI", 8)
    pdf.set_text_color(60, 60, 60)
    pdf.cell(0, 5, text, new_x="LMARGIN", new_y="NEXT")
    pdf.set_text_color(0, 0, 0)


def _calc_body(pdf, text):
    """Print a body line."""
    pdf.set_font("Helvetica", "", 8)
    pdf.cell(0, 4.5, text, new_x="LMARGIN", new_y="NEXT")


def _calc_subsection(pdf, text):
    """Print a subsection heading."""
    pdf.set_font("Helvetica", "B", 10)
    pdf.set_fill_color(240, 240, 240)
    pdf.cell(0, 6, "  " + text, border="B", fill=True, new_x="LMARGIN", new_y="NEXT")
    pdf.ln(1)


def _calc_title(pdf, project_name, base_mva, frequency, project_details=None):
    pd = project_details or {}
    pdf.add_page()

    # Company logo
    logo_data = pd.get("companyLogo")
    if logo_data and "," in logo_data:
        try:
            logo_bytes = base64.b64decode(logo_data.split(",", 1)[1])
            with tempfile.NamedTemporaryFile(suffix=".png", delete=False) as tmp:
                tmp.write(logo_bytes)
                tmp.flush()
                pdf.image(tmp.name, x=(pdf.w - 50) / 2, y=12, w=50)
            pdf.ln(25)
        except Exception:
            pdf.ln(10)
    else:
        pdf.ln(10)

    pdf.set_font("Helvetica", "B", 20)
    pdf.cell(0, 10, "ProtectionPro", align="C", new_x="LMARGIN", new_y="NEXT")
    pdf.set_font("Helvetica", "B", 16)
    pdf.cell(0, 8, "Detailed Calculations Report", align="C", new_x="LMARGIN", new_y="NEXT")
    pdf.set_font("Helvetica", "", 11)
    pdf.ln(4)

    proj_num = pd.get("projectNumber", "")
    title_line = f"Project: {project_name}"
    if proj_num:
        title_line += f"   |   No: {proj_num}"
    pdf.cell(0, 7, title_line, align="C", new_x="LMARGIN", new_y="NEXT")

    # Project details now carry separate client/company keys (legacy projects
    # used a single "clientCompany" field — accept it as a fallback).
    client = pd.get("client", "") or pd.get("clientCompany", "")
    company = pd.get("company", "")
    client_line = "   |   ".join(p for p in (client, company) if p)
    if client_line:
        pdf.cell(0, 7, f"Client: {client_line}", align="C", new_x="LMARGIN", new_y="NEXT")

    rev = pd.get("revisionNumber", "")
    report_date = pd.get("date", "") or date.today().isoformat()
    info_line = f"System Base: {base_mva} MVA  |  Frequency: {frequency} Hz  |  Date: {report_date}"
    if rev:
        info_line += f"  |  Rev: {rev}"
    pdf.cell(0, 7, info_line, align="C", new_x="LMARGIN", new_y="NEXT")

    engineer = pd.get("engineerName", "")
    checked = pd.get("checkedBy", "")
    approved = pd.get("approvedBy", "")
    if engineer or checked or approved:
        pdf.ln(2)
        if engineer:
            pdf.cell(0, 6, f"Prepared by: {engineer}", align="C", new_x="LMARGIN", new_y="NEXT")
        if checked:
            pdf.cell(0, 6, f"Checked by: {checked}", align="C", new_x="LMARGIN", new_y="NEXT")
        if approved:
            pdf.cell(0, 6, f"Approved by: {approved}", align="C", new_x="LMARGIN", new_y="NEXT")
    pdf.ln(12)

    # Table of contents
    pdf.set_font("Helvetica", "B", 11)
    pdf.cell(0, 6, "Contents", new_x="LMARGIN", new_y="NEXT")
    pdf.set_font("Helvetica", "", 9)
    sections = [
        "1.  Fault Analysis — IEC 60909",
        "2.  Load Flow Analysis",
        "3.  Arc Flash Analysis — IEEE 1584",
        "4.  Cable Sizing Calculations — IEC 60364",
        "5.  Motor Starting Analysis",
        "6.  Dynamic Motor Starting (Acceleration)",
        "7.  Equipment Duty Check",
        "8.  Load Diversity & Demand Factors",
        "9.  Grounding System Design — IEEE 80",
    ]
    for s in sections:
        pdf.cell(10)
        pdf.cell(0, 5, s, new_x="LMARGIN", new_y="NEXT")


def _calc_fault(pdf, fault_results, base_mva):
    pdf.add_page()
    pdf.section_title("1.  Fault Analysis — IEC 60909")

    _calc_label(pdf, "Method: Per-unit impedance method (IEC 60909)")
    _calc_label(pdf, f"System Base: S_base = {base_mva} MVA")
    pdf.ln(2)

    _calc_body(pdf, "IEC 60909 defines the initial symmetrical short-circuit current I\"k as:")
    _calc_label(pdf, "  I\"k = c * U_n / (sqrt(3) * |Z_k|)")
    _calc_body(pdf, "  where c = voltage factor (1.0 normal, 1.1 max), U_n = nominal voltage, Z_k = total impedance to fault.")
    pdf.ln(2)
    _calc_body(pdf, "Peak short-circuit current:")
    _calc_label(pdf, "  ip = kappa * sqrt(2) * I\"k")
    _calc_body(pdf, "  kappa = 1.02 + 0.98 * exp(-3 * R/X)  (IEC 60909-0 Eq. 29)")
    pdf.ln(2)
    _calc_body(pdf, "Single-line-to-ground fault:")
    _calc_label(pdf, "  I\"k1 = sqrt(3) * c * U_n / |2*Z1 + Z0|")
    _calc_body(pdf, "  where Z1 = positive-sequence impedance, Z0 = zero-sequence impedance.")
    pdf.ln(4)

    # Per-bus calculations
    for bus_id, r in fault_results["buses"].items():
        _calc_subsection(pdf, f"Bus: {r.get('bus_name', bus_id)}  ({r.get('voltage_kv', '—')} kV)")

        v = r.get("voltage_kv")
        ik3 = r.get("ik3")
        ik1 = r.get("ik1")
        ikLL = r.get("ikLL")
        ikLLG = r.get("ikLLG")
        ip = r.get("ip")

        # Back-calculate |Z_k| if possible
        if v and ik3:
            zk = (v / math.sqrt(3)) / ik3  # in Ohm (kV / kA = Ohm)
            zk_pu = zk / (v ** 2 / base_mva * 1000)  # convert kV²/MVA to Ohm: 1 pu = kV²/MVA*1000 mOhm?
            _calc_body(pdf, f"  Nominal voltage:           U_n     = {v:.3f} kV")
            if ik3:
                _calc_body(pdf, f"  3-phase fault current:     I\"k3    = {ik3:.4f} kA")
                z_ohm = (1.0 * v * 1000) / (math.sqrt(3) * ik3 * 1000)  # Ohm
                z_pu = z_ohm / ((v ** 2) / base_mva * 1000 / 1000)  # pu
                _calc_body(pdf, f"  Zk at c = 1 (U/(sqrt(3)*I\"k3); the study's c multiplies this)  = {v:.3f}kV / (1.732 * {ik3:.4f}kA) = {z_ohm:.4f} Ohm  ({z_pu:.4f} pu)")
        if ip and ik3:
            kappa = ip / (math.sqrt(2) * ik3)
            _calc_body(pdf, f"  Peak factor:               kappa   = ip/(sqrt(2)*I\"k3) = {ip:.4f}/{math.sqrt(2)*ik3:.4f} = {kappa:.4f}")
            _calc_body(pdf, f"  Peak current:              ip      = {ip:.4f} kA")
        if ik1:
            _calc_body(pdf, f"  SLG fault current:         I\"k1    = {ik1:.4f} kA")
        if ikLL:
            _calc_body(pdf, f"  L-L fault current:         I\"kLL   = {ikLL:.4f} kA")
            if ik3:
                _calc_body(pdf, f"    Check: I\"kLL / I\"k3 = {ikLL/ik3:.4f}  (theoretical: sqrt(3)/2 = {math.sqrt(3)/2:.4f})")
        if ikLLG:
            _calc_body(pdf, f"  LLG fault current:         I\"kLLG  = {ikLLG:.4f} kA")

        # Branch contributions
        branches = r.get("branches", [])
        if branches:
            _calc_body(pdf, "  Branch contributions:")
            total_if = sum(b.get("ik_ka", 0) or 0 for b in branches)
            for br in branches:
                name = br.get("element_name", br.get("element_id", ""))
                ik = br.get("ik_ka", 0) or 0
                pct = br.get("contribution_pct") or (ik / total_if * 100 if total_if else 0)
                _calc_body(pdf, f"    {name:<30} If = {ik:.4f} kA  ({pct:.1f}%)")

        pdf.ln(2)


def _calc_loadflow(pdf, loadflow_results, base_mva):
    pdf.add_page()
    method_name = "Newton-Raphson" if loadflow_results.get("method") == "newton_raphson" else "Gauss-Seidel"
    pdf.section_title(f"2.  Load Flow Analysis — {method_name}")

    converged = loadflow_results.get("converged", False)
    iterations = loadflow_results.get("iterations", "—")

    _calc_label(pdf, f"Method: {method_name}  |  Status: {'Converged' if converged else 'NOT CONVERGED'}  |  Iterations: {iterations}")
    pdf.ln(2)

    if loadflow_results.get("method") == "newton_raphson":
        _calc_body(pdf, "Newton-Raphson power flow solves the nonlinear mismatch equations:")
        _calc_label(pdf, "  [DP]   [J11 J12] [D_delta]")
        _calc_label(pdf, "  [DQ] = [J21 J22] [D_|V|/|V|]")
        _calc_body(pdf, "  where DP, DQ = active/reactive power mismatches; J = Jacobian matrix.")
        _calc_body(pdf, "  Iteration: x_(k+1) = x_k - J^-1 * f(x_k)  until |mismatch| < tolerance.")
    else:
        _calc_body(pdf, "Gauss-Seidel updates each bus voltage in sequence:")
        _calc_label(pdf, "  V_i^(k+1) = (1/Y_ii) * [ (P_i - jQ_i)/conj(V_i^k) - sum_{j!=i} Y_ij * V_j^k ]")

    pdf.ln(4)

    # Bus results
    _calc_subsection(pdf, "Bus Voltage Results")
    _calc_body(pdf, "  Bus type convention:  SW = Swing/Slack (V,theta specified)  |  PV = Generator (P,|V| specified)  |  PQ = Load (P,Q specified)")
    pdf.ln(1)

    buses = loadflow_results.get("buses", {})
    total_p_gen = total_q_gen = total_p_load = total_q_load = 0.0
    for bus_id, r in buses.items():
        p = r.get("p_mw", 0) or 0
        q = r.get("q_mvar", 0) or 0
        v_pu = r.get("voltage_pu") or r.get("v_pu", 1.0)
        v_kv = r.get("voltage_kv") or r.get("v_kv", 0)
        angle = r.get("angle_deg", 0) or 0
        name = r.get("bus_name", bus_id)
        _calc_body(pdf, f"  {name:<25}  |V| = {v_pu:.4f} pu  ({v_kv:.3f} kV)   d = {angle:+.3f} deg   P = {p:+.4f} MW   Q = {q:+.4f} MVAr")
        if p > 0:
            total_p_gen += p
            total_q_gen += q
        else:
            total_p_load += abs(p)
            total_q_load += abs(q)

    pdf.ln(2)
    losses_p = total_p_gen - total_p_load
    _calc_body(pdf, f"  System totals:  P_gen = {total_p_gen:.4f} MW   P_load = {total_p_load:.4f} MW   P_loss = {losses_p:.4f} MW")
    pdf.ln(2)

    branches = loadflow_results.get("branches", [])
    if branches:
        _calc_subsection(pdf, "Branch Flow Results")
        _calc_body(pdf, "  Branch loading = I_actual / I_rated * 100%")
        _calc_label(pdf, "  S = sqrt(P^2 + Q^2)   |   I = S / (sqrt(3) * V_kV)   [kA]")
        pdf.ln(1)
        for br in branches:
            name = br.get("element_name", br.get("elementId", br.get("element_id", "")))
            p = br.get("p_mw", 0) or 0
            q = br.get("q_mvar", 0) or 0
            s = math.sqrt(p ** 2 + q ** 2)
            load_pct = br.get("loading_pct", 0) or 0
            i_a = br.get("i_amps") or br.get("i_a", 0) or 0
            losses = br.get("losses_mw", 0) or 0
            status = "OVERLOADED" if load_pct > 100 else ("Warning" if load_pct > 80 else "OK")
            _calc_body(pdf, f"  {name:<25}  P={p:+.4f}MW  Q={q:+.4f}MVAr  |S|={s:.4f}MVA  I={i_a:.1f}A  Load={load_pct:.1f}%  Losses={losses:.4f}MW  [{status}]")

        total_losses = sum((br.get("losses_mw", 0) or 0) for br in branches)
        pdf.ln(1)
        _calc_body(pdf, f"  Total system branch losses: {total_losses:.4f} MW")


def _calc_arcflash(pdf, arcflash_results):
    pdf.add_page()
    overall_method = arcflash_results.get("method", "IEEE 1584")
    pdf.section_title(f"3.  Arc Flash Analysis — {overall_method}")
    methods_used = {r.get("method", "IEEE 1584-2002") for r in arcflash_results["buses"].values()}

    if "IEEE 1584-2002" in methods_used:
        _calc_label(pdf, "IEEE 1584-2002  (Applicable range: 208 V - 15 kV, 3-phase AC)")
        pdf.ln(2)
        _calc_body(pdf, "Step 1 - Arcing current (IEEE 1584-2002 Eq. 1 & 2):")
        _calc_label(pdf, "  V <= 1 kV:  lg(I_arc) = K + 0.662*lg(I_bf) + 0.0966*V + 0.000526*G")
        _calc_label(pdf, "                         + 0.5588*V*lg(I_bf) - 0.00304*G*lg(I_bf)")
        _calc_label(pdf, "  V > 1 kV:   lg(I_arc) = 0.00402 + 0.983*lg(I_bf)")
        _calc_body(pdf, "  where I_bf = bolted fault current [kA], V = system voltage [kV], G = electrode gap [mm],")
        _calc_body(pdf, "  K = -0.153 (open air) or -0.097 (enclosed equipment).")
        pdf.ln(2)
        _calc_body(pdf, "Step 2 - Incident energy (normalised to 610 mm / 0.2 s, IEEE 1584-2002 Eq. 3-6):")
        _calc_label(pdf, "  lg(E_n) = K1 + K2 + 1.081*lg(I_arc) + 0.0011*G   [E_n in J/cm^2]")
        _calc_label(pdf, "  E = 4.184 * Cf * E_n * (t / 0.2 s) * (610^x / D^x)   [J/cm^2]")
        _calc_body(pdf, "  where K1 = -0.792 (open air) or -0.555 (enclosed), K2 = 0 (ungrounded/HRG) or -0.113 (grounded),")
        _calc_body(pdf, "  Cf = 1.5 (V <= 1 kV) or 1.0 (V > 1 kV), D = working distance [mm], t = arcing duration [s],")
        _calc_body(pdf, "  x = distance exponent per IEEE 1584-2002 Table 4.")
        pdf.ln(2)
        _calc_body(pdf, "Step 3 - Arc flash boundary (AFB): distance D_B at which E = 1.2 cal/cm^2 (bare-skin")
        _calc_body(pdf, "  threshold), solved from the Step 2 distance relation by bisection.")
        pdf.ln(2)

    if "IEEE 1584-2018" in methods_used:
        _calc_label(pdf, "IEEE 1584-2018  (Applicable range: 208 V - 15 kV; 0.5-106 kA <=600V, 0.2-65 kA >600V)")
        pdf.ln(2)
        _calc_body(pdf, "Arcing current and incident energy are each regressed at three anchor voltages")
        _calc_body(pdf, "(600 V / 2700 V / 14,300 V) with coefficients per electrode configuration")
        _calc_body(pdf, "(VCB/VCBB/HCB/VOA/HOA), then blended by system voltage. Incident energy additionally")
        _calc_body(pdf, "applies an equipment-enclosure-size correction factor (box configs only). Arc flash")
        _calc_body(pdf, "boundary is a closed-form algebraic inverse at the 1.2 cal/cm^2 threshold. A second")
        _calc_body(pdf, "pass at a voltage/configuration-dependent reduced arcing current is also evaluated")
        _calc_body(pdf, "(replacing 2002's flat 85% check) - the worse (higher-energy) of the two is reported.")
        pdf.ln(2)

    _calc_body(pdf, "PPE Category selection per NFPA 70E Table 130.7(C)(15)(c):")
    for cat, limit in [(1, "4"), (2, "8"), (3, "25"), (4, "40")]:
        _calc_body(pdf, f"  Category {cat}: E <= {limit} cal/cm^2")
    pdf.ln(4)

    for bus_id, r in arcflash_results["buses"].items():
        _calc_subsection(pdf, f"Bus: {r.get('bus_name', bus_id)}  ({r.get('voltage_kv', '—')} kV)  [{r.get('method', 'IEEE 1584-2002')}]")
        ibf = r.get("bolted_fault_ka", 0) or 0
        iarc = r.get("arcing_current_ka", 0) or 0
        e = r.get("incident_energy_cal", 0) or 0
        ppe = r.get("ppe_category", "—")
        afb_mm = r.get("arc_flash_boundary_mm", 0) or 0
        wd = r.get("working_distance_mm", 0) or 0
        v_kv = r.get("voltage_kv", 0) or 0

        _calc_body(pdf, f"  Nominal voltage:           U_n     = {v_kv:.3f} kV")
        _calc_body(pdf, f"  Bolted fault current:      I_bf    = {ibf:.4f} kA  (from fault analysis)")
        _calc_body(pdf, f"  Arcing current:            I_arc   = {iarc:.4f} kA")
        if ibf > 0 and iarc > 0:
            ratio = iarc / ibf
            _calc_body(pdf, f"    I_arc / I_bf ratio = {ratio:.4f}  (typical 0.85–0.98 for MV; lower for LV)")
        _calc_body(pdf, f"  Working distance:          WD      = {wd} mm")
        _calc_body(pdf, f"  Incident energy:           E       = {e:.4f} cal/cm^2")
        _calc_body(pdf, f"  PPE category:              Cat     = {_ppe_text(ppe)}")
        _calc_body(pdf, f"  Arc flash boundary:        AFB     = {afb_mm/1000:.3f} m  ({afb_mm:.0f} mm)")

        recs = r.get("recommendations", [])
        if recs:
            _calc_body(pdf, "  Recommendations:")
            for rec in recs:
                _calc_body(pdf, f"    - {rec}")
        pdf.ln(2)


def _calc_cable(pdf, cable_results):
    pdf.add_page()
    pdf.section_title("4.  Cable Sizing Calculations — IEC 60364")

    _calc_label(pdf, "Standard: IEC 60364-5-52 / IEC 60502 / SANS 1339")
    pdf.ln(2)
    _calc_body(pdf, "Thermal check (continuous current rating):")
    _calc_label(pdf, "  I_load <= I_z  where I_z = derating * I_rated_tabulated")
    pdf.ln(1)
    _calc_body(pdf, "Voltage drop check:")
    _calc_label(pdf, "  dV% = k * I * (R*cos(phi) + X*sin(phi)) * L / U_n * 100%")
    _calc_body(pdf, "  (k = 2 single-phase, sqrt(3) three-phase; U_n line voltage for 3-phase; limit set in the study, default 5% total)")
    pdf.ln(1)
    _calc_body(pdf, "Overload protection (LV, IEC 60364-4-43 §433.1): Ib <= In <= Iz and I2 <= 1.45 Iz.")
    _calc_body(pdf, "Voltage drop is limited from the origin of the installation (IEC 60364-5-52 §525).")
    _calc_body(pdf, "Fault withstand (adiabatic method, IEC 60364-4-43 §434.5.2), at the largest fault")
    _calc_body(pdf, "current (any type) and at the minimum far-end fault (c_min), each with its own clearing time:")
    _calc_label(pdf, "  S >= sqrt(I^2 * t) / k  [mm^2]")
    _calc_body(pdf, "  where k = material constant (IEC 60364-4-43 Table 43A: Cu 115 PVC / 143 XLPE, Al 76 PVC / 94 XLPE), t = fault clearing time [s].")
    pdf.ln(4)

    for cable in cable_results.get("cables", []):
        name = cable.get("cable_name", cable.get("cable_id", ""))
        _calc_subsection(pdf, f"Cable: {name}")
        _calc_body(pdf, f"  From: {cable.get('from_bus', '-')}  ->  To: {cable.get('to_bus', '-')}")

        i_load = cable.get("load_current_a", 0) or 0
        thermal_pct = cable.get("thermal_loading_pct", 0) or 0
        thermal_ok = cable.get("thermal_ok", True)
        vd_pct = cable.get("voltage_drop_pct", 0) or 0
        vd_ok = cable.get("voltage_drop_ok", True)
        fw_ok = cable.get("fault_withstand_ok", True)
        status = cable.get("status", "—")
        rec = cable.get("recommended_cable", "")

        _calc_body(pdf, f"  Load current:              I_load  = {i_load:.2f} A")
        _calc_body(pdf, f"  Thermal loading:           {thermal_pct:.1f}%   {'[OK]' if thermal_ok else '[FAIL]'}")
        cum = cable.get("cumulative_voltage_drop_pct")
        if cum is not None:
            _calc_body(pdf, f"  Voltage drop:              {vd_pct:.2f}% (cable), {cum:.2f}% from "
                            f"{_pdf_safe(cable.get('voltage_drop_origin') or 'origin')}   {'[OK]' if vd_ok else '[FAIL]'}")
        else:
            _calc_body(pdf, f"  Voltage drop:              {vd_pct:.2f}%   {'[OK]' if vd_ok else '[FAIL]'}")
        ol = cable.get("overload_protection_ok")
        if ol is not None:
            _calc_body(pdf, f"  Overload protection:       {_pdf_safe(cable.get('overload_protection_note', ''))}   {'[OK]' if ol else '[FAIL]'}")
        t_cl = cable.get("clearing_time_s")
        _calc_body(pdf, f"  Fault withstand:           {'[OK]' if fw_ok else '[FAIL]'}"
                        + (f"  (cleared in {t_cl * 1000:.0f} ms)" if t_cl else ""))
        _calc_body(pdf, f"  Overall status:            {status.upper()}")
        if rec:
            _calc_body(pdf, f"  Recommended cable:         {rec}")

        issues = cable.get("issues", [])
        if issues:
            _calc_body(pdf, "  Issues:")
            for iss in issues:
                _calc_body(pdf, f"    - {iss}")
        pdf.ln(2)


def _calc_motor(pdf, motor_results):
    pdf.add_page()
    pdf.section_title("5.  Motor Starting Analysis")

    _calc_label(pdf, "Method: Locked-rotor current method; voltage dip per IEC 60034-12")
    pdf.ln(2)
    _calc_body(pdf, "Locked-rotor (starting) current:")
    _calc_label(pdf, "  I_LR = I_FLA * LRC_multiplier  (typical 5–7 x FLA for DOL start)")
    pdf.ln(1)
    _calc_body(pdf, "Voltage dip at motor terminals:")
    _calc_label(pdf, "  dV% = (Z_source / (Z_source + Z_motor)) * 100%")
    _calc_body(pdf, "  where Z_source = Thevenin impedance at bus, Z_motor = V^2/S_LR")
    pdf.ln(4)

    for motor in motor_results.get("motors", []):
        name = motor.get("motor_name", motor.get("motor_id", ""))
        _calc_subsection(pdf, f"Motor: {name}")

        v_dip = motor.get("max_system_dip_pct", 0) or 0
        status = motor.get("status", "pass")
        v_ok = status != "fail"
        _calc_body(pdf, f"  Max system voltage dip:    dV      = {v_dip:.2f}%   {'[OK - <= 15%]' if v_ok else '[FAIL - > 15%]'}")

        simple_fields = {
            "terminal_bus": "Terminal bus",
            "rated_kw": "Rated power (kW)",
            "start_current_a": "Starting current (A)",
            "motor_terminal_voltage_pu": "Terminal voltage at start (pu)",
            "motor_will_start": "Motor will start",
            "max_dip_bus": "Worst dip location",
        }
        for k, label in simple_fields.items():
            val = motor.get(k)
            if val is None:
                continue
            if isinstance(val, float):
                _calc_body(pdf, f"  {label:<40} = {val:.4f}")
            else:
                _calc_body(pdf, f"  {label:<40} = {val}")

        issues = motor.get("issues", [])
        if issues:
            _calc_body(pdf, "  Issues:")
            for iss in issues:
                _calc_body(pdf, f"    - {iss}")
        pdf.ln(2)

    warnings = motor_results.get("warnings", [])
    if warnings:
        _calc_subsection(pdf, "Warnings")
        for w in warnings:
            _calc_body(pdf, f"  - {w}")


def _pdf_safe(text):
    """Coerce engine-sourced text to the cp1252 range of the core fonts."""
    # [PR2] go through the full fallback table first: encoding straight to
    # cp1252 turned every Greek letter in the engine's assumptions text into
    # "?" (lambda, kappa, mu ...) although `_UNICODE_FALLBACKS` maps them.
    return _safe(text)


def _calc_dynamic_motor(pdf, dyn_results):
    pdf.add_page()
    pdf.section_title("6.  Dynamic Motor Starting (Acceleration)")

    _calc_label(pdf, "Method: time-domain swing-equation integration (IEEE 3002.7 methodology)")
    pdf.ln(2)
    _calc_body(pdf, "Mechanical acceleration:")
    _calc_label(pdf, "  2H * dw/dt = T_e(V, s) - T_L(w)   (per-unit on the motor base)")
    pdf.ln(1)
    _calc_body(pdf, "Motor model: single-cage equivalent circuit with magnetizing branch and")
    _calc_body(pdf, "slip-dependent (deep-bar) rotor resistance, fitted to the nameplate:")
    _calc_label(pdf, "  R2(s) = R2_run + (R2_start - R2_run) * s")
    _calc_label(pdf, "  R2_start from LRT:  R2_start = T_LR * |Zr(1)|^2")
    _calc_label(pdf, "  X from LRC:  |Y_in(1)| = LRC  (magnetizing branch included)")
    _calc_label(pdf, "  R2_run from the rated point:  T_e(s_rated) = T_FL")
    pdf.ln(1)
    _calc_body(pdf, "Network: Thevenin superposition V_bus = V_pre - Z_th * I, with V_pre from a")
    _calc_body(pdf, "baseline load flow (motor off) and Z_th from the IEC 60909 source paths at")
    _calc_body(pdf, "c = 1.0, motor infeeds excluded.")
    pdf.ln(1)
    _calc_body(pdf, "Rotor thermal check:")
    _calc_label(pdf, "  capacity used % = Integral(I^2 dt) / (I_LR^2 * t_stall_hot) * 100")
    pdf.ln(4)

    for motor in dyn_results.get("motors", []):
        name = _pdf_safe(motor.get("motor_name", motor.get("motor_id", "")))
        _calc_subsection(pdf, f"Motor: {name}")

        if motor.get("status") == "not_simulated":
            _calc_body(pdf, f"  {_pdf_safe(motor.get('note', 'Not simulated.'))}")
            pdf.ln(2)
            continue

        sim_status = motor.get("sim_status", "")
        sim_label = {"started": "Accelerated to full speed",
                     "stalled": "STALLED",
                     "not_started": "Did not reach full speed in the window"}.get(sim_status, sim_status)
        status = motor.get("status", "pass")
        _calc_body(pdf, f"  Result:  {sim_label}   [{status.upper()}]")

        simple_fields = [
            ("terminal_bus", "Terminal bus"),
            ("motor_type", "Machine type"),
            ("starting_method", "Starting method"),
            ("accel_time_s", "Acceleration time (s)"),
            ("final_speed_pct", "Final speed (% of sync)"),
            ("flc_a", "Full-load current (A)"),
            ("peak_current_a", "Peak starting current (A)"),
            ("peak_current_xflc", "Peak current (x FLC)"),
            ("v_prestart_pu", "Pre-start bus voltage (pu)"),
            ("min_v_bus_pu", "Minimum bus voltage (pu)"),
            ("min_v_supply_pu", "Minimum supply V at motor terminals (pu)"),
            ("min_v_motor_pu", "Minimum motor winding V (pu)"),
            ("max_bus_dip_pct", "Maximum bus voltage dip (%)"),
            ("thermal_used_pct", "Rotor thermal used (% of I2t withstand)"),
            ("stall_time_hot_s", "Hot stall time basis (s)"),
        ]
        for k, label in simple_fields:
            val = motor.get(k)
            if val is None:
                continue
            if isinstance(val, float):
                _calc_body(pdf, f"  {label:<42} = {val:.4g}")
            else:
                _calc_body(pdf, f"  {label:<42} = {_pdf_safe(val)}")

        transition = motor.get("transition")
        if transition:
            _calc_body(pdf, f"  {'Starter changeover':<42} = {transition.get('t_s', 0):.2f} s "
                            f"@ {transition.get('speed_pct', 0):.0f}% speed")

        model = motor.get("model") or {}
        if model:
            pdf.ln(1)
            _calc_body(pdf, "  Fitted model (pu on motor base):")
            _calc_body(pdf, f"    R1 = {model.get('r1_pu')}   R2_start = {model.get('r2_start_pu')}   "
                            f"R2_run = {model.get('r2_run_pu')}   X = {model.get('x_pu')}   Xm = {model.get('xm_pu')}")
            _calc_body(pdf, f"    s_rated = {model.get('s_rated')}   n_sync = {model.get('sync_speed_rpm')} rpm   "
                            f"T_FL = {model.get('t_fl_nm')} N-m")
            _calc_body(pdf, f"    LRT = {model.get('lrt_x_flt')} x FLT   "
                            f"breakdown (model) = {model.get('bdt_derived_x_flt')} x FLT @ s = {model.get('bdt_slip')}")
            _calc_body(pdf, f"    J_total = {model.get('j_total_kgm2')} kg-m2   H = {model.get('h_total_s')} s   "
                            f"Z_th = {model.get('thevenin_r_pu')} + j{model.get('thevenin_x_pu')} pu")

        # Sampled trajectory table (about 10 rows)
        curves = motor.get("curves") or {}
        t_arr = curves.get("t") or []
        if t_arr:
            pdf.ln(1)
            _calc_body(pdf, "  Trajectory (sampled):")
            _calc_label(pdf, f"    {'t (s)':>8} {'speed %':>9} {'I (x FLC)':>10} "
                             f"{'V bus pu':>9} {'V mot pu':>9} {'Te pu':>8} {'TL pu':>8}")
            step = max(1, (len(t_arr) - 1) // 9)
            idxs = list(range(0, len(t_arr) - 1, step)) + [len(t_arr) - 1]
            for i in idxs:
                _calc_body(pdf, f"    {t_arr[i]:>8.3f} {curves['speed_pct'][i]:>9.1f} "
                                f"{curves['current_xflc'][i]:>10.2f} {curves['v_bus_pu'][i]:>9.3f} "
                                f"{curves['v_motor_pu'][i]:>9.3f} {curves['te_pu'][i]:>8.3f} "
                                f"{curves['tl_pu'][i]:>8.3f}")

        issues = motor.get("issues", [])
        if issues:
            _calc_body(pdf, "  Issues:")
            for iss in issues:
                _calc_body(pdf, f"    - {_pdf_safe(iss)}")
        for w in motor.get("warnings", []):
            _calc_body(pdf, f"  Note: {_pdf_safe(w)}")
        pdf.ln(2)

    warnings = dyn_results.get("warnings", [])
    if warnings:
        _calc_subsection(pdf, "Warnings")
        for w in warnings:
            _calc_body(pdf, f"  - {_pdf_safe(w)}")


def _calc_transient_stability(pdf, res):
    pdf.add_page()
    pdf.section_title("6A.  Transient Stability (Rotor Angle)")

    _calc_label(pdf, "Method: classical multi-machine time-domain simulation (Stevenson / Kundur)")
    pdf.ln(2)
    _calc_body(pdf, "Each synchronous machine is a constant voltage E' behind its transient")
    _calc_body(pdf, "reactance X'd; utility sources are infinite buses; loads are constant")
    _calc_body(pdf, "admittances. Rotor motion (swing equation, integrated with RK4):")
    _calc_label(pdf, "  ddelta/dt = dw,   d(dw)/dt = (ws/2H)(Pm - Pe - D*dw/ws)")
    _calc_body(pdf, "The network is Kron-reduced to the machine internal nodes:")
    _calc_label(pdf, "  Pe_i = sum_j |E_i||E_j|(G_ij cos d_ij + B_ij sin d_ij)")
    pdf.ln(3)

    verdict = "STABLE" if res.get("stable") else "UNSTABLE (loss of synchronism)"
    if res.get("stable") is None:
        verdict = "not assessed"
    _calc_body(pdf, f"  Disturbance:  {_pdf_safe(res.get('event', ''))}")
    _calc_body(pdf, f"  Verdict:      {verdict}")
    if res.get("cct_s") is not None:
        _calc_body(pdf, f"  Critical clearing time = {res['cct_s'] * 1000:.0f} ms")
    pdf.ln(2)

    _calc_subsection(pdf, "Machines")
    _calc_label(pdf, f"    {'Machine':<16}{'Type':<14}{'H (s)':>8}{'Pm (pu)':>10}"
                     f"{'E (pu)':>9}{'d0 (deg)':>10}{'peak d':>9}")
    for m in res.get("machines", []):
        _calc_body(pdf, f"    {_pdf_safe(m.get('name',''))[:15]:<16}"
                        f"{('inf bus' if m.get('type')=='infinite_bus' else 'generator'):<14}"
                        f"{m.get('h_s',0):>8.2f}{m.get('pm_pu',0):>10.3f}"
                        f"{m.get('e_pu',0):>9.3f}{m.get('delta0_deg',0):>10.2f}"
                        f"{m.get('peak_angle_deg',0):>9.1f}")

    curves = res.get("curves") or {}
    t_arr = curves.get("t") or []
    names = curves.get("machines") or []
    if t_arr and names:
        pdf.ln(2)
        _calc_body(pdf, "  Rotor angle delta (deg, relative to centre of inertia) — sampled:")
        hdr = f"    {'t (s)':>8}" + "".join(f"{n[:9]:>11}" for n in names)
        _calc_label(pdf, hdr)
        step = max(1, (len(t_arr) - 1) // 9)
        idxs = list(range(0, len(t_arr) - 1, step)) + [len(t_arr) - 1]
        for i in idxs:
            row = f"    {t_arr[i]:>8.3f}" + "".join(
                f"{curves['delta_deg'][j][i]:>11.1f}" for j in range(len(names)))
            _calc_body(pdf, row)

    for w in res.get("warnings", []):
        _calc_body(pdf, f"  Note: {_pdf_safe(w)}")
    pdf.ln(2)


def _calc_duty(pdf, duty_results):
    pdf.add_page()
    pdf.section_title("7.  Equipment Duty Check")

    _calc_label(pdf, "Verification: Calculated fault current <= Equipment rated interrupting capacity")
    pdf.ln(2)
    _calc_body(pdf, "Symmetrical rated interrupting capacity (IEC 62271-100 / IEEE C37.09):")
    _calc_label(pdf, "  I_sc_rated >= I\"k  (peak rated >= ip)")
    _calc_body(pdf, "  Duty margin = (I_rated - I_calc) / I_rated * 100%")
    pdf.ln(4)

    headers = ["Device", "I_fault (kA)", "I_rated (kA)", "Utilisation (%)", "Status"]
    avail = pdf.w - pdf.l_margin - pdf.r_margin
    widths = [avail * 0.35, avail * 0.15, avail * 0.15, avail * 0.15, avail * 0.20]
    rows, cascaded = [], []
    for eq in duty_results.get("devices", []):
        name = eq.get("device_name", eq.get("device_id", ""))
        i_fault = eq.get("prospective_fault_ka", 0) or 0
        i_rated = eq.get("breaking_capacity_ka", 0) or 0
        casc = eq.get("cascade")
        rated = f"{casc['reinforced_ka']:.3f} (casc.)" if casc else f"{i_rated:.3f}"
        if casc:
            cascaded.append(f"{name}: own {i_rated:g} kA, {casc['reinforced_ka']:g} kA with "
                            f"{casc['upstream_name']} upstream ({casc['source']})")
        utilisation = eq.get("utilisation_pct", 0) or 0
        ok = eq.get("interrupt_ok", True)
        status = (eq.get("status") or ("pass" if ok else "fail")).upper()
        rows.append([name, f"{i_fault:.3f}", rated, f"{utilisation:.1f}%", status])

    _table(pdf, headers, rows, widths, header_color=(80, 80, 80))
    pdf.ln(2)
    if cascaded:
        # Cascading: the rating is the tested combination's reinforced capacity
        _calc_body(pdf, "Cascaded (back-up protection, IEC 60947-2 Annex A) - not selective at these currents:")
        for c in cascaded:
            _calc_body(pdf, f"  {_pdf_safe(c)}")
        pdf.ln(2)

    warnings = duty_results.get("warnings", [])
    if warnings:
        pdf.set_font("Helvetica", "B", 9)
        pdf.cell(0, 5, "Warnings:", new_x="LMARGIN", new_y="NEXT")
        pdf.set_font("Helvetica", "", 8)
        for w in warnings:
            pdf.cell(0, 4, f"  - {w}", new_x="LMARGIN", new_y="NEXT")


def _calc_load_diversity(pdf, ld_results):
    pdf.add_page()
    pdf.section_title("8.  Load Diversity & Demand Factors")

    _calc_label(pdf, "Method: per-load demand factors, IEC 61439 coincidence factor Ks per LV board")
    pdf.ln(2)
    _calc_body(pdf, "Load demand:")
    _calc_label(pdf, "  P_i = P_in,i * DF_i,  Q_i = P_i * tan(phi_i)  (motors: P_in = P_r / eta)")
    _calc_body(pdf, "Board maximum demand (circuits = loads + feeders to other boards):")
    _calc_label(pdf, "  S_max = | Ks(n) * sum(P_i + jQ_i) - jQ_C |,  I_max = S_max / (sqrt(3) * U)")
    _calc_label(pdf, "  Ks = 1.0 (n = 1), 0.9 (2-3), 0.8 (4-5), 0.7 (6-9), 0.6 (10 or more); MV boards Ks = 1")
    pdf.ln(4)

    summary = ld_results.get("summary", {})
    if summary:
        _calc_subsection(pdf, "System Summary")
        for k, v in summary.items():
            label = k.replace("_", " ").title()
            val = f"{v:.3f}" if isinstance(v, float) else str(v)
            _calc_body(pdf, f"  {label:<35} = {val}")
        pdf.ln(2)

    buses = ld_results.get("buses", [])
    if buses:
        _calc_subsection(pdf, "Board Maximum Demand")
        headers = ["Board", "Circuits", "Installed (kVA)", "Ks", "Max demand (kVA)", "Current (A)"]
        avail = pdf.w - pdf.l_margin - pdf.r_margin
        widths = [avail * 0.26, avail * 0.12, avail * 0.16, avail * 0.1, avail * 0.2, avail * 0.16]
        rows = [[str(b.get("bus_name", b.get("bus_id", ""))),
                 str(b.get("num_circuits", b.get("num_loads", 0))),
                 f"{b.get('installed_kva', 0):.1f}", f"{b.get('diversity_factor', 1):.2f}",
                 f"{b.get('diversified_demand_kva', 0):.1f}", f"{b.get('demand_current_a', 0):.1f}"]
                for b in buses]
        _table(pdf, headers, rows, widths, header_color=(100, 60, 160))
        pdf.ln(2)
        _calc_subsection(pdf, "Load Calculations per Bus")
        headers = ["Load", "Bus", "Installed (kW)", "Demand Factor", "Demand (kW)"]
        avail = pdf.w - pdf.l_margin - pdf.r_margin
        widths = [avail * 0.25, avail * 0.2, avail * 0.18, avail * 0.17, avail * 0.2]
        rows = []
        for bus in buses:
            bus_name = bus.get("bus_name", bus.get("bus_id", ""))
            for ld in bus.get("loads", []):
                name = ld.get("load_name", ld.get("load_id", ""))
                rated = ld.get("installed_kw", 0) or 0
                df = ld.get("demand_factor", 1.0) or 1.0
                demand = ld.get("demand_kw", rated * df) or 0
                rows.append([name, bus_name, f"{rated:.1f}", f"{df:.3f}", f"{demand:.1f}"])
        if rows:
            _table(pdf, headers, rows, widths, header_color=(100, 60, 160))


def _draw_grounding_grid(pdf, bus):
    """Plan-view of the earthing grid mesh + perimeter rods (IEEE 80 geometry).

    Draws with FPDF primitives from the geometry the engine passes through;
    no recalculation. Silently skips if geometry is missing/degenerate.
    """
    Lx = bus.get("grid_length_m")
    Ly = bus.get("grid_width_m")
    if not Lx or not Ly or Lx <= 0 or Ly <= 0:
        return
    nx = max(2, int(bus.get("num_conductors_x", 0) or 0))
    ny = max(2, int(bus.get("num_conductors_y", 0) or 0))
    nR = max(0, int(bus.get("num_ground_rods", 0) or 0))

    # Layout box (mm). Page-break if it won't fit.
    box_w, box_h = 80.0, 55.0
    if pdf.get_y() > pdf.h - (box_h + 20):
        pdf.add_page()
    x0 = pdf.get_x() if pdf.get_x() > pdf.l_margin else pdf.l_margin
    y0 = pdf.get_y() + 2

    pad = 8.0
    s = min((box_w - 2 * pad) / Lx, (box_h - 2 * pad) / Ly)
    gw, gh = Lx * s, Ly * s
    ox = x0 + (box_w - gw) / 2
    oy = y0 + (box_h - gh) / 2

    status = str(bus.get("status", "pass"))
    if status == "fail":
        r, g, b = 211, 47, 47
    elif status == "warning":
        r, g, b = 245, 124, 0
    else:
        r, g, b = 46, 125, 50

    pdf.set_draw_color(r, g, b)
    pdf.set_line_width(0.25)
    for i in range(nx):                       # vertical conductors
        x = ox + (gw * i / (nx - 1) if nx > 1 else gw / 2)
        pdf.line(x, oy, x, oy + gh)
    for j in range(ny):                       # horizontal conductors
        y = oy + (gh * j / (ny - 1) if ny > 1 else gh / 2)
        pdf.line(ox, y, ox + gw, y)

    # Rods evenly around the perimeter.
    if nR > 0:
        pdf.set_fill_color(r, g, b)
        perim = 2 * (gw + gh)
        for k in range(nR):
            d = perim * k / nR
            if d < gw:
                px, py = ox + d, oy
            elif d < gw + gh:
                px, py = ox + gw, oy + (d - gw)
            elif d < 2 * gw + gh:
                px, py = ox + gw - (d - gw - gh), oy + gh
            else:
                px, py = ox, oy + gh - (d - 2 * gw - gh)
            pdf.ellipse(px - 0.9, py - 0.9, 1.8, 1.8, style="F")

    pdf.set_draw_color(0, 0, 0)
    pdf.set_line_width(0.2)
    # Caption line under the diagram.
    pdf.set_xy(x0, oy + gh + 3)
    _calc_body(
        pdf,
        f"  Grid plan: {Lx:g} x {Ly:g} m, {nx}x{ny} mesh, "
        f"{nR} rod(s)"
        + (f" @ {bus.get('ground_rod_length_m'):g} m" if bus.get("ground_rod_length_m") else ""),
    )
    pdf.set_y(max(oy + gh + 3, y0 + box_h))
    pdf.ln(2)


def _pip(x, y, poly):
    inside = False
    n = len(poly)
    for i in range(n):
        x1, y1 = poly[i]
        x2, y2 = poly[(i + 1) % n]
        if (y1 > y) != (y2 > y) and x < (x2 - x1) * (y - y1) / ((y2 - y1) or 1e-300) + x1:
            inside = not inside
    return inside


def _touch_colour(frac, over=0.0):
    """Touch voltage as a fraction of the limit: green (0) → yellow → red
    (at the limit); above it a second ramp red → deep purple, `over` = how
    far towards the map's maximum, so hot spots stay visible on a grid
    far above its limit."""
    if frac > 1.0:
        o = min(max(over, 0.0), 1.0)
        return tuple(int(round(a + (b - a) * o)) for a, b in zip((211, 47, 47), (74, 20, 140)))
    stops = [(0.0, (46, 125, 50)), (0.5, (253, 216, 53)), (1.0, (211, 47, 47))]
    for (f0, c0), (f1, c1) in zip(stops[:-1], stops[1:]):
        if frac <= f1:
            t = (frac - f0) / (f1 - f0)
            return tuple(int(round(a + (b - a) * t)) for a, b in zip(c0, c1))
    return stops[-1][1]


def _draw_earth_grid_plan(pdf, bus, grid):
    """Plan of an earth-grid object with the bus's touch-voltage map
    (surface potential from the engine × this bus's GPR). No recalculation."""
    plan = (grid or {}).get("plan") or {}
    mp = plan.get("map") or {}
    outline = plan.get("outline") or []
    if not mp or not outline:
        return
    gpr = float(bus.get("gpr_v") or 0.0)
    lim = float(bus.get("tolerable_touch_v") or 0.0) or 1.0
    x0m, y0m, dx = mp["x0"], mp["y0"], mp["dx"]
    nx, ny, v = mp["nx"], mp["ny"], mp["v"]
    W, H = x0m + dx * (nx - 1) - x0m, y0m + dx * (ny - 1) - y0m
    box_w, box_h = 120.0, 85.0
    if pdf.get_y() > pdf.h - (box_h + 25):
        pdf.add_page()
    bx = pdf.l_margin
    by = pdf.get_y() + 2
    sc = min(box_w / max(W, 1e-6), box_h / max(H, 1e-6))

    def X(x):
        return bx + (x - x0m) * sc

    def Y(y):
        return by + box_h - (y - y0m) * sc
    touch_polys = plan.get("touch_area") or [outline]
    step = max(1, int(math.ceil(max(nx, ny) / 60)))
    cell = dx * step * sc
    cells = []
    for j in range(0, ny, step):
        for i in range(0, nx, step):
            x = x0m + i * dx
            y = y0m + j * dx
            if any(_pip(x, y, poly) for poly in touch_polys):
                cells.append((x, y, (1.0 - v[j * nx + i]) * gpr))
    t_max = max([c[2] for c in cells] + [lim])
    for x, y, touch in cells:
        pdf.set_fill_color(*_touch_colour(touch / lim, (touch - lim) / max(t_max - lim, 1e-9)))
        pdf.rect(X(x) - cell / 2, Y(y) - cell / 2, cell, cell, style="F")
    pdf.set_line_width(0.2)
    for c in plan.get("conductors") or []:
        x1, y1, x2, y2, kind, grp = c
        if grp:
            pdf.set_draw_color(21, 101, 192)
        elif kind == "diagonal":
            pdf.set_draw_color(0, 105, 92)
        else:
            pdf.set_draw_color(40, 40, 40)
        pdf.line(X(x1), Y(y1), X(x2), Y(y2))
    for r in plan.get("rods") or []:
        x, y, kind, grp = r
        pdf.set_fill_color(21, 101, 192) if grp else pdf.set_fill_color(20, 20, 20)
        if kind == "post":
            pdf.rect(X(x) - 0.45, Y(y) - 0.45, 0.9, 0.9, style="F")
        else:
            pdf.ellipse(X(x) - 0.8, Y(y) - 0.8, 1.6, 1.6, style="F")
    t = bus.get("touch_location_m") or (bus.get("numerical") or {}).get("touch_location_m")
    if t:
        pdf.set_draw_color(0, 0, 0)
        pdf.set_line_width(0.4)
        pdf.line(X(t[0]) - 1.5, Y(t[1]) - 1.5, X(t[0]) + 1.5, Y(t[1]) + 1.5)
        pdf.line(X(t[0]) - 1.5, Y(t[1]) + 1.5, X(t[0]) + 1.5, Y(t[1]) - 1.5)
    st = bus.get("step_location_m") or (bus.get("numerical") or {}).get("step_location_m")
    if st:
        pdf.set_draw_color(123, 31, 162)
        pdf.set_line_width(0.6)
        pdf.line(X(st[0]), Y(st[1]), X(st[2]), Y(st[3]))
    pdf.set_draw_color(0, 0, 0)
    pdf.set_line_width(0.2)
    # legend
    lx = bx + box_w + 4
    ly = by + 4
    pdf.set_font("Helvetica", "", 7)
    legend = [("0 V", 0.0, 0.0), (f"{lim / 2:.0f} V (half the limit)", 0.5, 0.0), (f"{lim:.0f} V = limit", 1.0, 0.0)]
    if t_max > lim * 1.001:
        legend.append((f"{t_max:.0f} V (map maximum)", 1.01, 1.0))
    for k, (lab, frac, over) in enumerate(legend):
        pdf.set_fill_color(*_touch_colour(frac, over))
        pdf.rect(lx, ly + k * 5, 4, 3.5, style="F")
        pdf.set_xy(lx + 5, ly + k * 5 - 0.3)
        pdf.cell(40, 4, _safe(lab))
    pdf.set_xy(lx, ly + 22)
    pdf.multi_cell(45, 3.5, _safe("Touch voltage over the touch area: green-yellow-red up to the limit, "
                                  "red-purple above it. x = worst touch, purple line = worst 1 m step. "
                                  "Dots rods, squares fence posts, blue = not bonded."), new_x="LMARGIN", new_y="NEXT")
    pdf.set_y(by + box_h + 3)
    _calc_body(pdf, f"  Plan: {W:.0f} x {H:.0f} m shown, map cell {dx * step:.2f} m.")
    pdf.ln(1)


def _calc_earth_grid_rows(pdf, bus):
    meth = {"ieee80": "IEEE 80 simplified equations (§16.5)",
            "numerical": "Numerical, method of moments (IEEE 80 §16.8)"}.get(bus.get("method"), bus.get("method"))
    basis = "EN 50522:2022" if bus.get("limit_basis") == "en50522" else "IEEE 80-2013"
    _calc_body(pdf, f"  {'Earth grid':<45} = {bus.get('earth_grid_name')}")
    _calc_body(pdf, f"  {'Method':<45} = {meth}")
    _calc_body(pdf, f"  {'Limit basis':<45} = {basis}")
    if bus.get("ieee80_not_applicable_reason"):
        _calc_body(pdf, f"  {'IEEE 80 equations not used because':<45} = {bus['ieee80_not_applicable_reason']}")
    num = bus.get("numerical") or {}
    if num:
        _calc_body(pdf, f"  {'Numerical: R_g / touch / step':<45} = {num.get('grid_resistance_ohm')} Ohm / "
                        f"{num.get('touch_v'):.0f} V / {num.get('step_v'):.0f} V")
        tl = num.get("touch_location_m")
        sl = num.get("step_location_m")
        if tl:
            _calc_body(pdf, f"  {'Worst touch at (x, y)':<45} = ({tl[0]:.1f}, {tl[1]:.1f}) m")
        if sl:
            _calc_body(pdf, f"  {'Worst step from -> to':<45} = ({sl[0]:.1f}, {sl[1]:.1f}) -> ({sl[2]:.1f}, {sl[3]:.1f}) m")
    simp = bus.get("ieee80_simplified")
    if simp:
        _calc_body(pdf, f"  {'IEEE 80 simplified: R_g / E_m / E_s':<45} = {simp['grid_resistance_ohm']} Ohm / "
                        f"{simp['mesh_voltage_v']:.0f} V / {simp['step_voltage_v']:.0f} V (n = {simp['n']})")
    en = bus.get("en50522")
    if en:
        _calc_body(pdf, f"  {'EN 50522: U_E / U_Tp / U_vTp':<45} = {en['U_E_v']:.0f} / {en['U_Tp_v']:.0f} / "
                        f"{en['U_vTp_v']:.0f} V (R_F = {en['R_F_ohm']:.0f} Ohm)")
        cond = {"C2": "U_E <= 2 U_Tp - touch criterion met",
                "C3": "U_E <= 4 U_Tp with specified measures M",
                "C4": "calculated touch voltage compared with U_vTp"}[en["condition"]]
        _calc_body(pdf, f"  {'EN 50522 condition':<45} = {en['condition']}: {cond}")
        _calc_body(pdf, f"  {'Step voltage check (U_E > 20 U_Tp)':<45} = "
                        + (f"required, U_Sp = {en['U_Sp_v']:.0f} V" if en["step_required"] else "not required"))
    for f in bus.get("fences") or []:
        if f.get("bonded"):
            _calc_body(pdf, f"  {str(f['name']):<45} = bonded to the grid")
        else:
            _calc_body(pdf, f"  {str(f['name']) + ' (separately earthed)':<45} = potential "
                            f"{f['potential_v']:.0f} V, touch {f['touch_v']:.0f} V, transfer {f['transfer_v']:.0f} V")
    if bus.get("potential_variation_pct") is not None:
        _calc_body(pdf, f"  {'Conductor-impedance potential variation':<45} = {bus['potential_variation_pct']} % of GPR")


def _calc_grounding(pdf, grounding_results):
    pdf.add_page()
    pdf.section_title("9.  Grounding System Design — IEEE 80 / EN 50522")

    _calc_label(pdf, "Standard: IEEE Std 80-2013 — Guide for Safety in AC Substation Grounding")
    pdf.ln(2)
    # [G5] The formulas as the engine evaluates them (previously the 50 kg
    # constant was printed against the 70 kg default, and a grid-resistance
    # formula the engine does not use).
    _calc_body(pdf, "Tolerable touch and step voltages (IEEE 80 §8.4, body weight per bus):")
    _calc_label(pdf, "  E_touch = (1000 + 1.5 * C_s * rho_s) * k / sqrt(t_s)  [V]")
    _calc_label(pdf, "  E_step  = (1000 + 6.0 * C_s * rho_s) * k / sqrt(t_s)  [V]   k = 0.116 (50 kg), 0.157 (70 kg)")
    _calc_label(pdf, "  With footwear R_shoe (Ohm per foot, earth grids): + R_shoe/2 in E_touch, + 2 R_shoe in E_step")
    _calc_body(pdf, "  where C_s = surface layer derating, rho_s = surface resistivity [Ohm.m], t_s = shock duration [s].")
    pdf.ln(2)
    _calc_body(pdf, "Grid current and ground potential rise (IEEE 80 §15):")
    _calc_label(pdf, "  I_G = D_f * S_f * (remote share) * 3I0 ;  GPR = I_G * R_g  [V]")
    _calc_body(pdf, "  The share of 3I0 returned by a transformer/generator neutral at the bus does not enter the soil.")
    pdf.ln(2)
    _calc_body(pdf, "Grid resistance (Sverak, IEEE 80 §14.2):")
    _calc_label(pdf, "  R_g = rho * [1/L_T + 1/sqrt(20*A) * (1 + 1/(1 + h*sqrt(20/A)))]")
    _calc_body(pdf, "  where L_T = total buried length, A = grid area, h = burial depth. Two-layer soil: R_g, E_m and E_s")
    _calc_body(pdf, "  are the uniform values scaled by a numerical (method-of-moments) solve of the grid.")
    pdf.ln(2)
    if any(b.get("method") for b in grounding_results.get("buses", [])):
        _calc_body(pdf, "Earth grids (buses with an earth grid object) — IEEE 80 §16.8 computer analysis:")
        _calc_body(pdf, "  The grid is solved by the method of moments (thin-wire elements, two-layer image Green's")
        _calc_body(pdf, "  functions, bonded metal at GPR, unbonded fences floating). Touch = GPR - surface potential on a")
        _calc_body(pdf, "  0.5 m raster over the touch area; step = largest 1 m surface-potential difference from 1 m")
        _calc_body(pdf, "  outside the perimeter inward (IEEE 80 Annex H.3 conventions). The IEEE 80 simplified equations")
        _calc_body(pdf, "  give the headline only for a plain, equally spaced rectangle in uniform soil.")
        _calc_body(pdf, "  EN 50522 basis: I_E = r * I\"k1 (Table 1), U_E = I_E * R_g; C2: U_E <= 2 U_Tp; C3: U_E <= 4 U_Tp")
        _calc_body(pdf, "  with measures M; else C4: prospective touch <= U_vTp = U_Tp + I_B (R_H + R_F1 + 1.5 rho_S).")
    pdf.ln(4)

    bus_results = grounding_results.get("buses", [])
    field_labels = [
        ("bus_name", "Bus"),
        ("voltage_kv", "Voltage (kV)"),
        ("soil_resistivity", "Soil resistivity (Ohm.m)"),
        ("grid_area_m2", "Grid area (m2)"),
        ("grid_dimensions", "Grid dimensions"),
        ("total_conductor_length_m", "Total conductor length (m)"),
        ("symmetrical_fault_ka", "Earth fault current 3I0 (kA)"),
        ("remote_fraction", "Share returning through earth"),
        ("current_split_factor", "Split factor S_f"),
        ("fault_current_ka", "Grid current I_G (kA)"),
        ("grid_resistance_ohm", "Grid resistance (Ohm)"),
        ("gpr_v", "Ground potential rise (V)"),
        ("tolerable_touch_v", "Tolerable touch voltage (V)"),
        ("tolerable_step_v", "Tolerable step voltage (V)"),
        ("footwear_ohm", "Footwear resistance in limits (Ohm/foot)"),
        ("mesh_voltage_v", "Calculated mesh/touch voltage (V)"),
        ("step_voltage_v", "Calculated step voltage (V)"),
        ("touch_ok", "Touch voltage OK"),
        ("step_ok", "Step voltage OK"),
        ("min_conductor_mm2", "Min. conductor size (mm2)"),
        ("recommended_conductor_mm2", "Recommended conductor (mm2)"),
        ("status", "Status"),
    ]
    for bus in bus_results:
        bus_name = bus.get("bus_name", bus.get("bus_id", ""))
        _calc_subsection(pdf, f"Bus: {bus_name}")
        for k, label in field_labels:
            val = bus.get(k)
            if val is None:
                continue
            if isinstance(val, float):
                _calc_body(pdf, f"  {label:<45} = {val:.4f}")
            else:
                _calc_body(pdf, f"  {label:<45} = {val}")
        issues = bus.get("issues", [])
        for iss in issues:
            _calc_body(pdf, f"  ! {iss}")
        if bus.get("method"):
            _calc_earth_grid_rows(pdf, bus)
        for note in bus.get("notes", []) or []:
            pdf.set_font("Helvetica", "", 8)
            pdf.multi_cell(0, 4.5, _safe(f"  i {note}"), new_x="LMARGIN", new_y="NEXT")
        if bus.get("method"):
            _draw_earth_grid_plan(pdf, bus, (grounding_results.get("grids") or {}).get(bus.get("earth_grid_id")))
        else:
            _draw_grounding_grid(pdf, bus)
        pdf.ln(1)

    warnings = grounding_results.get("warnings", [])
    if warnings:
        _calc_subsection(pdf, "Warnings")
        for w in warnings:
            _calc_body(pdf, f"  - {w}")


def generate_arcflash_labels(project_name, arcflash_results, components=None):
    """Generate NFPA 70E arc flash warning labels as PDF."""
    if not arcflash_results or not arcflash_results.get("buses"):
        return None

    pdf = SafePDF(orientation="P", unit="mm", format="A4")
    pdf.set_auto_page_break(auto=False)

    comp_map = {}
    if components:
        for c in components:
            comp_map[c.get("id", "")] = c

    label_w = 95
    label_h = 70
    page_w = 210
    margin_x = (page_w - label_w * 2 - 10) / 2
    margin_y = 12
    col = 0
    row = 0

    entries = list(arcflash_results["buses"].items())
    for idx, (bus_id, r) in enumerate(entries):
        if col == 0 and row == 0:
            pdf.add_page()

        x = margin_x + col * (label_w + 10)
        y = margin_y + row * (label_h + 8)

        if y + label_h > 287:
            pdf.add_page()
            row = 0
            col = 0
            x = margin_x
            y = margin_y

        bus_name = r.get("bus_name", bus_id)
        _draw_label(pdf, x, y, label_w, label_h, bus_name, r, project_name)

        col += 1
        if col >= 2:
            col = 0
            row += 1

    buf = io.BytesIO()
    pdf.output(buf)
    buf.seek(0)
    return buf


def _draw_label(pdf, x, y, w, h, bus_name, r, project_name):
    """Draw a single NFPA 70E arc flash warning label."""
    # Danger header
    danger_h = 11
    pdf.set_fill_color(213, 0, 0)
    pdf.rect(x, y, w, danger_h, "F")
    pdf.set_font("Helvetica", "B", 14)
    pdf.set_text_color(255, 255, 255)
    pdf.set_xy(x, y + 1)
    pdf.cell(w, 6, "DANGER", align="C")
    pdf.set_font("Helvetica", "B", 6)
    pdf.set_xy(x, y + 6)
    pdf.cell(w, 4, "ARC FLASH AND SHOCK HAZARD", align="C")

    # Orange warning stripe
    pdf.set_fill_color(255, 152, 0)
    pdf.rect(x, y + danger_h, w, 2.5, "F")

    # White body
    body_y = y + danger_h + 2.5
    body_h = h - danger_h - 2.5
    pdf.set_fill_color(255, 255, 255)
    pdf.rect(x, body_y, w, body_h, "F")

    # Border
    pdf.set_draw_color(0, 0, 0)
    pdf.set_line_width(0.4)
    pdf.rect(x, y, w, h)

    # Bus name and project
    pdf.set_text_color(0, 0, 0)
    pdf.set_font("Helvetica", "B", 9)
    pdf.set_xy(x + 3, body_y + 2)
    pdf.cell(w * 0.6, 4, bus_name[:30])
    pdf.set_font("Helvetica", "", 6)
    pdf.set_xy(x + w * 0.6, body_y + 2)
    pdf.cell(w * 0.4 - 3, 4, project_name[:25], align="R")

    # Data fields
    energy = f"{r.get('incident_energy_cal', 0):.2f}" if r.get("incident_energy_cal") is not None else "—"
    afb = f"{r.get('arc_flash_boundary_mm', 0) / 1000:.2f}" if r.get("arc_flash_boundary_mm") else "—"
    iarc = f"{r.get('arcing_current_ka', 0):.2f}" if r.get("arcing_current_ka") else "—"
    ibf = f"{r.get('bolted_fault_ka', 0):.2f}" if r.get("bolted_fault_ka") else "—"
    wd = r.get("working_distance_mm", "—")
    vkv = r.get("voltage_kv", "—")

    # [AF6] NFPA 70E §130.5(H): incident energy WITH its working distance,
    # or the PPE category — not both. The label gives the energy at the
    # working distance and the minimum arc rating of clothing.
    e_val = r.get("incident_energy_cal")
    fields = [
        ("Nominal Voltage:", f"{vkv} kV"),
        ("Arc Flash Boundary:", f"{afb} m"),
        ("Incident Energy:", f"{energy} cal/cm² at {wd} mm"),
        ("Min. Arc Rating:", min_arc_rating_text(e_val) if e_val is not None else "—"),
        ("Arcing Current:", f"{iarc} kA"),
        ("Bolted Fault Current:", f"{ibf} kA"),
    ]

    ly = body_y + 9
    line_h = 5
    for label, value in fields:
        pdf.set_font("Helvetica", "B", 7.5)
        pdf.set_xy(x + 3, ly)
        pdf.cell(38, line_h, label)
        pdf.set_font("Helvetica", "", 7.5)
        pdf.cell(w - 44, line_h, str(value))
        ly += line_h

    # Footer
    pdf.set_font("Helvetica", "I", 5.5)
    pdf.set_text_color(100, 100, 100)
    pdf.set_xy(x + 3, y + h - 5)
    pdf.cell(w * 0.5, 3, f"NFPA 70E / {r.get('method', 'IEEE 1584-2002')}")
    pdf.set_xy(x + w * 0.5, y + h - 5)
    pdf.cell(w * 0.5 - 3, 3, date.today().isoformat(), align="R")
    pdf.set_text_color(0, 0, 0)
