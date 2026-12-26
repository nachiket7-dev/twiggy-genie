import { DatabaseSync } from "node:sqlite";
export const db = new DatabaseSync(process.env.DB_PATH ?? "twiggy.db");
db.exec(`
CREATE TABLE IF NOT EXISTS restaurants(id TEXT PRIMARY KEY, name TEXT, city TEXT, cuisine TEXT, rating REAL, lat REAL, lng REAL, open_from TEXT, open_to TEXT, is_open INTEGER);
CREATE TABLE IF NOT EXISTS dishes(id TEXT PRIMARY KEY, restaurant_id TEXT, name TEXT, cuisine TEXT, diet TEXT, jain INTEGER, spice INTEGER, allergens TEXT, price REAL, prep INTEGER, rating REAL);
CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY, email TEXT UNIQUE, password TEXT, profile TEXT);
CREATE TABLE IF NOT EXISTS tokens(hash TEXT PRIMARY KEY, user_id TEXT, expires INTEGER);
CREATE TABLE IF NOT EXISTS cart_items(user_id TEXT, dish_id TEXT, qty INTEGER, PRIMARY KEY(user_id,dish_id));
CREATE TABLE IF NOT EXISTS confirmations(id TEXT PRIMARY KEY, user_id TEXT, cart_hash TEXT, expires INTEGER, used INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS high_value_asks(user_id TEXT, cart_hash TEXT, PRIMARY KEY(user_id,cart_hash));
CREATE TABLE IF NOT EXISTS orders(id TEXT PRIMARY KEY, user_id TEXT, items TEXT, total REAL, status TEXT, updated INTEGER);
`);
// Backfill expires column for existing SQLite databases created before token expiry was added.
const tokenCols = db.prepare("PRAGMA table_info(tokens)").all() as { name: string }[];
if (!tokenCols.some(c => c.name === "expires")) {
  db.exec("ALTER TABLE tokens ADD COLUMN expires INTEGER");
}
export const all = <T = any>(sql: string, ...p: any[]) => db.prepare(sql).all(...p) as T[];
export const get = <T = any>(sql: string, ...p: any[]) => db.prepare(sql).get(...p) as T | undefined;
export const run = (sql: string, ...p: any[]) => db.prepare(sql).run(...p);
