import type { QueryContext } from "@beacon/model";
import { call, needCredential } from "./auth";

/** A skill kept in Beacon Cloud: a folder, SKILL.md and the notes it points to. Changed there, only read here. */
export interface CloudSkill {
  id: string;
  name: string;
  description: string;
  /** Seconds since the epoch. */
  updated: number;
}

interface Opened extends CloudSkill {
  text: string;
  files: { path: string; size: number; kind: "rules" | "notes" | "text" | "image" | "other" }[];
}

type Secrets = Pick<QueryContext, "secret" | "saveSecret">;

/** Notes sent with SKILL.md to whatever follows the skill, in bytes; get a longer one's by name (`cloud.skills` `file`). */
const NOTES = 60_000;

// encodeURIComponent leaves "." and ".." as they are, and fetch resolves them: refused, so no ask leaves the skill.
const segment = (s: string) => {
  if (!s || s === "." || s === "..") throw new Error(`"${s}" isn't a skill's name or file`);
  return encodeURIComponent(s);
};
const at = (id: string, file?: string) => `/skills/${segment(id)}${file === undefined ? "" : `/files/${file.split("/").map(segment).join("/")}?words=true`}`;

/** Beacon Cloud's ids, so one is told from a skill kept on this Mac. */
export const isCloudSkill = (id: string) => id.startsWith("skl-");

export const cloudSkills = async (secrets: Secrets, signal?: AbortSignal) => call<CloudSkill[]>(await needCredential(secrets), "/skills", signal ? { signal } : {});

export const openCloudSkill = async (secrets: Secrets, id: string) => call<Opened>(await needCredential(secrets), at(id));

export const cloudSkillFile = async (secrets: Secrets, id: string, file: string) => (await call<{ text: string }>(await needCredential(secrets), at(id, file))).text;

/** A skill as an author follows it: SKILL.md, then the notes that fit. One deleted since it was picked is none. */
export async function followCloudSkill(secrets: Secrets, id: string): Promise<{ name: string; text: string; updated: number } | undefined> {
  if (!(await cloudSkills(secrets)).some((s) => s.id === id)) return undefined;
  const skill = await openCloudSkill(secrets, id);
  let room = NOTES;
  const notes = skill.files.filter((f) => f.kind === "notes" && f.size <= room && (room -= f.size) >= 0);
  const texts = await Promise.all(notes.map(async (f) => `--- ${f.path} ---\n${await cloudSkillFile(secrets, id, f.path)}`));
  return { name: skill.name, text: [skill.text, ...texts].join("\n\n"), updated: skill.updated };
}
