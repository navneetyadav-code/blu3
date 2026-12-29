import { NextRequest, NextResponse } from "next/server";
import { spotifyConfig, spotifyToken } from "@/lib/spotify";

/**
 * Personalized seeds from the user's own Spotify account: top artists
 * (short + medium term), top tracks, recently played, liked songs and
 * top genres. Returns weighted search queries (most personal first)
 * plus the artist names so the UI can label the feed honestly.
 * If Spotify blocks the data (e.g. app not allowlisted / Premium
 * restriction), `spotifyError` says so instead of silently going generic.
 */
export async function GET(req: NextRequest) {
  const { configured } = spotifyConfig();
  if (!configured) return NextResponse.json({ configured: false, connected: false, queries: [] });

  let access = req.cookies.get("spotify_access")?.value;
  const refresh = req.cookies.get("spotify_refresh")?.value;
  let refreshed: { access_token: string; expires_in: number } | null = null;
  if (!access && refresh) {
    refreshed = await spotifyToken({
      grant_type: "refresh_token",
      refresh_token: refresh,
    }).catch(() => null);
    access = refreshed?.access_token;
  }
  if (!access) return NextResponse.json({ configured: true, connected: false, queries: [] });

  let lastStatus = 0;
  const get = async (path: string) => {
    try {
      const res = await fetch(`https://api.spotify.com/v1${path}`, {
        headers: { Authorization: `Bearer ${access}` },
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) { lastStatus = res.status; return null; }
      return res.json();
    } catch {
      return null;
    }
  };

  const [me, topShort, topMed, topTracks, liked, recent] = await Promise.all([
    get("/me"),
    get("/me/top/artists?limit=8&time_range=short_term"),
    get("/me/top/artists?limit=10&time_range=medium_term"),
    get("/me/top/tracks?limit=10&time_range=short_term"),
    get("/me/tracks?limit=30"),
    get("/me/player/recently-played?limit=30"),
  ]);

  const artistCount = new Map<string, number>();
  const bump = (name?: string, w = 1) => {
    if (name) artistCount.set(name, (artistCount.get(name) ?? 0) + w);
  };
  for (const a of topShort?.items ?? []) bump(a.name, 5);
  for (const a of topMed?.items ?? []) bump(a.name, 4);
  for (const t of topTracks?.items ?? []) bump(t.artists?.[0]?.name, 3);
  for (const item of recent?.items ?? []) bump(item.track?.artists?.[0]?.name, 2);
  for (const item of liked?.items ?? []) bump(item.track?.artists?.[0]?.name, 1);

  const topArtists = [...artistCount.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([name]) => name);

  const genreCount = new Map<string, number>();
  for (const a of [...(topShort?.items ?? []), ...(topMed?.items ?? [])])
    for (const g of a.genres ?? []) genreCount.set(g, (genreCount.get(g) ?? 0) + 1);
  const genres = [...genreCount.entries()].sort((a, b) => b[1] - a[1]).map(([g]) => g);

  const queries: string[] = [];
  for (const name of topArtists.slice(0, 6)) queries.push(`${name} songs`);
  for (const t of (topTracks?.items ?? []).slice(0, 3))
    queries.push(`${t.name} ${t.artists?.[0]?.name ?? ""}`.trim());
  for (const name of topArtists.slice(6, 9)) queries.push(`${name} hits`);
  for (const g of genres.slice(0, 2)) queries.push(`${g} songs`);

  const unique = [...new Set(queries)].slice(0, 12);
  const res = NextResponse.json({
    configured: true,
    connected: true,
    source: unique.length ? "spotify" : "none",
    displayName: me?.display_name ?? null,
    topArtists: topArtists.slice(0, 5),
    genres: genres.slice(0, 3),
    queries: unique,
    ...(unique.length === 0
      ? { spotifyError: `Spotify connected hai lekin data nahi mila (HTTP ${lastStatus || "?"}). App allowlist/Premium restriction ho sakti hai.` }
      : {}),
  });
  if (refreshed) {
    res.cookies.set("spotify_access", refreshed.access_token, {
      httpOnly: true, sameSite: "lax", path: "/", secure: true,
      maxAge: refreshed.expires_in,
    });
  }
  return res;
}
