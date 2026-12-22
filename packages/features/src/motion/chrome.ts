import { join } from "node:path";
import { ON_MAC, googleChrome } from "@beacon/media";
import type { ResourceDef } from "@beacon/model";

/**
 * Chrome for Testing's headless shell, for a Mac without Google Chrome: it draws motion graphics as Chrome does (CSS 3D
 * kept, which WebKit's snapshots flatten). Offered once, at launch, and in Settings › AI; pinned to a version, its zip
 * checked by the hash taken when it was pinned (Google publishes none), unpacked into Beacon's cache.
 */
export const CHROME: ResourceDef = {
  id: "chrome-renderer",
  title: "Chrome renderer for motion graphics",
  description:
    "Motion graphics drawn by Chrome look as designed: 3D (depth, tilted cards, glass) included, which the Mac's own WebKit flattens. Without it, motion graphics are drawn by WebKit and made without CSS 3D. Not needed when Google Chrome is installed.",
  url: "https://storage.googleapis.com/chrome-for-testing-public/159.0.8154.112/mac-arm64/chrome-headless-shell-mac-arm64.zip",
  sha256: "8f64b835cbc04ab0a6f6cf014fcf5b1acd97bc386045e96d5e3d8fddc9714a54",
  bytes: 105_866_992,
  folder: "chrome",
  file: "chrome-headless-shell-159.0.8154.112",
  unzip: true,
  atLaunch: true,
  needless: () => (!ON_MAC ? "motion graphics are drawn by Chromium off a Mac" : googleChrome() ? "Google Chrome is installed: it draws them" : undefined),
};

/** The headless shell inside the unpacked folder, when it is downloaded. */
export const downloadedChrome = (dir: string | undefined) => dir && join(dir, "chrome-headless-shell-mac-arm64", "chrome-headless-shell");
