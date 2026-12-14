import { useEffect, useRef, useSyncExternalStore, type ReactNode, type RefObject } from "react";
import { syncNativeView } from "../native-view";
import { replica, useView } from "../store";
import { RoundedMask } from "./rounded-mask";
import { isTyping } from "./fields";
import { Icon } from "./icons";

/**
 * The dimmed backdrop of every dialog; the dialog sits in its middle (`SHEET`'s m-auto) and the backdrop
 * scrolls if it is taller than the window. The native canvas draws over the page, so only the panel is
 * masked out of it: masking the whole backdrop hid the canvas (it stays lit, not dimmed).
 */
const BACKDROP = "fixed inset-0 z-50 flex scroll-y bg-backdrop p-6";
/** A dialog's panel, cut out of the native canvas (with its rounded corners: `RoundedMask`). */
const SHEET = `relative m-auto max-w-full rounded-xl border border-divider bg-panel p-6 pt-4 text-body text-text shadow-2xl outline-none`;

let dialogs = 0;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((l) => l());

/**
 * Marks a dialog open while the calling component is mounted (the native canvas then dims itself), and
 * keeps its panel cut out of the native canvas as it resizes (a Settings tab) or its backdrop scrolls.
 */
function useDialogOpen(panel: RefObject<HTMLElement | null>) {
  useEffect(() => {
    dialogs++;
    changed();
    const el = panel.current;
    const ro = el ? new ResizeObserver(syncNativeView) : undefined;
    if (el) ro!.observe(el);
    el?.parentElement?.addEventListener("scroll", syncNativeView);
    return () => {
      dialogs--;
      changed();
      ro?.disconnect();
      el?.parentElement?.removeEventListener("scroll", syncNativeView);
    };
  }, [panel]);
}

const FOCUSABLE = "button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex='-1'])";

/** Tab cycles through the dialog's own controls: out of it, the editor's keys would act behind it (Tab selects a clip). */
function keepFocusIn(e: React.KeyboardEvent, panel: HTMLElement | null) {
  const all = [...(panel?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])].filter((el) => el.offsetParent !== null);
  if (!all.length) return e.preventDefault();
  const i = all.indexOf(document.activeElement as HTMLElement);
  const last = all.length - 1;
  if (e.shiftKey ? i <= 0 : i === last || i < 0) {
    e.preventDefault();
    all[e.shiftKey ? last : 0]!.focus();
  }
}

/** Whether any dialog is open: the backdrop can't dim the native canvas, which draws over the page, so it draws its own dimming. */
export const useDialogsOpen = () => useSyncExternalStore((l) => (listeners.add(l), () => listeners.delete(l)), () => dialogs > 0);

/** A dialog's title, anything beside it (tabs), and its close button. */
function ModalHeader({ title, onClose, children }: { title: ReactNode; onClose: () => void; children?: ReactNode }) {
  return (
    <div className="mb-4 flex items-center gap-2">
      <div className="flex-1 truncate text-title font-semibold text-text-strong">{title}</div>
      {children}
      <button type="button" title="Close (Esc)" aria-label="Close" className="-my-1.5 -mr-1.5 flex size-8 items-center justify-center rounded-lg text-text-muted hover:bg-control hover:text-text-strong" onClick={onClose}>
        <Icon name="x" size={18} />
      </button>
    </div>
  );
}

/**
 * A dialog over the window: a dimmed backdrop (masked out of the native canvas, which would draw over it),
 * closed by Escape or a click outside; Enter runs `onEnter`. Keys inside don't reach the editor's shortcuts.
 */
export function Modal({
  title,
  header,
  width = 420,
  onClose,
  onEnter,
  onKey,
  children,
}: {
  title?: ReactNode;
  /** Beside the title (Settings' tabs). */
  header?: ReactNode;
  width?: number;
  onClose: () => void;
  onEnter?: () => void;
  /** Other keys pressed in the dialog (not in a field). */
  onKey?: (e: React.KeyboardEvent) => void;
  children: ReactNode;
}) {
  const panel = useRef<HTMLDivElement>(null);
  useDialogOpen(panel);
  useEffect(() => {
    syncNativeView();
    // Keys go to the dialog (Escape, Space…), unless a field in it took focus.
    if (!panel.current?.contains(document.activeElement)) panel.current?.focus({ preventScroll: true });
    return syncNativeView;
  }, []);
  // The eyedropper picking from the canvas: the backdrop lets clicks through to it, undimmed, and doesn't close.
  const picking = useView((v) => !!v.picking);
  return (
    <div className={`${BACKDROP} ${picking ? "pointer-events-none bg-transparent" : ""}`} data-picking={picking || undefined} onPointerDown={(e) => !picking && e.target === e.currentTarget && onClose()}>
      {/* oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- it keeps Tab and the keys of the controls inside */}
      <div
        role="dialog"
        aria-modal="true"
        data-modal
        className={`${SHEET} ${picking ? "pointer-events-auto" : ""}`}
        style={{ width }}
        tabIndex={-1}
        ref={panel}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Tab") keepFocusIn(e, panel.current);
          // The code editor's Escape closes its find bar first; the eyedropper's, picking.
          if (e.key === "Escape" && picking) {
            const done = replica.get().picking;
            replica.pick(undefined);
            done?.();
          } else if (e.key === "Escape" && !e.defaultPrevented) onClose();
          // Return is the dialog's default action, wherever the focus is (not the focused button's click, as macOS has
          // it); in a list or a text area it is the field's.
          if (e.key === "Enter" && onEnter && !(e.target instanceof HTMLSelectElement || e.target instanceof HTMLTextAreaElement)) {
            e.preventDefault();
            onEnter();
          }
          else if (onKey && !isTyping(e.target)) onKey(e);
        }}
      >
        <RoundedMask radius={14} />
        {title && (
          <ModalHeader title={title} onClose={onClose}>
            {header}
          </ModalHeader>
        )}
        {children}
      </div>
    </div>
  );
}
