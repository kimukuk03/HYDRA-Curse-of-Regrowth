// HYDRA - Phase 29, Agent E: VFX constants, the facts they rest on, and the sprite helpers shared by slash.ts,
// hitfx.ts, orbs.ts, world/fx.ts and attacks/index.ts.
//
// PHASE 30, VERIFIED IN THE EXPLORER (main agent): the ONLY sprite recipe that renders is PBR alpha-blend: `texture`
// with the PNG's own alpha, MTM_ALPHA_BLEND, emissive <= 0.85. The unlit recipe (setBasicMaterial with texture +
// alphaTexture) renders every sprite as a solid WHITE rectangle, so that branch is REMOVED from spriteMat(): no code
// path sets a basic material any more. `VFX.textured` is the single rollback switch (false = Phase 28 boxes).
// The notes on the Basic material below are kept as history only.
//
// ---------------------------------------------------------------------------------------------------------------
// SDK FACTS (read from node_modules/@dcl/ecs 7.35.0 typings + .agents/skills; NOT seen in the Explorer by me)
// ---------------------------------------------------------------------------------------------------------------
// * UNLIT EXISTS: Material.setBasicMaterial(e, { texture, alphaTexture, diffuseColor: Color4, alphaTest, castShadows }).
//   diffuseColor is the tint (multiplied with the texture). No lighting, no emissive -> a colour <= 1 is not HDR, so the
//   "translucent + emissive > 0.9 turns white" rule of the PBR path should not apply (UNVERIFIED in the Explorer).
//   advanced-rendering/SKILL.md: a Basic material alpha-BLENDS only when it has an `alphaTexture`; without one it is
//   opaque and `alphaTest` is never applied (transparent pixels show their RGB). Final alpha = texture.a x
//   diffuseColor.a x saturate(length(alphaTexture.rgb)): the mask is read from RGB BRIGHTNESS, not from its alpha.
//   -> every texture here is pure WHITE in RGB (also where alpha = 0) with the shape in alpha, and the SAME file is
//   passed as texture and alphaTexture: mask = 1 everywhere, alpha = the PNG's alpha, colour = the tint.
// * PBR: transparency = texture alpha x albedoColor alpha with an explicit transparencyMode (MTM_ALPHA_BLEND, or
//   MTM_ALPHA_TEST + alphaTest for a cutout). `alphaTexture` is deprecated on PBR and not bound. `emissiveTexture`
//   exists (its tiling / offset are ignored). VFX.unlit = false uses this path with emissive <= 0.85.
// * UV: TextureUnion.texture has offset / tiling / wrapMode / filterMode ("uv = offset + input_uv * tiling").
//   Tween.setTextureMove / setTextureMoveContinuous(entity, direction, speed) scroll it (needs wrapMode TWM_REPEAT).
//   NOT used: every texture here has soft borders (clamp), all motion is done with transforms.
// * MeshRenderer.setPlane(e, uvs?) takes explicit UVs (atlas frames possible). NOT used: the corner order could not
//   be checked offline, so each effect has its own small file with the default UVs (9 files, about 110 KB together).
//   A plane is two-sided; u runs along local +X, v along local +Y.
// * Billboard: BM_ALL / BM_Y / BM_X / BM_Z, optional targetEntity; it owns the entity's rotation (position / scale
//   stay mine). Used for glows, stars, puffs, rings at contact points and the orb beacon (BM_Y).
// * ParticleSystem EXISTS in 7.35.0 (texture, PSB_ADD blend, spriteSheet, bursts, cone / sphere emitters, world
//   simulation space). Budget per the skill: <= 8 emitters and 1000 live particles per scene on desktop. NOT used in
//   this pass (nothing here could be looked at before shipping); it is the obvious next step for embers and dust.
//
// ---------------------------------------------------------------------------------------------------------------
// BUILDING BLOCKS
// ---------------------------------------------------------------------------------------------------------------
//   plane      one textured plane (slash crescents, muzzle smear, floor rings)
//   streak     a parent with TWO crossed child planes that contain its local Z axis: it is scaled exactly like the old
//              box (w, w, length) and is visible from every side. Soft glow line / flame lick / lightning strip.
//   billboard  a plane that always faces the camera (glow, star, puff, burst)
// Materials are set at pool creation or when a pooled piece changes element / colour (cached per entity), never per
// frame. Nothing fades by alpha (that would be a material write): effects end by shrinking.
//
// ---------------------------------------------------------------------------------------------------------------
// WHAT EACH EFFECT SHOULD LOOK LIKE (compare with the Explorer; ~93 px per metre at 10 m, 52 px/m at 18 m)
// ---------------------------------------------------------------------------------------------------------------
// SLASHES (from the shooter: the BACK plane faces the camera; from the side / above: the TOP plane lies in the
// travel plane; both carry the same crescent, apex at the root origin):
//   plain   a crisp ivory crescent moon flying away, bright hard leading edge, short streaked feather behind it, a
//           whiter lens-shaped core on the apex, three thin soft speed lines trailing from apex and tips.
//           2.2 m wide x ~0.9 m plane (visible arc ~0.15 m thick): about 205 x 14 px at 10 m.
//   fire    a WIDE orange crescent (4.6 m, arc ~0.3 m thick) whose height breathes 14 times a second, a yellow core,
//           two flame licks standing up out of the arc and two streaming back behind it, all re-rolled with the
//           flicker: a rolling wall of flame. About 430 x 30 px + licks up to 1.5 m at 10 m.
//   frost   a thin pale-cyan vertical crescent (1.4 m), white core, a small crystal glint on the apex, TWO fainter,
//           smaller copies of the crescent following 0.55 m and 1.2 m behind (after-images) and one hair-thin
//           3.6 m line: glassy and fast.
//   storm   no crescent: a jagged violet-white bolt lying across the travel direction, re-drawn (mirrored, tilted,
//           resized) 30 times a second, with two shorter branches at random angles that wink in and out, a small
//           hot glow in the middle and a star on one end.
//   impact  the wave stops, stretches sideways and thins to nothing in 0.17 s (the contact flash carries the hit).
// HIT (contact point, facing the camera): frame 1 a white four-point star (~2.4 m across the rays, hot centre
//   ~0.3 m) + a soft glow in the blade's colour + three soft rays; a burst behind it by element (plain / fire: a
//   shock ring opening to ~1.6 / 2.9 m; frost: an ice-crystal burst; storm: a violet jagged star); the flying
//   shards are soft glowing darts (plain), small flame licks (fire, they rise), four-point glints (frost) and
//   bolt pieces (storm). Dark scale chips stay solid debris. All gone in 0.22 s (shards up to 0.55 s).
// FOCUS bracket: unchanged (four crisp opaque bars: it is a UI shape). INTERRUPT: a pale soft-ended X + a pale ring
//   opening + grey puff. SEVER: a 5 m white line with feathered ends (hot centre), a star at the cut, the element
//   gushing out as soft streaks, a dark red puff; the head lands in two dust puffs + a dust ring.
// MUZZLE: a soft line leaving the blade + a crescent smear in the swing plane (0.07 s).
// CHAIN ARC: five jagged bolt strips end to end, re-jittered every 55 ms.
// ORB: a soft aura in the element colour (pulses, swells when aimed), the small opaque pearl in the middle, a
//   sprite turning inside the aura (fire: a flame that flickers upright; frost: the crystal burst turning slowly;
//   storm: a bolt that jumps to a new angle ~12 times a second), the four orbiting pieces as flame licks / glints /
//   bolt pieces, a soft vertical beam (camera-facing) instead of the needle, a thin ring on the floor.
//   ABSORB STREAM: 12 soft motes (every third a star) spiralling from the orb into the sword hand, growing with
//   the progress.
//   PHASE 32 (Agent O; NOT seen in the Explorer): the loose orb is a layered sculpture per element, the stream has two
//   ribbons, the completion is a flat ring + star + rising motes + a flare along the blade: see tuning.ts ORB
//   "A PIECE OF THE BOSS'S POWER", ABSORB "AN AWAKENING IN ONE SECOND", SWORD flare / livingEdge. Hues: VFX.essenceHue.
// SEAL: the 8 gold bars close and snap as before (the readable shape), now inside a flat gold ring that snaps with
//   them; on the snap a grey stone ring rolls outwards (the petrify pulse), a grey puff rises, a gold star marks the
//   cut curse; the neck's element light falls out as soft streaks. SPLIT: motes are soft glows pulled in; the
//   burst is a glow + ring in the head's colour and two forking soft jets.
// WORLD BEATS: glows / motes / jets / bars are soft sprites instead of spheres and boxes; footfalls and landings
//   add a brown dust puff; victory adds gold stars and a gold ring at the heart; overload a red ring per head.
import { engine, Entity, Transform, MeshRenderer, Material, MaterialTransparencyMode, Billboard, BillboardMode } from '@dcl/sdk/ecs'
import { Vector3, Quaternion, Color3, Color4, HIDE, elementColor3 } from '../shared/kit'
import type { BladeElement } from '../shared/types'

export const VFX = {
  /**
   * Phase 32 (Agent O): the essence orbs, the absorb stream / completion beat, the blade flare and the heal use these
   * SATURATED hues instead of ELEMENT_COLOR (the pale frost / storm colours washed out to white in the Explorer).
   * essenceSaturate false = ELEMENT_COLOR everywhere again (Phase 31).
   */
  essenceSaturate: true,
  essenceHue: { none: [0.85, 0.9, 1], fire: [1, 0.34, 0.05], ice: [0.2, 0.68, 1], lightning: [0.6, 0.28, 1] } as Record<string, number[]>,
  /**
   * MASTER SWITCH. true = textured sprites (this file); false = the Phase 28 opaque boxes / spheres everywhere
   * (nothing of the new look is created). The ONLY rollback switch of the sprite look.
   */
  textured: true,
  /** DEAD FLAG, kept so nothing that reads it breaks: the basic-material branch is gone, sprites are always PBR. */
  unlit: false,
  /** Emissive of every sprite. Hard-capped at 0.85 in spriteMat (translucent + more = white in the Explorer). */
  pbrEmissive: 0.85,
  /** Unused since the unlit branch was removed. */
  tintGain: 1,
  dir: 'assets/textures/vfx/',

  slash: {
    /** Back plane height = (bow + height * backThick) / 0.6 (the crescent spans 60 % of its texture). */
    backThick: 1.5,
    /** Alpha of the back / top crescent planes. */
    backAlpha: 1,
    topAlpha: 0.9,
    /** Hot core lens on the apex: fraction of the width / multiple of the style height. */
    coreWide: 0.62,
    coreHigh: 1.0,
    /** On impact the planes stretch sideways at this rate (1/s) while they thin away. */
    breakStretch: 5
  },
  hit: {
    /** Life of star / glow / burst (s). The three rays keep FX.raySeconds. */
    seconds: 0.22,
    /** Diameters as multiples of FX.coreSize x style size: star (ray tip to ray tip), glow, burst at full size. */
    star: 3.2,
    glow: 2.4,
    burst: 2.1,
    /** Width factor of the soft rays / shards / chain arcs relative to the old box thickness. */
    rayWide: 3.2,
    shardWide: 2.4,
    arcWide: 6,
    muzzleWide: 3.5,
    /** Muzzle crescent smear: width as a multiple of FX.muzzle[el].flare (was 1.7: 2.2 m of pale crescent 3 m from the camera), and its alpha. */
    muzzleFlare: 1.15,
    muzzleAlpha: 0.75
  },
  orb: {
    /** Aura diameter as a multiple of ORB.haloSize; inner sprite as a multiple of the core size. */
    aura: 1.5,
    inner: 2.3,
    beamWide: 6,
    bitWide: 2.6,
    /** Stream motes are this many times the old box size. */
    mote: 3.2
  },
  world: {
    /** Width factor of cut lines / X bars and of jet streaks relative to the old box thickness. */
    barWide: 4,
    jetWide: 2.6,
    /** Motes / glows relative to the old sphere diameter. */
    mote: 2.6,
    glow: 1.5,
    /** Matte streaks (stone, dust: emissive < 0.5 in the old code) are darkened by this (a sprite is always emissive). */
    matte: 0.55,
    puffs: 14,
    /** Flat ring sprites. Phase 30: every ground ring of world/fx.ts uses one (was 6: only drop / seal / split rings). */
    discs: 14
  }
}

export type TexName = 'streak' | 'crescent' | 'flame' | 'glow' | 'spark' | 'smoke' | 'frost' | 'arc' | 'ring'

type Tex = ReturnType<typeof Material.Texture.Common>
const texCache: Partial<Record<TexName, Tex>> = {}
function tex(name: TexName): Tex {
  let t = texCache[name]
  if (!t) {
    t = Material.Texture.Common({ src: `${VFX.dir}${name}.png` })
    texCache[name] = t
  }
  return t
}

/** What each entity is painted with right now: a repeated call with the same look writes nothing. */
const painted = new Map<Entity, string>()

/** Textured, tinted, alpha-blended material on ONE plane entity. Call on creation / element change only. */
export function spriteMat(e: Entity, name: TexName, c: Color3, alpha = 1, dim = 1) {
  const g = dim
  const key = `${name}|${Math.round(c.r * g * 255)}|${Math.round(c.g * g * 255)}|${Math.round(c.b * g * 255)}|${Math.round(alpha * 100)}`
  if (painted.get(e) === key) return
  painted.set(e, key)
  const t = tex(name)
  // the one recipe seen working in the Explorer: PBR, the PNG's own alpha, alpha-blend, emissive <= 0.85
  Material.setPbrMaterial(e, {
    texture: t,
    emissiveTexture: t,
    albedoColor: Color4.create(Math.min(1, c.r * g), Math.min(1, c.g * g), Math.min(1, c.b * g), Math.max(0, Math.min(1, alpha))),
    emissiveColor: Color3.create(Math.min(1, c.r * g), Math.min(1, c.g * g), Math.min(1, c.b * g)),
    emissiveIntensity: Math.min(VFX.pbrEmissive, 0.85),
    roughness: 1,
    metallic: 0,
    specularIntensity: 0,
    castShadows: false,
    transparencyMode: MaterialTransparencyMode.MTM_ALPHA_BLEND
  })
}

/** A hidden plane (optionally a child of `parent`: then it is hidden by its zero scale only). */
export function makePlane(parent?: Entity): Entity {
  const e = engine.addEntity()
  if (parent !== undefined) Transform.create(e, { parent, scale: Vector3.Zero() })
  else Transform.create(e, { position: HIDE, scale: Vector3.Zero() })
  MeshRenderer.setPlane(e)
  return e
}

/** A hidden camera-facing plane. `upright` = turns about Y only (beams, flames that must stand). */
export function makeBillboard(upright = false): Entity {
  const e = makePlane()
  Billboard.create(e, { billboardMode: upright ? BillboardMode.BM_Y : BillboardMode.BM_ALL })
  return e
}

const kids = new Map<Entity, Entity[]>()
const Q_XZ = Quaternion.fromEulerDegrees(90, 0, 0) // child +Y -> parent +Z, child X -> parent X
const Q_YZ = Quaternion.multiply(Quaternion.fromEulerDegrees(0, 0, 90), Quaternion.fromEulerDegrees(90, 0, 0)) // child +Y -> parent +Z, child X -> parent Y

/**
 * Drop-in for a box that is "long along local +Z": scale the returned parent (w, w, length) as before. Two crossed
 * planes `wide` times as wide as the box was thick (a soft texture needs the room). Texture v runs along +Z.
 */
export function makeStreak(wide: number): Entity {
  const p = engine.addEntity()
  Transform.create(p, { position: HIDE, scale: Vector3.Zero() })
  const a = engine.addEntity()
  Transform.create(a, { parent: p, rotation: Q_XZ, scale: Vector3.create(wide, 1, 1) })
  MeshRenderer.setPlane(a)
  const b = engine.addEntity()
  Transform.create(b, { parent: p, rotation: Q_YZ, scale: Vector3.create(wide, 1, 1) })
  MeshRenderer.setPlane(b)
  kids.set(p, [a, b])
  return p
}

export function isStreak(e: Entity): boolean {
  return kids.has(e)
}

/** Paints a plane / billboard, or both planes of a streak. */
export function paint(e: Entity, name: TexName, c: Color3, alpha = 1, dim = 1) {
  const k = kids.get(e)
  // a streak painted with the round glow would be bright only in its middle quarter: it gets the line texture
  if (k) for (const x of k) spriteMat(x, name === 'glow' ? 'streak' : name, c, alpha, dim)
  else spriteMat(e, name, c, alpha, dim)
}

/** Phase 32: the saturated hue of an essence (see VFX.essenceSaturate). */
export function essenceColor(el: BladeElement): Color3 {
  if (!VFX.essenceSaturate) return elementColor3(el)
  const h = VFX.essenceHue[el] ?? VFX.essenceHue.none
  return Color3.create(h[0], h[1], h[2])
}

/** Colour pushed towards white by `w` (0..1). */
export function whitened(c: Color3, w: number): Color3 {
  return Color3.create(c.r + (1 - c.r) * w, c.g + (1 - c.g) * w, c.b + (1 - c.b) * w)
}
