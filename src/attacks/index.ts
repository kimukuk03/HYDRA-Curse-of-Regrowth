// HYDRA - attacks runtime (Agent B). Runs on EVERY client: draws telegraphs + hazards for each AttackRecord and
// damages only the local player (kit.hurtLocal). Stateless "immediate mode": each frame every record is drawn
// from (record, session time) into pooled primitives, so late joiners / host hand-overs / restarts need no sync.
//
// Phase 26 look: NOTHING big and translucent in the air. Translucent materials are only used for FLAT ground
// marks and hair-thin aim lines; everything that flies (flame shards, crystals, bolt segments) is a small, fast,
// opaque box. The shapes drawn are the shapes that hurt (hazards.ts uses the same pattern functions).
//
// Phase 32 look (Agent V, switch: LOOK below): each element has a FORM. Fire = a directed jet of flame tongues round
// a hot core, low flames and ember specks on the floor. Frost = a stream of cold air carrying needles, rime and
// standing crystal blades. Storm = forked arcs that flash along a line and are gone. All of it is small soft textured
// pieces (PBR alpha-blend sprites, emissive <= 0.85, saturated tints; nothing wide near the camera), and every ground
// danger is a soft-edged mark of exactly the hazard's size that fills as the strike nears. Hazards are untouched.
import { engine, Transform, MeshRenderer, Material, MaterialTransparencyMode, AudioSource } from '@dcl/sdk/ecs'
import type { Entity } from '@dcl/sdk/ecs'
import { Vector3, Quaternion, Color3, Color4 } from '@dcl/sdk/math'
import { HYDRA } from '../shared/config'
import { world, now, pose, bodyYaw, bodyPos, localToWorld, onEvent, setProjectileProvider } from '../shared/state'
import { restPoint, lerp3, clamp, tailAngle, tailPoint, stompWaveRadius } from '../shared/neckMath'
import { HIDE, playerPos, camPos, hurtLocal, sfx, burst, clock } from '../shared/kit'
import type { AttackKind, AttackRecord, FlyingProjectile, HeadRecord, V3 } from '../shared/types'
import { HAZ, isDirectSeed } from '../sim/balance'
import { frameOf, fireSweep, iceLine, bombs, shards, skyCircles, boltEnd } from './patterns'
import type { Frame } from './patterns'
import { hazardHit, fireStrip, boltTrackAim, boltLockAt, biteArrive, isCut, markCut, clearLocalCuts, stompEta } from './hazards'
import { initRewards } from './rewards'
import { VFX, makeBillboard, makePlane, paint } from '../player/vfxTuning'
import type { TexName } from '../player/vfxTuning'

/**
 * Phase 30 (Agent D) switches of this file.
 *   sprites     textured sprites (PBR alpha-blend, the path seen working) MIXED into the opaque boss effects: flame /
 *               glow / smoke / mist / frost / spark billboards and the bomb's blast ring. false = Phase 29 look.
 *               (VFX.textured = false also removes them: the sprite pools are then empty.)
 *   stompSmoke  the dust billboards behind the shockwave's leading edge (the opaque ring itself has no switch).
 *   disperse    a head cut off in the middle of an elemental attack lets its element fly apart at the mouth.
 */
export const ATK_FX = { sprites: true, stompSmoke: true, disperse: true, /** Phase 31: dark floor scars where attacks landed (decoration only). */ scars: true }

/**
 * Phase 32 (Agent V) "LOOK LIKE A BOSS FIGHT": the element form language and the three readable stages. Only how a
 * hazard is DRAWN changes; where / when it hurts is patterns.ts + hazards.ts, untouched.
 *   p32       MASTER. false = the complete Phase 31 look: every flag below is ignored and none of the new entities
 *             is created. (The new looks are textured sprites: VFX.textured = false or ATK_FX.sprites = false also
 *             switches all of them off.)
 *   softTell  TELL: soft-edged floor marks (texture `mark` / `cap` + `band` for strips) in the element colour instead
 *             of the opaque octagon rims and bars; a fill grows from the centre over the last `fillSeconds` and
 *             flickers brighter in the last TG.imminent seconds. Shock rings become soft ring sprites. false = rims.
 *   fire      the jet (soft core + flame tongues that flow down it and curl off its edge + sparks), low flames and
 *             ember specks on the burning floor, the bomb as a hot core with a separate flame tail. false = Phase 31.
 *   frost     the cold stream (soft core, mist, needles carried in it, mist that hangs), rime + standing crystal
 *             blades instead of floor slabs, shards as needles with a streak that shatter into splinters.
 *   storm     the bolt as a flash of forked arcs along its line with a brief afterglow, the sky strike as a forked
 *             bolt from above with a pale flash and a second of crackle; hair-thin flickering aim threads.
 *   stomp     the ring as a ground-hugging WAVE (a sloped sand ramp rising to a thin bright crest, dust behind it)
 *             instead of the white curb; smoother tail arc + dust dragged behind the tail.
 *   impact    bite: bone-coloured fang marks closing in, dust rolling up on the slam; guard: a hard spark fan when a
 *             slash is blocked.
 */
export const LOOK = {
  p32: true,
  softTell: true,
  fire: true,
  frost: true,
  storm: true,
  stomp: true,
  impact: true,
  /** The round ends of strip-shaped tells are half discs: if they face INWARDS in the Explorer, set true (turns them 180 deg). */
  capFlip: false,
  /** A soft tell starts to fill from its centre this many seconds before the hit (full = the hit). */
  fillSeconds: 1.1
}
/** The flags above, resolved once in initAttacks (tell, fire, frost, storm, stomp wave, impacts). */
let LT = false
let LF = false
let LI = false
let LS = false
let LW = false
let LX = false

// ---------------------------------------------------------------------------
// Pools: one per (shape, material). Materials are set once at creation, never per frame.
// ---------------------------------------------------------------------------
type Shape = 'disc' | 'sphere' | 'box'
interface Pool {
  ents: Entity[]
  used: number
  prevUsed: number
}
const pools: Pool[] = []
const IDENT = Quaternion.Identity()

function makePool(shape: Shape, size: number, r: number, g: number, b: number, alpha: number, glow: number, uncapped = false): Pool {
  const pool: Pool = { ents: [], used: 0, prevUsed: 0 }
  for (let i = 0; i < size; i++) {
    const e = engine.addEntity()
    Transform.create(e, { position: HIDE, scale: Vector3.Zero() })
    if (shape === 'disc') MeshRenderer.setCylinder(e)
    else if (shape === 'sphere') MeshRenderer.setSphere(e)
    else MeshRenderer.setBox(e)
    Material.setPbrMaterial(e, {
      albedoColor: Color4.create(r, g, b, alpha),
      emissiveColor: Color3.create(r, g, b),
      // Phase 31: the Explorer washes opaque emissive colours out to white / cream from ~1.4 (pale ones earlier) and
      // translucent ones from ~0.9. Colour is kept by a SATURATED base colour at a LOW intensity, never by more light.
      emissiveIntensity: uncapped ? glow : Math.min(glow, alpha < 1 ? 0.8 : 1.25),
      roughness: 1,
      metallic: 0,
      specularIntensity: 0,
      castShadows: false,
      transparencyMode: alpha < 1 ? MaterialTransparencyMode.MTM_ALPHA_BLEND : MaterialTransparencyMode.MTM_OPAQUE
    })
    pool.ents.push(e)
  }
  pools.push(pool)
  return pool
}

function put(pool: Pool, x: number, y: number, z: number, sx: number, sy: number, sz: number, rot?: Quaternion) {
  if (pool.used >= pool.ents.length) return // pool exhausted: the visual is skipped, damage is unaffected
  const e = pool.ents[pool.used++]
  const r = rot ?? IDENT
  // Phase 31: a piece that is exactly where it was last frame (floor scars, a rim that is still warning) is not
  // written again: nothing is sent to the renderer for it
  const c = Transform.getOrNull(e)
  if (c && c.position.x === x && c.position.y === y && c.position.z === z && c.scale.x === sx && c.scale.y === sy && c.scale.z === sz && c.rotation.x === r.x && c.rotation.y === r.y && c.rotation.z === r.z && c.rotation.w === r.w) return
  const t = Transform.getMutable(e)
  t.position = Vector3.create(x, y, z)
  t.scale = Vector3.create(sx, sy, sz)
  t.rotation = r
}
function endFrame() {
  for (const p of pools) {
    for (let i = p.used; i < p.prevUsed; i++) {
      const t = Transform.getMutable(p.ents[i])
      t.position = HIDE
      t.scale = Vector3.Zero()
    }
    p.prevUsed = p.used
    p.used = 0
  }
}

// ---------------------------------------------------------------------------
// Sprite pools (Phase 30): camera-facing / upright / flat textured planes, painted ONCE at creation (PBR alpha-blend,
// emissive 0.85: vfxTuning.spriteMat). Same immediate mode as the boxes: put every frame, hidden when not used.
// ---------------------------------------------------------------------------
const Q_FLAT = Quaternion.fromEulerDegrees(90, 0, 0)
function makeSpritePool(kind: 'bill' | 'up' | 'flat', size: number, tex: TexName, r: number, g: number, b: number, alpha: number): Pool {
  const pool: Pool = { ents: [], used: 0, prevUsed: 0 }
  if (VFX.textured && ATK_FX.sprites) {
    const c = Color3.create(r, g, b)
    for (let i = 0; i < size; i++) {
      const e = kind === 'flat' ? makePlane() : makeBillboard(kind === 'up')
      paint(e, tex, c, alpha)
      pool.ents.push(e)
    }
  }
  pools.push(pool)
  return pool
}
// ---------------------------------------------------------------------------
// Phase 32 pools: the same PBR alpha-blend sprite recipe (emissive 0.85), but with ANY file of assets/textures/vfx
// (vfxTuning's TexName only knows the nine Phase 29 files), and "cross" pieces: a parent with two crossed child planes
// that contain its local Z axis, scaled (w, w, length) like a box: a directed soft streak / flame tongue / needle /
// arc that is visible from every side. Texture v runs along +Z: root (v = 0) at the start, tip (v = 1) at the end.
// `on` = false creates nothing (the look is switched off): put() on an empty pool is a no-op.
// ---------------------------------------------------------------------------
const texFiles: Record<string, ReturnType<typeof Material.Texture.Common>> = {}
function paintTex(e: Entity, file: string, r: number, g: number, b: number, alpha: number, glow = 0.85) {
  let t = texFiles[file]
  if (!t) t = texFiles[file] = Material.Texture.Common({ src: `${VFX.dir}${file}.png` })
  Material.setPbrMaterial(e, {
    texture: t,
    emissiveTexture: t,
    albedoColor: Color4.create(r, g, b, alpha),
    emissiveColor: Color3.create(r, g, b),
    emissiveIntensity: Math.min(glow, 0.85), // translucent + more = white in the Explorer
    roughness: 1,
    metallic: 0,
    specularIntensity: 0,
    castShadows: false,
    transparencyMode: MaterialTransparencyMode.MTM_ALPHA_BLEND
  })
}
function texPool(on: boolean, kind: 'bill' | 'up' | 'flat', size: number, file: string, r: number, g: number, b: number, alpha: number, glow = 0.85): Pool {
  const pool: Pool = { ents: [], used: 0, prevUsed: 0 }
  if (on) {
    for (let i = 0; i < size; i++) {
      const e = kind === 'flat' ? makePlane() : makeBillboard(kind === 'up')
      paintTex(e, file, r, g, b, alpha, glow)
      pool.ents.push(e)
    }
  }
  pools.push(pool)
  return pool
}
const Q_CROSS_A = Quaternion.fromEulerDegrees(90, 0, 0) // child +Y -> parent +Z, child X -> parent X
const Q_CROSS_B = Quaternion.multiply(Quaternion.fromEulerDegrees(0, 0, 90), Quaternion.fromEulerDegrees(90, 0, 0)) // child +Y -> parent +Z, child X -> parent Y
function crossPool(on: boolean, size: number, file: string, r: number, g: number, b: number, alpha: number): Pool {
  const pool: Pool = { ents: [], used: 0, prevUsed: 0 }
  if (on) {
    for (let i = 0; i < size; i++) {
      const p = engine.addEntity()
      Transform.create(p, { position: HIDE, scale: Vector3.Zero() })
      for (let j = 0; j < 2; j++) {
        const ch = engine.addEntity()
        Transform.create(ch, { parent: p, rotation: j === 0 ? Q_CROSS_A : Q_CROSS_B, scale: Vector3.One() })
        MeshRenderer.setPlane(ch)
        paintTex(ch, file, r, g, b, alpha)
      }
      pool.ents.push(p)
    }
  }
  pools.push(pool)
  return pool
}
/** Camera safety of the cross pieces: see cross(). */
const CROSS = { minDist: 1.3, shortLen: 3.5, maxOfDistance: 0.36, minWide: 0.14 }
/** Cross piece from a (root) to b (tip), w wide. `mirror` flips it sideways (a cheap second shape of the same texture). */
function cross(pool: Pool, ax: number, ay: number, az: number, bx: number, by: number, bz: number, w: number, mirror = false) {
  const dx = bx - ax
  const dy = by - ay
  const dz = bz - az
  const l = Math.hypot(dx, dy, dz)
  if (l < 0.02 || w <= 0.01) return
  // like the billboards: never wide in front of the lens. Distance = camera to the nearest point of the piece (a long
  // streak may run right past the camera): its width is capped by that distance; a SHORT piece in the lens is dropped.
  const ck = clamp(((cam.x - ax) * dx + (cam.y - ay) * dy + (cam.z - az) * dz) / (l * l), 0, 1)
  const cd = Math.hypot(ax + dx * ck - cam.x, ay + dy * ck - cam.y, az + dz * ck - cam.z)
  if (cd < CROSS.minDist && l < CROSS.shortLen) return
  const cap = Math.max(CROSS.minWide, cd * CROSS.maxOfDistance)
  if (w > cap) w = cap
  const dir = Vector3.create(dx / l, dy / l, dz / l)
  // mirrored = rolled half a turn about its own length (a pure rotation: no negative scale)
  const hint = Math.abs(dir.y) > 0.98 ? (mirror ? Vector3.Left() : Vector3.Right()) : mirror ? Vector3.Down() : Vector3.Up()
  put(pool, (ax + bx) / 2, (ay + by) / 2, (az + bz) / 2, w, w, l, Quaternion.lookRotation(dir, hint))
}
const crossV = (pool: Pool, a: V3, b: V3, w: number, mirror = false) => cross(pool, a.x, a.y, a.z, b.x, b.y, b.z, w, mirror)
/** Flat on the floor (90 deg about X), then turned about the world's Y by psi: the plane's +Y (texture v) points along (sin psi, cos psi) in (x, z). */
function flatYaw(psi: number): Quaternion {
  const s = Math.sin(psi / 2) * Math.SQRT1_2
  const c = Math.cos(psi / 2) * Math.SQRT1_2
  return Quaternion.create(c, s, -s, c)
}

/** Camera position of this frame (sprites are capped by their distance to it). */
let cam: V3 = { x: 0, y: 0, z: 0 }
const SPR = {
  /** A sprite is never larger than this share of its distance to the camera, and is dropped when closer than minDist. */
  maxOfDistance: 0.32,
  minDist: 1.6
}
/** Camera-facing sprite, w x h metres, centred on the point. Never fills the view: capped by the camera distance. */
function spr(pool: Pool, x: number, y: number, z: number, w: number, h = w) {
  const d = Math.hypot(x - cam.x, y - cam.y, z - cam.z)
  if (d < SPR.minDist || w <= 0.02) return
  const cap = d * SPR.maxOfDistance
  const m = Math.max(w, h)
  const k = m > cap ? cap / m : 1
  put(pool, x, y, z, w * k, h * k, 1)
}
/** Upright sprite standing on the floor at (x, z), `hgt` tall. */
function sprUp(pool: Pool, x: number, z: number, hgt: number, wide = 0.55) {
  spr(pool, x, 0.04 + hgt / 2, z, hgt * wide, hgt)
}
/** Flat sprite on the floor, `d` across (the ring texture's rim sits at 86 % of the half size). */
function sprFlat(pool: Pool, x: number, z: number, d: number, y = 0.1) {
  if (d > 0.05) put(pool, x, y, z, d, d, 1, Q_FLAT)
}

let P!: {
  // Phase 30 TITAN STOMP: the ring's bright leading edge / thin sand lines (pulses, cracks, trailing line, dust
  // rings) / matte dust chunks of the skirt
  stEdge: Pool
  stDim: Pool
  stDust: Pool
  // textured sprites (empty pools when VFX.textured or ATK_FX.sprites is off)
  sFlame: Pool
  sFlameUp: Pool
  sGlowFire: Pool
  sSmoke: Pool
  sRingFire: Pool
  sMist: Pool
  sFrost: Pool
  sGlowBolt: Pool
  sSpark: Pool
  sDust: Pool
  // flat translucent ground fills (IMMINENT stage only)
  tgFire: Pool
  tgIce: Pool
  tgBolt: Pool
  // opaque rims of the danger language, one per element
  rimFire: Pool
  rimIce: Pool
  rimBolt: Pool
  hotFire: Pool
  hotIce: Pool
  hotBolt: Pool
  mist: Pool
  // small opaque pieces
  flame: Pool
  flameHot: Pool
  flameDark: Pool
  crystal: Pool
  boltSeg: Pool
  // the bright heart of an effect, one per element (Phase 31: the shared near-white one made every stream pale)
  coreFire: Pool
  coreIce: Pool
  coreBolt: Pool
  core2: Pool
  bomb: Pool
  // hair-thin translucent aim lines
  aimBolt: Pool
  // Phase 31 floor scars: dark, matte, never glowing
  scScorch: Pool
  scFrost: Pool
  scBolt: Pool
  scLine: Pool
  // ---- Phase 32 (all empty when their LOOK flag is off) ----
  // fire: flame tongues / soft core streaks (cross pieces), soft burning ground, a spark star for the strike
  xFlame: Pool
  xCoreFire: Pool
  fHotFire: Pool
  sSparkFire: Pool
  // frost: needles / crystal blades and soft cold streaks (cross pieces), rime on the floor
  xShard: Pool
  xCoreIce: Pool
  fRime: Pool
  fHotIce: Pool
  // storm: forked arcs and the pale flash core (cross pieces), small arcs that crackle, the struck ground, the flash
  xArc: Pool
  xCoreBolt: Pool
  sArc: Pool
  fHotBolt: Pool
  sFlashBolt: Pool
  // stomp: the wave's sloped ramp; bite: fang marks; guard: hard sparks
  stRamp: Pool
  fFang: Pool
  hardSpark: Pool
}
/** Soft TELL set of one colour: round mark, half-disc end, straight band, growing fill, the light that runs along a strip. */
interface Soft {
  mark: Pool
  cap: Pool
  band: Pool
  fill: Pool
  run: Pool
  y: number
}
/** Rim pool -> its soft set; ground-disc pool -> its soft sprite pool (null = not drawn: the soft mark fills itself); shock-ring pool -> soft ring. */
const softOf = new Map<Pool, Soft>()
const softDisc = new Map<Pool, Pool | null>()
const softShock = new Map<Pool, Pool>()
/** Rim pool -> flat soft line pieces (the tail's sector: no round sprite fits it). */
const softLine = new Map<Pool, Pool>()
/** A soft line on the floor from a to b (texture `streak`: feathered at a, a rounded head at b, so a chain of them points a -> b). */
function flatLine(pool: Pool, a: V3, b: V3, w: number) {
  const dx = b.x - a.x
  const dz = b.z - a.z
  const l = Math.hypot(dx, dz)
  if (l < 0.05) return
  put(pool, (a.x + b.x) / 2, 0.066 + pool.used * 0.0008, (a.z + b.z) / 2, w, l * 1.3, 1, flatYaw(Math.atan2(dx, dz)))
}
/** Seconds until the hit of the tell being drawn (set by stage()). */
let leftNow = 99
/** false while a strip is drawn that is hit along its whole length at once (the bolt): no fill at its first end. */
let stripFill = true
function softFill(s: Soft, x: number, z: number, R: number) {
  const kf = clamp(1 - leftNow / LOOK.fillSeconds, 0, 1)
  if (kf <= 0.03) return
  const d = ((2 * R) / 0.86) * kf
  const y = s.y + 0.014 + s.fill.used * 0.0011
  put(s.fill, x, y, z, d, d, 1, Q_FLAT)
  // IMMINENT: twice as dense, flickering
  if (imm > 0 && flick(clock(), 3) > 0.3) put(s.fill, x, y + 0.0005, z, d, d, 1, Q_FLAT)
}
/** The round tell: its soft rim lies just inside R (the texture's hazard edge is at 86 % of the half size). */
function softMark(s: Soft, x: number, z: number, R: number) {
  const d = (2 * R) / 0.86
  const y = s.y + s.mark.used * 0.0012
  put(s.mark, x, y, z, d, d, 1, Q_FLAT)
  if (imm > 0 && Math.sin(clock() * 30) > -0.4) put(s.mark, x, y + 0.0006, z, d, d, 1, Q_FLAT)
  softFill(s, x, z, R)
}
/** The strip tell: a band a -> b with half-disc ends, exactly the ground a circle of radius R sweeps over. */
function softStrip(s: Soft, a: V3, b: V3, R: number) {
  const dx = b.x - a.x
  const dz = b.z - a.z
  const l = Math.hypot(dx, dz)
  const psi = Math.atan2(dx, dz)
  const d = (2 * R) / 0.86
  const y = s.y + 0.004 + s.band.used * 0.0012
  const q = flatYaw(psi)
  put(s.band, (a.x + b.x) / 2, y, (a.z + b.z) / 2, d, l, 1, q)
  if (imm > 0 && Math.sin(clock() * 30) > -0.4) put(s.band, (a.x + b.x) / 2, y + 0.0006, (a.z + b.z) / 2, d, l, 1, q)
  const flip = LOOK.capFlip ? Math.PI : 0
  put(s.cap, b.x, y, b.z, d, d, 1, flip ? flatYaw(psi + flip) : q)
  put(s.cap, a.x, y, a.z, d, d, 1, flatYaw(psi + Math.PI + flip))
  if (stripFill) softFill(s, a.x, a.z, R)
}
/** Which way the danger will run along a strip: two soft lights travel a -> b, swelling in the middle. */
function softRunner(s: Soft, a: V3, b: V3, R: number) {
  const ph = clock() * TG.chevRate
  for (let i = 0; i < 2; i++) {
    const k = frac(ph + i / 2)
    const sz = R * 1.7 * Math.sin(Math.PI * k)
    if (sz > 0.1) put(s.run, a.x + (b.x - a.x) * k, s.y + 0.02 + i * 0.001, a.z + (b.z - a.z) * k, sz, sz, 1, Q_FLAT)
  }
}

const FIRE = Color3.create(1, 0.3, 0.04)
const ICE = Color3.create(0.3, 0.75, 1)
const BOLT = Color3.create(0.62, 0.32, 1)
const DUST = Color3.create(0.75, 0.68, 0.6)
const CHIP = Color3.create(0.34, 0.33, 0.32)
const ELEMENT_FX: Record<string, Color3> = { fire: FIRE, ice: ICE, lightning: BOLT }

// ---------------------------------------------------------------------------
// Draw helpers
// ---------------------------------------------------------------------------
/** Flat ground disc. `layer` separates overlapping discs so they do not z-fight. */
function disc(pool: Pool, p: V3, radius: number, layer: number) {
  if (radius <= 0.01) return
  // Phase 32: a soft disc sprite instead of the flat cylinder (or nothing: a soft tell fills itself)
  const sd = softDisc.get(pool)
  if (sd !== undefined) {
    if (sd) {
      const d = (radius * 2) / 0.86
      put(sd, p.x, 0.086 + layer * 0.004 + sd.used * 0.0007, p.z, d, d, 1, Q_FLAT)
    }
    return
  }
  put(pool, p.x, 0.07 + layer * 0.012, p.z, radius * 2, 0.03, radius * 2)
}
function ball(pool: Pool, p: V3, d: number) {
  put(pool, p.x, p.y, p.z, d, d, d)
}
/** Box stretched from a to b. */
function beam(pool: Pool, a: V3, b: V3, thick: number, thickY = thick) {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const dz = b.z - a.z
  const l = Math.hypot(dx, dy, dz)
  if (l < 0.01) return
  const dir = Vector3.create(dx / l, dy / l, dz / l)
  const rot = Quaternion.lookRotation(dir, Math.abs(dir.y) > 0.98 ? Vector3.Right() : Vector3.Up())
  put(pool, (a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2, thick, thickY, l, rot)
}
/** Box stretched from a to b, wx x wy thick, rolled about its own length so that its local Y leans towards (ux, uy, uz). */
function leaf(pool: Pool, ax: number, ay: number, az: number, bx: number, by: number, bz: number, wx: number, wy: number, ux: number, uy: number, uz: number) {
  const dx = bx - ax
  const dy = by - ay
  const dz = bz - az
  const l = Math.hypot(dx, dy, dz)
  if (l < 0.01) return
  // an up hint (nearly) along the piece itself has no roll to give: fall back to a fixed one
  const par = Math.abs(dx * ux + dy * uy + dz * uz) / (l * (Math.hypot(ux, uy, uz) || 1))
  const hint = par < 0.95 ? Vector3.create(ux, uy, uz) : Math.abs(dy / l) > 0.9 ? Vector3.Right() : Vector3.Up()
  put(pool, (ax + bx) / 2, (ay + by) / 2, (az + bz) / 2, wx, wy, l, Quaternion.lookRotation(Vector3.create(dx / l, dy / l, dz / l), hint))
}
const frac = (x: number) => x - Math.floor(x)
/** Cheap deterministic noise 0..1. */
const hash = (a: number, b: number) => frac(Math.sin(a * 12.9898 + b * 78.233) * 43758.5453)
/** Flicker 0..1 that changes ~28 times a second. */
const flick = (t: number, salt: number) => hash(Math.floor(t * 28), salt)
const up = (p: V3, y: number): V3 => ({ x: p.x, y: p.y + y, z: p.z })

/** A jagged line of opaque segments from a to b (re-rolled ~22 times a second), optionally with side branches. */
function jagged(pool: Pool, a: V3, b: V3, segs: number, amp: number, thick: number, salt: number, branches: number) {
  const bucket = Math.floor(clock() * 22)
  let prev = a
  for (let i = 1; i <= segs; i++) {
    const p = lerp3(a, b, i / segs)
    if (i < segs) {
      p.x += (hash(bucket + i * 7.1, salt) - 0.5) * 2 * amp
      p.y += (hash(bucket + i * 3.3, salt + 5) - 0.5) * 2 * amp
      p.z += (hash(bucket + i * 5.7, salt + 9) - 0.5) * 2 * amp
    }
    beam(pool, prev, p, thick)
    if (branches > 0 && i % 2 === 0 && i < segs) {
      branches--
      const q = { x: p.x + (hash(bucket + i, salt + 21) - 0.5) * 5 * amp, y: p.y - hash(bucket + i, salt + 23) * 3 * amp, z: p.z + (hash(bucket + i, salt + 27) - 0.5) * 5 * amp }
      beam(pool, p, q, thick * 0.55)
    }
    prev = p
  }
}

// ---------------------------------------------------------------------------
// Per-record local state (only caches; everything else follows from the record)
// ---------------------------------------------------------------------------
interface Run {
  /** Relative time of the previous frame (for "crossed this moment" one-shots). */
  prev: number
  mouth: V3 | null
  /** Bolt: aim point locked on this client. */
  aim: V3 | null
  /** Bolt: last aim while still following the target. */
  track: V3 | null
  /** Mouth position captured when projectile i left. */
  launch: Record<number, V3>
  /** Phase 30, for the dispersal: whose attack, its element, whether it has an element effect at the mouth, its end. */
  headId: number
  el: string
  elemental: boolean
  endT: number
  /** kit.clock() of the last frame this record was drawn; true once it has dispersed. */
  seenAt: number
  gone: boolean
}
const runs: Record<number, Run> = {}
let sessionSeen = -1
/** My own velocity (the bolt leads it on my client). */
let lastFeet: V3 | null = null
const myVel: V3 = { x: 0, y: 0, z: 0 }

const crossed = (run: Run, t: number, at: number) => run.prev < at && t >= at

interface Ctx {
  a: AttackRecord
  head: HeadRecord | undefined
  f: Frame
  run: Run
  /** Seconds since record.start. */
  t: number
  mouth: V3
  feet: V3
  chest: V3
  layer: number
  yaw: number
}

// ---------------------------------------------------------------------------
// DANGER LANGUAGE (Phase 29). Every ground danger is drawn in three stages, in the ATTACKING ELEMENT's colour
// (never gold = the sanctuary's seal, never the ambience red):
//   WARN      the exact hazard shape as a thin, low, OPAQUE rim. No fill: the floor (and its seal) stays visible,
//             several warnings can overlap without turning into noise.
//   IMMINENT  the last TG.imminent seconds: the rim jumps to double width and stands up as a flickering curb
//             (height is what reads at a grazing angle from 15 m, far more than width), and a translucent fill
//             grows from the centre: full = impact.
//   STRIKE    the effect itself replaces both.
// Rims are flat opaque boxes (opaque emissive keeps its colour in the Explorer), outer edge = the hazard edge.
// Nothing is remembered: a record that ends or is interrupted simply is not drawn next frame.
// ---------------------------------------------------------------------------
const TG = {
  /** Rim width / height (m) while warning, and in the imminent stage. */
  warnW: 0.2,
  warnH: 0.07,
  immW: 0.44,
  immH: 0.26,
  /** Seconds before the hit that count as imminent. */
  imminent: 0.35,
  /** Direction chevrons (breath strips) and the tail's ghost spoke: stroke width / height, cycles per second. */
  chevW: 0.14,
  chevH: 0.05,
  chevRate: 0.7
}
/** Rim of the current stage (set by stage()): width, height, and 0..1 progress through IMMINENT (0 = still WARN). */
let rw = TG.warnW
let rh = TG.warnH
let imm = 0
/** `left` = seconds until this spot is hit. `quiet` < 1 thins the WARN rim of something that is still far off. */
function stage(left: number, quiet = 1) {
  leftNow = left
  if (left > TG.imminent) {
    rw = TG.warnW * quiet
    rh = TG.warnH
    imm = 0
  } else {
    imm = clamp(1 - left / TG.imminent, 0, 1)
    rw = TG.immW
    rh = TG.immH * (0.8 + 0.2 * Math.sin(clock() * 34))
  }
}
/** One rim piece lying on the floor from (ax, az) to (bx, bz). */
function rimSeg(pool: Pool, ax: number, az: number, bx: number, bz: number, w: number, hgt: number, y0 = 0.06) {
  const dx = bx - ax
  const dz = bz - az
  const l = Math.hypot(dx, dz)
  if (l < 0.01) return
  const half = Math.atan2(dx, dz) / 2
  put(pool, (ax + bx) / 2, y0 + hgt / 2, (az + bz) / 2, w, hgt, l + w * 0.4, Quaternion.create(0, Math.sin(half), 0, Math.cos(half)))
}
/** Rim along a circle arc (angles: x = cos, z = sin); its OUTER edge lies on radius R. */
function arcRim(pool: Pool, cx: number, cz: number, R: number, a0: number, a1: number, n: number) {
  const r = Math.max(0.05, R - rw / 2)
  let px = cx + Math.cos(a0) * r
  let pz = cz + Math.sin(a0) * r
  for (let i = 1; i <= n; i++) {
    const a = a0 + ((a1 - a0) * i) / n
    const qx = cx + Math.cos(a) * r
    const qz = cz + Math.sin(a) * r
    rimSeg(pool, px, pz, qx, qz, rw, rh)
    px = qx
    pz = qz
  }
}
function ringRim(pool: Pool, p: V3, R: number) {
  const s = softOf.get(pool)
  if (s) {
    softMark(s, p.x, p.z, R)
    return
  }
  arcRim(pool, p.x, p.z, R, 0, Math.PI * 2, R > 2.8 ? 10 : 8)
}
/** Rim of everything within R of the segment a -> b (the ground a circle of radius R sweeps over). */
function stadium(pool: Pool, a: V3, b: V3, R: number) {
  const dx = b.x - a.x
  const dz = b.z - a.z
  const l = Math.hypot(dx, dz)
  if (l < 0.3) {
    ringRim(pool, b, R)
    return
  }
  const s = softOf.get(pool)
  if (s) {
    softStrip(s, a, b, R)
    return
  }
  const r = R - rw / 2
  const nx = (-dz / l) * r
  const nz = (dx / l) * r
  rimSeg(pool, a.x + nx, a.z + nz, b.x + nx, b.z + nz, rw, rh)
  rimSeg(pool, a.x - nx, a.z - nz, b.x - nx, b.z - nz, rw, rh)
  const th = Math.atan2(dz, dx)
  arcRim(pool, b.x, b.z, R, th - Math.PI / 2, th + Math.PI / 2, 4)
  arcRim(pool, a.x, a.z, R, th + Math.PI / 2, th + Math.PI * 1.5, 4)
}
/** `n` arrow heads marching a -> b inside a strip: which way the danger will run. */
function chevrons(pool: Pool, a: V3, b: V3, R: number, n: number) {
  const dx = b.x - a.x
  const dz = b.z - a.z
  const l = Math.hypot(dx, dz)
  if (l < 1) return
  const s = softOf.get(pool)
  if (s) {
    softRunner(s, a, b, R)
    return
  }
  const ux = dx / l
  const uz = dz / l
  const sz = Math.min(R * 0.5, 1.1)
  const ph = clock() * TG.chevRate
  for (let i = 0; i < n; i++) {
    const k = frac(ph + i / n)
    if (k < 0.06 || k > 0.94) continue
    const cx = a.x + dx * k
    const cz = a.z + dz * k
    rimSeg(pool, cx - ux * sz - uz * sz, cz - uz * sz + ux * sz, cx, cz, TG.chevW, TG.chevH)
    rimSeg(pool, cx - ux * sz + uz * sz, cz - uz * sz - ux * sz, cx, cz, TG.chevW, TG.chevH)
  }
}
const rimOf = (el: string): Pool => (el === 'ice' ? P.rimIce : el === 'lightning' ? P.rimBolt : P.rimFire)
const fillOf = (el: string): Pool => (el === 'ice' ? P.tgIce : el === 'lightning' ? P.tgBolt : P.tgFire)
const easeOut = (k: number) => 1 - (1 - k) * (1 - k)

/**
 * Ring of n straight opaque pieces, w wide and hgt high, whose OUTER edge lies on radius R (the chord error is split
 * between the corners and the middles of the pieces: at n = 48 and R = 30 m it is +-3 cm).
 */
function ringBand(pool: Pool, cx: number, cz: number, R: number, w: number, hgt: number, n: number, phase = 0) {
  const r = Math.max(0.05, R - w / 2) * (0.5 + 0.5 / Math.cos(Math.PI / n))
  let px = cx + Math.cos(phase) * r
  let pz = cz + Math.sin(phase) * r
  for (let i = 1; i <= n; i++) {
    const a = phase + (i * Math.PI * 2) / n
    const qx = cx + Math.cos(a) * r
    const qz = cz + Math.sin(a) * r
    rimSeg(pool, px, pz, qx, qz, w, hgt)
    px = qx
    pz = qz
  }
}

// ---------------------------------------------------------------------------
// One-shot shock rings (Phase 30). They replace kit.ringFx in this file: that one is a FILLED translucent disc, and a
// pale disc under the third-person camera (a bite or a blast at my own feet) fills the screen. These are thin opaque
// outlines that run out to the radius and thin away. Wall clock; cleared on session change.
// ---------------------------------------------------------------------------
interface Shock { x: number; z: number; r: number; t0: number; dur: number; pool: Pool }
const shocks: Shock[] = []
function shock(p: V3, radius: number, pool: Pool, seconds: number) {
  if (shocks.length >= 10) shocks.shift()
  shocks.push({ x: p.x, z: p.z, r: radius, t0: clock(), dur: seconds, pool })
}
function drawShocks() {
  const t = clock()
  for (let i = shocks.length - 1; i >= 0; i--) {
    const s = shocks[i]
    const k = (t - s.t0) / s.dur
    if (k >= 1) {
      shocks.splice(i, 1)
      continue
    }
    const r = 0.3 + (s.r - 0.3) * easeOut(k)
    // Phase 32: a soft ring sprite that opens to the radius (no octagon of bars)
    const sp = softShock.get(s.pool)
    if (sp) {
      const d = (2 * r) / 0.86
      put(sp, s.x, 0.11 + i * 0.002, s.z, d, d, 1, Q_FLAT)
      continue
    }
    ringBand(s.pool, s.x, s.z, r, 0.2 * (1 - k) + 0.03, 0.1 * (1 - k) + 0.02, r > 2.8 ? 12 : 8, i * 0.5)
  }
}

// ---------------------------------------------------------------------------
// A head cut off in the middle of an elemental attack: what it was breathing / charging flies apart at the mouth and
// is gone in half a second (decorative only; the record and its hazard are the sim's business).
// ---------------------------------------------------------------------------
interface Disperse { p: V3; el: string; t0: number; salt: number }
const disperses: Disperse[] = []
const DISPERSE_SECONDS = 0.55
function disperse(p: V3, el: string) {
  if (!ATK_FX.disperse) return
  if (disperses.length >= 4) disperses.shift()
  disperses.push({ p: { x: p.x, y: p.y, z: p.z }, el, t0: clock(), salt: Math.floor(Math.random() * 97) })
  burst(p, ELEMENT_FX[el] ?? FIRE, 8, 4.5, 0.14, el === 'fire' ? -3 : 3)
}
function drawDisperses() {
  const t = clock()
  for (let i = disperses.length - 1; i >= 0; i--) {
    const d = disperses[i]
    const k = (t - d.t0) / DISPERSE_SECONDS
    if (k >= 1) {
      disperses.splice(i, 1)
      continue
    }
    const out = easeOut(k)
    const fire = d.el === 'fire'
    const ice = d.el === 'ice'
    const main = fire ? P.sFlame : ice ? P.sMist : P.sSpark
    for (let j = 0; j < 6; j++) {
      // six pieces leaving in all directions, slowing down, shrinking to nothing; fire also rises
      const ang = j * 1.047 + d.salt
      const el = (hash(j, d.salt) - 0.35) * 1.2
      const r = (0.3 + 2.1 * out) * (0.6 + 0.6 * hash(j, d.salt + 3))
      const x = d.p.x + Math.cos(ang) * Math.cos(el) * r
      const y = Math.max(0.2, d.p.y + Math.sin(el) * r + (fire ? 1.4 * k : ice ? -0.6 * k : 0))
      const z = d.p.z + Math.sin(ang) * Math.cos(el) * r
      const sz = (fire ? 1.1 : ice ? 1.3 : 0.9) * (1 - k) * (0.7 + 0.5 * hash(j, d.salt + 7))
      spr(main, x, y, z, sz)
      // the opaque pieces of the same element go with it (also the whole effect when sprites are off)
      const q = 0.16 * (1 - k)
      put(fire ? P.flameHot : ice ? P.crystal : P.boltSeg, x, y, z, q, q, q, DIAMOND)
    }
    spr(fire ? P.sSmoke : ice ? P.sFrost : P.sGlowBolt, d.p.x, d.p.y + (fire ? 1.2 * k : 0), d.p.z, (0.8 + 1.6 * out) * (1 - k * k))
  }
}

// ---------------------------------------------------------------------------
// Phase 31 A5: THE ARENA REMEMBERS THE FIGHT. Where an attack landed a scar stays on the floor: scorch (fire), frost
// bloom (frost), a burnt star (storm), tooth gouges (bite), cracks (stomp). Decoration only: no collider, no damage,
// dark and matte (a live hazard glows, a scar never does), below every hazard mark (they lie at y >= 0.055), at most
// SCAR.max (the oldest is replaced), gone after SCAR.life seconds, cleared on a restart. Wall clock, this client only.
// ---------------------------------------------------------------------------
export const SCAR = { max: 40, life: 25, fade: 4, grow: 0.3, y: 0.028 }
const SC_SCORCH = 0
const SC_FROST = 1
const SC_BOLT = 2
const SC_GOUGE = 3
const SC_STOMP = 4
interface Scar { kind: number; x: number; z: number; r: number; t0: number; rot: Quaternion; salt: number; fx: number; fz: number }
const scars: Scar[] = []
let scarNext = 0
const S45 = Math.SQRT1_2
function scar(kind: number, pos: V3, r: number, salt = Math.random() * 97, fx = 0, fz = 0) {
  if (!ATK_FX.scars) return
  // flat (90 deg about X), then turned about the world's Y by a random angle: q = qY * qX, written out
  const h = Math.random() * Math.PI
  const sy = Math.sin(h)
  const cy = Math.cos(h)
  const rec: Scar = { kind, x: pos.x, z: pos.z, r, t0: clock(), rot: Quaternion.create(cy * S45, sy * S45, -sy * S45, cy * S45), salt, fx, fz }
  if (scars.length < SCAR.max) scars.push(rec)
  else {
    scars[scarNext] = rec
    scarNext = (scarNext + 1) % SCAR.max
  }
}
/** The stomp's crack star (zig-zag lines out of both feet). Live: sand lines that thin away; as a scar: dark, thin, low. */
function crackStar(pool: Pool, cx: number, cz: number, footX: number, footZ: number, salt: number, grow: number, w: number, hgt: number, y0: number) {
  for (let i = 0; i < STOMP.cracks; i++) {
    const sgn = i % 2 === 0 ? 1 : -1
    const ox = cx + footX * sgn
    const oz = cz + footZ * sgn
    const ang = (i * Math.PI * 2) / STOMP.cracks + (hash(i, salt) - 0.5) * 0.7
    const ca = Math.cos(ang)
    const sa = Math.sin(ang)
    const len = STOMP.crackLen * (0.55 + 0.6 * hash(i, salt + 4)) * grow
    let px = ox + ca * 0.5
    let pz = oz + sa * 0.5
    for (let j = 1; j <= 3; j++) {
      const d = 0.5 + (len * j) / 3
      const off = j < 3 ? (hash(i * 3 + j, salt + 9) - 0.5) * 1.1 * grow : 0
      const qx = ox + ca * d - sa * off
      const qz = oz + sa * d + ca * off
      rimSeg(pool, px, pz, qx, qz, w * (1.15 - 0.25 * j), hgt, y0)
      px = qx
      pz = qz
    }
  }
}
function drawScars() {
  const t = clock()
  for (let i = 0; i < scars.length; i++) {
    const s = scars[i]
    const age = t - s.t0
    if (age >= SCAR.life || age < 0) continue
    const k = Math.min(1, age / SCAR.grow) * clamp((SCAR.life - age) / SCAR.fade, 0, 1)
    const y = SCAR.y + i * 0.0005
    if (s.kind === SC_STOMP) crackStar(P.scLine, s.x, s.z, s.fx, s.fz, s.salt, 1, 0.1 * k, 0.012, y)
    else if (s.kind === SC_GOUGE) {
      // tooth marks: short parallel rakes across the point
      const ang = s.salt
      const ca = Math.cos(ang)
      const sa = Math.sin(ang)
      for (let j = -1; j <= 1; j++) {
        const ox = s.x - sa * j * s.r * 0.36
        const oz = s.z + ca * j * s.r * 0.36
        const ln = s.r * (j === 0 ? 0.8 : 0.55)
        rimSeg(P.scLine, ox - ca * ln, oz - sa * ln, ox + ca * ln, oz + sa * ln, 0.14 * k, 0.012, y)
      }
    } else {
      const d = s.r * 2 * (s.kind === SC_BOLT ? 1.5 : 1.25) * k
      if (d > 0.05) put(s.kind === SC_SCORCH ? P.scScorch : s.kind === SC_FROST ? P.scFrost : P.scBolt, s.x, y, s.z, d, d, 1, s.rot)
    }
  }
}

// ---------------------------------------------------------------------------
// Phase 31 INTERCEPT. What a slash can cut this frame = exactly what is drawn in the air this frame: fire bombs from
// launch to landing, ice shards from PROJ.shardEarly before they leave the snout (they hang there, drawn) to landing.
// The draw functions fill flyList (pooled objects, no allocation once warm); state.projectiles.list() hands it out.
// ORDER: the engine runs the HIGHER priority number first, so src/player (default 100 000) runs BEFORE this system
// (50 000): its sweep reads the list this system wrote one frame earlier. Moving projectiles are therefore listed
// where they will be drawn in the coming frame (what is on screen when the sweep runs), and a projectile the sweep
// cuts is already skipped by the drawing and by hazards.ts in that same frame: no projectile, no ground rim, no
// explosion, no damage (AttackRecord.cut from the host, or hazards.markCut: my own cut / the 'projectileCut' event).
// ---------------------------------------------------------------------------
export const PROJ = {
  /** Radius a slash has to touch (m, x the head's radius factor for bombs). The slash adds its own. */
  bombRadius: 1.3,
  shardRadius: 0.9,
  /** A shard can be cut this long before it leaves the snout. Must stay below BAL.interceptSlack (0.3 s: the host's limit). */
  shardEarly: 0.2,
  /** The projectile itself is not swept: half of what it travels in one frame is added to its radius, up to this (m). */
  motionPad: 0.6,
  /** Life of the "sliced" effect (s). */
  sliceSeconds: 0.42
}
const flyPool: FlyingProjectile[] = []
const flyList: FlyingProjectile[] = []
let frameDt = 0.016
function fly(a: AttackRecord, idx: number, kind: 'fireBomb' | 'iceShard', x: number, y: number, z: number, radius: number, speed: number) {
  const i = flyList.length
  let fp = flyPool[i]
  if (!fp) fp = flyPool[i] = { attackId: 0, idx: 0, kind, element: a.element, pos: { x: 0, y: 0, z: 0 }, radius: 0 }
  fp.attackId = a.id
  fp.idx = idx
  fp.kind = kind
  fp.element = a.element
  fp.pos.x = x
  fp.pos.y = y
  fp.pos.z = z
  fp.radius = radius + Math.min(PROJ.motionPad, 0.5 * speed * frameDt)
  flyList.push(fp)
}
/** The cut itself: two halves fly apart, a short bright cut line, a puff. Wall clock; at most 6; once per projectile on this client. */
interface Slice { x: number; y: number; z: number; fire: boolean; t0: number; salt: number }
const slices: Slice[] = []
const sliced: Record<number, boolean> = {}
function slice(attackId: number, idx: number, pos: V3, fire: boolean) {
  const key = attackId * 32 + idx
  if (sliced[key]) return
  sliced[key] = true
  if (world.session.phase !== 'FIGHT') return
  if (slices.length >= 6) slices.shift()
  slices.push({ x: pos.x, y: Math.max(0.4, pos.y), z: pos.z, fire, t0: clock(), salt: Math.random() * 6.283 })
  burst(pos, fire ? FIRE : ICE, 8, 6, 0.13, fire ? 5 : 13)
}
function drawSlices() {
  const t = clock()
  for (let i = slices.length - 1; i >= 0; i--) {
    const s = slices[i]
    const k = (t - s.t0) / PROJ.sliceSeconds
    if (k >= 1) {
      slices.splice(i, 1)
      continue
    }
    const out = easeOut(k)
    const ax = Math.cos(s.salt)
    const az = Math.sin(s.salt)
    const yawHalf = Math.atan2(ax, az) / 2
    const rot = Quaternion.create(0, Math.sin(yawHalf), 0, Math.cos(yawHalf))
    for (let sgn = -1; sgn <= 1; sgn += 2) {
      // the two halves: apart along the axis, a little up, then down, shrinking to nothing
      const d = (0.2 + 1.5 * out) * sgn
      const x = s.x + ax * d
      const z = s.z + az * d
      const y = Math.max(0.15, s.y + 0.7 * out - 2.4 * k * k)
      if (s.fire) {
        const sz = 0.7 * (1 - k * k)
        put(P.bomb, x, y, z, sz, sz, sz * 0.5, rot)
        put(P.flameHot, x - ax * 0.12 * sgn, y, z - az * 0.12 * sgn, sz * 0.7, sz * 0.7, 0.06, rot) // the glowing cut face
        spr(P.sFlame, x, y + 0.25, z, 0.9 * (1 - k))
      } else {
        const ln = 0.75 * (1 - 0.6 * k)
        const tip = 0.5 * sgn * (0.4 + k)
        beam(P.crystal, { x: x - az * ln * 0.5, y: y - tip, z: z + ax * ln * 0.5 }, { x: x + az * ln * 0.5, y: y + tip, z: z - ax * ln * 0.5 }, 0.2 * (1 - k))
      }
    }
    // the cut line across the break, gone in the first third
    if (k < 0.34) {
      const q = 1 - k / 0.34
      beam(s.fire ? P.flameHot : P.crystal, { x: s.x - az * 1.1, y: s.y - 0.55, z: s.z + ax * 1.1 }, { x: s.x + az * 1.1, y: s.y + 0.55, z: s.z - ax * 1.1 }, 0.07 * q + 0.01)
    }
    spr(s.fire ? P.sSmoke : P.sFrost, s.x, s.y + (s.fire ? 0.8 * k : 0), s.z, (0.7 + 1.3 * out) * (1 - k))
  }
}
/** state.projectiles.cutLocal: my own slash cut this one. */
function cutLocal(attackId: number, idx: number) {
  markCut(attackId, idx)
  for (let i = 0; i < flyList.length; i++) {
    const fp = flyList[i]
    if (fp.attackId === attackId && fp.idx === idx) {
      slice(attackId, idx, fp.pos, fp.kind === 'fireBomb')
      fp.radius = -1e6 // nothing touches it again in this frame (the caller may still be walking the list: it is not removed)
      return
    }
  }
}

/** A4: which mouth a ground telegraph belongs to. Short dashes run from the real mouth to where the breath will land first. */
function mouthTie(pool: Pool, mouth: V3, to: V3, t: number) {
  const thick = imm > 0 ? 0.08 : 0.045
  for (let j = 0; j < 5; j++) {
    const ph = frac(t * 0.9 + j / 5)
    const k1 = Math.min(1, ph + 0.05)
    leaf(pool, mouth.x + (to.x - mouth.x) * ph, mouth.y + (0.1 - mouth.y) * ph, mouth.z + (to.z - mouth.z) * ph, mouth.x + (to.x - mouth.x) * k1, mouth.y + (0.1 - mouth.y) * k1, mouth.z + (to.z - mouth.z) * k1, thick, thick, 0, 1, 0.001)
  }
}

// ---------------------------------------------------------------------------
// fire breath: a narrow cone of small fast flame shards from the mouth to a point that sweeps over the ground;
// the strip it passed keeps burning for a moment (low tongues, jumpable).
// ---------------------------------------------------------------------------
/** Phase 32: ember specks rising out of a patch of ground (tiny opaque sparks: they wobble, shrink and wink out). k 0..1 = how alive. */
function embers(x: number, z: number, radius: number, n: number, salt: number, t: number, k: number) {
  for (let i = 0; i < n; i++) {
    const ph = frac(t * (0.7 + 0.5 * hash(i, salt + 1)) + hash(i, salt))
    const ang = hash(i * 3.1, salt + 5) * 6.283
    const r = radius * (0.15 + 0.8 * hash(i * 1.7, salt + 2))
    const s = (0.085 * (1 - ph) + 0.02) * k
    if (s < 0.015) continue
    put(P.flameHot, x + Math.cos(ang) * r + Math.sin(ph * 9 + i) * 0.14, 0.12 + ph * (1.2 + 0.8 * hash(i, salt + 8)), z + Math.sin(ang) * r + Math.cos(ph * 7 + i) * 0.14, s, s, s, DIAMOND)
  }
}
function tongues(p: V3, radius: number, n: number, salt: number, t: number, k: number) {
  if (LF) {
    // Phase 32: low soft flames that jump about inside the patch (no boxes)
    const roll = Math.floor(t * 7)
    for (let i = 0; i < n; i++) {
      const a = hash(i * 3.1 + roll, salt) * Math.PI * 2
      const r = radius * (0.2 + 0.6 * hash(i * 1.7, salt + 2 + roll))
      sprUp(P.sFlameUp, p.x + Math.cos(a) * r, p.z + Math.sin(a) * r, (0.5 + 0.9 * flick(t, salt + i * 13)) * k, 0.6)
    }
    return
  }
  for (let i = 0; i < n; i++) {
    const a = hash(i * 3.1, salt) * Math.PI * 2
    const r = radius * (0.25 + 0.6 * hash(i * 1.7, salt + 2))
    const hgt = (0.35 + 0.75 * flick(t, salt + i * 13)) * k
    put(i % 3 === 0 ? P.flameHot : P.flame, p.x + Math.cos(a) * r, hgt / 2 + 0.05, p.z + Math.sin(a) * r, 0.2 * k, hgt, 0.2 * k)
  }
}
function drawFireBreath(c: Ctx) {
  const { a, t, run, mouth } = c
  const sw = fireSweep(a, c.f)
  const u = clamp((t - sw.t0) / (sw.t1 - sw.t0), 0, 1)
  const wp = clamp(t / a.windup, 0, 1)
  if (crossed(run, t, sw.t0)) sfx('hydra/fire_breath', mouth, 1)
  if (t < sw.t0) {
    // WARN / IMMINENT: the exact strip the flame point will cross, arrow heads running the way it sweeps; in the
    // last moment the end it lands on first fills up
    stage(sw.t0 - t)
    stadium(P.rimFire, sw.p0, sw.p1, sw.radius)
    chevrons(P.rimFire, sw.p0, sw.p1, sw.radius, 3)
    if (imm > 0) disc(P.tgFire, sw.p0, sw.radius * imm, c.layer)
    mouthTie(P.rimFire, mouth, sw.p0, t)
    // the throat glows: a dark ember ball with a core that swells in the open mouth, sparks sucked in faster and faster
    ball(P.bomb, mouth, (0.45 + 0.5 * wp) * c.f.rs)
    ball(P.coreFire, mouth, 0.2 + 0.5 * wp + 0.1 * flick(t, a.id))
    spr(P.sGlowFire, mouth.x, mouth.y, mouth.z, (0.9 + 1.3 * wp) * c.f.rs)
    for (let i = 0; i < 5; i++) {
      const ph = 1 - frac(t * (1.6 + 1.6 * wp) + i / 5)
      const ang = i * 1.9 + a.id
      const r = ph * (1.2 + 0.8 * wp)
      const sz = LF ? 0.05 + 0.07 * ph : 0.13 // Phase 32: sparks (small diamonds that shrink as they are swallowed), not cubes
      put(P.flameHot, mouth.x + Math.cos(ang) * r, mouth.y + Math.sin(ang * 1.3) * r * 0.7, mouth.z + Math.sin(ang) * r, sz, sz, sz, LF ? DIAMOND : IDENT)
    }
    return
  }
  if (t < sw.t1) {
    const g = lerp3(sw.p0, sw.p1, u)
    // the strip still ahead of the flame stays marked, in the imminent look: it is next
    stage(0)
    stadium(P.rimFire, g, sw.p1, sw.radius)
    // cone: shards run from the mouth to the ground point, spreading to the hazard radius
    const dx = g.x - mouth.x
    const dy = g.y - mouth.y
    const dz = g.z - mouth.z
    const L = Math.hypot(dx, dy, dz) || 1
    const ux = dx / L
    const uy = dy / L
    const uz = dz / L
    // two vectors across the stream
    const hl = Math.hypot(ux, uz) || 1
    const e1x = -uz / hl
    const e1z = ux / hl
    const e2x = uy * e1z
    const e2y = uz * e1x - ux * e1z
    const e2z = -uy * e1x
    const tt = t - sw.t0
    // Phase 31: a CONE OF FLAME. (The Phase 28 jet was a chain of long thick boxes in a pale yellow at emissive 1.6:
    // in the Explorer a beam of cream slabs.) Now: many SHORT flat pieces that fly down the stream, each rolled
    // differently about its own length and leaning outwards, fanning out from the mouth to the hazard circle. Three
    // saturated layers by their place in the cone: a narrow orange-yellow core, the orange-red body, dark red edges.
    // No piece is longer than ~1 m or thicker than ~0.3 m; soft flame sprites ride on top of them.
    const sway = (k: number) => Math.sin(tt * 7 - k * 6) * 0.45 * k * c.f.rs
    const along = (k: number): V3 => {
      const w = sway(k)
      return { x: mouth.x + dx * k + e1x * w, y: mouth.y + dy * k, z: mouth.z + dz * k + e1z * w }
    }
    if (LF) {
      // Phase 32: A DIRECTED JET. A narrow hot core (three soft streaks chained down the swaying axis, widening
      // towards the ground), tongues of flame that flow down it tip first, grow as they go and curl off its edge,
      // and sparks torn off the outside. Nothing here is a box bigger than a spark.
      const rs = c.f.rs
      for (let s = 0; s < 3; s++) {
        const p = along(s * 0.3)
        const q = along(Math.min(1, s * 0.3 + 0.42))
        cross(P.xCoreFire, p.x, p.y, p.z, q.x, Math.max(0.15, q.y), q.z, (0.6 + 0.5 * s) * rs * (0.85 + 0.3 * flick(t, s + 7)))
      }
      const N = 14
      for (let i = 0; i < N; i++) {
        const ph = frac(tt * 1.6 + i / N + hash(i, 4) * 0.25) // 0 = mouth .. 1 = ground point
        const ring = hash(i, 9) // 0 = axis .. 1 = edge
        const cone = 0.12 + sw.radius * 0.7 * ph * (0.35 + 0.65 * ph)
        const ang = i * 2.399 + tt * 2.2
        const ca = Math.cos(ang)
        const sa = Math.sin(ang)
        const ox = e1x * ca + e2x * sa
        const oy = e2y * sa
        const oz = e1z * ca + e2z * sa
        const off = cone * ring
        const w = sway(ph)
        const d = L * ph
        const bx = mouth.x + ux * d + ox * off + e1x * w
        const by = Math.max(0.15, mouth.y + uy * d + oy * off)
        const bz = mouth.z + uz * d + oz * off + e1z * w
        const len = Math.min((0.9 + 1.9 * ph) * rs * (0.8 + 0.4 * hash(i, 13)), Math.max(0.4, L * (1.12 - ph)))
        const lean = 0.2 + 0.9 * ring * ph // the further down and the further out, the more it curls away
        const wide = (0.7 + 1.5 * ph) * rs * (0.8 + 0.4 * flick(t, i + 20))
        cross(P.xFlame, bx, by, bz, bx + (ux + ox * lean) * len, Math.max(0.1, by + (uy + oy * lean) * len), bz + (uz + oz * lean) * len, wide, i % 2 === 0)
      }
      for (let i = 0; i < 8; i++) {
        const ph = frac(tt * 2.4 + i / 8 + hash(i, 31) * 0.4)
        const ang = i * 2.1 + tt * 5
        const off = (0.2 + sw.radius * 0.85 * ph) * (0.8 + 0.4 * hash(i, 33))
        const d = L * ph
        const s = 0.05 + 0.06 * (1 - ph)
        put(P.flameHot, mouth.x + ux * d + (e1x * Math.cos(ang) + e2x * Math.sin(ang)) * off, Math.max(0.1, mouth.y + uy * d + e2y * Math.sin(ang) * off), mouth.z + uz * d + (e1z * Math.cos(ang) + e2z * Math.sin(ang)) * off, s, s, s, DIAMOND)
      }
      // STRIKE: the moment the jet leaves the mouth pops (a spark star and a swollen glow for a fifth of a second)
      if (tt < 0.2) {
        const q = 1 - tt / 0.2
        spr(P.sSparkFire, mouth.x, mouth.y, mouth.z, 3.2 * q * rs)
        spr(P.sGlowFire, g.x, 0.6, g.z, sw.radius * 1.6 * q)
      }
    }
    const PIECES = LF ? 0 : 40
    for (let i = 0; i < PIECES; i++) {
      const ph = frac(tt * 2.3 + i / PIECES + hash(i, 4) * 0.3) // 0 = mouth .. 1 = ground point
      const ring = hash(i, 9) // 0 = axis of the cone .. 1 = its edge
      const cone = 0.1 + sw.radius * 0.8 * ph * (0.35 + 0.65 * ph)
      const ang = i * 2.399 + tt * 4
      const ca = Math.cos(ang)
      const sa = Math.sin(ang)
      // outward direction at this piece (across the stream)
      const ox = e1x * ca + e2x * sa
      const oy = e2y * sa
      const oz = e1z * ca + e2z * sa
      const off = cone * ring
      const w = sway(ph)
      const d = L * ph
      const px = mouth.x + ux * d + ox * off + e1x * w
      const py = Math.max(0.12, mouth.y + uy * d + oy * off)
      const pz = mouth.z + uz * d + oz * off + e1z * w
      const len = (0.35 + 0.5 * ph) * (0.7 + 0.5 * hash(i, 13))
      const lean = 0.5 * ring
      const wide = (0.09 + 0.17 * ph) * c.f.rs * (0.75 + 0.5 * flick(t, i + 20)) * (ring < 0.3 ? 0.7 : 1)
      const roll = i * 1.3
      const cr = Math.cos(roll)
      const sr = Math.sin(roll)
      leaf(
        ring < 0.3 ? P.flameHot : ring < 0.72 ? P.flame : P.flameDark,
        px - (ux + ox * lean) * len,
        py - (uy + oy * lean) * len,
        pz - (uz + oz * lean) * len,
        px,
        py,
        pz,
        wide,
        wide * 0.45,
        e1x * cr + e2x * sr,
        e2y * sr + 0.001,
        e1z * cr + e2z * sr
      )
    }
    ball(P.coreFire, mouth, 0.4 + 0.12 * flick(t, a.id))
    // soft flames ride on the cone (small and hot at the mouth, big and ragged where it lands), a glow in the throat,
    // flames standing on the ground point and smoke rolling up from it
    spr(P.sGlowFire, mouth.x, mouth.y, mouth.z, 1.4 * c.f.rs)
    for (let i = 0; i < 12; i++) {
      const ph = frac(tt * 1.9 + i / 12)
      if (LF && ph < 0.5) continue // Phase 32: the upper half of the jet is the directed tongues only; the soft flames billow where it lands
      const q = along(ph)
      const sz = (0.45 + 1.6 * ph) * c.f.rs * (0.8 + 0.4 * flick(t, i + 40))
      const wob = (hash(i, 17) - 0.5) * sw.radius * 0.7 * ph
      spr(P.sFlame, q.x + e1x * wob, q.y + sz * 0.15, q.z + e1z * wob, sz * 0.75, sz)
    }
    for (let i = 0; i < 3; i++) {
      const ang = i * 2.094 + a.id + Math.floor(t * 9) * 0.9
      const r = sw.radius * 0.45
      sprUp(P.sFlameUp, g.x + Math.cos(ang) * r, g.z + Math.sin(ang) * r, 1.0 + 0.9 * flick(t, i + 50))
    }
    for (let i = 0; i < 2; i++) {
      const ph = frac(tt * 0.8 + i / 2)
      spr(P.sSmoke, g.x + (hash(i, a.id) - 0.5) * sw.radius, 0.9 + 2.4 * ph, g.z + (hash(i, a.id + 2) - 0.5) * sw.radius, (0.9 + 1.5 * ph) * (1 - ph * ph))
    }
    // where it lands: the hazard circle, hot, with low tongues
    disc(P.hotFire, g, sw.radius * (0.94 + 0.06 * flick(t, 3)), c.layer + 2)
    tongues(g, sw.radius, 6, a.id, t, 1)
    if (Math.floor(t * 5) !== Math.floor(run.prev * 5)) burst(up(g, 0.2), FIRE, 3, 3, 0.12, -5)
    if (LF) embers(g.x, g.z, sw.radius, 5, a.id + 3, t, 1)
  } else if (LF && t < sw.t1 + 0.7) embers(sw.p1.x, sw.p1.z, sw.radius, 6, a.id + 3, t, 1 - (t - sw.t1) / 0.7) // the last sparks outlive the jet
  // burning strip
  const strip = fireStrip(a, c.f)
  for (let i = 0; i < strip.length; i++) {
    const s = strip[i]
    if (i % 2 === 1 && crossed(run, t, s.from)) scar(SC_SCORCH, s.pos, s.radius * 1.15)
    if (t < s.from - 0.2 || t >= s.to) continue
    const k = clamp((s.to - t) / 0.5, 0, 1)
    // Phase 32: the soft glow keeps the full radius for as long as the patch burns (it hurts to the end); the flames die down
    disc(P.hotFire, s.pos, LF ? s.radius * (0.78 + 0.3 * k) : s.radius * (0.55 + 0.45 * k), c.layer + 1)
    tongues(s.pos, s.radius, 2, a.id + i * 17, t, 0.5 + 0.5 * k)
    if (LF) embers(s.pos.x, s.pos.z, s.radius, 2, a.id + i * 7, t, 0.5 + 0.5 * k)
    // the burning ground: one soft flame on every second patch, jumping about inside it
    if (i % 2 === 0) {
      const ang = hash(i, Math.floor(t * 8)) * 6.283
      sprUp(P.sFlameUp, s.pos.x + Math.cos(ang) * s.radius * 0.4, s.pos.z + Math.sin(ang) * s.radius * 0.4, (0.5 + 0.6 * flick(t, i + 60)) * (0.4 + 0.6 * k))
    }
  }
}

// ---------------------------------------------------------------------------
// ice breath: crystals shoot along a low line growing away from the hydra, a thin flat mist sheet runs with the
// front, and the line freezes into a wall of patches that stays for a while.
// ---------------------------------------------------------------------------
function drawIceBreath(c: Ctx) {
  const { a, t, run, mouth } = c
  const il = iceLine(a, c.f)
  const wp = clamp(t / a.windup, 0, 1)
  if (crossed(run, t, il.t0)) sfx('hydra/ice_breath', mouth, 1)
  if (t < il.t0) {
    // WARN / IMMINENT: the whole wall-to-be, arrow heads running away from the hydra (the way the ice will grow)
    stage(il.t0 - t)
    stadium(P.rimIce, il.near, il.far, il.patchRadius)
    chevrons(P.rimIce, il.near, il.far, il.patchRadius, 3)
    if (imm > 0) disc(P.tgIce, il.near, il.patchRadius * imm, c.layer)
    mouthTie(P.rimIce, mouth, il.near, t)
    // frost gathers on the muzzle: a crust of crystals grows out of the snout while splinters are drawn in
    ball(P.coreIce, mouth, 0.2 + 0.4 * wp)
    for (let j = 0; j < 4; j++) {
      const ang = j * 1.7 + a.id
      const ln = (0.2 + 0.75 * wp) * (0.6 + 0.4 * hash(j, a.id)) * c.f.rs
      // Phase 32: crystal blades (needle sprites) instead of box bars
      if (LI) cross(P.xShard, mouth.x, mouth.y, mouth.z, mouth.x + Math.cos(ang) * ln * 1.3, mouth.y + (0.25 + 0.5 * hash(j, 3)) * ln * 1.3, mouth.z + Math.sin(ang) * ln * 1.3, 0.42 * c.f.rs)
      else beam(P.crystal, mouth, { x: mouth.x + Math.cos(ang) * ln, y: mouth.y + (0.25 + 0.5 * hash(j, 3)) * ln, z: mouth.z + Math.sin(ang) * ln }, 0.13 * c.f.rs)
    }
    for (let i = 0; i < 4; i++) {
      const ph = 1 - frac(t * 1.7 + i / 4)
      const ang = i * 2.4 + a.id * 0.7
      const r0 = 0.3 + ph * 1.6
      const r1 = r0 - 0.3
      // (Phase 32: cold mist drawn into the mouth, not bars)
      if (LI) spr(P.sMist, mouth.x + Math.cos(ang) * r0, mouth.y + Math.sin(ang * 1.7) * r0 * 0.6, mouth.z + Math.sin(ang) * r0, 0.25 + 0.5 * ph)
      else beam(P.crystal, { x: mouth.x + Math.cos(ang) * r0, y: mouth.y + Math.sin(ang * 1.7) * r0 * 0.6, z: mouth.z + Math.sin(ang) * r0 }, { x: mouth.x + Math.cos(ang) * r1, y: mouth.y + Math.sin(ang * 1.7) * r1 * 0.6, z: mouth.z + Math.sin(ang) * r1 }, 0.07)
    }
    return
  }
  const u = clamp((t - il.t0) / (il.t1 - il.t0), 0, 1)
  const front = lerp3(il.near, il.far, u)
  if (t < il.t1) {
    // the part of the line the breath has not reached yet: next, so in the imminent look
    stage(0)
    stadium(P.rimIce, front, il.far, il.patchRadius)
    const N = 12
    const tt = t - il.t0
    if (LI) {
      // Phase 32: A STREAM OF COLD AIR. A soft pale core from the mouth to the frost front, needles carried in it
      // tip first (they spread as they go), mist that swells along it (below), no bars and no flat sheets.
      const rs = c.f.rs
      const fy = 0.35
      cross(P.xCoreIce, mouth.x, mouth.y, mouth.z, front.x, fy, front.z, (1.0 + 0.15 * flick(t, 5)) * rs)
      cross(P.xCoreIce, (mouth.x + front.x) / 2, (mouth.y + fy) / 2, (mouth.z + front.z) / 2, front.x, fy, front.z, 1.7 * rs, true)
      for (let i = 0; i < 9; i++) {
        const ph = frac(tt * 2.7 + i / 9 + hash(i, 12) * 0.2)
        const k0 = Math.max(0, ph - 0.1)
        const w = 0.9 * ph
        const ox = (hash(i, 1) - 0.5) * w
        const oy = (hash(i, 2) - 0.5) * w * 0.7
        const oz = (hash(i, 3) - 0.5) * w
        cross(P.xShard, mouth.x + (front.x - mouth.x) * k0 + ox, Math.max(0.1, mouth.y + (fy - mouth.y) * k0 + oy), mouth.z + (front.z - mouth.z) * k0 + oz, mouth.x + (front.x - mouth.x) * ph + ox, Math.max(0.1, mouth.y + (fy - mouth.y) * ph + oy), mouth.z + (front.z - mouth.z) * ph + oz, (i % 3 === 0 ? 0.36 : 0.24) * rs, i % 2 === 0)
      }
      // STRIKE: the breath bursts out of the muzzle
      if (tt < 0.2) spr(P.sFrost, mouth.x, mouth.y, mouth.z, 2.6 * (1 - tt / 0.2) * rs)
      // the frost front rolls over the floor as low mist
      spr(P.sMist, front.x, 0.4, front.z, il.patchRadius * 1.5)
      const back = lerp3(il.near, il.far, Math.max(0, u - 0.14))
      spr(P.sMist, back.x, 0.5, back.z, il.patchRadius * 1.1)
    }
    for (let i = 0; i < (LI ? 0 : N); i++) {
      const ph = frac(tt * 3.1 + i / N)
      const p = lerp3(mouth, front, ph)
      const q = lerp3(mouth, front, Math.max(0, ph - 0.06))
      const w = 0.5 * ph
      const ox = (hash(i, 1) - 0.5) * w
      const oy = (hash(i, 2) - 0.5) * w
      beam(P.crystal, { x: q.x + ox, y: q.y + oy, z: q.z + ox }, { x: p.x + ox, y: p.y + oy, z: p.z + ox }, (i % 4 === 0 ? 0.22 : 0.13) * c.f.rs)
    }
    ball(P.coreIce, mouth, 0.4)
    // Phase 30: cold mist flowing down the stream (it swells as it goes) and a crystal burst flickering on the front
    for (let i = 0; i < 6; i++) {
      const ph = frac(tt * 1.4 + i / 6)
      const p = lerp3(mouth, front, ph)
      spr(P.sMist, p.x + (hash(i, 6) - 0.5) * ph, p.y + 0.25 * ph, p.z + (hash(i, 8) - 0.5) * ph, (0.5 + 1.5 * ph) * c.f.rs)
    }
    spr(P.sFrost, front.x, 0.55, front.z, il.patchRadius * (1.5 + 0.3 * flick(t, 71)))
    // mist sheet: flat, ankle high
    if (!LI) {
      disc(P.mist, up(front, 0.18), il.patchRadius * 0.95, 0)
      disc(P.mist, up(lerp3(il.near, il.far, Math.max(0, u - 0.12)), 0.3), il.patchRadius * 0.7, 1)
    }
  } else if (LI && t < il.t1 + 0.8) {
    // Phase 32 AFTERIMAGE: the cold air hangs along the path of the breath for a moment, sinking and thinning
    const k = (t - il.t1) / 0.8
    for (let i = 0; i < 5; i++) {
      const ph = (i + 0.5) / 5
      const p = lerp3(mouth, il.far, ph)
      spr(P.sMist, p.x + (hash(i, 6) - 0.5) * 0.8, Math.max(0.3, p.y * (1 - 0.5 * k) + 0.2), p.z + (hash(i, 8) - 0.5) * 0.8, (0.9 + 1.2 * ph) * (1 - k) * c.f.rs)
    }
  }
  const lx = il.far.x - il.near.x
  const lz = il.far.z - il.near.z
  const ll = Math.hypot(lx, lz) || 1
  for (let k = 0; k < il.patches.length; k++) {
    const p = il.patches[k]
    if (t < p.appear) continue
    if (crossed(run, t, p.appear) && k % 2 === 1) {
      sfx('hydra/ice_shatter', p.pos, 0.6, 1.3)
      scar(SC_FROST, p.pos, il.patchRadius * 1.1)
    }
    // the ice GROWS: the patch spreads out of the breath front and its spikes shoot up a beat later, overshooting
    const age = t - p.appear
    const grow = clamp(age / 0.25, 0, 1)
    const spike = clamp((age - 0.06) / 0.22, 0, 1)
    const over = spike < 1 ? spike * (1.25 - 0.25 * spike) : 1
    const fade = clamp((il.end - t) / 0.45, 0, 1)
    if (LI) {
      // (the patch hurts until il.end - 0.25: the mark is gone a moment before the record ends, never after)
      if (t >= il.end - 0.15) continue
      // Phase 32: A COLD TRACE, not slabs. The patch is the soft frost-coloured mark (its rim = exactly where it
      // hurts, for as long as it hurts), rime spread over it, and two crystal blades standing in it that lean the
      // way the breath ran; the blades sink in the last moment, the mark stays to the end.
      stage(99)
      const sI = softOf.get(P.rimIce)
      if (sI) softMark(sI, p.pos.x, p.pos.z, il.patchRadius * Math.min(1, age / 0.1))
      else disc(P.hotIce, p.pos, il.patchRadius, c.layer + 1)
      const rd = il.patchRadius * 2.5 * grow
      if (rd > 0.05) put(P.fRime, p.pos.x, 0.058 + k * 0.0009, p.pos.z, rd, rd, 1, flatYaw(hash(k, a.id) * 6.283))
      if (age < 0.4) spr(P.sFrost, p.pos.x, 0.5, p.pos.z, il.patchRadius * 2.4 * Math.min(1, age * 8) * (1 - age / 0.4))
      for (let j = 0; j < 2; j++) {
        const side = j === 0 ? (k % 2 === 0 ? 0.25 : -0.25) : k % 2 === 0 ? -0.6 : 0.6
        const r = il.patchRadius * side
        const hgt = (j === 0 ? 1.5 : 0.85) * over * fade
        if (hgt < 0.08) continue
        const bx = p.pos.x - (lz / ll) * r
        const bz = p.pos.z + (lx / ll) * r
        const leanK = 0.4 + 0.3 * hash(k, j)
        cross(P.xShard, bx, 0.0, bz, bx + (lx / ll) * hgt * leanK, hgt, bz + (lz / ll) * hgt * leanK, (j === 0 ? 0.62 : 0.42) * (0.6 + 0.4 * fade), (k + j) % 2 === 0)
      }
      continue
    }
    disc(P.hotIce, p.pos, il.patchRadius * grow * fade, c.layer + 1)
    // the ice spreads: a crystal burst pops on each new patch
    if (age < 0.4) spr(P.sFrost, p.pos.x, 0.5, p.pos.z, il.patchRadius * 2.4 * Math.min(1, age * 8) * (1 - age / 0.4))
    // frost spikes thrown up by the breath: every one leans AWAY from the hydra along the line, so the wall shows
    // which way the breath ran (a tall one in the middle, two short ones beside it)
    if (fade > 0.3) {
      for (let j = 0; j < 3; j++) {
        const side = j === 0 ? 0 : j === 1 ? 1 : -1
        const r = il.patchRadius * 0.5 * side
        const hgt = (j === 0 ? 1.15 : 0.65) * over
        if (hgt < 0.05) continue
        const bx = p.pos.x - (lz / ll) * r
        const bz = p.pos.z + (lx / ll) * r
        const leanK = 0.55 + 0.25 * hash(k, j)
        beam(P.crystal, { x: bx, y: 0.02, z: bz }, { x: bx + (lx / ll) * hgt * leanK, y: hgt, z: bz + (lz / ll) * hgt * leanK }, j === 0 ? 0.34 : 0.24)
      }
    }
  }
}

// ---------------------------------------------------------------------------
// fire bomb: forms in the mouth, is lobbed in an arc; its blast circle is rimmed from the moment it is aimed.
// ---------------------------------------------------------------------------
function drawFireBomb(c: Ctx) {
  const { a, t, run, mouth } = c
  const h = HAZ.fireBomb
  const list = bombs(a, c.f)
  const wp = clamp(t / a.windup, 0, 1)
  if (t < a.windup) {
    // the bomb visibly forms between the jaws: a dark ball swelling to flight size, a core inside, embers circling in
    ball(P.bomb, mouth, (0.25 + 0.75 * wp) * c.f.rs)
    ball(P.coreFire, up(mouth, (0.2 + 0.4 * wp) * c.f.rs), (0.12 + 0.3 * wp + 0.08 * flick(t, a.id)) * c.f.rs)
    spr(P.sGlowFire, mouth.x, mouth.y, mouth.z, (0.6 + 1.3 * wp) * c.f.rs)
    for (let i = 0; i < 3; i++) {
      const ang = t * (5 + 4 * wp) + i * 2.094
      const r = (1.1 - 0.5 * wp) * c.f.rs
      const sz = LF ? 0.09 : 0.14
      put(P.flameHot, mouth.x + Math.cos(ang) * r, mouth.y + Math.sin(ang * 0.7 + i) * 0.3, mouth.z + Math.sin(ang) * r, sz, sz, sz, LF ? DIAMOND : IDENT)
    }
  }
  for (let i = 0; i < list.length; i++) {
    const b = list[i]
    if (crossed(run, t, b.launch)) {
      run.launch[i] = { ...mouth }
      if (!isCut(a, i)) sfx('hydra/fire_bomb', mouth, 1)
    }
    // Phase 31: cut out of the air by a slash. It never lands: no projectile, no rim, no explosion, no sound.
    if (isCut(a, i)) continue
    if (crossed(run, t, b.land)) {
      shock(b.pos, b.radius, P.rimFire, 0.4)
      burst(up(b.pos, 0.5), FIRE, 10, 10, 0.15, 14)
      sfx('hydra/fire_explode', b.pos, 1)
      scar(SC_SCORCH, b.pos, b.radius * 0.95)
    }
    if (t >= b.land && t < b.land + 0.3) {
      // STRIKE: a flat hot disc + tongues, exactly the damage circle (no flash sphere)
      const k = (t - b.land) / 0.3
      disc(P.hotFire, b.pos, b.radius * (0.5 + 0.5 * k), c.layer + 2)
      tongues(b.pos, b.radius, 6, a.id + i * 31, t, 1.6 * (1 - k))
      // Phase 30: the blast's own shape. A soft ring opening to EXACTLY the damage radius, flames standing in it,
      // a glow that collapses, smoke
      sprFlat(P.sRingFire, b.pos.x, b.pos.z, ((2 * b.radius) / 0.86) * (0.45 + 0.55 * easeOut(k)), 0.12 + i * 0.01)
      for (let j = 0; j < 4; j++) {
        const ang = j * 1.571 + a.id + i
        const r = b.radius * (0.25 + 0.4 * hash(j, i + 3)) * (0.5 + 0.5 * k)
        sprUp(P.sFlameUp, b.pos.x + Math.cos(ang) * r, b.pos.z + Math.sin(ang) * r, (0.6 + 1.5 * (1 - k)) * (0.8 + 0.4 * flick(t, j + 80)))
      }
      spr(P.sGlowFire, b.pos.x, 0.7, b.pos.z, b.radius * 1.5 * (1 - k))
      spr(P.sSmoke, b.pos.x, 1 + 2 * k, b.pos.z, 1 + 1.6 * k)
      // Phase 32 STRIKE: a spark star that is gone in a tenth of a second
      if (LF && k < 0.4) spr(P.sSparkFire, b.pos.x, 0.9, b.pos.z, b.radius * 2.4 * (1 - k / 0.4))
    }
    // Phase 32 AFTER: embers drift up out of the crater for a moment (specks, no glow on the floor: nothing hurts any more)
    if (LF && t >= b.land + 0.1 && t < b.land + 1.0) embers(b.pos.x, b.pos.z, b.radius * 0.8, 8, a.id + i * 5, t, 1 - (t - b.land - 0.1) / 0.9)
    if (t < b.show || t >= b.land) continue
    // WARN: the exact blast circle. IMMINENT: curb + fill growing to full at the moment of impact.
    stage(b.land - t)
    ringRim(P.rimFire, b.pos, b.radius)
    if (imm > 0) disc(P.tgFire, b.pos, b.radius * imm, c.layer + i)
    if (t >= b.launch) {
      const from = run.launch[i] ?? mouth
      const k = (t - b.launch) / (b.land - b.launch)
      const arc = (kk: number) => {
        const q = lerp3(from, b.pos, kk)
        q.y += 4 * h.apex * kk * (1 - kk)
        return q
      }
      const p = arc(k)
      // Phase 31: a thing you can HIT. A solid dark-red ball with a ring of hot embers spinning round it (its
      // outline never melts into the glow), a long tapering flame tail behind it: core, body, dark edge.
      const rs = c.f.rs
      if (LF) {
        // Phase 32: A HOT CORE WITH A SEPARATE FLAME TAIL. A bright solid core in a soft glow (the thing you cut), a
        // gap, then two flame tongues and a thin hot streak streaming back along its path, and embers it sheds.
        const pv = arc(Math.max(0, k - 0.05))
        let vx = p.x - pv.x
        let vy = p.y - pv.y
        let vz = p.z - pv.z
        const vl = Math.hypot(vx, vy, vz)
        if (vl > 0.001) {
          vx /= vl
          vy /= vl
          vz /= vl
        } else {
          vx = 0
          vy = 1
          vz = 0
        }
        ball(P.bomb, p, 0.62 * rs)
        ball(P.coreFire, { x: p.x + vx * 0.12 * rs, y: p.y + vy * 0.12 * rs, z: p.z + vz * 0.12 * rs }, (0.66 + 0.06 * flick(t, i + 5)) * rs)
        spr(P.sGlowFire, p.x, p.y, p.z, 1.9 * rs)
        const tl = (2.4 + 0.8 * flick(t, i * 3 + 1)) * rs
        cross(P.xFlame, p.x - vx * 0.5 * rs, p.y - vy * 0.5 * rs, p.z - vz * 0.5 * rs, p.x - vx * tl, p.y - vy * tl, p.z - vz * tl, 1.7 * rs)
        cross(P.xFlame, p.x - vx * 0.7 * rs, p.y - vy * 0.7 * rs + 0.1, p.z - vz * 0.7 * rs, p.x - vx * tl * 0.7, p.y - vy * tl * 0.7 + 0.1, p.z - vz * tl * 0.7, 1.2 * rs, true)
        cross(P.xCoreFire, p.x - vx * 3.6 * rs, p.y - vy * 3.6 * rs, p.z - vz * 3.6 * rs, p.x - vx * 0.3 * rs, p.y - vy * 0.3 * rs, p.z - vz * 0.3 * rs, 0.7 * rs)
        for (let j = 1; j <= 4; j++) {
          const q = arc(Math.max(0, k - 0.045 * j - 0.03 * frac(t * 3 + j * 0.37)))
          const s = (0.11 - 0.018 * j) * rs
          put(P.flameHot, q.x + (hash(j, i + 2) - 0.5) * 0.7, q.y - 0.25 * j * frac(t * 3 + j * 0.37), q.z + (hash(j, i + 6) - 0.5) * 0.7, s, s, s, DIAMOND)
        }
      } else {
        ball(P.bomb, p, 1.05 * rs)
        for (let j = 0; j < 4; j++) {
          const ang = t * 9 + j * 1.571
          const tilt = 0.5 * Math.sin(t * 3 + j)
          const r = 0.72 * rs
          put(P.flameHot, p.x + Math.cos(ang) * r, p.y + tilt * r, p.z + Math.sin(ang) * r, 0.2 * rs, 0.2 * rs, 0.2 * rs, DIAMOND)
        }
        spr(P.sGlowFire, p.x, p.y, p.z, 1.7 * rs)
        for (let j = 1; j <= 3; j++) {
          const q = arc(Math.max(0, k - 0.05 * j))
          const sz = (1.25 - 0.3 * j) * rs * (0.8 + 0.4 * flick(t, i * 3 + j))
          spr(P.sFlame, q.x, q.y, q.z, sz * 0.8, sz)
        }
        for (let j = 1; j <= 4; j++) beam(j === 1 ? P.flameHot : j < 4 ? P.flame : P.flameDark, arc(Math.max(0, k - 0.04 * j)), arc(Math.max(0, k - 0.04 * (j - 1) - 0.012)), (0.34 - 0.07 * j) * rs)
      }
      // listed where it will be drawn NEXT frame: that is when the player's sweep reads the list (see PROJ)
      const pn = arc(Math.min(1, k + frameDt / Math.max(0.1, b.land - b.launch)))
      fly(a, i, 'fireBomb', pn.x, pn.y, pn.z, PROJ.bombRadius * rs, (Math.hypot(b.pos.x - from.x, from.y, b.pos.z - from.z) + h.apex) / Math.max(0.1, b.land - b.launch))
    }
  }
}

// ---------------------------------------------------------------------------
// ice shards: rims appear one by one, then the shards follow in the same order.
// ---------------------------------------------------------------------------
function drawIceShard(c: Ctx) {
  const { a, t, run, mouth } = c
  const list = shards(a, c.f)
  const rs = c.f.rs
  if (t < a.windup) ball(P.coreIce, mouth, 0.2 + 0.4 * clamp(t / a.windup, 0, 1))
  for (let i = 0; i < list.length; i++) {
    const s = list[i]
    if (crossed(run, t, s.launch)) {
      run.launch[i] = { ...mouth }
      if (i % 3 === 0 && !isCut(a, i)) sfx('hydra/ice_shard', mouth, 0.9, 1 + i * 0.04)
    }
    // Phase 31: cut out of the air by a slash. It never lands: no shard, no rim, no burst, no sound.
    if (isCut(a, i)) continue
    if (crossed(run, t, s.land)) {
      burst(up(s.pos, 0.3), ICE, 4, 6, 0.11, 14)
      if (i % 2 === 0) {
        shock(s.pos, s.radius, P.rimIce, 0.3)
        sfx('hydra/ice_shatter', s.pos, 0.7, 1 + i * 0.05)
        scar(SC_FROST, s.pos, s.radius)
      }
    }
    if (LI && t >= s.land && t < s.land + 0.3) {
      // Phase 32 STRIKE + AFTER: the needle shatters. Splinters fly out low over the floor and shrink to nothing, a
      // crystal burst pops, rime blooms and is gone with them.
      const k = (t - s.land) / 0.3
      const out = easeOut(k)
      for (let j = 0; j < 5; j++) {
        const ang = j * 1.257 + i * 0.7 + a.id
        const ca = Math.cos(ang)
        const sa = Math.sin(ang)
        const r0 = 0.15 + s.radius * 0.75 * out
        const ln = 0.75 * (1 - k) + 0.1
        const y0 = 0.15 + (0.5 + 0.5 * hash(j, i)) * 1.1 * Math.sin(Math.PI * Math.min(1, k * 1.2))
        cross(P.xShard, s.pos.x + ca * r0, y0, s.pos.z + sa * r0, s.pos.x + ca * (r0 + ln), y0 + 0.25 * (1 - 2 * k), s.pos.z + sa * (r0 + ln), 0.3 * (1 - k) * rs + 0.04, j % 2 === 0)
      }
      spr(P.sFrost, s.pos.x, 0.6, s.pos.z, s.radius * 2.2 * Math.min(1, k * 6) * (1 - k))
      const rd = s.radius * 2.3 * Math.min(1, k * 5) * (1 - k * k)
      if (rd > 0.05) put(P.fRime, s.pos.x, 0.064 + i * 0.0009, s.pos.z, rd, rd, 1, flatYaw(i * 1.3 + a.id))
    }
    if (t < s.show || t >= s.land) continue
    stage(s.land - t, 0.8)
    ringRim(P.rimIce, s.pos, s.radius)
    if (imm > 0) disc(P.tgIce, s.pos, s.radius * imm, c.layer)
    if (LI) {
      // Phase 32: NEEDLES WITH A STREAK. Over the snout: a blade hanging point down per shard (it swells when armed =
      // can be cut). In flight: a long crystal needle, tip first, a thin hard spine, a pale streak behind it.
      if (t < s.launch) {
        const ang = (i - (list.length - 1) / 2) * 0.5 + a.id
        const armed = t >= s.launch - PROJ.shardEarly
        const ln = (armed ? 0.8 : 0.55) * rs
        const tx = mouth.x + Math.sin(ang) * 0.5
        const ty = mouth.y + 0.6 + 0.12 * Math.cos(i * 1.5)
        const tz = mouth.z + Math.cos(ang) * 0.5
        cross(P.xShard, tx, ty + ln * 0.25, tz, tx, ty - ln, tz, (armed ? 0.5 : 0.32) * rs)
        if (armed) fly(a, i, 'iceShard', tx, ty - ln / 2, tz, PROJ.shardRadius, 0)
        continue
      }
      const from = run.launch[i] ?? mouth
      const k = (t - s.launch) / (s.land - s.launch)
      const dx = s.pos.x - from.x
      const dy = s.pos.y - from.y
      const dz = s.pos.z - from.z
      const k1 = Math.max(0, k - 0.11)
      const k2 = Math.max(0, k - 0.36)
      const hx = from.x + dx * k
      const hy = from.y + dy * k
      const hz = from.z + dz * k
      cross(P.xShard, from.x + dx * k1, from.y + dy * k1, from.z + dz * k1, hx, hy, hz, 0.55 * rs)
      beam(P.crystal, { x: from.x + dx * Math.max(0, k - 0.06), y: from.y + dy * Math.max(0, k - 0.06), z: from.z + dz * Math.max(0, k - 0.06) }, { x: hx, y: hy, z: hz }, 0.09 * rs)
      cross(P.xCoreIce, from.x + dx * k2, from.y + dy * k2, from.z + dz * k2, from.x + dx * k1, from.y + dy * k1, from.z + dz * k1, 0.6 * rs)
      const kn = Math.min(1, k + frameDt / Math.max(0.05, s.land - s.launch)) // next frame's place (see PROJ)
      fly(a, i, 'iceShard', from.x + dx * kn, from.y + dy * kn, from.z + dz * kn, PROJ.shardRadius, Math.hypot(dx, from.y, dz) / Math.max(0.1, s.land - s.launch))
      continue
    }
    if (t < s.launch) {
      // the volley lines up over the snout: one splinter per shard, appearing with its ground mark and hanging there
      // until its own launch. In its last moment it swells (armed): from then on a slash can cut it.
      const ang = (i - (list.length - 1) / 2) * 0.5 + a.id
      const armed = t >= s.launch - PROJ.shardEarly
      const ln = (armed ? 0.8 : 0.55) * rs
      const tx = mouth.x + Math.sin(ang) * 0.5
      const ty = mouth.y + 0.6 + 0.12 * Math.cos(i * 1.5)
      const tz = mouth.z + Math.cos(ang) * 0.5
      beam(P.crystal, { x: tx, y: ty - ln, z: tz }, { x: tx, y: ty, z: tz }, (armed ? 0.2 : 0.12) * rs)
      if (armed) fly(a, i, 'iceShard', tx, ty - ln / 2, tz, PROJ.shardRadius, 0)
      continue
    }
    // in flight (Phase 31: a thing you can HIT): a thick crystal head, a thinner tail behind it, cold mist trailing
    const from = run.launch[i] ?? mouth
    const k = (t - s.launch) / (s.land - s.launch)
    const hx = from.x + (s.pos.x - from.x) * k
    const hy = from.y + (s.pos.y - from.y) * k
    const hz = from.z + (s.pos.z - from.z) * k
    const mid = lerp3(from, s.pos, Math.max(0, k - 0.07))
    beam(P.crystal, mid, { x: hx, y: hy, z: hz }, 0.3 * rs)
    beam(P.crystal, lerp3(from, s.pos, Math.max(0, k - 0.2)), mid, 0.15 * rs)
    put(P.crystal, hx, hy, hz, 0.42 * rs, 0.42 * rs, 0.42 * rs, DIAMOND)
    spr(P.sMist, mid.x, mid.y, mid.z, 1.1 * rs)
    const kn = Math.min(1, k + frameDt / Math.max(0.05, s.land - s.launch)) // next frame's place (see PROJ)
    fly(a, i, 'iceShard', from.x + (s.pos.x - from.x) * kn, from.y + (s.pos.y - from.y) * kn, from.z + (s.pos.z - from.z) * kn, PROJ.shardRadius, Math.hypot(s.pos.x - from.x, from.y, s.pos.z - from.z) / Math.max(0.1, s.land - s.launch))
  }
}

/** Strike point of a bolt: a white core and six short opaque streaks shooting out over the floor (k 0..1 = its age). */
function strikeStar(p: V3, radius: number, k: number, salt: number) {
  ball(P.coreBolt, { x: p.x, y: 0.25, z: p.z }, 0.7 * (1 - k))
  for (let i = 0; i < 6; i++) {
    const ang = i * 1.047 + hash(i, salt) * 0.7
    const r0 = radius * (0.15 + 0.5 * k)
    const r1 = radius * (0.55 + 0.6 * k) * (0.7 + 0.5 * hash(i, salt + 3))
    beam(P.boltSeg, { x: p.x + Math.cos(ang) * r0, y: 0.12, z: p.z + Math.sin(ang) * r0 }, { x: p.x + Math.cos(ang) * r1, y: 0.12, z: p.z + Math.sin(ang) * r1 }, 0.12 * (1 - k) + 0.03, 0.06)
  }
}
/** Charge crackling on the horns of a storm head (k 0..1): two short arcs above the head, growing. */
function hornCharge(c: Ctx, k: number) {
  const hp = c.a.headId ? pose.headPos(c.a.headId) : null
  if (!hp) return
  const sc = c.head ? c.head.scale : 1
  const top = { x: hp.x, y: hp.y + 1.1 * sc, z: hp.z }
  const bucket = Math.floor(clock() * 16)
  for (let i = 0; i < 2; i++) {
    const ang = hash(bucket + i * 3.7, c.a.id) * Math.PI * 2
    const r = (0.7 + 1.1 * k) * sc
    jagged(P.boltSeg, top, { x: top.x + Math.cos(ang) * r, y: top.y + (0.3 + 0.9 * hash(bucket, i + 2)) * r, z: top.z + Math.sin(ang) * r }, 3, 0.22, 0.05 + 0.03 * k, c.a.id + i * 5, 0)
  }
}
/** Rim of the ground under the part of a bolt line that is low enough to hit a player (below ~3.2 m). */
function boltTrack(mouth: V3, end: V3, R: number) {
  const dy = end.y - mouth.y
  let s0 = 0
  if (mouth.y > 3.2) {
    if (dy > -0.01) return
    s0 = (3.2 - mouth.y) / dy
    if (s0 >= 1) return
  }
  stadium(P.rimBolt, { x: mouth.x + (end.x - mouth.x) * s0, y: 0, z: mouth.z + (end.z - mouth.z) * s0 }, end, R)
}

// ---------------------------------------------------------------------------
// bolt: a hair-thin aiming line follows (and leads) the target with a small ground ring under it, locks (the
// ground under the line is rimmed), then a jagged branching bolt fires along the locked line.
// ---------------------------------------------------------------------------
function drawBoltShot(c: Ctx) {
  const { a, t, run, mouth } = c
  const h = HAZ.boltShot
  const lockAt = boltLockAt(a)
  if (crossed(run, t, 0)) sfx('hydra/bolt_charge', mouth, 1)
  if (t < a.windup) hornCharge(c, clamp(t / a.windup, 0, 1))
  if (!run.aim) {
    // aim seen on this client: follows the target until the lock, then stays (the target's own client decides
    // the damage, so its view is the truth). A client that first sees the record after the lock uses targetPos.
    let aim = run.track ?? up(a.targetPos, 1.1)
    if (t < lockAt) {
      if (isDirectSeed(a.seed)) {
        if (a.targetId === world.local.id) aim = boltTrackAim(a, t, c.chest, myVel)
        else {
          const p = world.players[a.targetId]
          if (p) aim = up(p.pos, 1.1)
        }
        run.track = aim
      }
      // WARN (still tracking): the hair line and a thin precise ring where it points
      // (Phase 32: a hair-thin thread that flickers: it is a line of sight, not an object)
      if (!LS) beam(P.aimBolt, mouth, boltEnd(mouth, aim), 0.07)
      else if (flick(t, a.id + 2) > 0.3) beam(P.aimBolt, mouth, boltEnd(mouth, aim), 0.035)
      stage(99, 0.7)
      ringRim(P.rimBolt, aim, h.radius)
      ball(P.coreBolt, mouth, 0.2 + 0.4 * (t / a.windup))
      return
    }
    run.aim = aim
  }
  const end = boltEnd(mouth, run.aim)
  if (t < a.windup) {
    // LOCKED: the ground under the line is rimmed (exact width of the bolt); IMMINENT in the last moment
    const k = (t - lockAt) / Math.max(0.05, a.windup - lockAt)
    if (!LS) beam(P.aimBolt, mouth, end, 0.1 + 0.1 * k + 0.06 * flick(t, a.id))
    else {
      // Phase 32: the locked line is a thin steady thread with short arcs that jump along it, more of them as it charges
      beam(P.aimBolt, mouth, end, 0.04 + 0.03 * k)
      const bucket = Math.floor(clock() * 18)
      const lx = end.x - mouth.x
      const ly = end.y - mouth.y
      const lz = end.z - mouth.z
      const ll = Math.hypot(lx, ly, lz) || 1
      for (let j = 0; j < (k > 0.5 ? 4 : 2); j++) {
        const s0 = hash(bucket + j * 5.3, a.id) * 0.9
        const s1 = Math.min(1, s0 + (1.4 + 1.2 * hash(bucket, j + 3)) / ll)
        cross(P.xArc, mouth.x + lx * s0, mouth.y + ly * s0, mouth.z + lz * s0, mouth.x + lx * s1, mouth.y + ly * s1, mouth.z + lz * s1, 0.55 + 0.35 * k, (bucket + j) % 2 === 0)
      }
    }
    stage(a.windup - t)
    stripFill = false
    boltTrack(mouth, end, h.radius)
    stripFill = true
    // (soft tell: the fill grows where the bolt is aimed)
    const sB = softOf.get(P.rimBolt)
    if (sB) softFill(sB, run.aim.x, run.aim.z, h.radius)
    if (imm > 0) {
      disc(P.tgBolt, { x: run.aim.x, y: 0, z: run.aim.z }, h.radius * imm, c.layer)
      if (end.y < 1.5) disc(P.tgBolt, { x: end.x, y: 0, z: end.z }, h.radius * imm, c.layer + 1)
    }
    ball(P.coreBolt, mouth, 0.4 + 0.3 * k + 0.12 * flick(t, 9))
    spr(P.sGlowBolt, mouth.x, mouth.y, mouth.z, 0.8 + 0.9 * k)
    // crackle along the locked line
    jagged(P.boltSeg, mouth, lerp3(mouth, end, 0.25 + 0.2 * k), 3, 0.35, 0.05, a.id, 0)
    return
  }
  if (crossed(run, t, a.windup)) {
    sfx('hydra/bolt_fire', mouth, 1)
    burst(end, BOLT, 5, 8, 0.1, 10)
    shock(end, 2.2, P.rimBolt, 0.25)
    if (end.y < 1.5) scar(SC_BOLT, end, 1.5)
  }
  const k = (t - a.windup) / h.flash
  if (k < 1) {
    // STRIKE: a sharp straight core inside the jagged bolt, short branches, a star where it meets the floor
    if (LS) {
      // Phase 32: A FLASH ALONG ITS LINE. Forked arcs laid end to end and re-drawn (mirrored, shifted) ~20 times a
      // second, a pale core that thins to nothing, one hair-thin hard line so the path stays exact; no thick bars.
      const bucket = Math.floor(clock() * 20)
      const lx = end.x - mouth.x
      const ly = end.y - mouth.y
      const lz = end.z - mouth.z
      const ll = Math.hypot(lx, ly, lz) || 1
      const n = Math.max(2, Math.min(5, Math.round(ll / 5)))
      const shift = (hash(bucket, a.id) - 0.5) * 0.25
      for (let j = 0; j < n; j++) {
        const s0 = clamp(j / n + (j > 0 ? shift / n : 0), 0, 1)
        const s1 = clamp((j + 1) / n + (j < n - 1 ? shift / n : 0) + 0.02, 0, 1)
        cross(P.xArc, mouth.x + lx * s0, mouth.y + ly * s0, mouth.z + lz * s0, mouth.x + lx * s1, mouth.y + ly * s1, mouth.z + lz * s1, (2.0 - 1.1 * k) * (0.85 + 0.3 * hash(bucket + j, 7)), (bucket + j) % 2 === 0)
      }
      crossV(P.xCoreBolt, mouth, end, 0.9 * (1 - k) + 0.12)
      beam(P.core2, mouth, end, 0.05 * (1 - k) + 0.02)
      if (k < 0.4) {
        // the flash itself: light along the whole line for a tenth of a second
        const q = 1 - k / 0.4
        for (let j = 1; j <= 3; j++) spr(P.sFlashBolt, mouth.x + (lx * j) / 4, Math.max(0.4, mouth.y + (ly * j) / 4), mouth.z + (lz * j) / 4, 2.6 * q)
      }
    } else {
      beam(P.core2, mouth, end, 0.12 * (1 - k) + 0.03)
      jagged(P.boltSeg, mouth, end, 7, 0.55, 0.3 - 0.18 * k, a.id, 2)
      jagged(P.boltSeg, mouth, end, 5, 0.3, 0.14, a.id + 3, 0)
    }
    disc(P.hotBolt, { x: end.x, y: 0, z: end.z }, 1.3 * (1 - k), c.layer + 2)
    if (end.y < 1.5) strikeStar(end, 1.8, k, a.id)
    // Phase 30: a hot glow in the mouth and where it strikes, a four-point star on the strike for the first half
    spr(P.sGlowBolt, mouth.x, mouth.y, mouth.z, 1.6 * (1 - k) + 0.4)
    spr(P.sGlowBolt, end.x, Math.max(0.3, end.y), end.z, 2.4 * (1 - k) + 0.3)
    if (k < 0.5) spr(P.sSpark, end.x, Math.max(0.3, end.y), end.z, 3.4 * (1 - 2 * k))
  } else if (k < 1.8) {
    if (LS) {
      // Phase 32 AFTER: a brief afterglow. Two short arcs wink along the line, thinner each frame, then nothing.
      const q = 1 - (k - 1) / 0.8
      const bucket = Math.floor(clock() * 16)
      for (let j = 0; j < 2; j++) {
        const s0 = hash(bucket + j * 3.1, a.id + 4) * 0.85
        const s1 = Math.min(1, s0 + 0.12)
        cross(P.xArc, mouth.x + (end.x - mouth.x) * s0, mouth.y + (end.y - mouth.y) * s0, mouth.z + (end.z - mouth.z) * s0, mouth.x + (end.x - mouth.x) * s1, mouth.y + (end.y - mouth.y) * s1, mouth.z + (end.z - mouth.z) * s1, 0.7 * q + 0.1, j === 0)
      }
      crossV(P.xCoreBolt, mouth, end, 0.22 * q)
    } else jagged(P.boltSeg, mouth, end, 6, 0.7, 0.07, a.id + 7, 1)
  }
}

// ---------------------------------------------------------------------------
// sky strike: rimmed circles with a precise centre cross, a hair line above the next one, then a jagged bolt
// with a sharp core from the sky.
// ---------------------------------------------------------------------------
/** Phase 32: seconds of crackle on the floor after a sky strike (LOOK.storm). */
const SKY_CRACKLE = 0.9
function drawSkyStrike(c: Ctx) {
  const { a, t, run, mouth } = c
  const h = HAZ.skyStrike
  const list = skyCircles(a, c.f)
  if (crossed(run, t, 0)) sfx('hydra/sky_warn', mouth, 1)
  if (t < a.windup) {
    // charge on the horns, then the head spits it up into the sky
    const wp = t / a.windup
    hornCharge(c, wp)
    ball(P.coreBolt, mouth, 0.2 + 0.4 * wp)
    if (wp > 0.5) jagged(P.boltSeg, mouth, up(mouth, 9), 4, 0.5, 0.06, a.id, 0)
  }
  for (let i = 0; i < list.length; i++) {
    const s = list[i]
    if (crossed(run, t, s.land)) {
      shock(s.pos, s.radius, P.rimBolt, 0.35)
      burst(up(s.pos, 0.4), BOLT, 4, 7, 0.1, 12)
      sfx('hydra/sky_strike', s.pos, 0.9, 1 + i * 0.03)
      if (i % 2 === 0) scar(SC_BOLT, s.pos, s.radius * 0.9)
    }
    if (t >= s.show && t < s.land) {
      // WARN: exact circle + centre cross (later strikes thinner: the next one stands out). IMMINENT: curb, fill,
      // and the hair line from the sky.
      const left = s.land - t
      stage(left, left > 1 ? 0.6 : 1)
      ringRim(P.rimBolt, s.pos, s.radius)
      const m = imm > 0 ? 0.75 : 0.4
      if (!LS) {
        rimSeg(P.rimBolt, s.pos.x - m, s.pos.z, s.pos.x + m, s.pos.z, 0.1, 0.05)
        rimSeg(P.rimBolt, s.pos.x, s.pos.z - m, s.pos.x, s.pos.z + m, 0.1, 0.05)
      } else if (left < 0.9 && flick(t, i + a.id) > 0.45) {
        // Phase 32: no cross, no pillar. The air over the mark starts to crackle in its last second: a small arc
        // that jumps about, bigger and higher as the strike nears.
        const q = 1 - left / 0.9
        const ang = hash(Math.floor(t * 14), i + 4) * 6.283
        const r = s.radius * 0.5 * hash(Math.floor(t * 14), i + 9)
        spr(P.sArc, s.pos.x + Math.cos(ang) * r, 0.5 + 0.7 * q, s.pos.z + Math.sin(ang) * r, 0.3 + 0.25 * q, 1.0 + 1.3 * q)
      }
      if (imm > 0) {
        if (!LS) put(P.aimBolt, s.pos.x, 13, s.pos.z, 0.08, 26, 0.08)
        else if (flick(t, i + 31) > 0.35) put(P.aimBolt, s.pos.x, 13, s.pos.z, 0.035, 26, 0.035)
        disc(P.tgBolt, s.pos, s.radius * imm, c.layer)
      }
    } else if (LS && t >= s.land + h.pillar && t < s.land + h.pillar + SKY_CRACKLE) {
      // Phase 32 AFTER: a second of crackle on the struck floor. Small arcs hop about inside the circle, fewer and
      // smaller as it dies; thin, low, never a filled mark (nothing hurts here any more).
      const k = (t - s.land - h.pillar) / SKY_CRACKLE
      const bucket = Math.floor(t * 15)
      for (let j = 0; j < (k < 0.5 ? 3 : 2); j++) {
        if (hash(bucket + j * 2.7, i + a.id) < 0.35 + 0.4 * k) continue
        const ang = hash(bucket + j, i + 17) * 6.283
        const r = s.radius * (0.15 + 0.7 * hash(bucket + j, i + 23))
        const sz = (1 - 0.7 * k) * (0.7 + 0.5 * hash(bucket, j))
        spr(P.sArc, s.pos.x + Math.cos(ang) * r, 0.1 + sz * 0.5, s.pos.z + Math.sin(ang) * r, 0.3 * sz, 1.1 * sz)
      }
    } else if (t >= s.land && t < s.land + h.pillar && LS) {
      // Phase 32 STRIKE: A FORKED BOLT FROM ABOVE. Three forked arcs end to end from the sky to the mark, re-drawn
      // (mirrored, kinked at other heights) ~20 times a second, a pale core that thins away, a pale violet flash on
      // the ground and the struck circle lit for exactly as long as it hurts.
      const k = (t - s.land) / h.pillar
      const bucket = Math.floor(clock() * 20)
      const top = { x: s.pos.x + (hash(i, a.id) - 0.5) * 6, y: 26, z: s.pos.z + (hash(i, a.id + 3) - 0.5) * 6 }
      let px = top.x
      let py = top.y
      let pz = top.z
      for (let j = 1; j <= 3; j++) {
        const kk = j / 3
        const amp = j < 3 ? 1.6 : 0
        const qx = top.x + (s.pos.x - top.x) * kk + (hash(bucket + j * 3.1, a.id + i) - 0.5) * 2 * amp
        const qy = j < 3 ? top.y * (1 - kk) + (hash(bucket + j, 5) - 0.5) * 3 : 0.05
        const qz = top.z + (s.pos.z - top.z) * kk + (hash(bucket + j * 5.7, a.id + i + 9) - 0.5) * 2 * amp
        cross(P.xArc, px, py, pz, qx, qy, qz, (3.2 - 1.6 * k) * (0.85 + 0.3 * hash(bucket, j)), (bucket + j) % 2 === 0)
        beam(P.core2, { x: px, y: py, z: pz }, { x: qx, y: qy, z: qz }, 0.06 * (1 - k) + 0.02)
        px = qx
        py = qy
        pz = qz
      }
      cross(P.xCoreBolt, s.pos.x, 7, s.pos.z, s.pos.x, 0.05, s.pos.z, 1.4 * (1 - k) + 0.15)
      disc(P.hotBolt, s.pos, s.radius * 1.12, c.layer + 2)
      strikeStar(s.pos, s.radius, k, a.id + i)
      spr(P.sFlashBolt, s.pos.x, 0.7, s.pos.z, s.radius * 2.0 * (1 - k) + 0.4)
      spr(P.sGlowBolt, s.pos.x, 0.5, s.pos.z, s.radius * 1.3 * (1 - k) + 0.3)
      if (k < 0.5) spr(P.sSpark, s.pos.x, 0.5, s.pos.z, s.radius * 2.4 * (1 - 2 * k))
    } else if (t >= s.land && t < s.land + h.pillar) {
      // STRIKE: straight sharp core, jagged bolt with short branches, star on the floor. No screen-wide flash.
      const k = (t - s.land) / h.pillar
      const top = { x: s.pos.x + (hash(i, a.id) - 0.5) * 6, y: 26, z: s.pos.z + (hash(i, a.id + 3) - 0.5) * 6 }
      beam(P.core2, top, s.pos, 0.14 * (1 - k) + 0.03)
      jagged(P.boltSeg, top, s.pos, 7, 0.9, 0.34 * (1 - k) + 0.08, a.id + i * 11, 2)
      disc(P.hotBolt, s.pos, s.radius * (1 - 0.5 * k), c.layer + 2)
      strikeStar(s.pos, s.radius, k, a.id + i)
      spr(P.sGlowBolt, s.pos.x, 0.5, s.pos.z, s.radius * 1.3 * (1 - k) + 0.3)
      if (k < 0.5) spr(P.sSpark, s.pos.x, 0.5, s.pos.z, s.radius * 1.9 * (1 - 2 * k))
    }
  }
}

// ---------------------------------------------------------------------------
// bite: the locked point is rimmed for the whole wind-up in the head's element colour, four fang marks close in
// on it and meet the rim as the jaws arrive; then the head (src/hydra) slams into it: dust, chips.
// ---------------------------------------------------------------------------
function drawBite(c: Ctx) {
  const { a, t, run } = c
  const R = HAZ.bite.radius * c.f.rs
  const arrive = biteArrive(a)
  const p = a.targetPos
  const rim = rimOf(a.element)
  if (t < arrive) {
    const k = clamp(t / arrive, 0, 1)
    stage(arrive - t)
    ringRim(rim, p, R)
    if (imm > 0) disc(fillOf(a.element), p, R * imm, c.layer)
    // four fang marks closing onto the circle
    const d = R * (1.9 - 0.9 * k)
    const spin = a.id * 0.7 + k * 0.6
    for (let i = 0; i < 4; i++) {
      const ang = spin + (i * Math.PI) / 2
      const cx = Math.cos(ang)
      const sz = Math.sin(ang)
      // Phase 32: bone-coloured fang marks (tapered needles lying on the floor, points inwards) instead of bars;
      // they close onto the rim and swell in the last moment
      if (LX) {
        const ln = imm > 0 ? 1.5 : 1.15
        put(P.fFang, p.x + cx * (d - ln * 0.5 + 0.35), 0.1 + i * 0.001, p.z + sz * (d - ln * 0.5 + 0.35), imm > 0 ? 0.62 : 0.46, ln, 1, flatYaw(Math.atan2(-cx, -sz)))
      } else rimSeg(rim, p.x + cx * d, p.z + sz * d, p.x + cx * (d - 0.75), p.z + sz * (d - 0.75), 0.24, imm > 0 ? 0.2 : 0.1)
    }
  }
  if (LX && t >= arrive && t < arrive + 0.6) {
    // Phase 32 STRIKE + AFTER: dust rolls up and outwards from the slam and thins away (camera-capped billboards)
    const k = (t - arrive) / 0.6
    const out = easeOut(k)
    for (let i = 0; i < 6; i++) {
      const ang = i * 1.047 + a.id
      const r = R * (0.3 + 0.9 * out) * (0.7 + 0.5 * hash(i, a.id + 2))
      spr(P.sDust, p.x + Math.cos(ang) * r, 0.35 + 0.9 * k * (0.5 + hash(i, a.id + 6)), p.z + Math.sin(ang) * r, (0.8 + 1.5 * out) * (1 - k * k))
    }
  }
  if (crossed(run, t, arrive)) {
    const col = ELEMENT_FX[a.element] ?? FIRE
    shock(p, R * 1.3, rim, 0.3)
    // the jaws hit the floor: a dust ring rolling out, dust, dark stone chips thrown high; a little of the element
    shock(p, R * 1.9, P.stDim, 0.45)
    burst(up(p, 0.3), DUST, 10, 7, 0.22, 16)
    burst(up(p, 0.4), CHIP, 7, 10, 0.17, 22)
    burst(up(p, 0.5), col, 5, 9, 0.16, 12)
    scar(SC_GOUGE, p, R, Math.atan2(p.z - c.mouth.z, p.x - c.mouth.x))
  }
}

// ---------------------------------------------------------------------------
// claw (Phase 33, the body): the place a front foot will slam on fills up while the foot is in the air, then dust and
// chips fly and the floor keeps a gouge.
// ---------------------------------------------------------------------------
function drawClaw(c: Ctx) {
  const { a, t, run } = c
  const C = HYDRA.claw
  const lands = a.windup + C.slamAt
  const p = a.targetPos
  const b = bodyPos()
  const base = Math.atan2(p.z - b.z, p.x - b.x)
  if (t < lands) {
    stage(lands - t)
    ringRim(P.stEdge, p, C.radius)
    // three claw marks closing in from the body's side
    const d = C.radius * (1.7 - 0.9 * clamp(t / lands, 0, 1))
    if (LX)
      for (let i = -1; i <= 1; i++) {
        const ang = base + Math.PI + i * 0.5
        put(P.fFang, p.x + Math.cos(ang) * d, 0.1 + i * 0.001, p.z + Math.sin(ang) * d, 0.6, 1.5, 1, flatYaw(Math.atan2(-Math.cos(ang), -Math.sin(ang))))
      }
    return
  }
  const age = t - lands
  if (LX && age < 0.6) {
    const k = age / 0.6
    const out = easeOut(k)
    for (let i = 0; i < 6; i++) {
      const ang = i * 1.047 + a.id
      const r = C.radius * (0.3 + 0.8 * out)
      spr(P.sDust, p.x + Math.cos(ang) * r, 0.35 + 0.9 * k, p.z + Math.sin(ang) * r, (0.9 + 1.6 * out) * (1 - k * k))
    }
  }
  if (crossed(run, t, lands)) {
    shock(p, C.radius * 1.3, P.stDim, 0.4)
    burst(up(p, 0.3), DUST, 9, 8, 0.2, 18)
    burst(up(p, 0.4), CHIP, 6, 10, 0.17, 22)
    scar(SC_GOUGE, p, C.radius * 0.8, base)
  }
}

// ---------------------------------------------------------------------------
// tail sweep: the sector the tail will cross is rimmed during the wind-up while a ghost spoke runs across it the
// way the tail will come; while it sweeps, only the part still ahead of the tail stays rimmed.
// ---------------------------------------------------------------------------
function drawTailSweep(c: Ctx) {
  const { a, t, run } = c
  const tail = HYDRA.tail
  const h = HAZ.tailSweep
  if (t >= a.windup + a.active) return
  const s = (a.seed & 2) !== 0 ? 1 : -1
  const cur = tailAngle(a, a.start + t) // tail angle now (body-local)
  const inner = h.inner
  const outer = tail.length + h.pad
  const rim = rimOf(a.element)
  const a1 = s * tail.sweepArc
  const a0 = t < a.windup ? -a1 : cur + s * 0.06
  stage(t < a.windup ? a.windup - t : 0)
  const local = (ang: number, r: number): V3 => localToWorld({ x: tail.base.x + Math.sin(ang) * r, y: 0, z: tail.base.z + Math.cos(ang) * r })
  const span = (a1 - a0) * s
  if (span > 0.08) {
    const n = Math.max(2, Math.ceil(span / (LW ? 0.17 : 0.34))) // Phase 32: twice the pieces = a round arc, not a polygon
    const sl = softLine.get(rim)
    if (sl) {
      // Phase 32 soft tell: the sector's outline as soft glowing strokes that all point the way the tail will come
      // (every stroke is feathered behind and round in front), wider and brighter in the last moment; the ghost
      // spoke is a broad soft bar. Its outer / inner strokes lie just inside the hazard's edges.
      const lw = imm > 0 ? 1.1 + 0.25 * Math.sin(clock() * 30) : 0.62
      const ro = outer - 0.14
      const ri = inner + 0.14
      let po = local(a0, ro)
      let pi = local(a0, ri)
      flatLine(sl, pi, po, lw)
      for (let i = 1; i <= n; i++) {
        const ang = a0 + ((a1 - a0) * i) / n
        const qo = local(ang, ro)
        flatLine(sl, po, qo, lw)
        po = qo
        if (i % 2 === 0 || i === n) {
          const qi = local(ang, ri)
          flatLine(sl, pi, qi, lw * 0.75)
          pi = qi
        }
      }
      flatLine(sl, pi, po, lw)
      if (t < a.windup) {
        const g = frac(t * (0.7 + 1.1 * clamp(t / a.windup, 0, 1)))
        const ang = a0 + (a1 - a0) * g
        flatLine(sl, local(ang, ri), local(ang, ro), 1.7)
      }
    }
    const ro = outer - rw / 2
    const ri = inner + rw / 2
    let po = local(a0, ro)
    let pi = local(a0, ri)
    if (!sl) rimSeg(rim, pi.x, pi.z, po.x, po.z, rw, rh)
    for (let i = 1; i <= n && !sl; i++) {
      const ang = a0 + ((a1 - a0) * i) / n
      const qo = local(ang, ro)
      rimSeg(rim, po.x, po.z, qo.x, qo.z, rw, rh)
      po = qo
      if (i % 3 === 0 || i === n) {
        const qi = local(ang, ri)
        rimSeg(rim, pi.x, pi.z, qi.x, qi.z, rw, rh)
        pi = qi
      }
    }
    if (!sl) rimSeg(rim, pi.x, pi.z, po.x, po.z, rw, rh)
    if (t < a.windup && !sl) {
      // ghost spoke: runs across the sector in the sweep direction, faster as the wind-up ends
      const g = frac(t * (0.7 + 1.1 * clamp(t / a.windup, 0, 1)))
      const ang = a0 + (a1 - a0) * g
      const g0 = local(ang, ri)
      const g1 = local(ang, ro)
      rimSeg(rim, g0.x, g0.z, g1.x, g1.z, TG.chevW, TG.chevH)
    }
  }
  // dust dragged along the floor by the tail for the whole sweep (tip and two thirds), thickest at mid-swing
  if (t >= a.windup && Math.floor(t * 14) !== Math.floor(run.prev * 14)) {
    const tip = localToWorld(tailPoint(cur, 1))
    const mid = localToWorld(tailPoint(cur, 0.66))
    burst({ x: tip.x, y: 0.2, z: tip.z }, DUST, 3, 3, 0.24, 5)
    burst({ x: mid.x, y: 0.2, z: mid.z }, DUST, 2, 2.4, 0.2, 5)
  }
  if (LW && t >= a.windup) {
    // Phase 32: a soft dust wake hangs BEHIND the tail tip (where it has been: never ahead of it), swelling as it falls back
    for (let j = 0; j < 4; j++) {
      const q = localToWorld(tailPoint(cur - s * 0.11 * (j + 1), 1 - 0.14 * (j % 2)))
      spr(P.sDust, q.x, 0.45 + 0.18 * j, q.z, 1.0 + 0.45 * j)
    }
  }
  if (crossed(run, t, a.windup)) {
    // the tail slams down to start the sweep
    const tip = localToWorld(tailPoint(cur, 1))
    burst({ x: tip.x, y: 0.3, z: tip.z }, DUST, 8, 5, 0.24, 12)
  }
  if (crossed(run, t, a.windup + a.active * 0.5)) {
    const tip = localToWorld(tailPoint(cur, 1))
    burst({ x: tip.x, y: 0.3, z: tip.z }, DUST, 8, 6, 0.2, 14)
    burst({ x: tip.x, y: 0.3, z: tip.z }, CHIP, 4, 8, 0.15, 20)
  }
}

// ---------------------------------------------------------------------------
// guard (Phase 29): no danger, so nothing on the ground. Only a small diamond of the guard's element at the point
// in the air it is throwing itself to, shrinking to nothing as the head arrives (the shooter sees where the slash
// will be met). The head, its pose and the brace flash are src/hydra.
// ---------------------------------------------------------------------------
const DIAMOND = Quaternion.fromEulerDegrees(45, 45, 0)
// Phase 32 GUARD BLOCK: a slash that lands on a head while it is guarding throws a HARD SPARK FAN back at the shooter:
// thin straight opaque streaks (steel white, nothing soft) spraying out of the contact point in a half cone, gone in
// GUARD_FAN seconds. Wall clock, this client only, at most 4 at once, cleared on session change / outside the fight.
const GUARD_FAN = 0.24
interface Fan { x: number; y: number; z: number; nx: number; nz: number; t0: number; salt: number; el: string }
const fans: Fan[] = []
function guardFan(pos: V3, el: string) {
  if (!LX) return
  let nx = cam.x - pos.x
  let nz = cam.z - pos.z
  const nl = Math.hypot(nx, nz)
  if (nl < 0.1) return
  nx /= nl
  nz /= nl
  if (fans.length >= 4) fans.shift()
  fans.push({ x: pos.x, y: pos.y, z: pos.z, nx, nz, t0: clock(), salt: Math.floor(Math.random() * 97), el })
}
function drawFans() {
  const t = clock()
  for (let i = fans.length - 1; i >= 0; i--) {
    const f = fans[i]
    const k = (t - f.t0) / GUARD_FAN
    if (k >= 1 || k < 0) {
      fans.splice(i, 1)
      continue
    }
    const out = easeOut(k)
    for (let j = 0; j < 7; j++) {
      // a fan in the plane across the line to the shooter, opened upwards, every streak thrown a little towards the shooter
      const phi = -0.5 + (j / 6) * (Math.PI + 1.0) + (hash(j, f.salt) - 0.5) * 0.3
      const sx = -f.nz * Math.cos(phi)
      const sy = Math.sin(phi)
      const sz = f.nx * Math.cos(phi)
      const dx = sx * 0.85 + f.nx * 0.5
      const dy = sy * 0.85
      const dz = sz * 0.85 + f.nz * 0.5
      const sp = 0.7 + 0.6 * hash(j, f.salt + 5)
      const r0 = 0.15 + 2.3 * out * sp
      const r1 = r0 + (1.0 - 0.8 * k) * sp
      const th = 0.055 * (1 - k) + 0.012
      leaf(P.hardSpark, f.x + dx * r0, f.y + dy * r0, f.z + dz * r0, f.x + dx * r1, f.y + dy * r1, f.z + dz * r1, th, th, 0, 1, 0.001)
    }
    const d = 0.5 * (1 - k)
    put(rimOf(f.el), f.x, f.y, f.z, d, d, d, DIAMOND)
  }
}
function drawGuard(c: Ctx) {
  const { a, t } = c
  if (t < 0 || t >= a.windup) return
  const k = t / Math.max(0.01, a.windup)
  const d = 0.42 * (1 - k * k) + 0.06
  put(rimOf(a.element), a.targetPos.x, a.targetPos.y, a.targetPos.z, d, d, d, DIAMOND)
}

// ---------------------------------------------------------------------------
// TITAN STOMP (Phase 30). The body rears up and slams both front feet down at a.targetPos; a shockwave ring runs out
// over the floor from there at HYDRA.stomp.waveSpeed. The player JUMPS it, so the one thing that must never be
// unclear is where the ring is: its LEADING EDGE is a bright, opaque, near-white curb whose OUTER face lies exactly
// on neckMath.stompWaveRadius (the radius hazards.ts tests), built from 12 / 24 / 48 straight pieces (chord error
// about 3 cm either way at 30 m). Near-white is used by nothing else on the floor (fire = deep red-orange, frost =
// cyan, storm = violet, seal = gold).
//   seen from eye height 1.7 m: the curb's HEIGHT is what reads at a grazing angle (0.34 m = 13 px at 25 m, 21 px at
//   15 m, 64 px at 5 m); its width on the floor would only be 3 px at 25 m. Within STOMP.nearDist of my own feet
//   the pieces shrink to half (the ring passes under the third-person camera as a thin low line, not a white bar).
//   Behind the edge, inside the HYDRA.stomp.waveWidth band: matte dust chunks that jump about (the skirt), a thin
//   sand line that closes the band, and soft dust billboards on the arc in front of me only (never within
//   STOMP.smokeMinDist of me). Everything behind the edge is darker than the edge and FARTHER from a player the
//   ring is coming at, so it cannot hide it.
// WIND-UP: quiet. Thin sand rings creep outwards from the impact point (slower, lower and far thinner than the real
// ring) and the floor under each raised foot is rimmed in the edge colour (WARN -> IMMINENT curb + a closing inner
// ring as the feet come down). SLAM: dust + stone chips at both feet, dust rings, a crack star (zig-zag sand lines
// shooting out of both feet, gone in STOMP.crackSeconds), dust billboards rolling up. Sounds are audioDirector's job.
// Stateless like every attack here: all of it follows from (record, time).
// ---------------------------------------------------------------------------
const STOMP = {
  /** Leading edge: radial width / height (m). */
  edgeW: 0.22,
  edgeH: 0.34,
  /** Pieces closer than nearDist (m) to my feet shrink towards nearScale (width and height). */
  nearDist: 6,
  nearScale: 0.5,
  /** Phase 31 jump cue: the edge coming at me is up to (1 + crest) x as high between crestFar and crestNear metres from my feet (0 = off). */
  crest: 0.9,
  crestFar: 7,
  crestNear: 2,
  /** Thin line on the inner end of the band (radius - waveWidth). */
  trailW: 0.09,
  trailH: 0.05,
  /** Skirt chunks: max height, radial depth (m). */
  skirtH: 0.42,
  skirtDepth: 0.34,
  /** Dust billboards behind the edge on the arc facing me: count, arc length (m), size (m), not within this of me. */
  smokeCount: 12,
  smokeSpan: 16,
  smokeSize: 1.25,
  smokeMinDist: 6,
  /** Wind-up pulses: how many, cycles per second each, how far they creep (m). */
  pulses: 2,
  pulseRate: 0.4,
  pulseMax: 14,
  /** The feet land this far to either side of targetPos; radius of the mark under each. */
  footSide: 2.6,
  footRadius: 1.5,
  /** Crack star: rays (half from each foot), length (m), life (s). */
  cracks: 8,
  crackLen: 5,
  crackSeconds: 1.1
}
/**
 * Phase 31, for the HUD's JUMP cue (src/ui may poll it every frame; it costs nothing): seconds until the stomp ring's
 * leading edge reaches MY feet, -1 = no ring is coming at me. A jump pressed between STOMP_CUE.from and STOMP_CUE.to
 * seconds before the edge clears it (numbers: .tools/out/A/stomp-window.ts; shown window = that minus a reaction time).
 */
export const STOMP_CUE = { from: 0.6, to: 0.1 }
/** Phase 32 wave (LOOK.stomp): width of the bright crest line, and how far behind it the sand ramp starts to rise (m; the band that hurts is HYDRA.stomp.waveWidth = 1.0). */
const WAVE = { crestW: 0.08, depth: 0.95 }
let stompEtaNow = -1
export const stompJumpEta = (): number => stompEtaNow
function drawStomp(c: Ctx) {
  const { a, t, run, feet } = c
  if (t < 0) return
  const eta = stompEta(a, t, feet)
  if (eta !== null && eta > -0.02 && (stompEtaNow < 0 || eta < stompEtaNow)) stompEtaNow = Math.max(0, eta)
  const S = HYDRA.stomp
  const C = a.targetPos
  const slam = a.windup + S.slamAt
  // the feet land left and right of targetPos, across the line body -> targetPos
  const b = bodyPos()
  let fx = C.x - b.x
  let fz = C.z - b.z
  const fl = Math.hypot(fx, fz)
  if (fl < 0.3) {
    fx = c.f.fwd.x
    fz = c.f.fwd.z
  } else {
    fx /= fl
    fz /= fl
  }
  const footX = -fz * STOMP.footSide
  const footZ = fx * STOMP.footSide
  if (t < slam) {
    // WIND-UP: thin sand rings creeping out from the impact point, thinner the farther they are
    for (let i = 0; i < STOMP.pulses; i++) {
      const ph = frac(t * STOMP.pulseRate + i / STOMP.pulses)
      const r = 1 + ph * STOMP.pulseMax
      ringBand(P.stDim, C.x, C.z, r, 0.04 + 0.1 * (1 - ph), 0.04, r < 5 ? 12 : 20, a.id + i)
    }
    // the floor under the raised feet
    stage(slam - t)
    for (let sgn = -1; sgn <= 1; sgn += 2) {
      const fp = { x: C.x + footX * sgn, y: 0, z: C.z + footZ * sgn }
      ringRim(P.stEdge, fp, STOMP.footRadius)
      if (softOf.has(P.stEdge)) continue // Phase 32: the soft sand mark fills itself as the feet come down
      if (imm > 0) ringBand(P.stEdge, fp.x, fp.z, STOMP.footRadius * (1 - 0.8 * imm), 0.16, 0.1, 8, 0.4)
      else {
        rimSeg(P.stDim, fp.x - 0.5, fp.z, fp.x + 0.5, fp.z, 0.1, 0.05)
        rimSeg(P.stDim, fp.x, fp.z - 0.5, fp.x, fp.z + 0.5, 0.1, 0.05)
      }
    }
    return
  }
  const age = t - slam
  if (crossed(run, t, slam)) {
    for (let sgn = -1; sgn <= 1; sgn += 2) {
      const fp = { x: C.x + footX * sgn, y: 0, z: C.z + footZ * sgn }
      burst(up(fp, 0.3), DUST, 9, 8, 0.26, 18)
      burst(up(fp, 0.4), CHIP, 8, 12, 0.2, 24)
      shock(fp, 3.4, P.stDim, 0.5)
    }
    scar(SC_STOMP, C, 5, a.id, footX, footZ)
  }
  if (age < STOMP.crackSeconds) {
    // crack star: zig-zag lines shoot out of both feet in the first tenth of a second, then thin away
    const k = age / STOMP.crackSeconds
    const grow = easeOut(clamp(age / 0.12, 0, 1))
    const w = 0.15 * (1 - k) + 0.02
    crackStar(P.stDim, C.x, C.z, footX, footZ, a.id, grow, w, 0.03, 0.06)
    // dust rolling up from both feet (camera-capped billboards)
    const swell = easeOut(k)
    const shut = k > 0.7 ? (1 - k) / 0.3 : 1
    for (let i = 0; i < 6; i++) {
      const sgn = i % 2 === 0 ? 1 : -1
      const ang = i * 1.9 + a.id
      const r = (0.4 + 1.6 * swell) * (0.5 + 0.5 * hash(i, a.id + 11))
      spr(P.sDust, C.x + footX * sgn + Math.cos(ang) * r, 0.5 + age * 1.2 + 0.25 * (i % 3), C.z + footZ * sgn + Math.sin(ang) * r, (1.2 + 2.2 * swell) * shut)
    }
  }
  // THE RING
  const R = stompWaveRadius(a, a.start + t)
  if (R < 0) return
  const n = R < 3 ? 12 : R < 10 ? 24 : 48
  const step = (Math.PI * 2) / n
  const corr = 0.5 + 0.5 / Math.cos(Math.PI / n)
  const phase = a.id * 0.37
  // it rises out of the impact over the first metre and sinks a little over its last two (it still hurts there)
  const lifeK = clamp(R / 1.2, 0.3, 1) * clamp((S.waveMax - R) / 2, 0.5, 1)
  const shimmer = 0.92 + 0.08 * Math.sin(clock() * 30)
  const bucket = Math.floor(clock() * 11)
  // the ring has not reached me yet (hazards.stompEta is the same number for the HUD: see stompJumpEta)
  const approaching = Math.hypot(feet.x - C.x, feet.z - C.z) > R
  for (let i = 0; i < n; i++) {
    const a0 = phase + i * step
    const am = a0 + step / 2
    // this piece near my own feet (about to pass under the camera): thinner and lower
    const dm = Math.hypot(C.x + Math.cos(am) * R - feet.x, C.z + Math.sin(am) * R - feet.z)
    const near = dm >= STOMP.nearDist ? 1 : STOMP.nearScale + (1 - STOMP.nearScale) * (dm / STOMP.nearDist)
    // Phase 31, the JUMP cue in the world: the stretch of the edge that is coming at ME rears up into a crest while
    // it is crestFar..crestNear metres from my feet (highest ~0.5 s before it arrives = the moment to press jump),
    // then drops to the thin low line that passes under the camera. Its outer face stays exactly on R.
    const crest = approaching && dm < STOMP.crestFar && dm > STOMP.crestNear ? 1 + STOMP.crest * Math.sin((Math.PI * (dm - STOMP.crestNear)) / (STOMP.crestFar - STOMP.crestNear)) : 1
    if (LW) {
      // Phase 32: A GROUND-HUGGING WAVE, not a white curb. Its cross-section: a sand-coloured ramp that rises out of
      // the floor over WAVE.depth metres to a thin bright crest. The crest's OUTER face still lies exactly on R (what
      // hazards.ts tests) and is as high as the curb was (the jump cue's crest included); what changed is that the
      // bright part is a thin line on top of a slope instead of a 0.22 m slab.
      const hgt = STOMP.edgeH * near * lifeK * shimmer * crest
      const cw = WAVE.crestW * near
      const rc = Math.max(0.05, R - cw / 2) * corr
      const x0 = C.x + Math.cos(a0) * rc
      const z0 = C.z + Math.sin(a0) * rc
      const x1 = C.x + Math.cos(a0 + step) * rc
      const z1 = C.z + Math.sin(a0 + step) * rc
      rimSeg(P.stEdge, x0, z0, x1, z1, cw, hgt)
      // the ramp: a thin board behind the crest, rolled about its own length so that its outer edge is up at the crest
      const dep = Math.min(WAVE.depth * near, Math.max(0.2, R - 0.1))
      const top = hgt * 0.92
      const roll = Math.asin(Math.min(0.9, top / dep))
      const rm = Math.max(0.05, R - cw - (dep * Math.cos(roll)) / 2) * corr
      const mx0 = C.x + Math.cos(a0) * rm
      const mz0 = C.z + Math.sin(a0) * rm
      const mx1 = C.x + Math.cos(a0 + step) * rm
      const mz1 = C.z + Math.sin(a0 + step) * rm
      const tdx = mx1 - mx0
      const tdz = mz1 - mz0
      const tl = Math.hypot(tdx, tdz)
      if (tl > 0.01) {
        // yaw (local +Z along the ring, local +X radially outwards), then the roll about local Z: q = qYaw * qRoll
        const hy = Math.atan2(tdx, tdz) / 2
        const sy = Math.sin(hy)
        const cy = Math.cos(hy)
        const sr = Math.sin(roll / 2)
        const cr = Math.cos(roll / 2)
        put(P.stRamp, (mx0 + mx1) / 2, 0.05 + top / 2, (mz0 + mz1) / 2, dep, 0.035, tl * 1.04, Quaternion.create(sy * sr, sy * cr, cy * sr, cy * cr))
      }
      continue
    }
    const w = STOMP.edgeW * near
    const rv = Math.max(0.05, R - w / 2) * corr
    rimSeg(P.stEdge, C.x + Math.cos(a0) * rv, C.z + Math.sin(a0) * rv, C.x + Math.cos(a0 + step) * rv, C.z + Math.sin(a0 + step) * rv, w, STOMP.edgeH * near * lifeK * shimmer * crest)
    // skirt: one matte dust chunk per piece, somewhere in the band behind the edge, re-rolled 11 times a second
    const rr = R - STOMP.edgeW - 0.25 - Math.max(0, S.waveWidth - STOMP.edgeW - 0.55) * hash(i, bucket)
    if (rr > 0.4) {
      const as = am + (hash(i + 31, bucket) - 0.5) * step * 0.6
      const half = Math.min(1.5, rr * step * 0.3)
      const mx = C.x + Math.cos(as) * rr
      const mz = C.z + Math.sin(as) * rr
      const tx = -Math.sin(as) * half
      const tz = Math.cos(as) * half
      rimSeg(P.stDust, mx - tx, mz - tz, mx + tx, mz + tz, STOMP.skirtDepth, STOMP.skirtH * (0.35 + 0.65 * hash(i + 7, bucket)) * near * lifeK)
    }
  }
  // the inner end of the band: the thin line lies INSIDE it (its inner face is exactly R - waveWidth, where hazards.ts stops)
  if (R - S.waveWidth > 0.4) ringBand(P.stDim, C.x, C.z, R - S.waveWidth + STOMP.trailW, STOMP.trailW, STOMP.trailH, n / 2, phase)
  // soft dust behind the edge, only on the stretch of the ring in front of me and only while it is still far
  if (ATK_FX.stompSmoke && R > 2) {
    const dp = Math.hypot(feet.x - C.x, feet.z - C.z)
    if (Math.abs(dp - R) > STOMP.smokeMinDist) {
      const th = Math.atan2(feet.z - C.z, feet.x - C.x)
      const halfArc = Math.min(Math.PI, STOMP.smokeSpan / 2 / R)
      const slow = Math.floor(clock() * 6)
      for (let j = 0; j < STOMP.smokeCount; j++) {
        const ang = th + ((j + 0.5) / STOMP.smokeCount - 0.5) * 2 * halfArc
        const rr = R - S.waveWidth * (0.5 + 0.4 * hash(j, 3)) // inside the band
        if (rr < 0.5) continue
        const sz = STOMP.smokeSize * (0.75 + 0.5 * hash(j, slow)) * lifeK
        spr(P.sDust, C.x + Math.cos(ang) * rr, sz * 0.42, C.z + Math.sin(ang) * rr, sz)
      }
    }
  }
}

/** Kinds with an element effect at the mouth (they disperse when the head is cut off in the middle of them). */
const ELEMENTAL: Partial<Record<AttackKind, boolean>> = { fireBreath: true, fireBomb: true, iceBreath: true, iceShard: true, boltShot: true, skyStrike: true }

const DRAW: Record<AttackKind, (c: Ctx) => void> = {
  fireBreath: drawFireBreath,
  fireBomb: drawFireBomb,
  iceBreath: drawIceBreath,
  iceShard: drawIceShard,
  boltShot: drawBoltShot,
  skyStrike: drawSkyStrike,
  bite: drawBite,
  neckSweep: drawBite,
  tailSweep: drawTailSweep,
  guard: drawGuard,
  stomp: drawStomp,
  claw: drawClaw
}
/** How long after the strike a kind still has something on the ground. */
const LINGER: Partial<Record<AttackKind, number>> = { fireBreath: HAZ.fireBreath.burnLinger + 0.1 }

// ---------------------------------------------------------------------------
let phaseSeen = ''
/** Our own clips that can still be sounding when the fight ends (kit.sfx voices; ice_shatter is also the player's). */
const ATTACK_CLIPS = ['fire_breath', 'fire_bomb', 'fire_explode', 'ice_breath', 'ice_shard', 'bolt_charge', 'bolt_fire', 'sky_warn', 'sky_strike']
function silenceAttacks() {
  shocks.length = 0
  disperses.length = 0
  slices.length = 0
  try {
    for (const [e, src] of engine.getEntitiesWith(AudioSource)) {
      if (!src.playing || !src.audioClipUrl) continue
      for (let i = 0; i < ATTACK_CLIPS.length; i++) {
        if (src.audioClipUrl.indexOf('hydra/' + ATTACK_CLIPS[i] + '.') >= 0) {
          AudioSource.getMutable(e).playing = false
          break
        }
      }
    }
  } catch (err) {
    // sound only: never worth a broken frame
  }
}

function attacksSystem(dt: number) {
  const s = world.session
  if (s.id !== sessionSeen) {
    sessionSeen = s.id
    for (const k in runs) delete runs[k]
    shocks.length = 0
    disperses.length = 0
    slices.length = 0
    scars.length = 0
    scarNext = 0
    fans.length = 0
    for (const k in sliced) delete sliced[k]
    clearLocalCuts()
  }
  frameDt = dt > 0.001 ? Math.min(dt, 0.1) : 0.016
  flyList.length = 0
  stompEtaNow = -1
  // A3: outside the fight (the HEART phase above all) nothing of an attack may linger: no record is drawn below, the
  // wall-clock one-shots are dropped here, and the attack sounds that are still playing are stopped once.
  if (s.phase !== phaseSeen) {
    if (phaseSeen === 'FIGHT' && s.phase !== 'FIGHT') silenceAttacks()
    phaseSeen = s.phase
  }
  const cv = camPos()
  cam = { x: cv.x, y: cv.y, z: cv.z }
  const fighting = s.phase === 'FIGHT'
  const time = now()
  const feetV = playerPos()
  const feet: V3 = { x: feetV.x, y: feetV.y, z: feetV.z }
  if (lastFeet && dt > 0.001) {
    let vx = (feet.x - lastFeet.x) / dt
    let vz = (feet.z - lastFeet.z) / dt
    const sp = Math.hypot(vx, vz)
    if (sp > 12) {
      vx *= 12 / sp
      vz *= 12 / sp
    }
    myVel.x += (vx - myVel.x) * 0.25
    myVel.z += (vz - myVel.z) * 0.25
  }
  lastFeet = feet
  let n = 0
  if (fighting) {
    const chest = up(feet, 1.1)
    const yaw = bodyYaw()
    for (const key in world.attacks) {
      const a = world.attacks[key]
      const t = time - a.start
      // (Phase 32: the sky strike's floor crackle may outlast the default linger: drawing only, hazards.ts has its own times)
      if (t < -0.5 || t > a.windup + a.active + (LINGER[a.kind] ?? (LS && a.kind === 'skyStrike' ? 0.6 + SKY_CRACKLE : 0.6))) continue // only the recovery is left: nothing to draw
      // Phase 27: a broken wind-up. Telegraph and hazard vanish at once (the burst / sound is the world fx' job).
      if (a.interruptedAt > 0) continue
      let run = runs[a.id]
      if (!run) run = runs[a.id] = { prev: t < 0.4 ? -1 : t, mouth: null, aim: null, track: null, launch: {}, headId: a.headId, el: a.element, elemental: ELEMENTAL[a.kind] === true, endT: a.windup + a.active, seenAt: 0, gone: false }
      run.seenAt = clock()
      const head = world.heads[a.headId]
      if (t < a.windup + a.active) {
        const m = a.headId === 0 ? localToWorld(HYDRA.tail.base) : pose.mouthPos(a.headId)
        if (m) run.mouth = m
      }
      const mouth = run.mouth ?? (head ? localToWorld(restPoint(head, 1)) : localToWorld(HYDRA.heart))
      const f = frameOf(a, head)
      DRAW[a.kind]({ a, head, f, run, t, mouth, feet, chest, layer: n % 4, yaw })
      // (a guard is not an attack: it has no hazard)
      const hit = a.kind === 'guard' ? null : hazardHit({ a, f, t, prev: run.prev, feet, chest, mouth, boltAim: run.aim, yaw })
      if (hit) hurtLocal(hit.dmg, a.kind, hit.from)
      run.prev = t
      n++
    }
  }
  for (const k in runs) {
    if (world.attacks[k]) continue
    // the record vanished in the middle of the attack (its head is gone): the element flies apart
    const r = runs[k]
    if (fighting && r.elemental && !r.gone && r.mouth && r.prev >= 0 && r.prev < r.endT - 0.05 && clock() - r.seenAt < 0.25) disperse(r.mouth, r.el)
    delete runs[k]
  }
  if (!fighting) {
    shocks.length = 0
    disperses.length = 0
    slices.length = 0
    fans.length = 0
  }
  drawShocks()
  drawDisperses()
  drawSlices()
  drawFans()
  drawScars()
  endFrame()
}

export function initAttacks() {
  // Phase 32 looks: all of them are textured sprites, so they need the sprite path to be on
  const p32 = LOOK.p32 && VFX.textured && ATK_FX.sprites
  LT = p32 && LOOK.softTell
  LF = p32 && LOOK.fire
  LI = p32 && LOOK.frost
  LS = p32 && LOOK.storm
  LW = p32 && LOOK.stomp
  LX = p32 && LOOK.impact
  // (shape, size, r, g, b, alpha, glow). Translucent = flat ground marks and hair lines only.
  P = {
    // TITAN STOMP. The edge is the one near-white thing on the floor (opaque, so it keeps its brightness); the sand
    // lines and the matte dust are deliberately darker than it.
    stEdge: makePool('box', 52, 1, 0.95, 0.86, 1, 1.6, true), // deliberately near-white and uncapped: the one thing that must out-shine the floor
    stDim: makePool('box', 64, 0.8, 0.68, 0.48, 1, 0.8),
    stDust: makePool('box', 48, 0.4, 0.36, 0.31, 1, 0.3),
    // sprites (kind, size, texture, r, g, b, alpha): saturated tints, the emissive is fixed at 0.85 by spriteMat
    // Phase 31: every tint below is a SATURATED element colour (fire orange-red, frost cyan-blue, storm violet): the
    // pale ones rendered white / cream in the Explorer
    sFlame: makeSpritePool('bill', 30, 'flame', 1, 0.32, 0.05, 0.9),
    sFlameUp: makeSpritePool('up', LF ? 44 : 20, 'flame', 1, 0.3, 0.04, 0.9), // Phase 32: the burning floor is these (was boxes)
    sGlowFire: makeSpritePool('bill', 8, 'glow', 1, 0.38, 0.06, 0.65),
    sSmoke: makeSpritePool('bill', 8, 'smoke', 0.2, 0.17, 0.15, 0.55),
    sRingFire: makeSpritePool('flat', 4, 'ring', 1, 0.4, 0.06, 0.95),
    sMist: makeSpritePool('bill', LI ? 28 : 16, 'smoke', 0.28, 0.66, 1, 0.5),
    sFrost: makeSpritePool('bill', 12, 'frost', 0.32, 0.74, 1, 0.9),
    sGlowBolt: makeSpritePool('bill', 8, 'glow', 0.6, 0.32, 1, 0.7),
    sSpark: makeSpritePool('bill', 8, 'spark', 0.64, 0.38, 1, 0.9),
    sDust: makeSpritePool('bill', LW || LX ? 32 : 20, 'smoke', 0.4, 0.36, 0.3, 0.5),
    // translucent fills: emissive kept at 0.6 (translucent + ~0.9 bleaches to white, and these lie where I stand)
    tgFire: makePool('disc', 12, 1, 0.3, 0.05, 0.34, 0.6),
    tgIce: makePool('disc', 12, 0.4, 0.8, 1, 0.32, 0.6),
    tgBolt: makePool('disc', 12, 0.7, 0.4, 1, 0.34, 0.6),
    // rims: OPAQUE, saturated element colours (opaque emissive keeps its hue; deeper than the strike effects so
    // that warning and effect never look alike)
    rimFire: makePool('box', 64, 1, 0.16, 0.02, 1, 1.0), // main agent: (1,.34,.04) x1.5 read as GOLD in the Explorer, the seal's colour
    rimIce: makePool('box', 72, 0.3, 0.78, 1, 1, 1.25), // Phase 31: 1.4 / 1.5 -> 1.25 (the opaque cap of makePool)
    rimBolt: makePool('box', 72, 0.66, 0.34, 1, 1, 1.25),
    // Phase 30: the "hot" ground discs were pale colours at alpha 0.6-0.7 and emissive 0.9 = big pale discs exactly
    // where the player stands. Saturated colours, lower alpha, emissive 0.7.
    hotFire: makePool('disc', 22, 1, 0.34, 0.05, 0.55, 0.7),
    hotIce: makePool('disc', 14, 0.35, 0.75, 1, 0.45, 0.65),
    hotBolt: makePool('disc', 8, 0.62, 0.36, 1, 0.5, 0.7),
    mist: makePool('disc', 4, 0.3, 0.7, 1, 0.22, 0.6),
    // Phase 31 (main saw the breath as cream slabs): flame was (1, .38, .05) x 1.6, flameHot (1, .8, .25) x 1.6.
    // Three saturated layers now: body orange-red, core orange-yellow (not pale), edge dark red.
    flame: makePool('box', 80, 1, 0.3, 0.04, 1, 1.1),
    flameHot: makePool('box', 56, 1, 0.5, 0.05, 1, 1.2),
    flameDark: makePool('box', 30, 0.72, 0.09, 0.02, 1, 0.9),
    crystal: makePool('box', 72, 0.22, 0.66, 1, 1, 0.9), // main agent: the paler / brighter values rendered as plain white bars
    boltSeg: makePool('box', 64, 0.56, 0.26, 1, 1, 1.2), // was (.9, .8, 1) x 1.6 = white-pink
    coreFire: makePool('sphere', 8, 1, 0.5, 0.05, 1, 1.2),
    coreIce: makePool('sphere', 6, 0.26, 0.7, 1, 1, 1.0),
    coreBolt: makePool('sphere', 8, 0.62, 0.34, 1, 1, 1.2),
    core2: makePool('box', 6, 0.68, 0.44, 1, 1, 1.15), // the bolt's straight core: the lightest violet in the file, still violet
    bomb: makePool('sphere', 12, 0.8, 0.14, 0.02, 1, 1.0),
    aimBolt: makePool('box', 14, 0.6, 0.3, 1, 0.5, 0.8),
    // floor scars: flat sprites in near-black tints (their emissive is tint x 0.85 = next to nothing) and matte dark
    // lines with no emissive at all
    // (no entities at all when ATK_FX.scars is off)
    scScorch: makeSpritePool('flat', ATK_FX.scars ? 16 : 0, 'smoke', 0.05, 0.035, 0.03, 0.8),
    scFrost: makeSpritePool('flat', ATK_FX.scars ? 10 : 0, 'frost', 0.15, 0.26, 0.33, 0.7),
    scBolt: makeSpritePool('flat', ATK_FX.scars ? 10 : 0, 'spark', 0.07, 0.045, 0.12, 0.85),
    scLine: makePool('box', ATK_FX.scars ? 40 : 0, 0.07, 0.06, 0.055, 1, 0),
    // ---- Phase 32. Saturated tints only (the sprite emissive is fixed at 0.85); the one pale tint is the storm's
    // flash, which lives for a fifth of a second. ----
    xFlame: crossPool(LF, 32, 'flame', 1, 0.3, 0.04, 0.9), // jet tongues, the bomb's tail
    xCoreFire: crossPool(LF, 8, 'streak', 1, 0.5, 0.06, 0.95), // the jet's hot core, the bomb's hot streak
    fHotFire: texPool(LF, 'flat', 22, 'disc', 1, 0.26, 0.03, 0.36, 0.7), // burning / struck ground
    sSparkFire: texPool(LF, 'bill', 4, 'spark', 1, 0.5, 0.08, 0.9),
    xShard: crossPool(LI, 40, 'shard', 0.3, 0.72, 1, 0.95), // needles in the stream, standing blades, shards, splinters
    xCoreIce: crossPool(LI, 10, 'streak', 0.3, 0.72, 1, 0.6), // the cold stream's core, the streak behind a shard
    fRime: texPool(LI, 'flat', 14, 'frost', 0.24, 0.66, 1, 0.8, 0.7),
    fHotIce: texPool(LI, 'flat', 8, 'disc', 0.2, 0.6, 1, 0.4, 0.65),
    xArc: crossPool(LS, 14, 'arc', 0.6, 0.32, 1, 1), // the bolt's forked arcs
    xCoreBolt: crossPool(LS, 4, 'streak', 0.78, 0.62, 1, 0.9), // the flash core (pale on purpose, 0.2 s)
    sArc: texPool(LS, 'bill', 18, 'arc', 0.62, 0.36, 1, 1), // crackle
    fHotBolt: texPool(LS, 'flat', 8, 'disc', 0.5, 0.24, 1, 0.6, 0.7),
    sFlashBolt: texPool(LS, 'bill', 6, 'glow', 0.78, 0.62, 1, 0.8),
    stRamp: makePool('box', LW ? 52 : 0, 0.62, 0.5, 0.34, 1, 0.55), // the wave's slope: sand, clearly darker than its crest
    fFang: texPool(LX, 'flat', 8, 'shard', 0.86, 0.76, 0.6, 0.9),
    hardSpark: makePool('box', LX ? 28 : 0, 0.82, 0.9, 1, 1, 1.25)
  }
  // Phase 32 soft tells: one set per colour (round mark, half-disc end, band, fill, runner) and soft shock rings.
  // The maps stay EMPTY when a look is off: ringRim / stadium / chevrons / disc / shock then draw the Phase 31 shapes.
  if (LT) {
    const soft = (r: number, g: number, b: number, y: number, marks: number, strips: number): Soft => ({
      mark: texPool(true, 'flat', marks, 'mark', r, g, b, 0.95),
      cap: texPool(true, 'flat', strips * 2, 'cap', r, g, b, 0.95),
      band: texPool(true, 'flat', strips * 2, 'band', r, g, b, 0.95),
      // (the fills lie where the player stands: lower emissive, like the Phase 31 fills)
      fill: texPool(true, 'flat', strips > 0 ? 14 : 4, 'disc', r, g, b, 0.42, 0.62),
      run: texPool(true, 'flat', strips > 0 ? 4 : 0, 'glow', r, g, b, 0.55, 0.62),
      y
    })
    // fire: the deep red-orange of the Phase 31 rims (never gold); frost: cyan-blue; storm: a saturated violet (the
    // pale lilac of Phase 31 washed out); stomp: sand
    softOf.set(P.rimFire, soft(1, 0.16, 0.02, 0.06, 12, 3))
    softOf.set(P.rimIce, soft(0.2, 0.62, 1, 0.0607, 26, 3))
    softOf.set(P.rimBolt, soft(0.52, 0.22, 1, 0.0614, 14, 3))
    softOf.set(P.stEdge, soft(0.95, 0.82, 0.6, 0.0621, 4, 0))
    softDisc.set(P.tgFire, null)
    softDisc.set(P.tgIce, null)
    softDisc.set(P.tgBolt, null)
    softShock.set(P.rimFire, texPool(true, 'flat', 4, 'ring', 1, 0.2, 0.03, 0.9))
    softShock.set(P.rimIce, texPool(true, 'flat', 5, 'ring', 0.22, 0.64, 1, 0.9))
    softShock.set(P.rimBolt, texPool(true, 'flat', 5, 'ring', 0.54, 0.26, 1, 0.9))
    softShock.set(P.stDim, texPool(true, 'flat', 5, 'ring', 0.62, 0.52, 0.38, 0.8))
    // the tail's sector (it is drawn in the attack record's element colour, like its Phase 31 rim)
    // (the sim always makes it a 'fire' record: one pool; another element would fall back to the Phase 31 rim)
    softLine.set(P.rimFire, texPool(true, 'flat', 42, 'streak', 1, 0.16, 0.02, 0.95, 0.8))
  }
  if (LF) softDisc.set(P.hotFire, P.fHotFire)
  if (LI) softDisc.set(P.hotIce, P.fHotIce)
  if (LS) softDisc.set(P.hotBolt, P.fHotBolt)
  // Phase 32 guard block: a slash that lands on a head whose guard is up (arrived or nearly) throws the spark fan
  onEvent('headHit', (e) => {
    try {
      if (!LX) return
      const hd = world.heads[e.headId]
      const g = hd && hd.attackId ? world.attacks[hd.attackId] : undefined
      if (!g || g.kind !== 'guard' || g.interruptedAt > 0) return
      const tg = now() - g.start
      if (tg < g.windup * 0.6 || tg > g.windup + g.active + 0.1) return
      guardFan(e.pos, g.element)
    } catch (err) {
      // decoration only
    }
  })
  // a head cut off in the middle of its elemental attack: the element at its mouth flies apart
  onEvent('headSevered', (e) => {
    for (const k in runs) {
      const r = runs[k]
      if (r.headId !== e.headId || r.gone || !r.elemental || !r.mouth) continue
      if (r.prev < 0 || r.prev >= r.endT || clock() - r.seenAt > 0.25) continue
      r.gone = true
      disperse(r.mouth, r.el)
    }
  })
  // Phase 31 INTERCEPT: what a slash can cut, and the cut itself. My own cut is shown by cutLocal at once; the event
  // is for everybody else (and makes the cut true on this client before the next snapshot carries AttackRecord.cut).
  setProjectileProvider({ list: () => flyList, cutLocal })
  onEvent('projectileCut', (e) => {
    markCut(e.attackId, e.idx)
    slice(e.attackId, e.idx, e.pos, e.kind === 'fireBomb')
  })
  // A3: the heart phase is silent (the phase check in the system does the same from the state, for late joiners)
  onEvent('heartExposed', () => silenceAttacks())
  initRewards()
  engine.addSystem(attacksSystem, 50_000, 'hydra-attacks')
}
