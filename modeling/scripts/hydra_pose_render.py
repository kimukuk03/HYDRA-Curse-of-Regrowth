# HYDRA (Agent A) - offline check of the in-game placement: loads the EXPORTED GLBs and places them with the DCL
# world matrices dumped by .tools/hydra-dump.ts (same math as src/hydra/index.ts), using the Explorer's convention
# (glTF x is mirrored: DCL = (-gx, gy, gz)). If a part points the wrong way here it will in the game too.
#
#   blender -b --factory-startup -P modeling/scripts/hydra_pose_render.py -- .tools/out/hydra/pose_idle3.json [more.json[@front,top]]
# Views: front (in front of the body, turns with it), player (spawn side), top (north up), rear. '@a,b' limits the views.
# Output: modeling/renders/hydra_pose_<name>_<view>.png
import bpy, os, sys, json
from math import radians, sin, cos
from mathutils import Matrix, Vector

HERE = os.path.dirname(os.path.abspath(__file__))
PROJECT = os.path.dirname(os.path.dirname(HERE))
GLB_DIR = os.path.join(PROJECT, 'assets', 'models', 'hydra')
OUT = os.path.join(PROJECT, 'modeling', 'renders')
ARGS = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
# Phase 28: 'prefix=p28_after' -> files are named hydra_<prefix>_<name>_<view>.png (default prefix: pose)
PREFIX = 'pose'
for _a in list(ARGS):
    if _a.startswith('prefix='):
        PREFIX = _a[7:]
        ARGS.remove(_a)
    elif _a.startswith('glbdir='):  # Phase 29: render another GLB set (e.g. the Phase 28 backup) for before / after
        GLB_DIR = _a[7:]
        ARGS.remove(_a)

# imported mesh coords (Blender, after the importer's Y-up -> Z-up) -> glTF coords
A = Matrix(((1, 0, 0, 0), (0, 0, 1, 0), (0, -1, 0, 0), (0, 0, 0, 1)))
# glTF -> DCL local (the Explorer mirrors X)
M = Matrix.Diagonal((-1, 1, 1, 1))
# DCL world (x east, y up, z north; left-handed) -> Blender world (X, Y, Z) = (x, z, y): same picture, Z up
P = Matrix(((1, 0, 0, 0), (0, 0, 1, 0), (0, 1, 0, 0), (0, 0, 0, 1)))

meshes = {}


def mesh_of(name):
    if name not in meshes:
        before = set(bpy.data.objects)
        bpy.ops.import_scene.gltf(filepath=os.path.join(GLB_DIR, name + '.glb'))
        new = [o for o in bpy.data.objects if o not in before and o.type == 'MESH']
        ob = new[0]
        me = ob.data
        me.transform(ob.matrix_world)  # bake whatever node transform the importer made
        meshes[name] = me
        for o in [o for o in bpy.data.objects if o not in before]:
            bpy.data.objects.remove(o)
    return meshes[name]


def look_at(ob, target):
    d = Vector(target) - ob.location
    ob.rotation_euler = d.to_track_quat('-Z', 'Y').to_euler()


def main():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    sc = bpy.context.scene
    for eng in ('BLENDER_EEVEE', 'BLENDER_EEVEE_NEXT'):
        try:
            sc.render.engine = eng
            break
        except TypeError:
            continue
    sc.render.resolution_x, sc.render.resolution_y = 1100, 700
    try:
        sc.view_settings.view_transform = 'Standard'
    except TypeError:
        pass
    w = bpy.data.worlds.new('w')
    w.use_nodes = True
    # Phase 28: mid grey-blue backdrop, dim cool key + mid-dark stone floor ~ the night arena
    # Phase 29: dark slate backdrop for the camera, the old grey-blue only as ambient light
    nt = w.node_tree
    bg = nt.nodes['Background']
    bg.inputs[0].default_value = (0.2, 0.24, 0.33, 1)
    bg2 = nt.nodes.new('ShaderNodeBackground')
    bg2.inputs[0].default_value = (0.035, 0.042, 0.055, 1)
    lp = nt.nodes.new('ShaderNodeLightPath')
    mix = nt.nodes.new('ShaderNodeMixShader')
    nt.links.new(lp.outputs['Is Camera Ray'], mix.inputs[0])
    nt.links.new(bg.outputs[0], mix.inputs[1])
    nt.links.new(bg2.outputs[0], mix.inputs[2])
    nt.links.new(mix.outputs[0], next(n for n in nt.nodes if n.type == 'OUTPUT_WORLD').inputs[0])
    sc.world = w
    sun = bpy.data.objects.new('sun', bpy.data.lights.new('sun', 'SUN'))
    sun.data.energy = 1.6
    sun.data.color = (0.8, 0.88, 1.0)
    sun.rotation_euler = (radians(55), 0, radians(200))
    sc.collection.objects.link(sun)
    cam = bpy.data.objects.new('cam', bpy.data.cameras.new('cam'))
    cam.data.lens = 26
    cam.data.clip_end = 400
    sc.collection.objects.link(cam)
    sc.camera = cam
    ground = bpy.data.meshes.new('ground')
    ground.from_pydata([(0, 0, 0), (48, 0, 0), (48, 48, 0), (0, 48, 0)], [], [(0, 1, 2, 3)])
    gm = bpy.data.materials.new('ground')
    gm.diffuse_color = (0.13, 0.14, 0.15, 1)
    gm.use_nodes = True
    gb = next(n for n in gm.node_tree.nodes if n.type == 'BSDF_PRINCIPLED')
    gb.inputs['Base Color'].default_value = (0.13, 0.14, 0.15, 1)
    gb.inputs['Roughness'].default_value = 0.9
    ground.materials.append(gm)
    sc.collection.objects.link(bpy.data.objects.new('ground', ground))

    for jp in ARGS:
        spec = jp.split('@')
        data = json.load(open(spec[0], encoding='utf-8'))
        if len(spec) > 1:
            data['shots'] = spec[1].split(',')
        coll = bpy.data.collections.new(data['name'])
        sc.collection.children.link(coll)
        for part in data['parts']:
            m = part['m']
            T = Matrix((m[0:4], m[4:8], m[8:12], m[12:16]))
            ob = bpy.data.objects.new(part['glb'], mesh_of(part['glb']))
            ob.matrix_world = P @ T @ M @ A
            coll.objects.link(ob)
        pl = data['player']
        yaw = data.get('yaw', 0.0)
        fx, fz = -sin(yaw), -cos(yaw)  # the body's facing (DCL x, z)
        # views in DCL coords (x, y, z) -> Blender (x, z, y): in front of the body (turns with it), from the player's
        # spawn side, straight down (north up), and from behind (tail)
        shots = [('front', (24 + fx * 30, 6.5, 31 + fz * 30), (24, 6, 31)), ('player', (pl['x'] - 3, 2.5, pl['z'] - 6), (24, 7, 26)),
                 ('close', (24 + fx * 25 + 2.0, 3.5, 31 + fz * 25), (24, 8.6, 31 + fz * 10)),
                 ('top', (24, 62, 23.9), (24, 0, 24)), ('rear', (24 - fx * 24 + fz * 12, 9, 31 - fz * 24 - fx * 12), (24, 2, 31))]
        only = data.get('shots')
        if only:
            shots = [sh for sh in shots if sh[0] in only]
        for nm, loc, tgt in shots:
            cam.location = (loc[0], loc[2], loc[1])
            look_at(cam, (tgt[0], tgt[2], tgt[1]))
            sc.render.filepath = os.path.join(OUT, 'hydra_%s_%s_%s.png' % (PREFIX, data['name'], nm))
            bpy.ops.render.render(write_still=True)
        coll.hide_render = True
        for o in coll.objects:
            o.hide_render = True
    print('POSE RENDER DONE')


main()
