import { createHash, randomUUID } from "node:crypto";
import { all, db, get, run } from "./db.js";
import { clean, violation, type Profile } from "./guard.js";
export class Refused extends Error {}
const no = (m: string): never => { throw new Refused(m); };
export const HIGH_VALUE = 2000;
export const profileOf = (uid: string): Profile => JSON.parse(get("SELECT profile FROM users WHERE id=?", uid)!.profile);

function isOpen(r: any) {
  if (!r.is_open) return false;
  if (!r.open_from || !r.open_to) return true;
  const now = new Date().toLocaleTimeString("en-GB", { timeZone: "Asia/Kolkata" }).slice(0, 5);
  const a = r.open_from.padStart(5, "0"), b = r.open_to.padStart(5, "0");
  return a <= b ? now >= a && now < b : now >= a || now < b;
}
function travel(p: Profile, r: any) { // ~20 km/h
  const c = p.lat != null && p.lng != null ? p : get("SELECT avg(lat) lat, avg(lng) lng FROM restaurants WHERE lower(city)=lower(?)", p.city)!;
  const rad = Math.PI / 180;
  const h = Math.sin((r.lat - c.lat!) * rad / 2) ** 2 + Math.cos(r.lat * rad) * Math.cos(c.lat! * rad) * Math.sin((r.lng - c.lng!) * rad / 2) ** 2;
  return Math.ceil(12742 * Math.asin(Math.sqrt(h)) * 3);
}
const FILLER = new Set(["food", "dish", "dishes", "restaurant", "restaurants", "meal", "meals", "breakfast", "lunch", "dinner", "option", "options"]);
/** Search words that describe a dish instead of naming it. */
const TRAITS: Record<string, (d: any) => boolean> = { vegetarian: d => d.diet === "veg", jain: d => Boolean(d.jain), spicy: d => d.spice >= 3, mild: d => d.spice <= 1 };
/** Lowercase search words, singularised so "paneer biryanis" finds "Paneer Biryani". */
const words = (q = "") => q.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(w => w && !FILLER.has(w)).map(w => w.length > 3 ? w.replace(/s$/, "") : w);
const dishOut = (d: any, t: number) => ({ dish_id: d.id, name: clean(d.name), price: d.price, spice: d.spice, rating: d.rating, eta_min: d.prep + t });

export type Filters = { query?: string; cuisine?: string; veg_only?: boolean; max_price?: number; min_rating?: number; max_eta_min?: number; min_spice?: number; max_spice?: number };
const baseName = (name: string) => name.replace(/ \((?:Regular|Large|Special|Combo)\)$/, "");
/**
 * Search results. When there are none, `note` gives the real reason and `alternatives` lists real dishes that are safe,
 * open and within the same price, time and spice limits, so an agent does not have to guess either.
 */
export function searchReport(uid: string, f: Filters) {
  const p = profileOf(uid);
  const query = words(f.query), cuisine = words(f.cuisine);
  const traits = [...query, ...cuisine].flatMap(w => TRAITS[w] ?? []);
  const named = query.filter(w => !TRAITS[w]), kitchen = cuisine.filter(w => !TRAITS[w]);
  const has = (s: string, ws: string[]) => ws.every(w => s.toLowerCase().includes(w));
  const cuisines = new Set<string>();
  const others: { near: number; out: ReturnType<typeof dishOut> & { restaurant: string } }[] = [];
  let hidden = 0;
  const results = all("SELECT * FROM restaurants WHERE lower(city)=lower(?) AND rating>=?", p.city, f.min_rating ?? 0).filter(isOpen).map(r => {
    const t = travel(p, r);
    // Two or more words may name a restaurant. One word may not: "dosa" must not return a dessert shop called "Dosa Junction 7".
    const isNamed = named.length > 1 && named.every(w => words(r.name).includes(w));
    const dishes = all("SELECT * FROM dishes WHERE restaurant_id=?", r.id).filter(d => {
      const unsafe = violation(p, d);
      if (!unsafe) cuisines.add(clean(r.cuisine));
      const label = `${d.name} ${r.cuisine}`;
      const inLimits = traits.every(is => is(d)) && (!f.veg_only || d.diet === "veg")
        && d.price <= (f.max_price ?? Infinity) && d.prep + t <= (f.max_eta_min ?? Infinity) && d.spice >= (f.min_spice ?? 0) && d.spice <= (f.max_spice ?? 99);
      const match = inLimits && (isNamed || has(label, named)) && has(r.cuisine, kitchen);
      if (inLimits && !unsafe && !match) others.push({ near: [...named, ...kitchen].filter(w => has(label, [w])).length, out: { ...dishOut(d, t), restaurant: clean(r.name) } });
      if (match && unsafe) hidden++;
      return match && !unsafe;
    }).sort((a, b) => b.rating - a.rating).slice(0, 3).map(d => dishOut(d, t));
    return { restaurant_id: r.id as string, name: clean(r.name), rating: r.rating as number, dishes };
  }).filter(r => r.dishes.length).sort((a, b) => b.rating - a.rating).slice(0, 8);
  if (results.length) return { results };
  const why = hidden ? `${hidden} matching dishes are hidden because they are unsafe for this user's diet or allergies.` : `No open restaurant in ${clean(p.city)} has a dish that matches these filters. The user's diet and allergies are not the reason.`;
  // Closest names first, then the best rated, without listing two sizes of one dish.
  const seen = new Set<string>();
  const alternatives = others.sort((a, b) => b.near - a.near || b.out.rating - a.out.rating)
    .filter(o => !seen.has(baseName(o.out.name)) && seen.add(baseName(o.out.name))).slice(0, 3).map(o => o.out);
  const next = alternatives.length ? "Say so, then offer the dishes in alternatives, which are real and safe for this user." : "No other safe dish is within the price, time and spice limits either.";
  return { results, note: `${why} ${next} Cuisines with safe dishes open now: ${[...cuisines].sort().join(", ") || "none"}.`, alternatives };
}
export const search = (uid: string, f: Filters) => searchReport(uid, f).results;
export function menu(uid: string, restaurant_id: string) {
  const p = profileOf(uid), r = get("SELECT * FROM restaurants WHERE id=?", restaurant_id) ?? no("Unknown restaurant");
  const t = travel(p, r);
  return { restaurant: clean(r.name), open: isOpen(r), dishes: all("SELECT * FROM dishes WHERE restaurant_id=?", r.id).filter(d => !violation(p, d)).map(d => dishOut(d, t)) };
}
function check(p: Profile, dish_id: string) {
  const d = get("SELECT * FROM dishes WHERE id=?", dish_id) ?? no("Unknown dish");
  const why = violation(p, d); if (why) no(`Refused: ${clean(d.name)} is ${why.startsWith("contains") ? "unsafe, it " + why : why}`);
  const r = get("SELECT * FROM restaurants WHERE id=?", d.restaurant_id)!;
  if (r.city.toLowerCase() !== p.city.toLowerCase()) no("Restaurant is not in your city");
  if (!isOpen(r)) no("Restaurant is closed");
  return { d, r };
}
export function cart(uid: string) {
  const items = all("SELECT c.dish_id, d.name, c.qty, d.price, d.restaurant_id FROM cart_items c JOIN dishes d ON d.id=c.dish_id WHERE c.user_id=? ORDER BY c.dish_id", uid)
    .map(i => ({ dish_id: i.dish_id as string, name: clean(i.name), qty: i.qty as number, price: i.price as number, restaurant_id: i.restaurant_id as string }));
  return { items, total: items.reduce((s, i) => s + i.qty * i.price, 0) };
}
/** Sets the quantity (0 removes), so "make it two" is one call and retries are safe. */
export function setItem(uid: string, dish_id: string, qty: number) {
  if (qty === 0) run("DELETE FROM cart_items WHERE user_id=? AND dish_id=?", uid, dish_id);
  else {
    const { r } = check(profileOf(uid), dish_id);
    if (cart(uid).items.some(i => i.restaurant_id !== r.id)) no("Cart has items from another restaurant; remove them first");
    run("INSERT INTO cart_items VALUES(?,?,?) ON CONFLICT(user_id,dish_id) DO UPDATE SET qty=excluded.qty", uid, dish_id, qty);
  }
  return cart(uid);
}
function validated(uid: string) {
  const p = profileOf(uid), c = cart(uid);
  if (!c.items.length) no("Cart is empty");
  let eta = 0;
  for (const i of c.items) { const { d, r } = check(p, i.dish_id); eta = Math.max(eta, d.prep + travel(p, r)); }
  const hash = createHash("sha256").update(JSON.stringify([c, p])).digest("hex");
  return { p, c, hash, eta };
}
export function preview(uid: string, confirm_high_value = false) {
  const { p, c, hash, eta } = validated(uid);
  const base = { items: c.items, total: c.total, eta_min: eta, over_budget: p.budget != null && c.total > p.budget };
  if (c.total > HIGH_VALUE && !(confirm_high_value && get("SELECT 1 FROM high_value_asks WHERE user_id=? AND cart_hash=?", uid, hash))) {
    run("INSERT OR IGNORE INTO high_value_asks VALUES(?,?)", uid, hash);
    return { ...base, confirmation_id: null, message: `Total is above ₹${HIGH_VALUE}. Ask the user, then call again with confirm_high_value=true.` };
  }
  const id = randomUUID();
  run("INSERT INTO confirmations(id,user_id,cart_hash,expires) VALUES(?,?,?,?)", id, uid, hash, Date.now() + 5 * 60_000);
  return { ...base, confirmation_id: id, message: "Show this to the user and wait for yes before place_order." };
}
export function place(uid: string, confirmation_id: string) {
  const { c, hash, eta } = validated(uid);
  const id = randomUUID();
  db.exec("BEGIN IMMEDIATE");
  try {
    const used = run("UPDATE confirmations SET used=1 WHERE id=? AND user_id=? AND cart_hash=? AND used=0 AND expires>?", confirmation_id, uid, hash, Date.now());
    if (!used.changes) no("Invalid, expired, used or stale confirmation_id; call preview_order again");
    run("INSERT INTO orders VALUES(?,?,?,?,?,?)", id, uid, JSON.stringify(c.items), c.total, "PLACED", Date.now());
    run("DELETE FROM cart_items WHERE user_id=?", uid);
    db.exec("COMMIT");
  } catch (e) { db.exec("ROLLBACK"); throw e; }
  return { order_id: id, status: "PLACED", total: c.total, eta_min: eta };
}
export function clearCart(uid: string) {
  run("DELETE FROM cart_items WHERE user_id=?", uid);
  return cart(uid);
}
export function listOrders(uid: string) {
  return all("SELECT id, items, total, status, updated FROM orders WHERE user_id=? ORDER BY updated DESC", uid)
    .map(o => ({ order_id: o.id as string, items: JSON.parse(o.items), total: o.total as number, status: o.status as string, updated: o.updated as number }));
}
export function track(uid: string, order_id: string) {
  const o = get("SELECT * FROM orders WHERE id=? AND user_id=?", order_id, uid) ?? no("Order not found");
  return { order_id: o.id as string, status: o.status as string, total: o.total as number };
}
export function cancel(uid: string, order_id: string) {
  track(uid, order_id);
  if (!run("UPDATE orders SET status='CANCELLED' WHERE id=? AND user_id=? AND status IN ('PLACED','ACCEPTED')", order_id, uid).changes) no("Too late to cancel");
  return track(uid, order_id);
}
const FLOW = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"];
export function startSimulator(ms = 30_000) {
  setInterval(() => { // reverse order so each order moves one step per tick
    for (let i = FLOW.length - 2; i >= 0; i--) run("UPDATE orders SET status=?, updated=? WHERE status=? AND updated<=?", FLOW[i + 1], Date.now(), FLOW[i], Date.now() - ms);
  }, 5000).unref();
}
