/** Adds a missing scheme: http for "host:port" (local or private network), https for a public host such as "x.onrender.com". */
export function apiUrl(raw: string): string {
  const url = raw.trim().replace(/\/+$/, "");
  if (/^https?:\/\//.test(url)) return url;
  return `${/:\d+$/.test(url) ? "http" : "https"}://${url}`;
}
export const TWIGGY_API_URL = apiUrl(process.env.TWIGGY_API_URL || "http://localhost:3000");
