"use client";

/**
 * BrowseOverlay — Spotify-style browse surface for Blu3.
 * Layout pattern (dark shell, category chips, card rail, track rows with
 * hover play) adapted from open-source Spotify-clone UI patterns
 * (e.g. MIT-licensed Next.js Spotify clones on GitHub); code written
 * fresh for Blu3, wired to Blu3's existing /api/search song source and
 * the room's existing play / add-to-queue handlers. See CREDIT.md.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  Clock3,
  Compass,
  Loader2,
  Play,
  Plus,
  Search,
  X,
} from "lucide-react";
import type { Track } from "@/utils/types";
import { TrackImage } from "@/components/ui/TrackImage";
import { useFocusTrap } from "@/hooks/useFocusTrap";
import type { FeedSection } from "@/lib/recommendations";

interface Props {
  isOpen: boolean;
  onClose: () => void;
  canControlPlayback: boolean;
  activeVideoId: string | null | undefined;
  onPlayTrack: (track: Track) => void;
  onAddToQueue: (track: Track) => void;
  recommendations?: Track[];
  sections?: FeedSection[];
  feedLabel?: string;
  spotifyConnected?: boolean;
  spotifyError?: string;
  connectHref?: string;
  showOnboarding?: boolean;
  onPickArtist?: (artist: string) => void;
}

const CATEGORIES: { label: string; queries: string[] }[] = [
  {
    label: "All",
    queries: [
      "trending hindi songs", "latest bollywood songs", "punjabi hits",
      "english pop hits", "arijit singh songs", "lofi hindi songs",
      "romantic hindi songs", "indian hip hop", "party songs bollywood",
      "shreya ghoshal songs", "diljit dosanjh songs", "top 50 india",
    ],
  },
  { label: "Trending", queries: ["trending songs india", "viral songs", "trending hindi songs", "top charts india", "viral hindi songs", "latest trending songs"] },
  { label: "Bollywood", queries: ["latest bollywood songs", "bollywood hits", "bollywood romantic", "arijit singh bollywood", "bollywood party songs", "90s bollywood hits"] },
  { label: "Punjabi", queries: ["punjabi hits", "latest punjabi songs", "diljit dosanjh", "karan aujla", "punjabi romantic", "punjabi party songs"] },
  { label: "English", queries: ["english pop hits", "top english songs", "ed sheeran songs", "taylor swift songs", "english romantic songs", "billboard hot 100"] },
  { label: "Romantic", queries: ["romantic hindi songs", "arijit singh romantic", "shreya ghoshal romantic", "romantic bollywood", "love songs hindi", "atif aslam songs"] },
  { label: "Hip Hop", queries: ["indian hip hop", "rap songs hindi", "divine songs", "emiway bantai", "krishna rap", "desi hip hop"] },
  { label: "Lo-fi", queries: ["lofi hindi songs", "lofi beats", "lofi bollywood", "chill hindi songs", "lofi romantic", "study lofi"] },
  { label: "Party", queries: ["party songs bollywood", "dance hits", "punjabi party", "edm hits", "wedding dance songs", "club songs hindi"] },
];

function formatDuration(ms: number) {
  if (!ms) return "--:--";
  const totalSec = Math.floor(ms / 1000);
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}:${s.toString().padStart(2, "0")}`;
}

async function fetchTracks(query: string): Promise<Track[]> {
  const res = await fetch(`/api/search?q=${encodeURIComponent(query)}`);
  const data = await res.json();
  if (data.error) throw new Error(data.error);
  return (data.tracks ?? []) as Track[];
}

export function BrowseOverlay({
  isOpen,
  onClose,
  canControlPlayback,
  activeVideoId,
  onPlayTrack,
  onAddToQueue,
  recommendations = [],
  sections = [],
  feedLabel = "",
  spotifyConnected = false,
  spotifyError = "",
  connectHref = "/api-web/spotify/login",
  showOnboarding = false,
  onPickArtist,
}: Props) {
  const trapRef = useFocusTrap<HTMLDivElement>(isOpen);
  const [category, setCategory] = useState(CATEGORIES[0]);
  const [tracks, setTracks] = useState<Track[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState("");
  const [searchResults, setSearchResults] = useState<Track[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [addedIds, setAddedIds] = useState<Set<string>>(new Set());
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreRound, setMoreRound] = useState(0);
  // Lazy rendering: only RENDER_BATCH rows in DOM, grow on scroll.
  const RENDER_BATCH = 24;
  const [visibleCount, setVisibleCount] = useState(RENDER_BATCH);
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  // Per-category lazy fetch state: tracks loaded so far + next query index.
  const cacheRef = useRef<Map<string, { tracks: Track[]; nextQuery: number }>>(new Map());
  const fetchingRef = useRef(false);
  const searchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const mergeTracks = useCallback((prev: Track[], lists: PromiseSettledResult<Track[]>[]) => {
    const seen = new Set(prev.map((t) => t.videoId || t.id));
    const merged = [...prev];
    const maxLen = Math.max(0, ...lists.map((l) => (l.status === "fulfilled" ? l.value.length : 0)));
    for (let i = 0; i < maxLen; i++) {
      for (const list of lists) {
        if (list.status !== "fulfilled") continue;
        const track = list.value[i];
        if (!track) continue;
        const key = track.videoId || track.id;
        if (!key || seen.has(key)) continue;
        seen.add(key);
        merged.push(track);
      }
    }
    return merged;
  }, []);

  // Lazy: fetch only the first 3 queries (~30 songs) when a category opens;
  // remaining queries load on scroll (see loadMore), not all upfront.
  const loadCategory = useCallback(async (cat: (typeof CATEGORIES)[number]) => {
    setVisibleCount(RENDER_BATCH);
    const cached = cacheRef.current.get(cat.label);
    if (cached) {
      setTracks(cached.tracks);
      setError("");
      return;
    }
    setLoading(true);
    setError("");
    try {
      const first = cat.queries.slice(0, 3);
      const lists = await Promise.allSettled(first.map(fetchTracks));
      const merged = mergeTracks([], lists);
      if (merged.length === 0) throw new Error("empty");
      cacheRef.current.set(cat.label, { tracks: merged, nextQuery: first.length });
      setTracks(merged);
    } catch {
      setTracks([]);
      setError("Could not load songs. Try again.");
    } finally {
      setLoading(false);
    }
  }, [mergeTracks]);

  useEffect(() => {
    if (isOpen) loadCategory(category);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isOpen, onClose]);

  const handleFilterChange = (value: string) => {
    setFilter(value);
    if (searchTimer.current) clearTimeout(searchTimer.current);
    const q = value.trim();
    setVisibleCount(RENDER_BATCH);
    if (!q) {
      setSearchResults(null);
      setSearching(false);
      return;
    }
    setSearching(true);
    searchTimer.current = setTimeout(async () => {
      try {
        setSearchResults(await fetchTracks(q));
      } catch {
        setSearchResults([]);
      } finally {
        setSearching(false);
      }
    }, 450);
  };

  const loadMore = useCallback(async () => {
    if (fetchingRef.current || loading || searchResults !== null) return;
    const entry = cacheRef.current.get(category.label);
    // 1) Remaining category queries, 2 at a time (lazy on scroll).
    if (entry && entry.nextQuery < category.queries.length) {
      fetchingRef.current = true;
      setLoadingMore(true);
      try {
        const batch = category.queries.slice(entry.nextQuery, entry.nextQuery + 2);
        const lists = await Promise.allSettled(batch.map(fetchTracks));
        const merged = mergeTracks(entry.tracks, lists);
        cacheRef.current.set(category.label, { tracks: merged, nextQuery: entry.nextQuery + batch.length });
        setTracks(merged);
      } finally { fetchingRef.current = false; setLoadingMore(false); }
      return;
    }
    // 2) All queries done: extra rounds, 4 queries at a time.
    fetchingRef.current = true;
    setLoadingMore(true);
    const round = moreRound + 1;
    const extra = category.queries.slice(0, 4).map(
      (q) => `${q} ${round === 1 ? "2026 hits" : round === 2 ? "best of playlist" : "collection special"}`,
    );
    try {
      const lists = await Promise.allSettled(extra.map(fetchTracks));
      setTracks((prev) => {
        const merged = mergeTracks(prev, lists);
        const e = cacheRef.current.get(category.label);
        if (e) cacheRef.current.set(category.label, { ...e, tracks: merged });
        return merged;
      });
      setMoreRound(round);
    } finally { fetchingRef.current = false; setLoadingMore(false); }
  }, [loading, searchResults, moreRound, category, mergeTracks]);

  useEffect(() => {
    const el = sentinelRef.current;
    if (!el || !isOpen) return;
    const ob = new IntersectionObserver((e) => {
      if (!e[0].isIntersecting) return;
      // Render next batch from already-loaded songs first (no network);
      // fetch more only once everything loaded is on screen.
      setVisibleCount((c) => {
        if (c < visibleRef.current) return c + RENDER_BATCH;
        loadMore();
        return c;
      });
    }, { root: scrollRef.current, rootMargin: "600px" });
    ob.observe(el);
    return () => ob.disconnect();
  }, [isOpen, loadMore, tracks.length, visibleCount]);

  const visible = useMemo(
    () => (searchResults !== null ? searchResults : tracks),
    [searchResults, tracks],
  );
  const topPicks = useMemo(() => visible.slice(0, 8), [visible]);
  const rendered = useMemo(() => visible.slice(0, visibleCount), [visible, visibleCount]);
  const visibleRef = useRef(0);
  visibleRef.current = visible.length;

  const handlePlay = (track: Track) => {
    if (canControlPlayback) {
      onPlayTrack(track);
      onClose();
    } else {
      handleAdd(track);
    }
  };

  const handleAdd = (track: Track) => {
    onAddToQueue(track);
    const key = track.videoId || track.id;
    setAddedIds((prev) => new Set(prev).add(key));
    setTimeout(() => {
      setAddedIds((prev) => {
        const next = new Set(prev);
        next.delete(key);
        return next;
      });
    }, 1800);
  };

  if (!isOpen) return null;

  return (
    <div ref={trapRef} role="dialog" aria-modal="true" aria-label="Browse songs" tabIndex={-1} className="fixed inset-0 z-[70] bg-[#0a0a0f] outline-none">
      <div className="mx-auto flex h-full w-full max-w-[1600px] flex-col overflow-hidden text-white">
        {/* Header */}
        <div className="shrink-0 bg-[#0a0a0f]/95 px-3 pb-2 pt-[calc(8px+env(safe-area-inset-top))] sm:px-5">
          <div className="flex items-center gap-2">
            <span className="flex-1" />
            <button
              type="button"
              onClick={onClose}
              aria-label="Close browse"
              className="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-full bg-white/10 text-white/80 transition hover:text-white"
            >
              <X size={15} />
            </button>
          </div>

          {/* Filter / search within browse */}
          <div className="mt-1.5 flex items-center gap-2 rounded-full bg-white/10 px-3 py-2">
            <Search size={16} className="shrink-0 text-white/60" />
            <input
              value={filter}
              onChange={(e) => handleFilterChange(e.target.value)}
              placeholder="Search songs, artists..."
              className="w-full min-w-0 bg-transparent text-[13px] text-white outline-none placeholder:text-white/50"
            />
            {searching ? (
              <Loader2 size={16} className="shrink-0 animate-spin text-white/60" />
            ) : filter ? (
              <button
                type="button"
                aria-label="Clear search"
                onClick={() => handleFilterChange("")}
                className="shrink-0 cursor-pointer text-white/60 hover:text-white"
              >
                <X size={16} />
              </button>
            ) : null}
          </div>

          {/* Category chips */}
          <div className="mt-2 flex gap-1.5 overflow-x-auto pb-0.5 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            {CATEGORIES.map((cat) => (
              <button
                key={cat.label}
                type="button"
                onClick={() => {
                  setCategory(cat); setMoreRound(0);
                  handleFilterChange("");
                  loadCategory(cat);
                }}
                className={`shrink-0 cursor-pointer rounded-full px-2.5 py-1 text-xs font-medium transition ${
                  category.label === cat.label && searchResults === null
                    ? "bg-[#1db954] text-black shadow-[0_0_20px_rgba(29,185,84,.5)]"
                    : "glass text-white hover:bg-white/20"
                }`}
              >
                {cat.label}
              </button>
            ))}
          </div>
        </div>

        {/* Body */}
        <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto bg-[#0a0a0f] px-3 pb-32 sm:px-5 sm:pb-24">
          {loading ? (
            <div>
              <div className="grid grid-cols-3 gap-2 pt-2 sm:grid-cols-4 lg:grid-cols-6 xl:grid-cols-8">
                {Array.from({ length: 8 }).map((_, i) => (
                  <div key={i} className="rounded-xl bg-white/[0.06] p-2">
                    <div className="aspect-square animate-pulse rounded-md bg-white/10" />
                    <div className="mt-2 h-2.5 w-3/4 animate-pulse rounded bg-white/10" />
                    <div className="mt-2 h-2.5 w-1/2 animate-pulse rounded bg-white/10" />
                  </div>
                ))}
              </div>
              <div className="mt-6 space-y-2">
                {Array.from({ length: 6 }).map((_, i) => (
                  <div key={i} className="flex items-center gap-3 px-2 py-2">
                    <div className="h-10 w-10 animate-pulse rounded bg-white/10" />
                    <div className="flex-1">
                      <div className="h-3 w-1/3 animate-pulse rounded bg-white/10" />
                      <div className="mt-2 h-2.5 w-1/4 animate-pulse rounded bg-white/10" />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ) : error ? (
            <div className="flex flex-col items-center gap-3 py-16 text-center">
              <p className="text-sm text-white/70">{error}</p>
              <button
                type="button"
                onClick={() => loadCategory(category)}
                className="cursor-pointer rounded-full bg-white px-5 py-2 text-sm font-semibold text-black transition hover:scale-[1.03]"
              >
                Retry
              </button>
            </div>
          ) : visible.length === 0 ? (
            <p className="py-16 text-center text-sm text-white/60">
              {searching ? "Searching..." : "No songs found."}
            </p>
          ) : (
            <>
              {showOnboarding && searchResults === null && (
                <div className="mt-3 rounded-2xl bg-white/[0.06] p-3">
                  <p className="pb-2 text-xs font-semibold text-white">Pick artists you like</p>
                  <div className="flex flex-wrap gap-1.5">
                    {["Arijit Singh","Diljit Dosanjh","Shreya Ghoshal","AP Dhillon","Karan Aujla","Atif Aslam","Taylor Swift","Ed Sheeran","Divine","Anuv Jain","Sidhu Moose Wala","Sonu Nigam","Kishore Kumar","Billie Eilish","Anirudh Ravichander","Prateek Kuhad","Darshan Raval","Neha Kakkar","Honey Singh","Lata Mangeshkar","KK","Pritam"].map((a) => (
                      <button key={a} type="button" onClick={() => onPickArtist?.(a)}
                        className="glass cursor-pointer rounded-full px-3 py-1 text-xs font-medium text-white transition hover:bg-[#1db954] hover:text-black">{a}</button>
                    ))}
                  </div>
                </div>
              )}
              {searchResults === null && (sections.length > 0 ? sections : recommendations.length > 0 ? [{ id: "made", title: "Made for you", tracks: recommendations }] : []).map((section) => (
                <div key={section.id}>
                  <h3 className="pb-2 pt-3 text-[15px] font-bold tracking-tight">{section.title}</h3>
                  <div className="flex gap-2 overflow-x-auto pb-1 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                    {section.tracks.slice(0, 12).map((track) => (
                      <div key={`${section.id}-${track.videoId}`} onClick={() => handlePlay(track)} className="group w-28 shrink-0 cursor-pointer rounded-xl bg-white/[0.06] p-2 transition hover:bg-[#282828] sm:w-32">
                        <div className="relative overflow-hidden rounded-lg">
                          <TrackImage src={track.image} alt={track.name} loading="lazy" className="aspect-square w-full object-cover" />
                          <span className="absolute bottom-2 right-2 flex h-8 w-8 items-center justify-center rounded-full bg-[#1db954] text-black opacity-0 shadow-lg transition group-hover:opacity-100"><Play size={14} fill="currentColor" /></span>
                        </div>
                        <p className="mt-1.5 truncate text-xs font-semibold text-white">{track.name}</p>
                        <p className="truncate text-[11px] text-white/60">{track.artists?.map((a) => a.name).join(", ")}</p>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
              {/* Top picks cards */}
              <h3 className="pb-2 pt-3 text-[15px] font-bold tracking-tight">
                {searchResults !== null ? "Results" : "Top picks"}
              </h3>
              <div className="grid grid-cols-3 gap-2 sm:grid-cols-4 lg:grid-cols-6 xl:grid-cols-8">
                {topPicks.map((track) => {
                  const key = track.videoId || track.id;
                  const isActive = activeVideoId === track.videoId;
                  return (
                    <div
                      key={`card-${key}`}
                      onClick={() => handlePlay(track)}
                      className="group cursor-pointer rounded-xl bg-white/[0.06] p-2 transition hover:bg-[#282828]"
                    >
                      <div className="relative overflow-hidden rounded-lg">
                        <TrackImage
                          src={track.image}
                          alt={track.name}
                          className="aspect-square w-full object-cover"
                        />
                        <span className="absolute bottom-2 right-2 flex h-8 w-8 translate-y-1 items-center justify-center rounded-full bg-[#1db954] text-black opacity-0 shadow-lg transition group-hover:translate-y-0 group-hover:opacity-100">
                          <Play size={18} fill="currentColor" />
                        </span>
                      </div>
                      <p
                        className={`mt-1.5 truncate text-xs font-semibold ${
                          isActive ? "text-[#1db954]" : "text-white"
                        }`}
                      >
                        {track.name}
                      </p>
                      <p className="truncate text-xs text-white/60">
                        {track.artists?.map((a) => a.name).join(", ")}
                      </p>
                    </div>
                  );
                })}
              </div>

              {/* All songs list */}
              <h3 className="pb-1.5 pt-4 text-[15px] font-bold tracking-tight">All songs</h3>
              <div className="flex items-center gap-3 border-b border-white/10 px-2 py-2 text-xs uppercase tracking-wider text-white/50">
                <span className="w-6 text-center">#</span>
                <span className="flex-1">Title</span>
                <span className="hidden w-40 md:block">Album</span>
                <Clock3 size={14} className="w-10 shrink-0 text-right" />
                <span className="w-9 shrink-0" />
              </div>
              <div>
                {rendered.map((track, i) => {
                  const key = track.videoId || track.id;
                  const isActive = activeVideoId === track.videoId;
                  const added = addedIds.has(key);
                  return (
                    <div
                      key={`row-${key}-${i}`}
                      onClick={() => handlePlay(track)}
                      className="group flex cursor-pointer items-center gap-2.5 mb-1 rounded-lg px-2 py-1.5 hover:bg-white/[0.06] [content-visibility:auto] [contain-intrinsic-size:52px]"
                    >
                      <span className="relative w-6 shrink-0 text-center text-sm text-white/60">
                        <span className="group-hover:opacity-0">
                          {isActive ? (
                            <span className="text-[#1db954]">▶</span>
                          ) : (
                            i + 1
                          )}
                        </span>
                        <Play
                          size={14}
                          fill="currentColor"
                          className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 text-white opacity-0 group-hover:opacity-100"
                        />
                      </span>
                      <TrackImage
                        src={track.image}
                        alt={track.name}
                        width={36}
                        height={36}
                        loading="lazy"
                        className="h-9 w-9 shrink-0 rounded-md object-cover"
                      />
                      <span className="min-w-0 flex-1">
                        <span
                          className={`block truncate text-[13px] font-medium ${
                            isActive ? "text-[#1db954]" : "text-white"
                          }`}
                        >
                          {track.name}
                        </span>
                        <span className="block truncate text-xs text-white/60">
                          {track.artists?.map((a) => a.name).join(", ")}
                        </span>
                      </span>
                      <span className="hidden w-40 truncate text-sm text-white/60 md:block">
                        {track.album?.name || "—"}
                      </span>
                      <span className="w-9 shrink-0 text-right text-xs tabular-nums text-white/60">
                        {formatDuration(track.duration_ms)}
                      </span>
                      <button
                        type="button"
                        aria-label={added ? "Playing next" : "Play next"}
                        title="Play next"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleAdd(track);
                        }}
                        className={`flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-full transition ${
                          added
                            ? "bg-[#1db954] text-black"
                            : "text-white/70 hover:bg-white/10 hover:text-white"
                        }`}
                      >
                        {added ? <Check size={17} /> : <Plus size={18} />}
                      </button>
                    </div>
                  );
                })}
              </div>
              {(loadingMore || visibleCount < visible.length) && (
                <div className="space-y-1 pt-1" aria-hidden>
                  {Array.from({ length: 4 }).map((_, i) => (
                    <div key={i} className="flex items-center gap-2.5 px-2 py-1.5">
                      <div className="h-9 w-9 shrink-0 animate-pulse rounded-md bg-white/10" />
                      <div className="flex-1">
                        <div className="h-3 w-1/3 animate-pulse rounded bg-white/10" />
                        <div className="mt-1.5 h-2.5 w-1/4 animate-pulse rounded bg-white/10" />
                      </div>
                    </div>
                  ))}
                </div>
              )}
              <div ref={sentinelRef} className="flex justify-center py-8">
                {searchResults === null && (
                  <button type="button" onClick={() => { if (visibleCount < visible.length) setVisibleCount((c) => c + RENDER_BATCH); else loadMore(); }} disabled={loadingMore}
                    className="glass cursor-pointer rounded-full px-4 py-1.5 text-xs font-semibold text-white transition hover:bg-white/20 disabled:opacity-60">
                    {loadingMore ? "Loading more songs..." : "Load more songs"}
                  </button>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
