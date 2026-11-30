// HYDRA - contextual onboarding (Phase 28; Phase 31 first-time-judge pass). Each line is shown once per scene load
// unless noted, never pauses the game.
// Two channels ("quiet screen"):
//   * the LOW line (small, above the vitals panel) carries the teaching lines. Only src/ui writes showHint(); lines are
//     queued so two events in the same second do not overwrite each other.
//   * the CENTRE of the screen is reserved. From here only these go there: the first forced split (ONE FALLS. TWO
//     RISE. - the special, framed line) and the heart rite (exposed / a seal set / my strike did nothing). The HUD
//     itself adds NEED <ELEMENT>, the stomp's cue (get ready / JUMP! / COUNTER!), the absorb prompt and respawn.
// Sealing is CYCLIC (config.SEALED_BY: key = neck element, value = the only blade that seals it). Every text that
// names the rule derives it from SEALED_BY and ELEMENT_LABEL, so it can never drift from the rule.
// Rules these lines must respect:
//   - only the WIND-UP of a slash roots me (I can move the moment the slash leaves); a neck is cut where it is hit;
//     hitting a head during its wind-up can break its attack;
//   - EVERY one of the three original heads regrows as two whatever is done to its stump (sim: forced = generation 0);
//     only the stumps of the NEW (regrown) heads can be sealed. The lines say "the first three heads" / "the new heads";
//   - the ONLY heal is the first absorb of each element by a player (essenceAbsorbed.heal); it also awakens one slash;
//   - the exposed heart needs one strike of EACH element (session.heart).
//
// The lines, in the order a first-time player meets them (key -> trigger):
//   aim       fight begins (or I join one)                 AIM AT A NECK. CLICK TO SLASH.
//   root      my first wind-up                             THE WIND-UP ROOTS YOU. MOVE THE MOMENT THE SLASH LEAVES.
//   spot      my first neck hit                            KEEP HITTING THE SAME SPOT. A NECK IS CUT WHERE YOU STRIKE.
//   dash      the first hit I take (not if I dashed before) PRESS F TO DASH OUT OF DANGER.          (Phase 34, DASH.enabled)
//   sever     the first sever of an original               THE FIRST THREE HEADS ALWAYS GROW BACK AS TWO.
//   orb       any first sever, 2.2 s later                 WALK UP TO THE ORB, AIM AT IT AND HOLD LMB TO ABSORB.
//   (orb nag) plain blade, an orb lying there for 14 s     WALK UP TO THE ORB AND HOLD LMB ON IT.   (once)
//   late      lateStage 2, once per battle (Phase 36)      THE LAST HEADS FIGHT FOR THEIR LIVES.
//   two       the first forced split begins (CENTRE)       ONE FALLS. TWO RISE.
//   after     that split is done                           THE NEW HEADS CAN BE SEALED: CUT ONE, THEN STRIKE ITS STUMP.
//   got_<el>  I absorb an element for the first time       <EL> ESSENCE ABSORBED.  YOUR BLADE SEALS <NECK> STUMPS.
//   heal      my first absorb that healed me               EVERY NEW ESSENCE HEALS YOU AND AWAKENS YOUR NEXT SLASH.
//   back      my absorb swapped an essence                 YOUR OLD ESSENCE RETURNED TO ITS FALLEN HEAD.
//   sealnow   a sealable stump appears, I hold its blade   YOUR BLADE SEALS THIS STUMP. STRIKE IT BEFORE IT SPLITS!
//   need      a sealable stump appears, I do not           A <NEED> BLADE SEALS THIS <NECK> STUMP.  ABSORB A <NEED> ORB.
//   sealed    my first seal                                SEALED FOR GOOD. THAT STUMP WILL NEVER GROW BACK.
//   (line)    every head of one element sealed (CENTRE)    ALL <EL> HEADS SEALED   n / 3
//   forced    I slash the stump of an original             THE FIRST THREE HEADS CANNOT BE SEALED. SEAL THE NEW ONES.
//   swap      my slash was refused (wrong / no essence)    A <NEED> BLADE SEALS THIS <NECK> STUMP.  ABSORB A <NEED> ORB.
//   break     a head winds up at me after 20 s             HIT A HEAD WHILE IT WINDS UP TO BREAK ITS ATTACK.
//   cut       a bomb / shard volley at me after 45 s       SLASH A FIRE BOMB OR AN ICE SHARD TO CUT IT OUT OF THE AIR.
//   guard     the first elemental guard starts             A HEAD SHIELDED ANOTHER. STRIKE IT WHILE IT DROOPS.
//   danger    danger level 1 or 2 (7+ heads)               THE HYDRA GROWS. EVERY HEAD ATTACKS: SEAL THE STUMPS OF THE NEW HEADS.
//   (growth)  headMilestone 12 / 24 / 48 / 96 (CENTRE)     n HEADS  -  <a title>      (never a defeat: an achievement)
//   (heart)   the heart is exposed (CENTRE, every time)    STRIKE THE HEART ONCE WITH EACH ELEMENT
//   (heart)   a seal is set (CENTRE, every time)           <EL> SEAL SET   n / 3
//   (heart)   my strike did nothing (CENTRE, every time)   YOUR BLADE HAS NO ESSENCE. TAKE AN ORB.  /  THE <EL> SEAL IS ALREADY SET. TAKE ANOTHER ESSENCE.
// The TITAN STOMP has no line here any more: the HUD draws its cue from the record on EVERY stomp (ui/index.tsx
// stompCue: a calm GET READY while the body rears up, JUMP! only while a press clears the ring, COUNTER! after it).
// Phase 31b: no head count loses the fight (the only defeat is the wipe); nothing here mentions a limit.
//
// Phase 30: not every attack record is "a head attacking a player". isHeadAttack() is the one test for that; the two
// others are `stomp` (the BODY, headId 0, a ring on the ground that must be jumped) and `guard` (a head shielding
// another head: no hazard, targetId = the player it reacts to). Neither may teach "break its attack" nor count as one.
import { ELEMENT_LABEL, SEALED_BY } from '../shared/config'
import { clock, onLocalHurt } from '../shared/kit'
import { RAGE } from '../sim/balance'
import { DASH, onDashStart } from '../player/dash'
import { hint, lateStage, lineageInfo, myBlade, onEvent, showHint, world } from '../shared/state'
import type { HintTone } from '../shared/state'
import type { AttackKind, BladeElement, Element } from '../shared/types'

type Line = { key: string; text: string; tone: HintTone; seconds: number; notBefore: number; el: BladeElement | ''; urgent: boolean; now: boolean; valid?: () => boolean }

/**
 * Centre-screen message (wall-clock `until`). Read by the HUD. `special` = the framed, larger first-split line;
 * `el` = draw it in that element's colour with its icon; `size` = font size (0 = the default).
 */
export const centre = { text: '', tone: 'bad' as HintTone, until: 0, special: false, el: '' as BladeElement | '', size: 0 }
/** Element whose colour the current LOW line uses ('' = colour by tone), valid while hint.serial === lowEl.serial. */
export const lowEl = { el: '' as BladeElement | '', serial: -1 }

const seen: Record<string, boolean> = {}
const queue: Line[] = []
/** A line that could not be shown within this long of its moment is dropped (its key is freed: the next occasion teaches it). */
const STALE = 4
/** LATE: wall time the last-stand stage was first seen this session (-1 = not), and until when a RAGE line owns the low line. */
let lateAt = -1
let rageBusyUntil = -1
/** Wall time until which the current line must stay before the next queued one may replace it. */
let holdUntil = 0
let lastSid = -1
let lastPhase = ''
/** Session seconds before the "break its attack" rule is offered: the first 20 s belong to the basics. */
const BREAK_HINT_AFTER = 20
/** Session seconds before "a projectile can be cut" is offered. */
const CUT_HINT_AFTER = 45
const AIM_LINE = 'AIM AT A NECK. CLICK TO SLASH.'
const GUARD_LINE = 'A HEAD SHIELDED ANOTHER. STRIKE IT WHILE IT DROOPS.'
const LATE_LINE = 'THE LAST HEADS FIGHT FOR THEIR LIVES.'
const lastStandNow = () => world.session?.phase === 'FIGHT' && (world.session?.activeHeads ?? 0) > 0 && lateStage() === 2
const DASH_LINE = 'PRESS F TO DASH OUT OF DANGER.'
/** A player who keeps the plain blade while an orb lies in the world is reminded (wall seconds, at most ORB_NAGS times). */
const ORB_NAG_AFTER = 14
const ORB_NAGS = 1
let orbSince = -1
let orbNags = 0
/** Phase 31b head milestones (RULES.milestones): one line each, the bigger the prouder. At most 30 characters (size 40 in a 960 box). */
const MILESTONE: Record<number, string> = {
  12: '12 HEADS  -  THE CURSE SPREADS',
  24: '24 HEADS  -  A FOREST OF NECKS',
  48: '48 HEADS  -  THE HYDRA UNBOUND',
  96: '96 HEADS  -  BEYOND ALL LEGEND'
}
/** How often the "cannot be sealed" line may come back (a first-timer tries it on each of the three originals). */
const FORCED_LINES = 1
let forcedSaid = 0

/**
 * true for a record that is a HEAD attacking a PLAYER (can be dodged, can be broken during its wind-up).
 * false for the body's own attacks (headId 0: tail sweep, stomp) and for a guard (a head shielding another).
 */
export function isHeadAttack(a: { headId: number; kind: AttackKind } | undefined | null): boolean {
  return !!a && a.headId !== 0 && a.kind !== 'guard' && a.kind !== 'stomp' && a.kind !== 'tailSweep'
}

/** The neck element that a blade of `blade` seals. */
export function sealsWhat(blade: Element): Element {
  for (const neck of Object.keys(SEALED_BY) as Element[]) if (SEALED_BY[neck] === blade) return neck
  return blade
}
/** "FIRE SEALS FROST." for the blade element `blade`. */
export function cycleLine(blade: Element): string {
  return `${ELEMENT_LABEL[blade]} SEALS ${ELEMENT_LABEL[sealsWhat(blade)]}.`
}
/** "A STORM BLADE SEALS THIS FIRE STUMP.  ABSORB A STORM ORB." for the blade `need`. */
function needLine(need: Element): string {
  return `A ${ELEMENT_LABEL[need]} BLADE SEALS THIS ${ELEMENT_LABEL[sealsWhat(need)]} STUMP.  ABSORB A ${ELEMENT_LABEL[need]} ORB.`
}

function me(id: string): boolean {
  return id !== '' && id === world.local.id
}
function inFight(): boolean {
  const ph = world.session?.phase
  return world.local.joined && (ph === 'FIGHT' || ph === 'HEART')
}

/** Queue a LOW line once (key) or always (key ''). `delay` = seconds from now before it may show. */
function say(key: string, text: string, tone: HintTone = 'info', seconds = 5, delay = 0, el: BladeElement | '' = '', urgent = false, valid?: () => boolean) {
  if (key !== '') {
    if (seen[key]) return
    seen[key] = true
  }
  if (queue.length >= 3) unqueue()
  const line: Line = { key, text, tone, seconds, notBefore: clock() + delay, el, urgent, now: urgent && delay <= 0, valid }
  // urgent = ahead of every waiting line; without a delay it also replaces the one on screen at once
  if (urgent) queue.unshift(line)
  else queue.push(line)
}
/** Full queue: the oldest ordinary line leaves (an urgent one only when nothing else waits). Its key is free again. */
function unqueue() {
  let at = 0
  while (at < queue.length - 1 && queue[at].urgent) at++
  if (queue[at].urgent) at = queue.length - 1
  if (queue[at].key !== '') seen[queue[at].key] = false
  queue.splice(at, 1)
}
/** A bigger moment takes the screen: ordinary lines that wait or show are over. */
function quiet() {
  for (let i = queue.length - 1; i >= 0; i--) {
    if (queue[i].urgent) continue
    if (queue[i].key !== '') seen[queue[i].key] = false
    queue.splice(i, 1)
  }
  hint.until = 0
  holdUntil = 0
}
/** A line became pointless (the thing it asks for just happened): take it out of the queue and off the screen. */
function drop(part: string) {
  for (let i = queue.length - 1; i >= 0; i--) if (queue[i].text.indexOf(part) >= 0) queue.splice(i, 1)
  if (hint.text.indexOf(part) >= 0 && hint.until > clock()) {
    hint.until = 0
    holdUntil = 0
  }
}
function sayCentre(key: string, text: string, tone: HintTone, seconds: number, special = false, el: BladeElement | '' = '', size = 0) {
  if (key !== '') {
    if (seen[key]) return
    seen[key] = true
  }
  centre.text = text
  centre.tone = tone
  centre.until = clock() + seconds
  centre.special = special
  centre.el = el
  centre.size = size
}

export function tutorialTick() {
  const s = world.session
  if (!s) return
  if (s.id !== lastSid) {
    lastSid = s.id
    queue.length = 0
    hint.until = 0
    centre.until = 0
    holdUntil = 0
    orbSince = -1
    lateAt = -1
    rageBusyUntil = -1
    seen['late'] = false
  }
  if (s.phase !== lastPhase) {
    const was = lastPhase
    lastPhase = s.phase
    // 2.4 s in: the awakening (3.6 s) is at its roar, the first attack cannot come before 4.2 s
    if (s.phase === 'FIGHT' && was !== 'HEART' && world.local.joined) say('aim', AIM_LINE, 'info', 7, 2.4)
    if (s.phase === 'VICTORY' || s.phase === 'DEFEAT' || s.phase === 'LOBBY') {
      queue.length = 0
      hint.until = 0
      centre.until = 0
    }
  }
  // a player who joined a running battle never saw the FIGHT transition
  if (inFight() && !seen['aim']) say('aim', AIM_LINE, 'info', 7, 0.8)
  if (inFight() && world.local.alive) {
    // my first wind-up: only the wind-up roots me
    if (!seen['root'] && world.local.atk === 'WINDUP') say('root', 'THE WIND-UP ROOTS YOU. MOVE THE MOMENT THE SLASH LEAVES.', 'info', 3.6)
    // the first head that winds up an attack AT ME once the basics are over (each scan stops for good once it is said)
    if (s.phase === 'FIGHT' && ((!seen['break'] && s.time > BREAK_HINT_AFTER) || (!seen['cut'] && s.time > CUT_HINT_AFTER))) {
      const attacks = world.attacks ?? {}
      for (const k in attacks) {
        const a = attacks[k]
        if (!a || !isHeadAttack(a) || a.targetId !== world.local.id || a.interruptedAt > 0) continue
        if (s.time < a.start || s.time >= a.start + a.windup - 0.3) continue
        if (!seen['cut'] && s.time > CUT_HINT_AFTER && (a.kind === 'fireBomb' || a.kind === 'iceShard')) {
          say('cut', 'SLASH A FIRE BOMB OR AN ICE SHARD TO CUT IT OUT OF THE AIR.', 'info', 5.5)
          break
        }
        if (!seen['break'] && s.time > BREAK_HINT_AFTER) {
          say('break', 'HIT A HEAD WHILE IT WINDS UP TO BREAK ITS ATTACK.', 'info', 5.5)
          break
        }
      }
    }
    // still the plain blade while an orb has been lying there: the one step a first-timer skips (an orb only
    // answers within ~7 m, from further away LMB just slashes)
    if (s.phase === 'FIGHT' && orbNags < ORB_NAGS && seen['orb'] && myBlade() === 'none') {
      let loose = false
      const ess = world.essences ?? {}
      for (const k in ess) {
        if (ess[k] && ess[k].ownerId === '') {
          loose = true
          break
        }
      }
      const t = clock()
      if (!loose) orbSince = -1
      else if (orbSince < 0) orbSince = t
      else if (t - orbSince > ORB_NAG_AFTER) {
        orbNags++
        orbSince = t + 8
        say('', 'WALK UP TO THE ORB AND HOLD LMB ON IT.', 'warn', 4.5, 0, '', false, () => myBlade() === 'none')
      }
    } else orbSince = -1
  }
  // LAST STAND (state.lateStage): said once per battle, after the RAGE line when both come from the same seal
  if (world.local.joined && lastStandNow()) {
    if (lateAt < 0) lateAt = clock()
    if (!seen['late'] && clock() - lateAt > 0.5) say('late', LATE_LINE, 'warn', 4, Math.max(0, rageBusyUntil - clock()), '', true, lastStandNow)
  } else lateAt = -1
  if (queue.length === 0) return
  if (!inFight() || !world.local.alive) return
  const t = clock()
  // the first line that is due; old or no longer true ones are forgotten instead of showing late
  let at = -1
  for (let i = 0; i < queue.length; i++) {
    const q = queue[i]
    if (t < q.notBefore) continue
    if (t - q.notBefore > STALE || (q.valid && !q.valid())) {
      if (q.key !== '') seen[q.key] = false
      queue.splice(i, 1)
      i--
      continue
    }
    if (at < 0) at = i
  }
  if (at < 0) return
  const next = queue[at]
  if (t < holdUntil && !next.now) return
  queue.splice(at, 1)
  showHint(next.text, next.tone, next.seconds, t)
  lowEl.el = next.el
  lowEl.serial = hint.serial
  holdUntil = t + Math.min(next.seconds, 3.2)
}

export function initTutorial() {
  // Phase 34 DASH: said once, after the first hit I take (the moment it would have helped), queued behind whatever
  // line is on screen; never when I have already dashed on my own
  try {
    onLocalHurt(() => {
      if (!DASH.enabled || seen['dash'] || !inFight() || !world.local.alive) return
      say('dash', DASH_LINE, 'info', 5, 0.8)
    })
    onDashStart(() => {
      seen['dash'] = true
      drop('PRESS F TO DASH')
    })
  } catch (err) {
    // a hint only
  }
  onEvent('headHit', (e) => {
    if (!me(e.by) || e.zone !== 'neck' || e.chained) return
    say('spot', 'KEEP HITTING THE SAME SPOT. A NECK IS CUT WHERE YOU STRIKE.', 'info', 5.5, 0.4)
  })
  onEvent('attackInterrupted', (e) => {
    // broken before the rule was ever explained: it never needs explaining (the HUD shows INTERRUPTED at the crosshair)
    // (only a real head attack counts: a guard giving way or a body attack is not "breaking its attack")
    if (me(e.by) && e.headId !== 0 && e.kind !== 'guard' && e.kind !== 'stomp' && e.kind !== 'tailSweep') {
      seen['break'] = true
      drop('TO BREAK ITS ATTACK')
    }
  })
  onEvent('projectileCut', (e) => {
    // found out alone: no need to explain it
    if (!me(e.by)) return
    seen['cut'] = true
    drop('TO CUT IT OUT OF THE AIR')
  })
  onEvent('attackStart', (e) => {
    // the first elemental guard of a scene load: a head throws itself in front of another one
    if (e.kind !== 'guard' || !inFight()) return
    say('guard', GUARD_LINE, 'warn', 5.5, 0.25)
  })
  onEvent('headSevered', (e) => {
    if (e.forced) say('sever', 'THE FIRST THREE HEADS ALWAYS GROW BACK AS TWO.', 'warn', 4.5)
    if (myBlade() === 'none') say('orb', 'WALK UP TO THE ORB, AIM AT IT AND HOLD LMB TO ABSORB.', 'info', 6, 2.2, '', false, () => myBlade() === 'none')
  })
  onEvent('splitStart', (e) => {
    // the first forced split is one of the few centre-screen moments
    const h = world.heads?.[e.headId]
    // it is too late for this stump now: no line may still ask for it
    if (h && !h.forced) {
      drop('STRIKE IT BEFORE IT SPLITS')
      drop(`SEALS THIS ${ELEMENT_LABEL[h.element]} STUMP`)
    }
    if (!h || h.forced) sayCentre('two', 'ONE FALLS. TWO RISE.', 'bad', 3.8, true)
  })
  onEvent('splitDone', () => {
    drop('ALWAYS GROW BACK AS TWO')
    // said once, right after the first split of the scene: the regrown heads are the ones that can be sealed
    if (seen['two']) say('after', 'THE NEW HEADS CAN BE SEALED: CUT ONE, THEN STRIKE ITS STUMP.', 'warn', 6, 0.6)
  })
  onEvent('essenceAbsorbed', (e) => {
    if (!me(e.by)) return
    orbSince = -1
    // what was asked for just happened
    drop('WALK UP TO THE ORB')
    drop(`ABSORB A ${ELEMENT_LABEL[e.element]} ORB`)
    // the rite's orbs (HEART phase) seal the heart, not stumps: the heart panel says what to do with them
    if (world.session?.phase === 'HEART') return
    say(`got_${e.element}`, `${ELEMENT_LABEL[e.element]} ESSENCE ABSORBED.  YOUR BLADE SEALS ${ELEMENT_LABEL[sealsWhat(e.element)]} STUMPS.`, 'good', 6, 0, e.element, true)
    if ((e.heal ?? 0) > 0 || e.awaken) say('heal', 'EVERY NEW ESSENCE HEALS YOU AND AWAKENS YOUR NEXT SLASH.', 'good', 6, 0.3)
    if ((e.returnedEssenceId ?? 0) !== 0) say('back', 'YOUR OLD ESSENCE RETURNED TO ITS FALLEN HEAD.', 'info', 5, 1.5)
  })
  onEvent('regenStart', (e) => {
    if (e.forced) return
    const h = world.heads?.[e.headId]
    if (!h) return
    // a stump that CAN be sealed: with the right blade in hand say "now", otherwise say which essence this one needs
    const need = SEALED_BY[h.element]
    if (need === undefined) return
    if (myBlade() === need) say('sealnow', 'YOUR BLADE SEALS THIS STUMP. STRIKE IT BEFORE IT SPLITS!', 'good', 6.5, 0, need, true)
    // the whole rule the first time; for the other two elements just the rule (the chip at the top names it every time)
    else if (!seen['need']) {
      seen[`need_${need}`] = true
      say('need', needLine(need), 'warn', 6, 0, need, true)
    } else say(`need_${need}`, cycleLine(need), 'warn', 3.5, 0, need, true)
  })
  onEvent('stumpResisted', (e) => {
    if (!me(e.by)) return
    if (e.reason === 'forced') {
      // every original does this: a first-timer who understood the cycle tries it on the second and third one too
      // (the HUD also flashes CANNOT BE SEALED in the centre on every such hit)
      if (forcedSaid < FORCED_LINES) {
        forcedSaid++
        say('', 'THE FIRST THREE HEADS CANNOT BE SEALED. SEAL THE NEW ONES.', 'warn', 5, 0, '', true)
      }
      return
    }
    if (e.reason !== 'wrong' && e.reason !== 'none') return
    // the HUD flashes NEED <ELEMENT> in the centre on every such hit (ui/index.tsx); once, also say the rule and how to get it
    if (hint.text !== needLine(e.need) || hint.until <= clock()) say('swap', needLine(e.need), 'info', 5, 1.2, e.need)
  })
  onEvent('stumpSealed', (e) => {
    const gone = world.heads?.[e.headId]
    if (gone) drop(`SEALS THIS ${ELEMENT_LABEL[gone.element]} STUMP`)
    if (me(e.by)) {
      drop('STRIKE IT BEFORE IT SPLITS')
      // the first seal: say what it did (the stump looks dead from now on)
      say('sealed', 'SEALED FOR GOOD. THAT STUMP WILL NEVER GROW BACK.', 'good', 5, 0, '', true)
    }
    // a whole third of the hydra is done: the progress to the heart, in the centre (the sigil at the top turns gold)
    try {
      const h = world.heads?.[e.headId]
      if (!h || !inFight()) return
      if (lineageInfo(h.lineageId).state !== 'sealed') return
      let n = 0
      for (let id = 1; id <= 3; id++) if (lineageInfo(id).state === 'sealed') n++
      // the third one exposes the heart in the same tick: that line follows
      if (n < 3) {
        quiet() // no old teaching line under this one
        sayCentre('', `ALL ${ELEMENT_LABEL[h.element]} HEADS SEALED     ${n} / 3`, 'good', 3.6, false, '', 34)
        // Phase 31c RAGE (sim/balance RAGE): what is left of the hydra hits harder from here - say so, every time
        if (RAGE.enabled) rageBusyUntil = clock() + 3.7 + 4.2
        if (RAGE.enabled) say('', n >= 2 ? 'THE HYDRA IS FURIOUS: WATCH ITS CLAWS AND ITS STOMP.' : 'THE HYDRA RAGES: IT STRIKES FASTER NOW.', 'warn', 4.6, 3.7, '', true)
      }
    } catch (err) {
      // a record vanished between the event and now: no line
    }
  })
  onEvent('dangerChanged', (e) => {
    // Phase 31b: no head count loses the fight. 7+ heads is a mood, and the moment to teach: more heads = more attacks
    if (e.level >= 1) say('danger', 'THE HYDRA GROWS. EVERY HEAD ATTACKS: SEAL THE STUMPS OF THE NEW HEADS.', 'warn', 6.5)
  })
  onEvent('headMilestone', (e) => {
    // Phase 31b: 12 / 24 / 48 / 96 living heads for the first time in this battle. Never a defeat: one big line each,
    // written like an achievement (the world roars with it).
    if (!inFight()) return
    const text = MILESTONE[e.count] ?? `${e.count} HEADS`
    sayCentre('', text, 'good', 4.2, true, '', 40)
  })
  // --- the heart rite (Phase 31): one short centre line per event; the panel at the top carries the standing state ---
  onEvent('heartExposed', () => {
    queue.length = 0
    hint.until = 0
    sayCentre('', 'STRIKE THE HEART ONCE WITH EACH ELEMENT', 'good', 5, false, '', 32)
  })
  onEvent('heartStruck', (e) => {
    // the third seal is followed by the victory in the same tick: the finale speaks for itself
    if (e.count >= 3) return
    sayCentre('', `${ELEMENT_LABEL[e.element]} SEAL SET     ${e.count} / 3`, 'good', 3, false, e.element, 36)
  })
  onEvent('heartResisted', (e) => {
    if (!me(e.by)) return
    if (e.reason === 'none' || e.element === 'none') sayCentre('', 'YOUR BLADE HAS NO ESSENCE. TAKE AN ORB.', 'warn', 2.6, false, '', 30)
    else sayCentre('', `THE ${ELEMENT_LABEL[e.element]} SEAL IS ALREADY SET. TAKE ANOTHER ESSENCE.`, 'warn', 2.6, false, '', 26)
  })
}
