import { createHash } from "node:crypto";

const LIMIT = Number(process.env.CHAT_RATE_LIMIT ?? 20);
const WINDOW_MS = 60_000;
const buckets = new Map<string, { count: number; resetAt: number }>();

/** Per-user chat limit, so one account on a public deployment cannot run up the LLM bill. Returns seconds to wait, or 0. */
export function chatWait(token: string): number {
  const key = createHash("sha256").update(token).digest("hex");
  const now = Date.now();
  if (buckets.size > 10_000) for (const [k, b] of buckets) if (b.resetAt <= now) buckets.delete(k);
  const cur = buckets.get(key);
  if (!cur || cur.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + WINDOW_MS });
    return 0;
  }
  if (cur.count >= LIMIT) return Math.ceil((cur.resetAt - now) / 1000);
  cur.count += 1;
  return 0;
}
