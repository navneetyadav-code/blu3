import type { Track } from "@/utils/types";

/** DJ background reactivity, performance-safe:
 *  - cover-art dominant colors (canvas sample, CORS-safe fallback)
 *  - per-song tempo/intensity derived from title/artist (party/rap fast,
 *    romantic/lofi slow) so the pulse changes with the vibe
 *  - real WebAudio analyser ONLY when the stream is same-origin
 *    (cross-origin media through MediaElementSource can go silent —
 *    never risk the engine for visuals)
 *  Updates CSS vars at most ~7x/sec, drops frames when the main thread is busy (audio first); CSS animates transform/opacity only.
 */
const PALETTES: [string, string, string][] = [
  ["255,0,128", "0,200,255", "124,58,237"],
  ["29,185,84", "0,200,255", "255,190,0"],
  ["255,90,0", "255,0,128", "124,58,237"],
  ["0,255,200", "0,120,255", "255,0,200"],
  ["255,190,0", "255,60,60", "124,58,237"],
];
function hash(s: string) { let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0; return Math.abs(h); }

export function songVibe(track: Track | null): { tempo: number; energy: number } {
  const hay = `${track?.name ?? ""} ${track?.artists?.[0]?.name ?? ""}`.toLowerCase();
  if (/party|dance|club|dj|remix|bass|edm/.test(hay)) return { tempo: 0.42, energy: 1 };
  if (/rap|hip hop|divine|emiway|krishna|sidhu|aujla/.test(hay)) return { tempo: 0.5, energy: 0.9 };
  if (/punjabi|diljit|dhillon/.test(hay)) return { tempo: 0.55, energy: 0.85 };
  if (/romantic|love|arijit|atif|shreya|sad|lofi|lo-fi|chill|anuv/.test(hay)) return { tempo: 0.9, energy: 0.45 };
  return { tempo: 0.55 + (hash(hay) % 30) / 100, energy: 0.65 };
}

async function coverColors(url: string): Promise<[string, string, string] | null> {
  try {
    const img = new Image();
    img.crossOrigin = "anonymous";
    await new Promise<void>((res, rej) => { img.onload = () => res(); img.onerror = () => rej(); img.src = url; });
    const c = document.createElement("canvas"); c.width = c.height = 24;
    const ctx = c.getContext("2d"); if (!ctx) return null;
    ctx.drawImage(img, 0, 0, 24, 24);
    const d = ctx.getImageData(0, 0, 24, 24).data; // throws if tainted
    const buckets = new Map<string, { n: number; r: number; g: number; b: number }>();
    for (let i = 0; i < d.length; i += 16) {
      const r = d[i], g = d[i + 1], b = d[i + 2];
      const max = Math.max(r, g, b), min = Math.min(r, g, b);
      if (max < 60 || max - min < 40) continue; // skip dark/grey
      const key = `${r >> 5}-${g >> 5}-${b >> 5}`;
      const cur = buckets.get(key) ?? { n: 0, r: 0, g: 0, b: 0 };
      cur.n++; cur.r += r; cur.g += g; cur.b += b; buckets.set(key, cur);
    }
    const top = [...buckets.values()].sort((a, b) => b.n - a.n).slice(0, 3)
      .map((v) => `${Math.round(v.r / v.n)},${Math.round(v.g / v.n)},${Math.round(v.b / v.n)}`);
    return top.length >= 2 ? [top[0], top[1], top[2] ?? top[0]] : null;
  } catch { return null; }
}

export const VIBE_KEY = "blu3-vibe-mode";
export function vibeModeOn(): boolean {
  try { return localStorage.getItem(VIBE_KEY) !== "off"; } catch { return true; }
}
export function setVibeMode(on: boolean) {
  try { localStorage.setItem(VIBE_KEY, on ? "on" : "off"); } catch {}
  document.body.classList.toggle("vibe-off", !on);
  document.body.classList.toggle("vibe-on", on);
  window.dispatchEvent(new CustomEvent("blu3-vibe-mode", { detail: on }));
}
let lastVibe: { track: Track | null; playing: boolean } = { track: null, playing: false };
let visibilityHooked = false;
function hookVisibility() {
  if (visibilityHooked) return; visibilityHooked = true;
  document.addEventListener("visibilitychange", () => {
    document.body.classList.toggle("dj-hidden", document.hidden);
    if (document.hidden) cancelAnimationFrame(rafId); // pause analyser
    else if (vibeModeOn()) void applyDjVibe(lastVibe.track, lastVibe.playing);
  });
}

export async function applyDjVibe(track: Track | null, playing: boolean) {
  lastVibe = { track, playing };
  hookVisibility();
  const el = document.querySelector<HTMLElement>(".dj-lights");
  if (!el) return;
  if (!vibeModeOn()) { // calm static background, no analyser, no pulse
    cancelAnimationFrame(rafId);
    document.body.classList.add("vibe-off"); document.body.classList.remove("vibe-on");
    el.style.setProperty("--dj-energy", "0.18");
    return;
  }
  document.body.classList.add("vibe-on"); document.body.classList.remove("vibe-off");
  const { tempo, energy } = songVibe(track);
  el.style.setProperty("--dj-tempo", `${tempo}s`);
  el.style.setProperty("--dj-energy", String(playing ? energy : 0.3));
  const fallback = PALETTES[hash(track?.name ?? "blu3") % PALETTES.length];
  const colors = (track?.image ? await coverColors(track.image) : null) ?? fallback;
  el.style.setProperty("--dj-a", colors[0]);
  el.style.setProperty("--dj-b", colors[1]);
  el.style.setProperty("--dj-c", colors[2]);
  startAnalyserIfSafe(el, playing);
}

// Persistent graph per element: MediaElementSource can be created once
// and disconnecting it would silence playback, so never tear it down.
const graphs = new WeakMap<HTMLAudioElement, AnalyserNode>();
let rafId = 0;

function startAnalyserIfSafe(el: HTMLElement, playing: boolean) {
  cancelAnimationFrame(rafId);
  if (!playing || document.hidden) return;
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const audio = [...document.querySelectorAll("audio")].find((a) => a.src && !a.paused);
  if (!audio) return;
  try {
    if (new URL(audio.src).origin !== location.origin) return; // CORS mute risk
  } catch { return; }
  try {
    let analyser = graphs.get(audio);
    if (!analyser) {
      const ctx = new AudioContext();
      const src = ctx.createMediaElementSource(audio);
      analyser = ctx.createAnalyser();
      analyser.fftSize = 64;
      src.connect(analyser); analyser.connect(ctx.destination);
      graphs.set(audio, analyser);
    }
    const data = new Uint8Array(analyser.frequencyBinCount);
    let last = 0;
    const tick = (t: number) => {
      rafId = requestAnimationFrame(tick);
      if (document.hidden || !vibeModeOn()) return; // paused: hidden tab / vibe off
      if (t - last < 150) return; // ~7fps: playback smoothness over animation FPS
      if (t - last > 400 && last) { last = t; return; } // main thread busy: drop frame, never compete with audio
      last = t;
      analyser!.getByteFrequencyData(data);
      const bass = (data[1] + data[2] + data[3]) / (3 * 255);
      el.style.setProperty("--dj-energy", String(0.35 + bass * 0.85));
    };
    rafId = requestAnimationFrame(tick);
  } catch { /* visuals never break playback */ }
}
