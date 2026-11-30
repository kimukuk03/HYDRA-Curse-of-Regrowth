// HYDRA - Agent C: essence orbs (drawn from STATE), crosshair-on-orb detection and the absorb energy stream.
// Phase 32 (Agent O), all behind tunables (tuning.ORB.power, ABSORB.ribbons / streamAccel / beat, VFX.essenceSaturate):
//   * a LOOSE orb is drawn with a set of extra pieces (Kit, pooled: ORB.powerPool) as "a piece of the boss's power":
//     paintPower (materials, on a slot / element change) + placePower (transforms, every frame); it calls when it is
//     under my crosshair and in range; without a free set, or after an exception, it is the Phase 31 relic (placeRelic)
//   * the absorb stream gets two ribbons and accelerating motes; the completion is updateBeat (flat ring round me,
//     star at the blade, rising motes). Nothing here uses kit.burst (those cubes rendered white).
import { engine, Entity, Transform, MeshRenderer, AudioSource } from '@dcl/sdk/ecs'
import { Vector3, Quaternion, Color3, HIDE, elementColor3, clamp01, easeOut, clock, camPos, camForward, playerPos } from '../shared/kit'
import { ARENA } from '../shared/config'
import { world, essenceList } from '../shared/state'
import type { Element, V3 } from '../shared/types'
import { ABSORB, AIM, HAND, ORB } from './tuning'
import { glow } from './slash'
import { VFX, TexName, makeBillboard, makePlane, makeStreak, paint, whitened, essenceColor } from './vfxTuning'

// Phase 29 (VFX.textured), see vfxTuning.ts "ORB": aura = camera-facing soft glow with a child sprite turning inside
// it (`inner`), bits = streaks, pillar = upright camera-facing beam, ring = flat textured plane, stream = billboards.
const BIT_TEX: Record<string, TexName> = { fire: 'flame', ice: 'spark', lightning: 'arc' }
const INNER_TEX: Record<string, TexName> = { fire: 'flame', ice: 'frost', lightning: 'arc' }
const Q_FLAT = Quaternion.fromEulerDegrees(90, 0, 0)

/** `socket` = the orb is owned by somebody: only a faint empty bubble + ring is drawn where it will come back. */
type Orb = {
  core: Entity; halo: Entity; pillar: Entity; ring: Entity; bits: Entity[]; aura?: Entity; inner?: Entity; id: number; el: Element | ''; socket: boolean; age: number; seen: boolean
  /** Phase 30 relics: opaque extra pieces, the soft sprite under it, is the core a box (frost gem), storm fork state. */
  extras: Entity[]; mist?: Entity; coreBox: boolean; forkT: number; fork: number[][]; branch: number[][]; jump: number[]
  /** Phase 32: the set of extra pieces this LOOSE orb is drawn with (undefined = Phase 31 relic), and its own motion clock (runs faster while it calls). */
  kit?: Kit; spin: number
}
/**
 * Phase 32 pieces of one loose orb (tuning.ORB "A PIECE OF THE BOSS'S POWER"): `ground` = soft glow on the floor,
 * `solids` = opaque boxes (each a parent that is placed / scaled + a child `cores` with the mesh: fire crust plates,
 * frost crystal blades), `veils` = free planes (fire flames, frost mist, storm cage rings), `motes` = billboards
 * (embers / glints / strike sparks). `el` = what the pieces are painted for.
 */
type Kit = { ground: Entity; solids: Entity[]; cores: Entity[]; veils: Entity[]; motes: Entity[]; el: Element | ''; used: boolean }
const kits: Kit[] = []
const KIT_SOLIDS = 6
const KIT_VEILS = 4
const KIT_MOTES = 3
/** Set when the new look threw once: every orb falls back to the Phase 31 relic for the rest of the session. */
let powerBroken = false
const RELIC = () => VFX.textured && ORB.relics
const POWER = () => RELIC() && ORB.power && !powerBroken
// child of a blade parent: the cube's space diagonal lies along the parent's +Z (a pointed crystal once the parent is stretched)
const Q_TIP = Quaternion.multiply(Quaternion.fromEulerDegrees(90, 0, 0), Quaternion.multiply(Quaternion.fromEulerDegrees(35.264, 0, 0), Quaternion.fromEulerDegrees(0, 0, 45)))
const Q_ROLL45 = Quaternion.fromEulerDegrees(0, 0, 45)
const CRUST = Color3.create(0.13, 0.03, 0.015)
const DEG = 180 / Math.PI
// a cube standing on one corner (its space diagonal upright): the faceted gem
const Q_CORNER = Quaternion.multiply(Quaternion.fromEulerDegrees(35.264, 0, 0), Quaternion.fromEulerDegrees(0, 0, 45))
const Q_CORNER2 = Quaternion.multiply(Quaternion.fromEulerDegrees(0, 45, 0), Q_CORNER)
type Piece = { e: Entity; phase: number; swirl: number }

const orbs: Orb[] = []
const pieces: Piece[] = []
let piecesEl: Element | '' = ''
let streamOn = false
let loopEnt: Entity
let loopPlaying = false
// Phase 30: charge at the blade while absorbing, and the completion burst (textured path only)
let chargeStar: Entity | undefined
let chargeGlow: Entity | undefined
let burstRing: Entity | undefined
let burstStar: Entity | undefined
let burstEl: Element | '' = ''
let burstT = -1
// Phase 32: ribbons orb -> blade (streak segments), and the completion beat (flat ring round me + rising motes)
const ribbons: Entity[][] = []
let beatRing: Entity | undefined
const beatMotes: Entity[] = []
let beatSeed = 0
const BEAT = () => VFX.textured && ABSORB.beat && beatRing !== undefined

function prim(kind: 'sphere' | 'cylinder' | 'box'): Entity {
  const e = engine.addEntity()
  Transform.create(e, { position: HIDE, scale: Vector3.Zero() })
  if (kind === 'sphere') MeshRenderer.setSphere(e)
  else if (kind === 'cylinder') MeshRenderer.setCylinder(e)
  else MeshRenderer.setBox(e)
  return e
}

export function initOrbs() {
  for (let i = 0; i < ORB.pool; i++) {
    const bits: Entity[] = []
    if (VFX.textured) {
      for (let k = 0; k < ORB.bits; k++) bits.push(makeStreak(VFX.orb.bitWide))
      const ring = makePlane()
      Transform.getMutable(ring).rotation = Q_FLAT
      const aura = makeBillboard()
      const inner = makePlane(aura)
      // a child at local -Z of a billboard is drawn in front of it
      Transform.getMutable(inner).position = Vector3.create(0, 0, -0.02)
      const extras: Entity[] = []
      if (ORB.relics) for (let k = 0; k < ORB.extras; k++) extras.push(prim('box'))
      orbs.push({
        core: prim('sphere'), halo: prim('sphere'), pillar: makeBillboard(true), ring, bits, aura, inner, id: 0, el: '', socket: false, age: 0, seen: false,
        extras, mist: ORB.relics ? makeBillboard() : undefined, coreBox: false, forkT: 0, fork: [], branch: [], jump: [0, 0, 0, 1], spin: 0
      })
      continue
    }
    for (let k = 0; k < ORB.bits; k++) bits.push(prim('box'))
    orbs.push({ core: prim('sphere'), halo: prim('sphere'), pillar: prim('cylinder'), ring: prim('cylinder'), bits, id: 0, el: '', socket: false, age: 0, seen: false, extras: [], coreBox: false, forkT: 0, fork: [], branch: [], jump: [0, 0, 0, 1], spin: 0 })
  }
  if (VFX.textured && ORB.relics && ORB.power) {
    for (let i = 0; i < ORB.powerPool; i++) {
      const ground = makePlane()
      Transform.getMutable(ground).rotation = Q_FLAT
      const solids: Entity[] = []
      const cores: Entity[] = []
      for (let k = 0; k < KIT_SOLIDS; k++) {
        const p = engine.addEntity()
        Transform.create(p, { position: HIDE, scale: Vector3.Zero() })
        const c = engine.addEntity()
        Transform.create(c, { parent: p })
        MeshRenderer.setBox(c)
        solids.push(p)
        cores.push(c)
      }
      const veils: Entity[] = []
      for (let k = 0; k < KIT_VEILS; k++) veils.push(makePlane())
      const motes: Entity[] = []
      for (let k = 0; k < KIT_MOTES; k++) motes.push(makeBillboard())
      kits.push({ ground, solids, cores, veils, motes, el: '', used: false })
    }
  }
  for (let i = 0; i < ABSORB.streamPieces; i++) pieces.push({ e: VFX.textured ? makeBillboard() : prim('box'), phase: i / ABSORB.streamPieces, swirl: Math.random() * Math.PI * 2 })
  if (VFX.textured) {
    chargeGlow = makeBillboard()
    chargeStar = makeBillboard()
    burstRing = makeBillboard()
    burstStar = makeBillboard()
    for (let r = 0; r < ABSORB.ribbons; r++) {
      const segs: Entity[] = []
      for (let s = 0; s < ABSORB.ribbonSegments; s++) segs.push(makeStreak(3))
      ribbons.push(segs)
    }
    if (ABSORB.beat) {
      beatRing = makePlane()
      Transform.getMutable(beatRing).rotation = Q_FLAT
      for (let i = 0; i < ABSORB.beatMotes; i++) beatMotes.push(makeBillboard())
    }
  }
  loopEnt = engine.addEntity()
  Transform.create(loopEnt, { position: Vector3.create(ARENA.cx, 2, ARENA.cz) })
}

function hideEnt(e: Entity) {
  const t = Transform.getMutable(e)
  t.position = HIDE
  t.scale = Vector3.Zero()
}
function releaseKit(o: Orb) {
  const k = o.kit
  if (!k) return
  o.kit = undefined
  k.used = false
  hideEnt(k.ground)
  for (const e of k.solids) hideEnt(e)
  for (const e of k.veils) hideEnt(e)
  for (const e of k.motes) hideEnt(e)
}
function takeKit(): Kit | undefined {
  for (const k of kits) {
    if (k.used) continue
    k.used = true
    return k
  }
  return undefined
}
function hideOrb(o: Orb) {
  o.id = 0
  releaseKit(o)
  hideEnt(o.core)
  hideEnt(o.halo)
  hideEnt(o.pillar)
  hideEnt(o.ring)
  if (o.aura) hideEnt(o.aura)
  if (o.mist) hideEnt(o.mist)
  for (const b of o.bits) hideEnt(b)
  for (const x of o.extras) hideEnt(x)
}

/** Rotation whose local +Z points along the (unit) direction. */
function look(x: number, y: number, z: number): Quaternion {
  const f = Vector3.create(x, y, z)
  return Math.abs(y) > 0.985 ? Quaternion.lookRotation(f, Vector3.Forward()) : Quaternion.lookRotation(f)
}
// frost cluster: fixed crystal directions (the cluster turns as one piece) and their relative lengths
const CRYSTAL: [number, number, number, number][] = [
  [0.1, 1, 0.05, 1],
  [0.75, 0.6, 0.2, 0.7],
  [-0.5, 0.7, 0.55, 0.8],
  [-0.2, 0.55, -0.8, 0.6]
]

/**
 * The element sculpture round the core (see tuning.ORB): fire = tongues circling and licking up, frost = a slowly
 * turning crystal cluster, storm = thin arcs racing on tilted orbits. `k` = overall size (pop x shrink).
 */
function placeBits(o: Orb, el: Element, x: number, y: number, z: number, k: number, time: number) {
  const orbit = (ORB.bitOrbit[el] ?? 0.4) * k
  const len = (ORB.bitLength[el] ?? 0.5) * k
  const w = (ORB.bitWidth[el] ?? 0.1) * k
  const turn = time * (ORB.bitSpin[el] ?? 1) * Math.PI * 2 + o.id * 1.3
  const n = o.bits.length
  for (let i = 0; i < n; i++) {
    const t = Transform.getMutable(o.bits[i])
    if (el === 'fire') {
      const a = turn + (i * Math.PI * 2) / n
      const lick = 0.65 + 0.35 * Math.sin(time * 9 + i * 2.1)
      // leaning along the swirl and upwards
      const dx = -Math.sin(a) * 0.45
      const dz = Math.cos(a) * 0.45
      const dl = Math.hypot(dx, 1, dz)
      t.position = Vector3.create(x + Math.cos(a) * orbit, y + 0.1 * k + len * lick * 0.3, z + Math.sin(a) * orbit)
      t.rotation = look(dx / dl, 1 / dl, dz / dl)
      t.scale = Vector3.create(w, w, len * lick)
    } else if (el === 'ice') {
      const c = CRYSTAL[i % CRYSTAL.length]
      const ca = Math.cos(turn)
      const sa = Math.sin(turn)
      const dx = c[0] * ca - c[2] * sa
      const dz = c[0] * sa + c[2] * ca
      const dl = Math.hypot(dx, c[1], dz) || 1
      const L = len * c[3]
      t.position = Vector3.create(x + (dx / dl) * orbit, y + (c[1] / dl) * orbit - 0.12 * k, z + (dz / dl) * orbit)
      // turned 45 deg about its own axis: a diamond section, not a plank
      t.rotation = Quaternion.multiply(look(dx / dl, c[1] / dl, dz / dl), Quaternion.fromEulerDegrees(0, 0, 45))
      t.scale = Vector3.create(w * c[3], w * c[3], L)
    } else {
      // tilted orbit i: basis A (flat), B (tilted up)
      const phi = i * 1.9 + o.id
      const tau = 0.5 + i * 0.45
      const ax = Math.cos(phi)
      const az = Math.sin(phi)
      const bx = -Math.sin(phi) * Math.cos(tau)
      const by = Math.sin(tau)
      const bz = Math.cos(phi) * Math.cos(tau)
      const th = (i % 2 === 0 ? 1 : -1) * turn + i * 2.1
      const ct = Math.cos(th)
      const sn = Math.sin(th)
      t.position = Vector3.create(x + (ax * ct + bx * sn) * orbit, y + by * sn * orbit, z + (az * ct + bz * sn) * orbit)
      t.rotation = look(-ax * sn + bx * ct, by * ct, -az * sn + bz * ct)
      // every now and then an arc winks out for a frame: it crackles
      t.scale = Math.random() < 0.08 ? Vector3.Zero() : Vector3.create(w, w, len)
    }
  }
}

function rnd(a: number, b: number) {
  return a + Math.random() * (b - a)
}
function unit(): number[] {
  for (;;) {
    const x = Math.random() * 2 - 1
    const y = Math.random() * 2 - 1
    const z = Math.random() * 2 - 1
    const l = Math.hypot(x, y, z)
    if (l > 0.2 && l <= 1) return [x / l, y / l, z / l]
  }
}

/**
 * Phase 30: the three relics (tuning.ORB "THREE RELICS"). Places core, bits, extras and the soft sprite under it.
 * `k` = overall size (pop x shrink), `cs` = core diameter the old orb would have. Transforms only.
 */
function placeRelic(o: Orb, el: Element, x: number, y: number, z: number, k: number, cs: number, time: number, dt: number) {
  const core = Transform.getMutable(o.core)
  const mist = o.mist ? Transform.getMutable(o.mist) : undefined
  const ms = (ORB.mistSize[el] ?? 0) * k
  if (el === 'fire') {
    // MOLTEN HEART: the core breathes unevenly, flames lick up round it (the old tongues), embers spiral up and wink out
    const w = ORB.moltenWobble
    core.position = Vector3.create(x, y, z)
    core.rotation = Quaternion.fromEulerDegrees(time * 40, time * 55, 0)
    core.scale = Vector3.create(cs * (1 + w * Math.sin(time * 6.1 + o.id)), cs * (1 + w * Math.sin(time * 7.7 + o.id + 2)), cs * (1 + w * Math.sin(time * 5.3 + 1)))
    placeBits(o, el, x, y, z, k, time)
    for (let i = 0; i < o.extras.length; i++) {
      const u = (time / ORB.emberSeconds + i / o.extras.length + o.id * 0.37) % 1
      const a = time * 2.2 + i * 2.1 + u * 4
      const r = ORB.emberOrbit * (1 - 0.6 * u) * k
      const t = Transform.getMutable(o.extras[i])
      const sz = ORB.emberSize * k * Math.sin(Math.PI * u) * 1.4
      t.position = Vector3.create(x + Math.cos(a) * r, y + (-0.15 + u * ORB.emberRise) * k, z + Math.sin(a) * r)
      t.rotation = Quaternion.fromEulerDegrees(time * 200 + i * 40, time * 130 + i * 50, 0)
      t.scale = Vector3.create(sz, sz, sz)
    }
    if (mist) {
      const f = 0.9 + 0.1 * Math.sin(time * 9 + o.id)
      mist.position = Vector3.create(x, y - 0.2 * k, z)
      mist.scale = Vector3.create(ms * f, ms * f, 1)
    }
    return
  }
  if (el === 'ice') {
    // CRYSTAL: a cube on its corner + a second one turned against it + a slim spire through both; calm, slow
    const g = ORB.gemSize * k
    const spin = time * ORB.gemSpin * 360 + o.id * 50
    const qy = Quaternion.fromEulerDegrees(0, spin, 0)
    core.position = Vector3.create(x, y, z)
    core.rotation = Quaternion.multiply(qy, Q_CORNER)
    core.scale = Vector3.create(g, g, g)
    for (let i = 0; i < o.extras.length; i++) {
      const t = Transform.getMutable(o.extras[i])
      if (i === 0) {
        t.position = Vector3.create(x, y, z)
        t.rotation = Quaternion.fromEulerDegrees(0, -spin * 1.5 + 45, 0)
        t.scale = Vector3.create(g * ORB.spireWide, g * ORB.spireHigh, g * ORB.spireWide)
      } else if (i === 1) {
        t.position = Vector3.create(x, y, z)
        t.rotation = Quaternion.multiply(qy, Q_CORNER2)
        t.scale = Vector3.create(g * 0.82, g * 0.82, g * 0.82)
      } else {
        // a small gem hanging under the spire, turning the other way
        t.position = Vector3.create(x, y - g * (ORB.spireHigh * 0.5 + 0.35) + 0.04 * Math.sin(time * 1.7 + o.id), z)
        t.rotation = Quaternion.multiply(Quaternion.fromEulerDegrees(0, -spin * 2, 0), Q_CORNER)
        t.scale = Vector3.create(g * 0.3, g * 0.3, g * 0.3)
      }
    }
    // four small shards on a slow tilted orbit, each standing upright
    const tilt = (ORB.shardTilt * Math.PI) / 180
    const w = (ORB.bitWidth.ice ?? 0.17) * k * 0.6
    const len = (ORB.bitLength.ice ?? 0.8) * k * 0.42
    for (let i = 0; i < o.bits.length; i++) {
      const a = time * 0.9 + (i * Math.PI * 2) / o.bits.length + o.id
      const R = ORB.shardOrbit * k
      const t = Transform.getMutable(o.bits[i])
      t.position = Vector3.create(x + Math.cos(a) * R, y + Math.sin(a) * R * Math.sin(tilt) + 0.05 * Math.sin(time * 2 + i), z + Math.sin(a) * R * Math.cos(tilt))
      const dx = 0.25 * Math.cos(a * 2 + i)
      const dz = 0.25 * Math.sin(a * 2 + i)
      const dl = Math.hypot(dx, 1, dz)
      t.rotation = look(dx / dl, 1 / dl, dz / dl)
      t.scale = Vector3.create(w, w, len * (i % 2 === 0 ? 1 : 0.7))
    }
    if (mist) {
      const f = 0.9 + 0.1 * Math.sin(time * 0.8 + o.id)
      mist.position = Vector3.create(x + 0.08 * Math.sin(time * 0.5 + o.id), y - 0.5 * k, z)
      mist.scale = Vector3.create(ms * f, ms * 0.5 * f, 1)
    }
    return
  }
  // UNSTABLE CORE: re-forks every few frames; between forks everything holds still (a strobe, not a blur)
  o.forkT -= dt
  if (o.forkT <= 0 || o.fork.length !== o.bits.length) {
    o.forkT = ORB.forkEvery * rnd(0.6, 1.4)
    o.fork = []
    o.branch = []
    for (let i = 0; i < o.bits.length; i++) {
      const d = unit()
      // one arc in six winks out
      o.fork.push([d[0], d[1], d[2], Math.random() < 0.16 ? 0 : rnd(ORB.forkMin, ORB.forkMax)])
      const b = unit()
      const bx = d[0] + b[0] * 0.9
      const by = d[1] + b[1] * 0.9
      const bz = d[2] + b[2] * 0.9
      const bl = Math.hypot(bx, by, bz) || 1
      o.branch.push([bx / bl, by / bl, bz / bl, ORB.branchLength * rnd(0.5, 1.3)])
    }
    o.jump = [rnd(-1, 1) * ORB.coreJump, rnd(-1, 1) * ORB.coreJump, rnd(-1, 1) * ORB.coreJump, rnd(0.65, 1.25)]
  }
  const cx = x + o.jump[0] * k
  const cy = y + o.jump[1] * k
  const cz = z + o.jump[2] * k
  const c2 = cs * 0.62 * o.jump[3]
  core.position = Vector3.create(cx, cy, cz)
  core.scale = Vector3.create(c2, c2, c2)
  const w = (ORB.bitWidth.lightning ?? 0.045) * k
  for (let i = 0; i < o.bits.length; i++) {
    const f = o.fork[i]
    const L = f[3] * k
    const t = Transform.getMutable(o.bits[i])
    t.position = Vector3.create(cx + f[0] * L * 0.5, cy + f[1] * L * 0.5, cz + f[2] * L * 0.5)
    t.rotation = look(f[0], f[1], f[2])
    t.scale = L > 0 ? Vector3.create(w, w, L) : Vector3.Zero()
    if (i >= o.extras.length) continue
    const b = o.branch[i]
    const bl = L > 0 ? b[3] * k : 0
    const bt = Transform.getMutable(o.extras[i])
    bt.position = Vector3.create(cx + f[0] * L + b[0] * bl * 0.5, cy + f[1] * L + b[1] * bl * 0.5, cz + f[2] * L + b[2] * bl * 0.5)
    bt.rotation = look(b[0], b[1], b[2])
    bt.scale = bl > 0 ? Vector3.create(ORB.branchWidth * k, ORB.branchWidth * k, bl) : Vector3.Zero()
  }
  if (mist) mist.scale = Vector3.Zero()
}

// ---------------------------------------------------------------------------
// Phase 32: A PIECE OF THE BOSS'S POWER (tuning.ORB.power). Materials in paintPower (on a slot / element change only),
// transforms in placePower (every frame).
// ---------------------------------------------------------------------------
/** One bump (0..1) of the molten heart's beat starting at `at` (fraction of the cycle `t`). */
function bump(t: number, at: number): number {
  const d = t - at
  return d >= 0 && d < 0.13 ? Math.sin((Math.PI * d) / 0.13) : 0
}
// fire crust plates on the core: azimuth / elevation (deg)
const PLATES: number[][] = [[0, 22], [100, -24], [190, 14], [278, -18]]
// frost blades: direction (x, y, z), length (m), width (m). The first three carry the tip glints.
const BLADES: number[][] = [
  [0.05, 1, 0, 1.3, 0.24],
  [0.6, 0.75, 0.15, 0.9, 0.19],
  [-0.55, 0.8, 0.3, 0.8, 0.18],
  [-0.1, 0.7, -0.7, 0.85, 0.18],
  [0.8, 0.1, -0.55, 0.6, 0.15],
  [-0.85, 0.05, -0.1, 0.62, 0.15]
]

function paintPower(o: Orb, kit: Kit, el: Element) {
  const c = essenceColor(el)
  const I = ORB.powerIntensity
  const box = el === 'ice'
  if (box !== o.coreBox) {
    o.coreBox = box
    if (box) MeshRenderer.setBox(o.core)
    else MeshRenderer.setSphere(o.core)
  }
  Transform.getMutable(o.core).rotation = Quaternion.Identity()
  o.fork = []
  if (kit.el !== el) {
    kit.el = el
    const tip = el === 'ice' && ORB.pointed
    const deep = Color3.create(c.r * 0.45, c.g * 0.6, c.b)
    for (let i = 0; i < kit.cores.length; i++) {
      const t = Transform.getMutable(kit.cores[i])
      t.rotation = tip ? Q_TIP : el === 'ice' ? Q_ROLL45 : Quaternion.Identity()
      const s = tip ? 0.5774 : 1
      t.scale = Vector3.create(s, s, s)
      // fire: dark crust on the molten core; frost: two tones of blue so the blades separate
      if (el === 'fire') glow(kit.cores[i], CRUST, 0.1, 1)
      else if (el === 'ice') glow(kit.cores[i], i % 2 === 0 ? deep : c, I * (i % 2 === 0 ? 0.8 : 0.9), 1, i % 2 === 0 ? 0 : 0.3)
    }
    if (ORB.groundAlpha > 0) paint(kit.ground, 'glow', c, ORB.groundAlpha)
    for (let i = 0; i < kit.veils.length; i++) {
      if (el === 'fire') paint(kit.veils[i], 'flame', i === 3 ? Color3.create(1, 0.62, 0.12) : c, 0.9)
      else if (el === 'ice') paint(kit.veils[i], 'smoke', whitened(c, 0.45), ORB.fogAlpha)
      else paint(kit.veils[i], 'ring', i === 0 ? whitened(c, 0.2) : c, 0.95)
    }
    for (let i = 0; i < kit.motes.length; i++) {
      if (el === 'fire') paint(kit.motes[i], i === 0 ? 'spark' : 'glow', Color3.create(1, 0.55, 0.1), 1)
      else paint(kit.motes[i], 'spark', whitened(c, el === 'ice' ? 0.5 : 0.45), 1)
    }
  }
  // the slot's own pieces (they may come from another element)
  if (el === 'fire') {
    glow(o.core, Color3.create(1, 0.24, 0.03), I, 1)
    for (const x of o.extras) hideEnt(x)
    if (o.mist) paint(o.mist, 'glow', c, ORB.mistAlpha.fire ?? 0.35)
    if (o.inner) paint(o.inner, 'flame', Color3.create(1, 0.6, 0.12), 0.9)
    for (let i = 0; i < o.bits.length; i++) paint(o.bits[i], 'flame', i % 2 === 0 ? c : whitened(c, 0.2), 1)
  } else if (el === 'ice') {
    glow(o.core, c, I * 0.9, 1, 0.4)
    for (const x of o.extras) glow(x, c, I * 0.85, 1, 0.25)
    if (o.mist) paint(o.mist, 'smoke', whitened(c, 0.5), ORB.mistAlpha.ice ?? 0.3)
    if (o.inner) paint(o.inner, 'frost', whitened(c, 0.3), 0.8)
    for (let i = 0; i < o.bits.length; i++) paint(o.bits[i], 'spark', whitened(c, 0.35), 1)
  } else {
    glow(o.core, c, I, 1, 0.2)
    for (const x of o.extras) glow(x, c, 1.0, 1, 0.6)
    if (o.mist) hideEnt(o.mist)
    if (o.inner) paint(o.inner, 'arc', whitened(c, 0.35), 0.9)
    for (let i = 0; i < o.bits.length; i++) paint(o.bits[i], 'arc', whitened(c, i % 2 === 0 ? 0.2 : 0.45), 1)
  }
  paint(o.pillar, 'streak', c, 0.75)
}

/**
 * `k` = overall size (pop x collapse x call), `cs0` = the core diameter the old orb would have, `time` = wall clock,
 * `sdt` = this frame's step of the orb's own motion clock `o.spin` (faster while it calls). Transforms only.
 */
function placePower(o: Orb, kit: Kit, el: Element, x: number, y: number, z: number, k: number, cs0: number, time: number, sdt: number) {
  const core = Transform.getMutable(o.core)
  const cam = camPos()
  // planes that must face me turn about Y only (flames stand, mist hangs)
  const qf = Quaternion.fromEulerDegrees(0, Math.atan2(cam.x - x, cam.z - z) * DEG, 0)
  const mist = o.mist ? Transform.getMutable(o.mist) : undefined
  const ms = (ORB.mistSize[el] ?? 0) * k
  const sp = o.spin
  if (el === 'fire') {
    // MOLTEN HEART: lub-dub; the crust plates lift on the beat and show the core
    const bt = (sp / Math.max(0.2, ORB.beatSeconds) + o.id * 0.31) % 1
    const beat = bump(bt, 0) + 0.55 * bump(bt, 0.2)
    const cs = ORB.heartSize * k * (1 + ORB.heartBeat * beat)
    core.position = Vector3.create(x, y, z)
    core.rotation = Quaternion.fromEulerDegrees(0, sp * 28, 0)
    core.scale = Vector3.create(cs, cs * 1.1, cs)
    const yaw = sp * 0.5
    // (the solids a look does not use stay hidden from releaseKit: they are never touched here)
    for (let i = 0; ORB.crust && i < kit.solids.length && i < PLATES.length; i++) {
      const t = Transform.getMutable(kit.solids[i])
      const pl = PLATES[i]
      const az = pl[0] / DEG + yaw
      const ev = pl[1] / DEG
      const dx = Math.cos(ev) * Math.cos(az)
      const dy = Math.sin(ev)
      const dz = Math.cos(ev) * Math.sin(az)
      const d = cs * (0.42 + 0.17 * beat)
      t.position = Vector3.create(x + dx * d, y + dy * d * 1.1, z + dz * d)
      // standing on a corner (a scale, not a brick), half sunk into the core
      t.rotation = Quaternion.multiply(look(dx, dy, dz), Q_ROLL45)
      t.scale = Vector3.create(cs * 0.56, cs * 0.56, cs * 0.2)
    }
    // the small tongues keep circling close to the core
    placeBits(o, el, x, y, z, k, sp)
    const cl = Math.hypot(cam.x - x, cam.z - z) || 1
    for (let i = 0; i < kit.veils.length; i++) {
      const t = Transform.getMutable(kit.veils[i])
      const flick = 0.8 + 0.2 * Math.sin(sp * 11 + i * 2.1 + o.id)
      const h = (ORB.flameHigh[i] ?? 1) * k * flick * (1 + 0.12 * beat)
      const flip = Math.floor(sp * 5 + i * 1.3) % 2 === 0 ? 1 : -1
      const w = ORB.flameWide * k * (i === 3 ? 0.6 : 1) * (0.9 + 0.1 * Math.sin(sp * 7 + i)) * flip
      if (i < 3) {
        // three tall tongues rising from under the heart, slowly changing places
        const a = sp * 0.6 + (i * Math.PI * 2) / 3
        const r = 0.2 * k
        t.position = Vector3.create(x + Math.cos(a) * r, y - 0.3 * k + h / 2, z + Math.sin(a) * r)
      } else {
        // the hot inner flame rises out of the top of the heart, a hand's width BEHIND its centre: the core and its
        // crust always stay in front (a sprite on the camera side would paint over the beating heart)
        const f = -cs * 0.12
        t.position = Vector3.create(x + ((cam.x - x) / cl) * f, y + 0.08 * k + h / 2, z + ((cam.z - z) / cl) * f)
      }
      t.rotation = qf
      t.scale = Vector3.create(w, h, 1)
    }
    for (let i = 0; i < kit.motes.length; i++) {
      // embers spiral up and wink out
      const u = (sp / Math.max(0.2, ORB.emberSeconds) + i / kit.motes.length + o.id * 0.37) % 1
      const a = sp * 2.2 + i * 2.1 + u * 4
      const r = ORB.emberOrbit * (1 - 0.5 * u) * k
      const sz = 0.2 * k * Math.sin(Math.PI * u)
      const t = Transform.getMutable(kit.motes[i])
      t.position = Vector3.create(x + Math.cos(a) * r, y + (0.1 + u * 1.5) * k, z + Math.sin(a) * r)
      t.scale = Vector3.create(sz, sz, 1)
    }
    if (mist) {
      const f = (0.9 + 0.1 * Math.sin(time * 9 + o.id)) * (1 + 0.25 * beat)
      mist.position = Vector3.create(x, y - 0.2 * k, z)
      mist.scale = Vector3.create(ms * f, ms * f, 1)
    }
    return
  }
  if (el === 'ice') {
    // CRYSTAL CLUSTER: the blades turn as ONE piece round a gem; calm
    const g = ORB.gemSize * k
    const turn = sp * ORB.gemSpin * Math.PI * 2 + o.id * 0.9
    const spinDeg = turn * DEG
    const qy = Quaternion.fromEulerDegrees(0, spinDeg, 0)
    core.position = Vector3.create(x, y, z)
    core.rotation = Quaternion.multiply(qy, Q_CORNER)
    core.scale = Vector3.create(g, g, g)
    const ca = Math.cos(turn)
    const sa = Math.sin(turn)
    const K = ORB.clusterSize * k
    for (let i = 0; i < kit.solids.length && i < BLADES.length; i++) {
      const t = Transform.getMutable(kit.solids[i])
      const b = BLADES[i]
      const rx = b[0] * ca + b[2] * sa
      const rz = -b[0] * sa + b[2] * ca
      const dl = Math.hypot(rx, b[1], rz) || 1
      const dx = rx / dl
      const dy = b[1] / dl
      const dz = rz / dl
      const L = b[3] * K
      const w = b[4] * K
      // its inner point runs through the gem and out of the other side: a star of blades, heavier upwards
      const off = L * 0.3
      t.position = Vector3.create(x + dx * off, y + dy * off, z + dz * off)
      t.rotation = look(dx, dy, dz)
      t.scale = Vector3.create(w, w, L)
      if (i < kit.motes.length) {
        // a glint that flashes on the tip, one blade after the other
        const m = Transform.getMutable(kit.motes[i])
        const tw = (sp * 0.55 + i / kit.motes.length) % 1
        const s = tw < 0.22 ? 0.45 * K * Math.sin((Math.PI * tw) / 0.22) : 0
        const tl = L * 0.8
        m.position = Vector3.create(x + dx * tl, y + dy * tl, z + dz * tl)
        m.scale = Vector3.create(s, s, 1)
      }
    }
    for (let i = 0; i < o.extras.length; i++) {
      const t = Transform.getMutable(o.extras[i])
      if (i === 0) {
        // a second cube turned against the gem: a twelve-pointed heart
        t.position = Vector3.create(x, y, z)
        t.rotation = Quaternion.multiply(qy, Q_CORNER2)
        t.scale = Vector3.create(g * 0.82, g * 0.82, g * 0.82)
      } else {
        // two small gems circling the other way
        const a = -sp * 0.8 + i * Math.PI + o.id
        const R = 0.72 * K
        const gs = g * 0.32
        t.position = Vector3.create(x + Math.cos(a) * R, y - 0.15 * K + 0.12 * K * Math.sin(sp * 1.3 + i * 2), z + Math.sin(a) * R)
        t.rotation = Quaternion.multiply(Quaternion.fromEulerDegrees(0, -spinDeg * 3, 0), Q_CORNER)
        t.scale = Vector3.create(gs, gs, gs)
      }
    }
    // glints on a slow tilted orbit outside the blades
    const tilt = ORB.shardTilt / DEG
    const bw = (ORB.bitWidth.ice ?? 0.17) * k * 0.6
    const bl = (ORB.bitLength.ice ?? 0.8) * k * 0.42
    for (let i = 0; i < o.bits.length; i++) {
      const a = sp * 0.9 + (i * Math.PI * 2) / o.bits.length + o.id
      const R = ORB.shardOrbit * k * 1.4
      const t = Transform.getMutable(o.bits[i])
      t.position = Vector3.create(x + Math.cos(a) * R, y + Math.sin(a) * R * Math.sin(tilt) + 0.05 * Math.sin(sp * 2 + i), z + Math.sin(a) * R * Math.cos(tilt))
      t.rotation = look(0, 1, 0)
      t.scale = Vector3.create(bw, bw, bl * (i % 2 === 0 ? 1 : 0.7))
    }
    // cold mist falls off it: puffs sink from the cluster to the floor, widen and thin out
    const floor = ARENA.floorY + 0.2
    const n = kit.veils.length
    for (let i = 0; i < n; i++) {
      const cyc = time / Math.max(0.3, ORB.fogSeconds) + i / n + o.id * 0.23
      const u = cyc % 1
      const a = i * 2.4 + o.id + Math.floor(cyc) * 1.7
      const r = (0.25 + 0.35 * u) * k
      const s = ORB.fogSize * k * (0.5 + 0.7 * u) * Math.min(1, u * 5) * (u > 0.7 ? (1 - u) / 0.3 : 1)
      const t = Transform.getMutable(kit.veils[i])
      t.position = Vector3.create(x + Math.cos(a) * r, Math.max(floor, y - 0.15 * k - u * ORB.fogFall * k), z + Math.sin(a) * r)
      t.rotation = qf
      t.scale = Vector3.create(s, s * 0.7, 1)
    }
    if (mist) {
      // the pool it gathers in
      const f = 0.9 + 0.1 * Math.sin(time * 0.8 + o.id)
      mist.position = Vector3.create(x + 0.08 * Math.sin(time * 0.5 + o.id), Math.max(ARENA.floorY + 0.3, y - 1.3 * k), z)
      mist.scale = Vector3.create(ms * f, ms * 0.45 * f, 1)
    }
    return
  }
  // CAGED CORE: the cage keeps its place and turns; the core jumps about inside it and strikes the cage with arcs
  const D = ORB.cageSize * k
  const R = D * 0.47
  o.forkT -= sdt
  if (o.forkT <= 0 || o.fork.length !== o.bits.length) {
    o.forkT = ORB.forkEvery * rnd(0.6, 1.4)
    o.fork = []
    o.branch = []
    for (let i = 0; i < o.bits.length; i++) {
      const d = unit()
      // one arc in six winks out
      o.fork.push([d[0], d[1], d[2], Math.random() < 0.16 ? 0 : 1])
      const b = unit()
      const bx = d[0] * 0.3 + b[0]
      const by = d[1] * 0.3 + b[1]
      const bz = d[2] * 0.3 + b[2]
      const bl = Math.hypot(bx, by, bz) || 1
      o.branch.push([bx / bl, by / bl, bz / bl, ORB.branchLength * rnd(0.5, 1.3)])
    }
    o.jump = [rnd(-1, 1) * ORB.coreJump * 1.6, rnd(-1, 1) * ORB.coreJump * 1.6, rnd(-1, 1) * ORB.coreJump * 1.6, rnd(0.7, 1.2)]
  }
  const cx = x + o.jump[0] * k
  const cy = y + o.jump[1] * k
  const cz = z + o.jump[2] * k
  const c2 = cs0 * 0.85 * o.jump[3]
  core.position = Vector3.create(cx, cy, cz)
  core.scale = Vector3.create(c2, c2, c2)
  const w = ORB.cageArcWidth * k
  for (let i = 0; i < o.bits.length; i++) {
    const f = o.fork[i]
    const on = f[3] > 0
    // from the core to a point ON the cage
    const px = x + f[0] * R
    const py = y + f[1] * R
    const pz = z + f[2] * R
    const ex = px - cx
    const ey = py - cy
    const ez = pz - cz
    const L = Math.hypot(ex, ey, ez) || 1
    const t = Transform.getMutable(o.bits[i])
    t.position = Vector3.create(cx + ex * 0.5, cy + ey * 0.5, cz + ez * 0.5)
    t.rotation = look(ex / L, ey / L, ez / L)
    t.scale = on ? Vector3.create(w, w, L) : Vector3.Zero()
    if (i < kit.motes.length) {
      // a spark where the arc hits the cage
      const m = Transform.getMutable(kit.motes[i])
      const s = on ? 0.3 * k * o.jump[3] : 0
      m.position = Vector3.create(px, py, pz)
      m.scale = Vector3.create(s, s, 1)
    }
    if (i >= o.extras.length) continue
    const b = o.branch[i]
    const bl = on ? b[3] * k : 0
    const bt = Transform.getMutable(o.extras[i])
    bt.position = Vector3.create(px + b[0] * bl * 0.5, py + b[1] * bl * 0.5, pz + b[2] * bl * 0.5)
    bt.rotation = look(b[0], b[1], b[2])
    bt.scale = bl > 0 ? Vector3.create(ORB.branchWidth * k, ORB.branchWidth * k, bl) : Vector3.Zero()
  }
  // the cage: three rings turning on different axes (a gyroscope: upright, leaning 40 deg, leaning 65 deg the other
  // way, so two never lie in one plane) + a smaller one inside that tumbles end over end
  for (let i = 0; i < kit.veils.length; i++) {
    const t = Transform.getMutable(kit.veils[i])
    t.position = Vector3.create(x, y, z)
    if (i === 0) t.rotation = Quaternion.fromEulerDegrees(0, sp * 75 + o.id * 40, 0)
    else if (i === 1) t.rotation = Quaternion.multiply(Quaternion.fromEulerDegrees(0, -sp * 55 + 40, 0), Quaternion.fromEulerDegrees(40, 0, 0))
    else if (i === 2) t.rotation = Quaternion.multiply(Quaternion.fromEulerDegrees(0, sp * 65 + 200, 0), Quaternion.fromEulerDegrees(-65, 0, 0))
    else t.rotation = Quaternion.fromEulerDegrees(sp * 110, 0, 0)
    const d = i === 3 ? D * 0.72 : D
    t.scale = Vector3.create(d, d, 1)
  }
  // (no sprite under the storm orb: paintPower hid it)
}

/** Completion of MY absorb (only from `essenceAbsorbed`): a ring + star open at the blade. A cancel never calls this. */
export function absorbBurst(el: Element) {
  if (!burstRing || !burstStar) return
  if (burstEl !== el) {
    burstEl = el
    if (BEAT() && beatRing) {
      // Phase 32: saturated, so a frost / storm beat keeps its colour
      const c = essenceColor(el)
      paint(beatRing, 'ring', c, ABSORB.beatRingAlpha)
      paint(burstStar, 'spark', whitened(c, ABSORB.chargeWhiten), 1)
      for (let i = 0; i < beatMotes.length; i++) paint(beatMotes[i], i % 3 === 0 ? 'spark' : 'glow', whitened(c, i % 3 === 0 ? ABSORB.moteWhiten : 0), 1)
    } else {
      const c = elementColor3(el)
      paint(burstRing, 'ring', c, 0.85)
      paint(burstStar, 'spark', whitened(c, 0.5), 1)
    }
  }
  burstT = 0
  beatSeed = Math.random() * Math.PI * 2
}

/**
 * Phase 32 completion beat (ABSORB.beat), one short strong beat sized for a camera 2.6 m behind me:
 *   0.00 s  a thin flat ring snaps outwards round my waist (to beatRing m in beatRingSeconds), a star pops at the blade
 *   0.00-1.0 s  beatMotes sprites rise round me, one after the other, and shrink away
 * (sword.ts adds the flare along the blade and the swell of the rig on pulseSword.)
 */
function updateBeat() {
  if (!beatRing || !burstStar) return
  const total = Math.max(ABSORB.burstSeconds, ABSORB.beatRingSeconds, ABSORB.beatMoteSeconds + 0.03 * beatMotes.length)
  if (burstT >= total) {
    burstT = -1
    hideEnt(beatRing)
    hideEnt(burstStar)
    for (const m of beatMotes) hideEnt(m)
    return
  }
  const p = playerPos()
  const b = bladePos()
  const ur = burstT / Math.max(0.01, ABSORB.beatRingSeconds)
  const r = Transform.getMutable(beatRing)
  if (ur >= 1) r.scale = Vector3.Zero()
  else {
    const d = ABSORB.beatRing * (0.15 + 0.85 * easeOut(ur))
    r.position = Vector3.create(p.x, p.y + ABSORB.beatRingUp, p.z)
    r.scale = Vector3.create(d, d, 1)
  }
  const us = burstT / Math.max(0.01, ABSORB.burstSeconds)
  const s = Transform.getMutable(burstStar)
  if (us >= 1) s.scale = Vector3.Zero()
  else {
    const ss = ABSORB.beatStar * (1 - us * us)
    s.position = Vector3.create(b.x, b.y, b.z)
    s.scale = Vector3.create(ss, ss, 1)
  }
  for (let i = 0; i < beatMotes.length; i++) {
    const w = (burstT - i * 0.03) / Math.max(0.01, ABSORB.beatMoteSeconds)
    const t = Transform.getMutable(beatMotes[i])
    if (w <= 0 || w >= 1) {
      t.scale = Vector3.Zero()
      continue
    }
    const a = beatSeed + i * 2.4 + w * 2.2
    const rad = ABSORB.beatMoteRadius * (1 - 0.45 * w)
    const sz = ABSORB.beatMoteSize * Math.sin(Math.PI * w) * (i % 3 === 0 ? 1.5 : 1)
    t.position = Vector3.create(p.x + Math.cos(a) * rad, p.y + 0.7 + easeOut(w) * ABSORB.beatMoteRise, p.z + Math.sin(a) * rad)
    t.scale = Vector3.create(sz, sz, 1)
  }
}

function bladePos(): V3 {
  const h = handPos()
  return { x: h.x, y: h.y + ABSORB.bladeUp, z: h.z }
}

function updateBurst(dt: number) {
  if (burstT < 0 || !burstRing || !burstStar) return
  burstT += dt
  if (BEAT()) {
    updateBeat()
    return
  }
  const u = burstT / Math.max(0.01, ABSORB.burstSeconds)
  if (u >= 1) {
    burstT = -1
    hideEnt(burstRing)
    hideEnt(burstStar)
    return
  }
  const b = bladePos()
  const r = Transform.getMutable(burstRing)
  const s = Transform.getMutable(burstStar)
  const rs = ABSORB.burstRing * easeOut(u)
  // the star pops to full size at once and shrinks away; the ring opens
  const ss = ABSORB.burstStar * (1 - u * u)
  r.position = Vector3.create(b.x, b.y, b.z)
  r.scale = Vector3.create(rs, rs, 1)
  s.position = Vector3.create(b.x, b.y, b.z)
  s.scale = Vector3.create(ss, ss, 1)
}

/** Estimated world position of my sword hand (stream target, flourish position). */
export function handPos(): V3 {
  const p = playerPos()
  const f = camForward()
  const fl = Math.hypot(f.x, f.z) || 1
  const fx = f.x / fl
  const fz = f.z / fl
  // right of the camera on the ground plane (left-handed, Y up): right = up x forward
  const rx = fz
  const rz = -fx
  return { x: p.x + fx * HAND.forward + rx * HAND.right, y: p.y + HAND.up, z: p.z + fz * HAND.forward + rz * HAND.right }
}

/** Phase 31: how far the crosshair ray passes from the centre of the orb the last findAimOrb() returned (m). */
export const orbAim = { dist: 0 }

/**
 * Orb under the crosshair and in range, 0 = none. Forgiving: the crosshair ray only has to pass within
 * `aimRadius` of the orb. `keepId` = orb being absorbed right now (gets the relaxed limits).
 */
export function findAimOrb(keepId: number): number {
  const o = camPos()
  const f = camForward()
  const p = playerPos()
  const chest = { x: p.x, y: p.y + 1.1, z: p.z }
  let best = 0
  let bestD = 1e9
  for (const e of essenceList()) {
    if (e.ownerId !== '') continue
    const keep = e.id === keepId
    const range = keep ? ABSORB.keepRange : ABSORB.range
    const aimR = keep ? ABSORB.keepAimRadius : ABSORB.aimRadius
    const dx = e.pos.x - chest.x
    const dy = e.pos.y - chest.y
    const dz = e.pos.z - chest.z
    if (dx * dx + dy * dy + dz * dz > range * range) continue
    const ox = e.pos.x - o.x
    const oy = e.pos.y - o.y
    const oz = e.pos.z - o.z
    const tca = ox * f.x + oy * f.y + oz * f.z
    if (tca < 0.2) continue
    const d = Math.sqrt(Math.max(0, ox * ox + oy * oy + oz * oz - tca * tca))
    if (d > aimR) continue
    // the orb being absorbed always wins, so a second orb nearby cannot steal the aim
    const score = keep ? -1 : d
    if (score < bestD) {
      bestD = score
      best = e.id
      orbAim.dist = d
    }
  }
  return best
}

function setLoop(on: boolean) {
  if (on === loopPlaying) return
  loopPlaying = on
  if (on) AudioSource.createOrReplace(loopEnt, { audioClipUrl: 'assets/sounds/hydra/absorb_loop.mp3', playing: true, loop: true, volume: ABSORB.loopVolume, global: true })
  else if (AudioSource.has(loopEnt)) AudioSource.getMutable(loopEnt).playing = false
}

function updateStream(dt: number) {
  const l = world.local
  const es = l.absorbEssenceId !== 0 ? world.essences[l.absorbEssenceId] : undefined
  const on = es !== undefined && l.absorbProgress > 0 && l.absorbProgress < 1
  setLoop(on)
  if (!on || !es) {
    if (streamOn) {
      // cancelled / denied / finished: every transfer visual is gone on this frame
      streamOn = false
      for (const p of pieces) hideEnt(p.e)
      for (const r of ribbons) for (const s of r) hideEnt(s)
      if (chargeGlow) hideEnt(chargeGlow)
      if (chargeStar) hideEnt(chargeStar)
    }
    return
  }
  streamOn = true
  if (piecesEl !== es.element) {
    piecesEl = es.element
    // Phase 32: saturated hue + less white (ABSORB.moteWhiten / chargeWhiten; VFX.essenceSaturate false = ELEMENT_COLOR)
    const c = VFX.textured ? essenceColor(es.element) : elementColor3(es.element)
    if (VFX.textured) for (let i = 0; i < pieces.length; i++) paint(pieces[i].e, i % 3 === 0 ? 'spark' : 'glow', whitened(c, i % 3 === 0 ? ABSORB.moteWhiten : 0.1), 1)
    else for (const p of pieces) glow(p.e, c, 1.8, 1, 0.15)
    if (chargeGlow && chargeStar) {
      paint(chargeGlow, 'glow', c, 0.7)
      paint(chargeStar, 'spark', whitened(c, ABSORB.chargeWhiten), 1)
    }
    for (let r = 0; r < ribbons.length; r++) for (const s of ribbons[r]) paint(s, 'streak', r % 2 === 0 ? c : whitened(c, 0.3), 1)
  }
  const a = es.pos
  // Phase 30: the energy runs into the BLADE (above the hand), where a charge grows with the progress
  const b = bladePos()
  if (chargeGlow && chargeStar) {
    const cp = l.absorbProgress
    const cd = (ABSORB.chargeFrom + (ABSORB.chargeTo - ABSORB.chargeFrom) * cp) * (0.9 + 0.1 * Math.sin(clock() * (14 + 10 * cp)))
    const g = Transform.getMutable(chargeGlow)
    g.position = Vector3.create(b.x, b.y, b.z)
    g.scale = Vector3.create(cd * 1.5, cd * 1.5, 1)
    const st = Transform.getMutable(chargeStar)
    st.position = Vector3.create(b.x, b.y, b.z)
    st.scale = Vector3.create(cd, cd * (0.8 + 0.4 * Math.sin(clock() * 23)), 1)
  }
  // two axes perpendicular-ish to the stream for the spiral
  const dx = b.x - a.x
  const dz = b.z - a.z
  const hl = Math.hypot(dx, dz) || 1
  const sx = -dz / hl
  const sz = dx / hl
  const prog = l.absorbProgress
  const spin = clock() * 9
  if (ribbons.length > 0) {
    // Phase 32 RIBBONS: two soft lines wound round the path orb -> blade. They shoot out of the orb in the first
    // ribbonReach of the absorb, the helix turns (the light runs INTO the blade), tightens and thickens with the progress.
    const head = clamp01(prog / Math.max(0.01, ABSORB.ribbonReach))
    const tnow = clock()
    for (let r = 0; r < ribbons.length; r++) {
      const segs = ribbons[r]
      const n = segs.length
      const ph = (r * Math.PI * 2) / ribbons.length
      let px = a.x
      let py = a.y
      let pz = a.z
      for (let s = 0; s < n; s++) {
        const u = ((s + 1) / n) * head
        const rad = ABSORB.ribbonSwirl * Math.sin(Math.PI * u) * (1 - 0.6 * prog)
        const ang = ph + u * ABSORB.ribbonTurns * Math.PI * 2 - tnow * ABSORB.ribbonSpin
        const side = Math.cos(ang) * rad
        const qx = a.x + dx * u + sx * side
        const qy = a.y + (b.y - a.y) * u + Math.sin(ang) * rad + Math.sin(Math.PI * u) * ABSORB.ribbonLift
        const qz = a.z + dz * u + sz * side
        const ex = qx - px
        const ey = qy - py
        const ez = qz - pz
        const len = Math.hypot(ex, ey, ez)
        const t = Transform.getMutable(segs[s])
        if (len < 0.01) t.scale = Vector3.Zero()
        else {
          const um = u - (0.5 / n) * head
          // bulges of light travelling towards the blade
          const wave = 1 + 0.7 * Math.max(0, Math.sin(Math.PI * 2 * (um * 1.5 - tnow * 3)))
          const w = ABSORB.ribbonWidth * (0.55 + 0.9 * prog) * (1 - 0.5 * um) * wave
          t.position = Vector3.create(px + ex / 2, py + ey / 2, pz + ez / 2)
          t.rotation = look(ex / len, ey / len, ez / len)
          t.scale = Vector3.create(w, w, len * 1.12)
        }
        px = qx
        py = qy
        pz = qz
      }
    }
  }
  for (let pi = 0; pi < pieces.length; pi++) {
    const p = pieces[pi]
    p.phase += dt / ABSORB.streamSeconds
    if (p.phase >= 1) {
      p.phase -= 1
      p.swirl = Math.random() * Math.PI * 2
    }
    // Phase 32: the motes ACCELERATE into the blade (streamAccel 1 = the even Phase 31 flow)
    const u = VFX.textured && ABSORB.streamAccel !== 1 ? Math.pow(p.phase, ABSORB.streamAccel) : p.phase
    // spiral is widest in the middle and closes on the blade
    const w = Math.sin(Math.PI * u) * ABSORB.streamSwirl * (1.2 - 0.5 * prog)
    const ang = p.swirl + spin + u * 5
    const side = Math.cos(ang) * w
    const up = Math.sin(ang) * w + Math.sin(Math.PI * u) * 0.35
    const t = Transform.getMutable(p.e)
    t.position = Vector3.create(a.x + dx * u + sx * side, a.y + (b.y - a.y) * u + up, a.z + dz * u + sz * side)
    // more and bigger pieces as the absorb progresses
    const k = (0.07 + 0.11 * prog) * (1 - 0.6 * u) * (ABSORB.ribbonEvery > 0 && pi % ABSORB.ribbonEvery === 0 ? ABSORB.ribbonK : 1)
    if (VFX.textured) {
      const m = k * VFX.orb.mote
      t.scale = Vector3.create(m, m, 1)
      continue
    }
    t.scale = Vector3.create(k, k, k * 2.4)
    t.rotation = Quaternion.fromEulerDegrees(ang * 40, ang * 57, 0)
  }
}

export function updateOrbs(dt: number) {
  const l = world.local
  for (const o of orbs) o.seen = false
  for (const e of essenceList()) {
    const owned = e.ownerId !== ''
    let o = orbs.find((x) => x.id === e.id)
    if (!o) {
      o = orbs.find((x) => x.id === 0)
      if (!o) continue
      o.id = e.id
      o.age = 0
      o.el = ''
    }
    if (o.el !== e.element || o.socket !== owned) {
      // materials only when the slot changes element or switches orb <-> empty socket
      if (o.socket !== owned) o.age = 0
      o.el = e.element
      o.socket = owned
      const c = elementColor3(e.element)
      if (o.aura && o.inner) {
        // textured: aura + inner sprite + beam + floor ring + streak bits; the pearl in the middle stays opaque
        const el = e.element
        // Phase 32: a loose orb takes a set of the new pieces (none free / look off = it stays a Phase 31 relic)
        if (owned) releaseKit(o)
        else if (POWER() && !o.kit) o.kit = takeKit()
        const cc = o.kit || (owned && POWER()) ? essenceColor(el) : c
        paint(o.aura, 'glow', cc, owned ? 0.22 : o.kit ? ORB.auraAlpha : 0.6)
        paint(o.ring, 'ring', cc, owned ? 0.35 : 0.8)
        if (o.kit) {
          try {
            paintPower(o, o.kit, el)
          } catch (_e) {
            powerBroken = true
            releaseKit(o)
            o.el = ''
          }
        } else if (owned) {
          Transform.getMutable(o.inner).scale = Vector3.Zero()
          for (const b of o.bits) Transform.getMutable(b).scale = Vector3.Zero()
          for (const x of o.extras) hideEnt(x)
          if (o.mist) hideEnt(o.mist)
        } else {
          if (RELIC()) {
            // the core's mesh is part of the silhouette: frost = a box (gem), fire / storm = a sphere
            const box = el === 'ice'
            if (box !== o.coreBox) {
              o.coreBox = box
              if (box) MeshRenderer.setBox(o.core)
              else MeshRenderer.setSphere(o.core)
            }
            Transform.getMutable(o.core).rotation = Quaternion.Identity()
            // saturated, emissive <= 1.0: pale + bright reads as white in the Explorer
            glow(o.core, c, ORB.extraIntensity, 1, el === 'fire' ? 0.05 : el === 'ice' ? 0.2 : 0.3)
            for (let i = 0; i < o.extras.length; i++) glow(o.extras[i], c, ORB.extraIntensity, 1, el === 'fire' ? 0.3 : el === 'ice' ? (i === 0 ? 0.55 : 0.35) : 0.7)
            if (o.mist) {
              if ((ORB.mistAlpha[el] ?? 0) > 0) paint(o.mist, el === 'ice' ? 'smoke' : 'glow', el === 'ice' ? whitened(c, 0.6) : c, ORB.mistAlpha[el])
              else hideEnt(o.mist)
            }
            o.fork = []
          } else glow(o.core, c, 1.8, 1, 0.55)
          paint(o.inner, INNER_TEX[el] ?? 'glow', whitened(c, el === 'fire' ? 0.25 : 0.45), 0.9)
          paint(o.pillar, 'streak', whitened(c, 0.2), 0.75)
          for (let i = 0; i < o.bits.length; i++) paint(o.bits[i], BIT_TEX[el] ?? 'glow', whitened(c, i % 2 === 0 ? 0.1 : 0.4), 1)
        }
      } else if (owned) {
        glow(o.halo, c, 0.35, 0.12)
        glow(o.ring, c, 0.5, 0.22)
        for (const b of o.bits) Transform.getMutable(b).scale = Vector3.Zero()
      } else {
        // opaque pieces <= 1.8 keep the element colour; the hot core is the only whitened part
        glow(o.core, c, 1.8, 1, 0.45)
        glow(o.halo, c, 0.7, 0.13)
        glow(o.pillar, c, 1.8, 1, 0.2) // thin opaque needle: keeps its colour, blocks nothing
        glow(o.ring, c, 0.7, 0.26)
        for (let i = 0; i < o.bits.length; i++) glow(o.bits[i], c, 1.8, 1, e.element === 'ice' ? 0.25 + 0.2 * (i % 2) : i % 2 === 0 ? 0 : 0.25)
      }
    }
    o.seen = true
    o.age += dt
    const time = clock()
    const pop0 = clamp01(o.age / ORB.popSeconds)
    // the flourish: it swells past its size and settles
    const pop = owned ? pop0 : pop0 * (1 + ORB.popOvershoot * Math.sin(Math.PI * pop0))
    if (owned) {
      Transform.getMutable(o.core).scale = Vector3.Zero()
      Transform.getMutable(o.pillar).scale = Vector3.Zero()
      const sh = Transform.getMutable(o.aura ?? o.halo)
      const ss = ORB.socketSize * pop * (0.92 + 0.08 * Math.sin(time * 1.6 + e.id)) * (o.aura ? VFX.orb.aura : 1)
      sh.position = Vector3.create(e.pos.x, e.pos.y, e.pos.z)
      sh.scale = Vector3.create(ss, ss, o.aura ? 1 : ss)
      const sr = Transform.getMutable(o.ring)
      sr.position = Vector3.create(e.pos.x, ARENA.floorY + 0.07, e.pos.z)
      sr.scale = o.aura ? Vector3.create(ORB.socketRing * pop * 1.2, ORB.socketRing * pop * 1.2, 1) : Vector3.create(ORB.socketRing * pop, 0.02, ORB.socketRing * pop)
      continue
    }
    const absorbing = l.absorbEssenceId === e.id
    const aimed = l.aimEssenceId === e.id
    const prog = absorbing ? l.absorbProgress : 0
    const bob = Math.sin(time * ORB.bobSpeed + e.id * 1.7) * ORB.bobHeight
    // while being absorbed the orb shrinks and trembles
    const shake = absorbing ? 0.05 * prog : 0
    const x = e.pos.x + (Math.random() - 0.5) * shake
    const y = e.pos.y + bob * (1 - prog)
    const z = e.pos.z + (Math.random() - 0.5) * shake
    // Phase 32: an orb I can take right now calls for it (its own clock runs faster), and it collapses harder while absorbed
    const call = o.kit !== undefined && aimed && !absorbing
    const sdt = dt * (o.kit && aimed ? ORB.callSpeed : 1)
    o.spin += sdt
    const shrink = o.kit ? 1 - ORB.collapse * Math.pow(prog, 1.5) : 1 - 0.7 * prog
    const pulse = 1 + 0.08 * Math.sin(time * 5 + e.id)
    const core = Transform.getMutable(o.core)
    const cs = (ORB.coreByElement[e.element] ?? ORB.coreSize) * pop * shrink * pulse * (o.aura ? 0.7 : 1)
    if (o.kit) {
      const kit = o.kit
      try {
        placePower(o, kit, e.element, x, y, z, pop * shrink * ORB.powerSize * (call ? ORB.callSize * (1 + 0.035 * Math.sin(time * 11)) : 1), cs, time, sdt)
        const gt = Transform.getMutable(kit.ground)
        if (ORB.groundAlpha > 0) {
          const gs = ORB.groundSize * pop * shrink * (0.93 + 0.07 * Math.sin(time * 1.7 + e.id)) * (call ? 1.2 : 1)
          gt.position = Vector3.create(e.pos.x, ARENA.floorY + 0.05, e.pos.z)
          gt.scale = Vector3.create(gs, gs, 1)
        } else gt.scale = Vector3.Zero()
      } catch (_e) {
        // the new look failed once: this orb (and every later one) is drawn as a Phase 31 relic from the next frame on
        powerBroken = true
        releaseKit(o)
        o.el = ''
      }
    } else if (o.aura && RELIC()) placeRelic(o, e.element, x, y, z, pop * shrink, cs, time, dt)
    else {
      placeBits(o, e.element, x, y, z, pop * shrink, time)
      core.position = Vector3.create(x, y, z)
      core.scale = Vector3.create(cs, cs, cs)
    }
    // the halo swells when the orb is under my crosshair and in range = "you can take this"
    const hs = ORB.haloSize * pop * shrink * (aimed ? 1.3 + 0.12 * Math.sin(time * 12) : 1)
    const ph = ORB.pillarHeight * pop
    const pw = ORB.pillarWidth * (1 - 0.6 * prog) * (0.85 + 0.15 * Math.sin(time * 3 + e.id))
    // calling: the floor ring runs INWARDS in pulses (a hazard telegraph never does that)
    const rs = ORB.ringSize * pop * shrink * (call ? 1.9 - 1.25 * ((time * ORB.callRingHz) % 1) : 0.8 + 0.2 * Math.sin(time * 2.4 + e.id))
    const pillar = Transform.getMutable(o.pillar)
    const ring = Transform.getMutable(o.ring)
    pillar.position = Vector3.create(e.pos.x, y + ph / 2, e.pos.z)
    ring.position = Vector3.create(e.pos.x, ARENA.floorY + 0.07, e.pos.z)
    if (o.aura && o.inner) {
      const aura = Transform.getMutable(o.aura)
      const as = hs * VFX.orb.aura * (0.94 + 0.06 * Math.sin(time * 4 + e.id))
      aura.position = Vector3.create(x, y, z)
      aura.scale = Vector3.create(as, as, 1)
      // inner motion (scale is relative to the aura): fire flickers upright, frost turns slowly, storm jumps
      const inner = Transform.getMutable(o.inner)
      const r = (cs * VFX.orb.inner) / Math.max(0.05, as)
      if (e.element === 'fire') {
        const f = Math.sin(time * 13 + e.id)
        inner.rotation = Quaternion.fromEulerDegrees(0, 0, 8 * Math.sin(time * 7 + e.id))
        inner.position = Vector3.create(0, r * 0.3, -0.02)
        inner.scale = Vector3.create(r * 0.8 * (f > 0 ? 1 : -1), r * (1.5 + 0.25 * f), 1)
      } else if (e.element === 'ice') {
        inner.rotation = Quaternion.fromEulerDegrees(0, 0, time * 22 + e.id * 40)
        inner.position = Vector3.create(0, 0, -0.02)
        inner.scale = Vector3.create(r * 1.25, r * 1.25, 1)
      } else {
        const step = Math.floor(time * 12 + e.id)
        inner.rotation = Quaternion.fromEulerDegrees(0, 0, step * 137)
        inner.position = Vector3.create(0, 0, -0.02)
        inner.scale = Vector3.create(r * 0.45 * (step % 2 === 0 ? 1 : -1), r * 1.5, 1)
      }
      pillar.scale = Vector3.create(pw * VFX.orb.beamWide, ph, 1)
      ring.scale = Vector3.create(rs * 1.3, rs * 1.3, 1)
      continue
    }
    const halo = Transform.getMutable(o.halo)
    halo.position = Vector3.create(x, y, z)
    halo.scale = Vector3.create(hs, hs, hs)
    pillar.scale = Vector3.create(pw, ph, pw)
    ring.scale = Vector3.create(rs, 0.03, rs)
  }
  for (const o of orbs) if (!o.seen && o.id !== 0) hideOrb(o)
  updateStream(dt)
  updateBurst(dt)
}

/** Used by the slash aim: distance along the crosshair ray where it meets the floor, or -1. */
export function floorDistance(o: V3, f: V3): number {
  if (f.y >= -1e-3) return -1
  const t = (ARENA.floorY - o.y) / f.y
  return t > AIM.minAhead ? t : -1
}
