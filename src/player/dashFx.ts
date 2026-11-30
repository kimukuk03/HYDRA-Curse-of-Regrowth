// HYDRA - Phase 34 / 36 (Agent O): what a DASH looks and sounds like. dash.ts moves me, this file only draws.
// The verified sprite recipe only (vfxTuning.ts: PBR alpha-blend planes, emissive <= 0.85): no cubes, no spheres, no
// ground ring / disc, nothing that lives longer than 0.8 s, nothing within DASH_FX.camClear of my camera. Everything is
// pooled and created once in initDashFx(); every entry point is wrapped in try/catch. The same number of pieces for
// every element (the dash itself is identical: this is colour and character only).
// THREE kinds of pieces:
//   lines    streaks lying along the dash (seen from the SIDE), needles, arcs, the frost's rime trace
//   uprights tall thin camera-facing slivers / flames left at PAST body positions: these are what a camera BEHIND me
//            sees on a forward dash (the lines are edge-on then)
//   sprites  camera-facing puffs, embers, glints, sparks
// PER ELEMENT (Phase 36):
//   none   WIND: 6 wide pale streaks, 3 afterimage slivers (0.22 s), dust puffs along the path; end = a skid of dust
//   fire   hot orange streaks at body height, 6 flames shed at foot-to-knee height (0.35-0.45 s), embers; end = a
//          small burst of embers that rises + one last flame
//   frost  long pale streaks, needles scattering sideways, low mist, glints, two thin rime traces on the floor
//          (0.7 s, pale, a line not a disc), slivers; end = glints flying apart + mist
//   storm  short arcs re-rolled round the body for 0.2 s, three forked arcs left along the path (0.15 s flash),
//          violet afterglow slivers; end = a star and three arcs snapping outwards
//   sound  hydra/tail_whoosh + a very quiet element layer (existing files), positional for somebody else
// A remote player's dash (cosmetic 'dash' { el, x, z }) is the same, smaller, drawn at their avatar.
// DASH_FX.on = false: nothing is created, drawn or played. DASH_FX.rich = false: the plain Phase 34 amount (streaks,
// a few motes, dust) without uprights, traces, body arcs and the end beat.
import { engine, Entity, Transform, PlayerIdentityData } from '@dcl/sdk/ecs'
import { Vector3, Quaternion, Color3, HIDE, clock, playerPos, camPos, sfx } from '../shared/kit'
import { world } from '../shared/state'
import type { BladeElement } from '../shared/types'
import { DASH, dash, onDashStart } from './dash'
import { VFX, TexName, makeStreak, makeBillboard, paint, essenceColor, whitened } from './vfxTuning'

export const DASH_FX = {
  /** MASTER SWITCH of everything in this file (look + sound). */
  on: true,
  /** Phase 36 personality per element (uprights, traces, body arcs, end beat). false = streaks + motes + dust only. */
  rich: true,
  /** Streaks per dash (plain blade / element), base length (m), thickness (m; the plane is 3x as wide), life (s). */
  windStreaks: 6,
  streaks: 5,
  length: 1.7,
  width: 0.075,
  seconds: 0.3,
  /** Height above the feet (m) and sideways offset (m, + = right of the dash) of streak 0, 1, 2 ... */
  heights: [0.5, 0.95, 1.25, 0.42, 0.75, 1.05],
  sides: [-0.5, 0.46, -0.3, 0.56, -0.62, 0.3],
  /** Alpha of the pale wind lines (plain blade) and of the element lines. */
  windAlpha: 0.6,
  elementAlpha: 0.85,
  /** Afterimage slivers left at past body positions: count, width / height (m), life (s), alpha (plain / element). */
  slivers: 3,
  sliverWide: 0.5,
  sliverHigh: 1.5,
  sliverSeconds: 0.22,
  sliverAlpha: 0.32,
  sliverElAlpha: 0.42,
  /** Fire: flames shed along the path: count, width / height (m), life (s). */
  flames: 6,
  flameWide: 0.36,
  flameHigh: 0.62,
  flameSeconds: 0.38,
  /** Element pieces left along the path (dust / embers / glints + needles / forked arcs): steps per dash, diameter (m), life (s). */
  motes: 5,
  moteSize: 0.17,
  moteSeconds: 0.5,
  /** Frost: rime trace on the floor: length / thickness (m), life (s, < 0.8), alpha. */
  rimeLength: 1.5,
  rimeWidth: 0.1,
  rimeSeconds: 0.7,
  rimeAlpha: 0.4,
  /** Storm: arcs round the body (one every bodyArcEvery s for bodyArcSeconds), arcs left on the path: length (m), life (s). */
  bodyArcSeconds: 0.2,
  bodyArcEvery: 0.025,
  arcLength: 1.2,
  arcSeconds: 0.15,
  /** End beat (when the dash stops): pieces thrown, their diameter (m) and life (s). false = no end beat. */
  endBeat: true,
  endPieces: 6,
  endSize: 0.17,
  endSeconds: 0.5,
  /** Dust puffs at the start: count, end diameter (m), life (s), alpha. */
  dust: 3,
  dustSize: 0.7,
  dustSeconds: 0.4,
  dustAlpha: 0.38,
  /**
   * Phase 36b: pieces are painted once at init, per fixed role. roleMax = most pieces one role may have (more are
   * recycled); warmSeconds = how long they sit under the floor at a tiny scale after init so the Explorer loads their
   * material before the first dash; keepWarm true = hidden pieces ALWAYS stay there instead of scale 0 (costs draw
   * calls; only if a grey slab still shows on a first use).
   */
  roleMax: 6,
  warmSeconds: 4,
  keepWarm: false,
  /** A piece whose centre is closer than this to my camera is not drawn (m). */
  camClear: 1.15,
  /** Size factor of somebody else's dash. */
  remoteScale: 0.75,
  /** Assumed length of a dash (m): only used to guess a remote avatar's position when its entity is not found. */
  travel: 4.5,
  sound: 'hydra/tail_whoosh',
  volume: 0.35,
  pitch: 1.9,
  remoteVolume: 0.3,
  /** Very quiet element layer under the whoosh (existing clips; volume 0 = none). Remote = x remoteTint. */
  tint: {
    none: { name: '', volume: 0, pitch: 1 },
    fire: { name: 'hydra/fire_bomb', volume: 0.12, pitch: 1.8 },
    ice: { name: 'hydra/ice_shard', volume: 0.14, pitch: 1.6 },
    lightning: { name: 'hydra/bolt_charge', volume: 0.12, pitch: 1.9 }
  } as Record<BladeElement, { name: string; volume: number; pitch: number }>,
  remoteTint: 0.7
}

type Piece = {
  e: Entity; born: number; life: number
  x: number; y: number; z: number; vx: number; vy: number; vz: number
  /**
   * line (kind 0): a = thickness, b = length. sprite: a = diameter / width, b = height.
   * kind 1 = puff (grows, then goes), 2 = mote (winks out), 3 = sliver (thins), 4 = flame (sinks and thins).
   */
  a: number; b: number; kind: number; on: boolean
}
/** `c` = how many of each scheduled thing this dash has made: 0 streaks, 1 uprights, 2 path pieces, 3 body arcs. */
type Run = { on: boolean; who: string; el: BladeElement; dx: number; dz: number; start: number; k: number; c: number[]; x0: number; y0: number; z0: number }

// Phase 36b: NEVER a material write on use (the Explorer draws a plane as a solid grey-blue slab for a frame or two
// after its material is set). Every piece belongs to ONE fixed role = (kind, texture, colour, alpha), is painted once
// in initDashFx() and is only moved / scaled afterwards. The roles and how many pieces each needs are found by
// REHEARSING one dash of every element at init (`recording`), so the pools can never drift from the code that uses
// them. After init every piece sits `warmSeconds` under the floor at a tiny scale so texture + material are loaded
// before its first use. A role with no free piece: my own dash recycles the oldest, a remote dash skips the piece.
type Pool = { list: Piece[]; next: number }
type Need = { type: number; tex: TexName; c: Color3; alpha: number; n: number }
const pools: Record<string, Pool> = {}
const need: Record<string, Need> = {}
let recording: Record<string, number> | undefined
let remoteNow = false
let warming = false
let warmUntil = 0
const TINY = 0.002
const PARK = Vector3.create(24, -1.5, 24)
/** Piece types: 0 = line (streak), 1 = free billboard, 2 = upright billboard. */
const sprites = 1
const uprights = 2
const lines: Piece[] = []
const flats: Piece[] = []
const runs: Run[] = []
let ready = false

function take(type: number, tex: TexName, c: Color3, alpha: number): Piece | undefined {
  const k = `${type}|${tex}|${Math.round(c.r * 100)}|${Math.round(c.g * 100)}|${Math.round(c.b * 100)}|${Math.round(alpha * 100)}`
  if (recording) {
    recording[k] = (recording[k] ?? 0) + 1
    if (!need[k]) need[k] = { type, tex, c, alpha, n: 0 }
    return undefined
  }
  const pool = pools[k]
  if (!pool) return undefined
  const len = pool.list.length
  for (let i = 0; i < len; i++) {
    const j = (pool.next + i) % len
    if (pool.list[j].on) continue
    pool.next = (j + 1) % len
    return pool.list[j]
  }
  if (remoteNow) return undefined
  const p = pool.list[pool.next]
  pool.next = (pool.next + 1) % len
  return p
}
const DUST = Color3.create(0.5, 0.46, 0.4)
const WIND = Color3.create(0.85, 0.9, 1)
const EMBER = Color3.create(1, 0.55, 0.1)
const HOT = Color3.create(1, 0.62, 0.14)

function piece(e: Entity): Piece {
  return { e, born: 0, life: 1, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, a: 0, b: 0, kind: 0, on: false }
}

export function initDashFx() {
  if (!DASH_FX.on || !VFX.textured) return
  try {
    // rehearse one dash per element: which roles exist and how many pieces of each one dash throws
    const p0 = { x: 0, y: 0, z: 0 }
    const dur = Math.max(0.08, DASH.seconds)
    for (const el of ['none', 'fire', 'ice', 'lightning'] as BladeElement[]) {
      recording = {}
      const r: Run = { on: true, who: '', el, dx: 0, dz: 1, start: 0, k: 1, c: [0, 0, 0, 0], x0: 0, y0: 0, z0: 0 }
      dustAt(r, p0)
      for (let t = 0; t <= dur + 0.001; t += 0.005) emit(r, t, p0)
      if (DASH_FX.rich && DASH_FX.endBeat) endBeat(r, p0, el === 'none' ? WIND : essenceColor(el))
      for (const k in recording) need[k].n = Math.max(need[k].n, Math.min(recording[k], DASH_FX.roleMax))
    }
    recording = undefined
    for (const k in need) {
      const nd = need[k]
      const list: Piece[] = []
      for (let i = 0; i < nd.n; i++) {
        const p = piece(nd.type === 0 ? makeStreak(3) : makeBillboard(nd.type === 2))
        // painted ONCE, here; parked under the floor at a tiny scale so the Explorer loads it before its first use
        paint(p.e, nd.tex, nd.c, nd.alpha)
        const t = Transform.getMutable(p.e)
        t.position = PARK
        t.scale = Vector3.create(TINY, TINY, TINY)
        list.push(p)
        if (nd.type === 0) lines.push(p)
        else flats.push(p)
      }
      pools[k] = { list, next: 0 }
    }
    warming = true
    warmUntil = clock() + DASH_FX.warmSeconds
    for (let i = 0; i < 3; i++) runs.push({ on: false, who: '', el: 'none', dx: 0, dz: 1, start: 0, k: 1, c: [0, 0, 0, 0], x0: 0, y0: 0, z0: 0 })
    ready = true
    // my own dash: dash.ts tells me when it starts
    onDashStart((d) => begin('', d.el, d.dx, d.dz, 1))
  } catch (err) {
    ready = false
    console.error('[hydra] dashFx init failed', err)
  }
}

/** Feet of the avatar that dashes: me, or that player's avatar entity (their record + a guess when it is not found). */
function feet(r: Run, t: number): { x: number; y: number; z: number } {
  if (r.who === '') return playerPos()
  for (const [ent, id] of engine.getEntitiesWith(PlayerIdentityData)) {
    if (id.address.toLowerCase() !== r.who) continue
    const tr = Transform.getOrNull(ent)
    if (tr) return tr.position
  }
  const u = Math.min(1, t / Math.max(0.05, DASH.seconds)) * DASH_FX.travel
  return { x: r.x0 + r.dx * u, y: r.y0, z: r.z0 + r.dz * u }
}

function begin(who: string, el: BladeElement, dx: number, dz: number, k: number) {
  if (!ready) return
  try {
    const l = Math.hypot(dx, dz)
    if (!(l > 0.2)) return
    const r = runs.find((x) => !x.on) ?? runs[0]
    r.on = true
    r.who = who
    r.el = el
    r.dx = dx / l
    r.dz = dz / l
    r.start = clock()
    r.k = k
    r.c = [0, 0, 0, 0]
    const rec = who === '' ? undefined : world.players[who]
    const p0 = who === '' ? playerPos() : rec?.pos ?? playerPos()
    r.x0 = p0.x
    r.y0 = p0.y
    r.z0 = p0.z
    const p = feet(r, 0)
    const at = who === '' ? undefined : { x: p.x, y: p.y + 1, z: p.z }
    sfx(DASH_FX.sound, at, who === '' ? DASH_FX.volume : DASH_FX.remoteVolume, DASH_FX.pitch)
    const tint = DASH_FX.tint[el]
    if (tint && tint.name !== '' && tint.volume > 0) sfx(tint.name, at, tint.volume * (who === '' ? 1 : DASH_FX.remoteTint), tint.pitch)
    remoteNow = who !== ''
    dustAt(r, p)
  } catch (err) {
    console.error('[hydra] dashFx start failed', err)
  }
}

/** Dust kicked back from the foot that pushes off. */
function dustAt(r: Run, p: { x: number; y: number; z: number }) {
  for (let i = 0; i < DASH_FX.dust; i++) {
    const s = i - (DASH_FX.dust - 1) / 2
    spr(sprites, 'smoke', DUST, DASH_FX.dustAlpha, p.x - r.dx * (0.15 + 0.2 * i) - r.dz * s * 0.3, p.y + 0.18 + 0.06 * i, p.z - r.dz * (0.15 + 0.2 * i) + r.dx * s * 0.3, 0, 0.5, 0, DASH_FX.dustSize * r.k * (0.8 + 0.2 * i), 0, DASH_FX.dustSeconds, 1)
  }
}

/** A remote player's dash, from their cosmetic message `{ el, x, z }`. */
export function remoteDash(from: string, data: any) {
  if (!ready || !DASH.enabled) return
  try {
    const el = data?.el
    const e: BladeElement = el === 'fire' || el === 'ice' || el === 'lightning' ? el : 'none'
    const x = typeof data?.x === 'number' ? data.x : 0
    const z = typeof data?.z === 'number' ? data.z : 0
    const id = (from ?? '').toLowerCase()
    if (id === '' || id === world.local.id) return
    begin(id, e, x, z, DASH_FX.remoteScale)
  } catch (err) {
    // cosmetic only
  }
}

/** A camera-facing piece from `pool` (sprites = free billboards, uprights = billboards that stay vertical). */
function spr(pool: number, tex: TexName, c: Color3, alpha: number, x: number, y: number, z: number, vx: number, vy: number, vz: number, a: number, b: number, life: number, kind: number) {
  const p = take(pool, tex, c, alpha)
  if (!p) return
  p.born = clock()
  p.life = life
  p.x = x
  p.y = y
  p.z = z
  p.vx = vx
  p.vy = vy
  p.vz = vz
  p.a = a
  p.b = b
  p.kind = kind
  p.on = true
}

/** A line along the unit direction (dx, dy, dz) with its centre at (x, y, z), drifting with `speed` along (sx, sy, sz). */
function line(tex: TexName, c: Color3, alpha: number, x: number, y: number, z: number, dx: number, dy: number, dz: number, w: number, len: number, life: number, vx = 0, vy = 0, vz = 0) {
  const p = take(0, tex, c, alpha)
  if (!p) return
  p.born = clock()
  p.life = life
  p.x = x
  p.y = y
  p.z = z
  p.vx = vx
  p.vy = vy
  p.vz = vz
  p.a = w
  p.b = len
  p.kind = 0
  p.on = true
  const l = Math.hypot(dx, dy, dz) || 1
  const f = Vector3.create(dx / l, dy / l, dz / l)
  const t = Transform.getMutable(p.e)
  t.rotation = Math.abs(f.y) > 0.985 ? Quaternion.lookRotation(f, Vector3.Forward()) : Quaternion.lookRotation(f)
  t.position = Vector3.create(x, y, z)
  t.scale = Vector3.create(w, w, len)
}

const rnd = (a: number, b: number) => a + Math.random() * (b - a)

/** The beat when the dash stops: short, small, rising or flying apart; gone in ~0.5 s. */
function endBeat(r: Run, p: { x: number; y: number; z: number }, c: Color3) {
  const k = r.k
  const n = DASH_FX.endPieces
  const F = DASH_FX
  if (r.el === 'none') {
    // the skid: dust thrown forwards from the feet, and one last pale sliver
    for (let i = 0; i < 3; i++) spr(sprites, 'smoke', DUST, F.dustAlpha, p.x + r.dx * (0.2 + 0.15 * i) + r.dz * (i - 1) * 0.3, p.y + 0.2, p.z + r.dz * (0.2 + 0.15 * i) - r.dx * (i - 1) * 0.3, r.dx * 0.8, 0.4, r.dz * 0.8, F.dustSize * 0.8 * k, 0, 0.35, 1)
    spr(uprights, 'streak', WIND, F.sliverAlpha, p.x - r.dx * 0.35, p.y + 0.85 * k, p.z - r.dz * 0.35, 0, 0, 0, F.sliverWide * k, F.sliverHigh * k, 0.18, 3)
    return
  }
  if (r.el === 'fire') {
    // a small burst of embers that rises, and one last flame at the feet
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 + rnd(0, 0.8)
      spr(sprites, i % 2 === 0 ? 'glow' : 'spark', EMBER, 1, p.x, p.y + 0.4 * k, p.z, Math.cos(a) * 1.1, rnd(1.6, 2.6), Math.sin(a) * 1.1, F.endSize * k * rnd(0.8, 1.3), 0, F.endSeconds, 2)
    }
    spr(uprights, 'flame', c, 0.9, p.x, p.y + 0.42 * k, p.z, 0, 0, 0, 0.46 * k, 0.85 * k, 0.3, 4)
    return
  }
  if (r.el === 'ice') {
    // glints fly apart, a low breath of mist
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 + rnd(0, 0.8)
      spr(sprites, 'spark', whitened(c, 0.4), 1, p.x, p.y + rnd(0.4, 1.0) * k, p.z, Math.cos(a) * 1.8, rnd(0.2, 0.9), Math.sin(a) * 1.8, F.endSize * 1.4 * k, 0, F.endSeconds * 0.8, 2)
    }
    spr(sprites, 'smoke', whitened(c, 0.5), 0.3, p.x, p.y + 0.3, p.z, 0, 0.15, 0, 0.9 * k, 0, 0.45, 1)
    return
  }
  // storm: a star and three arcs snapping outwards
  spr(sprites, 'spark', whitened(c, 0.5), 1, p.x, p.y + 0.9 * k, p.z, 0, 0, 0, 0.55 * k, 0, 0.15, 2)
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2 + rnd(0, 1.5)
    const dx = Math.cos(a)
    const dz = Math.sin(a)
    const dy = rnd(-0.2, 0.6)
    const L = 0.9 * k
    line('arc', whitened(c, 0.4), 1, p.x + dx * L * 0.5, p.y + 0.9 * k + dy * L * 0.5, p.z + dz * L * 0.5, dx, dy, dz, 0.1 * k, L, 0.13)
  }
}

function stepRun(r: Run, now: number) {
  const t = now - r.start
  const dur = Math.max(0.08, DASH.seconds)
  const p = feet(r, t)
  remoteNow = r.who !== ''
  emit(r, t, p)
  // the end: my own dash ends when dash.ts says so, somebody else's after the dash time
  const done = r.who === '' ? (t > 0.06 && !dash.active) || t >= dur + 0.5 : t >= dur
  if (done) {
    r.on = false
    if (DASH_FX.rich && DASH_FX.endBeat) endBeat(r, p, r.el === 'none' ? WIND : essenceColor(r.el))
  }
}

/** Everything a dash throws at time `t` (s since its start) while the avatar's feet are at `p`. Also rehearsed at init. */
function emit(r: Run, t: number, p: { x: number; y: number; z: number }) {
  const F = DASH_FX
  const dur = Math.max(0.08, DASH.seconds)
  const k = r.k
  const el = r.el
  const c = el === 'none' ? WIND : essenceColor(el)
  // right of the dash
  const px = r.dz
  const pz = -r.dx
  // 1. streaks along the dash, one every dur / n, at the place the avatar is passing (a past position a moment later)
  const n = el === 'none' ? F.windStreaks : F.streaks
  while (r.c[0] < n && t >= (r.c[0] * dur) / n) {
    const i = r.c[0]++
    const side = (F.sides[i % F.sides.length] ?? 0.4) * k
    const h = (F.heights[i % F.heights.length] ?? 0.8) * k
    const x = p.x - r.dx * 0.25 * k + px * side
    const z = p.z - r.dz * 0.25 * k + pz * side
    const y = p.y + h
    if (el === 'none') line('streak', WIND, F.windAlpha, x, y, z, r.dx, 0, r.dz, F.width * k, F.length * k, F.seconds)
    else if (el === 'fire') line('streak', i % 2 === 0 ? c : HOT, F.elementAlpha, x, y, z, r.dx, 0, r.dz, F.width * 1.1 * k, F.length * 0.85 * k, F.seconds)
    else if (el === 'ice') line('streak', i % 2 === 0 ? c : whitened(c, 0.5), F.elementAlpha, x, y, z, r.dx, 0, r.dz, F.width * 0.7 * k, F.length * 1.15 * k, F.seconds * 1.05)
    else line('streak', whitened(c, 0.25), 0.6, x, y, z, r.dx, 0, r.dz, F.width * 0.7 * k, F.length * 0.9 * k, F.seconds * 0.7)
  }
  if (F.rich) {
    // 2. upright pieces at past body positions: what a camera BEHIND me sees
    const m = el === 'fire' ? F.flames : F.slivers
    while (r.c[1] < m && t >= ((r.c[1] + 0.3) * dur) / m) {
      const i = r.c[1]++
      if (el === 'fire') {
        const s = (i % 2 === 0 ? 1 : -1) * 0.2 * k
        spr(uprights, 'flame', i % 3 === 0 ? HOT : c, 0.9, p.x + px * s, p.y + F.flameHigh * 0.5 * k + 0.04, p.z + pz * s, 0, 0, 0, F.flameWide * k, F.flameHigh * k * (0.85 + 0.1 * (i % 3)), F.flameSeconds + 0.04 * (i % 3), 4)
      } else spr(uprights, 'streak', el === 'none' ? WIND : whitened(c, 0.2), el === 'none' ? F.sliverAlpha : F.sliverElAlpha, p.x, p.y + 0.85 * k, p.z, 0, 0, 0, F.sliverWide * k, F.sliverHigh * k, el === 'none' ? F.sliverSeconds : F.sliverSeconds + 0.04, 3)
    }
    // 4. storm: short arcs re-rolled round the body
    if (el === 'lightning') {
      while (t < F.bodyArcSeconds && t >= r.c[3] * F.bodyArcEvery) {
        r.c[3]++
        const a = rnd(0, Math.PI * 2)
        const dy = rnd(-0.7, 0.7)
        const L = rnd(0.55, 0.9) * k
        line('arc', whitened(c, 0.4), 1, p.x + Math.cos(a) * 0.3 * k, p.y + rnd(0.5, 1.3) * k, p.z + Math.sin(a) * 0.3 * k, -Math.sin(a), dy, Math.cos(a), 0.1 * k, L, 0.06)
      }
    }
  }
  // 3. element pieces left along the path
  const q = F.motes
  while (r.c[2] < q && t >= ((r.c[2] + 0.5) * dur) / q) {
    const i = r.c[2]++
    const s = i % 2 === 0 ? 1 : -1
    const x = p.x + px * s * 0.26 * k
    const z = p.z + pz * s * 0.26 * k
    if (el === 'none') spr(sprites, 'smoke', DUST, F.dustAlpha, x, p.y + 0.2, z, 0, 0.4, 0, 0.5 * k, 0, 0.35, 1)
    else if (el === 'fire') spr(sprites, i % 2 === 0 ? 'glow' : 'spark', EMBER, 1, x, p.y + 0.15 + 0.1 * (i % 3), z, px * s * 0.4, 1.0, pz * s * 0.4, F.moteSize * k, 0, F.moteSeconds, 2)
    else if (el === 'ice') {
      // a glint, a needle thrown sideways, low mist, and (twice) a thin rime trace on the floor
      spr(sprites, 'spark', whitened(c, 0.4), 1, x, p.y + 0.5 + 0.25 * (i % 3), z, px * s * 0.6, -0.2, pz * s * 0.6, F.moteSize * 1.5 * k, 0, F.moteSeconds * 0.8, 2)
      if (F.rich) {
        const nx = px * s + r.dx * 0.4
        const nz = pz * s + r.dz * 0.4
        const nl = Math.hypot(nx, 0.15, nz) || 1
        line('streak', whitened(c, 0.3), 0.9, x, p.y + 0.4 + 0.2 * (i % 3), z, nx, 0.15, nz, 0.045 * k, 0.5 * k, 0.3, (nx / nl) * 2.6, 0.4, (nz / nl) * 2.6)
        if (i % 2 === 0) spr(sprites, 'smoke', whitened(c, 0.5), 0.3, p.x, p.y + 0.28, p.z, 0, 0.1, 0, 0.75 * k, 0, 0.45, 1)
        else line('streak', whitened(c, 0.55), F.rimeAlpha, p.x - r.dx * 0.6 * k, p.y + 0.04, p.z - r.dz * 0.6 * k, r.dx, 0, r.dz, F.rimeWidth * k, F.rimeLength * k, Math.min(0.78, F.rimeSeconds))
      }
    } else if (i < 3) {
      // a forked arc left behind: two branches from one point, one flash
      const bx = p.x - r.dx * 0.3 * k
      const bz = p.z - r.dz * 0.3 * k
      const by = p.y + (0.6 + 0.25 * i) * k
      const L = F.arcLength * k
      for (let f = -1; f <= 1; f += 2) {
        const ax = -r.dx + px * f * 0.45
        const az = -r.dz + pz * f * 0.45
        const ay = f * 0.3
        const al = Math.hypot(ax, ay, az) || 1
        line('arc', whitened(c, 0.4), 1, bx + (ax / al) * L * 0.5, by + (ay / al) * L * 0.5, bz + (az / al) * L * 0.5, ax, ay, az, 0.11 * k, L, F.arcSeconds)
        if (!F.rich) break
      }
      spr(sprites, 'spark', whitened(c, 0.5), 1, bx, by, bz, 0, 0, 0, 0.32 * k, 0, F.arcSeconds, 2)
    }
  }
}

/** Pool sizes (debug / tests): roles, line pieces (3 entities each), sprite pieces (1 entity each). */
export const dashFxStats = () => ({ roles: Object.keys(pools).length, lines: lines.length, sprites: flats.length, entities: lines.length * 3 + flats.length })

function hide(p: Piece) {
  p.on = false
  const t = Transform.getMutable(p.e)
  if (warming || DASH_FX.keepWarm) {
    // still drawn (tiny, under the floor): its material stays loaded
    t.position = PARK
    t.scale = Vector3.create(TINY, TINY, TINY)
    return
  }
  t.position = HIDE
  t.scale = Vector3.Zero()
}

export function updateDashFx(dt: number) {
  if (!ready) return
  try {
    const now = clock()
    if (warming && now >= warmUntil) {
      // the warm-up is over: every piece that is not in use leaves the scene for good (unless keepWarm)
      warming = false
      for (const p of lines) if (!p.on) hide(p)
      for (const p of flats) if (!p.on) hide(p)
    }
    for (const r of runs) if (r.on) stepRun(r, now)
    remoteNow = false
    const cam = camPos()
    const clear2 = DASH_FX.camClear * DASH_FX.camClear
    for (const p of lines) {
      if (!p.on) continue
      const u = (now - p.born) / Math.max(0.01, p.life)
      if (u >= 1 || u < 0) {
        hide(p)
        continue
      }
      const t = Transform.getMutable(p.e)
      if (p.vx !== 0 || p.vy !== 0 || p.vz !== 0) {
        p.x += p.vx * dt
        p.y += p.vy * dt
        p.z += p.vz * dt
        t.position = Vector3.create(p.x, p.y, p.z)
      }
      const dx = p.x - cam.x
      const dy = p.y - cam.y
      const dz = p.z - cam.z
      // never a sprite in front of my lens
      if (dx * dx + dy * dy + dz * dz < clear2) {
        t.scale = Vector3.Zero()
        continue
      }
      const w = p.a * (1 - u)
      t.scale = Vector3.create(w, w, p.b * (1 - 0.25 * u))
    }
    {
      for (const p of flats) {
        if (!p.on) continue
        const u = (now - p.born) / Math.max(0.01, p.life)
        if (u >= 1 || u < 0) {
          hide(p)
          continue
        }
        p.x += p.vx * dt
        p.y += p.vy * dt
        p.z += p.vz * dt
        const t = Transform.getMutable(p.e)
        const dx = p.x - cam.x
        const dy = p.y - cam.y
        const dz = p.z - cam.z
        if (dx * dx + dy * dy + dz * dz < clear2) {
          t.scale = Vector3.Zero()
          continue
        }
        t.position = Vector3.create(p.x, p.y, p.z)
        if (p.kind === 3) t.scale = Vector3.create(p.a * (1 - u), p.b * (1 - 0.15 * u), 1) // sliver: thins out
        else if (p.kind === 4) t.scale = Vector3.create(p.a * (1 - 0.5 * u) * (Math.floor(now * 14 + p.x * 7) % 2 === 0 ? 1 : -1), p.b * (1 - u * u), 1) // flame: flickers, sinks
        else {
          // puff: swells and is gone; mote: winks out
          const s = p.kind === 1 ? p.a * (0.35 + 0.65 * u) * (1 - u * u * u) : p.a * (1 - u * u)
          t.scale = Vector3.create(s, s, 1)
        }
      }
    }
  } catch (err) {
    // cosmetic only: switch the file off rather than throw every frame
    ready = false
    console.error('[hydra] dashFx failed', err)
  }
}
