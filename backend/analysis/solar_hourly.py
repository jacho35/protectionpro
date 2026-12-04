"""Hourly PV energy model on a PVGIS typical year (8760 h): Perez transposition, angle-of-incidence loss,
cell-temperature derate, inverter efficiency curve with AC clipping, and year-by-year degradation.

Why it exists: the monthly Klein-day model in solar_pv.py is screening grade (about +-12 % annual against PVGIS on the
bundled table). This model reads the hourly irradiance (GHI, beam normal, diffuse) and air temperature the PVGIS lookup
caches, so clipping, incidence angle and sky-diffuse anisotropy are modelled instead of lumped.

Chain per hour (all numpy-vectorised):
  1. sun position from the time stamp (Spencer declination and equation of time, solar time from longitude)
  2. plane-of-array irradiance: beam = DNI cos(theta); sky diffuse = Perez (1990, all-sites composite) or isotropic;
     ground-reflected = GHI * albedo * (1 - cos beta) / 2. Beam is zeroed when the sun is behind a horizon block.
  3. angle-of-incidence loss, ASHRAE b0 = 0.05 on the beam, and on diffuse / ground at the equivalent incidence angles of
     Brandemuehl & Beckman (sky 59.7 - 0.1388 beta + 0.001497 beta^2, ground 90 - 0.5788 beta + 0.002693 beta^2)
  4. cell temperature = air + (NOCT - 20) / 800 * G_poa; power = kWp * G_eff / 1000 * (1 + gamma (Tc - 25))
  5. DC-side losses (soiling, mismatch, DC wiring) -> inverter: Ploss = Prated (a + b x + c x^2), x = Pdc / Prated, with c
     set so the European-weighted efficiency equals the inverter's stated efficiency, then clipped at the AC rating
     -> AC-side losses (AC wiring, availability)
Not modelled: spectral and low-light losses, snow, wind cooling, per-string / substring shading (WP4).
Year-by-year: first-year LID then an annual rate; `annual_kwh` stays the as-new typical year so it can be compared with
PVGIS, the `lifetime` table carries the degradation.
"""
import math

import numpy as np

from .pv_data import DEFAULT_LOSSES

RAD = math.pi / 180.0
GSC = 1367.0
ALBEDO = 0.2
AOI_B0 = 0.05
SOILING_DC = ("soiling", "mismatch", "dc_wiring")
AC_SIDE = ("ac_wiring", "availability")
MONTH_START = np.cumsum([0] + [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31])[:12]
EURO_W = [(0.05, 0.03), (0.10, 0.06), (0.20, 0.13), (0.30, 0.10), (0.50, 0.48), (1.00, 0.20)]
A_LOSS = 0.002   # standby / no-load loss, fraction of rated DC power
B_LOSS = 0.002   # linear loss term

# Perez 1990 all-sites composite coefficients, per clearness bin: F11 F12 F13 F21 F22 F23
_PEREZ_EDGES = np.array([1.0, 1.065, 1.23, 1.5, 1.95, 2.8, 4.5, 6.2])
_PEREZ = np.array([
    [-0.0083117, 0.5877285, -0.0620636, -0.0596012, 0.0721249, -0.0220216],
    [0.1299457, 0.6825954, -0.1513752, -0.0189325, 0.0659650, -0.0288748],
    [0.3296958, 0.4868735, -0.2210958, 0.0554140, -0.0639588, -0.0260542],
    [0.5682053, 0.1874525, -0.2951290, 0.1088631, -0.1519229, -0.0139754],
    [0.8730280, -0.3920403, -0.3616149, 0.2255647, -0.4620442, 0.0012448],
    [1.1326077, -1.2367284, -0.4118494, 0.2877813, -0.8230357, 0.0558651],
    [1.0601591, -1.5999137, -0.3589221, 0.2642124, -1.1272340, 0.1310694],
    [0.6777470, -0.3272588, -0.2504286, 0.1561313, -1.3765031, 0.2506212]])


def _sun(tmy, with_solar_time=False):
    """Per hour: sun elevation (rad), azimuth from north (rad), month index, extraterrestrial normal W/m2
    (and, with_solar_time, the solar time in hours as a fifth value)."""
    ts = tmy["time"]
    mon = np.array([int(t[4:6]) for t in ts])
    day = np.array([int(t[6:8]) for t in ts])
    hh = np.array([int(t[9:11]) + int(t[11:13]) / 60.0 for t in ts])
    n = MONTH_START[mon - 1] + day                      # day of year, non-leap
    b = 2 * math.pi * (n - 1) / 365.0
    dec = (0.006918 - 0.399912 * np.cos(b) + 0.070257 * np.sin(b) - 0.006758 * np.cos(2 * b)
           + 0.000907 * np.sin(2 * b) - 0.002697 * np.cos(3 * b) + 0.00148 * np.sin(3 * b))
    eot = 229.18 * (0.000075 + 0.001868 * np.cos(b) - 0.032077 * np.sin(b) - 0.014615 * np.cos(2 * b)
                    - 0.04089 * np.sin(2 * b))          # minutes
    st = hh + float(tmy.get("time_offset_h", 0.0)) + tmy["lon"] / 15.0 + eot / 60.0
    w = (st - 12.0) * 15.0 * RAD
    phi = tmy["lat"] * RAD
    sin_el = np.sin(phi) * np.sin(dec) + np.cos(phi) * np.cos(dec) * np.cos(w)
    el = np.arcsin(np.clip(sin_el, -1, 1))
    east = -np.cos(dec) * np.sin(w)
    north = np.sin(dec) * np.cos(phi) - np.cos(dec) * np.sin(phi) * np.cos(w)
    az = np.arctan2(east, north) % (2 * math.pi)
    i0n = GSC * (1 + 0.033 * np.cos(2 * math.pi * n / 365.0))
    if with_solar_time:
        return el, az, mon - 1, i0n, st
    return el, az, mon - 1, i0n


def _aoi_factor(cos_i):
    """ASHRAE incidence-angle modifier, 1 at normal incidence, 0 at or past grazing."""
    c = np.clip(cos_i, 1e-3, 1.0)
    return np.where(cos_i <= 0, 0.0, np.clip(1 - AOI_B0 * (1.0 / c - 1), 0, 1))


def _iam_table(cos_i, table):
    """Incidence-angle modifier from a manufacturer's table [[angle deg, factor], ...] (linear between points), 0 at or past grazing."""
    xs = np.array([float(a) for a, _ in table])
    ys = np.array([float(f) for _, f in table])
    ang = np.degrees(np.arccos(np.clip(cos_i, -1.0, 1.0)))
    return np.where(cos_i <= 0, 0.0, np.clip(np.interp(ang, xs, ys), 0.0, 1.0))


def tracker_angles(el, az, axis_az_deg=0.0, max_deg=55.0, backtrack=True, gcr=0.35):
    """A single-axis tracker on a horizontal axis, hour by hour.

    `el`, `az`: sun elevation and azimuth from north (rad, arrays). The axis runs along `axis_az_deg` (0 = north-south);
    rotation is measured from horizontal, positive toward the side at axis_az + 90 (east for a north-south axis).
    True tracking turns the module normal into the plane that holds the axis and the sun:
    theta_T = atan2(s . p, s_z), p the horizontal unit vector across the axis. Backtracking (Marion & Dobos 2013, NREL/TP-6A20-58891)
    turns the row back when cos(theta_T) < GCR, by acos(cos(theta_T) / GCR), so no row shades the next. The angle is then held
    within +-max_deg, and the rows are flat while the sun is down.

    Returns (rotation_deg, surface_tilt_deg, surface_azimuth_deg, shade): `shade` = the share of each row's width in the shadow
    of the row beside it, 1 - cos(theta_T) / (GCR cos(theta_T - theta)) clipped to 0..1 (0 whenever backtracking can avoid it)."""
    el = np.asarray(el, float)
    az = np.asarray(az, float)
    ga = float(axis_az_deg) * RAD
    sx, sy, sz = np.cos(el) * np.sin(az), np.cos(el) * np.cos(az), np.sin(el)
    sp = sx * math.cos(ga) - sy * math.sin(ga)
    up = sz > 0
    th_t = np.arctan2(sp, np.where(up, sz, 1.0))
    th = th_t.copy()
    g = max(1e-3, float(gcr))
    if backtrack:
        c = np.abs(np.cos(th_t)) / g
        th = th_t - np.sign(th_t) * np.where(c < 1.0, np.arccos(np.clip(c, -1.0, 1.0)), 0.0)
    lim = max(0.0, float(max_deg)) * RAD
    th = np.where(up, np.clip(th, -lim, lim), 0.0)
    den = g * np.cos(th_t - th)
    with np.errstate(divide="ignore", invalid="ignore"):
        shade = np.where(den > 1e-6, 1.0 - np.cos(th_t) / den, 1.0)
    shade = np.where(up, np.clip(shade, 0.0, 1.0), 0.0)
    tilt = np.abs(th) / RAD
    saz = np.where(th >= 0, float(axis_az_deg) + 90.0, float(axis_az_deg) - 90.0) % 360.0
    return th / RAD, tilt, saz, shade


def rear_irradiance(ghi, dhi, beam_h, el, az, tilt, azimuth_n, gcr, clearance_m, width_m, albedo):
    """Irradiance on the back of a row of bifacial modules (W/m2), an infinite-row two-dimensional view-factor model.

    The ground between and under the rows sees the sky past the rows, ground sky view 1 - GCR (1 + cos beta) / 2, and the
    beam except on the strip the rows shade, a share GCR |cos beta + sin beta cos(sun az - surface az) / tan(el)| of the ground.
    It reflects albedo x that. The back of the module sees the ground with view factor (1 + cos beta) / 2 and the sky with
    (1 - cos beta) / 2 (less the rows in front, x (1 - GCR)). A low row sees mostly its own shadow, so the ground term is
    weighted by 1 - 0.5 exp(-2.5 H), H = height of the module centre over the row width. Screening grade: the result is a rear
    gain to within a few points of a full view-factor model at usual heights (0.5-2.5 m)."""
    beta = np.asarray(tilt, float) * RAD
    gam = np.asarray(azimuth_n, float) * RAD
    g = min(0.95, max(0.05, float(gcr)))
    tan_el = np.tan(np.clip(el, 0.02, None))
    shadow = np.clip(g * np.abs(np.cos(beta) + np.sin(beta) * np.cos(az - gam) / tan_el), 0.0, 1.0)
    vf_gs = 1.0 - g * (1.0 + np.cos(beta)) / 2.0
    e_ground = albedo * (dhi * vf_gs + beam_h * (1.0 - shadow))
    w = max(0.3, float(width_m))
    hh = (max(0.0, float(clearance_m)) + 0.5 * w * np.sin(beta)) / w
    k_h = 1.0 - 0.5 * np.exp(-2.5 * hh)
    rear = e_ground * (1.0 + np.cos(beta)) / 2.0 * k_h + dhi * (1.0 - np.cos(beta)) / 2.0 * (1.0 - g)
    return np.where(el > 0, np.maximum(rear, 0.0), 0.0)


def plane_of_array(tmy, tilt, azimuth_n, transposition="perez", horizon=None, albedo=None):
    """Hourly POA components (W/m2): beam, sky diffuse, ground, plus cos(incidence) and hours the horizon blocked.
    `tilt` / `azimuth_n` may be one value or one per hour (a tracker)."""
    el, az, mon, i0n = _sun(tmy)
    ghi = np.asarray(tmy["ghi_w_m2"], float)
    dni = np.asarray(tmy["dni_w_m2"], float)
    dhi = np.asarray(tmy["dhi_w_m2"], float)
    alb = ALBEDO if albedo is None else float(albedo)
    beta = np.asarray(tilt, float) * RAD
    gam = np.asarray(azimuth_n, float) * RAD
    zen = math.pi / 2 - el
    cos_z = np.sin(el)
    cos_i = np.sin(el) * np.cos(beta) + np.cos(el) * np.sin(beta) * np.cos(az - gam)
    up = el > 0.0
    beam_n = np.where(up, dni, 0.0)
    if horizon:
        blocked = np.zeros(len(el), bool)
        for a0, a1, e in horizon:
            a0r, a1r = a0 * RAD, a1 * RAD
            inside = (az >= a0r) & (az <= a1r) if a0r <= a1r else (az >= a0r) | (az <= a1r)
            blocked |= inside & (el < e * RAD)
        beam_n = np.where(blocked, 0.0, beam_n)
    beam = beam_n * np.maximum(cos_i, 0.0)
    ground = ghi * alb * (1 - np.cos(beta)) / 2.0
    if transposition == "isotropic":
        sky = dhi * (1 + np.cos(beta)) / 2.0
    else:
        with np.errstate(divide="ignore", invalid="ignore"):
            kz = 1.041 * zen ** 3
            eps = np.where(dhi > 0, ((dhi + dni) / dhi + kz) / (1 + kz), 1.0)
            am = 1.0 / (np.cos(zen) + 0.50572 * (96.07995 - np.degrees(zen)) ** -1.6364)   # Kasten & Young 1989
            delta = np.where(dhi > 0, dhi * am / i0n, 0.0)
        k = np.searchsorted(_PEREZ_EDGES, eps, side="right") - 1
        k = np.clip(k, 0, 7)
        f = _PEREZ[k]
        f1 = np.maximum(0.0, f[:, 0] + f[:, 1] * delta + f[:, 2] * zen)
        f2 = f[:, 3] + f[:, 4] * delta + f[:, 5] * zen
        a = np.maximum(0.0, cos_i)
        b = np.maximum(math.cos(85 * RAD), cos_z)
        sky = dhi * ((1 - f1) * (1 + np.cos(beta)) / 2.0 + f1 * a / b + f2 * np.sin(beta))
        sky = np.maximum(sky, 0.0)
    sky = np.where(up, sky, 0.0)
    ground = np.where(up, ground, 0.0)
    return {"beam": beam, "sky": sky, "ground": ground, "cos_i": cos_i, "mon": mon,
            "poa": beam + sky + ground, "ghi": ghi, "dhi": np.where(up, dhi, 0.0), "beam_h": beam_n * np.maximum(cos_z, 0.0),
            "el": el, "az": az}


def _eff_curve_c(eff):
    """Quadratic coefficient c of the inverter loss so the Euro-weighted efficiency equals eff (fraction)."""
    s1 = sum(w / x for x, w in EURO_W)
    s3 = sum(w * x for x, w in EURO_W)
    return max(0.0, (1 - eff - A_LOSS * s1 - B_LOSS) / s3)


def inverter_ac(pdc_kw, ac_kw, eff_pct, curve=None):
    """AC output (kW) per hour for DC input `pdc_kw` into an inverter rated `ac_kw` with stated efficiency; plus the kWh clipped.

    `curve` = the manufacturer's efficiency curve [[DC load relative to the nominal DC input, efficiency], ...] (from an imported .OND): the
    efficiency is read from it at each hour's load (the nominal DC input is the AC rating over the curve's efficiency at 1.0; below the
    first point nothing is delivered), instead of the generic curve fitted to the Euro efficiency."""
    if curve:
        xs = np.array([float(a) for a, _ in curve])
        es = np.array([float(b) for _, b in curve])
        prated = ac_kw / max(0.5, float(np.interp(1.0, xs, es)))
        x = pdc_kw / prated
        pac = np.where(pdc_kw > 0, pdc_kw * np.interp(x, xs, es, left=0.0), 0.0)
        return np.minimum(pac, ac_kw), float(np.sum(np.maximum(pac - ac_kw, 0.0)))
    eff = eff_pct / 100.0
    prated = ac_kw / eff
    x = pdc_kw / prated
    c = _eff_curve_c(eff)
    loss = prated * (A_LOSS + B_LOSS * x + c * x * x)
    pac = np.where(pdc_kw > 0, pdc_kw - loss, 0.0)
    pac = np.maximum(pac, 0.0)
    unclipped = pac
    return np.minimum(unclipped, ac_kw), float(np.sum(np.maximum(unclipped - ac_kw, 0.0)))


def mount_of(m):
    """A mount description with its defaults filled in: {type fixed | tracker, gcr, axis_azimuth_deg, max_angle_deg, backtrack,
    albedo, bifaciality (0 = monofacial), clearance_m, width_m}. None stays None (a roof: fixed, albedo 0.2, monofacial)."""
    if not m:
        return None
    t = m.get("type") or "fixed"
    if t not in ("fixed", "tracker"):
        raise ValueError("mount type must be fixed or tracker")
    out = {"type": t, "gcr": float(m.get("gcr") or 0.4), "axis_azimuth_deg": float(m.get("axis_azimuth_deg") or 0.0),
           "max_angle_deg": float(m["max_angle_deg"]) if m.get("max_angle_deg") is not None else 55.0,
           "backtrack": m.get("backtrack", True) is not False, "albedo": float(m["albedo"]) if m.get("albedo") is not None else ALBEDO,
           "bifaciality": float(m.get("bifaciality") or 0.0), "clearance_m": float(m.get("clearance_m") or 0.6),
           "width_m": float(m.get("width_m") or 2.3)}
    if not 0.05 <= out["gcr"] <= 0.95:
        raise ValueError("Ground cover ratio must be between 0.05 and 0.95")
    if not 0 <= out["albedo"] <= 1 or not 0 <= out["bifaciality"] <= 1:
        raise ValueError("Albedo and bifaciality must be between 0 and 1")
    return out


REAR_SHADING = 0.05     # racking, torque tube and junction boxes behind a bifacial module (share of the rear irradiance lost)


def hourly_yield(tmy, kwp, tilt, azimuth_n, module, losses=None, inverter_eff_pct=None, horizon=None, ac_kw=None,
                 transposition="perez", lid_pct=None, degradation_pct=None, beam_factor=None, eff_curve=None, mount=None):
    """Monthly and annual AC energy for kwp at one orientation from the hourly year. Same result shape as
    solar_pv.energy_yield, plus clipping and the lifetime table. `beam_factor` (8760 values, 0..1) scales the beam
    component hour by hour: the share of the beam NOT blocked by 3D shading (diffuse and ground stay).
    `mount` (see mount_of): a single-axis tracker turns the plane hour by hour (tilt / azimuth are then ignored) and its
    rows shade each other by the share `tracker_angles` returns when backtracking is off or held at the limit; a bifacial
    module adds the rear irradiance x bifaciality x (1 - REAR_SHADING); `albedo` sets the ground reflection."""
    loss = dict(DEFAULT_LOSSES)
    loss.update(losses or {})
    gamma = module.get("k_pmax_pct", -0.35) / 100.0
    noct = module.get("noct_c", 44)
    mt = mount_of(mount)
    row_shade = None
    if mt and mt["type"] == "tracker":
        el, az, _, _ = _sun(tmy)
        _, tilt, azimuth_n, row_shade = tracker_angles(el, az, mt["axis_azimuth_deg"], mt["max_angle_deg"], mt["backtrack"], mt["gcr"])
    p = plane_of_array(tmy, tilt, azimuth_n, transposition, horizon, mt["albedo"] if mt else None)
    beam0 = float(p["beam"].sum())
    if row_shade is not None:
        p["beam"] = p["beam"] * (1.0 - row_shade)
    beam_rs = float(p["beam"].sum())
    if beam_factor is not None:
        p["beam"] = p["beam"] * np.asarray(beam_factor, float)
    p["poa"] = p["beam"] + p["sky"] + p["ground"]
    cos_i = p["cos_i"]
    iam = module.get("iam_profile")                       # the manufacturer's table (an imported .PAN), else ASHRAE b0 = 0.05
    aoi = (lambda c: _iam_table(c, iam)) if iam else _aoi_factor
    f_beam = aoi(cos_i)
    tl = np.asarray(tilt, float)
    th_sky = (59.7 - 0.1388 * tl + 0.001497 * tl ** 2) * RAD
    th_gnd = (90.0 - 0.5788 * tl + 0.002693 * tl ** 2) * RAD
    f_sky = aoi(np.cos(th_sky))
    f_gnd = aoi(np.cos(th_gnd))
    g_front = p["beam"] * f_beam + p["sky"] * f_sky + p["ground"] * f_gnd
    g_eff = g_front
    rear_eff = None
    if mt and mt["bifaciality"] > 0:
        rear = rear_irradiance(p["ghi"], p["dhi"], p["beam_h"], p["el"], p["az"], tilt, azimuth_n, mt["gcr"], mt["clearance_m"],
                               mt["width_m"], mt["albedo"])
        rear_eff = rear * mt["bifaciality"] * (1.0 - REAR_SHADING)
        g_eff = g_front + rear_eff
    tair = np.asarray(tmy["t2m_c"], float)
    tcell = tair + (noct - 20.0) / 800.0 * (p["poa"] + (rear_eff if rear_eff is not None else 0.0))
    pdc = kwp * g_eff / 1000.0 * (1 + gamma * (tcell - 25.0))
    pdc = np.where(g_eff > 0, pdc, 0.0)
    dc_f = 1.0
    for k in SOILING_DC:
        dc_f *= 1 - loss[k]
    ac_f = 1.0
    for k in AC_SIDE:
        ac_f *= 1 - loss[k]
    pdc = pdc * dc_f
    clip_kwh = 0.0
    if ac_kw and inverter_eff_pct:
        pac, clip_kwh = inverter_ac(pdc, ac_kw, inverter_eff_pct, eff_curve)
        pac = pac * ac_f
        clip_kwh *= ac_f
    else:
        eff = (inverter_eff_pct / 100.0) if inverter_eff_pct else (1 - loss["inverter"])
        pac = pdc * eff * ac_f
    months, annual, poa_y, ghi_y = [], 0.0, 0.0, 0.0
    mon = p["mon"]
    for m in range(12):
        sel = mon == m
        e = float(pac[sel].sum())
        poa_m = float(p["poa"][sel].sum()) / 1000.0
        ghi_m = float(p["ghi"][sel].sum()) / 1000.0
        months.append({"month": m + 1, "ghi_kwh_m2": round(ghi_m, 1), "poa_kwh_m2": round(poa_m, 1),
                       "pr": round(e / (kwp * poa_m), 4) if kwp > 0 and poa_m > 0 else 0.0, "kwh": round(e, 1)})
        annual += e
        poa_y += poa_m
        ghi_y += ghi_m
    lid = 1.0 if lid_pct is None else lid_pct
    deg = 0.4 if degradation_pct is None else degradation_pct
    years = [{"year": y, "kwh": round(annual * (1 - lid / 100.0) * (1 - deg / 100.0) ** (y - 1), 0)} for y in range(1, 26)]
    return {"months": months, "annual_kwh": round(annual, 0),
            "specific_yield_kwh_kwp": round(annual / kwp, 0) if kwp > 0 else 0.0,
            "ghi_kwh_m2_year": round(ghi_y, 0), "poa_kwh_m2_year": round(poa_y, 0),
            "performance_ratio": round(annual / (kwp * poa_y), 3) if kwp > 0 and poa_y > 0 else 0.0,
            "clipping_kwh": round(clip_kwh, 0),
            "clipping_loss_pct": round(100.0 * clip_kwh / (annual + clip_kwh), 2) if annual + clip_kwh > 0 else 0.0,
            "lifetime": years, "lid_pct": lid, "degradation_pct_yr": deg, "model": f"hourly, {transposition} sky",
            **_mount_figures(mt, g_front, rear_eff, beam0, beam_rs, row_shade)}


def _mount_figures(mt, g_front, rear_eff, beam0, beam_rs, row_shade):
    """What a ground mount adds to the result: the rear-side gain and the trackers' row-to-row beam loss, in %."""
    if not mt:
        return {}
    out = {"mount": mt["type"]}
    if rear_eff is not None:
        f = float(np.sum(g_front))
        out["bifacial_gain_pct"] = round(100.0 * float(np.sum(rear_eff)) / f, 2) if f > 0 else 0.0
    if row_shade is not None:
        out["row_shading_loss_pct"] = round(100.0 * (1.0 - beam_rs / beam0), 2) if beam0 > 0 else 0.0
    return out


# ---------------------------------------------------------------- annual 3D shading
SHADE_HOURS = range(5, 20)          # solar hours sampled each day
MID_DAY = [15, 46, 74, 105, 135, 166, 196, 227, 258, 288, 319, 349]   # mid-month day of year


def sun_samples(lat):
    """Sun positions the 3D scene is asked about: the middle day of each month at every whole solar hour with the sun
    above 1 degree. [{month 1-12, hour, azimuth_deg (from north), elevation_deg}], always the same order for a latitude."""
    out = []
    phi = lat * RAD
    for m, n in enumerate(MID_DAY, start=1):
        b = 2 * math.pi * (n - 1) / 365.0
        dec = (0.006918 - 0.399912 * math.cos(b) + 0.070257 * math.sin(b) - 0.006758 * math.cos(2 * b)
               + 0.000907 * math.sin(2 * b) - 0.002697 * math.cos(3 * b) + 0.00148 * math.sin(3 * b))
        for h in SHADE_HOURS:
            w = (h - 12.0) * 15.0 * RAD
            sin_el = math.sin(phi) * math.sin(dec) + math.cos(phi) * math.cos(dec) * math.cos(w)
            el = math.degrees(math.asin(max(-1.0, min(1.0, sin_el))))
            if el <= 1.0:
                continue
            east = -math.cos(dec) * math.sin(w)
            north = math.sin(dec) * math.cos(phi) - math.cos(dec) * math.sin(phi) * math.cos(w)
            out.append({"month": m, "hour": h, "azimuth_deg": round(math.degrees(math.atan2(east, north)) % 360.0, 3),
                        "elevation_deg": round(el, 3)})
    return out


def hour_index(tmy):
    """(month index, sampled solar hour, sun-up mask) per TMY hour, computed once per site."""
    el, _, mon, _, st = _sun(tmy, True)
    hour = np.clip(np.rint(st), min(SHADE_HOURS), max(SHADE_HOURS)).astype(int)
    return mon, hour, el > 0


def shaded_fraction_by_hour(idx, samples, frac):
    """Per TMY hour, the share of a string's modules in shade, `frac` being that share at each sample. Hours between
    samples take the nearest sampled solar hour of the same month; a month with no sample is unshaded."""
    mon, hour, up = idx
    tab = np.zeros((12, 24))
    have = np.zeros((12, 24), bool)
    for f, smp in zip(frac, samples):
        tab[smp["month"] - 1, smp["hour"]] = f
        have[smp["month"] - 1, smp["hour"]] = True
    for m in range(12):
        hs = np.nonzero(have[m])[0]
        if not len(hs):
            continue
        for h in range(24):
            if not have[m, h]:
                tab[m, h] = tab[m, hs[np.argmin(np.abs(hs - h))]]
    return np.where(up, tab[mon, hour], 0.0)
