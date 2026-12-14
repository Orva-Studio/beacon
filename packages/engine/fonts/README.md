# Fonts Beacon ships

The renderer registers every `.ttf`/`.otf` here for its own process (`beacon-render`'s `text.rs`), so captions and
callouts look the same on any Mac. Each is under the SIL Open Font License (Instrument Serif's `OFL.txt`, Inter's `OFL-Inter.txt`), which allows bundling.
Motion graphics' pages embed one they use by name (WebKit and Chromium draw them in a process of their own).

| Font | From | Commit | SHA-256 |
|---|---|---|---|
| InstrumentSerif-Regular.ttf | google/fonts `ofl/instrumentserif` | 0b58fb370093f9a9f4ff785d94405710b79de67c | 498efd461f6ddfcb7a111bf9a565709d2085d48201d501ead960d93e84ffbb88 |
| InstrumentSerif-Italic.ttf | google/fonts `ofl/instrumentserif` | 0b58fb370093f9a9f4ff785d94405710b79de67c | 08939b8bdf534afec24ae0ef5e03f948940cd9a8fe08e7fecbad040e62327385 |
| Inter.ttf (`Inter[opsz,wght].ttf`, variable: weights 100–900) | google/fonts `ofl/inter` | 0b58fb370093f9a9f4ff785d94405710b79de67c | 29160a80ff49ddcab2c97711247e08b1fab27a484a329ce8b813d820dc559031 |
| Inter-Italic.ttf (`Inter-Italic[opsz,wght].ttf`) | google/fonts `ofl/inter` | 0b58fb370093f9a9f4ff785d94405710b79de67c | acd98e64795781b2058f07b18475e0ecee2a0fe2b42a49e2f9e37d0d6bf66ce6 |
