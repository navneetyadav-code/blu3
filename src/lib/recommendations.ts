import type { Track } from "@/utils/types";
import {
  rankTracks, tasteQueries, noveltyQueries, nextArtistsAfter, topTasteArtists, recentlyHeard, moodQueries, detectContext,
} from "@/lib/taste";

/**
 * Autoplay radio + personal feed sections, seeded by taste v2.
 * Sections: Made for you / Because you listened to X / Jump back in /
 * Discover (~15% exploration). Autoplay interleaves the ranked sections
 * (~55% made, ~30% because, ~15% discover) so radio stays personal
 * without going stale. Query results cached 5 min in memory; all
 * section fetches run in parallel and never block playback.
 */
export interface FeedSection { id: string; title: string; tracks: Track[] }

const cache = new Map<string, { at: number; tracks: Track[] }>();
async function fetchTracks(query: string): Promise<Track[]> {
  const hit = cache.get(query);
  if (hit && Date.now() - hit.at < 5 * 60_000) return hit.tracks;
  try {
    const res = await fetch(`/api/search?q=${encodeURIComponent(query)}`);
    const data = await res.json();
    const tracks = (data.tracks ?? []) as Track[];
    cache.set(query, { at: Date.now(), tracks });
    if (cache.size > 60) cache.delete(cache.keys().next().value as string);
    return tracks;
  } catch {
    return hit?.tracks ?? [];
  }
}

const FALLBACK_QUERIES = [
  "trending hindi songs", "latest bollywood songs",
  "punjabi hits", "arijit singh songs",
];

export function recommendationQueries(seed: Track | null): string[] {
  if (!seed) return FALLBACK_QUERIES;
  const artist = seed.artists?.[0]?.name?.trim();
  const queries: string[] = [];
  if (artist) {
    queries.push(`${artist} songs`, `${artist} hits`);
    for (const next of nextArtistsAfter(artist, 2)) queries.push(`${next} songs`);
  }
  queries.unshift(...moodQueries(seed));
  if (seed.name) queries.push(`${seed.name} similar songs`);
  queries.push(...FALLBACK_QUERIES.slice(0, 2));
  return [...new Set(queries)];
}

function interleave(lists: Track[][], limit: number, exclude: Set<string>): Track[] {
  const seen = new Set(exclude);
  const out: Track[] = [];
  const maxLen = Math.max(0, ...lists.map((l) => l.length));
  for (let i = 0; i < maxLen && out.length < limit; i++) {
    for (const list of lists) {
      const track = list[i];
      if (!track?.videoId || seen.has(track.videoId)) continue;
      seen.add(track.videoId);
      out.push(track);
      if (out.length >= limit) break;
    }
  }
  return out;
}

async function fetchQueries(queries: string[]): Promise<Track[][]> {
  const lists = await Promise.allSettled(queries.map(fetchTracks));
  return lists.map((l) => (l.status === "fulfilled" ? l.value : []));
}

export async function fetchFeedSections(opts: {
  seed: Track | null;
  recent?: Track[];
  personalQueries?: string[];
  excludeVideoIds?: Set<string>;
}): Promise<FeedSection[]> {
  const { seed, recent = [], personalQueries = [] } = opts;
  const exclude = new Set(opts.excludeVideoIds ?? []);
  if (seed?.videoId) exclude.add(seed.videoId);
  const seedArtist = seed?.artists?.[0]?.name?.trim();
  const becauseArtist = seedArtist || recent[0]?.artists?.[0]?.name?.trim();

  const madeQueries = [...new Set([...moodQueries(seed), ...(personalQueries.length ? personalQueries : tasteQueries())])].slice(0, 7);
  const becauseQueries = becauseArtist
    ? [...new Set([
        `${becauseArtist} songs`, `${becauseArtist} hits`,
        ...nextArtistsAfter(becauseArtist, 2).map((a) => `${a} songs`),
      ])]
    : [];
  const discoverQueries = noveltyQueries(3);

  const [madeLists, becauseLists, discoverLists] = await Promise.all([
    fetchQueries(madeQueries.length ? madeQueries : FALLBACK_QUERIES),
    fetchQueries(becauseQueries),
    fetchQueries(discoverQueries),
  ]);

  const used = new Set(exclude);
  // Anti-repeat: recently played (room history) excluded from Made for
  // you / Because / Discover / autoplay; only Jump back in repeats.
  recent.forEach((t, i) => {
    if (t?.videoId && (i < 3 || recentlyHeard(t.videoId))) used.add(t.videoId);
  });
  const made = rankTracks(interleave(madeLists, 36, used), seedArtist).slice(0, 18);
  made.forEach((t) => used.add(t.videoId));
  const because = rankTracks(interleave(becauseLists, 24, used), becauseArtist).slice(0, 12);
  because.forEach((t) => used.add(t.videoId));
  const known = new Set(topTasteArtists(20).map((a) => a.toLowerCase()));
  const discoverPool = interleave(discoverLists, 30, used);
  const discover = rankTracks(
    [...discoverPool.filter((t) => !known.has((t.artists?.[0]?.name ?? "").toLowerCase())),
     ...discoverPool.filter((t) => known.has((t.artists?.[0]?.name ?? "").toLowerCase()))],
    seedArtist,
  ).slice(0, 12);
  const jumpSeen = new Set<string>();
  const jump = recent.filter((t) => {
    if (!t?.videoId || jumpSeen.has(t.videoId)) return false;
    jumpSeen.add(t.videoId);
    return true;
  }).slice(0, 12);

  const sections: FeedSection[] = [];
  if (made.length) sections.push({ id: "made", title: "Made for you", tracks: made });
  if (because.length && becauseArtist) {
    sections.push({ id: "because", title: `Because you listened to ${becauseArtist}`, tracks: because });
  }
  if (jump.length) sections.push({ id: "jump", title: "Jump back in", tracks: jump });
  if (discover.length) sections.push({ id: "discover", title: "Discover", tracks: discover });
  return sections;
}

/** Autoplay radio: weighted interleave of the ranked feed sections. */
export async function fetchRecommendations(
  seed: Track | null,
  excludeVideoIds: Set<string> = new Set(),
  limit = 20,
  personalQueries: string[] = [],
  recent: Track[] = [],
): Promise<Track[]> {
  const sections = await fetchFeedSections({ seed, recent, personalQueries, excludeVideoIds });
  return interleaveSections(sections, limit, excludeVideoIds);
}

export function interleaveSections(
  sections: FeedSection[], limit: number, exclude: Set<string> = new Set(),
): Track[] {
  const byId = Object.fromEntries(sections.map((s) => [s.id, s.tracks]));
  const pattern = ["made", "made", "because", "made", "discover", "because", "made"];
  const idx: Record<string, number> = {};
  const seen = new Set(exclude);
  const out: Track[] = [];
  let guard = 0;
  while (out.length < limit && guard++ < limit * 8) {
    let progressed = false;
    for (const id of pattern) {
      const list = byId[id] ?? [];
      while ((idx[id] ?? 0) < list.length && seen.has(list[idx[id] ?? 0].videoId)) idx[id]++;
      const track = list[idx[id] ?? 0];
      if (!track) continue;
      idx[id] = (idx[id] ?? 0) + 1;
      seen.add(track.videoId);
      out.push(track);
      progressed = true;
      if (out.length >= limit) break;
    }
    if (!progressed) break;
  }
  return out;
}
