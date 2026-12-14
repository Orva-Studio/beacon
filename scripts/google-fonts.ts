/**
 * Writes `data/google-fonts.json`, the Google Fonts Beacon offers, from github.com/google/fonts at its latest commit:
 * each family's name, folder and font files, with each file's git blob hash so Beacon can check what it downloads
 * (from raw.githubusercontent.com at that commit). Only the METADATA.pb files are fetched. A weekly workflow runs it
 * (.github/workflows/google-fonts.yml); `featured` is kept from the file as it was.
 */
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { $ } from "bun";

const OUT = join(import.meta.dir, "../data/google-fonts.json");
const FEATURED = ["Inter", "Montserrat", "Poppins", "Bebas Neue", "Anton", "Oswald", "Playfair Display", "DM Serif Display", "Space Grotesk", "Archivo Black"];

type File = [file: string, style: "normal" | "italic", weight: string, blob: string];

/** The fields of METADATA.pb (protobuf text format) Beacon needs. */
function parse(text: string) {
  const name = /^name: "(.*)"$/m.exec(text)?.[1];
  const fonts = [...text.matchAll(/^fonts \{\n([\s\S]*?)\n\}/gm)].map((m) => ({
    style: /style: "(\w+)"/.exec(m[1]!)?.[1],
    weight: Number(/weight: (\d+)/.exec(m[1]!)?.[1]),
    file: /filename: "(.*)"/.exec(m[1]!)?.[1],
  }));
  const wght = /axes \{\n\s*tag: "wght"\n\s*min_value: ([\d.]+)\n\s*max_value: ([\d.]+)/.exec(text);
  return { name, fonts, wght: wght ? `${Math.round(Number(wght[1]))} ${Math.round(Number(wght[2]))}` : undefined };
}

const dir = mkdtempSync(join(tmpdir(), "beacon-google-fonts-"));
try {
  await $`git clone -q --filter=blob:none --no-checkout --depth 1 https://github.com/google/fonts ${dir}`.quiet();
  await $`git -C ${dir} sparse-checkout set --no-cone ${"/*/*/METADATA.pb"}`.quiet();
  await $`git -C ${dir} checkout -q`.quiet();
  const commit = (await $`git -C ${dir} rev-parse HEAD`.text()).trim();
  const blobs = new Map((await $`git -C ${dir} ls-tree -r HEAD`.text()).trim().split("\n").map((l) => { const [meta, path] = l.split("\t"); return [path!, meta!.split(" ")[2]!] as const; }));
  const families: [string, string, File[]][] = [];
  for (const license of ["ofl", "apache", "ufl"]) {
    for (const folder of readdirSync(join(dir, license))) {
      let meta: ReturnType<typeof parse>;
      try {
        meta = parse(readFileSync(join(dir, license, folder, "METADATA.pb"), "utf8"));
      } catch {
        continue;
      }
      const files = meta.fonts.flatMap((f): File[] => {
        const blob = f.file && blobs.get(`${license}/${folder}/${f.file}`);
        if (!blob || (f.style !== "normal" && f.style !== "italic")) return [];
        return [[f.file!, f.style, f.file!.includes("[") && meta.wght ? meta.wght : String(f.weight), blob]];
      });
      if (meta.name && files.length) families.push([meta.name, `${license}/${folder}`, files]);
    }
  }
  families.sort((a, b) => a[0].localeCompare(b[0]));
  const names = new Set(families.map((f) => f[0]));
  let featured = FEATURED;
  try {
    featured = (JSON.parse(readFileSync(OUT, "utf8")) as { featured: string[] }).featured;
  } catch {}
  const missing = featured.filter((f) => !names.has(f));
  if (missing.length) throw new Error(`featured fonts Google Fonts no longer has: ${missing.join(", ")}`);
  // One family a line: the file stays readable in a diff.
  writeFileSync(OUT, `{\n  "commit": "${commit}",\n  "featured": ${JSON.stringify(featured)},\n  "families": [\n${families.map((f) => `    ${JSON.stringify(f)}`).join(",\n")}\n  ]\n}\n`);
  console.log(`${families.length} families at ${commit} in ${OUT}`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
