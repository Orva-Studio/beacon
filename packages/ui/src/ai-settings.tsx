import { useEffect, useRef, useState } from "react";
import type { CloudAccount, CloudQuality } from "@beacon/features";
import type { AiTargets, PreferenceInfo, ResourceInfo, SecretInfo } from "@beacon/core";
import { Button, NumberBox, Select, SettingsRow as Row, TextArea, TextInput, Toggle, Heading } from "./controls";
import { styleFromFile, type CustomStyle } from "@beacon/features/ui";
import { SecretRow, type TranscriptsHost } from "./transcripts-settings";
import { whenOpened } from "./start-screen";
import { replica } from "./store";
import type { Host } from "./app";
import { CLOUD, COPY, runOf, WHO } from "./send-to-ai";

/** Beacon Cloud's web app, the account's page when it gives none. */
export const CLOUD_APP = "https://app.beaconedit.com";
/** What Beacon Cloud is, for someone not signed in. */
export const CLOUD_PAGE = "https://beaconedit.com/cloud/";

/** The account as last read, for the session: the tab shows it at once and reads it again behind. */
let lastAccount: CloudAccount | undefined;

/** What Settings › AI's Beacon Cloud tab needs: the account, Sign In and Out (queries about the app, so they work with no project open), a page in the browser. */
export interface CloudHost {
  appQuery(name: string, args?: unknown): Promise<unknown>;
  openUrl(url: string): void;
}

const STATES: Record<CloudAccount["edits"][number]["state"], string> = { uploading: "Uploading", queued: "Waiting", running: "Editing", done: "Ready", failed: "Failed" };

/**
 * Beacon Cloud, first in AI: signed out, what it is and Sign In (Google, in the browser); signed in, who, the plan
 * and credits left, and the edits there, each opening its page on app.beaconedit.com.
 */
/** Beacon Cloud's quality levels, as the web app names them; the models behind them are Beacon Cloud's to choose. */
const QUALITY: Record<CloudQuality, { name: string; about: string }> = {
  fast: { name: "Fast", about: "Quicker and uses the fewest credits." },
  balanced: { name: "Balanced", about: "Good edits at the usual credits." },
  best: { name: "Best", about: "The most careful edits; uses more credits." },
};

function CloudTab({ host }: { host: CloudHost }) {
  const [account, setAccount] = useState(lastAccount);
  const [skills, setSkills] = useState<{ id: string; name: string }[]>();
  const [updating, setUpdating] = useState(false);
  const [signingIn, setSigningIn] = useState(false);
  const live = useRef(true);
  useEffect(() => () => void (live.current = false), []);
  const read = async () => {
    setUpdating(true);
    const a = (await host.appQuery("cloud.account").catch((e: Error) => ({ signedIn: false, accountUrl: CLOUD_APP, edits: [], error: e.message }))) as CloudAccount;
    lastAccount = a;
    if (live.current) (setAccount(a), setUpdating(false));
    const kept = a.signedIn ? await host.appQuery("cloud.skills").catch(() => undefined) : undefined;
    if (live.current) setSkills(kept as typeof skills);
    return a;
  };
  // oxlint-disable-next-line react-hooks/exhaustive-deps -- once, when it opens
  useEffect(() => void read(), []);
  // Signing in happens in the browser: read again until it lands, for as long as the sign-in waits (five minutes).
  useEffect(() => {
    if (!signingIn) return;
    const started = Date.now();
    const t = setInterval(async () => {
      const a = await read();
      if ((a.signedIn && !a.token) || !a.signingIn || Date.now() - started > 5 * 60_000) setSigningIn(false);
    }, 1500);
    return () => clearInterval(t);
  // oxlint-disable-next-line react-hooks/exhaustive-deps -- on [signingIn] alone
  }, [signingIn]);
  const signIn = async () => {
    const started = await host.appQuery("cloud.signIn").then(
      () => true,
      (e: Error) => (setAccount((a) => ({ ...(a ?? { signedIn: false, accountUrl: CLOUD_APP, edits: [] }), error: e.message })), false),
    );
    setSigningIn(started);
  };
  const signOut = async () => {
    await host.appQuery("cloud.signOut").catch(() => {});
    lastAccount = undefined;
    await read();
  };
  if (!account) return <div className="text-caption text-text-faint" data-ai-cloud>Loading…</div>;
  const signedIn = account.signedIn && !account.token;
  return (
    <div className="flex flex-col gap-4" data-ai-cloud>
      {signedIn ? (
        <div className="flex items-center gap-3 rounded-xl border border-divider bg-tile p-4">
          <div className="flex min-w-0 flex-1 flex-col">
            <span className="text-caption text-text-faint">Signed in to Beacon Cloud</span>
            <span className="truncate font-medium text-text-strong" data-cloud-email>{account.email ?? "Your account"}</span>
          </div>
          <Button onClick={() => host.openUrl(account.accountUrl)} data-cloud-account>Open Account</Button>
          <Button onClick={signOut} data-cloud-sign-out>Sign Out</Button>
        </div>
      ) : (
        <div className="flex flex-col gap-3 rounded-xl border border-divider bg-tile p-6">
          <span className="flex items-center gap-2 text-label font-medium text-text-muted">
            Beacon Cloud
            <span className="rounded-full bg-accent-wash px-2 py-0.5 text-caption font-medium text-accent" data-cloud-beta>Beta</span>
          </span>
          <div className="text-title font-semibold text-text-strong">Record it. We'll edit it.</div>
          <ul className="flex flex-col gap-1.5 text-text-muted">
            <li>Send a recording and it comes back cut: retakes, silences, motion graphics.</li>
            <li>No API keys: edits sent to Beacon Cloud use its AI. The same for every AI feature on your Mac is coming soon.</li>
            <li>Runs on a GPU in the cloud, so your Mac is free, or closed.</li>
            <li>Review from any browser, leave comments, and get the next version.</li>
          </ul>
          {account.token && <div className="text-caption text-text-faint">Using a Beacon Cloud access token (Your Keys). Sign in to use your Beacon Cloud account instead.</div>}
          <div className="flex items-center gap-2">
            <Button look="primary" onClick={signIn} disabled={signingIn} data-cloud-sign-in>
              {signingIn ? "Waiting for your browser…" : "Sign In"}
            </Button>
            <Button onClick={() => host.openUrl(CLOUD_PAGE)} data-cloud-open>Open Beacon Cloud</Button>
          </div>
          {signingIn && <div className="text-caption text-text-faint">Finish signing in with Google in your browser, then come back here.</div>}
        </div>
      )}
      {account.error && <div className="text-caption text-danger" data-cloud-error>{account.error}</div>}
      {account.signedIn && (
        <>
          <div className="flex items-baseline gap-2" data-cloud-credits>
            <Heading>Credits</Heading>
            <span className="text-text-strong">{account.unlimited ? "Unlimited" : account.left !== undefined ? `${account.left} left` : "…"}</span>
            {account.plan && <span className="text-caption text-text-faint">{account.plan} plan{account.used !== undefined ? ` · ${account.used} used this month` : ""}</span>}
          </div>
          {account.quality && (
            <Row label="Quality" hint={`${QUALITY[account.quality].about} For Ask AI here and your edits online: set on your account, the same there.`}>
              <div className="w-56">
                <Select
                  value={account.quality}
                  onChange={(e) => {
                    const quality = e.target.value as CloudQuality;
                    const was = account.quality;
                    setAccount({ ...account, quality });
                    host.appQuery("cloud.setQuality", { quality }).catch((x: Error) => setAccount((a) => a && { ...a, quality: was, error: x.message }));
                  }}
                  data-cloud-quality
                >
                  {Object.entries(QUALITY).map(([id, q]) => (
                    <option key={id} value={id}>
                      {q.name}
                    </option>
                  ))}
                </Select>
              </div>
            </Row>
          )}
          <div className="flex items-baseline gap-2">
            <Heading>Edited Online</Heading>
            {updating && <span className="text-caption text-text-faint" data-cloud-updating>Updating…</span>}
          </div>
          {account.edits.length ? (
            <div className="flex flex-col" data-cloud-edits>
              {account.edits.map((e) => (
                <button type="button" key={e.id} className="flex items-center gap-3 rounded-md px-2 py-1.5 text-left hover:bg-control" onClick={() => host.openUrl(e.url)} title="Open it on Beacon Cloud" data-cloud-edit={e.id}>
                  <span className={`size-2 shrink-0 rounded-full ${e.state === "done" ? "bg-accent" : e.state === "failed" ? "bg-danger" : "bg-text-faint"}`} />
                  <span className="min-w-0 flex-1 truncate text-text-strong">{e.title}</span>
                  <span className="shrink-0 text-caption text-text-faint">{STATES[e.state]} · {whenOpened(e.created * 1000)}</span>
                </button>
              ))}
            </div>
          ) : (
            <div className="text-caption text-text-faint">No edits yet: send one with Send to Beacon Cloud, or from the web app.</div>
          )}
          {skills && (
            <>
              <Heading>Your Skills</Heading>
              {skills.length > 0 && (
                <div className="flex flex-col" data-cloud-skills>
                  {skills.map((s) => (
                    <button type="button" key={s.id} className="rounded-md px-2 py-1.5 text-left text-text-strong hover:bg-control" onClick={() => host.openUrl(`${CLOUD_APP}/?page=skills`)} title="Change it on Beacon Cloud" data-cloud-skill={s.id}>
                      <span className="block truncate">{s.name}</span>
                    </button>
                  ))}
                </div>
              )}
              <div className="text-caption text-text-faint">
                {skills.length > 0 ? "Motion graphics can follow one (the Motion tab's Skill menu), and agents can read them. They're changed on Beacon Cloud." : "None yet: add one on Beacon Cloud."}
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}

/** Every API key Beacon keeps, in the order shown, with what it is used for (and when audio leaves the Mac). */
const KEYS: { id: string; label: string; use: string; placeholder: string }[] = [
  { id: "openai-api-key", label: "OpenAI", use: "For B-roll plans, motion graphics, and OpenAI transcripts or Best Take", placeholder: "sk-…" },
  { id: "anthropic-api-key", label: "Anthropic", use: "For motion graphics made by Claude", placeholder: "sk-ant-…" },
  { id: "replicate-api-token", label: "Replicate", use: "For B-roll footage", placeholder: "r8_…" },
  { id: "auphonic-api-key", label: "Auphonic", use: "For Clean Audio", placeholder: "Auphonic API key" },
  { id: "epidemic-sound-api-key", label: "Epidemic Sound", use: "For Music. Downloads need a paid subscription", placeholder: "Epidemic Sound key" },
  { id: "openrouter-api-key", label: "OpenRouter", use: "For Gemini: motion graphics made by Gemini, and Beacon Cloud's rough cut", placeholder: "sk-or-…" },
  { id: "beacon-cloud-token", label: "Beacon Cloud", use: "For editing in Beacon Cloud (cloud_submit), beta: an access token from Orva", placeholder: "bc_…" },
];

/** A choice made elsewhere in Settings that waits for a key: once the key is saved here, it is made and Settings goes back. */
export interface WaitingChoice {
  pref: string;
  value: string;
  /** The key it needs. */
  secret: string;
  back: () => void;
}

/** Who does Ask AI's prompts and the comments sent to AI: Beacon Cloud, the AI apps installed, or no one (copied). */
function AskWith({ host, set }: { host: Pick<Host, "aiTargets">; set: (run: string) => void }) {
  const [targets, setTargets] = useState<AiTargets>();
  useEffect(() => {
    let live = true;
    host.aiTargets().then((t) => live && setTargets(t), () => {});
    return () => void (live = false);
  // oxlint-disable-next-line react-hooks/exhaustive-deps -- once, when it opens
  }, []);
  if (!targets) return null;
  const who = runOf(targets);
  return (
    <Row label="Ask AI With" hint={WHO[who]?.about}>
      <div className="w-56">
        <Select
          value={who}
          onChange={(e) => {
            setTargets({ ...targets, chosen: { run: e.target.value } });
            set(e.target.value);
          }}
          data-ask-with
        >
          {[CLOUD, ...["claude", "codex"].filter((id) => targets.apps.some((a) => a.id === id)), COPY].map((id) => (
            <option key={id} value={id}>
              {id === COPY ? "Copy for an open session" : WHO[id]!.name}
            </option>
          ))}
        </Select>
      </div>
    </Row>
  );
}

/**
 * Settings › AI: every API key Beacon keeps, and what B-roll is made with (the model, its resolution, a limit per
 * generation).
 */
export function AiSettings({ prefs, secrets, host, changed, keySet, waiting, askWith, start = "cloud", chrome, close }: {
  prefs: PreferenceInfo[];
  /** Chrome's renderer for motion graphics (a resource): downloaded, not needed (Chrome is installed), or offered. */
  chrome?: ResourceInfo;
  /** Closes Settings, for the download's dialog. */
  close?: () => void;
  secrets: SecretInfo[];
  host: TranscriptsHost & CloudHost & Pick<Host, "aiTargets">;
  /** Sets who does Ask AI's prompts (`sendToAi`). */
  askWith: (run: string) => void;
  /** The tab it opens on: Beacon Cloud, or Your Keys when it was opened to add a key. */
  start?: "cloud" | "keys";
  changed: (prefs: PreferenceInfo[]) => void;
  /** A key saved or removed here, for Settings to show it so on its other tabs and when this one opens again. */
  keySet: (id: string, set: boolean) => void;
  waiting?: WaitingChoice;
}) {
  const [error, setError] = useState<string>();
  const [tab, setTab] = useState<"cloud" | "keys">(waiting ? "keys" : start);
  const set = async (id: string, value: string) => {
    const r = await host.setPreference(id, value);
    if (r.ok && r.result) changed(r.result);
    setError(r.ok ? undefined : r.error);
  };
  const saved = (id: string) => async (on: boolean, now?: PreferenceInfo[]) => {
    keySet(id, on);
    if (now) changed(now);
    if (!on || waiting?.secret !== id) return;
    await set(waiting.pref, waiting.value);
    waiting.back();
  };
  const pick = (id: string, label: string, hint = true) => {
    const pref = prefs.find((p) => p.id === id);
    if (!pref) return null;
    return (
      <Row label={label} hint={hint ? pref.options.find((o) => o.id === pref.value)?.description : undefined}>
        <div className="w-56">
          <Select data-preference={id} value={pref.value} onChange={(e) => void set(id, e.target.value)}>
            {pref.options.map((o) => (
              <option key={o.id} value={o.id}>
                {o.title}
              </option>
            ))}
          </Select>
        </div>
      </Row>
    );
  };
  const limit = Number(prefs.find((p) => p.id === "brollLimit")?.value ?? 0);
  return (
    <div className="flex flex-col gap-3" data-ai-settings>
      <div className="w-72">
        <Toggle
          value={tab}
          options={[
            { value: "cloud", label: "Beacon Cloud" },
            { value: "keys", label: "Your Keys", title: "Bring your own keys: each service bills your account" },
          ]}
          onChange={setTab}
          data-ai-tab
        />
      </div>
      {/* Who does Ask AI's prompts: Beacon Cloud or your own AI, so under both tabs. */}
      <AskWith host={host} set={askWith} />
      {tab === "cloud" ? <CloudTab host={host} /> : keysTab()}
    </div>
  );

  // Called, not rendered as a component: one made in here would be new each render, and its fields lose their focus.
  function keysTab() {
    return (
    <>
      <Heading>API Keys</Heading>
      <div className="-mt-2 text-caption text-text-faint">All optional. Kept in your Keychain; each service bills your account.</div>
      {KEYS.map((k) => {
        const secret = secrets.find((s) => s.id === k.id);
        // Sign In replaced the beta's access token: shown only to remove one still saved.
        if (k.id === "beacon-cloud-token" && !secret?.set) return null;
        return secret && <SecretRow key={k.id} secret={secret} label={k.label} use={k.use} placeholder={k.placeholder} host={host} saved={saved(k.id)} />;
      })}
      {pick("cloudKeys", "Send with cloud edits")}
      <Heading className="mt-2">Motion Graphics</Heading>
      {pick("motionPlanner", "Made by")}
      {chrome && (
        <Row
          label="Drawn by"
          hint={chrome.needless || chrome.present ? "3D drawn as designed." : `WebKit flattens CSS 3D, so 3D is made with three.js. Chrome's renderer is a one-time ${Math.round(chrome.bytes / 1e6)} MB download.`}
        >
          <div className="flex items-center gap-3" data-resource-row={chrome.id}>
            {chrome.needless ? (
              <span className="text-text-muted">Google Chrome</span>
            ) : chrome.present ? (
              <span className="text-text-muted">Chrome's renderer (downloaded)</span>
            ) : (
              <>
                <span className="text-text-muted">WebKit</span>
                <Button onClick={() => (close?.(), replica.resource(chrome))} data-chrome-download>
                  Download Chrome's Renderer…
                </Button>
              </>
            )}
          </div>
        </Row>
      )}
      <StylesList
        kind="motion"
        label="Your Skills"
        hint="Listed in the Motion tab's Skill menu, for every project, with those in Beacon Cloud once you're signed in."
        placeholder={{ name: "Name: Paper cutout", text: "Dark ground, cream torn-paper cards, orange accents" }}
        newLabel="New Skill"
        saveLabel="Save Skill"
        value={prefs.find((p) => p.id === "motionSkills")?.value ?? "[]"}
        save={(list) => void set("motionSkills", JSON.stringify(list))}
      />
      <Heading className="mt-2">B-roll</Heading>
      {pick("brollPlanner", "Planner")}
      {pick("brollModel", "Model")}
      {pick("brollResolution", "Resolution", false)}
      <Row label="Limit" hint="Per generation. 0 is no limit.">
        <div className="flex items-center gap-2" data-preference="brollLimit">
          <span className="text-text-muted">$</span>
          <NumberBox value={limit} digits={2} step={1} min={0} max={1000} width={70} onCommit={(v) => void set("brollLimit", String(Math.round(v * 100) / 100))} />
        </div>
      </Row>
      <Heading className="mt-2">Camera Angles</Heading>
      {pick("angleModel", "Model")}
      {pick("angleResolution", "Upscaled to")}
      {error && <div className="text-danger">{error}</div>}
    </>
    );
  }
}

/**
 * The user's own motion graphics skills, typed here or read from a text file (a `.md` skill, a `.txt`); every
 * project's Skill menu lists them.
 */
function StylesList({ kind, label, hint, placeholder, newLabel, saveLabel, value, save }: {
  /** Names its data attributes (`data-motion-style…`). */
  kind: "broll" | "motion";
  label: string;
  hint: string;
  placeholder: { name: string; text: string };
  newLabel: string;
  saveLabel: string;
  value: string;
  save: (list: CustomStyle[]) => void;
}) {
  const d = (k: string, v: string | boolean = true) => ({ [`data-${kind}-${k}`]: v });
  const list = (() => {
    try {
      return JSON.parse(value) as CustomStyle[];
    } catch {
      return [];
    }
  })();
  const [editing, setEditing] = useState<CustomStyle>();
  const file = useRef<HTMLInputElement>(null);
  const put = (s: CustomStyle) => save(list.some((x) => x.id === s.id) ? list.map((x) => (x.id === s.id ? s : x)) : [...list, s]);
  const fresh = (name: string, text: string): CustomStyle => ({ id: `style-${Date.now().toString(36)}`, name, text });
  return (
    <div className="flex flex-col gap-2" {...d("styles")}>
      <Row label={label} hint={hint}>
        <div className="flex gap-2">
          <Button onClick={() => setEditing(fresh("", ""))} {...d("style-new")}>
            {newLabel}
          </Button>
          <Button onClick={() => file.current?.click()} {...d("style-import")}>
            Import File…
          </Button>
          <input
            ref={file}
            type="file"
            accept=".md,.markdown,.txt"
            className="hidden"
            {...d("style-file")}
            onChange={async (e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (!f) return;
              const { name, text } = styleFromFile(f.name, await f.text());
              if (text) setEditing(fresh(name, text));
            }}
          />
        </div>
      </Row>
      {list.map((s) => (
        <Row key={s.id} label="" hint={s.text.length > 120 ? `${s.text.slice(0, 120)}…` : s.text}>
          <div className="flex min-w-0 flex-1 items-center gap-2" {...d("style", s.id)}>
            <span className="min-w-0 flex-1 truncate text-text-strong">{s.name}</span>
            <Button look="quiet" onClick={() => setEditing(s)}>
              Edit
            </Button>
            <Button look="quiet" onClick={() => save(list.filter((x) => x.id !== s.id))}>
              Delete
            </Button>
          </div>
        </Row>
      ))}
      {editing && (
        <Row label="">
        <div className="flex flex-1 flex-col gap-2 rounded-md bg-groove p-3" {...d("style-editor")}>
          <TextInput placeholder={placeholder.name} value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} {...d("style-name")} />
          <TextArea rows={5} placeholder={placeholder.text} value={editing.text} onChange={(e) => setEditing({ ...editing, text: e.target.value })} {...d("style-text")} />
          <div className="flex justify-end gap-2">
            <Button onClick={() => setEditing(undefined)}>Cancel</Button>
            <Button
              look="primary"
              disabled={!editing.name.trim() || !editing.text.trim()}
              onClick={() => {
                put({ ...editing, name: editing.name.trim(), text: editing.text.trim() });
                setEditing(undefined);
              }}
              {...d("style-save")}
            >
              {saveLabel}
            </Button>
          </div>
        </div>
        </Row>
      )}
    </div>
  );
}
