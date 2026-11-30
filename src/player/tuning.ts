// HYDRA - Agent C (player) tunables. Everything that was written "blind" (orientation, offsets, sizes) is here so
// it can be corrected quickly after a look in the Explorer.
import type { BladeElement, V3 } from '../shared/types'

// ---------------------------------------------------------------------------
// Input
// ---------------------------------------------------------------------------
export const INPUT = {
  /** Holding LMB repeats full attack cycles (wind-up + recovery each time). */
  autoRepeat: true,
  /** A press during wind-up / release / recovery is remembered this long: the next wind-up starts the moment the recovery ends. */
  bufferSeconds: 0.4,
  /**
   * Desktop: ignore LMB while the cursor is free (a click on the UI also fires IA_POINTER). If the PointerLock
   * component cannot be read the gate is open. Set false if slashes do not come out at all in the Explorer.
   */
  requirePointerLock: true,
  /** Capture the cursor when the fight starts (the START button is clicked with a free cursor). */
  lockPointerOnStart: true,
  /** No slash / absorb for this long after the session start teleport (swallows the START click). */
  startLockSeconds: 0.35,
  /** Presence (`playerState` intent) interval in seconds. */
  presenceEvery: 0.2
}

// ---------------------------------------------------------------------------
// Phase 28 attack tempo. ONE timing table: a click starts `windup` (ROOTED), the slash leaves at its end towards
// the aim of THAT moment and the movement lock is gone on that very frame. `recovery` = re-attack delay only (it
// blocks the NEXT wind-up, never movement; its first STANCE.releaseSeconds are the RELEASE state).
// Full cycle = windup + recovery: storm 0.30 (fastest), frost 0.38, plain 0.55, fire 0.95 (slow and heavy).
// ---------------------------------------------------------------------------
export const ATTACK: Record<BladeElement, { windup: number; recovery: number }> = {
  none: { windup: 0.32, recovery: 0.23 },
  fire: { windup: 0.6, recovery: 0.35 },
  ice: { windup: 0.2, recovery: 0.18 },
  lightning: { windup: 0.14, recovery: 0.16 }
}

export const STANCE = {
  /** Length of the RELEASE state (the crosshair ring snaps); it is PART of the recovery time, not added to it. */
  releaseSeconds: 0.07,
  /**
   * Movement restriction = InputModifier on engine.PlayerEntity while WINDUP ONLY (deleted on the release frame).
   * 'all' = Standard({ disableAll: true }) (what the old project used); 'flags' = walk + jog + run + jump +
   * double jump + gliding (emotes stay). The camera stays free in both.
   */
  lockMode: 'flags' as 'all' | 'flags' | 'none', // 'none' = never rooted (DIAGNOSTIC for the emote cut, see EMOTE CUT below) // main agent: 'all' also disables EMOTES, which blocked the attack emote during the wind-up
  /**
   * Fraction of the wind-up after which the lock is applied. 0 = rooted from the click (default; the cancel keys
   * are then read through inputSystem while the modifier is active). If those keys turn out NOT to be readable
   * while locked, set 0.4: the early part is then free and jumping / walking away simply happens (jump cancels).
   */
  lockFrom: 0,
  /** Also rooted while INTERRUPTED (false = a heavy hit costs the attack but lets me run). */
  lockInterrupted: false,
  /**
   * Voluntary cancel: a NEW press of JUMP or of a movement key (W/A/S/D) during the first part of the wind-up
   * (this fraction of it, at least `cancelMinSeconds`) drops the attack. LMB must then be released once.
   */
  cancelFraction: 0.4,
  cancelMinSeconds: 0.1,
  cancelOnJump: true,
  cancelOnMoveKey: true,
  /** A hit of at least this much damage during the wind-up breaks it: INTERRUPTED for `interruptedSeconds`. */
  heavyHit: 14, // Phase 31: 14 -> 10 (hits are 4-15 now: only the stomp and an enraged bite interrupt)
  interruptedSeconds: 0.35,
  /** `hydra/windup_<el>` volume. */
  windupVolume: 0.8,
  /** Ground ring at my feet: grows to this radius over the wind-up ("planted"), and the release shockwave. */
  plantRing: { none: 1.1, fire: 1.9, ice: 0.8, lightning: 0.9 } as Record<BladeElement, number>,
  releaseRing: { none: 1.9, fire: 3.6, ice: 1.2, lightning: 1.6 } as Record<BladeElement, number>,
  releaseRingSeconds: 0.22,
  /** Motes gathering at the blade while winding up: seconds between them (0 = none) per element. */
  moteEvery: { none: 0, fire: 0, ice: 0, lightning: 0 } as Record<BladeElement, number>,
  /** Dust kicked up at my feet: cubes at the click (planting) and at the release (the push-off). */
  dustPlant: { none: 1, fire: 3, ice: 1, lightning: 1 } as Record<BladeElement, number>,
  dustRelease: { none: 2, fire: 5, ice: 1, lightning: 2 } as Record<BladeElement, number>,

  // ---- stance variants (table below) ----
  /** Multiplies every variant `roll` (crescent + swing plane). ASSUMED +roll lifts the wave's RIGHT tip (seen from behind); set -1 if diagonals come out mirrored. */
  rollSign: 1,
  /** Multiplies the sword rig's pose angles (0 = rig stays in the rest pose; the world-space arc still plays). */
  rigPose: 1,
  /** The rig eases back from the end of the swing to the rest pose in this time (s). */
  settleSeconds: 0.16,

  // ---- LAYER B: real avatar animation (built-in Explorer emotes, upper body only) ----
  /**
   * true = at the start of the wind-up the avatar plays the variant's built-in emote through
   * triggerEmote({ predefinedEmote, mask: AvatarMask.AM_UPPER_BODY }) (legs stay with locomotion, so walking away
   * at release is not blocked). Fails silent. NOT seen in the Explorer yet: switch off if it looks wrong.
   */
  useEmotes: true,
  /** false = play the emote full body (movement at release then cancels it; that is harmless). */
  emoteUpperBodyOnly: true,
  /** With an emote playing the hand itself swings: the rig's own pose angles are multiplied by this as well. */
  emoteRigPose: 0.45,
  /** Never re-trigger an emote sooner than this (s): the fast blades would restart the clip before its strike. */
  emoteMinGap: 0.3,
  /**
   * Phase 28, per blade (overrides emoteMinGap). STORM cycles in 0.30 s, the built-in swing clip needs ~0.3 s to
   * reach its strike: re-triggering it on every slash would restart it at its strike frame for ever (a twitch), and
   * with a 0.30 s gap against a 0.30 s cycle the frame timing would decide at random which swings get a clip.
   * 0.5 s makes it deterministic: the clip plays on every SECOND storm slash (its strike lands as the next slash
   * leaves); the slashes in between are carried by the sword rig + the world-space arc. Frost (0.38 s) and the
   * others re-trigger on every swing.
   */
  emoteGap: { none: 0.3, fire: 0.3, ice: 0.3, lightning: 0.5 } as Record<BladeElement, number>,

  // ---- Phase 29: the avatar FACES the aim (index.ts faceStep) ----
  /**
   * true = when a wind-up starts the avatar is turned to the horizontal aim direction with ONE
   * movePlayerTo({ newRelativePosition: <my position read on that frame>, avatarTarget: <point ahead along the aim> })
   * (no cameraTarget: the camera is not touched; no duration: instant), and once more at the release when the aim
   * turned away meanwhile. Never per frame. false = the Explorer's own facing (walking direction).
   * NOT seen in the Explorer yet. Things to look at: a hop / rubber-band when clicking while running (then raise
   * faceWaitMax or set faceWhileMoving false), the emote being cut (then try faceAtRelease false first).
   */
  faceAim: true,
  /** No call when the avatar already faces the aim within this (deg): nothing is ever double-rotated. */
  faceMinDeg: 12,
  /** Second call at the release, only when the avatar is this far (deg) off the aim of that frame. */
  faceAtRelease: false, // Phase 30: a teleport in the middle of the clip is a suspect for the cut emote (was true)
  faceReleaseDeg: 25,
  /**
   * The position passed must be the one I really stand on, or I am pulled back a few centimetres: the call waits
   * (inside the wind-up, at most faceWaitMax seconds) until my measured ground speed is below faceSettleSpeed (the
   * lock stops my feet). Still moving after that: call anyway (true) or skip this wind-up (false).
   */
  faceSettleSpeed: 1.2,
  faceWaitMax: 0.08,
  faceWhileMoving: true,
  /** Never while airborne (a teleport would cut the jump): "on the ground" = no vertical speed above this (m/s) for this long (s). */
  faceAirSpeed: 0.6,
  faceGroundedSeconds: 0.15,
  /** At least this long between two calls (s), and how far ahead the facing point lies (m). */
  faceMinInterval: 0.2,
  faceDistance: 6,

  // ---- Phase 29 LAYER B+: OUR OWN sword emotes (assets/animations/hydra_*_emote.glb, official rig) ----
  /**
   * true = a variant with a `clip` plays that scene emote through triggerSceneEmote (CLIPS below); a clip that is
   * missing / refused falls back to the variant's built-in emote, for good. false = built-in emotes only.
   */
  customEmotes: true,
  /**
   * false (default) = upper-body mask: spine, arms and head play the clip, hips and legs stay with locomotion (I can
   * walk off at the release; the knee bends / steps authored in the clip are NOT shown). true = full body for that
   * blade (knees, hips, the step into the cut): the Explorer cuts a full-body emote when I walk, and an instant
   * movePlayerTo (faceAim) cuts it on desktop, so try it with faceAim in mind. NOT seen in the Explorer yet.
   */
  customFullBody: { none: false, fire: false, ice: false, lightning: false } as Record<BladeElement, boolean>,
  /**
   * Phase 32 THE SWITCH: true = every sword clip (and the absorb pose, see absorbFullBody) plays on the WHOLE body:
   * the coil onto the back leg, the step, the hips and the lunge authored in the clips are shown. I am rooted only
   * during the wind-up; walking after the release makes the Explorer drop the clip by itself (main saw this in the
   * Explorer: no hop, no slide). false = Phase 31 playback at once (upper-body mask, legs with locomotion; the per-
   * blade customFullBody above still applies). The same GLB files serve both.
   */
  fullBody: true,
  /**
   * Phase 33 (attacking on the run). The Explorer drops a full-body clip while the avatar still moves, so a click
   * out of a run WAITS for the lock to stop me: the clip starts on the first tick my measured ground speed is below
   * fullBodyMaxSpeed (m/s), at most fullBodyWaitMax seconds after its normal trigger and never later than the
   * release; if I am still moving then (or airborne at the trigger), that one swing plays with the upper-body mask
   * (legs keep walking). Phase 32 behaviour (no wait, mask whenever moving): fullBodyWaitMax 0, fullBodyMaxSpeed 0.8.
   * fullBodyMaxSpeed 99 = full body at once even while sliding (the Explorer may then cut it: not tested).
   */
  fullBodyMaxSpeed: 0.8,
  fullBodyWaitMax: 0,
  /**
   * Phase 33: seconds the Explorer needs from triggerSceneEmote to the visible pose (main measured ~0.1-0.2 s). The
   * trigger is placed so that clip strike + this meets the release; with the Phase 33 clips (strike 0.1 s before the
   * wind-up ends) that means "as early as allowed" for every blade. 0 = the Phase 32 timing rule.
   */
  emoteLatency: 0.12,
  /**
   * Phase 33: true = an entity with AssetLoad asks the Explorer to pre-load all 14 clip files at scene start, so the
   * first swing of each variant is not late. Whether the emote loader shares that cache is NOT verified; false = off.
   */
  preloadClips: true,
  /** false = the absorb pose keeps the upper-body mask even with fullBody on. */
  absorbFullBody: true,
  /**
   * Held burst: a clip of ours that still has at most this long (s) to run is not restarted; the next clip starts
   * when it has ended. Every clip is no longer than its blade's cycle, so this only absorbs the 0.05 s trigger jitter.
   */
  chainWaitMax: 0.08,
  /** Custom clips are as short as the blade's cycle and replace each other in place: only this minimal re-trigger gap (s). */
  customGap: 0.1,
  /** A cancelled / interrupted wind-up stops the running clip (stopEmote) instead of letting the cut play out. */
  stopEmoteOnCancel: true,

  // ---- Phase 30: EMOTE CUT (the swing was visible ~0.15 s only). Nothing here was seen in the Explorer. ----
  // What the scene did to the avatar around a swing, in time order (plain blade: click 0, release 0.32 s):
  //   click, SAME tick: InputModifier created (CRDT, reaches the Explorer at the END of the tick), movePlayerTo
  //     (facing, RPC), triggerEmote / triggerSceneEmote (RPC). The emote could start BEFORE the teleport and the lock
  //     were applied a frame or two later -> suspects A (teleport cuts a just-started emote) and B (lock applied).
  //   up to 0.08 s: a facing call that waited for my feet to stop (movePlayerTo into the playing clip) -> suspect A.
  //   release: InputModifier DELETED, a second facing call when the aim wandered -> suspects C (lock removal) and A.
  //   nothing else: stopEmote only runs on a real cancel (jump / move key / heavy hit / death), the next trigger
  //     comes at wind-up + recovery (0.30-0.95 s) and replaces the clip in place.
  // Defaults now: the emote is triggered `emoteDelay` after the click (lock + turn have landed), `emoteAfterFace`
  // after a real facing call (a pending one holds the emote back), no facing call at the release, and the lock is
  // CLEARED (same component, no flags) at the release instead of deleted; the component is deleted `lockDropAfter` later.
  // IF THE SWING IS STILL CUT, try in this order (one at a time):
  //   1. faceAim: true ................ no teleport at all (avatar no longer turns): motion complete = suspect A,
  //                                      then raise emoteAfterFace (0.2) with faceAim back on
  //   2. lockMode: 'none' .............. no InputModifier at all (not rooted): motion complete = suspect B / C,
  //                                      then keep 'flags' and try lockRelease the other way round
  //   3. emoteTrigger: 'release' ....... the clip starts when the slash leaves (nothing of ours touches the avatar
  //                                      after that): whole clip visible, but its strike is `strike` s late
  //   4. customEmotes: false ........... built-in emotes (Mecanim upper-body layer instead of the legacy-clip path)
  //   5. emoteUpperBodyOnly: false / customFullBody: all true  (full body: walking then cancels it, by design)
  /** Seconds between the click and the emote trigger when NO facing call was made (the lock has reached the Explorer). */
  emoteDelay: 0.03, // Phase 33: 0.05 -> 0.03 = the very next scene tick after the click (never the same tick as the lock)
  /** Seconds between a facing movePlayerTo and the emote trigger (the teleport is over). */
  emoteAfterFace: 0.1,
  /** A facing call still waiting (airborne / sliding) this long into the wind-up is dropped: the emote must not wait for ever. */
  facePendingMax: 0.12,
  /** 'windup' = the clip starts with the wind-up so that its strike meets the release (default); 'release' = see 3. above. */
  emoteTrigger: 'windup' as 'windup' | 'release',
  /**
   * Release frame: 'clear' = the InputModifier stays on the entity with NO flag set (feet free on that frame, the
   * component is not removed while the clip plays), 'delete' = removed at once (Phase 29 behaviour).
   * If I am NOT free at the release with 'clear', set 'delete'.
   */
  lockRelease: 'clear' as 'clear' | 'delete',
  /** With 'clear': the empty component is deleted this long (s) after it was cleared (longest clip tail is 0.47 s). */
  lockDropAfter: 1.2
}

// ---------------------------------------------------------------------------
// STANCE VARIANTS (Phase 28). Each attack picks one: never the same twice in a row; chained attacks (LMB held /
// buffered) walk the list IN ORDER, so list neighbours should mirror each other (left-to-right, then right-to-left).
//
// TWO things show a variant:
//  1. WORLD-SPACE BLADE ARC (stance.ts; independent of the hand's unknown axes, so this is the reliable part).
//     Frame = look(aim direction) rolled by `roll` about the aim axis: Z = aim, X = lateral axis of the swing plane
//     (roll 0: X = camera right, plane horizontal; roll 90: X = up, plane vertical). `arcFrom -> arcTo` = angle of
//     the phantom blade in that plane, degrees, 0 = straight ahead, +90 = along +X, -90 = along -X, beyond +-90 =
//     behind me. Examples: roll 0, -110 -> +105 = flat cut left to right; roll 90, +140 -> -45 = from behind my
//     head forward and down (overhead chop); roll 40, -105 -> +105 = low left to high right (rising diagonal).
//     The crescent flies with the SAME roll, so the wave is the continuation of the swing plane.
//     `lunge` (m) = thrust: the phantom blade points ahead and shoots forward (arc angles ~0); `widthScale`
//     narrows the crescent (a dart).
//  2. SWORD RIG on the right hand (sword.ts): `ready` = pose at full wind-up, `swingTo` = pose at the end of the
//     cut, both as EXTRA rotation on top of SWORD.eulerDeg, euler degrees about the RIG-LOCAL axes
//     (blade = +Y, flat faces +-Z, edge +-X). ASSUMED (unverified; from the Phase 27 note "deg about X opposite
//     to the swing = raised / drawn back"): +X = tip raised / pulled back over the shoulder, -X = chopped
//     forward-down; +Z = tip swung to the avatar's LEFT (across the body), -Z = out to the right; Y = twist of the
//     edge. `readyBack` (m) = rig pulled back along the blade at full wind-up; `thrust` (m) = pushed out along
//     the blade during the cut. If the rig moves the wrong way, fix signs here or set STANCE.rigPose 0.
// `emote` = LAYER B clip key (EMOTES below), '' = none.
// ---------------------------------------------------------------------------
export interface StanceVariant {
  name: string
  roll: number
  arcFrom: number
  arcTo: number
  /** Duration of the cut (s): the phantom blade travels arcFrom -> arcTo, the rig ready -> swingTo. */
  swingSeconds: number
  lunge: number
  widthScale: number
  ready: V3
  readyBack: number
  swingTo: V3
  thrust: number
  emote: string
  /** Phase 29: key of OUR clip for this variant (CLIPS below), '' = none (built-in `emote` only). */
  clip: string
}
const sv = (
  name: string, roll: number, arcFrom: number, arcTo: number, swingSeconds: number,
  ready: [number, number, number], swingTo: [number, number, number], emote: string,
  o: { lunge?: number; widthScale?: number; readyBack?: number; thrust?: number; clip?: string } = {}
): StanceVariant => ({
  name, roll, arcFrom, arcTo, swingSeconds, emote, clip: o.clip ?? '',
  ready: { x: ready[0], y: ready[1], z: ready[2] },
  swingTo: { x: swingTo[0], y: swingTo[1], z: swingTo[2] },
  lunge: o.lunge ?? 0, widthScale: o.widthScale ?? 1, readyBack: o.readyBack ?? 0, thrust: o.thrust ?? 0
})
export const VARIANTS: Record<BladeElement, StanceVariant[]> = {
  // PLAIN = steady, textbook cuts
  none: [
    sv('flat cut L>R', 6, -115, 105, 0.15, [25, 0, 85], [-25, 0, -85], 'one', { clip: 'plain_cut_lr' }),
    sv('flat cut R>L', -6, 115, -105, 0.15, [25, 0, -85], [-25, 0, 85], 'one', { clip: 'plain_cut_rl' }),
    sv('rising diagonal', 40, -110, 100, 0.15, [-35, 20, 75], [70, -20, -60], 'one', { clip: 'plain_rise' }),
    sv('downward cut', 68, 130, -50, 0.14, [115, 0, -15], [-70, 0, 10], 'two', { clip: 'plain_down' })
  ],
  // FIRE = heavy: long wind-back, huge arcs, slow cut
  fire: [
    sv('low heavy sweep', -8, -150, 125, 0.24, [-20, 25, 120], [-35, -25, -120], 'one', { readyBack: 0.08, clip: 'fire_sweep_lr' }),
    sv('side wind-back swing', 22, 160, -125, 0.24, [45, -30, -130], [-30, 30, 115], 'one', { readyBack: 0.12, clip: 'fire_sweep_rl' }),
    sv('overhead chop', 90, 150, -55, 0.22, [150, 0, 0], [-85, 0, 0], 'two', { readyBack: 0.1, clip: 'fire_chop' })
  ],
  // FROST = precise: small economical motions, a thrust
  ice: [
    sv('short thrust', 90, 4, -4, 0.08, [8, 0, 0], [-6, 0, 0], 'thrust', { lunge: 1.5, widthScale: 0.4, readyBack: 0.34, thrust: 0.42, clip: 'frost_thrust' }),
    sv('turned precise cut', 55, 70, -60, 0.09, [60, 45, -30], [-45, 45, 25], 'one', { widthScale: 0.85, clip: 'frost_cut' }),
    sv('short draw-cut', -14, 60, -80, 0.09, [10, 0, -55], [-15, 0, 70], 'one', { widthScale: 0.85, readyBack: -0.12, thrust: -0.2, clip: 'frost_draw' })
  ],
  // STORM = in and out in a blink: tiny dips, snaps
  lightning: [
    sv('dip-and-snap cut', 32, -75, 85, 0.06, [-30, 0, 60], [35, 0, -70], 'one', { clip: 'storm_snap' }),
    sv('short reverse cut', 32, 80, -85, 0.06, [-25, 0, -60], [30, 0, 70], 'one', { clip: 'storm_reverse' }),
    sv('rapid start', 78, 65, -45, 0.05, [55, 0, -10], [-45, 0, 5], 'one', { clip: 'storm_chop' })
  ]
}

/** World-space blade arc per element (stance.ts): radius of the swing (m), phantom blade size, ribbon look. */
// Main agent, after seeing it in the Explorer: the first sizes (reach 2.7-3.8 m) swept through the third-person camera and
// filled the screen with a white slab. Keep the reach under ~1.7 m (2.3 m for fire) and the emissive low enough to keep its colour.
// Phase 28: every swing must be over before the next wind-up can start (swingSeconds + fade <= recovery: fire
// 0.24 + 0.11 = 0.35, storm 0.06 + 0.06 = 0.12 of 0.16), so a chained attack never cuts off / lags behind the last one.
// `gather` = how the phantom blade arrives during the wind-up, the same motion as the sword's glow (SWORD.stance):
//   'slow' fire: creeps out and only swells at the end (heavy) | 'set' frost: snaps to its place in the first 30 %,
//   then stands perfectly still | 'spark' storm: full size on the first frame, flickering | 'even' plain.
export const ARC: Record<BladeElement, { radius: number; bladeLength: number; bladeWidth: number; trailDeg: number; thickness: number; fade: number; intensity: number; gather: 'even' | 'slow' | 'set' | 'spark' }> = {
  none: { radius: 0.75, bladeLength: 0.95, bladeWidth: 0.07, trailDeg: 75, thickness: 0.12, fade: 0.1, intensity: 1.6, gather: 'even' },
  fire: { radius: 0.95, bladeLength: 1.3, bladeWidth: 0.12, trailDeg: 110, thickness: 0.24, fade: 0.11, intensity: 1.8, gather: 'slow' },
  ice: { radius: 0.7, bladeLength: 1.0, bladeWidth: 0.05, trailDeg: 50, thickness: 0.07, fade: 0.07, intensity: 1.8, gather: 'set' },
  lightning: { radius: 0.7, bladeLength: 0.9, bladeWidth: 0.05, trailDeg: 90, thickness: 0.09, fade: 0.06, intensity: 1.9, gather: 'spark' }
}
export const ARC_MISC = {
  /** Ribbon boxes per arc (pooled: 1 arc for me + `remotePool` for other players). */
  pieces: 7,
  remotePool: 2,
  /** Pivot of the arc: feet + up, + aim-flat forward, + aim-flat right (my right shoulder). Metres. */
  pivotUp: 1.3,
  pivotForward: 0.15,
  pivotRight: 0.2,
  /** During the wind-up the phantom blade stands at arcFrom and grows from this share of its length to 1. */
  gatherFrom: 0.35,
  /** A thrust's phantom blade starts this share of `lunge` BEHIND the pivot. */
  lungeBack: 0.3,
  /** false = no world-space arc at all (rig + emote only). */
  enabled: true
}

/**
 * LAYER B clips: ids of emotes EMBEDDED in the Explorer (avatar-animations/references/embedded-emotes.md), nothing
 * to ship. `strike` = ASSUMED seconds from the trigger to the moment the weapon comes through (not measured; the
 * catalog gives no timing for built-ins). The emote cannot start before the click, so with a wind-up shorter than
 * `strike` (storm, frost) the body's strike lands a little AFTER the slash has left; with a longer wind-up the
 * trigger is delayed by `windup - strike` so the strike meets the release.
 */
export const EMOTES: Record<string, { id: string; strike: number }> = {
  one: { id: 'swingWeaponOneHand', strike: 0.3 },
  two: { id: 'swingWeaponTwoHands', strike: 0.4 },
  thrust: { id: 'punch', strike: 0.25 }
}

/**
 * Phase 29: OUR sword emotes, authored on the official Decentraland avatar rig by modeling/scripts/player_emotes.py
 * (one clip per stance variant; ASSET_CREDITS.md). `src` = path from the project root (exact), `strike` = seconds
 * from the trigger to the STRIKE pose = (strike frame - 1) / 30, built to sit on the blade's wind-up
 * (ATTACK: storm 0.14, frost 0.20, plain 0.32, fire 0.60), `length` = clip length (s). Played with
 * triggerSceneEmote({ src, loop: false, mask: AM_UPPER_BODY }) (stance.ts); masked emotes on the local player report
 * no lifecycle events, so the lengths here are what the scene knows.
 */
const clip = (name: string, strike: number, length: number) => ({ src: `assets/animations/hydra_${name}_emote.glb`, strike, length })
export const CLIPS: Record<string, { src: string; strike: number; length: number }> = {
  // Phase 32: full-body techniques from five base patterns (player_emotes.py: cut_h, cut_v, cut_r, thrust, absorb).
  // STRIKE times unchanged. LENGTHS are now within one attack cycle (wind-up + recovery), so a held burst never
  // restarts a running clip: plain 0.533 (was 0.667), fire 0.933 (1.067), frost 0.367 (0.467), storm 0.300 (0.367).
  // The Phase 31 files are in .tools/out/E/before/ (copy them back AND restore the old lengths to return to them).
  // Phase 33: CROUCH -> EXTEND. Every clip is a deep crouch within its first 2-4 frames, an explosive rise through
  // the strike and a low guard held until the last frames. The clip's STRIKE is ~0.1 s EARLIER in the clip (plain
  // f7 = 0.200 s, fire f16 = 0.500, frost f5 = 0.133, storm f3 = 0.067) because the Explorer shows a triggered clip
  // 0.1-0.2 s late (STANCE.emoteLatency); the game's wind-ups / release are untouched. Lengths as in Phase 32.
  // The Phase 32 files and the Phase 32 strike values (0.3 / 0.6 / 0.2 / 0.133) are in .tools/out/E/p33_before/.
  plain_cut_lr: clip('plain_cut_lr', 0.2, 0.533), // cut_h, left to right, the right foot steps in
  plain_cut_rl: clip('plain_cut_rl', 0.2, 0.533), // cut_h mirrored, the left foot steps in
  plain_rise: clip('plain_rise', 0.2, 0.533), // cut_r: the deepest crouch, then up and through
  plain_down: clip('plain_down', 0.2, 0.533), // cut_v: from over the shoulder, forward and down
  fire_sweep_lr: clip('fire_sweep_lr', 0.5, 0.933), // cut_h two-handed, deepest and widest, stays low
  fire_sweep_rl: clip('fire_sweep_rl', 0.5, 0.933),
  fire_chop: clip('fire_chop', 0.5, 0.933), // cut_v two-handed: crouch, rise with the blade overhead, down
  frost_thrust: clip('frost_thrust', 0.133, 0.367), // thrust: folded down and back, then a long lunge
  frost_cut: clip('frost_cut', 0.133, 0.367), // cut_v, short
  frost_draw: clip('frost_draw', 0.133, 0.367), // cut_h right to left, short
  storm_snap: clip('storm_snap', 0.067, 0.3), // cut_r as a spring: down in one frame, out in the next
  storm_reverse: clip('storm_reverse', 0.067, 0.3), // cut_h right to left, spring
  storm_chop: clip('storm_chop', 0.067, 0.3), // cut_v, spring
  // Phase 30 ABSORB: free hand reaches out, sword held up; `strike` 1.0 s = ABSORB.seconds (the blade is thrust up as
  // the absorb completes), 1.4 s long. Verified export (1 animation, 62 x 3 channels, root Armature, 88.8 KB).
  absorb: clip('absorb', 1.0, 1.4)
}

/** Segment hits (slash.ts). */
export const HITSEG = {
  /** Neck samples below NECK.segFrom - this are HARD (dull clank, no damage). */
  hardMargin: 0.03,
  /** A hard trunk only stops the wave when its centre line runs into it: reach = sample radius x this (no slash radius). */
  hardRadius: 0.85,
  dullSound: 'hydra/hit_dull',
  dullVolume: 0.8,
  /** Focus streak (headHit.focus 1..3): an extra, higher `hit_confirm` layered on top; pitch +step per level. */
  focusPitchStep: 0.2, // Phase 31b: was 0.14 (the rise must be unmistakable: x1.2 / x1.4 / x1.6)
  focusVolume: 0.55,
  /** Phase 31b: volume added per level above 1, and the hard click of the third level. */
  focusVolumeStep: 0.15,
  focusLockSound: 'hydra/ui_click',
  focusLockVolume: 0.5,
  focusLockPitch: 2.4
}

// ---------------------------------------------------------------------------
// Aim / muzzle. Offsets are relative to the CAMERA's flat (yaw-only) axes, because in third person the avatar
// faces its walking direction, not the aim direction.
// ---------------------------------------------------------------------------
export const AIM = {
  /** Slash start: feet + up, + camera-flat forward, + camera-flat right (right shoulder). Metres. */
  muzzleUp: 1.35,
  muzzleForward: 0.55,
  muzzleRight: 0.3,
  /** Where the slash converges with the crosshair ray when the ray touches nothing (metres from the camera). */
  convergeDistance: 30,
  /** Hit spheres are inflated by this for the crosshair ray test only (finding the convergence point). */
  rayInflate: 0.35,
  /** Things closer than this in front of the muzzle plane are ignored by the crosshair ray (camera is behind me). */
  minAhead: 1.5
}

// ---------------------------------------------------------------------------
// Slash projectile, per blade element.
// Crescent local axes (root entity): +Z = travel direction, the arc lies in the local XZ plane (a horizontal
// blade wave before roll), apex at the origin, tips trail back towards -Z at +-X. `rollDeg` rotates it about +Z
// (90 = vertical blade). Built from thin boxes: segment long axis = local X of each box.
// ---------------------------------------------------------------------------
export interface SlashStyle {
  /** m/s and metres. */
  speed: number
  range: number
  /** Radius of the swept hit sphere (m). */
  hitRadius: number
  /** How many DIFFERENT heads one slash may damage before it stops. */
  maxHits: number
  /** Tip-to-tip width (m) and half opening angle of the arc (deg). Bigger angle = more curved. */
  width: number
  halfAngleDeg: number
  /**
   * Radial thickness at the apex (m) and box height AT THE APEX (m). Phase 28: the height tapers to the tips (a
   * lens), and the tips hang `bow` metres below the apex in the crescent's own up axis. Seen from BEHIND (the
   * shooter's view) a flat arc in the travel plane is only a thin line: height + bow are what make it a crescent
   * on screen. Screen size from the shooter at 10 m (about 93 px per metre): plain 205 x 19 px, fire 430 x 39 px.
   */
  thickness: number
  height: number
  bow: number
  /** Boxes used (max SLASH_SEGMENTS). */
  segments: number
  /** 0..1 random size / position noise per segment (fire). */
  ragged: number
  /** Alternating radial offset in metres (lightning zig-zag). */
  zigzag: number
  /** Re-shuffle the shape this many times per second (0 = static). */
  flickerHz: number
  /** Roll about the travel axis; `rollAlternate` flips the sign every shot. */
  rollDeg: number
  rollAlternate: boolean
  /** Streaks behind the tips / apex: length (m) and width of the centre streak (m). */
  trailLength: number
  trailWidth: number
  /**
   * Emissive intensity (opaque keeps its colour up to about 2: stay <= 1.8) and how much white is mixed into the
   * BODY pieces (0..1). Every second piece is the blade's hot colour (slash.ts HOT): two tones, not one white slab.
   */
  intensity: number
  whiten: number
  /** Gravity of the ember sparks (m/s2): positive = they fall behind the wave. */
  emberGravity: number
  /** Seconds between ember sparks dropped along the path (0 = none). */
  emberEvery: number
  /** Sound volume / base pitch of `hydra/slash_<el>`. */
  volume: number
  pitch: number
}

export const SLASH_SEGMENTS = 9
// Phase 28 roles (client side; damage is the sim's). `rollDeg` / `rollAlternate` are only the fallback for a slash
// without a stance variant (an old remote client): the variant's roll decides.
//   none      STEADY: the baseline, medium everything
//   fire      HEAVY + WIDE: slowest tempo, slow big wave, widest hit radius, passes through to a 2nd head, low boom, embers
//   ice       PRECISE: thin fast needle, smallest radius, longest range, clean high ping, crystals on the head
//   lightning IN AND OUT IN A BLINK: fastest tempo, fastest projectile (70 m/s), small snappy jagged wave, short range
export const SLASH: Record<BladeElement, SlashStyle> = {
  none: {
    speed: 38, range: 32, hitRadius: 0.6, maxHits: 1,
    width: 2.2, halfAngleDeg: 62, thickness: 0.3, height: 0.2, bow: 0.24, segments: 9,
    ragged: 0, zigzag: 0, flickerHz: 0, rollDeg: 18, rollAlternate: true,
    trailLength: 1.2, trailWidth: 0.05, intensity: 1.7, whiten: 0.25, emberGravity: 0, emberEvery: 0,
    volume: 0.75, pitch: 1
  },
  fire: {
    speed: 24, range: 30, hitRadius: 1.15, maxHits: 2,
    width: 4.6, halfAngleDeg: 52, thickness: 0.8, height: 0.42, bow: 0.5, segments: 9,
    ragged: 0.6, zigzag: 0, flickerHz: 14, rollDeg: 8, rollAlternate: true,
    trailLength: 1.9, trailWidth: 0.5, intensity: 1.8, whiten: 0, emberGravity: 7, emberEvery: 0.045,
    volume: 1, pitch: 0.8
  },
  ice: {
    speed: 52, range: 42, hitRadius: 0.38, maxHits: 1,
    width: 1.4, halfAngleDeg: 80, thickness: 0.12, height: 0.11, bow: 0.1, segments: 7,
    ragged: 0, zigzag: 0, flickerHz: 0, rollDeg: 90, rollAlternate: false,
    trailLength: 3.6, trailWidth: 0.06, intensity: 1.8, whiten: 0.1, emberGravity: 0, emberEvery: 0,
    volume: 0.7, pitch: 1.15
  },
  lightning: {
    speed: 70, range: 30, hitRadius: 0.48, maxHits: 1,
    width: 1.6, halfAngleDeg: 60, thickness: 0.14, height: 0.12, bow: 0.18, segments: 7,
    ragged: 0.3, zigzag: 0.16, flickerHz: 30, rollDeg: 35, rollAlternate: true,
    trailLength: 0.7, trailWidth: 0.05, intensity: 1.8, whiten: 0.05, emberGravity: 6, emberEvery: 0.05,
    volume: 0.7, pitch: 1.3
  }
}

export const SLASH_MISC = {
  /** Pool sizes: my slashes / cosmetic copies of other players' slashes. */
  poolLocal: 6,
  poolRemote: 6,
  /** Longest step of one swept test (m); a frame's travel is cut into pieces of at most this. */
  maxStep: 0.7,
  /** The crescent grows from this scale to 1 in `growSeconds` (it is visible on the very first frame). */
  growFrom: 0.55,
  growSeconds: 0.07,
  /** Over the last part of the range the crescent shrinks away (fraction of the range). */
  fadeFraction: 0.18,
  /** Stump hit sphere = this * head.scale (m). */
  stumpRadius: 1.3,
  /**
   * On impact the wave stops dead and its pieces fly apart for this long (s). Piece speeds are in the crescent's
   * local space (m/s): sideways along +-X, bounce back along -Z (towards the shooter), random along Y.
   */
  breakSeconds: 0.17,
  breakSide: 7,
  breakBack: 6,
  breakUp: 4,
  /** Volume factor for other players' slash sounds (positional). */
  remoteVolume: 0.45
}

// ---------------------------------------------------------------------------
// Hit feel (hitfx.ts). Everything is pooled; materials are set at pool creation or when a pooled piece changes
// element. All pieces are small and OPAQUE (the Explorer bleaches translucent + strong emissive to white).
// Timeline of one hit:  0 ms white core + rays + shards + sound + wave breaks | 60 ms core gone | 130 ms rays gone
//                       | 170 ms wave pieces gone | 250-500 ms shards gone (fire embers linger ~1 s)
// ---------------------------------------------------------------------------
export interface HitStyle {
  /** Overall size factor of core + rays. */
  size: number
  /** Element shards: count, start speed (m/s), length (m), gravity (m/s2, negative = rise), life (s). */
  shards: number
  shardSpeed: number
  shardLength: number
  shardGravity: number
  shardLife: number
  /** Dark scale chips knocked off the hydra (always fall). */
  chips: number
  /** `hydra/hit_confirm` volume / pitch. */
  confirmVolume: number
  confirmPitch: number
  /** Volume of `hydra/hit_heavy` on EVERY hit of this blade (0 = only on exposed / low-hp hits). */
  boomVolume: number
  /** Seconds of rising embers left at the contact point (0 = none). */
  linger: number
}
export const HIT: Record<BladeElement, HitStyle> = {
  none: { size: 1, shards: 7, shardSpeed: 13, shardLength: 0.34, shardGravity: 16, shardLife: 0.3, chips: 2, confirmVolume: 0.9, confirmPitch: 1, boomVolume: 0, linger: 0 },
  fire: { size: 1.8, shards: 11, shardSpeed: 9, shardLength: 0.42, shardGravity: -5, shardLife: 0.55, chips: 4, confirmVolume: 0.9, confirmPitch: 0.72, boomVolume: 0.7, linger: 1.1 },
  ice: { size: 0.8, shards: 8, shardSpeed: 15, shardLength: 0.3, shardGravity: 10, shardLife: 0.28, chips: 1, confirmVolume: 0.85, confirmPitch: 1.25, boomVolume: 0, linger: 0 },
  lightning: { size: 0.85, shards: 6, shardSpeed: 24, shardLength: 0.5, shardGravity: 0, shardLife: 0.11, chips: 1, confirmVolume: 0.8, confirmPitch: 1.5, boomVolume: 0, linger: 0 }
}

export const FX = {
  flashPool: 5,
  shardPool: 44,
  chipPool: 12,
  /** White core: a sphere of this diameter (m, x style size) that is gone after `coreSeconds`. */
  coreSize: 0.75,
  coreSeconds: 0.06,
  /** Three crossed thin boxes (random directions): end length / start thickness (m), life (s). */
  rayLength: 2.3,
  rayThickness: 0.09,
  raySeconds: 0.13,
  /** The whole flash is drawn this far back along the slash direction (m) so it is not inside the neck mesh. */
  pullBack: 0.3,
  /** Size / shard factor for a heavy hit (exposed neck, hp below `heavyHpFraction`, heart) and for remote copies. */
  heavyFactor: 1.5,
  heavyHpFraction: 0.33,
  heavyVolume: 1,
  remoteFactor: 0.5,
  /** Shards leave in a cone that leans back towards the shooter by this much (0 = all directions, 1 = hemisphere). */
  shardBackBias: 0.7,
  /** Velocity lost per second (fraction); high = pieces pop out and hang. */
  shardDrag: 5,
  /** Old layered tick (existing clip, known to play). '' = off once hit_confirm.mp3 is confirmed in the build. */
  tickSound: 'hydra/ui_click',
  tickVolume: 0.3,
  tickPitch: 1.9,
  confirmSound: 'hydra/hit_confirm',
  heavySound: 'hydra/hit_heavy',
  /** Seconds between ember puffs of a lingering fire impact. */
  lingerEvery: 0.09,

  // muzzle: a streak box (long axis = slash direction) + a cross flare at the muzzle, per element (metres)
  muzzlePool: 3,
  muzzleSeconds: 0.07,
  muzzle: {
    none: { length: 2.2, thickness: 0.07, flare: 0.7 },
    fire: { length: 2.0, thickness: 0.2, flare: 1.3 },
    ice: { length: 4.2, thickness: 0.04, flare: 0.5 },
    lightning: { length: 3.4, thickness: 0.05, flare: 0.6 }
  } as Record<BladeElement, { length: number; thickness: number; flare: number }>,

  // lightning chain arcs (from my hit point to each chained head)
  arcPool: 4,
  arcSegments: 5,
  arcSeconds: 0.22,
  /** Re-jitter interval (s), sideways jitter as a fraction of the arc length (clamped to arcJitterMax m), thickness. */
  arcRejitter: 0.055,
  arcJitter: 0.14,
  arcJitterMax: 0.9,
  arcThickness: 0.08,
  /** A chained event is drawn from my last hit point only if that hit is younger than this (s, wall clock). */
  arcWindow: 1.2,

  // FOCUS mark (Phase 28): my 2nd / 3rd / 4th hit in a row on the same neck segment. Four pale bars, a bracket
  // around the contact point that closes onto it (hit = a point flash, focus = "locked on": a different SHAPE, not a
  // bigger flash). Start half-size = from + level * step (m), closes to `focusTo` in `focusSeconds`; bar length /
  // thickness (m). At 15 m (62 px per metre): 1.9 m bracket closing to 0.5 m, bars 37 x 4 px.
  focusPool: 2,
  focusFrom: 0.75,
  focusStep: 0.2,
  focusTo: 0.26,
  focusSeconds: 0.16,
  focusBar: 0.6,
  focusThickness: 0.07,
  /**
   * Phase 31b: the mark per focus level 1 / 2 / 3: half-size it closes to (m), bar thickness and length (m), emissive
   * of the opaque bars (pale at 1.2, white-hot at 2.2). `focusTo` / `focusBar` / `focusThickness` above are only
   * the defaults of an unused pool slot.
   */
  focusLevels: [
    { to: 0.34, thickness: 0.055, bar: 0.6, intensity: 1.1 },
    { to: 0.22, thickness: 0.075, bar: 0.48, intensity: 1.7 },
    { to: 0.12, thickness: 0.1, bar: 0.36, intensity: 2.2 }
  ],

  // frost crystals on slowed heads: `crystalsPerHead` spikes (the first `crystalsOnHead` on the head sphere, the
  // rest on top of the neck), box long axis = local Z pointing outwards.
  crystalHeads: 6,
  crystalsPerHead: 6,
  crystalsOnHead: 4,
  crystalLength: 1.3,
  crystalWidth: 0.24,
  /** Crystal centre sits at this fraction of pose.headRadius from the head centre (the rest sticks out). */
  crystalSeat: 0.7,
  crystalPop: 0.12,
  crystalMelt: 0.4
}

// ---------------------------------------------------------------------------
// Sword on the avatar. Hierarchy: anchor (AvatarAttach AAPT_RIGHT_HAND) -> rig (offset/rotation below) -> parts.
// Rig-local axes: the blade runs along +Y, the flat of the blade faces +-Z, the edge points +-X; the grip is
// centred on the rig origin.
// ASSUMPTION about the right-hand anchor: its local +Y runs from the wrist towards the fingers, so a sword held
// in the fist must be turned ~90 deg about X to stick out of the top of the fist (forward when the arm hangs).
// If the blade points along the arm / sideways / into the body in the Explorer, change `eulerDeg` only.
// ---------------------------------------------------------------------------
export const SWORD = {
  offset: { x: 0, y: 0.06, z: 0.02 } as V3,
  eulerDeg: { x: 90, y: 0, z: 0 } as V3,
  scale: 1,
  /**
   * Wind-up look of the rig per element (the POSE itself comes from the stance variant, see VARIANTS): at full
   * wind-up the rig is scaled by `grow` and the energy pieces (flames / crystals / arcs; the edge halo of the plain
   * sword) by `energy`. `snap` = share of the pose reached within `stanceSnapSeconds` of the click (the instant
   * answer to the input), the rest follows the wind-up. `jitterDeg` = random shake (fire rumble, storm crackle).
   */
  stance: {
    none: { grow: 1.1, energy: 2.2, snap: 0.6, jitterDeg: 0 },
    fire: { grow: 1.35, energy: 2.2, snap: 0.3, jitterDeg: 1.5 },
    ice: { grow: 1.0, energy: 1.5, snap: 0.8, jitterDeg: 0 },
    lightning: { grow: 1.12, energy: 1.9, snap: 0.85, jitterDeg: 7 }
  } as Record<BladeElement, { grow: number; energy: number; snap: number; jitterDeg: number }>,
  stanceSnapSeconds: 0.05,
  /** The pose melts away this fast when a wind-up is cancelled / interrupted (s), and a remote wind-up without a slash is dropped after the wind-up + this (s). */
  stanceDrop: 0.12,
  stanceHold: 0.35,
  /** Scale pulse when an essence was absorbed. Phase 32: 1.9 -> 1.5 (the flare below carries the beat; a x1.9 sword was "just bigger"). */
  absorbPulse: 1.5,
  absorbPulseSeconds: 0.6,
  /**
   * Phase 30 ABSORB FILL (my sword only, sword.ts): while I absorb, the orb's element climbs the blade from the guard
   * to the tip with the progress. `fillWide` = overlay width as a multiple of the blade width, `fillIntensity` =
   * emissive of the opaque overlay (<= 1.0 keeps the colour), `fillWhiten` = white mixed in. Pieces at the front:
   * fire = flame tongues flickering at the burning edge; frost = crystals that pop out as the frost passes them;
   * storm = arcs jumping along the filled part and down past the guard to the hand.
   */
  fill: true,
  fillWide: 1.5,
  fillIntensity: 1.0,
  fillWhiten: 0.15,
  fillPieces: 3,
  /** Phase 32: a bright star sprite riding the FRONT of the fill as it climbs (diameter in m; 0 = none = the Phase 31 fill). */
  fillFront: 0.24,
  /**
   * Phase 32 completion FLARE (my sword, on pulseSword): a soft line of light along the blade, `flareWide` m wide on
   * the first frame, thinning away in `flareSeconds`; its length = blade length x flareLong. flare false = none
   * (and absorbPulse 1.9 = the Phase 31 beat).
   */
  flare: true,
  flareWide: 0.34,
  flareLong: 1.3,
  flareSeconds: 0.45,
  /**
   * Phase 32 LIVING EDGE while my awakening is held (world.local.awaken): a soft glow line that breathes and flickers
   * along the blade (`edgeGlow` m wide) and `edgeRunners` element sparks (flame / glint / arc) that run from the guard
   * to the tip `edgeRunHz` times a second and leave the tip (`edgeSpark` m). livingEdge false = Phase 31 (the blade
   * and its pieces only get bigger).
   */
  livingEdge: true,
  edgeGlow: 0.15,
  edgeRunners: 3,
  edgeRunHz: 1.6,
  edgeSpark: 0.2,
  /** Remote players that get a sword (pool). */
  remotePool: 4,
  /** Blade length / width (m) per element, emissive intensity. */
  blade: {
    none: { length: 0.95, width: 0.085, intensity: 0.6 },
    fire: { length: 1.05, width: 0.15, intensity: 4.5 },
    ice: { length: 1.35, width: 0.06, intensity: 4 },
    lightning: { length: 1.12, width: 0.075, intensity: 5.5 }
  } as Record<BladeElement, { length: number; width: number; intensity: number }>
}

/** Where the absorb stream ends / the flourish happens: an estimate of my sword hand (the anchor cannot be read). */
export const HAND = { up: 1.0, forward: 0.25, right: 0.32 }

// ---------------------------------------------------------------------------
// Essence orbs + absorb
// ---------------------------------------------------------------------------
export const ORB = {
  pool: 14, // Phase 31b: 3 loose per element + one carried per player (4) = 13 at most
  // Phase 28: an orb is a small SCULPTURE per element, not a ball (orbs.ts): fire = small hot core with four flame
  // tongues circling and licking upwards; frost = a cluster of four slim crystals turning slowly round a tiny core;
  // storm = a sphere inside three fast thin arcs on tilted orbits. Opaque pieces, emissive <= 1.8. Whole orb about
  // 1.2 m across = 60 px at 18 m; the beacon needle finds it from further away.
  coreSize: 0.6,
  coreByElement: { fire: 0.5, ice: 0.3, lightning: 0.62 } as Record<string, number>,
  /** Orbit radius of the pieces (m), their length and width (m), turns per second. */
  bits: 4,
  bitOrbit: { fire: 0.4, ice: 0.26, lightning: 0.62 } as Record<string, number>,
  bitLength: { fire: 0.55, ice: 0.8, lightning: 0.7 } as Record<string, number>,
  bitWidth: { fire: 0.13, ice: 0.17, lightning: 0.045 } as Record<string, number>,
  bitSpin: { fire: 0.9, ice: 0.12, lightning: 2.6 } as Record<string, number>,
  /** Faint translucent shell (emissive <= 0.9): only a hint; it swells when the orb is under the crosshair. */
  haloSize: 1.35,
  /** Beacon: a thin OPAQUE needle standing on the orb (was a 10 m translucent pillar that cluttered the view). */
  pillarHeight: 2.6,
  pillarWidth: 0.07,
  /** Small glow on the floor under the orb. Kept well below every attack telegraph (those are >= 2 m and pulse). */
  ringSize: 1.0,
  /** Owned orb = "empty socket" where it will come back: faint bubble (diameter) + small ground ring (diameter). */
  socketSize: 0.8,
  socketRing: 1.3,
  bobHeight: 0.18,
  bobSpeed: 2.1,
  /** Seconds an orb takes to swell in when it appears, and how far it overshoots its size on the way (the flourish). */
  popSeconds: 0.45,
  popOvershoot: 0.35,

  // ---- Phase 30: THREE RELICS (orbs.ts; textured path only). false = the Phase 29 orb (pearl + four pieces). ----
  //  fire   MOLTEN HEART: a wobbling orange core, four flames licking UP round it (tall teardrop silhouette), three
  //         embers spiralling upwards and winking out, a warm glow under it.
  //  frost  CRYSTAL: a cube standing on its corner with a slim spire through it (a faceted gem, turning slowly), a soft
  //         glow inside, four small shards on a slow tilted orbit, pale mist pooling under it. Calm.
  //  storm  UNSTABLE CORE: a small core that jumps about and changes size, four arcs that fork OUT of it in new
  //         directions ~14 times a second with thin white branches at their ends (a spiky star). Restless.
  relics: true,
  /** Opaque extra pieces per orb (embers / spire + facets / branches) and their emissive (<= 1.0 keeps the colour). */
  extras: 3,
  extraIntensity: 1.0,
  /** fire: ember orbit radius (m), rise height (m), seconds per rise, cube size (m); core wobble (0..1). */
  emberOrbit: 0.42,
  emberRise: 1.1,
  emberSeconds: 1.3,
  emberSize: 0.07,
  moltenWobble: 0.14,
  /** frost: gem edge (m), spire width / height as multiples of it, turns per second, shard orbit (m) and its tilt (deg). */
  gemSize: 0.34,
  spireWide: 0.42,
  spireHigh: 2.3,
  gemSpin: 0.1,
  shardOrbit: 0.6,
  shardTilt: 22,
  /** storm: seconds between re-forks, arc length range (m), core jump (m), branch length (m) / thickness (m). */
  forkEvery: 0.07,
  forkMin: 0.35,
  forkMax: 0.95,
  coreJump: 0.07,
  branchLength: 0.34,
  branchWidth: 0.028,
  /** Soft sprite under the relic: diameter (m) and alpha per element (fire: heat glow, frost: mist, storm: none). */
  mistSize: { fire: 1.1, ice: 1.7, lightning: 0 } as Record<string, number>,
  mistAlpha: { fire: 0.35, ice: 0.3, lightning: 0 } as Record<string, number>,

  // ---- Phase 32: A PIECE OF THE BOSS'S POWER (orbs.ts; needs relics + VFX.textured). power false = the Phase 31 relics. ----
  // Layers per orb: core / inner motion / outer motion / soft glow on the floor. Colours = VFX.essenceHue (saturated).
  //  fire   MOLTEN HEART: a red-orange core that BEATS (lub-dub) under four dark crust plates that lift on every
  //         beat, three tall flame sprites licking up round it + a yellow one in front, embers rising. Teardrop, ~1.6 m.
  //  frost  CRYSTAL CLUSTER: six pointed two-tone crystal blades (the tallest 1.3 m) round a gem, turning slowly as one
  //         piece, glints on the tips, cold mist puffs sinking off it to the floor. Spiky star, ~1.7 m.
  //  storm  CAGED CORE: a violet core that jumps about inside a cage of three ring sprites turning on different axes
  //         (a gyroscope, 1.3 m), four arcs jumping from the core to the cage ~14 times a second, sparks where they hit.
  // Under my crosshair and in range ("take me"): it swells, its motion speeds up (the heart races, the cage spins),
  // and the floor ring runs INWARDS in pulses.
  power: true,
  /** Sets of Phase 32 pieces (one per LOOSE orb; an orb that gets none is drawn as a Phase 31 relic). */
  powerPool: 10,
  /** Size factor of the whole sculpture, and emissive of its opaque pieces (saturated hues keep their colour up to ~1.4). */
  powerSize: 1,
  powerIntensity: 1.2,
  /** Alpha of the soft camera-facing aura in the new look (Phase 31: 0.6; lower = the shapes read, no glare at 2 m). */
  auraAlpha: 0.4,
  /** Soft glow lying on the floor under the orb: diameter (m), alpha (0 = none). */
  groundSize: 2.3,
  groundAlpha: 0.38,
  /** "Take me" (aimed + in range): size factor, speed factor of every motion, inward floor-ring pulses per second. */
  callSize: 1.14,
  callSpeed: 2.4,
  callRingHz: 2.2,
  /** Share of its size the orb has lost when the absorb completes (Phase 31: 0.7); it collapses faster towards the end. */
  collapse: 0.9,
  /** fire: core diameter (m), seconds per heartbeat, swell of the beat (0..1), flame heights (m) and width (m). */
  heartSize: 0.52,
  beatSeconds: 1.05,
  heartBeat: 0.2,
  /** fire: the four dark crust plates on the core (false = a bare molten core, if they read as boxes). */
  crust: false, // Phase 33: the dark plates read as black boxes near the camera (seen in the Explorer)
  flameHigh: [1.3, 1.0, 1.12, 0.72],
  flameWide: 0.62,
  /** frost: true = pointed crystals (a cube on its corner stretched along the blade); false = square sticks (if the pointed ones render skewed). */
  pointed: true,
  /** frost: size factor of the blade cluster; mist puffs: seconds per fall, fall (m), size (m), alpha. */
  clusterSize: 1,
  fogSeconds: 2.6,
  fogFall: 1.25,
  fogSize: 1.0,
  fogAlpha: 0.32,
  /** storm: cage diameter (m), arc sprite width (m). */
  cageSize: 1.3,
  cageArcWidth: 0.075
}

export const ABSORB = {
  /** Max distance chest -> orb (m), and max distance of the crosshair ray from the orb centre (m). */
  range: 7.5,
  aimRadius: 1.6,
  /** While already absorbing the limits are relaxed to these, so small movements do not cancel. */
  keepRange: 9.5,
  keepAimRadius: 2.6,
  seconds: 1.0,
  /**
   * LMB held from a slash and the crosshair then rests on an orb for this long -> absorb starts without a new
   * press (slashing pauses while the crosshair is on an orb in range).
   */
  holdDwell: 0.25,
  /** After the absorb intent: how long to wait for the host's answer before giving up silently. */
  answerTimeout: 1.6,
  streamPieces: 12,
  /** Stream piece travel time orb -> sword (s) and the spiral radius (m). */
  streamSeconds: 0.38,
  streamSwirl: 0.28,
  loopVolume: 0.6,

  // ---- Phase 30: absorb STANCE + TRANSFER (rules / timing above are unchanged) ----
  /** The avatar turns to the orb ONCE when the absorb starts (same facing call as an attack; skipped while I move faster than STANCE.faceSettleSpeed or am in the air). */
  face: true,
  /**
   * Absorb pose: OUR clip CLIPS.absorb (upper body, one-shot, 1.4 s: reach out, hold, thrust the blade up at 1.0 s).
   * A cancelled / denied / timed-out absorb stops it at once (stopEmote). false = no pose. If the clip is refused
   * the built-in `emoteFallback` plays instead ('' = none).
   */
  emote: true,
  emoteFallback: 'fistpump_short',
  /** The stream ends at the BLADE: this far above the estimated sword hand (m). */
  bladeUp: 0.45,
  /** Charge at the blade: a star + glow that grow with the progress (diameters in m at progress 0 -> 1). */
  chargeFrom: 0.25,
  chargeTo: 0.85,
  /** Every `ribbonEvery`-th stream piece is drawn `ribbonK` times bigger (a pulse travelling down the stream). */
  ribbonEvery: 4,
  ribbonK: 1.8,
  /** Completion burst at the blade (only on `essenceAbsorbed`): ring + star open to these diameters (m) in `burstSeconds`. */
  burstRing: 2.2,
  burstStar: 1.5,
  burstSeconds: 0.38,

  // ---- Phase 32: AN AWAKENING IN ONE SECOND (orbs.ts / sword.ts; every rule and timing above is unchanged) ----
  /** Ribbons of energy orb -> blade (0 = none: the Phase 31 motes only) and segments per ribbon. */
  ribbons: 2,
  ribbonSegments: 6,
  /** Share of the absorb after which the ribbons have reached the blade; helix radius (m), turns, turn speed (rad/s), arch (m), width (m). */
  ribbonReach: 0.16,
  ribbonSwirl: 0.3,
  ribbonTurns: 1.25,
  ribbonSpin: 7,
  ribbonLift: 0.3,
  ribbonWidth: 0.05,
  /** Motes ACCELERATE towards the blade: position = phase ^ this (1 = Phase 31, even speed). */
  streamAccel: 1.9,
  /** White mixed into the star motes / the charge star at the blade (Phase 31: 0.6 / 0.55: frost and storm went white). */
  moteWhiten: 0.25,
  chargeWhiten: 0.3,
  /** Completion beat (only on `essenceAbsorbed`). beat false = the Phase 31 burst (camera-facing ring burstRing + star burstStar). */
  beat: true,
  /** A flat ring snapping outwards round me: end diameter (m), seconds, height above my feet (m), alpha. */
  beatRing: 2.8,
  beatRingSeconds: 0.28,
  beatRingUp: 0.95,
  beatRingAlpha: 0.85,
  /** Star at the blade: diameter (m) on the first frame (it shrinks away in burstSeconds). */
  beatStar: 1.0,
  /** Motes rising round me: count (pool), seconds, rise (m), start radius (m), diameter (m). */
  beatMotes: 8,
  beatMoteSeconds: 0.8,
  beatMoteRise: 1.5,
  beatMoteRadius: 0.5,
  beatMoteSize: 0.2
}

// ---------------------------------------------------------------------------
// Phase 31 (Agent P): awakened slash, intercept, the heart rite, the essence heal.
// ---------------------------------------------------------------------------
/**
 * AWAKENED SLASH: the one empowered slash after a FIRST essence (host rule: x BAL.awakenMult on its first hit).
 * Client side it is only bigger and louder: no extra range, no extra pierce, the same hit radius.
 */
export const AWAKEN = {
  /** false = no client-side awakening at all (no `aw` on intents, world.local.awaken stays 'none'). */
  on: true,
  /** Width / height factor of the wave (it never grows TOWARDS the shooter: see `depthFrom`), reached after `swellOver` metres of flight. */
  size: 1.5,
  swellOver: 3.5,
  /**
   * The wave's depth (its tips and trails hang back towards the shooter = towards the third-person camera) keeps
   * factor 1 until the apex is `depthFrom` metres away, and reaches `size` at `depthFull` metres.
   */
  depthFrom: 5,
  depthFull: 11,
  /** Leading crescent in front of the apex (away from the camera): metres ahead, size factor of the back plane, alpha. */
  leadAhead: 0.55,
  leadSize: 1.22,
  leadAlpha: 0.55,
  /** Star on the apex: diameter as a fraction of the wave's width, clamped to these metres. */
  star: 0.42,
  starMin: 0.7,
  starMax: 1.2,
  /** Seconds between sparks thrown off the flying wave (0 = none). */
  sparkEvery: 0.04,
  /** Release layer on top of the blade's own slash sound: existing clips, pitched. */
  sound: 'hydra/hit_heavy',
  soundVolume: 0.75,
  soundPitch: 1.45,
  sound2: 'hydra/absorb_done',
  sound2Volume: 0.6,
  sound2Pitch: 1.5,
  /** The blade holds the charge: the energy pieces breathe between these factors, `pulseHz` times a second; rig scale factor. */
  bladeFrom: 1.35,
  bladeTo: 2.1,
  pulseHz: 2.2,
  bladeGrow: 1.14,
  /** The translucent edge halo widens between these factors (never wider than edgeMax metres); the tip diamond swells between these. */
  edgeFrom: 1.3,
  edgeTo: 2.0,
  edgeMax: 0.5,
  tipFrom: 1.4,
  tipTo: 2.4,
  /** Seconds between small sparks at the charged blade (0 = none). */
  moteEvery: 0, // Phase 32: 0.22 -> 0 (the kit cubes read as white boxes round the player; index.ts awakenTick returns early at <= 0)
  /** `headHit.awakened` (mine): contact flash factor, sparks, the deep hit layer. */
  hitFactor: 1.7,
  hitSparks: 16,
  hitVolume: 1,
  hitPitch: 0.72,
  /** Cosmetic copies of other players' awakened slashes are drawn bigger too. OFF: P6 was dropped in Phase 31b (not looked at in the Explorer). */
  remote: false
}

/**
 * Phase 31b TARGET CULL (slash.ts collectTargets): with up to 48 living heads and ~100 head records only the necks /
 * trunks / stumps near a line of interest (the crosshair ray, the remaining path of each flying slash) become
 * targets. `pad` must cover the widest slash hit radius (fire 1.15) and AIM.rayInflate. on = false: every record
 * counts, as before Phase 31b.
 */
export const CULL = {
  on: true,
  /** Length of the crosshair ray (m): longer than the arena diagonal. */
  rayLength: 90,
  pad: 1.6
}

/** INTERCEPT: my slash cuts a fire bomb / an ice shard out of the air (state.projectiles). */
export const INTERCEPT = {
  /** false = slashes ignore projectiles. */
  on: true,
  /** Added to slash radius + projectile radius (m): generous on purpose. */
  pad: 0.35,
  /** The crosshair ray converges the slash on a projectile it passes within radius + this (m). */
  aimInflate: 0.5,
  /**
   * Local confirmation. `flash` = size of the contact flash in units of a plain hit (the element's own size factor is
   * divided out) at `flashFullAt` metres or more from me; nearer it shrinks linearly, never below `flashNear` x that.
   */
  flash: 1.3,
  flashFullAt: 12,
  flashNear: 0.4,
  sparks: 9,
  sound: 'hydra/hit_confirm',
  volume: 0.95,
  pitch: 1.75,
  /** Second layer, off: world/fx plays the slice + fizzle of the `projectileCut` event for everybody (me included). */
  sound2: 'hydra/ice_shatter',
  sound2Volume: 0,
  sound2Pitch: 1.5
}

/** HEART RITE: the finale is not an aim test. */
export const HEARTP = {
  /** Hit sphere of the heart for my slashes = HYDRA.heartRadius x this. */
  radiusScale: 1.5,
  /** true = in the HEART phase the dead trunks stop nothing (a slash passes through them to the heart). */
  ignoreTrunks: true,
  /**
   * In the HEART phase, when MY blade can still set a seal and the crosshair is on the heart, an orb that only
   * stands near the line of sight does not turn the click into an absorb: the crosshair ray must pass within this
   * many metres of the orb's centre (normal rule: ABSORB.aimRadius).
   */
  orbTight: 0.75,
  /** `heartStruck` by me: flash factor, sparks. */
  struckFactor: 2.0,
  struckSparks: 26,
  struckSound: 'hydra/hit_heavy',
  struckVolume: 1,
  struckPitch: 0.62,
  /** A strike that does nothing (plain blade / that seal is set): dull clank. */
  dullVolume: 0.95,
  dullPitch: 0.7
}

/** ESSENCE HEAL (essenceAbsorbed.heal > 0): motes rising round the avatar + a thin ring climbing it. */
export const HEAL = {
  on: true,
  /** Effects that can run at once (mine + other players'). */
  pool: 2,
  motes: 9,
  seconds: 1.25,
  /** Helix radius (m), rise (m), turns over the life; mote diameter (m). Small: it is 2.6 m from my camera. */
  radius: 0.55,
  rise: 2.1,
  turns: 1.4,
  moteSize: 0.2,
  /** Thin flat ring climbing from the knees to above the head (diameter in m, alpha). false = motes only. */
  ring: true,
  ringSize: 1.15,
  ringAlpha: 0.6,
  /** Phase 32: white mixed into the star motes / the other motes / the ring (Phase 31: 0.5 / 0.15 / 0.2 = a white ring for frost). Colours = VFX.essenceHue. */
  whiten: [0.25, 0, 0],
  /** Factor on everything for somebody else's heal. */
  remoteScale: 0.75,
  sound: 'hydra/respawn',
  volume: 0.8,
  pitch: 1.3,
  remoteVolume: 0.5
}
