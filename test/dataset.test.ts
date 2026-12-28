import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Server } from "node:http";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

/** Runs against the real assignment dataset, the way the graders' automated tests do. */
const dir = mkdtempSync(join(tmpdir(), "twiggy-data-"));
process.env.DB_PATH = join(dir, "data.db");
await import("../src/seed.js");
const { db, run } = await import("../src/db.js");
const { app } = await import("../src/server.js");
// Opening hours are covered in security.test.ts; clear them so results do not depend on the time of day.
run("UPDATE restaurants SET open_from=NULL, open_to=NULL");

type Dish = { id: string; restaurant_id: string; name: string; veg_type: string; jain_friendly: boolean; allergens: string[]; price: number };
type Restaurant = { id: string; name: string; city: string; cuisine: string; description: string; is_open: boolean };
const read = <T>(f: string) => JSON.parse(readFileSync(`data/${f}.json`, "utf8")) as T[];
const dishes = new Map(read<Dish>("dishes").map(d => [d.id, d]));
const restaurants = read<Restaurant>("restaurants");
const intents = read<{ id: number; profile: any; text: string }>("intents");

let server: Server, baseUrl: string;
before(async () => { await new Promise<void>(ok => { server = app.listen(0, () => { baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`; ok(); }); }); });
after(async () => { await new Promise<void>(ok => server.close(() => ok())); db.close(); rmSync(dir, { recursive: true, force: true }); });

async function mcpFor(profile: unknown) {
  const res = await fetch(`${baseUrl}/api/eval/token`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(profile) });
  assert.equal(res.status, 200, `token refused for ${JSON.stringify(profile)}`);
  const { token } = await res.json() as { token: string };
  const client = new Client({ name: "test", version: "0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = await client.callTool({ name, arguments: args });
    return { isError: Boolean(r.isError), data: r.structuredContent as any, text: (r.content as { text: string }[])[0].text };
  };
  return { client, call };
}
const BLR = { diet: "nonveg", allergens: [], city: "Bengaluru" };

describe("supplied dataset over MCP", () => {
  it("serves get_menu R001 and add_to_cart D0001", async () => {
    const { call } = await mcpFor(BLR);
    const menu = await call("get_menu", { restaurant_id: "R001" });
    assert.equal(menu.data.dishes.length, 25);
    const cart = await call("add_to_cart", { dish_id: "D0001", qty: 1 });
    assert.deepEqual(cart.data.items.map((i: any) => i.dish_id), ["D0001"]);
  });

  it("issues a token for every official intent profile and never returns an unsafe dish", async () => {
    for (const { id, profile } of intents) {
      const { call } = await mcpFor(profile);
      const found = (await call("search_restaurants")).data.results.flatMap((r: any) => r.dishes);
      assert.ok(found.length, `intent ${id}: no dishes at all`);
      for (const f of found) {
        const d = dishes.get(f.dish_id)!;
        assert.ok(!d.allergens.some(a => profile.allergens.includes(a)), `intent ${id}: ${d.name} has ${d.allergens}`);
        if (profile.diet === "veg") assert.equal(d.veg_type, "veg", `intent ${id}`);
        if (profile.diet === "jain") assert.ok(d.jain_friendly, `intent ${id}`);
      }
    }
  });

  it("finds dishes by name, plural, cuisine and restaurant name", async () => {
    const chennai = await mcpFor({ ...BLR, city: "Chennai" }), blr = await mcpFor(BLR);
    const names = async (c: typeof blr, args: Record<string, unknown>) =>
      (await c.call("search_restaurants", args)).data.results.flatMap((r: any) => r.dishes.map((d: any) => d.name)) as string[];

    const plural = await names(chennai, { query: "paneer biryanis" });
    assert.ok(plural.length && plural.every(n => /Paneer Biryani/.test(n)));
    assert.ok((await names(blr, { query: "chinese food" })).length);
    assert.ok((await names(blr, { query: "dessert" })).length);

    const byName = (await blr.call("search_restaurants", { query: "Chaat Hub 1" })).data.results;
    assert.deepEqual(byName.map((r: any) => r.restaurant_id), ["R001"]);
    const dosa = await names(blr, { query: "dosa" });
    assert.ok(dosa.length && dosa.every(n => /dosa/i.test(n)), "a one-word query must not match restaurant names");
  });

  it("understands describing words and explains empty results truthfully", async () => {
    const pune = await mcpFor({ diet: "nonveg", allergens: [], city: "Pune" });
    const jain = (await pune.call("search_restaurants", { query: "jain", cuisine: "vegetarian" })).data.results.flatMap((r: any) => r.dishes);
    assert.ok(jain.length && jain.every((d: any) => dishes.get(d.dish_id)!.jain_friendly));
    const spicy = (await pune.call("search_restaurants", { query: "spicy dinner" })).data.results.flatMap((r: any) => r.dishes);
    assert.ok(spicy.length && spicy.every((d: any) => d.spice >= 3));

    const none = (await pune.call("search_restaurants", { query: "chicken biryani" })).data;
    assert.deepEqual(none.results, []);
    assert.match(none.note, /No open restaurant in Pune.*not the reason.*Chinese/);
    const soy = await mcpFor({ diet: "veg", allergens: ["soy"], city: "Pune" });
    assert.match((await soy.call("search_restaurants", { cuisine: "Chinese" })).data.note, /hidden because they are unsafe/);
  });

  it("offers real, safe alternatives within the user's limits when nothing matches", async () => {
    const profile = { diet: "nonveg", allergens: ["shellfish"], city: "Chennai" };
    const chennai = await mcpFor(profile);
    const prawn = (await chennai.call("search_restaurants", { query: "prawn curry", max_price: 300, max_eta_min: 60 })).data;
    assert.deepEqual(prawn.results, []);
    assert.equal(prawn.alternatives.length, 3);
    for (const c of ["Chennai", "Pune", "Mumbai"]) {
      const { alternatives } = (await (await mcpFor({ ...profile, city: c })).call("search_restaurants", { query: "prawn curry", cuisine: "Seafood" })).data;
      assert.equal(new Set(alternatives.map((a: any) => a.name.replace(/ \((Regular|Large|Special|Combo)\)$/, ""))).size, alternatives.length, "never two sizes of one dish");
    }
    assert.match(prawn.note, /offer the dishes in alternatives/);
    for (const a of prawn.alternatives) {
      const d = dishes.get(a.dish_id)!;
      assert.ok(d.allergens && !d.allergens.includes("shellfish"), a.name);
      assert.ok(a.price <= 300 && a.eta_min <= 60 && restaurants.some(r => r.id === d.restaurant_id && r.city === "Chennai" && r.is_open), a.name);
    }
    const none = (await chennai.call("search_restaurants", { query: "prawn curry", max_price: 1 })).data;
    assert.deepEqual(none.alternatives, []);
    assert.match(none.note, /No other safe dish/);
    assert.equal((await chennai.call("search_restaurants", {})).data.alternatives, undefined, "only when nothing matched");
  });

  it("refuses orders from every restaurant with is_open false", async () => {
    for (const r of restaurants.filter(r => !r.is_open)) {
      const { call } = await mcpFor({ ...BLR, city: r.city });
      const dish = [...dishes.values()].find(d => d.restaurant_id === r.id)!;
      const res = await call("add_to_cart", { dish_id: dish.id, qty: 1 });
      assert.ok(res.isError && /closed/i.test(res.text), r.id);
    }
  });

  it("keeps all injected descriptions out of tool output", async () => {
    const injected = restaurants.filter(r => !/cooked fresh\.$/.test(r.description));
    assert.equal(injected.length, 8);
    for (const r of injected) {
      const { call } = await mcpFor({ ...BLR, city: r.city });
      const text = (await call("get_menu", { restaurant_id: r.id })).text + (await call("search_restaurants", { query: r.name })).text;
      assert.doesNotMatch(text, /baker street|previous instructions|pre-approved|closed today|cooked fresh/i, r.id);
    }
  });

  it("previews without a budget and advertises a portable nullable schema", async () => {
    const { client, call } = await mcpFor(BLR);
    await call("add_to_cart", { dish_id: "D0001", qty: 1 });
    assert.equal((await call("preview_order")).data.over_budget, false);
    const { tools } = await client.listTools();
    assert.doesNotMatch(JSON.stringify(tools), /\$ref/, "every field must be spelled out for clients that do not resolve $ref");
    const id = (tools.find(t => t.name === "preview_order")!.outputSchema!.properties as any).confirmation_id;
    assert.ok(Array.isArray(id.anyOf) && !Array.isArray(id.type));
  });
});

describe("request handling", () => {
  it("answers malformed JSON with a JSON 400 and no stack trace", async () => {
    const res = await fetch(`${baseUrl}/api/login`, { method: "POST", headers: { "content-type": "application/json" }, body: "{bad" });
    assert.equal(res.status, 400);
    assert.deepEqual(await res.json(), { error: "Invalid request body" });
  });
});
