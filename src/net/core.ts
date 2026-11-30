// HYDRA net - serverless host-authority protocol. Engine-free: the transport is injected, so the same code runs
// in the scene (MessageBus) and in node (.tools/net-test.ts, in-memory bus). See MULTIPLAYER.md.
//
//   every client   'h' hello / presence, 1 Hz: id, epoch, host claim (rank, since)
//   host           's' snapshot, 5 Hz (10 Hz while events happen): session, body turn + walk, head rows, attacks, essences, players,
//                  recent events, acks of intents, changed head geometry
//   client         'i' intents (reliable ones are retried until the host acks them) + the latest playerState
//                  'n' "I miss geometry of heads [..] / events after seq N"
//   anyone         'c' cosmetic (never gameplay)
//                  'z' chunk of a message that was too long for one packet
import { deliverCosmetic, deliverRemoteEvents, freshBody, hostApply, setCosmeticSender, setIntentRouter, world } from '../shared/state'
import type { AttackRecord, EssenceRecord, HeadRecord, Intent, Phase, PlayerRecord, StampedEvent } from '../shared/types'
import {
  StrTable,
  S_EVENTSEQ,
  S_ID,
  S_TIME,
  applyHeadFast,
  applyHeadSlow,
  decAttack,
  decBody,
  decEssence,
  decPlayer,
  decSession,
  encAttack,
  encBody,
  encEssence,
  encEvent,
  encPlayer,
  encSession,
  fastPart,
  fastRowIsShort,
  hashRow,
  headFastRow,
  headSlowRow,
  slowFastPart,
  slowHasFast,
  validEvent
} from './codec'

/**
 * 3 = Phase 27 wire format (neck segments, cut position, focus / interrupt bookkeeping, body walk, interruptedAt).
 * Clients of another version are ignored: both play solo.
 */
export const NET_VERSION = 5 // Phase 33: AttackKind 'claw'. Phase 31: session heart / heartBy / taken, PlayerRecord.awaken, AttackRecord.cut

export interface Incoming {
  msg: any
  /** what the transport says about the sender (only used for diagnostics) */
  sender: string
}
export interface NetTransport {
  /** broadcast to every other client in the scene; best effort; must never throw */
  send(msg: Record<string, unknown>): void
  /** messages received since the last call */
  recv(): Incoming[]
}
export interface NetOptions {
  /** wall clock in milliseconds (Date.now) - only used to order host claims */
  wallMs?: () => number
  log?: (...a: unknown[]) => void
  random?: () => number
}

export const NET = {
  helloEvery: 1.0,
  snapEvery: 0.2,
  snapMinGap: 0.1,
  /** a peer that was silent this long is gone (host reports `leave`) */
  peerTimeout: 4.0,
  /** ... or this long after the engine told us its avatar left the scene */
  suspectTimeout: 1.5,
  /** a host that was silent this long is replaced */
  hostTimeout: 3.0,
  /** candidate k (by id) waits k * stagger longer before it takes over */
  electStagger: 1.2,
  /** wait after the host said "I am not the host any more" */
  abdicateWait: 2.0,
  retryEvery: 0.35,
  retryMax: 8,
  intentMaxAge: 6,
  playerStateEvery: 0.15,
  /** an event is put into this many snapshots (more on request) */
  eventRedundancy: 3,
  /** give up waiting for a missing event after this long */
  gapGiveUp: 2.0,
  needEvery: 0.3,
  ackFor: 2.5,
  geoPerSnap: 14,
  geoRedundancy: 2,
  eventsPerSnap: 30,
  /** events older than this (session seconds) are marked as seen without replaying them */
  staleEvent: 6,
  extrapolateMax: 7,
  maxChars: 6000,
  chunkChars: 4500,
  recentMax: 40
}

const RELIABLE: Record<string, true> = { start: true, restart: true, join: true, hit: true, stumpHit: true, absorb: true, heartHit: true, intercept: true } // Phase 31: 'intercept' (a client that cut a projectile must reach the host)

interface Peer {
  id: string
  last: number
  /** false = only known from world.players (never heard on the wire) */
  heard: boolean
  host: boolean
  rank: number
  since: number
  suspectAt: number
}
interface Pending {
  seq: number
  intent: Intent
  tries: number
  nextAt: number
  age: number
}
interface SeenFrom {
  epoch: number
  seqs: Map<number, number>
  psN: number
}

export interface NetStatus {
  role: 'solo' | 'host' | 'client' | 'electing'
  hostId: string
  peers: number
  synced: boolean
  sent: number
  sentChars: number
  recv: number
  snapshotsSent: number
  snapshotsApplied: number
  maxSnapshotChars: number
  chunked: number
  eventsDelivered: number
  eventsSkipped: number
  needsSent: number
  intentsSent: number
  intentsRetried: number
  intentsDropped: number
  handovers: number
  demotions: number
  leavesInjected: number
}

const rankOf = (ph: Phase): number => (ph === 'FIGHT' || ph === 'HEART' ? 2 : ph === 'LOBBY' ? 0 : 1)

function syncDict<T extends object>(target: Record<string | number, T>, keep: Set<string>) {
  for (const k of Object.keys(target)) if (!keep.has(k)) delete target[k]
}

export function createNet(transport: NetTransport, opts: NetOptions = {}) {
  const wallMs = opts.wallMs ?? (() => Date.now())
  const log = opts.log ?? (() => {})
  const rnd = opts.random ?? Math.random
  const epoch = 1 + Math.floor(rnd() * 1e9)

  let clock = 0
  let me = ''
  let isHost = true
  let hostSince = wallMs()
  /** who I follow when I am not the host ('' = nobody: electing) */
  let hostId = ''
  let hostlessSince = 0
  let hostlessBase = 0
  /** my world is a usable copy of the shared state (always true for a host) */
  let synced = false
  /** the next snapshot comes from a host I did not follow before */
  let hostChanged = false
  let freshPending = false
  const peers = new Map<string, Peer>()
  /** players the host already reported as gone (until they are heard again) */
  const leftIds = new Set<string>()
  let lastHello = -99
  let helloNow = true

  // --- host side ---
  let snapN = 0
  let lastSnapAt = -99
  let snapDirty = false
  let lastSeqSent = -1
  let lastSidSent = -1
  const hostHash = new Map<number, number>()
  const geoQueue = new Map<number, number>()
  const evSent = new Map<number, number>()
  let needEvSid = -1
  let needEvSeq = -1
  let needEvLeft = 0
  /** intents already applied, per sender (also mirrored on clients so a new host does not apply them twice) */
  const seen = new Map<string, SeenFrom>()

  // --- client side ---
  let lastSnapN = -1
  let snapTime = 0
  let snapAt = 0
  let timeRate = 0
  const geo = new Map<number, { hash: number; row: any[] }>()
  const appliedHash = new Map<number, number>()
  const needGeo = new Set<number>()
  let needEvents = false
  let lastNeed = -99
  let curSid = -1
  let curSeq = 0
  const evBuf = new Map<number, StampedEvent>()
  let gapSince = -1
  let lastSessSid = -1
  let lastSessSeq = 0
  /** upper bound of the (sid, seq) cursor inside shared/state.ts, see feed() */
  let stSid = -1
  let stSeq = 0
  let seq = 0
  const outbox: Pending[] = []
  let psLatest: Intent | undefined
  let psDirty = false
  let psN = 0
  let lastPsAt = -99
  // --- chunks ---
  let chunkId = 0
  const chunks = new Map<string, { m: number; parts: string[]; got: number }>()

  const stats: NetStatus = {
    role: 'solo', hostId: '', peers: 1, synced: false, sent: 0, sentChars: 0, recv: 0, snapshotsSent: 0, snapshotsApplied: 0,
    maxSnapshotChars: 0, chunked: 0, eventsDelivered: 0, eventsSkipped: 0, needsSent: 0, intentsSent: 0, intentsRetried: 0,
    intentsDropped: 0, handovers: 0, demotions: 0, leavesInjected: 0
  }

  const evKey = (e: { sid: number; seq: number }) => e.sid * 1e6 + e.seq
  const livePeers = (within: number) => {
    let n = 0
    for (const p of peers.values()) if (p.heard && clock - p.last <= within) n++
    return n
  }

  // -------------------------------------------------------------------------------------------------------------
  // sending
  // -------------------------------------------------------------------------------------------------------------
  function rawSend(msg: Record<string, unknown>, chars: number) {
    stats.sent++
    stats.sentChars += chars
    try {
      transport.send(msg)
    } catch (err) {
      log('[net] send failed', err)
    }
  }
  function send(kind: string, body: Record<string, unknown>, measure = false): number {
    const msg: Record<string, unknown> = { v: NET_VERSION, k: kind, f: me, ...body }
    if (!measure) {
      rawSend(msg, 0)
      return 0
    }
    const text = JSON.stringify(msg)
    if (text.length <= NET.maxChars) {
      rawSend(msg, text.length)
      return text.length
    }
    // too long for one packet: cut the text into pieces, the receiver glues them together
    const count = Math.ceil(text.length / NET.chunkChars)
    const m = ++chunkId
    stats.chunked++
    for (let i = 0; i < count; i++) {
      const d = text.slice(i * NET.chunkChars, (i + 1) * NET.chunkChars)
      rawSend({ v: NET_VERSION, k: 'z', f: me, m, i, c: count, d }, d.length + 60)
    }
    return text.length
  }
  function sendHello() {
    lastHello = clock
    helloNow = false
    send('h', { e: epoch, h: isHost ? 1 : 0, r: rankOf(world.session.phase), w: hostSince, y: synced || isHost ? 1 : 0 })
  }

  // -------------------------------------------------------------------------------------------------------------
  // roles
  // -------------------------------------------------------------------------------------------------------------
  /** true when claim a beats claim b: a running fight first, then the older host, then the lower id */
  function better(aRank: number, aSince: number, aId: string, bRank: number, bSince: number, bId: string): boolean {
    if (aRank !== bRank) return aRank > bRank
    if (aSince !== bSince) return aSince < bSince
    return aId < bId
  }
  function noteStateCursor() {
    const s = world.session
    if (s.id > stSid || (s.id === stSid && s.eventSeq > stSeq)) {
      stSid = s.id
      stSeq = s.eventSeq
    }
  }
  function follow(id: string) {
    if (hostId === id && !isHost) return
    hostId = id
    hostChanged = true
    lastSnapN = -1
    helloNow = true
    needGeo.clear()
    for (const p of outbox) p.nextAt = 0
  }
  function demote(toId: string) {
    log(`[net] ${me} yields host to ${toId}`)
    noteStateCursor()
    isHost = false
    stats.demotions++
    // what I delivered so far is my own numbering; isContinuation() decides whether the new host continues it
    curSid = world.session.id
    curSeq = world.session.eventSeq
    synced = true
    evBuf.clear()
    gapSince = -1
    snapTime = world.session.time
    snapAt = clock
    timeRate = rankOf(world.session.phase) === 2 ? 1 : 0
    follow(toId)
  }
  function becomeHost(reason: string) {
    log(`[net] ${me} becomes host (${reason})`)
    isHost = true
    hostId = ''
    hostSince = wallMs()
    synced = true
    hostChanged = false
    freshPending = false
    stats.handovers++
    evBuf.clear()
    gapSince = -1
    needGeo.clear()
    needEvents = false
    // everything in the mirrored ring was already broadcast by the previous host
    evSent.clear()
    for (const e of world.recent) evSent.set(evKey(e), NET.eventRedundancy)
    lastSeqSent = world.session.eventSeq
    lastSidSent = world.session.id
    needEvSid = -1
    // clients already hold these geometry rows (they ask if not)
    hostHash.clear()
    geoQueue.clear()
    for (const h of Object.values(world.heads)) hostHash.set(h.id, hashRow(headSlowRow(h)))
    // every player of the mirrored state must show up again or is reported as gone
    leftIds.clear()
    for (const id of Object.keys(world.players)) {
      if (id === me) continue
      const p = peers.get(id)
      if (!p) peers.set(id, { id, last: clock, heard: false, host: false, rank: 0, since: 0, suspectAt: 0 })
      else p.host = false
    }
    // my own intents that were still on their way now execute here
    const mine = outbox.splice(0, outbox.length)
    const s = seenOf(me, epoch)
    for (const p of mine) {
      if (s.seqs.has(p.seq)) continue
      s.seqs.set(p.seq, clock)
      apply(p.intent, me)
    }
    if (psLatest) apply(psLatest, me)
    psDirty = false
    snapDirty = true
    lastSnapAt = -99
    helloNow = true
  }
  function seenOf(id: string, ep: number): SeenFrom {
    let s = seen.get(id)
    if (!s || s.epoch !== ep) {
      s = { epoch: ep, seqs: new Map(), psN: -1 }
      seen.set(id, s)
    }
    return s
  }
  function apply(intent: Intent, from: string) {
    try {
      hostApply(intent, from)
    } catch (err) {
      log('[net] hostApply threw', intent.t, err)
    }
  }

  // -------------------------------------------------------------------------------------------------------------
  // host: snapshot
  // -------------------------------------------------------------------------------------------------------------
  function sendSnapshot() {
    const s = world.session
    if (s.id !== lastSidSent) {
      // new session: every head record is new
      hostHash.clear()
      geoQueue.clear()
    }
    const T = new StrTable()
    const H: unknown[] = []
    const slowRows = new Map<number, unknown[]>()
    for (const h of Object.values(world.heads)) {
      const row = headSlowRow(h)
      const hash = hashRow(row)
      slowRows.set(h.id, row)
      if (hostHash.get(h.id) !== hash) {
        hostHash.set(h.id, hash)
        geoQueue.set(h.id, NET.geoRedundancy)
      }
      H.push(headFastRow(h, hash, T))
    }
    const G: unknown[] = []
    for (const [id, left] of geoQueue) {
      const row = slowRows.get(id)
      if (!row) {
        geoQueue.delete(id)
        continue
      }
      if (G.length >= NET.geoPerSnap) break
      G.push(row)
      if (left <= 1) geoQueue.delete(id)
      else geoQueue.set(id, left - 1)
    }
    const E: unknown[] = []
    for (const e of world.recent) {
      const k = evKey(e)
      const c = evSent.get(k) ?? 0
      const asked = needEvSid >= 0 && (e.sid > needEvSid || (e.sid === needEvSid && e.seq > needEvSeq))
      if (c >= NET.eventRedundancy && !asked) continue
      if (E.length >= NET.eventsPerSnap) break
      evSent.set(k, c + 1)
      E.push(encEvent(e))
    }
    // a request is honoured in two snapshots, in case the first one is lost as well
    if (needEvSid >= 0 && --needEvLeft <= 0) needEvSid = -1
    if (evSent.size > 400) {
      const keep = new Set(world.recent.map(evKey))
      for (const k of evSent.keys()) if (!keep.has(k)) evSent.delete(k)
    }
    const P: unknown[] = []
    for (const p of Object.values(world.players)) P.push(encPlayer(p, T))
    const A: unknown[] = []
    for (const a of Object.values(world.attacks)) A.push(encAttack(a, T))
    const O: unknown[] = []
    for (const e of Object.values(world.essences)) O.push(encEssence(e, T))
    const acks: Record<string, number[]> = {}
    for (const [id, sf] of seen) {
      const list: number[] = []
      for (const [q, t] of sf.seqs) {
        if (clock - t <= NET.ackFor) list.push(q)
        else if (clock - t > 15) sf.seqs.delete(q)
      }
      if (list.length) acks[id] = [sf.epoch, ...list]
    }
    const body: Record<string, unknown> = { n: ++snapN, r: rankOf(s.phase), w: hostSince, S: encSession(s), H, P, T: T.list }
    if (world.body) body.B = encBody(world.body)
    if (A.length) body.A = A
    if (O.length) body.O = O
    if (G.length) body.G = G
    if (E.length) body.E = E
    for (const _ in acks) {
      body.a = acks
      break
    }
    const chars = send('s', body, true)
    stats.snapshotsSent++
    if (chars > stats.maxSnapshotChars) stats.maxSnapshotChars = chars
    lastSnapAt = clock
    lastSeqSent = s.eventSeq
    lastSidSent = s.id
    // more geometry or events are waiting: go again soon
    snapDirty = geoQueue.size > 0 && G.length >= NET.geoPerSnap
  }

  // -------------------------------------------------------------------------------------------------------------
  // client: snapshot
  // -------------------------------------------------------------------------------------------------------------
  function isContinuation(S: any[]): boolean {
    if (!synced) return false
    const sid = S[S_ID]
    const es = S[S_EVENTSEQ]
    if (sid !== world.session.id || sid !== curSid) return false
    if (es < curSeq || es - curSeq > NET.recentMax) return false
    return Math.abs(S[S_TIME] - world.session.time) < 5
  }
  /** hand an event to shared/state.ts; its cursor only moves forward, so renumber if this host is "behind" it */
  function feed(e: StampedEvent, replay: boolean) {
    let out = e
    if (!(e.sid > stSid || (e.sid === stSid && e.seq > stSeq))) out = { ...e, sid: stSid, seq: stSeq + 1 }
    stSid = out.sid
    stSeq = out.seq
    try {
      deliverRemoteEvents([out], replay)
    } catch (err) {
      log('[net] event listener threw', e.type, err)
    }
    if (replay) stats.eventsDelivered++
    else stats.eventsSkipped++
  }
  function remember(e: StampedEvent) {
    world.recent.push(e)
    if (world.recent.length > NET.recentMax) world.recent.splice(0, world.recent.length - NET.recentMax)
  }
  /** deliver buffered events in order; a hole stops delivery until it is filled or we give up on it */
  function drainEvents() {
    const giveUp = gapSince >= 0 && clock - gapSince > NET.gapGiveUp
    if (evBuf.size) {
      const list = [...evBuf.values()].sort((a, b) => evKey(a) - evKey(b))
      for (const e of list) {
        const k = evKey(e)
        if (e.sid < curSid || (e.sid === curSid && e.seq <= curSeq)) {
          evBuf.delete(k)
          continue
        }
        const expected = (e.sid === curSid && e.seq === curSeq + 1) || (e.sid > curSid && e.seq === 1)
        if (!expected && !giveUp) break
        evBuf.delete(k)
        curSid = e.sid
        curSeq = e.seq
        const s = world.session
        remember(e)
        // the last events of the session that just ended (essenceReturned{restart}...) arrive together with the new
        // session: they are replayed when I followed that session without a hole, never after a give-up
        feed(e, e.sid === s.id ? s.time - e.at < NET.staleEvent : expected)
      }
    }
    let gap = evBuf.size > 0
    if (!gap && lastSessSid >= 0) {
      if (lastSessSid > curSid) {
        if (lastSessSeq > 0) gap = true
        else {
          curSid = lastSessSid
          curSeq = 0
        }
      } else if (lastSessSid === curSid && lastSessSeq > curSeq) gap = true
    }
    if (gap && giveUp && evBuf.size === 0) {
      // lost for good (the host's ring no longer has them): skip ahead
      curSid = lastSessSid
      curSeq = lastSessSeq
      gap = false
    }
    if (gap) {
      if (gapSince < 0) gapSince = clock
      needEvents = true
    } else {
      gapSince = -1
      needEvents = false
    }
  }

  function applySnapshot(m: any) {
    if (typeof m.n !== 'number' || !Array.isArray(m.S) || !Array.isArray(m.H)) return
    if (hostChanged) {
      hostChanged = false
      freshPending = !isContinuation(m.S)
      if (freshPending) appliedHash.clear()
    } else if (m.n <= lastSnapN) return // late duplicate / reordered packet
    lastSnapN = m.n
    const T: string[] = Array.isArray(m.T) ? m.T : ['']
    const S: any[] = m.S

    if (Array.isArray(m.G)) for (const row of m.G) if (Array.isArray(row)) geo.set(row[0], { hash: hashRow(row), row })
    let missing = 0
    for (const d of m.H) {
      const g = geo.get(d[0])
      if (!g || g.hash !== d[1]) {
        needGeo.add(d[0])
        missing++
      }
    }
    // intents the host applied: mine leave the outbox, the others are remembered for a possible hand-over
    if (m.a && typeof m.a === 'object') {
      for (const id of Object.keys(m.a)) {
        const list: number[] = m.a[id]
        if (!Array.isArray(list)) continue
        if (id === me) {
          if (list[0] !== epoch) continue
          for (let i = 1; i < list.length; i++) {
            const at = outbox.findIndex((p) => p.seq === list[i])
            if (at >= 0) outbox.splice(at, 1)
          }
        }
        const sf = seenOf(id, list[0])
        for (let i = 1; i < list.length; i++) sf.seqs.set(list[i], clock)
      }
    }
    const fresh = freshPending || !synced
    // a first copy must be complete; later a head whose geometry is still on its way is simply skipped
    if (fresh && missing > 0) return

    // --- session (keep my smoothly running clock unless it is far off) ---
    const s = world.session
    const myTime = s.time
    const sameSession = !fresh && s.id === S[S_ID]
    const prevSnapTime = snapTime
    decSession(S, s)
    timeRate = sameSession ? (S[S_TIME] > prevSnapTime + 1e-6 ? 1 : 0) : rankOf(s.phase) === 2 ? 1 : 0
    snapTime = S[S_TIME]
    snapAt = clock
    if (sameSession && Math.abs(myTime - snapTime) <= 0.75) s.time = myTime

    // --- body turn + walk (the same object stays: bodyYaw() / bodyPos() read world.body + my session time) ---
    if (Array.isArray(m.B)) decBody(m.B, world.body ?? (world.body = freshBody()))

    // --- players ---
    const keep = new Set<string>()
    if (Array.isArray(m.P)) {
      for (const r of m.P) {
        const id = typeof r[0] === 'number' ? T[r[0]] ?? '' : String(r[0])
        keep.add(id)
        decPlayer(r, T, world.players[id] ?? (world.players[id] = {} as PlayerRecord))
      }
    }
    syncDict(world.players, keep)

    // --- heads ---
    keep.clear()
    for (const d of m.H as any[][]) {
      const id: number = d[0]
      const g = geo.get(id)
      const ok = !!g && g.hash === d[1]
      let h = world.heads[id]
      if (!h) {
        if (!ok) continue
        h = world.heads[id] = {} as HeadRecord
        appliedHash.delete(id)
      }
      keep.add(String(id))
      if (ok && appliedHash.get(id) !== g!.hash) {
        applyHeadSlow(h, g!.row)
        if (slowHasFast(g!.row)) applyHeadFast(h, slowFastPart(g!.row), [])
        appliedHash.set(id, g!.hash)
      }
      if (!fastRowIsShort(d)) applyHeadFast(h, fastPart(d), T)
    }
    syncDict(world.heads, keep)
    for (const id of appliedHash.keys()) if (!keep.has(String(id))) appliedHash.delete(id)

    // --- attacks, essences ---
    keep.clear()
    if (Array.isArray(m.A)) {
      for (const r of m.A) {
        keep.add(String(r[0]))
        decAttack(r, T, world.attacks[r[0]] ?? (world.attacks[r[0]] = {} as AttackRecord))
      }
    }
    syncDict(world.attacks, keep)
    keep.clear()
    if (Array.isArray(m.O)) {
      for (const r of m.O) {
        keep.add(String(r[0]))
        decEssence(r, T, world.essences[r[0]] ?? (world.essences[r[0]] = {} as EssenceRecord))
      }
    }
    syncDict(world.essences, keep)

    // --- events ---
    const events: StampedEvent[] = Array.isArray(m.E) ? m.E.filter(validEvent) : []
    lastSessSid = s.id
    lastSessSeq = s.eventSeq
    if (fresh) {
      // late join / different host lineage: take the state, replay nothing
      events.sort((a, b) => evKey(a) - evKey(b))
      world.recent.length = 0
      for (const e of events) {
        remember(e)
        feed(e, false)
      }
      evBuf.clear()
      curSid = s.id
      curSeq = s.eventSeq
      gapSince = -1
      needEvents = false
    } else {
      for (const e of events) if (e.sid > curSid || (e.sid === curSid && e.seq > curSeq)) evBuf.set(evKey(e), e)
      drainEvents()
    }
    freshPending = false
    synced = true
    stats.snapshotsApplied++
  }

  // -------------------------------------------------------------------------------------------------------------
  // receiving
  // -------------------------------------------------------------------------------------------------------------
  function claim(p: Peer) {
    // p says it is a host
    if (isHost) {
      const s = world.session
      if (better(p.rank, p.since, p.id, rankOf(s.phase), hostSince, me)) demote(p.id)
      else if (clock - lastHello > 0.3) helloNow = true // the other one has to learn that I outrank it
      return
    }
    if (hostId === p.id) return
    const cur = peers.get(hostId)
    if (!cur || better(p.rank, p.since, p.id, cur.rank, cur.since, cur.id)) follow(p.id)
  }

  function handle(m: any) {
    if (!m || typeof m !== 'object' || m.v !== NET_VERSION || typeof m.f !== 'string' || m.f === '' || m.f === me) return
    stats.recv++
    const from: string = m.f
    let p = peers.get(from)
    if (!p || !p.heard) {
      if (!p) {
        p = { id: from, last: clock, heard: true, host: false, rank: 0, since: 0, suspectAt: 0 }
        peers.set(from, p)
      }
      p.heard = true
      helloNow = true // answer right away so the newcomer finds us
      snapDirty = true
      // a newcomer needs every head's geometry: push it instead of waiting to be asked
      if (isHost) for (const id of hostHash.keys()) if (!geoQueue.has(id)) geoQueue.set(id, 1)
    }
    p.last = clock
    p.suspectAt = 0
    leftIds.delete(from)

    switch (m.k) {
      case 'z': {
        if (typeof m.d !== 'string' || typeof m.c !== 'number' || typeof m.i !== 'number') return
        let c = chunks.get(from)
        if (!c || c.m !== m.m) {
          c = { m: m.m, parts: new Array(m.c), got: 0 }
          chunks.set(from, c)
        }
        if (c.parts[m.i] === undefined) {
          c.parts[m.i] = m.d
          c.got++
        }
        if (c.got === m.c) {
          chunks.delete(from)
          let inner: unknown
          try {
            inner = JSON.parse(c.parts.join(''))
          } catch {
            return
          }
          stats.recv--
          handle(inner)
        }
        return
      }
      case 'h': {
        p.rank = +m.r || 0
        p.since = +m.w || 0
        const wasHost = p.host
        p.host = !!m.h
        if (p.host) claim(p)
        else if (!isHost && hostId === from && wasHost) {
          // my host stepped down (it found a better one): wait for that one's claim
          hostId = ''
          hostlessSince = clock
          hostlessBase = NET.abdicateWait
        }
        return
      }
      case 's': {
        p.rank = +m.r || 0
        p.since = +m.w || 0
        p.host = true
        claim(p)
        if (!isHost && hostId === from) applySnapshot(m)
        return
      }
      case 'i': {
        if (!isHost) return // not for me; the sender retries until the real host acks
        const sf = seenOf(from, +m.e || 0)
        if (Array.isArray(m.q)) {
          for (const item of m.q) {
            if (!Array.isArray(item) || typeof item[0] !== 'number') continue
            const it = item[1] as Intent
            if (!it || typeof it !== 'object' || !RELIABLE[it.t]) continue
            const dup = sf.seqs.has(item[0])
            sf.seqs.set(item[0], clock) // (re)ack
            if (!dup) apply(it, from)
          }
        }
        if (Array.isArray(m.p) && typeof m.p[0] === 'number' && m.p[0] > sf.psN && m.p[1] && m.p[1].t === 'playerState') {
          sf.psN = m.p[0]
          apply(m.p[1] as Intent, from)
        }
        if (Array.isArray(m.q) && m.q.length) snapDirty = true
        return
      }
      case 'n': {
        if (!isHost) return
        if (Array.isArray(m.g)) for (const id of m.g) if (typeof id === 'number' && !geoQueue.has(id)) geoQueue.set(id, 1)
        if (typeof m.e === 'number' && typeof m.es === 'number') {
          if (needEvSid < 0 || m.es < needEvSid || (m.es === needEvSid && m.e < needEvSeq)) {
            needEvSid = m.es
            needEvSeq = m.e
          }
          needEvLeft = 2
        }
        snapDirty = true
        return
      }
      case 'c': {
        if (typeof m.n !== 'string') return
        try {
          deliverCosmetic(m.n, m.d, from)
        } catch (err) {
          log('[net] cosmetic listener threw', err)
        }
        return
      }
    }
  }

  // -------------------------------------------------------------------------------------------------------------
  // intents
  // -------------------------------------------------------------------------------------------------------------
  function route(intent: Intent) {
    if (isHost) {
      // zero latency, zero network: the solo / host path
      hostApply(intent, world.local.id)
      return
    }
    if (intent.t === 'playerState') {
      psLatest = intent
      psDirty = true
      return
    }
    if (!RELIABLE[intent.t]) return // 'leave' is only ever injected by the host's net layer
    outbox.push({ seq: ++seq, intent, tries: 0, nextAt: 0, age: 0 })
  }
  function flushIntents(dt: number) {
    if (hostId === '') return // nobody to send to: keep everything, the clocks of the retries stand still
    // while the host is silent (it may be gone) nothing expires: the next host will get whatever is still here
    const hp = peers.get(hostId)
    const silent = !hp || clock - hp.last > 1.0
    const q: unknown[] = []
    for (let i = outbox.length - 1; i >= 0; i--) {
      const p = outbox[i]
      if (silent) {
        if (p.nextAt > clock) continue
        p.nextAt = clock + NET.retryEvery
        q.unshift([p.seq, p.intent])
        continue
      }
      p.age += dt
      if (p.tries >= NET.retryMax || p.age > NET.intentMaxAge) {
        if (p.nextAt <= clock) {
          outbox.splice(i, 1)
          stats.intentsDropped++
        }
        continue
      }
      if (p.nextAt > clock) continue
      if (p.tries > 0) stats.intentsRetried++
      else stats.intentsSent++
      p.tries++
      p.nextAt = clock + NET.retryEvery
      q.unshift([p.seq, p.intent])
    }
    const wantPs = psDirty && psLatest !== undefined && clock - lastPsAt >= NET.playerStateEvery
    if (!q.length && !wantPs) return
    const body: Record<string, unknown> = { e: epoch }
    if (q.length) body.q = q
    if (psLatest && (wantPs || q.length)) {
      body.p = [++psN, psLatest]
      psDirty = false
      lastPsAt = clock
    }
    send('i', body)
  }

  // -------------------------------------------------------------------------------------------------------------
  // tick
  // -------------------------------------------------------------------------------------------------------------
  function tick(dt: number) {
    clock += dt
    const l = world.local
    if (l.id === '') {
      // my id is not known yet: plain solo host, nothing goes out
      transport.recv()
      l.isHost = true
      l.peers = 1
      return
    }
    if (me === '') {
      me = l.id
      helloNow = true
    }

    for (const inc of transport.recv()) {
      try {
        handle(inc.msg)
      } catch (err) {
        log('[net] bad message', err)
      }
    }

    // --- presence ---
    for (const p of peers.values()) {
      const gone = clock - p.last > NET.peerTimeout || (p.suspectAt > 0 && clock - p.suspectAt > NET.suspectTimeout && clock - p.last > NET.suspectTimeout)
      if (!gone) continue
      peers.delete(p.id)
      chunks.delete(p.id)
      if (isHost && world.players[p.id] && !leftIds.has(p.id)) {
        leftIds.add(p.id)
        stats.leavesInjected++
        log(`[net] ${p.id} is gone -> leave`)
        apply({ t: 'leave' }, p.id)
        snapDirty = true
      }
    }

    if (isHost) {
      noteStateCursor()
      // players in the state that nobody vouches for (taken over from the previous host) get the same timeout
      for (const id of Object.keys(world.players)) {
        if (id === me || peers.has(id) || leftIds.has(id)) continue
        peers.set(id, { id, last: clock, heard: false, host: false, rank: 0, since: 0, suspectAt: 0 })
      }
      const s = world.session
      if (livePeers(NET.peerTimeout) > 0) {
        if (s.eventSeq !== lastSeqSent || s.id !== lastSidSent) snapDirty = true
        const since = clock - lastSnapAt
        if (since >= NET.snapEvery || (snapDirty && since >= NET.snapMinGap)) sendSnapshot()
      } else {
        // alone: nothing to send, and nothing piles up for the day somebody arrives
        if (s.eventSeq !== lastSeqSent || s.id !== lastSidSent) {
          lastSeqSent = s.eventSeq
          lastSidSent = s.id
          evSent.clear()
          for (const e of world.recent) evSent.set(evKey(e), NET.eventRedundancy)
        }
      }
    } else {
      // --- is my host still there? ---
      if (hostId !== '') {
        const hp = peers.get(hostId)
        if (!hp || clock - hp.last > NET.hostTimeout) {
          log(`[net] ${me} lost host ${hostId}`)
          if (hp) hp.host = false
          hostId = ''
          hostlessSince = clock
          hostlessBase = 0
        }
      }
      if (hostId === '') {
        // election: the synced client with the lowest id goes first, the others give it time
        let before = 0
        const iAmSynced = synced
        for (const p of peers.values()) {
          if (!p.heard || clock - p.last > NET.hostTimeout) continue
          if (!iAmSynced || p.id < me) before++
        }
        if (clock >= hostlessSince + hostlessBase + before * NET.electStagger) becomeHost(before === 0 ? 'next in line' : 'nobody else claimed')
      }
    }

    if (!isHost) {
      // --- shared clock between snapshots ---
      if (synced) {
        const s = world.session
        // keep running while the host is silent (up to a hand-over), so the next host continues without a jump
        const target = snapTime + timeRate * Math.min(NET.extrapolateMax, clock - snapAt)
        const err = target - s.time
        if (Math.abs(err) > 0.75) s.time = target
        else s.time += Math.max(0, dt * timeRate + err * Math.min(1, dt * 5))
        drainEvents()
      }
      flushIntents(dt)
      if (hostId !== '' && (needGeo.size > 0 || needEvents) && clock - lastNeed >= NET.needEvery) {
        lastNeed = clock
        stats.needsSent++
        const body: Record<string, unknown> = {}
        if (needGeo.size) body.g = [...needGeo]
        if (needEvents) {
          body.es = curSid
          body.e = curSeq
        }
        needGeo.clear()
        send('n', body)
      }
    }

    if (helloNow || clock - lastHello >= NET.helloEvery) sendHello()

    const n = livePeers(NET.peerTimeout)
    l.isHost = isHost
    l.peers = 1 + n
    stats.role = isHost ? (n > 0 ? 'host' : 'solo') : hostId === '' ? 'electing' : 'client'
    stats.hostId = isHost ? me : hostId
    stats.peers = 1 + n
    stats.synced = isHost || synced
  }

  setIntentRouter(route)
  setCosmeticSender((name, data) => {
    if (me === '' || livePeers(NET.peerTimeout) === 0) return
    send('c', { n: name, d: data })
  })

  return {
    tick,
    stats,
    /** the engine saw this player's avatar leave the scene: do not wait the full timeout */
    leaveHint(id: string) {
      const p = peers.get(id)
      if (p && p.suspectAt === 0) p.suspectAt = clock
    },
    peerIds: () => [...peers.values()].filter((p) => p.heard).map((p) => p.id),
    pendingIntents: () => outbox.length
  }
}
export type NetCore = ReturnType<typeof createNet>
