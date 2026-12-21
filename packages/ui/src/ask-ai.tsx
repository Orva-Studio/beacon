import { useEffect, useLayoutEffect, useState } from "react";
import type { AiTargets } from "@beacon/core";
import type { CloudAccount } from "@beacon/features";
import { agentName, MOST_COMMENT_FILES, projectDuration, ticksToSeconds, type CommentFile, type DoneComment, type Project } from "@beacon/model";
import type { Host } from "./app";
import { Button, Icon, Select, Tab as TabButton, TextArea, type IconName } from "./controls";
import { replica, useView } from "./store";
import { chosenRun, CLOUD, COPY, sendToAi, type SendHost } from "./send-to-ai";
import { acceptFiles, base64 } from "./drop";
import { SIDE_PANEL } from "./side-panel";

type AskHost = SendHost & Pick<Host, "run" | "openUrl" | "appQuery" | "attachFile" | "chooseFile">;

/** What a prompt takes: a script or notes, screenshots and references. */
const ATTACH = ["md", "markdown", "txt", "png", "jpg", "jpeg", "webp"];

const SUGGESTIONS = [
  { label: "Rough cut", prompt: "Rough cut the whole video: cut retakes, false starts and long pauses, keep the last full take." },
  { label: "Remove silences", prompt: "Remove the long silences, keeping natural pauses." },
  { label: "Captions", prompt: "Add captions, a few words at a time, in my usual style." },
  { label: "Music", prompt: "Put calm music under the whole video, ducked under my voice." },
  { label: "Tighten for a Short", prompt: "Tighten this into a Short under 60 seconds: the strongest hook first, then the key points." },
];

/** Who can do it, as the user knows them, and what it means for them. */
const WHO: Record<string, { name: string; about: string }> = {
  [CLOUD]: { name: "Beacon Cloud", about: "Uses your credits. Cuts, pauses, captions, zooms, transitions, looks and motion graphics. It is sent your words and what you attach, never your video." },
  claude: { name: "Claude", about: "Claude Code works in the background, on your plan, with all of Beacon's tools." },
  codex: { name: "ChatGPT", about: "Codex works in the background, on your plan, with all of Beacon's tools." },
  [COPY]: { name: "Copy", about: "Paste it into any AI you have open with Beacon connected." },
};

const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

const ago = (iso: string) => {
  const m = Math.round((Date.now() - Date.parse(iso)) / 60_000);
  return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : new Date(iso).toLocaleDateString();
};

/** The project as the window has it once it holds a new comment with this text (beside those `had` before): it arrives as a patch. */
async function withComment(text: string, had: string[]): Promise<Project | undefined> {
  for (let i = 0; i < 40; i++) {
    const p = replica.get().project;
    if (p?.comments.some((c) => c.text === text && !had.includes(c.id))) return p;
    await new Promise((r) => setTimeout(r, 50));
  }
  return replica.get().project;
}

/** Sent on the window when the account changed here (signed out): it's asked for again. */
const ACCOUNT_CHANGED = "beacon-cloud-account";

/** Beacon Cloud's account, asked for when the window opens, when it comes to the front and every few minutes after: the ring and its credits menu. */
export function useCloudAccount(host: Pick<Host, "appQuery">, again?: unknown): CloudAccount | undefined {
  const [account, setAccount] = useState<CloudAccount>();
  // Beacon Cloud's own runs spend credits: asked again as one starts and ends.
  const spending = useView((v) => Object.entries(v.aiRuns).filter(([job, r]) => r.id === CLOUD && v.tasks.some((t) => t.id === job && t.state === "running")).length);
  useEffect(() => {
    let live = true;
    const ask = () => void host.appQuery("cloud.account").then((a) => live && setAccount(a as CloudAccount), () => {});
    ask();
    const timer = setInterval(ask, 5 * 60_000);
    // Back from signing in, or from the web app's Upgrade, in the browser.
    addEventListener("focus", ask);
    addEventListener(ACCOUNT_CHANGED, ask);
    return () => {
      live = false;
      clearInterval(timer);
      removeEventListener("focus", ask);
      removeEventListener(ACCOUNT_CHANGED, ask);
    };
  // oxlint-disable-next-line react-hooks/exhaustive-deps -- asked again when `again` or a run changes, not on every host
  }, [again, spending]);
  return account;
}

/** How much of the plan's credits are used, 0-1; undefined when there's nothing to fill (signed out, unlimited). */
export function creditsUsed(a: CloudAccount | undefined): number | undefined {
  if (!a?.signedIn || a.unlimited || a.used === undefined || a.left === undefined) return undefined;
  const all = a.used + a.left;
  return all > 0 ? Math.min(1, a.used / all) : 1;
}

/** A ring that fills clockwise from the top with the share of credits used: Beacon green, amber past 80%, red when none are left. */
function CreditRing({ used, size = 18 }: { used: number; size?: number }) {
  const r = (size - 3) / 2;
  const around = 2 * Math.PI * r;
  const colour = used >= 1 ? "var(--color-danger)" : used > 0.8 ? "var(--color-warning)" : "var(--color-accent)";
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden>
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--color-control)" strokeWidth={2.5} />
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={colour} strokeWidth={2.5} strokeLinecap="round" strokeDasharray={`${around * used} ${around}`} transform={`rotate(-90 ${size / 2} ${size / 2})`} />
    </svg>
  );
}

/** A top-bar button that opens the AI panel on its tab; open on it, it is that tab, joined to the panel across the gap. */
function PanelTab({ on, gap, title, onClick, children, ...data }: { on: boolean; gap: number; title: string; onClick: () => void; children: React.ReactNode } & Record<`data-${string}`, string | boolean | number>) {
  return (
    <button
      type="button"
      title={title}
      onClick={onClick}
      aria-pressed={on}
      className={`relative flex size-7 items-center justify-center ${on ? "rounded-t-md border border-b-0 border-accent/40 bg-panel text-accent" : "rounded-md text-text-muted hover:bg-control hover:text-text-strong"}`}
      {...data}
    >
      {children}
      {on && gap > 0 && (
        // Down to the panel, a pixel into it to cover its border there.
        <span className="pointer-events-none absolute -inset-x-px top-full z-50 border-x border-accent/40 bg-panel" style={{ height: gap + 1 }} aria-hidden />
      )}
    </button>
  );
}

/** The top bar's AI button, and Beacon Cloud's credits ring beside it while signed in: each opens the AI panel, on Ask and on Credits. */
export function AskAiButton({ account }: { account: CloudAccount | undefined }) {
  const open = useView((v) => v.askAi);
  const used = creditsUsed(account);
  const [gap, setGap] = useState(0);
  useLayoutEffect(() => {
    if (!open) return;
    const measure = () => {
      const button = document.querySelector("[data-ask-ai-button]")?.getBoundingClientRect();
      const panel = document.querySelector("[data-ask-ai-panel]")?.getBoundingClientRect();
      if (button && panel) setGap(Math.max(0, panel.top - button.bottom));
    };
    measure();
    addEventListener("resize", measure);
    return () => removeEventListener("resize", measure);
  }, [open]);
  const credits = open === "credits";
  return (
    // Clear of the panel's rounded corner, so an open tab rises from its straight top edge; neither moves.
    <div className="mr-2 flex items-center gap-0.5 electrobun-webkit-app-region-no-drag">
      {used !== undefined && (
        <PanelTab on={credits} gap={gap} title={`Beacon Cloud: ${account!.left} credits left`} onClick={() => replica.askAi(credits ? undefined : "credits")} data-credits-ring={Math.round(used * 100)}>
          <CreditRing used={used} />
        </PanelTab>
      )}
      <PanelTab on={!!open && !credits} gap={gap} title="Ask AI to edit, and see what it did" onClick={() => replica.askAi(open && !credits ? undefined : "ask")} data-ask-ai-button>
        <Icon name="sparkle" filled={!!open && !credits} />
      </PanelTab>
    </div>
  );
}

const UPGRADE_URL = "https://app.beaconedit.com/?page=upgrade";

type Tab = "ask" | "history" | "credits";

/** The AI panel, in the right column in place of the properties: a prompt for the whole video (kept as a comment over all of it, then sent to AI), the done comments, and Beacon Cloud's credits. */
export function AskAiPanel({ project, host, account }: { project: Project; host: AskHost; account: CloudAccount | undefined }) {
  const tab = useView((v) => v.askAi);
  const [text, setText] = useState("");
  const [targets, setTargets] = useState<AiTargets>();
  const [picked, setPicked] = useState<string>();
  const [files, setFiles] = useState<CommentFile[]>([]);
  const [fileError, setFileError] = useState<string>();
  const [over, setOver] = useState(false);
  const signedIn = account?.signedIn;
  useEffect(() => {
    if (tab !== "ask") return;
    let live = true;
    host.aiTargets().then((t) => live && setTargets(t), (e: Error) => replica.status(e.message));
    return () => void (live = false);
  // oxlint-disable-next-line react-hooks/exhaustive-deps -- as Ask opens and as someone signs in or out, not on every host
  }, [tab, signedIn]);
  if (!tab) return null;
  // The user's own AI before Beacon Cloud, which takes credits, until they choose.
  const apps = targets?.apps ?? [];
  const who = picked ?? (targets && chosenRun(targets)) ?? apps.find((a) => a.id !== CLOUD)?.id ?? CLOUD;
  const cloud = who === CLOUD;
  const signIn = cloud && !!targets && !apps.some((a) => a.id === CLOUD);
  const done = [...(project.doneComments ?? [])].reverse();
  const attach = async (given: { name?: string; path?: string; data?: string }[], errors: string[] = []) => {
    setFileError(undefined);
    const got: CommentFile[] = [];
    for (const f of given) await host.attachFile(f).then((a) => got.push(a), (e: Error) => errors.push(e.message));
    const all = [...files, ...got].filter((f, i, list) => list.findIndex((x) => x.file === f.file) === i);
    if (all.length > MOST_COMMENT_FILES) errors.push(`${MOST_COMMENT_FILES} files at most`);
    setFiles(all.slice(0, MOST_COMMENT_FILES));
    if (errors.length) setFileError(errors.join(" "));
  };
  // Its list is taken at once: it is emptied once the event is handled. A video is refused by its name and anything big by its size, neither read.
  const attachThese = async (list: FileList) => {
    const [big, rest] = [[], []] as [File[], File[]];
    for (const f of list) (f.size > 20 * 1024 * 1024 && !/^(video|audio)\//.test(f.type) ? big : rest).push(f);
    const read = await Promise.all(rest.map(async (f) => ({ name: f.name || "image.png", data: /^(video|audio)\//.test(f.type) ? "" : ((await base64(f)) ?? "") })));
    await attach(read, big.map((f) => `${f.name} is too big: 20 MB at most`));
  };
  const pickFile = async () => {
    const path = await host.chooseFile(ATTACH);
    if (path) await attach([{ path }]);
  };
  const ask = async () => {
    const prompt = text.trim();
    if (!prompt || !targets) return;
    if (signIn) return host.app("app.settings:ai");
    host.setAppSettings({ sendToAi: { run: who } });
    const end = ticksToSeconds(projectDuration(project));
    host.run("comment.add", { start: 0, ...(end > 0 ? { end } : {}), text: prompt, ...(files.length ? { files } : {}) }, "Ask AI");
    setText("");
    setFiles([]);
    setFileError(undefined);
    const now = await withComment(prompt, project.comments.map((c) => c.id));
    if (now) await sendToAi(host, now, who);
  };
  const tabs: { id: Tab; title: string; icon: IconName }[] = [
    { id: "ask", title: "Ask", icon: "chat-centered-text" },
    { id: "history", title: `History${done.length ? ` (${done.length})` : ""}`, icon: "clock-counter-clockwise" },
    ...(account?.signedIn ? [{ id: "credits" as const, title: "Credits", icon: "coins" as const }] : []),
  ];
  return (
    <div className={`panel-card flex ${SIDE_PANEL} shrink-0 flex-col overflow-hidden text-body ring-1 ring-accent/40`} data-ask-ai-panel>
      {/* As the properties' tabs: an icon each, its name in the tooltip. */}
      <div className="flex shrink-0 border-b border-divider bg-tabbar">
        {tabs.map((t) => (
          <TabButton key={t.id} title={t.title} aria-label={t.title} active={t.id === tab} onClick={() => replica.askAi(t.id)} data-ask-ai-tab={t.id}>
            <Icon name={t.icon} size={22} filled={t.id === tab} />
          </TabButton>
        ))}
      </div>
      {/* oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- dropping here is the paperclip's shortcut */}
      <div
        className={`flex min-h-0 flex-1 flex-col gap-3 overflow-x-hidden scroll-y p-3 ${over ? "bg-accent-wash" : ""}`}
        onDragOver={(e) => {
          if (tab === "ask" && acceptFiles(e)) setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          setOver(false);
          if (tab !== "ask" || !e.dataTransfer.files.length) return;
          // Attached here, not imported by the window.
          e.preventDefault();
          e.stopPropagation();
          void attachThese(e.dataTransfer.files);
        }}
        data-ask-ai-drop
      >
      {tab === "ask" ? (
        <>
          <TextArea
            rows={4}
            value={text}
            placeholder="What should change in the whole video?"
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void ask();
            }}
            onPaste={(e) => {
              if (!e.clipboardData.files.length) return;
              e.preventDefault();
              void attachThese(e.clipboardData.files);
            }}
            data-ask-ai-prompt
          />
          <div className="flex flex-wrap items-center gap-1">
            <Button look="quiet" title="Attach a script, notes or a screenshot (.md, .txt, PNG, JPEG, WebP), or drop or paste it here" disabled={files.length >= MOST_COMMENT_FILES} onClick={() => void pickFile()} data-ask-ai-attach>
              <span className="flex items-center gap-1.5">
                <Icon name="paperclip" size={16} />
                {files.length ? "" : "Attach"}
              </span>
            </Button>
            {files.map((f) => (
              <span key={f.file} className="flex max-w-full items-center gap-1 rounded-full bg-control py-1 pr-1 pl-2.5 text-label text-text" data-ask-ai-file={f.name}>
                <span className="max-w-36 truncate" title={f.name}>
                  {f.name}
                </span>
                <button type="button" className="rounded-full p-0.5 text-text-muted hover:text-text-strong" aria-label={`Remove ${f.name}`} title="Remove" onClick={() => setFiles((all) => all.filter((x) => x.file !== f.file))}>
                  <Icon name="x" size={12} />
                </button>
              </span>
            ))}
          </div>
          {fileError && (
            <p className="text-label text-danger" data-ask-ai-file-error>
              {fileError}
            </p>
          )}
          <div className="flex flex-wrap gap-1">
            {SUGGESTIONS.filter((s) => !(cloud && s.label === "Music")).map((s) => (
              <button key={s.label} type="button" className="rounded-full bg-control px-2.5 py-1 text-label text-text hover:text-text-strong" onClick={() => setText(s.prompt)} data-ask-ai-suggestion={s.label}>
                {s.label}
              </button>
            ))}
          </div>
          <p className="text-label text-text-muted">For one part of the video, leave a comment on the timeline instead. Each is sent along with this.</p>
          <div className="flex flex-col gap-1.5">
            <label className="flex items-center justify-between gap-2 text-label text-text-muted">
              <span className="shrink-0">Do it with</span>
              <Select value={who} onChange={(e) => setPicked(e.target.value)} data-ask-ai-who>
                <option value={CLOUD}>Beacon Cloud</option>
                {apps.filter((a) => a.id !== CLOUD).map((a) => (
                  <option key={a.id} value={a.id}>
                    {WHO[a.id]?.name ?? a.name}
                  </option>
                ))}
                <option value={COPY}>Copy for an open session</option>
              </Select>
            </label>
            <p className="text-label text-text-muted" data-ask-ai-about>
              {signIn ? "Sign in to use Beacon Cloud: no other AI app needed." : WHO[who]?.about}
            </p>
          </div>
          <Button look="primary" disabled={!targets || (!signIn && !text.trim())} onClick={() => (signIn ? host.app("app.settings:ai") : void ask())} data-ask-ai-send>
            {signIn ? "Sign In…" : who === COPY ? "Copy" : "Ask AI"}
          </Button>
        </>
      ) : tab === "history" ? (
        <History done={done} host={host} />
      ) : (
        <Credits account={account} host={host} />
      )}
      </div>
    </div>
  );
}

const ACTIONS: Record<string, string> = { ask: "Ask AI", edit: "Edit", fix: "Fix round", motion: "Motion graphic", voice: "Voice cleaning", music: "Music", broll: "B-roll", cut: "Cuts" };

/** Beacon Cloud's credits: what's left, of the plan and when it resets, what they went on (one pool, nothing capped per action), Upgrade and Sign Out. */
function Credits({ account: a, host }: { account: CloudAccount | undefined; host: AskHost }) {
  if (!a?.signedIn) return <p className="text-label text-text-muted">Sign in to Beacon Cloud in Settings › AI to see your credits.</p>;
  const used = creditsUsed(a);
  const actions = Object.entries(a.byAction ?? {})
    .filter(([, n]) => n > 0)
    .sort((x, y) => y[1] - x[1]);
  const top = a.plan === "Pro";
  const signOut = async () => {
    await host.appQuery("cloud.signOut").catch(() => {});
    replica.askAi("ask");
    dispatchEvent(new Event(ACCOUNT_CHANGED));
  };
  const resets = a.resets !== undefined && a.plan !== "Free" && !a.unlimited ? ` · resets ${new Date(a.resets * 1000).toLocaleDateString(undefined, { day: "numeric", month: "short" })}` : "";
  return (
    <div className="flex flex-col gap-4" data-ask-ai-credits>
      <div className="flex items-center gap-3">
        {used !== undefined && <CreditRing used={used} size={44} />}
        <div className="flex flex-col">
          <span className="text-title font-semibold text-text-strong" data-credits-left>
            {a.unlimited ? "Unlimited" : `${a.left ?? 0} credits left`}
          </span>
          <span className="text-label text-text-muted">
            {a.plan ?? "Beacon Cloud"}
            {a.unlimited ? " · while testing" : ` · ${a.used ?? 0} of ${(a.used ?? 0) + (a.left ?? 0)} used${resets}`}
          </span>
        </div>
      </div>
      {actions.length > 0 && (
        <div className="flex flex-col gap-1">
          <span className="text-caption text-text-muted">Spent on</span>
          <ul className="flex flex-col" data-credits-spent>
            {actions.map(([k, n]) => (
              <li key={k} className="flex justify-between py-0.5 text-label text-text">
                <span>{ACTIONS[k] ?? k}</span>
                <span className="tabular-nums text-text-muted">{n}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="flex flex-col gap-1">
        {/* Pro has nothing above it: its plan is managed in the web app. */}
        <Button look={top ? "solid" : "primary"} onClick={() => host.openUrl(top ? a.accountUrl : UPGRADE_URL)} data-ask-ai-account>
          {top ? "Manage Plan" : "Upgrade"}
        </Button>
        <Button look="quiet" onClick={() => void signOut()} data-credits-sign-out>
          Sign Out
        </Button>
      </div>
    </div>
  );
}

function History({ done, host }: { done: DoneComment[]; host: AskHost }) {
  if (!done.length) return <p className="text-label text-text-muted" data-ask-ai-history-empty>Comments the AI or you mark done show here, with where they were and who did them.</p>;
  return (
    <ul className="flex flex-col" data-ask-ai-history>
      {done.map((c) => {
        const a = ticksToSeconds(c.start);
        return (
          <li key={`${c.id}-${c.at}`}>
            <button type="button" className="flex w-full flex-col items-start rounded-md px-2 py-1.5 text-left hover:bg-control" title="Go there" onClick={() => host.run("playhead.set", { time: a })} data-ask-ai-done={c.id}>
              <span className="line-clamp-2 text-body text-text-strong">{c.text}</span>
              {c.files && <span className="text-label text-text-muted">With {c.files.map((f) => f.name).join(", ")}</span>}
              {c.note && <span className="text-label text-text">{c.note}</span>}
              <span className="text-label text-text-muted">
                {c.end !== undefined ? `${clock(a)}–${clock(ticksToSeconds(c.end))}` : clock(a)} · {c.by ? agentName(c.by) : "You"} · {ago(c.at)}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
