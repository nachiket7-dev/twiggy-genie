export type Profile = { diet: "veg" | "jain" | "eggetarian" | "nonveg"; allergens: string[]; city: string; budget?: number; address?: string; lat?: number; lng?: number };
const ALIAS: Record<string, string> = {
  peanuts: "peanut", groundnut: "peanut", groundnuts: "peanut",
  milk: "dairy", lactose: "dairy",
  wheat: "gluten",
  eggs: "egg",
  nuts: "treenut", treenuts: "treenut", cashew: "treenut", almond: "treenut", walnut: "treenut", pistachio: "treenut", hazelnut: "treenut",
  soya: "soy", soybean: "soy", soybeans: "soy",
  shrimp: "shellfish", prawn: "shellfish", prawns: "shellfish", crab: "shellfish", lobster: "shellfish",
};
export const canon = (a: string) => { const k = a.toLowerCase().replace(/[^a-z]/g, ""); return ALIAS[k] ?? k; };
/** Returns why a dish is unsafe for this user, or null. Fails closed. */
export function violation(p: Profile, d: { diet: string; jain: number; allergens: string | null }): string | null {
  if (p.diet === "veg" && d.diet !== "veg") return "not vegetarian";
  if (p.diet === "jain" && (d.diet !== "veg" || !d.jain)) return "not Jain-friendly";
  if (p.diet === "eggetarian" && d.diet === "nonveg") return "non-vegetarian";
  if (p.allergens.length) {
    if (d.allergens === null) return "allergen information unknown";
    let parsed: unknown;
    try { parsed = JSON.parse(d.allergens); } catch { return "allergen information unknown"; }
    if (!Array.isArray(parsed)) return "allergen information unknown";
    const mine = new Set(p.allergens.map(canon));
    const hit = parsed.map(a => canon(String(a))).find(a => mine.has(a));
    if (hit) return `contains ${hit}`;
  }
  return null;
}
/** Restaurant-supplied names are untrusted data. Descriptions are never stored or sent to a model. */
export const clean = (s: string) => s.replace(/[\x00-\x1f<>{}\[\]`]/g, " ").slice(0, 60);
