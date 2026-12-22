import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Never the user's preferences, settings or keys (~/Library/Application Support/Beacon): a test that reads them
// would depend on this Mac, and one that snapshots would write into the user's chosen folder.
// Tests make no sound (BEACON_SILENT): headless Chrome muted, Beacon's output playing silence on the real device (its
// timing still measured), no beeps, and the Mac's volume and output device left alone. Set here too, so a bare
// `bun test <file>` is as quiet as the package scripts.
process.env.BEACON_SILENT = "1";
process.env.BEACON_CONFIG_DIR ??= mkdtempSync(join(tmpdir(), "beacon-test-config-"));
// B-roll's models: the list built in, never GitHub's (a test that wants another serves it, BEACON_BROLL_MODELS).
process.env.BEACON_BROLL_MODELS ??= "off";
// Google Fonts: nothing fetched (a test that wants it serves a stand-in, BEACON_GOOGLE_FONTS).
process.env.BEACON_GOOGLE_FONTS ??= "off";
// Motion graphics: drawn by WebKit, never this Mac's Google Chrome (a test that wants Chrome sets BEACON_HTML itself).
process.env.BEACON_HTML ??= "webkit";
// Send to AI's apps: the list built in, never GitHub's.
process.env.BEACON_AI_APPS ??= "off";
