import { jobSignal } from "@beacon/media";

/** The sign-in from Settings › AI (OAuth tokens, JSON), kept by the feature, not typed by the user. */
export const SESSION = "beacon-cloud-sign-in";
/** The beta's access token from Orva, typed in Your Keys, still taken when nobody signed in. */
export const TOKEN = "beacon-cloud-token";
/** Beacon Cloud's web app: an edit's page, the account. */
export const CLOUD_WEB = "https://app.beaconedit.com";

/** Beacon Cloud's API, for an access token; `BEACON_CLOUD_URL` points it elsewhere (a test, another deployment). */
export const api = () => (process.env.BEACON_CLOUD_URL ?? "https://richardbray89--beacon-cloud-api.us-east.modal.run").replace(/\/$/, "");
/** Where Beacon signs in (the remote MCP's OAuth) and its API as the person signed in (`/mcp/app`); `BEACON_CLOUD_AUTH` for a test. */
const auth = () => (process.env.BEACON_CLOUD_AUTH ?? "https://mcp.beaconedit.com").replace(/\/$/, "");

interface Session {
  client: string;
  access: string;
  refresh?: string;
  /** Milliseconds since the epoch. */
  expires: number;
  email?: string;
}

export interface Secrets {
  secret?: (id: string) => Promise<string | undefined>;
  saveSecret?: (id: string, value: string | null) => Promise<void>;
}

/** Where calls go and with what: the person signed in, through Beacon Cloud's sign-in, else an access token. */
export interface Credential {
  base: string;
  token: string;
  email?: string;
  signedIn: boolean;
  /** A signed-in token's expiry (ms); `call` renews it before then, so a long upload outlives its first token. */
  expires?: number;
  /** A fresh one (refreshed when `force`, as after a 401). */
  renew?: (force?: boolean) => Promise<Credential | undefined>;
}

/** Opens a page in the browser; a test swaps it. */
export let openPage: (url: string) => void = (url) => void Bun.spawn([process.platform === "darwin" ? "/usr/bin/open" : "xdg-open", url], { stdout: "ignore", stderr: "ignore" });
export function setOpenPage(open: (url: string) => void) {
  openPage = open;
}

const b64url = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url");
const random = () => b64url(crypto.getRandomValues(new Uint8Array(32)));

async function tokens(body: Record<string, string>): Promise<{ access_token: string; refresh_token?: string; expires_in?: number }> {
  const r = await fetch(`${auth()}/oauth/token`, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(body) });
  if (!r.ok) throw Object.assign(new Error(`Beacon Cloud's sign-in refused (${r.status}) ${(await r.text()).slice(0, 200)}`), { status: r.status });
  return (await r.json()) as { access_token: string; refresh_token?: string; expires_in?: number };
}

const sessionOf = (client: string, t: { access_token: string; refresh_token?: string; expires_in?: number }, email?: string): Session => ({
  client,
  access: t.access_token,
  ...(t.refresh_token ? { refresh: t.refresh_token } : {}),
  expires: Date.now() + (t.expires_in ?? 3600) * 1000,
  ...(email ? { email } : {}),
});

// One refresh at a time: a refresh token is used once, so two at once would sign the second out.
let refreshing: Promise<Session> | undefined;

async function refreshed(s: Session, secrets: Secrets): Promise<Session> {
  refreshing ??= (async () => {
    try {
      if (!s.refresh) throw Object.assign(new Error("no refresh token"), { status: 400 });
      const next = sessionOf(s.client, await tokens({ grant_type: "refresh_token", refresh_token: s.refresh, client_id: s.client }), s.email);
      await secrets.saveSecret?.(SESSION, JSON.stringify(next));
      return next;
    } catch (e) {
      // Refused (revoked, expired): signed out, so Settings offers Sign In again. Offline keeps the session.
      const status = (e as { status?: number }).status;
      if (status && status >= 400 && status < 500) await secrets.saveSecret?.(SESSION, null);
      throw status ? new Error("Beacon Cloud signed you out: sign in again in Settings › AI (Beacon Cloud)") : e;
    } finally {
      refreshing = undefined;
    }
  })();
  return refreshing;
}

/** How to call Beacon Cloud now, or undefined when nobody is signed in and no access token is set. */
export async function credential(secrets: Secrets, force = false): Promise<Credential | undefined> {
  const raw = await secrets.secret?.(SESSION);
  if (raw) {
    let s = JSON.parse(raw) as Session;
    if (force || s.expires - 60_000 < Date.now()) s = await refreshed(s, secrets);
    return { base: `${auth()}/mcp/app`, token: s.access, signedIn: true, expires: s.expires, renew: (f) => credential(secrets, f), ...(s.email ? { email: s.email } : {}) };
  }
  const token = await secrets.secret?.(TOKEN);
  return token ? { base: api(), token, signedIn: false } : undefined;
}

export async function needCredential(secrets: Secrets): Promise<Credential> {
  const c = await credential(secrets);
  if (!c) throw new Error("not signed in to Beacon Cloud: sign in in Settings › AI (Beacon Cloud)");
  return c;
}

/** Updates `c` in place with a renewed token, so every later call with it uses the new one. */
async function renew(c: Credential, force: boolean) {
  const next = await c.renew?.(force);
  if (!next) throw new Error("not signed in to Beacon Cloud: sign in in Settings › AI (Beacon Cloud)");
  Object.assign(c, next);
}

export async function call<T>(c: Credential, path: string, init: RequestInit = {}): Promise<T> {
  const signal = jobSignal() && init.signal ? AbortSignal.any([jobSignal()!, init.signal]) : (jobSignal() ?? init.signal ?? undefined);
  if (c.renew && c.expires !== undefined && c.expires - 60_000 < Date.now()) await renew(c, false);
  const send = () => fetch(`${c.base}${path}`, { ...init, ...(signal ? { signal } : {}), headers: { Authorization: `Bearer ${c.token}`, ...init.headers } });
  let r = await send();
  // Revoked or expired early: one refresh, then the same request again (a PUT's body is a file slice, readable twice).
  if (r.status === 401 && c.renew) {
    await renew(c, true);
    r = await send();
  }
  if (r.status === 401 || r.status === 403) throw new Error(c.signedIn ? "Beacon Cloud refused the sign-in: sign out and in again in Settings › AI" : "Beacon Cloud refused the access token: check it in Settings › AI");
  if (!r.ok && r.headers.get("content-type")?.includes("json")) {
    // Why, in its own words, written for people ("this needs about 10 credits and you have 4…").
    const { detail } = (await r.clone().json().catch(() => ({}))) as { detail?: unknown };
    if (typeof detail === "string") throw new Error(`Beacon Cloud: ${detail}`);
  }
  if (!r.ok) throw new Error(`Beacon Cloud: ${init.method ?? "GET"} ${path} failed (${r.status}) ${(await r.text()).slice(0, 300)}`);
  return (await r.json()) as T;
}

const DONE = `<!doctype html><meta charset="utf-8"><title>Beacon</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0b0d0c;color:#c9d1cc;font:15px/1.55 -apple-system,system-ui,sans-serif}h1{color:#f2f5f3;font-size:24px}</style><main><h1>MESSAGE</h1><p>You can close this tab and go back to Beacon.</p></main>`;

/**
 * Signs in through the browser: Beacon registers itself with Beacon Cloud's sign-in (OAuth, as an agent connecting to
 * its MCP does), opens its page (Google, then Sign In), and takes the answer on a port of this Mac (RFC 8252), with
 * PKCE. Saves the tokens; gives up after five minutes, or when cancelled.
 */
export async function signIn(secrets: Secrets, progress?: (stage: string) => void): Promise<{ email?: string }> {
  const state = random();
  const verifier = random();
  const challenge = b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
  let answer: (v: { code: string } | { error: string }) => void = () => {};
  const answered = new Promise<{ code: string } | { error: string }>((resolve) => (answer = resolve));
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      const url = new URL(req.url);
      if (url.pathname !== "/callback") return new Response("Not found", { status: 404 });
      if (url.searchParams.get("state") !== state) return new Response("This sign-in isn't Beacon's latest: start again from Settings", { status: 400 });
      const code = url.searchParams.get("code");
      answer(code ? { code } : { error: url.searchParams.get("error") ?? "no answer" });
      const page = DONE.replace("MESSAGE", code ? "Signed in to Beacon Cloud" : "Sign-in cancelled");
      return new Response(page, { headers: { "Content-Type": "text/html; charset=utf-8" } });
    },
  });
  try {
    const redirect = `http://127.0.0.1:${server.port}/callback`;
    const reg = await fetch(`${auth()}/oauth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ client_name: "Beacon", redirect_uris: ["http://127.0.0.1/callback"], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none" }),
    });
    if (!reg.ok) throw new Error(`Beacon Cloud's sign-in couldn't be reached (${reg.status})`);
    const { client_id: client } = (await reg.json()) as { client_id: string };
    const url = new URL(`${auth()}/authorize`);
    for (const [k, v] of Object.entries({ response_type: "code", client_id: client, redirect_uri: redirect, scope: "app", state, code_challenge: challenge, code_challenge_method: "S256" })) url.searchParams.set(k, v);
    progress?.("Waiting for you to sign in, in your browser");
    openPage(url.toString());
    const signal = jobSignal();
    const got = await Promise.race([
      answered,
      new Promise<never>((_, reject) => {
        const t = setTimeout(() => reject(new Error("sign-in timed out: try again from Settings › AI")), 5 * 60_000);
        signal?.addEventListener("abort", () => (clearTimeout(t), reject(new Error("cancelled"))));
      }),
    ]);
    if ("error" in got) throw new Error(got.error === "access_denied" ? "sign-in cancelled" : `sign-in failed: ${got.error}`);
    const t = await tokens({ grant_type: "authorization_code", code: got.code, redirect_uri: redirect, client_id: client, code_verifier: verifier });
    const me = await fetch(`${auth()}/mcp/app/me`, { headers: { Authorization: `Bearer ${t.access_token}` } });
    const email = me.ok ? ((await me.json()) as { email?: string }).email : undefined;
    await secrets.saveSecret?.(SESSION, JSON.stringify(sessionOf(client, t, email)));
    return email ? { email } : {};
  } finally {
    void server.stop(true);
  }
}
