"use client";

/**
 * BottomPlayer — Spotify-style bottom navigation + mini player.
 * Layout pattern (bottom player bar, mobile mini player above tab bar,
 * tap-to-expand now playing) adapted from open-source Spotify-clone
 * UI patterns (MIT-licensed Next.js clones on GitHub); code written
 * fresh for Blu3. See CREDIT.md.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronDown,
  Compass,
  Heart,
  Home,
  Moon,
  Repeat,
  Repeat1,
  Shuffle,
  MessageCircle,
  Users,
  Pause,
  Play,
  Search,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
} from "lucide-react";
import type { Track } from "@/utils/types";
import { TrackImage } from "@/components/ui/TrackImage";
import { useFocusTrap } from "@/hooks/useFocusTrap";

interface Props {
  track: Track | null;
  isPlaying: boolean;
  progress: number; // 0-100
  currentTime: number;
  duration: number;
  volume: number;
  isMuted: boolean;
  canControlPlayback: boolean;
  upNext: Track[];
  onPlayPause: () => void;
  onSkipBack?: () => void;
  onSkipForward?: () => void;
  onSeek?: (time: number) => void;
  onVolume: (v: number) => void;
  onMute: () => void;
  onBrowse: () => void;
  onSearch: () => void;
  onRooms?: () => void;
  onChat: () => void;
  activeTab?: "home" | "browse" | "rooms" | "chat";
  onHome?: () => void;
  onPlayTrack: (track: Track) => void;
  shuffleEnabled?: boolean;
  repeatMode?: "off" | "all" | "one";
  onToggleShuffle?: () => void;
  onCycleRepeat?: () => void;
  isLiked?: boolean;
  onToggleLike?: () => void;
  sleepMinutes?: number | null;
  onSleepTimer?: (minutes: number | null) => void;
}

function fmt(sec: number) {
  if (!sec || !isFinite(sec)) return "0:00";
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${s.toString().padStart(2, "0")}`;
}

function Equalizer({ playing }: { playing: boolean }) {
  return (
    <span className="flex h-3.5 items-end gap-[2.5px]" aria-hidden>
      {[0, 1, 2].map((i) => (
        <span
          key={i}
          className={`w-[3px] rounded-full bg-[#1db954] ${playing ? "animate-pulse" : ""}`}
          style={{ height: playing ? `${7 + i * 3}px` : "4px" }}
        />
      ))}
    </span>
  );
}

export function BottomPlayer(p: Props) {
  const [expanded, setExpanded] = useState(false);
  // Swipe-down to close expanded player (no pull-to-refresh reload).
  const [dragY, setDragY] = useState(0);
  const [closing, setClosing] = useState(false);
  const dragRef = useRef<{ y: number; t: number; pid: number } | null>(null);
  const closeExpanded = () => {
    setClosing(true);
    window.setTimeout(() => { setExpanded(false); setClosing(false); setDragY(0); }, 260);
  };
  const sheetHandlers = {
    onPointerDown: (e: React.PointerEvent) => {
      if ((e.target as HTMLElement).closest("button,input,select,textarea,a,audio,[role='slider'],[data-no-sheet-drag='true']")) return;
      dragRef.current = { y: e.clientY, t: Date.now(), pid: e.pointerId };
    },
    onPointerMove: (e: React.PointerEvent) => {
      if (!dragRef.current || e.pointerId !== dragRef.current.pid) return;
      setDragY(Math.max(0, e.clientY - dragRef.current.y));
    },
    onPointerUp: (e: React.PointerEvent) => {
      if (!dragRef.current || e.pointerId !== dragRef.current.pid) return;
      const dy = e.clientY - dragRef.current.y;
      const dt = Math.max(1, Date.now() - dragRef.current.t);
      dragRef.current = null;
      if (dy > 110 || (dy > 48 && dy / dt > 0.55)) closeExpanded();
      else setDragY(0);
    },
    onPointerCancel: () => { dragRef.current = null; setDragY(0); },
  };
  const [lyrics, setLyrics] = useState<{ plain: string | null; synced: string | null } | null>(null);
  const [sleepOpen, setSleepOpen] = useState(false);
  const [lyricsOpen, setLyricsOpen] = useState(false);
  const [scrub, setScrub] = useState<number | null>(null);
  const expandedTrapRef = useFocusTrap<HTMLDivElement>(expanded && !lyricsOpen);
  const lyricsTrapRef = useFocusTrap<HTMLDivElement>(lyricsOpen);
  const trackId = p.track?.videoId;
  useEffect(() => { if (!p.track) { setExpanded(false); setLyricsOpen(false); } }, [p.track]);
  useEffect(() => {
    if (!expanded && !lyricsOpen) return;
    const h = (e: KeyboardEvent) => { if (e.key === "Escape") { if (lyricsOpen) setLyricsOpen(false); else closeExpanded(); } };
    window.addEventListener("keydown", h); return () => window.removeEventListener("keydown", h);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [expanded, lyricsOpen]);
  useEffect(() => {
    if (!p.track) return;
    let cancelled = false;
    setLyrics(null);
    const artist = p.track.artists?.[0]?.name ?? "";
    fetch(`/api-web/lyrics?track=${encodeURIComponent(p.track.name)}&artist=${encodeURIComponent(artist)}`)
      .then((r) => r.json())
      .then((d) => { if (!cancelled) setLyrics({ plain: d.lyrics ?? null, synced: d.syncedLyrics ?? null }); })
      .catch(() => { if (!cancelled) setLyrics({ plain: null, synced: null }); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trackId]);
  const syncedLines = useMemo(() => {
    if (!lyrics?.synced) return [];
    return lyrics.synced.split("\n").map((line) => {
      const m = line.match(/^\[(\d+):(\d+(?:\.\d+)?)\]\s?(.*)$/);
      return m ? { time: Number(m[1]) * 60 + Number(m[2]), text: m[3] } : null;
    }).filter(Boolean) as { time: number; text: string }[];
  }, [lyrics]);
  const activeLine = syncedLines.reduce((acc, l, i) => (p.currentTime >= l.time ? i : acc), -1);
  const subtitle = syncedLines.length > 0 && activeLine >= 0 ? (
    <button type="button" onClick={() => setLyricsOpen(true)} aria-label="Open lyrics"
      className="w-full cursor-pointer px-2 py-1 text-center">
      <span className="block truncate text-[13px] font-semibold leading-snug text-white">
        {syncedLines[activeLine]?.text || "♪"}
      </span>
      {syncedLines[activeLine + 1]?.text && (
        <span className="block truncate text-[11px] leading-snug text-white/40">
          {syncedLines[activeLine + 1].text}
        </span>
      )}
    </button>
  ) : null;
  const track = p.track;
  const artist = track?.artists?.map((a) => a.name).filter(Boolean).join(", ");

  const seekBar = (className: string) => (
    <input
      type="range"
      min={0}
      max={Math.max(p.duration, 0)}
      step={1}
      value={Math.min(scrub ?? p.currentTime, p.duration || 0)}
      disabled={!p.onSeek || !track}
      data-no-sheet-drag="true"
      onPointerDown={(e) => e.stopPropagation()}
      onChange={(e) => setScrub(Number(e.target.value))}
      onPointerUp={(e) => { const v = Number((e.target as HTMLInputElement).value); setScrub(null); p.onSeek?.(v); }}
      onKeyUp={(e) => { const v = Number((e.target as HTMLInputElement).value); setScrub(null); p.onSeek?.(v); }}
      aria-label="Seek"
      className={`h-1 cursor-pointer appearance-none rounded-full bg-white/25 accent-[#1db954] ${className}`}
      style={{
        background: `linear-gradient(to right,#1db954 ${p.progress}%,rgba(255,255,255,.25) ${p.progress}%)`,
      }}
    />
  );

  const controls = (big: boolean) => (
    <div className="flex items-center justify-center gap-4">
      {p.onToggleShuffle && (
        <button type="button" aria-label="Shuffle" onClick={p.onToggleShuffle}
          className={`cursor-pointer transition ${p.shuffleEnabled ? "text-[#1db954]" : "text-white/60 hover:text-white"}`}>
          <Shuffle size={big ? 22 : 17} />
        </button>
      )}
      <button
        type="button"
        aria-label="Previous"
        onClick={p.onSkipBack}
        disabled={!p.onSkipBack}
        className="cursor-pointer text-white/70 transition hover:text-white disabled:opacity-40"
      >
        <SkipBack size={big ? 30 : 20} fill="currentColor" />
      </button>
      <button
        type="button"
        aria-label={p.isPlaying ? "Pause" : "Play"}
        onClick={p.onPlayPause}
        className={`flex cursor-pointer items-center justify-center rounded-full bg-white text-black shadow-lg transition hover:scale-105 ${
          big ? "h-16 w-16" : "h-9 w-9"
        }`}
      >
        {p.isPlaying ? (
          <Pause size={big ? 28 : 18} fill="currentColor" />
        ) : (
          <Play size={big ? 28 : 18} fill="currentColor" className="ml-0.5" />
        )}
      </button>
      <button
        type="button"
        aria-label="Next"
        onClick={p.onSkipForward}
        disabled={!p.onSkipForward}
        className="cursor-pointer text-white/70 transition hover:text-white disabled:opacity-40"
      >
        <SkipForward size={big ? 30 : 20} fill="currentColor" />
      </button>
      {p.onCycleRepeat && (
        <button type="button" aria-label="Repeat" onClick={p.onCycleRepeat}
          className={`cursor-pointer transition ${p.repeatMode && p.repeatMode !== "off" ? "text-[#1db954]" : "text-white/60 hover:text-white"}`}>
          {p.repeatMode === "one" ? <Repeat1 size={big ? 22 : 17} /> : <Repeat size={big ? 22 : 17} />}
        </button>
      )}
    </div>
  );

  return (
    <>
      {/* Expanded now playing */}
      {expanded && track && (
        <div {...sheetHandlers} ref={expandedTrapRef} role="dialog" aria-modal="true" aria-label="Now playing" tabIndex={-1}
          className="fixed inset-0 z-[100] outline-none flex touch-none flex-col overscroll-none pt-[env(safe-area-inset-top)] bg-[#0a0a12] text-white"
          style={{
            transform: closing ? "translateY(100%)" : dragY ? `translateY(${dragY}px)` : undefined,
            opacity: closing ? 0.6 : dragY ? Math.max(0.55, 1 - dragY / 700) : undefined,
            transition: dragY && !closing ? "none" : "transform 260ms ease, opacity 260ms ease",
            overscrollBehavior: "none",
          }}>
          <div className="mx-auto flex w-full max-w-md flex-1 flex-col overflow-y-auto overscroll-none px-5 pb-6 pt-3">
            <button
              type="button"
              aria-label="Close player"
              onClick={closeExpanded}
              className="mb-3 flex h-8 w-8 cursor-pointer items-center justify-center self-start rounded-full bg-white/10 text-white/80 hover:text-white"
            >
              <ChevronDown size={20} />
            </button>
            <TrackImage
              src={track.image}
              alt={track.name}
              className="mx-auto aspect-square w-[min(72vw,300px)] rounded-2xl object-cover shadow-2xl"
            />
            <div className="mt-4 flex items-center gap-3">
              <div className="min-w-0 flex-1">
                <p className="truncate text-xl font-bold">{track.name}</p>
                <p className="truncate text-sm text-white/60">{artist}</p>
              </div>
              <Equalizer playing={p.isPlaying} />
            </div>
            <div className="mt-3">
              {seekBar("w-full")}
              <div className="mt-1.5 flex justify-between text-xs tabular-nums text-white/60">
                <span>{fmt(p.currentTime)}</span>
                <span>{fmt(p.duration)}</span>
              </div>
            </div>
            <div className="mt-3">{controls(true)}</div>
            <div className="mt-4 flex items-center justify-center gap-3">
              {p.onToggleLike && (
                <button type="button" aria-label="Like song" onClick={p.onToggleLike}
                  className={`flex cursor-pointer items-center gap-1.5 rounded-full px-4 py-2 text-sm font-semibold transition ${p.isLiked ? "bg-[#1db954] text-black" : "bg-white/10 text-white hover:bg-white/20"}`}>
                  <Heart size={16} fill={p.isLiked ? "currentColor" : "none"} /> {p.isLiked ? "Liked" : "Like"}
                </button>
              )}
              {p.onSleepTimer && (
                <div className="relative">
                  <button type="button" aria-label="Sleep timer" onClick={() => setSleepOpen(!sleepOpen)}
                    className={`flex cursor-pointer items-center gap-1.5 rounded-full px-4 py-2 text-sm font-semibold transition ${p.sleepMinutes ? "bg-[#1db954] text-black" : "bg-white/10 text-white hover:bg-white/20"}`}>
                    <Moon size={16} /> {p.sleepMinutes ? `${p.sleepMinutes} min` : "Sleep"}
                  </button>
                  {sleepOpen && (
                    <div className="absolute bottom-full left-1/2 z-10 mb-2 flex -translate-x-1/2 gap-1 glass-strong rounded-full p-1.5">
                      {[15, 30, 45, 60].map((m) => (
                        <button key={m} type="button" onClick={() => { p.onSleepTimer?.(m); setSleepOpen(false); }}
                          className="cursor-pointer rounded-full px-3 py-1.5 text-sm font-medium text-white hover:bg-white/15">{m}m</button>
                      ))}
                      <button type="button" onClick={() => { p.onSleepTimer?.(null); setSleepOpen(false); }}
                        className="cursor-pointer rounded-full px-3 py-1.5 text-sm font-medium text-white/70 hover:bg-white/15">Off</button>
                    </div>
                  )}
                </div>
              )}
            </div>
            <div className="glass-card mt-4 rounded-2xl px-2 py-1">
              {lyrics === null ? (
                <p className="py-1 text-center text-xs text-white/50">Loading lyrics...</p>
              ) : subtitle ?? (
                <button type="button" onClick={() => setLyricsOpen(true)}
                  className="w-full cursor-pointer py-1.5 text-center text-xs font-semibold text-white/70">
                  {lyrics.plain ? "Lyrics" : "No lyrics available"}
                </button>
              )}
            </div>
            {p.upNext.length > 0 && (
              <div className="mt-5">
                <h3 className="mb-2 text-base font-bold">Up next</h3>
                {p.upNext.slice(0, 8).map((t) => (
                  <button
                    key={t.videoId}
                    type="button"
                    onClick={() => p.canControlPlayback && p.onPlayTrack(t)}
                    className="flex w-full cursor-pointer items-center gap-3 rounded-md px-2 py-2 text-left transition hover:bg-white/10"
                  >
                    <TrackImage src={t.image} alt={t.name} className="h-9 w-9 shrink-0 rounded object-cover" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium">{t.name}</span>
                      <span className="block truncate text-xs text-white/60">
                        {t.artists?.map((a) => a.name).join(", ")}
                      </span>
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Full lyrics sheet */}
      {lyricsOpen && track && (
        <div ref={lyricsTrapRef} role="dialog" aria-modal="true" aria-label="Lyrics" tabIndex={-1} className="fixed inset-0 z-[110] flex flex-col outline-none pt-[env(safe-area-inset-top)] bg-[#0a0a12]/95 text-white backdrop-blur">
          <div className="mx-auto flex w-full max-w-md flex-1 flex-col overflow-hidden px-5 pb-6 pt-3">
            <div className="mb-3 flex items-center gap-3">
              <button type="button" aria-label="Close lyrics" onClick={() => setLyricsOpen(false)}
                className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-full bg-white/10 text-white/80 hover:text-white">
                <ChevronDown size={20} />
              </button>
              <div className="min-w-0">
                <p className="truncate text-sm font-bold">{track.name}</p>
                <p className="truncate text-xs text-white/60">{artist}</p>
              </div>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto">
              {syncedLines.length > 0 ? (
                <div className="space-y-2.5 py-4">
                  {syncedLines.map((l, i) => (
                    <p key={i} ref={i === activeLine ? (el) => el?.scrollIntoView({ block: "center", behavior: "smooth" }) : undefined}
                      className={`text-[15px] font-semibold leading-snug transition ${i === activeLine ? "text-[#1db954]" : "text-white/40"}`}>{l.text || "♪"}</p>
                  ))}
                </div>
              ) : lyrics?.plain ? (
                <p className="whitespace-pre-line py-4 text-sm leading-relaxed text-white/80">{lyrics.plain}</p>
              ) : (
                <p className="py-10 text-center text-sm text-white/50">No lyrics available.</p>
              )}
            </div>
            {subtitle}
          </div>
        </div>
      )}

      {/* Bottom bar */}
      {!expanded && (<div className="fixed inset-x-0 bottom-0 z-[80] text-white">
        {/* Mobile mini player (previous compact UI) */}
        {track && (<div className="glass-strong relative mx-2 mb-1.5 overflow-hidden rounded-2xl px-2.5 py-2 shadow-[0_14px_36px_rgba(0,0,0,.5)] sm:hidden">
          <div className="absolute inset-x-0 top-0 h-[2px] bg-white/15"><div className="h-full bg-[#1db954] transition-[width] duration-300" style={{width:`${Math.min(100,Math.max(0,p.progress))}%`}}/></div>
          <div className="flex items-center gap-2.5">
            <button type="button" onClick={() => setExpanded(true)} aria-label="Open player" className="shrink-0 cursor-pointer">
              <TrackImage src={track.image} alt={track.name} className="h-11 w-11 rounded-lg object-cover" />
            </button>
            <button type="button" onClick={() => setExpanded(true)} className="min-w-0 flex-1 cursor-pointer text-left">
              <span className="block truncate text-[13px] font-bold leading-tight">{track.name}</span>
              <span className="mt-0.5 block truncate text-[11px] text-white/60">{artist}</span>
            </button>
            <Equalizer playing={p.isPlaying} />
            <button type="button" aria-label={p.isPlaying ? "Pause" : "Play"} onClick={p.onPlayPause} className="flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-full bg-white text-black active:scale-95">
              {p.isPlaying ? <Pause size={18} fill="currentColor" /> : <Play size={18} fill="currentColor" className="ml-0.5" />}
            </button>
            <button type="button" aria-label="Next" onClick={p.onSkipForward} disabled={!p.onSkipForward} className="shrink-0 cursor-pointer p-1 text-white active:scale-95 disabled:opacity-40">
              <SkipForward size={22} fill="currentColor" />
            </button>
          </div>
        </div>)}

        {/* Mobile bottom navigation */}
        <nav className="glass-strong mx-3 mb-2 flex items-stretch justify-around gap-1 rounded-full p-1 pb-[max(env(safe-area-inset-bottom),4px)] shadow-[0_14px_40px_rgba(0,0,0,.55),inset_0_1px_0_rgba(255,255,255,.22)] sm:hidden">
          {[
            { label: "Home", tab: "home" as const, icon: Home, action: () => { setExpanded(false); p.onHome?.(); } },
            { label: "Browse", tab: "browse" as const, icon: Compass, action: p.onBrowse },
            { label: "Rooms", tab: "rooms" as const, icon: Users, action: () => p.onRooms?.() },
            { label: "Chat", tab: "chat" as const, icon: MessageCircle, action: p.onChat },
          ].map(({ label, tab, icon: IconCmp, action }) => {
            const active = (p.activeTab ?? "home") === tab;
            return (
            <button
              key={label}
              type="button"
              aria-current={active ? "page" : undefined}
              onClick={action}
              className={`flex min-w-[52px] flex-1 cursor-pointer flex-col items-center gap-0 rounded-full px-2 py-1 text-[9px] leading-tight transition-all duration-300 ease-out hover:text-white active:scale-95 ${active ? "nav-active scale-[1.03] font-bold" : "border border-transparent font-medium text-white/65"}`}
            >
              <IconCmp size={16} strokeWidth={active ? 2.6 : 2} />
              {label}
            </button>
            );
          })}
        </nav>

        {/* Desktop player bar */}
        {track && (<div className="glass-strong mx-3 mb-3 hidden rounded-3xl px-4 py-2.5 sm:grid sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)_minmax(0,1fr)] sm:items-center sm:gap-4">
          <button
            type="button"
            onClick={() => track && setExpanded(true)}
            className="flex min-w-0 cursor-pointer items-center gap-3 text-left"
          >
            {track ? (
              <TrackImage src={track.image} alt={track.name} className="h-12 w-12 shrink-0 rounded object-cover" />
            ) : (
              <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded bg-white/10">
                <Compass size={20} className="text-white/60" />
              </span>
            )}
            <span className="min-w-0">
              <span className="block truncate text-[13px] font-semibold">
                {track?.name ?? "Pick a song"}
              </span>
              <span className="block truncate text-xs text-white/60">
                {track ? artist : "Select a song"}
              </span>
            </span>
            {track && <Equalizer playing={p.isPlaying} />}
          </button>

          <div className="flex flex-col items-center gap-1.5">
            {controls(false)}
            <div className="flex w-full max-w-xl items-center gap-2 text-[11px] tabular-nums text-white/60">
              <span>{fmt(p.currentTime)}</span>
              {seekBar("flex-1 min-w-0")}
              <span>{fmt(p.duration)}</span>
            </div>
          </div>

          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={p.onBrowse}
              className={`mr-1 flex cursor-pointer items-center gap-1.5 rounded-full px-4 py-1.5 text-sm font-semibold transition hover:scale-[1.03] ${p.activeTab === "browse" ? "bg-[#1db954] text-black shadow-[0_0_24px_rgba(29,185,84,.55)]" : "bg-white text-black"}`}
            >
              <Compass size={16} /> Browse
            </button>
            <button
              type="button"
              aria-label={p.isMuted ? "Unmute" : "Mute"}
              onClick={p.onMute}
              className="cursor-pointer text-white/70 hover:text-white"
            >
              {p.isMuted || p.volume === 0 ? <VolumeX size={18} /> : <Volume2 size={18} />}
            </button>
            <input
              type="range"
              min={0}
              max={100}
              value={p.isMuted ? 0 : p.volume}
              onChange={(e) => p.onVolume(Number(e.target.value))}
              aria-label="Volume"
              className="hidden lg:block h-1 w-24 cursor-pointer appearance-none rounded-full bg-white/25 accent-white"
            />
          </div>
        </div>)}
      </div>)}
    </>
  );
}
