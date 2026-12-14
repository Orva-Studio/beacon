import { useState, type ReactNode } from "react";
import { Check } from "./fields";
import { Icon, type IconName } from "./icons";

/** Sections folded this session, by `foldKey`: selecting another clip unmounts them, and they came back open. */
const folded = new Set<string>();

/**
 * A section that folds, as effects and Clip Speed: a dark header with a chevron, the title
 * (clicking it calls `onSelect`, e.g. to select an effect for ⌘C), an icon button (`action`, Save Look), a trash button (`remove`), "•••" with `menu`'s items, an optional on/off tick.
 */
export function FoldSection({
  title,
  selected,
  onSelect,
  selectHint,
  action,
  remove,
  menu,
  enabled,
  onEnable,
  foldKey,
  children,
}: {
  title: string;
  selected?: boolean;
  onSelect?: (e: React.MouseEvent) => void;
  selectHint?: string;
  /** A button beside the trash: the label (or `disabled`, why not) as its tooltip. */
  action?: { icon: IconName; label: string; run: () => void; disabled?: string };
  /** The section's own removal (Remove Effect): a trash icon, the label as its tooltip. */
  remove?: { label: string; run: () => void };
  menu?: { label: string; run: () => void }[];
  enabled?: boolean;
  onEnable?: (on: boolean) => void;
  /** Remembers whether it is folded for the session (an effect's clip and id). */
  foldKey?: string;
  children: ReactNode;
}) {
  const [open, setOpenState] = useState(() => !foldKey || !folded.has(foldKey));
  const setOpen = (on: boolean) => {
    if (foldKey) on ? folded.delete(foldKey) : folded.add(foldKey);
    setOpenState(on);
  };
  const [showMenu, setShowMenu] = useState(false);
  return (
    <div className="border-b border-divider">
      <div data-fold-head className={`relative flex h-10 items-center gap-2 px-3 ${selected ? "bg-accent-wash" : "bg-section-head"}`}>
        <button type="button" className="flex h-6 w-5 items-center justify-center text-text-strong" title={open ? "Hide the settings" : "Show the settings"} onClick={() => setOpen(!open)}>
          <Icon name="caret-down" size={14} className={open ? "" : "-rotate-90"} />
        </button>
        {onSelect ? (
          <button type="button" className="flex min-w-0 flex-1 cursor-default text-left text-section font-semibold text-text-strong" title={selectHint} onClick={onSelect}>
            <span className="truncate">{title}</span>
          </button>
        ) : (
          <span className="flex-1 cursor-default truncate text-section font-semibold text-text-strong">{title}</span>
        )}
        {action && (
          <button type="button"
            className="flex size-7 items-center justify-center rounded-md text-text-muted enabled:hover:bg-control enabled:hover:text-text-strong disabled:opacity-40"
            title={action.disabled ?? action.label}
            aria-label={action.label}
            disabled={!!action.disabled}
            onClick={action.run}
            data-section-action
          >
            <Icon name={action.icon} size={16} />
          </button>
        )}
        {remove && <TrashButton label={remove.label} onClick={remove.run} />}
        {menu && (
          <button type="button" className="px-1 text-text-strong" title="More" onClick={() => setShowMenu(!showMenu)}>
            <Icon name="dots-three" size={18} />
          </button>
        )}
        {menu && showMenu && (
          <div className="absolute top-9 right-12 z-10 rounded-sm border border-divider bg-panel py-1 shadow-lg" onMouseLeave={() => setShowMenu(false)}>
            {menu.map((m) => (
              <button type="button" key={m.label} className="block w-full px-3 py-1 text-left hover:bg-item-hover" onClick={() => (setShowMenu(false), m.run())}>
                {m.label}
              </button>
            ))}
          </div>
        )}
        {onEnable && <Check checked={!!enabled} title={enabled ? `Turn ${title} off` : `Turn ${title} on`} onChange={onEnable} />}
      </div>
      {open && <div className="px-4 py-3">{children}</div>}
    </div>
  );
}

/** Removes what it sits beside (an effect, an animation); `label` is its tooltip. */
export function TrashButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button type="button" className="flex size-7 items-center justify-center rounded-md text-text-muted hover:bg-control hover:text-danger" title={label} aria-label={label} onClick={onClick}>
      <Icon name="trash" size={16} />
    </button>
  );
}

/** Folds opened this session, by `id`: they start closed, so a panel shows its few main settings first. */
const opened = new Set<string>();

/**
 * Settings tucked under a title until wanted (Caption Properties' Shadow, Keywords): a row with a chevron, closed
 * at first, open again on coming back once opened this session. `hint`: what is set inside, said beside the title.
 */
export function Fold({ id, title, hint, children }: { id: string; title: string; hint?: string; children: ReactNode }) {
  const [open, setOpenState] = useState(() => opened.has(id));
  const setOpen = (on: boolean) => {
    if (on) opened.add(id);
    else opened.delete(id);
    setOpenState(on);
  };
  return (
    <div className="border-b border-divider px-4 py-2.5">
      <button type="button" className="flex w-full items-center gap-1.5 text-left text-label font-medium text-text-muted hover:text-text-strong" aria-expanded={open} onClick={() => setOpen(!open)} data-fold={id}>
        <Icon name={open ? "caret-down" : "caret-right"} size={12} />
        <span className="flex-1">{title}</span>
        {hint && !open && <span className="truncate text-caption font-normal text-text-faint">{hint}</span>}
      </button>
      {open && <div className="pt-3">{children}</div>}
    </div>
  );
}
