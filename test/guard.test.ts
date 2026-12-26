import { test } from "node:test";
import assert from "node:assert/strict";
import { violation } from "../src/guard.js";
const p = { diet: "veg" as const, allergens: ["peanuts"], city: "x", budget: 300 };
test("allergen, diet and unknown data are refused", () => {
  assert.ok(violation(p, { diet: "veg", jain: 0, allergens: '["Peanut"]' }));
  assert.ok(violation(p, { diet: "nonveg", jain: 0, allergens: "[]" }));
  assert.ok(violation(p, { diet: "veg", jain: 0, allergens: null }));
  assert.equal(violation(p, { diet: "veg", jain: 0, allergens: "[]" }), null);
});
