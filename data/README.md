# Beacon's data files

Read by every copy of Beacon from this repository's `main`, so a change here reaches them without a release.

## B-roll models

`broll-models.json` is the list of text-to-video models Beacon's B-roll offers, all on [Replicate](https://replicate.com).
Beacon reads it from this repository's `main` branch at launch (and every few hours), so a change here reaches every
copy of Beacon without a release. A pull request that adds a model, fixes a price or changes the default is welcome.

- `default`: the `id` of the model new B-roll uses.
- `models`: one entry each.
  - `id`: Beacon's own name for it, lowercase (`veo-3.1-fast`). Keep an id once released: projects remember it.
  - `title`: as shown in Beacon.
  - `slug`: `owner/name` on Replicate.
  - `aspects`: the shapes it makes (`"16:9"`, `"9:16"`…).
  - `durations`: the seconds it makes, a list (`[4, 6, 8]`) or a run (`{ "from": 4, "to": 30 }`).
  - `resolutions`: for `720p` and/or `1080p`, the inputs Beacon sends Replicate to get it (`{ "resolution": "1080p" }`).
  - `perSecond`: dollars per second of footage at each resolution, as shown to the user before they spend.

An entry Beacon can't read is skipped; a file it can't read at all is ignored (it keeps the last good copy). Before a
generation Beacon reads the model's live inputs on Replicate, which win over what's here.

## Google Fonts

`google-fonts.json` is the Google Fonts Beacon offers in its font menus, made by `scripts/google-fonts.ts` from
[google/fonts](https://github.com/google/fonts) at one commit: each family's name, folder and files, with each file's
git blob hash, which Beacon checks every download against. A weekly workflow (`.github/workflows/google-fonts.yml`)
opens a pull request when Google changes the list. `featured` (the menu's first few) is kept as it is: edit it here.

## AI apps

`ai-apps.json` lists the AI apps Send to AI can start a run of on the user's comments. Beacon reads it from this
repository's `main` at launch (and every few hours), so a new harness is a line here, no release.

- `id`: Beacon's own name for it (`claude`); remembered in the user's settings.
- `name`: as shown in Beacon.
- `bin`: the command, found in `~/.local/bin`, `/opt/homebrew/bin`, `/usr/local/bin`, `~/.npm-global/bin`, `~/.bun/bin`
  or the user's login shell.
- `args`: how to start a run that takes a prompt, prints its answer and exits, with Beacon's MCP server attached and
  only Beacon's tools allowed.
- `files`: files written into the run's own folder first, by path inside it (an app's config, for apps with no flag
  for an MCP server).
- `resume`: arguments that open the run's session again interactively (Open in Terminal); needs `{session}` in `args`.
- `sharedFolder`: every run of the app in one folder (`ai-runs/<id>`) instead of one each, for an app that records
  each folder it trusts in its own settings (Grok, with `--trust`).

Placeholders: `{prompt}`, `{session}` (a new UUID), `{mcpCommandJson}`, `{mcpArgsJson}`, `{mcpArgvJson}` (command and
args as one array) and `{mcpServersJson}` (`{"mcpServers":{"beacon":{…}}}`). An entry whose arguments would turn a
safeguard off (`danger`, `bypass`, `yolo`, `skip-permissions`, `always-approve`, `full-auto`, `allow-all`) or whose
files reach outside the run's folder is skipped.
