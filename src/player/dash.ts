// HYDRA - Phase 34 DASH (F): the local movement and its state. index.ts decides when it may start and what it cancels;
// dashFx.ts draws it; the HUD reads dashReady01().
//
// Movement = Physics (SDK 7.35): a force on MY player for DASH.seconds, horizontal only. It runs through the Explorer's
// own character controller, so walls, pillars, the arena's fence and the hydra's collider stop it, the camera is never
// touched and nothing is teleported. No invulnerability: it is movement. Same numbers for every element.
import { engine, Entity, Transform, Physics, inputSystem, InputAction, raycastSystem, RaycastQueryType, ColliderLayer } from '@dcl/sdk/ecs'
import { movePlayerTo } from '~system/RestrictedActions'
import { clampToArenaNow } from '../shared/state'
import { Vector3, clock, playerPos, camForward } from '../shared/kit'
import { ARENA } from '../shared/config'
import type { BladeElement } from '../shared/types'

export const DASH = {
  /** false = no dash, no hint, no HUD mark. */
  enabled: true,
  /** Seconds of push, seconds from one dash to the next, and the push itself. */
  seconds: 0.3,
  cooldown: 1.9, // Phase 35 (owner): 2.6 -> 1.9 (-27 %)
  /** 'impulse' = one kick of `impulse`; 'force' = `force` for `seconds`. */
  mode: 'impulse' as 'impulse' | 'force',
  impulse: 27,
  force: 60,
  /** No dash that starts closer than this to the arena's edge and points out of it (m). */
  edge: 1.2,
  /** Decay time of an impulse in the Explorer (measured: 4.2 m from 27). */
  tau: 0.155,
  topUp: false,
  /** Length and duration of the timed move that replaces the kick while a swing clip holds the avatar. */
  glide: 4.2,
  glideSeconds: 0.24,
  /** Phase 36: the whirl. The dash is then always the timed move; the clip starts spinAt s after the key. */
  spin: false, // seen in the Explorer: the upper body keeps facing the aim, only hips and legs turn (a broken waist) -> off
  spinAt: 0.2
}

export interface DashState {
  active: boolean
  /** clock() at the start. */
  start: number
  /** Unit direction on the ground. */
  dx: number
  dz: number
  el: BladeElement
  /** Where it started. */
  fromX: number
  fromZ: number
}
export const dash: DashState = { active: false, start: -100, dx: 0, dz: 1, el: 'none', fromX: 0, fromZ: 0 }
let source: Entity | undefined
let wasReady = true
let lastTick = 0
let holding = false
const startCbs: ((d: DashState) => void)[] = []
const readyCbs: (() => void)[] = []
export const onDashStart = (cb: (d: DashState) => void) => startCbs.push(cb)
export const onDashReady = (cb: () => void) => readyCbs.push(cb)

/** 0 = just used .. 1 = ready. */
export function dashReady01(): number {
  return Math.max(0, Math.min(1, (clock() - dash.start) / DASH.cooldown))
}

/** Direction of the movement keys relative to the camera (ground plane); no key = the camera's forward. */
function direction(): { x: number; z: number } {
  const f = camForward()
  const fl = Math.hypot(f.x, f.z) || 1
  const fx = f.x / fl
  const fz = f.z / fl
  let x = 0
  let z = 0
  if (inputSystem.isPressed(InputAction.IA_FORWARD)) z += 1
  if (inputSystem.isPressed(InputAction.IA_BACKWARD)) z -= 1
  if (inputSystem.isPressed(InputAction.IA_RIGHT)) x += 1
  if (inputSystem.isPressed(InputAction.IA_LEFT)) x -= 1
  if (x === 0 && z === 0) z = 1
  const wx = fx * z + fz * x
  const wz = fz * z - fx * x
  const l = Math.hypot(wx, wz) || 1
  return { x: wx / l, z: wz / l }
}

/** May a dash start right now (cooldown, and not straight out of the arena)? */
export function canDash(): boolean {
  if (!DASH.enabled || dash.active || dashReady01() < 1) return false
  const p = playerPos()
  const d = direction()
  const e = DASH.edge
  if ((p.x < e && d.x < -0.3) || (p.x > ARENA.size - e && d.x > 0.3) || (p.z < e && d.z < -0.3) || (p.z > ARENA.size - e && d.z > 0.3)) return false
  return true
}

/**
 * The dash while a swing clip still holds my avatar: one movePlayerTo over DASH.seconds to a point that is certainly
 * free: a physics ray at hip height ends it short of walls and pillars, clampToArena keeps it in the arena and out of
 * the hydra's body. No camera target.
 */
function glide(dx: number, dz: number) {
  const p = playerPos()
  const go = (dist: number) => {
    const d = Math.max(0, dist - 0.55)
    if (d < 0.3) return
    const t = clampToArenaNow({ x: p.x + dx * d, y: 0, z: p.z + dz * d }, 0.6)
    const tx = t.x - p.x
    const tz = t.z - p.z
    if (Math.hypot(tx, tz) > DASH.glide + 0.5) return
    void movePlayerTo({ newRelativePosition: { x: t.x, y: p.y, z: t.z }, duration: DASH.glideSeconds }).catch(() => {})
  }
  // three rays (middle and both shoulders): a pillar that would only catch a shoulder shortens the dash too
  let left = 3
  let near = DASH.glide + 0.55
  for (let i = 0; i < 3; i++) {
    if (!ray[i]) {
      ray[i] = engine.addEntity()
      Transform.create(ray[i], {})
    }
    const o = (i - 1) * 0.38
    Transform.getMutable(ray[i]).position = Vector3.create(p.x + dz * o, p.y + 0.9, p.z - dx * o)
    raycastSystem.registerGlobalDirectionRaycast(
      { entity: ray[i], opts: { direction: Vector3.create(dx, 0, dz), maxDistance: DASH.glide + 0.55, queryType: RaycastQueryType.RQT_HIT_FIRST, collisionMask: ColliderLayer.CL_PHYSICS } },
      (r) => {
        if (r.hits.length > 0) near = Math.min(near, r.hits[0].length)
        if (--left === 0) go(near)
      }
    )
  }
}
let ray: Entity[] = []

export function startDash(el: BladeElement, frozen = false) {
  const d = direction()
  const p = playerPos()
  dash.active = true
  holding = false
  lastTick = clock()
  dash.start = clock()
  dash.dx = d.x
  dash.dz = d.z
  dash.el = el
  dash.fromX = p.x
  dash.fromZ = p.z
  wasReady = false
  const v = Vector3.create(d.x, 0, d.z)
  try {
    if (frozen) glide(d.x, d.z)
    else if (DASH.mode === 'impulse') Physics.applyImpulseToPlayer(v, DASH.impulse)
    else {
      if (source === undefined) source = engine.addEntity()
      Physics.applyForceToPlayerForDuration(source, DASH.seconds, v, DASH.force)
    }
  } catch (err) {
    console.error('[hydra] dash failed', err)
  }
  for (const cb of startCbs) cb(dash)
}

export function updateDash() {
  // (off: see glide) the feet may still be held for a moment (a wind-up's lock or swing clip was just dropped): the kick fades while I
  // stand, so it is kept up until I really move (a wall simply eats it)
  if (DASH.topUp && dash.active && DASH.mode === 'impulse') {
    const p = playerPos()
    const t = clock() - dash.start
    const now = clock()
    const moved = Math.hypot(p.x - dash.fromX, p.z - dash.fromZ)
    if (t > 0.1 && t < 0.45 && moved < 0.2) {
      Physics.applyImpulseToPlayer(Vector3.create(dash.dx, 0, dash.dz), DASH.impulse * (1 - Math.exp(-Math.max(0, now - lastTick) / DASH.tau)))
      holding = true
    }
    lastTick = now
  }
  if (dash.active && clock() - dash.start >= DASH.seconds + (holding ? 0.25 : 0)) dash.active = false
  if (!wasReady && dashReady01() >= 1) {
    wasReady = true
    for (const cb of readyCbs) cb()
  }
}

/** Death, restart: the dash is over and ready again at the next fight. */
export function resetDash() {
  dash.active = false
  dash.start = -100
  wasReady = true
  if (source !== undefined) Physics.removeForceFromPlayer(source)
}
