# HYDRA multiplayer (experimental co-op, up to 4 players, no server)

One client is the **host** and runs the rules (`src/sim`). The others mirror its state and send it their intents.
A lone player is the host from the first frame and never waits for the network: if comms never connect, the game
plays exactly as a solo game.

Code: `src/net/core.ts` (protocol, engine-free), `src/net/codec.ts` (wire format), `src/net/index.ts` (MessageBus
adapter, `initNet()`). Test: `.tools/net-test.ts` + `.tools/net-test-client.ts`, runner `.tools/out/net/run.sh`.

> **Solo is the recommended way to play; co-op is experimental.** The node tests named below are local work files and
> not part of the public repository.
>
> **Status: never run with two real clients.** Everything below "How it works" is verified only in a node test
> that replaces the network with an in-memory bus. That test proves the protocol logic and the wire format. It
> proves nothing about the real transport (whether two Explorers exchange `comms` messages at all in the local
> preview, real latency, real message size limits, real loss). The two-client steps at the end are the real test,
> and nobody has done them yet.

## What the SDK really does (read in `node_modules/@dcl/sdk` 7.35.0)

| Question | Finding | Where |
| --- | --- | --- |
| Does `MessageBus.emit` come back to the sender? | Yes, locally and synchronously, with `sender === 'self'` (it calls `onCommsMessage.notifyObservers` itself). Whether an Explorer also echoes over the wire cannot be seen in the SDK. We drop `'self'` and anything carrying our own id. | `message-bus.js` `emit()` |
| How is a message sent? | `JSON.stringify({message, payload})` to `~system/CommunicationsController.send`. One message at a time: the next one leaves when the previous promise settles (an internal queue). | `message-bus.js` `flush()` |
| How does it arrive? | As a `comms` event `{sender, message}` polled after every engine update; **every** `bus.on()` listener `JSON.parse`s **every** comms message. We use one topic and one listener. | `observables.js` `pollEvents`, `message-bus.js` `on()` |
| Is the sender known on receive? | A `sender` string is passed to the callback. Its format (wallet address? case?) is decided by the Explorer and is not verifiable from the SDK, so peers are identified by the id inside the payload (`world.local.id`, the same id the rest of the game uses). | `observables.d.ts` `comms` |
| Size limit? | None in the SDK for string messages. The SDK's own binary sync cuts its packets at `LIVEKIT_MAX_SIZE = 12` KB. We stay far below: messages over 6000 characters are cut into 4500-character pieces and glued together on arrival. | `@dcl/ecs/dist/systems/crdt/index.js` |
| Ordering, reliability? | Nothing is promised: no ack, no retry, no sequence number, and the class is marked `@deprecated`. We treat it as lossy and unordered. | `message-bus.d.ts` |
| Binary channel (`sendBinary`)? | Exists, but one call both sends and **drains** all incoming binary messages, and `@dcl/sdk/network` (syncEntity) polls it as soon as it is imported. Two readers would steal each other's packets, so we do not use it. | `network/message-bus-sync.js` |
| Player left? | `onLeaveScene(userId)` fires when a remote avatar's `AvatarBase` disappears (and for the local player when stepping off the parcels). We use it only as a hint that shortens the timeout. | `src/players/index.ts` |

Not verifiable without running two clients: whether the web (Bevy) client and the desktop client exchange `comms`
messages with each other in the local preview. That is the first thing to look at in the two-client test.

## How it works

**Presence.** Every client says hello once per second: id, a random epoch, "I am host / I am not", and its host
claim. A peer that is silent for 4 s is gone (1.5 s after `onLeaveScene` named it).

**Who is host.** Everybody starts as a host of their own (solo). When two hosts hear each other, the better claim
wins and the other one adopts its state: (1) a running fight beats a result screen beats the lobby, (2) the host
that has been host longer wins (wall-clock time of becoming host), (3) the lower id wins. A host stays host until it
disappears: a newcomer with a lower id does not take over. So walking into a running fight never resets it.

**Host hand-over.** No message from the host for 3 s: the remaining client with the lowest id takes over at once,
the next one would 1.2 s later, and so on. The new host continues from its mirrored world: same session id, same
head ids, same timers (they are absolute session times), same body yaw and body position (a walk in progress simply
continues along its curve), and its clock kept running while the host was silent. Since Phase 26
`HeadRecord.nextAttackAt` and `burnBy` are part of the shared state, so attack cooldowns and burn credit survive the
hand-over too. Since Phase 27 the same holds for the durability of every neck segment, the place of every cut
(`cutSeg / cutT / stump`), the focus streak, the interrupt stagger (`poise`, `noInterruptUntil`) and
`AttackRecord.interruptedAt`. Players the new host has not heard from within 4 s (the old host) are
reported to the sim as `leave`: their essence returns.

**Snapshots** (host, 5 per second, up to 10 while events happen, none at all while alone): session, body turn and
walk (`world.body`, 10 numbers), one short row per head, attacks, essences, players, the newest events, and acks
for received intents. Head geometry and everything that changes once (segment count and maximum durability, where
the neck was cut, drop position, sealed by...) travels separately, identified by a content hash: sent twice when it
changes, pushed to newcomers, and re-sent when a client says it misses it. Measured in the node test (Phase 27 sim)
with 7 heads and 4 clients: about 7.7 kB/s from the host, biggest packet 2.1 kB; a client sends about 1.1 kB/s.
Estimated, not measured, for 12 heads plus all trunks: about 4-5 kB per snapshot (packets over 6000 characters are
cut in pieces, see the table above).

**Neck segments and cuts (Phase 27).** The short per-snapshot row of a head carries the current durability of each
segment (`segHp`), because it changes with every hit: a single `0` while the head is undamaged (the client copies
`segMax`), otherwise one number per segment, rounded to 0.01 (a segment that is damaged but not cut never rounds
down to 0). The same row carries `focusSeg / focusCount / focusUntil / poise / noInterruptUntil`. `segCount`,
`segMax[]` and `cutSeg` are in the slow row next to `cutT` and `stump`. The host alone decides which segment is cut:
clients only send "my slash `slashId` hit segment `seg` of head N". Children are ordinary head records, created by
the host from the real stump, so every client gets the same ids, roots, directions and lengths.

**Body walk (Phase 27).** Exactly like the yaw: `bodyPos()` is computed on every client from the six synced walk
numbers (`x0, z0, x1, z1, m0, m1`) and its own session time. Node test with 33-100 ms delay: at most 0.2 m apart
in the middle of a 3.5 m / 2.4 s walk, identical once the walk is over; a client that becomes host mid-walk
continues the same curve.

**Body yaw.** Clients extrapolate nothing new: `bodyYaw()` is computed on every client from the four synced numbers
and its own session time. A client's session time runs about one network delay behind the host's, so during a turn
a client shows the same curve that much later (node test with 33-100 ms delay: at most 6 degrees apart in the middle
of an 80 degree / 1.8 s turn, about 10 degrees at the fastest point of the sim's own turns, identical once the turn
is over). Expect up to twice that on a real connection.

**Attacks.** The record (kind, `headId` including 0 = the body's tail sweep, target, seed, `start`, `windup`,
`active`, `recover`, and since Phase 27 `interruptedAt`) is copied unchanged; times are rounded to 1 ms, positions to 1 cm. Tail angle, bite lunge and
hazards derive from the record on every client, so they agree to the same network delay as above.

**Events** are delivered exactly once and in order: each one rides in three snapshots; a client that sees a hole
holds the later events back and asks for the missing ones (the host keeps the last 40); after 2 s it gives up and
skips. A late joiner takes the state and replays nothing. Events are plain objects: new ones (`bodyTurn`,
`bodyMove`, `attackInterrupted`) and new fields (`stumpResisted.need`, `headHit.seg / segHp / segMax / focus`,
`headSevered.seg / cutT`) need no codec change. The last events of a session that ends with a restart
(`essenceReturned{restart}`) are replayed on clients that followed that session.

**Intents** (client to host): `start`, `restart`, `join`, `hit`, `stumpHit`, `absorb`, `heartHit` are numbered per
sender and re-sent every 0.35 s until a snapshot acks them (8 tries or 6 s; nothing expires while the host is
silent). The host applies each number once. A `hit` also carries `seg` and `slashId` as plain fields; the sim uses
`(sender, slashId, head)` so that one slash damages one head once even if it arrives as two intents.
`playerState` is not retried, only the newest one counts. Acks are
visible to all clients, so a new host knows what the old one already applied. Sealing is decided only by the host:
a client sends `stumpHit`, the host answers with `stumpSealed` or `stumpResisted{reason, need}`.

**Clients** replace `world.session / body / heads / attacks / essences / players` in place (the `world` object and
`world.local` stay), and run `world.session.time` forward between snapshots.

**Wire format safety.** Every shared record type has its field list in `codec.ts` typed as
`Record<keyof T, 1>`: a field added to `src/shared/types.ts` breaks the type check there until it is given a place
in the row. A field that is listed but not encoded is caught by the node test's mirror comparison (host world
against every mirrored world, field by field, by name). Keys that are not in the contract at all still travel, in
a trailing "extras" object. `NET_VERSION` is 3 (Phase 27): a client running an older build is ignored (both then play solo).

### Essence ownership when a player disappears (reviewed for Phase 26)

Ownership lives in two places that must agree: `essence.ownerId` and `player.essenceId / element`. Only the host's
sim writes them, both in the same call, and both always travel in the same snapshot, so a client never sees half a
swap. The cases:

| Case | What happens |
| --- | --- |
| Player dies | The sim frees the orb (`essenceReturned{death}`); the player keeps a plain blade after respawning. |
| Player closes the window / loses the connection | 4 s of silence (1.5 s after `onLeaveScene`): the host's net layer injects `leave`; the sim frees the orb (`essenceReturned{leave}`), removes the record, `playerLeft`. |
| Swap accepted, player gone before the ack | The swap already happened on the host (old orb free, `essenceReturned{swap}`; new orb owned). Then the case above frees the new orb as well. Both orbs end up free, each event once. |
| Same, but the player was only cut off and comes back | While cut off it becomes host of its own stale copy and may hold an orb there. On reconnect the older host's world wins and replaces that copy: the returning player has no blade, no orb is owned twice, and it can absorb again. |
| Swap accepted, then host AND player vanish | The new host works from its mirror, which contains either the whole swap or none of it. Every player it does not hear within 4 s gets `leave`, so whichever orb the mirror says the player holds is freed, exactly once. |
| Player briefly silent (< 4 s), then back | Nothing was freed. Its unacked absorb is re-sent with the same number; the host recognises it and only repeats the ack. |
| Restart | The sim frees everything (`essenceReturned{restart}`) and the new session starts without orbs. |

### Phase 29 / 30 records: guard, TITAN STOMP, per-player scaling (code review only, see the status note)

Nothing new travels on a new channel: both are ordinary `AttackRecord`s in `world.attacks` (snapshot) plus the usual
`attackStart` event, and `codec.ts` knows both kinds (`KINDS` ends `..., 'guard', 'stomp'`; an older build without
them would decode the kind wrongly, so do not mix builds).

| Thing | Who decides | What is synced | What every client works out itself |
| --- | --- | --- | --- |
| **TITAN STOMP** (`kind 'stomp'`, `headId 0`) | Host: when it starts, `start / windup / active / recover`, `targetPos` (world point between the front feet at that moment). | The record, once, in the snapshot; `attackStart`. | The rear-up pose (`neckMath.stompLift`), the ring radius (`neckMath.stompWaveRadius` = `(time - start - windup - slamAt) * waveSpeed`), the ring visuals, the sounds (roar, slam, rumble: `world/audioDirector.ts`), the `JUMP THE SHOCKWAVE!` hint, and **the damage to its own player** (`attacks/hazards.ts`: does the ring pass my distance from `targetPos` between my last frame and this one while my feet are less than `jumpClear` above my ground?). |
| **Elemental guard** (`kind 'guard'`) | Host: reads each player's `aim` from the presence message (`playerState.aim`, sent at once when a wind-up starts or is cancelled) and may send a head of the same element into the slash path. | The record (`headId` = guarding head, `seed` = protected head, `targetPos` = where its head goes, `targetId` = the player it reacts to); `attackStart`. | The guarding pose, and whether a slash is actually blocked: the shooter's client tests its slash against the necks **as drawn there**; whatever it reports hitting, the host applies (to the guard head, with the brace multiplier, if that is what was hit). The `guard_block` clang plays on each client from `headHit` on a head that is up in a guard record. |
| **Head HP by player count** (`RULES.hpScaleByPlayers = [1, 1, 1.8, 2.5, 3.2]`) | Host: `session.playerCount` = joined players (capped at 4), recounted at session start and on every join / leave. | `session.playerCount`, `session.hpScale`; every head carries its own `segHp / segMax`. | Nothing. |

Consequences worth knowing:

- The stomp is **never interrupted** by players (it belongs to the body) and no head starts an attack while it runs,
  so its record is the only thing a client needs; a client that receives the record late simply sees a shorter
  wind-up (the roar is skipped when less than 0.5 s of it is left, the slam sound when it is more than 0.5 s late).
- `hpScale` is applied when a head (or a child head) is **created**. A player joining or leaving mid-fight changes
  the scale of heads that grow afterwards; heads that already exist keep their durability and their damage.
- `playerCount` counts **joined** players, including one who is down and waiting to respawn; a spectator who never
  pressed START / JOIN is not counted. (If the sim is changed to count only living players this paragraph and the
  test step must follow.)
- The guard cooldowns, the per-minute cap and the "next stomp is due at" time are private memory of the host's sim.
  After a hand-over the new host starts them fresh: a stomp or a guard may come a little earlier or later than the
  old host would have sent it. A stomp or guard that is already running continues from its record.

## Honest limits

- **Not tested with real clients** (see the status note at the top). The most likely surprises are in the
  transport: clients not hearing each other in one of the preview pairings, a `sender`/id mismatch, or message
  size.
- **Best effort transport.** Everything above is built on a channel that promises nothing. With 20 % packet loss the
  node test still converges, but a client can be up to about a second behind for a moment.
- **No anti-cheat.** The host believes the id written in a message, and a client that says "my slash hit head 3"
  is believed (the host only decides the damage). A modified client can cheat or impersonate. Fine for a jam
  co-op fight, not for anything competitive.
- **Latency for everybody but the host.** A client's hit shows its local spark at once, but damage, sever, orb
  ownership and seals happen when the host has answered: one round trip, typically 0.1-0.3 s, more on a retry.
  Two players absorbing the same orb: the host's own request always wins a tie.
- **Melee timing is tighter for clients than for the host.** A bite or tail sweep hits where the record says, at
  the record's time; each client checks its own player against it. A client sees the wind-up one network delay
  late and its position reaches the host a moment late (the host aims with it), so a client has slightly less
  time to dodge than the host. With the minimum tell of 0.7 s this should be fine on a normal connection; on a bad
  one clients will take hits that look unfair.
- **The shockwave is judged by each client for its own player, on its own clock.** The ring radius is a pure
  function of `session.time`, and a client's `session.time` is the host's last snapshot time run forward locally.
  Two windows therefore do not draw the ring at exactly the same radius at the same real instant: the difference is
  that client's clock error, usually well under 0.1 s = under 1 m at 9 m/s, more after a hitch or packet loss. Each
  player is hit or spared by the ring **they see**, with their own position and jump height, so it is fair to each
  player but an onlooker can see a friend "jump late and live" or "get hit by nothing". The host never re-checks:
  a client that reports no damage takes none (same trust model as every other hazard). One hit per stomp record
  and player is remembered locally, so a snapshot correction that moves `session.time` back across the crossing
  does not hit twice; the test is swept from the previous frame's time, so a forward jump does not skip it.
- **Guards are aimed at where a client's slash was going one network delay ago.** The host reads the aim from
  presence messages; for the host's own player the guard arrives on time, for a client it reacts 0.1-0.3 s later and
  may arrive too late to block (then the slash simply hits what it was aimed at). A guard seen late on a client can
  also look like it blocked a slash that the client had already counted as a hit on the other head: the client's
  own hit test decides.
- **Body yaw on a client lags by one network delay** during a turn (about 10 degrees at the fastest point in the
  node test, possibly 20 on a real connection); head geometry is body-local, so necks and their hit spheres lag by
  the same angle on that client until the turn ends. A client's slash that visibly hits a neck is still accepted:
  the host does not re-check positions.
- **Which segment was hit is the client's word.** A client maps its own slash to a segment using the neck as it
  sees it (one network delay behind during a turn or a walk: about 0.2 m / 10 degrees in the node test, more on a
  real connection), and the host believes the index. So on a moving hydra a client may damage the neighbouring
  segment of the one the host's player would have hit. Never two segments for one slash.
- **Ties are decided by arrival order at the host.** Two killing hits in the same host frame: the first one read
  severs (and gets `severedBy`), the second is ignored. Two different segments reaching 0 in the same frame: the
  neck is cut at the segment of the intent the host read first. Every client then shows that one cut; it is
  consistent, but not "fair" in any deeper sense.
- **Interrupting an attack is harder for clients.** The hit must reach the host before the strike begins. A client
  sees the wind-up one delay late and its hit travels one delay back, so the last 0.1-0.3 s of a wind-up that still
  looks open on a client is already too late. The player's own attack stance (wind-up, movement lock) is local and
  not synced at all; other players only see it through a cosmetic message, which may be lost.
- **Segment damage on a client appears after one round trip** (the durability arc and the crack look come from the
  host's snapshot, 0.1-0.3 s after the local spark).
- **Hand-over takes about 3 s** in which nothing is decided: hits fired in that time are kept and executed by the
  new host. An intent the old host applied in its very last moments, whose result no surviving client received, is
  executed again by the new host: nothing is lost, and nothing in the SHARED state counts twice (one exception on
  the client side: a client's own essence heal is applied from the event, so it is made idempotent locally per
  battle and element in `src/attacks/rewards.ts`; a `victory` event may reach a client twice in that case and
  only replays the finale). Sim memory that is not in the shared
  state is lost (the sim's memory of which `slashId` already hit which head, any private director state such as
  "how long has this player been behind me", burn-per-segment bookkeeping if the sim keeps it privately: the new
  host starts those from zero).
- **A host with a frozen but connected game** (a long hitch) stalls the fight for everyone until it is declared
  gone after 3 s.
- **Two fights that meet** (two players each started alone before their clients saw each other): one fight
  survives, the other player's progress is dropped and they continue in the surviving one. Which one survives is
  decided by "who was host first" using the PCs' wall clocks, so a badly wrong clock can pick the younger fight.
- **Same account in two windows** = the same id: the two windows ignore each other and both play solo.
- **Debug keys 1-4** (`src/index.ts`) only act on the host.
- Not built: `syncEntity` backup of the state, and more than about 4 players (it works, the head HP scale stops at 4).

## Node test (simulated network, NOT a multiplayer test)

```
sh .tools/out/net/run.sh             # the sim of this tree; optional: a number = another latency/loss seed, -v = net log
SIM=p26 sh .tools/out/net/run.sh     # regression: the Phase 26 sim (copy of the backup in .tools/out/net/p26) on the current contract
```

or by hand (the client imports the sim through the esbuild alias `hydra-sim`):

```
node node_modules/esbuild/bin/esbuild .tools/net-test-client.ts --bundle --format=cjs --alias:hydra-sim=./src/sim/core.ts --outfile=.tools/out/net/client.js
node node_modules/esbuild/bin/esbuild .tools/net-test.ts --bundle --platform=node --format=cjs --outfile=.tools/out/net/t.js
node .tools/out/net/t.js
```

Each simulated client is the same bundle loaded in its own `vm` context (own `world`, own real sim, own net layer)
on an in-memory bus with 1-3 frames of latency, reordering and optional loss. No Explorer, no MessageBus, no
rendering, no hazards (`src/attacks` is not loaded, so nobody takes damage).

Cases 1-9 (Phase 25): solo with a dead network; three clients arriving together; a client starting the fight; two
killing hits on one head; two absorbs of one orb (client/client and host/client); late join; 12 s of fighting at
20 % loss; the host vanishing at 20 % loss (timers, in-flight intent, the leaver's essence); two independent hosts
meeting.

Cases 10-17 (Phase 26, no loss):
- 10 restart from the result screen pressed by two clients at once: one new session, three fresh heads, no orbs,
  body yaw reset, `sessionStart` and `essenceReturned{restart}` once each.
- 11 mirror comparison in a running fight; every received event equals the host's event field by field.
- 12 body turn: yaw difference between host and clients during the turn, equality after it, a client that joins
  mid-turn, `bodyTurn` once. The turn is written into `world.body` by the test.
- 13 a `tailSweep` record with `headId 0` and a `bite` record: identical kind, target, seed and timing fields on
  all clients; removal propagates. Written by the test.
- 14 the same with whatever the sim itself produces when one player stands behind the hydra and one close in front
  (only with a Phase 26 sim).
- 15 cyclic sealing from clients: wrong element gives `stumpResisted{wrong, need}`, plain blade gives
  `{none, need}`, the element from `SEALED_BY` seals; once on every client.
- 16 essence return on death and on leave.
- 17 swap during disconnect, three ways (see the table above): window closed, cut off and back, host change at the
  same moment.

Cases 18-21 (Phase 27, no loss; host h8, clients j9 + k10):
- 18 fresh session: every head has `segCount = segHp.length = segMax.length` on every client, mirror comparison.
- 19 the real sim, with a bus on which every packet takes exactly one frame (so two clients' intents are provably
  applied in the same host tick; the test checks the tick number):
  a) two clients hit the same segment: each slash applied once, only that segment damaged; the same `slashId`
  sent again in a new intent does no second damage; b) two killing hits on the same segment: one sever at that
  segment, one orb; c) two different segments of one head reach 0 in the same tick: exactly one cut, at the
  segment the host read first, same `cutSeg / cutT` on every client, one orb; d) four late hits on the two
  severed heads: no hit event, no second sever, no second orb; e) `cutSeg / cutT / stump` identical everywhere and
  `stump = restPoint(head, cutT)`; f) after both stumps split: the same two children per head on every client
  (ids, root, dir, length, segments); g) whatever body walk the sim does in that time: `bodyMove` once per client,
  position difference while walking, equality at rest; h) two clients with fire blades hit a head during its
  wind-up until the sim interrupts it: `attackInterrupted` once per client, `interruptedAt` equal. g) and h)
  print a `note` instead of a result if the sim happens not to walk / not to allow an interrupt in the window.
  Only with a Phase 27 sim; with an older one the whole case prints `p26  skipped`.
- 20 the same record shapes written by the test into the host world (works with any sim): segment damage incl. a
  nearly cut segment, focus streak, poise; a cut neck; a SPLIT trunk with two children rooted at the stump; a
  3.5 m body walk (difference during, equality after, `bodyMove` once); an attack with `interruptedAt` 0 and then
  set; mirror comparison after each; every received event equal to the host's.
- 21 host hand-over: one neck cut and regenerating, another damaged, a SPLIT trunk with children, an interrupted
  attack, and an 8 s body walk in progress; the host is removed. The new host's heads, attacks and body record
  equal the old host's last state field by field; both remaining clients agree on the body position all the way
  and end at the target; then the real sim continues on the new host and the regrowth timer set by the old host
  fires at its time, with the children growing from the old host's cut.

**Last results (2026-11-30, Phase 27).** Against the sim of this tree, `src/sim/core.ts` as saved at 21:36
(Agent B's Phase 27 work, possibly still in progress at that moment; it bundled and ran): 92 checks, all ok, with
3 latency/loss seeds (and the 21:32 version with 6). In case 19 the sim itself walked the body and let the two clients break a wind-up.
Against the Phase 26 sim (`SIM=p26`, regression only): 78 ok; case 19 and the segment check of case 18 are
reported as `p26` (that sim has no segments) - they were NOT tested in that run. If `src/sim` changed after that
time, run the first command again before trusting this paragraph. Measured: host 7.7 kB/s with 7 heads and
4 clients at 20 % loss, biggest packet 2.1 kB.

What this test cannot show: anything about the real transport or the Explorers, hazards and damage to players
(`src/attacks`), what a turn or a bite looks like on screen, and real latency (the bus delays 33-100 ms).

## Test with two real clients (to be done by a person; about 10 minutes)

The desktop Explorer allows one window per account, so a second player needs one of these:

**A. Desktop + browser (quickest)**
1. `npm run start` and wait for the desktop client: this is player 1.
2. In a second terminal, same folder: `npx sdk-commands start --web` (or Creator Hub: Play Options, the
   **Web (Bevy)** row). A browser tab opens as player 2 (a guest is fine, it only has to be a different identity).

**B. Two desktop windows**
1. `npx sdk-commands start --multi-instance` (or Creator Hub: Play Options, hover **Desktop Client**, tick
   **Multi-Instance Preview**), then run it / press Play a second time.
2. Each window shows a login screen: sign in with a **different** wallet in each. The same wallet twice is the same
   player and nothing will sync.

**How to see the net state.** The scene prints one console line whenever it changes:
`[hydra-net] role=host host=ab12cd clients=2 synced=true` (roles: `solo`, `host`, `client`, `electing`). In the
console, `__hydraNet.stats` shows the counters. The player list in the HUD appears as soon as a second client is
heard.

**Steps and what must happen**
1. Window 1 alone: press START, fight a few seconds. Log: `role=solo clients=1`. It must feel exactly like solo.
2. Window 2 enters. Within about 2 s: log in window 1 `role=host clients=2`, in window 2
   `role=client clients=2 synced=true`; window 2 shows the running fight (same heads, stumps, orbs) and JOIN
   BATTLE; the player list shows in both. **If both stay `solo clients=1`, the clients do not hear each other:
   that is the transport, not the game. Try the other pairing (A or B) and write down which one failed.**
3. Both slash the same spot of the same neck: the damage look appears on THAT segment in both windows (a moment
   later in the window that did not strike); keep hitting it: the neck is cut there, the head falls once with the
   neck above the cut, and one orb appears, at the same place in both. Then cut another head low on the neck in
   one window and compare: the stump must be short in both windows, and the two children must grow from the same
   point with the same length.
3b. After a head is cut, slash the empty air where its neck was from the other window: nothing happens (no second
   orb, no hit marker).
3c. Body walk: both players stand far away (near the spawn) for a while. When the hydra takes its heavy steps
   toward you, it must end at the same place in both windows (compare its feet against the floor pattern).
3d. Interrupt: when a head winds up in front of player 1, player 2 hits its neck (a fire blade is easiest). Both
   windows show the recoil and droop at the same moment, and the attack does no damage in either. Note how often
   a hit that looked in time in the CLIENT window did not interrupt: that is the latency limit described above.
4. Both hold LMB on the same orb: one blade changes colour, the other window gets the deny feedback.
5. Body turn: player 2 walks behind the hydra and stays there. In BOTH windows the hydra sweeps its tail and / or
   turns to face player 2, at the same moment and to the same direction (compare where the heads point against
   the moon gate). The tail hits player 2 unless they jump.
6. Bite: stand close in front of a head in window 2. Both windows show the same head rearing back and lunging at
   the same ground point; a sidestep in window 2 avoids the damage.
6b. TITAN STOMP (first one about 30 s into a fight, then every 30-40 s; both players alive, not in the opening):
   both windows must show the body rearing up at the same moment, hear the roar, and see the ring leave the same
   point between the front feet. Player 1 jumps over the ring, player 2 stays on the ground: only player 2 loses
   health, in both windows' player lists. Then swap roles. Also watch the OTHER player's avatar while the ring
   passes them and write down whether the ring you see reaches them when they react (that is the clock difference
   described under "Honest limits"). `JUMP THE SHOCKWAVE!` appears in both windows at the first stomp.
6c. Guard: three or more heads alive, player 2 (the client) takes an essence and slashes a head while another head
   of the blade's element is alive and free. Within a few tries a head throws itself into the path in BOTH windows,
   at the same place; `THE HEADS PROTECT EACH OTHER.` appears once per window. Note whether the guard arrives in
   time for the client's slashes as often as for the host's (expected: less often).
6d. Per-player scaling: note how many hits one original neck segment takes solo (fresh fight, one window). Start a
   new fight with both players joined (the HUD lists two names): the same segment must take clearly more hits
   (x1.8). A second window that is open but has NOT pressed JOIN BATTLE must not change it.
7. Cyclic seal from the client: in window 2 cut a child head and hit its stump with the wrong blade: `NEED ...`
   appears in window 2 only, the stump keeps regrowing in both. Take the needed element and hit again: the seal
   shows in both windows.
8. Player 2 dies while holding an orb: the orb floats again in both windows; after the respawn the blade is plain.
9. Restart: finish or lose the fight, press the restart button in window 2: both windows start the same new fight
   (three heads, no orbs, hydra facing the spawn).
10. Close window 1 (the host) in the middle of a fight: after about 3 s window 2 logs `role=solo` and carries on
    with the same heads, the same damage on each neck segment, stumps at the same heights, regrowth timers, body
    direction and body position; the leaver's orb floats again.
11. Open window 1 again: it logs `role=client` and joins the fight that window 2 now hosts.
12. Optional, swap during disconnect: player 2 holds an orb, starts absorbing another one and the window is
    closed right as the absorb completes. In window 1 both orbs must be floating free within about 5 s.

If something fails, the useful facts are: which pairing (A or B), the `[hydra-net]` lines of both windows, and
`__hydraNet.stats` of both.

## Phase 31 on the wire (code review + node test only; NOT run with two real clients)

| Thing | Who decides | What is synced | What every client works out itself |
| --- | --- | --- | --- |
| **Heart rite** (the heart needs one strike of each element) | Host: `heartHit` intent -> reads the striker's blade from its own `PlayerRecord`. | `session.heart` (mask: fire 1, frost 2, storm 4), `session.heartBy`; events `heartStruck` / `heartResisted`, and `victory` exactly once when the mask reaches 7. | The sigils, the HUD "n / 3", the effects. A late joiner reads the mask. |
| **Rite orbs** | Host: when the heart is exposed it deletes every loose orb and sets one essence per needed element in front of the heart (`headId 0`); a spare appears when all orbs of a needed element are carried for 6 s. | Ordinary `world.essences` records. | Drawing. Absorbing works like any orb (same race rules: the host decides who gets it). |
| **Essence heal** (the only heal) | Host: the first time a player absorbs each element in a battle. | `session.taken[playerId]` (mask), event `essenceAbsorbed { first, heal, awaken }`. | The absorbing client adds `heal` to its own player. Leaving and re-joining does not reset the record. |
| **Awakened slash** | Host: sets `PlayerRecord.awaken` on that first absorb; honours `hit.aw` once. | `PlayerRecord.awaken`, `headHit.awakened`. | The bigger slash is drawn by the shooter's client (others see it through the cosmetic slash message, which may be lost). |
| **Intercept** (a slash cuts a fire bomb / an ice shard) | The shooter's client detects it against what it draws and sends `intercept`; the host accepts the first one per projectile. | `AttackRecord.cut` (mask of lob indices), event `projectileCut`. | Each client skips cut projectiles in its own damage test and drawing. A cut that reaches the host after the bomb already landed on the victim's client changes nothing for the victim. |

Removed in Phase 31: the hidden damage reduction below 45 HP and every heal on cuts / seals / interrupts (they were
local to each client; nothing on the wire changed for them). `NET_VERSION` is 4: do not mix builds.

Head count (Phase 31b): there is no 12-head rule any more. The technical ceiling is 96 living heads alone and 48
with two or more joined players (`state.headCeiling()`): the snapshot of a 96-head hydra carries ~190 head records
and has never been sent over a real connection. At the ceiling a cut neck regrows as one head instead of two.
Intent ids now carry a per-run nonce, so a client that reloads and re-joins the same battle is not swallowed by
the host's duplicate filter (found by code review, not by a real test).

### Extra steps for the two-client test (add to the list above; about 5 more minutes)

13. Essence heal: player 2 loses some HP, then absorbs an element for the first time: `+20 HP` in window 2 only,
    once. Swap to another element and back: the element taken before gives nothing the second time. Leave the
    scene with window 2 and come back into the same fight: still nothing for an element taken before.
14. Awakened slash: right after such a first absorb, player 2's next slash is visibly bigger and its first hit
    takes clearly more off the segment (compare the segment pips in both windows). The slash after it is normal.
15. Intercept: a fire head lobs bombs at player 1; player 2 slashes a bomb in the air. In BOTH windows the bomb and
    its ground marker vanish and nobody is hurt; `ALLY SAVED!` if the banner made it in. Note how often a cut that
    looked in time in the CLIENT window still exploded in the host's window (latency).
16. Heart rite: seal every stump. In both windows three orbs stand in front of the heart and the HUD shows
    `0 / 3`. Player 1 strikes with one element (1 / 3 in both windows, that element's orb is gone in both), strikes
    again with the same element (nothing, a dull clank), player 2 sets the second seal, either sets the third:
    VICTORY once in both windows, the same clear time on both cards.
17. Heart rite, lock-out check: player 1 takes the orb of a needed element and walks away without striking. After
    about 6 s a spare orb of that element appears in front of the heart in both windows and player 2 can finish.
18. All heads on one player: player 2 stands still far away, player 1 keeps cutting. The heads should turn on
    player 1 (most attacks at player 1) but player 2 must still be attacked now and then; when player 2 starts
    cutting, some heads must turn to player 2 within a couple of seconds, without twitching back and forth.

## Phase 33
`NET_VERSION` 5: new attack kind `claw` (headId 0, seed & 2 = side), appended to the codec's kind list. Not tested with two real clients.

## Phase 34
Every head has its own attack clock on the host (records are unchanged on the wire). Dash: each client moves only its own player; a cosmetic message `dash {el, x, z}` draws it for the others. Not tested with two real clients.
