import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { FeatureRegistry, secondsToTicks, SessionStore, ticksToSeconds, type Comment, type Project } from "@beacon/model";
import { clipComment } from "../src/comment-editor";
import type { Init } from "../src/rpc";
import { replica, useView } from "../src/store";
import { Timeline } from "../src/timeline";
import { REVIEW, type CloudComment, type FromPage, type ToPage } from "./protocol";

/**
 * Beacon's own timeline, read-only, for a version on Beacon Cloud (an iframe in its review page): the layers as Beacon
 * shows them, where the only edits are comments. Playhead, selection and zoom run on Beacon's session commands here;
 * comments go to the page, which keeps them in Beacon Cloud and sends the list back; anything else is refused.
 */

const post = (m: FromPage) => parent.postMessage({ [REVIEW]: m }, location.origin);

/** Cloud's comments as the document holds them (ticks); resolved ones are done, so not on the timeline. */
const asDocument = (list: CloudComment[]): Comment[] =>
  list
    .filter((c) => c.resolved !== true)
    .map((c) => ({ id: c.id, start: secondsToTicks(c.time), ...(c.end !== undefined ? { end: secondsToTicks(c.end) } : {}), text: c.text }))
    .sort((a, b) => a.start - b.start);

let sessions: SessionStore | undefined;
let rev = 0;
const project = () => replica.get().project!;

/** Moves the playhead as the page's video plays, without telling the page back. */
function follow(time: number) {
  const s = replica.get().session;
  if (!sessions || !s || Math.abs(s.playhead - time) < 1e-3) return;
  replica.session(sessions.run("playhead.set", { time }, project()).session);
}

function run(command: string, args?: unknown) {
  if (!sessions) return;
  const a = (args ?? {}) as Record<string, unknown>;
  if (sessions.has(command)) {
    const { session, changed } = sessions.run(command, args, project());
    replica.session(session);
    if (changed.includes("playhead")) post({ type: "seek", time: session.playhead });
    if (changed.includes("playing")) post({ type: session.playing ? "play" : "pause" });
    return;
  }
  if (command === "comment.add") return post({ type: "comment.add", time: a.start as number, ...(a.end !== undefined ? { end: a.end as number } : {}), text: a.text as string });
  if (command === "comment.set") {
    const c = project().comments.find((x) => x.id === a.comment);
    if (!c) return;
    return post({
      type: "comment.set",
      id: c.id,
      ...(a.text !== undefined ? { text: a.text as string } : {}),
      ...(a.start !== undefined ? { time: a.start as number } : {}),
      ...(a.end !== undefined ? { end: a.end as number | null } : {}),
    });
  }
  if (command === "comment.remove") return post({ type: "comment.remove", id: a.comment as string });
  replica.status("Only comments here: right-click a clip, or drag on the Comments lane");
}

/** Esc, as in Beacon: what's picked is let go and the in/out range cleared, leaving an open menu to close by itself. */
function letGo() {
  if (!sessions || document.querySelector('[role="menu"]')) return;
  replica.section(undefined);
  replica.comment(undefined);
  run("selection.clear", { range: true });
}

/** A menu of the page's own where the app shows a native one: at the pointer, closed by a click elsewhere or Esc. */
interface Menu {
  x: number;
  y: number;
  items: { label: string; act: () => void; danger?: boolean }[];
}

let pointer = { x: 0, y: 0 };
addEventListener("contextmenu", (e: MouseEvent) => (pointer = { x: e.clientX, y: e.clientY }), true);

function Review({ init }: { init: Init }) {
  const p = useView((s) => s.project);
  const session = useView((s) => s.session);
  const waveforms = useView((s) => s.waveforms);
  const thumbs = useView((s) => s.thumbs);
  const status = useView((s) => s.status);
  const [menu, setMenu] = useState<Menu>();
  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(undefined);
    const esc = (e: KeyboardEvent) => e.key === "Escape" && close();
    addEventListener("pointerdown", close);
    addEventListener("keydown", esc);
    return () => {
      removeEventListener("pointerdown", close);
      removeEventListener("keydown", esc);
    };
  }, [menu]);
  if (!p || !session) return <div className="flex h-full items-center justify-center text-label text-text-muted">Loading the timeline…</div>;
  const open = (items: Menu["items"]) => setMenu({ ...pointer, items });
  return (
    <div className="relative flex h-full flex-col bg-app" data-review>
      <div className="flex min-h-0 flex-1 flex-col">
        <Timeline
          project={p}
          session={session}
          waveforms={waveforms}
          thumbs={thumbs}
          clipTypes={init.clipTypes}
          nested={init.nested}
          run={run}
          menu={(clip) => open([{ label: "Comment on Clip", act: () => clipComment(clip) }])}
          trackMenu={() => {}}
          sectionMenu={(id) => {
            const s = p.sections.find((x) => x.id === id);
            if (s) open([{ label: "Comment on Section", act: () => replica.editComment({ start: ticksToSeconds(s.start), end: ticksToSeconds(s.end) }) }]);
          }}
          commentMenu={(id) => {
            const c = p.comments.find((x) => x.id === id);
            if (!c) return;
            open([
              { label: "Edit Comment", act: () => replica.editComment({ id: c.id, start: ticksToSeconds(c.start) }) },
              { label: "Delete Comment", act: () => run("comment.remove", { comment: c.id }), danger: true },
            ]);
          }}
          dropFiles={() => replica.status("Only comments here: send footage from Beacon")}
        />
      </div>
      {status && (
        <div className="pointer-events-none absolute right-3 bottom-3 rounded-md bg-panel px-2.5 py-1.5 text-label text-text-muted shadow-xl" data-review-status>
          {status}
        </div>
      )}
      {menu && (
        <div
          role="menu"
          className="fixed z-50 min-w-44 rounded-lg border border-divider bg-panel p-1 shadow-2xl"
          style={{ left: Math.min(menu.x, innerWidth - 190), top: Math.min(menu.y, innerHeight - 8 - menu.items.length * 30) }}
          onPointerDown={(e) => e.stopPropagation()}
        >
          {menu.items.map((i) => (
            <button
              key={i.label}
              type="button"
              role="menuitem"
              className={`block w-full rounded-md px-2.5 py-1.5 text-left text-label hover:bg-white/8 ${i.danger ? "text-red-400" : "text-text-strong"}`}
              onClick={() => {
                setMenu(undefined);
                i.act();
              }}
            >
              {i.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

const init = (await (await fetch("init.json")).json()) as Init;
replica.init(init);
// Clears the status a refused edit left, after a while.
let statusTimer: ReturnType<typeof setTimeout> | undefined;
replica.subscribe(() => {
  if (!replica.get().status) return;
  clearTimeout(statusTimer);
  statusTimer = setTimeout(() => replica.get().status && replica.status(""), 3000);
});

// The page's player keys, which reach this frame instead of the page once the timeline has been clicked.
const PLAYER_KEYS = new Set([" ", "k", "j", "l", "arrowleft", "arrowright", "i", "o", "c", "escape"]);

// ⌫ removes the comment picked on the Comments lane, as in Beacon (where the editor around the timeline does it);
// the player's keys go to the page.
addEventListener("keydown", (e: KeyboardEvent) => {
  const target = e.target as HTMLElement | null;
  if (target?.closest("textarea, input, [contenteditable]") || e.metaKey || e.ctrlKey) return;
  if (PLAYER_KEYS.has(e.key.toLowerCase())) {
    e.preventDefault();
    if (e.key === "Escape") letGo();
    post({ type: "key", key: e.key, shift: e.shiftKey });
    return;
  }
  if (e.key !== "Backspace" && e.key !== "Delete") return;
  const picked = replica.get().comment;
  if (!picked || !replica.get().project?.comments.some((c) => c.id === picked)) return;
  e.preventDefault();
  replica.comment(undefined);
  run("comment.remove", { comment: picked });
});

addEventListener("message", (e: MessageEvent) => {
  if (e.origin !== location.origin || e.source !== parent) return;
  const m = (e.data as Record<string, ToPage> | null)?.[REVIEW];
  if (!m) return;
  if (m.type === "load") {
    const doc: Project = { ...m.project, comments: asDocument(m.comments) };
    sessions = new SessionStore(new FeatureRegistry(), doc);
    rev = 0;
    replica.opened({ path: m.name, name: m.name, project: doc, session: sessions.state, rev });
  } else if (m.type === "comments") {
    if (replica.get().project) replica.patches([{ op: "replace", path: ["comments"], value: asDocument(m.comments) }], ++rev);
  } else if (m.type === "time") follow(m.time);
  else if (m.type === "escape") letGo();
});

createRoot(document.getElementById("root")!).render(<Review init={init} />);
post({ type: "ready" });
