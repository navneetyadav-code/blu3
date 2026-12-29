/**
 * Spotify Connect (OAuth authorization-code flow).
 * Needs a Spotify developer app: SPOTIFY_CLIENT_ID, SPOTIFY_CLIENT_SECRET
 * and SPOTIFY_REDIRECT_URI (must exactly match the app settings), set in
 * the web container env. Without them the connect button reports
 * "setup pending" — nothing is faked. Tokens live only in httpOnly
 * cookies on the user's browser, never in code or logs.
 */
export const SPOTIFY_SCOPES =
  "user-top-read user-library-read playlist-read-private user-read-recently-played";

export function spotifyConfig() {
  const clientId = process.env.SPOTIFY_CLIENT_ID?.trim();
  const clientSecret = process.env.SPOTIFY_CLIENT_SECRET?.trim();
  const redirectUri = process.env.SPOTIFY_REDIRECT_URI?.trim();
  return {
    clientId,
    clientSecret,
    redirectUri,
    configured: Boolean(clientId && clientSecret && redirectUri),
  };
}

/**
 * Public origin for browser redirects. Behind the Apache proxy req.url is
 * the internal http://0.0.0.0:3000, so never redirect to it. Prefer the
 * registered Spotify redirect URI origin, then configured frontend URLs,
 * then forwarded host/proto headers; reject internal hosts.
 */
export function publicOrigin(req: {
  url: string;
  headers: { get(name: string): string | null };
}): string {
  const internal = /^(0\.0\.0\.0|localhost|127\.0\.0\.1)(:\d+)?$/;
  const candidates = [
    process.env.SPOTIFY_REDIRECT_URI,
    process.env.FRONTEND_URL,
    process.env.BETTER_AUTH_URL,
    process.env.NEXT_PUBLIC_FRONTEND_URL,
  ];
  for (const c of candidates) {
    if (!c) continue;
    try {
      const u = new URL(c);
      if (!internal.test(u.host)) return u.origin;
    } catch {}
  }
  const host = req.headers.get("x-forwarded-host") || req.headers.get("host");
  const proto = req.headers.get("x-forwarded-proto") || "https";
  if (host && !internal.test(host)) return `${proto}://${host}`;
  return "https://blu3.navneetyadav.duckdns.org";
}

export async function spotifyToken(body: Record<string, string>) {
  const { clientId, clientSecret } = spotifyConfig();
  const res = await fetch("https://accounts.spotify.com/api/token", {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Authorization:
        "Basic " +
        Buffer.from(`${clientId}:${clientSecret}`).toString("base64"),
    },
    body: new URLSearchParams(body),
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) return null;
  return res.json() as Promise<{
    access_token: string;
    refresh_token?: string;
    expires_in: number;
  }>;
}
