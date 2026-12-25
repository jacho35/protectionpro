"""Staircase lighting — the light on the treads and landings of a straight, half-landing or three-flight stair.

A stair room is one floor's part of a stairwell. The well is built as it stands:
every step a solid block, the landings slabs, and the flights of the storey
below, this storey and the storey above, with the fittings drawn on each of
those floors. Direct light, shadows and interreflection then come from the room
engine (room_lighting.py): steps and slabs are its boxes, so a flight overhead
shades the flight under it and light passes through the open well between them.

Reported for the storey that starts on this floor (its landing, the flight or
flights up, the half landing; on the top floor its landing only):
  • Ēm, Emin and U₀ on the walking surfaces: every tread and landing is divided
    into its own cells (`cells`, the means are by area), full width (no wall zone);
    `grid` is a picture of those cells for the plan, not a second calculation;
  • SANS 10400-T:2024 4.30.1 — mean on a plane 100 mm above them, ≥ 50 lx (when
    the project's standard is SANS);
  • emergency light along the middle of the flights and landings: direct light
    only, shadows included, ≥ 1 lx and Emax / Emin ≤ 40 (EN 1838 4.2, SANS
    10114-2 5.2, SANS 10400-T 4.30.12). Horizontal illuminance on the surface.
UGR is not calculated (its observer positions are for level rooms).

Local frame: u along the first flight going up, v to its left; the outline's
extent along u and v is the well. Half landing: the first flight runs along one
side, the second comes back along the other, `turn` says which way one turns
going up. A storey has `risers` risers; a half-landing stair splits them in two
(the first flight takes the odd one). Three flights: up one side, a quarter
landing, `mid` risers across the far end, a second quarter landing, back along
the other side, round an open well; the outer flights share the other risers
(the first takes the odd one) and 0 = `mid` worked out from the well. Balustrades and handrails are not modelled.

Request (a room of /room-lighting with `stair`): { type:'half'|'straight'|'three', mid,
turn:'left'|'right', dir (deg CCW from +x, up the first flight), risers, going,
width, start (depth of the floor landing), waist, slab, standard, levels:[{ z,
up (height to the next floor, 0 = top), ceilH, here, luminaires:[…as a room…],
emerg:[… + emergPct] }] }. `levels` holds the floors next to this one.
"""

from __future__ import annotations

import math

import numpy as np

from . import room_lighting as RL
from .room_lighting import _f

FIRE_H = 0.1            # m above the tread, SANS 10400-T 4.30.1
FIRE_LX = 50.0
EMERG_LX = 1.0
EMERG_RATIO = 40.0
_EPS = 1e-6


class Stair:
    """The shape of one stairwell in its local frame."""

    def __init__(self, s: dict, P: np.ndarray, name: str):
        self.type = s.get("type") if s.get("type") in ("straight", "three") else "half"
        self.dir = _f(s.get("dir"), 0.0)
        a = math.radians(self.dir)
        self.cu, self.su = math.cos(a), math.sin(a)
        Q = self._turned(P)
        self.o = Q.min(axis=0)
        self.Lu, self.Lv = (Q.max(axis=0) - self.o)
        self.P = Q - self.o
        self.n = int(min(max(round(_f(s.get("risers"), 18)), 2), 60))
        self.g = min(max(_f(s.get("going"), 0.28), 0.1), 1.0)
        self.left = s.get("turn") != "right"
        self.waist = min(max(_f(s.get("waist"), 0.15), 0.02), 0.5)
        self.slab = min(max(_f(s.get("slab"), 0.2), 0.02), 0.6)
        two, three = self.type != "straight", self.type == "three"        # two: a flight up each side
        w = _f(s.get("width"), 0.0)
        self.nm = 0                                       # risers of the flight across the end
        if three:
            self.nm, w = self._across(int(round(_f(s.get("mid"), 0.0))), w, name)
        self.n1 = int(math.ceil((self.n - self.nm) / 2)) if two else self.n
        self.n2 = self.n - self.nm - self.n1              # the flight that comes back
        wmax = self.Lv / 2.0 if two else self.Lv
        self.w = w if w > 0 else (wmax - 0.05 if two else wmax)
        if self.w > wmax + 0.02:
            raise ValueError(f"{name}: a flight of {self.w:.2f} m does not fit, the stairwell is {self.Lv:.2f} m wide")
        self.w = min(self.w, wmax)
        run = (self.n1 - 1) * self.g
        st = _f(s.get("start"), 0.0)
        far = self.Lu - run - self.w                      # three flights: the one across is as wide as the others, if the floor landing allows it
        self.start = st if st > 0 else far if three and far >= self.w else (self.Lu - run) / 2.0
        self.end = self.start + run                       # where the first flight meets its upper landing
        if self.start < 0.3 or self.Lu - self.end < 0.3:
            raise ValueError(f"{name}: {self.n1 - 1} goings of {self.g * 1000:.0f} mm are {run:.2f} m long, "
                             f"too long with the landings for a stairwell of {self.Lu:.2f} m")
        self.back = self.end - (self.n2 - 1) * self.g if two else self.start   # where the last flight arrives
        # v ranges of the flights
        if not two:
            m = (self.Lv - self.w) / 2.0
            self.va, self.vb = (m, m + self.w), None
        elif self.left:
            self.va, self.vb = (0.0, self.w), (self.Lv - self.w, self.Lv)
        else:
            self.va, self.vb = (self.Lv - self.w, self.Lv), (0.0, self.w)
        self.q = (self.Lv - (self.nm - 1) * self.g) / 2.0 if three else 0.0     # length of a quarter landing across the end

    def _across(self, mid, w, name):
        """Risers of the flight across the end and the width of the side flights."""
        if self.n < 6:
            raise ValueError(f"{name}: a three-flight stair needs at least 6 risers")
        most = self.n - 4                                 # two risers at least in each side flight
        if mid <= 0 and w > 0:
            mid = min(int(math.floor((self.Lv - 2 * w) / self.g + 1e-6)) + 1, most)
        elif mid <= 0:
            mid = min(max(int(round(self.n / 3)), 2), most)
            while mid > 2 and (self.Lv - (mid - 1) * self.g) / 2.0 < 0.9:
                mid -= 1
        mid = min(max(mid, 2), most)
        room = (self.Lv - (mid - 1) * self.g) / 2.0
        if (w if w > 0 else 0.3) > room + 1e-6:
            raise ValueError(f"{name}: two side flights and {mid - 1} goings of {self.g * 1000:.0f} mm across do not fit, the stairwell is {self.Lv:.2f} m wide")
        return mid, (w if w > 0 else room)

    def _turned(self, P):
        P = np.asarray(P, float)
        return np.stack([P[..., 0] * self.cu + P[..., 1] * self.su, -P[..., 0] * self.su + P[..., 1] * self.cu], axis=-1)

    def local(self, x, y):
        q = self._turned(np.stack([np.asarray(x, float), np.asarray(y, float)], axis=-1)) - self.o
        return q[..., 0], q[..., 1]

    # ── walking surfaces ──
    def steps(self, up):
        """Treads of a storey `up` high: (u0, u1, v0, v1, top above the floor, the way it climbs (du, dv), riser number)."""
        r, out = up / self.n, []
        for k in range(1, self.n1):
            out.append((self.start + (k - 1) * self.g, self.start + k * self.g, *self.va, k * r, (1, 0), k))
        for k in range(1, self.nm):
            a, b = self.q + (k - 1) * self.g, self.q + k * self.g
            out.append((self.end, self.Lu, *((a, b) if self.left else (self.Lv - b, self.Lv - a)), (self.n1 + k) * r, (0, 1 if self.left else -1), self.n1 + k))
        for k in range(1, self.n2):
            j = self.n1 + self.nm + k
            out.append((self.end - k * self.g, self.end - (k - 1) * self.g, *self.vb, j * r, (-1, 0), j))
        return out

    def landings(self, arrive):
        """Rectangles of a floor's own landing. `arrive`: a flight comes up to this floor."""
        L = [(0.0, self.start, 0.0, self.Lv)]
        if self.type == "straight":
            L.append((self.end, self.Lu, 0.0, self.Lv))
        elif arrive and self.back > self.start + _EPS:
            L.append((self.start, self.back, *self.vb))
        return L

    def mids(self, up):
        """The landings between floors: (u0, u1, v0, v1, top above the floor, riser number)."""
        r = up / self.n
        if self.type == "half":
            return [(self.end, self.Lu, 0.0, self.Lv, self.n1 * r, self.n1)]
        if self.type != "three":
            return []
        lo, hi = (0.0, self.q), (self.Lv - self.q, self.Lv)
        k = self.n1 + self.nm
        return [(self.end, self.Lu, *(lo if self.left else hi), self.n1 * r, self.n1), (self.end, self.Lu, *(hi if self.left else lo), k * r, k)]

    def part_name(self, k):
        if k == 0:
            return "Landing"
        if self.type == "half" and k == self.n1:
            return "Half landing"
        if self.type == "three" and k in (self.n1, self.n1 + self.nm):
            return "First quarter landing" if k == self.n1 else "Second quarter landing"
        return f"Tread {k}"

    def walk(self, u, v, up, arrive):
        """Height of the walking surface above the floor (nan = open well) and its part: 0 the floor landing,
        else the number of the riser that leads to the tread or landing."""
        z = np.full(np.shape(u), np.nan)
        part = np.zeros(np.shape(u), int)
        for a, b, c, d in self.landings(arrive):
            m = (u >= a - _EPS) & (u <= b + _EPS) & (v >= c - _EPS) & (v <= d + _EPS)
            z[m] = 0.0
        if up > 0:
            for a, b, c, d, t, _, k in self.steps(up):
                m = (u >= a) & (u < b) & (v >= c - _EPS) & (v <= d + _EPS)
                z[m], part[m] = t, k
            for a, b, c, d, t, k in self.mids(up):
                m = (u >= a) & (u <= b + _EPS) & (v >= c - _EPS) & (v <= d + _EPS)
                z[m], part[m] = t, k
        return z, part

    def cells(self, up, arrive, step):
        """Every tread and landing in equal cells of its own: rows (u0, u1, v0, v1, z above the floor)."""
        rects = [(*q, 0.0) for q in self.landings(arrive)]
        if up > 0:
            rects += [t[:5] for t in self.steps(up) + self.mids(up)]
        out = []
        for a, b, c, d, z in rects:
            nu, nv = max(int(math.ceil((b - a) / step - 1e-6)), 1), max(int(math.ceil((d - c) / step - 1e-6)), 1)
            for i in range(nu):
                for j in range(nv):
                    out.append((a + (b - a) * i / nu, a + (b - a) * (i + 1) / nu, c + (d - c) * j / nv, c + (d - c) * (j + 1) / nv, z))
        return np.array(out)

    def world(self, u, v):
        a, b = np.asarray(u) + self.o[0], np.asarray(v) + self.o[1]
        return a * self.cu - b * self.su, a * self.su + b * self.cu

    def route(self, up):
        """The middle of the way up, [n, 3] (z above the floor), a point at least every 0.25 m."""
        mid = lambda r: (r[0] + r[1]) / 2.0
        if up <= 0:
            pts = [(self.start / 2.0, 0.1 * self.Lv), (self.start / 2.0, 0.9 * self.Lv)]
        elif self.type == "straight":
            pts = [(min(0.3, self.start / 2.0), mid(self.va)), (self.end - _EPS, mid(self.va))]
        else:
            ul, uh = self.start / 2.0, (self.end + self.Lu) / 2.0
            pts = [(ul, mid(self.vb)), (ul, mid(self.va)), (uh, mid(self.va)), (uh, mid(self.vb)), (self.back + 0.02, mid(self.vb))]
        out = []
        for (a, b), (c, d) in zip(pts, pts[1:]):
            m = max(int(math.ceil(math.hypot(c - a, d - b) / (min(self.g / 2.0, 0.25)))), 1)
            out += [(a + (c - a) * i / m, b + (d - b) * i / m) for i in range(m)]
        return np.array(out + [pts[-1]])


def _blocks(st: Stair, levels, zb):
    """The solids of the well as the room engine's boxes, and the rectangles that can be seen."""
    boxes, rects = [], []

    def box(u0, u1, v0, v1, z0, z1):
        z0 = max(z0, 0.0)
        if u1 - u0 > 1e-3 and v1 - v0 > 1e-3 and z1 - z0 > 1e-3:
            boxes.append({"id": len(boxes), "cx": (u0 + u1) / 2, "cy": (v0 + v1) / 2, "w": u1 - u0, "d": v1 - v0, "rot": 0, "z0": z0, "h": z1 - z0})

    def rect(c, n, eu, ev):                              # centre, normal, half extents
        rects.append((np.array(c, float), np.array(n, float), np.array(eu, float), np.array(ev, float)))

    def slab(u0, u1, v0, v1, top):
        t0 = top - st.slab
        box(u0, u1, v0, v1, t0, top)
        cu, cv, hu, hv, cz, hz = (u0 + u1) / 2, (v0 + v1) / 2, (u1 - u0) / 2, (v1 - v0) / 2, (t0 + top) / 2, st.slab / 2
        rect((cu, cv, top), (0, 0, 1), (hu, 0, 0), (0, hv, 0))
        rect((cu, cv, t0), (0, 0, -1), (hu, 0, 0), (0, hv, 0))
        for s in (-1, 1):
            rect((cu + s * hu, cv, cz), (s, 0, 0), (0, hv, 0), (0, 0, hz))
            rect((cu, cv + s * hv, cz), (0, s, 0), (hu, 0, 0), (0, 0, hz))

    for i, L in enumerate(levels):
        z = L["z"] - zb
        if z > 1e-6:                                      # the lowest floor is the floor of the well
            for a, b, c, d in st.landings(True):
                slab(a, b, c, d, z)
        if L["up"] <= 0:
            continue
        r = L["up"] / st.n
        wv = st.waist * math.hypot(r, st.g) / st.g        # the waist measured upright
        for h in st.mids(L["up"]):
            slab(h[0], h[1], h[2], h[3], z + h[4])
        for u0, u1, v0, v1, t, (du, dv), _ in st.steps(L["up"]):
            top, bot = z + t, z + t - r - wv
            box(u0, u1, v0, v1, bot, top)
            cu, cv, hu, hv = (u0 + u1) / 2, (v0 + v1) / 2, (u1 - u0) / 2, (v1 - v0) / 2
            along = hu if du else hv                      # half the going
            side = (0, hv, 0) if du else (hu, 0, 0)       # half the width, as a vector
            at = lambda s, zz: (cu + s * du * along, cv + s * dv * along, zz)
            rect((cu, cv, top), (0, 0, 1), (hu, 0, 0), (0, hv, 0))
            rect(at(-1, top - r / 2), (-du, -dv, 0), side, (0, 0, r / 2))
            if bot > 1e-3:
                rect((cu, cv, bot), (0, 0, -1), (hu, 0, 0), (0, hv, 0))
            lo, hi = max(bot, 0.0), max(bot + r, 0.0)
            if hi - lo > 1e-3:
                rect(at(1, (lo + hi) / 2), (du, dv, 0), side, (0, 0, (hi - lo) / 2))
            for k in (-1, 1):
                c, n, e = ((cu, cv + k * hv), (0, k, 0), (hu, 0, 0)) if du else ((cu + k * hu, cv), (k, 0, 0), (0, hv, 0))
                rect((*c, (lo + top) / 2), n, e, (0, 0, (top - lo) / 2))
    return boxes, rects


def _mesh(room, rects, rho):
    """The faces of the steps and slabs as patches (`_cut` takes away what lies against another block)."""
    def run(cs, add):
        size = max(cs, 0.42)
        for c, n, eu, ev in rects:
            lu, lv = 2 * np.linalg.norm(eu), 2 * np.linalg.norm(ev)
            nu, nv = max(int(math.ceil(lu / size)), 1), max(int(math.ceil(lv / size)), 1)
            U, V = np.meshgrid((np.arange(nu) + 0.5) / nu * 2 - 1, (np.arange(nv) + 0.5) / nv * 2 - 1)
            p = c[None, :] + U.ravel()[:, None] * eu[None, :] + V.ravel()[:, None] * ev[None, :]
            q = p + n[None, :] * 1e-2
            keep = RL._pip(room.P, q[:, 0], q[:, 1]) & (q[:, 2] > 0) & (q[:, 2] < room.H)
            if keep.any():
                add(p[keep], n, lu * lv / (nu * nv), rho["f"] if n[2] > 0.5 else rho["c"] if n[2] < -0.5 else rho["w"], 3, eu / nu, ev / nv, 0)
    return run


def _cut(room, k=12):
    """Patches cut to what the steps and slabs leave open. A slab across a wall hides part of a wall patch: judged by its
    middle alone the patch would stay whole or go whole, and the strip just above a landing went with it. Each patch is
    sampled k x k; what is open above and below a slab becomes a patch of its own, with its true area."""
    def run(pos, nrm, area, rho, kind, du, dv, src):
        t = (np.arange(k) + 0.5) / k * 2.0 - 1.0
        U, V = np.meshgrid(t, t)                          # rows along dv, columns along du
        q = pos[:, None, None, :] + U[None, :, :, None] * du[:, None, None, :] + V[None, :, :, None] * dv[:, None, None, :]
        w = q + nrm[:, None, None, :] * 1e-2
        free = ~RL._in_boxes(room, w[..., 0], w[..., 1], w[..., 2])
        idx, P, M, A, DU, DV = [], [], [], [], [], []

        def put(i, p, m, a, eu, ev):
            idx.append(i); P.append(p); M.append(m); A.append(a); DU.append(eu); DV.append(ev)

        for i in range(len(pos)):
            f = free[i]
            if f.all():
                put(i, pos[i], pos[i], area[i], du[i], dv[i])
                continue
            rows = np.flatnonzero(f.any(axis=1))
            for g in np.split(rows, np.flatnonzero(np.diff(rows) > 1) + 1) if len(rows) else []:
                part = f[g[0]:g[-1] + 1]
                c = np.flatnonzero(part.any(axis=0))
                mid = pos[i] + ((c[0] + c[-1] + 1) / k - 1.0) * du[i] + ((g[0] + g[-1] + 1) / k - 1.0) * dv[i]
                pts = q[i, g[0]:g[-1] + 1][part]
                near = pts[((pts - pts.mean(axis=0)) ** 2).sum(axis=1).argmin()]      # an open point stands for the patch
                full = part[:, c[0]:c[-1] + 1].all()
                put(i, mid if full else near, mid, area[i] * part.sum() / k ** 2, du[i] * (c[-1] - c[0] + 1) / k, dv[i] * (g[-1] - g[0] + 1) / k)
        i = np.array(idx)
        room.mid = np.array(M)
        return np.array(P), nrm[i], np.array(A), rho[i], kind[i], np.array(DU), np.array(DV), src[i]
    return run


def _fittings(st: Stair, room, levels, zb, H, key, warnings):
    """Each floor's fittings at their real height in the well, as pendants or wall fittings of the room engine."""
    out = []
    for i, L in enumerate(levels):
        z0 = L["z"] - zb
        for it in L.get(key) or []:
            u, v = (float(q) for q in st.local(_f(it.get("x"), math.nan), _f(it.get("y"), math.nan)))
            if not (math.isfinite(u) and math.isfinite(v)):
                continue
            U, V = np.array([u]), np.array([v])
            base = float(st.walk(U, V, L["up"], i > 0)[0][0])
            open_well = not math.isfinite(base)
            if open_well and L["up"] <= 0 and i > 0:      # top floor: the flight coming up is under it
                base = float(st.walk(U, V, levels[i - 1]["up"], True)[0][0]) + levels[i - 1]["z"] - L["z"]
            base = z0 + (base if math.isfinite(base) else 0.0)
            over = [b.z0 for b in room.boxes if b.z0 > base + 0.5 and bool(b.covers(U, V)[0])]
            ceil = min(over + [H])
            m = it.get("mount") or "recessed"
            q = dict(it, x=u, y=v, rotate=_f(it.get("rotate"), 0.0) - st.dir)
            if m == "wall":
                q["mountH"] = base + _f(it.get("mountH"), 2.0)
            else:
                if open_well and L["up"] > 0:
                    if key == "luminaires" and L.get("here"):
                        warnings.append(f"{it.get('name') or 'A fitting'} is over the open well between the flights: there is no ceiling to fix it to, so it is left out. Move it over a flight or a landing, or put it on the wall.")
                    continue
                if m == "pendant":
                    zl = base + _f(it.get("mountH"), 2.2)
                else:
                    zl = ceil - (max(_f(it.get("drop"), 0.0), 0.05) if m == "suspended" else 0.05)
                q.update(mount="pendant", mountH=min(max(zl, base + 0.3), ceil - 0.03))
            if key == "emerg":
                q["fluxPct"] = max(_f(it.get("emergPct"), 0.0), 0.0)
            out.append(q)
    return out


def _reflected(room, S, pts, nrm, chunk=200, m=6):
    """Reflected light at the points. The room engine takes a patch as its centre point, too coarse for a point a few
    centimetres from a wall or a riser: patches that close are taken in m x m pieces, each with its own line of sight."""
    out = RL._indirect(room, S, pts, nrm)
    pos, pn, area, B, du, dv = (S[k] for k in ("pos", "nrm", "area", "B", "du", "dv"))
    size = 2.0 * np.sqrt((du * du).sum(axis=1) + (dv * dv).sum(axis=1))
    t = (np.arange(m) + 0.5) / m * 2.0 - 1.0
    U, V = (g.ravel() for g in np.meshgrid(t, t))

    def part(p, q, c, n, a, b, vis_from):
        r = c - p
        d2 = np.maximum((r * r).sum(axis=-1), 1e-12)
        d = np.sqrt(d2)
        cp, cj = (q * r).sum(axis=-1) / d, -(n * r).sum(axis=-1) / d
        e = np.where((cp > 1e-9) & (cj > 1e-9), b * cp * cj * a / (math.pi * d2 + a), 0.0)
        o, w = p + q * 1e-3, vis_from + n * 1e-3
        k = np.flatnonzero(e > 0)
        if len(k):
            see = ~RL._blocked(room, o[k, 0], o[k, 1], o[k, 2], w[k, 0], w[k, 1], w[k, 2])
            if not room.convex:
                see &= RL._clear(room.P, o[k, 0], o[k, 1], w[k, 0], w[k, 1])
            e[k] *= see
        return e

    for s in range(0, len(pts), chunk):
        p, q = pts[s:s + chunk], nrm[s:s + chunk]
        d = np.sqrt(((pos[None] - p[:, None]) ** 2).sum(axis=2))
        i, j = np.nonzero(d < 2.0 * size[None, :])
        if not len(i):
            continue
        whole = part(p[i], q[i], pos[j], pn[j], area[j], B[j], pos[j])
        ii, jj = np.repeat(i, len(U)), np.repeat(j, len(U))
        c = room.mid[jj] + np.tile(U, len(i))[:, None] * du[jj] + np.tile(V, len(i))[:, None] * dv[jj]
        w = c + pn[jj] * 1e-2
        bit = 4.0 * np.linalg.norm(du[jj], axis=1) * np.linalg.norm(dv[jj], axis=1) / len(U) * ~RL._in_boxes(room, w[:, 0], w[:, 1], w[:, 2])
        fine = part(p[ii], q[ii], c, pn[jj], bit, B[jj], c).reshape(len(i), len(U)).sum(axis=1)
        np.add.at(out, s + i, fine - whole)
    return np.maximum(out, 0.0)


def evaluate_stair(r: dict, webs: dict, detail: str = "full") -> dict:
    name = r.get("name") or "Stair"
    s = r["stair"]
    poly = np.array([(_f(p[0], 0.0), _f(p[1], 0.0)) for p in (r.get("polygon") or [])], float)
    if len(poly) < 3:
        raise ValueError(f"{name}: a room needs at least 3 corners")
    st = Stair(s, poly, name)
    levels = sorted([dict(L, z=_f(L.get("z"), 0.0), up=max(_f(L.get("up"), 0.0), 0.0)) for L in (s.get("levels") or [])], key=lambda L: L["z"])
    me = next((i for i, L in enumerate(levels) if L.get("here")), None)
    if me is None:
        raise ValueError(f"{name}: this floor is missing from the stair's floors")
    for L in levels:
        if 0 < L["up"] < 1.8:
            raise ValueError(f"{name}: a storey of {L['up']:.2f} m is too low for a stair")
    zb, top = levels[0]["z"], levels[-1]
    H = top["z"] - zb + (top["up"] - st.slab if top["up"] > 0 else max(_f(top.get("ceilH"), 2.7), 1.8))
    boxes, rects = _blocks(st, levels, zb)
    base = {**{k: r.get(k) for k in ("id", "name", "rhoC", "rhoW", "rhoF", "mf", "targets")}, "polygon": st.P.tolist(), "ceilH": H, "workH": 0, "obstacles": boxes}
    room = RL._Room(base, webs, detail)
    warnings = room.warnings
    room.mesh, room.cut = _mesh(room, rects, room.rho), _cut(room)
    room.lum = room._luminaires(_fittings(st, room, levels, zb, H, "luminaires", warnings), webs)
    S = RL._solve(room, webs)

    # points: the middle of each cell of the treads and landings
    L = levels[me]
    z0, up, arrive = L["z"] - zb, L["up"], me > 0 or bool(s.get("arrive"))
    step = min(max(st.g / 2.0, 0.1), 0.2) if detail != "fast" else 0.28
    C = st.cells(up, arrive, step)
    u, v = (C[:, 0] + C[:, 1]) / 2, (C[:, 2] + C[:, 3]) / 2
    ok = RL._pip(st.P, u, v)
    if not ok.any():
        raise ValueError(f"{name}: no walking surface inside the outline")
    C, u, v = C[ok], u[ok], v[ok]
    zw, wt = C[:, 4], (C[:, 1] - C[:, 0]) * (C[:, 3] - C[:, 2])
    part = st.walk(u, v, up, arrive)[1]
    pts = np.stack([u, v, z0 + zw], axis=1)
    avg = lambda e, m=slice(None): float((e[m] * wt[m]).sum() / wt[m].sum())
    nup = np.tile([0.0, 0.0, 1.0], (len(pts), 1))

    def lux(p):
        return (RL._direct(room, webs, p, nup[:len(p)]) + _reflected(room, S, p, nup[:len(p)])) * room.mf

    E = lux(pts)
    em = avg(E)
    here = room.lum["n"] and em > 0
    # the plan's picture: each small square takes the value of the cell it lies in
    lo, hi = poly.min(axis=0), poly.max(axis=0)
    nx, ny = (max(int(math.ceil((hi[k] - lo[k]) / 0.07)), 1) for k in (0, 1))
    dx, dy = (hi[0] - lo[0]) / nx, (hi[1] - lo[1]) / ny
    X, Y = np.meshgrid(lo[0] + (np.arange(nx) + 0.5) * dx, lo[1] + (np.arange(ny) + 0.5) * dy)
    gu, gv = st.local(X.ravel(), Y.ravel())
    vals = np.full(X.size, np.nan)
    inside = RL._pip(st.P, gu, gv)
    for c, e in zip(C, E):
        vals[inside & (gu >= c[0]) & (gu < c[1]) & (gv >= c[2]) & (gv < c[3])] = e
    cells = []
    for c, e in zip(C, E):
        wx, wy = st.world([c[0], c[1], c[1], c[0]], [c[2], c[2], c[3], c[3]])
        cells.append({"p": [[round(float(a), 4), round(float(b), 4)] for a, b in zip(wx, wy)], "z": round(float(c[4]), 4), "E": round(float(e), 1)})
    lst = lambda a, n: [None if not math.isfinite(q) else round(float(q), n) for q in a]
    kind, zc, ar, Es = S["kind"], S["pos"][:, 2], S["area"], S["E"] * room.mf
    ztop = z0 + (up if up > 0 else H - z0)
    near = (zc >= z0 - 1e-6) & (zc <= ztop + 1e-6)
    mean = lambda m: round(float((Es[m] * ar[m]).sum() / ar[m].sum()), 1) if m.any() else 0.0
    down = near & ((kind == 1) | ((kind == 3) & (S["nrm"][:, 2] < -0.5)))
    parts = []
    for k in range(st.n):
        m = part == k
        if m.any():
            parts.append({"part": st.part_name(k),
                          "z": round(float(zw[m][0]), 3), "Em": round(avg(E, m), 1), "Emin": round(float(E[m].min()), 1)})
    emitted = float(sum(webs[p].lumens * q for p, q in zip(room.lum["web"], room.lum["scale"])))
    mine = [q for q in (L.get("luminaires") or []) if q.get("photometryId") in webs]
    watts = sum((_f(q.get("watts"), 0.0) or webs[q["photometryId"]].watts) * _f(q.get("fluxPct"), 100.0) / 100.0 for q in mine)
    area = abs(RL._signed_area(poly))
    res = {"id": r.get("id"), "name": name, "area": round(area, 3), "convex": room.convex, "luminaires": len(mine), "warnings": warnings,
           "notes": ["Stair: light on the treads and landings, with the flights and fittings of the floors next to this one. UGR is not calculated."],
           "workplane": {"Em": round(em, 1), "Emin": round(float(E.min()), 1), "Emax": round(float(E.max()), 1),
                         "U0": round(float(E.min() / em), 3) if here else 0.0, "Ud": round(float(E.min() / E.max()), 3) if here else 0.0,
                         "n": int(len(E)), "step": round(step, 3), "height": 0.0},
           "walls": {"Em": mean(near & (kind == 2)), "perEdge": []}, "ceiling": {"Em": mean(down)}, "floor": {"Em": round(em, 1)},
           "fluxBalance": {"emitted": round(emitted, 1), "absorbed": round(float(((1 - S["rho"]) * ar * S["E"]).sum()), 1)},
           "cylindrical": None, "ugr": None,
           "power": {"watts": round(watts, 1), "wm2": round(watts / area, 2), "wm2per100lx": round(watts / area / (em / 100.0), 2) if em > 0 else None, "count": len(mine)},
           "grid": {"x0": float(lo[0]), "y0": float(lo[1]), "dx": dx, "dy": dy, "nx": nx, "ny": ny, "values": lst(vals, 1)}}
    if not room.lum["n"]:
        res["notes"].append("No luminaires in this room")
    checks, tg = [], room.targets
    if tg.get("em") is not None:
        checks.append(RL._chk("em", "Ēm treads and landings", res["workplane"]["Em"], _f(tg.get("em"), None), ">=", "lx"))
    if tg.get("uo") is not None:
        checks.append(RL._chk("uo", "U₀", res["workplane"]["U0"], _f(tg.get("uo"), None), ">=", ""))
    out = {"type": st.type, "risers": st.n, "riser": round((up or levels[max(me - 1, 0)]["up"]) / st.n, 4), "going": st.g, "width": round(st.w, 3),
           "start": round(st.start, 3), "upper": round(st.Lu - st.end, 3), "flights": [k for k in (st.n1, st.nm, st.n2) if k], "cells": cells, "parts": parts, "floors": len(levels),
           "patches": int(len(ar)), "height": up}
    if str(s.get("standard") or "").upper().startswith("SANS"):
        Ef = lux(pts + np.array([0.0, 0.0, FIRE_H]))
        out["fire"] = {"Em": round(avg(Ef), 1), "req": FIRE_LX}
        checks.append(RL._chk("fire", "Ēm 100 mm above, SANS 10400-T 4.30.1", out["fire"]["Em"], FIRE_LX, ">=", "lx"))
    lum = room._luminaires(_fittings(st, room, levels, zb, H, "emerg", warnings), webs)
    if lum["n"] and any(L.get("emerg") for L in levels):
        way = st.route(up)
        wz, _ = st.walk(way[:, 0], way[:, 1], up, arrive)
        m = np.isfinite(wz) & RL._pip(st.P, way[:, 0], way[:, 1])
        q = np.stack([way[m, 0], way[m, 1], z0 + wz[m]], axis=1)
        room.lum = lum
        Ee = RL._direct(room, webs, q, np.tile([0.0, 0.0, 1.0], (len(q), 1))) * room.mf
        lo_, hi_ = float(Ee.min()), float(Ee.max())
        ratio = hi_ / lo_ if lo_ > 1e-9 else None
        k = int(Ee.argmin())
        out["emerg"] = {"Emin": round(lo_, 3), "Emax": round(hi_, 3), "ratio": None if ratio is None else round(ratio, 1), "n": len(q), "luminaires": int(lum["n"]), "minZ": round(float(q[k, 2] - z0), 2)}
        checks.append(RL._chk("emC", "Emergency, middle of the route", round(lo_, 3), EMERG_LX, ">=", "lx"))
        checks.append(RL._chk("emR", "Emergency Emax / Emin", round(ratio, 1) if ratio is not None else 1e9, EMERG_RATIO, "<=", ":1"))
    else:
        res["notes"].append("Emergency light is not checked: no fitting in this stair has an emergency output.")
    res["stair"], res["checks"] = out, checks
    known = [c for c in checks if c["pass"] is not None]
    res["pass"] = all(c["pass"] for c in known) if known and room.lum is not None and (res["workplane"]["Em"] > 0) else (False if known and mine else None)
    if r.get("patches"):
        res["patches"] = None
    return res
