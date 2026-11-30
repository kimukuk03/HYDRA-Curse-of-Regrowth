// HYDRA net - compact wire encoding of the shared world. Engine-free (runs in node).
// Records travel as positional arrays with rounded numbers; ids of players go through a per-message string table.
// Fields that are not part of the shared contract (somebody stored an extra key on a record) are carried along in
// a trailing "extras" object, so a host hand-over does not lose them.
import type {
  AttackKind,
  AttackRecord,
  BladeElement,
  BodyState,
  Element,
  EssenceRecord,
  HeadRecord,
  HeadState,
  Phase,
  PlayerRecord,
  SessionState,
  Specialty,
  StampedEvent
} from '../shared/types'

const ELS: BladeElement[] = ['none', 'fire', 'ice', 'lightning']
const STATES: HeadState[] = ['GROWING', 'ALIVE', 'ATTACKING', 'RECOVERING', 'SEVERED', 'REGENERATING', 'SPLITTING', 'SPLIT', 'SEALED']
const SPECS: Specialty[] = ['both', 'A', 'B']
// append only: the index is what travels
const KINDS: AttackKind[] = ['fireBreath', 'fireBomb', 'iceBreath', 'iceShard', 'boltShot', 'skyStrike', 'bite', 'neckSweep', 'tailSweep', 'guard', 'stomp', 'claw']
const PHASES: Phase[] = ['LOBBY', 'FIGHT', 'HEART', 'VICTORY', 'DEFEAT']

const num = (x: unknown): number => (typeof x === 'number' && isFinite(x) ? x : 0)
const r2 = (x: unknown) => Math.round(num(x) * 100) / 100
const r3 = (x: unknown) => Math.round(num(x) * 1000) / 1000
const r4 = (x: unknown) => Math.round(num(x) * 10000) / 10000
const str = (x: unknown): string => (typeof x === 'string' ? x : '')
const idx = (list: readonly string[], v: string) => Math.max(0, list.indexOf(v))

/** enum value or the raw string when it is not in the table (forward compatible) */
const enc = (list: readonly string[], v: string): number | string => {
  const i = list.indexOf(v)
  return i < 0 ? v : i
}
const dec = <T extends string>(list: readonly T[], v: unknown): T => (typeof v === 'number' ? list[v] ?? list[0] : (v as T))

export const isTerminal = (s: HeadState) => s === 'SPLIT' || s === 'SEALED'

/**
 * The contract's field list of a record type. `Record<keyof T, 1>` makes the TYPE CHECK fail when src/shared/types.ts
 * gains (or loses) a field that is not listed here - the reminder to give it a place in the positional row below.
 * A field that is listed but not encoded is caught by the mirror comparison in .tools/net-test.ts.
 */
const keysOf = <T>(k: Record<keyof T, 1>): Set<string> => new Set(Object.keys(k))

function extrasOf(obj: object, known: Set<string>): Record<string, unknown> | 0 {
  let out: Record<string, unknown> | 0 = 0
  for (const k in obj) {
    if (known.has(k)) continue
    const v = (obj as Record<string, unknown>)[k]
    if (v === undefined || typeof v === 'function') continue
    if (out === 0) out = {}
    out[k] = v
  }
  return out
}
function applyExtras(obj: object, x: unknown) {
  if (x && typeof x === 'object') Object.assign(obj, x)
}

/** per-message string table: '' is always index 0 */
export class StrTable {
  list: string[] = ['']
  private map = new Map<string, number>([['', 0]])
  i(s: string): number {
    s = str(s)
    let n = this.map.get(s)
    if (n === undefined) {
      n = this.list.length
      this.list.push(s)
      this.map.set(s, n)
    }
    return n
  }
}
const at = (T: string[], i: unknown): string => (typeof i === 'number' ? T[i] ?? '' : str(i))

// ---------------------------------------------------------------------------------------------------------------
// session
// ---------------------------------------------------------------------------------------------------------------
const SESSION_KEYS = keysOf<SessionState>({
  id: 1, phase: 1, time: 1, originalsSevered: 1, activeHeads: 1, projectedHeads: 1, danger: 1, playerCount: 1, hpScale: 1,
  defeatReason: 1, endTime: 1, nextHeadId: 1, nextEssenceId: 1, nextAttackId: 1, eventSeq: 1, heart: 1, heartBy: 1, taken: 1, peakHeads: 1
})
export const S_ID = 0
export const S_TIME = 2
export const S_EVENTSEQ = 14
export function encSession(s: SessionState): unknown[] {
  return [
    s.id, enc(PHASES, s.phase), r3(s.time), (s.originalsSevered ?? []).slice(), s.activeHeads, s.projectedHeads, s.danger,
    s.playerCount, r3(s.hpScale), s.defeatReason, r3(s.endTime), s.nextHeadId, s.nextEssenceId, s.nextAttackId, s.eventSeq,
    extrasOf(s, SESSION_KEYS),
    // Phase 31 (appended after the extras so the indices above stay): heart seal mask, who set each seal, first-absorb masks
    num(s.heart), (s.heartBy ?? ['', '', '']).map(str), { ...(s.taken ?? {}) }, num(s.peakHeads)
  ]
}
export function decSession(r: any[], into: SessionState) {
  into.id = num(r[0])
  into.phase = dec(PHASES, r[1])
  into.time = num(r[2])
  into.originalsSevered = Array.isArray(r[3]) ? r[3].slice() : []
  into.activeHeads = num(r[4])
  into.projectedHeads = num(r[5])
  into.danger = num(r[6]) as SessionState['danger']
  into.playerCount = num(r[7])
  into.hpScale = num(r[8])
  into.defeatReason = str(r[9]) as SessionState['defeatReason']
  into.endTime = num(r[10])
  into.nextHeadId = num(r[11])
  into.nextEssenceId = num(r[12])
  into.nextAttackId = num(r[13])
  into.eventSeq = num(r[14])
  applyExtras(into, r[15])
  into.heart = num(r[16])
  into.heartBy = Array.isArray(r[17]) ? [str(r[17][0]), str(r[17][1]), str(r[17][2])] : ['', '', '']
  const taken: Record<string, number> = {}
  if (r[18] && typeof r[18] === 'object') for (const k in r[18]) taken[k] = num(r[18][k])
  into.taken = taken
  into.peakHeads = num(r[19])
}

// ---------------------------------------------------------------------------------------------------------------
// body: [yaw0, yaw1, t0, t1, x0, z0, x1, z1, m0, m1] in every snapshot. bodyYaw() / bodyPos() on a client = these
// numbers + its session time, so turn and walk follow the same curve everywhere (one network delay late at the start).
// ---------------------------------------------------------------------------------------------------------------
const BODY_KEYS = keysOf<BodyState>({ yaw0: 1, yaw1: 1, t0: 1, t1: 1, x0: 1, z0: 1, x1: 1, z1: 1, m0: 1, m1: 1 })
export function encBody(b: BodyState): unknown[] {
  return [r4(b.yaw0), r4(b.yaw1), r3(b.t0), r3(b.t1), r3(b.x0), r3(b.z0), r3(b.x1), r3(b.z1), r3(b.m0), r3(b.m1), extrasOf(b, BODY_KEYS)]
}
export function decBody(r: any[], into: BodyState) {
  into.yaw0 = num(r[0])
  into.yaw1 = num(r[1])
  into.t0 = num(r[2])
  into.t1 = num(r[3])
  into.x0 = num(r[4])
  into.z0 = num(r[5])
  into.x1 = num(r[6])
  into.z1 = num(r[7])
  into.m0 = num(r[8])
  into.m1 = num(r[9])
  applyExtras(into, r[10])
}

// ---------------------------------------------------------------------------------------------------------------
// heads: a SLOW row (geometry + things that change once; for terminal heads the whole record) identified by a
// content hash, and a FAST row sent in every snapshot.
// ---------------------------------------------------------------------------------------------------------------
const HEAD_KEYS = keysOf<HeadRecord>({
  id: 1, parentId: 1, lineageId: 1, element: 1, generation: 1, state: 1, stateSince: 1, hp: 1, maxHp: 1, specialty: 1, root: 1,
  dir: 1, length: 1, scale: 1, speed: 1, segCount: 1, segHp: 1, segMax: 1, cutSeg: 1, cutT: 1, stump: 1, focusSeg: 1, focusCount: 1,
  focusUntil: 1, poise: 1, noInterruptUntil: 1, forced: 1, regenStart: 1, regenEnd: 1, dropPos: 1, essenceId: 1,
  severedBy: 1, sealedBy: 1, slowUntil: 1, burnUntil: 1, staggerUntil: 1, attackId: 1, targetId: 1, nextAttackAt: 1, burnBy: 1
})
const SLOW_LEN = 30
const FAST_LEN = 19

const numList = (a: unknown): number[] => (Array.isArray(a) ? a.map(num) : [])
/** segment durability, 2 decimals; a segment that is damaged but not gone never rounds to 0 (0 means "cut here") */
const segVal = (x: unknown): number => {
  const v = num(x)
  if (v <= 0) return 0
  const r = Math.round(v * 100) / 100
  return r > 0 ? r : 0.01
}
/**
 * Durability of the segments in the fast row: 0 = "every segment is undamaged" (the receiver copies segMax from the
 * slow row) - the normal case for most heads, most of the time - otherwise one number per segment.
 */
function encSegHp(h: HeadRecord): unknown {
  const hp = Array.isArray(h.segHp) ? h.segHp : []
  const mx = Array.isArray(h.segMax) ? h.segMax : []
  if (hp.length === 0) return []
  let full = hp.length === mx.length
  for (let i = 0; full && i < hp.length; i++) if (segVal(hp[i]) !== r2(mx[i])) full = false
  return full ? 0 : hp.map(segVal)
}

/**
 * [state, stateSince, hp, regenStart, regenEnd, slowUntil, burnUntil, staggerUntil, attackId, targetId, nextAttackAt,
 *  burnBy, segHp, focusSeg, focusCount, focusUntil, poise, noInterruptUntil, extras]
 * targetId / burnBy are string-table indices in a fast row, plain strings inside a slow row
 */
function fastVals(h: HeadRecord, target: number | string, burnBy: number | string): unknown[] {
  return [
    enc(STATES, h.state), r3(h.stateSince), r2(h.hp), r3(h.regenStart), r3(h.regenEnd), r3(h.slowUntil), r3(h.burnUntil),
    r3(h.staggerUntil), num(h.attackId), target, r3(h.nextAttackAt), burnBy,
    encSegHp(h), num(h.focusSeg), num(h.focusCount), r3(h.focusUntil), r2(h.poise), r3(h.noInterruptUntil), extrasOf(h, HEAD_KEYS)
  ]
}
export function headSlowRow(h: HeadRecord): unknown[] {
  const root = h.root ?? { x: 0, y: 0, z: 0 }
  const dir = h.dir ?? { x: 0, y: 1, z: 0 }
  const stump = h.stump ?? { x: 0, y: 0, z: 0 }
  const drop = h.dropPos ?? { x: 0, y: 0, z: 0 }
  const row: unknown[] = [
    h.id, h.parentId, h.lineageId, idx(ELS, h.element), h.generation, idx(SPECS, h.specialty), r2(h.maxHp),
    r3(root.x), r3(root.y), r3(root.z), r4(dir.x), r4(dir.y), r4(dir.z),
    r3(h.length), r3(h.scale), r3(h.speed), r4(h.cutT),
    r3(stump.x), r3(stump.y), r3(stump.z),
    h.forced ? 1 : 0, r2(drop.x), r2(drop.y), r2(drop.z), num(h.essenceId), str(h.severedBy), str(h.sealedBy),
    num(h.segCount), numList(h.segMax).map(r2), typeof h.cutSeg === 'number' ? h.cutSeg : -1
  ]
  if (isTerminal(h.state)) for (const v of fastVals(h, str(h.targetId), str(h.burnBy))) row.push(v)
  return row
}
/** FNV-1a folded to 16 bit: identifies the content of a slow row on any client */
export function hashRow(row: unknown[]): number {
  const s = JSON.stringify(row)
  let x = 0x811c9dc5
  for (let i = 0; i < s.length; i++) {
    x ^= s.charCodeAt(i)
    x = Math.imul(x, 0x01000193)
  }
  return ((x >>> 16) ^ (x & 0xffff)) & 0xffff
}
/** [id, slowHash, ...fast] - terminal heads only [id, slowHash, state] (the rest is frozen inside the slow row) */
export function headFastRow(h: HeadRecord, hash: number, T: StrTable): unknown[] {
  if (isTerminal(h.state)) return [h.id, hash, enc(STATES, h.state)]
  const row: unknown[] = [h.id, hash]
  for (const v of fastVals(h, T.i(h.targetId), T.i(h.burnBy))) row.push(v)
  return row
}
export function applyHeadSlow(h: HeadRecord, s: any[]) {
  h.id = num(s[0])
  h.parentId = num(s[1])
  h.lineageId = num(s[2])
  h.element = dec(ELS, s[3]) as Element
  h.generation = num(s[4])
  h.specialty = dec(SPECS, s[5])
  h.maxHp = num(s[6])
  h.root = { x: num(s[7]), y: num(s[8]), z: num(s[9]) }
  h.dir = { x: num(s[10]), y: num(s[11]), z: num(s[12]) }
  h.length = num(s[13])
  h.scale = num(s[14])
  h.speed = num(s[15])
  h.cutT = num(s[16])
  h.stump = { x: num(s[17]), y: num(s[18]), z: num(s[19]) }
  h.forced = !!s[20]
  h.dropPos = { x: num(s[21]), y: num(s[22]), z: num(s[23]) }
  h.essenceId = num(s[24])
  h.severedBy = str(s[25])
  h.sealedBy = str(s[26])
  h.segCount = num(s[27])
  h.segMax = numList(s[28])
  h.cutSeg = typeof s[29] === 'number' ? s[29] : -1
}
/** `f` = the FAST_LEN values, `T` resolves the target index (pass [] when the target is already a string) */
export function applyHeadFast(h: HeadRecord, f: any[], T: string[]) {
  h.state = dec(STATES, f[0])
  h.stateSince = num(f[1])
  h.hp = num(f[2])
  h.regenStart = num(f[3])
  h.regenEnd = num(f[4])
  h.slowUntil = num(f[5])
  h.burnUntil = num(f[6])
  h.staggerUntil = num(f[7])
  h.attackId = num(f[8])
  h.targetId = at(T, f[9])
  h.nextAttackAt = num(f[10])
  h.burnBy = at(T, f[11])
  // 0 = undamaged: a copy of segMax (already applied from the slow row; never the same array object)
  h.segHp = Array.isArray(f[12]) ? numList(f[12]) : numList(h.segMax)
  h.focusSeg = num(f[13])
  h.focusCount = num(f[14])
  h.focusUntil = num(f[15])
  h.poise = num(f[16])
  h.noInterruptUntil = num(f[17])
  applyExtras(h, f[18])
}
export const slowHasFast = (s: any[]) => s.length >= SLOW_LEN + FAST_LEN
export const slowFastPart = (s: any[]) => s.slice(SLOW_LEN)
export const fastPart = (row: any[]) => row.slice(2)
export const fastRowIsShort = (row: any[]) => row.length <= 3
export const decState = (v: unknown): HeadState => dec(STATES, v)

// ---------------------------------------------------------------------------------------------------------------
// players, attacks, essences
// ---------------------------------------------------------------------------------------------------------------
const PLAYER_KEYS = keysOf<PlayerRecord>({ id: 1, name: 1, joined: 1, alive: 1, hp: 1, pos: 1, essenceId: 1, element: 1, lastSeen: 1, awaken: 1 })
export function encPlayer(p: PlayerRecord, T: StrTable): unknown[] {
  const pos = p.pos ?? { x: 0, y: 0, z: 0 }
  return [
    T.i(p.id), str(p.name).slice(0, 24), p.joined ? 1 : 0, p.alive ? 1 : 0, r2(p.hp), r2(pos.x), r2(pos.y), r2(pos.z),
    num(p.essenceId), idx(ELS, p.element), r3(p.lastSeen), extrasOf(p, PLAYER_KEYS), idx(ELS, p.awaken ?? 'none')
  ]
}
export function decPlayer(r: any[], T: string[], into: PlayerRecord) {
  into.id = at(T, r[0])
  into.name = str(r[1])
  into.joined = !!r[2]
  into.alive = !!r[3]
  into.hp = num(r[4])
  into.pos = { x: num(r[5]), y: num(r[6]), z: num(r[7]) }
  into.essenceId = num(r[8])
  into.element = dec(ELS, r[9])
  into.lastSeen = num(r[10])
  applyExtras(into, r[11])
  into.awaken = typeof r[12] === 'number' ? dec(ELS, r[12]) : 'none'
}

const ATTACK_KEYS = keysOf<AttackRecord>({
  id: 1, headId: 1, kind: 1, element: 1, targetId: 1, targetPos: 1, start: 1, windup: 1, active: 1, recover: 1, seed: 1, interruptedAt: 1, cut: 1
})
export function encAttack(a: AttackRecord, T: StrTable): unknown[] {
  const p = a.targetPos ?? { x: 0, y: 0, z: 0 }
  return [
    a.id, num(a.headId), enc(KINDS, a.kind), idx(ELS, a.element), T.i(a.targetId), r3(p.x), r3(p.y), r3(p.z), r3(a.start),
    r3(a.windup), r3(a.active), r3(a.recover), num(a.seed), r3(a.interruptedAt), extrasOf(a, ATTACK_KEYS), num(a.cut)
  ]
}
export function decAttack(r: any[], T: string[], into: AttackRecord) {
  into.id = num(r[0])
  into.headId = num(r[1])
  into.kind = dec(KINDS, r[2])
  into.element = dec(ELS, r[3]) as Element
  into.targetId = at(T, r[4])
  into.targetPos = { x: num(r[5]), y: num(r[6]), z: num(r[7]) }
  into.start = num(r[8])
  into.windup = num(r[9])
  into.active = num(r[10])
  into.recover = num(r[11])
  into.seed = num(r[12])
  into.interruptedAt = num(r[13])
  applyExtras(into, r[14])
  into.cut = num(r[15])
}

const ESSENCE_KEYS = keysOf<EssenceRecord>({ id: 1, element: 1, headId: 1, pos: 1, ownerId: 1 })

/** Field lists of the shared contract as this codec knows them (the node test reports record keys outside them). */
export const CONTRACT_KEYS = {
  session: SESSION_KEYS, body: BODY_KEYS, head: HEAD_KEYS, attack: ATTACK_KEYS, essence: ESSENCE_KEYS, player: PLAYER_KEYS
}
export function encEssence(e: EssenceRecord, T: StrTable): unknown[] {
  const p = e.pos ?? { x: 0, y: 0, z: 0 }
  return [e.id, idx(ELS, e.element), e.headId, r2(p.x), r2(p.y), r2(p.z), T.i(e.ownerId), extrasOf(e, ESSENCE_KEYS)]
}
export function decEssence(r: any[], T: string[], into: EssenceRecord) {
  into.id = num(r[0])
  into.element = dec(ELS, r[1]) as Element
  into.headId = num(r[2])
  into.pos = { x: num(r[3]), y: num(r[4]), z: num(r[5]) }
  into.ownerId = at(T, r[6])
  applyExtras(into, r[7])
}

// ---------------------------------------------------------------------------------------------------------------
// events: plain objects, numbers rounded to 3 decimals (they are rare and have 25 shapes; not worth a table)
// ---------------------------------------------------------------------------------------------------------------
function roundDeep(v: unknown): unknown {
  if (typeof v === 'number') return Number.isInteger(v) ? v : r3(v)
  if (Array.isArray(v)) return v.map(roundDeep)
  if (v && typeof v === 'object') {
    const o: Record<string, unknown> = {}
    for (const k in v as Record<string, unknown>) o[k] = roundDeep((v as Record<string, unknown>)[k])
    return o
  }
  return v
}
export const encEvent = (e: StampedEvent): unknown => roundDeep(e)
export function validEvent(e: any): e is StampedEvent {
  return !!e && typeof e === 'object' && typeof e.type === 'string' && typeof e.seq === 'number' && typeof e.sid === 'number'
}
