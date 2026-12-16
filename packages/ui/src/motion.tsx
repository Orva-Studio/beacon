import { useEffect, useMemo, useState } from "react";
import type { Clip, Project, Session } from "@beacon/model";
import type { CustomStyle, Look, MotionProps, MotionState } from "@beacon/features";
import { AiWorking, Button, Icon, Section, Toggle, Select, TextArea, Heading } from "./controls";
import { MotionCode } from "./motion-code";
import { useOnline } from "./online";
import { useQuery } from "./query";
import { replica, useView } from "./store";
import { useDraft } from "./draft";
import type { Host } from "./app";

export const motionStateOf = (s: Session | undefined) => (s?.features.motion as MotionState | undefined) ?? { writing: [], making: [], errors: {} };

/** A motion graphics clip with nothing made yet: its box shows on the canvas, nothing in an export. */
export const isEmptyMotion = (c: Clip) => c.type === "motion" && !c.assetId;

/** The Skill menu's last item: Import Skill… */
const IMPORT_SKILL = "\u0000import";

/** Images a reference can be: motion.refer's. */
const REFERENCE_EXTENSIONS = ["png", "jpg", "jpeg", "webp", "gif"];

/** What a Make by OpenAI or Claude is likely to cost: the average of the project's Makes by it so far, else a typical one. */
function typicalCost(project: Project, by: string): number {
  const costs = project.tracks
    .flatMap((t) => t.clips)
    .flatMap((c) => (c.type === "motion" ? (c.props.motion as MotionProps).takes.flatMap((t) => (t.cost && (t.by ?? "openai") === by ? [t.cost] : [])) : []));
  return costs.length ? costs.reduce((a, b) => a + b, 0) / costs.length : by === "claude" ? 0.3 : 0.15;
}

/** A take in the Take menu: its prompt, in a few words. */
const takeName = (t: MotionProps["takes"][number]) => (t.prompt.length > 50 ? `${t.prompt.slice(0, 50)}…` : t.prompt) || "Untitled";

/** Clips waiting to be drawn again after their style changed: a colour dragged draws once, when it settles. */
const redraws = new Map<string, ReturnType<typeof setTimeout>>();

/** A style change, then the clips made drawn again in it (motion.render), once changes stop for a moment. */
function restyle(host: Host, clips: Clip[], style: { look?: string; timing?: string }, label: string, key?: string) {
  host.run("motion.style", { clips: clips.map((c) => c.id), ...style }, label, key);
  const made = clips.filter((c) => (c.props.motion as MotionProps).shown >= 0).map((c) => c.id);
  if (!made.length) return;
  const id = made.join();
  clearTimeout(redraws.get(id));
  redraws.set(
    id,
    setTimeout(() => {
      redraws.delete(id);
      host.run("motion.render", { clips: made });
    }, 600),
  );
}

/**
 * A motion graphics clip's tab: its prompt (written from the words under it, or typed), making it (or again), and the
 * takes made, to pick one again.
 */
export function MotionTab({ clip, project, session, host }: { clip: Clip; project: Project; session: Session; host: Host }) {
  const m = clip.props.motion as MotionProps;
  const state = motionStateOf(session);
  const writing = state.writing.includes(clip.id);
  const making = state.making.includes(clip.id);
  const busy = writing || making;
  const error = state.errors[clip.id];
  // Saved a second after typing stops, so an agent asked to make it reads what was typed; one undo step.
  const [manual, setManual, saveManual] = useDraft(clip.id, m.manual, (text) => host.run("clip.set", { clip: clip.id, props: { motion: { manual: text } } }, "Motion Graphics Prompt", `motion-prompt-${clip.id}`));
  const [note, setNote] = useState("");
  const [editing, setEditing] = useState(false);
  // A change asked for is done once its take arrives.
  useEffect(() => setNote(""), [m.takes.length, clip.id]);
  const planner = useView((v) => v.preferences.find((p) => p.id === "motionPlanner")?.value);
  const online = useOnline();
  const needsNet = planner !== "apple" && !online;
  const offline = "You're offline";
  const settingsOpen = useView((v) => !!v.settings);
  const auto = m.source === "auto";
  const set = (fields: Partial<MotionProps>, label: string) => host.run("clip.set", { clip: clip.id, props: { motion: fields } }, label);
  const transcribing = useView((v) => Object.keys(v.transcribing).join());
  // oxlint-disable-next-line react-hooks/exhaustive-deps -- a new object when these change, so it's asked again
  const again = useMemo(() => ({}), [clip.start, clip.duration, transcribing]);
  const said = useQuery<string>(host, "broll.words", { clip: clip.id }, again);
  const prompted = !!(auto ? m.prompt : manual).trim() || !!said;
  const looks = useQuery<Look[]>(host, "motion.looks");
  const look = looks?.find((l) => l.id === m.look);
  const reference = m.reference ? project.assets[m.reference] : undefined;
  /** The page the shown take was drawn from, written beside its movie. */
  const page = ((id) => (id ? project.assets[id]?.path.replace(/\.mov$/, ".html") : undefined))(m.takes[m.shown]?.assetId);
  const by = m.takes[m.shown]?.by;
  const designed = by === "openai" || by === "claude" || by === "you";
  const cost = typicalCost(project, planner ?? "openai");
  const skills = useQuery<CustomStyle[]>(host, "motion.skills", {}, useView((v) => v.preferences.find((p) => p.id === "motionSkills")?.value)) ?? [];
  // Signed in to Beacon Cloud, the skills kept there too (signed out or offline: none).
  // Read again once Settings closes, when the Mac is back online, and on coming back to Beacon: signing in ends in the
  // browser, perhaps after Settings was closed, and the skills are changed there too.
  const [returned, setReturned] = useState(0);
  useEffect(() => {
    const back = () => setReturned((n) => n + 1);
    window.addEventListener("focus", back);
    return () => window.removeEventListener("focus", back);
  }, []);
  const cloudSkills = useQuery<{ id: string; name: string; description: string }[]>(host, "cloud.skills", {}, `${settingsOpen} ${online} ${returned}`);
  const inCloud = m.skill?.startsWith("skl-") ?? false;
  // One in Beacon Cloud that can't be listed now is still the clip's: shown as that, not as None.
  const skill = inCloud
    ? (cloudSkills ?? [{ id: m.skill!, name: "Beacon Cloud skill", description: "" }]).find((k) => k.id === m.skill)
    : skills.find((k) => k.id === m.skill);
  const [skillError, setSkillError] = useState<string>();
  const pickSkill = (id: string | null) => {
    host.run("motion.style", { clips: [clip.id], skill: id }, "Motion Graphics Skill");
    // New motion graphics take the skill last picked, as they do the Look.
    void host.setPreference("motionSkill", JSON.stringify(id ?? ""));
  };
  // A skill read from a file joins the list kept for every project (one of the same name is replaced), then is picked.
  const importSkill = async () => {
    const path = await host.chooseFile(["md", "markdown", "txt"]);
    if (!path) return;
    try {
      const read = (await host.query("motion.readSkill", { path })) as { name: string; text: string };
      const same = skills.find((k) => k.name === read.name);
      const id = same?.id ?? `skill-${Date.now().toString(36)}`;
      const list = same ? skills.map((k) => (k.id === id ? { ...k, text: read.text } : k)) : [...skills, { id, ...read }];
      const r = await host.setPreference("motionSkills", JSON.stringify(list));
      if (!r.ok) throw new Error(r.error);
      pickSkill(id);
      setSkillError(undefined);
    } catch (e) {
      setSkillError(`${path.split("/").pop()}: ${(e as Error).message}`);
    }
  };
  const made = m.shown >= 0;
  // Once made, the tab edits it; Revise needs OpenAI or Claude, so with Apple's templates the prompt is still the way.
  const revising = made && planner !== "apple";
  const lookAndWords = (
    <>
      <label className="flex flex-col gap-1">
        <Heading>Look</Heading>
        <div className="flex items-center gap-2">
          <Select
            className="flex-1"
            value={m.look}
            title={look?.description}
            onChange={(e) => {
              restyle(host, [clip], { look: e.target.value }, "Motion Graphics Look");
              // New motion graphics take the Look last picked, so a video's graphics match.
              void host.setPreference("motionLook", e.target.value);
            }}
            data-motion-look
          >
            {(looks ?? []).map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
              </option>
            ))}
          </Select>
        </div>
        {look && <span className="text-caption text-text-faint">{look.description}.</span>}
      </label>
      <div className="flex flex-col gap-1">
        <Heading>Words</Heading>
        <Toggle
          value={m.timing}
          options={[
            { value: "speech", label: "As Said", icon: null },
            { value: "together", label: "All at Once", icon: null },
          ]}
          onChange={(timing) => timing !== m.timing && restyle(host, [clip], { timing }, "Motion Graphics Timing")}
          data-motion-timing
        />
      </div>
    </>
  );
  const skillPicker = (
    <label className="flex flex-col gap-1">
      <Heading>Skill</Heading>
      <Select
        value={skill?.id ?? ""}
        title={skill ? ("text" in skill ? skill.text : skill.description).slice(0, 300) : undefined}
        onChange={(e) => {
          const v = e.target.value;
          if (v === IMPORT_SKILL) void importSkill();
          else if (v !== (skill?.id ?? "")) pickSkill(v || null);
        }}
        data-motion-skill
      >
        <option value="">None</option>
        {skills.map((k) => (
          <option key={k.id} value={k.id}>
            {k.name}
          </option>
        ))}
        {(cloudSkills?.length || (inCloud && skill)) && (
          <optgroup label="Beacon Cloud">
            {(cloudSkills ?? (skill ? [skill] : [])).map((k) => (
              <option key={k.id} value={k.id}>
                {k.name}
              </option>
            ))}
          </optgroup>
        )}
        <option value={IMPORT_SKILL}>Import Skill…</option>
      </Select>
      {skillError ? (
        <span className="text-caption text-danger" data-motion-skill-error>
          {skillError}
        </span>
      ) : (
        skill && (
          <span className="text-caption text-text-faint">
            {planner === "apple" ? "Skills need OpenAI or Claude (Settings › AI)." : "Make and Revise follow it."}
          </span>
        )
      )}
    </label>
  );
  const prompt = (
    <>
      <div className={`flex flex-col gap-1 ${writing ? "opacity-50" : ""}`}>
        <Heading>Prompt</Heading>
        <Toggle
          value={m.source}
          options={[
            { value: "auto", label: "Auto", icon: null },
            { value: "manual", label: "Manual", icon: null },
          ]}
          onChange={(source) => {
            if (source === m.source || writing) return;
            set(source === "manual" && !m.manual ? { source, manual: m.prompt || said || "" } : { source }, source === "manual" ? "Motion Graphics Prompt: Manual" : "Motion Graphics Prompt: Auto");
            if (source === "auto" && !m.prompt) host.run("motion.write", { clip: clip.id });
          }}
          data-motion-source
        />
      </div>
      {auto ? (
        <div className="flex flex-col gap-1">
          <div className={`rounded-md bg-groove px-3 py-2 text-caption ${m.prompt ? "text-text" : "text-text-faint"}`} data-motion-prompt>
            {writing ? "Writing the prompt…" : m.prompt || "Written from what's said here"}
          </div>
          <div className="flex items-center gap-2">
            <Button disabled={busy || needsNet} title={needsNet ? offline : undefined} onClick={() => host.run("motion.write", { clip: clip.id })} data-motion-write>
              {writing ? "Writing…" : m.prompt ? "Write Again" : "Write the Prompt"}
            </Button>
            <Button look="quiet" disabled={!m.prompt || writing} title="Edit as a Manual prompt" onClick={() => set({ source: "manual", manual: m.prompt }, "Copy Motion Graphics Prompt to Manual")}>
              Copy to Manual
            </Button>
          </div>
        </div>
      ) : (
        <label className="flex flex-col gap-1">
          <TextArea
            rows={4}
            placeholder={said || '"A title: Ship faster", "Sarah Chen, head of design", "87% counting up"'}
            value={manual}
            onChange={(e) => setManual(e.target.value)}
            onBlur={saveManual}
            data-motion-prompt
          />
          <span className="text-caption text-text-faint">A title, name, number, list or line, with its words.</span>
        </label>
      )}
    </>
  );
  const referencePicker = (
    <div className="flex flex-col gap-1">
      <Heading>Reference Image</Heading>
      {reference ? (
        <div className="flex items-center gap-2">
          <span className="min-w-0 flex-1 truncate text-caption text-text" title={reference.path} data-motion-reference>
            {reference.name ?? reference.path.split("/").at(-1)}
          </span>
          <Button look="quiet" disabled={busy} onClick={() => host.run("motion.refer", { clip: clip.id, path: null })} data-motion-reference-remove>
            Remove
          </Button>
        </div>
      ) : (
        <Button
          disabled={busy}
          onClick={async () => {
            const path = await host.chooseFile(REFERENCE_EXTENSIONS);
            if (path) host.run("motion.refer", { clip: clip.id, path });
          }}
          data-motion-reference-add
        >
          Add Image…
        </Button>
      )}
      <span className="text-caption text-text-faint">
        {reference && planner === "apple" ? "Needs OpenAI or Claude (Settings › AI)." : "Make copies its design and animates it."}
      </span>
    </div>
  );
  const makeButton = (
    <Button
      look="primary"
      disabled={!prompted || busy || needsNet}
      title={needsNet ? offline : undefined}
      // The prompt being typed is kept as the box loses focus, before this click: it's the one made.
      onClick={() => host.run("motion.make", { clip: clip.id })}
      data-motion-make
    >
      {making ? "Making…" : `${m.takes.length ? "Make Again" : "Make"} · ${planner === "apple" ? "Free" : `~$${cost.toFixed(2)}`}`}
    </Button>
  );
  const revise = (
    <div className="flex flex-col gap-2" data-motion-edit>
      <Heading>What should change?</Heading>
      <TextArea rows={3} placeholder='"Make the logo bigger", "slower", "a blue background"' value={note} onChange={(e) => setNote(e.target.value)} data-motion-note />
      <Button
        look="primary"
        disabled={!note.trim() || busy || needsNet}
        title={needsNet ? offline : "Changes only what you ask, as a new take"}
        onClick={() => host.run("motion.revise", { clip: clip.id, note: note.trim() })}
        data-motion-revise
      >
        {writing || making ? "Revising…" : `Revise · ~$${cost.toFixed(2)}`}
      </Button>
    </div>
  );
  const tools = (
    <div className="flex gap-2">
      <Button look="quiet" className="flex-1" disabled={busy} title={made ? "Edit its code, free, as a new take" : "Write its code yourself, free"} onClick={() => setEditing(true)} data-motion-code>
        {made ? "Edit Code…" : "Write Code…"}
      </Button>
      {made && (
        <Button look="quiet" disabled={busy} title="Redraw at its new size and length (no AI)" onClick={() => host.run("motion.render", { clips: [clip.id] })} data-motion-render>
          Draw Again
        </Button>
      )}
      {page && (
        <Button
          look="quiet"
          title="Show its code in Finder"
          aria-label="Show Code in Finder"
          onClick={() => void host.reveal(page).then((why) => why && replica.status(`Can't show the code: ${why}`))}
          data-motion-reveal
        >
          <Icon name="folder-open" size={14} />
        </Button>
      )}
    </div>
  );
  return (
    <Section>
      <div className="flex flex-col gap-3 py-1" data-motion-tab data-motion-mode={made ? "edit" : "make"}>
        {made ? (
          <>
            {revising ? revise : (
              <>
                {prompt}
                {makeButton}
              </>
            )}
            {!designed && lookAndWords}
          </>
        ) : (
          <>
            {lookAndWords}
            {skillPicker}
            {prompt}
            {referencePicker}
            {makeButton}
          </>
        )}
        {m.takes.length > 1 && (
          <label className="flex flex-col gap-1">
            <Heading>Take</Heading>
            <Select value={String(m.shown)} onChange={(e) => host.run("motion.use", { clip: clip.id, take: Number(e.target.value) }, "Pick Motion Graphics Take")} data-motion-pick>
              {m.takes.map((t, i) => (
                // oxlint-disable-next-line react/no-array-index-key -- a take is known by its number
                <option key={i} value={i}>
                  {i + 1}. {takeName(t)}
                </option>
              ))}
            </Select>
          </label>
        )}
        {error && (
          <div className="flex flex-col items-start gap-2 text-danger" data-motion-error>
            {error}
            {/API key|Apple Intelligence/.test(error) && !settingsOpen && <Button onClick={() => host.app("app.settings:ai")}>Open Settings…</Button>}
          </div>
        )}
        {making && (
          <span className="flex items-start gap-2 text-caption text-text-muted" data-motion-making-note>
            <AiWorking who={planner ?? "openai"} />
            Keep editing meanwhile: if you resize, trim or restyle the clip, it's drawn again to fit when it arrives.
          </span>
        )}
        {tools}
        {editing && <MotionCode host={host} clip={clip.id} html={m.takes[m.shown]?.html ?? ""} onClose={() => setEditing(false)} />}
        <span className="text-caption text-text-faint">
          {made
            ? "To start over, delete it and add a new one."
            : planner === "apple"
              ? "Apple: templates, free. OpenAI and Claude design anything."
              : `Designed by ${planner === "claude" ? "Claude" : "OpenAI"}, charged to your key.`}
        </span>
      </div>
    </Section>
  );
}
