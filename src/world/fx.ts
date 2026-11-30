// HYDRA - event-driven world effects and the audio direction (Agent E).
// Everything here is one-shot feedback from events, built from pooled entities; a session change clears it all.
// The three big moments are SEVER (cut flash in the head's colour, shards, the head's thud), SPLIT (energy drawn in,
// then a double burst) and SEAL (shockwave rings, rising embers, a short narrow column, the bell). A refused seal is
// dull and small. Phase 26 rules: quiet screen, loud world -
//   * nothing translucent may fill the camera: glows are capped by their distance to the camera (FX in tuning.ts)
//     and stay below the emissive level where the Explorer bleaches alpha-blended materials to white;
//   * hits by the LOCAL player get no burst from here (src/player draws the contact fx); the sound still comes from
//     the event;
//   * the body turns AND walks (Phase 27): stump positions come from pose.stumpPos() (world), never from head.stump
//     (body-local), and "where the body is" is always state.bodyPos(), never HYDRA.body (that is only its home).
import { engine, Entity, Transform, MeshRenderer, Material, MaterialTransparencyMode, LightSource, AudioSource } from '@dcl/sdk/ecs'
import { ARENA, HYDRA, RULES } from '../shared/config'
import { Color3, Color4, HIDE, Quaternion, Vector3, burst, camPos, clamp01, clock, elementColor3, music, resetFx, ringFx as kitRingFx, sfx } from '../shared/kit'
import { RAGE } from '../sim/balance'
import { bodyFacing, bodyPos, heartCount, isSealable, lineageInfo, localToWorld, now, onEvent, pose, world } from '../shared/state'
import type { Element, V3 } from '../shared/types'
import { AUDIO, DAWN, FINALE, FX, LIGHT, MILESTONE, RITE } from './tuning'
import { skyPulse } from './arena'
import { bigSfx, noteRage } from './audioDirector'
import { VFX, TexName, makeBillboard, makePlane, makeStreak, isStreak, paint as paintSprite } from '../player/vfxTuning'

const WHITE = Color3.create(1, 0.97, 0.9)
const BLOOD = Color3.create(0.75, 0.08, 0.1)
const DUST = Color3.create(0.5, 0.46, 0.42)
const GOLD = Color3.create(1, 0.82, 0.4)
const DULL = Color3.create(0.42, 0.42, 0.46)
const RED = Color3.create(1, 0.14, 0.08)
/** The colour of a broken attack: pale, element-neutral, unlike every element and unlike the red of danger. */
const PALE = Color3.create(0.86, 0.9, 1)
/** Seal gold of the art direction (#C4A66C, pushed a little so it still reads as gold when emissive). */
const SEALGOLD = Color3.create(0.95, 0.74, 0.34)
const STONE = Color3.create(0.6, 0.57, 0.52)
/** The burst of the finale: the one moment that may be nearly white (it is a light and a sky pulse, not a sheet of geometry). */
const WHITEGOLD = Color3.create(1, 0.93, 0.74)

// ---------------------------------------------------------------------------
// Phase 28 effect vocabulary (world side). ONE shape per meaning, so an event is known by its first 100 ms:
//   LINE   (one long thin opaque bar, perpendicular to the view)  = a CUT went through (sever; crossed = heart burst)
//   X      (two short pale crossed bars)                          = an attack was CANCELLED (interrupt)
//   GOLD RING closing in (8 opaque bars, snaps shut, stays)       = SEALED. Gold is used for nothing else here.
//   JET    (velocity-aligned streaks in one direction)            = something LEAVES a body: gush from a cut, roar
//                                                                   breath, the element light falling out of a seal
//   MOTES pulled INWARDS                                          = the hydra GATHERS (regrowth, split, head milestone)
//   GROUND RING outwards (dust = weight, element = that head's energy, gold = release)
// Timing: contact shapes are fully out on frame 1 and gone in <= 0.2 s; state shapes (seal ring) hold ~1.5 s.
// Sizes (third person, ~60 deg vertical fov, 1080p: about 935 / distance px per metre -> 52 px/m at 18 m):
//   cut line 5 m x 0.14 m = 260 x 7 px at 18 m; seal ring 2.3 m across, band 0.22 m = 120 x 11 px; X 2.4 m = 125 px.
// world/tuning.ts belongs to Agent B in this phase, so the Phase 28 constants live here.
// Phase 31 (Agent W) adds, with the same grammar (tunables in tuning.ts RITE / FINALE / MILESTONE):
//   HEART SEAL  = an element RING opening on the heart + the gold ring of "sealed" closing on it + a sky pulse in that
//                 element + hydra/heart_seal_1..3 (rising);  REFUSED = grey dust and a dead knock, nothing coloured
//   FINALE      = three colours INTO the heart -> white-gold burst -> the night breaks into a dawn (arena.ts) -> embers
//   MILESTONE   = 12 / 24 / 48 / 96 living heads: every head roars, deeper each time (never a defeat)
//   A CUT is a line and a gush; an opening ring in the head's colour belongs to the SPLIT, a closing gold ring to the SEAL.
// ---------------------------------------------------------------------------
const CINE = {
  /**
   * true = hydra/roar_fire, roar_ice, roar_lightning exist: the three heads roar one after the other with the common
   * roar quietly underneath. false = only hydra/hydra_roar (a missing clip is silent, so the flag must match the files).
   */
  roarPerElement: true,
  roarStagger: 0.22,
  /** Awakening (sessionStart{intro:true}), seconds after the event. Agent A: eyes 0.4 / 0.8 / 1.2, rise 1.2-2.4, roar 2.4-3.3. */
  eyes: [0.4, 0.8, 1.2],
  riseAt: 1.25,
  roarAt: 2.4,
  /** Quick rise of a retry (intro:false). */
  retryRoarAt: 0.3,
  /** Heart exposed: last roar, front legs buckle, the body settles, the heart shows. */
  heartRoarAt: 0.1,
  heartBuckleAt: 0.9,
  heartSettleAt: 1.5,
  heartRevealAt: 2.0,
  /** Victory: burst at 0, the release wave + hydra/release, then the sting. */
  releaseAt: 0.45,
  victoryStingAt: 0.9,
  /** Danger 2: one quiet heartbeat + a few motes drawn into the back every this many seconds. */
  dangerBeatEvery: 1.7,
  dangerBeatVolume: 0.35
}
const SHAPE = {
  /** Sever cut line: length / thickness (m), life (s). */
  cutLength: 5,
  cutThickness: 0.14,
  cutSeconds: 0.14,
  /** Interrupt X: bar length / thickness, life. */
  crossLength: 2.4,
  crossThickness: 0.1,
  crossSeconds: 0.2,
  /** Seal ring: starts this far outside the stump, snaps shut in `sealSnap`, holds, fades. Band height / radial thickness (m). */
  sealFrom: 2.6,
  sealRadius: 1.15,
  sealSnap: 0.16,
  sealHold: 1.1,
  sealFade: 0.4,
  sealBand: 0.22,
  sealThick: 0.12,
  /** Opaque emissive of bars / streaks (keeps its colour in the Explorer up to about 2). */
  emissive: 1.7
}
const ELEMENTS: Element[] = ['fire', 'ice', 'lightning']

// ---------------------------------------------------------------------------
// timers (wall clock, cleared on session change)
// ---------------------------------------------------------------------------
/** `keep` = session id this timer belongs to: it survives the reset when the world turns to exactly that session. */
type Timer = { at: number; fn: () => void; keep: number }
let timers: Timer[] = []
function after(seconds: number, fn: () => void, keep = -1) {
  timers.push({ at: clock() + seconds, fn, keep })
}

// ---------------------------------------------------------------------------
// pools
// ---------------------------------------------------------------------------
type Shard = { e: Entity; vel: Vector3; life: number; spin: number; size: number }
type Mote = { e: Entity; from: Vector3; to: Vector3; life: number; max: number; size: number }
type Pillar = { e: Entity; life: number; max: number; width: number; height: number; base: Vector3 }
type Flash = { e: Entity; life: number; max: number; power: number }
type Glow = { e: Entity; life: number; max: number; r0: number; r1: number }
const shards: Shard[] = []
const motes: Mote[] = []
const pillars: Pillar[] = []
const flashes: Flash[] = []
const glows: Glow[] = []
/** A straight opaque bar that is fully out on its first frame and thins away (local Z = its long axis). */
type Bar = { e: Entity; life: number; max: number; len: number; th: number }
/** A flying piece aligned to its velocity. */
type Streak = { e: Entity; px: number; py: number; pz: number; vx: number; vy: number; vz: number; life: number; max: number; grav: number; len: number; w: number }
/** The gold ring that closes on a stump. */
type Seal = { segs: Entity[]; ring?: Entity; headId: number; age: number; on: boolean; pos: V3; r1: number; spin: number }
const bars: Bar[] = []
const streaks: Streak[] = []
const seals: Seal[] = []
const SEAL_SEGS = 8
/**
 * Phase 29 sprites (VFX.textured only; both calls do nothing in the old look):
 *   puff = a camera-facing sprite that goes from size s0 to s1 (star: big -> 0, smoke: swells, ring: opens), may rise;
 *   disc = a flat horizontal sprite (ring on the floor / round a stump) that opens from d0 to d1.
 */
type Puff = { e: Entity; life: number; max: number; s0: number; s1: number; x: number; y: number; z: number; vy: number }
const puffs: Puff[] = []
const discs: Puff[] = []
let puffNext = 0
let discNext = 0
const Q_FLAT = Quaternion.fromEulerDegrees(90, 0, 0)
let barNext = 0
let streakNext = 0
let sealNext = 0
let shardNext = 0
let moteNext = 0
let pillarNext = 0
let flashNext = 0
let glowNext = 0

function hide(e: Entity) {
  const t = Transform.getMutable(e)
  t.position = HIDE
  t.scale = Vector3.Zero()
}

function buildPools() {
  for (let i = 0; i < 20; i++) {
    const e = engine.addEntity()
    Transform.create(e, { position: HIDE, scale: Vector3.Zero() })
    MeshRenderer.setBox(e)
    // scale shards: dark plates, painted once
    Material.setPbrMaterial(e, { albedoColor: i % 3 === 0 ? Color4.create(0.3, 0.05, 0.06, 1) : Color4.create(0.1, 0.13, 0.11, 1), roughness: 0.6, metallic: 0.2, castShadows: false })
    shards.push({ e, vel: Vector3.Zero(), life: 0, spin: 0, size: 0.3 })
  }
  for (let i = 0; i < 30; i++) {
    const e = engine.addEntity()
    Transform.create(e, { position: HIDE, scale: Vector3.Zero() })
    if (VFX.textured) {
      const b = makeBillboard()
      motes.push({ e: b, from: Vector3.Zero(), to: Vector3.Zero(), life: 0, max: 1, size: 0.2 })
      engine.removeEntity(e)
      continue
    }
    MeshRenderer.setSphere(e)
    motes.push({ e, from: Vector3.Zero(), to: Vector3.Zero(), life: 0, max: 1, size: 0.2 })
  }
  for (let i = 0; i < 3; i++) {
    const e = engine.addEntity()
    Transform.create(e, { position: HIDE, scale: Vector3.Zero() })
    if (VFX.textured) {
      pillars.push({ e: makeBillboard(true), life: 0, max: 1, width: 1, height: 10, base: Vector3.Zero() })
      engine.removeEntity(e)
      continue
    }
    MeshRenderer.setCylinder(e)
    pillars.push({ e, life: 0, max: 1, width: 1, height: 10, base: Vector3.Zero() })
  }
  for (let i = 0; i < 8; i++) {
    const e = engine.addEntity()
    Transform.create(e, { position: HIDE, scale: Vector3.Zero() })
    if (VFX.textured) {
      glows.push({ e: makeBillboard(), life: 0, max: 1, r0: 0, r1: 1 })
      engine.removeEntity(e)
      continue
    }
    MeshRenderer.setSphere(e)
    glows.push({ e, life: 0, max: 1, r0: 0, r1: 1 })
  }
  for (let i = 0; i < 10; i++) {
    const e = engine.addEntity()
    Transform.create(e, { position: HIDE, scale: Vector3.Zero() })
    if (VFX.textured) {
      bars.push({ e: makeStreak(VFX.world.barWide), life: 0, max: 1, len: 1, th: 0.1 })
      engine.removeEntity(e)
      continue
    }
    MeshRenderer.setBox(e)
    bars.push({ e, life: 0, max: 1, len: 1, th: 0.1 })
  }
  for (let i = 0; i < 30; i++) {
    const e = engine.addEntity()
    Transform.create(e, { position: HIDE, scale: Vector3.Zero() })
    if (VFX.textured) {
      streaks.push({ e: makeStreak(VFX.world.jetWide), px: 0, py: 0, pz: 0, vx: 0, vy: 0, vz: 0, life: 0, max: 1, grav: 0, len: 0.4, w: 0.08 })
      engine.removeEntity(e)
      continue
    }
    MeshRenderer.setBox(e)
    streaks.push({ e, px: 0, py: 0, pz: 0, vx: 0, vy: 0, vz: 0, life: 0, max: 1, grav: 0, len: 0.4, w: 0.08 })
  }
  for (let i = 0; i < 2; i++) {
    const segs: Entity[] = []
    for (let k = 0; k < SEAL_SEGS; k++) {
      const e = engine.addEntity()
      Transform.create(e, { position: HIDE, scale: Vector3.Zero() })
      MeshRenderer.setBox(e)
      // painted once: opaque seal gold
      Material.setPbrMaterial(e, { albedoColor: Color4.create(SEALGOLD.r, SEALGOLD.g, SEALGOLD.b, 1), emissiveColor: SEALGOLD, emissiveIntensity: 1.6, roughness: 1, metallic: 0, specularIntensity: 0, castShadows: false })
      segs.push(e)
    }
    let ring: Entity | undefined
    if (VFX.textured) {
      // the flat gold ring the bars ride on
      ring = makePlane()
      Transform.getMutable(ring).rotation = Q_FLAT
      paintSprite(ring, 'ring', SEALGOLD, 0.95)
    }
    seals.push({ segs, ring, headId: 0, age: 0, on: false, pos: { x: 0, y: 0, z: 0 }, r1: 1, spin: 0 })
  }
  if (VFX.textured) {
    for (let i = 0; i < VFX.world.puffs; i++) puffs.push({ e: makeBillboard(), life: 0, max: 1, s0: 0, s1: 1, x: 0, y: 0, z: 0, vy: 0 })
    for (let i = 0; i < VFX.world.discs; i++) {
      const e = makePlane()
      Transform.getMutable(e).rotation = Q_FLAT
      discs.push({ e, life: 0, max: 1, s0: 0, s1: 1, x: 0, y: 0, z: 0, vy: 0 })
    }
  }
  for (let i = 0; i < 2; i++) {
    const e = engine.addEntity()
    Transform.create(e, { position: HIDE })
    LightSource.create(e, { type: LightSource.Type.Point({}), color: WHITE, intensity: 0, range: LIGHT.flashRange, active: false, shadow: false })
    flashes.push({ e, life: 0, max: 1, power: 0 })
  }
  for (let i = 0; i < 2; i++) {
    const e = engine.addEntity()
    Transform.create(e, { position: Vector3.create(ARENA.cx, 2, ARENA.cz) })
    longVoices.push(e)
  }
}

// Phase 31: two voices of their own for the long clips of the finale (the victory theme 6.5 s, hydra/dawn 12.6 s).
// kit.sfx hands out 14 voices in a ring: a clip that long could be cut off by the 14th sound after it.
const longVoices: Entity[] = []
let longNext = 0
function longSfx(name: string, volume: number) {
  if (longVoices.length === 0) {
    sfx(name, undefined, volume)
    return
  }
  const e = longVoices[longNext]
  longNext = (longNext + 1) % longVoices.length
  AudioSource.createOrReplace(e, { audioClipUrl: `assets/sounds/${name}.mp3`, playing: true, loop: false, volume, global: true })
}
function stopLong() {
  for (const e of longVoices) {
    const a = AudioSource.getMutableOrNull(e)
    if (a && a.playing) a.playing = false
  }
}

/** The heart where it is drawn NOW (the body turns and walks), or its home on the chest if the pose has nothing sane. */
function heartAt(): V3 {
  const p = pose.heartPos()
  if (p && isFinite(p.x) && isFinite(p.y) && isFinite(p.z)) return { x: p.x, y: p.y, z: p.z }
  return localToWorld(HYDRA.heart)
}

function spawnSprite(list: Puff[], idx: number, pos: V3, tex: TexName, color: Color3, s0: number, s1: number, seconds: number, alpha: number, rise: number, dim: number) {
  const q = list[idx]
  q.life = q.max = seconds
  q.s0 = s0
  q.s1 = s1
  q.x = pos.x
  q.y = pos.y
  q.z = pos.z
  q.vy = rise
  paintSprite(q.e, tex, color, alpha, dim)
  const t = Transform.getMutable(q.e)
  t.position = Vector3.create(pos.x, pos.y, pos.z)
  t.scale = Vector3.create(s0, s0, 1)
}
/** Camera-facing sprite, size `s0` -> `s1` (m) in `seconds`; `rise` m/s upwards; `dim` darkens matte things (dust). */
function puff(pos: V3, tex: TexName, color: Color3, s0: number, s1: number, seconds: number, alpha = 0.85, rise = 0, dim = 1) {
  if (puffs.length === 0) return
  // never bigger than a share of its distance to the camera (the Phase 26 rule: nothing translucent fills the view)
  const cap = Math.max(0.6, camDistance(pos) * 0.5)
  spawnSprite(puffs, puffNext, pos, tex, color, Math.min(s0, cap), Math.min(s1, cap), seconds, alpha, rise, dim)
  puffNext = (puffNext + 1) % puffs.length
}
/** Flat horizontal sprite at `pos` (a ring opening from diameter `d0` to `d1`). */
function disc(pos: V3, tex: TexName, color: Color3, d0: number, d1: number, seconds: number, alpha = 0.85, dim = 1) {
  if (discs.length === 0) return
  spawnSprite(discs, discNext, pos, tex, color, d0, d1, seconds, alpha, 0, dim)
  discNext = (discNext + 1) % discs.length
}
/**
 * Phase 30: every ground ring of this file. kit.ringFx is a FILLED translucent disc: a 15-25 m one (awakening,
 * victory, overload) rolls over the player's own feet and fills the third-person view with a pale sheet. With the
 * textured look the ring is the flat 'ring' sprite instead: a thin soft rim on exactly the same radius and time, a
 * faint fill only just inside it. Big rings are fainter. VFX.textured = false -> the old disc.
 */
function ringFx(pos: V3, radius: number, color: Color3, seconds = 0.45) {
  if (discs.length === 0) {
    kitRingFx(pos, radius, color, seconds)
    return
  }
  // the texture's rim sits at 86 % of the half size
  disc({ x: pos.x, y: pos.y + 0.07, z: pos.z }, 'ring', color, 0.7, (2 * radius) / 0.86, seconds, radius > 8 ? 0.6 : 0.85)
}
/** Brown dust rolling up from the floor (footfall, landing). */
function dustPuff(p: V3, size: number) {
  puff({ x: p.x, y: 0.5, z: p.z }, 'smoke', DUST, size * 0.45, size, 0.75, 0.7, 0.9, 0.75)
}

/** Dark plates thrown out of a cut: they arc, land and lie for a moment. */
function throwShards(pos: V3, count: number, speed: number) {
  for (let i = 0; i < count; i++) {
    const s = shards[shardNext]
    shardNext = (shardNext + 1) % shards.length
    const a = Math.random() * Math.PI * 2
    const sp = speed * (0.5 + Math.random() * 0.7)
    s.vel = Vector3.create(Math.cos(a) * sp, 2 + Math.random() * 5, Math.sin(a) * sp)
    s.life = 2.6 + Math.random() * 0.8
    s.size = 0.22 + Math.random() * 0.3
    s.spin = Math.random() * 6
    const t = Transform.getMutable(s.e)
    t.position = Vector3.create(pos.x, pos.y, pos.z)
    t.scale = Vector3.create(s.size, s.size * 0.25, s.size * 0.8)
  }
}

/** Glowing motes pulled from a shell of `radius` INTO `pos` (inward = the hydra feeding / refusing). */
function implode(pos: V3, color: Color3, count: number, radius: number, seconds: number) {
  for (let i = 0; i < count; i++) {
    const m = motes[moteNext]
    moteNext = (moteNext + 1) % motes.length
    const a = Math.random() * Math.PI * 2
    const u = Math.random() * 1.6 - 0.6
    const k = Math.sqrt(Math.max(0, 1 - Math.min(1, u * u)))
    const r = radius * (0.7 + Math.random() * 0.5)
    m.from = Vector3.create(pos.x + Math.cos(a) * k * r, Math.max(0.2, pos.y + u * r), pos.z + Math.sin(a) * k * r)
    m.to = Vector3.create(pos.x, pos.y, pos.z)
    m.max = m.life = seconds * (0.7 + Math.random() * 0.3)
    m.size = 0.16 + Math.random() * 0.16
    if (VFX.textured) {
      m.size *= VFX.world.mote
      paintSprite(m.e, i % 4 === 0 ? 'spark' : 'glow', color, 1)
    } else Material.setPbrMaterial(m.e, { albedoColor: Color4.create(color.r, color.g, color.b, 1), emissiveColor: color, emissiveIntensity: 2, castShadows: false })
    const t = Transform.getMutable(m.e)
    t.position = m.from
    t.scale = Vector3.create(m.size, m.size, m.size)
  }
}

function paint(e: Entity, c: Color3, emissive: number) {
  if (isStreak(e)) {
    // soft streak; matte things (stone, dust) are darkened because a sprite is always emissive
    paintSprite(e, 'glow', c, 1, emissive < 0.5 ? VFX.world.matte : 1)
    return
  }
  Material.setPbrMaterial(e, { albedoColor: Color4.create(c.r, c.g, c.b, 1), emissiveColor: c, emissiveIntensity: emissive, roughness: 1, metallic: 0, specularIntensity: 0, castShadows: false })
}
function lookAlong(x: number, y: number, z: number): Quaternion {
  const f = Vector3.create(x, y, z)
  return Math.abs(y) > 0.985 ? Quaternion.lookRotation(f, Vector3.Forward()) : Quaternion.lookRotation(f)
}

/** One straight bar through `pos` along the unit direction `d`. */
function bar(pos: V3, d: V3, len: number, th: number, color: Color3, seconds: number) {
  const b = bars[barNext]
  barNext = (barNext + 1) % bars.length
  b.life = b.max = seconds
  b.len = len
  b.th = th
  paint(b.e, color, SHAPE.emissive)
  const t = Transform.getMutable(b.e)
  t.position = Vector3.create(pos.x, pos.y, pos.z)
  t.rotation = lookAlong(d.x, d.y, d.z)
  t.scale = Vector3.create(th, th, len * 0.55)
}
/**
 * A bar lying in the plane that faces the camera, `tiltDeg` away from horizontal: it is seen at its full length from
 * wherever the player stands (a bar pointing at the camera would be a dot). The length is capped by the distance to
 * the camera, so a cut right in front of the player cannot cross the whole screen.
 */
function viewBar(pos: V3, tiltDeg: number, len: number, th: number, color: Color3, seconds: number) {
  const c = camPos()
  let vx = pos.x - c.x
  let vy = pos.y - c.y
  let vz = pos.z - c.z
  const vl = Math.hypot(vx, vy, vz) || 1
  vx /= vl
  vy /= vl
  vz /= vl
  // right = up x view, up' = view x right (left-handed, Y up)
  const rl = Math.hypot(vx, vz) || 1
  const rx = vz / rl
  const rz = -vx / rl
  const ux = vy * rz
  const uy = vz * rx - vx * rz
  const uz = -vy * rx
  const a = (tiltDeg * Math.PI) / 180
  const ca = Math.cos(a)
  const sa = Math.sin(a)
  const k = Math.min(1, (vl * 0.45) / Math.max(0.1, len))
  bar(pos, { x: rx * ca + ux * sa, y: uy * sa, z: rz * ca + uz * sa }, len * k, th * Math.max(0.5, k), color, seconds)
}

/**
 * `count` streaks leaving `pos` in a cone around the unit direction `d` (`spread` 0 = a line, 1 = half sphere).
 * `emissive` 0.25 = matte stone / dust, SHAPE.emissive = energy.
 */
function jet(pos: V3, d: V3, color: Color3, count: number, speed: number, spread: number, grav: number, len: number, life: number, emissive = SHAPE.emissive) {
  for (let i = 0; i < count; i++) {
    const s = streaks[streakNext]
    streakNext = (streakNext + 1) % streaks.length
    let x = d.x + (Math.random() * 2 - 1) * spread
    let y = d.y + (Math.random() * 2 - 1) * spread
    let z = d.z + (Math.random() * 2 - 1) * spread
    const l = Math.hypot(x, y, z) || 1
    const sp = speed * (0.55 + Math.random() * 0.75)
    x = (x / l) * sp
    y = (y / l) * sp
    z = (z / l) * sp
    s.px = pos.x
    s.py = pos.y
    s.pz = pos.z
    s.vx = x
    s.vy = y
    s.vz = z
    s.grav = grav
    s.len = len * (0.6 + Math.random() * 0.8)
    s.w = Math.max(0.05, s.len * 0.22)
    s.life = s.max = life * (0.7 + Math.random() * 0.6)
    paint(s.e, color, emissive)
    const t = Transform.getMutable(s.e)
    t.position = Vector3.create(pos.x, pos.y, pos.z)
    if (sp > 1e-3) t.rotation = lookAlong(x / sp, y / sp, z / sp)
    t.scale = Vector3.create(s.w, s.w, s.len)
  }
}

function drawSeal(s: Seal) {
  const total = SHAPE.sealSnap + SHAPE.sealHold + SHAPE.sealFade
  if (s.age >= total) {
    s.on = false
    for (const e of s.segs) hide(e)
    if (s.ring) hide(s.ring)
    return
  }
  if (s.headId !== 0 && world.heads?.[s.headId]) s.pos = pose.stumpPos(s.headId)
  const u = clamp01(s.age / SHAPE.sealSnap)
  // closes slowly, then SNAPS (ease-in); a short swell on contact; thins away at the end
  const r = s.r1 + SHAPE.sealFrom * (1 - u * u * u)
  const since = s.age - SHAPE.sealSnap
  const swell = since >= 0 ? 1 + 0.9 * clamp01(1 - since / 0.14) : 0.7
  const fade = clamp01((total - s.age) / SHAPE.sealFade)
  const band = SHAPE.sealBand * swell * fade
  const thick = SHAPE.sealThick * swell * fade
  const segLen = 2 * r * Math.tan(Math.PI / SEAL_SEGS) * 1.06
  const spin = s.spin + (since > 0 ? since * 0.5 : 0)
  if (s.ring) {
    // rim of the texture at 86 % of the half size; it closes and fades (shrinks to the stump) with the bars
    const d = ((2 * r) / 0.86) * (0.4 + 0.6 * fade)
    const t = Transform.getMutable(s.ring)
    t.position = Vector3.create(s.pos.x, s.pos.y - SHAPE.sealBand * 0.5, s.pos.z)
    t.scale = Vector3.create(d, d, 1)
  }
  for (let i = 0; i < SEAL_SEGS; i++) {
    const a = spin + (i * Math.PI * 2) / SEAL_SEGS
    const t = Transform.getMutable(s.segs[i])
    t.position = Vector3.create(s.pos.x + Math.cos(a) * r, s.pos.y, s.pos.z + Math.sin(a) * r)
    // local Z along the tangent (-sin a, 0, cos a) = yaw of -a
    t.rotation = Quaternion.fromEulerDegrees(0, (-a * 180) / Math.PI, 0)
    t.scale = Vector3.create(thick, band, segLen)
  }
}
/** The gold ring closes on the stump of `headId` (it follows the stump while the body walks). `scale` = head scale. */
function sealRing(headId: number, pos: V3, scale: number) {
  const s = seals[sealNext]
  sealNext = (sealNext + 1) % seals.length
  s.headId = headId
  s.pos = { x: pos.x, y: pos.y, z: pos.z }
  s.age = 0
  s.on = true
  s.r1 = SHAPE.sealRadius * Math.max(0.6, scale)
  s.spin = Math.random() * Math.PI
  drawSeal(s)
}

function camDistance(pos: V3): number {
  const c = camPos()
  return Math.sqrt((c.x - pos.x) ** 2 + (c.y - pos.y) ** 2 + (c.z - pos.z) ** 2)
}

/**
 * A small coloured glow that swells and vanishes. Replaces kit.flashFx here: lower emissive (keeps its colour in the
 * Explorer) and a size that is capped by the distance to the camera, so it can never cover the screen.
 */
function glow(pos: V3, color: Color3, size: number, seconds: number) {
  const cap = Math.min(FX.flashMaxSize, camDistance(pos) * FX.flashMaxOfDistance)
  const d = Math.min(size, cap)
  if (d < 0.35) return
  const g = glows[glowNext]
  glowNext = (glowNext + 1) % glows.length
  g.life = g.max = seconds
  g.r0 = d * 0.35
  g.r1 = d
  if (VFX.textured) {
    g.r0 *= VFX.world.glow
    g.r1 *= VFX.world.glow
    paintSprite(g.e, 'glow', color, 0.8)
  } else Material.setPbrMaterial(g.e, { albedoColor: Color4.create(color.r, color.g, color.b, 0.34), emissiveColor: color, emissiveIntensity: 0.7, transparencyMode: MaterialTransparencyMode.MTM_ALPHA_BLEND, castShadows: false })
  const t = Transform.getMutable(g.e)
  t.position = Vector3.create(pos.x, pos.y, pos.z)
  t.scale = Vector3.create(g.r0, g.r0, g.r0)
}

/** A short, narrow column of coloured light standing on `pos` (the seal). Skipped when the camera is next to it. */
function pillar(pos: V3, color: Color3, seconds: number) {
  if (camDistance(pos) < FX.pillarMinDistance) return
  const p = pillars[pillarNext]
  pillarNext = (pillarNext + 1) % pillars.length
  p.life = p.max = seconds
  p.width = FX.pillarWidth
  p.height = FX.pillarHeight
  p.base = Vector3.create(pos.x, pos.y, pos.z)
  if (VFX.textured) {
    p.width = FX.pillarWidth * 5
    paintSprite(p.e, 'streak', color, 0.6)
  } else Material.setPbrMaterial(p.e, { albedoColor: Color4.create(color.r, color.g, color.b, 0.3), emissiveColor: color, emissiveIntensity: 0.7, transparencyMode: MaterialTransparencyMode.MTM_ALPHA_BLEND, castShadows: false })
  const t = Transform.getMutable(p.e)
  t.position = Vector3.create(pos.x, pos.y + p.height / 2, pos.z)
  t.scale = Vector3.create(0.02, p.height, 0.02)
}

/** A real light that pops and decays (falls back to nothing on low presets: the emissive fx carry the moment). */
function lightFlash(pos: V3, color: Color3, seconds: number, power = 1) {
  const f = flashes[flashNext]
  flashNext = (flashNext + 1) % flashes.length
  f.life = f.max = seconds
  f.power = power
  Transform.getMutable(f.e).position = Vector3.create(pos.x, pos.y + 1, pos.z)
  const l = LightSource.getMutable(f.e)
  l.color = color
  l.intensity = LIGHT.flash * power
  l.active = true
}

function poolSystem(dt: number) {
  for (const s of shards) {
    if (s.life <= 0) continue
    s.life -= dt
    if (s.life <= 0) {
      hide(s.e)
      continue
    }
    const t = Transform.getMutable(s.e)
    let p = t.position
    if (p.y > 0.09 || s.vel.y > 0) {
      s.vel = Vector3.create(s.vel.x * (1 - 0.6 * dt), s.vel.y - 18 * dt, s.vel.z * (1 - 0.6 * dt))
      p = Vector3.create(p.x + s.vel.x * dt, Math.max(0.08, p.y + s.vel.y * dt), p.z + s.vel.z * dt)
      if (p.y <= 0.08) s.vel = Vector3.Zero()
      t.position = p
    }
    const k = clamp01(s.life / 0.5)
    t.scale = Vector3.create(s.size * k, s.size * 0.25 * k, s.size * 0.8 * k)
  }
  for (const m of motes) {
    if (m.life <= 0) continue
    m.life -= dt
    if (m.life <= 0) {
      hide(m.e)
      continue
    }
    const k = 1 - m.life / m.max
    const e = k * k // accelerate inwards
    const t = Transform.getMutable(m.e)
    t.position = Vector3.lerp(m.from, m.to, e)
    const sz = m.size * (1 - 0.6 * e)
    t.scale = Vector3.create(sz, sz, sz)
  }
  for (const p of pillars) {
    if (p.life <= 0) continue
    p.life -= dt
    if (p.life <= 0) {
      hide(p.e)
      continue
    }
    const k = p.life / p.max
    const w = p.width * (k > 0.8 ? (1 - k) / 0.2 : k / 0.8)
    Transform.getMutable(p.e).scale = Vector3.create(Math.max(0.02, w), p.height, Math.max(0.02, w))
  }
  for (let pass = 0; pass < 2; pass++) {
    for (const q of pass === 0 ? puffs : discs) {
      if (q.life <= 0) continue
      q.life -= dt
      if (q.life <= 0) {
        hide(q.e)
        continue
      }
      const k = 1 - q.life / q.max
      // out fast, then settle; a growing sprite is pulled shut over its last quarter instead of popping off
      let d = q.s0 + (q.s1 - q.s0) * (1 - (1 - k) * (1 - k))
      if (q.s1 > q.s0 && pass === 0 && k > 0.75) d *= (1 - k) / 0.25
      q.y += q.vy * dt
      const t = Transform.getMutable(q.e)
      t.position = Vector3.create(q.x, q.y, q.z)
      t.scale = Vector3.create(d, d, 1)
    }
  }
  for (const g of glows) {
    if (g.life <= 0) continue
    g.life -= dt
    if (g.life <= 0) {
      hide(g.e)
      continue
    }
    const k = 1 - g.life / g.max
    const d = g.r0 + (g.r1 - g.r0) * (1 - (1 - k) * (1 - k))
    Transform.getMutable(g.e).scale = Vector3.create(d, d, d)
  }
  for (const b of bars) {
    if (b.life <= 0) continue
    b.life -= dt
    if (b.life <= 0) {
      hide(b.e)
      continue
    }
    const k = 1 - b.life / b.max
    // shoots out to full length in the first third, thins to nothing
    const th = b.th * (1 - k)
    Transform.getMutable(b.e).scale = Vector3.create(th, th, b.len * (0.55 + 0.45 * clamp01(k * 3)))
  }
  for (const s of streaks) {
    if (s.life <= 0) continue
    s.life -= dt
    if (s.life <= 0) {
      hide(s.e)
      continue
    }
    const drag = Math.max(0, 1 - 2.2 * dt)
    s.vx *= drag
    s.vy = s.vy * drag - s.grav * dt
    s.vz *= drag
    s.px += s.vx * dt
    s.py = Math.max(0.06, s.py + s.vy * dt)
    s.pz += s.vz * dt
    const k = clamp01(s.life / s.max)
    const t = Transform.getMutable(s.e)
    t.position = Vector3.create(s.px, s.py, s.pz)
    t.scale = Vector3.create(s.w * k, s.w * k, s.len * (0.35 + 0.65 * k))
  }
  for (const s of seals) {
    if (!s.on) continue
    s.age += dt
    drawSeal(s)
  }
  for (const f of flashes) {
    if (f.life <= 0) continue
    f.life -= dt
    const l = LightSource.getMutable(f.e)
    if (f.life <= 0) {
      l.intensity = 0
      l.active = false
      continue
    }
    const k = f.life / f.max
    l.intensity = LIGHT.flash * f.power * k * k
  }
}

function resetPools() {
  for (const s of shards) {
    s.life = 0
    hide(s.e)
  }
  for (const m of motes) {
    m.life = 0
    hide(m.e)
  }
  for (const p of pillars) {
    p.life = 0
    hide(p.e)
  }
  for (const g of glows) {
    g.life = 0
    hide(g.e)
  }
  for (const b of bars) {
    b.life = 0
    hide(b.e)
  }
  for (const s of streaks) {
    s.life = 0
    hide(s.e)
  }
  for (const s of seals) {
    s.on = false
    for (const e of s.segs) hide(e)
    if (s.ring) hide(s.ring)
  }
  for (const q of puffs) {
    q.life = 0
    hide(q.e)
  }
  for (const q of discs) {
    q.life = 0
    hide(q.e)
  }
  for (const f of flashes) {
    f.life = 0
    const l = LightSource.getMutable(f.e)
    l.intensity = 0
    l.active = false
  }
}

// ---------------------------------------------------------------------------
// director: session watch, music, state-driven warnings and attack sounds
// ---------------------------------------------------------------------------
let lastSid = -1
let lastPhase = ''
let warned: Record<number, boolean> = {}
/** Melee attack sounds already played, by attack id: 1 = wind-up, 2 = strike. */
let heard: Record<number, number> = {}
let lastHurtRoar = -100
let lastHitSound = -100
let lastCutSound = -100
let warnTick = 0
let heartBeatAt = 0
let musicWant = ''
let musicWantSince = 0
/** The loop this file last asked kit.music for. */
let musicPlaying = ''
/** Wall time of the last hydra/danger sting per level (1, 2): a level that flaps does not sting again at once. */
const lastDangerSting = [-100, -100, -100]
let idleRoarAt = 20
let turnSerial = 0
let walkSerial = 0
/** Wall time until which the body is walking: the walk's footfalls replace the turn's while both run. */
let walkUntil = 0
/** Session ids whose FIRST split was already seen (start / done): the first forced split of a session is staged bigger. */
let firstSplitStartSid = -1
let firstSplitDoneSid = -1
let dangerBeatAt = 0

/**
 * Phase 31b (many heads): the big non-positional sounds of a stump (warning, split) are heard at most once per `gap`
 * seconds each. With three heads that never triggers; with thirty stumps going off together it keeps the mix from
 * turning into one wall of roars (their visuals still play for every stump).
 */
const lastLoud: Record<string, number> = {}
function loudOk(key: string, gap: number): boolean {
  const t = clock()
  if (t - (lastLoud[key] ?? -100) < gap) return false
  lastLoud[key] = t
  return true
}

function ground(p: V3): V3 {
  return { x: p.x, y: 0.05, z: p.z }
}
function me(id: string) {
  return id !== '' && id === world.local.id
}
/** A point `dist` metres in front of the body (whichever way it faces now), `y` up. */
function front(dist: number, y: number): V3 {
  const f = bodyFacing()
  const c = bodyPos()
  return { x: c.x + f.x * dist, y, z: c.z + f.z * dist }
}
/** Above the body's back, where it stands NOW. */
function bodyTop(): V3 {
  const c = bodyPos()
  return { x: c.x, y: 6, z: c.z }
}
/** World position of foot `i` right now (body-local offsets from the body centre: localToWorld adds turn and walk). */
function footPos(i: number): V3 {
  const [ox, oz] = FEET[i % FEET.length]
  return localToWorld({ x: HYDRA.body.x + ox, y: 0.2, z: HYDRA.body.z + oz })
}

function wantedMusic(): [string, number] {
  const s = world.session
  const ph = s?.phase ?? 'LOBBY'
  if (ph === 'LOBBY') return ['hydra/music_low', AUDIO.music.lobby]
  if (ph === 'HEART') return ['hydra/music_low', AUDIO.music.heart]
  if (ph === 'FIGHT') return (s?.danger ?? 0) >= 1 ? ['hydra/music_high', AUDIO.music.high] : ['hydra/music_mid', AUDIO.music.fight]
  return ['', 0] // VICTORY / DEFEAT: the music is cut at once, the stings own the moment
}

/**
 * Melee tells and strikes (bite, tail sweep, neck sweep). Driven from the attack RECORDS, not from a timer started at
 * the event, so the snap lands with the animation on every client (and a missing record at event time costs nothing).
 */
function meleeSounds() {
  const attacks = world.attacks ?? {}
  const st = now()
  for (const k in attacks) {
    const a = attacks[k]
    if (!a) continue
    if (a.kind !== 'bite' && a.kind !== 'tailSweep' && a.kind !== 'neckSweep' && a.kind !== 'claw') continue
    const stage = heard[a.id] ?? 0
    if (stage >= 2) continue
    if (a.interruptedAt > 0) {
      heard[a.id] = 2 // broken during the wind-up: no snap, no whoosh
      continue
    }
    const strikeAt = a.start + a.windup
    const claw = a.kind === 'claw'
    const tail = a.kind === 'tailSweep' || claw
    if (stage === 0) {
      heard[a.id] = 1
      if (st < strikeAt - 0.25) {
        const from = claw ? a.targetPos : tail ? localToWorld(HYDRA.tail.base) : pose.headPos(a.headId) ?? bodyTop()
        sfx(tail ? 'hydra/tail_windup' : 'hydra/bite_windup', from, AUDIO.tell, tail ? 1 : 0.94 + ((a.seed >>> 3) % 5) * 0.035)
      }
      continue
    }
    // bite: the jaws close when the head ARRIVES (35% into `active`); sweeps: the air moves as the strike begins
    const hitAt = a.kind === 'bite' ? strikeAt + a.active * 0.35 - 0.04 : claw ? strikeAt + HYDRA.claw.slamAt - 0.03 : strikeAt - 0.06
    if (st < hitAt) continue
    heard[a.id] = 2
    if (st > hitAt + 0.5) continue // seen too late (late join / long frame): stay silent rather than be wrong
    if (a.kind === 'bite') {
      sfx('hydra/bite_snap', a.targetPos, AUDIO.strike, 0.95 + ((a.seed >>> 5) % 4) * 0.04)
      burst({ x: a.targetPos.x, y: 0.3, z: a.targetPos.z }, DUST, 6, 4, 0.18)
    } else if (claw) {
      sfx('hydra/stomp_slam', a.targetPos, AUDIO.strike * 0.8, 1.3)
    } else if (tail) {
      sfx('hydra/tail_whoosh', localToWorld(HYDRA.tail.base), AUDIO.strike, 1)
    } else {
      sfx('hydra/tail_whoosh', pose.headPos(a.headId) ?? a.targetPos, AUDIO.strike * 0.8, 1.35)
    }
  }
}

function directorSystem(dt: number) {
  const s = world.session
  const sid = s?.id ?? 0
  const ph = s?.phase ?? 'LOBBY'
  const t = clock()
  if (sid !== lastSid) {
    lastSid = sid
    // the awakening is scheduled from sessionStart, which may arrive a frame before the session record does
    timers = timers.filter((x) => x.keep === sid)
    warned = {}
    heard = {}
    turnSerial++
    walkSerial++
    walkUntil = 0
    resetPools()
    resetFx()
    lastHurtRoar = -100
    heartBeatAt = 0
    lastDangerSting[1] = lastDangerSting[2] = -100
    stopLong()
  }
  if (ph !== lastPhase) {
    lastPhase = ph
    // the finale's long clips belong to VICTORY only (FIGHT AGAIN / back to the lobby cuts them)
    if (ph !== 'VICTORY') stopLong()
    if (ph === 'LOBBY' || ph === 'VICTORY' || ph === 'DEFEAT') {
      warned = {}
      heard = {}
      turnSerial++
      walkSerial++
      walkUntil = 0
    }
    idleRoarAt = t + 14
  }
  // timers
  if (timers.length > 0) {
    const due = timers.filter((x) => x.at <= t)
    if (due.length > 0) {
      timers = timers.filter((x) => x.at > t)
      for (const d of due) {
        try {
          d.fn()
        } catch (err) {
          console.error('[hydra] world timer threw', err)
        }
      }
    }
  }
  // music follows the phase at once and the danger level after a short hold (no flapping)
  const [want, vol] = wantedMusic()
  if (want !== musicWant) {
    musicWant = want
    musicWantSince = t
  }
  // Phase 31 (W4): up at once (musicHold), DOWN only after the danger has stayed away for musicCalmHold - a long
  // fight that hovers around 6 / 7 projected heads must not restart the loops every few seconds.
  const calming = ph === 'FIGHT' && musicPlaying === 'hydra/music_high' && musicWant === 'hydra/music_mid'
  if (ph !== 'FIGHT' || t - musicWantSince >= (calming ? AUDIO.musicCalmHold : AUDIO.musicHold)) {
    music(musicWant, vol)
    musicPlaying = musicWant
  }

  if (ph === 'FIGHT') {
    // regeneration about to finish: one warning sound + ground ring per sealable stump when 3 s are left
    // (this replaces the centre-screen "REGENERATION IMMINENT" line of Phase 25: the world tells it)
    // Phase 31b: looked at 4 times a second, not every frame (with 96 heads there are ~200 head records; the warning
    // has a 3 s window, so nothing is lost)
    warnTick -= dt
    if (warnTick <= 0) {
      warnTick = 0.25
      const heads = world.heads ?? {}
      const st = now()
      for (const k in heads) {
        const h = heads[k]
        if (!h || warned[h.id] || !isSealable(h)) continue
        const left = h.regenEnd - st
        if (left > 0 && left <= 3) {
          warned[h.id] = true
          const sp = pose.stumpPos(h.id)
          const loud = loudOk('regen_warn', 0.9)
          if (loud) bigSfx('hydra/regen_warn', undefined, 0.8) // not positional: this cue must be heard from anywhere
          ringFx(ground(sp), 3.2, elementColor3(h.element), 0.7)
          // many stumps running out in the same quarter second share the small mote pool: only the one that is heard pulls motes
          if (loud) implode(sp, elementColor3(h.element), 6, 2.4, 0.7)
        }
      }
    }
    meleeSounds()
    // danger 2: the hydra is close to outgrowing the fight. A quiet heartbeat from the body and a few red motes drawn
    // into its back; nothing on the floor (red on the floor means "an attack lands here").
    if ((s?.danger ?? 0) >= 2 && t >= dangerBeatAt) {
      dangerBeatAt = t + CINE.dangerBeatEvery
      const top = bodyTop()
      sfx('hydra/heart_beat', top, CINE.dangerBeatVolume, 0.85)
      implode(top, RED, 4, 3.2, 0.8)
    }
  } else if (ph === 'HEART') {
    if (t >= heartBeatAt) {
      // Phase 31: the beat quickens and rises with every seal that is set (0 / 1 / 2)
      const n = RITE.enabled ? Math.max(0, Math.min(2, heartCount())) : 0
      heartBeatAt = t + RITE.beatEvery[n]
      sfx('hydra/heart_beat', undefined, 0.8, RITE.beatPitch[n])
      glow(heartAt(), RED, HYDRA.heartRadius * 1.7, 0.35)
    }
  } else if (ph === 'LOBBY') {
    // the hydra waits: a distant roar now and then so the start screen is not dead
    if (t >= idleRoarAt) {
      idleRoarAt = t + 22 + Math.random() * 10
      bigSfx('hydra/hydra_roar', front(6, 8), 0.5, 0.9)
    }
  }
  poolSystem(dt)
}

// ---------------------------------------------------------------------------
// events
// ---------------------------------------------------------------------------
/** Body-local foot offsets from HYDRA.body (front-left, back-right, front-right, back-left). */
const FEET: [number, number][] = [
  [-3.4, -3.6],
  [3.4, 3.8],
  [3.4, -3.6],
  [-3.4, 3.8]
]

const UP: V3 = { x: 0, y: 1, z: 0 }
const DOWN: V3 = { x: 0, y: -1, z: 0 }

/** Heavy dust at a foot / under the body: a ring on the floor and matte stone chips hopping up. */
function dustHit(p: V3, radius: number, chips: number) {
  ringFx(ground(p), radius, DUST, 0.5)
  burst({ x: p.x, y: 0.25, z: p.z }, DUST, 5, 3.2, 0.2)
  if (chips > 0) jet({ x: p.x, y: 0.2, z: p.z }, UP, STONE, chips, 5, 0.8, 16, 0.3, 0.7, 0.25)
  dustPuff(p, radius * 0.9)
}
/** Stone shaken loose high up around the hydra: matte chips falling in front of the gate. */
function rubble(count: number) {
  const c = bodyPos()
  for (let i = 0; i < count; i++) {
    const a = Math.random() * Math.PI * 2
    const r = 7 + Math.random() * 4
    jet({ x: c.x + Math.cos(a) * r, y: 9 + Math.random() * 3, z: c.z + Math.sin(a) * r }, DOWN, STONE, 3, 3, 0.25, 14, 0.45, 1.5, 0.25)
  }
}
/**
 * The three original heads roar one after the other (fire, frost, storm): the element breath leaves each mouth as a
 * short jet. `pitch` > 1 = smaller relatives. Sounds: hydra/roar_<element> when CINE.roarPerElement, with the common
 * roar underneath; otherwise the common roar alone.
 */
function roarAll(volume: number, keep = -1, pitch = 1) {
  bigSfx('hydra/hydra_roar', undefined, CINE.roarPerElement ? volume * 0.45 : volume, pitch)
  ELEMENTS.forEach((el, i) => {
    after(i * CINE.roarStagger, () => {
      if (CINE.roarPerElement) bigSfx(`hydra/roar_${el}`, undefined, volume, pitch)
      const heads = world.heads ?? {}
      for (const k in heads) {
        const h = heads[k]
        if (!h || h.element !== el) continue
        const m = pose.mouthPos(h.id)
        if (!m) continue
        jet(m, pose.headForward(h.id), elementColor3(el), 5, 11, 0.3, 0, 0.6, 0.32)
        break // one jet per element: the pool is small and ten heads may be up
      }
    }, keep)
  })
}

/**
 * AWAKENING (sessionStart{intro:true}), world side only; the hydra's own motion is src/hydra's, on the same clock:
 *   0.0  hydra/awaken (stone rumble), dust creeps out from under the sleeping body, first stones fall
 *   0.4 / 0.8 / 1.2  an eye opens (fire, frost, storm): a few sparks of that element at that head
 *   1.25-2.3  it rises: four heavy footfalls with dust, more stones fall
 *   2.4  the roar: seal circle flares gold once and breaks outwards as dust, pale light, three element jets
 * Retry (intro:false): one roar and one dust ring after 0.3 s.
 */
function stageAwakening(sid: number) {
  const A = (t: number, fn: () => void) => after(t, fn, sid)
  A(0.05, () => {
    bigSfx('hydra/awaken', undefined, 1)
    const c = bodyPos()
    ringFx({ x: c.x, y: 0.05, z: c.z }, 6, DUST, 1.3)
    rubble(2)
  })
  CINE.eyes.forEach((at, i) => {
    A(at, () => {
      const hp = pose.headPos(i + 1)
      if (hp) burst(hp, elementColor3(ELEMENTS[i]), 4, 2.2, 0.13, 0)
    })
  })
  for (let i = 0; i < 4; i++) {
    A(CINE.riseAt + i * 0.27, () => {
      const p = footPos(i)
      sfx('hydra/body_step', p, AUDIO.step, i % 2 === 0 ? 0.82 : 0.9)
      dustHit(p, 2.6, 2)
    })
  }
  A(1.6, () => rubble(3))
  A(2.1, () => rubble(2))
  A(CINE.roarAt, () => {
    roarAll(0.95, sid)
    // the seal that held it: one gold flare of the circle at its home, then only dust
    ringFx({ x: HYDRA.body.x, y: 0.05, z: HYDRA.body.z }, 11, SEALGOLD, 0.8)
    lightFlash(front(6, 7), PALE, 1.0, 0.9)
  })
  A(CINE.roarAt + 0.3, () => {
    const c = bodyPos()
    ringFx({ x: c.x, y: 0.05, z: c.z }, 15, DUST, 1.1)
    rubble(3)
  })
}

function initEvents() {
  onEvent('sessionStart', (e) => {
    // this session's first split has not happened yet (ids are compared, nothing to reset)
    if (e.intro) stageAwakening(e.sessionId)
    else {
      after(CINE.retryRoarAt, () => {
        bigSfx('hydra/hydra_roar', undefined, 0.85)
        lightFlash(front(8, 8), WHITE, 0.8, 0.5)
        const c = bodyPos()
        ringFx({ x: c.x, y: 0.05, z: c.z }, 8, DUST, 0.7)
      }, e.sessionId)
    }
  })

  onEvent('headHit', (e) => {
    const col = elementColor3(e.element)
    const t = clock()
    const mine = me(e.by)
    if (e.chained) {
      // lightning jumping on: a few sparks at the head it reached (the arc itself is drawn by src/player)
      burst(e.pos, col, mine ? 4 : 6, 6, 0.14, 6)
      return
    }
    if (!mine) {
      // another player's hit; my own contact fx are drawn by src/player at the moment of contact
      burst(e.pos, col, e.zone === 'neck' ? (e.exposed ? 10 : 6) : 4, e.exposed ? 8 : 6, e.exposed ? 0.22 : 0.17)
      if (e.zone === 'neck') burst(e.pos, BLOOD, 3, 4, 0.15)
    }
    if (t - lastHitSound > 0.06) {
      lastHitSound = t
      sfx(e.zone === 'neck' ? 'hydra/neck_hit' : 'hydra/head_hit', mine ? undefined : e.pos, mine ? 0.75 : 0.9, 0.92 + Math.random() * 0.16)
    }
    // the hydra complains about solid hits, not about every scratch
    if ((e.exposed || e.dmg >= 16) && e.hp > 0 && t - lastHurtRoar > 2.4) {
      lastHurtRoar = t
      sfx('hydra/hydra_hurt', e.pos, 0.8, 0.9 + Math.random() * 0.25)
    }
  })

  onEvent('headSevered', (e) => {
    const col = elementColor3(e.element)
    // SEVER, the strongest contact: frame 1 = one long white CUT LINE through the neck (the only effect that draws a
    // line across the screen) + light pop; then the element GUSHES out of the stump along the neck it lost, scale
    // plates fly; the head lands with dust and stone chips; the essence rises out of it with a small flourish.
    const cut = { ...e.cutPos }
    const tilt = (Math.random() < 0.5 ? -1 : 1) * (12 + Math.random() * 22)
    viewBar(cut, tilt, SHAPE.cutLength, SHAPE.cutThickness, WHITE, SHAPE.cutSeconds)
    glow(cut, col, 2.6, 0.4)
    puff(cut, 'spark', WHITE, 3.4, 0, 0.18, 1)
    puff(cut, 'smoke', BLOOD, 1.0, 2.6, 0.55, 0.7, 0.6, 0.7)
    lightFlash(cut, col, 0.8, 1.15)
    // gush: along the neck that is gone (cut -> where the head was), lifted a little
    let gx = e.headPos.x - cut.x
    let gy = e.headPos.y - cut.y + 1.5
    let gz = e.headPos.z - cut.z
    const gl = Math.hypot(gx, gy, gz) || 1
    gx /= gl
    gy /= gl
    gz /= gl
    const gush = { x: gx, y: gy, z: gz }
    jet(cut, gush, col, 9, 12, 0.3, 14, 0.7, 0.6)
    burst(cut, BLOOD, 10, 7, 0.24)
    throwShards(cut, 9, 6.5)
    bigSfx('hydra/sever', undefined, 1)
    lastHurtRoar = clock()
    lastHitSound = clock() + 0.2 // the sever owns this moment: no ordinary hit sound on top of it
    after(0.14, () => {
      // second spurt, and the after-image of the cut in the head's colour (thin, same tilt)
      jet(cut, gush, col, 5, 8, 0.45, 16, 0.5, 0.5)
      viewBar(cut, tilt, SHAPE.cutLength * 0.7, SHAPE.cutThickness * 0.5, col, 0.22)
      // Phase 31b (Wb3): no ring here any more. A CUT is a LINE and a gush; an opening ring in the head's colour is
      // the SPLIT's shape and a closing gold ring the SEAL's - the three must not share a silhouette.
    })
    const drop = { ...e.dropPos }
    after(AUDIO.thudDelay, () => {
      sfx('hydra/head_thud', drop, 1)
      dustHit(drop, 3.6, 5)
      disc({ x: drop.x, y: 0.12, z: drop.z }, 'ring', DUST, 1, 5, 0.45, 0.8, 0.8)
      puff({ x: drop.x, y: 1.1, z: drop.z }, 'smoke', DUST, 1.2, 2.6, 1.0, 0.55, 1.4, 0.7)
      throwShards({ x: drop.x, y: 0.4, z: drop.z }, 3, 3.2)
    })
    after(AUDIO.thudDelay + 0.35, () => {
      // the essence rises out of the fallen head: a thin line of its colour going UP (not a floor mark) + the sound
      sfx('hydra/orb_spawn', drop, 1)
      jet({ x: drop.x, y: 0.4, z: drop.z }, UP, col, 5, 4.5, 0.18, -2, 0.45, 0.6)
      puff({ x: drop.x, y: 0.9, z: drop.z }, 'spark', col, 2.2, 0, 0.3, 1)
    })
  })

  onEvent('regenStart', (e) => {
    const h = world.heads?.[e.headId]
    if (!h) return
    const sp = pose.stumpPos(e.headId)
    sfx('hydra/stump_writhe', sp, 1)
    implode(sp, e.forced ? WHITE : elementColor3(h.element), 8, 3, 0.9)
  })

  onEvent('stumpResisted', (e) => {
    if (e.reason === 'early' || e.reason === 'late') return
    // refused: dull, small, nothing bright. For a wrong / missing element the ring shows the colour that WOULD seal it.
    burst(e.pos, DULL, 6, 3, 0.14)
    if (e.reason === 'wrong' || e.reason === 'none') ringFx(e.pos, 1.3, elementColor3(e.need), 0.35)
    sfx('hydra/resist', me(e.by) ? undefined : e.pos, me(e.by) ? 0.9 : 0.8, e.reason === 'forced' ? 0.9 : 1.1)
  })

  onEvent('stumpSealed', (e) => {
    const neck = elementColor3(e.element)
    const h = world.heads?.[e.headId]
    // SEAL = the curse on this neck breaks. Gold, and only gold: a ring closes on the stump, snaps shut and stays for
    // a breath; the NECK's own element light falls out of it and dies; a grey puff; the bell. No blade colour, no
    // burst outwards: it must not look like a hit.
    const pos = { ...e.pos }
    sealRing(e.headId, pos, h?.scale ?? 1)
    bigSfx('hydra/seal', undefined, 1)
    lightFlash(pos, SEALGOLD, 1.2, 1.1)
    // the element light pours out downwards while the ring closes
    jet(pos, DOWN, neck, 8, 5, 0.5, 9, 0.5, 0.7)
    after(SHAPE.sealSnap, () => {
      const at = h ? pose.stumpPos(e.headId) : pos
      glow(at, SEALGOLD, 2.0, 0.3)
      // the curse is cut (gold star), the stump turns to stone (a grey ring rolling out from it + a stone puff)
      puff(at, 'spark', SEALGOLD, 3.6, 0, 0.26, 1)
      disc(at, 'ring', STONE, 2.2, 7, 0.55, 0.85, 0.85)
      puff({ x: at.x, y: at.y + 0.3, z: at.z }, 'smoke', STONE, 1.2, 3, 0.9, 0.6, 0.7, 0.8)
      burst(at, DULL, 8, 3.5, 0.16)
      ringFx(ground(at), 5, SEALGOLD, 0.7)
    })
    after(0.3, () => sfx('hydra/hydra_hurt', pos, 1, 0.8))
    after(0.55, () => {
      const at = h ? pose.stumpPos(e.headId) : pos
      // the last of its light: a few dying embers sinking, then nothing
      jet(at, DOWN, neck, 3, 2, 0.6, 5, 0.3, 0.8, 0.8)
    })
    lastHurtRoar = clock() + 1
  })

  onEvent('splitStart', (e) => {
    const h = world.heads?.[e.headId]
    const col = h ? elementColor3(h.element) : RED
    const first = e.sid !== firstSplitStartSid
    firstSplitStartSid = e.sid
    // the regrowth gathers: motes streaming INTO the stump (first split of the session: three waves, a light that
    // builds, the big sound on top)
    if (first || loudOk('split_grow', 0.45)) bigSfx('hydra/split_grow', undefined, 0.95)
    implode(e.pos, col, 16, 5, 1.1)
    const pos = { ...e.pos }
    after(0.45, () => implode(pos, col, 12, 4, 0.75))
    if (first) {
      bigSfx('hydra/first_split', undefined, 1)
      lightFlash(pos, col, 1.6, 0.6)
      after(0.85, () => implode(pos, col, 14, 6.5, 0.7))
    }
  })

  onEvent('splitDone', (e) => {
    const h = world.heads?.[e.headId]
    const p = pose.stumpPos(e.headId)
    const col = h ? elementColor3(h.element) : RED
    const first = e.sid !== firstSplitDoneSid
    firstSplitDoneSid = e.sid
    if (first || loudOk('split_roar', 0.45)) bigSfx('hydra/split_roar', undefined, 0.95)
    glow(p, col, 3.0, 0.4)
    puff(p, 'spark', col, first ? 4.5 : 3.2, 0, 0.3, 1)
    disc(p, 'ring', col, 1, first ? 8 : 5.5, 0.45, 0.85)
    lightFlash(p, col, first ? 1.4 : 0.9, first ? 1.4 : 1)
    // TWO jets forking out of one stump: "one falls, two rise" in a single shape
    const f = bodyFacing()
    const side = { x: -f.z, y: 0, z: f.x }
    for (const sgn of [-1, 1]) {
      const d = { x: side.x * sgn * 0.6 + f.x * 0.25, y: 0.75, z: side.z * sgn * 0.6 + f.z * 0.25 }
      jet(p, d, col, first ? 7 : 4, first ? 13 : 10, 0.22, 6, 0.7, 0.5)
    }
    burst(p, BLOOD, 8, 6, 0.22)
    throwShards(p, first ? 9 : 6, 5)
    ringFx(ground(p), first ? 9 : 6, col, 0.7)
    if (first) {
      // both children roar (smaller, higher voices than the originals), a second wave on the floor
      const el = h?.element
      const voice = CINE.roarPerElement && el ? `hydra/roar_${el}` : 'hydra/hydra_roar'
      after(0.2, () => bigSfx(voice, undefined, 0.8, 1.22))
      after(0.5, () => bigSfx(voice, undefined, 0.8, 1.36))
      after(0.3, () => {
        const at = pose.stumpPos(e.headId)
        ringFx(ground(at), 13, col, 0.9)
        for (const id of e.children) {
          const hp = pose.headPos(id)
          if (hp) burst(hp, col, 6, 5, 0.18)
        }
      })
    }
  })

  onEvent('bodyTurn', (e) => {
    // the body turns in place: heavy alternating footfalls for as long as the turn lasts
    const serial = ++turnSerial
    const steps = Math.max(2, Math.min(7, Math.round(e.seconds / FX.stepEvery)))
    for (let i = 0; i < steps; i++) {
      after(0.12 + i * FX.stepEvery, () => {
        if (serial !== turnSerial || clock() < walkUntil) return
        const p = footPos(i)
        sfx('hydra/body_step', p, AUDIO.step, i % 2 === 0 ? 0.92 : 1.04)
        burst(p, DUST, 5, 3.2, 0.2)
        ringFx(ground(p), 2.2, DUST, 0.35)
      })
    }
  })

  onEvent('bodyMove', (e) => {
    // the body WALKS: one heavy footfall per step for as long as it moves, each where that foot is at that moment
    // (footPos reads the live body position), a dust ring under it and a little dust kicked back along the path.
    const serial = ++walkSerial
    const seconds = Math.max(0.3, Math.min(8, e.seconds))
    const from = bodyPos()
    const dx = e.x - from.x
    const dz = e.z - from.z
    const len = Math.sqrt(dx * dx + dz * dz)
    if (!(len >= 0.15)) return
    walkUntil = clock() + seconds
    const steps = Math.max(2, Math.min(10, Math.round(seconds / FX.walkStepEvery)))
    for (let i = 0; i < steps; i++) {
      after(0.1 + (i * (seconds - 0.1)) / steps, () => {
        if (serial !== walkSerial) return
        const p = footPos(i)
        sfx('hydra/body_walk', p, AUDIO.walk, i % 2 === 0 ? 0.94 : 1.05)
        ringFx(ground(p), 2.8, DUST, 0.45)
        burst(p, DUST, 6, 3.4, 0.22)
        // kicked back against the walk direction
        burst({ x: p.x - (dx / len) * 0.9, y: 0.25, z: p.z - (dz / len) * 0.9 }, DUST, 3, 2, 0.26, 5)
      })
    }
    // it settles: one wide dust ring under the body when it arrives
    after(seconds + 0.05, () => {
      if (serial !== walkSerial) return
      const c = bodyPos()
      ringFx({ x: c.x, y: 0.05, z: c.z }, 7.5, DUST, 0.6)
    })
  })

  onEvent('attackInterrupted', (e) => {
    // a wind-up was BROKEN by the players: a crack and a choked shriek, a pale burst and a short pale flash at the
    // head. Pale on purpose: no element, no danger red - it must not look like an attack going off.
    const mine = me(e.by)
    const p = { ...e.pos }
    sfx('hydra/interrupt', mine ? undefined : p, mine ? 1 : 0.9)
    // the shape of "cancelled": a pale X struck through the head, nothing else as bright
    viewBar(p, 45, SHAPE.crossLength, SHAPE.crossThickness, PALE, SHAPE.crossSeconds)
    viewBar(p, -45, SHAPE.crossLength, SHAPE.crossThickness, PALE, SHAPE.crossSeconds)
    lightFlash(p, PALE, 0.35, 0.7)
    puff(p, 'ring', PALE, 0.8, 3.2, 0.24, 0.9)
    puff(p, 'smoke', DULL, 0.9, 2.2, 0.5, 0.5, 0.5, 0.8)
    ringFx(p, 2.4, PALE, 0.28)
    burst(p, DULL, 8, 6, 0.18)
    throwShards(p, 3, 4)
    heard[e.attackId] = 2 // a broken bite / sweep never plays its strike sound
    lastHurtRoar = clock() + 0.6 // the shriek is in the sound: no hurt roar on top
  })

  onEvent('dangerChanged', (e) => {
    if (e.level === 0) return
    // Phase 31 (W4): the same level reached again within dangerStingGap seconds stays quiet (the lights, the seal
    // and the stones still show it): in a long fight the count crosses 6 / 7 and 9 / 10 many times
    const lv = e.level === 2 ? 2 : 1
    const tNow = clock()
    if (tNow - lastDangerSting[lv] < AUDIO.dangerStingGap) return
    lastDangerSting[lv] = tNow
    bigSfx('hydra/danger', undefined, e.level === 2 ? 1 : 0.8)
    if (e.level === 2) {
      after(0.5, () => bigSfx('hydra/hydra_roar', undefined, 0.8, 1.1))
      lightFlash(front(6, 10), RED, 1.2, 0.8)
      dangerBeatAt = clock() + 2.2
    }
  })

  onEvent('essenceAbsorbed', (e) => {
    const p = world.players?.[e.by]?.pos
    if (!p || me(e.by)) return
    // another player took an element: a small flare at them so the team sees it (the owner gets src/player's flourish)
    glow({ x: p.x, y: p.y + 1.2, z: p.z }, elementColor3(e.element), 1.8, 0.35)
  })

  // HEART EXPOSED: every head is gone. The body gives up in three beats (src/hydra animates them on the same clock),
  // then the heart shows:
  //   0.0  hydra/heart_expose; 0.1 the last roar (low, falling)    0.9  the front legs buckle: two thuds, dust
  //   1.5  the body settles: one wide dust ring, stones             2.0  the heart: red light, motes drawn into it,
  //   2.5  its beat starts (directorSystem)                              one red ring ON THE HEART (not on the floor)
  onEvent('heartExposed', (e) => {
    const sid = e.sid
    const A = (t: number, fn: () => void) => after(t, fn, sid)
    bigSfx('hydra/heart_expose', undefined, 1)
    heartBeatAt = clock() + CINE.heartRevealAt + 0.5
    A(CINE.heartRoarAt, () => bigSfx('hydra/hydra_roar', undefined, 0.85, 0.76))
    for (let i = 0; i < 2; i++) {
      A(CINE.heartBuckleAt + i * 0.16, () => {
        const p = footPos(i === 0 ? 0 : 2)
        sfx('hydra/body_step', p, AUDIO.step, 0.8)
        dustHit(p, 2.8, 3)
      })
    }
    A(CINE.heartSettleAt, () => {
      const c = bodyPos()
      sfx('hydra/body_walk', { x: c.x, y: 1, z: c.z }, 1, 0.72)
      ringFx({ x: c.x, y: 0.05, z: c.z }, 9, DUST, 0.9)
      dustHit(front(4, 0), 3, 5)
      rubble(2)
    })
    A(CINE.heartRevealAt, () => {
      const p = heartAt()
      glow(p, RED, 3.0, 0.7)
      puff(p, 'ring', RED, 0.6, 4, 0.5, 0.85)
      lightFlash(p, RED, 1.4, 1)
      ringFx(p, 3.2, RED, 0.6)
      implode(p, RED, 18, 6, 1.0)
    })
    if (RITE.enabled) {
      // Phase 31: the three essences of the rite stand in front of the heart (the host set them with this event;
      // rite.ts opens a sigil under each). One after the other they announce themselves: a rising chime at the orb
      // and a thin line of its colour going up - fire, frost, storm, each a step higher.
      ELEMENTS.forEach((el, i) => {
        A(CINE.heartRevealAt + 0.45 + i * 0.22, () => {
          const essences = world.essences ?? {}
          for (const k in essences) {
            const o = essences[k]
            if (!o || o.headId !== 0 || o.ownerId !== '' || o.element !== el || !o.pos || !isFinite(o.pos.x) || !isFinite(o.pos.z)) continue
            const col = elementColor3(el)
            sfx('hydra/orb_spawn', { x: o.pos.x, y: 1.5, z: o.pos.z }, 0.85, 0.9 + 0.12 * i)
            jet({ x: o.pos.x, y: 0.3, z: o.pos.z }, UP, col, 5, 5, 0.15, -2, 0.5, 0.7)
            ringFx({ x: o.pos.x, y: 0.05, z: o.pos.z }, 2.6, col, 0.5)
            break
          }
        })
      })
    }
  })

  // Phase 31 INTERCEPT, heard by everybody: a slash cut a fire bomb / an ice shard out of the air - the slice and the
  // fizzle of what it cut (fire dies with a sizzle, frost breaks like glass). Sound only: the sliced halves are drawn
  // by src/attacks; the shooter's own hit tick and sparks are src/player's (it leaves this layer to the world: see
  // player/tuning.ts `sound2Volume: 0`), so for my own cut it is not positional and a little quieter.
  onEvent('projectileCut', (e) => {
    const t = clock()
    if (t - lastCutSound < 0.05) return
    lastCutSound = t
    const mine = me(e.by)
    const ice = e.kind === 'iceShard' || e.element === 'ice'
    const at = !mine && e.pos && isFinite(e.pos.x) && isFinite(e.pos.y) && isFinite(e.pos.z) ? e.pos : undefined
    sfx(ice ? 'hydra/cut_ice' : 'hydra/cut_fire', at, mine ? 0.75 : 0.9, 0.94 + Math.random() * 0.12)
  })

  // Phase 31 HEART RITE, one seal set (count 1..3). The world answers in that ELEMENT: a shock ring on the heart and
  // over the floor, a light pop, the whole sky leaning to its colour for a breath, and the tone hydra/heart_seal_<n>
  // (each one a step higher: D - F# - A, the chord of the victory theme). The gold ring of "sealed" - the shape the
  // player knows from the stumps - closes on the heart. The beat comes back faster (directorSystem). The third seal
  // is followed by `victory` in the same tick: its handler below takes over from here.
  onEvent('heartStruck', (e) => {
    if (!RITE.enabled) return
    const sid = e.sid
    const n = Math.max(1, Math.min(3, Math.round(e.count) || 1))
    const col = elementColor3(e.element)
    const hp = heartAt()
    bigSfx(`hydra/heart_seal_${n}`, undefined, 1)
    puff(hp, 'spark', WHITE, 2.4 + 0.5 * n, 0, 0.2, 1)
    puff(hp, 'ring', col, 0.8, 4.5 + n, 0.45, 0.9)
    glow(hp, col, 2.6, 0.45)
    ringFx(ground(hp), RITE.shockRadius[n - 1], col, 0.9)
    lightFlash(hp, col, 1.1, 1 + 0.15 * n)
    skyPulse(col, RITE.skyPulse, RITE.skyPulseSeconds)
    if (RITE.goldRing) sealRing(0, hp, (HYDRA.heartRadius * 1.2) / SHAPE.sealRadius)
    // the element is driven through the heart: a short jet out of the chest
    const f = bodyFacing()
    jet(hp, { x: f.x, y: 0.5, z: f.z }, col, 7, 9, 0.6, 10, 0.5, 0.6)
    heartBeatAt = clock() + 0.45
    lastHurtRoar = clock() + 1
    if (n < 3) after(0.3, () => sfx('hydra/hydra_hurt', heartAt(), 0.9, 0.7 + 0.07 * n), sid)
  })

  // A slash that does nothing to the heart (plain blade, or that element's seal is already set): a dead knock and
  // grey dust at the point of the hit. Nothing bright, nothing coloured, no ring: clearly "that did nothing".
  // (The striker's own clank is src/player's, the reason is on the HUD.)
  onEvent('heartResisted', (e) => {
    if (!RITE.enabled) return
    const mine = me(e.by)
    const p = e.pos && isFinite(e.pos.x) && isFinite(e.pos.y) && isFinite(e.pos.z) ? { x: e.pos.x, y: e.pos.y, z: e.pos.z } : heartAt()
    // my own strike: src/player already threw the grey sparks and plays its clank; the world adds the dead thud under it
    if (!mine) burst(p, DULL, 6, 3, 0.13)
    puff(p, 'smoke', DULL, 0.5, 1.5, 0.45, 0.5, 0.4, 0.7)
    sfx('hydra/heart_resist', mine ? undefined : p, mine ? 0.55 : 0.9, e.reason === 'none' ? 0.92 : 1.05)
  })

  // VICTORY = the finale (Phase 31, tuning.ts FINALE; over before HYDRA.finaleSeconds, the card waits for that).
  // The music is cut (wantedMusic).
  //   0.0      the last cut: two white lines CROSS on the heart (hydra/heart_burst); the three colours RUSH INTO it -
  //            motes of fire, frost and storm from all round, and one line of each colour from its place on the
  //            rite arc, low over the floor
  //   burstAt  the WHITE-GOLD BURST: the heart goes - red shards and dark plates out, gold up; two light pops, the
  //            whole sky flares white-gold once (arena.skyPulse); hydra/release; the body sags with a last thud
  //   stingAt  the victory theme        dawnAt  the NIGHT BREAKS: arena.ts turns sky, fog, sun and lights from the
  //            storm night into a clear dawn over dawnSeconds (hydra/dawn underneath); slow gold rings roll out
  //            over the floor; rite.ts lets embers rise for as long as the scene stays in VICTORY.
  // FINALE.enabled = false: the Phase 30 timing (burst at once, sting at 0.9 s, the night stays).
  onEvent('victory', (e) => {
    const sid = e.sid
    const A = (t: number, fn: () => void) => after(t, fn, sid)
    const fin = FINALE.enabled
    const burstAt = fin ? FINALE.burstAt : 0
    const p = heartAt()
    bigSfx('hydra/heart_burst', undefined, 1)
    viewBar(p, 38, SHAPE.cutLength, SHAPE.cutThickness, WHITE, 0.18)
    viewBar(p, -38, SHAPE.cutLength, SHAPE.cutThickness, WHITE, 0.18)
    glow(p, RED, 3.0, 0.35)
    puff(p, 'spark', WHITE, 5, 0, 0.3, 1)
    puff(p, 'ring', RED, 0.8, 4.5, 0.4, 0.9)
    if (fin) {
      ELEMENTS.forEach((el, i) => {
        A(0.04 + i * 0.12, () => {
          const at = heartAt()
          const col = elementColor3(el)
          implode(at, col, 9, 8, Math.max(0.3, FINALE.burstAt - 0.08 - i * 0.12))
          // from where that element's orb stood (the host's rite arc: fire on the hydra's right, storm on its left)
          const f = bodyFacing()
          const depth = HYDRA.rite.forward - Math.abs(i - 1) * HYDRA.rite.arc
          const off = (i - 1) * HYDRA.rite.spread
          const from = { x: at.x + f.x * depth - f.z * off, y: 0.5, z: at.z + f.z * depth + f.x * off }
          const dx = at.x - from.x
          const dy = at.y - from.y
          const dz = at.z - from.z
          const dl = Math.hypot(dx, dy, dz) || 1
          jet(from, { x: dx / dl, y: dy / dl, z: dz / dl }, col, 4, 30, 0.05, 0, 1.2, 0.5)
        })
      })
    }
    A(burstAt, () => {
      const at = heartAt()
      bigSfx('hydra/release', undefined, 1)
      puff(at, 'spark', WHITE, 6.5, 0, 0.4, 1)
      puff(at, 'spark', GOLD, 5, 0, 0.8, 1)
      puff(at, 'ring', SEALGOLD, 1, 9, 0.9, 0.9)
      glow(at, GOLD, 3.2, 0.9)
      lightFlash(at, GOLD, 2.8, 1.4)
      if (fin) {
        lightFlash(front(7, 9), WHITEGOLD, 1.8, 1)
        skyPulse(WHITEGOLD, FINALE.burstSky, FINALE.burstSkySeconds)
      }
      const f = bodyFacing()
      jet(at, { x: f.x, y: 0.35, z: f.z }, RED, 12, 12, 0.7, 14, 0.6, 0.7)
      throwShards(at, 10, 7)
      jet(at, UP, SEALGOLD, 10, 7, 0.35, -3, 0.6, 1.2)
    })
    A(fin ? FINALE.stingAt : CINE.victoryStingAt, () => longSfx('hydra/victory', 1))
    if (fin && DAWN.enabled) A(FINALE.dawnAt, () => longSfx('hydra/dawn', FINALE.dawnVolume))
    A(burstAt + 0.4, () => {
      const c = bodyPos()
      sfx('hydra/body_walk', { x: c.x, y: 1, z: c.z }, 0.9, 0.68)
      dustHit(front(3, 0), 3.2, 4)
    })
    for (let i = 0; i < 5; i++) {
      A(burstAt + 0.1 + i * 0.7, () => {
        const c = bodyPos()
        ringFx({ x: c.x, y: 0.05, z: c.z }, 11 + i * 3.5, GOLD, 1.4)
        const a = Math.random() * Math.PI * 2
        const r = 4 + Math.random() * 4
        jet({ x: c.x + Math.cos(a) * r, y: 1 + Math.random() * 3, z: c.z + Math.sin(a) * r }, UP, SEALGOLD, 4, 3.5, 0.3, -2, 0.4, 1.3)
      })
    }
  })

  // Phase 31b HEAD MILESTONE: the battle reached 12 / 24 / 48 / 96 living heads for the first time. Never a defeat -
  // the hydra shows what it has become (this is the best beat of the old overload defeat, without the defeat):
  //   0.0   hydra/overload (the rising, many-voiced swell; lower each milestone), red motes drawn into the back,
  //         one red light pop above the body, the whole sky leaning red for a moment (one soft pulse)
  //   0.2.. up to MILESTONE.flareHeads heads flare one after the other (red ring + glow at each head)
  //   0.85  every head roars (the three element voices, deeper each milestone); stones fall around the dais
  // No ring on the floor: a big ring rolling over the floor is the stomp's wave, which players must jump.
  // arena.ts flares the curse stones; audioDirector.ts steps the drums up while that many heads live.
  // Phase 31c RAGE (main): a whole bloodline was sealed for good and the fight goes on -> what is left of the hydra
  // rages (sim/balance RAGE: it hits harder from here). One deep roar of every head, a red pulse through the sky.
  onEvent('stumpSealed', (e) => {
    try {
      const s = world.session
      const h = world.heads?.[e.headId]
      if (!RAGE.enabled || !s || s.phase !== 'FIGHT' || !h) return
      if (lineageInfo(h.lineageId).state !== 'sealed') return
      let n = 0
      for (let id = 1; id <= 3; id++) if (lineageInfo(id).state === 'sealed') n++
      if (n >= 3) return // the heart is exposed in the same tick: that beat takes over
      const sid = e.sid
      noteRage()
      after(0.9, () => {
        if (world.session.phase !== 'FIGHT') return
        roarAll(0.95, -1, n >= 2 ? 0.78 : 0.88)
        lightFlash(bodyTop(), RED, 2.2, 1.0)
        skyPulse(Color3.create(0.85, 0.12, 0.08), n >= 2 ? 0.42 : 0.3, 1.6)
      }, sid)
    } catch (err) {
      // a record vanished between the event and now: no beat
    }
  })
  onEvent('headMilestone', (e) => {
    const s = world.session
    if (!MILESTONE.enabled || !s || s.phase !== 'FIGHT') return
    const sid = e.sid
    const A = (t: number, fn: () => void) => after(t, fn, sid)
    let idx = RULES.milestones.indexOf(e.count)
    if (idx < 0) idx = e.count >= 96 ? 3 : e.count >= 48 ? 2 : e.count >= 24 ? 1 : 0
    idx = Math.min(idx, MILESTONE.pitch.length - 1)
    const pitch = MILESTONE.pitch[idx]
    bigSfx('hydra/overload', undefined, 0.9, pitch)
    lightFlash(bodyTop(), RED, 2.4, 1.1 + 0.1 * idx)
    implode(bodyTop(), RED, 16, 9, 0.9)
    const sc = MILESTONE.skyColor
    skyPulse(Color3.create(sc[0], sc[1], sc[2]), MILESTONE.sky[idx], MILESTONE.skySeconds)
    // a handful of heads, spread over the whole brood (not the first few ids: those are the old ones)
    const ids: number[] = []
    const heads = world.heads ?? {}
    for (const k in heads) if (heads[k] && pose.headPos(heads[k].id)) ids.push(heads[k].id)
    const stepN = Math.max(1, Math.floor(ids.length / MILESTONE.flareHeads))
    for (let i = 0, n = 0; i < ids.length && n < MILESTONE.flareHeads; i += stepN, n++) {
      const id = ids[i]
      A(0.2 + n * MILESTONE.flareGap, () => {
        const hp = pose.headPos(id)
        if (!hp) return
        glow(hp, RED, 1.8, 0.5)
        puff(hp, 'ring', RED, 0.5, 2.6, 0.35, 0.9)
        burst(hp, RED, 4, 5, 0.2)
      })
    }
    A(MILESTONE.roarAt, () => {
      roarAll(1, sid, pitch * 0.92)
      rubble(3 + idx)
    })
    lastHurtRoar = clock() + 2.5
    if (idx >= MILESTONE.summitFrom) {
      // 48 / 96: the top of the mountain. The sanctuary itself answers: the stone rumble of the awakening and the
      // gong of the broken seal (both pitched down), all four feet come down, and after the first roar a SECOND one,
      // lower again, with the sky leaning red once more and stones raining round the dais. One-shots only: nothing
      // here costs more with the head count.
      bigSfx('hydra/awaken', undefined, 0.9, 0.8)
      bigSfx('hydra/first_split', undefined, 0.9, idx >= 3 ? 0.7 : 0.82)
      for (let i = 0; i < 4; i++) {
        A(0.3 + i * 0.16, () => {
          const p = footPos(i)
          sfx('hydra/body_step', p, AUDIO.step, 0.78)
          dustHit(p, 3, 3)
        })
      }
      A(MILESTONE.roarAt + MILESTONE.summitRoarGap, () => {
        roarAll(1, sid, pitch * 0.8)
        skyPulse(Color3.create(sc[0], sc[1], sc[2]), MILESTONE.summitSky[idx] ?? 0.5, MILESTONE.skySeconds * 1.4)
        lightFlash(bodyTop(), RED, 3, 1.4)
        lightFlash(front(6, 9), RED, 2.2, 1)
        implode(bodyTop(), RED, 18, 10, 1)
        rubble(6)
      })
      lastHurtRoar = clock() + 4.5
    }
  })

  // DEFEAT (Phase 31b: the wipe is the only defeat - the overload defeat and its staging are gone).
  onEvent('defeat', () => {
    bigSfx('hydra/defeat', undefined, 0.9)
    after(0.6, () => bigSfx('hydra/hydra_roar', undefined, 0.7, 0.85))
  })
}

export function initWorldFx() {
  buildPools()
  initEvents()
  engine.addSystem(directorSystem, 100_502, 'hydra-world-fx')
}
