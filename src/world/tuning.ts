// HYDRA - Agent E tunables (arena layout mirror, lights, fx, audio levels).

/** Mirror of COVER in modeling/scripts/arena_build.py: x, z, yaw (Blender degrees, CCW from above), length, depth, height. */
export const COVER: [number, number, number, number, number, number][] = [
  [8.0, 14.0, 20, 3.4, 1.3, 1.15],
  [40.0, 14.0, -20, 3.4, 1.3, 1.15],
  [7.0, 29.0, 80, 3.0, 1.3, 1.25],
  [41.0, 29.0, -80, 3.0, 1.3, 1.25],
  [15.0, 4.6, 8, 2.8, 1.2, 1.05],
  [33.0, 4.6, -8, 2.8, 1.2, 1.05]
]
/** Mirror of BRAZIERS (x, z). The last two are the big ones at the moon gate. */
export const BRAZIERS: [number, number][] = [
  [4.3, 8.0],
  [43.7, 8.0],
  [4.3, 21.5],
  [43.7, 21.5],
  [4.3, 37.0],
  [43.7, 37.0],
  [14.5, 43.2],
  [33.5, 43.2]
]
/**
 * Braziers that carry a real point light (indices into BRAZIERS). Phase 26: only the two at the spawn and the two at
 * the gate; the two beside the hydra gave their LightSources to the pale side rims (RIMS) so the body is lit from
 * every side whichever way it turns.
 */
export const LIT_BRAZIERS = [0, 1, 6, 7]
/** Pale rim lights east and west of the hydra (x, y, z). With the moon (north) and the fill (south) = light from 4 sides. */
export const RIMS: [number, number, number][] = [
  [6.5, 8.5, 31.0],
  [41.5, 8.5, 31.0]
]

export const WALLS = {
  /** Inner face of the invisible perimeter colliders, metres from the scene edge (north is deeper: the moon gate). */
  inset: 2.9,
  insetNorth: 4.0,
  height: 24
}

/**
 * LightSource budget (10): 4 braziers (warm) + gate moon + 2 rims (cool) + fill/mood = 8 here, + 2 pooled event flashes in fx.ts.
 * Candela. Phase 25 read as dark purple on dark purple with a black hydra, so the pale lights roughly doubled.
 */
export const LIGHT = {
  brazier: 30000,
  brazierRange: 20,
  /** Torch behaviour by danger 0 / 1 / 2: depth of the flicker (0..1) and overall level. Danger 1 gutters, 2 burns low. */
  brazierFlicker: [0.14, 0.42, 0.25],
  brazierLevel: [1, 0.85, 0.55],
  /**
   * Pale light over the hydra. Phase 31b (the gate rendered as an almost pure white wall): this light stood 5 m in
   * front of the pale gate doors (24, 12, 41.5) - the doors (albedo ~0.5) got 1.7 - 4.6 times the light the dark hydra
   * got. Now it hangs high over the hydra's back, 12.6 m from the doors. Light arriving (candela / d^2 x cos, same
   * intensity 120000), old -> new:
   *   gate doors, middle (y 7)   1680 -> 360   (1 / 4.7)        gate doors, top (y 13)   4600 -> 650   (1 / 7)
   *   hydra's back (24, 5, 33)    990 -> 830   (-16 %)          heads up (24, 9, 29)      730 -> 1350  (+85 %)
   * So the gate drops to moonlit slate-blue stone (still the lighter backdrop: about 2 x the hydra's lit edge instead
   * of 10 - 30 x), and the hydra is lit from above / behind as before - not left in a black hole. The rims (RIMS)
   * are untouched. Still too bright: lower `moonPos` z (further south) or `moon`. Hydra too dark: raise `moon`
   * (the gate follows at only ~1 / 3 of the hydra's gain per step) or bring `moonPos` y down to 15.
   */
  moon: 120000,
  moonRange: 36,
  moonPos: [24, 17, 34],
  /** Level of the two torches beside the gate (BRAZIERS 6 / 7; 3.5 m from its pale pylons) relative to the spawn torches. */
  gateBrazier: 0.85,
  /** Pale side rims (RIMS). */
  rim: 80000,
  rimRange: 30,
  /** Overhead fill south of the hydra (its usual front): pale at danger 0, turns with the danger level 0 / 1 / 2. */
  mood: [40000, 34000, 30000],
  /** Steady warm fill while the heart is exposed (the seal holds). */
  heart: 52000,
  moodRange: 46,
  /** Slow gold light of the victory (reached after victorySwell seconds). */
  victory: 90000,
  victorySwell: 3.0,
  flash: 160000,
  flashRange: 26
}

/**
 * Phase 30: HEART and VICTORY are read around the heart, not around the sanctuary. No extra LightSource: the overhead
 * fill (the "mood" light) leaves its place south of the hydra and becomes a close warm light in front of / above the
 * heart (wherever the body stands and faces: pose.heartPos + bodyFacing), while the torches and the pale lights dim.
 * On victory the same light rises and widens into the gold wash over the fallen hydra.
 * `enabled: false` = the Phase 28 behaviour (fill stays overhead, nothing dims).
 */
export const HEART_FOCUS = {
  enabled: true,
  /** Seconds to blend in (HEART begins) and out (a new fight begins). */
  fade: 1.4,
  /** Light position relative to the heart: metres in front of the chest (along the body's facing) and above it. */
  front: 4.2,
  up: 2.6,
  /** Candela / range / colour of the heart light. Close to the chest: far less than the overhead fill needs. */
  intensity: 15000,
  range: 15,
  color: [1, 0.8, 0.62],
  /** Level of the torches and of the pale lights (moon gate + rims) while the heart is exposed. */
  dimBrazier: 0.4,
  dimPale: 0.38,
  /** VICTORY: the light rises to this offset and becomes the gold wash; torches / pale lights come back to these levels. */
  victoryFront: 6.5,
  victoryUp: 8.5,
  victoryIntensity: 78000, // Phase 32: 60000 -> 78000 (the body is the subject of the victory picture)
  victoryRange: 34,
  victoryBrazier: 0.7,
  victoryPale: 0.6
}

/** World fx sizes. Translucent shapes are kept small on purpose: big ones white-out the Explorer camera. */
export const FX = {
  /** A translucent flash sphere is never larger than this fraction of its distance to the camera. */
  flashMaxOfDistance: 0.3,
  flashMaxSize: 3.2,
  /** Seal column: short, narrow, coloured. Not drawn at all when the camera is closer than pillarMinDistance. */
  pillarHeight: 4.5,
  pillarWidth: 0.28,
  pillarMinDistance: 5,
  /** Seconds between footfalls while the body turns. */
  stepEvery: 0.46,
  /** Seconds between footfalls while the body walks (Phase 27 bodyMove): slower, heavier. */
  walkStepEvery: 0.55
}

export const AUDIO = {
  music: { lobby: 0.22, fight: 0.34, high: 0.4, heart: 0.24 },
  /** Seconds a danger level must hold before the music follows it. */
  musicHold: 1.2,
  /** Phase 31: seconds the danger must stay at 0 before the battle music steps DOWN again (music_high -> music_mid). */
  musicCalmHold: 8,
  /** Phase 31: seconds before the hydra/danger sting (and the roar / red flash of level 2) may play again for the same level. */
  dangerStingGap: 14,
  /** Head lands this long after `headSevered` (Agent A keeps the same duration). */
  thudDelay: 0.9,
  /** Volumes of the melee tells / strikes and of the body's footfalls (positional). */
  tell: 0.9,
  strike: 1,
  step: 0.85,
  /** Footfalls of the walking body (hydra/body_walk, positional). */
  walk: 0.95
}

/**
 * Phase 31b: `headMilestone` - the battle reached 12 / 24 / 48 / 96 living heads for the first time. Never a defeat:
 * the hydra shows off. Index = position in RULES.milestones. fx.ts stages it (the old overload beat without the
 * defeat: hydra/overload, the heads flare in turn, every head roars - deeper each time - one red light pop and the
 * sky leaning red for a moment); audioDirector.ts steps the drums up for as long as that many heads live.
 */
export const MILESTONE = {
  enabled: true,
  /** Pitch of hydra/overload and of the roars per milestone (lower = bigger). */
  pitch: [0.95, 0.86, 0.77, 0.68],
  /** How far the sky leans to deep red (0..1) and for how long (one soft pulse). */
  sky: [0.3, 0.38, 0.46, 0.54],
  skySeconds: 1.6,
  skyColor: [0.95, 0.16, 0.1],
  /** Heads that flare one after the other (the glow pool is small) and the seconds between two of them. */
  flareHeads: 8,
  flareGap: 0.09,
  /** The roar of every head comes this long after the event. */
  roarAt: 0.85,
  /**
   * 48 and 96 are the top of the mountain (index >= `summitFrom`): on top of the beat above, the sanctuary itself
   * answers - the stone rumble of the awakening (hydra/awaken, pitched down), the gong of the broken seal
   * (hydra/first_split), all four feet come down with dust, a SECOND roar of every head `summitRoarGap` s after the
   * first (lower again) with a second lean of the sky, and stones rain around the dais. All one-shots.
   */
  summitFrom: 2,
  summitRoarGap: 1.5,
  summitSky: [0, 0, 0.5, 0.62],
  /**
   * The music one step up per milestone, for as long as at least that many heads LIVE (it steps down again below
   * `stepDown` x the milestone). Index = milestones reached (0..4): step 1 (12 heads) = the danger drums louder,
   * step 2 (24) = a second, faster drum layer on top (the same loop at `layer2Pitch`: 1.5 = three against two),
   * step 3 (48) = that layer louder, step 4 (96) = it runs at double time.
   */
  stepDown: 0.75,
  layerVolume: [0.3, 0.38, 0.38, 0.4, 0.42],
  layer2Volume: [0, 0, 0.24, 0.32, 0.38],
  layer2Pitch: [1.5, 1.5, 1.5, 1.5, 2]
}

/**
 * Phase 28: the sanctuary's sky. Skybox / Sun / EnvironmentFog on the root entity (desktop Explorer; ignored on mobile).
 * A cool slate night without purple, so the storm head (violet) and the dark body separate from it; the horizon is the
 * lightest part of the sky (the heads rise above the gate and need something lighter behind them). The sky colours are
 * also the ambient light. Set `enabled` false to fall back to the default night of scene.json's fixedTime.
 */
export const SKY = {
  enabled: true,
  zenith: [0.11, 0.14, 0.22],
  horizon: [0.34, 0.4, 0.52],
  nadir: [0.16, 0.17, 0.2],
  cloudOpacity: 0.3,
  cloudColor: [0.2, 0.24, 0.32],
  stars: 2.2,
  /** Moon: cool, from behind the gate and high (the direction the light travels), so the hydra has a back rim. */
  moonColor: [0.62, 0.74, 1],
  moonIntensity: 2.4, // main agent: the first values left the floor and the creature almost black in the Explorer
  moonDirection: [0.3, -1, -0.45],
  fogColor: [0.11, 0.14, 0.19],
  /** 1 - e^(-density * distance): 0.004 = about 15 % at 40 m (a little depth, the gate stays clear). */
  fogDensity: 0.004
}

/**
 * Phase 31 (W0): the 12 curse stones = the head counter in the world. Each is a small tapered crystal on a dark plinth
 * (never a cube, never pure black, never white). A lit stone = one living head, in THAT head's element, grouped fire /
 * frost / storm; a stone that pulses dimly = a head an unsealed stump is about to grow; the rest are dark slate with a
 * faint cool glow. All opaque: saturated colours at moderate emissive keep their colour in the Explorer (pale colours
 * above ~1.4 and anything translucent above ~0.9 turn white). No gold here: gold is the colour of seals.
 */
export const STONES = {
  /** Opaque emissive colour of a lit stone per element (more saturated than ELEMENT_COLOR on purpose) and its intensity. */
  fire: [1, 0.26, 0.05],
  ice: [0.1, 0.58, 1],
  lightning: [0.6, 0.22, 1],
  litEmissive: 1.1,
  /** Albedo of a lit / coming stone = its colour x this (a full-bright albedo under the pale point lights washes out). */
  litAlbedo: 0.55,
  /** A head that is coming (pending stump): same colour, dimmer, and the stone pulses in height. */
  comingEmissive: 0.5,
  comingAlbedo: 0.38,
  /** Unlit: dark slate that is still visible, with a faint cool glow inside. */
  darkAlbedo: [0.17, 0.19, 0.24],
  darkGlow: [0.25, 0.42, 0.62],
  darkEmissive: 0.22,
  /** Phase 31b: always 12 stones, whatever RULES.maxHeads is (the ring shows min(living heads, 12)). */
  count: 12,
  /** `headMilestone` (12 / 24 / 48 / 96 living heads): every lit stone flares for this long - emissive, and how far it leaps (share of its height). */
  flareSeconds: 2.4,
  flareEmissive: 1.6,
  flareHeight: 0.45,
  /** Crystal: width / depth (m) and height by state (m; each stone varies by -12 % .. +15 %), top radius as a share of the bottom. */
  width: 0.36,
  depth: 0.27,
  taper: 0.22,
  heightDark: 0.62,
  heightComing: 0.85,
  heightLit: 1.08,
  /** Plinth under each crystal (dark stone, rotated 45 degrees): side / height (m). */
  plinth: 0.56,
  plinthHeight: 0.13,
  /** Lit stones breathe in height at danger 1 / 2: depth (share of the height) and speed (rad/s). 0.9 Hz at most. */
  dangerPulse: [0, 0.06, 0.1],
  dangerRate: [0, 3.2, 5.6]
}

/**
 * Phase 31 (W1): the heart rite in the world. Floor sigils under the three rite orbs (rite.ts, from STATE), the
 * reactions to heartStruck / heartResisted (fx.ts). `enabled: false` = none of it (the Phase 30 heart phase).
 */
export const RITE = {
  enabled: true,
  /** Floor sigil: radius of its ring (m), width / height of the bars that draw the element's shape, their emissive (opaque). */
  sigilRadius: 1.75,
  sigilBar: 0.1,
  sigilBarHeight: 0.035,
  sigilEmissive: 1.1,
  sigilY: 0.09,
  /** Seconds to open under an orb / to close when the orb is taken or its seal is set. */
  sigilIn: 0.5,
  sigilOut: 0.3,
  /** Heartbeat (hydra/heart_beat): seconds between beats and pitch with 0 / 1 / 2 seals set. */
  beatEvery: [0.95, 0.72, 0.52],
  beatPitch: [1, 1.08, 1.18],
  /** heartStruck: radius of the floor shock ring for seal 1 / 2 / 3, how far the sky leans to the element's colour (0..1) and for how long. */
  shockRadius: [10, 13, 16],
  skyPulse: 0.4,
  skyPulseSeconds: 0.9,
  /** The gold ring of "sealed" (the same shape as on a stump) also closes on the heart. */
  goldRing: true
}

/**
 * Phase 31 (W2): the finale, seconds after `victory` (everything is over before HYDRA.finaleSeconds = 6):
 *   0.0  the last cut on the heart, the three colours rush into it     burstAt  the white-gold burst (hydra/release)
 *   stingAt  the victory theme     dawnAt .. dawnAt + dawnSeconds  the night breaks (DAWN below), hydra/dawn
 *   embers rise from burstAt for as long as the scene stays in VICTORY.
 * `enabled: false` = the Phase 30 victory (burst at once, the night stays).
 */
export const FINALE = {
  enabled: true,
  burstAt: 1.25, // = hydra/viewConfig VIEW.finaleBurstAt: the heart itself bursts then (was 0.85)
  stingAt: 1.25,
  dawnAt: 1.3,
  dawnSeconds: 4.3,
  /** Seconds to fall back to the night when the scene leaves VICTORY (FIGHT AGAIN, lobby). */
  nightSeconds: 0.9,
  /** White-gold lean of the sky at the burst (0..1) and its length. */
  burstSky: 0.7,
  burstSkySeconds: 1.2,
  /** Rising embers: pool size, per second during the finale / afterwards (behind the result card), size (m), rise (m/s), life (s). */
  embers: 40,
  embersPerSecond: 10,
  embersLater: 4,
  emberSize: [0.14, 0.3],
  emberRise: [0.9, 2.3],
  emberLife: [3, 4.6],
  /** hydra/dawn volume (it plays under the victory theme). */
  dawnVolume: 0.9
}

/**
 * Phase 31 (W2): the clear dawn the storm night (SKY) turns into. Same fields as SKY; the horizon warms first, the
 * zenith follows, the stars go out early. The light now comes from the south-east at about 37 degrees: it falls on the
 * south face of the gate (dark slate during the fight: now it lights up warm) and on the fallen hydra as seen from the
 * spawn side. Everything returns to SKY when the scene leaves VICTORY.
 * `enabled: false` = the sky never changes (the pulses of the rite and of the burst still happen).
 */
export const DAWN = {
  enabled: true,
  zenith: [0.27, 0.43, 0.72],
  horizon: [1, 0.7, 0.44],
  nadir: [0.36, 0.31, 0.3],
  cloudOpacity: 0.24,
  cloudColor: [1, 0.76, 0.62],
  stars: 0,
  sunColor: [1, 0.86, 0.62],
  sunIntensity: 3.4,
  // Phase 32 (owner: nothing may pull the eye off the fallen boss): the dawn now rises BEHIND the gate. The light travels
  // south, so the gate's face towards the players stays in shade (a dark silhouette under the bright sky) and the
  // fallen hydra, lit by the gold wash (HEART_FOCUS.victory*), is the brightest thing in front of it.
  // Before: [-0.66, -0.6, 0.45] (from the south-east: it lit the gate's face and made it the brightest object).
  sunDirection: [0.25, -0.38, -0.89],
  fogColor: [0.92, 0.68, 0.5],
  fogDensity: 0.006,
  /** Point lights under the dawn: the torches pale, the pale gate / rim lights turn warm and step back (the sky lights the place now). */
  brazier: 0.3,
  pale: 0.55,
  lightColor: [1, 0.84, 0.6]
}

/** Phase 28: the seal's lines (arena_seal_calm / _bright / _unstable.glb, one shown at a time; changed on state change). */
export const SEAL = {
  /** Seconds the seal flares on the first split of a session. */
  firstSplitPulse: 1.6,
  /** Danger 1: the lines drop out for `flickerOff` s about every `flickerEvery` s (well under 3 flashes / s). */
  flickerEvery: 1.7,
  flickerOff: 0.22,
  /** Danger 2: seconds unstable / seconds calm (one slow restrained beat). */
  unstableOn: 0.7,
  unstableOff: 0.6,
  /** Victory: seconds of the bright flare before the seal rests in calm gold. */
  victoryBright: 1.8,
  /** Phase 30: the seal's look while the heart is exposed. 'calm' leaves the brightest thing on screen to the heart ('bright' = Phase 28). */
  heartLook: 'calm' as 'calm' | 'bright'
}
