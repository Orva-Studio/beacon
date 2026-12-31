import { type ButtonHTMLAttributes, type ComponentProps, type HTMLAttributes, type ReactNode, type Ref, type SelectHTMLAttributes, useLayoutEffect, useRef } from "react";

/**
 * The editor's shared controls: each look is defined once here, in design
 * tokens (styles.css), so restyling the UI is editing this file and the tokens.
 */

const BUTTON = {
  /** A filled button (the top bar's Open…). */
  solid: "rounded-md bg-control px-2.5 py-1 text-text-strong hover:bg-tile-hover disabled:opacity-50 disabled:hover:bg-control",
  /** A filled button's ▾ for its choices, the two in a row clipped to one shape (`SplitButton`). */
  solidMain: "bg-control py-1 pr-2 pl-2.5 text-text-strong hover:bg-tile-hover",
  solidMore: "flex items-center border-l border-divider bg-control px-1.5 text-text-strong hover:bg-tile-hover",
  /** The one action a sheet is for (Export, Done). */
  primary: "rounded-md bg-accent px-3 py-1 font-semibold text-accent-text hover:brightness-110 disabled:opacity-50 disabled:hover:brightness-100",
  /** Stopping something under way (a recording). */
  danger: "rounded-md bg-danger px-3 py-1 font-semibold text-white hover:brightness-110 disabled:opacity-50 disabled:hover:brightness-100",
  /** An icon in a toolbar or the transport. */
  icon: "rounded-md px-2 py-1 leading-6 hover:bg-control disabled:opacity-35 disabled:hover:bg-transparent",
  /** A small text or × button inside a panel. */
  quiet: "rounded-sm px-1.5 text-text-muted hover:bg-chip hover:text-text-strong",
  /** The open group's breadcrumb back to the main timeline. */
  crumb: "rounded-sm px-2 py-0.5 text-text-muted hover:bg-control hover:text-text-strong",
};

export function Button({ look = "solid", ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { look?: keyof typeof BUTTON }) {
  return <button type="button" {...props} className={BUTTON[look]} />;
}

/** A button and the ▾ beside it that changes what it does, as one: both `Button`s, `solidMain` then `solidMore`. */
export function SplitButton({ children }: { children: ReactNode }) {
  return <div className="flex items-stretch overflow-hidden rounded-md">{children}</div>;
}

const SELECT = {
  /** In a bar (the canvas zoom). */
  bar: "rounded-md bg-control px-1.5 py-1 outline-none",
  /** A property's value in the properties panel. */
  field: "w-full rounded-md bg-chip px-2 py-1.5 outline-none focus:ring-1 focus:ring-accent",
};

export function Select({ look = "field", onChange, ...props }: SelectHTMLAttributes<HTMLSelectElement> & { look?: keyof typeof SELECT }) {
  // A picked option leaves focus in the select, where the window's shortcuts (arrows, , and .) don't reach; let it go.
  return <select {...props} className={SELECT[look]} onChange={(e) => (onChange?.(e), e.currentTarget.blur())} />;
}

/** A choice of device (camera, microphone, sound output, display) by its id. */
export function DeviceSelect<I extends string | number>({ devices, value, onChange, ...props }: { devices: { id: I; name: string }[]; value: I | undefined; onChange: (id: I) => void } & Omit<SelectHTMLAttributes<HTMLSelectElement>, "value" | "onChange">) {
  return (
    <Select {...props} value={value ?? ""} onChange={(e) => ((d) => d && onChange(d.id))(devices.find((d) => String(d.id) === e.target.value))}>
      {devices.map((d) => (
        <option key={d.id} value={d.id}>
          {d.name}
        </option>
      ))}
    </Select>
  );
}

/** A display as the device lists name it: its place and its size in pixels. */
export const displayName = (i: number, d: { width: number; height: number; pixelWidth?: number; pixelHeight?: number }) => `Display ${i + 1} (${d.pixelWidth ?? d.width} × ${d.pixelHeight ?? d.height})`;

const FIELD = "rounded-md border border-transparent bg-chip px-2 py-1.5 text-text-strong outline-none focus:border-accent disabled:opacity-50";

/**
 * For names, values and on-screen text: macOS's text settings would capitalise the first letter, swap in
 * corrections and show a bar of spelling suggestions over the field (captions and callouts are names and jargon).
 */
export const PLAIN_TEXT = { autoCapitalize: "off", autoCorrect: "off", autoComplete: "off", spellCheck: false } as const;

/** A text or number field in a dialog or panel; `className` only sizes and aligns it. */
export function TextInput({ className = "", ...props }: ComponentProps<"input">) {
  return <input {...PLAIN_TEXT} {...props} className={`${FIELD} ${className}`} />;
}

/**
 * A text area showing `value` without React controlling it: React rewrites a controlled one's default text on
 * every key, and WebKit then moves the caret to the end. The text is written only when it differs from what the
 * field already holds (a change from elsewhere, or Escape putting it back).
 */
export function useFieldText(value: string | undefined, ref?: Ref<HTMLTextAreaElement>) {
  const field = useRef<HTMLTextAreaElement | null>(null);
  useLayoutEffect(() => {
    const el = field.current;
    if (el && value !== undefined && el.value !== value) el.value = value;
  }, [value]);
  return (el: HTMLTextAreaElement | null) => {
    field.current = el;
    if (typeof ref === "function") ref(el);
    else if (ref) ref.current = el;
  };
}

export function TextArea({ className = "", value, ref, ...props }: ComponentProps<"textarea">) {
  const field = useFieldText(value === undefined ? undefined : String(value), ref);
  return <textarea {...PLAIN_TEXT} {...props} ref={field} className={`${FIELD} resize-none ${className}`} />;
}

/** A tab of icons over a panel (the properties panel's Visual, Cursor, Audio). */
export function Tab({ active, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { active: boolean }) {
  return (
    <button type="button"
      {...props}
      className={`flex h-12 min-w-16 flex-1 items-center justify-center border-b-2 ${active ? "border-b-tab-active text-tab-active" : "border-b-transparent text-text-muted hover:text-text-strong"}`}
    />
  );
}

/** A tool in the left rail (Media, Annotations…): an icon, its name in the tooltip. */
export function RailButton({ active, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { active: boolean }) {
  return (
    <button type="button"
      {...props}
      className={`flex size-10 items-center justify-center rounded-lg ${active ? "bg-accent-wash text-accent" : "text-text-muted hover:bg-item-hover hover:text-text-strong"}`}
    />
  );
}

/** A tool panel's item: its picture (an `art-<id>` class from art/art.css) over its name. */
export function ItemTile({ art, picture, children, selected, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { art?: string; picture?: ReactNode; selected?: boolean }) {
  return (
    <button type="button"
      {...props}
      className={`relative flex cursor-grab flex-col gap-1.5 rounded-lg bg-tile p-1.5 text-left text-label text-text-strong hover:bg-tile-hover disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-tile disabled:hover:ring-0 ${selected ? "ring-2 ring-tile-selected" : "hover:ring-1 hover:ring-accent/40"}`}
    >
      {art && <span className={`aspect-[3/2] w-full rounded-md bg-groove bg-cover bg-center art-${art}`} data-art={art} />}
      {picture}
      <span className="px-0.5">{children}</span>
    </button>
  );
}

/** A Media Bin item: a thumbnail over its name, outlined while selected. */
export function MediaTile({ selected, className = "", ...props }: HTMLAttributes<HTMLDivElement> & { selected: boolean }) {
  return <div {...props} className={`select-none rounded-lg bg-tile p-1.5 outline-none hover:bg-tile-hover ${selected ? "ring-2 ring-accent ring-inset" : ""} ${className}`} />;
}

/**
 * A choice of a few side by side, one on: words filling the row (a screen's Matte or Glossy), or with icons, each
 * icon over a short label (the canvas shape). Each option carries `data-option`; `onChange` hears only a change.
 */
export function Toggle<T extends string>({ value, options, onChange, ...props }: { value: T | undefined; options: { value: T; label: string; title?: string; icon?: ReactNode }[]; onChange: (v: T) => void } & Omit<HTMLAttributes<HTMLDivElement>, "onChange">) {
  const icons = options.some((o) => o.icon);
  return (
    <div {...props} role="radiogroup" className={icons ? "inline-flex gap-1 rounded-lg bg-chip p-1" : "flex w-full gap-0.5 rounded-md bg-chip p-0.5"}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          title={o.title ?? (icons ? o.label : undefined)}
          data-option={o.value}
          className={`${icons ? "flex w-[76px] flex-col items-center gap-1 rounded-md py-1.5 text-caption" : "flex-1 rounded-sm py-1 text-center"} ${value === o.value ? "bg-tile-hover text-accent" : "text-text-muted hover:text-text-strong"}`}
          onClick={() => value !== o.value && onChange(o.value)}
        >
          {o.icon}
          {o.label}
        </button>
      ))}
    </div>
  );
}
