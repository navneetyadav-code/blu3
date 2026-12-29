"use client";
import { useEffect, useState } from "react";
import { Download, X } from "lucide-react";

/**
 * Install prompt. Small pill normally; when a song is playing on mobile
 * (not installed) it becomes a prominent card above the bottom nav,
 * because the installed PWA is what keeps playback alive in background.
 * Brave / browsers without beforeinstallprompt get a manual hint.
 */
export function InstallAppButton() {
  const [prompt, setPrompt] = useState<any>(null);
  const [installed, setInstalled] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [isMobile, setIsMobile] = useState(false);

  useEffect(() => {
    if (window.matchMedia("(display-mode: standalone)").matches) setInstalled(true);
    setIsMobile(/Android|iPhone|iPad/i.test(navigator.userAgent));
    try {
      const until = Number(localStorage.getItem("blu3-install-dismissed") || 0);
      if (until > Date.now()) setDismissed(true);
    } catch {}
    const h = (e: any) => { e.preventDefault(); setPrompt(e); };
    window.addEventListener("beforeinstallprompt", h);
    const i = () => setInstalled(true);
    window.addEventListener("appinstalled", i);
    const p = () => setPlaying(true);
    window.addEventListener("blu3:playing", p);
    return () => {
      window.removeEventListener("beforeinstallprompt", h);
      window.removeEventListener("appinstalled", i);
      window.removeEventListener("blu3:playing", p);
    };
  }, []);

  const dismiss = () => {
    setDismissed(true);
    try { localStorage.setItem("blu3-install-dismissed", String(Date.now() + 7 * 864e5)); } catch {}
  };

  if (installed) return null;

  if (playing && isMobile && !dismissed) {
    return (
      <div className="fixed inset-x-3 bottom-[calc(196px+env(safe-area-inset-bottom))] z-[86] mx-auto flex max-w-md items-center gap-3 rounded-2xl border border-white/15 bg-[#12121c]/95 p-3 text-white shadow-2xl backdrop-blur">
        <img src="/icon-192.png" alt="" width={40} height={40} className="h-10 w-10 shrink-0 rounded-xl" />
        <div className="min-w-0 flex-1">
          <p className="text-[13px] font-bold leading-tight">Install Blu3 app</p>
          <p className="text-[11px] leading-snug text-white/65">
            {prompt
              ? "Music keeps playing in background, lock-screen controls included."
              : "Browser menu → Install app / Add to Home screen. Music then keeps playing in background."}
          </p>
        </div>
        {prompt && (
          <button type="button"
            onClick={async () => { prompt.prompt(); await prompt.userChoice; setPrompt(null); dismiss(); }}
            className="flex shrink-0 cursor-pointer items-center gap-1 rounded-full bg-[#1db954] px-3 py-1.5 text-xs font-bold text-black">
            <Download size={13} /> Install
          </button>
        )}
        <button type="button" aria-label="Dismiss" onClick={dismiss}
          className="shrink-0 cursor-pointer rounded-full p-1 text-white/60 hover:text-white">
          <X size={15} />
        </button>
      </div>
    );
  }

  if (!prompt || dismissed) return null;
  return (
    <button type="button"
      onClick={async () => { prompt.prompt(); await prompt.userChoice; setPrompt(null); }}
      className="fixed left-1/2 top-[calc(12px+env(safe-area-inset-top))] z-[85] -translate-x-1/2 flex cursor-pointer items-center gap-1 rounded-full bg-[#1db954] px-2.5 py-1 text-[11px] font-bold text-black shadow-lg">
      <Download size={12} /> Install
    </button>
  );
}
