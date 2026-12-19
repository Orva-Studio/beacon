import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { agentName, projectDuration, ticksToSeconds, type DoneComment, type Project } from "@beacon/model";
import type { Host } from "./app";
import { Button, Icon, TextArea } from "./controls";
import { replica, useView } from "./store";
import { sendToAi, type SendHost } from "./send-to-ai";

type AskHost = SendHost & Pick<Host, "run">;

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

/** The timeline toolbar's AI button: opens the panel to ask for an edit and to see what was done. */
export function AskAiButton() {
  const open = useView((v) => v.askAi);
  return (
    <Button look="icon" title="Ask AI to edit, and see what it did" onClick={() => replica.askAi(open ? undefined : "ask")} data-ask-ai-button aria-pressed={!!open}>
      <Icon name="sparkle" />
    </Button>
  );
}

/** The AI panel, opening up over the properties so the timeline and toasts stay clear: a prompt for the whole video (kept as a comment over all of it, then sent to AI), and the done comments. */
export function AskAiPanel({ project, host }: { project: Project; host: AskHost }) {
  const tab = useView((v) => v.askAi);
  const [text, setText] = useState("");
  const [at, setAt] = useState<{ right: number; bottom: number }>();
  useEffect(() => {
    if (!tab) return;
    // On the page itself, placed by the button: inside the timeline's bar the canvas would draw over it.
    const place = () => {
      const r = document.querySelector("[data-ask-ai-button]")?.getBoundingClientRect();
      if (r) setAt({ right: Math.max(8, innerWidth - r.right), bottom: innerHeight - r.top + 4 });
    };
    place();
    addEventListener("resize", place);
    return () => removeEventListener("resize", place);
  }, [tab]);
  if (!tab || !at) return null;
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
  const tabButton = (id: "ask" | "history", label: string) => (
    <button type="button" className={`px-2 py-1 text-label ${tab === id ? "font-semibold text-text-strong" : "text-text-muted hover:text-text-strong"}`} onClick={() => replica.askAi(id)} data-ask-ai-tab={id}>
      {label}
    </button>
  );
  return createPortal(
    <div style={{ right: at.right, bottom: at.bottom }} className="fixed z-50 flex w-[380px] flex-col gap-2 rounded-lg border border-divider bg-panel p-3 shadow-lg" data-ask-ai-panel>
      <div className="flex items-center gap-1">
        {tabButton("ask", "Ask")}
        {tabButton("history", `History${done.length ? ` (${done.length})` : ""}`)}
        <div className="flex-1" />
        <Button look="icon" title="Close" onClick={() => replica.askAi(undefined)}>
          <Icon name="x" />
        </Button>
      </div>
      {tab === "ask" ? (
        <>
          <TextArea
            rows={3}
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
          <div className="flex justify-end">
            <Button look="solid" disabled={!text.trim()} onClick={() => void ask()} data-ask-ai-send>
              Ask AI
            </Button>
          </div>
        </>
      ) : (
        <History done={done} host={host} />
      )}
    </div>,
    document.body,
  );
}

function History({ done, host }: { done: DoneComment[]; host: AskHost }) {
  if (!done.length) return <p className="text-label text-text-muted" data-ask-ai-history-empty>Comments the AI or you mark done show here, with where they were and who did them.</p>;
  return (
    <ul className="flex max-h-80 flex-col overflow-y-auto" data-ask-ai-history>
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
