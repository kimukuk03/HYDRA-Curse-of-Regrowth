// HYDRA - attack hazard geometry. Engine-free and deterministic: everything follows from the AttackRecord
// (targetPos, seed, times) and the fixed body centre, so every client computes the same pattern at any body yaw.
// Times returned here are RELATIVE to record.start.
import { ARENA, HYDRA } from '../shared/config'
import { seeded } from '../shared/neckMath'
import type { AttackRecord, HeadRecord, V3 } from '../shared/types'
import { HAZ, seedHeading, seedSweepSign } from '../sim/balance'

/**
 * Hazard points are clamped to the arena square only. NOT pushed out of the body: the body turns while an attack
 * runs, and a pattern must not move under the players' feet (nobody can stand inside the body anyway).
 */
function clampToArena(p: V3, _pad = 0): V3 {
  const m = ARENA.margin
  return { x: Math.max(m, Math.min(ARENA.size - m, p.x)), y: 0, z: Math.max(m, Math.min(ARENA.size - m, p.z)) }
}

export interface Frame {
  /** Horizontal unit vector from the hydra's body centre towards the target, and its perpendicular (WORLD; the body
   *  centre never moves, so the frame is the same at any body yaw). */
  fwd: V3
  side: V3
  /** Radius factor of the attacking head (children make slightly smaller hazards). */
  rs: number
  original: boolean
}

export function frameOf(a: AttackRecord, head: HeadRecord | undefined): Frame {
  const ox = HYDRA.body.x
  const oz = HYDRA.body.z
  let fx = a.targetPos.x - ox
  let fz = a.targetPos.z - oz
  const l = Math.hypot(fx, fz)
  if (l < 0.5) {
    fx = 0
    fz = -1
  } else {
    fx /= l
    fz /= l
  }
  return { fwd: { x: fx, y: 0, z: fz }, side: { x: -fz, y: 0, z: fx }, rs: Math.sqrt(head ? head.scale : 1), original: !head || head.generation === 0 }
}

/** Phase 29: false for records that are not attacks ('guard': targetPos is a point in the AIR, there is no ground pattern). */
export const hasHazard = (a: AttackRecord) => a.kind !== 'guard'

const at = (p: V3, f: V3, a: number, s: V3, b: number): V3 => ({ x: p.x + f.x * a + s.x * b, y: 0, z: p.z + f.z * a + s.z * b })

// ---- fire breath: a flame point sweeps sideways through the target ----------------------------------------
export interface FireSweep {
  p0: V3
  p1: V3
  radius: number
  /** Relative time window of the sweep. */
  t0: number
  t1: number
}
export function fireSweep(a: AttackRecord, f: Frame): FireSweep {
  const sign = seedSweepSign(a.seed) // the flame point travels towards +sign * side
  const half = HAZ.fireBreath.halfSweep * f.rs
  return {
    p0: at(a.targetPos, f.fwd, 0, f.side, -half * sign),
    p1: at(a.targetPos, f.fwd, 0, f.side, half * sign),
    radius: HAZ.fireBreath.radius * f.rs,
    t0: a.windup,
    t1: a.windup + a.active * HAZ.fireBreath.sweepEnd
  }
}

// ---- ice breath: a frost line growing away from the hydra, leaving patches ---------------------------------
export interface IceLine {
  near: V3
  far: V3
  /** Breath front moves near -> far during [t0, t1]. */
  t0: number
  t1: number
  patches: { pos: V3; appear: number }[]
  patchRadius: number
  /** Patches vanish at this time. */
  end: number
}
export function iceLine(a: AttackRecord, f: Frame): IceLine {
  const h = HAZ.iceBreath
  const near = at(a.targetPos, f.fwd, -h.near, f.side, 0)
  const far = clampToArena(at(a.targetPos, f.fwd, h.far, f.side, 0), 0.5)
  const t0 = a.windup
  const t1 = a.windup + a.active * h.breathPart
  const patches: { pos: V3; appear: number }[] = []
  for (let k = 0; k < h.patches; k++) {
    const u = k / (h.patches - 1)
    patches.push({ pos: { x: near.x + (far.x - near.x) * u, y: 0, z: near.z + (far.z - near.z) * u }, appear: t0 + (t1 - t0) * u })
  }
  return { near, far, t0, t1, patches, patchRadius: h.patchRadius * f.rs, end: a.windup + a.active }
}

// ---- fire bomb(s): lobbed, explode on landing --------------------------------------------------------------
export interface Lob {
  pos: V3
  /** Marker appears / projectile leaves the mouth / lands. */
  show: number
  launch: number
  land: number
  radius: number
}
export function bombs(a: AttackRecord, f: Frame): Lob[] {
  const h = HAZ.fireBomb
  const radius = h.radius * f.rs
  const out: Lob[] = [{ pos: { x: a.targetPos.x, y: 0, z: a.targetPos.z }, show: 0, launch: a.windup, land: a.windup + h.flight, radius }]
  if (f.original) {
    const rng = seeded(a.seed ^ 0x51ed)
    const hd = seedHeading(a.seed)
    // moving target: the second bomb lands back along its path (turning round is not free, sideways is);
    // standing target: anywhere around
    const ang = hd ? Math.atan2(-hd.z, -hd.x) + (rng() - 0.5) * 0.7 : rng() * Math.PI * 2
    const r = h.secondOffsetMin + rng() * (h.secondOffsetMax - h.secondOffsetMin)
    const pos = clampToArena({ x: a.targetPos.x + Math.cos(ang) * r, y: 0, z: a.targetPos.z + Math.sin(ang) * r }, 0.5)
    out.push({ pos, show: a.windup * 0.5, launch: a.windup + h.secondDelay, land: a.windup + h.secondDelay + h.flight, radius })
  }
  return out
}

// ---- ice shards: a fan of fast shards -----------------------------------------------------------------------
export function shards(a: AttackRecord, f: Frame): Lob[] {
  const h = HAZ.iceShard
  const rng = seeded(a.seed ^ 0x1ce)
  const sign = seedSweepSign(a.seed) // the fan closes towards +sign * side
  const out: Lob[] = []
  const mid = (h.count - 1) / 2
  for (let i = 0; i < h.count; i++) {
    const lateral = (i - mid) * h.spacing * f.rs * sign
    const along = (rng() * 2 - 1) * h.jitter
    const pos = clampToArena(at(a.targetPos, f.fwd, along, f.side, lateral), 0.5)
    const launch = a.windup + i * h.interval
    out.push({ pos, show: a.windup * (0.12 + 0.13 * i), launch, land: launch + h.flight, radius: h.radius * f.rs })
  }
  return out
}

// ---- sky strike: marked circles, struck one after another ---------------------------------------------------
export function skyCircles(a: AttackRecord, f: Frame): Lob[] {
  const h = HAZ.skyStrike
  const rng = seeded(a.seed ^ 0x5c7)
  const out: Lob[] = []
  const hd = seedHeading(a.seed)
  for (let i = 0; i < h.count; i++) {
    let pos: V3 = { x: a.targetPos.x, y: 0, z: a.targetPos.z }
    if (i > 0 && hd) {
      // moving target: the strikes run back along its path, one after another (keep running = the first one,
      // stop = a later one: the answer is to step off the line)
      const j = (rng() * 2 - 1) * 0.9
      pos = clampToArena({ x: pos.x - hd.x * i * h.lineStep - hd.z * j, y: 0, z: pos.z - hd.z * i * h.lineStep + hd.x * j }, 0.5)
    } else if (i > 0) {
      // spread the others around the centre in roughly even sectors so they do not stack
      const ang = ((i - 1) / (h.count - 1)) * Math.PI * 2 + rng() * 1.1
      const r = h.spreadMin + rng() * (h.spreadMax - h.spreadMin)
      pos = clampToArena({ x: pos.x + Math.cos(ang) * r, y: 0, z: pos.z + Math.sin(ang) * r }, 0.5)
    }
    const land = a.windup + i * h.interval
    out.push({ pos, show: a.windup * 0.1 * i, launch: land, land, radius: h.radius * f.rs })
  }
  return out
}

// ---- bolt: straight line from the mouth through the aim point ----------------------------------------------
/** End point of the bolt: past the aim point, clipped at the floor. */
export function boltEnd(mouth: V3, aim: V3): V3 {
  let dx = aim.x - mouth.x
  let dy = aim.y - mouth.y
  let dz = aim.z - mouth.z
  const l = Math.hypot(dx, dy, dz)
  if (l < 0.01) return { ...aim }
  dx /= l
  dy /= l
  dz /= l
  let reach = l + HAZ.boltShot.overshoot
  if (dy < -0.01) reach = Math.min(reach, (mouth.y - 0.05) / -dy)
  return { x: mouth.x + dx * reach, y: mouth.y + dy * reach, z: mouth.z + dz * reach }
}
