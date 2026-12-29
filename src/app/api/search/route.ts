import { NextRequest, NextResponse } from "next/server";

const API_URL = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";

// In-memory cache: search results for the same query are identical for
// everyone, so repeat searches (Browse categories, popular queries) skip
// the slow upstream round-trip entirely.
const TTL_MS = 10 * 60 * 1000;
const MAX_ENTRIES = 500;
const cache = new Map<string, { at: number; body: unknown }>();
const inflight = new Map<string, Promise<unknown | null>>();

async function fetchUpstream(q: string): Promise<unknown | null> {
  try {
    const res = await fetch(
      `${API_URL}/api/search?q=${encodeURIComponent(q)}`,
      { signal: AbortSignal.timeout(5000) },
    );
    if (res.ok) return await res.json();
  } catch {}
  return null;
}

export async function GET(req: NextRequest) {
  const q = req.nextUrl.searchParams.get("q");
  if (!q?.trim()) return NextResponse.json({ tracks: [] });

  const key = q.trim().toLowerCase();
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) {
    return NextResponse.json(hit.body, {
      headers: {
        "Cache-Control": "public, max-age=300, stale-while-revalidate=600",
        "X-Cache": "HIT",
      },
    });
  }

  // Dedupe concurrent identical searches into one upstream call.
  let pending = inflight.get(key);
  if (!pending) {
    pending = fetchUpstream(q.trim()).finally(() => inflight.delete(key));
    inflight.set(key, pending);
  }
  const body = await pending;

  if (body) {
    if (cache.size >= MAX_ENTRIES) {
      const oldest = cache.keys().next().value;
      if (oldest) cache.delete(oldest);
    }
    cache.set(key, { at: Date.now(), body });
    return NextResponse.json(body, {
      headers: {
        "Cache-Control": "public, max-age=300, stale-while-revalidate=600",
        "X-Cache": "MISS",
      },
    });
  }

  // Upstream failed: serve stale cache if we have it, else empty (unchanged).
  if (hit) return NextResponse.json(hit.body, { headers: { "X-Cache": "STALE" } });
  return NextResponse.json({ tracks: [] });
}
