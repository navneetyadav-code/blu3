"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, CheckCheck, Mic, Send, Smile, Square, X } from "lucide-react";
import { TrackImage } from "@/components/ui/TrackImage";
import { GifPicker } from "./GifPicker";
import type { ChatMessage } from "@/hooks/useRoomSocket";

interface Props {
  messages: ChatMessage[];
  chatInput?: string;
  setChatInput?: (v: string) => void;
  handleSendChat?: () => void;
  onSendChat?: (text: string, replyTo?: ChatMessage["replyTo"]) => void;
  onClose: () => void;
  currentUserId?: string;
  members?: Array<{ userId: string; name: string; avatar?: string }>;
  typingUsers?: Record<string, string>;
  onTyping?: (typing: boolean) => void;
  onReactMessage?: (messageId: string, emoji: string) => void;
  onReadMessage?: (messageId: string) => void;
  sendVoiceNote?: (audio: string, durationSec: number) => void;
  sendGif?: (gifUrl: string) => void;
  onReaction?: (emoji: string) => void;
  [key: string]: unknown;
}

const EMOJIS = ["😀","😂","😍","❤️","🔥","👏","🎵","🙌","😮","😢","👍","🙏"];
const REACTS = ["❤️","😂","😮","😢","👍","🔥"];

function dayLabel(ts: number) {
  const d = new Date(ts), now = new Date();
  const same = (a: Date, b: Date) => a.toDateString() === b.toDateString();
  if (same(d, now)) return "Today";
  const y = new Date(now); y.setDate(now.getDate() - 1);
  if (same(d, y)) return "Yesterday";
  return d.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
}
const timeLabel = (ts: number) =>
  new Date(ts).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" });

export function ChatPanel(p: Props) {
  const [input, setInput] = useState("");
  const [gifOpen, setGifOpen] = useState(false);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [replyTo, setReplyTo] = useState<ChatMessage | null>(null);
  const [reactFor, setReactFor] = useState<string | null>(null);
  const [showJump, setShowJump] = useState(false);
  const [recording, setRecording] = useState(0);
  const scrollRef = useRef<HTMLDivElement>(null);
  const typingTimer = useRef<number | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const recStart = useRef(0);
  const recTick = useRef<number | null>(null);
  const swipeRef = useRef<{ x: number; id: string } | null>(null);
  const pressTimer = useRef<number | null>(null);
  const initialCount = useRef(p.messages.length);
  const [unreadFrom] = useState(() => initialCount.current);

  const typingNames = Object.entries(p.typingUsers ?? {})
    .filter(([id]) => id !== p.currentUserId).map(([, n]) => n.split(" ")[0]);
  const online = p.members?.length ?? 0;

  const scrollBottom = (smooth = true) => {
    const el = scrollRef.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: smooth ? "smooth" : "auto" });
  };
  useEffect(() => { scrollBottom(false); }, []);
  useEffect(() => {
    const el = scrollRef.current;
    const nearBottom = !el || el.scrollHeight - el.scrollTop - el.clientHeight < 240;
    if (nearBottom) scrollBottom();
    else setShowJump(true);
    const last = p.messages[p.messages.length - 1];
    if (last && last.userId !== p.currentUserId) p.onReadMessage?.(last.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.messages.length]);

  const emitTyping = (v: string) => {
    p.onTyping?.(v.length > 0);
    if (typingTimer.current) window.clearTimeout(typingTimer.current);
    typingTimer.current = window.setTimeout(() => p.onTyping?.(false), 2500);
  };

  const send = () => {
    const text = input.trim();
    if (!text) return;
    if (p.onSendChat) p.onSendChat(text, replyTo ? { id: replyTo.id, name: replyTo.name, text: replyTo.kind === "voice" ? "Voice note" : replyTo.text.slice(0, 200) } : undefined);
    else { p.setChatInput?.(text); setTimeout(() => p.handleSendChat?.(), 0); }
    setInput(""); setReplyTo(null); setEmojiOpen(false); p.onTyping?.(false);
  };

  const startRecord = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const rec = new MediaRecorder(stream);
      chunksRef.current = [];
      rec.ondataavailable = (e) => e.data.size && chunksRef.current.push(e.data);
      rec.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        const dur = Math.max(1, Math.round((Date.now() - recStart.current) / 1000));
        const blob = new Blob(chunksRef.current, { type: rec.mimeType || "audio/webm" });
        if (blob.size > 650_000) return;
        const reader = new FileReader();
        reader.onload = () => p.sendVoiceNote?.(String(reader.result), dur);
        reader.readAsDataURL(blob);
      };
      recorderRef.current = rec; recStart.current = Date.now(); rec.start();
      setRecording(1);
      recTick.current = window.setInterval(() => {
        const s = Math.round((Date.now() - recStart.current) / 1000);
        setRecording(s);
        if (s >= 60) stopRecord();
      }, 500);
    } catch { /* mic denied */ }
  };
  const stopRecord = () => {
    if (recTick.current) window.clearInterval(recTick.current);
    setRecording(0);
    recorderRef.current?.state !== "inactive" && recorderRef.current?.stop();
  };

  const rows = useMemo(() => p.messages, [p.messages]);
  let lastDay = "";

  return (
    <div className="relative flex h-full w-full flex-col overflow-hidden bg-[#0b1116] text-white">
      {/* Header: presence / typing */}
      <div className="flex shrink-0 items-center gap-3 border-b border-white/10 bg-[#121c24] px-3 py-2.5">
        <div className="flex h-9 w-9 items-center justify-center rounded-full bg-[#1db954]/20 text-sm font-bold text-[#1db954]">♪</div>
        <div className="min-w-0 flex-1">
          <p className="text-[15px] font-bold leading-tight">Room chat</p>
          <p className="truncate text-[11px] leading-tight text-white/55">
            {typingNames.length ? <span className="text-[#1db954]">{typingNames.join(", ")} typing…</span>
              : online ? `${online} online` : "online"}
          </p>
        </div>
        <button onClick={p.onClose} aria-label="Close chat" className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-full bg-white/10 text-white/80 transition hover:bg-white/20">
          <X size={18} />
        </button>
      </div>

      {/* Messages */}
      <div ref={scrollRef}
        onScroll={(e) => { const el = e.currentTarget; setShowJump(el.scrollHeight - el.scrollTop - el.clientHeight > 240); }}
        className="min-h-0 flex-1 overflow-y-auto px-3 py-3"
        style={{ backgroundImage: "radial-gradient(rgba(255,255,255,0.035) 1px, transparent 1px)", backgroundSize: "18px 18px" }}>
        {rows.length === 0 && <p className="mt-10 text-center text-sm text-white/40">No messages yet. Say hi 👋</p>}
        {rows.map((msg, i) => {
          const mine = !!p.currentUserId && msg.userId === p.currentUserId;
          const day = dayLabel(msg.ts);
          const showDay = day !== lastDay; lastDay = day;
          const read = (msg.readBy ?? []).some((id) => id !== msg.userId);
          const reactions = Object.values(msg.reactions ?? {});
          return (
            <div key={msg.id}>
              {showDay && (
                <div className="my-3 flex justify-center"><span className="rounded-full bg-[#1c2a33] px-3 py-1 text-[11px] font-medium text-white/70">{day}</span></div>
              )}
              {i === unreadFrom && unreadFrom > 0 && i < rows.length && (
                <div className="my-3 flex items-center gap-2"><span className="h-px flex-1 bg-[#1db954]/50" /><span className="text-[11px] font-semibold text-[#1db954]">Unread messages</span><span className="h-px flex-1 bg-[#1db954]/50" /></div>
              )}
              <div className={`mb-1.5 flex ${mine ? "justify-end" : "justify-start"}`}>
                {!mine && (
                  msg.avatar
                    ? <TrackImage src={msg.avatar} alt="" className="mr-1.5 mt-1 h-7 w-7 shrink-0 rounded-full object-cover" />
                    : <div className="mr-1.5 mt-1 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-violet-500/30 text-[11px] font-bold">{msg.name[0]?.toUpperCase()}</div>
                )}
                <div className="relative max-w-[78%] select-none [-webkit-touch-callout:none]"
                  onPointerDown={(e) => {
                    if ((e.target as HTMLElement).closest("button,audio,a")) return;
                    swipeRef.current = { x: e.clientX, y: e.clientY, id: msg.id } as any;
                    pressTimer.current = window.setTimeout(() => setReactFor(msg.id), 500);
                  }}
                  onPointerMove={(e) => { const sw:any=swipeRef.current; if (sw && Math.hypot(e.clientX-sw.x, e.clientY-sw.y) > 12 && pressTimer.current) window.clearTimeout(pressTimer.current); }}
                  onPointerUp={(e) => {
                    if (pressTimer.current) window.clearTimeout(pressTimer.current);
                    const sw:any = swipeRef.current;
                    if (sw && sw.id === msg.id && e.clientX - sw.x > 56 && Math.abs(e.clientY - sw.y) < 40) setReplyTo(msg);
                    swipeRef.current = null;
                  }}
                  onPointerCancel={() => { if (pressTimer.current) window.clearTimeout(pressTimer.current); swipeRef.current = null; }}
                  onPointerLeave={() => { if (pressTimer.current) window.clearTimeout(pressTimer.current); swipeRef.current = null; }}
                  onContextMenu={(e) => { e.preventDefault(); setReactFor(msg.id); }}>
                  {reactFor === msg.id && (
                    <div className={`absolute -top-10 z-10 flex gap-1 rounded-full bg-[#23333d] px-2 py-1 shadow-xl ${mine ? "right-0" : "left-0"}`}>
                      {REACTS.map((e) => (
                        <button key={e} type="button" className="cursor-pointer text-lg transition hover:scale-125"
                          onClick={() => { p.onReactMessage?.(msg.id, e); setReactFor(null); }}>{e}</button>
                      ))}
                    </div>
                  )}
                  <div className={`rounded-2xl px-3 py-2 shadow ${mine ? "rounded-tr-sm bg-[#005c4b]" : "rounded-tl-sm bg-[#1c2a33]"}`}>
                    {!mine && <p className="mb-0.5 text-[11px] font-bold text-[#53bdeb]">{msg.name.split(" ")[0]}</p>}
                    {msg.replyTo && (
                      <div className="mb-1.5 rounded-lg border-l-4 border-[#1db954] bg-black/25 px-2 py-1">
                        <p className="text-[11px] font-bold text-[#1db954]">{msg.replyTo.name.split(" ")[0]}</p>
                        <p className="truncate text-xs text-white/70">{msg.replyTo.text}</p>
                      </div>
                    )}
                    {msg.kind === "voice" && msg.audio ? (
                      <div className="flex items-center gap-2">
                        <audio controls src={msg.audio} className="h-9 w-52 max-w-full" preload="metadata" />
                        <span className="text-[11px] text-white/60">{msg.durationSec ?? 0}s</span>
                      </div>
                    ) : /^\/gifs\/.+\.gif$/.test(msg.text) ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={msg.text} alt="gif" className="h-40 w-40 rounded-lg object-cover pointer-events-none" draggable={false} />
                    ) : (
                      <span className="whitespace-pre-wrap break-words text-sm leading-snug">{msg.text}</span>
                    )}
                    <span className="ml-2 inline-flex translate-y-0.5 items-center gap-0.5 text-[10px] text-white/55">
                      {timeLabel(msg.ts)}
                      {mine && (read ? <CheckCheck size={14} className="text-[#53bdeb]" /> : <CheckCheck size={14} className="text-white/50" />)}
                    </span>
                  </div>
                  {reactions.length > 0 && (
                    <div className={`absolute -bottom-3 flex rounded-full bg-[#23333d] px-1.5 py-0.5 text-xs shadow ${mine ? "right-2" : "left-2"}`}>
                      {Array.from(new Set(reactions)).join("")}{reactions.length > 1 ? ` ${reactions.length}` : ""}
                    </div>
                  )}
                </div>
              </div>
            </div>
          );
        })}
        {typingNames.length > 0 && (
          <div className="mb-1.5 flex"><div className="rounded-2xl rounded-tl-sm bg-[#1c2a33] px-3 py-2.5">
            <span className="flex gap-1">{[0,1,2].map((i) => <span key={i} className="h-1.5 w-1.5 animate-bounce rounded-full bg-white/60" style={{ animationDelay: `${i * 150}ms` }} />)}</span>
          </div></div>
        )}
      </div>

      {showJump && (
        <button type="button" aria-label="Scroll to bottom" onClick={() => { scrollBottom(); setShowJump(false); }}
          className="absolute bottom-24 right-4 z-10 flex h-10 w-10 cursor-pointer items-center justify-center rounded-full bg-[#23333d] text-white shadow-xl">
          <ArrowDown size={18} />
        </button>
      )}

      {/* Quick reactions */}
      {p.onReaction && (
        <div className="flex shrink-0 items-center gap-1 bg-[#0b1116] px-3 pt-1">
          {["🔥","❤️","😍","👏","🎵","😂","🙌"].map((e) => (
            <button key={e} type="button" aria-label={`React ${e}`} onClick={() => p.onReaction?.(e)}
              className="cursor-pointer rounded-full px-1.5 py-0.5 text-base transition hover:scale-125 hover:bg-white/10">{e}</button>
          ))}
        </div>
      )}

      {replyTo && (
        <div className="mx-3 mt-1 flex shrink-0 items-center gap-2 rounded-xl border-l-4 border-[#1db954] bg-[#1c2a33] px-3 py-2">
          <div className="min-w-0 flex-1">
            <p className="text-[11px] font-bold text-[#1db954]">{replyTo.name.split(" ")[0]}</p>
            <p className="truncate text-xs text-white/70">{replyTo.kind === "voice" ? "Voice note" : replyTo.text}</p>
          </div>
          <button type="button" aria-label="Cancel reply" onClick={() => setReplyTo(null)} className="cursor-pointer text-white/60"><X size={16} /></button>
        </div>
      )}

      {emojiOpen && (
        <div className="mx-3 mt-1 grid shrink-0 grid-cols-6 gap-1 rounded-2xl bg-[#1c2a33] p-2">
          {EMOJIS.map((e) => (
            <button key={e} type="button" className="cursor-pointer rounded-lg py-1 text-xl hover:bg-white/10"
              onClick={() => setInput((v) => v + e)}>{e}</button>
          ))}
        </div>
      )}

      {/* Input bar */}
      <div className="flex shrink-0 items-end gap-2 bg-[#0b1116] px-3 pb-3 pt-2">
        <div className="flex flex-1 items-center gap-1 rounded-full bg-[#1c2a33] pl-1 pr-2">
          <button type="button" aria-label="Emoji" onClick={() => setEmojiOpen((v) => !v)}
            className="flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-full text-white/60 hover:text-white"><Smile size={20} /></button>
          <button type="button" onClick={() => setGifOpen(true)}
            className="shrink-0 cursor-pointer rounded border border-white/50 px-1 text-[10px] font-bold text-white/70">GIF</button>
          <input value={input}
            onChange={(e) => { setInput(e.target.value); emitTyping(e.target.value); }}
            onKeyDown={(e) => e.key === "Enter" && send()}
            placeholder={recording ? `Recording ${recording}s…` : "Message"}
            className="min-w-0 flex-1 bg-transparent py-2.5 text-sm text-white placeholder-white/40 focus:outline-none" />
        </div>
        {input.trim() ? (
          <button type="button" aria-label="Send" onClick={send}
            className="flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-full bg-[#1db954] text-black shadow transition hover:scale-105">
            <Send size={19} />
          </button>
        ) : recording ? (
          <button type="button" aria-label="Stop and send voice note" onClick={stopRecord}
            className="flex h-11 w-11 shrink-0 animate-pulse cursor-pointer items-center justify-center rounded-full bg-red-500 text-white shadow">
            <Square size={17} />
          </button>
        ) : (
          <button type="button" aria-label="Record voice note" onClick={startRecord}
            className="flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-full bg-[#1db954] text-black shadow transition hover:scale-105">
            <Mic size={19} />
          </button>
        )}
      </div>

      <GifPicker isVisible={gifOpen} onClose={() => setGifOpen(false)}
        onSelect={(url) => { setGifOpen(false); p.sendGif ? p.sendGif(url) : p.onSendChat?.(url); }} />
    </div>
  );
}
