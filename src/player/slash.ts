// HYDRA - Agent C: crescent blade-wave projectiles (mine = real, swept hit tests; other players' = harmless copies).
import { engine, Entity, Transform, MeshRenderer, Material, MaterialTransparencyMode } from '@dcl/sdk/ecs'
import { Vector3, Quaternion, Color3, Color4, HIDE, burst, sfx, elementColor3, clamp01, clock, playerChest, camPos, camForward } from '../shared/kit'
import { HYDRA, NECK } from '../shared/config'
import { world, pose, headList, isActive, isPendingStump, submitIntent, newEid, sendCosmetic, onEvent, projectiles, heartHas } from '../shared/state'
import { closestOnSegment, segIndexAt } from '../shared/neckMath'
import type { NeckSample } from '../shared/state'
import type { BladeElement, Element, V3 } from '../shared/types'
import { AWAKEN, CULL, FX, HEARTP, HIT, HITSEG, INTERCEPT, SLASH, SLASH_MISC, SLASH_SEGMENTS, SlashStyle, STANCE, VARIANTS } from './tuning'
import { initHitFx, updateHitFx, resetHitFx, hitFlash, muzzleFx, chainArc, lingerEmbers, focusMark } from './hitfx'
import { VFX, TexName, makePlane, spriteMat, whitened } from './vfxTuning'

// ---------------------------------------------------------------------------
// Phase 29 look (VFX.textured): the crescent is drawn by textured planes under the same root, the boxes stay at
// zero scale. planes[0] = BACK (faces the shooter, local XY), planes[1] = TOP (lies in the travel plane, local XZ),
// planes[2..6] = decor, by element (see vfxTuning.ts "SLASHES"). Flight, hit tests and intents are untouched.
// ---------------------------------------------------------------------------
const DECOR = 5
/** Phase 31: two more planes per slash, shown only on an AWAKENED slash: [2 + DECOR] = a leading crescent in front of the apex, [3 + DECOR] = a star on the apex. */
const AW_PLANES = 2
/** Decor piece: texture, 1 = the blade's hot tone / 0 = its body colour, alpha. */
type DecorLook = [TexName, 0 | 1, number]
const LOOK: Record<BladeElement, { main: TexName; decor: DecorLook[] }> = {
  // hot core lens, centre speed line, two tip lines, (unused)
  none: { main: 'crescent', decor: [['glow', 1, 0.95], ['streak', 0, 0.7], ['streak', 0, 0.6], ['streak', 0, 0.6], ['glow', 0, 0.3]] },
  // hot core, two licks standing on the arc, two licks streaming back
  fire: { main: 'crescent', decor: [['glow', 1, 0.9], ['flame', 1, 0.85], ['flame', 0, 0.9], ['flame', 0, 0.85], ['flame', 1, 0.7]] },
  // hot core, two after-images, hair line, crystal glint on the apex
  ice: { main: 'crescent', decor: [['glow', 1, 0.95], ['crescent', 0, 0.5], ['crescent', 0, 0.26], ['streak', 0, 0.7], ['frost', 1, 0.85]] },
  // hot glow, two branches, a bolt streaming back, a star on one end
  lightning: { main: 'arc', decor: [['glow', 1, 0.8], ['arc', 1, 0.95], ['arc', 0, 0.9], ['arc', 0, 0.7], ['spark', 1, 1]] }
}
const Q_ID = Quaternion.Identity()
/** Plane laid into the travel plane: texture up = +Z (forwards) / = -Z (streams back). */
const Q_FWD = Quaternion.fromEulerDegrees(90, 0, 0)
const Q_AFT = Quaternion.fromEulerDegrees(-90, 0, 0)

function put(e: Entity, x: number, y: number, z: number, q: Quaternion, sx: number, sy: number) {
  const t = Transform.getMutable(e)
  t.position = Vector3.create(x, y, z)
  t.rotation = q
  t.scale = Vector3.create(sx, sy, 1)
}
function off(e: Entity) {
  Transform.getMutable(e).scale = Vector3.Zero()
}
const flip = () => (Math.random() < 0.5 ? -1 : 1)

/** Places the planes (root-local). Called on spawn and on every flicker; transforms only. */
function layoutTextured(s: Slash) {
  layoutBase(s)
  layoutAwakened(s)
}

/**
 * Phase 31: the extra pieces of an awakened slash. Both sit at / in FRONT of the apex (local +Z = away from the
 * shooter and from the third-person camera), never behind it.
 */
function layoutAwakened(s: Slash) {
  const p = s.planes
  if (p.length < 2 + DECOR + AW_PLANES) return
  const lead = p[2 + DECOR]
  const star = p[3 + DECOR]
  if (!s.aw) {
    off(lead)
    off(star)
    return
  }
  const st = s.style
  const W = st.width
  const ls = AWAKEN.leadSize
  if (s.el === 'lightning') put(lead, 0, 0, AWAKEN.leadAhead, Quaternion.fromEulerDegrees(0, 0, 90 + (Math.random() - 0.5) * 30), 0.5 * ls * flip(), W * 1.2 * ls * flip())
  else {
    const Hp = ((st.bow + st.height * VFX.slash.backThick) / 0.6) * ls
    put(lead, 0, -0.3 * Hp, AWAKEN.leadAhead, Q_ID, W * 1.04 * ls, Hp)
  }
  // the root is scaled (wide x big, big, depth): keep the star round
  const d = Math.max(AWAKEN.starMin, Math.min(AWAKEN.starMax, W * AWAKEN.star)) / Math.max(0.2, s.big)
  put(star, 0, 0, 0.06, Q_ID, d / Math.max(0.2, s.wide), d)
}

function layoutBase(s: Slash) {
  const st = s.style
  const p = s.planes
  const W = st.width
  const A = st.halfAngleDeg * DEG
  const R = W / 2 / Math.sin(A)
  const depth = R * (1 - Math.cos(A))
  // the crescent spans v 0.2 (tips) .. 0.8 (apex) of its texture: plane size so that tips hang `bow` / `depth` behind
  const Hp = (st.bow + st.height * VFX.slash.backThick) / 0.6
  const Dp = (depth + st.thickness) / 0.6
  const rnd = Math.random
  if (s.el === 'lightning') {
    // the bolt strip runs along the plane's Y: turned 90 deg it lies across the travel direction
    const tilt = (rnd() - 0.5) * 30
    put(p[0], 0, (rnd() - 0.5) * 0.16, 0, Quaternion.fromEulerDegrees(0, 0, 90 + tilt), 0.55 * (0.7 + rnd() * 0.6) * flip(), W * 1.2 * flip())
    put(p[1], 0, 0, -0.1, Quaternion.multiply(Q_FWD, Quaternion.fromEulerDegrees(0, 0, 90 + tilt)), 0.5 * flip(), W * 1.1 * flip())
    put(p[2], 0, 0, -0.1, Q_ID, W * 0.45, 0.4)
    for (let k = 0; k < 2; k++) {
      // branches: short bolts at any angle from somewhere on the main one; now and then one is missing
      if (rnd() < 0.25) off(p[3 + k])
      else put(p[3 + k], (rnd() - 0.5) * W * 0.7, (rnd() - 0.5) * 0.3, -0.05, Quaternion.fromEulerDegrees(0, 0, rnd() * 360), 0.3 * flip(), W * (0.35 + rnd() * 0.3))
    }
    const L = st.trailLength * (1 + rnd())
    put(p[5], (rnd() - 0.5) * W * 0.5, 0, -L / 2, Q_AFT, 0.28 * flip(), L)
    const sz = 0.35 + rnd() * 0.35
    put(p[6], (W / 2) * flip(), 0, 0, Q_ID, sz, sz)
    return
  }
  const fire = s.el === 'fire'
  // fire: the wall of flame breathes
  const hy = fire ? 0.9 + rnd() * 0.3 : 1
  put(p[0], 0, -0.3 * Hp * hy, 0, fire ? Quaternion.fromEulerDegrees(0, 0, (rnd() - 0.5) * 6) : Q_ID, W * 1.04, Hp * hy)
  put(p[1], 0, 0, -0.3 * Dp, Q_FWD, W * 1.04, Dp)
  // hot core: a lens lying on the apex, a little towards the shooter
  put(p[2], 0, -st.height * 0.1, -0.12, Q_ID, W * VFX.slash.coreWide, st.height * VFX.slash.coreHigh * (fire ? 1.1 : 1))
  if (fire) {
    for (let k = 0; k < 2; k++) {
      // licks standing on the arc (seen from behind): root on the crescent line at x, tip up
      const x = (rnd() - 0.5) * W * 0.75
      const u = (2 * x) / W
      const L = Hp * (0.45 + rnd() * 0.5)
      put(p[3 + k], x, -0.6 * Hp * u * u + L * 0.42, -0.15 - rnd() * 0.35, Quaternion.fromEulerDegrees(0, 0, (rnd() - 0.5) * 36 - u * 20), L * 0.55 * flip(), L)
    }
    for (let k = 0; k < 2; k++) {
      // licks streaming back behind the arc
      const x = (rnd() - 0.5) * W * 0.8
      const u = (2 * x) / W
      const L = st.trailLength * (0.6 + rnd() * 0.7)
      put(p[5 + k], x, (rnd() - 0.5) * st.height, -0.6 * Dp * u * u - L * 0.45, Q_AFT, st.trailWidth * 1.7 * flip(), L)
    }
    return
  }
  if (s.el === 'ice') {
    // after-images: the same crescent, smaller and fainter, following behind
    const gap = st.trailLength / 3.6
    put(p[3], 0, -0.3 * Hp * 0.84, -0.55 * gap, Q_ID, W * 0.86, Hp * 0.84)
    put(p[4], 0, -0.3 * Hp * 0.66, -1.2 * gap, Q_ID, W * 0.68, Hp * 0.66)
    put(p[5], 0, 0, -st.trailLength / 2, Q_AFT, 0.11, st.trailLength)
    put(p[6], 0, 0, -0.06, Q_ID, Hp * 1.25, Hp * 1.25)
    return
  }
  // plain: three soft speed lines (apex, tips)
  put(p[3], 0, 0, -st.trailLength / 2 - 0.05, Q_AFT, st.trailWidth * 5, st.trailLength)
  const L = st.trailLength * 0.7
  put(p[4], -W * 0.46, -st.bow * 0.6, -depth * 0.6 - L / 2, Q_AFT, 0.14, L)
  put(p[5], W * 0.46, -st.bow * 0.6, -depth * 0.6 - L / 2, Q_AFT, 0.14, L)
  off(p[6])
}

function paintTextured(s: Slash) {
  const c = whitened(elementColor3(s.el), s.el === 'lightning' ? 0.3 : s.style.whiten * 0.6)
  const hot = HOT[s.el] ?? HOT.none
  const look = LOOK[s.el] ?? LOOK.none
  spriteMat(s.planes[0], look.main, c, VFX.slash.backAlpha)
  spriteMat(s.planes[1], look.main, c, VFX.slash.topAlpha)
  for (let i = 0; i < DECOR; i++) {
    const d = look.decor[i]
    spriteMat(s.planes[2 + i], d[0], d[1] === 1 ? hot : c, d[2])
  }
  if (s.planes.length >= 2 + DECOR + AW_PLANES) {
    // awakened pieces (hidden by their zero scale on a normal slash)
    spriteMat(s.planes[2 + DECOR], look.main, hot, AWAKEN.leadAlpha)
    spriteMat(s.planes[3 + DECOR], 'spark', whitened(hot, 0.4), 1)
  }
}

const TRAILS = 3
const DEG = Math.PI / 180
/** Hot tone of every second crescent piece (the body pieces carry the element colour): two tones, never one white slab. */
const HOT: Record<BladeElement, Color3> = {
  none: Color3.create(1, 1, 1),
  fire: Color3.create(1, 0.78, 0.25),
  ice: Color3.create(0.9, 0.98, 1),
  lightning: Color3.create(0.94, 0.86, 1)
}

type Slash = {
  root: Entity
  segs: Entity[]
  trails: Entity[]
  /** Textured look: [back, top, decor x5]; empty when VFX.textured is off. */
  planes: Entity[]
  /** Element the materials are currently set up for ('' = never). */
  matEl: BladeElement | ''
  active: boolean
  harmless: boolean
  el: BladeElement
  style: SlashStyle
  pos: V3
  dir: V3
  rot: Quaternion
  travelled: number
  age: number
  hitIds: number[]
  hits: number
  /** Unique per slash of mine (the host applies one slash to one head once). */
  slashId: number
  flickT: number
  emberT: number
  /** > 0: the wave hit something, stands still and its pieces fly apart for this many more seconds. */
  breaking: number
  /** Piece velocities while breaking (crescent-local, m/s). */
  segVel: V3[]
  /** Tip-to-tip width factor from the stance variant (a thrust throws a narrow dart). Visual only. */
  wide: number
  /** Phase 31: this is an AWAKENED slash (bigger, brighter; mine: every hit intent carries aw) and its size factor (1 = normal). */
  aw: boolean
  big: number
  awT: number
}

/** 'hard' = trunk of a SPLIT / SEALED head or the part of a neck below NECK.segFrom: cannot be damaged. `t` = neck fraction of a neck / hard sample, `idx` = its place in `targets`. */
type Target = { c: V3; r: number; kind: 'stump' | 'neck' | 'head' | 'heart' | 'hard'; headId: number; t: number; idx: number }
/** Phase 31 INTERCEPT: my own copy of state.projectiles.list() for this frame (the provider's array is never kept). */
type Flying = { attackId: number; idx: number; element: Element; x: number; y: number; z: number; r: number }

const localPool: Slash[] = []
const remotePool: Slash[] = []
let localNext = 0
let remoteNext = 0
let rollSign = 1
const targets: Target[] = []
const targetPool: Target[] = []
/** Phase 31b: this frame's lines of interest (crosshair ray + flying slashes) and per-record scratch (index = place in headList()). */
const rays: number[] = []
const NO_SAMPLES: NeckSample[] = []
/** 0 = adds nothing, 1 = living neck + head, 2 = dead trunk (hard). */
const cKind: number[] = []
const cSamples: NeckSample[][] = []
const cHead: (V3 | null)[] = []
const cHeadR: number[] = []
/** kit.clock() of the frame `targets` was built for (-1 = never / dirty). */
let targetsAt = -1
// starts at a random base: after a reload + re-join of the same battle the ids of the new run must not repeat the old ones
// (the host remembers player | slashId | head and would drop the hits)
let slashSeq = Math.floor(Math.random() * 1e6) * 1000
/** What the crosshair ray touched first on its last test (index.ts copies it into world.local.aimHeadId / aimSeg). `heart` = it is on the exposed heart. */
export const aimInfo = { headId: 0, seg: -1, heart: false }
const flying: Flying[] = []
/** Projectiles I already cut in this session (attackId * 64 + idx): one cut per projectile. */
let cutDone: Record<number, true> = {}
let cutSid = -1
/** Wall clock of my last strike on the heart that I KNEW would do nothing (the dull clank was played then). */
let heartDullAt = -10
/** My last connecting hit (wall clock + world point): lightning chain arcs start here. */
let lastHitAt = -10
let lastHitPos: V3 = { x: 0, y: 0, z: 0 }

export function glow(e: Entity, c: Color3, intensity: number, alpha = 1, whiten = 0) {
  const r = c.r + (1 - c.r) * whiten
  const g = c.g + (1 - c.g) * whiten
  const b = c.b + (1 - c.b) * whiten
  Material.setPbrMaterial(e, {
    albedoColor: Color4.create(r, g, b, alpha),
    emissiveColor: Color3.create(r, g, b),
    emissiveIntensity: Math.min(intensity, alpha < 1 ? 0.9 : 2.2), // translucent + strong emissive renders white in the Explorer
    roughness: 1,
    metallic: 0,
    specularIntensity: 0,
    castShadows: false,
    transparencyMode: alpha < 1 ? MaterialTransparencyMode.MTM_ALPHA_BLEND : MaterialTransparencyMode.MTM_OPAQUE
  })
}

function makeSlash(): Slash {
  const root = engine.addEntity()
  Transform.create(root, { position: HIDE, scale: Vector3.Zero() })
  const segs: Entity[] = []
  const trails: Entity[] = []
  const planes: Entity[] = []
  if (VFX.textured) {
    for (let i = 0; i < 2 + DECOR + AW_PLANES; i++) planes.push(makePlane(root))
  } else {
    for (let i = 0; i < SLASH_SEGMENTS; i++) {
      const e = engine.addEntity()
      Transform.create(e, { parent: root, scale: Vector3.Zero() })
      MeshRenderer.setBox(e)
      segs.push(e)
    }
    for (let i = 0; i < TRAILS; i++) {
      const e = engine.addEntity()
      Transform.create(e, { parent: root, scale: Vector3.Zero() })
      MeshRenderer.setBox(e)
      trails.push(e)
    }
  }
  return {
    root, segs, trails, planes, matEl: '', active: false, harmless: false, el: 'none', style: SLASH.none,
    pos: { x: 0, y: 0, z: 0 }, dir: { x: 0, y: 0, z: 1 }, rot: Quaternion.Identity(),
    travelled: 0, age: 0, hitIds: [], hits: 0, slashId: 0, flickT: 0, emberT: 0, breaking: 0,
    segVel: Array.from({ length: SLASH_SEGMENTS }, () => ({ x: 0, y: 0, z: 0 })), wide: 1, aw: false, big: 1, awT: 0
  }
}

export function initSlashes() {
  for (let i = 0; i < SLASH_MISC.poolLocal; i++) localPool.push(makeSlash())
  for (let i = 0; i < SLASH_MISC.poolRemote; i++) remotePool.push(makeSlash())
  initHitFx()

  // lightning: the host says which other heads my hit chained to -> jagged arc from my hit point to each
  onEvent('headHit', (e) => {
    if (!e.chained || e.by !== world.local.id) return
    if (clock() - lastHitAt > FX.arcWindow) return
    const to = pose.headPos(e.headId) ?? e.pos
    const dx = to.x - lastHitPos.x
    const dy = to.y - lastHitPos.y
    const dz = to.z - lastHitPos.z
    const l = Math.hypot(dx, dy, dz)
    if (l < 0.3) return
    chainArc(lastHitPos, to)
    hitFlash(to, { x: dx / l, y: dy / l, z: dz / l }, 'lightning', 0.6)
  })
  // focus fire: every further hit of mine on the same segment rings higher
  onEvent('headHit', (e) => {
    if (e.chained || e.by !== world.local.id) return
    const f = Math.min(3, e.focus ?? 0)
    if (!(f > 0)) return
    const hs = HIT[e.element] ?? HIT.none
    // Phase 31b: a focus hit is not a normal hit: the extra ring climbs in pitch AND volume with the level, the
    // third level adds a hard click (the mark closes tighter and brighter per level: hitfx.focusMark)
    sfx(FX.confirmSound, undefined, Math.min(1, HITSEG.focusVolume + HITSEG.focusVolumeStep * (f - 1)), hs.confirmPitch * (1 + HITSEG.focusPitchStep * f))
    if (f >= 3 && HITSEG.focusLockVolume > 0) sfx(HITSEG.focusLockSound, undefined, HITSEG.focusLockVolume, HITSEG.focusLockPitch)
    focusMark(clock() - lastHitAt < 0.5 ? lastHitPos : e.pos, f)
  })
  // Phase 31 AWAKENING: the host confirms that my empowered slash landed -> the heavy hit, on top of the normal one
  onEvent('headHit', (e) => {
    if (!e.awakened || e.chained || e.by !== world.local.id) return
    try {
      const at = clock() - lastHitAt < 0.5 ? lastHitPos : e.pos
      hitFlash(at, unitTo(playerChest(), at), e.element, AWAKEN.hitFactor)
      burst(at, HOT[e.element] ?? HOT.none, AWAKEN.hitSparks, 10, 0.2, 12)
      sfx(FX.heavySound, undefined, AWAKEN.hitVolume, AWAKEN.hitPitch)
      world.local.hitMarkAt = clock()
    } catch (_e) {
      // feedback only
    }
  })
  // Phase 31 HEART RITE: my strike set a seal = the biggest confirmation in the game (the world's part is world/fx.ts)
  onEvent('heartStruck', (e) => {
    if (e.by !== world.local.id) return
    try {
      const at = e.pos ?? pose.heartPos()
      hitFlash(at, unitTo(playerChest(), at), e.element, HEARTP.struckFactor)
      burst(at, elementColor3(e.element), HEARTP.struckSparks, 11, 0.24, 9)
      burst(at, HOT[e.element] ?? HOT.none, 10, 6, 0.16, -3)
      sfx(HEARTP.struckSound, undefined, HEARTP.struckVolume, HEARTP.struckPitch)
      sfx(FX.confirmSound, undefined, 1, 0.6 + 0.12 * (e.count ?? 1))
      world.local.hitMarkAt = clock()
      world.local.hitMarkKind = 'sever'
    } catch (_e) {
      // feedback only
    }
  })
  // ... and a strike that did nothing: the clank was already played when I could know it (plain blade / seal set);
  // this covers the rest (somebody else set that seal a moment before my slash arrived)
  onEvent('heartResisted', (e) => {
    if (e.by !== world.local.id) return
    if (clock() - heartDullAt < 0.5) return
    heartDullAt = clock()
    try {
      const at = e.pos ?? pose.heartPos()
      burst(at, Color3.create(0.5, 0.5, 0.52), 6, 4, 0.12, 16)
      sfx(HITSEG.dullSound, undefined, HEARTP.dullVolume, HEARTP.dullPitch)
    } catch (_e) {
      // feedback only
    }
  })
  // my hit took the head off: the crosshair marker turns into the big 'sever' one, heavy flash at the cut
  onEvent('headSevered', (e) => {
    if (e.by !== world.local.id) return
    world.local.hitMarkAt = clock()
    world.local.hitMarkKind = 'sever'
    const cut = pose.stumpPos(e.headId) // WORLD, live (the event's own positions may be body-local)
    // the cut line, gush and plates are drawn by world/fx.ts for everybody; mine adds the contact flash on top
    hitFlash(cut, { x: 0, y: -1, z: 0 }, world.players[e.by]?.element ?? 'none', FX.heavyFactor * 1.2)
    sfx(FX.heavySound, undefined, FX.heavyVolume, 0.9)
  })
}

/** Unit vector a -> b (falls back to +Z). */
function unitTo(a: V3, b: V3): V3 {
  const x = b.x - a.x
  const y = b.y - a.y
  const z = b.z - a.z
  const l = Math.hypot(x, y, z)
  return l > 1e-3 ? { x: x / l, y: y / l, z: z / l } : { x: 0, y: 0, z: 1 }
}

/** Places the boxes of the crescent (local space of the root). Called on spawn and on every flicker. */
function layout(s: Slash) {
  if (s.planes.length > 0) {
    layoutTextured(s)
    return
  }
  const st = s.style
  const n = Math.min(st.segments, SLASH_SEGMENTS)
  const A = st.halfAngleDeg * DEG
  const R = st.width / 2 / Math.sin(A)
  const segLen = ((2 * A * R) / n) * 1.35
  for (let i = 0; i < SLASH_SEGMENTS; i++) {
    const t = Transform.getMutable(s.segs[i])
    if (i >= n) {
      t.scale = Vector3.Zero()
      continue
    }
    const u = ((i + 0.5) / n) * 2 - 1
    const a = u * A
    const taper = Math.max(0.14, 1 - Math.pow(Math.abs(u), 1.7))
    const rnd = st.ragged > 0 ? Math.random() : 0.5
    const rnd2 = st.ragged > 0 ? Math.random() : 0.5
    const sgn = i % 2 === 0 ? 1 : -1
    const zig = st.zigzag > 0 ? sgn * st.zigzag * (0.5 + rnd) : 0
    const thick = st.thickness * taper * (1 + (rnd - 0.5) * 2 * st.ragged)
    // ragged flames lick backwards (towards the centre of the arc), never forwards
    const rr = R + zig - (st.zigzag > 0 ? 0 : rnd2 * st.ragged * st.thickness * 0.8)
    // Phase 28: what the SHOOTER sees is the crescent's width x height. A lens (tall apex, thin tips) whose tips
    // hang below the apex reads as a crescent from behind; the storm wave also jumps up and down piece by piece.
    const lens = Math.max(0.16, 1 - Math.pow(Math.abs(u), 1.6))
    const y = -st.bow * u * u + (st.zigzag > 0 ? -sgn * st.zigzag * (0.3 + rnd2 * 0.7) : 0)
    t.position = Vector3.create(rr * Math.sin(a), y, rr * Math.cos(a) - R)
    // box X axis follows the arc tangent and leans along the bow; zig-zag pieces are tilted to read as a broken line
    const tilt = st.zigzag > 0 ? sgn * 28 : 0
    const lean = st.zigzag > 0 ? sgn * 24 : (Math.atan((-4 * st.bow * u) / Math.max(0.1, st.width)) / DEG)
    t.rotation = Quaternion.multiply(Quaternion.fromEulerDegrees(0, a / DEG + tilt, 0), Quaternion.fromEulerDegrees(0, 0, lean))
    t.scale = Vector3.create(segLen * (1 + (rnd2 - 0.5) * st.ragged), Math.max(0.02, st.height * lens * (1 + (rnd - 0.5) * st.ragged)), Math.max(0.03, thick))
  }
  // trails: 0 = centre streak behind the apex, 1/2 = streaks behind the tips
  const tipZ = R * Math.cos(A) - R
  const c = Transform.getMutable(s.trails[0])
  const flick = st.flickerHz > 0 ? 0.7 + Math.random() * 0.6 : 1
  // after-images (translucent, behind the wave). fire: flame tongues streaming back, re-rolled with the flicker and
  // offset up / down so they show past the crescent from behind; frost: hair-thin lines from apex and tips, turned
  // 45 deg (a diamond section: crystalline); plain / storm: one short streak + the two tip lines.
  const lick = st.ragged > 0 && st.zigzag === 0
  const diamond = Quaternion.fromEulerDegrees(0, 0, st.flickerHz > 0 ? 0 : 45)
  const cy = lick ? (Math.random() - 0.5) * st.height : 0
  c.position = Vector3.create(lick ? (Math.random() - 0.5) * st.width * 0.3 : 0, cy, -st.thickness * 0.5 - (st.trailLength * flick) / 2)
  c.rotation = diamond
  c.scale = Vector3.create(st.trailWidth, lick ? st.height * 0.5 : st.trailWidth, st.trailLength * flick)
  for (let k = 0; k < 2; k++) {
    const t = Transform.getMutable(s.trails[1 + k])
    const sx = k === 0 ? -1 : 1
    const L = st.trailLength * 0.7 * (lick ? 0.6 + Math.random() * 0.7 : flick)
    const w = lick ? st.trailWidth * 0.5 : 0.045
    t.position = Vector3.create(((sx * st.width) / 2) * (lick ? 0.45 + Math.random() * 0.3 : 1), lick ? -st.bow * 0.3 + (Math.random() - 0.5) * st.height : -st.bow, tipZ * (lick ? 0.4 : 1) - L / 2)
    t.rotation = diamond
    t.scale = Vector3.create(w, lick ? st.height * 0.4 : w, L)
  }
}

function applyMaterials(s: Slash) {
  if (s.matEl === s.el) return
  s.matEl = s.el
  if (s.planes.length > 0) {
    paintTextured(s)
    return
  }
  const c = elementColor3(s.el)
  const st = s.style
  const hot = HOT[s.el] ?? HOT.none
  for (let i = 0; i < s.segs.length; i++) {
    if (i % 2 === 0) glow(s.segs[i], hot, st.intensity, 1, 0)
    else glow(s.segs[i], c, st.intensity, 1, st.whiten)
  }
  for (const e of s.trails) glow(e, c, 0.9, 0.45, st.whiten * 0.4)
}

/** `variant` = index into VARIANTS[el] (-1 / unknown = the style's own fallback roll). Returns the roll used (deg). */
function spawn(s: Slash, origin: V3, dir: V3, el: BladeElement, harmless: boolean, variant = -1, aw = false): number {
  s.active = true
  targetsAt = -1 // a new line of interest: the target list is rebuilt before this slash is swept (see collectTargets)
  s.aw = aw
  s.big = aw ? Math.max(1, AWAKEN.size) : 1
  s.awT = 0
  s.harmless = harmless
  s.el = el
  s.style = SLASH[el] ?? SLASH.none
  s.pos = { x: origin.x, y: origin.y, z: origin.z }
  s.dir = { x: dir.x, y: dir.y, z: dir.z }
  s.travelled = 0
  s.age = 0
  s.hitIds = []
  s.hits = 0
  s.slashId = harmless ? 0 : ++slashSeq
  s.flickT = 0
  s.emberT = 0
  s.breaking = 0
  const list = VARIANTS[el] ?? VARIANTS.none
  const sv = variant >= 0 && Number.isFinite(variant) ? list[Math.floor(variant) % list.length] : undefined
  let roll: number
  if (sv) {
    // the wave is the continuation of the swing plane of the stance variant
    roll = sv.roll * STANCE.rollSign
    s.wide = sv.widthScale
  } else {
    roll = s.style.rollDeg * (s.style.rollAlternate ? rollSign : 1)
    if (s.style.rollAlternate) rollSign = -rollSign
    s.wide = 1
  }
  const fwd = Vector3.create(dir.x, dir.y, dir.z)
  const look = Math.abs(dir.y) > 0.985 ? Quaternion.lookRotation(fwd, Vector3.Forward()) : Quaternion.lookRotation(fwd)
  s.rot = Quaternion.multiply(look, Quaternion.fromEulerDegrees(0, 0, roll))
  applyMaterials(s)
  layout(s)
  const t = Transform.getMutable(s.root)
  t.position = Vector3.create(origin.x, origin.y, origin.z)
  t.rotation = s.rot
  const g = SLASH_MISC.growFrom
  // awakened: it leaves the muzzle at the NORMAL size and swells as it flies away from the camera (see step)
  t.scale = Vector3.create(g * s.wide, g, g)
  return roll
}

function hide(s: Slash) {
  s.active = false
  s.breaking = 0
  const t = Transform.getMutable(s.root)
  t.position = HIDE
  t.scale = Vector3.Zero()
}

/** Fire MY slash: leaves the muzzle this very frame. `aw` = this is my AWAKENED slash (Phase 31). */
export function fireLocalSlash(origin: V3, dir: V3, el: BladeElement, variant = -1, aw = false) {
  const s = localPool[localNext]
  localNext = (localNext + 1) % localPool.length
  const roll = spawn(s, origin, dir, el, false, variant, aw)
  muzzleFx(origin, dir, el, 1, roll)
  const st = s.style
  sfx(`hydra/slash_${el}`, undefined, st.volume, st.pitch * (aw ? 0.82 : 0.94 + Math.random() * 0.12))
  if (aw) {
    // its own release layer: a pitched-up boom + the absorb chime
    sfx(AWAKEN.sound, undefined, AWAKEN.soundVolume, AWAKEN.soundPitch)
    sfx(AWAKEN.sound2, undefined, AWAKEN.sound2Volume, AWAKEN.sound2Pitch)
  }
  const r3 = (n: number) => Math.round(n * 1000) / 1000
  sendCosmetic('slash', {
    o: { x: r3(origin.x), y: r3(origin.y), z: r3(origin.z) },
    d: { x: r3(dir.x), y: r3(dir.y), z: r3(dir.z) },
    el,
    v: variant,
    ...(aw ? { aw: 1 } : {})
  })
}

/** Harmless copy of somebody else's slash. */
export function fireRemoteSlash(data: any) {
  const o = data?.o
  const d = data?.d
  if (!o || !d || typeof o.x !== 'number' || typeof d.x !== 'number') return
  const l = Math.hypot(d.x, d.y, d.z)
  if (!(l > 1e-4)) return
  const el: BladeElement = data.el === 'fire' || data.el === 'ice' || data.el === 'lightning' ? data.el : 'none'
  const s = remotePool[remoteNext]
  remoteNext = (remoteNext + 1) % remotePool.length
  const aw = AWAKEN.remote && el !== 'none' && (data.aw === 1 || data.aw === true)
  const roll = spawn(s, o, { x: d.x / l, y: d.y / l, z: d.z / l }, el, true, typeof data.v === 'number' ? data.v : -1, aw)
  muzzleFx(o, s.dir, el, 0.7, roll)
  sfx(`hydra/slash_${el}`, o, s.style.volume * SLASH_MISC.remoteVolume, s.style.pitch)
}

export function resetSlashes() {
  for (const s of localPool) if (s.active) hide(s)
  for (const s of remotePool) if (s.active) hide(s)
  resetHitFx()
  lastHitAt = -10
  targetsAt = -1
  aimInfo.headId = 0
  aimInfo.seg = -1
  aimInfo.heart = false
  cutDone = {}
  flying.length = 0
  heartDullAt = -10
}

/** Phase 31 INTERCEPT: copy what can be cut this frame (fail soft: no provider / a throwing provider = nothing). */
function collectFlying() {
  flying.length = 0
  if (world.session.id !== cutSid) {
    // attack ids start again with every battle
    cutSid = world.session.id
    cutDone = {}
  }
  if (!INTERCEPT.on || world.session.phase !== 'FIGHT') return
  try {
    const list = projectiles.list()
    if (!list) return
    for (const p of list) {
      if (!p || !p.pos || typeof p.pos.x !== 'number') continue
      if (cutDone[p.attackId * 64 + p.idx]) continue
      flying.push({ attackId: p.attackId, idx: p.idx, element: p.element, x: p.pos.x, y: p.pos.y, z: p.pos.z, r: p.radius > 0 ? p.radius : 1 })
    }
  } catch (_e) {
    flying.length = 0
  }
}

/** One swept step of MY slash against the flying projectiles. Cutting never stops the slash. */
function interceptStep(s: Slash, p0: V3, p1: V3) {
  for (let i = flying.length - 1; i >= 0; i--) {
    const pr = flying[i]
    const c = { x: pr.x, y: pr.y, z: pr.z }
    if (closestOnSegment(c, p0, p1).dist > s.style.hitRadius + pr.r + INTERCEPT.pad) continue
    flying.splice(i, 1)
    cutDone[pr.attackId * 64 + pr.idx] = true
    // sharp local confirmation first; the world's sliced burst is drawn by src/attacks (cutLocal / the event)
    try {
      // a bomb is often cut a few metres from my own camera: the flash is sized by the distance (never a screen-filling glow)
      const cam = playerChest()
      const near = clamp01(Math.hypot(c.x - cam.x, c.y - cam.y, c.z - cam.z) / INTERCEPT.flashFullAt)
      hitFlash(c, s.dir, pr.element, (INTERCEPT.flash * Math.max(INTERCEPT.flashNear, near)) / Math.max(0.3, (HIT[pr.element] ?? HIT.none).size))
      burst(c, HOT[pr.element] ?? HOT.none, INTERCEPT.sparks, 8, 0.14, 12)
      sfx(INTERCEPT.sound, undefined, INTERCEPT.volume, INTERCEPT.pitch * (0.96 + Math.random() * 0.08))
      if (INTERCEPT.sound2Volume > 0) sfx(INTERCEPT.sound2, undefined, INTERCEPT.sound2Volume, INTERCEPT.sound2Pitch)
      world.local.hitMarkAt = clock()
      world.local.hitMarkKind = 'neck'
    } catch (_e) {
      // feedback only
    }
    try {
      projectiles.cutLocal(pr.attackId, pr.idx)
    } catch (_e) {
      // the host's answer (AttackRecord.cut) still removes it
    }
    submitIntent({ t: 'intercept', eid: newEid(), attackId: pr.attackId, idx: pr.idx, pos: c })
  }
}

/** Everything a slash / the crosshair ray can touch right now. Built at most once per frame. */
function collectTargets() {
  const stamp = clock()
  if (targetsAt === stamp) return
  targetsAt = stamp
  targets.length = 0
  collectFlying()
  const ph = world.session.phase
  if (ph !== 'FIGHT' && ph !== 'HEART') return
  // Phase 31b (48 living heads, ~100 records): ONE pass decides per record whether it can matter this frame. A neck /
  // trunk whose bounding sphere is not near the crosshair ray or the remaining path of a flying slash adds nothing.
  // Everything is linear in the number of records; Target objects and the per-record scratch arrays are reused.
  rays.length = 0
  addRay(camPos(), camForward(), CULL.rayLength)
  for (const s of localPool) if (s.active && s.breaking <= 0) addRay(s.pos, s.dir, Math.max(0, s.style.range - s.travelled) + 1)
  for (const s of remotePool) if (s.active && s.breaking <= 0) addRay(s.pos, s.dir, Math.max(0, s.style.range - s.travelled) + 1)
  // order = priority inside one sweep step: stumps, necks, heads, heart, and last the hard parts
  const heads = headList()
  const count = heads.length
  const hardBelow = NECK.segFrom - HITSEG.hardMargin
  // Phase 31: the dead trunks stop nothing in the HEART phase
  const trunks = !(ph === 'HEART' && HEARTP.ignoreTrunks)
  const pad = CULL.pad
  for (let i = 0; i < count; i++) {
    const h = heads[i]
    cKind[i] = 0
    if (isPendingStump(h)) {
      const p = pose.stumpPos(h.id)
      const r = SLASH_MISC.stumpRadius * h.scale
      if (p && nearRays(p.x, p.y, p.z, r + pad)) addTarget(p, r, 'stump', h.id, 0)
      continue
    }
    const act = isActive(h)
    if (!act && !(trunks && (h.state === 'SPLIT' || h.state === 'SEALED'))) continue
    const sm = pose.neckSamples(h.id)
    const hp = act ? pose.headPos(h.id) : null
    const n = sm ? sm.length : 0
    if (n === 0 && !hp) continue
    // bounding sphere: centre between the two ends, radius = the farthest sample / the head sphere
    const a = n > 0 ? sm[0].p : (hp as V3)
    const b = hp ?? sm[n - 1].p
    const cx = (a.x + b.x) * 0.5
    const cy = (a.y + b.y) * 0.5
    const cz = (a.z + b.z) * 0.5
    let d2 = 0
    let rMax = 0
    for (let k = 0; k < n; k++) {
      const q = sm[k]
      const dx = q.p.x - cx
      const dy = q.p.y - cy
      const dz = q.p.z - cz
      const dd = dx * dx + dy * dy + dz * dz
      if (dd > d2) d2 = dd
      if (q.r > rMax) rMax = q.r
    }
    let hr = 0
    if (hp) {
      hr = pose.headRadius(h.id)
      const dx = hp.x - cx
      const dy = hp.y - cy
      const dz = hp.z - cz
      const dd = dx * dx + dy * dy + dz * dz
      if (dd > d2) d2 = dd
      if (hr > rMax) rMax = hr
    }
    if (!nearRays(cx, cy, cz, Math.sqrt(d2) + rMax + pad)) continue
    cKind[i] = act ? 1 : 2
    cSamples[i] = sm
    cHead[i] = hp
    cHeadR[i] = hr
  }
  for (let i = 0; i < count; i++) {
    if (cKind[i] !== 1) continue
    // one head's attackable samples stay next to each other (sweep / refineT rely on it)
    const id = heads[i].id
    const sm = cSamples[i]
    for (let k = 0; k < sm.length; k++) {
      const q = sm[k]
      if (!(q.t < hardBelow)) addTarget(q.p, q.r, 'neck', id, q.t ?? 0.5)
    }
  }
  for (let i = 0; i < count; i++) {
    if (cKind[i] !== 1) continue
    const p = cHead[i]
    if (p) addTarget(p, cHeadR[i], 'head', heads[i].id, 1)
  }
  // Phase 31: the finale is not an aim test: a bigger heart
  if (ph === 'HEART') addTarget(pose.heartPos(), HYDRA.heartRadius * HEARTP.radiusScale, 'heart', 0, 0)
  for (let i = 0; i < count; i++) {
    const kind = cKind[i]
    if (kind === 0) continue
    const id = heads[i].id
    const sm = cSamples[i]
    for (let k = 0; k < sm.length; k++) {
      const q = sm[k]
      if (kind === 2) addTarget(q.p, q.r, 'hard', id, q.t ?? 0)
      else if (q.t < hardBelow) addTarget(q.p, q.r, 'hard', id, q.t)
    }
    // the provider's arrays are only borrowed for this frame
    cSamples[i] = NO_SAMPLES
    cHead[i] = null
  }
}

/** Reused Target objects (the list is rebuilt every frame; nothing is allocated once the pool is warm). */
function addTarget(c: V3, r: number, kind: Target['kind'], headId: number, t: number) {
  const i = targets.length
  let tg = targetPool[i]
  if (!tg) tg = targetPool[i] = { c, r, kind, headId, t, idx: i }
  else {
    tg.c = c
    tg.r = r
    tg.kind = kind
    tg.headId = headId
    tg.t = t
    tg.idx = i
  }
  targets.push(tg)
}

/** One line that can touch something this frame (7 numbers: origin, unit direction, length). */
function addRay(o: V3, d: V3, len: number) {
  rays.push(o.x, o.y, o.z, d.x, d.y, d.z, len)
}

/** Is the sphere (x, y, z, r) touched by any of this frame's lines? CULL.on false = everything counts (the old behaviour). */
function nearRays(x: number, y: number, z: number, r: number): boolean {
  if (!CULL.on) return true
  const r2 = r * r
  for (let i = 0; i < rays.length; i += 7) {
    const px = x - rays[i]
    const py = y - rays[i + 1]
    const pz = z - rays[i + 2]
    let t = px * rays[i + 3] + py * rays[i + 4] + pz * rays[i + 5]
    if (t < 0) t = 0
    else if (t > rays[i + 6]) t = rays[i + 6]
    const qx = px - rays[i + 3] * t
    const qy = py - rays[i + 4] * t
    const qz = pz - rays[i + 5] * t
    if (qx * qx + qy * qy + qz * qz <= r2) return true
  }
  return false
}

/** Harness / debug only. */
export const slashDebug = { targets: () => targets.length, rays: () => rays.length / 7 }

/** Neck fraction of point `p` near sample `tg`: projected onto the pieces of the neck line to its neighbours. */
function refineT(tg: Target, p: V3): number {
  let bestT = tg.t
  let bestD = Infinity
  for (let k = -1; k <= 1; k += 2) {
    const o = targets[tg.idx + k]
    if (!o || o.headId !== tg.headId || o.kind !== 'neck') continue
    const c = closestOnSegment(p, tg.c, o.c)
    if (c.dist < bestD) {
      bestD = c.dist
      bestT = tg.t + (o.t - tg.t) * c.t
    }
  }
  return bestT
}

function segOf(headId: number, t: number): number {
  const h = world.heads[headId]
  const n = h?.segCount ?? 0
  return n > 0 ? segIndexAt(n, t) : 0
}

/**
 * Crosshair ray against the hydra: distance along the ray of the first thing it touches (closest approach point),
 * or -1. Used to converge the slash on what the player is actually looking at (third-person parallax).
 * Also fills `aimInfo` with the living head / neck segment under the crosshair.
 */
export function rayHitDistance(o: V3, f: V3, tMin: number, inflate: number): number {
  collectTargets()
  let best = -1
  let bestTg: Target | undefined
  for (const tg of targets) {
    const ox = tg.c.x - o.x
    const oy = tg.c.y - o.y
    const oz = tg.c.z - o.z
    const tca = ox * f.x + oy * f.y + oz * f.z
    if (tca < tMin) continue
    const d2 = ox * ox + oy * oy + oz * oz - tca * tca
    const r = tg.kind === 'hard' ? tg.r * HITSEG.hardRadius : tg.r + inflate
    if (d2 > r * r) continue
    if (best < 0 || tca < best) {
      best = tca
      bestTg = tg
    }
  }
  // a projectile in the air under the crosshair: the slash converges on it (nearer than everything else only)
  for (const pr of flying) {
    const ox = pr.x - o.x
    const oy = pr.y - o.y
    const oz = pr.z - o.z
    const tca = ox * f.x + oy * f.y + oz * f.z
    if (tca < tMin) continue
    const r = pr.r + INTERCEPT.aimInflate
    if (ox * ox + oy * oy + oz * oz - tca * tca > r * r) continue
    if (best < 0 || tca < best) {
      best = tca
      bestTg = undefined
    }
  }
  aimInfo.headId = 0
  aimInfo.seg = -1
  aimInfo.heart = bestTg !== undefined && bestTg.kind === 'heart'
  if (bestTg && bestTg.kind === 'head') {
    // a head hit wears the top segment
    aimInfo.headId = bestTg.headId
    aimInfo.seg = (world.heads[bestTg.headId]?.segCount ?? 0) - 1
  } else if (bestTg && bestTg.kind === 'neck') {
    // of this neck's samples: the one the ray passes closest to
    let near = bestTg
    let nearD = Infinity
    let nearTca = best
    for (const tg of targets) {
      if (tg.kind !== 'neck' || tg.headId !== bestTg.headId) continue
      const ox = tg.c.x - o.x
      const oy = tg.c.y - o.y
      const oz = tg.c.z - o.z
      const tca = ox * f.x + oy * f.y + oz * f.z
      if (tca < tMin) continue
      const d = Math.sqrt(Math.max(0, ox * ox + oy * oy + oz * oz - tca * tca)) - tg.r
      if (d < nearD) {
        nearD = d
        near = tg
        nearTca = tca
      }
    }
    aimInfo.headId = near.headId
    aimInfo.seg = segOf(near.headId, refineT(near, { x: o.x + f.x * nearTca, y: o.y + f.y * nearTca, z: o.z + f.z * nearTca }))
  }
  return best
}

/** The wave stops dead where it is and breaks into its pieces. */
function shatter(s: Slash) {
  s.breaking = SLASH_MISC.breakSeconds
  Transform.getMutable(s.root).position = Vector3.create(s.pos.x, s.pos.y, s.pos.z)
  if (s.planes.length > 0) {
    // textured: only the two crescents stay; they stretch and thin away in step()
    for (let i = 2; i < s.planes.length; i++) off(s.planes[i])
    return
  }
  for (const e of s.trails) Transform.getMutable(e).scale = Vector3.Zero()
  const n = Math.min(s.style.segments, SLASH_SEGMENTS)
  for (let i = 0; i < n; i++) {
    const u = ((i + 0.5) / n) * 2 - 1
    const v = s.segVel[i]
    v.x = u * SLASH_MISC.breakSide + (Math.random() - 0.5) * SLASH_MISC.breakSide * 0.6
    v.y = (Math.random() - 0.5) * 2 * SLASH_MISC.breakUp
    v.z = -SLASH_MISC.breakBack * (0.3 + Math.random())
    // every piece is knocked out of line at once: the crescent reads as broken on the very first frame
    Transform.getMutable(s.segs[i]).rotation = Quaternion.fromEulerDegrees(Math.random() * 90 - 45, Math.random() * 180, Math.random() * 90 - 45)
  }
}

/** The wave hit something that cannot be damaged: grey sparks, a clank, nothing sent. */
function clank(s: Slash, at: V3) {
  hitFlash(at, s.dir, 'none', s.harmless ? FX.remoteFactor * 0.7 : 0.45)
  if (s.harmless) return
  burst(at, Color3.create(0.5, 0.5, 0.52), 5, 4, 0.1, 16)
  sfx(HITSEG.dullSound, undefined, HITSEG.dullVolume, 0.92 + Math.random() * 0.16)
}

/** `near` = the point of the wave's path closest to the target (decides which neck segment was struck). */
function impact(s: Slash, tg: Target, at: V3, near: V3) {
  if (tg.kind === 'hard') {
    clank(s, at)
    return
  }
  if (s.harmless) {
    // somebody else's slash: E draws the real hit sparks from the event, this is only the wave ending
    hitFlash(at, s.dir, s.el, FX.remoteFactor)
    return
  }
  if (tg.kind === 'heart' && (s.el === 'none' || heartHas(s.el))) {
    // Phase 31 HEART RITE: I can know that this strike does nothing (plain blade / my element's seal is set): a dull
    // clank at once, no hit confirmation. The intent still goes out: the host answers with heartResisted (HUD line).
    heartDullAt = clock()
    hitFlash(at, s.dir, 'none', 0.6)
    burst(at, Color3.create(0.5, 0.5, 0.52), 6, 4, 0.12, 16)
    sfx(HITSEG.dullSound, undefined, HEARTP.dullVolume, HEARTP.dullPitch)
    submitIntent({ t: 'heartHit', eid: newEid(), pos: { x: at.x, y: at.y, z: at.z } })
    return
  }
  // immediate local feedback; the host decides what the hit really did
  const hs = HIT[s.el] ?? HIT.none
  const h = tg.headId !== 0 ? world.heads[tg.headId] : undefined
  const seg = tg.kind === 'neck' ? segOf(tg.headId, refineT(tg, near)) : -1
  // "one more hit" on this very segment (head hits: the old whole-head rule)
  let low = false
  if (h !== undefined) {
    const max = seg >= 0 ? h.segMax?.[seg] ?? 0 : 0
    low = max > 0 ? h.segHp[seg] < max * FX.heavyHpFraction : h.hp < h.maxHp * FX.heavyHpFraction
  }
  // Phase 31: the first living head an awakened slash hits takes the empowered blow (the host confirms: headHit.awakened)
  const awHit = s.aw && s.hits <= 1 && (tg.kind === 'neck' || tg.kind === 'head')
  const heavy = awHit || tg.kind === 'heart' || (h !== undefined && tg.kind !== 'stump' && (h.state === 'RECOVERING' || low))
  hitFlash(at, s.dir, s.el, heavy ? FX.heavyFactor : 1)
  if (hs.linger > 0) lingerEmbers(at, hs.linger)
  sfx(FX.confirmSound, undefined, hs.confirmVolume, hs.confirmPitch * (0.96 + Math.random() * 0.08))
  if (heavy) sfx(FX.heavySound, undefined, FX.heavyVolume, 1)
  else if (hs.boomVolume > 0) sfx(FX.heavySound, undefined, hs.boomVolume, 0.85)
  if (FX.tickSound !== '') sfx(FX.tickSound, undefined, FX.tickVolume, FX.tickPitch)
  const l = world.local
  l.hitMarkAt = clock()
  l.hitMarkKind = tg.kind
  lastHitAt = clock()
  lastHitPos = { x: at.x, y: at.y, z: at.z }
  // intents last: solo, the host answers inside submitIntent (headSevered / chained headHit listeners run there)
  const pos = { x: at.x, y: at.y, z: at.z }
  if (tg.kind === 'stump') submitIntent({ t: 'stumpHit', eid: newEid(), headId: tg.headId, pos })
  else if (tg.kind === 'heart') submitIntent({ t: 'heartHit', eid: newEid(), pos })
  else if (s.aw) submitIntent({ t: 'hit', eid: newEid(), headId: tg.headId, zone: tg.kind, pos, seg, slashId: s.slashId, aw: true })
  else submitIntent({ t: 'hit', eid: newEid(), headId: tg.headId, zone: tg.kind, pos, seg, slashId: s.slashId })
}

/** One swept step p0 -> p1. Returns true when the slash must stop. */
function sweep(s: Slash, p0: V3, p1: V3): boolean {
  // Phase 31: projectiles first (mine only; cosmetic copies cut nothing). A cut does not use up the slash.
  if (!s.harmless && flying.length > 0) interceptStep(s, p0, p1)
  const r = s.style.hitRadius
  // cheap reject first (no allocation): the target is farther from the middle of this step than reach + half a step
  const mx = (p0.x + p1.x) * 0.5
  const my = (p0.y + p1.y) * 0.5
  const mz = (p0.z + p1.z) * 0.5
  const half = 0.5 * Math.hypot(p1.x - p0.x, p1.y - p0.y, p1.z - p0.z)
  for (let i = 0; i < targets.length; i++) {
    let tg = targets[i]
    // a hard trunk only stops a wave whose centre line really runs into it
    const reach = tg.kind === 'hard' ? tg.r * HITSEG.hardRadius : r + tg.r
    const ex = tg.c.x - mx
    const ey = tg.c.y - my
    const ez = tg.c.z - mz
    const lim = reach + half
    if (ex * ex + ey * ey + ez * ez > lim * lim) continue
    if (tg.headId !== 0 && s.hitIds.indexOf(tg.headId) >= 0) continue
    let cl = closestOnSegment(tg.c, p0, p1)
    if (cl.dist > reach) continue
    if (tg.kind === 'neck') {
      // several samples of this neck are in reach: the one the path passes closest to is the part that was hit
      let gap = cl.dist - tg.r
      for (let j = i + 1; j < targets.length; j++) {
        const o = targets[j]
        if (o.kind !== 'neck' || o.headId !== tg.headId) break
        const c2 = closestOnSegment(o.c, p0, p1)
        if (c2.dist - o.r < gap) {
          gap = c2.dist - o.r
          tg = o
          cl = c2
        }
      }
    }
    // contact point. Path goes through the target sphere: where it ENTERS it (the surface facing the shooter,
    // never the inside of the mesh). Path only grazes it: the surface point nearest to the path.
    let at: V3
    if (cl.dist < tg.r) {
      const back = Math.sqrt(tg.r * tg.r - cl.dist * cl.dist)
      at = { x: cl.point.x - s.dir.x * back, y: cl.point.y - s.dir.y * back, z: cl.point.z - s.dir.z * back }
    } else {
      const k = tg.r / Math.max(cl.dist, 1e-4)
      at = { x: tg.c.x + (cl.point.x - tg.c.x) * k, y: tg.c.y + (cl.point.y - tg.c.y) * k, z: tg.c.z + (cl.point.z - tg.c.z) * k }
    }
    const hard = tg.kind === 'hard'
    if (tg.headId !== 0 && !hard) s.hitIds.push(tg.headId)
    s.hits++
    impact(s, tg, at, cl.point)
    if (hard || tg.kind === 'heart' || s.hits >= s.style.maxHits) {
      // the wave stops dead at the surface, not at the end of the step
      s.pos = cl.dist < tg.r ? { x: at.x, y: at.y, z: at.z } : { x: cl.point.x, y: cl.point.y, z: cl.point.z }
      return true
    }
  }
  return false
}

export function updateSlashes(dt: number) {
  // first: an effect spawned by a slash later in this frame is then drawn at age 0
  updateHitFx(dt)
  let any = false
  for (const s of localPool) if (s.active) any = true
  for (const s of remotePool) if (s.active) any = true
  if (!any) return
  collectTargets()
  for (const s of localPool) if (s.active) step(s, dt)
  for (const s of remotePool) if (s.active) step(s, dt)
}

function step(s: Slash, dt: number) {
  const st = s.style
  if (s.breaking > 0) {
    const k = Math.max(0, 1 - dt / s.breaking)
    s.breaking -= dt
    if (s.breaking <= 0) {
      hide(s)
      return
    }
    if (s.planes.length > 0) {
      const wide = 1 + VFX.slash.breakStretch * dt
      for (let i = 0; i < 2; i++) {
        const t = Transform.getMutable(s.planes[i])
        t.scale = Vector3.create(t.scale.x * wide, t.scale.y * k, 1)
      }
      return
    }
    const n = Math.min(st.segments, SLASH_SEGMENTS)
    for (let i = 0; i < n; i++) {
      const t = Transform.getMutable(s.segs[i])
      const v = s.segVel[i]
      t.position = Vector3.create(t.position.x + v.x * dt, t.position.y + v.y * dt, t.position.z + v.z * dt)
      t.scale = Vector3.create(t.scale.x * k, t.scale.y * k, t.scale.z * k)
    }
    return
  }
  s.age += dt
  let left = Math.min(st.speed * dt, st.range - s.travelled + 0.01)
  let stopped = false
  while (left > 1e-4 && !stopped) {
    const d = Math.min(left, SLASH_MISC.maxStep)
    left -= d
    const p0 = s.pos
    const p1 = { x: p0.x + s.dir.x * d, y: p0.y + s.dir.y * d, z: p0.z + s.dir.z * d }
    stopped = sweep(s, p0, p1)
    if (stopped) break
    s.pos = p1
    s.travelled += d
    if (p1.y < 0.02) {
      // ran into the floor
      hitFlash({ x: p1.x, y: 0.1, z: p1.z }, s.dir, s.el, FX.remoteFactor)
      stopped = true
    }
  }
  if (stopped) {
    shatter(s)
    return
  }
  if (s.travelled >= st.range) {
    hide(s)
    return
  }
  const t = Transform.getMutable(s.root)
  t.position = Vector3.create(s.pos.x, s.pos.y, s.pos.z)
  const grow = SLASH_MISC.growFrom + (1 - SLASH_MISC.growFrom) * clamp01(s.age / SLASH_MISC.growSeconds)
  const fade = clamp01((st.range - s.travelled) / (st.range * SLASH_MISC.fadeFraction))
  // the wave widens slightly as it flies, then shrinks away at the end of its range
  const k = grow * (0.25 + 0.75 * fade) * (1 + 0.25 * clamp01(s.travelled / st.range))
  // awakened: width and height swell over the first metres of flight (at the muzzle, 3 m from the third-person camera,
  // it is a normal slash); the depth (tips / trails hang back towards the camera) only grows once the wave is far away
  const big = s.big > 1 ? 1 + (s.big - 1) * clamp01(s.travelled / Math.max(0.1, AWAKEN.swellOver)) : 1
  const deep = s.big > 1 ? 1 + (s.big - 1) * clamp01((s.travelled - AWAKEN.depthFrom) / Math.max(0.1, AWAKEN.depthFull - AWAKEN.depthFrom)) : 1
  t.scale = Vector3.create(k * s.wide * big, k * big, k * deep)
  if (s.aw && AWAKEN.sparkEvery > 0) {
    s.awT += dt
    if (s.awT >= AWAKEN.sparkEvery) {
      s.awT = 0
      burst(s.pos, HOT[s.el] ?? HOT.none, 1, 4, 0.13, 5)
    }
  }
  if (st.flickerHz > 0) {
    s.flickT += dt
    if (s.flickT >= 1 / st.flickerHz) {
      s.flickT = 0
      layout(s)
    }
  }
  if (st.emberEvery > 0) {
    s.emberT += dt
    if (s.emberT >= st.emberEvery) {
      s.emberT = 0
      const c = elementColor3(s.el)
      // fire: heavy embers dropping out of the wave; storm: quick sparks thrown off
      if (s.el === 'fire') burst(s.pos, c, 1, 2.2, 0.16, st.emberGravity)
      else burst(s.pos, c, 1, 5, 0.1, st.emberGravity)
    }
  }
}
