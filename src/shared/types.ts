// HYDRA: CURSE OF REGROWTH - shared contract (types).
// OWNER: main agent only. Sub-agents must NOT edit files under src/shared/. Ask for changes in your final report.
// Everything in here is plain JSON data so the net layer can ship it as-is.

export type Element = 'fire' | 'ice' | 'lightning'
/** What a player's blade carries. 'none' = the plain starting sword. */
export type BladeElement = Element | 'none'

export interface V3 {
  x: number
  y: number
  z: number
}

/**
 * Head life cycle.
 *   GROWING      a fresh child head growing out of its parent's stump (can be hit, does not attack)
 *   ALIVE        idle / tracking, may start an attack
 *   ATTACKING    wind-up + strike of world.attacks[attackId]
 *   RECOVERING   after an attack: neck lowered and exposed (bonus sever damage)
 *   SEVERED      the cut moment (short): head falls, stump writhes, nothing can be done to it yet
 *   REGENERATING stump is preparing to regrow: THIS is when a different-element slash on the stump seals it
 *   SPLITTING    regrowth was not stopped: stump forks (short, cannot be stopped any more)
 *   SPLIT        terminal: two children exist, this record only remains as the trunk they grow from
 *   SEALED       terminal: stump permanently destroyed
 */
export type HeadState =
  | 'GROWING'
  | 'ALIVE'
  | 'ATTACKING'
  | 'RECOVERING'
  | 'SEVERED'
  | 'REGENERATING'
  | 'SPLITTING'
  | 'SPLIT'
  | 'SEALED'

/** Two attacks per element. A = the wide / area one, B = the projectile / precise one. */
export type AttackKind =
  | 'fireBreath' // fire A: wide cone of flame swept over the ground
  | 'fireBomb' // fire B: lobbed explosive ball with a ground marker
  | 'iceBreath' // ice A: freezing breath that leaves a slowing ice patch
  | 'iceShard' // ice B: volley of ice shards
  | 'boltShot' // lightning A: fast straight bolt
  | 'skyStrike' // lightning B: ground markers, then strikes from above
  | 'bite' // any head: rears back, locks a point, lunges at it; a miss leaves the neck low and exposed
  | 'neckSweep' // any head (optional): low sideways sweep of neck + head
  | 'tailSweep' // the BODY (headId 0): tail swings across the rear half-circle, see neckMath.tailAngle
  | 'stomp' // Phase 30 TITAN STOMP, the BODY (headId 0): rears up on the hind legs (wind-up), slams both front feet down, a ground shockwave ring runs outwards from targetPos (WORLD, between the front feet). Shared timing: neckMath.stompLift / stompWaveRadius, numbers in HYDRA.stomp. Feet above HYDRA.stomp.jumpClear when the ring passes = no damage.
  | 'claw' // Phase 33 CLAW, the BODY (headId 0): one front foot is raised and slammed on targetPos (WORLD, ground, within HYDRA.claw.reach of that foot's neutral place). Side = seed & 2 (set: body-local +X foot). Curve: neckMath.clawLift; it lands at start + windup + HYDRA.claw.slamAt. The answer to a player who hugs the body.
  | 'guard' // Phase 29 ELEMENTAL GUARD: not an attack. A head of the SAME element as an incoming slash throws its neck into the slash's path to shield another head. headId = the guarding head, seed = id of the head it protects, targetPos = WORLD point in the air where its head goes (on the slash path), targetId = the player it reacts to. windup = time to get there (neckMath.guardLunge 0 -> 1), active = it holds there, recover = it droops, exposed (the counter-attack window). No hazard, no damage to players.

/** Original heads use both attacks; split heads may specialise in one. */
export type Specialty = 'both' | 'A' | 'B'

export interface HeadRecord {
  /** Unique per session, never reused. Originals are 1 (fire), 2 (ice), 3 (lightning). */
  id: number
  /** 0 for the three originals. */
  parentId: number
  /** Id of the original head this one descends from (1..3). */
  lineageId: number
  element: Element
  /** 0 = original, 1 = first split, ... */
  generation: number
  state: HeadState
  /** Session time (world.session.time) at which `state` was entered. */
  stateSince: number
  hp: number
  maxHp: number
  specialty: Specialty

  // --- neck geometry (fixed at creation, see shared/neckMath.ts) ---
  /** World position where this neck starts (body shoulder for originals, parent's stump for children). */
  root: V3
  /** Unit vector: initial growth direction of the neck. */
  dir: V3
  /** Neck length in metres (root to head base). */
  length: number
  /** Visual / hit-box scale factor of head and neck (1 = original). */
  scale: number
  /** Movement speed factor (children are smaller but faster). */
  speed: number

  // --- severing / regrowth ---
  /**
   * Phase 27: number of attackable neck segments (index 0 = lowest, nearest the root). Segment i covers the neck
   * fraction neckMath.segRange(segCount, i); find it from a hit with neckMath.segIndexAt(segCount, t).
   * Each has its own durability: the segment whose segHp reaches 0 is WHERE the neck is cut.
   */
  segCount: number
  segHp: number[]
  segMax: number[]
  /** Segment that was cut (-1 while the head lives). */
  cutSeg: number
  /** Fraction of the neck (0..1 from root) where it WAS cut = middle of cutSeg. 0 while the head lives. */
  cutT: number
  /** BODY-LOCAL position of the stump tip = neckMath.restPoint(head, cutT). Only valid once severed (cutSeg >= 0). */
  stump: V3
  /** Focus fire (host): segment hit last, consecutive hits on it (0..), session time the streak expires. */
  focusSeg: number
  focusCount: number
  focusUntil: number
  /** Interrupt (host): stagger built up during the current wind-up; no new interrupt before noInterruptUntil. */
  poise: number
  noInterruptUntil: number
  /** True while this is an original head's very first cut: regrowth cannot be stopped by anything. */
  forced: boolean
  /** Session time when REGENERATING started / when it ends and the stump splits. 0 = not regenerating. */
  regenStart: number
  regenEnd: number
  /** Ground position where the severed head came to rest (0,0,0 until severed). */
  dropPos: V3
  /** Essence orb created by this head's severing (0 = none yet). */
  essenceId: number
  /** Player who severed it / sealed it ('' = n/a). */
  severedBy: string
  sealedBy: string

  // --- status effects (session times; 0 = off) ---
  slowUntil: number
  burnUntil: number
  /** Short flinch after a head (not neck) hit. */
  staggerUntil: number

  /** Attack being performed while ATTACKING / RECOVERING (0 = none). Index into world.attacks. */
  attackId: number
  /** Player the head is watching ('' = nobody). Drives the idle look-at on every client. */
  targetId: string
  /** Session time before which this head starts no new attack (host bookkeeping, survives hand-over). */
  nextAttackAt: number
  /** Player whose fire is burning this head ('' = none). */
  burnBy: string
}

export interface AttackRecord {
  id: number
  /** 0 = the body itself (tailSweep). */
  headId: number
  kind: AttackKind
  element: Element
  /** Player it was aimed at. */
  targetId: string
  /** Aim point locked when the wind-up began (ground position). Hazards may still home a little, locally. */
  targetPos: V3
  /** Session times. windup: [start, start+windup), strike: [.., +active), recovery: [.., +recover). */
  start: number
  windup: number
  active: number
  recover: number
  /** Deterministic random seed so every client spawns the same pattern. */
  seed: number
  /** Phase 27: session time at which players INTERRUPTED this attack during its wind-up (0 = not interrupted). From then on: no hazard, no damage; the head recoils and droops (exposed). */
  interruptedAt: number
  /**
   * Phase 31 INTERCEPT: bitmask of this attack's projectiles that a player's slash cut out of the air
   * (bit i = lob index i of attacks/patterns.bombs / shards). A cut projectile never lands: no damage, no explosion,
   * no marker. Only fireBomb / iceShard use it; 0 for everything else.
   */
  cut: number
}

/**
 * Where the hydra's body points. The body turns in place around HYDRA.body (it never translates).
 * yaw is in radians about +Y, 0 = facing -Z (the spawn), same sense as a DCL Y rotation: the entity rotation is
 * Quaternion.fromEulerDegrees(0, yaw * 180 / PI, 0). Current value = state.bodyYaw(): eased from yaw0 (at t0) to
 * yaw1 (at t1), session times. ALL head geometry (root, dir, stump) is stored in the BODY-LOCAL frame = the world
 * frame at yaw 0; use state.localToWorld / worldToLocal. Fallen heads, orbs and dropPos are WORLD positions.
 */
export interface BodyState {
  yaw0: number
  yaw1: number
  t0: number
  t1: number
  /**
   * Phase 27: the body also WALKS (short, heavy steps). Centre on the ground eased from (x0, z0) at m0 to (x1, z1)
   * at m1 (session times); current = state.bodyPos(). Home = HYDRA.body; it stays inside HYDRA.roam.
   * Body-local frame = rotate about the body centre by yaw, then move with the centre.
   */
  x0: number
  z0: number
  x1: number
  z1: number
  m0: number
  m1: number
}

export interface EssenceRecord {
  id: number
  element: Element
  /** The severed head it came from. */
  headId: number
  /** World position where the orb floats when nobody owns it (above the fallen head, always reachable). */
  pos: V3
  /** userId of the holder, '' = lying in the world. */
  ownerId: string
}

export interface PlayerRecord {
  /** userId (wallet address or guest id), lower-case. */
  id: string
  name: string
  /** Pressed START / joined the running battle. Players who did not join are never targeted. */
  joined: boolean
  alive: boolean
  hp: number
  /** Feet position, scene-relative. */
  pos: V3
  /** Essence held (0 = none) and the blade element that follows from it. Host-authoritative. */
  essenceId: number
  element: BladeElement
  /** Session time of the last presence message (host bookkeeping). */
  lastSeen: number
  /**
   * Phase 31 AWAKENING: the element whose FIRST acquisition in this battle still owes this player ONE empowered
   * slash ('none' = nothing pending). Set by the host on a first absorb (FIGHT only); cleared when that slash
   * connects, when the player takes another essence, dies, leaves, or the battle restarts.
   */
  awaken: BladeElement
}

export type Phase =
  | 'LOBBY' // start screen, hydra idles, nobody fights
  | 'FIGHT'
  | 'HEART' // every head is gone: the cursed heart is exposed. Phase 31: it must be struck ONCE BY EACH ELEMENT (fire, frost, storm; any order, any player) = session.heart reaches 7. No hydra attack runs in this phase.
  | 'VICTORY'
  | 'DEFEAT'

export type DefeatReason = 'overload' | 'wipe'
/** 0 normal (<=6 projected heads), 1 danger (7-9), 2 overload imminent (10-12). */
export type DangerLevel = 0 | 1 | 2

export interface SessionState {
  /** Increases on every (re)start. Events / intents of an older session are ignored. */
  id: number
  phase: Phase
  /** Seconds since this session's fight began. Host-driven; clients extrapolate between snapshots. */
  time: number
  /** Lineage ids (1..3) of original heads that were severed at least once. */
  originalsSevered: number[]
  /** Heads that can act (GROWING/ALIVE/ATTACKING/RECOVERING). */
  activeHeads: number
  /** Phase 31b: the most living heads this battle ever had at once (result card; milestones are announced when it first reaches RULES.milestones). */
  peakHeads: number
  /** activeHeads + 2 for every stump that is still going to split (SEVERED/REGENERATING/SPLITTING). */
  projectedHeads: number
  danger: DangerLevel
  /** Number of joined players this session is balanced for, and the HP multiplier that follows. */
  playerCount: number
  hpScale: number
  defeatReason: DefeatReason | ''
  /** Fight duration when it ended (victory or defeat). */
  endTime: number
  /** Id counters (host only writes them). */
  nextHeadId: number
  nextEssenceId: number
  nextAttackId: number
  eventSeq: number
  /**
   * Phase 31 HEART SEAL: bitmask of the elements that have struck the exposed heart (config.ELEMENT_BIT: fire 1,
   * ice 2, lightning 4). 7 (config.HEART_ALL) = destroyed -> VICTORY. Read it with state.heartHas / heartCount.
   */
  heart: number
  /** Who struck it with [fire, ice, lightning] (same order as config.ELEMENTS; '' = not yet). */
  heartBy: string[]
  /**
   * Phase 31 ESSENCE HEAL: per player id, bitmask (config.ELEMENT_BIT) of the elements that player has absorbed at
   * least once in THIS battle. Not reset by death, leaving or re-joining: only a new battle clears it.
   */
  taken: Record<string, number>
}

// ---------------------------------------------------------------------------
// Intents: what a client asks the host to do. `eid` = unique per intent (dedupe), built with intents.newEid().
// The host never trusts numbers from the client: damage, blade element and results are computed host-side.
// ---------------------------------------------------------------------------
export type HitZone = 'neck' | 'head'

/** Phase 29: what the host may know about a player's attack in progress (for the guard AI). All WORLD space. */
export interface PlayerAim {
  /** true from the click until the slash leaves (or the wind-up is cancelled). */
  winding: boolean
  /** Blade the slash will have. */
  el: BladeElement
  /** Head under the crosshair (0 = none) and where the slash would start / the point it is aimed at right now. */
  headId: number
  from: V3
  to: V3
  /** Seconds until the slash leaves (wind-up remaining). */
  eta: number
}

export type Intent =
  | { t: 'start' } // LOBBY -> FIGHT (anyone)
  | { t: 'restart' } // VICTORY / DEFEAT -> FIGHT (anyone)
  | { t: 'join' } // enter a battle already running
  | { t: 'hit'; eid: string; headId: number; zone: HitZone; pos: V3; seg: number; slashId: number; aw?: boolean } // a slash of mine hit a living head / neck. seg = neck segment index (-1 for zone 'head'), slashId = unique per slash of mine (one slash damages one head once). Phase 31: aw = this slash was released as my AWAKENED slash (the host only honours it while PlayerRecord.awaken matches my blade; the first hit consumes it)
  | { t: 'stumpHit'; eid: string; headId: number; pos: V3 } // a slash of mine hit a stump directly
  | { t: 'absorb'; eid: string; essenceId: number } // I finished holding LMB on this orb
  | { t: 'heartHit'; eid: string; pos?: V3 } // a slash of mine hit the exposed heart (the host reads my blade element: see Phase 'HEART')
  | { t: 'intercept'; eid: string; attackId: number; idx: number; pos: V3 } // Phase 31: a slash of mine cut projectile `idx` (lob index) of this fireBomb / iceShard attack out of the air at `pos`
  | { t: 'playerState'; hp: number; alive: boolean; pos: V3; joined: boolean; name: string; aim?: PlayerAim } // presence, ~5 Hz; sent at once when a wind-up starts / is cancelled
  | { t: 'leave' } // injected by the net layer when a player is gone

// ---------------------------------------------------------------------------
// Game events: host -> everyone, delivered exactly once per client, in order (seq). Late joiners do not get
// old events; they build everything from the state (world.heads etc.). So: visuals that must exist for a late
// joiner (fallen heads, sealed stumps, orbs) are drawn from STATE; events only drive one-shot feedback.
// ---------------------------------------------------------------------------
export type GameEvent =
  | { type: 'sessionStart'; sessionId: number; intro: boolean } // intro = started from the LOBBY (first encounter): clients play the ~3.5 s awakening (HYDRA.awakenSeconds). false on FIGHT AGAIN. Late joiners never get this event.
  | { type: 'headHit'; headId: number; by: string; element: BladeElement; zone: HitZone; dmg: number; hp: number; pos: V3; chained: boolean; exposed: boolean; seg: number; segHp: number; segMax: number; focus: number; awakened?: boolean } // seg = -1 for head-zone hits; focus = streak level 0..3 on that segment; awakened = this was the player's one empowered slash after a first essence (Phase 31)
  | { type: 'headBurn'; headId: number; dmg: number; hp: number } // fire damage-over-time tick
  | { type: 'headSlowed'; headId: number; until: number }
  | { type: 'headSevered'; headId: number; by: string; element: Element; cutPos: V3; headPos: V3; dropPos: V3; essenceId: number; forced: boolean; seg: number; cutT: number }
  | { type: 'attackInterrupted'; attackId: number; headId: number; by: string; kind: AttackKind; pos: V3 } // players broke a wind-up
  | { type: 'regenStart'; headId: number; forced: boolean; regenEnd: number }
  | { type: 'stumpResisted'; headId: number; by: string; reason: 'wrong' | 'none' | 'forced' | 'early' | 'late'; need: Element; pos: V3 } // slash on a stump that did not seal it; need = the element that would
  | { type: 'stumpSealed'; headId: number; by: string; element: Element; bladeElement: Element; pos: V3 }
  | { type: 'splitStart'; headId: number; pos: V3 }
  | { type: 'splitDone'; headId: number; children: [number, number] }
  | { type: 'headReady'; headId: number } // GROWING -> ALIVE
  | { type: 'attackStart'; attackId: number; headId: number; kind: AttackKind }
  | { type: 'bodyTurn'; yaw: number; seconds: number } // the body starts turning (steps, rumble)
  | { type: 'bodyMove'; x: number; z: number; seconds: number } // the body starts walking to (x, z)
  | { type: 'essenceAbsorbed'; essenceId: number; by: string; element: Element; returnedEssenceId: number; first: boolean; heal: number; awaken: boolean } // Phase 31: first = this player's FIRST acquisition of this element in this battle; heal = HP that player gains from it (0 = none; the absorbing client applies it to its own player, everybody may show it). THE ONLY HEAL IN THE GAME. awaken = that player's next slash with this element is AWAKENED (PlayerRecord.awaken was set).
  | { type: 'projectileCut'; attackId: number; idx: number; by: string; kind: AttackKind; element: Element; pos: V3; targetId: string } // Phase 31 INTERCEPT: a slash cut this projectile out of the air (exactly once per projectile). targetId = the player the attack was aimed at (by !== targetId = somebody saved an ally)
  | { type: 'heartStruck'; by: string; element: Element; count: number; mask: number; pos: V3 } // Phase 31: this element set its seal on the heart. count = 1..3 seals set, mask = session.heart afterwards. The third one is followed by 'victory' in the same tick.
  | { type: 'heartResisted'; by: string; reason: 'none' | 'repeat'; element: BladeElement; mask: number; pos: V3 } // Phase 31: a slash hit the heart but did nothing: 'none' = plain blade, 'repeat' = that element's seal is already set (rate-limited per player)
  | { type: 'essenceDenied'; essenceId: number; to: string; reason: 'taken' | 'dead' | 'gone' }
  | { type: 'essenceReturned'; essenceId: number; from: string; reason: 'swap' | 'death' | 'leave' | 'restart' }
  | { type: 'dangerChanged'; level: DangerLevel; projected: number; active: number }
  | { type: 'headMilestone'; count: number; heads: number } // Phase 31b: the battle reached count (one of RULES.milestones) living heads for the first time; heads = the exact number right now. Never a defeat: a moment to roar about.
  | { type: 'playerDied'; id: string }
  | { type: 'playerJoined'; id: string; name: string }
  | { type: 'playerLeft'; id: string }
  | { type: 'heartExposed'; pos: V3 }
  | { type: 'victory'; time: number; by: string; hitters: string[] } // by = who set the last seal; hitters = session.heartBy ([fire, ice, lightning] player ids)
  | { type: 'defeat'; reason: DefeatReason; time: number }

export type GameEventType = GameEvent['type']
export type GameEventOf<T extends GameEventType> = Extract<GameEvent, { type: T }>
/** What actually travels / is stored: the event plus its sequence number, session and session time. */
export type StampedEvent = GameEvent & { seq: number; sid: number; at: number }

/** Local-only state of THIS client's player. Written by src/player (and shared/localPlayer.ts), read by the UI. */
export interface LocalState {
  /** My userId, '' until known. */
  id: string
  name: string
  joined: boolean
  hp: number
  maxHp: number
  alive: boolean
  /** Wall-clock seconds (kit.clock()) until which I am waiting to respawn; 0 = not waiting. */
  respawnAt: number
  /** Orb under my crosshair and in range (0 = none) -> UI shows HOLD LMB TO ABSORB. */
  aimEssenceId: number
  /** Orb being absorbed and progress 0..1. */
  absorbEssenceId: number
  absorbProgress: number
  /** Phase 27 attack state machine of MY player (src/player writes, HUD reads). atkT = 0..1 progress inside the state. */
  atk: 'IDLE' | 'WINDUP' | 'RELEASE' | 'RECOVERY' | 'INTERRUPTED' | 'ABSORBING'
  atkT: number
  /** Head / segment under my crosshair (0 / -1 = none): the view may highlight it, the HUD may show its state. */
  aimHeadId: number
  aimSeg: number
  /** kit.clock() time and kind of my last slash that connected: the HUD flashes a hit marker on the crosshair. */
  hitMarkAt: number
  hitMarkKind: 'neck' | 'head' | 'stump' | 'heart' | 'sever'
  /** True when this client is the authority for the shared fight. Solo = always true. */
  isHost: boolean
  /** Number of clients the net layer currently sees (including me). */
  peers: number
  /** Phase 31: element of MY pending awakened slash ('none' = none). Written by src/player (from essenceAbsorbed.first / its release), read by the HUD. */
  awaken: BladeElement
}

/** Phase 31 INTERCEPT: a hydra projectile that is in the air right now and can be cut by a slash (see state.projectiles). */
export interface FlyingProjectile {
  attackId: number
  /** Lob index inside the attack (bit position of AttackRecord.cut). */
  idx: number
  kind: 'fireBomb' | 'iceShard'
  element: Element
  /** WORLD position of what is drawn this frame, and the radius a slash has to touch. */
  pos: V3
  radius: number
}
