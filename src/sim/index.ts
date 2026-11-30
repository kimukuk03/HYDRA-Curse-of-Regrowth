// HYDRA - sim entry: wires the engine-free rules (core.ts) into the scene. Agent B.
import { engine } from '@dcl/sdk/ecs'
import { world, setHostApply } from '../shared/state'
import type { BladeElement } from '../shared/types'
import { hostApply, tick, resetToLobby, debug } from './core'

export function initSim() {
  setHostApply(hostApply)
  // start-screen state (three passive heads). A non-host client gets its world replaced by the first snapshot.
  if (world.session.id === 0 && Object.keys(world.heads).length === 0) resetToLobby()
  engine.addSystem(
    (dt: number) => {
      if (world.local.isHost) tick(dt)
    },
    1000,
    'hydra-sim'
  )
}

/** DEBUG helpers used by src/index.ts (host only). */
export const simDebug = {
  severHead(headId: number) {
    if (world.local.isHost) debug.severHead(headId)
  },
  giveEssence(playerId: string, element: BladeElement) {
    if (world.local.isHost) debug.giveEssence(playerId, element)
  },
  sealAll() {
    if (world.local.isHost) debug.sealAll()
  },
  exposeHeart() {
    if (world.local.isHost) debug.exposeHeart()
  },
  stompNow() {
    if (world.local.isHost) debug.stompNow()
  }
}
