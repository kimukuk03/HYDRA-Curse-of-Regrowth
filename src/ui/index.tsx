/** @jsx ReactEcs.createElement */
// HYDRA - all screen UI (Agent D, Phase 28 art pass). Coded React-ECS, one root, 1920 x 1080 virtual canvas.
//   LOBBY                      -> title screen (START BATTLE, key E): title + the loop in three steps high, button +
//                                 controls + the seal cycle low, the creature stays visible
//   FIGHT / HEART, not joined  -> title screen with JOIN BATTLE
//   FIGHT, joined              -> quiet HUD: top = HEADS n + three bloodline sigils (the progress to victory) + a chip
//                                 per stump ("can MY blade seal it?"); bottom = vitals panel (essence, what it seals,
//                                 HP, AWAKENED mark, +N HP); crosshair with stance ring / hit marker / segment pips;
//                                 one low teaching line; the centre line; threat arrows at the screen edges
//   HEART, joined              -> the same with the HEART RITE panel at the top (three seal slots, n / 3, what to do now)
//   VICTORY / DEFEAT           -> result card in the LOWER third (FIGHT AGAIN, key E) after the world had its moment
//                                 (victory: after the whole finale, HYDRA.finaleSeconds)
// Phase 31b: there is no head limit that loses the fight. RULES.maxHeads is a technical ceiling only; nothing here
// has a fixed number of head slots.
// One visual system ("the cursed sanctuary"): dark translucent panel, 1 px seal-gold border, gold corner brackets,
// serif for titles / sans for information, element icons built from rectangles (flame / crystal / bolt) that always
// come with the element's name. Colour is meaning: gold = seal / frame / safe, element colours = heads, blades,
// stumps to seal, bone = information, dead grey = empty / unavailable, amber / red = danger only.
// Built ONLY from rectangles, 1 px lines and text (no rotation, no textures). The one exception is older: the crosshair
// stance ring uses borderRadius + borderWidth (never confirmed to render round; it degrades to a small square outline).
// "Quiet screen, loud world": the CENTRE of the screen only ever shows - respawn, the stomp cue (JUMP! / COUNTER!),
// NEED <ELEMENT> (my slash was refused: the one blade that seals that stump, from config.SEALED_BY), the first forced
// split, a head milestone, the heart rite, and the absorb prompt / progress. Everything else is told by the world or
// by the small low line.
// Everything is read fresh from `world` every frame and tolerates missing records (snapshots replace them).
// Buttons act on mouse UP plus a short delay: a UI click is also a left-mouse press for the scene, so the fight must
// not begin while that press is still down.
import { engine } from '@dcl/sdk/ecs'
import ReactEcs, { UiEntity, Label, ReactEcsRenderer } from '@dcl/sdk/react-ecs'
import { DEBUG, ELEMENTS, ELEMENT_COLOR, ELEMENT_LABEL, HYDRA, RULES, SEALED_BY, canSeal } from '../shared/config'
import { Color4, camForward, clamp01, clock, keyDown, onLocalHurt, playerPos, sfx } from '../shared/kit'
import { STOMP_CUE, stompJumpEta } from '../attacks/index'
import { bodyPos, headCeiling, heartCount, heartHas, heartNeeds, hint, isActive, isPendingStump, lineages, myBlade, onEvent, pose, submitIntent, world } from '../shared/state'
import type { BladeElement, Element, HeadRecord, Phase } from '../shared/types'
import { centre, initTutorial, isHeadAttack, lowEl, sealsWhat, tutorialTick } from './tutorial'
import { DASH, dashReady01 } from '../player/dash'

// ---------------------------------------------------------------------------
// palette (AGENT_BRIEF_P28 "Art direction")
// ---------------------------------------------------------------------------
const c4 = (r: number, g: number, b: number, a = 1) => Color4.create(r, g, b, a)
/** Same colour, alpha multiplied (fades). */
const al = (c: Color4, a: number) => c4(c.r, c.g, c.b, c.a * a)
const BONE = c4(0.93, 0.9, 0.82)
const DIM = c4(0.64, 0.63, 0.6)
/** Sealed / empty / unavailable. */
const DEAD = c4(0.42, 0.43, 0.45)
/** Seal gold #C4A66C (frames, lines) and its lit version (titles, the button, "sealed / safe"). */
const GOLD = c4(0.77, 0.65, 0.42)
const GOLD_HI = c4(0.97, 0.86, 0.58)
const BLOOD = c4(0.95, 0.2, 0.16)
const AMBER = c4(1, 0.62, 0.18)
const PANEL = c4(0.03, 0.035, 0.045, 0.8)
const VEIL = c4(0.012, 0.014, 0.022, 0.52)
const TRACK = c4(0.09, 0.09, 0.1, 0.85)
const CLEAR = c4(0, 0, 0, 0)
const elColor = (el: BladeElement, a = 1) => {
  const c = ELEMENT_COLOR[el] ?? ELEMENT_COLOR.none
  return c4(c.r, c.g, c.b, a)
}
/** Health restored (the first absorb of an element). Used by nothing else. */
const HEAL = c4(0.5, 1, 0.6)
/** The stomp's JUMP cue: the near-white of the shockwave's leading edge (src/attacks), used by nothing else on the HUD. */
const WAVE = c4(1, 0.98, 0.9)
const DANGER_COLOR = [BONE, AMBER, BLOOD]
const TONE: Record<string, Color4> = { info: BONE, good: GOLD_HI, bad: BLOOD, warn: AMBER }

// ---------------------------------------------------------------------------
// ui-local state (driven by the system below, read by the renderer)
// ---------------------------------------------------------------------------
type Screen = 'start' | 'join' | 'hud' | 'result'
type Action = 'start' | 'join' | 'restart'
const ui = {
  screen: 'start' as Screen,
  /** Wall time when the current phase / session was first seen (result cards wait a beat). */
  phaseAt: 0,
  phase: '' as Phase | '',
  sid: -1,
  /** Delayed button action (wall time) and the request cool-down. */
  pending: '' as Action | '',
  pendingAt: 0,
  requestedAt: -100,
  hover: false,
  hurtAt: -100,
  /** Head counter pulse. */
  lastActive: 0,
  pulseAt: -100,
  /** TITAN STOMP: wall time the ring last hit me, wall time of the COUNTER! cue, stomp records already judged. */
  stompHurtAt: -100,
  counterAt: -100,
  stompJudged: {} as Record<number, boolean>,
  /** My slash was refused by a stump: the element that would have sealed it, and when (wall time). */
  needEl: 'fire' as Element,
  needAt: -100,
  /** Phase 27 crosshair: last seen world.local.atk, wall times of my last release / of my wind-up being broken. */
  lastAtk: 'IDLE' as string,
  snapAt: -100,
  breakAt: -100,
  /** Wall time I broke one of the hydra's attacks (small INTERRUPTED word), and how many were broken this session. */
  brokeAt: -100,
  broken: 0,
  /** Highest number of living heads seen in this session by this client (result card). */
  peak: 0,
  /** Phase 31: hydra projectiles cut out of the air this session (the team's, result card). */
  cuts: 0,
  /** My slash on a stump did nothing for another reason than the element (wall time, what to say, its colour). */
  noteText: '',
  noteAt: -100,
  noteColor: AMBER,
  /** The first absorb of an element healed me: amount and wall time (+N HP at the HP bar, the bar flashes). */
  healAmount: 0,
  healAt: -100,
  /** Co-op feedback (>= 2 joined players only): the one banner on screen, and the counts for the result card. */
  bannerText: '',
  bannerAt: -100,
  teamwork: 0,
  saves: 0,
  perfect: false
}
/**
 * Seconds the world owns the screen before the result card appears. Victory = the whole finale (HYDRA.finaleSeconds:
 * the heart bursts, the curse lifts) plus a breath. Phase 31b: the only defeat is the wipe (no overload any more).
 */
const RESULT_DELAY = { VICTORY: HYDRA.finaleSeconds + 0.6, DEFEAT: 1.6 }
/** The card fades in over this long once its delay has passed (the button is live from the first frame of it). */
const RESULT_FADE = 0.45
const NEED_SECONDS = 2.2
function resultDelay(): number {
  const ph = phaseNow()
  return ph === 'VICTORY' ? RESULT_DELAY.VICTORY : ph === 'DEFEAT' ? RESULT_DELAY.DEFEAT : 0
}
const CLICK_DELAY = 0.14
const REQUEST_COOLDOWN = 2.0

function phaseNow(): Phase {
  return world.session?.phase ?? 'LOBBY'
}
function computeScreen(): Screen {
  const ph = phaseNow()
  if (ph === 'LOBBY') return 'start'
  if (ph === 'FIGHT' || ph === 'HEART') return world.local.joined ? 'hud' : 'join'
  return world.local.joined ? 'result' : 'start'
}
function actionFor(screen: Screen): Action | '' {
  const ph = phaseNow()
  if (screen === 'start') return ph === 'LOBBY' ? 'start' : 'restart'
  if (screen === 'join') return 'join'
  if (screen === 'result') return 'restart'
  return ''
}
function ready(): boolean {
  return world.local.id !== ''
}
function waiting(): boolean {
  return ui.pending !== '' || clock() - ui.requestedAt < REQUEST_COOLDOWN
}
function resultVisible(): boolean {
  return clock() - ui.phaseAt >= resultDelay()
}

function fire(a: Action) {
  ui.requestedAt = clock()
  world.local.joined = true
  submitIntent({ t: a })
}
/** From a button (mouse up): delayed so the same click cannot become the first slash. */
function clickAction() {
  if (!ready() || waiting()) return
  const a = actionFor(ui.screen)
  if (a === '') return
  if (ui.screen === 'result' && !resultVisible()) return
  sfx('hydra/ui_click', undefined, 0.7)
  ui.pending = a
  ui.pendingAt = clock() + CLICK_DELAY
}
function keyAction() {
  if (!ready() || waiting()) return
  const a = actionFor(ui.screen)
  if (a === '') return
  if (ui.screen === 'result' && clock() - ui.phaseAt < resultDelay() + 0.4) return
  sfx('hydra/ui_click', undefined, 0.7)
  fire(a)
}

function uiSystem() {
  const s = world.session
  const ph = phaseNow()
  const sid = s?.id ?? 0
  if (ph !== ui.phase || sid !== ui.sid) {
    if (sid !== ui.sid) {
      ui.lastActive = 0
      ui.pulseAt = -100
      ui.stompHurtAt = -100
      ui.counterAt = -100
      ui.stompJudged = {}
      ui.needAt = -100
      ui.snapAt = -100
      ui.breakAt = -100
      ui.brokeAt = -100
      ui.broken = 0
      ui.peak = 0
      ui.cuts = 0
      ui.noteAt = -100
      ui.healAt = -100
      ui.bannerAt = -100
      ui.teamwork = 0
      ui.saves = 0
      ui.perfect = false
    }
    ui.phase = ph
    ui.sid = sid
    ui.phaseAt = clock()
    ui.hover = false
  }
  const screen = computeScreen()
  if (screen !== ui.screen) {
    ui.screen = screen
    ui.hover = false
    if (screen === 'hud') ui.requestedAt = -100
  }
  if (ui.pending !== '' && clock() >= ui.pendingAt) {
    const a = ui.pending
    ui.pending = ''
    // the phase may have changed during the delay (somebody else started): re-derive what the button means now
    const still = actionFor(computeScreen())
    if (still !== '') fire(still)
    else if (a === 'join' || a === 'start') world.local.joined = true
  }
  if (screen !== 'hud' && keyDown('E')) keyAction()

  if (ph === 'FIGHT' || ph === 'HEART') {
    const live = Math.max(countActive(), s?.activeHeads ?? 0)
    if (live > ui.peak) ui.peak = live
  }
  if (screen === 'hud') {
    const active = countActive()
    if (active > ui.lastActive) ui.pulseAt = clock()
    ui.lastActive = active
    stompJudge()
  }
  // my attack stance: remember the moment of the release and of a broken wind-up (both may last a single frame)
  const atk = world.local.atk ?? 'IDLE'
  if (atk !== ui.lastAtk) {
    if (atk === 'RELEASE' || (atk === 'RECOVERY' && ui.lastAtk === 'WINDUP')) ui.snapAt = clock()
    if (atk === 'INTERRUPTED') ui.breakAt = clock()
    ui.lastAtk = atk
  }
  tutorialTick()
}

// ---------------------------------------------------------------------------
// selectors (defensive: any record may be missing for a frame)
// ---------------------------------------------------------------------------
function countActive(): number {
  let n = 0
  const heads = world.heads ?? {}
  for (const k in heads) if (heads[k] && isActive(heads[k])) n++
  return n
}
function fmtTime(sec: number): string {
  const s = Math.max(0, Math.floor(sec))
  const ss = s % 60
  return `${Math.floor(s / 60)}:${ss < 10 ? '0' : ''}${ss}`
}
function cleanName(name: string | undefined): string {
  const n = (name ?? '').replace(/[<>\u0000-\u001f]/g, '').slice(0, 14)
  return n === '' ? 'Player' : n
}
function joinedCount(): number {
  let n = 0
  const players = world.players ?? {}
  for (const k in players) if (players[k] && players[k].joined) n++
  return n
}
/** true while an orb lies in the world that nobody carries. */
function looseOrb(): boolean {
  const ess = world.essences ?? {}
  for (const k in ess) if (ess[k] && ess[k].ownerId === '') return true
  return false
}

/**
 * TITAN STOMP cue, from the RECORD (every stomp, also when the event was missed). The ring's leading edge reaches a
 * player `dist` metres from a.targetPos at  start + windup + slamAt + dist / waveSpeed  (neckMath.stompWaveRadius) and
 * the band behind it (waveWidth) needs ~0.11 s to pass. While the body rears up and the ring is still far the cue is
 * a calm "get ready" with a bar that runs up to the moment to jump; the big JUMP! shows ONLY while a press clears the
 * ring: STOMP_CUE.to <= seconds until the edge reaches my feet <= STOMP_CUE.from (Agent A's numbers and Agent A's
 * stompJumpEta(), src/attacks: 0.6 .. 0.1 s; my own formula is only the fallback). A first-timer who jumps the
 * moment a cue appears must clear the ring: that is why JUMP! never shows earlier. null = no stomp concerns me now.
 */
const JUMP_LEAD = STOMP_CUE?.from ?? 0.6
const JUMP_TO = STOMP_CUE?.to ?? 0.1
/** Session time at which the leading edge of this stomp's ring reaches my feet (-1 = it dies before it gets to me). */
function stompHitAt(a: { start: number; windup: number; targetPos: { x: number; z: number } }): number {
  const S = HYDRA.stomp
  const p = playerPos()
  const dist = Math.hypot(p.x - a.targetPos.x, p.z - a.targetPos.z)
  if (dist > S.waveMax) return -1
  return a.start + a.windup + S.slamAt + dist / Math.max(0.1, S.waveSpeed)
}
function stompCue(): { jump: boolean; k: number } | null {
  const s = world.session
  if (!s || s.phase !== 'FIGHT' || !world.local.alive) return null
  const attacks = world.attacks ?? {}
  for (const key in attacks) {
    const a = attacks[key]
    if (!a || a.kind !== 'stomp' || a.interruptedAt > 0 || !a.targetPos) continue
    const hitAt = stompHitAt(a)
    if (hitAt < 0 || s.time < a.start) continue
    // seconds until the edge is at my feet: Agent A's number (what is drawn and what hurts), mine as the fallback
    let eta = -1
    try {
      eta = stompJumpEta()
    } catch (err) {
      eta = -1
    }
    if (!(eta >= 0)) eta = hitAt - s.time
    if (eta < JUMP_TO) continue // too late to press: say nothing (COUNTER! or the hit follows)
    if (eta <= JUMP_LEAD) return { jump: true, k: 1 }
    const jumpAt = s.time + eta - JUMP_LEAD
    return { jump: false, k: clamp01((s.time - a.start) / Math.max(0.05, jumpAt - a.start)) }
  }
  return null
}
/**
 * Phase 31b: the ring has passed me and did not hit me -> a short COUNTER! (the necks are open for a moment after a
 * stomp: sim STOMP counter window, counted per player from the ring passing them). Judged once per stomp record,
 * COUNTER_AFTER after the band has left my feet; a hit by the ring is known from kit.onLocalHurt('stomp').
 */
const COUNTER_AFTER = 0.12
const COUNTER_SECONDS = 1.6
function stompJudge() {
  const s = world.session
  if (!s || s.phase !== 'FIGHT' || !world.local.alive) return
  const attacks = world.attacks ?? {}
  const S = HYDRA.stomp
  for (const key in attacks) {
    const a = attacks[key]
    if (!a || a.kind !== 'stomp' || a.interruptedAt > 0 || !a.targetPos || ui.stompJudged[a.id]) continue
    const hitAt = stompHitAt(a)
    if (hitAt < 0) continue
    const passed = hitAt + S.waveWidth / Math.max(0.1, S.waveSpeed) + COUNTER_AFTER
    if (s.time < passed) continue
    ui.stompJudged[a.id] = true
    if (s.time > passed + 1.5) continue // first seen long after it passed (joined / respawned meanwhile): no cue
    if (clock() - ui.stompHurtAt < 1.5) continue // it caught me
    ui.counterAt = clock()
  }
}

/**
 * The stumps that are still going to split, most urgent first: the ones MY blade can seal right now, then by the
 * time left. `mine` = my blade seals it, `secs` = whole seconds until it splits (-1 = not counting yet).
 */
type StumpInfo = { h: HeadRecord; mine: boolean; need: Element; secs: number; rank: number }
function stumpInfos(): StumpInfo[] {
  const out: StumpInfo[] = []
  const heads = world.heads ?? {}
  const blade = myBlade()
  const t = world.session?.time ?? 0
  for (const k in heads) {
    const h = heads[k]
    if (!h || !isPendingStump(h)) continue
    const need = SEALED_BY[h.element] ?? h.element
    const open = !h.forced && h.state !== 'SPLITTING'
    const mine = open && canSeal(blade, h.element)
    const left = h.state === 'REGENERATING' && h.regenEnd > 0 ? Math.max(0, h.regenEnd - t) : h.state === 'SPLITTING' ? 0 : 99
    out.push({ h, mine, need, secs: left >= 99 ? -1 : Math.ceil(left), rank: (mine ? 0 : open ? 100 : 200) + left })
  }
  out.sort((a, b) => a.rank - b.rank)
  return out
}

// ---------------------------------------------------------------------------
// the visual system: text, rectangles, frame, divider, element icons, button
// ---------------------------------------------------------------------------
type Face = 'serif' | 'sans-serif' | 'monospace'
/** Type scale: display 88 serif / title 48 serif / heading 30 serif / body 20-22 sans / caption 14-18 sans. */
const Txt = (p: { v: string; size: number; color?: Color4; w?: number; h?: number; align?: 'middle-center' | 'middle-left' | 'middle-right'; font?: Face }) => (
  <Label value={p.v} fontSize={p.size} font={p.font ?? 'sans-serif'} color={p.color ?? BONE} textAlign={p.align ?? 'middle-center'} textWrap="nowrap" uiTransform={{ width: p.w ?? 1200, height: p.h ?? Math.round(p.size * 1.5) }} />
)
const NONE = () => <UiEntity uiTransform={{ display: 'none' }} />
/**
 * Fail soft: every block of the screen is drawn through this. If one of them throws (a record that vanished between
 * two frames, a contract field that is not there yet) only that block is missing for the frame - the rest of the
 * HUD, and the game, go on. The first failure of each block is logged once.
 */
const failed: Record<string, boolean> = {}
function safe(name: string, draw: () => ReactEcs.JSX.Element): ReactEcs.JSX.Element {
  try {
    return draw()
  } catch (err) {
    if (!failed[name]) {
      failed[name] = true
      console.error('[hydra-ui] ' + name + ' failed', err)
    }
    return <NONE />
  }
}

/** An absolutely placed filled rectangle (whole pixels). Everything decorative is made of these. */
function rect(key: string, left: number, top: number, w: number, h: number, color: Color4): ReactEcs.JSX.Element {
  return (
    <UiEntity
      key={key}
      uiTransform={{ positionType: 'absolute', position: { left: Math.round(left), top: Math.round(top) }, width: Math.max(1, Math.round(w)), height: Math.max(1, Math.round(h)) }}
      uiBackground={{ color }}
    />
  )
}
/** The frame of every panel: a 1 px border and four corner brackets, as children of a w x h container. */
function frame(w: number, h: number, line: Color4, accent: Color4, k = 16, t = 3): ReactEcs.JSX.Element[] {
  return [
    rect('f-t', 0, 0, w, 1, line),
    rect('f-b', 0, h - 1, w, 1, line),
    rect('f-l', 0, 0, 1, h, line),
    rect('f-r', w - 1, 0, 1, h, line),
    rect('c-1h', 0, 0, k, t, accent),
    rect('c-1v', 0, 0, t, k, accent),
    rect('c-2h', w - k, 0, k, t, accent),
    rect('c-2v', w - t, 0, t, k, accent),
    rect('c-3h', 0, h - t, k, t, accent),
    rect('c-3v', 0, h - k, t, k, accent),
    rect('c-4h', w - k, h - t, k, t, accent),
    rect('c-4v', w - t, h - k, t, k, accent)
  ]
}
/** Gold divider ornament: line - dot - seal stud - dot - line. */
const Divider = (p: { w: number; color?: Color4; h?: number }) => {
  const col = p.color ?? GOLD
  const h = p.h ?? 14
  const m = Math.round(p.w / 2)
  const y = Math.round(h / 2)
  return (
    <UiEntity uiTransform={{ width: p.w, height: h }}>
      {rect('d-l', 0, y, m - 22, 1, al(col, 0.7))}
      {rect('d-r', m + 22, y, m - 22, 1, al(col, 0.7))}
      {rect('d-a', m - 15, y - 1, 3, 3, col)}
      {rect('d-b', m + 12, y - 1, 3, 3, col)}
      {rect('d-c', m - 4, y - 4, 9, 9, col)}
      {rect('d-d', m - 1, y - 1, 3, 3, c4(0.05, 0.05, 0.06, 1))}
    </UiEntity>
  )
}

/**
 * Element icons on a 10 x 10 grid of rectangles ([x, y, w, h]): a flame (wide base, leaning tip), an ice crystal
 * (six-sided, tall), a lightning bolt (two slanted strokes joined by a bar), and an empty socket for "no essence".
 * Never shown alone: the element's name is always next to it.
 */
const ICON: Record<string, number[][]> = {
  fire: [[5, 0, 2, 2], [4, 2, 3, 2], [2, 4, 6, 2], [1, 6, 8, 3], [2, 9, 6, 1]],
  ice: [[4, 0, 2, 1], [3, 1, 4, 2], [2, 3, 6, 4], [3, 7, 4, 2], [4, 9, 2, 1]],
  lightning: [[5, 0, 4, 2], [4, 2, 3, 2], [2, 4, 7, 2], [4, 6, 3, 2], [3, 8, 2, 2]],
  none: [[2, 2, 6, 1], [2, 7, 6, 1], [2, 2, 1, 6], [7, 2, 1, 6]]
}
const ElIcon = (p: { el: BladeElement; size: number; color?: Color4; right?: number; left?: number }) => {
  const u = p.size / 10
  const col = p.color ?? elColor(p.el)
  const shape = ICON[p.el] ?? ICON.none
  return (
    <UiEntity uiTransform={{ width: p.size, height: p.size, margin: { right: p.right ?? 0, left: p.left ?? 0 } }}>
      {shape.map((r, i) => rect(`ic${i}`, r[0] * u, r[1] * u, r[2] * u, r[3] * u, col))}
    </UiEntity>
  )
}

const BTN = { w: 440, h: 72 }
const BigButton = (p: { label: string; top?: number; alpha?: number }) => {
  const a = p.alpha ?? 1
  const busy = waiting() || !ready()
  const lit = !busy && ui.hover
  const bg = busy ? c4(0.08, 0.08, 0.09, 0.9 * a) : lit ? c4(0.36, 0.29, 0.14, 0.97 * a) : c4(0.17, 0.135, 0.065, 0.95 * a)
  const edge = al(busy ? DEAD : lit ? GOLD_HI : GOLD, a)
  return (
    <UiEntity
      uiTransform={{ width: BTN.w, height: BTN.h, justifyContent: 'center', alignItems: 'center', margin: { top: p.top ?? 22 } }}
      uiBackground={{ color: bg }}
      onMouseUp={clickAction}
      onMouseEnter={() => {
        ui.hover = true
      }}
      onMouseLeave={() => {
        ui.hover = false
      }}
    >
      {frame(BTN.w, BTN.h, edge, al(busy ? DEAD : GOLD_HI, a), 14, 3)}
      <Txt v={!ready() ? 'CONNECTING...' : busy ? 'ENTERING...' : p.label} size={28} font="serif" color={al(busy ? DIM : lit ? c4(1, 0.97, 0.86) : GOLD_HI, a)} w={BTN.w - 24} h={BTN.h - 8} />
    </UiEntity>
  )
}

// ---------------------------------------------------------------------------
// title / join: two letterbox bands, the creature keeps the middle 60% of the screen
// ---------------------------------------------------------------------------
/**
 * The loop in three numbered steps (replaces the old tag line SEVER. ABSORB. SEAL. - same three verbs, now with
 * their objects). Widths: 3 x (26 + 10) + 150 + 262 + 206 + 2 x 56 = 838 of 1000.
 */
const STEPS: [string, string, number][] = [
  ['1', 'CUT A NECK', 142],
  ['2', 'ABSORB ITS ESSENCE', 250],
  ['3', 'SEAL THE STUMP', 196]
]
const LoopSteps = () => {
  const parts: ReactEcs.JSX.Element[] = []
  STEPS.forEach((st, i) => {
    if (i > 0)
      parts.push(
        <UiEntity key={`ar${i}`} uiTransform={{ width: 56, height: 40 }}>
          {rect('l', 10, 19, 26, 1, al(GOLD, 0.8))}
          {rect('s', 36, 16, 7, 7, GOLD)}
        </UiEntity>
      )
    parts.push(
      <UiEntity key={`nb${i}`} uiTransform={{ width: 26, height: 26, margin: { right: 10 }, justifyContent: 'center', alignItems: 'center' }} uiBackground={{ color: c4(0.1, 0.085, 0.06, 0.9) }}>
        {rect('t', 0, 0, 26, 1, GOLD)}
        {rect('b', 0, 25, 26, 1, GOLD)}
        {rect('l', 0, 0, 1, 26, GOLD)}
        {rect('r', 25, 0, 1, 26, GOLD)}
        <Txt v={st[0]} size={16} color={GOLD_HI} w={26} h={26} />
      </UiEntity>
    )
    parts.push(
      <UiEntity key={`tx${i}`} uiTransform={{ width: st[2], height: 40 }}>
        <Txt v={st[1]} size={22} color={BONE} w={st[2]} h={40} align="middle-left" />
      </UiEntity>
    )
  })
  return <UiEntity uiTransform={{ width: 1000, height: 40, flexDirection: 'row', alignItems: 'center', justifyContent: 'center' }}>{parts}</UiEntity>
}

/**
 * The seal cycle as icons + names: [flame] FIRE SEALS [crystal] FROST . [crystal] FROST SEALS [bolt] STORM . [bolt]
 * STORM SEALS [flame] FIRE. Built from SEALED_BY so it can never drift from the rule. Shape + name + colour, so it
 * also reads without colour. Widths: 3 plates x 282 (28 + 70 + 62 + 34 + 70 = 264 inside) + 2 x 26 = 898 of 1000.
 */
const SealCycle = (p: { alpha?: number }) => {
  const a = p.alpha ?? 1
  const parts: ReactEcs.JSX.Element[] = []
  ;(['ice', 'lightning', 'fire'] as Element[]).forEach((neck, i) => {
    const blade = SEALED_BY[neck]
    if (i > 0)
      parts.push(
        <UiEntity key={`sp${i}`} uiTransform={{ width: 26, height: 34 }}>
          {rect('d', 11, 15, 4, 4, al(GOLD, a))}
        </UiEntity>
      )
    parts.push(
      <UiEntity key={`cy${i}`} uiTransform={{ width: 282, height: 34, flexDirection: 'row', alignItems: 'center', justifyContent: 'center' }} uiBackground={{ color: al(PANEL, 0.75 * a) }}>
        {rect('b', 0, 33, 282, 1, al(GOLD, 0.45 * a))}
        <ElIcon el={blade} size={20} color={elColor(blade, a)} right={8} />
        <Txt v={ELEMENT_LABEL[blade]} size={18} color={elColor(blade, a)} w={70} h={34} align="middle-left" />
        <Txt v="SEALS" size={15} color={al(GOLD, a)} w={62} h={34} />
        <ElIcon el={neck} size={20} color={elColor(neck, a)} left={6} right={8} />
        <Txt v={ELEMENT_LABEL[neck]} size={18} color={elColor(neck, a)} w={70} h={34} align="middle-left" />
      </UiEntity>
    )
  })
  return <UiEntity uiTransform={{ width: 1000, height: 34, flexDirection: 'row', alignItems: 'center', justifyContent: 'center' }}>{parts}</UiEntity>
}

/**
 * The controls as key caps + verbs (Phase 36). Sum: caps 78 + 84 + 36 + 64 + 116 = 378, verbs 70 + 64 + 66 + 76 + 124
 * = 400, 4 gaps x 26 = 104: 882 of 1000, so it stays right of the Explorer's chat (left 24 %).
 */
const KEYS: [string, string, number, number][] = [
  ['WASD', 'MOVE', 78, 70],
  ['SPACE', 'JUMP', 84, 64],
  ['F', 'DASH', 36, 66],
  ['LMB', 'SLASH', 64, 76],
  ['HOLD LMB', 'ABSORB ORB', 116, 124]
]
const Controls = () => {
  const parts: ReactEcs.JSX.Element[] = []
  let first = true
  for (const k of KEYS) {
    if (k[0] === 'F' && !DASH.enabled) continue
    parts.push(
      <UiEntity key={`kc${k[0]}`} uiTransform={{ width: k[2], height: 32, margin: { left: first ? 0 : 26 }, justifyContent: 'center', alignItems: 'center' }} uiBackground={{ color: c4(0.1, 0.085, 0.06, 0.95) }}>
        {rect('t', 0, 0, k[2], 1, GOLD)}
        {rect('b', 0, 30, k[2], 2, GOLD)}
        {rect('l', 0, 0, 1, 32, GOLD)}
        {rect('r', k[2] - 1, 0, 1, 32, GOLD)}
        <Txt v={k[0]} size={17} color={GOLD_HI} w={k[2]} h={30} />
      </UiEntity>
    )
    parts.push(
      <UiEntity key={`kv${k[0]}`} uiTransform={{ width: k[3], height: 32, padding: { left: 9 } }}>
        <Txt v={k[1]} size={18} color={BONE} w={k[3] - 9} h={32} align="middle-left" />
      </UiEntity>
    )
    first = false
  }
  return <UiEntity uiTransform={{ width: 1000, height: 32, margin: { top: 14 }, flexDirection: 'row', alignItems: 'center', justifyContent: 'center' }}>{parts}</UiEntity>
}

/**
 * Heights (1080 canvas): top band 10 + 104 + 32 + 16 + 40 = 202 of 206 (+ 18 edge = 224), bottom band 18 + 72 + 14 +
 * 32 + 38 + 34 = 208 of 238 (+ 18 edge = 256). The creature keeps the middle 600 px (56 %).
 */
const StartScreen = () => {
  const ph = phaseNow()
  const running = ph === 'FIGHT' || ph === 'HEART'
  const label = running ? 'JOIN BATTLE   [E]' : 'START BATTLE   [E]'
  const fighters = joinedCount()
  return (
    <UiEntity uiTransform={{ positionType: 'absolute', position: { top: 0, left: 0 }, width: '100%', height: '100%', flexDirection: 'column', alignItems: 'center', justifyContent: 'space-between' }}>
      <UiEntity uiTransform={{ width: '100%', height: 224, flexDirection: 'column', alignItems: 'center' }}>
        <UiEntity uiTransform={{ width: '100%', height: 206, flexDirection: 'column', alignItems: 'center', justifyContent: 'flex-start', padding: { top: 10 } }} uiBackground={{ color: VEIL }}>
          <Txt v="HYDRA" size={88} font="serif" color={BONE} w={900} h={104} />
          <Txt v="C U R S E   O F   R E G R O W T H" size={22} color={GOLD_HI} w={900} h={32} />
          <Divider w={520} h={16} />
          <LoopSteps />
        </UiEntity>
        <UiEntity uiTransform={{ width: '100%', height: 1 }} uiBackground={{ color: al(GOLD, 0.45) }} />
        <UiEntity uiTransform={{ width: '100%', height: 17 }} uiBackground={{ color: al(VEIL, 0.45) }} />
      </UiEntity>
      <UiEntity uiTransform={{ width: '100%', height: 256, flexDirection: 'column', alignItems: 'center' }}>
        <UiEntity uiTransform={{ width: '100%', height: 17 }} uiBackground={{ color: al(VEIL, 0.45) }} />
        <UiEntity uiTransform={{ width: '100%', height: 1 }} uiBackground={{ color: al(GOLD, 0.45) }} />
        <UiEntity uiTransform={{ width: '100%', height: 238, flexDirection: 'column', alignItems: 'center', justifyContent: 'flex-start' }} uiBackground={{ color: al(VEIL, 1.4) }}>
          <BigButton label={label} top={18} />
          <Controls />
          <Txt
            v={running ? `A BATTLE IS RAGING  -  ${fighters} FIGHTING` : 'EVERY HEAD YOU CUT GROWS BACK AS TWO.  THE NEW HEADS CAN BE SEALED FOR GOOD:'}
            size={18}
            color={running ? AMBER : al(BONE, 0.85)}
            w={1000}
            h={38}
          />
          <UiEntity uiTransform={{ width: 1000, height: 34 }}>
            <SealCycle />
          </UiEntity>
        </UiEntity>
      </UiEntity>
    </UiEntity>
  )
}

// ---------------------------------------------------------------------------
// HUD
// ---------------------------------------------------------------------------
/**
 * The top of the HUD (Phase 31b; the fixed row of 12 head slots and "n / 12" are gone - there is no head limit that
 * loses the fight any more). `HEADS n` (a plain number, coloured by the mood) and THREE BLOODLINE SIGILS, fire / frost
 * / storm, from state.lineages(). That row IS the progress to victory (three sealed = the heart):
 *   ORIGINAL   the original head still lives          icon + name in the element's colour, "ORIGINAL HEAD"
 *   OPEN       it was cut: n HEADS . m STUMPS remain   the two numbers, an underline in the element's colour
 *   SEALED     nothing of it lives or regrows         icon + name + frame in seal gold, "SEALED"
 * Under it one mood line (the goal; at 7+ heads the lesson; at the technical ceiling THE HYDRA CAN GROW NO FURTHER)
 * and the stump chips. Widths: 130 + 3 x (206 + 8) = 772 of 790; a cell = 26 + 10 icon, 160 text (76 + 84 numbers).
 * No text below size 14 (the canvas is 1920 x 1080: 14 is ~9 px on a 720p screen).
 */
const WAIT_SPLIT = 3
const TOP = { w: 790, h: 72, headsW: 130, cellW: 206, cellH: 52, textW: 160 }
const HeadSeals = () => {
  const s = world.session
  const active = countActive()
  const danger = Math.max(0, Math.min(2, s?.danger ?? 0))
  const col = DANGER_COLOR[danger]
  const t = clock()
  const pulse = clamp01(1 - (t - ui.pulseAt) / 0.7)
  const cells: ReactEcs.JSX.Element[] = []
  let lines: { lineageId: number; element: Element; state: 'original' | 'open' | 'sealed'; heads: number; stumps: number }[] = []
  try {
    lines = lineages()
  } catch (err) {
    lines = []
  }
  for (const ln of lines) {
    const el = ln.element
    const sealed = ln.state === 'sealed'
    const open = ln.state === 'open'
    const main = sealed ? GOLD_HI : elColor(el)
    const W = TOP.cellW
    const H = TOP.cellH
    cells.push(
      <UiEntity key={`ln${ln.lineageId}`} uiTransform={{ width: W, height: H, margin: { left: 4, right: 4 }, flexDirection: 'row', alignItems: 'center', justifyContent: 'center' }} uiBackground={{ color: sealed ? c4(0.16, 0.13, 0.05, 0.75) : CLEAR }}>
        {sealed ? rect('t', 0, 0, W, 1, GOLD) : <NONE />}
        {sealed ? rect('l', 0, 0, 1, H, GOLD) : <NONE />}
        {sealed ? rect('r', W - 1, 0, 1, H, GOLD) : <NONE />}
        {rect('b', 0, H - (open ? 2 : 1), W, open ? 2 : 1, sealed ? GOLD : open ? elColor(el, 0.9) : al(DEAD, 0.5))}
        <ElIcon el={el} size={26} color={main} right={10} />
        <UiEntity uiTransform={{ width: TOP.textW, height: 44, flexDirection: 'column' }}>
          <Txt v={ELEMENT_LABEL[el]} size={16} color={main} w={TOP.textW} h={24} align="middle-left" />
          {open ? (
            <UiEntity uiTransform={{ width: TOP.textW, height: 20, flexDirection: 'row' }}>
              <Txt v={`${ln.heads} ${ln.heads === 1 ? 'HEAD' : 'HEADS'}`} size={14} color={BONE} w={76} h={20} align="middle-left" />
              <Txt v={`${ln.stumps} ${ln.stumps === 1 ? 'STUMP' : 'STUMPS'}`} size={14} color={ln.stumps > 0 ? AMBER : DIM} w={84} h={20} align="middle-left" />
            </UiEntity>
          ) : (
            <Txt v={sealed ? 'SEALED' : 'ORIGINAL HEAD'} size={14} color={sealed ? GOLD_HI : DIM} w={TOP.textW} h={20} align="middle-left" />
          )}
        </UiEntity>
      </UiEntity>
    )
  }
  // the technical ceiling (state.headCeiling: no denominator is ever shown), or the host holding splits back:
  // a stump that has been SPLITTING for more than WAIT_SPLIT seconds is waiting for room
  let full = active >= headCeiling()
  if (!full) {
    const now = s?.time ?? 0
    const heads = world.heads ?? {}
    for (const k in heads) {
      const h = heads[k]
      if (h && h.state === 'SPLITTING' && now - h.stateSince > WAIT_SPLIT) {
        full = true
        break
      }
    }
  }
  const state = full ? 'THE HYDRA CAN GROW NO FURTHER' : danger >= 1 ? 'THE HYDRA GROWS. SEAL THE STUMPS.' : 'CUT AND SEAL ALL THREE TO REACH THE HEART'
  const stateCol = full ? al(BONE, 0.85) : danger >= 1 ? al(AMBER, 0.95) : al(BONE, 0.8)
  return (
    <UiEntity uiTransform={{ positionType: 'absolute', position: { top: 22, left: 0 }, width: '100%', height: 136, flexDirection: 'column', alignItems: 'center' }}>
      <UiEntity uiTransform={{ width: TOP.w, height: TOP.h, flexDirection: 'row', alignItems: 'center', justifyContent: 'center' }} uiBackground={{ color: al(PANEL, 0.7) }}>
        {frame(TOP.w, TOP.h, al(GOLD, 0.35), al(GOLD, 0.85), 12, 2)}
        <UiEntity uiTransform={{ width: TOP.headsW, height: 60, flexDirection: 'column', alignItems: 'center' }}>
          <Txt v="HEADS" size={14} color={DIM} w={TOP.headsW} h={20} />
          <Txt v={`${active}`} size={30 + Math.round(6 * pulse)} font="serif" color={col} w={TOP.headsW} h={40} />
        </UiEntity>
        {cells}
      </UiEntity>
      <Txt v={state} size={16} color={stateCol} w={600} h={26} />
      {safe('chips', StumpChips)}
    </UiEntity>
  )
}

/**
 * "Which stumps can MY blade seal?" - one chip per stump that is still going to split (at most CHIP.max, the ones my
 * blade seals first), right under the head row:
 *   [icon] FROST   SEAL IT NOW   7      my blade seals it: lit gold frame, pulsing; the number = seconds until it splits
 *   [icon] FIRE    NEEDS [icon] STORM 9  another blade is needed: calm, the needed element named
 *   [icon] FIRE    ALWAYS REGROWS        one of the three originals: nothing stops it
 *   [icon] FIRE    SPLITTING             too late (HELD BACK when it waits at the technical ceiling)
 * Widths: 8 + 18 + 6 = 32 icon, 54 name, then 124 + 36 (seal) / 50 + 22 + 62 + 36 (needs) / 160 (others) <= 260.
 */
const CHIP = { w: 260, h: 30, gap: 8, max: 3 } // max 0 = the row is off
const StumpChips = () => {
  const list = stumpInfos()
  if (list.length === 0) return <UiEntity uiTransform={{ width: 10, height: CHIP.h }} />
  const t = clock()
  const pulse = 0.6 + 0.4 * Math.abs(Math.sin(t * 5))
  const chips: ReactEcs.JSX.Element[] = []
  for (let i = 0; i < list.length && i < CHIP.max; i++) {
    const it = list[i]
    const el = it.h.element
    const urgent = it.secs >= 0 && it.secs <= 3
    const secs = it.secs >= 0 ? `${it.secs}` : ''
    const secCol = urgent ? c4(1, 0.25, 0.2, pulse) : BONE
    const forced = it.h.forced
    const late = it.h.state === 'SPLITTING'
    // at the technical ceiling a stump waits in SPLITTING until there is room
    const held = late && (world.session?.time ?? 0) - it.h.stateSince > WAIT_SPLIT
    const edge = it.mine ? al(GOLD_HI, pulse) : al(DEAD, 0.6)
    chips.push(
      <UiEntity key={`chip${it.h.id}`} uiTransform={{ width: CHIP.w, height: CHIP.h, margin: { left: CHIP.gap / 2, right: CHIP.gap / 2 }, flexDirection: 'row', alignItems: 'center' }} uiBackground={{ color: it.mine ? c4(0.16, 0.13, 0.05, 0.85) : al(PANEL, 0.7) }}>
        {rect('t', 0, 0, CHIP.w, it.mine ? 2 : 1, edge)}
        {rect('b', 0, CHIP.h - (it.mine ? 2 : 1), CHIP.w, it.mine ? 2 : 1, edge)}
        {rect('l', 0, 0, it.mine ? 3 : 1, CHIP.h, edge)}
        {rect('r', CHIP.w - (it.mine ? 3 : 1), 0, it.mine ? 3 : 1, CHIP.h, edge)}
        <ElIcon el={el} size={18} left={8} right={6} />
        <Txt v={ELEMENT_LABEL[el]} size={14} color={elColor(el)} w={54} h={CHIP.h} align="middle-left" />
        {late ? (
          <Txt v={held ? 'HELD BACK' : 'SPLITTING'} size={14} color={held ? DIM : BLOOD} w={160} h={CHIP.h} align="middle-left" />
        ) : forced ? (
          <Txt v="ALWAYS REGROWS" size={14} color={DIM} w={160} h={CHIP.h} align="middle-left" />
        ) : it.mine ? (
          <Txt v="SEAL IT NOW" size={15} color={al(GOLD_HI, 0.75 + 0.25 * pulse)} w={124} h={CHIP.h} align="middle-left" />
        ) : (
          <Txt v="NEEDS" size={14} color={DIM} w={50} h={CHIP.h} align="middle-left" />
        )}
        {!late && !forced && !it.mine ? <ElIcon el={it.need} size={16} right={6} /> : <NONE />}
        {!late && !forced && !it.mine ? <Txt v={ELEMENT_LABEL[it.need]} size={15} color={elColor(it.need)} w={62} h={CHIP.h} align="middle-left" /> : <NONE />}
        {!late && !forced ? <Txt v={secs} size={16} color={secCol} w={36} h={CHIP.h} align="middle-right" /> : <NONE />}
      </UiEntity>
    )
  }
  return <UiEntity uiTransform={{ width: CHIP.max * (CHIP.w + CHIP.gap), height: CHIP.h, flexDirection: 'row', justifyContent: 'center' }}>{chips}</UiEntity>
}

/**
 * Vitals: my essence (icon + name) with the stumps it seals, and the HP bar; the AWAKENED mark left of it, +N HP right.
 * Row of three boxes, the panel stays centred: [270 AWAKENED mark] 10 [520 panel] 10 [270 +N HP]  = 1080.
 * Panel rows are 480 wide: 20 + 10 icon, 190 essence name, 260 what it seals;  44 "HP" + 378 bar + 58 number.
 */
const VIT = { w: 520, h: 80, bar: 378, side: 270, gap: 10, row: 480 }
const HEAL_SECONDS = 1.8
const Vitals = () => {
  const l = world.local
  const t = clock()
  const frac = clamp01(l.maxHp > 0 ? l.hp / l.maxHp : 0)
  const blade = myBlade()
  const neck = blade === 'none' ? 'none' : sealsWhat(blade)
  const heart = phaseNow() === 'HEART'
  // at a quarter of the health the panel's frame, the bar and the number turn red and breathe
  const low = l.alive && frac <= 0.25
  const lowPulse = 0.6 + 0.4 * Math.abs(Math.sin(t * 4))
  // +N HP: the number rises next to the bar and fades, the bar itself flashes in the heal colour
  const healAge = t - ui.healAt
  const healing = healAge >= 0 && healAge < HEAL_SECONDS && ui.healAmount > 0
  const healK = healing ? healAge / HEAL_SECONDS : 1
  const flash = healing ? clamp01(1 - healAge / 0.9) : 0
  const base = frac > 0.5 ? c4(0.84, 0.86, 0.8) : frac > 0.25 ? AMBER : BLOOD
  const hpCol = c4(base.r + (HEAL.r - base.r) * flash, base.g + (HEAL.g - base.g) * flash, base.b + (HEAL.b - base.b) * flash)
  const barEdge = flash > 0 ? al(HEAL, 0.5 + 0.5 * flash) : al(GOLD, 0.5)
  // AWAKENED: my next slash with this element is the empowered one (src/player owns the flag and clears it at the release)
  const aw = l.awaken ?? 'none'
  const awake = aw !== 'none' && aw === blade && l.alive
  const awPulse = 0.65 + 0.35 * Math.abs(Math.sin(t * 6))
  const idle = blade !== 'none' ? '' : heart ? 'GO TO AN ORB, HOLD LMB' : looseOrb() ? 'GO TO AN ORB, HOLD LMB' : 'CUT A HEAD, TAKE ITS ORB'
  return (
    <UiEntity uiTransform={{ positionType: 'absolute', position: { bottom: 34, left: 0 }, width: '100%', height: VIT.h, flexDirection: 'row', justifyContent: 'center' }}>
      {awake ? (
        <UiEntity uiTransform={{ width: VIT.side, height: VIT.h, margin: { right: VIT.gap }, flexDirection: 'column', alignItems: 'center', justifyContent: 'center' }} uiBackground={{ color: al(PANEL, 0.78) }}>
          {frame(VIT.side, VIT.h, elColor(aw, 0.5 * awPulse), elColor(aw, awPulse), 12, 3)}
          <UiEntity uiTransform={{ width: 250, height: 40, flexDirection: 'row', alignItems: 'center', justifyContent: 'center' }}>
            <ElIcon el={aw} size={22} color={elColor(aw, awPulse)} right={10} />
            <Txt v="AWAKENED" size={24} font="serif" color={elColor(aw, 0.7 + 0.3 * awPulse)} w={150} h={40} align="middle-left" />
          </UiEntity>
          <Txt v="NEXT SLASH HITS HARDER" size={14} color={BONE} w={250} h={24} />
        </UiEntity>
      ) : (
        <UiEntity uiTransform={{ width: VIT.side, height: VIT.h, margin: { right: VIT.gap } }} />
      )}
      <UiEntity uiTransform={{ width: VIT.w, height: VIT.h, flexDirection: 'column', alignItems: 'center', justifyContent: 'center' }} uiBackground={{ color: al(PANEL, 1.05) }}>
        {blade !== 'none' ? rect('el', 0, 0, 6, VIT.h, elColor(blade)) : <NONE />}
        {frame(VIT.w, VIT.h, low ? al(BLOOD, lowPulse) : al(GOLD, 0.35), low ? al(BLOOD, lowPulse) : al(GOLD, 0.85), 12, low ? 3 : 2)}
        <UiEntity uiTransform={{ width: VIT.row, height: 34, flexDirection: 'row', alignItems: 'center' }}>
          <ElIcon el={blade} size={20} color={blade === 'none' ? DEAD : undefined} right={10} />
          <Txt v={blade === 'none' ? 'NO ESSENCE' : `${ELEMENT_LABEL[blade]} ESSENCE`} size={20} color={blade === 'none' ? DIM : elColor(blade)} w={190} h={34} align="middle-left" />
          {blade === 'none' ? (
            <Txt v={idle} size={16} color={looseOrb() ? BONE : DIM} w={260} h={34} align="middle-right" />
          ) : heart ? (
            <Txt v={heartHas(blade) ? 'ITS SEAL IS SET' : 'ITS SEAL IS NEEDED'} size={15} color={heartHas(blade) ? DIM : GOLD_HI} w={260} h={34} align="middle-right" />
          ) : (
            <UiEntity uiTransform={{ width: 260, height: 34, flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end' }}>
              <Txt v="SEALS" size={15} color={GOLD} w={60} h={34} align="middle-right" />
              <ElIcon el={neck} size={20} left={10} right={8} />
              <Txt v={`${ELEMENT_LABEL[neck]} STUMPS`} size={17} color={elColor(neck)} w={150} h={34} align="middle-left" />
            </UiEntity>
          )}
        </UiEntity>
        <UiEntity uiTransform={{ width: VIT.row, height: 26, flexDirection: 'row', alignItems: 'center' }}>
          <Txt v="HP" size={16} color={low ? BLOOD : DIM} w={44} h={22} align="middle-left" />
          <UiEntity uiTransform={{ width: VIT.bar, height: 14 }} uiBackground={{ color: TRACK }}>
            <UiEntity uiTransform={{ width: `${Math.round(frac * 100)}%`, height: '100%' }} uiBackground={{ color: hpCol }} />
            {rect('hp-t', 0, 0, VIT.bar, flash > 0 ? 2 : 1, barEdge)}
            {rect('hp-b', 0, flash > 0 ? 12 : 13, VIT.bar, flash > 0 ? 2 : 1, barEdge)}
            {rect('hp-1', VIT.bar * 0.25, 0, 1, 14, c4(0, 0, 0, 0.55))}
            {rect('hp-2', VIT.bar * 0.5, 0, 1, 14, c4(0, 0, 0, 0.55))}
            {rect('hp-3', VIT.bar * 0.75, 0, 1, 14, c4(0, 0, 0, 0.55))}
          </UiEntity>
          <Txt v={`${Math.max(0, Math.ceil(l.hp - 1e-6))}`} size={21} color={flash > 0 ? HEAL : frac > 0.5 ? BONE : frac > 0.25 ? AMBER : BLOOD} w={58} h={24} align="middle-right" />
        </UiEntity>
      </UiEntity>
      <UiEntity uiTransform={{ width: VIT.side, height: VIT.h, margin: { left: VIT.gap } }}>
        {healing ? (
          <UiEntity uiTransform={{ positionType: 'absolute', position: { left: 162, top: Math.round(38 - 34 * healK) }, width: 108, height: 40 }}>
            <Txt v={`+${Math.round(ui.healAmount)} HP`} size={27} font="serif" color={al(HEAL, clamp01((1 - healK) / 0.35))} w={108} h={40} align="middle-left" />
          </UiEntity>
        ) : (
          <NONE />
        )}
        {safe('dash', DashMark)}
      </UiEntity>
    </UiEntity>
  )
}

/**
 * DASH mark (Phase 34; Phase 36: next to the vitals panel and as tall as it, so it reads in the corner of the eye):
 * gold frame + gold bar when ready, grey with a filling bar while it cools, a short glow when it becomes ready. It is
 * x 0..150 of the 270 x 80 box right of the panel; the +N HP number owns x 162..270. Only alive in a fight, DASH.enabled.
 */
const DASH_MARK = { left: 0, top: 0, w: 150, h: 80, bar: 122, flash: 0.45 }
let dashWasReady = true
let dashReadyAt = -10
const DashMark = () => {
  const l = world.local
  const ph = phaseNow()
  if (!DASH.enabled || !l.joined || !l.alive || (ph !== 'FIGHT' && ph !== 'HEART')) {
    dashWasReady = true
    return <NONE />
  }
  const t = clock()
  const r = clamp01(dashReady01())
  const ok = r >= 1
  if (ok && !dashWasReady) dashReadyAt = t
  dashWasReady = ok
  const flash = clamp01(1 - (t - dashReadyAt) / DASH_MARK.flash)
  const txt = ok ? al(BONE, 1) : al(DIM, 0.6)
  const fill = ok ? c4(GOLD_HI.r + (1 - GOLD_HI.r) * flash, GOLD_HI.g + (1 - GOLD_HI.g) * flash, GOLD_HI.b + (1 - GOLD_HI.b) * flash) : al(BONE, 0.4)
  return (
    <UiEntity
      uiTransform={{ positionType: 'absolute', position: { left: DASH_MARK.left, top: DASH_MARK.top }, width: DASH_MARK.w, height: DASH_MARK.h, flexDirection: 'column', alignItems: 'center', justifyContent: 'center' }}
      uiBackground={{ color: flash > 0 ? c4(0.05 + 0.5 * flash, 0.045 + 0.4 * flash, 0.045 + 0.2 * flash, 0.85) : al(PANEL, ok ? 1.05 : 0.8) }}
    >
      {frame(DASH_MARK.w, DASH_MARK.h, ok ? al(GOLD, 0.5) : al(DEAD, 0.4), ok ? GOLD_HI : al(DEAD, 0.6), 12, flash > 0 ? 4 : 2)}
      <UiEntity uiTransform={{ width: DASH_MARK.bar, height: 36, flexDirection: 'row', alignItems: 'center', justifyContent: 'center' }}>
        <Txt v="F" size={26} font="serif" color={ok ? GOLD_HI : al(GOLD, 0.6)} w={30} h={34} />
        <Txt v="DASH" size={21} color={txt} w={80} h={34} />
      </UiEntity>
      <UiEntity uiTransform={{ width: DASH_MARK.bar, height: 12, margin: { top: 4 } }} uiBackground={{ color: TRACK }}>
        <UiEntity uiTransform={{ width: `${Math.round(r * 100)}%`, height: '100%' }} uiBackground={{ color: fill }} />
      </UiEntity>
    </UiEntity>
  )
}

/**
 * The single centre line. Only these may appear here, by priority: respawn, the stomp cue (get ready -> JUMP! ->
 * COUNTER!), NEED <ELEMENT>, "this stump cannot be sealed / too early / too late", absorb progress, the tutorial's
 * `centre` (first forced split, head milestones, the heart rite), absorb prompt.
 * `special` = the framed serif version (the first forced split, the exposed heart); `el` adds that element's icon.
 */
type Centre = { text: string; color: Color4; size: number; bar: number; barColor: Color4; special: boolean; el: BladeElement | '' }
const NOTE_SECONDS = 1.8
function centreLine(): Centre | null {
  const l = world.local
  const t = clock()
  const plain = { bar: -1, barColor: BLOOD, special: false, el: '' as BladeElement | '' }
  if (!l.alive) {
    if (l.respawnAt > 0) return { ...plain, text: `YOU FELL  -  RETURNING IN ${Math.max(0, Math.ceil(l.respawnAt - t))}`, color: BLOOD, size: 30 }
    return { ...plain, text: 'YOU FELL', color: BLOOD, size: 30 }
  }
  // TITAN STOMP, every time: nothing else is as urgent for the next second. The bar runs up to the moment to jump.
  const stomp = stompCue()
  if (stomp) {
    if (stomp.jump) return { ...plain, text: 'JUMP!     [SPACE]', color: c4(WAVE.r, WAVE.g, WAVE.b, 0.75 + 0.25 * Math.abs(Math.sin(t * 16))), size: 60, bar: 1, barColor: WAVE, special: true }
    return { ...plain, text: 'THE HYDRA REARS UP  -  GET READY TO JUMP', color: AMBER, size: 30, bar: stomp.k, barColor: WAVE }
  }
  // ... and when the ring went past me without hitting me: the necks are open for a moment
  const counterAge = t - ui.counterAt
  if (counterAge >= 0 && counterAge < COUNTER_SECONDS) {
    const pop = clamp01(1 - counterAge / 0.15)
    return { ...plain, text: 'COUNTER!   THE NECKS ARE OPEN', color: al(GOLD_HI, clamp01((COUNTER_SECONDS - counterAge) / 0.4)), size: 36 + Math.round(8 * pop) }
  }
  const needAge = t - ui.needAt
  if (needAge >= 0 && needAge < NEED_SECONDS) {
    // pops in bigger for the first 0.15 s, fades over the last 0.5 s
    const pop = clamp01(1 - needAge / 0.15)
    const a = clamp01((NEED_SECONDS - needAge) / 0.5)
    return { ...plain, text: `NEED ${ELEMENT_LABEL[ui.needEl]}`, color: elColor(ui.needEl, a), size: 40 + Math.round(10 * pop), el: ui.needEl }
  }
  const noteAge = t - ui.noteAt
  if (noteAge >= 0 && noteAge < NOTE_SECONDS && ui.noteText !== '') {
    // my slash on a stump did nothing, and not because of the element (an original / too early / too late)
    return { ...plain, text: ui.noteText, color: al(ui.noteColor, clamp01((NOTE_SECONDS - noteAge) / 0.5)), size: 34 }
  }
  if (l.absorbEssenceId !== 0 && l.absorbProgress > 0) {
    const el = world.essences?.[l.absorbEssenceId]?.element ?? 'none'
    return { ...plain, text: `ABSORBING ${ELEMENT_LABEL[el]}`, color: elColor(el), size: 26, bar: clamp01(l.absorbProgress), barColor: elColor(el), el }
  }
  if (centre.text !== '' && t < centre.until) {
    const col = centre.el !== '' && centre.el !== 'none' ? elColor(centre.el) : TONE[centre.tone] ?? BONE
    const size = centre.size > 0 ? centre.size : centre.special ? 46 : 36
    return { ...plain, text: centre.text, color: c4(col.r, col.g, col.b, clamp01((centre.until - t) / 0.5)), size, barColor: col, special: true, el: centre.el }
  }
  if (l.aimEssenceId !== 0) {
    const el = world.essences?.[l.aimEssenceId]?.element ?? 'none'
    return { ...plain, text: `HOLD LMB TO ABSORB ${ELEMENT_LABEL[el]}`, color: elColor(el), size: 26, bar: 0, barColor: elColor(el), el }
  }
  return null
}

const CentreLine = () => {
  const line = centreLine()
  if (!line) return <NONE />
  const W = line.special ? 1000 : 900
  const H = line.special ? 86 : 62
  const a = clamp01(line.color.a)
  // the stomp's JUMP! is framed in the shockwave's own near-white: gold stays the colour of seals
  const jump = line.barColor === WAVE && line.special
  const edge = jump ? al(WAVE, 0.8 * a) : al(line.special ? GOLD : line.color, line.special ? 0.7 * a : 0.4 * a)
  const hasIcon = line.el !== '' && line.el !== 'none'
  return (
    <UiEntity uiTransform={{ positionType: 'absolute', position: { top: line.special ? 678 : 690, left: 0 }, width: '100%', height: 120, flexDirection: 'column', alignItems: 'center' }}>
      <UiEntity uiTransform={{ width: W, height: H, flexDirection: 'row', justifyContent: 'center', alignItems: 'center' }} uiBackground={{ color: c4(0.02, 0.02, 0.03, (line.special ? 0.74 : 0.62) * a) }}>
        {line.special ? frame(W, H, edge, al(jump ? WAVE : GOLD_HI, a), 18, 3) : [rect('cl-t', 0, 0, W, 1, edge), rect('cl-b', 0, H - 1, W, 1, edge)]}
        {hasIcon ? <ElIcon el={line.el as BladeElement} size={30} right={16} /> : <NONE />}
        <Txt v={line.text} size={line.size} font={line.special ? 'serif' : 'sans-serif'} color={line.color} w={hasIcon ? 620 : W - 40} h={H - 4} />
        {hasIcon ? <UiEntity uiTransform={{ width: 46, height: 30 }} /> : <NONE />}
      </UiEntity>
      <UiEntity uiTransform={{ width: 360, height: 10, margin: { top: 8 }, display: line.bar >= 0 ? 'flex' : 'none' }} uiBackground={{ color: TRACK }}>
        <UiEntity uiTransform={{ width: `${Math.round(Math.max(0, line.bar) * 100)}%`, height: '100%' }} uiBackground={{ color: line.barColor }} />
        {rect('ab-t', 0, 0, 360, 1, al(GOLD, 0.5))}
        {rect('ab-b', 0, 9, 360, 1, al(GOLD, 0.5))}
      </UiEntity>
    </UiEntity>
  )
}

/** The small teaching line above the vitals panel (tutorial.ts queues it through the shared `hint`). */
const LowLine = () => {
  const t = clock()
  if (hint.text === '' || t >= hint.until || !world.local.alive) return <NONE />
  // while JUMP! is up nothing else asks to be read
  if (stompCue()?.jump) return <NONE />
  const el = lowEl.serial === hint.serial ? lowEl.el : ''
  const base = el !== '' ? elColor(el) : TONE[hint.tone] ?? BONE
  const a = clamp01((hint.until - t) / 0.5)
  const W = 940
  return (
    <UiEntity uiTransform={{ positionType: 'absolute', position: { bottom: 128, left: 0 }, width: '100%', height: 40, flexDirection: 'column', alignItems: 'center' }}>
      <UiEntity uiTransform={{ width: W, height: 38, justifyContent: 'center', alignItems: 'center' }} uiBackground={{ color: c4(0.02, 0.02, 0.03, 0.68 * a) }}>
        {rect('ll-l', 0, 0, 3, 38, al(GOLD, 0.85 * a))}
        {rect('ll-r', W - 3, 0, 3, 38, al(GOLD, 0.85 * a))}
        <Txt v={hint.text} size={20} color={c4(base.r, base.g, base.b, a)} w={W - 30} h={36} />
      </UiEntity>
    </UiEntity>
  )
}

/**
 * Crosshair hit marker: four short ticks round the screen centre that pop outwards for ~0.14 s when one of my slashes
 * connects (src/player writes world.local.hitMarkAt / hitMarkKind). Bigger, red and longer for a sever.
 */
const MARK: Record<string, { color: Color4; len: number; thick: number; gap: number; grow: number; seconds: number }> = {
  neck: { color: c4(1, 1, 1), len: 12, thick: 3, gap: 7, grow: 9, seconds: 0.14 },
  head: { color: c4(0.78, 0.78, 0.74), len: 8, thick: 2, gap: 7, grow: 6, seconds: 0.12 },
  stump: { color: c4(1, 0.86, 0.5), len: 12, thick: 3, gap: 7, grow: 9, seconds: 0.14 },
  heart: { color: c4(1, 0.25, 0.2), len: 16, thick: 4, gap: 8, grow: 14, seconds: 0.22 },
  sever: { color: c4(1, 0.16, 0.1), len: 22, thick: 5, gap: 9, grow: 20, seconds: 0.3 }
}
const MARK_BOX = 160
const HitMarker = () => {
  const l = world.local
  const m = MARK[l.hitMarkKind] ?? MARK.neck
  const age = clock() - (l.hitMarkAt ?? -10)
  if (!(age >= 0 && age < m.seconds)) return <NONE />
  const k = age / m.seconds
  const gap = m.gap + m.grow * (1 - (1 - k) * (1 - k))
  const col = c4(m.color.r, m.color.g, m.color.b, 1 - k * k)
  const c = MARK_BOX / 2
  const h = m.thick / 2
  const tick = (key: string, left: number, top: number, w: number, hgt: number) => (
    <UiEntity key={key} uiTransform={{ positionType: 'absolute', position: { left: Math.round(left), top: Math.round(top) }, width: w, height: hgt }} uiBackground={{ color: col }} />
  )
  return (
    <UiEntity uiTransform={{ positionType: 'absolute', position: { top: 0, left: 0 }, width: '100%', height: '100%', justifyContent: 'center', alignItems: 'center' }}>
      <UiEntity uiTransform={{ width: MARK_BOX, height: MARK_BOX }}>
        {tick('hl', c - gap - m.len, c - h, m.len, m.thick)}
        {tick('hr', c + gap, c - h, m.len, m.thick)}
        {tick('hu', c - h, c - gap - m.len, m.thick, m.len)}
        {tick('hd', c - h, c + gap, m.thick, m.len)}
      </UiEntity>
    </UiEntity>
  )
}

/**
 * Phase 27 crosshair (unchanged in Phase 28), all inside the same 160 px box as the hit marker, all tiny:
 *   - attack stance from world.local.atk / atkT: a thin ring in my blade's colour that CLOSES during the wind-up
 *     (the only time I am rooted), SNAPS small and bright at the release, stays dim through the recovery; two offset
 *     dashes when a heavy hit broke my wind-up;
 *   - the neck segment under the crosshair (aimHeadId / aimSeg): four pips on a short arc to the right, lit by that
 *     segment's remaining quarters (the same four steps as the damage look on the neck). The last one pulses red;
 *   - the word INTERRUPTED for a second when I broke one of the hydra's attacks.
 */
const RING = { open: 56, closed: 20, snap: 0.14, broken: 0.4, word: 1.1 }
const SEG_PIPS = 4
const Crosshair = () => {
  const l = world.local
  if (!l.alive) return <NONE />
  const t = clock()
  const c = MARK_BOX / 2
  const parts: ReactEcs.JSX.Element[] = []
  const blade = elColor(myBlade())
  const ring = (key: string, d: number, width: number, a: number) => {
    const size = Math.max(6, Math.round(d))
    parts.push(
      <UiEntity
        key={key}
        uiTransform={{ positionType: 'absolute', position: { left: Math.round(c - size / 2), top: Math.round(c - size / 2) }, width: size, height: size, borderRadius: size / 2, borderWidth: width, borderColor: c4(blade.r, blade.g, blade.b, clamp01(a)) }}
        uiBackground={{ color: CLEAR }}
      />
    )
  }
  const atk = l.atk ?? 'IDLE'
  const k = clamp01(l.atkT ?? 0)
  const snapAge = t - ui.snapAt
  const breakAge = t - ui.breakAt
  if (breakAge >= 0 && breakAge < RING.broken) {
    // my wind-up was broken: the ring is gone, two dashes knocked apart
    const a = 1 - breakAge / RING.broken
    const col = c4(1, 0.5, 0.2, a)
    const off = Math.round(4 * (1 - a))
    parts.push(<UiEntity key="bk1" uiTransform={{ positionType: 'absolute', position: { left: c - 17 - off, top: c - 6 }, width: 13, height: 3 }} uiBackground={{ color: col }} />)
    parts.push(<UiEntity key="bk2" uiTransform={{ positionType: 'absolute', position: { left: c + 4 + off, top: c + 3 }, width: 13, height: 3 }} uiBackground={{ color: col }} />)
  } else if (atk === 'WINDUP') {
    ring('rw', RING.open - (RING.open - RING.closed) * k * k, 2, 0.4 + 0.5 * k)
  } else if (snapAge >= 0 && snapAge < RING.snap) {
    const s = snapAge / RING.snap
    ring('rs', RING.closed - 7 * s, 4, 1 - 0.4 * s)
  } else if (atk === 'RELEASE') {
    ring('rs', RING.closed - 7, 4, 0.7)
  } else if (atk === 'RECOVERY') {
    ring('rr', RING.closed, 2, 0.1 + 0.2 * (1 - k))
  }
  // the aimed neck segment (every lookup guarded: the head or the segment may be gone this frame)
  const h = l.aimHeadId ? world.heads?.[l.aimHeadId] : undefined
  const seg = l.aimSeg ?? -1
  if (h && isActive(h) && seg >= 0 && Array.isArray(h.segHp) && Array.isArray(h.segMax) && seg < h.segHp.length && seg < h.segMax.length) {
    const max = h.segMax[seg]
    const hp = h.segHp[seg]
    if (typeof max === 'number' && typeof hp === 'number' && max > 0 && hp > 0) {
      const lit = Math.max(1, Math.min(SEG_PIPS, Math.ceil((hp / max) * SEG_PIPS - 1e-6)))
      const col = lit >= 3 ? c4(0.93, 0.9, 0.82, lit === SEG_PIPS ? 0.6 : 0.85) : lit === 2 ? AMBER : c4(1, 0.2, 0.14, 0.6 + 0.4 * Math.abs(Math.sin(t * 8)))
      for (let i = 0; i < SEG_PIPS; i++) {
        const ang = ((30 - 20 * i) * Math.PI) / 180 // lowest pip first: the arc empties from the top
        const x = c + 40 * Math.cos(ang)
        const y = c + 40 * Math.sin(ang)
        parts.push(
          <UiEntity key={`sg${i}`} uiTransform={{ positionType: 'absolute', position: { left: Math.round(x - 3), top: Math.round(y - 3) }, width: 6, height: 6, borderRadius: 3 }} uiBackground={{ color: i < lit ? col : c4(0.2, 0.19, 0.2, 0.45) }} />
        )
      }
    }
  }
  const wordAge = t - ui.brokeAt
  if (wordAge >= 0 && wordAge < RING.word) {
    parts.push(
      <UiEntity key="word" uiTransform={{ positionType: 'absolute', position: { left: 0, top: 122 }, width: MARK_BOX, height: 28, justifyContent: 'center', alignItems: 'center' }}>
        <Txt v="INTERRUPTED" size={18} color={c4(0.93, 0.9, 0.82, clamp01((RING.word - wordAge) / 0.4))} w={MARK_BOX} h={28} />
      </UiEntity>
    )
  }
  if (parts.length === 0) return <NONE />
  return (
    <UiEntity uiTransform={{ positionType: 'absolute', position: { top: 0, left: 0 }, width: '100%', height: '100%', justifyContent: 'center', alignItems: 'center' }}>
      <UiEntity uiTransform={{ width: MARK_BOX, height: MARK_BOX }}>{parts}</UiEntity>
    </UiEntity>
  )
}

/** Fellow fighters (only shown with more than one): the icon of each one's essence, the name greyed when down. */
const PlayerList = () => {
  const rows: ReactEcs.JSX.Element[] = []
  const players = Object.values(world.players ?? {})
    .filter((p) => p && p.joined)
    .slice(0, 6)
  for (const p of players) {
    const mine = p.id === world.local.id
    const el = (p.element ?? 'none') as BladeElement
    rows.push(
      <UiEntity key={`pl${p.id}`} uiTransform={{ width: 250, height: 30, flexDirection: 'row', alignItems: 'center' }}>
        <ElIcon el={el} size={20} color={!p.alive || el === 'none' ? DEAD : undefined} right={10} />
        <Txt v={cleanName(p.name)} size={18} color={!p.alive ? DEAD : mine ? BONE : DIM} w={216} h={30} align="middle-left" />
      </UiEntity>
    )
  }
  return (
    <UiEntity uiTransform={{ positionType: 'absolute', position: { top: 170, right: 36 }, width: 250, height: 190, flexDirection: 'column' }}>{rows}</UiEntity>
  )
}

const HurtEdge = () => {
  const k = clamp01(1 - (clock() - ui.hurtAt) / 0.45) * 0.5
  if (k <= 0.01) return <NONE />
  const col = c4(0.7, 0.05, 0.04, k)
  return (
    <UiEntity uiTransform={{ positionType: 'absolute', position: { top: 0, left: 0 }, width: '100%', height: '100%', flexDirection: 'column', justifyContent: 'space-between' }}>
      <UiEntity uiTransform={{ width: '100%', height: 46 }} uiBackground={{ color: col }} />
      <UiEntity uiTransform={{ width: '100%', height: 46 }} uiBackground={{ color: col }} />
    </UiEntity>
  )
}

const DebugLine = () => {
  const s = world.session
  const l = world.local
  const text = `sid ${s?.id ?? '?'}  ${s?.phase ?? '?'}  t ${(s?.time ?? 0).toFixed(1)}  heads ${s?.activeHeads ?? 0}/${s?.projectedHeads ?? 0}  danger ${s?.danger ?? 0}  ${l.isHost ? 'HOST' : 'client'}  peers ${l.peers}  keys: 1 sever  2 essence  3 seal  4 heal`
  return (
    <UiEntity uiTransform={{ positionType: 'absolute', position: { bottom: 8, right: 30 }, width: 1000, height: 24 }}>
      <Txt v={text} size={13} color={c4(0.6, 0.7, 0.6, 0.7)} w={1000} h={24} align="middle-right" />
    </UiEntity>
  )
}

/**
 * HEART RITE panel (Phase 31, replaces the band THE HEART IS EXPOSED). Everything from STATE (session.heart), so a
 * late joiner sees the same:
 *   SEAL THE HEART                 n / 3
 *   [flame] FIRE   [crystal] FROST   [bolt] STORM      a slot lights up once that element struck (SEALED); the slot
 *    SEALED         NEEDED            YOUR BLADE       of MY blade pulses while its seal is still needed
 *   STRIKE THE HEART | TAKE ANOTHER ESSENCE | TAKE AN ESSENCE        what I do NOW
 *   one small line with the how
 * Heights: 8 + 44 + 60 + 34 + 22 + 8 = 176. Widths: 3 slots x (200 + 12) = 636 of 700; title 440 + count 110 = 550.
 */
const HEART = { w: 700, h: 176, slotW: 200, slotH: 56 }
const HeartRite = () => {
  const t = clock()
  const l = world.local
  const blade = myBlade()
  const count = heartCount()
  const beat = 0.65 + 0.35 * Math.abs(Math.sin(t * (4 + count * 1.5)))
  const pulse = 0.55 + 0.45 * Math.abs(Math.sin(t * 6))
  const slots: ReactEcs.JSX.Element[] = []
  for (const el of ELEMENTS) {
    const set = heartHas(el)
    const mine = !set && blade === el && l.alive
    const edge = set ? elColor(el, 0.9) : mine ? elColor(el, pulse) : al(DEAD, 0.6)
    const k = set || mine ? 2 : 1
    slots.push(
      <UiEntity key={`hs-${el}`} uiTransform={{ width: HEART.slotW, height: HEART.slotH, margin: { left: 6, right: 6 }, flexDirection: 'row', alignItems: 'center', justifyContent: 'center' }} uiBackground={{ color: set ? elColor(el, 0.2) : TRACK }}>
        {rect('t', 0, 0, HEART.slotW, k, edge)}
        {rect('b', 0, HEART.slotH - k, HEART.slotW, k, edge)}
        {rect('l', 0, 0, k, HEART.slotH, edge)}
        {rect('r', HEART.slotW - k, 0, k, HEART.slotH, edge)}
        <ElIcon el={el} size={30} color={set ? elColor(el) : mine ? elColor(el, 0.6 + 0.4 * pulse) : elColor(el, 0.35)} right={14} />
        <UiEntity uiTransform={{ width: 116, height: 46, flexDirection: 'column' }}>
          <Txt v={ELEMENT_LABEL[el]} size={19} color={set || mine ? elColor(el) : elColor(el, 0.6)} w={116} h={26} align="middle-left" />
          <Txt v={set ? 'SEALED' : mine ? 'YOUR BLADE' : 'NEEDED'} size={14} color={set ? GOLD_HI : mine ? al(BONE, 0.6 + 0.4 * pulse) : DIM} w={116} h={20} align="middle-left" />
        </UiEntity>
      </UiEntity>
    )
  }
  const needs = heartNeeds()
  let action = ''
  let how = ''
  let actCol = BONE
  if (!l.alive) {
    action = ''
  } else if (count >= 3 || needs.length === 0) {
    action = 'THE CURSE BREAKS'
    actCol = GOLD_HI
  } else if (blade === 'none') {
    action = 'TAKE AN ESSENCE'
    how = 'WALK UP TO AN ORB IN FRONT OF THE HEART AND HOLD LMB ON IT'
    actCol = al(BONE, 0.7 + 0.3 * pulse)
  } else if (!heartHas(blade)) {
    action = 'STRIKE THE HEART'
    how = `YOUR ${ELEMENT_LABEL[blade]} BLADE SETS THE ${ELEMENT_LABEL[blade]} SEAL`
    actCol = elColor(blade, 0.7 + 0.3 * pulse)
  } else {
    action = 'TAKE ANOTHER ESSENCE'
    how = `THE ${ELEMENT_LABEL[blade]} SEAL IS SET.  HOLD LMB ON THE ${needs.map((n) => ELEMENT_LABEL[n]).join(' OR ')} ORB.`
    actCol = al(BONE, 0.7 + 0.3 * pulse)
  }
  return (
    <UiEntity uiTransform={{ positionType: 'absolute', position: { top: 22, left: 0 }, width: '100%', height: HEART.h, alignItems: 'center', flexDirection: 'column' }}>
      <UiEntity uiTransform={{ width: HEART.w, height: HEART.h, flexDirection: 'column', alignItems: 'center', justifyContent: 'flex-start', padding: { top: 8 } }} uiBackground={{ color: al(PANEL, 0.8) }}>
        {frame(HEART.w, HEART.h, al(GOLD, 0.45), GOLD_HI, 14, 3)}
        <UiEntity uiTransform={{ width: 550, height: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'center' }}>
          <Txt v="SEAL THE HEART" size={30} font="serif" color={c4(1, 0.3, 0.28, beat)} w={440} h={44} />
          <Txt v={`${count} / 3`} size={30} font="serif" color={GOLD_HI} w={110} h={44} align="middle-left" />
        </UiEntity>
        <UiEntity uiTransform={{ width: 3 * (HEART.slotW + 12), height: 60, flexDirection: 'row', alignItems: 'center', justifyContent: 'center' }}>{slots}</UiEntity>
        <Txt v={action} size={24} color={actCol} w={HEART.w - 30} h={34} />
        <Txt v={how} size={16} color={al(BONE, 0.85)} w={HEART.w - 30} h={22} />
      </UiEntity>
    </UiEntity>
  )
}

/**
 * Co-op feedback (Phase 31 U5, only with two or more joined players, no gameplay effect): ONE short banner under the
 * top panel - TEAMWORK! / ALLY SAVED! / PERFECT SEAL!. A new one replaces the one on screen (never stacked).
 */
const BANNER_SECONDS = 2.4
const Banner = (p: { top: number }) => {
  const age = clock() - ui.bannerAt
  if (!(age >= 0 && age < BANNER_SECONDS) || ui.bannerText === '') return <NONE />
  const pop = clamp01(1 - age / 0.18)
  const a = clamp01((BANNER_SECONDS - age) / 0.5)
  const W = 460
  return (
    <UiEntity uiTransform={{ positionType: 'absolute', position: { top: p.top, left: 0 }, width: '100%', height: 56, flexDirection: 'column', alignItems: 'center' }}>
      <UiEntity uiTransform={{ width: W, height: 52, justifyContent: 'center', alignItems: 'center' }} uiBackground={{ color: c4(0.02, 0.02, 0.03, 0.6 * a) }}>
        {rect('bn-t', 0, 0, W, 1, al(GOLD, 0.8 * a))}
        {rect('bn-b', 0, 51, W, 1, al(GOLD, 0.8 * a))}
        <Txt v={ui.bannerText} size={32 + Math.round(8 * pop)} font="serif" color={al(GOLD_HI, a)} w={W - 20} h={50} />
      </UiEntity>
    </UiEntity>
  )
}
function banner(text: string) {
  ui.bannerText = text
  ui.bannerAt = clock()
}

/**
 * Off-screen threat arrows (Phase 31 U6): heads now strike from the sides. An attack aimed at ME, in its wind-up or
 * strike, whose SOURCE (the head; the body for a tail sweep) is more than THREAT.angle off my camera's forward gets a
 * soft arrow on that side of the screen in the attack's element colour. At most one per side (two in all).
 * The stomp is not listed: it has its own cue. Purely a read of world.attacks; every lookup is guarded.
 */
const THREAT = { angleCos: Math.cos((55 * Math.PI) / 180), edge: 70, colW: 8, heights: [10, 26, 42, 58, 74, 90] }
function threatSides(): { left: Element | ''; right: Element | '' } {
  const out = { left: '' as Element | '', right: '' as Element | '' }
  const s = world.session
  const l = world.local
  if (!s || s.phase !== 'FIGHT' || !l.alive || l.id === '') return out
  const attacks = world.attacks ?? {}
  let fwd: { x: number; z: number } | null = null
  let me: { x: number; z: number } | null = null
  for (const k in attacks) {
    const a = attacks[k]
    if (!a || a.targetId !== l.id || a.interruptedAt > 0 || a.kind === 'guard' || a.kind === 'stomp') continue
    if (s.time < a.start || s.time >= a.start + a.windup + a.active) continue
    const src = isHeadAttack(a) ? pose.headPos(a.headId) : a.headId === 0 ? bodyPos() : null
    if (!src) continue
    if (!fwd) {
      const f = camForward()
      const fl = Math.hypot(f.x, f.z)
      if (fl < 0.05) return out // looking straight up / down: no meaningful side
      fwd = { x: f.x / fl, z: f.z / fl }
      me = playerPos()
    }
    const dx = src.x - (me as { x: number; z: number }).x
    const dz = src.z - (me as { x: number; z: number }).z
    const dl = Math.hypot(dx, dz)
    if (dl < 0.5) continue
    const dot = (fwd.x * dx + fwd.z * dz) / dl
    if (dot >= THREAT.angleCos) continue // inside my view
    // left-handed frame (+X is right when facing +Z): a negative cross means the source is on my right
    const cross = fwd.x * dz - fwd.z * dx
    if (cross < 0) {
      if (out.right === '') out.right = a.element
    } else if (out.left === '') out.left = a.element
  }
  return out
}
const ThreatArrows = () => {
  let sides: { left: Element | ''; right: Element | '' }
  try {
    sides = threatSides()
  } catch (err) {
    return <NONE />
  }
  if (sides.left === '' && sides.right === '') return <NONE />
  const a = 0.45 + 0.4 * Math.abs(Math.sin(clock() * 7))
  const n = THREAT.heights.length
  const W = n * THREAT.colW
  const H = THREAT.heights[n - 1]
  const arrow = (side: 'left' | 'right', el: Element) => {
    const col = elColor(el, a)
    const cols: ReactEcs.JSX.Element[] = []
    for (let i = 0; i < n; i++) {
      // the tip (shortest column) points at the screen edge
      const h = THREAT.heights[i]
      const x = side === 'left' ? i * THREAT.colW : (n - 1 - i) * THREAT.colW
      cols.push(rect(`c${i}`, x, (H - h) / 2, THREAT.colW, h, col))
    }
    const pos = side === 'left' ? { left: THREAT.edge, top: 540 - H / 2 } : { right: THREAT.edge, top: 540 - H / 2 }
    return (
      <UiEntity key={`th-${side}`} uiTransform={{ positionType: 'absolute', position: pos, width: W, height: H }}>
        {cols}
      </UiEntity>
    )
  }
  return (
    <UiEntity uiTransform={{ positionType: 'absolute', position: { top: 0, left: 0 }, width: '100%', height: '100%' }}>
      {sides.left !== '' ? arrow('left', sides.left) : <NONE />}
      {sides.right !== '' ? arrow('right', sides.right) : <NONE />}
    </UiEntity>
  )
}

const Hud = () => {
  const ph = phaseNow()
  return (
    <UiEntity uiTransform={{ positionType: 'absolute', position: { top: 0, left: 0 }, width: '100%', height: '100%' }}>
      {safe('hurt', HurtEdge)}
      {safe('threat', ThreatArrows)}
      {ph === 'HEART' ? safe('heart', HeartRite) : safe('top', HeadSeals)}
      {safe('banner', () => Banner({ top: ph === 'HEART' ? 208 : 168 }))}
      {safe('vitals', Vitals)}
      {safe('low', LowLine)}
      {safe('centre', CentreLine)}
      {safe('crosshair', Crosshair)}
      {safe('mark', HitMarker)}
      {world.local.peers > 1 || Object.keys(world.players ?? {}).length > 1 ? safe('players', PlayerList) : <NONE />}
    </UiEntity>
  )
}

// ---------------------------------------------------------------------------
// results: one card in the lower third, so the fallen (or towering) hydra keeps the middle of the screen
// ---------------------------------------------------------------------------
/**
 * Card heights: 18 + 66 title + 14 + 34 cause + 30 tip + (38 seal cycle: a defeat with many heads only) + 8 + 80
 * stats + (30 co-op line, two or more fighters only) + 14 + 72 button = 336 (+38) (+30) inside 366 (+38) (+30): at
 * most 434 of 1080, bottom edge 52 px above the screen's. Stats: 6 x 184 = 1104 of 1140.
 * Phase 31b: the only defeat is the wipe. A defeat with GROWN_AT or more heads at its peak teaches sealing (fewer
 * heads = fewer attacks), any other one teaches dodging and the heal.
 */
const CARD = { w: 1180, h: 366, bottom: 52, cycle: 38, coop: 30 }
const GROWN_AT = 9
const Stat = (p: { label: string; value: string; color: Color4; dim: Color4 }) => (
  <UiEntity uiTransform={{ width: 184, height: 80, flexDirection: 'column', alignItems: 'center' }}>
    <Txt v={p.value} size={38} font="serif" color={p.color} w={180} h={50} />
    <Txt v={p.label} size={15} color={p.dim} w={184} h={24} />
  </UiEntity>
)

const ResultScreen = () => {
  const s = world.session
  const age = clock() - ui.phaseAt
  const shown = resultVisible()
  const win = s?.phase === 'VICTORY'
  // the world has the screen until the delay is over (victory: the whole finale, HYDRA.finaleSeconds). Co-op: the
  // one small PERFECT SEAL! banner at the top may show during the finale; nothing else does.
  if (!shown) return win ? <Banner top={120} /> : <NONE />
  const fade = clamp01((age - resultDelay()) / RESULT_FADE)
  const team = joinedCount() >= 2
  // the most living heads this battle ever had (host's count; this client's own count as the fallback)
  const peak = Math.max(s?.peakHeads ?? 0, ui.peak)
  const grown = !win && peak >= GROWN_AT
  const title = win ? 'THE CURSE IS BROKEN' : 'THE HYDRA STRUCK YOU DOWN'
  const cause = win
    ? `${team ? 'TOGETHER YOU' : 'YOU'} SEALED THE CURSED HEART. THE HYDRA WILL NOT RISE AGAIN.`
    : grown
    ? `IT GREW TO ${peak} HEADS, AND EVERY HEAD ATTACKS.`
    : team
    ? 'NO FIGHTER WAS LEFT STANDING.'
    : 'YOUR HEALTH RAN OUT.'
  const tip = win
    ? 'FIGHT AGAIN FOR A FASTER TIME, OR BRING ALLIES.'
    : grown
    ? 'KEEP IT SMALL: CUT A NEW HEAD, THEN STRIKE ITS STUMP WITH THE ELEMENT THAT SEALS IT.'
    : 'STEP OUT OF THE MARKS AND JUMP THE SHOCKWAVE.  EVERY NEW ESSENCE YOU ABSORB HEALS YOU.'
  let sealed = 0
  let severed = 0
  const heads = world.heads ?? {}
  for (const k in heads) {
    const h = heads[k]
    if (!h) continue
    if (h.state === 'SEALED') sealed++
    if (h.state === 'SEALED' || h.state === 'SPLIT' || isPendingStump(h)) severed++
  }
  const accent = win ? GOLD_HI : BLOOD
  const val = al(BONE, fade)
  const dim = al(BONE, 0.75 * fade)
  const coop = team ? `TEAMWORK  x${ui.teamwork}          ALLIES SAVED  x${ui.saves}${win && ui.perfect ? '          PERFECT SEAL' : ''}` : ''
  const H = CARD.h + (grown ? CARD.cycle : 0) + (team ? CARD.coop : 0)
  const milestone = peak >= (RULES.milestones?.[0] ?? 12)
  return (
    <UiEntity uiTransform={{ positionType: 'absolute', position: { top: 0, left: 0 }, width: '100%', height: '100%', flexDirection: 'column', alignItems: 'center', justifyContent: 'flex-end', padding: { bottom: CARD.bottom } }}>
      <UiEntity
        uiTransform={{ width: CARD.w, height: H, flexDirection: 'column', alignItems: 'center', justifyContent: 'flex-start', padding: { top: 18 } }}
        uiBackground={{ color: al(PANEL, 1.16 * fade) }}
      >
        {frame(CARD.w, H, al(GOLD, 0.5 * fade), al(win ? GOLD_HI : GOLD, fade), 22, 3)}
        <Txt v={title} size={48} font="serif" color={al(accent, fade)} w={CARD.w - 60} h={66} />
        <Divider w={560} h={14} color={al(GOLD, fade)} />
        <Txt v={cause} size={23} color={val} w={CARD.w - 60} h={34} />
        <Txt v={tip} size={17} color={al(GOLD_HI, 0.9 * fade)} w={CARD.w - 40} h={30} />
        {grown ? (
          <UiEntity uiTransform={{ width: 1000, height: CARD.cycle, alignItems: 'center' }}>
            <SealCycle alpha={fade} />
          </UiEntity>
        ) : (
          <NONE />
        )}
        <UiEntity uiTransform={{ width: 1140, height: 80, margin: { top: 8 }, flexDirection: 'row', justifyContent: 'center' }}>
          <Stat label={win ? 'CLEAR TIME' : 'TIME'} value={fmtTime(s?.endTime ?? 0)} color={win ? al(GOLD_HI, fade) : val} dim={dim} />
          <Stat label="HEADS SEVERED" value={`${severed}`} color={val} dim={dim} />
          <Stat label="STUMPS SEALED" value={`${sealed}`} color={val} dim={dim} />
          <Stat label="PEAK HEAD COUNT" value={`${peak}`} color={milestone ? al(GOLD_HI, fade) : val} dim={dim} />
          <Stat label="ATTACKS BROKEN" value={`${ui.broken}`} color={val} dim={dim} />
          <Stat label="PROJECTILES CUT" value={`${ui.cuts}`} color={val} dim={dim} />
        </UiEntity>
        {team ? <Txt v={coop} size={16} color={al(GOLD_HI, 0.9 * fade)} w={CARD.w - 60} h={CARD.coop} /> : <NONE />}
        <BigButton label="FIGHT AGAIN   [E]" top={14} alpha={Math.max(0.05, fade)} />
      </UiEntity>
    </UiEntity>
  )
}

// ---------------------------------------------------------------------------
// root
// ---------------------------------------------------------------------------
const Root = () => {
  const screen = ui.screen
  return (
    <UiEntity uiTransform={{ width: '100%', height: '100%' }}>
      {screen === 'start' || screen === 'join' ? safe('title', StartScreen) : screen === 'hud' ? safe('hud', Hud) : safe('result', ResultScreen)}
      {DEBUG ? <DebugLine /> : <NONE />}
    </UiEntity>
  )
}

export function initUi() {
  initTutorial()
  onLocalHurt((_amount, source) => {
    ui.hurtAt = clock()
    if (source === 'stomp') ui.stompHurtAt = clock()
  })
  onEvent('sessionStart', () => {
    ui.requestedAt = -100
    ui.pending = ''
  })
  onEvent('stumpResisted', (e) => {
    if (e.by === '' || e.by !== world.local.id) return
    if (e.reason === 'wrong' || e.reason === 'none') {
      // wrong element or the plain blade, by me: name the ONE element that seals this stump, in its colour
      ui.needEl = e.need
      ui.needAt = clock()
      return
    }
    // refused for another reason: say which, every time (a silent refusal reads as a missed hit)
    ui.noteText = e.reason === 'forced' ? 'THIS HEAD ALWAYS GROWS BACK' : e.reason === 'late' ? 'TOO LATE  -  IT IS SPLITTING' : 'TOO EARLY  -  STRIKE AGAIN'
    ui.noteColor = e.reason === 'late' ? BLOOD : AMBER
    ui.noteAt = clock()
  })
  onEvent('stumpSealed', (e) => {
    if (e.by === world.local.id) {
      ui.needAt = -100
      ui.noteAt = -100
    }
    // co-op: one player cut it, another sealed it
    const h = world.heads?.[e.headId]
    if (joinedCount() >= 2 && h && h.severedBy !== '' && e.by !== '' && h.severedBy !== e.by) {
      ui.teamwork++
      banner('TEAMWORK!')
    }
  })
  onEvent('attackInterrupted', (e) => {
    // the team's count for the result card; the small word under the crosshair only for my own
    // Phase 30: only a HEAD's attack on a player can be "broken"; a guard record or a body attack (headId 0) never counts
    if (e.headId === 0 || e.kind === 'guard' || e.kind === 'stomp' || e.kind === 'tailSweep') return
    ui.broken++
    if (e.by !== '' && e.by === world.local.id) ui.brokeAt = clock()
    // co-op: the attack that was broken was aimed at somebody else
    const target = world.attacks?.[e.attackId]?.targetId ?? ''
    if (joinedCount() >= 2 && e.by !== '' && target !== '' && target !== e.by) {
      ui.saves++
      banner('ALLY SAVED!')
    }
  })
  onEvent('projectileCut', (e) => {
    ui.cuts++
    if (joinedCount() >= 2 && e.by !== '' && e.targetId !== '' && e.targetId !== e.by) {
      ui.saves++
      banner('ALLY SAVED!')
    }
  })
  onEvent('essenceAbsorbed', (e) => {
    // the only heal in the game: the first absorb of an element. +N HP at the bar, the bar flashes.
    if (e.by === '' || e.by !== world.local.id) return
    // whatever my blade was refused for a moment ago no longer applies
    ui.needAt = -100
    ui.noteAt = -100
    if (!((e.heal ?? 0) > 0)) return
    ui.healAmount = e.heal
    ui.healAt = clock()
  })
  onEvent('victory', (e) => {
    // co-op: the three heart seals were set by more than one player
    const seen: Record<string, boolean> = {}
    let n = 0
    for (const id of e.hitters ?? []) {
      if (!id || seen[id]) continue
      seen[id] = true
      n++
    }
    if (joinedCount() >= 2 && n >= 2) {
      ui.perfect = true
      banner('PERFECT SEAL!')
    }
  })
  engine.addSystem(uiSystem, 900, 'hydra-ui')
  ReactEcsRenderer.setUiRenderer(Root, { virtualWidth: 1920, virtualHeight: 1080 })
}
