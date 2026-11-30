// HYDRA - Agent C: the sword on the right hand of my avatar and of every other joined player.
// anchor (AvatarAttach) -> rig (tuning offset / rotation / scale) -> primitive parts. Blade along rig +Y.
import { engine, Entity, Transform, MeshRenderer, AvatarAttach, AvatarAnchorPointType, PlayerIdentityData } from '@dcl/sdk/ecs'
import { Vector3, Quaternion, Color3, HIDE, elementColor3, clamp01, easeOut, clock } from '../shared/kit'
import { world, myBlade, playerList } from '../shared/state'
import type { BladeElement, Element } from '../shared/types'
import { AWAKEN, STANCE, SWORD, VARIANTS, StanceVariant } from './tuning'
import { glow } from './slash'
import { VFX, TexName, spriteMat, essenceColor, whitened } from './vfxTuning'

const EXTRAS = 4
const GUARD_Y = 0.1

type Rig = {
  anchor: Entity
  rig: Entity
  grip: Entity
  guard: Entity
  blade: Entity
  edge: Entity
  tip: Entity
  extras: Entity[]
  /** '' = free (remote pool) */
  ownerId: string
  address: string
  el: BladeElement | ''
  /** Seconds INTO the cut + settle (-1 = none), the stance variant in use, and the factor on its angles (emote playing = less). */
  swing: number
  variant: StanceVariant
  poseK: number
  pulse: number
  flick: number
  /** Stance: seconds into the wind-up, its length (0 = not winding up) and element; `pose` = how much of the stance pose is applied (0..1). */
  wind: number
  windDur: number
  windEl: BladeElement
  pose: number
  /** Energy scale last applied to the pieces (1 = rest) and their rest scales. */
  energy: number
  extraBase: Vector3[]
  edgeBase: Vector3
  /** Phase 31: rest scale of the tip, and true while the awakened look (wide edge halo, swollen tip) is applied. */
  tipBase: Vector3
  charged: boolean
  jx: number
  jz: number
}

let mine: Rig
const remotes: Rig[] = []
let scanT = 0
// Phase 30 absorb fill (my sword only): an overlay that climbs the blade + element pieces at its front
let fillCore: Entity | undefined
const fillBits: Entity[] = []
let fillEl: Element | '' = ''
let fillOn = false
let fillFlickAt = 0
// Phase 32 (my sword only; sprites that are children of my rig, so they sit exactly on the blade):
//   flare   = two crossed soft lines along the blade: the completion flare (pulseSword) and the breathing glow of
//             the awakened blade
//   runners = element sparks that run up the edge and leave the tip while the awakening is held (the LIVING EDGE)
const flare: Entity[] = []
const runners: Entity[] = []
/** Two crossed star sprites on the front of the absorb fill (SWORD.fillFront). */
const fillFront: Entity[] = []
let flareT = -1
let flareEl: BladeElement | '' = ''
let edgeOn = false
const RUN_TEX: Record<string, TexName> = { none: 'spark', fire: 'flame', ice: 'spark', lightning: 'arc' }

function spritePart(parent: Entity): Entity {
  const e = engine.addEntity()
  Transform.create(e, { parent, scale: Vector3.Zero() })
  MeshRenderer.setPlane(e)
  return e
}

/** Phase 32: the flare / living edge of my blade. Materials only when my element changes; the rest is transforms. */
function updateEdge(dt: number) {
  if (flare.length < 2) return
  const el: BladeElement = mine.el === '' ? 'none' : mine.el
  const bl = SWORD.blade[el]
  const L = bl.length
  const time = clock()
  let wide = 0
  if (flareT >= 0) {
    flareT += dt
    const u = flareT / Math.max(0.01, SWORD.flareSeconds)
    if (u >= 1) flareT = -1
    else wide = SWORD.flareWide * (1 - u) * (1 - u)
  }
  const living = SWORD.livingEdge && mine.charged
  // the held charge: a line of light that breathes and now and then flares for a frame
  if (living) wide = Math.max(wide, SWORD.edgeGlow * (0.8 + 0.2 * Math.sin(time * 9.3) + (Math.random() < 0.1 ? 0.4 : 0)))
  if (wide <= 0) {
    if (edgeOn) {
      edgeOn = false
      for (const f of flare) Transform.getMutable(f).scale = Vector3.Zero()
      for (const r of runners) Transform.getMutable(r).scale = Vector3.Zero()
    }
    return
  }
  edgeOn = true
  if (flareEl !== el) {
    flareEl = el
    const c = essenceColor(el)
    for (const f of flare) spriteMat(f, 'streak', whitened(c, 0.15), 1)
    for (let i = 0; i < runners.length; i++) spriteMat(runners[i], RUN_TEX[el] ?? 'spark', whitened(c, i % 2 === 0 ? 0.35 : 0.1), 1)
  }
  const len = L * SWORD.flareLong
  const y = GUARD_Y + L * 0.5
  set(flare[0], 0, y, 0, wide, len, 1)
  set(flare[1], 0, y, 0, wide, len, 1, 0, 90)
  for (let i = 0; i < runners.length; i++) {
    if (!living) {
      Transform.getMutable(runners[i]).scale = Vector3.Zero()
      continue
    }
    // guard -> tip and a little beyond: it grows on the way and winks out past the tip
    const u = (time * SWORD.edgeRunHz + i / runners.length) % 1
    const s = i % 2 === 0 ? 1 : -1
    const k = SWORD.edgeSpark * (0.55 + 0.75 * u) * Math.sin(Math.PI * Math.min(1, u * 1.08))
    const sx = el === 'lightning' ? k * 0.45 : el === 'fire' ? k * 0.7 : k
    const sy = el === 'lightning' ? k * 1.6 : el === 'fire' ? k * 1.5 : k
    set(runners[i], s * bl.width * 0.5, GUARD_Y + L * u * 1.18, 0, sx, sy, 1, 0, i % 3 === 1 ? 90 : 0)
  }
}

function part(parent: Entity): Entity {
  const e = engine.addEntity()
  Transform.create(e, { parent, scale: Vector3.Zero() })
  MeshRenderer.setBox(e)
  return e
}

function makeRig(): Rig {
  const anchor = engine.addEntity()
  Transform.create(anchor, { position: HIDE })
  const rig = engine.addEntity()
  Transform.create(rig, {
    parent: anchor,
    position: Vector3.create(SWORD.offset.x, SWORD.offset.y, SWORD.offset.z),
    rotation: Quaternion.fromEulerDegrees(SWORD.eulerDeg.x, SWORD.eulerDeg.y, SWORD.eulerDeg.z),
    scale: Vector3.Zero()
  })
  const r: Rig = {
    anchor, rig, grip: part(rig), guard: part(rig), blade: part(rig), edge: part(rig), tip: part(rig), extras: [],
    ownerId: '', address: '', el: '', swing: -1, variant: VARIANTS.none[0], poseK: 1, pulse: 0, flick: 0,
    wind: 0, windDur: 0, windEl: 'none', pose: 0, energy: 1, extraBase: [], edgeBase: Vector3.Zero(), tipBase: Vector3.Zero(), charged: false, jx: 0, jz: 0
  }
  for (let i = 0; i < EXTRAS; i++) r.extras.push(part(rig))
  const dark = Color3.create(0.12, 0.1, 0.09)
  glow(r.grip, dark, 0, 1)
  Transform.getMutable(r.grip).scale = Vector3.create(0.04, 0.2, 0.04)
  return r
}

function set(e: Entity, x: number, y: number, z: number, sx: number, sy: number, sz: number, rz = 0, ry = 0) {
  const t = Transform.getMutable(e)
  t.position = Vector3.create(x, y, z)
  t.scale = Vector3.create(sx, sy, sz)
  t.rotation = Quaternion.fromEulerDegrees(0, ry, rz)
}

/** Rebuild the look for an element: shape (length / width / extra pieces) AND colour. Only on change. */
function applyElement(r: Rig, el: BladeElement) {
  buildElement(r, el)
  // rest scales of the pieces the wind-up charge swells
  r.energy = 1
  r.edgeBase = Vector3.clone(Transform.get(r.edge).scale)
  r.tipBase = Vector3.clone(Transform.get(r.tip).scale)
  r.charged = false
  r.extraBase = r.extras.map((e) => Vector3.clone(Transform.get(e).scale))
}

/** Wind-up charge: the energy pieces swell (transform only, no material change). Called only when the value changes. */
function applyEnergy(r: Rig, k: number) {
  r.energy = k
  if (r.el === 'none') {
    // plain sword: the pale halo along the edge widens
    const b = r.edgeBase
    Transform.getMutable(r.edge).scale = Vector3.create(b.x * k, b.y, b.z * (1 + (k - 1) * 0.5))
    return
  }
  if (r.el === 'lightning') return // the crackle re-places its arcs itself (see animate)
  for (let i = 0; i < r.extras.length; i++) {
    const b = r.extraBase[i]
    if (!b) continue
    Transform.getMutable(r.extras[i]).scale = Vector3.create(b.x * (1 + (k - 1) * 0.6), b.y * k, b.z)
  }
}

function buildElement(r: Rig, el: BladeElement) {
  r.el = el
  const b = SWORD.blade[el]
  const c = elementColor3(el)
  const L = b.length
  const W = b.width
  set(r.guard, 0, GUARD_Y, 0, el === 'fire' ? 0.3 : el === 'ice' ? 0.16 : 0.22, 0.035, 0.06)
  set(r.blade, 0, GUARD_Y + L / 2, 0, W, L, 0.022)
  set(r.edge, 0, GUARD_Y + L / 2, 0, W * 2.1, L * 1.04, 0.012)
  set(r.tip, 0, GUARD_Y + L, 0, W * 0.72, W * 0.72, 0.022, 45)
  if (el === 'none') {
    const steel = Color3.create(0.62, 0.68, 0.78)
    glow(r.guard, Color3.create(0.3, 0.3, 0.34), 0, 1)
    glow(r.blade, steel, b.intensity, 1)
    glow(r.tip, steel, b.intensity, 1)
    glow(r.edge, c, 1.2, 0.12)
    for (const e of r.extras) Transform.getMutable(e).scale = Vector3.Zero()
    return
  }
  glow(r.guard, c, 1.5, 1)
  glow(r.blade, c, b.intensity, 1, 0.45)
  glow(r.tip, c, b.intensity, 1, 0.45)
  glow(r.edge, c, b.intensity * 0.8, 0.3)
  for (let i = 0; i < EXTRAS; i++) {
    const e = r.extras[i]
    const s = i % 2 === 0 ? 1 : -1
    const f = (i + 0.7) / EXTRAS
    if (el === 'fire') {
      // flame tongues licking up along both edges
      set(e, s * W * 0.75, GUARD_Y + L * (0.15 + f * 0.7), 0, 0.07, 0.26, 0.014, -s * 28)
      glow(e, c, b.intensity * 1.2, 0.75, 0.25)
    } else if (el === 'ice') {
      // crystal spikes: a cluster at the guard, shards along the blade
      set(e, s * (0.05 + (i < 2 ? 0.04 : 0)), GUARD_Y + (i < 2 ? 0.06 : L * 0.45 + i * 0.05), 0, 0.035, i < 2 ? 0.24 : 0.16, 0.035, -s * (i < 2 ? 50 : 32), 45)
      glow(e, c, b.intensity, 0.85, 0.6)
    } else {
      // floating zig-zag arcs beside the blade
      set(e, s * 0.085, GUARD_Y + L * (0.1 + f * 0.8), 0, 0.022, L * 0.3, 0.012, s * 32)
      glow(e, c, b.intensity * 1.3, 1, 0.6)
    }
  }
}

function showRig(r: Rig, visible: boolean) {
  if (!visible) Transform.getMutable(r.rig).scale = Vector3.Zero()
}

function animate(r: Rig, dt: number) {
  // stance pose 0..1: snaps in on the click, follows the wind-up, melts away when dropped
  const st = SWORD.stance[r.windEl] ?? SWORD.stance.none
  if (r.windDur > 0) {
    r.wind += dt
    if (r.wind > r.windDur + SWORD.stanceHold) r.windDur = 0
    else {
      const u = clamp01(r.wind / r.windDur)
      r.pose = st.snap * clamp01(r.wind / SWORD.stanceSnapSeconds) + (1 - st.snap) * u * u
    }
  }
  if (r.windDur <= 0 && r.pose > 0) r.pose = Math.max(0, r.pose - dt / SWORD.stanceDrop)
  const pose = r.pose
  if (r.pulse > 0) r.pulse = Math.max(0, r.pulse - dt)
  const t = Transform.getMutable(r.rig)
  const base = Quaternion.fromEulerDegrees(SWORD.eulerDeg.x, SWORD.eulerDeg.y, SWORD.eulerDeg.z)
  if (pose > 0 && st.jitterDeg > 0) {
    r.jx = (Math.random() - 0.5) * 2 * st.jitterDeg * pose
    r.jz = (Math.random() - 0.5) * 2 * st.jitterDeg * pose
  } else {
    r.jx = 0
    r.jz = 0
  }
  // pose of the stance variant (extra euler about the rig-local axes, see tuning.VARIANTS):
  //   wind-up: rest -> ready | cut: ready -> swingTo in swingSeconds | settle: swingTo -> rest
  const v = r.variant
  const k = STANCE.rigPose * r.poseK
  let ex = v.ready.x * pose
  let ey = v.ready.y * pose
  let ez = v.ready.z * pose
  let along = -v.readyBack * pose
  if (r.swing >= 0) {
    r.swing += dt
    const sw = Math.max(0.01, v.swingSeconds)
    if (r.swing <= sw) {
      const u = easeOut(r.swing / sw)
      ex = v.ready.x + (v.swingTo.x - v.ready.x) * u
      ey = v.ready.y + (v.swingTo.y - v.ready.y) * u
      ez = v.ready.z + (v.swingTo.z - v.ready.z) * u
      along = -v.readyBack + (v.thrust + v.readyBack) * u
    } else {
      const u = clamp01((r.swing - sw) / Math.max(0.01, STANCE.settleSeconds))
      const back = 1 - u * u * (3 - 2 * u)
      ex = v.swingTo.x * back
      ey = v.swingTo.y * back
      ez = v.swingTo.z * back
      along = v.thrust * back
      if (u >= 1) r.swing = -1
    }
  }
  ex = ex * k + r.jx
  ey *= k
  ez = ez * k + r.jz
  t.rotation = ex !== 0 || ey !== 0 || ez !== 0 ? Quaternion.multiply(base, Quaternion.fromEulerDegrees(ex, ey, ez)) : base
  // drawn back / thrust out along the blade axis (rig-local +Y)
  const off = Vector3.rotate(Vector3.create(0, along, 0), base)
  t.position = Vector3.create(SWORD.offset.x + off.x, SWORD.offset.y + off.y, SWORD.offset.z + off.z)
  const p = r.pulse > 0 ? 1 + (SWORD.absorbPulse - 1) * Math.sin(Math.PI * clamp01(r.pulse / SWORD.absorbPulseSeconds)) : 1
  // Phase 31 AWAKENING (my sword only): while the charge is held the blade is a little bigger and its energy pieces
  // (flames / crystals / arcs) breathe, until the awakened slash is released. No timer; transforms only.
  const charged = r === mine && AWAKEN.on && world.local.awaken !== 'none' && world.local.awaken === r.el
  const breathe = charged ? AWAKEN.bladeFrom + (AWAKEN.bladeTo - AWAKEN.bladeFrom) * (0.5 + 0.5 * Math.sin(clock() * AWAKEN.pulseHz * Math.PI * 2)) : 1
  const sc = SWORD.scale * p * (1 + (st.grow - 1) * pose) * (charged ? AWAKEN.bladeGrow : 1)
  t.scale = Vector3.create(sc, sc, sc)
  const energy = Math.max(1 + (st.energy - 1) * pose, breathe)
  if (Math.abs(energy - r.energy) > 0.03 || (pose === 0 && !charged && r.energy !== 1)) applyEnergy(r, energy)
  if (charged) {
    // the edge halo widens and the tip swells with the same breath (both are rig pieces: they sit exactly on the blade)
    const w = clamp01((breathe - AWAKEN.bladeFrom) / Math.max(0.01, AWAKEN.bladeTo - AWAKEN.bladeFrom))
    const eb = r.edgeBase
    Transform.getMutable(r.edge).scale = Vector3.create(Math.min(AWAKEN.edgeMax, eb.x * (AWAKEN.edgeFrom + (AWAKEN.edgeTo - AWAKEN.edgeFrom) * w)), eb.y * 1.06, eb.z)
    const tb = r.tipBase
    const ts = AWAKEN.tipFrom + (AWAKEN.tipTo - AWAKEN.tipFrom) * w
    Transform.getMutable(r.tip).scale = Vector3.create(tb.x * ts, tb.y * ts, tb.z)
    r.charged = true
  } else if (r.charged) {
    r.charged = false
    Transform.getMutable(r.edge).scale = Vector3.clone(r.edgeBase)
    Transform.getMutable(r.tip).scale = Vector3.clone(r.tipBase)
  }
  if (r.el === 'lightning') {
    // crackle: the side arcs jump around
    r.flick -= dt
    if (r.flick <= 0) {
      r.flick = pose > 0 ? 0.04 : 0.07
      const L = SWORD.blade.lightning.length * r.energy
      for (let i = 0; i < EXTRAS; i++) {
        const s = Math.random() < 0.5 ? 1 : -1
        set(r.extras[i], s * (0.06 + Math.random() * 0.05), GUARD_Y + L * (0.1 + Math.random() * 0.8), 0, 0.022, Math.random() < 0.25 ? 0 : L * (0.18 + Math.random() * 0.2), 0.012, s * (20 + Math.random() * 30))
      }
    }
  }
}

export function initSword() {
  mine = makeRig()
  mine.ownerId = 'me'
  // no avatarId = the local player
  AvatarAttach.create(mine.anchor, { anchorPointId: AvatarAnchorPointType.AAPT_RIGHT_HAND })
  applyElement(mine, 'none')
  for (let i = 0; i < SWORD.remotePool; i++) remotes.push(makeRig())
  if (SWORD.fill) {
    fillCore = part(mine.rig)
    for (let i = 0; i < SWORD.fillPieces; i++) fillBits.push(part(mine.rig))
    if (VFX.textured && SWORD.fillFront > 0) fillFront.push(spritePart(mine.rig), spritePart(mine.rig))
  }
  if (VFX.textured && (SWORD.flare || SWORD.livingEdge)) {
    flare.push(spritePart(mine.rig), spritePart(mine.rig))
    if (SWORD.livingEdge) for (let i = 0; i < SWORD.edgeRunners; i++) runners.push(spritePart(mine.rig))
  }
}

/**
 * Phase 30: while I absorb, the orb's element fills MY blade from the guard to the tip (`prog` 0..1). `el` '' or
 * `prog` 0 = not absorbing: every piece is hidden on that frame (a cancelled / denied absorb leaves nothing behind).
 * Materials are written only when the element changes; the rest is transforms.
 */
export function absorbSword(el: Element | '', prog: number) {
  if (!fillCore) return
  if (el === '' || prog <= 0) {
    if (fillOn) {
      fillOn = false
      Transform.getMutable(fillCore).scale = Vector3.Zero()
      for (const b of fillBits) Transform.getMutable(b).scale = Vector3.Zero()
      for (const f of fillFront) Transform.getMutable(f).scale = Vector3.Zero()
    }
    return
  }
  fillOn = true
  if (fillEl !== el) {
    fillEl = el
    // Phase 32: the saturated essence hue (VFX.essenceSaturate false = ELEMENT_COLOR)
    const c = essenceColor(el)
    glow(fillCore, c, SWORD.fillIntensity, 1, SWORD.fillWhiten)
    for (const b of fillBits) glow(b, c, SWORD.fillIntensity, 1, el === 'fire' ? 0.35 : 0.6)
    for (const f of fillFront) spriteMat(f, 'spark', whitened(c, 0.35), 1)
  }
  const blade = SWORD.blade[mine.el === '' ? 'none' : mine.el]
  const L = blade.length
  const W = blade.width
  const p = clamp01(prog)
  const h = L * p
  const time = clock()
  // a little thicker than the blade (0.022) so it covers both faces
  set(fillCore, 0, GUARD_Y + h / 2, 0, W * SWORD.fillWide, h, 0.034)
  if (fillFront.length === 2) {
    // Phase 32: the front of the fill is a bright star that climbs the blade with it
    const fs = SWORD.fillFront * (0.75 + 0.25 * Math.sin(time * 21)) * (0.6 + 0.4 * p)
    set(fillFront[0], 0, GUARD_Y + h, 0, fs, fs, 1)
    set(fillFront[1], 0, GUARD_Y + h, 0, fs, fs, 1, 0, 90)
  }
  const n = fillBits.length
  if (el === 'fire') {
    // flame tongues at the burning front and just under it
    for (let i = 0; i < n; i++) {
      const s = i % 2 === 0 ? 1 : -1
      const fl = 0.6 + 0.4 * Math.sin(time * 17 + i * 2.3)
      set(fillBits[i], s * W * 0.8, GUARD_Y + h * (1 - 0.24 * i), 0, 0.06, 0.24 * fl * (0.5 + 0.5 * p), 0.016, -s * 25)
    }
  } else if (el === 'ice') {
    // crystals pop out of the edge as the frost passes them, and stay
    for (let i = 0; i < n; i++) {
      const s = i % 2 === 0 ? 1 : -1
      const at = (i + 0.6) / n
      const k = clamp01((p - at) * 7)
      set(fillBits[i], s * (W * 0.6 + 0.03), GUARD_Y + L * at, 0, 0.035, 0.2 * k, 0.035, -s * 42, 45)
    }
  } else if (time - fillFlickAt > 0.045 || time < fillFlickAt) {
    // arcs jump along the filled part and down past the guard to my hand
    fillFlickAt = time
    for (let i = 0; i < n; i++) {
      const s = Math.random() < 0.5 ? 1 : -1
      const y = GUARD_Y - 0.22 + Math.random() * (h + 0.22)
      set(fillBits[i], s * (0.05 + Math.random() * 0.05), y, 0, 0.022, Math.random() < 0.2 ? 0 : 0.12 + Math.random() * 0.2, 0.014, s * (20 + Math.random() * 35))
    }
  }
}

function pickOf(el: BladeElement, variant: number): StanceVariant {
  const list = VARIANTS[el] ?? VARIANTS.none
  return list[Number.isFinite(variant) && variant >= 0 ? Math.floor(variant) % list.length : 0]
}
function startSwing(r: Rig, el: BladeElement, variant: number, poseK: number) {
  r.variant = pickOf(el, variant)
  r.poseK = poseK
  r.swing = 0
  // the cut starts from the ready pose on this very frame
  r.windDur = 0
  r.pose = 0
}
function startStance(r: Rig, el: BladeElement, seconds: number, variant: number, poseK: number) {
  r.variant = pickOf(el, variant)
  r.poseK = poseK
  r.windEl = el
  r.wind = 0
  r.windDur = Math.max(0.01, seconds)
  r.swing = -1
}
function findRemote(playerId: string): Rig | undefined {
  const id = (playerId ?? '').toLowerCase()
  for (const r of remotes) if (r.ownerId !== '' && r.ownerId.toLowerCase() === id) return r
  return undefined
}
/** Wind-up pose of my sword for `seconds` (ends with swingSword at release, or dropStance when broken off). */
export function stanceSword(el: BladeElement, seconds: number, variant: number, poseK = 1) {
  startStance(mine, el, seconds, variant, poseK)
}
/** The wind-up was cancelled / interrupted: the pose melts away, no cut. */
export function dropStance() {
  mine.windDur = 0
}
/** Same for another player's sword (from their cosmetic 'windup' message). */
export function stanceSwordOf(playerId: string, el: BladeElement, seconds: number, variant: number) {
  const r = findRemote(playerId)
  if (r) startStance(r, el, seconds, variant, 1)
}
export function dropStanceOf(playerId: string) {
  const r = findRemote(playerId)
  if (r) r.windDur = 0
}
/** Cut motion + recoil of my sword (cosmetic); the element decides how heavy it is. */
export function swingSword(el: BladeElement, variant: number, poseK = 1) {
  startSwing(mine, el, variant, poseK)
}
/** Same for another player's sword (from their cosmetic slash message). */
export function swingSwordOf(playerId: string, el: BladeElement, variant: number) {
  const id = (playerId ?? '').toLowerCase()
  for (const r of remotes) if (r.ownerId !== '' && r.ownerId.toLowerCase() === id) startSwing(r, el, variant, 1)
}
/** The "level up" flash of the blade after an absorb. */
export function pulseSword() {
  mine.pulse = SWORD.absorbPulseSeconds
  // Phase 32: a flare runs along the blade and thins away
  if (SWORD.flare && flare.length > 0) flareT = 0
}

function release(r: Rig) {
  r.ownerId = ''
  r.address = ''
  AvatarAttach.deleteFrom(r.anchor)
  Transform.getMutable(r.anchor).position = HIDE
  showRig(r, false)
}

function scanRemotes() {
  // addresses of the avatars really present in the scene (case as the engine reports it)
  const present: Record<string, string> = {}
  for (const [, id] of engine.getEntitiesWith(PlayerIdentityData)) present[id.address.toLowerCase()] = id.address
  const me = world.local.id
  for (const r of remotes) {
    if (r.ownerId === '') continue
    const p = world.players[r.ownerId]
    if (!p || !p.joined || present[r.ownerId] === undefined || present[r.ownerId] !== r.address) release(r)
  }
  for (const p of playerList()) {
    if (!p.joined || p.id === me || present[p.id] === undefined) continue
    if (remotes.some((r) => r.ownerId === p.id)) continue
    const free = remotes.find((r) => r.ownerId === '')
    if (!free) break
    free.ownerId = p.id
    free.address = present[p.id]
    free.el = ''
    AvatarAttach.createOrReplace(free.anchor, { avatarId: free.address, anchorPointId: AvatarAnchorPointType.AAPT_RIGHT_HAND })
  }
}

export function updateSwords(dt: number) {
  const el = myBlade()
  if (mine.el !== el) applyElement(mine, el)
  animate(mine, dt)
  try {
    updateEdge(dt)
  } catch (_e) {
    // cosmetic only: never let it stop the swords
    flare.length = 0
  }
  scanT -= dt
  if (scanT <= 0) {
    scanT = 0.5
    scanRemotes()
  }
  for (const r of remotes) {
    if (r.ownerId === '') continue
    const p = world.players[r.ownerId]
    if (!p) continue
    if (r.el !== p.element) applyElement(r, p.element)
    animate(r, dt)
  }
}
