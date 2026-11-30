// HYDRA net - engine adapter: plugs the protocol (core.ts) into the scene's MessageBus. See MULTIPLAYER.md.
// Solo needs none of this: a lone client is the host from the first frame and nothing waits for the network.
import { engine } from '@dcl/sdk/ecs'
import { MessageBus } from '@dcl/sdk/message-bus'
import { onLeaveScene } from '@dcl/sdk/src/players'
import { DEBUG } from '../shared/config'
import { createNet } from './core'
import type { Incoming, NetCore, NetStatus, NetTransport } from './core'

const TOPIC = 'hydra'
const INBOX_MAX = 400

let net: NetCore | undefined

export function initNet() {
  if (net) return
  const inbox: Incoming[] = []
  let bus: MessageBus | undefined
  try {
    bus = new MessageBus()
    // MessageBus.emit() also calls the local listeners (sender 'self'): that copy is dropped here, and core.ts
    // additionally ignores anything that carries my own id, in case an Explorer echoes over the wire.
    bus.on(TOPIC, (payload: unknown, sender: string) => {
      if (sender === 'self') return
      if (inbox.length < INBOX_MAX) inbox.push({ msg: payload, sender })
    })
  } catch (err) {
    console.error('[net] MessageBus unavailable, playing solo', err)
  }
  const transport: NetTransport = {
    send(msg) {
      try {
        bus?.emit(TOPIC, msg)
      } catch (err) {
        if (DEBUG) console.error('[net] emit failed', err)
      }
    },
    recv() {
      return inbox.length ? inbox.splice(0, inbox.length) : inbox
    }
  }
  const core = createNet(transport, { log: DEBUG ? (...a: unknown[]) => console.log(...a) : undefined })
  net = core

  try {
    // fires when a remote avatar disappears: the host then waits 1.5 s instead of 4 s for a sign of life
    onLeaveScene((userId: string) => core.leaveHint((userId ?? '').toLowerCase()))
  } catch (err) {
    console.error('[net] onLeaveScene unavailable', err)
  }

  // priority 2: before the sim and everything that reads the world this frame
  // one console line whenever my role, my host or the number of clients changes (rare): the only way to see, in a
  // release build, whether two clients really hear each other
  let lastLine = ''
  engine.addSystem(
    (dt: number) => {
      core.tick(dt)
      const st = core.stats
      const line = `role=${st.role} host=${st.hostId.slice(-6) || '-'} clients=${st.peers} synced=${st.synced}`
      if (line !== lastLine) {
        lastLine = line
        console.log(`[hydra-net] ${line}`)
      }
    },
    2,
    'hydra-net'
  )
  ;(globalThis as any).__hydraNet = core
}

/** Live counters (role, host, peers, bytes...) for a debug line or the console. */
export function netStatus(): NetStatus | undefined {
  return net?.stats
}

/** One short line for a debug HUD. */
export function netStatusLine(): string {
  const s = net?.stats
  if (!s) return 'net off'
  return `${s.role} host=${s.hostId.slice(-4)} peers=${s.peers} snap^${s.snapshotsSent} v${s.snapshotsApplied} max=${s.maxSnapshotChars}ch retry=${s.intentsRetried}`
}
