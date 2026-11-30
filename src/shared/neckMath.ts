// HYDRA - neck geometry shared by sim (stump positions, child roots), view (rest pose) and player (fallback hit test).
// OWNER: main agent only. Pure math, no engine imports.
import { ARENA, HYDRA, NECK } from './config'
import type { HeadRecord, V3 } from './types'

export const v3 = (x: number, y: number, z: number): V3 => ({ x, y, z })
export const add = (a: V3, b: V3): V3 => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z })
export const sub = (a: V3, b: V3): V3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z })
export const mul = (a: V3, s: number): V3 => ({ x: a.x * s, y: a.y * s, z: a.z * s })
export const dot = (a: V3, b: V3) => a.x * b.x + a.y * b.y + a.z * b.z
export const cross = (a: V3, b: V3): V3 => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x })
export const len = (a: V3) => Math.hypot(a.x, a.y, a.z)
export const dist = (a: V3, b: V3) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)
export const distXZ = (a: V3, b: V3) => Math.hypot(a.x - b.x, a.z - b.z)
export const norm = (a: V3): V3 => {
  const l = len(a)
  return l < 1e-6 ? { x: 0, y: 1, z: 0 } : { x: a.x / l, y: a.y / l, z: a.z / l }
}
export const lerp3 = (a: V3, b: V3, t: number): V3 => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: a.z + (b.z - a.z) * t })
export const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x))

type NeckGeo = Pick<HeadRecord, 'root' | 'dir' | 'length'>

/**
 * REST curve of a neck: where it settles when it does nothing. t = 0 at the root, 1 at the head base.
 * It leaves the root along `dir`, then leans towards the hydra's facing and droops slightly.
 * The view may move the live neck however it likes, but a SEVERED stump must settle on restPoint(head, head.cutT)
 * (= head.stump), because children are rooted there.
 */
export function restPoint(h: NeckGeo, t: number): V3 {
  const L = h.length
  const f = HYDRA.facing
  const k = t * t
  return {
    x: h.root.x + h.dir.x * L * t + f.x * L * NECK.bendForward * k,
    y: h.root.y + h.dir.y * L * t - L * NECK.bendDown * k,
    z: h.root.z + h.dir.z * L * t + f.z * L * NECK.bendForward * k
  }
}

/** Unit tangent of the rest curve at t. */
export function restTangent(h: NeckGeo, t: number): V3 {
  const L = h.length
  const f = HYDRA.facing
  return norm({
    x: h.dir.x * L + f.x * L * NECK.bendForward * 2 * t,
    y: h.dir.y * L - L * NECK.bendDown * 2 * t,
    z: h.dir.z * L + f.z * L * NECK.bendForward * 2 * t
  })
}

/** Neck radius at t for a head of the given scale. */
export function neckRadius(scale: number, t: number): number {
  return (NECK.radiusRoot + (NECK.radiusTip - NECK.radiusRoot) * t) * scale
}

export function lengthForGeneration(gen: number): number {
  return Math.max(NECK.lengthMin, NECK.length0 * Math.pow(NECK.lengthFactor, gen))
}
export function scaleForGeneration(gen: number): number {
  return NECK.scaleByGen[Math.min(gen, NECK.scaleByGen.length - 1)]
}
export function speedForGeneration(gen: number): number {
  return NECK.speedByGen[Math.min(gen, NECK.speedByGen.length - 1)]
}

/**
 * Root and direction of child `index` (0 / 1) growing out of `parent`'s stump. BODY-LOCAL frame, like all head geometry.
 * Phase 26: the two children fan out sideways from the parent's horizontal heading, one LOW and one HIGH, and the
 * high side alternates per generation, so a full tree of 12 heads spreads wide (left / right / diagonal, different
 * heights) instead of stacking upwards.
 */
export function childGeometry(parent: HeadRecord, index: 0 | 1): { root: V3; dir: V3 } {
  const tan = restTangent(parent, parent.cutT)
  let hx = tan.x
  let hz = tan.z
  const hl = Math.hypot(hx, hz)
  if (hl < 0.2) {
    // nearly vertical parent: head outwards from the body centre line, forwards
    hx = parent.root.x < HYDRA.body.x - 0.5 ? -0.6 : parent.root.x > HYDRA.body.x + 0.5 ? 0.6 : 0
    hz = -0.8
  }
  const heading = Math.atan2(hx, hz)
  const s = index === 0 ? -1 : 1
  const yaw = heading + s * (NECK.forkYaw + NECK.forkYawPerGen * parent.generation)
  const highIsRight = parent.generation % 2 === 0
  const high = (index === 1) === highIsRight
  const elev = high ? NECK.forkElevHigh : NECK.forkElevLow
  const c = Math.cos(elev)
  return { root: { ...parent.stump }, dir: { x: Math.sin(yaw) * c, y: Math.sin(elev), z: Math.cos(yaw) * c } }
}

// ---------------------------------------------------------------------------
// Body yaw (see types.BodyState). Pure helpers; state.ts wraps them with the current yaw.
// ---------------------------------------------------------------------------
/**
 * Body-local point -> world: rotate about the HOME centre (HYDRA.body) by `yaw`, then move by the body's walk offset
 * (ox, oz) = current centre - HYDRA.body. Prefer state.localToWorld(), which fills all of this in.
 */
export function rotLocalToWorld(p: V3, yaw: number, ox = 0, oz = 0): V3 {
  const dx = p.x - HYDRA.body.x
  const dz = p.z - HYDRA.body.z
  const c = Math.cos(yaw)
  const s = Math.sin(yaw)
  return { x: HYDRA.body.x + dx * c + dz * s + ox, y: p.y, z: HYDRA.body.z - dx * s + dz * c + oz }
}
export function rotWorldToLocal(p: V3, yaw: number, ox = 0, oz = 0): V3 {
  return rotLocalToWorld({ x: p.x - ox, y: p.y, z: p.z - oz }, -yaw)
}
/** Rotate a direction (no translation). */
export function rotDir(d: V3, yaw: number): V3 {
  const c = Math.cos(yaw)
  const s = Math.sin(yaw)
  return { x: d.x * c + d.z * s, y: d.y, z: -d.x * s + d.z * c }
}
/** Yaw that makes the body face the world point `target`. `centre` = current body centre (default: home). */
export function yawToFace(target: V3, centre: { x: number; z: number } = HYDRA.body): number {
  return Math.atan2(-(target.x - centre.x), -(target.z - centre.z))
}
/** Shortest signed difference a - b, in (-PI, PI]. */
export function angleDiff(a: number, b: number): number {
  let d = (a - b) % (Math.PI * 2)
  if (d > Math.PI) d -= Math.PI * 2
  if (d <= -Math.PI) d += Math.PI * 2
  return d
}
const smooth = (t: number) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t))
/** Eased body yaw at session time `t`. */
export function bodyYawAt(b: { yaw0: number; yaw1: number; t0: number; t1: number }, t: number): number {
  if (b.t1 <= b.t0) return b.yaw1
  return b.yaw0 + (b.yaw1 - b.yaw0) * smooth((t - b.t0) / (b.t1 - b.t0))
}
/** Eased body centre (ground) at session time `t`. */
export function bodyPosAt(b: { x0: number; z0: number; x1: number; z1: number; m0: number; m1: number }, t: number): V3 {
  const k = b.m1 <= b.m0 ? 1 : smooth((t - b.m0) / (b.m1 - b.m0))
  return { x: b.x0 + (b.x1 - b.x0) * k, y: HYDRA.body.y, z: b.z0 + (b.z1 - b.z0) * k }
}
/** Clamp a wanted body centre into HYDRA.roam. */
export function clampRoam(x: number, z: number): { x: number; z: number } {
  const r = HYDRA.roam
  return { x: clamp(x, r.xMin, r.xMax), z: clamp(z, r.zMin, r.zMax) }
}

// ---------------------------------------------------------------------------
// Phase 27: neck segments. A head's own neck is cut into `segCount` attackable segments between NECK.segFrom and
// NECK.segTo (fractions of the neck from the root). Index 0 is the lowest (thick, tough), the last is just below
// the head (thin, weak). The part below segFrom and the trunks of SPLIT / SEALED heads cannot be damaged.
// ---------------------------------------------------------------------------
export function segCountForGeneration(gen: number): number {
  return NECK.segsByGen[Math.min(gen, NECK.segsByGen.length - 1)]
}
/** Neck fractions [from, to] and the middle of segment `i`. */
export function segRange(segCount: number, i: number): { from: number; to: number; mid: number } {
  const w = (NECK.segTo - NECK.segFrom) / segCount
  const from = NECK.segFrom + w * i
  return { from, to: from + w, mid: from + w / 2 }
}
/** Segment hit at neck fraction `t` (clamped: a hit slightly outside the span still counts for the nearest segment). */
export function segIndexAt(segCount: number, t: number): number {
  const k = Math.floor(((t - NECK.segFrom) / (NECK.segTo - NECK.segFrom)) * segCount)
  return k < 0 ? 0 : k >= segCount ? segCount - 1 : k
}
/**
 * Length of a child growing out of `parent`'s stump towards `dir` (body-local, unit). Cut low = short trunk ->
 * longer children; cut high = shorter children; then shortened until its rest tip stays under NECK.maxHeadHeight and
 * within NECK.maxReachXZ of the body centre, so repeated high cuts cannot grow the hydra without bound.
 * Phase 31b: `extra` (metres, >= 0) widens both limits: with many heads the host lets the crown of the hydra grow
 * taller and wider instead of packing every new neck into the same volume (the length is fixed at creation and synced).
 */
export function childLength(parent: HeadRecord, root: V3, dir: V3, extra = 0): number {
  const k = clamp((parent.cutT - NECK.segFrom) / (NECK.segTo - NECK.segFrom), 0, 1)
  let L = lengthForGeneration(parent.generation + 1) * (NECK.childLenAtLowCut + (NECK.childLenAtHighCut - NECK.childLenAtLowCut) * k)
  for (let i = 0; i < 12; i++) {
    const tip = restPoint({ root, dir, length: L }, 1)
    const far = Math.hypot(tip.x - HYDRA.body.x, tip.z - HYDRA.body.z)
    if ((tip.y <= NECK.maxHeadHeight + extra && far <= NECK.maxReachXZ + extra) || L <= NECK.lengthMin * 0.75) break
    L *= 0.9
  }
  return Math.max(NECK.lengthMin * 0.75, L)
}

// ---------------------------------------------------------------------------
// Tail sweep (AttackKind 'tailSweep', headId 0). ONE definition so the animation (view) and the damage (attacks)
// agree. Angle is body-local, radians about +Y: 0 = tail straight back (+Z), positive = towards +X.
//   wind-up : 0 -> -s*arc (tail pulled to the side it will come FROM)
//   active  : -s*arc -> +s*arc (the sweep; damage where the tail passes)
//   recover : +s*arc -> 0
// s = +1 when (seed & 2) else -1; arc = HYDRA.tail.sweepArc.
// ---------------------------------------------------------------------------
export function tailAngle(a: { start: number; windup: number; active: number; recover: number; seed: number }, t: number): number {
  const s = (a.seed & 2) !== 0 ? 1 : -1
  const arc = HYDRA.tail.sweepArc
  const r = t - a.start
  if (r <= 0) return 0
  if (r < a.windup) return -s * arc * smooth(r / a.windup)
  if (r < a.windup + a.active) return -s * arc + 2 * s * arc * smooth((r - a.windup) / a.active)
  if (r < a.windup + a.active + a.recover) return s * arc * (1 - smooth((r - a.windup - a.active) / a.recover))
  return 0
}
/** Body-local point on the tail centre line at fraction u (0 = base, 1 = tip) for a tail angle. */
export function tailPoint(angle: number, u: number): V3 {
  const b = HYDRA.tail.base
  const l = HYDRA.tail.length * u
  return { x: b.x + Math.sin(angle) * l, y: b.y * (1 - 0.55 * u), z: b.z + Math.cos(angle) * l }
}

/**
 * Bite lunge 0..1 for AttackKind 'bite' (and 'neckSweep'): 0 during the wind-up (head reared back, aim locked at
 * a.targetPos when the wind-up is 70% done), shoots to 1 in the first 35% of `active` (the head is AT targetPos,
 * damage happens when it arrives), stays 1 for the rest of `active` (jaws in the ground), then RECOVERING.
 */
export function biteLunge(a: { start: number; windup: number; active: number }, t: number): number {
  const r = t - a.start - a.windup
  if (r <= 0) return 0
  const k = r / (a.active * 0.35)
  return k >= 1 ? 1 : k * k
}

/**
 * TITAN STOMP body lift 0..1 (how far the chest is reared up): rises during the first HYDRA.stomp.liftPart of the
 * wind-up, hangs at 1 until the wind-up ends, then drops to 0 within HYDRA.stomp.slamAt of the active phase (the slam).
 */
export function stompLift(a: { start: number; windup: number }, t: number): number {
  const r = t - a.start
  if (r <= 0) return 0
  const up = a.windup * HYDRA.stomp.liftPart
  if (r < up) { const k = r / up; return k * k * (3 - 2 * k) }
  if (r < a.windup) return 1
  const d = (r - a.windup) / HYDRA.stomp.slamAt
  return d >= 1 ? 0 : 1 - d * d
}
/** Radius of the shockwave ring at session time t (-1 = no ring yet / it is over). Centre = a.targetPos. */
export function stompWaveRadius(a: { start: number; windup: number }, t: number): number {
  const r = t - a.start - a.windup - HYDRA.stomp.slamAt
  if (r < 0) return -1
  const rad = r * HYDRA.stomp.waveSpeed
  return rad > HYDRA.stomp.waveMax ? -1 : rad
}

/** CLAW foot lift 0..1: up during the first 60 % of the wind-up, held, then slams to 0 at windup + HYDRA.claw.slamAt. */
export function clawLift(a: { start: number; windup: number }, t: number): number {
  const r = t - a.start
  if (r <= 0) return 0
  const up = a.windup * 0.6
  if (r < up) return smooth(r / up)
  if (r < a.windup) return 1
  const d = (r - a.windup) / HYDRA.claw.slamAt
  return d >= 1 ? 0 : 1 - d * d
}

/**
 * Guard reach 0..1 for AttackKind 'guard': the head travels from where it was to a.targetPos during the wind-up
 * (fast start, soft arrival), stays there through 'active'. View and sim use the same curve.
 */
export function guardLunge(a: { start: number; windup: number }, t: number): number {
  const k = (t - a.start) / Math.max(0.01, a.windup)
  if (k <= 0) return 0
  if (k >= 1) return 1
  return 1 - (1 - k) * (1 - k)
}

/** Clamp a ground point into the walkable arena and push it out of the hydra's body (plus `pad` metres). `yaw` = body yaw, (ox, oz) = body walk offset. */
export function clampToArena(p: V3, pad = 1.5, yaw = 0, ox = 0, oz = 0): V3 {
  const m = ARENA.margin
  const w = { x: clamp(p.x, m, ARENA.size - m), y: p.y, z: clamp(p.z, m, ARENA.size - m) }
  const l = rotWorldToLocal(w, yaw, ox, oz)
  const dx = (l.x - HYDRA.body.x) / (HYDRA.bodyRadiusX + pad)
  const dz = (l.z - HYDRA.body.z) / (HYDRA.bodyRadiusZ + pad)
  const d = Math.hypot(dx, dz)
  if (d < 1) {
    // inside the body ellipse: push out, preferring the front when dead centre
    const ux = d < 1e-3 ? 0 : dx / d
    const uz = d < 1e-3 ? -1 : dz / d
    const out = rotLocalToWorld({ x: HYDRA.body.x + ux * (HYDRA.bodyRadiusX + pad), y: 0, z: HYDRA.body.z + uz * (HYDRA.bodyRadiusZ + pad) }, yaw, ox, oz)
    w.x = clamp(out.x, m, ARENA.size - m)
    w.z = clamp(out.z, m, ARENA.size - m)
  }
  return { x: w.x, y: ARENA.floorY, z: w.z }
}
/** Closest point on segment a-b to p, and the distance. */
export function closestOnSegment(p: V3, a: V3, b: V3): { point: V3; t: number; dist: number } {
  const ab = sub(b, a)
  const l2 = dot(ab, ab)
  const t = l2 < 1e-9 ? 0 : clamp(dot(sub(p, a), ab) / l2, 0, 1)
  const point = add(a, mul(ab, t))
  return { point, t, dist: dist(p, point) }
}

/**
 * Swept test: does a sphere of radius `r` moving from p0 to p1 touch the sphere (c, cr)?
 * Use it with the projectile's previous and current position so fast slashes cannot tunnel through a neck.
 */
export function sweptSphereHit(p0: V3, p1: V3, r: number, c: V3, cr: number): boolean {
  return closestOnSegment(c, p0, p1).dist <= r + cr
}

/** Deterministic PRNG (mulberry32) for attack patterns shared by every client. */
export function seeded(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
