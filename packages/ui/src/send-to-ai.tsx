import { useEffect, useState, type ReactNode } from "react";
import type { AiTargets } from "@beacon/core";
import type { Comment, Project } from "@beacon/model";
import type { Host } from "./app";
import { AiWorking, Button, Icon, Modal, SplitButton } from "./controls";
import { replica, useView, type ViewState } from "./store";

export type SendHost = Pick<Host, "aiTargets" | "aiRun" | "copyText" | "setAppSettings" | "appQuery">;

/** The comments a run still working has, space-separated (a string, so the timeline redraws only when it changes). */
export const claimedComments = (v: ViewState) =>
  Object.entries(v.aiRuns)
    .filter(([job]) => v.tasks.some((t) => t.id === job && t.state === "running"))
    .flatMap(([, r]) => r.comments)
    .join(" ");

/** What an open session is given to paste (Beacon can't send into it): only these comments, so it leaves those a run has. */
export const pasteText = (project: string, comments: Comment[]) =>
  [
    `Do these comments I left in Beacon on ${project} (open it with project_open). For each, do what it says, then mark it done with comment_done (a short note of what you changed); leave any you can't do, and leave other comments alone.`,
    ...comments.map((c) => `- [${c.id}] ${c.text}${c.files ? ` (attached: ${c.files.map((f) => f.name).join(", ")}; read with comment_files)` : ""}`),
  ].join("\n");

/** `sendToAi.run` for Copy: no app's id. */
export const COPY = "copy";
/** Beacon Cloud's own AI, on the user's credits: offered signed out too, when it leads to signing in. */
export const CLOUD = "beacon-cloud";

/** Where comments went last, if it is still there; undefined asks. An open session chosen before 2026-12-21 (its app and folder) was a copy too. */
export function chosenRun({ apps, chosen }: AiTargets): string | undefined {
  if (!chosen) return undefined;
  if ("cwd" in chosen || chosen.run === COPY) return COPY;
  // Beacon Cloud stays the choice signed out: asking leads to signing in.
  return chosen.run === CLOUD ? CLOUD : apps.find((a) => a.id === chosen.run)?.id;
}

/** Who can do it, as the user knows them, and what it means for them (Settings › AI's note, Ask AI's tooltip). */
export const WHO: Record<string, { name: string; about: string }> = {
  [CLOUD]: { name: "Beacon Cloud", about: "Uses your credits. Cuts, pauses, captions, zooms, transitions, looks and motion graphics. It is sent your words and what you attach, never your video." },
  claude: { name: "Claude", about: "Claude Code works in the background, on your plan, with all of Beacon's tools." },
  codex: { name: "ChatGPT", about: "Codex works in the background, on your plan, with all of Beacon's tools." },
  [COPY]: { name: "Copy", about: "Paste it into any AI you have open with Beacon connected." },
};

/** Who does it until the user sets one in Settings: their own AI before Beacon Cloud, which takes credits. */
export const runOf = (targets: AiTargets): string => chosenRun(targets) ?? targets.apps.find((a) => a.id !== CLOUD)?.id ?? CLOUD;

/** Starts signing in to Beacon Cloud, in the browser; the window reads the account again as it comes back. */
export function signInToCloud(host: Pick<Host, "appQuery">) {
  host.appQuery("cloud.signIn").then(
    () => replica.status("Finish signing in in your browser, then come back"),
    (e: Error) => replica.status(e.message),
  );
}

function toCopy(host: SendHost, project: Project) {
  const ids = unclaimed(project);
  host.copyText(pasteText(replica.get().opened?.path ?? "", project.comments.filter((c) => ids.includes(c.id))));
  replica.status("Copied: paste it into your open AI session");
}

async function toRun(host: SendHost, app: AiTargets["apps"][number], comments: string[]) {
  try {
    const job = await host.aiRun(app.id, comments);
    replica.aiRun(job, { id: app.id, app: app.name, comments, resumable: app.resumable });
  } catch (e) {
    replica.status(e instanceof Error ? e.message : String(e));
  }
}

const unclaimed = (project: Project) => {
  const claimed = claimedComments(replica.get()).split(" ");
  return project.comments.filter((c) => !claimed.includes(c.id)).map((c) => c.id);
};

/** Hands the comments no run has to `run` (Ask AI's choice), else to the AI chosen before, or opens the picker to choose one. */
export async function sendToAi(host: SendHost, project: Project, run?: string) {
  const targets = await host.aiTargets().catch((e: Error) => (replica.status(e.message), undefined));
  if (!targets) return;
  const to = run ?? chosenRun(targets);
  if (to === COPY) return toCopy(host, project);
  const app = targets.apps.find((a) => a.id === to);
  if (app) return toRun(host, app, unclaimed(project));
  if (to === CLOUD) return signInToCloud(host);
  replica.aiPicker(true);
}

/** The timeline toolbar's Send to AI: shown while the project has comments; the choice made once is used after. */
export function SendToAi({ project, host }: { project: Project; host: SendHost }) {
  const claimed = useView(claimedComments);
  const working = useView((v) => Object.entries(v.aiRuns).find(([job]) => v.tasks.some((t) => t.id === job && t.state === "running"))?.[1].app);
  const free = project.comments.filter((c) => !claimed.split(" ").includes(c.id)).length;
  // Who it sends to, shown on it: read again as Settings closes and a run ends.
  const [targets, setTargets] = useState<AiTargets>();
  const settings = useView((v) => !!v.settings);
  const justChosen = useView((v) => v.aiChosen);
  useEffect(() => {
    let live = true;
    if (free) host.aiTargets().then((t) => live && setTargets(t), () => {});
    return () => void (live = false);
  // oxlint-disable-next-line react-hooks/exhaustive-deps -- as comments come and Settings closes, not on every host
  }, [!!free, settings, working, justChosen]);
  if (!free && !working) return null;
  // Nothing chosen yet: no mark, and a click opens the picker to choose.
  const who = targets && (justChosen && !settings ? justChosen : chosenRun(targets));
  const mark = who === COPY ? <Icon name="copy" size={14} /> : who && <AiWorking who={targets?.apps.find((a) => a.id === who)?.name ?? WHO[who]?.name ?? who} working={false} size={14} />;
  const send = () => sendToAi(host, project);
  return (
    <div className="mr-2 flex items-center gap-0.5" data-send-to-ai>
      {working && (
        <span className="mr-1.5 flex items-center gap-1.5 text-label text-text-muted" data-send-to-ai-working>
          <AiWorking who={working} />
          {working} is on it
        </span>
      )}
      {free > 0 && (
        <SplitButton>
          <Button look="solidMain" title={who ? `${APPS[who]?.title ?? "Copy for an open session"}. Change it with ▾ or in Settings › AI.` : "Hand your comments to an AI to do"} onClick={() => void send()} data-send-to-ai-button={who ?? ""}>
            <span className="flex items-center gap-1.5">
              {mark}
              {who === COPY ? "Copy for AI" : "Send to AI"} ({free})
            </span>
          </Button>
          <Button look="solidMore" title="Choose where comments go" aria-label="Choose where comments go" onClick={() => replica.aiPicker(true)} data-send-to-ai-choose>
            <Icon name="caret-down" size={14} />
          </Button>
        </SplitButton>
      )}
    </div>
  );
}

/** The apps Beacon runs, as people know them; each run's toast and History name the tool that did it. */
const APPS: Record<string, { title: string; detail: string }> = {
  [CLOUD]: { title: "Run with Beacon Cloud", detail: "Uses your credits; your video stays on this Mac" },
  claude: { title: "Run with Claude", detail: "Claude Code works in the background, on your plan" },
  codex: { title: "Run with ChatGPT", detail: "Codex works in the background, on your plan" },
};

/** Where comments go: a background run of Beacon Cloud, Claude or ChatGPT (those installed), or copied for an open session of any AI. */
export function SendToAiPicker({ project, host }: { project: Project | undefined; host: SendHost }) {
  const open = useView((v) => v.aiPicker);
  const [targets, setTargets] = useState<AiTargets | undefined>();
  useEffect(() => {
    if (!open) return setTargets(undefined);
    host.aiTargets().then(setTargets, (e: Error) => {
      replica.status(e.message);
      replica.aiPicker(false);
    });
  // oxlint-disable-next-line react-hooks/exhaustive-deps -- on [open] alone
  }, [open]);
  if (!open || !project) return null;
  const close = () => replica.aiPicker(false);
  const choose = (run: string) => {
    close();
    host.setAppSettings({ sendToAi: { run } });
    replica.aiChosen(run);
  };
  const row = (key: string, mark: ReactNode, title: string, detail: ReactNode, onClick: () => void, data: Record<string, string>) => (
    <button key={key} type="button" className="flex w-full flex-col items-start rounded-md px-3 py-2 text-left hover:bg-control" onClick={onClick} {...data}>
      <span className="flex items-center gap-2 text-body text-text-strong">
        {mark}
        {title}
      </span>
      <span className="text-label text-text-muted">{detail}</span>
    </button>
  );
  return (
    <Modal title="Send comments to AI" width={460} onClose={close}>
      <div className="flex flex-col gap-3" data-send-to-ai-picker>
        {!targets ? (
          <p className="text-label text-text-muted">Looking…</p>
        ) : (
          <>
            <div className="flex flex-col">
              {!targets.apps.some((a) => a.id === CLOUD) &&
                row(CLOUD, <AiWorking who="Beacon Cloud" working={false} />, "Run with Beacon Cloud", "Sign in to use it, on your credits", () => {
                  close();
                  signInToCloud(host);
                }, { "data-send-to-ai-app": CLOUD })}
              {targets.apps.map((a) =>
                row(a.id, <AiWorking who={a.name} working={false} />, APPS[a.id]?.title ?? a.name, a.command ? <>Runs <code className="font-mono text-text">{a.command}</code> in the background, on your plan and its usual model</> : (APPS[a.id]?.detail ?? ""), () => {
                  choose(a.id);
                  void toRun(host, a, unclaimed(project));
                }, { "data-send-to-ai-app": a.id }),
              )}
              {row(COPY, <Icon name="copy" size={16} />, "Copy for an open session", "Paste it into any AI you have open with Beacon connected", () => {
                // The usual after, as a run chosen here is: the button shows it.
                choose(COPY);
                toCopy(host, project);
              }, { "data-send-to-ai-copy": "" })}
            </div>
            {!targets.apps.some((a) => a.id !== CLOUD) && (
              <p className="px-3 text-label text-text-muted" data-send-to-ai-none>
                Install Claude Code or Codex to have Claude or ChatGPT work in the background.
              </p>
            )}
            <div className="flex justify-end">
              <Button onClick={close}>Cancel</Button>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}
