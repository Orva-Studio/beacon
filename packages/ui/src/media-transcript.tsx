import { useEffect, useRef, useState } from "react";
import type { MediaTranscript } from "@beacon/features";
import { Button, Progress, Select } from "./controls";
import { useQuery } from "./query";
import { useView } from "./store";
import { clock } from "./time";

export interface TranscriptHost {
  query(name: string, args?: unknown): Promise<unknown>;
  analyze(key: string, asset: string): void;
  copyText(text: string): void;
}

/**
 * The Media Bin preview's Transcript tab: what is said in the file, a line each with its time in the file (cut parts
 * too), the one playing lit; a click goes there. Until it's made: its progress, why it failed, or a button to make it.
 */
export function MediaTranscriptTab({ host, asset, time, playing, onSeek }: { host: TranscriptHost; asset: string; time: number; playing: boolean; onSeek: (t: number) => void }) {
  const making = useView((v) => v.transcribing[asset]);
  const failed = useView((v) => v.analysisFailed[`transcript:${asset}`]);
  // Made while the tab is open: read again once its job has ended.
  const found = useQuery<MediaTranscript>(host, "transcript.media", { asset }, making === undefined);
  const [picked, setPicked] = useState<number>();
  const [copied, setCopied] = useState(false);
  const stream = found?.streams.find((s) => s.stream === picked) ?? found?.streams[0];
  const lines = stream?.lines ?? [];
  // A frame's rounding shouldn't leave the line clicked unlit.
  const at = lines.findLastIndex((l) => l.start <= time + 0.05);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    list.current?.querySelector(`[data-transcript-line="${at}"]`)?.scrollIntoView({ block: playing ? "center" : "nearest" });
  }, [at, playing]);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(t);
  }, [copied]);
  const make = (label: string) => (
    <Button onClick={() => host.analyze("transcript", asset)} data-transcript-make>
      {label}
    </Button>
  );
  if (making !== undefined || !found || !lines.length)
    return (
      <div className="flex h-72 flex-col items-center justify-center gap-3 text-label text-text-muted" data-transcript-empty>
        {making !== undefined ? (
          <>
            <span>Generating the transcript… {Math.round(making * 100)}%</span>
            <Progress value={making} className="w-48" />
          </>
        ) : !found ? null : !found.audio ? (
          <span>There's no speech to transcribe in this file.</span>
        ) : found.made ? (
          <span>No speech found.</span>
        ) : failed ? (
          <>
            <span className="max-w-96 text-center text-danger">The transcript failed: {failed}</span>
            {make("Try Again")}
          </>
        ) : (
          <>
            <span>No transcript yet.</span>
            {make("Generate Transcript")}
          </>
        )}
      </div>
    );
  return (
    <div className="flex flex-col gap-2 pt-3" data-transcript>
      <div ref={list} className="flex h-72 flex-col scroll-y">
        {lines.map((l, i) => (
          <button
            key={`${stream!.stream}:${l.start}:${l.text}`}
            type="button"
            className={`flex gap-3 rounded-md px-2 py-1 text-left text-body ${i === at ? "bg-tile-hover text-text-strong" : "text-text hover:bg-chip"}`}
            onClick={() => onSeek(l.start)}
            data-transcript-line={i}
          >
            <span className={`w-14 shrink-0 tabular-nums ${i === at ? "text-accent" : "text-text-faint"}`}>{clock(l.start, { floor: true })}</span>
            <span className="min-w-0 flex-1">{l.text}</span>
          </button>
        ))}
      </div>
      <div className="flex items-center justify-end gap-2">
        {found.streams.length > 1 && (
          <Select value={stream!.stream} onChange={(e) => setPicked(Number(e.target.value))} aria-label="Audio track" data-transcript-stream>
            {found.streams.map((s) => (
              <option key={s.stream} value={s.stream}>
                {s.name}
              </option>
            ))}
          </Select>
        )}
        <Button
          look="quiet"
          title="Every line, with its time"
          onClick={() => {
            host.copyText(lines.map((l) => `${clock(l.start, { floor: true })}  ${l.text}`).join("\n"));
            setCopied(true);
          }}
          data-transcript-copy
        >
          {copied ? "Copied" : "Copy"}
        </Button>
      </div>
    </div>
  );
}
