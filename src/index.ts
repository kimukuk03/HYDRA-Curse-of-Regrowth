// HYDRA: CURSE OF REGROWTH - entry point. OWNER: main agent.
import { engine, inputSystem, InputAction, PointerEventType } from '@dcl/sdk/ecs'
import { getPlayer } from '@dcl/sdk/src/players'
import { DEBUG } from './shared/config'
import { initKit, keyDown, debugKeys, camPos, camForward, healLocal, clock, onLocalHurt, playerPos, teleport } from './shared/kit'
import { world, submitIntent, pose, activeHeads, myBlade, hint, onEvent, lateStage } from './shared/state'
import { closestOnSegment } from './shared/neckMath'
import type { BladeElement } from './shared/types'
import { initSim, simDebug } from './sim/index'
import { initAttacks } from './attacks/index'
import { initHydraView } from './hydra/index'
import { initPlayer } from './player/index'
import { initNet } from './net/index'
import { initWorld } from './world/index'
import { initUi } from './ui/index'

function resolveLocalId() {
  let waited = 0
  engine.addSystem((dt: number) => {
    if (world.local.id !== '') return
    waited += dt
    const p = getPlayer()
    if (p && p.userId) {
      world.local.id = p.userId.toLowerCase()
      world.local.name = p.name || 'Player'
    } else if (waited > 2.5) {
      // preview without a profile, or the headless harness
      world.local.id = 'local-' + Math.floor(Math.random() * 1e6).toString(36)
      world.local.name = 'Player'
    }
  }, 1, 'hydra-local-id')
}

const ELEMENT_CYCLE: BladeElement[] = ['none', 'fire', 'ice', 'lightning']
function initDebug() {
  ;(globalThis as any).__hydra = { world, submitIntent, debugKeys, simDebug, pose, hint, clock }
  // where things are, for driving the scene from outside (DEBUG only)
  const f1 = (n: number) => n.toFixed(1)
  onEvent('headSevered', (e) => console.log('[hydra-debug] orb ' + e.essenceId + ' ' + e.element + ' at ' + f1(e.dropPos.x) + ' 1.6 ' + f1(e.dropPos.z) + ' forced=' + e.forced))
  onEvent('heartExposed', (e) => {
    console.log('[hydra-debug] heart at ' + f1(e.pos.x) + ' ' + f1(e.pos.y) + ' ' + f1(e.pos.z))
    for (const k in world.essences) {
      const o = world.essences[k]
      if (o.ownerId === '') console.log('[hydra-debug] rite orb ' + o.id + ' ' + o.element + ' at ' + f1(o.pos.x) + ' ' + f1(o.pos.y) + ' ' + f1(o.pos.z))
    }
  })
  onEvent('essenceAbsorbed', (e) => console.log('[hydra-debug] absorbed ' + e.element + ' first=' + e.first + ' heal=' + e.heal + ' awaken=' + e.awaken + ' hp=' + world.local.hp))
  onEvent('heartStruck', (e) => console.log('[hydra-debug] heartStruck ' + e.element + ' count=' + e.count))
  onEvent('heartResisted', (e) => console.log('[hydra-debug] heartResisted ' + e.reason + ' ' + e.element))
  onEvent('projectileCut', (e) => console.log('[hydra-debug] projectileCut ' + e.kind + ' #' + e.idx))
  onEvent('headHit', (e) => {
    if (e.awakened) console.log('[hydra-debug] AWAKENED hit dmg=' + e.dmg)
  })
  onEvent('victory', (e) => console.log('[hydra-debug] victory t=' + f1(e.time)))
  onEvent('attackStart', (e) => {
    if (e.kind === 'stomp') console.log('[hydra-debug] STOMP starts at session t=' + world.session.time.toFixed(2))
  })
  onLocalHurt((amount, source) => console.log('[hydra-debug] hurt ' + amount + ' by ' + source + ' hp=' + world.local.hp + ' t=' + world.session.time.toFixed(2)))
  engine.addSystem(() => {
    if (!world.local.isHost) return
    if (keyDown('1')) {
      // sever the active head closest to the crosshair
      const o = camPos()
      const f = camForward()
      const far = { x: o.x + f.x * 60, y: o.y + f.y * 60, z: o.z + f.z * 60 }
      let best = 0
      let bestD = 1e9
      for (const h of activeHeads()) {
        const p = pose.headPos(h.id)
        if (!p) continue
        const d = closestOnSegment(p, o, far).dist
        if (d < bestD) {
          bestD = d
          best = h.id
        }
      }
      if (best) {
        const s = world.heads[best].stump
        console.log('[hydra-debug] sever head ' + best + ' ' + world.heads[best].element + ' gen ' + world.heads[best].generation + ' stump ' + s.x.toFixed(1) + ' ' + s.y.toFixed(1) + ' ' + s.z.toFixed(1))
        simDebug.severHead(best)
      }
    }
    if (keyDown('2')) simDebug.giveEssence(world.local.id, ELEMENT_CYCLE[(ELEMENT_CYCLE.indexOf(myBlade()) + 1) % 4])
    if (keyDown('3')) simDebug.sealAll()
    if (keyDown('4')) healLocal(100)
    // left Ctrl (IA_WALK): a TITAN STOMP right now (jump-dodge test)
    // I am put exactly 13.5 m from the ring's centre, so whoever drives the test knows when the ring arrives:
    // 1.96 s (rear-up + slam) + 13.5 / 9 = 3.46 s after this key
    if (inputSystem.isTriggered(InputAction.IA_WALK, PointerEventType.PET_DOWN)) {
      simDebug.stompNow()
      for (const k in world.attacks) {
        const a = world.attacks[k]
        if (a.kind !== 'stomp') continue
        const p = playerPos()
        const dx = p.x - a.targetPos.x
        const dz = p.z - a.targetPos.z
        const l = Math.hypot(dx, dz) || 1
        teleport({ x: a.targetPos.x + (dx / l) * 13.5, y: 0.2, z: a.targetPos.z + (dz / l) * 13.5 }, { x: a.targetPos.x, y: 3, z: a.targetPos.z })
        console.log('[hydra-debug] stomp ring centre ' + a.targetPos.x.toFixed(1) + ' ' + a.targetPos.z.toFixed(1) + ', I stand 13.5 m away: the ring reaches me 3.46 s after the start')
      }
    }
    {
      let n = 0
      let el = ''
      const now2 = world.session.time
      for (const k in world.attacks) {
        const a = world.attacks[k]
        if (a.headId !== 0 && a.kind !== 'guard' && a.interruptedAt === 0 && now2 < a.start + a.windup + a.active) {
          n++
          el += a.kind + ' '
        }
      }
      if (n !== dbgRunning) {
        dbgRunning = n
        console.log('[hydra-debug] running ' + n + ' t=' + now2.toFixed(2) + ' ' + el + ' late ' + lateStage() + ' body ' + world.body.x1.toFixed(1) + ',' + world.body.z1.toFixed(1))
      }
    }
    // Shift (IA_MODIFIER): sever EVERY living head at once (stress test: how many heads can this client carry?)
    if (inputSystem.isTriggered(InputAction.IA_MODIFIER, PointerEventType.PET_DOWN)) {
      const all = activeHeads()
      for (const h of all) simDebug.severHead(h.id)
      console.log('[hydra-debug] severed all: ' + all.length + ' heads, records ' + Object.keys(world.heads).length)
    }
  }, 90_000, 'hydra-debug')
}

let dbgRunning = -1
export function main() {
  initKit()
  resolveLocalId()
  // order matters only for system priority defaults: net first (applies snapshots), then sim (host), then the rest
  initNet()
  initSim()
  initAttacks()
  initHydraView()
  initPlayer()
  initWorld()
  initUi()
  if (DEBUG) initDebug()
}