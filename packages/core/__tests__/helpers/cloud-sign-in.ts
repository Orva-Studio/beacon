import { expect } from "bun:test";

/** Beacon Cloud's sign-in (the Worker's OAuth) and its API for the Beacon app (`/mcp/app/*`), as deployed. */
export function signInStandIn() {
  const seen: string[] = [];
  let issued = 0;
  const live = new Set<string>();
  const refreshes = new Set<string>();
  let refuseRefresh = false;
  /** Ask AI's requests, and what its model answers (`message.content`). */
  const ai = { asked: [] as { for: string }[], answer: (_prompt: string): unknown => ({}) };
  /** The account's quality level, as Settings › AI sets it. */
  const quality = { now: "balanced" };
  /** What `/make` was asked for, how each check on it is answered (then done), and the file it gives. */
  const make = { asked: [] as object[], states: [] as (string | number)[], file: "" };
  const pending = new Map<string, { redirect: string; challenge: string }>();
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      seen.push(`${req.method} ${url.pathname}`);
      if (url.pathname === "/oauth/register") return Response.json({ client_id: "client-1" });
      if (url.pathname === "/oauth/token") {
        const f = new URLSearchParams(await req.text());
        if (f.get("grant_type") === "authorization_code") {
          const p = pending.get(f.get("code")!);
          const challenge = Buffer.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(f.get("code_verifier")!)))).toString("base64url");
          if (!p || p.redirect !== f.get("redirect_uri") || p.challenge !== challenge) return Response.json({ error: "invalid_grant" }, { status: 400 });
        } else if (refuseRefresh || !refreshes.delete(f.get("refresh_token")!)) return Response.json({ error: "invalid_grant" }, { status: 400 });
        const access = `at-${++issued}`;
        live.add(access);
        refreshes.add(`rt-${issued}`);
        // The first token is already as good as expired, so the next call refreshes it.
        return Response.json({ access_token: access, refresh_token: `rt-${issued}`, expires_in: issued === 1 ? 30 : 3600 });
      }
      if (!url.pathname.startsWith("/mcp/app/")) return new Response("not found", { status: 404 });
      if (!live.has((req.headers.get("authorization") ?? "").replace("Bearer ", ""))) return new Response("no", { status: 401 });
      if (url.pathname === "/mcp/app/me") return Response.json({ email: "ada@example.com" });
      if (url.pathname === "/mcp/app/account" && req.method === "PATCH") quality.now = ((await req.json()) as { quality: string }).quality;
      if (url.pathname === "/mcp/app/account") return Response.json({ plan: "Creator", left: 412, used: 88, allowance: 600, resets: 1798761600, byAction: { edit: 60, motion: 28 }, unlimited: false, quality: quality.now });
      if (url.pathname === "/mcp/app/ai") {
        const body = (await req.json()) as { for: string; messages: { content: string }[] };
        ai.asked.push(body);
        return Response.json({ message: { content: JSON.stringify(ai.answer(body.messages[0]!.content)) }, credits: 2 });
      }
      if (url.pathname === "/mcp/app/make") {
        make.asked.push((await req.json()) as object);
        return Response.json({ id: `make-${crypto.randomUUID()}`, credits: 2 });
      }
      if (/^\/mcp\/app\/make\/make-[\w-]+\/file$/.test(url.pathname)) return new Response(Bun.file(make.file));
      if (url.pathname.startsWith("/mcp/app/make/")) {
        const state = make.states.shift() ?? "done";
        return typeof state === "number" ? new Response("", { status: state }) : Response.json({ state });
      }
      const skill = { id: "skl-1", name: "Paper cutout", description: "Torn paper", updated: 1 };
      if (url.pathname === "/mcp/app/skills") return Response.json([skill]);
      if (url.pathname === "/mcp/app/skills/skl-1") {
        const files = [["SKILL.md", "rules"], ["notes/type.md", "notes"], ["run.py", "text"]].map(([path, kind]) => ({ path, kind, size: 20 }));
        return Response.json({ ...skill, text: "Cream torn-paper cards.", files });
      }
      if (url.pathname === "/mcp/app/skills/skl-1/files/notes/type.md") return Response.json({ text: "Headlines in Caveat." });
      const ago = (hours: number) => Math.round(Date.now() / 1000 - hours * 3600);
      if (url.pathname === "/mcp/app/jobs")
        return Response.json([
          { id: "job-c", title: "Launch video", state: "running", step: "Rough cut", created: ago(1), root: "job-a" },
          { id: "job-b", title: "Short", state: "done", created: ago(26) },
          { id: "job-a", title: "Launch video", state: "done", created: ago(50) },
        ]);
      return new Response("not found", { status: 404 });
    },
  });
  // The browser: the person signs in and allows it, and Beacon Cloud sends them back to Beacon with a code.
  const browse = async (page: string) => {
    const u = new URL(page);
    expect(u.pathname).toBe("/authorize");
    expect(u.searchParams.get("scope")).toBe("app");
    expect(u.searchParams.get("code_challenge_method")).toBe("S256");
    const code = `code-${pending.size + 1}`;
    pending.set(code, { redirect: u.searchParams.get("redirect_uri")!, challenge: u.searchParams.get("code_challenge")! });
    const back = new URL(u.searchParams.get("redirect_uri")!);
    back.searchParams.set("code", code);
    back.searchParams.set("state", u.searchParams.get("state")!);
    const r = await fetch(back);
    expect(await r.text()).toContain("Signed in to Beacon Cloud");
  };
  return { server, seen, ai, quality, make, browse, live, refuse: () => (refuseRefresh = true) };
}
