import { useEffect, useState } from "react";
import type { AiSession, AiTargets } from "@beacon/core";
import type { Comment, Project } from "@beacon/model";
import type { Host } from "./app";
import { AiWorking, Button, Icon, Modal } from "./controls";
import { replica, useView, type ViewState } from "./store";

export type SendHost = Pick<Host, "aiTargets" | "aiRun" | "copyText" | "setAppSettings">;

/** The comments a run still working has, space-separated (a string, so the timeline redraws only when it changes). */
export const claimedComments = (v: ViewState) =>
  Object.entries(v.aiRuns)
    .filter(([job]) => v.tasks.some((t) => t.id === job && t.state === "running"))
    .flatMap(([, r]) => r.comments)
    .join(" ");

const tilde = (path: string) => path.replace(/^\/Users\/[^/]+/, "~");

const ago = (at: number) => {
  const m = Math.round((Date.now() - at) / 60_000);
  return m < 1 ? "just now" : m < 60 ? `${m} min ago` : `${Math.round(m / 60)} h ago`;
};

/** What an open session is given to paste (Beacon can't send into it): only these comments, so it leaves those a run has. */
export const pasteText = (project: string, comments: Comment[]) =>
  [
    `Do these comments I left in Beacon on ${project} (open it with project_open). For each, do what it says, then mark it done with comment_done (a short note of what you changed); leave any you can't do, and leave other comments alone.`,
    ...comments.map((c) => `- [${c.id}] ${c.text}`),
  ].join("\n");

function toSession(host: SendHost, s: AiSession, project: Project) {
  const path = replica.get().opened?.path ?? "";
  const ids = unclaimed(project);
  host.copyText(pasteText(path, project.comments.filter((c) => ids.includes(c.id))));
  replica.status(`Copied: paste it into ${s.app} in ${tilde(s.cwd)}`);
}

async function toRun(host: SendHost, app: AiTargets["apps"][number], comments: string[]) {
  try {
    const job = await host.aiRun(app.id, comments);
    replica.aiRun(job, { app: app.name, comments, resumable: app.resumable });
  } catch (e) {
    replica.status(e instanceof Error ? e.message : String(e));
  }
}

const unclaimed = (project: Project) => {
  const claimed = claimedComments(replica.get()).split(" ");
  return project.comments.filter((c) => !claimed.includes(c.id)).map((c) => c.id);
};

/** Hands the comments no run has to the AI chosen before, or opens the picker to choose one. */
export async function sendToAi(host: SendHost, project: Project) {
  const targets = await host.aiTargets().catch((e: Error) => (replica.status(e.message), undefined));
  if (!targets) return;
  const chosen = targets.chosen;
  const app = chosen && "run" in chosen ? targets.apps.find((a) => a.id === chosen.run) : undefined;
  if (app) return toRun(host, app, unclaimed(project));
  const session = chosen && "cwd" in chosen ? targets.sessions.find((s) => s.app === chosen.app && s.cwd === chosen.cwd) : undefined;
  if (session) return toSession(host, session, project);
  replica.aiPicker(true);
}

/** The timeline toolbar's Send to AI: shown while the project has comments; the choice made once is used after. */
export function SendToAi({ project, host }: { project: Project; host: SendHost }) {
  const claimed = useView(claimedComments);
  const working = useView((v) => Object.entries(v.aiRuns).find(([job]) => v.tasks.some((t) => t.id === job && t.state === "running"))?.[1].app);
  const free = project.comments.filter((c) => !claimed.split(" ").includes(c.id)).length;
  if (!free && !working) return null;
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
        <>
          <Button look="solid" title="Hand your comments to an AI app to do" onClick={() => void send()} data-send-to-ai-button>
            Send to AI ({free})
          </Button>
          <Button look="icon" title="Choose where comments go" onClick={() => replica.aiPicker(true)} data-send-to-ai-choose>
            <Icon name="caret-down" />
          </Button>
        </>
      )}
    </div>
  );
}

/** Where comments go: open sessions that have worked on this project (instructions copied to paste), or a new run of an AI app. */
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
  const row = (key: string, title: string, detail: string, onClick: () => void, data: Record<string, string>) => (
    <button key={key} type="button" className="flex w-full flex-col items-start rounded-md px-3 py-2 text-left hover:bg-control" onClick={onClick} {...data}>
      <span className="flex items-center gap-2 text-body text-text-strong">
        <AiWorking who={title.split(" · ")[0]!} working={false} />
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
            {targets.sessions.length > 0 && (
              <section>
                <h3 className="mb-1 text-label font-semibold text-text-muted">Open sessions that worked on this project</h3>
                {targets.sessions.map((s) =>
                  row(s.key, `${s.app} · ${tilde(s.cwd)}`, `Last: ${s.text} · ${ago(s.at)} · copies instructions to paste there`, () => {
                    close();
                    host.setAppSettings({ sendToAi: { app: s.app, cwd: s.cwd } });
                    toSession(host, s, project);
                  }, { "data-send-to-ai-session": s.key }),
                )}
              </section>
            )}
            {targets.apps.length > 0 && (
              <section>
                <h3 className="mb-1 text-label font-semibold text-text-muted">Start a new run</h3>
                {targets.apps.map((a) =>
                  row(a.id, a.name, "Works in the background with Beacon's tools only", () => {
                    close();
                    host.setAppSettings({ sendToAi: { run: a.id } });
                    void toRun(host, a, unclaimed(project));
                  }, { "data-send-to-ai-app": a.id }),
                )}
              </section>
            )}
            {!targets.sessions.length && !targets.apps.length && (
              <p className="text-body text-text" data-send-to-ai-none>
                No AI app found. Beacon can start Claude Code, Codex, OpenCode or Grok Build once one is installed, and lists any AI app here once it has worked on this project through Beacon's MCP server.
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
