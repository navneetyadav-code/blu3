import { NextRequest, NextResponse } from "next/server";
import { randomBytes } from "crypto";
import { SPOTIFY_SCOPES, spotifyConfig } from "@/lib/spotify";

export async function GET(req: NextRequest) {
  const { clientId, redirectUri, configured } = spotifyConfig();
  if (!configured) {
    return NextResponse.json(
      {
        error:
          "Spotify connect setup pending: SPOTIFY_CLIENT_ID, SPOTIFY_CLIENT_SECRET aur SPOTIFY_REDIRECT_URI env set karna hai (Spotify developer app se).",
      },
      { status: 501 },
    );
  }
  const state = randomBytes(16).toString("hex");
  const url = new URL("https://accounts.spotify.com/authorize");
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", clientId!);
  url.searchParams.set("scope", SPOTIFY_SCOPES);
  url.searchParams.set("redirect_uri", redirectUri!);
  url.searchParams.set("state", state);
  const res = NextResponse.redirect(url);
  const ret = req.nextUrl.searchParams.get("return") ?? "";
  if (/^\/(room\/[A-Za-z0-9]+)?$/.test(ret)) {
    res.cookies.set("spotify_return", ret || "/", {
      httpOnly: true, sameSite: "lax", path: "/", maxAge: 600,
    });
  }
  res.cookies.set("spotify_state", state, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: 600,
  });
  return res;
}
