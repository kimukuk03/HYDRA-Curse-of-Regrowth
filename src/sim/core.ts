// HYDRA - host-only rules engine. Engine-free (runs in node): imports only the shared contract + balance.
//
// Everything essential lives in `world` (absolute session times), so any client can continue as host from the
// last snapshot. Module variables below are only dedupe / attribution caches; losing them on a hand-over is fine.
import { HYDRA, RULES, ARENA, NECK, canSeal, SEALED_BY, ELEMENTS, ELEMENT_BIT, HEART_ALL } from '../shared/config'
import { bombs, shards, frameOf } from '../attacks/patterns'
import { world, freshSession, freshBody, emitEvent, pose, isActive, isPendingStump, exposureOf, bodyYaw, bodyPos, localToWorld, worldToLocal, bodyFacing, bearingOf, clampToArenaNow, headCeiling, rageLevel, lateStage } from '../shared/state'
import { closestOnSegment, restPoint, lengthForGeneration, scaleForGeneration, speedForGeneration, childGeometry, childLength, segCountForGeneration, segRange, segIndexAt, clampRoam, norm, dist, distXZ, seeded, yawToFace, angleDiff, clamp } from '../shared/neckMath'
import type { AttackKind, AttackRecord, BladeElement, DangerLevel, DefeatReason, Element, HeadRecord, HeadState, Intent, PlayerAim, PlayerRecord, Specialty, V3 } from '../shared/types'
import { BAL, BODY, ATTACKS, GUARD, STOMP, SIDE, MOUTH_KIND, AGGRO, TWIN, RAGE, CLOSE, BREATH_MIN, TEMPO, LATE, KIND_OF, SEED_FIXED_MASK, isDirectSeed, packHeading, impactDelay } from './balance'

// ---------------------------------------------------------------------------
// Non-essential caches
// ---------------------------------------------------------------------------
let seenEids: Record<string, 1> = {}
let seenEidCount = 0
let lastHitAt: Record<string, number> = {}
/** (player | slashId | head) already applied: one slash damages one head once, whatever the eid says. */
let seenSlash: Record<string, 1> = {}
let seenSlashCount = 0
/** Segment a head's burn is eating (the one the fire slash hit). Lost on a hand-over: falls back to focusSeg. */
let burnSeg: Record<number, number> = {}
/** Session time since which every living player is far from the body (-1 = somebody is near). */
let farSince = -1

/** What the host remembers about a player's movement (from the ~4 Hz presence). Rebuilt after a hand-over. */
interface Track {
  x: number
  z: number
  t: number
  vx: number
  vz: number
  /** Turn rate of the velocity (rad/s about +Y, same sense as atan2(vx, vz)): a circling player is led along the arc. */
  turn: number
  /** Session time since which the player stands still (-1 = moving). */
  stillSince: number
  /** Session time since which the player is behind the hydra (-1 = not behind). */
  behindSince: number
}
let tracks: Record<string, Track> = {}
/** How each running direct attack was aimed (so the second one on a player covers the other option). */
let aimModes: Record<number, 'feet' | 'lead' | 'cut'> = {}
/** Session time since which the threat is outside the facing deadzone (-1 = in front). */
let offSince = -1
let tailReadyAt = 0
/** A turn is waiting for a bite to finish its lunge: no new bites meanwhile. */
let turnPending = false
let comboUntil = 0
let comboTarget = ''
// ---- Phase 29 ELEMENTAL GUARD (all of it is lost on a host hand-over: see the note above noteAim) ----
/** Per player: is a wind-up running, and has the hydra already decided about THIS wind-up (one roll per wind-up). */
let aimTracks: Record<string, { winding: boolean; decided: boolean; eta: number; at: number }> = {}
/** Guards that were decided and wait for the reaction delay. */
let pendingGuards: { at: number; g: number; x: number; by: string; p: V3 }[] = []
/** Session times of the guard decisions of the last minute (hard cap) and per-head "no guard before". */
let guardTimes: number[] = []
let guardReadyAt: Record<number, number> = {}
let guardRolls = 0
/** Phase 30 TITAN STOMP: session time from which the next stomp is due (-1 = not planned yet; lost on a hand-over, re-planned). */
let stompReadyAt = -1
/** Phase 33 (host-private): claw cooldown, since when each player hugs the body, last rage level seen (-1 = none yet), end of the rage roar. */
let clawReadyAt = 0
let closeSince: Record<string, number> = {}
let rageSeen = -1
let rageHoldUntil = -1
let lastStand = false
/** Phase 31 HEART RITE: per player the last 'heartResisted' (rate limit), per element since when no loose orb of it exists (-1 = one exists). */
let lastResistAt: Record<string, number> = {}
let riteGoneSince: Record<string, number> = {}
/** Phase 31 AWAKENING: true while applyHit runs the damage of an awakened slash (damageSeg stamps the event). */
let awakenedNow = false
/**
 * Phase 31 FLUID AGGRO (host-private; all of it is lost on a host hand-over):
 * - `threat`: per player, decaying damage + spikes. A new host starts everybody at 0: until somebody hurts the hydra
 *   again (a few seconds) the heads choose by reach / closeness / what they already watch (HeadRecord.targetId is
 *   synced and survives), and the body keeps facing whoever it faced.
 * - `watch`: per head, when it next reconsiders who it watches and since when it watches them. Lost = every head
 *   may reconsider once right after the hand-over (staggered again from then on).
 * - `mainId`: the player the body turns to. Lost = chosen again from the threat (the stick bonus is gone once).
 */
let threat: Record<string, { v: number; t: number }> = {}
let watch: Record<number, { next: number; since: number }> = {}
let mainId = ''
/**
 * Phase 31b PERFORMANCE HOLD (host-private; a new host starts measuring afresh): exponential average of the dt that
 * tick() receives, time constant PERF_TAU seconds (one 0.25 s hitch moves it by ~8%, it does not trip the hold).
 * -1 = no sample yet. From RULES.perfHoldFrom living heads on a split waits while this is above RULES.perfHoldDt: a
 * weaker HOST machine simply stops growing earlier.
 */
let dtAvg = -1
const PERF_TAU = 3
/** S5 TWIN BITE: no twin bite before this session time (lost on a hand-over: one may come early once). */
let twinReadyAt = 0
/** Diagnostics for .tools/sim-test.ts: why a wind-up did NOT lead to a guard (counted per presence message that got that far). */
export const guardWhy: Record<string, number> = {}
const why = (k: string) => {
  guardWhy[k] = (guardWhy[k] ?? 0) + 1
}

function resetCaches() {
  threat = {}
  watch = {}
  mainId = ''
  dtAvg = -1
  twinReadyAt = 0
  stompReadyAt = -1
  clawReadyAt = 0
  closeSince = {}
  rageSeen = -1
  rageHoldUntil = -1
  lastStand = false
  lastResistAt = {}
  riteGoneSince = {}
  awakenedNow = false
  aimTracks = {}
  pendingGuards = []
  guardTimes = []
  guardReadyAt = {}
  guardRolls = 0
  seenEids = {}
  seenEidCount = 0
  lastHitAt = {}
  seenSlash = {}
  seenSlashCount = 0
  burnSeg = {}
  farSince = -1
  tracks = {}
  aimModes = {}
  offSince = -1
  tailReadyAt = 0
  turnPending = false
  comboUntil = 0
  comboTarget = ''
}
/** Phase 31: a player's threat right now (points of recent damage + spikes, half-life AGGRO.halfLife). */
function threatOf(id: string, t: number): number {
  const th = threat[id]
  if (!th) return 0
  const dt = t - th.t
  return dt <= 0 ? th.v : th.v * Math.pow(0.5, dt / AGGRO.halfLife)
}
function addThreat(id: string, amount: number) {
  if (!id || !(amount > 0)) return
  const t = T()
  threat[id] = { v: threatOf(id, t) + amount, t }
}
function trackOf(id: string): Track {
  let tr = tracks[id]
  if (!tr) {
    const p = world.players[id]
    tr = tracks[id] = { x: p ? p.pos.x : 0, z: p ? p.pos.z : 0, t: T(), vx: 0, vz: 0, turn: 0, stillSince: T(), behindSince: -1 }
  }
  return tr
}
/** true = this eid was already processed. */
function dup(eid: string): boolean {
  if (!eid) return false
  if (seenEids[eid]) return true
  if (seenEidCount > 4000) {
    seenEids = {}
    seenEidCount = 0
  }
  seenEids[eid] = 1
  seenEidCount++
  return false
}

const S = () => world.session
const T = () => world.session.time
const ZERO = (): V3 => ({ x: 0, y: 0, z: 0 })
const band = (heads: number) => (heads <= 3 ? 0 : heads <= 6 ? 1 : heads <= 9 ? 2 : 3)
function hash01(a: number, b: number): number {
  return seeded((Math.imul(a | 0, 73856093) ^ Math.imul(b | 0, 19349663)) >>> 0)()
}
/**
 * Head ids in ascending order. Phase 31b: cached (a battle may have ~100 head records and this is asked several
 * times per tick). Records are only ever ADDED inside a session (makeHead drops the cache); a new session or a
 * hand-over replaces world.heads itself, which the identity check sees. Callers must not change the array.
 */
let idsCache: number[] = []
let idsCacheOf: unknown = null
let idsCacheN = -1
function sortedHeadIds(): number[] {
  if (idsCacheOf !== world.heads || idsCacheN !== S().nextHeadId) {
    idsCache = Object.keys(world.heads)
      .map(Number)
      .sort((a, b) => a - b)
    idsCacheOf = world.heads
    idsCacheN = S().nextHeadId
  }
  return idsCache
}
function countActive(): number {
  let n = 0
  for (const k in world.heads) if (isActive(world.heads[k])) n++
  return n
}

// ---------------------------------------------------------------------------
// Heads
// ---------------------------------------------------------------------------
/** Durability of the `n` segments of a head of generation `gen` (index 0 = lowest), scaled for the player count. */
function segMaxFor(gen: number, n: number): number[] {
  const row = BAL.segByGen[Math.min(gen, BAL.segByGen.length - 1)]
  const out: number[] = []
  for (let i = 0; i < n; i++) {
    const k = n <= 1 ? 0 : Math.round((i * (row.length - 1)) / (n - 1))
    out.push(Math.max(1, Math.round(row[k] * S().hpScale)))
  }
  return out
}
const r1 = (x: number) => Math.round(x * 10) / 10
/** Legacy hp: health of the most damaged segment, on the scale of maxHp. */
function syncHp(h: HeadRecord) {
  let f = 1
  for (let i = 0; i < h.segCount; i++) f = Math.min(f, h.segHp[i] / h.segMax[i])
  h.hp = r1(Math.max(0, f) * h.maxHp)
}
/** The most damaged segment (ties: the higher one, it is the thinner). */
function weakestSeg(h: HeadRecord): number {
  let best = h.segCount - 1
  let bf = 2
  for (let i = h.segCount - 1; i >= 0; i--) {
    const f = h.segHp[i] / h.segMax[i]
    if (f < bf - 1e-9) {
      bf = f
      best = i
    }
  }
  return best
}
/** Fix where the neck is cut. */
function setCut(h: HeadRecord, seg: number) {
  const i = clamp(Math.floor(seg), 0, h.segCount - 1)
  h.cutSeg = i
  h.cutT = Math.round(segRange(h.segCount, i).mid * 10000) / 10000
  h.stump = restPoint(h, h.cutT)
}
const defaultCutSeg = (h: HeadRecord) => segIndexAt(h.segCount, NECK.cutT)

function makeHead(id: number, parentId: number, lineageId: number, element: Element, gen: number, root: V3, dir: V3, length: number, specialty: Specialty, state: HeadState): HeadRecord {
  const segCount = segCountForGeneration(gen)
  const segMax = segMaxFor(gen, segCount)
  const h: HeadRecord = {
    id,
    parentId,
    lineageId,
    element,
    generation: gen,
    state,
    stateSince: T(),
    hp: segMax[0],
    maxHp: segMax[0],
    specialty,
    root: { ...root },
    dir: norm(dir),
    length,
    scale: scaleForGeneration(gen),
    speed: speedForGeneration(gen),
    segCount,
    segHp: segMax.slice(),
    segMax,
    cutSeg: -1,
    cutT: 0,
    stump: ZERO(),
    focusSeg: -1,
    focusCount: 0,
    focusUntil: 0,
    poise: 0,
    noInterruptUntil: 0,
    forced: false,
    regenStart: 0,
    regenEnd: 0,
    dropPos: ZERO(),
    essenceId: 0,
    severedBy: '',
    sealedBy: '',
    slowUntil: 0,
    burnUntil: 0,
    staggerUntil: 0,
    attackId: 0,
    targetId: '',
    nextAttackAt: 0,
    burnBy: ''
  }
  world.heads[id] = h
  idsCacheOf = null
  return h
}

function createOriginals() {
  for (const id of [1, 2, 3]) {
    const r = HYDRA.roots[id]
    const h = makeHead(id, 0, id, r.element, 0, r.root, r.dir, lengthForGeneration(0), 'both', 'ALIVE')
    h.nextAttackAt = BAL.firstAttackAt[(id + S().id) % 3]
  }
  S().nextHeadId = 4
}

/** Cooldown until this head's next attack (deterministic per head and moment). */
function cooldownOf(h: HeadRecord): number {
  const r = hash01(h.id * 31 + S().id, Math.floor(T() * 1000))
  // Phase 31c: the fewer bloodlines are left, the faster each remaining head comes back (balance.RAGE)
  // Phase 34: its own short rest by element; a crowd shares the ceiling, so its members rest a little longer
  const [min, range] = TEMPO.rest[h.element]
  return ((min + range * r) / Math.sqrt(h.speed)) * rageOf(RAGE.cooldown) * lateOf(LATE.rest) * Math.max(1, S().activeHeads / TEMPO.restFrom)
}
const lateOf = (table: number[]): number => table[LATE.enabled ? lateStage() : 0]
/** Phase 31c: this battle's RAGE factor from one of the balance.RAGE tables (1 / 0 when it is switched off). */
function rageOf(table: number[]): number {
  return RAGE.enabled ? table[Math.min(3, Math.max(0, rageLevel()))] ?? table[0] : table[0]
}

// ---------------------------------------------------------------------------
// Session
// ---------------------------------------------------------------------------
function joinedCount(): number {
  let n = 0
  for (const k in world.players) if (world.players[k].joined) n++
  return n
}
function recountPlayers() {
  const s = S()
  s.playerCount = Math.max(1, Math.min(RULES.maxPlayersBalanced, joinedCount()))
  s.hpScale = RULES.hpScaleByPlayers[s.playerCount] ?? 1
}

function newSession(phase: 'LOBBY' | 'FIGHT') {
  // give every essence back (the orbs themselves vanish with the old session)
  for (const k in world.players) {
    const p = world.players[k]
    if (p.essenceId) emitEvent({ type: 'essenceReturned', essenceId: p.essenceId, from: p.id, reason: 'restart' })
  }
  const fromLobby = S().phase === 'LOBBY'
  world.session = freshSession(S().id + 1)
  world.session.phase = phase
  world.body = freshBody()
  world.heads = {}
  world.attacks = {}
  world.essences = {}
  for (const k in world.players) {
    const p = world.players[k]
    p.essenceId = 0
    p.element = 'none'
    p.awaken = 'none'
    p.alive = true
    p.hp = RULES.playerMaxHp
    p.lastSeen = 0
  }
  resetCaches()
  recountPlayers()
  createOriginals()
  updateCounts(false)
  if (phase === 'FIGHT') emitEvent({ type: 'sessionStart', sessionId: world.session.id, intro: fromLobby })
}

/** Start-screen state: three living, passive heads. Called once at init (and when everybody left a fight). */
export function resetToLobby() {
  newSession('LOBBY')
}

function endAttacks() {
  world.attacks = {}
  for (const k in world.heads) {
    const h = world.heads[k]
    h.attackId = 0
    if (h.state === 'ATTACKING' || h.state === 'RECOVERING') setState(h, 'ALIVE')
  }
}

function defeat(reason: DefeatReason) {
  const s = S()
  if (s.phase !== 'FIGHT' && s.phase !== 'HEART') return
  s.phase = 'DEFEAT'
  s.defeatReason = reason
  s.endTime = s.time
  endAttacks()
  emitEvent({ type: 'defeat', reason, time: s.time })
}

function setState(h: HeadRecord, st: HeadState) {
  h.state = st
  h.stateSince = T()
}

function updateCounts(emit = true) {
  const s = S()
  let active = 0
  let projected = 0
  for (const k in world.heads) {
    const h = world.heads[k]
    if (isActive(h)) {
      active++
      projected++
    } else if (isPendingStump(h)) projected += 2
  }
  const danger: DangerLevel = projected >= RULES.imminentAt ? 2 : projected >= RULES.dangerAt ? 1 : 0
  const changed = danger !== s.danger
  s.activeHeads = active
  s.projectedHeads = projected
  s.danger = danger
  // Phase 31b: the most living heads this battle ever had; each RULES.milestones threshold is announced once per
  // battle (derived from the synced peak, so a hand-over neither repeats nor loses one). Never a defeat.
  const peak0 = s.peakHeads ?? 0
  if (active > peak0) {
    s.peakHeads = active
    if (emit && (s.phase === 'FIGHT' || s.phase === 'HEART')) for (const m of RULES.milestones) if (peak0 < m && active >= m) emitEvent({ type: 'headMilestone', count: m, heads: active })
  }
  if (changed && emit && (s.phase === 'FIGHT' || s.phase === 'HEART')) emitEvent({ type: 'dangerChanged', level: danger, projected, active })
}

function checkEnd() {
  const s = S()
  if (s.phase !== 'FIGHT') return
  if (s.activeHeads === 0 && s.projectedHeads === 0 && s.originalsSevered.length >= 3) {
    s.phase = 'HEART'
    s.heart = 0
    s.heartBy = ['', '', '']
    endAttacks()
    // freeze the body where it is NOW: it would keep easing to yaw1 / x1,z1 (a turn or a walk in progress) and carry
    // the heart away from the rite orbs, which are placed from the pose of this instant
    {
      const y = bodyYaw()
      const c = bodyPos()
      world.body = { ...world.body, yaw0: y, yaw1: y, t0: s.time, t1: s.time, x0: c.x, z0: c.z, x1: c.x, z1: c.z, m0: s.time, m1: s.time }
    }
    startHeartRite()
    emitEvent({ type: 'heartExposed', pos: pose.heartPos() })
    return
  }
  if (s.time >= BAL.wipeGrace) {
    let joined = 0
    let alive = 0
    for (const k in world.players) {
      const p = world.players[k]
      if (!p.joined) continue
      joined++
      if (p.alive) alive++
    }
    if (joined > 0 && alive === 0) defeat('wipe')
  }
}

// ---------------------------------------------------------------------------
// Players + essences
// ---------------------------------------------------------------------------
function ensurePlayer(id: string): PlayerRecord {
  let p = world.players[id]
  if (!p) {
    p = world.players[id] = {
      id,
      name: 'Player',
      joined: false,
      alive: true,
      hp: RULES.playerMaxHp,
      pos: { ...ARENA.spawn },
      essenceId: 0,
      element: 'none',
      lastSeen: T(),
      awaken: 'none'
    }
  }
  return p
}

// ---------------------------------------------------------------------------
// Phase 31 HEART RITE. The exposed heart needs ONE strike of each element (session.heart = mask). So that nobody -
// above all a solo player - can ever be stuck without the element that is still missing, the host owns the orbs of
// this phase: when the heart is exposed every loose orb is cleared and one essence per needed element is set on an
// arc in front of the heart (HYDRA.rite); a struck element's loose orbs vanish (what is left on the floor = what is
// still needed); a needed element whose orbs are all carried gets a spare after HYDRA.rite.respawnAfter seconds.
// These essences have headId 0. They never heal and never awaken (see applyAbsorb: FIGHT only).
// ---------------------------------------------------------------------------
function ritePos(i: number): V3 {
  const R = HYDRA.rite
  const f = bodyFacing()
  const h = pose.heartPos()
  const depth = R.forward - Math.abs(i - 1) * R.arc
  const off = (i - 1) * R.spread
  // side = facing turned by +90 degrees about Y: fire on the hydra's right, storm on its left, like the necks
  const p = clampToArenaNow({ x: h.x + f.x * depth - f.z * off, y: 0, z: h.z + f.z * depth + f.x * off }, 2.5)
  return { x: Math.round(p.x * 100) / 100, y: BAL.essenceHeight, z: Math.round(p.z * 100) / 100 }
}
function hasLoose(el: Element): boolean {
  for (const k in world.essences) {
    const e = world.essences[k]
    if (e.element === el && e.ownerId === '') return true
  }
  return false
}
function carried(el: Element): boolean {
  for (const k in world.players) {
    const p = world.players[k]
    if (p.joined && p.alive && p.element === el) return true
  }
  return false
}
function spawnRiteEssence(i: number) {
  const s = S()
  const id = s.nextEssenceId++
  world.essences[id] = { id, element: ELEMENTS[i], headId: 0, pos: ritePos(i), ownerId: '' }
}
function startHeartRite() {
  for (const k in world.essences) if (world.essences[k].ownerId === '') delete world.essences[k]
  riteGoneSince = {}
  for (let i = 0; i < ELEMENTS.length; i++) spawnRiteEssence(i)
}
/** HEART phase, every tick and after everything that moves an orb: keep the needed elements obtainable. */
function stepHeartRite() {
  const s = S()
  if (s.phase !== 'HEART') return
  const t = s.time
  for (let i = 0; i < ELEMENTS.length; i++) {
    const el = ELEMENTS[i]
    if ((s.heart & ELEMENT_BIT[el]) !== 0) {
      // this seal is set: its loose orbs are spent
      for (const k in world.essences) {
        const e = world.essences[k]
        if (e.element === el && e.ownerId === '') delete world.essences[k]
      }
      continue
    }
    if (hasLoose(el)) {
      riteGoneSince[el] = -1
      continue
    }
    // nobody carries it: back at once. Somebody carries it: they get a moment to use it, then a spare appears
    if (!carried(el)) spawnRiteEssence(i)
    else {
      // (a value from another time base - a later session time after a restart - must not delay the spare orb)
      if (!(riteGoneSince[el] >= 0) || riteGoneSince[el] > t) riteGoneSince[el] = t
      if (t - riteGoneSince[el] >= HYDRA.rite.respawnAfter) {
        spawnRiteEssence(i)
        riteGoneSince[el] = -1
      }
    }
  }
}

function retireLooseEssences(element: Element) {
  const loose = Object.values(world.essences)
    .filter((e) => e.element === element && e.ownerId === '')
    .sort((a, b) => a.id - b.id)
  while (loose.length > BAL.maxLooseEssences) {
    const old = loose.shift()!
    delete world.essences[old.id]
  }
}

function releaseEssence(p: PlayerRecord, reason: 'swap' | 'death' | 'leave' | 'restart'): number {
  const id = p.essenceId
  p.essenceId = 0
  p.element = 'none'
  p.awaken = 'none'
  if (!id) return 0
  const e = world.essences[id]
  if (!e) return 0
  e.ownerId = ''
  emitEvent({ type: 'essenceReturned', essenceId: id, from: p.id, reason })
  retireLooseEssences(e.element)
  return id
}

function markJoined(p: PlayerRecord, announce: boolean) {
  if (p.joined) return
  p.joined = true
  recountPlayers()
  if (announce) emitEvent({ type: 'playerJoined', id: p.id, name: p.name })
}

function canAct(id: string): PlayerRecord | null {
  const p = world.players[id]
  return p && p.joined && p.alive ? p : null
}

// ---------------------------------------------------------------------------
// Damage, sever, seal
// ---------------------------------------------------------------------------
/** WORLD position of a head (the pose provider is world; the rest curve is body-local). */
function headPosOf(h: HeadRecord): V3 {
  return pose.headPos(h.id) ?? localToWorld(restPoint(h, 1))
}
const stumpWorld = (h: HeadRecord): V3 => localToWorld(h.stump)

/** Damage factor of a blade on a neck: per-blade weight x affinity. */
function affinity(blade: BladeElement, neck: Element): number {
  return (BAL.bladeMult[blade] ?? 1) * (blade === 'none' ? 1 : blade === neck ? BAL.affinitySame : BAL.affinityDifferent)
}

/** A bite / neck sweep whose head already lies on the ground (the missed lunge): as exposed as a RECOVERING neck. */
function biteDown(h: HeadRecord): boolean {
  if (h.state !== 'ATTACKING') return false
  const a = world.attacks[h.attackId]
  return !!a && a.interruptedAt === 0 && (a.kind === 'bite' || a.kind === 'neckSweep') && T() >= a.start + a.windup + a.active * 0.35
}
/** Damage factor of a neck hit right now: state.exposureOf (wind-up 1.3, recovering 1.5) or the bite on the ground. */
function exposure(h: HeadRecord, by: string): number {
  // a guard on its way / holding is braced, not opened like an attack wind-up (its droop is RECOVERING: x1.5)
  if (h.state === 'ATTACKING' && world.attacks[h.attackId]?.kind === 'guard') return GUARD.braceMult
  // Phase 30: the counter window after a TITAN STOMP opens every neck. Phase 31b: for the player who strikes (it
  // lasts until STOMP.counterAfterRing after the ring has passed THEM, so a far player gets the same chance)
  return Math.max(exposureOf(h), biteDown(h) || stompCounter(by, T()) ? BAL.exposedMult : 1)
}
/** WORLD position of the middle of a segment on the rest curve (events of hits nobody aimed: chains). */
const segWorld = (h: HeadRecord, seg: number): V3 => localToWorld(restPoint(h, segRange(h.segCount, seg).mid))

function pickDropPos(headPos: V3): V3 {
  const f = bodyFacing()
  const clampToArena = (p: V3, pad: number) => clampToArenaNow(p, pad)
  const base = clampToArena({ x: headPos.x + f.x * BAL.dropForward, y: 0, z: headPos.z + f.z * BAL.dropForward }, 2.5)
  const others: V3[] = []
  for (const k in world.heads) {
    const o = world.heads[k]
    if (!isActive(o) && (o.dropPos.x !== 0 || o.dropPos.z !== 0)) others.push(o.dropPos)
  }
  const minDist = (p: V3) => {
    let m = 1e9
    for (const o of others) m = Math.min(m, distXZ(p, o))
    return m
  }
  if (minDist(base) >= BAL.dropSpacing) return base
  let best = base
  let bestD = minDist(base)
  for (const r of [4, 7, 10, 13]) {
    for (let i = 0; i < 8; i++) {
      // start along the body's facing (towards the players), then fan out to both sides
      const a = Math.atan2(f.z, f.x) + (i % 2 === 0 ? 1 : -1) * Math.ceil(i / 2) * (Math.PI / 4)
      const c = clampToArena({ x: base.x + Math.cos(a) * r, y: 0, z: base.z + Math.sin(a) * r }, 2.5)
      const d = minDist(c)
      if (d >= BAL.dropSpacing) return c
      if (d > bestD) {
        bestD = d
        best = c
      }
    }
  }
  return best
}

function cancelAttackOf(h: HeadRecord, keepProjectiles: boolean) {
  const a = world.attacks[h.attackId]
  h.attackId = 0
  if (!a) return
  const striking = T() >= a.start + a.windup
  const projectile = a.kind === 'fireBomb' || a.kind === 'iceShard' || a.kind === 'skyStrike' || a.kind === 'boltShot'
  // things already in the air keep flying (the record expires by itself); wind-ups and breaths stop with the head
  if (keepProjectiles && striking && projectile) return
  delete world.attacks[a.id]
}

function sever(h: HeadRecord, by: string, seg: number) {
  const s = S()
  const headPos = headPosOf(h)
  setCut(h, seg)
  const cutPos = stumpWorld(h)
  cancelAttackOf(h, true)
  setState(h, 'SEVERED')
  h.segHp[h.cutSeg] = 0
  h.hp = 0
  h.forced = h.generation === 0
  h.severedBy = by
  h.slowUntil = 0
  h.burnUntil = 0
  h.staggerUntil = 0
  h.regenStart = 0
  h.regenEnd = 0
  h.focusSeg = -1
  h.focusCount = 0
  h.focusUntil = 0
  h.poise = 0
  delete burnSeg[h.id]
  if (h.generation === 0 && s.originalsSevered.indexOf(h.lineageId) < 0) s.originalsSevered.push(h.lineageId)
  h.dropPos = pickDropPos(headPos)
  const eid = s.nextEssenceId++
  world.essences[eid] = {
    id: eid,
    element: h.element,
    headId: h.id,
    pos: { x: h.dropPos.x, y: h.dropPos.y + BAL.essenceHeight, z: h.dropPos.z },
    ownerId: ''
  }
  h.essenceId = eid
  retireLooseEssences(h.element)
  h.burnBy = ''
  addThreat(by, AGGRO.cut)
  haltWalkFor(world.essences[eid].pos)
  emitEvent({ type: 'headSevered', headId: h.id, by, element: h.element, cutPos, headPos, dropPos: { ...h.dropPos }, essenceId: eid, forced: h.forced, seg: h.cutSeg, cutT: h.cutT })
}

/**
 * Damage ONE segment. Returns true when the neck was cut there. `lethal` false = leaves 1 point (chains, burn).
 * `zone` 'head' = a skull hit chipping the top segment (the event says seg -1).
 */
function damageSeg(h: HeadRecord, seg: number, dmg: number, by: string, blade: BladeElement, zone: 'neck' | 'head', pos: V3, chained: boolean, exposed: boolean, lethal: boolean, focus: number): boolean {
  if (!isActive(h) || dmg <= 0 || !(seg >= 0 && seg < h.segCount)) return false
  let v = h.segHp[seg] - dmg
  if (!lethal && v < 1) v = Math.min(h.segHp[seg], 1)
  h.segHp[seg] = Math.max(0, r1(v))
  syncHp(h)
  emitEvent({ type: 'headHit', headId: h.id, by, element: blade, zone, dmg: r1(dmg), hp: h.hp, pos, chained, exposed, seg: zone === 'head' ? -1 : seg, segHp: h.segHp[seg], segMax: h.segMax[seg], focus, ...(awakenedNow && !chained ? { awakened: true } : {}) })
  if (h.segHp[seg] <= 0) {
    sever(h, by, seg)
    return true
  }
  return false
}

/** The attack this head is winding up right now (the window in which hits build the interrupt), or null. */
function windingUp(h: HeadRecord): AttackRecord | null {
  if (h.state !== 'ATTACKING') return null
  const a = world.attacks[h.attackId]
  return a && a.interruptedAt === 0 && T() < a.start + a.windup ? a : null
}

/** Add poise to a head that is winding up; at the attack's threshold the wind-up breaks. */
function addPoise(h: HeadRecord, amount: number, by: string, pos: V3) {
  const a = windingUp(h)
  const t = T()
  if (!a || t < h.noInterruptUntil) return
  const need = ATTACKS[a.kind].poise * (BAL.poiseByPlayers[S().playerCount] ?? 1)
  if (!(need > 0)) return
  h.poise = Math.round((h.poise + amount) * 1000) / 1000
  if (h.poise + 1e-6 < need) return
  a.interruptedAt = t
  h.poise = 0
  h.noInterruptUntil = t + BAL.interruptImmunity
  setState(h, 'RECOVERING') // long, drooping, exposed (state.exposureOf = 1.5)
  addThreat(by, AGGRO.interrupt)
  emitEvent({ type: 'attackInterrupted', attackId: a.id, headId: h.id, by, kind: a.kind, pos })
}

function applyHit(from: string, it: Extract<Intent, { t: 'hit' }>) {
  if (S().phase !== 'FIGHT') return
  const p = canAct(from)
  if (!p) return
  if (dup(it.eid)) return
  const h = world.heads[it.headId]
  if (!h || !isActive(h)) return
  const t = T()
  // one slash = one hit per head, however many intents / contacts it produced
  if (it.slashId !== undefined && it.slashId !== null) {
    const sk = from + '|' + it.slashId + '|' + h.id
    if (seenSlash[sk]) return
    if (seenSlashCount > 4000) {
      seenSlash = {}
      seenSlashCount = 0
    }
    seenSlash[sk] = 1
    seenSlashCount++
  }
  const key = from + '|' + h.id
  if (lastHitAt[key] !== undefined && t - lastHitAt[key] < BAL.sameHeadHitGap && t >= lastHitAt[key]) return

  const blade = p.element
  const zone = it.zone === 'head' ? 'head' : 'neck'
  let seg = h.segCount - 1 // skull hits chip the top segment
  if (zone === 'neck') {
    // a client that sends no segment at all (old build) hits the legacy cut position; a wrong index is dropped
    if (it.seg === undefined || it.seg === null) seg = defaultCutSeg(h)
    else if (Number.isInteger(it.seg) && it.seg >= 0 && it.seg < h.segCount) seg = it.seg
    else return
  }
  lastHitAt[key] = t

  // focus: consecutive hits on the same segment of this head, by anybody
  let focus = 0
  if (zone === 'neck') {
    if (h.focusSeg === seg && t <= h.focusUntil) h.focusCount = Math.min(BAL.focusMax, h.focusCount + 1)
    else h.focusCount = 0
    h.focusSeg = seg
    h.focusUntil = Math.round((t + BAL.focusWindowBase + BAL.focusWindowPerCycle * (BAL.bladeCycle[blade] ?? 0.55)) * 1000) / 1000
    focus = h.focusCount
  }
  const expo = zone === 'neck' ? exposure(h, from) : 1
  const streak = 1 + BAL.focusStep * focus
  // Phase 31 AWAKENING: the one empowered slash after a first essence. The first head it hits takes it (no mass cuts).
  const aw = it.aw === true && blade !== 'none' && p.awaken === blade
  if (aw) p.awaken = 'none'
  const power = aw ? BAL.awakenMult : 1
  // (an awakened slash that lands on the skull is not wasted: it bites at full weight, like a neck hit)
  const dmg = BAL.baseDamage * affinity(blade, h.element) * (zone === 'head' && !aw ? BAL.headZoneMult : 1) * expo * streak * power
  const hitPos = it.pos ?? headPosOf(h)
  const origin = headPosOf(h)
  if (zone === 'head') h.staggerUntil = t + BAL.headStagger
  const winding = windingUp(h) !== null
  awakenedNow = aw
  const severed = damageSeg(h, seg, dmg, from, blade, zone, hitPos, false, expo > 1, true, focus)
  awakenedNow = false
  addThreat(from, dmg)

  if (!severed) {
    if (winding) addPoise(h, (BAL.poiseByBlade[blade] ?? 0.5) * (zone === 'head' ? BAL.poiseHeadZone : streak) * power, from, hitPos)
    if (blade === 'fire') {
      h.burnUntil = t + BAL.burnSeconds
      h.burnBy = from
      burnSeg[h.id] = seg
    } else if (blade === 'ice') {
      const fresh = h.slowUntil < t + 1.5
      h.slowUntil = t + BAL.slowSeconds
      if (fresh) emitEvent({ type: 'headSlowed', headId: h.id, until: h.slowUntil })
    }
  }
  if (blade === 'lightning') {
    // the nearest BAL.chainFalloff.length heads in range (ties: lower id), one pass, no sort of everything (48+ heads)
    const near: { h: HeadRecord; d: number }[] = []
    const keep = BAL.chainFalloff.length
    for (const id of sortedHeadIds()) {
      const o = world.heads[id]
      if (o.id === h.id || !isActive(o)) continue
      const d = dist(headPosOf(o), origin)
      if (d > BAL.chainRange || (near.length === keep && d >= near[keep - 1].d)) continue
      let i = near.length
      while (i > 0 && near[i - 1].d > d) i--
      near.splice(i, 0, { h: o, d })
      if (near.length > keep) near.pop()
    }
    for (let i = 0; i < near.length && i < BAL.chainFalloff.length; i++) {
      // the arc goes into the most damaged segment of the other head; it never cuts and never touches its streak
      const o = near[i].h
      const os = weakestSeg(o)
      const op = segWorld(o, os)
      const cd = BAL.baseDamage * affinity('lightning', o.element) * BAL.chainFalloff[i]
      damageSeg(o, os, cd, from, 'lightning', 'neck', op, true, false, false, 0)
      addThreat(from, cd)
      addPoise(o, BAL.poiseChain, from, op)
    }
  }
}

function applyStumpHit(from: string, it: Extract<Intent, { t: 'stumpHit' }>) {
  if (S().phase !== 'FIGHT') return
  const p = canAct(from)
  if (!p) return
  if (dup(it.eid)) return
  const h = world.heads[it.headId]
  if (!h || !isPendingStump(h)) return // active, already sealed or already split: nothing to say
  const pos = it.pos ?? stumpWorld(h)
  const need = SEALED_BY[h.element]
  const resist = (reason: 'wrong' | 'none' | 'forced' | 'early' | 'late') => emitEvent({ type: 'stumpResisted', headId: h.id, by: from, reason, need, pos })
  if (h.forced) return resist('forced')
  if (h.state === 'SPLITTING') return resist('late') // too late: it can not be stopped any more
  if (p.element === 'none') return resist('none')
  if (!canSeal(p.element, h.element)) return resist('wrong')
  if (h.state === 'SEVERED') return resist('early')
  setState(h, 'SEALED')
  h.sealedBy = from
  h.regenStart = 0
  h.regenEnd = 0
  addThreat(from, AGGRO.seal)
  emitEvent({ type: 'stumpSealed', headId: h.id, by: from, element: h.element, bladeElement: p.element as Element, pos })
}

function applyAbsorb(from: string, it: Extract<Intent, { t: 'absorb' }>) {
  const ph = S().phase
  if (ph !== 'FIGHT' && ph !== 'HEART') return
  const p = world.players[from]
  if (!p || !p.joined) return
  if (dup(it.eid)) return
  const e = world.essences[it.essenceId]
  if (!e) return emitEvent({ type: 'essenceDenied', essenceId: it.essenceId, to: from, reason: 'gone' })
  if (e.ownerId === from) return // a retry of an absorb that already succeeded
  if (!p.alive) return emitEvent({ type: 'essenceDenied', essenceId: e.id, to: from, reason: 'dead' })
  if (e.ownerId !== '') return emitEvent({ type: 'essenceDenied', essenceId: e.id, to: from, reason: 'taken' })
  // --- atomic swap ---
  const oldId = p.essenceId
  const old = oldId ? world.essences[oldId] : undefined
  if (old) old.ownerId = ''
  e.ownerId = from
  p.essenceId = e.id
  p.element = e.element
  // Phase 31: the FIRST time this player takes this element in this battle heals (the only heal in the game) and
  // awakens the blade for one slash. Recorded per player id in the session: death / leaving / re-joining never
  // gives it again. Only during the FIGHT (the heart rite's orbs neither heal nor awaken).
  const s = S()
  const bit = ELEMENT_BIT[e.element]
  const had = (s.taken ?? {})[from] ?? 0
  const first = (had & bit) === 0
  if (first) s.taken = { ...(s.taken ?? {}), [from]: had | bit }
  const reward = first && ph === 'FIGHT'
  p.awaken = reward ? e.element : 'none' // a swap always drops an unused awakening of the old element
  // --- feedback ---
  if (old) {
    emitEvent({ type: 'essenceReturned', essenceId: old.id, from, reason: 'swap' })
    retireLooseEssences(old.element)
  }
  emitEvent({ type: 'essenceAbsorbed', essenceId: e.id, by: from, element: e.element, returnedEssenceId: old ? old.id : 0, first, heal: reward ? BAL.essenceHeal : 0, awaken: reward })
  if (ph === 'HEART') stepHeartRite()
}

/**
 * Phase 31: the heart takes one seal per element. The blade element is the host's (PlayerRecord.element), never
 * the client's word. Any order, any player; a plain blade or an element whose seal is already set does nothing
 * (one 'heartResisted' per player per BAL.heartResistGap). The third seal ends the battle: exactly one 'victory'.
 */
function applyHeartHit(from: string, it: Extract<Intent, { t: 'heartHit' }>) {
  const s = S()
  if (s.phase !== 'HEART') return
  const p = canAct(from)
  if (!p) return
  if (dup(it.eid)) return
  const pos = it.pos ?? pose.heartPos()
  const el = p.element
  const bit = el === 'none' ? 0 : ELEMENT_BIT[el]
  if (el === 'none' || (s.heart & bit) !== 0) {
    if (lastResistAt[from] !== undefined && s.time - lastResistAt[from] < BAL.heartResistGap && s.time >= lastResistAt[from]) return
    lastResistAt[from] = s.time
    emitEvent({ type: 'heartResisted', by: from, reason: el === 'none' ? 'none' : 'repeat', element: el, mask: s.heart, pos })
    return
  }
  s.heart |= bit
  const by = (s.heartBy ?? ['', '', '']).slice()
  by[ELEMENTS.indexOf(el)] = from
  s.heartBy = by
  const count = (s.heart & 1) + ((s.heart >> 1) & 1) + ((s.heart >> 2) & 1)
  emitEvent({ type: 'heartStruck', by: from, element: el, count, mask: s.heart, pos })
  if (s.heart === HEART_ALL) {
    for (const k in world.essences) if (world.essences[k].ownerId === '') delete world.essences[k] // nothing floats through the finale
    s.phase = 'VICTORY'
    s.endTime = s.time
    emitEvent({ type: 'victory', time: s.time, by: from, hitters: by.slice() })
    return
  }
  stepHeartRite()
}

/**
 * Phase 31 INTERCEPT: a slash cut a fire bomb / an ice shard out of the air. The host only checks that this
 * projectile exists, is (about) in the air and was not cut before: exactly one 'projectileCut' per projectile,
 * whoever was first. The bit in AttackRecord.cut is what every client's hazard test and drawing obey.
 */
function applyIntercept(from: string, it: Extract<Intent, { t: 'intercept' }>) {
  if (S().phase !== 'FIGHT') return
  if (!canAct(from)) return
  if (dup(it.eid)) return
  const a = world.attacks[it.attackId]
  if (!a || a.interruptedAt > 0 || (a.kind !== 'fireBomb' && a.kind !== 'iceShard')) return
  const idx = it.idx
  if (!Number.isInteger(idx) || idx < 0 || idx > 15) return
  const bit = 1 << idx
  if (((a.cut ?? 0) & bit) !== 0) return
  const f = frameOf(a, world.heads[a.headId])
  const lob = (a.kind === 'fireBomb' ? bombs(a, f) : shards(a, f))[idx]
  if (!lob) return
  const rel = T() - a.start
  if (rel < lob.launch - BAL.interceptSlack || rel > lob.land + BAL.interceptSlack) return
  a.cut = (a.cut ?? 0) | bit
  addThreat(from, AGGRO.intercept)
  emitEvent({ type: 'projectileCut', attackId: a.id, idx, by: from, kind: a.kind, element: a.element, pos: it.pos ?? { x: lob.pos.x, y: 2, z: lob.pos.z }, targetId: a.targetId })
}

function applyPlayerState(from: string, it: Extract<Intent, { t: 'playerState' }>) {
  if (!from) return
  const s = S()
  const p = ensurePlayer(from)
  if (it.name) p.name = it.name
  if (it.pos) {
    p.pos = { x: it.pos.x, y: it.pos.y, z: it.pos.z }
    // movement history: smoothed velocity + since when the player stands still
    const tr = trackOf(from)
    const dtp = s.time - tr.t
    if (dtp < 0 || dtp > 1.2) {
      tr.vx = tr.vz = tr.turn = 0
      tr.x = p.pos.x
      tr.z = p.pos.z
      tr.t = s.time
    } else if (dtp >= 0.1) {
      let vx = (p.pos.x - tr.x) / dtp
      let vz = (p.pos.z - tr.z) / dtp
      const sp = Math.hypot(vx, vz)
      if (sp > BAL.maxTrackedSpeed) {
        vx *= BAL.maxTrackedSpeed / sp
        vz *= BAL.maxTrackedSpeed / sp
      }
      const before = Math.hypot(tr.vx, tr.vz)
      const headingBefore = Math.atan2(tr.vx, tr.vz)
      tr.vx += (vx - tr.vx) * 0.7
      tr.vz += (vz - tr.vz) * 0.7
      if (before >= BAL.stillSpeed && Math.hypot(tr.vx, tr.vz) >= BAL.stillSpeed) {
        const w = clamp(angleDiff(Math.atan2(tr.vx, tr.vz), headingBefore) / dtp, -BAL.maxTrackedTurn, BAL.maxTrackedTurn)
        tr.turn += (w - tr.turn) * 0.5
      } else tr.turn = 0
      tr.x = p.pos.x
      tr.z = p.pos.z
      tr.t = s.time
      if (Math.hypot(tr.vx, tr.vz) >= BAL.stillSpeed) tr.stillSince = -1
      else if (tr.stillSince < 0) tr.stillSince = s.time
    }
  }
  p.hp = it.hp
  p.lastSeen = s.time
  if (it.aim) noteAim(p, it.aim)
  if (it.joined && !p.joined) markJoined(p, true)
  else if (!it.joined && p.joined) {
    p.joined = false
    releaseEssence(p, 'leave')
    recountPlayers()
  }
  let alive = !!it.alive
  if (s.phase === 'FIGHT' && s.time < BAL.reviveGrace) alive = true
  if (p.alive && !alive) {
    p.alive = false
    if (p.joined) emitEvent({ type: 'playerDied', id: from })
    releaseEssence(p, 'death')
  } else if (!p.alive && alive) p.alive = true
}

function applyLeave(from: string) {
  const p = world.players[from]
  if (!p) return
  releaseEssence(p, 'leave')
  delete world.players[from]
  delete tracks[from]
  delete aimTracks[from]
  delete threat[from]
  recountPlayers()
  emitEvent({ type: 'playerLeft', id: from })
  const ph = S().phase
  // the last fighter is gone: back to the start screen so the next visitor gets a fresh hydra
  if (joinedCount() === 0 && (ph === 'FIGHT' || ph === 'HEART')) resetToLobby()
}

/** HOST: execute one intent. Safe against duplicates and against intents that arrive too late. */
export function hostApply(intent: Intent, from: string) {
  switch (intent.t) {
    case 'start':
    case 'restart': {
      const ph = S().phase
      const p = from ? ensurePlayer(from) : null
      if (ph === 'FIGHT' || ph === 'HEART') {
        // a battle is running (e.g. two players pressed the button at once): this is a join
        if (p) markJoined(p, true)
        break
      }
      const wasJoined = p ? p.joined : true
      if (p) p.joined = true
      newSession('FIGHT')
      if (p && !wasJoined) emitEvent({ type: 'playerJoined', id: p.id, name: p.name })
      break
    }
    case 'join':
      if (from) markJoined(ensurePlayer(from), true)
      break
    case 'hit':
      applyHit(from, intent)
      break
    case 'stumpHit':
      applyStumpHit(from, intent)
      break
    case 'absorb':
      applyAbsorb(from, intent)
      break
    case 'heartHit':
      applyHeartHit(from, intent)
      break
    case 'intercept':
      applyIntercept(from, intent)
      break
    case 'playerState':
      applyPlayerState(from, intent)
      break
    case 'leave':
      applyLeave(from)
      break
  }
  updateCounts()
  checkEnd()
}

// ---------------------------------------------------------------------------
// Regrowth
// ---------------------------------------------------------------------------
/**
 * A stump's regrowth completes. false = the session ended (only with RULES.overflow 'defeat', the old overload rule).
 * Phase 31b: the hydra has no head limit as a RULE. What follows are TECHNICAL guards, in this order:
 *   1. no room at all under state.headCeiling() (it dropped because a second player joined): the stump waits, silently;
 *   2. the session already carries RULES.maxRecords head records (hundreds of cuts): the stump burns out (seals itself);
 *   3. room for only one more head, or the host's frames are slow (dtAvg, above RULES.perfHoldFrom living heads):
 *      the neck regrows as ONE head instead of two. The hydra then holds its size, every cut neck still grows back
 *      unless it is sealed, and no backlog of waiting stumps can pile up (main measured 144 of them at 96 heads).
 */
function finishSplit(h: HeadRecord): boolean {
  const s = S()
  const living = countActive()
  const room = headCeiling() - living
  if (room < 2 && RULES.overflow === 'defeat') {
    defeat('overload')
    return false
  }
  if (room < 1) return true
  if (sortedHeadIds().length >= RULES.maxRecords) {
    setState(h, 'SEALED')
    h.forced = false
    h.sealedBy = ''
    h.regenStart = 0
    h.regenEnd = 0
    emitEvent({ type: 'stumpSealed', headId: h.id, by: '', element: h.element, bladeElement: SEALED_BY[h.element], pos: stumpWorld(h) })
    return true
  }
  const single = room < 2 || (living >= RULES.perfHoldFrom && dtAvg > RULES.perfHoldDt)
  setState(h, 'SPLIT')
  h.forced = false
  h.regenStart = 0
  h.regenEnd = 0
  // Phase 31b: above BAL.crownFrom living heads new necks may reach higher / wider (they spread instead of packing)
  const extra = clamp((countActive() - BAL.crownFrom) * BAL.crownPerHead, 0, BAL.crownMax)
  const which: (0 | 1)[] = single ? [(h.id % 2) as 0 | 1] : [0, 1]
  const made: number[] = []
  for (const i of which) {
    const id = s.nextHeadId++
    const g = childGeometry(h, i) // rooted at the REAL stump, fanned from the tangent at the real cut
    const d = norm(g.dir)
    makeHead(id, h.id, h.lineageId, h.element, h.generation + 1, g.root, d, Math.round(childLength(h, g.root, d, extra) * 1000) / 1000, single ? 'both' : i === 0 ? 'A' : 'B', 'GROWING')
    made.push(id)
  }
  // a single regrowth names its one child twice: every listener walks `children` and never assumes two different ids
  emitEvent({ type: 'splitDone', headId: h.id, children: [made[0], made[made.length - 1]] })
  return true
}
/** Session time at which an attack record is over (an interrupted one: when the head's long droop ends). */
function attackEnd(a: AttackRecord): number {
  return a.interruptedAt > 0 ? a.interruptedAt + BAL.interruptRecover : a.start + a.windup + a.active + a.recover
}

function stepHeads(dt: number): boolean {
  const t = T()
  const burnEdge = Math.floor(t / BAL.burnTick) !== Math.floor((t - dt) / BAL.burnTick)
  for (const id of sortedHeadIds()) {
    const h = world.heads[id]
    if (!h) continue
    // burn: eats the segment the fire slash hit, in ticks; it never cuts (the cut is always somebody's slash)
    if (isActive(h) && h.burnUntil > 0) {
      if (h.burnUntil <= t) {
        h.burnUntil = 0
        delete burnSeg[h.id]
      } else if (burnEdge) {
        let seg = burnSeg[h.id]
        // Phase 28: the burn only ever eats the segment the fire slash hit. If that is not known (host hand-over lost the
        // cache) the burn does no damage rather than marking a segment nobody struck.
        if (seg === undefined || !(seg >= 0 && seg < h.segCount)) continue
        const d = BAL.burnDps * BAL.burnTick
        const v = Math.max(Math.min(h.segHp[seg], 1), h.segHp[seg] - d)
        if (v < h.segHp[seg]) {
          h.segHp[seg] = r1(v)
          syncHp(h)
          emitEvent({ type: 'headBurn', headId: h.id, dmg: d, hp: h.hp })
        }
      }
    }
    switch (h.state) {
      case 'SEVERED':
        if (t - h.stateSince >= BAL.severBeat) {
          setState(h, 'REGENERATING')
          h.regenStart = t
          // cut low = a lot of neck to regrow = a longer seal window; cut high = shorter
          const k = h.segCount > 1 ? clamp(h.cutSeg / (h.segCount - 1), 0, 1) : 0.5
          const byCut = BAL.regenCutLow + (BAL.regenCutHigh - BAL.regenCutLow) * k
          h.regenEnd = Math.round((t + (h.forced ? BAL.regenForcedSeconds : Math.min(BAL.regenMax, BAL.regenSeconds + BAL.regenPerGen * Math.max(0, h.generation - 1)) * byCut)) * 1000) / 1000
          emitEvent({ type: 'regenStart', headId: h.id, forced: h.forced, regenEnd: h.regenEnd })
        }
        break
      case 'REGENERATING':
        if (t >= h.regenEnd) {
          setState(h, 'SPLITTING')
          emitEvent({ type: 'splitStart', headId: h.id, pos: stumpWorld(h) })
        }
        break
      case 'SPLITTING':
        if (t - h.stateSince >= BAL.splitSeconds) {
          if (!finishSplit(h)) return false
        }
        break
      case 'GROWING':
        if (t - h.stateSince >= BAL.growSeconds) {
          setState(h, 'ALIVE')
          h.nextAttackAt = t + cooldownOf(h) * 0.5 // fresh heads join the fight quickly
          emitEvent({ type: 'headReady', headId: h.id })
        }
        break
      case 'ATTACKING': {
        const a = world.attacks[h.attackId]
        if (!a) {
          h.attackId = 0
          setState(h, 'ALIVE')
          h.nextAttackAt = t + cooldownOf(h)
        } else if (t >= a.start + a.windup + a.active) setState(h, 'RECOVERING')
        break
      }
      case 'RECOVERING': {
        const a = world.attacks[h.attackId]
        if (!a || t >= attackEnd(a)) {
          if (a) delete world.attacks[a.id]
          h.attackId = 0
          setState(h, 'ALIVE')
          if (watch[h.id]) watch[h.id].next = t // Phase 31: its attack is over: it may turn to somebody else at once
          // a guard is not an attack: the head keeps the attack cooldown it had
          h.nextAttackAt = a && a.kind === 'guard' ? Math.max(h.nextAttackAt, t + GUARD.attackDelayAfter) : t + cooldownOf(h)
        }
        break
      }
      case 'ALIVE':
        // slowed heads also wait longer for their next attack
        if (h.slowUntil > t && h.nextAttackAt > t) h.nextAttackAt += dt * (1 - 1 / BAL.slowFactor)
        break
    }
  }
  // records whose head is gone (severed mid-strike) and tail sweeps expire by time
  for (const k in world.attacks) {
    const a = world.attacks[k]
    if (t >= attackEnd(a)) {
      delete world.attacks[k]
      delete aimModes[a.id]
    }
  }
  return true
}

// ---------------------------------------------------------------------------
// Body: the rear is never safe for long. Tail sweep for whoever stays behind within reach, then (or otherwise)
// the body turns to face the threat. Everything a client needs is in world.body / world.attacks.
// ---------------------------------------------------------------------------
function livingSorted(): PlayerRecord[] {
  const living: PlayerRecord[] = []
  for (const k of Object.keys(world.players).sort()) {
    const p = world.players[k]
    if (p.joined && p.alive) living.push(p)
  }
  return living
}

/** Tail-local polar position of a world point: distance from the tail base and angle (0 = straight back). */
function tailPolar(p: V3): { r: number; ang: number } {
  const l = worldToLocal(p)
  const dx = l.x - HYDRA.tail.base.x
  const dz = l.z - HYDRA.tail.base.z
  return { r: Math.hypot(dx, dz), ang: Math.atan2(dx, dz) }
}

/** A bite that has locked its point but not landed yet: the body must not turn under it. */
function biteInFlight(): boolean {
  const t = T()
  for (const k in world.attacks) {
    const a = world.attacks[k]
    if (a.interruptedAt === 0 && (a.kind === 'bite' || a.kind === 'neckSweep') && t < a.start + a.windup + a.active * 0.4) return true
  }
  return false
}

// ---- walk: short heavy repositioning inside HYDRA.roam. Everything a client needs is in world.body. ----
/** A big attack (bite, breath) or the tail is winding up / striking: the body stays planted. */
function plantedNow(): boolean {
  const t = T()
  for (const k in world.attacks) {
    const a = world.attacks[k]
    if (a.interruptedAt === 0 && (ATTACKS[a.kind].planted || a.kind === 'tailSweep') && t < a.start + a.windup + a.active) return true
  }
  return false
}
/** May the body centre go from `c` to `q` without getting close to `p`? Moving AWAY from p is always fine. */
function keepsClear(p: V3, c: V3, q: { x: number; z: number }, r: number): boolean {
  const d0 = Math.hypot(p.x - c.x, p.z - c.z)
  for (const k of [0.5, 1]) {
    const d1 = Math.hypot(p.x - (c.x + (q.x - c.x) * k), p.z - (c.z + (q.z - c.z) * k))
    if (d1 < r && d1 < d0 - 0.05) return false
  }
  return true
}
/** Start a walk by (dx, dz) if it is long enough after clamping and covers no orb / crowds no player. */
function tryWalk(dx: number, dz: number, living: PlayerRecord[]): boolean {
  const t = T()
  const c = bodyPos()
  const want = Math.hypot(dx, dz)
  if (want < BODY.walkMin) return false
  const k0 = Math.min(1, BODY.walkMax / want)
  let q = { x: c.x, z: c.z }
  let len = 0
  let ok = false
  // the full step, or a shorter one when the full one would cover an orb / crowd a player
  for (const part of [1, 0.7, 0.45]) {
    q = clampRoam(c.x + dx * k0 * part, c.z + dz * k0 * part)
    len = Math.hypot(q.x - c.x, q.z - c.z)
    if (len < BODY.walkMin) return false
    ok = true
    // every orb, also the ones somebody carries: they come back to their place when dropped
    for (const e in world.essences) if (!keepsClear(world.essences[e].pos, c, q, lateOf(LATE.clearOrb))) ok = false
    for (const p of living) if (!keepsClear(p.pos, c, q, lateOf(LATE.clearPlayer))) ok = false
    if (ok) break
  }
  if (!ok) return false
  const seconds = Math.round((len / (lateOf(LATE.speed) || BODY.walkSpeed)) * 100) / 100
  const x = Math.round(q.x * 100) / 100
  const z = Math.round(q.z * 100) / 100
  world.body = { ...world.body, x0: c.x, z0: c.z, x1: x, z1: z, m0: t, m1: t + seconds }
  emitEvent({ type: 'bodyMove', x, z, seconds })
  return true
}
/** A new orb appeared at `p`: if the walk in progress would end on top of it, the body stops where it is. */
function haltWalkFor(p: V3) {
  const b = world.body
  const t = T()
  if (t >= b.m1) return
  const c = bodyPos()
  if (keepsClear(p, c, { x: b.x1, z: b.z1 }, BODY.walkClearOrb)) return
  world.body = { ...b, x0: c.x, z0: c.z, x1: c.x, z1: c.z, m0: t, m1: t }
  emitEvent({ type: 'bodyMove', x: c.x, z: c.z, seconds: 0 })
}
function stepWalk(living: PlayerRecord[]) {
  const t = T()
  const b = world.body
  if (living.length === 0 || t < BODY.walkFirstAt || t < b.m1) return
  const c = bodyPos()
  let near = 1e9
  let np: PlayerRecord | null = null
  for (const p of living) {
    const d = Math.hypot(p.pos.x - c.x, p.pos.z - c.z)
    if (d < near) {
      near = d
      np = p
    }
  }
  if (!np) return
  const idle = t - b.m1
  const closer = rageOf(RAGE.walk)
  const far = lateOf(LATE.far) || BODY.walkFar - closer
  const prefer = lateOf(LATE.prefer) || BODY.walkPrefer - closer * 0.75
  if (near > far) {
    // everybody keeps their distance: come closer
    if (farSince < 0) farSince = t
    if (t - farSince < 1.2 || idle < (lateOf(LATE.hold) || BODY.walkHoldFar) || plantedNow()) return
    const step = near - prefer
    tryWalk(((np.pos.x - c.x) / near) * step, ((np.pos.z - c.z) / near) * step, living)
    return
  }
  farSince = -1
  // drift back home when that does not make anybody "far" again
  const hx = HYDRA.body.x - c.x
  const hz = HYDRA.body.z - c.z
  const off = Math.hypot(hx, hz)
  if (off < BODY.walkMin || idle < BODY.walkHomeAfter || plantedNow()) return
  for (const p of living) if (Math.hypot(p.pos.x - HYDRA.body.x, p.pos.z - HYDRA.body.z) > far - 1.5) return
  const step = Math.min(BODY.walkHomeStep, off)
  tryWalk((hx / off) * step, (hz / off) * step, living)
}

function stepBody(living: PlayerRecord[]) {
  const s = S()
  const t = s.time
  const yaw = bodyYaw()
  const centre = bodyPos()
  const walking = t < world.body.m1
  let sx = 0
  let sz = 0
  // the same sum with every player moved on by a turn: the body turns to where the threat WILL be
  let lx = 0
  let lz = 0
  let rearOverdue = false
  // Phase 31 (S2): the body turns to the MAIN threat, not to the weighted centroid of everybody (two players on
  // opposite sides cancelled into "no turn"). Main threat = share of the threat (see AGGRO) + time spent behind
  // (nobody camps the rear for free) + a stick bonus for the current one (no flip-flop; deadzone / flankGrace /
  // hold / rearSeconds below are unchanged). One living player: that player, exactly as before.
  let maxTh = 0
  if (living.length > 1) for (const p of living) maxTh = Math.max(maxTh, threatOf(p.id, t))
  let mainSc = -1e9
  let mainNow = ''
  for (const p of living) {
    const tr = trackOf(p.id)
    if (Math.abs(bearingOf(p.pos)) > HYDRA.rearAngle) {
      if (tr.behindSince < 0) tr.behindSince = t
    } else tr.behindSince = -1
    const behindFor = tr.behindSince >= 0 ? t - tr.behindSince : 0
    if (behindFor >= BODY.rearSeconds) rearOverdue = true
    const dx = p.pos.x - centre.x
    const dz = p.pos.z - centre.z
    const r2 = dx * dx + dz * dz
    const sc = living.length === 1 ? 0 : threatOf(p.id, t) / Math.max(AGGRO.threatFloor, maxTh) + Math.min(AGGRO.rearCap, behindFor * AGGRO.rear) + (p.id === mainId ? AGGRO.mainStick : 0) + AGGRO.close * 0.5 * Math.max(0, 1 - Math.sqrt(r2) / AGGRO.closeRange)
    if (sc <= mainSc) continue
    mainSc = sc
    mainNow = p.id
    const a = yawToFace(p.pos, centre)
    sx = Math.sin(a)
    sz = Math.cos(a)
    // angular velocity about the body, in the sense of yawToFace
    const om = r2 > 4 ? clamp((dz * tr.vx - dx * tr.vz) / r2, -1.2, 1.2) : 0
    const al = a + om * BODY.turnLead
    lx = Math.sin(al)
    lz = Math.cos(al)
  }
  mainId = mainNow
  turnPending = false
  if (living.length === 0) return
  // Phase 30: from the first frame of a TITAN STOMP until its record ends the body is planted: no walk, no tail, no turn
  if (stompRec()) {
    offSince = -1
    return
  }
  stepWalk(living)
  const turning = t < world.body.t1
  let tailBusy = false
  for (const k in world.attacks) {
    const a = world.attacks[k]
    if ((a.kind === 'tailSweep' || a.kind === 'claw') && t < a.start + a.windup + a.active) tailBusy = true
  }

  // --- tail sweep ---
  if (!turning && !tailBusy && !walking && t >= tailReadyAt) {
    let victim: PlayerRecord | null = null
    let longest = BODY.tailAfter * lateOf(LATE.tail)
    for (const p of living) {
      const tr = trackOf(p.id)
      if (tr.behindSince < 0 || t - tr.behindSince < longest) continue
      const pol = tailPolar(p.pos)
      if (pol.r > HYDRA.tail.length + 0.5 || Math.abs(pol.ang) > HYDRA.tail.sweepArc) continue
      victim = p
      longest = t - tr.behindSince
    }
    if (victim) {
      const tr = trackOf(victim.id)
      const pol = tailPolar(victim.pos)
      // which way: against the victim's angular motion (meets them head-on: jump it or get out of reach);
      // for a standing victim start on the far side, so they see it coming for the whole sweep
      const l = worldToLocal(victim.pos)
      const lv = worldToLocal({ x: victim.pos.x + tr.vx * 0.3, y: 0, z: victim.pos.z + tr.vz * 0.3 })
      const w = angleDiff(Math.atan2(lv.x - HYDRA.tail.base.x, lv.z - HYDRA.tail.base.z), Math.atan2(l.x - HYDRA.tail.base.x, l.z - HYDRA.tail.base.z))
      const side = Math.abs(w) > 0.04 ? (w > 0 ? -1 : 1) : pol.ang >= 0 ? 1 : -1
      const spec = ATTACKS.tailSweep
      const rnd = (hash01(s.nextAttackId * 97 + s.id, Math.floor(t * 1000)) * 0x3fffffff) | 0
      const rec: AttackRecord = {
        id: s.nextAttackId++,
        headId: 0,
        kind: 'tailSweep',
        element: 'fire',
        targetId: victim.id,
        targetPos: { x: victim.pos.x, y: 0, z: victim.pos.z },
        start: t,
        windup: spec.windup,
        active: spec.active,
        recover: spec.recover,
        seed: (rnd & ~3) | (side > 0 ? 2 : 0),
        interruptedAt: 0,
      cut: 0
      }
      world.attacks[rec.id] = rec
      tailReadyAt = t + spec.windup + spec.active + BODY.tailCooldown * lateOf(LATE.tail)
      emitEvent({ type: 'attackStart', attackId: rec.id, headId: 0, kind: 'tailSweep' })
      return
    }
  }
  if (turning || tailBusy) {
    offSince = -1
    return
  }

  // --- turn to face the threat ---
  if (Math.hypot(sx, sz) < 1e-3) return
  const diff = angleDiff(Math.atan2(sx, sz), yaw)
  const ad = Math.abs(diff)
  if (ad <= BODY.deadzone) {
    offSince = -1
    return
  }
  if (offSince < 0) offSince = t
  if (t < world.body.t1 + BODY.hold && !rearOverdue) return
  if (t - offSince < BODY.flankGrace * lateOf(LATE.flank) && !rearOverdue) return
  if (biteInFlight()) {
    turnPending = true
    return
  }
  offSince = -1
  const led = Math.hypot(lx, lz) > 1e-3 ? angleDiff(Math.atan2(lx, lz), yaw) : diff
  const seconds = Math.round(clamp(BODY.turnBase + Math.abs(led) * BODY.turnPerRad, BODY.turnMin, BODY.turnMax) * 100) / 100
  world.body = { ...world.body, yaw0: yaw, yaw1: yaw + led, t0: t, t1: t + seconds }
  emitEvent({ type: 'bodyTurn', yaw: yaw + led, seconds })
  // somebody keeps circling: the big turn comes with a side step towards where they are going
  if (Math.abs(led) >= BODY.walkTurnAngle && t >= BODY.walkFirstAt && t >= world.body.m1 + 2 && !plantedNow()) {
    const ax = -Math.sin(yaw + led)
    const az = -Math.cos(yaw + led)
    tryWalk(ax * BODY.walkTurnStep, az * BODY.walkTurnStep, living)
  }
}

// ---------------------------------------------------------------------------
// Attack director
// ---------------------------------------------------------------------------
/** Where the player will be `dt` seconds from now if they keep doing what they do: straight line or steady arc. */
function travel(tr: Track, dt: number): { dx: number; dz: number } {
  const w = tr.turn
  if (Math.abs(w) < 0.08) return { dx: tr.vx * dt, dz: tr.vz * dt }
  const sp = Math.hypot(tr.vx, tr.vz)
  const h0 = Math.atan2(tr.vx, tr.vz)
  const h1 = h0 + w * dt
  return { dx: (sp / w) * (Math.cos(h0) - Math.cos(h1)), dz: (sp / w) * (Math.sin(h1) - Math.sin(h0)) }
}

// ---- Phase 31 SIDE ARCS (balance.ts SIDE): what a neck can honestly reach with its mouth ----
/** Largest |bearing| of a world point: now and, while the body turns, at the end of that turn. */
function bearingWorst(p: V3): number {
  const nowB = Math.abs(bearingOf(p))
  if (T() >= world.body.t1) return nowB
  return Math.max(nowB, Math.abs(angleDiff(yawToFace(p, bodyPos()), world.body.yaw1)))
}
/** Side of the body a neck root is on (body-local x): -1 / +1, 0 = on the centre line. */
function sideOfRoot(h: HeadRecord): number {
  const dx = h.root.x - HYDRA.body.x
  return Math.abs(dx) <= SIDE.centreBand ? 0 : dx > 0 ? 1 : -1
}
/** Side of the body a world point is on: -1 / +1. */
const sideOfPoint = (p: V3): number => (worldToLocal(p).x - HYDRA.body.x > 0 ? 1 : -1)
/** May head `h` use a mouth attack (breath, bolt, shards, bite) on the world point `p`? */
function inArc(h: HeadRecord, p: V3, slack = 0): boolean {
  const rs = sideOfRoot(h)
  const max = rs === 0 ? SIDE.centreMax : sideOfPoint(p) === rs ? SIDE.sameMax : SIDE.oppMax
  return bearingWorst(p) <= max + slack
}
/** A segment below BAL.woundedFrac of its durability: the head carries itself carefully (S6). */
function wounded(h: HeadRecord): boolean {
  for (let i = 0; i < h.segCount; i++) if (h.segHp[i] < h.segMax[i] * BAL.woundedFrac) return true
  return false
}

/** Ground point (WORLD) this head can bite when it goes for `target`, or null when out of reach. */
function biteAim(h: HeadRecord, target: PlayerRecord, tr: Track): V3 | null {
  const root = localToWorld(h.root)
  const reach = h.length * BAL.biteReach + BAL.biteHead * h.scale
  // Phase 31: the side arcs replace the old flat BAL.biteMaxBearing (a head on the far shoulder no longer bites across the body)
  const ok = (p: V3) => Math.hypot(p.x - root.x, root.y, p.z - root.z) <= reach && distXZ(p, root) >= BAL.biteMinXZ && inArc(h, p)
  // lead slightly, then lock: the point is final from here on
  const lead = clampToArenaNow({ x: target.pos.x + tr.vx * BAL.biteLead, y: 0, z: target.pos.z + tr.vz * BAL.biteLead }, 0.4)
  if (ok(lead)) return lead
  const feet = clampToArenaNow({ x: target.pos.x, y: 0, z: target.pos.z }, 0.4)
  return ok(feet) ? feet : null
}

/** Standing still next to a loose orb (absorbing, or just camping it). */
function isHarassed(p: PlayerRecord, tr: Track, t: number): boolean {
  if (tr.stillSince < 0 || t - tr.stillSince < BAL.harassAfter) return false
  for (const k in world.essences) {
    const e = world.essences[k]
    if (e.ownerId === '' && distXZ(e.pos, p.pos) <= BAL.harassRange) return true
  }
  return false
}

// ---- Phase 31 FLUID AGGRO: who a head watches / goes for (two or more living players only) ----
interface AggroCtx {
  maxTh: number
  /** Active heads watching each player, and the number of active heads. */
  watchers: Record<string, number>
  active: number
}
function aggroCtx(living: PlayerRecord[], ids: number[], t: number): AggroCtx {
  const c: AggroCtx = { maxTh: 0, watchers: {}, active: 0 }
  for (const p of living) c.maxTh = Math.max(c.maxTh, threatOf(p.id, t))
  for (const id of ids) {
    const h = world.heads[id]
    if (!h || !isActive(h)) continue
    c.active++
    if (h.targetId) c.watchers[h.targetId] = (c.watchers[h.targetId] ?? 0) + 1
  }
  return c
}
/** How much head `h` wants player `p` (index `pi` among the living, for the noise). Higher = more. */
function aggroScore(h: HeadRecord, p: PlayerRecord, pi: number, t: number, c: AggroCtx, noiseKey: number): number {
  let sc = AGGRO.wThreat * (threatOf(p.id, t) / Math.max(AGGRO.threatFloor, c.maxTh))
  const at = aimTracks[p.id]
  if (at && at.winding && t - at.at < 0.6) sc += AGGRO.winding
  const tr = trackOf(p.id)
  if (isHarassed(p, tr, t)) sc += AGGRO.harass
  sc += AGGRO.close * Math.max(0, 1 - distXZ(p.pos, bodyPos()) / AGGRO.closeRange)
  if (inArc(h, p.pos)) {
    sc += AGGRO.inArc
    if (sideOfRoot(h) === sideOfPoint(p.pos)) sc += AGGRO.sameSide
    if (biteAim(h, p, tr)) sc += AGGRO.bite
  } else sc += AGGRO.outOfArc
  const mine = p.id === h.targetId
  if (mine) sc += AGGRO.stick
  // the others already on this player: two equal threats get split, one clear threat still draws everybody
  if (c.active > 1) sc -= (AGGRO.crowd * ((c.watchers[p.id] ?? 0) - (mine ? 1 : 0))) / (c.active - 1)
  return sc + AGGRO.noise * hash01(h.id * 911 + pi * 131 + S().id, noiseKey)
}
/** Staggered: each head reconsiders who it watches every ~1-1.5 s (never all in one tick) and when its attack ends. */
function updateWatch(living: PlayerRecord[], ids: number[], t: number, c: AggroCtx) {
  let switched = false
  for (const id of ids) {
    const h = world.heads[id]
    if (!h || !isActive(h)) continue
    let w = watch[id]
    if (!w) w = watch[id] = { next: t + (AGGRO.evalMin + AGGRO.evalRange) * hash01(id * 37 + S().id, 5), since: t }
    const cur = world.players[h.targetId]
    const curOk = !!cur && cur.joined && cur.alive
    if (curOk) {
      if (t < w.next || switched) continue
      // in the middle of its own attack it keeps looking at what it attacks (checked again every tick: the moment
      // the strike is over it may turn away)
      if (h.state === 'ATTACKING' && world.attacks[h.attackId]?.kind !== 'guard') continue
    }
    w.next = t + AGGRO.evalMin + AGGRO.evalRange * hash01(id * 53 + S().id, Math.floor(t * 1000))
    let best: PlayerRecord | null = null
    let bestSc = -1e9
    const key = Math.floor(t * 1000)
    for (let i = 0; i < living.length; i++) {
      const sc = aggroScore(h, living[i], i, t, c, key)
      if (sc > bestSc) {
        bestSc = sc
        best = living[i]
      }
    }
    if (!best || best.id === h.targetId) continue
    // hysteresis: the stick bonus is the margin; a fresh target is kept minHold s while this head can still reach it
    if (curOk && t - w.since < AGGRO.minHold && inArc(h, cur.pos)) continue
    if (curOk) {
      c.watchers[cur.id] = Math.max(0, (c.watchers[cur.id] ?? 1) - 1)
      switched = true
    }
    c.watchers[best.id] = (c.watchers[best.id] ?? 0) + 1
    h.targetId = best.id
    w.since = t
  }
}

/** Phase 31 (S4): session time at which the stomp ring has passed this player (standing, or running away from it). */
function ringPassAt(a: AttackRecord, p: PlayerRecord, tr: Track): number {
  const W = HYDRA.stomp
  const dx = p.pos.x - a.targetPos.x
  const dz = p.pos.z - a.targetPos.z
  const d = Math.hypot(dx, dz)
  const away = d > 0.5 ? Math.max(0, (tr.vx * dx + tr.vz * dz) / d) : 0
  return stompSlamAt(a) + Math.min((d + W.waveWidth) / Math.max(1, W.waveSpeed - away), (W.waveMax + W.waveWidth) / W.waveSpeed)
}

// ---------------------------------------------------------------------------
// Phase 33 CLOSE QUARTERS: the body answers a player who hugs it (balance.CLOSE)
// ---------------------------------------------------------------------------
/** Metres between a world point and the body's ellipse (0 inside), about. */
function bodyGap(p: V3): number {
  const l = worldToLocal(p)
  const dx = l.x - HYDRA.body.x
  const dz = l.z - HYDRA.body.z
  const d = Math.hypot(dx / HYDRA.bodyRadiusX, dz / HYDRA.bodyRadiusZ)
  return d <= 1 ? 0 : (Math.hypot(dx, dz) * (d - 1)) / d
}
/** The claw is ready for this player: the heads leave them to it for a moment (so the two never pile up). */
const clawWaiting = (p: PlayerRecord, t: number) => isClose(p, t) && t >= CLOSE.firstAt && t >= clawReadyAt && t >= world.body.t1 && t >= world.body.m1 && !stompRec() && (clawAim(p, 1) !== null || clawAim(p, -1) !== null)
const isClose = (p: PlayerRecord, t: number) => CLOSE.enabled && (closeSince[p.id] ?? -1) >= 0 && t - closeSince[p.id] >= CLOSE.after
const tooNear = (kind: AttackKind, p: V3) => distXZ(p, bodyPos()) < (BREATH_MIN[kind] ?? 0)
/** Where the front foot of `side` (-1 / +1, body-local x) would slam for this player, or null when it cannot reach. */
function clawAim(p: PlayerRecord, side: number): V3 | null {
  const tr = trackOf(p.id)
  const C = HYDRA.claw
  const foot = localToWorld({ x: HYDRA.body.x + side * C.footX, y: 0, z: C.footZ })
  const dx = p.pos.x + tr.vx * CLOSE.lead - foot.x
  const dz = p.pos.z + tr.vz * CLOSE.lead - foot.z
  const d = Math.hypot(dx, dz)
  if (d > C.reach + C.radius * 0.8) return null
  const k = d > C.reach ? C.reach / d : 1
  return clampToArenaNow({ x: foot.x + dx * k, y: 0, z: foot.z + dz * k }, 0.2)
}
function stepClose(living: PlayerRecord[]) {
  const s = S()
  const t = s.time
  if (!CLOSE.enabled) return
  for (const p of living) {
    if (bodyGap(p.pos) <= CLOSE.range && Math.abs(bearingOf(p.pos)) <= CLOSE.maxBearing) {
      if ((closeSince[p.id] ?? -1) < 0) closeSince[p.id] = t
    } else closeSince[p.id] = -1
  }
  if (t < CLOSE.firstAt || t < clawReadyAt || t < rageHoldUntil || t < world.body.t1 || t < world.body.m1 || stompRec() || stompDue(t)) return
  for (const k in world.attacks) if (world.attacks[k].headId === 0) return // one body attack at a time
  const spec = ATTACKS.claw
  const lands = t + spec.windup + HYDRA.claw.slamAt
  for (const p of living) {
    if (!isClose(p, t)) continue
    let clash = false
    for (const k in world.attacks) {
      const a = world.attacks[k]
      if (a.interruptedAt > 0 || a.kind === 'guard' || a.targetId !== p.id || !isDirectSeed(a.seed)) continue
      if (Math.abs(a.start + impactDelay(a.kind, a.windup, a.active) - lands) < CLOSE.separation) clash = true
    }
    if (clash) continue
    const near = sideOfPoint(p.pos)
    let side = near
    let tp = clawAim(p, near)
    if (!tp) {
      side = -near
      tp = clawAim(p, side)
    }
    if (!tp) continue
    const rnd = (hash01(s.nextAttackId * 71 + s.id, Math.floor(t * 1000)) * 0x3fffffff) | 0
    const rec: AttackRecord = {
      id: s.nextAttackId++,
      headId: 0,
      kind: 'claw',
      element: 'fire',
      targetId: p.id,
      targetPos: { x: Math.round(tp.x * 100) / 100, y: 0, z: Math.round(tp.z * 100) / 100 },
      start: t,
      windup: spec.windup,
      active: spec.active,
      recover: spec.recover,
      seed: (rnd & ~3) | 1 | (side > 0 ? 2 : 0),
      interruptedAt: 0,
      cut: 0
    }
    world.attacks[rec.id] = rec
    clawReadyAt = t + spec.windup + spec.active + CLOSE.cooldown[Math.min(3, rageLevel())] * lateOf(LATE.claw) * (inOpening() ? CLOSE.openingFactor : 1)
    emitEvent({ type: 'attackStart', attackId: rec.id, headId: 0, kind: 'claw' })
    return
  }
}
/** Phase 33: a whole bloodline was sealed for good: the body rears and roars (view), no new attack meanwhile, the next stomp comes soon. */
function stepRage() {
  const t = T()
  const r = rageLevel()
  const fresh = rageSeen < 0 || r > rageSeen
  if (rageSeen >= 0 && r > rageSeen && r < 3 && RAGE.enabled) {
    rageHoldUntil = t + HYDRA.rageSeconds
    // every head breaks off what it was doing and joins the roar; the next stomp follows 4-6 s after it
    if (!stompRec()) endAttacks()
    if (stompReadyAt > 0) stompReadyAt = clamp(stompReadyAt, t + HYDRA.rageSeconds + 4, t + HYDRA.rageSeconds + 6)
  }
  rageSeen = r
  // Phase 35: the last stand begins (once per battle): roar, then a stomp soon
  if (LATE.enabled && !lastStand && fresh && lateStage() === 2) lastStand = true // a new host / the rage roar of this very moment stands for it
  else if (LATE.enabled && !lastStand && lateStage() === 2 && t >= rageHoldUntil && !stompRec()) {
    lastStand = true
    if (!stompRec()) endAttacks()
    rageHoldUntil = t + HYDRA.rageSeconds
    if (stompReadyAt > 0) stompReadyAt = clamp(stompReadyAt, t + HYDRA.rageSeconds + 3, t + HYDRA.rageSeconds + 5)
  }
}

function director(living: PlayerRecord[]) {
  const s = S()
  const t = s.time
  // heads keep watching somebody
  const ids = sortedHeadIds()
  const solo = living.length <= 1
  const ctx = solo ? null : aggroCtx(living, ids, t)
  if (ctx) updateWatch(living, ids, t, ctx)
  else
    for (const id of ids) {
      const h = world.heads[id]
      if (!isActive(h)) continue
      const cur = world.players[h.targetId]
      if (living.length === 0) h.targetId = ''
      else if (!cur || !cur.joined || !cur.alive) h.targetId = living[h.id % living.length].id
    }
  if (living.length === 0) return
  // Phase 30: no head starts an attack while the body rears up / the ring is still near, nor once a stomp is due
  // (the silence before it is part of the tell)
  if (stompQuiet(t) || stompDue(t) || t < rageHoldUntil) return
  const stomp = stompRec()

  // Phase 31c: with one bloodline left the heads that remain fight like a bigger hydra (balance.RAGE.bandShift)
  const b = Math.min(3, band(s.activeHeads) + rageOf(RAGE.bandShift))
  // opening: until the first original falls (or openingSeconds pass) the hydra only probes
  let bi = 0
  for (let i = 0; i < TEMPO.budgetFrom.length; i++) if (s.activeHeads >= TEMPO.budgetFrom[i]) bi = i
  // Phase 35: until the first original is cut (at most TEMPO.learnSeconds) two heads attack at once, not three
  const budget = s.originalsSevered.length === 0 && t < TEMPO.learnSeconds ? Math.min(TEMPO.learnBudget, s.activeHeads) : TEMPO.budget[bi] + (s.activeHeads >= 3 ? BAL.budgetByPlayers[s.playerCount] ?? 0 : 0)
  const maxBreaths = TEMPO.breaths[s.activeHeads >= 7 ? 1 : 0]
  let breaths = 0
  let running = 0
  let lastStart = -1e9
  const aimed: Record<string, number> = {}
  const onTarget: Record<string, number> = {}
  const strikeTimes: Record<string, number[]> = {}
  const kindsOn: Record<string, AttackKind[]> = {}
  const modesOn: Record<string, string[]> = {}
  /** S5: the one bite that is winding up on each player (twin bite), and how many bites are on them. */
  const biteOn: Record<string, AttackRecord> = {}
  const bitesOn: Record<string, number> = {}
  for (const k in world.attacks) {
    const a = world.attacks[k]
    if (a.kind === 'claw' && t < a.start + a.windup + a.active) (strikeTimes[a.targetId] ??= []).push(a.start + a.windup + HYDRA.claw.slamAt)
    if (a.headId === 0 || a.kind === 'guard') continue // the tail is the body's own business; a guard is no attack (no budget, no start gap)
    lastStart = Math.max(lastStart, a.start)
    if (a.interruptedAt > 0 || t >= a.start + a.windup + a.active) continue
    running++
    if (BREATH_MIN[a.kind] !== undefined) breaths++
    onTarget[a.targetId] = (onTarget[a.targetId] ?? 0) + 1
    if (isDirectSeed(a.seed)) {
      aimed[a.targetId] = (aimed[a.targetId] ?? 0) + 1
      ;(strikeTimes[a.targetId] ??= []).push(a.start + impactDelay(a.kind, a.windup, a.active))
      ;(modesOn[a.targetId] ??= []).push(aimModes[a.id] ?? 'feet')
    }
    ;(kindsOn[a.targetId] ??= []).push(a.kind)
    if (a.kind === 'bite') {
      bitesOn[a.targetId] = (bitesOn[a.targetId] ?? 0) + 1
      biteOn[a.targetId] = a
    }
  }
  if (running >= budget) return
  const turning = t < world.body.t1
  const walking = t < world.body.m1 // the body plants itself for bites and breaths: none start while it walks
  const harass: Record<string, boolean> = {}
  /** Phase 31 flank pressure: side (+1 / -1) of a player who stands at the flank (outside the deadzone, not yet behind), else 0. */
  const flank: Record<string, number> = {}
  let anyHarass = false
  for (const p of living) {
    harass[p.id] = isHarassed(p, trackOf(p.id), t) && (aimed[p.id] ?? 0) === 0
    if (harass[p.id]) anyHarass = true
    const ab = Math.abs(bearingOf(p.pos))
    flank[p.id] = ab > BODY.deadzone && ab <= HYDRA.rearAngle ? sideOfPoint(p.pos) : 0
  }
  // S5 TWIN BITE (a rare set piece): one bite is winding up on a player, a head on the OTHER side can reach them too
  // and starts its own bite TWIN.gapMin..gapMax s later (its own lock point, its own tell). See TWIN in balance.ts.
  let twinFor = ''
  if (TWIN.enabled && s.activeHeads >= TWIN.minHeads && t >= twinReadyAt && !turning && !walking && !turnPending) {
    for (const p of living) {
      const fb = biteOn[p.id]
      if (!fb || bitesOn[p.id] !== 1 || (aimed[p.id] ?? 0) >= BAL.maxAimedByHeads[b]) continue
      if (t - fb.start < TWIN.gapMin || t - fb.start > TWIN.gapMax || t >= fb.start + fb.windup) continue
      twinFor = p.id
      why('twin: window')
      break
    }
  }
  const combo = comboUntil > t && !!world.players[comboTarget]
  const quick = combo || anyHarass
  let anyClose = false
  for (const p of living) if (isClose(p, t)) anyClose = true
  if (twinFor === '' && t - lastStart < TEMPO.gap) return

  const cands: { h: HeadRecord; at: number; pri: boolean }[] = []
  for (const id of ids) {
    const h = world.heads[id]
    if (h.state !== 'ALIVE' || h.staggerUntil > t || guardPending(h.id)) continue
    if (twinFor !== '') {
      // only a head from the other side of the first one, nearly ready, joins a twin bite
      const first = world.heads[biteOn[twinFor].headId]
      if (!first || sideOfRoot(h) === sideOfRoot(first) || h.nextAttackAt - TWIN.haste > t) continue
      cands.push({ h, at: h.nextAttackAt, pri: false })
      continue
    }
    // a head on the side of a target that stands at the flank goes first, and a little early
    const wt = world.players[h.targetId]
    const pri = AGGRO.flankHaste && !!wt && (flank[wt.id] ?? 0) !== 0 && sideOfRoot(h) === flank[wt.id]
    if (h.nextAttackAt <= t || ((quick || pri || anyClose) && h.nextAttackAt - BAL.haste <= t)) cands.push({ h, at: h.nextAttackAt, pri })
  }
  cands.sort((x, y) => (x.pri === y.pri ? 0 : x.pri ? -1 : 1) || x.at - y.at || x.h.id - y.h.id)
  if (twinFor !== '') {
    // one roll per first bite (the same answer on every tick of its window); it is a set piece, not a habit
    if (hash01(biteOn[twinFor].id * 61 + s.id, Math.floor(biteOn[twinFor].start * 1000)) >= TWIN.chance) {
      twinReadyAt = t + TWIN.gapMax
      why('twin: roll failed')
      return
    }
    if (cands.length === 0) return why('twin: no head of the other side ready')
  }

  for (const c of cands) {
    const h = c.h
    const attackId = s.nextAttackId
    const rng = seeded((Math.imul(s.id + 11, 7919) ^ Math.imul(attackId, 104729) ^ Math.imul(h.id, 2654435)) >>> 0)
    // Phase 31 target: one living player = that player (unchanged). More: the player this head wants most (threat,
    // reach, what it already watches: aggroScore), then the others in that order when the fairness rules below
    // (kinds, strike separation, arcs) leave no room on the first. All heads MAY go for one player.
    let order: PlayerRecord[]
    if (twinFor !== '') {
      rng()
      order = [world.players[twinFor]]
    } else if (!ctx) {
      rng()
      order = living
    } else {
      const key = attackId * 7 + 3
      order = living
        .map((p, i) => ({ p, sc: aggroScore(h, p, i, t, ctx, key) + (harass[p.id] || (combo && p.id === comboTarget) ? AGGRO.opportunity : 0) - ((aimed[p.id] ?? 0) >= BAL.maxAimedByHeads[b] ? AGGRO.saturated : 0) }))
        .sort((x, y) => y.sc - x.sc || (x.p.id < y.p.id ? -1 : 1))
        .map((x) => x.p)
    }
    for (const target of order) {
      const twin = twinFor !== ''
      const followUp = combo && target.id === comboTarget
      const pri = c.pri && target.id === h.targetId
      // a head pulled forward before its cooldown ended only acts for the reason it was pulled
      const near = isClose(target, t)
      if (near && clawWaiting(target, t)) continue
      if (c.at > t && !followUp && !harass[target.id] && !pri && !twin && !near) continue
      const tr = trackOf(target.id)
      const speed = Math.hypot(tr.vx, tr.vz)
      const moving = speed >= BAL.stillSpeed
      let direct = (aimed[target.id] ?? 0) < BAL.maxAimedByHeads[b]
      // combo opener: a quiet moment starts with an area denial on the path, the direct attack follows quickly
      let opener = false
      if (!twin && direct && !near && !followUp && !harass[target.id] && (onTarget[target.id] ?? 0) === 0 && s.activeHeads >= 2 && rng() < BAL.comboChance) {
        direct = false
        opener = true
      }
      // kind
      const pair = KIND_OF[h.element]
      const busy = kindsOn[target.id] ?? []
      let kind: AttackKind | '' = ''
      let tp: V3 | null = null
      if (direct && !turning && !walking && !turnPending && (twin || busy.indexOf('bite') < 0)) {
        const bp = biteAim(h, target, tr)
        // flank pressure: the near-side head bites when in reach. S6: a wounded head keeps its skull out of it.
        const chance = twin ? 1 : (pri || !moving ? BAL.biteChanceStill : BAL.biteChance) * (wounded(h) && !near ? BAL.woundedBite : 1) * (near ? 2 : 1)
        if (bp && rng() < chance) {
          kind = 'bite'
          tp = bp
        }
      }
      if (twin && kind !== 'bite') {
        why('twin: out of reach')
        continue
      }
      // Phase 31 side arcs: a mouth attack only where this neck can honestly point its mouth
      const mouthOk = inArc(h, target.pos)
      if (kind === '') {
        if (h.specialty === 'A') kind = pair.A
        else if (h.specialty === 'B') kind = pair.B
        else {
          kind = rng() < 0.5 ? pair.A : pair.B
          if (busy.indexOf(kind) >= 0) kind = kind === pair.A ? pair.B : pair.A
          // not allowed there: the other kind of its pair if that one is (fire: the bomb, storm: the sky strike)
          if (MOUTH_KIND[kind] && !mouthOk) {
            const o = kind === pair.A ? pair.B : pair.A
            if (!MOUTH_KIND[o]) kind = o
          }
        }
      }
      // Phase 34: one long breath at a time (two from 7 heads on): the other heads use what leaves the floor open
      if (kind !== 'bite' && BREATH_MIN[kind] !== undefined && breaths >= maxBreaths) {
        if (h.specialty !== 'both') continue
        kind = pair.B
        if (MOUTH_KIND[kind] && !mouthOk) continue
      }
      // Phase 33: too close to the body for an honest jet -> the other kind of its pair, else another head goes
      if (kind !== 'bite' && tooNear(kind, target.pos)) {
        if (h.specialty !== 'both') continue
        kind = pair.B
        if (MOUTH_KIND[kind] && !mouthOk) continue
      }
      if (c.at > t && near && kind !== 'bite' && !followUp && !harass[target.id] && !pri && !twin) continue // pulled forward only for the bite
      if (walking && ATTACKS[kind].planted) {
        if (h.specialty !== 'both') continue
        kind = kind === pair.A ? pair.B : pair.A
        if (ATTACKS[kind].planted || tooNear(kind, target.pos)) continue
      }
      if (kind !== 'bite' && MOUTH_KIND[kind] && !mouthOk) continue // out of this head's arc: another head (or another target) goes
      if (!twin && busy.indexOf(kind) >= 0) continue // the same hazard twice on one player is unreadable: let another head go
      const spec = ATTACKS[kind]
      const slowed = h.slowUntil > t
      const windup = Math.round(Math.max(BAL.windupFloor, spec.windup * (1 - BAL.windupPerGen * h.generation) * (h.generation === 0 ? rageOf(RAGE.windup) : 1)) * (slowed ? BAL.slowFactor : 1) * 1000) / 1000
      const active = h.generation === 0 && spec.activeOriginal !== undefined ? spec.activeOriginal : spec.active
      const recover = Math.round(spec.recover * (slowed ? BAL.slowRecoverFactor : 1) * 1000) / 1000
      const impact = impactDelay(kind, windup, active)
      // Phase 31 (S4): nothing starts to hurt this player before the stomp ring has passed them by STOMP.ringClear
      if (stomp && t + windup < ringPassAt(stomp, target, tr) + STOMP.ringClear) continue
      if (direct) {
        let clash = false
        for (const k in world.attacks) {
          const ca = world.attacks[k]
          if (ca.kind === 'claw' && ca.targetId === target.id && Math.abs(ca.start + ca.windup + HYDRA.claw.slamAt - (t + impact)) < CLOSE.separation) clash = true
        }
        for (const st of strikeTimes[target.id] ?? []) if (Math.abs(st - (t + impact)) < (twin ? Math.max(BAL.strikeSeparation, TWIN.gapMin) : BAL.strikeSeparation)) clash = true
        if (clash) continue
      }
      // aim
      let mode: 'feet' | 'lead' | 'cut' = 'feet'
      if (tp) mode = 'lead'
      else {
        tp = { x: target.pos.x, y: 0, z: target.pos.z }
        if (direct) {
          // the bolt leads on the victim's own client (it tracks until the lock), everything else leads here
          let lead = moving
          if (lead && kind !== 'boltShot') {
            const others = modesOn[target.id] ?? []
            // two direct attacks on one player cover different answers: "keeps running" and "stops"
            lead = others.indexOf('lead') >= 0 ? rng() < 0.25 : others.indexOf('feet') >= 0 ? true : rng() < BAL.leadChance
            if (lead) {
              const f = BAL.leadMin + rng() * (BAL.leadMax - BAL.leadMin)
              const tv = travel(tr, impact * f)
              let dx = tv.dx
              let dz = tv.dz
              const d = Math.hypot(dx, dz)
              if (d > BAL.leadCap) {
                dx *= BAL.leadCap / d
                dz *= BAL.leadCap / d
              }
              tp = { x: tp.x + dx, y: 0, z: tp.z + dz }
            }
          }
          mode = lead ? 'lead' : 'feet'
        } else if (moving) {
          // path cut-off: beyond the predicted position, on the line the player is running along
          const ahead = BAL.cutAheadMin + rng() * (BAL.cutAheadMax - BAL.cutAheadMin)
          const tv = travel(tr, impact + ahead / speed)
          const d = Math.hypot(tv.dx, tv.dz) || 1
          const k = Math.min(1, (BAL.leadCap + BAL.cutAheadMax) / d)
          tp = { x: tp.x + tv.dx * k, y: 0, z: tp.z + tv.dz * k }
          mode = 'cut'
        } else {
          const ang = rng() * Math.PI * 2
          const r = BAL.areaOffsetMin + rng() * (BAL.areaOffsetMax - BAL.areaOffsetMin)
          tp = { x: tp.x + Math.cos(ang) * r, y: 0, z: tp.z + Math.sin(ang) * r }
          mode = 'cut'
        }
        const minR = BREATH_MIN[kind]
        if (minR !== undefined) {
          // a lead / cut-off may not bring the jet back under the necks
          const bc = bodyPos()
          const d = Math.hypot(tp.x - bc.x, tp.z - bc.z)
          if (d < minR && d > 0.1) tp = { x: bc.x + ((tp.x - bc.x) * minR) / d, y: 0, z: bc.z + ((tp.z - bc.z) * minR) / d }
        }
        tp = clampToArenaNow(tp, 0.5)
        // the hazard point itself must be inside the arc too (a lead / cut-off can run round the body): else fall
        // back to the player's own position, which is inside it
        if (MOUTH_KIND[kind] && !inArc(h, tp, SIDE.aimSlack)) {
          tp = clampToArenaNow({ x: target.pos.x, y: 0, z: target.pos.z }, 0.5)
          if (direct) mode = 'feet'
        }
      }
      // seed: random bits + the aiming decisions every client needs (see balance.ts "Seed layout")
      let seed = (((rng() * 0x3fffffff) | 0) & ~SEED_FIXED_MASK) | (direct ? 1 : 0)
      if (moving) seed |= 8 | packHeading(tr.vx, tr.vz)
      {
        // sweeping hazards (fire breath, shard fan) run AGAINST the player's sideways motion as seen from the body
        const fx = tp.x - HYDRA.body.x
        const fz = tp.z - HYDRA.body.z
        const fl = Math.hypot(fx, fz) || 1
        const lateral = (tr.vx * -fz + tr.vz * fx) / fl
        if (moving && Math.abs(lateral) > 1 ? lateral < 0 : rng() < 0.5) seed |= 4
      }
      const rec: AttackRecord = {
        id: attackId,
        headId: h.id,
        kind,
        element: h.element,
        targetId: target.id,
        targetPos: tp,
        start: t,
        windup,
        active,
        recover,
        seed,
        interruptedAt: 0,
        cut: 0
      }
      h.poise = 0
      s.nextAttackId++
      world.attacks[rec.id] = rec
      aimModes[rec.id] = mode
      h.attackId = rec.id
      h.targetId = target.id
      if (watch[h.id]) watch[h.id].since = t
      setState(h, 'ATTACKING')
      if (twin) {
        twinReadyAt = t + TWIN.cooldown
        why('twin: BITE')
      }
      if (opener) {
        comboUntil = t + BAL.comboWindow
        comboTarget = target.id
      } else if (followUp) comboUntil = 0
      emitEvent({ type: 'attackStart', attackId: rec.id, headId: h.id, kind })
      return // one new attack per tick
    }
  }
}

// ---------------------------------------------------------------------------
// Phase 30 TITAN STOMP (the body, headId 0). Everything a client needs is in the AttackRecord: timing by
// neckMath.stompLift / stompWaveRadius, ring centre = targetPos. The damage is judged on every client for its own
// player (attacks/hazards.ts). Only `stompReadyAt` is module state (re-planned after a hand-over).
// ---------------------------------------------------------------------------
/** The stomp record that is alive (wind-up .. end of the recovery), or null. */
function stompRec(): AttackRecord | null {
  for (const k in world.attacks) if (world.attacks[k].kind === 'stomp') return world.attacks[k]
  return null
}
const stompSlamAt = (a: AttackRecord) => a.start + a.windup + HYDRA.stomp.slamAt
/** Rearing up, or the ring has not yet run STOMP.quietRing metres: heads start nothing, nothing guards. */
function stompQuiet(t: number): boolean {
  const a = stompRec()
  return !!a && t < stompSlamAt(a) + STOMP.quietRing / HYDRA.stomp.waveSpeed
}
/** Session time at which the ring (its whole band) has passed a player who stands where `id` stands now. */
function ringPassedAt(a: AttackRecord, id: string): number {
  const W = HYDRA.stomp
  const p = world.players[id]
  const d = p ? Math.hypot(p.pos.x - a.targetPos.x, p.pos.z - a.targetPos.z) : 0
  return stompSlamAt(a) + (Math.min(d, W.waveMax) + W.waveWidth) / W.waveSpeed
}
/**
 * The counter window of player `id`: from the slam until STOMP.counterAfterRing after the ring has passed THAT
 * player (Phase 31b: it used to be 2.2 s from the slam for everybody, and the ring needs 1.3-2.2 s to reach a
 * player 12-20 m away). Every neck that player hits counts as exposed, and nothing guards against them.
 */
function stompCounter(id: string, t: number): boolean {
  const a = stompRec()
  return !!a && t >= stompSlamAt(a) && t < ringPassedAt(a, id) + STOMP.counterAfterRing
}
const inOpening = () => S().originalsSevered.length === 0 && T() < BAL.openingSeconds
/** A stomp is planned and its time has come (it starts at the first clean moment). */
function stompDue(t: number): boolean {
  return STOMP.enabled && stompReadyAt >= 0 && t >= stompReadyAt && !inOpening() && !stompRec()
}
function stompCooldown(): number {
  const s = S()
  return rageOf(RAGE.stomp) * lateOf(LATE.stomp) * STOMP.cooldownByHeads[band(s.activeHeads)] + STOMP.cooldownRange * hash01(s.nextAttackId * 53 + s.id, Math.floor(s.time * 1000))
}
function stepStomp(living: PlayerRecord[]) {
  const s = S()
  const t = s.time
  if (!STOMP.enabled || living.length === 0) return
  const running = stompRec()
  if (running) {
    // (also after a hand-over) the next one is counted from the end of this one
    if (stompReadyAt < attackEnd(running)) stompReadyAt = attackEnd(running) + stompCooldown()
    return
  }
  if (inOpening()) {
    stompReadyAt = -1
    return
  }
  if (stompReadyAt < 0) {
    // first plan of this session: firstAt, and not right after the opening ended; a new host mid-fight waits a while
    stompReadyAt = Math.round(Math.max(STOMP.firstAt, t + (t > STOMP.firstAt + 20 ? STOMP.retry * 2 : STOMP.afterOpening)) * 100) / 100
    return
  }
  if (t < stompReadyAt || t < rageHoldUntil) return
  if (t - stompReadyAt > STOMP.maxHold) {
    stompReadyAt = t + STOMP.retry // no clean moment: the heads carry on, try again later
    return
  }
  // a clean moment: the body stands still and no hazard of any kind is in wind-up, in the air or striking
  if (t < world.body.t1 || t < world.body.m1) return
  for (const k in world.attacks) {
    const a = world.attacks[k]
    if (a.interruptedAt === 0 && t < a.start + a.windup + a.active) return
  }
  startStomp()
}
/** The TITAN STOMP record itself (stepStomp decided the moment; debug.stompNow forces one). */
function startStomp() {
  const s = S()
  const t = s.time
  const spec = ATTACKS.stomp
  // never interrupted (poise 0; the view ignores interruptedAt on a stomp)
  const c = localToWorld({ x: HYDRA.body.x, y: 0, z: STOMP.feetZ - STOMP.forward })
  const rec: AttackRecord = {
    id: s.nextAttackId++,
    headId: 0,
    kind: 'stomp',
    element: 'fire',
    targetId: '',
    targetPos: { x: Math.round(c.x * 100) / 100, y: 0, z: Math.round(c.z * 100) / 100 },
    start: t,
    windup: spec.windup,
    active: spec.active,
    recover: spec.recover,
    seed: (hash01(s.nextAttackId * 89 + s.id, Math.floor(t * 1000)) * 0x3fffffff) | 0,
    interruptedAt: 0,
      cut: 0
  }
  world.attacks[rec.id] = rec
  stompReadyAt = attackEnd(rec) + stompCooldown()
  emitEvent({ type: 'attackStart', attackId: rec.id, headId: 0, kind: 'stomp' })
}

// ---------------------------------------------------------------------------
// Phase 29 ELEMENTAL GUARD. The host only DECIDES: which head throws itself where, and when. The block is real
// collision on the shooter's client (the guarding head is drawn at the record's targetPos, slashes are tested
// against the drawn pose), so a guard that is late or in the wrong place simply does not block.
// Hand-over: the pending reactions (<= 0.3 s), the per-head guard cooldowns and the per-minute counter live in
// module state and are lost; a new host starts with all of them clear (worst case: up to GUARD.maxAtOnce guards
// right after the hand-over that the old host would have refused, then the caps count again). Running guards are
// AttackRecords and survive.
// ---------------------------------------------------------------------------
const guardPending = (headId: number) => pendingGuards.some((g) => g.g === headId)
const finite3 = (v: V3 | undefined): v is V3 => !!v && Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z)
/** A guard record that is on its way or holding (not drooping, not dropped). */
const guardUp = (a: AttackRecord, t: number) => a.kind === 'guard' && a.interruptedAt === 0 && t < a.start + a.windup + a.active
/** WORLD position of every stump that can be sealed now or soon. */
function pendingStumpPoints(): V3[] {
  const out: V3[] = []
  for (const k in world.heads) if (isPendingStump(world.heads[k])) out.push(stumpWorld(world.heads[k]))
  return out
}
/** Is `p` clear of every line "living player -> pending stump"? (A guard there can never be in the way of a seal.) */
function clearOfSeals(p: V3, stumps: V3[]): boolean {
  if (stumps.length === 0) return true
  for (const k in world.players) {
    const pl = world.players[k]
    if (!pl.joined || !pl.alive) continue
    const eye = { x: pl.pos.x, y: pl.pos.y + 1.4, z: pl.pos.z }
    for (const s of stumps) if (closestOnSegment(p, eye, s).dist < GUARD.stumpClear) return false
  }
  return true
}
/** Travel time of a guarding head over `d` metres, or -1 when that is too far to be worth it. */
function guardTravel(h: HeadRecord, d: number, t: number): number {
  const slow = h.slowUntil > t ? GUARD.slowTravel : 1
  const sec = Math.max(GUARD.travelMin, d / (GUARD.travelSpeed * Math.sqrt(h.speed))) * slow
  return sec > GUARD.travelMax * slow ? -1 : Math.round(sec * 1000) / 1000
}
/** May this head guard right now? (Free, rested, not wounded.) */
function canGuard(h: HeadRecord, t: number): boolean {
  if (h.state !== 'ALIVE' || h.staggerUntil > t || (guardReadyAt[h.id] ?? 0) > t || guardPending(h.id)) return false
  const floor = GUARD.minSegHp * S().hpScale
  for (let i = 0; i < h.segCount; i++) if (h.segHp[i] < floor || h.segHp[i] < h.segMax[i] * GUARD.minSegFrac) return false
  return true
}

/** A presence message carried the player's attack in progress. */
function noteAim(p: PlayerRecord, aim: PlayerAim) {
  const t = T()
  let tr = aimTracks[p.id]
  if (!tr) tr = aimTracks[p.id] = { winding: false, decided: false, eta: 0, at: t }
  const eta = Number.isFinite(aim.eta) ? aim.eta : 0
  if (!aim.winding) {
    tr.winding = false
    return
  }
  // a new wind-up: the first message after a pause, or the remaining time jumped back up (held LMB, no gap seen)
  if (!tr.winding || eta > tr.eta + 0.05 || t - tr.at > 1.5) tr.decided = false
  tr.winding = true
  tr.eta = eta
  tr.at = t
  if (!GUARD.enabled || S().phase !== 'FIGHT' || !p.joined || !p.alive) return
  if (stompQuiet(t) || stompCounter(p.id, t)) return why('stomp') // rearing up / this player's counter window: nothing guards
  if (!finite3(aim.from) || !finite3(aim.to)) return
  const dx = aim.to.x - aim.from.x
  const dy = aim.to.y - aim.from.y
  const dz = aim.to.z - aim.from.z
  const l = Math.hypot(dx, dy, dz)
  if (l < 0.5) return
  const dir = { x: dx / l, y: dy / l, z: dz / l }
  const from = aim.from
  const end = { x: from.x + dir.x * GUARD.pathLength, y: from.y + dir.y * GUARD.pathLength, z: from.z + dir.z * GUARD.pathLength }
  const stumps = pendingStumpPoints()
  const aimed = world.heads[aim.headId]
  let atStump = !!aimed && isPendingStump(aimed)
  for (const s of stumps) if (closestOnSegment(s, from, end).dist < GUARD.stumpClear) atStump = true
  if (atStump) {
    // sealing is never blocked: a guard that is up near this path gives way at once (it droops; no event)
    for (const k in world.attacks) {
      const a = world.attacks[k]
      if (!guardUp(a, t) || closestOnSegment(a.targetPos, from, end).dist >= GUARD.stumpClear) continue
      a.interruptedAt = t
      const g = world.heads[a.headId]
      if (g && g.attackId === a.id && g.state === 'ATTACKING') setState(g, 'RECOVERING')
    }
    pendingGuards = pendingGuards.filter((g) => closestOnSegment(g.p, from, end).dist >= GUARD.stumpClear)
    return why('stump on the path')
  }
  if (tr.decided) return
  why('wind-ups seen')
  const blade = p.element // host-authoritative (aim.el is not trusted)
  // Phase 30: the plain blade provokes a (rarer) guard too, but never in the first-timer opening
  if (blade === 'none' && (GUARD.plainFactor <= 0 || inOpening())) return why('plain blade')
  // --- limits (Phase 31b: checked BEFORE the path search below, which walks every living neck: with 48+ heads a
  // held burst must not pay for it five times a second once the caps are reached) ---
  guardTimes = guardTimes.filter((g) => t - g < 60)
  if (guardTimes.length >= GUARD.perMinute) return why('per-minute cap')
  let up = pendingGuards.length
  for (const k in world.attacks) if (guardUp(world.attacks[k], t)) up++
  if (up >= GUARD.maxAtOnce[S().activeHeads <= 6 ? 0 : 1]) return why('a guard is already up')
  // --- the head that would be hit ---
  let x: HeadRecord | null = null
  let sHit = 1e9
  const consider = (h: HeadRecord) => {
    let best = 1e9
    const hp = pose.headPos(h.id)
    if (hp) {
      const c = closestOnSegment(hp, from, end)
      if (c.dist <= pose.headRadius(h.id) + 0.8) best = c.t * GUARD.pathLength
    }
    for (const sm of pose.neckSamples(h.id)) {
      const c = closestOnSegment(sm.p, from, end)
      if (c.dist <= sm.r + 0.8) best = Math.min(best, c.t * GUARD.pathLength)
    }
    return best
  }
  // Phase 30: the head the slash would hit may be ANY head on the path. The one the crosshair is on comes first; if
  // that one is not worth shielding (the blade's own element: shrugged off anyway; drooping after its attack or lying
  // on the ground after a bite: the player's reward, never shielded) the next head on the path is looked at.
  const openOf = (h: HeadRecord) => h.state === 'RECOVERING' || (h.state === 'ATTACKING' && (biteDown(h) || (windingUp(h) !== null ? !GUARD.shieldWindup : !GUARD.shieldStrike)))
  const worth = (h: HeadRecord) => (h.element as BladeElement) !== blade && !openOf(h)
  const onPath: { h: HeadRecord; s: number }[] = []
  for (const id of sortedHeadIds()) {
    const h = world.heads[id]
    if (!isActive(h)) continue
    let sh = consider(h)
    if (sh > 1e8 && aimed && h.id === aimed.id) {
      // the shooter's pose differs a little from the host's: fall back to the closest approach to the head
      const c = closestOnSegment(headPosOf(h), from, end)
      if (c.dist <= 4) sh = c.t * GUARD.pathLength
    }
    if (sh < 1e8) onPath.push({ h, s: sh })
  }
  if (onPath.length === 0) return why('no head on the path')
  onPath.sort((u, v) => (aimed && u.h.id === aimed.id ? -1 : aimed && v.h.id === aimed.id ? 1 : u.s - v.s))
  for (const c of onPath) {
    if (!worth(c.h)) continue
    x = c.h
    sHit = c.s
    break
  }
  if (!x) return why((onPath[0].h.element as BladeElement) === blade ? 'target has the blade element' : 'target is open (droop / bite)')
  const xWinding = windingUp(x) !== null
  // --- who can get into the path, and where ---
  // Phase 30: a head of the blade's own element is the natural shield (it shrugs the blade off) and is always
  // preferred; when none of them is free and in reach any other free head may throw itself in (x otherFactor).
  let best: HeadRecord | null = null
  let bestP: V3 | null = null
  let bestSec = 1e9
  let bestSame = false
  for (const back of GUARD.standoff) {
    const s = sHit - back
    if (s < GUARD.minFromPlayer) continue
    const pt = { x: from.x + dir.x * s, y: from.y + dir.y * s, z: from.z + dir.z * s }
    if (pt.y < GUARD.minY || !clearOfSeals(pt, stumps)) continue
    for (const id of sortedHeadIds()) {
      const g = world.heads[id]
      const same = (g.element as BladeElement) === blade
      if (g.id === x.id || !canGuard(g, t) || (!same && GUARD.otherFactor <= 0)) continue
      if (dist(localToWorld(g.root), pt) > g.length * GUARD.reach + GUARD.reachHead * g.scale) continue
      const sec = guardTravel(g, dist(headPosOf(g), pt), t)
      if (sec < 0 || (bestSame && !same) || (bestSame === same && sec >= bestSec)) continue
      best = g
      bestP = pt
      bestSec = sec
      bestSame = same
    }
    if (best && bestSame) break
  }
  if (!best || !bestP) {
    // diagnosis only: is there a head of the blade's element at all, is it free, is it in reach?
    let any = 0
    let free = 0
    for (const id of sortedHeadIds()) {
      const g = world.heads[id]
      if (g.id === x.id || !isActive(g)) continue
      any++
      if (canGuard(g, t)) free++
    }
    return why(any === 0 ? 'no other head' : free === 0 ? 'other heads busy / wounded / on cooldown' : 'no free head reaches the path')
  }
  // one roll per wind-up
  tr.decided = true
  const tk = Math.floor(t * 1000)
  const roll = hash01(best.id * 131 + S().id * 7 + ++guardRolls, tk)
  const chance = GUARD.chanceByGen[Math.min(best.generation, GUARD.chanceByGen.length - 1)] * (blade === 'fire' ? GUARD.fireFactor : 1) * (xWinding ? GUARD.windupFactor : 1) * (bestSame ? 1 : blade === 'none' ? GUARD.plainFactor : GUARD.otherFactor) * (wounded(x) ? GUARD.woundedFactor : 1) // S6: the others shield a badly wounded head more readily
  if (roll >= chance) return why('roll failed')
  why('GUARD')
  guardTimes.push(t)
  guardReadyAt[best.id] = t + GUARD.cooldownMin + GUARD.cooldownRange * hash01(best.id * 29 + guardRolls, tk + 11)
  const delay = GUARD.delayMin + (GUARD.delayMax - GUARD.delayMin) * hash01(best.id * 17 + guardRolls, tk + 5)
  pendingGuards.push({ at: t + delay, g: best.id, x: x.id, by: p.id, p: { x: Math.round(bestP.x * 100) / 100, y: Math.round(bestP.y * 100) / 100, z: Math.round(bestP.z * 100) / 100 } })
}

/** The reaction delay is over: the neck starts to move (if the head is still free and there is still something to shield). */
function stepGuards() {
  if (pendingGuards.length === 0) return
  const s = S()
  const t = s.time
  const rest: typeof pendingGuards = []
  for (const pg of pendingGuards) {
    if (pg.at > t) {
      rest.push(pg)
      continue
    }
    const g = world.heads[pg.g]
    const x = world.heads[pg.x]
    if (!g || !x || g.state !== 'ALIVE' || !isActive(x) || stompQuiet(t) || stompCounter(pg.by, t)) continue
    if (!clearOfSeals(pg.p, pendingStumpPoints())) continue
    const windup = guardTravel(g, dist(headPosOf(g), pg.p), t)
    if (windup < 0) continue
    const rec: AttackRecord = {
      id: s.nextAttackId++,
      headId: g.id,
      kind: 'guard',
      element: g.element,
      targetId: pg.by,
      targetPos: pg.p,
      start: t,
      windup,
      active: GUARD.hold,
      recover: Math.round(GUARD.droop * (g.slowUntil > t ? BAL.slowRecoverFactor : 1) * 1000) / 1000,
      seed: x.id,
      interruptedAt: 0,
      cut: 0
    }
    world.attacks[rec.id] = rec
    g.attackId = rec.id
    g.poise = 0
    setState(g, 'ATTACKING')
    emitEvent({ type: 'attackStart', attackId: rec.id, headId: g.id, kind: 'guard' })
  }
  pendingGuards = rest
}

// ---------------------------------------------------------------------------
// Tick
// ---------------------------------------------------------------------------
/** HOST: advance the shared clock and the rules. */
export function tick(dt: number) {
  if (!(dt > 0)) return
  // smoothed frame time of this host (a paused tab counts as one second at most)
  {
    const raw = Math.min(dt, 1)
    dtAvg = dtAvg < 0 ? raw : dtAvg + (raw - dtAvg) * (1 - Math.exp(-raw / PERF_TAU))
  }
  if (dt > 0.25) dt = 0.25
  const s = S()
  // the clock runs in every phase (idle animation in the lobby, result screens); `endTime` keeps the result
  s.time += dt
  if (s.phase === 'HEART') stepHeartRite()
  if (s.phase !== 'FIGHT') return
  if (!stepHeads(dt)) return
  updateCounts()
  checkEnd()
  if (S().phase !== 'FIGHT') return
  const living = livingSorted()
  stepBody(living)
  stepRage()
  stepStomp(living)
  stepClose(living)
  stepGuards()
  director(living)
}

// ---------------------------------------------------------------------------
// Debug (host only)
// ---------------------------------------------------------------------------
export const debug = {
  /** seg: where to cut (default = the legacy fixed cut position). */
  severHead(headId: number, seg?: number) {
    const h = world.heads[headId]
    if (!h || !isActive(h) || S().phase !== 'FIGHT') return
    sever(h, world.local.id, seg === undefined ? defaultCutSeg(h) : seg)
    updateCounts()
  },
  giveEssence(playerId: string, element: BladeElement) {
    const p = world.players[playerId]
    if (!p) return
    if (element === 'none') {
      releaseEssence(p, 'swap')
      return
    }
    let e = Object.values(world.essences).find((x) => x.element === element && x.ownerId === '')
    if (!e) {
      const id = S().nextEssenceId++
      e = world.essences[id] = { id, element, headId: 0, pos: { x: ARENA.spawn.x, y: BAL.essenceHeight, z: ARENA.spawn.z + 4 }, ownerId: '' }
    }
    const old = p.essenceId ? world.essences[p.essenceId] : undefined
    if (old) old.ownerId = ''
    e.ownerId = playerId
    p.essenceId = e.id
    p.element = e.element
    if (old) emitEvent({ type: 'essenceReturned', essenceId: old.id, from: playerId, reason: 'swap' })
    p.awaken = 'none'
    emitEvent({ type: 'essenceAbsorbed', essenceId: e.id, by: playerId, element: e.element, returnedEssenceId: old ? old.id : 0, first: false, heal: 0, awaken: false })
    if (S().phase === 'HEART') stepHeartRite()
  },
  sealAll() {
    for (const id of sortedHeadIds()) {
      const h = world.heads[id]
      if (!isPendingStump(h)) continue
      setState(h, 'SEALED')
      h.forced = false
      h.sealedBy = world.local.id
      h.regenStart = 0
      h.regenEnd = 0
      emitEvent({ type: 'stumpSealed', headId: h.id, by: world.local.id, element: h.element, bladeElement: SEALED_BY[h.element], pos: stumpWorld(h) })
    }
    updateCounts()
    checkEnd()
  },
  /** DEBUG: a TITAN STOMP right now (every running attack is dropped first, so nothing else can hit meanwhile). */
  stompNow() {
    if (S().phase !== 'FIGHT' || stompRec()) return
    endAttacks()
    startStomp()
  },
  exposeHeart() {
    const s = S()
    if (s.phase !== 'FIGHT') return
    endAttacks()
    for (const id of sortedHeadIds()) {
      const h = world.heads[id]
      if (isActive(h) || isPendingStump(h)) {
        if (h.cutSeg < 0) setCut(h, defaultCutSeg(h))
        setState(h, 'SEALED')
        h.hp = 0
        h.forced = false
        h.regenStart = 0
        h.regenEnd = 0
      }
    }
    s.originalsSevered = [1, 2, 3]
    updateCounts()
    checkEnd()
  }
}
