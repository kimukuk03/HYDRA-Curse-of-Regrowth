// HYDRA view (Agent A) - every axis / offset / timing constant of the hydra's look in one place.
//
// GLB LOCAL AXES (all parts, exported by modeling/scripts/hydra_build.py, see assets/models/hydra/hydra_parts.json):
//   +Z = ALONG the part: neck segment runs from its origin (z = 0) to z = 1; head snout points to +Z;
//        stump cap bulges towards +Z; the body faces +Z.
//   +Y = dorsal side (spines / horns / "up" of a head),  +X = the part's right.
//   => orientation is always  Quaternion.lookRotation(alongDirection, dorsalDirection).
// If a part shows up pointing the wrong way in the Explorer, fix it HERE (AXIS_FIX_*), not in the math.
import type { Element } from '../shared/types'

const DIR = 'assets/models/hydra/'
/** 'hard' = the common trunk (SPLIT heads) and the base of a neck below NECK.segFrom: cannot be damaged. */
export type NeckLook = Element | 'char' | 'hard'

export const MODEL = {
  body: DIR + 'hydra_body.glb',
  tailSeg: DIR + 'hydra_tailseg.glb',
  tailTip: DIR + 'hydra_tailtip.glb',
  /** fl, fr, bl, br: in BODY space (same origin as the body). */
  legs: [DIR + 'hydra_leg_fl.glb', DIR + 'hydra_leg_fr.glb', DIR + 'hydra_leg_bl.glb', DIR + 'hydra_leg_br.glb'],
  wound: { fire: DIR + 'hydra_wound_fire.glb', ice: DIR + 'hydra_wound_ice.glb', lightning: DIR + 'hydra_wound_lightning.glb' } as Record<Element, string>,
  icon: { fire: DIR + 'hydra_icon_fire.glb', ice: DIR + 'hydra_icon_ice.glb', lightning: DIR + 'hydra_icon_lightning.glb' } as Record<Element, string>,
  heart: DIR + 'hydra_heart.glb',
  neck: { fire: DIR + 'hydra_neck_fire.glb', ice: DIR + 'hydra_neck_ice.glb', lightning: DIR + 'hydra_neck_lightning.glb', char: DIR + 'hydra_neck_char.glb', hard: DIR + 'hydra_neck_hard.glb' } as Record<NeckLook, string>,
  head: { fire: DIR + 'hydra_head_fire.glb', ice: DIR + 'hydra_head_ice.glb', lightning: DIR + 'hydra_head_lightning.glb' } as Record<Element, string>,
  jaw: { fire: DIR + 'hydra_jaw_fire.glb', ice: DIR + 'hydra_jaw_ice.glb', lightning: DIR + 'hydra_jaw_lightning.glb' } as Record<Element, string>,
  ring: { fire: DIR + 'hydra_ring_fire.glb', ice: DIR + 'hydra_ring_ice.glb', lightning: DIR + 'hydra_ring_lightning.glb' } as Record<Element, string>,
  /** Phase 28: the sleeping head (lobby): body-coloured, eyes shut, jaw baked in. Same origin / axes as `head`. */
  headSleep: { fire: DIR + 'hydra_headsleep_fire.glb', ice: DIR + 'hydra_headsleep_ice.glb', lightning: DIR + 'hydra_headsleep_lightning.glb' } as Record<Element, string>,
  /** Phase 28: curse light in the seams of the spine (BODY space, child of the body). */
  spineGlow: DIR + 'hydra_spineglow.glb',
  capFlesh: DIR + 'hydra_cap_flesh.glb',
  capChar: DIR + 'hydra_cap_char.glb'
}

/**
 * Extra rotation (euler degrees) applied AFTER lookRotation to every instance of a part, in the part's local frame.
 * All zero = the GLB really points along +Z with +Y dorsal. E.g. a head that looks backwards: head = [0, 180, 0].
 */
export const AXIS_FIX = {
  neck: [0, 0, 0] as [number, number, number],
  head: [0, 0, 0] as [number, number, number],
  cap: [0, 0, 0] as [number, number, number],
  body: [0, 0, 0] as [number, number, number],
  tail: [0, 0, 0] as [number, number, number]
}

export const VIEW = {
  // ---- neck segments -----------------------------------------------------------------------------------
  /** Target segment length (m) at scale 1: number of segments = neck length / this (clamped). */
  segLength: 1.15,
  segMin: 4,
  segMax: 9,
  /** Segment GLB is radius ~1, length 1: scale = (radius * segRadiusK, radius * segRadiusK, length * segLengthK). */
  segRadiusK: 1.0,
  segLengthK: 1.0,

  // ---- head (GLB at scale 1 is ~3.3 m long, origin = neck joint) ---------------------------------------
  /** Head GLB scale = head.scale * this. */
  headScaleK: 1.0,
  /** Hit sphere centre: metres in front of the neck joint at scale 1 (along head forward). */
  headCentreFwd: 1.25,
  headCentreUp: 0.05,
  /** Hit sphere radius factor on NECK.headRadius. */
  headRadiusK: 1.0,
  /** Mouth (attacks spawn here): in front of / below the neck joint at scale 1. */
  mouthFwd: 2.7,
  mouthUp: -0.35,
  /** Jaw hinge in head-local space [x, y(up), z(forward)] at scale 1, and how the jaw opens. */
  jawHinge: [0, -0.32, 0.45] as [number, number, number],
  /** Degrees about the jaw's local X at jaw = 1 (wide open). Positive = tip of the jaw goes DOWN. Flip the sign if it opens upwards. */
  jawOpenDeg: 42,
  jawRestDeg: 3,

  // ---- body ------------------------------------------------------------------------------------------------
  breatheAmp: 0.012,
  /** Tail chain: links along neckMath.tailPoint (the last one is the bladed tip), idle sway (radians at the tip), wind-up lift (m at the tip). */
  tailSegs: 6,
  tailSway: 0.3,
  tailLift: 1.5,
  tailTipRadius: 0.42,
  /** Steps while the body turns: a planted foot counter-turns up to stepMaxPhi (rad), then its diagonal pair swings stepLead ahead. */
  stepMinRate: 0.06,
  stepTrigger: 0.2,
  stepMaxPhi: 0.5,
  stepLead: 0.3,
  stepSeconds: 0.24,
  stepLift: 0.75,
  /** Weight: idle side-to-side shift (m), shift onto the planted pair, rise while a pair is in the air, dip when it lands, roll (deg per m of shift). */
  weightShift: 0.16,
  stepShift: 0.22,
  stepRise: 0.1,
  stepDip: 0.16,
  rollPerMetre: 7,
  /** Invisible box collider [width X, height, length Z] centred on HYDRA.body. */
  collider: [6.4, 6, 11.5] as [number, number, number],
  heartScale: 1.3,
  /** Seal icon over a sealable stump: scale = max(iconMin, stump radius * iconScale). */
  iconScale: 1.25,
  iconMin: 0.75,
  /**
   * Per-segment damage marks (pose.ts planWounds, drawn by index.ts drawWounds). A mark exists ONLY on a segment with
   * segHp < segMax, on the side it was struck from. Level 1 = any damage, 2 / 3 / 4 = at or below woundQ[0 / 1 / 2] of
   * the segment's durability. Per level: how far round the neck the gash reaches (woundSide), how far it stands out
   * (woundOut), its length along the neck (woundLen), all x neck radius, and the number of gashes (woundPieces; extras
   * sit woundSpread of the segment width up / down and woundRollStep rad round the neck). Level 4 pulses.
   * hydra_wound_<el>.glb is a ONE-SIDED gash (local +Y side, radius 1): white-hot slash with element-coloured cracks.
   */
  woundQ: [0.75, 0.5, 0.25] as number[],
  woundSide: [0.55, 0.8, 1.0, 1.12] as number[],
  woundOut: [1.0, 1.03, 1.07, 1.12] as number[],
  woundLen: [0.5, 0.85, 1.15, 1.45] as number[],
  woundPieces: [1, 1, 2, 3] as number[],
  woundSpread: 0.22,
  woundRollStep: 0.6,
  woundPulse: 0.16,
  woundMaxPieces: 8,
  /** Hard (not attackable) neck segments are drawn this much thicker. */
  hardRadiusK: 1.12,
  /**
   * Exposure look (state.exposureOf > 1: wind-up 1.3, recovering / lying 1.5): the attackable links themselves swell
   * and breathe a little (fraction of their radius). Nothing is added to the neck: it cannot be mistaken for damage.
   */
  expoSwell13: 0.04,
  expoSwell15: 0.07,
  /** Aimed-segment hint (world.local.aimHeadId / aimSeg): faint halo, diameter = neck radius * this, alpha. */
  aimHaloK: 2.45, // Phase 31: 2.9 -> 2.45 and alpha 0.16 -> 0.12 (seen in the Explorer: it read as a pale bubble round the neck)
  aimHaloAlpha: 0.12,
  /** Body walk: a planted foot slides back up to stepMaxSlide (m) under the body, the swinging pair lands walkLead (m) ahead; 1 m of slide counts as slideToPhi rad for the step trigger. */
  walkMinSpeed: 0.12,
  walkLead: 0.5,
  stepMaxSlide: 1.0,
  slideToPhi: 0.4,
  /** How much of the body's walk the head joints lag behind (0 rigid .. 1 stays until the spring pulls). */
  walkLag: 0.6,
  /** Fallen piece (head + the neck above the cut): at most this many neck segments (resampled). */
  pieceMaxSegs: 6,
  /** Interrupted attack: seconds of hard recoil before the droop; how far back / up the head is thrown (fractions of length). */
  recoilSeconds: 0.6,
  recoilBack: 0.2,
  recoilRise: 0.12,

  // ---- Phase 28 staging (sleep -> awakening, heart finish, first split, overload) ------------------------------
  /** Awakening on sessionStart{intro:true} (seconds from the event): fire's eyes open, gap to the next head, body + necks rise [from, to], roar [from, to]. Total = HYDRA.awakenSeconds. */
  awakenEyes: 0.4,
  awakenEyeGap: 0.4,
  awakenRise: [1.2, 2.4] as [number, number],
  awakenRoar: [2.4, 3.3] as [number, number],
  /** How much of the way up a head stirs when its eyes open (before the rise), and seconds the colour takes to run down its neck. */
  awakenStir: 0.2,
  awakenFlood: 0.6,
  /** Retry (intro:false): seconds of the quick rise. */
  awakenQuick: 0.8,
  /** FIGHT seen with session.time below this and no sessionStart yet: stay asleep and wait for the event (then quick rise). */
  awakenGrace: 0.5,
  /** Sleeping: body drop (m) and nose-down pitch (deg); head joint height (x scale); where the side / middle heads lie (m from their roots: sideways, forward). */
  sleepSag: 0.95,
  sleepPitch: 2,
  sleepHeadY: 1.15,
  sleepSide: 2.6,
  sleepFwdSide: 4.3,
  sleepFwdMid: 6.2,
  /** HEART: the chest settles this far (m) and the body pitches forward (deg) over ~1.4 s; the heart is drawn (and pose.heartPos reports it) rigidly on the chest, pushed out by heartOut (m), never lower than heartMinY. */
  heartSag: 0.8,
  heartPitch: 6,
  heartOut: 0.35,
  heartMinY: 1.75,
  /**
   * Phase 31 HEART RITE. Sigils: three sockets round the heart (riteR m from its centre, riteOut m in front of it,
   * riteSize = half height of a sigil, m). The heart swells by heartSealSwell and beats heartSealBeat faster per seal.
   * heartStruck: the heart convulses (heartConvulse, fraction of its size) and pose.heartKick() shakes the body
   * (kickBody m), the dead stumps (kickStump m at scale 1) and the tail (kickTail rad, kickTailLift m) once.
   * Corridor kept free of dead necks in front of the heart: heartClearX m each way, heartClearUp m above it.
   * Fallen heads / cut pieces dissolve when the heart is exposed: each starts within clearStagger s, takes clearSeconds.
   * VICTORY finale (inside HYDRA.finaleSeconds): the sigils close on the heart and it swells until finaleBurstAt (s),
   * bursts (heartBurstDown), then the body gives way over finaleCollapse (s).
   */
  riteOn: true,
  riteR: 2.55,
  riteOut: 0.9,
  riteSize: 0.62,
  heartSealSwell: 0.09,
  heartSealBeat: 0.4,
  heartConvulse: 0.24,
  kickBody: 0.1,
  kickStump: 0.5,
  kickTail: 0.5,
  kickTailLift: 0.9,
  heartClearX: 3.4,
  heartClearUp: 2.6,
  clearStage: true,
  /** Phase 31b: a settled trunk is rebuilt / redrawn only when its root moved by more than this (m, sum of |dx| |dy| |dz|) with the breathing body. 0 = every frame (Phase 30). */
  trunkEps: 0.012,
  /** Phase 31b: with more living heads than [0] an idle neck is computed and drawn every 2nd frame, more than [1] every 3rd (staggered by head id). [999, 999] = always every frame. */
  lodHeads: [32, 64] as [number, number],
  /** Phase 31b: at most this many fallen pieces lie on the floor (the oldest dissolves when a new one lands). deadDark: a lying head is the dormant model + dark links (nothing glows). */
  fallenKeep: 6,
  deadDark: true,
  /**
   * Phase 31b wind-up emphasis (index.ts drawCharge): a soft glow sprite BEHIND the head (plane size at the end of the
   * wind-up = chargeGlowK x the head's diameter; the sprite's visible disc is ~60 % of the plane) and an ember in the
   * mouth (diameter = head scale x (0.22 + chargeCoreK)). windHalo false = neither.
   */
  windHalo: true,
  chargeGlowK: 1.8,
  chargeCoreK: 0.55,
  clearStagger: 0.45,
  clearSeconds: 1.0,
  finaleBurstAt: 1.25,
  finaleCollapse: 3.2,
  /** Sealable stump my blade CAN seal: beam height (m), icon size factor; one it cannot: icon size factor. sealCall false = the Phase 30 look. */
  sealCall: true,
  sealBeam: 6.5,
  sealCallK: 1.5,
  sealCalmK: 0.8,
  /** VICTORY: the heart swells (until finaleBurstAt) to heartBurstK, then is gone heartBurstDown s later. (heartBurstUp: unused since Phase 31.) */
  heartBurstUp: 0.14,
  heartBurstK: 1.4,
  heartBurstDown: 0.22,
  /** First split of a session: writhe of the growing children (fraction of neck length), roar after they are full size (s), bud scale factor. */
  firstSplitWrithe: 0.13,
  firstSplitRoar: 1.1,
  firstSplitBudK: 1.6,
  /** Danger 2: spine-seam light pulse rate (rad/s). */
  spinePulse: 5.2,

  // ---- timings that mirror the sim (src/sim/balance.ts). Only used for looks, never for rules. ------------------
  growSeconds: 2.0,
  splitSeconds: 1.2,
  /** Sever: the head lands this long after the cut (E plays the thud at the same moment). */
  fallSeconds: 0.9,
  fallArc: 1.6,
  /** Seconds the trunk writhes before it has settled on head.stump. */
  writheSeconds: 3.0,
  /** Stump tip writhe amplitude (m at scale 1). */
  writheAmp: 0.55,

  // ---- motion --------------------------------------------------------------------------------------------
  /** Spring frequency (rad/s) of the head target by situation, multiplied by head.speed. */
  wIdle: 3.2,
  wWindup: 5.5,
  wStrike: 11,
  wRecover: 2.6,
  wStagger: 14,
  damping: 0.82,
  /** How fast the head turns towards its look target (1/s). */
  turnRate: 5,
  /**
   * Phase 30 look limits (the head-jitter fix). The head direction turns towards its (limited) target by turnRate, never
   * faster than turnMaxDeg (deg/s; both x clamp(spring frequency / wIdle, 0.5, turnMaxBoost)). The target is limited to
   * lookConeDeg from the neck's end tangent and to lookDownMax / lookUpMax (sine of the pitch). A target nearer to the
   * joint than lookNear[0] (m x scale) does not steer the head at all, beyond lookNear[1] fully. The lean towards the
   * player fades inside leanFade (m from the neck root). Close range: a player within closeRange[0..1] (m, horizontal,
   * from the head's rest position) makes it pull back (closeBack, fraction of the way to its root) and up (closeRise x length).
   */
  turnMaxDeg: 190,
  turnMaxBoost: 1.9,
  lookConeDeg: 120,
  lookDownMax: 0.9,
  lookUpMax: 0.93,
  lookNear: [1.6, 4.2] as [number, number],
  leanFade: 3.5,
  closeRange: [2.5, 7.0] as [number, number], // Phase 32: [2.0, 5.5] -> [2.5, 7.0]
  closeBack: 0.28, // Phase 32: 0.1 -> 0.28 (it backs off instead of rising over the player: a head 2 m further back is a head in view)
  closeRise: 0, // Phase 32: 0.05 -> 0 (a head must never rise because somebody is near: the owner had to look UP)
  /**
   * Phase 32 "THE FIGHT IN ONE VIEW". watchDrop: a head lowers its resting place towards whoever it watches / attacks by
   * this fraction of its rest height above its own neck root, fully for a target within watchRange[0] m (horizontal,
   * from its rest position), not at all beyond watchRange[1]. With the Phase 32 necks: frost 7.1 -> ~6.1 m, fire /
   * storm 5.3 -> ~4.9 m for a player 12-16 m in front. 0 = off (Phase 31).
   * headCeil: NO pose but the stomp's rear-up (and a guard, which must reach its point) may put a head joint higher
   * than max(headCeil, its rest height + headCeilOver) m: the target is squeezed softly over the last headCeilKnee m
   * below it. 99 = off.
   */
  watchDrop: 0.4,
  watchRange: [4, 15] as [number, number],
  /** Phase 32: no link of a living neck beyond 30 % of its length lies inside the chest: half ellipse chestX (m, across) x chestZ (m, ahead of the body centre), below chestTop (m); kept chestClear x its radius in front of it. chestClear 0 = off (Phase 31). */
  chestClear: 1,
  chestX: 3.8,
  chestZ: 5.7,
  chestTop: 5.0,
  headCeil: 7.8,
  headCeilOver: 0.25,
  headCeilKnee: 0.6,
  /**
   * Phase 32 BODY LANGUAGE (pose.ts computeTarget). bodyLang false = the Phase 31 choreography (the constants below
   * marked "Phase 32" then still apply: put their old values back as well for the exact Phase 31 look).
   *   wuQuick     the pull-back / crouch of a wind-up is finished after this share of it and HELD (was: eased over all of it)
   *   wuCoil      S-bend of the neck while it winds up (fraction of the neck length; released at the strike). 0 = none
   *   wuGulp      the INHALE: a swelling of the neck links that runs head -> shoulder while a breath is drawn and comes
   *               back up just before the strike (fire bomb: one lump rising). Drawn only (index.ts drawNeck): the hit
   *               spheres do not change. 0 = none
   *   boltWhip    how far the bolt / sky-strike head snaps forward at the strike (fraction of length; bolt was 0.24)
   *   after*      the AFTER pose (recovery): the head drops fast (wAfterDrop rad/s for afterDropSeconds, then wRecover),
   *               hangs with its nose down (afterNose = -y of the head direction, was 0.28), lolls afterLoll rad to one
   *               side, pants (jaw afterJaw +- afterJawPant at afterPant rad per phase unit; was 0.32 +- 0.12 at 6);
   *               bolt / sky strike first recoil for afterRecoil s (back afterRecoilBack x length).
   */
  /**
   * Phase 33 REAR-UPS ("like a horse that raises its forelegs"): the stomp's rig (bodyPose.rearDeg / rearLagDeg /
   * legRide) at more moments. Heights are fractions of the stomp's full pitch (HYDRA.stomp.liftPitchDeg); 0 = that
   * source off.
   *   rearAwaken   at the first roar of the awakening: up from rearAwakenAt (s after sessionStart) in rearUpSeconds,
   *                hang rearAwakenHang, heavy drop in rearDropSeconds (all inside HYDRA.awakenSeconds)
   *   rearBreath   wind-up of a fire / frost breath of an ORIGINAL head: up over the first half, back at 0 by
   *                rearBreathEnd of the wind-up (the mouth aim at the strike is untouched)
   *   rearRage     a whole bloodline sealed (state.rageLevel() rose): HYDRA.rageSeconds long incl. the drop; every
   *                idle head roars; fades out if a stomp / claw starts or a head is in its strike
   *   rearClaw     the claw's wind-up (plus clawRoll deg of roll towards the raised side, weight on the other leg)
   * rearUp: the body is lifted this far (m, at full pitch) while it rears so the rump and the tail root do not sink
   * into the floor (hinge at the hips; planted legs stay on the ground). rearBack: weight back over the hips (m).
   * Forelegs in the air: tucked rearLegTuck deg about the shoulder and pawing +- rearPaw deg, alternating, rearPawHz.
   * Landing of a heavy rear (awakening, rage): dip x rearLandK of the stomp's own.
   * rage2*: at rageLevel 2 the idle body breathes rage2Breath x deeper, shifts its weight rage2Shift x wider and paws
   * a forefoot every rage2PawEvery s (lift rage2Paw m). 1 / 1 / 0 = calm.
   */
  rearAwaken: 0.75,
  rearAwakenAt: 1.9,
  rearAwakenHang: 0.8,
  rearBreath: 0.33,
  rearBreathEnd: 0.82,
  rearRage: 0.85,
  rearClaw: 0.22,
  rearUpSeconds: 0.5,
  rearDropSeconds: 0.28,
  rearUp: 1.1,
  rearBack: 1.0, // (x VIEW.stompBack x the rear's height; the stomp itself keeps stompBack)
  rearLegTuck: 20,
  rearPaw: 16,
  rearPawHz: 2.1,
  rearLandK: 0.7,
  rage2Breath: 1.8,
  rage2Shift: 1.5,
  rage2PawEvery: 5.5,
  rage2Paw: 0.7,
  /**
   * Phase 33 CLAW (AttackKind 'claw'; timing = neckMath.clawLift, landing point = the record's targetPos). clawOn false
   * = the record is not posed at all. clawFootX / clawFootZ: where the MODEL's front feet stand in the neutral stance
   * (body-local: |x - body.x|, z; hydra_build.py LEGS: foot at x 4.2, 4.7 ahead of the centre). The raised foot: lifted
   * clawLift m and swung clawPitch deg forward / up about the shoulder (>= 2.5 m off the floor together with the rear),
   * carried over the target during the first 60 % of the wind-up; clawSlide = the furthest the leg is drawn out of its
   * shoulder (m), the body lunges the rest (at most clawLunge m) and dips clawDip m when the foot lands.
   */
  clawOn: true,
  clawFootX: 4.2,
  clawFootZ: 26.3,
  clawLift: 0.7,
  clawPitch: 30,
  clawRoll: 2,
  clawShift: 0.25,
  /** The rigid leg turns up to this far (rad) about its shoulder to put the foot on the target; only what is left is a slide of the whole leg. */
  clawYawMax: 1.25,
  clawLunge: 0.8,
  clawDip: 0.35,
  bodyLang: true,
  /**
   * Phase 33 BREATH AIM ("it looks at me, opens its mouth, and the jet goes exactly there"). breathAim false = Phase 32.
   * A fire / frost breath head: its aim slides onto the FIRST point of its hazard (patterns.fireSweep p0 / iceLine near)
   * over breathSlide s and is LOCKED on it for the last breathLock s of the wind-up; the aim line is taken from the
   * mouth (not from the neck joint); while it breathes it leads the moving point by breathLead s; and for that time the
   * head is freer at its joint: cone breathCone deg from the neck's end (lookConeDeg otherwise), pitch limit
   * breathPitch (sine), turn rate breathTurn 1/s capped at breathTurnMax deg/s (turnRate / turnMaxDeg otherwise).
   */
  breathAim: true,
  breathSlide: 0.4,
  breathLock: 0.25,
  breathLead: 0.03,
  breathCone: 165,
  breathPitch: 0.985,
  breathTurn: 26,
  breathTurnMax: 720,
  wuQuick: 0.55,
  /** Share of the attack's extra swing towards its target (swingAttack over swingIdle) that is made while the head draws back; the rest follows from wuSwingFrom (share of the wind-up) until just before the strike. 1 = Phase 31 (the head slid towards the target all through the wind-up, which hid the pull-back). */
  wuSwing: 0.3,
  wuSwingFrom: 0.45, // Phase 33: 0.6 -> 0.45, and it is complete at 80 % of the wind-up (was 97 %): lined up before the aim locks
  wuCoil: 0.1,
  wuGulp: 0.22,
  boltWhip: 0.3,
  wAfterDrop: 6.5,
  afterDropSeconds: 0.45,
  afterNose: 0.42,
  afterLoll: 0.3,
  afterJaw: 0.44,
  afterJawPant: 0.16,
  afterPant: 5.2,
  afterRecoil: 0.22,
  afterRecoilBack: 0.16,
  /**
   * Phase 31 SIDE ARCS (pose.ts swingTip / lowDir). A neck turns its head joint about its ROOT towards its target:
   * headings (radians, from the root, 0 = the body's facing) are folded into [-swingOpp, +swingSame] for a root on a
   * flank (same = its own side), [-swingCentre, +swingCentre] for a root within swingCentreBand (m) of the centre line.
   * swingIdle / swingAttack = how much of that turn the neck makes while it only watches / while it attacks.
   * swingLow*: the tighter sector for a neck that hangs LOW (droop, recovery), so it never lies in the body.
   * The sim's arcs (bearing from the BODY centre: same 2.3, opposite 1.2, centre 1.9) are a little narrower: a target
   * inside them is always inside these, the head itself turns the rest (lookConeDeg from the neck's end).
   */
  swingCentreBand: 1.2,
  swingSame: 2.45,
  swingOpp: 1.3,
  swingCentre: 1.95,
  swingIdle: 0.75,
  swingAttack: 1.0,
  /** No swing at all for a target within this (rad) of the neck's own rest heading: watching / attacking. In front the stance is exactly Phase 30's. */
  swingDead: 0.8,
  swingDeadAttack: 0.5,
  swingLowSame: 2.0,
  swingLowOpp: 0.95,
  swingLowCentre: 1.3,
  /**
   * Mouth attack on a point close under the head (pose.ts standOff): the head should not have to look down by more
   * than aimPitchDeg; the joint may be pulled back by aimPull x length and lowered to shoulder height + aimFloor x length.
   */
  aimPitchDeg: 52,
  aimPull: 0.6, // Phase 33: 0.45 -> 0.6 (a breath whose first point lies close: more room behind it, 23 -> 7 degrees at 12 m)
  aimFloor: 0.08,
  /**
   * Phase 30 TITAN STOMP (timing = neckMath.stompLift; height / pitch = HYDRA.stomp.liftHeight / liftPitchDeg).
   * Hinge: stompPivotY above the ground, placed so that a chest point stompChestZ (m ahead of the body centre) rises
   * liftHeight. Anticipation crouch (m) in the first stompCrouchPart of the wind-up, weight back over the hips
   * (stompBack m), front legs tucked (stompLegTuck m) and carried to targetPos (at most stompFootReach m from their
   * stance). After the slam: dip stompDip m / stompDipDeg deg ringing out (stompRingRate rad/s, stompRingDamp 1/s),
   * then low and heavy (stompLowSag m, stompLowDeg deg) until stompRise s before the record ends; the feet stay where
   * they landed for stompHold s. Necks: pulled back / up while it roars (fractions of length), whip forward / down
   * for stompWhip s after the slam, hang low for stompLowSeconds (longer while the sim keeps them RECOVERING).
   */
  stompPivotY: 2.2,
  stompChestZ: 4.0,
  stompCrouchPart: 0.3,
  stompCrouch: 0.35,
  stompBack: 0.6,
  stompLegTuck: 0.5,
  stompFootReach: 3.0,
  stompDip: 0.5,
  stompDipDeg: 6,
  stompRingRate: 12,
  stompRingDamp: 4.5,
  stompLowSag: 0.3,
  stompLowDeg: 2.5,
  stompRise: 1.2,
  stompHold: 2.4,
  stompTailLift: 1.4,
  stompNeckBack: 0.08,
  stompNeckRise: 0.05,
  stompWhip: 0.4,
  stompWhipFwd: 0.2,
  stompWhipDown: 0.42,
  stompLowSeconds: 2.2,
  /** Phase 31b: the necks hang low for sim STOMP.counterSeconds + this (s) after the slam, then ease back over 1 s. */
  stompLowExtra: 0.4,
  /** Inertia of the necks against the rearing chest: spring (rad/s, damping ratio) of the angle the far end follows; points nearer than stompLagNear (m from the hinge) move rigidly with the chest, beyond stompLagFar fully lagged. */
  stompNeckW: 12,
  stompNeckDamp: 0.5,
  stompLagNear: 8.5,
  stompLagFar: 15,
  /** Idle sway amplitude of the head (m at neck length 10) and lean towards the watched player (fraction of length). */
  swayX: 1.25,
  swayY: 0.55,
  swayZ: 0.8,
  lean: 0.09,
  /** Slow raise / lower of an idle head and the height of a threat display (fractions of neck length). */
  riseAmp: 0.03, // Phase 32: 0.05 -> 0.03
  threatRise: 0.03, // Phase 32: 0.1 -> 0.03: the threat display leans IN (threatLean) instead of rearing up
  /** Threat display: how far the head pushes towards the watched player (fraction of length). Phase 32: was a fixed 0.05. */
  threatLean: 0.12,
  /** Resting slot: each head sits this far off its rest tip sideways / up / forward (fraction of length, seeded by id). */
  slotSide: 0.07,
  slotUp: 0.05,
  slotFwd: 0.05,
  /** How much a head lags behind in the world when the body turns under it (0 = rigid, 1 = stays put until the spring pulls). */
  turnLag: 0.55,
  /** Localised hit flinch: bend (m at scale 1) at the struck point, width of the bend along the neck (tau). */
  hitBendNeck: 0.75,
  hitBendHead: 0.45,
  hitWidth: 0.24,
  /** BITE: rear back / up in the wind-up (fractions of length); the snout point (m in front of the joint at scale 1) lands on targetPos; joint height floor (x scale); how far the neck may stretch (fraction of length). */
  biteBack: 0.36, // Phase 32: 0.26 -> 0.36 (it pulls BACK and coils ...)
  biteRise: 0.05, // Phase 32: 0.2 -> 0.05 (... it does not rise: frost reared to 8.2 m)
  biteSnout: 2.3,
  biteClear: 0.85,
  biteReachMax: 1.45,
  /**
   * ELEMENTAL GUARD (Phase 29): the head's hit centre goes to attack.targetPos on neckMath.guardLunge. The joint may
   * stretch to guardReachMax (fraction of neck length) from the root; chin tucked by guardTuck (y of the head direction);
   * the travel bows up by guardArc (fraction of length); a record first seen after 80% of its travel moves there in
   * guardLateSeconds instead of teleporting. guardFlash*: the opaque brace plate (seconds, x head radius) on arrival / on a blocked hit.
   */
  guardReachMax: 1.45,
  guardTuck: 0.22,
  guardArc: 0.03,
  guardLateSeconds: 0.18,
  guardFlashSeconds: 0.2,
  guardFlashArrive: 1.5,
  guardFlashHit: 2.4,
  /**
   * Phase 29 wind-up silhouettes (fractions of neck length; back = away from the aim point, rise = up, negative = down):
   * fire breath rears high, the bomb gathers low, frost sinks forward to the floor, the shard volley cocks sideways,
   * the bolt stands tall and still.
   */
  wuFireBack: 0.34, // Phase 32: 0.2 -> 0.34
  wuFireRise: 0, // Phase 32: 0.17 -> 0 (drawn back, not up)
  /** Chin lift while the fire head inhales (y added to the head direction). Phase 32: was a fixed 0.95 (snout at the sky). */
  wuFireChin: 0.5,
  wuBombBack: 0.24,
  wuBombRise: -0.04,
  wuFrostBack: 0.2, // Phase 32: -0.06 (it stretched forward) -> 0.2 (drawn back low, so the strike can drive forward)
  wuFrostRise: -0.12, // Phase 32: -0.16 -> -0.12
  wuShardSide: 0.2, // Phase 32: 0.14 -> 0.2 (the necks are shorter: the same ~1 m of cock)
  wuBoltRise: -0.1, // Phase 32: 0.13 (stood tall) -> -0.1 (a short crouch)
  /** Phase 32: bolt and sky strike crouch back (was a fixed 0.03 / 0.06) and down (sky was +0.16). */
  wuBoltBack: 0.16,
  wuSkyBack: 0.14,
  wuSkyRise: -0.07,
  /** neckSweep half arc (radians). */
  sweepArc: 0.95,
  /** Head joints stay this far inside the scene edge: scenePad + scenePadHead * scale (m). */
  scenePad: 0.6,
  scenePadHead: 3.2,
  /** How the head joint's offset spreads down the neck: offset * tau^offPow. 2 = stiff base / high arch, lower = the whole neck bends (less stretch). Must be > 1. */
  offPow: 1.7,
  /** Snake wave along the neck (m at scale 1). */
  waveAmp: 0.3,
  /** View-side slow-down while head.slowUntil is running. */
  slowFactor: 0.55,
  /** RECOVERING: the head hangs this high above the floor (m, + 1.4 * scale) and this far out (fraction of length). */
  droopHeight: 1.0,
  droopReach: 0.74,
  /** Reach limits of the head joint from the neck root (fractions of neck length). */
  reachMin: 0.45,
  reachMax: 1.16,
  /** Minimum distance between two head joints = (rA + rB) * this. */
  separation: 1.45,
  /** Lowest point any head joint may go (m above the floor, times scale). */
  floorClear: 1.2
}
