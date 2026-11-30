# HYDRA: CURSE OF REGROWTH - the sealing sanctuary (Phase 28, Agent B; replaces the Phase 26 "cursed altar").
#
#   "C:\Program Files\Blender Foundation\Blender 5.3\blender.exe" -b --factory-startup -P modeling/scripts/arena_build.py
#   check renders of the exported GLBs: modeling/scripts/arena_render.py
#
# Builds the 48 x 48 m sanctuary procedurally into merged GLBs in WORLD coordinates (entity at 0,0,0):
#   assets/models/arena/arena_floor.glb          worn flagstones, the seal's paving round the hydra's home, cracks, gold glyphs
#   assets/models/arena/arena_walls.glb          ruined perimeter, column rhythm, snapped seal chains, the great sealed gate, two guardians
#   assets/models/arena/arena_props.glb          6 low cover slabs, 8 braziers, the spawn altar, rubble, 2 fallen drums
#   assets/models/arena/arena_seal_<state>.glb   the seal's LINES only (floor circle + hexagram + gate sigil), one file per
#                                                state (calm / bright / unstable): src/world/arena.ts shows one at a time
# No textures, flat materials. No collider meshes: colliders are primitive boxes in src/world/arena.ts (COVER / BRAZIERS
# below are mirrored in src/world/tuning.ts - change both). Everything solid-looking that is new stands INSIDE the
# perimeter collider band (x < 2.9, x > 45.1, z < 2.9, z > 44) or hangs overhead; the open floor is unchanged.
#
# Colour = meaning: gold only on the seal (lines, glyphs, gate sigil, column bands), fire only in the braziers, no red and
# no element colour anywhere on the floor. Values are LINEAR (glTF base colour): stone #676C70 is about 0.14.
# Heights on the floor: tiles 0.03 (= collider top), seal paving 0.04, lines / cracks 0.05. Telegraphs draw from 0.07 up.
#
# Axes: build space X = world x, Y = world z (north), Z = up. Decentraland reads a Blender export as
# (-bx, bz, -by), so every mesh is turned 180 deg about Z before export and the game sees (bx, bz, by).
import bpy, os, sys, random
from math import cos, sin, pi, radians, atan2, hypot
from mathutils import Matrix, Vector

HERE = os.path.dirname(os.path.abspath(__file__))
PROJECT = os.path.dirname(os.path.dirname(HERE))
OUT_DIR = os.path.join(PROJECT, 'assets', 'models', 'arena')
random.seed(2811)

SIZE = 48.0
CX = 24.0
HYDRA = (24.0, 31.0)
HX, HY = HYDRA
# (x, z, yaw degrees, length, depth, height) - mirrored in src/world/tuning.ts
COVER = [(8.0, 14.0, 20, 3.4, 1.3, 1.15), (40.0, 14.0, -20, 3.4, 1.3, 1.15), (7.0, 29.0, 80, 3.0, 1.3, 1.25),
         (41.0, 29.0, -80, 3.0, 1.3, 1.25), (15.0, 4.6, 8, 2.8, 1.2, 1.05), (33.0, 4.6, -8, 2.8, 1.2, 1.05)]
BRAZIERS = [(4.3, 8.0), (43.7, 8.0), (4.3, 21.5), (43.7, 21.5), (4.3, 37.0), (43.7, 37.0), (14.5, 43.2), (33.5, 43.2)]

GOLD = (0.55, 0.38, 0.15)  # #C4A66C
MATS = {
    # name: (base colour, roughness, metallic, emission colour, emission strength <= 1: stronger goes white in the Explorer)
    'ground': ((0.03, 0.033, 0.04), 1.0, 0, None, 0),  # joints, cracks, the scar where the seal broke
    'tile_a': ((0.105, 0.115, 0.13), 0.95, 0, None, 0),
    'tile_b': ((0.14, 0.15, 0.165), 0.95, 0, None, 0),
    'seal_a': ((0.25, 0.26, 0.275), 0.9, 0, None, 0),  # the seal's paving: the lightest ground, under the dark body
    'seal_b': ((0.19, 0.2, 0.215), 0.9, 0, None, 0),  # also the worn light flagstones
    'wall_dark': ((0.075, 0.083, 0.098), 1.0, 0, None, 0),
    'wall': ((0.14, 0.15, 0.17), 0.95, 0, None, 0),
    'stone': ((0.27, 0.28, 0.3), 0.9, 0, None, 0),  # columns, guardians, cover
    # Phase 31b (owner: the gate was the brightest thing on screen and pulled the eye off the hydra): 0.47,0.51,0.57 + emission 0.22
    # -> moonlit slate. Still the lightest wall (the hydra's silhouette reads against it), no longer a white slab.
    'stone_pale': ((0.2, 0.235, 0.31), 0.9, 0, (0.28, 0.36, 0.52), 0.08),  # the gate: the backdrop, never fully dark
    'gold': (GOLD, 0.45, 0.2, (0.77, 0.56, 0.22), 0.22),
    'bronze': ((0.085, 0.06, 0.03), 0.55, 0.3, None, 0),  # chains, brazier bowls
    'flame': ((0.9, 0.3, 0.05), 0.6, 0, (1.0, 0.36, 0.06), 1.0),
    'flame_core': ((1.0, 0.62, 0.2), 0.6, 0, (1.0, 0.68, 0.24), 1.0),
    # the three states of the seal's lines (one GLB each)
    'seal_calm': ((0.3, 0.21, 0.08), 0.5, 0, (0.77, 0.56, 0.22), 0.55),
    'seal_bright': ((0.6, 0.45, 0.2), 0.5, 0, (1.0, 0.8, 0.42), 1.0),
    'seal_unstable': ((0.4, 0.14, 0.06), 0.5, 0, (0.95, 0.32, 0.13), 0.85),
}


def make_mat(name):
    col, rough, metal, em, es = MATS[name]
    m = bpy.data.materials.new('arena_' + name)
    m.use_nodes = True
    b = m.node_tree.nodes.get('Principled BSDF')
    b.inputs['Base Color'].default_value = (*col, 1)
    b.inputs['Roughness'].default_value = rough
    b.inputs['Metallic'].default_value = metal
    if em:
        b.inputs['Emission Color'].default_value = (*em, 1)
        b.inputs['Emission Strength'].default_value = es
    return m


def adiff(a, b):
    return abs((a - b + pi) % (2 * pi) - pi)


class B:
    """mesh builder: flat-shaded faces grouped by material"""

    def __init__(self, name):
        self.name = name
        self.verts = []
        self.faces = []
        self.fmat = []
        self.mats = []

    def mi(self, mat):
        if mat not in self.mats:
            self.mats.append(mat)
        return self.mats.index(mat)

    def face(self, mat, pts):
        i = len(self.verts)
        self.verts.extend([tuple(p) for p in pts])
        self.faces.append(list(range(i, i + len(pts))))
        self.fmat.append(self.mi(mat))

    def box(self, mat, cx, cy, z0, z1, sx, sy, yaw=0.0, top=1.0, tilt=0.0, bottom=False):
        """box centred on (cx, cy), size sx x sy, from z0 to z1, yawed (degrees). top = taper factor of the top face."""
        M = Matrix.Translation((cx, cy, z0)) @ Matrix.Rotation(radians(yaw), 4, 'Z') @ Matrix.Rotation(radians(tilt), 4, 'X')
        h = z1 - z0
        hx, hy = sx / 2, sy / 2
        lo = [(-hx, -hy, 0), (hx, -hy, 0), (hx, hy, 0), (-hx, hy, 0)]
        hi = [(-hx * top, -hy * top, h), (hx * top, -hy * top, h), (hx * top, hy * top, h), (-hx * top, hy * top, h)]
        lo = [M @ Vector(p) for p in lo]
        hi = [M @ Vector(p) for p in hi]
        self.face(mat, hi)
        if bottom:
            self.face(mat, lo[::-1])
        for i in range(4):
            j = (i + 1) % 4
            self.face(mat, [lo[i], lo[j], hi[j], hi[i]])

    def obox(self, mat, p0, p1, w, d, roll=0.0):
        """closed box along the segment p0 -> p1 (any direction), cross-section w x d, rolled about its axis (degrees)"""
        p0, p1 = Vector(p0), Vector(p1)
        ax = (p1 - p0).normalized()
        ref = Vector((0, 0, 1)) if abs(ax.z) < 0.9 else Vector((1, 0, 0))
        u = ax.cross(ref).normalized()
        v = ax.cross(u).normalized()
        R = Matrix.Rotation(radians(roll), 3, ax)
        u, v = R @ u * (w / 2), R @ v * (d / 2)
        lo = [p0 - u - v, p0 + u - v, p0 + u + v, p0 - u + v]
        hi = [p1 - u - v, p1 + u - v, p1 + u + v, p1 - u + v]
        self.face(mat, hi)
        self.face(mat, lo[::-1])
        for i in range(4):
            j = (i + 1) % 4
            self.face(mat, [lo[i], lo[j], hi[j], hi[i]])

    def cyl(self, mat, cx, cy, z0, z1, r0, r1, segs=8, cap=True, phase=0.0):
        lo = [(cx + r0 * cos(phase + 2 * pi * i / segs), cy + r0 * sin(phase + 2 * pi * i / segs), z0) for i in range(segs)]
        hi = [(cx + r1 * cos(phase + 2 * pi * i / segs), cy + r1 * sin(phase + 2 * pi * i / segs), z1) for i in range(segs)]
        for i in range(segs):
            j = (i + 1) % segs
            if r1 < 1e-4:
                self.face(mat, [lo[i], lo[j], hi[i]])
            else:
                self.face(mat, [lo[i], lo[j], hi[j], hi[i]])
        if cap and r1 > 1e-4:
            self.face(mat, hi)

    def annulus(self, mat, cx, cy, z, r0, r1, segs, a0=0.0, a1=2 * pi, gaps=()):
        """flat ring sector facing up; gaps = [(angle, half width)] left open (the broken seal)"""
        for i in range(segs):
            t0 = a0 + (a1 - a0) * i / segs
            t1 = a0 + (a1 - a0) * (i + 1) / segs
            if any(adiff((t0 + t1) / 2, g) < hw for g, hw in gaps):
                continue
            p = lambda r, t: (cx + r * cos(t), cy + r * sin(t), z)
            if r0 < 1e-4:
                self.face(mat, [p(0, 0), p(r1, t0), p(r1, t1)])
            else:
                self.face(mat, [p(r0, t0), p(r1, t0), p(r1, t1), p(r0, t1)])

    def strip(self, mat, x0, y0, x1, y1, z, w, w1=None):
        """flat line on the floor from (x0,y0) to (x1,y1), width w (tapering to w1)"""
        d = Vector((x1 - x0, y1 - y0, 0))
        n = Vector((-d.y, d.x, 0)).normalized()
        a, b = Vector((x0, y0, z)), Vector((x1, y1, z))
        n0, n1 = n * (w / 2), n * ((w if w1 is None else w1) / 2)
        self.face(mat, [a - n0, b - n1, b + n1, a + n0])

    def vring(self, mat, cx, y, cz, r0, r1, segs, a0=0.0, a1=2 * pi):
        """vertical ring in the XZ plane at depth y, facing -Y (south, towards the players)"""
        for i in range(segs):
            t0 = a0 + (a1 - a0) * i / segs
            t1 = a0 + (a1 - a0) * (i + 1) / segs
            p = lambda r, t: (cx + r * cos(t), y, cz + r * sin(t))
            if r0 < 1e-4:
                self.face(mat, [p(0, 0), p(r1, t1), p(r1, t0)])
            else:
                self.face(mat, [p(r0, t1), p(r1, t1), p(r1, t0), p(r0, t0)])

    def vstrip(self, mat, x0, z0, x1, z1, y, w, w1=None):
        """line on a south-facing wall plane at depth y"""
        d = Vector((x1 - x0, 0, z1 - z0))
        n = Vector((-d.z, 0, d.x)).normalized()
        a, b = Vector((x0, y, z0)), Vector((x1, y, z1))
        n0, n1 = n * (w / 2), n * ((w if w1 is None else w1) / 2)
        self.face(mat, [a + n0, b + n1, b - n1, a - n0])

    def chain(self, mat, pts, link=0.55, w=0.24, d=0.1):
        """a chain along the polyline pts: boxes of alternating roll"""
        k = 0
        for a, b in zip(pts, pts[1:]):
            a, b = Vector(a), Vector(b)
            n = max(1, round((b - a).length / link))
            for i in range(n):
                p = a.lerp(b, i / n)
                q = a.lerp(b, (i + 0.92) / n)
                self.obox(mat, p, q, w, d, roll=90 * (k % 2))
                k += 1

    def finish(self):
        me = bpy.data.meshes.new(self.name)
        me.from_pydata(self.verts, [], self.faces)
        for m in self.mats:
            me.materials.append(MATERIAL[m])
        for p, mi in zip(me.polygons, self.fmat):
            p.material_index = mi
            p.use_smooth = False
        me.update()
        me.calc_loop_triangles()
        return me


bpy.ops.wm.read_factory_settings(use_empty=True)
MATERIAL = {k: make_mat(k) for k in MATS}

# the two places where the curse leaked out of the circle: (angle from the hydra's home, half width)
LEAK_MAIN = (-1.02, 0.2)  # towards the spawn's right: the first thing the players see
LEAK_MINOR = (3.72, 0.11)
SEAL_R = 12.3

# ---------------------------------------------------------------------------
# floor
# ---------------------------------------------------------------------------
fl = B('arena_floor')
fl.face('ground', [(0, 0, 0), (SIZE, 0, 0), (SIZE, SIZE, 0), (0, SIZE, 0)])
Z_TILE, Z_SEAL, Z_LINE = 0.03, 0.04, 0.05
# worn flagstones: 3 m slabs, quiet values, some cracked in two, some with a chipped corner
T, GAP = 3.0, 0.045
for ix in range(16):
    for iy in range(16):
        x0, y0, x1, y1 = ix * T + GAP, iy * T + GAP, (ix + 1) * T - GAP, (iy + 1) * T - GAP
        if all(hypot(x - HX, y - HY) < SEAL_R - 0.3 for x in (x0, x1) for y in (y0, y1)):
            continue
        r = random.random()
        mat = 'tile_a' if r < 0.52 else 'tile_b' if r < 0.9 else 'seal_b'
        r = random.random()
        if r < 0.14:  # cracked in two
            a, b = random.uniform(0.25, 0.75), random.uniform(0.25, 0.75)
            g = 0.035
            if random.random() < 0.5:
                ya, yb = y0 + (y1 - y0) * a, y0 + (y1 - y0) * b
                fl.face(mat, [(x0, y0, Z_TILE), (x1, y0, Z_TILE), (x1, yb - g, Z_TILE), (x0, ya - g, Z_TILE)])
                fl.face(mat, [(x0, ya + g, Z_TILE), (x1, yb + g, Z_TILE), (x1, y1, Z_TILE), (x0, y1, Z_TILE)])
            else:
                xa, xb = x0 + (x1 - x0) * a, x0 + (x1 - x0) * b
                fl.face(mat, [(x0, y0, Z_TILE), (xa - g, y0, Z_TILE), (xb - g, y1, Z_TILE), (x0, y1, Z_TILE)])
                fl.face(mat, [(xa + g, y0, Z_TILE), (x1, y0, Z_TILE), (x1, y1, Z_TILE), (xb + g, y1, Z_TILE)])
        elif r < 0.26:  # chipped corner
            c = random.uniform(0.35, 0.9)
            pts = [(x0, y0), (x1, y0), (x1, y1), (x0, y1)]
            k = random.randint(0, 3)
            p, q, s = pts[k], pts[(k + 1) % 4], pts[(k - 1) % 4]
            pa = (p[0] + (s[0] - p[0]) * c / T, p[1] + (s[1] - p[1]) * c / T)
            pb = (p[0] + (q[0] - p[0]) * c / T, p[1] + (q[1] - p[1]) * c / T)
            poly = pts[:k] + [pa, pb] + pts[k + 1:]
            fl.face(mat, [(px, py, Z_TILE) for px, py in poly])
        else:
            fl.face(mat, [(x0, y0, Z_TILE), (x1, y0, Z_TILE), (x1, y1, Z_TILE), (x0, y1, Z_TILE)])

# the seal's paving round the hydra's home: four rings of light wedge slabs; torn open where the curse leaked
RINGS = [(0.0, 2.55, 6), (2.66, 5.6, 12), (5.71, 8.7, 18), (8.95, 12.05, 26)]
for k, (r0, r1, n) in enumerate(RINGS):
    for i in range(n):
        a0 = 2 * pi * i / n + k * 0.31
        a1 = 2 * pi * (i + 1) / n + k * 0.31
        am = (a0 + a1) / 2
        torn = (k >= 2 and adiff(am, LEAK_MAIN[0]) < LEAK_MAIN[1] + 0.06) or (k == 3 and adiff(am, LEAK_MINOR[0]) < LEAK_MINOR[1] + 0.05)
        if torn:
            # heaved, broken slabs lying in the scar (low: walked over)
            rm = (r0 + r1) / 2 + random.uniform(-0.5, 0.5)
            fl.box('seal_b', HX + rm * cos(am), HY + rm * sin(am), 0, random.uniform(0.1, 0.22), 1.5, 1.0,
                   yaw=random.uniform(0, 180), top=0.8, tilt=random.uniform(-5, 5))
            continue
        e = 0.055 / max(r1, 1)
        fl.annulus('seal_a' if (i + k) % 3 else 'seal_b', HX, HY, Z_SEAL, r0, r1, 2, a0 + e, a1 - e)


def crack(ang, r_start, r_end, w0, n=7, wobble=0.5):
    """dark jagged tear running outwards from the circle"""
    pts = []
    for i in range(n + 1):
        t = i / n
        r = r_start + (r_end - r_start) * t
        a = ang + (random.uniform(-wobble, wobble) / max(r, 1) if 0 < i < n else 0)
        pts.append((HX + r * cos(a), HY + r * sin(a)))
    for i in range(n):
        wa, wb = w0 * (1 - i / n) + 0.03, w0 * (1 - (i + 1) / n) + 0.03
        fl.strip('ground', pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1], Z_LINE, wa, wb)
    return pts


main = crack(LEAK_MAIN[0], 4.5, 18.5, 0.7, 9, 0.8)
crack(LEAK_MAIN[0] + 0.13, 9.5, 15.5, 0.35, 5, 0.5)
crack(LEAK_MAIN[0] - 0.16, 10.5, 16.5, 0.3, 5, 0.5)
crack(LEAK_MINOR[0], 7.5, 15.0, 0.4, 6, 0.6)
crack(LEAK_MINOR[0] + 0.1, 11.0, 14.0, 0.22, 3, 0.4)
crack(1.9, 9.0, 12.6, 0.2, 3, 0.4)

# gold glyphs set into the outer ring of slabs: 12 marks (the curse's 12 heads), long and short; they do not glow
for i in range(12):
    a = 2 * pi * i / 12 + pi / 12
    if adiff(a, LEAK_MAIN[0]) < LEAK_MAIN[1] + 0.05 or adiff(a, LEAK_MINOR[0]) < LEAK_MINOR[1] + 0.03:
        continue
    ra, rb = (9.5, 11.5) if i % 2 == 0 else (10.1, 10.9)
    fl.strip('gold', HX + ra * cos(a), HY + ra * sin(a), HX + rb * cos(a), HY + rb * sin(a), Z_LINE, 0.16)
    if i % 2 == 0:
        t = Vector((-sin(a), cos(a)))
        c = Vector((HX + 11.5 * cos(a), HY + 11.5 * sin(a)))
        fl.strip('gold', c.x - t.x * 0.45, c.y - t.y * 0.45, c.x + t.x * 0.45, c.y + t.y * 0.45, Z_LINE, 0.14)
# the processional way from the altar to the circle: two broken gold lines that point at the hydra from the spawn
for sx in (-1, 1):
    for (ya, yb) in ((3.4, 6.1), (6.6, 10.4), (11.3, 13.2), (13.9, 17.6)):
        if sx > 0 and ya > 13:
            continue  # torn away by the leak on this side
        fl.strip('gold', CX + sx * 3.0, ya, CX + sx * 3.0, yb, Z_LINE, 0.11)
# four seal nails outside the circle
for i in range(4):
    a = pi / 4 + i * pi / 2
    c = (HX + 13.6 * cos(a), HY + 13.6 * sin(a))
    if 3.2 < c[0] < 44.8 and c[1] < 43.6:
        fl.annulus('gold', c[0], c[1], Z_LINE, 0, 0.34, 4, a, a + 2 * pi)

# ---------------------------------------------------------------------------
# the seal's lines (state GLBs): floor circle, inner circle, hexagram, hub + the sigil on the gate
# ---------------------------------------------------------------------------
GATE_Y = 46.6  # south face of the gate's doors
SIGIL = (CX, 9.3)  # centre of the gate sigil (x, height)


def build_seal(mat):
    b = B('arena_seal')
    gaps = [LEAK_MAIN, LEAK_MINOR]
    b.annulus(mat, HX, HY, Z_LINE, SEAL_R, SEAL_R + 0.3, 84, gaps=gaps)
    b.annulus(mat, HX, HY, Z_LINE, 8.74, 8.9, 60, gaps=[(LEAK_MAIN[0], LEAK_MAIN[1] * 0.8)])
    b.annulus(mat, HX, HY, Z_LINE, 2.56, 2.66, 24)
    for k in range(2):  # hexagram = two triangles inside the inner circle
        pts = [(HX + 8.74 * cos(pi / 2 + k * pi + 2 * pi * j / 3), HY + 8.74 * sin(pi / 2 + k * pi + 2 * pi * j / 3)) for j in range(3)]
        for j in range(3):
            (xa, ya), (xb, yb) = pts[j], pts[(j + 1) % 3]
            # the side that crosses the main leak is broken in the middle
            mid_a = atan2((ya + yb) / 2 - HY, (xa + xb) / 2 - HX)
            if adiff(mid_a, LEAK_MAIN[0]) < 0.6:
                b.strip(mat, xa, ya, xa + (xb - xa) * 0.36, ya + (yb - ya) * 0.36, Z_LINE, 0.13)
                b.strip(mat, xa + (xb - xa) * 0.6, ya + (yb - ya) * 0.6, xb, yb, Z_LINE, 0.13)
            else:
                b.strip(mat, xa, ya, xb, yb, Z_LINE, 0.13)
    # gate sigil: a thin circle and the same hexagram, on the doors behind the hydra
    y = GATE_Y - 0.16
    b.vring(mat, SIGIL[0], y, SIGIL[1], 3.05, 3.25, 36)
    for k in range(2):
        pts = [(SIGIL[0] + 3.05 * cos(pi / 2 + k * pi + 2 * pi * j / 3), SIGIL[1] + 3.05 * sin(pi / 2 + k * pi + 2 * pi * j / 3)) for j in range(3)]
        for j in range(3):
            b.vstrip(mat, pts[j][0], pts[j][1], pts[(j + 1) % 3][0], pts[(j + 1) % 3][1], y, 0.14)
    b.vring(mat, SIGIL[0], y, SIGIL[1], 0, 0.5, 6)
    return b


# ---------------------------------------------------------------------------
# walls
# ---------------------------------------------------------------------------
wl = B('arena_walls')


def wall_run(side, heights, mats=('wall_dark', 'wall'), lo=0.0, hi=SIZE, thick=1.15):
    """back wall of the perimeter band: big 6 m panels of uneven, broken height. side: 'W' 'E' 'S' 'N'"""
    n = len(heights)
    seg = (hi - lo) / n
    for i, h in enumerate(heights):
        c = lo + (i + 0.5) * seg
        fixed = thick / 2 if side in 'WS' else SIZE - thick / 2
        horizontal = side in 'SN'
        x, y = (c, fixed) if horizontal else (fixed, c)
        sx, sy = (seg, thick) if horizontal else (thick, seg)
        base = min(h, 3.2)
        # the plinth course steps out INWARDS only: nothing may leave the 48 x 48 m parcel
        ox = {'W': 0.175, 'E': -0.175}.get(side, 0)
        oy = {'S': 0.175, 'N': -0.175}.get(side, 0)
        wl.box(mats[0], x + ox, y + oy, 0, base, sx - 0.02 + (0 if horizontal else 0.35), sy - 0.02 + (0.35 if horizontal else 0))
        if h > base:
            wl.box(mats[1], x, y, base, h, sx, sy)
            # broken crown: one big block
            o = random.uniform(-seg * 0.2, seg * 0.2)
            bw = random.uniform(seg * 0.3, seg * 0.55)
            bx, by = (x + o, y) if horizontal else (x, y + o)
            bsx, bsy = (bw, thick * 0.9) if horizontal else (thick * 0.9, bw)
            wl.box(mats[1], bx, by, h, h + random.uniform(0.7, 1.9), bsx, bsy, top=random.uniform(0.7, 0.95))


wall_run('W', [7.5, 9.0, 6.0, 3.0, 8.5, 9.5, 7.0, 10.5])
wall_run('E', [8.5, 6.5, 9.5, 8.0, 2.6, 7.0, 9.5, 10.5])
wall_run('S', [8.0, 6.5, 7.0, 9.0, 9.0, 7.5, 6.0, 8.5])
wall_run('N', [12.5, 10.0], mats=('wall_dark', 'wall'), lo=0.0, hi=10.6)
wall_run('N', [10.5, 12.0], mats=('wall_dark', 'wall'), lo=37.4, hi=48.0)

COL_R = 0.7


def column(x, y, h, broken, chain_dir=None, chain_links=5):
    wl.box('wall', x, y, 0, 0.55, 1.6, 1.6)
    wl.cyl('stone', x, y, 0.55, h, COL_R, COL_R * (0.97 if broken else 0.88), 8, cap=True, phase=pi / 8)
    if broken:
        # sheared top: a tilted stump
        wl.box('stone', x, y, h, h + 0.5, 0.95, 0.8, yaw=random.uniform(0, 90), top=0.5, tilt=random.uniform(8, 16))
        return
    wl.cyl('gold', x, y, h - 0.75, h - 0.45, COL_R * 0.98, COL_R * 0.98, 8, cap=False, phase=pi / 8)
    wl.box('stone', x, y, h, h + 0.5, 1.7, 1.7)
    if chain_dir:
        # a snapped seal chain: it once ran to the centre; now it sags inwards from an arm and hangs
        dx, dy = chain_dir
        z = h - 1.3
        p0 = (x + dx * COL_R * 0.9, y + dy * COL_R * 0.9, z)
        p1 = (x + dx * 2.0, y + dy * 2.0, z - 0.7)
        p2 = (x + dx * 3.1, y + dy * 3.1, z - 2.2)
        p3 = (x + dx * 3.3, y + dy * 3.3, z - 2.2 - chain_links * 0.55)
        wl.obox('gold', (x + dx * 0.3, y + dy * 0.3, z - 0.3), (x + dx * (COL_R + 0.12), y + dy * (COL_R + 0.12), z - 0.3), 0.7, 0.7)
        wl.chain('bronze', [p0, p1, p2, p3])


CW, CE, CS = 2.05, SIZE - 2.05, 2.05
# (z, height, broken, chain links or 0) - a rhythm, not a mirror
WEST = [(6, 9.4, False, 0), (12, 4.3, True, 0), (18, 9.4, False, 5), (24, 9.4, False, 3), (30, 6.2, True, 0), (36, 9.4, False, 6), (42, 9.4, False, 0)]
EAST = [(6, 9.4, False, 0), (12, 9.4, False, 4), (18, 3.5, True, 0), (24, 9.4, False, 6), (30, 9.4, False, 3), (36, 5.4, True, 0), (42, 9.4, False, 0)]
for (xx, rows, d) in ((CW, WEST, 1), (CE, EAST, -1)):
    for (z, h, broken, links) in rows:
        column(xx, z, h, broken, (d, 0) if links else None, links)
    for a, b in zip(rows, rows[1:]):
        if not a[2] and not b[2]:
            wl.box('wall', xx, (a[0] + b[0]) / 2, 9.9, 10.75, 1.45, 7.6)
for (x, h, broken) in ((9, 7.2, False), (15, 7.2, False), (33, 7.2, False), (39, 4.0, True)):
    column(x, CS, h, broken)
wl.box('wall', 12, CS, 7.7, 8.5, 7.6, 1.45)

# ---- the great sealed gate: the pale backdrop behind the hydra ---------------------------------------------------
PY = 45.75  # pylon centre line
for sx in (-1, 1):
    px = CX + sx * 11.2
    wl.box('wall', px, PY, 0, 1.3, 4.9, 3.4)
    wl.box('stone_pale', px, PY, 1.3, 16.2, 4.3, 3.1, top=0.84)
    wl.box('gold', px, PY, 12.4, 12.85, 3.95, 2.9, top=1.0)
    if sx < 0:
        wl.box('stone_pale', px, PY, 16.2, 18.4, 2.9, 2.3, top=0.6)
    else:
        wl.box('stone_pale', px + 0.3, PY, 16.2, 16.9, 2.6, 2.2, top=0.7, tilt=6)
# doors: two pale leaves, dark seam, raised bands
DOOR_W = 18.4
wl.box('stone_pale', CX, GATE_Y + 0.45, 0, 14.6, DOOR_W, 0.9)
wl.vstrip('ground', CX, 0, CX, 14.6, GATE_Y - 0.02, 0.26)
for z0, z1 in ((1.9, 2.5), (13.7, 14.2)):
    wl.box('stone', CX, GATE_Y - 0.12, z0, z1, DOOR_W, 0.3)
# lintel, broken off on the right, and a low pediment
wl.box('stone_pale', CX - 4.2, PY + 0.3, 14.6, 16.4, 13.6, 2.4, top=0.97)
wl.box('stone_pale', CX + 7.4, PY + 0.3, 14.6, 15.9, 5.6, 2.4, top=0.9)
wl.box('stone', CX - 4.5, PY + 0.3, 16.4, 17.5, 9.0, 1.8, top=0.55)
# steps
wl.box('wall', CX, 45.4, 0, 0.45, DOOR_W, 2.5)
wl.box('wall', CX, 45.9, 0.45, 0.9, DOOR_W, 1.5)
# the gate sigil's gold ring (static; the lines inside it are in the seal GLBs)
SY = GATE_Y - 0.1
wl.vring('gold', SIGIL[0], SY, SIGIL[1], 3.35, 3.95, 36)
wl.vring('wall_dark', SIGIL[0], SY + 0.04, SIGIL[1], 0, 3.35, 36)
# the leak: a dark crack from the sigil down to the steps
for (xa, za, xb, zb, w0, w1) in ((1.3, 5.8, 2.4, 3.4, 0.34, 0.22), (2.4, 3.4, 1.9, 0.9, 0.22, 0.08), (-2.9, 11.7, -4.4, 13.6, 0.24, 0.06)):
    wl.vstrip('ground', CX + xa, za, CX + xb, zb, SY - 0.03, w0, w1)
# four great chains from the sigil to the pylons; the lower right one has snapped and hangs
CH_Y = GATE_Y - 0.35
for (sx, sz) in ((-1, 1), (1, 1), (-1, -1), (1, -1)):
    a = (CX + sx * 3.2, CH_Y, SIGIL[1] + sz * 2.3)
    b = (CX + sx * 9.0, CH_Y, SIGIL[1] + (4.0 if sz > 0 else -6.2))
    wl.obox('gold', (b[0] - sx * 0.1, CH_Y - 0.25, b[2]), (b[0] + sx * 0.25, CH_Y - 0.25, b[2]), 0.9, 0.9)
    if (sx, sz) == (1, -1):
        wl.chain('bronze', [b, (b[0] - 0.4, CH_Y, 0.95)], link=0.8, w=0.4, d=0.16)
        wl.chain('bronze', [a, (a[0] + 0.5, CH_Y, a[2] - 2.2)], link=0.8, w=0.4, d=0.16)
    else:
        wl.chain('bronze', [a, b], link=0.8, w=0.4, d=0.16)


def guardian(x, y, broken):
    """colossal hooded guardian resting its hands on a sword, facing south. Simple masses only."""
    wl.box('wall', x, y, 0, 1.3, 3.6, 2.5)
    wl.box('stone', x, y + 0.15, 1.3, 7.2, 2.9, 1.9, top=0.72)  # robe
    if not broken:
        wl.box('stone', x, y + 0.15, 7.2, 8.5, 3.3, 1.7, top=0.78)  # shoulders
        wl.cyl('stone', x, y + 0.05, 8.5, 10.0, 0.85, 0.62, 6, phase=pi / 6)  # hooded head
        wl.cyl('stone', x, y + 0.2, 10.0, 10.7, 0.62, 0.0, 6, phase=pi / 6)
    else:
        wl.box('stone', x - 0.5, y + 0.15, 7.2, 8.3, 2.0, 1.6, top=0.5, tilt=10)  # one shoulder left
        wl.cyl('stone', x + 2.6, y - 0.9, 0.0, 1.3, 0.85, 0.7, 6, phase=0.4)  # the head on the ground (inside the wall band)
    # forearms + sword, point down on the plinth
    wl.box('stone', x, y - 0.95, 5.6, 6.5, 1.5, 0.7, top=0.85)
    wl.obox('bronze', (x, y - 1.05, 5.6), (x, y - 1.05, 1.35), 0.5, 0.16)
    wl.obox('gold', (x - 0.85, y - 1.05, 5.75), (x + 0.85, y - 1.05, 5.75), 0.2, 0.26)


guardian(6.6, 45.95, False)
guardian(41.4, 45.95, True)

# ---------------------------------------------------------------------------
# props
# ---------------------------------------------------------------------------
pr = B('arena_props')
for (x, y, yaw, ln, dp, h) in COVER:
    # a fallen seal slab on a plinth with a broken corner block (same footprint as its collider)
    pr.box('wall', x, y, 0, h * 0.5, ln * 0.92, dp * 0.82, yaw=yaw)
    pr.box('stone', x, y, h * 0.5, h, ln, dp, yaw=yaw, top=0.95)
    ca, sa = cos(radians(yaw)), sin(radians(yaw))
    pr.box('wall', x + ca * (ln / 2 + 0.45) + sa * 0.3, y + sa * (ln / 2 + 0.45) - ca * 0.3, 0, 0.4, 0.8, 0.7, yaw=yaw + 30, top=0.8)
for (x, y) in BRAZIERS:
    s = 1.3 if y > 40 else 1.0
    pr.cyl('wall', x, y, 0, 0.35 * s, 0.6 * s, 0.48 * s, 8)
    pr.cyl('bronze', x, y, 0.35 * s, 1.2 * s, 0.2 * s, 0.13 * s, 6, cap=False)
    pr.cyl('bronze', x, y, 1.2 * s, 1.62 * s, 0.2 * s, 0.66 * s, 8, cap=True)
    pr.cyl('gold', x, y, 1.62 * s, 1.7 * s, 0.68 * s, 0.68 * s, 8, cap=False)
    pr.cyl('flame', x, y, 1.62 * s, 2.75 * s, 0.5 * s, 0.0, 6)
    pr.cyl('flame_core', x, y, 1.62 * s, 2.2 * s, 0.28 * s, 0.0, 5, phase=0.5)
# the altar of the seal keepers at the spawn side (inside the south wall band): table, stele with a small gold seal, two flames
AX, AY = CX, 1.75
pr.box('wall', AX, AY, 0, 0.35, 5.2, 2.1)
pr.box('stone', AX, AY + 0.25, 0.35, 1.3, 3.4, 1.1, top=0.92)
pr.box('stone_pale', AX, AY - 0.75, 0.35, 5.2, 2.3, 0.5, top=0.8)
# (the stele faces north towards the arena: its sigil is drawn on its north face)
for i in range(20):
    t0, t1 = 2 * pi * i / 20, 2 * pi * (i + 1) / 20
    p = lambda r, t: (AX + r * cos(t), AY - 0.46, 3.6 + r * sin(t))
    pr.face('gold', [p(0.55, t0), p(0.8, t0), p(0.8, t1), p(0.55, t1)])
for sx in (-1, 1):
    pr.cyl('bronze', AX + sx * 2.05, AY + 0.2, 0.35, 1.5, 0.22, 0.34, 6)
    pr.cyl('flame', AX + sx * 2.05, AY + 0.2, 1.5, 2.2, 0.26, 0.0, 5)
# rubble along the walls (visual only: small, hugging the wall line)
for _ in range(34):
    side = random.randint(0, 3)
    c = random.uniform(4, 44)
    off = random.uniform(2.9, 3.5)
    x, y = [(c, off), (off, c), (SIZE - off, c), (c, SIZE - off - 0.9)][side]
    if side == 3 and 14 < c < 34:
        continue
    if abs(x - 24) < 6 and y < 10:
        continue
    s = random.uniform(0.22, 0.5)
    pr.box(random.choice(['wall', 'wall_dark', 'stone']), x, y, 0, s * random.uniform(0.5, 0.9), s * 1.6, s * 1.2,
           yaw=random.uniform(0, 180), top=random.uniform(0.6, 0.95))
# two fallen column drums near the gate pylons (colliders in arena.ts)
for sx in (-1, 1):
    x, y = CX + sx * 15.5, 40.5
    M = Matrix.Translation((x, y, 0.55)) @ Matrix.Rotation(radians(90), 4, 'Y') @ Matrix.Rotation(radians(20 * sx), 4, 'X')
    n0 = len(pr.verts)
    pr.cyl('stone', 0, 0, -1.3, 1.3, 0.55, 0.55, 8)
    pr.verts[n0:] = [tuple(M @ Vector(v)) for v in pr.verts[n0:]]

MESH = {b.name: b.finish() for b in (fl, wl, pr)}
for state in ('calm', 'bright', 'unstable'):
    sb = build_seal('seal_' + state)
    sb.name = 'arena_seal_' + state
    MESH[sb.name] = sb.finish()

# ---------------------------------------------------------------------------
# export
# ---------------------------------------------------------------------------
os.makedirs(OUT_DIR, exist_ok=True)
scene = bpy.context.scene
CONV = Matrix.Rotation(pi, 4, 'Z')
total = 0
used = set()
for name, me in MESH.items():
    ex = me.copy()
    ex.transform(CONV)
    ob = bpy.data.objects.new(name, ex)
    scene.collection.objects.link(ob)
    bpy.ops.object.select_all(action='DESELECT')
    ob.select_set(True)
    bpy.context.view_layer.objects.active = ob
    path = os.path.join(OUT_DIR, name + '.glb')
    bpy.ops.export_scene.gltf(filepath=path, export_format='GLB', use_selection=True, export_apply=True, export_yup=True,
                              export_cameras=False, export_lights=False, export_animations=False, export_extras=False,
                              export_texcoords=False, export_normals=True, export_materials='EXPORT')
    bpy.data.objects.remove(ob)
    bpy.data.meshes.remove(ex)
    lo = [min(v.co[i] for v in me.vertices) for i in range(3)]
    hi = [max(v.co[i] for v in me.vertices) for i in range(3)]
    tris = len(me.loop_triangles)
    total += tris
    used |= {m.name for m in me.materials}
    print('EXPORT %-20s tris %5d  mats %2d  bytes %7d  world min (%.2f, %.2f, %.2f) max (%.2f, %.2f, %.2f)' % (
        name, tris, len(me.materials), os.path.getsize(path), lo[0], lo[2], lo[1], hi[0], hi[2], hi[1]))
print('TOTAL tris', total, ' materials', len(used))
