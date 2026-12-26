import { NextResponse } from "next/server";
import { getToken, TWIGGY_API_URL } from "@/lib/session";

export async function GET() {
  const token = await getToken();
  if (!token) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  const upstream = await fetch(`${TWIGGY_API_URL}/api/profile`, {
    headers: { Authorization: `Bearer ${token}` },
    cache: "no-store",
  });
  if (!upstream.ok) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  const profile = await upstream.json();
  return NextResponse.json({ profile });
}
