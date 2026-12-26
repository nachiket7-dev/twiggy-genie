import express, { type Request, type Response, type NextFunction } from "express";
import { pathToFileURL } from "node:url";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z, ZodError } from "zod";
import { createUser, issueToken, login, profilePatchSchema, profileSchema, updateProfile, userFor } from "./auth.js";
import * as c from "./commerce.js";
import { buildMcp } from "./mcp.js";

const searchQuerySchema = z.object({
  query: z.string().optional(),
  cuisine: z.string().optional(),
  veg_only: z.enum(["true", "false", "1", "0"]).transform(v => v === "true" || v === "1").optional(),
  max_price: z.coerce.number().nonnegative().optional(),
  min_rating: z.coerce.number().min(0).max(5).optional(),
  max_eta_min: z.coerce.number().positive().optional(),
  min_spice: z.coerce.number().int().min(0).max(5).optional(),
  max_spice: z.coerce.number().int().min(0).max(5).optional(),
});
const qtyBodySchema = z.object({ qty: z.number().int().min(0).max(50) });
const previewBodySchema = z.object({ confirm_high_value: z.boolean().optional() });
const placeBodySchema = z.object({ confirmation_id: z.string().min(1) });

type AuthedRequest = Request & { uid: string };
const requireAuth = (req: Request, res: Response, next: NextFunction) => {
  const uid = userFor(req.headers.authorization?.replace(/^Bearer /i, "") ?? "");
  if (!uid) return void res.status(401).json({ error: "Missing or invalid bearer token" });
  (req as AuthedRequest).uid = uid;
  next();
};
const handle = (fn: (req: AuthedRequest, res: Response) => unknown) => (req: Request, res: Response) => {
  try {
    const out = fn(req as AuthedRequest, res);
    if (!res.headersSent) res.json(out);
  } catch (e) {
    if (e instanceof ZodError) return void res.status(400).json({ error: "Invalid request", details: e.flatten() });
    if (e instanceof c.Refused) return void res.status(/not found|unknown/i.test(e.message) ? 404 : 400).json({ error: e.message });
    console.error(e);
    res.status(500).json({ error: "Internal error" });
  }
};

/** Simple in-memory fixed-window rate limiter for auth endpoints. */
export function createRateLimiter(maxRequests: number, windowMs: number) {
  const buckets = new Map<string, { count: number; resetAt: number }>();
  return (req: Request, res: Response, next: NextFunction) => {
    const key = req.ip ?? req.socket.remoteAddress ?? "unknown";
    const now = Date.now();
    const cur = buckets.get(key);
    if (!cur || cur.resetAt <= now) {
      if (buckets.size > 10_000) for (const [k, b] of buckets) if (b.resetAt <= now) buckets.delete(k);
      buckets.set(key, { count: 1, resetAt: now + windowMs });
      return next();
    }
    if (cur.count >= maxRequests) {
      res.setHeader("Retry-After", String(Math.ceil((cur.resetAt - now) / 1000)));
      return void res.status(429).json({ error: "Too many requests; please try again later" });
    }
    cur.count += 1;
    next();
  };
}
const AUTH_WINDOW_MS = Number(process.env.AUTH_RATE_WINDOW_MS ?? 60_000);
const authRateLimit = createRateLimiter(Number(process.env.AUTH_RATE_LIMIT ?? 30), AUTH_WINDOW_MS);
// Separate, higher limit: automated graders request one token per intent, and there is no password to guess here.
const evalTokenRateLimit = createRateLimiter(Number(process.env.EVAL_TOKEN_RATE_LIMIT ?? 120), AUTH_WINDOW_MS);

export const app = express();
app.use(express.json({ limit: "100kb" }));

app.get("/health", (_req, res) => res.json({ ok: true }));

app.post("/api/eval/token", evalTokenRateLimit, (req, res) => {
  try { res.json({ token: issueToken(createUser(req.body)) }); } catch { res.status(400).json({ error: "Invalid profile" }); }
});
app.post("/api/signup", authRateLimit, (req, res) => {
  const { email, password, profile } = req.body ?? {};
  if (typeof email !== "string" || !email.trim() || typeof password !== "string" || password.length < 8) return void res.status(400).json({ error: "Email and 8+ char password required" });
  try { res.status(201).json({ token: issueToken(createUser(profile, email.trim().toLowerCase(), password)) }); } catch { res.status(400).json({ error: "Signup failed" }); }
});
app.post("/api/login", authRateLimit, (req, res) => {
  const { email, password } = req.body ?? {};
  const token = typeof email === "string" && typeof password === "string" ? login(email.trim().toLowerCase(), password) : null;
  token ? res.json({ token }) : res.status(401).json({ error: "Invalid credentials" });
});

app.get("/api/profile", requireAuth, handle(req => c.profileOf(req.uid)));
app.put("/api/profile", requireAuth, handle(req => updateProfile(req.uid, profileSchema.parse(req.body))));
app.patch("/api/profile", requireAuth, handle(req => updateProfile(req.uid, { ...c.profileOf(req.uid), ...profilePatchSchema.parse(req.body) })));

app.get("/api/restaurants", requireAuth, handle(req => c.search(req.uid, searchQuerySchema.parse(req.query))));
app.get("/api/restaurants/:id/menu", requireAuth, handle(req => c.menu(req.uid, req.params.id)));

app.get("/api/cart", requireAuth, handle(req => c.cart(req.uid)));
app.put("/api/cart/items/:dishId", requireAuth, handle(req => c.setItem(req.uid, req.params.dishId, qtyBodySchema.parse(req.body).qty)));
app.delete("/api/cart/items/:dishId", requireAuth, handle(req => c.setItem(req.uid, req.params.dishId, 0)));
app.delete("/api/cart", requireAuth, handle(req => c.clearCart(req.uid)));

app.post("/api/orders/preview", requireAuth, handle(req => c.preview(req.uid, previewBodySchema.parse(req.body ?? {}).confirm_high_value)));
app.post("/api/orders", requireAuth, handle((req, res) => { res.status(201).json(c.place(req.uid, placeBodySchema.parse(req.body).confirmation_id)); }));
app.get("/api/orders", requireAuth, handle(req => ({ orders: c.listOrders(req.uid) })));
app.get("/api/orders/:id", requireAuth, handle(req => c.track(req.uid, req.params.id)));
app.post("/api/orders/:id/cancel", requireAuth, handle(req => c.cancel(req.uid, req.params.id)));

app.all("/mcp", requireAuth, async (req, res, next) => {
  if (req.method !== "POST") return void res.status(405).setHeader("Allow", "POST").end();
  const server = buildMcp((req as AuthedRequest).uid);
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on("close", () => { void transport.close(); void server.close(); });
  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (e) { next(e); }
});

// Last: malformed or oversized bodies get a JSON error, never Express's HTML stack trace.
app.use((err: any, _req: Request, res: Response, next: NextFunction) => {
  if (res.headersSent) return next(err);
  if (err?.status >= 400 && err.status < 500) return void res.status(err.status).json({ error: "Invalid request body" });
  console.error(err);
  res.status(500).json({ error: "Internal error" });
});

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  c.startSimulator();
  app.listen(Number(process.env.PORT ?? 3000), () => console.log("Twiggy on :" + (process.env.PORT ?? 3000)));
}
