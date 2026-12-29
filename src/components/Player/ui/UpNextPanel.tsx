"use client";

/**
 * UpNextPanel — replaces the old queue panel. No queue management UI:
 * songs autoplay through recommendations, this just shows what's
 * coming next (Spotify "Up next" / radio pattern, adapted from
 * open-source Spotify-clone UI patterns, MIT; code fresh). CREDIT.md.
 */

import { memo, useEffect, useRef, useState } from "react";
import { Check, Compass, GripVertical, Play, Search, Sparkles, X } from "lucide-react";
import { LibraryPanel } from "./LibraryPanel";
import type { Track } from "@/utils/types";
import { TrackImage } from "@/components/ui/TrackImage";

interface Props {
  upNext: Track[];
  recommendations: Track[];
  canControlPlayback: boolean;
  activeVideoId: string | null | undefined;
  onPlayTrack: (track: Track) => void;
  onBrowse: () => void;
  onSearchClick?: () => void;
  recentTracks?: Array<{ videoId: string; trackName: string; artistName: string; image: string; playedAt: number }>;
  currentTrack?: Track | null;
  queueIds?: string[];
  onReorderQueue?: (trackIds: string[]) => void;
  onRemoveFromQueue?: (id: string) => void;
  sheetExpanded?: boolean;
  onSheetDown?: (y: number) => void;
  onSheetMove?: (y: number) => void;
  onSheetUp?: () => void;
  onToggleSheet?: (expand: boolean) => void;
}

const Row = memo(function Row({
  track, active, onPlay, rearrange, canRearrange, onLongPress, onRemove, dragProps,
}: {
  track: Track; active: boolean; onPlay: () => void;
  rearrange?: boolean; canRearrange?: boolean;
  onLongPress?: () => void; onRemove?: () => void;
  dragProps?: React.HTMLAttributes<HTMLDivElement>;
}) {
  const timer = useRef<number | null>(null);
  const startXY = useRef({x:0,y:0});
  const start = (e?: React.PointerEvent) => {
    if (!canRearrange || rearrange) return;
    if (e) startXY.current = { x: e.clientX, y: e.clientY };
    timer.current = window.setTimeout(() => { navigator.vibrate?.(30); onLongPress?.(); }, 450);
  };
  const cancel = () => { if (timer.current) window.clearTimeout(timer.current); timer.current = null; };
  return (
    <div
      {...(rearrange ? dragProps : {})}
      onPointerDown={(e) => { dragProps?.onPointerDown?.(e); start(e); }}
      onPointerUp={(e) => { dragProps?.onPointerUp?.(e); cancel(); }}
      onPointerLeave={cancel}
      onPointerMove={(e) => { if (Math.hypot(e.clientX-startXY.current.x, e.clientY-startXY.current.y) > 10) cancel(); dragProps?.onPointerMove?.(e); }}
      onPointerCancel={(e) => { cancel(); dragProps?.onPointerCancel?.(e); }}
      onContextMenu={(e) => { if (canRearrange) e.preventDefault(); }}
      data-rearrange={rearrange ? "true" : undefined}
      className={`group flex w-full items-center gap-2.5 rounded-lg px-1.5 py-1.5 text-left transition select-none ${rearrange ? "bg-white/[0.07] touch-none" : "hover:bg-white/10"}`}
    >
      {rearrange && <GripVertical size={18} className="shrink-0 cursor-grab text-white/50" />}
      <button type="button" onClick={() => !rearrange && onPlay()} className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 text-left">
        <span className="relative shrink-0">
          <TrackImage src={track.image} alt={track.name} className="h-11 w-11 rounded-md bg-white/10 object-cover" fallbackSrc="/queue/sunflower.jpg" />
          {!rearrange && <span className="absolute inset-0 flex items-center justify-center rounded bg-black/50 text-white opacity-0 transition group-hover:opacity-100"><Play size={16} fill="currentColor" /></span>}
        </span>
        <span className="min-w-0 flex-1">
          <span className={`block truncate text-[13px] leading-tight font-medium ${active ? "text-[#1db954]" : "text-white"}`}>{track.name}</span>
          <span className="block truncate text-[11px] leading-tight text-white/55">{track.artists?.map((a) => a.name).filter(Boolean).join(", ")}</span>
        </span>
      </button>
      {active && !rearrange && <span className="shrink-0 text-xs font-semibold text-[#1db954]">Playing</span>}
      {rearrange && onRemove && (
        <button type="button" aria-label="Remove from queue" onPointerDown={(e) => e.stopPropagation()} onClick={onRemove}
          className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full bg-red-500/20 text-red-300 transition hover:bg-red-500/40">
          <X size={16} />
        </button>
      )}
    </div>
  );
});

export function UpNextPanel(p: Props) {
  const [tab, setTab] = useState<"upnext" | "library">("upnext");
  const expanded = !!p.sheetExpanded;
  const upNextIds = new Set(p.upNext.map((t) => t.videoId));
  const recs = p.recommendations.filter((t) => !upNextIds.has(t.videoId));
  const play = (t: Track) => p.canControlPlayback && p.onPlayTrack(t);
  // Long-press a queue row -> rearrange mode: drag to reorder, X to remove.
  const queueIdSet = new Set(p.queueIds ?? []);
  const [rearrange, setRearrange] = useState(false);
  const [order, setOrder] = useState<Track[]>(p.upNext);
  const dragIdx = useRef<number | null>(null);
  const dragStartY = useRef(0);
  const orderKey = p.upNext.map((t) => t.id).join(",");
  useEffect(() => { if (dragIdx.current === null) setOrder(p.upNext); // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orderKey]);
  const rowH = 56;
  const dragHandlers = (idx: number): React.HTMLAttributes<HTMLDivElement> => ({
    onPointerDown: (e) => {
      if (!rearrange) return;
      dragIdx.current = idx; dragStartY.current = e.clientY;
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    },
    onPointerMove: (e) => {
      if (dragIdx.current === null) return;
      const dy = e.clientY - dragStartY.current;
      const steps = Math.round(dy / rowH);
      if (!steps) return;
      const from = dragIdx.current;
      const to = Math.max(0, Math.min(order.length - 1, from + steps));
      if (to === from) return;
      const next = [...order];
      const [moved] = next.splice(from, 1);
      next.splice(to, 0, moved);
      dragIdx.current = to; dragStartY.current += (to - from) * rowH;
      setOrder(next);
    },
    onPointerUp: () => {
      if (dragIdx.current === null) return;
      dragIdx.current = null;
      p.onReorderQueue?.(order.filter((t) => queueIdSet.has(t.id)).map((t) => t.id));
    },
    onPointerCancel: () => { dragIdx.current = null; setOrder(p.upNext); },
  });

  return (
    <div className="flex h-full min-h-0 flex-col gap-1.5 py-1 text-white">
      <div
        data-sheet-handle
        role="button"
        tabIndex={0}
        aria-expanded={expanded}
        aria-label={expanded ? "Collapse up next" : "Expand up next"}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") { e.preventDefault(); p.onToggleSheet?.(!expanded); }
          else if (e.key === "ArrowUp") { e.preventDefault(); p.onToggleSheet?.(true); }
          else if (e.key === "ArrowDown") { e.preventDefault(); p.onToggleSheet?.(false); }
        }}
        onClick={() => { /* pointer tap toggles via sheet handlers; keyboard uses onKeyDown */ }}
        className="mx-auto flex h-5 w-full shrink-0 cursor-grab touch-none items-center justify-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-[#1db954] active:cursor-grabbing"
      >
        <span className="h-1.5 w-12 rounded-full bg-white/35" />
      </div>
      <div className="hidden items-center gap-2 px-2 sm:flex">
        <button
          type="button"
          onClick={p.onBrowse}
          className="flex h-10 flex-1 cursor-pointer items-center justify-center gap-2 rounded-full bg-white text-sm font-bold text-black transition hover:scale-[1.01]"
        >
          <Compass size={18} /> Browse songs
        </button>
        <button
          type="button"
          onClick={p.onSearchClick}
          aria-label="Search songs"
          className="flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-full bg-white/15 text-white transition hover:bg-white/25"
        >
          <Search size={18} />
        </button>
      </div>

      <div className="flex gap-2 px-2">
        {([["upnext", "Up next"], ["library", "Library"]] as const).map(([key, label]) => (
          <button key={key} type="button" onClick={() => setTab(key)}
            className={`cursor-pointer rounded-full px-3.5 py-1 text-[13px] font-semibold transition ${tab === key ? "bg-white text-black" : "bg-white/10 text-white hover:bg-white/20"}`}>
            {label}
          </button>
        ))}
      </div>
      {tab === "library" ? (
        <div className="min-h-0 flex-1">
          <LibraryPanel
            recentTracks={p.recentTracks ?? []}
            canControlPlayback={p.canControlPlayback}
            activeVideoId={p.activeVideoId}
            currentTrack={p.currentTrack ?? null}
            onPlayTrack={p.onPlayTrack}
          />
        </div>
      ) : (
      <div data-sheet-scroll className="min-h-0 flex-1 overflow-y-auto overscroll-none px-1 pb-2">
        {p.upNext.length > 0 && (
          <>
            {rearrange && (
              <div className="flex justify-end px-2 pb-1">
                <button type="button" onClick={() => setRearrange(false)} className="flex cursor-pointer items-center gap-1 rounded-full bg-[#1db954] px-3 py-1 text-xs font-bold text-black">
                  <Check size={14} /> Done
                </button>
              </div>
            )}
            {order.slice(0, 50).map((t, i) => (
              <Row key={`up-${t.id}-${t.videoId}`} track={t} active={p.activeVideoId === t.videoId} onPlay={() => play(t)}
                rearrange={rearrange && queueIdSet.has(t.id)}
                canRearrange={p.canControlPlayback && queueIdSet.has(t.id) && !!p.onReorderQueue}
                onLongPress={() => setRearrange(true)}
                onRemove={() => p.onRemoveFromQueue?.(t.id)}
                dragProps={dragHandlers(i)} />
            ))}
          </>
        )}

        {recs.length > 0 && (
          <>
            <h3 className="flex items-center gap-1.5 px-2 pb-1 pt-3 text-[13px] font-bold">
              <Sparkles size={16} className="text-[#1db954]" /> Made for you
            </h3>
            {recs.slice(0, 50).map((t) => (
              <Row key={`rec-${t.videoId}`} track={t} active={p.activeVideoId === t.videoId} onPlay={() => play(t)} />
            ))}
          </>
        )}

        {p.upNext.length === 0 && recs.length === 0 && (
          <div className="px-4 py-14 text-center">
            <Compass size={36} className="mx-auto text-white/40" />
            <p className="mt-3 text-sm font-semibold">Nothing playing yet</p>
            <p className="mt-1 text-xs text-white/50">
              No songs yet.
            </p>
            <button
              type="button"
              onClick={p.onBrowse}
              className="mt-4 cursor-pointer rounded-full bg-[#1db954] px-6 py-2.5 text-sm font-bold text-black transition hover:scale-[1.03]"
            >
              Browse songs
            </button>
          </div>
        )}
      </div>
      )}
    </div>
  );
}
