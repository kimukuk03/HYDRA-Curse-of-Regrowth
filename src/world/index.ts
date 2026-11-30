// HYDRA - world module (Agent E): arena (colliders, lights, curse stones), event fx, audio direction.
import { initArena } from './arena'
import { initWorldFx } from './fx'

import { initAudioDirector } from './audioDirector'
import { initRite } from './rite'

export function initWorld() {
  initArena()
  initWorldFx()
  initAudioDirector()
  // Phase 31: floor sigils of the heart rite, embers of the finale. Fail soft: the fight does not need them.
  try {
    initRite()
  } catch (err) {
    console.error('[hydra] rite staging failed to start', err)
  }
}
