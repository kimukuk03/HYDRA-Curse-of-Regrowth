// HYDRA - engine helpers every module may use: player / camera, input, pooled fx, sound, local player damage.
// OWNER: main agent only. Sub-agents: import from here, do not edit. Need something else? Build it in your folder.
import {
  engine,
  Entity,
  Transform,
  MeshRenderer,
  Material,
  MaterialTransparencyMode,
  AudioSource,
  InputAction,
  PointerEventType,
  inputSystem
} from '@dcl/sdk/ecs'
import { Vector3, Quaternion, Color3, Color4 } from '@dcl/sdk/math'
import { movePlayerTo } from '~system/RestrictedActions'
import { ARENA, ELEMENT_COLOR, RULES } from './config'
import { world } from './state'
import type { BladeElement, V3 } from './types'

export { Vector3, Quaternion, Color3, Color4 }
export type { Entity }

export const v = Vector3.create
export const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x))
export const clamp01 = (x: number) => clamp(x, 0, 1)
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t
export const easeInOut = (t: number) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2)
export const easeOut = (t: number) => 1 - (1 - t) * (1 - t)
export const elementColor3 = (el: BladeElement): Color3 => {
  const c = ELEMENT_COLOR[el]
  return Color3.create(c.r, c.g, c.b)
}
export const HIDE = v(24, -60, 24)

// ---------------------------------------------------------------------------
// Wall clock (seconds since scene start). Use state.now() for shared timers, clock() for local-only ones.
// ---------------------------------------------------------------------------
let wall = 0
export const clock = () => wall

// ---------------------------------------------------------------------------
// Local player / camera
// ---------------------------------------------------------------------------
/** Feet position of my avatar (scene-relative). */
export function playerPos(): Vector3 {
  return Transform.getOrNull(engine.PlayerEntity)?.position ?? Vector3.create(ARENA.spawn.x, ARENA.spawn.y, ARENA.spawn.z)
}
export function playerChest(): Vector3 {
  const p = playerPos()
  return v(p.x, p.y + 1.1, p.z)
}
export function camPos(): Vector3 {
  return Transform.getOrNull(engine.CameraEntity)?.position ?? playerChest()
}
/** Camera forward (unit). This is the aim direction. */
export function camForward(): Vector3 {
  const t = Transform.getOrNull(engine.CameraEntity)
  return t ? Vector3.normalize(Vector3.rotate(Vector3.Forward(), t.rotation)) : Vector3.Forward()
}
/** ONE-OFF move (start, respawn). Never call every frame. */
export function teleport(pos: V3, lookAt?: V3) {
  void movePlayerTo({ newRelativePosition: pos, cameraTarget: lookAt })
}

// ---------------------------------------------------------------------------
// Input. The SDK has: left mouse (IA_POINTER), E, F, Space, keys 1-4. There is no Q / R / Shift / right mouse.
// ---------------------------------------------------------------------------
export type Key = 'LMB' | 'E' | 'F' | 'JUMP' | '1' | '2' | '3' | '4'
const KEYS: Record<Key, InputAction> = {
  LMB: InputAction.IA_POINTER,
  E: InputAction.IA_PRIMARY,
  F: InputAction.IA_SECONDARY,
  JUMP: InputAction.IA_JUMP,
  '1': InputAction.IA_ACTION_3,
  '2': InputAction.IA_ACTION_4,
  '3': InputAction.IA_ACTION_5,
  '4': InputAction.IA_ACTION_6
}
/** Test hook: 1 = went down this frame, 2 = held. Written by the headless harness / debug handle. */
export const debugKeys: Partial<Record<Key, number>> = {}
export function keyDown(k: Key): boolean {
  return debugKeys[k] === 1 || inputSystem.isTriggered(KEYS[k], PointerEventType.PET_DOWN)
}
export function keyHeld(k: Key): boolean {
  return (debugKeys[k] ?? 0) > 0 || inputSystem.isPressed(KEYS[k])
}

// ---------------------------------------------------------------------------
// Local player health. Attacks call hurtLocal(); src/player reacts to world.local.alive going false.
// ---------------------------------------------------------------------------
export const HIT_INVULN = 1.1
let invulnUntil = 0
const hurtListeners: ((amount: number, source: string, from?: V3) => void)[] = []
/** Subscribe to damage actually taken by my player (screen flash, sound, absorb interruption...). */
export function onLocalHurt(cb: (amount: number, source: string, from?: V3) => void) {
  hurtListeners.push(cb)
}
/**
 * Damage MY player. Returns true when it landed (false: invulnerable window, dead, not in the fight).
 * `source` = attack kind or a free label; `from` = where it came from (for knock-back / indicators).
 */
export function hurtLocal(amount: number, source: string, from?: V3): boolean {
  const l = world.local
  const ph = world.session.phase
  if (!l.joined || !l.alive || (ph !== 'FIGHT' && ph !== 'HEART')) return false
  if (wall < invulnUntil) return false
  invulnUntil = wall + HIT_INVULN
  l.hp = Math.max(0, l.hp - amount)
  if (l.hp <= 0) l.alive = false
  for (const cb of hurtListeners) cb(amount, source, from)
  return true
}
export function healLocal(amount: number) {
  const l = world.local
  if (l.alive) l.hp = Math.min(l.maxHp, l.hp + amount)
}
/** Full health, alive. Called on (re)start and respawn. */
export function reviveLocal() {
  const l = world.local
  l.maxHp = RULES.playerMaxHp
  l.hp = l.maxHp
  l.alive = true
  l.respawnAt = 0
  invulnUntil = wall + 1.5
}

// ---------------------------------------------------------------------------
// Pooled primitive effects: sparks, ground rings, flashes. Cheap; call from any hit. Colours are emissive.
// ---------------------------------------------------------------------------
type Spark = { e: Entity; vel: Vector3; life: number; max: number; size: number; grav: number }
type Ring = { e: Entity; life: number; max: number; r0: number; r1: number }
const sparks: Spark[] = []
const rings: Ring[] = []
const flashes: Ring[] = []
const SPARK_POOL = 90
let fxBuilt = false
let sparkNext = 0
let ringNext = 0
let flashNext = 0

function buildFx() {
  if (fxBuilt) return
  fxBuilt = true
  for (let i = 0; i < SPARK_POOL; i++) {
    const e = engine.addEntity()
    Transform.create(e, { position: HIDE, scale: Vector3.Zero() })
    MeshRenderer.setBox(e)
    sparks.push({ e, vel: Vector3.Zero(), life: 0, max: 1, size: 0.2, grav: 16 })
  }
  for (let i = 0; i < 10; i++) {
    const e = engine.addEntity()
    Transform.create(e, { position: HIDE, scale: Vector3.Zero() })
    MeshRenderer.setCylinder(e)
    rings.push({ e, life: 0, max: 1, r0: 0, r1: 1 })
    const f = engine.addEntity()
    Transform.create(f, { position: HIDE, scale: Vector3.Zero() })
    MeshRenderer.setSphere(f)
    flashes.push({ e: f, life: 0, max: 1, r0: 0, r1: 1 })
  }
}

/** Burst of small glowing cubes flying out of `pos`. `gravity` 16 = falls, 0 = floats, negative = rises. */
export function burst(pos: V3, color: Color3, count = 14, speed = 7, size = 0.22, gravity = 16) {
  buildFx()
  for (let i = 0; i < count; i++) {
    const s = sparks[sparkNext]
    sparkNext = (sparkNext + 1) % SPARK_POOL
    const a = Math.random() * Math.PI * 2
    const up = -0.2 + Math.random() * 1.2
    const sp = speed * (0.4 + Math.random() * 0.8)
    s.vel = v(Math.cos(a) * sp, up * sp, Math.sin(a) * sp)
    s.max = s.life = 0.45 + Math.random() * 0.5
    s.size = size * (0.6 + Math.random() * 0.8)
    s.grav = gravity
    Material.setPbrMaterial(s.e, { albedoColor: Color4.create(color.r, color.g, color.b, 1), emissiveColor: color, emissiveIntensity: 2, castShadows: false })
    const t = Transform.getMutable(s.e)
    t.position = Vector3.create(pos.x, pos.y, pos.z)
    t.scale = v(s.size, s.size, s.size)
  }
}
/** Flat ring on the ground growing to `radius`. */
export function ringFx(pos: V3, radius: number, color: Color3, seconds = 0.45) {
  buildFx()
  const r = rings[ringNext]
  ringNext = (ringNext + 1) % rings.length
  r.life = r.max = seconds
  r.r0 = 0.3
  r.r1 = radius
  Material.setPbrMaterial(r.e, { albedoColor: Color4.create(color.r, color.g, color.b, 0.45), emissiveColor: color, emissiveIntensity: 0.9, transparencyMode: MaterialTransparencyMode.MTM_ALPHA_BLEND, castShadows: false })
  Transform.getMutable(r.e).position = v(pos.x, pos.y + 0.06, pos.z)
}
/** Bright sphere that swells and vanishes. */
export function flashFx(pos: V3, color: Color3, size = 4, seconds = 0.3) {
  buildFx()
  const f = flashes[flashNext]
  flashNext = (flashNext + 1) % flashes.length
  f.life = f.max = seconds
  f.r0 = size * 0.3
  f.r1 = size
  Material.setPbrMaterial(f.e, { albedoColor: Color4.create(color.r, color.g, color.b, 0.5), emissiveColor: color, emissiveIntensity: 1.0, transparencyMode: MaterialTransparencyMode.MTM_ALPHA_BLEND, castShadows: false })
  Transform.getMutable(f.e).position = Vector3.create(pos.x, pos.y, pos.z)
}

function fxSystem(dt: number) {
  for (const s of sparks) {
    if (s.life <= 0) continue
    s.life -= dt
    const t = Transform.getMutable(s.e)
    if (s.life <= 0) {
      t.position = HIDE
      t.scale = Vector3.Zero()
      continue
    }
    s.vel = v(s.vel.x * (1 - dt), s.vel.y - s.grav * dt, s.vel.z * (1 - dt))
    const p = Vector3.add(t.position, Vector3.scale(s.vel, dt))
    t.position = v(p.x, Math.max(0.05, p.y), p.z)
    const k = s.size * clamp01(s.life / s.max)
    t.scale = v(k, k, k)
  }
  for (const r of rings) {
    if (r.life <= 0) continue
    r.life -= dt
    const t = Transform.getMutable(r.e)
    if (r.life <= 0) {
      t.position = HIDE
      t.scale = Vector3.Zero()
      continue
    }
    const d = lerp(r.r0, r.r1, 1 - r.life / r.max) * 2
    t.scale = v(d, 0.04, d)
  }
  for (const f of flashes) {
    if (f.life <= 0) continue
    f.life -= dt
    const t = Transform.getMutable(f.e)
    if (f.life <= 0) {
      t.position = HIDE
      t.scale = Vector3.Zero()
      continue
    }
    const d = lerp(f.r0, f.r1, 1 - f.life / f.max)
    t.scale = v(d, d, d)
  }
}
export function resetFx() {
  for (const s of sparks) {
    s.life = 0
    const t = Transform.getMutable(s.e)
    t.position = HIDE
    t.scale = Vector3.Zero()
  }
  for (const r of [...rings, ...flashes]) {
    r.life = 0
    const t = Transform.getMutable(r.e)
    t.position = HIDE
    t.scale = Vector3.Zero()
  }
}

// ---------------------------------------------------------------------------
// Sound. Clip = path under assets/sounds/ without extension. New hydra clips live in assets/sounds/hydra/
// (list and meaning: see AGENT_BRIEF.md "Sound names"). Legacy clips from the titan project are in assets/sounds/.
// A missing file is silent, it does not break anything.
// ---------------------------------------------------------------------------
const VOICES = 14
const voices: Entity[] = []
let voiceNext = 0
let musicEnt: Entity | undefined
let musicName = ''

/** One-shot. `pos` undefined = non-positional (always audible). */
export function sfx(name: string, pos?: V3, volume = 1, pitch = 1) {
  if (voices.length === 0) {
    for (let i = 0; i < VOICES; i++) {
      const e = engine.addEntity()
      Transform.create(e, { position: v(ARENA.cx, 2, ARENA.cz) })
      voices.push(e)
    }
  }
  const e = voices[voiceNext]
  voiceNext = (voiceNext + 1) % VOICES
  Transform.getMutable(e).position = pos ? Vector3.create(pos.x, pos.y, pos.z) : playerChest()
  AudioSource.createOrReplace(e, { audioClipUrl: `assets/sounds/${name}.mp3`, playing: true, loop: false, volume, pitch, global: pos === undefined })
}
/** Looping background track ('' = silence). Calling it again with the same name does nothing. */
export function music(name: string, volume = 0.35) {
  if (name === musicName) return
  musicName = name
  if (musicEnt === undefined) {
    musicEnt = engine.addEntity()
    Transform.create(musicEnt, { position: v(ARENA.cx, 2, ARENA.cz) })
  }
  if (name === '') AudioSource.createOrReplace(musicEnt, { audioClipUrl: 'assets/sounds/ui_click.mp3', playing: false, loop: false, volume: 0, global: true })
  else AudioSource.createOrReplace(musicEnt, { audioClipUrl: `assets/sounds/${name}.mp3`, playing: true, loop: true, volume, global: true })
}

/** Called once from index.ts. */
export function initKit() {
  engine.addSystem((dt: number) => {
    wall += dt
    for (const k of Object.keys(debugKeys) as Key[]) if (debugKeys[k] === 1) debugKeys[k] = 2
    fxSystem(dt)
  }, 1_000_000, 'hydra-kit') // runs after the default-priority systems: a debug key set to 1 is seen once by everybody
}
