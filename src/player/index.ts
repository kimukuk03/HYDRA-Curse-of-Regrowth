// HYDRA - Agent C: the player. Input (slash / absorb), presence, session start, death + respawn.
//
// ATTACK STATE MACHINE (Phase 27, world.local.atk / atkT; timings in tuning.ATTACK / STANCE)
//   IDLE --LMB--> WINDUP --(end of wind-up: the slash leaves towards the aim of THAT frame)--> RELEASE --> RECOVERY
//        --> IDLE, or straight into the next WINDUP when LMB is still held / was pressed again meanwhile.
//   WINDUP ONLY: the avatar is ROOTED (InputModifier on engine.PlayerEntity; the camera stays free). The lock is
//   deleted on the very frame the slash leaves: RELEASE / RECOVERY are only the re-attack delay, I can walk and jump.
//   Every attack uses a stance VARIANT (tuning.VARIANTS; stance.ts): sword pose, world-space blade arc, crescent roll.
//   Early cancel: a NEW press of JUMP or W/A/S/D in the first part of the wind-up drops the attack (LMB must be
//   released once afterwards). A heavy hit (>= STANCE.heavyHit) during the wind-up -> INTERRUPTED (short, no slash).
//   The lock is released in every other state, and defensively every frame.
//   Phase 29: the avatar FACES the horizontal aim (faceStep: one movePlayerTo with avatarTarget on wind-up start, one
//   more at the release when the aim turned far; STANCE.faceAim), and the host learns about the attack in progress
//   through `aim` in the playerState intent (sent at once on wind-up start / cancel / release).
//
// INPUT RULES (LMB only)
//   press, crosshair NOT on an orb in range ......... wind-up starts at once (a press during an attack is buffered)
//   hold ............................................ repeats full attack cycles
//   press, crosshair on an unowned orb within range . absorb starts (no slash); keep holding ~1 s to finish
//   hold from slashing, crosshair rests on such an orb  slashing pauses, absorb starts after ABSORB.holdDwell
//   orb under the crosshair but OUT of range ........ it is not a target at all: LMB simply slashes (the wave
//                                                     flies through orbs, they are never hit)
//   absorb cancels (no penalty) on: release, crosshair / range lost, taking a hit, dying, orb taken by somebody
//   after a finished absorb LMB must be released once before the next slash (no accidental shot)
import { engine, PointerLock, InputModifier, InputAction, PointerEventType, inputSystem, Transform, CameraMode, CameraType } from '@dcl/sdk/ecs'
import { movePlayerTo } from '~system/RestrictedActions'
import {
  clock, playerPos, camPos, camForward, teleport, keyDown, keyHeld, debugKeys, onLocalHurt, reviveLocal,
  burst, sfx, elementColor3, Color3
} from '../shared/kit'
import { ARENA, RULES } from '../shared/config'
import { world, submitIntent, newEid, onEvent, onCosmetic, sendCosmetic, myBlade, playerList, heartHas } from '../shared/state'
import type { BladeElement, PlayerAim, V3 } from '../shared/types'
import { ABSORB, AIM, ATTACK, AWAKEN, HEAL, HEARTP, INPUT, STANCE } from './tuning'
import { initStance, updateStance, resetStance, pickVariant, arcGather, arcSwing, arcSwingRemote, arcDrop, arcTip, emoteForWindup, emoteCancel, emotePlaying, emoteSpin, emoteHold, emoteAtRelease, emoteAbsorb, emoteAbsorbEnd, stanceMotion } from './stance'
import { initSlashes, updateSlashes, fireLocalSlash, fireRemoteSlash, resetSlashes, rayHitDistance, aimInfo } from './slash'
import { initSword, updateSwords, swingSword, swingSwordOf, pulseSword, stanceSword, stanceSwordOf, dropStance, dropStanceOf, absorbSword } from './sword'
import { initOrbs, updateOrbs, findAimOrb, orbAim, handPos, floorDistance, absorbBurst } from './orbs'
import { healFx } from './hitfx'
import { DASH, dash, canDash, startDash, updateDash, resetDash, onDashReady } from './dash'
import { initDashFx, updateDashFx, remoteDash } from './dashFx'

let presenceT = 0
let startedSid = -1
let wasAlive = true
let inputLockUntil = 0
let bufferUntil = 0
/** Attack state machine: seconds inside the current state, its length, the blade it was started with. */
let atkAge = 0
let atkDur = 0
let atkEl: BladeElement = 'none'
/** Stance variant of the running attack (index into tuning.VARIANTS[atkEl]). */
let atkVar = 0
let moteT = 0
/** True while MY InputModifier is on the player entity. */
let locked = false
/** LMB must be released before it does anything again. */
let latch = false
let dwell = 0
/** Absorb intent sent, waiting for the host (wall clock; 0 = not waiting). */
let awaitUntil = 0
/** Phase 31 AWAKENING: spark timer at the charged blade, and how long world.local.awaken has disagreed with my blade. */
let awMoteT = 0
let awStale = 0

/** Dust at my feet (planting / push-off). */
const DUST = Color3.create(0.5, 0.46, 0.4)

const fightOn = () => world.session.phase === 'FIGHT' || world.session.phase === 'HEART'

/**
 * Presence. `ended` = the attack that was announced is over NOW (slash left / cancelled): one message with
 * `winding: false`. While a wind-up runs every presence carries the aim of that moment (the guard AI reads it).
 */
function sendPresence(ended?: PlayerAim) {
  const l = world.local
  const p = playerPos()
  presenceT = INPUT.presenceEvery
  let aim: PlayerAim | undefined = ended
  if (!aim && l.atk === 'WINDUP' && l.alive && fightOn()) {
    const a = aimSlash()
    aim = { winding: true, el: atkEl, headId: aimInfo.headId, from: a.origin, to: a.to, eta: Math.max(0, atkDur - atkAge) }
    aimSentHead = aimInfo.headId
  }
  if (aim) submitIntent({ t: 'playerState', hp: l.hp, alive: l.alive, pos: { x: p.x, y: p.y, z: p.z }, joined: l.joined, name: l.name, aim })
  else submitIntent({ t: 'playerState', hp: l.hp, alive: l.alive, pos: { x: p.x, y: p.y, z: p.z }, joined: l.joined, name: l.name })
}
/** Head that the last `aim` I sent pointed at (a wind-up that swings onto another head tells the host at once). */
let aimSentHead = 0
/** "My attack is over" for the host (cancel: where I aimed last is not known any more, the points are my muzzle). */
function aimEnded(el: BladeElement, from?: V3, to?: V3): PlayerAim {
  const p = playerPos()
  const o = from ?? { x: p.x, y: p.y + AIM.muzzleUp, z: p.z }
  return { winding: false, el, headId: aimInfo.headId, from: o, to: to ?? o, eta: 0 }
}

// ---------------------------------------------------------------------------
// Phase 29: FACING. The Explorer turns the avatar to its walking direction, not to the camera, so a slash aimed
// with the camera left the body looking elsewhere. The only scene-side way to turn the avatar is
// movePlayerTo({ newRelativePosition, avatarTarget }) (7.35.0: MovePlayerToRequest = newRelativePosition,
// cameraTarget?, avatarTarget?, duration?). Rules kept here:
//   - never per frame: at most once per wind-up start (`facePending`), once more at the release, STANCE.faceMinInterval apart
//   - newRelativePosition = my Transform position read on the SAME frame (the Transform of PlayerEntity is never written)
//   - no cameraTarget (the camera is not touched), no duration (instant: a timed move would walk through the lock)
//   - not in first person (the Explorer already keeps the avatar on the camera yaw), not when the avatar already
//     faces the aim within the threshold (no double rotation), not while airborne (the teleport would cut the jump:
//     the call then waits for the landing inside the wind-up, or is skipped)
//   - while I am still sliding to a stop the position I read is a few centimetres old: wait up to STANCE.faceWaitMax
// ---------------------------------------------------------------------------
let facePending = false
/** True when the LAST faceStep call really sent a movePlayerTo (the emote then waits STANCE.emoteAfterFace). */
let faceIssued = false
/** With STANCE.lockRelease 'clear': wall clock after which the emptied InputModifier is deleted. */
let lockDropAt = 0
let faceWait = 0
let lastFaceAt = -10
let motPos: V3 | undefined
let motSince = 0
let motSpeed = 0
let lastAirAt = -10

/** My ground speed and "am I in the air", from the player Transform (it does not advance on every scene tick). */
function trackMotion(dt: number) {
  const p = playerPos()
  if (!motPos) {
    motPos = { x: p.x, y: p.y, z: p.z }
    return
  }
  motSince += dt
  const dx = p.x - motPos.x
  const dy = p.y - motPos.y
  const dz = p.z - motPos.z
  if (dx * dx + dy * dy + dz * dz > 1e-8) {
    const t = Math.max(motSince, 1e-3)
    const step = Math.hypot(dx, dy, dz)
    // a teleport (start, respawn) is not movement
    motSpeed = step > 3 ? 0 : Math.hypot(dx, dz) / t
    if (step <= 3 && Math.abs(dy) / t > STANCE.faceAirSpeed) lastAirAt = clock()
    motPos = { x: p.x, y: p.y, z: p.z }
    motSince = 0
  } else if (motSince > 0.1) motSpeed = 0
}

/**
 * Turn the avatar to the horizontal aim if it is more than `minDeg` off. Returns true when there is nothing left to
 * do for this request (turned, not needed, not possible), false = try again next frame (airborne / still sliding).
 */
function faceStep(dt: number, minDeg: number, mayWait: boolean, to?: V3): boolean {
  faceIssued = false
  if (!STANCE.faceAim) return true
  const t = Transform.getOrNull(engine.PlayerEntity)
  if (!t) return true
  // first person: the avatar already follows the camera
  const cm = CameraMode.getOrNull(engine.CameraEntity)
  if (cm && cm.mode === CameraType.CT_FIRST_PERSON) return true
  // Phase 30: `to` = a world point to face (the orb I absorb) instead of the camera's aim
  const f = to ? { x: to.x - t.position.x, y: 0, z: to.z - t.position.z } : camForward()
  const fl = Math.hypot(f.x, f.z)
  if (fl < 0.05) return true // looking straight up / down: no horizontal aim
  const fx = f.x / fl
  const fz = f.z / fl
  // where the avatar looks now (body yaw of the player entity)
  const q = t.rotation
  const bx = 2 * (q.x * q.z + q.w * q.y)
  const bz = 1 - 2 * (q.x * q.x + q.y * q.y)
  const bl = Math.hypot(bx, bz)
  if (bl > 0.05) {
    const cos = Math.max(-1, Math.min(1, (bx * fx + bz * fz) / bl))
    if (Math.acos(cos) * (180 / Math.PI) < minDeg) return true
  }
  const now = clock()
  if (now - lastAirAt < STANCE.faceGroundedSeconds) return !mayWait
  if (motSpeed > STANCE.faceSettleSpeed) {
    faceWait += dt
    if (mayWait && faceWait < STANCE.faceWaitMax) return false
    if (!STANCE.faceWhileMoving) return true
  }
  if (now - lastFaceAt < STANCE.faceMinInterval) return !mayWait
  lastFaceAt = now
  faceIssued = true
  const p = t.position
  try {
    const r: any = movePlayerTo({
      newRelativePosition: { x: p.x, y: p.y, z: p.z },
      avatarTarget: { x: p.x + fx * STANCE.faceDistance, y: p.y, z: p.z + fz * STANCE.faceDistance }
    })
    if (r && typeof r.catch === 'function') r.catch(() => {})
  } catch (_e) {
    // an Explorer that refuses it: the attack works without the turn
  }
  return true
}

/** `done` = the host confirmed the absorb (the pose plays out); every other end stops the pose at once. */
function clearAbsorb(done = false) {
  const l = world.local
  if (l.absorbEssenceId !== 0 || awaitUntil > 0) emoteAbsorbEnd(done)
  l.absorbEssenceId = 0
  l.absorbProgress = 0
  awaitUntil = 0
  dwell = 0
}

function isMultiplayer(): boolean {
  if (world.local.peers > 1) return true
  let joined = 0
  for (const p of playerList()) if (p.joined) joined++
  return joined > 1
}

/** Start of a fight I am part of (also: joining a running battle, restart). Runs once per session. */
function sessionFlow() {
  const l = world.local
  if (!l.joined || !fightOn() || startedSid === world.session.id) return
  startedSid = world.session.id
  reviveLocal()
  wasAlive = true
  l.awaken = 'none' // a new battle (or joining one): the host holds no awakening for me
  clearAbsorb()
  resetSlashes()
  resetStance()
  latch = true // the click on START must not become a slash
  bufferUntil = 0
  abortAttack()
  inputLockUntil = clock() + INPUT.startLockSeconds
  teleport(ARENA.spawn, ARENA.spawnLookAt)
  if (INPUT.lockPointerOnStart) PointerLock.createOrReplace(engine.CameraEntity, { isPointerLocked: true })
  sendPresence()
}

function deathFlow() {
  const l = world.local
  if (wasAlive && !l.alive) {
    wasAlive = false
    resetDash()
    l.awaken = 'none' // dying drops the pending awakened slash (host rule)
    clearAbsorb()
    abortAttack()
    sfx('hydra/player_down')
    if (fightOn() && isMultiplayer()) {
      l.respawnAt = clock() + RULES.respawnSeconds
      teleport(ARENA.graveyard, ARENA.spawnLookAt)
    }
    // solo: the host declares the defeat from this presence message
    sendPresence()
  }
  if (!l.alive && l.respawnAt > 0) {
    if (!fightOn()) l.respawnAt = 0
    else if (clock() >= l.respawnAt) {
      reviveLocal()
      wasAlive = true
      latch = true
      abortAttack()
      teleport(ARENA.spawn, ARENA.spawnLookAt)
      sfx('hydra/respawn')
      // Phase 30: no ground disc at my own feet (it filled the screen under the third-person camera): a small burst
      burst({ x: ARENA.spawn.x, y: ARENA.spawn.y + 0.3, z: ARENA.spawn.z }, elementColor3('none'), 8, 3, 0.1, -2)
      sendPresence()
    }
  }
  if (l.alive) wasAlive = true
}

/** Muzzle + direction that converges on what the crosshair is on (third-person parallax); `to` = that point. */
function aimSlash(): { origin: V3; dir: V3; to: V3 } {
  const o = camPos()
  const f = camForward()
  const p = playerPos()
  const fl = Math.hypot(f.x, f.z)
  const fx = fl > 1e-3 ? f.x / fl : 0
  const fz = fl > 1e-3 ? f.z / fl : 1
  const origin = {
    x: p.x + fx * AIM.muzzleForward + fz * AIM.muzzleRight,
    y: p.y + AIM.muzzleUp,
    z: p.z + fz * AIM.muzzleForward - fx * AIM.muzzleRight
  }
  // only things in front of the muzzle count: the camera sits behind the avatar
  const tMuzzle = (origin.x - o.x) * f.x + (origin.y - o.y) * f.y + (origin.z - o.z) * f.z
  const tMin = Math.max(0, tMuzzle) + AIM.minAhead
  let t = Math.max(AIM.convergeDistance, tMin + 6)
  const tFloor = floorDistance(o, f)
  if (tFloor > tMin && tFloor < t) t = tFloor
  const tHit = rayHitDistance(o, f, tMin, AIM.rayInflate)
  if (tHit > 0 && tHit < t) t = tHit
  const ax = o.x + f.x * t - origin.x
  const ay = o.y + f.y * t - origin.y
  const az = o.z + f.z * t - origin.z
  const al = Math.hypot(ax, ay, az)
  const to = { x: o.x + f.x * t, y: o.y + f.y * t, z: o.z + f.z * t }
  if (al < 0.5) return { origin, dir: { x: f.x, y: f.y, z: f.z }, to }
  return { origin, dir: { x: ax / al, y: ay / al, z: az / al }, to }
}

// ---------------------------------------------------------------------------
// Attack state machine
// ---------------------------------------------------------------------------
const attacking = () => {
  const a = world.local.atk
  return a === 'WINDUP' || a === 'RELEASE' || a === 'RECOVERY' || a === 'INTERRUPTED'
}

function setAtk(state: 'IDLE' | 'WINDUP' | 'RELEASE' | 'RECOVERY' | 'INTERRUPTED', seconds: number) {
  const l = world.local
  l.atk = state
  l.atkT = 0
  atkAge = 0
  atkDur = seconds
}

/**
 * The ONLY place that touches the movement restriction. on = InputModifier (Standard mode) on my player entity:
 * no walk / jog / run / jump, the camera still turns. off = the component is deleted (also when somebody else's
 * copy were left behind: nothing else in this scene uses InputModifier).
 */
function setLock(on: boolean) {
  const has = InputModifier.has(engine.PlayerEntity)
  if (on) {
    if (STANCE.lockMode === 'none') return
    if (locked && has) return
    locked = true
    InputModifier.createOrReplace(engine.PlayerEntity, {
      mode: InputModifier.Mode.Standard(
        STANCE.lockMode === 'all'
          ? { disableAll: true }
          : { disableWalk: true, disableJog: true, disableRun: true, disableJump: true, disableDoubleJump: true, disableGliding: true }
      )
    })
    return
  }
  if (!has) {
    locked = false
    return
  }
  if (STANCE.lockRelease === 'clear') {
    // Phase 30: free my feet WITHOUT removing the component while the swing clip plays (tuning "EMOTE CUT", suspect C):
    // same component, no flag set; it is deleted lockDropAfter later (this runs every frame from syncAtk)
    if (locked) {
      locked = false
      InputModifier.createOrReplace(engine.PlayerEntity, { mode: InputModifier.Mode.Standard({}) })
      lockDropAt = clock() + STANCE.lockDropAfter
    } else if (clock() >= lockDropAt) InputModifier.deleteFrom(engine.PlayerEntity)
    return
  }
  locked = false
  InputModifier.deleteFrom(engine.PlayerEntity)
}

/** Rooted in this state? */
function wantLock(): boolean {
  const a = world.local.atk
  if (a === 'WINDUP') return atkAge >= atkDur * STANCE.lockFrom
  // RELEASE / RECOVERY: never (the re-attack delay does not hold my feet)
  return a === 'INTERRUPTED' && STANCE.lockInterrupted
}

/** Drop whatever attack is running, without a slash (death, restart, phase change, cancel, interruption). */
function abortAttack() {
  const wasWinding = world.local.atk === 'WINDUP'
  if (wasWinding) {
    dropStance()
    sendCosmetic('windup', { el: atkEl, x: 1 })
    emoteCancel()
  }
  arcDrop()
  if (attacking()) setAtk('IDLE', 0)
  bufferUntil = 0
  facePending = false
  setLock(false)
  // the host's guard AI must not keep reacting to an attack that will not come
  if (wasWinding && world.local.id !== '') sendPresence(aimEnded(atkEl))
}

/** `chained` = this wind-up follows an attack without a pause (LMB held / buffered): the variants then run in order. */
function startWindup(chained = false) {
  atkEl = myBlade()
  atkVar = pickVariant(atkEl, chained)
  setAtk('WINDUP', ATTACK[atkEl].windup)
  bufferUntil = 0
  dwell = 0
  moteT = 0
  // body first: the avatar turns to the aim BEFORE its swing starts (the turn is a teleport onto my own spot; an
  // emote started before it could be cut by it). Still sliding / in the air: retried during the wind-up (attackTick).
  faceWait = 0
  facePending = !faceStep(0, STANCE.faceMinDeg, true)
  // the instant answer to the click: the sword snaps into the ready pose of this variant, the phantom blade appears
  // at the ready angle, the avatar starts its own swing (Layer B), the gathering sound starts, I plant my feet
  stanceSword(atkEl, atkDur, atkVar, STANCE.useEmotes ? STANCE.emoteRigPose : 1)
  arcGather(atkEl, atkVar, atkDur)
  // Phase 30: the emote never leaves in the same tick as the lock / the facing teleport (it was cut after ~0.15 s)
  emoteForWindup(atkEl, atkVar, atkDur, faceIssued || facePending ? STANCE.emoteAfterFace : STANCE.emoteDelay)
  // the short wind-ups are pitched up so the gathering sound still reads inside them
  sfx(`hydra/windup_${atkEl}`, undefined, STANCE.windupVolume, atkEl === 'lightning' ? 1.5 : atkEl === 'ice' ? 1.15 : atkEl === 'fire' ? 0.92 : 1)
  const p = playerPos()
  // Phase 30: the wind-up plant ring (kit ringFx = a filled pale disc at my feet) is gone; the dust stays
  if (STANCE.dustPlant[atkEl] > 0) burst({ x: p.x, y: p.y + 0.1, z: p.z }, DUST, STANCE.dustPlant[atkEl], 2.2, 0.055, 6)
  sendCosmetic('windup', { el: atkEl, v: atkVar })
  if (wantLock()) setLock(true)
  // the host knows at once that a slash of this blade is coming, and where to
  sendPresence()
}

/** End of the wind-up: the slash leaves NOW, towards what the crosshair is on NOW. */
function releaseSlash() {
  // the blade I hold at this moment (it cannot change during a wind-up except by a host correction)
  const el = myBlade()
  // FIRST: my feet are free again on this very frame (the rest of the cycle only delays the next attack)
  setLock(false)
  // the body agrees with the slash: one more turn if the aim wandered off during the wind-up (never while airborne)
  facePending = false
  if (STANCE.faceAtRelease) faceStep(0, STANCE.faceReleaseDeg, false)
  const a = aimSlash()
  // Phase 31 AWAKENING: the first slash released with the awakened element is the empowered one. The charge is
  // spent at the release, hit or miss (the host honours `aw` on its first hit only).
  const l = world.local
  const aw = AWAKEN.on && el !== 'none' && l.awaken === el
  if (aw) l.awaken = 'none'
  fireLocalSlash(a.origin, a.dir, el, atkVar, aw)
  swingSword(el, atkVar, STANCE.useEmotes ? STANCE.emoteRigPose : 1)
  arcSwing(el, atkVar, a.dir)
  const p = playerPos()
  // Phase 30: no release ring either (fire was a 7.2 m disc under the camera); the dust stays
  if (STANCE.dustRelease[el] > 0) burst({ x: p.x, y: p.y + 0.1, z: p.z }, DUST, STANCE.dustRelease[el], 3.5, 0.06, 8)
  atkEl = el
  setAtk('RELEASE', Math.min(STANCE.releaseSeconds, ATTACK[el].recovery))
  sendPresence(aimEnded(el, a.origin, a.to))
  // only with STANCE.emoteTrigger 'release' (fallback): the clip starts now, after everything that touches the avatar
  emoteAtRelease(el, atkVar)
}

/** A new press of a movement key (read through inputSystem: global input is still reported while the modifier is on). */
function moveKeyDown(): boolean {
  return (
    inputSystem.isTriggered(InputAction.IA_FORWARD, PointerEventType.PET_DOWN) ||
    inputSystem.isTriggered(InputAction.IA_BACKWARD, PointerEventType.PET_DOWN) ||
    inputSystem.isTriggered(InputAction.IA_LEFT, PointerEventType.PET_DOWN) ||
    inputSystem.isTriggered(InputAction.IA_RIGHT, PointerEventType.PET_DOWN)
  )
}

/** One frame of WINDUP / RELEASE / RECOVERY / INTERRUPTED. `aim` = orb under the crosshair (0 = none). */
function attackTick(dt: number, down: boolean, held: boolean, aim: number) {
  const l = world.local
  const now = clock()
  // one click = one attack: a press while one is running is remembered for the moment the recovery ends
  if (down && !latch && l.atk !== 'INTERRUPTED') bufferUntil = now + INPUT.bufferSeconds
  atkAge += dt

  if (l.atk === 'WINDUP') {
    const cancelWindow = Math.max(atkDur * STANCE.cancelFraction, STANCE.cancelMinSeconds)
    if (atkAge - dt < cancelWindow && ((STANCE.cancelOnJump && keyDown('JUMP')) || (STANCE.cancelOnMoveKey && moveKeyDown()))) {
      abortAttack()
      latch = held // a held LMB must not start the next wind-up at once
      return
    }
    if (atkAge >= atkDur) {
      releaseSlash()
      return
    }
    l.atkT = atkAge / atkDur
    if (facePending) {
      // a turn that still waits (sliding / airborne) holds the emote back; it is given up after facePendingMax
      if (atkAge > STANCE.facePendingMax) facePending = false
      else {
        facePending = !faceStep(dt, STANCE.faceMinDeg, true)
        if (facePending) emoteHold(STANCE.emoteDelay)
        else if (faceIssued) emoteHold(STANCE.emoteAfterFace)
      }
    }
    // the crosshair moved onto another head (or off / onto one): the host hears it now, not at the next presence tick
    // (at most one such extra message per 60 ms: a crosshair on the edge between two necks flickers)
    if (aimInfo.headId !== aimSentHead && presenceT < INPUT.presenceEvery - 0.06) sendPresence()
    const every = STANCE.moteEvery[atkEl]
    if (every > 0) {
      moteT -= dt
      if (moteT <= 0) {
        moteT = every
        // energy gathers at the phantom blade (falls back to the estimated sword hand)
        burst(arcTip() ?? handPos(), elementColor3(atkEl), 1, 1.6, 0.09, atkEl === 'fire' ? -5 : 0)
      }
    }
    return
  }
  if (l.atk === 'RELEASE') {
    if (atkAge >= atkDur) setAtk('RECOVERY', Math.max(0.01, ATTACK[atkEl].recovery - atkDur))
    else l.atkT = atkAge / atkDur
    return
  }
  if (l.atk === 'RECOVERY') {
    if (atkAge < atkDur) {
      l.atkT = atkAge / atkDur
      return
    }
    // next cycle without a gap: buffered click or LMB still held (never onto an orb: that is an absorb)
    if (!latch && aim === 0 && (now < bufferUntil || (held && INPUT.autoRepeat))) startWindup(true)
    else {
      setAtk('IDLE', 0)
      bufferUntil = 0 // a buffered tap never turns into something else later
    }
    return
  }
  // INTERRUPTED
  if (atkAge >= atkDur) setAtk('IDLE', 0)
  else l.atkT = atkAge / atkDur
}

/**
 * Orb under the crosshair (0 = none): orbs.findAimOrb plus one Phase 31 rule for the HEART RITE. The rite orbs stand
 * in front of the heart, and the normal forgiving radius would turn a click AT THE HEART into an absorb. So: while my
 * blade can still set a seal and the crosshair is on the heart, an orb only counts when the crosshair is really on it.
 * A blade that can do nothing there (plain / its seal is set) keeps the forgiving rule: taking an orb is the right move.
 */
function aimOrb(keepId: number): number {
  const id = findAimOrb(keepId)
  if (id === 0 || id === keepId || world.session.phase !== 'HEART' || !aimInfo.heart) return id
  const b = myBlade()
  if (b === 'none' || heartHas(b)) return id
  return orbAim.dist <= HEARTP.orbTight ? id : 0
}

function pointerOk(): boolean {
  if ((debugKeys.LMB ?? 0) > 0) return true
  if (!INPUT.requirePointerLock) return true
  const pl = PointerLock.getOrNull(engine.CameraEntity)
  return pl === null || pl.isPointerLocked
}

/**
 * Phase 34 DASH (F). On the ground only (it must not stretch a jump over the stomp ring). It cancels a wind-up (no
 * slash leaves, the awakened charge is kept: it is spent at the release) and an absorb that is still being held; a
 * slash that has left, the re-attack delay after it and an absorb already sent to the host are not touched.
 */
function dashInput(canAct: boolean, held: boolean) {
  if (!DASH.enabled || !canAct || !keyDown('F')) return
  if (clock() - lastAirAt < 0.08 || !canDash()) return
  const l = world.local
  if (l.atk === 'INTERRUPTED') return
  if (l.atk === 'WINDUP') abortAttack()
  if (l.absorbEssenceId !== 0 && awaitUntil === 0) {
    clearAbsorb()
    latch = held
  }
  setLock(false)
  // (the emptied modifier of lockRelease 'clear' may still hold the feet: it goes at once)
  if (InputModifier.has(engine.PlayerEntity)) InputModifier.deleteFrom(engine.PlayerEntity)
  locked = false
  facePending = false
  // a full-body sword clip freezes the physics of my avatar while it plays (Explorer; stopEmote frees it only ~0.3 s
  // later): then the dash is a short timed move instead of a kick (dash.ts 'glide')
  const held2 = emotePlaying()
  if (held2) emoteCancel()
  startDash(myBlade(), held2 || DASH.spin)
  spinPending = DASH.spin
  sendCosmetic('dash', { el: myBlade(), x: dash.dx, z: dash.dz })
  sendPresence()
}

let spinPending = false
function inputFlow(dt: number) {
  const l = world.local
  const now = clock()
  const ok = pointerOk()
  const down = ok && keyDown('LMB')
  const held = ok && keyHeld('LMB')
  const canAct = l.joined && l.alive && fightOn() && now >= inputLockUntil
  if (!held && !down) latch = false
  dashInput(canAct, held)

  // head / neck segment under the crosshair (the convergence ray), every frame
  if (canAct) {
    aimSlash()
    l.aimHeadId = aimInfo.headId
    l.aimSeg = aimInfo.seg
  } else {
    l.aimHeadId = 0
    l.aimSeg = -1
  }

  // (Phase 34: no new attack or absorb while the dash runs; LMB held or pressed meanwhile acts the moment it ends)
  if (dash.active && !attacking() && canAct) {
    if (down) bufferUntil = now + INPUT.bufferSeconds
    l.aimEssenceId = 0
    return
  }

  if (attacking()) {
    if (!canAct) {
      // died / fight over / restarted in the middle of an attack
      abortAttack()
      l.aimEssenceId = 0
      return
    }
    l.aimEssenceId = aimOrb(0)
    attackTick(dt, down, held, l.aimEssenceId)
    return
  }

  // waiting for the host's answer to a finished absorb
  if (awaitUntil > 0) {
    if (now >= awaitUntil || !canAct) clearAbsorb()
    l.aimEssenceId = 0
    return
  }

  const absorbing = l.absorbEssenceId !== 0
  const aim = canAct ? aimOrb(absorbing ? l.absorbEssenceId : 0) : 0
  l.aimEssenceId = aim

  if (absorbing) {
    if (!held || !canAct || aim !== l.absorbEssenceId) {
      clearAbsorb()
      return
    }
    l.absorbProgress = Math.min(1, l.absorbProgress + dt / ABSORB.seconds)
    if (l.absorbProgress >= 1) {
      // state first: solo, the host answers inside submitIntent
      awaitUntil = now + ABSORB.answerTimeout
      latch = true
      submitIntent({ t: 'absorb', eid: newEid(), essenceId: l.absorbEssenceId })
    }
    return
  }

  if (!canAct) {
    bufferUntil = 0
    dwell = 0
    return
  }
  if (latch) return

  if (down) {
    if (aim !== 0) {
      startAbsorb(aim)
      return
    }
    startWindup()
    return
  }
  if (held && aim !== 0) {
    // sweeping onto an orb while holding: pause the slashes, absorb after a short dwell
    bufferUntil = 0
    dwell += dt
    if (dwell >= ABSORB.holdDwell) startAbsorb(aim)
    return
  }
  dwell = 0
  if (now < bufferUntil || (held && INPUT.autoRepeat)) startWindup()
}

/** After the input: the HUD's view of the state, and the movement lock that belongs to it (always re-checked). */
function syncAtk() {
  const l = world.local
  if (!attacking()) {
    const absorbing = l.absorbEssenceId !== 0 || awaitUntil > 0
    l.atk = absorbing ? 'ABSORBING' : 'IDLE'
    l.atkT = absorbing ? l.absorbProgress : 0
  }
  setLock(wantLock())
}

function startAbsorb(id: number) {
  const l = world.local
  l.absorbEssenceId = id
  l.absorbProgress = 0.001
  dwell = 0
  bufferUntil = 0
  // Phase 30: turn to the orb ONCE (never while I move or am in the air: no hop), then the absorb pose
  const es = world.essences[id]
  let faced = false
  if (ABSORB.face && es && motSpeed <= STANCE.faceSettleSpeed) {
    faceStep(0, STANCE.faceMinDeg, false, es.pos)
    faced = faceIssued
  }
  emoteAbsorb(faced ? STANCE.emoteAfterFace : STANCE.emoteDelay)
}

/**
 * Phase 31 AWAKENING, every frame: the pending charge is only valid while I am alive in the fight and my blade IS
 * that element (a host correction / a debug blade change that sent no event is noticed after a short grace);
 * while it is held, small sparks leave the blade (sword.ts makes the blade itself breathe).
 */
function awakenTick(dt: number) {
  const l = world.local
  if (l.awaken === 'none') {
    awStale = 0
    return
  }
  if (!l.joined || !l.alive || world.session.phase !== 'FIGHT') {
    l.awaken = 'none'
    return
  }
  if (myBlade() !== l.awaken) {
    awStale += dt
    if (awStale > 1.5) l.awaken = 'none'
    return
  }
  awStale = 0
  if (AWAKEN.moteEvery <= 0) return
  awMoteT -= dt
  if (awMoteT > 0) return
  awMoteT = AWAKEN.moteEvery
  const h = handPos()
  burst({ x: h.x, y: h.y + 0.35 + Math.random() * 0.5, z: h.z }, elementColor3(l.awaken), 1, 1.4, 0.08, -4)
}

export function initPlayer() {
  initSlashes()
  initSword()
  initOrbs()
  initStance()
  initDashFx() // Phase 34 (Agent O): streaks / dust / whoosh of a dash; my own dash arrives through onDashStart
  onCosmetic('dash', (data, from) => remoteDash(from, data))

  onCosmetic('slash', (data, from) => {
    fireRemoteSlash(data)
    const el = data?.el
    const e: BladeElement = el === 'fire' || el === 'ice' || el === 'lightning' ? el : 'none'
    const v = typeof data?.v === 'number' ? data.v : 0
    swingSwordOf(from, e, v)
    const o = data?.o
    const d = data?.d
    if (o && d && typeof o.x === 'number' && typeof d.x === 'number' && Math.hypot(d.x, d.y, d.z) > 0.5) arcSwingRemote(e, v, o, d)
  })

  onCosmetic('windup', (data, from) => {
    const el = data?.el
    const e: BladeElement = el === 'fire' || el === 'ice' || el === 'lightning' ? el : 'none'
    if (data?.x) dropStanceOf(from)
    else stanceSwordOf(from, e, ATTACK[e].windup, typeof data?.v === 'number' ? data.v : 0)
  })

  onLocalHurt((amount) => {
    // a heavy hit breaks my wind-up: no slash, a short stagger; chip damage does not
    if (amount >= STANCE.heavyHit && world.local.alive && world.local.atk === 'WINDUP') {
      abortAttack()
      setAtk('INTERRUPTED', STANCE.interruptedSeconds)
    }
    // only a HEAVY hit (bomb) interrupts the absorb; chip damage does not, or absorbing mid-fight is a coin toss
    if (amount >= STANCE.heavyHit && awaitUntil === 0 && world.local.absorbEssenceId !== 0) clearAbsorb()
    if (world.local.alive) sfx('hydra/player_hurt')
  })

  // Phase 31 ESSENCE HEAL (the only heal in the game; src/attacks/rewards.ts applies the HP): seen and heard.
  // Mine: motes + a thin ring rising round my avatar; somebody else's: a smaller one on them.
  onEvent('essenceAbsorbed', (e) => {
    if (!HEAL.on || !(e.heal > 0)) return
    try {
      const mine = e.by === world.local.id
      if (mine) {
        healFx('', e.element, 1)
        sfx(HEAL.sound, undefined, HEAL.volume, HEAL.pitch)
      } else {
        const p = world.players[e.by]
        if (!p || !p.joined) return
        healFx(e.by, e.element, HEAL.remoteScale)
        sfx(HEAL.sound, { x: p.pos.x, y: p.pos.y + 1.2, z: p.pos.z }, HEAL.remoteVolume, HEAL.pitch)
      }
    } catch (_e) {
      // feedback only
    }
  })
  onDashReady(() => sfx('hydra/ui_click', undefined, 0.25, 1.5))
  onEvent('sessionStart', () => {
    world.local.awaken = 'none'
    resetDash()
  })
  // my strike set a seal on the heart: the blade answers too (the flash at the heart is slash.ts)
  onEvent('heartStruck', (e) => {
    if (e.by === world.local.id) pulseSword()
  })

  onEvent('essenceAbsorbed', (e) => {
    if (e.by !== world.local.id) return
    // Phase 31 AWAKENING: a FIRST essence charges my next slash with that element; any other absorb drops an unused one
    world.local.awaken = AWAKEN.on && e.awaken ? e.element : 'none'
    awStale = 0
    clearAbsorb(true)
    latch = true
    absorbBurst(e.element)
    // Phase 32 (Agent O's request): the completion beat is drawn entirely by absorbBurst + pulseSword. The kit cubes
    // that were thrown here (flashFx(h, c, 1.1, 0.3), burst(h, c, 22, 6, 0.2, -2) at the hand and
    // burst(feet + 0.2, c, 10, 3.5, 0.1, -4)) were the "white cubes floating round the player" and are gone.
    pulseSword()
    sfx('hydra/absorb_done')
  })
  onEvent('essenceDenied', (e) => {
    if (e.to !== world.local.id) return
    clearAbsorb()
    sfx('hydra/deny')
  })

  engine.addSystem((dt: number) => {
    const l = world.local
    trackMotion(dt)
    // Phase 32: stance.ts plays a sword clip on the whole body only while I stand on the ground (else the upper-body mask)
    stanceMotion(motSpeed, clock() - lastAirAt >= STANCE.faceGroundedSeconds)
    if (l.id !== '') {
      sessionFlow()
      deathFlow()
      presenceT -= dt
      if (presenceT <= 0) sendPresence()
      inputFlow(dt)
    }
    updateDash()
    if (spinPending && clock() - dash.start >= DASH.spinAt) {
      spinPending = false
      // never late, never over an attack or an absorb that has already begun
      if (l.alive && !attacking() && l.absorbEssenceId === 0) emoteSpin()
    }
    updateDashFx(dt)
    syncAtk()
    awakenTick(dt)
    // Phase 30: the orb's element climbs my blade while I absorb (gone on the frame the absorb ends)
    const abs = l.absorbEssenceId !== 0 ? world.essences[l.absorbEssenceId] : undefined
    absorbSword(abs ? abs.element : '', abs ? l.absorbProgress : 0)
    updateSlashes(dt)
    updateOrbs(dt)
    updateSwords(dt)
    updateStance(dt)
  }, 150_000, 'hydra-player') // after the default-priority systems (sim, hydra pose), before kit (1e6)
}
