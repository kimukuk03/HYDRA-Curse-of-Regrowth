// HYDRA - who gets hurt by an attack. Engine-free: the runtime (index.ts) asks this once per frame for the local
// player, and the node pacing bots (.tools/sim-test.ts) ask it for their simulated players, so the telegraph that
// is drawn, the damage and the balance numbers all come from the same code.
// Times are RELATIVE to record.start; `prev` is the previous frame's time (for "crossed this moment" hits).
import { HYDRA } from '../shared/config'
import { closestOnSegment, distXZ, lerp3, clamp, tailAngle, stompWaveRadius } from '../shared/neckMath'
import { worldToLocal, localToWorld, rageLevel } from '../shared/state'
import type { AttackRecord, V3 } from '../shared/types'
import { ATTACKS, HAZ, isDirectSeed, rageDamage } from '../sim/balance'
import { fireSweep, iceLine, bombs, shards, skyCircles, boltEnd } from './patterns'
import type { Frame } from './patterns'

export interface HazardQuery {
  a: AttackRecord
  f: Frame
  t: number
  prev: number
  /** The player: feet and chest (feet + ~1.1 m), WORLD. */
  feet: V3
  chest: V3
  /** Where the attack leaves the mouth right now (WORLD). */
  mouth: V3
  /** boltShot: the aim point this client locked (null while it is still tracking). */
  boltAim: V3 | null
  /** Body yaw now. Unused since Phase 27: the tail uses state.worldToLocal (yaw + walk offset of this moment). */
  yaw: number
  /**
   * TITAN STOMP bookkeeping of ONE player (ground level seen, "this stomp already hit me"). The runtime passes
   * nothing: the module keeps the local player's. Bots pass one per simulated player.
   */
  memo?: StompMemo
}
/** Per stomp record id: the lowest feet height this player had since the record appeared, and whether the ring is done with them. */
export type StompMemo = Record<number, { ground: number; done: boolean; /** false once the leading edge has reached / passed this player (undefined = not yet). */ ahead?: boolean }>
const localMemo: StompMemo = {}
export interface Hit {
  dmg: number
  from: V3
}

// ---------------------------------------------------------------------------
// Phase 31 INTERCEPT. A lob (patterns.bombs / shards index) that a slash cut out of the air never lands: no damage,
// no explosion, no marker. The truth is AttackRecord.cut (host). `localCut` is this client's head start: the local
// player's own cut (state.projectiles.cutLocal) and every 'projectileCut' event are noted here at once, so nothing
// waits for the next snapshot. The node bots never write it (they only see a.cut).
// ---------------------------------------------------------------------------
const localCut: Record<number, number> = {}
export function markCut(attackId: number, idx: number) {
  if (idx >= 0 && idx < 31) localCut[attackId] = (localCut[attackId] ?? 0) | (1 << idx)
}
export function clearLocalCuts() {
  for (const k in localCut) delete localCut[k]
}
/** Bit mask of the lobs of this attack that are cut (host record + what this client already knows). */
export const cutMask = (a: AttackRecord): number => (a.cut ?? 0) | (localCut[a.id] ?? 0)
export const isCut = (a: AttackRecord, idx: number): boolean => ((cutMask(a) >> idx) & 1) === 1

/**
 * TITAN STOMP fairness switch (Phase 31). true = a player the ring's LEADING EDGE passed under while their feet were
 * jumpClear above their ground has jumped the ring: it is done with them, also when they come down inside the dust
 * band behind the edge (jumping a little early, or jumping while running away from it, used to be a hit although the
 * bright edge had visibly gone under the avatar). false = the Phase 30 rule: in the air for the whole band.
 * A player standing on the floor is hit by the band exactly as before, either way.
 */
export const STOMP_RULE = { edgeClears: true }

const crossed = (q: HazardQuery, at: number) => q.prev < at && q.t >= at
const inCircle = (q: HazardQuery, p: V3, r: number, maxY: number) => q.feet.y < maxY && distXZ(q.feet, p) < r

/** Burning strip left by the fire breath: discs along the sweep, each alive for `burnLinger` after the flame passed. */
export function fireStrip(a: AttackRecord, f: Frame): { pos: V3; from: number; to: number; radius: number }[] {
  const sw = fireSweep(a, f)
  const h = HAZ.fireBreath
  const N = 7
  const out: { pos: V3; from: number; to: number; radius: number }[] = []
  for (let i = 0; i < N; i++) {
    const u = (i + 0.5) / N
    const pass = sw.t0 + (sw.t1 - sw.t0) * u
    out.push({ pos: lerp3(sw.p0, sw.p1, u), from: pass + 0.2, to: pass + h.burnLinger, radius: sw.radius * h.burnRadius })
  }
  return out
}

/** Bolt: where the line points while it still tracks its target (it leads the target's velocity until the lock). */
export function boltTrackAim(a: AttackRecord, t: number, chest: V3, vel: V3 | null): V3 {
  if (!vel) return { ...chest }
  const k = Math.max(0, a.windup - t) * HAZ.boltShot.lead
  let dx = vel.x * k
  let dz = vel.z * k
  const d = Math.hypot(dx, dz)
  if (d > 9) {
    dx *= 9 / d
    dz *= 9 / d
  }
  return { x: chest.x + dx, y: chest.y, z: chest.z + dz }
}
export const boltLockAt = (a: AttackRecord) => a.windup * HAZ.boltShot.lockAt
export const biteArrive = (a: AttackRecord) => a.windup + a.active * 0.35

/** Tail: current and previous sweep angle (body-local) while the sweep is active, else null. */
export function tailSpan(a: AttackRecord, t: number, prev: number): { a0: number; a1: number } | null {
  if (t < a.windup || prev > a.windup + a.active) return null
  return { a0: tailAngle(a, a.start + clamp(prev, a.windup, a.windup + a.active)), a1: tailAngle(a, a.start + clamp(t, a.windup, a.windup + a.active)) }
}

/** Does this attack hurt the player this frame? (The caller applies kit.hurtLocal / its own invulnerability.) */
export function hazardHit(q: HazardQuery): Hit | null {
  const { a, f, t } = q
  // Phase 27: players broke this wind-up. An interrupt is only possible before the strike, so nothing has left
  // the mouth yet: the whole record is harmless from here on (no late damage).
  if (a.interruptedAt > 0) return null
  // Phase 29: an ELEMENTAL GUARD is not an attack: no hazard, no damage, ever
  if (a.kind === 'guard') return null
  // Phase 31c: the hydra rages as its bloodlines are sealed (visible escalation, see balance.RAGE)
  const rage = rageLevel()
  const dmg = rageDamage(ATTACKS[a.kind].damage, rage)
  switch (a.kind) {
    case 'fireBreath': {
      const h = HAZ.fireBreath
      const sw = fireSweep(a, f)
      if (t >= sw.t0 && t < sw.t1) {
        const g = lerp3(sw.p0, sw.p1, clamp((t - sw.t0) / (sw.t1 - sw.t0), 0, 1))
        if (inCircle(q, g, sw.radius, h.maxY) || closestOnSegment(q.chest, q.mouth, g).dist < h.streamRadius) return { dmg, from: g }
      }
      if (t >= sw.t0) for (const s of fireStrip(a, f)) if (t >= s.from && t < s.to && inCircle(q, s.pos, s.radius, 0.8)) return { dmg: rageDamage(h.burnDamage, rage), from: s.pos }
      return null
    }
    case 'iceBreath': {
      const h = HAZ.iceBreath
      const il = iceLine(a, f)
      if (t >= il.t0 && t < il.t1) {
        const front = lerp3(il.near, il.far, clamp((t - il.t0) / (il.t1 - il.t0), 0, 1))
        if (closestOnSegment(q.chest, q.mouth, front).dist < h.streamRadius || inCircle(q, front, il.patchRadius * 0.8, 2.5)) return { dmg, from: front }
      }
      for (const p of il.patches) if (t >= p.appear + 0.25 && t < il.end - 0.25 && inCircle(q, p.pos, il.patchRadius, h.patchMaxY)) return { dmg: rageDamage(h.patchDamage, rage), from: p.pos }
      return null
    }
    case 'fireBomb': {
      // a bomb / shard that was cut out of the air (Phase 31) never lands
      const cut = cutMask(a)
      const list = bombs(a, f)
      for (let i = 0; i < list.length; i++) {
        const b = list[i]
        if (((cut >> i) & 1) === 0 && crossed(q, b.land) && inCircle(q, b.pos, b.radius, HAZ.fireBomb.maxY)) return { dmg, from: b.pos }
      }
      return null
    }
    case 'iceShard': {
      const cut = cutMask(a)
      const list = shards(a, f)
      for (let i = 0; i < list.length; i++) {
        const s = list[i]
        if (((cut >> i) & 1) === 0 && crossed(q, s.land) && inCircle(q, s.pos, s.radius, HAZ.iceShard.maxY)) return { dmg, from: s.pos }
      }
      return null
    }
    case 'skyStrike':
      for (const s of skyCircles(a, f)) if (crossed(q, s.land) && inCircle(q, s.pos, s.radius, 8)) return { dmg, from: { x: s.pos.x, y: 6, z: s.pos.z } }
      return null
    case 'boltShot': {
      if (!crossed(q, a.windup)) return null
      const aim = q.boltAim ?? { x: a.targetPos.x, y: 1.1, z: a.targetPos.z }
      return closestOnSegment(q.chest, q.mouth, boltEnd(q.mouth, aim)).dist < HAZ.boltShot.radius ? { dmg, from: q.mouth } : null
    }
    case 'bite':
    case 'neckSweep':
      // the jaws arrive at the locked point; everything before is the tell
      return crossed(q, biteArrive(a)) && inCircle(q, a.targetPos, HAZ.bite.radius * f.rs, HAZ.bite.maxY) ? { dmg, from: q.mouth } : null
    case 'claw':
      // Phase 33: the front foot lands on the locked point
      return crossed(q, a.windup + HYDRA.claw.slamAt) && inCircle(q, a.targetPos, HYDRA.claw.radius, 2.4) ? { dmg, from: { x: a.targetPos.x, y: 1, z: a.targetPos.z } } : null
    case 'stomp': {
      // The ring (leading edge = neckMath.stompWaveRadius, the same number the visuals draw; the band behind it is
      // HYDRA.stomp.waveWidth thick) hurts a player it covers whose feet are less than jumpClear above THEIR ground.
      // "Their ground" = the lowest feet height seen since the record appeared (the whole wind-up), so the test does
      // not depend on what height the engine reports for a standing avatar or on the floor they stand on.
      // Once per stomp and player (memo), whatever the caller's invulnerability does; swept, so a slow frame cannot
      // let the ring tunnel; a player the band has completely passed is never hit.
      // Phase 31 (STOMP_RULE.edgeClears): a player who is in the air in the frame the LEADING EDGE reaches them has
      // jumped the ring and is done with it, wherever they come down.
      const memo = q.memo ?? localMemo
      let m = memo[a.id]
      if (!m) {
        for (const k in memo) if (Number(k) < a.id - 8) delete memo[k]
        m = memo[a.id] = { ground: q.feet.y, done: false }
      }
      if (q.feet.y < m.ground) m.ground = q.feet.y
      if (m.done) return null
      const S = HYDRA.stomp
      const rPrev = stompWaveRadius(a, a.start + q.prev)
      let rNow = stompWaveRadius(a, a.start + t)
      if (rNow < 0) {
        if (rPrev < 0) return null // not slammed yet, or over
        rNow = S.waveMax // the last piece of the way
      }
      const d = distXZ(q.feet, a.targetPos)
      const lo = rPrev < 0 ? -1 : Math.min(rPrev, rNow - S.waveWidth)
      if (d > rNow) {
        m.ahead = true // the edge has not reached them yet
        return null
      }
      const wasAhead = m.ahead !== false
      m.ahead = false
      if (d <= lo) return null
      if (q.feet.y - m.ground >= S.jumpClear) {
        // in the air. The edge went under them in THIS frame: they jumped the ring (STOMP_RULE). Otherwise keep
        // watching until the band has passed.
        if (STOMP_RULE.edgeClears && wasAhead) m.done = true
        return null
      }
      m.done = true
      return { dmg, from: { x: a.targetPos.x, y: 0.3, z: a.targetPos.z } }
    }
    case 'tailSweep': {
      const span = tailSpan(a, t, q.prev)
      if (!span) return null
      const h = HAZ.tailSweep
      if (q.feet.y >= h.maxY) return null // jumped over it
      const l = worldToLocal(q.feet)
      const dx = l.x - HYDRA.tail.base.x
      const dz = l.z - HYDRA.tail.base.z
      const r = Math.hypot(dx, dz)
      if (r < h.inner || r > HYDRA.tail.length + h.pad) return null
      const ang = Math.atan2(dx, dz)
      const w = (HYDRA.tail.radius + 0.3) / Math.max(r, 1.5) // angular half-width of the tail at this distance
      if (ang < Math.min(span.a0, span.a1) - w || ang > Math.max(span.a0, span.a1) + w) return null
      return { dmg, from: localToWorld(HYDRA.tail.base) }
    }
  }
  return null
}

/**
 * Seconds until the stomp ring's leading edge reaches a player at `feet` (t = seconds since record.start). Negative =
 * it has passed; null = not a stomp / broken / it never gets that far.
 */
export function stompEta(a: AttackRecord, t: number, feet: V3): number | null {
  if (a.kind !== 'stomp' || a.interruptedAt > 0) return null
  const d = distXZ(feet, a.targetPos)
  if (d > HYDRA.stomp.waveMax) return null
  return a.windup + HYDRA.stomp.slamAt + d / HYDRA.stomp.waveSpeed - t
}

/** Direct attacks follow / were aimed at their target; area attacks only deny ground. */
export const isDirect = (a: AttackRecord) => isDirectSeed(a.seed)
