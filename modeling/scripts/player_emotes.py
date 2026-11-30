"""HYDRA: the player's sword emotes, authored on the OFFICIAL Decentraland avatar rig (Phase 29; Phase 32 = FULL-BODY
techniques: every clip is one of five base patterns - cut_h, cut_v, cut_r, thrust, absorb - see "the base patterns").

Run (headless, reproducible):
  blender -b --factory-startup modeling/sources/dcl_rig/Avatar_File.blend -P modeling/scripts/player_emotes.py -- [pose|strip|all] [clip[,clip...]]
    pose  = build + report + render the contact sheets only
    strip = pose + an every-frame strip of each clip (use with a clip list): the in-betweens
    all (default) = also save the .blend and export the GLBs
  Contact sheets: .tools/out/E/sheets/sheet_<none|fire|ice|lightning|absorb>.png, one row per clip, columns =
  SIDE view coil / STRIKE / follow-through, then the same three from BEHIND (the game's third-person camera).
  The stick in the right fist is a render-only stand-in for the sword (it is never exported).

Rig: Avatar_File.blend from https://github.com/decentraland/dcl-blender-toolkit (assets/Avatar_File.blend), dual
licensed GPL-3.0-or-later / Apache-2.0. It is NOT shipped: the exported files hold the 62 deform bones + one clip.
Out: assets/animations/hydra_<clip>_emote.glb, .tools/out/E/sheets/*.png, modeling/sources/hydra_player_emotes.blend

World axes (Blender): avatar faces -Y, its LEFT is +X, up +Z. Pose numbers below are (right, forward, up) metres.
Phase 33 = CROUCH -> EXTEND (spring() on top of the patterns; guard() = the low settle held to the end) and the
strike ~0.1 s EARLIER in the clip, because the Explorer shows a triggered clip 0.1-0.2 s late:
STRIKE FRAME: storm 3 (0.067 s), frost 5 (0.133), plain 7 (0.200), fire 16 (0.500); absorb 31 (1.000). The game's
wind-ups (src/player/tuning.ts ATTACK: storm 0.14, frost 0.20, plain 0.32, fire 0.60) are NOT changed.
(Phase 32 strike frames were 1 + floor(wind-up * 30): storm 5, frost 7, plain 10, fire 19.)
LAST FRAME (the clip fits into one attack cycle): storm 10, frost 12, plain 17, fire 29; absorb 43.
"""
import bpy, math, os, sys, json, struct, collections
import numpy as np
from mathutils import Vector, Quaternion, Matrix

STAGE = sys.argv[sys.argv.index('--') + 1] if '--' in sys.argv and len(sys.argv) > sys.argv.index('--') + 1 else 'all'
# Phase 30: optional 2nd argument = build / render / export ONLY this clip (the other GLBs and the .blend stay untouched)
ONLY = sys.argv[sys.argv.index('--') + 2] if '--' in sys.argv and len(sys.argv) > sys.argv.index('--') + 2 else ''
ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..'))
OUT_DIR = os.path.join(ROOT, 'assets', 'animations')
SHOTS = os.path.join(ROOT, '.tools', 'out', 'E', 'sheets')
BLEND_OUT = os.path.join(ROOT, 'modeling', 'sources', 'hydra_player_emotes.blend')
os.makedirs(OUT_DIR, exist_ok=True)
os.makedirs(SHOTS, exist_ok=True)

arm = bpy.data.objects['Armature']
vl = bpy.context.view_layer
scene = bpy.context.scene
scene.render.fps = 30
scene.render.fps_base = 1.0
BASE = {}
PROPS = {
    'CTRL_Avatar_UpperBody': ['FK > IK Arm L', 'FK > IK Arm R', 'FK > IK Leg L', 'FK > IK Leg R',
                              'IsoRot Arm  FK L', 'IsoRot Arm  FK R'],
    'CTRL_Avatar_Head': ['Inherit Rotation'],
}
FULL = {'L': 'Left', 'R': 'Right'}
SPINE = ('CTRL_FK_Avatar_Spine', 'CTRL_FK_Avatar_Spine1', 'CTRL_FK_Avatar_Spine2')


# ----------------------------------------------------------------------------------------------- rig helpers
def capture_base():
    scene.frame_set(0)
    for pb in arm.pose.bones:
        BASE[pb.name] = (pb.location.copy(), pb.rotation_quaternion.copy(), pb.rotation_euler.copy(),
                         pb.scale.copy(), {k: pb[k] for k in PROPS.get(pb.name, [])})


def reset_all():
    for pb in arm.pose.bones:
        loc, rq, re, sc, props = BASE[pb.name]
        pb.location = loc
        pb.rotation_quaternion = rq
        pb.rotation_euler = re
        pb.scale = sc
        for k, v in props.items():
            pb[k] = v
    vl.update()


def wpos(n): return arm.matrix_world @ arm.pose.bones[n].head
def wtail(n): return arm.matrix_world @ arm.pose.bones[n].tail
def wrot(n): return (arm.matrix_world @ arm.pose.bones[n].matrix).to_3x3().normalized()


def rl(n, axis, deg):
    if isinstance(axis, str):
        axis = {'X': (1, 0, 0), 'Y': (0, 1, 0), 'Z': (0, 0, 1)}[axis]
    pb = arm.pose.bones[n]
    q = Quaternion(axis, math.radians(deg))
    if pb.rotation_mode == 'QUATERNION':
        pb.rotation_quaternion = pb.rotation_quaternion @ q
    else:
        pb.rotation_euler = (pb.rotation_euler.to_quaternion() @ q).to_euler(pb.rotation_mode)


def rw(n, axis, deg):
    if isinstance(axis, str):
        axis = {'X': (1, 0, 0), 'Y': (0, 1, 0), 'Z': (0, 0, 1)}[axis]
    vl.update()
    M = wrot(n)
    rl(n, M.inverted() @ Vector(axis), deg)


def move(n, dx=0, dy=0, dz=0):
    vl.update()
    pb = arm.pose.bones[n]
    M = (arm.matrix_world @ pb.matrix @ pb.matrix_basis.inverted()).to_3x3().normalized()
    pb.location += (M.inverted() @ Vector((dx, dy, dz))) * 100.0


def setprop(n, key, value): arm.pose.bones[n][key] = value


def set_world_rot(n, Rw):
    """World orientation of a control (keeps its position)."""
    vl.update()
    pb = arm.pose.bones[n]
    A = arm.matrix_world.to_3x3().normalized()
    loc, _r, sc = pb.matrix.decompose()
    pb.matrix = Matrix.LocRotScale(loc, (A.inverted() @ Rw).to_quaternion(), sc)
    vl.update()


def key_all(frame, deform=False):
    vl.update()
    for pb in arm.pose.bones:
        if not pb.name.startswith('CTRL_') and not (deform and pb.bone.use_deform):
            continue
        pb.keyframe_insert('location', frame=frame)
        pb.keyframe_insert('rotation_quaternion' if pb.rotation_mode == 'QUATERNION' else 'rotation_euler', frame=frame)
        pb.keyframe_insert('scale', frame=frame)
        for k in PROPS.get(pb.name, []):
            pb.keyframe_insert('["%s"]' % k, frame=frame)


def new_action(name):
    act = bpy.data.actions.new(name)
    slot = act.slots.new('OBJECT', 'Avatar_Animation')
    if arm.animation_data is None:
        arm.animation_data_create()
    arm.animation_data.action = act
    arm.animation_data.action_slot = slot
    act.use_fake_user = True
    return act


def auto_sign(bone, axis, metric, world=False):
    reset_all()
    vl.update()
    before = metric()
    (rw if world else rl)(bone, axis, 15)
    vl.update()
    after = metric()
    reset_all()
    return 1 if after > before else -1


capture_base()
arm.animation_data.action = None  # poses are built from BASE; Starting_Pose must not be re-applied
reset_all()
S = {}
for s in 'LR':
    S['elbow' + s] = auto_sign('CTRL_FK_Avatar_ForeArm.' + s, 'X', lambda: -wpos('Avatar_%sHand' % FULL[s]).y)
S['lean'] = auto_sign('CTRL_FK_Avatar_Spine', 'X', lambda: -wpos('Avatar_Neck').y, world=True)   # + = forward
S['twist'] = auto_sign('CTRL_FK_Avatar_Spine', 'Z', lambda: wpos('Avatar_RightArm').y * -1, world=True)  # + = right shoulder forward = chest turns LEFT
S['hip'] = auto_sign('CTRL_Avatar_UpperBody', 'Z', lambda: -wpos('Avatar_RightUpLeg').y, world=True)     # + = right hip forward = pelvis turns LEFT
S['side'] = auto_sign('CTRL_FK_Avatar_Spine', 'Y', lambda: -wpos('Avatar_Neck').x, world=True)           # + = to the avatar's right
print('SIGNS', S)

# neutral wrist: hand relative to the forearm in the idle, and the IK control's offset to the hand it drives
WR = {}
for s in 'LR':
    reset_all()
    rel = wrot('Avatar_%sForeArm' % FULL[s]).inverted() @ wrot('Avatar_%sHand' % FULL[s])
    setprop('CTRL_Avatar_UpperBody', 'FK > IK Arm ' + s, 1.0)
    vl.update()
    off = wrot('CTRL_IK_Avatar_Hand.' + s).inverted() @ wrot('Avatar_%sHand' % FULL[s])
    WR[s] = (rel, off)
reset_all()
IDLE_HAND = {s: wpos('Avatar_%sHand' % FULL[s]).copy() for s in 'LR'}
IDLE_ELBOW = {s: wpos('Avatar_%sForeArm' % FULL[s]).copy() for s in 'LR'}
print('IDLE shoulderR', [round(v, 3) for v in wpos('Avatar_RightArm')], 'handR', [round(v, 3) for v in IDLE_HAND['R']],
      'upper', round((wpos('Avatar_RightForeArm') - wpos('Avatar_RightArm')).length, 3),
      'fore', round((wpos('Avatar_RightHand') - wpos('Avatar_RightForeArm')).length, 3),
      'hips', [round(v, 3) for v in wpos('Avatar_Hips')])


def P(right, fwd, up): return Vector((-right, -fwd, up))


FINGERS = ('Index', 'Middle', 'Ring', 'Pinky')


def hand_frame(full, rig=None):
    rig = rig or arm
    W = lambda b_: rig.matrix_world @ rig.pose.bones['Avatar_%sHand%s' % (full, b_)].head
    h, i1, p1 = W(''), W('Index1'), W('Pinky1')
    fwd, across = ((i1 + p1) / 2 - h).normalized(), (p1 - i1).normalized()
    n = fwd.cross(across).normalized()
    return fwd, (n if (W('Thumb1') - i1).dot(n) > 0 else -n), across


def finger_report(full, rig=None):
    rig = rig or arm
    W = lambda b_: rig.matrix_world @ rig.pose.bones['Avatar_%sHand%s' % (full, b_)].head
    fwd, n, across = hand_frame(full, rig)
    return {f: tuple(round((W(f + '4') - W(f + '1')).dot(v) * 100, 1) for v in (fwd, n, across)) for f in FINGERS}


def auto_sign_pm(pose_fn, metric, deg=50):
    reset_all(); pose_fn(deg); vl.update(); plus = metric()
    reset_all(); pose_fn(-deg); vl.update(); minus = metric()
    reset_all()
    return 1 if plus > minus else -1


def _finger_signs(s):
    reset_all()
    _f, n_, _a = hand_frame(FULL[s])
    S['curl' + s] = auto_sign_pm(lambda d: [rl('CTRL_Avatar_HandIndex%d.%s' % (k, s), 'Z', d) for k in (1, 2, 3)],
                                 lambda: wpos('Avatar_%sHandIndex4' % FULL[s]).dot(n_))
    S['thumbcurl' + s] = auto_sign_pm(lambda d: [rl('CTRL_Avatar_HandThumb%d.%s' % (k, s), 'Z', d) for k in (2, 3)],
                                      lambda: wpos('Avatar_%sHandThumb4' % FULL[s]).dot(n_), 35)
    S['thumbacross' + s] = auto_sign_pm(lambda d: rl('CTRL_Avatar_HandThumb1.' + s, 'X', d),
                                        lambda: -(wpos('Avatar_%sHandThumb4' % FULL[s]) - wpos('Avatar_%sHandPinky1' % FULL[s])).length, 35)


for _s in 'LR':
    _finger_signs(_s)
print('FINGER SIGNS', {k: v for k, v in S.items() if 'curl' in k or 'thumb' in k})


def fist(s, k=1.0):
    """Grip on the hilt: curl on local Z (the middle joint most), thumb across."""
    for f in FINGERS:
        for j, deg in ((1, 60), (2, 70), (3, 45)):
            rl('CTRL_Avatar_Hand%s%d.%s' % (f, j, s), 'Z', S['curl' + s] * deg * k)
    rl('CTRL_Avatar_HandThumb1.' + s, 'X', S['thumbacross' + s] * 35 * k)
    for j, deg in ((2, 30), (3, 45)):
        rl('CTRL_Avatar_HandThumb%d.%s' % (j, s), 'Z', S['thumbcurl' + s] * deg * k)


def hand(s, target, pole=None, wrist=()):
    """IK hand of side s to a world point, wrist kept in line with the forearm (+ optional world-axis cock)."""
    setprop('CTRL_Avatar_UpperBody', 'FK > IK Arm ' + s, 1.0)
    ctrl = 'CTRL_IK_Avatar_Hand.' + s
    if pole is not None:
        vl.update()
        pc = 'CTRL_IK_Avatar_Elbow.' + s
        d = Vector(pole) - wpos(pc)
        move(pc, d.x, d.y, d.z)
    for _ in range(3):
        vl.update()
        d = Vector(target) - wpos(ctrl)
        move(ctrl, d.x, d.y, d.z)
        vl.update()
        rel, off = WR[s]
        set_world_rot(ctrl, wrot('Avatar_%sForeArm' % FULL[s]) @ rel @ off.inverted())
    for axis, deg in wrist:
        rw(ctrl, axis, deg)
    vl.update()


# ----------------------------------------------------------------------------------------------- Phase 32: FULL BODY
# Every clip is built from one of five base patterns (cut_h, cut_v, cut_r, thrust, absorb): coil (weight on the back
# leg, hips + shoulders wound up, blade drawn back) -> STRIKE (the front foot has stepped and is planted, the hips are
# already through, the shoulders square, the arm long) -> follow-through (weight over the front leg, everything turned
# through) -> back to the idle. Arms are aimed RELATIVE to the shoulder after the body is posed, so a deep twist or a
# lunge never leaves the hand behind.
reset_all()
vl.update()
ARM_LEN = {s: (wpos('Avatar_%sForeArm' % FULL[s]) - wpos('Avatar_%sArm' % FULL[s])).length
           + (wpos('Avatar_%sHand' % FULL[s]) - wpos('Avatar_%sForeArm' % FULL[s])).length for s in 'LR'}
LEG_LEN = {s: (wpos('Avatar_%sLeg' % FULL[s]) - wpos('Avatar_%sUpLeg' % FULL[s])).length
           + (wpos('Avatar_%sFoot' % FULL[s]) - wpos('Avatar_%sLeg' % FULL[s])).length for s in 'LR'}
HEAD_REST = wrot('Avatar_Head').copy()
HEAD_Z0 = wpos('Avatar_Head').z   # the POSE report prints how far the head is below (-) / above the idle
KNEE_REST = {s: (wpos('CTRL_Avatar_Knee.' + s) - wpos('Avatar_%sLeg' % FULL[s])).copy() for s in 'LR'}
print('ARM_LEN', {k: round(v, 3) for k, v in ARM_LEN.items()}, 'LEG_LEN', {k: round(v, 3) for k, v in LEG_LEN.items()},
      'KNEE_REST', {k: [round(x, 2) for x in v] for k, v in KNEE_REST.items()})
LAST = {}


def shoulder(s): return wpos('Avatar_%sArm' % FULL[s])


def knee(s, yaw):
    """Knee pole: in front of the leg, along the toes (yaw = toe-out degrees)."""
    f = FULL[s]
    sgn = -1 if s == 'R' else 1
    a = math.radians(yaw)
    toe = Vector((sgn * math.sin(a), -math.cos(a), 0))
    for _ in range(2):
        vl.update()
        tgt = (wpos('Avatar_%sUpLeg' % f) + wpos('Avatar_%sFoot' % f)) / 2 + toe * max(0.4, KNEE_REST[s].length)
        d = tgt - wpos('CTRL_Avatar_Knee.' + s)
        move('CTRL_Avatar_Knee.' + s, d.x, d.y, d.z)


def apply(p):
    """One key pose. Fields (all optional), metres / degrees, (right, forward, up):
    cog, footR / footL (offset from the idle; 3rd value = lift), yawR / yawL (toe-out), hip (+ = pelvis turns LEFT),
    pitch (pelvis + trunk tip forward), twist (+ = chest turns LEFT), lean, side, headk (0..1: how level the head stays),
    armR / armL = ((direction from the shoulder), reach 0..1), grip = two-handed (left hand on the hilt; armR is then
    aimed from the middle of the chest), poleR / poleL (elbow, offset from the shoulder), openL, wristR."""
    reset_all()
    LAST.clear()
    c = p.get('cog')
    if c:
        move('CTRL_Avatar_UpperBody', -c[0], -c[1], c[2])
    for s in 'RL':
        f = p.get('foot' + s)
        if f:
            move('CTRL_IK_Foot.' + s, -f[0], -f[1], f[2] if len(f) > 2 else 0)
        y = p.get('yaw' + s, 0)
        if y:
            rw('CTRL_IK_Foot.' + s, 'Z', -y if s == 'R' else y)
        if p.get('heel' + s):   # Phase 33: heel off the floor (the foot tips onto its toes; give the foot a lift as well)
            rw('CTRL_IK_Foot.' + s, 'X', S['lean'] * p['heel' + s])
    if p.get('hip'):
        rw('CTRL_Avatar_UpperBody', 'Z', S['hip'] * p['hip'])
    if p.get('pitch'):
        rw('CTRL_Avatar_UpperBody', 'X', S['lean'] * p['pitch'])
    for n in SPINE:
        if p.get('twist'):
            rw(n, 'Z', S['twist'] * p['twist'] / 3)
        if p.get('lean'):
            rw(n, 'X', S['lean'] * p['lean'] / 3)
        if p.get('side'):
            rw(n, 'Y', S['side'] * p['side'] / 3)
    vl.update()
    if USE_KNEES:
        for s in 'RL':
            knee(s, p.get('yaw' + s, 0))
    # the eyes stay on the target: the head is turned most of the way back to where it looks in the idle
    k = p.get('headk', 0.75)
    if k:
        vl.update()
        goal = wrot('Avatar_Head').to_quaternion().slerp(HEAD_REST.to_quaternion(), k).to_matrix()
        for _ in range(2):
            vl.update()
            set_world_rot('CTRL_Avatar_Head', (goal @ wrot('Avatar_Head').inverted()) @ wrot('CTRL_Avatar_Head'))
    vl.update()
    grip = p.get('grip')
    for s in 'RL':
        a = p.get('arm' + s)
        if s == 'L' and grip:
            hr = wpos('Avatar_RightHand')
            if p.get('gripoff'):
                tgt = hr + P(*p['gripoff'])
            else:
                tgt = hr + (shoulder('L') - hr).normalized() * 0.11 + Vector((0, 0, -0.04))
        elif a is None:
            continue
        else:
            d, reach = a
            if grip:
                mid = (shoulder('R') + shoulder('L')) / 2
                tgt = mid + P(*d).normalized() * reach * ARM_LEN['R']
                for _ in range(10):
                    if max((tgt - shoulder(x)).length for x in 'RL') <= 0.94 * ARM_LEN['R']:
                        break
                    tgt = mid + (tgt - mid) * 0.94
            else:
                tgt = shoulder(s) + P(*d).normalized() * reach * ARM_LEN[s]
        # the elbow's pole is given in the CHEST's frame (out, back, down), so it turns with the hips + shoulders
        po = p.get('pole' + s, (0.35 if s == 'R' else -0.35, -0.3, -0.35))
        yaw = Matrix.Rotation(math.radians(p.get('hip', 0) + p.get('twist', 0)), 3, 'Z')
        hand(s, tgt, shoulder(s) + yaw @ P(*po), p.get('wrist' + s, ()))
        if s == 'R' and p.get('blade'):
            # the wrist is cocked (at most MAX_COCK degrees) so that the blade - it leaves the fist on the thumb side -
            # points where this moment of the cut needs it: back in the coil, at the target in the strike, through after
            vl.update()
            _f, _n, across = hand_frame('Right')
            b, d = (-across).normalized(), P(*p['blade']).normalized()
            ang = math.degrees(b.angle(d))
            if ang > 1:
                rw('CTRL_IK_Avatar_Hand.R', tuple(b.cross(d).normalized()), min(ang, MAX_COCK))
                vl.update()
                _f, _n, across = hand_frame('Right')
                LAST['blade'] = (ang, math.degrees((-across).normalized().angle(d)))
        if not p.get('open' + s):
            fist(s)
        LAST[s] = tgt.copy()
    vl.update()


def idle(sides):
    """The Starting_Pose, with the IK hand controls parked on the idle hands (the FK > IK blend then starts there)."""
    reset_all()
    for s in sides:
        hand(s, IDLE_HAND[s], IDLE_ELBOW[s] + Vector((0, 0.3, 0)))
        setprop('CTRL_Avatar_UpperBody', 'FK > IK Arm ' + s, 0.0)
    vl.update()


def in_area():
    bad = []
    h = wpos('Avatar_Hips')
    if abs(h.x) > 1.0 or abs(h.y) > 1.0:
        bad.append('ROOT')
    for pb in arm.pose.bones:
        if pb.bone.use_deform:
            for q in (wpos(pb.name), wtail(pb.name)):
                if abs(q.x) > 2.0 or abs(q.y) > 2.0 or q.z < -0.01 or q.z > 4.0:
                    bad.append(pb.name)
                    break
    return bad


PROBLEMS = []


def report(clip, frame, p):
    vl.update()
    r2 = lambda v: [round(x, 2) for x in v]
    head = wpos('Avatar_Head')
    hr, hl = wpos('Avatar_RightHand'), wpos('Avatar_LeftHand')
    toes = min(wpos('Avatar_LeftToeBase').z, wpos('Avatar_RightToeBase').z, wtail('Avatar_LeftToeBase').z, wtail('Avatar_RightToeBase').z)
    miss = (LAST['R'] - hr).length if 'R' in LAST else 0.0
    missl = (LAST['L'] - hl).length if 'L' in LAST else 0.0
    legs = {s: (wpos('Avatar_%sFoot' % FULL[s]) - wpos('Avatar_%sUpLeg' % FULL[s])).length / LEG_LEN[s] for s in 'RL'}
    area = in_area()
    flags = []
    if toes < -0.01: flags.append('TOES %.3f' % toes)
    if (hr - head).length < 0.27: flags.append('HANDR-HEAD %.2f' % (hr - head).length)
    if (hl - head).length < 0.27: flags.append('HANDL-HEAD %.2f' % (hl - head).length)
    if (hr - hl).length < 0.09: flags.append('HANDS %.2f' % (hr - hl).length)
    if miss > 0.06 or missl > 0.06: flags.append('ARM MISS R %.2f L %.2f' % (miss, missl))
    for s in 'RL':
        if legs[s] > 1.004: flags.append('LEG %s STRETCHED %.3f' % (s, legs[s]))
    if area: flags.append('AREA %s' % area[:3])
    if flags: PROBLEMS.append((clip, frame, flags))
    hp = wpos('Avatar_Hips')
    bl = LAST.get('blade')
    print('POSE %-16s f%02d HEAD %+.2f hips(right,fwd,up) %s handR %s handL %s legs R %.2f L %.2f blade off %s toes %.3f %s' % (
        clip, frame, head.z - HEAD_Z0, r2((-hp.x, -hp.y, hp.z)), r2((-hr.x, -hr.y, hr.z)), r2((-hl.x, -hl.y, hl.z)), legs['R'], legs['L'],
        ('%.0f>%.0f' % bl) if bl else '-', toes, flags or 'ok'))


# ----------------------------------------------------------------------------------------------- the base patterns
USE_KNEES = True
MAX_COCK = 55.0


def blades(poses, dirs):
    """Where the blade points (right, forward, up) at the coil, the strike and the follow-through."""
    for p, d in zip(poses, dirs):
        p['blade'] = d
    return poses


def cut_h(s, a=1.0, c=1.0, low=0.0, two=False, hc=0.0, hs=0.0, hf=0.0):
    """HORIZONTAL CUT. s = +1: the blade travels from my LEFT to my RIGHT (wound up on the left, the RIGHT foot steps
    in); s = -1: right to left (wound up on the right, the LEFT foot steps in). a = size of the step / drop, c = how
    much coil, low = extra knee bend, hc / hs / hf = extra hand height at coil / strike / follow."""
    stp, bck = ('R', 'L') if s > 0 else ('L', 'R')
    sx = 1 if stp == 'R' else -1
    feet0 = {'foot' + stp: (sx * 0.06, 0.02), 'foot' + bck: (-sx * 0.10 * c, -0.16 * c), 'yaw' + bck: 35 * c}
    feet1 = {'foot' + stp: (sx * 0.18, 0.44 * a), 'yaw' + stp: 8, 'foot' + bck: (-sx * 0.12, -0.20), 'yaw' + bck: 50}
    if two:
        if s > 0:
            rc, rs, rf = ((-0.9, 0.0, -0.45 + hc), 0.8), ((0.05, 1, -0.25 + hs), 0.9), ((0.95, -0.05, 0.1 + hf), 0.8)
        else:
            rc, rs, rf = ((0.9, -0.15, 0.2 + hc), 0.8), ((-0.05, 1, -0.25 + hs), 0.9), ((-0.9, 0.1, -0.4 + hf), 0.8)
        lc = ls = lf = None
    elif s > 0:
        rc, rs, rf = ((-0.8, 0.4, 0.05 + hc), 0.9), ((0.2, 1, -0.05 + hs), 1.0), ((1, -0.15, 0.1 + hf), 0.97)
        lc, ls, lf = ((-0.6, -0.2, -0.7), 0.8), ((-0.7, -0.4, -0.4), 0.85), ((-0.8, 0.15, -0.2), 0.85)
    else:
        rc, rs, rf = ((0.8, -0.45, 0.3 + hc), 0.92), ((-0.1, 1, -0.05 + hs), 1.0), ((-0.9, 0.5, -0.4 + hf), 0.92)
        lc, ls, lf = ((-0.15, 1, -0.05), 0.8), ((-0.6, -0.3, -0.6), 0.7), ((-0.7, -0.6, -0.3), 0.8)
    tw = 62 if two else 54
    coil = dict(cog=(-s * 0.13 * c, -0.10 * c, -(0.08 + 0.12 * c) * a - low), hip=s * 24 * c, twist=s * tw * c, lean=6, armR=rc, armL=lc, **feet0)
    strike = dict(cog=(s * 0.04, 0.20 * a, -0.19 * a - low), hip=-s * 14, twist=s * 6, lean=10, armR=rs, armL=ls, **feet1)
    follow = dict(cog=(s * 0.13, 0.23 * a, -0.15 * a - low), hip=-s * 30, twist=-s * tw, lean=8, armR=rf, armL=lf, **feet1)
    if s < 0:   # the trailing right foot is drawn in as the hips turn through (its leg would be over-stretched)
        follow['footR'] = (0.12, -0.10)
    for p in (coil, strike, follow):
        if two:
            p['grip'] = True
            del p['armL']
    if s > 0:
        return blades((coil, strike, follow), ((-0.7, -0.6, 0.4), (0.35, 1, 0.1), (1, -0.5, 0.15)))
    return blades((coil, strike, follow), ((0.6, -0.7, 0.45), (-0.35, 1, 0.1), (-1, -0.2, 0.0)))


def cut_v(a=1.0, c=1.0, two=False, fold=0.0):
    """DOWNWARD CUT. One hand: wound up over the right shoulder, the LEFT foot steps in, the body folds over the cut
    and the blade ends low on the left. Two hands (fire): over the head, the RIGHT foot stamps in, straight down.
    fold = crouch of the coil (frost: the body folds, then extends)."""
    if two:
        up = dict(poleR=(0.6, 0.25, 0.25), poleL=(-0.6, 0.25, 0.25))
        coil = dict(cog=(0, -0.12, -0.06), lean=-12, armR=((0.12, 0.12, 1), 0.92), grip=True, gripoff=(-0.13, 0.0, 0.0), headk=1.0,
                    footR=(0.14, -0.02), yawR=20, footL=(-0.14, -0.14), yawL=30, **up)
        feet1 = dict(footR=(0.14, 0.56), footL=(-0.16, -0.24), yawL=50)
        strike = dict(cog=(0, 0.24, -0.30), lean=20, pitch=10, armR=((0, 1, -0.15), 0.9), grip=True, **feet1)
        follow = dict(cog=(0, 0.30, -0.36), lean=30, pitch=22, armR=((0, 0.7, -0.85), 0.86), grip=True, **feet1)
        return blades((coil, strike, follow), ((0, -0.75, 0.65), (0, 1, 0.35), (0, 0.9, -0.45)))
    coil = dict(cog=(0.05 * c, -0.10 * c, -0.03 - fold), hip=-14 * c, twist=-26 * c, lean=-14 * c + fold * 70, armR=((0.3, -0.35, 1), 0.9),
                poleR=(0.6, 0.2, 0.2), armL=((-0.2, 1, 0.25), 0.75), footR=(0.10, -0.16 * c), yawR=40 * c, footL=(-0.05, 0.02))
    feet1 = dict(footL=(-0.14, 0.44 * a), yawL=5, footR=(0.12, -0.20), yawR=50)
    strike = dict(cog=(-0.03, 0.20 * a, -0.19 * a), hip=10, twist=6, lean=18, armR=((0.0, 1, 0.0), 1.0), armL=((-0.6, -0.3, -0.6), 0.7), **feet1)
    follow = dict(cog=(-0.07, 0.25 * a, -0.28 * a), hip=20, twist=32, lean=30, pitch=8, armR=((-0.35, 0.7, -0.75), 0.95), armL=((-0.7, -0.6, -0.2), 0.8), **feet1)
    return blades((coil, strike, follow), ((0.3, -0.75, 0.6), (0, 1, 0.35), (-0.3, 0.85, -0.45)))


def cut_r(a=1.0, c=1.0):
    """RISING CUT. Deep crouch wound up on the left, the blade low at the left hip; the legs drive up and forward (the
    RIGHT foot steps in); the body ends tall and open, the blade high on the right."""
    coil = dict(cog=(-0.08 * c, -0.04 * c, -(0.12 + 0.22 * c) * a), hip=18 * c, twist=42 * c, lean=8 + 14 * c, armR=((-0.6, 0.45, -0.7), 0.9),
                armL=((-0.7, -0.3, -0.5), 0.8), footL=(-0.12 * c, -0.14 * c), yawL=35 * c, footR=(0.06, 0.02))
    feet1 = dict(footR=(0.18, 0.42 * a), yawR=8, footL=(-0.12, -0.18), yawL=50)
    strike = dict(cog=(0.04, 0.18 * a, -0.17 * a), hip=-10, twist=0, lean=6, armR=((0.2, 1, 0.3), 1.0), armL=((-0.7, -0.4, -0.5), 0.85), **feet1)
    follow = dict(cog=(0.11, 0.20 * a, -0.11 * a), hip=-26, twist=-44, lean=-8, armR=((0.7, 0.15, 0.85), 0.95), armL=((-0.7, 0.1, -0.5), 0.85), **feet1)
    return blades((coil, strike, follow), ((-0.5, -0.6, -0.6), (0.2, 1, 0.35), (0.6, -0.35, 0.75)))


def thrust(a=1.0):
    """LUNGE-THRUST. Folded down and back over the left leg, the sword hand drawn to the ribs, the free hand aiming;
    then the right foot shoots out, the right side turns in behind the point, the back heel leaves the floor and the
    free arm is thrown back: one long line from the back foot to the point."""
    coil = dict(cog=(0.0, -0.12, -0.31), hip=-25, twist=-32, lean=20, pitch=10, armR=((0.25, -0.75, -0.1), 0.6), poleR=(0.5, -0.8, -0.1),
                armL=((-0.1, 1, 0.05), 0.85), openL=True, footL=(-0.08, 0.05), footR=(0.10, -0.15), yawR=50)
    strike = dict(cog=(0, 0.36 * a, -0.24), hip=35, twist=30, lean=12, armR=((-0.15, 1, 0.0), 1.0), armL=((-0.5, -0.8, -0.1), 0.9),
                  footR=(0.08, 0.68 * a), footL=(-0.10, -0.18, 0.04), yawL=40, heelL=14)
    follow = dict(cog=(0, 0.35 * a, -0.19), hip=33, twist=28, lean=8, armR=((-0.15, 1, 0.03), 0.98), armL=((-0.5, -0.8, -0.15), 0.9),
                  footR=(0.08, 0.68 * a), footL=(-0.10, -0.10, 0.07), yawL=30, heelL=22)
    return blades((coil, strike, follow), ((0, 1, 0.1), (0, 1, 0.02), (0, 1, 0.02)))


def spring(poses, crouch=0.27, fold=28, rise=0.05, drive=0.0, mid=0.45, draw=True):
    """Phase 33: CROUCH -> EXTEND on top of any one-handed pattern. The coil becomes a real crouch (hips `crouch` m
    down, pelvis + trunk folded `fold` degrees: knees, hips and back together), the strike is the body half way up
    and driving forward, the follow-through is the full extension: nearly standing (`rise` m below the idle), the
    weight over the front leg, the trailing foot drawn in with its heel off the floor."""
    coil, strike, follow = poses
    c = coil['cog']
    coil['cog'] = (c[0], c[1], -crouch)
    coil['pitch'] = fold * 0.45
    coil['lean'] = max(coil.get('lean', 0), fold * 0.55)
    s = strike['cog']
    strike['cog'] = (s[0], s[1] + drive, -crouch * mid)   # mid: how low the body still is at the strike (fire: heavy)
    f = follow['cog']
    follow['cog'] = (f[0], f[1] + drive, -rise)
    follow['lean'] = min(follow.get('lean', 0), 8)
    follow.pop('pitch', None)
    for side in ('RL' if draw else ''):   # draw False (fire): the wide stance stays planted
        k = 'foot' + side
        if follow[k][1] < 0:   # the trailing foot
            strike[k] = (strike[k][0], -0.10, 0.03)
            strike['heel' + side] = 12
            follow[k] = (follow[k][0], 0.0, 0.07)
            follow['heel' + side] = 22
            follow['yaw' + side] = 25
    return poses


def guard(f):
    """What the body settles into after the cut and holds until the last two frames: half a crouch, the blade still
    on the side it ended on. In a held burst the next coil starts from (nearly) here, not from standing upright."""
    c = f['cog']
    g = dict(cog=(c[0] * 0.4, 0.05, -0.15), hip=f.get('hip', 0) * 0.4, twist=f.get('twist', 0) * 0.4, lean=10)
    for side in 'RL':
        ft = f.get('foot' + side)
        if ft:
            g['foot' + side] = (ft[0], ft[1] * 0.45)
        if f.get('yaw' + side):
            g['yaw' + side] = f['yaw' + side] * 0.6
    d = f['armR'][0]
    if f.get('grip'):
        g['grip'] = True
        g['armR'] = ((d[0] * 0.5, 0.8, -0.35), 0.62)
    else:
        g['armR'] = ((d[0] * 0.6 + 0.15, 0.7, -0.45), 0.75)
        g['armL'] = ((-0.35, 0.6, -0.5), 0.6)
    g['blade'] = (d[0] * 0.4, 0.6, 0.75)
    return g


# Phase 33 frames: (crouch reached, deepest coil, STRIKE, full extension, guard from, guard until, last frame).
# The Explorer shows a triggered clip ~0.1-0.2 s late, so the crouch is at the very start and the strike comes ~0.1 s
# BEFORE the slash leaves in clip time (the game's wind-ups: plain 0.32 s, fire 0.60, frost 0.20, storm 0.14 - not
# changed). Clip strike: plain f7 = 0.200 s, fire f16 = 0.500, frost f5 = 0.133, storm f3 = 0.067.
# Lengths fit one attack cycle (plain 0.55 s, fire 0.95, frost 0.38, storm 0.30).
FR = {'none': (3, 5, 7, 10, 13, 15, 17), 'fire': (4, 12, 16, 20, 24, 27, 29), 'ice': (3, 3, 5, 7, 9, 11, 12), 'lightning': (2, 2, 3, 5, 7, 9, 10)}
# (frost and storm hold the guard until the frame before the last: in a held burst - 0.38 / 0.30 s cycles - the body
#  only brushes the idle between two hits instead of standing up)


def mk(name, el, poses, base, early=None):
    c0, c1, st, fo, g0, g1, end = FR[el]
    coil, strike, follow = poses
    keys = []
    if c1 > c0:   # down at once; the hips and shoulders finish winding up while the body stays low
        if early is None:
            early = dict(coil)
            for k in ('hip', 'twist'):
                if early.get(k):
                    early[k] = early[k] * 0.65
        keys.append((c0, early))
    g = guard(follow)
    keys += [(c1, coil), (st, strike), (fo, follow), (g0, g), (g1, g)]
    return dict(name=name, el=el, strike=st, end=end, keys=keys, base=base, show=(c1, st, fo))


CLIPS = [
    # PLAIN: swordsman basics: crouch, step, rise through the cut
    mk('plain_cut_lr', 'none', spring(cut_h(+1)), 'cut_h L>R'),
    mk('plain_cut_rl', 'none', spring(cut_h(-1)), 'cut_h R>L'),
    mk('plain_rise', 'none', spring(cut_r(), crouch=0.32), 'cut_r'),
    mk('plain_down', 'none', spring(cut_v(c=0.8)), 'cut_v'),
    # FIRE: two hands, deeper, wider, the whole body turns through (stays low: the heavy blade drags the body down)
    mk('fire_sweep_lr', 'fire', spring(cut_h(+1, a=1.3, two=True), crouch=0.42, fold=24, rise=0.24, mid=0.78, draw=False), 'cut_h L>R two-handed'),
    mk('fire_sweep_rl', 'fire', spring(cut_h(-1, a=1.3, two=True), crouch=0.42, fold=24, rise=0.24, mid=0.78, draw=False), 'cut_h R>L two-handed'),
    # the chop gathers from a crouch (f4), rises with the blade to full height over the head (f12), then comes down
    mk('fire_chop', 'fire', cut_v(two=True), 'cut_v two-handed', early=dict(
        cog=(0, -0.06, -0.36), lean=18, pitch=10, armR=((0.15, 0.6, -0.45), 0.7), grip=True, blade=(0.3, -0.5, 0.6),
        footR=(0.14, -0.02), yawR=20, footL=(-0.14, -0.14), yawL=30)),
    # FROST: small and exact, the body folds and extends
    mk('frost_thrust', 'ice', thrust(), 'thrust'),
    mk('frost_cut', 'ice', spring(cut_v(a=0.85, c=0.6), crouch=0.26, fold=32, rise=0.07), 'cut_v folded'),
    mk('frost_draw', 'ice', spring(cut_h(-1, a=0.8, c=0.7, hc=-0.25, hf=0.35), crouch=0.26, fold=32, rise=0.07), 'cut_h R>L short'),
    # STORM: a spring: down in one frame, out in the next, further forward than the others
    mk('storm_snap', 'lightning', spring(cut_r(a=1.0, c=0.6), crouch=0.26, fold=22, rise=0.02, drive=0.05), 'cut_r spring'),
    mk('storm_reverse', 'lightning', spring(cut_h(-1, a=1.0, c=0.6, hc=0.35, hf=-0.2), crouch=0.24, fold=22, rise=0.02, drive=0.05), 'cut_h R>L spring'),
    mk('storm_chop', 'lightning', spring(cut_v(a=1.0, c=0.6), crouch=0.24, fold=22, rise=0.02, drive=0.05), 'cut_v spring'),
]
# ABSORB (1.0 s hold, src/player/tuning.ts ABSORB.seconds): a step towards the orb and a sink onto the front leg, the
# open free hand reaches for it, the blade hangs low behind; while it fills the body rises and the blade comes up; at
# frame 31 (= 1.0 s, the absorb completes) the power is in: the free hand is pulled to the chest and the blade goes
# straight up. One-shot; a cancel stops it with stopEmote.
_af = dict(footL=(-0.10, 0.34), yawL=5, footR=(0.10, -0.10), yawR=40)
CLIPS.append(dict(name='absorb', el='fire', strike=31, end=43, base='absorb', show=(13, 31, 35), keys=[
    (7, dict(cog=(-0.02, 0.10, -0.18), hip=-10, twist=-22, lean=12, armL=((-0.05, 1, 0.25), 0.85), openL=True, armR=((0.5, -0.5, -0.7), 0.85), **_af)),
    (13, dict(cog=(-0.03, 0.16, -0.30), hip=-14, twist=-30, lean=16, armL=((-0.05, 1, 0.3), 0.97), openL=True, armR=((0.6, -0.5, -0.6), 0.9), **_af)),
    (22, dict(cog=(-0.03, 0.15, -0.26), hip=-12, twist=-26, lean=12, armL=((-0.05, 1, 0.35), 0.95), openL=True, armR=((0.75, -0.1, 0.1), 0.9), **_af)),
    (31, dict(cog=(-0.02, 0.10, -0.14), hip=-6, twist=-12, lean=2, armL=((-0.1, 0.9, 0.2), 0.6), openL=True, armR=((0.5, 0.15, 0.85), 0.92), poleR=(0.7, -0.1, 0.0), **_af)),
    (35, dict(cog=(0.0, 0.08, -0.07), twist=6, lean=-8, armL=((0.2, 0.7, -0.3), 0.45), armR=((0.12, 0.1, 1), 0.98), poleR=(0.7, 0.1, 0.2), **_af)),
]))
# ---- Phase 36 DASH SPIN: the end of the dash. 14 frames = 0.433 s, EVERY frame keyed. f0 low forward-leaning dash
# pose (not the idle: the avatar is still moving), f2 coil wound against the turn, f3-f9 one full 360 degree whirl to
# the LEFT with the legs tucked and the sword arm out (the whole rig is turned with CTRL_Avatar_Root, so the turn is
# in Avatar_Hips of the export; 45-70 degrees per frame: never ambiguous), f10 landing wide and low, f12 guard, f13 idle.
SPIN_CTRL = 'CTRL_Avatar_Root'


def _lerp(a, b, t):
    if isinstance(a, dict):
        return {k: _lerp(a[k], b[k], t) for k in a}
    if isinstance(a, tuple):
        return tuple(_lerp(x, y, t) for x, y in zip(a, b))
    return a + (b - a) * t


_dash = dict(cog=(0, 0.05, -0.22), hip=0, twist=-10, lean=22, pitch=12, footR=(0.05, -0.22, 0.05), footL=(-0.05, 0.22, 0.0), yawR=0, yawL=0, heelR=20,
             armR=((0.4, -0.7, -0.5), 0.9), armL=((-0.3, 0.6, -0.3), 0.6), blade=(0.2, -0.9, 0.2))
_coil = dict(cog=(0, 0, -0.30), hip=-15, twist=-35, lean=12, pitch=8, footR=(0.08, -0.05, 0.0), footL=(-0.08, 0.05, 0.0), yawR=10, yawL=0, heelR=0,
             armR=((0.8, -0.4, 0.0), 0.9), armL=((0.2, 0.8, -0.2), 0.6), blade=(0.7, -0.6, 0.2))
_tuck = dict(cog=(0, 0, 0.07), hip=0, twist=20, lean=5, pitch=0, footR=(0.06, 0.0, 0.24), footL=(-0.06, 0.03, 0.30), yawR=0, yawL=0, heelR=0,
             armR=((1, 0.1, -0.05), 0.95), armL=((-0.2, 0.6, -0.3), 0.45), blade=(1, 0.0, 0.1))
_tuck2 = dict(_tuck, cog=(0, 0, 0.03), twist=10, footR=(0.08, -0.02, 0.20), footL=(-0.08, 0.04, 0.22))
_land = dict(cog=(0, 0, -0.30), hip=0, twist=15, lean=14, pitch=6, footR=(0.16, -0.12, 0.0), footL=(-0.16, 0.12, 0.0), yawR=30, yawL=10, heelR=0,
             armR=((0.7, 0.3, -0.3), 0.85), armL=((-0.5, 0.4, -0.5), 0.6), blade=(0.6, 0.6, 0.5))
_grd = dict(_land, cog=(0, 0, -0.16), twist=5, lean=8, pitch=0, footR=(0.10, -0.06, 0.0), footL=(-0.10, 0.06, 0.0), yawR=15, yawL=5)
_K = {0: _dash, 2: _coil, 4: _tuck, 8: _tuck2, 10: _land, 12: _grd}
_YAW = [0, 0, 0, 0, 45, 110, 180, 250, 315, 360, 360, 360, 360]
_keys = []
for _f in range(13):
    _a = max(k for k in _K if k <= _f)
    _b = min(k for k in _K if k >= _f)
    _p = dict(_K[_a]) if _a == _b else _lerp(_K[_a], _K[_b], (_f - _a) / (_b - _a))
    _p['spin'] = _YAW[_f]
    _keys.append((_f + 1, _p))
CLIPS.append(dict(name='dash_spin', el='none', strike=7, end=14, base='dash spin', show=(3, 7, 11), keys=_keys, spinclip=True))
if ONLY:
    CLIPS = [c for c in CLIPS if c['name'] in ONLY.split(',')]   # one name, or several separated by commas
    assert CLIPS, 'no clip named ' + ONLY

ACTS = {}
for clip in CLIPS:
    act = new_action('hydra_' + clip['name'])
    ACTS[clip['name']] = act
    idle('RL')
    key_all(1, deform=True)
    for frame, p in clip['keys']:
        apply(p)
        report(clip['name'], frame, p)
        if frame == clip['strike']:
            print('FINGERS %-16s R (fwd, palm, side cm) %s' % (clip['name'], finger_report('Right')))
        if p.get('spin'):   # Phase 36: the whole posed rig turned about the vertical
            rw(SPIN_CTRL, 'Z', p['spin'])
            vl.update()
            _h = wpos('Avatar_Hips')
            print('SPIN %s f%02d yaw %d hips xy %.3f %.3f z %.3f toes %.3f' % (clip['name'], frame, p['spin'], _h.x, _h.y, _h.z,
                  min(wpos('Avatar_LeftToeBase').z, wpos('Avatar_RightToeBase').z)))
        key_all(frame, deform=(frame == 1))
    idle('RL')
    key_all(clip['end'], deform=True)

print('PROBLEMS', PROBLEMS or 'none')


# ----------------------------------------------------------------------------------------------- check renders
def make_blade():
    """Render-only stand-in for the sword (a stick out of the thumb side of the right fist). Never exported."""
    import bmesh
    reset_all()
    vl.update()
    fwd, n, across = hand_frame('Right')
    h = wpos('Avatar_RightHandMiddle1')
    me = bpy.data.meshes.new('ShapeA_blade')
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    bm.to_mesh(me)
    bm.free()
    ob = bpy.data.objects.new('ShapeA_blade_proxy', me)
    scene.collection.objects.link(ob)
    ob.parent = arm
    ob.parent_type = 'BONE'
    ob.parent_bone = 'Avatar_RightHand'
    vl.update()
    z = (-across).normalized()
    x = (fwd - fwd.dot(z) * z).normalized()
    y = z.cross(x)
    R = Matrix((x, y, z)).transposed()
    ob.matrix_world = Matrix.Translation(h + z * 0.42) @ R.to_4x4() @ Matrix.Diagonal((0.035, 0.012, 0.9, 1.0))


def setup_render():
    scene.render.engine = 'BLENDER_WORKBENCH'
    scene.render.resolution_x = scene.render.resolution_y = TILE
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = 'PNG'
    scene.render.film_transparent = False
    scene.display.shading.light = 'STUDIO'
    scene.display.shading.color_type = 'SINGLE'
    scene.display.shading.single_color = (0.8, 0.7, 0.6)
    for o in bpy.data.objects:
        if o.type == 'MESH' and not o.name.startswith('ShapeA'):
            o.hide_render = True
    cam = bpy.data.objects.new('AuthorCam', bpy.data.cameras.new('AuthorCam'))
    scene.collection.objects.link(cam)
    scene.camera = cam
    # a floor line, so a drop of the hips and a planted foot can be read
    fm = bpy.data.meshes.new('ShapeA_floor')
    fm.from_pydata([(-1.6, -1.6, -0.004), (1.6, -1.6, -0.004), (1.6, 1.6, -0.004), (-1.6, 1.6, -0.004)], [], [(0, 1, 2, 3)])
    scene.collection.objects.link(bpy.data.objects.new('ShapeA_floor', fm))
    return cam


def aim(cam, loc, target):
    cam.location = loc
    cam.rotation_euler = (Vector(target) - Vector(loc)).to_track_quat('-Z', 'Y').to_euler()


TILE = 300
# side = from the avatar's RIGHT (it faces the left edge of the picture); back = the game's third-person camera
VIEWS = {'side': ((-4.3, -0.25, 1.2), (0, -0.25, 0.95)), 'back': ((-1.5, 3.6, 2.1), (0, -0.3, 0.9))}
try:
    make_blade()
except Exception as e:  # the stand-in is a convenience only
    print('BLADE PROXY FAILED', e)
cam = setup_render()
groups = collections.OrderedDict()
for clip in CLIPS:
    act = ACTS[clip['name']]
    arm.animation_data.action = act
    arm.animation_data.action_slot = act.slots[0]
    row = []
    for v in ('side', 'back'):
        for frame in clip['show']:
            scene.frame_set(frame)
            aim(cam, *VIEWS[v])
            path = os.path.join(SHOTS, '%s_f%02d_%s.png' % (clip['name'], frame, v))
            scene.render.filepath = path
            bpy.ops.render.render(write_still=True)
            row.append(path)
    groups.setdefault('absorb' if clip['name'] == 'absorb' else clip['el'], []).append((clip['name'], row))

for gname, rows in groups.items():
    canvas = np.ones((len(rows) * TILE, 6 * TILE, 4), dtype=np.float32)
    for r, (_n, row) in enumerate(rows):
        for c, f in enumerate(row):
            img = bpy.data.images.load(f)
            px = np.array(img.pixels[:], dtype=np.float32).reshape(TILE, TILE, 4)
            rr = len(rows) - 1 - r
            canvas[rr * TILE:(rr + 1) * TILE, c * TILE:(c + 1) * TILE] = px
            canvas[rr * TILE:(rr + 1) * TILE, c * TILE:c * TILE + 2] = (0.2, 0.2, 0.2, 1)
        canvas[(len(rows) - 1 - r) * TILE:(len(rows) - 1 - r) * TILE + 2, :] = (0.2, 0.2, 0.2, 1)
    res = bpy.data.images.new('sheet', 6 * TILE, len(rows) * TILE, alpha=True)
    res.pixels = canvas.ravel().tolist()
    res.filepath_raw = os.path.join(SHOTS, 'sheet_%s.png' % (('sel_' + gname) if ',' in ONLY else (ONLY or gname)))
    res.file_format = 'PNG'
    res.save()
    print('SHEET', res.filepath_raw, 'rows:', [n for n, _r in rows], '| columns: SIDE coil, STRIKE, follow | BACK (game camera) coil, STRIKE, follow')

if STAGE == 'strip':
    # every frame of the clip(s) (every 2nd of the long ones): row 1 = side, row 2 = the game camera. In-betweens check.
    for clip in CLIPS:
        act = ACTS[clip['name']]
        arm.animation_data.action = act
        arm.animation_data.action_slot = act.slots[0]
        frames = list(range(1, clip['end'] + 1, 1 if clip['end'] <= 17 else 2))
        scene.render.resolution_x = scene.render.resolution_y = 220
        canvas = np.ones((2 * 220, len(frames) * 220, 4), dtype=np.float32)
        for r, v in enumerate(('side', 'back')):
            for c, frame in enumerate(frames):
                scene.frame_set(frame)
                aim(cam, *VIEWS[v])
                scene.render.filepath = os.path.join(SHOTS, '_strip.png')
                bpy.ops.render.render(write_still=True)
                img = bpy.data.images.load(scene.render.filepath)
                canvas[(1 - r) * 220:(2 - r) * 220, c * 220:(c + 1) * 220] = np.array(img.pixels[:], dtype=np.float32).reshape(220, 220, 4)
                bpy.data.images.remove(img)
        res = bpy.data.images.new('strip', len(frames) * 220, 2 * 220, alpha=True)
        res.pixels = canvas.ravel().tolist()
        res.filepath_raw = os.path.join(SHOTS, 'strip_%s.png' % clip['name'])
        res.file_format = 'PNG'
        res.save()
        print('STRIP', res.filepath_raw, 'frames', frames)
    sys.exit(0)

if STAGE == 'pose':
    sys.exit(0)

# ----------------------------------------------------------------------------------------------- export
if not ONLY:
    bpy.ops.wm.save_as_mainfile(filepath=BLEND_OUT, copy=True)
if bpy.data.actions.get('Starting_Pose'):
    bpy.data.actions.remove(bpy.data.actions['Starting_Pose'])
for o in list(bpy.data.objects):
    if o.name != 'Armature':
        bpy.data.objects.remove(o, do_unlink=True)
assert arm.name == 'Armature'


def export_clip(act, last_frame, path):
    arm.animation_data.action = act
    arm.animation_data.action_slot = act.slots[0]
    scene.frame_start = 1
    scene.frame_end = last_frame
    scene.frame_set(1)
    for o in scene.objects:
        o.select_set(o == arm)
    vl.objects.active = arm
    bpy.ops.export_scene.gltf(
        filepath=path, export_format='GLB', use_selection=True, export_def_bones=True, export_force_sampling=True,
        export_frame_step=1, export_frame_range=True, export_animation_mode='ACTIVE_ACTIONS', export_animations=True,
        export_anim_slide_to_zero=True, export_apply=False, export_materials='NONE', export_cameras=False,
        export_lights=False, export_yup=True)


def gltf_json(path):
    with open(path, 'rb') as f:
        magic, _v, total = struct.unpack('<III', f.read(12))
        assert magic == 0x46546C67
        while f.tell() < total:
            length, ctype = struct.unpack('<II', f.read(8))
            data = f.read(length)
            if ctype == 0x4E4F534A:
                return json.loads(data)
    raise ValueError('no JSON chunk')


summary = []
for clip in CLIPS:
    path = os.path.join(OUT_DIR, 'hydra_%s_emote.glb' % clip['name'])
    export_clip(ACTS[clip['name']], clip['end'], path)
    g = gltf_json(path)
    anims = g.get('animations', [])
    paths = collections.Counter(c['target']['path'] for a in anims for c in a['channels'])
    dur = max(g['accessors'][s['input']]['max'][0] for s in anims[0]['samplers']) if anims else 0.0
    roots = [g['nodes'][i].get('name') for i in g['scenes'][g.get('scene', 0)]['nodes']]
    ok = (len(anims) == 1 and len(g.get('meshes', [])) == 0 and len(g.get('nodes', [])) == 63 and len(g.get('skins', [])) == 1
          and roots == ['Armature'] and paths['translation'] == paths['rotation'] == paths['scale'] == 62
          and abs(dur - (clip['end'] - 1) / 30) < 1e-3 and os.path.getsize(path) < 3_000_000)
    line = 'VERIFY %s %s: animations=%d meshes=%d nodes=%d skins=%d roots=%s channels=%s duration=%.3f (want %.3f) strike=%.3f bytes=%d' % (
        'OK  ' if ok else 'FAIL', os.path.basename(path), len(anims), len(g.get('meshes', [])), len(g.get('nodes', [])),
        len(g.get('skins', [])), roots, dict(paths), dur, (clip['end'] - 1) / 30, (clip['strike'] - 1) / 30, os.path.getsize(path))
    print(line)
    summary.append(ok)
print('VERIFIED %d / %d' % (sum(summary), len(summary)))

# the EXPORTED files: re-import, assign the clip (the importer parks it on a muted NLA track), measure the strike frame
for clip in CLIPS:
    path = os.path.join(OUT_DIR, 'hydra_%s_emote.glb' % clip['name'])
    before = set(bpy.data.objects)
    acts_before = set(bpy.data.actions)
    bpy.ops.import_scene.gltf(filepath=path)
    rig = next(o for o in bpy.data.objects if o not in before and o.type == 'ARMATURE')
    act = next(a_ for a_ in bpy.data.actions if a_ not in acts_before)
    ad = rig.animation_data or rig.animation_data_create()
    for t in list(ad.nla_tracks):
        ad.nla_tracks.remove(t)
    ad.action, ad.action_slot = act, act.slots[0]
    out = []
    f0 = int(act.frame_range[0])
    for f in (f0, f0 + clip['strike'] - 1):
        scene.frame_set(f)
        vl.update()
        W = lambda n: rig.matrix_world @ rig.pose.bones[n].head
        hr = W('Avatar_RightHand')
        out.append('f%02d handR(right,fwd,up) %s hips %s' % (f, [round(v, 2) for v in (-hr.x, -hr.y, hr.z)], [round(v, 2) for v in W('Avatar_Hips')]))
        if f != f0:
            out.append('fingers %s' % finger_report('Right', rig))
    if clip.get('spinclip'):
        # the turn in the EXPORTED file: heading of the hip line frame by frame (steps < 90 deg, so the sum is exact)
        tot, prev, steps = 0.0, None, []
        for f in range(f0, f0 + clip['end']):
            scene.frame_set(f)
            vl.update()
            d = (rig.matrix_world @ rig.pose.bones['Avatar_RightUpLeg'].head) - (rig.matrix_world @ rig.pose.bones['Avatar_LeftUpLeg'].head)
            h = math.degrees(math.atan2(d.y, d.x))
            if prev is not None:
                s = (h - prev + 180) % 360 - 180
                tot += s
                steps.append(round(s))
            prev = h
        out.append('ACCUMULATED YAW %.1f deg, per-frame steps %s' % (tot, steps))
        # raw samples of Avatar_Hips: neighbours must lie in the same hemisphere or a player that interpolates the
        # four components would wobble between two frames; flipped ones are written back with the other sign
        with open(path, 'rb') as fh:
            blob = bytearray(fh.read())
        jl = struct.unpack_from('<I', blob, 12)[0]
        gj = json.loads(bytes(blob[20:20 + jl]))
        hi = next(i for i, n in enumerate(gj['nodes']) if n.get('name') == 'Avatar_Hips')
        an = gj['animations'][0]
        ch = next(c for c in an['channels'] if c['target']['node'] == hi and c['target']['path'] == 'rotation')
        acc = gj['accessors'][an['samplers'][ch['sampler']]['output']]
        bv = gj['bufferViews'][acc['bufferView']]
        off = 20 + jl + 8 + bv.get('byteOffset', 0) + acc.get('byteOffset', 0)
        qs = [struct.unpack_from('<4f', blob, off + 16 * i) for i in range(acc['count'])]
        dot = lambda a, b: sum(x * y for x, y in zip(a, b))
        dots = [dot(qs[i], qs[i + 1]) for i in range(len(qs) - 1)]
        out.append('RAW hips rotation samples %d, min neighbour dot %.3f' % (len(qs), min(dots)))
        if min(dots) < 0:
            fixed = [qs[0]]
            for q in qs[1:]:
                fixed.append(q if dot(fixed[-1], q) >= 0 else tuple(-x for x in q))
            for i, q in enumerate(fixed):
                struct.pack_into('<4f', blob, off + 16 * i, *q)
            with open(path, 'wb') as fh:
                fh.write(blob)
            out.append('SIGNS FIXED IN PLACE')
    print('REIMPORT %-16s %s' % (clip['name'], ' | '.join(out)))
    for o in [o for o in bpy.data.objects if o not in before]:
        bpy.data.objects.remove(o, do_unlink=True)
