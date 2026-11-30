# HYDRA (Agent T) - key art / thumbnail renders built from the game's REAL GLBs: the exported arena + the hydra parts
# placed with the game's own world matrices (a pose dump of .tools/hydra-dump.ts, same convention as hydra_pose_render.py).
# The LIGHTING is key-art lighting, not the game's: a moon sun from behind, one coloured light per head, haze, bloom.
#
#   blender -b --factory-startup -P modeling/scripts/thumbnail_render.py -- [shots=hero,threeq,gate] [covers=1] [scale=1]
#           [samples=64] [pose=.tools/out/hydra/pose_roar.json] [seal=bright|calm|unstable|none] [out=design/thumbnails]
#
# Per shot it writes the raw frames  <out>/_render/hydra_<shot>_master.png  (1920x1080) and (covers=1) the re-framed
# <out>/_render/hydra_<shot>_cover.png  (1260x1000 = the 630x500 itch.io cover at 2x).
# modeling/scripts/thumbnail_title.ps1 then grades them (vignette), sets the title and writes the PNG / JPG exports.
# Space: DCL world (x east, y up, z north) -> Blender (x, z, y), exactly as in hydra_pose_render.py / arena_render.py.
import bpy, os, sys, json, glob
from math import radians, pi, sin, cos
from mathutils import Matrix, Vector

HERE = os.path.dirname(os.path.abspath(__file__))
PROJECT = os.path.dirname(os.path.dirname(HERE))
HYDRA_DIR = os.path.join(PROJECT, 'assets', 'models', 'hydra')
ARENA_DIR = os.path.join(PROJECT, 'assets', 'models', 'arena')
ARGS = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []


def arg(name, default):
    for a in ARGS:
        if a.startswith(name + '='):
            return a[len(name) + 1:]
    return default


SHOTS_ONLY = arg('shots', 'hero,threeq,gate').split(',')
COVERS = arg('covers', '1') == '1'
MASTERS = arg('masters', '1') == '1'
SCALE = float(arg('scale', '1'))
SAMPLES = int(arg('samples', '64'))
POSE = arg('pose', os.path.join(PROJECT, '.tools', 'out', 'hydra', 'pose_roar.json'))
SEAL = arg('seal', 'bright')
OUT = arg('out', os.path.join(PROJECT, 'design', 'thumbnails'))

# imported mesh coords -> glTF, glTF -> DCL local (the Explorer mirrors X), DCL world -> Blender world
A = Matrix(((1, 0, 0, 0), (0, 0, 1, 0), (0, -1, 0, 0), (0, 0, 0, 1)))
M = Matrix.Diagonal((-1, 1, 1, 1))
P = Matrix(((1, 0, 0, 0), (0, 0, 1, 0), (0, 1, 0, 0), (0, 0, 0, 1)))

# Element colours (light) per head
ELEMENTS = {'fire': (1.0, 0.30, 0.06), 'ice': (0.35, 0.75, 1.0), 'lightning': (0.62, 0.28, 1.0)}

# Shots: camera / target in DCL coords (x, y up, z north), lens in mm (36 mm sensor width).
# 'moon': DCL point the moon disc sits behind as seen from the master camera (None = no disc in frame).
SHOTS = {
    # A - low hero angle, a little off the axis, looking up at the three heads
    'hero': dict(cam=(22.0, 0.6, 7.6), tgt=(24.3, 6.1, 24.0), lens=14.5, moon=(33.5, 17.5, 30.0),
                 cover=dict(cam=(22.0, 0.6, 8.5), tgt=(24.3, 6.2, 24.0), lens=18)),
    # B - three-quarter view from the fire side: fire head large and near, frost and storm stepping back
    'threeq': dict(cam=(7.6, 1.6, 10.2), tgt=(23.2, 7.0, 23.5), lens=26, moon=(29.5, 13.2, 30.0),
                   cover=dict(cam=(9.6, 1.5, 11.6), tgt=(22.0, 5.6, 25.0), lens=25)),
    # C - wide and symmetric: the gate frames the necks
    'gate': dict(cam=(24.0, 1.3, 3.6), tgt=(24.2, 7.8, 30.0), lens=18, moon=(15.9, 18.7, 30.0),
                 cover=dict(cam=(24.0, 1.3, 3.6), tgt=(24.2, 6.2, 30.0), lens=24)),
}


def b(p):
    """DCL (x, y, z) -> Blender (x, z, y)."""
    return Vector((p[0], p[2], p[1]))


def boost_emission(mats, k):
    for m in mats:
        if not m or not m.use_nodes:
            continue
        for n in m.node_tree.nodes:
            if n.type == 'BSDF_PRINCIPLED' and 'Emission Strength' in n.inputs:
                # only what the GLB itself made emissive (Blender's default is a white colour at strength 0)
                if n.inputs['Emission Strength'].default_value > 0:
                    n.inputs['Emission Strength'].default_value *= k


def light(sc, kind, loc, energy, color, radius=0.5, name='l', shadow=False, haze=1.0):
    l = bpy.data.objects.new(name, bpy.data.lights.new(name, kind))
    l.data.energy = energy
    l.data.color = color
    l.location = loc
    l.data.use_shadow = shadow  # few shadow casters: EEVEE's shadow pool is small
    l.data.volume_factor = haze
    if kind in ('POINT', 'SPOT'):
        l.data.shadow_soft_size = radius
    sc.collection.objects.link(l)
    return l


def build_world(sc):
    """Night sky: dark gradient, soft clouds, stars and a moon disc (direction set per shot). Lights only as a dim slate ambient."""
    w = bpy.data.worlds.new('night')
    w.use_nodes = True
    nt = w.node_tree
    nt.nodes.clear()
    N, L = nt.nodes.new, nt.links.new
    tc = N('ShaderNodeTexCoord')
    sep = N('ShaderNodeSeparateXYZ')
    L(tc.outputs['Generated'], sep.inputs[0])
    # gradient by elevation
    mr = N('ShaderNodeMapRange')
    mr.inputs['From Min'].default_value = -0.05
    mr.inputs['From Max'].default_value = 0.75
    L(sep.outputs['Z'], mr.inputs['Value'])
    ramp = N('ShaderNodeValToRGB')
    e = ramp.color_ramp.elements
    e[0].position, e[0].color = 0.0, (0.050, 0.075, 0.135, 1)
    e[1].position, e[1].color = 1.0, (0.006, 0.010, 0.030, 1)
    mid = e.new(0.35)
    mid.color = (0.020, 0.032, 0.075, 1)
    L(mr.outputs[0], ramp.inputs[0])
    # clouds: stretched noise, only a tint
    mp = N('ShaderNodeMapping')
    mp.inputs['Scale'].default_value = (1.6, 1.6, 5.0)
    L(tc.outputs['Generated'], mp.inputs['Vector'])
    noise = N('ShaderNodeTexNoise')
    noise.inputs['Scale'].default_value = 2.2
    noise.inputs['Detail'].default_value = 6.0
    noise.inputs['Roughness'].default_value = 0.58
    L(mp.outputs[0], noise.inputs['Vector'])
    cr = N('ShaderNodeValToRGB')
    cr.color_ramp.elements[0].position = 0.50
    cr.color_ramp.elements[1].position = 0.78
    L(noise.outputs[0], cr.inputs[0])
    cmul = N('ShaderNodeMath')
    cmul.operation = 'MULTIPLY'
    cmul.inputs[1].default_value = 0.55
    L(cr.outputs[0], cmul.inputs[0])
    cloud = N('ShaderNodeMixRGB')
    cloud.inputs[2].default_value = (0.085, 0.115, 0.19, 1)
    L(cmul.outputs[0], cloud.inputs[0])
    L(ramp.outputs[0], cloud.inputs[1])
    # stars: small voronoi dots, random brightness, hidden by the clouds
    vor = N('ShaderNodeTexVoronoi')
    vor.inputs['Scale'].default_value = 70.0
    L(tc.outputs['Generated'], vor.inputs['Vector'])
    sr = N('ShaderNodeMapRange')
    sr.inputs['From Min'].default_value = 0.0
    sr.inputs['From Max'].default_value = 0.075
    sr.inputs['To Min'].default_value = 1.0
    sr.inputs['To Max'].default_value = 0.0
    L(vor.outputs['Distance'], sr.inputs['Value'])
    vsep = N('ShaderNodeSeparateXYZ')
    L(vor.outputs['Color'], vsep.inputs[0])
    vp = N('ShaderNodeMath')
    vp.operation = 'POWER'
    vp.inputs[1].default_value = 3.0
    L(vsep.outputs[0], vp.inputs[0])
    sm = N('ShaderNodeMath')
    sm.operation = 'MULTIPLY'
    L(sr.outputs[0], sm.inputs[0])
    L(vp.outputs[0], sm.inputs[1])
    inv = N('ShaderNodeMath')
    inv.operation = 'SUBTRACT'
    inv.inputs[0].default_value = 1.0
    L(cr.outputs[0], inv.inputs[1])
    sm2 = N('ShaderNodeMath')
    sm2.operation = 'MULTIPLY'
    L(sm.outputs[0], sm2.inputs[0])
    L(inv.outputs[0], sm2.inputs[1])
    stars = N('ShaderNodeMixRGB')
    stars.blend_type = 'ADD'
    stars.inputs[2].default_value = (1.1, 1.25, 1.6, 1)
    L(sm2.outputs[0], stars.inputs[0])
    L(cloud.outputs[0], stars.inputs[1])
    # moon: disc + halo around a direction
    md = N('ShaderNodeCombineXYZ')
    md.name = 'MOON_DIR'
    dot = N('ShaderNodeVectorMath')
    dot.operation = 'DOT_PRODUCT'
    nrm = N('ShaderNodeVectorMath')
    nrm.operation = 'NORMALIZE'
    L(tc.outputs['Generated'], nrm.inputs[0])
    L(nrm.outputs[0], dot.inputs[0])
    L(md.outputs[0], dot.inputs[1])
    disc = N('ShaderNodeMapRange')
    disc.inputs['From Min'].default_value = 0.99905  # ~2.5 deg radius
    disc.inputs['From Max'].default_value = 0.99925
    L(dot.outputs['Value'], disc.inputs['Value'])
    halo = N('ShaderNodeMapRange')
    halo.inputs['From Min'].default_value = 0.93
    halo.inputs['From Max'].default_value = 1.0
    L(dot.outputs['Value'], halo.inputs['Value'])
    hp = N('ShaderNodeMath')
    hp.operation = 'POWER'
    hp.inputs[1].default_value = 3.0
    L(halo.outputs[0], hp.inputs[0])
    hm = N('ShaderNodeMath')
    hm.operation = 'MULTIPLY'
    hm.inputs[1].default_value = 0.02
    L(hp.outputs[0], hm.inputs[0])
    dm = N('ShaderNodeMath')
    dm.operation = 'MULTIPLY'
    dm.name = 'MOON_GAIN'
    dm.inputs[1].default_value = 1.0
    L(disc.outputs[0], dm.inputs[0])
    ma = N('ShaderNodeMath')
    ma.operation = 'ADD'
    L(hm.outputs[0], ma.inputs[0])
    L(dm.outputs[0], ma.inputs[1])
    moon = N('ShaderNodeMixRGB')
    moon.blend_type = 'ADD'
    moon.inputs[2].default_value = (3.4, 3.9, 4.6, 1)  # HDR: the mix factor itself is clamped to 1
    L(ma.outputs[0], moon.inputs[0])
    L(stars.outputs[0], moon.inputs[1])
    cam_bg = N('ShaderNodeBackground')
    L(moon.outputs[0], cam_bg.inputs[0])
    amb = N('ShaderNodeBackground')
    amb.inputs[0].default_value = (0.032, 0.046, 0.085, 1)
    lp = N('ShaderNodeLightPath')
    mix = N('ShaderNodeMixShader')
    L(lp.outputs['Is Camera Ray'], mix.inputs[0])
    L(amb.outputs[0], mix.inputs[1])
    L(cam_bg.outputs[0], mix.inputs[2])
    out = N('ShaderNodeOutputWorld')
    L(mix.outputs[0], out.inputs['Surface'])
    sc.world = w
    return md, dm


def build_compositor(sc):
    """Bloom on the emissive parts and lights."""
    try:
        tree = bpy.data.node_groups.new('ThumbComp', 'CompositorNodeTree')
        rl = tree.nodes.new('CompositorNodeRLayers')
        rl.scene = sc
        gl = tree.nodes.new('CompositorNodeGlare')
        gl.inputs['Type'].default_value = 'Bloom'
        gl.inputs['Quality'].default_value = 'High'
        gl.inputs['Threshold'].default_value = 1.1
        gl.inputs['Smoothness'].default_value = 0.4
        gl.inputs['Strength'].default_value = 0.55
        gl.inputs['Size'].default_value = 0.55
        gl.inputs['Saturation'].default_value = 1.15
        tree.interface.new_socket(name='Image', in_out='OUTPUT', socket_type='NodeSocketColor')
        out = tree.nodes.new('NodeGroupOutput')
        tree.links.new(rl.outputs['Image'], gl.inputs['Image'])
        tree.links.new(gl.outputs['Image'], out.inputs[0])
        sc.compositing_node_group = tree
        sc.render.use_compositing = True
        print('compositor: bloom on')
    except Exception as ex:  # an API change must not cost the render
        print('compositor: OFF (%s)' % ex)


def main():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    sc = bpy.context.scene
    sc.render.engine = 'BLENDER_EEVEE'
    ee = sc.eevee
    ee.taa_render_samples = SAMPLES
    for k, v in (('use_shadows', True), ('shadow_pool_size', '1024'), ('use_raytracing', True), ('volumetric_tile_size', '4'), ('volumetric_samples', 96),
                 ('use_volumetric_shadows', True), ('volumetric_start', 0.2), ('volumetric_end', 110.0), ('use_volume_custom_range', True)):
        try:
            setattr(ee, k, v)
        except Exception as ex:
            print('eevee', k, ex)
    for vt in ('AgX', 'Filmic'):
        try:
            sc.view_settings.view_transform = vt
            break
        except TypeError:
            continue
    for look in ('AgX - Medium High Contrast', 'Medium High Contrast'):
        try:
            sc.view_settings.look = look
            break
        except TypeError:
            continue
    sc.view_settings.exposure = 0.0
    sc.render.image_settings.file_format = 'PNG'
    sc.render.image_settings.color_mode = 'RGB'
    sc.render.film_transparent = False
    print('view', sc.view_settings.view_transform, sc.view_settings.look)

    # --- arena (as arena_render.py) -----------------------------------------------------------------------------
    arena_mats = set()
    for path in sorted(glob.glob(os.path.join(ARENA_DIR, 'arena_*.glb'))):
        base = os.path.basename(path)[:-4]
        if base.startswith('arena_seal_') and base != 'arena_seal_' + SEAL:
            continue
        before = set(bpy.data.objects)
        bpy.ops.import_scene.gltf(filepath=path)
        for ob in set(bpy.data.objects) - before:
            if ob.parent is None:
                ob.matrix_world = Matrix.Rotation(pi, 4, 'Z') @ ob.matrix_world
            if ob.type == 'MESH':
                arena_mats.update(ob.data.materials)
    boost_emission(arena_mats, 1.6)

    # --- hydra (as hydra_pose_render.py) ------------------------------------------------------------------------
    meshes = {}

    def mesh_of(name):
        if name not in meshes:
            before = set(bpy.data.objects)
            bpy.ops.import_scene.gltf(filepath=os.path.join(HYDRA_DIR, name + '.glb'))
            new = [o for o in bpy.data.objects if o not in before and o.type == 'MESH']
            me = new[0].data
            me.transform(new[0].matrix_world)
            meshes[name] = me
            for o in [o for o in bpy.data.objects if o not in before]:
                bpy.data.objects.remove(o)
        return meshes[name]

    data = json.load(open(POSE, encoding='utf-8'))
    hydra = []
    for part in data['parts']:
        m = part['m']
        T = Matrix((m[0:4], m[4:8], m[8:12], m[12:16]))
        ob = bpy.data.objects.new(part['glb'], mesh_of(part['glb']))
        ob.matrix_world = P @ T @ M @ A
        sc.collection.objects.link(ob)
        hydra.append(ob)
    hydra_mats = set()
    for me in meshes.values():
        hydra_mats.update(me.materials)
    boost_emission(hydra_mats, 3.2)
    bpy.context.view_layer.update()

    # --- light: key art, NOT the game's ---------------------------------------------------------------------------
    md, moon_gain = build_world(sc)
    sun = light(sc, 'SUN', (24, 60, 40), 1.7, (0.55, 0.70, 1.0), name='moon_sun', shadow=True, haze=0.12)
    sun.data.angle = radians(3)
    PALE, WARM = (0.58, 0.72, 1.0), (1.0, 0.55, 0.2)
    light(sc, 'POINT', (24, 41.5, 12), 3200, PALE, 1.0, 'gate_moon', shadow=True, haze=0.35)  # the game's pale light before the gate
    for x in (6.5, 41.5):
        light(sc, 'POINT', (x, 31, 8.5), 1900, PALE, 1.0, 'rim', haze=0.3)  # the game's side rims
    for (x, y) in ((4.9, 8.0), (43.1, 8.0), (15.1, 43.2), (32.9, 43.2)):
        light(sc, 'POINT', (x, y, 3.0), 1300, WARM, 0.4, 'brazier', haze=0.6)  # the game's lit braziers
    light(sc, 'POINT', (24, 14, 9), 380, (0.62, 0.70, 0.9), 2.0, 'fill', haze=0.0)  # low front fill: the body must not go black
    light(sc, 'POINT', (24, 27.5, 0.6), 200, (1.0, 0.74, 0.36), 0.6, 'ring_gold', haze=0.2)  # gold lift under the belly
    for i in range(7):  # low gold lights along the front arc of the floor ring: the seal catches light
        a = radians(200 + i * 140 / 6)
        light(sc, 'POINT', (24 + 8.2 * cos(a), 30 + 8.2 * sin(a), 0.3), 90, (1.0, 0.70, 0.30), 0.3, 'ring_arc', haze=0.5)
    # one light per head, in its element, just in front of / under the muzzle
    for el, col in ELEMENTS.items():
        head = next((o for o in hydra if o.name.startswith('hydra_head_' + el)), None)
        if not head:
            continue
        idx = hydra.index(head)
        neck = hydra[idx - 1]
        pts = [head.matrix_world @ Vector(c) for c in head.bound_box]
        centre = sum(pts, Vector()) / 8
        fwd = (centre - neck.matrix_world.translation)
        fwd.z = 0
        fwd.normalize()
        light(sc, 'POINT', centre + fwd * 2.6 + Vector((0, 0, -1.2)), 1500, col, 0.5, 'el_' + el, shadow=True, haze=0.35)
        light(sc, 'POINT', centre - fwd * 3.0 + Vector((0, 0, 2.0)), 600, col, 0.6, 'el2_' + el, haze=0.3)  # tint on the neck behind

    # --- haze: a box of thin scatter around the sanctuary -------------------------------------------------------
    x0, x1, y0, y1, z0, z1 = -40, 88, -40, 100, -1, 40
    box = bpy.data.meshes.new('haze')
    box.from_pydata([(x0, y0, z0), (x1, y0, z0), (x1, y1, z0), (x0, y1, z0), (x0, y0, z1), (x1, y0, z1), (x1, y1, z1), (x0, y1, z1)], [],
                    [(0, 3, 2, 1), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)])
    hm = bpy.data.materials.new('haze')
    hm.use_nodes = True
    hm.node_tree.nodes.clear()
    vs = hm.node_tree.nodes.new('ShaderNodeVolumeScatter')
    vs.inputs['Color'].default_value = (0.75, 0.84, 1.0, 1)
    vs.inputs['Density'].default_value = 0.0028
    vs.inputs['Anisotropy'].default_value = 0.35
    vo = hm.node_tree.nodes.new('ShaderNodeOutputMaterial')
    hm.node_tree.links.new(vs.outputs[0], vo.inputs['Volume'])
    box.materials.append(hm)
    sc.collection.objects.link(bpy.data.objects.new('haze', box))

    build_compositor(sc)

    cam = bpy.data.objects.new('cam', bpy.data.cameras.new('cam'))
    cam.data.clip_start = 0.1
    cam.data.clip_end = 600
    sc.collection.objects.link(cam)
    sc.camera = cam
    os.makedirs(os.path.join(OUT, '_render'), exist_ok=True)

    def shoot(spec, w, h, path, moon_from):
        cam.data.lens = spec['lens']
        cam.location = b(spec['cam'])
        cam.rotation_euler = (b(spec['tgt']) - b(spec['cam'])).to_track_quat('-Z', 'Y').to_euler()
        if moon_from:
            d = (b(moon_from[0]) - b(moon_from[1])).normalized()
        else:
            d = Vector((0.12, 0.72, 0.68)).normalized()
        md.inputs[0].default_value, md.inputs[1].default_value, md.inputs[2].default_value = d
        # the moon light comes from the moon, but never lower than ~40 deg (the gate would shade the whole hydra)
        sd = Vector((d.x, d.y, max(d.z, 0.66 * (d.x * d.x + d.y * d.y) ** 0.5 * 1.3))).normalized()
        sun.rotation_euler = (-sd).to_track_quat('-Z', 'Y').to_euler()
        sc.render.resolution_x, sc.render.resolution_y = int(w * SCALE), int(h * SCALE)
        sc.render.resolution_percentage = 100
        sc.render.filepath = path
        bpy.ops.render.render(write_still=True)
        print('rendered', path)

    for name in SHOTS_ONLY:
        s = SHOTS[name]
        moon = (s['moon'], s['cam']) if s['moon'] else None
        if MASTERS:
            shoot(s, 1920, 1080, os.path.join(OUT, '_render', 'hydra_%s_master.png' % name), moon)
        if COVERS:
            shoot(s['cover'], 1260, 1000, os.path.join(OUT, '_render', 'hydra_%s_cover.png' % name), (s['moon'], s['cover']['cam']))
    print('THUMBNAIL RENDER DONE')


main()
