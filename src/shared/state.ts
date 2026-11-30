// HYDRA - the shared world store, event bus, intent routing and the pose registry.
// OWNER: main agent only. No engine imports here, so it also runs in the headless harness.
//
// DATA FLOW
//   player code --submitIntent()--> [router] --> host: hostApply(intent, fromPlayerId)   (src/sim)
//                                      |           host mutates `world`, calls emitEvent()
//                                      '--> not host: net layer sends it to the host      (src/net)
//   host:   emitEvent() -> listeners run locally + event is kept in world.recent for the snapshot
//   client: net layer replaces world.* from the snapshot and calls deliverRemoteEvent() for new events
//   everyone: view / fx / ui / audio read `world` every frame and subscribe with onEvent()
//
// Without the net layer (or alone in the scene) this client is the host: everything works locally.
import { HYDRA, NECK, RULES, ELEMENTS, ELEMENT_BIT } from './config'
import { restPoint, restTangent, neckRadius, bodyYawAt, bodyPosAt, rotLocalToWorld, rotWorldToLocal, rotDir, clampToArena, angleDiff, yawToFace } from './neckMath'
import type {
  AttackRecord,
  BodyState,
  BladeElement,
  Element,
  EssenceRecord,
  FlyingProjectile,
  GameEvent,
  GameEventOf,
  GameEventType,
  HeadRecord,
  Intent,
  LocalState,
  PlayerRecord,
  SessionState,
  StampedEvent,
  V3
} from './types'

export interface World {
  session: SessionState
  /** Body yaw (host-authoritative, synced). Reset to all zeros on every new session. */
  body: BodyState
  /** Every head record of this session by id, including terminal ones (SPLIT trunks, SEALED stumps). */
  heads: Record<number, HeadRecord>
  /** Attacks that are still relevant (wind-up, strike or recovery). The host removes finished ones. */
  attacks: Record<number, AttackRecord>
  essences: Record<number, EssenceRecord>
  /** Players known to the host, by userId. */
  players: Record<string, PlayerRecord>
  /** Last events (host keeps ~40) so snapshots can carry them reliably. */
  recent: StampedEvent[]
  /** This client only. Never synced. */
  local: LocalState
}

export function freshSession(id: number): SessionState {
  return {
    id,
    phase: 'LOBBY',
    time: 0,
    originalsSevered: [],
    activeHeads: 0,
    peakHeads: 0,
    projectedHeads: 0,
    danger: 0,
    playerCount: 1,
    hpScale: 1,
    defeatReason: '',
    endTime: 0,
    nextHeadId: 1,
    nextEssenceId: 1,
    nextAttackId: 1,
    eventSeq: 0,
    heart: 0,
    heartBy: ['', '', ''],
    taken: {}
  }
}

/** Body at home, facing the spawn. The sim resets world.body to this on every new session. */
export function freshBody(): BodyState {
  return { yaw0: 0, yaw1: 0, t0: 0, t1: 0, x0: HYDRA.body.x, z0: HYDRA.body.z, x1: HYDRA.body.x, z1: HYDRA.body.z, m0: 0, m1: 0 }
}

export const world: World = {
  session: freshSession(0),
  body: freshBody(),
  heads: {},
  attacks: {},
  essences: {},
  players: {},
  recent: [],
  local: {
    id: '',
    name: '',
    joined: false,
    hp: RULES.playerMaxHp,
    maxHp: RULES.playerMaxHp,
    alive: true,
    respawnAt: 0,
    aimEssenceId: 0,
    absorbEssenceId: 0,
    absorbProgress: 0,
    atk: 'IDLE',
    atkT: 0,
    aimHeadId: 0,
    aimSeg: -1,
    hitMarkAt: -10,
    hitMarkKind: 'neck',
    isHost: true,
    peers: 1,
    awaken: 'none'
  }
}

// ---------------------------------------------------------------------------
// Body frame. Head geometry (root / dir / stump, restPoint, childGeometry) is BODY-LOCAL; these convert.
// ---------------------------------------------------------------------------
/** Current eased body yaw (radians). */
export const bodyYaw = () => bodyYawAt(world.body, world.session.time)
/** Current eased body centre on the ground (world). Use THIS, not HYDRA.body, for anything about where the body is now. */
export const bodyPos = (): V3 => bodyPosAt(world.body, world.session.time)
export const localToWorld = (p: V3): V3 => {
  const c = bodyPos()
  return rotLocalToWorld(p, bodyYaw(), c.x - HYDRA.body.x, c.z - HYDRA.body.z)
}
export const worldToLocal = (p: V3): V3 => {
  const c = bodyPos()
  return rotWorldToLocal(p, bodyYaw(), c.x - HYDRA.body.x, c.z - HYDRA.body.z)
}
export const dirToWorld = (d: V3): V3 => rotDir(d, bodyYaw())
export const dirToLocal = (d: V3): V3 => rotDir(d, -bodyYaw())
/** Unit vector the body faces right now (world). */
export const bodyFacing = (): V3 => rotDir({ x: 0, y: 0, z: -1 }, bodyYaw())
/** Ground point clamped into the arena and out of the (rotated) body. */
export const clampToArenaNow = (p: V3, pad = 1.5): V3 => {
  const c = bodyPos()
  return clampToArena(p, pad, bodyYaw(), c.x - HYDRA.body.x, c.z - HYDRA.body.z)
}
/** Signed angle (radians) from the body's facing to the world point: 0 = dead ahead, +-PI = directly behind. */
export const bearingOf = (p: V3): number => angleDiff(yawToFace(p, bodyPos()), bodyYaw())
/** True when the world point is in the hydra's rear sector (HYDRA.rearAngle). */
export const isBehind = (p: V3): boolean => Math.abs(bearingOf(p)) > HYDRA.rearAngle

// ---------------------------------------------------------------------------
// Selectors
// ---------------------------------------------------------------------------
/** Session time in seconds. Use this for every timer that must agree between clients. */
export const now = () => world.session.time
export const headList = (): HeadRecord[] => Object.values(world.heads)
export const essenceList = (): EssenceRecord[] => Object.values(world.essences)
export const playerList = (): PlayerRecord[] => Object.values(world.players)
export const attackList = (): AttackRecord[] => Object.values(world.attacks)

/** Can be hit by slashes on neck / head, counts as an active head. */
export function isActive(h: HeadRecord): boolean {
  return h.state === 'GROWING' || h.state === 'ALIVE' || h.state === 'ATTACKING' || h.state === 'RECOVERING'
}
/** A stump that will still split unless it is sealed. */
export function isPendingStump(h: HeadRecord): boolean {
  return h.state === 'SEVERED' || h.state === 'REGENERATING' || h.state === 'SPLITTING'
}
/**
 * Phase 27: damage multiplier of a living head's neck right now (the view shows it as opened, glowing scales).
 * 1 = normal; wind-up of an attack = 1.3 (also the window in which hits build the interrupt); RECOVERING = 1.5.
 */
export function exposureOf(h: HeadRecord): number {
  if (h.state === 'RECOVERING') return 1.5
  if (h.state === 'ATTACKING') {
    const a = world.attacks[h.attackId]
    if (a && a.kind === 'guard') return 1 // a travelling / bracing guard is not exposed; its droop (RECOVERING) is
    if (a && a.interruptedAt === 0 && world.session.time < a.start + a.windup) return 1.3
    // a bite / neck sweep that has landed lies on the ground: as exposed as a recovering neck
    if (a && a.interruptedAt === 0 && (a.kind === 'bite' || a.kind === 'neckSweep') && world.session.time >= a.start + a.windup + a.active * 0.35) return 1.5
  }
  return 1
}
/** A stump that a slash can seal right now (given the right element). */
export function isSealable(h: HeadRecord): boolean {
  return h.state === 'REGENERATING' && !h.forced
}
export const activeHeads = () => headList().filter(isActive)
export const pendingStumps = () => headList().filter(isPendingStump)
export function projectedHeadCount(): number {
  let n = 0
  for (const h of headList()) n += isActive(h) ? 1 : isPendingStump(h) ? 2 : 0
  return n
}
/** Regrowth progress 0..1 of a stump (0 when it is not regenerating). */
export function regenProgress(h: HeadRecord): number {
  if (h.state !== 'REGENERATING' || h.regenEnd <= h.regenStart) return h.state === 'SPLITTING' ? 1 : 0
  return Math.max(0, Math.min(1, (now() - h.regenStart) / (h.regenEnd - h.regenStart)))
}

/**
 * Phase 31b PROGRESS: how far one of the three bloodlines (lineage 1 fire, 2 frost, 3 storm) is from being sealed.
 *   'original' the original head still lives (nothing was cut yet)
 *   'open'     it was cut: `heads` living heads and `stumps` stumps (still going to split) remain
 *   'sealed'   nothing of it lives and nothing will regrow: this third of the hydra is done
 * All three 'sealed' = the heart is exposed.
 */
export interface LineageInfo {
  lineageId: number
  element: Element
  state: 'original' | 'open' | 'sealed'
  heads: number
  stumps: number
}
export function lineageInfo(lineageId: number): LineageInfo {
  let heads = 0
  let stumps = 0
  let original = false
  for (const k in world.heads) {
    const h = world.heads[k]
    if (h.lineageId !== lineageId) continue
    if (isActive(h)) {
      heads++
      if (h.generation === 0) original = true
    } else if (isPendingStump(h)) stumps++
  }
  const element = HYDRA.roots[lineageId]?.element ?? ELEMENTS[lineageId - 1] ?? 'fire'
  const state = original ? 'original' : heads + stumps > 0 ? 'open' : (world.session.originalsSevered ?? []).indexOf(lineageId) >= 0 ? 'sealed' : 'original'
  return { lineageId, element, state, heads, stumps }
}
/**
 * Phase 31b: the TECHNICAL ceiling of living heads for this battle (not a game rule: at the ceiling a stump waits).
 * 96 alone, 48 with two or more joined players (RULES.maxHeads / maxHeadsCoop).
 */
export const headCeiling = (): number => ((world.session.playerCount ?? 1) >= 2 ? RULES.maxHeadsCoop : RULES.maxHeads)
/**
 * Phase 31c RAGE: how many of the three bloodlines are sealed for good (0..3; 3 = the heart is exposed). The hydra
 * escalates with it (sim/balance RAGE: harder hits, denser rhythm) - visible, announced, tied to PROGRESS and never
 * to a player's health. Cached per session tick (it is asked for every hazard test).
 */
let rageAt = -1
let rageSid = -1
let rageValue = 0
export function rageLevel(): number {
  const s = world.session
  if (s.time === rageAt && s.id === rageSid) return rageValue
  rageAt = s.time
  rageSid = s.id
  let n = 0
  if (s.phase === 'FIGHT' || s.phase === 'HEART') for (let id = 1; id <= 3; id++) if (lineageInfo(id).state === 'sealed') n++
  rageValue = n
  return n
}
/** Phase 35 LAST STAND: 0 normal, 1 / 2 = the real end game (see sim/balance LATE). Derived from synced state only. */
export function lateStage(): 0 | 1 | 2 {
  const s = world.session
  if (s.phase !== 'FIGHT' || s.originalsSevered.length < 3 || s.activeHeads > 4) return 0
  let sealed = 0
  for (const k in world.heads) if (world.heads[k].state === 'SEALED') sealed++
  return sealed < 2 ? 0 : s.activeHeads <= 2 ? 2 : 1
}
/** The three bloodlines in fire / frost / storm order. */
export const lineages = (): LineageInfo[] => [lineageInfo(1), lineageInfo(2), lineageInfo(3)]

/** Blade element of a player according to the shared state (host-authoritative). */
export function bladeOf(playerId: string): BladeElement {
  return world.players[playerId]?.element ?? 'none'
}
/** My own blade element. */
export function myBlade(): BladeElement {
  return bladeOf(world.local.id)
}
export function myEssenceId(): number {
  return world.players[world.local.id]?.essenceId ?? 0
}
export const isHost = () => world.local.isHost
/** Joined and alive players: the ones the hydra may target. */
export const livingPlayers = () => playerList().filter((p) => p.joined && p.alive)

// ---------------------------------------------------------------------------
// Phase 31 HEART SEAL: the exposed heart needs one strike of EACH element (session.heart = mask of ELEMENT_BIT).
// ---------------------------------------------------------------------------
/** Has this element already set its seal on the heart? */
export const heartHas = (el: Element): boolean => ((world.session.heart ?? 0) & ELEMENT_BIT[el]) !== 0
/** Seals set so far (0..3). */
export function heartCount(): number {
  const m = world.session.heart ?? 0
  return (m & 1) + ((m >> 1) & 1) + ((m >> 2) & 1)
}
/** Elements the heart still needs, in ELEMENTS order. */
export const heartNeeds = (): Element[] => ELEMENTS.filter((el) => !heartHas(el))
/** Has this player already absorbed this element in this battle (the first time heals, see essenceAbsorbed.heal)? */
export const hasTaken = (playerId: string, el: Element): boolean => (((world.session.taken ?? {})[playerId] ?? 0) & ELEMENT_BIT[el]) !== 0

// ---------------------------------------------------------------------------
// Phase 31 INTERCEPT: hydra projectiles in the air that a slash can cut. src/attacks registers the provider (it
// knows what is drawn); src/player asks it during a slash's sweep and reports a cut with the 'intercept' intent.
// ---------------------------------------------------------------------------
export interface ProjectileProvider {
  /** Everything a slash can cut this frame (WORLD). May be empty. Do not keep the array. */
  list(): FlyingProjectile[]
  /**
   * The LOCAL player's slash just cut this one: hide it now and never let it hurt the local player, without waiting
   * for the host (whose AttackRecord.cut bit + 'projectileCut' event follow and are the truth for everybody else).
   */
  cutLocal(attackId: number, idx: number): void
}
export let projectiles: ProjectileProvider = { list: () => [], cutLocal: () => {} }
export function setProjectileProvider(p: ProjectileProvider) {
  projectiles = p
}

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------
type Listener = (e: StampedEvent) => void
const listeners: Partial<Record<GameEventType, Listener[]>> = {}
const anyListeners: Listener[] = []
const RECENT_MAX = 40
let lastDeliveredSeq = 0
let lastDeliveredSid = -1

/** Subscribe to one event type. Call at init time (module `init...()`), not every frame. */
export function onEvent<T extends GameEventType>(type: T, cb: (e: GameEventOf<T> & { seq: number; sid: number; at: number }) => void) {
  const list: Listener[] = listeners[type] ?? (listeners[type] = [])
  list.push(cb as unknown as Listener)
}
export function onAnyEvent(cb: Listener) {
  anyListeners.push(cb)
}
function dispatch(e: StampedEvent) {
  for (const cb of listeners[e.type] ?? []) {
    try {
      cb(e)
    } catch (err) {
      console.error(`[hydra] listener for ${e.type} threw`, err)
    }
  }
  for (const cb of anyListeners) {
    try {
      cb(e)
    } catch (err) {
      console.error(`[hydra] listener(any) for ${e.type} threw`, err)
    }
  }
}

/** HOST ONLY (src/sim): record an event and run the local listeners. */
export function emitEvent(e: GameEvent) {
  const s = world.session
  const stamped = { ...e, seq: ++s.eventSeq, sid: s.id, at: s.time } as StampedEvent
  world.recent.push(stamped)
  if (world.recent.length > RECENT_MAX) world.recent.splice(0, world.recent.length - RECENT_MAX)
  lastDeliveredSeq = stamped.seq
  lastDeliveredSid = stamped.sid
  dispatch(stamped)
}

/**
 * NET LAYER ONLY (non-host): feed events that arrived in a snapshot. Duplicates / old ones are dropped here.
 * `replay` false = just mark them as seen (first snapshot of a late joiner).
 */
export function deliverRemoteEvents(events: StampedEvent[], replay = true) {
  for (const e of events) {
    if (e.sid < lastDeliveredSid) continue
    if (e.sid === lastDeliveredSid && e.seq <= lastDeliveredSeq) continue
    lastDeliveredSid = e.sid
    lastDeliveredSeq = e.seq
    if (replay) dispatch(e)
  }
}

// ---------------------------------------------------------------------------
// Intents
// ---------------------------------------------------------------------------
type HostApply = (intent: Intent, fromPlayerId: string) => void
type Router = (intent: Intent) => void
let hostApplyFn: HostApply = () => {}
let routerFn: Router | undefined
let eidCounter = 0
/** Per run of this client: after a reload the counter starts again, the nonce keeps the ids of the new run apart from the old ones (the host dedupes by eid). */
const eidRun = Math.floor(Math.random() * 0x7fffffff).toString(36)

/** src/sim registers the function that executes an intent on the host. */
export function setHostApply(fn: HostApply) {
  hostApplyFn = fn
}
/** HOST side entry (used by the default router and by the net layer for intents received from peers). */
export function hostApply(intent: Intent, fromPlayerId: string) {
  hostApplyFn(intent, fromPlayerId)
}
/** src/net replaces the router: host -> hostApply locally, otherwise send to the host. */
export function setIntentRouter(fn: Router) {
  routerFn = fn
}
/** Everybody: ask for something to happen. */
export function submitIntent(intent: Intent) {
  if (routerFn) routerFn(intent)
  else hostApplyFn(intent, world.local.id)
}
/** Unique id for an intent of mine (dedupe on the host). */
export function newEid(): string {
  return `${world.local.id.slice(-6)}:${world.session.id}:${eidRun}:${++eidCounter}`
}

// ---------------------------------------------------------------------------
// Cosmetic messages: fire-and-forget visuals for OTHER clients (never gameplay). Loop-back is not delivered.
//   'slash'  { o: V3, d: V3, el: BladeElement }   somebody fired a slash (draw a harmless copy)
// ---------------------------------------------------------------------------
type CosmeticCb = (data: any, fromPlayerId: string) => void
const cosmeticListeners: Record<string, CosmeticCb[]> = {}
let cosmeticSender: ((name: string, data: unknown) => void) | undefined
export function sendCosmetic(name: string, data: unknown) {
  cosmeticSender?.(name, data)
}
export function onCosmetic(name: string, cb: CosmeticCb) {
  ;(cosmeticListeners[name] ??= []).push(cb)
}
/** NET LAYER ONLY */
export function setCosmeticSender(fn: (name: string, data: unknown) => void) {
  cosmeticSender = fn
}
/** NET LAYER ONLY */
export function deliverCosmetic(name: string, data: unknown, fromPlayerId: string) {
  for (const cb of cosmeticListeners[name] ?? []) cb(data, fromPlayerId)
}

// ---------------------------------------------------------------------------
// Pose registry: where the hydra's parts REALLY are on this client right now (src/hydra registers it).
// The defaults below use the rest curve so sim / player / attacks work before the view exists (and headless).
// ---------------------------------------------------------------------------
export interface NeckSample {
  p: V3
  r: number
  /** 0 at the root .. 1 at the head base */
  t: number
}
export interface PoseProvider {
  /** Centre of the head (hit sphere of radius headRadius(id)). null = head does not exist visually (severed...). */
  headPos(id: number): V3 | null
  headRadius(id: number): number
  /** Where breath / projectiles leave the mouth, and the unit direction the head points. */
  mouthPos(id: number): V3 | null
  headForward(id: number): V3
  /**
   * Hit spheres along the LIVE neck from root to head base (neighbours overlap). For a severed head: only the
   * part below the cut. Empty array = nothing to hit.
   */
  neckSamples(id: number): NeckSample[]
  /** Tip of the stump (visual, WORLD). Equals localToWorld(head.stump) once settled. Everything in this interface is WORLD space. */
  stumpPos(id: number): V3
  /** Centre of the exposed heart. */
  heartPos(): V3
}

const NECK_SAMPLES = 7
const fallbackPose: PoseProvider = {
  headPos(id) {
    const h = world.heads[id]
    if (!h || !isActive(h)) return null
    const tip = restPoint(h, 1)
    const tan = restTangent(h, 1)
    const r = NECK.headRadius * h.scale
    return localToWorld({ x: tip.x + tan.x * r * 0.8, y: tip.y + tan.y * r * 0.8, z: tip.z + tan.z * r * 0.8 })
  },
  headRadius(id) {
    return NECK.headRadius * (world.heads[id]?.scale ?? 1)
  },
  mouthPos(id) {
    const h = world.heads[id]
    if (!h || !isActive(h)) return null
    const tip = restPoint(h, 1)
    const tan = restTangent(h, 1)
    const r = NECK.headRadius * h.scale * 1.8
    return localToWorld({ x: tip.x + tan.x * r, y: tip.y + tan.y * r, z: tip.z + tan.z * r })
  },
  headForward(id) {
    const h = world.heads[id]
    return dirToWorld(h ? restTangent(h, 1) : { x: 0, y: 0, z: -1 })
  },
  neckSamples(id) {
    const h = world.heads[id]
    if (!h) return []
    const tMax = isActive(h) ? 1 : h.cutSeg >= 0 ? h.cutT : NECK.cutT
    const out: NeckSample[] = []
    for (let i = 0; i <= NECK_SAMPLES; i++) {
      const t = (i / NECK_SAMPLES) * tMax
      out.push({ p: localToWorld(restPoint(h, t)), r: neckRadius(h.scale, t), t })
    }
    return out
  },
  stumpPos(id) {
    const h = world.heads[id]
    return h ? localToWorld(h.stump) : { x: 0, y: 0, z: 0 }
  },
  heartPos() {
    return localToWorld(HYDRA.heart)
  }
}

/** Read poses through this object. src/hydra swaps the implementation with setPoseProvider(). */
export let pose: PoseProvider = fallbackPose
export function setPoseProvider(p: Partial<PoseProvider>) {
  pose = { ...fallbackPose, ...p }
}

// ---------------------------------------------------------------------------
// Local hints: tiny channel from gameplay code to the HUD's single centre line (src/ui draws it).
// ---------------------------------------------------------------------------
export type HintTone = 'info' | 'good' | 'bad' | 'warn'
export const hint = { text: '', tone: 'info' as HintTone, until: 0, serial: 0 }
/** Show a short line on the HUD. `clockNow` = kit.clock() value (wall seconds). */
export function showHint(text: string, tone: HintTone, seconds: number, clockNow: number) {
  hint.text = text
  hint.tone = tone
  hint.until = clockNow + seconds
  hint.serial++
}
