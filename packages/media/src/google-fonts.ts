import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import builtIn from "../../../data/google-fonts.json";
import { fontFamilies, registerFont } from "./text";

/**
 * Google Fonts, fetched when a font is used (the font menu, a project made elsewhere, a motion graphic) and kept in
 * Beacon's cache, one folder a family, which the engine reads too (`BEACON_FONTS`, so an export's worker has them).
 * The list is `data/google-fonts.json` (scripts/google-fonts.ts): built in as released, read again from GitHub daily.
 * Files come from github.com/google/fonts at the list's commit, each checked against its git blob hash.
 */

type FontFile = [file: string, style: "normal" | "italic", weight: string, blob: string];
type Family = [name: string, dir: string, files: FontFile[]];
interface List {
  commit: string;
  featured: string[];
  families: Family[];
}

const LIST = "https://raw.githubusercontent.com/Orva-Studio/beacon/main/data/google-fonts.json";
const FILES = "https://raw.githubusercontent.com/google/fonts";
const SAMPLES = "https://fonts.googleapis.com/css2";
const DAY = 24 * 3600 * 1000;

let list = builtIn as List;
let byName = index(list);
let store: string | undefined;

function index(l: List) {
  return new Map(l.families.map((f) => [f[0].toLowerCase(), f]));
}

function readList(raw: unknown): List | undefined {
  const l = raw as Partial<List>;
  if (typeof l?.commit !== "string" || !/^[0-9a-f]{40}$/.test(l.commit) || !Array.isArray(l.families) || !Array.isArray(l.featured)) return undefined;
  const families = l.families.filter(
    (f): f is Family => Array.isArray(f) && typeof f[0] === "string" && typeof f[1] === "string" && /^[a-z]+\/[\w.-]+$/.test(f[1]) && Array.isArray(f[2]) && f[2].every((x) => Array.isArray(x) && typeof x[0] === "string" && !x[0].includes("/") && (x[1] === "normal" || x[1] === "italic") && typeof x[2] === "string" && /^[0-9a-f]{40}$/.test(String(x[3]))),
  );
  return families.length ? { commit: l.commit, featured: l.featured.filter((f) => typeof f === "string"), families } : undefined;
}

const slug = (name: string) => name.replace(/[^\w-]+/g, "-");
const listFile = () => `${store}.json`;

/**
 * Where downloaded fonts are kept (the cache's `fonts`); before this nothing is fetched. Fonts downloaded on an
 * earlier run are there for the engine from its first text.
 */
export function useFontStore(dir: string) {
  store = dir;
  mkdirSync(dir, { recursive: true });
  process.env.BEACON_FONTS = dir;
  try {
    const cached = readList(JSON.parse(readFileSync(listFile(), "utf8")));
    if (cached) [list, byName] = [cached, index(cached)];
  } catch {}
}

let fetched = 0;
/** Reads the list again from GitHub when a day old (`BEACON_GOOGLE_FONTS`: another address, or "off"). */
export async function refreshGoogleFonts() {
  const source = process.env.BEACON_GOOGLE_FONTS ?? LIST;
  if (off() || !store || Date.now() - fetched < DAY) return;
  fetched = Date.now();
  try {
    const r = await fetch(source, { signal: AbortSignal.timeout(15_000) });
    const next = r.ok ? readList(await r.json()) : undefined;
    if (!next) return;
    [list, byName] = [next, index(next)];
    writeFileSync(`${listFile()}.tmp`, JSON.stringify(next));
    renameSync(`${listFile()}.tmp`, listFile());
  } catch {}
}

/** The Google Fonts on offer: a few featured first, then every family's name. */
export function googleFonts(): { featured: string[]; families: string[] } {
  void refreshGoogleFonts();
  return { featured: list.featured.filter((f) => byName.has(f.toLowerCase())), families: list.families.map((f) => f[0]) };
}

const isGoogle = (family: string) => byName.has(family.trim().toLowerCase());
/** `BEACON_GOOGLE_FONTS=off` (tests): nothing fetched from Google, the list as released. */
const off = () => process.env.BEACON_GOOGLE_FONTS === "off";

/** A git blob's hash: what google/fonts' tree lists for each file. */
const blobHash = (bytes: Uint8Array) => new Bun.CryptoHasher("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");

const pending = new Map<string, Promise<boolean>>();

/**
 * Makes a Google font usable when it isn't already (installed, Beacon's own, or downloaded): downloads its files,
 * checks them, and registers them with the engine. True when it was made usable now, so what shows it is drawn again.
 */
export function ensureFont(family: string): Promise<boolean> {
  const f = byName.get(family.trim().toLowerCase());
  if (!f || !store || off()) return Promise.resolve(false);
  const key = f[0];
  const running = pending.get(key);
  if (running) return running;
  const job = (async () => {
    const folder = join(store!, slug(key));
    // Installed, or downloaded whole: a family left part-way (offline mid-download) gets its other faces.
    const complete = f[2].every(([file]) => existsSync(join(folder, file)));
    if (complete || (!existsSync(folder) && fontFamilies().some((n) => n.toLowerCase() === key.toLowerCase()))) return false;
    mkdirSync(folder, { recursive: true });
    const base = process.env.BEACON_GOOGLE_FONTS_FILES ?? FILES;
    const fetched: string[] = [];
    for (const [file, , , blob] of f[2]) {
      const path = join(folder, file);
      if (existsSync(path)) continue;
      fetched.push(path);
      const r = await fetch(`${base}/${list.commit}/${f[1]}/${encodeURIComponent(file)}`, { signal: AbortSignal.timeout(60_000) });
      if (!r.ok) throw new Error(`Google Fonts: ${key} couldn't be downloaded (${r.status})`);
      const bytes = new Uint8Array(await r.arrayBuffer());
      if (blobHash(bytes) !== blob) throw new Error(`Google Fonts: ${file} isn't the file Google Fonts lists`);
      writeFileSync(`${path}.tmp`, bytes);
      renameSync(`${path}.tmp`, path);
    }
    // Those already there were registered at launch.
    for (const path of fetched) registerFont(path);
    return true;
  })().finally(() => pending.delete(key));
  pending.set(key, job);
  return job;
}

/** Ensures every Google font among `families`, quietly: one that can't be fetched now is drawn in a stand-in. */
export async function ensureFonts(families: Iterable<string>): Promise<boolean> {
  const wanted = [...new Set([...families].filter(isGoogle))];
  const made = await Promise.all(wanted.map((f) => ensureFont(f).catch(() => false)));
  return made.some(Boolean);
}

/** A downloaded Google family's files, to embed in a page (motion graphics): none until it is downloaded. */
export function downloadedFaces(family: string): { path: string; style: "normal" | "italic"; weight: string; family: string }[] {
  const f = byName.get(family.trim().toLowerCase());
  if (!f || !store) return [];
  const folder = join(store, slug(f[0]));
  if (!existsSync(folder)) return [];
  const here = new Set(readdirSync(folder));
  return f[2].filter(([file]) => here.has(file)).map(([file, style, weight]) => ({ path: join(folder, file), style, weight, family: f[0] }));
}

const samples = new Map<string, Promise<string | undefined>>();
/**
 * A family's name drawn in itself, for the font menu: Google's subset of just those letters (a few KB, woff2), as a
 * data URL, kept in the cache. Undefined offline or for a family Google doesn't have.
 */
export function fontSample(family: string): Promise<string | undefined> {
  const f = byName.get(family.trim().toLowerCase());
  if (!f || !store || off()) return Promise.resolve(undefined);
  const known = samples.get(f[0]);
  if (known) return known;
  const job = (async () => {
    const file = join(`${store}-samples`, `${slug(f[0])}.woff2`);
    if (existsSync(file)) return `data:font/woff2;base64,${readFileSync(file).toString("base64")}`;
    const css = await fetch(`${process.env.BEACON_GOOGLE_FONTS_CSS ?? SAMPLES}?family=${encodeURIComponent(f[0])}&text=${encodeURIComponent(f[0])}`, {
      // Google sends woff2 only to a browser that says it reads it.
      headers: { "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15" },
      signal: AbortSignal.timeout(10_000),
    });
    const url = css.ok ? /url\((https?:[^)]+)\)/.exec(await css.text())?.[1] : undefined;
    if (!url) return undefined;
    const r = await fetch(url, { signal: AbortSignal.timeout(10_000) });
    if (!r.ok) return undefined;
    const bytes = Buffer.from(await r.arrayBuffer());
    mkdirSync(`${store}-samples`, { recursive: true });
    writeFileSync(file, bytes);
    return `data:font/woff2;base64,${bytes.toString("base64")}`;
  })().catch(() => {
    samples.delete(f[0]);
    return undefined;
  });
  samples.set(f[0], job);
  return job;
}

/** Tests: the list as released, nothing fetched yet. */
export function resetGoogleFonts() {
  [list, byName] = [builtIn as List, index(builtIn as List)];
  fetched = 0;
  samples.clear();
}
