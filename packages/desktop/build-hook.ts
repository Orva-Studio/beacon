// Electrobun's postBuild and postWrap hooks (electrobun.config.ts). postBuild gets the app before Electrobun packs it
// into its self-extracting wrapper, so its Info.plist entries are written there. Signing waits for postWrap: Electrobun
// writes the build's hash into the app's version.json after postBuild, which would break the seal, so the packed app
// is unpacked, signed and packed again, then the wrapper the DMG holds is signed: ad hoc, or with the Developer ID and
// hardened runtime when BEACON_SIGN_IDENTITY names one (sign.ts).
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { $ } from "bun";
import { signApp } from "./sign";
import { patchInfoPlist } from "./src/bun/info-plist";

const CREDITS = `<div style="font: 11px -apple-system; text-align: center">
Transitions ported from <a href="https://gl-transitions.com">GL Transitions</a> (MIT): gre, Paweł Płóciennik,
Sergey Kosarevsky, pschroen, Eke Péter, paniq, mikolalysenko, Xaychru, Fernando Kuteken, rectalogic, dycm8009,
TimDonselaar, bobylito. Page Curl © 2010 Hewlett-Packard (BSD 3-Clause).<br>
FFmpeg (LGPL 2.1). Full notices: THIRD_PARTY_NOTICES in the app.
</div>`;

const wrapper = process.env.ELECTROBUN_WRAPPER_BUNDLE_PATH;
const dir = process.env.ELECTROBUN_BUILD_DIR;
if (!dir) throw new Error("build-hook.ts runs from electrobun build");

if (!wrapper) {
  for (const app of readdirSync(dir).filter((f) => f.endsWith(".app"))) {
    patchInfoPlist(join(dir, app, "Contents/Info.plist"));
    // The standard About panel shows the bundle's Credits.html.
    writeFileSync(join(dir, app, "Contents/Resources/Credits.html"), CREDITS);
  }
} else {
  const resources = join(wrapper, "Contents/Resources");
  const packed = readdirSync(resources).find((f) => f.endsWith(".tar.zst"));
  if (!packed) throw new Error(`no packed app in ${resources}`);
  const work = mkdtempSync(join(tmpdir(), "beacon-sign-"));
  try {
    writeFileSync(join(work, "app.tar"), Bun.zstdDecompressSync(readFileSync(join(resources, packed))));
    await $`tar -xf app.tar && rm app.tar`.cwd(work).quiet();
    const [app] = readdirSync(work).filter((f) => f.endsWith(".app"));
    if (!app) throw new Error(`no app in ${packed}`);
    await signApp(join(work, app));
    // No AppleDouble files or extended attributes in the archive: the extractor would write them into the app.
    await $`tar --no-xattrs --no-mac-metadata -cf app.tar ${app}`.cwd(work).env({ ...process.env, COPYFILE_DISABLE: "1" }).quiet();
    // A release is packed as small as zstd goes (49 MB, about 35 s); other builds in 3 s for 6 MB more.
    const level = process.env.BEACON_RELEASE ? 19 : 12;
    const signed = Bun.zstdCompressSync(readFileSync(join(work, "app.tar")), { level });
    writeFileSync(join(resources, packed), signed);
    // The update archive Check for Updates downloads is the same app; package-hook.ts puts this signed copy in its place.
    writeFileSync(join(dir, "signed-update.tar.zst"), signed);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  await signApp(wrapper);
}
