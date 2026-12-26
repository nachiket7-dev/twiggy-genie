import { NextResponse } from "next/server";
import { setTokenCookie, TWIGGY_API_URL } from "@/lib/session";

export async function POST(req: Request) {
  const body = await req.json();
  const upstream = await fetch(`${TWIGGY_API_URL}/api/signup`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await upstream.json();
  if (!upstream.ok || !data?.token) {
    return NextResponse.json({ error: data?.error ?? "Signup failed" }, { status: upstream.status });
  }
  await setTokenCookie(data.token);
  return NextResponse.json({ ok: true }, { status: 201 });
}
