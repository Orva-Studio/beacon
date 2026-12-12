import { useState } from "react";
import { keysLabel, type LearnedShortcut, type MemoryChange } from "@beacon/model";
import { Button, Toast, TrashButton } from "./controls";
import { useView } from "./store";

interface LearnedHost {
  memoryChange(change: MemoryChange): void;
}

/** The answered or closed offers and removals: shown once each while the window is open. */
const seen = new Set<string>();

/**
 * Beacon's offers of a shortcut for a panel item used often ("You often use Drop Shadow: give it : D S?"), asked and
 * never added by itself; and a leader shortcut unused for two weeks of editing, asked whether to remove it, never
 * removed by itself.
 */
export function LearnedToasts({ host }: { host: LearnedHost }) {
  const shortcuts = useView((v) => v.memory?.shortcuts);
  const [, redraw] = useState(0);
  if (!shortcuts) return null;
  const done = (key: string) => {
    seen.add(key);
    redraw((n) => n + 1);
  };
  const offer = shortcuts.offers.find((o) => !seen.has(`offer:${o.item}`));
  // One at a time, and not beside an offer.
  const ask = !offer && shortcuts.ask && !seen.has(`ask:${shortcuts.ask.ids.join(",")}`) ? shortcuts.ask : undefined;
  const learnedOnly = !!ask && ask.ids.every((id) => id.startsWith("learned:"));
  return (
    <>
      {offer && (
        <Toast
          title="A shortcut for what you use often"
          done={false}
          onDismiss={() => {
            host.memoryChange({ shortcut: { decline: offer.item } });
            done(`offer:${offer.item}`);
          }}
        >
          <div className="flex flex-col gap-2" data-shortcut-offer={offer.item}>
            <span className="text-text">
              You often use {offer.name}: give it <kbd className="rounded-sm bg-chip px-1.5 font-sans text-text-strong">{keysLabel(offer.keys)}</kbd>?
            </span>
            <div className="flex justify-end gap-2">
              <Button
                onClick={() => {
                  host.memoryChange({ shortcut: { decline: offer.item } });
                  done(`offer:${offer.item}`);
                }}
                data-shortcut-not-now
              >
                Not Now
              </Button>
              <Button
                look="primary"
                onClick={() => {
                  host.memoryChange({ shortcut: { add: offer.item } });
                  done(`offer:${offer.item}`);
                }}
                data-shortcut-add
              >
                Add
              </Button>
            </div>
          </div>
        </Toast>
      )}
      {ask && (
        <Toast title="A shortcut you don't use" done={false} onDismiss={() => done(`ask:${ask.ids.join(",")}`)}>
          <div className="flex flex-col gap-2" data-leader-ask={ask.ids.join(" ")}>
            <span className="text-text">
              You haven't used <kbd className="rounded-sm bg-chip px-1.5 font-sans text-text-strong">{keysLabel(ask.keys)}</kbd> {ask.name} in two weeks of editing. Remove it from the {keysLabel({ key: ask.keys.key, modifiers: ask.keys.modifiers })} menu?
            </span>
            <span className="text-caption text-text-faint">{learnedOnly ? "You can add it back in Settings › Memory." : "It stays in the Command Palette, and Settings › Shortcuts can give it keys again."}</span>
            <div className="flex justify-end gap-2">
              <Button
                onClick={() => {
                  host.memoryChange({ leader: { keep: ask.ids } });
                  done(`ask:${ask.ids.join(",")}`);
                }}
                data-leader-keep
              >
                Keep
              </Button>
              <Button
                look="primary"
                onClick={() => {
                  host.memoryChange({ leader: { remove: ask.ids } });
                  done(`ask:${ask.ids.join(",")}`);
                }}
                data-leader-remove
              >
                Remove
              </Button>
            </div>
          </div>
        </Toast>
      )}
    </>
  );
}

function Row({ s, children }: { s: LearnedShortcut; children: React.ReactNode }) {
  return (
    <div className="flex items-center gap-2 rounded-md bg-groove px-3 py-1.5" data-learned-shortcut={s.item}>
      <kbd className="min-w-12 shrink-0 rounded-sm bg-chip px-1.5 text-center font-sans text-label text-text-strong">{keysLabel(s.keys)}</kbd>
      <span className="min-w-0 flex-1 truncate text-text">{s.name}</span>
      {children}
    </div>
  );
}

/** Settings › Memory's learned shortcuts: those added, with Remove (never offered again), and those offered, with Add. */
export function LearnedShortcuts({ host, shortcuts }: { host: LearnedHost; shortcuts: { learned: LearnedShortcut[]; offers: LearnedShortcut[] } }) {
  return (
    <div className="flex flex-col gap-1" data-memory-shortcuts>
      <div className="text-label text-text-faint">
        Leader shortcuts for the effects and annotations you use most, offered after about 5 uses over 2 days, never added without asking. Beacon asks before removing one you haven't used in two weeks of editing.
      </div>
      {!shortcuts.learned.length && !shortcuts.offers.length && <div className="text-text-muted">Nothing yet.</div>}
      {shortcuts.learned.map((s) => (
        <Row key={s.item} s={s}>
          <span className="shrink-0 text-caption text-text-faint">
            {s.uses} {s.uses === 1 ? "use" : "uses"}
          </span>
          <TrashButton label="Remove for good" onClick={() => host.memoryChange({ shortcut: { remove: s.item } })} />
        </Row>
      ))}
      {shortcuts.offers.map((s) => (
        <Row key={s.item} s={s}>
          <span className="shrink-0 text-caption text-text-faint">offered · used {s.uses} times</span>
          <Button look="primary" onClick={() => host.memoryChange({ shortcut: { add: s.item } })} data-learned-add>
            Add
          </Button>
        </Row>
      ))}
    </div>
  );
}
