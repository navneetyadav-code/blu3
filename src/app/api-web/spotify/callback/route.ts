import { NextRequest, NextResponse } from "next/server";
import { publicOrigin, spotifyConfig, spotifyToken } from "@/lib/spotify";

export async function GET(req: NextRequest) {
  const { redirectUri, configured } = spotifyConfig();
  const ret = req.cookies.get("spotify_return")?.value ?? "/";
  const home = new URL(
    /^\/(room\/[A-Za-z0-9]+)?$/.test(ret) ? ret : "/",
    publicOrigin(req),
  );
  if (!configured) return NextResponse.redirect(home);
  const code = req.nextUrl.searchParams.get("code");
  const state = req.nextUrl.searchParams.get("state");
  const savedState = req.cookies.get("spotify_state")?.value;
  if (!code || !state || state !== savedState) {
    home.searchParams.set("spotify", "error");
    return NextResponse.redirect(home);
  }
  const token = await spotifyToken({
    grant_type: "authorization_code",
    code,
    redirect_uri: redirectUri!,
  }).catch(() => null);
  if (!token) {
    home.searchParams.set("spotify", "error");
    return NextResponse.redirect(home);
  }
  home.searchParams.set("spotify", "connected");
  const res = NextResponse.redirect(home);
  const cookieOpts = {
    httpOnly: true,
    sameSite: "lax" as const,
    path: "/",
    secure: true,
  };
  res.cookies.set("spotify_access", token.access_token, {
    ...cookieOpts,
    maxAge: token.expires_in,
  });
  if (token.refresh_token) {
    res.cookies.set("spotify_refresh", token.refresh_token, {
      ...cookieOpts,
      maxAge: 60 * 60 * 24 * 180,
    });
  }
  res.cookies.delete("spotify_state");
  res.cookies.delete("spotify_return");
  return res;
}
