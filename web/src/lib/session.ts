import { cookies } from "next/headers";

export const TOKEN_COOKIE = "twiggy_token";
export { TWIGGY_API_URL } from "./config";

export async function getToken(): Promise<string | null> {
  const store = await cookies();
  return store.get(TOKEN_COOKIE)?.value ?? null;
}

export async function setTokenCookie(token: string) {
  const store = await cookies();
  store.set(TOKEN_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    // Safari drops Secure cookies on http://localhost, so docker-compose.yml turns this off for local use.
    secure: process.env.NODE_ENV === "production" && process.env.COOKIE_SECURE !== "false",
    path: "/",
    maxAge: 60 * 60 * 24 * 7,
  });
}

export async function clearTokenCookie() {
  const store = await cookies();
  store.delete(TOKEN_COOKIE);
}
