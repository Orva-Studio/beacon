import { useEffect } from "react";
import { chordId, keySteps, keysLabel, type Keys } from "@beacon/model";
import { RoundedMask } from "./controls/rounded-mask";
import { syncNativeView } from "./native-view";
import { useView } from "./store";

/** Rows the popup shows at most: the rest still work, and are in Settings › Shortcuts. */
export const LEADER_ROWS = 12;

/**
 * The keys that can follow those pressed of a sequence (the leader key, :), each with what it does, or the group of
 * further keys it opens (Color Label…), until one is pressed; Esc or a click drops it.
 */
export function LeaderKeys() {
  const pending = useView((v) => v.leader);
  const shortcuts = useView((v) => v.shortcuts);
  // Masked out of the native canvas under it.
  useEffect(() => {
    syncNativeView();
    return syncNativeView;
  }, [pending]);
  if (pending === undefined) return null;
  const depth = pending.split(" ").length;
  const next = new Map<string, { keys: Keys; names: string[]; more: boolean; fresh: boolean; last: string; order: number }>();
  for (const s of shortcuts) {
    for (const k of s.keys) {
      const id = chordId(k);
      if (!id?.startsWith(`${pending} `)) continue;
      const step = keySteps(k)[depth]!;
      const key = chordId(step)!;
      const entry = next.get(key) ?? { keys: step, names: [], more: false, fresh: false, last: "", order: next.size };
      entry.names.push(s.name);
      entry.fresh ||= !!s.fresh;
      if ((s.lastUsed ?? "") > entry.last) entry.last = s.lastUsed!;
      entry.more ||= keySteps(k).length > depth + 1;
      next.set(key, entry);
    }
  }
  // Over LEADER_ROWS, a new one and those used latest stay, in their usual order so keys don't move about.
  const all = [...next.values()];
  const kept = new Set(
    [...all]
      .sort((a, b) => Number(b.fresh) - Number(a.fresh) || b.last.localeCompare(a.last) || a.order - b.order)
      .slice(0, LEADER_ROWS),
  );
  const rows = all.filter((n) => kept.has(n));
  const pressed = keySteps(shortcuts.flatMap((s) => s.keys).find((k) => chordId(k)?.startsWith(`${pending} `))!).slice(0, depth);
  return (
    <div className="fixed bottom-6 left-1/2 z-50 w-80 -translate-x-1/2 rounded-xl border border-divider bg-panel p-3 text-body shadow-2xl" data-leader={pending}>
      <RoundedMask radius={14} />
      <div className="mb-2 flex items-center justify-between text-label text-text-muted">
        <span className="font-mono text-text-strong">{pressed.map(keysLabel).join(" ")} …</span>
        <span>Esc to cancel</span>
      </div>
      <div className="grid grid-cols-[auto_1fr] items-center gap-x-3 gap-y-1">
        {rows.map((n) => (
          <div key={chordId(n.keys)} className="contents" data-leader-next={keysLabel(n.keys)}>
            <kbd className="min-w-6 rounded-sm bg-chip px-1.5 text-center font-sans text-label text-text-strong">{keysLabel(n.keys)}</kbd>
            {n.more ? (
              <span className="flex items-center justify-between gap-2 text-accent" data-leader-group>
                <span className="truncate">
                  {n.names[0]!.split(":")[0]}
                  {n.fresh && <span className="ml-2 text-caption" data-leader-new>new</span>}
                </span>
                <span aria-hidden>›</span>
              </span>
            ) : (
              // In a group the header names it: "Red", not "Color Label: Red".
              <span className="flex items-center gap-2 truncate text-text">
                <span className="truncate">{n.names.map((x) => (depth > 1 ? x.replace(/^[^:]*: /, "") : x)).join(", ")}</span>
                {n.fresh && (
                  <span className="shrink-0 rounded-sm bg-accent/20 px-1 text-caption text-accent" title="Learned from your use" data-leader-new>
                    new
                  </span>
                )}
              </span>
            )}
          </div>
        ))}
      </div>
      {all.length > rows.length && (
        <div className="mt-2 text-caption text-text-muted" data-leader-more>
          {all.length - rows.length} more, used least lately: Settings › Shortcuts
        </div>
      )}
    </div>
  );
}
