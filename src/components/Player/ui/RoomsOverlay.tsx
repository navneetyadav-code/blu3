"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Plus, Users, X } from "lucide-react";
import { apiFetch } from "@/lib/api";
import { useFocusTrap } from "@/hooks/useFocusTrap";

interface RoomInfo { id: string; code: string; name: string; isActive?: boolean; lastTrack?: { trackName: string; artistName: string } | null }

export function RoomsOverlay({ onClose, currentCode }: { onClose: () => void; currentCode?: string }) {
  const router = useRouter();
  const trapRef = useFocusTrap<HTMLDivElement>(true);
  const [rooms, setRooms] = useState<RoomInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [joinCode, setJoinCode] = useState("");
  useEffect(() => {
    apiFetch("/api/rooms/user/mine").then((r) => r.json())
      .then((d) => setRooms(d.rooms ?? [])).catch(() => {})
      .finally(() => setLoading(false));
    const h = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [onClose]);
  const create = async () => {
    setCreating(true);
    try {
      const res = await apiFetch("/api/rooms", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Room " + Math.floor(1000 + Math.random() * 9000) }),
      });
      const data = await res.json();
      if (data.room) router.push(`/room/${data.room.code}`);
    } finally { setCreating(false); }
  };
  const go = (code: string) => { onClose(); router.push(`/room/${code.trim().toUpperCase()}`); };
  return (
    <div ref={trapRef} role="dialog" aria-modal="true" aria-label="Rooms" tabIndex={-1}
      className="fixed inset-0 z-[72] bg-[#0a0a0f] text-white outline-none">
      <div className="mx-auto flex h-full w-full max-w-xl flex-col px-4 pb-[calc(120px+env(safe-area-inset-bottom))] pt-[max(env(safe-area-inset-top),12px)]">
        <div className="flex items-center justify-between py-2">
          <h2 className="flex items-center gap-2 text-lg font-bold"><Users size={20} /> Rooms</h2>
          <button type="button" aria-label="Close rooms" onClick={onClose}
            className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-full bg-white/10"><X size={17} /></button>
        </div>
        <button type="button" onClick={create} disabled={creating}
          className="mt-2 flex cursor-pointer items-center justify-center gap-2 rounded-full bg-[#1db954] py-2.5 text-sm font-bold text-black disabled:opacity-50">
          <Plus size={17} /> {creating ? "Creating..." : "Create room"}
        </button>
        <form className="mt-3 flex gap-2" onSubmit={(e) => { e.preventDefault(); if (joinCode.trim()) go(joinCode); }}>
          <input value={joinCode} onChange={(e) => setJoinCode(e.target.value.toUpperCase())}
            placeholder="Room code" maxLength={10} aria-label="Room code"
            className="min-w-0 flex-1 rounded-full bg-white/10 px-4 py-2.5 text-sm uppercase outline-none placeholder:normal-case placeholder:text-white/40 focus:ring-1 focus:ring-white/40" />
          <button type="submit" className="cursor-pointer rounded-full bg-white px-5 text-sm font-bold text-black">Join</button>
        </form>
        <div className="mt-4 min-h-0 flex-1 overflow-y-auto">
          {loading ? <p className="py-10 text-center text-sm text-white/50">Loading rooms...</p>
          : rooms.length === 0 ? <p className="py-10 text-center text-sm text-white/50">No rooms yet. Create one.</p>
          : rooms.map((r) => (
            <button key={r.id} type="button" onClick={() => go(r.code)}
              className={`flex w-full cursor-pointer items-center gap-3 rounded-xl px-3 py-3 text-left transition hover:bg-white/10 ${r.code === currentCode ? "bg-white/[0.07]" : ""}`}>
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-white/10"><Users size={18} /></span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-semibold">{r.name}{r.code === currentCode ? " · Current" : ""}</span>
                <span className="block truncate text-xs text-white/50">
                  {r.code}{r.lastTrack ? ` · ${r.lastTrack.trackName} — ${r.lastTrack.artistName}` : ""}
                </span>
              </span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
