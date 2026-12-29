import { NextRequest, NextResponse } from "next/server";

/** Lyrics via LRCLIB (free, no key). Returns plain + synced lyrics. */
export async function GET(req: NextRequest) {
  const track = req.nextUrl.searchParams.get("track")?.trim();
  const artist = req.nextUrl.searchParams.get("artist")?.trim() ?? "";
  if (!track) return NextResponse.json({ lyrics: null });

  const clean = (v: string) =>
    v
      .replace(/\(.*?\)|\[.*?\]/g, "")
      .replace(/\b(official|video|audio|lyrics?|hd|4k|full song)\b/gi, "")
      .replace(/\s+/g, " ")
      .trim();

  try {
    const url = new URL("https://lrclib.net/api/get");
    url.searchParams.set("track_name", clean(track));
    if (artist) url.searchParams.set("artist_name", clean(artist));
    const res = await fetch(url, {
      headers: { "User-Agent": "Blu3 (https://blu3.navneetyadav.duckdns.org)" },
      signal: AbortSignal.timeout(6000),
    });
    if (res.ok) {
      const data = await res.json();
      return NextResponse.json({
        lyrics: data.plainLyrics ?? null,
        syncedLyrics: data.syncedLyrics ?? null,
        source: "LRCLIB",
      });
    }
    // Fallback: search
    const sUrl = new URL("https://lrclib.net/api/search");
    sUrl.searchParams.set("q", `${clean(track)} ${clean(artist)}`.trim());
    const sRes = await fetch(sUrl, {
      headers: { "User-Agent": "Blu3 (https://blu3.navneetyadav.duckdns.org)" },
      signal: AbortSignal.timeout(6000),
    });
    if (sRes.ok) {
      const list = await sRes.json();
      const first = Array.isArray(list) ? list[0] : null;
      if (first) {
        return NextResponse.json({
          lyrics: first.plainLyrics ?? null,
          syncedLyrics: first.syncedLyrics ?? null,
          source: "LRCLIB",
        });
      }
    }
  } catch {}
  return NextResponse.json({ lyrics: null, syncedLyrics: null });
}
