import GUIDE from "../../../skills/SKILL.md" with { type: "text" };
import { MOTION_CONTRACT } from "@beacon/features";
import ENTRY from "../../../skills/instructions.md" with { type: "text" };
import CLOUD from "../../../skills/references/cloud.md" with { type: "text" };
import HOUSE_STYLE from "../../../skills/references/house-style.md" with { type: "text" };
import EXPORT from "../../../skills/workflows/export.md" with { type: "text" };
import REVIEW from "../../../skills/workflows/review.md" with { type: "text" };
import ROUGH_CUT from "../../../skills/workflows/rough-cut.md" with { type: "text" };
import ZOOM_PASS from "../../../skills/workflows/zoom-pass.md" with { type: "text" };

export interface Workflow {
  description: string;
  args: Record<string, string>;
  body: string;
}

function workflow(md: string): Workflow {
  const m = /^---\n([\s\S]*?)\n---\n/.exec(md);
  if (!m) throw new Error("workflow without frontmatter");
  const meta = Bun.YAML.parse(m[1]!) as { description: string; args?: Record<string, string> };
  return { description: meta.description, args: meta.args ?? {}, body: md.slice(m[0].length).trim() };
}

/** The server's `instructions`: the entry doc, version-matched by being built in; the full guide is a resource. */
export const INSTRUCTIONS: string =
  process.platform === "darwin" ? ENTRY : `**This server runs away from a Mac: it edits but doesn't draw, export or transcribe. Read \`beacon://docs/cloud\` first.**\n\n${ENTRY}`;

export const DOCS: Record<string, string> = {
  guide: GUIDE,
  "house-style": HOUSE_STYLE,
  cloud: CLOUD,
  // What Beacon's own designer is told, for an agent writing a page itself (motion_code).
  "motion-graphics": `# Writing a motion graphic\n\nFor \`motion_code\`: \`html\` is the inside of the page's <body>. \`motion_page\` shows a take's whole page.\n\n${MOTION_CONTRACT}\n`,
};

export const WORKFLOWS: Record<string, Workflow> = {
  "rough-cut": workflow(ROUGH_CUT),
  "zoom-pass": workflow(ZOOM_PASS),
  review: workflow(REVIEW),
  export: workflow(EXPORT),
};
