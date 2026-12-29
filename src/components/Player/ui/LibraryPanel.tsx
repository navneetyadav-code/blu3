"use client";

/**
 * LibraryPanel — Liked Songs, own playlists, recently played and
 * Spotify Connect. Spotify library layout pattern adapted from
 * open-source Spotify-clone UI patterns (MIT); code fresh. CREDIT.md.
 * Data: Blu3 playlists API (liked + own playlists), room recent
 * tracks, and /api-web/spotify/status for the connect flow.
 */

import { useCallback, useEffect, useState } from "react";
import { ChevronLeft, Heart, ListMusic, Loader2, Play, Plus } from "lucide-react";
import type { Track } from "@/utils/types";
import { apiFetch } from "@/lib/api";
import { TrackImage } from "@/components/ui/TrackImage";

interface Playlist {
  id: string;
  name: string;
  isLiked: boolean;
  coverImage?: string;
  trackCount?: number;
}

interface Props {
  recentTracks: Array<{
    videoId: string;
    trackName: string;
    artistName: string;
    image: string;
    playedAt: number;
  }>;
  canControlPlayback: boolean;
  activeVideoId: string | null | undefined;
  currentTrack: Track | null;
  onPlayTrack: (track: Track) => void;
}

function toTrack(t: any): Track {
  return {
    id: t.id ?? t.videoId,
    source: t.source ?? (/^\d+$/.test(t.videoId) ? "jiosaavn" : "youtube"),
    videoId: t.videoId,
    name: t.trackName ?? t.name,
    artists: [{ name: t.artistName ?? t.artists?.[0]?.name ?? "" }],
    album: { name: "" },
    image: t.image ?? "",
    duration_ms: t.durationMs ?? t.duration_ms ?? 0,
    explicit: false,
  };
}

export function LibraryPanel(p: Props) {
  const [playlists, setPlaylists] = useState<Playlist[]>([]);
  const [open, setOpen] = useState<Playlist | null>(null);
  const [openTracks, setOpenTracks] = useState<Track[]>([]);
  const [loading, setLoading] = useState(true);
  const [newName, setNewName] = useState("");
  const [spotify, setSpotify] = useState<{ configured: boolean; connected: boolean } | null>(null);
  const [msg, setMsg] = useState("");

  const loadPlaylists = useCallback(async () => {
    try {
      const res = await apiFetch("/api/playlists");
      const data = await res.json();
      setPlaylists(data.playlists ?? []);
    } catch {
      setPlaylists([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadPlaylists();
    fetch("/api-web/spotify/status")
      .then((r) => r.json())
      .then(setSpotify)
      .catch(() => setSpotify({ configured: false, connected: false }));
  }, [loadPlaylists]);

  const openPlaylist = async (pl: Playlist) => {
    setOpen(pl);
    setOpenTracks([]);
    try {
      const res = await apiFetch(`/api/playlists/${pl.id}`);
      const data = await res.json();
      setOpenTracks((data.tracks ?? []).map(toTrack));
    } catch {}
  };

  const createPlaylist = async () => {
    if (!newName.trim()) return;
    const res = await apiFetch("/api/playlists", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: newName.trim() }),
    }).catch(() => null);
    if (res?.ok) {
      setNewName("");
      loadPlaylists();
    } else setMsg("Playlist nahi bani, dobara try karo.");
  };

  const addCurrent = async (pl: Playlist) => {
    if (!p.currentTrack) return;
    const t = p.currentTrack;
    const res = await apiFetch(`/api/playlists/${pl.id}/tracks`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        videoId: t.videoId,
        trackName: t.name,
        artistName: t.artists?.[0]?.name ?? "",
        image: t.image ?? "",
        durationMs: t.duration_ms ?? 0,
      }),
    }).catch(() => null);
    setMsg(res?.ok ? `"${t.name}" ${pl.name} me add ho gaya` : "Add nahi hua.");
    loadPlaylists();
    if (open?.id === pl.id) openPlaylist(pl);
  };

  const play = (t: Track) => p.canControlPlayback && p.onPlayTrack(t);
  const row = (t: Track) => (
    <button
      key={t.videoId}
      type="button"
      onClick={() => play(t)}
      className="group flex w-full cursor-pointer items-center gap-3 rounded-md px-2 py-2 text-left transition hover:bg-white/10"
    >
      <span className="relative shrink-0">
        <TrackImage src={t.image} alt={t.name} className="h-11 w-11 rounded object-cover" />
        <span className="absolute inset-0 flex items-center justify-center rounded bg-black/50 text-white opacity-0 transition group-hover:opacity-100">
          <Play size={16} fill="currentColor" />
        </span>
      </span>
      <span className="min-w-0 flex-1">
        <span className={`block truncate text-sm font-medium ${p.activeVideoId === t.videoId ? "text-[#1db954]" : "text-white"}`}>
          {t.name}
        </span>
        <span className="block truncate text-xs text-white/60">
          {t.artists?.map((a) => a.name).join(", ")}
        </span>
      </span>
    </button>
  );

  if (open) {
    return (
      <div className="flex h-full min-h-0 flex-col text-white">
        <div className="flex items-center gap-2 px-2 py-2">
          <button type="button" aria-label="Back" onClick={() => setOpen(null)} className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-full bg-white/10 hover:bg-white/20">
            <ChevronLeft size={18} />
          </button>
          <div className="min-w-0 flex-1">
            <p className="truncate text-base font-bold">{open.name}</p>
            <p className="text-xs text-white/50">{openTracks.length} songs</p>
          </div>
          {p.currentTrack && (
            <button type="button" onClick={() => addCurrent(open)} className="cursor-pointer rounded-full bg-white/15 px-3 py-1.5 text-xs font-semibold hover:bg-white/25">
              + Current song
            </button>
          )}
        </div>
        {msg && <p className="px-3 pb-1 text-xs text-[#1db954]">{msg}</p>}
        <div data-sheet-scroll className="min-h-0 flex-1 overflow-y-auto overscroll-none px-1 pb-2">
          {openTracks.length ? openTracks.map(row) : (
            <p className="px-4 py-10 text-center text-sm text-white/50">
              {open.isLiked ? "Heart dabakar gaane like karo, yahan dikhenge." : "Abhi khaali hai. Current song add karo."}
            </p>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col text-white">
      <div data-sheet-scroll className="min-h-0 flex-1 overflow-y-auto overscroll-none px-1 pb-2">
        <h3 className="px-2 pb-2 pt-2 text-base font-bold">Your Library</h3>
        {loading ? (
          <p className="flex items-center gap-2 px-3 py-6 text-sm text-white/60">
            <Loader2 size={16} className="animate-spin" /> Loading...
          </p>
        ) : (
          playlists.map((pl) => (
            <div key={pl.id} className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => openPlaylist(pl)}
                className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 rounded-md px-2 py-2 text-left transition hover:bg-white/10"
              >
                {pl.isLiked ? (
                  <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded bg-gradient-to-br from-indigo-500 to-purple-300">
                    <Heart size={20} fill="currentColor" />
                  </span>
                ) : pl.coverImage ? (
                  <TrackImage src={pl.coverImage} alt={pl.name} className="h-11 w-11 shrink-0 rounded object-cover" />
                ) : (
                  <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded bg-white/10">
                    <ListMusic size={20} className="text-white/60" />
                  </span>
                )}
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-semibold">{pl.name}</span>
                  <span className="block text-xs text-white/50">Playlist · {pl.trackCount ?? 0} songs</span>
                </span>
              </button>
              {p.currentTrack && !pl.isLiked && (
                <button type="button" aria-label={`Add current song to ${pl.name}`} onClick={() => addCurrent(pl)} className="mr-1 flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full text-white/60 hover:bg-white/10 hover:text-white">
                  <Plus size={17} />
                </button>
              )}
            </div>
          ))
        )}

        <div className="flex gap-2 px-2 py-3">
          <input
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && createPlaylist()}
            placeholder="New playlist name"
            className="min-w-0 flex-1 rounded-full bg-white/10 px-4 py-2 text-sm outline-none placeholder:text-white/40 focus:ring-1 focus:ring-white/40"
          />
          <button type="button" onClick={createPlaylist} className="shrink-0 cursor-pointer rounded-full bg-white px-4 py-2 text-sm font-bold text-black hover:scale-[1.03]">
            Create
          </button>
        </div>
        {msg && <p className="px-3 pb-2 text-xs text-[#1db954]">{msg}</p>}


        {p.recentTracks.length > 0 && (
          <>
            <h3 className="px-2 pb-2 pt-2 text-base font-bold">Recently played</h3>
            {p.recentTracks.slice(0, 15).map((t) => row(toTrack(t)))}
          </>
        )}
      </div>
    </div>
  );
}
