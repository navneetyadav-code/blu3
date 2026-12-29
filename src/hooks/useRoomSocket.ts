"use client";
import { useState, useEffect, useRef, useCallback } from "react";
import { RecentTrack, Track } from "@/utils/types";
import { fetchWsTicket, WS_URL } from "@/lib/api";

export interface ChatMessage {
  id: string;
  userId: string;
  name: string;
  avatar?: string;
  text: string;
  ts: number;
  kind?: "text" | "voice";
  audio?: string;
  durationSec?: number;
  replyTo?: { id: string; name: string; text: string };
  reactions?: Record<string, string>;
  readBy?: string[];
  status?: "sending" | "sent";
}

export interface Member {
  userId: string;
  name: string;
  avatar?: string;
}

export interface PlaybackState {
  videoId: string | null;
  source?: string;
  trackName: string;
  artistName: string;
  image: string;
  isPlaying: boolean;
  currentTime: number;
  updatedAt: number;
  anchorServerTime?: number;
  startedAt?: number;
  positionSec?: number;
}

export type RepeatMode = "off" | "all" | "one";

export interface PlaybackMode {
  shuffle: boolean;
  repeatMode: RepeatMode;
}

interface PlayMessage {
  videoId: string;
  source?: string;
  seekTo: number;
  serverTime: number;
  anchorServerTime: number;
  startedAt?: number;
  id?: string;
  trackName?: string;
  artistName?: string;
  image?: string;
  duration_ms?: number;
  recentTracks?: RecentTrack[];
}

interface SeekMessage {
  seekTo: number;
  serverTime: number;
  anchorServerTime: number;
}

type RoomSocketMessage =
  | { type: "clock_sync"; serverTime: number; clientTime?: number }
  | {
      type: "play";
      videoId: string;
      source?: string;
      seekTo: number;
      serverTime: number;
      anchorServerTime: number;
      startedAt?: number;
      id?: string;
      trackName?: string;
      artistName?: string;
      image?: string;
      duration_ms?: number;
      recentTracks?: RecentTrack[];
    }
  | { type: "pause"; serverTime: number; anchorServerTime: number; positionSec: number }
  | { type: "seek"; seekTo: number; serverTime: number; anchorServerTime: number }
  | {
      type: "room:joined";
      isHost: boolean;
      isHostActive?: boolean;
      members?: Member[];
      playback?: PlaybackState | null;
      playbackMode?: PlaybackMode;
      recentTracks?: RecentTrack[];
      queue?: Track[];
    }
  | { type: "host:active_changed"; isHostActive: boolean }
  | {
      type: "room:member_joined";
      members?: Member[];
      user?: { userId: string; name: string; avatar?: string };
    }
  | { type: "room:member_left"; members?: Member[]; userId?: string }
  | { type: "chat:message"; message: ChatMessage }
  | { type: "chat:typing"; userId: string; name: string; typing: boolean }
  | { type: "chat:reaction"; messageId: string; userId: string; emoji: string }
  | { type: "chat:read"; messageId: string; userId: string }
  | {
      type: "playback:sync";
      videoId: string | null;
      source?: string;
      trackName: string;
      artistName: string;
      image: string;
      isPlaying: boolean;
      currentTime: number;
      updatedAt: number;
      anchorServerTime?: number;
      startedAt?: number;
      playbackMode?: PlaybackMode;
      recentTracks?: RecentTrack[];
      queue?: Track[];
    }
  | { type: "room:playback_mode"; playbackMode: PlaybackMode }
  | { type: "room:queue_update"; queue?: Track[]; recentTracks?: RecentTrack[] }
  | { type: "track:preresolved"; videoId: string; audioUrl: string }
  | { type: "error"; code?: string; message?: string };

interface UseRoomSocketProps {
  roomCode: string | null;
  onPlay?: (state: PlayMessage) => void;
  onPause?: (state: { serverTime: number; positionSec: number }) => void;
  onSeek?: (state: SeekMessage) => void;
  onPlaybackSync?: (state: PlaybackState, getSyncedTime: () => number) => void;
  onMemberJoined?: (user: { name: string; avatar?: string }) => void;
  onPreResolved?: (videoId: string, audioUrl: string) => void;
  chatOpen?: boolean;
}

export function useRoomSocket({
  roomCode,
  onPlay,
  onPause,
  onSeek,
  onPlaybackSync,
  onMemberJoined,
  onPreResolved,
  chatOpen,
}: UseRoomSocketProps) {
  const wsRef = useRef<WebSocket | null>(null);
  const clockOffsetRef = useRef(0);
  const clockSamplesRef = useRef<Array<{ rtt: number; offset: number; at: number }>>([]);
  const hasClockSampleRef = useRef(false);
  const clockBurstTimersRef = useRef<Array<ReturnType<typeof setTimeout>>>([]);
  const [connected, setConnected] = useState(false);
  const [initialDataLoaded, setInitialDataLoaded] = useState(false);
  const [clockOffsetMs, setClockOffsetMs] = useState(0);
  const [isHost, setIsHost] = useState(false);
  const [isHostActive, setIsHostActive] = useState(true);
  const [members, setMembers] = useState<Member[]>([]);
  const [playback, setPlayback] = useState<PlaybackState | null>(null);
  const [playbackMode, setPlaybackModeState] = useState<PlaybackMode>({
    shuffle: false,
    repeatMode: "off",
  });
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [typingUsers, setTypingUsers] = useState<Record<string, string>>({});
  const [recentTracks, setRecentTracks] = useState<RecentTrack[]>([]);
  const [queue, setQueue] = useState<Track[]>([]);
  const [unreadChatCount, setUnreadChatCount] = useState(0);

  const onPlayRef = useRef(onPlay);
  const onPauseRef = useRef(onPause);
  const onSeekRef = useRef(onSeek);
  const onPlaybackSyncRef = useRef(onPlaybackSync);
  const onMemberJoinedRef = useRef(onMemberJoined);
  const onPreResolvedRef = useRef(onPreResolved);
  const chatOpenRef = useRef(chatOpen);

  const getSyncedTime = useCallback(
    () => Date.now() + clockOffsetRef.current,
    [],
  );

  const getSyncedPosition = useCallback(
    (positionSec: number, anchorServerTime: number, isPlaying: boolean): number => {
      if (!isPlaying) return positionSec;
      const serverNow = Date.now() + clockOffsetRef.current;
      const elapsed = (serverNow - anchorServerTime) / 1000;
      return Math.max(0, positionSec + elapsed);
    },
    [],
  );

  useEffect(() => {
    onPlayRef.current = onPlay;
    onPauseRef.current = onPause;
    onSeekRef.current = onSeek;
    onPlaybackSyncRef.current = onPlaybackSync;
    onMemberJoinedRef.current = onMemberJoined;
    onPreResolvedRef.current = onPreResolved;
  }, [onPause, onPlay, onSeek, onPlaybackSync, onMemberJoined, onPreResolved]);

  useEffect(() => {
    chatOpenRef.current = chatOpen;
  }, [chatOpen]);

  const pendingMessagesRef = useRef<string[]>([]);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reconnectAttemptRef = useRef(0);
  const disposedRef = useRef(false);
  const connectRef = useRef<() => void>(() => {});
  const roomCodeRef = useRef(roomCode);
  roomCodeRef.current = roomCode;

  const safeSend = useCallback((data: string) => {
    const ws = wsRef.current;
    if (ws?.readyState === WebSocket.OPEN) {
      ws.send(data);
    } else {
      pendingMessagesRef.current.push(data);
    }
  }, []);

  const sendClockSyncBurst = useCallback((count: number) => {
    for (let i = 0; i < count; i++) {
      const timer = setTimeout(() => {
        const ws = wsRef.current;
        if (ws?.readyState === WebSocket.OPEN) {
          ws.send(
            JSON.stringify({
              type: "clock_sync_request",
              clientTime: Date.now(),
            }),
          );
        }
      }, i * 300);
      clockBurstTimersRef.current.push(timer);
    }
  }, []);

  const scheduleReconnect = useCallback(() => {
    if (disposedRef.current) return;
    const attempt = reconnectAttemptRef.current;
    const delay = Math.min(1000 * Math.pow(2, attempt), 30000);
    reconnectAttemptRef.current = attempt + 1;
    reconnectTimerRef.current = setTimeout(() => connectRef.current(), delay);
  }, []);

  const handleMessage = useCallback((event: MessageEvent) => {
    let msg: RoomSocketMessage;
    try {
      msg = JSON.parse(event.data);
    } catch {
      return;
    }

    switch (msg.type) {
      case "clock_sync": {
        const now = Date.now();
        if (typeof msg.clientTime === "number") {
          const rtt = now - msg.clientTime;
          if (rtt < 0 || rtt > 2000) break;
          const offset = msg.serverTime + rtt / 2 - now;
          const samples = clockSamplesRef.current.filter(
            (s) => now - s.at < 60000,
          );
          samples.push({ rtt, offset, at: now });
          clockSamplesRef.current = samples.slice(-12);
          const best = clockSamplesRef.current.reduce((a, b) =>
            b.rtt < a.rtt ? b : a,
          );
          hasClockSampleRef.current = true;
          clockOffsetRef.current = best.offset;
          setClockOffsetMs(best.offset);
        } else if (!hasClockSampleRef.current) {
          const offset = msg.serverTime - now;
          clockOffsetRef.current = offset;
          setClockOffsetMs(offset);
        }
        break;
      }
      case "room:joined":
        setIsHost(msg.isHost);
        setIsHostActive(msg.isHostActive ?? true);
        setMembers(msg.members ?? []);
        if (msg.playback) {
          const pb = msg.playback;
          setPlayback({ ...pb, anchorServerTime: pb.anchorServerTime ?? pb.updatedAt, positionSec: pb.currentTime });
        } else {
          setPlayback(null);
        }
        if (msg.playbackMode) setPlaybackModeState(msg.playbackMode);
        if (msg.recentTracks) setRecentTracks(msg.recentTracks);
        if (msg.queue) setQueue(msg.queue);
        setInitialDataLoaded(true);
        if (msg.playback?.videoId) {
          window.setTimeout(() => {
            safeSend(JSON.stringify({ type: "playback:sync_request" }));
          }, 0);
        }
        break;
      case "host:active_changed":
        setIsHostActive(msg.isHostActive);
        break;
      case "room:member_joined":
        setMembers(msg.members ?? []);
        if (msg.user) onMemberJoinedRef.current?.(msg.user);
        break;
      case "room:member_left":
        setMembers(msg.members ?? []);
        break;
      case "chat:message":
        setMessages((prev) => [...prev.slice(-199), { ...msg.message, status: "sent" as const }]);
        if (!chatOpenRef.current) setUnreadChatCount((c) => c + 1);
        break;
      case "chat:typing":
        setTypingUsers((prev) => {
          const next = { ...prev };
          if (msg.typing) next[msg.userId] = msg.name; else delete next[msg.userId];
          return next;
        });
        break;
      case "chat:reaction":
        setMessages((prev) => prev.map((m) => m.id === msg.messageId
          ? { ...m, reactions: { ...(m.reactions ?? {}), [msg.userId]: msg.emoji } } : m));
        break;
      case "chat:read":
        setMessages((prev) => prev.map((m) => m.id === msg.messageId
          ? { ...m, readBy: Array.from(new Set([...(m.readBy ?? []), msg.userId])) } : m));
        break;
      case "play":
        setPlayback({
          videoId: msg.videoId ?? null,
          source: msg.source ?? "youtube",
          trackName: msg.trackName ?? "",
          artistName: msg.artistName ?? "",
          image: msg.image ?? "",
          isPlaying: true,
          currentTime: msg.seekTo ?? 0,
          updatedAt: msg.serverTime,
          anchorServerTime: msg.anchorServerTime,
          startedAt: msg.startedAt,
          positionSec: msg.seekTo ?? 0,
        });
        if (msg.recentTracks) setRecentTracks(msg.recentTracks);
        onPlayRef.current?.(msg);
        break;
      case "pause":
        setPlayback((prev) =>
          prev
            ? { ...prev, isPlaying: false, updatedAt: msg.serverTime, anchorServerTime: msg.anchorServerTime, positionSec: msg.positionSec, currentTime: msg.positionSec }
            : prev,
        );
        onPauseRef.current?.(msg);
        break;
      case "seek":
        setPlayback((prev) =>
          prev
            ? {
                ...prev,
                currentTime: msg.seekTo ?? prev.currentTime,
                updatedAt: msg.serverTime,
                anchorServerTime: msg.anchorServerTime,
                positionSec: msg.seekTo ?? prev.positionSec,
              }
            : prev,
        );
        onSeekRef.current?.(msg);
        break;
      case "playback:sync":
        setPlayback({
          videoId: msg.videoId ?? null,
          source: msg.source ?? "youtube",
          trackName: msg.trackName ?? "",
          artistName: msg.artistName ?? "",
          image: msg.image ?? "",
          isPlaying: Boolean(msg.isPlaying),
          currentTime: msg.currentTime ?? 0,
          updatedAt: msg.updatedAt ?? Date.now(),
          anchorServerTime: msg.anchorServerTime ?? msg.updatedAt ?? Date.now(),
          startedAt: msg.startedAt,
          positionSec: msg.currentTime ?? 0,
        });
        if (msg.playbackMode) setPlaybackModeState(msg.playbackMode);
        if (msg.recentTracks) setRecentTracks(msg.recentTracks);
        if (msg.queue) setQueue(msg.queue);
        onPlaybackSyncRef.current?.(msg, getSyncedTime);
        break;
      case "room:playback_mode":
        setPlaybackModeState(msg.playbackMode);
        break;
      case "room:queue_update":
        if (msg.queue) setQueue(msg.queue);
        if (msg.recentTracks) setRecentTracks(msg.recentTracks);
        break;
      case "track:preresolved":
        onPreResolvedRef.current?.(msg.videoId, msg.audioUrl);
        break;
    }
  }, [getSyncedTime, safeSend]);

  const connectWs = useCallback(() => {
    const code = roomCodeRef.current;
    if (!code || disposedRef.current) return;

    void (async () => {
      const ticket = await fetchWsTicket(code);
      if (disposedRef.current || roomCodeRef.current !== code) return;

      if (!ticket) {
        scheduleReconnect();
        return;
      }

      const wsUrl = `${WS_URL}/ws?ticket=${encodeURIComponent(ticket)}&room=${encodeURIComponent(code)}`;
      const ws = new WebSocket(wsUrl);
      wsRef.current = ws;

      ws.onopen = () => {
        setConnected(true);
        reconnectAttemptRef.current = 0;
        const pending = pendingMessagesRef.current;
        pendingMessagesRef.current = [];
        for (const msg of pending) {
          ws.send(msg);
        }
        sendClockSyncBurst(5);
      };
      ws.onclose = () => {
        if (wsRef.current === ws) wsRef.current = null;
        if (disposedRef.current || roomCodeRef.current !== code) return;
        setConnected(false);
        scheduleReconnect();
      };
      ws.onerror = () => {};
      ws.onmessage = handleMessage;
    })();
  }, [handleMessage, scheduleReconnect, sendClockSyncBurst]);

  connectRef.current = connectWs;

  useEffect(() => {
    disposedRef.current = false;
    clockSamplesRef.current = [];
    hasClockSampleRef.current = false;
    connectWs();
    return () => {
      disposedRef.current = true;
      clockBurstTimersRef.current.forEach(clearTimeout);
      clockBurstTimersRef.current = [];
      if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
      wsRef.current?.close();
      wsRef.current = null;
    };
  }, [connectWs, roomCode]);

  useEffect(() => {
    if (!roomCode) return;
    const interval = setInterval(() => {
      sendClockSyncBurst(3);
    }, 30000);
    return () => clearInterval(interval);
  }, [roomCode, sendClockSyncBurst]);

  const sendChat = useCallback(
    (text: string, replyTo?: ChatMessage["replyTo"]) => {
      if (!text.trim()) return;
      safeSend(JSON.stringify({ type: "chat:send", text, ...(replyTo ? { replyTo } : {}) }));
    },
    [safeSend],
  );
  const sendTyping = useCallback((typing: boolean) => {
    safeSend(JSON.stringify({ type: "chat:typing", typing }));
  }, [safeSend]);
  const sendChatReaction = useCallback((messageId: string, emoji: string) => {
    safeSend(JSON.stringify({ type: "chat:react", messageId, emoji }));
  }, [safeSend]);
  const sendChatRead = useCallback((messageId: string) => {
    safeSend(JSON.stringify({ type: "chat:read", messageId }));
  }, [safeSend]);
  const sendVoiceNote = useCallback((audio: string, durationSec: number) => {
    safeSend(JSON.stringify({ type: "chat:voice", audio, durationSec }));
  }, [safeSend]);

  const sendPlay = useCallback(
    (track: {
      id?: string;
      source?: string;
      videoId: string;
      trackName: string;
      artistName: string;
      image: string;
      currentTime?: number;
      duration_ms?: number;
    }) => {
      const msg = JSON.stringify({ type: "playback:play", ...track });
      safeSend(msg);
    },
    [safeSend],
  );

  const sendPause = useCallback(
    (currentTime: number) => {
      safeSend(JSON.stringify({ type: "playback:pause", currentTime }));
    },
    [safeSend],
  );

  const sendSeek = useCallback(
    (currentTime: number) => {
      safeSend(JSON.stringify({ type: "playback:seek", currentTime }));
    },
    [safeSend],
  );

  const requestSync = useCallback(() => {
    safeSend(JSON.stringify({ type: "playback:sync_request" }));
  }, [safeSend]);

  const sendPlaybackMode = useCallback(
    (mode: Partial<PlaybackMode>) => {
      safeSend(JSON.stringify({ type: "playback:mode", ...mode }));
    },
    [safeSend],
  );

  const sendProgress = useCallback(
    (currentTime: number) => {
      safeSend(JSON.stringify({ type: "progress", currentTime }));
    },
    [safeSend],
  );

  const sendTrackEnded = useCallback(
    (videoId: string, startedAt?: number) => {
      safeSend(JSON.stringify({
        type: "playback:ended",
        videoId,
        ...(typeof startedAt === "number" ? { startedAt } : {}),
      }));
    },
    [safeSend],
  );

  const addToQueue = useCallback(
    (track: Track) => {
      safeSend(JSON.stringify({ type: "queue:add", track }));
    },
    [safeSend],
  );

  const removeFromQueue = useCallback(
    (trackId: string) => {
      safeSend(JSON.stringify({ type: "queue:remove", trackId }));
    },
    [safeSend],
  );

  const cycleQueueCurrent = useCallback(
    (trackId: string) => {
      safeSend(JSON.stringify({ type: "queue:cycle_current", trackId }));
    },
    [safeSend],
  );

  const reorderQueue = useCallback(
    (trackIds: string[]) => {
      setQueue((prev) => {
        const byId = new Map(prev.map((t) => [t.id, t]));
        const listed = trackIds.map((id) => byId.get(id)).filter(Boolean) as Track[];
        const listedIds = new Set(listed.map((t) => t.id));
        let i = 0;
        return prev.map((t) => (listedIds.has(t.id) ? listed[i++] : t));
      });
      safeSend(JSON.stringify({ type: "queue:reorder", trackIds }));
    },
    [safeSend],
  );

  const clearQueue = useCallback(() => {
    safeSend(JSON.stringify({ type: "queue:clear" }));
  }, [safeSend]);

  return {
    connected,
    initialDataLoaded,
    clockOffsetMs,
    isHost,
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
    requestSync,
    sendPlaybackMode,
    sendProgress,
    sendTrackEnded,
    getSyncedTime,
    getSyncedPosition,
    addToQueue,
    removeFromQueue,
    reorderQueue,
    cycleQueueCurrent,
    clearQueue,
    unreadChatCount,
    resetUnreadChat: useCallback(() => setUnreadChatCount(0), []),
  };
}
