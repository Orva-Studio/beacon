import { type RefObject, useEffect, useMemo, useRef, useState } from "react";
import { Button, Modal, Toggle } from "./controls";
import { useQuery } from "./query";
import { useView } from "./store";
import type { Host } from "./app";

/** The preview is a sandboxed frame: script runs, but it can't reach Beacon (another origin), so the time is posted to it. */
const SEEKER = `<script>addEventListener("message", (e) => { if (typeof e.data?.t === "number" && window.__seek) window.__seek(e.data.t); }); parent.postMessage("beacon-page", "*");</script>`;

type Shape = "wide" | "tall";

interface Listed {
  id: string;
  /** The shape it was listed for. */
  shape: Shape;
  name: string;
  description: string;
  cloud: boolean;
  made: boolean;
  /** Its preview's, changed when it is made again. */
  previewId?: string;
  /** Its preview recorded: a path beside this page for Beacon's own, "made:<time>" for one in this Mac's cache. */
  video?: string;
  /** Being made now (maybe asked for before the dialog opened). */
  making: boolean;
}

type Page = { page: string; width: number; height: number; length: number };

/** A made preview, asked for on its own: each page holds its libraries, too much to send again with every change to the list. */
function MadePreview(props: { host: Host; style: string; shape: Shape; id: string; box: { w: number; h: number } }) {
  // Asked for and run only near the view: a long list's pages below aren't all loaded at once.
  const box = useRef<HTMLSpanElement>(null);
  const near = useNear(box);
  return <span ref={box} className="absolute inset-0">{near && <MadePage {...props} />}</span>;
}

function MadePage({ host, style, shape, id, box }: { host: Host; style: string; shape: Shape; id: string; box: { w: number; h: number } }) {
  const page = useQuery<Page>(host, "motion.previewPage", { style, shape, previewId: id }, id);
  return page ? <LivePage {...page} box={box} /> : null;
}

/** Whether the element is within 200 px of the view. */
function useNear(el: RefObject<HTMLElement | null>) {
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const at = el.current;
    if (!at) return;
    const watch = new IntersectionObserver(([e]) => setSeen(!!e?.isIntersecting), { rootMargin: "200px" });
    watch.observe(at);
    return () => watch.disconnect();
  }, [el]);
  return seen;
}

/**
 * Recorded previews as blob URLs, the last few dozen kept (well under 1 MB each): shown again, switched between 16:9 and
 * 9:16 or the dialog reopened, a card plays at once instead of loading again. Always blobs: the app's views:// scheme
 * serves images, but WebKit's video can't load from it.
 */
const videos = new Map<string, Promise<string>>();
const loaded = new Map<string, string>();
const KEPT = 24;
/** Each one's first frame, so a card shown again has a picture before its video starts. */
const posters = new Map<string, string>();

function keep(key: string, url: string) {
  loaded.delete(key);
  loaded.set(key, url);
  while (loaded.size > KEPT) {
    const [old, gone] = loaded.entries().next().value!;
    loaded.delete(old);
    videos.delete(old);
    posters.delete(old);
    URL.revokeObjectURL(gone);
  }
}
const videoKey = (src: string, id: string) => (src.startsWith("made:") ? `${src}:${id}` : src);

function loadVideo(host: Host, style: string, shape: Shape, id: string, src: string): Promise<string> {
  const key = videoKey(src, id);
  let p = videos.get(key);
  if (!p) {
    const bytes =
      src.startsWith("made:")
        ? host.query("motion.previewVideo", { style, shape, previewId: id }).then((r) => Uint8Array.from(atob((r as { data: string }).data), (c) => c.charCodeAt(0)))
        : fetch(src).then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(`${r.status}`))));
    p = bytes.then((b) => {
      const url = URL.createObjectURL(new Blob([b], { type: "video/mp4" }));
      keep(key, url);
      return url;
    });
    p.catch(() => videos.delete(key));
    videos.set(key, p);
  }
  return p;
}

/** A recorded preview on a loop: it shows at once, where a live page starts its libraries first. */
function PreviewVideo({ host, style, shape, id, src, onFail }: { host: Host; style: string; shape: Shape; id: string; src: string; onFail: () => void }) {
  const key = videoKey(src, id);
  const [url, setUrl] = useState(() => loaded.get(key));
  // Loaded once near the view, played only in it: a long list's cards below aren't all fetched and decoded at once.
  const box = useRef<HTMLSpanElement>(null);
  const seen = useNear(box);
  const near = seen || !!url;
  useEffect(() => {
    if (!near) return;
    const ready = loaded.get(key);
    if (ready) {
      keep(key, ready);
      return setUrl(ready);
    }
    let live = true;
    loadVideo(host, style, shape, id, src).then(
      (u) => live && setUrl(u),
      () => live && onFail(),
    );
    return () => {
      live = false;
    };
  }, [host, style, shape, id, src, key, onFail, near]);
  const [playing, setPlaying] = useState(false);
  const video = useRef<HTMLVideoElement>(null);
  // React sets `muted` as a property only, which autoplay doesn't count: muted and started here.
  useEffect(() => {
    const v = video.current;
    if (!v || !url) return;
    v.muted = true;
    if (seen) void v.play().catch(() => {});
    else v.pause();
  }, [url, seen]);
  const keepPoster = () => {
    const v = video.current;
    if (!v || posters.has(key) || !v.videoWidth) return;
    const c = document.createElement("canvas");
    [c.width, c.height] = [v.videoWidth, v.videoHeight];
    c.getContext("2d")?.drawImage(v, 0, 0);
    posters.set(key, c.toDataURL("image/jpeg", 0.85));
  };
  const poster = posters.get(key);
  return (
    <span ref={box} className="absolute inset-0">
      {poster && <img className="absolute inset-0 size-full object-cover" src={poster} alt="" />}
      {url && (
        <video
          ref={video}
          className="absolute inset-0 size-full object-cover"
          src={url}
          loop
          muted
          playsInline
          onLoadedData={keepPoster}
          onPlaying={() => setPlaying(true)}
          onError={onFail}
          data-style-video
          data-style-playing={playing || undefined}
        />
      )}
    </span>
  );
}

/** A card's longer side, in points: a 16:9 card is this wide, a 9:16 one this tall. */
const CARD = 288;

/**
 * A preview's page playing on a loop in a sandboxed frame, as Edit Code's preview does: sent the page once the frame
 * says it's there, then its time each animation frame.
 */
function LivePage({ page, width, height, length, box }: { page: string; width: number; height: number; length: number; box: { w: number; h: number } }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [ready, setReady] = useState(false);
  // As Edit Code's preview: each load of the frame says it's there, then its page does; a load neither says is the
  // page navigating away (its policy can't forbid that), so the frame is taken down.
  const loads = useRef(0);
  const said = useRef(0);
  const [left, setLeft] = useState(false);
  useEffect(() => {
    setReady(false);
    setLeft(false);
    loads.current = 0;
    said.current = 0;
    const heard = (e: MessageEvent) => {
      if (e.source !== frame.current?.contentWindow) return;
      if (e.data === "beacon-frame") {
        said.current++;
        frame.current.contentWindow?.postMessage({ page: page.replace(/<\/body>/, `${SEEKER}</body>`) }, "*");
      } else if (e.data === "beacon-page") {
        said.current++;
        setReady(true);
      }
    };
    addEventListener("message", heard);
    return () => removeEventListener("message", heard);
  }, [page]);
  // Each is a whole page at full size: played only while in view, at the 30 a second graphics are drawn at.
  const [seen, setSeen] = useState(true);
  useEffect(() => {
    const el = frame.current;
    if (!el) return;
    const watch = new IntersectionObserver(([e]) => setSeen(!!e?.isIntersecting));
    watch.observe(el);
    return () => watch.disconnect();
  }, [left]);
  useEffect(() => {
    if (!ready || !seen) return;
    const from = performance.now();
    let raf = 0;
    let last = -1;
    const step = (now: number) => {
      const f = Math.floor(((now - from) / 1000) * 30);
      if (f !== last) {
        last = f;
        frame.current?.contentWindow?.postMessage({ t: (f / 30) % length }, "*");
      }
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [ready, seen, length]);
  const scale = Math.min(box.w / width, box.h / height);
  if (left)
    return (
      <span className="absolute inset-0 flex items-center justify-center p-3 text-center text-caption text-danger" data-style-left>
        This preview tried to open another page, so it stopped.
      </span>
    );
  return (
    <iframe
      key={page}
      ref={frame}
      title="Style preview"
      sandbox="allow-scripts"
      src="motion-frame.html"
      tabIndex={-1}
      onLoad={() => {
        const n = ++loads.current;
        // Its message can arrive just after the load event.
        setTimeout(() => n === loads.current && said.current < n && setLeft(true), 500);
      }}
      style={{ width, height, transform: `scale(${scale})`, transformOrigin: "0 0", border: 0, pointerEvents: "none" }}
      data-style-playing={ready ? "" : undefined}
    />
  );
}

/**
 * The motion graphics styles (the user's skills, on this Mac and in Beacon Cloud), a row each: a short sample made in
 * it, playing, with its name on it, in 16:9 or 9:16. A click picks one; previews not made yet are made when asked, as
 * each costs a Make.
 */
export function StylePicker({
  host,
  current,
  wide,
  planner,
  onPick,
  onImport,
  importError,
  onClose,
}: {
  host: Host;
  current: string | undefined;
  /** The project is landscape: 16:9 first. */
  wide: boolean;
  planner: string;
  onPick: (id: string | null) => void;
  onImport: () => void;
  /** Why the last Import Style failed: shown here, the tab's own note being behind the dialog. */
  importError?: string;
  onClose: () => void;
}) {
  const [shape, setShape] = useState<Shape>(wide ? "wide" : "tall");
  // A recording that won't play: its page plays live in its place.
  const [unplayable, setUnplayable] = useState<ReadonlySet<string>>(new Set());
  const fails = useMemo(() => new Map<string, () => void>(), []);
  const failed = (id: string) => {
    let f = fails.get(id);
    if (!f) fails.set(id, (f = () => setUnplayable((u) => new Set(u).add(id))));
    return f;
  };
  // Asked again as previews start and end, and when the skills change.
  const made = useView((v) => v.tasks.flatMap((t) => (t.label.startsWith("Style Preview") ? [t.state] : [])).join());
  const skills = useView((v) => v.preferences.find((p) => p.id === "motionSkills")?.value);
  // One being made in another project's window says nothing here when done: asked again every few seconds meanwhile.
  const [tick, setTick] = useState(0);
  const listed = useQuery<Listed[]>(host, "motion.previews", { shape }, `${made} ${skills} ${tick}`);
  // The next ask only once this answer is in: a slow answer isn't overtaken by the next ask, so it isn't thrown away.
  useEffect(() => {
    if (!listed?.some((k) => k.making)) return;
    const t = setTimeout(() => setTick((n) => n + 1), 2000);
    return () => clearTimeout(t);
  }, [listed]);
  // Just switched, the other shape's list is still the last answer: not shown as this one's.
  const styles = listed?.every((k) => k.shape === shape) ? listed : undefined;
  // The other shape's first recordings loaded as the dialog opens, so switching shows them at once (the rest as
  // scrolled to); this shape's load as their cards show.
  useEffect(() => {
    for (const sh of [shape === "wide" ? "tall" : "wide"] as const)
      void host
        .query("motion.previews", { shape: sh })
        .then((list) => {
          for (const k of (list as Listed[]).filter((x) => x.previewId && x.video).slice(0, KEPT / 3)) void loadVideo(host, k.id, sh, k.previewId!, k.video!).catch(() => {});
        })
        .catch(() => {});
  }, [host, made, skills, shape]);
  const [making, setMaking] = useState<string[]>([]);
  // Done (made or failed) once none is running: a failed one is offered again.
  const running = useView((v) => v.tasks.some((t) => t.label.startsWith("Style Preview") && t.state === "running"));
  const wasRunning = useRef(false);
  useEffect(() => {
    if (wasRunning.current && !running) setMaking([]);
    wasRunning.current = running;
  }, [running]);
  // Once the list says one is being made it speaks for it: failed or cancelled, it's offered again though others run.
  // A job ending (even one failing before it was seen running) asks the list again, and what it doesn't call being made
  // is offered again.
  const ended = useView((v) => v.tasks.filter((t) => t.label.startsWith("Style Preview") && t.state !== "running").length);
  const settle = useRef(false);
  useEffect(() => {
    if (!ended) return;
    settle.current = true;
    setTick((n) => n + 1);
  }, [ended]);
  useEffect(() => {
    if (!listed) return;
    const settling = settle.current;
    settle.current = false;
    const making = new Set(listed.filter((k) => k.making).map((k) => `${k.id} ${shape}`));
    const told = new Set(listed.filter((k) => k.making || k.made).map((k) => `${k.id} ${shape}`));
    setMaking((was) => {
      const kept = was.filter((k) => (settling ? making.has(k) : !told.has(k)));
      return kept.length === was.length ? was : kept;
    });
  }, [listed, shape]);
  const busy = (s: Listed) => s.making || making.includes(`${s.id} ${shape}`);
  const missing = (styles ?? []).filter((s) => !s.made && !busy(s));
  const who = planner === "claude" ? "Claude" : planner === "gemini" ? "Gemini" : "OpenAI";
  const body = useRef<HTMLDivElement>(null);
  const make = (ids: string[]) => {
    // The button pressed goes once its previews are being made: the keys (Esc) stay with the dialog, not the editor.
    body.current?.focus();
    setMaking((was) => [...was, ...ids.map((id) => `${id} ${shape}`)]);
    for (const id of ids) host.run("motion.preview", { style: id, shape });
  };
  const box = shape === "wide" ? { w: CARD, h: Math.round((CARD * 9) / 16) } : { w: Math.round((CARD * 9) / 16), h: CARD };
  return (
    <Modal
      title="Motion Graphics Style"
      width={640}
      onClose={onClose}
      header={
        <div className="ml-auto w-32">
          <Toggle
            value={shape}
            options={[
              { value: "wide", label: "16:9" },
              { value: "tall", label: "9:16" },
            ]}
            onChange={setShape}
            data-style-shape
          />
        </div>
      }
    >
      <div ref={body} tabIndex={-1} className="flex flex-col gap-3 outline-none" data-style-picker data-style-count={styles?.length}>
        {/* 16:9 cards a row each, their words beside them; 9:16 ones side by side, three across, their words under. */}
        <div className={`scroll-y max-h-[560px] gap-3 ${shape === "wide" ? "flex flex-col" : "grid grid-cols-3"}`}>
          {styles?.length === 0 && <p className="text-text-faint">No styles yet: import a skill's SKILL.md, or keep skills in Beacon Cloud.</p>}
          {styles?.map((s) => {
            const inMaking = busy(s);
            const picked = s.id === current;
            return (
              <div key={s.id} className={`flex rounded-lg p-2 ${shape === "wide" ? "gap-4" : "flex-col items-center gap-2"} ${picked ? "bg-accent-wash" : "hover:bg-tile-hover"}`} data-style={s.id}>
                <button
                  type="button"
                  className="relative shrink-0 overflow-hidden rounded-md bg-[repeating-conic-gradient(#3a3a3a_0_25%,#2e2e2e_0_50%)] bg-[length:16px_16px]"
                  style={{ width: box.w, height: box.h }}
                  onClick={() => onPick(s.id)}
                  title={`Use ${s.name}`}
                  data-style-card
                >
                  {s.previewId && s.video && !unplayable.has(s.previewId) ? (
                    <PreviewVideo host={host} style={s.id} shape={shape} id={s.previewId} src={s.video} onFail={failed(s.previewId)} />
                  ) : s.previewId ? (
                    <MadePreview host={host} style={s.id} shape={shape} id={s.previewId} box={box} />
                  ) : (
                    <span className="absolute inset-0 flex items-center justify-center text-caption text-text-faint">
                      {inMaking ? <span className="inline-block size-4 animate-spin rounded-full border-2 border-text-faint border-t-transparent" data-style-making /> : "No preview yet"}
                    </span>
                  )}
                  <span className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/80 to-transparent px-3 pt-6 pb-2 text-left font-medium text-white" data-style-name>
                    {s.name}
                  </span>
                </button>
                <div className={`flex min-w-0 flex-1 flex-col gap-2 ${shape === "wide" ? "py-1" : "w-full"}`}>
                  <span className={`text-text-muted ${shape === "wide" ? "line-clamp-4" : "line-clamp-2 text-caption"}`}>{s.description || (s.cloud ? "In Beacon Cloud." : "")}</span>
                  {s.cloud && <span className="text-caption text-text-faint">Beacon Cloud</span>}
                  <div className="mt-auto flex gap-2">
                    {picked ? (
                      <span className="py-1 text-accent" data-style-in-use>
                        In use
                      </span>
                    ) : (
                      <Button look="primary" onClick={() => onPick(s.id)} data-style-use>
                        Use
                      </Button>
                    )}
                    {!s.made && !inMaking && planner !== "apple" && (
                      <Button look="quiet" onClick={() => make([s.id])} title={`One short sample, made by ${who} on your key`} data-style-make>
                        Make Preview
                      </Button>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
        {planner === "apple" && <p className="text-caption text-text-faint">Previews need OpenAI or Claude (Settings › AI).</p>}
        <div className="flex items-center gap-2">
          <Button look="quiet" onClick={onImport} data-style-import>
            Import Style…
          </Button>
          <Button look="quiet" disabled={!current} onClick={() => onPick(null)} data-style-none>
            No Style
          </Button>
          {importError && (
            <span className="text-caption text-danger" data-style-import-error>
              {importError}
            </span>
          )}
          {planner !== "apple" && missing.length > 1 && (
            <div className="ml-auto">
              <Button look="quiet" onClick={() => make(missing.map((s) => s.id))} title={`One short sample in each, made by ${who} on your key`} data-style-make-all>
                Make {missing.length} Previews
              </Button>
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
}
