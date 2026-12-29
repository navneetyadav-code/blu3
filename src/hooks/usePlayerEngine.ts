"use client";
import { useEffect, useRef, useState, useCallback } from "react";
import { Track } from "@/utils/types";
import { resolveTrackSource } from "@/utils/ytdl";

interface PlayerEngineConfig {
  nowPlaying: Track | null;
  isPlaying: boolean;
  volume: number;
  isMuted: boolean;
  pendingStartTimeRef: React.MutableRefObject<number>;
  onPlay: () => void;
  onPause: () => void;
  onTrackEnd: () => void;
}

export interface PlayerEngineResult {
  mode: "idle" | "resolving" | "audio" | "youtube";
  currentTime: number;
  duration: number;
  progress: number;
  audioRef: React.RefObject<HTMLAudioElement | null>;
  seekTo: (time: number) => void;
  getCurrentTime: () => number;
  setPlaybackRate: (rate: number) => void;
  cacheResolvedUrl: (videoId: string, url: string) => void;
  preloadAudioData: (url: string) => void;
  prefetchNextTrack: (track: Track) => void;
}

declare global {
  interface Window {
    YT: any;
    onYouTubeIframeAPIReady?: () => void;
  }
}

let playerCounter = 0;
const STALE_THRESHOLD_MS = 30 * 60 * 1000;
const YT_POLL_MS = 250;
const AUDIO_POLL_MS = 3000;
// ── Adaptive audio quality (JioSaavn CDN bitrate variants) ──
type AudioQuality = 128 | 160 | 320;
export function autoQualityEnabled(): boolean {
  try { return localStorage.getItem("blu3-auto-quality") !== "off"; } catch { return true; }
}
function pickQuality(): AudioQuality {
  if (!autoQualityEnabled()) return 320;
  try {
    const c = (navigator as any).connection;
    if (!c) return 320;
    if (c.saveData) return 128;
    const down = c.downlink ?? 10;
    const type = c.effectiveType ?? "4g";
    if (type === "slow-2g" || type === "2g" || down < 0.7) return 128;
    if (type === "3g" || down < 2.5) return 160;
    return 320;
  } catch { return 320; }
}
function withQuality(url: string, q: AudioQuality): string {
  // Saavn CDN URLs carry _320/_160/_128/_96 before extension/query
  return url.replace(/_(320|160|128|96)(?=[._?])/, `_${q}`);
}
function qualityOf(url: string): AudioQuality | null {
  const m = url.match(/_(320|160|128|96)(?=[._?])/);
  return m ? (Number(m[1]) === 96 ? 128 : Number(m[1])) as AudioQuality : null;
}


export function usePlayerEngine(config: PlayerEngineConfig): PlayerEngineResult {
  const configRef = useRef(config);
  configRef.current = config;

  const [mode, setMode] = useState<"idle" | "resolving" | "audio" | "youtube">("idle");
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [progress, setProgress] = useState(0);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audio2Ref = useRef<HTMLAudioElement | null>(null);
  const activeAudioRef = useRef<"a" | "b">("a");
  const playerRef = useRef<any>(null);
  const apiReadyRef = useRef(false);
  const containerIdRef = useRef(`yt-player-${++playerCounter}`);

  const lastVideoIdRef = useRef<string | null>(null);
  const lastModeRef = useRef<"idle" | "resolving" | "audio" | "youtube">("idle");
  const progressIntRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const abortCountRef = useRef(0);
  const resolveAbortRef = useRef<AbortController | null>(null);
  const prefetchAbortRef = useRef<AbortController | null>(null);
  const stopCountRef = useRef(0);
  const endedSentRef = useRef(false);
  const youtubeErrorRef = useRef(false);
  const suppressCallbacksRef = useRef(false);
  const trackStartWallRef = useRef(0);
  const trackDurationMsRef = useRef(0);
  const currentTimeRef = useRef(0);
  const playbackRateRef = useRef(1);
  const qualityRef = useRef<AudioQuality>(320);
  const lowBufferPollsRef = useRef(0);
  const lastQualitySwitchRef = useRef(0);
  const pauseStartRef = useRef(0);
  const totalPausedRef = useRef(0);
  const bgResumeAttemptsRef = useRef(0);
  const bgResumeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const resolvedUrlsRef = useRef(new Map<string, string>());
  const resolvedTimestampsRef = useRef(new Map<string, number>());
  const resolvedYoutubeRef = useRef(new Set<string>());

  function getActiveAudio(): HTMLAudioElement | null {
    return activeAudioRef.current === "a" ? audioRef.current : audio2Ref.current;
  }

  function getInactiveAudio(): HTMLAudioElement | null {
    return activeAudioRef.current === "a" ? audio2Ref.current : audioRef.current;
  }

  // ── Audio elements lifecycle ──
  useEffect(() => {
    const makeAudio = () => {
      const el = new Audio();
      el.preload = "auto";
      el.crossOrigin = "use-credentials";
      // Not display:none — some mobile browsers deprioritise/pause hidden
      // media in background. 1px transparent keeps it "rendered".
      el.style.cssText = "position:fixed;bottom:0;left:0;width:1px;height:1px;opacity:0;pointer-events:none";
      el.setAttribute("playsinline", "");
      document.body.appendChild(el);

      const guard = (fn: () => void) => () => {
        const expected = el === audioRef.current ? "a" : "b";
        if (activeAudioRef.current !== expected) return;
        if (suppressCallbacksRef.current) return;
        if (lastModeRef.current !== "audio") return;
        fn();
      };

      el.onplay = guard(() => {
        bgResumeAttemptsRef.current = 0;
        try { if ("mediaSession" in navigator) navigator.mediaSession.playbackState = "playing"; } catch {}
        configRef.current.onPlay();
      });
      el.onpause = guard(() => {
        // Watchdog: browser paused us in background while user intends
        // playing -> auto-resume instead of reporting a pause.
        if (configRef.current.isPlaying && !el.ended && el.src && bgResumeAttemptsRef.current < 12) {
          bgResumeAttemptsRef.current++;
          if (bgResumeTimerRef.current) clearTimeout(bgResumeTimerRef.current);
          bgResumeTimerRef.current = setTimeout(() => {
            if (configRef.current.isPlaying && el.paused && !el.ended) {
              el.play().catch(() => {});
            }
          }, 350);
          return;
        }
        try { if ("mediaSession" in navigator) navigator.mediaSession.playbackState = "paused"; } catch {}
        configRef.current.onPause();
      });
      el.onended = guard(() => {
        if (!endedSentRef.current && !youtubeErrorRef.current) {
          endedSentRef.current = true;
          configRef.current.onTrackEnd();
        }
      });
      el.onerror = guard(() => {
        el.pause();
        if (!endedSentRef.current && !youtubeErrorRef.current) {
          endedSentRef.current = true;
          configRef.current.onTrackEnd();
        }
      });

      return el;
    };

    const elA = makeAudio();
    const elB = makeAudio();

    audioRef.current = elA;
    audio2Ref.current = elB;
    activeAudioRef.current = "a";

    let lastUiA = 0;
    const onTimeUpdateA = () => {
      if (activeAudioRef.current !== "a") return;
      if (lastModeRef.current !== "audio") return;
      try {
        const cur = elA.currentTime;
        currentTimeRef.current = cur;
        const now = performance.now();
        if (now - lastUiA < 250) return; // UI state max 4x/s, not per event
        lastUiA = now;
        const dur = elA.duration || 0;
        setCurrentTime(cur);
        setDuration((prev) => (Math.abs(prev - dur) > 0.5 ? dur : prev));
        if (dur > 0) setProgress((cur / dur) * 100);
      } catch {}
    };
    elA.addEventListener("timeupdate", onTimeUpdateA);

    let lastUiB = 0;
    const onTimeUpdateB = () => {
      if (activeAudioRef.current !== "b") return;
      if (lastModeRef.current !== "audio") return;
      try {
        const cur = elB.currentTime;
        currentTimeRef.current = cur;
        const now = performance.now();
        if (now - lastUiB < 250) return;
        lastUiB = now;
        const dur = elB.duration || 0;
        setCurrentTime(cur);
        setDuration((prev) => (Math.abs(prev - dur) > 0.5 ? dur : prev));
        if (dur > 0) setProgress((cur / dur) * 100);
      } catch {}
    };
    elB.addEventListener("timeupdate", onTimeUpdateB);

    return () => {
      elA.removeEventListener("timeupdate", onTimeUpdateA);
      elA.onplay = null;
      elA.onpause = null;
      elA.onended = null;
      elA.onerror = null;
      elA.pause();
      elA.src = "";
      document.body.removeChild(elA);

      elB.removeEventListener("timeupdate", onTimeUpdateB);
      elB.onplay = null;
      elB.onpause = null;
      elB.onended = null;
      elB.onerror = null;
      elB.pause();
      elB.src = "";
      document.body.removeChild(elB);

      audioRef.current = null;
      audio2Ref.current = null;
    };
  }, []);

  // ── YouTube IFrame API script ──
  useEffect(() => {
    if (window.YT?.Player) { apiReadyRef.current = true; return; }
    const tag = document.createElement("script");
    tag.src = "https://www.youtube.com/iframe_api";
    document.head.appendChild(tag);
    window.onYouTubeIframeAPIReady = () => { apiReadyRef.current = true; };
  }, []);

  // ── YouTube IFrame container div ──
  useEffect(() => {
    const div = document.createElement("div");
    div.id = containerIdRef.current;
    div.style.cssText = "position:fixed;top:-9999px;left:-9999px;width:1px;height:1px;opacity:0;pointer-events:none";
    document.body.appendChild(div);
    return () => { div.remove(); };
  }, []);

  // ── Safe audio play (handles AbortError / NotAllowedError) ──
  const safePlay = useCallback((audio: HTMLAudioElement) => {
    if (!audio.src || audio.src === "") { return Promise.resolve(); }

    if (audio.readyState < 1) {
      return new Promise<void>((resolve) => {
        const onCanPlay = () => {
          audio.removeEventListener("canplay", onCanPlay);
          audio.volume = configRef.current.isMuted ? 0 : configRef.current.volume / 100;
          audio.play().catch((err: DOMException) => {
            if (err.name === "AbortError") {
              abortCountRef.current++;
            } else {
            }
          }).then(() => resolve());
        };
        const onError = () => {
          audio.removeEventListener("canplay", onCanPlay);
          audio.removeEventListener("error", onError);
          resolve();
        };
        audio.addEventListener("canplay", onCanPlay, { once: true });
        audio.addEventListener("error", onError, { once: true });
      });
    }

    audio.volume = configRef.current.isMuted ? 0 : configRef.current.volume / 100;
    return audio.play().catch((err: DOMException) => {
      if (err.name === "AbortError") {
        abortCountRef.current++;
        if (abortCountRef.current > 5) {
          return;
        }
      } else if (err.name === "NotAllowedError") {
        return;
      } else {
        abortCountRef.current = 0;
      }
    });
  }, []);

  // ── Cleanup current audio (keep element alive for overlap) ──
  const cleanupCurrentAudio = useCallback(() => {
    if (progressIntRef.current) { clearInterval(progressIntRef.current); progressIntRef.current = null; }
    if (playerRef.current) { try { playerRef.current.destroy(); } catch {} playerRef.current = null; }
    lastModeRef.current = "idle";
  }, []);

  // ── Stop both engines (full teardown) ──
  const stopBothRef = useRef<() => void>(() => {});
  stopBothRef.current = () => {
    resolveAbortRef.current?.abort();
    resolveAbortRef.current = new AbortController();
    suppressCallbacksRef.current = true;
    cleanupCurrentAudio();
    const a1 = audioRef.current;
    if (a1) { a1.pause(); a1.src = ""; a1.load(); }
    const a2 = audio2Ref.current;
    if (a2) { a2.pause(); a2.src = ""; a2.load(); }
  };

  // ── YT progress polling ──
  const startYTProgress = useCallback(() => {
    if (progressIntRef.current) clearInterval(progressIntRef.current);
    progressIntRef.current = setInterval(() => {
      if (lastModeRef.current !== "youtube" || !playerRef.current) return;
      const cur = playerRef.current.getCurrentTime?.() ?? 0;
      const dur = playerRef.current.getDuration?.() ?? 0;
      setCurrentTime(cur);
      currentTimeRef.current = cur;
      setDuration(dur);
      setProgress(dur > 0 ? (cur / dur) * 100 : 0);
      if (dur > 0 && configRef.current.isPlaying) {
        const state = playerRef.current.getPlayerState?.();
        if (state !== undefined
            && state !== window.YT.PlayerState.PLAYING
            && state !== window.YT.PlayerState.ENDED) {
          playerRef.current.playVideo?.();
        }
      }
      if (dur > 0 && cur >= dur - 1 && !endedSentRef.current && !youtubeErrorRef.current) {
        endedSentRef.current = true;
        configRef.current.onTrackEnd();
        return;
      }
      if (!configRef.current.isPlaying) return;
      const currentPause = pauseStartRef.current > 0 ? Date.now() - pauseStartRef.current : 0;
      const wallElapsed = Date.now() - trackStartWallRef.current - totalPausedRef.current - currentPause;
      const wallDur = trackDurationMsRef.current;
      if (wallDur > 0 && wallElapsed >= wallDur - 1000 && !endedSentRef.current && !youtubeErrorRef.current) {
        endedSentRef.current = true;
        configRef.current.onTrackEnd();
      }
    }, YT_POLL_MS);
  }, []);

  // ── Start audio playback (dual-element overlap, instant swap if preloaded) ──
  const startAudio = useCallback((url: string, startTime: number) => {
    cleanupCurrentAudio();

    suppressCallbacksRef.current = false;
    endedSentRef.current = false;
    setMode("audio");
    lastModeRef.current = "audio";

    const base = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";
    qualityRef.current = pickQuality(); lowBufferPollsRef.current = 0;
    const streamingUrl = withQuality(url.startsWith("http") ? url : `${base}${url}`, qualityRef.current);

    // Check if inactive element already has this URL buffered (Layer 2: preload)
    const inactive = getInactiveAudio();
    const localStopCount = stopCountRef.current;
    if (inactive && inactive.src === streamingUrl && (inactive.readyState ?? 0) >= 3 && localStopCount === stopCountRef.current) {
      const old = getActiveAudio();
      if (old) { old.pause(); old.src = ""; old.load(); }
      activeAudioRef.current = activeAudioRef.current === "a" ? "b" : "a";
      const target = getActiveAudio();
      if (target) {
        target.playbackRate = playbackRateRef.current;
        target.volume = configRef.current.isMuted ? 0 : configRef.current.volume / 100;
        if (startTime > 0 && Math.abs(target.currentTime - startTime) > 0.5) target.currentTime = startTime;
        if (configRef.current.isPlaying) {
          safePlay(target)?.then(() => startAudioProgress(lastVideoIdRef.current ?? ""));
        } else {
          startAudioProgress(lastVideoIdRef.current ?? "");
        }
      }
      return;
    }

    // Swap immediately so old element's onended is ignored by A/B guard
    activeAudioRef.current = activeAudioRef.current === "a" ? "b" : "a";

    const target = getActiveAudio();
    if (!target) { return; }
    target.src = streamingUrl;
    target.playbackRate = playbackRateRef.current;
    target.volume = configRef.current.isMuted ? 0 : configRef.current.volume / 100;

    const onLoaded = () => {
      target.removeEventListener("loadedmetadata", onLoaded);
      if (startTime > 0 && Math.abs(target.currentTime - startTime) > 0.5) {
        target.currentTime = startTime;
      }
      const old = getInactiveAudio();
      if (old && old !== target) {
        old.pause();
      }
    };
    target.addEventListener("loadedmetadata", onLoaded);

    if (configRef.current.isPlaying) {
      safePlay(target)?.then(() => startAudioProgress(lastVideoIdRef.current ?? ""));
    } else {
      startAudioProgress(lastVideoIdRef.current ?? "");
    }
    abortCountRef.current = 0;
  }, [safePlay]);

  // ── Audio progress polling ──
  const startAudioProgress = useCallback((expectedVideoId: string) => {
    if (progressIntRef.current) clearInterval(progressIntRef.current);
    progressIntRef.current = setInterval(() => {
      if (lastVideoIdRef.current !== expectedVideoId) {
        clearInterval(progressIntRef.current!);
        progressIntRef.current = null;
        return;
      }
      try {
        const a = getActiveAudio();
        if (!a || !a.src || a.src === "" || a.readyState < 2 || isNaN(a.duration)) {
          return;
        }
        if (a.paused) {
          if (configRef.current.isPlaying) safePlay(a);
          return;
        }
        // Adaptive: sustained low buffer -> drop bitrate, keep position
        try {
          let ahead = 0;
          for (let i = 0; i < a.buffered.length; i++) {
            if (a.buffered.start(i) <= a.currentTime && a.currentTime <= a.buffered.end(i))
              ahead = a.buffered.end(i) - a.currentTime;
          }
          const curQ = qualityOf(a.src);
          if (curQ && curQ > 128 && ahead < 3 && a.currentTime > 5) lowBufferPollsRef.current++;
          else lowBufferPollsRef.current = 0;
          if (autoQualityEnabled() && curQ && curQ > 128 && lowBufferPollsRef.current >= 2 && Date.now() - lastQualitySwitchRef.current > 20000) {
            const nextQ: AudioQuality = curQ === 320 ? 160 : 128;
            const pos = a.currentTime;
            lastQualitySwitchRef.current = Date.now();
            lowBufferPollsRef.current = 0;
            qualityRef.current = nextQ;
            a.src = withQuality(a.src, nextQ);
            a.currentTime = pos;
            safePlay(a);
          }
        } catch {}
        const cur = a.currentTime;
        const dur = a.duration || 0;
        setCurrentTime(cur);
        currentTimeRef.current = cur;
        setDuration(dur);
        if (dur > 0) setProgress((cur / dur) * 100);
        if (dur > 0 && cur >= dur - 1 && !endedSentRef.current && !youtubeErrorRef.current) {
          endedSentRef.current = true;
          configRef.current.onTrackEnd();
          return;
        }
        if (!configRef.current.isPlaying) return;
        const currentPause = pauseStartRef.current > 0 ? Date.now() - pauseStartRef.current : 0;
        const wallElapsed = Date.now() - trackStartWallRef.current - totalPausedRef.current - currentPause;
        const wallDur = trackDurationMsRef.current;
        if (wallDur > 0 && wallElapsed >= wallDur - 1000 && !endedSentRef.current && !youtubeErrorRef.current) {
          endedSentRef.current = true;
          configRef.current.onTrackEnd();
        }
      } catch {}
    }, AUDIO_POLL_MS);
  }, []);

  // ── Start YouTube playback ──
  const startYT = useCallback((videoId: string, startTime: number) => {
    stopBothRef.current();
    setMode("youtube");
    lastModeRef.current = "youtube";
    const ytVideoId = videoId;
    youtubeErrorRef.current = false;

    const tryInit = () => {
      if (!apiReadyRef.current || !window.YT?.Player) {
        setTimeout(tryInit, 100);
        return;
      }
      suppressCallbacksRef.current = false;
      endedSentRef.current = false;
      youtubeErrorRef.current = false;
      playerRef.current = new window.YT.Player(containerIdRef.current, {
        videoId,
        height: 1,
        width: 1,
        playerVars: {
          autoplay: configRef.current.isPlaying ? 1 : 0,
          controls: 0,
          disablekb: 1,
          fs: 0,
          iv_load_policy: 3,
          modestbranding: 1,
          rel: 0,
        },
        events: {
          onReady: () => {
            if (lastVideoIdRef.current !== ytVideoId) {
              playerRef.current?.destroy();
              return;
            }
            if (startTime > 0) playerRef.current?.seekTo?.(startTime, true);
            try {
              const rates = playerRef.current?.getAvailablePlaybackRates?.() ?? [];
              if (rates.some((r: number) => Math.abs(r - playbackRateRef.current) < 0.01)) {
                playerRef.current?.setPlaybackRate?.(playbackRateRef.current);
              }
            } catch {}
            startYTProgress();
          },
          onStateChange: (e: any) => {
            if (lastVideoIdRef.current !== ytVideoId) { return; }
            if (suppressCallbacksRef.current) { return; }
            const S = window.YT.PlayerState;
            const stateNames: Record<number, string> = { [-1]: "UNSTARTED", [0]: "ENDED", [1]: "PLAYING", [2]: "PAUSED", [3]: "BUFFERING", [5]: "CUED" };
            if (e.data === S.PLAYING) {
              bgResumeAttemptsRef.current = 0;
              try { if ("mediaSession" in navigator) navigator.mediaSession.playbackState = "playing"; } catch {}
              configRef.current.onPlay();
              startYTProgress();
            } else if (e.data === S.PAUSED && configRef.current.isPlaying && bgResumeAttemptsRef.current < 12) {
              // Background auto-pause of hidden YT iframe: try resume.
              bgResumeAttemptsRef.current++;
              if (bgResumeTimerRef.current) clearTimeout(bgResumeTimerRef.current);
              bgResumeTimerRef.current = setTimeout(() => {
                if (configRef.current.isPlaying) { try { playerRef.current?.playVideo?.(); } catch {} }
              }, 400);
            } else if (e.data === S.PAUSED || e.data === S.ENDED) {
              try { if ("mediaSession" in navigator) navigator.mediaSession.playbackState = "paused"; } catch {}
              configRef.current.onPause();
                if (e.data === S.ENDED) {
                  if (progressIntRef.current) { clearInterval(progressIntRef.current); progressIntRef.current = null; }
                  if (!endedSentRef.current && !youtubeErrorRef.current) {
                    endedSentRef.current = true;
                    configRef.current.onTrackEnd();
                  }
                }
            }
          },
          onError: (err: any) => {
            if (lastVideoIdRef.current !== ytVideoId) {
              playerRef.current?.destroy();
              playerRef.current = null;
              return;
            }
            if (progressIntRef.current) { clearInterval(progressIntRef.current); progressIntRef.current = null; }
            endedSentRef.current = true;
            youtubeErrorRef.current = true;
            playerRef.current?.destroy();
            playerRef.current = null;
            setMode("idle");
            const track = configRef.current.nowPlaying;
            if (track?.videoId === videoId) {
              resolveTrackSource(videoId, track.name ?? "", track.artists?.[0]?.name, track.duration_ms, "youtube", resolveAbortRef.current?.signal)
                .then((result) => {
                  if (lastVideoIdRef.current !== ytVideoId) { return; }
                  if (result.audioUrl) {
                    youtubeErrorRef.current = false;
                    endedSentRef.current = false;
                    startAudio(result.audioUrl, startTime);
                  }
                })
                .catch(() => {});
            }
          },
        },
      });
    };
    tryInit();
  }, [startYTProgress, startAudio]);

  // ── Stop current audio immediately (Layer 1: instant skip) ──
  const stopCurrentImmediately = useCallback(() => {
    resolveAbortRef.current?.abort();
    resolveAbortRef.current = new AbortController();
    prefetchAbortRef.current?.abort();
    prefetchAbortRef.current = new AbortController();
    stopCountRef.current++;

    const a1 = audioRef.current;
    const a2 = audio2Ref.current;
    const active = getActiveAudio();
    if (active) { active.pause(); active.src = ""; active.load(); }
    if (a1 && a1 !== active) { a1.pause(); a1.src = ""; a1.load(); }
    if (a2 && a2 !== active) { a2.pause(); a2.src = ""; a2.load(); }

    if (playerRef.current) { try { playerRef.current.stopVideo?.(); } catch {} }
    if (progressIntRef.current) { clearInterval(progressIntRef.current); progressIntRef.current = null; }
    lastModeRef.current = "idle";
    suppressCallbacksRef.current = true;
  }, []);

  // ── Main effect: track change triggers resolve ──
  useEffect(() => {
    const track = config.nowPlaying;
    const videoId = track?.videoId ?? null;

    if (!videoId) {
      stopCurrentImmediately();
      setMode("idle");
      lastVideoIdRef.current = null;
      return;
    }

    if (videoId === lastVideoIdRef.current) { return; }
    lastVideoIdRef.current = videoId;

    // Layer 1: stop audio NOW, clear everything
    stopCurrentImmediately();
    playbackRateRef.current = 1;
    if (audioRef.current) audioRef.current.playbackRate = 1;
    if (audio2Ref.current) audio2Ref.current.playbackRate = 1;
    setCurrentTime(0);
    setDuration(0);
    setProgress(0);
    currentTimeRef.current = 0;
    endedSentRef.current = false;
    trackStartWallRef.current = Date.now();
    trackDurationMsRef.current = track?.duration_ms ?? 0;
    pauseStartRef.current = 0;
    totalPausedRef.current = 0;
    const cfg1 = configRef.current;
    const startTime = cfg1.pendingStartTimeRef.current;

    // Use cached resolution if available (avoids re-resolution switching source)
    const cachedUrl = resolvedUrlsRef.current.get(videoId);
    const cachedTs = resolvedTimestampsRef.current.get(videoId);
    if (cachedUrl && cachedTs && Date.now() - cachedTs < STALE_THRESHOLD_MS) {
      startAudio(cachedUrl, startTime);
      return;
    }
    if (resolvedYoutubeRef.current.has(videoId)) {
      startYT(videoId, startTime);
      return;
    }

    setMode("resolving");

    const signal = resolveAbortRef.current?.signal;

    // Retry resolve once before YT fallback: audio element survives
    // background far better than a hidden YouTube iframe.
    const tryResolve = (attempt: number) => {
      resolveTrackSource(videoId, track?.name ?? "", track?.artists?.[0]?.name, track?.duration_ms, track?.source, signal)
        .then((result) => {
          if (videoId !== lastVideoIdRef.current) { return; }
          if (result.audioUrl) {
            resolvedUrlsRef.current.set(videoId, result.audioUrl);
            resolvedTimestampsRef.current.set(videoId, Date.now());
            startAudio(result.audioUrl, cfg1.pendingStartTimeRef.current);
          } else if (attempt < 1) {
            setTimeout(() => { if (videoId === lastVideoIdRef.current) tryResolve(attempt + 1); }, 800);
          } else {
            resolvedYoutubeRef.current.add(videoId);
            startYT(videoId, cfg1.pendingStartTimeRef.current);
          }
        })
        .catch(() => {
          if (videoId !== lastVideoIdRef.current) { return; }
          if (attempt < 1) {
            setTimeout(() => { if (videoId === lastVideoIdRef.current) tryResolve(attempt + 1); }, 800);
          } else {
            startYT(videoId, 0);
          }
        });
    };
    tryResolve(0);
  }, [config.nowPlaying?.videoId, startAudio, startYT, stopCurrentImmediately]);

  // ── Play/pause effect ──
  useEffect(() => {
    if (mode === "audio") {
      const audio = getActiveAudio();
      if (!audio || !audio.src) return;
      if (config.isPlaying) {
        if (audio.paused) safePlay(audio);
      } else {
        if (!audio.paused) audio.pause();
      }
    } else if (mode === "youtube") {
      if (!playerRef.current) return;
      if (config.isPlaying) {
        playerRef.current.playVideo?.();
      } else {
        playerRef.current.pauseVideo?.();
      }
    }
  }, [config.isPlaying, mode, safePlay]);

  // ── Volume effect ──
  useEffect(() => {
    if (mode === "audio") {
      const audio = getActiveAudio();
      if (audio) audio.volume = config.isMuted ? 0 : config.volume / 100;
    } else if (mode === "youtube") {
      if (playerRef.current) playerRef.current.setVolume?.(config.isMuted ? 0 : config.volume);
    }
  }, [config.volume, config.isMuted, mode]);

  // ── Track pause time so the wall-clock guard doesn't fire after resume ──
  useEffect(() => {
    if (config.isPlaying) {
      if (pauseStartRef.current > 0) {
        totalPausedRef.current += Date.now() - pauseStartRef.current;
        pauseStartRef.current = 0;
      }
    } else {
      if (pauseStartRef.current === 0) {
        pauseStartRef.current = Date.now();
      }
    }
  }, [config.isPlaying]);

  // ── Visibility: detect ended-in-background and resume if paused ──
  useEffect(() => {
    const onShow = () => {
      if (document.hidden) return;

      if (!configRef.current.isPlaying) return;
      const currentPause = pauseStartRef.current > 0 ? Date.now() - pauseStartRef.current : 0;
      const wallElapsed = Date.now() - trackStartWallRef.current - totalPausedRef.current - currentPause;
      const wallDur = trackDurationMsRef.current;
      if (wallDur > 0 && wallElapsed >= wallDur - 1000 && !endedSentRef.current && !youtubeErrorRef.current) {
        endedSentRef.current = true;
        configRef.current.onTrackEnd();
        return;
      }

      if (lastModeRef.current === "youtube") {
        // Re-create iframe if it was destroyed in background
        if (!playerRef.current) {
          const track = configRef.current.nowPlaying;
          if (track?.videoId) {
            startYT(track.videoId, currentTimeRef.current);
          }
          return;
        }
        const cur = playerRef.current.getCurrentTime?.() ?? 0;
        const dur = playerRef.current.getDuration?.() ?? 0;
        setCurrentTime(cur);
        currentTimeRef.current = cur;
        setDuration(dur);
        setProgress(dur > 0 ? (cur / dur) * 100 : 0);
        try {
          const state = playerRef.current.getPlayerState?.();
          if (state === window.YT.PlayerState.ENDED || (dur > 0 && cur >= dur - 1)) {
            if (!endedSentRef.current && !youtubeErrorRef.current) {
              endedSentRef.current = true;
              configRef.current.onTrackEnd();
            }
            return;
          }
          if (state !== undefined
              && state !== window.YT.PlayerState.PLAYING
              && state !== window.YT.PlayerState.ENDED
              && configRef.current.isPlaying) {
            playerRef.current.playVideo?.();
          }
        } catch {}
        return;
      }

      if (lastModeRef.current === "audio") {
        const a = getActiveAudio();
        if (a) {
          const cur = a.currentTime;
          const dur = a.duration || 0;
          setCurrentTime(cur);
          setDuration(dur);
          setProgress(dur > 0 ? (cur / dur) * 100 : 0);
          if (a.ended || (dur > 0 && cur >= dur - 1)) {
            if (!endedSentRef.current && !youtubeErrorRef.current) {
              endedSentRef.current = true;
              configRef.current.onTrackEnd();
            }
            return;
          }
          if (a.paused && configRef.current.isPlaying && (!dur || cur < dur - 1)) {
            safePlay(a);
          }
        }
      }
    };
    document.addEventListener("visibilitychange", onShow);
    return () => document.removeEventListener("visibilitychange", onShow);
  }, [safePlay, startYT]);

  // ── Cleanup on unmount ──
  useEffect(() => {
    return () => { stopBothRef.current(); };
  }, []);

  const setPlaybackRate = useCallback((rate: number) => {
    const clamped = Math.min(1.25, Math.max(0.75, rate));
    playbackRateRef.current = clamped;
    if (audioRef.current) audioRef.current.playbackRate = clamped;
    if (audio2Ref.current) audio2Ref.current.playbackRate = clamped;
    if (lastModeRef.current === "youtube" && playerRef.current) {
      try {
        const rates = playerRef.current.getAvailablePlaybackRates?.() ?? [];
        if (rates.some((r: number) => Math.abs(r - clamped) < 0.01)) {
          playerRef.current.setPlaybackRate?.(clamped);
        }
      } catch {}
    }
  }, []);

  const getCurrentTime = useCallback((): number => {
    if (lastModeRef.current === "youtube" && playerRef.current) {
      const cur = playerRef.current.getCurrentTime?.();
      if (typeof cur === "number" && Number.isFinite(cur)) return cur;
    }
    if (lastModeRef.current === "audio") {
      const audio = getActiveAudio();
      if (audio && Number.isFinite(audio.currentTime)) return audio.currentTime;
    }
    return currentTimeRef.current;
  }, []);

  // ── Seek ──
  const seekTo = useCallback((rawTime: number) => {
    setPlaybackRate(1);
    const dur = trackDurationMsRef.current > 0 ? trackDurationMsRef.current / 1000 : Infinity;
    const time = Math.max(0, Math.min(rawTime, Number.isFinite(dur) ? Math.max(0, dur - 0.25) : rawTime));
    if (lastModeRef.current === "audio") {
      const audio = getActiveAudio();
      if (audio) {
        const wasPlaying = !audio.paused;
        const apply = () => {
          try { audio.currentTime = time; } catch { /* not seekable yet */ }
          if (wasPlaying && audio.paused) void audio.play().catch(() => {});
        };
        // Setting currentTime before metadata loads is dropped by some
        // mobile browsers — defer until the element is seekable.
        if (audio.readyState >= 1) apply();
        else audio.addEventListener("loadedmetadata", apply, { once: true });
      }
    } else if (lastModeRef.current === "youtube") {
      if (playerRef.current) playerRef.current.seekTo?.(time, true);
    }
    setCurrentTime(time);
    currentTimeRef.current = time;
  }, [setPlaybackRate]);

  const cacheResolvedUrl = useCallback((videoId: string, url: string) => {
    resolvedUrlsRef.current.set(videoId, url);
    resolvedTimestampsRef.current.set(videoId, Date.now());
  }, []);

  // ── Preload audio into inactive element (Layer 2: look-ahead) ──
  const preloadAudioData = useCallback((url: string) => {
    const inactive = getInactiveAudio();
    if (!inactive) return;
    const base = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";
    const absoluteUrl = withQuality(url.startsWith("http") ? url : `${base}${url}`, pickQuality());
    if (inactive.src === absoluteUrl) return;
    inactive.preload = "auto";
    inactive.src = absoluteUrl;
    inactive.load();
    inactive.volume = 0;
  }, []);

  // ── Prefetch next track (resolve + preload into inactive element) ──
  const prefetchNextTrack = useCallback((track: Track) => {
    prefetchAbortRef.current?.abort();
    prefetchAbortRef.current = new AbortController();
    const signal = prefetchAbortRef.current.signal;

    const cachedUrl = resolvedUrlsRef.current.get(track.videoId);
    const cachedTs = resolvedTimestampsRef.current.get(track.videoId);
    if (cachedUrl && cachedTs && Date.now() - cachedTs < STALE_THRESHOLD_MS) {
      preloadAudioData(cachedUrl);
      return;
    }

    resolveTrackSource(
      track.videoId,
      track.name ?? "",
      track.artists?.[0]?.name,
      track.duration_ms,
      track.source,
      signal,
    ).then((result) => {
      if (signal.aborted) return;
      if (result.audioUrl) {
        resolvedUrlsRef.current.set(track.videoId, result.audioUrl);
        resolvedTimestampsRef.current.set(track.videoId, Date.now());
        preloadAudioData(result.audioUrl);
      }
    }).catch(() => {});
  }, [preloadAudioData]);

  return { mode, currentTime, duration, progress, audioRef, seekTo, getCurrentTime, setPlaybackRate, cacheResolvedUrl, preloadAudioData, prefetchNextTrack };
}
