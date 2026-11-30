// HYDRA view (Agent A): draws the hydra from `world` every frame and registers the pose provider.
//   pose.ts        the live curves / head poses (engine-free math)
//   viewConfig.ts  GLB paths, local axes, offsets, tunables  <- fix axis mistakes there
// Everything is state-driven (late joiners see the same thing) and pooled (session change = release, no destroy).
import { engine, Transform, GltfContainer, MeshRenderer, MeshCollider, Material, MaterialTransparencyMode, Billboard, BillboardMode, ColliderLayer } from '@dcl/sdk/ecs'
import type { Entity } from '@dcl/sdk/ecs'
import { Quaternion, Vector3, Color3, Color4 } from '@dcl/sdk/math'
import { ELEMENT_COLOR, HYDRA, NECK, SEALED_BY, canSeal } from '../shared/config'
import { HIDE, burst, camPos, playerPos } from '../shared/kit'
import { childGeometry, childLength, clampToArena, neckRadius, norm, restPoint, restTangent, rotDir, rotLocalToWorld, scaleForGeneration, segRange } from '../shared/neckMath'
import { dirToWorld, exposureOf, heartCount, heartHas, isActive, isSealable, localToWorld, myBlade, now, onEvent, regenProgress, setPoseProvider, world } from '../shared/state'
import type { NeckSample } from '../shared/state'
import type { Element, HeadRecord, V3 } from '../shared/types'
import { bodyPose, cutTau, heartKick, hitFlinch, planWounds, recoil, resetPose, setLookFallback, specialHeads, specialRoar, stage, startAwakening, updatePose, views, woundLevels, woundSignature } from './pose'
import type { HeadView, WoundPiece } from './pose'
import { AXIS_FIX, MODEL, VIEW } from './viewConfig'
import type { NeckLook } from './viewConfig'

type Q = { x: number; y: number; z: number; w: number }
type HeadEnt = { e: Entity; jaw: Entity; jawDeg: number }
type CapKind = 'flesh' | 'char'

interface Vis {
  id: number
  element: Element
  segs: Entity[]
  segLook: NeckLook | ''
  /** The first hardN segments are drawn with the 'hard' look (neck base below NECK.segFrom). */
  hardN: number
  staticDrawn: boolean
  head?: HeadEnt
  /** Phase 28: the dormant head (lobby / before its eyes open in the awakening). */
  sleepHead?: Entity
  /** 0 = head on the neck (or none), 1 = falling, 2 = lying at dropPos, 3 = dissolved (Phase 31: the stage is cleared for the heart). */
  fall: 0 | 1 | 2 | 3
  /** Dissolve of the fallen piece: wall time it starts (-1 = it stays), progress 0..1. */
  goneAt: number
  gone: number
  /** Phase 31b: a LYING head is dead: the dormant head model (eyes shut, no light) and dark neck links. */
  deadHead?: Entity
  stubLook: NeckLook
  /** Phase 31: the "my blade seals this" beam of a sealable stump. */
  beam?: Beam
  /** Phase 31b: the wind-up glow + mouth ember of a head that is about to strike. */
  charge?: Charge
  fallStart: number
  fallFrom: V3
  fallTo: V3
  fallQ0: Q
  fallQ1: Q
  stub: Entity[]
  stubCap?: Entity
  cap?: Entity
  capKind: CapKind | ''
  /** The cap of a terminal trunk was placed and nothing moved since. */
  capStill: boolean
  ring?: Entity
  /** Element of the ring / icon in use = the blade that seals this stump. */
  sealEl: Element
  icon?: Entity
  /** Damage marks: one pooled entity per piece of woundPlan (pose.ts planWounds). Empty while no segment is damaged. */
  wounds: Entity[]
  /** Damage levels of all segments packed into one number: the wound plan is rebuilt only when it changes. */
  woundSig: number
  woundPlan: WoundPiece[]
  /** Per segment: the side it was struck from = angle (rad) about the neck from the dorsal direction. Unset = not known yet. */
  woundAng: (number | undefined)[]
  /** Exposure swell of the attackable links (eased fraction of their radius). */
  swell: number
  glow?: Entity
  glowMode: string
  aura?: Entity
  auraMode: string
  /** pose guardK of the previous frame (-1 = not guarding): the brace flash fires when it reaches 1. */
  guardK: number
  buds?: [HeadEnt, HeadEnt]
  pulse: number
}

const ELEMENTS: Element[] = ['fire', 'ice', 'lightning']
const freeSegs: Record<NeckLook, Entity[]> = { fire: [], ice: [], lightning: [], char: [], hard: [] }
const freeHeads: Record<Element, HeadEnt[]> = { fire: [], ice: [], lightning: [] }
const freeCaps: Record<CapKind, Entity[]> = { flesh: [], char: [] }
const freeRings: Record<Element, Entity[]> = { fire: [], ice: [], lightning: [] }
const freeIcons: Record<Element, Entity[]> = { fire: [], ice: [], lightning: [] }
const freeWounds: Record<Element, Entity[]> = { fire: [], ice: [], lightning: [] }
const freeSleep: Record<Element, Entity[]> = { fire: [], ice: [], lightning: [] }
const EL_IDX: Record<Element, number> = { fire: 0, ice: 1, lightning: 2 }
const freeSpheres: Entity[] = []
/** Fallen pieces that lie on the floor and are not dissolving, oldest first (Phase 31b: at most VIEW.fallenKeep). */
const lying: Vis[] = []
/** Phase 31 seal call: a thin column over the stump + two motes that climb it, in the sealing element's colour (opaque: keeps its colour). */
interface Beam {
  col: Entity
  m: [Entity, Entity]
}
const freeBeams: Record<Element, Beam[]> = { fire: [], ice: [], lightning: [] }
let beamBroken = false
const vis = new Map<number, Vis>()

let bodyEnt: Entity
let colEnt: Entity
let heartEnt: Entity
const legEnts: Entity[] = []
const tailEnts: Entity[] = []
let colYaw = 999
let colX = 0
let colZ = 0
let aimEnt: Entity
let aimShown = false
/** BODY-LOCAL -> WORLD with the pose of this frame (same numbers pose.ts used). */
const L2W = (p: V3): V3 => rotLocalToWorld(p, bodyPose.yaw, bodyPose.ox, bodyPose.oz)
let heartK = 0
/** Phase 28: where the heart is DRAWN (rigid on the slumped chest) = what pose.heartPos reports while it is exposed. */
let heartW: V3 | undefined
let victT = 0
let spineEnt: Entity
let spineShown = false
/** Session ids whose first split has been seen (splitStart -> the stump, splitDone -> the two children). */
let firstSplitSid = -1
let firstDoneSid = -1
let firstSplitParent = 0
let wall = 0
let frameNo = 0
/** Stumps in SPLITTING last frame / counted so far this frame. */
let waiting = 0
let waitingNow = 0
let lastSession = -1
let emberTimer = 0
let lobbyStandIns: HeadRecord[] | undefined

// ---------------------------------------------------------------------------
// small helpers
// ---------------------------------------------------------------------------
const fixQ = (f: [number, number, number]): Q | undefined => (f[0] === 0 && f[1] === 0 && f[2] === 0 ? undefined : Quaternion.fromEulerDegrees(f[0], f[1], f[2]))
let FIX_NECK: Q | undefined
let FIX_HEAD: Q | undefined
let FIX_CAP: Q | undefined

/** Rotation that points a part's local +Z along `along` with its local +Y (dorsal) towards `dorsal`. */
function aim(along: V3, dorsal: V3, fix?: Q): Q {
  const q = Quaternion.lookRotation(along, dorsal)
  return fix ? Quaternion.multiply(q, fix) : q
}
function hash(n: number): number {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453
  return x - Math.floor(x)
}
function hide(e: Entity) {
  const t = Transform.getMutable(e)
  t.position = HIDE
  t.scale = Vector3.Zero()
}
function place(e: Entity, p: V3, q: Q, sx: number, sy: number, sz: number) {
  const t = Transform.getMutable(e)
  t.position = Vector3.create(p.x, p.y, p.z)
  t.rotation = q
  t.scale = Vector3.create(sx, sy, sz)
}
function spawnGlb(src: string): Entity {
  const e = engine.addEntity()
  Transform.create(e, { position: HIDE, scale: Vector3.Zero() })
  GltfContainer.create(e, { src, visibleMeshesCollisionMask: 0, invisibleMeshesCollisionMask: 0 })
  return e
}

// ---------------------------------------------------------------------------
// pools
// ---------------------------------------------------------------------------
const takeSeg = (look: NeckLook): Entity => freeSegs[look].pop() ?? spawnGlb(MODEL.neck[look])
const takeCap = (k: CapKind): Entity => freeCaps[k].pop() ?? spawnGlb(k === 'flesh' ? MODEL.capFlesh : MODEL.capChar)
function takeRing(el: Element): Entity {
  const got = freeRings[el].pop()
  if (got !== undefined) return got
  const e = spawnGlb(MODEL.ring[el])
  Billboard.create(e, { billboardMode: BillboardMode.BM_ALL })
  return e
}
function takeIcon(el: Element): Entity {
  const got = freeIcons[el].pop()
  if (got !== undefined) return got
  const e = spawnGlb(MODEL.icon[el])
  Billboard.create(e, { billboardMode: BillboardMode.BM_Y })
  return e
}
const takeWound = (el: Element): Entity => freeWounds[el].pop() ?? spawnGlb(MODEL.wound[el])
const takeSleep = (el: Element): Entity => freeSleep[el].pop() ?? spawnGlb(MODEL.headSleep[el])
function releaseSleep(x: Vis) {
  if (x.sleepHead !== undefined) {
    hide(x.sleepHead)
    freeSleep[x.element].push(x.sleepHead)
    x.sleepHead = undefined
  }
}
function takeSphere(): Entity {
  const got = freeSpheres.pop()
  if (got !== undefined) return got
  const e = engine.addEntity()
  Transform.create(e, { position: HIDE, scale: Vector3.Zero() })
  MeshRenderer.setSphere(e)
  return e
}
function takeBeam(el: Element): Beam {
  const got = freeBeams[el].pop()
  if (got) return got
  const c = ELEMENT_COLOR[el]
  const mk = (cyl: boolean): Entity => {
    const e = engine.addEntity()
    Transform.create(e, { position: HIDE, scale: Vector3.Zero() })
    if (cyl) MeshRenderer.setCylinder(e)
    else MeshRenderer.setSphere(e)
    Material.setPbrMaterial(e, { albedoColor: Color4.create(c.r, c.g, c.b, 1), emissiveColor: Color3.create(c.r, c.g, c.b), emissiveIntensity: 1.2, roughness: 1, metallic: 0, specularIntensity: 0, castShadows: false })
    return e
  }
  return { col: mk(true), m: [mk(false), mk(false)] }
}
function releaseBeam(x: Vis) {
  if (!x.beam) return
  hide(x.beam.col)
  hide(x.beam.m[0])
  hide(x.beam.m[1])
  freeBeams[x.sealEl].push(x.beam)
  x.beam = undefined
}
function takeHead(el: Element): HeadEnt {
  const got = freeHeads[el].pop()
  if (got) return got
  const e = spawnGlb(MODEL.head[el])
  // the jaw is a child of the head: hinge position and rotation are in head-local space, the head's scale carries over
  const jaw = engine.addEntity()
  Transform.create(jaw, { parent: e, position: Vector3.create(VIEW.jawHinge[0], VIEW.jawHinge[1], VIEW.jawHinge[2]) })
  GltfContainer.create(jaw, { src: MODEL.jaw[el], visibleMeshesCollisionMask: 0, invisibleMeshesCollisionMask: 0 })
  return { e, jaw, jawDeg: -999 }
}
function setJaw(h: HeadEnt, open: number) {
  const deg = VIEW.jawRestDeg + open * VIEW.jawOpenDeg
  if (Math.abs(deg - h.jawDeg) < 0.4) return
  h.jawDeg = deg
  // +X rotation = the jaw tip (local +Z) swings DOWN (local -Y)
  Transform.getMutable(h.jaw).rotation = Quaternion.fromEulerDegrees(deg, 0, 0)
}
function glowMaterial(e: Entity, c: { r: number; g: number; b: number }, alpha: number, intensity: number) {
  Material.setPbrMaterial(e, {
    albedoColor: Color4.create(c.r, c.g, c.b, alpha),
    emissiveColor: Color3.create(c.r, c.g, c.b),
    emissiveIntensity: Math.min(intensity, 0.9),
    transparencyMode: MaterialTransparencyMode.MTM_ALPHA_BLEND,
    castShadows: false
  })
}

function newVis(h: HeadRecord): Vis {
  return {
    id: h.id,
    element: h.element,
    segs: [],
    segLook: '',
    hardN: 0,
    staticDrawn: false,
    fall: 0,
    goneAt: -1,
    gone: 0,
    stubLook: h.element,
    fallStart: 0,
    fallFrom: { x: 0, y: 0, z: 0 },
    fallTo: { x: 0, y: 0, z: 0 },
    fallQ0: Quaternion.Identity(),
    fallQ1: Quaternion.Identity(),
    stub: [],
    sealEl: SEALED_BY[h.element],
    wounds: [],
    woundSig: 0,
    woundPlan: [],
    woundAng: [],
    swell: 0,
    capKind: '',
    capStill: false,
    glowMode: '',
    auraMode: '',
    guardK: -1,
    pulse: hash(h.id) * 6
  }
}
function releaseHead(el: Element, h: HeadEnt) {
  hide(h.e)
  freeHeads[el].push(h)
}
function releaseSegs(x: Vis) {
  if (x.segLook !== '') {
    for (let i = 0; i < x.segs.length; i++) {
      hide(x.segs[i])
      freeSegs[i < x.hardN ? 'hard' : x.segLook].push(x.segs[i])
    }
  }
  x.segs = []
  x.segLook = ''
  x.hardN = 0
}
function releaseCap(x: Vis) {
  if (x.cap !== undefined && x.capKind !== '') {
    hide(x.cap)
    freeCaps[x.capKind].push(x.cap)
  }
  x.cap = undefined
  x.capKind = ''
}
function releaseSealMark(x: Vis) {
  releaseBeam(x)
  if (x.ring !== undefined) {
    hide(x.ring)
    freeRings[x.sealEl].push(x.ring)
    x.ring = undefined
  }
  if (x.icon !== undefined) {
    hide(x.icon)
    freeIcons[x.sealEl].push(x.icon)
    x.icon = undefined
  }
}
/** Every damage mark of this neck goes back to the pool, hidden. */
function releaseWounds(x: Vis) {
  for (const e of x.wounds) {
    hide(e)
    freeWounds[x.element].push(e)
  }
  x.wounds = []
  x.woundSig = 0
  x.woundPlan = []
}
function releaseStub(x: Vis) {
  for (const e of x.stub) {
    hide(e)
    freeSegs[x.stubLook].push(e)
  }
  x.stub = []
}
/** Everything of the severed piece (falling or lying) goes back to the pools. */
function releaseFallen(x: Vis) {
  if (x.head) releaseHead(x.element, x.head)
  x.head = undefined
  if (x.deadHead !== undefined) {
    hide(x.deadHead)
    freeSleep[x.element].push(x.deadHead)
    x.deadHead = undefined
  }
  releaseStub(x)
  if (x.stubCap !== undefined) {
    hide(x.stubCap)
    freeCaps.flesh.push(x.stubCap)
    x.stubCap = undefined
  }
  const li = lying.indexOf(x)
  if (li >= 0) lying.splice(li, 1)
}
function releaseStumpFx(x: Vis) {
  releaseSealMark(x)
  if (x.glow !== undefined) {
    hide(x.glow)
    freeSpheres.push(x.glow)
    x.glow = undefined
    x.glowMode = ''
  }
  if (x.buds) {
    for (const b of x.buds) releaseHead(x.element, b)
    x.buds = undefined
  }
}
function releaseAura(x: Vis) {
  if (x.aura !== undefined) {
    hide(x.aura)
    freeSpheres.push(x.aura)
    x.aura = undefined
    x.auraMode = ''
  }
}
function releaseVis(x: Vis) {
  releaseSegs(x)
  releaseStumpFx(x)
  releaseAura(x)
  releaseCharge(x)
  releaseWounds(x)
  x.woundAng = []
  x.swell = 0
  releaseCap(x)
  releaseSleep(x)
  releaseFallen(x)
  x.fall = 0
  x.gone = 0
  x.goneAt = -1
}
function releaseAll() {
  for (const x of vis.values()) releaseVis(x)
  vis.clear()
  lying.length = 0
}

// ---------------------------------------------------------------------------
// drawing one head record
// ---------------------------------------------------------------------------
function drawNeck(h: HeadRecord, v: HeadView, x: Vis, dt: number) {
  // SEALED = charred; SPLIT = the common trunk its children grow from: hard plates, cannot be damaged any more
  const look: NeckLook = h.state === 'SEALED' ? 'char' : h.state === 'SPLIT' ? 'hard' : h.element
  // ... and so is the base of every neck: the drawn segments that end below NECK.segFrom
  let hardN = look !== h.element ? 0 : Math.max(0, Math.min(v.nSeg - 1, Math.floor(((NECK.segFrom + 0.03) / v.tMax) * v.nSeg)))
  // Phase 28: asleep = the whole neck in the body's dark hide; on waking the element colour runs down from the head
  if (stage.on && v.active && look === h.element) hardN = Math.max(hardN, Math.ceil(v.nSeg * stage.dorm[EL_IDX[h.element]] - 0.01))
  if (x.segLook !== look || x.segs.length !== v.nSeg || x.hardN !== hardN) {
    releaseSegs(x)
    x.segLook = look
    x.hardN = hardN
    for (let i = 0; i < v.nSeg; i++) x.segs.push(takeSeg(i < hardN ? 'hard' : look))
    x.staticDrawn = false
  }
  // exposed (wind-up / recovering): the attackable links swell and breathe a little. Nothing is ADDED to the neck.
  const ex = v.active && look === h.element ? exposureOf(h) : 1
  const want = ex > 1.4 ? VIEW.expoSwell15 : ex > 1 ? VIEW.expoSwell13 : 0
  x.swell += (want - x.swell) * Math.min(1, dt * 7)
  if (x.swell < 0.002 && want === 0) x.swell = 0
  const swell = 1 + x.swell * (0.8 + 0.2 * Math.sin(wall * 7 + h.id))
  if (!v.moving && x.staticDrawn && x.swell === 0) return
  x.staticDrawn = !v.moving && x.swell === 0
  for (let i = 0; i < v.nSeg; i++) {
    const a = v.pts[i]
    const b = v.pts[i + 1]
    const dx = b.x - a.x
    const dy = b.y - a.y
    const dz = b.z - a.z
    const l = Math.max(0.02, Math.hypot(dx, dy, dz))
    let r = (v.radii[i] + v.radii[i + 1]) * 0.5 * VIEW.segRadiusK * (look === 'hard' || i < hardN ? VIEW.hardRadiusK : swell)
    // Phase 32: the inhale of a winding-up head, a swelling that runs along the links (drawn only: the hit spheres keep their size)
    if (v.active && v.gulpAmp > 0) {
      const gq = ((i + 0.5) / v.nSeg - v.gulpTau) / 0.17
      r *= 1 + v.gulpAmp * Math.exp(-gq * gq)
    }
    // segment GLB: origin at its start, local +Z along the neck, +Y dorsal
    place(x.segs[i], a, aim({ x: dx / l, y: dy / l, z: dz / l }, v.ups[i], FIX_NECK), r, r, l * VIEW.segLengthK)
  }
}

/** Where a severed head lies for the rest of the session. */
function fallenRest(h: HeadRecord): { pos: V3; q: Q } {
  const s = h.scale
  const has = Math.abs(h.dropPos.x) + Math.abs(h.dropPos.z) > 0.01
  const tip = restPoint(h, 1)
  const tw = L2W(tip)
  const g = has ? h.dropPos : clampToArena({ x: tw.x, y: 0, z: tw.z }, 1.5, bodyPose.yaw, bodyPose.ox, bodyPose.oz)
  const yaw = hash(h.id + 0.5) * 360
  const roll = (hash(h.id + 0.7) < 0.5 ? -1 : 1) * (18 + hash(h.id + 0.2) * 14)
  // lying on its jaw, tipped to one side
  return { pos: { x: g.x, y: g.y + 0.6 * s, z: g.z }, q: Quaternion.fromEulerDegrees(-6, yaw, roll) }
}

/**
 * The severed piece = the head and the neck ABOVE the cut (v.piece: frozen in the head's frame at the cut), as one
 * rigid thing at `pos` / `q`. `flat` 0..1 lets the neck part go limp onto the ground (1 = lying). WORLD: it never
 * turns or walks with the body.
 */
function placeFallen(h: HeadRecord, v: HeadView, x: Vis, pos: V3, q: Q, flat: number, kk = 1) {
  const s = h.scale
  const hs = s * VIEW.headScaleK * kk
  // Phase 31b: once it LIES it is dead: the dormant head (eyes shut, nothing glows) and dark neck links. While it
  // falls it is still the living head (jaws open); the swap happens at the impact, under the thud and the dust.
  const deadLook = VIEW.deadDark && x.fall === 2
  let he: Entity
  if (deadLook) {
    if (x.head) releaseHead(h.element, x.head)
    x.head = undefined
    if (x.deadHead === undefined) x.deadHead = takeSleep(h.element)
    he = x.deadHead
  } else {
    if (!x.head) x.head = takeHead(h.element)
    he = x.head.e
  }
  place(he, pos, FIX_HEAD ? Quaternion.multiply(q, FIX_HEAD) : q, hs, hs, hs)
  const piece = v.piece
  const m = piece.length - 1
  if (m < 1) return
  const look: NeckLook = deadLook ? 'hard' : h.element
  if (x.stub.length !== m || x.stubLook !== look) {
    releaseStub(x)
    x.stubLook = look
    for (let k = 0; k < m; k++) x.stub.push(takeSeg(look))
  }
  if (x.stubCap === undefined) x.stubCap = takeCap('flesh')
  // (k < 1: the piece is dissolving and sinks, the ground follows it down)
  const ground = (kk < 1 ? pos.y : x.fallTo.y) - 0.6 * s
  const up = Vector3.rotate(Vector3.Up(), q)
  let b: V3 = pos
  let dir: V3 = { x: 0, y: 0, z: 1 }
  for (let k = 1; k <= m; k++) {
    const o = Vector3.rotate(Vector3.create(piece[k].x * kk, piece[k].y * kk, piece[k].z * kk), q)
    const r = v.pieceR[k] * VIEW.segRadiusK * kk
    let y = pos.y + o.y
    y += (ground + r * 0.75 - y) * flat
    // inside the scene (the Explorer does not draw what leaves its bounds) and never under the floor
    const a = { x: Math.max(0.6, Math.min(47.4, pos.x + o.x)), y: Math.max(y, ground + r * 0.6), z: Math.max(0.6, Math.min(47.4, pos.z + o.z)) }
    const dx = b.x - a.x
    const dy = b.y - a.y
    const dz = b.z - a.z
    const l = Math.max(0.02, Math.hypot(dx, dy, dz))
    dir = { x: dx / l, y: dy / l, z: dz / l }
    const rr = (v.pieceR[k] + v.pieceR[k - 1]) * 0.5 * VIEW.segRadiusK * kk
    // segment GLB runs from its origin (the far end `a`) towards the head
    place(x.stub[k - 1], a, aim(dir, up, FIX_NECK), rr, rr, l * VIEW.segLengthK)
    b = a
  }
  // raw flesh on the cut end, facing away from the head
  const rc = v.pieceR[m] * VIEW.segRadiusK * kk
  place(x.stubCap, b, aim({ x: -dir.x, y: -dir.y, z: -dir.z }, up, FIX_CAP), rc, rc, rc)
}

/** The severed piece has reached the floor: it lies there, dead, until it is one too many (or the heart is exposed). */
function land(h: HeadRecord, v: HeadView, x: Vis) {
  x.fall = 2
  x.goneAt = -1
  x.gone = 0
  placeFallen(h, v, x, x.fallTo, x.fallQ1, 1)
  if (x.head) setJaw(x.head, 0.55)
  lying.push(x)
  while (lying.length > Math.max(0, VIEW.fallenKeep)) {
    const old = lying.shift()
    if (old && old.goneAt < 0) old.goneAt = wall
  }
}

function drawHead(h: HeadRecord, v: HeadView, x: Vis, t: number) {
  if (v.active) {
    x.fall = 0
    if (stage.on && !stage.eyes[EL_IDX[h.element]]) {
      // asleep: the dormant head (eyes shut, no light, jaw baked in)
      if (x.head) {
        releaseHead(h.element, x.head)
        x.head = undefined
      }
      if (x.sleepHead === undefined) x.sleepHead = takeSleep(h.element)
      place(x.sleepHead, v.headBase, aim(v.fwd, v.headUp, FIX_HEAD), v.headScale, v.headScale, v.headScale)
      return
    }
    releaseSleep(x)
    if (!x.head) x.head = takeHead(h.element)
    const hs = v.headScale
    place(x.head.e, v.headBase, aim(v.fwd, v.headUp, FIX_HEAD), hs, hs, hs)
    setJaw(x.head, v.jaw)
    return
  }
  releaseSleep(x)
  if (v.fallPending) {
    v.fallPending = false
    const rest = fallenRest(h)
    x.fallTo = rest.pos
    x.fallQ1 = rest.q
    if (v.fallStart < 0) {
      // already on the floor when this client first sees it (late joiner / snapshot): only the newest few are drawn
      if (lying.length >= VIEW.fallenKeep || (heartSeenAt >= 0 && VIEW.clearStage)) x.fall = 3
      else land(h, v, x)
    } else {
      x.fall = 1
      x.fallStart = v.fallStart
      x.fallFrom = v.fallFrom
      x.fallQ0 = aim(v.fallFwd, v.fallUp)
    }
  }
  if (x.fall === 1) {
    // ballistic arc with one full tumble; lands exactly VIEW.fallSeconds after the cut (E's thud)
    const u = Math.max(0, Math.min(1, (t - x.fallStart) / VIEW.fallSeconds))
    if (u >= 1) {
      land(h, v, x)
      return
    }
    const arc = 4 * VIEW.fallArc * h.scale * u * (1 - u)
    const pos = {
      x: x.fallFrom.x + (x.fallTo.x - x.fallFrom.x) * u,
      y: x.fallFrom.y + (x.fallTo.y - x.fallFrom.y) * u * u + arc,
      z: x.fallFrom.z + (x.fallTo.z - x.fallFrom.z) * u
    }
    const tumble = 360 * (1 - (1 - u) * (1 - u))
    const q = Quaternion.multiply(Quaternion.slerp(x.fallQ0, x.fallQ1, u), Quaternion.fromEulerDegrees(tumble, 0, 0))
    placeFallen(h, v, x, pos, q, u * u * u)
    if (x.head) setJaw(x.head, 0.9 - 0.35 * u)
  }
  // Phase 31: the heart is exposed -> the stage is cleared. Fallen heads and cut pieces sink and shrink away (a few
  // embers), each starting a moment after the other; they are back with the next battle (new session = new records).
  // Phase 31b: the same dissolve keeps the floor clear during the fight: at most VIEW.fallenKeep pieces lie around,
  // the oldest goes when a new one lands (land()).
  if (x.fall === 2 && x.goneAt < 0 && heartSeenAt >= 0 && VIEW.clearStage) x.goneAt = heartSeenAt + hash(h.id + 0.9) * VIEW.clearStagger
  if (x.fall === 2 && x.goneAt >= 0) {
    const u = (wall - x.goneAt) / VIEW.clearSeconds
    if (u >= 1) {
      releaseFallen(x)
      x.fall = 3
    } else if (u > 0) {
      const c = ELEMENT_COLOR[h.element]
      if (x.gone <= 0 || (x.gone < 0.5 && u >= 0.5)) burst({ x: x.fallTo.x, y: x.fallTo.y + 0.4, z: x.fallTo.z }, Color3.create(c.r, c.g, c.b), 7, 3.5, 0.14, -2)
      x.gone = u
      const e = u * u
      placeFallen(h, v, x, { x: x.fallTo.x, y: x.fallTo.y - e * 1.2 * h.scale, z: x.fallTo.z }, x.fallQ1, 1, 1 - 0.9 * e)
    }
  }
}

function drawStump(h: HeadRecord, v: HeadView, x: Vis, t: number, dt: number) {
  if (v.active) {
    if (x.cap !== undefined || x.glow !== undefined || x.ring !== undefined || x.buds) {
      releaseStumpFx(x)
      releaseCap(x)
    }
    return
  }
  const s = h.scale
  const r = neckRadius(s, v.tMax) // v.tMax = where this neck was really cut
  const st = h.state
  const p = regenProgress(h)
  // Phase 31b: a stump that WAITS at the technical ceiling (SPLITTING for longer than the split takes) strains
  // against being held back: slower, heavier beat; the buds push out and are dragged back, over and over.
  if (st === 'SPLITTING') waitingNow++
  const waitK = st === 'SPLITTING' ? Math.max(0, Math.min(1, (t - h.stateSince - VIEW.splitSeconds - 0.4) / 0.8)) : 0
  x.pulse += dt * (st === 'REGENERATING' ? (h.forced ? 7 : 4 + 15 * p * p) : st === 'SPLITTING' ? 26 - 17 * waitK : 3)
  const beat = Math.sin(x.pulse)
  // (many stumps waiting at the ceiling: each one is redrawn every second frame, in turns)
  if (waitK >= 1 && x.buds && waiting > 8 && (h.id + frameNo) % 2 !== 0) return

  // --- cap on the cut (raw flesh / charred when sealed; stays as the knuckle of a fork) ---
  const kind: CapKind = st === 'SEALED' ? 'char' : 'flesh'
  if (x.capKind !== kind) {
    releaseCap(x)
    x.cap = takeCap(kind)
    x.capKind = kind
    x.capStill = false
  }
  const capK = st === 'REGENERATING' ? 1.04 + 0.05 * beat + 0.12 * p : st === 'SPLITTING' ? 1.3 + 0.08 * beat : st === 'SEVERED' ? 1.04 + 0.04 * beat : st === 'SEALED' ? 0.98 : 1.1
  // (a terminal trunk that did not move keeps its cap where it is: no transform write)
  const capStill = !v.moving && (st === 'SPLIT' || st === 'SEALED')
  if (x.cap !== undefined && !(capStill && x.capStill)) place(x.cap, v.stumpPos, aim(v.stumpTan, v.stumpUp, FIX_CAP), r * capK, r * capK, r * capK)
  x.capStill = capStill

  // --- glow core: grows with the regrowth, white-hot when it cannot be stopped ---
  const wantGlow = st === 'SEVERED' || st === 'REGENERATING' || st === 'SPLITTING'
  if (!wantGlow) {
    if (x.glow !== undefined || x.ring !== undefined || x.buds) releaseStumpFx(x)
    return
  }
  const mode = st === 'REGENERATING' && h.forced ? 'forced' : st === 'SPLITTING' ? 'split' : 'el'
  if (x.glow === undefined) x.glow = takeSphere()
  if (x.glowMode !== mode) {
    x.glowMode = mode
    const c = ELEMENT_COLOR[h.element]
    // Phase 31b FORCED (the first cut of an original: nothing seals it): a DARK knot that swells and beats, opaque,
    // no element shape, no ring, no call. Everything sealable is bright and carries its element's shape.
    if (mode === 'forced') Material.setPbrMaterial(x.glow, { albedoColor: Color4.create(0.07, 0.02, 0.05, 1), emissiveColor: Color3.create(0.55, 0.04, 0.12), emissiveIntensity: 0.55, roughness: 1, metallic: 0, specularIntensity: 0, castShadows: false })
    else if (mode === 'split') glowMaterial(x.glow, { r: (c.r + 1) / 2, g: (c.g + 1) / 2, b: (c.b + 1) / 2 }, 0.8, 8)
    else glowMaterial(x.glow, c, 0.65, 5)
  }
  let d: number
  if (st === 'SEVERED') d = r * (0.9 + 0.15 * beat)
  else if (st === 'SPLITTING') d = r * (3.0 + 0.3 * beat) * (h.id === firstSplitParent ? 1.25 : 1)
  else if (h.forced) d = r * (1.9 + 0.9 * p) * (1 + 0.16 * beat * Math.abs(beat))
  else d = r * (0.9 + 2.1 * p) * (1 + 0.1 * beat)
  const gp = { x: v.stumpPos.x + v.stumpTan.x * r * 0.35, y: v.stumpPos.y + v.stumpTan.y * r * 0.35, z: v.stumpPos.z + v.stumpTan.z * r * 0.35 }
  if (mode === 'forced') place(x.glow, gp, aim(v.stumpTan, v.stumpUp), d, d * 0.82, d * 1.1)
  else place(x.glow, gp, Quaternion.Identity(), d, d, d)

  // --- progress ring: closes in on the stump as the regrowth nears. Forced stumps have none (cannot be stopped). ---
  // Ring and icon carry the colour / shape of the ONLY element that seals this neck (SEALED_BY): flame, crystal, bolt.
  if (st === 'REGENERATING' && !h.forced) {
    const need = SEALED_BY[h.element]
    if (x.sealEl !== need) {
      releaseSealMark(x)
      x.sealEl = need
    }
    if (x.ring === undefined) x.ring = takeRing(need)
    if (x.icon === undefined) x.icon = takeIcon(need)
    const left = h.regenEnd - t
    const blink = left < 3 ? 1 + 0.12 * Math.sin(t * 22) : 1
    const rr = r * (4.2 - 2.9 * p) * blink
    // Billboard owns the rotation; the ring GLB lies in its local XY plane
    const tr = Transform.getMutable(x.ring)
    tr.position = Vector3.create(gp.x, gp.y, gp.z)
    tr.scale = Vector3.create(rr, rr, rr)
    // the icon floats above the stump, bobbing; it pops in and beats faster as time runs out
    const pop = Math.min(1, (t - h.stateSince) / 0.25)
    // Phase 31 "can MY blade seal this?": yes = the icon is big and beats hard, a beam of the sealing element stands
    // on the stump with motes climbing it; no = the needed element's shape, smaller and calm.
    const can = VIEW.sealCall && isSealable(h) && canSeal(myBlade(), h.element)
    const callK = !VIEW.sealCall ? 1 + 0.1 * Math.sin(t * (left < 3 ? 16 : 5) + h.id) : can ? VIEW.sealCallK * (1 + 0.17 * Math.sin(t * 10 + h.id)) : VIEW.sealCalmK * (1 + 0.04 * Math.sin(t * 2.5 + h.id))
    const ik = Math.max(VIEW.iconMin, r * VIEW.iconScale) * pop * callK
    const it = Transform.getMutable(x.icon)
    it.position = Vector3.create(gp.x, gp.y + r * 1.6 + ik * 1.5 + 0.12 * Math.sin(t * 2.3 + h.id), gp.z)
    it.scale = Vector3.create(ik, ik, ik)
    if (can && !beamBroken) {
      try {
        if (!x.beam) x.beam = takeBeam(need)
        const bl = VIEW.sealBeam
        const bw = (0.16 + 0.09 * (0.5 + 0.5 * Math.sin(t * 10 + h.id))) * pop
        const y0 = gp.y + r * 0.9
        place(x.beam.col, { x: gp.x, y: y0 + bl / 2, z: gp.z }, Quaternion.Identity(), bw, bl, bw)
        for (let i = 0; i < 2; i++) {
          const u = (t * 0.85 + i * 0.5 + hash(h.id + 0.3)) % 1
          const d = 0.5 * (1 - 0.55 * u) * pop
          place(x.beam.m[i], { x: gp.x, y: y0 + u * bl, z: gp.z }, Quaternion.Identity(), d, d, d)
        }
      } catch (err) {
        beamBroken = true
        console.error('[hydra] seal beam failed, switched off', err)
      }
    } else if (x.beam) releaseBeam(x)
  } else if (x.ring !== undefined || x.icon !== undefined) {
    releaseSealMark(x)
  }

  // --- SPLITTING: two buds push out of the stump along the children's directions ---
  if (st === 'SPLITTING') {
    if (!x.buds) x.buds = [takeHead(h.element), takeHead(h.element)]
    const u = Math.max(0, Math.min(1, (t - h.stateSince) / VIEW.splitSeconds))
    const cs = scaleForGeneration(h.generation + 1)
    for (let i = 0; i < 2; i++) {
      const g = childGeometry(h, i as 0 | 1)
      const cl = childLength(h, g.root, g.dir)
      g.dir = rotDir(g.dir, bodyPose.yaw)
      // (waiting: each bud strains outwards and is hauled back, out of step with the other)
      const strain = waitK * (0.5 + 0.5 * Math.sin(t * 4.2 + i * Math.PI)) + waitK * 0.12 * Math.sin(t * 29 + i * 2)
      const k = Math.max(0.01, 0.3 * cs * u * VIEW.headScaleK * (h.id === firstSplitParent ? VIEW.firstSplitBudK * (1 + 0.12 * Math.sin(t * 31 + i * 2)) : 1) * (1 - 0.18 * waitK + 0.3 * strain))
      const reach = cl * 0.12 * u * (1 - 0.45 * waitK + 0.8 * strain)
      const bp = { x: v.stumpPos.x + g.dir.x * reach, y: v.stumpPos.y + g.dir.y * reach, z: v.stumpPos.z + g.dir.z * reach }
      place(x.buds[i].e, bp, aim(g.dir, v.stumpUp, FIX_HEAD), k, k, k)
      setJaw(x.buds[i], waitK > 0 ? 0.25 + 0.7 * Math.max(0, strain) : h.id === firstSplitParent ? 0.5 + 0.45 * Math.sin(t * 19 + i * 3) : 0.5)
    }
  } else if (x.buds) {
    for (const b of x.buds) releaseHead(x.element, b)
    x.buds = undefined
  }
}

/** Frame of the drawn neck at tau (WORLD): position, tangent, dorsal, radius. */
function neckFrame(v: HeadView, tau: number): NeckFrame {
  const n = v.nSeg
  const c = Math.max(0, Math.min(n - 0.001, (tau / v.tMax) * n))
  const i = Math.floor(c)
  const f = c - i
  const a = v.pts[i]
  const b = v.pts[i + 1]
  const d = { x: b.x - a.x, y: b.y - a.y, z: b.z - a.z }
  const l = Math.max(1e-3, Math.hypot(d.x, d.y, d.z))
  return { p: { x: a.x + d.x * f, y: a.y + d.y * f, z: a.z + d.z * f }, tan: { x: d.x / l, y: d.y / l, z: d.z / l }, up: v.ups[i], r: v.radii[i] + (v.radii[i + 1] - v.radii[i]) * f }
}

type NeckFrame = { p: V3; tan: V3; up: V3; r: number }
/** Angle (rad) about the neck, from the dorsal direction, of the side that faces `p`. Undefined when p is on the axis. */
function sideAngle(f: NeckFrame, p: V3): number | undefined {
  const d = { x: p.x - f.p.x, y: p.y - f.p.y, z: p.z - f.p.z }
  const al = d.x * f.tan.x + d.y * f.tan.y + d.z * f.tan.z
  d.x -= f.tan.x * al
  d.y -= f.tan.y * al
  d.z -= f.tan.z * al
  if (Math.hypot(d.x, d.y, d.z) < 0.05) return undefined
  // right = up x tan (the same basis drawWounds turns the angle back into a direction with)
  const rx = f.up.y * f.tan.z - f.up.z * f.tan.y
  const ry = f.up.z * f.tan.x - f.up.x * f.tan.z
  const rz = f.up.x * f.tan.y - f.up.y * f.tan.x
  return Math.atan2(d.x * rx + d.y * ry + d.z * rz, d.x * f.up.x + d.y * f.up.y + d.z * f.up.z)
}

/**
 * Damage marks, per SEGMENT (pose.ts woundLevels / planWounds): a mark exists only on a segment with segHp < segMax,
 * at that segment's place on the live curve, on the side it was struck from (headHit position; a client that never
 * saw the hit uses the side that faces its own player). It grows with the damage: nick -> gash -> two gashes -> three
 * that pulse ("one more hit HERE"). Untouched segments, trunks, stumps and the fallen piece never carry one: when the
 * neck is cut (v.active false) every piece goes back to the pool, and a child head is a new record that starts clean.
 */
function drawWounds(h: HeadRecord, v: HeadView, x: Vis, t: number) {
  const sig = woundSignature(woundLevels(h, v.active))
  if (sig !== x.woundSig) {
    releaseWounds(x)
    x.woundSig = sig
    if (sig !== 0) {
      x.woundPlan = planWounds(h, v.active)
      for (let j = 0; j < x.woundPlan.length; j++) x.wounds.push(takeWound(x.element))
    }
  }
  const cnt = x.wounds.length
  if (cnt === 0) {
    if (!v.active && x.woundAng.length > 0) x.woundAng = []
    return
  }
  const beat = 1 + VIEW.woundPulse * (0.5 + 0.5 * Math.sin(t * 11 + h.id))
  const swell = 1 + x.swell
  const segLen = ((NECK.segTo - NECK.segFrom) / Math.max(1, h.segCount)) * h.length * v.lenK
  for (let j = 0; j < cnt; j++) {
    const pc = x.woundPlan[j]
    const f = neckFrame(v, pc.tau)
    let a = x.woundAng[pc.seg]
    if (a === undefined) {
      const pp = playerPos()
      // unknown side: the one that faces this client's player; a player right on the axis sees the underside
      a = sideAngle(f, { x: pp.x, y: pp.y + 1.3, z: pp.z }) ?? Math.PI
      x.woundAng[pc.seg] = a
    }
    a += pc.roll
    const ca = Math.cos(a)
    const sa = Math.sin(a)
    const dir = {
      x: f.up.x * ca + (f.up.y * f.tan.z - f.up.z * f.tan.y) * sa,
      y: f.up.y * ca + (f.up.z * f.tan.x - f.up.x * f.tan.z) * sa,
      z: f.up.z * ca + (f.up.x * f.tan.y - f.up.y * f.tan.x) * sa
    }
    const r = f.r * VIEW.segRadiusK * swell
    // the gash GLB is ~0.9 long each way at scale 1: it never reaches out of its own segment
    const len = Math.min(r * pc.len, segLen * (pc.roll === 0 ? 0.5 : 0.3))
    // GLB: local +Y = the wounded side, +Z along the neck
    place(x.wounds[j], f.p, aim(f.tan, dir, FIX_NECK), r * pc.side, r * pc.out * (pc.pulse ? beat : 1), len)
  }
}

function drawAura(h: HeadRecord, v: HeadView, x: Vis, t: number) {
  const mode = !v.active ? '' : h.slowUntil > t ? 'slow' : h.burnUntil > t ? 'burn' : ''
  if (mode === '') {
    releaseAura(x)
    return
  }
  if (x.aura === undefined) x.aura = takeSphere()
  if (x.auraMode !== mode) {
    x.auraMode = mode
    // Phase 31 (main, seen in the Explorer): the old pale shell (2.9 x the head, emissive 1.6 / 3.5) rendered as a big WHITE
    // bubble round the head = it read as a shield. Now a tint that hugs the skull: saturated, emissive <= 0.85.
    if (mode === 'slow') glowMaterial(x.aura, { r: 0.16, g: 0.52, b: 1 }, 0.26, 0.8)
    else glowMaterial(x.aura, { r: 1, g: 0.28, b: 0.04 }, 0.24, 0.85)
  }
  const d = NECK.headRadius * h.scale * v.headK * (mode === 'slow' ? 2.05 : 1.9 + 0.18 * Math.sin(t * 17 + h.id))
  place(x.aura, v.headCentre, Quaternion.Identity(), d, d, d)
}

// ---------------------------------------------------------------------------
// Phase 31b: a head that is WINDING UP stands out among many. NOT a bubble round the head (that reads as a shield):
//   glow  a soft camera-facing sprite BEHIND the head as this client's camera sees it (PBR alpha-blend, emissive
//         0.8, saturated element colour, alpha 0.34), growing to at most VIEW.chargeGlowK x the head through the wind-up
//   core  a small opaque ember of the same colour in the open mouth, swelling as the strike nears
// Both are gone the moment the strike begins (or the wind-up is broken). Pooled per element; no collider.
// ---------------------------------------------------------------------------
interface Charge {
  glow: Entity
  core: Entity
}
const CHARGE_COL: Record<Element, { r: number; g: number; b: number }> = { fire: { r: 1, g: 0.3, b: 0.04 }, ice: { r: 0.1, g: 0.55, b: 1 }, lightning: { r: 0.58, g: 0.2, b: 1 } }
const freeCharge: Record<Element, Charge[]> = { fire: [], ice: [], lightning: [] }
let chargeBroken = false
function takeCharge(el: Element): Charge {
  const got = freeCharge[el].pop()
  if (got) return got
  const c = CHARGE_COL[el]
  const glow = engine.addEntity()
  Transform.create(glow, { position: HIDE, scale: Vector3.Zero() })
  MeshRenderer.setPlane(glow)
  Billboard.create(glow, { billboardMode: BillboardMode.BM_ALL })
  const tex = Material.Texture.Common({ src: 'assets/textures/vfx/glow.png' })
  Material.setPbrMaterial(glow, {
    texture: tex,
    emissiveTexture: tex,
    albedoColor: Color4.create(c.r, c.g, c.b, 0.34),
    emissiveColor: Color3.create(c.r, c.g, c.b),
    emissiveIntensity: 0.8,
    roughness: 1,
    metallic: 0,
    specularIntensity: 0,
    castShadows: false,
    transparencyMode: MaterialTransparencyMode.MTM_ALPHA_BLEND
  })
  const core = engine.addEntity()
  Transform.create(core, { position: HIDE, scale: Vector3.Zero() })
  MeshRenderer.setSphere(core)
  opaque(core, c.r, c.g, c.b, 1.3)
  return { glow, core }
}
function releaseCharge(x: Vis) {
  if (!x.charge) return
  hide(x.charge.glow)
  hide(x.charge.core)
  freeCharge[x.element].push(x.charge)
  x.charge = undefined
}
function drawCharge(h: HeadRecord, v: HeadView, x: Vis, t: number) {
  let wind = -1
  if (v.active && VIEW.windHalo && !chargeBroken && h.state === 'ATTACKING' && h.attackId) {
    const a = world.attacks[h.attackId]
    if (a && a.kind !== 'guard' && a.interruptedAt === 0 && t >= a.start && t < a.start + a.windup) wind = (t - a.start) / Math.max(0.05, a.windup)
  }
  if (wind < 0) {
    if (x.charge) releaseCharge(x)
    return
  }
  try {
    if (!x.charge) x.charge = takeCharge(h.element)
    const hr = NECK.headRadius * h.scale * v.headK
    const cp = camPos()
    let dx = v.headCentre.x - cp.x
    let dy = v.headCentre.y - cp.y
    let dz = v.headCentre.z - cp.z
    const dl = Math.hypot(dx, dy, dz) || 1
    dx /= dl
    dy /= dl
    dz /= dl
    const k = wind * wind
    // Phase 32: a storm head's charge FLICKERS (irregular dips of the glow and the ember, 3-4 a second: the tell of
    // the bolt / the sky strike); fire and frost swell steadily. VIEW.bodyLang false = the Phase 31 shimmer for all.
    const flick = VIEW.bodyLang && h.element === 'lightning' ? (Math.sin(t * 19 + h.id) + Math.sin(t * 31 + h.id * 1.7) > 0.55 ? 0.68 : 1.06) : 1 + 0.05 * Math.sin(t * 26 + h.id)
    // the sprite is a soft disc that fades to nothing at its edge: its visible part is about 60% of the plane
    const d = 2 * hr * (0.5 + (VIEW.chargeGlowK - 0.5) * k) * flick
    const gt = Transform.getMutable(x.charge.glow)
    gt.position = Vector3.create(v.headCentre.x + dx * hr * 1.15, v.headCentre.y + dy * hr * 1.15, v.headCentre.z + dz * hr * 1.15)
    gt.scale = Vector3.create(d, d, d)
    const cd = v.headScale * (0.22 + VIEW.chargeCoreK * k) * flick
    place(x.charge.core, { x: v.mouth.x - v.fwd.x * 0.55 * v.headScale, y: v.mouth.y - v.fwd.y * 0.55 * v.headScale, z: v.mouth.z - v.fwd.z * 0.55 * v.headScale }, Quaternion.Identity(), cd, cd, cd)
  } catch (err) {
    chargeBroken = true
    console.error('[hydra] wind-up glow failed, switched off', err)
  }
}

// ---------------------------------------------------------------------------
// Phase 29 ELEMENTAL GUARD: the brace flash. A small OPAQUE element-coloured plate between the guarding head and
// the player, for guardFlashSeconds: on arrival ("braced") and, bigger, when a slash really lands on the guard
// ("it shielded"). Three pooled entities for the whole view; the material only changes when the element does.
// ---------------------------------------------------------------------------
interface Brace {
  e: Entity
  el: Element | ''
  t0: number
  d: number
}
const braces: Brace[] = []
let braceNext = 0
function braceFlash(h: HeadRecord, v: HeadView, k: number) {
  if (braces.length === 0) return
  const b = braces[braceNext]
  braceNext = (braceNext + 1) % braces.length
  if (b.el !== h.element) {
    b.el = h.element
    const c = ELEMENT_COLOR[h.element]
    // opaque + emissive <= ~1.6 keeps its colour in the Explorer (translucent would bleach to white)
    Material.setPbrMaterial(b.e, { albedoColor: Color4.create(c.r, c.g, c.b, 1), emissiveColor: Color3.create(c.r, c.g, c.b), emissiveIntensity: 1.6, roughness: 1, metallic: 0, specularIntensity: 0, castShadows: false })
  }
  // the plate stands across the slash: its thin axis points at the player the guard reacts to
  const a = h.attackId ? world.attacks[h.attackId] : undefined
  const pl = a && a.targetId ? world.players[a.targetId] : undefined
  const pp = pl ? pl.pos : playerPos()
  let nx = pp.x - v.headCentre.x
  let nz = pp.z - v.headCentre.z
  const nl = Math.hypot(nx, nz) || 1
  nx /= nl
  nz /= nl
  const r = NECK.headRadius * h.scale
  b.t0 = wall
  b.d = r * k
  const t = Transform.getMutable(b.e)
  t.position = Vector3.create(v.headCentre.x + nx * r * 0.9, v.headCentre.y, v.headCentre.z + nz * r * 0.9)
  t.rotation = Quaternion.lookRotation(Vector3.create(nx, 0, nz))
  t.scale = Vector3.create(b.d * 0.5, b.d * 0.5, 0.1)
}
function drawBraces() {
  for (const b of braces) {
    if (b.t0 < 0) continue
    const u = (wall - b.t0) / VIEW.guardFlashSeconds
    if (u >= 1) {
      b.t0 = -1
      hide(b.e)
      continue
    }
    // snaps open, then thins away edge-on (never fades: it is opaque)
    const open = 1 - (1 - u) * (1 - u)
    const d = b.d * (0.5 + 0.5 * open)
    Transform.getMutable(b.e).scale = Vector3.create(d, d * (1 - 0.75 * u * u), 0.1 * (1 - u) + 0.02)
  }
}

// ---------------------------------------------------------------------------
// body, tail, heart
// ---------------------------------------------------------------------------
function buildStatics() {
  bodyEnt = engine.addEntity()
  Transform.create(bodyEnt, { position: Vector3.create(HYDRA.body.x, HYDRA.body.y, HYDRA.body.z), rotation: Quaternion.lookRotation(HYDRA.facing) })
  GltfContainer.create(bodyEnt, { src: MODEL.body, visibleMeshesCollisionMask: 0, invisibleMeshesCollisionMask: 0 })
  // legs: separate parts in body space (children of the body, so they turn with it) -> they can step
  for (const src of MODEL.legs) {
    const e = engine.addEntity()
    Transform.create(e, { parent: bodyEnt })
    GltfContainer.create(e, { src, visibleMeshesCollisionMask: 0, invisibleMeshesCollisionMask: 0 })
    legEnts.push(e)
  }
  // tail: a chain of links placed in WORLD space along bodyPose.tailPts (the last one is the bladed tip)
  for (let i = 0; i < VIEW.tailSegs; i++) tailEnts.push(spawnGlb(i === VIEW.tailSegs - 1 ? MODEL.tailTip : MODEL.tailSeg))
  heartEnt = spawnGlb(MODEL.heart)
  if (VIEW.riteOn) {
    try {
      buildRite()
    } catch (err) {
      riteBroken = true
      console.error('[hydra] heart rite sigils failed to build, switched off', err)
    }
  }
  // overload leak along the spine: child of the body, hidden (scale 0) until danger 2
  spineEnt = engine.addEntity()
  Transform.create(spineEnt, { parent: bodyEnt, scale: Vector3.Zero() })
  GltfContainer.create(spineEnt, { src: MODEL.spineGlow, visibleMeshesCollisionMask: 0, invisibleMeshesCollisionMask: 0 })
  // aimed-segment hint: one faint halo for the whole view
  aimEnt = takeSphere()
  glowMaterial(aimEnt, ELEMENT_COLOR.none, VIEW.aimHaloAlpha, 0.5)
  // invisible wall so nobody walks through the torso; turns and walks with the body
  colEnt = engine.addEntity()
  Transform.create(colEnt, {
    position: Vector3.create(HYDRA.body.x, HYDRA.body.y + VIEW.collider[1] / 2, HYDRA.body.z),
    rotation: Quaternion.lookRotation(HYDRA.facing),
    scale: Vector3.create(VIEW.collider[0], VIEW.collider[1], VIEW.collider[2])
  })
  MeshCollider.setBox(colEnt, ColliderLayer.CL_PHYSICS)
}

// ---------------------------------------------------------------------------
// Phase 31 HEART RITE on the creature: three sockets round the exposed heart, from STATE (state.heartHas).
//   needed = a dark stone disc with the element's SHAPE as a dull relief (flame / hexagon / forked bolt)
//   set    = the element's burning icon (the same GLB the stumps use) + a soft halo, and a vein of that colour
//            running from the socket into the heart
// Everything hangs on one root per sigil (scale 0 = gone). Sigil space: +Z = towards the players (the body's
// facing), +Y up, the shape about 2 units tall.
// ---------------------------------------------------------------------------
interface Sigil {
  el: Element
  root: Entity
  dark: Entity
  icon: Entity
  halo: Entity
  vein: Entity
  lit: number
  darkOn: boolean
}
const sigils: Sigil[] = []
let riteShown = false
let riteBroken = false
let heartPh = 0
let heartHitAt = -9
let heartDullAt = -9
/** Wall time this client first saw the heart exposed in this session (-1 = not exposed). */
let heartSeenAt = -1
let burstDone = false
function opaque(e: Entity, r: number, g: number, b: number, em: number) {
  Material.setPbrMaterial(e, { albedoColor: Color4.create(r, g, b, 1), emissiveColor: Color3.create(r, g, b), emissiveIntensity: em, roughness: 1, metallic: 0, specularIntensity: 0, castShadows: false })
}
function buildRite() {
  const child = (parent: Entity, x: number, y: number, z: number, sx: number, sy: number, sz: number, rot?: Q): Entity => {
    const e = engine.addEntity()
    Transform.create(e, { parent, position: Vector3.create(x, y, z), scale: Vector3.create(sx, sy, sz), rotation: rot ?? Quaternion.Identity() })
    return e
  }
  /** A bar in the sigil's XY plane from (x0, y0) to (x1, y1), w wide. */
  const bar = (parent: Entity, c: { r: number; g: number; b: number }, x0: number, y0: number, x1: number, y1: number, w: number) => {
    const dx = x1 - x0
    const dy = y1 - y0
    const l = Math.hypot(dx, dy)
    const e = child(parent, (x0 + x1) / 2, (y0 + y1) / 2, 0, w, 0.3, l, Quaternion.lookRotation(Vector3.create(dx / l, dy / l, 0), Vector3.create(0, 0, 1)))
    MeshRenderer.setBox(e)
    opaque(e, c.r, c.g, c.b, 0.45)
  }
  for (const el of ELEMENTS) {
    const c = ELEMENT_COLOR[el]
    // (a needed socket: the shape as a DULL relief in its element tint - readable in the dark, far from the burning icon)
    const dc = { r: c.r * 0.55 + 0.03, g: c.g * 0.55 + 0.03, b: c.b * 0.55 + 0.03 }
    const root = engine.addEntity()
    Transform.create(root, { position: HIDE, scale: Vector3.Zero() })
    // the socket: a dark stone disc behind the shape
    const disc = child(root, 0, 0, -0.14, 2.7, 0.1, 2.7, Quaternion.fromEulerDegrees(90, 0, 0))
    MeshRenderer.setCylinder(disc)
    Material.setPbrMaterial(disc, { albedoColor: Color4.create(0.05, 0.05, 0.06, 1), roughness: 1, metallic: 0, specularIntensity: 0, castShadows: false })
    const dark = child(root, 0, 0, 0, 1, 1, 1)
    if (el === 'fire') {
      // flame / teardrop: a round base and a point
      const ball = child(dark, 0, -0.35, 0, 1.15, 1.15, 0.3)
      MeshRenderer.setSphere(ball)
      opaque(ball, dc.r, dc.g, dc.b, 0.45)
      const tip = child(dark, 0, 0.42, 0, 1.0, 1.25, 0.3)
      MeshRenderer.setCylinder(tip, 0.5, 0)
      opaque(tip, dc.r, dc.g, dc.b, 0.45)
    } else if (el === 'ice') {
      // hexagon: three bars 60 degrees apart
      const R = 0.95
      for (let i = 0; i < 3; i++) {
        const a = (i * Math.PI) / 3
        const hx = Math.cos(a) * R * 0.866
        const hy = Math.sin(a) * R * 0.866
        bar(dark, dc, -hx, -hy, hx, hy, R)
      }
    } else {
      // forked bolt
      bar(dark, dc, 0.4, 1.02, -0.24, 0.02, 0.26)
      bar(dark, dc, -0.32, 0.1, 0.34, -0.1, 0.24)
      bar(dark, dc, 0.24, -0.02, -0.3, -1.05, 0.26)
      bar(dark, dc, 0.02, -0.4, 0.46, -0.9, 0.16)
    }
    const icon = child(root, 0, -0.05, 0.06, 0, 0, 0)
    GltfContainer.create(icon, { src: MODEL.icon[el], visibleMeshesCollisionMask: 0, invisibleMeshesCollisionMask: 0 })
    const halo = child(root, 0, 0, -0.06, 0, 0, 0)
    MeshRenderer.setPlane(halo)
    const tex = Material.Texture.Common({ src: 'assets/textures/vfx/glow.png' })
    // (the one sprite recipe that renders in the Explorer: PBR, the PNG's own alpha, alpha-blend, emissive <= 0.85)
    Material.setPbrMaterial(halo, {
      texture: tex,
      emissiveTexture: tex,
      albedoColor: Color4.create(c.r, c.g, c.b, 0.6),
      emissiveColor: Color3.create(c.r, c.g, c.b),
      emissiveIntensity: 0.8,
      roughness: 1,
      metallic: 0,
      specularIntensity: 0,
      castShadows: false,
      transparencyMode: MaterialTransparencyMode.MTM_ALPHA_BLEND
    })
    const vein = engine.addEntity()
    Transform.create(vein, { position: HIDE, scale: Vector3.Zero() })
    MeshRenderer.setBox(vein)
    opaque(vein, c.r, c.g, c.b, 1.25)
    sigils.push({ el, root, dark, icon, halo, vein, lit: 0, darkOn: true })
  }
}
function hideRite() {
  if (!riteShown) return
  riteShown = false
  for (const g of sigils) {
    hide(g.root)
    hide(g.vein)
    g.lit = 0
  }
}
/** hp = where the heart is drawn (WORLD), base = the body's facing rotation, k = the heart's own appear factor 0..1. */
function drawRite(dt: number, hp: V3, base: Q, phase: string, k: number) {
  // VICTORY: the three seals close on the heart (slow, then fast) and are gone when it bursts
  const vk = phase === 'VICTORY' ? Math.min(1, victT / VIEW.finaleBurstAt) : 0
  if (vk >= 1) {
    hideRite()
    return
  }
  riteShown = true
  const close = vk * vk * vk
  for (let i = 0; i < sigils.length; i++) {
    const g = sigils[i]
    const set = phase === 'VICTORY' || heartHas(g.el)
    g.lit = set ? Math.min(1, g.lit + dt / 0.3) : 0
    // fire on the hydra's right (sigil +X), frost above, storm on its left: the same order as the rite orbs
    const a = ((20 + 70 * i) * Math.PI) / 180 + close * 2.6
    const R = VIEW.riteR * (1 - close)
    const o = Vector3.rotate(Vector3.create(Math.cos(a) * R, Math.sin(a) * R + 0.07 * Math.sin(wall * 1.7 + i * 2.1), VIEW.riteOut * (1 - 0.6 * close)), base)
    const p = { x: hp.x + o.x, y: hp.y + o.y, z: hp.z + o.z }
    const sc = VIEW.riteSize * k * (1 - 0.65 * close) * (set ? 1 + 0.06 * Math.sin(wall * 6 + i * 2) : 1)
    place(g.root, p, base, sc, sc, sc)
    if (g.darkOn !== !set) {
      g.darkOn = !set
      Transform.getMutable(g.dark).scale = set ? Vector3.Zero() : Vector3.One()
    }
    // the burning icon pops in (overshoot), the halo breathes
    const ic = set ? 0.8 * g.lit * (1 + 0.5 * Math.sin(Math.PI * g.lit)) : 0
    Transform.getMutable(g.icon).scale = Vector3.create(ic, ic, ic)
    const hl = set ? 3.6 * g.lit * (0.9 + 0.1 * Math.sin(wall * 5 + i)) : 0
    Transform.getMutable(g.halo).scale = Vector3.create(hl, hl, hl)
    // the vein: this seal is driven into the heart
    if (set && g.lit > 0) {
      const dx = hp.x - p.x
      const dy = hp.y - p.y
      const dz = hp.z - p.z
      const l = Math.hypot(dx, dy, dz)
      if (l > 0.05) {
        const th = 0.09 * g.lit * (1 + 0.35 * Math.sin(wall * 9 + i * 2))
        place(g.vein, { x: p.x + dx * 0.5, y: p.y + dy * 0.5, z: p.z + dz * 0.5 }, Quaternion.lookRotation(Vector3.create(dx / l, dy / l, dz / l)), th, th, l)
      }
    } else hide(g.vein)
  }
}

function drawBody(dt: number) {
  const phase = world.session.phase
  const c = bodyPose.collapseK
  const ce = c * c * (3 - 2 * c)
  const yaw = bodyPose.yaw
  const yawQ = Quaternion.fromEulerDegrees(0, (yaw * 180) / Math.PI, 0)
  const base = Quaternion.multiply(yawQ, Quaternion.lookRotation(HYDRA.facing))
  const breathe = Math.sin(wall * (phase === 'HEART' ? 2.6 : 1.3)) * VIEW.breatheAmp * (1 - ce) * (bodyPose.agit || 1)
  const sh = rotDir(bodyPose.shift, yaw)
  const bt = Transform.getMutable(bodyEnt)
  bt.position = Vector3.create(bodyPose.x + sh.x, HYDRA.body.y + sh.y, bodyPose.z + sh.z)
  // body GLB faces its local +Z; it leans onto the planted side while stepping / shifting weight; on VICTORY it
  // rolls onto its side a little and sags forward
  let q: Q = Quaternion.multiply(base, Quaternion.fromEulerDegrees(7 * ce + bodyPose.pitch, 0, 13 * ce + bodyPose.roll * (1 - ce)))
  // Phase 30 TITAN STOMP: the same rigid turn pose.ts finalize() gives the necks, about the hinge across the hips.
  // Body-entity space = body-local mirrored in x and z (+Z = facing): hinge at (0, rearPivotY, -rearPivotBack); nose up =
  // a negative turn about X.
  const rearOn = bodyPose.rearDeg !== 0
  const pv = Vector3.create(0, bodyPose.rearPivotY, -bodyPose.rearPivotBack)
  const qS = Quaternion.fromEulerDegrees(-bodyPose.rearDeg, 0, 0)
  const qSi = Quaternion.fromEulerDegrees(bodyPose.rearDeg, 0, 0)
  if (rearOn) {
    const o = Vector3.rotate(Vector3.subtract(pv, Vector3.rotate(pv, qS)), q)
    bt.position = Vector3.create(bt.position.x + o.x, bt.position.y + o.y, bt.position.z + o.z)
    q = Quaternion.multiply(q, qS)
  }
  const fb = fixQ(AXIS_FIX.body)
  if (fb) q = Quaternion.multiply(q, fb)
  bt.rotation = q
  bt.scale = Vector3.create(1 + breathe * 0.6, 1 + breathe, 1)
  if (Math.abs(yaw - colYaw) > 0.002 || Math.abs(bodyPose.x - colX) > 0.01 || Math.abs(bodyPose.z - colZ) > 0.01) {
    colYaw = yaw
    colX = bodyPose.x
    colZ = bodyPose.z
    const ct = Transform.getMutable(colEnt)
    ct.rotation = base
    ct.position = Vector3.create(colX, HYDRA.body.y + VIEW.collider[1] / 2, colZ)
  }

  // legs: yaw about the body centre (a planted foot stays put in the world while the body turns over it), lift on a
  // step; the body's small shifts / bobs are taken out again so the feet stay on the ground
  // (Phase 33: the lift of a rearing body is taken out completely: planted feet stay on the floor)
  const free = bodyPose.rearUp + bodyPose.dipY
  const sy = Math.max(-0.4, Math.min(0.4, bodyPose.shift.y - free)) + free
  for (let i = 0; i < legEnts.length; i++) {
    const lp = bodyPose.legs[i]
    const lt = Transform.getMutable(legEnts[i])
    // (body entity space = body-local mirrored in x and z: the body GLB faces its +Z, the local frame faces -Z)
    let lpos = Vector3.create(bodyPose.shift.x - lp.ox, lp.lift - sy, bodyPose.shift.z - lp.oz)
    let lrot = Quaternion.fromEulerDegrees(0, (lp.phi * 180) / Math.PI, 0)
    if (lp.pitch || lp.yaw) {
      // Phase 33: the rigid leg swings about its shoulder / hip (body space; hydra_build.py LEGS: hip at x 2.5, 2.6 up, 3.0 ahead / 3.3 behind)
      const hip = Vector3.create(i % 2 === 0 ? 2.5 : -2.5, 2.6, i < 2 ? 3.0 : -3.3)
      const qP = Quaternion.multiply(Quaternion.fromEulerDegrees(0, (lp.yaw * 180) / Math.PI, 0), Quaternion.fromEulerDegrees(lp.pitch, 0, 0))
      const o = Vector3.rotate(Vector3.subtract(hip, Vector3.rotate(hip, qP)), lrot)
      lpos = Vector3.create(lpos.x + o.x, lpos.y + o.y, lpos.z + o.z)
      lrot = Quaternion.multiply(lrot, qP)
    }
    if (rearOn && bodyPose.legRide[i] < 0.5) {
      // a planted leg: undo the body's rear / dip so the foot stays on the ground (the hind legs carry the weight)
      const d = Vector3.rotate(Vector3.subtract(lpos, pv), qSi)
      lt.position = Vector3.create(pv.x + d.x, pv.y + d.y, pv.z + d.z)
      lt.rotation = Quaternion.multiply(qSi, lrot)
    } else {
      lt.position = lpos
      lt.rotation = lrot
    }
  }

  // tail chain
  const tp = bodyPose.tailPts
  const tr = bodyPose.tailRadii
  for (let i = 0; i < tailEnts.length && i + 1 < tp.length; i++) {
    const a = tp[i]
    const b = tp[i + 1]
    const dx = b.x - a.x
    const dy = b.y - a.y
    const dz = b.z - a.z
    const l = Math.max(0.02, Math.hypot(dx, dy, dz))
    const r = (tr[i] + tr[i + 1]) * 0.5
    place(tailEnts[i], a, aim({ x: dx / l, y: dy / l, z: dz / l }, { x: 0, y: 1, z: 0 }, fixQ(AXIS_FIX.tail)), r, r, l)
  }

  // overload leak: at danger 2 the seams along the spine pulse with the curse's light (one entity, no per-head cost)
  const leak = (phase === 'FIGHT' && world.session.danger >= 2) || (phase === 'DEFEAT' && world.session.defeatReason === 'overload')
  if (leak) {
    const p = phase === 'DEFEAT' ? 1 : 0.5 + 0.5 * Math.sin(wall * VIEW.spinePulse)
    Transform.getMutable(spineEnt).scale = Vector3.create(0.55 + 0.75 * p * p, 1, 1)
    spineShown = true
  } else if (spineShown) {
    Transform.getMutable(spineEnt).scale = Vector3.Zero()
    spineShown = false
  }

  // heart: only while exposed, rigid on the (slumped) chest; double beat; on victory it swells and bursts
  if (phase === 'HEART') {
    heartK = Math.min(1, heartK + dt / 0.7)
    victT = 0
  } else if (phase === 'VICTORY' && heartK > 0) {
    victT += dt
    heartK = victT < VIEW.finaleBurstAt ? Math.max(heartK, 1) * 1 : Math.max(0, 1 - (victT - VIEW.finaleBurstAt) / VIEW.heartBurstDown)
    // the burst itself (the world's big flash is src/world's): three sprays in the three colours from where the heart was
    if (victT >= VIEW.finaleBurstAt && !burstDone) {
      burstDone = true
      const at = heartW ?? localToWorld(HYDRA.heart)
      for (const el of ELEMENTS) {
        const c = ELEMENT_COLOR[el]
        burst(at, Color3.create(c.r, c.g, c.b), 12, 9, 0.2, 9)
      }
    }
  } else heartK = Math.max(0, heartK - dt / 0.3)
  if (phase !== 'VICTORY') burstDone = false
  const ht = Transform.getMutable(heartEnt)
  if (heartK <= 0.001 || (phase !== 'HEART' && phase !== 'VICTORY')) {
    heartK = phase === 'HEART' || phase === 'VICTORY' ? heartK : 0
    heartW = undefined
    ht.position = HIDE
    ht.scale = Vector3.Zero()
    hideRite()
  } else {
    // Phase 31: the heart shows the count. Every seal makes it bigger and its beat faster (phase integrated, so a
    // change of rate never jumps); a strike makes it convulse; a blow that did nothing only dents it for a moment.
    const cnt = phase === 'VICTORY' ? 3 : heartCount()
    heartPh += dt * 1.5 * (1 + VIEW.heartSealBeat * cnt) * Math.PI * 2
    const ph = heartPh
    const beat = Math.pow(Math.max(0, Math.sin(ph)), 6) * 0.16 + Math.pow(Math.max(0, Math.sin(ph - 1.0)), 6) * 0.09
    const hu = wall - heartHitAt
    const conv = hu >= 0 && hu < 0.9 ? Math.exp(-5 * hu) * Math.sin(hu * 38) * VIEW.heartConvulse : 0
    const du = wall - heartDullAt
    const dull = du >= 0 && du < 0.25 ? -0.07 * Math.sin((Math.PI * du) / 0.25) : 0
    const vk = phase === 'VICTORY' ? Math.min(1, victT / VIEW.finaleBurstAt) : 0
    const swell = (1 + VIEW.heartSealSwell * cnt) * (1 + (VIEW.heartBurstK - 1) * vk * vk) * (1 + conv + dull) * (1 + 0.05 * vk * Math.sin(wall * 47))
    const k = VIEW.heartScale * heartK * (1 + beat) * swell
    // body-entity space: +Z = the body's facing, +Y up -> the heart rides the chest through the sag / pitch / roll
    const ho = Vector3.rotate(Vector3.create(HYDRA.heart.x - HYDRA.body.x, HYDRA.heart.y - HYDRA.body.y, Math.hypot(HYDRA.heart.x - HYDRA.body.x, HYDRA.heart.z - HYDRA.body.z) + VIEW.heartOut * Math.min(1, heartK)), q)
    const hp = { x: bt.position.x + ho.x, y: Math.max(VIEW.heartMinY, bt.position.y + ho.y), z: bt.position.z + ho.z }
    heartW = hp
    ht.position = Vector3.create(hp.x, hp.y, hp.z)
    ht.rotation = Quaternion.multiply(base, Quaternion.fromEulerDegrees(0, Math.sin(wall * 0.9) * 10, 0))
    ht.scale = Vector3.create(k, k, k)
    if (sigils.length > 0 && !riteBroken) {
      try {
        drawRite(dt, hp, base, phase, Math.min(1, heartK))
      } catch (err) {
        riteBroken = true
        console.error('[hydra] heart rite sigils failed, switched off', err)
      }
    }
  }
}

// ---------------------------------------------------------------------------
// frame
// ---------------------------------------------------------------------------
/** Before the sim has created a session the lobby still shows three living heads. */
function standIns(): HeadRecord[] {
  if (lobbyStandIns) return lobbyStandIns
  lobbyStandIns = [1, 2, 3].map((id) => {
    const r = HYDRA.roots[id]
    const geo = { root: { ...r.root }, dir: norm(r.dir), length: NECK.length0 }
    const h: HeadRecord = {
      id, parentId: 0, lineageId: id, element: r.element, generation: 0, state: 'ALIVE', stateSince: 0, hp: 100, maxHp: 100, specialty: 'both',
      root: geo.root, dir: geo.dir, length: geo.length, scale: 1, speed: 1, segCount: 5, segHp: [1, 1, 1, 1, 1], segMax: [1, 1, 1, 1, 1], cutSeg: -1, cutT: 0,
      stump: { x: 0, y: 0, z: 0 }, focusSeg: -1, focusCount: 0, focusUntil: 0, poise: 0, noInterruptUntil: 0, forced: false,
      regenStart: 0, regenEnd: 0, dropPos: { x: 0, y: 0, z: 0 }, essenceId: 0, severedBy: '', sealedBy: '', slowUntil: 0, burnUntil: 0,
      staggerUntil: 0, attackId: 0, targetId: '', nextAttackAt: 0, burnBy: ''
    }
    return h
  })
  return lobbyStandIns
}

function frame(dt: number) {
  wall += dt
  frameNo = (frameNo + 1) % 1024
  waiting = waitingNow
  waitingNow = 0
  const s = world.session
  if (s.id !== lastSession) {
    lastSession = s.id
    releaseAll()
    resetPose()
    heartK = 0
    heartW = undefined
    victT = 0
    specialHeads.clear()
    firstSplitParent = 0
    heartHitAt = -9
    heartDullAt = -9
    heartSeenAt = -1
    burstDone = false
    for (const b of braces) {
      b.t0 = -1
      hide(b.e)
    }
  }
  let heads = Object.values(world.heads)
  if (heads.length === 0 && s.phase === 'LOBBY') heads = standIns().slice()
  const pp = playerPos()
  setLookFallback({ x: pp.x, y: pp.y + 1.3, z: pp.z })
  updatePose(dt, heads)
  if (s.phase === 'HEART' || s.phase === 'VICTORY') {
    if (heartSeenAt < 0) heartSeenAt = wall
  } else heartSeenAt = -1
  const t = now()
  for (const h of heads) {
    const v = views.get(h.id)
    if (!v) continue
    let x = vis.get(h.id)
    if (!x) {
      x = newVis(h)
      vis.set(h.id, x)
    }
    // many heads: an idle neck whose pose was not recomputed this frame keeps the transforms it has (pose.ts HeadView.lazy)
    if (v.lazy && x.head && x.segs.length === v.nSeg) continue
    drawNeck(h, v, x, dt)
    drawHead(h, v, x, t)
    drawStump(h, v, x, t, dt)
    drawWounds(h, v, x, t)
    drawAura(h, v, x, t)
    drawCharge(h, v, x, t)
    if (v.guardK >= 1 && x.guardK >= 0 && x.guardK < 1) braceFlash(h, v, VIEW.guardFlashArrive)
    x.guardK = v.guardK
  }
  drawBraces()
  // aimed-segment hint (src/player writes world.local.aimHeadId / aimSeg)
  const ah = world.local.aimHeadId
  const av = ah ? views.get(ah) : undefined
  const ahd = ah ? world.heads[ah] : undefined
  if (av && ahd && av.active && world.local.aimSeg >= 0 && world.local.aimSeg < ahd.segCount) {
    const rg = segRange(ahd.segCount, world.local.aimSeg)
    const f = neckFrame(av, rg.mid)
    const d = f.r * VIEW.aimHaloK
    place(aimEnt, f.p, aim(f.tan, f.up), d, d, Math.max(d, (rg.to - rg.from) * ahd.length * av.lenK * 1.05))
    aimShown = true
  } else if (aimShown) {
    hide(aimEnt)
    aimShown = false
  }
  // records that vanished (snapshot replaced the head table): give their entities back
  let stale: number[] | undefined
  vis.forEach((_x, id) => {
    if (!views.has(id)) (stale ??= []).push(id)
  })
  if (stale) {
    for (const id of stale) {
      releaseVis(vis.get(id)!)
      vis.delete(id)
    }
  }
  drawBody(dt)

  // a few embers drifting off sealed stumps
  emberTimer -= dt
  if (emberTimer <= 0) {
    emberTimer = 0.5 + Math.random() * 0.5
    const sealed = heads.filter((h) => h.state === 'SEALED')
    if (sealed.length > 0) {
      const v = views.get(sealed[Math.floor(Math.random() * sealed.length)].id)
      // (Phase 28: sealed = petrified, no glow: a mote of grey dust, not an ember)
      if (v) burst(v.stumpPos, Color3.create(0.42, 0.42, 0.45), 1, 0.5, 0.1, 1.5)
    }
  }
}

// ---------------------------------------------------------------------------
// pose provider: exactly what was drawn last frame; rest curve for records the view has not seen yet
// ---------------------------------------------------------------------------
function restSamples(h: HeadRecord): NeckSample[] {
  const tMax = isActive(h) ? 1 : cutTau(h)
  const out: NeckSample[] = []
  for (let i = 0; i <= 8; i++) {
    const tt = (i / 8) * tMax
    out.push({ p: localToWorld(restPoint(h, tt)), r: neckRadius(h.scale, tt), t: tt })
  }
  return out
}
function restAhead(h: HeadRecord, metres: number): V3 {
  const tip = restPoint(h, 1)
  const tan = restTangent(h, 1)
  return localToWorld({ x: tip.x + tan.x * metres, y: tip.y + tan.y * metres, z: tip.z + tan.z * metres })
}
function registerPose() {
  setPoseProvider({
    headPos(id) {
      const v = views.get(id)
      const h = world.heads[id]
      if (v && h) return v.active ? v.headCentre : null
      if (!h || !isActive(h)) return null
      return restAhead(h, VIEW.headCentreFwd * h.scale)
    },
    headRadius(id) {
      const v = views.get(id)
      const h = world.heads[id]
      return NECK.headRadius * VIEW.headRadiusK * (h ? h.scale : 1) * (v && v.active ? Math.max(0.45, v.headK) : 1)
    },
    mouthPos(id) {
      const v = views.get(id)
      const h = world.heads[id]
      if (v && h) return v.active ? v.mouth : null
      if (!h || !isActive(h)) return null
      return restAhead(h, VIEW.mouthFwd * h.scale)
    },
    headForward(id) {
      const v = views.get(id)
      if (v && v.active) return v.fwd
      const h = world.heads[id]
      return dirToWorld(h ? restTangent(h, 1) : HYDRA.facing)
    },
    neckSamples(id) {
      const h = world.heads[id]
      if (!h) return []
      const v = views.get(id)
      return v && v.samples.length > 0 ? v.samples : restSamples(h)
    },
    stumpPos(id) {
      const v = views.get(id)
      const h = world.heads[id]
      if (v && h) return v.stumpPos
      return h ? localToWorld(h.cutSeg >= 0 ? h.stump : restPoint(h, cutTau(h))) : { x: 0, y: 0, z: 0 }
    },
    heartPos() {
      // while it is exposed: exactly where it is drawn on the slumped chest
      return heartW ?? localToWorld(HYDRA.heart)
    }
  })
}

export function initHydraView() {
  FIX_NECK = fixQ(AXIS_FIX.neck)
  FIX_HEAD = fixQ(AXIS_FIX.head)
  FIX_CAP = fixQ(AXIS_FIX.cap)
  buildStatics()
  // warm the pools so the first sever / seal does not hitch on a GLB load
  for (const el of ELEMENTS) {
    for (let i = 0; i < 20; i++) freeSegs[el].push(spawnGlb(MODEL.neck[el]))
    const hd = takeHead(el)
    freeHeads[el].push(hd)
    freeRings[el].push(takeRing(el))
    freeIcons[el].push(takeIcon(el))
    for (let i = 0; i < 3; i++) freeWounds[el].push(spawnGlb(MODEL.wound[el]))
  }
  freeSegs.char.push(spawnGlb(MODEL.neck.char))
  for (let i = 0; i < 4; i++) freeSegs.hard.push(spawnGlb(MODEL.neck.hard))
  freeCaps.flesh.push(spawnGlb(MODEL.capFlesh))
  freeCaps.char.push(spawnGlb(MODEL.capChar))
  // the sleeping hydra of the lobby: three dormant heads, its necks entirely in the dark 'hard' look
  for (const el of ELEMENTS) freeSleep[el].push(spawnGlb(MODEL.headSleep[el]))
  for (let i = 0; i < 20; i++) freeSegs.hard.push(spawnGlb(MODEL.neck.hard))
  for (let i = 0; i < 3; i++) {
    const e = engine.addEntity()
    Transform.create(e, { position: HIDE, scale: Vector3.Zero() })
    MeshRenderer.setSphere(e)
    braces.push({ e, el: '', t0: -1, d: 1 })
  }
  registerPose()

  // one-shot reactions (cosmetic only; everything lasting comes from state)
  onEvent('headHit', (e) => {
    const h = world.heads[e.headId]
    if (!h) return
    // flinch localised to the point of the neck that was struck, away from the attacker
    hitFlinch(h, e.pos, world.players[e.by]?.pos, e.zone, e.seq)
    // a slash landed on a head that is guarding: the brace flash + a few sparks of ITS element = "it shielded"
    const gv = views.get(e.headId)
    if (gv && gv.guardK >= 0) {
      braceFlash(h, gv, VIEW.guardFlashHit)
      const c = ELEMENT_COLOR[h.element]
      burst(e.pos, Color3.create(c.r, c.g, c.b), 8, 6, 0.16, 10)
    }
    // remember which side of that segment was struck (first hit decides): its damage mark is drawn there
    const x = vis.get(e.headId)
    const v = views.get(e.headId)
    if (x && v && v.active && v.pts.length >= 2 && e.zone === 'neck' && e.seg >= 0 && e.seg < h.segCount && x.woundAng[e.seg] === undefined) {
      const f = neckFrame(v, segRange(h.segCount, e.seg).mid)
      const from = world.players[e.by]?.pos
      x.woundAng[e.seg] = sideAngle(f, e.pos) ?? (from ? sideAngle(f, { x: from.x, y: from.y + 1.3, z: from.z }) : undefined)
    }
  })
  // a broken wind-up: hard recoil, then the low droop (pose.ts also reads attack.interruptedAt, so late state agrees)
  onEvent('attackInterrupted', (e) => recoil(e.headId))
  // Phase 28 staging. sessionStart: the awakening (intro) or the quick rise (retry); late joiners never get it.
  onEvent('sessionStart', (e) => startAwakening(e.intro))
  // the first split of a session is the special one: bigger buds, then its two children writhe, snap and roar
  onEvent('splitStart', (e) => {
    if (firstSplitSid === e.sid) return
    firstSplitSid = e.sid
    firstSplitParent = e.headId
  })
  onEvent('splitDone', (e) => {
    if (firstDoneSid === e.sid) return
    firstDoneSid = e.sid
    for (const c of e.children) specialHeads.set(c, -1)
  })
  onEvent('headReady', (e) => specialRoar(e.headId))
  // Phase 31 heart rite: a seal driven in = the heart convulses, the body shudders, the dead necks and the tail thrash
  // once (pose.ts); a blow that did nothing = a small dull dent of the heart only. Lasting looks come from state.
  onEvent('heartStruck', () => {
    heartHitAt = wall
    heartKick(1)
  })
  onEvent('heartResisted', () => {
    heartDullAt = wall
  })

  engine.addSystem(frame, 50_000, 'hydra-view')
}
