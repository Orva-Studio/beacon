# 2D Pop

Flat, very colourful 2D explainer graphics: starfields and bold flat backdrops, an orange pixel mascot that beams light onto things, white app tiles, toggles flipping on, chat boxes that type, cut-out ransom letters. Everything pops.

## The look

- **Backdrops** (one per graphic; a change of backdrop reads as a new idea):
  - `space` (the default): navy #0b0d1e to violet #2a1a5e, soft coloured glows, small twinkling stars placed by a seeded generator;
  - `orange`: a flat warm gradient #ff7a1a to #ff4d1a;
  - `ink`: charcoal #16171c with a faint dot grid;
  - `paper`: red halftone paper #d8322b, usually under a black band with a torn white edge.
- **Mascot**: a small blocky orange pixel robot (draw it as a grid of squares, about 12×12 cells, an original design, not a real product's mascot or a game sprite). It is the "agent": it projects a soft translucent cone of light or a laser line onto whatever it is reading, peeks over boxes and blinks.
- **UI pieces**:
  - white rounded app tiles (22 px radius) with a simple coloured glyph;
  - dark panels (#1b1d29) with rows and pill toggles (grey #3a3d4a off, green #34c759 on);
  - white cards with dark text;
  - a monospace cost counter ("$0.00");
  - a yellow highlighter sweep (#ffe14d) across a phrase;
  - round emoji avatars in a row;
  - ransom-note letters: each letter its own cut-out scrap of paper, a different colour, font and slight rotation.
- **Type**: Inter (600–800) for UI, a monospace for counters and code. Flat colours, no gradients on the UI itself.

## Motion

- Everything **pops**: scale from 0 with an overshoot (back-out), staggered 50–150 ms.
- The camera barely moves: a slow zoom from 1 to 1.05 over the graphic.
- Beams pulse slightly. Things that happen carry the moment: a toggle flipping, text typing, a laser moving down a column, a highlight sweeping.
- Something is on screen and moving from the first frame.

## Minimal text

- No headlines or captions in the graphic: the narration says it.
- Text appears only as UI content (a typed prompt, a name in a toggle row, a quoted comment, a price) or as one big ransom-letter word for a title moment.
- Names and handles that aren't the point are grey bars.

## Layout

- 16:9: tiles and panels spread in a grid or row; the mascot sits at one side beaming across.
- 9:16: stack the UI in the upper two thirds, the mascot above or beside it.
