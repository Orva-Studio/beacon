import { useState } from "react";
import { Button, SettingsRow as Row, TextInput } from "./controls";

/** The texts kept, as the preference holds them (a JSON list), or none when it isn't one. */
const parse = (value: string): string[] => {
  try {
    const list: unknown = JSON.parse(value);
    return Array.isArray(list) ? list.filter((t): t is string => typeof t === "string") : [];
  } catch {
    return [];
  }
};

/**
 * Settings › General's Comment Presets: the comments the clip menu's Comment Presets adds at once (one ending in …
 * opens the comment box to finish). Each is typed in place, moved up or down, or deleted; New Preset adds one.
 */
export function CommentPresets({ value, save }: { value: string; save: (value: string) => void }) {
  // Read once as Settings opens: each save's answer comes back after the next edit, and would undo it.
  const [list, setList] = useState(() => parse(value));
  const keep = (next: string[]) => {
    setList(next);
    save(JSON.stringify(next.map((t) => t.trim()).filter(Boolean)));
  };
  const move = (i: number, by: number) => {
    const next = [...list];
    [next[i], next[i + by]] = [next[i + by]!, next[i]!];
    keep(next);
  };
  return (
    <Row label="Comment Presets" hint="In a clip's right-click menu, under Comment on Clip. End one with … to finish typing it.">
      <div className="flex w-full min-w-0 flex-col gap-1.5" data-comment-presets>
        {list.map((text, i) => (
          // oxlint-disable-next-line react/no-array-index-key -- a preset is known by its place in the list
          <div key={i} className="flex w-full items-center gap-1" data-comment-preset={i}>
            <TextInput
              className="min-w-0 flex-1"
              value={text}
              aria-label={`Comment preset ${i + 1}`}
              onChange={(e) => setList(list.map((t, j) => (j === i ? e.target.value : t)))}
              onBlur={() => keep(list)}
            />
            <Button look="quiet" title="Move up" aria-label="Move up" disabled={!i} onClick={() => move(i, -1)} data-comment-preset-up>
              ↑
            </Button>
            <Button look="quiet" title="Move down" aria-label="Move down" disabled={i === list.length - 1} onClick={() => move(i, 1)}>
              ↓
            </Button>
            <Button look="quiet" title="Delete this preset" aria-label="Delete this preset" onClick={() => keep(list.filter((_, j) => j !== i))} data-comment-preset-delete>
              ×
            </Button>
          </div>
        ))}
        <div>
          <Button onClick={() => setList([...list, ""])} data-comment-preset-new>
            New Preset
          </Button>
        </div>
      </div>
    </Row>
  );
}
