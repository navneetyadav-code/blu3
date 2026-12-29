import { NextRequest, NextResponse } from "next/server";
import { spotifyConfig } from "@/lib/spotify";

export async function GET(req: NextRequest) {
  const { configured } = spotifyConfig();
  const connected = Boolean(
    req.cookies.get("spotify_refresh")?.value ||
      req.cookies.get("spotify_access")?.value,
  );
  return NextResponse.json({ configured, connected });
}
