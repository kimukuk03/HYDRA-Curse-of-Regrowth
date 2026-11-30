// HYDRA - Phase 31 (Agent W): what the heart rite and the finale put on the FLOOR and in the AIR. Everything here is
// drawn from STATE (a late joiner sees the same) with pooled entities created once in initRite():
//   * FLOOR SIGILS: while the heart is exposed, every rite orb that still lies in the world (EssenceRecord.headId === 0,
//     no owner) stands on a sigil in its element's colour AND shape - fire: a flame / teardrop whose tip points at the
//     heart, frost: a hexagon with three crystal axes, storm: a forked bolt - inside a thin ring. "What still has a
//     sigil is what the heart still needs": the sigil closes when the orb is taken or its seal is set.
//     Thin opaque bars at moderate emissive (they keep their colour in the Explorer, and a player standing on one
//     does not get a bright sheet under the camera) + one flat 'ring' sprite (the same recipe as every ground ring).
//   * EMBERS: for as long as the scene is in VICTORY (from the white-gold burst on), small gold motes rise from the
//     floor around the fallen hydra and across the sanctuary; a few carry the three element colours.
// Nothing here has a collider, a light or a sound. Tunables: tuning.ts RITE / FINALE.
import { engine, Entity, Transform, MeshRenderer, Material } from '@dcl/sdk/ecs'
import { ARENA, ELEMENTS, ELEMENT_COLOR } from '../shared/config'
import { Color3, Color4, HIDE, Quaternion, Vector3, camPos, clock } from '../shared/kit'
import { bodyPos, heartHas, pose, world } from '../shared/state'
import type { Element } from '../shared/types'
import { VFX, makeBillboard, makePlane, paint as paintSprite } from '../player/vfxTuning'
import { FINALE, RITE } from './tuning'

// ---------------------------------------------------------------------------
// floor sigils
// ---------------------------------------------------------------------------
type Line = { pts: [number, number][]; closed: boolean }
const HEX: [number, number][] = [0, 1, 2, 3, 4, 5].map((i) => [1.15 * Math.sin((i * Math.PI) / 3), 1.15 * Math.cos((i * Math.PI) / 3)] as [number, number])
/** Local x = to the right, local z = towards the heart, in metres for a ring radius of 1.75 (scaled with RITE.sigilRadius). */
const SHAPES: Record<Element, Line[]> = {
  // a flame / teardrop: the tip points at the heart, the round end at the players
  fire: [{ closed: true, pts: [[0, 1.28], [0.68, -0.02], [0.62, -0.66], [0, -1.04], [-0.62, -0.66], [-0.68, -0.02]] }],
  // a hexagon with its three axes: an ice crystal
  ice: [
    { closed: true, pts: HEX },
    { closed: false, pts: [HEX[0], HEX[3]] },
    { closed: false, pts: [HEX[1], HEX[4]] },
    { closed: false, pts: [HEX[2], HEX[5]] }
  ],
  // a forked bolt: one zig-zag down the middle and a branch
  lightning: [
    { closed: false, pts: [[0.32, 1.28], [-0.42, 0.22], [0.3, 0.04], [-0.26, -1.26]] },
    { closed: false, pts: [[0.3, 0.04], [0.88, -0.7]] }
  ]
}

type Sigil = { root: Entity; el: Element; k: number; x: number; z: number; yaw: number; shown: boolean }
const sigils: Sigil[] = []

function buildSigil(el: Element): Sigil {
  const c = ELEMENT_COLOR[el]
  const col = Color3.create(c.r, c.g, c.b)
  const root = engine.addEntity()
  Transform.create(root, { position: HIDE, scale: Vector3.Zero() })
  // the storm bolt is one thin line: a little heavier so it weighs as much as the two outlines
  const w = RITE.sigilBar * (el === 'lightning' ? 1.5 : 1)
  for (const line of SHAPES[el]) {
    const n = line.pts.length
    const last = line.closed ? n : n - 1
    for (let i = 0; i < last; i++) {
      const a = line.pts[i]
      const b = line.pts[(i + 1) % n]
      const dx = b[0] - a[0]
      const dz = b[1] - a[1]
      const len = Math.hypot(dx, dz)
      if (len < 0.01) continue
      const e = engine.addEntity()
      Transform.create(e, {
        parent: root,
        position: Vector3.create((a[0] + b[0]) / 2, 0, (a[1] + b[1]) / 2),
        // local Z along the segment; the bar overlaps its neighbours by its own width so corners close
        rotation: Quaternion.fromEulerDegrees(0, (Math.atan2(dx, dz) * 180) / Math.PI, 0),
        scale: Vector3.create(w, RITE.sigilBarHeight, len + w)
      })
      MeshRenderer.setBox(e)
      Material.setPbrMaterial(e, { albedoColor: Color4.create(c.r * 0.7, c.g * 0.7, c.b * 0.7, 1), emissiveColor: col, emissiveIntensity: RITE.sigilEmissive, roughness: 1, metallic: 0, specularIntensity: 0, castShadows: false })
    }
  }
  if (VFX.textured) {
    // the ring: the flat sprite every ground ring uses (its rim sits at 86 % of the half size)
    const ring = makePlane(root)
    const t = Transform.getMutable(ring)
    t.rotation = Quaternion.fromEulerDegrees(90, 0, 0)
    t.scale = Vector3.create((2 * 1.75) / 0.86, (2 * 1.75) / 0.86, 1)
    paintSprite(ring, 'ring', col, 0.8)
  }
  return { root, el, k: 0, x: 0, z: 0, yaw: 0, shown: false }
}

function sigilSystem(dt: number) {
  const s = world.session
  const rite = RITE.enabled && s !== undefined && s.phase === 'HEART'
  const t = clock()
  for (let i = 0; i < sigils.length; i++) {
    const g = sigils[i]
    let on = false
    if (rite && !heartHas(g.el)) {
      const essences = world.essences ?? {}
      for (const k in essences) {
        const e = essences[k]
        if (!e || e.headId !== 0 || e.ownerId !== '' || e.element !== g.el || !e.pos) continue
        if (!isFinite(e.pos.x) || !isFinite(e.pos.z)) continue
        on = true
        if (g.k <= 0 || Math.abs(e.pos.x - g.x) + Math.abs(e.pos.z - g.z) > 0.01) {
          g.x = e.pos.x
          g.z = e.pos.z
          // the shape's "up" points at the heart
          let h = pose.heartPos()
          if (!h || !isFinite(h.x) || !isFinite(h.z)) h = bodyPos()
          g.yaw = (Math.atan2(h.x - g.x, h.z - g.z) * 180) / Math.PI
        }
        break
      }
    }
    if (!on && g.k <= 0) {
      if (g.shown) {
        g.shown = false
        const tr = Transform.getMutable(g.root)
        tr.position = HIDE
        tr.scale = Vector3.Zero()
      }
      continue
    }
    g.k = on ? Math.min(1, g.k + dt / Math.max(0.05, RITE.sigilIn)) : Math.max(0, g.k - dt / Math.max(0.05, RITE.sigilOut))
    g.shown = true
    // opens fast and settles; breathes a little while it waits
    const open = 1 - (1 - g.k) * (1 - g.k)
    const sc = (RITE.sigilRadius / 1.75) * open * (1 + 0.035 * Math.sin(t * 2.2 + i * 2.1))
    const tr = Transform.getMutable(g.root)
    tr.position = Vector3.create(g.x, ARENA.floorY + RITE.sigilY, g.z)
    tr.rotation = Quaternion.fromEulerDegrees(0, g.yaw, 0)
    tr.scale = Vector3.create(sc, sc, sc)
  }
}

// ---------------------------------------------------------------------------
// embers of the finale
// ---------------------------------------------------------------------------
type Ember = { e: Entity; x: number; y: number; z: number; vy: number; sway: number; ph: number; life: number; max: number; size: number }
const embers: Ember[] = []
let emberNext = 0
let emberDebt = 0
let embersLive = false
let victorySeenAt = -1

function buildEmbers() {
  const gold = Color3.create(1, 0.8, 0.38)
  const pale = Color3.create(1, 0.9, 0.62)
  for (let i = 0; i < FINALE.embers; i++) {
    // painted ONCE: mostly gold, every sixth in one of the three element colours (the curse's light leaving)
    let col = i % 2 === 0 ? gold : pale
    if (i % 6 === 5) {
      const c = ELEMENT_COLOR[ELEMENTS[((i - 5) / 6) % 3 | 0]]
      col = Color3.create(c.r, c.g, c.b)
    }
    let e: Entity
    if (VFX.textured) {
      e = makeBillboard()
      paintSprite(e, i % 3 === 0 ? 'spark' : 'glow', col, 0.9)
    } else {
      e = engine.addEntity()
      Transform.create(e, { position: HIDE, scale: Vector3.Zero() })
      MeshRenderer.setBox(e)
      Material.setPbrMaterial(e, { albedoColor: Color4.create(col.r, col.g, col.b, 1), emissiveColor: col, emissiveIntensity: 1.3, castShadows: false })
    }
    embers.push({ e, x: 0, y: 0, z: 0, vy: 1, sway: 0, ph: 0, life: 0, max: 1, size: 0.2 })
  }
}

function between(r: number[]): number {
  return r[0] + Math.random() * (r[1] - r[0])
}

function spawnEmber() {
  if (embers.length === 0) return
  const m = embers[emberNext]
  emberNext = (emberNext + 1) % embers.length
  const c = bodyPos()
  let x = 0
  let z = 0
  if (Math.random() < 0.6) {
    // out of the fallen body and the floor around it
    const a = Math.random() * Math.PI * 2
    const r = 1.5 + Math.random() * 8
    x = c.x + Math.cos(a) * r
    z = c.z + Math.sin(a) * r
  } else {
    x = 5 + Math.random() * (ARENA.size - 10)
    z = 5 + Math.random() * (ARENA.size - 10)
  }
  x = Math.max(3, Math.min(ARENA.size - 3, x))
  z = Math.max(3, Math.min(ARENA.size - 3, z))
  // nothing is born right at the camera
  const cam = camPos()
  if (Math.abs(cam.x - x) < 2 && Math.abs(cam.z - z) < 2) return
  m.x = x
  m.z = z
  m.y = 0.15 + Math.random() * 1.6
  m.vy = between(FINALE.emberRise)
  m.sway = 0.15 + Math.random() * 0.4
  m.ph = Math.random() * 6.28
  m.max = m.life = between(FINALE.emberLife)
  m.size = between(FINALE.emberSize)
}

function hideEmbers() {
  for (const m of embers) {
    m.life = 0
    const tr = Transform.getMutable(m.e)
    tr.position = HIDE
    tr.scale = Vector3.Zero()
  }
  embersLive = false
  emberDebt = 0
}

function emberSystem(dt: number) {
  const s = world.session
  const victory = FINALE.enabled && s !== undefined && s.phase === 'VICTORY'
  const t = clock()
  if (!victory) {
    victorySeenAt = -1
    if (embersLive) hideEmbers()
    return
  }
  if (victorySeenAt < 0) victorySeenAt = t
  const since = t - victorySeenAt
  if (since >= FINALE.burstAt) {
    emberDebt += dt * (since < FINALE.dawnAt + FINALE.dawnSeconds + 2 ? FINALE.embersPerSecond : FINALE.embersLater)
    let guard = 4
    while (emberDebt >= 1 && guard-- > 0) {
      emberDebt -= 1
      spawnEmber()
      embersLive = true
    }
    if (emberDebt > 4) emberDebt = 4
  }
  if (!embersLive) return
  for (const m of embers) {
    if (m.life <= 0) continue
    m.life -= dt
    const tr = Transform.getMutable(m.e)
    if (m.life <= 0) {
      tr.position = HIDE
      tr.scale = Vector3.Zero()
      continue
    }
    m.y += m.vy * dt
    const age = m.max - m.life
    // fades in over the first 0.4 s, thins away over the last third
    const k = Math.min(1, age / 0.4) * Math.min(1, m.life / (m.max * 0.33))
    const sz = m.size * k
    tr.position = Vector3.create(m.x + Math.sin(age * 1.3 + m.ph) * m.sway, m.y, m.z + Math.cos(age * 1.1 + m.ph) * m.sway)
    tr.scale = Vector3.create(sz, sz, sz)
  }
}

export function initRite() {
  for (const el of ELEMENTS) sigils.push(buildSigil(el))
  buildEmbers()
  engine.addSystem(sigilSystem, 100_504, 'hydra-world-rite-sigils')
  engine.addSystem(emberSystem, 100_505, 'hydra-world-rite-embers')
}
