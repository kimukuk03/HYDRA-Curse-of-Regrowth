// HYDRA - shared layout and rule constants. OWNER: main agent only.
// Agent-private tunables (attack numbers, slash speed, UI sizes, ...) live in the agent's own folder.
import type { Element, V3 } from './types'

/** Debug hooks / keys (1-4) and the `globalThis.__hydra` test handle. Turn off for release. */
export const DEBUG = false

/** 3 x 3 parcels = 48 x 48 m. +Z is north. The hydra sits north of the centre and faces south (-Z). */
export const ARENA = {
  size: 48,
  cx: 24,
  cz: 24,
  floorY: 0,
  /** Players, fallen heads and orbs stay inside this margin from the scene edge. */
  margin: 3,
  spawn: { x: 24, y: 0.2, z: 7 } as V3,
  spawnLookAt: { x: 24, y: 7, z: 27 } as V3,
  /** Where dead players wait in multiplayer (inside the arena, far from the hydra). */
  graveyard: { x: 24, y: 0.2, z: 4 } as V3
}

export const HYDRA = {
  /** Body centre on the ground. Body is ~13 m long (Z) and ~8 m wide (X); nobody can walk through it. */
  body: { x: 24, y: 0, z: 31 } as V3,
  bodyRadiusX: 4.5,
  bodyRadiusZ: 7,
  /** Unit vector the hydra faces (towards the spawn). */
  facing: { x: 0, y: 0, z: -1 } as V3,
  /** Neck roots (shoulders) of the three originals, by head id 1..3, and their growth directions (normalised in code). */
  roots: {
    // Phase 26: lower and WIDE. Fire sweeps out to the hydra's right (-X), ice reaches forward, lightning to +X.
    // Phase 32 (owner, after playing): the original necks were so long and steep (frost head ~10 m up, 12 m in front of
    // the body) that the player looked at the sky and lost the floor. Shorter (NECK.length0 7.6 -> 5.4) and flatter:
    // rest heights are now ~5.3 m (fire, storm) and ~7.1 m (frost); a W-shaped silhouette that fits one screen with the
    // floor in it. Before: dir (-0.8, 0.62, -0.3) / (0, 0.85, -0.55) / (0.8, 0.62, -0.3).
    1: { root: { x: 20.7, y: 3.7, z: 27.4 }, dir: { x: -0.82, y: 0.44, z: -0.36 }, element: 'fire' as Element },
    2: { root: { x: 24.0, y: 4.5, z: 26.0 }, dir: { x: 0.0, y: 0.62, z: -0.78 }, element: 'ice' as Element },
    3: { root: { x: 27.3, y: 3.7, z: 27.4 }, dir: { x: 0.82, y: 0.44, z: -0.36 }, element: 'lightning' as Element }
  } as Record<number, { root: V3; dir: V3; element: Element }>,
  /** Cursed heart: appears on the chest when every head is gone. */
  heart: { x: 24, y: 3.6, z: 25.2 } as V3,
  heartRadius: 1.5,
  /**
   * Phase 31 HEART RITE: when the heart is exposed the host clears every loose orb and sets one essence of each
   * element that is still needed on an arc in front of the heart (WORLD: heart + facing * (forward - |i - 1| * arc)
   * + side * (i - 1) * spread, i = index in ELEMENTS, clamped into the arena). A needed element whose orbs are all
   * carried for respawnAfter seconds gets a spare one (nobody can lock the others out).
   */
  rite: { forward: 9, spread: 5.5, arc: 1.5, respawnAfter: 6 },
  /** Phase 31: length of the victory finale in the world (heart destruction, the curse lifting). The result card appears after it. */
  finaleSeconds: 6,
  /**
   * Phase 30 TITAN STOMP (AttackKind 'stomp'). The ring starts slamAt seconds into the attack's ACTIVE phase (the feet
   * land), runs at waveSpeed to waveMax metres, is waveWidth thick; a player whose FEET are higher than jumpClear above
   * the floor when it passes is not hit. liftPart = share of the wind-up spent rearing up (the rest is the hang at the top).
   */
  stomp: { slamAt: 0.16, waveSpeed: 9, waveMax: 30, waveWidth: 1.0, jumpClear: 0.35, liftPart: 0.68, liftHeight: 4.6, liftPitchDeg: 40 }, // Phase 31: jumpClear 0.45 -> 0.35 (a wider jump window for first-timers)
  /**
   * Phase 33 CLAW (AttackKind 'claw'): neutral ground place of the two front feet (body-local; -X / +X), how far from it
   * targetPos may be (m), hazard circle and the seconds after the wind-up at which the foot lands.
   */
  claw: { footX: 4.2, footZ: 26.3, reach: 3.6, radius: 2.8, slamAt: 0.14 },
  /** Phase 33: length of the rear-up + roar when a whole bloodline has been sealed (view; the host starts no attack meanwhile). */
  rageSeconds: 2.6,
  /** Phase 28: length of the cosmetic awakening after sessionStart{intro:true}. The sim starts no attack before it ends. */
  awakenSeconds: 3.6,
  /** Tail (body-local): pivots at ase, rests pointing +Z (straight back). See neckMath.tailAngle / tailPoint. */
  tail: { base: { x: 24, y: 1.3, z: 36.6 } as V3, length: 8.5, radius: 0.9, sweepArc: 1.95 },
  /** Phase 27: the body centre may walk inside this box (metres, scene coords). Speed and step length are B's tunables. */
  roam: { xMin: 19.5, xMax: 28.5, zMin: 23.5, zMax: 32.5 },
  /** A player is BEHIND the hydra when the angle between the body's facing and the direction to the player exceeds this (radians). */
  rearAngle: 1.75
}

export const NECK = {
  /** Length of an original neck (m), factor per generation and the floor. */
  length0: 5.4, // Phase 32: 7.6 -> 5.4 (-29 %): see HYDRA.roots
  lengthFactor: 0.74,
  lengthMin: 3.6,
  /** Neck radius at scale 1 (root .. head end) and head radius (hit sphere). */
  radiusRoot: 0.95,
  radiusTip: 0.6,
  headRadius: 1.35,
  /** Visual scale per generation (index = generation, last value repeats). */
  scaleByGen: [1, 0.78, 0.66, 0.6],
  /** Movement speed factor per generation. */
  speedByGen: [1, 1.25, 1.45, 1.6],
  /** Phase 27: attackable segments per generation (last repeats) and the neck span they cover (fraction from the root). */
  segsByGen: [5, 4, 3],
  segFrom: 0.16,
  segTo: 0.96,
  /** Children: length factor from the cut position (cut high = long trunk already -> shorter children) and hard limits of the whole creature. */
  childLenAtLowCut: 1.2,
  childLenAtHighCut: 0.75,
  maxHeadHeight: 8.6, // Phase 32: 11.5 -> 8.6 and reach 14.5 -> 13 (children must not tower either)
  maxReachXZ: 13,
  /** Legacy default (Phase 26 fixed cut). Only used for heads that are not severed yet when something asks for a stump. */
  cutT: 0.45,
  /** Children fan out: each turns this far (radians) left / right of the parent's horizontal heading (+ per generation). */
  forkYaw: 0.85,
  forkYawPerGen: 0.12,
  /** Elevation (radians) of the low and the high child of a pair; which side is high alternates per generation. */
  forkElevLow: 0.05,
  forkElevHigh: 0.5, // Phase 32: 0.85 -> 0.5 rad (the high child of a pair rose almost straight up)
  /** Rest-curve bend: how much the neck leans towards HYDRA.facing and droops along its length. */
  bendForward: 0.42,
  bendDown: 0.14 // Phase 32: 0.1 -> 0.14
}

export const RULES = {
  /**
   * Phase 31b (owner): there is NO 12-head rule any more - the hydra may keep multiplying and nobody loses to an
   * 'overload'. maxHeads is now only the TECHNICAL ceiling of living heads (what the client can draw and the wire can
   * carry): at the ceiling a stump that wants to split WAITS (overflow 'hold': it stays SPLITTING until there is
   * room) - never a defeat, never a crash.
   * MEASURED (2026-12-01, the owner's PC, solo, 1920x1080, Phase 30 view code without any LOD, every head attacking
   * a standing player): 24 heads 55-60 fps; 48 heads render 52-58 / scene tick ~50 fps; 96 heads render 42-54 /
   * scene tick 26-37 fps with 150 ms hitches; 96 heads + 48 waiting stumps: scene tick ~20 fps. No error, no crash.
   * So: 96 is the hard ceiling alone, 48 with two or more joined players (the wire cost of ~190 head records is
   * untested on a real connection), and above perfHoldFrom living heads a split also waits while the HOST's smoothed
   * frame time is worse than perfHoldDt (a weaker machine stops growing earlier instead of grinding to a halt).
   */
  maxHeads: 96,
  maxHeadsCoop: 48,
  perfHoldFrom: 24,
  perfHoldDt: 0.05,
  /**
   * Crash guard for a battle that goes on for hundreds of cuts: every cut leaves a trunk record behind. At this many
   * head records a stump that would regrow burns out instead (it seals itself). Far beyond any real fight (a full
   * 96-head hydra has ~190 records); it only exists so that no session can grow without bound.
   */
  maxRecords: 320,
  /** Bands of the projected head count that drive the mood (music, warnings). No longer steps towards a defeat. */
  dangerAt: 7,
  imminentAt: 10,
  /** What happens when a split would push the living heads above maxHeads. 'hold' = the stump waits; 'defeat' = the old overload rule (unused). */
  overflow: 'hold' as 'defeat' | 'hold',
  /** Living-head counts that are announced the first time a battle reaches them (event 'headMilestone': roar, banner, music). */
  milestones: [12, 24, 48, 96],
  maxPlayersBalanced: 4,
  hpScaleByPlayers: [1, 1, 1.8, 2.5, 3.2], // Phase 30 (owner): co-op was ending too fast
  playerMaxHp: 100,
  respawnSeconds: 6
}

/** true = `blade` permanently stops a stump of `neck` from regrowing. Only ONE element seals each neck (SEALED_BY). */
export function canSeal(blade: Element | 'none', neck: Element): boolean {
  return blade === SEALED_BY[neck]
}
/** Phase 26 cycle: fire seals ice, ice (frost) seals lightning, lightning seals fire. Key = neck, value = the ONLY blade that seals it. */
export const SEALED_BY: Record<Element, Element> = { ice: 'fire', lightning: 'ice', fire: 'lightning' }

/** Phase 31: fixed element order and bit of each element (SessionState.heart / .taken are masks of these). */
export const ELEMENTS: Element[] = ['fire', 'ice', 'lightning']
export const ELEMENT_BIT: Record<Element, number> = { fire: 1, ice: 2, lightning: 4 }
/** SessionState.heart value at which the heart is destroyed (all three seals set). */
export const HEART_ALL = 7

export const ELEMENT_COLOR: Record<Element | 'none', { r: number; g: number; b: number }> = {
  none: { r: 0.85, g: 0.9, b: 1 },
  fire: { r: 1, g: 0.42, b: 0.08 },
  ice: { r: 0.45, g: 0.85, b: 1 },
  lightning: { r: 0.72, g: 0.4, b: 1 }
}

export const ELEMENT_LABEL: Record<Element | 'none', string> = { none: 'NONE', fire: 'FIRE', ice: 'FROST', lightning: 'STORM' }
