# HYDRA - check renders of the EXPORTED arena GLBs (Phase 28, Agent B). Approximates the Explorer night; not the game.
#
#   blender -b --factory-startup -P modeling/scripts/arena_render.py -- --tag after [--sky purple|slate] [--seal calm|bright|unstable|none]
#
# Imports every assets/models/arena/arena_*.glb (seal variants: only the chosen one), puts a dark stand-in hydra at its
# home (24, 31) and a 1.8 m player at the spawn, mirrors the LightSources of src/world/tuning.ts and renders
#   modeling/renders/arena_p28_<tag>_spawn.png / _top.png / _oblique.png
# Build space: X = world x, Y = world z (north), Z = up.
import bpy, os, sys, glob
from math import cos, sin, pi, radians
from mathutils import Matrix, Vector

HERE = os.path.dirname(os.path.abspath(__file__))
PROJECT = os.path.dirname(os.path.dirname(HERE))
GLB_DIR = os.path.join(PROJECT, 'assets', 'models', 'arena')
RENDER_DIR = os.path.join(PROJECT, 'modeling', 'renders')
ARGS = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []


def arg(name, default):
    return ARGS[ARGS.index(name) + 1] if name in ARGS else default


TAG = arg('--tag', 'after')
SKY = arg('--sky', 'slate')
SEAL = arg('--seal', 'calm')
VIEWS_ONLY = arg('--views', '')

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
for path in sorted(glob.glob(os.path.join(GLB_DIR, 'arena_*.glb'))):
    base = os.path.basename(path)[:-4]
    if base.startswith('arena_seal_') and base != 'arena_seal_' + SEAL:
        continue
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=path)
    for ob in set(bpy.data.objects) - before:
        if ob.parent is None:
            ob.matrix_world = Matrix.Rotation(pi, 4, 'Z') @ ob.matrix_world
    print('imported', base)

# --- stand-ins -------------------------------------------------------------------------------------------------
def mesh_obj(name, verts, faces, color):
    me = bpy.data.meshes.new(name)
    me.from_pydata(verts, [], faces)
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    b = m.node_tree.nodes.get('Principled BSDF')
    b.inputs['Base Color'].default_value = (*color, 1)
    b.inputs['Roughness'].default_value = 0.6
    me.materials.append(m)
    ob = bpy.data.objects.new(name, me)
    scene.collection.objects.link(ob)
    return ob


V, F = [], []


def cyl(cx, cy, z0, z1, r0, r1, segs=10):
    n = len(V)
    for i in range(segs):
        a = 2 * pi * i / segs
        V.append((cx + r0 * cos(a), cy + r0 * sin(a), z0))
    for i in range(segs):
        a = 2 * pi * i / segs
        V.append((cx + r1 * cos(a), cy + r1 * sin(a), z1))
    for i in range(segs):
        j = (i + 1) % segs
        F.append([n + i, n + j, n + segs + j, n + segs + i])
    F.append([n + segs + i for i in range(segs)])


# body (about 9 m long, 4.6 m tall at the back) + three necks rising to ~12 m, leaning to the spawn + a tail
cyl(24, 31, 0, 4.6, 4.3, 3.0, 12)
for (rx, ry, rz, dx) in ((21.6, 27.6, 4.0, -4.6), (24, 27, 4.4, 0), (26.4, 27.6, 4.0, 4.6)):
    for i in range(9):
        t = i / 8
        r = 0.95 - 0.3 * t
        z = rz + 8.2 * t - 1.6 * t * t
        cyl(rx + dx * t, ry - 2.0 * t - 3.4 * t * t, z - 0.6, z + 0.75, r, r * 0.92, 8)
    cyl(rx + dx, ry - 5.4 - 0.9, rz + 6.0, rz + 7.5, 1.25, 0.7, 8)  # head
for i in range(7):
    t = i / 6
    cyl(24 + 2.0 * t * t, 35 + 5.5 * t, 0, 2.2 - 1.8 * t, 1.9 - 1.5 * t, 1.3 - 1.1 * t, 8)
mesh_obj('hydra_standin', V, F, (0.021, 0.028, 0.035))
V, F = [], []
cyl(24, 7, 0, 1.8, 0.28, 0.22, 8)
PLAYER = mesh_obj('player_standin', V, F, (0.25, 0.2, 0.16))

# --- light: mirror of tuning.ts (positions), strengths eyeballed for EEVEE ------------------------------------------
engines = [e.identifier for e in bpy.types.RenderSettings.bl_rna.properties['engine'].enum_items]
scene.render.engine = 'BLENDER_EEVEE' if 'BLENDER_EEVEE' in engines else 'BLENDER_EEVEE_NEXT'
scene.render.resolution_x, scene.render.resolution_y = 1280, 720
try:
    scene.view_settings.view_transform = 'Standard'
except Exception:
    pass
w = bpy.data.worlds.new('w')
scene.world = w
w.use_nodes = True
SKIES = {'purple': (0.075, 0.05, 0.2), 'slate': (0.06, 0.08, 0.115)}
w.node_tree.nodes['Background'].inputs[0].default_value = (*SKIES[SKY], 1)
w.node_tree.nodes['Background'].inputs[1].default_value = 1.0


def light(kind, loc, energy, color, rot=None):
    l = bpy.data.objects.new('l', bpy.data.lights.new('l', kind))
    l.data.energy = energy
    l.data.color = color
    l.location = loc
    if rot:
        l.rotation_euler = rot
    if kind == 'POINT':
        l.data.shadow_soft_size = 0.5
    scene.collection.objects.link(l)
    return l


if TAG.startswith('before'):
    light('SUN', (0, 0, 30), 0.5, (0.6, 0.6, 1.0), (radians(50), 0, radians(160)))
    WARM, PALE = (1.0, 0.56, 0.22), (0.72, 0.8, 1.0)
    for (x, y) in ((4.9, 8.0), (43.1, 8.0), (15.1, 43.2), (32.9, 43.2)):
        light('POINT', (x, y, 3.0), 1300, WARM)
    light('POINT', (24, 42, 11), 6000, PALE)
    for (x, y) in ((7.5, 32), (40.5, 32)):
        light('POINT', (x, y, 8.5), 4000, PALE)
    light('POINT', (24, 18, 13), 2100, (0.74, 0.8, 1.0))
else:
    # moon from behind the gate, high: travels south and down
    d = Vector((0.3, -0.45, -1.0))
    sun = light('SUN', (0, 0, 30), 0.45, (0.62, 0.72, 0.95))
    sun.rotation_euler = d.to_track_quat('-Z', 'Y').to_euler()
    WARM, PALE = (1.0, 0.55, 0.2), (0.6, 0.74, 1.0)
    for (x, y) in ((4.9, 8.0), (43.1, 8.0), (15.1, 43.2), (32.9, 43.2)):
        light('POINT', (x, y, 3.0), 1700, WARM)
    light('POINT', (24, 41.5, 12), 6500, PALE)
    for (x, y) in ((6.5, 31), (41.5, 31)):
        light('POINT', (x, y, 8.5), 4000, PALE)
    light('POINT', (24, 17, 13), 1800, (0.8, 0.82, 0.9))

cam = bpy.data.objects.new('cam', bpy.data.cameras.new('cam'))
scene.collection.objects.link(cam)
scene.camera = cam
cam.data.clip_end = 400
VIEWS = [('spawn', (24, 4.5, 1.7), (24, 27, 6), 18), ('top', (24, 23.9, 80), (24, 24, 0), 30), ('oblique', (-6, -12, 26), (25, 27, 3), 26),
         ('side', (42, 12, 2.2), (20, 31, 5), 18)]
os.makedirs(RENDER_DIR, exist_ok=True)
for name, loc, tgt, lens in VIEWS:
    if VIEWS_ONLY and name not in VIEWS_ONLY.split(','):
        continue
    cam.data.lens = lens
    PLAYER.hide_render = name == 'spawn'
    cam.location = loc
    cam.rotation_euler = (Vector(tgt) - Vector(loc)).to_track_quat('-Z', 'Y').to_euler()
    scene.render.filepath = os.path.join(RENDER_DIR, 'arena_p28_%s_%s.png' % (TAG, name))
    bpy.ops.render.render(write_still=True)
    print('rendered', scene.render.filepath)
