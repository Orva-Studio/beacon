import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { CloudAccount } from "@beacon/features";
import { agentName, projectDuration, ticksToSeconds, type DoneComment, type Project } from "@beacon/model";
import type { Host } from "./app";
import { Button, Icon, TextArea } from "./controls";
import { RoundedMask } from "./controls/rounded-mask";
import { syncNativeView } from "./native-view";
import { replica, useView } from "./store";
import { sendToAi, type SendHost } from "./send-to-ai";
import { SIDE_PANEL } from "./side-panel";

type AskHost = SendHost & Pick<Host, "run" | "openUrl">;

const SUGGESTIONS = [
  { label: "Rough cut", prompt: "Rough cut the whole video: cut retakes, false starts and long pauses, keep the last full take." },
  { label: "Remove silences", prompt: "Remove the long silences, keeping natural pauses." },
  { label: "Captions", prompt: "Add captions, a few words at a time, in my usual style." },
  { label: "Music", prompt: "Put calm music under the whole video, ducked under my voice." },
  { label: "Tighten for a Short", prompt: "Tighten this into a Short under 60 seconds: the strongest hook first, then the key points." },
];

const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

const ago = (iso: string) => {
  const m = Math.round((Date.now() - Date.parse(iso)) / 60_000);
  return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : new Date(iso).toLocaleDateString();
};

/** The project as the window has it once it holds a comment with this text: a new comment arrives as a patch. */
async function withComment(text: string): Promise<Project | undefined> {
  for (let i = 0; i < 40; i++) {
    const p = replica.get().project;
    if (p?.comments.some((c) => c.text === text)) return p;
    await new Promise((r) => setTimeout(r, 50));
  }
  return replica.get().project;
}

/** Sent on the window when the account changed here (signed out): it's asked for again. */
const ACCOUNT_CHANGED = "beacon-cloud-account";

/** Beacon Cloud's account, asked for when the window opens, when it comes to the front and every few minutes after: the ring and its credits menu. */
export function useCloudAccount(host: Pick<Host, "appQuery">, again?: unknown): CloudAccount | undefined {
  const [account, setAccount] = useState<CloudAccount>();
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
  // oxlint-disable-next-line react-hooks/exhaustive-deps -- asked again when `again` changes, not on every host
  }, [again]);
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

/** The top bar's AI button, with Beacon Cloud's credits ring beside it while signed in (its own menu). Open, the button is the panel's tab, joined to it across the gap. */
export function AskAiButton({ account, host }: { account: CloudAccount | undefined; host: Pick<Host, "openUrl" | "appQuery"> }) {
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
  return (
    // Clear of the panel's rounded corner, so the open tab rises from its straight top edge; it never moves.
    <div className="mr-2 flex items-center gap-0.5 electrobun-webkit-app-region-no-drag">
      {used !== undefined && <CreditsMenu account={account!} used={used} host={host} />}
      <button
        type="button"
        title="Ask AI to edit, and see what it did"
        onClick={() => replica.askAi(open ? undefined : "ask")}
        data-ask-ai-button
        aria-pressed={!!open}
        className={`relative flex size-7 items-center justify-center ${open ? "rounded-t-md border border-b-0 border-accent/40 bg-panel text-accent" : "rounded-md text-text-muted hover:bg-control hover:text-text-strong"}`}
      >
        <Icon name="sparkle" filled={!!open} />
        {open && gap > 0 && (
          // Down to the panel, a pixel into it to cover its border there.
          <span className="pointer-events-none absolute -inset-x-px top-full z-50 border-x border-accent/40 bg-panel" style={{ height: gap + 1 }} aria-hidden />
        )}
      </button>
    </div>
  );
}

const UPGRADE_URL = "https://app.beaconedit.com/?page=upgrade";

type Tab = "ask" | "history";

/** The AI panel, in the right column in place of the properties: a prompt for the whole video (kept as a comment over all of it, then sent to AI), and the done comments. */
export function AskAiPanel({ project, host, account }: { project: Project; host: AskHost; account: CloudAccount | undefined }) {
  const tab = useView((v) => v.askAi);
  const [text, setText] = useState("");
  if (!tab) return null;
  const done = [...(project.doneComments ?? [])].reverse();
  const ask = async () => {
    const prompt = text.trim();
    if (!prompt) return;
    const end = ticksToSeconds(projectDuration(project));
    host.run("comment.add", { start: 0, ...(end > 0 ? { end } : {}), text: prompt }, "Ask AI");
    setText("");
    const now = await withComment(prompt);
    if (now) await sendToAi(host, now);
  };
  const tabButton = (id: Tab, label: string) => (
    <button type="button" className={`px-2 py-1 text-label ${tab === id ? "font-semibold text-text-strong" : "text-text-muted hover:text-text-strong"}`} onClick={() => replica.askAi(id)} data-ask-ai-tab={id}>
      {label}
    </button>
  );
  return (
    <div className={`panel-card flex ${SIDE_PANEL} shrink-0 flex-col gap-3 overflow-x-hidden scroll-y p-3 text-body ring-1 ring-accent/40`} data-ask-ai-panel>
      <div className="flex items-center gap-1">
        {tabButton("ask", "Ask")}
        {tabButton("history", `History${done.length ? ` (${done.length})` : ""}`)}
      </div>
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
            data-ask-ai-prompt
          />
          <div className="flex flex-wrap gap-1">
            {SUGGESTIONS.map((s) => (
              <button key={s.label} type="button" className="rounded-full bg-control px-2.5 py-1 text-label text-text hover:text-text-strong" onClick={() => setText(s.prompt)} data-ask-ai-suggestion={s.label}>
                {s.label}
              </button>
            ))}
          </div>
          <p className="text-label text-text-muted">For one part of the video, leave a comment on the timeline instead. Each is sent along with this.</p>
          <Button look="primary" disabled={!text.trim()} onClick={() => void ask()} data-ask-ai-send>
            Ask AI
          </Button>
        </>
      ) : (
        <History done={done} host={host} />
      )}
    </div>
  );
}

const ACTIONS: Record<string, string> = { edit: "Edit", fix: "Fix round", motion: "Motion graphic", voice: "Voice cleaning", music: "Music", broll: "B-roll", cut: "Cuts" };

/** The credits ring's menu, under it: the plan, credits used and left, what they went on, Upgrade and Sign Out. */
function CreditsMenu({ account: a, used, host }: { account: CloudAccount; used: number; host: Pick<Host, "openUrl" | "appQuery"> }) {
  const [at, setAt] = useState<{ right: number; top: number }>();
  const pop = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    syncNativeView();
    if (!at) return;
    const away = (e: PointerEvent) => {
      if (pop.current?.contains(e.target as Node) || button.current?.contains(e.target as Node)) return;
      setAt(undefined);
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setAt(undefined);
    addEventListener("pointerdown", away, true);
    addEventListener("keydown", esc);
    return () => {
      removeEventListener("pointerdown", away, true);
      removeEventListener("keydown", esc);
      syncNativeView();
    };
  }, [at]);
  const actions = Object.entries(a.byAction ?? {}).filter(([, n]) => n > 0);
  const most = Math.max(1, ...actions.map(([, n]) => n));
  const top = a.plan === "Pro";
  const signOut = async () => {
    setAt(undefined);
    await host.appQuery("cloud.signOut").catch(() => {});
    dispatchEvent(new Event(ACCOUNT_CHANGED));
  };
  return (
    <>
      <button
        type="button"
        ref={button}
        className={`flex size-7 items-center justify-center rounded-md hover:bg-control ${at ? "bg-control" : ""}`}
        title={`Beacon Cloud: ${a.used} of ${a.used! + a.left!} credits used`}
        aria-expanded={!!at}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setAt(at ? undefined : { right: Math.max(4, innerWidth - r.right), top: r.bottom + 6 });
        }}
        data-credits-ring={Math.round(used * 100)}
      >
        <CreditRing used={used} />
      </button>
      {at && (
        // Masked out of the native canvas, which would otherwise draw over it.
        <div ref={pop} className="fixed z-50 flex w-72 flex-col gap-3 rounded-xl border border-divider bg-panel p-3 text-body shadow-2xl" style={at} data-credits-menu>
          <RoundedMask radius={12} />
          <div className="flex items-center gap-3">
            <CreditRing used={used} size={40} />
            <div className="flex flex-col">
              <span className="text-body font-semibold text-text-strong">{a.plan ?? "Beacon Cloud"}</span>
              <span className="text-label text-text-muted">
                {a.unlimited ? "Unlimited while testing" : `${a.used ?? 0} used · ${a.left ?? 0} left`}
                {a.resets !== undefined && a.plan !== "Free" && !a.unlimited ? ` · resets ${new Date(a.resets * 1000).toLocaleDateString(undefined, { day: "numeric", month: "short" })}` : ""}
              </span>
            </div>
          </div>
          {actions.length > 0 && (
            <ul className="flex flex-col gap-2">
              {actions.map(([k, n]) => (
                <li key={k} className="flex flex-col gap-1">
                  <span className="flex justify-between text-label text-text">
                    <span>{ACTIONS[k] ?? k}</span>
                    <span className="tabular-nums">{n}</span>
                  </span>
                  <span className="h-1 rounded-full bg-control">
                    <span className="block h-1 rounded-full bg-accent" style={{ width: `${(n / most) * 100}%` }} />
                  </span>
                </li>
              ))}
            </ul>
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
      )}
    </>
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
