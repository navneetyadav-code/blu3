import type { Track } from "@/utils/types";
import { apiFetch } from "@/lib/api";

/**
 * Taste v2 — implicit-feedback personalization (no Spotify needed).
 * Strong signals: like/repeat/complete boost hard; early skip suppresses
 * the track and, after repeated skips, the whole artist. Language /
 * genre / era affinity is inferred from artist, search and track names.
 * Session sequence transitions (artist A -> B) boost B after A.
 * Ranking reserves ~15% of slots for novelty (exploration). Profile
 * syncs per signed-in user via blu3-server /api/taste (merge, see
 * syncTaste); localStorage remains the offline source of truth.
 */
const KEY = "blu3_taste_v2";
const LEGACY_KEY = "blu3_taste_v1";
const DAY = 864e5;
export const EXPLORATION_RATE = 0.15;

interface ArtistStat { score: number; last: number; plays: number; skips: number }
interface TrackStat { plays: number; skips: number; completes: number; likes: number; last: number }
type Facet = Record<string, number>;
export interface Taste {
  artists: Record<string, ArtistStat>;
  tracks: Record<string, TrackStat>;
  searches: string[];
  session: string[];
  onboard: string[];
  transitions: Record<string, Record<string, number>>;
  facets: { language: Facet; genre: Facet; era: Facet };
  lastArtist: string;
  heard: Record<string, number>; // videoId -> last played ts (anti-repeat cooldown)
  updatedAt: number;
}
const empty = (): Taste => ({
  artists: {}, tracks: {}, searches: [], session: [], onboard: [],
  transitions: {}, facets: { language: {}, genre: {}, era: {} },
  lastArtist: "", heard: {}, updatedAt: 0,
});

let cache: Taste | null = null;
function normalize(raw: any): Taste {
  const t = { ...empty(), ...(raw ?? {}) } as Taste;
  t.facets = { ...empty().facets, ...(raw?.facets ?? {}) };
  for (const a of Object.values(t.artists)) { a.plays ??= 0; a.skips ??= 0; }
  for (const s of Object.values(t.tracks)) s.likes ??= 0;
  return t;
}
export function loadTaste(): Taste {
  if (cache) return cache;
  try {
    const raw = localStorage.getItem(KEY) ?? localStorage.getItem(LEGACY_KEY);
    if (raw) { cache = normalize(JSON.parse(raw)); return cache; }
  } catch {}
  cache = empty();
  return cache;
}
let pushTimer: ReturnType<typeof setTimeout> | null = null;
function save(t: Taste, sync = true) {
  t.artists = Object.fromEntries(
    Object.entries(t.artists).sort((a, b) => Math.abs(b[1].score) - Math.abs(a[1].score)).slice(0, 80),
  );
  t.tracks = Object.fromEntries(
    Object.entries(t.tracks).sort((a, b) => b[1].last - a[1].last).slice(0, 250),
  );
  t.transitions = Object.fromEntries(
    Object.entries(t.transitions).slice(0, 60).map(([from, to]) => [
      from, Object.fromEntries(Object.entries(to).sort((a, b) => b[1] - a[1]).slice(0, 8)),
    ]),
  );
  t.updatedAt = Date.now();
  cache = t;
  const write = () => { try { localStorage.setItem(KEY, JSON.stringify(t)); } catch {} };
  if (typeof requestIdleCallback === "function") requestIdleCallback(write, { timeout: 2000 });
  else setTimeout(write, 0);
  if (sync) { // debounced server push; failures are silent (offline-first)
    if (pushTimer) clearTimeout(pushTimer);
    pushTimer = setTimeout(() => { void pushTaste(); }, 5000);
  }
}

const decay = (last: number) => Math.pow(0.5, (Date.now() - last) / (30 * DAY));
function bumpArtist(t: Taste, name: string | undefined, delta: number) {
  if (!name?.trim()) return;
  const key = name.trim();
  const cur = t.artists[key] ?? { score: 0, last: Date.now(), plays: 0, skips: 0 };
  cur.score = Math.max(-40, Math.min(60, cur.score * decay(cur.last) + delta));
  cur.last = Date.now();
  t.artists[key] = cur;
}

// ── Facet inference (language / genre / era) ─────────────────────────
const FACET_HINTS: { kind: keyof Taste["facets"]; value: string; re: RegExp; query: string }[] = [
  { kind: "language", value: "punjabi", re: /punjabi|diljit|aujla|ap dhillon|sidhu|jass manak|ammy|harrdy|guru randhawa|honey singh|badshah/i, query: "punjabi hits" },
  { kind: "language", value: "hindi", re: /hindi|bollywood|arijit|shreya|atif|sonu nigam|udit|alka|neha kakkar|darshan|jubin|armaan/i, query: "hindi hits" },
  { kind: "language", value: "english", re: /english|taylor swift|ed sheeran|justin bieber|billie|dua lipa|weeknd|bruno|arijit.*english/i, query: "english pop hits" },
  { kind: "language", value: "tamil", re: /tamil|anirudh|sid sriram|yuvan|harris jayaraj/i, query: "tamil hits" },
  { kind: "language", value: "telugu", re: /telugu|sid sriram|thaman|devi sri/i, query: "telugu hits" },
  { kind: "language", value: "bengali", re: /bengali|bangla|arijit.*bangla|nachiketa/i, query: "bengali songs" },
  { kind: "language", value: "bhojpuri", re: /bhojpuri|pawan singh|khesari/i, query: "bhojpuri hits" },
  { kind: "genre", value: "lofi", re: /lofi|lo-fi|chill|study beats/i, query: "lofi hindi songs" },
  { kind: "genre", value: "romantic", re: /romantic|love song|ishq|pyaar|mohabbat/i, query: "romantic hindi songs" },
  { kind: "genre", value: "hiphop", re: /rap|hip hop|divine|emiway|kr$na|krishna|seedhe maut/i, query: "indian hip hop" },
  { kind: "genre", value: "party", re: /party|dance|club|dj |remix/i, query: "party songs bollywood" },
  { kind: "genre", value: "sufi", re: /sufi|qawwali|nusrat|rahat fateh/i, query: "sufi songs" },
  { kind: "genre", value: "devotional", re: /bhajan|aarti|devotional|hanuman|krishna bhajan/i, query: "devotional songs" },
  { kind: "genre", value: "indie", re: /indie|anuv jain|prateek kuhad|local train/i, query: "indie hindi songs" },
  { kind: "era", value: "90s", re: /90s|90's|kumar sanu|alka yagnik|udit narayan/i, query: "90s bollywood hits" },
  { kind: "era", value: "retro", re: /old songs|retro|classic|kishore|lata|rafi|mukesh|asha bhosle/i, query: "old bollywood classics" },
  { kind: "era", value: "2000s", re: /2000s|himesh|kk songs|shaan/i, query: "2000s bollywood hits" },
  { kind: "era", value: "new", re: /new song|latest|202[4-6]|fresh/i, query: "new hindi songs 2026" },
];
function bumpFacets(t: Taste, text: string, delta: number) {
  for (const h of FACET_HINTS) {
    if (h.re.test(text)) {
      const f = t.facets[h.kind];
      f[h.value] = Math.max(-20, Math.min(40, (f[h.value] ?? 0) + delta));
    }
  }
}
export function topFacets(limit = 3): { kind: string; value: string; query: string }[] {
  const t = loadTaste();
  return FACET_HINTS
    .map((h) => ({ ...h, score: t.facets[h.kind][h.value] ?? 0 }))
    .filter((h) => h.score > 1)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(({ kind, value, query }) => ({ kind, value, query }));
}

export type Signal = "play" | "skip" | "complete" | "repeat" | "like" | "unlike" | "add" | "search";
const WEIGHT: Record<Signal, number> = {
  play: 1.5, skip: -7, complete: 6, repeat: 8, like: 10, unlike: -8, add: 3, search: 2,
};

export function recordSignal(signal: Signal, track?: Track | null, query?: string) {
  const t = loadTaste();
  if (query?.trim()) {
    t.searches = [query.trim(), ...t.searches.filter((q) => q !== query.trim())].slice(0, 20);
    bumpFacets(t, query, 1.5);
  }
  if (track) {
    const artist = track.artists?.[0]?.name;
    bumpArtist(t, artist, WEIGHT[signal]);
    const facetDelta = signal === "skip" || signal === "unlike" ? -1.5
      : signal === "like" || signal === "repeat" || signal === "complete" ? 2 : 0.8;
    bumpFacets(t, `${artist ?? ""} ${track.name ?? ""}`, facetDelta);
    if (signal !== "skip" && signal !== "unlike") noteMood(track, signal === "like" || signal === "complete" || signal === "repeat");
    if (artist && t.artists[artist]) {
      if (signal === "play" || signal === "repeat") t.artists[artist].plays++;
      if (signal === "skip") t.artists[artist].skips++;
    }
    const id = track.videoId || track.id;
    if (id && (signal === "play" || signal === "complete" || signal === "repeat")) {
      markHeard(id);
    }
    if (id) {
      const st = t.tracks[id] ?? { plays: 0, skips: 0, completes: 0, likes: 0, last: 0 };
      if (signal === "play" || signal === "repeat") st.plays++;
      if (signal === "skip") st.skips++;
      if (signal === "complete") st.completes++;
      if (signal === "like") st.likes++;
      if (signal === "unlike") st.likes = Math.max(0, st.likes - 1);
      st.last = Date.now();
      t.tracks[id] = st;
    }
    if (artist && (signal === "play" || signal === "complete" || signal === "like" || signal === "repeat")) {
      // Sequence transition: previous artist -> this artist.
      if (t.lastArtist && t.lastArtist !== artist && signal !== "complete") {
        const to = (t.transitions[t.lastArtist] ??= {});
        to[artist] = Math.min(20, (to[artist] ?? 0) + (signal === "like" ? 2 : 1));
      }
      t.lastArtist = artist;
      t.session = [artist, ...t.session.filter((a) => a !== artist)].slice(0, 8);
    }
  }
  save(t);
}

export function recordOnboard(artist: string) {
  const t = loadTaste();
  if (!t.onboard.includes(artist)) t.onboard.push(artist);
  bumpArtist(t, artist, 8);
  bumpFacets(t, artist, 2);
  save(t);
}

/** Artists the user keeps skipping: suppressed from queries and ranking. */
export function isArtistSuppressed(name: string): boolean {
  const a = loadTaste().artists[name];
  return !!a && a.skips >= 3 && a.skips > a.plays && a.score < 2;
}
export function topTasteArtists(limit = 6): string[] {
  const t = loadTaste();
  return Object.entries(t.artists)
    .map(([name, s]) => ({ name, score: s.score * decay(s.last) }))
    .filter((a) => a.score > 0 && !isArtistSuppressed(a.name))
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((a) => a.name);
}
export function hasTaste(): boolean {
  const t = loadTaste();
  return Object.keys(t.artists).length > 0 || t.onboard.length > 0;
}
/** Artists usually played after `from` (session sequence), strongest first. */
export function nextArtistsAfter(from: string | undefined, limit = 3): string[] {
  if (!from) return [];
  const to = loadTaste().transitions[from] ?? {};
  return Object.entries(to)
    .filter(([name]) => !isArtistSuppressed(name))
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([name]) => name);
}

export const NOVELTY_QUERIES = [
  "new hindi songs 2026", "underrated hindi songs", "fresh punjabi songs",
  "indie hindi songs", "new english pop songs", "trending reels songs",
  "new romantic songs", "viral lofi songs",
];
export function noveltyQueries(limit = 2): string[] {
  const day = new Date().getDate();
  const topLang = topFacets(3).find((f) => f.kind === "language")?.value;
  const pool = topLang === "punjabi"
    ? ["fresh punjabi songs", "new punjabi songs 2026", ...NOVELTY_QUERIES]
    : topLang === "english"
      ? ["new english pop songs", "underrated english songs", ...NOVELTY_QUERIES]
      : NOVELTY_QUERIES;
  return [...new Set(pool)].slice(day % 3, (day % 3) + limit);
}
function timeOfDayQuery(): string {
  const h = new Date().getHours();
  if (h < 6) return "late night lofi songs";
  if (h < 11) return "morning chill songs";
  if (h < 17) return "feel good hindi songs";
  if (h < 22) return "evening romantic songs";
  return "night drive songs";
}

/** Weighted personal queries: session + transitions, long-term taste,
 *  cold-start picks, facet affinity, ~15% exploration, time of day. */
export function tasteQueries(): string[] {
  const t = loadTaste();
  const queries: string[] = [...moodQueries()];
  for (const a of t.session.slice(0, 2)) {
    if (!isArtistSuppressed(a)) queries.push(`${a} songs`);
    for (const next of nextArtistsAfter(a, 2)) queries.push(`${next} songs`);
  }
  for (const a of topTasteArtists(5)) queries.push(`${a} songs`);
  for (const a of t.onboard.slice(0, 4)) queries.push(`${a} hits`);
  for (const f of topFacets(2)) queries.push(f.query);
  if (queries.length) {
    queries.push(...noveltyQueries(2)); // exploration (~15% of feed slots)
    queries.push(timeOfDayQuery());
  }
  return [...new Set(queries)].slice(0, 12);
}

/**
 * Re-rank candidates. Suppressed: tracks skipped 2+ times (unless liked)
 * and artists skipped repeatedly. Boosts: taste score, completes/likes/
 * repeats, facet match, transition from the seed/session artist.
 * Diversity: max 3 per artist before deferral. Exploration: ~15% of
 * slots go to artists outside the taste profile.
 */
// Anti-repeat is session-scoped only: sessionStorage survives reloads
// in the same tab session but clears when the session ends, so heard
// songs may be suggested again on a later visit.
const HEARD_KEY = "blu3_heard_session";
let heardSet: Set<string> | null = null;
function loadHeard(): Set<string> {
  if (heardSet) return heardSet;
  try { heardSet = new Set(JSON.parse(sessionStorage.getItem(HEARD_KEY) ?? "[]")); }
  catch { heardSet = new Set(); }
  return heardSet;
}
export function markHeard(videoId: string) {
  const set = loadHeard();
  set.add(videoId);
  try { sessionStorage.setItem(HEARD_KEY, JSON.stringify([...set].slice(-300))); } catch {}
}
export function recentlyHeard(videoId: string): boolean {
  return loadHeard().has(videoId);
}

export function rankTracks(
  tracks: Track[], seedArtist?: string, opts: { allowRepeats?: boolean } = {},
): Track[] {
  const t = loadTaste();
  const from = seedArtist || t.session[0] || t.lastArtist;
  const transitions = from ? (t.transitions[from] ?? {}) : {};
  const scored = tracks.map((track, i) => {
    const artist = track.artists?.[0]?.name ?? "";
    const stat = t.tracks[track.videoId || track.id];
    const a = t.artists[artist];
    let score = -i * 0.01;
    if (a) score += a.score * decay(a.last) - a.skips * 2;
    if (stat) score += stat.completes * 4 + stat.likes * 8 + stat.plays * 1.5 - stat.skips * 12;
    if (transitions[artist]) score += transitions[artist] * 3;
    const hay = `${artist} ${track.name ?? ""}`;
    const cur = currentMood();
    if (cur.mood || cur.language) {
      const ctx = detectContext(track);
      if (cur.mood && ctx.mood === cur.mood) score += 14;
      if (cur.language && ctx.language === cur.language) score += 12;
      if (cur.mood && ctx.mood && ctx.mood !== cur.mood) score -= 6;
      score -= Math.abs(ctx.energy - cur.energy) * 6; // tone/energy fit
    }
    for (const h of FACET_HINTS) {
      if (h.re.test(hay)) score += Math.max(-6, Math.min(8, (t.facets[h.kind][h.value] ?? 0) * 0.4));
    }
    const suppressed =
      ((stat?.skips ?? 0) >= 2 && !(stat?.likes)) ||
      (isArtistSuppressed(artist) && !(stat?.likes)) ||
      // Anti-repeat: heard this session / within cooldown stays out of
      // Made for you, Discover and autoplay (Jump back in opts in).
      (!opts.allowRepeats && recentlyHeard(track.videoId || track.id));
    return { track, artist, score, suppressed, known: !!a && a.score > 1 };
  }).filter((s) => !s.suppressed);
  scored.sort((x, y) => y.score - x.score);

  const main: typeof scored = [];
  const novel: typeof scored = [];
  const perArtist = new Map<string, number>();
  const perAlbum = new Map<string, number>();
  for (const s of scored) {
    const n = perArtist.get(s.artist) ?? 0;
    const album = s.track.album?.name ?? "";
    const na = album ? (perAlbum.get(album) ?? 0) : 0;
    if (n >= 2 || na >= 2) continue; // strict artist/album caps
    perArtist.set(s.artist, n + 1);
    if (album) perAlbum.set(album, na + 1);
    (s.known ? main : novel).push(s);
  }
  // Interleave novelty at ~15%: one novel pick after every 6 main picks.
  const out: Track[] = [];
  let mi = 0, ni = 0;
  while (mi < main.length || ni < novel.length) {
    const takeNovel = ni < novel.length &&
      (mi >= main.length || (out.length > 0 && out.length % 7 === 6));
    if (takeNovel) out.push(novel[ni++].track);
    else if (mi < main.length) out.push(main[mi++].track);
    else out.push(novel[ni++].track);
  }
  return out;
}

// ── Server sync (per signed-in user, merge-based) ────────────────────
export function exportTaste(): Taste { return loadTaste(); }
export function mergeTaste(remote: any): boolean {
  if (!remote || typeof remote !== "object") return false;
  const local = loadTaste();
  const r = normalize(remote);
  const merged = empty();
  for (const name of new Set([...Object.keys(local.artists), ...Object.keys(r.artists)])) {
    const a = local.artists[name], b = r.artists[name];
    if (!a || !b) { merged.artists[name] = (a ?? b)!; continue; }
    const winner = Math.abs(a.score) >= Math.abs(b.score) ? a : b;
    merged.artists[name] = {
      ...winner, plays: Math.max(a.plays, b.plays),
      skips: Math.max(a.skips, b.skips), last: Math.max(a.last, b.last),
    };
  }
  for (const id of new Set([...Object.keys(local.tracks), ...Object.keys(r.tracks)])) {
    const a = local.tracks[id], b = r.tracks[id];
    merged.tracks[id] = !a || !b ? (a ?? b)! : {
      plays: Math.max(a.plays, b.plays), skips: Math.max(a.skips, b.skips),
      completes: Math.max(a.completes, b.completes), likes: Math.max(a.likes, b.likes),
      last: Math.max(a.last, b.last),
    };
  }
  for (const from of new Set([...Object.keys(local.transitions), ...Object.keys(r.transitions)])) {
    merged.transitions[from] = {};
    const keys = new Set([...Object.keys(local.transitions[from] ?? {}), ...Object.keys(r.transitions[from] ?? {})]);
    for (const to of keys) {
      merged.transitions[from][to] = Math.max(
        local.transitions[from]?.[to] ?? 0, r.transitions[from]?.[to] ?? 0,
      );
    }
  }
  for (const kind of ["language", "genre", "era"] as const) {
    for (const v of new Set([...Object.keys(local.facets[kind]), ...Object.keys(r.facets[kind])])) {
      const a = local.facets[kind][v] ?? 0, b = r.facets[kind][v] ?? 0;
      merged.facets[kind][v] = Math.abs(a) >= Math.abs(b) ? a : b;
    }
  }
  merged.searches = [...new Set([...local.searches, ...r.searches])].slice(0, 20);
  merged.onboard = [...new Set([...local.onboard, ...r.onboard])];
  merged.session = local.session.length ? local.session : r.session;
  merged.lastArtist = local.lastArtist || r.lastArtist;
  save(merged, false);
  return true;
}
async function pushTaste(): Promise<void> {
  try {
    await apiFetch("/api/taste", {
      method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ taste: loadTaste() }),
    });
  } catch {}
}
/** Pull server taste, merge with local, push the merged profile back. */
export async function syncTaste(): Promise<boolean> {
  try {
    const res = await apiFetch("/api/taste");
    if (!res.ok) return false;
    const data = await res.json().catch(() => null);
    if (data?.taste) mergeTaste(data.taste);
    await pushTaste();
    return true;
  } catch { return false; }
}

// ── Mood / language / energy detection (YouTube-style context) ──────
export type Mood = "romantic" | "party" | "sad" | "devotional" | "rap" | "lofi" | "motivational" | "chill";
export interface TrackContext { mood: Mood | null; language: string | null; energy: number; era: string | null; album: string }
const MOOD_HINTS: { mood: Mood; energy: number; re: RegExp }[] = [
  { mood: "devotional", energy: 0.2, re: /bhajan|aarti|mantra|hanuman|shiv|krishna|ram |devotional|chalisa|kirtan|gurbani|shabad|qawwali|sufi/i },
  { mood: "sad", energy: 0.25, re: /sad|dard|bewafa|judai|tanhai|rona|heartbreak|broken|alone|miss you|yaad|alvida|khamosh|dard-e|gham/i },
  { mood: "party", energy: 0.95, re: /party|dance|club|dj |remix|bass|nach|thumka|item|shaadi|baraat|dhol|bhangra|garba/i },
  { mood: "rap", energy: 0.85, re: /rap|hip ?hop|freestyle|cypher|divine|emiway|kr\$na|seedhe maut|raftaar|badshah|honey singh|mc stan|king |gully/i },
  { mood: "lofi", energy: 0.3, re: /lofi|lo-fi|chill beats|study|slowed|reverb|night drive|rain/i },
  { mood: "motivational", energy: 0.8, re: /motivational|ziddi|junoon|jeet|fighter|unstoppable|believe|hustle|success|champion/i },
  { mood: "romantic", energy: 0.45, re: /romantic|love|ishq|pyaar|pyar|mohabbat|dil |tere|tum |sajna|mehboob|aashiq|romance|valentine/i },
  { mood: "chill", energy: 0.4, re: /chill|acoustic|unplugged|soulful|melody|soft/i },
];
const LANG_HINTS: { language: string; re: RegExp }[] = [
  { language: "bhojpuri", re: /bhojpuri|pawan singh|khesari|ritesh pandey|pramod premi|shilpi raj|anttra|neelkamal|arvind akela|kallu|dimpal|bhojpuriya/i },
  { language: "haryanvi", re: /haryanvi|sapna chaudhary|renuka panwar|masoom sharma|amit saini|diler kharkiya|raj mawar|gulzaar|haryanvi dj/i },
  { language: "punjabi", re: /punjabi|diljit|aujla|ap dhillon|sidhu|jass manak|ammy virk|harrdy|guru randhawa|shubh|talwiinder|jasmine sandlas|nimrat|b praak|jaani/i },
  { language: "english", re: /english|taylor swift|ed sheeran|justin bieber|billie|dua lipa|weeknd|bruno mars|arijit.*english|shawn mendes|charlie puth|alan walker|marshmello/i },
  { language: "tamil", re: /tamil|anirudh|sid sriram|yuvan|harris jayaraj/i },
  { language: "telugu", re: /telugu|thaman|devi sri|anirudh.*telugu/i },
  { language: "bengali", re: /bengali|bangla|nachiketa|anupam roy/i },
  { language: "marathi", re: /marathi|ajay-atul|marathi dj/i },
  { language: "hindi", re: /hindi|bollywood|arijit|shreya|atif|sonu nigam|udit|alka|neha kakkar|darshan|jubin|armaan|vishal|shekhar|pritam|anirudh.*hindi|shashwat|dhurandhar|stree|pathaan|jawan|animal/i },
];
export function detectContext(track?: Track | null): TrackContext {
  const album = track?.album?.name ?? "";
  const hay = `${track?.artists?.map((a) => a.name).join(" ") ?? ""} ${track?.name ?? ""} ${album}`;
  const moodHit = MOOD_HINTS.find((m) => m.re.test(hay));
  const langHit = LANG_HINTS.find((l) => l.re.test(hay));
  const era = /90s|kumar sanu|alka yagnik|udit narayan/i.test(hay) ? "90s"
    : /kishore|lata|rafi|mukesh|asha bhosle|old songs|retro|classic/i.test(hay) ? "retro"
    : /2000s|himesh|kk |shaan/i.test(hay) ? "2000s" : "new";
  return { mood: moodHit?.mood ?? null, language: langHit?.language ?? null, energy: moodHit?.energy ?? 0.55, era, album };
}
/** Current session mood: last strongly-signalled tracks, decays in 45 min. */
export function currentMood(): { mood: Mood | null; language: string | null; energy: number } {
  try {
    const raw = sessionStorage.getItem("blu3_session_mood");
    if (!raw) return { mood: null, language: null, energy: 0.55 };
    const s = JSON.parse(raw);
    if (Date.now() - s.at > 45 * 60_000) return { mood: null, language: null, energy: 0.55 };
    return s;
  } catch { return { mood: null, language: null, energy: 0.55 }; }
}
function noteMood(track: Track, strong: boolean) {
  const ctx = detectContext(track);
  if (!ctx.mood && !ctx.language) return;
  const prev = currentMood();
  // Mood shifts: a strong signal (like/complete/repeat) or a different
  // mood played twice moves the session; one casual play only nudges.
  const shift = strong || !prev.mood || prev.mood === ctx.mood;
  const next = shift
    ? { mood: ctx.mood ?? prev.mood, language: ctx.language ?? prev.language, energy: ctx.energy, at: Date.now() }
    : { ...prev, at: Date.now() };
  try { sessionStorage.setItem("blu3_session_mood", JSON.stringify(next)); } catch {}
}
export function moodQueries(seed?: Track | null): string[] {
  const ctx = seed ? detectContext(seed) : { mood: null, language: null, energy: 0.55, era: null, album: "" };
  const cur = currentMood();
  const mood = ctx.mood ?? cur.mood;
  const language = ctx.language ?? cur.language;
  const out: string[] = [];
  if (language && mood) out.push(`${language} ${mood} songs`, `best ${language} ${mood} songs`);
  else if (mood) out.push(`${mood} songs hindi`, `${mood} songs`);
  else if (language) out.push(`${language} hits`, `new ${language} songs`);
  if (ctx.album && ctx.album.length > 2) out.push(`${ctx.album} songs`);
  return out;
}
