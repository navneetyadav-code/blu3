"use client";

import { useEffect, useRef, useState, useCallback } from "react";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { useRoom } from "@/hooks/useRoom";
import { useRoomSocket } from "@/hooks/useRoomSocket";
import { useAuth } from "@/hooks/useAuth";
import { usePlayerState } from "@/hooks/usePlayerState";
import { usePlayerEngine } from "@/hooks/usePlayerEngine";
import { resolveLink } from "@/utils/ytdl";

import { useSearch } from "@/hooks/useSearch";
import { useSuggestions } from "@/hooks/useSuggestions";
import { apiFetch } from "@/lib/api";
import { onVisibilityChange } from "@/utils/visibilityCoordinator";
import { RoomBackground } from "@/components/Player/ui/RoomBackground";
import { Track, PlayerState } from "@/utils/types";
import {
  asTrackFromPlayback,
  asTrackFromRecent,
  RoomTheme,
} from "@/utils/roomHelpers";
import { usePlaylists } from "@/hooks/usePlaylists";
import { useFocusTrap } from "@/hooks/useFocusTrap";
import { RightSidebar } from "@/components/Player/ui/RightSidebar";
import { RoomLoading } from "@/components/Player/ui/RoomLoading";
import { SquarePlayer } from "@/components/Player/ui/SquarePlayer";
import { RoomStars } from "@/components/Player/ui/RoomStars";
import { RoomTopSection } from "@/components/Player/ui/RoomTopSection";
import { RoomFooter } from "@/components/Player/ui/RoomFooter";
import { QueueToast } from "@/components/Player/ui/QueueToast";
import { RoomErrorModal } from "@/components/Player/ui/RoomErrorModal";
import { BottomPlayer } from "@/components/Player/ui/BottomPlayer";
import { fetchRecommendations, fetchFeedSections, interleaveSections, type FeedSection } from "@/lib/recommendations";
import { recordSignal, recordOnboard, tasteQueries, topTasteArtists, hasTaste, syncTaste } from "@/lib/taste";
import { applyDjVibe } from "@/lib/dj";
import dynamic from "next/dynamic";

// Overlays are only needed after a tap: lazy-load them so the room's
// initial bundle (player engine included) stays light.
const SearchOverlay = dynamic(
  () => import("@/components/Player/ui/SearchOverlay").then((m) => m.SearchOverlay),
  { ssr: false },
);
const RoomsOverlay = dynamic(
  () => import("@/components/Player/ui/RoomsOverlay").then((m) => m.RoomsOverlay),
  { ssr: false },
);
const BrowseOverlay = dynamic(
  () => import("@/components/Player/ui/BrowseOverlay").then((m) => m.BrowseOverlay),
  { ssr: false },
);
const ChatPanel = dynamic(
  () => import("@/components/Player/ui/ChatPanel").then((m) => m.ChatPanel),
  { ssr: false },
);

const API_URL = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";
type RepeatMode = "off" | "all" | "one";

export default function RoomPage() {
  const params = useParams();
  const router = useRouter();
  const searchParams = useSearchParams();
  const queuePlaylistId = searchParams
    ? searchParams.get("queuePlaylistId")
    : null;
  const code = (params.code as string)?.toUpperCase();

  const { user, loading: authLoading, logout } = useAuth();
  const { room, joinRoom, leaveRoom } = useRoom();
  const setPlayerStateRef = useRef<((s: PlayerState) => void) | null>(null);

  const player = usePlayerState();
  setPlayerStateRef.current = player.setPlayerState;

  const engine = usePlayerEngine({
    nowPlaying: player.nowPlaying,
    isPlaying: player.playing,
    volume: player.volume,
    isMuted: player.isMuted,
    pendingStartTimeRef: player.pendingStartTimeRef,
    onPlay: () => player.handlePlayEvent(),
    onPause: () => player.handlePauseEvent(),
    onTrackEnd: () => {
      player.setPlayerState("ended");
    },
  });
  const engineRef = useRef(engine);
  useEffect(() => {
    engineRef.current = engine;
  }, [engine]);
  const driftGraceUntilRef = useRef(0);

  const { likedTrackIds, toggleLike } = usePlaylists();
  const searchState = useSearch();
  const suggestState = useSuggestions(API_URL);

  const [chatInput, setChatInput] = useState("");
  const [joined, setJoined] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [chatOpen, setChatOpen] = useState(false);
  const chatTrapRef = useFocusTrap<HTMLDivElement>(chatOpen);
  const [roomTheme, setRoomTheme] = useState<RoomTheme>("purple");
  const [listenerMuted, setListenerMuted] = useState(false);
  const [joinToasts, setJoinToasts] = useState<
    Array<{ id: string; name: string; avatar?: string }>
  >([]);
  const [queueToast, setQueueToast] = useState<{
    playlistName: string;
    image: string;
    trackCount: number;
  } | null>(null);
  const [joinErrorMessage, setJoinErrorMessage] = useState<string | null>(null);
  const [starsMounted, setStarsMounted] = useState(false);
  const [browseOpen, setBrowseOpen] = useState(false);
  const [roomsOpen, setRoomsOpen] = useState(false);
  // Mobile home sheet: 0 = 70% song / 30% up-next peek, 1 = listing full.
  const [sheetP, setSheetP] = useState(0);
  const [sheetDragging, setSheetDragging] = useState(false);
  const [isMobile, setIsMobile] = useState(false);
  const sheetDragRef = useRef<{ y: number; startP: number; moved: boolean } | null>(null);
  useEffect(() => {
    const mq = window.matchMedia("(max-width: 639px)");
    const upd = () => setIsMobile(mq.matches);
    upd(); mq.addEventListener("change", upd);
    return () => mq.removeEventListener("change", upd);
  }, []);
  const sheetAnimRef = useRef(380);
  const sheetRafRef = useRef(0);
  // Perf: drag updates a CSS var directly (no React re-render per pixel,
  // whole room page used to re-render every frame). State only on snap.
  const sheetWrapRef = useRef<HTMLDivElement | null>(null);
  const sheetPRef = useRef(0);
  const applySheetP = (v: number) => {
    sheetPRef.current = v;
    sheetWrapRef.current?.style.setProperty("--sp", String(v));
  };
  const tweenSheetP = (target: number) => {
    const from = sheetPRef.current, t0 = performance.now(), dur = sheetAnimRef.current;
    cancelAnimationFrame(sheetRafRef.current);
    const step = (t: number) => {
      const k = Math.min(1, (t - t0) / dur), e = 1 - Math.pow(1 - k, 3);
      applySheetP(from + (target - from) * e);
      if (k < 1) sheetRafRef.current = requestAnimationFrame(step);
      else setSheetP(target);
    };
    sheetRafRef.current = requestAnimationFrame(step);
  };
  const sheetHandlers = {
    // Whole-surface sheet drag (mobile): song card, header and handle drag
    // the sheet; the list scrolls natively except drag-down at its top
    // (collapses) — buttons/sliders/rearrange rows are never hijacked,
    // and a still long-press cancels the sheet so queue rearrange wins.
    onPointerDown: (e: React.PointerEvent) => {
      if (!isMobile || e.button > 0) return;
      const el = e.target as HTMLElement;
      // Radix slider: role=slider is only on the tiny thumb, the track
      // itself has none — exclude the whole slider root (data-no-sheet-drag)
      // or seek drags become sheet drags and the layout moves under finger.
      if (el.closest("[data-portal-modal='true']")) return;
      const inList = !!el.closest("[data-sheet-scroll]");
      if (!inList && el.closest("button:not([data-sheet-handle]), input, select, textarea, a, audio, video, [role='slider'], [role='switch'], [data-no-sheet-drag='true'], [data-rearrange='true']")) return;
      if (inList && el.closest("input, select, textarea, audio, video, [role='slider'], [data-no-sheet-drag='true'], [data-rearrange='true']")) return;
      cancelAnimationFrame(sheetRafRef.current);
      const list = el.closest<HTMLElement>("[data-sheet-scroll]");
      sheetDragRef.current = {
        pid: e.pointerId, y: e.clientY, x: e.clientX, startP: sheetPRef.current, moved: false, engaged: !list,
        list, baseScroll: list?.scrollTop ?? 0, at: performance.now(), samples: [{ y: e.clientY, t: performance.now() }],
        handle: !!el.closest("[data-sheet-handle]"), cancelled: false,
      } as any;
      const d: any = sheetDragRef.current;
      d.longPressTimer = window.setTimeout(() => { if (!d.moved) d.cancelled = true; }, 400);
    },
    onPointerMove: (e: React.PointerEvent) => {
      const d: any = sheetDragRef.current; if (!d || d.cancelled || e.pointerId !== d.pid) return;
      const dy = e.clientY - d.y;
      if (!d.moved && Math.abs(e.clientX - d.x) > 10 && Math.abs(e.clientX - d.x) > Math.abs(dy) * 1.5) { d.cancelled = true; return; } // horizontal gesture (seek etc.) — sheet never engages
      if (!d.engaged) {
        // Inside the list: scroll-up expands first; scroll-down once the
        // list reaches its top (even mid-gesture, after native scrolling
        // back to top) minimizes to 70/30 the same smooth way. Rebase
        // the drag origin at engagement so the sheet doesn't jump by
        // the distance already spent scrolling the list.
        const engage = () => {
          d.engaged = true; d.y = e.clientY; d.startP = sheetPRef.current;
          d.baseScroll = d.list?.scrollTop ?? 0; d.samples = [{ y: e.clientY, t: performance.now() }];
        };
        if (d.list && d.startP < 0.99 && dy < -6) engage();
        else if (d.list && sheetPRef.current > 0.01 && d.list.scrollTop <= 0 && dy > 6) engage();
        else return; // native list scroll
      }
      if (Math.abs(dy) > 4) { d.moved = true; window.clearTimeout(d.longPressTimer); }
      if (!d.moved) return;
      setSheetDragging(true);
      const now = performance.now();
      d.samples.push({ y: e.clientY, t: now });
      d.samples = d.samples.filter((smp: any) => now - smp.t < 120);
      const travel = Math.max(180, window.innerHeight * 0.38); // high sensitivity
      const raw = d.startP - dy / travel;
      // Sheet full: extra upward drag scrolls the list in the same gesture.
      if (d.list && raw > 1) d.list.scrollTop = d.baseScroll + (raw - 1) * travel;
      const next = Math.min(1, Math.max(0, raw));
      cancelAnimationFrame(sheetRafRef.current);
      sheetRafRef.current = requestAnimationFrame(() => applySheetP(next));
    },
    onPointerUp: (e: React.PointerEvent) => {
      const d: any = sheetDragRef.current; if (d && e.pointerId !== d.pid) return; sheetDragRef.current = null;
      if (d?.moved) { const sup = (ev: Event) => { ev.stopPropagation(); ev.preventDefault(); }; window.addEventListener("click", sup, { capture: true, once: true }); setTimeout(() => window.removeEventListener("click", sup, { capture: true } as any), 350); }
      if (!d) return;
      window.clearTimeout(d.longPressTimer);
      setSheetDragging(false);
      if (d.cancelled || !d.engaged) return;
      if (!d.moved) { if (d.handle) tweenSheetP(sheetPRef.current > 0.5 ? 0 : 1); return; }
      // Momentum: project position from release velocity, snap full/70-30.
      const smp = d.samples;
      const dt = Math.max(1, smp[smp.length - 1].t - smp[0].t);
      const vel = (smp[smp.length - 1].y - smp[0].y) / dt; // px/ms, + = down
      const travel = Math.max(180, window.innerHeight * 0.38);
      const projected = sheetPRef.current - (vel * 220) / travel;
      sheetAnimRef.current = Math.round(Math.min(520, Math.max(240, 420 - Math.abs(vel) * 160)));
      const target = projected > 0.38 ? 1 : 0;
      tweenSheetP(target);
      // Momentum handoff: upward fling that fills the sheet keeps
      // gliding the list instead of stopping dead at full expansion.
      if (target === 1 && d.list && vel < -0.35) {
        const list = d.list; let v = -vel * 16; let last = performance.now();
        const glide = (t: number) => {
          const dt = Math.min(32, t - last); last = t;
          list.scrollTop += v * (dt / 16); v *= Math.pow(0.94, dt / 16);
          if (v > 0.6 && list.scrollTop < list.scrollHeight - list.clientHeight - 1)
            requestAnimationFrame(glide);
        };
        window.setTimeout(() => requestAnimationFrame(glide), sheetAnimRef.current * 0.55);
      }
    },
    onPointerCancel: (e: React.PointerEvent) => {
      const d: any = sheetDragRef.current; if (d && e.pointerId !== d.pid) return; sheetDragRef.current = null;
      if (d) window.clearTimeout(d.longPressTimer);
      setSheetDragging(false);
      if (d?.engaged && d?.moved && !d?.cancelled) tweenSheetP(sheetPRef.current > 0.38 ? 1 : 0);
    },
  };
  const [recommendations, setRecommendations] = useState<Track[]>([]);
  const [feedSections, setFeedSections] = useState<FeedSection[]>([]);
  const recommendationsRef = useRef<Track[]>([]);
  const recSeedRef = useRef<string | null>(null);
  const autoplayAddedRef = useRef<Set<string>>(new Set());
  const prefetchedRef = useRef<string>("");
  const [personalQueries, setPersonalQueries] = useState<string[]>([]);
  const personalQueriesRef = useRef<string[]>([]);
  const [feedInfo, setFeedInfo] = useState<{ label: string; spotifyConnected: boolean; spotifyError: string }>(
    { label: "", spotifyConnected: false, spotifyError: "" },
  );
  const [sleepMinutes, setSleepMinutes] = useState<number | null>(null);
  const [resumeSaved, setResumeSaved] = useState<{ track: Track; position: number } | null>(null);
  const sleepTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    setStarsMounted(true);
  }, []);

  useEffect(() => {
    document.body.classList.toggle("dj-playing", player.playerState === "playing");
    void applyDjVibe(player.nowPlaying ?? null, player.playerState === "playing");
    const onVibe = () => void applyDjVibe(player.nowPlaying ?? null, player.playerState === "playing");
    window.addEventListener("blu3-vibe-mode", onVibe);
    return () => { document.body.classList.remove("dj-playing"); window.removeEventListener("blu3-vibe-mode", onVibe); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [player.playerState, player.nowPlaying?.videoId]);

  const originalQueueRef = useRef<Track[]>([]);

  const {
    connected,
    initialDataLoaded,
    isHost: socketIsHost,
    isHostActive,
    members,
    playback,
    playbackMode,
    messages,
    recentTracks,
    queue,
    setQueue,
    sendChat,
    sendTyping,
    sendChatReaction,
    sendChatRead,
    sendVoiceNote,
    typingUsers,
    sendPlay,
    sendPause,
    sendSeek,
    sendPlaybackMode,
    sendProgress,
    sendTrackEnded,
    getSyncedTime,
    getSyncedPosition,
    requestSync,
    addToQueue,
    removeFromQueue,
    reorderQueue,
    cycleQueueCurrent,
    clearQueue,
    unreadChatCount,
    resetUnreadChat,
  } = useRoomSocket({
    roomCode: joined ? code : null,
    chatOpen,
    onPlay: (state) => handlePlay(state),
    onPause: (state) => handlePause(state),
    onSeek: (state) => handleSeek(state),
    onPreResolved: (videoId, audioUrl) => {
      engineRef.current?.cacheResolvedUrl(videoId, audioUrl);
      engineRef.current?.preloadAudioData(audioUrl);
    },
    onPlaybackSync: (state, syncedTime) => {
      if (!state.videoId) {
        if (playerRef_fix.current.playerState !== "idle") {
          playerRef_fix.current.setPlayerState("idle");
          playerRef_fix.current.setNowPlaying(null);
          playerRef_fix.current.pause?.();
        }
        syncHandledRef.current = true;
        return;
      }
      syncHandledRef.current = true;
      let actualCurrentTime = state.currentTime ?? 0;
      const elapsedSinceSampled = state.updatedAt ? (syncedTime() - state.updatedAt) / 1000 : 0;
      if (elapsedSinceSampled > 0 && elapsedSinceSampled < 3600 && state.isPlaying) {
        actualCurrentTime += elapsedSinceSampled;
      }
      const p = playerRef_fix.current;
      if (p.nowPlaying?.videoId === state.videoId) {
        if (state.isPlaying) {
          p.play?.();
          if (
            !canControlPlaybackRef.current &&
            p.playerState === "playing" &&
            Date.now() > driftGraceUntilRef.current
          ) {
            const drift =
              actualCurrentTime - engineRef.current.getCurrentTime();
            if (Math.abs(drift) > 0.4) {
              engineRef.current.seekTo(actualCurrentTime);
              driftGraceUntilRef.current = Date.now() + 2000;
            } else if (Math.abs(drift) > 0.12) {
              engineRef.current.setPlaybackRate(drift > 0 ? 1.05 : 0.95);
            } else if (Math.abs(drift) <= 0.05) {
              engineRef.current.setPlaybackRate(1);
            }
          }
        } else {
          engineRef.current.setPlaybackRate(1);
          p.pause?.();
        }
      } else {
        engineRef.current.setPlaybackRate(1);
        driftGraceUntilRef.current = Date.now() + 3000;
        p.playTrack(
          {
            id: `room-${state.videoId}`,
            source: (state as any).source ?? "youtube",
            videoId: state.videoId,
            name: state.trackName,
            duration_ms: 0,
            explicit: false,
            artists: [{ name: state.artistName }],
            album: { name: "" },
            image: state.image,
          },
          actualCurrentTime,
          state.isPlaying,
        );
        if (state.isPlaying) p.play?.();
      }
    },
    onMemberJoined: useCallback((user: { name: string; avatar?: string }) => {
      const toastId = Date.now().toString();
      setJoinToasts((prev) => [
        ...prev,
        { id: toastId, name: user.name, avatar: user.avatar },
      ]);
      setTimeout(() => {
        setJoinToasts((prev) => prev.filter((t) => t.id !== toastId));
      }, 3000);
    }, []),
  });

  // Auto-prefetch next track when this track starts playing
  useEffect(() => {
    if (
      (engine.mode === "audio" || engine.mode === "youtube") &&
      queue.length > 1
    ) {
      const nowPlaying = player.nowPlaying;
      const currentIdx = queue.findIndex(
        (t) => t.videoId === nowPlaying?.videoId,
      );
      const nextTrack =
        currentIdx >= 0 && currentIdx + 1 < queue.length
          ? queue[currentIdx + 1]
          : queue[0];
      if (nextTrack && nextTrack.videoId !== nowPlaying?.videoId) {
        engine.prefetchNextTrack(nextTrack);
      }
    }
  }, [
    engine.mode,
    queue,
    player.nowPlaying?.videoId,
    engine.prefetchNextTrack,
  ]);

  const playbackRef = useRef(playback);
  useEffect(() => {
    playbackRef.current = playback;
  }, [playback]);

  useEffect(() => {
    if (!connected || !joined || !queuePlaylistId) return;

    apiFetch(`/api/playlists/${queuePlaylistId}`)
      .then((r) => r.json())
      .then((data) => {
        if (data.tracks && data.tracks.length > 0) {
          data.tracks.forEach((t: any) => {
            const source =
              t.source || (/^\d+$/.test(t.videoId) ? "jiosaavn" : "youtube");
            addToQueue({
              id: t.id,
              source,
              videoId: t.videoId,
              name: t.trackName,
              artists: [{ name: t.artistName }],
              album: { name: "" },
              image: t.image || "",
              duration_ms: t.durationMs || 0,
              explicit: false,
            });
          });
        }
        const coverImage = data.tracks?.find((t: any) => t.image)?.image || "";
        setQueueToast({
          playlistName: data.playlist?.name || "Imported Playlist",
          image: coverImage,
          trackCount: data.tracks?.length || 0,
        });
        setTimeout(() => setQueueToast(null), 4000);
      })
      .catch(() => {})
      .finally(() => {
        router.replace(`/room/${code}`);
      });
  }, [connected, joined, queuePlaylistId, code, addToQueue, router]);

  const isHost = room?.hostId === user?.id || socketIsHost;
  const canControlPlayback = isHost || !isHostActive || user?.role === "admin";
  const queueAdvanceLockRef = useRef<string | null>(null);
  const syncHandledRef = useRef(false);
  const joinedRef = useRef(joined);
  joinedRef.current = joined;
  const canControlPlaybackRef = useRef(canControlPlayback);
  const playerRef_fix = useRef(player);
  useEffect(() => {
    canControlPlaybackRef.current = canControlPlayback;
  }, [canControlPlayback]);
  useEffect(() => {
    playerRef_fix.current = player;
  }, [player]);

  const playbackTrack = asTrackFromPlayback(playback);
  const lastPlayedTrack = asTrackFromRecent(recentTracks[0]);
  const footerTrack = player.nowPlaying ?? playbackTrack ?? lastPlayedTrack;
  const nextTrack = (() => {
    const playingId = player.nowPlaying?.videoId || player.nowPlaying?.id;
    if (!playingId) return queue[0] || null;
    const idx = queue.findIndex(
      (t) => t.videoId === playingId || t.id === playingId,
    );
    if (idx >= 0 && idx + 1 < queue.length) return queue[idx + 1];
    if (idx >= 0 && playbackMode.repeatMode === "all") return queue[0];
    return queue[0] || null;
  })();
  const upNext = (() => {
    const playingId = player.nowPlaying?.videoId || player.nowPlaying?.id;
    const rest = queue.filter(
      (t) => t.videoId !== playingId && t.id !== playingId,
    );
    return rest.length > 0 ? rest : recommendations;
  })();
  const footerPlayerState =
    player.playerState === "idle" && playback?.videoId
      ? playback.isPlaying
        ? "loading"
        : "paused"
      : player.playerState === "loading" && playback?.videoId && !playback.isPlaying
        ? "paused"
        : player.playerState === "idle" && !playback?.videoId
          ? "idle"
          : player.playerState;

  const isLiked = player.nowPlaying?.videoId
    ? likedTrackIds.has(player.nowPlaying.videoId)
    : false;
  const handleToggleLike = useCallback(() => {
    if (player.nowPlaying) {
      recordSignal(isLiked ? "unlike" : "like", player.nowPlaying);
      toggleLike(player.nowPlaying);
    }
  }, [player.nowPlaying, toggleLike, isLiked]);

  const handlePlay = useCallback(
    (state: {
      videoId: string;
      seekTo: number;
      serverTime: number;
      id?: string;
      trackName?: string;
      artistName?: string;
      image?: string;
      duration_ms?: number;
    }) => {
      if (!state.videoId) return;
      const elapsed = Math.min(
        60,
        Math.max(0, (getSyncedTime() - state.serverTime) / 1000),
      );
      const adjustedSeek = Math.max(0, state.seekTo ?? 0) + elapsed;

      const track = {
        id: state.id ?? `room-${state.videoId}`,
        source: (state as any).source ?? "youtube",
        videoId: state.videoId,
        name: state.trackName ?? "Playing from room",
        duration_ms: state.duration_ms ?? 0,
        explicit: false,
        artists: [{ name: state.artistName ?? "" }],
        album: { name: "" },
        image: state.image ?? "",
      };

      driftGraceUntilRef.current = Date.now() + 3000;
      if (player.nowPlaying?.videoId === state.videoId) {
        if (
          !canControlPlayback &&
          Math.abs(engineRef.current.getCurrentTime() - adjustedSeek) > 0.4
        ) {
          engineRef.current.seekTo(adjustedSeek);
        }
        player.play?.();
      } else if (!canControlPlayback && listenerMuted) {
        player.playTrack(track, adjustedSeek, true);
        if (!player.isMuted) player.toggleMute();
      } else {
        player.playTrack(track, adjustedSeek, true);
      }
    },
    [getSyncedTime, player.nowPlaying?.videoId, player.play, player.playTrack, canControlPlayback, listenerMuted],
  );

  const handlePause = useCallback(
    (state: { serverTime: number; positionSec: number }) => {
      driftGraceUntilRef.current = Date.now() + 2000;
      engineRef.current.seekTo(state.positionSec);
      player.pause?.();
    },
    [player.pause],
  );

  const lastLocalSeekRef = useRef<{ time: number; at: number }>({ time: -1, at: 0 });
  const handleSeek = useCallback(
    (state: { seekTo: number; serverTime: number }) => {
      // Server broadcasts seek back to the sender too — re-seeking
      // ourselves mid-drag fought the user's finger. Ignore own echo.
      const own = lastLocalSeekRef.current;
      if (Date.now() - own.at < 2500 && Math.abs(state.seekTo - own.time) < 1.5) return;
      const elapsed = Math.max(0, (getSyncedTime() - state.serverTime) / 1000);
      driftGraceUntilRef.current = Date.now() + 2000;
      engineRef.current.seekTo(state.seekTo + elapsed);
    },
    [getSyncedTime],
  );

  const prevConnected = useRef(connected);
  useEffect(() => {
    if (connected && !prevConnected.current) {
      syncHandledRef.current = false;
    }
    prevConnected.current = connected;
  }, [connected]);

  useEffect(() => {
    if (
      !joined ||
      !playback?.videoId ||
      player.nowPlaying?.videoId === playback.videoId ||
      syncHandledRef.current
    )
      return;

      if (!canControlPlayback && playback.isPlaying) {
      const p = playerRef_fix.current;
      let time = playback.currentTime ?? 0;
      const anchorST = playback.anchorServerTime ?? playback.updatedAt ?? 0;
      if (anchorST) {
        const elapsed = (getSyncedTime() - anchorST) / 1000;
        if (elapsed > 0 && elapsed < 3600) time += elapsed;
      }
      if (!player.isMuted) player.toggleMute();
      p.playTrack(
        {
          id: `room-${playback.videoId}`,
          source: playback.source ?? "youtube",
          videoId: playback.videoId,
          name: playback.trackName,
          duration_ms: 0,
          explicit: false,
          artists: [{ name: playback.artistName }],
          album: { name: "" },
          image: playback.image,
        },
        time,
        false,
      );
      setListenerMuted(true);
    }
  }, [joined, playback, player.nowPlaying?.videoId, canControlPlayback]);

  useEffect(() => { if (joined) void syncTaste(); }, [joined]);

  // Personalized seeds (signal-based only): Blu3 liked + recent
  // history — never generic trending when personal data exists.
  useEffect(() => {
    if (!joined) return;
    let cancelled = false;
    (async () => {
      const queries: string[] = [];
      let label = "";
      if (queries.length === 0) {
        const artists: string[] = [];
        try {
          const res = await apiFetch("/api/playlists");
          const data = await res.json();
          const liked = (data.playlists ?? []).find((pl: any) => pl.isLiked);
          if (liked) {
            const detail = await apiFetch(`/api/playlists/${liked.id}`).then((r) => r.json());
            for (const t of (detail.tracks ?? []).slice(-10).reverse()) {
              if (t.artistName) { queries.push(`${t.artistName} songs`); artists.push(t.artistName); }
            }
          }
        } catch {}
        for (const t of recentTracks.slice(0, 8)) {
          if (t.artistName) { queries.push(`${t.artistName} hits`); artists.push(t.artistName); }
        }
        if (queries.length) {
          label = `From your liked & recent · ${[...new Set(artists)].slice(0, 3).join(", ")}`;
        }
      }
      // Taste profile (implicit signals) merges with liked/recent;
      // room-history artists above act as co-occurrence seeds.
      const tq = tasteQueries();
      if (tq.length) {
        queries.push(...tq);
        if (!label) label = `For you · ${topTasteArtists(3).join(", ")}`;
      }
      if (!cancelled) {
        setFeedInfo({ label, spotifyConnected: false, spotifyError: "" });
        if (queries.length) {
          const unique = [...new Set(queries)].slice(0, 10);
          if (unique.join("|") !== personalQueriesRef.current.join("|")) {
            personalQueriesRef.current = unique;
            setPersonalQueries(unique);
            recSeedRef.current = null; // refetch recommendations personalized
          }
        }
      }
    })();
    return () => { cancelled = true; };
    // recentTracks.length: retry once history loads so unconnected
    // users still get a personal (not generic) feed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [joined, recentTracks.length]);

  // Implicit signals: dwell on previous song -> early skip (<15s) is
  // strong negative, long listen (>=45s) is complete, replay is repeat.
  const dwellRef = useRef<{ track: Track; at: number } | null>(null);
  useEffect(() => {
    const cur = player.nowPlaying;
    const prev = dwellRef.current;
    if (prev && cur && prev.track.videoId !== cur.videoId) {
      const dwell = (Date.now() - prev.at) / 1000;
      if (dwell < 15) recordSignal("skip", prev.track);
      else if (dwell >= 45) recordSignal("complete", prev.track);
    } else if (prev && cur && prev.track.videoId === cur.videoId && Date.now() - prev.at > 30000) {
      recordSignal("repeat", cur);
    }
    if (cur) dwellRef.current = { track: cur, at: Date.now() };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [player.nowPlaying?.videoId]);

  const handleSleepTimer = useCallback((minutes: number | null) => {
    if (sleepTimerRef.current) clearTimeout(sleepTimerRef.current);
    setSleepMinutes(minutes);
    if (minutes) {
      sleepTimerRef.current = setTimeout(() => {
        setSleepMinutes(null);
        const p = playerRef_fix.current;
        if (p.playerState === "playing") {
          p.pause?.();
          if (canControlPlaybackRef.current) sendPause(engineRef.current.currentTime);
        }
      }, minutes * 60 * 1000);
    }
  }, [sendPause]);

  // ── Autoplay radio: recommendations seeded by the current song ──
  useEffect(() => {
    recommendationsRef.current = recommendations;
  }, [recommendations]);

  useEffect(() => {
    const seed = player.nowPlaying ?? lastPlayedTrack ?? null;
    const seedKey = seed?.videoId ?? "trending";
    if (!joined || recSeedRef.current === seedKey) return;
    recSeedRef.current = seedKey;
    autoplayAddedRef.current = new Set();
    let cancelled = false;
    const exclude = new Set(queue.map((t) => t.videoId));
    fetchFeedSections({
      seed,
      recent: recentTracks.map(asTrackFromRecent).filter(Boolean) as Track[],
      personalQueries: personalQueriesRef.current,
      excludeVideoIds: exclude,
    }).then((sections) => {
      if (cancelled || sections.length === 0) return;
      setFeedSections(sections);
      const recs = interleaveSections(sections, 20, exclude);
      if (recs.length > 0) setRecommendations(recs);
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [joined, player.nowPlaying?.videoId]);

  // Keep the internal playback list topped up with recommendations so
  // the next song always exists (no queue UI, never silence).
  useEffect(() => {
    if (!joined || !canControlPlayback || !player.nowPlaying) return;
    const playingId = player.nowPlaying.videoId;
    const upcoming = queue.filter((t) => t.videoId !== playingId);
    if (upcoming.length >= 6 || queue.length >= 16) return;
    const inQueue = new Set(queue.map((t) => t.videoId));
    const toAdd = recommendations
      .filter(
        (t) =>
          !inQueue.has(t.videoId) &&
          t.videoId !== playingId &&
          !autoplayAddedRef.current.has(t.videoId),
      )
      .slice(0, 8 - upcoming.length);
    toAdd.forEach((t) => {
      autoplayAddedRef.current.add(t.videoId);
      addToQueue(t);
    });
  }, [joined, canControlPlayback, player.nowPlaying?.videoId, queue, recommendations, addToQueue]);

  // Preload the actual next song early (and again near the end) so the
  // transition has no silence gap: engine swaps to the buffered element.
  useEffect(() => {
    const next = upNext[0];
    if (!next || next.videoId === player.nowPlaying?.videoId) return;
    const remaining = engine.duration - engine.currentTime;
    const bucket =
      engine.currentTime < 5 ? "start" : remaining < 45 ? "end" : "";
    if (!bucket) return;
    const key = `${player.nowPlaying?.videoId}->${next.videoId}:${bucket}`;
    if (prefetchedRef.current === key) return;
    prefetchedRef.current = key;
    engine.prefetchNextTrack(next);
  }, [upNext, player.nowPlaying?.videoId, engine.currentTime, engine.duration, engine.prefetchNextTrack]);

  const playRecommendationFallback = useCallback(
    async (seed: Track | null) => {
      if (!canControlPlaybackRef.current) return;
      let recs = recommendationsRef.current.filter(
        (t) => t.videoId !== seed?.videoId,
      );
      if (recs.length === 0) {
        recs = await fetchRecommendations(seed, new Set(), 10, personalQueriesRef.current);
        if (recs.length > 0) setRecommendations(recs);
      }
      const next = recs[0];
      if (!next) return;
      setQueue((prev) => [
        next,
        ...prev.filter((t) => t.videoId !== next.videoId),
      ]);
      playerRef_fix.current.playTrack(next, 0, true);
      sendPlay({
        id: next.id,
        source: next.source ?? "youtube",
        videoId: next.videoId,
        trackName: next.name,
        artistName: next.artists?.[0]?.name ?? "",
        image: next.image ?? "",
        currentTime: 0,
        duration_ms: next.duration_ms,
      });
    },
    [sendPlay, setQueue],
  );

  const maybeAdvanceQueue = useCallback(() => {
    if (!canControlPlaybackRef.current || !joined) return;
    const p = playerRef_fix.current;
    const activeTrack = p.nowPlaying;
    if (!activeTrack) {
      return;
    }

    const currentQueueTrack = queue[0];
    if (!currentQueueTrack) {
      void playRecommendationFallback(activeTrack);
      return;
    }

    const activeKey = activeTrack.videoId || activeTrack.id;
    if (!activeKey || queueAdvanceLockRef.current === activeKey) {
      return;
    }
    queueAdvanceLockRef.current = activeKey;

    sendTrackEnded(activeTrack.videoId);

    const isCurrentQueueTrack =
      currentQueueTrack.videoId === activeTrack.videoId ||
      currentQueueTrack.id === activeTrack.id;

    if (isCurrentQueueTrack) {
      if (playbackMode.repeatMode === "one") {
        p.playTrack(
          {
            id: activeTrack.id,
            source: activeTrack.source ?? "youtube",
            videoId: activeTrack.videoId,
            name: activeTrack.name,
            duration_ms: activeTrack.duration_ms,
            explicit: false,
            artists: activeTrack.artists ?? [{ name: "" }],
            album: activeTrack.album ?? { name: "" },
            image: activeTrack.image ?? "",
          },
          0,
          true,
        );
        sendPlay({
          id: activeTrack.id,
          source: activeTrack.source ?? "youtube",
          videoId: activeTrack.videoId,
          trackName: activeTrack.name,
          artistName: activeTrack.artists?.[0]?.name ?? "",
          image: activeTrack.image ?? "",
          currentTime: 0,
          duration_ms: activeTrack.duration_ms,
        });
        return;
      }

      const upcomingTracks = queue.slice(1);
      const nextTrack =
        upcomingTracks.length > 0
          ? playbackMode.shuffle
            ? upcomingTracks[Math.floor(Math.random() * upcomingTracks.length)]
            : upcomingTracks[0]
          : playbackMode.repeatMode === "all"
            ? currentQueueTrack
            : null;

      if (!nextTrack) {
        void playRecommendationFallback(activeTrack);
        return;
      }
      if (nextTrack.id !== currentQueueTrack.id) {
        cycleQueueCurrent(currentQueueTrack.id);
      }

      if (nextTrack) {
        p.playTrack(
          {
            id: nextTrack.id,
            source: nextTrack.source ?? "youtube",
            videoId: nextTrack.videoId,
            name: nextTrack.name,
            duration_ms: nextTrack.duration_ms,
            explicit: false,
            artists: nextTrack.artists ?? [{ name: "" }],
            album: nextTrack.album ?? { name: "" },
            image: nextTrack.image ?? "",
          },
          0,
          true,
        );
        sendPlay({
          id: nextTrack.id,
          source: nextTrack.source ?? "youtube",
          videoId: nextTrack.videoId,
          trackName: nextTrack.name,
          artistName: nextTrack.artists?.[0]?.name ?? "",
          image: nextTrack.image ?? "",
          currentTime: 0,
          duration_ms: nextTrack.duration_ms,
        });
      }
    } else {
      p.playTrack(
        {
          id: currentQueueTrack.id,
          source: currentQueueTrack.source ?? "youtube",
          videoId: currentQueueTrack.videoId,
          name: currentQueueTrack.name,
          duration_ms: currentQueueTrack.duration_ms,
          explicit: false,
          artists: currentQueueTrack.artists ?? [{ name: "" }],
          album: currentQueueTrack.album ?? { name: "" },
          image: currentQueueTrack.image ?? "",
        },
        0,
        true,
      );
      sendPlay({
        id: currentQueueTrack.id,
        source: currentQueueTrack.source ?? "youtube",
        videoId: currentQueueTrack.videoId,
        trackName: currentQueueTrack.name,
        artistName: currentQueueTrack.artists?.[0]?.name ?? "",
        image: currentQueueTrack.image ?? "",
        currentTime: 0,
        duration_ms: currentQueueTrack.duration_ms,
      });
    }
  }, [
    cycleQueueCurrent,
    canControlPlayback,
    joined,
    playbackMode.repeatMode,
    playbackMode.shuffle,
    player.nowPlaying,
    queue,
    sendTrackEnded,
    sendPlay,
    removeFromQueue,
    playRecommendationFallback,
  ]);

  useEffect(() => {
    if (player.playerState === "ended") {
      maybeAdvanceQueue();
    }
  }, [maybeAdvanceQueue, player.playerState]);

  // Never silence: if nothing is playing in a room with history and we
  // control playback, start a recommendation automatically.
  const idleAutoplayRef = useRef(false);
  useEffect(() => {
    if (
      !joined ||
      !initialDataLoaded ||
      !canControlPlayback ||
      player.nowPlaying ||
      playback?.videoId ||
      recentTracks.length === 0 ||
      idleAutoplayRef.current
    )
      return;
    const t = setTimeout(() => {
      idleAutoplayRef.current = true;
      void playRecommendationFallback(lastPlayedTrack ?? null);
    }, 2500);
    return () => clearTimeout(t);
  }, [joined, initialDataLoaded, canControlPlayback, player.nowPlaying, playback?.videoId, recentTracks.length, playRecommendationFallback, lastPlayedTrack]);

  useEffect(() => {
    const activeKey =
      player.nowPlaying?.videoId || player.nowPlaying?.id || null;
    if (!activeKey) {
      queueAdvanceLockRef.current = null;
      return;
    }
    if (
      queueAdvanceLockRef.current === activeKey &&
      ["loading", "playing"].includes(player.playerState) &&
      engineRef.current.currentTime < 2
    ) {
      queueAdvanceLockRef.current = null;
      return;
    }
    if (
      queueAdvanceLockRef.current &&
      queueAdvanceLockRef.current !== activeKey
    )
      queueAdvanceLockRef.current = null;
  }, [
    player.nowPlaying?.id,
    player.nowPlaying?.videoId,
    player.playerState,
    engineRef.current.currentTime,
  ]);

  useEffect(() => {
    if (
      !canControlPlayback ||
      !joined ||
      player.playerState !== "playing" ||
      !player.nowPlaying?.duration_ms
    )
      return;
    const activeTrack = player.nowPlaying;
    const currentQueueTrack = queue[0];
    if (
      !currentQueueTrack ||
      (currentQueueTrack.videoId !== activeTrack.videoId &&
        currentQueueTrack.id !== activeTrack.id)
    )
      return;
    const intervalId = window.setInterval(() => {
      const ct = engineRef.current.currentTime;
      const dur =
        engineRef.current.duration ||
        (player.nowPlaying?.duration_ms
          ? player.nowPlaying.duration_ms / 1000
          : 0);
      if (dur > 0 && ct >= Math.max(dur - 2, 0)) {
        maybeAdvanceQueue();
      }
    }, 1000);
    return () => window.clearInterval(intervalId);
  }, [
    canControlPlayback,
    joined,
    maybeAdvanceQueue,
    player.nowPlaying,
    player.playerState,
    queue,
  ]);

  const handleAdminPlayTrack = useCallback(
    (track: Track) => {
      if (!canControlPlayback || !track.videoId) return;
      recordSignal("play", track);
      const oldFirst = queue[0];
      setQueue((prev) => {
        const filtered = prev.filter(
          (t) => t.id !== track.id || t.videoId !== track.videoId,
        );
        return [track, ...filtered];
      });
      if (oldFirst && oldFirst.id !== track.id) cycleQueueCurrent(oldFirst.id);
      player.playTrack(track, 0, true);
      sendPlay({
        id: track.id,
        source: track.source ?? "youtube",
        videoId: track.videoId,
        trackName: track.name,
        artistName: track.artists?.[0]?.name ?? "",
        image: track.image ?? "",
        currentTime: 0,
        duration_ms: track.duration_ms,
      });
    },
    [canControlPlayback, player.playTrack, sendPlay, cycleQueueCurrent, queue],
  );

  const handleSeekAction = useCallback(
    (seekToTime: number) => {
      if (!canControlPlayback || !player.nowPlaying?.videoId) return;
      lastLocalSeekRef.current = { time: seekToTime, at: Date.now() };
      driftGraceUntilRef.current = Date.now() + 3000;
      engineRef.current.seekTo(seekToTime);
      sendSeek(seekToTime);
    },
    [canControlPlayback, player.nowPlaying?.videoId, sendSeek],
  );

  const handlePlayPauseAction = useCallback(() => {
    if (!canControlPlayback) return;
    if (!player.nowPlaying?.videoId) {
      const firstTrack = queue[0];
      if (!firstTrack) return;
      player.playTrack(firstTrack, 0, true);
      sendPlay({
        id: firstTrack.id,
        source: firstTrack.source ?? "youtube",
        videoId: firstTrack.videoId,
        trackName: firstTrack.name,
        artistName: firstTrack.artists?.[0]?.name ?? "",
        image: firstTrack.image ?? "",
        currentTime: 0,
        duration_ms: firstTrack.duration_ms,
      });
      return;
    }
    if (player.playerState === "playing") {
      player.pause?.();
      sendPause(engineRef.current.currentTime);
      return;
    }
    player.play?.();
    sendPlay({
      id: player.nowPlaying.id,
      source: player.nowPlaying.source ?? "youtube",
      videoId: player.nowPlaying.videoId,
      trackName: player.nowPlaying.name,
      artistName: player.nowPlaying.artists?.[0]?.name ?? "",
      image: player.nowPlaying.image ?? "",
      currentTime: engineRef.current.currentTime,
      duration_ms: player.nowPlaying.duration_ms,
    });
  }, [
    canControlPlayback,
    player.nowPlaying,
    player.playerState,
    player.pause,
    player.play,
    engineRef.current.currentTime,
    queue,
    sendPause,
    sendPlay,
    player.playTrack,
  ]);

  const handleListenerPlay = useCallback(() => {
    if (!playback?.isPlaying) return;
    let actualCurrentTime = playback.currentTime ?? 0;
    if (playback.updatedAt) {
      const elapsed = (getSyncedTime() - playback.updatedAt) / 1000;
      if (elapsed > 0 && elapsed < 3600) actualCurrentTime += elapsed;
    }
    if (player.isMuted) player.toggleMute();
    engineRef.current.seekTo(actualCurrentTime);
    setListenerMuted(false);
  }, [playback, getSyncedTime, player]);

  const handleListenerPause = useCallback(() => {
    if (!player.isMuted) player.toggleMute();
    setListenerMuted(true);
  }, [player]);

  const onPlayPauseAction = canControlPlayback
    ? handlePlayPauseAction
    : listenerMuted || player.playerState !== "playing"
      ? handleListenerPlay
      : handleListenerPause;

  const handleSkipForward = useCallback(() => {
    if (!canControlPlayback || !joined) return;
    const playingId = player.nowPlaying?.videoId || player.nowPlaying?.id;
    if (!playingId) return;
    const currentIdx = queue.findIndex(
      (t) => t.videoId === playingId || t.id === playingId,
    );
    if (currentIdx === -1) {
      void playRecommendationFallback(player.nowPlaying);
      return;
    }
    const currentTrack = queue[currentIdx];
    if (currentTrack) cycleQueueCurrent(currentTrack.id);
    const upcomingTracks = queue.slice(currentIdx + 1);
    const nextTrack =
      upcomingTracks.length > 0
        ? playbackMode.shuffle
          ? upcomingTracks[Math.floor(Math.random() * upcomingTracks.length)]
          : upcomingTracks[0]
        : playbackMode.repeatMode === "all"
          ? queue[0]
          : null;
    if (!nextTrack) {
      void playRecommendationFallback(player.nowPlaying);
      return;
    }
    player.playTrack(nextTrack, 0, true);
    sendPlay({
      id: nextTrack.id,
      source: nextTrack.source ?? "youtube",
      videoId: nextTrack.videoId,
      trackName: nextTrack.name,
      artistName: nextTrack.artists?.[0]?.name ?? "",
      image: nextTrack.image ?? "",
      currentTime: 0,
      duration_ms: nextTrack.duration_ms,
    });
  }, [
    canControlPlayback,
    joined,
    playbackMode.repeatMode,
    playbackMode.shuffle,
    player.nowPlaying,
    queue,
    sendPlay,
    cycleQueueCurrent,
  ]);

  const handleVolumeWrapped = useCallback(
    (val: number) => {
      player.handleVolume(val);
    },
    [player],
  );

  const toggleMuteWrapped = useCallback(() => {
    if (listenerMuted) {
      handleListenerPlay();
    } else {
      player.toggleMute();
    }
  }, [listenerMuted, handleListenerPlay, player]);

  const handleSkipBack = useCallback(() => {
    if (!canControlPlayback || !joined) return;

    const currentTrack = player.nowPlaying;

    if (engineRef.current.currentTime > 3) {
      if (!currentTrack?.videoId) return;
      engineRef.current.seekTo(0);
      sendSeek(0);
      return;
    }

    const currentIdx = queue.findIndex(
      (t) => t.videoId === currentTrack?.videoId || t.id === currentTrack?.id,
    );
    const prevIdx =
      currentIdx > 0
        ? currentIdx - 1
        : playbackMode.repeatMode === "all"
          ? queue.length - 1
          : -1;
    if (prevIdx < 0 || !queue[prevIdx]) {
      if (!currentTrack?.videoId) return;
      engineRef.current.seekTo(0);
      sendSeek(0);
      return;
    }
    const prevTrack = queue[prevIdx];
    player.playTrack(prevTrack, 0, true);
    sendPlay({
      id: prevTrack.id,
      source: prevTrack.source ?? "youtube",
      videoId: prevTrack.videoId,
      trackName: prevTrack.name,
      artistName: prevTrack.artists?.[0]?.name ?? "",
      image: prevTrack.image ?? "",
      currentTime: 0,
      duration_ms: prevTrack.duration_ms,
    });
  }, [
    canControlPlayback,
    joined,
    player.nowPlaying,
    queue,
    playbackMode.repeatMode,
    sendSeek,
    sendPlay,
  ]);

  useEffect(() => {
    player.mediaSessionCbsRef.current = {
      onNext: handleSkipForward,
      onPrev: handleSkipBack,
      onSeekTo: (time: number) => {
        engineRef.current.seekTo(time);
        sendSeek(time);
      },
      onSeekForward: () => {
        engineRef.current.seekTo(engineRef.current.currentTime + 10);
      },
      onSeekBackward: () => {
        engineRef.current.seekTo(engineRef.current.currentTime - 10);
      },
    };
  }, [handleSkipForward, handleSkipBack, sendSeek, engine, engineRef]);

  const handleToggleShuffle = useCallback(() => {
    if (!canControlPlayback) return;
    const newShuffle = !playbackMode.shuffle;
    sendPlaybackMode({ shuffle: newShuffle });
    if (newShuffle) {
      setQueue((prev) => {
        originalQueueRef.current = [...prev];
        const arr = [...prev];
        for (let i = arr.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1));
          [arr[i], arr[j]] = [arr[j], arr[i]];
        }
        return arr;
      });
    } else if (originalQueueRef.current.length > 0) {
      setQueue(originalQueueRef.current);
      originalQueueRef.current = [];
    }
  }, [canControlPlayback, playbackMode.shuffle, sendPlaybackMode, setQueue]);

  const handleCycleRepeat = useCallback(() => {
    if (!canControlPlayback) return;
    const nextRepeatMode: RepeatMode =
      playbackMode.repeatMode === "off"
        ? "all"
        : playbackMode.repeatMode === "all"
          ? "one"
          : "off";
    sendPlaybackMode({ repeatMode: nextRepeatMode });
  }, [canControlPlayback, playbackMode.repeatMode, sendPlaybackMode]);

  const handleSkipBackRef = useRef(handleSkipBack);
  useEffect(() => {
    handleSkipBackRef.current = handleSkipBack;
  }, [handleSkipBack]);
  const handleSkipForwardRef = useRef(handleSkipForward);
  useEffect(() => {
    handleSkipForwardRef.current = handleSkipForward;
  }, [handleSkipForward]);

  // ── Resume state: survive browser close / phone killing the tab ──
  // Save current song + position; on reopen offer one-tap resume.
  useEffect(() => {
    const save = () => {
      const t = player.nowPlaying;
      if (!t?.videoId) return;
      try {
        localStorage.setItem("blu3_resume", JSON.stringify({
          code, track: t, position: engineRef.current.currentTime,
          playing: player.playerState === "playing", ts: Date.now(),
        }));
      } catch {}
    };
    const id = window.setInterval(save, 5000);
    const onHide = () => { if (document.visibilityState === "hidden") save(); };
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("pagehide", save);
    return () => {
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("pagehide", save);
    };
  }, [code, player.nowPlaying, player.playerState]);

  useEffect(() => {
    if (!joined) return;
    try {
      const raw = localStorage.getItem("blu3_resume");
      if (!raw) return;
      const saved = JSON.parse(raw);
      if (saved.code !== code || !saved.track?.videoId) return;
      if (Date.now() - saved.ts > 12 * 3600e3) return;
      // Only offer if nothing is playing yet in this room session.
      const t = setTimeout(() => {
        if (!player.nowPlaying?.videoId) {
          setResumeSaved({ track: saved.track, position: saved.position || 0 });
        }
      }, 2500);
      return () => clearTimeout(t);
    } catch {}
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [joined, code]);

  useEffect(() => {
    if (!("mediaSession" in navigator)) return;
    try {
      navigator.mediaSession.setActionHandler("previoustrack", () =>
        handleSkipBackRef.current(),
      );
      navigator.mediaSession.setActionHandler("nexttrack", () =>
        handleSkipForwardRef.current(),
      );
      navigator.mediaSession.setActionHandler("seekbackward", () => {
        const newTime = Math.max(0, engineRef.current.currentTime - 10);
        engineRef.current.seekTo(newTime);
        if (canControlPlaybackRef.current) sendSeek(newTime);
      });
      navigator.mediaSession.setActionHandler("seekforward", () => {
        const newTime = Math.min(
          engineRef.current.duration,
          engineRef.current.currentTime + 10,
        );
        engineRef.current.seekTo(newTime);
        if (canControlPlaybackRef.current) sendSeek(newTime);
      });
      navigator.mediaSession.setActionHandler("play", () => {
        const p = playerRef_fix.current;
        if (p.playerState === "playing") return;
        if (!canControlPlaybackRef.current) return;
        p.play?.();
      });
      navigator.mediaSession.setActionHandler("pause", () => {
        const p = playerRef_fix.current;
        if (p.playerState !== "playing") return;
        if (!canControlPlaybackRef.current) return;
        p.pause?.();
      });
      navigator.mediaSession.setActionHandler("seekto", (details) => {
        if (details.seekTime != null) {
          engineRef.current.seekTo(details.seekTime);
          if (canControlPlaybackRef.current) sendSeek(details.seekTime);
        }
      });
      navigator.mediaSession.setActionHandler("stop", () => {
        const p = playerRef_fix.current;
        if (canControlPlaybackRef.current) p.pause?.();
      });
    } catch {}
  }, [sendSeek]);

  useEffect(() => {
    if (!("mediaSession" in navigator)) return;
    const interval = setInterval(() => {
      const dur =
        engineRef.current.duration ||
        (player.nowPlaying?.duration_ms
          ? player.nowPlaying.duration_ms / 1000
          : 0);
      if (dur <= 0) return;
      try {
        navigator.mediaSession.setPositionState({
          duration: dur,
          playbackRate: 1,
          position: Math.min(Math.max(0, engineRef.current.currentTime), dur),
        });
      } catch {}
    }, 500);
    return () => clearInterval(interval);
  }, [player.nowPlaying?.videoId, player.nowPlaying?.duration_ms]);

  useEffect(() => {
    return () => {
      syncHandledRef.current = false;
    };
  }, []);

  const isRejoinRef = useRef(false);

  useEffect(() => {
    if (authLoading || !user || !code) return;
    const lastRoom = localStorage.getItem("blu3_last_room");
    const isRejoin = lastRoom === code;
    isRejoinRef.current = isRejoin;
    if (room?.code === code) {
      setJoined(true);
      localStorage.setItem("blu3_last_room", code);
      return;
    }
    joinRoom(code).then((result) => {
      if (result?.room) {
        setJoined(true);
        localStorage.setItem("blu3_last_room", code);
      } else if (result?.error) {
        setJoinErrorMessage(result.error);
        setTimeout(() => router.replace("/browse"), 3000);
      } else {
        router.replace("/browse");
      }
    });
  }, [authLoading, user, code]);

  useEffect(() => {
    let syncTimer: ReturnType<typeof setTimeout> | null = null;
    const unsub = onVisibilityChange((visible) => {
      if (visible) {
        if (syncTimer) clearTimeout(syncTimer);
        syncTimer = setTimeout(() => requestSync(), 300);
      }
    });
    return () => {
      if (syncTimer) clearTimeout(syncTimer);
      unsub();
    };
  }, [requestSync]);

  useEffect(() => {
    if (!joined || !canControlPlayback || !player.nowPlaying?.videoId) return;
    const heartbeatId = window.setInterval(() => {
      if (player.playerState === "playing")
        sendProgress(engineRef.current.getCurrentTime());
    }, 1000);
    return () => window.clearInterval(heartbeatId);
  }, [
    canControlPlayback,
    joined,
    player.nowPlaying?.videoId,
    player.playerState,
    sendProgress,
  ]);

  useEffect(() => {
    if (
      !joined ||
      !connected ||
      canControlPlayback ||
      !playback?.videoId ||
      !playback.isPlaying ||
      player.playerState === "ended" ||
      player.playerState === "idle"
    )
      return;
    const syncId = window.setInterval(() => {
      requestSync();
    }, 5000);
    return () => window.clearInterval(syncId);
  }, [
    joined,
    connected,
    canControlPlayback,
    playback?.videoId,
    playback?.isPlaying,
    player.playerState,
    requestSync,
  ]);

  const openSearchOverlay = useCallback(() => {
    setChatOpen(false); setBrowseOpen(false);
    setSearchOpen(true);
  }, []);
  const closeSearchOverlay = useCallback(() => {
    suggestState.hideSuggestions();
    setSearchOpen(false);
  }, [suggestState.hideSuggestions]);
  const openChatOverlay = useCallback(() => {
    setSearchOpen(false);
    setChatOpen(true);
  }, []);
  const closeChatOverlay = useCallback(() => {
    setChatOpen(false);
  }, []);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        openSearchOverlay();
      }
      if (event.key === "Escape") {
        closeSearchOverlay();
        closeChatOverlay();
      }
      if (event.code === "Space" && event.target === document.body) {
        event.preventDefault();
        onPlayPauseAction?.();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [
    closeChatOverlay,
    closeSearchOverlay,
    openSearchOverlay,
    onPlayPauseAction,
  ]);

  const handleLeave = () => {
    leaveRoom();
    router.replace("/browse");
  };
  const handleSendChat = () => {
    if (!chatInput.trim()) return;
    sendChat(chatInput.trim());
    setChatInput("");
  };
  const handleSendGif = useCallback((gifUrl: string) => {
    sendChat(gifUrl);
  }, [sendChat]);
  const handleSearchInputChange = useCallback(
    (value: string) => {
      searchState.onSearchInput(value);
      suggestState.onSuggestInput(value);
    },
    [searchState.onSearchInput, suggestState.onSuggestInput],
  );
  const runSearchOverlay = useCallback(
    (query: string) => {
      openSearchOverlay();
      suggestState.hideSuggestions();
      const trimmed = query.trim();
      if (!trimmed) {
        searchState.setResults([]);
        return;
      }
      recordSignal("search", null, trimmed);
      searchState.doSearch(trimmed);
    },
    [
      openSearchOverlay,
      searchState.doSearch,
      searchState.setResults,
      suggestState.hideSuggestions,
    ],
  );
  const showQueuePanel = useCallback(() => {
    setSearchOpen(false);
    setChatOpen(false);
  }, []);
  const handleSearchTrackSelect = useCallback(
    (track: Track) => {
      handleAdminPlayTrack(track);
      closeSearchOverlay();
    },
    [closeSearchOverlay, handleAdminPlayTrack],
  );

  const handleResolveLink = useCallback(
    (url: string) => resolveLink(url),
    [],
  );

  const popularGenres = [
    "Pop hits",
    "Hip hop",
    "Lo-fi",
    "Rock classics",
    "Bollywood",
    "EDM",
  ];

  return (
    <>
      <div className="relative min-h-dvh safe-area-top safe-area-bottom">
        <div
          className={`absolute inset-0 z-50 transition-opacity duration-500 ${
            authLoading || !joined || !initialDataLoaded
              ? "opacity-100 pointer-events-auto"
              : "opacity-0 pointer-events-none"
          }`}
        >
          <RoomLoading />
        </div>
        <div
          className={`transition-opacity duration-500 ${
            authLoading || !joined || !initialDataLoaded
              ? "opacity-0 pointer-events-none"
              : "opacity-100 pointer-events-auto"
          }`}
        >
          <div className="w-full h-full bg-transparent relative">
            <div className="fixed inset-0 overflow-hidden pointer-events-none z-0">
              <RoomBackground
                isPlaying={player.playerState === "playing"}
                trackImage={footerTrack?.image}
              />
            </div>

            <div className={`relative z-10 gap-2 h-dvh items-center justify-center flex flex-col w-full overflow-hidden ${footerTrack ? "pb-[108px]" : "pb-[56px]"} sm:pb-[92px]`}>
              <div
                className="mx-auto flex sm:border border-white/10 h-full sm:h-[82%] flex-col pb-0  px-0 sm:rounded-3xl
              w-[55%] max-2xl:w-[62%] max-xl:w-[min(120vh,100%)] max-w-full max-lg:w-[92%] max-sm:w-full
              filter shadow-[0_0_40px_rgba(0,0,0,0.6)]
              sm:filter sm:shadow-[0_0_60px_rgba(0,0,0,0.5)] "
              >
                <div className="flex h-full mt-0  gap-0 sm:gap-2 pt-0  min-h-0">
                  <div ref={sheetWrapRef} style={{ "--sp": sheetP } as React.CSSProperties} {...sheetHandlers} data-sheet-full={sheetP > 0.99 ? "true" : "false"} className="relative w-full h-full flex flex-col sm:flex-row min-h-0 flex-1 gap-0 px-0 sm:gap-3 pb-0 touch-pan-y overscroll-none">
                    <aside
                      className="
                  w-full sm:w-[55%] sm:h-full min-h-0
                  rounded-[28px] max-sm:rounded-b-none border border-white/15
                  glass-strong

                  filter drop-shadow-[0_0_40px_rgba(0,0,0,1)]
                  sm:filter sm:drop-shadow-[0_0_60px_rgba(0,0,0,1)]

                  overflow-hidden
                  max-sm:pointer-events-auto
                  relative
                  before:absolute before:inset-0 before:rounded-[28px] before:pointer-events-none before:bg-linear-to-b before:from-white/8 before:to-transparent
                "
                      style={isMobile ? {
                        flexGrow: "calc(7 * (1 - var(--sp, 0)) + 0.001)" as any, flexShrink: 1, flexBasis: 0,
                        opacity: "calc(1 - var(--sp, 0))" as any,
                        transform: "translateY(calc(-24px * var(--sp, 0))) scale(calc(1 - 0.04 * var(--sp, 0)))",
                        pointerEvents: sheetP > 0.6 ? "none" : "auto",
                        willChange: sheetDragging ? "transform, opacity" : undefined,
                      } : undefined}
                    >
                      {footerTrack?.image && (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={footerTrack.image} alt="" aria-hidden className="pointer-events-none absolute inset-0 h-full w-full scale-125 object-cover opacity-45 blur-2xl sm:hidden" />
                      )}
                      <div className="pointer-events-none absolute inset-0 bg-gradient-to-b from-black/20 via-black/35 to-black/70 sm:hidden" />
                      <div className="relative h-full">
                      <SquarePlayer
                        track={footerTrack}
                        activeVideoId={
                          player.activeVideoId ?? playback?.videoId ?? null
                        }
                        playerState={footerPlayerState}
                        isLiked={isLiked}
                        onToggleLike={handleToggleLike}
                        progress={engine.progress}
                        currentTime={engine.currentTime}
                        duration={engine.duration}
                        volume={player.volume}
                        isMuted={player.isMuted}
                        onPlayPause={onPlayPauseAction}
                        onMute={toggleMuteWrapped}
                        onVolume={handleVolumeWrapped}
                        onSeek={
                          canControlPlayback ? handleSeekAction : undefined
                        }
                        onSkipBack={
                          canControlPlayback ? handleSkipBack : undefined
                        }
                        onSkipForward={
                          canControlPlayback ? handleSkipForward : undefined
                        }
                        forcePlayIcon={listenerMuted && !canControlPlayback}
                      />
                      </div>
                    </aside>

                    <aside
                      className="
                  min-w-0 w-full sm:w-[45%] min-h-0 sm:h-full sm:flex-1
                  rounded-[28px] max-sm:rounded-t-none max-sm:border-t-0 border border-white/12
                  glass-strong

                  filter drop-shadow-[0_0_40px_rgba(0,0,0,1)]
                  sm:filter sm:drop-shadow-[0_0_60px_rgba(0,0,0,0.6)]

                  overflow-hidden relative

                  before:absolute before:inset-0 before:rounded-[28px] before:pointer-events-none before:bg-gradient-to-b before:from-white/[0.05] before:to-transparent
                  flex flex-col
                "
                      style={isMobile ? {
                        flexGrow: "calc(3 + 7 * var(--sp, 0))" as any, flexShrink: 1, flexBasis: 0,
                      } : undefined}
                    >
                      <RightSidebar
                        members={members}
                        messages={messages}
                        queue={queue}
                        recentTracks={recentTracks}
                        canControlPlayback={canControlPlayback}
                        handleAdminPlayTrack={handleAdminPlayTrack}
                        removeFromQueue={removeFromQueue}
                        reorderQueue={reorderQueue}
                        addToQueue={addToQueue}
                        activeVideoId={
                          player.activeVideoId ?? playback?.videoId ?? null
                        }
                        roomTheme={roomTheme}
                        onThemeChange={setRoomTheme}
                        playerState={footerPlayerState}
                        shuffleEnabled={playbackMode.shuffle}
                        repeatMode={playbackMode.repeatMode}
                        onToggleShuffle={
                          canControlPlayback ? handleToggleShuffle : undefined
                        }
                        onCycleRepeat={
                          canControlPlayback ? handleCycleRepeat : undefined
                        }
                        onChatToggle={() => { setBrowseOpen(false); closeSearchOverlay(); setChatOpen(!chatOpen); }}
                        chatOpen={false}
                        chatInput={chatInput}
                        setChatInput={setChatInput}
                        handleSendChat={handleSendChat}
                        sendGif={handleSendGif}
                        nextTrack={nextTrack}
                        onSearchClick={openSearchOverlay}
                        clearQueue={clearQueue}
                        user={user}
                        onLogout={() => {
                          logout();
                          router.push("/");
                        }}
                        onLeave={handleLeave}
                        roomCode={code}
                        resolveLink={handleResolveLink}
                        upNext={upNext}
                        recommendations={recommendations}
                        onBrowse={() => { setChatOpen(false); setRoomsOpen(false); closeSearchOverlay(); setBrowseOpen(true); }}
                        currentTrack={footerTrack}
                        onReaction={(emoji) => sendChat(emoji)}
                        sheetExpanded={sheetP > 0.5}
                        onToggleSheet={(expand) => tweenSheetP(expand ? 1 : 0)}
                      />
                    </aside>
                  </div>
                </div>
              </div>
              {/*<RoomFooter />*/}
            </div>

            {queueToast && <QueueToast data={queueToast} />}
            {joinErrorMessage && <RoomErrorModal message={joinErrorMessage} />}

            {searchOpen && (
            <SearchOverlay
              isOpen={searchOpen}
              onClose={closeSearchOverlay}
              searchQuery={searchState.searchQuery}
              suggestions={suggestState.suggestions}
              showSuggestions={suggestState.showSuggestions}
              results={searchState.results}
              isSearching={searchState.isSearching}
              searchError={searchState.searchError ?? ""}
              recentTracks={
                recentTracks.map(asTrackFromRecent).filter(Boolean) as Track[]
              }
              activeTrackId={player.nowPlaying?.id ?? null}
              loadingTrackId={null}
              isPlaying={player.playerState === "playing"}
              onSearchInput={(val) => {
                searchState.onSearchInput(val);
                suggestState.onSuggestInput(val);
              }}
              onSearch={(q) => {
                suggestState.hideSuggestions();
                if (q.trim()) searchState.doSearch(q.trim());
                else searchState.setResults([]);
              }}
              onSuggestionSelect={(s) => {
                suggestState.hideSuggestions();
                searchState.onSearchInput(s);
                searchState.doSearch(s);
              }}
              onTrackSelect={handleSearchTrackSelect}
              onAddToQueue={(track) => {
                addToQueue(track);
              }}
              avatarUrl={user?.avatar ?? undefined}
              avatarLabel={user?.name || user?.email || "U"}
              popularGenres={popularGenres}
            />
            )}
            {browseOpen && (
            <BrowseOverlay
              isOpen={browseOpen}
              onClose={() => setBrowseOpen(false)}
              canControlPlayback={canControlPlayback}
              activeVideoId={player.activeVideoId ?? playback?.videoId ?? null}
              onPlayTrack={handleAdminPlayTrack}
              onAddToQueue={(t) => { recordSignal("add", t); addToQueue(t); }}
              recommendations={recommendations}
              sections={feedSections}
              feedLabel={feedInfo.label}
              showOnboarding={!hasTaste()}
              onPickArtist={(a) => { recordOnboard(a); recSeedRef.current = null; setFeedInfo((f) => ({ ...f, label: `For you · ${a}` })); }}
            />
            )}
            {roomsOpen && <RoomsOverlay onClose={() => setRoomsOpen(false)} currentCode={code} />}
            {chatOpen && (
              <div className="pointer-events-none fixed inset-0 z-[75] flex flex-col text-white">
                <div ref={chatTrapRef} role="dialog" aria-modal="true" aria-label="Room chat" tabIndex={-1} className="pointer-events-auto mx-auto flex h-full w-full max-w-3xl outline-none flex-col overflow-hidden bg-[#0b1116] pb-[calc(122px+env(safe-area-inset-bottom))] pt-[env(safe-area-inset-top)] shadow-2xl sm:mb-24 sm:mt-6 sm:h-[calc(100%-120px)] sm:rounded-[2rem] sm:pb-0">
                  <ChatPanel
                    messages={messages}
                    chatInput={chatInput}
                    setChatInput={setChatInput}
                    handleSendChat={handleSendChat}
                    onClose={() => setChatOpen(false)}
                    track={footerTrack}
                    isPlaying={player.playerState === "playing"}
                    canControlPlayback={canControlPlayback}
                    userProfile={user ? { name: user.name || user.email || "U", avatar: user.avatar ?? user.image ?? undefined } : null}
                    nextTrack={nextTrack}
                    sendGif={handleSendGif}
                    onReaction={(emoji) => sendChat(emoji)}
                    currentUserId={user?.id}
                    members={members}
                    typingUsers={typingUsers}
                    onTyping={sendTyping}
                    onReactMessage={sendChatReaction}
                    onReadMessage={sendChatRead}
                    sendVoiceNote={sendVoiceNote}
                    onSendChat={(text, replyTo) => sendChat(text, replyTo)}
                  />
                </div>
              </div>
            )}
            {resumeSaved && !player.nowPlaying?.videoId && (
              <div className="fixed inset-x-3 bottom-[132px] z-[84] mx-auto flex max-w-md items-center gap-3 rounded-2xl border border-white/15 bg-[#12121c]/95 p-3 text-white shadow-2xl backdrop-blur sm:bottom-28">
                {resumeSaved.track.image ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={resumeSaved.track.image} alt="" width={40} height={40} className="h-10 w-10 shrink-0 rounded-lg object-cover" />
                ) : null}
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[13px] font-bold leading-tight">{resumeSaved.track.name}</p>
                  <p className="text-[11px] text-white/65">
                    Resume from {Math.floor(resumeSaved.position / 60)}:{String(Math.floor(resumeSaved.position % 60)).padStart(2, "0")}?
                  </p>
                </div>
                <button type="button"
                  onClick={() => {
                    const { track, position } = resumeSaved;
                    setResumeSaved(null);
                    player.playTrack(track, position, true);
                    if (canControlPlayback) sendPlay({
                      id: track.id, source: track.source ?? "youtube", videoId: track.videoId,
                      trackName: track.name, artistName: track.artists?.[0]?.name ?? "",
                      image: track.image ?? "", currentTime: position, duration_ms: track.duration_ms,
                    });
                  }}
                  className="shrink-0 cursor-pointer rounded-full bg-[#1db954] px-3 py-1.5 text-xs font-bold text-black">
                  Resume
                </button>
                <button type="button" aria-label="Dismiss" onClick={() => setResumeSaved(null)}
                  className="shrink-0 cursor-pointer rounded-full px-1 text-white/60 hover:text-white">✕</button>
              </div>
            )}
            <BottomPlayer
              track={footerTrack}
              isPlaying={player.playerState === "playing"}
              progress={engine.progress}
              currentTime={engine.currentTime}
              duration={engine.duration || (footerTrack?.duration_ms ?? 0) / 1000}
              volume={player.volume}
              isMuted={player.isMuted}
              canControlPlayback={canControlPlayback}
              upNext={upNext}
              onPlayPause={onPlayPauseAction}
              onSkipBack={canControlPlayback ? handleSkipBack : undefined}
              onSkipForward={canControlPlayback ? handleSkipForward : undefined}
              onSeek={canControlPlayback ? handleSeekAction : undefined}
              onVolume={handleVolumeWrapped}
              onMute={toggleMuteWrapped}
              onBrowse={() => { setChatOpen(false); closeSearchOverlay(); setBrowseOpen(true); }}
              onSearch={() => { setChatOpen(false); setBrowseOpen(false); openSearchOverlay(); }}
              onChat={() => { setBrowseOpen(false); setRoomsOpen(false); closeSearchOverlay(); setChatOpen(true); }}
              onRooms={() => { setBrowseOpen(false); setChatOpen(false); closeSearchOverlay(); setRoomsOpen(true); }}
              activeTab={browseOpen ? "browse" : roomsOpen ? "rooms" : chatOpen ? "chat" : "home"}
              onHome={() => { setBrowseOpen(false); setChatOpen(false); setRoomsOpen(false); closeSearchOverlay(); }}
              onPlayTrack={handleAdminPlayTrack}
              shuffleEnabled={playbackMode.shuffle}
              repeatMode={playbackMode.repeatMode}
              onToggleShuffle={canControlPlayback ? handleToggleShuffle : undefined}
              onCycleRepeat={canControlPlayback ? handleCycleRepeat : undefined}
              isLiked={isLiked}
              onToggleLike={handleToggleLike}
              sleepMinutes={sleepMinutes}
              onSleepTimer={handleSleepTimer}
            />
          </div>
        </div>
      </div>
    </>
  );
}
