/**
 * Beacon's own overlay videos, generated for Orva (Seedance 2.5, 2026-12-07) and published as the `overlays-1`
 * release's assets: each downloaded the first time it is used (a resource, checked by its hash), then added to the
 * project's Media Bin like the user's own. How each is laid on and where its peak is were read by `analyzeOverlay`.
 */
export const PACK = {
  "warm-leak": { name: "Warm Leak", sha256: "75d80a61fcd584283eff2d06d3a23d6bf2111f9278ab4335b53a2b2503f83177", bytes: 7_043_081 },
  "burnt-film": { name: "Burnt Film", sha256: "fc4878ef33483f25ffe119e7ff9da3d4bf9fd749f25ef67d0a3e0e147f2cba9e", bytes: 6_798_483 },
  "glitter-burst": { name: "Glitter Burst", sha256: "f5303ddc3b9dafe8a882c33a2fb49ee0e63aec207da261541060655ab34cf930", bytes: 9_316_796 },
  "ink-bloom": { name: "Ink Bloom", sha256: "a1895348fc7d0de910cd5c8154344103b3871d38546a35a3fe7235c7fbf63339", bytes: 4_525_361 },
  "paper-rip": { name: "Paper Rip", sha256: "b7aed71e13f3c05e9e54c9453b0a3cb7ba051a7619132f9b430f9469673a7344", bytes: 2_293_562 },
} as const;
export type PackOverlay = keyof typeof PACK;
export const PACK_IDS = Object.keys(PACK) as [PackOverlay, ...PackOverlay[]];

/** Every pack video is 5 s of 1280×720 H.264, as probed. */
export const PACK_MEDIA = { duration: 5.041667, streams: [{ kind: "video", codec: "h264", width: 1280, height: 720, duration: 5.041667 }] };

export const packResource = (id: PackOverlay) => `overlay-${id}`;

export const PACK_RESOURCES = PACK_IDS.map((id) => ({
  id: packResource(id),
  title: `${PACK[id].name} overlay`,
  description: `The video Beacon's ${PACK[id].name} transition plays over the cut, downloaded the first time it is used.`,
  url: `https://github.com/Orva-Studio/beacon/releases/download/overlays-1/${id}.mp4`,
  sha256: PACK[id].sha256,
  bytes: PACK[id].bytes,
  folder: "overlays",
  file: `${id}.mp4`,
}));
