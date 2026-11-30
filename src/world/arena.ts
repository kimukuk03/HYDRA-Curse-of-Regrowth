// HYDRA - the sealing sanctuary at runtime: GLB fallback loading, primitive colliders, the sky, the 8 LightSources and
// the seal's lines that follow the session state, and the ring of 12 "curse stones" on the floor in front of the hydra
// (head count readable in the world). Phase 28 (Agent B): warm torches against cool stone, gold = the seal.
// Phase 31 (Agent W): the sky is live - the storm night turns into a dawn in the finale and leans to a colour for a
// moment on the rite's seals (skyPulse); the curse stones are element-coloured crystals; no overload staging any more.
// Everything state-driven here is derived from world.session each tick (late joiners see the right state); only the
// first-split flare of the seal comes from an event.
// The three arena GLBs are declared in assets/scene/main.composite; if they are not there (composite removed or
// renamed) they are created from code instead, so the arena can never be missing.
import { engine, Entity, Transform, GltfContainer, MeshCollider, MeshRenderer, Material, ColliderLayer, LightSource, Skybox, Sun, EnvironmentFog } from '@dcl/sdk/ecs'
import { ARENA, HYDRA } from '../shared/config'
import { Color3, Color4, Quaternion, Vector3, clock, lerp } from '../shared/kit'
import { bodyFacing, isActive, isPendingStump, localToWorld, onEvent, pose, world } from '../shared/state'
import { BRAZIERS, COVER, DAWN, FINALE, HEART_FOCUS, LIGHT, LIT_BRAZIERS, RIMS, SEAL, SKY, STONES, WALLS } from './tuning'

const MODEL_DIR = 'assets/models/arena/'
const MODELS = ['arena_floor', 'arena_walls', 'arena_props']

function ensureModels() {
  const present: Record<string, boolean> = {}
  for (const [, g] of engine.getEntitiesWith(GltfContainer)) present[g.src] = true
  for (const m of MODELS) {
    const src = `${MODEL_DIR}${m}.glb`
    if (present[src]) continue
    const e = engine.addEntity()
    Transform.create(e, { position: Vector3.Zero() })
    GltfContainer.create(e, { src, visibleMeshesCollisionMask: 0, invisibleMeshesCollisionMask: 0 })
  }
}

function collider(x: number, y: number, z: number, sx: number, sy: number, sz: number, yawDeg = 0) {
  const e = engine.addEntity()
  Transform.create(e, { position: Vector3.create(x, y, z), scale: Vector3.create(sx, sy, sz), rotation: Quaternion.fromEulerDegrees(0, yawDeg, 0) })
  MeshCollider.setBox(e, ColliderLayer.CL_PHYSICS)
}

function buildColliders() {
  const S = ARENA.size
  // floor: top exactly on the paving (y = 0.03)
  collider(S / 2, -0.47, S / 2, S, 1, S)
  const h = WALLS.height
  const i = WALLS.inset
  const n = WALLS.insetNorth
  collider(i / 2, h / 2, S / 2, i, h, S) // west
  collider(S - i / 2, h / 2, S / 2, i, h, S) // east
  collider(S / 2, h / 2, i / 2, S, h, i) // south
  collider(S / 2, h / 2, S - n / 2, S, h, n) // north (moon gate)
  // cover: Blender yaw is counter-clockwise seen from above, DCL yaw is clockwise -> negate
  for (const [x, z, yaw, ln, dp, ht] of COVER) collider(x, ht / 2, z, ln, ht, dp, -yaw)
  for (const [x, z] of BRAZIERS) collider(x, 1.1, z, 1.0, 2.2, 1.0)
  // the two fallen column drums near the gate
  collider(8.5, 0.55, 40.5, 2.7, 1.1, 1.15, 0)
  collider(39.5, 0.55, 40.5, 2.7, 1.1, 1.15, 0)
}

// ---------------------------------------------------------------------------
// lights
// ---------------------------------------------------------------------------
// Torches stay torch-coloured at every danger level (they gutter and burn low instead of turning red: red on the
// floor belongs to the telegraphs). Phase 31b: there is no overload defeat any more, so nothing turns the place red.
const BRAZIER_COLOR = [Color3.create(1, 0.6, 0.26), Color3.create(1, 0.55, 0.22), Color3.create(1, 0.46, 0.18)]
// overhead fill: cool and neutral while calm, a dimmer amber at danger 1, a low dusky red-brown at danger 2
const MOOD_COLOR = [Color3.create(0.78, 0.83, 0.95), Color3.create(0.95, 0.74, 0.5), Color3.create(0.9, 0.42, 0.3)]
const PALE = Color3.create(0.62, 0.76, 1)
const VICTORY_COLOR = Color3.create(1, 0.86, 0.55)
const SEAL_GOLD = Color3.create(1, 0.8, 0.5)
const brazierLights: Entity[] = []
let moodLight: Entity | undefined
let moonLight: Entity | undefined
const rimLights: Entity[] = []
/** Wall time the current phase was first seen (victory swell, overload beat). */
let phaseSeen = ''
let phaseSeenAt = 0
let lightTick = 0
let shownDanger = -1
/** 0..1 blend towards the current danger colour, so the turn is a visible sweep and not a pop. */
let dangerBlend = 1
let fromDanger = 0
/** Phase 30 heart focus: 0..1 blend of the fill light into the heart light, and the current level of torches / pale lights. */
const MOOD_HOME = Vector3.create(ARENA.cx, 13, 17)
const HEART_LIGHT = Color3.create(HEART_FOCUS.color[0], HEART_FOCUS.color[1], HEART_FOCUS.color[2])
let focusK = 0
let dimB = 1
let dimP = 1
let moodAtHome = true
/** Phase 31 finale: 0 = the storm night, 1 = the dawn. Derived from the phase (VICTORY, after FINALE.dawnAt), so a late joiner gets the dawn too and every other phase gets the night back. */
let dawnK = 0
const DAWN_LIGHT = Color3.create(DAWN.lightColor[0], DAWN.lightColor[1], DAWN.lightColor[2])

function stepDawn(dt: number, phase: string) {
  let want = 0
  if (DAWN.enabled && FINALE.enabled && phase === 'VICTORY') {
    const u = Math.max(0, Math.min(1, (clock() - phaseSeenAt - FINALE.dawnAt) / Math.max(0.1, FINALE.dawnSeconds)))
    want = u * u * (3 - 2 * u)
  }
  // rises exactly with the finale's clock; falls back quickly when a new fight starts or the scene returns to the lobby
  dawnK = want >= dawnK ? want : Math.max(want, dawnK - dt / Math.max(0.1, FINALE.nightSeconds))
}

/** Where the heart is NOW (the body turns and walks: never assume home) and the point `front` m before / `up` m above it. */
function heartLightPos(front: number, up: number): Vector3 {
  let p = pose.heartPos()
  if (!p || !isFinite(p.x) || !isFinite(p.y) || !isFinite(p.z)) p = localToWorld(HYDRA.heart)
  const f = bodyFacing()
  const pad = 1.5
  const x = Math.max(pad, Math.min(ARENA.size - pad, p.x + f.x * front))
  const z = Math.max(pad, Math.min(ARENA.size - pad, p.z + f.z * front))
  return Vector3.create(x, p.y + up, z)
}

function buildLights() {
  for (const idx of LIT_BRAZIERS) {
    const [x, z] = BRAZIERS[idx]
    const e = engine.addEntity()
    Transform.create(e, { position: Vector3.create(x + (x < 24 ? 0.6 : -0.6), 3.0, z) })
    LightSource.create(e, { type: LightSource.Type.Point({}), color: BRAZIER_COLOR[0], intensity: LIGHT.brazier, range: LIGHT.brazierRange, shadow: false })
    brazierLights.push(e)
  }
  // Pale light from the moon gate (north) and from both sides: the dark body always has a lit edge, whichever way
  // it has turned. Nothing here assumes the hydra faces the spawn.
  // Phase 31b: high over the hydra's back, well away from the pale gate doors (see LIGHT.moonPos)
  moonLight = engine.addEntity()
  Transform.create(moonLight, { position: Vector3.create(LIGHT.moonPos[0], LIGHT.moonPos[1], LIGHT.moonPos[2]) })
  LightSource.create(moonLight, { type: LightSource.Type.Point({}), color: PALE, intensity: LIGHT.moon, range: LIGHT.moonRange, shadow: false })
  for (const [x, y, z] of RIMS) {
    const e = engine.addEntity()
    Transform.create(e, { position: Vector3.create(x, y, z) })
    LightSource.create(e, { type: LightSource.Type.Point({}), color: PALE, intensity: LIGHT.rim, range: LIGHT.rimRange, shadow: false })
    rimLights.push(e)
  }
  // fill from the south / above: pale while calm, takes the danger colour
  moodLight = engine.addEntity()
  Transform.create(moodLight, { position: MOOD_HOME })
  LightSource.create(moodLight, { type: LightSource.Type.Point({}), color: MOOD_COLOR[0], intensity: LIGHT.mood[0], range: LIGHT.moodRange, shadow: false })
}

function mix(a: Color3, b: Color3, t: number): Color3 {
  return Color3.create(lerp(a.r, b.r, t), lerp(a.g, b.g, t), lerp(a.b, b.b, t))
}

function lightSystem(dt: number) {
  const s = world.session
  const phase = s?.phase ?? 'LOBBY'
  const fighting = phase === 'FIGHT'
  if (phase !== phaseSeen) {
    phaseSeen = phase
    phaseSeenAt = clock()
  }
  const danger = fighting ? Math.max(0, Math.min(2, s?.danger ?? 0)) : 0
  if (danger !== shownDanger) {
    fromDanger = shownDanger < 0 ? danger : shownDanger
    shownDanger = danger
    dangerBlend = 0
  }
  dangerBlend = Math.min(1, dangerBlend + dt / 0.8)
  stepDawn(dt, phase)
  lightTick -= dt
  if (lightTick > 0) return
  lightTick = 0.08 // ~12 Hz is plenty for flicker and pulses
  const t = clock()
  // Phase 30: while the heart is exposed, and on victory, the sanctuary steps back and the heart is lit
  const focus = HEART_FOCUS.enabled && (phase === 'HEART' || phase === 'VICTORY')
  const stepK = 0.08 / Math.max(0.1, HEART_FOCUS.fade)
  focusK = focus ? Math.min(1, focusK + stepK) : Math.max(0, focusK - stepK)
  // Phase 31: under the dawn the torches pale and the pale lights step back (dawnK is 0 outside the finale)
  const wantB = lerp(!focus ? 1 : phase === 'VICTORY' ? HEART_FOCUS.victoryBrazier : HEART_FOCUS.dimBrazier, DAWN.brazier, dawnK)
  const wantP = lerp(!focus ? 1 : phase === 'VICTORY' ? HEART_FOCUS.victoryPale : HEART_FOCUS.dimPale, DAWN.pale, dawnK)
  dimB += Math.max(-stepK, Math.min(stepK, wantB - dimB))
  dimP += Math.max(-stepK, Math.min(stepK, wantP - dimP))
  const bc = mix(BRAZIER_COLOR[fromDanger], BRAZIER_COLOR[danger], dangerBlend)
  const depth = lerp(LIGHT.brazierFlicker[fromDanger], LIGHT.brazierFlicker[danger], dangerBlend)
  const level = lerp(LIGHT.brazierLevel[fromDanger], LIGHT.brazierLevel[danger], dangerBlend)
  for (let i = 0; i < brazierLights.length; i++) {
    const l = LightSource.getMutable(brazierLights[i])
    // 0..1 dip: slow and shallow while calm, deep at danger 1 (the torches gutter), low and uneasy at danger 2
    const dip = 0.5 + 0.5 * Math.sin(t * (7.3 + i * 1.7) + i * 2.1) * Math.sin(t * 3.1 + i)
    l.color = bc
    // the two torches beside the gate burn lower: they stand 3.5 m from its pale stone
    l.intensity = LIGHT.brazier * level * (1 - depth * dip) * dimB * (LIT_BRAZIERS[i] >= 6 ? LIGHT.gateBrazier : 1)
  }
  // the pale lights: gold swell on victory, warm under the dawn
  const since = t - phaseSeenAt
  // Phase 31: the gold swell of the victory starts with the white-gold burst of the finale, not with the last cut
  const swell = Math.max(0, Math.min(1, (since - (FINALE.enabled ? FINALE.burstAt : 0)) / LIGHT.victorySwell))
  const pale = phase === 'VICTORY' ? mix(mix(PALE, VICTORY_COLOR, swell), DAWN_LIGHT, dawnK) : PALE
  const paleK = dimP
  if (moonLight !== undefined) {
    const l = LightSource.getMutable(moonLight)
    l.color = pale
    l.intensity = LIGHT.moon * paleK
  }
  for (const e of rimLights) {
    const l = LightSource.getMutable(e)
    l.color = pale
    l.intensity = LIGHT.rim * paleK
  }
  if (moodLight !== undefined) {
    const l = LightSource.getMutable(moodLight)
    if (phase === 'VICTORY') {
      // one slow gold swell (ease-out), no pop
      const k = 1 - (1 - swell) * (1 - swell)
      l.color = mix(MOOD_COLOR[0], VICTORY_COLOR, k)
      l.intensity = lerp(LIGHT.mood[0], LIGHT.victory, k)
    } else if (phase === 'HEART') {
      // the seal holds again: steady warm gold, no pulse (the heartbeat belongs to the heart itself)
      const k = Math.min(1, since / 1.2)
      l.color = mix(MOOD_COLOR[0], SEAL_GOLD, k)
      l.intensity = lerp(LIGHT.mood[0], LIGHT.heart, k)
    } else {
      // danger 1: slow swell, danger 2: a slow uneasy swell (about 0.7 Hz: well under 3 flashes per second)
      const rate = danger === 2 ? 4.4 : 2.6
      const pulse = danger === 0 ? 1 : 0.8 + 0.2 * Math.sin(t * rate)
      l.color = mix(MOOD_COLOR[fromDanger], MOOD_COLOR[danger], dangerBlend)
      l.intensity = lerp(LIGHT.mood[fromDanger], LIGHT.mood[danger], dangerBlend) * pulse
    }
    // Phase 30 heart focus, on top of whatever the branch above chose (so it blends in and out without a pop):
    // the fill travels to the heart and becomes a close warm light; on victory it rises into the gold wash.
    if (focusK > 0) {
      const k = focusK * focusK * (3 - 2 * focusK)
      const v = phase === 'VICTORY' ? 1 - (1 - swell) * (1 - swell) : 0
      const at = heartLightPos(lerp(HEART_FOCUS.front, HEART_FOCUS.victoryFront, v), lerp(HEART_FOCUS.up, HEART_FOCUS.victoryUp, v))
      const fc = mix(HEART_LIGHT, VICTORY_COLOR, v)
      l.color = mix(l.color ?? MOOD_COLOR[0], fc, k)
      l.intensity = lerp(l.intensity ?? LIGHT.mood[0], lerp(HEART_FOCUS.intensity, HEART_FOCUS.victoryIntensity, v), k)
      l.range = lerp(LIGHT.moodRange, lerp(HEART_FOCUS.range, HEART_FOCUS.victoryRange, v), k)
      Transform.getMutable(moodLight).position = Vector3.create(lerp(MOOD_HOME.x, at.x, k), lerp(MOOD_HOME.y, at.y, k), lerp(MOOD_HOME.z, at.z, k))
      moodAtHome = false
    } else if (!moodAtHome) {
      moodAtHome = true
      l.range = LIGHT.moodRange
      Transform.getMutable(moodLight).position = MOOD_HOME
    }
  }
}

// ---------------------------------------------------------------------------
// sky: a cool slate night (no purple), a high moon from behind the gate, a little fog for depth
// ---------------------------------------------------------------------------
function grad(c: number[]) {
  return { keys: [{ time: 0, color: Color4.create(c[0], c[1], c[2], 1) }] }
}

/** a -> b by t, then leaned towards `p` by `pk` (the pulse). */
function sky3(a: number[], b: number[], t: number, p: number[], pk: number): number[] {
  const out = [0, 0, 0]
  for (let i = 0; i < 3; i++) {
    const c = a[i] + (b[i] - a[i]) * t
    out[i] = c + (p[i] - c) * pk
  }
  return out
}

/**
 * Writes the whole sky for `k` (0 = SKY, the storm night; 1 = DAWN) with a pulse of colour `p` at strength `pk`.
 * k = 0 and pk = 0 is exactly the Phase 28 night. The horizon warms first, the zenith follows, the stars go out early.
 */
function applySky(k: number, p: number[], pk: number) {
  const kh = Math.min(1, k * 1.4)
  const kz = Math.max(0, (k - 0.15) / 0.85)
  const horizon = sky3(SKY.horizon, DAWN.horizon, kh, p, pk)
  Skybox.createOrReplace(engine.RootEntity, {
    skyColors: {
      zenith: grad(sky3(SKY.zenith, DAWN.zenith, kz, p, pk * 0.45)),
      horizon: grad(horizon),
      nadir: grad(sky3(SKY.nadir, DAWN.nadir, k, p, pk * 0.3)),
      rim: grad(horizon)
    },
    clouds: { opacity: lerp(SKY.cloudOpacity, DAWN.cloudOpacity, k), speed: 0.006, color: grad(sky3(SKY.cloudColor, DAWN.cloudColor, kh, p, pk * 0.5)) },
    stars: { brightness: lerp(SKY.stars, DAWN.stars, Math.min(1, k * 1.8)) }
  })
  const d = sky3(SKY.moonDirection, DAWN.sunDirection, k, p, 0)
  Sun.createOrReplace(engine.RootEntity, {
    color: grad(sky3(SKY.moonColor, DAWN.sunColor, k, p, pk * 0.5)),
    intensity: lerp(SKY.moonIntensity, DAWN.sunIntensity, k),
    direction: Vector3.create(d[0], d[1], d[2])
  })
  EnvironmentFog.createOrReplace(engine.RootEntity, { color: grad(sky3(SKY.fogColor, DAWN.fogColor, k, p, pk * 0.6)), density: lerp(SKY.fogDensity, DAWN.fogDensity, k) })
}

let skyOk = true
let skyTick = 0
let skyShownK = 0
let skyShownPulse = 0
let pulseColor = [1, 1, 1]
let pulsePeak = 0
let pulseLeft = 0
let pulseSeconds = 1

/**
 * Phase 31: the whole sky (and with it the ambient light) leans towards `color` for a moment and falls back: the
 * rite's seals, the white-gold burst of the finale. ONE soft pulse per call (fx.ts calls it once per event, seconds
 * apart): never a strobe. `amount` 0..1.
 */
export function skyPulse(color: Color3, amount: number, seconds: number) {
  if (!SKY.enabled || !skyOk) return
  pulseColor = [color.r, color.g, color.b]
  pulsePeak = Math.max(0, Math.min(1, amount))
  pulseSeconds = Math.max(0.2, seconds)
  pulseLeft = pulseSeconds
  skyTick = 0
}

function buildSky() {
  if (!SKY.enabled) return
  applySky(0, pulseColor, 0)
}

function skySystem(dt: number) {
  if (!SKY.enabled || !skyOk) return
  if (pulseLeft > 0) pulseLeft = Math.max(0, pulseLeft - dt)
  skyTick -= dt
  if (skyTick > 0) return
  skyTick = 0.08
  const u = pulseLeft / pulseSeconds
  // up at once, down along a soft curve
  const pk = pulseLeft > 0 ? pulsePeak * u * u : 0
  if (Math.abs(dawnK - skyShownK) < 0.0015 && Math.abs(pk - skyShownPulse) < 0.004 && !(dawnK === 0 && skyShownK !== 0) && !(pk === 0 && skyShownPulse !== 0)) return
  try {
    applySky(dawnK, pulseColor, pk)
    skyShownK = dawnK
    skyShownPulse = pk
  } catch (err) {
    // a sky write that throws is switched off for good: the night that buildSky() wrote stays
    skyOk = false
    console.error('[hydra] sky write threw, the dawn is off', err)
  }
}

// ---------------------------------------------------------------------------
// the seal's lines: floor circle + hexagram + the sigil on the gate. Three GLBs of the same lines (calm gold, bright,
// unstable ember); exactly one stands in the arena, the others wait below the floor. Moved on state CHANGE only.
//   lobby / danger 0: calm    first split of a session: a flare    danger 1: calm, dropping out now and then
//   danger 2: a slow beat between unstable and calm    HEART: calm and steady (Phase 30: the heart is the bright thing;
//   SEAL.heartLook)    VICTORY: a short flare, then calm gold
// ---------------------------------------------------------------------------
type SealLook = 'calm' | 'bright' | 'unstable' | 'off'
const SEAL_LOOKS: SealLook[] = ['calm', 'bright', 'unstable']
const sealEntities: Entity[] = []
const SEAL_HIDDEN = Vector3.create(0, -60, 0)
let sealShown: SealLook | '' = ''
let sealTick = 0
let firstSplitSid: number | undefined
let sealPulseUntil = 0

function buildSeal() {
  for (const look of SEAL_LOOKS) {
    const e = engine.addEntity()
    Transform.create(e, { position: SEAL_HIDDEN })
    GltfContainer.create(e, { src: `${MODEL_DIR}arena_seal_${look}.glb`, visibleMeshesCollisionMask: 0, invisibleMeshesCollisionMask: 0 })
    sealEntities.push(e)
  }
  onEvent('sessionStart', () => {
    firstSplitSid = undefined
    sealPulseUntil = 0
  })
  onEvent('splitDone', (e) => {
    if (firstSplitSid === e.sid) return
    firstSplitSid = e.sid
    sealPulseUntil = clock() + SEAL.firstSplitPulse
  })
}

function showSeal(look: SealLook) {
  if (look === sealShown) return
  sealShown = look
  for (let i = 0; i < sealEntities.length; i++) {
    Transform.getMutable(sealEntities[i]).position = SEAL_LOOKS[i] === look ? Vector3.Zero() : SEAL_HIDDEN
  }
}

function sealSystem(dt: number) {
  sealTick -= dt
  if (sealTick > 0) return
  sealTick = 0.07
  const s = world.session
  const phase = s?.phase ?? 'LOBBY'
  const t = clock()
  let look: SealLook = 'calm'
  if (phase === 'FIGHT') {
    const danger = Math.max(0, Math.min(2, s?.danger ?? 0))
    if (t < sealPulseUntil) look = 'bright'
    else if (danger === 1) {
      // irregular drop-outs: the period wanders a little so it never reads as a metronome
      const u = (t + 0.4 * Math.sin(t * 0.83)) % SEAL.flickerEvery
      look = u < SEAL.flickerOff ? 'off' : 'calm'
    } else if (danger === 2) {
      look = t % (SEAL.unstableOn + SEAL.unstableOff) < SEAL.unstableOn ? 'unstable' : 'calm'
    }
  } else if (phase === 'HEART') look = SEAL.heartLook
  else if (phase === 'VICTORY') look = t - phaseSeenAt < SEAL.victoryBright ? 'bright' : 'calm'
  showSeal(look)
}

// (Phase 34, owner: the ring of 12 coloured cones = the old 12-head counter in the world is gone; the HUD has the numbers.)

export function initArena() {
  ensureModels()
  buildColliders()
  buildSky()
  buildLights()
  buildSeal()
  engine.addSystem(lightSystem, 100_500, 'hydra-world-lights')
  engine.addSystem(sealSystem, 100_502, 'hydra-world-seal')
  engine.addSystem(skySystem, 100_503, 'hydra-world-sky')
}
