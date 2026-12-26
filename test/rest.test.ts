import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Server } from "node:http";

const dir = mkdtempSync(join(tmpdir(), "twiggy-test-"));
process.env.DB_PATH = join(dir, "test.db");

const { db, run } = await import("../src/db.js");
const { app } = await import("../src/server.js");

let server: Server;
let baseUrl: string;

async function req(method: string, path: string, body?: unknown, token?: string) {
  const headers: Record<string, string> = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers["content-type"] = "application/json";
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : null };
}

before(async () => {
  // Always-open fixture restaurants (open_from/open_to null => always open) so tests are time-independent.
  run("INSERT INTO restaurants VALUES(?,?,?,?,?,?,?,?,?,?)", "R1", "Spice Garden", "Bengaluru", "South Indian", 4.6, 12.97, 77.59, null, null, 1);
  run("INSERT INTO restaurants VALUES(?,?,?,?,?,?,?,?,?,?)", "R2", "Quick Bites", "Bengaluru", "North Indian", 3.8, 13.05, 77.65, null, null, 1);
  run("INSERT INTO restaurants VALUES(?,?,?,?,?,?,?,?,?,?)", "R3", "Closed Place", "Bengaluru", "South Indian", 4.9, 12.97, 77.59, null, null, 0);

  run("INSERT INTO dishes VALUES(?,?,?,?,?,?,?,?,?,?,?)", "D1", "R1", "Masala Dosa", "", "veg", 1, 2, "[]", 180, 12, 4.7);
  run("INSERT INTO dishes VALUES(?,?,?,?,?,?,?,?,?,?,?)", "D2", "R1", "Peanut Chutney Bowl", "", "veg", 0, 1, '["peanut"]', 120, 8, 4.2);
  run("INSERT INTO dishes VALUES(?,?,?,?,?,?,?,?,?,?,?)", "D3", "R1", "Spicy Chicken Fry", "", "nonveg", 0, 5, "[]", 320, 20, 4.9);
  run("INSERT INTO dishes VALUES(?,?,?,?,?,?,?,?,?,?,?)", "D4", "R2", "Mild Paneer Tikka", "", "veg", 0, 1, '["dairy"]', 250, 15, 4.5);
  run("INSERT INTO dishes VALUES(?,?,?,?,?,?,?,?,?,?,?)", "D5", "R1", "Unknown Allergen Curry", "", "veg", 0, 2, null, 200, 10, 4.0);
  run("INSERT INTO dishes VALUES(?,?,?,?,?,?,?,?,?,?,?)", "D6", "R3", "Ghost Dosa", "", "veg", 1, 1, "[]", 100, 5, 5.0);

  await new Promise<void>(resolve => {
    server = app.listen(0, () => {
      const addr = server.address();
      assert.ok(addr && typeof addr === "object");
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
});

after(async () => {
  await new Promise<void>(resolve => server.close(() => resolve()));
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("signup and login", () => {
  it("rejects short passwords, invalid profiles, and duplicate emails", async () => {
    const profile = { diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500 };

    const shortPw = await req("POST", "/api/signup", { email: "bad@example.com", password: "short", profile });
    assert.equal(shortPw.status, 400);

    const badProfile = await req("POST", "/api/signup", { email: "bad2@example.com", password: "password123", profile: { diet: "keto" } });
    assert.equal(badProfile.status, 400);

    const created = await req("POST", "/api/signup", { email: "Alice@Example.com", password: "password123", profile });
    assert.equal(created.status, 201);
    assert.equal(typeof created.json.token, "string");

    const dup = await req("POST", "/api/signup", { email: "alice@example.com", password: "password123", profile });
    assert.equal(dup.status, 400);
  });

  it("logs in case-insensitively and rejects bad credentials", async () => {
    const ok = await req("POST", "/api/login", { email: "ALICE@example.com", password: "password123" });
    assert.equal(ok.status, 200);
    assert.equal(typeof ok.json.token, "string");

    const wrongPw = await req("POST", "/api/login", { email: "alice@example.com", password: "wrongpassword" });
    assert.equal(wrongPw.status, 401);

    const unknown = await req("POST", "/api/login", { email: "nobody@example.com", password: "password123" });
    assert.equal(unknown.status, 401);
  });

  it("requires a valid bearer token on REST routes", async () => {
    for (const [m, p] of [
      ["GET", "/api/profile"],
      ["GET", "/api/restaurants"],
      ["GET", "/api/restaurants/R1/menu"],
      ["GET", "/api/cart"],
      ["GET", "/api/orders"],
    ] as const) {
      assert.equal((await req(m, p)).status, 401);
      assert.equal((await req(m, p, undefined, "not-a-real-token")).status, 401);
    }
  });
});

describe("REST routes and per-user isolation", () => {
  let tokenA: string;
  let tokenB: string;

  before(async () => {
    const a = await req("POST", "/api/signup", {
      email: "usera@example.com",
      password: "password123",
      profile: { diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 400 },
    });
    const b = await req("POST", "/api/signup", {
      email: "userb@example.com",
      password: "password123",
      profile: { diet: "nonveg", allergens: [], city: "Bengaluru", budget: 1000 },
    });
    assert.equal(a.status, 201);
    assert.equal(b.status, 201);
    tokenA = a.json.token;
    tokenB = b.json.token;
  });

  it("gets, patches, and replaces user profile without leaking to other users", async () => {
    const getA = await req("GET", "/api/profile", undefined, tokenA);
    assert.equal(getA.status, 200);
    assert.equal(getA.json.diet, "veg");
    assert.equal(getA.json.budget, 400);

    const patchA = await req("PATCH", "/api/profile", { budget: 600 }, tokenA);
    assert.equal(patchA.status, 200);
    assert.equal(patchA.json.budget, 600);
    assert.equal(patchA.json.diet, "veg");

    const badPatch = await req("PATCH", "/api/profile", { budget: -10 }, tokenA);
    assert.equal(badPatch.status, 400);

    const putA = await req("PUT", "/api/profile", { diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 400 }, tokenA);
    assert.equal(putA.status, 200);
    assert.equal(putA.json.budget, 400);

    const getB = await req("GET", "/api/profile", undefined, tokenB);
    assert.equal(getB.json.diet, "nonveg");
    assert.equal(getB.json.budget, 1000);
  });

  it("filters search results with all query parameters and hides unsafe/closed dishes", async () => {
    const allA = await req("GET", "/api/restaurants", undefined, tokenA);
    assert.equal(allA.status, 200);
    const idsA = allA.json.flatMap((r: any) => r.dishes.map((d: any) => d.dish_id));
    assert.ok(idsA.includes("D1"));
    assert.ok(idsA.includes("D4"));
    assert.ok(!idsA.includes("D2"), "peanut dish must be filtered out for user A");
    assert.ok(!idsA.includes("D3"), "nonveg dish must be filtered out for user A");
    assert.ok(!idsA.includes("D5"), "unknown allergen dish must be filtered out for user A");
    assert.ok(!idsA.includes("D6"), "closed restaurant must be excluded");

    const filtered = await req(
      "GET",
      "/api/restaurants?query=dosa&cuisine=South%20Indian&veg_only=true&max_price=200&min_rating=4.5&max_eta_min=60&min_spice=1&max_spice=3",
      undefined,
      tokenA,
    );
    assert.equal(filtered.status, 200);
    assert.deepEqual(filtered.json.map((r: any) => r.restaurant_id), ["R1"]);
    assert.deepEqual(filtered.json[0].dishes.map((d: any) => d.dish_id), ["D1"]);

    const highSpiceB = await req("GET", "/api/restaurants?min_spice=4&max_spice=5", undefined, tokenB);
    assert.equal(highSpiceB.status, 200);
    assert.deepEqual(highSpiceB.json[0].dishes.map((d: any) => d.dish_id), ["D3"]);

    const badFilter = await req("GET", "/api/restaurants?max_price=notanumber", undefined, tokenA);
    assert.equal(badFilter.status, 400);
  });

  it("returns per-user safe menu and 404 for unknown restaurant", async () => {
    const menuA = await req("GET", "/api/restaurants/R1/menu", undefined, tokenA);
    assert.equal(menuA.status, 200);
    assert.deepEqual(menuA.json.dishes.map((d: any) => d.dish_id), ["D1"]);

    const menuB = await req("GET", "/api/restaurants/R1/menu", undefined, tokenB);
    assert.equal(menuB.status, 200);
    assert.deepEqual(menuB.json.dishes.map((d: any) => d.dish_id).sort(), ["D1", "D2", "D3", "D5"]);

    const missing = await req("GET", "/api/restaurants/NOPE/menu", undefined, tokenA);
    assert.equal(missing.status, 404);
  });

  it("isolates carts, confirmations, orders, and cancellations across users", async () => {
    // User A adds safe dish D1, User B adds nonveg dish D3
    const addA = await req("PUT", "/api/cart/items/D1", { qty: 2 }, tokenA);
    assert.equal(addA.status, 200);
    assert.equal(addA.json.total, 360);

    const addB = await req("PUT", "/api/cart/items/D3", { qty: 1 }, tokenB);
    assert.equal(addB.status, 200);
    assert.equal(addB.json.total, 320);

    // User A cannot add unsafe dish
    const unsafeA = await req("PUT", "/api/cart/items/D2", { qty: 1 }, tokenA);
    assert.equal(unsafeA.status, 400);

    // Carts stay isolated
    assert.deepEqual((await req("GET", "/api/cart", undefined, tokenA)).json.items.map((i: any) => i.dish_id), ["D1"]);
    assert.deepEqual((await req("GET", "/api/cart", undefined, tokenB)).json.items.map((i: any) => i.dish_id), ["D3"]);

    // User A previews, then changes profile -> confirmation invalidated
    const stalePreview = await req("POST", "/api/orders/preview", {}, tokenA);
    assert.equal(stalePreview.status, 200);
    assert.ok(stalePreview.json.confirmation_id);
    await req("PATCH", "/api/profile", { budget: 500 }, tokenA);
    const stalePlace = await req("POST", "/api/orders", { confirmation_id: stalePreview.json.confirmation_id }, tokenA);
    assert.equal(stalePlace.status, 400);

    // User B previews and User A cannot steal B's confirmation id
    const prevB = await req("POST", "/api/orders/preview", {}, tokenB);
    assert.equal(prevB.status, 200);
    const steal = await req("POST", "/api/orders", { confirmation_id: prevB.json.confirmation_id }, tokenA);
    assert.equal(steal.status, 400);

    // User B places own order
    const orderB = await req("POST", "/api/orders", { confirmation_id: prevB.json.confirmation_id }, tokenB);
    assert.equal(orderB.status, 201);
    assert.equal(orderB.json.status, "PLACED");
    const orderIdB = orderB.json.order_id;

    // User A cannot list, track, or cancel B's order
    assert.equal((await req("GET", "/api/orders", undefined, tokenA)).json.orders.length, 0);
    assert.equal((await req("GET", `/api/orders/${orderIdB}`, undefined, tokenA)).status, 404);
    assert.equal((await req("POST", `/api/orders/${orderIdB}/cancel`, undefined, tokenA)).status, 404);

    // User B's order is still PLACED and B can list/track/cancel it
    const listB = await req("GET", "/api/orders", undefined, tokenB);
    assert.equal(listB.status, 200);
    assert.equal(listB.json.orders.length, 1);
    assert.equal(listB.json.orders[0].order_id, orderIdB);

    assert.equal((await req("GET", `/api/orders/${orderIdB}`, undefined, tokenB)).json.status, "PLACED");
    assert.equal((await req("POST", `/api/orders/${orderIdB}/cancel`, undefined, tokenB)).json.status, "CANCELLED");

    // Cart remove item and clear cart
    assert.equal((await req("DELETE", "/api/cart/items/D1", undefined, tokenA)).json.items.length, 0);
    await req("PUT", "/api/cart/items/D1", { qty: 1 }, tokenA);
    assert.equal((await req("DELETE", "/api/cart", undefined, tokenA)).json.total, 0);
  });
});
