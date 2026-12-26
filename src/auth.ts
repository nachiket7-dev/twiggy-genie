import { createHash, randomBytes, randomUUID, scryptSync, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { get, run } from "./db.js";
import { type Profile } from "./guard.js";
export const profileSchema = z.object({ diet: z.enum(["veg", "jain", "eggetarian", "nonveg"]), allergens: z.array(z.string()), city: z.string().min(1), budget: z.number().positive().optional(), address: z.string().optional(), lat: z.number().optional(), lng: z.number().optional() });
export const profilePatchSchema = profileSchema.partial();
export function updateProfile(uid: string, next: Profile) {
  const parsed = profileSchema.parse(next);
  run("UPDATE users SET profile=? WHERE id=?", JSON.stringify(parsed), uid);
  return parsed;
}
export const TOKEN_TTL_MS = Number(process.env.TOKEN_TTL_MS ?? 7 * 24 * 60 * 60 * 1000);
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
export function issueToken(uid: string, ttlMs = TOKEN_TTL_MS) {
  const t = randomBytes(32).toString("hex");
  run("INSERT INTO tokens(hash,user_id,expires) VALUES(?,?,?)", sha(t), uid, Date.now() + ttlMs);
  return t;
}
export function userFor(t: string) {
  if (!t) return undefined;
  const row = get("SELECT user_id, expires FROM tokens WHERE hash=?", sha(t));
  if (!row) return undefined;
  if (row.expires != null && row.expires <= Date.now()) {
    run("DELETE FROM tokens WHERE hash=?", sha(t));
    return undefined;
  }
  return row.user_id as string;
}
export function createUser(profile: unknown, email: string | null = null, password?: string) {
  const id = randomUUID(), salt = randomBytes(16).toString("hex");
  const pw = password ? `${salt}:${scryptSync(password, salt, 32).toString("hex")}` : null;
  run("INSERT INTO users VALUES(?,?,?,?)", id, email, pw, JSON.stringify(profileSchema.parse(profile)));
  return id;
}
export function login(email: string, password: string) {
  const u = get("SELECT * FROM users WHERE email=?", email);
  if (!u?.password) return null;
  const [salt, hash] = u.password.split(":");
  return timingSafeEqual(scryptSync(password, salt, 32), Buffer.from(hash, "hex")) ? issueToken(u.id) : null;
}
