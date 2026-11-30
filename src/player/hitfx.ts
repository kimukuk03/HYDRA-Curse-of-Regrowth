// HYDRA - Agent C: hit feel. Contact flash (2-frame white core + coloured rays), velocity-aligned shards, dark
// scale chips, muzzle streak, lightning chain arcs, frost crystals on slowed heads, lingering fire embers.
// Everything is pooled, small and OPAQUE; materials are set at pool creation or when a piece changes element,
// never per frame. Box pieces are "long along local +Z" and aimed with lookRotation.
import { engine, Entity, Transform, MeshRenderer, Material } from '@dcl/sdk/ecs'
import { Vector3, Quaternion, Color3, Color4, HIDE, elementColor3, clamp01, easeOut, clock, camPos, playerPos, burst } from '../shared/kit'
import { world, pose, headList, isActive, now } from '../shared/state'
import type { BladeElement, V3 } from '../shared/types'
import { FX, HEAL, HIT } from './tuning'
import { VFX, TexName, makeBillboard, makePlane, makeStreak, isStreak, paint, whitened, essenceColor } from './vfxTuning'

// Phase 29 (VFX.textured): rays, shards, muzzle line and chain arcs are STREAKS (two crossed textured planes, scaled
// like the box they replace); the white core sphere is replaced by camera-facing sprites (star + glow + an element
// burst). Scale chips, the focus bracket and the frost crystals stay solid. See vfxTuning.ts "HIT".
const WHITE = Color3.create(1, 1, 1)
/** Flying shard / contact burst texture per blade. */
const SHARD_TEX: Record<BladeElement, TexName> = { none: 'glow', fire: 'flame', ice: 'spark', lightning: 'arc' }
const BURST_TEX: Record<BladeElement, TexName> = { none: 'ring', fire: 'ring', ice: 'frost', lightning: 'frost' }

/** Box in the old look, streak in the new one. */
function line(wide: number): Entity {
  return VFX.textured ? makeStreak(wide) : prim()
}
/** Paints a line / sprite piece: textured when it is one, the old opaque emissive otherwise. */
function tint(e: Entity, c: Color3, intensity: number, whiten = 0, tex: TexName = 'glow', alpha = 1) {
  if (VFX.textured && (isStreak(e) || tex !== 'glow' || alpha < 1)) paint(e, tex, whitened(c, whiten), alpha)
  else solid(e, c, intensity, whiten)
}

function solid(e: Entity, c: Color3, intensity: number, whiten = 0) {
  const r = c.r + (1 - c.r) * whiten
  const g = c.g + (1 - c.g) * whiten
  const b = c.b + (1 - c.b) * whiten
  Material.setPbrMaterial(e, {
    albedoColor: Color4.create(r, g, b, 1),
    emissiveColor: Color3.create(r, g, b),
    emissiveIntensity: Math.min(intensity, 2.2),
    roughness: 1,
    metallic: 0,
    specularIntensity: 0,
    castShadows: false
  })
}

function prim(sphere = false): Entity {
  const e = engine.addEntity()
  Transform.create(e, { position: HIDE, scale: Vector3.Zero() })
  if (sphere) MeshRenderer.setSphere(e)
  else MeshRenderer.setBox(e)
  return e
}

function hideEnt(e: Entity) {
  const t = Transform.getMutable(e)
  t.position = HIDE
  t.scale = Vector3.Zero()
}

/** Rotation whose local +Z points along the (unit) direction. */
function look(x: number, y: number, z: number): Quaternion {
  const f = Vector3.create(x, y, z)
  return Math.abs(y) > 0.985 ? Quaternion.lookRotation(f, Vector3.Forward()) : Quaternion.lookRotation(f)
}

// ---------------------------------------------------------------------------
// Flying pieces: element shards (aligned to their velocity) and dark scale chips
// ---------------------------------------------------------------------------
type Piece = {
  e: Entity
  el: BladeElement | ''
  px: number; py: number; pz: number
  vx: number; vy: number; vz: number
  life: number
  max: number
  grav: number
  len: number
  w: number
}
const shards: Piece[] = []
const chips: Piece[] = []
let shardNext = 0
let chipNext = 0

function makePiece(streak = false): Piece {
  return { e: streak ? line(VFX.hit.shardWide) : prim(), el: '', px: 0, py: 0, pz: 0, vx: 0, vy: 0, vz: 0, life: 0, max: 1, grav: 0, len: 0.3, w: 0.07 }
}

function emit(p: Piece, px: number, py: number, pz: number, vx: number, vy: number, vz: number, len: number, w: number, grav: number, life: number) {
  p.px = px; p.py = py; p.pz = pz
  p.vx = vx; p.vy = vy; p.vz = vz
  p.len = len
  p.w = w
  p.grav = grav
  p.life = p.max = life
  const sp = Math.hypot(vx, vy, vz)
  const t = Transform.getMutable(p.e)
  t.position = Vector3.create(px, py, pz)
  if (sp > 1e-3) t.rotation = look(vx / sp, vy / sp, vz / sp)
  t.scale = Vector3.create(w, w, len)
}

function nextShard(el: BladeElement): Piece {
  const p = shards[shardNext]
  shardNext = (shardNext + 1) % shards.length
  if (p.el !== el) {
    p.el = el
    tint(p.e, elementColor3(el), 1.8, el === 'fire' ? 0.05 : el === 'none' ? 0.5 : 0.15, SHARD_TEX[el] ?? 'glow')
  }
  return p
}

/** Random unit direction leaning away from `dir` (back towards the shooter) by `bias`. */
function scatter(dir: V3, bias: number): V3 {
  let x = Math.random() * 2 - 1
  let y = Math.random() * 2 - 1
  let z = Math.random() * 2 - 1
  let l = Math.hypot(x, y, z) || 1
  x = x / l - dir.x * bias
  y = y / l - dir.y * bias
  z = z / l - dir.z * bias
  l = Math.hypot(x, y, z) || 1
  return { x: x / l, y: y / l, z: z / l }
}

function updatePieces(list: Piece[], dt: number) {
  const drag = Math.max(0, 1 - FX.shardDrag * dt)
  for (const p of list) {
    if (p.life <= 0) continue
    p.life -= dt
    if (p.life <= 0) {
      hideEnt(p.e)
      continue
    }
    p.vx *= drag
    p.vy = p.vy * drag - p.grav * dt
    p.vz *= drag
    p.px += p.vx * dt
    p.py = Math.max(0.05, p.py + p.vy * dt)
    p.pz += p.vz * dt
    const k = clamp01(p.life / p.max)
    const t = Transform.getMutable(p.e)
    t.position = Vector3.create(p.px, p.py, p.pz)
    t.scale = Vector3.create(p.w * k, p.w * k, p.len * (0.3 + 0.7 * k))
  }
}

// ---------------------------------------------------------------------------
// Contact flash
// ---------------------------------------------------------------------------
/** `star` / `halo` / `burst` = camera-facing sprites of the textured look (undefined in the old one). */
type Flash = { core: Entity; rays: Entity[]; star?: Entity; halo?: Entity; burst?: Entity; el: BladeElement | ''; age: number; size: number; on: boolean }
const flashSeconds = () => (VFX.textured ? Math.max(FX.raySeconds, VFX.hit.seconds) : FX.raySeconds)
const flashes: Flash[] = []
let flashNext = 0

function drawFlash(f: Flash) {
  const u = clamp01(f.age / FX.raySeconds)
  if (f.star && f.halo && f.burst) {
    // star: full size on frame 1, collapses; glow: holds, then shrinks; burst: opens fast (ring) / pops and retracts (crystals)
    const w = clamp01(f.age / VFX.hit.seconds)
    const base = FX.coreSize * f.size
    const s = base * VFX.hit.star * (1 - w) * (1 - w)
    Transform.getMutable(f.star).scale = Vector3.create(s, s, 1)
    const g = base * VFX.hit.glow * (1 - w * w)
    Transform.getMutable(f.halo).scale = Vector3.create(g, g, 1)
    const ringLike = f.el === 'none' || f.el === 'fire'
    const b = base * VFX.hit.burst * (ringLike ? 0.35 + 0.65 * easeOut(w) : Math.min(1, w * 5) * (1 - w * w))
    Transform.getMutable(f.burst).scale = Vector3.create(b, b, 1)
  } else {
    const core = Transform.getMutable(f.core)
    if (f.age < FX.coreSeconds) {
      const d = FX.coreSize * f.size * (1 - 0.4 * (f.age / FX.coreSeconds))
      core.scale = Vector3.create(d, d, d)
    } else core.scale = Vector3.Zero()
  }
  const L = FX.rayLength * f.size * (0.45 + 0.55 * easeOut(u))
  const th = FX.rayThickness * f.size * (1 - u)
  for (const r of f.rays) Transform.getMutable(r).scale = Vector3.create(th, th, L)
}

function hideFlash(f: Flash) {
  hideEnt(f.core)
  for (const r of f.rays) hideEnt(r)
  if (f.star) hideEnt(f.star)
  if (f.halo) hideEnt(f.halo)
  if (f.burst) hideEnt(f.burst)
}

/**
 * The hit confirmation at a contact point. `dir` = unit travel direction of the slash, `power` scales size and
 * debris (1 = normal hit).
 */
export function hitFlash(at: V3, dir: V3, el: BladeElement, power: number) {
  if (flashes.length === 0) return
  const hs = HIT[el] ?? HIT.none
  const f = flashes[flashNext]
  flashNext = (flashNext + 1) % flashes.length
  if (f.el !== el) {
    f.el = el
    const c = elementColor3(el)
    for (const r of f.rays) tint(r, c, 1.8, el === 'none' ? 0.5 : 0.15)
    if (f.halo) paint(f.halo, 'glow', whitened(c, el === 'none' ? 0.5 : 0.1), 0.85)
    if (f.burst) paint(f.burst, BURST_TEX[el] ?? 'ring', whitened(c, el === 'ice' ? 0.35 : 0.15), 0.95)
  }
  const px = at.x - dir.x * FX.pullBack
  const py = Math.max(0.1, at.y - dir.y * FX.pullBack)
  const pz = at.z - dir.z * FX.pullBack
  f.on = true
  f.age = 0
  f.size = hs.size * power
  Transform.getMutable(f.core).position = Vector3.create(px, py, pz)
  if (f.star) Transform.getMutable(f.star).position = Vector3.create(px, py, pz)
  if (f.halo) Transform.getMutable(f.halo).position = Vector3.create(px, py, pz)
  if (f.burst) Transform.getMutable(f.burst).position = Vector3.create(px, py, pz)
  for (const r of f.rays) {
    const t = Transform.getMutable(r)
    t.position = Vector3.create(px, py, pz)
    t.rotation = Quaternion.fromEulerDegrees(Math.random() * 360, Math.random() * 360, Math.random() * 360)
  }
  drawFlash(f)

  const n = Math.round(hs.shards * power)
  for (let i = 0; i < n; i++) {
    const d = scatter(dir, FX.shardBackBias)
    const sp = hs.shardSpeed * (0.5 + Math.random() * 0.9)
    const len = hs.shardLength * (0.6 + Math.random() * 0.8)
    emit(nextShard(el), px, py, pz, d.x * sp, d.y * sp, d.z * sp, len, Math.max(0.035, len * 0.2), hs.shardGravity, hs.shardLife * (0.7 + Math.random() * 0.6))
  }
  const nc = Math.round(hs.chips * power)
  for (let i = 0; i < nc; i++) {
    const d = scatter(dir, FX.shardBackBias)
    const sp = 4 + Math.random() * 5
    const s = 0.1 + Math.random() * 0.12
    const p = chips[chipNext]
    chipNext = (chipNext + 1) % chips.length
    emit(p, px, py, pz, d.x * sp, d.y * sp + 2.5, d.z * sp, s * 1.6, s, 20, 0.55 + Math.random() * 0.3)
  }
}

// ---------------------------------------------------------------------------
// Focus mark: four pale bars round the contact point (a bracket in the plane facing the camera) closing onto it
// ---------------------------------------------------------------------------
type Focus = { bars: Entity[]; age: number; on: boolean; at: V3; from: number; rx: number; rz: number; ux: number; uy: number; uz: number; level: number; to: number; th: number; bar: number }
const focuses: Focus[] = []
let focusNext = 0

function drawFocus(f: Focus) {
  const u = easeOut(clamp01(f.age / FX.focusSeconds))
  const d = f.from + (f.to - f.from) * u
  const th = f.th * (1 - 0.6 * u)
  for (let i = 0; i < 4; i++) {
    // 0 / 1 = right / left of the point (bars run up-down), 2 / 3 = above / below (bars run left-right)
    const side = i < 2
    const sgn = i % 2 === 0 ? 1 : -1
    const ox = side ? f.rx * d * sgn : f.ux * d * sgn
    const oy = side ? 0 : f.uy * d * sgn
    const oz = side ? f.rz * d * sgn : f.uz * d * sgn
    const t = Transform.getMutable(f.bars[i])
    t.position = Vector3.create(f.at.x + ox, f.at.y + oy, f.at.z + oz)
    t.scale = Vector3.create(th, th, f.bar)
  }
}

/**
 * `level` 1..3 = focus streak on that neck segment. Phase 31b: every level closes TIGHTER onto the point, with
 * thicker, shorter and BRIGHTER bars (FX.focusLevels): 1 = a loose pale bracket, 3 = a small white-hot lock.
 */
export function focusMark(at: V3, level: number) {
  if (focuses.length === 0) return
  const f = focuses[focusNext]
  focusNext = (focusNext + 1) % focuses.length
  const c = camPos()
  let vx = at.x - c.x
  let vy = at.y - c.y
  let vz = at.z - c.z
  const vl = Math.hypot(vx, vy, vz) || 1
  vx /= vl
  vy /= vl
  vz /= vl
  const rl = Math.hypot(vx, vz) || 1
  f.rx = vz / rl
  f.rz = -vx / rl
  f.ux = vy * f.rz
  f.uy = vz * f.rx - vx * f.rz
  f.uz = -vy * f.rx
  // drawn a little towards the camera so the neck does not swallow it
  f.at = { x: at.x - vx * 0.5, y: at.y - vy * 0.5, z: at.z - vz * 0.5 }
  const lv = Math.max(1, Math.min(3, Math.round(level)))
  const fl = FX.focusLevels[lv - 1] ?? FX.focusLevels[0]
  f.from = FX.focusFrom + FX.focusStep * lv
  f.to = fl.to
  f.th = fl.thickness
  f.bar = fl.bar
  if (f.level !== lv) {
    // brightness is a material: written only when this pooled mark changes level
    f.level = lv
    const c = Color3.create(1, 1 - 0.03 * (3 - lv) / 2, 1 - 0.1 * (3 - lv) / 2)
    for (const e of f.bars) solid(e, c, fl.intensity)
  }
  f.age = 0
  f.on = true
  const upQ = look(f.ux, f.uy, f.uz)
  const rightQ = look(f.rx, 0, f.rz)
  for (let i = 0; i < 4; i++) Transform.getMutable(f.bars[i]).rotation = i < 2 ? upQ : rightQ
  drawFocus(f)
}

// ---------------------------------------------------------------------------
// Lingering fire embers (rise from the contact point for about a second)
// ---------------------------------------------------------------------------
type Linger = { x: number; y: number; z: number; left: number; t: number }
const lingers: Linger[] = []
let lingerNext = 0

export function lingerEmbers(at: V3, seconds: number) {
  if (lingers.length === 0 || seconds <= 0) return
  const l = lingers[lingerNext]
  lingerNext = (lingerNext + 1) % lingers.length
  l.x = at.x
  l.y = at.y
  l.z = at.z
  l.left = seconds
  l.t = 0
}

function updateLingers(dt: number) {
  for (const l of lingers) {
    if (l.left <= 0) continue
    l.left -= dt
    l.t -= dt
    if (l.t > 0) continue
    l.t = FX.lingerEvery
    const j = 0.5
    emit(
      nextShard('fire'),
      l.x + (Math.random() - 0.5) * j, l.y + (Math.random() - 0.5) * j, l.z + (Math.random() - 0.5) * j,
      (Math.random() - 0.5) * 1.6, 2.2 + Math.random() * 1.8, (Math.random() - 0.5) * 1.6,
      0.2, 0.07, -3, 0.5 + Math.random() * 0.3
    )
  }
}

// ---------------------------------------------------------------------------
// Muzzle streak
// ---------------------------------------------------------------------------
type Muzzle = { streak: Entity; flare: Entity; el: BladeElement | ''; age: number; on: boolean; o: V3; d: V3; len: number; th: number; fl: number }
const muzzles: Muzzle[] = []
let muzzleNext = 0

function drawMuzzle(m: Muzzle) {
  const u = clamp01(m.age / FX.muzzleSeconds)
  const L = m.len * (0.35 + 0.65 * u)
  const th = m.th * (1 - 0.8 * u)
  const s = Transform.getMutable(m.streak)
  const c = 0.15 + L / 2
  s.position = Vector3.create(m.o.x + m.d.x * c, m.o.y + m.d.y * c, m.o.z + m.d.z * c)
  s.scale = Vector3.create(th, th, L)
  const f = Transform.getMutable(m.flare)
  if (VFX.textured) {
    // a crescent smear in the swing plane (the plane faces along the slash direction)
    const w = m.fl * VFX.hit.muzzleFlare * (0.55 + 0.45 * u)
    f.scale = Vector3.create(w, w * 0.5 * (1 - 0.7 * u), 1)
    return
  }
  const ft = m.th * 1.2 * (1 - u)
  f.scale = Vector3.create(m.fl * (0.55 + 0.45 * u), ft, ft)
}

/** A bright line that leaves the blade with the slash: `origin` = muzzle, `dir` = unit slash direction. */
export function muzzleFx(origin: V3, dir: V3, el: BladeElement, factor = 1, rollDeg?: number) {
  if (muzzles.length === 0) return
  const m = muzzles[muzzleNext]
  muzzleNext = (muzzleNext + 1) % muzzles.length
  if (m.el !== el) {
    m.el = el
    const c = elementColor3(el)
    tint(m.streak, c, 1.8, 0.3)
    tint(m.flare, c, 1.8, 0.45, VFX.textured ? 'crescent' : 'glow', VFX.textured ? VFX.hit.muzzleAlpha : 1)
  }
  const st = FX.muzzle[el] ?? FX.muzzle.none
  m.on = true
  m.age = 0
  m.o = { x: origin.x, y: origin.y, z: origin.z }
  m.d = { x: dir.x, y: dir.y, z: dir.z }
  m.len = st.length * factor
  m.th = st.thickness * factor
  m.fl = st.flare * factor
  const q = look(dir.x, dir.y, dir.z)
  Transform.getMutable(m.streak).rotation = q
  const f = Transform.getMutable(m.flare)
  f.position = Vector3.create(origin.x + dir.x * 0.15, origin.y + dir.y * 0.15, origin.z + dir.z * 0.15)
  // the flare's long axis (local X) lies in the swing plane when the roll of the stance variant is known
  f.rotation = Quaternion.multiply(q, Quaternion.fromEulerDegrees(0, 0, rollDeg ?? Math.random() * 180))
  drawMuzzle(m)
}

// ---------------------------------------------------------------------------
// Lightning chain arcs
// ---------------------------------------------------------------------------
type Arc = { segs: Entity[]; a: V3; b: V3; age: number; jit: number; on: boolean }
const arcs: Arc[] = []
let arcNext = 0

function layoutArc(arc: Arc) {
  const n = arc.segs.length
  const dx = arc.b.x - arc.a.x
  const dy = arc.b.y - arc.a.y
  const dz = arc.b.z - arc.a.z
  const len = Math.hypot(dx, dy, dz)
  const j = Math.min(FX.arcJitterMax, len * FX.arcJitter)
  const th = FX.arcThickness * (1 - 0.6 * clamp01(arc.age / FX.arcSeconds))
  let x0 = arc.a.x
  let y0 = arc.a.y
  let z0 = arc.a.z
  for (let i = 0; i < n; i++) {
    const u = (i + 1) / n
    const end = i === n - 1
    const x1 = arc.a.x + dx * u + (end ? 0 : (Math.random() - 0.5) * 2 * j)
    const y1 = arc.a.y + dy * u + (end ? 0 : (Math.random() - 0.5) * 2 * j)
    const z1 = arc.a.z + dz * u + (end ? 0 : (Math.random() - 0.5) * 2 * j)
    const sx = x1 - x0
    const sy = y1 - y0
    const sz = z1 - z0
    const sl = Math.hypot(sx, sy, sz)
    const t = Transform.getMutable(arc.segs[i])
    if (sl < 1e-3) t.scale = Vector3.Zero()
    else {
      t.position = Vector3.create((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2)
      t.rotation = look(sx / sl, sy / sl, sz / sl)
      t.scale = Vector3.create(th, th, sl * 1.06)
    }
    x0 = x1
    y0 = y1
    z0 = z1
  }
}

/** Jagged bolt from `a` to `b` (world), re-shuffled a few times while it lives. */
export function chainArc(a: V3, b: V3) {
  if (arcs.length === 0) return
  const arc = arcs[arcNext]
  arcNext = (arcNext + 1) % arcs.length
  arc.a = { x: a.x, y: a.y, z: a.z }
  arc.b = { x: b.x, y: b.y, z: b.z }
  arc.age = 0
  arc.jit = FX.arcRejitter
  arc.on = true
  layoutArc(arc)
}

// ---------------------------------------------------------------------------
// Frost crystals on slowed heads (drawn from STATE: slowUntil > now(), so late joiners see them too)
// ---------------------------------------------------------------------------
type Frost = { headId: number; parts: Entity[]; since: number; seen: boolean }
const frosts: Frost[] = []
// outward unit directions (world axes; they do not turn with the head)
const HEAD_DIRS: V3[] = [
  { x: 0.31, y: 0.93, z: 0.2 },
  { x: -0.74, y: 0.62, z: 0.26 },
  { x: 0.72, y: 0.55, z: -0.42 },
  { x: -0.2, y: 0.57, z: -0.8 },
  { x: 0.12, y: 0.5, z: 0.86 },
  { x: 0.9, y: 0.3, z: 0.3 }
]
const NECK_DIRS: V3[] = [
  { x: 0.35, y: 0.9, z: -0.26 },
  { x: -0.4, y: 0.87, z: 0.28 },
  { x: 0.1, y: 0.95, z: 0.3 }
]
const VARY = [1, 0.72, 0.85, 0.6, 0.78, 0.66]

function crystalDir(i: number): V3 {
  return i < FX.crystalsOnHead ? HEAD_DIRS[i % HEAD_DIRS.length] : NECK_DIRS[(i - FX.crystalsOnHead) % NECK_DIRS.length]
}

function hideFrost(f: Frost) {
  f.headId = 0
  for (const e of f.parts) hideEnt(e)
}

function updateFrost() {
  if (frosts.length === 0) return
  for (const f of frosts) f.seen = false
  const tNow = now()
  for (const h of headList()) {
    if (!(h.slowUntil > tNow) || !isActive(h)) continue
    const hp = pose.headPos(h.id)
    if (!hp) continue
    let f = frosts.find((x) => x.headId === h.id)
    if (!f) {
      f = frosts.find((x) => x.headId === 0)
      if (!f) continue
      f.headId = h.id
      f.since = clock()
    }
    f.seen = true
    const r = pose.headRadius(h.id)
    const k = clamp01((clock() - f.since) / FX.crystalPop) * clamp01((h.slowUntil - tNow) / FX.crystalMelt)
    const samples = f.parts.length > FX.crystalsOnHead ? pose.neckSamples(h.id) : []
    for (let i = 0; i < f.parts.length; i++) {
      const t = Transform.getMutable(f.parts[i])
      const n = crystalDir(i)
      const L = FX.crystalLength * h.scale * VARY[i % VARY.length] * k
      const w = FX.crystalWidth * h.scale * VARY[(i + 2) % VARY.length] * k
      if (i < FX.crystalsOnHead) {
        const d = r * FX.crystalSeat
        t.position = Vector3.create(hp.x + n.x * d, hp.y + n.y * d, hp.z + n.z * d)
        t.scale = Vector3.create(w, w, L)
      } else if (samples.length > 1) {
        // spread over the upper half of the neck
        const j = i - FX.crystalsOnHead
        const cnt = f.parts.length - FX.crystalsOnHead
        const idx = Math.min(samples.length - 1, Math.floor(samples.length * (0.5 + (0.42 * (j + 0.5)) / cnt)))
        const s = samples[idx]
        const d = s.r * 0.6
        t.position = Vector3.create(s.p.x + n.x * d, s.p.y + n.y * d, s.p.z + n.z * d)
        t.scale = Vector3.create(w * 0.8, w * 0.8, L * 0.75)
      } else t.scale = Vector3.Zero()
    }
  }
  for (const f of frosts) if (!f.seen && f.headId !== 0) hideFrost(f)
}

// ---------------------------------------------------------------------------
// Phase 31 ESSENCE HEAL: small motes on a rising helix round an avatar + one thin flat ring climbing it. Follows the
// avatar. Small and thin on purpose: mine plays 2.6 m in front of my own camera.
// ---------------------------------------------------------------------------
type Heal = { motes: Entity[]; ring?: Entity; el: BladeElement | ''; who: string; age: number; k: number; seed: number; on: boolean }
const heals: Heal[] = []
let healNext = 0
const Q_FLAT = Quaternion.fromEulerDegrees(90, 0, 0)

function hideHeal(h: Heal) {
  h.on = false
  for (const m of h.motes) hideEnt(m)
  if (h.ring) hideEnt(h.ring)
}

function drawHeal(h: Heal) {
  // '' = me (my Transform, every frame); otherwise that player's last known feet position
  const base = h.who === '' ? playerPos() : world.players[h.who]?.pos
  if (!base) {
    hideHeal(h)
    return
  }
  const u = clamp01(h.age / HEAL.seconds)
  const n = h.motes.length
  for (let i = 0; i < n; i++) {
    // staggered starts: the last mote leaves at 45 % of the life
    const start = (i / n) * 0.45
    const w = (u - start) / 0.55
    const t = Transform.getMutable(h.motes[i])
    if (w <= 0 || w >= 1) {
      t.scale = Vector3.Zero()
      continue
    }
    const a = h.seed + i * 2.4 + w * HEAL.turns * Math.PI * 2
    const r = HEAL.radius * h.k * (1 - 0.3 * w)
    const s = HEAL.moteSize * h.k * Math.sin(Math.PI * w) * (i % 3 === 0 ? 1.5 : 1)
    t.position = Vector3.create(base.x + Math.cos(a) * r, base.y + 0.15 + w * HEAL.rise * h.k, base.z + Math.sin(a) * r)
    t.scale = Vector3.create(s, s, 1)
  }
  if (h.ring) {
    const w = clamp01(u / 0.8)
    const t = Transform.getMutable(h.ring)
    if (w >= 1) t.scale = Vector3.Zero()
    else {
      const d = HEAL.ringSize * h.k * (1 - 0.4 * w) * Math.min(1, w * 8) * (1 - w * w * w)
      t.position = Vector3.create(base.x, base.y + 0.35 + 1.6 * h.k * easeOut(w), base.z)
      t.scale = Vector3.create(d, d, 1)
    }
  }
}

/** The restoring effect of a first essence. `who` = player id, '' = me. `k` = size factor. */
export function healFx(who: string, el: BladeElement, k = 1) {
  if (heals.length === 0) {
    // old look / pool switched off: a few rising sparks
    const p = who === '' ? playerPos() : world.players[who]?.pos
    if (p) burst({ x: p.x, y: p.y + 0.6, z: p.z }, elementColor3(el), 10, 2.5, 0.1, -5)
    return
  }
  const h = heals[healNext]
  healNext = (healNext + 1) % heals.length
  if (h.el !== el) {
    h.el = el
    // Phase 32: the saturated essence hue and less white (HEAL.whiten; Phase 31 was ELEMENT_COLOR + 0.5 / 0.15 / 0.2:
    // a frost heal was a white ring)
    const c = essenceColor(el)
    const wh = HEAL.whiten
    for (let i = 0; i < h.motes.length; i++) paint(h.motes[i], i % 3 === 0 ? 'spark' : 'glow', whitened(c, i % 3 === 0 ? wh[0] : wh[1]), 1)
    if (h.ring) paint(h.ring, 'ring', whitened(c, wh[2]), HEAL.ringAlpha)
  }
  h.who = who
  h.age = 0
  h.k = k
  h.seed = Math.random() * Math.PI * 2
  h.on = true
  drawHeal(h)
}

// ---------------------------------------------------------------------------
export function initHitFx() {
  if (VFX.textured && HEAL.on) {
    for (let i = 0; i < HEAL.pool; i++) {
      const motes: Entity[] = []
      for (let k = 0; k < HEAL.motes; k++) motes.push(makeBillboard())
      let ring: Entity | undefined
      if (HEAL.ring) {
        ring = makePlane()
        Transform.getMutable(ring).rotation = Q_FLAT
      }
      heals.push({ motes, ring, el: '', who: '', age: 0, k: 1, seed: 0, on: false })
    }
  }
  const white = Color3.create(1, 1, 1)
  for (let i = 0; i < FX.flashPool; i++) {
    const core = prim(true)
    solid(core, white, 2.2)
    const f: Flash = { core, rays: [line(VFX.hit.rayWide), line(VFX.hit.rayWide), line(VFX.hit.rayWide)], el: '', age: 0, size: 1, on: false }
    if (VFX.textured) {
      f.burst = makeBillboard()
      f.halo = makeBillboard()
      f.star = makeBillboard()
      paint(f.star, 'spark', WHITE, 1)
    }
    flashes.push(f)
  }
  for (let i = 0; i < FX.shardPool; i++) shards.push(makePiece(true))
  const scale = Color3.create(0.2, 0.26, 0.24)
  for (let i = 0; i < FX.chipPool; i++) {
    const p = makePiece()
    solid(p.e, scale, 0.35)
    chips.push(p)
  }
  for (let i = 0; i < 4; i++) lingers.push({ x: 0, y: 0, z: 0, left: 0, t: 0 })
  const bone = Color3.create(1, 0.97, 0.9)
  for (let i = 0; i < FX.focusPool; i++) {
    const fb: Entity[] = []
    for (let k = 0; k < 4; k++) {
      const e = prim()
      solid(e, bone, 1.8)
      fb.push(e)
    }
    focuses.push({ bars: fb, age: 0, on: false, at: { x: 0, y: 0, z: 0 }, from: 1, rx: 1, rz: 0, ux: 0, uy: 1, uz: 0, level: 0, to: FX.focusTo, th: FX.focusThickness, bar: FX.focusBar })
  }
  for (let i = 0; i < FX.muzzlePool; i++) {
    muzzles.push({ streak: line(VFX.hit.muzzleWide), flare: VFX.textured ? makePlane() : prim(), el: '', age: 0, on: false, o: { x: 0, y: 0, z: 0 }, d: { x: 0, y: 0, z: 1 }, len: 1, th: 0.05, fl: 0.5 })
  }
  const bolt = elementColor3('lightning')
  for (let i = 0; i < FX.arcPool; i++) {
    const segs: Entity[] = []
    for (let k = 0; k < FX.arcSegments; k++) {
      const e = line(VFX.hit.arcWide)
      tint(e, bolt, 1.8, 0.3, 'arc')
      segs.push(e)
    }
    arcs.push({ segs, a: { x: 0, y: 0, z: 0 }, b: { x: 0, y: 0, z: 0 }, age: 0, jit: 0, on: false })
  }
  const ice = elementColor3('ice')
  for (let i = 0; i < FX.crystalHeads; i++) {
    const parts: Entity[] = []
    for (let k = 0; k < FX.crystalsPerHead; k++) {
      const e = prim()
      solid(e, ice, 1.5, 0.5)
      // fixed outward direction: set once
      const n = crystalDir(k)
      const l = Math.hypot(n.x, n.y, n.z) || 1
      Transform.getMutable(e).rotation = look(n.x / l, n.y / l, n.z / l)
      parts.push(e)
    }
    frosts.push({ headId: 0, parts, since: 0, seen: false })
  }
}

/** Call every frame BEFORE the slashes are stepped, so an effect spawned this frame is drawn at age 0. */
export function updateHitFx(dt: number) {
  for (const f of flashes) {
    if (!f.on) continue
    f.age += dt
    if (f.age >= flashSeconds()) {
      f.on = false
      hideFlash(f)
    } else drawFlash(f)
  }
  for (const f of focuses) {
    if (!f.on) continue
    f.age += dt
    if (f.age >= FX.focusSeconds) {
      f.on = false
      for (const e of f.bars) hideEnt(e)
    } else drawFocus(f)
  }
  updatePieces(shards, dt)
  updatePieces(chips, dt)
  updateLingers(dt)
  for (const m of muzzles) {
    if (!m.on) continue
    m.age += dt
    if (m.age >= FX.muzzleSeconds) {
      m.on = false
      hideEnt(m.streak)
      hideEnt(m.flare)
    } else drawMuzzle(m)
  }
  for (const a of arcs) {
    if (!a.on) continue
    a.age += dt
    if (a.age >= FX.arcSeconds) {
      a.on = false
      for (const e of a.segs) hideEnt(e)
      continue
    }
    a.jit -= dt
    if (a.jit <= 0) {
      a.jit = FX.arcRejitter
      layoutArc(a)
    }
  }
  updateFrost()
  for (const h of heals) {
    if (!h.on) continue
    h.age += dt
    if (h.age >= HEAL.seconds) hideHeal(h)
    else drawHeal(h)
  }
}

export function resetHitFx() {
  for (const f of flashes) {
    f.on = false
    hideFlash(f)
  }
  for (const p of shards) if (p.life > 0) { p.life = 0; hideEnt(p.e) }
  for (const p of chips) if (p.life > 0) { p.life = 0; hideEnt(p.e) }
  for (const l of lingers) l.left = 0
  for (const f of focuses) {
    f.on = false
    for (const e of f.bars) hideEnt(e)
  }
  for (const m of muzzles) {
    m.on = false
    hideEnt(m.streak)
    hideEnt(m.flare)
  }
  for (const a of arcs) {
    a.on = false
    for (const e of a.segs) hideEnt(e)
  }
  for (const f of frosts) if (f.headId !== 0) hideFrost(f)
  for (const h of heals) if (h.on) hideHeal(h)
}
