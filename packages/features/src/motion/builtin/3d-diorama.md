# 3D Diorama

Cinematic 3D: one small miniature world in three.js that the camera flies through, matte gold objects with neon outlines whose colour carries meaning, bloom-like glow, depth, dust and grain, a title that reveals letter by letter, glass chips with live numbers.

## The world

- **One world** for the whole graphic: the moments are camera moves inside it, not new scenes. Build it from what is being said (the web as a counter of glowing pages, a gold figure as the worker, a server tower, a laptop).
- **Look**: dark warm amber. Background #0b0603, exponential fog (#160b05, density about 0.038), a reflective dark floor with a faint grid, a few hundred slow dust points with additive blending.
- **Materials**: matte gold (`MeshStandardMaterial`, colour #c98a3c, metalness 0.9, roughness 0.3); a warm key light from above with shadows; small pendant lights.
- **Neon outlines** around key objects (`LineSegments` of `EdgesGeometry`, `toneMapped: false`, colour pushed bright so it glows). Colour is meaning: orange #ff8a1f working, red #ff3b30 cost or bad, green #34d399 good. An outline changes colour on the word that changes it.
- **Glow and grain** from the page: a soft radial vignette and fine grain over the canvas, a few thin diagonal light streaks.

## Camera

- Keyframes of position and target, eased in and out; always moving.
- A turn in the story ("But…") is a freeze, then a fast camera whip (with CSS blur on the canvas during it) to the answer.
- Keep the hero object whole in frame.

## Titles and chips (HTML over the canvas)

- At most one short title: two lines, letters revealing 30 ms apart over 0.22 s (opacity, 14 px blur, 18 px rise). Line 1 in a cream gradient (#fff3dc to #e8c48a), line 2 in a status colour. Inter 600.
- Dark glass chips (#120a05 at 70 %, blur, 1 px warm rim) that pop from a dot into a pill, then their text fades in; a chip carries one live number (pages counting, a cost climbing).

## Minimal text

The narration carries the words: show things, not sentences. One title at most, never restating each line; chips hold numbers.

## Layout

- 16:9: the world fills the frame; the title sits lower left.
- 9:16: the subject sits in the upper half; the title above the middle.
