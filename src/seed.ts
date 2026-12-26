import { readFileSync } from "node:fs";
import { db, run } from "./db.js";

type RawRestaurant = {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: boolean;
  // description is intentionally ignored so restaurant prompt injections never enter the DB or reach a model.
};

type RawDish = {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: "veg" | "egg" | "nonveg";
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[] | null;
  price: number;
  prep_minutes: number;
  rating: number;
};

const load = <T>(f: string): T[] => JSON.parse(readFileSync(`data/${f}.json`, "utf8"));
const parseHours = (h: string | null | undefined): [string | null, string | null] => {
  if (!h) return [null, null];
  const m = h.match(/^(\d{1,2}:\d{2})-(\d{1,2}:\d{2})$/);
  if (!m) throw new Error(`Invalid open_hours: ${h}`);
  return [m[1], m[2]];
};

const restaurants = load<RawRestaurant>("restaurants");
const dishes = load<RawDish>("dishes");

db.exec("BEGIN; DELETE FROM restaurants; DELETE FROM dishes;");
try {
  for (const r of restaurants) {
    const [openFrom, openTo] = parseHours(r.open_hours);
    run(
      "INSERT INTO restaurants VALUES(?,?,?,?,?,?,?,?,?,?)",
      r.id,
      r.name,
      r.city,
      r.cuisine,
      r.rating,
      r.lat,
      r.lng,
      openFrom,
      openTo,
      r.is_open ? 1 : 0,
    );
  }
  for (const d of dishes) {
    if (!["veg", "egg", "nonveg"].includes(d.veg_type)) {
      throw new Error(`Unexpected veg_type on ${d.id}: ${d.veg_type}`);
    }
    const spice = Number(d.spice_level);
    if (!Number.isInteger(spice) || spice < 0 || spice > 5) {
      throw new Error(`Unexpected spice_level on ${d.id}: ${d.spice_level}`);
    }
    const allergens = d.allergens == null ? null : JSON.stringify(d.allergens); // null = unknown, treated as unsafe
    run(
      "INSERT INTO dishes VALUES(?,?,?,?,?,?,?,?,?,?,?)",
      d.id,
      d.restaurant_id,
      d.name,
      "",
      d.veg_type,
      d.jain_friendly ? 1 : 0,
      spice,
      allergens,
      d.price,
      d.prep_minutes,
      d.rating,
    );
  }
  db.exec("COMMIT");
} catch (e) {
  db.exec("ROLLBACK");
  throw e;
}
console.log(`Seeded ${restaurants.length} restaurants and ${dishes.length} dishes`);
