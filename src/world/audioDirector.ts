// HYDRA - audio director (Phase 28, Agent D). Plays ONLY what nothing else plays:
//   * a per-element roar (hydra/roar_fire | roar_ice | roar_lightning) when a head of that element starts a BREATH
//     (fireBreath / iceBreath) or a BITE: positional at the head, rate-limited per element and globally. Storm heads
//     have no breath attack, so the storm roar is heard on their bites (and in the awakening, which fx.ts plays).
//   * the danger-2 layer `hydra/music_danger` (unpitched heartbeat / drums, 10 s loop) on its OWN AudioSource, on top
//     of the battle loop that fx.ts owns. Started / stopped on state CHANGE only; silent in LOBBY / HEART / VICTORY /
//     DEFEAT and reset when the session changes.
//   * Phase 30, from the attack RECORDS (same on every client, a record that is missing or seen late costs nothing):
//     TITAN STOMP (kind 'stomp', the body, headId 0): hydra/stomp_roar when the wind-up starts, hydra/stomp_slam at
//     start + windup + HYDRA.stomp.slamAt (the feet land, positional at the record's targetPos) and, with it,
//     hydra/stomp_wave (the ring's rumble, as long as the ring runs). ELEMENTAL GUARD (kind 'guard'):
//     hydra/guard_block when a slash lands on a head that is up in a guard record. Each once per record; nothing for
//     an interrupted record, nothing outside FIGHT, nothing when the moment was seen more than `late` seconds late.
//   * Phase 31b: the drums step up with the head milestones (12 / 24 / 48 / 96 living heads, from session.activeHeads):
//     the danger layer louder, then a second copy of it at 1.5 x speed, then louder, then at double time (tuning.ts
//     MILESTONE). Below 12 living heads nothing changes.
// Not here on purpose (fx.ts / attacks / player already play them): awakening roars, bite_windup / bite_snap, breath
// loops, the positional hydra/heart_beat at danger 2, every hit / sever / seal / split sound, the music beds.
// Everything is state- or event-driven and tolerates missing records. Wire-up: call initAudioDirector() once.
import { engine, AudioSource, Transform } from '@dcl/sdk/ecs'
import type { Entity } from '@dcl/sdk/ecs'
import { ARENA, HYDRA, RULES } from '../shared/config'
import { MILESTONE } from './tuning'
import { clock, sfx, v } from '../shared/kit'
import { bodyPos, lateStage, now, onEvent, pose, world } from '../shared/state'
import type { Element, V3 } from '../shared/types'

/** Tunables. */
export const AUDIO_DIRECTOR = {
  /** Volume of the roar on a breath / on a bite (the bite already has its own wind-up growl from fx.ts). */
  roarBreath: 0.75,
  roarBite: 0.55,
  /** Seconds between two roars of the same element / between any two roars. */
  perElement: 7,
  global: 2.6,
  /** No attack roar this early in a session: the awakening roars (fx.ts, 2.4 - 3.3 s plus tails) own that time. */
  quietUntil: HYDRA.awakenSeconds + 2.4,
  /** Split heads are smaller relatives: their roar is pitched up by this much per generation (capped). */
  pitchPerGeneration: 0.07,
  pitchMax: 1.25,
  /** Danger layer: volume, and the seconds danger 2 must hold before it starts (it stops at once). */
  layerVolume: 0.3,
  layerHold: 1.0,
  /** Phase 30 stomp: volumes (roar positional above the body, slam positional at the impact, the ring's rumble not positional). */
  stompRoar: 1,
  stompSlam: 1,
  stompWave: 0.7,
  /** The roar is only played while at least this much of the wind-up is still to come (late join / long frame). */
  stompRoarMinLeft: 0.5,
  /** A slam seen more than this many seconds late stays silent rather than be wrong. */
  late: 0.5,
  /** Guard: volume of the clang (positional at the hit; not positional for my own slash). */
  guardBlock: 1,
  /** Phase 36: voices of their own for the big moments (kit.sfx hands out 14 in a ring: storm slashes recycle it in ~1 s). */
  bigVoices: 10,
  /** Seconds without an attack roar of a head after any big roar of fx.ts (all heads, split, last stand). */
  roarRest: 3.2,
  /** Last stand (state.lateStage() 2 for the first time in a battle): delay after it is seen, volume, pitch. */
  lastStandAt: 0.2,
  lastStandVolume: 1,
  lastStandPitch: 0.76
}

/**
 * Phase 36: a big moment (sever, seal, split, roars, stomp, danger, overload ...) on a voice that the small combat
 * sounds cannot steal. Same arguments as kit.sfx. The same clip twice within 0.06 s is played once.
 */
const bigVoices: Entity[] = []
const bigStarted: number[] = []
let bigNext = 0
let lastBigName = ''
let lastBigAt = -100
export function bigSfx(name: string, pos?: V3, volume = 1, pitch = 1) {
  try {
    const t = clock()
    if (name === lastBigName && t - lastBigAt < 0.06) return
    lastBigName = name
    lastBigAt = t
    if (name === 'hydra/hydra_roar' || name === 'hydra/split_roar' || name.startsWith('hydra/roar_')) lastAnyRoar = Math.max(lastAnyRoar, t + AUDIO_DIRECTOR.roarRest - AUDIO_DIRECTOR.global)
    if (bigVoices.length < AUDIO_DIRECTOR.bigVoices) {
      const n = engine.addEntity()
      Transform.create(n, { position: v(ARENA.cx, 2, ARENA.cz) })
      bigVoices.push(n)
      bigNext = bigVoices.length - 1
    }
    const i = bigNext % bigVoices.length
    bigNext = (i + 1) % AUDIO_DIRECTOR.bigVoices
    const e = bigVoices[i]
    bigStarted[i] = t
    if (pos) Transform.getMutable(e).position = v(pos.x, pos.y, pos.z)
    AudioSource.createOrReplace(e, { audioClipUrl: `assets/sounds/${name}.mp3`, playing: true, loop: false, volume, pitch, global: pos === undefined })
  } catch (err) {
    sfx(name, pos, volume, pitch)
  }
}
/** The long tails of the battle that is over (defeat 6.6 s, overload 5 s) end when the next one starts. */
function stopOldBig(olderThan: number) {
  const t = clock()
  for (let i = 0; i < bigVoices.length; i++) {
    if (t - (bigStarted[i] ?? -100) < olderThan) continue
    const a = AudioSource.getMutableOrNull(bigVoices[i])
    if (a && a.playing) a.playing = false
  }
}

const ROAR: Record<Element, string> = { fire: 'hydra/roar_fire', ice: 'hydra/roar_ice', lightning: 'hydra/roar_lightning' }
const lastRoar: Record<string, number> = { fire: -100, ice: -100, lightning: -100 }
let lastAnyRoar = -100

let layer: Entity | undefined
let layerOn = false
let wantSince = -1
let lastSid = -1

/** Per attack record: 0 = new, 1 = roar decided, 2 = done (stomp) / clang played (guard). Cleared with the session. */
let bodyHeard: Record<number, number> = {}

function stompSounds() {
  const s = world.session
  if (!s || s.phase !== 'FIGHT') return
  const attacks = world.attacks ?? {}
  const st = now()
  for (const k in attacks) {
    const a = attacks[k]
    if (!a || a.kind !== 'stomp') continue
    const stage = bodyHeard[a.id] ?? 0
    if (stage >= 2) continue
    if (a.interruptedAt > 0) {
      bodyHeard[a.id] = 2
      continue
    }
    const strikeAt = a.start + a.windup
    if (stage === 0) {
      bodyHeard[a.id] = 1
      if (st < strikeAt - AUDIO_DIRECTOR.stompRoarMinLeft) {
        const c = bodyPos()
        bigSfx('hydra/stomp_roar', { x: c.x, y: 6, z: c.z }, AUDIO_DIRECTOR.stompRoar)
        lastAnyRoar = clock() // no head roar on top of the body's
      }
      continue
    }
    const slamAt = strikeAt + HYDRA.stomp.slamAt
    if (st < slamAt - 0.03) continue
    bodyHeard[a.id] = 2
    if (st > slamAt + AUDIO_DIRECTOR.late) continue
    bigSfx('hydra/stomp_slam', { x: a.targetPos.x, y: 0.5, z: a.targetPos.z }, AUDIO_DIRECTOR.stompSlam)
    bigSfx('hydra/stomp_wave', undefined, AUDIO_DIRECTOR.stompWave)
  }
}

/**
 * Phase 31b: the music one step up per head milestone (RULES.milestones 12 / 24 / 48 / 96), from STATE
 * (session.activeHeads, so a late joiner and a new host hear the same): `crowd` = 0..4 milestones the living heads
 * are at; it steps up at a milestone and down again only below MILESTONE.stepDown x that milestone.
 * Step 1 = the danger drums louder, step 2 = a second, faster drum layer (the same loop at layer2Pitch), step 3+ =
 * that layer louder. Below 12 living heads nothing here changes: the normal fight sounds exactly as before.
 */
let crowd = 0
let layerVol = -1
let layer2: Entity | undefined
let layer2Vol = 0
let layer2Pitch = 1

function crowdStep(active: number): number {
  const ms = RULES.milestones
  let up = 0
  for (let i = 0; i < ms.length; i++) if (active >= ms[i]) up = i + 1
  if (up >= crowd) return up
  let keep = crowd
  while (keep > 0 && active < ms[keep - 1] * MILESTONE.stepDown) keep--
  return keep
}

function setLayer(on: boolean, volume = AUDIO_DIRECTOR.layerVolume) {
  if (on === layerOn && (!on || volume === layerVol)) return
  layerOn = on
  if (layer === undefined) {
    if (!on) return
    layer = engine.addEntity()
    Transform.create(layer, { position: v(ARENA.cx, 2, ARENA.cz) })
  }
  if (on) {
    if (layerVol >= 0 && volume !== layerVol) {
      // only the level changes: keep the loop running where it is
      const a = AudioSource.getMutableOrNull(layer)
      if (a && a.playing) {
        a.volume = volume
        layerVol = volume
        return
      }
    }
    layerVol = volume
    AudioSource.createOrReplace(layer, { audioClipUrl: 'assets/sounds/hydra/music_danger.mp3', playing: true, loop: true, volume, global: true })
  } else {
    layerVol = -1
    const a = AudioSource.getMutableOrNull(layer)
    if (a) a.playing = false
  }
}

/** The second drum layer of the big broods (24+ living heads). `volume` 0 = off. */
function setLayer2(volume: number, pitch: number) {
  if (volume === layer2Vol && (volume <= 0 || pitch === layer2Pitch)) return
  const was = layer2Vol
  const samePitch = pitch === layer2Pitch
  layer2Vol = volume
  layer2Pitch = pitch
  if (layer2 === undefined) {
    if (volume <= 0) return
    layer2 = engine.addEntity()
    Transform.create(layer2, { position: v(ARENA.cx, 2, ARENA.cz) })
  }
  const a = AudioSource.getMutableOrNull(layer2)
  if (volume <= 0) {
    if (a) a.playing = false
  } else if (a && a.playing && was > 0 && samePitch) {
    a.volume = volume
  } else {
    AudioSource.createOrReplace(layer2, { audioClipUrl: 'assets/sounds/hydra/music_danger.mp3', playing: true, loop: true, volume, pitch, global: true })
  }
}

/**
 * Phase 36 LAST STAND: the body rears and every head roars (src/hydra, sim/core). One heavy roar, once per session id,
 * only when this client SAW the stage become 2 (a late joiner / a reload is silent). The rage roar of the same moment
 * (fx.ts, a bloodline sealed) stands for it: it has the same voices.
 */
let lateSeen = -1
let lateAt = -1
let lateDue = -1
let lateFightAt = -1
let lateStompAt = -1
function lastStandSystem() {
  const s = world.session
  if (!s || s.phase !== 'FIGHT') {
    if (!s || s.phase !== 'HEART') {
      lateSeen = -1
      lateFightAt = -1
    }
    lateAt = -1
    return
  }
  const t = clock()
  const l = lateStage()
  if (lateFightAt < 0) lateFightAt = t
  // the first 3 s belong to a late joiner's snapshot (session first, heads later): a stage found then is old. 3 = done
  if (lateSeen < 0 && l === 2) lateSeen = 3
  else if (lateSeen < 0 && t - lateFightAt > 3) lateSeen = 0
  if (lateSeen < 0) return
  if (lateSeen === 3) return
  if (l === 2 && lateSeen < 2) {
    lateSeen = 2
    lateDue = t
    lateAt = t + AUDIO_DIRECTOR.lastStandAt
  }
  if (lateSeen !== 2 || lateAt < 0 || t < lateAt) return
  // a stomp or the rage roar is running: the body roars after it, like sim and pose do (3 s at most)
  if (lateStompAt < 0) lateStompAt = t
  for (const k in world.attacks ?? {}) {
    const a = world.attacks[k]
    if (a && a.kind === 'stomp' && a.interruptedAt <= 0 && t - lateStompAt < 6) return
  }
  if (Math.abs(lastRageAt - lateDue) < 1.2) {
    lateSeen = 3 // the rage roar of this very moment stands for it
    return
  }
  if (t - lastRageAt < HYDRA.rageSeconds) return // an earlier rage roar is still running: after it
  if (l !== 2) {
    lateSeen = 0 // a head grew back while we waited
    lateStompAt = -1
    return
  }
  lateSeen = 3
  lateStompAt = -1
  const c = bodyPos()
  bigSfx('hydra/hydra_roar', undefined, AUDIO_DIRECTOR.lastStandVolume, AUDIO_DIRECTOR.lastStandPitch)
  bigSfx('hydra/stomp_roar', { x: c.x, y: 6, z: c.z }, 0.7, 0.8)
  lastAnyRoar = t + AUDIO_DIRECTOR.roarRest
}
/** Wall time at which the rage roar (a bloodline sealed) is due or was played; fx.ts calls it. */
let lastRageAt = -100
export function noteRage() {
  lastRageAt = clock()
}

function layerSystem() {
  const s = world.session
  const sid = s?.id ?? 0
  if (sid !== lastSid) {
    // a new fight (or a snapshot of another one): start clean, the state below decides again
    lastSid = sid
    wantSince = -1
    lastRoar.fire = lastRoar.ice = lastRoar.lightning = -100
    lastAnyRoar = -100
    bodyHeard = {}
    lateSeen = -1
    lateFightAt = -1
    lateAt = -1
    lateStompAt = -1
    lastRageAt = -100
    if (sid !== 0) stopOldBig(1)
    crowd = 0
    setLayer(false)
    setLayer2(0, 1)
  }
  stompSounds()
  try {
    lastStandSystem()
  } catch (err) {
    // a record vanished: no roar
  }
  const fight = s !== undefined && s.phase === 'FIGHT'
  crowd = fight && MILESTONE.enabled ? crowdStep(s.activeHeads ?? 0) : 0
  const ci = Math.min(crowd, MILESTONE.layerVolume.length - 1)
  setLayer2(fight ? MILESTONE.layer2Volume[ci] ?? 0 : 0, MILESTONE.layer2Pitch[ci] ?? 1.5)
  const want = fight && ((s.danger ?? 0) >= 2 || crowd > 0)
  if (!want) {
    wantSince = -1
    setLayer(false)
    return
  }
  const t = clock()
  if (wantSince < 0) wantSince = t
  if (t - wantSince >= AUDIO_DIRECTOR.layerHold) setLayer(true, crowd > 0 ? MILESTONE.layerVolume[ci] : AUDIO_DIRECTOR.layerVolume)
}

export function initAudioDirector() {
  onEvent('attackStart', (e) => {
    const s = world.session
    if (!s || s.phase !== 'FIGHT' || e.sid !== s.id) return
    if (e.headId === 0) return
    const breath = e.kind === 'fireBreath' || e.kind === 'iceBreath'
    if (!breath && e.kind !== 'bite') return
    if (s.time < AUDIO_DIRECTOR.quietUntil) return
    const h = world.heads?.[e.headId]
    if (!h) return
    const file = ROAR[h.element]
    if (file === undefined) return
    const t = clock()
    if (t - lastAnyRoar < AUDIO_DIRECTOR.global || t - (lastRoar[h.element] ?? -100) < AUDIO_DIRECTOR.perElement) return
    const p = pose.headPos(e.headId)
    if (!p) return
    lastAnyRoar = t
    lastRoar[h.element] = t
    const pitch = Math.min(AUDIO_DIRECTOR.pitchMax, 1 + AUDIO_DIRECTOR.pitchPerGeneration * Math.max(0, h.generation ?? 0))
    bigSfx(file, p, breath ? AUDIO_DIRECTOR.roarBreath : AUDIO_DIRECTOR.roarBite, pitch)
  })
  onEvent('headHit', (e) => {
    // a slash that lands on a head while it is UP in a guard record (on its way or holding): the scaly clang, once per record
    const s = world.session
    if (!s || s.phase !== 'FIGHT' || e.sid !== s.id) return
    const h = world.heads?.[e.headId]
    const a = h && h.attackId ? world.attacks?.[h.attackId] : undefined
    if (!a || a.kind !== 'guard' || a.headId !== e.headId || a.interruptedAt > 0) return
    if (now() > a.start + a.windup + a.active + 0.15 || (bodyHeard[a.id] ?? 0) >= 2) return
    bodyHeard[a.id] = 2
    const mine = e.by !== '' && e.by === world.local.id
    sfx('hydra/guard_block', mine ? undefined : e.pos, AUDIO_DIRECTOR.guardBlock, 0.96 + (a.seed % 4) * 0.03)
  })
  engine.addSystem(layerSystem, 890, 'hydra-audio-director')
}
