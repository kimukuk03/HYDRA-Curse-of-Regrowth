// HYDRA - Agent C: stance variants. Which pose an attack uses, the WORLD-SPACE blade arc that shows it (a phantom
// blade that gathers at the ready angle during the wind-up and sweeps through the swing plane at release, dragging a
// ribbon), and LAYER B: the avatar's own upper-body emote. Axes / angles: see tuning.VARIANTS.
import { engine, Entity, Transform, MeshRenderer, AvatarMask, AssetLoad } from '@dcl/sdk/ecs'
import { triggerEmote, triggerSceneEmote, stopEmote } from '~system/RestrictedActions'
import { Vector3, Quaternion, HIDE, elementColor3, clamp01, easeOut, playerPos, camForward } from '../shared/kit'
import type { BladeElement, V3 } from '../shared/types'
import { ABSORB, ARC, ARC_MISC, CLIPS, EMOTES, STANCE, VARIANTS, StanceVariant } from './tuning'
import { glow } from './slash'

const DEG = Math.PI / 180

// ---------------------------------------------------------------------------
// Variant choice
// ---------------------------------------------------------------------------
const lastVariant: Record<string, number> = {}

export function variantOf(el: BladeElement, index: number): StanceVariant {
  const list = VARIANTS[el] ?? VARIANTS.none
  const i = Number.isFinite(index) && index >= 0 ? Math.floor(index) % list.length : 0
  return list[i]
}

/**
 * Variant for the next attack with this blade. `chained` (LMB held / buffered click): the next one in the list, so a
 * chain reads as a combo (left-to-right, right-to-left, ...). A fresh click: a random one, never the last one.
 */
export function pickVariant(el: BladeElement, chained: boolean): number {
  const n = (VARIANTS[el] ?? VARIANTS.none).length
  const last = lastVariant[el] ?? -1
  let i: number
  if (n <= 1) i = 0
  else if (chained && last >= 0) i = (last + 1) % n
  else {
    i = Math.floor(Math.random() * (last >= 0 ? n - 1 : n))
    if (last >= 0 && i >= last) i++
  }
  lastVariant[el] = i % n
  return i % n
}

// ---------------------------------------------------------------------------
// World-space blade arc
// ---------------------------------------------------------------------------
type Arc = {
  root: Entity
  blade: Entity
  ribbon: Entity[]
  matEl: BladeElement | ''
  mode: 'off' | 'gather' | 'swing' | 'fade'
  el: BladeElement
  sv: StanceVariant
  t: number
  /** gather: wind-up length (s). */
  dur: number
  /** Follows my avatar (false = fixed pivot of a remote player's swing). */
  local: boolean
  pivot: V3
  /** Flat (ground plane) aim axis the pivot offsets were taken along. */
  fx: number
  fz: number
  rot: Quaternion
}

let mine: Arc | undefined
const remotes: Arc[] = []
let remoteNext = 0

function box(parent: Entity): Entity {
  const e = engine.addEntity()
  Transform.create(e, { parent, scale: Vector3.Zero() })
  MeshRenderer.setBox(e)
  return e
}

function makeArc(): Arc {
  const root = engine.addEntity()
  Transform.create(root, { position: HIDE, scale: Vector3.Zero() })
  const ribbon: Entity[] = []
  for (let i = 0; i < ARC_MISC.pieces; i++) ribbon.push(box(root))
  return {
    root, blade: box(root), ribbon, matEl: '', mode: 'off', el: 'none', sv: VARIANTS.none[0], t: 0, dur: 0, local: true,
    pivot: { x: 0, y: 0, z: 0 }, fx: 0, fz: 1, rot: Quaternion.Identity()
  }
}

function materials(a: Arc) {
  if (a.matEl === a.el) return
  a.matEl = a.el
  const c = elementColor3(a.el)
  const st = ARC[a.el] ?? ARC.none
  glow(a.blade, c, st.intensity, 1, 0.6)
  for (const e of a.ribbon) glow(e, c, st.intensity * 0.8, 1, 0.3)
}

/** Swing-plane frame: Z = aim, rolled about it by the variant's roll. */
function frame(dir: V3, sv: StanceVariant): Quaternion {
  const f = Vector3.create(dir.x, dir.y, dir.z)
  const look = Math.abs(dir.y) > 0.985 ? Quaternion.lookRotation(f, Vector3.Forward()) : Quaternion.lookRotation(f)
  return Quaternion.multiply(look, Quaternion.fromEulerDegrees(0, 0, sv.roll * STANCE.rollSign))
}

function aimAxes(a: Arc, dir: V3) {
  const fl = Math.hypot(dir.x, dir.z)
  if (fl > 1e-3) {
    a.fx = dir.x / fl
    a.fz = dir.z / fl
  }
}

function localPivot(a: Arc): V3 {
  const p = playerPos()
  // right of the aim on the ground plane (left-handed, Y up): right = (fz, 0, -fx)
  return {
    x: p.x + a.fx * ARC_MISC.pivotForward + a.fz * ARC_MISC.pivotRight,
    y: p.y + ARC_MISC.pivotUp,
    z: p.z + a.fz * ARC_MISC.pivotForward - a.fx * ARC_MISC.pivotRight
  }
}

function hideArc(a: Arc) {
  a.mode = 'off'
  const t = Transform.getMutable(a.root)
  t.position = HIDE
  t.scale = Vector3.Zero()
}

/** Phantom blade: a radial box whose tip is at `radius` on the angle `deg` (plane-local), shifted `z` along the aim. */
function placeBlade(a: Arc, deg: number, z: number, lengthK: number, widthK: number) {
  const st = ARC[a.el] ?? ARC.none
  const L = st.bladeLength * lengthK
  const r = st.radius - L / 2
  const rad = deg * DEG
  const t = Transform.getMutable(a.blade)
  t.position = Vector3.create(Math.sin(rad) * r, 0, Math.cos(rad) * r + z)
  t.rotation = Quaternion.fromEulerDegrees(0, deg, 0)
  t.scale = Vector3.create(st.bladeWidth * widthK, 0.035, L)
}

/** Ribbon behind the blade from `head` back to `tail` (deg); `k` = 0..1 thickness factor. */
function placeRibbon(a: Arc, head: number, tail: number, z: number, k: number) {
  const st = ARC[a.el] ?? ARC.none
  const n = a.ribbon.length
  const span = head - tail
  if (Math.abs(span) < 3 || k <= 0.01) {
    for (const e of a.ribbon) Transform.getMutable(e).scale = Vector3.Zero()
    return
  }
  const R = st.radius
  const segLen = ((Math.abs(span) * DEG * R) / n) * 1.3
  for (let i = 0; i < n; i++) {
    const u = (i + 0.5) / n
    const deg = head - span * u
    const rad = deg * DEG
    // widest right behind the blade, a point at the tail
    const th = st.thickness * k * (1 - u * 0.85)
    const rr = R - th / 2 - 0.02
    const t = Transform.getMutable(a.ribbon[i])
    t.position = Vector3.create(Math.sin(rad) * rr, 0, Math.cos(rad) * rr + z)
    t.rotation = Quaternion.fromEulerDegrees(0, deg, 0)
    t.scale = Vector3.create(segLen, 0.03, Math.max(0.02, th))
  }
}

function draw(a: Arc, dt: number) {
  if (a.mode === 'off') return
  const sv = a.sv
  const st = ARC[a.el] ?? ARC.none
  a.t += dt
  const root = Transform.getMutable(a.root)
  if (a.local) {
    if (a.mode === 'gather') {
      // the plane follows the camera until the slash leaves
      const f = camForward()
      aimAxes(a, f)
      a.rot = frame(f, sv)
    }
    a.pivot = localPivot(a)
  }
  root.position = Vector3.create(a.pivot.x, a.pivot.y, a.pivot.z)
  root.rotation = a.rot
  root.scale = Vector3.One()
  const back = -sv.lunge * ARC_MISC.lungeBack
  if (a.mode === 'gather') {
    if (a.t > a.dur + 0.4) {
      hideArc(a) // the release never came
      return
    }
    const u = clamp01(a.t / a.dur)
    // how the blade arrives is the blade's character (tuning.ARC.gather): fire creeps and swells late, frost is set
    // early and then stands still, storm is simply there and flickers, plain grows evenly
    let g = u
    let wob = 1
    if (st.gather === 'slow') g = u * u * u
    else if (st.gather === 'set') g = clamp01(u / 0.3)
    else if (st.gather === 'spark') {
      g = 1
      wob = 0.75 + Math.random() * 0.5
    }
    placeBlade(a, sv.arcFrom, back * u, (ARC_MISC.gatherFrom + (1 - ARC_MISC.gatherFrom) * g) * wob, 0.6 + 0.4 * g)
    placeRibbon(a, 0, 0, 0, 0)
    return
  }
  if (a.mode === 'swing') {
    const u = easeOut(clamp01(a.t / Math.max(0.01, sv.swingSeconds)))
    const head = sv.arcFrom + (sv.arcTo - sv.arcFrom) * u
    const z = back + (sv.lunge - back) * u
    const dirSign = sv.arcTo >= sv.arcFrom ? 1 : -1
    const trail = Math.min(st.trailDeg, Math.abs(head - sv.arcFrom))
    placeBlade(a, head, z, 1, 1.4)
    placeRibbon(a, head, head - dirSign * trail, z, 1)
    if (a.t >= sv.swingSeconds) {
      a.mode = 'fade'
      a.t = 0
    }
    return
  }
  // fade: the blade stays at the end of the cut and thins out, the ribbon's tail catches up
  const u = clamp01(a.t / Math.max(0.01, st.fade))
  if (u >= 1) {
    hideArc(a)
    return
  }
  const dirSign = sv.arcTo >= sv.arcFrom ? 1 : -1
  const trail = Math.min(st.trailDeg, Math.abs(sv.arcTo - sv.arcFrom)) * (1 - u)
  placeBlade(a, sv.arcTo, sv.lunge, 1 - 0.5 * u, 1.4 * (1 - u))
  placeRibbon(a, sv.arcTo, sv.arcTo - dirSign * trail, sv.lunge, 1 - u)
}

export function initStance() {
  mine = makeArc()
  for (let i = 0; i < ARC_MISC.remotePool; i++) remotes.push(makeArc())
  // Phase 33: ask the Explorer to fetch all our clip files now (the first swing of a variant came out late)
  if (STANCE.preloadClips && STANCE.customEmotes) {
    try {
      AssetLoad.create(engine.addEntity(), { assets: Object.keys(CLIPS).map((k) => CLIPS[k].src) })
    } catch (_e) {
      // an Explorer / SDK without AssetLoad: the clips load on first use, as before
    }
  }
}

/** Wind-up of MY attack starts: the phantom blade appears at the ready angle and grows for `seconds`. */
export function arcGather(el: BladeElement, variant: number, seconds: number) {
  if (!mine || !ARC_MISC.enabled) return
  const a = mine
  a.el = el
  a.sv = variantOf(el, variant)
  a.mode = 'gather'
  a.t = 0
  a.dur = Math.max(0.01, seconds)
  a.local = true
  materials(a)
  draw(a, 0)
}

/** The slash leaves: the blade sweeps through the swing plane of `dir` (mine follows my avatar). */
export function arcSwing(el: BladeElement, variant: number, dir: V3) {
  if (!mine || !ARC_MISC.enabled) return
  const a = mine
  a.el = el
  a.sv = variantOf(el, variant)
  a.mode = 'swing'
  a.t = 0
  a.local = true
  aimAxes(a, dir)
  a.rot = frame(dir, a.sv)
  materials(a)
  draw(a, 0)
}

/** Another player's cut, from their cosmetic slash message (`origin` = their muzzle). */
export function arcSwingRemote(el: BladeElement, variant: number, origin: V3, dir: V3) {
  if (remotes.length === 0 || !ARC_MISC.enabled) return
  const a = remotes[remoteNext]
  remoteNext = (remoteNext + 1) % remotes.length
  a.el = el
  a.sv = variantOf(el, variant)
  a.mode = 'swing'
  a.t = 0
  a.local = false
  a.pivot = { x: origin.x - dir.x * 0.4, y: origin.y - 0.05, z: origin.z - dir.z * 0.4 }
  a.rot = frame(dir, a.sv)
  materials(a)
  draw(a, 0)
}

/** The wind-up was cancelled / interrupted. */
export function arcDrop() {
  if (mine && mine.mode === 'gather') hideArc(mine)
  emoteAt = -1
}

/**
 * The wind-up was dropped WITHOUT a slash (cancel, heavy hit, death, restart): one of OUR clips that is still
 * running is stopped, so the body does not finish a cut that never happened. Only when a clip of ours can be playing.
 */
/**
 * Phase 36: the whirl at the end of a dash (a full-body scene emote; the dash itself is then a timed move, which a
 * playing clip does not stop). Any slash / absorb clip simply replaces it, walking drops it. Does not count for the gap
 * between sword clips.
 */
export function emoteSpin() {
  try {
    clipUntil = emoteClock + SPIN.length
    const p: any = triggerSceneEmote({ src: SPIN.src, loop: false })
    if (p && typeof p.then === 'function') p.then((r: any) => { if (r && r.success === false) clipUntil = 0 }, () => { clipUntil = 0 })
  } catch (_e) {
    clipUntil = 0
  }
}
const SPIN = { src: 'assets/animations/hydra_dash_spin_emote.glb', length: 0.433 }
/** Is one of my clips (as far as I know) still playing? (kept true for 0.4 s after a stop) */
export const emotePlaying = () => emoteClock < clipUntil || emoteClock < stoppedAt + 0.4
let stoppedAt = -10
export function emoteCancel() {
  emoteAt = -1
  if (!STANCE.stopEmoteOnCancel || emoteClock >= clipUntil) return
  stopNow()
}

/** stopEmote, fail silent. The ONLY caller of stopEmote: a cancelled wind-up and a cancelled / denied absorb. */
function stopNow() {
  clipUntil = 0
  absorbUntil = 0
  stoppedAt = emoteClock
  try {
    // older mobile apps have no stopEmote export at all: the clip then simply plays out (it is under 1.1 s)
    if (typeof stopEmote === 'function') {
      const p: any = stopEmote({})
      if (p && typeof p.catch === 'function') p.catch(() => {})
    }
  } catch (_e) {
    // nothing to do
  }
}

export function resetStance() {
  if (mine) hideArc(mine)
  for (const a of remotes) hideArc(a)
  emoteAt = -1
  absorbAt = -1
}

/** World position of the tip of my phantom blade (where the gathering motes appear); undefined when it is not shown. */
export function arcTip(): V3 | undefined {
  if (!mine || mine.mode === 'off') return undefined
  const st = ARC[mine.el] ?? ARC.none
  const rad = mine.sv.arcFrom * DEG
  const r = st.radius * 0.8
  const o = Vector3.rotate(Vector3.create(Math.sin(rad) * r, 0, Math.cos(rad) * r), mine.rot)
  return { x: mine.pivot.x + o.x, y: mine.pivot.y + o.y, z: mine.pivot.z + o.z }
}

// ---------------------------------------------------------------------------
// LAYER B: avatar emote (built-in, upper body). Everything here fails silent.
// ---------------------------------------------------------------------------
let emoteAt = -1
let emoteKey = ''
let emoteClip = ''
let emoteEl: BladeElement = 'none'
let emoteClock = 0
let lastEmoteAt = -10
/** emoteClock until which one of OUR clips is (probably) playing. */
let clipUntil = 0
/** Absorb pose: seconds until its trigger (-1 = none pending) and the emoteClock until which it (probably) plays. */
let absorbAt = -1
let absorbUntil = 0
/** Clips the Explorer refused once (missing file, old client): the built-in emote is used from then on. */
const clipFailed: Record<string, boolean> = {}

// ---- Phase 32: FULL-BODY playback (STANCE.fullBody) ----
/** My measured ground speed (m/s) and "feet on the ground", pushed by index.ts every frame (trackMotion). */
let motionSpeed = 0
let motionGrounded = true
/** Phase 33: a full-body clip is waiting for my feet to stop (since emoteClock `stillFrom`). */
let waitingStill = false
let stillFrom = 0

export function stanceMotion(speed: number, grounded: boolean) {
  motionSpeed = speed
  motionGrounded = grounded
}

/**
 * Does this clip play on the WHOLE body? Only while I stand (rooted by the wind-up, or simply not moving): hips, legs
 * and the step then come from the clip, and the Explorer itself drops the clip the moment I walk off after the release.
 * Still sliding / walking / in the air at the trigger: the upper-body mask (legs stay with locomotion), exactly the
 * Phase 31 playback, because a full-body clip started on a moving avatar is cancelled at once or slides.
 */
function fullBodyNow(wanted: boolean): boolean {
  if (!wanted) return false
  return motionGrounded && motionSpeed <= STANCE.fullBodyMaxSpeed
}

/**
 * A clip of ours is still running (held burst, the trigger of the next slash came a few hundredths early): seconds
 * the next clip waits for it to end instead of restarting it, 0 = start now. Never more than STANCE.chainWaitMax.
 */
function chainWait(): number {
  if (!STANCE.fullBody) return 0
  const left = clipUntil - emoteClock
  return left > 0.01 && left <= STANCE.chainWaitMax ? left : 0
}

/** OUR clip for this variant, or undefined (flag off, no clip, refused before). */
function clipOf(sv: StanceVariant) {
  if (!STANCE.customEmotes || !sv.clip || clipFailed[sv.clip]) return undefined
  return CLIPS[sv.clip]
}

/**
 * Play one of OUR sword clips (scene emote file). Upper body unless STANCE.customFullBody says otherwise for this
 * blade. A refusal (`success: false`: wrong path, file not in the build) or an exception marks the clip as failed
 * and plays the built-in emote instead, at once.
 */
function playClip(clipKey: string, fallbackKey: string, el: BladeElement, forceMask = false) {
  const c = CLIPS[clipKey]
  if (!c || emoteClock - lastEmoteAt < STANCE.customGap - 0.02) return
  const later = (seconds: number) => {
    emoteKey = fallbackKey
    emoteClip = clipKey
    emoteEl = el
    emoteAt = seconds
  }
  // Phase 32: never restart a clip of ours that is in its last frames; the new one starts when it has ended
  const w = chainWait()
  if (w > 0) {
    later(w)
    return
  }
  // Phase 33 (attacking on the run): the whole body only while I stand. Still sliding out of a run: the lock stops
  // me within a few ticks, so look again on the next tick (at most STANCE.fullBodyWaitMax; the release ends the wait:
  // emoteAtRelease). Airborne, or still moving after the wait: the upper-body mask.
  let full = false
  if (!forceMask && (STANCE.fullBody || STANCE.customFullBody[el]) && motionGrounded) {
    if (motionSpeed <= STANCE.fullBodyMaxSpeed) full = true
    else {
      if (!waitingStill) {
        waitingStill = true
        stillFrom = emoteClock
      }
      if (emoteClock - stillFrom < STANCE.fullBodyWaitMax) {
        later(0.02)
        return
      }
    }
  }
  waitingStill = false
  lastEmoteAt = emoteClock
  clipUntil = emoteClock + c.length
  const fail = () => {
    if (clipFailed[clipKey]) return
    clipFailed[clipKey] = true
    clipUntil = 0
    lastEmoteAt = -10
    playEmote(fallbackKey, el)
  }
  try {
    // Phase 32: STANCE.fullBody = every sword clip on the whole body (the old per-blade customFullBody still works)
    const req = full ? { src: c.src, loop: false } : { src: c.src, loop: false, mask: AvatarMask.AM_UPPER_BODY }
    const p: any = triggerSceneEmote(req)
    if (p && typeof p.then === 'function') p.then((r: any) => { if (r && r.success === false) fail() }, fail)
  } catch (_e) {
    fail()
  }
}

function playEmote(key: string, el: BladeElement) {
  const em = EMOTES[key]
  // storm: the clip plays on every second slash (tuning STANCE.emoteGap); a skipped swing is carried by rig + arc.
  // The small tolerance keeps a frame that lands a hair early from flipping the pattern.
  const gap = STANCE.emoteGap[el] ?? STANCE.emoteMinGap
  if (!em || emoteClock - lastEmoteAt < gap - 0.02) return
  lastEmoteAt = emoteClock
  try {
    const req = STANCE.emoteUpperBodyOnly ? { predefinedEmote: em.id, mask: AvatarMask.AM_UPPER_BODY } : { predefinedEmote: em.id }
    const p: any = triggerEmote(req)
    if (p && typeof p.catch === 'function') p.catch(() => {})
  } catch (_e) {
    // an Explorer without the mask / the emote: the attack works without it
  }
}

/** True when the avatar's own swing is (probably) playing: the sword rig then moves less by itself. */
export function emoteActive(): boolean {
  return STANCE.useEmotes
}

/**
 * Wind-up of MY attack starts: play the variant's emote so that its strike meets the release. The clip cannot start
 * before the click: a wind-up shorter than the clip's strike time starts it at once (the body lands late).
 */
export function emoteForWindup(el: BladeElement, variant: number, windup: number, minDelay = 0) {
  absorbAt = -1
  waitingStill = false
  if (!STANCE.useEmotes || STANCE.emoteTrigger !== 'windup') return
  const sv = variantOf(el, variant)
  const key = sv.emote
  // Phase 29: OUR clip of this variant first (its strike frame is built onto this blade's wind-up)
  const c = clipOf(sv)
  const strike = c ? c.strike : EMOTES[key]?.strike
  if (strike === undefined) return
  // Phase 30: never in the same tick as the lock / the facing teleport (`minDelay`, tuning "EMOTE CUT")
  // Phase 33: a clip of ours becomes visible STANCE.emoteLatency after its trigger, so it is triggered that much earlier
  const wait = Math.max(windup - strike - (c ? STANCE.emoteLatency : 0), minDelay)
  if (wait <= 0.005) {
    if (c) playClip(sv.clip, key, el)
    else playEmote(key, el)
  } else {
    emoteKey = key
    emoteClip = c ? sv.clip : ''
    emoteEl = el
    emoteAt = wait
  }
}

/** A facing call is still pending / was just made: an emote that waits for its trigger waits at least `seconds` more. */
export function emoteHold(seconds: number) {
  if (emoteAt >= 0 && emoteAt < seconds) emoteAt = seconds
  if (absorbAt >= 0 && absorbAt < seconds) absorbAt = seconds
}

/** STANCE.emoteTrigger 'release': the clip starts on the release frame (called after the lock is gone). */
export function emoteAtRelease(el: BladeElement, variant: number) {
  // Phase 33: a full-body clip that still waits for my feet to stop has run out of wind-up: I may walk from this
  // frame on, so that swing plays with the upper-body mask, now
  if (waitingStill && emoteAt >= 0 && emoteClip && !clipFailed[emoteClip]) {
    emoteAt = -1
    waitingStill = false
    playClip(emoteClip, emoteKey, emoteEl, true)
  }
  if (!STANCE.useEmotes || STANCE.emoteTrigger !== 'release') return
  const sv = variantOf(el, variant)
  if (clipOf(sv)) playClip(sv.clip, sv.emote, el)
  else playEmote(sv.emote, el)
}

// ---- Phase 30: the absorb pose (CLIPS.absorb; tuning.ABSORB.emote) ----
function playAbsorb() {
  const c = CLIPS.absorb
  const fallback = () => {
    if (!ABSORB.emoteFallback) return
    try {
      const p: any = triggerEmote({ predefinedEmote: ABSORB.emoteFallback, mask: AvatarMask.AM_UPPER_BODY })
      if (p && typeof p.catch === 'function') p.catch(() => {})
    } catch (_e) {
      // no pose: the absorb works without it
    }
  }
  lastEmoteAt = emoteClock
  if (!c || !STANCE.customEmotes || clipFailed.absorb) {
    fallback()
    return
  }
  absorbUntil = emoteClock + c.length
  clipUntil = absorbUntil
  const fail = () => {
    if (clipFailed.absorb) return
    clipFailed.absorb = true
    // only while that absorb is still running
    if (emoteClock < absorbUntil) fallback()
    absorbUntil = 0
    clipUntil = 0
  }
  try {
    // Phase 32: the whole body draws the power in (step, sink, rise) when I stand; walking while absorbing drops a
    // full-body pose (the Explorer cancels it), so a moving start keeps the upper-body mask
    const full = fullBodyNow(STANCE.fullBody && STANCE.absorbFullBody)
    const p: any = triggerSceneEmote(full ? { src: c.src, loop: false } : { src: c.src, loop: false, mask: AvatarMask.AM_UPPER_BODY })
    if (p && typeof p.then === 'function') p.then((r: any) => { if (r && r.success === false) fail() }, fail)
  } catch (_e) {
    fail()
  }
}

/** An absorb starts: the reach-and-raise pose, `delay` s from now (after the turn to the orb). No attack emote runs meanwhile. */
export function emoteAbsorb(delay: number) {
  emoteAt = -1
  if (!STANCE.useEmotes || !ABSORB.emote) return
  if (delay <= 0.005) playAbsorb()
  else absorbAt = delay
}

/** The absorb is over. `done` = it completed (the clip plays out: blade thrust up); otherwise the pose stops at once. */
export function emoteAbsorbEnd(done: boolean) {
  absorbAt = -1
  if (done || emoteClock >= absorbUntil) return
  stopNow()
}

export function updateStance(dt: number) {
  emoteClock += dt
  if (absorbAt >= 0) {
    absorbAt -= dt
    if (absorbAt <= 0) {
      absorbAt = -1
      playAbsorb()
    }
  }
  if (emoteAt >= 0) {
    emoteAt -= dt
    if (emoteAt <= 0) {
      emoteAt = -1
      if (emoteClip && !clipFailed[emoteClip]) playClip(emoteClip, emoteKey, emoteEl)
      else playEmote(emoteKey, emoteEl)
    }
  }
  if (mine) draw(mine, dt)
  for (const a of remotes) draw(a, dt)
}
