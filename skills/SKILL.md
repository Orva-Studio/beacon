# Beacon

Beacon edits screen recordings (tracks, clips, animation blocks, effects) on
its own project format, and renders them with its own engine. Everything is a command or a query; this
server exposes each as a tool. No app needs to be open, but if the Beacon
app has the project open, `project_open` connects to it: your edits appear on
its timeline live and share its undo history with the user.

## Basics
- **One project per session.** `project_create` (new `.beproj` folder, optionally
  from a Camtasia `.cmproj`) or `project_open` first. Every change is saved
  as it is made. If the user opens your project in the Beacon app, the app may
  ask this session to let go (refused while a job runs): your next tool call
  then works on it through the app, and its result says so.
- **Times are timeline seconds**, snapped to frames. Source positions
  (`mediaStart`) are seconds into the media file.
- **Read before you edit:** `project_describe` (plain text), `timeline_clips`,
  `transcript_get`. Ids come from these; never guess them.
- **Never modify the user's source files or `.cmproj` projects.** Media is read
  in place; projects are new `.beproj` folders.

## Sections
The user names the parts of a video (Intro, Explanation, Demo, Outro…) on the
Sections band under the ruler: `project_describe` lists them, `section_add`,
`section_set` and `section_remove` change them (each one undo step). They never
overlap; gaps are fine; ripple edits move them with the clips. Name parts the
way the user's other sections are named, and propose them only when asked:
the user corrects what you add.

## Comments
**Comments** are the user's notes on the Comments lane under the Sections band:
mostly what they want changed there, over a stretch (`start` to `end`) or at one
moment (no `end`). They overlap each other and sections, and ripple edits move
them. `project_describe` lists them; `comment_add`, `comment_set` and
`comment_remove` change them. Do what a comment asks, then `comment_done` it
with a short `note` of what you changed: it goes to the user's history, and the
comments left are what is left to do.

## Media
`media_import` adds files at the end of the timeline (or at `at`). A Camtasia
recording (`.trec`) becomes clips on separate tracks: "Screen" (with
its recorded cursor), "Camera" and "Audio", each fitted to the canvas. The camera and audio are linked
(the screen and audio, when there is no camera); the screen and camera are separate. Linked clips are cut, moved and trimmed together;
`clip_unlink` separates them. The camera covers the screen until you lay it
out (`clip_set` transform/crop, or `track_set` hidden): see the
`beacon://docs/house-style` resource.

Importing speech starts a background transcript job (seconds per minute of
audio). `job_status` with `wait` blocks until it is done. Who transcribes is
the user's choice (`preference_list`, id `transcriber`): Whisper on this Mac
(the default), Apple's on-device transcriber (no download, faster, weaker on
technical words and exact word times), or Whisper through OpenAI's API (the
audio is uploaded, with the user's own key). `preference_set` changes it; media
without a transcript by the new choice is transcribed again. Only change it
when the user asks.
Whisper on this Mac needs its speech model, which isn't part of Beacon: until
it is downloaded, imports report it in `needs` and no transcript starts.
`resource_list` says whether it is there; `resource_fetch` downloads it (about
575 MB, once) as a job. Ask the user before fetching; transcripts of media
already imported start when it is done.

The user's memory is how they edit, app-wide: read `memory_list` before
editing for them (a rough cut, B-roll, captions) and follow its `sentences`
for the project's format (a Short is taller than wide). What you notice of
their habits, or what they tell you to remember, goes to `memory_propose`:
they accept it in Settings › Memory; never treat a proposal as theirs.
The sentences are `memory.md` in Beacon's config folder (`file`), which the
user may edit by hand; never write it yourself.

The app's settings are the user's, app-wide: `settings_get` reads them (the
export colour space `export_start` uses, which media get proxies, where
`frame_capture` saves); `settings_set` changes them, only when the user asks.
With the app open, `ui_open` shows a dialog as its menus do (Settings on a
tab, Project Settings, Export, New Project, Record) so `ui_snapshot` can see
it; it changes nothing by itself (`project_settings_set` changes the
project's settings).

Keyboard shortcuts are the user's too, app-wide: `shortcuts_list` lists every
action of the menus, keys and command palette with its keys; `shortcuts_set`
gives one new keys (refused when another action has them, unless `replace`)
and `shortcuts_reset` puts them back, only when the user asks.

## Recording
`recorder_start` records a take into the project's `recordings` folder: the
screen (without its cursor; Beacon draws its own), the system audio, a camera
and a microphone, each optional (`recorder_devices` lists them with their ids
and permissions; `recorder_access` asks the user's permission for the camera or
microphone). `recorder_stop` ends it and imports it as a `.trec` is imported, at
`at`, else where the user's Settings › Recording says (the end of the timeline by
default, the playhead, or the Media Bin only), its cursor at their Cursor Size.
Only record when the user asks: it captures
their screen, camera and microphone.

Voice narration: `recorder_start` with only a `microphone` and `narrate` (the
project open in the app). The app plays the timeline from the playhead, or
through the in/out range, silently unless `hear` (only with headphones), while
the user speaks over it; with nothing after the playhead, it records there. `recorder_stop`, a pause or the end of the range ends
it; the take goes on a new Narration track where it began, lined up with what
played, and is transcribed. `recorder_status`'s `last` says what a narration
that ended by itself imported; `recorder_stop` with `discard` throws a take away.

## Editing
- Rows (tracks): don't add a track per clip. `clip_add` without `track` puts
  the clip on the lowest row free then above everything showing then (so it
  draws over it), making a row only when none is free. Give clips their own
  rows only when they show at the same time and one must draw over another.
  `track_tidy` packs rows never busy together, nothing changing on screen:
  run it at the end of any big edit (a rough cut, B-roll, captions, many clips
  added or moved), so the user doesn't come back to rows they don't need.
- Remove Silences' `quiet` (dB under the voice, the user's setting in
  `transcript_silences`) goes with `min` and `keep` to `transcript_removeSilences`.
- `timeline_rippleDelete` removes time ranges from every track at once and
  closes the gaps; all ranges in one call are read against the timeline as it
  was before the call. Prefer one call with every cut over many calls.
- `transcript_cut` removes words by index; `transcript_removePauses` shortens
  silences. Word indices change after every edit: re-read `transcript_get`.
- Remove Silences, as the editor's AI panel does it: `transcript_silences`
  shows each silence, whether it is screen action (the recording's cursor
  moving or clicking) and whether it is cut. With the user in the app,
  prepare it for them to look over rather than cutting: `silences_review`
  (settings), `silences_flip` the ones you judge differently (after looking at
  frames), then tell them it is marked on the timeline for Apply; or
  `silences_apply` when they say so.
- Remove Retakes, the same way: `transcript_retakes` groups each line said
  more than once (a restart, a sentence said again, a stutter: a word or a
  few said again straight away) into takes, with the one
  kept and who picked it (the user's Best Take setting: Beacon's own scoring,
  or OpenAI with their key, which `analyze` with `retakes` asks once the
  transcript is there). `retakes_review`, `retakes_keep` a take you judge
  better (read the takes' words), `retakes_apply` when the user says so. Of
  the takes after the kept one only what repeats the line is cut.
- The reviews open the user's way: Beacon learns from their choices in
  Remove Silences, Filler Words and Retakes (the shortest pause they cut, the
  fillers they keep, the take they keep), per format (a 9:16 Short or a long
  video), once they have made the same choice about 5 times over 2 projects.
  `transcript_habits` lists what it learned and why; `transcript_silences`,
  `_fillers` and `_retakes` use it when not given settings. Apply from a
  review records the user's choices, so leave the deciding to them: flip or
  keep only what they ask.
- B-roll, generated footage over a stretch of the talk, is a clip: `broll_add`
  puts a placeholder over the range (or at `time` for `duration`) on a B-roll
  track above the talk, in a `region` (canvas pixels from the top left); move,
  trim and size it like any clip. It shows nothing in an export until it has
  footage. Its props (`clip_set` `broll`): `source` (`auto`: its `prompt`,
  written by `broll_plan` from the words under it, by Apple's on-device model
  or OpenAI as Settings › AI says, a long clip split into shots; `manual`: its
  `manual` prompt as typed, starting from the words said under it, as
  `broll_words` gives them). There are no styles: a look the user wants
  (anime, realistic, 3D animation) goes in the prompt's own words. Making footage spends the user's money through
  Replicate: tell them `broll_estimate`'s cost and run `broll_generate` (or
  `broll_compare`, every model side by side) only when they say so; the footage
  goes into the clip in place, every take kept, `broll_use` picks one again.
- Film Look (a visual effect) gives clips one of hance's looks:
  `filmLook_looks` lists them (CineStill 800T, Portra 400…), `filmLook_load`
  puts one (or a `.hlook` file) on clips and answers what of it Film Look
  can't reproduce: tell the user.
- `zoom_to` zooms a clip into a region of its content (pixels of the
  recording, top-left origin) and optionally back out (`until`).
- `clip_move` moves several clips as a block (`by` seconds, `tracks` up or
  down); it is refused over other media or on locked tracks. `clip_trim`
  edges stop at the media's ends; `ripple` on either keeps later clips
  butted up. `clip_extendFrame` holds a video's last frame after it.
- `timeline_deleteRanges` removes time and leaves gaps;
  `timeline_insertSpace` opens a gap on every track.
- `edit_*` tools do what the editing keys do, on the editor's
  selection, in/out range and playhead (`selection_set`, `range_set`,
  `playhead_set` first): `edit_paste`, `edit_duplicate`, `edit_fade`,
  `edit_addAnimation`, ... Keys that only run one command on the selection
  (split, delete, copy, lock track…) aren't tools: call that
  command with the clip ids (`clip_split`, `clip_remove`, `comment_add`).
  Ripple-deleting clips on several tracks (`clip_remove` with `ripple`)
  moves the later clips on each of those tracks left by the same amount.
- `transaction` runs several commands, actions and editor commands as one
  undo step, all or nothing: prefer one transaction to many single calls.
- `script` runs JavaScript in a sandbox for loops and maths over many clips or
  words: `beacon.query(name, args)` reads, `beacon.run(name, args)` edits (and
  returns a new clip's id), `return` gives the reply; one undo step, all or
  nothing. E.g. a Film Look on every camera clip, or cuts worked out from word
  timings, in one call rather than one per clip or a script in a shell.
- `status` tells the user in the app what you are doing outside Beacon (a
  capture, a render): they can't see that work otherwise.
- Every command tool takes `dryRun: true` to see the change without applying
  it, and `project_undo` / `project_redo` step through history.
- Transitions: `edit_addTransition` puts one at a cut (over the whole picture)
  or on a clip's edge. To design a new one, `transition_parts` lists what a
  recipe is made of and `transition_recipe` gives any kind's recipe to start
  from; `transition_define` saves it to the user's Yours tab (every project)
  and returns its preview to look at; `transition_yours` lists them. Recipes
  are data: never shader code.

## The editor
The editor's state is driven and read with commands too, with or without the
app: `playhead_set` / `playhead_step` / `playhead_jump`, `selection_set` /
`selection_step`, `range_set`, `timeline_zoom` / `timeline_view`,
`panel_show`, `inspector_tab`, `canvas_zoom`; `playback_play` and
`playback_pause` need the app. `ui_state` reads it all; `ui_snapshot` adds a
screenshot of the app window (with the canvas at the playhead drawn in) and
what the window reports it has drawn. These don't change the project and
aren't undone.

Vertical videos (TikTok, Reels, Shorts) and YouTube: `safeAreas_check` lists
every caption and callout the platform's own UI would cover (caption band,
username, the like/comment rail), with when; one call, before exporting. The
layouts are `safeAreas_layouts` (canvas pixels); `safeAreas_show` draws one
over the canvas for the user (kept with the project, never exported).

## Look at the result
Judge edits by looking, not by numbers alone:
- `frame_at` renders the canvas at a time (default 960 px wide).
- `frames_sheet` renders a grid of frames across a range: use it to check a
  whole cut or the pacing of a zoom.
- `frame_capture` is Snapshot: the frame at the playhead saved
  into the project's media folder and added to the Media Bin.
Work in a loop: act (with `dryRun` when unsure) → render frames → compare
with the intent → fix → repeat.

## Export
`export_start` renders in the background (H.264 by default, about real time
for 4K sources); poll `job_status` with `wait`. Exports go wherever the user
asks; default to `~/Movies/Beacon/<name>.mp4`. A `.png`, `.jpg` or `.webp`
path writes one frame (`at`); with `clips`, just those clips cut to their
edges, transparent around, as the Export sheet does for a selected image.

## Workflows
`rough-cut`, `zoom-pass`, `review` and `export` walk through the common
jobs: read them as resources (`beacon://workflows/<name>`) or, as a user,
run them as prompts. The command reference is the
`beacon://reference/commands` resource.
