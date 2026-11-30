// HYDRA - local rewards. Phase 31: the ONLY heal in the game is the essence heal. The host decides it
// (essenceAbsorbed.heal = BAL.essenceHeal on a player's FIRST absorb of each element in a battle, else 0) and every
// client applies it to its own player. No heal on cuts / seals / interrupts and no hidden low-HP factor any more.
import { world, onEvent } from '../shared/state'
import { healLocal } from '../shared/kit'

// Applied once per battle and element on THIS client, whatever the host says: a host hand-over that rolls the shared
// state back by one snapshot can announce the same "first" absorb a second time.
let healedSid = -1
const healed: Record<string, true> = {}

export function initRewards() {
  onEvent('essenceAbsorbed', (e) => {
    if (!(e.heal > 0) || e.by !== world.local.id || !world.local.joined || !world.local.alive) return
    if (e.sid !== healedSid) {
      healedSid = e.sid
      for (const k in healed) delete healed[k]
    }
    if (healed[e.element]) return
    healed[e.element] = true
    healLocal(e.heal)
  })
}