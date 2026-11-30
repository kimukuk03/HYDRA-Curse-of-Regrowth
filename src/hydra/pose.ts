// HYDRA view (Agent A) - the live pose of every neck / head / stump, the tail, the legs and the body sway.
// Engine-free (pure math on shared state), so it can be bundled and run in node. src/hydra/index.ts draws exactly
// these numbers and hands the same numbers to the pose provider: what you see is what slashes and attacks test against.
//
// FRAMES (Phase 26): the body turns in place (state.bodyYaw()). Everything in here is COMPUTED in the BODY-LOCAL
// frame (= world at yaw 0: head.root / dir / stump, restPoint, childGeometry) and converted to WORLD in one place,
// finalize(). Inputs that are world (players, attack targetPos, hit positions) are converted to local on the way in.
// Fields of HeadView named *L are local state; every other position / direction a reader sees is WORLD.
// A head that is cut keeps the WORLD pose it had: fallen heads never turn with the body.
//
// Curve of a neck, tau = 0 (root) .. 1 (head joint), local:
//   P(tau) = root + rootShift + (rest(tau) - root) * lenK + off * lenK * tau^VIEW.offPow + wave(tau) + hitBend(tau)
// `rest` is shared/neckMath.restPoint, `off` is the sprung offset of the head joint from its rest position.
// With off = 0 the neck lies exactly on the rest curve, so a settled trunk ends exactly on head.stump.
import { ARENA, HYDRA, NECK } from '../shared/config'
import { add, angleDiff, biteLunge, clawLift, guardLunge, clamp, cross, dot, len, mul, neckRadius, norm, restPoint, restTangent, rotDir, rotLocalToWorld, rotWorldToLocal, segRange, stompLift, sub, tailAngle, tailPoint } from '../shared/neckMath'
import { bodyPos, bodyYaw, isActive, now, lateStage, rageLevel, world } from '../shared/state'
import type { NeckSample } from '../shared/state'
import type { AttackRecord, HeadRecord, V3 } from '../shared/types'
import { fireSweep, frameOf, iceLine } from '../attacks/patterns'
import { HAZ, STOMP } from '../sim/balance'
import { VIEW } from './viewConfig'

const UP: V3 = { x: 0, y: 1, z: 0 }
const ZERO: V3 = { x: 0, y: 0, z: 0 }
/** Local facing (the body's forward at yaw 0). */
const FACE: V3 = { x: 0, y: 0, z: -1 }
const clamp01 = (x: number) => clamp(x, 0, 1)
const easeOut = (x: number) => 1 - (1 - x) * (1 - x)
const easeInOut = (x: number) => (x < 0.5 ? 2 * x * x : 1 - Math.pow(-2 * x + 2, 2) / 2)
const smooth = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x))
const mix = (a: number, b: number, k: number) => a + (b - a) * k
const lerpV = (a: V3, b: V3, k: number): V3 => ({ x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k, z: a.z + (b.z - a.z) * k })
const mix3 = (a: V3, b: V3, k: number): V3 => ({ x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k, z: a.z + (b.z - a.z) * k })

export interface HeadView {
  id: number
  firstFrame: boolean
  wasActive: boolean
  /** True while the head exists on the neck (GROWING / ALIVE / ATTACKING / RECOVERING). */
  active: boolean
  // --- spring state of the head joint (LOCAL) ---
  off: V3
  vel: V3
  fwdL: V3
  baseL: V3
  jaw: number
  tgtTip: V3
  tgtFwd: V3
  tgtJaw: number
  w: number
  waveK: number
  /** True while the pose is driven directly by a shared timing function (bite lunge): no spring lag. */
  direct: boolean
  phase: number
  /** Personal rhythm (0.75 .. 1.35) and resting-slot bias (local metres) so no two heads move or sit alike. */
  rate: number
  bias: V3
  s1: number
  s2: number
  s3: number
  /** Localised flinch: a bend of the neck around tau = hitTau that rings out. */
  hitTau: number
  hitAmp: number
  hitAge: number
  hitDirL: V3
  /** Growth factors of a GROWING child (1 = full size). */
  lenK: number
  radK: number
  headK: number
  // --- trunk after the cut ---
  trunkOff: V3
  severAge: number
  // --- the falling head: filled at the cut (WORLD), consumed by index.ts ---
  fallPending: boolean
  /** Session time the fall began; -1 = already lying at dropPos (late joiner / old stump). */
  fallStart: number
  fallFrom: V3
  fallFwd: V3
  fallUp: V3
  /**
   * The neck that comes off WITH the head (Phase 27: everything above the cut), frozen in the shape it had: points in
   * the head's own frame (x = right, y = head up, z = head forward; metres), [0] = the head joint ... last = the cut.
   */
  piece: V3[]
  pieceR: number[]
  /** Session time of the last interrupt recoil (-99 = none). */
  recoilAt: number
  // --- Phase 29 ELEMENTAL GUARD (latched when this client first sees the guard record; LOCAL frame) ---
  /** Attack id of the latched guard (0 = never guarded). */
  guardId: number
  /** Where the head joint was when the guard began, the head direction it had, the broadside direction it turns to. */
  guardFromL: V3
  guardFwd0: V3
  guardFwdL: V3
  /** guardLunge already elapsed / session time when this client first saw the record (late records still travel, never teleport). */
  guardK0: number
  guardSeenAt: number
  /** OUTPUT: -1 = not guarding; 0..1 = travel towards the guard point (1 = braced on it, through `active`). */
  guardK: number
  /** Phase 32: S-bend of a neck that winds up (fraction of its length): what the pose wants / the smoothed value drawn. */
  tgtCoil: number
  coil: number
  /** Phase 33 BREATH AIM: 0..1 how free / fast the head turns at its joint this frame (a breathing head); the head's up direction of the last frame (LOCAL). */
  aimK: number
  hupL: V3
  /** Phase 33: the point (LOCAL) a locked / breathing head must have its mouth line on; aimOn false = none this frame. */
  aimPt: V3
  aimOn: boolean
  /** Phase 32 OUTPUT, drawn only (index.ts drawNeck): the inhale, a swelling of the links around neck fraction gulpTau (gulpAmp = share of the radius, 0 = none). */
  gulpTau: number
  gulpAmp: number
  /**
   * Phase 31b MANY HEADS: with more than VIEW.lodHeads[0] / [1] living heads an IDLE neck is recomputed only every
   * 2nd / 3rd frame (staggered by id). lazy = true: nothing of this view changed this frame (everything a reader sees
   * is the last computed pose); lazyDt = the time it still has to catch up on.
   */
  lazy: boolean
  lazyDt: number
  // --- local scratch ---
  /** rootShift the trunk curve was last built with (Phase 31b: a settled trunk is rebuilt only when it really moved). */
  builtShift: V3
  rootShift: V3
  stumpShift: V3
  stumpL: V3
  // --- output of this frame (WORLD) ---
  /** Segments drawn: pts[i] -> pts[i+1], i < nSeg. ups[i] = dorsal direction at pts[i]. radii per point. */
  nSeg: number
  pts: V3[]
  ups: V3[]
  radii: number[]
  /** tau range covered by pts (1 for a living neck, cutT for a trunk). */
  tMax: number
  samples: NeckSample[]
  fwd: V3
  headBase: V3
  headUp: V3
  headCentre: V3
  mouth: V3
  /** Uniform scale of the head GLB. */
  headScale: number
  stumpPos: V3
  stumpTan: V3
  stumpUp: V3
  /** False = a settled trunk: nothing moved since the last frame. */
  moving: boolean
}

export interface LegPose {
  /** Yaw (radians) of the leg about the body centre relative to the body: a planted foot counter-turns. */
  phi: number
  /** BODY-LOCAL slide (m) of the leg against the body: a planted foot stays behind while the body walks over it. */
  ox: number
  oz: number
  /** Metres the leg is lifted. */
  lift: number
  /** Phase 33: degrees the (rigid) leg is swung about its shoulder / hip: positive = foot back and under (tucked), negative = foot forward and up (pawing, the raised claw). */
  pitch: number
  /** Phase 33: radians the leg is turned about the vertical through its shoulder / hip (body-entity sense: positive = towards the model's +X). */
  yaw: number
}

export const views = new Map<number, HeadView>()

// ---------------------------------------------------------------------------
// Phase 28 staging: the hydra SLEEPS in the lobby and WAKES on sessionStart. View-local clock (seconds since the
// event reached this client). Index by element: 0 fire, 1 frost, 2 storm.
//   intro:  eyes open at awakenEyes + i * awakenEyeGap (0.4 / 0.8 / 1.2 s), each head stirs as its eyes open, body and
//           necks rise awakenRise[0]..[1] (1.2 .. 2.4 s), roar awakenRoar[0]..[1] (2.4 .. 3.3 s), idle by 3.6 s.
//   retry:  quick rise in awakenQuick (0.8 s), no roar.
// A client that sees FIGHT without the event (late joiner) gets no staging at all.
// ---------------------------------------------------------------------------
const EL_IDX: Record<string, number> = { fire: 0, ice: 1, lightning: 2 }
export const stage = {
  /** True while anything below differs from the normal pose. */
  on: false,
  /** 1 = lying asleep .. 0 = normal, per element; the body's own value. */
  sleep: [0, 0, 0],
  bodySleep: 0,
  /** 0..1 roar envelope per element. */
  roar: [0, 0, 0],
  /** Eyes open (index.ts swaps the dormant head for the living one). */
  eyes: [true, true, true],
  /** 1 = the whole neck still has the dormant (stone-dark) look .. 0 = element colours down to the base. */
  dorm: [0, 0, 0]
}
let stageClock = 0
let awakeT0 = -99
let awakeIntro = true
let heldAsleep = false
/** index.ts calls this on `sessionStart`. */
export function startAwakening(intro: boolean) {
  awakeT0 = stageClock
  awakeIntro = intro
}
/** Children of the session's first split: stage-clock time their roar started (-1 = still growing). */
export const specialHeads = new Map<number, number>()
export function specialRoar(id: number) {
  if (specialHeads.has(id)) specialHeads.set(id, stageClock)
}
function updateStage(dt: number) {
  stageClock += dt
  const phase = world.session.phase
  const total = () => (awakeIntro ? HYDRA.awakenSeconds : VIEW.awakenQuick)
  if (stageClock - awakeT0 >= total()) {
    if (phase === 'FIGHT' && world.session.time < VIEW.awakenGrace && stageClock - awakeT0 > total() + 1.5) {
      // the state says FIGHT but the event has not arrived yet: stay asleep for a moment instead of popping up
      heldAsleep = true
    } else if (heldAsleep && phase === 'FIGHT') {
      // ... it never came (lost): at least rise quickly
      heldAsleep = false
      startAwakening(false)
    } else heldAsleep = false
  } else heldAsleep = false
  const u = stageClock - awakeT0
  const running = u < total()
  const asleep = !running && (phase === 'LOBBY' || heldAsleep)
  stage.on = running || asleep
  const riseK = smooth((u - VIEW.awakenRise[0]) / (VIEW.awakenRise[1] - VIEW.awakenRise[0]))
  for (let i = 0; i < 3; i++) {
    if (asleep) {
      stage.sleep[i] = 1
      stage.roar[i] = 0
      stage.eyes[i] = false
      stage.dorm[i] = 1
    } else if (!running) {
      stage.sleep[i] = 0
      stage.roar[i] = 0
      stage.eyes[i] = true
      stage.dorm[i] = 0
    } else if (awakeIntro) {
      const eyeT = VIEW.awakenEyes + i * VIEW.awakenEyeGap
      stage.sleep[i] = 1 - VIEW.awakenStir * smooth((u - eyeT) / 0.5) * (1 - riseK) - riseK
      stage.eyes[i] = u >= eyeT
      stage.dorm[i] = 1 - smooth((u - eyeT) / VIEW.awakenFlood)
      stage.roar[i] = smooth((u - VIEW.awakenRoar[0] - i * 0.06) / 0.22) * (1 - smooth((u - VIEW.awakenRoar[1] + 0.25) / 0.3))
    } else {
      stage.sleep[i] = 1 - smooth(u / VIEW.awakenQuick)
      stage.eyes[i] = true
      stage.dorm[i] = 1 - smooth(u / (VIEW.awakenQuick * 0.5))
      stage.roar[i] = 0
    }
  }
  stage.bodySleep = asleep ? 1 : !running ? 0 : awakeIntro ? 1 - riseK : 1 - smooth(u / VIEW.awakenQuick)
}
/** Sleeping pose of a head joint (LOCAL): on the ground in front of / beside the chest, snout forward, turned in. */
function sleepPose(h: HeadRecord): { tip: V3; fwd: V3 } {
  const dx = h.root.x - HYDRA.body.x
  const sx = dx < -0.5 ? -1 : dx > 0.5 ? 1 : 0
  return {
    tip: {
      x: h.root.x + (sx !== 0 ? sx * VIEW.sleepSide : 0.9),
      y: ARENA.floorY + VIEW.sleepHeadY * h.scale - bodyPose.shift.y + Math.sin(idleT * 0.8 + h.id) * 0.04,
      z: h.root.z + FACE.z * (sx !== 0 ? VIEW.sleepFwdSide : VIEW.sleepFwdMid)
    },
    fwd: norm({ x: sx !== 0 ? -sx * 0.45 : -0.3, y: -0.05, z: FACE.z })
  }
}
/** Hydra-wide pose values (index.ts draws the body / legs / tail / heart from them). */
export const bodyPose = {
  deadK: 0,
  collapseK: 0,
  /** LOCAL shift of the whole body (sag, weight shift, step bob). */
  shift: { x: 0, y: 0, z: 0 } as V3,
  /** Current body yaw (radians) and its change this frame. */
  yaw: 0,
  dYaw: 0,
  /** Phase 27 walk: current body centre (WORLD), its offset from HYDRA.body, and this frame's move in the BODY-LOCAL frame. */
  x: HYDRA.body.x,
  z: HYDRA.body.z,
  ox: 0,
  oz: 0,
  dlx: 0,
  dlz: 0,
  /** Lean of the torso (degrees): roll to the planted side, pitch on steps. */
  roll: 0,
  pitch: 0,
  /**
   * Phase 30 TITAN STOMP: the front of the creature is REARED by rearDeg (degrees, nose up; negative = the dip after the
   * slam) about a hinge across the hips (BODY-LOCAL: rearPivotY up, rearPivotBack metres behind the body centre).
   * finalize() applies exactly this rigid turn to every neck / head / stump, index.ts applies it to the body GLB.
   * legRide[i] = 1: the leg is carried by the reared body (front legs in the air), 0: its foot stays on the ground.
   * stompK: 0..1 rear-up amount (= neckMath.stompLift), stompLow: 0..1 the low settled pose after the slam.
   */
  rearDeg: 0,
  /** rearDeg as the far end of the necks feels it: follows on a spring (inertia: the heads trail the chest and whip past it). */
  rearLagDeg: 0,
  rearPivotY: 0,
  rearPivotBack: 0,
  legRide: [0, 0, 0, 0] as number[],
  stompK: 0,
  stompLow: 0,
  /** fl, fr, bl, br. */
  legs: [{ phi: 0, ox: 0, oz: 0, lift: 0, pitch: 0, yaw: 0 }, { phi: 0, ox: 0, oz: 0, lift: 0, pitch: 0, yaw: 0 }, { phi: 0, ox: 0, oz: 0, lift: 0, pitch: 0, yaw: 0 }, { phi: 0, ox: 0, oz: 0, lift: 0, pitch: 0, yaw: 0 }] as LegPose[],
  /** Phase 33: the part of shift.y that is the stomp's / a landing's / the claw's own crouch and dip (planted legs take it out completely). */
  dipY: 0,
  /** Phase 33: metres of bodyPose.shift.y that come from rearing (index.ts: planted legs take all of it out again); breathing factor of the idle body (rage). */
  rearUp: 0,
  agit: 1,
  /** Tail chain, WORLD: tailPts[i] -> tailPts[i+1]; radius per point. Exactly neckMath.tailPoint(tailAngle) during a sweep. */
  tailPts: [] as V3[],
  tailRadii: [] as number[],
  /** 1 while a tail sweep attack is running (index.ts may tint / shake). */
  tailAttackK: 0
}
// Phase 31 HEART RITE: the last resistance. index.ts calls heartKick() on 'heartStruck': the body shudders, the dead
// necks and the tail thrash weakly once (cosmetic: no hazard, no collider). View-local clock.
let kickClock = 99
let kickAmp = 0
export function heartKick(amp: number) {
  kickClock = 0
  kickAmp = amp
}
const kickEnv = () => (kickClock < 1.5 ? kickAmp * Math.exp(-3.2 * kickClock) : 0)
/** Seconds since this client saw VICTORY (0 otherwise): the finale's clock (burst at VIEW.finaleBurstAt, then the body gives way). */
let victClock = 0
let lookFallback: V3 = { x: ARENA.spawn.x, y: 1.4, z: ARENA.spawn.z }
/** Where heads look when they have no joined target (index.ts: the local player in the lobby). WORLD. */
export function setLookFallback(p: V3) {
  lookFallback = p
}

/** BODY-LOCAL <-> WORLD with the pose of THIS frame (yaw + walk offset), so everything drawn in one frame agrees. */
const toWorld = (p: V3): V3 => rotLocalToWorld(p, bodyPose.yaw, bodyPose.ox, bodyPose.oz)
const toLocal = (p: V3): V3 => rotWorldToLocal(p, bodyPose.yaw, bodyPose.ox, bodyPose.oz)

// gait state
let haveYaw = false
let lastYaw = 0
let lastX = 0
let lastZ = 0
const stepFromX = [0, 0, 0, 0]
const stepFromZ = [0, 0, 0, 0]
let idleT = 0
let stepPair = -1 // 0 = fl + br, 1 = fr + bl
let stepS = 0
let lastPair = 1
const stepFrom = [0, 0, 0, 0]
const stepTo = [0, 0, 0, 0]
const PAIRS = [
  [0, 3],
  [1, 2]
]
let shiftX = 0
let bobY = 0
/** Phase 30: the stomp record that drives the body this frame (u = seconds since its start, us = seconds since the slam, negative before). */
let stompNow: { a: AttackRecord; u: number; us: number; lift: number } | undefined
let stompHeld = false
let rearLagVel = 0
const stompFromX = [0, 0]
const stompFromZ = [0, 0]
let stompId = 0
// Phase 33: the other rear-ups and the claw (view-local clocks)
let rageSeen = -1
/** Phase 35: the last stand's roar has been shown in this session. */
let lateRoared = false
let rageSid = -1
let rageClock = 99
let rageHold = 0
/** 0..1: every idle head roars (computeTarget). */
let rageRoarK = 0
let rearPrev = 0
let rearHeavy = false
let landClock = 99
let landAmp = 0
let clawId = 0
let clawFromX = 0
let clawFromZ = 0
/** The claw record that drives the body this frame: leg index (0 = local -X, 1 = +X), its sign, the target (LOCAL), seconds since the start. */
let clawNow: { a: AttackRecord; u: number; lift: number; leg: number; sgn: number; tl: V3 } | undefined
/** 0 -> 1 in `up` s, held `hang` s, falls (accelerating) in `drop` s. */
function rearEnv(x: number, up: number, hang: number, drop: number): number {
  if (x <= 0) return 0
  if (x < up) return smooth(x / up)
  if (x < up + hang) return 1
  const d = (x - up - hang) / Math.max(0.05, drop)
  return d >= 1 ? 0 : 1 - d * d
}
/** Frame counter of the many-heads stagger (0..5: divisible by 2 and by 3). */
let lodFrame = 0
/** BODY-LOCAL ground point between the front feet in the neutral stance (hydra_build.py LEGS: feet 4.7 m ahead of the centre). */
const FRONT_FEET_Z = HYDRA.body.z - 4.7

export function resetPose() {
  views.clear()
  bodyPose.deadK = 0
  bodyPose.collapseK = 0
  bodyPose.shift = { x: 0, y: 0, z: 0 }
  bodyPose.dYaw = 0
  bodyPose.dlx = 0
  bodyPose.dlz = 0
  bodyPose.roll = 0
  bodyPose.pitch = 0
  bodyPose.rearDeg = 0
  bodyPose.rearLagDeg = 0
  rearLagVel = 0
  bodyPose.rearUp = 0
  bodyPose.agit = 1
  rageSeen = -1
  rageClock = 99
  rageHold = 0
  rageRoarK = 0
  rearPrev = 0
  landClock = 99
  clawNow = undefined
  bodyPose.stompK = 0
  bodyPose.stompLow = 0
  bodyPose.legRide = [0, 0, 0, 0]
  stompNow = undefined
  stompHeld = false
  for (const l of bodyPose.legs) {
    l.phi = 0
    l.ox = 0
    l.oz = 0
    l.lift = 0
    l.pitch = 0
    l.yaw = 0
  }
  bodyPose.dipY = 0
  haveYaw = false
  stepPair = -1
  shiftX = 0
  bobY = 0
  kickClock = 99
  kickAmp = 0
  victClock = 0
}

export function fullSegments(h: HeadRecord): number {
  return clamp(Math.round(h.length / VIEW.segLength), VIEW.segMin, VIEW.segMax)
}
/** Neck fraction where this neck IS cut (severed records). Legacy default for a record that has no cut yet. */
export function cutTau(h: HeadRecord): number {
  return h.cutSeg >= 0 && h.cutT > 0 ? h.cutT : NECK.cutT
}
/** Living head: the middle of its most damaged segment = where it would be cut next. */
export function weakTau(h: HeadRecord): number {
  const n = h.segCount
  if (!n || !h.segHp || !h.segMax) return NECK.cutT
  let best = 0
  let q = 9
  for (let i = 0; i < n; i++) {
    const k = h.segMax[i] > 0 ? h.segHp[i] / h.segMax[i] : 1
    if (k < q) {
      q = k
      best = i
    }
  }
  return segRange(n, best).mid
}
export function trunkSegments(h: HeadRecord): number {
  return Math.max(2, Math.round(fullSegments(h) * cutTau(h)))
}

function hash(n: number): number {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453
  return x - Math.floor(x)
}

function sideOf(h: HeadRecord): V3 {
  const s = cross(UP, h.dir)
  return len(s) < 0.15 ? { x: 1, y: 0, z: 0 } : norm(s)
}

function newView(h: HeadRecord): HeadView {
  const side = sideOf(h)
  const L = h.length
  // resting slot: every head sits a little off its rest tip (sideways / height / depth), seeded by id
  const bs = (hash(h.id + 0.17) - 0.5) * 2 * VIEW.slotSide * L
  const bias = { x: side.x * bs, y: (hash(h.id + 0.44) - 0.5) * 2 * VIEW.slotUp * L, z: side.z * bs + (hash(h.id + 0.81) - 0.5) * 2 * VIEW.slotFwd * L }
  return {
    id: h.id,
    firstFrame: true,
    wasActive: false,
    active: false,
    off: { ...ZERO },
    vel: { ...ZERO },
    fwdL: { ...FACE },
    baseL: { ...ZERO },
    jaw: 0,
    tgtTip: { ...ZERO },
    tgtFwd: { ...FACE },
    tgtJaw: 0,
    w: VIEW.wIdle,
    waveK: 1,
    direct: false,
    // seeded by head id so every client sways (roughly) the same way
    phase: hash(h.id) * 40 + now() * h.speed,
    rate: 0.75 + 0.6 * hash(h.id + 0.53),
    bias,
    s1: hash(h.id + 0.31) * 6.283,
    s2: hash(h.id + 0.62) * 6.283,
    s3: hash(h.id + 0.93) * 6.283,
    hitTau: 0.5,
    hitAmp: 0,
    hitAge: 99,
    hitDirL: { x: 1, y: 0, z: 0 },
    lenK: 1,
    radK: 1,
    headK: 1,
    trunkOff: { ...ZERO },
    severAge: 999,
    fallPending: false,
    fallStart: -1,
    fallFrom: { ...ZERO },
    fallFwd: { ...FACE },
    fallUp: { ...UP },
    piece: [],
    pieceR: [],
    recoilAt: -99,
    guardId: 0,
    guardFromL: { ...ZERO },
    guardFwd0: { ...FACE },
    guardFwdL: { ...FACE },
    guardK0: 0,
    guardSeenAt: 0,
    guardK: -1,
    tgtCoil: 0,
    coil: 0,
    aimK: 0,
    hupL: { ...UP },
    aimPt: { ...ZERO },
    aimOn: false,
    gulpTau: 1,
    gulpAmp: 0,
    lazy: false,
    lazyDt: 0,
    builtShift: { x: 99, y: 99, z: 99 },
    rootShift: { ...ZERO },
    stumpShift: { ...ZERO },
    stumpL: { ...h.stump },
    nSeg: 0,
    pts: [],
    ups: [],
    radii: [],
    tMax: 1,
    samples: [],
    fwd: { ...FACE },
    headBase: { ...ZERO },
    headUp: { ...UP },
    headCentre: { ...ZERO },
    mouth: { ...ZERO },
    headScale: 1,
    stumpPos: toWorld(h.stump),
    stumpTan: { ...UP },
    stumpUp: { x: 0, y: 0, z: 1 },
    moving: true
  }
}

function horiz(v: V3, fallback: V3): V3 {
  const l = Math.hypot(v.x, v.z)
  return l < 1e-3 ? { x: fallback.x, y: 0, z: fallback.z } : { x: v.x / l, y: 0, z: v.z / l }
}
/** Component of `u` perpendicular to unit `t`, normalised; falls back to something sensible. */
function orth(u: V3, t: V3, fallback: V3): V3 {
  let r = sub(u, mul(t, dot(u, t)))
  if (len(r) < 1e-3) r = sub(fallback, mul(t, dot(fallback, t)))
  if (len(r) < 1e-3) r = cross(t, { x: 1, y: 0, z: 0 })
  return norm(r)
}

/** Turn unit `a` towards unit `b` by the fraction `k` of the angle between them, but never more than `maxRad`. */
function rotToward(a: V3, b: V3, k: number, maxRad: number): V3 {
  const c = clamp(dot(a, b), -1, 1)
  const angle = Math.acos(c)
  if (angle < 1e-4) return b
  const step = Math.min(angle * k, maxRad)
  let ax = cross(a, b)
  // (opposite directions: any axis would do; turn about the vertical, or about X when looking straight up / down)
  if (len(ax) < 1e-4) ax = cross(a, UP)
  if (len(ax) < 1e-4) ax = { x: 1, y: 0, z: 0 }
  ax = norm(ax)
  const cs = Math.cos(step)
  const sn = Math.sin(step)
  // Rodrigues (ax is perpendicular to a)
  const r = cross(ax, a)
  return norm({ x: a.x * cs + r.x * sn, y: a.y * cs + r.y * sn, z: a.z * cs + r.z * sn })
}
/**
 * What a head may look at: `want` limited in pitch (it does not look straight up / down) and to a cone about the
 * neck's end tangent `tan` (it does not twist back through its own neck). Where the limited direction is not defined
 * (target straight below / above the joint, or exactly behind the neck) the side the head `cur`rently looks to is
 * kept, blended in smoothly, so the result is continuous in `want` and never flips.
 */
function limitLook(want: V3, cur: V3, tan: V3, coneDeg = VIEW.lookConeDeg, downMax = VIEW.lookDownMax): V3 {
  // pitch
  const y = clamp(want.y, -downMax, VIEW.lookUpMax)
  const hl = Math.hypot(want.x, want.z)
  const ch = horiz(cur, FACE)
  const wk = smooth(hl / 0.3)
  let hx = ch.x * (1 - wk) + (hl > 1e-6 ? want.x / hl : 0) * wk
  let hz = ch.z * (1 - wk) + (hl > 1e-6 ? want.z / hl : 0) * wk
  const l2 = Math.hypot(hx, hz)
  if (l2 < 1e-3) {
    hx = ch.x
    hz = ch.z
  } else {
    hx /= l2
    hz /= l2
  }
  const hk = Math.sqrt(Math.max(0, 1 - y * y))
  let d: V3 = { x: hx * hk, y, z: hz * hk }
  // cone about the neck's end
  const c = dot(d, tan)
  const cMax = Math.cos((coneDeg * Math.PI) / 180)
  if (c < cMax) {
    const perp = sub(d, mul(tan, c))
    const pl = len(perp)
    let cp = sub(cur, mul(tan, dot(cur, tan)))
    if (len(cp) < 1e-3) cp = sub(UP, mul(tan, tan.y))
    if (len(cp) < 1e-3) cp = { x: 1, y: 0, z: 0 }
    cp = norm(cp)
    const pk = smooth(pl / 0.35)
    let p: V3 = pl > 1e-6 ? { x: cp.x * (1 - pk) + (perp.x / pl) * pk, y: cp.y * (1 - pk) + (perp.y / pl) * pk, z: cp.z * (1 - pk) + (perp.z / pl) * pk } : cp
    p = len(p) < 1e-3 ? cp : norm(p)
    const sMax = Math.sqrt(1 - cMax * cMax)
    d = norm(add(mul(tan, cMax), mul(p, sMax)))
  }
  return d
}

// ---------------------------------------------------------------------------
// Phase 31 SIDE ARCS: a neck carries its head round to the side / diagonal rear its target is on.
// Headings are angles about the vertical in the BODY-LOCAL frame, seen from the neck ROOT: 0 = the body's facing
// (local -Z), positive = towards local +X. A root on the creature's flank may swing far round its OWN side and a
// little across the front; outside that sector the neck slides back across the front (continuous in the target's
// heading: no flip when a player runs round the back).
// ---------------------------------------------------------------------------
const headingOf = (x: number, z: number) => Math.atan2(x, -z)
/** -1 / 0 / +1: which flank this neck is rooted on (the SIDE ARCS convention of the sim: 1.2 m centre band). */
function rootSide(h: HeadRecord): number {
  const dx = h.root.x - HYDRA.body.x
  return dx < -VIEW.swingCentreBand ? -1 : dx > VIEW.swingCentreBand ? 1 : 0
}
function foldHeading(th: number, sx: number, same: number, opp: number, centre: number): number {
  const lo = sx > 0 ? -opp : sx < 0 ? -same : -centre
  const hi = sx > 0 ? same : sx < 0 ? opp : centre
  if (th >= lo && th <= hi) return th
  const span = 2 * Math.PI - (hi - lo)
  let pos = th - hi
  if (pos < 0) pos += 2 * Math.PI
  return hi + (lo - hi) * clamp01(pos / span)
}
/**
 * The rest position of the head joint, turned about the neck root towards `toward` (LOCAL point) by the fraction k
 * of the way its sector allows. The joint keeps its height and its distance from the root: the neck ARCHES round.
 * A target within `dead` radians of the neck's own rest heading does not move it at all (the head alone turns that
 * far): for everybody in front the hydra keeps its wide Phase 26 stance, exactly as before.
 */
function swingTip(h: HeadRecord, restTip: V3, toward: V3, k: number, dead: number): V3 {
  const dx = restTip.x - h.root.x
  const dz = restTip.z - h.root.z
  const rho = Math.hypot(dx, dz)
  const tx = toward.x - h.root.x
  const tz = toward.z - h.root.z
  const tl = Math.hypot(tx, tz)
  // (a target at / under the root has no bearing: fade the swing out there)
  const kk = k * smooth(tl / VIEW.leanFade)
  if (rho < 0.05 || kk <= 1e-4) return restTip
  const th0 = headingOf(dx, dz)
  const dth = foldHeading(headingOf(tx, tz), rootSide(h), VIEW.swingSame, VIEW.swingOpp, VIEW.swingCentre) - th0
  const turn = Math.abs(dth) - dead
  if (turn <= 0) return restTip
  const th = th0 + Math.sign(dth) * turn * kk
  return { x: h.root.x + rho * Math.sin(th), y: restTip.y, z: h.root.z - rho * Math.cos(th) }
}
/** A horizontal direction from the root, folded into the sector a LOW (drooping / lying) neck can use without lying in the body. */
function lowDir(h: HeadRecord, d: V3): V3 {
  const th = foldHeading(headingOf(d.x, d.z), rootSide(h), VIEW.swingLowSame, VIEW.swingLowOpp, VIEW.swingLowCentre)
  return { x: Math.sin(th), y: 0, z: -Math.cos(th) }
}

/**
 * A mouth attack on a point close under the head: the joint is pulled back towards the root side of the point (at
 * most aimPull x length) and lowered (never below the shoulder + aimFloor x length) until the head looks down at it
 * by no more than aimPitchDeg. Far targets are not touched. `g` = the point the mouth must hit (LOCAL).
 */
function standOff(h: HeadRecord, tip: V3, g: V3): V3 {
  const L = h.length
  const tk = Math.tan((VIEW.aimPitchDeg * Math.PI) / 180)
  let ex = h.root.x - g.x
  let ez = h.root.z - g.z
  const el = Math.hypot(ex, ez)
  if (el < 0.5) return tip
  ex /= el
  ez /= el
  // how far the joint stands on the root side of the point, and how far it should (the head is ~2.7 m long)
  const sNow = (tip.x - g.x) * ex + (tip.z - g.z) * ez
  const sMin = Math.min(el, (VIEW.mouthFwd + 1.6) * h.scale)
  const pull = clamp(sMin - sNow, 0, VIEW.aimPull * L)
  const x = tip.x + ex * pull
  const z = tip.z + ez * pull
  const dh = Math.hypot(x - g.x, z - g.z)
  const yMax = g.y + Math.max(1, dh) * tk
  const y = Math.min(tip.y, Math.max(yMax, h.root.y + VIEW.aimFloor * L))
  return pull === 0 && y === tip.y ? tip : { x, y, z }
}

/**
 * Phase 32 (the fight in one view): the resting place of a head joint, lowered towards whoever it watches / attacks.
 * Continuous in the target's position (no step, no flip); VIEW.watchDrop 0 = off.
 */
function watchLow(h: HeadRecord, rT: V3, toward: V3): V3 {
  const up = rT.y - h.root.y
  if (VIEW.watchDrop <= 0 || up <= 0) return rT
  const d = Math.hypot(toward.x - rT.x, toward.z - rT.z)
  const k = 1 - smooth((d - VIEW.watchRange[0]) / Math.max(0.1, VIEW.watchRange[1] - VIEW.watchRange[0]))
  return k <= 0 ? rT : { x: rT.x, y: rT.y - VIEW.watchDrop * up * k, z: rT.z }
}

const from0 = (v: HeadView, restTip: V3): V3 => (v.firstFrame ? restTip : v.baseL)
/** Look target in LOCAL space. */
function lookTarget(h: HeadRecord): V3 {
  const p = h.targetId ? world.players[h.targetId] : undefined
  if (p && p.joined) return toLocal({ x: p.pos.x, y: p.pos.y + 1.3, z: p.pos.z })
  return toLocal(lookFallback)
}

/** Where the head joint lies when the jaws are in the ground at `tgt` (LOCAL), and the head direction. */
function biteRest(h: HeadRecord, tgt: V3): { base: V3; fwd: V3 } {
  const s = h.scale
  const hs = s * VIEW.headScaleK
  const aimH = horiz(sub(tgt, h.root), FACE)
  const fwd = norm({ x: aimH.x * 0.82, y: -0.57, z: aimH.z * 0.82 })
  const snout = { x: tgt.x, y: ARENA.floorY + 0.55 * s, z: tgt.z }
  const base = sub(snout, mul(fwd, VIEW.biteSnout * hs))
  base.y = Math.max(base.y, ARENA.floorY + VIEW.biteClear * s)
  return { base, fwd }
}

/** Pass 1: where the head joint wants to be (LOCAL), where the head wants to look, jaw, spring frequency. */
function computeTarget(h: HeadRecord, v: HeadView, t: number, dt: number) {
  const L = h.length
  const s = h.scale
  const slow = h.slowUntil > t ? VIEW.slowFactor : 1
  v.phase += dt * h.speed * slow * v.rate
  const ph = v.phase
  const restTip = restPoint(h, 1)
  // Phase 33 CLAW: the heads on that side (and the middle ones) look at / lean over the place the foot will land
  const cw = clawNow
  const look = cw && cw.u < cw.a.windup + cw.a.active && h.state === 'ALIVE' && rootSide(h) !== -cw.sgn ? { x: cw.tl.x, y: 0.5, z: cw.tl.z } : lookTarget(h)
  const dirH = horiz(sub(look, h.root), FACE)
  // Phase 31: the resting place of the head joint, carried round towards whoever this head watches (idle: part of
  // the way; an attack: all the way its sector allows, towards the attack's own target)
  let rT = watchLow(h, swingTip(h, restTip, look, VIEW.swingIdle, VIEW.swingDead), look)
  const ampK = L / 10
  const BL = VIEW.bodyLang
  let coil = 0
  let gulpTau = 1
  let gulpAmp = 0
  let aimK = 0
  let aimPt: V3 | undefined
  // Phase 33: where the aim line of a breath starts: on the mouth's own line, not at the neck joint (the mouth sits
  // mouthUp below it: aiming from the joint left ~4 degrees of parallax on a near point)
  const AIM = VIEW.breathAim
  const fromM = AIM && !v.firstFrame ? add(from0(v, restTip), mul(v.hupL, VIEW.mouthUp * s * v.headK * VIEW.headScaleK)) : from0(v, restTip)
  // idle: three sways with personal frequencies + a slow raise / lower + the resting slot
  let tip: V3 = {
    x: rT.x + v.bias.x + Math.sin(ph * (0.7 + 0.4 * hash(v.id + 1.1)) + v.s1) * VIEW.swayX * ampK + dirH.x * VIEW.lean * L,
    y: rT.y + v.bias.y + Math.sin(ph * (1.0 + 0.5 * hash(v.id + 2.2)) + v.s2) * VIEW.swayY * ampK + Math.sin(ph * 0.23 + v.s3) * VIEW.riseAmp * L,
    z: rT.z + v.bias.z + Math.sin(ph * (0.55 + 0.3 * hash(v.id + 3.3)) + v.s3) * VIEW.swayZ * ampK + dirH.z * VIEW.lean * L
  }
  const from = v.firstFrame ? restTip : v.baseL
  // Phase 30: a target closer than lookNear to the joint has no stable direction (and the head is ~3 m long): the
  // head keeps what it has and only gradually takes the new bearing; it also pulls up and back a little (close-range
  // behaviour: it rears away from somebody right under it instead of spinning after them).
  const toLook = sub(look, from)
  const lookD = len(toLook)
  const nearK = v.firstFrame ? 1 : smooth((lookD - VIEW.lookNear[0] * s) / ((VIEW.lookNear[1] - VIEW.lookNear[0]) * s))
  let fwd = lookD > 1e-3 ? norm(mix3(v.fwdL, mul(toLook, 1 / lookD), nearK)) : { ...v.fwdL }
  {
    // lean towards the watched player, fading out when they stand at / under the neck root (the bearing flips there)
    const lh = Math.hypot(look.x - h.root.x, look.z - h.root.z)
    const lk = smooth(lh / VIEW.leanFade) - 1
    tip.x += dirH.x * VIEW.lean * L * lk
    tip.z += dirH.z * VIEW.lean * L * lk
    const closeK = 1 - smooth((Math.hypot(look.x - rT.x, look.z - rT.z) - VIEW.closeRange[0]) / (VIEW.closeRange[1] - VIEW.closeRange[0]))
    tip.x += (h.root.x - rT.x) * VIEW.closeBack * closeK
    tip.z += (h.root.z - rT.z) * VIEW.closeBack * closeK
    tip.y += VIEW.closeRise * L * closeK
  }
  let jaw = 0.1 + 0.07 * Math.sin(ph * 2.1 + v.s2)
  let w = VIEW.wIdle
  let waveK = 1
  let low = false
  /** Reach limit of the head joint for this pose (fraction of the neck length). */
  let reachK = 0
  v.direct = false
  v.guardK = -1
  const phase = world.session.phase
  const a: AttackRecord | undefined = h.attackId ? world.attacks[h.attackId] : undefined

  if (phase === 'DEFEAT') {
    // triumphant roar
    // (overload: every head rears right up and bellows)
    const ov = world.session.defeatReason === 'overload' ? 1 : 0
    tip = add(tip, { x: 0, y: (0.06 + 0.07 * ov) * L, z: 0 })
    fwd = norm(add(fwd, { x: 0, y: 0.5 + 0.6 * ov, z: 0 }))
    jaw = 0.75 + 0.2 * Math.sin(ph * 5) + 0.1 * ov
  } else if ((h.state === 'ATTACKING' || h.state === 'RECOVERING') && a) {
    const tgt = toLocal(a.targetPos)
    const aimH = horiz(sub(tgt, h.root), FACE)
    // (a guard's targetPos is a point in the air on a slash path, not somebody to turn to: no swing for it)
    // (rTs = the same place without the Phase 32 watch drop: a breath is held from there. Measured: a jet that sweeps
    // close under a lowered head costs 15 degrees of mouth error; the breath pose is 0.2 x length below rest anyway)
    const rTs = a.kind !== 'guard' ? swingTip(h, restTip, tgt, VIEW.swingAttack, VIEW.swingDeadAttack) : rT
    if (a.kind !== 'guard') rT = watchLow(h, rTs, tgt)
    // where a LOW neck may lie for this target: never inside the body / across the other shoulder
    const lowH = lowDir(h, aimH)
    const u = t - a.start
    const strikeEnd = a.windup + a.active
    const melee = a.kind === 'bite' || a.kind === 'neckSweep'
    // Phase 32: while a head winds up it stays near where it watched from, so the pull-back is not cancelled by the
    // swing towards the target; it comes round onto its target from VIEW.wuSwingFrom of the wind-up on (lined up when the
    // strike begins: the mouth is on the hazard from its first frame)
    if (BL && !melee && a.kind !== 'guard' && h.state === 'ATTACKING' && u < a.windup && VIEW.wuSwing < 1)
      rT = mix3(watchLow(h, swingTip(h, restTip, tgt, VIEW.swingIdle, VIEW.swingDead), tgt), rT, VIEW.wuSwing + (1 - VIEW.wuSwing) * smooth((u / Math.max(0.05, a.windup) - VIEW.wuSwingFrom) / Math.max(0.05, 0.8 - VIEW.wuSwingFrom)))
    // Phase 32 AFTER: the head hangs with its nose down, lolled to one side (seeded), panting
    const pant = Math.sin(ph * VIEW.afterPant + v.s2)
    const lol = BL ? (hash(v.id + 0.37) < 0.5 ? -1 : 1) * VIEW.afterLoll : 0
    const lolH = { x: lowH.x * Math.cos(lol) - lowH.z * Math.sin(lol), y: 0, z: lowH.x * Math.sin(lol) + lowH.z * Math.cos(lol) }
    if (a.interruptedAt > 0 && t >= a.interruptedAt) {
      // INTERRUPTED: (after the recoil below) the neck hangs low and exposed, whatever the attack was
      v.recoilAt = a.interruptedAt
      const reach = VIEW.droopReach * L
      tip = {
        x: h.root.x + lowH.x * reach + Math.sin(ph * 0.8 + v.s1) * 0.25 * s,
        y: Math.min(h.root.y, ARENA.floorY + VIEW.droopHeight + 1.4 * s) + (BL ? pant * 0.07 * s : Math.sin(ph * 1.7 + v.s2) * 0.12 * s),
        z: h.root.z + lowH.z * reach
      }
      fwd = BL ? norm({ x: lolH.x, y: -VIEW.afterNose, z: lolH.z }) : norm({ x: lowH.x, y: -0.28, z: lowH.z })
      jaw = BL ? VIEW.afterJaw + 0.06 + VIEW.afterJawPant * pant : 0.4 + 0.12 * Math.sin(ph * 6)
      // (dropping fast once the recoil is over, then hanging)
      w = BL && t - a.interruptedAt < VIEW.recoilSeconds + VIEW.afterDropSeconds ? VIEW.wAfterDrop : VIEW.wRecover
      waveK = 0.3
    } else if (a.kind === 'guard' && h.state === 'ATTACKING' && u < strikeEnd) {
      // ELEMENTAL GUARD (Phase 29): the head really travels to a.targetPos on neckMath.guardLunge (the host times the
      // guard with the same curve), turned BROADSIDE to the slash, chin tucked, jaws shut, and holds there through
      // `active`. Driven directly (no spring lag): the pose provider returns exactly this, and that is what the
      // shooter's slash collides with. Before a.start (reaction delay) the head simply keeps idling.
      if (u >= 0) {
        const hs = s * v.headK * VIEW.headScaleK
        if (v.guardId !== a.id) {
          // latch: where the head is now, and which way "broadside" is. The slash path is fixed when the record is
          // made, so the direction is decided once (a per-frame choice would flip when the player strafes).
          v.guardId = a.id
          v.guardSeenAt = t
          v.guardK0 = guardLunge(a, t)
          v.guardFromL = v.firstFrame ? { ...tip } : sub(v.baseL, v.rootShift)
          v.guardFwd0 = { ...v.fwdL }
          const pl = a.targetId ? world.players[a.targetId] : undefined
          const src = pl ? toLocal({ x: pl.pos.x, y: pl.pos.y + 1.3, z: pl.pos.z }) : look
          const sd = horiz(sub(tgt, src), { x: -FACE.x, y: 0, z: -FACE.z })
          // perpendicular to the slash, on the side that keeps the joint nearer the neck root (the neck comes in from
          // its own side and lies ACROSS the path: neck + head together are the shield)
          let px = -sd.z
          let pz = sd.x
          const side = px * (tgt.x - h.root.x) + pz * (tgt.z - h.root.z)
          if (side < 0 || (Math.abs(side) < 0.05 && px * (h.root.x - HYDRA.body.x) < 0)) {
            px = -px
            pz = -pz
          }
          let gf0 = norm({ x: px, y: -VIEW.guardTuck, z: pz })
          // a point the broadside pose cannot reach: go for it nose-first instead (the head's length is extra reach)
          const far = len(sub(sub(tgt, mul(gf0, VIEW.headCentreFwd * hs)), h.root)) - VIEW.guardReachMax * L
          if (far > 0) {
            const th = horiz(sub(tgt, h.root), { x: px, y: 0, z: pz })
            const m = clamp01(far / (0.6 * hs))
            gf0 = norm({ x: mix(px, th.x, m), y: -VIEW.guardTuck * (1 - m), z: mix(pz, th.z, m) })
          }
          v.guardFwdL = gf0
        }
        const gf = v.guardFwdL
        const gup = orth(UP, gf, { x: 0, y: 0, z: 1 })
        // the head's HIT CENTRE lands on targetPos: the joint sits behind it along the head
        const goal = sub(sub(sub(tgt, mul(gf, VIEW.headCentreFwd * hs)), mul(gup, VIEW.headCentreUp * hs)), v.rootShift)
        const k = guardLunge(a, t)
        // a record first seen late (latency, late joiner) still travels: the rest of the curve, or a fast local move
        const kk = v.guardK0 > 0.8 ? easeOut(clamp01((t - v.guardSeenAt) / VIEW.guardLateSeconds)) : clamp01((k - v.guardK0) / (1 - v.guardK0))
        tip = mix3(v.guardFromL, goal, kk)
        // a shallow bow on the way so the neck whips round instead of sliding
        tip.y += Math.sin(Math.PI * kk) * VIEW.guardArc * L
        fwd = norm(mix3(v.guardFwd0, gf, smooth(clamp01(kk * 1.7))))
        jaw = 0.02
        w = VIEW.wStrike
        waveK = 0.12 * (1 - kk)
        reachK = VIEW.guardReachMax
        v.direct = true
        v.guardK = kk
      }
    } else if (a.kind === 'bite') {
      // BITE: rear back with the jaws wide -> the head really travels to targetPos on neckMath.biteLunge -> jaws
      // snap -> it lies on the ground through `active` and the whole recovery, neck low and stretched.
      const br = biteRest(h, tgt)
      const rear = { x: rT.x - aimH.x * VIEW.biteBack * L, y: rT.y + VIEW.biteRise * L, z: rT.z - aimH.z * VIEW.biteBack * L }
      low = true
      if (h.state === 'ATTACKING' && u < a.windup) {
        const p = easeInOut(clamp01(u / Math.max(0.05, a.windup)))
        const shake = Math.sin(u * 43) * 0.09 * s * p
        tip = { x: mix(rT.x, rear.x, p) + aimH.z * shake, y: mix(rT.y, rear.y, p), z: mix(rT.z, rear.z, p) - aimH.x * shake }
        fwd = norm(sub({ x: tgt.x, y: tgt.y + 0.5, z: tgt.z }, from))
        jaw = 0.3 + 0.7 * p
        w = VIEW.wWindup * 1.3
        waveK = 0.4
        if (BL) coil = VIEW.wuCoil * p
      } else if (h.state === 'ATTACKING' && u < strikeEnd) {
        const k = biteLunge(a, t)
        tip = mix3(rear, br.base, k)
        // a slight overhead arc so it reads as a strike from above
        tip.y += Math.sin(Math.PI * k) * 0.05 * L
        fwd = k < 1 ? norm(sub({ x: tgt.x, y: tgt.y + 0.3, z: tgt.z }, tip)) : br.fwd
        jaw = k < 1 ? 1 : 0.04
        w = VIEW.wStrike
        waveK = 0.1
        v.direct = true
      } else {
        tip = { x: br.base.x, y: br.base.y + Math.sin(ph * 2.3 + v.s2) * 0.05 * s, z: br.base.z }
        fwd = norm({ x: br.fwd.x, y: -0.3, z: br.fwd.z })
        jaw = 0.14 + 0.08 * Math.sin(ph * 5)
        w = VIEW.wRecover
        waveK = 0.15
      }
    } else if (a.kind === 'neckSweep') {
      // NECK SWEEP: the head is pulled to one side, then scythes low across the aim point on the same lunge curve
      const sgn = (a.seed & 2) !== 0 ? 1 : -1
      const R = clamp(Math.hypot(tgt.x - h.root.x, tgt.z - h.root.z), 0.5 * L, VIEW.biteReachMax * L * 0.9)
      const a0 = Math.atan2(aimH.x, aimH.z)
      low = true
      let ang: number
      let y: number
      if (h.state === 'ATTACKING' && u < a.windup) {
        const p = easeInOut(clamp01(u / Math.max(0.05, a.windup)))
        ang = a0 - sgn * VIEW.sweepArc * p
        y = mix(rT.y, 2.4 * s, p)
        jaw = 0.2 + 0.5 * p
        w = VIEW.wWindup
        waveK = 0.4
      } else if (h.state === 'ATTACKING' && u < strikeEnd) {
        const k = biteLunge(a, t)
        ang = a0 + sgn * VIEW.sweepArc * (2 * k - 1)
        y = 1.15 * s
        jaw = 0.9
        w = VIEW.wStrike
        waveK = 0.1
        v.direct = true
      } else {
        ang = a0 + sgn * VIEW.sweepArc
        y = 1.15 * s
        jaw = 0.25
        w = VIEW.wRecover
        waveK = 0.15
      }
      const rr = h.state === 'ATTACKING' && u < a.windup ? R * 0.8 : R
      tip = { x: h.root.x + Math.sin(ang) * rr, y, z: h.root.z + Math.cos(ang) * rr }
      fwd = norm({ x: Math.sin(ang) * 0.5 + Math.cos(ang) * sgn, y: -0.12, z: Math.cos(ang) * 0.5 - Math.sin(ang) * sgn })
    } else if (h.state === 'ATTACKING' && u < a.windup) {
      // WIND-UP (Phase 29): one silhouette per attack, so the head tells what comes before the floor does.
      //   fireBreath  rears HIGH and back, chin up while it inhales, then tips onto the target for the last fifth
      //   fireBomb    pulls back LOW with the mouth shut round the forming bomb, snout lifting for the lob, heavy shake
      //   iceBreath   sinks and stretches forward, muzzle near the ground, slow side-to-side
      //   iceShard    cocks to the side the fan starts from, snout a little up
      //   boltShot    high, rigid, dead still, jaws nearly shut: a sniper's stare
      //   skyStrike   head thrown up at the sky
      // Phase 32 (owner: "a wind-up pulls BACK and coils, it does not rise"): every tell is drawn back / crouched, held
      // from wuQuick of the wind-up on, with an S-bend in the neck; what differs per attack is the SHAPE:
      //   fireBreath  drawn far back, chin lifting, jaws opening wide, the inhale running down the neck and back up
      //   fireBomb    back and low, mouth nearly shut round the bomb that rises through the throat, heavy shake
      //   iceBreath   drawn back and LOW, a slow weave, the inhale
      //   iceShard    cocked to the side the fan starts from
      //   boltShot    a short crouch, rigid, with a nervous flicker of head and jaw
      //   skyStrike   the same crouch, snout at the sky
      const p = easeInOut(clamp01(u / Math.max(0.05, a.windup)))
      const pq = BL ? easeInOut(clamp01(u / Math.max(0.05, a.windup * VIEW.wuQuick))) : p
      const flick = BL && Math.sin(u * 61 + v.s1) > 0.5 ? 1 : 0
      const kd = a.kind
      let back = 0.17
      let rise = 0.09
      let lat = 0
      let shakeA = 0.07
      let upK = 0
      let aimY = 0.8
      jaw = 0.2 + 0.6 * p
      if (kd === 'fireBreath') {
        back = VIEW.wuFireBack
        rise = VIEW.wuFireRise
        upK = (BL ? VIEW.wuFireChin : 0.95) * Math.sin(Math.PI * Math.min(1, p * 1.25)) // Phase 32: 0.95 -> wuFireChin
        jaw = 0.15 + 0.85 * p
        coil = VIEW.wuCoil
        // inhale: down the neck over the first 62 %, the breath comes back up over the last 30 %
        gulpTau = p < 0.62 ? mix(1, 0.12, p / 0.62) : mix(0.12, 1, clamp01((p - 0.7) / 0.3))
        gulpAmp = VIEW.wuGulp * smooth(p / 0.12)
      } else if (kd === 'fireBomb') {
        back = VIEW.wuBombBack
        rise = VIEW.wuBombRise
        upK = 0.55 * p
        jaw = 0.08 + 0.42 * p
        shakeA = 0.13
        coil = VIEW.wuCoil * 0.6
        // the bomb rises through the throat
        gulpTau = mix(0.1, 1, p)
        gulpAmp = VIEW.wuGulp * 1.3 * smooth(p / 0.2)
      } else if (kd === 'iceBreath') {
        back = VIEW.wuFrostBack
        rise = VIEW.wuFrostRise
        lat = 0.07 * Math.sin(u * 3.2) * p
        shakeA = 0.02
        aimY = 0
        jaw = 0.1 + (BL ? 0.75 : 0.5) * p // Phase 32: opens to 0.85 (was 0.6)
        coil = VIEW.wuCoil
        gulpTau = p < 0.62 ? mix(1, 0.12, p / 0.62) : mix(0.12, 1, clamp01((p - 0.7) / 0.3))
        gulpAmp = VIEW.wuGulp * 0.8 * smooth(p / 0.12)
      } else if (kd === 'iceShard') {
        back = 0.1
        rise = BL ? -0.02 : 0.03 // Phase 32: 0.03 -> -0.02
        lat = ((a.seed & 4) !== 0 ? -1 : 1) * VIEW.wuShardSide * pq
        upK = 0.25 * p
        jaw = 0.3 + 0.3 * p
        coil = VIEW.wuCoil * 0.5
      } else if (kd === 'boltShot') {
        back = BL ? VIEW.wuBoltBack : 0.03
        rise = VIEW.wuBoltRise
        shakeA = 0
        lat = flick * 0.012 * pq
        jaw = 0.12 + 0.1 * p + 0.3 * flick * p
        coil = VIEW.wuCoil * 0.8
      } else {
        back = BL ? VIEW.wuSkyBack : 0.06
        rise = BL ? VIEW.wuSkyRise : 0.16
        if (BL) {
          lat = flick * 0.012 * pq
          jaw = 0.2 + 0.5 * p + 0.2 * flick * p
          coil = VIEW.wuCoil * 0.8
        }
      }
      coil *= pq
      const shake = Math.sin(u * 41) * shakeA * s * p
      const latM = lat * L + shake
      tip = {
        x: rT.x - aimH.x * back * L * pq - aimH.z * latM,
        y: rT.y + rise * L * pq,
        z: rT.z - aimH.z * back * L * pq + aimH.x * latM
      }
      // Phase 31: over the last part of the wind-up a breath's aim slides to where its hazard STARTS (fire: the first
      // point of the sweep, frost: the near end of the line), so the mouth is already on it when the strike begins
      let ax = tgt.x
      let ay = tgt.y + aimY
      let az = tgt.z
      let locked = false
      if (kd === 'fireBreath' || kd === 'iceBreath') {
        // Phase 33: time-based, and LOCKED on the first point for the last breathLock seconds
        const pk = AIM ? smooth((u - (a.windup - VIEW.breathLock - VIEW.breathSlide)) / Math.max(0.05, VIEW.breathSlide)) : smooth((p - 0.6) / 0.4)
        aimK = AIM ? pk : 0
        locked = AIM && pk > 0
        if (pk > 0) {
          const fr = frameOf(a, h)
          const g = toLocal(kd === 'fireBreath' ? fireSweep(a, fr).p0 : iceLine(a, fr).near)
          ax = mix(ax, g.x, pk)
          ay = mix(ay, g.y + (kd === 'fireBreath' ? 0.3 : 0.2), pk)
          az = mix(az, g.z, pk)
        }
      }
      const aim = norm(sub({ x: ax, y: ay, z: az }, locked ? fromM : from))
      if (locked && aimK >= 0.999) aimPt = { x: ax, y: ay, z: az }
      if (kd !== 'skyStrike' && kd !== 'fireBomb') tip = standOff(h, tip, { x: ax, y: ay, z: az })
      // (the chin lift of the inhale is let go as the aim locks)
      if (locked) upK *= 1 - aimK
      fwd = kd === 'skyStrike' ? norm(add(mul(aim, 0.5), { x: 0, y: 0.9 * p, z: 0 })) : upK > 0 ? norm(add(mul(aim, 1 - 0.5 * Math.min(1, upK)), { x: 0, y: upK, z: 0 })) : aim
      w = VIEW.wWindup
      waveK = kd === 'boltShot' ? 0.1 : 0.5
    } else if (h.state === 'ATTACKING' && u < strikeEnd) {
      // STRIKE
      const q = clamp01((u - a.windup) / Math.max(0.05, a.active))
      const aim = norm(sub({ x: tgt.x, y: tgt.y + 0.6, z: tgt.z }, from))
      w = VIEW.wStrike
      waveK = 0.25
      jaw = 1
      fwd = aim
      const tremble = Math.sin(u * 55) * 0.05 * s
      if (a.kind === 'fireBreath' || a.kind === 'iceBreath') {
        // thrust forward and down, hold the mouth wide open on the target
        tip = { x: rTs.x + aimH.x * 0.2 * L + tremble, y: rTs.y - 0.2 * L, z: rTs.z + aimH.z * 0.2 * L - tremble }
        // Phase 29: the head really follows its breath. Same pattern functions as the hazard (attacks/patterns.ts):
        // fire = the flame point sweeping p0 -> p1, frost = the front running near -> far along the ground.
        const fr = frameOf(a, h)
        if (a.kind === 'fireBreath') {
          const sw = fireSweep(a, fr)
          const g = toLocal(lerpV(sw.p0, sw.p1, clamp01((u - sw.t0) / Math.max(0.05, sw.t1 - sw.t0))))
          // Phase 33: the head points where the flame WILL be a moment later (its own lag), along the mouth's line
          const ga = AIM ? toLocal(lerpV(sw.p0, sw.p1, clamp01((u + VIEW.breathLead - sw.t0) / Math.max(0.05, sw.t1 - sw.t0)))) : g
          fwd = norm(sub({ x: ga.x, y: ga.y + 0.3, z: ga.z }, fromM))
          aimK = AIM ? 1 : 0
          if (AIM) aimPt = { x: ga.x, y: ga.y + 0.3, z: ga.z }
          // ... and leans a little the way it sweeps
          const gh = horiz(sub(g, h.root), aimH)
          tip = standOff(h, { x: rTs.x + gh.x * 0.2 * L + tremble, y: rTs.y - 0.2 * L, z: rTs.z + gh.z * 0.2 * L - tremble }, g)
        } else {
          const il = iceLine(a, fr)
          const g = toLocal(lerpV(il.near, il.far, clamp01((u - il.t0) / Math.max(0.05, il.t1 - il.t0))))
          const ga = AIM ? toLocal(lerpV(il.near, il.far, clamp01((u + VIEW.breathLead - il.t0) / Math.max(0.05, il.t1 - il.t0)))) : g
          fwd = norm(sub({ x: ga.x, y: ga.y + 0.2, z: ga.z }, fromM))
          aimK = AIM ? 1 : 0
          if (AIM) aimPt = { x: ga.x, y: ga.y + 0.2, z: ga.z }
          tip.y = rTs.y - 0.26 * L
          tip = standOff(h, tip, g)
        }
      } else if (a.kind === 'fireBomb') {
        // spit: snap forward with the snout lifted, twice for the second bomb
        const pulse = Math.max(0, Math.cos(q * Math.PI * 4)) * (1 - q)
        tip = { x: rT.x + aimH.x * 0.16 * L * pulse, y: rT.y + 0.04 * L, z: rT.z + aimH.z * 0.16 * L * pulse }
        fwd = norm(add(aim, { x: 0, y: 0.7, z: 0 }))
        jaw = 0.35 + 0.65 * pulse
      } else if (a.kind === 'iceShard') {
        // volley: recoil kicks
        const kick = Math.sin(u * 37)
        const jab = BL ? 0.06 : 0.03 // Phase 32: 0.03 -> 0.06 (one jab per shard: 37 rad/s = the 0.17 s between shards)
        tip = standOff(h, { x: rT.x + aimH.x * (0.12 + jab * kick) * L, y: rT.y - 0.05 * L, z: rT.z + aimH.z * (0.12 + jab * kick) * L }, tgt)
        jaw = 0.7 + 0.3 * kick
      } else if (a.kind === 'boltShot') {
        // whip forward once
        const k = 1 - q * 0.6
        const wf = BL ? VIEW.boltWhip : 0.24
        tip = standOff(h, { x: rT.x + aimH.x * wf * L * k, y: rT.y - 0.08 * L * k, z: rT.z + aimH.z * wf * L * k }, tgt)
      } else if (BL) {
        // skyStrike (Phase 32): the head that stared at the sky SNAPS forward and down at the target (calling the
        // bolts down), then nods with every strike that falls. It no longer stands up (was +0.15 x length).
        const iv = HAZ.skyStrike.interval
        const us = u - a.windup
        const nod = us < iv * HAZ.skyStrike.count ? Math.exp(-9 * (us % iv)) : 0
        const k = 1 - q * 0.5
        tip = { x: rT.x + aimH.x * VIEW.boltWhip * 0.7 * L * k + tremble, y: rT.y - (0.05 + 0.05 * nod) * L, z: rT.z + aimH.z * VIEW.boltWhip * 0.7 * L * k }
        fwd = norm(add(aim, { x: 0, y: -0.22 * nod, z: 0 }))
        jaw = 0.65 + 0.35 * nod
      } else {
        // skyStrike: head thrown back, roaring at the sky
        tip = { x: rT.x - aimH.x * 0.05 * L + tremble, y: rT.y + 0.15 * L, z: rT.z - aimH.z * 0.05 * L }
        fwd = norm({ x: aimH.x * 0.35, y: 1, z: aimH.z * 0.35 })
      }
    } else if (!melee) {
      // RECOVERING (or the strike is over): the neck droops LOW and hangs there = the punish window
      // Phase 32 AFTER: it drops FAST (spent), then hangs: nose down, lolled to one side, jaw slack, panting. Bolt and
      // sky strike first recoil from their own discharge.
      const ua = Math.max(0, u - strikeEnd)
      const reach = VIEW.droopReach * L
      const y = Math.min(h.root.y, ARENA.floorY + VIEW.droopHeight + 1.4 * s)
      if (BL && h.state === 'RECOVERING' && ua < VIEW.afterRecoil && (a.kind === 'boltShot' || a.kind === 'skyStrike')) {
        tip = { x: rT.x - aimH.x * VIEW.afterRecoilBack * L, y: rT.y - 0.06 * L, z: rT.z - aimH.z * VIEW.afterRecoilBack * L }
        fwd = norm({ x: aimH.x, y: 0.3, z: aimH.z })
        jaw = 0.7
        w = VIEW.wStrike
        waveK = 0.6
      } else {
        tip = {
          x: h.root.x + lowH.x * reach + Math.sin(ph * 0.8 + v.s1) * 0.25 * s,
          y: y + (BL ? pant * 0.07 * s : Math.sin(ph * 1.7 + v.s2) * 0.12 * s),
          z: h.root.z + lowH.z * reach
        }
        fwd = BL ? norm({ x: lolH.x, y: -VIEW.afterNose, z: lolH.z }) : norm({ x: lowH.x, y: -0.28, z: lowH.z })
        jaw = BL ? VIEW.afterJaw + VIEW.afterJawPant * pant : 0.32 + 0.12 * Math.sin(ph * 6)
        w = BL && ua < VIEW.afterRecoil + VIEW.afterDropSeconds ? VIEW.wAfterDrop : VIEW.wRecover
        waveK = 0.3
      }
    }
  } else if (stompNow && phase === 'FIGHT' && (h.state === 'ALIVE' || h.state === 'RECOVERING')) {
    // TITAN STOMP (the body's attack; this head has none of its own): roar as the chest rears (the rise itself is the
    // rigid turn in finalize), whip forward and down with the slam (on the spring: inertia and overshoot), then hang
    // low and spent = the counter window
    const sp = stompNow
    const p = smooth(clamp01(sp.u / Math.max(0.05, sp.a.windup * HYDRA.stomp.liftPart)))
    const droopY = Math.min(h.root.y, ARENA.floorY + VIEW.droopHeight + 1.4 * s)
    if (sp.u < sp.a.windup) {
      const tr = Math.sin(sp.u * 37 + v.s1) * 0.06 * s * p
      tip = { x: tip.x + tr - FACE.x * VIEW.stompNeckBack * L * p, y: tip.y + VIEW.stompNeckRise * L * p, z: tip.z - FACE.z * VIEW.stompNeckBack * L * p }
      fwd = norm(mix3(fwd, { x: dirH.x * 0.7, y: 0.45, z: dirH.z * 0.7 }, 0.75 * p))
      jaw = mix(jaw, 0.92 + 0.08 * Math.sin(sp.u * 31), p)
      w = VIEW.wWindup
      waveK = 1 + 0.8 * p
    } else if (sp.us < VIEW.stompWhip) {
      tip = { x: rT.x + dirH.x * VIEW.stompWhipFwd * L, y: Math.max(droopY - 0.4 * s, rT.y - VIEW.stompWhipDown * L), z: rT.z + dirH.z * VIEW.stompWhipFwd * L }
      fwd = norm({ x: dirH.x, y: -0.55, z: dirH.z })
      jaw = 0.75
      w = VIEW.wStrike
      waveK = 0.4
      low = true
    } else {
      // low and spent; eases back to the idle pose over the last second
      // Phase 31b: for as long as the sim's counter window is open to EVERYBODY (STOMP.counterSeconds after the slam)
      const lowFor = Math.max(VIEW.stompLowSeconds, ((STOMP as { counterSeconds?: number }).counterSeconds ?? 0) + VIEW.stompLowExtra)
      const k = h.state === 'RECOVERING' ? 1 : 1 - smooth((sp.us - lowFor) / 1.0)
      const reach = VIEW.droopReach * L
      const lw = lowDir(h, dirH)
      const dp = { x: h.root.x + lw.x * reach + Math.sin(ph * 0.8 + v.s1) * 0.25 * s, y: droopY + Math.sin(ph * 1.7 + v.s2) * 0.12 * s, z: h.root.z + lw.z * reach }
      tip = mix3(tip, dp, k)
      fwd = norm(mix3(fwd, { x: lw.x, y: -0.28, z: lw.z }, k))
      jaw = mix(jaw, 0.32 + 0.12 * Math.sin(ph * 6), k)
      w = mix(VIEW.wIdle, VIEW.wRecover, k)
      waveK = mix(1, 0.3, k)
    }
  } else if (h.state === 'RECOVERING') {
    // no attack record (already removed): still hang low towards the watched player
    const reach = VIEW.droopReach * L
    const lw = lowDir(h, dirH)
    tip = { x: h.root.x + lw.x * reach, y: Math.min(h.root.y, ARENA.floorY + VIEW.droopHeight + 1.4 * s), z: h.root.z + lw.z * reach }
    fwd = norm({ x: lw.x, y: -0.28, z: lw.z })
    jaw = 0.3
    w = VIEW.wRecover
    waveK = 0.3
  } else if (h.state === 'ALIVE') {
    // LIFE: now and then (personal cycle) the head looks around, chatters its jaw or rears up in a threat display
    const cyc = ph / (5.5 + 4 * hash(v.id + 4.4)) + v.s1
    const ci = Math.floor(cyc)
    const cf = cyc - ci
    const pick = hash(v.id * 3.1 + ci * 7.3)
    const env = smooth((cf - 0.55) / 0.08) * (1 - smooth((cf - 0.86) / 0.1))
    if (env > 0.01) {
      if (pick < 0.3) {
        // look around: swing the gaze well off the target
        const sgn = hash(ci + v.id) < 0.5 ? -1 : 1
        const ang = sgn * (0.7 + 0.5 * hash(ci * 1.7 + v.id)) * env
        const c = Math.cos(ang)
        const sn = Math.sin(ang)
        fwd = norm({ x: fwd.x * c + fwd.z * sn, y: fwd.y * (1 - 0.6 * env) + 0.1 * env, z: -fwd.x * sn + fwd.z * c })
      } else if (pick < 0.5) {
        // jaw chatter
        jaw = mix(jaw, 0.12 + 0.42 * Math.abs(Math.sin(ph * 13)), env)
      } else if (pick < 0.7) {
        // threat display: rear up, lean in, jaws wide, tremble
        // (Phase 32: it leans IN, VIEW.threatLean, was a fixed 0.05, and barely rises)
        tip = add(tip, { x: dirH.x * VIEW.threatLean * L * env + Math.sin(ph * 31) * 0.05 * s * env, y: VIEW.threatRise * L * env, z: dirH.z * VIEW.threatLean * L * env })
        jaw = mix(jaw, 0.85 + 0.1 * Math.sin(ph * 17), env)
        waveK = 1 + 0.8 * env
      }
    }
  }

  if (h.staggerUntil > t && !v.direct) {
    // flinch: jerk back and up, mouth open
    tip = add(tip, { x: -fwd.x * 0.9 * s, y: 0.55 * s, z: -fwd.z * 0.9 * s })
    fwd = norm(add(fwd, { x: 0, y: 0.45, z: 0 }))
    jaw = 0.8
    w = VIEW.wStagger
  }
  const ru = t - v.recoilAt
  if (ru >= 0 && ru < VIEW.recoilSeconds && phase !== 'DEFEAT') {
    // interrupted: the head is thrown back and up, jaws wide, shaking in pain; then the droop takes over
    const k = 1 - ru / VIEW.recoilSeconds
    const sh = Math.sin(ru * 46) * 0.4 * s * k
    tip = { x: rT.x - dirH.x * VIEW.recoilBack * L + dirH.z * sh, y: rT.y + VIEW.recoilRise * L, z: rT.z - dirH.z * VIEW.recoilBack * L - dirH.x * sh }
    fwd = norm({ x: dirH.x * 0.6 + dirH.z * sh, y: 0.8, z: dirH.z * 0.6 - dirH.x * sh })
    jaw = 1
    w = VIEW.wStagger
    waveK = 2
    low = false
    v.direct = false
  }

  // Phase 28: the two children of the session's first split writhe hard while they grow, then snap and roar
  const sp = specialHeads.get(h.id)
  if (sp !== undefined && phase === 'FIGHT' && !v.direct) {
    if (h.state === 'GROWING') {
      const g = clamp01((t - h.stateSince) / VIEW.growSeconds)
      const a = (1 - 0.7 * g) * VIEW.firstSplitWrithe * L
      tip = add(tip, { x: Math.sin(t * 9 + v.s1) * a, y: Math.abs(Math.sin(t * 6.3 + v.s2)) * a * 0.6, z: Math.cos(t * 7.7 + v.s3) * a })
      jaw = 0.5 + 0.5 * Math.sin(t * 14 + v.s1)
      waveK = 2.6
      w = VIEW.wWindup
    } else if (sp >= 0 && h.state === 'ALIVE') {
      const u = stageClock - sp
      if (u < VIEW.firstSplitRoar) {
        const env = smooth((u - 0.12) / 0.15) * (1 - smooth((u - VIEW.firstSplitRoar + 0.25) / 0.25))
        tip = add(tip, { x: 0, y: 0.1 * L * env, z: 0 })
        fwd = norm(add(fwd, { x: 0, y: 0.7 * env, z: 0 }))
        jaw = u < 0.12 ? 0 : mix(jaw, 0.95 + 0.05 * Math.sin(u * 40), env)
        waveK = 1 + env
        w = VIEW.wStagger
      } else specialHeads.delete(h.id)
    }
  }
  // Phase 28 staging: asleep on the ground / rising / the awakening roar. Driven directly (no spring lag) so the
  // timing other systems key off is exact.
  const si = EL_IDX[h.element] ?? 0
  const sk = stage.on ? stage.sleep[si] : 0
  const rk = stage.on ? stage.roar[si] : 0
  if (sk > 0.001) {
    const spz = sleepPose(h)
    tip = mix3(tip, spz.tip, sk)
    fwd = norm(mix3(fwd, spz.fwd, sk))
    jaw = mix(jaw, 0, sk)
    waveK *= 1 - sk
    if (sk > 0.5) low = true
  }
  if (rk > 0.001) {
    tip = add(tip, { x: -dirH.x * 0.05 * L * rk, y: 0.1 * L * rk + Math.sin(stageClock * 38 + h.id) * 0.04 * s * rk, z: -dirH.z * 0.05 * L * rk })
    fwd = norm(mix3(fwd, { x: dirH.x * 0.55, y: 0.83, z: dirH.z * 0.55 }, rk * 0.85))
    jaw = mix(jaw, 0.96, rk)
    waveK = mix(waveK, 2, rk)
  }
  if (stage.on) v.direct = true
  // Phase 33 RAGE: a bloodline was sealed - every head that is not busy roars with the rearing body
  if (rageRoarK > 0.001 && phase === 'FIGHT' && h.state === 'ALIVE' && !v.direct) {
    const k = rageRoarK
    tip = add(tip, { x: Math.sin(t * 37 + v.s1) * 0.07 * s * k, y: 0, z: -dirH.z * 0.04 * L * k })
    fwd = norm(mix3(fwd, { x: dirH.x * 0.6, y: 0.7, z: dirH.z * 0.6 }, 0.8 * k))
    jaw = mix(jaw, 0.94 + 0.06 * Math.sin(t * 33 + v.s2), k)
    waveK = mix(waveK, 2, k)
    w = Math.max(w, VIEW.wWindup)
  }

  // keep the joint inside the neck's reach and above the floor
  const d = sub(tip, h.root)
  const dl = len(d)
  const lo = VIEW.reachMin * L
  const hi = (reachK > 0 ? reachK : low ? VIEW.biteReachMax : VIEW.reachMax) * L
  if (dl > hi) tip = add(h.root, mul(d, hi / dl))
  else if (dl < lo && dl > 1e-3) tip = add(h.root, mul(d, lo / dl))
  tip.y = Math.max(tip.y, ARENA.floorY + (low ? VIEW.biteClear : VIEW.floorClear) * s)
  // Phase 32: ... and under the ceiling, whatever the pose (a guard must reach its point: exempt; the stomp's rear-up
  // is added in finalize: exempt). Soft knee: continuous, no pop.
  if (v.guardK < 0) {
    const ceil = Math.max(VIEW.headCeil, restTip.y + VIEW.headCeilOver)
    const knee = Math.max(0.05, VIEW.headCeilKnee)
    if (tip.y > ceil - knee) tip.y = ceil - knee * Math.exp(-(tip.y - (ceil - knee)) / knee)
  }
  v.tgtCoil = sk > 0.001 ? 0 : coil
  v.gulpTau = gulpTau
  v.gulpAmp = gulpAmp
  v.aimK = v.direct ? 0 : aimK
  v.aimOn = !v.direct && aimPt !== undefined
  if (aimPt) v.aimPt = aimPt
  // ... and inside the scene at any body yaw (the head GLB reaches ~3 m beyond its joint)
  const wp = toWorld(tip)
  const pad = VIEW.scenePad + VIEW.scenePadHead * s
  const cx = clamp(wp.x, pad, ARENA.size - pad)
  const cz = clamp(wp.z, pad, ARENA.size - pad)
  if (cx !== wp.x || cz !== wp.z) tip = toLocal({ x: cx, y: wp.y, z: cz })

  v.tgtTip = tip
  v.tgtFwd = fwd
  v.tgtJaw = jaw
  v.w = w * h.speed * slow
  v.waveK = waveK
}

function buildSamples(v: HeadView) {
  const n = v.nSeg
  const tMax = v.tMax
  const out: NeckSample[] = []
  for (let i = 0; i <= n; i++) {
    out.push({ p: v.pts[i], r: v.radii[i], t: (i / n) * tMax })
    if (i < n) {
      const a = v.pts[i]
      const b = v.pts[i + 1]
      out.push({ p: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, z: (a.z + b.z) / 2 }, r: (v.radii[i] + v.radii[i + 1]) / 2, t: ((i + 0.5) / n) * tMax })
    }
  }
  v.samples = out
}

/** Dorsal directions along the curve by parallel transport, starting with the creature's back at the root. */
function transportUps(v: HeadView, n: number) {
  const ups: V3[] = []
  let up: V3 = { x: -FACE.x, y: 0.15, z: -FACE.z }
  for (let i = 0; i <= n; i++) {
    const a = v.pts[Math.min(i, n - 1)]
    const b = v.pts[Math.min(i, n - 1) + 1]
    const tan = norm(sub(b, a))
    up = orth(up, tan, UP)
    ups.push(up)
  }
  v.ups = ups
}

function buildActive(h: HeadRecord, v: HeadView, t: number, dt: number) {
  const s = h.scale
  const restTip = restPoint(h, 1)
  // growth of a fresh child: thin and short with a small head -> full size
  if (h.state === 'GROWING') {
    const g = clamp01((t - h.stateSince) / VIEW.growSeconds)
    v.lenK = mix(0.12, 1, easeOut(g))
    v.radK = mix(0.45, 1, g)
    v.headK = mix(0.3, 1, easeInOut(g))
  } else {
    v.lenK = Math.min(1, v.lenK + dt * 2)
    v.radK = Math.min(1, v.radK + dt * 2)
    v.headK = Math.min(1, v.headK + dt * 2)
  }

  // spring towards the target
  const tgtOff = sub(v.tgtTip, restTip)
  if (v.firstFrame) {
    v.off = tgtOff
    v.vel = { ...ZERO }
    v.fwdL = v.tgtFwd
    v.jaw = v.tgtJaw
  } else if (v.direct) {
    // shared timing function drives the pose: no lag at all
    v.off = tgtOff
    v.vel = { ...ZERO }
    const kt = 1 - Math.exp(-30 * dt)
    v.fwdL = norm({ x: mix(v.fwdL.x, v.tgtFwd.x, kt), y: mix(v.fwdL.y, v.tgtFwd.y, kt), z: mix(v.fwdL.z, v.tgtFwd.z, kt) })
    v.jaw = mix(v.jaw, v.tgtJaw, 1 - Math.exp(-45 * dt))
  } else {
    // the body turned under the neck: the head lags behind in the world, then the spring pulls it along
    if (bodyPose.dYaw !== 0) {
      const rel = { x: restTip.x + v.off.x - HYDRA.body.x, y: 0, z: restTip.z + v.off.z - HYDRA.body.z }
      const r2 = rotDir(rel, -bodyPose.dYaw * VIEW.turnLag)
      v.off = { x: v.off.x + r2.x - rel.x, y: v.off.y, z: v.off.z + r2.z - rel.z }
    }
    // ... and walked: same thing for the translation
    if (bodyPose.dlx !== 0 || bodyPose.dlz !== 0) v.off = { x: v.off.x - bodyPose.dlx * VIEW.walkLag, y: v.off.y, z: v.off.z - bodyPose.dlz * VIEW.walkLag }
    const w = v.w
    const steps = w * dt > 0.5 ? 2 : 1
    const hdt = dt / steps
    for (let k = 0; k < steps; k++) {
      v.vel = add(v.vel, mul(sub(mul(sub(tgtOff, v.off), w * w), mul(v.vel, 2 * VIEW.damping * w)), hdt))
      v.off = add(v.off, mul(v.vel, hdt))
    }
    // (the head direction is turned further down, once the neck's end tangent of this frame is known)
    v.jaw = mix(v.jaw, v.tgtJaw, 1 - Math.exp(-12 * dt))
  }

  const n = fullSegments(h)
  const side = sideOf(h)
  const waveA = VIEW.waveAmp * s * v.waveK
  // Phase 32: the S-bend of a neck that winds up (sideways + a little up near the shoulder, down near the head);
  // eases in, is let go quickly at the strike. Zero at the root and at the head joint: the head stays where it is aimed.
  v.coil = v.firstFrame ? v.tgtCoil : v.coil + (v.tgtCoil - v.coil) * (1 - Math.exp(-(v.tgtCoil > v.coil ? 7 : 16) * dt))
  if (Math.abs(v.coil) < 1e-4 && v.tgtCoil === 0) v.coil = 0
  const coilA = v.coil * h.length * (hash(h.id + 0.71) < 0.5 ? -1 : 1)
  // localised flinch: a bump around the hit point that rings out
  v.hitAge += dt
  const hb = v.hitAge < 1.2 ? v.hitAmp * Math.exp(-5 * v.hitAge) * Math.cos(15 * v.hitAge) : 0
  const pts: V3[] = []
  const radii: number[] = []
  for (let i = 0; i <= n; i++) {
    const tau = i / n
    const r = restPoint(h, tau)
    const k2 = Math.pow(tau, VIEW.offPow)
    const cb = coilA !== 0 ? coilA * Math.sin(2 * Math.PI * tau) : 0
    const wv = waveA * Math.sin(Math.PI * tau) * Math.sin(v.phase * 1.6 + tau * 5 + v.s3) + cb
    const rad = neckRadius(s, tau) * v.radK
    const p = {
      x: h.root.x + v.rootShift.x + (r.x - h.root.x + v.off.x * k2 + side.x * wv) * v.lenK,
      y: h.root.y + v.rootShift.y + (r.y - h.root.y + v.off.y * k2 + Math.abs(cb) * 0.45 * (tau < 0.5 ? 1 : -1)) * v.lenK,
      z: h.root.z + v.rootShift.z + (r.z - h.root.z + v.off.z * k2 + side.z * wv) * v.lenK
    }
    if (hb !== 0) {
      const dq = (tau - v.hitTau) / VIEW.hitWidth
      const g = hb * Math.exp(-dq * dq) * Math.min(1, tau * 5)
      p.x += v.hitDirL.x * g
      p.y += v.hitDirL.y * g
      p.z += v.hitDirL.z * g
    }
    // Phase 32: the short necks swing close past the chest (a target on the other side, a head that backs off): every
    // link beyond the shoulder stays in FRONT of the chest (BODY-LOCAL proxy: half ellipse chestX x chestZ about the
    // body centre, up to chestTop). A one-sided push, eased in along the neck and with height: continuous, no pop.
    // (Not while it guards: a guard is on a shared timing curve and must be exactly where the host expects it.)
    if (VIEW.chestClear > 0 && v.guardK < 0 && tau > 0.3 && p.y < VIEW.chestTop + rad) {
      const cx = (p.x - HYDRA.body.x) / VIEW.chestX
      if (cx > -1 && cx < 1) {
        const zFront = HYDRA.body.z - VIEW.chestZ * Math.sqrt(1 - cx * cx) - rad * VIEW.chestClear
        if (p.z > zFront) p.z -= (p.z - zFront) * smooth((tau - 0.3) / 0.2) * smooth((VIEW.chestTop + rad - p.y) / 0.6)
      }
    }
    if (i > 0) p.y = Math.max(p.y, ARENA.floorY + rad * 0.7)
    pts.push(p)
    radii.push(rad)
  }
  v.pts = pts
  v.radii = radii
  v.nSeg = n
  v.tMax = 1
  transportUps(v, n)

  // head: ball joint at the end of the neck
  const base = pts[n]
  const tanTip = norm(sub(pts[n], pts[n - 1]))
  // Phase 30 (the "d-d-d-d" head jitter): this used to be
  //   if (dot(fwdL, tanTip) < -0.25) fwdL = norm(fwdL + 0.7 * tanTip)
  // i.e. a ~39 degree KICK applied to the smoothed state whenever the look target lay behind the neck's end (a player
  // near / under / behind the body). The smoothing then crept back towards the target, crossed the threshold a few
  // frames later and was kicked again: a sawtooth at any frame rate. Now the limits are applied to the TARGET
  // (continuous, with a held side at the singular directions) and the state only ever turns towards it at a bounded
  // angular speed.
  if (!v.direct && !v.firstFrame) {
    const ak = v.aimK
    // (locked on a point: the direction is taken from where the mouth line starts THIS frame, so a joint that is still
    // travelling into its strike pose costs no aim)
    if (v.aimOn) v.tgtFwd = norm(sub(v.aimPt, add(base, mul(v.hupL, VIEW.mouthUp * s * v.headK * VIEW.headScaleK))))
    const want = ak > 0 ? limitLook(v.tgtFwd, v.fwdL, tanTip, mix(VIEW.lookConeDeg, VIEW.breathCone, ak), mix(VIEW.lookDownMax, VIEW.breathPitch, ak)) : limitLook(v.tgtFwd, v.fwdL, tanTip)
    const wk = clamp(v.w / VIEW.wIdle, 0.5, VIEW.turnMaxBoost)
    // (Phase 33: a breathing head is freer and faster at its joint: see VIEW.breathAim)
    v.fwdL = rotToward(v.fwdL, want, 1 - Math.exp(-mix(VIEW.turnRate * wk, VIEW.breathTurn, ak) * dt), ((mix(VIEW.turnMaxDeg * wk, VIEW.breathTurnMax, ak) * Math.PI) / 180) * dt)
  }
  const hs = s * v.headK * VIEW.headScaleK
  const hup = orth({ x: v.ups[n].x * 0.4, y: v.ups[n].y * 0.4 + 0.6, z: v.ups[n].z * 0.4 }, v.fwdL, v.ups[n])
  v.baseL = { ...base }
  v.hupL = hup
  v.fwd = v.fwdL
  v.headBase = base
  v.headUp = hup
  v.headScale = hs
  v.headCentre = add(base, add(mul(v.fwdL, VIEW.headCentreFwd * hs), mul(hup, VIEW.headCentreUp * hs)))
  v.mouth = add(base, add(mul(v.fwdL, VIEW.mouthFwd * hs), mul(hup, VIEW.mouthUp * hs)))

  // where the cut would be right now (pose.stumpPos of a living head): its most damaged segment
  const c = weakTau(h) * n
  const ci = Math.min(n - 1, Math.floor(c))
  const cf = c - ci
  v.stumpL = { x: mix(pts[ci].x, pts[ci + 1].x, cf), y: mix(pts[ci].y, pts[ci + 1].y, cf), z: mix(pts[ci].z, pts[ci + 1].z, cf) }
  v.stumpTan = norm(sub(pts[ci + 1], pts[ci]))
  v.stumpUp = v.ups[ci]
  v.stumpShift = { ...ZERO }
  v.moving = true
}

/**
 * Freeze the part of the neck that comes off with the head: `pts` / `radii` run root -> head joint over tau 0..1
 * (any frame, as long as base / fwd / up are in the same one), cut at `ct`. Result in the head's frame, joint first.
 */
function capturePiece(v: HeadView, pts: V3[], radii: number[], ct: number, base: V3, fwd: V3, up: V3) {
  const n = pts.length - 1
  const right = cross(up, fwd)
  const c = clamp(ct * n, 0, n - 0.05)
  const ci = Math.floor(c)
  const cf = c - ci
  const raw: V3[] = []
  const rr: number[] = []
  for (let i = n; i > ci; i--) {
    if (i === ci + 1 && i < n && 1 - cf < 0.2) break // would leave a sliver next to the cut
    raw.push(pts[i])
    rr.push(radii[i])
  }
  raw.push(mix3(pts[ci], pts[ci + 1], cf))
  rr.push(mix(radii[ci], radii[ci + 1], cf))
  // at most VIEW.pieceMaxSegs segments: keep the ends, thin out evenly
  const m = Math.min(raw.length - 1, VIEW.pieceMaxSegs)
  v.piece = []
  v.pieceR = []
  for (let k = 0; k <= m; k++) {
    const j = Math.round((k / m) * (raw.length - 1))
    const d = sub(raw[j], base)
    v.piece.push({ x: dot(d, right), y: dot(d, up), z: dot(d, fwd) })
    v.pieceR.push(rr[j])
  }
}
function restPiece(h: HeadRecord, v: HeadView, ct: number) {
  const n = fullSegments(h)
  const pts: V3[] = []
  const radii: number[] = []
  for (let i = 0; i <= n; i++) {
    pts.push(restPoint(h, i / n))
    radii.push(neckRadius(h.scale, i / n))
  }
  const fwd = restTangent(h, 1)
  capturePiece(v, pts, radii, ct, pts[n], fwd, orth(UP, fwd, { x: 0, y: 0, z: 1 }))
}

function buildTrunk(h: HeadRecord, v: HeadView, t: number, dt: number) {
  const s = h.scale
  const L = h.length
  const ct = cutTau(h)
  if (v.wasActive) {
    // the neck above the cut leaves with the head, in the shape it had (v.pts / headBase / fwd / headUp: last frame, WORLD)
    if (v.pts.length >= 2 && v.tMax === 1) capturePiece(v, v.pts, v.radii, ct, v.headBase, v.fwd, v.headUp)
    else restPiece(h, v, ct)
    // THE CUT (seen live): the trunk keeps the pose it had, the head starts to fall from where it was drawn.
    // headBase / fwd / headUp still hold last frame's WORLD output: the fall is a world-space thing from here on.
    v.trunkOff = mul(v.off, v.lenK)
    v.severAge = h.state === 'SEVERED' ? clamp(t - h.stateSince, 0, 0.3) : 0
    v.fallPending = true
    v.fallStart = t - v.severAge
    v.fallFrom = { ...v.headBase }
    v.fallFwd = { ...v.fwd }
    v.fallUp = { ...v.headUp }
  } else if (v.firstFrame) {
    // first time we see this record and the head is already off (late joiner, snapshot, debug)
    v.fallPending = true
    v.trunkOff = { ...ZERO }
    restPiece(h, v, ct)
    if (h.state === 'SEVERED' && t - h.stateSince < VIEW.fallSeconds) {
      v.severAge = Math.max(0, t - h.stateSince)
      v.fallStart = h.stateSince
      v.fallFrom = toWorld(restPoint(h, 1))
      v.fallFwd = rotDir(restTangent(h, 1), bodyPose.yaw)
      v.fallUp = orth(UP, v.fallFwd, { x: 0, y: 0, z: 1 })
    } else {
      v.severAge = 999
      v.fallStart = -1
    }
  }
  v.severAge += dt
  v.lenK = 1
  v.radK = 1
  const age = v.severAge
  const settled = age >= VIEW.writheSeconds
  let off: V3 = { ...ZERO }
  const side = sideOf(h)
  const fwdAx = norm(cross(side, h.dir))
  if (!settled) {
    // writhing that dies down; expressed so that the STUMP TIP moves by writheAmp
    const fade = Math.exp(-1.3 * age) * (1 - age / VIEW.writheSeconds)
    const A = (VIEW.writheAmp * s * fade) / Math.pow(ct, VIEW.offPow)
    const k = Math.exp(-2.6 * age)
    const a1 = A * Math.sin(10.5 * age + v.s1)
    const a2 = A * 0.7 * Math.sin(7.3 * age + v.s2)
    off = { x: v.trunkOff.x * k + side.x * a1 + fwdAx.x * a2, y: v.trunkOff.y * k + side.y * a1 + fwdAx.y * a2, z: v.trunkOff.z * k + side.z * a1 + fwdAx.z * a2 }
  }
  // HEART / VICTORY: the dead necks hang. Weight (tau / cutT)^2 so the tip really drops.
  const dead = bodyPose.deadK
  // ... and thrash weakly once when a seal is driven into the heart
  const ke = dead > 0 ? kickEnv() : 0
  if (ke > 0.002) {
    const A = (VIEW.kickStump * s * ke) / Math.pow(ct, VIEW.offPow)
    const a1 = A * Math.sin(17 * kickClock + v.s1)
    const a2 = A * 0.6 * Math.sin(12 * kickClock + v.s2)
    off = { x: off.x + side.x * a1 + fwdAx.x * a2, y: off.y + side.y * a1 + fwdAx.y * a2 + A * 0.35 * Math.abs(Math.sin(9 * kickClock + v.s3)), z: off.z + side.z * a1 + fwdAx.z * a2 }
  }
  // Phase 31: nothing dead hangs in front of the heart. A corridor (BODY-LOCAL) in front of the chest, heartClearX wide
  // each way and up to heartClearUp above the heart, is kept free: points inside are pushed out sideways (eased in
  // with the slump, growing along the trunk so its root stays on the body).
  const clearK = VIEW.clearStage ? smooth(Math.min(1, dead)) : 0
  const hx0 = HYDRA.heart.x
  const deadDrop = dead * L * ct
  // they fall outwards / back, never across the heart on the chest
  const out = h.root.x < HYDRA.body.x - 0.5 ? -1 : h.root.x > HYDRA.body.x + 0.5 ? 1 : hash(h.id) < 0.5 ? -0.6 : 0.6
  const dvx = out * 0.34 * deadDrop
  const dvy = -0.5 * deadDrop
  const dvz = -FACE.z * 0.1 * deadDrop

  const n = trunkSegments(h)
  const pts: V3[] = []
  const radii: number[] = []
  for (let i = 0; i <= n; i++) {
    const tau = (i / n) * ct
    const r = restPoint(h, tau)
    const k2 = Math.pow(tau, VIEW.offPow)
    const kd = (i / n) * (i / n)
    const rad = neckRadius(s, tau)
    const p = { x: r.x + v.rootShift.x + off.x * k2 + dvx * kd, y: r.y + v.rootShift.y + off.y * k2 + dvy * kd, z: r.z + v.rootShift.z + off.z * k2 + dvz * kd }
    if (clearK > 0 && (i > 0 || h.parentId !== 0)) {
      const dx = p.x - hx0
      const need = VIEW.heartClearX + rad - Math.abs(dx)
      if (need > 0) {
        const wy = 1 - smooth((p.y - (HYDRA.heart.y + VIEW.heartClearUp + rad - 1)) / 1)
        const wz = smooth((HYDRA.heart.z - 0.2 - p.z) / 1.0)
        const sgn = Math.abs(dx) > 0.4 ? Math.sign(dx) : Math.sign(out)
        p.x += sgn * need * wy * wz * clearK * (h.parentId !== 0 ? 1 : Math.min(1, (i / n) * 2))
      }
    }
    if (i > 0) p.y = Math.max(p.y, ARENA.floorY + rad * 0.6)
    pts.push(p)
    radii.push(rad)
  }
  v.pts = pts
  v.radii = radii
  v.nSeg = n
  v.tMax = ct
  transportUps(v, n)
  v.stumpL = { ...pts[n] }
  v.stumpTan = norm(sub(pts[n], pts[n - 1]))
  v.stumpUp = v.ups[n]
  // children are rooted on head.stump = restPoint(head, cutT): carry them by however far the drawn tip is from it
  v.stumpShift = sub(v.stumpL, h.cutSeg >= 0 ? h.stump : restPoint(h, ct))
  v.builtShift = { x: v.rootShift.x, y: v.rootShift.y, z: v.rootShift.z }
  v.moving = !settled || dead > 0 || ke > 0 || bodyPose.dYaw !== 0 || bodyPose.dlx !== 0 || bodyPose.dlz !== 0 || Math.abs(v.rootShift.x) + Math.abs(v.rootShift.y) + Math.abs(v.rootShift.z) > 1e-4
}

/** LOCAL -> WORLD for everything a reader sees. The only place the body yaw is applied to necks. */
function finalize(v: HeadView, yaw: number) {
  const c = Math.cos(yaw)
  const sn = Math.sin(yaw)
  const bx = HYDRA.body.x
  const bz = HYDRA.body.z
  const wx = bodyPose.x
  const wz = bodyPose.z
  // Phase 30: the reared chest. A rigid turn about the hip hinge (local X axis), applied to everything on the neck
  // BEFORE the yaw: what is drawn and what the pose provider returns are both the raised positions.
  // Not quite rigid: the further a point is from the hinge, the more it follows the LAGGED angle (rearLagDeg), so the
  // neck roots move exactly with the chest while the heads trail it and whip down a moment after the slam.
  const r0 = (bodyPose.rearDeg * Math.PI) / 180
  const r1 = (bodyPose.rearLagDeg * Math.PI) / 180
  const py = bodyPose.rearPivotY
  const pz = bz + bodyPose.rearPivotBack
  const reared = r0 !== 0 || r1 !== 0
  const angleAt = (p: V3) => r0 + (r1 - r0) * smooth((Math.hypot(p.y - py, p.z - pz) - VIEW.stompLagNear) / (VIEW.stompLagFar - VIEW.stompLagNear))
  // (directions turn with the head joint's angle)
  const rr = reared ? angleAt(v.active ? v.baseL : v.stumpL) : 0
  const rc = Math.cos(rr)
  const rs = Math.sin(rr)
  const P = (p: V3): V3 => {
    const dx = p.x - bx
    let y = p.y
    let dz = p.z - bz
    if (reared) {
      const ry = p.y - py
      const rz = p.z - pz
      const ap = angleAt(p)
      const rc = Math.cos(ap)
      const rs = Math.sin(ap)
      // (never pushed under the floor by the dip)
      y = Math.max(Math.min(p.y, ARENA.floorY + 0.25), py + ry * rc - rz * rs)
      dz = pz + ry * rs + rz * rc - bz
    }
    return { x: wx + dx * c + dz * sn, y, z: wz - dx * sn + dz * c }
  }
  const D = (d0: V3): V3 => {
    const d = reared ? { x: d0.x, y: d0.y * rc - d0.z * rs, z: d0.y * rs + d0.z * rc } : d0
    return { x: d.x * c + d.z * sn, y: d.y, z: -d.x * sn + d.z * c }
  }
  v.pts = v.pts.map(P)
  v.ups = v.ups.map(D)
  v.stumpPos = P(v.stumpL)
  v.stumpTan = D(v.stumpTan)
  v.stumpUp = D(v.stumpUp)
  if (v.active) {
    v.headBase = v.pts[v.nSeg]
    v.fwd = D(v.fwdL)
    v.headUp = D(v.headUp)
    v.headCentre = P(v.headCentre)
    v.mouth = P(v.mouth)
  }
  buildSamples(v)
}

/**
 * Localised flinch (index.ts calls it on `headHit`): bends the neck at the point that was struck, away from the blow.
 * `pos` = WORLD hit position, `from` = WORLD position of the attacker (or undefined).
 */
export function hitFlinch(h: HeadRecord, pos: V3, from: V3 | undefined, zone: 'neck' | 'head', seed: number) {
  const v = views.get(h.id)
  if (!v || !v.active || v.pts.length < 2) return
  // nearest drawn point (world) -> tau
  let best = 1e9
  let tau = 1
  for (const sm of v.samples) {
    const d = Math.hypot(sm.p.x - pos.x, sm.p.y - pos.y, sm.p.z - pos.z)
    if (d < best) {
      best = d
      tau = sm.t
    }
  }
  if (zone === 'head') tau = 1
  const yaw = bodyPose.yaw
  const side = hash(seed) < 0.5 ? -1 : 1
  let dirW: V3
  if (from) {
    const hd = horiz({ x: pos.x - from.x, y: 0, z: pos.z - from.z }, v.fwd)
    dirW = norm({ x: hd.x + hd.z * 0.45 * side, y: 0.3, z: hd.z - hd.x * 0.45 * side })
  } else {
    dirW = norm({ x: -v.fwd.x + v.fwd.z * 0.5 * side, y: 0.35, z: -v.fwd.z - v.fwd.x * 0.5 * side })
  }
  const dirL = rotDir(dirW, -yaw)
  v.hitTau = clamp(tau, 0.2, 1)
  v.hitDirL = dirL
  v.hitAmp = (zone === 'head' ? VIEW.hitBendHead : VIEW.hitBendNeck) * h.scale
  v.hitAge = 0
  // and the head joint gets a shove (bigger when the head itself was struck); the spring brings it back
  const k = (zone === 'head' ? 5.5 : 2.2) * h.scale
  v.vel = { x: v.vel.x + dirL.x * k, y: v.vel.y + dirL.y * k, z: v.vel.z + dirL.z * k }
}

/** Interrupt recoil (index.ts calls it on `attackInterrupted`; computeTarget also picks it up from the attack record). */
export function recoil(headId: number) {
  const v = views.get(headId)
  if (!v || !v.active) return
  if (now() - v.recoilAt > VIEW.recoilSeconds) v.recoilAt = now()
  v.vel = { x: v.vel.x - v.fwdL.x * 6, y: v.vel.y + 5, z: v.vel.z - v.fwdL.z * 6 }
}

// ---------------------------------------------------------------------------
// body: yaw, weight shift, steps, tail
// ---------------------------------------------------------------------------
function updateBody(dt: number, t: number) {
  const phase = world.session.phase
  const yaw = bodyYaw()
  let dYaw = haveYaw ? angleDiff(yaw, lastYaw) : 0
  if (Math.abs(dYaw) > 1.2) dYaw = 0 // a snap (restart / snapshot): do not animate it
  lastYaw = yaw
  bodyPose.yaw = yaw
  bodyPose.dYaw = dYaw
  // walk: where the body centre is now, and how far it moved this frame (body-local)
  const bp = bodyPos()
  let mx = haveYaw ? bp.x - lastX : 0
  let mz = haveYaw ? bp.z - lastZ : 0
  if (Math.hypot(mx, mz) > 1.5) mx = mz = 0 // a snap (restart / snapshot): do not animate it
  lastX = bp.x
  lastZ = bp.z
  haveYaw = true
  bodyPose.x = bp.x
  bodyPose.z = bp.z
  bodyPose.ox = bp.x - HYDRA.body.x
  bodyPose.oz = bp.z - HYDRA.body.z
  const dl = rotDir({ x: mx, y: 0, z: mz }, -yaw)
  bodyPose.dlx = dl.x
  bodyPose.dlz = dl.z
  idleT += dt
  const alive = phase !== 'VICTORY' && phase !== 'HEART'
  // --- Phase 30 TITAN STOMP: one record drives body, legs, tail and (computeTarget) the necks
  stompNow = undefined
  if (phase === 'FIGHT') {
    for (const id in world.attacks) {
      const a = world.attacks[id]
      if (a.kind === 'stomp' && t >= a.start && t < a.start + a.windup + a.active + a.recover) {
        const u = t - a.start
        stompNow = { a, u, us: u - a.windup - HYDRA.stomp.slamAt, lift: stompLift(a, t) }
      }
    }
  }
  const sp = stompNow
  // the feet stay where they landed until the body has settled (no shuffle steps in between)
  stompHeld = !!sp && sp.us < VIEW.stompHold
  // --- Phase 33: the claw record, and who else wants the front of the body in the air this frame
  clawNow = undefined
  let striking = false
  let breathK = 0
  if (phase === 'FIGHT') {
    for (const id in world.attacks) {
      const a = world.attacks[id]
      const u = t - a.start
      if (u < 0 || u >= a.windup + a.active + a.recover) continue
      if (a.kind === 'claw') {
        if (VIEW.clawOn) {
          const leg = (a.seed & 2) !== 0 ? 1 : 0
          clawNow = { a, u, lift: clawLift(a, t), leg, sgn: leg === 0 ? -1 : 1, tl: toLocal(a.targetPos) }
        }
        continue
      }
      if (a.headId && a.interruptedAt === 0 && u >= a.windup && u < a.windup + a.active) striking = true
      if ((a.kind === 'fireBreath' || a.kind === 'iceBreath') && a.interruptedAt === 0 && u < a.windup) {
        const hd = world.heads[a.headId]
        if (hd && hd.generation === 0 && hd.state === 'ATTACKING') {
          const q = u / Math.max(0.05, a.windup)
          breathK = Math.max(breathK, smooth(q / 0.5) * (1 - smooth((q - 0.56) / Math.max(0.05, VIEW.rearBreathEnd - 0.56))))
        }
      }
    }
  }
  const cl = clawNow
  // rage: a bloodline was sealed while we watched (a late joiner / a new session starts silently)
  const rl = phase === 'FIGHT' ? rageLevel() : 0
  if (rageSid !== world.session.id || rageSeen < 0 || phase !== 'FIGHT') {
    lateRoared = phase === 'FIGHT' && lateStage() === 2
    rageSid = world.session.id
    rageSeen = rl
    if (phase !== 'FIGHT') rageClock = 99
  } else if (rl !== rageSeen) {
    if (rl > rageSeen && rl < 3 && VIEW.rearRage > 0) {
      rageClock = 0
      if (lateStage() === 2) lateRoared = true
    }
    rageSeen = rl
  }
  if (phase === 'FIGHT' && !lateRoared && rageClock >= HYDRA.rageSeconds && !sp && lateStage() === 2 && VIEW.rearRage > 0) {
    lateRoared = true
    rageClock = 0
  }
  rageClock += dt
  const rageOn = rageClock < HYDRA.rageSeconds
  rageHold += ((rageOn && (!!sp || !!cl || striking) ? 1 : rageOn ? rageHold : 0) - rageHold) * (rageOn ? 1 - Math.exp(-10 * dt) : 1)
  const rageHang = Math.max(0.2, HYDRA.rageSeconds - VIEW.rearUpSeconds - VIEW.rearDropSeconds - 0.45)
  const rageK = rageOn ? rearEnv(rageClock, VIEW.rearUpSeconds, rageHang, VIEW.rearDropSeconds) * (1 - rageHold) : 0
  rageRoarK = rageOn ? smooth((rageClock - 0.15) / 0.25) * (1 - smooth((rageClock - VIEW.rearUpSeconds - rageHang + 0.1) / 0.3)) * (1 - rageHold) : 0
  const awakeK = stage.on && awakeIntro && VIEW.rearAwaken > 0 ? rearEnv(stageClock - awakeT0 - VIEW.rearAwakenAt, VIEW.rearUpSeconds, VIEW.rearAwakenHang, VIEW.rearDropSeconds) : 0
  // the highest wish wins (a running stomp always wins: below)
  const fHeavy = Math.max(VIEW.rearAwaken * awakeK, VIEW.rearRage * rageK)
  const fClaw = cl ? VIEW.rearClaw * cl.lift : 0
  const rearF = sp ? 0 : Math.max(fHeavy, VIEW.rearBreath * breathK, fClaw)
  // (both forelegs ride with the chest; in a claw only the raised one does)
  const rideBoth = !sp && rearF > 0.001 && rearF > fClaw + 1e-4
  if (!sp) {
    if (rearF > 0.02) rearHeavy = fHeavy >= rearF - 1e-4
    else if (rearPrev > 0.02 && rearHeavy) {
      landClock = 0
      landAmp = VIEW.rearLandK
    }
    rearPrev = rearF
  } else rearPrev = 0
  landClock += dt
  const agitated = phase === 'FIGHT' && (rl >= 2 || lateStage() === 2)
  bodyPose.agit = agitated ? VIEW.rage2Breath : 1
  const rate = dt > 1e-5 ? dYaw / dt : 0
  const turning = Math.abs(rate) > VIEW.stepMinRate
  const dll = Math.hypot(dl.x, dl.z)
  const walking = dt > 1e-5 && dll / dt > VIEW.walkMinSpeed
  const wantX = walking ? (dl.x / dll) * VIEW.walkLead : 0
  const wantZ = walking ? (dl.z / dll) * VIEW.walkLead : 0
  const moving = turning || walking

  // --- legs: a planted foot stays where it is in the WORLD (counter-turns against the body), then the diagonal
  // pair lifts and swings ahead of the turn. Pairs alternate; after the turn they shuffle back to neutral.
  const legs = bodyPose.legs
  for (let i = 0; i < 4; i++) {
    if (stepPair >= 0 && (PAIRS[stepPair][0] === i || PAIRS[stepPair][1] === i)) continue
    legs[i].phi = clamp(legs[i].phi - dYaw, -VIEW.stepMaxPhi, VIEW.stepMaxPhi)
    // ... and stays behind while the body walks on
    // (a foot that landed further out, after a stomp, is not pulled in: its next step brings it home)
    const m = VIEW.stepMaxSlide
    legs[i].ox = clamp(legs[i].ox - dl.x, Math.min(-m, legs[i].ox), Math.max(m, legs[i].ox))
    legs[i].oz = clamp(legs[i].oz - dl.z, Math.min(-m, legs[i].oz), Math.max(m, legs[i].oz))
    legs[i].lift = 0
  }
  const want = turning ? Math.sign(rate) * VIEW.stepLead : 0
  let landed = false
  if (stepPair >= 0) {
    stepS += dt / VIEW.stepSeconds
    const k = smooth(clamp01(stepS))
    for (const i of PAIRS[stepPair]) {
      // the swing target keeps following the turn direction while in the air
      legs[i].phi = mix(stepFrom[i], turning ? want : stepTo[i], k)
      // walking: the foot swings ahead in the walk direction (target follows the direction); else back under the body
      legs[i].ox = mix(stepFromX[i], wantX, k)
      legs[i].oz = mix(stepFromZ[i], wantZ, k)
      legs[i].lift = Math.sin(Math.PI * clamp01(stepS)) * VIEW.stepLift
    }
    if (stepS >= 1) {
      for (const i of PAIRS[stepPair]) legs[i].lift = 0
      lastPair = stepPair
      stepPair = -1
      landed = true
    }
  }
  for (let i = 0; i < 4; i++) {
    legs[i].pitch = 0
    legs[i].yaw = 0
  }
  if (stepPair < 0 && alive && !stompHeld && !cl) {
    const e1 = (l: LegPose) => Math.abs(l.phi - want) + Math.hypot(l.ox - wantX, l.oz - wantZ) * VIEW.slideToPhi
    const err = (p: number) => Math.max(e1(legs[PAIRS[p][0]]), e1(legs[PAIRS[p][1]]))
    const next = 1 - lastPair
    const thr = moving ? VIEW.stepTrigger : 0.02
    const pick = err(next) > thr ? next : err(lastPair) > Math.max(thr, VIEW.stepMaxPhi * 0.8) ? lastPair : -1
    if (pick >= 0) {
      stepPair = pick
      stepS = 0
      for (const i of PAIRS[pick]) {
        stepFrom[i] = legs[i].phi
        stepFromX[i] = legs[i].ox
        stepFromZ[i] = legs[i].oz
        stepTo[i] = want
      }
    }
  }

  // stomp: both front feet leave the ground with the chest and travel to the record's targetPos, where they land
  // exactly when stompLift is back at 0; index.ts keeps the hind feet planted under the hinge
  bodyPose.legRide = [0, 0, 0, 0]
  if (sp) {
    if (stompId !== sp.a.id) {
      stompId = sp.a.id
      for (let i = 0; i < 2; i++) {
        stompFromX[i] = legs[i].ox
        stompFromZ[i] = legs[i].oz
      }
    }
    const tl = toLocal(sp.a.targetPos)
    const gx = clamp(tl.x - HYDRA.body.x, -VIEW.stompFootReach, VIEW.stompFootReach)
    const gz = clamp(tl.z - FRONT_FEET_Z, -VIEW.stompFootReach, VIEW.stompFootReach)
    if (sp.us < 0) {
      const k = smooth(clamp01(sp.u / Math.max(0.05, sp.a.windup * HYDRA.stomp.liftPart)))
      for (let i = 0; i < 2; i++) {
        if (stepPair >= 0 && (PAIRS[stepPair][0] === i || PAIRS[stepPair][1] === i)) continue
        legs[i].ox = mix(stompFromX[i], gx, k)
        legs[i].oz = mix(stompFromZ[i], gz, k)
        legs[i].phi = legs[i].phi * (1 - k)
        // tucked up under the chest while in the air
        legs[i].lift = VIEW.stompLegTuck * sp.lift
        // Phase 33: tucked under the chest, then pawing the air (alternating) while it hangs at the top
        legs[i].pitch = (VIEW.rearLegTuck + VIEW.rearPaw * Math.sin(2 * Math.PI * VIEW.rearPawHz * sp.u + i * Math.PI) * smooth((k - 0.6) / 0.4)) * sp.lift
        bodyPose.legRide[i] = 1
      }
    }
  } else if (rideBoth) {
    // Phase 33: the other rear-ups (awakening, breath, rage): the forefeet leave the ground where they stand and
    // come down on the same spot
    const fk = rearF / Math.max(0.05, Math.max(VIEW.rearAwaken, VIEW.rearRage))
    for (let i = 0; i < 2; i++) {
      if (stepPair >= 0 && (PAIRS[stepPair][0] === i || PAIRS[stepPair][1] === i)) continue
      legs[i].lift = VIEW.stompLegTuck * Math.min(1, fk)
      legs[i].pitch = (VIEW.rearLegTuck + VIEW.rearPaw * Math.sin(2 * Math.PI * VIEW.rearPawHz * idleT + i * Math.PI) * smooth((fk - 0.5) / 0.4)) * Math.min(1, fk)
      bodyPose.legRide[i] = 1
    }
  } else if (agitated && !cl && stepPair < 0 && VIEW.rage2Paw > 0) {
    // Phase 33, rage 2: now and then it paws the ground with one forefoot
    const cyc = idleT / VIEW.rage2PawEvery
    const x = (cyc - Math.floor(cyc)) * VIEW.rage2PawEvery / 0.8
    if (x < 1) {
      const i = Math.floor(cyc) % 2
      const e = Math.sin(Math.PI * x)
      legs[i].lift = VIEW.rage2Paw * e
      legs[i].pitch = -14 * e + 9 * Math.sin(Math.PI * 4 * x) * e
    }
  }
  // Phase 33 CLAW: one forefoot is raised high, carried over targetPos and slammed there exactly when clawLift is 0
  let clawLand = 0
  if (cl && !sp) {
    const i = cl.leg
    const a = cl.a
    if (clawId !== a.id) {
      clawId = a.id
      clawFromX = legs[i].ox
      clawFromZ = legs[i].oz
    }
    // the rigid leg turns about its shoulder to carry the foot to the target (body-entity space: x and z mirrored
    // against body-local; hydra_build.py LEGS: shoulder at x 2.5, 3.0 ahead); only the rest is a slide of the whole leg
    const eS = -cl.sgn
    const fx = eS * VIEW.clawFootX
    const fz = HYDRA.body.z - VIEW.clawFootZ
    const hx = eS * 2.5
    const hz = 3.0
    const tx = fx - (cl.tl.x - (HYDRA.body.x + cl.sgn * VIEW.clawFootX))
    const tz = fz - (cl.tl.z - VIEW.clawFootZ)
    const a0 = Math.atan2(fx - hx, fz - hz)
    const psi = clamp(angleDiff(Math.atan2(tx - hx, tz - hz), a0), -VIEW.clawYawMax, VIEW.clawYawMax)
    const lr = Math.hypot(fx - hx, fz - hz)
    const gx = -(tx - (hx + Math.sin(a0 + psi) * lr))
    const gz = -(tz - (hz + Math.cos(a0 + psi) * lr))
    const slam = a.windup + HYDRA.claw.slamAt
    if (cl.u < slam) {
      const k = smooth(clamp01(cl.u / Math.max(0.05, a.windup * 0.6)))
      legs[i].ox = mix(clawFromX, gx, k)
      legs[i].oz = mix(clawFromZ, gz, k)
      legs[i].phi = legs[i].phi * (1 - k)
      legs[i].yaw = psi * k
      legs[i].lift = VIEW.clawLift * cl.lift
      legs[i].pitch = -VIEW.clawPitch * cl.lift
      bodyPose.legRide[i] = 1
    } else if (cl.u < a.windup + a.active) {
      legs[i].ox = gx
      legs[i].oz = gz
      legs[i].phi = 0
      legs[i].yaw = psi
      legs[i].lift = 0
      clawLand = 1
    } else {
      const r = smooth(clamp01((cl.u - a.windup - a.active) / Math.max(0.05, a.recover)))
      legs[i].ox = mix(gx, 0, r)
      legs[i].oz = mix(gz, 0, r)
      legs[i].phi = 0
      legs[i].yaw = psi * (1 - r)
      legs[i].lift = Math.sin(Math.PI * r) * 0.6
      clawLand = 1 - r
    }
  }

  // --- weight: lean onto the planted pair while stepping, slow idle shift otherwise; a dip when feet land
  const stepK = stepPair >= 0 ? Math.sin(Math.PI * clamp01(stepS)) : 0
  const sideSign = stepPair === 0 ? 1 : stepPair === 1 ? -1 : 0 // pair 0 lifts the front leg on local -X (body-entity +X): weight goes to local +X
  const idleShift = alive ? Math.sin(idleT * 0.37) * VIEW.weightShift + Math.sin(idleT * 0.83 + 1.3) * VIEW.weightShift * 0.35 : 0
  // (Phase 33: rage 2 = wider shifts; a claw puts the weight on the other foreleg)
  const tgtX = idleShift * (agitated ? VIEW.rage2Shift : 1) + sideSign * stepK * VIEW.stepShift + (cl && !sp ? -cl.sgn * VIEW.clawShift * cl.lift : 0)
  shiftX += (tgtX - shiftX) * (1 - Math.exp(-7 * dt))
  if (landed) bobY = -VIEW.stepDip
  bobY += (0 - bobY) * (1 - Math.exp(-9 * dt))
  // Phase 28: asleep = lying low with slow deep breaths; HEART = the front gives way and the chest settles
  const bs = stage.on ? stage.bodySleep : 0
  const roarB = stage.on ? Math.max(stage.roar[0], stage.roar[1], stage.roar[2]) : 0
  const breathe = alive ? mix(Math.sin(idleT * 1.3) * 0.05 * bodyPose.agit, Math.sin(idleT * 0.8) * 0.09, bs) : 0
  const hk = smooth(Math.min(1, bodyPose.deadK))
  const sag = -VIEW.heartSag * hk - 1.2 * easeInOut(bodyPose.collapseK) - VIEW.sleepSag * bs + 0.12 * roarB
  // the last shudder as the heart is laid bare
  const kb = kickEnv()
  const shudder = (phase === 'HEART' && bodyPose.deadK < 1 ? Math.sin(idleT * 34) * 0.07 * Math.sin(Math.PI * bodyPose.deadK) : 0) + Math.sin(kickClock * 31) * VIEW.kickBody * kb + (phase === 'VICTORY' && victClock < VIEW.finaleBurstAt ? Math.sin(idleT * 43) * 0.06 * (victClock / VIEW.finaleBurstAt) : 0)
  // stomp: crouch onto the hind legs first (anticipation), rear up on the shared curve, slam, dip below neutral and
  // rebound (damped), then stay low and heavy until the record ends
  let stY = 0
  let stZ = 0
  let stX = 0
  let rear = 0
  let lowK = 0
  if (sp) {
    const w = Math.max(0.05, sp.a.windup)
    const crouch = Math.sin(Math.PI * clamp01(sp.u / (w * VIEW.stompCrouchPart)))
    const end = sp.a.windup + sp.a.active + sp.a.recover
    lowK = sp.us > 0 ? smooth(sp.us / 0.35) * (1 - smooth((sp.u - (end - VIEW.stompRise)) / VIEW.stompRise)) : 0
    const ring = sp.us > 0 ? Math.exp(-VIEW.stompRingDamp * sp.us) * Math.sin(VIEW.stompRingRate * sp.us) : 0
    stY = -VIEW.stompCrouch * crouch - VIEW.stompDip * ring - VIEW.stompLowSag * lowK
    // weight goes back over the hips while reared (local +Z = backwards)
    stZ = VIEW.stompBack * sp.lift
    rear = HYDRA.stomp.liftPitchDeg * sp.lift - VIEW.stompDipDeg * ring - VIEW.stompLowDeg * lowK
  } else {
    // Phase 33: the other rear-ups on the same rig; a heavy one (awakening, rage) lands with a dip that rings out
    const ring = landClock < 2 ? landAmp * Math.exp(-VIEW.stompRingDamp * landClock) * Math.sin(VIEW.stompRingRate * landClock) : 0
    // (the body throws itself after the foot from the top of the wind-up on, and stays over it until the foot goes home)
    const lungeK = cl ? (cl.u < cl.a.windup + HYDRA.claw.slamAt ? smooth((cl.u - cl.a.windup * 0.6) / Math.max(0.05, cl.a.windup * 0.4 + HYDRA.claw.slamAt)) : clawLand) : 0
    const dipC = cl && cl.u >= cl.a.windup + HYDRA.claw.slamAt ? Math.exp(-5 * (cl.u - cl.a.windup - HYDRA.claw.slamAt)) : 0
    stY = -VIEW.stompDip * ring - VIEW.clawDip * dipC
    stZ = VIEW.stompBack * rearF * VIEW.rearBack
    rear = HYDRA.stomp.liftPitchDeg * rearF - VIEW.stompDipDeg * ring - 2.5 * dipC
    if (cl) {
      // lunge: whatever the leg cannot reach out of its shoulder, the body brings (towards the target, at most clawLunge)
      const dx = cl.tl.x - (HYDRA.body.x + cl.sgn * VIEW.clawFootX)
      const dz = cl.tl.z - VIEW.clawFootZ
      const dl = Math.hypot(dx, dz)
      const lg = dl > 0.01 ? (Math.min(VIEW.clawLunge, dl * 0.4) * lungeK) / dl : 0
      stZ += dz * lg
      stX = dx * lg
    }
  }
  bodyPose.dipY = stY
  // the body is lifted while it rears so the rump does not go through the floor (hinge at the hips)
  bodyPose.rearUp = rear > 0 ? (VIEW.rearUp * Math.sin((rear * Math.PI) / 180)) / Math.sin((Math.max(5, HYDRA.stomp.liftPitchDeg) * Math.PI) / 180) : 0
  bodyPose.stompK = sp ? sp.lift : 0
  bodyPose.stompLow = lowK
  bodyPose.rearDeg = rear
  if (sp || rear !== 0 || Math.abs(bodyPose.rearLagDeg) > 0.01 || Math.abs(rearLagVel) > 0.05) {
    // (Phase 33: outside the stomp the far end follows more tightly, so a breath's rear is gone when it strikes)
    const lw = sp ? VIEW.stompNeckW : VIEW.stompNeckW * 1.4
    const ld = sp ? VIEW.stompNeckDamp : 0.9
    const hdt = dt / 2
    for (let k = 0; k < 2; k++) {
      rearLagVel += ((rear - bodyPose.rearLagDeg) * lw * lw - rearLagVel * 2 * ld * lw) * hdt
      bodyPose.rearLagDeg += rearLagVel * hdt
    }
  } else {
    bodyPose.rearLagDeg = 0
    rearLagVel = 0
  }
  // hinge: far enough behind the chest that a chest point rises HYDRA.stomp.liftHeight at full pitch
  bodyPose.rearPivotY = VIEW.stompPivotY
  bodyPose.rearPivotBack = HYDRA.stomp.liftHeight / Math.sin((Math.max(5, HYDRA.stomp.liftPitchDeg) * Math.PI) / 180) - VIEW.stompChestZ
  bodyPose.shift = { x: shiftX * (1 - bs) + shudder + stX, y: sag + bobY + stepK * VIEW.stepRise + breathe + stY + bodyPose.rearUp - VIEW.kickBody * 1.4 * kb * Math.abs(Math.sin(kickClock * 12)), z: (alive ? Math.sin(idleT * 0.29 + 0.7) * VIEW.weightShift * 0.5 * (1 - bs) : 0) + stZ }
  bodyPose.roll = shiftX * VIEW.rollPerMetre * (1 - bs) + (cl && !sp ? -cl.sgn * VIEW.clawRoll * cl.lift : 0)
  bodyPose.pitch = bobY * 6 + VIEW.heartPitch * hk + VIEW.sleepPitch * bs - 2.5 * roarB + 1.8 * kb * Math.sin(kickClock * 15)

  // --- tail: exactly neckMath.tailPoint(tailAngle) while a sweep runs; a lazy S-sway otherwise
  let sweep: AttackRecord | undefined
  for (const id in world.attacks) {
    const a = world.attacks[id]
    if (a.kind === 'tailSweep' && t >= a.start && t < a.start + a.windup + a.active + a.recover) sweep = a
  }
  const ak = bodyPose.tailAttackK
  bodyPose.tailAttackK = sweep ? Math.min(1, ak + dt / 0.2) : Math.max(0, ak - dt / 0.5)
  const idleK = (1 - bodyPose.tailAttackK) * (1 - smooth(bodyPose.collapseK)) * (1 - 0.85 * (stage.on ? stage.bodySleep : 0))
  const ang = sweep ? tailAngle(sweep, t) : 0
  // wind-up tell: the tail lifts off the ground on the side it will come from, and slams down as the sweep starts
  let lift = 0
  if (sweep) {
    const u = (t - sweep.start) / Math.max(0.05, sweep.windup)
    if (u < 1) lift = Math.sin(Math.PI * Math.min(1, u * 1.08)) * VIEW.tailLift
  } else if (sp) {
    // counter-balance: the tail swings up as the chest rears, cracks down with the slam and rings out
    lift = VIEW.stompTailLift * sp.lift + (sp.us > 0 ? VIEW.stompTailLift * 0.6 * Math.exp(-3.5 * sp.us) * Math.max(0, Math.sin(9 * sp.us)) : 0)
  } else if (kb > 0.002) lift = VIEW.kickTailLift * kb * Math.abs(Math.sin(kickClock * 9))
  const n = VIEW.tailSegs
  const c = Math.cos(yaw)
  const sn = Math.sin(yaw)
  // Phase 33: the tail root goes down with the rump of a rearing body (same rigid turn about the hip hinge)
  const rr = (rear * Math.PI) / 180
  const tailDy = rear !== 0 ? (HYDRA.tail.base.y - bodyPose.rearPivotY) * (Math.cos(rr) - 1) - (HYDRA.tail.base.z - HYDRA.body.z - bodyPose.rearPivotBack) * Math.sin(rr) : 0
  const pts: V3[] = []
  const radii: number[] = []
  for (let i = 0; i <= n; i++) {
    const u = i / n
    // idle: travelling wave, bigger towards the tip; also dragged against the turn
    const idle = idleK * (Math.sin(idleT * 0.9 - u * 2.6) * VIEW.tailSway * u + Math.sin(idleT * 0.31) * VIEW.tailSway * 0.6 * u - clamp(rate, -2, 2) * 0.22 * u * u + kb * VIEW.kickTail * Math.sin(kickClock * 13 - u * 2) * u)
    const p = tailPoint(ang + idle, u)
    p.x += bodyPose.shift.x * (1 - u)
    p.y = Math.max(0.3 + 0.5 * (1 - u) * (rear > 0 ? 1 : 0), p.y + (bodyPose.shift.y + tailDy * (1 - u)) * (1 - u) + lift * u * u + idleK * Math.max(0, Math.sin(idleT * 0.5 - u * 2)) * 0.25 * u)
    const dx = p.x - HYDRA.body.x
    const dz = p.z - HYDRA.body.z
    // (kept inside the scene: anything outside its bounds is not drawn by the Explorer)
    pts.push({ x: clamp(bp.x + dx * c + dz * sn, 0.5, ARENA.size - 0.5), y: p.y, z: clamp(bp.z - dx * sn + dz * c, 0.5, ARENA.size - 0.5) })
    radii.push(mix(HYDRA.tail.radius, VIEW.tailTipRadius, Math.pow(u, 0.8)))
  }
  bodyPose.tailPts = pts
  bodyPose.tailRadii = radii
}

/**
 * Advance every neck by dt. `heads` = the records to draw (world.heads, or the lobby stand-ins).
 * Returns nothing: read `views` and `bodyPose`.
 */
export function updatePose(dt: number, heads: HeadRecord[]) {
  updateStage(Math.min(dt, 0.25))
  dt = Math.min(dt, 0.05)
  const t = now()
  const phase = world.session.phase
  // dead / collapse ramps (local: a late joiner simply sees the slump happen again, quickly)
  // Phase 31 finale: the body holds (shaking) while the seals close on the heart, and gives way when it bursts
  kickClock += dt
  victClock = phase === 'VICTORY' ? victClock + dt : 0
  const burst = phase === 'VICTORY' && victClock >= VIEW.finaleBurstAt
  const deadTarget = phase === 'HEART' ? 1 : phase === 'VICTORY' ? (burst ? 1.9 : 1) : 0
  bodyPose.deadK = deadTarget > bodyPose.deadK ? Math.min(deadTarget, bodyPose.deadK + dt / 1.4) : deadTarget
  bodyPose.collapseK = burst ? Math.min(1, bodyPose.collapseK + dt / VIEW.finaleCollapse) : 0
  updateBody(dt, t)
  const yaw = bodyPose.yaw

  heads.sort((a, b) => a.id - b.id)
  const act: { h: HeadRecord; v: HeadView }[] = []
  const seen = new Set<number>()
  // many heads: idle necks take turns (see HeadView.lazy). A head that attacks, guards, grows, flinches or recovers,
  // every head during a stomp / the staging, and everything at or below lodHeads[0] heads is computed every frame.
  let living = 0
  for (const h of heads) if (isActive(h)) living++
  const stride = living > VIEW.lodHeads[1] ? 3 : living > VIEW.lodHeads[0] ? 2 : 1
  lodFrame = (lodFrame + 1) % 6
  for (const h of heads) {
    seen.add(h.id)
    let v = views.get(h.id)
    if (!v) {
      v = newView(h)
      views.set(h.id, v)
    }
    v.active = isActive(h)
    if (v.active) {
      v.lazy = stride > 1 && !v.firstFrame && v.wasActive && h.state === 'ALIVE' && !stompNow && !stage.on && bodyPose.rearDeg === 0 && bodyPose.rearLagDeg === 0 && h.staggerUntil <= t && v.hitAge > 1.2 && v.lenK >= 1 && phase === 'FIGHT' && (h.id + lodFrame) % stride !== 0
      if (v.lazy) v.lazyDt += dt
      else computeTarget(h, v, t, Math.min(0.1, dt + v.lazyDt))
      act.push({ h, v })
    } else v.lazy = false
  }
  for (const id of Array.from(views.keys())) if (!seen.has(id)) views.delete(id)

  // separation of the head joints so heads do not sit inside each other. A head on a shared timing curve (bite)
  // is never pushed: the others make room for it.
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < act.length; i++) {
      for (let j = i + 1; j < act.length; j++) {
        const A = act[i]
        const B = act[j]
        // (a head on a shared timing curve, or one that sits this frame out, is not pushed)
        const fa = A.v.direct || A.v.lazy
        const fb = B.v.direct || B.v.lazy
        if (fa && fb) continue
        const need = NECK.headRadius * (A.h.scale + B.h.scale) * VIEW.separation
        // (Phase 31b, many heads: reject the far pairs without allocating anything)
        const ta = A.v.tgtTip
        const tb = B.v.tgtTip
        const ex = ta.x - tb.x
        const ey = ta.y - tb.y
        const ez = ta.z - tb.z
        if (ex * ex + ey * ey + ez * ez >= need * need) continue
        let d = { x: ex, y: ey, z: ez }
        let dl = len(d)
        if (dl < 1e-3) {
          d = { x: 1, y: 0, z: 0 }
          dl = 1
        }
        const ka = fa ? 0 : fb ? 1 : 0.5
        const push = need - dl
        A.v.tgtTip = add(A.v.tgtTip, mul(d, (push * ka) / dl))
        B.v.tgtTip = add(B.v.tgtTip, mul(d, (-push * (1 - ka)) / dl))
      }
    }
  }

  // integrate + build curves, parents before children (children are rooted on their parent's stump)
  // Phase 31b (up to ~100 records): a settled trunk on a body that only breathes keeps the curve of its last build
  // until its root has really moved (VIEW.trunkEps): nothing is recomputed or redrawn for it in between.
  const bodyStill = bodyPose.deadK === 0 && bodyPose.dYaw === 0 && bodyPose.dlx === 0 && bodyPose.dlz === 0 && bodyPose.rearDeg === 0 && bodyPose.rearLagDeg === 0
  for (const h of heads) {
    const v = views.get(h.id)!
    const parent = h.parentId ? views.get(h.parentId) : undefined
    v.rootShift = h.parentId ? (parent ? parent.stumpShift : ZERO) : bodyPose.shift
    if (!v.active && !v.wasActive && !v.firstFrame && bodyStill && v.severAge >= VIEW.writheSeconds && v.pts.length >= 2) {
      const bs = v.builtShift
      const rs = v.rootShift
      if (Math.abs(rs.x - bs.x) + Math.abs(rs.y - bs.y) + Math.abs(rs.z - bs.z) < VIEW.trunkEps) {
        v.moving = false
        continue
      }
    }
    if (v.active && v.lazy) {
      v.wasActive = true
      continue
    }
    if (v.active) {
      buildActive(h, v, t, Math.min(0.1, dt + v.lazyDt))
      v.lazyDt = 0
    } else buildTrunk(h, v, t, dt)
    finalize(v, yaw)
    v.wasActive = v.active
    v.firstFrame = false
  }
}

// ---------------------------------------------------------------------------
// Damage marks (engine-free plan, drawn by index.ts drawWounds; checked offline by .tools/hydra-dump.ts)
// ---------------------------------------------------------------------------
/**
 * Damage level 0..4 of every attackable segment of a LIVING neck. 0 = untouched (draws nothing). A missing / short
 * segHp or segMax array, a non-number, max <= 0 or hp >= max all count as untouched; a neck that is not active
 * (severed, trunk, sealed) has no levels at all.
 */
export function woundLevels(h: HeadRecord, active: boolean): number[] {
  const n = active && h.segCount > 0 ? Math.floor(h.segCount) : 0
  const out: number[] = []
  const hpA: unknown = h.segHp
  const mxA: unknown = h.segMax
  for (let i = 0; i < n; i++) {
    const hp = Array.isArray(hpA) ? hpA[i] : undefined
    const mx = Array.isArray(mxA) ? mxA[i] : undefined
    if (typeof hp !== 'number' || typeof mx !== 'number' || !(mx > 0) || !(hp < mx - 1e-6)) {
      out.push(0)
      continue
    }
    const q = hp / mx
    out.push(q <= VIEW.woundQ[2] ? 4 : q <= VIEW.woundQ[1] ? 3 : q <= VIEW.woundQ[0] ? 2 : 1)
  }
  return out
}
/** One number for a list of levels: the plan is rebuilt only when it changes. 0 = nothing to draw. */
export function woundSignature(lv: number[]): number {
  let sig = 0
  for (let i = lv.length - 1; i >= 0; i--) sig = sig * 5 + lv[i]
  return sig
}
export interface WoundPiece {
  /** Segment this piece belongs to (always one with segHp < segMax) and its level 1..4. */
  seg: number
  level: number
  /** Neck fraction of the piece: inside segRange(segCount, seg). */
  tau: number
  /** Scale factors on the neck radius: across the neck (how far round the gash reaches), outwards, along the neck. */
  side: number
  out: number
  len: number
  /** Extra roll (radians) about the neck, added to the side the segment was struck from. */
  roll: number
  pulse: boolean
}
/**
 * Pieces of the damage look: ONLY for segments with level > 0, most damaged first until VIEW.woundMaxPieces is used
 * up (every damaged segment gets its main piece before any gets extras).
 */
export function planWounds(h: HeadRecord, active: boolean): WoundPiece[] {
  const lv = woundLevels(h, active)
  const order: number[] = []
  for (let i = 0; i < lv.length; i++) if (lv[i] > 0) order.push(i)
  order.sort((a, b) => lv[b] - lv[a] || a - b)
  const out: WoundPiece[] = []
  for (let k = 0; k < 3; k++) {
    for (const i of order) {
      const L = lv[i] - 1
      if (k >= VIEW.woundPieces[L] || out.length >= VIEW.woundMaxPieces) continue
      const rg = segRange(lv.length, i)
      const w = rg.to - rg.from
      const sgn = k === 1 ? 1 : -1
      out.push({
        seg: i,
        level: lv[i],
        tau: k === 0 ? rg.mid : rg.mid + sgn * VIEW.woundSpread * w,
        side: VIEW.woundSide[L] * (k === 0 ? 1 : 0.8),
        out: VIEW.woundOut[L] * (k === 0 ? 1 : 0.97),
        len: VIEW.woundLen[L] * (k === 0 ? 1 : 0.7),
        roll: k === 0 ? 0 : sgn * VIEW.woundRollStep,
        pulse: L === 3
      })
    }
  }
  return out
}
