# HYDRA: Curse of Regrowth - asset credits

Every asset in this scene was made for this project by scripts in this repository. No external models, sounds,
textures or fonts were downloaded.

## Arena

| Asset | Made by |
|---|---|
| `assets/models/arena/arena_floor.glb` (ground, paving rings, ritual runes, element sigils, dais) | `modeling/scripts/arena_build.py` (Blender, headless, procedural mesh code) |
| `assets/models/arena/arena_walls.glb` (broken walls, columns, moon gate) | same script |
| `assets/models/arena/arena_props.glb` (cover slabs, braziers, rubble) | same script |
| `assets/scene/main.composite` | hand-written, places the three GLBs at the origin |

No image textures; flat PBR materials only. Colliders and lights are primitives created in
`src/world/arena.ts`. Phase 31: the gate's stone was darkened in the script (it was the brightest thing on screen)
and the six arena GLBs were re-exported; the sky's dawn at the end is code (`src/world/arena.ts`).

## Sound and music

All 76 files in `assets/sounds/hydra/*.mp3` (about 2.6 MB) are synthesized by `modeling/scripts/audio_hydra.py`
(numpy oscillators, noise, FFT filters, envelopes, convolution reverb; encoded with ffmpeg / libmp3lame).
No samples or recordings are used.

- Effects (61): slash_none, slash_fire, slash_ice, slash_lightning, hit_confirm, hit_heavy, bite_windup, bite_snap,
  tail_windup, tail_whoosh, body_step, neck_hit, head_hit, sever, head_thud,
  stump_writhe, regen_warn, split_grow, split_roar, seal, resist, orb_spawn, absorb_loop, absorb_done, deny,
  fire_breath, fire_bomb, fire_explode, ice_breath, ice_shard, ice_shatter, bolt_charge, bolt_fire, sky_warn,
  sky_strike, hydra_roar, hydra_hurt, danger, overload, heart_expose, heart_beat, heart_burst, player_hurt,
  player_down, respawn, ui_click, victory, defeat,
  windup_none, windup_fire, windup_ice, windup_lightning (stance wind-ups, as long as each blade's wind-up),
  hit_dull, interrupt, body_walk,
  roar_fire, roar_ice, roar_lightning (one voice per element), awaken, first_split, release (Phase 28),
  guard_block, stomp_roar, stomp_slam, stomp_wave (Phase 29 / 30),
  heart_seal_1, heart_seal_2, heart_seal_3, heart_resist, cut_fire, cut_ice, dawn (Phase 31: the heart rite, a
  projectile cut out of the air, the dawn of the finale)
- Music (4, D minor, 96 BPM): music_low (lobby / heart bed), music_mid (battle), music_high (battle, danger), 20 s
  loops; music_danger (unpitched heartbeat / drum layer for danger 2, 10 s loop, played on top by
  `src/world/audioDirector.ts`). The victory theme is the effect `victory`.
- Levels: every file is loudness-matched by the same script (short-term loudness per tier, see `TIERS` in the script).
  The script also prints a spectrum / envelope analysis per file (centroid, band shares, loudest instant, crest).

## Effects and UI

World effects (`src/world/fx.ts`) and the screen UI (`src/ui/`) are code only: engine primitives and text, no
image assets. The UI uses the engine's built-in serif and sans-serif faces (no font files); its frames, dividers and
the element icons (flame, crystal, bolt) are drawn from plain rectangles in `src/ui/index.tsx`.

## Thumbnail / cover art and screenshots

`assets/images/hydra_threeq_title_1280x720.jpg` (and the itch.io cover) is a render of the game's own GLBs, posed by the
game's own pose math, made by `modeling/scripts/thumbnail_render.py` (Blender 5.3, EEVEE) and lettered by
`modeling/scripts/thumbnail_title.ps1` (system font Palatino Linotype). Its lighting and sky are key-art lighting, not
the in-game look. `docs/screenshots/*` are captures of the running scene (two are cropped). No stock art, no AI-generated images.

## Player sword emotes

The 14 files `assets/animations/hydra_*_emote.glb` (the 13 sword clips below and hydra_absorb) are our own animation clips, keyed by
`modeling/scripts/player_emotes.py` (headless Blender 5.3) on the official Decentraland avatar rig:

- Rig: `Avatar_File.blend` (Rig 1.0) from the Decentraland Tools Blender add-on,
  https://github.com/decentraland/dcl-blender-toolkit/blob/main/assets/Avatar_File.blend
  (downloaded 2026-11-30 from https://raw.githubusercontent.com/decentraland/dcl-blender-toolkit/main/assets/Avatar_File.blend).
  Copyright 2024-present Decentraland Foundation; the repository is dual-licensed GPL-3.0-or-later (as a Blender
  extension) / Apache-2.0 (all other uses) per its `LICENSE` file; used here under Apache-2.0.
  The copy linked from the Decentraland docs (github.com/decentraland/docs, a repository without a licence file) was
  NOT used.
- The rig file itself is not shipped: it is kept outside the repository and the deployed scene, like the editable Blender file
  made from it. Each exported GLB holds only
  the armature node, the 62 deform bones of that rig (names and rest transforms, which every Decentraland emote
  must match) and one animation clip made by us; no mesh, no texture, no control bones.
- Clips: plain_cut_lr, plain_cut_rl, plain_rise, plain_down (0.533 s, strike at 0.200 s); fire_sweep_lr,
  fire_sweep_rl, fire_chop (0.933 s, strike at 0.500 s); frost_thrust, frost_cut, frost_draw (0.367 s, strike at
  0.133 s); storm_snap, storm_reverse, storm_chop (0.300 s, strike at 0.067 s). 30 fps. Phase 32: all clips are full-body techniques (coil, step, strike, follow-through) and play without a mask when the player stands still.
- The fallback emotes (`swingWeaponOneHand`, `swingWeaponTwoHands`, `punch`) are built into the Decentraland
  Explorer and are played by name; nothing of them is shipped.

## Effect textures and models

- Effect textures in `assets/textures/vfx` (white shapes in alpha) are generated by `modeling/scripts/vfx_textures.py`.
- All hydra models (`assets/models/hydra`) are generated by `modeling/scripts/hydra_build.py`.
