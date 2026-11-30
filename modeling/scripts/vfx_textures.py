# HYDRA Phase 29 - VFX alpha textures (Agent E). numpy only (no PIL): writes RGBA PNGs with zlib.
#   "C:\Program Files\Blender Foundation\Blender 5.3\5.3\python\bin\python.exe" modeling/scripts/vfx_textures.py [preview_dir]
# Every texture is WHITE in RGB (also under alpha 0, so no dark fringe and so the same file can serve as the unlit
# material's alphaTexture, which is read from RGB brightness) and carries its shape in ALPHA. Colour = material tint.
# "Long" textures (flame, arc) run along V: bottom (v=0) = root, top = tip.
import os, sys, struct, zlib
import numpy as np

ROOT = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..'))
OUT = os.path.join(ROOT, 'assets', 'textures', 'vfx')
rng = np.random.default_rng(29)


def png_bytes(rgba):
    h, w, _ = rgba.shape
    raw = b''.join(b'\x00' + rgba[y].tobytes() for y in range(h))

    def chunk(tag, data):
        return struct.pack('>I', len(data)) + tag + data + struct.pack('>I', zlib.crc32(tag + data) & 0xffffffff)

    return b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 6, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(raw, 9)) + chunk(b'IEND', b'')


def save(name, alpha):
    """alpha: float array [h, w], row 0 = TOP of the image."""
    a = np.clip(alpha, 0, 1)
    h, w = a.shape
    rgba = np.empty((h, w, 4), np.uint8)
    rgba[..., :3] = 255
    rgba[..., 3] = np.round(a * 255).astype(np.uint8)
    with open(os.path.join(OUT, name + '.png'), 'wb') as f:
        f.write(png_bytes(rgba))
    return a


def grid(w, h):
    """x in [-1, 1] left to right, v in [0, 1] BOTTOM to top."""
    xs = (np.arange(w) + 0.5) / w * 2 - 1
    vs = 1 - (np.arange(h) + 0.5) / h
    return np.meshgrid(xs, vs)


def sstep(e0, e1, x):
    t = np.clip((x - e0) / (e1 - e0), 0, 1)
    return t * t * (3 - 2 * t)


def vnoise(w, h, cells, seed):
    """Smooth value noise in [0, 1]."""
    r = np.random.default_rng(seed)
    g = r.random((cells + 2, cells + 2))
    ys = np.linspace(0, cells, h, endpoint=False)
    xs = np.linspace(0, cells, w, endpoint=False)
    yi = ys.astype(int)
    xi = xs.astype(int)
    fy = ys - yi
    fx = xs - xi
    fy = fy * fy * (3 - 2 * fy)
    fx = fx * fx * (3 - 2 * fx)
    a = g[np.ix_(yi, xi)]
    b = g[np.ix_(yi, xi + 1)]
    c = g[np.ix_(yi + 1, xi)]
    d = g[np.ix_(yi + 1, xi + 1)]
    return (a * (1 - fx) + b * fx) * (1 - fy)[:, None] + (c * (1 - fx) + d * fx) * fy[:, None]


def fbm(w, h, seed):
    return (vnoise(w, h, 3, seed) * 0.5 + vnoise(w, h, 6, seed + 1) * 0.3 + vnoise(w, h, 12, seed + 2) * 0.2)


# 1. crescent: apex up at v = 0.8, tips at v = 0.2 (x = +-0.96). Crisp leading (upper) edge, feathered trailing edge.
def crescent(w=512, h=256):
    x, v = grid(w, h)
    xn = np.clip(np.abs(x) / 0.96, 0, 1)
    yc = 0.2 + 0.6 * (1 - xn ** 2)
    slope = (0.6 * 2 * xn / 0.96) * (h / (w / 2.0))  # in pixels
    cosf = 1 / np.sqrt(1 + slope ** 2)
    half = 0.012 + 0.075 * (1 - xn ** 1.6)
    d = (v - yc) * cosf
    lead = d > 0
    core = np.where(lead, 1 - sstep(half * 0.72, half, d), 1 - sstep(half * 0.45, half * 1.25, -d))
    halo_lead = 0.38 * np.exp(-((d / (half * 1.9)) ** 2))
    halo_trail = 0.55 * np.exp(-((np.abs(d) / (half * 3.4)) ** 1.5).clip(0, 50)) * (1 - xn ** 2.5)
    halo = np.where(lead, halo_lead, halo_trail)
    # fine streaks in the trailing feather: it reads as speed, not as a blur
    streak = 0.75 + 0.25 * np.sin(x * 46 + np.sin(x * 9) * 3)
    a = np.maximum(core, halo * np.where(lead, 1, streak))
    a *= (1 - xn ** 7) * (np.abs(x) < 0.96)
    return a


# 2. flame lick: root at the bottom, wavy tip at the top, hot dense belly.
def flame(w=128, h=256):
    x, v = grid(w, h)
    cx = 0.22 * np.sin(v * 6.0 + 0.6) * v + 0.12 * np.sin(v * 13.0) * v * v
    wid = 0.62 * (np.clip(v, 0, 1) ** 0.32) * (np.clip(1 - v, 0, 1) ** 0.9) * 1.55
    n = fbm(w, h, 11)
    wid = wid * (0.72 + 0.5 * n)
    d = np.abs(x - cx) / np.maximum(wid, 1e-3)
    body = (1 - sstep(0.08, 1.0, d)) ** 1.25
    a = body * (0.5 + 0.5 * (1 - v) ** 0.8) * sstep(0.0, 0.05, v) * (1 - sstep(0.9, 1.0, v))
    # holes eaten into the upper part
    a *= 1 - 0.75 * sstep(0.55, 0.8, vnoise(w, h, 7, 23)) * sstep(0.3, 0.9, v)
    return a


# 3. soft glow (also the soft streak / beam when stretched)
def glow(w=128, h=128):
    x, v = grid(w, h)
    r = np.sqrt(x * x + (v * 2 - 1) ** 2)
    return np.clip(1 - r, 0, 1) ** 2.3


# 4. spark: four-point star with a hot centre
def spark(w=128, h=128):
    x, v = grid(w, h)
    y = v * 2 - 1
    r = np.sqrt(x * x + y * y)
    ax, ay = np.abs(x), np.abs(y)
    ray1 = np.exp(-ax / 0.30) * np.exp(-(ay / (0.012 + 0.05 * np.exp(-ax / 0.2))) ** 1.3)
    ray2 = np.exp(-ay / 0.30) * np.exp(-(ax / (0.012 + 0.05 * np.exp(-ay / 0.2))) ** 1.3)
    dx, dy = np.abs(x + y) / 1.414, np.abs(x - y) / 1.414
    diag = 0.55 * (np.exp(-dx / 0.13) * np.exp(-(dy / 0.022) ** 1.3) + np.exp(-dy / 0.13) * np.exp(-(dx / 0.022) ** 1.3))
    core = np.exp(-(r / 0.11) ** 2)
    a = np.maximum.reduce([ray1, ray2, diag, core]) + 0.25 * np.clip(1 - r, 0, 1) ** 3
    return a * np.clip((1 - r) * 6, 0, 1)


# 5. smoke / dust puff
def smoke(w=128, h=128):
    x, v = grid(w, h)
    y = v * 2 - 1
    a = np.zeros_like(x)
    r2 = np.random.default_rng(5)
    for _ in range(16):
        cx, cy = r2.uniform(-0.4, 0.4, 2)
        rad = r2.uniform(0.25, 0.5)
        d = np.sqrt((x - cx) ** 2 + (y - cy) ** 2) / rad
        a = a + (1 - a) * 0.7 * np.clip(1 - d, 0, 1) ** 1.5
    n = fbm(w, h, 41)
    a = a * (0.45 + 0.75 * n)
    r = np.sqrt(x * x + y * y)
    return np.clip(a, 0, 1) * 0.85 * (1 - sstep(0.7, 0.98, r))


# 6. frost crystal burst: sharp tapering shards from the centre
def frost(w=256, h=256):
    x, v = grid(w, h)
    y = v * 2 - 1
    a = np.zeros_like(x)
    r2 = np.random.default_rng(77)
    n = 13
    for i in range(n):
        ang = (i + r2.uniform(-0.3, 0.3)) / n * np.pi * 2
        L = r2.uniform(0.5, 0.95) if i % 2 == 0 else r2.uniform(0.28, 0.55)
        wd = r2.uniform(0.035, 0.07) * (1.2 if i % 2 == 0 else 0.8)
        ca, sa = np.cos(ang), np.sin(ang)
        t = x * ca + y * sa
        s = np.abs(-x * sa + y * ca)
        tt = np.clip(t / L, 0, 1)
        # a long kite: widest at 25% of its length, a point at the tip
        prof = np.where(tt < 0.25, 0.35 + 0.65 * tt / 0.25, (1 - tt) / 0.75) * wd
        inside = (t > 0) & (t < L)
        edge = np.clip((prof - s) / 0.012, 0, 1) * inside
        # facet: one half of every shard is dimmer (cut glass)
        facet = np.where((-x * sa + y * ca) > 0, 1.0, 0.62)
        a = np.maximum(a, edge * facet * (0.7 + 0.3 * tt))
    r = np.sqrt(x * x + y * y)
    a = np.maximum(a, np.exp(-(r / 0.13) ** 2))
    return a + 0.18 * np.clip(1 - r / 0.8, 0, 1) ** 2


# 7. electric arc strip along V with two branches
def arc(w=64, h=256):
    x, v = grid(w, h)

    def bolt(seed, x0, x1, v0, v1, amp, steps=9):
        r2 = np.random.default_rng(seed)
        ks = np.linspace(0, 1, steps)
        px = x0 + (x1 - x0) * ks + r2.uniform(-amp, amp, steps) * np.sin(ks * np.pi) ** 0.5
        px[0], px[-1] = x0, x1
        pv = v0 + (v1 - v0) * ks
        d = np.full(x.shape, 9.0)
        for i in range(steps - 1):
            ax_, av_, bx_, bv_ = px[i], pv[i] * 8, px[i + 1], pv[i + 1] * 8  # v scaled: the strip is 1 : 4
            ex, ev = bx_ - ax_, bv_ - av_
            t = np.clip(((x - ax_) * ex + (v * 8 - av_) * ev) / (ex * ex + ev * ev), 0, 1)
            d = np.minimum(d, np.sqrt((x - ax_ - ex * t) ** 2 + (v * 8 - av_ - ev * t) ** 2))
        return d

    d = bolt(3, 0.0, 0.0, 0.0, 1.0, 0.55, 11)
    a = np.maximum(1 - sstep(0.05, 0.11, d), 0.5 * np.exp(-(d / 0.26) ** 1.4))
    for seed, v0, x1, v1 in ((8, 0.34, 0.8, 0.6), (9, 0.62, -0.82, 0.84)):
        # start on the main bolt: sample its x at v0 from the same generator
        r2 = np.random.default_rng(3)
        ks = np.linspace(0, 1, 11)
        px = r2.uniform(-0.55, 0.55, 11) * np.sin(ks * np.pi) ** 0.5
        px[0], px[-1] = 0, 0
        x0 = float(np.interp(v0, ks, px))
        db = bolt(seed, x0, x1, v0, v1, 0.2, 5)
        fade = 1 - sstep(v0, v1, v) * 0.45
        a = np.maximum(a, (np.maximum(1 - sstep(0.04, 0.09, db), 0.4 * np.exp(-(db / 0.22) ** 1.4))) * fade)
    return a * sstep(0.0, 0.03, v) * (1 - sstep(0.97, 1.0, v)) * (1 - sstep(0.86, 1.0, np.abs(x)))


# 8. shock ring: thin bright rim, soft fill falling off inwards
def ring(w=256, h=256):
    x, v = grid(w, h)
    y = v * 2 - 1
    r = np.sqrt(x * x + y * y)
    rim = np.exp(-((r - 0.86) / 0.035) ** 2)
    inner = 0.42 * np.clip((r - 0.4) / 0.46, 0, 1) ** 2.5 * (r < 0.86)
    outer = 0.3 * np.exp(-((r - 0.86) / 0.07) ** 2) * (r >= 0.86)
    return np.maximum.reduce([rim, inner, outer]) * (r < 0.99)


# 9. streak: a soft line along V with a hot spine, feathered tail (v = 0) and a rounded head (v = 1)
def streak(w=32, h=128):
    x, v = grid(w, h)
    across = np.clip(1 - np.abs(x), 0, 1) ** 2.2
    spine = np.exp(-(x / 0.16) ** 2)
    along = sstep(0.0, 0.32, v) * (1 - sstep(0.84, 1.0, v))
    return np.maximum(across * 0.75, spine) * along


# ---------------------------------------------------------------------------------------------------------------
# Phase 32 (Agent V): floor marks of the boss's attacks and the frost needle. Same rules: white RGB, shape in alpha.
# The hazard edge of every floor mark lies at 86 % of the half size (like `ring`): plane size = 2 R / 0.86.
# ---------------------------------------------------------------------------------------------------------------
def _mark_profile(r):
    # peak at 0.82, soft towards the inside, steep towards the outside (13 % left at 0.86 = the hazard edge)
    rim = np.where(r <= 0.82, np.exp(-((r - 0.82) / 0.05) ** 2), np.exp(-((r - 0.82) / 0.028) ** 2))
    fill = (0.10 + 0.22 * np.clip(r / 0.82, 0, 1) ** 2.2) * (r < 0.84)
    return np.maximum(rim, fill) * (r < 0.93)


# 10. mark: the soft TELL decal of a round hazard: a soft bright rim just inside the edge, a faint fill thickening towards it
def mark(w=256, h=256):
    x, v = grid(w, h)
    y = v * 2 - 1
    return _mark_profile(np.sqrt(x * x + y * y))


# 11. cap: half of `mark` (the half with v > 0.5): the round end of a strip-shaped tell
def cap(w=256, h=256):
    x, v = grid(w, h)
    y = v * 2 - 1
    return _mark_profile(np.sqrt(x * x + y * y)) * (y >= 0)


# 12. band: the straight part of a strip-shaped tell, uniform along V; the same profile across as `mark`
def band(w=128, h=16):
    x, v = grid(w, h)
    return _mark_profile(np.abs(x))


# 13. disc: a soft filled disc (the fill that grows inside a tell, burning / frozen / struck ground), slightly mottled
def disc(w=128, h=128):
    x, v = grid(w, h)
    y = v * 2 - 1
    r = np.sqrt(x * x + y * y)
    n = fbm(w, h, 41)
    return (1 - sstep(0.6, 0.86, r)) * (0.72 + 0.28 * n) * (0.55 + 0.45 * np.clip(r / 0.7, 0, 1) ** 1.5)


# 14. shard: a frost needle / crystal blade along V. Short butt at v = 0, widest at v = 0.22, long sharp tip at v = 1;
#     crisp edges, a bright spine and one facet line, a thin soft halo.
def shard(w=64, h=256):
    x, v = grid(w, h)
    half = np.where(v < 0.22, 0.62 * sstep(0.0, 0.22, v) ** 0.8, 0.62 * np.clip((1 - v) / 0.78, 0, 1) ** 1.25)
    half = np.maximum(half, 1e-3)
    d = np.abs(x) / half
    body = 1 - sstep(0.82, 1.0, d)
    facet = 0.55 + 0.45 * (x > 0.12 * half) * 1.0
    spine = np.exp(-(x / (0.07 + 0.1 * half)) ** 2)
    edge = sstep(0.62, 0.9, d) * body
    a = np.maximum.reduce([body * facet * 0.8, spine * (half > 0.02), edge])
    halo = 0.3 * np.exp(-((np.abs(x) - half).clip(0, 9) / 0.12) ** 1.3) * (half > 0.02)
    return np.maximum(a, halo) * sstep(0.0, 0.02, v) * (1 - sstep(0.985, 1.0, v))


TEX = [('streak', streak), ('crescent', crescent), ('flame', flame), ('glow', glow), ('spark', spark), ('smoke', smoke), ('frost', frost), ('arc', arc), ('ring', ring)]
# Phase 32 additions (Agent V). They are NOT on the preview sheet (it has ten cells).
TEX32 = [('mark', mark), ('cap', cap), ('band', band), ('disc', disc), ('shard', shard)]


def preview(alphas, path):
    """Contact sheet on the arena's dark slate, each texture tinted the way the game uses it."""
    tint = {'crescent': (1, 0.95, 0.8), 'flame': (1, 0.5, 0.12), 'glow': (0.5, 0.85, 1), 'spark': (1, 1, 1), 'smoke': (0.5, 0.46, 0.42),
            'frost': (0.6, 0.9, 1), 'arc': (0.75, 0.6, 1), 'ring': (0.95, 0.74, 0.34), 'streak': (1, 0.6, 0.2)}
    cell = 256
    sheet = np.zeros((cell * 2, cell * 5, 3), np.float32)
    sheet[...] = (0.07, 0.08, 0.1)
    for i, (name, _) in enumerate(TEX):
        a = alphas[name]
        h, w = a.shape
        k = min(cell / w, cell / h)
        nw, nh = max(1, int(w * k)), max(1, int(h * k))
        yi = (np.arange(nh) / k).astype(int).clip(0, h - 1)
        xi = (np.arange(nw) / k).astype(int).clip(0, w - 1)
        s = a[np.ix_(yi, xi)]
        oy = (i // 5) * cell + (cell - nh) // 2
        ox = (i % 5) * cell + (cell - nw) // 2
        region = sheet[oy:oy + nh, ox:ox + nw]
        region[...] = region * (1 - s[..., None]) + np.array(tint[name], np.float32) * s[..., None]
    rgba = np.empty((cell * 2, cell * 5, 4), np.uint8)
    rgba[..., :3] = np.round(np.clip(sheet, 0, 1) * 255).astype(np.uint8)
    rgba[..., 3] = 255
    with open(path, 'wb') as f:
        f.write(png_bytes(rgba))


if __name__ == '__main__':
    os.makedirs(OUT, exist_ok=True)
    alphas = {}
    # Phase 32: an existing PNG is never overwritten (pass --force as the LAST argument to regenerate everything)
    force = sys.argv[-1] == '--force'
    for name, fn in TEX + TEX32:
        path = os.path.join(OUT, name + '.png')
        if os.path.exists(path) and not force:
            alphas[name] = fn()
            print(name, 'exists: kept')
            continue
        alphas[name] = save(name, fn())
        print(name, alphas[name].shape[::-1], os.path.getsize(path), 'bytes')
    if len(sys.argv) > 1 and sys.argv[1] != '--force':
        os.makedirs(sys.argv[1], exist_ok=True)
        preview(alphas, os.path.join(sys.argv[1], 'vfx_sheet.png'))
