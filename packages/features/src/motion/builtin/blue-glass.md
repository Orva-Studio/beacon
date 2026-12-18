# Blue Glass

Flashy 2.5D tech graphics on a deep blue field: dark app cards receding in depth under a drifting camera, frosted-glass cards, glossy white icons, giant numerals that count up.

## The look

- **Field**: a vertical gradient from deep navy #0b1a4f at the top to near-black blue #030820 at the bottom, a soft radial glow from the top, a deeper pool at the bottom, light film grain, a vignette and a slow diagonal sheen. Never flat: the field itself drifts slightly.
- **Depth**: every element sits in a 3D space (x, y, z) seen through a 1400 px perspective by a camera that is always moving (a slow truck, dolly or tilt), so no frame is still. Things further from the focus plane are blurred by their distance (CSS `filter: blur()` growing with depth).
- **Pieces**:
  - dark app cards (#0d1330, 24 px radius) with a traffic-light bar and simple UI inside;
  - frosted glass cards: `backdrop-filter: blur(24px)`, a translucent white fill (8–12 %), a 1.5 px white rim at 25 % and a soft inner highlight at the top;
  - glossy white squircle icons (rounded 28 %, a subtle top highlight, a soft shadow) with a simple glyph or a product's initial;
  - glass pills with a white numbered dot;
  - giant numerals: weight 600, tight tracking (-0.04em), white;
  - SVG rings and lines that draw themselves.
- **Type**: Inter (weights 500–600), white or white at 70 %. No other colours for text.

## Motion

- Things land already moving: they rise out of depth with ease-out-quint, pop in with a soft overshoot (back-out), or resolve out of blur.
- Numbers count up (formatted with thousands separators) and a "+" or "×" lands last.
- Stagger arrivals by 80–150 ms; nothing fades in from nothing on a still frame.
- From the first frame something is on screen and moving: never open on an empty field.

## Minimal text

The narration carries the words, so a graphic shows things, not sentences:

- No titles or headlines restating what is said.
- Only text that is the content: a number ("37×", "1,300+"), a product name under its icon, a short command, a one- or two-word label on a stat ("faster").
- Prefer a struck-out card, a counter, an icon or a cursor to a caption.

## Layout

- 16:9: the composition spreads across the width; a row of icons or cards pans with the camera as each lands.
- 9:16: stack vertically and keep the subject in the upper two thirds; giant numerals can fill the width.
