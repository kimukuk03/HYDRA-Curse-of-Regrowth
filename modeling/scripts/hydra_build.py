# HYDRA: CURSE OF REGROWTH - procedural hydra parts -> GLB (Phase 29: smooth lofted forms + scale atlas, see make_materials).
#
#   "C:\Program Files\Blender Foundation\Blender 5.3\blender.exe" -b --factory-startup -P modeling/scripts/hydra_build.py
#   options after "--":  --norender   skip the check renders (modeling/renders/hydra_check_*.png)
#                         --nonormal   safe variant: no normal map        --flat   safest: Phase 28 flat palette material on every part
#
#                         --out <dir>  trial build into <dir> (GLBs + json + check renders), the game's files stay untouched
#
# Phase 32 (shapes only; names, pivots, axes, unit sizes, materials and the atlas are unchanged): per-element skulls with
# brow shelf / eye sockets / cheeks / nose, bigger teeth, a nape hood over the neck joint, new horn rhythms; neck links =
# near-constant core + chevron dorsal shield + staggered flank shields + narrow belly stripe; body = deeper chest with
# banded belly armour, outer shoulder masses with bone spikes, collars along the new neck directions, heavier forelegs.
# TO GO BACK to the Phase 31 parts: copy .tools/out/M/before/hydra/* over assets/models/hydra/ (and
# .tools/out/M/before/hydra_build.py over this file).
#
# Re-runnable: everything is generated from code, nothing is read from disk.
#
# AXES
#   Design space (this file): X = creature's right, Y = FORWARD / along the part, Z = up. Right-handed.
#   Before export every mesh is turned 180 deg about Z. Decentraland reads a Blender export as
#   DCL = (-bx, bz, -by), so the result in the scene is
#       DCL local +X = design X (right),  +Y = design Z (up),  +Z = design Y (forward / along).
#   i.e. every part points along DCL local +Z with its dorsal side on +Y  ->  Quaternion.lookRotation(dir, up).
#   (In raw glTF coordinates the parts point along +Z too; glTF x = -design x.)
#
# PARTS (origins)
#   hydra_body.glb        origin on the ground under the body centre (HYDRA.body), faces +Z local
#   hydra_tailseg/tip.glb unit tail links (start at the origin, run to z = 1, radius 1), chained by the view
#   hydra_leg_<fl|fr|bl|br>.glb  legs in BODY space (same origin as the body) so the view can step them
#   hydra_wound_<el>.glb  one-sided gash (damage mark) on the local +Y side of a neck of radius 1 around local Z;  hydra_icon_<el>.glb  seal icon in local XY
#   hydra_neck_<el>.glb   one segment: starts at the origin, runs to z = 1, radius 1 (scaled per segment in code)
#   hydra_head_<el>.glb   origin = neck joint (head base), snout towards +Z
#   hydra_jaw_<el>.glb    origin = jaw hinge (JAW_HINGE in head space), opens by rotating about local X
#   hydra_cap_flesh/char  stump cap: origin at the cut, bulges towards +Z, radius 1
#   hydra_ring_<el>.glb   flat ring of radius 1 in the local XY plane (normal = Z)
#   hydra_heart.glb       origin at the centre, radius ~1
#
# One 64x32 palette texture (base colour + emissive) and one material are shared by every part: each face's UVs
# sit in the middle of one palette cell, so there is one draw call per entity and no visible texturing work.
import bpy, bmesh, os, sys, json, struct, tempfile, random
from math import sin, cos, pi, radians, sqrt
from mathutils import Vector as V, Matrix

HERE = os.path.dirname(os.path.abspath(__file__))
PROJECT = os.path.dirname(os.path.dirname(HERE))
OUT_DIR = os.path.join(PROJECT, 'assets', 'models', 'hydra')
RENDER_DIR = os.path.join(PROJECT, 'modeling', 'renders')
ARGS = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
if '--out' in ARGS:  # Phase 32: `-- --out <dir>` = trial build: GLBs, hydra_parts.json and check renders go to <dir>, the game's files are untouched
    OUT_DIR = RENDER_DIR = os.path.abspath(ARGS[ARGS.index('--out') + 1])
os.makedirs(OUT_DIR, exist_ok=True)
os.makedirs(RENDER_DIR, exist_ok=True)

X, Y, Z = V((1, 0, 0)), V((0, 1, 0)), V((0, 0, 1))
random.seed(7)

# ---------------------------------------------------------------------------
# palette: name -> (base sRGB, emissive sRGB)
# ---------------------------------------------------------------------------
K = (0, 0, 0)
# Phase 28 art direction: no checkerboards. Every part is coloured by REGION (dark dorsal plates, mid flanks, light
# segmented belly, a lighter "rim" on the free edge of every plate so the silhouette has lit edges at night).
PAL = [
    ('fire_dk', (0.22, 0.05, 0.035), (0.03, 0.006, 0.004)), ('fire_md', (0.47, 0.11, 0.06), (0.09, 0.018, 0.01)), ('fire_belly', (0.72, 0.36, 0.17), (0.13, 0.055, 0.02)),
    ('fire_glow', (1.0, 0.5, 0.12), (1.0, 0.36, 0.04)),
    ('ice_dk', (0.15, 0.29, 0.44), (0.012, 0.03, 0.05)), ('ice_md', (0.40, 0.62, 0.78), (0.04, 0.08, 0.11)), ('ice_belly', (0.84, 0.93, 0.98), (0.08, 0.11, 0.13)),
    ('ice_glow', (0.7, 0.95, 1.0), (0.3, 0.8, 1.0)),
    ('ltn_dk', (0.15, 0.09, 0.33), (0.02, 0.01, 0.05)), ('ltn_md', (0.34, 0.21, 0.60), (0.06, 0.03, 0.12)), ('ltn_belly', (0.60, 0.49, 0.82), (0.09, 0.06, 0.15)),
    ('ltn_glow', (0.85, 0.6, 1.0), (0.66, 0.3, 1.0)),
    # hydra hide: scale black-teal #282F35, lighter flank, pale bone belly
    ('body_dk', (0.157, 0.184, 0.208), (0.012, 0.016, 0.02)), ('body_md', (0.25, 0.33, 0.35), (0.028, 0.04, 0.044)), ('body_belly', (0.62, 0.58, 0.45), (0.07, 0.065, 0.05)),
    ('body_glow', (0.7, 0.1, 0.15), (0.75, 0.04, 0.1)),
    ('bone', (0.84, 0.78, 0.64), (0.05, 0.045, 0.035)), ('bone_dk', (0.50, 0.45, 0.36), (0.02, 0.018, 0.014)),
    # sealed = petrified: dead greys, no glow at all
    ('char', (0.15, 0.15, 0.155), K), ('char2', (0.27, 0.27, 0.28), K),
    ('ember', (0.42, 0.42, 0.43), K),  # (name kept) pale stone of a sealed cut face
    ('flesh', (0.52, 0.06, 0.09), (0.12, 0.0, 0.01)), ('flesh_dk', (0.27, 0.03, 0.06), K),
    ('mouth', (0.16, 0.02, 0.03), K),
    ('white_hot', (1.0, 0.97, 0.85), (1.0, 0.93, 0.75)),
    ('heart', (0.62, 0.03, 0.09), (0.55, 0.02, 0.06)), ('heart_vein', (1.0, 0.55, 0.6), (1.0, 0.4, 0.5)),
    ('heart_dk', (0.25, 0.02, 0.05), (0.1, 0.0, 0.02)),
    ('fire_mouth', (0.55, 0.12, 0.03), (0.5, 0.11, 0.01)), ('ice_mouth', (0.2, 0.5, 0.65), (0.1, 0.36, 0.5)),
    ('ltn_mouth', (0.38, 0.18, 0.6), (0.3, 0.1, 0.5)),
    # Phase 28 additions
    ('body_rim', (0.40, 0.51, 0.53), (0.055, 0.075, 0.08)), ('body_belly2', (0.46, 0.43, 0.34), (0.045, 0.042, 0.033)),
    ('fire_rim', (0.74, 0.25, 0.10), (0.16, 0.045, 0.015)), ('fire_belly2', (0.54, 0.24, 0.11), (0.09, 0.035, 0.015)),
    ('ice_rim', (0.72, 0.88, 0.96), (0.09, 0.14, 0.17)), ('ice_belly2', (0.62, 0.79, 0.90), (0.06, 0.09, 0.11)),
    ('ltn_rim', (0.58, 0.44, 0.88), (0.11, 0.07, 0.19)), ('ltn_belly2', (0.44, 0.34, 0.66), (0.07, 0.045, 0.11)),
    ('stone_lt', (0.42, 0.42, 0.43), K),
]
PCOLS, PROWS, CELL = 8, 8, 8
PI = {n: i for i, (n, _, _) in enumerate(PAL)}


def C(name):
    return PI[name]


ELP = {
    'fire': dict(dk=C('fire_dk'), md=C('fire_md'), belly=C('fire_belly'), belly2=C('fire_belly2'), rim=C('fire_rim'), glow=C('fire_glow'), mouth=C('fire_mouth'), seam=C('fire_mouth')),
    'ice': dict(dk=C('ice_dk'), md=C('ice_md'), belly=C('ice_belly'), belly2=C('ice_belly2'), rim=C('ice_rim'), glow=C('ice_glow'), mouth=C('ice_mouth'), seam=C('ice_mouth')),
    'lightning': dict(dk=C('ltn_dk'), md=C('ltn_md'), belly=C('ltn_belly'), belly2=C('ltn_belly2'), rim=C('ltn_rim'), glow=C('ltn_glow'), mouth=C('ltn_mouth'), seam=C('ltn_mouth')),
    # sealed: petrified, dead grey, no glow
    'char': dict(dk=C('char'), md=C('char2'), belly=C('char2'), belly2=C('char'), rim=C('stone_lt'), glow=C('char'), mouth=C('char'), seam=C('char')),
    # the common trunk / neck base that cannot be damaged, and the SLEEPING hydra: body hide, no glow, heavy plates
    'hard': dict(dk=C('body_dk'), md=C('body_md'), belly=C('body_belly2'), belly2=C('body_md'), rim=C('body_rim'), glow=C('body_dk'), mouth=C('char'), seam=C('body_dk')),
}


# ---------------------------------------------------------------------------
# Phase 29 materials. Two materials, both plain glTF 2.0 core (+ KHR_materials_emissive_strength as before):
#   HydraSkin (FULL): 512 atlas = 8 x 8 palette cells, each cell holds 3 x 3 periods of that colour's surface pattern
#       (overlapping scales / belly bands / flat), a matching normal map and an emissive map (flat cell emission +
#       glowing creases: lava cracks, frost veins, storm channels). Faces with pattern coordinates are mapped into
#       the middle 2 x 2 periods of their cell (half a period of margin against mip bleeding); all other faces sit on
#       the cell centre exactly as in Phase 28.
#   HydraPalette (LITE): the Phase 28 look (tiny flat palette + emissive), for the small glow parts.
# Options:  --nonormal  = FULL without the normal map (safe variant),  --flat = everything on the LITE material.
# ---------------------------------------------------------------------------
ATLAS = 512
NO_NORMAL = '--nonormal' in ARGS
ALL_LITE = '--flat' in ARGS
SCALE_CELLS = {'fire_dk': 1.0, 'fire_md': 1.0, 'fire_rim': 0.8, 'ice_dk': 1.0, 'ice_md': 1.0, 'ice_rim': 0.8, 'ltn_dk': 1.0, 'ltn_md': 1.0,
               'ltn_rim': 0.8, 'body_dk': 1.0, 'body_md': 1.0, 'body_rim': 0.8, 'char': 0.8, 'char2': 0.8, 'stone_lt': 0.6}
BELLY_CELLS = ('fire_belly', 'fire_belly2', 'ice_belly', 'ice_belly2', 'ltn_belly', 'ltn_belly2', 'body_belly', 'body_belly2')
# glowing creases (emissive, opaque): palette name -> colour
CRACK = {'fire_dk': (0.85, 0.26, 0.03), 'fire_md': (0.42, 0.11, 0.012), 'fire_rim': (0.5, 0.14, 0.015),
         'ice_md': (0.10, 0.30, 0.40), 'ice_dk': (0.10, 0.34, 0.48), 'ltn_dk': (0.38, 0.16, 0.62), 'ltn_md': (0.16, 0.07, 0.3)}


def _patterns(n):
    """Per-cell pattern arrays (n x n px = 3 x 3 periods): kind -> (albedo factor, height, crease mask)."""
    import numpy as np
    xs = (np.arange(-1, n + 1) + 0.5) / n * 3.0
    U, W = np.meshgrid(xs, xs)
    fu, fv = U % 1.0, W % 1.0
    h1 = np.zeros_like(fu)
    h2 = np.zeros_like(fu)
    for (cx, cy) in ((0.5, 0.5), (0, 0), (1, 0), (0, 1), (1, 1), (0.5, -0.5), (0.5, 1.5), (0, 2), (1, 2), (-0.5, 0.5), (1.5, 0.5)):
        dx, dy = (fu - cx) / 0.6, (fv - cy) / 0.46
        hi = np.clip(1 - (dx * dx + dy * dy), 0, 1) ** 0.55 * (0.8 + 0.2 * np.clip(dy, -1, 1))
        h2 = np.maximum(h2, np.minimum(h1, hi))
        h1 = np.maximum(h1, hi)
    crease = 1 - np.clip((h1 - h2) / 0.16, 0, 1)
    scale = (0.76 + 0.32 * h1 - 0.26 * crease, h1 - 0.35 * crease, crease ** 3.0)
    d = 0.5 - np.abs(fv - 0.5)
    bc = 1 - np.clip(d / 0.07, 0, 1)
    bh = np.clip(d / 0.22, 0, 1) ** 0.6
    belly = (0.86 + 0.16 * bh - 0.13 * bc + 0.05 * (fv - 0.5), bh * 0.6, bc)
    one = np.ones_like(fu)
    return {'scale': scale, 'belly': belly, 'flat': (one, one, one * 0)}


def _save(name, arr, tmp, jpeg=False, noncolor=False, quality=86):
    """arr: (h, w, 3) floats 0..1, row 0 at the bottom -> image saved to disk, re-loaded (so the exporter keeps the format)."""
    import numpy as np
    h, w = arr.shape[0], arr.shape[1]
    img = bpy.data.images.new(name, w, h, alpha=False)
    px = np.ones((h, w, 4), dtype=np.float32)
    px[:, :, :3] = np.clip(arr, 0, 1)
    if noncolor:
        img.colorspace_settings.name = 'Non-Color'
    img.pixels.foreach_set(px.ravel())
    path = os.path.join(tmp, name + ('.jpg' if jpeg else '.png'))
    img.filepath_raw = path
    img.file_format = 'JPEG' if jpeg else 'PNG'
    try:
        img.save(filepath=path, quality=quality)
    except TypeError:
        img.save()
    bpy.data.images.remove(img)
    img = bpy.data.images.load(path)
    img.name = name
    if noncolor:
        img.colorspace_settings.name = 'Non-Color'
    img.pack()
    return img


def make_materials():
    import numpy as np
    tmp = tempfile.mkdtemp(prefix='hydra_pal_')
    n = ATLAS // PCOLS
    pats = _patterns(n)
    base = np.zeros((ATLAS, ATLAS, 3), dtype=np.float32)
    emis = np.zeros((ATLAS, ATLAS, 3), dtype=np.float32)
    nrm = np.zeros((ATLAS, ATLAS, 3), dtype=np.float32)
    nrm[:, :] = (0.5, 0.5, 1.0)
    lb = np.zeros((PROWS * CELL, PCOLS * CELL, 3), dtype=np.float32)
    le = np.zeros_like(lb)
    for idx, (name, col, em) in enumerate(PAL):
        cx, cy = idx % PCOLS, idx // PCOLS
        lb[cy * CELL:(cy + 1) * CELL, cx * CELL:(cx + 1) * CELL] = col
        le[cy * CELL:(cy + 1) * CELL, cx * CELL:(cx + 1) * CELL] = em
        kind, k = ('scale', SCALE_CELLS[name]) if name in SCALE_CELLS else (('belly', 1.0) if name in BELLY_CELLS else ('flat', 0.0))
        fac, hgt, crease = pats[kind]
        f = 1 + (fac - 1) * k
        sl = (slice(cy * n, (cy + 1) * n), slice(cx * n, (cx + 1) * n))
        c = np.array(col, dtype=np.float32)
        base[sl] = c[None, None, :] * f[1:-1, 1:-1, None]
        e = np.array(em, dtype=np.float32)[None, None, :] * np.ones((n, n, 1), dtype=np.float32)
        if name in CRACK:
            e = e + np.array(CRACK[name], dtype=np.float32)[None, None, :] * crease[1:-1, 1:-1, None]
        emis[sl] = e
        if kind != 'flat':
            gy, gx = np.gradient(hgt)
            s = 5.0 * k
            nx, ny, nz = -gx * s, -gy * s, np.ones_like(gx)
            ln = np.sqrt(nx * nx + ny * ny + nz * nz)
            nrm[sl] = np.stack([nx / ln * 0.5 + 0.5, ny / ln * 0.5 + 0.5, nz / ln * 0.5 + 0.5], axis=-1)[1:-1, 1:-1]
    out = {}
    for which in ('full', 'lite'):
        mat = bpy.data.materials.new('HydraSkin' if which == 'full' else 'HydraPalette')
        mat.use_nodes = True
        nt = mat.node_tree
        bsdf = next(nd for nd in nt.nodes if nd.type == 'BSDF_PRINCIPLED')
        t1 = nt.nodes.new('ShaderNodeTexImage')
        t2 = nt.nodes.new('ShaderNodeTexImage')
        if which == 'full':
            t1.image = _save('hydra_skin_base', base, tmp, jpeg=True)
            t2.image = _save('hydra_skin_emis', emis, tmp, jpeg=True)
            if not NO_NORMAL:
                t3 = nt.nodes.new('ShaderNodeTexImage')
                t3.image = _save('hydra_skin_normal', nrm, tmp, jpeg=True, noncolor=True, quality=74)
                nm = nt.nodes.new('ShaderNodeNormalMap')
                nt.links.new(t3.outputs['Color'], nm.inputs['Color'])
                nt.links.new(nm.outputs['Normal'], bsdf.inputs['Normal'])
        else:
            t1.image = _save('hydra_pal_base', lb, tmp)
            t2.image = _save('hydra_pal_emis', le, tmp)
            t1.interpolation = 'Closest'
            t2.interpolation = 'Closest'
        nt.links.new(t1.outputs['Color'], bsdf.inputs['Base Color'])
        nt.links.new(t2.outputs['Color'], bsdf.inputs['Emission Color'])
        bsdf.inputs['Emission Strength'].default_value = 2.5
        bsdf.inputs['Roughness'].default_value = 0.6
        bsdf.inputs['Metallic'].default_value = 0.05
        out[which] = mat
    return out


# ---------------------------------------------------------------------------
# mesh helpers
# ---------------------------------------------------------------------------
class Mesh:
    def __init__(self):
        self.bm = bmesh.new()
        self.col = self.bm.faces.layers.int.new('col')
        self.sm = self.bm.faces.layers.int.new('sm')
        self.hp = self.bm.faces.layers.int.new('hp')
        self.pat = self.bm.loops.layers.uv.new('pat')

    def v(self, p):
        return self.bm.verts.new(p)

    def f(self, vs, c, smooth=False, pcs=None):
        try:
            fc = self.bm.faces.new(vs)
        except ValueError:
            return
        fc[self.col] = c
        fc[self.sm] = 1 if smooth else 0
        if pcs is not None:
            fc[self.hp] = 1
            for l, pc in zip(fc.loops, pcs):
                l[self.pat].uv = pc

    def f_out(self, vs, c, inside, smooth=False, pcs=None):
        """Face wound so that its normal points away from `inside`."""
        a, b, d = vs[0].co, vs[1].co, vs[2].co
        nrm = (b - a).cross(d - a)
        cen = V((0, 0, 0))
        for q in vs:
            cen += q.co
        cen /= len(vs)
        if nrm.dot(cen - V(inside)) < 0:
            vs = list(reversed(vs))
            if pcs is not None:
                pcs = list(reversed(pcs))
        self.f(vs, c, smooth, pcs)


def lerp(a, b, t):
    return a + (b - a) * t


def sstep(a, b, x):
    t = min(1.0, max(0.0, (x - a) / (b - a)))
    return t * t * (3 - 2 * t)


def _cr(p0, p1, p2, p3, t):
    t2, t3 = t * t, t * t * t
    return 0.5 * ((2 * p1) + (p2 - p0) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 + (3 * p1 - p0 - 3 * p2 + p3) * t3)


def interp(xs, ys, x):
    if x <= xs[0]:
        return ys[0]
    for i in range(len(xs) - 1):
        if x <= xs[i + 1]:
            return lerp(ys[i], ys[i + 1], (x - xs[i]) / (xs[i + 1] - xs[i]))
    return ys[-1]


def interp_s(xs, ys, x):
    """Smooth (Catmull-Rom) version of interp."""
    if x <= xs[0]:
        return ys[0]
    if x >= xs[-1]:
        return ys[-1]
    for i in range(len(xs) - 1):
        if x <= xs[i + 1]:
            return _cr(ys[max(i - 1, 0)], ys[i], ys[i + 1], ys[min(i + 2, len(ys) - 1)], (x - xs[i]) / (xs[i + 1] - xs[i]))
    return ys[-1]


def scute(M, c, n, along, w, l, lift, col, edge):
    """Overlapping shield plate lying on a surface: domed, embedded at the front, its pointed free rear edge (towards
    `along`) lifted by `lift`; the under-cut of the free edge gets the `edge` colour (the lit rim). 40 triangles."""
    c, n, along = V(c), V(n).normalized(), V(along)
    along = (along - n * along.dot(n)).normalized()
    side = n.cross(along)
    N = 8
    outer, mid, under = [], [], []
    for j in range(N):
        a = 2 * pi * j / N
        ca, sa = cos(a), sin(a)
        x = ca * w * 0.5 * (1 - 0.4 * max(0.0, sa))
        y = sa * l * 0.5 * (1.12 if sa > 0 else 0.9)
        k = (sa + 1) * 0.5
        hz = lerp(-0.07, lift * 0.8, k * k)
        outer.append(c + side * x + along * y + n * hz)
        mid.append(c + side * x * 0.55 + along * y * 0.5 + n * (lerp(0.0, lift * 0.7, k) + lift * 0.42))
        under.append(c + side * x * 0.7 + along * (y * 0.7 - 0.05 * l) + n * (hz - 0.14 - 0.1 * lift))
    top = M.v(c + n * lift * 0.95 + along * l * 0.05)
    vm = [M.v(p) for p in mid]
    vo = [M.v(p) for p in outer]
    vo2 = [M.v(p) for p in outer]
    vu = [M.v(p) for p in under]
    q = c - n * 0.3
    for j in range(N):
        j2 = (j + 1) % N
        M.f_out([top, vm[j], vm[j2]], col, q, True)
        M.f_out([vm[j], vo[j], vo[j2], vm[j2]], col, q, True)
        M.f_out([vo2[j], vu[j], vu[j2], vo2[j2]], edge, c + n * lift, False)


def shell(M, pts, col, rim, under, inward, drop=0.12, side_col=None, pscale=(0.9, 0.7)):
    """Phase 32: free-form overlapping armour plate. pts[k][j] = grid of points, row k = 0 is the FREE edge (rim colour,
    with a shadowed under-cut below it), the last row is tucked under the next plate. inward(p) = unit vector into the
    body at p. Smooth outer face, hard under-cut and side edges."""
    K, J = len(pts), len(pts[0])
    G = [[V(p) for p in row] for row in pts]
    cen = V((0, 0, 0))
    for row in G:
        for p in row:
            cen += p
    cen /= K * J
    deep = cen + inward(cen) * 1.0
    vs = [[M.v(p) for p in row] for row in G]
    for k in range(K - 1):
        for j in range(J - 1):
            c = rim if k == 0 else (col(k, j) if callable(col) else col)
            pcs = [(j * pscale[0], k * pscale[1]), ((j + 1) * pscale[0], k * pscale[1]), ((j + 1) * pscale[0], (k + 1) * pscale[1]), (j * pscale[0], (k + 1) * pscale[1])]
            M.f_out([vs[k][j], vs[k][j + 1], vs[k + 1][j + 1], vs[k + 1][j]], c, deep, True, pcs)
    e = [M.v(p) for p in G[0]]
    u = [M.v(G[0][j].lerp(G[1][j], 0.3) + inward(G[0][j]) * drop) for j in range(J)]
    for j in range(J - 1):
        M.f_out([e[j], e[j + 1], u[j + 1], u[j]], under, cen)
    sc = side_col if side_col is not None else (col(1, 0) if callable(col) else col)
    for j in (0, J - 1):
        a = [M.v(G[k][j]) for k in range(K)]
        b = [M.v(G[k][j] + inward(G[k][j]) * drop) for k in range(K)]
        for k in range(K - 1):
            M.f_out([a[k], a[k + 1], b[k + 1], b[k]], sc, cen)


def fin(M, base, tip, thick, chord, col, col_tip, up=None):
    """Dorsal blade (thin across, `chord` long along the spine), swept back, dark with a lighter upper half."""
    base, tip = V(base), V(tip)
    mid = base.lerp(tip, 0.5) + (tip - base).cross(X).normalized() * 0.0
    tube(M, [base, mid], [(thick, chord), (thick * 0.75, chord * 0.62)], 6, up if up is not None else Y,
         (lambda k, j: col if k == 0 else col_tip), tip=tip, a0=0, smooth=True, sub=2, endsub=2)


def blob(M, c, r, col, sides=7, up=Z, pat=None):
    """Rounded mass (shoulder / hip): ellipsoid along Y with radii r = (x, y, z). col = index or fn(station, side)."""
    c = V(c)
    ys = [-0.62, 0.0, 0.62]
    ks = [0.78, 1.0, 0.78]
    tube(M, [c + Y * (r[1] * y) for y in ys], [(r[0] * k, r[2] * k) for k in ks], sides, up, col,
         tail=c - Y * r[1], tip=c + Y * r[1], smooth=True, sub=2, ns=max(sides, 12), round_tip=True, pat=pat)


def frames(path, up):
    n = len(path)
    out = []
    u = V(up)
    for i in range(n):
        a, b = path[max(i - 1, 0)], path[min(i + 1, n - 1)]
        t = (b - a).normalized()
        u = u - t * u.dot(t)
        if u.length < 1e-4:
            u = t.orthogonal()
        u.normalize()
        s = u.cross(t)  # (s, u, t) right-handed: angle runs s -> u, faces wind outwards
        out.append((path[i], t, s, u))
    return out


def _rad3(r):
    if isinstance(r, (int, float)):
        return (r, r, r)
    if len(r) == 2:
        return (r[0], r[1], r[1])
    return tuple(r)


def tube(M, path, rads, sides=8, up=Z, col=0, a0=pi / 2, prof=None, cap0=False, cap1=False, tip=None, tail=None,
         smooth=False, zig=0.0, capcol=None, sub=1, ns=None, pat=None, round_tip=False, endsub=None, shape=None, cfa=False):
    """Loft rings along `path`. col = index or fn(station, side) (cfa: fn(station as float, angle of the face centre)).
    tip / tail = close the end towards a point. Phase 29: sub > 1 resamples path and radii with Catmull-Rom (smooth
    organic forms from the same station tables), ns = real number of sides, shape(a, rs, ru, rd, t) -> (x, z) = free
    cross-section, pat = (period round, period along) in mesh units: scale-pattern coordinates for the atlas,
    round_tip = hemispherical instead of pointed ends, endsub = rings in an end."""
    path = [V(p) for p in path]
    n = len(path)
    R = [_rad3(r) for r in rads]
    ns = ns or sides
    if sub > 1 and n > 1:
        dp, dr, dt = [], [], []
        for k in range(n - 1):
            i0, i3 = max(k - 1, 0), min(k + 2, n - 1)
            for i in range(sub):
                t = i / sub
                dp.append(_cr(path[i0], path[k], path[k + 1], path[i3], t))
                dr.append(tuple(max(0.004, _cr(R[i0][c], R[k][c], R[k + 1][c], R[i3][c], t)) for c in range(3)))
                dt.append(k + t)
        dp.append(path[-1])
        dr.append(R[-1])
        dt.append(float(n - 1))
    else:
        dp, dr, dt = path, R, [float(k) for k in range(n)]
    full = ([V(tail)] if tail is not None else []) + dp + ([V(tip)] if tip is not None else [])
    fr = frames(full, up)
    if tail is not None:
        fr = fr[1:]
    fr = fr[:len(dp)]
    if endsub is None:
        endsub = 1 if sub == 1 and not round_tip else (3 if round_tip else 2)
    # rings: (points, colour station, centre)
    rings = []
    for k, f in enumerate(fr):
        p, t, s, u = f
        rs, ru, rd = dr[k]
        pts = []
        for j in range(ns):
            a = a0 + 2 * pi * j / ns
            if shape:
                x, z = shape(a, rs, ru, rd, dt[k])
            else:
                kk = prof(a) if prof else 1.0
                ca, sa = cos(a), sin(a)
                x, z = ca * rs * kk, sa * (ru if sa >= 0 else rd) * kk
            pts.append(p + s * x + u * z)
        if zig and k == 0:
            pts = [pt + t * (zig if j % 2 else -zig) for j, pt in enumerate(pts)]
        rings.append((pts, dt[k], p))

    def ends(ring, endpt):
        out = []
        pts, _, cen = ring
        for i in range(1, endsub):
            s = i / endsub
            if round_tip:
                off, f = sin(s * pi / 2), cos(s * pi / 2)
            else:
                off, f = s, 1 - s
            c2 = cen.lerp(endpt, off)
            out.append(([c2 + (q - cen) * f for q in pts], None, c2))
        return out

    seq = []  # (points, station for the faces that START at this ring)
    if tail is not None:
        for r in reversed(ends(rings[0], V(tail))):
            seq.append((r[0], 0.0, r[2]))
    for i, r in enumerate(rings):
        seq.append((r[0], min(r[1], n - 1.0001) if i < len(rings) - 1 else float(n - 1), r[2]))
    if tip is not None:
        for r in ends(rings[-1], V(tip)):
            seq.append((r[0], float(n - 1), r[2]))
    # arc length + pattern coordinates
    arc = [0.0]
    for i in range(1, len(seq)):
        arc.append(arc[-1] + (seq[i][2] - seq[i - 1][2]).length)
    if pat:
        circ = sum(2 * pi * (r[0] + (r[1] + r[2]) * 0.5) * 0.5 for r in dr) / len(dr)
        NU = max(1, min(ns, round(circ / pat[0])))
        pv = [a / pat[1] for a in arc]
    cfn = col if callable(col) else (lambda k, j: col)

    def cf(st, j):
        if cfa:
            return cfn(st, a0 + 2 * pi * (j + 0.5) / ns)
        return cfn(int(st + 1e-6), int((j + 0.5) * sides / ns) % sides)

    V_ = [[M.v(pt) for pt in s_[0]] for s_ in seq]
    for i in range(len(seq) - 1):
        A, B = V_[i], V_[i + 1]
        st = seq[i][1] if seq[i][1] is not None else 0.0
        if i < len(seq) - 2 or tip is None:
            st_mid = st
        else:
            st_mid = st
        for j in range(ns):
            j2 = (j + 1) % ns
            pcs = None
            if pat:
                u0, u1 = j / ns * NU, (j + 1) / ns * NU
                pcs = [(u0, pv[i]), (u1, pv[i]), (u1, pv[i + 1]), (u0, pv[i + 1])]
            M.f([A[j], A[j2], B[j2], B[j]], cf(st_mid, j), smooth, pcs)
    if tip is not None:
        tv = M.v(V(tip))
        Rg = V_[-1]
        vt = (arc[-1] + (V(tip) - seq[-1][2]).length) / pat[1] if pat else 0
        for j in range(ns):
            pcs = [(j / ns * NU, pv[-1]), ((j + 1) / ns * NU, pv[-1]), ((j + 0.5) / ns * NU, vt)] if pat else None
            M.f([Rg[j], Rg[(j + 1) % ns], tv], cf(float(n - 1), j), smooth, pcs)
    elif cap1:
        M.f(V_[-1], capcol if capcol is not None else cf(float(n - 1), 0), False)
    if tail is not None:
        tv = M.v(V(tail))
        Rg = V_[0]
        vt = -(V(tail) - seq[0][2]).length / pat[1] if pat else 0
        for j in range(ns):
            pcs = [((j + 1) / ns * NU, pv[0]), (j / ns * NU, pv[0]), ((j + 0.5) / ns * NU, vt)] if pat else None
            M.f([Rg[(j + 1) % ns], Rg[j], tv], cf(0.0, j), smooth, pcs)
    elif cap0:
        M.f(list(reversed(V_[0])), capcol if capcol is not None else cf(0.0, 0), False)
    return V_


def spike(M, base, tip, r, sides=4, col=0, up=Z, mid=None, col_tip=None):
    """Faceted cone / bent horn (Phase 28 look: crystals, shards, the small glow parts)."""
    base, tip = V(base), V(tip)
    if mid is None:
        tube(M, [base], [r], sides, up, col, tip=tip)
    else:
        ct = col if col_tip is None else col_tip
        r3 = _rad3(r)
        tube(M, [base, V(mid)], [r3, tuple(q * 0.6 for q in r3)], sides, up, (lambda k, j: col if k == 0 else ct), tip=tip)


def horn(M, pts, r0, col, col_tip=None, ns=6, sub=2, up=Z, taper=0.45, flat=None):
    """Smooth curved horn / claw / tooth through pts (last = the point). flat = (across, along) flattening factors."""
    pts = [V(p) for p in pts]
    body = pts[:-1]
    n = len(body)
    rads = []
    for i in range(n):
        r = r0 * lerp(1.0, taper, (i / (n - 1)) if n > 1 else 0.0)
        rads.append((r * flat[0], r * flat[1]) if flat else r)
    ct = col if col_tip is None else col_tip
    tube(M, body, rads, ns, up, (lambda k, j: col if k < n - 1 else ct), tip=pts[-1], smooth=True,
         sub=(sub if n > 1 else 1), endsub=2)


def ball(M, c, r, col, ns=6, up=Z):
    """Small smooth ellipsoid, long axis Y."""
    c = V(c)
    tube(M, [c - Y * r[1] * 0.6, c, c + Y * r[1] * 0.6], [(r[0] * 0.8, r[2] * 0.8), (r[0], r[2]), (r[0] * 0.8, r[2] * 0.8)], ns, up, col,
         tail=c - Y * r[1], tip=c + Y * r[1], smooth=True)


def diamond(M, c, axis, r, sides=4, col=0, up=Z):
    c, axis = V(c), V(axis)
    tube(M, [c], [r], sides, up, col, tip=c + axis, tail=c - axis)


MATS = None
REPORT = {}
MESHES = {}
# the small glow parts stay on the tiny palette material (Phase 28 look, a few kB per file)
LITE_PARTS = ('hydra_ring_', 'hydra_icon_', 'hydra_wound_', 'hydra_spineglow', 'hydra_heart', 'hydra_cap_')


def finish(M, name):
    uv = M.bm.loops.layers.uv.new('UVMap')
    M.bm.normal_update()
    for f in M.bm.faces:
        c = f[M.col]
        cx, cy = c % PCOLS, c // PCOLS
        kind = PAL[c][0] in SCALE_CELLS or PAL[c][0] in BELLY_CELLS
        if f[M.hp] and kind:
            pcs = [V((l[M.pat].uv.x, l[M.pat].uv.y)) for l in f.loops]
            cen = V((sum(p.x for p in pcs) / len(pcs), sum(p.y for p in pcs) / len(pcs)))
            # faces larger than ~1.4 periods are shrunk about their centre (pattern stretches, never bleeds)
            ext = max(max(abs(p.x - cen.x) for p in pcs), max(abs(p.y - cen.y) for p in pcs))
            if ext > 0.7:
                pcs = [cen + (p - cen) * (0.7 / ext) for p in pcs]
            off = V(((cen.x // 2) * 2, (cen.y // 2) * 2))
            for l, p in zip(f.loops, pcs):
                q = p - off
                l[uv].uv = ((cx + (min(2.46, max(-0.46, q.x)) + 0.5) / 3) / PCOLS, (cy + (min(2.46, max(-0.46, q.y)) + 0.5) / 3) / PROWS)
        else:
            # cell centre (flat colour, flat normal). A tiny non-degenerate UV patch (about 1 texel) instead of one
            # point, so that tangents for the normal map are always defined.
            u, v = (cx + 0.5) / PCOLS, (cy + 0.5) / PROWS
            nn = f.normal
            ax = max(range(3), key=lambda i: abs(nn[i]))
            ia, ib = ((1, 2), (0, 2), (0, 1))[ax]
            for l in f.loops:  # tiny planar projection: shared vertices keep shared UVs
                co = l.vert.co
                l[uv].uv = (u + max(-0.004, min(0.004, co[ia] * 0.0006)), v + max(-0.004, min(0.004, co[ib] * 0.0006)))
        f.smooth = bool(f[M.sm])
    bmesh.ops.triangulate(M.bm, faces=M.bm.faces[:])
    M.bm.loops.layers.uv.remove(M.bm.loops.layers.uv['pat'])
    M.bm.normal_update()
    me = bpy.data.meshes.new(name)
    M.bm.to_mesh(me)
    tris = len(M.bm.faces)
    M.bm.free()
    lite = ALL_LITE or any(name.startswith(p) for p in LITE_PARTS)
    me.materials.append(MATS['lite' if lite else 'full'])
    MESHES[name] = me
    REPORT[name] = dict(triangles=tris, material='HydraPalette' if lite else 'HydraSkin')
    return me


# ---------------------------------------------------------------------------
# neck segment (unit: length 1 along +Y, radius 1)
# ---------------------------------------------------------------------------
def build_neck(el):
    """ONE neck, not a chain of rings. Each link = a round tapered core (wider at the root end and reaching past both
    ends: -0.22 .. 1.14, so links nest like cups and no gap opens when the neck bends) + one overlapping, scalloped
    dorsal saddle plate with a lighter free edge + a pale banded belly + one dorsal growth. Scales, belly bands and the
    element's light (lava cracks / frost veins / storm channels between the scales) come from the atlas."""
    M = Mesh()
    P = ELP[el]
    char, hard = el == 'char', el == 'hard'

    def cf(t, a):
        # Phase 32: the banded belly is a narrow ventral stripe now (was sa < -0.62 / -0.35: half the neck was bands,
        # and from below - where the players stand - the neck read as a stack of rings); the scaled flanks wrap further down
        sa = sin(a)
        if sa < -0.84:
            return P['belly']
        if sa < -0.6:
            return P['belly2']
        return P['dk'] if sa > 0.6 else P['md']

    # Phase 32: the core barely tapers (0.94 -> 0.855, was 0.95 -> 0.8), so a chain of links is ONE tube instead of a
    # stack of cups; it still reaches past both ends (-0.22 .. 1.14) and nests. (Phase 31 values: see .tools/out/M/before)
    tube(M, [(0, y, 0) for y in (-0.22, 0.2, 0.68, 1.14)], [0.94, 0.93, 0.9, 0.855], ns=12, col=cf, cfa=True, smooth=True, pat=(0.45, 0.5))

    def inward(p):
        return V((-p.x, 0, -p.z)).normalized()

    def plate(a_lo, a_hi, nj, st, chev):
        rows = []
        for k, (y, r, w) in enumerate(st):
            row = []
            for j in range(nj + 1):
                u = j / nj * 2 - 1
                a = radians(lerp(a_lo, a_hi, j / nj))
                row.append(V((cos(a) * r, y + chev(u) * w, sin(a) * r)))
            rows.append(row)
        return rows

    # dorsal shield: a pointed plate over the back only (140 deg, was a 208 deg band). Its free edge is a chevron that
    # reaches back over the link below, so the edges of a chain run diagonally: overlapping scutes, not rings. The
    # light rim is a thin line along the free edge (rows = (y, radius, how much of the chevron))
    shell(M, plate(20, 160, 6, [(0.0, 1.1, 1.0), (0.09, 1.1, 0.95), (0.52, 1.06, 0.3), (1.0, 0.965, 0.0)], lambda u: -0.27 + 0.47 * abs(u) ** 1.2),
          P['dk'], P['rim'], P['dk'], inward, drop=0.15, side_col=P['md'])
    # flank shields, half a link further on (staggered against the dorsal row, below its edge), tucked into the next link
    for (lo, hi) in ((-58, 13), (167, 238)):
        shell(M, plate(lo, hi, 4,[(0.5, 1.045, 1.0), (0.58, 1.043, 0.9), (1.12, 0.96, 0.0)], lambda u: -0.1 + 0.18 * abs(u)),
              P['md'], P['rim'], P['dk'], inward, drop=0.13)
    # dorsal growth: what tells the necks apart from far away. Matte; lighter tip so the row reads against the sky
    yb = 0.5
    if el == 'fire':
        horn(M, [(0, yb, 0.85), (0, yb - 0.1, 1.5), (0, yb - 0.75, 1.95)], 0.27, P['dk'], P['rim'], up=Y, ns=6)
    elif el == 'ice':
        spike(M, (0, yb, 0.8), (0, yb - 0.2, 2.05), (0.1, 0.3), 4, P['rim'], Y, mid=(0, yb - 0.06, 1.5), col_tip=P['glow'] if False else P['belly'])
        for sx in (-1, 1):
            spike(M, (sx * 0.55, yb, 0.72), (sx * 1.05, yb - 0.15, 1.4), 0.12, 4, P['rim'], Y)
    elif el == 'lightning':
        horn(M, [(0, yb, 0.85), (-0.24, yb + 0.14, 1.45), (0.14, yb - 0.6, 2.0)], 0.16, P['md'], P['rim'], up=Y, ns=5)
        horn(M, [(0, yb + 0.3, 0.8), (-0.3, yb + 0.1, 1.5)], 0.11, P['md'], up=Y, ns=5)
    elif hard:
        # blunt bone knobs on the back and the flanks instead of spines
        horn(M, [(0, yb, 0.8), (0, yb - 0.25, 1.32)], 0.42, C('bone_dk'), up=Y, ns=6)
        for sx in (-1, 1):
            horn(M, [(sx * 0.72, yb, 0.52), (sx * 1.17, yb - 0.2, 0.78)], 0.3, C('bone_dk'), up=Y, ns=6)
    else:
        spike(M, (0, yb, 0.85), (0.1, yb - 0.15, 1.2), 0.2, 4, C('char2'), Y)  # broken stub
    return finish(M, 'hydra_neck_' + el)


# ---------------------------------------------------------------------------
# heads + jaws (scale 1: ~3.3 m long). Head origin = neck joint. JAW_HINGE in head space.
# ---------------------------------------------------------------------------
JAW_HINGE = V((0, 0.45, -0.32))
HEAD_SHAPE = {
    # sx / sy / sz = width / length / height, jw / jh = jaw width / depth (all as in Phase 31: the envelope is unchanged).
    # Phase 32: each element has its OWN skull profile (rs = half width, ru = crown height, z = centre line at the 7
    # stations SK_Y) and its own bone structure: brow shelf, eye socket depth, how much the snout narrows on top
    # (pinch), nostril swelling (nose), sagittal crest; teeth = (per side, radius, length factor).
    # fire = heavy and blunt (broad deep snout, big nose, thick brow, crest), frost = sleek (long narrow wedge, smooth),
    # storm = lean (pinched waist behind a hooked nose).
    'fire': dict(sx=1.14, sy=0.92, sz=1.1, jw=1.12, jh=1.5,
                 rs=[0.66, 0.96, 1.08, 0.92, 0.70, 0.64, 0.44], ru=[0.6, 0.82, 0.9, 0.68, 0.43, 0.47, 0.3], z=[0.0, 0.05, 0.1, 0.04, -0.05, -0.08, -0.12],
                 brow=0.36, socket=0.2, pinch=0.26, nose=0.3, crest=0.17, teeth=(5, 0.115, 1.2), chin=0.34),
    'ice': dict(sx=0.78, sy=1.14, sz=0.92, jw=0.86, jh=0.85,
                rs=[0.62, 0.9, 1.02, 0.84, 0.56, 0.42, 0.24], ru=[0.6, 0.8, 0.84, 0.56, 0.36, 0.3, 0.17], z=[0.0, 0.05, 0.1, 0.05, -0.04, -0.08, -0.1],
                brow=0.22, socket=0.17, pinch=0.4, nose=0.12, crest=0.0, teeth=(7, 0.07, 1.0), chin=0.2),
    'lightning': dict(sx=0.95, sy=1.02, sz=1.0, jw=0.95, jh=1.0,
                      rs=[0.6, 0.88, 1.04, 0.88, 0.5, 0.46, 0.27], ru=[0.56, 0.76, 0.86, 0.64, 0.35, 0.39, 0.21], z=[0.0, 0.05, 0.1, 0.05, -0.04, -0.11, -0.18],
                      brow=0.3, socket=0.2, pinch=0.34, nose=0.22, crest=0.09, teeth=(6, 0.09, 1.1), chin=0.26),
}
SK_Y = [-0.55, 0.0, 0.7, 1.25, 1.9, 2.6, 3.0]
SK_RS = [0.68, 0.95, 1.05, 0.9, 0.62, 0.5, 0.3]
SK_RU = [0.62, 0.8, 0.86, 0.6, 0.42, 0.36, 0.2]
SK_RD = [0.6, 0.48, 0.3, 0.22, 0.18, 0.15, 0.1]
SK_Z = [0.0, 0.05, 0.1, 0.04, -0.05, -0.1, -0.14]
LIP = 0.16  # how far the lip ridge hangs below the skull's side line (m at scale 1)


def _sq(a, rs):
    ca = cos(a)
    return rs * (abs(ca) ** 0.8) * (1 if ca >= 0 else -1)


def skull_shape(el):
    """Skull cross-section: rounded-box crown with a brow ridge; from the hinge forward the underside is a real mouth
    roof: a lip ridge along each side and an arched palate between them."""
    S = HEAD_SHAPE[el]
    brow, socket, pinch, nose, crest = S['brow'], S['socket'], S['pinch'], S['nose'], S['crest']

    def tri(v, c, w):
        return max(0.0, 1 - abs(v - c) / w)

    def sh(a, rs, ru, rd, t):
        x = _sq(a, rs)
        ca, sa = cos(a), sin(a)
        sa = 0.0 if abs(sa) < 1e-9 else sa
        if sa >= 0:
            sg = 1 if ca >= 0 else -1
            ac = abs(ca)
            z = ru * sa ** 0.85
            # Phase 32 bone structure (all of it in the 18-degree vertex grid of a 20-sided loft):
            # the snout is narrower on top than at the lips (a wedge, not a box)
            x *= 1 - pinch * sstep(3.0, 4.3, t) * sstep(0.1, 0.8, sa)
            # brow shelf over the eye: up AND out, so it shades the socket below it
            b = tri(t, 2.75, 0.95) * tri(ac, 0.6, 0.33)
            z += brow * ru * b
            x += sg * brow * 0.35 * rs * b
            # eye socket under the shelf
            x -= sg * socket * rs * tri(t, 3.15, 0.7) * tri(sa, 0.31, 0.3)
            # cheek bone / jaw muscle over the corner of the mouth (seen from above: cranium - cheeks - waist - snout)
            x += sg * S.get('cheek', 0.1) * rs * tri(t, 2.0, 0.9) * tri(sa, 0.05, 0.4)
            # nostril swellings on the nose, sagittal crest on the back of the skull
            z += nose * ru * tri(t, 5.15, 0.8) * tri(ac, 0.5, 0.4)
            z += crest * tri(t, 1.4, 1.4) * tri(ac, 0.0, 0.3)
            return x, z
        q = -sa
        m = sstep(1.1, 2.1, t)
        z_m = -(LIP + rd * 0.5) * sin(pi * min(q / 0.5, 1.0)) + (0.3 * ru + 0.04) * sstep(0.4, 1.0, q)
        return x, lerp(-rd * q, z_m, m)
    return sh


def jaw_shape(a, rs, ru, rd, t):
    x = _sq(a, rs)
    sa = sin(a)
    if sa < 0:
        return x, -rd * (-sa) ** 0.9
    return x, 0.13 * sin(pi * min(sa / 0.5, 1.0)) - 0.1 * sstep(0.4, 1.0, sa)


def build_head(el, dormant=False):
    """dormant = the SLEEPING head (lobby): same shape in the body's hide colours, eyes shut, no light, the jaw baked
    in closed (one mesh, no jaw entity). Swapped for the living head when its eyes open."""
    M = Mesh()
    P = ELP['hard'] if dormant else ELP[el]
    S = HEAD_SHAPE[el]
    sx, sy, sz = S['sx'], S['sy'], S['sz']
    bone, bone_dk, eye = (C('bone_dk'), C('bone_dk'), C('body_dk')) if dormant else (C('bone'), C('bone_dk'), C('white_hot'))
    gum = C('char2') if dormant else C('flesh')
    flesh_dk = C('char') if dormant else C('flesh_dk')
    if dormant:
        P = dict(P, glow=C('body_md'), mouth=C('char'), belly=C('body_belly2'))
    ys = [y * sy for y in SK_Y]

    def cf(t, a):
        sa = sin(a)
        if sa >= 0:
            if sa > 0.55:
                return P['dk'] if not (3.5 <= t < 4.5) else P['md']
            return P['md'] if t < 5 else P['rim']
        q = -sa
        if t < 1.5:
            return P['belly'] if q > 0.3 else P['md']
        if q < 0.3:
            return P['md'] if t < 5 else P['rim']
        if q < 0.62:
            return gum
        if t < 2.5:
            return P['glow']  # the roof of the mouth glows towards the throat
        return P['mouth'] if t < 3.6 else flesh_dk

    RS_, RU_, Z_ = S['rs'], S['ru'], S['z']
    shp = skull_shape(el)
    tube(M, [(0, ys[i], Z_[i]) for i in range(7)], [(RS_[i] * sx, RU_[i] * sz, SK_RD[i]) for i in range(7)],
         ns=20, col=cf, cfa=True, smooth=True, sub=2, shape=shp, pat=(0.3, 0.34),
         tail=(0, ys[0] - 0.32, 0.0), tip=(0, ys[6] + 0.28, Z_[6] - 0.02), round_tip=True, endsub=2)

    def skin(t, deg):
        """Point on the skull's upper surface: t = station (float), deg = 0 on the right flank .. 90 on the crown .. 180."""
        i = min(5, int(t))
        f = t - i
        x, z = shp(radians(deg), lerp(RS_[i], RS_[i + 1], f) * sx, lerp(RU_[i], RU_[i + 1], f) * sz, 0.2, t)
        return V((x, lerp(ys[i], ys[i + 1], f), lerp(Z_[i], Z_[i + 1], f) + z))

    # nape hood: one plate from the crown back over the last neck link (the neck is 0.6 thick here, the skull ~1.0), so
    # the head grows out of the neck instead of sitting on it like a ball on a stick
    hood = []
    hw = max(0.74, min(0.84, RS_[1] * sx * 0.82))
    for k, (y, rx, rz, w) in enumerate(((-0.86, hw, 0.78, 1.0), (-0.76, hw + 0.005, 0.785, 0.95), (-0.4, hw + 0.05, 0.82, 0.4),
                                        (0.12, RS_[1] * sx * 1.03, RU_[1] * sz * 1.04, 0.0))):
        row = []
        for j in range(7):
            u = j / 6 * 2 - 1
            a = radians(lerp(8, 172, j / 6))
            row.append(V((cos(a) * rx, y + (-0.16 + 0.42 * abs(u) ** 1.3) * w, (0.0 if k < 3 else Z_[1]) + sin(a) * rz)))
        hood.append(row)
    shell(M, hood, P['dk'], P['rim'], P['dk'], lambda p: V((-p.x, 0, -p.z)).normalized(), drop=0.16, side_col=P['md'])
    # glowing throat: a bowl at the back of the mouth, seen when the jaw opens (the breath comes out of it)
    tube(M, [(0, 0.78 * sy, -0.2), (0, 0.6 * sy, -0.22)], [(0.52 * sx, 0.2, 0.42), (0.4 * sx, 0.15, 0.36)], ns=8,
         col=lambda k, j: P['glow'] if k == 0 else (C('body_md') if dormant else C('white_hot')), tip=(0, 0.3 * sy, -0.25), smooth=True)
    # eyes + brow ridges
    for s in (-1, 1):
        # the eye sits IN the socket, under the brow shelf
        ep = skin(3.12, 18 if s > 0 else 162)
        ex = ep.x - s * 0.015
        ball(M, (ex - s * 0.035, ep.y + 0.02, ep.z - 0.01), (0.06, 0.37, 0.2), C('char') if dormant else C('mouth'))  # dark socket rim round the eye
        ball(M, (ex, ep.y, ep.z), (0.085, 0.25, 0.125), eye)
        if not dormant:
            diamond(M, (ex + s * 0.072, ep.y + 0.02, ep.z), V((0, 0.05, 0.1)), 0.035, 4, C('mouth'), Y)
        # brow horn: grows out of the shelf and sweeps back over the temple
        b0, b1 = skin(3.3, 52 if s > 0 else 128), skin(2.4, 48 if s > 0 else 132)
        horn(M, [b0 - Z * 0.06, b1 + V((s * 0.1, 0, 0.14)), V((s * 1.14 * sx, 0.5 * sy, 0.98 * sz))], 0.12 + 0.3 * S['brow'], P['dk'], P['rim'], ns=5, up=Z)
    # upper teeth: fewer and bigger than in Phase 31 so that they read as teeth from across the arena; one long fang
    nt, tr, tl = S['teeth']
    for s in (-1, 1):
        for i in range(nt):
            yy = lerp(1.3, 2.86, i / (nt - 1))
            x = s * interp(SK_Y, RS_, yy) * sx * 0.86
            z = interp(SK_Y, Z_, yy) - LIP * 0.55
            fang = i == nt - 2
            ln = (0.8 if fang else (0.5 if i % 2 == 0 else 0.38)) * tl
            if fang:
                horn(M, [(x, yy * sy, z), (x * 1.04, yy * sy + 0.02, z - ln * 0.55), (x * 0.98, yy * sy - 0.08, z - ln)], tr * 1.5, bone, ns=5, up=Y, sub=1)
            else:
                horn(M, [(x, yy * sy, z), (x * 1.0, yy * sy - 0.04, z - ln)], tr, bone, ns=4, up=Y)
    # horns: a different RHYTHM per element, readable in silhouette
    if el == 'fire':
        # heavy and blunt: two massive horns sweeping back and up, cheek horns, a rhino horn on the nose with two
        # smaller ones stepping down behind it
        for s in (-1, 1):
            horn(M, [(s * 0.62, 0.35, 0.6), (s * 1.24, -0.55, 1.2), (s * 1.42, -1.5, 1.6), (s * 1.05, -2.5, 2.4)], 0.46, P['dk'], P['glow'], ns=7, sub=3, taper=0.42)
            horn(M, [(s * 0.95, 0.3, 0.0), (s * 1.45, -0.2, -0.05), (s * 1.75, -1.0, -0.25)], 0.27, P['dk'], P['glow'], ns=6)
            horn(M, [(s * 0.8, 0.9, 0.55), (s * 1.12, 0.55, 0.95), (s * 1.3, 0.3, 1.35)], 0.16, P['md'], P['glow'], ns=5)
        for i, (t_, r_, h_) in enumerate(((5.25, 0.25, 0.72), (4.55, 0.17, 0.46), (3.95, 0.13, 0.32))):
            q = skin(t_, 90)
            horn(M, [q - Z * 0.12, q + V((0, -0.1 * h_, h_ * 0.6)), q + V((0, -0.42 * h_, h_))], r_, P['dk'] if i == 0 else P['md'], P['rim'] if i == 0 else None, ns=6, up=Y)
    elif el == 'ice':
        # sleek: a crown of long crystal blades swept BACK over the neck (hard facets on purpose), longest in the middle
        crown = [(0, 2.3, 0.0), (0.4, 2.0, 0.2), (0.76, 1.6, 0.4), (1.0, 1.15, 0.6)]
        for i, (cx, ln, lean) in enumerate(crown):
            for s in ((1,) if cx == 0 else (-1, 1)):
                base = V((s * cx * 0.9, 0.3 - abs(cx) * 0.3, 0.7 * sz - abs(cx) * 0.3))
                d = V((s * lean, -0.85, 0.7)).normalized()
                spike(M, base, base + d * ln, (0.13, 0.25), 5, P['belly'] if i % 2 else P['rim'], Y, mid=base + d * ln * 0.45 + Z * 0.06 * ln,
                      col_tip=P['glow'] if i % 2 == 0 else P['belly'])
        for s in (-1, 1):  # cheek blades (the same sweep, lower)
            spike(M, (s * 0.72, 0.5, -0.05), (s * 1.3, -0.75, -0.25), (0.1, 0.2), 4, P['belly'], Z)
            spike(M, (s * 0.66, 0.95, 0.12), (s * 1.12, 0.1, 0.16), 0.1, 4, P['rim'], Z)
        q = skin(5.0, 90)
        spike(M, q - Z * 0.08, q + V((0, -0.3, 0.55)), 0.11, 4, P['glow'], Y)
    else:
        # lean: forked antlers that bend like a bolt (each beam carries two tines) and a three-blade fin down the skull
        for s in (-1, 1):
            horn(M, [(s * 0.6, 0.3, 0.6), (s * 1.3, -0.15, 1.25), (s * 0.9, -0.95, 1.7), (s * 1.65, -1.6, 2.5)], 0.26, P['dk'], P['glow'], ns=5, sub=1, taper=0.5)
            horn(M, [(s * 1.25, -0.15, 1.2), (s * 1.8, -0.35, 1.5), (s * 2.05, 0.1, 2.0)], 0.15, P['md'], P['glow'], ns=5)
            horn(M, [(s * 0.92, -0.9, 1.68), (s * 0.5, -1.3, 2.0), (s * 0.62, -1.75, 2.42)], 0.13, P['md'], P['glow'], ns=5, sub=1)
            horn(M, [(s * 0.9, 0.4, 0.0), (s * 1.35, 0.2, -0.25), (s * 1.6, -0.5, 0.25)], 0.13, P['md'], P['glow'], ns=5)
        for i, (t_, h_) in enumerate(((2.55, 1.0), (1.7, 0.82), (0.85, 0.62))):
            q = skin(t_, 90)
            fin(M, q - Z * 0.1, q + V((0, -0.62 * h_, h_)), 0.07, 0.34, P['md'], P['rim'])  # matte: only the antler tips glow
    # skull plates (overlapping scutes behind the brow): fire = volcanic slabs with lava under-cuts, frost = pale
    # crystal facets, storm = lean dark shards
    edge = P['glow'] if el == 'fire' else P['rim']
    for s_ in (-1, 1):
        for i in range(2):
            yy = 0.75 - i * 0.7
            scute(M, (s_ * 0.42 * sx, yy * sy, interp(SK_Y, Z_, yy) + interp(SK_Y, RU_, yy) * sz * 0.86), (s_ * 0.45, 0, 1), (s_ * 0.25, -1, 0.1),
                  0.8 * sx, 0.95, 0.2 if el != 'fire' else 0.3, P['dk'], edge)
    if dormant:
        n0 = len(M.bm.verts)
        build_jaw(el, M, P)
        M.bm.verts.ensure_lookup_table()
        for q in M.bm.verts[n0:]:
            q.co += JAW_HINGE
        return finish(M, 'hydra_headsleep_' + el)
    return finish(M, 'hydra_head_' + el)


def build_jaw(el, M=None, P=None):
    """Lower jaw in hinge space (origin = JAW_HINGE of the head). With M / P: added to that mesh (dormant head)."""
    baked = M is not None
    M = M or Mesh()
    P = P or ELP[el]
    S = HEAD_SHAPE[el]
    sx, sy, jw, jh = S['sx'], S['sy'], S['jw'], S['jh']
    bone = C('bone_dk') if baked else C('bone')
    gum = C('char2') if baked else C('flesh')
    jy = [-0.25, 0.45, 1.3, 2.0, 2.42]
    # Phase 32: the jaw's outline follows ITS skull (same ratios to the upper lip as before: 0.73 .. 0.98), a strong
    # angle of the jaw under the hinge and a chin at the tip (per element) instead of an even taper
    jrs = [interp(SK_Y, S['rs'], (JAW_HINGE.y + y * sy) / sy) * k for y, k in zip(jy, (0.73, 0.86, 0.97, 0.95, 0.99))]
    jrd = [0.3, 0.56, 0.38, 0.27, S['chin'] / jh]

    def cf(t, a):
        sa = sin(a)
        if sa > 0.62:
            return P['glow'] if t < 0.8 else (P['mouth'] if t < 1.7 else (C('char') if baked else C('flesh_dk')))
        if sa > 0.3:
            return gum
        if sa < -0.6:
            return P['belly']
        return P['belly2'] if sa < -0.35 else (P['md'] if t < 3.4 else P['rim'])

    tube(M, [(0, y * sy, 0.0 if i < 4 else 0.04) for i, y in enumerate(jy)], [(jrs[i] * sx * jw, 0.07, jrd[i] * jh) for i in range(5)],
         ns=14, col=cf, cfa=True, smooth=True, sub=2, shape=jaw_shape, pat=(0.3, 0.34),
         tail=(0, jy[0] * sy - 0.2, -0.05), tip=(0, jy[4] * sy + 0.22, 0.1), round_tip=True, endsub=2)
    # tongue: thick at the root, lifted tip
    tube(M, [(0, 0.25 * sy, 0.0), (0, 0.9 * sy, 0.05), (0, 1.5 * sy, 0.04), (0, 1.95 * sy, 0.12)], [(0.3, 0.1, 0.08), (0.27, 0.1, 0.08), (0.19, 0.07, 0.06), (0.1, 0.045, 0.04)],
         ns=7, col=(C('char') if baked else C('flesh')), tip=(0, 2.15 * sy, 0.22), smooth=True, sub=2)
    nt, tr, tl = S['teeth']
    nt -= 1
    for s in (-1, 1):
        for i in range(nt):
            yy = lerp(0.85, 2.3, i / (nt - 1))
            x = s * interp(jy, jrs, yy) * sx * jw * 0.86
            fang = i == nt - 1
            ln = (0.62 if fang else (0.44 if i % 2 else 0.34)) * tl
            if fang:
                horn(M, [(x, yy * sy, 0.05), (x * 1.04, yy * sy, 0.05 + ln * 0.55), (x * 0.98, yy * sy - 0.05, 0.05 + ln)], tr * 1.4, bone, ns=5, up=Y, sub=1)
            else:
                horn(M, [(x, yy * sy, 0.05), (x * 1.0, yy * sy - 0.03, 0.05 + ln)], tr * 0.95, bone, ns=4, up=Y)
    if el == 'fire':  # heavy chin plates
        for s in (-1, 1):
            horn(M, [(s * 0.5, 0.9, -0.55 * jh * 0.7), (s * 0.75, 0.6, -0.8), (s * 0.85, 0.2, -1.05)], 0.22, P['dk'], P['glow'], ns=6, up=Y)
        horn(M, [(0, 1.9 * sy, -0.3), (0, 1.7 * sy, -0.85)], 0.19, P['md'], ns=6, up=Y)
    elif el == 'ice':
        spike(M, (0, 1.6 * sy, -0.25), (0, 1.1 * sy, -1.15), 0.14, 4, P['glow'], Y)
        spike(M, (0, 0.9 * sy, -0.3), (0, 0.5 * sy, -0.85), 0.11, 4, P['belly'], Y)
    else:
        for s in (-1, 1):  # barbels
            horn(M, [(s * 0.35, 1.9 * sy, -0.2), (s * 0.75, 1.9 * sy, -0.6), (s * 0.9, 1.3 * sy, -1.0)], 0.075, P['md'], P['glow'], ns=5, up=Y)
    if baked:
        return None
    return finish(M, 'hydra_jaw_' + el)


# ---------------------------------------------------------------------------
# body + tail. Body space: origin on the ground under HYDRA.body, +Y = facing.
# Must match src/shared/config.ts HYDRA: roots (+-3.3, 3.6 fwd, 3.7 up) and (0, 5.0, 4.5); heart (0, 5.8, 3.6); tail base (0, -5.6, 1.3).
# ---------------------------------------------------------------------------
# Phase 32: the directions follow the new, flatter HYDRA.roots (world (-/+0.82, 0.44, -0.36) and (0, 0.62, -0.78)), so each
# collar points along its neck. Phase 31: (0.8, 0.3, 0.62), (0, 0.55, 0.85), (-0.8, 0.3, 0.62)
ROOTS = [(V((3.3, 3.6, 3.7)), V((0.82, 0.36, 0.44))), (V((0.0, 5.0, 4.5)), V((0.0, 0.78, 0.62))), (V((-3.3, 3.6, 3.7)), V((-0.82, 0.36, 0.44)))]
COLLAR = [(1.7, 1.38, 1.1), (1.35, 1.15, 1.0), (1.7, 1.38, 1.1)]
HEART = V((0, 5.8, 3.6))
TAIL_BASE = V((0, -5.6, 1.3))  # = HYDRA.tail.base in body space
TORSO = [  # y, centre z, half width, up radius, down radius   (a real back hump and a deep chest)
    (-5.6, 1.4, 1.1, 1.0, 0.9), (-4.3, 2.1, 2.1, 1.8, 1.45), (-2.6, 2.6, 2.9, 2.45, 2.0), (-0.6, 2.8, 3.25, 2.85, 2.2),
    # Phase 32: deeper, broader chest (Phase 31: (3.0, 3.3, 3.5, 2.85, 2.35), (4.2, 3.6, 2.95, 2.2, 2.15), (5.0, 3.75, 1.95, 1.5, 1.7))
    (1.4, 3.0, 3.45, 3.1, 2.3), (3.0, 3.3, 3.55, 2.9, 2.6), (4.2, 3.6, 3.1, 2.3, 2.55), (5.0, 3.75, 2.05, 1.5, 2.0)]
T_Y = [t[0] for t in TORSO]


def belly_pt(y, deg, off=0.0):
    """Like torso_pt but with the real under-side radius below the flank line (deg 180 .. 360), pushed out by off."""
    a = radians(deg)
    sa = sin(a)
    rs, rz = t_at(y, 2), (t_at(y, 3) if sa >= 0 else t_at(y, 4))
    n = V((cos(a) / rs, 0, sa / rz)).normalized()
    return V((cos(a) * rs, y, t_at(y, 1) + sa * rz)) + n * off, n


def t_at(y, i):
    return interp_s(T_Y, [t[i] for t in TORSO], y)


def torso_pt(y, deg):
    """Point on the torso surface and its outward normal: deg = 90 on the spine, 0 / 180 on the flanks."""
    a = radians(deg)
    rs, ru = t_at(y, 2), t_at(y, 3)
    p = V((cos(a) * rs, y, t_at(y, 1) + sin(a) * ru))
    return p, V((cos(a) / rs, 0, sin(a) / ru)).normalized()


def build_body():
    M = Mesh()
    dk, md, rim, belly, belly2, bone, bone_dk = C('body_dk'), C('body_md'), C('body_rim'), C('body_belly'), C('body_belly2'), C('bone'), C('bone_dk')
    yy = [-5.6 + i * 0.482 for i in range(23)]  # .. 5.0

    def cf(t, a):
        sa = sin(a)
        if sa < -0.5:
            return belly
        if sa < -0.3:
            return belly2
        return md if sa < 0.3 else dk

    tube(M, [(0, y, t_at(y, 1)) for y in yy], [(t_at(y, 2), t_at(y, 3), t_at(y, 4)) for y in yy], ns=36, col=cf, cfa=True, smooth=True,
         pat=(0.5, 0.5), tail=(0, -6.0, 1.3), tip=(0, 5.45, 3.7), round_tip=True, endsub=3)
    # armour: two rows of big overlapping shields on each side of the back (free edges to the rear, lit rims) ...
    for i in range(9):
        y = 3.5 - i * 1.0
        for s in (-1, 1):
            for row, (deg, w, col) in enumerate(((60, 1.75, dk), (27, 1.6, md))):
                y2 = y - 0.5 * row
                if y2 < -4.6:
                    continue
                p, n = torso_pt(y2, 90 - s * (90 - deg))
                k = 0.55 + 0.45 * min(1.0, t_at(y2, 2) / 3.0)
                scute(M, p, n, (0, -1, 0.05), w * k, 1.75 * k, 0.42 * k, col, rim)
    # ... and one row of tall swept blades down the spine that runs on into the tail
    for i in range(11):
        y = 4.3 - i * 0.92
        h = 1.05 + 1.25 * sin(pi * (i + 0.6) / 11.5)
        top = t_at(y, 1) + t_at(y, 3)
        fin(M, (0, y, top - 0.3), (0, y - 0.9, top + h), 0.2, 0.62, dk, rim)
    # Phase 32: belly armour. Broad plates across the chest and the under-side, each with a pale lit lip towards the
    # FRONT and a dark under-cut, so the chest reads as banded armour from where the players stand (not a tan dome)
    # They start on the round front of the chest (nested arcs under the heart socket) and run on under the body.
    def chest_pt(yq, deg, off):
        if yq <= 5.0:
            return belly_pt(yq, deg, off)[0]
        s = min(0.97, (yq - 5.0) / 0.45)  # the torso's round front end (see the tube's round_tip)
        f = sqrt(1 - s * s)
        a = radians(deg)
        p = V((cos(a) * t_at(5.0, 2) * f, 5.0 + 0.45 * s, t_at(5.0, 1) + sin(a) * t_at(5.0, 4) * f))
        return p + (p - V((0, 4.3, t_at(5.0, 1)))).normalized() * off

    yfs = [5.43, 5.32, 5.12, 4.75, 4.1, 3.3, 2.4, 1.5, 0.6, -0.3, -1.2, -2.1, -3.0, -3.9, -4.9]
    for i in range(len(yfs) - 1):
        yf, yb = yfs[i], yfs[i + 1] - (0.3 if i > 2 else 0.1)
        a0 = lerp(202, 222, min(1.0, max(0.0, (5.3 - yf) / 1.5)))  # wide arcs on the front of the chest, narrower under the body
        rows = []
        for k, (f_, off) in enumerate(((0.0, 0.3), (0.12, 0.3), (0.5, 0.2), (1.0, 0.0))):
            row = []
            for j in range(9):
                u = j / 8 * 2 - 1
                yy = max(-5.2, lerp(yf, yb, f_) + (0.16 * (1 - abs(u) ** 1.5) * min(1.0, (5.45 - yf) * 2.0) if k < 2 else 0.0))
                row.append(chest_pt(min(yy, 5.44), lerp(a0, 540 - a0, j / 8), off * (1 - 0.3 * u * u) * (0.6 if i < 2 else 1.0)))
            rows.append(row)
        shell(M, rows, belly if i % 2 == 0 else belly2, bone, md, lambda p: (V((0, 4.0 if p.y > 4.6 else p.y, 3.7)) - p).normalized(), drop=0.22, side_col=belly2)
    # shoulder and hip masses: the legs swing under them (the joint is never seen). Phase 32: each shoulder gets a
    # second, outer mass over the upper arm (broad shoulders that carry three necks) and both wear bone spikes
    for s in (-1, 1):
        for fore, (cx, cy, cz, r) in ((True, (2.6, 3.0, 3.0, (1.6, 2.1, 1.7))), (False, (2.6, -3.3, 2.95, (1.75, 2.45, 1.9)))):
            c = V((s * cx, cy, cz))
            blob(M, c, r, lambda k, j: dk if sin(pi / 2 + 2 * pi * (j + 0.5) / 6) > 0.2 else md, sides=6, pat=(0.5, 0.5))
            if fore:
                blob(M, V((s * 3.35, 3.15, 2.45)), (1.25, 1.65, 1.4), lambda k, j: dk if sin(pi / 2 + 2 * pi * (j + 0.5) / 6) > 0.2 else md, sides=6, pat=(0.5, 0.5))
            scute(M, c + V((s * r[0] * 0.72, 0.5, r[2] * 0.66)), (s * 0.74, 0, 0.67), (0, -1, -0.12), 2.5, 3.1, 0.5, dk, rim)
            scute(M, c + V((s * r[0] * 0.95, 0.2, -0.25)), (s * 1.0, 0, -0.1), (0, -1, -0.2), 1.9, 2.3, 0.35, md, rim)
            for i, (dy, ln) in enumerate(((1.15, 1.45), (0.2, 1.15), (-0.7, 0.85)) if fore else ((0.5, 1.0), (-0.5, 0.75))):
                b0 = c + V((s * r[0] * 0.62, dy, r[2] * 0.72))
                d = V((s * 0.5, -0.45, 0.8)).normalized()
                horn(M, [b0 - d * 0.25, b0 + d * ln * 0.55 + Y * 0.08 * ln, b0 + d * ln - Y * 0.12 * ln], 0.2 + 0.11 * ln, bone_dk, bone, ns=6, up=Y)
    # shoulder collars the necks grow out of (rim of each collar is light: the root of every neck reads)
    for (root, d), cr in zip(ROOTS, COLLAR):
        d = d.normalized()
        tube(M, [root - d * 1.9, root - d * 0.5, root + d * 0.45], list(cr), sides=9, up=-Y,
             col=lambda k, j: dk if k == 0 else rim, smooth=True, sub=2, ns=14, pat=(0.5, 0.5))
        for j in range(5):
            a = j * 2 * pi / 5
            side = d.orthogonal().normalized()
            o = (Matrix.Rotation(a, 3, d) @ side)
            horn(M, [root + o * 1.05 - d * 0.3, root + o * 1.45 + d * 0.2, root + o * 1.6 + d * 0.8], 0.24, bone_dk, bone, ns=5, up=d)
    # rib claws framing the heart socket on the chest
    for j in range(7):
        a = pi / 2 + (j - 3) * (2 * pi / 8.5)
        o = V((cos(a), 0, sin(a)))
        horn(M, [HEART + o * 2.25 - Y * 1.1, HEART + o * 2.15 + Y * 0.5, HEART + o * 1.25 + Y * 1.35], 0.28, bone_dk, bone, ns=6, up=Y)
    return finish(M, 'hydra_body')


def build_spineglow():
    """Overload leak (danger 2): curse light in the seams along the spine. BODY space, child of the body, shown /
    hidden by the view. Small opaque emissive pieces only."""
    M = Mesh()
    glow = C('body_glow')
    for i in range(10):
        y = 3.85 - i * 0.92
        top = t_at(y, 1) + t_at(y, 3)
        for s in (-1, 1):
            diamond(M, (s * 0.34, y, top + 0.02), V((0, 0.36, 0.0)), 0.13, 4, glow, Z)
    return finish(M, 'hydra_spineglow')


LEGS = {'fl': (1, 3.0, 1.0), 'fr': (-1, 3.0, 1.0), 'bl': (1, -3.3, 1.18), 'br': (-1, -3.3, 1.18)}  # side (design +X = DCL +X), y, size


def build_leg(key):
    """One sprawled leg, in BODY space (origin = body origin): the view rotates it about the body centre to step."""
    M = Mesh()
    dk, md, rim, bone, bone_dk, belly2 = C('body_dk'), C('body_md'), C('body_rim'), C('bone'), C('bone_dk'), C('body_belly2')
    s, sy_, big = LEGS[key]
    hip = V((s * 2.5, sy_, 2.6))
    knee = V((s * 4.25, sy_ + 0.25, 3.25 * big))
    ankle = V((s * 4.3, sy_ + 0.9, 1.0))
    foot = V((s * 4.2, sy_ + 1.7, 0.42))
    # thigh (heavy, dark) -> shin (lighter, so the leg is not one black pillar) -> broad foot
    # Phase 32: the forelegs are heavier (thicker upper arm, forearm and wrist: they carry the necks), every leg has a
    # stacked row of shin plates and bigger claws. Joints / pivot are unchanged. (Phase 31 radii: 1.3, 1.0, 0.62, (0.85, 0.4, 0.4) x big)
    fore = sy_ > 0
    kf = 1.1 if fore else 1.0
    tube(M, [hip, knee, ankle, foot], [1.3 * big * kf, 1.0 * big * kf, 0.64 * big * kf, (0.9 * big * kf, 0.42, 0.42)], sides=7, up=Y,
         col=lambda k, j: (dk, md, belly2)[k] if k < 3 else dk, cap0=True, tip=foot + V((0, 0.8, -0.2)), smooth=True, sub=3, ns=12,
         pat=(0.5, 0.5), round_tip=True, endsub=2)
    # knee: plate with a lit rim + bone spur
    scute(M, knee + V((s * 0.55, 0.0, 0.55)) * kf, (s * 0.7, 0, 0.7), (0, -0.4, 1), 1.5 * big * kf, 1.6 * big * kf, 0.3, dk, rim)
    horn(M, [knee + V((0, -0.25, 0.55)), knee + V((s * 0.2, -0.35, 1.2)), knee + V((s * 0.6, -0.8, 1.75))], 0.36 * kf, bone_dk, bone, ns=6, up=Y)
    # shin plates: three overlapping shields down the outside of the shin, free edges downwards
    for i, f in enumerate((0.25, 0.5, 0.75)):
        q = knee.lerp(ankle, f)
        rr = lerp(1.0, 0.64, f) * big * kf
        scute(M, q + V((s * 0.72 * rr, 0.1, 0)), (s, 0.1, 0), (0, 0, -1), 1.45 * rr, 1.5 * rr, 0.22, md if i else dk, rim)
    # claws: three long ones forward, a short one out to the side
    for c in (-1, 0, 1):
        b0 = foot + V((c * 0.52 * kf, 0.35, -0.02))
        horn(M, [b0, b0 + V((c * 0.2, 0.75, 0.24)), b0 + V((c * 0.42, 1.45, -0.36))], 0.29 * kf, bone, ns=6, up=Z)
    b0 = foot + V((s * 0.6 * kf, -0.1, 0.0))
    horn(M, [b0, b0 + V((s * 0.3, 0.1, 0.18)), b0 + V((s * 0.5, 0.3, -0.3))], 0.22, bone_dk, bone, ns=5, up=Z)
    return finish(M, 'hydra_leg_' + key)


def build_tailseg():
    """Unit tail link: origin at its start, runs to y = 1, radius 1, dorsal blade (the spine row goes on). Chained by
    the view along neckMath.tailPoint."""
    M = Mesh()
    dk, md, rim, belly, belly2 = C('body_dk'), C('body_md'), C('body_rim'), C('body_belly'), C('body_belly2')

    def cf(t, a):
        sa = sin(a)
        if sa < -0.5:
            return belly
        if sa < -0.3:
            return belly2
        return md if sa < 0.3 else dk

    tube(M, [(0, -0.12, 0), (0, 0.5, 0), (0, 1.1, 0)], [1.06, 1.0, 0.9], ns=12, col=cf, cfa=True, cap0=True, cap1=True, smooth=True, pat=(0.55, 0.62))
    fin(M, (0, 0.7, 0.8), (0, 0.05, 2.2), 0.2, 0.34, dk, rim)
    for s in (-1, 1):
        scute(M, (s * 0.74, 0.55, 0.66), (s * 0.75, 0, 0.66), (0, -1, 0), 0.95, 0.85, 0.22, dk, rim)
    return finish(M, 'hydra_tailseg')


def build_tailtip():
    """Tail end: origin at its start, point at y = 1, radius 1, with a bone blade (the thing that hits you)."""
    M = Mesh()
    dk, md, rim, bone, bone_dk = C('body_dk'), C('body_md'), C('body_rim'), C('bone'), C('bone_dk')
    tube(M, [(0, -0.1, 0), (0, 0.45, 0)], [1.0, 0.7], ns=12, col=lambda t, a: md if sin(a) < 0.3 else dk, cfa=True, cap0=True, tip=(0, 1.0, 0),
         smooth=True, pat=(0.55, 0.6), round_tip=True, endsub=2)
    for s in (-1, 1):
        horn(M, [(s * 0.5, 0.2, 0), (s * 1.9, 0.55, 0), (s * 2.6, 1.25, 0)], 0.75, bone_dk, bone, ns=6, up=Z, flat=(0.4, 1.0), taper=0.66)
    fin(M, (0, 0.5, 0.5), (0, 0.9, 1.9), 0.2, 0.3, dk, rim)
    return finish(M, 'hydra_tailtip')



def build_wound(el):
    """Damage mark of ONE neck segment: a one-sided gash on the +Z (dorsal -> DCL local +Y) side of a neck of radius 1
    around Y. White-hot slash across the neck (raised ridge, reaches from under the scales to just above them), an
    element-coloured torn lip around it and thin cracks running along the neck. No spikes: it must never look like
    the neck's own (dark, matte) spines. Half length along the neck ~0.9. The view turns it to the struck side."""
    M = Mesh()
    P = ELP[el]
    hot = C('white_hot')

    def on(deg, y, r):
        a = radians(deg)
        return V((sin(a) * r, y, cos(a) * r))

    # tube frames with up = Y: s = radial, u = along the neck -> rads = (radial half thickness, half width along the neck)
    arc = [-34, -17, 0, 17, 34]
    # torn lip (element colour): wide, low
    tube(M, [on(d, 0, 0.96) for d in arc], [(0.14, 0.12), (0.17, 0.26), (0.18, 0.34), (0.17, 0.26), (0.14, 0.12)],
         sides=4, up=Y, col=P['glow'], a0=0, tail=on(-50, 0.05, 1.0), tip=on(50, -0.05, 1.0))
    # white-hot core: narrow ridge that stands a little higher
    tube(M, [on(d, 0, 1.0) for d in arc], [(0.17, 0.04), (0.21, 0.1), (0.23, 0.14), (0.21, 0.1), (0.17, 0.04)],
         sides=4, up=Y, col=hot, a0=0, tail=on(-44, 0.03, 1.02), tip=on(44, -0.03, 1.02))
    # cracks along the neck: thin blades from the gash, standing radially in the scales (start angle, end angle, end y, pale?)
    # (tube frame with up = radial: rads = (half width round the neck, radial half thickness))
    for a0, a1, y1, pale in ((-27, -40, 0.72, 0), (-9, -3, -0.88, 1), (11, 19, 0.9, 1), (27, 39, -0.62, 0),
                             (-19, -26, -0.55, 0), (1, -7, 0.56, 0), (20, 14, -0.4, 0)):
        y0 = 0.1 if y1 > 0 else -0.1
        tube(M, [on(a0, y0, 0.97), on((a0 + a1) / 2 + (4 if pale else -4), (y0 + y1) / 2, 1.03)], [(0.085, 0.15), (0.05, 0.12)],
             sides=4, up=on(a0, 0, 1), col=(hot if pale else P['glow']), a0=0, tip=on(a1, y1, 1.1))
    return finish(M, 'hydra_wound_' + el)


def build_icon(el):
    """Seal icon shown over a stump: the element that SEALS it. In the design XZ plane like the ring (billboarded), size ~1."""
    M = Mesh()
    P = ELP[el]
    g, hot = P['glow'], C('white_hot')
    th = 0.12

    def slab(poly, col, y0=-th, y1=th):
        # fan from the centroid so concave outlines stay correct; both sides + rim
        cx = sum(q[0] for q in poly) / len(poly)
        cz = sum(q[1] for q in poly) / len(poly)
        n = len(poly)
        a = [M.v((x, y0, z)) for x, z in poly]
        b = [M.v((x, y1, z)) for x, z in poly]
        ca, cb = M.v((cx, y0, cz)), M.v((cx, y1, cz))
        for i in range(n):
            j = (i + 1) % n
            M.f([ca, a[j], a[i]], col)
            M.f([cb, b[i], b[j]], col)
            M.f([a[i], a[j], b[j], b[i]], col)

    if el == 'fire':  # flame: teardrop with a curl, hot core
        slab([(0, -1.05), (0.55, -0.75), (0.78, -0.15), (0.55, 0.45), (0.2, 1.35), (-0.02, 0.6), (-0.45, 0.95), (-0.76, 0.0), (-0.55, -0.72)], g)
        slab([(0, -0.85), (0.3, -0.55), (0.34, -0.1), (0.08, 0.5), (-0.28, -0.05), (-0.3, -0.5)], hot, -th * 1.5, th * 1.5)
    elif el == 'ice':  # crystal: tall hexagon + two side shards
        slab([(0, -1.2), (0.42, -0.55), (0.42, 0.55), (0, 1.25), (-0.42, 0.55), (-0.42, -0.55)], g)
        slab([(0, -0.7), (0.16, -0.3), (0.16, 0.3), (0, 0.75), (-0.16, 0.3), (-0.16, -0.3)], hot, -th * 1.5, th * 1.5)
        for sd in (-1, 1):
            slab([(sd * 0.5, -0.85), (sd * 0.95, -0.35), (sd * 0.9, 0.2), (sd * 0.55, -0.15)], g)
    else:  # bolt: zig-zag
        slab([(0.25, 1.25), (-0.6, 0.05), (-0.08, 0.05), (-0.42, -1.25), (0.62, 0.22), (0.08, 0.22), (0.62, 1.25)], g)
    return finish(M, 'hydra_icon_' + el)


# ---------------------------------------------------------------------------
# stump caps, progress ring, heart
# ---------------------------------------------------------------------------
def build_cap(kind):
    M = Mesh()
    if kind == 'flesh':
        rim, rim2, core, mid = C('bone_dk'), C('flesh_dk'), C('flesh'), C('flesh_dk')
    else:
        rim, rim2, core, mid = C('char'), C('char2'), C('stone_lt'), C('char2')  # petrified: pale flat stone cut face
    sides = 10

    def cf(k, j):
        return rim if k == 0 else rim2

    # ragged collar (zig-zag edge towards the cut)
    tube(M, [(0, 0.22, 0), (0, -0.1, 0), (0, -0.6, 0)], [(0.98, 0.98), (1.2, 1.2), (0.98, 0.98)], sides=sides, col=cf, zig=0.1)
    # torn meat dome
    tube(M, [(0, -0.05, 0), (0, 0.2, 0)], [1.0, 0.72], sides=sides, col=lambda k, j: mid if j % 2 else core, tip=(0, 0.42, 0), a0=pi / 2 + 0.2)
    for j in range(5):  # torn sinews / bone shards
        a = j * 2 * pi / 5 + 0.4
        o = V((cos(a), 0, sin(a)))
        spike(M, o * 0.55 + Y * 0.15, o * 0.75 + Y * (0.75 + 0.2 * (j % 2)), 0.13, 3, C('bone') if kind == 'flesh' else C('char2'), Y)
    return finish(M, 'hydra_cap_' + kind)


def build_ring(el):
    """Flat ring, radius 1, in the design XZ plane (normal = Y = DCL local Z). Two-sided by construction (a torus)."""
    M = Mesh()
    n, m, R, r = 28, 4, 1.0, 0.075
    col = ELP[el]['glow']
    vs = []
    for i in range(n):
        a = 2 * pi * i / n
        c = V((cos(a), 0, sin(a)))
        ring = []
        for j in range(m):
            b = 2 * pi * j / m + pi / 4
            ring.append(M.v(c * (R + r * cos(b)) + Y * (r * sin(b))))
        vs.append(ring)
    for i in range(n):
        A, B = vs[i], vs[(i + 1) % n]
        for j in range(m):
            M.f([A[j], B[j], B[(j + 1) % m], A[(j + 1) % m]], col)
    me = finish(M, 'hydra_ring_' + el)
    return me


def build_heart():
    M = Mesh()
    hc, dk, vein = C('heart'), C('heart_dk'), C('heart_vein')
    nu, nv = 10, 7
    rnd = random.Random(3)
    grid = []
    for iv in range(1, nv):
        th = pi * iv / nv
        row = []
        for iu in range(nu):
            ph = 2 * pi * iu / nu
            k = 1.0 + 0.16 * sin(3 * ph + iv) * sin(th) + rnd.uniform(-0.06, 0.06)
            # a little pointed at the bottom, fuller at the top
            p = V((sin(th) * cos(ph) * 0.92, sin(th) * sin(ph) * 0.85, cos(th) * (1.0 if cos(th) > 0 else 1.18))) * k
            row.append(M.v(p))
        grid.append(row)
    topv, botv = M.v((0, 0, 0.95)), M.v((0, 0, -1.25))
    for iu in range(nu):
        i2 = (iu + 1) % nu
        M.f([topv, grid[0][iu], grid[0][i2]], hc, True)
        M.f([botv, grid[-1][i2], grid[-1][iu]], dk, True)
        for iv in range(len(grid) - 1):
            M.f([grid[iv][iu], grid[iv + 1][iu], grid[iv + 1][i2], grid[iv][i2]], dk if (iv >= 3 and iu % 3 == 0) else hc, True)
    # glowing veins: thin tubes hugging the surface
    for q in range(5):
        ph0 = q * 2 * pi / 5 + 0.3
        pts = []
        for i in range(6):
            th = lerp(0.35, 2.75, i / 5)
            ph = ph0 + 0.5 * sin(i * 1.3 + q)
            pts.append(V((sin(th) * cos(ph) * 0.92, sin(th) * sin(ph) * 0.85, cos(th) * 1.05)) * 1.07)
        tube(M, pts[:-1], [0.07, 0.065, 0.06, 0.05, 0.04], sides=3, up=Y, col=vein, tip=pts[-1], tail=pts[0] * 0.9)
    # vessel stubs on top
    for (dx, dy) in ((0.3, 0.1), (-0.35, 0.05), (0.0, -0.4)):
        tube(M, [(dx, dy, 0.6), (dx * 1.5, dy * 1.5, 1.25)], [0.24, 0.19], sides=6, col=dk, cap1=True, capcol=C('mouth'))
    return finish(M, 'hydra_heart')


# ---------------------------------------------------------------------------
# export
# ---------------------------------------------------------------------------
def glb_bounds(path):
    with open(path, 'rb') as fh:
        data = fh.read()
    jlen = struct.unpack('<I', data[12:16])[0]
    js = json.loads(data[20:20 + jlen].decode('utf-8'))
    lo, hi = [1e9] * 3, [-1e9] * 3
    for mesh in js.get('meshes', []):
        for prim in mesh['primitives']:
            acc = js['accessors'][prim['attributes']['POSITION']]
            for i in range(3):
                lo[i] = min(lo[i], acc['min'][i])
                hi[i] = max(hi[i], acc['max'][i])
    nodes = [{k: n[k] for k in ('translation', 'rotation', 'scale') if k in n} for n in js.get('nodes', [])]
    return lo, hi, nodes, len(js.get('materials', [])), len(js.get('images', []))


def export(name):
    me = MESHES[name].copy()
    me.transform(Matrix.Rotation(pi, 4, 'Z'))  # design -> "DCL = (x, z, y)" (see header)
    ob = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(ob)
    bpy.ops.object.select_all(action='DESELECT')
    ob.select_set(True)
    bpy.context.view_layer.objects.active = ob
    path = os.path.join(OUT_DIR, name + '.glb')
    bpy.ops.export_scene.gltf(filepath=path, export_format='GLB', use_selection=True, export_apply=True, export_yup=True,
                              export_cameras=False, export_lights=False, export_animations=False, export_extras=False,
                              export_texcoords=True, export_normals=True, export_materials='EXPORT', export_image_format='AUTO',
                              export_jpeg_quality=88, export_tangents=False)
    bpy.data.objects.remove(ob)
    bpy.data.meshes.remove(me)
    lo, hi, nodes, nmat, nimg = glb_bounds(path)
    # glTF (x, y, z) -> DCL (-x, y, z)
    REPORT[name].update(bytes=os.path.getsize(path), dclMin=[round(-hi[0], 3), round(lo[1], 3), round(lo[2], 3)],
                        dclMax=[round(-lo[0], 3), round(hi[1], 3), round(hi[2], 3)], nodeTransforms=nodes, materials=nmat, images=nimg)
    print('EXPORTED %-22s tris=%5d  DCL min=%s max=%s nodes=%s' % (name, REPORT[name]['triangles'], REPORT[name]['dclMin'], REPORT[name]['dclMax'], nodes))


# ---------------------------------------------------------------------------
# check render: the hydra assembled in body space on its REST curves (python port of shared/neckMath.restPoint)
# ---------------------------------------------------------------------------
NECK_LEN, BEND_F, BEND_D, R_ROOT, R_TIP = 5.4, 0.42, 0.14, 0.95, 0.6


def rest_point(root, d, L, t):
    return root + d * (L * t) + Y * (L * BEND_F * t * t) - Z * (L * BEND_D * t * t)


def place(name, mat, coll):
    ob = bpy.data.objects.new(name, MESHES[name])
    ob.matrix_world = mat
    coll.objects.link(ob)
    return ob


def basis(origin, side, fwd, up):
    m = Matrix.Identity(4)
    for i in range(3):
        m[i][0], m[i][1], m[i][2], m[i][3] = side[i], fwd[i], up[i], origin[i]
    return m


def assemble(coll, jaw_open=0.35):
    place('hydra_body', Matrix.Identity(4), coll)
    for k in LEGS:
        place('hydra_leg_' + k, Matrix.Identity(4), coll)
    for i in range(6):
        r = lerp(0.9, 0.3, i / 6)
        place('hydra_tailseg', Matrix.Translation(TAIL_BASE - Y * (i * 1.25)) @ Matrix.Rotation(pi, 4, 'Z') @ Matrix.Diagonal((r, 1.25, r, 1)), coll)
    for (root, d), el in zip(ROOTS, ('fire', 'ice', 'lightning')):
        d = d.normalized()
        n = 9
        pts = [rest_point(root, d, NECK_LEN, i / n) for i in range(n + 1)]
        up = -Y
        for i in range(n):
            t = pts[i + 1] - pts[i]
            ln = t.length
            t = t / ln
            up = (up - t * up.dot(t)).normalized()
            side = t.cross(up)
            r = lerp(R_ROOT, R_TIP, (i + 0.5) / n)
            place('hydra_neck_' + el, basis(pts[i], side * r, t * ln, up * r), coll)
        fwd = (t + V((0, 0.9, -0.5))).normalized()
        up = (up - fwd * up.dot(fwd)).normalized()
        side = fwd.cross(up)
        hm = basis(pts[n], side, fwd, up)
        place('hydra_head_' + el, hm, coll)
        place('hydra_jaw_' + el, hm @ Matrix.Translation(JAW_HINGE) @ Matrix.Rotation(-jaw_open, 4, 'X'), coll)


def look_at(ob, target):
    d = V(target) - ob.location
    ob.rotation_euler = d.to_track_quat('-Z', 'Y').to_euler()


def render_checks():
    sc = bpy.context.scene
    for eng in ('BLENDER_EEVEE', 'BLENDER_EEVEE_NEXT'):
        try:
            sc.render.engine = eng
            break
        except TypeError:
            continue
    sc.render.resolution_x, sc.render.resolution_y = 1280, 800
    sc.render.film_transparent = False
    try:
        sc.view_settings.view_transform = 'Standard'
    except TypeError:
        pass
    w = bpy.data.worlds.new('w')
    w.use_nodes = True
    bg = w.node_tree.nodes['Background']
    bg.inputs[0].default_value = (0.2, 0.24, 0.33, 1)
    bg.inputs[1].default_value = 1.0
    sc.world = w
    sun = bpy.data.objects.new('sun', bpy.data.lights.new('sun', 'SUN'))
    sun.data.energy = 1.6
    sun.rotation_euler = (radians(50), 0, radians(150))
    sc.collection.objects.link(sun)
    cam = bpy.data.objects.new('cam', bpy.data.cameras.new('cam'))
    cam.data.lens = 30
    cam.data.clip_end = 300
    sc.collection.objects.link(cam)
    sc.camera = cam

    whole = bpy.data.collections.new('whole')
    sc.collection.children.link(whole)
    assemble(whole)
    ground = bpy.data.meshes.new('ground')
    ground.from_pydata([(-30, -30, 0), (30, -30, 0), (30, 30, 0), (-30, 30, 0)], [], [(0, 1, 2, 3)])
    whole.objects.link(bpy.data.objects.new('ground', ground))
    shots = [('front', (9, 34, 7), (0, 6, 7.5)), ('side', (30, 6, 9), (0, 3, 6)), ('back', (-16, -24, 12), (0, 0, 5))]
    for nm, loc, tgt in shots:
        cam.location = loc
        look_at(cam, tgt)
        sc.render.filepath = os.path.join(RENDER_DIR, 'hydra_check_%s.png' % nm)
        bpy.ops.render.render(write_still=True)
    whole.hide_render = True

    parts = bpy.data.collections.new('parts')
    sc.collection.children.link(parts)
    for i, el in enumerate(('fire', 'ice', 'lightning')):
        o = V((-(i - 1) * 4.6, 0, 2.2))
        hm = Matrix.Translation(o)
        place('hydra_head_' + el, hm, parts)
        place('hydra_jaw_' + el, hm @ Matrix.Translation(JAW_HINGE) @ Matrix.Rotation(-0.5, 4, 'X'), parts)
        for k in range(3):
            place('hydra_neck_' + el, Matrix.Translation(o + V((0, -3.2 + k * 0.85, 0))) @ Matrix.Diagonal((0.62, 0.85, 0.62, 1)), parts)
        place('hydra_ring_' + el, Matrix.Translation(V((o.x, 1.0, 6.0))), parts)
    place('hydra_neck_char', Matrix.Translation(V((8.2, -1, 2.2))) @ Matrix.Diagonal((0.7, 0.9, 0.7, 1)), parts)
    place('hydra_cap_char', Matrix.Translation(V((8.2, 0.0, 2.2))) @ Matrix.Diagonal((0.7, 0.7, 0.7, 1)), parts)
    place('hydra_cap_flesh', Matrix.Translation(V((8.2, 0.5, 4.6))) @ Matrix.Diagonal((0.7, 0.7, 0.7, 1)), parts)
    place('hydra_neck_fire', Matrix.Translation(V((8.2, -0.5, 4.6))) @ Matrix.Diagonal((0.7, 0.9, 0.7, 1)), parts)
    place('hydra_heart', Matrix.Translation(V((-8.2, 0.5, 3.0))) @ Matrix.Diagonal((1.3, 1.3, 1.3, 1)), parts)
    for nm, loc, tgt in [('heads', (7, 15, 5.5), (0, 0, 2.8)), ('heads_side', (-17, 3, 4), (0, 0.5, 2.8))]:
        cam.location = loc
        look_at(cam, tgt)
        sc.render.filepath = os.path.join(RENDER_DIR, 'hydra_check_%s.png' % nm)
        bpy.ops.render.render(write_still=True)


def main():
    global MATS
    bpy.ops.wm.read_factory_settings(use_empty=True)
    MATS = make_materials()
    names = []
    for el in ('fire', 'ice', 'lightning', 'char'):
        build_neck(el)
        names.append('hydra_neck_' + el)
    for el in ('fire', 'ice', 'lightning'):
        build_head(el)
        build_jaw(el)
        build_ring(el)
        names += ['hydra_head_' + el, 'hydra_jaw_' + el, 'hydra_ring_' + el]
    build_body()
    build_tailseg()
    build_tailtip()
    for k in LEGS:
        build_leg(k)
        names.append('hydra_leg_' + k)
    for el in ('fire', 'ice', 'lightning'):
        build_wound(el)
        build_icon(el)
        names += ['hydra_wound_' + el, 'hydra_icon_' + el]
    build_cap('flesh')
    build_cap('char')
    build_heart()
    names += ['hydra_body', 'hydra_tailseg', 'hydra_tailtip', 'hydra_cap_flesh', 'hydra_cap_char', 'hydra_heart']
    # Phase 27 additions are built LAST so the random stream (and so every older GLB) stays identical
    build_neck('hard')
    names.append('hydra_neck_hard')
    # Phase 28: sleeping heads (lobby) and the overload leak along the spine
    for el in ('fire', 'ice', 'lightning'):
        build_head(el, dormant=True)
        names.append('hydra_headsleep_' + el)
    build_spineglow()
    names.append('hydra_spineglow')
    if '--only' in ARGS:
        # e.g. `-- --norender --only hydra_neck_hard`: export just these, leave the other GLBs and the report alone
        only = ARGS[ARGS.index('--only') + 1].split(',')
        for n in names:
            if n in only:
                export(n)
        print('HYDRA BUILD DONE (only %s)' % only)
        return
    for n in names:
        export(n)
    REPORT['_axes'] = 'DCL local: +Z = along the part / head forward, +Y = dorsal (up), +X = right. Jaw opens with +X rotation.'
    REPORT['_jawHinge_dcl'] = [JAW_HINGE.x, JAW_HINGE.z, JAW_HINGE.y]
    REPORT['_tailBase_dcl'] = [TAIL_BASE.x, TAIL_BASE.z, TAIL_BASE.y]
    with open(os.path.join(OUT_DIR, 'hydra_parts.json'), 'w', encoding='utf-8') as fh:
        json.dump(REPORT, fh, indent=1)
    REPORT['_materials'] = 'HydraSkin: 512 px atlas (base JPEG, emissive JPEG, normal JPEG%s), HydraPalette: 64 px flat palette (base + emissive PNG). glTF 2.0 core + KHR_materials_emissive_strength.' % (' OFF' if NO_NORMAL else '')
    print('TOTAL tris (one of each):', sum(v['triangles'] for k, v in REPORT.items() if not k.startswith('_')))
    if '--norender' not in ARGS:
        render_checks()
    print('HYDRA BUILD DONE')


main()
