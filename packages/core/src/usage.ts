import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** One day's counts: each command, action or editor command by id, the user's and agents' apart, and agents by app. */
export interface UsageDay {
  day: string;
  clicks: Record<string, number>;
  agents: Record<string, number>;
  apps: Record<string, number>;
}

/** Only ids and app names: anything else (text, a path) is never kept, whatever called. */
const ID = /^[a-z][\w.:-]{0,79}$/i;
/** Days kept unsent at most: an app never online doesn't fill the disk. */
const MAX_DAYS = 30;
const FLUSH_MS = 30_000;

const dayOf = (ms: number) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

/**
 * What is used, counted by day in `dir` (one file a day) while `on()`: the app sends finished days (usage reports,
 * Settings › General) and removes them. Off, nothing is counted and what was kept is deleted.
 */
export class UsageCounts {
  readonly #dir: string;
  readonly #on: () => boolean;
  readonly #now: () => number;
  /** Counted and not written yet. */
  #today: UsageDay | undefined;
  #timer: ReturnType<typeof setTimeout> | undefined;

  constructor(dir: string, on: () => boolean, now: () => number = Date.now) {
    this.#dir = dir;
    this.#on = on;
    this.#now = now;
  }

  /** One use of `id`, by the user, or by an agent (its app's name). */
  count(id: string, agent?: string) {
    if (!ID.test(id) || !this.#on()) return;
    const day = this.#day();
    if (agent === undefined) day.clicks[id] = (day.clicks[id] ?? 0) + 1;
    else {
      day.agents[id] = (day.agents[id] ?? 0) + 1;
      const app = ID.test(agent) ? agent : "agent";
      day.apps[app] = (day.apps[app] ?? 0) + 1;
    }
    this.#timer ??= setTimeout(() => this.flush(), FLUSH_MS);
    (this.#timer as { unref?: () => void }).unref?.();
  }

  /**
   * The counts since the last write added to the day's file (also before quitting): read and added, not overwritten,
   * as an agent's own core (its MCP server) counts into the same folder.
   */
  flush() {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    const add = this.#today;
    this.#today = undefined;
    if (!add) return;
    mkdirSync(this.#dir, { recursive: true });
    const file = join(this.#dir, `${add.day}.json`);
    const day = read(file) ?? { day: add.day, clicks: {}, agents: {}, apps: {} };
    for (const k of ["clicks", "agents", "apps"] as const) for (const [id, n] of Object.entries(add[k])) day[k][id] = (day[k][id] ?? 0) + n;
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(day));
    renameSync(tmp, file);
  }

  /** The days before today, oldest first: what is ready to send. */
  finished(): UsageDay[] {
    this.flush();
    if (!existsSync(this.#dir)) return [];
    const today = dayOf(this.#now());
    const days = readdirSync(this.#dir)
      .filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f) && f.slice(0, 10) < today)
      .sort();
    for (const old of days.slice(0, -MAX_DAYS)) rmSync(join(this.#dir, old), { force: true });
    return days.slice(-MAX_DAYS).flatMap((f) => {
      const d = read(join(this.#dir, f));
      return d ? [d] : [];
    });
  }

  /** A day sent: removed. */
  sent(day: string) {
    rmSync(join(this.#dir, `${day}.json`), { force: true });
  }

  /** Turned off: everything kept is deleted. */
  drop() {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#today = undefined;
    rmSync(this.#dir, { recursive: true, force: true });
  }

  /** Today's counts not written yet. */
  #day(): UsageDay {
    const day = dayOf(this.#now());
    if (this.#today && this.#today.day !== day) this.flush();
    this.#today ??= { day, clicks: {}, agents: {}, apps: {} };
    return this.#today;
  }
}

function read(file: string): UsageDay | undefined {
  try {
    const d = JSON.parse(readFileSync(file, "utf8")) as Partial<UsageDay>;
    const counts = (r: unknown) =>
      Object.fromEntries(Object.entries(r && typeof r === "object" ? r : {}).filter((e): e is [string, number] => ID.test(e[0]) && Number.isInteger(e[1]) && (e[1] as number) > 0));
    return typeof d.day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d.day) ? { day: d.day, clicks: counts(d.clicks), agents: counts(d.agents), apps: counts(d.apps) } : undefined;
  } catch {
    return undefined;
  }
}
