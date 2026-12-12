import { expect } from "bun:test";

/** Beacon Cloud's sign-in (the Worker's OAuth) and its API for the Beacon app (`/desktop/*`), as deployed. */
export function signInStandIn() {
  const seen: string[] = [];
  let issued = 0;
  const live = new Set<string>();
  const refreshes = new Set<string>();
  let refuseRefresh = false;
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
      if (!url.pathname.startsWith("/desktop/")) return new Response("not found", { status: 404 });
      if (!live.has((req.headers.get("authorization") ?? "").replace("Bearer ", ""))) return new Response("no", { status: 401 });
      if (url.pathname === "/desktop/me") return Response.json({ email: "ada@example.com" });
      if (url.pathname === "/desktop/account") return Response.json({ plan: "Creator", left: 412, used: 88, unlimited: false });
      const ago = (hours: number) => Math.round(Date.now() / 1000 - hours * 3600);
      if (url.pathname === "/desktop/jobs")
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
  return { server, seen, browse, live, refuse: () => (refuseRefresh = true) };
}
