// HYDRA - Agent B tunables: sim rules, attack director, attack hazards. Engine-free.
//
// PHASE 26 DESIGN NOTES (why the numbers are what they are)
// - Phase 25 aimed every attack at where the player stood when the wind-up began. Anybody who keeps moving was
//   never there any more, so a mover took ~0 damage and a statue died in 29 s. Raising damage would only have
//   killed the statue faster. The fix is AIM, not damage: direct attacks now lead by the player's velocity
//   (`leadChance`), a second one covers "the player stops" (feet), area attacks are placed on the path ahead
//   (`cut`). Moving in a straight line / circling at constant speed is now the WORST habit; changing direction on
//   the tell is the answer. At most 2 direct hazards per player and >= `strikeSeparation` apart, the hazards are
//   2-4 m wide and the tell is >= 0.85 s (a running avatar covers ~7 m in that time), so one perpendicular exit
//   always exists.
// - Rear: after `BODY.tailAfter` s behind and within tail reach the tail sweeps (jump it); after `rearSeconds`
//   the body turns. A circling player buys `flankGrace` + the turn time (2-4 s of heads that cannot bite and a
//   clear view of the necks) and then has to earn it again: flanking pays, camping does not.
// - 12 heads vs 3: the budget is 2/3/4/5 simultaneous attacks and the start gap drops from 2.6 s to 0.75 s:
//   21 -> 76 attack starts per minute in the bot. Damage per hit is NOT scaled up (kit.HIT_INVULN 1.1 s caps the
//   rate anyway): many heads mean less free floor and more direction changes, not bigger numbers.
// - Per-hit damage is LOWER than in Phase 25 (7-11, bite 15) because hits now actually land on movers: the bots
//   take, per minute at 3 / 12 heads: standing 123 / 250, strafing blindly 51 / 155, circling 84 / 194, reading
//   the tells 0-23 / 12-33. (Phase 26 numbers; the seal heals of that time are gone, see PHASE 31 below.)
// - Camping an orb: a player standing within `harassRange` of a loose orb gets the nearest heads early (bite when
//   in reach). Absorbing no longer heals (it was a repeatable heal by swapping back and forth).
//
// PHASE 27 "PRECISION COMBAT" (what changed and why)
// - A neck is no longer one HP bar: it has 5 / 4 / 3 segments (generation 0 / 1 / 2+), each with its own
//   durability (`segByGen`, low = tough, high = thin). A neck hit damages ONLY the segment that was hit and the
//   neck is cut where a segment reaches 0. Focused fire (same segment) is therefore the whole game; spraying
//   over five segments needs several times the hits.
// - The player is now ROOTED for every slash (Agent C: none 0.35 + 0.20 s, fire 0.65 + 0.30, frost 0.20 + 0.15,
//   storm 0.40 + 0.20). Damage per second is lower and every slash is a moment a hazard can land, so durability
//   went DOWN (not up): the tension is the stance, not the HP.
// - Top or bottom? Top = fewer hits, but the stump is high (7-10 m: harder to hit when sealing), it regrows
//   faster (`regenCutHigh`), and its children are short and high. Bottom = ~50% more hits, a low stump that is
//   easy to seal with a longer window, but long low children that can bite. See the bot comparison in sim-test.
// - Focus streak (x1.0 / 1.1 / 1.2 / 1.3), exposure (wind-up x1.3, recovering x1.5: state.exposureOf) and the
//   interrupt (poise during a wind-up) all reward hitting the hydra WHILE it attacks, which is exactly when
//   standing still is dangerous.
//
// PHASE 31 / 31b (what changed and why; measured with .tools/sim-test.ts `pace`, `tune`, `first`, `rules`)
// - No hidden help: MERCY and REWARD are gone; the only heal is BAL.essenceHeal on the FIRST absorb of each element.
//   Nothing in src/sim reads a player's HP (PlayerRecord.hp is stored for the HUD of the others, never used by a rule).
// - No overload defeat (31b): RULES.overflow 'hold', state.headCeiling() is technical. The only defeat is the wipe.
// - Numbers: neck durability x1.12 (generation 2+: x0.78 of the old value), damage about half of Phase 30 (ATTACKS),
//   essenceHeal 40, tail maxY 0.6. Everything about tempo (budget, start gaps, wind-ups, the opening, regen) is unchanged.
// - Solo bots, 12 seeds (24 for the sloppy one): expert 1:38 clear, 12/12 wins, 7 damage; normal 2:30, 12/12, 33 damage;
//   sloppy (first-timer model: misses 35% of the tells, 45% of its slashes, 35% of the stumps) 46% wins, clears in
//   ~4:05-4:35, defeats after ~4:15-4:30, peak 7 heads (max 12). With the brief's starting numbers (6-7 per hit, bite
//   12, stomp 20, heal 20) it won 0 of 24 and was dead after 2:22. More HP / heal / a longer seal window only move
//   the TIME of its defeats, not their share: it seals ~52% of its cuts, which is exactly the point where the head
//   count neither grows nor shrinks. What lifts it is the player understanding the seal, not a number here.
// - SIDE arcs, AGGRO (fluid aggro, two or more players only), STOMP.ringClear / counterAfterRing, TWIN (off): below.
import { HYDRA } from '../shared/config'
import type { AttackKind, BladeElement, Element, V3 } from '../shared/types'

export const BAL = {
  // ---- heads -------------------------------------------------------------
  /**
   * Max HP by generation (last value repeats), multiplied by session.hpScale at creation.
   * The minimum fight is 3 originals + 6 first children = 894 HP (Phase 25: 660, cleared in 1:01). The first two
   * generations carry the length of the fight; generations 2+ only exist after a missed seal and are kept cheap
   * (40 / 30), so a player who keeps missing seals still converges instead of drowning.
   */
  hpByGen: [130, 84, 40, 30], // Phase 26 (unused since Phase 27, kept for reference)
  /**
   * Phase 27: durability of each neck segment by generation (last row repeats), index 0 = lowest. x hpScale.
   * The brief's reference for an original was 105 / 95 / 85 / 75 / 68. CHANGED to ~15% less: with the stance the
   * bots' damage per second dropped by a third, and with the reference numbers an imprecise player (half the
   * slashes on a neighbouring segment) needed 25 hits per original and the fight ran past 5 minutes. Children are
   * much cheaper: they are thinner, come in pairs, and each needs a seal on top of the cut.
   * Focused plain-blade hits to cut (6 dmg, streak 1 / 1.1 / 1.2 / 1.3...): original 12 / 11 / 10 / 10 / 9
   * (Phase 26: 22 anywhere), first children (different-element blade, x1.25) 6 / 6 / 5 / 5, later ones 4 / 4 / 3.
   * Measured (sim-test bots, hits that landed per cut original): aimer 9-12, imprecise 15-22, sprayer 36-37.
   */
  // Phase 31: every value x1.12 (was 90/82/74/67/60, 54/48/42/36, 30/26/22). MERCY and REWARD are gone and the
  // jam wants a ~5 minute session: the fight is a little longer, each hit on the player much lighter (ATTACKS).
  segByGen: [
    // Phase 32 (shorter, lower necks are easier to hit: expert bot 1:38 -> 1:17, sloppy bot 46 % -> 58 % wins). Tried the
    // originals x1.1 (111 / 101 / 91 / 82 / 74): the expert did not slow down (1:20) but 3 of 12 sloppy clears went past
    // 5:00. Kept as it was: the first-timer's five minutes matter more than the expert's clear time.
    [101, 92, 83, 75, 67],
    [60, 54, 47, 40],
    // generation 2+ only exists after a MISSED seal: x0.7 of the x1.12 value (34 / 29 / 25). With no overload defeat
    // any more a player who seals half of the stumps must still converge; a player who seals never meets these.
    [24, 20, 18]
  ],

  // ---- player damage to heads ---------------------------------------------
  /**
   * One slash on a neck with the plain blade (0.45 s client cooldown). 7 -> 6 together with the HP above: the
   * pacing bots land at expert ~1:35, normal ~2:25, sloppy ~4:15 (targets 1:30-2:30 / 2:30-4:00 / < 5:00).
   */
  baseDamage: 6,
  /**
   * Per-slash factor by blade. Client cooldowns (Agent C): none 0.45, fire 0.7, frost 0.34, lightning 0.5 s.
   * Sustained single-target factor = mult / cooldown: none 2.2, fire 2.2 (+ burn 3 dps = the best raw damage,
   * but 2 slashes / 1.4 s: a miss hurts), frost 2.3 (many small hits + the slow), lightning 1.6 on the target
   * (+ up to 1.05x spread over three other heads: best with many heads, worst on the last one).
   */
  /**
   * Phase 27 cycles (Agent C, wind-up + recovery, rooted): none 0.55, fire 0.95, frost 0.35, storm 0.60 s.
   * Sustained single-segment factor = mult / cycle: none 1.8, fire 1.9 (+ burn 3 dps on that segment, pierces a
   * second head, breaks a wind-up in one hit - but 0.65 s of wind-up is the longest commitment), frost 1.8
   * (the streak builds fastest, shortest commitment, + slow), storm 1.3 on the target + chains (0.5 / 0.35 / 0.2
   * of a hit into the most damaged segment of up to three other heads: softens everything for the next blade).
   */
  // Phase 28 (owner): storm is the FASTEST blade (cycle 0.30 s), so its per-hit damage and poise drop: about the same
  // single-target damage per second as the plain blade (6*0.5/0.30 = 10/s vs 6/0.55 = 10.9/s), its value is tempo + chain.
  bladeMult: { none: 1.2, fire: 1.8, ice: 0.66, lightning: 0.5 } as Record<BladeElement, number>,
  /** Copy of Agent C's full slash cycles (s): the focus window scales with it. */
  bladeCycle: { none: 0.55, fire: 0.95, ice: 0.38, lightning: 0.3 } as Record<BladeElement, number>,
  /** Head (skull) hits are weak (they chip the TOP segment), but flinch the head. */
  headZoneMult: 0.35,
  headStagger: 0.4,
  /**
   * Exposure comes from state.exposureOf (wind-up 1.3, RECOVERING 1.5). A bite that already lies on the ground
   * (still ATTACKING) counts like RECOVERING, as in Phase 26.
   */
  exposedMult: 1.5,

  // ---- focus fire (host) ---------------------------------------------------
  /**
   * Consecutive neck hits on the SAME segment of a head (any player) within the window: +focusStep per hit, up to
   * focusMax steps (x1.0 / 1.1 / 1.2 / 1.3). Another segment restarts at x1.0. Window = focusWindowBase +
   * focusWindowPerCycle * blade cycle (none 3.0 s, fire 4.0, frost 2.5, storm 3.1): one dodge between two slashes
   * keeps the streak, walking away does not.
   */
  focusStep: 0.1,
  focusMax: 3,
  focusWindowBase: 1.6,
  focusWindowPerCycle: 2.5,

  // ---- interrupt (host) ------------------------------------------------------
  /**
   * Poise a neck hit adds during an attack's wind-up, by blade (x streak factor; head zone x poiseHeadZone; a
   * lightning chain adds poiseChain). Deliberately NOT derived from damage: affinity must not decide whether a
   * friend can be saved. Threshold = ATTACKS[kind].poise x poiseByPlayers[playerCount].
   * Solo: one fire hit (the 0.65 s wind-up has to start in the first third of the tell), two plain / storm hits
   * (the second lands at ~0.9 s of a 1.0-1.3 s tell) or three frost hits on one segment.
   */
  poiseByBlade: { none: 0.5, fire: 1.25, ice: 0.36, lightning: 0.28 } as Record<BladeElement, number>,
  poiseHeadZone: 0.5,
  poiseChain: 0.12,
  poiseByPlayers: [1, 1, 1.3, 1.6, 1.9],
  /** An interrupted head droops, RECOVERING (x1.5), for this long; then it cannot be interrupted again for a while. */
  interruptRecover: 3.2,
  interruptImmunity: 7,
  /** Blade element vs. neck element: a foreign element bites, the neck's own element is shrugged off. */
  affinityDifferent: 1.25,
  affinitySame: 0.75,
  /** One slash can not damage the same head twice: minimum time between two hits of one player on one head. */
  sameHeadHitGap: 0.2,

  // fire: burn damage-over-time, refreshed (not stacked) by every fire hit
  burnSeconds: 3,
  burnDps: 3,
  burnTick: 0.5,
  // ice: slow. Slowed heads wait longer between attacks, wind up slower and stay exposed longer.
  slowSeconds: 3.5,
  slowFactor: 1.6,
  slowRecoverFactor: 1.35,
  // lightning: chain to other active heads near the one that was hit. Chains never sever (leave 1 HP).
  chainRange: 11,
  chainFalloff: [0.5, 0.35, 0.2],

  // ---- sever / regrowth ---------------------------------------------------
  /** SEVERED beat before the stump starts to regenerate (nothing can be done to it). */
  severBeat: 0.8,
  /** Seal window: long enough to run to the right orb (3-4 s), hold 1 s and aim, if the player starts at once. */
  regenSeconds: 10, // Phase 31: 12 / 15 / 18 were tried for the first-timer bot: no measurable difference, so unchanged
  /**
   * Phase 27: the window depends on WHERE the neck was cut: x regenCutLow at the lowest segment (a lot of neck
   * to regrow: 12 s) .. x regenCutHigh at the top one (7.5 s). Not applied to the forced first split. This is
   * what keeps the thin top segment from being always right: with 1.12 / 0.88 the top-cutter bots were 10-20%
   * faster than the bottom-cutters; with 1.2 / 0.75 (10 seeds, noisy): expert top 1:32 / bottom 1:28, normal top
   * 3:21 (it misses more of the short windows: 22 cuts instead of 14) / bottom 2:32.
   */
  regenCutLow: 1.2,
  regenCutHigh: 0.75,
  /** Stumps of later generations (they only exist after a missed seal) regrow slower: +2 s per generation above 1, up to 14 s. */
  regenPerGen: 2,
  regenMax: 14,
  /** Forced first split of an original: short, a story beat. */
  regenForcedSeconds: 5,
  splitSeconds: 1.2,
  growSeconds: 2.0,
  /** Fallen heads keep this distance from each other when possible. */
  dropSpacing: 6,
  dropForward: 2.5,
  essenceHeight: 1.6,
  /** Unowned orbs per element kept in the world; older ones beyond this are retired. */
  maxLooseEssences: 3,

  // ---- players ------------------------------------------------------------
  /** A stale "dead" presence right after a (re)start is ignored for this long. */
  reviveGrace: 1.5,
  /** No wipe defeat before this session time. */
  wipeGrace: 2.0,
  /** Below this speed (m/s, from presence samples) a player counts as standing still. */
  stillSpeed: 1.6,
  /** Presence velocity is clamped to this (teleports, respawns), and its turn rate to this (rad/s). */
  maxTrackedSpeed: 11,
  maxTrackedTurn: 1.3,

  // ---- attack director ----------------------------------------------------
  /**
   * Opening: until the first original is cut (at most openingSeconds) only one attack at a time, far apart.
   * A first-time player who stands still reading the HUD survives about a minute instead of 29 s.
   * Phase 27: 30 -> 40 s and gap 3.0 -> 3.6 s (the first cut takes longer with the stance and a rooted player
   * cannot dodge), start gaps 2.6 / 1.7 / 1.1 / 0.75 -> 3.4 / 2.3 / 1.4 / 0.9 and cooldownMin 2.0 -> 2.6: fewer
   * attacks, each of which matters more because standing still is now part of every slash.
   * Phase 29 (first-timers): 40 -> 60 s and gap 3.6 -> 4.2 s. It ends with the first cut original, so a player who
   * cuts one in the first half minute (the owner: 2:13 clear) never notices; a slow one keeps the calm opening.
   * Slow-first bot (sim-test `first all`, 20 seeds, together with healOnSeverOriginal 25): mean survival 1:51 -> 2:24,
   * dead before 90 s 3/20 -> 1/20; sloppy bot wipes 3-6/20 -> 0/20. Win rates did not move outside the run-to-run noise.
   */
  openingSeconds: 60,
  openingBudget: 1,
  openingGap: 4.2,
  /** Phase 33: the first calmSeconds stay calm (one attack at a time, calmGap apart) even after the first cut. */
  calmSeconds: 0, // Phase 34 (owner): every head fights from the start
  calmGap: 3.8,
  /** Max attacks in wind-up / strike at once, by active head count: 1-3, 4-6, 7-9, 10-12. The tail is extra. */
  budgetByHeads: [2, 3, 4, 5], // Phase 34: unused, see TEMPO.budget
  /** Extra budget by player count (index = players). */
  budgetByPlayers: [0, 0, 1, 1, 2],
  /**
   * Direct attacks (feet / lead) on one player at once, by the same head-count bands. Further ones are area
   * denial on the path. With 1-3 heads only ONE hazard is ever aimed at a player (the other is a cut-off).
   */
  maxAimedByHeads: [1, 2, 2, 2], // Phase 34: [1, 2, 2, 2]
  /** Minimum time between two attack starts, by the same head-count bands. Fewer heads = calmer. */
  startGapByHeads: [3.4, 2.3, 1.4, 0.9], // Phase 31: 3.6 / 2.8 / 1.6 and 3.6 / 3.2 / 1.8 were tried: no measurable help for the sloppy bot, so unchanged
  /** Two direct strikes on one player never land closer together than this. */
  strikeSeparation: 0.6,
  /** First attacks of the three originals after the start (shuffled per session). */
  firstAttackAt: [4.2, 5.1, 6.2], // Phase 28: the first ~3.5 s of a fight started from the lobby are the awakening
  /** Per-head cooldown after an attack / after growing: min + range * random, divided by sqrt(speed). */
  cooldownMin: 2.6,
  cooldownRange: 2.0,
  /** Wind-up gets shorter per generation (floor below: every tell stays >= 0.85 s). */
  windupPerGen: 0.07,
  windupFloor: 0.85,
  /** Area-denial attacks on a STANDING player land this far from them. */
  areaOffsetMin: 4.5,
  areaOffsetMax: 7.5,
  /** Direct attack on a moving player: chance to aim at the predicted position (else at the feet). */
  leadChance: 0.72,
  /** Fraction of the predicted travel that is led (random in this range): never a perfect, undodgeable lead. */
  leadMin: 0.8,
  leadMax: 1.05,
  /** Never aim further than this from the player (m). */
  leadCap: 11,
  /** Path cut-off (area attack on a moving player): this many metres beyond the predicted position. */
  cutAheadMin: 2.5,
  cutAheadMax: 5.5,
  /** Combo: chance that an idle moment opens with an area denial; the follow-up direct attack may start this soon. */
  comboChance: 0.3,
  comboGap: 0.55,
  comboWindow: 1.6,
  /** Heads that are this close to ready may be pulled forward for a combo follow-up / orb harassment. */
  haste: 1.2,
  /** A player standing still for `harassAfter` s within `harassRange` m of a loose orb is harassed. */
  harassRange: 9,
  harassAfter: 0.3,

  // ---- bite ----------------------------------------------------------------
  /** Ground point reachable by a bite: within length * biteReach + biteHead * scale of the neck root (3D). */
  biteReach: 1.35, // Phase 32: necks are 29 % shorter (NECK.length0 5.4): 1.15 -> 1.35 keeps the bite zone about where it was (originals: 8.9 m from the shoulder; the view stretches a neck up to 1.45 x)
  biteHead: 1.6,
  /** Not straight under the root, and only in front of / beside the body (|bearing| below this). */
  biteMinXZ: 2.0,
  biteMaxBearing: 2.0, // Phase 31: unused, replaced by SIDE (same side 2.3, centre 1.9, other side 1.2)
  /** Seconds of the target's velocity the lock leads ("slightly": a sidestep after the tell dodges it). */
  biteLead: 0.4,
  /** Chance that a head whose target is in reach bites instead of using its element (moving / standing target). */
  biteChance: 0.55,
  biteChanceStill: 0.9,

  /** Phase 31 (S6): a head with a segment below woundedFrac of its durability prefers its ranged kind: bite chance x woundedBite. */
  woundedFrac: 0.4,
  woundedBite: 0.35,

  /**
   * Phase 31b: the crown spreads. Above crownFrom living heads a new pair of necks may exceed NECK.maxHeadHeight /
   * maxReachXZ by (living - crownFrom) x crownPerHead metres, at most crownMax (neckMath.childLength `extra`).
   */
  crownFrom: 12,
  crownPerHead: 0.2,
  crownMax: 6,

  // ---- Phase 31 ---------------------------------------------------------------
  /** HP a player gains the FIRST time they absorb each element in a battle (the only heal in the game). */
  essenceHeal: 35, // Phase 35 (owner): 40 -> 25; final (owner): 25 -> 35
  /** Damage (and poise) factor of the one AWAKENED slash that follows such a first absorb. */
  awakenMult: 1.5,
  /** At most one 'heartResisted' per player in this many seconds. */
  heartResistGap: 0.8,
  /** A projectile can be cut from this long before its launch until this long after its landing (latency). */
  interceptSlack: 0.3
}

/**
 * Phase 31 SIDE ARCS (shared convention, AGENT_BRIEF_P31 section 3). A head may use a MOUTH attack (MOUTH_KIND) on a
 * point whose |bearing from the body's facing| is at most sameMax when the point is on the same side of the body as
 * that neck's root, oppMax when it is on the other side, centreMax for a root within centreBand metres of the body's
 * centre line. Side = sign of the body-local x - HYDRA.body.x of root and point. fireBomb and skyStrike (lobbed / from
 * the sky) may go anywhere. Consequence: at the diagonal rear only the near-side breath / bolt heads reach, straight
 * behind (> 2.3 rad) only bombs and sky strikes come (plus the tail, then the turn).
 */
export const SIDE = {
  sameMax: 2.3,
  oppMax: 1.2,
  centreMax: 1.9,
  centreBand: 1.2,
  /** The hazard point itself (lead / cut-off / area offset) may lie this much (rad) outside the arc of the player it is for. */
  aimSlack: 0.25
}
export const MOUTH_KIND: Record<AttackKind, boolean> = {
  fireBreath: true,
  iceBreath: true,
  boltShot: true,
  iceShard: true,
  bite: true,
  neckSweep: true,
  fireBomb: false,
  skyStrike: false,
  tailSweep: false,
  guard: false,
  stomp: false,
  claw: false
}

/**
 * Phase 31 FLUID AGGRO (host). Threat of a player = damage dealt to necks (points, decaying with halfLife) + spikes.
 * A head's score for a player = wThreat x (threat / the highest threat, floor threatFloor) + the terms below; the
 * head watches (HeadRecord.targetId) and attacks the best one. One living player: none of this runs (solo is
 * unchanged).
 */
export const AGGRO = {
  halfLife: 5,
  /** Spikes (points, like damage): a cut, a seal, a broken wind-up, a projectile cut out of the air. */
  cut: 30,
  seal: 30,
  interrupt: 22,
  intercept: 8,
  /** Below this the highest threat does not count as full (nobody has hurt the hydra yet: closeness and reach decide). */
  threatFloor: 20,
  wThreat: 1,
  /** Winding up a slash at a head right now / standing at a loose orb. */
  winding: 0.15,
  harass: 0.25,
  /** Closeness to the body: x (1 - distance / closeRange), 0 beyond. */
  close: 0.2,
  closeRange: 30,
  /** Reach of THIS head: inside its side arc, on its own side of the body, within its bite reach. */
  inArc: 0.15,
  sameSide: 0.1,
  bite: 0.15,
  /** Outside every arc of this head (it could only watch): as good as never chosen while anybody else is in reach. */
  outOfArc: -0.6,
  /** Hysteresis: the current target keeps this bonus, and is kept for at least minHold s unless dead / gone / out of arc. */
  stick: 0.3,
  minHold: 1.5,
  /** x share of the OTHER heads already watching that player: two equal threats get split, one clear threat draws all. */
  crowd: 0.25,
  noise: 0.08,
  /** Each head reconsiders every evalMin + evalRange x random seconds (staggered) and when its attack ends. */
  evalMin: 1.0,
  evalRange: 0.5,
  /** Attack target of a head = the same score + this for a harassed / combo player - this when no direct attack fits on them any more. */
  opportunity: 0.6,
  saturated: 0.35,
  /** BODY facing: main threat = threat share + rear x seconds behind (capped) + stick for the current one. */
  rear: 0.3,
  rearCap: 1.5,
  mainStick: 0.25,
  /** Flank pressure: a head on the side of a target that stands at the flank may attack `BAL.haste` early. */
  flankHaste: true
}

/**
 * Phase 31 (S5) TWIN BITE, a rare set piece: while ONE bite is winding up on a player, a head rooted on the other
 * side of the body that can reach them too starts its own bite gapMin..gapMax s after the first (its own lock point
 * at its own wind-up, its own full tell). Never in the opening, never below minHeads active heads (and with 1-3
 * heads BAL.maxAimedByHeads allows only one direct attack anyway), the two strikes at least gapMin apart, at most
 * BAL.maxAimedByHeads direct attacks on the player as always. kit.HIT_INVULN (1.1 s) means the pair can cost one hit
 * at most: it is area denial with a rhythm (dodge, keep moving), not double damage.
 */
export const TWIN = {
  // SWITCHED OFF (Phase 31b: dropped). Measured before switching it off: children are rooted high on their parent's
  // stump, so two heads from different sides that both reach one player are rare (0 twin bites in 150 s on a
  // player standing in reach of a 6-headed hydra). The code path is inert while this is false.
  enabled: false,
  minHeads: 4,
  gapMin: 0.6,
  gapMax: 0.8,
  /** The second head must be ready within this many seconds (it is pulled forward). */
  haste: 2.5,
  /** Chance per opportunity, and seconds until the next twin bite may come. */
  chance: 0.6,
  cooldown: 22
}

/** Body turning, walking and the rear. Angles in radians, times in seconds. */
export const BODY = {
  // ---- walk (Phase 27): short heavy steps inside HYDRA.roam ----
  /** Metres per second (mean; the ease peaks at 1.5x) and step length limits. */
  walkSpeed: 1.3,
  walkMin: 1.6,
  walkMax: 4.5,
  /** No walking in the first seconds of a fight, and this long between two walks (shorter when everybody is far). */
  walkFirstAt: 7,
  walkHold: 5,
  walkHoldFar: 1.5,
  /** Everybody further than walkFar from the body centre: approach until the nearest player is walkPrefer away. */
  walkFar: 17,
  walkPrefer: 13.5,
  /** Nobody far and the body off its home for walkHomeAfter s without a walk: drift back (at most walkHomeStep). */
  walkHomeAfter: 9,
  walkHomeStep: 3,
  /** A big turn (>= walkTurnAngle) on a circling player comes with a side step of this length towards them. */
  walkTurnAngle: 1.2,
  walkTurnStep: 2.2,
  /** The destination keeps this distance (body centre) from every loose orb and living player, unless it moves away from them. */
  walkClearOrb: 9,
  walkClearPlayer: 10,
  /** No turn while the threat is within this angle of the facing. */
  deadzone: 0.6,
  /** The threat must stay outside the deadzone this long before the body re-faces it (the flanking reward). */
  flankGrace: 2.4,
  /** A player behind (HYDRA.rearAngle) for this long forces the turn at once. */
  rearSeconds: 2.0,
  /** ...and for this long within tail reach triggers the tail sweep first (the turn follows the sweep). */
  tailAfter: 1.1,
  tailCooldown: 5.0,
  /** Turn duration = turnBase + |angle| * turnPerRad, clamped: 180 deg = 2.0 s, 100 deg = 1.35 s. */
  turnBase: 0.55,
  turnPerRad: 0.46,
  turnMin: 0.8,
  turnMax: 2.0,
  /** A turn aims at where the threat will be this many seconds later (its angular speed about the body). */
  turnLead: 1.6,
  /** After a turn the body holds for this long (no jitter). */
  hold: 1.2,
  /** Threat weight of a player grows per second spent behind, so in multiplayer nobody camps the rear for free. */
  rearWeightPerSec: 0.5
}

export interface AttackSpec {
  /** Seconds (before slow / generation scaling). `activeOriginal` replaces `active` for generation 0. */
  windup: number
  active: number
  activeOriginal?: number
  recover: number
  /** Damage to a player per hit. */
  damage: number
  /** Poise needed during the wind-up to break it (0 = cannot be interrupted). Breaths are the heavy ones. */
  poise: number
  /** The body does not walk (and no walk starts) during wind-up + strike. */
  planted?: boolean
}

/**
 * Timings are written into each AttackRecord by the host; the runtime derives everything from the record.
 * Phase 31 damage (no MERCY any more, so every number is what a hit really costs at any HP): fireBreath 8 -> 4,
 * fireBomb 9 -> 4, iceBreath 7 -> 4, iceShard 7 -> 4, boltShot 8 -> 5, skyStrike 7 -> 4, bite 15 -> 7, tailSweep
 * 12 -> 6, stomp 26 -> 10; HAZ burnDamage / patchDamage 4 -> 2.
 * WHY SO LOW (measured, .tools/sim-test.ts `pace` / `tune`): the brief's starting set (6 / 7 / 6 / 6 / 7 / 6, bite 12,
 * tail 10, stomp 20, heal 20) killed the first-timer bot in every one of 12 fights after ~1:55 (17 hits); 5 / 5 / 5 / 5 /
 * 6 / 5, bite 9, stomp 12, heal 30: 0-3 of 12 wins, dead after ~3:10. The old MERCY made a hit below 45 HP cost
 * x0.45 (8 -> 3.6) and REWARD healed x4 below 50 HP: these numbers are what a struggling player really paid in
 * Phase 30, now paid by everybody and visible. An expert takes 1-2 hits per battle either way.
 * NOTE for Agent P: no hazard reaches player/tuning STANCE.heavyHit (14) any more.
 */
export const ATTACKS: Record<AttackKind, AttackSpec> = {
  fireBreath: { windup: 1.3, active: 2.1, recover: 1.1, damage: 5, poise: 1.2, planted: true },
  fireBomb: { windup: 1.05, active: 1.5, activeOriginal: 2.0, recover: 0.7, damage: 4, poise: 1.0 },
  iceBreath: { windup: 1.25, active: 2.4, recover: 0.9, damage: 5, poise: 1.2, planted: true },
  iceShard: { windup: 1.0, active: 1.25, recover: 0.6, damage: 3, poise: 1.0 },
  // bolt: the LOCKED line is shown for windup * (1 - HAZ.boltShot.lockAt) = 0.74 s
  boltShot: { windup: 1.2, active: 0.45, recover: 0.5, damage: 5, poise: 1.0 },
  skyStrike: { windup: 1.1, active: 1.2, recover: 0.5, damage: 3, poise: 1.0 },
  // bite: the hardest single hit, and the best punish: head on the ground for 0.65 * active + recover = 3.4 s
  bite: { windup: 1.0, active: 0.9, recover: 1.7, damage: 9, poise: 1.0, planted: true },
  neckSweep: { windup: 1.0, active: 0.9, recover: 2.4, damage: 11, poise: 1.0, planted: true }, // not scheduled (optional kind)
  tailSweep: { windup: 1.05, active: 0.85, recover: 1.0, damage: 8, poise: 0 },
  // Phase 29 ELEMENTAL GUARD: not an attack (no hazard, no damage, poise 0 = cannot be interrupted). The record's real
  // times come from GUARD below (windup = travel time of that head, active = GUARD.hold, recover = GUARD.droop).
  guard: { windup: 0.25, active: 0.9, recover: 2.2, damage: 0, poise: 0 },
  // Phase 30 TITAN STOMP (the BODY, headId 0). windup = rearing up + the hang (neckMath.stompLift), active = the slam
  // (HYDRA.stomp.slamAt) + the time the ring needs to reach waveMax, recover = the body settling. See STOMP below.
  stomp: { windup: 1.8, active: Math.round((HYDRA.stomp.slamAt + HYDRA.stomp.waveMax / HYDRA.stomp.waveSpeed) * 100) / 100, recover: 2.5, damage: 15, poise: 0, planted: true },
  // Phase 33 CLAW (the BODY): the foot lands at windup + HYDRA.claw.slamAt and stays for the rest of `active`.
  claw: { windup: 0.9, active: 0.6, recover: 1.1, damage: 8, poise: 0, planted: true }
}

/**
 * Phase 33 CLOSE QUARTERS (host). A player who stays within `range` m of the body's ellipse (front / sides: the tail
 * owns the rear) for `after` s is answered: a claw slam by the nearer front foot when it can reach them, and the heads
 * in reach prefer the bite (pulled forward by BAL.haste). Nothing of it runs during a stomp, a turn or a walk, and the
 * claw never lands within `separation` of another strike on that player.
 */
export const CLOSE = {
  enabled: true,
  range: 4.5,
  maxBearing: 1.9,
  after: 0.9,
  /** No claw before this session time; seconds between two claws by rage level (bloodlines sealed), x openingFactor in the opening. */
  firstAt: 8,
  cooldown: [7, 5.5, 4.2, 4.2],
  openingFactor: 1.6,
  separation: 1.2,
  lead: 0.25
}
/** Phase 33: no breath at a target (or aim point) nearer than this to the body centre: the jet cannot honestly leave the mouth that way (m). */
export const BREATH_MIN: Partial<Record<AttackKind, number>> = { fireBreath: 11.5, iceBreath: 13 }

/**
 * Phase 30 TITAN STOMP scheduling (host). A set piece: rare, announced by silence (no head starts an attack once it
 * is due), never overlapping another hazard, and it opens the hydra afterwards.
 * Timeline of one stomp (s after record.start, shipped numbers): 0 rear up .. 1.22 hang .. 1.8 drop .. 1.96 SLAM, the
 * ring (1 m band) leaves targetPos at 9 m/s: it has passed a player 6 m away at 2.74 s, 12 m at 3.40, 20 m at 4.29,
 * 30 m (the far corner) at 5.40 .. 3.52 `quietRing`: until here NO head starts a wind-up at anybody .. from then on a
 * head may start one at a player only if it begins to hurt >= `ringClear` (0.7 s) after the ring has passed THAT
 * player (Phase 31b; a player 12 m away: first possible hurt 4.37 s, 20 m: 4.99 s, 30 m: 6.10 s) .. the counter window
 * of a player ends `counterAfterRing` (2.5 s) after the ring passed them (6 m: 5.24 s, 12 m: 5.90 s, 20 m: 6.79 s) ..
 * 7.79 the record ends and the body may turn / walk / sweep its tail again.
 * Before the slam nothing can meet the ring either: a stomp only starts when no hazard is in wind-up / in the air /
 * striking, and the slam is 1.96 s after that.
 */
export const STOMP = {
  enabled: true,
  /** Never before this session time, and never during the first-timer opening (see BAL.openingSeconds). */
  firstAt: 28,
  /**
   * Phase 31 (S4): nothing a head aims at a player may start to hurt before the ring has passed THAT player by this
   * many seconds (ring arrival = slam + distance / waveSpeed, later for somebody running away from it). quietRing
   * alone let a strike and the ring meet on a player near the arena edge (the ring runs to 30 m).
   */
  ringClear: 0.7,
  /** After the opening ended (first original cut) the first stomp waits at least this long. */
  afterOpening: 6,
  /** Seconds between the end of one stomp record and the next being due, by head-count band (1-3, 4-6, 7-9, 10-12) + random * range. */
  cooldownByHeads: [34, 30, 26, 22],
  cooldownRange: 8,
  /**
   * Ring centre = where the front feet land. Body-local: the neutral midpoint between the front feet is (24, 0, feetZ)
   * (Agent A's rig); the feet land `forward` metres in front of it (the animation reaches at most ~2.5-3.0 m).
   */
  feetZ: 26.3,
  forward: 2.0,
  /** No head attack / guard starts from the stomp's start until the ring has run this far (m). */
  quietRing: 14,
  /**
   * Counter window (x BAL.exposedMult on every neck hit, nothing guards). Phase 31b: per PLAYER. It opens at the slam
   * and closes counterAfterRing seconds after the ring (its whole band) has passed the player who strikes:
   * slam + (distance + waveWidth) / waveSpeed + counterAfterRing. A player 6 m from the ring centre: 3.3 s after
   * the slam, 12 m: 3.9 s, 20 m: 4.8 s, 30 m (the far corner): 5.9 s = the end of the record.
   * counterSeconds is what is left of the old global rule: the shortest window anybody has (a player standing ON
   * the landing point: 2.6 s), i.e. for this long after the slam the necks are open to EVERYBODY - the number for
   * the pose (Agent H) and the earliest moment the COUNTER cue may end (Agent U).
   */
  counterAfterRing: 2.5,
  counterSeconds: 2.6,
  /** Due but no clean moment (body turning, attacks still running) for this long: give up and try again `retry` s later. */
  maxHold: 6,
  retry: 9
}

/**
 * Phase 29 ELEMENTAL GUARD (host decision only; the block itself is real collision on the shooter's client).
 * A head of the SAME element as a player's blade throws its head into the path of a slash that is being wound up
 * at another head. Blade tempo decides how much it protects (slash leaves after wind-up, then flies 12-15 m):
 *   storm 0.14 s + ~0.2 s flight: the guard (0.37 s at the very best) is late for the slash that triggered it and
 *         shields the next ~2-3 of a held burst; frost 0.20 + ~0.25: late for the first, shields ~2; fire 0.60 +
 *         ~0.55: always in time, but the fire wave passes through TWO heads (player/tuning maxHits 2), so it hits
 *         the guard AND the head behind it: a fire guard protects nothing and is kept rare (`fireFactor`).
 * Measured numbers: .tools/sim-test.ts `guard` (lab per blade) and `bots` (clear times, guards on / off).
 */
export const GUARD = {
  /** Master switch (false = the hydra never guards; everything else keeps working). */
  enabled: true,
  /** Honest reaction: seconds between seeing the wind-up and the neck starting to move (random in the range). */
  delayMin: 0.12,
  delayMax: 0.3,
  /** Head travel: metres per second (x sqrt(head speed)), never faster than travelMin; farther than travelMax s = no guard. */
  travelSpeed: 16,
  travelMin: 0.25,
  travelMax: 0.7,
  /** A frost-slowed head travels this much slower (slowing the same-element head is a way to beat its guard). */
  slowTravel: 1.35,
  /** It holds in the path this long, then droops for `droop` s (RECOVERING, x1.5: the punish window; 3.1 s out of the fight). */
  hold: 0.9,
  droop: 2.2,
  /** Chance per wind-up that a free head reacts, by generation: big heads are the reliable shields, small ones flinch less often. */
  // Phase 30: 0.7 / 0.6 / 0.45 / 0.35 -> 0.9 / 0.8 / 0.65 / 0.55 (the owner never saw a guard: see the diagnosis at `reach`)
  chanceByGen: [0.9, 0.8, 0.65, 0.55],
  /** x chance against a FIRE wind-up: fire cleaves through the guard, so guarding it is a gift to the player; rare on purpose. */
  fireFactor: 0.7,
  /**
   * Phase 30: when no head of the blade's element is free and in reach, any other free head may guard: x otherFactor
   * (elemental blade) / x plainFactor (plain blade, never in the opening). Such a guard takes the hit at full weight
   * (mostly on the skull: x0.35), so it is a body block, not a wall. 0 = only same-element guards (Phase 29).
   */
  otherFactor: 0.3,
  plainFactor: 0.15,
  /** Phase 31 (S6): x chance when the head that would be hit has a segment below BAL.woundedFrac (the others protect the wounded one). */
  woundedFactor: 1.5,
  /** Per head: no second guard for cooldownMin + random * cooldownRange s (5-8 s) after it decided to guard. */
  cooldownMin: 5,
  cooldownRange: 3,
  /** Guards in the air / holding at once with <= 6 active heads / with more: never a wall, even at 12 heads. */
  maxAtOnce: [1, 2],
  /** Hard cap of guard starts in any 60 s, all heads together ("never more guarding than slashing"). */
  perMinute: 4, // Phase 30: 6 -> 4 (more heads may guard now)
  /** Where the head goes: on the slash path, this far in front of the point the slash would hit (first that is reachable). */
  standoff: [2.2, 3.2, 4.4],
  /**
   * Reachable = within neck length x reach + reachHead x scale of the guard's own neck root (WORLD), like the bite
   * rule. Original: 11.1 m, first child (5.6 m neck): 8.2 m. Inside what the view can really do (hydra/viewConfig
   * guardReachMax 1.45 x length + the head; measured exact up to 11.4 m for originals), so a decided guard is on target.
   * Consequence (honest geometry): a head on the far shoulder cannot shield across the body (storm heads guarding the
   * fire side need ~1.9 x their neck) unless the player's line of fire passes on their side.
   */
  // Phase 30 DIAGNOSIS (sim-test `pace`, 7856 elemental + plain wind-ups of three bots -> 46 guards): 39% plain blade,
  // 25% the target was winding up / drooping (the bots, like the owner, slash what is open), 16% no other living head
  // of the blade's element, 10% no free head could reach the path, 5% busy / wounded / on cooldown; of the 103 that got
  // to the roll 46 guarded. Changed: reach to the view's real limit (1.3 / 1.2 -> 1.45 / 1.25), a head that is WINDING
  // UP may be shielded (x windupFactor), any head on the path may be the protected one, chances up.
  reach: 1.45,
  reachHead: 1.25,
  /**
   * What may be shielded besides an idle / growing head: a head in the STRIKE phase of its attack (true), a head
   * that is WINDING UP (false: that is the interrupt window and stays the player's). A head drooping after its attack
   * or lying on the ground after a bite is never shielded.
   */
  shieldStrike: true,
  shieldWindup: true,
  /** x chance when the protected head is winding up (it stays the interrupt window most of the time). */
  windupFactor: 0.6,
  /** Never lower than this (m; it must not lie on the players), and never closer than this to the shooter. */
  minY: 1.5,
  minFromPlayer: 5,
  /**
   * SEALING IS NEVER BLOCKED: no guard when the slash path passes within this distance of any pending stump, and the
   * guard point keeps this distance from every line "living player -> pending stump". A guard that is already up
   * when somebody then winds up at a stump behind it is dropped at once (it droops).
   */
  stumpClear: 2.6,
  /**
   * A wounded head does not volunteer: every segment must have at least this fraction of its durability and this
   * many points (x hpScale). A full storm burst into a guard costs ~9, a fire hit 8-11: guarding never cuts the guard.
   */
  minSegFrac: 0.4,
  minSegHp: 14,
  /** Damage factor on the guard while it travels / holds (braced: NOT the x1.3 of an attack wind-up). */
  braceMult: 1,
  /** After a guard the head's own next attack is not before this (it keeps the cooldown it had: guards do not thin the attacks). */
  attackDelayAfter: 0.8,
  /** Slash path length that is examined (m): the shortest slash range is 30. */
  pathLength: 30
}

/** Hazard shapes (metres / seconds). Used by src/attacks/patterns.ts + hazards.ts. */
export const HAZ = {
  /** burnLinger: the strip the flame passed keeps burning this long (short-lived burning ground). */
  fireBreath: { halfSweep: 6.5, radius: 2.3, streamRadius: 0.9, sweepEnd: 0.9, maxY: 3, burnLinger: 1.5, burnRadius: 0.72, burnDamage: 2 },
  fireBomb: { radius: 3.6, flight: 1.05, apex: 5.5, secondDelay: 0.6, secondOffsetMin: 5, secondOffsetMax: 7.5, maxY: 3.2 },
  /** A wall: 6 patches over near + far metres along the line body -> target; they stay until the end of `active`. */
  iceBreath: { near: 4.5, far: 6.5, patches: 6, patchRadius: 1.8, breathPart: 0.42, streamRadius: 0.9, patchDamage: 2, patchMaxY: 0.7 },
  iceShard: { count: 5, spacing: 2.6, jitter: 1.4, interval: 0.17, flight: 0.5, radius: 1.5, maxY: 2.6 },
  /** lead: fraction of the target's travel until the shot that the lock leads. */
  boltShot: { lockAt: 0.38, radius: 1.1, overshoot: 8, flash: 0.25, lead: 0.85 },
  /** lineStep: with a moving target the strikes run along its path, this far apart. */
  skyStrike: { count: 5, spreadMin: 2.8, spreadMax: 7.5, interval: 0.28, radius: 2.2, pillar: 0.22, lineStep: 3.3 },
  bite: { radius: 1.9, maxY: 2.4 },
  /** Tail: hits feet below maxY between `inner` and tail length + pad from the tail base. */
  tailSweep: { maxY: 0.6, pad: 0.5, inner: 1.2 } // Phase 31: 1.1 -> 0.6 (Agent A: a ~1.1 m jump could not clear 1.1; the tail is meant to be jumped)
}

/**
 * Phase 31: NO hidden help. The old MERCY (hits x0.45 below 45 HP) and REWARD (heals on cut / seal, x4 below 50 HP)
 * are gone: the owner could not see them and they made no sense in the fiction. What a hit costs is ATTACKS[kind]
 * .damage, always. The ONLY heal is BAL.essenceHeal: the first time a player absorbs each element in a battle
 * (essenceAbsorbed.heal; at most 3 x per player and battle, the host keeps the record in session.taken).
 */
/**
 * Phase 31c (main) THE HYDRA RAGES. Index = bloodlines sealed for good (state.rageLevel(): 0, 1, 2; 3 = heart).
 * Each sealed bloodline makes what is left more dangerous: every hit x damage, each head's own cooldown x cooldown,
 * and the attack rhythm (budget / start gap / aimed hazards) is read `bandShift` bands higher than the head count says.
 * Why: Agent S's base damage is low on purpose (no hidden mercy any more, and a first-timer must survive their first
 * minutes), which left a good player at full health again and let the fight fade out with the last lonely head. With
 * this the opening stays gentle and the LAST third is the hardest: stomp 10 -> 11 -> 12, bite 7 -> 8 -> 8, and a denser rhythm.
 * It is announced on screen and by a roar, and depends on progress only - never on a player's HP. enabled false = off.
 */
// Measured (sim-test pace, 12 seeds): with damage 1.25 / 1.5 the sloppy (first-timer) bot fell from ~46 % wins to 2 of 12, while the
// expert bot (1.3 hits per fight) did not notice: per-hit damage only punishes the weak player. So the ramp is mild.
// With 1.1 / 1.2 and one band of rhythm it was still 3 of 12 (5 of 12 without). DECISION (main): SWITCHED OFF for the jam build.
// The judges are first-time players; a ramp that costs them the fight and that a good player does not feel is a bad trade.
// The heart rite and the finale are the climax instead. Set enabled true to try it (the HUD line and the roar follow).
// Phase 33 (owner: "the start is hard, and every sealed original makes it easier"): ON again, but as RHYTHM and body presence
// only. Damage is never raised. gap = time between attack starts, windup = originals' tells (BAL.windupFloor stays), stomp =
// stomp cooldown; CLOSE.cooldown is the claw's. Level 0 is a little CALMER than before, levels 1 and 2 more insistent.
export const RAGE = { enabled: true, damage: [1, 1, 1, 1], cooldown: [1, 0.9, 0.7, 0.7], bandShift: [0, 0, 0, 0], gap: [1, 1, 1, 1], windup: [1, 0.96, 0.92, 0.92], stomp: [1, 0.85, 0.55, 0.55], walk: [0, 1, 2, 2], budget: [0, 0, 0, 0] }
export const rageDamage = (base: number, level: number) => (RAGE.enabled ? Math.max(1, Math.round(base * (RAGE.damage[Math.min(3, Math.max(0, level))] ?? 1))) : base)

/**
 * Phase 34 INDEPENDENT HEADS (owner: "three heads must really attack at once, from several directions, with short gaps").
 * Until Phase 33 the director was one queue: one start per 3.4-4.2 s for the whole creature, one direct hazard at a time
 * with 1-3 heads, one attack at a time in the opening, 1.8-2.2 s of recovery plus 2.6-4.6 s of rest per head. Now every
 * head runs its own clock: wind-up + strike + recovery (ATTACKS) + its own short rest; the creature as a whole only has
 * a ceiling (budget) and a tiny stagger (gap) so that two tells never begin on the same frame.
 * Cycle (start to start, originals): fire bomb ~4.0, breath ~4.8; frost shards ~3.2, breath ~4.9; bolt ~2.5, sky ~3.1 s.
 */
export const TEMPO = {
  /** Attacks in wind-up / strike at once by living heads: 1, 2, 3-6, 7-12, 13-24, 25+ (a ceiling, not a target). */
  budget: [1, 2, 3, 4, 5, 6],
  budgetFrom: [1, 2, 3, 7, 13, 25],
  /** Seconds between two starts of the whole creature (readability, never a queue). */
  gap: 0.38,
  /** Phase 35: the first minute, as long as no original has been cut: this many attacks at once. */
  learnSeconds: 60,
  learnBudget: 2,
  /** Rest of a head after its recovery, by element: min + range x random, / sqrt(speed). */
  rest: { fire: [0.15, 0.7], ice: [0.1, 0.5], lightning: [0.05, 0.4] } as Record<Element, [number, number]>,
  /** Many heads share the ceiling: from this many on the rest grows (x living / restFrom), so nobody hogs the slots. */
  restFrom: 6,
  /** Breaths (long, wide, body-planting) running at once: below / from 7 living heads. */
  breaths: [1, 2]
}
/**
 * Phase 35 LAST STAND (owner: "with 3-4 heads left the tension is gone"). state.lateStage(): 0 = normal; 1 = all three
 * originals were cut, at least `minSealed` necks are sealed for good and 4 or fewer heads live; 2 = the same with 2 or
 * fewer. Never at the start (originals alive), never when the hydra has grown again. Rhythm and body only: no head
 * comes back, no neck heals, no damage goes up. Index = stage.
 */
export const LATE = {
  enabled: true,
  minSealed: 2,
  /** Rest between a head's attacks, claw / stomp / tail cooldowns (factors). */
  rest: [1, 0.6, 0.25],
  claw: [1, 0.75, 0.55],
  stomp: [1, 0.8, 0.5],
  tail: [1, 0.75, 0.6],
  /** The body walks when the nearest player is further than far, until prefer; faster; waiting hold s between walks. */
  far: [0, 12.5, 11],
  prefer: [0, 9.5, 8.5],
  speed: [0, 1.7, 2.0],
  hold: [0, 1.2, 0.8],
  clearPlayer: [10, 7.5, 7],
  clearOrb: [9, 7.5, 7],
  /** Turns sooner after a player who circles (factor on flankGrace). */
  flank: [1, 0.7, 0.5]
}
export const KIND_OF: Record<Element, { A: AttackKind; B: AttackKind }> = {
  fire: { A: 'fireBreath', B: 'fireBomb' },
  ice: { A: 'iceBreath', B: 'iceShard' },
  lightning: { A: 'boltShot', B: 'skyStrike' }
}

// ---------------------------------------------------------------------------
// Seed layout (AttackRecord.seed). The host packs its aiming decisions into fixed bits so that every client
// derives the same hazard from the record alone:
//   bit 0      direct (aimed at the player: feet or lead) vs. area denial
//   bit 1      tailSweep side (shared contract: neckMath.tailAngle)
//   bit 2      sweep direction of fireBreath / iceShard along the frame's side vector (1 = +side)
//   bit 3      heading valid (the target was moving)
//   bits 8-15  heading of the target's velocity, 256 steps about +Y (0 = +Z, towards +X)
//   the rest   random
// ---------------------------------------------------------------------------
export const SEED_FIXED_MASK = 0xff0f
export const isDirectSeed = (seed: number) => (seed & 1) === 1
export const seedSweepSign = (seed: number) => ((seed & 4) !== 0 ? 1 : -1)
export function packHeading(vx: number, vz: number): number {
  const a = Math.atan2(vx, vz) / (Math.PI * 2)
  return (Math.round((a - Math.floor(a)) * 256) & 255) << 8
}
/** Unit heading of the target when the attack was aimed, or null (it stood still). */
export function seedHeading(seed: number): V3 | null {
  if ((seed & 8) === 0) return null
  const a = (((seed >> 8) & 255) / 256) * Math.PI * 2
  return { x: Math.sin(a), y: 0, z: Math.cos(a) }
}

/** Seconds from record.start until the hazard reaches `targetPos` (what the host leads by). */
export function impactDelay(kind: AttackKind, windup: number, active: number): number {
  switch (kind) {
    case 'fireBreath':
      return windup + active * HAZ.fireBreath.sweepEnd * 0.5
    case 'fireBomb':
      return windup + HAZ.fireBomb.flight
    case 'iceBreath':
      return windup + (active * HAZ.iceBreath.breathPart * HAZ.iceBreath.near) / (HAZ.iceBreath.near + HAZ.iceBreath.far)
    case 'iceShard':
      return windup + 2 * HAZ.iceShard.interval + HAZ.iceShard.flight
    case 'claw':
      return windup + HYDRA.claw.slamAt
    case 'bite':
    case 'neckSweep':
      return windup + active * 0.35
    default:
      return windup
  }
}
