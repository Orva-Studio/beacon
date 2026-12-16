import { type CSSProperties, type HTMLAttributes, type ReactNode, useEffect, useRef, useState } from "react";
import { Icon } from "./icons";

export interface ListOption {
  id: string;
  label: string;
  title?: string;
  /** A heading drawn over the first option of each run with it ("Your looks"). */
  group?: string;
  /** A picture beside the option's name (a shot's blueprint): the list then shows them large, the button small. */
  art?: string;
  /** The same as a class from art/art.css (`art-caption-classic`), for pictures inlined there. */
  artClass?: string;
  /** How the option's name is drawn, in the list and on the button (a font in its own face). */
  style?: CSSProperties;
  /** What draws it is on its way (a font's face): a spinner beside the name. */
  busy?: boolean;
}

/** A row of a searchable list, its group headings too: all one height, so only those in view are drawn. */
const ROW = 28;
/** Rows drawn past each edge of the view, so a scroll's next frame has them. */
const OVERSCAN = 8;
/** How long an option stays in view before `onSeen` hears of it: a fast scroll's rows pass by quicker. */
const DWELL_MS = 150;

/**
 * A choice from a list drawn by Beacon rather than the system (whose menus tell the page nothing while open), so
 * moving over an option can preview it: `onPreview` with the option under the pointer or keys, and null when the
 * pointer leaves the list or it closes without a choice. ↑↓ move, ↩ chooses, Esc closes. With `search` (its
 * placeholder), typing narrows the list to the names containing what's typed, and only the rows in view are drawn (the
 * fonts menu has thousands). `onSeen` (with `search`) hears of options that have stayed in view a moment, to load
 * what draws them; `loading` is said under them while more are on their way.
 * The button carries `data-value`, and each option `data-option`.
 */
export function ListSelect({
  options,
  value,
  onChange,
  onPreview,
  title,
  search,
  onSeen,
  loading,
  ...rest
}: { options: ListOption[]; value: string; onChange: (id: string) => void; onPreview?: (id: string | null) => void; title?: string; search?: string; onSeen?: (ids: string[]) => void; loading?: string } & Omit<HTMLAttributes<HTMLButtonElement>, "onChange">) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [query, setQuery] = useState("");
  const box = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const previewing = useRef(false);
  const onPreviewNow = useRef(onPreview);
  onPreviewNow.current = onPreview;
  const shown = options.find((o) => o.id === value);
  const pictures = options.some((o) => o.art || o.artClass);
  const needle = query.trim().toLowerCase();
  const listed = needle ? options.filter((o) => o.label.toLowerCase().includes(needle)) : options;
  const virtual = !!search && !pictures;
  const [view, setView] = useState({ top: 0, height: 288 });
  // Each option's row, its group's heading before it a row of its own.
  const rows: ({ heading: string } | { at: number })[] = [];
  const rowOf: number[] = [];
  if (virtual)
    listed.forEach((o, i) => {
      if (o.group && o.group !== listed[i - 1]?.group) rows.push({ heading: o.group });
      rowOf.push(rows.length);
      rows.push({ at: i });
    });
  const first = Math.max(0, Math.floor(view.top / ROW) - OVERSCAN);
  const last = Math.min(rows.length, Math.ceil((view.top + view.height) / ROW) + OVERSCAN);
  const inView = useRef<string[]>([]);
  inView.current = virtual
    ? rows.slice(Math.floor(view.top / ROW), Math.ceil((view.top + view.height) / ROW)).flatMap((r) => ("at" in r ? [listed[r.at]!.id] : []))
    : [];

  const preview = (id: string | null) => {
    if (id === null && !previewing.current) return;
    previewing.current = id !== null;
    onPreviewNow.current?.(id);
  };
  const close = () => {
    setOpen(false);
    preview(null);
  };
  const choose = (id: string) => {
    setOpen(false);
    // The edit lands before the preview ends, so the canvas doesn't flash the old look between them.
    previewing.current = false;
    onChange(id);
  };
  /** Scrolls option `i` into view, as little as it takes. */
  const reveal = (i: number) => {
    const el = list.current;
    if (!el || i < 0) return;
    if (!virtual) return void el.querySelector(`[data-index="${i}"]`)?.scrollIntoView({ block: "nearest" });
    // The list's own padding is above the rows.
    const top = rowOf[i]! * ROW + parseFloat(getComputedStyle(el).paddingTop);
    if (top < el.scrollTop) el.scrollTop = top;
    else if (top + ROW > el.scrollTop + el.clientHeight) el.scrollTop = top + ROW - el.clientHeight;
  };
  const show = (i: number, scroll: boolean) => {
    setActive(i);
    preview(listed[i]!.id);
    if (scroll) reveal(i);
  };

  useEffect(() => {
    if (!open) return;
    setQuery("");
    const at = options.findIndex((o) => o.id === value);
    setActive(at);
    (field.current ?? list.current)?.focus();
    reveal(at);
    // Measured as it resizes too: opened, it still shows the last search's few rows until the cleared query commits.
    const el = list.current!;
    const measure = new ResizeObserver(() => setView({ top: el.scrollTop, height: el.clientHeight }));
    measure.observe(el);
    const away = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) close();
    };
    document.addEventListener("pointerdown", away, true);
    return () => {
      measure.disconnect();
      document.removeEventListener("pointerdown", away, true);
    };
  // oxlint-disable-next-line react-hooks/exhaustive-deps -- on [open] alone
  }, [open]);

  const onSeenNow = useRef(onSeen);
  onSeenNow.current = onSeen;
  // Polled while open rather than timed per scroll: a steady scroll changes the rows in view every few frames, and
  // a row it keeps in view long enough (a slow read down the list) still counts.
  useEffect(() => {
    if (!open || !virtual) return;
    const since = new Map<string, number>();
    const told = new Set<string>();
    const poll = setInterval(() => {
      const now = performance.now();
      const ids = new Set(inView.current);
      for (const id of since.keys()) if (!ids.has(id)) since.delete(id);
      const due: string[] = [];
      for (const id of ids) {
        const at = since.get(id) ?? (since.set(id, now), now);
        if (now - at >= DWELL_MS && !told.has(id)) (told.add(id), due.push(id));
      }
      if (due.length) onSeenNow.current?.(due);
    }, 50);
    return () => clearInterval(poll);
  }, [open, virtual]);

  // Unmounted while open (the effect removed, another clip selected): the canvas goes back to what it is.
  useEffect(() => () => preview(null), []);

  const heading = (group: string): ReactNode => (
    <div key={`group-${group}`} className={`px-2 text-caption font-medium text-text-faint ${virtual ? "flex h-7 items-end pb-1" : "pt-2 pb-1"}`} data-option-group>
      {group}
    </div>
  );
  const option = (i: number): ReactNode => {
    const o = listed[i]!;
    return (
      /* oxlint-disable-next-line jsx-a11y/click-events-have-key-events -- the list's keys move through it and choose */
      <div
        key={o.id}
        role="option"
        data-option={o.id}
        data-index={i}
        aria-selected={o.id === value}
        title={o.title}
        style={o.style}
        className={`cursor-default truncate px-2 ${virtual ? "h-7 leading-7" : "py-1"} ${o.art || o.artClass ? "flex items-center gap-2.5" : ""} ${i === active ? "bg-accent-wash text-text-strong" : o.id === value ? "text-text-strong" : "text-text"}`}
        onMouseEnter={() => {
          if (i !== active || !previewing.current) show(i, false);
        }}
        onClick={() => choose(o.id)}
      >
        {o.art && <img src={o.art} alt="" className="h-[54px] w-24 shrink-0 rounded-sm" draggable={false} />}
        {o.artClass && <span className={`h-16 w-24 shrink-0 rounded-sm bg-cover bg-center ${o.artClass}`} data-option-art />}
        {o.label}
        {o.busy && <span className="ml-2 inline-block size-2.5 animate-spin rounded-full border-[1.5px] border-text-faint border-t-transparent align-middle" data-option-busy />}
      </div>
    );
  };

  return (
    <div ref={box} className="relative min-w-0 flex-1">
      <button
        {...rest}
        type="button"
        title={title}
        data-input
        data-value={value}
        aria-haspopup="listbox"
        aria-expanded={open}
        className="flex w-full items-center gap-1 rounded-md bg-chip px-2 py-1.5 text-left outline-none focus:ring-1 focus:ring-accent"
        onClick={() => (open ? close() : setOpen(true))}
        onKeyDown={(e) => {
          if (open || !["ArrowDown", "ArrowUp", "Enter", " "].includes(e.key)) return;
          e.preventDefault();
          e.stopPropagation();
          setOpen(true);
        }}
      >
        {shown?.art && <img src={shown.art} alt="" className="h-[27px] w-12 shrink-0 rounded-sm" draggable={false} />}
        {shown?.artClass && <span className={`h-8 w-12 shrink-0 rounded-sm bg-cover bg-center ${shown.artClass}`} />}
        <span className="min-w-0 flex-1 truncate" style={shown?.style}>
          {shown?.label ?? ""}
        </span>
        <Icon name="caret-down" size={12} className="shrink-0 text-text-muted" />
      </button>
      {open && (
        <div
          role="presentation"
          className={`absolute top-full left-0 z-50 mt-1 flex min-w-full flex-col ${pictures ? "max-h-[420px] w-max max-w-72" : virtual ? "max-h-72 w-64" : "max-h-72 w-max max-w-64"} rounded-md border border-field-edge bg-tile shadow-lg`}
          onMouseLeave={() => {
            setActive(listed.findIndex((o) => o.id === value));
            preview(null);
          }}
          onKeyDown={(e) => {
            // The window's keys (arrows move the playhead) wait until the list is closed.
            e.stopPropagation();
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              if (!listed.length) return;
              const step = e.key === "ArrowDown" ? 1 : -1;
              show(Math.max(0, Math.min(listed.length - 1, (active < 0 ? (step > 0 ? -1 : listed.length) : active) + step)), true);
            } else if (e.key === "Enter") {
              e.preventDefault();
              if (listed[active]) choose(listed[active]!.id);
            } else if (e.key === "Escape") {
              e.preventDefault();
              close();
            }
          }}
        >
          {search && (
            <input
              ref={field}
              type="text"
              value={query}
              placeholder={search}
              spellCheck={false}
              data-list-search
              className="m-1 mb-0 shrink-0 rounded bg-chip px-2 py-1 text-text-strong outline-none placeholder:text-text-faint"
              onChange={(e) => {
                setQuery(e.target.value);
                const next = e.target.value.trim().toLowerCase();
                const first = next ? options.find((o) => o.label.toLowerCase().includes(next)) : undefined;
                // The canvas shows the first match as it's highlighted, and what is chosen once none is.
                setActive(first ? 0 : next ? -1 : options.findIndex((o) => o.id === value));
                preview(first?.id ?? null);
                list.current?.scrollTo({ top: 0 });
                setView((v) => ({ ...v, top: 0 }));
              }}
            />
          )}
          <div
            ref={list}
            role="listbox"
            tabIndex={-1}
            className="min-h-0 scroll-y py-1 outline-none"
            data-options={listed.length}
            onScroll={virtual ? (e) => setView({ top: e.currentTarget.scrollTop, height: e.currentTarget.clientHeight }) : undefined}
          >
          {search && !listed.length && <div className="px-2 py-1 text-text-faint">No matches</div>}
          {virtual ? (
            <>
              <div style={{ height: first * ROW }} />
              {rows.slice(first, last).map((r) => ("heading" in r ? heading(r.heading) : option(r.at)))}
              <div style={{ height: (rows.length - last) * ROW }} />
            </>
          ) : (
            listed.map((o, i) => [o.group && o.group !== listed[i - 1]?.group && heading(o.group), option(i)])
          )}
          {loading && <div className="flex items-center gap-2 px-2 py-1.5 text-text-faint" data-list-loading><span className="inline-block size-3 animate-spin rounded-full border-2 border-text-faint border-t-transparent" />{loading}</div>}
          </div>
        </div>
      )}
    </div>
  );
}
