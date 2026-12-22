# Beacon — plan

Beacon by Orva: a macOS-only screen-recording editor that owns its project
format and renderer, so it can be fully automated and never breaks on someone
else's update. Beacon is the **editor + renderer + automation surface**, and
then the recorder too (Phase 6).

This document is architecture-first. The goal is that adding a feature later is
"add one folder", not "touch ten layers".

**Status (2026-10-18):** Phases 1–6 are done (Phase 3: headless Claude Code
rough-cut a recording from its transcript, laid it out, zoomed and exported
it; Phase 5 closed after the user's runs in the app, cut as v0.1.0; Phase 5.5,
the new look, closed 2026-10-13 with more to add later; Phase 6, the
recorder, passed its gate 2026-10-15: the user recorded screen, Cam Link,
Yeti and system audio, edited (Remove Silences) and exported in Beacon
alone). Video is decoded in process (`beacon-decode` over FFmpeg's
libraries), with frames kept for steps back (`docs/performance.md`). Phase
6.5 made Beacon one self-contained app with fast export, released as v0.2.1
and v0.3.0, passed its gate 2026-10-19. Phase 7, transcript tools, is built and
merged, released as v0.5.0 (2026-10-16; v0.4.0 was cut partway through it),
and passed its gate 2026-10-19. Phase 8, faster editing (voice
narration, favourites, shortcuts, the command palette, colour labels,
settings and dialogs for agents), is built and merged, released as v0.6.0
(2026-10-18), passed its gate 2026-10-19 but for the agent half (MCP
with the app open, below). The review's three branches were merged
2026-10-19 (#18, #19, #20). Phases 8.5, 9, 10 and 10.5 are merged
(v0.7.0-v0.10.0; v0.10.1 fixed ⌥-dragging a clip's start, 2026-10-22).
Phase 11's first half shipped as v0.11.0 and v0.11.1 (2026-10-22: track
keys, Clean with Auphonic, the Record dialog's permissions). Next (order set
2026-10-22): **Phase 11's AI B-roll and animations** (on `feat/ai-broll`), 12 (Beacon learns how you edit, and Memory), 13 (device frames, and a spike
on AI camera angles), 14 (security audit) and 15 (Camtasia export); order
changed 2026-10-27, the user.
Phase 5 was split into four parts, each with its own gate (§13). Format notes
are in `docs/formats/`, versions in `docs/dependencies.md`. What exists is
summarised in `ARCHITECTURE.md`.

**Working rules for every session**
- When unsure how something should behave, ask.
- Never edit the user's real `.cmproj` files; use copies.
- The user dictates with speech-to-text: "Open Taser" means Beacon.
- Only start a phase when the user says go; keep this plan updated when a
  decision changes.

---

## 1. Scope

**In**
- A native recorder (Phase 6): screen, camera, microphone and system audio,
  with a cursor and click log.
- Native desktop app (Electrobun, WKWebView UI, Bun main process). Not a web
  app — no browser support, no localhost UI server.
- macOS only (arm64). Assume macOS 26+ (WebGPU in WKWebView, VideoToolbox).
- Inputs: `.trec` recordings (screen + camera + audio + cursor data),
  mp4/mov, images, audio files.
- The features the user's 38 existing projects actually use:
  clips on tracks, groups, callouts, round corners, drop shadow, CRT monitor,
  cursor effects (size, shadow, motion blur, physics, click scaling), clip
  motion blur, animations (zoom/pan, position/scale/opacity),
  copy/paste visual properties.
- Animations are **animation blocks on clips**, end state edited on the
  canvas, with easing; no library of preset animations.
- A default keymap of familiar editing shortcuts.
- Automation as a first-class client: an MCP server drives the same commands as the
  UI.
- Import of existing Camtasia `.cmproj` projects (best effort).

**Out (for now)**
- Recording before Phase 6: we read existing `.trec` files.
- Windows/Linux, browser builds.
- Features without real usage.
- Writing `.cmproj` back out.

---

## 2. Architectural principles

1. **One document, one mutation path.** All state lives in a single typed
   `Project` document. The only way to change it is to dispatch a **command**.
   The UI, keyboard shortcuts, menus and agents (via MCP) all dispatch the same
   commands. Undo/redo, autosave and automation fall out of this for free.
2. **Features are modules.** Every feature (callouts, cursor, CRT, …) is a
   folder that registers its schema, commands, shortcuts, inspector, render
   nodes, importers and migrations with a central registry. Core code never
   mentions a specific feature.
3. **Evaluation is pure.** `evaluate(project, time) → Scene` is a pure function
   in TypeScript. It turns the edit (clips, animations, effects, cursor data)
   into a flat list of render primitives. Preview and export both consume the
   same `Scene`.
4. **One renderer.** The same Rust/wgpu renderer (`beacon-render`) draws
   the live preview (into a native GPU view in the window) and the
   export, from the same WGSL. Preview and export match by construction;
   parity tests still guard it.
5. **The renderer is dumb and generic.** It knows a small fixed set of
   primitives and runs effect passes by name from a manifest. New effects are
   WGSL + a param schema — no Rust or renderer code change.
6. **Schema-driven UI.** Inspector controls are generated from param schemas
   (as hance does with `EFFECT_SCHEMA`). A new property gets UI, undo,
   copy/paste-properties, persistence and automation without extra wiring.
7. **Versioned everything.** The project file has a schema version; every
   feature ships migrations. Old projects always open.
8. **Main process is authoritative.** The Bun process owns the document. The
   webview holds a replica updated by patches. This is what lets MCP clients
   edit a project while the UI is open and have the timeline update live.
9. **Agents can do everything.** Every action, setting and piece of app state
   is a command or query, available to agents through the MCP server and a
   skill built into the binary (§7). A feature isn't done until an agent can
   drive and see it.
10. **When unsure, ask.** Behaviour, UI, shortcuts, easing curves, defaults
   and edge cases follow established editor conventions; if it still isn't
   clear, ask rather than guess.

---

## 3. Process model

```
┌──────────────────────────── Beacon.app ─────────────────────────────┐
│                                                                        │
│  Bun main process (authoritative)                                      │
│  ├─ ProjectStore     document + command dispatcher + undo history      │
│  ├─ FeatureRegistry  all feature modules                               │
│  ├─ MediaService     importers, .trec reader, proxies, thumbnails,     │
│  │                   waveforms (ffmpeg / ffprobe child processes)      │
│  ├─ ExportService    evaluate() per frame → render sidecar → encoder   │
│  ├─ AutomationServer unix socket: MCP server(s) connect here           │
│  └─ Persistence      atomic save, autosave, crash recovery             │
│          ▲  typed Electrobun RPC (commands up, patches down)           │
│          ▼                                                             │
│  WKWebView (UI only)                                                   │
│  ├─ React shell: panels, timeline, canvas, inspector                   │
│  ├─ Document replica (applies patches, never mutates directly)         │
│  ├─ Lays out around the native preview view; draws handles over it    │
│  └─ Keymap → command ids                                               │
│                                                                        │
│  beacon-render (Rust, wgpu sidecar)                                 │
│  └─ Scene JSON in, frames out → ffmpeg/VideoToolbox encode             │
└────────────────────────────────────────────────────────────────────────┘

  Beacon MCP server ──unix socket──▶ AutomationServer (app open)
                             └─ or headless: load project file, run the same
                                commands in-process, save (app closed)
```

**Why the document lives in Bun, not the webview:** automation must work with
the app open or closed, and the UI must not be the only thing that can edit.
Commands are small JSON messages; patches are small too. The webview stays a
view.

**Preview: one renderer.** A Phase 0 spike showed the Rust renderer can draw
straight into an Electrobun native GPU view (a `CAMetalLayer` embedded in the
window) from inside the Bun process. So the preview uses **the same
`beacon-render` code as export**, built as a dylib and loaded with
`bun:ffi`; video never has to enter the webview. The HTML UI lays out around
the native view and draws handles over it. WebGPU-in-the-webview (a Phase 0 spike,
option A) stays as a fallback.

---

## 3.1 The Rust engine boundary

Beacon is a desktop app, not a web app, so all heavy work runs in native
Rust; TypeScript orchestrates.

| Work | Lives in | Why |
|---|---|---|
| Decode, `.trec` parsing, proxies, thumbnails, waveforms, probing | Rust | throughput, native codecs (ffmpeg/VideoToolbox) |
| Compositing, effects, cursor drawing (preview **and** export) | Rust (wgpu) | one renderer, GPU access (S3, S7) |
| Audio mix, volume envelopes, loudness | Rust | sample-level work |
| Silence detection, analysis, transcription (whisper binary) | Rust / native binary | CPU-heavy |
| Project model, commands, undo, feature registry, `evaluate()`, MCP server, UI | TypeScript | light, and where features plug in |

**How they talk**
- **In-process library (`bun:ffi`)** for anything interactive: preview,
  playback, scrubbing, "frame at t", quick queries. C ABI, opaque handles,
  no per-call serialisation of large data. Proven in S7.
- **Separate binary (sidecar)** for long jobs: export, proxy generation,
  transcription, batch scans. Crash-isolated, can run at lower priority;
  commands in, JSON-lines progress out.
- **Never** move pixels or samples through JSON/RPC. Frames stay in Rust (GPU
  textures or shared memory). TypeScript sends commands and the per-frame
  Scene (a small JSON description).
- **No WASM**: it only helps in a browser; natively it is slower and makes
  threads, GPU and native codecs harder.
- Rust → TypeScript events (job progress, decode ready) go through a queue
  that TypeScript polls, avoiding cross-thread callbacks into JavaScript.

`evaluate()` stays in TypeScript because features plug in there and the
Scene is small. If profiling ever shows it is a bottleneck, it can move to
Rust behind the same Scene format without changing features.

## 4. Repository layout

Same workspaces architecture as hance: one Bun workspaces monorepo, coarse
packages named `@beacon/<name>`, each consumed as TypeScript source
(`"main": "src/index.ts"`, no per-package build step), internal dependencies
as `workspace:*`, the Rust renderer as a Cargo crate inside `packages/`, root
scripts for builds, one MCP server binary built with `bun build --compile`.

```
beacon/
├── package.json             "workspaces": [explicit list], root scripts:
│                            build, build:wgpu, build:ui, gen-skills, test
├── tsconfig.json            shared compiler options (strict, bundler, react-jsx)
├── bunfig.toml              [test] root = "packages"
├── PLAN.md  ARCHITECTURE.md  CLAUDE.md
├── scripts/                 gen-skills.ts, gen-pass-manifest.ts, build-ui.ts,
│                            release scripts
├── skills/                  agent instructions + workflow docs, compiled into
│                            the MCP server (instructions, prompts, resources)
├── keymaps/                 default.json (like hance's presets/ at the root)
├── docs/                    formats/, performance and dependency notes
└── packages/
    ├── model/               @beacon/model — project types, ticks, schema
    │                        validation, migrations, command bus + undo,
    │                        feature registry, evaluate(), Scene types.
    │                        Pure: no platform calls, no engine.
    ├── core/                @beacon/core — **the API**. One interface
    │                        (BeaconCore) used by the MCP server
    │                        and the desktop app; local and remote
    │                        implementations (§7.1)
    ├── features/            @beacon/features — one folder per feature
    │   └── src/             (clips-basic, transform, animations, motion-blur,
    │                        groups, callouts, round-corners, drop-shadow,
    │                        crt-monitor, cursor, copy-properties, audio,
    │                        stitching, regions, still-frames, transcript)
    ├── media/               @beacon/media — .trec reader, ffprobe, proxies,
    │                        analyzers, caches
    ├── camtasia/            @beacon/camtasia — .cmproj import
    ├── render/              @beacon/render — TS side of export: spawns and
    │                        talks to the Rust sidecar (like @hance/gpu)
    ├── engine/              Rust (Cargo workspace, not a Bun workspace; like
    │                        hance's packages/wgpu):
    │                        beacon-media (decode, .trec, proxies, waveforms),
    │                        beacon-render (wgpu compositor), beacon-audio (mix,
    │                        envelopes), beacon-ffi (cdylib for bun:ffi: preview,
    │                        playback, queries), beacon-worker (sidecar binary:
    │                        export, proxies, analysis)
    ├── ui/                  @beacon/ui — React app for the webview:
    │                        shell, panels, timeline, canvas overlays,
    │                        inspector (preview pixels come from the native view)
    ├── mcp/                 @beacon/mcp — the `beacon-mcp` binary: a
    │                        stdio MCP server (tools, prompts, resources)
    └── desktop/             @beacon/desktop (private) — Electrobun main
                             process: services, RPC, menus, socket server
```

### Dependency graph
```
media     → model
features  → model + media    (text layout, cursor data and media probing; tests also read Camtasia projects)
camtasia  → model + media
render    → model + media    (TS wrapper over beacon-ffi / beacon-worker; derived-data cache)
core      → model + features + media + camtasia + render   (the API)
ui        → model            (renders the replica; talks to core via RPC; types only from core, media and features)
mcp       → core             (the `beacon-mcp` server)
desktop   → core + ui (bundled dist)
```
- `model` depends on nothing internal, so it can be tested in isolation.
- **`mcp` and `desktop` only ever import `core`** (and the desktop, the ui it
  bundles); core re-exports the model helpers they need. Nothing else talks to
  the engine, the media layer or project files directly.
- `ui` can't import `features` at runtime: it loads the engine when imported.
  What the editor needs of features comes in `Init` (effects, panel items,
  prop-group defaults); their types are imported with `import type`.
- The MCP server is its own small binary; a CLI can be added later as another
  thin client of `core` (backlog).
- Unlike hance's desktop app, `desktop` does **not** serve the UI from a local
  HTTP server; it loads the bundled UI as Electrobun views and talks to it over
  typed RPC.
- Features are folders inside one package rather than one package each, to
  match hance's coarse packages; a feature only becomes its own package if it
  grows heavy dependencies.

### 4.1 Sharing code with hance

**Rule:** when Beacon and hance need the same thing, consider moving it to
a **shared repo** that both depend on, instead of copying it. Share when all
three hold:
1. both projects use it **now** (not "might later"),
2. it has a stable interface,
3. a fix should reach both.
Otherwise copy it and record it in `docs/shared-candidates.md`, revisiting at
each phase gate.

**The shared repo** (working name `orva-kit`) uses the same workspaces
architecture: `packages/<name>` published as `@orva-studio/<name>`. Because
hance is a shipped product built in CI, shared packages are **published to
npm** (versioned, pinned by both apps); local development uses `bun link`.
Extraction order for each piece: move it to `orva-kit` → publish → switch hance
to the package and pass hance's tests → then Beacon adopts it.

**Candidates**

| Shared piece | In hance today | Beacon needs it for | Decision |
|---|---|---|---|
| WGSL shaders, param schemas, pass-manifest format | `core/shaders`, `core/schema.ts`, `wgpu/passes.rs` | all effects | **Share — Phase 2** (`@orva-studio/shaders`) |
| Agent skill tooling | `scripts/gen-skills.ts`, `cli/commands/skills.ts` | MCP instructions/prompts | **Share — Phase 3** (`@orva-studio/agent-skills`) |
| ffprobe / ffmpeg helpers, export presets, output quality | `core/probe.ts`, `core/export-presets.ts`, `gpu/export.ts` | media + export | **Likely share — Phase 3**, after comparing needs |
| Schema-driven controls and layout (RangeSlider, Toggle, SelectControl, EffectGroup, ResizeDivider) | `ui/app/components` | inspector, panels | **Share — Phase 4** (`@orva-studio/ui-kit`) |
| Rust sidecar protocol + generic pass runner | `gpu/wgpu-renderer.ts`, `wgpu/src` | export renderer | **After the Phase 2 gate, optional**: extract once `beacon-render` is proven |
| Electrobun shell (menus, config, signing, WebKit cache cleanup) | `desktop/` | desktop | **Revisit at Phase 4**; probably a template, not a package |
| Docs site (Starlight + llms.txt), release scripts | `docs/`, `scripts/` | later | **Copy** |
| Colour grading, LUTs, looks | `core` | — | **Stays in hance** (Beacon uses looks through the shared shaders) |

Beacon never depends on hance's app packages directly (`@hance/ui`,
`@hance/cli`, `@hance/desktop`); it only uses what has been moved to
`orva-kit`. Until a piece is extracted, Beacon may link hance's folder by
path for spikes only.


---

## 5. Core model

### Time
All times are integer **ticks** at **705,600,000 per second** — the same rate as
the `.cmproj` `editRate`. It divides every common frame rate (24, 25, 30, 60, 120,
30000/1001) and sample rate (44.1k, 48k) exactly, so frame snapping and
`.cmproj` import are lossless. JS numbers stay exact for ~147 days of timeline.

### Document
```ts
interface Project {
  schemaVersion: number;
  features: Record<string, number>;   // feature id → data version
  settings: { width; height; fps: Rational; sampleRate; background };
  assets: Record<AssetId, Asset>;     // media references + derived data
  tracks: Track[];                    // ordered bottom → top
  markers: Marker[];
}

interface Clip {
  id: ClipId;
  type: string;                       // registered by a feature, e.g. "video"
  start: Ticks; duration: Ticks;      // timeline
  mediaStart?: Ticks; speed?: Rational;
  assetId?: AssetId;
  props: Record<string, unknown>;     // validated by the clip type's schema
  effects: EffectInstance[];          // { id, type, enabled, params }
  animations: Animation[];             // blocks, see below
}

interface Animation {
  id: AnimationId;
  end: Ticks;                         // in media time (source position), so
                                      // split pieces share blocks
  duration: Ticks;                    // block spans [end - duration, end]
  easing: Easing;                     // linear, ease-in/out
  to: Record<PropPath, unknown>;      // property values at the block's end
}
```

**Animations are blocks on clips**: a clip
has a base state, and each animation block is an arrow on the clip that
transitions any animatable property to a new value over its duration with an
easing. Values hold between blocks. This maps 1:1 to `.cmproj`
`animationTracks.visual[] { endTime, duration, interp }` plus parameter
keyframes, so imports are exact. Any schema property marked `animatable` can
be a target, so new features get animation support for free.
- `type`, `props`, `effects[].type` and `params` are **open**: defined by
  feature schemas, validated by the registry. Core never hard-codes them.
- Groups are clips with their own canvas size (`props.canvas`) and nested
  tracks (`props.tracks`), shown through a time window (`mediaStart` /
  `duration`), as `.cmproj` stores them too.
  They render to an offscreen texture so effects like Round Corners apply to
  the group as a whole. Nesting is
  generic.
- Stitched clips hold an ordered list of source segments on their own inner
  timeline, shown through a window, with transform/animations/effects on the
  outer clip.
- **Recordings import as separate clips**: screen, camera and audio each on
  their own track; the camera and audio linked (the screen and audio when
  there is no camera) so cuts and moves keep them in sync, unlinkable when
  needed. The screen and camera are never linked (the user, 2026-10-13).
- Assets carry derived data by key (`proxy`, `waveform`, `thumbnails`,
  `cursor`, `transcript`), each produced by a registered **analyzer**.

### On disk
An `.beproj` folder bundle:
```
foo.beproj/
└── project.json        the document (pretty-printed, diffable)
```
Derived data (proxies, waveforms, thumbnails, transcripts) is cached
globally in `~/Library/Caches/Beacon/derived`, not in the bundle
(decided in Phase 3). Autosave snapshots (`history/`) aren't built: every
change is saved as it is made.
Media is referenced by path plus a content fingerprint so moved files can be
relinked: files inside the project folder (`recordings/`, `media/`) relative to
it, others absolute (schema 2). Standalone projects copy imports into `media/`. Saves are atomic (write temp → fsync → rename). A lock file
prevents two writers; the MCP server talks to the app instead when it is open.

### Migrations
`schemaVersion` covers core shape; `features[id]` covers each feature's data.
On open: core migrations run first, then each feature's migrations for its
own data. Migrations are pure `(doc) → doc` functions with fixture tests.

---

## 6. The feature contract

Everything user-visible is a feature. A feature is a folder exporting:

```ts
export interface Feature {
  id: string;                     // "cursor"
  version: number;                // data version, drives migrations

  clipTypes?: ClipTypeDef[];      // schema for props, default values,
                                  // which effects/animations apply
  effects?: EffectDef[];          // param schema + render pass reference
  analyzers?: AnalyzerDef[];      // derive asset data (e.g. cursor track)
  importers?: MediaImporterDef[]; // file types this feature can ingest

  commands?: CommandDef[];        // id, args schema, apply(doc, args) → patch
  keymap?: KeyBinding[];          // defaults; keymaps/*.json can override
  menus?: MenuItemDef[];

  inspector?: InspectorDef[];     // optional: custom sections; default is
                                  // generated from the schema
  panels?: PanelDef[];            // optional: whole UI panels

  evaluate?: EvaluateHook;        // contribute primitives to the Scene; gets
                                  // timeline context (neighbouring clips,
                                  // source times) for cross-clip behaviour
                                  // like cursor smoothing across edits
  passes?: RenderPassDef[];       // WGSL file + uniform layout from params

  camtasia?: CamtasiaMapper[];    // map .cmproj _types / effectNames in
  migrations?: Migration[];
}
```

**Adding a feature checklist**
1. Create `packages/features/src/<name>/` with an `index.ts` exporting a `Feature`.
2. Declare schemas; inspector UI, copy/paste-properties, persistence and
   agent exposure (commands, MCP tools, skill docs) come from them.
3. Add commands if it needs operations beyond setting params.
4. If it renders: add a WGSL pass + `passes` entry, or an `evaluate` hook that
   emits existing primitives.
5. Add a `.cmproj` mapper if imported projects use it.
6. Add a golden-frame test, a migration fixture, and an agent test: drive the
   feature only through MCP tools and verify it with `frame.at`.
7. Register it in `packages/features/src/index.ts`.

No changes to `model`, `commands`, `evaluate`, `render`, `ui` or `automation`
should be needed. If they are, the contract is missing something; extend the
contract, not the core.

---

## 7. Commands, undo and agent control

An agent can do **everything** a person can, and see everything a person
sees. This follows hance's model (one agent surface, instructions baked into
the binary, render → look → iterate loops) and goes further, because the
command bus covers the whole app, not just export.

### Commands
- A **command** = `{ id, args }`. `CommandDef` has an args schema, a
  description (used for agent docs, MCP tool docs and the command palette) and
  `apply(draft, args, ctx)`, which mutates an Immer draft of the document;
  patches and inverse patches are derived from it.
- The dispatcher runs `apply` inside a **transaction**, validates the result
  against schemas, records inverse patches for undo, persists, and broadcasts
  patches to the webview.
- **Transactions group commands**: a drag is one undo step; an agent edit of 40
  cuts is one undo step labelled "Agent: rough cut".
- **Every command supports `dryRun`**: it returns the patch, a readable diff and
  optionally before/after frames, without applying anything.

### Agent parity — nothing is UI-only
- **Document edits** go through commands (always true, §2.1).
- **App state is commands too**: selection, playhead, in/out range, timeline
  zoom and scroll, open panel and inspector tab, canvas zoom, play/pause,
  open/close/save project, preferences, keymap. Session state is not undoable,
  but it is fully drivable and readable.
- **Parity is enforced by tests**: every menu item, shortcut and inspector
  control must resolve to a registered command id; a lint fails any UI code
  that mutates state without dispatching.

### What the agent can see
| Query | Returns |
|---|---|
| `project.describe` | Plain-text summary: tracks, clips, animations, effects, durations |
| `project.get` / `query` | The document, or a JSONPath slice of it |
| `frame.at` | Rendered still at a time (preview or full quality) |
| `frames.sheet` | Contact sheet across a range, for judging pacing and cuts |
| `clip.preview` | Short low-res render of a range, for judging motion |
| `ui.snapshot` | Screenshot of the app window, plus a structured description of what is on screen (selection, playhead, visible range, open panels) |
| `transcript.get`, `audio.levels`, `cursor.track` | Analyzer data |
| `commands.list` / `commands.describe` | Every command with schema and docs |

### 7.1 The core API (`@beacon/core`)
Everything an agent or the app can do goes through one interface:

```ts
interface BeaconCore {
  open(path: string): Promise<ProjectHandle>;
  create(opts: NewProjectOptions): Promise<ProjectHandle>;
  save(h: ProjectHandle): Promise<void>;
  run(h: ProjectHandle, command: string, args: unknown, opts?: { dryRun?: boolean; label?: string }): Promise<CommandResult>;
  transaction(h: ProjectHandle, label: string, fn: (tx: Tx) => Promise<void>): Promise<CommandResult>;
  undo(h: ProjectHandle): Promise<void>;
  redo(h: ProjectHandle): Promise<void>;
  query(h: ProjectHandle, name: string, args?: unknown): Promise<unknown>;   // project.describe, timeline.clips…
  frame(h: ProjectHandle, time: Ticks, opts?: FrameOptions): Promise<Image>;
  export(h: ProjectHandle, opts: ExportOptions): Job;
  import(h: ProjectHandle, files: string[], opts?: ImportOptions): Job;
  commands(): CommandInfo[];                     // name, description, JSON schema
  watch(h: ProjectHandle, fn: (e: CoreEvent) => void): Unsubscribe;
}
```

- **Local implementation:** runs in-process, loads the Rust engine (`beacon-ffi`,
  `beacon-worker`), reads and writes the project file. Used by the MCP server
  when the app is closed, and by the desktop app itself.
- **Remote implementation:** a thin client speaking the same interface over
  the app's unix socket to the app's own local core. Used by the MCP server
  when the app is open, so edits appear live and share one undo history.
- **Selection is automatic:** the MCP server connects to the socket if the app owns
  the project's lock, otherwise run locally.
- The interface is versioned; the MCP tools and agent docs are generated
  from `commands()` and the query list.

### Surfaces: MCP first
- **MCP server (`beacon-mcp`)** is the agent surface. A stdio server any
  MCP client (Claude Code, Claude desktop, others) can launch.
  - **Tools:** every command and query becomes a tool automatically (name,
    description and JSON schema from the `CommandDef`), plus `frame.at`,
    `frames.sheet`, `ui.snapshot`, `export`, job status.
  - **Resources:** the project summary, timeline, transcript and command
    reference, so an agent can read state without calling tools.
  - **Notifications:** patches and session events ("the user selected this
    clip") stream to the client, replacing a `watch` command.
- **Live or headless:** with the app open, the MCP server connects over the
  unix socket and edits appear live on the timeline; with it closed, it loads
  the project headlessly and runs the same code (§7.1).
- **CLI: backlog.** A CLI would be another thin client of `core`; nothing in
  the design depends on it.

### Agent instructions, baked into the server (as hance does with its skill)
- The MCP server's **instructions** field carries the version-matched entry
  doc; workflow guides are exposed as **MCP prompts** and reference docs as
  **resources**. One binary, nothing to install separately.
- The command reference is **generated from the registry**, so a new feature's
  tools are documented for agents automatically.
- Workflows are written by hand: `rough-cut`, `zoom-pass`, `cursor-polish`,
  `captions`, `review`, `export`. Each follows hance's `refine` loop: act with
  `dryRun` → render frames → judge against intent → apply → repeat.

### In-app agent (later)
An agent panel in the app (like hance's AI adjustments tab) uses the same
commands and queries, so anything it does is visible on the timeline and
undoable in one step.

Decided with the user (2026-10-17), for a preview on its own branch:
- **Not a chat panel**: a prompt tied to what is selected ("zoom on each
  click", "cut the false starts"), from the command palette or the
  selection, whose run is shown as it goes and is one undo step ("Agent:
  <prompt>"), with Undo the Agent's Changes.
- **A real harness, not a hand-written tool loop**: Codex through its app
  server (JSON-RPC), connected to Beacon's own MCP server for the open
  project, so it has every command and query already. Behind a small
  adapter, so Claude Code can be added later (with an API key: Anthropic
  doesn't allow third-party apps to sign in with Pro or Max plans).
- **Sign in with ChatGPT**, which Codex's app server does itself (it keeps
  and refreshes the tokens; Beacon never holds a key). Fine for local use;
  a paid or hosted Beacon needs OpenAI's separate access process.
- **Codex pinned and bundled**, fetched and checksummed by the build like
  FFmpeg and Whisper, never run from PATH.
- Settings › General gets an Agent section: sign in, and the model.

---

## 8. Evaluation and rendering

### Scene primitives
`evaluate(project, t)` flattens the timeline at time `t` into:

```ts
type Primitive =
  | { kind: "video"; asset; mediaTime; transform; crop; opacity; passes }
  | { kind: "image"; asset; transform; crop; opacity; passes }
  | { kind: "solid"; color; rect; passes }
  | { kind: "sprite"; image; transform; opacity; passes }  // cursor
  | { kind: "backdrop"; rect; cornerRadius; invert; passes } // blur, pixelate,
                                     // spotlight: processes what's below it
  | { kind: "group"; children; transform; opacity; passes };
interface Scene { width; height; background; layers: Primitive[] }
```

- Animation blocks, groups, speed, ripple results and cursor smoothing are
  all resolved **here**, in TypeScript, once. Renderers never see clips.
- **Callouts and other text** are rasterized by the app (Canvas2D/Core Text)
  into cached images keyed by a hash of their params. Both renderers treat them
  as `image` primitives, which keeps text identical in preview and export.
- **Cursor:** the cursor feature's analyzer extracts the `.trec` cursor track,
  clicks and cursor images into `cache/`. Its evaluate hook applies
  smoothing/physics and click scaling and emits a `sprite` at the user-chosen
  size. Its passes add shadow and motion blur.
- **Motion blur (clips):** evaluate also emits each layer's transform at
  `t - shutter` (from the animation blocks), so the `motion-blur` pass can
  blur along the real motion path. Cursor motion blur uses the same pass with
  the cursor's velocity. One pass, two features.

### Passes
A `RenderPassDef` = WGSL file + entry point + uniform layout generated from the
effect's param schema. Preview and export are the same Rust renderer
(`beacon-render`, §3): the preview draws into the window's native view from
proxies while scrubbing and playing, decoded in process (`beacon-decode`,
natively through VideoToolbox for H.264/HEVC); export reads the originals
and encodes to ProRes/H.264/HEVC.

The Rust renderer has no per-effect code: adding a pass to the manifest is
enough.

### Export
`ExportService` walks frames, calls `evaluate`, streams Scene JSON to
`beacon-render` over stdin, and the sidecar pipes frames to the encoder.
Audio is mixed separately from the evaluated audio clips, then muxed.
Volume envelopes (fades, ducking) apply in both the
preview (Web Audio gain automation) and the export mix.

### Parity
A golden test renders the same frames through preview and export and fails if
they diverge beyond a small threshold.

---

## 9. Media pipeline

- **Importers** (registry) turn a file into an `Asset` with streams.
  - `.trec`: QuickTime container. Streams: `tscc2` screen (decodable by
    ffmpeg ≥ 7), H.264 camera, AAC audio. A custom `TSCM` box
    holds `DATA` chunks keyed by a 16-byte id. Verified on recorder 2026.2:
    - `…af2`: cursor positions, 16-byte records `<f64 seconds, i32 x, i32 y>`
      in screen points (~30 Hz).
    - `…af0`: mouse events, `<f64 seconds, u32 type>` (1 = down, 2 = up).
    - `…af1`: cursor images (PNG).
    - keyboard shortcuts, scroll wheel, focused app and window-title
      timelines, focused-window rects, devices — full reference in
      `docs/formats/trec.md`.
  - mp4/mov/png/jpg/mp3/m4a/wav via ffprobe.
- **Analyzers** produce derived data into `cache/`: proxy (HEVC through
  VideoToolbox, half size above 1920 px wide, 8 Mb/s screens and 5 Mb/s
  cameras; built Quietly or Fast, `docs/performance.md`), thumbnails, waveform peaks, cursor track, transcript.
  Analyzers are versioned so cache entries are rebuilt when they change.
- The `.trec` reader is fixture-tested against several real recordings and
  fails loudly on unknown layouts rather than guessing.

---

## 10. UI architecture

- React 19 + Tailwind, an editor layout: media bin / library / effects
  (left), canvas (centre), properties (right), timeline (bottom).
- **Panels are registered** (`PanelDef`), so features can add tabs.
- **Timeline** is drawn on a canvas (not DOM per clip) for performance, with a
  DOM overlay for handles and text editing. It reads the replica and emits
  commands only.
- **Canvas**: the selection, handles and snap guides are drawn by the native
  preview itself (no flicker); dragging emits `clip.set` commands coalesced
  into one undo step.
- **Inspector** is generated from schemas, with optional feature-provided
  sections.
- **Keymap:** `keymaps/default.json` maps key chords to command ids. A user
  override file is merged on top. Menus show the bound shortcut.
- **Copy/paste properties** is generic: copies a selected set of schema groups
  (transform, cursor, effects) from one clip and applies them to others as one
  transaction.
- **Command palette** (planned, Phase 8) lists every registered command, so
  nothing is reachable only by mouse.

---

## 11. Camtasia `.cmproj` import

`@beacon/camtasia` parses `project.tscproj` (ticks map 1:1) and builds tracks and
clips from core types. Each feature's `CamtasiaMapper` claims the
`_type`s and `effectName`s it understands (e.g. `cursor` claims
`CursorShadow`, `CursorMotionBlur`, `CursorPhysics`, `LeftClickScaling`).
`animations` claims `animationTracks`, `motion-blur` claims `MotionBlur`.
Unclaimed items are listed in an import report rather than dropped silently.

Known gaps to handle: animation tracks inside clips,
speed changes (`mediaDuration ≠ duration`), `StitchedMedia`, nested groups,
scenes beyond the first.

---

## 12. Testing

**End-to-end first; few unit tests.** Tests exercise the real product path on
real data rather than isolated functions.

1. **MCP-driven end-to-end tests (main harness, from Phase 3).** A test is a
   scenario run through the MCP server against real projects: run commands,
   then check results with queries (`project.describe`, `timeline.clips`) and
   rendered frames (`frame.at`) compared against reference images. With the
   app open, `ui.snapshot` checks UI state without touching the mouse. These
   run in the background and double as proof that agents can drive
   everything.
2. **Real-data checks per phase.** Phase 1: every `.trec` in `client-videos`
   reads with zero errors. Phase 2: re-render a real project headless and
   check its frames. Preview/export parity compares the same frames from both
   paths.
3. **A small set of unit tests**, only where bugs are silent and damage
   projects: command apply + undo returns the original document exactly,
   project migrations, ticks/frame maths.
4. **The UI harness** (`scripts/ui-harness/`, `bun run test:ui`): the
   editor UI in headless Chromium against a `LocalCore`, clicking, dragging
   and typing with no window; a flow is added when a UI feature lands. It
   doesn't show the native preview or WebKit's behaviour, so the app itself
   is still checked over MCP (`ui_snapshot`) and by the user.
5. **Computer-use visual tests (evenings).** Occasional "does it look and
   behave right" checks that drive the real app window with screenshots,
   clicks and keystrokes. They take over the screen, so they run in the
   evening when the user isn't working, with the display kept awake and the
   Mac unlocked. Never during work hours.

Chrome CDP doesn't reach the app: Electrobun uses the system WebKit view, so
the harness serves the same UI to headless Chromium instead.

---

## 13. Phases

Work is split into phases. Each phase ends at a **gate**: a decision point
with a concrete test. A phase only starts when the previous gate passes.
Headless automation (the #1 use case) lands **before** the UI, so the project
pays off even if the editor UI takes longer than planned.

### Phases 0–5 — done
Detailed logs of these phases are in the archived repository; what exists is
in `ARCHITECTURE.md`.

- **Phase 0 — spikes.** The preview in the webview, render throughput, the
  `.trec` layout across every recording, and the native GPU preview view.
- **Phase 1 — foundations (2026-10-06).** Workspaces, `@beacon/model`
  (ticks, schemas, migrations, commands with exact undo, feature registry),
  the strict `.trec` reader in `beacon-media`. `bun run dump-trec` reads all
  338 recordings with no errors.
- **Phase 2 — render engine (2026-10-07).** `evaluate` → Scene, the
  `beacon-render` compositor, the visual features and `.cmproj` import; a
  real project re-rendered headless looks right. Shaders stay out of
  `orva-kit` for now (`docs/shared-candidates.md`); callout text is
  rasterized with Core Text.
- **Phase 3 — headless automation (2026-10-08).** The `beacon-mcp` server:
  Claude Code rough-cut a raw recording from its transcript, zoomed and
  exported it with no app open. Transcripts are local whisper.cpp
  (`ggml-large-v3-turbo-q5_0`); tool names use underscores, command ids dots;
  one project per MCP session, saved after every change; command times are
  seconds snapped to frames; derived data is cached globally
  (`~/Library/Caches/Beacon/derived`); import fits each stream to the canvas.
- **Phase 4 — editor shell (2026-10-08).** Electrobun 2.0.2 with a Bun main
  process; the native preview and the HTML share one window through
  `<electrobun-wgpu>`; newline-delimited JSON-RPC over a unix socket so the
  MCP server drives the open app (`RemoteCore`); app state (selection,
  playhead, panels) lives in the model so agents can drive it.
- **Phase 5 — editing (closed 2026-10-12, v0.1.0).** In four parts, each
  gated by the user's own run in the app:
  - *5a timeline editing:* select, move, trim, split, ripple delete,
    cut/copy/paste; a recording's clips select one by one in the editor
    while agents' commands include linked clips (changed 2026-10-13, the
    user: linked clips select and edit together in the editor too, as in
    DaVinci, with Unlink to separate them; only a recording's camera and
    audio are linked, never its screen and camera); a drag is one command sent
    on release, drawn as a ghost from the same maths (`model/edit.ts`);
    drops over other media are refused, magnetic tracks make room.
  - *5b properties and canvas:* edits apply at the playhead (the animation
    block in effect there, else the base value); drags coalesce into one undo
    step; canvas handles, ⌥-drag crops; Copy Properties copies everything;
    panel items drag onto media.
  - *5c animations and audio:* animation blocks drawn on clips, ⇧A custom
    animation and Restore; audio points, 1 s fades, silence and restore.
  - *5d groups and stitching:* grouping keeps the picture, an open group is
    an edit scope, stitched media is its own clip type.
  - *5e hardening:* an architecture review's bugs and structure fixes, then
    the Media Bin, Finder drops, J/K/L shuttle, the Export dialog and
    Settings, colour-accurate export tagging, crisp vector cursors, loudness
    levelling, Clip Speed, X/Y tilt, the Media Bin preview, text edited in
    place, and the headless UI suite (`bun run test:ui`).

### Phase 5.5 — Design overhaul
A new look for the editor, decided 2026-10-10: the overhaul comes after
Phase 5's behaviour is settled and before the recorder, whose screens are then
built in the new design. Mostly token values and the shared components
(5e's design tokens come first); layout changes are design work in the
components. Starts when the user says go.
**Started 2026-10-12.** The user's direction: modern and futuristic, green on
dark grey, like CapCut and the Dribbble concept "Online video editor concept
VisionX" (shots/23126679); tokens and shared controls, the layout
kept. First pass
(rehearsed offscreen, waiting for the user's look in the app): graphite
surfaces with one electric green accent (`#3ee68d`); Space Grotesk (Geist
from 2026-10-13, the user's choice); corner
tokens (`--radius-*`, `--radius-panel`) and panels as rounded cards with a
6 px gutter (`panel-card`); filled fields without outlines, pill rail
items, an accent-underlined tab, a `primary` button look (Export, Create,
Done); the canvas selection white. Timeline clips coloured by kind (the
user, 2026-10-12): screen recordings and imported video and images green,
a recording's camera blue (the user's change), audio orange, annotations purple, groups neutral; what is applied to a clip yellow (the fx badge and animations); a
stitched clip takes its pieces' colour. After the user's run (2026-10-12):
an icon-only left rail (names in tooltips); green snap lines (the canvas
guides, and a line at the snap point while dragging on the timeline); ⌘S
flashes "✓ Saved automatically" (no dialog); Elevation gone from the
cursor's properties; a trash icon instead of "•••" when Remove is the only
action; mute, lock and eye on every track; a track shows its name only when it has one (else a faint number), and the headers are 100 px wide until one does (156 px); Project Settings and New Project by shape (Landscape / Square / Portrait tabs, then that shape's sizes), Width × Height with a padlock between them, "Background Color"; dialogs centred both ways (only the panel masked out of the native canvas, so the canvas stays visible; the window pinned against WebKit scrolling it to a focused panel), with an 18 px title and a larger close button (`ModalHeader`, `BACKDROP`, `SHEET` in `controls/modal.tsx`), labels without colons; animations drawn as two keyframe diamonds joined by a solid yellow band (the user's sketch), the diamond clicked red; Phosphor icons everywhere (`Icon`, `drawIcon`, `scripts/icons.ts`), filled while active; properties tabs spread across the panel, names on hover; dials with a green pointer, no colons or bold labels left; the Media Bin titled "Media", ⌫ on a selected item deletes it; annotation clips labelled by what they are (a text callout's text, Shape, Blur…); colour values in effects get a colour swatch (Drop Shadow's colour); right-click on the canvas: the clip's menu (plus Project Settings… and Zoom to Fit) over a clip, else Project Settings…, Paste, Zoom to Fit, and the webview's Reload/Inspect menu suppressed outside text fields; a `.cmproj`'s unnamed tracks imported unnamed ("Track N" names already stored are shown as numbers); a shared `TrashButton`; moved or deleted media shows
Missing on its Media Bin tile, builds no proxy (the raw ffmpeg error the user
saw), and Locate Media… in its menu relinks it (`core.relink`, refused unless
it is the same media; MCP `media_missing`, `media_relink`).
2026-10-13 (the user): the playhead is one colour, a thin white line under a
small pin (as CapCut, Premiere and Resolve), without Camtasia's green/red
handles; an in/out range (I/O, ⌘-drag) is a band on the ruler whose edges
drag there. A proxy is a "P" badge at a Media Bin tile's top right. The
properties panel drops the clip's name; effects have their own fx tab
(selecting an effect opens it); the cursor tab has a macOS-style pointer
(a custom icon beside Phosphor's); Position has no Z; rotation is a gizmo,
three rings seen slightly from above (X red, Y green, Z blue) with a card
showing the clip's orientation, plus a number box per axis. The transport
is centred, the Media Bin says "Sort", and dragging an audio clip's volume
line shows its level as a percentage. Audio's waveform is drawn at the level
it plays (boost × the volume line, so fades taper); the Audio tab has Volume
(the line's level at the playhead) and Boost (the `gain` prop, up to 500%,
renamed in the UI only); the volume line stays a line. Clip Speed is its own
tab (not an effect: it is the clip's timing), shown once the speed is changed
or Clip Speed is chosen. A tilted (X/Y rotation) clip's effects run on the
flat clip, which is then drawn in perspective (the CRT was sheared and cut
off). The Media Bin (the user: less like Camtasia, never grouped by type)
has no title or type groups: a search field, All/Video/Audio/Images chips,
one sort menu (each sort with its direction), grid or list, an Import tile
first, and tiles showing the picture with its duration and kind, a P for a
proxy and a check for media on the timeline (`ui/src/media-bin.tsx`).
Snapshot saves to the project's media folder or a folder set in Settings >
General > Save Snapshots To (`captureFrame`'s `folder`, MCP `frame_capture`
too; checked as any write, never inside a project), and says so in a toast
with Show in Finder, as a finished export does (the shared `Toast`). A
muted track's audio is drawn silent (faded, waveform flat) and its header
speaker turns orange; muting is for quick listens (the user), so the Export
dialog warns when a muted track has audio, with Unmute.
Reviewed 2026-10-12 (PR #6): cancelling a job starts no more processes (a
cancelled proxy build used to restart in software); native decoding asks for
4:2:0 and reports decode errors; Settings and Export use `Modal`, with one
`SettingsRow` and `TextInput`; tokens alias the colour they repeat, one green,
type sizes as tokens (`text-caption`, `-label`, `-body`, `-title`); effect
colours marked in their schema (`RgbaSchema`). Checked in the app over MCP
(preview, timeline, effects, proxy cancel); the dialogs over the native
canvas are the user's to check.
**Closed 2026-10-13** (the user: finished for now, with things to add later).

### Phase 6 — Recorder
A native recorder: a small window
with four sources, each toggled and picked from its devices, and a rec
button with a countdown.
- **Screen:** ScreenCaptureKit, display choice and frame rate (up to 60),
  hardware encoding, recorded **without** the cursor (Beacon draws its
  own).
- **System audio:** ScreenCaptureKit (no virtual audio driver).
- **Camera and microphone:** AVFoundation.
- **Cursor log:** positions, button events and cursor images while
  recording, as `.trec` stores them (`docs/formats/trec.md`), so the
  cursor feature, smoothing and later auto-zoom work unchanged. Keystrokes
  later (they need the Input Monitoring permission).
- **Output:** a `.brec` folder per take (Beacon recording; named 2026-10-13, not `.trec`, which is TechSmith's), one file per stream plus a JSON
  data file, imported like a `.trec` (linked Screen, Camera and Audio
  clips). `.trec` is not written.
- Native capture lives in the engine (Rust over the macOS frameworks
  through objc2) as a recording sidecar, so a long take survives a UI
  crash; the UI and agents drive it through `recorder.*` commands. A short
  spike first proves ScreenCaptureKit and AVFoundation through objc2; if
  their callbacks prove too awkward there, the sidecar is written in Swift
  instead (same JSON-lines protocol, nothing else changes).
- Later, if used: region and window capture, pause/resume.
Risks: keeping four sources in sync over long takes; macOS permissions
(Screen Recording, Camera, Microphone).

**Spike (2026-10-13): objc2 works; no Swift fallback needed.** The
`beacon-record` crate (`beacon-recorder devices`, `beacon-recorder spike
<dir> [seconds]`) captures through objc2 0.6.5 and the 0.3.2 framework
crates: ScreenCaptureKit for the screen (3600×2338, no cursor, up to 60 fps)
and system audio (48 kHz stereo), AVFoundation for the camera and microphone,
each sample buffer appended to its own `AVAssetWriter` (HEVC in hardware)
as it arrives. The callbacks were not awkward: `define_class!` gives an
`SCStreamOutput` and an AVCapture sample-buffer delegate in ~20 lines each,
completion handlers are `RcBlock`s waited on with a channel, and buffers go
straight from the callback to the writer with no copy. Run with the Mac
locked (the user away), so the screen was the lock screen and the camera
was skipped (its permission was never asked; asking shows a prompt).
- **One clock.** Both frameworks stamp buffers with the host clock
  (`SCStream.synchronizationClock` and the capture session's read 2-4 µs
  from `CMClockGetHostTimeClock`, the time between the reads), so streams
  are aligned by their timestamps: each file starts at its first sample after
  the take began, and its start is kept in the data file.
- **Sync across the frameworks, measured:** a tone played every 20 s of a
  2-minute take, heard by ScreenCaptureKit's system audio and by
  AVFoundation's microphone through the speakers: the microphone is 25.0,
  25.0, 25.0, 25.2, 25.1 ms behind, constant (the speakers' output latency,
  not drift). No buffer dropped (224 screen frames, 6,000 + 11,254 audio
  buffers); buffers arrive 12 ms (microphone) and 55 ms (system audio) after
  their timestamps.
- **Audio as PCM, not AAC.** `AVAssetWriter`'s AAC is read by FFmpeg (our
  decoder and mixer) 44.0 ms late (its priming edit; same in every take), and
  a crash leaves an unreadable `.m4a`. PCM `.wav` is sample-exact and
  survives a crash; 16-bit 48 kHz stereo is ~0.7 GB an hour, small beside the
  screen. (`.wav` caps at 4 GB, ~6 h of stereo; `.caf` past that if needed.)
- **Video as fragmented MPEG-4.** Killed with `kill -9` 9 s into a take: a
  fragmented `.mp4` (`movieFragmentInterval` 2 s) still reads to 8.0 s; a
  QuickTime `.mov` is never fragmented by `AVAssetWriter` (asked, it writes a
  plain movie) and is unreadable after a crash, as is the AAC. Files decode
  with `beacon-decode` as recorded.
- **Sparse screen frames**, like tscc2: ScreenCaptureKit sends a frame only
  when the screen changes (439 of 481 callbacks idle on a still screen). A
  fragmented file ends at its last frame, not at the take's end, so the take's
  length goes in the data file (or the last frame is appended again at stop).
- **Permissions** are read without prompting (`CGPreflightScreenCaptureAccess`,
  `authorizationStatusForMediaType`); ScreenCaptureKit lists no displays while
  the display sleeps.
- Not yet checked (needs the Mac unlocked and the camera allowed): the screen
  against the audio with a visible flash, and the camera against the
  microphone. Both pairs share their framework's clock, as the two audio
  streams did.
**Steps (2026-10-13):** (1) the recorder process and `.brec` takes; (2) the
cursor log; (3) importing `.brec` as linked clips; (4) the recorder window and
`recorder.*` commands; (5) the gate.

**1. The recorder process (2026-10-13).** `beacon-recorder serve` takes one
JSON command per stdin line (`devices`, `access`, `start`, `status`, `stop`)
and answers with one JSON event per stdout line; `record <dir> [seconds]
[--tones]` does the same from the command line (it replaces `spike`). A take
is a `.brec` folder (`docs/formats/brec.md`): `screen.mp4` (HEVC, fragmented),
`camera.mp4`, `system-audio.wav`, `microphone.wav` and `recording.json`, the
data file, written when the take starts and again when it stops. Every file is
opened before capture starts, so a refused source leaves nothing running or
behind. Checked on this Mac: a take's streams start within 19 ms of it, no
buffer dropped, no audio drift; stdin closing mid-take (the app quit or
crashed) stops the take and finishes every file; `kill -9` mid-take leaves
the screen readable to its last 2 s fragment, the WAVs to the kill, and
`recording.json` saying `complete: false`. The camera (1920×1080 at
30 fps, HEVC) uses its own encoder settings: AVFoundation recommends none for
this Mac's camera. A camera's first frame comes about 0.5 s after it starts, so
a take begins once the camera and microphone deliver (up to 3 s), and every
stream starts within 35 ms of it. The app will need
`NSCameraUsageDescription` and `NSMicrophoneUsageDescription` in its
Info.plist for `access` (step 4). **Sync, measured (2026-10-13):** a video flashing white with a 1 kHz beep
every 2 s, played full screen by QuickTime through the Mac's speakers while
recording screen, system audio, camera and the built-in microphone; each
stream's events at its `start` plus the time in its file, the same at all five
flashes to 1 ms: system audio 9.064 s, screen 9.058 s (6 ms before it, under
one 60 fps frame), microphone 9.090 s (26 ms after the system audio: the
speakers and the air, as the spike's 25 ms), camera first lit at 9.089 s and
fully at 9.123 s (30 fps, so within one frame of the microphone). Lined up by
their timestamps the streams need no correction: the camera's picture is at
most a frame behind its sound, inside what viewers notice (sound leading by
over ~45 ms). The display's and camera's own delays can't be told apart this
way, nor any better than a camera frame.

**2. The cursor log (2026-10-13).** A take recording the screen writes
`cursor.jsonl` and a `cursor-N.png` per image (`docs/formats/brec.md`):
positions and buttons polled about 100 times a second through CoreGraphics
(no permission), images through `NSCursor.currentSystemCursor` (deprecated,
the only public way, working on macOS 26 without registering as an app),
`.trec`'s button codes. Checked against a probe reading every input API side
by side: the same 12 left clicks at the same times, 2 right clicks, and the
arrow, I-beam and hand. macOS's large-cursor setting enlarges the arrow and
I-beam images (28×40 points) but not the hand (32×32): step 3 draws them at
their own sizes.

**3. Importing a take (2026-10-13).** A `.brec` imports as one recording asset
(the folder), as a `.trec` does: one Media Bin item, its clips stacked and
linked the same way (`docs/formats/brec.md`). Everything that opens a stream
(the renderer's video and audio, proxies, waveforms, transcripts, loudness,
thumbnails) goes through `streamSource`, since a take keeps each stream in its
own file. Each clip starts into its file by how much later the latest stream
began, so all show the same moment (checked: the screen 4.0 ms in, the camera
12.4 ms, the system audio 2.2 ms); a stream's `offset` from the sync check
will move it the same way. The cursor is drawn from the take's PNGs at the
logged positions (checked in rendered frames: the arrow's tip and the I-beam's
middle on the logged point). Drag and drop takes a `.brec` folder.

**4. Recording from the app and agents (2026-10-13, under way).** Core
records (`recorderDevices`, `recorderAccess`, `recordStart`, `recordStatus`,
`recordStop`), over the app's socket too, through one `beacon-recorder serve`
sidecar (`Recorder` in `@beacon/media`); MCP has `recorder_*` tools. A take
goes in the project's `recordings/<date time>.brec`, and stopping imports it
into the project it was started for; closing that project stops and imports it
first. Checked headless: a 3 s take started (about 0.5 s while the sources
warm up), refused a second start, reported its status, stopped and imported as
linked clips with its cursor. Info.plist gets the camera and microphone usage
strings and declares `.brec` a package (`dev.beacon.recording`): Electrobun's
config can't, and Hutch's build doesn't run `postWrap`, so `bun run build`
patches the built bundle and a dev bundle patches itself at startup
(`src/bun/info-plist.ts`). File › Record… (⌘R; the user chose
2026-10-13: a dialog in the editor, Beacon hidden while recording, the take at
the end of the timeline) lists each source with a checkbox and its device
(display and frame rate, camera, microphone, system audio), the last ones used
remembered, and a refused permission's place in System Settings under it.
Record counts down 3-2-1, asks for the camera or microphone permission if
needed while the window is up, hides Beacon and starts; a menu-bar item shows
● and the time with Stop Recording, as ⌘⇧2 does anywhere; stopping imports the
take and brings Beacon back. Checkboxes and radio buttons are green
(`accent-color`), not WebKit's blue. Run in the app by the user (2026-10-13):
recording, hiding, the menu-bar item and ⌘⇧2 worked, and the camera prompt
came up with the new usage string. Editing the take, its camera vanished once
its proxy was deleted: AVFoundation's camera encoder writes open-GOP HEVC
(CRA keyframes with leading pictures that reference frames before them), and
the preview's native VideoToolbox decoding failed every seek on them where
FFmpeg drops them. After a seek it now starts at the keyframe and skips
what's shown before it (`shim.c`; `matches_ffmpeg.rs` seeks into a camera
take). The dialog previews every source
(2026-10-14, the user's choice after looking at Screen Studio, Loom and OBS):
the display (480 wide, 5 fps) beside the camera (320 wide, 30 fps) at the top,
the microphone's and system audio's levels as meters with a held peak on their
rows. `beacon-recorder serve`'s `preview` runs capture that writes nothing;
only sources Beacon may already use are previewed (asking waits for Record).
Under each preview, the size and rate a take records it at (as Camtasia shows
on its camera): the display's points by its backing scale, the camera's active
format, both reported by `devices`.
While a take records, a small panel floats top right over the screen (the
time, Stop, and both levels as rolling waveforms), left out of
the take: ScreenCaptureKit's filter excludes the window by its title. The take
feeds it (`start` with `monitor`): the microphone's level from its
connection, the system audio's from its buffers, so nothing opens the devices
a second time mid-take. It showed the camera too until 2026-10-14: at 15 fps
and 320 wide, JPEG-encoded in the camera's own callback, it looked choppy to
the user and cost the take, and the Record dialog already shows the camera
before it starts, so it went (the user's choice). The dialog's previews are
pulled, not pushed (`recordFrames` answers with the newest once there is
one): pushed, a busy page fell behind and showed the camera late. A chip per
source recorded sits under the time (2026-10-14, the user's choice, kept
minimal): its dot turns red once nothing has arrived from it for 2 s (an idle
screen's empty frames count) or its writer failed, from `live` in the take's
level events. The camera's turns amber while its picture is black (every sample of a
32×18 glance, four a second, under 24 of 255 for a second) or frozen (the same
glance for 1.5 s: a live camera's noise always changes some of it), as a card
that loses its camera sends (2026-10-14, after the 5 s of black below). After a take, Beacon offers to name it (the media
item and its clips; the folder keeps its date and time). The panel has a grip
to drag it by and – to hide it to the menu-bar item, whose menu shows it again.
Check Sync (2026-10-14): Settings ›
Recording (a camera and microphone, their delay typed or measured) and the
Record dialog's Sync row run it. A black window covers the display and
flashes white six times, 1.5 s apart, each with a 1 kHz beep played by
`afplay`, while a take of the screen, system audio, camera and microphone
records into the cache (`recordSyncCheck`); `measureSync` (`@beacon/media`)
finds each flash's brightening (halfway up, between camera frames by straight
line) and each beep's start (1 kHz energy in 2 ms steps), and takes the median
over flashes of (camera - microphone) - (screen - system audio): the second
term is how far apart Beacon fired the flash and the beep, so they needn't fire
together. Left over: the display's and speakers' own delays, a few ms. On a
made-up take with the camera 110 ms late it measured 121 ms (a 30 fps camera
sees a frame every 33 ms). The delay is saved per pair in the app's settings,
and a take recorded with the pair gets the camera's `offset` (minus it) in
`recording.json`. Its dialog says what to do first (sit where you record facing the
screen that flashes, stay still and quiet) and shows the camera being
measured, its microphone's level, a test beep (heard when the microphone's
peak passes -35 dBFS) and the display to flash; Beacon raises the Mac's
volume to at least 75% and unmutes it for the beeps, then puts it back. No
clap: the flash and beep are the clap, found to the millisecond. The beeps
play through speakers the room hears: the recorder lists the Mac's sound
outputs through CoreAudio (Bluetooth, wired headphones in the jack, a USB
microphone's own headphone jack and virtual devices don't count) and, when
the sound goes to headphones, the check switches the output to the Mac's
speakers for its beeps and back after. Run by the user (2026-10-14) with the
Elgato Cam Link 4K and the Blue Yeti: 244 ms (3 flashes within 140 ms), and a
take recorded with it lined up. The check is arithmetic on pixels and samples,
no AI. Drift (2026-10-14): a 10.5-minute take with the Cam Link and the Yeti
showed none to the user's eye and ear at its end; its `driftPpm` reads 0, but
that compares the Yeti's samples with timestamps macOS derives from the same
device, so only a look at a take's end can tell. The same take is black for 5 s
at 4:08: the Cam Link kept sending 30 fps, but each frame was black (16 KB a
second against 1.2 MB), so the card lost its picture (the camera's HDMI, or
Camera Hub, open at the time); the chips' amber camera now flags it.

**After the first in-app run (2026-10-13, the user).** Proxies are off by
default (Settings › General turns them on; the preview reads originals in
process). Corner Rounding's radius, Drop Shadow's offset and blur and Motion
Blur's intensity have sliders. An effect's on/off is a tick box in its
header, as its other options are, not Camtasia's green pill switch. Drop
Shadow's angle shows in degrees and its opacity as a percentage (stored as
radians and a fraction, as before). A linked clip's chain is drawn in its top-left
corner on a dark badge (it sat after a video's thumbnail, out of line with its
audio's). Hovering a Media Bin tile scrubs it (2026-10-14), as other editors
do: a line and the time under the pointer, and for video the frame there, from
30 frames across it fetched as it is hovered (under the pointer first) and
cached on disk with the bin's thumbnails.

**Device delays (decided 2026-10-13).** A camera through a capture card (the
user's Elgato) arrives late by the camera's and card's processing, often
50–150 ms, which no API reports and which differs per camera, so Beacon
measures it on the user's own setup rather than shipping a table: a sync check
in the recorder runs the flash-and-beep test above for a camera and microphone
pair (about 10 s; the speakers on, the camera seeing the screen's light),
saves the offset per pair, and writes it into each take's `recording.json`;
importing a take (step 3) moves the camera clip by it, so nothing is
re-encoded and it stays adjustable. Without a check, a manual offset per
device does the same. The check is run from Settings › Recording ("Check
Sync…", for the chosen camera and microphone, showing and saving the result)
and from the recorder window's menu. It replaces the user's `cuca` (a live
virtual microphone delaying the real one by a fixed 150 ms through VB-Cable so
Camtasia's takes line up): moving the camera earlier fixes lip sync and keeps
the voice in step with the screen, where delaying the microphone makes it late
against the screen; and nothing runs live while recording. When the capture card also carries the camera's own
audio (HDMI), matching that against the microphone's waveform gives the offset
from ordinary speech, with no test (the user's Cam Link 4K does offer one, as a
microphone named after it, seen 2026-10-14). Camtasia has neither: its only fix is moving the clip by hand.
A clap test is the fallback when the speakers can't be used; estimating sync from lip movement is for the AI features after Phase 6.
To check with the user's setup (Blue Yeti, Elgato): the offset, and a long
take's `driftPpm` (a USB microphone keeps its own clock).

**Gate:** record a video with screen, camera, mic and system audio, then edit
and export it in Beacon alone. **Passed 2026-10-15** (a 7:22 take, 6:49 after
Remove Silences, exported to 1080p H.264). The run turned up, all fixed:
screens recorded at 6K kept the encoder flat out (the 4K camera dropped 8% of
its frames, the Mac ran hot), so screens now record at 4K at most; the
recorder didn't see devices unplugged and plugged back (its run loop never
ran), and a take recorded without a chosen camera or microphone that sent
nothing; the Record dialog's lists didn't follow displays coming and going;
the title bar didn't drag the window; a trimmed clip's fx badge stayed at
the old end. macOS's Edge Light (a ring of light on the screen in dim rooms)
turns on for any app using the camera: Control Center › Video Effects.

### After the Phase 6 gate: projects you can move and share (decided 2026-10-15)
Today every asset is an absolute path, even a take in the project's own
`recordings/`, so a `.beproj` copied in Finder or to another Mac loses its
media until relinked (renaming from the title bar rewrites the paths).
1. **Paths inside the project are stored relative to it** (a migration for
   existing projects), so a copied or moved project keeps working.
2. **Standalone projects**, as Camtasia's "Create standalone project": a
   project setting, offered as a checkbox in New Project and in Save As.
   While it is on, every import is copied into the project's `media/` as it
   comes in, and turning it on (or Save As with it ticked) copies what is
   already outside. Off, imports are referenced where they are, as now.
   Proxies and transcripts stay in the cache and are rebuilt on another Mac.
3. **File › Save As…**: a copy under a new name, then opened; its recordings
   come with it, and outside media too when standalone.
4. **File › Show in Finder** for the project.
Agents get each as a command. Then Phase 6.5.
**Done 2026-10-15** (`phase-6.5`): schema 2 stores media inside the project
relative to it; standalone is `project.settings.set { standalone }` (it
copies, as clones on APFS, keeping file times so fingerprints match and
transcripts carry over); `project_saveAs` and `project_reveal` for agents.

### Phase 6.5 — A self-contained app (decided 2026-10-12)
One downloadable, signed `.app` that works on a Mac with nothing installed:
today Beacon runs `ffmpeg`, `ffprobe` and `whisper-cli` from the user's
PATH (decoding for preview and export, proxies, thumbnails, probing, the
audio mix, speed and loudness, muxing, transcription audio).
1. **Bundle a minimal FFmpeg** (and ffprobe) inside the app: only the
   decoders, encoders, formats and filters used (TSC2, H.264/HEVC/ProRes,
   AAC; VideoToolbox encoding; MP4/MOV/GIF/WebM; the audio filters in use),
   built **without GPL parts** (no x264: encoding is VideoToolbox), so LGPL,
   shipped as a separate executable. `runTool`/`spawn` and the engine's
   `Command::new` use the bundled path. `whisper-cli` bundled the same way;
   its model is not in the download (decided 2026-10-12): the first
   transcript opens a modal that says what it needs (`large-v3-turbo`, about
   550 MB, local and offline) and downloads it only when the user accepts,
   with progress; declined, everything but transcripts still works. Agents get
   the same as a command and a job. Apple's on-device transcriber (macOS 26) is
   worth a spike against it: no download at all, if accurate enough on
   technical words. Everything signed (hardened runtime) and notarized with
   the app.
2. **Decode in-process**: done for the preview on `perf` (2026-10-12):
   `beacon-decode` over FFmpeg's libraries, natively through VideoToolbox for
   H.264/HEVC, frames kept for steps back. Left for this phase: VideoToolbox for H.264/HEVC/ProRes and FFmpeg's TSC2 decoder
   linked into the engine (or a port; the `.trec` screen codec has no Apple
   decoder, so FFmpeg can't go entirely), instead of a process and a seek per
   source per jump, which is much of why jumps on the benchmark project take ~0.5 s.
   Export through AVAssetWriter for MP4/MOV; FFmpeg kept for GIF/WebM and
   the audio filters (not worth rewriting).
Export speed (measured 2026-10-15 on the gate project, M5 Pro): 20 s of a
6720×3780 screen and a 4K camera export in 13.7 s (about 1.5× real time; the
user finds Camtasia much quicker). Decoding (ffmpeg processes and CPU RGBA
conversion) is 55% of it, drawing and readback 18%, upload 10%; only the
H.264 encode is hardware. Camtasia links Metal, IOSurface, VideoToolbox and
AVFoundation, the usual pipeline with frames kept on the GPU throughout.
So export moves to the preview's in-process decoders (with a parity test
against today's frames), then zero copy both ways: VideoToolbox frames into
textures, and the composited texture straight to the encoder, no readback.
Performance research (2026-10-12, `docs/performance.md`): the user wants
fast playback and scrubbing, done in Rust and
Apple's frameworks. Its order: a benchmark first, then all-intra scrub
proxies, item 2's in-process decoders kept open (a small pool per source),
zero-copy VideoToolbox frames into wgpu, prefetch ahead with a small frame
cache, and audio start. When it starts is the user's call.
3. **Releases** (decided 2026-10-15): Apple silicon only, no Intel, Linux or
   `install.sh`. A `v0.x.y` tag builds `beacon-macos-arm64.dmg` and
   `checksums.txt` onto a GitHub release, as Hance does. The app carries
   `beacon-mcp`, so agents get the tools without the repo. The README's
   install steps end with a copyable prompt for an AI agent: download the DMG,
   copy the app to Applications, clear the quarantine flag (`xattr -dr
   com.apple.quarantine`, dropped once notarized), add the MCP server with
   `claude mcp add`, and open the app. Signing matters beyond Gatekeeper: an
   unsigned build is a new app to macOS each version, so screen, camera and
   microphone permissions would be asked again after every update.
**Progress (2026-10-15, `phase-6.5`, paused at the weekly usage limit):**
step 0 done; step 1 done (own LGPL FFmpeg 7.1.3 + whisper-cli 1.9.2 bundled,
model downloaded on consent, Apple transcriber spike in
`docs/transcription-spike.md`); step 2: export decodes natively and zero copy
into the GPU (20 s of the gate project: 13.9 s → 4.9 s, 1.44× → 4.1× real
time). Fast export finished 2026-10-15: the native encoder (`encode.rs`)
keeps three frames in flight, has a parity test against ffmpeg's output
(H.264, HEVC, ProRes, size, frame rate) and is the default
(`BEACON_ENCODE_FFMPEG=1` for the old path), and the audio is mixed while the
video renders: 20 s in 3.45 s (5.8× real time), now bound by decoding. Step 3
built 2026-10-15: `bun run --cwd packages/desktop package` makes the DMG (Electrobun's
stable build: a self-extracting wrapper that unpacks the app in place on first
launch), with beacon-mcp compiled into the app's engine folder; `build-hook.ts`
writes the Info.plist entries and signs both apps ad hoc (the packed app is
unpacked, signed and packed again, since Electrobun writes its version.json
after postBuild); `scripts/check-release.ts` checks a DMG as a bare Mac would
see it; `.github/workflows/release.yml` builds, checks and publishes on a tag
(and builds and checks on pull requests that change it); unsigned for now (see Signing
below). Released as v0.2.1 and v0.3.0 (in-app updates from 0.4.0). The gate
run passed 2026-10-19; the transcriber choice below moved to Phase 7 (2026-10-15).
**Transcriber choice (decided 2026-10-15):** Settings › General › Transcripts
picks the transcriber: Whisper on this Mac (default; the model download as
now), Apple's on-device transcriber (macOS 26 SpeechTranscriber: no download,
about 8× faster, weaker on technical words: `docs/transcription-spike.md`), or
Whisper through OpenAI's API with the user's own API key (stored in the macOS
Keychain, never in a project or settings file; the dialog says plainly that
the audio is uploaded to OpenAI). Word timings must be good enough for Remove
Silences in each (check Apple's and the API's against local Whisper's DTW
times on the fixtures; for the API, use a model that returns word
timestamps). Choosing Apple or the API never asks to download the model.
Agents get the same as a setting/command. The transcript cache key includes
the transcriber.
**Updates (the user, 2026-10-15, after installing v0.3.0):** in the app, not
only by reinstalling: Beacon › Check for Updates…, and a quiet check a little
after launch, through Electrobun's updater (`release.baseUrl` is the latest
GitHub release's download URL; each release carries
`stable-macos-arm64-update.json` and the signed packed app, checked by
`check-release.ts`); Update and Restart downloads, saves projects and swaps the
app in place, with no quarantine to clear. The README keeps an update prompt
for agents. No delta patches (they'd be made by downloading the previous
release). First visible from 0.4.0 to 0.4.1.
**Signing (decided 2026-10-15):** no Apple Developer ID yet. Releases are
ad-hoc signed and not notarized; the README's install prompt keeps the
`xattr -dr com.apple.quarantine` step and says macOS will ask again for
screen, camera and microphone permission after each update. Hardened runtime
and notarization are added once the user has a Developer ID.
**Gate:** the app, copied to a Mac without Homebrew or FFmpeg, opens a
`.cmproj` and a `.trec`, edits, plays, transcribes and exports MP4 and GIF.
**Passed 2026-10-19** (the user, by hand).

### Phases 7 and on (split 2026-10-15)
Phase 7 was one list of everything next ("Growth"); the user split it by
theme, each with a gate, as the earlier phases had. Each feature is a folder
in `packages/features` where it can be (§6: the checklist passes with no core
changes); each phase ends with a minor release.

### Phase 7 — Transcript tools
Making the transcript do the editing.
- **Transcriber choice** (carried over from Phase 6.5, where it is described:
  Whisper on this Mac, Apple's on-device transcriber, or OpenAI's API with the
  key in the Keychain; Settings, a command, the transcriber in the cache key,
  word timings checked against local Whisper). First, because which
  transcribers keep "um" decides how Remove Filler Words works.
- **Remove Silences, one click** (done; the user, 2026-10-14; the first AI feature;
  built the same day, before the Phase 6 gate, as below except the timeline
  marks): it was agents only (`transcript_removePauses`
  over MCP); the transcript itself is already made locally by whisper.cpp
  when speech is imported. A button and menu item (Edit › Remove Silences…)
  opens a small dialog: what it found (e.g. "42 silences, 3:12 shorter") and
  two settings (shortest silence to cut, pause to keep), the silences marked on
  the timeline while it is open, then Remove as one undo step through the same
  `transcript.removePauses` command. A silence can be screen action worth
  keeping (typing, clicking): Beacon's own takes log clicks, cursor movement
  and which screen frames changed, so silences with that activity are kept by
  default (a tick box), the cheap stand-in for an agent looking at frames.
  Waits for the transcript job if it is still running. Retakes and filler words
  stay with agents (MCP; retakes get their own review in Phase 9), where judgement is needed. As built: an **AI** panel
  in the left sidebar, not the Edit menu (the user's choice: it is the home for
  later AI features), nor Audio Effects (those are dragged onto one clip; this
  edits the whole timeline). Its tile opens a **review**, not a dialog (the
  user's choice, 2026-10-14: a dialog was one-shot and showed nothing on the
  timeline): the properties panel shows the settings and a summary, the
  timeline marks each silence red (cut) or grey (kept) live, a click on one
  flips it, and Apply cuts as one undo step (Cancel cuts nothing). The review
  is editor state (`session.features.transcript.silences`, through
  `silences.review`/`flip`/`close` and the `silences.apply` action), so an
  agent can prepare it for the user to look over; features got their own
  session state and session commands for it (`Feature.sessionCommands`). Not
  live after Apply (re-cutting under later edits would move them); the media is
  untouched, so a clip edge dragged back restores a pause. The
  `transcript.silences` query says what would be cut (the same ranges the
  command removes, to the frame); screen action is the recording's cursor
  moving over 24 points or clicking during the silence (typing alone isn't
  seen yet: screen frames changing would catch it); a missing transcript
  (an import whose app quit first) is started by the review. Checked on a
  3:37 recording: 35 silences, 11 kept for screen action, 1:10 shorter.
  It reads the timeline as edited, not the sources: each clip's speech
  through its window, placed where the clip now sits, so a silence that
  ends one clip and one that starts the next are one silence across the
  cut, judged by their total length. Opened again after editing, it finds
  the silences the edits made (the user asked, 2026-10-19).
- **Remove Filler Words** (the user, 2026-10-15, after trying v0.2.1's Remove
  Silences): "um", "uh" and the like, found in the transcript and cut, in the
  AI panel beside Remove Silences and reviewed the same way (each marked on the
  timeline, a click flips one, Apply cuts as one undo step; an agent can
  prepare it). The catch: Whisper tends to leave fillers out of its
  transcript, so first check, on the fixtures, whether priming it with a
  prompt full of fillers keeps them with good word times, and what Apple's
  transcriber and the API do (after the transcriber choice). Until then agents
  cut what the transcript has with `transcript_cut`.
- **Captions** (the user, 2026-10-14; next after Remove Silences, in the AI
  panel): phrase captions from the transcript's word timings (2-4 words, or a
  line at a time), on their own track as caption clips styled by one schema
  (font, size, box, position, highlight of the word being spoken), edited by
  editing the transcript's words; burned into the export, and an `.srt`
  beside it. The words are already timed, so most of the work is the
  caption clip and its style.
- **Border** (the user, 2026-10-15; small, not transcript work, but wanted
  in this phase): a visual effect for camera footage (any clip, in the
  Visual Effects panel like Round Corners and Drop Shadow) with two settings,
  thickness and colour, drawn just inside the clip's edge so it adds no size
  and follows Round Corners' rounded edge when both are on. A feature folder
  with one WGSL pass, so the inspector, undo, copy properties and agent
  commands come from its schema; preview/export parity as for every pass.
- **Start screen** (the user, 2026-10-15; not transcript work, but wanted in
  this phase): opened without a project, Beacon shows an empty window today.
  Instead, a start screen (a modal over the empty editor) with **New
  Project** (the New Project dialog, as File › New Project) and the **last
  four projects** from Open Recent, each with its name and when it was last
  opened, a click opening it; plus Open… for any other. Opening one, or
  creating one, closes it. Maybe later, a third choice: **Start Recording**
  (a new project, then the Record dialog), left out for now since the Record
  button (Phase 8) is one click away. A UI-harness flow covers it.
**Progress (2026-10-15, `phase-7`):** Border and the start screen are built.
Border moved from an effect to a property of video and images (2026-10-16,
the user: rectangles already have an outline, so the effect only ever went on
camera footage): Border and Color on the Visual tab, off at 0; `border` v2
converts Border effects. The title bar no longer says "Saved automatically";
⌘S still shows it, green, for a moment.
The transcriber choice is built: Settings › General › Transcripts and the
`transcriber` preference (`preference_list`/`preference_set` for agents; the
contract gained feature preferences, Keychain secrets and per-variant analyzer
caches). Apple's transcriber is `beacon-speech`, a Swift tool built with
Beacon's tools, so CI moved to macOS 26. Word timings were checked on the
fixtures (`docs/transcription-spike.md`): the API is close to local Whisper,
Apple's are looser, and Remove Silences is identical with all three.
The start screen shows each recent project's frame as it was last left.
**Captions** are built (`packages/features/src/captions`): `captions.create`
makes caption clips (up to 3 words by default, a new one at sentence ends and
pauses) on a Captions track from the timeline's transcript; each holds its
words in its own media time, so ripple cuts and trims keep them in step. One
style for all (`captions.style`: font, size, colours, box, position, margin,
width, capitals, the spoken word's highlight), set from the Caption tab;
`caption.setText` corrects a caption's words. Drawn by the feature, in canvas
pixels (not a visual clip: no transform or effects); burned into exports, and
the contract gained `exportFiles` so an `.srt` is written beside the video
(`captions.srt` for agents). The AI panel's Captions tile runs `captions.add`.
On the canvas (2026-10-16, the user, after Canva): a caption is selected with a
click, dragged to move every caption (snapping as clips do), narrowed or
widened by its side handles, and typed in place after a double-click; the
Caption tab has Align to page (top/middle/bottom, left/centre/right). Their
place is an anchor and an offset on each axis (`captions` v2), the box from
`captions.layout`; typed words keep their times (a word diff). Clicked before
the transcript exists, Captions starts it, shows its progress and makes them
when it's done; the app also starts missing transcripts when it shows a project.
Their style is kept once on the Captions track (prop groups can be `track`
groups now; `captions` v3), so a drag step is one change, not one per caption.
A caption can be placed on its own (`caption.place`: ⌥-drag, or ⌥⇧ for it and
those after it, e.g. clear of a face in a vertical short; Use shared puts it
back). Later, with the shorts work: "keep clear of the face", placing each
caption from face detection (Apple's Vision, on-device).
**Remove Filler Words, first check** (2026-10-15): priming local Whisper with a
filler-laden prompt is not reliable. Two prompts found different fillers (5
and 8 on four fixtures, vs 2 without), one with a 50 ms "um" squeezed against
the next word, and on near-silence Whisper wrote the prompt itself ("Uh, and
then, er, hmm, okay"); Apple's transcriber kept none. The fixtures may simply
have few fillers.
**Remove Filler Words, decided and built** (2026-10-16), on a 10½-minute take
full of real "um"s (Yeti microphone), three ways compared:
(a) the transcript's own fillers: local Whisper kept 21 ("Um", "uh", a
five-"uh" stutter; 16 places once runs are joined), Apple's transcriber 22
(19 places, none under 120 ms); about half the places differ between them.
(b) Whisper primed with a filler prompt: 50 fillers (32 places), but it
changed 17.5% of the *other* words (a line became "Only Um, I was like, I
don't know", most likely the prompt), squeezed 5 fillers under 120 ms, and on
the four fixtures added 1 filler to 2 while squeezing 2 of the 3 (no prompt
text written in, 0–4% of other words changed).
(c) the audio: of the 18 or so places only the prompted run found, 4 were
detected speech no word covered; the rest were inside the next word's times,
since a word after a pause starts where the sound does. Fillers were longer
and louder than other words (0.42 s vs 0.19 s median, −40 vs −44 dB) and
steadier, but singing and music on the take looked the same.
Chosen: (a), whatever the transcriber; the prompt was dropped. As built
(`transcript.fillers`, `transcript.removeFillers`, `fillers.review`/`flip`/
`close`, `fillers.apply`; the AI panel's tile): each run of fillers is cut
with the shorter of the pauses either side, so the pause left is the longer
one (cutting the pause after, as `transcript.cut` does, took up to 3 s that
can be screen action; a long pause stays for Remove Silences); an edge
touching a kept word goes to the nearest frame rather than outward. "Ah",
"oh", "mm-hmm" and "uh-huh" aren't fillers. One review is open at a time.
On the take: 15 fillers, 19.5 s cut; 10 of the 15 joins have silence either
side, 3 on one side, 2 quiet speech (−50 and −54 dB against −55);
`transcript.joins` flags 5 joins at 3 places, 4 within half a frame of a
word boundary (a cut can only fall on a frame) and 1 at a word Whisper
squeezed to 50 ms. Later: fillers a transcriber leaves out (about half here)
could come from a second, prompted Whisper pass used only to find them,
leaving the transcript alone.
**Release:** v0.4.0 was cut from `phase-7` on 2026-10-15, partway through;
the phase was merged into `main` (PR #15, after a review whose five findings
were fixed) and released as v0.5.0 on 2026-10-16, before two gate checks:
Remove Filler Words and captions with Apple's transcriber, and a rounded
border compared between preview and export (`docs/tested.md`).
**Asked after trying both reviews** (the user, 2026-10-16: "they both work
great"): going through silences or fillers one at a time, a click making
that one the only one marked, and applying them one by one to check each.
Built the same day, for v0.5.0, in both reviews: ‹ › step through them (or
⌥-click one on the timeline), outlining the one looked at and putting the
playhead a second before it; Skip moves on; Cut This One cuts only it, as
its own undo step (marked to keep or not), and the review stays open on the
next. Apply became Apply All. For agents: `silences.focus`/`fillers.focus`,
then `silences.apply`/`fillers.apply` with `one`; the review's flips and
place follow the cut (`reviews.shift`), and the queries answer `current`.
Later, maybe: dragging a silence's edges to change how much is cut.
**Gate:** on a real take, Remove Filler Words cuts the fillers cleanly and
captions export burned in with a matching `.srt`, with each transcriber; a
camera clip with a rounded border looks the same in preview and export; and
Beacon opened without a project offers New Project and its recent projects.
**Passed 2026-10-19** (the user, by hand, with Apple's transcriber too).

### Phase 8 — Faster editing
Getting to everything quicker, by hand or by agent.
- **Voice narration** (the user, 2026-10-16: as Camtasia has it; first in
  this phase): record the microphone while the timeline plays, talking over
  it. From the Record dialog (a Narration choice beside the screen and
  camera takes, which the Record button below opens too) or Tools ›
  Voice Narration: pick the microphone, choose whether the timeline's own
  audio is heard (off by default, so speakers don't bleed into the take;
  headphones make it safe), then Start. A countdown, the timeline plays
  from the playhead (or the in/out range) and the take records; Stop, or
  reaching the end of the range, ends it. The take lands on a new audio
  track at the time recording began, shifted by the microphone's measured
  latency (the recorder already logs it per take) so it lines up with what
  was playing, and is transcribed like any import, so Remove Silences,
  Remove Filler Words and Captions work on it straight away. A take is one
  undo step; cancelled, nothing is added. The recorder (Phase 6) already
  records a microphone alone with its timing: what is new is playing the
  timeline while it records, placing the take at the playhead, and the
  alignment. For agents, `recorder.start` with only a microphone and
  `narrate`. Plus a UI-harness flow (the recorder faked, as the Record
  dialog's flows do) and a check on a real take that a clap recorded over
  a click in the timeline lands within a frame of it.
- **Record button** (the user, 2026-10-15, after trying v0.2.1): a red-dot
  Record button at the top left of the window, as Camtasia has, opening the
  Record dialog; today only File › Record… (⌘R) does. Plus a UI-harness flow.
- **Keyboard shortcuts** (the user, 2026-10-14): Settings › Shortcuts lists
  every action with its shortcut (from the registry and
  `keymaps/default.json`), searchable, and rebinds one by pressing the new
  keys, warning on a clash; changes go in the user override file merged over
  the defaults (§7), and menus show them. Shares its list with the command
  palette below.
- **Command palette** (the user, 2026-10-12; Phase 7 or later): a key (⇧⌘P
  or ⌘K, to pick then) opens a search over every action, command and menu
  item by its name and description, showing its shortcut, and runs it through
  the same path as keys and menus (`host.run`). The registry already holds
  everything it lists (ids, descriptions, keymap), so it is mostly UI built
  from `ui/src/controls/` (a Modal with a filtered list); later AI features
  can add entries to it.
- **Favourites you choose** (the user, 2026-10-13): today the Favorites panel
  is a fixed list (`FAVORITES` in `ui/src/sidebar.tsx`: Text, Rectangle,
  Spotlight and four effects). Instead: a star on any annotation, visual
  or audio effect (on hover, and Add to Favorites in its menu) adds it;
  favourites are reordered by dragging and removed by un-starring; the
  current list is the default for new users. Stored app-wide with the other
  app settings, owned by core (`favorites.add`/`remove`/`move`, so agents
  and the command palette use them too; see "App settings as commands"
  above). Open: whether a configured item can be a favourite too (a drop
  shadow with your colour and blur, a text style), saved as a preset with
  its params, which is the larger and probably more useful half.
  Decided with the user (2026-10-16), Camtasia's way: a click on a tile in
  Annotations, Visual Effects or Audio Effects selects it (yellow outline)
  and shows a white star; clicking the star turns it gold and adds it;
  favourites always show the gold star, and clicking it un-stars. Dragging
  applies to media; a double-click applies to the selected clips (replacing
  click-to-apply). In the Favorites panel a tile dropped on another takes
  its place. Plain items first; presets with settings later.
- **App settings as commands, then dialogs an agent can open** (the user,
  2026-10-12; found driving the app over MCP to check Phase 5.5; built
  2026-10-17 as core's `settings`/`setSettings` with MCP `settings_get` /
  `settings_set`, and `uiOpen` / MCP `ui_open`, which the app's window
  registers for as it does for `ui_snapshot`). §7 says
  preferences are commands, but they aren't yet:
  1. **App settings through core.** Settings > General (export colour space,
     Make Proxies For, Build Proxies) lives only in the desktop process
     (`settings.json`, handed to core through `setJobMode`/`setAutomatic`),
     so agents can't read or change it. Core owns them, with `settings.get`
     and `settings.set` commands (MCP tools like any other); the desktop
     persists them and the Settings dialog runs the same command. Project
     settings (`project.settings.set`) and export (`export.start`) already
     work this way.
  2. **Opening the dialogs**, so an agent or test can see what a person sees
     (not for changing anything: item 1 does that). A session command
     (`ui.open` with `settings` and its tab, `export`, `newProject`; and
     closing them) that the desktop forwards as the `settingsSheet`,
     `exportSheet` and `newProjectSheet` messages the window already handles
     (the UI harness sends them today). Then
     `packages/desktop/__tests__/app.test.ts` can open each dialog over the
     native canvas and check it through `ui_snapshot`.
- **From the user's editing, 2026-10-17:**
  - **Snapping while resizing on the canvas** (built 2026-10-17). Dragging a corner or side
    handle doesn't snap today (only moving does, `snapMove` in
    `ui/src/canvas.tsx`): a clip enlarged to fill the screen should snap
    its edges to the canvas, to other clips' edges, and to the edges of a
    recording's picture (where it meets the black around it), drawing the
    same green guides; Ctrl turns it off, as for moving.
  - **The playhead's time readable** (done 2026-10-17): white and bolder, on
    the ruler's colour so the ruler's labels don't run into it, as
    Camtasia's.
  - **Telling clips apart** (built 2026-10-17 as a stripe along the clip's
    top, the user's choice of the options below; `edit.label`, the `label`
    prop group, the clip menu's Add Color Label): Camtasia's Add Color
    Label (Red, Purple, Blue, Green, Yellow, Orange, Default) marks a clip
    that differs from its neighbours of the same kind (formatting, place).
    Beacon colours clips by kind, so a label must not read as a kind.
    Options to choose from before building: a coloured stripe or tab along
    the clip's top edge (the kind's colour stays the body), a pattern over
    the body (stripes, dots, zigzag), or Camtasia's whole-clip colour. A
    clip property (`label`), so agents set and read it.
  - **AI features that need the internet** (built 2026-10-17: a preference
    option's `online`; the AI tools grey out only when media still needs a
    transcript from an online transcriber) say so: offline, they are greyed
    with why (today only the OpenAI transcriber needs it; Whisper on this
    Mac and Apple's work offline, and Remove Silences, Remove Filler Words
    and Captions follow the transcriber). The same for later cloud features
    (generated B-roll, Replicate's background removal).
**Progress (2026-10-17).** Favourites, Settings › Shortcuts and the
command palette are built, checked headless. The palette opens on ⌘K (the
user's choice) and lists what the panels have, to add or apply by name
(annotations, visual and audio effects, the AI tools; favourites first), not
every action (the user, 2026-10-17); every action with its keys is in
Settings › Shortcuts. One list names every action (`keymaps/actions.json`:
commands with their args, and the app's own, `app.export`…), its default
keys in `keymaps/default.json`; core merges the user's keys from
`keymap.json` in the config folder (`shortcuts`, `shortcutSet`,
`shortcutReset`, MCP `shortcuts_*`). Menu items show their keys: those with
⌘ or ⌃ as key equivalents, handed back to the window's keymap for commands
so text fields keep typing; others after the name, as "Delete  (⌫)", since a
plain key equivalent would take keys from text fields. Context menus don't
show keys yet.
**Progress (2026-10-16).** Voice narration and the Record button are built,
checked headless (`docs/tested.md`). Alignment is by the host clock, not by
the recorder's logged `latencyMs` (that is how late buffers *arrive*, not when
their sound happened): the audio output notes the host time its first sample
is heard (cpal's playback instant, the output latency included), the take
writes its own host start (`hostStart` in `recording.json`), and the
microphone's samples are stamped at capture, so the take's file is placed at
`heard.time - (heard.host - (hostStart + start))`. A pause, a seek or the end
of the range ends a narration; its sound off, silence still plays to the
device as the clock. There is no separate Narration choice (the user,
2026-10-16): ticking only the microphone in the Record dialog makes the take
a narration (Beacon stays open and plays the timeline); Tools › Voice
Narration… opens the dialog that way. With nothing after the playhead (an
empty timeline), it records there until Stop. Left: the clap-over-click
check on a real take.
**Gate:** an edit from record to export using only keys and the palette
(the palette for annotations, effects and the AI tools; keys for Record ⌘R,
Export ⌘E and the editing), with narration recorded over the timeline and
in step with it; an agent changes settings and opens each dialog.
**Passed 2026-10-19** by hand (the user, on web-hijack); the agent half
(`settings_set`, `ui_open`, `recorder_start` with `narrate`, `favorites_add`
over MCP with the app open) is left until the user has finished editing.

### Phase 8.5 — Everyday fixes (the user, 2026-10-19)
What the user hit while editing, ahead of Phase 9.
- **Export audio only** (the user, 2026-10-19): the Export dialog writes
  just the timeline's mix, for a podcast or a voiceover: `.wav` (PCM,
  sample-exact), `.m4a` (AAC, with the data rate already in the dialog)
  and `.mp3`, chosen as the video formats are, by the output's extension.
  No frames are rendered, so it is as fast as mixing the audio. The mix is
  the export's own (track mute, volume points, fades, audio effects and
  noise removal, the in/out range), and loudness normalization applies as
  it does to a video. Agents get it through `export_start` with an audio
  extension. **Built 2026-10-19**: the dialog's File format lists Export
  Audio Only (.wav / .m4a / .mp3) and hides the video options (and the
  data rate for .wav); MP3 needed LAME 3.100 (LGPL, static in libavcodec,
  its source attached to releases with FFmpeg's).
- **Remove background noise, with ffmpeg first** (the user, 2026-10-19):
  a "Noise Removal" audio effect, as Audacity's Noise Reduction works:
  select a stretch of the clip with only room noise on the timeline, the
  effect learns that noise there, and removes it from the whole clip, with
  a strength slider (and a "learn from" range it keeps, so it can be
  learned again). Built on Beacon's own FFmpeg (`afftdn`, which takes a
  noise sample; `arnndn` for comparison), free, offline and in the
  preview as well as the export. It is a trial: run on the user's own
  takes (the Yeti in this room, a camera's mic) against the original; if
  it is good enough it stays, if not the cleaning goes to Auphonic (see
  *Background audio cleaning* in the backlog), with this effect kept for
  the cases Auphonic doesn't cover. **Built 2026-10-19**: Audio Effects ›
  Noise Removal (or `edit.removeNoise`) learns from the in/out range when
  there is one, else from the clip's quietest half second (its waveform),
  else follows the noise as it goes; the fx tab has its Strength (dB). The
  effect contract gained `EffectDef.audio` (a filter chain, a `lead` it
  hears first and a `delay` it is padded and trimmed for), so the mix runs
  it for preview, playback and export alike. afftdn hands each block back
  two blocks late (25 ms) and drops the last two: compensated, so the
  cleaned sound is in step to the sample and whole. On `recording.trec`:
  the quietest half second -58.9 → -77.2 dB, speech unchanged.
- **Shift-drag on empty space moves what comes after** (the user,
  2026-10-19): today Shift-dragging the playhead line inserts space at the
  playhead (`timeline.insertSpace`), rightwards only. The same from any
  empty spot on a track: press Shift on a gap and drag, and everything
  after that point moves with the pointer, right to open space, left to
  close it (no further than the gap, so nothing overlaps), as one undoable
  edit. Locked tracks and an open group refuse it as they refuse the
  playhead's. The playhead's own Shift-drag goes both ways too (the user,
  2026-10-19: right to left did nothing): dragged left it removes the
  empty time before the playhead, as far as the nearest clip. Chosen (no
  answer yet, easy to flip): every unlocked track, ⌥ for only the track
  pressed on. **Built 2026-10-19**: `timeline.removeSpace` closes empty time
  (refused over media), and both it and `timeline.insertSpace` take an
  optional `track`. Shift on a track's gap now moves time instead of adding
  to the selection with a marquee; ⌘-drag still adds. Known, from the PR
  review (2026-10-19), older than this: a magnetic track packs its clips
  again at once, so space opened across tracks closes on it while linked
  clips on ordinary tracks move; decide whether space edits skip magnetic
  tracks or move their linked partners with them.
- **Drops carry their paths** (the user, 2026-10-19). The webview gives a
  file dropped from Finder its name, size and date but not its path, so
  `findDroppedFile` guesses: WebKit's URL when it sends one, the home
  folders, then Spotlight. A clip dragged off a camera card isn't found
  ("couldn't find P1078391.MP4 on disk"): cards aren't in Spotlight's
  index. Native apps (Camtasia) read the file URLs from the drag
  pasteboard and know the path; Electron hands it over with
  `webUtils.getPathForFile`. Electrobun has no drop hook, so the window's
  view registers for file URLs itself (through the engine's FFI, or
  upstream in Electrobun) and the paths go with the drop to the UI, for
  any drive and any depth. The guessing then goes. **Built 2026-10-19**,
  more simply than registering the view: macOS keeps a drag's file URLs on
  the drag pasteboard until the next drag, so on a drop the engine reads
  them there (`beacon_drag_files`) and the dropped files are matched to them
  by name, size and date; the home folders and Spotlight are no longer
  searched.
**Gate:** a project exported as `.wav`, `.m4a` and `.mp3` sounds as its
video export does; noise removal judged by the user on their own takes, and
Auphonic chosen or not; Shift-drag on a gap or the playhead opens and
closes space; a clip
dragged straight off a camera card imports.

### Phase 9 — Workspace and film look
Seeing more at once.
- **A window per project** (the user, 2026-10-12): several projects open at
  once, each in its own window (macOS's Merge All Windows then
  gives tabs). Core already holds several projects and shares one clipboard
  between them (copying clips across projects works); the desktop main
  process keeps one `current` project and view, so its state (project, live
  view, thumbnails, proxy progress, RPC) moves to a per-window record, and
  menus and keys go to the focused window. Playing in one window pauses the
  others. Mostly `packages/desktop`; the UI and core are unchanged.
  **Built 2026-10-20**: the main process keeps a record per window (its
  project, native canvas, Media Bin pictures, exports, messages and status
  line); a project opens in the focused window while it shows the start
  screen, else in a new one (cascaded), and one already open is brought
  forward; Save As and renaming keep their window; closing a window saves
  and releases its project (Window › Close Window, ⌘W); menus, keys and
  dialogs act on the focused window, agents' `ui_open` and `ui_snapshot` on
  the window showing their project; playing in one pauses the others; a take
  hides every window. Merge All Windows is macOS's own, not checked yet.
- **Project Settings apart from Settings, and a Settings window like
  System Settings** (the user, 2026-10-19). Project Settings (canvas size,
  frame rate, background, loudness, standalone) is the project's, with
  undo, so it leaves the app's Settings for a dialog of its own, opened as
  Camtasia does: Edit › Project Settings… (with a key) and the canvas's
  right-click (already there), plus New Project's form, which already
  reuses it. Agents keep their way in:
  `project_settings_set` changes it, and `ui_open` gains a `projectSettings`
  dialog in place of Settings' `project` tab, so `ui_snapshot` can show it.
  Settings becomes a fixed-size window with a sidebar (General, Recording,
  Transcripts, Shortcuts, later Appearance), each section scrolling inside
  it, so switching sections never changes its height; a search over every
  setting once there are enough to need it. Decided (the user, 2026-10-20):
  a fixed-size sheet in the editor's window, not a window of its own; ⌥⌘,
  for Project Settings. **Built 2026-10-20**: Project Settings is its own
  dialog (Edit › Project Settings…, ⌥⌘,, the canvas's right-click, `ui_open
  projectSettings`; Settings' `project` tab is gone and asking for it says
  so); Settings is 500 points tall with General, Recording, Transcripts (the
  transcriber and Best Take) and Shortcuts down a sidebar. No search yet.
- **Copying into a standalone project shows its progress** (the user,
  2026-10-19). Today an import into a standalone project (and turning
  standalone on) copies the media in before the clips appear, with nothing on
  screen meanwhile: instant as an APFS clone on the same disk, but a large
  file from another drive takes a while. Show it as proxies are shown: the
  copy is a job, its progress on the medium's Media Bin tile and in the status
  line ("Copying clip.mp4 into the project…"), and agents see it through
  `job_status`. The clips still appear only once the copy is complete, and a
  failed copy still leaves nothing behind. Save As standalone gets the same
  progress in place of its one status message.
- **Film look from hance** (the user, 2026-10-13; small, not hance's full
  grading): a "Film Look" feature folder, one WGSL pass and a few of hance's
  sliders (strength, grain, halation, fade, warmth, or whichever few hance
  treats as its core), so the inspector, undo, copy properties and agent
  commands come from the schema; hance's `.hlook` files import onto those
  sliders, with what doesn't map listed in an import report rather than
  dropped. The shader comes through `orva-kit` (§4.1) rather than a copy, so
  fixes reach both; preview/export parity as for every pass. Open: what a
  `.hlook` holds (values, a LUT, or both) decides whether the renderer
  needs LUTs. Answered: a `.hlook` is values only (and an optional input
  LUT by name), so no LUTs. Decided (the user, 2026-10-20): ported into
  Beacon rather than through `orva-kit`, which doesn't exist yet
  (`docs/shared-candidates.md`); about ten sliders; hance's 41 looks as a
  Look menu. **Built 2026-10-20**: a `film-look` feature: one pass of four
  steps (graded highlights, per-channel scatter across and down, then the
  grade, halation ring, grain and vignette in linear light as hance does
  them), eleven sliders (strength, exposure, warmth, fade, contrast,
  saturation, grain, grain size, halation, halation size, vignette); the
  inspector's Look menu and Import .hlook… (effects can now declare
  `presets` and an `importFile`), with what doesn't map listed under it;
  `filmLook.load` / `filmLook.read` / `filmLook.looks` for agents. Split tone and Tint added
  (the user, 2026-10-20): hance's split tone (shadow and highlight hues, a
  highlight strength; its pivot fixed at hance's 0.3) and tint, on hue
  sliders; 58.3 dB from hance's own render with just those on. On a frame
  with CineStill 800T it is 49.5 dB from hance's own render, and adds about 5 ms
  to a 1080p preview frame (the scatter takes at most 40 taps a side).
- **Remove Retakes** (the user, 2026-10-19; an AI feature, next to Remove
  Silences and Remove Filler Words): finds the same thing said more than
  once (a line restarted, a sentence said again after a stumble) and keeps
  the best take. Detection from the transcript: runs of words that repeat
  closely within a short span (aligned word by word, so "so the next step
  is… so the next step is to open" groups as two takes of one line),
  ending where the takes agree again. The best is the last complete one
  by default (people redo until it's right), scored too for fewer
  fillers, no cut-off ending and fluency; an LLM judging the takes is an
  option behind the AI setting, as the transcriber is. UI as the other
  reviews: its AI panel tile opens a review; each group is one mark on the
  timeline spanning its takes, the kept take green and the others red;
  ‹ › step through the groups (playhead on the group), clicking a take
  keeps that one instead, and the properties panel lists the group's
  takes as text with their lengths and a play button each; Apply All cuts
  the losing takes in one undo step, Cut This One one group at a time.
  Agents get `retakes.review`/`apply` (they already cut retakes by word
  ranges with `transcript_cut`). Decided (the user, 2026-10-20): the last
  complete take, scored; 3+ words within 30 s by default (the review's
  sliders); keeping an earlier take cuts only the later one's repeat, so
  what it goes on to say stays; and the OpenAI judge now, with the
  transcriber's key. **Built 2026-10-20**: `transcript.retakes` /
  `transcript.removeRetakes`, `retakes.review/keep/focus/apply/close`; a take
  restarts the one before when its first words repeat it and it says 70% of
  its words again in order. Best Take (Settings › Transcripts) is Beacon's own
  scoring or OpenAI (`gpt-5-mini`, the takes' words only): a `retakes`
  analysis per medium, run only when the review asks (a new `when: "asked"`
  in the contract, which also gave analyses the asset's other data and
  queries and actions the preferences), its picks matched to the timeline's
  groups by their words; until it answers, or if it can't, Beacon's picks
  show, with why. On the user's cached transcripts it finds 70 groups, the
  restarts and redone sentences.
- **Safe-area guides and layout checks** (the user, 2026-10-13): canvas
  overlays (drawn by the native preview like the snap guides, never
  exported), chosen per platform for the project's shape: 9:16 TikTok,
  Reels and Shorts; 16:9 YouTube. They show where the platform's own UI
  sits (caption band, profile picture, name and description, the
  like/comment column) and a headroom band and eye line for where a head
  should be. Platform layouts are data (a JSON file), since the apps move
  them. A query flags text, captions and callouts that overlap an unsafe
  zone anywhere on the timeline ("nothing under the TikTok buttons", one
  tool call for an agent); snapping to safe-area edges comes cheap. Face
  detection for the head guide is later, if wanted. Decided (the user,
  2026-10-20): the platforms' ads numbers (measured from their templates,
  `features/src/safe-areas/layouts.json` with their sources); for 16:9, the
  player's title bar and controls, the 90% title-safe frame and end screens
  over the last 20 s; View › Safe Areas and a picker by the canvas zoom,
  kept with the project. **Built 2026-10-20**: a `safe-areas` feature
  (`safeAreas.show`, `safeAreas.layouts`, `safeAreas.check`); the zones as
  bands and edges in the preview's marks, the headroom band and a dashed eye
  line; the top bar counts the captions and callouts under a zone and goes to
  the first; boxes snap to the zones' edges. The contract gained
  `Feature.sessionSaved` (editor state kept in the project's `editor.json`,
  never an undo step) and the session in queries. **YouTube's 16:9 layout
  removed 2026-11-27** (the user), with the title-safe frame and end-screen
  check only it had; 9:16 TikTok, Reels and Shorts stay.
**Gate:** two projects open side by side, the film look matches between
preview and export and a `.hlook` imports with a report of what didn't
map, and a 9:16 Short checks clean against its platform's safe areas.

### Phase 10 — Drops, backgrounds and filmstrips
- **First: drops that fail, and images with no file** (the user, 2026-10-20;
  first in the phase, at their ask): dragging from Finder's Recents bounces
  back with no message, whatever the file (⌘I always works: the Open dialog
  gives real paths); a screenshot already saved, dragged from Finder, bounced
  too; and dragging a macOS screenshot from its floating thumbnail
  onto the timeline does nothing (the drag offers a file promise, not a path,
  and drops are found by path), nor does ⌘V of an image copied elsewhere (⌘V
  pastes only Beacon's own clips). The window has the image's bytes either
  way: write them into the project's folder (a `media` folder, named by the
  screenshot or by date) and import them, at the drop point or the playhead.
  Found 2026-10-20: the thumbnail's drag is a file promise that also offers a
  `public.file-url` in `TemporaryItems/NSIRD_screencaptureui_*` and the PNG
  itself (`public.png`); the drop fails "couldn't find … among the dragged
  files" because that file's size or date isn't the webview's, and the folder
  is cleared once the drag ends, so it must be copied in, not used in place.
  Read the drag pasteboard (`beacon_drag_files`) of a Recents drag first: what
  it offers (file reference URLs, `/.file/id=`?) decides the fix.
  Later the same day the user found those bounced drops do arrive, only late:
  the clip appears on the timeline after a while. So the bounce is Finder's
  animation (the drop reported as not taken), and the time goes somewhere
  before the clip is placed: time each step (WebKit handing over the file,
  finding its path, reading it) and make the drop show at once (the import
  panel's placeholder, and the drop reported as taken).
- **Remove background** (the user, 2026-10-16): a camera or video clip's
  background removed, as Camtasia's Remove Color does for green screens
  but with no green screen. It is person segmentation (a matte per frame),
  not an LLM. Who makes the matte is the user's choice, as the transcriber
  is (Settings, a preference agents can read): Apple's Vision on this Mac
  (`VNGeneratePersonSegmentationRequest`: free, no download, fast; edges
  around hair are rougher), a local matting model (e.g. Robust Video
  Matting through Core ML, finer edges, a download like Whisper's model),
  or Replicate in the cloud with the user's own API key (BYOK, kept in the
  Keychain as the OpenAI key is; the video is uploaded, so the setting says
  so). The matte is a background job analyzer per asset (cached like
  proxies, so a take is segmented once), and a "Remove Background" effect
  on visual clips draws it in a pass: transparent (the clips below show
  through), blurred, a colour or an image, with a feather for the edge.
  Preview and export read the same matte. **Decided (the user,
  2026-10-20):** Vision only for now (a frame of `take.brec` came out clean
  at balanced and accurate quality: no hair to lose); a local model and
  Replicate wait until its edges disappoint. A new Remove Background is
  transparent; blur, a colour or an image are options in the effect.
- **LUT import** (the user, 2026-10-20): a LUT effect of its own, not part
  of Film Look (a LUT usually goes first, a look on top): a `.cube` file
  (what nearly every LUT is sold as) copied into the project so it travels
  with it, drawn by a 3D texture with an Intensity slider, preview equal to
  export. Effects can't yet load a table from a file into the renderer, so
  the feature contract grows for it. Mostly creative LUTs: the Cam Link's
  footage is Rec.709, not log.
- **An animation from end to end of a clip** (the user, 2026-10-20): a key
  (and the clip's menu) that adds an animation block spanning the whole
  selected clip, start to end, rather than from the playhead; or, simplest,
  double-clicking an animation stretches it to the clip's ends.
- **Right-click an effect to add it** (the user, 2026-10-20): the effect,
  annotation and audio tiles get a menu (Add to Selected Media, Add to
  Favorites), as double-click, dragging and ⌘K add them now; there never was
  one.
- **Instagram Reels' safe areas for ordinary posts** (the user, 2026-10-20):
  the Reels guide draws Meta's numbers for ads (14% top, 35% bottom, 6%
  sides), whose call-to-action makes the bottom band far deeper than a
  post's; guides measure ordinary Reels at about 13% top, 17% bottom, 8%
  left, 11% right, and disagree. Measure them from the user's own phone
  (screenshots of Reels with long captions; a 19.5:9 screen shows a 9:16
  Reel under its own bars), and offer Reels and Reels (ad) as two layouts.
  **Done 2026-10-20** from the user's Android (1080×2400; TikTok and Reels
  fill the height and crop the sides, about 4%): ordinary TikTok and Reels
  posts, their bottom bands 18% rather than 34-35%, widened to guides'
  iPhone measurements. The ad layouts were offered too, then removed at
  the user's ask (2026-10-21): Beacon is for ordinary posts. What looked
  like zones outside the canvas was the unlabelled grey headroom band: now
  blue with an edge, and a key beside the picker says what each colour is.
  Still to measure: the Reels tab's header, an iPhone, and YouTube Shorts
  (Google's numbers until then).
- **The recording panel follows you between desktops** (the user, 2026-10-20): the panel (camera, time, levels, Stop) stays on the desktop it
  opened on. The user switches with AeroSpace, which hides windows by moving
  them off-screen rather than using macOS's Spaces, so the panel joining all
  Spaces (`canJoinAllSpaces`) may not be enough: check what AeroSpace allows
  (a floating or sticky rule for the panel's window) as well.
  **Built, not working yet** (2026-10-21): the panel opens untitled, which
  AeroSpace ignores in a stand-in window, but the real panel is still left
  behind on a workspace switch. Set aside at the user's word; next step, if
  they raise it, is `aerospace debug-windows` during a recording.
- **Filmstrip thumbnails** (the user, 2026-10-12; **dropped** 2026-10-20: built,
  then removed at the user's ask, who didn't think it worked; not to be
  built again unless they ask): video and screen clips
  show frames along their length, not only the first. Measured on demo_1
  (626 s, one thumb a second, 48 px tall, keyframes only, one ffmpeg pass per
  stream into a JPEG sprite): from the proxies 1.1 s (screen) and 5.7 s
  (camera), ~3 s of CPU, about 4% of building the proxies; from the
  originals ~12 s of CPU (tscc2 can't skip to keyframes); decoding every
  frame would be 109 s. ~0.5-0.8 MB a stream on disk. A background job after
  the proxy, cached like waveforms; the timeline draws slices of the sprite
  (its clips layer is redrawn only on zoom, scroll and edits). Design for
  memory: one sprite is ~10 MB decoded, so load it in chunks (a minute each)
  for what is in view, or keep two densities (1 s, 10 s).
**Gate:** anything dragged in (Recents, a saved screenshot, a screenshot's
thumbnail) or pasted lands at once; a camera take's background removed by
each provider, with the same matte in preview and export.

### Phase 10.5 — Silence and filler-word fixes (the user, 2026-10-21)
Fixes to Remove Silences and Remove Filler Words (Phase 7), first in the
new order as Phase 10's drop fixes were. Started by running both on real
takes and fixing what turns up; the user adds issues as they spot them.
Each fix gets a test on real data that fails without it.
- **Found by running both on 29 of the user's takes** (2026-10-21; 44 takes
  in their Beacon projects and ai-slop, read in place, the ones with speech):
  - Remove Silences cut pictures put over or after the talk: an image after
    the last word went whole, one over a pause was cut down with it, as did
    another video, a group or a held frame where no audio clip played (time
    with no audio clip counted as silence). **Fixed:** time showing a picture
    that isn't the talk's own isn't silence; the recording's own screen and
    camera are cut with their silences as before. **Then (the user,
    2026-10-21):** on 3-shorts it found 3 silences where there were dozens:
    the camera was another file (the Lumix, synced to the mic's recording),
    so it counted as a picture put there. Narrowed: a picture where no
    audio plays, and an image, held frame or group wholly inside a pause,
    are kept; a video across the talk is cut with it (3-shorts: 58
    silences, 3:37 shorter).
  - **Apply and Cancel by keys** (the user, 2026-10-21): ↩ applies the open
    review (Silences, Filler Words, Retakes) and ⎋ cancels it, shown on the
    buttons ("Apply All (↩)"); ⎋ with no review open still deselects and
    clears the range. In Settings › Shortcuts as Apply Review and Cancel
    Review or Deselect. Escape is shown as "Esc" (the user didn't read "⎋").
  - **The timeline didn't scroll vertically** (the user, 2026-10-21): with
    more tracks than fit, the bottom ones were out of reach (the wheel only
    moved through time). Now up and down move through the tracks when they
    overflow, sideways through time.
  - **Fillers missing from the user's takes** (the user, 2026-10-21): on
    3-shorts Remove Filler Words finds none, as its transcript has none (0 in
    703 words of 11.50.02). Whisper primed with fillers (with `-mc 0` off, or
    the prompt is ignored) found none in its first 4 minutes either. Waiting
    on a time where the user hears one, to see whether it is in a pause or
    inside a word's time.
  - Remove Filler Words clipped 3–14 ms of the word next to a filler (8
    places in 3 takes: "uh," touching "padding?" lost its "p"): edges were
    rounded to the nearest or outward frame. **Fixed:** an edge goes to the
    frame on the filler's side when rounding out would reach a kept word.
  - Checked and fine: neither tool lost a word on any take, in either order.
  - Not a bug: the recent takes' transcripts have almost no fillers (0 in 75
    minutes of 3-shorts and ai-slop takes). The 9–29 stretches of sound per
    take that no word covers were each sent to Whisper alone: breaths and
    clicks ("Thank you.", its words for noise), not dropped "um"s.
  - Left for the user: Whisper writes sounds as words ("\*Sings\*" over 3.3 s,
    "\*laughs\*", "\*sniff\*"; 8 takes): kept as speech by both tools, shown
    by captions. A filler cut could take sound no word covers in the pause it
    takes; seen on no take, so not changed.
**Gate:** each issue fixed on the user's own takes, checked by hand.

### Phase 11 — Track shortcuts, AI B-roll and animations, and audio cleaning (the user, 2026-10-22; B-roll and cleaning were Phase 12)
Moved up from Phase 12 on 2026-10-22, with device frames moving to Phase 12.

#### Lock and mute a track by keys (the user, 2026-10-22)
Today a track is locked or muted only by its header's padlock and speaker.
- **Lock Track** and **Mute Track** actions, each a toggle: the tracks of the
  selected clips (else the track under the pointer's last click on a
  header); all of them locked (muted) if any isn't, else all unlocked
  (unmuted), one undo step each, named as the header's buttons name them.
- Default keys free in the keymap (chosen when built, checked against
  `shortcuts.list`), listed in the shortcuts settings to change, in the
  timeline menu and the command palette, and as MCP actions.
- Test: a UI flow (keys lock and unlock, mute and unmute the selected clip's
  track; a locked track's clips can't then be picked), and `tested.md`.
- **Done 2026-10-21:** `edit.lockTrack` ⌥⇧L, `edit.muteTrack` ⌥⇧M; the
  header clicked last is the session's `track` (`track.focus`), lit while
  nothing is selected; in Edit and the ⌄ track menu.

#### Linked clips move together while dragged (the user, 2026-10-22)
Dragging a linked clip (a recording's camera and audio), the clips linked to it
must follow the pointer in the same frame, not one after the other. Look first
at the timeline's move drag (`timeline.tsx`, the `clip.move` drag with its
coalesce key): whether the ghost/preview draws only the grabbed clip and the
linked ones jump when the command lands, or each clip is its own move. Test: a
UI flow sampling the clips' drawn positions mid-drag, every linked clip at the
same offset on every frame.
- **Done 2026-10-22:** the ghost drew only the dragged ids; the press selects
  the linked clips through the core, so a drag begun before that came back
  showed one clip and the others jumped on release. The ghost now adds the
  linked clips as `clip.move` does.

#### Status messages clear themselves (the user, 2026-10-22)
The top bar's grey line stayed until the next message. Now 5 s, a second more
per 12 characters past 60, at most 10 s; a newer message restarts the time.
"Can't move there" named an unnamed track `""`: now "Track N". **Done
2026-10-22.**

#### Remove Silences and Remove Retakes keep their last settings (the user, 2026-10-22)
As an animation's easing is kept. **Decided:** app-wide, and only the user's
slider changes count (an agent's review settings are its own). **Done
2026-10-22:** preferences can be a number in a `range` (no options); session
commands read preferences (`SessionContext.pref`); changing such a preference
restarts no analysis.

#### ⌘E exports the selected clips (the user, 2026-10-22)
**Decided:** only the selected clips, over their span, the rest left out (only
audio clips: an audio-only export; only the camera or screen: that alone);
⌘E is the selection, else the in/out range, else the whole project; framed as
on the canvas; an audio-only selection starts on the last audio format.
**Done 2026-10-22:** `ExportOptions.clips` (and `export_start`); the sheet
is built by `exportSheetFor` (ui), shared by the app and the UI harness.

#### The same Cancel and Apply in every panel (the user, 2026-10-22)
**Decided:** the same word everywhere: Cancel (⎋), Apply (↩), and Apply All
(⇧↩) where there is one (Remove Silences). **Done 2026-10-22:** features
declare their panels (`panels`), the `reviews.*` actions act on the open one;
Clean with Auphonic's settings live in the session (`auphonic.apply`), and its
summary is one line.

#### "open in another process" as a dialog (the user, 2026-10-22)
Today a status line ("… is open in another process (pid … on …)"). Decided:
no option to turn autosave off for it (two editors would still overwrite each
other). Instead a dialog naming who has it (the Beacon app, Beacon dev, an
agent's MCP server), with Open a Copy, Cancel, and for a process with no
window, ask it to let go (it closes the project; the agent's tools then join
the app, as `project_open` does). A lock left by a process that is gone is
cleared without asking (check it already is). Test: a UI flow with the lock
held by another LocalCore.
- **Decided (the user, 2026-10-22):** an app holder (it has a window) gets
  Show It, which brings its window forward; Open a Copy copies the project
  beside it as "Name copy.beproj" ("copy 2"…) with no save panel; an agent busy
  with a job refuses to let go, the dialog saying what is running.
- **Done 2026-10-22:** the lock records who holds it (`name`; the app as Beacon
  or Beacon dev by its channel) and, for an MCP server, its control socket
  (`mcp-<pid>.sock`, `letGo`). A native dialog (as Move to Trash): Show It or
  Ask It to Let Go, Open a Copy, Cancel. Let go, the agent's next tool call
  joins the app and says so. A dead process's lock was already taken over.
  Tested in `desktop/__tests__/windows.test.ts` against a real MCP server (the
  dialog is native, so not in the UI harness).

#### The user's notes after trying the leader key (2026-10-22)
The user likes the leader key. Asked for, in this order after the two above:
1. **Groups look like groups.** In the `:` popup, Color Label… didn't read as
   opening more keys: mark a group plainly (a chevron › and a different tone,
   or a count, "6 colours"), so it is clear more choices follow.
2. **Properties tabs by the leader.** Leader keys to move the properties
   panel's tab left and right, `: [` and `: ]` (decided 2026-10-22), and one
   to jump to the fx (Effects) tab.
3. **The command palette lists the Media Bin.** Every medium in the bin as a
   palette entry (by name, with its kind); choosing one adds it to the
   timeline at the playhead (decided 2026-10-22).
4. **Remove Silences: every silence red, the selected ones with a green
   border** (decided 2026-10-22): no grey; all found silences take the red
   fill, and selection is shown only by the green (accent) outline.

**Decided (the user, 2026-10-22, before building):** a group shows its name in
the accent tone with a › at the right, no count; `: E` jumps to the fx tab, or
on a clip with no effects opens the Visual Effects panel; `: [` / `: ]` wrap
around; the palette lists media only once something is typed, under a "Media
Bin" group. `: E` was dropped in Phase 11.5 (the user, 2026-10-27): the palette
finds effects; Show Effects stays in the palette, with no key.
**Done 2026-10-22**, all four, each its own commit (`inspector.step`,
`inspector.effects`; palette media show their kind's icon until the bin has
made their picture).

#### A leader key (the user, 2026-10-22; a trial in its own commit)
`:` (as in vi) then a key, with a popup of what can follow: : P palette, : A / : V
Delete Audio / Video, : U Unlink, : L / : M Lock / Mute Track, : S / : F Remove
Silences / Filler Words, : C + colour letter a label. Existing keys kept. Shortcuts can be
sequences everywhere (Keys.then). **Done 2026-10-22**; the user decides after
using it whether it stays. Unanswered: whether Copy Properties should carry
volume points.

#### Remove Silences cuts only what is picked (the user, 2026-10-22)
No cut/keep marking: the silences found are shown, the user selects them
(click, ⇧-click) and cuts them (Cut Selected, ↩, ⌫), or Cut All. Refused while
two clips with speech play at once. **Done 2026-10-22.**

#### A shorter clip menu (the user, 2026-10-21)
Gone through item by item with the user: Add Color Label first; Cut, Copy,
Delete, Unlink, Copy/Paste Properties kept; Ripple Cut, Ripple Delete, Add
Animation Across Clip and Group/Stitch under More; Hide Properties, Select in
Media Bin, Add Clip Speed and Split at Playhead removed. Clip Speed became a
Visual Effects tile. **Done 2026-10-21.** Later (Phase 12): order menus by
what the user actually uses, counted locally.

#### Film Look: a look previewed on hover (the user, 2026-10-21; Phase 11 since 2026-10-22)
Moving over the Look menu's looks shows each on the canvas at the playhead,
back as it was when the pointer leaves or the menu closes; nothing is
applied, saved or put in the undo history until a look is clicked (then one
undo step, as now). The note of what a chosen look can't reproduce ("Not in
Film Look, from…") is gone (done 2026-10-22, the user's ask); an imported
`.hlook`'s still shows.

**Spike (2026-10-22, read through the code, nothing built):**
- **The menu has to be Beacon's own.** The Look menu is a `<select>`
  (`properties.tsx`, `data-effect-preset`), whose list WebKit draws natively:
  no hover reaches the page. It becomes a button opening a list of Beacon's
  own (in `controls/`, reusable: any effect with `presets`, so LUTs or
  other preset effects get hover previews too), keyboard-driven as a menu is
  (↑↓ move and preview, ↩ applies, Esc closes and restores), checked against
  the Look menu's 41 looks plus Custom.
- **A preview that isn't an edit.** The canvas renders `LiveView`'s
  `project()`, today `p.store.doc` (`core/src/local.ts` `attachView`). A
  preview is an overlay there: core keeps `p.preview = { clip, effect,
  params }`, `project()` returns the document with those params laid over that
  one effect (a structural copy of the path, the rest shared), and
  `view.refresh()` redraws. The store, history, autosave, agents and the
  timeline never see it; closing the menu clears it and redraws. An RPC
  `effect.preview` / `effect.previewEnd` (session-like, not a command), also
  for agents as a tool if useful. Export reads the store, so it can't leak.
- **Speed:** a redraw at the same frame is the slider path ("an edit redrawn
  at the settled frame keeps the originals", `playback.ts` `show`), which
  already feels live when dragging Film Look's sliders; Film Look's passes
  are GPU work on one frame. A hover is throttled to the newest look (a frame
  in flight is replaced, not queued), so sweeping down the list stays smooth.
  To measure when built: hover-to-frame time on 4K originals (`BEACON_PROFILE`).
- **Edge cases:** the preview ends if the clip or effect is removed, the
  playhead moves (the preview follows it: it is an overlay on whatever frame
  is shown), playback starts (ends the preview), or an edit arrives
  (the overlay is laid on the new document). Several clips selected: the
  effect's own clip only, as the menu edits one effect.
- **Tests:** a UI flow (hovering looks changes the canvas's pixels, leaving
  restores them exactly, no undo step or save; a click applies in one step;
  ↑↓/↩/Esc), and a core test that the overlay never reaches the document or
  an export.
- **Done 2026-10-21:** as the spike says: `ListSelect` in `controls/`,
  `LocalCore.previewEffect` (an overlay through `withEffectParams`, the view
  only), the `previewEffect` RPC coalesced like a drag. Not an MCP tool (agents
  see edits, not hovers). Hover to frame about 7 ms on a 4K original.

#### AI B-roll and animations
Generated footage or animation over a stretch of the talk, made from what is
said there, through the user's own API keys, reviewed in the AI panel before
it is placed (as Remove Silences is: agents prepare, the user applies).
**Draft spec (2026-10-21), from the user's flow; the open decisions below
come first.**

**The flow.**
1. **How long:** drag the in/out range on the ruler over the words it should
   cover (the range Beacon already has). The range's length is the footage's
   length; a range longer than one shot (models make 4-10 s) becomes several
   shots, cut on the transcript's sentence ends.
2. **Open it:** the AI panel's B-roll tile (or the range's right-click menu,
   or an agent) opens a review in the right sidebar: the range and the words
   said in it, a **Guide** box (optional: "show a city at night", "keep it
   abstract"), a **Kind** (Footage, or Animation), **Research the topic**
   (on or off), and **Where** (Full canvas, or Draw on canvas).
3. **Where (optional):** Draw on canvas drags a rectangle over the canvas
   with handles, snapping to the canvas's halves and thirds and to the safe
   areas (a vertical Short: the face in the bottom half, B-roll in the top).
   The footage is made at that shape (the nearest aspect the model offers,
   then cropped to fill) and placed there.
4. **Plan:** an LLM reads the range's words (and a little before and after,
   for context), researches the topic on the web when asked (names, products,
   places in what is said, so the shots show the right thing), and writes a
   shot list: each shot's span on the timeline, its prompt and why. Shown as
   marks over the range on the timeline, each prompt editable, with the
   cost estimate (model × seconds) before anything is generated.
5. **Generate:** a job per shot (progress in the top bar, as Remove
   Background's), each a candidate with its prompt, model and cost; re-roll
   one shot, or edit its prompt and make it again.
6. **Apply:** one undo step places the picked candidates on a B-roll track
   above the talk, over their spans, fitted to the region; the talk's audio
   kept (footage is generated silent). The files are copied into the project's
   `media` folder, each asset remembering its prompt, model and cost.

**Kinds.**
- **Footage** (first): text-to-video with audio off, through Replicate
  (below): a 20 s range is about $3 a try with Veo 3.1 Fast. Good for generic shots; weak on real UIs, logos and
  text, which is where research and the Guide help least.
- **Animation** (second): motion graphics made from the words (a title, a
  number, a list, a diagram) with HyperFrames (the user's pick, to be
  looked at), drawn locally rather than generated: sharp text, no per-second
  cost, editable afterwards. Later: the user's own skills as presets.

**Agents.** MCP tools follow the same path: `broll.plan` (the range, guide,
kind, research, region) prepares the review, `broll.generate` runs it,
`broll.apply` only when the user asks.

**Decided (the user, 2026-10-21).**
- **Footage through Replicate**, the user's own API token (kept in the
  Keychain as the OpenAI key is; Settings says the prompts and region shape
  are sent to Replicate and it charges the user's account). Default model
  Veo 3.1 Fast, with Seedance 2.0 and Kling v3 Pro to choose from in
  Settings. Prices seen in Aug-Sep 2026 comparisons, to check on
  replicate.com/pricing before relying on them: Veo 3.1 Fast about $0.15/s,
  Seedance 2.0 about $0.18/s (720p), Kling v3 Pro about $0.22/s, Veo 3.1
  $0.40/s. Remove Background's Replicate option (Phase 10) would share the
  token.
- **Planning and research by OpenAI**, with the key Beacon already keeps
  (its web search for research); the range's words and the Guide are sent,
  not the audio.
- **First slice: footage with the drawn region**; animation (HyperFrames)
  after it.
- **One candidate per shot**, re-rolled on request.
- **Spending limit:** not a worry this phase (the user, 2026-10-22). The
  cost estimate is shown before anything runs; a limit per generation the
  user can set in Settings (off by default) is enough.

**Decided (the user, 2026-10-23).**
- **Settings › AI**, a new tab: the Replicate token, the B-roll model,
  its resolution and the limit per generation, and the OpenAI key (the same
  Keychain item Transcripts' OpenAI options use: the Transcripts tab only
  shows it once an OpenAI option is picked).
- **Planning and research by `gpt-6.1-sol`** (OpenAI's Responses API, its
  `web_search` tool when Research is on).
- **Candidates previewed on the canvas, in place:** with the review open, the
  playhead over a shot shows its candidate in its region as it would look
  applied; nothing is in the document until Apply.
- **Paid footage is kept:** each candidate is saved in the project's
  `media/B-roll` folder as it arrives, with its prompt, model and cost;
  Apply places only the picked ones.
- **Medium reasoning effort for every OpenAI model Beacon calls** (the user,
  2026-10-23): the B-roll planner and Remove Retakes' judge.
- Known from the model (2026-10-23): Veo 3.1 Fast makes 16:9 or 9:16, 4, 6
  or 8 s; a drawn region is made at the nearer shape and cropped to fill, a
  shot at the next length up and trimmed to its span.

**Decided (the user, 2026-10-23, later).**
- **More models:** FLUX 3 (Black Forest Labs) and Seedance 2.5 join Veo
  3.1 Fast, Seedance 2.0 and Kling 3.0 Pro in Settings › AI.
- **The default is settled by a side-by-side run** on the user's footage:
  one shot made with every model, each previewed in place, then the user
  picks; Veo 3.1 Fast stays the default until then.
- **Every API key in Settings › AI** (OpenAI, Replicate, Auphonic), each
  with what it is for and who charges; Transcripts and Audio say where to
  set the key their choice needs.

**Decided (the user, 2026-10-24): B-roll is a clip, not a review.** The AI
panel's B-roll tile adds a **B-roll placeholder clip** at the playhead (over
the range when one is set) on a B-roll track above the talk; it is dragged
and trimmed on the timeline for its span and moved and resized on the canvas
with the usual handles for its region (the range and Draw on Canvas go). Its
properties tab holds its prompt (typed, or written by Plan from the words
under it: no OpenAI key needed to type one), guide and research, the cost,
Generate, Make Again and Try N Models; the footage made goes into the clip
in place, one undo step, its region kept, every take kept on the clip (and
in the Media Bin) to pick again. A placeholder without footage is a box in
the editor and nothing in an export. Plan on a placeholder longer than the
model makes splits it into shots. The review panel and its preview go.

**Decided (the user, 2026-10-24, after trying it).**
- **Styles** replace the Guide box: a Style menu on the clip (None; Film looks:
  Documentary, Vintage film, Black and white, Timelapse; Product and tech: Tech
  abstract, Studio product shot, Macro close-up) and the user's own, app-wide in
  **Settings › AI › B-roll Styles**: typed (a name and its wording) or imported
  from a text file (a `.md` skill or `.txt`), edited and deleted there.
- **Prompt from: Auto or Transcript**, per clip, Auto by default: Auto writes
  the prompt from the words under the clip in its style (as soon as the clip is
  added); Transcript uses the words as said, with the style.
  **Changed (the user, 2026-10-24): Auto or Manual.** Auto's prompt is read
  only, written once (Write Again writes it anew); Manual is a box to type in,
  starting from the words said under the clip, with the style's wording added.
  Each keeps its own prompt, so switching back and forth rewrites nothing. The
  planner's "why" line isn't shown. B-roll data v4 turns Transcript into Manual.
- **The planner is Apple's on-device model by default** (macOS 26's Foundation
  Models: free, offline, no key), OpenAI (`gpt-6.1-sol`, with web research) the
  other choice in Settings › AI. Research shows only with OpenAI.

**Progress (2026-10-23, `feat/ai-broll`).** Footage with a drawn region is
built: the `broll` feature (review, `broll.plan`, `broll.generate`,
`broll.apply`, `broll.estimate`), Settings › AI, the AI panel's B-roll tile,
the shots on the timeline, the region drawn on the canvas, and the footage
previewed in place (the contract's `sessionPreview`; a task's `failed` steps
clear what it marked busy). Checked headless against stand-ins
(`docs/tested.md`); the preview in place and the gate are for the user's
hand, with their keys. Later the same day: FLUX 3 and Seedance 2.5 added,
`broll.compare` (one shot with every model, each take kept and picked in
place) for the side-by-side run, and every API key in Settings › AI (the
Audio tab, which held only Auphonic's key, is gone). 2026-10-24: rebuilt as
a clip (the decision above): `broll.add`, `broll.plan`, `broll.generate`,
`broll.compare`, the `broll.use` command and the clip's B-roll tab; the
review, its timeline marks, the drawn region and the canvas preview are gone.
Later: an empty prompt shows the words said under the clip and, left empty,
Generate uses them (the user, 2026-10-24), so a first try needs no OpenAI key.
Animation (HyperFrames) next.

**Motion graphics: Beacon's own, learning from HyperFrames (the user,
2026-10-26; branch `phase-11-motion-graphics`).** HyperFrames (HeyGen, Apache
2.0) renders HTML in headless Chrome; Beacon doesn't embed it (no Chrome, no
render step, nothing opaque). It borrows the ideas: a catalog of blocks with
fields to fill, text animated word by word with a stagger, wipes and
draw-ons, counters, good easing curves, and later brand tokens (their
`frame.md`). Drawn live by the wgpu renderer, so a graphic scrubs, exports
as previewed and stays sharp. This is a deliberate exception to "no library
of preset animations" (§1): blocks are presets that expand into ordinary
clips.
- **A block is a group (the user, 2026-10-26).** Adding one places a plain
  group of callouts with animation blocks, one undo step; afterwards it is
  edited as any group (no fields to re-fill).
- **First blocks (the user, 2026-10-26):** Title, Lower third, Number, List.
- **The planner picks and fills (the user, 2026-10-26):** as B-roll's Auto,
  it reads the words under the range (or around the playhead) and picks the
  block and its fields (Apple's on-device model by default, OpenAI the other
  choice); fields can be typed instead.
- **What is already there:** callouts (text, rectangle, sketch draw-on),
  animation blocks on transform (position, scale, rotation, opacity) and crop
  (a wipe is an animated crop), groups.
- **What is new:** (1) easings beyond linear and ease in/out: ease out, ease
  in, and an overshoot (back out), in the schema, the easing menu and MCP;
  (2) a counter: a text callout whose number counts from one value to another
  over a span; (3) word-by-word text: a block lays its text out with
  `textLayout` and places one callout per word, each with its own delay
  (no renderer change); (4) the `motion` feature: the catalog, `motion.blocks`,
  `motion.add` (block, fields, at, length), `motion.plan` (words → block and
  fields), and an AI panel tile.
- **Order:** easings, counter, the catalog with Title, then Lower third,
  Number, List, then the planner and the tile; a UI flow and `tested.md`
  for each.
- **Changed (the user, 2026-10-26, after trying the form): it works as B-roll
  does.** The tile adds a **motion graphics placeholder clip** at the playhead
  (over the range when set) on a track above the talk: trimmed on the timeline
  for when, its box moved and resized on the canvas for where. Its tab holds a
  **prompt**, Auto (written from the words under it) or Manual (typed), as
  B-roll's; **Make** has the AI **compose** it in the box from text, shapes and
  animation blocks, with the catalog's blocks (Title, Lower third, Number,
  List) as its vocabulary, so it can mix them. **The clip keeps its prompt**
  (replacing "a block is a plain group"): Make Again, earlier takes to pick
  from, and it opens like a group to edit a word. The form under the tiles
  goes.
- **Progress (2026-10-26):** easings (`4409d19`, checked by hand), the counter
  (`919c0fb`); then, as B-roll: the `motion` clip type (a group with a prompt),
  `motion.add`, `motion.write` (Auto's prompt), `motion.make` (composed),
  `motion.use` (a take built in the box), `motion.kinds`; the kinds Title,
  Lower third, Number, List and Text, each in a part of the box (full, thirds,
  halves). **Apple's on-device model picks one piece** over the whole clip and
  box (asked to compose several, it mixed kinds that didn't fit and timed them
  to single words); **OpenAI mixes up to three**, timed to the words. Planner:
  Settings › AI's B-roll planner. Not yet: a real OpenAI run (paid, the user's
  go-ahead), art for the tile (it borrows Text's).

**Motion graphics: Looks, backgrounds and icons (the user, 2026-10-26).**
What made HyperFrames' graphics look good is design held to throughout (type,
palette, shadow, motion), not more kinds; Beacon had the effects (any installed
font, drop shadow with colour, motion blur) but the pieces used none of them.
- **Looks**, like B-roll's Styles: a heading and a body font, the text, accent
  and card colours, a shadow (colour, blur, offset) or none, and motion (how
  pieces come in: rise, slide, scale or wipe; easing; speed; motion blur).
  Built in: Clean, Bold, Editorial, Tech, Minimal; the user's own later in
  Settings › AI. **Per project, with a per-clip override** (the user's go,
  2026-10-26): the project's Look is used by every motion graphic that hasn't
  its own. Changing it rebuilds them. The user picks it, not the AI (Apple's
  model can't design): the composer lays pieces out in it.
- **Backgrounds** behind a graphic, per clip: None, Dim (the talk darkened in
  the box), Card (a rounded card in the Look's card colour). A blurred talk
  needs a backdrop blur the renderer doesn't have: later, as are gradients.
- **Icons from icons.computer** (the user, 2026-10-26): app icons (3,062, PNG),
  searched through Firecrawl's Alexandria (`icons-computer/icons/search`, 5
  credits a search: needs a Firecrawl key, removed 2026-12-12). A piece can
  carry an app's icon (beside a lower third's name, a list item, a title); the
  PNG is kept in the project's media. Its rights notice: icons belong to their
  owners, no licence granted; Beacon says so where an icon is picked.
- Order: Looks (built in, project + clip) → backgrounds → icons → the user's
  own Looks in Settings → letter-by-letter, blur-in, gradients.
- **Built (2026-10-26):** Looks and backgrounds. A project has no place for a
  feature's own settings (only feature versions), so "per project" is: each
  clip has its Look, a new one takes the Look last picked (the app-wide
  `motionLook` preference, as easing), and **Use for All** gives every motion
  graphic in the project one Look in one undo step. `motion.style`,
  `motion.looks`; motion data v2.

**Motion graphics in HTML: a spike (the user, 2026-10-26, after trying Looks).**
The user found the primitives short of HyperFrames (no solid background with
opacity, text not following the speech, a plainer look) and asked whether CSS
is more versatile; it is, so a composition becomes HTML, rendered by the WebKit
Beacon already has (no Chrome). **Spike result (2026-10-26, scratchpad, not in
the repo):** a Swift tool loads the HTML in an offscreen WKWebView
(`drawsBackground` off, a borderless window off screen), pauses every
animation (`document.getAnimations()`), seeks it to each frame's time
(`callAsyncJavaScript`, awaiting `document.fonts.ready`) and takes a snapshot
at 1× (`snapshotWidth` in points, divided by the backing scale): **alpha
kept**, 1920×1080 at 30 fps **90 frames in 2.7 s**; Beacon's FFmpeg makes
ProRes 4444 with alpha (`prores_videotoolbox -profile:v 4444 -pix_fmt bgra`,
0.26 s, `yuva444p12le`), and Beacon draws it over the take with its
transparency: a gradient card, clip-path wipe and blur-in words all render.
Not possible pre-rendered: `backdrop-filter` (the talk isn't behind the page).
**Built (2026-10-26):** `beacon-html` (packages/engine/speech, built and
bundled like beacon-writer) and `renderHtml` in @beacon/media; the motion clip
plays its drawing as B-roll plays its footage (data v3: takes keep their HTML
and drawing; `motionBox` until drawn; a Look, `backdrop` in any colour and
opacity, `timing`); `motion.make` (OpenAI writes the composition to a contract:
the Look's CSS variables, `.w` words timed `data-t`, `.in`, `.count`; Apple's
model picks a kind for a template), `motion.render` (drawn again, no AI),
`motion.style`, `motion.use`. The page has a Content Security Policy: no
network, no scripts but Beacon's runtime.
**Compared with HyperFrames (2026-10-26):** one design (a gradient card, a
kicker timed to the speech, "Lead enrichment" popping in, a line drawing on),
written for each, both rendered transparent and laid over the same take: the
frames match; HyperFrames (Chrome, 4 workers) 10.9 s, beacon-html 4.9 s for
4.6 s at 1080p30. Only difference: WebKit's Avenir Next at 800 is the heavier
cut. So the gap the user saw was the author (Apple's template), not the
renderer. Next: OpenAI writing with HyperFrames' design guidance and blocks as
examples, GSAP allowed (vendored, pinned) so its blocks port, and an Exit
choice (Fade, the default 0.35 s fade today; Cut; Slide Out).
**Two more comparisons (2026-10-26).** (1) A dynamic talking-head edit of the
same line: HyperFrames (written by Claude with its guide, GSAP, the footage in
the composition) punched in, flashed to a full-screen card with the speaker in
a round picture-in-picture, slammed type beside the face; Beacon (OpenAI via
`motion.make`, overlay only) got the structure but covered the speaker (it
can't move the footage), put a card over the face, had layout bugs (empty
card before its words, a lost space) and used the Look's yellow over the
orange asked for. (2) A pure motion graphic (cream, drifting iridescent light,
words grey to black): HyperFrames close to the user's reference; Beacon flat
cream, no light, wrapped, wiped in, 114 s. OpenAI's HTML shows why: the
contract's "the Look's colours only" (Minimal's white accent made its light
invisible) and fixed `.w` entrances. **The renderer is equal; the contract and
the author are the gap.** Not yet a fair OpenAI-vs-Claude test.
**Next, in order (the user, 2026-10-26):** (1) loosen the contract: the Look
is the default, the prompt wins (colours, fonts, gradients, blurred light);
free CSS, GSAP vendored and pinned; `.w`/`.in`/`.count` optional helpers;
cards sized to content, spaces kept between word spans; (2) give the author
HyperFrames' guidance (motion, captions, design systems) and a few blocks as
examples; (3) then compare OpenAI and Claude (Anthropic's API, a key the user
has) on the same briefs, keep OpenAI, add Claude if it wins; (4) the footage
under a graphic (punch-in, picture-in-picture, split), face awareness (Vision),
AI backgrounds (an OpenAI image or a B-roll loop), Exit (Fade, Cut).
- **(1) built (2026-10-26):** the Look is the default design and the brief
  overrides it; any CSS and inline SVG; the composition's own scripts run
  (still no network: the page's policy, and beacon-html cancels any
  navigation but the page itself); GSAP 3.15.0 core vendored unmodified
  (`motion/vendor/gsap.min.js`, inlined only into pages that use `gsap`;
  Standard "No Charge" licence, see THIRD_PARTY_NOTICES), its global timeline
  held at 0 and seeked, `window.__timelines` (HyperFrames' convention) and
  `window.__frame(t)` seeked too; `.w`/`.in`/`.count` optional helpers; words
  written back to back get a space, flex and grid rows a gap; an `.in` with
  no `data-t` comes in with its first word (no empty card); cards sized to
  content in the guidance.
- **HyperFrames' examples replicated** (the user, 2026-10-26: "create fresh
  Beacon projects and see if you can replicate these", prompting/examples,
  "With registry blocks and source material"). Four of its eight are one
  graphic each (stat count-up, tweet card, map route, logo sting); each made
  in a fresh project, one motion clip over the canvas, by `motion.make`
  (OpenAI), frame sheets beside HyperFrames' renders. Baseline (the looser
  contract alone): three close, the map wrong (made-up continents, the arc
  the long way round). New primitives, each inlined only into a page that
  uses it: **BeaconMap** (Natural Earth countries, projected, centred
  anywhere, arcs), **three.js** 0.186.1 (WebGL draws and seeks in
  beacon-html, checked), Math.random/timers ruled out for seeded,
  t-driven particles; the author's **craft** guidance (HyperFrames' motion
  rules: density, depth, eases by role, overlap, one spectacle beat) and a
  **catalog** of HyperFrames' 406 blocks and components (Apache 2.0): a
  brief naming one gets its code as the base, else OpenAI picks up to three
  from the index first. After them all four match HyperFrames' closely
  (map: Pacific-centred, the arc meeting the pin through the zoom; sting:
  particles into the wordmark, a vortex into the white lockup). The other
  four (product launch from a URL, explainer, PR video, beat-synced
  slideshow) are whole narrated films: they need TTS, music and its beat
  grid, page screenshots and generated images, and several scenes: not
  one motion clip. Next for them, with the user: AI images (a background
  or a set of plates), then a "film" made of several motion clips.
- **The brief picks the background** (the user, 2026-10-26, built): no
  Background setting on the Motion tab. A graphic has a background of its own
  (the AI chooses it for the brief; a template fills the box in the Look's
  card colour) unless the brief asks for alpha ("transparent", "no
  background", "over the video"). Motion data v4 moves a background set
  before into each take's HTML.
- **A reference image** (the user, 2026-10-26; after (1), before (2)): a
  motion clip can carry an image (dropped or picked on the Motion tab, kept
  in the project's media); `motion.make` sends it to OpenAI with the brief
  (an `input_image`), asked to recreate its design in HTML and animate it,
  timed to the words. Apple's model has no image input: with a reference,
  Make needs OpenAI. The same image later for Claude in the (3) comparison.
- **Decided (the user, 2026-10-26):** text follows the speech by default (each
  word in as it is said, from the transcript's word times), "all at once" the
  other choice. The B-roll-style flow stays (placeholder, box, prompt, Make,
  takes); what is made is HTML, kept with the clip, rendered to a clip with
  alpha. OpenAI writes the HTML (with the words and their times); Apple's
  model fills a template. Looks become CSS themes. HyperFrames' composition
  format (`data-start`, `data-duration`, seekable timelines) is followed where
  it fits; GSAP, if used, is vendored and pinned.

**What is left of motion graphics, in order (the user, 2026-10-26; then Phase 11 closes).**
1. **A reference image** on a motion clip, recreated in HTML and animated
   (above). **Built (2026-10-26):** Reference Image on the Motion tab (Add
   Image…, Remove), `motion.refer` (copied into media/Motion graphics/
   References, an image asset; `motion.reference` the command); Make sends
   it to OpenAI as an `input_image` beside the brief, told to recreate its
   design and animate it; with Apple's model Make says it needs OpenAI.
   Tried with stills from HyperFrames' count-up and map renders and new
   words ($9.1M MRR; London → New York): both kept the design closely.
2. **OpenAI vs Claude** on the same briefs (HyperFrames' four single-graphic
   examples are a ready set), both keys; keep OpenAI, add Claude if it wins.
   **Ready, blocked (2026-10-26):** `authorBrief` (`c21bfbd`) gives both
   the same system and user messages; a scratch script sends them to Claude
   Opus 5.5 (SDK, adaptive thinking, effort medium as OpenAI's, structured
   JSON) for the four HyperFrames prompts and the two reference stills. The
   Anthropic key in the user's shell is at its usage limit until
   2026-11-01; run then (or with another key the user gives).
3. **The footage under a graphic** (punch-in, picture-in-picture, split)
   and face awareness (Vision) so overlays keep clear of the speaker. (No
   Exit choice: the user, 2026-10-26, dislikes Beacon's own fade in and out
   and animates opacity by hand when wanted; the graphic now shows as
   designed from first frame to last, entrances and exits only as the brief
   asks.)
4. **AI backgrounds** behind a graphic (an OpenAI image or a B-roll loop).
- **Made by, and its cost (the user, 2026-10-26, built):** the user's 3D
  cards came out as Apple's list template (the planner was still Apple, set
  in Settings for B-roll). Motion graphics now have their own choice on the
  Motion tab, **Made by: OpenAI | Apple · Free** (preference
  `motionPlanner`; Apple by default, as every preference's default needs no
  key, and OpenAI once picked is kept), and the Make button says what it
  costs: Free, or ~$ the average of the project's Makes (each take keeps
  what OpenAI charged, from the response's token usage at gpt-6.1-sol's
  $2 / $0.10 cached / $10 a million tokens), $0.15 before any. Measured: the
  user's cards prompt with OpenAI, $0.12 (a real three.js scene, cream,
  soft shadows, the cards lifting one at a time).
- **Claude as a maker (the user, 2026-10-26, built):** Made by is Apple ·
  Free | OpenAI | Claude. Claude is Opus 5.5 through Anthropic's SDK
  (1.3.0, streamed, adaptive thinking at medium effort as OpenAI's,
  structured JSON, server-side refusal fallback), given the same brief
  (`authorBrief`, the catalog pick included) and the reference image; the
  Anthropic key is in Settings › AI, which also has Made by. Each take keeps
  who made it (`by`) and its cost; Make shows each maker's own average
  (~$0.30 for Claude before any, Opus 5.5 being $4 / $20 a million). No
  model menu beyond the maker (the user asked; one tuned model each is
  enough for now). Not yet seen with a real call: the user's Anthropic key
  is at its limit until 2026-11-01 (item 2's comparison runs then).
- **Made by in Settings only, OpenAI by default (the user, 2026-10-26,
  built):** the Motion tab no longer has Made by; Settings › AI › Motion
  Graphics does. A preference's default may now need a key (config: the
  default can always be chosen, and removing a key falls back to it); Make
  then says where to add the key.
- **The web, through Firecrawl (the user, 2026-10-26, built):** the user
  asked for the real Firecrawl logo and got a lookalike. The author (OpenAI
  or Claude) now has three tools, run by Beacon through Firecrawl's REST API
  (keyless, about 1,000 credits a month per IP; the optional key was removed
  2026-12-12, unused): `web_search` (pages, and images when asked), `brand` (the
  branding format: name, logo, colours, fonts; the logo downloaded) and
  `image` (a download, up to 1.5 MB). A downloaded image is an asset the
  page uses as `asset:ID`, put in as `data:` when the answer comes back, so
  the page stays offline and redraws need nothing; an SVG under 20 KB is
  shown to the author to inline and animate. Up to 8 rounds, then it must
  answer. A real run drew Firecrawl's own flame and wordmark in its colours.
- **Editing, built (2026-10-26):** Revise (`motion.revise`: the shown take
  and a note to OpenAI or Claude, images held back as asset ids, a new take
  with its cost) and Edit Code… (`motion.code`, `motion.page`: a textarea
  beside a sandboxed `srcdoc` preview seeked by postMessage, a play bar;
  Save draws a new take by "you", free).
- **Next (the user, 2026-10-26):** **Sign in with
  ChatGPT** for the OpenAI maker (asked how easy: OpenAI's self-serve flow
  covers open-source and personal, locally run apps; a paid Beacon needs
  OpenAI's waitlist. OAuth in the browser with PKCE and dynamic client
  registration, `chatgpt.tokens.use.direct`, tokens in the Keychain and
  refreshed hourly; the Responses API then needs `stream: true`,
  `store: false`, no system-role items (`instructions` instead) and no
  sampling fields; Plus and Pro only, the user's weekly per-app cap). Asked
  whether to build it.
Done since they were planned here: HyperFrames' catalog, guidance and seek
conventions (`860b2d9`), three.js (`860b2d9`). Moved out (2026-10-26): the
B-roll items, captions for a selection and the user's notes to Phase 11.5;
whole films to Phase 16 (since dropped, 2026-11-06).

**Gate:** a range of one of the user's takes planned (with research),
generated, reviewed and placed in one undo step, in a drawn region, with
its cost shown before it runs.

#### Audio cleaning: Auphonic and the local polish, built in (the user, 2026-10-21; in Phase 11 beside B-roll since 2026-10-22)
Noise Removal (Phase 8.5) is good, but the user wants Auphonic's cleaning too:
what their `tuneup` CLI does (`~/tuneup`, v0.3.0, MIT, theirs: an Auphonic
preset in the cloud, then a local de-click, de-clip and de-ess pass), built
into Beacon, so audio is never edited outside it and nobody installs tuneup
(the user, 2026-10-21). They do it by hand today (3-shorts'
`coffee.cleaned.m4a`). **Plan only; nothing built.**

**The flow.**
1. **Pick it:** an **Auphonic** tile in Audio Effects, dragged onto an audio
   clip or double-clicked with audio clips selected (as Noise Removal is),
   or a clip's right-click (Clean with Auphonic…), or the command palette.
   It works on clips, not an effect drawn live: it makes new audio.
2. **Set it, in the properties panel** (a review, as Remove Silences opens:
   settings in the sidebar, Start and Cancel at the foot, ↩ and Esc):
   - **Preset:** the user's Auphonic presets (as `--list-presets` gives them),
     their tuneup default first.
   - **Polish:** de-click, de-clip and de-ess on or off (`--post-process`),
     with **De-esser** 0-1 (`--deesser`, 0.2).
   - **What is cleaned:** **Only the selected part** (default, the user's
     choice: the clips' audio as heard, bounced to WAV: fewer Auphonic
     minutes, one baked file) or **Whole recording** (the clips' source
     cleaned once, every clip of it switched over, edits kept and still
     re-cuttable).
   - **Before it runs:** the minutes to upload (Auphonic bills by length) and
     that the audio is sent to Auphonic on the user's account.
3. **Start:** a background job, its stage in the top bar and the import
   panel (Uploading, Auphonic: its status line, Downloading, Polishing, %);
   Esc or Cancel stops it. Editing carries on meanwhile.
4. **Done:** the cleaned file goes into the project's `media` folder as a new
   asset (named `<source>.cleaned.wav`, remembering preset and settings) and
   onto the timeline in one undo step:
   - Selected part (default): the cleaned audio on a new track under the
     range, the original clips muted (not deleted), so it can be undone or
     compared.
   - Whole recording: the source's clips switch to the cleaned medium (as
     Replace Media does, same length, every cut and fade kept); the original
     stays in the Media Bin, and a clip's **Original / Cleaned** switch in
     the audio tab flips back for a listen (A/B).

**How it runs.**
- **Beacon talks to Auphonic itself**, as tuneup does (its code ported, not
  depended on; no tuneup, no CLI): `GET /presets.json` for the preset list,
  `POST /simple/productions.json` with the WAV and the preset's uuid, `POST
  /production/<uuid>/start.json`, `GET /production/<uuid>/status.json` until
  done (status 3) or failed (2, with its message), then the output files
  from `/production/<uuid>.json`, downloaded into the project's `media`
  folder. A job in core (as the OpenAI transcriber's requests are), with
  progress and cancel; the upload streamed, not read into memory.
- **The polish pass with Beacon's own FFmpeg** (`adeclick,adeclip,deesser=
  i=<de-esser>`, as tuneup runs it), which needs `adeclick`, `adeclip` and
  `deesser` enabled in `scripts/build-tools.ts` (all LGPL; today it has only
  `afftdn`). It can also run alone, with no Auphonic, free and offline: a
  **Polish only** choice beside the presets.
- **The Auphonic key** in the Keychain as the OpenAI key is (Settings ›
  Audio), handed to tuneup, never written to logs or the project; offline,
  the tile greys out with why (as the online AI tools do).
- **Alignment is the main risk:** a swapped medium must line up to the
  sample. The preset must not cut silences or fillers or change speed
  (checked before starting: refused with which option to turn off), the
  output must be WAV or FLAC (no MP3/AAC padding), and the result is checked
  against the original (length within a frame, offset by cross-correlation)
  before it is used; a mismatch is refused with why, the file kept.
- **Agents:** `audio.clean` prepares it (clips, preset, polish, scope),
  `audio.cleanStart` runs it (the user's money: only when asked; Polish
  only costs nothing),
  `job_status` follows it, `audio.useCleaned` flips a clip back and forth.

**Selected-part cleaning done 2026-10-21 (first slice):** Audio Effects ›
Auphonic opens its settings in the properties panel (preset, Polish,
Sibilance, the minutes it costs); Clean runs `audio.clean` as a job (toast
with stages and Cancel); the result goes on a free track over the originals,
which get a new clip-level Mute (media v2). Key in Settings › Audio. Tested
against a stand-in server; a first real run waits on the user. Still to do:
Whole recording (swap the source, Original/Cleaned A/B), checking the preset
before upload, reusing a cleaned file when the same audio is sent again.

**Polish done 2026-10-21, as a live effect instead of a baked file:** an
Audio Effects tile, Polish (`adeclick`, `adeclip`, `deesser` added to
build-tools.ts), drawn like Noise Removal: free, offline, undoable, nothing
written. The Auphonic job's Polish choice puts this effect on the cleaned clip
rather than running a pass. Gotcha: these filters lose a seeked input's
timestamps, so the chain ends in `asetpts=N/SR/TB`.

**Decided (the user, 2026-10-21; Phase 11 since 2026-10-22):** built beside B-roll (both
are paid cloud jobs reviewed in the sidebar); the selected part by default.
**Open:** whether audio already cleaned is reused when exactly the same
audio is sent again (asked). Later: clean only what is kept, at export.

### Phase 11.5 — Editing polish (the user, 2026-10-26; after Phase 11)
Small fixes and features the user noticed while editing, gathered out of
Phase 11 so it can close with motion graphics.
- **The user's notes from using Beacon (2026-10-26):**
  1. **A large video dragged from Finder** doesn't land at once: the drag
     snaps back to Finder unless held over the timeline for a second.
     Likely the drop waits on something slow (probing or copying the file)
     before it accepts; it should accept at once and show a placeholder
     while the file is read. `BEACON_PROFILE=1` prints the drop's steps
     (`[drop]`) to find which.
     **Measured 2026-10-27, parked until after 11.5 (the user):** with
     `BEACON_PROFILE=1`, a 100 MB file held over the timeline drops in about
     100 ms (last over→drop 71 ms, read 2, import 21): reading isn't the cause.
     Released at once, nothing reaches the page (no `[drop]` line): macOS takes
     it as refused before the web view answers, though `acceptFiles` answers at
     once. Only the first drag is slow (about 4 s held); later drags land at
     once (the user): a one-time warm-up in WebKit or macOS. Electrobun has no
     native drag code (WKWebView's default). Next: log dragenter/dragover/
     dragleave times under BEACON_PROFILE to see when the page is first asked,
     then try warming the drag path up when the window opens. Issue #35.
  2. **Drag below the lowest track to make a new one**, as dragging above
     the top track does (a new track at the bottom).
  3. **Sliders are hard to hit**: widen their hit area (the thumb and the
     track, e.g. a taller invisible hit box), across every slider in
     `controls/`.
  4. **A Highlight annotation, as Camtasia's** (replacing "text highlighting", a
     marker behind words, dropped: the user, 2026-10-27, from a screenshot of
     Camtasia's Blur & Highlight › Highlight). **Decided:** a box placed and
     sized like the Rectangle; Colour (yellow, green, magenta presets) and
     Opacity (50% by default), multiplied onto the picture so text under it
     stays readable; Invert colours everything outside the box instead.
     **Built 2026-10-27** as a region kind (with Blur, Pixelate, Spotlight).
     Still to do: importing Camtasia's highlights from a `.cmproj`, which needs
     a saved project with one in it to learn its layout (the user's
     model-picker project hadn't been saved since adding one).
  5. **Remove Silences misses a pause split across a cut**: a short silence
     at the end of one clip and another at the start of the next, each under
     the minimum, are together a silence the tool should find. Measure
     silence along the timeline (across adjacent clips), not per clip.
     **Checked 2026-10-27:** silences are already measured along the timeline
     (`pauses()` maps each clip's speech to timeline time): a core test with
     exact speech regions (0.3 s of quiet either side of a ripple cut, minimum
     0.5 s) finds the 0.6 s silence. Not reproduced: likely the speech regions
     of a real recording reach past the last word (padding), so the quiet at a
     clip's edge counts as speech. Needs an example from the user (a project and
     the time of a cut where it happened) to look at the speech regions there.
  6. **The eyedropper from a dialog** (Project Settings, opened by the
     canvas's right-click): a click on the canvas closes the dialog, since
     its backdrop covers the canvas, so the canvas colour can't be picked
     from the picture. While the colour picker's eyedropper is on, the
     backdrop lets clicks through to the canvas (and doesn't close), the
     canvas isn't dimmed, and the picked colour lands in the dialog's
     picker, as it does in the properties panel.
- **Captions for a selection** (the user, 2026-10-26): Captions with an in/out
  range (else selected clips) captions only that span. `captions.create` takes
  `from`/`to`, captions words starting inside it and replaces only the
  captions overlapping it, keeping the rest; `captions.add` passes the range
  (or the selection's extent), the whole timeline when there is neither. One
  style for the track as now. A UI-harness flow and a `docs/tested.md` entry.
- **B-roll: the model picked on the clip.** The tab's Footage menu becomes the
  model menu, each with its price (Settings › AI's model is only the default);
  takes stay pickable.
- **B-roll: no Styles** (the user, 2026-10-27, replacing "fewer Styles, 5–6"
  and "Import Style…"): other tools don't have them and the user types the look
  they want in the prompt. The clip's Style menu, Settings › AI › Your Styles and
  the style wording in prompts and the planner's guide go; clips keep their
  prompts (a data version and migration drop the field); the user's saved styles
  stay in their preferences, unused.
- **An effect from the command palette focuses its first input** (the user,
  2026-10-26): picking an effect (Visual or Audio Effects, an annotation) in the
  palette adds it as now, then opens its properties and puts the caret in its
  first input; Tab and ⇧Tab move through the inputs in order (sliders' value
  boxes, menus, colour wells included), Esc back to the timeline.

- **Imported looks kept for every project** (the user, 2026-10-27): a `.hlook`
  imported into Film Look joins a list kept app-wide (a preference, as B-roll's
  Your Styles and motion graphics' Your Skills are), shown in the Look menu
  under "Your looks" in every project, renamed or deleted in Settings; one of
  the same name replaces the old.
- ~~B-roll: Import Style… on the clip's Style menu~~ (dropped 2026-10-27 with
  Styles).
- **Remove Unused Media** (the user, 2026-10-27): in the Media Bin's right-click
  menu (on a medium or on empty space), removes every medium no clip on the
  timeline uses (in groups too; a B-roll or motion graphic take not shown, a
  reference image or a LUT counts as used), one undo step, saying how many;
  files stay on disk.
- **Film Look tuned by AI** (the user, 2026-10-27; hance's Enhance has it):
  "Auto Tune" on Film Look sends a few frames of the clip to OpenAI (the user's
  key; a vision model, the planner's) with the sliders and their ranges, and
  sets what comes back, one undo step, with its cost; a note ("warmer, less
  grain") tunes from the current values. **Decided (the user, 2026-10-27):**
  OpenAI's GPT-6.1 Terra (`gpt-6.1-terra`: developers.openai.com, 2026-10-27,
  $1 input, $0.05 cached, $5 output a million tokens, half of Sol's), three
  frames: the clip's start, middle and end.

- **Shift-click selects a run of clips** (the user, 2026-10-27): ⇧-click today
  toggles one clip, as ⌘-click does. ⇧-click selects every clip from the last
  one clicked (the anchor) to this one: from the earlier's start to the later's
  end, on the tracks from the anchor's to this one's, linked clips with them;
  ⌘-click stays the one-clip toggle. ⇧-drag still ripple-moves.
- **Edit Code: syntax highlighting** (the user, 2026-10-27): the code box
  coloured as HTML with its CSS and script, line numbers, matching brackets; ⌘F
  find. **Decided (the user, 2026-10-27):** CodeMirror 6, exact pinned versions.
- ~~Edit Code's preview fully offline~~ (dropped by the user, 2026-10-27: Edit
  Code needed only highlighting and line numbers; a script navigating its page
  away is already caught and the preview stopped).
- **A clip's id in the properties panel** (the user, 2026-10-27), to name clips
  to an agent over MCP: a small muted chip at the foot of every clip's
  properties ("clip-8a05d312"), a click copies it (with several selected, all
  of them, comma-separated); a "Copy ID" in the clip's right-click menu too.
- **Trimming several selected clips at once** (the user, 2026-10-27, from a
  screen recording): with clips selected (a marquee, ⌘-click), dragging one's
  edge trims only that one; its linked clips are drawn only once it's let go.
  **Decided (the user, 2026-10-27):** every selected clip's same edge (and the
  clips linked to them) moves by the same amount as the one dragged, drawn live,
  one undo step; at the first clip that can go no further (its media, the next
  clip) they all stop together.
- **A default cursor size** (the user, 2026-10-27): a setting for the size a
  recording's cursor starts at (the user wants 300% everywhere); today Cursor
  Properties' Scale starts at 100% on every clip and Settings has nothing for
  it. **Decided (the user, 2026-10-27):** app-wide, Settings › Recording ›
  Cursor size; recordings imported from then on (any project) start at it;
  clips already placed are left alone.
- **Stitch animates a change of look at the join** (the user, 2026-10-27): two
  pieces of one recording with different scale (or position, crop) stitched
  together today keep only the first piece's transform and crop, so the
  second's look is lost. Stitch adds, at each join where the next piece's
  transform or crop differs from what shows just before it, an ordinary
  transform/crop animation block on the stitched clip. **Decided (the user,
  2026-10-27):** the ramp ends at the join (the right piece starts at its own
  look), 0.5 s with the default easing, as a block added by hand.
- **Where a new recording lands** (the user, 2026-10-27): an option not to put a
  take just recorded at the end of the timeline. **Decided (the user,
  2026-10-27):** Settings › Recording › Place new recordings: At the end of
  the timeline (as now, the default), At the playhead, or Media Bin only.

**Gate:** each item has its UI-harness flow (or core test) and a
`docs/tested.md` entry; the user checks them by hand.

**Known flaky (2026-10-27):** the UI flow "the ruler moves the playhead past
the last clip…" fails now and then on its edge-follow check (the view 1-2 s
behind the playhead after a second held at the edge), on main as on this
branch (2 of 4 runs each): timing under load, not a regression. Worth making
it wait for the view to settle rather than a fixed second. Also "Motion Graphics,
as B-roll…": now and then its Edit Code dialog doesn't open on the button's
click (2 of 5 runs), passing alone: fixed 2026-10-27 (it clicked while the button
was disabled for a redraw; each flow now also closes a dialog it left open, so one
failure no longer takes the rest down).

**Not traced (2026-10-27):** with an effect's inputs having had the caret, a
document change while the command palette is open (an agent's edit) can drop the
caret from the palette's search box to nothing. Not the palette's focus request
(guarded and expiring now); unknown whether it predates Phase 11.5.

### Phase 12 — Beacon learns how you edit, and Memory (the user, 2026-10-19; was Phase 15, then 13, until 2026-10-27)
The AI tools start from what the user tends to do, not fixed settings: if
they always keep short silences but cut long ones, or keep "so" and "like"
but always cut "um", the next review opens that way. A preference changes
only after the user has made the same choice several times, never from one
edit.
- **Built for talking heads, long and short** (the user, 2026-10-19:
  Beacon is an editor for talking-head videos, long-form and Shorts). So
  what it learns is how this person tightens their own speech: pauses,
  fillers, retakes, the breath before a sentence, how hard a cut lands on
  the next word. And it learns it **per format**, because the same person
  edits a long video and a Short differently: a Short is cut tighter
  (shorter pauses kept, more fillers gone, no slow start) where a long
  video keeps pauses that let a point land. The format comes from the
  project's shape (9:16 is a Short, 16:9 long-form) and length, so
  nothing has to be set; each format has its own tallies, and a format
  with too few decisions yet falls back to the user's overall habits,
  then Beacon's defaults. Later, the same per-format memory can hold the
  rest of a talking-head edit the user repeats: caption style and
  position, punch-in zooms on emphasis, the camera's crop and layout.
- **What others do** (looked at 2026-10-19). Aftershoot's culling learns
  from the user changing its picks and weighs what they favour (emotion
  over sharpness, say); Imagen builds a Personal AI Profile from finished
  edits, fine-tunes it as more come in, and lets the user see and adjust
  what it learned (Profile Adjustments). Both need many examples: Imagen
  asks for 2,000–3,000 edited photos. Descript's Remove Filler Words sets
  each instance to Delete or Ignore but, as far as found, doesn't remember
  the choices. Beacon has far fewer decisions than a photographer has
  photos, so it should learn simple, readable rules rather than train a
  model.
- **What it learns from.** Every decision in a review (Remove Silences,
  Remove Filler Words, Remove Retakes): each item cut or kept, flipped from
  what Beacon proposed or not, with what describes it (a silence's length,
  screen action, where it falls in a take; a filler's word, the words
  around it, sentence start or middle). Later, edits made by hand after
  Apply (undoing an AI cut, cutting a filler the review kept) count too.
  Stored in the config folder, app-wide and local, never uploaded.
- **How it decides.** Counts per rule, not a black box: per filler word a
  keep/cut tally; for silences, where the user's keeps and cuts divide by
  length (the "shortest silence to cut" and "pause to keep" settings move
  to that point). A rule changes a default only with enough evidence: at
  least 5 decisions over at least 2 projects, about 80% one way (a Beta
  prior over the tally, so one or two choices never tip it), recent ones
  counting more than old ones. Adaptive thresholds from accept/reject
  feedback are well studied (Robertson and Walker on adaptive filtering;
  BPR for preferences from implicit signals), but simple tallies are
  enough to start.
- **What the user sees.** A review opens with the learned defaults and
  says so where they apply ("Kept: you usually keep 'so' (9 of 11)"), so a
  surprise can be traced and flipped; Settings gets a Learned section
  listing every learned preference with its evidence, each resettable, a
  Reset All, and a switch to turn learning off (as Imagen lets its profile
  be adjusted). Agents read the same list through the preferences, so they
  prepare reviews the user's way.
- **Built 2026-10-28: the decision log and learning** (the user: these
  first, then the three small items, then Memory, Favorites, learned
  shortcuts). Apply in each review records its choices (`ActionPlan.decisions`,
  or `memory.record` from a session command: the feature contract's `Memory`)
  in `decisions.json` in the config folder, the newest 5,000 kept; Remove
  Silences counts silences left before the last one cut as kept when it
  closes. `transcript/habits.ts` learns three habits per format with the rules
  above (5 decisions, 2 projects, 80% with a Beta(1, 1) prior, a 90-day
  half-life): the shortest pause cut, fillers kept by word, the first or last
  take kept. Reviews open with them and say why (a line under the summary);
  `transcript_habits` lists them for agents, and the transcript queries use
  them when not given settings. **Not yet:** the format from length as well
  as shape (only 9:16 vs not); edits made by hand after Apply; Leave and
  the retake settings learned; Settings showing, resetting and turning off
  what was learned (with Memory, item 3).
- **Sections: what each part of a video is** (the user, 2026-10-28). A
  named stretch of the timeline ("Intro", "Explanation", "Demo", "Outro"),
  drawn as a band above the tracks, across every track. Not a clip group:
  groups nest clips and change how they're edited, and a section spans the
  screen, camera, B-roll and captions alike (markers are a point, colour
  labels one clip). Names come from a short list the user picks from, their
  own allowed, since learning only works on names that repeat. An agent
  proposes the sections from the transcript and the user corrects them, so
  nobody has to name every video by hand; proposals are reviewable, as other
  AI edits are. What it gives:
  - the tallies above are kept per section kind as well as per format
    ("in intros you cut every pause over 0.4 s"), falling back to the whole
    format when a kind has too few decisions;
  - Memory's sentences can name them ("no B-roll in the intro", "zoom in
    during demos") and agents act on them;
  - after a few named videos, agents propose a new one's sections the user's
    way, then edit each part as the user does;
  - YouTube chapters (names and start times) for a video's description.
  Agents read and set them as document data (commands, so they undo).
  **Decided (the user, 2026-10-28):** built first in the phase, before the
  rest; sections never overlap (gaps allowed). **Built 2026-10-28:** schema
  v3 `sections` ({id, start, end, name}); `section.add` / `section.set` /
  `section.remove` (MCP tools, refusing overlaps); ripple deletes and
  inserted or removed space move, grow or shrink them; a Sections band under
  the ruler: drag on empty band time to make one (stops at its
  neighbours), then name it (typed, or picked from the project's names then
  Hook, Intro, Explanation, Demo, Example, Recap, Outro, Call to Action);
  drag its edges or body, double-click to rename, click then ⌫ to delete;
  colour by name. Still open: agents proposing sections from the
  transcript (a reviewable proposal), YouTube chapters, habits per section,
  a key to make one from the in/out range, how a Short cut from a long
  video's section carries it.
- **Memory: sentences the user can read and write** (the user, 2026-10-23).
  Settings gets a **Memory** tab: a list of single sentences, each one habit
  ("I cut silences over 0.8 s but keep the breath before a sentence", "the
  camera goes bottom-right at 30%, cropped to the face", "B-roll over every
  product name, abstract footage, never people"). The user adds, edits and
  deletes them; Beacon proposes new ones from repeated edits (the tallies
  above, and repeated crops, positions and B-roll placements), added only
  when the user accepts. The point: an agent asked for "a rough cut" over
  MCP reads the memory first and edits the user's way (removes only the
  silences they would, keeps the retakes they would, suggests B-roll where
  they usually put it, of the kind they use). Agents read it through a query
  (`memory.list`) and the MCP instructions say to; the reviews use the
  tallies for their defaults, and the sentences explain them.
  Open: whether a sentence is enforced as a rule (a number the review reads)
  or only read by agents as text; per format (Short/long) as the tallies are.
  **Decided (the user, 2026-10-28):** agents may propose sentences (never
  saved without the user accepting).
  **Built 2026-10-31:** Settings › Memory (learning on/off; Learned per
  format with evidence, Forget, Forget All; sentences with a format;
  proposals), `memory.json`, `Feature.habits`, `memory_list` and
  `memory_propose` over MCP. Sentences are text agents read, not rules a
  review enforces; Beacon doesn't yet propose sentences itself from repeated
  crops, positions or B-roll placements.
- Fits as its own feature folder with session state and a preference
  store; the reviews ask it for defaults rather than knowing about it.
  Open: per speaker as well as per format (a guest in an interview);
  whether a long video and its Shorts cut from it share decisions; how
  fast old habits fade; whether hand edits outside the reviews are a clear
  enough signal.
- **Favorites go; the palette learns what you use** (last in the phase: the user
  works without it first, 2026-10-28; the user, 2026-10-27:
  "the favourites feature is a bit pointless based on how I use it"). ⌘K and
  the leader key reach everything, so starring is upkeep with no payoff.
  Remove the Favorites panel, the stars on tiles, the `favorites_*` MCP tools
  and their preference; ⌘K lists recently and often used effects and
  annotations first before anything is typed, and leans on them when typing.
  **Built (2026-11-02, on phase-13):** the panel, stars, tile menu's star item,
  Show Favorites and `favorites_*` are gone; each use of a panel item or AI
  tool (double-click, drop, tile menu, ⌘K) is counted in `usage.json` (its
  last 20 uses; a use two weeks old counts half), and ⌘K lists used ones
  first by that score; typed searches keep that order within each match.
  `favorites.json` is left unread.
- **Learned shortcuts** (the user, 2026-10-28; candidate, an extension of
  Memory, after Favorites go, as it shares their usage counts). When the user
  runs the same action often from ⌘K or with the mouse, Beacon offers it a
  leader shortcut: a toast bottom-right ("You often use Add Drop Shadow: give
  it `: d s`?" with Add and Not Now), and once added a "new" chip beside it in
  the leader popup until it has been used about 3 times. Longer term, Memory
  adapts more of the app to habits the same way, always by asking.
  - **Rules (the user, 2026-10-28):** made after about **5 uses**, not from a
    burst in one session; at most **10** learned at once; never takes keys
    another action has, or that the user cleared; the keys picked from the
    action's name where free (Drop Shadow → `: d s`), else the next free pair.
  - **Unused ones go by themselves** (the user, 2026-10-28), counted in use
    of the app, not the calendar, as the user may not edit every day: one is
    removed after a week of days Beacon was used (days it wasn't open don't
    count) with no use of it, or once it is in none of the last few leader
    sequences run (the user's example: 5). Removing one is said in a toast with
    Undo, as adding is, and the action can be learned again later. To settle
    when built: with up to 10 learned, "none of the last 5" would remove most of
    them at once, so that count likely wants to be higher (20) or to apply only
    to shortcuts still showing "new".
  - **Asked, never added by itself** (the user, 2026-10-31, replacing
    2026-10-28's "added by itself, with Undo"): Beacon makes no change the
    user hasn't agreed to. The offer waits until they click Add; Not Now (or
    the toast going) adds nothing, and that action isn't offered again until
    it has been used as often again. Offers not yet answered are listed in
    Settings › Memory with an Add button, as agents' proposed sentences are.
  - **Seen in Memory, not Shortcuts** (the user, 2026-10-28): Settings has one
    Memory section for everything Beacon learned (the sentences, the review
    habits, the learned shortcuts), kept apart from Settings › Shortcuts, which
    stays the user's own keys. Each learned shortcut is listed there and
    removable; removing one stops it being learned again.
  - **Counting:** local and light, in the same log as review decisions
    (`~/Library/Application Support`, never uploaded); only actions with no
    key of their own, run from ⌘K, a menu or a button, count. Agent edits over
    MCP never count.
  - **Built (2026-11-03, on phase-13; the user's choices that day: panel
    items only, removed after 7 days of use unused, no leader-sequence
    rule).** Uses come from `usage.json` (⌘K, tile double-clicks, drops, the
    tile menu); an item used 5 times on 2 days or more is offered in a toast
    (Add / Not Now; closing it is Not Now, offered again after 5 more uses)
    and in Settings › Memory › Learned shortcuts. Keys: two letters of its
    name where free (Drop Shadow `: D S`), never a first key Beacon's own
    sequences start with (CRT Monitor `: O C`, not inside Color Label's `: C`),
    keys of other actions or keys the user cleared. A learned shortcut is in
    the shortcut list as `learned:<item>` (it follows the leader key, and
    yields to keys the user gives one of Beacon's actions), marked "new" in
    the leader popup until used 3 times; removed after 7 days Beacon was used
    without it (a toast with Undo), or by the user in Memory (never offered
    again). `learned.json` in the config folder.
- **A motion graphic's code in Finder** (the user, 2026-10-28; only showing
  it, no watching for edits made there: "too overkill"). **Built
  2026-10-28:** a folder button beside Edit Code shows the shown take's page
  (the `.html` written beside its movie) in Finder; `reveal` takes a file in
  the project's folder.
- **⇧-click picks a run of silences** (the user, 2026-10-28). In Remove
  Silences' review ⇧-click adds or drops one silence; it should pick every
  silence from the one picked last to the one clicked, as Finder does, with
  ⌘-click adding or dropping one. `silences.select` gets a `through` (the
  time of the other end). Small; this phase. **Built 2026-10-28:**
  `through` picks from the last one picked, which stays the anchor.
- **A Beacon icon on project folders** (the user, 2026-10-28, as Camtasia's
  `.cmproj` shows its own). A `.beproj` is a folder: declare it a document
  package (`CFBundleDocumentTypes` with `LSTypeIsPackage`, an exported UTI
  for `.beproj`) with a document icon in the app's Info.plist, so Finder
  shows the icon, opens it in Beacon on a double-click, and keeps it one
  item. Open: whether it still opens as a folder (⌥ Show Package Contents). **Built 2026-10-28:** `dev.beacon.project` in the Info.plist
  (`info-plist.ts`), Beacon's app icon as the document icon, `open-url`
  opening a double-clicked project; Show Package Contents opens it as a
  folder.
- **New Project chooses where** (the user, 2026-10-28): ⌘N names the project
  but always saves it in ~/Movies/Beacon. Add a location (the last one used,
  Choose… for a folder, remembered as a preference) to the New Project
  dialog. **Built 2026-10-28:** a Where row with Choose…, the folder chosen
  kept in `new-project.json` and offered next time (from the start screen
  too); Camtasia copies still go to ~/Movies/Beacon. Standalone is remembered
  the same way (the user, 2026-11-02): ticked for one project, New Project
  starts ticked for the next.
- **Set a take's camera delay by hand** (the user, 2026-10-28). Settings ›
  Recording already takes a typed delay per camera and microphone, but only
  takes recorded after it use it. For a take already on the timeline: a
  "Camera Delay" on the camera clip (ms, + later / − earlier) that moves it
  against its audio without unlinking, one undo step, and an offer to save
  it for the pair so the next take is right. **Built 2026-10-28:** Camera delay in the camera
  clip's Visual tab (`media.cameraDelay`), every camera piece of the take
  slipped in place. **Not built:** the offer to save it for the pair, as a
  take's `recording.json` doesn't say which camera and microphone it used;
  writing their ids into new takes would allow it.
**Gate:** after the user cuts or keeps the same kind of item the same way
across a few projects, the next review opens that way and says why; a
Short and a long video each open with their own learned settings; one
choice alone changes nothing; Settings shows and resets what was learned,
per format.

### Phase 13 — Device frames, AI camera angles (a spike), sped-up export and Epidemic Sound (the user, 2026-10-22; device frames were Phase 11, then Phase 12 until 2026-10-27)
The user will bring a lot of information before any work starts: which
devices, how each frame looks and where its screen sits, what it's for.
Research and agree the design with them first; nothing is built before.
- **Device frame** (the user, 2026-10-17; moved here 2026-10-20): footage
  superimposed on a device (a phone, a laptop, a monitor), fitted into its
  screen.

**The spec (the user's 23 reference frames and choices, 2026-11-04).** A
monitor only for now (no phone or tablet): the screen recording filmed as if
on a real monitor in a dim room, mostly close in. What makes the references
real is the camera more than the bezel: the screen at an angle (20-40° of yaw,
a little pitch), a shallow focus band across it with the rest falling off, the
room behind as bokeh, low warm practical light (a desk lamp, blinds, plants)
with the screen the brightest thing, glossy screens carrying a faint room
reflection and haze, slow pushes and slides.
- **Beacon draws it:** a 3D monitor (thin black bezel; **Matte** or
  **Glossy** screen: glossy reflects the room faintly with a sheen, matte
  only glows) over a room photo, the recording on its screen; focus falloff
  computed from each pixel's depth on the screen plane, the room blurred as
  far behind it. Local, free; any angle; zooms stay correct.
- **Rooms:** tried and ditched (generated photos looked fake); the room is drawn.
- **Camera: shot presets plus a slow drift** (Wide angle, Close left, Close
  right, Low macro…), each with a slow push or slide over the clip; the focus
  point dragged on the canvas; Beacon's zooms still work on top.
- **Extras:** screen glow (bright text blooms a little, the screen lights the
  bezel), the film grade and vignette (crushed blacks, warm/teal), a handheld
  micro-drift on top of the move. No letterbox.
- **Shaders as much as possible, as hance's (the user, 2026-11-04):** the
  monitor, screen and room are drawn by shaders, not baked images (only the
  room photos are pictures). From hance (Film Look already has its grade,
  halation, grain and vignette): its bloom (`scatter-blur`) for the screen
  glow, its `camera-shake` for the micro-drift, its `aberration` toward the
  frame's edges; new: a depth-of-field blur by each pixel's depth on the
  screen plane, and the glossy reflection.
- **Built (2026-11-04), as the Monitor effect (Visual Effects):** shots, moves,
  drift, cursor or point focus, glow, aberration, grade, matte/glossy, zooms as
  the camera. One room (the user, 2026-11-04: the least busy is best): the
  generated Teal studio photo, straight on, well out of focus, keeping half its
  colour; the angled photos, the other rooms, a drawn curtain and a drawn dark
  room were tried and dropped. Screen: Matte or Glossy (a lamp's soft
  reflection and a sheen that move with the camera); Sunlit (daylight through
  leaves) was tried and dropped. The screen and bezel are the recording's own
  shape, so the bezel is a thin line. Shot: Head on (the default) or, back on
  the user's ask, the angled shots (the top corners, the side edges, close from
  the left or right, a low macro), always in a drawn dark room; Room (head on
  only): the studio photo or None (the dark room); Corner (head on only): top
  left, top right, bottom left, bottom right (the user wanted head on at the
  bottom left; the canvas's box is the clip's own placement, which Monitor
  only uses for zooms, so moving it was no way to frame the shot). Later: the
  canvas showing and dragging the monitor shot itself. Zoom (1.2 to 4 on the
  slider, up to 12 typed; 2 by default, the user found 2.6 too close), head
  on's corner staying put. No grade of its own (the user):
  a Film Look on the clip grades the whole shot, room and bezel too.
- **Blueprints in the menus (the user, 2026-11-04):** Shot, Corner and Move are
  lists of pictures, as Film Look's looks are a list: a wireframe of the whole
  monitor, Beacon green on black, seen from the shot's angle with the part the
  shot frames lit (a move: where it starts lit, where it ends dashed), worked
  out from the camera the effect uses. Hovering one previews it on the canvas.
  A choice of two (Room, Screen, Focus) is a toggle. An effect gives its
  options' names and pictures as `choices`.
- **One shot, head on (the user, 2026-11-04):** a whole monitor in a room didn't
  match, then the angled close-ups didn't either ("no more angles"), so there
  is one shot, as their terminal reference: head on, close on the screen's
  top-left corner (a fifth across, a third down), a thin black bezel, the room
  out of focus above and to its left. Head on the screen is all one distance
  away, so it softens with distance from the focus instead (the cursor; what
  the camera aims at when the cursor is out of shot). Push moves in, Slide
  moves sideways (never turning). Only the screen glows; the bezel catches a
  little warm light along its top; the grade's halation is low. A whole
  monitor in its room is for later.
- **Focus on the cursor (the user's favourite):** the focus point can follow
  the recorded cursor, smoothed, so the part being worked on is sharp and the
  rest of the screen and the room blur away; or it stays where it was dragged.

#### AI camera angles: a spike, then a plan (the user, 2026-10-22; was in the backlog since 2026-10-15)
Not built in this phase until the spike says how: a new angle of the presenter
(a close-up, a side profile, a wide) from one take, made with AI and placed as
a cut to it, the take's own sound kept. The user's lead: **Seedance 2.5**.
Spending limit: as Phase 11's (a Settings value), not a worry for now.

**What is known (desk research, 2026-10-22).**
- Seedance 2.5 re-angles an existing clip in its **editing** task:
  `bytedance/seedance-2.5/reference-to-video` with `task: "editing"` on fal,
  the take as `@Video1` (MP4/MOV, 1.8-30.2 s, up to 200 MB, 300-6,000 px a
  side, 24-60 fps), an optional still for wardrobe and set; duration and
  aspect follow the source ("auto"), 4-30 s out, the length kept to within
  about 0.4 s. Prompts that work name the camera and lens and lock the rest:
  "Medium close-up straight in front of him at seated eye level, 50mm feel,
  locked", "a true 90-degree side profile at eye level", plus "camera
  placement and lens are the only things you are allowed to change", "real-
  time playback: no speed change, no retiming", no captions, text or logos.
  ([fal guide](https://fal.ai/learn/tools/how-to-create-multi-angle-video-seedance-2-5),
  [Kapwing](https://www.kapwing.com/resources/how-to-turn-one-clip-into-4-camera-angles-with-ai-seedance-2-5/),
  [Morphic](https://morphic.com/resources/how-to/seedance-2-5-guide))
- **Cost:** fal bills tokens (height × width × (input + output seconds) × 24
  ÷ 1024, ×0.6 with a video input; $0.0214 per 1,000 at 480p/720p, about
  $0.0234 at 1080p): a 20 s take was $5.18 at 480p, $9.24 at 720p, about
  $27.40 at 1080p (≈$0.26/s, $0.46/s, $1.36/s). A 480p draft can be finished
  at 1080p later from its `draft_id` (within seven days).
- **Sync is not guaranteed:** "An edit cannot guarantee frame-by-frame
  overlap with the source" (Morphic); Kapwing found speech and timing kept
  but says to check the lips. So the take's own audio stays the master and
  the generated picture is muted, checked for drift before it is placed.
- **Weak points:** the farther the camera moves, the more AI invents (faces
  drift, "inconsistent facial features"); exact text (a screen, a sign) is
  for post, so screen recordings never go through it, only the camera; 8-10 s
  pieces are the practical start.
- **Replicate** has `bytedance/seedance-2.5` ("provide a reference video and
  describe changes... preserves the original motion and camera work"), but its
  page doesn't say whether it has the editing task, its field names or its
  price ([Replicate](https://replicate.com/bytedance/seedance-2.5)). Phase 11
  uses the user's Replicate token, so this decides the provider.
- Earlier research (2026-10-15) still holds: no generation first (a punch-in
  crop of the 4K source with a small ±5° depth-parallax move) costs nothing
  and may cover close-ups; other routes are Runway Aleph 2.0 (ruled out 2026-11-03) and an image
  model turning one frame then lip-sync (sync.so); no monocular 4D method
  holds beyond 10-15° yet.

**The spike (each answered with a real take, the user's go-ahead before any
paid call, a few dollars at 480p):**
1. Does Replicate's Seedance 2.5 do the editing task (one call with the
   schema read from its API), or is fal needed (a second key)?
2. On a 10 s camera take: a close-up, a side profile and a wide, at 480p:
   lips against the original audio (offset by cross-correlation of mouth
   movement, or by eye frame by frame), face and set drift, length kept.
3. The same against the free punch-in crop: is a close-up worth generating?
4. Longer takes: 8-10 s pieces cut at pauses (the transcript's), stitched;
   do the seams show?
5. Write the result into this plan as a spec in the B-roll review's shape
   (pick a range, the angle and lens, a draft at 480p with its cost, then
   1080p; applied as a cut on a camera track, one undo step), or park it.

**Spike results (2026-11-03, round 1; the user's go-ahead for each paid call).**
Takes: 9.8 s of the ai-slop camera (4K 29.97, `recording.trec` 187.75–197.55 s,
cut at pauses) and 8.9 s of the user's hermes outro (71.95–80.85 s), both
scaled to 720p H.264. Spent: one Seedance generation, about $3.89; every
failed call made no output (both models bill per output second).
- **Replicate's Seedance 2.5 does the editing task** (no fal needed):
  `reference_videos` (≤30 s), `duration: -1` and `aspect_ratio: "adaptive"`
  required, `generate_audio: false`. Only **480p and 720p** (no 1080p), and with
  a video in it costs **$0.4304/s at 480p, $0.9676/s at 720p** (the $0.10/$0.23
  rates are without a video in). Output: 854×480 at **24 fps** (the source was
  29.97), 9.04 s from 8.9 s (+0.14 s), in about 3 minutes.
- **Seedance refuses some takes**: the ai-slop take (the presenter in a
  Firecrawl cap) was "flagged as sensitive" (E005) twice; the same face in the
  hermes take (plain cap) went through. So it isn't a block on real faces;
  something in that take (likely the brand) trips ByteDance's moderation. Beacon
  must say so plainly and offer the free crop instead; never work around it.
- **Seedance's "true 90° profile" came out a ¾ angle** (about 45–60°), a
  convincing one: face, cap, mic arm, shelf and plant held. Wardrobe drifted to a
  hoodie, because the prompt named one (it was written for the other take): the
  lock line must not describe the wardrobe, or must be written from the take.
- **Lips: in sync for about the first 2 s only** (the user, by eye, 2026-11-03,
  the picture on the take's own sound). Mouth motion, window by window (1.5 s):
  0 s +1 frame (correlation 0.62); from 1 s on the best lag jumps between
  −458 and +458 ms with weak correlation (0.3–0.5): the mouth is invented after
  the start, not stretched, so retiming can't fix it. As it stands Seedance's
  editing task can't be placed over the take's sound.
- **Runway:** `runwayml/gen4-aleph` is retired (Runway's sunset 2026-07-30);
  Replicate now has `runwayml/aleph-2` (2–30 s in, <16 MB, a prompt, optional
  keyframe images, $0.336/s). It fails on Replicate-hosted files: Runway reads
  their Content-Type as `application/octet-stream` and refuses them, so it needs
  the take at a public URL with `video/mp4` (the spike used a 1-hour public
  link the user uploaded; Beacon would need its own short-lived host, or the
  user's). Run below.
- **The free punch-in** (a 1600×900 crop of the 4K source, scaled to 720p) is a
  sharp medium close-up, the real frames in sync: **the close-up card needs no
  generation** when the source has the pixels (4K camera).
- Replicate throttles an account under $5 credit to 6 predictions a minute
  (burst 1): Beacon's calls queue rather than fail on 429.

- **With the take's own sound** (`reference_audios: [wav]` as [Audio1], "his
  lips move exactly to [Audio1]"; an `.m4a` was refused as invalid, E006, a WAV
  taken; about $3.75): a near-true profile (75–80°), the wardrobe right once the
  prompt named none, the face held; lips steadier (2–5 s within 125–250 ms,
  correlation up to 0.72) but drifting towards the end (−583 ms at 6 s), and the
  clip 8.71 s from 8.9 s. It rebuilt the room mirrored (plant left, shelf right,
  a radiator invented): photos of the room from the new angle's side as
  `reference_images` should hold the set (the user's idea, 2026-11-03).

- **Runway aleph-2, the same profile prompt on the hermes take** (no sound in;
  about $3.00, 8.92 s billed, 4 minutes): 1920×1080 at **30 fps**, 8.9 s, the
  length kept to the frame and the take's own audio passed through. It came out
  a **¾ angle** again (about 45°), not a profile; the face, cap, T-shirt and mic
  held, but the room was rebuilt (a plain wall and a light shelf; the plant and
  the user's shelf gone). Lips by mouth motion (2 s windows): weak at zero lag
  (−0.13 to 0.38) and the best lag wandering between −333 and +300 ms; the
  Seedance lip-sync take scores about the same by this measure (0.16–0.43), the
  measure is too coarse to rank them, so the user's eye decides
  (`runway-with-original-audio.mp4`). Its pluses over Seedance: 1080p, the
  source's frame rate and length, cheaper ($0.336/s against $0.43 at 480p).

The user's verdict, 2026-11-03: Seedance with the take's sound ("much better"
than without); aleph-2 "so much worse than the Seedance one": **Runway is
never used** (the user, 2026-11-03), Seedance is the model. Open after round
1: shorter
pieces cut at pauses (3–4 s, where it held) stitched, and room photos as
references (the user will take them); the wide shot (needs room the camera
never saw). Spent so far about $10.64.

**Spike results, round 2 (2026-11-03; the user's go-ahead, about $5.65).** The
hermes take cut at its pauses into 5.44 s and 3.47 s pieces, each with its own
slice of the sound, and two of the user's photos of the room (the left side:
the slatted wall, desk, mic arm, chair, shelf and plant; a photo with a laptop
screen on it was left out); a third run of the short piece without photos.
- **Photos hold the set:** with them the room is the user's (the slatted wall,
  the shelf with its things, the plant, the keyboard and bottle); without them
  a plain invented wall. Their lighting (dull, evening) didn't carry over: the
  prompt says the photos give the layout only, the light comes from [Video1].
  The desk had moved since the take; "the desk sits where it is in [Video1]"
  was enough. The Firecrawl cap on the shelf went through this time (no E005).
- **The angle:** piece A came out a near-true profile, piece B a ¾ angle from
  the same prompt: pieces of one take don't come back at the same angle, so a
  seam between two pieces shows as a camera move.
- **Lengths aren't kept on short pieces:** 5.44 s came back 5.04 s (−0.4 s)
  and 3.47 s came back 4.04 s: **Seedance's output is at least 4 s**. Pieces
  are cut at pauses of at least 4 s, and what comes back is fitted to the
  piece (the last frame held or the end trimmed) against the take's sound.
- **Lips:** mouth motion is too coarse to rank (best lags wandering
  ±300–600 ms, as in round 1); the user's eye decides
  (`round2-stitched-with-photos.mp4`, `round2-B-without-vs-with-photos.mp4`).
- **For the spec:** the angle's Properties invite photos of the room ("Add
  photos of the room from this side for a truer set", optional; the user,
  2026-11-03), with a hint: the lights you record with, from the new angle's
  side at seated eye level, the room as it is in the take; photos showing a
  screen or other people's things are the user's to leave out.

Spent so far about $16.29.

**Decided (the user, 2026-11-03):** Seedance 2.5 is the model ("doing
amazing"); Runway is never used. An angle is a **cutaway of at most 3 s**, cut
at a pause, between the real camera's shots (never two generated pieces
joined). Seedance returns at least 4 s, so each angle is generated as the 4 s
from the cut and trimmed to its length against the take's sound (4 s billed,
about $1.72 at 480p). Angles: a side profile, a wide, and a **close-up** on the
face or eyes (the punch-in crop when the source has the pixels, free and in
sync; Seedance otherwise, not yet tried).

**Resolution on Replicate (checked 2026-11-04, the user wanting to stay on
Replicate).** Seedance 2.5 there is 480p/720p only (its version of 23 Oct).
Seedance 2.0 there takes `1080p` and `4k` by its API schema (its page still
says 480p/720p; 3 videos and 3 audios in, 15 s in all), not yet tried.
**ByteDance's Video Upscaler** on Replicate (`bytedance/video-upscaler`:
`scene: aigc` for Seedance output, `target_resolution` to 4k, `target_fps`
interpolating, `processing_type` standard or pro) was run on round 2's 5 s
profile (854×480, 24 fps) to 1080p at 30 fps, both tiers (about 1.5 minutes
each; the price isn't shown to a token, the user's billing has it): the beard,
skin, ear and the set much sharper, the face unchanged (it adds detail, it
doesn't redraw); pro a touch smoother in the skin, standard a little crisper.
So Seedance 2.5 at 480p or 720p, then this upscaler, gives 1080p without
leaving Replicate; a 720p source should do better still (1.5×, not 2.25×).
Replicate throttles an account under $5 of credit to one prediction at a time:
Beacon's calls queue.
**Decided (the user, 2026-11-04):** the upscaler's **standard** tier ("upscaled
1080p standard looks good"): angles are Seedance 2.5 at 480p, upscaled to 1080p.

**The spec (the user's choices, 2026-11-04).**
- **An Angle clip, as B-roll's:** the AI panel's Camera Angle tile, or the
  camera's right-click › New Angle Here, puts a 3 s Angle clip on an Angles
  track above the camera (at the in/out range, else the playhead), over the
  camera clip it is of. It is moved and trimmed like any clip (at most 3 s,
  ripples with edits); its Properties tab picks the angle and generates it.
- **Angles:** Side profile (left or right), Wide, Close-up, Detail (hands,
  desk, an object), each with Locked or Handheld (micro-drift, the default);
  a few words of the user's own are optional.
- **Close-up crops when the pixels are there:** on a camera with at least
  1.6× the canvas's height of pixels for the framing (a 4K camera in a 1080p
  project), the close-up is a crop of the real frames, free and in sync; on
  less it is generated; Generate Anyway is there.
- **Generate (a job on the user's Replicate token):** the camera and its sound
  under the clip, from its start, at least 4 s (Seedance's shortest), are cut
  and uploaded with the project's room photos; Seedance 2.5 at 480p re-films
  them with a brief Beacon writes (the look and lock lines, the angle's camera,
  lens and move, "his lips move exactly to [Audio1]", the photos for the set
  only, the desk where the video has it, no speed change); ByteDance's
  upscaler (standard, `aigc`) takes it to 1080p at the take's frame rate.
  Saved in the project's media/Angles folder, added to the Media Bin and shown
  in the clip, its first frame at the clip's start, one undo step; each
  generation a take kept on the clip (pick one as B-roll's).
- **Cost** shown before Generate (Seedance's 4 s at $0.4304/s, about $1.72,
  plus the upscaler's), under Settings › AI's **limit per generation**, shared
  with B-roll; refused over it.
- **Room photos** are the project's: added in the angle's Properties
  ("Add photos of the room from this side for a truer set", optional), kept
  for every angle after; the hint: the lights you record with, from the new
  angle's side at seated eye level, the room as it is in the take, nothing on
  a screen you'd rather not send.
- **A refusal** (Seedance's E005 "sensitive", seen on a branded take) says so
  plainly and offers the crop instead; never worked around.
- **Later:** Suggest Angles (pauses worth a cut, an angle each, neighbours in
  one multi-shot call so they match), once single angles have been tried.

**What a Seedance multi-shot prompt teaches (a Lovart × Seedance 2.5 demo, the
user's find, 2026-11-04).** One 20 s generation from one take gave eight shots
(a tracking shot, a slow-motion close-up, a low angle, top-down, an extreme
close-up, "camera inside the cup", a dolly back), each 2–3 s, all with the same
look. The user typed a timecoded shot list; Claude expanded it into the
prompt Seedance got. Its shape:
- **A look header, once:** the camera, lenses and stock ("Arricam LT, Cooke
  S4/i primes, 35mm Kodak Vision3 500T, 1.85:1, T2.8, shallow depth of field,
  halation on highlights, fine organic grain, lifted milky blacks, low
  contrast, no sharpening, no HDR"), then a grade written from the scene
  ("sun-bleached lemon yellow as the hero tone, warm cream stucco… soft
  transparent daylight shadows that never reach true black"), then the rules:
  "Handheld with micro-drift, never locked off. Naturalistic performance, real
  dialogue sync, no music."
- **Then timecoded shots:** "[00:00–02.37] Shot 1: Rourke from @Video1 speaks
  to camera behind the lemonade stand, same performance and dialogue.
  Straight-on eye level, slow zoom in. Standard prime. Harsh midday sun.
  Handheld micro-drift easing forward. Hard cut to Shot 2." Each shot names
  who or what from the video, the angle, the lens, the camera's move and the
  cut.
What Beacon takes from it:
1. **Several angles in one call keep one look:** shots generated together
  share the set and grade, unlike round 2's separately generated pieces. When
  a range gets two or more angles near each other, one call with a timecoded
  shot list (each ≤3 s, the 4 s minimum met by the whole), cut apart on the
  timeline. Worth a test.
2. **The planner writes the brief**, not the user: the user picks the angle
  (and optionally a few words); Beacon's planner (Claude through the agent, or
  the AI provider B-roll uses) writes the look header from the take (the
  camera's metadata, Film Look's settings, a frame) and the shot lines from
  the transcript. Replicate's Seedance page says it works best with "detailed,
  structured 'production brief' style prompts".
3. **Handheld micro-drift instead of "locked camera"** reads as a real second
  camera; offered per angle (locked or handheld), handheld by default for
  Shorts.
4. **Inserts, not only the face:** angles of what is in the take (hands, an
  object, the desk from above) need no lip-sync and hide drift; a "detail"
  angle beside profile, wide and close-up.
5. "Same performance and dialogue" and "real dialogue sync" belong in every
  face shot, with [Audio1] as round 1 found.

#### Export sped up (the user, 2026-10-28)
An export option for the whole video played faster, for Shorts: a speed
between 1× and 2× (1.1, 1.2, 1.25 and 1.5 offered, any value in 0.05 steps),
in the Export sheet and as `export_start`'s `speed`. The project is not
changed; only the file is. Picture: the timeline sampled faster at the same
frame rate. Sound: sped up with its pitch kept (FFmpeg's `atempo`), so a voice
doesn't go high. The sheet shows the length the file will be. The speed is
remembered app-wide with the other export settings, not per project (the
user, 2026-11-02). Captions and motion graphics ride the timeline, so they
speed up with it; the captions' .srt is timed to the file. **Built
2026-11-02** (`phase-13`): a Speed row (Normal, 1.1, 1.2, 1.25, 1.5, Custom…)
with the length before and after, `export_start`'s `speed` (1 to 2).

#### Remove Silences follows the sound (the user, 2026-11-04)
The user saw low noise kept at a cut after Remove Silences. Measured on their
shorts project: silences were only where the transcript's speech detector heard
none (its threshold set once per take, between its noise floor and speech
level), and Leave kept 0.15 s of each cut silence a side.
**Decided (the user, 2026-11-04): cuts follow the sound.** A Trim quiet setting
(on, 30 dB under the voice): sound that low counts as silence even inside
detected speech, read from the waveform; Leave becomes the most kept, a guard of
0.04 s a side. **Built (2026-11-04):** `quiet` in Remove Silences' review and
panel (a slider, `silenceQuiet` remembered app-wide), transcript_silences,
transcript_removeSilences and transcript_removePauses (0 when not given: pass
the query's). The spot the user showed turned out to be the words themselves
(0.08 s of "reel." fading, 0.05 s of "Then" starting, 10–25 dB under the voice)
and stays.

#### Fewer timeline rows, and shadows on captions (the user, 2026-11-04)
The user's shorts project had 26 rows, most made by the agent editing it (a row
per title box); packed so nothing changes it needs about 8–10. Clips showing at
the same time need rows of their own (their order is what draws over what);
clips never showing together can share one. And Drop Shadow can't go on a
caption (effects say what they apply to), with an error naming its id.
**Decided (the user, 2026-11-04):** (1) **agents reuse rows**: `clip.add`
without a `track` puts the clip on the lowest row free at that time above
everything showing then (so it draws on top), a new row only when none is; the
agents' guidance says so; (2) a **Tidy Rows** command (and for agents): rows
never busy at the same time packed into one where that can't change what
draws over what, empty ones removed, one undo step; (3) **captions get a full
shadow**: Caption Properties' Shadow gains angle and distance beside softness
and colour, and dropping the Drop Shadow tile on a caption turns it on for
that caption track and shows it there.

#### Music and sound effects from Epidemic Sound (the user, 2026-10-28; moved from the backlog the same day)
Music and sound effects found, placed and mixed from Beacon, as B-roll and
Auphonic are: a feature folder with its own commands, so the agent uses it
through MCP as the user does.
- **Music:** search by mood, genre or words (or from what is said under a
  range, as B-roll writes its prompts), preview, and place on a Music track
  fitted to the range. Epidemic's "create versions" (beta) edits a track to a
  target length, and its beat data could snap cuts or pop-ins to the beat.
- **Sound effects:** search in words, placed on an SFX track; an option
  drops whooshes and pops on motion-graphic, screenshot and logo pop-ins.
- **Ducking:** music dips under speech, from the transcript's speech
  regions, as volume points (already in the model), so it stays editable.
- **What Epidemic's API allows (checked 2026-10-28):** partner-gated; a
  partnership agreement gives credentials. Auth by API key (recommended),
  partner token (legacy) or Epidemic Sound Connect (OAuth 2.0, for users with
  their own subscription). A free tier for prototyping: 50 downloads and 100
  previews, lifetime, and nothing made with it may be published. Downloads
  and previews are metered, and exports must be reported when users publish.
  There is also a soundtracking API (beta: upload a video, get it scored) and
  an official MCP server (beta).

Decided (the user, 2026-11-02):
1. **Access:** Epidemic's MCP server, called by Beacon itself with each
   user's own key (their Epidemic Sound account › API keys; Settings › AI,
   in the Keychain). No partnership: the MCP server works on the user's own
   subscription, which licenses what they download (searching and previews
   are free; downloads need a paid plan). OAuth isn't open to other apps.
2. **Reporting exports:** none needed. Reporting is the partner API's rule;
   through the MCP server tracks are licensed by the user's subscription.
3. **UI:** a Music tile in the AI panel opening the Music panel (music and
   sound effects tabs, search, previews, Apply).
4. **Sound effects on pop-ins:** suggested as a review for the user to
   accept, never added on their own (not built yet).

**Built (2026-11-02):** the `music` feature (`packages/features/src/music`):
search and preview; music placed over the range on a Music track, re-cut by
Epidemic to fit (its track adaptation, up to 5 min) or cut and faded, ducked
under speech as audio points (`music.duck` again after edits); its
instruments alone when its singing is off; a sound effect at the playhead on
an SFX track; library audio isn't transcribed. Pop-ins (2026-11-02): the
Music panel's third tab lists where motion graphics, B-roll and pictures
come onto the picture (within 0.25 s is one), one sound per kind (the
first found for "whoosh" and "pop", changeable), each ticked, marked on the
timeline; Apply downloads and places them on SFX tracks in one undo step
(`sfx.popIns`, `sfx.addMany`). Snapping to the beat: parked (the user,
2026-11-04): talking-head edits cut on speech, not on the music's beat; worth
it only for montages (Epidemic's MCP server gives no beat data: our own
detection).

#### Ask an agent from Beacon (the user, 2026-11-03; removed 2026-11-17)
**Removed (the user, 2026-11-17: "I don't think I'll ever use that"):** the box, its
menu items and ⌘K entry, the toasts, Codex runs, and the MCP server's channel
and `app_reply`. Agents still say what they are doing in the status toast. What
it was, for the record:
A request typed in Beacon goes to an agent the user has open, so a motion
graphic or section can be handed over without switching to its terminal.
Claude Code first, Codex after.
- **How (spike proved 2026-11-03):** Beacon's MCP server is also a Claude
  Code channel (`experimental: { "claude/channel": {} }`). The app finds
  agent sessions through the MCP servers' control sockets (`agent`: the
  agent's name and version, its project) and sends a request (`prompt`),
  which the server pushes into the session as `notifications/claude/channel`
  with what it is about (`project`, `clip`, `section`, `from`, `to`, `label`,
  `request`, `reply_to`). The agent answers with `app_reply` (received, then
  done with one line), which reaches the app on its own socket (only a
  Beacon app's socket in Beacon's folder) as an `agent` event.
- **The user's choices (2026-11-03):** Send to Agent… under Make on a motion
  graphic, Ask an Agent… on a section's right-click menu and in ⌘K (the
  selected clip, else the range, else the project); toasts for "on it" and
  "done"; with no session, the command to start one and Copy Prompt.
- **Starting a session that takes requests:** during the research preview a
  custom channel needs `claude --dangerously-load-development-channels
  server:beacon` in the project's folder (a warning to confirm once). A
  session without it drops requests silently: Beacon says so when one isn't
  acknowledged within 10 s.
- **Built (2026-11-03).**
- **Codex (built 2026-11-03):** it can't take a request into an open session,
  so the box offers "New run with Codex" when its CLI is installed (found in
  the usual places, else through the login shell). Beacon runs `codex exec
  --json` in the project's folder with Beacon's MCP server attached and its
  tools approved for that run only (`-c mcp_servers.beacon.…`,
  `default_tools_approval_mode="approve"`), in a read-only sandbox (it changes
  the project through Beacon's tools alone); a job whose id is the request's,
  its steps in the toast with Cancel, its last message as done.

#### Dynamic Captions: captions that move with the words, for Shorts (the user, 2026-11-04; to plan, then build in this phase)
Captions as Shorts editors make them now, beyond Beacon's karaoke line: the
user's references are an OpusClip edit (a 16:9 talk) and the caption apps
(OpusClip, Submagic, Captions, CapCut). Mainly for Shorts. The name is open
(Dynamic Captions, Kinetic Captions as OpusClip calls them, or Headlines).

**What the reference does (OpusClip, analysed 2026-11-04):**
- **Two layers at once.** A small running line at the lower middle (2–5 words,
  word by word, the emphasised word in an italic serif in gold: *consuming*);
  and **headlines**: a block of 2–4 lines built word by word in the empty
  space beside the speaker, never over the face.
- **Words appear as they are said**, not the group at once; some show dim
  first and turn white on their word ("i sat right beside **her**").
- **Hierarchy in a block:** one keyword phrase large, bold and coloured
  ("AI-generated" yellow with a glow; "looked into" cream, underlined; "Real
  vs AI" cream, circled by a hand-drawn ellipse), the words around it small
  and white, stacked.
- **Decorations draw on** with the keyword (an underline, an ellipse), and the
  block dims then fades before the next.
- **Keywords chosen by the AI**, marked in the transcript (pink), and the
  headlines woven with motion graphics: a gauge counting 5→95, a line chart
  drawing on, a number counting 14%→70% with its label building, a tweet card.

**What the caption apps add (research 2026-11-04, vendor claims, no
independent studies):** word-by-word with a coloured current word is the
common default and the one vendors report retaining best for talking
heads; bold white with a thin dark outline; 2–5 words at a time; placed in
the lower middle rather than the bottom edge (platform UI covers it, as
Beacon's safe areas show); emojis by keywords (Submagic, OpusClip); a zoom
punch-in on emphasis (Submagic's auto-zoom, which Beacon's zooms could do);
template presets with brand colours.

**What Beacon has:** word times from the transcript; captions grouped by
words or characters, one style per track, the spoken word's colour; a caption
placed apart (`caption.place`); safe areas; Remove Background's matte (where
the person is); motion graphics with word-by-word text, a counter, sketch
draw-ons, easings, and a planner picking from the words (Phase 11).

**What is new (a first cut; choices to ask before building):**
1. **Reveal:** words appear on their word (pop, fade or rise in, a dim word
   turning white), as a caption style; the whole group at once stays.
2. **Emphasis inside a caption:** a word or phrase with its own size, weight,
   font, colour, glow, and a decoration drawn on (underline, ellipse, box,
   highlighter), by hand from the canvas or the transcript.
3. **Headlines:** a caption block in 2–4 lines with one keyword line big,
   placed in the free space beside the person (from the matte or a face box,
   inside the safe area), then dimmed and faded out; built as a Dynamic
   Caption clip or as a motion-graphic group (to decide).
4. **The planner:** picks the keywords and the moments for headlines from the
   transcript (a few a minute, not every sentence), as B-roll and motion
   graphics plan; the user ticks them in a review, as Pop-ins.
5. **Styles as presets:** a few looks (a clean karaoke, a bold word-pop, the
   two-layer headline look) with brand colours, and the user's own saved.
6. **Later, maybe:** emojis by keywords, a zoom punch-in on emphasis, a sound
   on a headline (Pop-ins already does whoosh and pop).
**Decided (the user, 2026-11-04):** the name is Dynamic Captions. Headlines
are **caption clips** on their own Headlines track (tied to the words, so they
ripple and can be corrected; one style for the track), not motion-graphic
groups. Keywords and headline moments are picked by **Settings › AI's
planner** (as motion graphics), ticked by the user in a review as Pop-ins.
Headlines sit on **the side the user picks** for the track (left or right of
the speaker, inside the safe area), each one movable on the canvas; free space
found from the matte comes later. **All five parts, in order:** reveal,
emphasis, presets, headlines, the planner and its review.
**How (from the code):** it stays the captions feature: new fields on the
track's caption style (a reveal, an entrance, the colour of words not yet said,
a fade out, a soft shadow or outline, a layout of line or headline, and how
emphasised words look) and an emphasis mark on a caption's words; a caption
using any of them is drawn word by word (each word its own text layer, in one
group with the shadow pass; emphasis glow by the drop-shadow pass; underline,
ellipse and box drawn on as sketch strokes; a highlighter as a growing box).
Captions without them draw as before. Saved presets of the user's own wait
for an app-wide store a feature can write (none in the contract yet).
**Built (2026-11-04, `phase-13`):** all five parts. Caption Properties: the
caption's words as chips (a click makes one a keyword), Make Headline, Find
Headlines…, a Look menu (Classic, Karaoke, Word Pop, Serif Accent, Headline,
Headline Glow), Shadow, a Words section (Show all at once or word by word,
Coming in cut/pop/fade/rise, Not yet said, Layout line or headline, Fade out)
and a Keywords section (colour, size, font, weight, glow, Drawn on: underline,
circle, box, highlighter, italic). Headlines: `headline.add` (a Headlines
track at the top, its side the track's), `headline.fromCaption`; while one
shows, the captions' line steps aside (OpusClip's reference alternates them);
not in the .srt. `headlines.plan` (a job): the motion graphics planner
(Settings › AI) picks about one sentence every 12 s with a keyword of 1–3
words from it; Apple's model scores sentences one at a time (a sentence it
declines is left out) and the best are kept; the Headlines review (tick, side,
look, Apply ↩ as one undo step, Cancel ⎋). MCP: `captions.style` (with
`track`), `captions.preset`, `captions.presets`, `caption.emphasize`,
`headline.add`, `headline.fromCaption`, `headlines.plan`, `headlines.review`,
`headlines.apply`, `headlines.close`. Captions data v4.

**Round 2: the editorial look, for 9:16 Reels (the user, 2026-11-04,
after a second reference: an Instagram post for the Vyra app, analysed by a
subagent).** That look is one serif (Instrument Serif, Regular) in white or
cream with no box, outline or colour; headline words huge (blocks 47–95% of
the width), each line stretched sideways to fill it; words cut in on their
word with no pop or fade, lines re-fitting as each lands; headlines in the
free space, some letters behind the speaker's head; a small quiet running line
hidden while a headline shows; numbers counting up ("100000"), a headline
blurring out. Beacon's looks were too heavy (Helvetica 700–900, yellow and
green), headlines too small (one keyword line at 42% width), animations too
busy, nothing behind the person. Reels covers the bottom 20–25% and the right
edge with its UI.
**Decided (the user, 2026-11-04):** **bundle Instrument Serif** (OFL) with
Beacon, the renderer registering the fonts Beacon ships; **headlines behind the
speaker as an option** (Behind the speaker on a headline track, through
Remove Background's person matte, made when the option is on); **add Editorial
looks** (Editorial Line, Editorial Headline) and tune the rest clear of Reels'
UI with calmer animations, Classic unchanged; this round also **lines
stretched to fill**, **numbers counting up** and **blur out**. Placement in
the free space around the face stays later.
**Built (2026-11-04):** Instrument Serif in `packages/engine/fonts` (OFL,
pinned commit in its README), registered by the renderer for its process and
staged into the app's engine folder; Editorial Line and Editorial Headline
(the headlines' new default look, side `center` across the top); the others
moved for Reels (bottom offsets 28–30% of the height, widths 0.72, headlines
0.5 wide 8% in from the right) with Avenir Next for the bold ones and shorter
entrances; style fields `stretch` (≤1.8×), `lineWords`, `countUp` (0.6 s,
ease out, drawn against the figure's right end), `exit: blur` (Remove
Background's blur pass, 0.15 s) and `behind` (the video clips under the track
evaluated again and drawn through their person matte; the feature contract's
`needs` starts the matte job). Headlines revealed word by word re-fit as each
word lands (laid out from the words said so far). Captions data v5. Seen: a
word landing on a centred face goes wholly behind it; placing headlines in the
free space is what fixes that (later).
Sources: [OpusClip caption presets](https://www.opus.pro/blog/best-caption-presets-styles-boost-retention),
[OpusClip captions API](https://www.opus.pro/blog/add-captions-to-video-api),
[Submagic](https://www.submagic.co/blog/reasons-to-use-submagic-for-ai-captions),
[caption styles ranked (vendor)](https://www.clipspeed.ai/blog/11-caption-styles-ranked-viral-performance-2026.html).

#### The user's hand checks, 2026-11-05: what follows
Confirmed by hand: playback starts at once, Tidy Rows, the timeline divider, the
caption shadow. In this order, on this branch:
1. **Bugs:** Monitor's canvas goes black while Left Edge, Right Edge or From the
   Left is hovered, and past zoom 3.13 (the live preview only: headless frames
   draw); opacity does nothing on a Monitor clip; Caption Properties' Look menu
   goes back to "Choose a look…" after a look is picked.
2. **Monitor:** Move goes (Scale and Position, and their animations, already
   move the camera; saved projects go to still). Rotation X/Y/Z steer the
   camera (tilt around the monitor, roll), so the Transform tab means something
   on a Monitor clip. Zoom down to about 1.0, the whole screen and bezel in shot
   (no stand or desk: a matching room photo looked fake).
3. **Removed:** Headlines (Find Headlines, Make Headline, the Headlines panel;
   the headline looks stay as caption looks), Filler Words, Noise Removal,
   Polish, Pixelate; each with a migration so saved projects open. Pop-ins
   fold into Sound Effects (a "Sounds for my graphics" button, no tab).
4. **Captions:** the Look menu as a list of pictures ("Aa" in each look,
   previewed on the canvas under the pointer); fewer settings showing (Look,
   Font, Size, Color on top; Box, Highlight, Shadow folded); Drop Shadow
   dropped on a caption says it turned the caption's own shadow on.
5. **Camera Angle:** the Angle menu as blueprints (a wireframe head, the
   camera's place); room photos only from an Add Photos… button (any file),
   listed below, never the timeline's media; the cost line evergreen ("Made on
   your Replicate account: about $…", no model names); Settings › AI: the
   upscale's resolution (1080p by default, 2K, 4K).
6. **Small:** a loading spinner on Music's and Sound Effects' play buttons until
   the sound starts; a Takes pill in the Media Bin (each recording, screen,
   camera and mic, as one item).
6b. **Camera Angle, later the same day (done, uncommitted at the end of the session):** Handheld or
   Locked a toggle; the price on Generate ("Generate · ~$1.72"), the cost line gone; the Angle menu's
   pictures a small 3D wireframe scene seen from each angle's camera (`packages/ui/src/angle-art.ts`, the
   user: "the photos look good", keep them); Three-quarter, left and right added (the interview's second
   camera, 35° off, the default) and High angle (from above and behind a shoulder); the side profiles went
   (angles v2 turns them into three-quarter on the same side).
6c. **To look into: a real 3D person for the angle pictures** (the user, 2026-11-05; the spike put off the same day, "skip this for now": candidates found, CC-BY and rigged, "Low Poly Male Base - Slender" by Mesh-Base, sketchfab.com/3d-models/9a6fd72aa31540f2a6a8e8d236778a2f, downloading needs the user's Sketchfab login or API token): a generic human model
   from Sketchfab (https://sketchfab.com/tags/human; pick one whose licence allows it, CC0 or CC-BY with
   credit, downloads need a Sketchfab login), rendered in Blender (the user has it; driven by Python
   scripts, `blender -b -P`) from each angle's camera as line art (Freestyle, Beacon green on black),
   saved as the menu's pictures in place of the drawn figure. The cameras are in `angle-art.ts` (`CAMS`).
6d. **Monitor, next (the user, 2026-11-05, after checking b8fb6b0: "apart from that this is perfect"):**
   - **Bug:** zoomed in with the clip turned (Scale 226%, Rotation Y −73.5°), the canvas draws the clip's
     outline as a tilted clip's, its corners behind the canvas camera: lines shoot across the canvas. On a
     Monitor clip the rotation turns the camera, so draw its outline flat (the clip's 2D box); and the camera
     stops at ±60° while the field took −73.5°: limit it there, or show where it stops.
   - **Pixels** (a slider): the screen's subpixel grid (an LCD's RGB stripes; "screen-door" when strong), not
     CRT scan lines: drawn at the recording's own pixel size so it shows as the camera comes close, as in macro
     shots of a screen, and fading where a pixel gets smaller than the output's so it never shimmers (moiré).
     A shader in `device-frame.wgsl`'s screen pass.
   - **Glossy's reflection, real** (the user's reference: a soft room mirrored over the picture): a reflection
     plate (one generated image of the room behind the camera: dim, a window, a lamp, a hint of someone
     filming; OpenAI on the user's key, a few cents, once, ask first) blurred well out of focus, mirrored onto
     the glass with parallax as the camera moves, stronger at grazing angles (Fresnel); a Reflection slider; in
     place of today's lamp spot and sheen when Glossy.
   **Done (2026-11-05):** the outline flat on an effect that turns the camera (`EffectDef.turnsCamera`), the
   rotation stopped at 60° (75° in all on an angled shot); Pixels drawn on the finished frame in the backdrop's
   first pass (`device-pixels`), so any angle works at the output's resolution; the reflection plate from
   gpt-image-2.6-sunburst (the newest on the user's OpenAI key, the least busy of four), Reflection 0.5; v6.
6d2. **Monitor's rooms all round (the user, 2026-11-05; done):** Room back on every shot: Night and Day as 360°
   panoramas (flux-3-image, the user's picks; the night made plainer at their ask; Topaz 4×), looked into along each
   pixel's ray (`device-panorama`), so the camera turning shows the right part behind the monitor; Glossy mirrors the
   same room (`device-reflection`, the ray bounced off the glass). Studio stays a head-on photo. v7.
6d3. **Monitor's third round (the user, 2026-11-05; done):** Glow goes (Film Look's halation does it); Zoom stops at
   2.5 (Pixels showed as moiré past it); the bezel and its rim stay sharp at any Blur, the focus blur gathering only
   from its own part of the frame; Reflection Blur (15%) on Glossy, the first reflection back with each room blended in;
   Studio's photo on every shot; Corner moves the whole screen when zoomed out. v8. Export's Speed goes from 0.25× to 3× on a slider.
6d4. **Monitor's realism pass (the user, 2026-11-10; done, headless only):** what a lens and a panel do, in the
   shaders, with no setting added (v8 stays). The focus blur a disc gathered in linear light, highlights opened past
   white (bokeh: lamps stay discs; a faint green edge out of focus), in place of the Gaussian; Pixels low-pass filtered
   to each output pixel's footprint in linear light (moiré under 2.5% of the light at any zoom, left out where
   the blur is wider than a pixel, a matte sparkle very close in); the panel dimmer and its blacks lifting off axis and
   a little toward its edges; reflections by each point's own angle (Fresnel), Glossy's glass over the bezel, a faint
   room haze on Matte; by Day, Glossy mirrors a window as a wash of daylight (the user's reference of a screen by a
   window; its own picture, gpt-image-2.6-sunburst, the user's OK; not Sunlit's leaves); the monitor's edge rounded and
   lit by the room in place of the gold hairline. A subagent reviewed the frames: its points on doubled blurred text,
   the faint grid, the flat bezel and the daylight are in. Left as decided: no Glow or grade of its own (Film Look's halation, grain and vignette), the
   bezel sharp at any Blur, Zoom's 2.5, the rooms. Looked at and left out: the monitor's sides (never in shot from
   these cameras), dust and smudges (a matter of taste: ask first), a lens's vignette (Film Look has it).
6e. **New Folder in New Project's Choose… (the user, 2026-11-05):** Finder's folder picker there has no New
   Folder button: Electrobun's `Utils.openFileDialog` has no option for it (NSOpenPanel's
   `canCreateDirectories` is off by default). Either AppleScript's `choose folder` (osascript; it has New
   Folder) for `chooseFolder` in `packages/desktop/src/bun/index.ts`, or an NSOpenPanel of Beacon's own with
   `canCreateDirectories` (bun:ffi to the Objective-C runtime). Check in the app: it comes to the front, Cancel
   returns nothing, the folder made is picked.
   **Tried and rolled back (the user, 2026-11-05):** osascript's `choose folder` came up about ten times slower than
   Finder's picker (and showed no picker for New Project's Choose…): Electrobun's dialog stays. New Folder there would
   need an NSOpenPanel of Beacon's own (bun:ffi, on AppKit's main thread): parked.
7. **Automatic music and sound effects:** AI reads the transcript, works out the
   video's kind and mood (per section), and proposes Epidemic Sound tracks and
   sound effects at the right places, reviewed on the timeline then applied
   (as the AI panel's other reviews).
   Decided (the user, 2026-11-05): **who reads** the transcript is B-roll's
   planner setting (Apple's on-device model or OpenAI); **music per section**,
   neighbouring sections of the same mood sharing a track (one track for the
   video without sections), each fitted by Epidemic to its length, a 1 s
   crossfade between tracks on two Music rows, ducked under speech as today;
   **sound effects** at section changes (a soft transition), at a few key
   moments the reader flags (about one every 30 s at most, each its own
   search), and today's Pop-ins folded in; **reviewed** in a Suggest tab, the
   Music panel's first: each section's track and each sound listed (play,
   swap to the next of three found, untick), marked on the timeline; Apply
   downloads and places everything in one undo step.
   **Built (2026-11-05):** `music.suggest` (a job; `packages/features/src/music/suggest.ts`), the Suggest tab
   (`music.review` `choose`), Apply through `music.apply`; beacon-writer's `mood` and `moment` kinds.

### Phase 13.5 — Undo Agents' Last Change, a history per author (the user, 2026-11-04; its own phase from 2026-11-05)
The user edits by hand while an agent (Claude, Codex) edits another part of the
same project, sharing one undo history: ⌘Z undid the agent's last change
rather than the user's mistake. Decided (the user, 2026-11-04): each undo step
records who made it (the user, or the agent by name, known from its
connection); **⌘Z and ⇧⌘Z undo and redo the user's own steps**, skipping the
agents'; **Edit › Undo Agents' Last Change** (and an agent's `project_undo`)
undoes theirs; the History list says who made each step. A step that a later
step of someone else's touched (the same clip, or one a ripple moved) isn't
undone under it: Beacon says whose change is in the way ("an agent changed
this clip since: undo the agent's change first"). Why its own item, before the
audit: undo steps are Immer patches by position ("track 2's 5th clip"), so
undoing an older step out of order needs patches found by id; every command's
undo exactness rides on it (unit tests for undo exactness are the rule).
Decided (the user, 2026-11-05): an agent's `project_undo` undoes **its own steps only**; a person's redo is
cleared only by their own new change (refused, saying whose change is in the way, if another's touched the same
clip); the Edit menu names the step and who: **Undo Split**, **Undo Claude Code's Change: Split** (greyed
"Undo Agents' Last Change" when there is none); who made each step shows in the menus and `project_history`
(no History panel).
How: the author comes from the connection (an agent's MCP client name over the automation socket; the window's
own calls are the user's), so no command changes. Undoing the newest step is as today (its inverse patches);
a step with someone else's on top is undone by the objects it changed, found by id (each clip, track, effect…,
put back as it was), refused when a later step of someone else's touched one of them.
**Done (2026-11-05):** the store records each step's author (`StoreOptions.author`, from `authorContext`, which the
MCP server sets round each tool call and the socket round each request that names one); `undo`/`redo` take whose;
`core.undoAgents`; the Edit menu names the steps.

### Phase 14 — Security audit, code quality and performance (the user, 2026-10-16; was Phase 11 until 2026-10-21, Phase 13 until 2026-10-27; widened 2026-11-05)

No new features: improving what is there (the user, 2026-11-05). After thirteen phases of features, go back
over the code: clear technical debt, remove code for features that are gone or unused (and features nobody
uses), simplify, and measure and improve performance; then the security audit below.

**Survey (2026-11-05, branch `phase-14` from `phase-13.5`):**
- *Dead code:* very little. Two unused effect pictures (`highlight-green`/`-magenta` in `ui/src/art`), three
  tick helpers only tests use (`frameToTicks`, `ticksToFrame`, `sampleToTicks`), an unused type (`motion/blocks.ts`
  `Area`), ~125 exports only their own file uses (drop `export`). No unused feature, file, asset, WGSL or Rust fn;
  every RPC request and MCP tool is live. `retired.ts` stays (old projects open).
- *Debt, quick:* UI deep-imports into features (`music.tsx`, `ai-settings.tsx`); core re-exports `LABEL_COLORS`
  from features; timeline-draw names B-roll; `clamp` four times; ffmpeg spawned by hand in auphonic, broll, angles
  (not `ffmpegArgs`); two `onDisk`s; a drop-timing `console.log` (`desktop/projects.ts:314`); Epidemic's GraphQL
  untyped; `#runAgent` starts jobs its own way.
- *Debt, large:* about 12 feature UIs live in `packages/ui` and `properties.tsx`/`canvas.tsx`/`bridge.ts` branch on
  feature ids (principle: core never names a feature); `Timeline` is one ~870-line component (a ~750-line effect);
  `LocalCore` does project, import, export, tasks and agents (split out Exporter, Importer, Tasks, AgentRuns as
  Analyses was); `SESSION_COMMANDS` is one 500-line array; two settings stores (`preferences.json`, `settings.json`).
- *Performance:* the 2026-10-13 numbers hold (jump p50 19.8 ms, settle 98.8 / 142.8 ms, scrub 266 / 244 fps, play
  0 skipped; edits 3-3.5 ms p50).
- *Security, high:* the app is unsigned and updates aren't signature-checked; no CSP in the window; `showFile` runs
  `open` on any path the page sends; the socket has no token (any process as the user can record, export, read);
  `recorder_start` over MCP records with no confirmation in the app. *Medium:* a recording's `name` can write
  outside the project (`../`); `#checkOutput` doesn't realpath (symlinks); task `frame()` and `saveAs`'s copy follow
  links; `.tscproj` read without limits, its paths anywhere; Keychain items readable by `security` from any local
  process; motion pages can fetch anywhere (no CSP in the iframe); CI doesn't run `bun run audit`; uploads (frames
  and transcript text, not only audio) and the `BEACON_*_URL` overrides undocumented.
Decided (the user, 2026-11-05): **the full registry move**: features register their inspector tabs, panels,
reviews, clip labels and placeholders, and their UI moves into their folders, so `packages/ui` names no feature;
**split the big files** (Timeline into hooks, LocalCore into Exporter/Importer/Tasks/AgentRuns, SESSION_COMMANDS
by area, one settings store); **no Developer ID yet**: Beacon signs each update itself (ed25519 over the manifest,
the public key in the app, checked before applying), app signing and notarization accepted-for-now in
`docs/security.md`; **an agent's recording asks in the app** (Record / Don't, refused unanswered), and the socket
takes a per-launch token.
Order: (1) dead code and quick debt; (2) security's highs and mediums, CI audit; (3) the splits; (4) the registry
move; (5) `docs/security.md`, uploads listed, and the fuzzing gate. Each a commit, the suite green between.
**Changed (the user, 2026-11-05):** a Developer ID next week and people using Beacon soon, so Phase 14 aims at what
they will feel. The full registry move is dropped (behind the scenes only, and risky before a launch); instead the
**smaller fix**: shared code stops naming features (B-roll's timeline label, core re-exporting `LABEL_COLORS`, deep
imports into feature internals). Then, in order: **performance as people meet it** (launch, opening a big project,
memory over a long session, export, a timeline of hundreds of clips: measured, the worst fixed, guarded);
**ready for the Developer ID** (signing with the hardened runtime and notarization in CI, waiting only on the
certificate; then the keys in the Keychain through the Security framework); **first run** on a fresh Mac
(permissions, first recording, first export) smoothed; **diagnostics** a user can send.
**MCP made lean (the user, 2026-11-05):** server instructions under 4 KB (Claude Code cuts at 4,096; Beacon's were
12.9k), the rest in resources; 4-5 core tools always loaded; duplicate `edit_*` tools out of MCP; `transaction`
first, compact results; filtered `timeline_clips`/`transcript_get`; errors naming valid choices; `scripts/mcp-eval.ts`
before/after (baseline 263 tools, ~44k tokens of definitions). **Done 2026-11-05** on `phase-14` (the `mcp-lean` agent
had left only the eval): instructions 2.8k chars, the guide a resource; 5 tools always loaded; 25 duplicate editor keys
out (`ActionDef.duplicates` names the command, MCP points there); per-clip `changed`; compact `timeline_clips`;
`transcript_get` `find`; errors listing valid ids or the nearest names. Twelve tasks 130.5 → 26.5 KB received
(docs/performance.md).
**Also done 2026-11-05:** a small project levels off at ~810 MB (left); export 9× real time (small), 5× (304 clips);
the timeline drew in square time of its clips (shown spans), now linear: 2,350 clips zoom 52.7 → 20.7 ms a step,
guarded by `many-clips.test.ts`. Developer ID ready (`packages/desktop/sign.ts`, `scripts/notarize.ts`, release.yml
steps that run once the secrets are set; a hardened ad hoc package passed check-release and launched). Help › Save
Diagnostics… and `~/Library/Logs/Beacon/beacon.log`. The certificate and the Keychain
moved to Phase 14.5 (the user, 2026-11-06). **Also fixed 2026-11-06:** Auto-normalize raised a quiet microphone
(-52.6 LUFS) 35 dB and the export clipped: now it raises at most 20 dB and the mix goes through a limiter at -1 dBFS.
Left here: the by-hand checks in `docs/tested.md` (the user's, last).
**Done 2026-11-05:** launch 1.2-2.6 s to a drawn window, opening 8 ms; memory levels off, ~130 MB saved while playing
(decoder keeps ½ s behind); Camtasia ~2.2 GB vs Beacon ~1.0 GB on the same project (docs/performance.md).
A review of what an attacker could reach, before Beacon is shared more widely,
with each finding fixed or written down as an accepted risk in
`docs/security.md`. What to look at:
- **The automation socket.** Any local process that can open the unix socket
  can drive the app (open, export, record the screen, camera and microphone).
  Who may connect (file permissions, a per-launch token for MCP clients), and
  whether recording over MCP needs the user's confirmation in the app.
- **Untrusted files.** `.trec`, `.cmproj`, `.beproj` and media are parsed by
  Beacon and its own FFmpeg: fuzz the `.trec` and project readers, keep
  FFmpeg's demuxers and protocols to what Beacon needs (`file` only, as
  today), and check paths read from projects (`..`, symlinks) never write
  outside where they should (`checkOutput`).
- **The webview.** What the window's RPC lets page script do (it runs
  commands, opens files and dialogs); no remote content or inline HTML from
  documents; the CSP.
- **Secrets and uploads.** The OpenAI key stays in the Keychain and never in
  logs, crash reports or project files; what is uploaded to OpenAI is only
  the audio chunks, and the UI says so.
- **Updates and the build.** In-app updates are signed and checked before
  they run; the app is signed (hardened runtime) and notarized; pinned
  dependencies with `bun run audit` (bun audit + cargo deny) in CI;
  third-party binaries built from pinned, hashed sources.
- **Permissions.** Screen recording, camera and microphone are asked for only
  when used, and the recorder can't run without the window knowing.
**Gate:** the audit's findings are fixed or accepted in `docs/security.md`,
and a fuzzing run of the file readers finds no crash.

### Phase 14.5 — Signed and notarized (the user, 2026-11-06; split from Phase 14)

Phase 14 made the release ready for a Developer ID (`packages/desktop/sign.ts`, `scripts/notarize.ts`, the release's
Developer ID and Notarize steps, `docs/security.md` "Developer ID"); this phase turns it on once the certificate is
there (the week of 2026-11-09):
- Add the five secrets (`BEACON_DEVELOPER_ID_P12`, `_PASSWORD`, `APPLE_API_KEY`, `_ID`, `_ISSUER`), cut a release,
  and check it: notarized and stapled, opens without a warning on a fresh Mac, screen/camera/microphone permissions
  kept across the next update (asked once more on the first signed one).
- The API keys in the Keychain through the Security framework, with an access list naming only Beacon, in place of
  `/usr/bin/security` (any process running as the user can read them now: `docs/security.md`, Accepted for now).
- Recording with camera and microphone under the hardened runtime, checked by hand.
- The first run on a fresh Mac, by a beta tester (the user has no fresh Mac): download, open, permissions, first
  recording, first export; anything odd comes back as Help › Save Diagnostics…'s report.
**Gate:** a notarized release installed on a fresh Mac records, edits and exports without a warning or a lost
permission across an update; the keys readable only by Beacon.

### Phase 15 — Camtasia export (the user, 2026-10-16; was Phase 14 until 2026-10-27)

**Parked here (the user, 2026-11-05):** GPU memory, broken down then cut if it can be: a small 1080p project holds
~285 MB on the GPU and ~275 MB of decoded frames (4 bytes a pixel; keeping the decoder's own smaller format and
converting on the GPU could save ~150 MB). Not felt yet (flat, no leak, under Camtasia's), so after launch.

**Also in this phase (the user, 2026-11-06): every doc trimmed to what is current.** Once Phase 14.5's first
notarized release is out, the README's install section shrinks to download, open, allow the permissions once:
the quarantine flag (`xattr`), "asks again after each update" and the ad hoc signing notes go. ARCHITECTURE,
CONTRIBUTING, `docs/` and `skills/` are cut to how Beacon works now; PLAN's finished phases become a few lines
each (what they delivered, PR, version) and `docs/tested.md` keeps only what is still to check. History stays in
git and the merged PRs.

**Planned here (the user, 2026-11-06): a camera that dies mid-take is marked, for the user and for agents.** The
recorder's monitor already sees a camera go black or freeze while its frames keep coming (the Record panel's chip
turns amber) but a take keeps none of it, so an agent editing it used the dead camera. Record each black or frozen
stretch in the take (`recording.json`: from, to, black or frozen); on import, draw it on the camera clip (a red
hatched band) and badge the Media Bin item; `timeline_clips` and `project_describe` list it per clip ("camera black
3:12–4:40"), and the agent guide says never to show the camera there (the screen instead, the audio kept). For takes
recorded before, and footage from elsewhere, an analysis finds the same after the fact (FFmpeg's `blackdetect` and
`freezedetect`, added to Beacon's FFmpeg).

**Parked here (the user, 2026-11-06): resizable side panels.** Every right panel shares one width (320 px since
Phase 14, so switching Properties, Music and the reviews no longer moves the canvas); next, drag its left edge to
widen it (about 280-480 px, double-click resets), remembered app-wide like the timeline divider and shared by every
right panel. Open: the left panels (Media Bin and the tools) the same way.
Handing a Beacon project to someone who keeps editing in Camtasia: File ›
Export › Camtasia Project… writes a `.cmproj` (its `project.tscproj` and the
media beside it), one way and best effort, as import is (§11). Not for
finished videos: MP4 and `.srt` export already covers those.
- **The mappers, reversed.** Each feature's `CamtasiaMapper` gains an
  export half for what it claims on import (clips, trims, speed, transform,
  opacity, animation blocks, cursor effects, motion blur, the effects both
  have); ticks map 1:1. What has no Camtasia equivalent (Beacon's captions
  as drawn, Border, CRT...) is listed in an export report, as import lists
  what it skips, never dropped silently. Core never names a feature: a
  feature that can't export says so through the contract.
- **The cursor.** Beacon's own recordings (`.brec`) have no cursor in the
  screen video (Beacon draws it from the click log), and Camtasia draws one
  only from `.trec` data. So a `.brec` screen is exported with Beacon's
  cursor rendered into an MP4 (Camtasia's cursor effects can't apply); an
  imported `.trec` goes as it is. Worth checking first whether Camtasia
  accepts a `.trec` Beacon writes, which would keep its cursor editable.
- **Versions.** Camtasia's format isn't documented and changes between
  releases: write the version the user's projects use, check the result
  opens in the Camtasia releases they have, and note findings in
  `docs/formats/`.
- Round trip as the test: a `.cmproj` imported then exported opens in
  Camtasia looking the same, on copies (never the user's projects).
**Gate:** a Beacon project with a `.brec` take, a `.trec`, animations and
captions opens in Camtasia with its edit intact, and the report lists what
didn't carry over.

**Gate (per feature):** the §6 checklist passes with no core changes.
At every gate: review `docs/shared-candidates.md` and decide what moves to
`orva-kit` (§4.1).

---

### After Phase 15 (the user, 2026-11-06)

Beacon is feature-complete for the user: no Phase 16 (Films, narrated videos made from a brief, was proposed
2026-10-26 and is dropped; Phase 16 is now Transitions, from 2026-12-02). Next it goes to beta testers; what follows is their feedback, small bug fixes and
performance work, and keeping the repo tidy.

**Fixed (the user checked it 2026-12-03, v0.24.0): the second project shows no thumbnails or waveforms (the user, 2026-11-11, v0.18.0).** Both windows now show their pictures; no commit names the fix (each window's media is sent to its own project). With two
projects open (one window each), the one opened first has its Media Bin thumbnails and timeline waveforms; the one
opened second has neither: every Media Bin tile is the blank video icon, and the clips have no waveform. The user's
screenshot: `claude-leak` (first, fine) beside `openai-meta` (second, all blank, though its preview plays). 99cb25d
(2026-11-06, in v0.18.0) was meant to fix this ("a project opened untouched in a second window showed none": the
window's `init` reply wiped the pictures sent at open) and doesn't. Not fixed yet; to be handed to another agent. Check
in the app with two projects whose pictures are already cached, and with fresh ones; the `docs/tested.md` row for
99cb25d moves back to Not checked.

**Wan 3.0 for camera angles (the user, 2026-11-11).** Seedance 2.5 declines some takes and the user wants a model
that doesn't. Tried on Replicate with the site's presenter (one frame, as her take isn't kept): Wan 3.0 (`alibaba/wan-3`)
and MiniMax H3 (`minimax/h3`) both made the shot with no refusal, both well short of Seedance. Wan 3.0 only takes a
first frame and a prompt, so a frame of the camera opened every angle head on and swung round; a frame first shown
from the angle by Wan 2.7 Image (`wan-video/wan-2.7-image`, $0.03) then animated by Wan 3.0 (720p, $0.07/s, 2 s at
least) gives a true cutaway: about $0.24 for 3 s, against Seedance's $1.72. 720p at most: ByteDance's upscaler does the
rest (the user). Settings › AI › Camera Angles › Model: Seedance 2.5 (the default) or Wan 3.0 + lip sync: Wan's shot
barely moves the lips, so it is lip-synced to the take's sound by `sync/lipsync-2-pro` ($0.08325/s) before the upscaler
(the user, 2026-11-11, from the comparison: "really, really good"); about $0.49 for 3 s. A take Seedance declines says
to try it. MiniMax H3 (768p at least, $0.08/s, 4 s at least, reference
video and audio like Seedance) waits for a test on a real take with its sound.

**Agents use Beacon's tools, not the shell (the user, 2026-11-13).** Agents editing a video spend minutes in Bash
before they edit, and Bash brings permission prompts. Beacon's MCP should cover what agents need, so they don't
improvise. `bun scripts/agent-gaps.ts` reads Claude Code's own session transcripts (nothing new is recorded) and lists
what the shell was used for. On 2026-11-13, 12 editing sessions made 1,919 Beacon calls and 1,020 Bash calls:
1. **Web capture (~210 calls), first.** Screenshots, scroll recordings, cookie banners, X posts, carousels, the
   user's own Chrome over CDP. A tool takes a URL (and optionally an element, a scroll path, a zoom) and adds a still
   or a smooth scroll clip to the Media Bin, banners removed.
2. **Motion graphics made outside Beacon (~230).** Agents write the HTML, render frames with their own scripts, make
   contact sheets, and once wrote a script to push the result into `motion.code`. `motion_write` → `motion_render` →
   `frames_sheet` should be the whole loop, with the guide explaining how motion HTML is timed.
3. **Media prep (~190).** Downloads, converting to H.264, crops, logos and photos, slowing scroll videos down,
   loudness. An import that converts as needed, crop to an image, fetch a site's logo.
4. **Learning from past edits (~35).** `project_describe` on another `.beproj`, or a summary of how one was edited.
5. **Effect settings (~38).** Agents read Beacon's source to learn Monitor, CRT, blur and regions settings: each
   effect's settings and what they do go in `beacon://reference`.
6. **Transcript files read directly (~26)** and **command lists built in scripts (~4):** a "keep these takes" tool
   and commands that target every clip of a type.
The same script also lists each Beacon tool's calls, time and errors (`project_open` failed 15 times in 44).
`scripts/mcp-eval.ts` should fail a task that falls back to the shell.

**Comments, apart from sections (the user, 2026-11-15).** A comment for an agent had to be a section, and sections
can't overlap, so commenting on a few seconds broke a chapter. Comments now have their own lane under the Sections band
(schema v7): over a stretch or at a moment, overlapping each other and sections. Sections are names (and colours)
only. Comments at a moment replace markers, which are gone (their keys and jumps are the comments'). Decided: the lane
directly under the Sections band; a comment the agent has done is removed (agents remove those they do); a comment may be at a moment. `comment_add`, `comment_set`,
`comment_remove` for agents.

**Section colours (the user, 2026-11-13).** Right-click a section › Colour: Automatic (from its name, as before) or one
of the six section colours; `section_set`'s `color` for agents. Saved with the section (schema v6).

**Faster agents over MCP (the user, 2026-11-13).** Agents spent minutes before their first edit (a median of 51 s over
90 requests, a quarter over 2 min) and the user saw nothing meanwhile. Beacon's calls take about a second; the time is
the agent's turns and its work outside Beacon. Done on `feat/mcp-speed`, from Anthropic's guidance (code execution with
MCP, advanced tool use, writing tools for agents) and Claude Code's MCP docs:
- `script`: the agent's JavaScript run in QuickJS (no files, network or Node), calling Beacon's commands and queries,
  one undo step, all or nothing: loops and maths in one call, not a call per clip or a Python script.
- `transaction` takes actions and editor commands too, each made on what the steps before it left.
- The agent's status in the editor: a toast saying what it is doing (each call by itself, or `status` for work outside
  Beacon), gone 15 s after it stops.
- `project_open` takes the front window's project and gives the user's memory with its summary; more tools load at
  start; long transcripts come back whole; `asset_clips`'s replies fixed; a wrong argument's error lists the right ones.
Waiting: MCP tasks (exports, B-roll and renders that report when done while the agent keeps working) need protocol
revision 2026-07-28 in Claude Code and the MCP SDK has only 2025-11-25 (1.32.2): when it has it. Clicking the toast to
jump to the last edit was left out.

**Word review (the user, 2026-11-07).** Hints in Properties (the AI tools most), Settings and the sync check say too
much. Every string a user sees is cut to one short sentence: what it does and the facts the user acts on (cost,
offline or online, what Off means); how it works is dropped, not moved to a tooltip (the user chose "Lean" over
Camtasia-style tooltips-only and over a light trim). Text only agents read (command and setting descriptions over
MCP) is left as it is.

### Phase 16 — Transitions (the user, 2026-12-02; first, then Phase 17's themes)

A customer asked for themes with effects and transitions for short videos, as OrionEdits sells them (nine reel
"skills", each the cut, type, motion graphics, sound and camera moves of one look). Beacon has every layer of that
but transitions, so they come first; themes follow in Phase 17.

**What other editors do (research 2026-12-02).**
- **CapCut**: a Transitions tab above the media; a preset is dragged onto the cut between two clips (on mobile, the
  white square at the cut); a duration slider; Apply to All. Built in: Fade, Dissolve, Slide, Zoom, Glitch, Blur,
  then trending ones (Whip Pan, Lens Wipe, Cut Out, speed-ramp "velocity", beat-synced). Short clips limit the
  duration: it uses the frames each side has.
- **Premiere, Resolve, Final Cut**: transitions sit on the edit point (centred, or starting or ending on the cut)
  and need **handles**, media past each clip's out and in points; without them the transition is shortened or
  frames are frozen. One default transition with a key (Premiere's ⌘D) and apply to the selected edits at once.
- **After Effects / Reels editors**: built by hand with Transform, Motion Tile, displacement and adjustment layers.
  The five that short-form editors use most: **zoom in/out with motion blur, whip pan, glitch (RGB split, blocks,
  2–6 frames), impact shake, and a 1–2 frame white flash**, often together; light leaks and film burns as overlays.
  The editors' own advice: a plain cut is most edits; transitions are an accent.
- **Camtasia** (Phase 15's export, and Beacon's users came from it): transitions are dropped on a clip's start, end
  or both, also on text and annotations; the duration is dragged on the timeline; Fade for smooth changes, Slide,
  Card Flip, Cube Rotate, Gradient Wipe, Glitch "sparingly".
- **GL Transitions** (gl-transitions.com): 193 open transition shaders (MIT, two BSD), one spec (`getFromColor`,
  `getToColor`, `progress`, params), already translated to WGSL with a Rust crate: a source of two-input shaders
  for later, credited.

**How it fits Beacon.** Beacon's cuts are usually across every track at once (a recording's screen, camera and
audio, cut by Remove Silences or ripple deletes), not one clip meeting another on one track. So:
1. **Cut transitions, first.** A transition at a cut on the timeline acts on the **whole frame**: everything
   composited before the cut, then everything after it. Most short-form ones need no handles, because they are an
   "out" half then an "in" half: **Zoom** (punch in to the cut, land zoomed and settle), **Whip** (four
   directions, directional motion blur), **Flash** (white, or exposure), **Shake** (impact, rotation and blur),
   **Glitch** (RGB split, blocks, scan lines), **Blur** (lens blur through), **Dip** (to black or white). The
   renderer already has what these need: the scene is wrapped in a `Group` layer over the transition's span, with
   its transform, `motion` samples for blur, opacity, solids and runtime WGSL passes. **Crossfade** needs both sides
   at once: at first the outgoing frame is held under the incoming one (fine up to about half a second), real
   handles come with clip transitions.
2. **Clip transitions, later (16b).** Between two clips on one track and on a clip's start or end (Camtasia's
   model, and for Phase 15), with handles: Crossfade, Slide, Push, Wipe, then GL Transitions. The renderer gets a
   two-input pass: both sides drawn to textures, one shader mixing them.

**Model.** A cut transition is a timeline item at a time, like comments: `{ id, at, type, duration, params }`,
snapped to a cut, moved by ripple edits like everything after it, removed if its cut goes (schema bump, migration
test). Centred on the cut by default. Optional whoosh/impact sound: Phase 17's themes put one on; v1 leaves it to
the user.

**UI.** Its own **Transitions** panel in the left sidebar, not inside Visual Effects: every editor keeps them apart,
they're dropped on a cut rather than a clip, and each tile needs a moving preview. Dragging over the timeline
highlights the nearest cut; a transition shows as a chip across the cut, its edges dragged for the duration,
selected to set its type, duration and options in the properties panel, ⌫ to delete. Added the way effects are
(dragged from its panel, or from the command palette), with no key for a default transition (the user,
2026-12-02); an **Apply to All** button puts the selected one on every cut where all tracks cut together (as Remove
Silences leaves them), not where only one track cuts (the user, 2026-12-02). Agents: `transition_add` (at a time, or every cut in a
range), `transition_set`, `transition_remove`, and `project_describe` lists them.

**First version: a handful.** Zoom, Whip, Flash, Shake, Glitch, Dip, Crossfade (held frame). Each with a duration
(0.2–1 s, defaults about 0.3 s for short-form ones, 0.5 s for Dip and Crossfade) and one or two options
(direction, strength, colour). Gate: each type rendered across a real cut in a Short and a long recording, looked
at frame by frame; preview playback holds its frame rate through a transition; export matches the preview.

**Built (2026-12-02, `feat/text-outline`).** Changed from the above while building:
- A transition is a **clip** (type `transition`, `transition` props: kind, strength, direction, colour) on a
  **Transitions** track (made on top, under the captions), drawing a full-canvas backdrop pass over everything under
  its track, rather than a new timeline item: ripple edits, ⌫, edge drags, undo, copy and the clip's tab came free,
  and no schema bump. It is centred on its cut, a whole number of frames each side.
- Seven: Zoom, Whip, Flash, Shake, Glitch, **Blur** (added), Dip. **Crossfade waits for 16b**: it needs both sides
  of the cut at once, and a held frame looked wrong for anything but a still.
- Agents: `edit.addTransition` (kind, time, duration: the nearest cut) and `edit.transitionToAll` through
  `transaction`; `clip.set` / `clip.remove` for the rest. Tile previews are CSS (two shots, the transition on
  hover), not generated art.
- **On a clip, as Camtasia does** (the user, 2026-12-02, after seeing the first version): a tile dragged onto a
  clip goes on that clip's edge nearest the drop, on its picture only and not its linked clips: hidden effects
  `transition-in` / `transition-out` (kind, duration from the edge, strength, direction, colour), drawn as a teal
  block with a grip inside the clip's start or end, clicked to select it (its fx section), its inner edge dragged
  for its length; it stays on its edge when the clip is trimmed. A double-click (or a drop on no clip) is the
  whole-picture one at the nearest cut. `edit.addTransition` takes `clip` for this.
  At a cut on the clip's track (the user, 2026-12-02): both sides, an Out at the end of the clip before and an In at
  the start of the one after, the same kind and length, drawn as one block across the cut; clicking selects both,
  dragging either's inner edge sizes both, the fx section sets and removes both. The pair isn't stored: it is the
  opposite edges' transitions on two clips that meet.
- **Phase 16's first part is done** (the user, 2026-12-02: "perfect"). Left of its gate: each kind in a Short and a
  long recording, the preview's frame rate through a transition, export matching the preview, by hand. Open: Apply
  to All for clip transitions (every clip edge at a shared cut?).


**16b decided (the user, 2026-12-02, after v0.24.0).** Crossfade, Slide, Push and Wipe first, GL Transitions later:
- **Centred on the cut, from media past it**: the clip before plays on past its out point and the one after starts
  before its in point (after Remove Silences, the pause that was cut); where the file runs out its edge frame is
  held. Nothing on the timeline moves.
- **Both ways, like the seven**: dragged onto a clip, between it and the clip across its cut on that track;
  double-clicked or Apply to All, the whole picture before the cut into the whole picture after it.
- **Audio stays a hard cut**: only the picture blends.
- **Apply to All for clip transitions**: the same pair on every other cut between two clips on that track, one
  undo step.
- Built without a two-input pass: the other side is evaluated at the same time (`evalClip` past a clip's edge) and
  drawn over with opacity, an offset or a crop; the two-input pass comes with GL Transitions.

**16c decided (the user, 2026-12-03): transitions as recipes of primitives, for agents too.** From two DaVinci
Resolve template previews the user recorded (Uppbeat: "Speed Ramp Transitions", "Glitch Transition Blue"):
- **The references.** Speed ramp: the clip slows, then speeds up many times over its last 2–3 frames with motion
  blur along its movement, hard cut at top speed, the next clip starts at that speed and slows over ~0.3–0.6 s.
  Glitch: 0.4–0.8 s peaking at the cut; RGB split (red/cyan), sideways-shifted strips, blocks that grow to the
  cut and shrink after, wavy rows with a colour shift, noise and scanlines; it changes in steps (~12–15 a second),
  not smoothly. Resolve builds these as Fusion compositions saved as macros (`.setting`, packs often `.drfx`),
  their animation tied to the transition's progress: Beacon can't import those (it doesn't run Fusion).
- **A transition is a recipe**: data (JSON) listing primitives, each with a curve over the transition's progress
  (into the cut, peak, out), a seed and a step rate. The kinds there are now become built-in recipes and must look
  exactly as they do. Saved recipes are per user, used from any project.
- **As many primitives as possible, shaders included** (the user): time (speed curve, freeze, reverse; frame
  blending for the blur), move (scale, position, rotation, shake), blur (directional, radial, gaussian), glitch (RGB
  split, strips, blocks/pixelate, row waves, noise, scanlines, colour shift/posterize), light (flash, exposure,
  procedural light leak), combine (cut, crossfade, wipe, masks, slide/push), and two-input shaders ported from
  GL Transitions (MIT, ~80) to WGSL, which brings the two-input pass 16b put off.
- **Agents get the primitives, not raw shader code**: `transition_define` saves a recipe, `frames_sheet` judges it,
  `edit.addTransition` places it. Raw WGSL from agents isn't offered (a bad shader stalls the GPU or breaks export).
- **Tabs in the Transitions panel: Simple, Stylised, Yours** (the user). Simple: Crossfade, Dip, Slide, Push, Wipe,
  Blur. Stylised: Zoom, Whip, Flash, Shake, Glitch, Speed Ramp and the glitch styles. Yours: saved recipes. All
  work in Shorts and long videos; the panel opens on Stylised in a Short, Simple otherwise.
- **Overlay-video transitions (light leaks, film burns as video files) only if an agent needs them** (the user):
  parked until a look can't be drawn by primitives.
- **Most used first, counted on the Mac** (the user, 2026-12-03): Stylised sorted by the user's own use, counted
  locally, nothing sent. Anonymous counts (a weekly batch of which kinds were added, no ids or project details,
  to Better Stack, behind a "Share anonymous usage" setting beside error reports) come once there are enough
  testers to mean something; first used to choose what to build, then perhaps to rank by everyone's use.
- **A saved recipe used in a project is copied into it** (the user, 2026-12-03): the project renders the same on
  another Mac, after an update, or with the saved one changed or deleted.
- **Agents build and change recipes; the app gives a recipe transition the usual length, strength and direction
  controls** (the user, 2026-12-03). A visual recipe editor later, if wanted.
- Order (the user, 2026-12-03: 16c starts before v0.25.0 is cut): then the recipe format, primitives and built-ins remade (identical
  frames), the tabs; then Speed Ramp and glitch styles; then the MCP recipe tools and Yours; GL Transitions ports
  alongside. The user can record more Uppbeat previews as references (uppbeat.io/motion-graphics/category/transitions).

- **16c progress (2026-12-03, `feat/transition-recipes`)**: recipes and the first primitives are in; the eleven kinds
  draw identical frames as built-in recipes; Blocks, VHS, RGB Split and Light Leak added; Simple / Stylised tabs with
  Stylised sorted by the user's own use; transitions data version 2; Speed Ramp (a recipe's `time`: each side on its
  own clock, frame blending). From the user's second batch of Uppbeat references (film leaks and burns, projector
  flow, analogue light leaks, RGB liquid, vertical liquid, glitter ink, whip pan, ripped paper; on their Desktop):
  two more ways for the sides to meet (`reveal`: the incoming shot under the outgoing one, which `on: "leaving"`
  passes cut away; `flicker`), masks (holes, blob, spikes, light wipe) and generators (liquid bands, matte shapes,
  flare), and Ripped Paper, Ink, Burst, Light Sweep, RGB Liquid, Splat, Film Burn, Flicker and Whip Pan; Light Leak
  stronger (an exposure bloom, strips); data version 3. Not attempted: the references' 3D film strips and frames
  sliding past (projector flow, film leaks), the glitter in the ink ones, real paper texture (they're filmed or
  rendered overlays; the two-input pass and an overlay import would get closer). Next: the two-input pass and GL
  Transitions ports, then the MCP recipe tools and Yours.
- **16c, GL Transitions (2026-12-04, decided with the user)**: a hand-picked first batch, not all 467: 22 ports in 11
  families with styles (Cube, Page Curl, Doorway, Iris in Simple; Ripple, Swirl, Warp, Pixelize, Cross Zoom, Grid, TV
  Off in Stylised), credited in About and THIRD_PARTY_NOTICES. The renderer's two-input pass is `PassUse.with`: a
  layer drawn into the pass's texture and read as `other`. A recipe's `combine: "shader"` names a port (`shader: {id,
  params}`), so agents can build on them with the primitives; agents still never write WGSL. Built the same day.
  Next: `transition_define` and Yours (an agent's recipe saved straight into Yours, its preview rendered on save; not
  staged in the AI panel). More ports later if wanted. Saving to Yours is the agent's only (the user, 2026-12-04): no
  Save to Yours button in a transition's tab. Built 2026-12-04: transition_define (+ parts, recipe, yours,
  remove), the Yours tab, a recipe copied into each transition using it; previews are 15 fps palette PNG strips kept in
  the preference (at most 60 saved).
- **16c decided, the user's test (2026-12-03)**: the tile previews (CSS imitations) "don't look very appealing", and
  the references each hold 10–15 variants where Beacon's settings change little. Decided: (1) previews are **real
  renders**: Beacon's own renderer draws each transition between two sample shots into a small looping sprite stored
  with the app (`scripts/transition-previews.ts`), played on hover, so a new transition gets one for free; (2)
  variants are **styles**: one tile per family, a Style menu in its settings (a style is a partial recipe over the
  family's), each style previewed; (3) each family has **its own controls** (a recipe's `knobs`: Ink's start point,
  wobble and softness; Ripped Paper's hole size; Light Leak's size and drift; Glitch's block size and speed…), the
  same for agents. Transitions data version 4 (`style`, `knobs`). Also found by the user's test: whole-picture
  transitions missed a side when tracks cut a frame or two apart (fixed, each track meets at its own cut). Built the
  same day: 45 styles over eight families, knobs on thirteen, previews rendered (2.3 MB of strips beside the view's
  styles.css, loaded as tiles show). Fixed the next session: a transition shown when scrubbing but not playing was two frames long, as the kind
  list re-fitted it between a graphic's cut and the camera's a frame later; near cuts are now one cut and a kind change
  keeps the length.

- **Released in v0.25.0 (2026-12-07)**, 16a–16c. The user, testing it: "a great first take", but the flashier
  references (glitter ink, film leaks and burns, projector flow, paper) look flatter: they are filmed or rendered
  footage, which primitives only imitate.

#### 16d — Overlay transitions (the user, 2026-12-07; planning, waiting on the user's choices)

A transition that plays a short video over the cut (a light leak, a film burn, ink, paper, glitter) and hides the cut
inside it, as the references do. Lifts the earlier "only if an agent needs them" (the user, 2026-12-07: focus on
making the transitions flashier).

- **Today:** no blend modes and no track mattes. Video with transparency already plays (the motion graphics are
  alpha .movs over the camera).
- **How an overlay meets the cut (proposed defaults):** Beacon reads the overlay once (an analysis): whether it is on
  black (drawn with **Screen**, so the black disappears) or transparent (drawn with its **alpha**), and the frame where
  it covers the most, which is put on the cut. A reveal overlay (ink, paper) can also be a **matte**: the next shot
  shows where it has passed. All three are a recipe's new `overlay` combine, so styles, knobs and agents work as now.
- **Decided (the user, 2026-12-07):** overlays come from **the user's own files** (any pack they're licensed for)
  and later **a starter pack in Beacon** (how its footage is made or bought: decided later; built with the user's
  files first). Tested with **free test clips** under permissive licences, never shipped. **Agents use them in
  recipes**: they list the user's overlays and build transitions from them, saved to Yours. Not now: generating
  overlays on demand.
- **Design (2026-12-07, to approve):**
  - **A recipe's `overlay`**: `{ asset, mode: screen | alpha | matte, at }`, `at` the overlay's second that lands
    on the cut (found by the analysis, adjustable). Drawn by a new `overlay` pass whose second picture (`PassUse.with`,
    as the GL ports read the incoming shot) is the overlay video at `at` plus the time from the cut: Screen
    (`1 − (1 − a)(1 − b)`) or alpha-over on the whole picture; `matte` is an `on: "leaving"` pass with `combine:
    reveal`, the outgoing shot cleared where the overlay is bright or opaque.
  - **Files:** the user's overlays live in Beacon's library (Settings' folder, copied in); placed, one is imported
    into the project as a Media Bin asset (so standalone projects carry it and relinking works) and the copied
    recipe points at that asset.
  - **Analysis** (`overlay`, per asset): alpha or not from the stream's pixel format; per frame, mean brightness (on
    black) or coverage (alpha) at a small size; the peak is `at`, the mode Screen or alpha. A preview strip as Yours.
  - **Panel:** Overlays as a family in Yours (each overlay a tile with its preview), Add Overlay… to import files.
  - **Agents:** `transition_overlays` lists them (name, mode, length, peak); a recipe's `overlay` names one, so
    `transition_define` builds on it (an overlay plus zoom, glitch…).
  - **Tests:** core: Screen keeps the picture under black and brightens under light; alpha-over; the matte reveals
    the next shot where the overlay has passed; the analysis finds the peak of a generated test clip; undo; a
    standalone project carries the file. UI flow: import, tile, place.
- **Order:** the overlay pass with Screen and alpha, then the matte, then the library and analysis, then the panel,
  then agents.
- **Built (2026-12-07): the overlay pass** (Screen, alpha, matte, invert; `amount`), a recipe's `overlay` with its
  `assetId` (so Remove Unused Media and copying between projects see it); transitions data version 7. Not on clip
  edge transitions yet (they have no clip to time it from). Then **the analysis and library**: read once when added
  (not a per-project job): mode, peak, length, `speed`; a matte's reveal ends on the cut (the shot going out has
  nothing past its end: found on the Riemann copy, whose second half went black); the overlays a preference
  (`transitionOverlays`) beside each one's Yours transition (`yours-overlay-<id>`); `transition_addOverlay`,
  `transition_removeOverlay`, `transition_overlays`. Then **the panel**: Add Overlay… in Yours (a file picker; its
  transition's tile and preview there like any of Yours). Next: the user's check in the app; then agents designing
  on overlays (a recipe of an overlay plus passes) tried over MCP.
- **Changed by the user's look (2026-12-07):** "why do I have a file picker, why isn't it in the ui if it comes with
  Beacon, why is it in Yours if an agent didn't make it". Decided: Beacon's own overlays are **tiles in Stylised**
  among the others, the user's own in a **Your overlays** section at its end with an Add tile (no button on top; Yours
  is agent-made only); Beacon's pack is **5 overlays generated** on the user's Replicate (not 20), the user choosing;
  the clips **download on first use** (previews ship with the app), as the speech model does. Same day: hosted as
  the `overlays-1` pre-release (never latest: the updater reads the latest release); built-in tiles Ink Bloom and
  Paper Rip beside the shader ones (the user: own tiles, own names; Warm Leak, Glitter Burst and Burnt Film dropped
  on their look, placed ones migrate to Light Leak, Burst and Film Burn, data version 10). Transition tiles A–Z in every tab, with no
  tooltips (the user's call, 2026-12-07); placing one not
  downloaded starts a download job then places it (`TaskEnv.fetchResource`, `ActionContext.resource`); its video in
  the Media Bin is held on the transition (`assetId`, data version 9); overlays only over the whole picture (dropped
  on a clip's edge: the cut there).
- **Test clips (2026-12-07):** five light leaks on black from Mixkit (its free licence; testing only, never shipped
  or committed) in `$BEACON_FIXTURES/overlays-test/`. Still needed: an overlay with alpha and an ink or paper reveal.

#### After 16d — SubQ Savant as a third AI provider (the user, 2026-12-07; decided, not started)

The user has used SubQ's Savant (`subq-savant-1.4`, api.subq.ai/v1, OpenAI-compatible, about $0.10 / $0.50 per 1M
tokens in third-party listings; its Responses API is in preview) and wants it beside OpenAI and Claude. **Decided:
everywhere OpenAI is** (music suggestions, Remove Retakes' judge, B-roll planning, Film Look Auto Tune, motion
graphics), on the user's own SubQ key in Settings › AI; **after overlay transitions**, on its own branch. Found in
its docs (2026-12-07): structured output as OpenAI's; web search is `web_search_preview`; `reasoning.effort` is
low/high/max (no off, no medium); images only as uploaded `file_id`s (`POST /v1/files`), not data URLs; `tool_choice`
not documented; no `[DONE]` in streams; a reasoning item first in `output`. Still to read: its Chat Completions,
rate-limit and pricing pages (blocked to the agent's fetch).

### Phase 17 — Themes (the user, 2026-12-02; after Phase 16)

A theme is a finished look for a short, applied in one go and swapped later, kept editable on the timeline (what
OrionEdits can't do: it hands back an MP4). Its parts, most built already:
- **The Theme object.** One bundle: caption preset, motion graphics Look and Skill, colour (Film Look or a LUT),
  transitions (Phase 16) and where they go, sound-effect set and music mood, zoom and shake rules, and the
  "behind you" word style. `theme.apply` sets each feature's defaults and restyles what's there; another theme
  restyles again; a gallery with before/after previews. Built-in themes are Beacon's own designs, not copies of
  anyone's. Each also ships as an agent skill, so "make this a <theme> short" works from Claude Code.
- **Behind Me.** A toggle on a text or motion graphics clip: Beacon adds the person cut-out (Remove Background's
  matte) of the camera under it as a layer above, so the words sit behind the speaker's head. First check the
  matte's quality and speed on phone footage.
- **Camera shake.** An animation preset (and a theme rule): shakes on cuts and impacts, as Film Look already does
  inside its look.
- **Generators.** What makes a theme automatic: one keyword per phrase chosen by the AI and set big behind the
  speaker ("billboard" words), and full-frame animated background scenes from motion graphics for the cut-out
  person to stand in front of.
- **Later.** Saving and sharing your own themes (a file to import), and learning a creator's style from their
  reels (cut rate, caption style, colour, music) into a theme.

## 14. Risks

| Risk | Mitigation |
|---|---|
| Timeline UI eats the schedule | Automation ships first (Phase 3); canvas-drawn timeline; view-only first (Phase 4); build only actions with real usage |
| `.trec` format changes in a recorder update | `dump-trec` corpus test; reader fails loudly; Beacon's own recorder (Phase 6) |
| Preview/export mismatch | One WGSL source, generated pass manifest, parity golden tests |
| Preview performance on 120 fps / 4K sources | Proxies only in the UI; originals only in export |
| Scope creep | Section 1 is the scope; new work must be a feature folder |
| hance changes break Beacon | Shared `orva-kit` packages are versioned and pinned; parity tests run against them |
| Time spent on the tool instead of videos | Phase 2 go/no-go |

---

## 15. Open questions

- ~~Recording: keep using an existing recorder, or build a native one?~~
  Build one: Phase 6 (decided 2026-10-08).

- ~~Proxy codec and resolution: HEVC 1440p vs. ProRes Proxy?~~ HEVC, half
  size above 1920 px (2026-10-12, `docs/performance.md`).
- ~~Should the transcript feature reuse the `short` skill's word-timing
  pipeline or another transcription engine?~~ Neither: local whisper.cpp
  (Phase 3 decisions, §13).

---

## 16. Backlog (ideas parked, not scheduled)

### Animating effects' settings (the user, 2026-12-04; next, in a new session)

Animating Monitor's Blur (or any effect's slider: Film Look, Blur region…) does nothing today: animations only reach a
clip's prop groups' `animatable` fields (`resolveProps`), effects get their saved `params` as they are
(`effectHook` in `packages/model/src/evaluate.ts`), and Animate turns `clip.set` edits inside a block into its `to`
but not `effect.set`, so the new value covers the whole clip. The only workaround is splitting the clip (a jump, no
ramp).

- **Targets:** an animation can name a clip's effect and one of its params, e.g. `effect.<effect id>.<param>`; the
  registry's validation accepts number and colour params of an effect on that clip (choices like Monitor's Shot or Room
  don't ramp).
- **Evaluation:** effects get each animated param at the frame's media time (`animatedValue`), as props do; audio
  effects' params the same where they are numbers.
- **Animate:** a slider dragged in an effect's section while the playhead is inside a block sets the block's `to`,
  as canvas and property edits do; the effect section shows which of its settings animate.
- **Agents:** `animation_add` takes the same targets (its description says how), so Claude can animate them.
- **Tests:** a core test that Monitor's Blur ramps between two frames (and holds after the block); a UI flow for the
  slider in Animate; undo exactness of the new targets.

Also open from 2026-12-04, waiting on the user's answer: learned shortcuts (removals at launch get no toast; a
shortcut removed for going unused is offered again at once: `offers` in `packages/core/src/learned.ts` never reads
`removed`; or ask before removing instead), and right-click menus right-aligning every shortcut (`item()` in
`packages/desktop/src/bun/menus.ts` writes non-⌘/⌃ keys after the name, which only the menu bar needs).

### Smart zoom from the cursor (the user, 2026-12-03; candidate)

Like Screen Studio's auto zoom: while the user moves about the screen explaining something, Beacon zooms in on the
part they're working in, follows it, and zooms back out when they move on; every zoom can then be adjusted. The parts
are already here: the cursor log (positions, clicks; `docs/formats/trec.md`, the same in `.brec`), the zoom feature
(`zoom_to`), and the `zoom-pass` workflow agents follow by hand today. What's missing is the primitive: one command
(`zoom.auto`) that reads the cursor over a range and places ordinary zoom clips, opened as a review like Remove
Silences, with how close, how long a zoom holds and how calm the following is as its settings. Agents call it instead
of working the zooms out themselves; the result is plain zooms the user can move, trim or delete. Also
*Recording metadata features* below (clicks, focused window).

### Camera and screen layouts (the user, 2026-12-03; candidate)

A take with camera and screen gets layouts to pick from in one click, per section or for the whole video: the face
in a circle bottom left or bottom right, the person a third and the screen two thirds side by side, the camera full
with the screen small, the screen full with no camera. A layout is data (the camera's and screen's frames, the
camera's shape, its border and shadow), applied as ordinary transform, crop and round-corner settings so everything
stays editable, with a short move when the layout changes mid-video. Agents get the same layouts by name. Shorts
(9:16) get their own set: the person on top, the screen below. Others do it: Screen Studio, Loom, and Screendrop
(github.com/fayazara/screendrop: camera layouts, background removal and an MCP server for agents, so it competes
with Beacon directly).

### Motion graphics styles, picked by their previews (the user, 2026-12-16; building on `feat/motion-styles`)

The user keeps motion graphics skills (`~/skills/motion-graphics`: 2D pop, 3D diorama, blue glass; more to come) and
wants to pick one for a motion graphic by seeing it: a button opens a dialog with a row per style, each a short animation
in it with its name (Higgsfield-like), 16:9 and 9:16 toggled. In the MCP too. Decided 2026-12-16:

- **Styles are the skills already in Beacon**: those imported (Settings › AI) and those kept in Beacon Cloud
  (`feat/cloud-skills`, merged into this branch: it missed v0.28). The app says **Style**; the saved field and the
  MCP's `skill` stay (no data change), and `motion.style` takes `style` too.
- **Previews made by AI, once**: a fixed sample brief made in each style and shape by the model in Settings › AI, the
  composition (HTML) kept in Beacon's cache, keyed by the skill's text (a Cloud skill: its `updated`), so an edited
  skill's preview is made again. Played live in the dialog, as Edit Code plays a page: nothing rendered. Each costs a
  Make (about 15¢ OpenAI, 30¢ Claude): the dialog says so and makes them only when asked. The skills' own
  `template/index.html` are 9:16 only, so they aren't the previews.
- **Opened from a button**: the Motion tab's Skill menu becomes a Style button showing the style, opening the dialog;
  new motion graphics take the last style picked, as before. Adding one doesn't open it.
- MCP: `motion.preview` (`style`, `shape`) makes one, `motion.previews` lists the styles with theirs.

Then, seeing it (the user, 2026-12-16): Look and Style side by side were confusing, and the three skills should be
Beacon's own. Decided:

- **Built-in styles**: Blue Glass, 2D Pop, 3D Diorama ship with Beacon (`motion/builtin/*.md`), cleaned copies of the
  user's skills: design only, no client names, paths, approvals or sound/Instagram ids; Firecrawl's orange made
  neutral, Inter for the paid font. `~/skills` untouched. Listed first in the dialog, before the user's.
- **Voxel Burst** (the user, 2026-12-21, from a reference reel): a fourth, its preview's page written by hand and only
  recorded by the script.
- **Their previews shipped made**: `bun scripts/style-previews.ts` makes each in 16:9 and 9:16 on the OpenAI key once
  (6 Makes, about $1) into `motion/builtin/previews.json`, kept with the text they were made from: a changed style
  text makes its preview stale until the script is run again. They play at once, no Make offered.
- **Look and Words removed everywhere**: the tab's Look menu and Words toggle, `motion.looks`, the `motionLook`
  preference and the saved `look`/`timing` (motion v5 migration). The page takes the default Look (Clean, kept for
  Apple's templates) and words come in as said. A style designs the rest.
- **New graphics start with no style** (None) unless one was picked before.
- **A style is a skin over Beacon's engine** (the user, 2026-12-17): a styled Make must build from Beacon's pieces
  (said words as `span.w` with their times, counters as `.count`, the rest as `.in`, the kinds where they fit) and
  style them, never its own word reveal or counter. The preview sample is said aloud (word times), so it shows words
  landing on the voice; the previews' recipe is part of their key, so changing it makes every preview again.
- Renderer check (2026-12-17): Beacon's WebKit renderer (`beacon-html`) runs WebGL2 (three.js) and WebGPU (a device
  made, a canvas drawn). The contract offers WebGL only.

### Send to AI: comments handed to an AI app (the user, 2026-12-15; building on `feat/send-to-ai`)

The user leaves comments in Beacon and wants one button to hand them all to an AI app, choosing which. They run many
at once (several Claude Code sessions, Codex, OpenCode, Grok Build; more harnesses every month). UI copy says "AI",
never "agent". Comments are already the to-do list for agents (the MCP instructions: do one, then `comment_remove`
it), and each change is recorded under the connecting client's name (`server.getClientVersion()?.name`), as Undo
Agents' Last Change and the "who is working" mark (`packages/ui/src/controls/ai-working.tsx`) use.

Ask an Agent (2026-11-03, removed 2026-11-17) listed every session, unlabelled, so the user couldn't tell which was
which; this one lists only sessions that have worked on this project. Its Codex run (commit `99d30cd`: the CLI found
in the usual places or through the login shell, Beacon's MCP server attached for the run, tools approved for that run
only, a read-only sandbox, Cancel) is the starting point for new runs.

Decided (the user, 2026-12-15):
- **The button:** "Send to AI (3)", shown only when the project has comments; the comments at the press are the work.
- **The picker,** on the first press (later presses go straight to the remembered choice; a ▾ beside the button and
  Settings › AI change it; a remembered session that has closed opens the picker again):
  - **Open sessions that have worked on this project:** only MCP connections that called `project_open` on it (every
    session starts its own server whether or not it touches Beacon, so a connection alone says nothing), labelled by
    app, working folder and their last action ("Claude Code · ~/beacon · Removing silences · 4 min ago"). Beacon can't
    push into them: Claude Code's channels still need `--dangerously-load-development-channels` for a custom server
    (research preview, checked 2026-12-15), and other apps take no outside message. So choosing one copies "Do my
    Beacon comments on <project>" to paste there, and says so. Revisit when channels drop the flag.
  - **Start a new run** with an installed AI app: Beacon starts it headless with Beacon's MCP server attached for that
    run and Beacon's tools only (no shell, no files); anything that spends money still asks in Beacon.
- **No catalogue to keep for sessions:** any app with Beacon's MCP set up shows by the name it connects with. Only new
  runs need to know an app's command: a list file in this repo fetched by the app (as `data/broll-models.json`), so a
  new harness needs no release.
- **While it works:** the sent comments show "Claude Code is on it" (a claim, held by the app, not saved), progress in
  the Tasks list with Stop, comments going as each is done; at the end a toast ("4 of 4 done", or "3 done, 1 left").
  "Open in Terminal" resumes that run's session to carry on talking to it.
- **Per-comment assigning:** later, optional (an `assignee` on a comment, which needs a data version bump).

Apps for new runs (checked on the user's Mac 2026-12-15): Claude Code (`claude -p`, `--mcp-config`,
`--strict-mcp-config`, `--allowedTools`, `--session-id`), Codex (`codex exec`, `-c mcp_servers.beacon.…`, proven in
`99d30cd`), OpenCode (`opencode run`, config passed at start: to check), Grok Build (`grok -p`; no flag for an MCP
server, so Beacon must be in its own config: to check). Each first real run asks the user first (it spends tokens).

Real runs (2026-12-15, the user's okay): Claude Code, Codex, OpenCode and Grok Build each did a comment and removed it.
Grok needs `--trust` (it starts a folder's MCP servers only in a trusted folder, and records each folder it trusts in
`~/.grok/trusted_folders.toml`), so its runs share one folder, `ai-runs/grok`: one line there, once. `--tools
search_tool,use_tool` leaves it no shell or files; it can still reach the user's other MCP servers through `use_tool`
(`--permission-mode dontAsk` stopped Beacon's too). Codex has no switch for its shell: a run keeps a read-only one
(it can read files); it ignores the user's Codex config, so none of their other MCP servers. Claude Code's runs have
no built-in tools, OpenCode's only Beacon's. Gemini CLI isn't listed: not installed here to check.

Open: what a comment left undone shows (the app's note as a reply, or the claim just ending).

### Ask AI: prompts as comments, done by Beacon Cloud or the user's own AI (the user, 2026-12-19; on `feat/ask-ai`)

The user wants a way to edit by prompt that isn't a chat: comments already work for them, so a prompt is a comment.
Positioning (2026-12-19): Beacon is "the video editor your AI agent can use"; the MCP route with the user's own AI
stays free, and Beacon Cloud's model behind this prompt is the paid plan for people without a Claude or ChatGPT
subscription or API keys.

Built (v1):
- **The AI button** (sparkle) at the top right of the title bar opens the AI panel in the right column, in place of
  the properties (picking a clip gives them back), in front of any review or tool there, which stays open behind it
  (the user, 2026-12-21). Not floating: the native canvas draws over anything on the page
  that overlaps it (the user's screenshot, 2026-12-20). Beside it while signed in to Beacon Cloud, a **credits ring**
  fills with the credits used (Beacon green; amber past 80%, red at none left) and opens the panel's **Credits** tab
  (plan, used and left, reset date, this month by action, Upgrade or Manage), from Cloud's `/account`. **Ask:** one prompt for the whole video with suggestion chips (Rough cut, Remove silences,
  Captions, Music, Tighten for a Short); Ask AI adds it as a comment over the whole timeline and sends the comments
  as Send to AI does (the remembered AI, or its picker). Comments on one part are left on the timeline as before.
- **History:** `comment.done` (`comment_done`) moves a comment to `doneComments` with who did it (the author of the
  change, an AI app's name; none, the user), when and a `note`; schema 8 (optional list, nothing migrated). The MCP
  instructions, Send to AI's paste and runs now say `comment_done`; `comment_remove` is for deleting. History lists
  them newest first; a click moves the playhead there.

Next:
- **Beacon Cloud as a "Do it with" choice (decided 2026-12-20; built 2026-12-21, the Worker address not deployed):**
  the fix round's recipe is in this repo (`packages/features/src/cloud/edit.ts`): the model answers once, Beacon makes
  it on the open project as one undo step by `beacon-cloud`, each comment `comment.done` with its note. A feature offers
  such an AI through `Feature.aiWorkers`; core runs it as it runs an AI app. Motion graphics are placeholders in that
  step, then made side by side, each its own step. If the words moved while it worked, nothing is changed. The model is
  asked through `POST /mcp/app/ai` (beacon-cloud `web/ask.ts`), which holds credits, asks on Cloud's key and charges the
  real cost. Sent: the comments, what is attached to them, the words and timeline details; never media, paths or the user's memory. Not done, with
  a note naming Beacon's tool: music, sound effects, B-roll, cleaning the voice, bringing back cuts.
- **Everything with Beacon Cloud, no other AI needed (the user, 2026-12-21; to design):** people without Claude or
  ChatGPT get all of Ask AI on credits. Proposed, not decided: Cloud's model works in a loop with Beacon's own tools
  (as Claude Code does over MCP) in place of one answer, with a credit limit per prompt; the one-answer recipe stays for
  what it covers, being quicker and cheaper. Then the paid extras on Cloud's keys, each with its credits shown first:
  music, voice cleaning, B-roll, camera angles.
- **Beacon Cloud Quality (the user, 2026-12-22; built):** a Quality level on the Beacon Cloud account (Fast,
  Balanced, Best), set in Settings › AI › Beacon Cloud or on the web's Account page, used by Ask AI and by edits made
  online. The models behind each are Beacon Cloud's (web/quality.ts): Fast GPT-6.1 Terra, Balanced Gemini 4 Neon, Best
  GPT-6.3 Astra, to be compared on the same rough cuts and changed there with no app release.
- **Animation across pieces (the user, 2026-12-22; to build):** Add Animation Across Clip on pieces of one recording
  next to each other stitches them first (one undo step) and adds one animation across the stitched clip, from the
  first piece's framing straight to what is set at its end: the pieces' own framing differences are dropped (no join
  blocks). And overlapping animation blocks never jump: a later block carries on smoothly from where an earlier one left
  off (before, it jumped to its own progress where the shorter one ended).
- **Comment presets (the user, 2026-12-22; to build):** the clip's right-click menu has Comment Presets ▸ below
  Comment on Clip (on the selected clips, as it does): a preset adds its comment at once; one ending in "…" opens the
  comment box with its text to finish. Edit Presets… at the bottom opens a Comment Presets list in Settings › General
  (add, rename, reorder, delete), kept for every project. Starting list, from the user's most repeated comments: Extend
  this clip by a second; Extend this clip by two seconds; Add a motion graphic here based on what I say; Use a different
  motion graphic style; Zoom in on each one as I mention it; Highlight it as I say it, the text turning black; Change
  this song; Add a sound effect here.
- **Remove Silences and Remove Retakes beside Ask AI (the user, 2026-12-22; left for now):** with Ask AI doing
  everything, their own buttons may not be needed. Decided: the tools stay under the hood (Ask AI and agents cut with
  them). Open: whether the buttons go, Ask AI running them free and locally when asked, and the Edit menu keeping them.
- **Motion graphics drawn by Chrome (the user, 2026-12-22; built):** WebKit's snapshots flatten CSS 3D (perspective,
  rotateY, translateZ: one face left), which Chromium draws; WebGL (three.js) draws in both. So: the user's installed
  Google Chrome draws motion graphics, headless and unseen, without asking; with none, Beacon asks once whether to
  download Chrome for Testing's headless shell (pinned, hash-checked, 106 MB, ~210 MB unpacked; also in Settings ›
  AI); with neither, WebKit draws and Make and Revise are told to build 3D with three.js, never CSS 3D. Graphics
  already made stay as drawn until Draw Again or Revise. Beacon Cloud keeps drawing with Chromium. The Motion tab
  loses Edit Code… and its folder button (agents keep motion_code); prices leave Settings' model choices.
- **Rough cut the Media Bin (the user, 2026-12-21; built):** for people with no Claude or ChatGPT: Ask Beacon Cloud
  with nothing on the timeline lays out the Media Bin's footage in the order it was recorded (file times; audio left
  out), transcribes it on the Mac, then does the prompt over all of it. Next: footage with no speech placed by what is
  said; a credit estimate before a long shoot.
- **Local memory in Beacon Cloud (the user, 2026-12-21; another time):** the habits in Settings › Memory used by Cloud too,
  both Ask AI in the app and edits made online. Today none is sent; it's the user's own writing, so say so where it's
  turned on.
- **First real prompt (2026-12-21, the server code run locally, a 1.9 s recording with no speech):** right answer, look
  applied, music left with its note; 20 s, 5 cents, 3 credits, nearly all of it the model's reasoning (2,692 of 2,796
  tokens). Still to try: a recording with speech, and less reasoning.
- **Files on a prompt (the user, 2026-12-21; built):** scripts, notes and screenshots attached to Ask AI's prompt, kept
  in the project's `attachments` folder and on the comment (`files`, schema 9), read by agents with `comment_files` and
  sent to Beacon Cloud. Next: on timeline comments too; PDF and Word. A copy stays when its comment is deleted, so undo
  brings it back.
- **The cloud worker on the same recipe:** it keeps its own copy (`worker/cloud-fix.ts` and its parts) until a release
  has this one.
- **Undo this** on a History row: revert that comment's step when nothing later depends on it (needs the step's id
  on the done comment).
- Ties in with Watching comments (`feat/watch-comments`): a watching session marks each comment done the same way.
- Open: a done comment shown faded on the timeline, or only in History.
- **Credits as the panel's third tab, not a menu (the user, 2026-12-21):** the ring does what the sparkle does: it
  opens the same right-column panel, on Credits, and becomes that tab, joined to the panel as the sparkle is; the
  sparkle opens Ask. Nothing floats over the panel. Credits keeps what the menu has: plan, used and left, reset date, by
  action, a full-width green Upgrade (the web app's upgrade page; Manage Plan on Pro) and Sign Out under it.
- **What Ask AI can do (answered 2026-12-21):** it hands the prompt, as a comment, to the user's AI app, which edits
  with the whole Beacon MCP: effects, captions, B-roll, music, settings, anything a tool does. Beacon Cloud as "Do it
  with" (above) is narrower: the fix round's `FixAnswer` (cuts, motion, look, captions, voice, zooms, transitions,
  music, sounds); widening it means a tool loop on Cloud's model, not one answer.

### Auto-normalize loudness always on for new projects (the user, 2026-12-21; small)
The user never unticks it. New projects get it on with no box in New Project; it stays in Settings › Project (and a
clip's audio properties) for the rare project that wants it off (music only, audio already mastered).

### Usage reports: which features people use (the user, 2026-12-21; built on `feat/ask-ai`, not sending yet)
To know what to cut. Counts only, once a day, to Better Stack through the error reports' own sender and redactor:
each command, action, panel item and MCP tool by id with how many times, split into clicks and agent calls (a feature
only agents use isn't unused), plus version and channel. No names, paths, prompts or text. Release builds only; off in
Settings › General with error reports' switch beside it, and said on the first-run notice. Counted in the app where
commands already run (`ProjectStore`, actions, the MCP server), kept in the config folder until sent. Decide cuts
after a few months of beta users, not from the first weeks.
Built: `UsageCounts` (core) counts each command, transaction step and script in `LocalCore` by id, the user's and
agents' apart and agents by app (a drag once, dry runs never), into `usage-reports/<day>.json` (added to, not
overwritten: an agent's own core counts there too); off deletes it. The app sends finished days to Better Stack Logs
(`usage-reports.ts`), one notice with error reports' and a switch in Settings › General. **Waiting on the user:** a
Better Stack Logs source; its ingesting host and token go in `USAGE_SOURCE`, and until then nothing is sent.


### Cheaper video and image models: Yir and BeatAPI, routed by price (the user, 2026-12-21; candidate, one to two days)
Replicate costs several times what two gateways charge for the same models: Yir (yir.ai, images and video, already
routes each job to its cheapest provider with failover; MiniMax H3 768p $0.0075/s against MiniMax's $0.08/s) and
BeatAPI (beatapi.io, video and image models plus text models, music, speech and sound effects on one key). Both publish
prices a program can read: Yir a Markdown page per model (`yir.ai/models/<slug>.md`) and a quote in its SDK, BeatAPI
each capability's price with no key (Inspect) and `POST /v1/price-comparisons`.
- **Prices checked centrally**: a scheduled job on the Beacon Cloud Worker reads both every few hours and publishes one
  models file, each model with its price at each provider; the app reads it as it reads `data/broll-models.json` now.
- **A router**: B-roll (and angles, image work) goes to the cheapest provider for the model, the other on failure;
  Replicate kept as the last fallback or dropped.
- **Beacon Cloud uses both**, through the router. **Your own key** (Settings › AI) offers one: BeatAPI, as its key also
  covers motion graphics' text model and music.
- **Credits stay fixed**: each action's credit cost from a ceiling price, so the numbers customers see don't move with
  daily prices; lowered on purpose when costs fall for good (B-roll and angles likely cheaper, worth saying).
- First a short trial on real B-roll prompts (quality, speed, failures) before switching: both resell through smaller
  providers, so reliability, content rules and what happens to prompts and images are less clear than with Replicate.

### Agents' feedback on Beacon's tools (the user, 2026-12-02; candidate, about a day)

Firecrawl's MCP (`~/fc/firecrawl-mcp-server`, `src/alexandria-feedback.ts`) asks the agent, not the user, how a
result served its task: `firecrawl_search_feedback` and `firecrawl_feedback` take a rating, the agent's objective,
and above all what it needed and didn't get (`missingContent`), aggregated across teams to decide what to build.
The pointer travels with the data: each result carries a `feedbackTool` block (the tool, when to call it, the
arguments to fill), so the agent is asked when it knows the answer. A refund (1 credit, capped daily) is the
incentive; an env variable unregisters the tools; fields are short and capped, never raw output.

For Beacon, alongside `scripts/agent-gaps.ts` (what agents did; this adds why, and what was missing):
- **One deferred tool, `feedback`**: `rating` (good, partial, bad), `objective`, `missing` ([{need, workaround}]),
  `toolIssues` ([{tool, issue: wrong result | confusing | slow | error | missing option, why}]), all capped. Its
  description says never to include transcript text, client names or file paths.
- **Local first**: saved as JSON lines in Beacon's config folder with the client's name, Beacon's version and the
  time; `agent-gaps.ts` reports it. Sending it to Orva only later, for beta testers: opt-in in Settings, showing
  what would be sent.
- **No refund to offer, so timing does the work**: once per task, not per call. The `feedbackTool` pointer goes on
  replies at natural ends (an export done, a review applied) and on tool errors ("if this blocked you, say what you
  needed"), and one line in the server's instructions: when a task is done, call `feedback` once.
- Not MCP elicitation (a form asking the user mid-session): it interrupts.
- **Gate**: two weeks of the user's own sessions show whether agents call it unprompted and whether what they say
  is useful, before beta testers get it.


### A headless Beacon CLI for cloud agents (the user, 2026-11-26; built on `feat/cli`, Linux)
Cloud agents, given the assets, make or edit a `.beproj` without the app, on macOS, Linux or Windows. Hand-written
`project.json` is fragile: absolute asset paths, `derived` media facts Beacon measured, ticks rather than seconds,
strict feature props, `schemaVersion`. So a CLI runs the same commands the MCP tools do, and `ProjectStore` writes a
valid project; the rules can't drift from the app's.
- **Same repo**, in `packages/mcp` (the MCP server is the CLI): it is the model, features and commands at one version with the app; a project it
  writes opens in the Beacon of that version. Shipped as `bun build --compile` binaries (linux-x64/arm64,
  windows-x64, darwin-arm64) or an npm package. The repo is private and FSL: a compiled binary carries readable JS,
  so publishing it publishes the source.
- **Pure TypeScript, no engine**: the registry and commands load without it (the engine is loaded lazily, as
  `fontFamilies` does); anything that needs it (text layout, fonts, probing, renders, motion graphics' WebKit) errors
  clearly or takes its answer as input.
- **Media facts as input**: `derived.media` from the agent's ffprobe (or the CLI runs one it finds, an exception to
  "nothing runs tools from PATH" for the CLI alone); a transcript passed in (Whisper JSON / word timings) for rough
  cuts and captions.
- **Paths relative to the project**, and Beacon on opening relinks what it can't find, fills missing `derived` data,
  and starts transcripts. To check first: what Beacon does today with a missing `derived`.
- First step, cheaper: publish the JSON Schema (`z.toJSONSchema`) and a `beacon validate` an agent runs on JSON it
  wrote by hand.
- Later: renders on Linux need the engine there (wgpu and FFmpeg port; beacon-html is WebKit, macOS only).
- **Spike (2026-11-26).** The registry, `ProjectStore` and commands run outside the app with no engine: `asset.add`
  then `asset.place` made linked video and audio clips that pass `registry.validate`. `bun build --compile` makes
  ~95 MB binaries for linux-x64 and windows-x64 of that, and of the whole MCP server (`packages/mcp/src/main.ts`):
  the engine is opened only when a call needs it. Not yet run on Linux (Docker via Colima is installed, not
  stored relative to it (schema 2). **Run on Linux the same day** (Debian bookworm, arm64, in Colima): the compiled
  MCP server answered `initialize`, and `project_create` (standalone), `media_import` (ffprobe from apt, through
  `BEACON_TOOLS_DIR=/usr/bin`) and `timeline_rippleDelete` worked; the project opened on the Mac (its media
  `media/clip.mp4`, relative), passed `registry.validate` and drew a frame. `frame_at` there failed on the missing
  engine, its message naming `bun run build:engine` rather than "needs the Beacon app".
- **Built on `feat/cli` (2026-11-26):** `beacon` is the MCP server (`packages/mcp/src/main.ts`) with
  `validate <dir>`, `--version` and `--help` in front; no arguments (or `mcp`) serves as the app's beacon-mcp
  always did. `scripts/build-cli.ts` makes `beacon-linux-{x64,arm64}.tar.gz`; release.yml's `linux` job builds
  them, runs `scripts/check-cli.ts` on the x64 one (create standalone, import with apt's ffmpeg, cut, describe, a
  frame refused, validate), and the release publishes them. Away from a Mac, ffmpeg and ffprobe come from PATH
  (or `BEACON_TOOLS_DIR`), and the engine and Beacon's other tools fail with "needs Beacon's engine, which runs
  only in the Beacon app on a Mac". Opening a project measures media it lists but never measured (no
  `derived`, or no fingerprint), as an import would, with nothing to undo. `beacon://docs/cloud` says what works
  where; the server's instructions point to it away from a Mac.
- **Later:** Windows (asset paths must start with `/` today, and nothing tests it there); transcripts passed in
  (or made on the server) so rough cuts and captions work in the cloud; renders on Linux.
- **Renders on Linux, spike (2026-12-01, `spike/linux-engine`).** For Beacon Cloud (a hosted Beacon editing uploads on Linux workers): the engine built in
  `docker/linux-engine` (Debian trixie, arm64 in Colima, 8 vCPU; Debian's FFmpeg 7.1 through
  `BEACON_FFMPEG_LIB`/`_INCLUDE`), and `scripts/linux-export-spike.ts` drove the MCP server from source over
  stdio (`BEACON_WORKER_PATH` set): a standalone project, a 20 s 1080p clip imported, Film Look, an H.264
  export. What it took: VideoToolbox in `shim.c` and CoreVideo in `beacon-decode` behind `__APPLE__` /
  `target_os` (frames always come from libavcodec there); stand-ins in `beacon-render/src/linux/` for cursor
  art (the recording's bitmap), zero-copy surfaces (none), the native encoder (an error: export goes through
  ffmpeg) and Remove Background's matte (an error); the `CAMetalLayer` preview macOS only; `render.ts`
  encoding with libx264/libx265/prores_ks off a Mac. Results, against the Mac (M5 Pro):
  - Plain export: 10.8 s for the 20 s clip (about 2× real time) on llvmpipe (software Vulkan), CPU only.
  - Film Look: 163 s (8× slower than real time) against the Mac's 2.6–4.2 s. The software GPU is the cost:
    a server exporting with Film Look needs a real GPU (Vulkan), or the look is dropped there.
  - The frames match the Mac's (PSNR 53 dB over the clip, the encoders' difference).
  - Not done: text (`linux/text.rs` errors, so captions and callouts fail; cosmic-text next), whisper.cpp
    for Linux in `build-tools.ts`, Beacon's own LGPL FFmpeg for Linux, `.trec` media (beacon-ffi's cdylib
    isn't built for Linux), a GPU run, x86.

### Beacon Cloud: hosted editing on Linux workers (the user, 2026-12-01; spike on Modal working 2026-12-08)
A hosted service, invite-only at first: a user uploads raw recordings (or a Google Drive / Dropbox link), picks
a preset ("Talking head"; "Screen + camera" later), and is emailed a link to the edited video. Later, comments
in a web UI that an agent works through, as comments in the app are today. Payments, templates, social
publishing and mobile apps are out of scope for the first stage.
- **Stage 1 scope (the user's brief):** magic-link sign-in with invite codes; resumable uploads up to ~10 GB
  straight to object storage by signed URL; a job list (queued, processing, done, failed); the pipeline
  (transcribe, remove silences and retakes, captions, clean sound, Film Look, H.264 1080p); an email with an
  expiring link; files deleted after 14 days; per-user monthly limits (videos, minutes) and maximum size and
  length; an admin page (users, jobs, time and estimated API cost per job); and, for pricing, every job's input
  length, processing time, CPU/GPU and each API's cost logged. Deliverables: code, a deploy README, and a report
  on 10, 30 and ~55-minute test runs (the user's past projects' raw takes, on copies).
- **Shape (decided 2026-12-01):** the worker is a Docker image (the `beacon` CLI, the engine, FFmpeg,
  whisper.cpp and its model), one job per container, scaled by adding containers. The engine is ported to
  Linux natively; WASM only if editing in the browser with no server is ever wanted (a web editor can be
  `packages/ui` over a remote core first, as `scripts/ui-harness` already serves it). The web app, storage and
  queue can live on Cloudflare (Workers, R2 for free downloads, Queues); the service's code goes in its own
  private repo (`beacon-cloud`), pinning a Beacon release, and the port stays here.
- **Signing in from the app (the user, 2026-12-12; built):** Settings › AI has Beacon Cloud and Your Keys (BYOK)
  tabs. Beacon Cloud signs in through the browser with the remote MCP's OAuth (Google, then a Sign In page for scope
  `app`, answered on a port of this Mac, PKCE), keeps the tokens in the Keychain (`beacon-cloud-sign-in`, refreshed),
  then shows who, the plan and credits left, and each edit's latest version, a click opening it on
  app.beaconedit.com. The Worker serves the app's calls under `/desktop/*` to tokens of scope `app` only, as `/api/*`
  serves the web app's session. The beta's access token in Your Keys still works when nobody is signed in.
- **Hosting (decided 2026-12-07): Modal**, one GPU container per job, billed by the second, nothing when idle,
  parallel jobs as parallel calls. Compared from the providers' pages that day, all near $1 an hour for an L4 with
  4 CPUs and 16 GB: Modal ($1.06, starts in seconds, $30 a month free), Cloud Run jobs ($1.05, ~5 s starts, but
  no Vulkan without installing the driver's libraries in the image), AWS Batch on `g6.xlarge` ($1.02 in London,
  Vulkan certain, 5–15 min starts from zero). Hetzner's GPU servers (GEX45, €0.34/h or €214/month) charge a €209
  setup fee per server: only as one always-on worker. Lambda and Fargate have no GPU; RunPod serverless had no
  Vulkan driver. The image is the same Docker image anywhere, so the host can change.
- **Transcription (decided 2026-12-07):** whisper.cpp with CUDA in the image, the app's version and model, not a
  cloud API: the same word timings as the app, so cuts match, for about a cent per 20 minutes.
- **Measured on Modal (2026-12-07/08, L4, 4 CPUs; `docker/modal/spike.py`):** Vulkan sees the L4 with no
  setup (Modal mounts NVIDIA's graphics libraries and ICD), NVENC is there. The 20 s clip: Film Look 9.4 s
  (163 s on CPU). A 20-minute 4K HEVC camera take to 1080p with Film Look: 732 s, then 461 s once 4K sources
  in a 1080p export are decoded at half size off a Mac (`decode_factor`): about $0.14, so ~$0.40 per hour of
  video. Per minute of 4K, after that: decode 3–5 s, upload 2 s, draw and read back 11–14 s (the next cost; Film
  Look itself adds nothing measurable). NVENC instead of x264 changed nothing on time (the encoder isn't the
  limit) but makes smaller files and frees the CPUs; `BEACON_ENCODE_CPU=1` forces x264. The take's 20-minute
  microphone through Beacon's transcript job: 33 s, 1,128 words (the M5 Pro: 24 s, 1,132 words). Image build:
  ~4 min for the CUDA and whisper.cpp layer, cached; Beacon's own layer ~1.5 min when its code changes.
- **Next speed-ups:** convert to YUV on the GPU and read back less (or hand frames to NVENC on the GPU);
  NVDEC decoding into Vulkan, as VideoToolbox feeds Metal on the Mac.
- **Order:** ~~the GPU export test → whisper.cpp on Linux~~ (done in the spike) → ~~captions on Linux~~ (cosmic-text and tiny-skia, 2026-12-10)
  → Beacon's LGPL FFmpeg for Linux and `.trec` on Linux → `beacon-cloud`: auth, uploads, queue,
  worker, email, limits, admin, metrics → the three-video report.
- **Beacon changes it needs:** API usage (tokens, audio minutes, Auphonic credits) returned by the jobs that
  call OpenAI or Auphonic, so a job's cost is measured rather than guessed; presets as files.

**The cloud agent, slice 2 (the user, 2026-12-08: "should it use an LLM?" yes, for judgement).** Slice 1 uses no
language model, only Whisper for the transcript. Decided shape: the fixed recipe stays underneath (transcribe, silences,
look, export) and is what a job delivers when the model fails; a model does what needs judgement: retakes and false
starts (keep the last full take), the user's instructions from `cloud_submit`, music chosen for the content. It drives
Beacon's own MCP tools (`worker/pipeline.ts` is already an MCP client) and follows the user's memory. A job returns the
`.beproj` with the MP4, so the edit opens in Beacon to review and undo (agents prepare, the user applies). Model by
bake-off first: one of the user's takes, the same instructions, OpenAI against SubQ Savant 1.4 (OpenAI-compatible, so
one agent loop serves both; the user, 2026-12-08: OpenAI rather than Claude, Beacon's default provider already); compared on retakes caught against the user's own cut, time, tokens and cost (estimate $1-5 a
20-minute video on a top model). Keys: the user's own, passed per job like Epidemic's, until Beacon provides them.
Cheapest step before the agent: Beacon's Remove Retakes (its judge is already an AI call) as a recipe step.
Done 2026-12-08: retakes in the recipe, judged by OpenAI on the user's key (live: 4 groups judged, 90 s → 33.8 s).
**Bake-off, first run (2026-12-08, `beacon-cloud/eval/bakeoff.py`):** one long video (5 takes, 2,551 words; the finished
video 1,139 words), each model given the script, the rough-cut skill's rules and the takes' words in one call, graded by
word alignment with the finished video's transcript. Keeping everything: F1 0.60. gpt-5-mini 0.65. **gpt-6.1-sol 0.92
twice** (precision 0.94, recall 0.90-0.91; about 60 s, 7.8k tokens in, 4k out). SubQ Savant 1.4: 0.89 once (precision
0.93, recall 0.86; 288 s, 36.5k reasoning tokens out), timed out after 20 minutes the second time. Leaning gpt-6.1-sol;
still to try: more videos, Savant's reasoning effort low, and the edit applied in Beacon (cuts on word edges) and watched.
Same day: gpt-6.2-sol 0.87, 0.85 (worse than 6.1). **Gemini 4 Neon (OpenRouter) 0.96 twice, the same edit both times**
(precision 0.95, recall 0.97; about 320 s, 46k tokens, $0.58 a run). The user picked gpt-6.1-sol before Gemini ran:
the choice between them (Gemini closer to the user's cut, gpt-6.1-sol 5x faster and cheaper) is the user's.
**Decided (the user, 2026-12-08): Gemini 4 Neon.** On Google's Flex tier (half price, may queue; OpenRouter
`provider.order: ["google-ai-studio/flex"]`): 0.955, 206 s, $0.27 a video. Cloud jobs run unattended, so Flex suits them.
**Projects sent whole (the user, 2026-12-08), built:** a standalone `.beproj` goes up whole and is edited in place;
the edit comes back as `<name>_cloud.beproj` beside it (project.json only, its media paths into the original), so the
user's own project never clashes with it. Uploads are kept by SHA-256 per account (sent once); a job's files and uploads
unused for 14 days are deleted daily. Not yet: music on a whole project (its file would only be in the cloud's copy),
projects with media outside their folder, a Beacon in the cloud older than the user's (it must read their project's
data versions).
**Web app (the user, 2026-12-08), first version built (`beacon-cloud/web`, React + Vite, agent-harness):** send a
`.beproj` folder from the browser (hashed there, files already up skipped), follow jobs, scrub and download the result,
time-stamped comments (the service keeps them on the job). Runs locally with no login: its Bun server reads the token and
keys from the Keychain where Beacon keeps them, so nothing is pasted. Next: `cloud_download` turning the comments into
Beacon comments in the `_cloud` project; then hosted on Cloudflare with **Sign in with Google**, and the Beacon app
linked to that account (sign in once in the app, through the browser, so its token and the cloud's account are one: no
key copied anywhere).
**Fix rounds, built (2026-12-09):** open comments sent back make the next version (v2, v3…) from the last one's edited
project on the same files; Gemini acts on them by cutting (not yet restoring what an earlier round cut) and each is
resolved with what was done. The result email links the edit's page in the web app, not the file. **Hosting decided
(the user, 2026-12-09): app.beaconedit.com**, its own Worker beside the site (beaconedit.com/cloud stays the marketing
page), deployed together with Sign in with Google, not before: today's app has no login and reads the token from the
Mac's Keychain.
**Motion graphics in the cloud, built (2026-12-09):** pages drawn by headless Chromium off a Mac (html-chromium.ts),
open stand-in fonts by name in the worker image; fix rounds make them (motion_add + motion_make). **Gemini as a motion
graphics maker** (through OpenRouter, Settings › AI › Made by), **bake-off** on four kinds (title, number, list, lower
third): Gemini's designs richer (badges, icons, cards, a logo), OpenAI's (gpt-6.1-sol) plainer; Gemini $0.22-0.41 and
78-193 s a Make on the standard tier against OpenAI's $0.03-0.09 and 37-52 s. The user to judge the looks
(scratchpad sheet); OpenAI stays the default until then. **Decided (the user, 2026-12-09):** Gemini for Beacon Cloud's
AI where it can (locally the user picks); the Cloud panel lives in Settings; **Settings › AI has two tabs, Beacon
Cloud first, then Your Keys (BYOK)**, Cloud "coming soon" linking to beaconedit.com/cloud/ for now, pushed as much as
possible; opened to add a key, AI shows Your Keys.
**Credits (the user, 2026-12-09), first iteration built; design in `beacon-cloud/docs/credits.md`:** one currency
priced per action from its real cost (the edit by minutes of footage; motion graphics, B-roll, music, sound effects per
item, since their costs don't follow footage), held then settled, a server-side price list the apps estimate from.
While testing every account is unlimited and every version is metered (credits by action and the real cost), so plan
sizes and the B-roll and music prices come from data. Web app: a credits pill, Account, estimates in New edit and on
the fix button, Credits in Info. Music and sound effects wait on the Epidemic Sound partner program (the user).
**Hosted, accounts and payments (2026-12-10), built and live at app.beaconedit.com:** Sign in with Google in the Worker
(an allowlist while testing); plans and top-ups on Stripe (test mode, `beacon-cloud/billing.py`), an Upgrade page, the
menu's credits as used / left; Your account with a profile (a name you set over Google's), how you sign in, plan and
usage (prices moved to Upgrade); a test onboarding screen (get Beacon, connect an agent to the remote MCP, connect
Cloud in the app). **Still to do (the user, 2026-12-10):** sign-in with an emailed link (a magic link, no password)
beside Google, the user to decide when; accounts per person on Modal (each signed-in person their own edits and
credits, not one shared token); the remote MCP (`mcp.beaconedit.com`: v1 Cloud jobs as tools behind OAuth backed by
Google sign-in, v2 live editing sessions); the Mac app signing in to Cloud (device link) for onboarding's step 3;
holding credits and refusing an edit past them; new accounts opening on onboarding.
**Later, its own phase: cloud projects (the user, 2026-12-08).** Watch and edit on a phone: the project's media kept in
the cloud while the project is in use (deleted some time after its last use, a quota per account), 720p proxies made
there for phones, the project.json edited there and synced to the Mac as `_cloud`, exports from the originals, and a
web or phone editor. Long-term storage in an S3-compatible bucket (R2: cheap, no download fees; Modal can mount it)
rather than the Modal Volume, revisiting "Modal only" for storage alone.

### Permissions made easier (the user, 2026-11-27; candidate)

- **Drag Beacon into the list.** When a permission is off, open System Settings on its page (done: Record's
  Open System Settings) and float a small panel beside it with Beacon's icon to drag into the list, as some
  Mac apps do (the panel follows System Settings' window and leaves once the switch is on).
- **Quit & Reopen doesn't reopen Beacon** (the user, 2026-11-27): after a privacy switch, macOS's Quit &
  Reopen quits Beacon (the quit log shows it closing in milliseconds) but never starts it again. Unproven
  cause: Beacon is two processes (Electrobun's `launcher` and the `bun` main process it starts), and macOS
  may watch the one it asked to quit. To find out: quit the installed app with the same Apple Event and
  watch which process goes when. Whatever the cause, Beacon can offer its own Relaunch once a switch turns
  on (it reads the permissions without prompting), so nobody depends on macOS's button.

**Beta readiness (the user, 2026-12-02: "I want more people to try it"; Themes on hold).** Decided:
- **Relaunch after Screen Recording is turned on**: Beacon notices the switch and offers a Relaunch button (open
  projects saved and reopened), never relaunching by itself. The drag-into-the-list panel above waits until a tester
  gets stuck there.
- **Help › Send Feedback…**: a message to Better Stack, beside the error reports (sent even with error reports off,
  as the tester chose to), with the diagnostics report (on, what's sent can be seen), an optional reply email, and an
  optional screenshot of the window (off: it can show their footage). The screenshot was removed 2026-12-03 (the user):
  Better Stack drops Sentry attachments; it can come back with Beacon's own storage (Beacon Cloud).
- No fresh-Mac checklist for now.

### B-roll's models from a list in this repo (the user, 2026-12-12; built)
B-roll stays, on Replicate; what goes stale is the video models, not the planning. The models are
`data/broll-models.json` (`data/README.md` says how to edit it), read from GitHub's `main` at launch and every six
hours, cached for offline launches, the released file built in: a model added, repriced or made the default is an
edit (or a contributor's pull request) to that file, no release. One default; the list checked each quarter or when a
big model lands. No Higgsfield or other partner for now: an agent can use their MCP and import the clips; in Beacon
Cloud Orva picks the model behind credits.

### Exporting a selected still as a picture (the user, 2026-12-14; built for 0.27.0)
⌘E with only stills selected (clip types with the `still` trait: images, text callouts, held frames) offers PNG, JPEG
and WebP instead of video. The default is the clips alone (the user's choice), cut to what they draw with transparency
around; JPEG is flattened over the project's background. The frame is the middle of their span. Encoded with Bun.Image
(Beacon's FFmpeg has no JPEG or WebP encoder), cut and un-premultiplied in `@beacon/render`'s `writeStill`.

### Fonts: Inter shipped, Google Fonts on demand (the user, 2026-12-14; built)
Beacon reads the Mac's installed fonts and ships Inter and Instrument Serif. Any Google Fonts family can be used by
name: the list is `data/google-fonts.json` in this repo (made from google/fonts by `scripts/google-fonts.ts`, a weekly
workflow opening a pull request; read from GitHub daily, built in as released), so no API key is in the app. A family
is downloaded quietly when previewed, picked or named by a project made elsewhere (also on Beacon Cloud), checked
against google/fonts' git blob hash, kept in the cache's `fonts`; the project keeps only the name, so nothing in its
format changed. The menus show Featured (about 10, in the list file) and Google Fonts, names in their own face (Google's
subset of the name). Motion graphics embed Beacon's and downloaded Google fonts their CSS names. The Weight menu
previews each weight on the canvas, as Font does. Not bundled: 20 fonts would add 15–30 MB and still miss the 21st.

### Beacon's user docs bundled into the MCP server (the user, 2026-12-03; when an agent without web access needs them)

The server's instructions point agents at https://beaconedit.com/llms.txt for questions about using Beacon (added
2026-12-03, `feat/beta-ready`). Agents that can't fetch web pages don't get them: bundle the site's Markdown docs as
resources (`beacon://docs/help/<page>`), copied from `beacon-site` at build time so they match the app's version and
work offline. Not before an agent is seen failing for want of them.

### The AI panel by use (the user, 2026-12-21)

Remove Silences and Remove Retakes stay, though the user leaves both to agents: customers expect them, they need no AI
account, and agents can open their reviews. The panel lists what is used most first instead.

### Send to AI: Claude, ChatGPT or copy (the user, 2026-12-21)
"We can't have every single harness": background runs are Claude Code and Codex only, named Claude and ChatGPT in the
picker, each shown when installed. Everything else gets one Copy for an open session, in place of the list of sessions
that worked on the project. The last choice is still used on the next press. Run with Beacon Cloud joins them once it
can do comments on the open project (today it uploads and gives back a separate copy).

### Camera Angles and B-roll share their models (the user, 2026-12-21)
One list (`data/broll-models.json`) in both menus; Wan 3.0 joined it. Seedance 2.5 stays the default for angles and the
only one given the take itself. The others take Wan's route: a still from the new angle, animated at 720p, lip-synced,
upscaled. The start picture's input is found in the model's live schema (`first_frame_image`, `start_image`, `image`,
`images`), so a model added to the list works in both with no release. Still to do: a real angle from each of Veo,
Seedance 2.0, FLUX 3, Kling 3.0 and 4.0 and HappyWan, judged by the user (their Replicate account; ask first).

### New habits to accept, said in Settings (the user, 2026-12-21)
A habit an agent proposes waits in Settings › Memory, below everything, so it was missed. The sidebar's Memory now says
"N new" while any wait, and they lead the page.

### Reveal in Timeline (the user, 2026-12-21)

The Media Bin menu's Select on Timeline selected without scrolling; it now goes to the clips too.

### Rename a clip (the user, 2026-12-21)

Rename… in the clip menu gives one clip its own name on the timeline (prop group `name`, feature `labels` v2); the
media keeps its own, renamed in the Media Bin.

### Read a file's transcript (the user, 2026-12-21)

A Transcript tab in the Media Bin preview (its double-click), and Show Transcript in a clip's menu: a double-click on
the timeline is taken by groups, volume points and animations. Times are the file's, cut parts included. Read only;
correcting words, and a transcript of the finished edit, are later.

### Auphonic is Clean Audio, an AI tool (the user, 2026-12-21)

Named for what it does, in the AI panel rather than Audio Effects; Auphonic is named only at its key in Settings, since
Beacon Cloud is to do the cleaning for those signed in (not built: the cloud cleans only within a whole edit).
Voice, a built-in choice with three settings (noise, even out, loudness), needs no preset; Save as Preset… adds one to
the account. Before Beacon Cloud takes this Beacon, its `worker/cloud-extras.ts` must know a cleaned file by
"(cleaned)" as well as "(Auphonic)".
Command ids stay (`auphonic.*`, `audio.clean`), as does the item id `audio:auphonic`, which uses and learned shortcuts
are kept by.

### No prices in the app (the user, 2026-12-21)

With Beacon Cloud's credits, the app shows no dollars or cents on buttons, menus, takes or messages. The limit per
generation in Settings › AI stays (a cap the user sets, still in dollars, on their own keys), and so do the estimates
agents read over MCP, so they can ask before spending.

### Relight the camera after the take (the user, 2026-11-04; a future feature)
The camera's light changed after recording: a key moved to the side, warmer or
cooler, brighter on a dull UK evening, or matched to a generated angle or a
B-roll shot. Beeble's relighting models (SwitchLight 3, 3D Relight, SwitchX
2: per frame, masks to protect areas) are the lead, through its API
(developer.beeble.ai), with the user's own key as Replicate's and Epidemic's
are. To find out first: the API's price per second, whether it takes a short
range and a lighting setup in words or a reference picture, how long it takes,
and whether the face and lips stay true. A spike with the user's go-ahead
before any paid call, then a plan.

### Camera angles as good as Seedance on cheaper models (the user, 2026-11-11; to try)
Wan 3.0 and MiniMax H3 accept what Seedance 2.5 declines but look worse, and others get close with them. What
Seedance does that they don't, and how each could be closed, cheapest first (prices Replicate's, 2026-11-11):
1. **Lips to the voice, as a second pass.** The biggest gap. The Wan angle (silent) and the take's sound to a lip-sync
   model: `sync/lipsync-2-pro`, `kwaivgi/kling-lip-sync`, `heygen/lipsync-precision`. Or in one step, the re-framed
   still and the voice to an audio-driven model (`lightricks/ltx-2.3-pro` audio-to-video, `prunaai/p-video-2-pro-avatar`).
2. **MiniMax H3's reference mode.** It takes the take's video and sound as Seedance does (reference seconds billed as
   output): may keep the lips without a second pass. About $0.64 a test (4 s out, 4 s in).
3. **First and last frame.** Both ends of the take shown from the angle as stills, then H3 or Wan 2.7 i2v between
   them: the performance ends where the take does (H3 drifted into a smile on its own).
4. **Match the take.** Most of "looks generated" is the grade, grain and sharpness: Film Look's Auto Tune toward the
   camera's own frames, grain to match, the upscaler as now.
5. **Best of several.** Two or three Wan takes cost less than one Seedance take; scored by likeness to the take's face
   and by mouth-to-sound sync (the spike's measure), the best shown.
6. **Fine-tuning (LoRA) and ComfyUI.** What studios do with open weights (Wan 2.x is open; Wan 3.0 and H3 as served
   here are not): a LoRA of the presenter and the room, run in a ComfyUI graph on their own GPUs (Beeble's SwitchX 3.0
   says only "rebuilt on MiniMax H3", and keeps the real performance, changing only the world around it). Needs
   hosted GPUs: with Beacon Cloud, not before.
Each is tried on a real take of the user's with its sound, judged against Seedance by the user.

**Tried 2026-11-11** on the site's presenter take (the 3.2 s Seedance 2.5 had re-angled to three-quarter left; about
$1.70; side by side in a comparison video): Wan 3.0 from a re-framed still turns the camera further than Seedance did
but barely moves the lips; **the same with `sync/lipsync-2-pro` on the take's sound talks to her words** (about $0.55
in all) and is the closest to Seedance; MiniMax H3 given the take as reference ignored the angle and copied the take
head on (no use for angles); H3 between re-framed first and last stills turns the camera like Wan (its lip-sync pass
stopped on Replicate credit). Left to try: the take's grade matched (the made shots are warmer and brighter, the room
re-drawn), and best of several.

**Seedance 2.5 Flash** (released 2026-11-12 on Jimeng and third-party apps; API on BytePlus ModelArk from 2026-11-15,
not on Replicate yet): ByteDance says close to Seedance 2.5, twice as fast, about 34% cheaper (¥0.99/s at 720p on
Volcano Engine; if Replicate keeps the discount, a 3 s angle about $1.15 against $1.72). Same inputs as Seedance 2.5
(references of image, video, audio; 720p, up to 30 s), so a third Model option. Likely declines what Seedance does
(same family; untested). When Replicate lists it: one angle of the presenter take against Seedance and Wan + lip sync.

### Ideas from Beeble (the user's find, 2026-11-04; candidates)
Beeble (beeble.ai: a cloud with an API at developer.beeble.ai, and a local
Beeble Studio) sells VFX models for footage. What could serve Beacon:
- **Reframe (SwitchFrame):** a 16:9 take extended to 9:16 (or any aspect) by
  generating what lies outside the frame: a Short from a wide recording
  without cropping the presenter tight. The best fit for Beacon's Shorts.
- **Relight (SwitchLight, 3D Relight, SwitchX):** the camera's light changed
  after the take (a key from the side, a warmer room), per frame with masks;
  would also match a generated angle to the take, or a dull room to an evening
  one.
- **Upscaler (Topaz, Magnific):** Seedance's 480p/720p angles finished at the
  take's size.
- **SDR to HDR:** for an HDR export, later.
- Background remover and PBR/depth passes: Beacon has its own matte; depth
  could drive a fake parallax punch-in.
Its video generator also runs Seedance 2.5. Credits by plan ($16–$84 a month);
no public per-call API prices on the page. Not checked: the API's terms and
whether the models take a short range.


### A Glow effect (the user, 2026-10-28; candidate)
A Glow effect in the effects list beside Drop Shadow and Round Corners, for
logo tiles, screenshots, callouts and text: a soft, coloured bloom around a
clip's opaque pixels (its alpha, blurred and tinted, drawn under it), with
colour, size, strength and an optional pulse, all animatable. Wanted while
dressing the Grok short (logo pop-ins, number cards). Open questions: outer
glow only, or inner too; whether Film Look's halation/bloom shader can be
shared; and a Favorites tile for it.

### Keyboard focus modes on the leader key (the user, 2026-10-28; candidate)
Moving around the editor without the mouse, a panel at a time. Built only after
Phase 12 removes Favorites (the user, 2026-10-28), so the sidebar it cycles has
none.
- **Leader `]`: the Properties panel.** Focused with a green border; Tab and
  ⇧Tab move between its tabs, Return goes into the tab's first input, Tab and
  ⇧Tab move down and up its inputs, Esc goes back out a level, then leaves.
- **Leader `[`: the left sidebar.** Tab and ⇧Tab cycle its panels (Media,
  Visual, Audio, Effects, AI); Return opens one with its
  first item focused; Tab, ⇧Tab and arrows move between items; Return adds the
  item to the timeline at the playhead (as a double-click does), on the
  selected clip for an effect, and ⇧Return previews it (the user, 2026-10-28).
- **Later:** the same for the timeline (arrows step clips and tracks) and the
  canvas (arrows nudge, Tab steps the clips shown).
- **How it should feel (suggested):** a clear focus ring on the item, and a
  hint bar along the panel's foot with the keys that work there; focus held in
  the panel until Esc, but never taken from a field being typed in; the focus
  mode leaves when the mouse is used elsewhere.
- **Replaces leader `]` and `[`** (the user, 2026-10-28): they step the
  Properties panel's tabs today, with the first value ready to type (Phase
  11.5's `inspector.step`); the focus modes take both keys over, and Tab does
  the stepping inside the panel.
- Question: whether the modes should be reachable over MCP (`ui_state` saying
  which panel has focus, for agents driving the app).

### Heavy screen recordings (the user, 2026-10-27; later)
A Retina screen recorded in full (3326×2160 HEVC at 60 fps) spins the Mac's fans
while it's edited, with proxies off (the user keeps them off). Decoding is
already VideoToolbox, zero-copy to the GPU: the cost is the pixels (about four
times 1080p60). Options looked at: proxies for recordings by default, or a
recording size and frame rate in Settings › Recording. Parked: first look at how
Camtasia records and previews such footage. Measured 2026-10-27: Whisper takes
2.5 s on the GPU for 1:45 of audio and a headless import barely loads the CPU, so
the minute of fans after a recording comes from the app (thumbnails or preview
decoding 5K frames, or the recorder finishing): to measure per process during a
30 s recording in the released app, after Phase 11.5 ships.

### New video models found and added by themselves (the user, 2026-10-26; later)
Kling 4.0 reached Replicate (`kwaivgi/kling-v4.0`, $0.157 / $0.235 a second)
on 2026-10-26, a day after it was checked by hand, and B-roll offers it since
2026-10-27. Instead of checking by hand:
- **A scheduled check** (a CI job or a cloud agent, daily or weekly) searches
  Replicate's API (`/v1/search`, the text-to-video collection, the owners
  Beacon already uses: google, bytedance, kwaivgi, black-forest-labs) for
  text-to-video models not in `VIDEO_MODELS`, and for new versions of those
  that are.
- For each, it reads the model's schema (durations, aspects, resolutions,
  the input names) and its price, makes a test generation within a set
  budget, and opens a PR adding it to `broll/models.ts` with the clip and
  the cost.
- Merged and green, it **cuts a new release** (version bump, notes, the
  usual build), so the app offers the model without anyone noticing first.
  Whether a model is added without the user's look is theirs to decide; by
  default the PR waits for their go.
- The same for motion graphics' and B-roll planners' text models (a newer
  GPT or Claude), and for prices that change.

### Film Look: looks as favourites (the user, 2026-10-21; not yet)
- **A custom look as a favourite:** sliders moved into a look of one's own
  (Custom in the Look menu) saved under a name, starred into Favorites like
  the effect tiles, and applied from there in one undo step. App-wide, as
  favourites are, and readable by agents (`favorites_list`).
- Hovering a look to preview it: Phase 11 (spiked 2026-10-22).

### Recording metadata features
`.trec` files also log clicks, keyboard shortcuts, scrolling, the focused app
and window titles (`docs/formats/trec.md`). Candidates: auto-zoom on
clicks/focused window, chapters or cut suggestions at app switches, keystroke
overlays, and richer agent context. This data is private and must stay local.

### CLI
A command-line client (`beacon run/query/export …`) as another thin client
of `@beacon/core`, like hance's CLI. Moved here on 2026-10-06 to focus on
MCP first; the core API is designed so adding it later needs no changes
elsewhere.

### From the 2026-10-09 review (5e Tier 2 leftovers, moved when Phase 5 closed)
- Split `ui/src/timeline.tsx` further: paint, and one file per drag kind.
- The canvas overlay should take the frame Electrobun applied as its truth
  instead of re-placing after resizes.
- `beacon_preview_free` joins the render thread on the main thread (a quit or
  remount waits up to a frame or a settle).

### From the 2026-10-09 review (5e Tier 3)
- Render engine: GPU objects created per draw (uniform buffers and bind
  groups per pass/mip level, full mip regeneration per frame), a texture
  pool that never shrinks; per-frame `Vec` per decoded frame; frame
  indexes (ffprobe) built on the render thread at first use and preroll
  errors aborting the rest of a scene's prerolls.
- Scrubbing: decoders thrown away on every proxy↔original switch (key by
  proxy too; cache `FrameIndex` in memory). (Stepping back a frame no
  longer restarts ffmpeg: frames are kept, `perf` 2026-10-12.)
- Locks: `flock` instead of pid checks (pid reuse after reboot, takeover
  race, two cores in one process); store a per-core id.
- RemoteCore: reconnect / fall back to local after the app quits; tell
  watchers the connection dropped.
- Audio points drift by sub-frame amounts when any point is edited
  (`volume` converts every point through snapped timeline seconds); work
  in media time and snap only new points.
- Features import each other (`volume` → `timeline`, stitching → cursor,
  groups, media) and name clip types (`"still"`, `"audio"`,
  `"transform"`); move shared helpers to model / `ActionContext`, use traits.
- Validation: unique animation and marker ids, `mediaStart ≥ 0`, `linkId`
  consistency; one `timelineTimeAt(clip, media)` (written four times).
- The UI harness and desktop build the init payload and forward events
  separately (the harness misses job/status/media); share one module.
  Parent directory not fsynced after the project rename; every edit
  pretty-prints and fsyncs the whole project on the main thread.
- Pan/wheel from Fit rounds the zoom to 0.1 %, nudging the picture.
