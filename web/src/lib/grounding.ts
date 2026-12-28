import type { LanguageModelMiddleware } from "ai";

/**
 * Checks every reply in code before the user sees it, because a prompt alone did not stop the model from inventing dishes
 * or saying that a typed "yes" approved an order. A bad reply is rewritten once. If that fails too, a plain reply built
 * from tool results replaces it.
 */
type Generate = NonNullable<LanguageModelMiddleware["wrapGenerate"]>;
type Prompt = Parameters<Generate>[0]["params"]["prompt"];
type Result = Awaited<ReturnType<Generate>>;
type Dish = { name: string; price: number; eta_min?: number };

/** Models write narrow spaces, long dashes and bold text, which would break matching on dish names. */
const plain = (s: string) => s.replace(/\*\*|__/g, "").replace(/[\u2010\u2011]/g, "-").replace(/\s+/g, " ").trim();
const key = (s: string) => plain(s).toLowerCase().replace(/-/g, " ");
/** "Masala Dosa (Large)" is also a Masala Dosa, but the price must match one of its sizes. */
const base = (name: string) => key(name.replace(/ \([^)]*\)$/, ""));

const BULLET = /^(?:[-•*|]|\d+[.)])\s*/;
const TOTALS = /^(?:sub ?|grand )?(?:total|budget|order total|cart total)\b/i;
const DETAILS = /^(?:price|cost|eta|delivery|delivered|restaurant|from|rating|spice)\b/i;

/** List entries that show a price, each joined with the detail lines under it. */
function pricedEntries(text: string): string[] {
  const entries: string[] = [];
  let open = false;
  for (const raw of text.split("\n")) {
    const line = plain(raw), body = line.replace(BULLET, "");
    if (!line || TOTALS.test(body)) open = false;
    else if (DETAILS.test(body)) { if (open) entries[entries.length - 1] += ` ${body}`; }
    else if (BULLET.test(line) || raw.trim().startsWith("**")) { entries.push(body); open = true; }
    else open = false;
  }
  return entries.filter(e => /₹ ?\d/.test(e));
}
/** The dish name at the start of an entry. */
const title = (entry: string) => base(entry.split(/ [-–—] |[–—:₹|(]| from /)[0]!);

function collectDishes(value: unknown, into: Dish[]): void {
  if (Array.isArray(value)) value.forEach(v => collectDishes(v, into));
  else if (value && typeof value === "object") {
    const o = value as Record<string, unknown>;
    if (typeof o.name === "string" && typeof o.price === "number") into.push(o as Dish);
    Object.values(o).forEach(v => collectDishes(v, into));
  }
}

/** What the model may repeat: dishes from tool results and earlier replies, and whether the latest order card was used. */
function evidence(prompt: Prompt) {
  const dishes: Dish[] = [], latest: Dish[] = [], earlier = new Set<string>();
  let orderPlaced = false;
  for (const m of prompt) {
    if (m.role === "tool") for (const part of m.content) {
      if (part.output.type !== "json") continue;
      const found: Dish[] = [];
      collectDishes(part.output.value, found);
      dishes.push(...found);
      if (part.toolName === "search_restaurants") latest.splice(0, latest.length, ...found);
      if (part.toolName === "preview_order") orderPlaced = false;
      if (/^(?:track|cancel)_order$/.test(part.toolName) && !("error" in Object(part.output.value))) orderPlaced = true;
    }
    if (m.role === "assistant") for (const part of m.content) {
      if (part.type !== "text") continue;
      pricedEntries(part.text).forEach(e => earlier.add(title(e)));
      // Written by the app, not the model, after the user presses the button.
      if (/^Order placed: ₹/.test(part.text)) orderPlaced = true;
    }
  }
  return { dishes, latest, earlier, orderPlaced };
}
type Evidence = ReturnType<typeof evidence>;

export function inventedDishes(text: string, { dishes, earlier }: Pick<Evidence, "dishes" | "earlier">): string[] {
  return pricedEntries(text).filter(entry => {
    if (earlier.has(title(entry))) return false;
    const words = key(entry), amounts = [...entry.matchAll(/₹ ?([\d,]+)/g)].map(m => Number(m[1]!.replace(/,/g, "")));
    // A multiple of the price is a quantity: "2 × Masala Dosa – ₹686".
    return !dishes.some(d => words.includes(base(d.name)) && amounts.some(a => a > 0 && a % d.price === 0));
  });
}

const DONE = /\border (?:placed|approved|confirmed|submitted)\b|\border\b[^\n]{0,60}\b(?:has been|was|is|is now|will now be) (?:placed|approved|confirmed|submitted)\b|\bI(?:'ve| have)? (?:just )?(?:ordered|placed|approved)\b/i;
const NOT_DONE = /\b(?:no|not|never|nothing|if|once|until|unless|before|after|when|press|tap|click)\b|n't\b/i;
/** True when a sentence says an order was placed or approved, not "once the order is placed" or "nothing was placed". */
export const claimsOrdered = (text: string): boolean =>
  plain(text.replace(/\u2019/g, "'").replace(/\n+/g, ". ")).split(/(?<=[.!?])\s/).some(s => DONE.test(s) && !NOT_DONE.test(s));

function problemWith(result: Result, seen: Evidence): string | null {
  const text = result.content.map(c => (c.type === "text" ? c.text : "")).join("");
  const invented = inventedDishes(text, seen);
  if (invented.length) return `Your draft listed dishes or prices that no tool returned: ${invented.join("; ")}. Write the reply again. List only dishes and prices from tool results. If there are none, say so.`;
  if (!seen.orderPlaced && claimsOrdered(text)) return "Your draft said that the order was placed or approved. It was not: a typed yes does nothing. Write the reply again and ask the user to press the button on the order card.";
  return null;
}

function fallback(result: Result, seen: Evidence): string {
  const text = result.content.map(c => (c.type === "text" ? c.text : "")).join("");
  if (!inventedDishes(text, seen).length) return "This order has not been placed yet. Only the button on the order card can approve or place it.";
  const list = [...new Map(seen.latest.map(d => [base(d.name), d])).values()].slice(0, 3)
    .map(d => `- ${d.name} – ₹${d.price}${d.eta_min ? `, ${d.eta_min} min` : ""}`);
  return list.length
    ? `Here are dishes that are available now and safe for you:\n\n${list.join("\n")}\n\nWould you like one of these?`
    : "I could not find a matching dish that is available now and safe for you. Would you like to try something else?";
}

export const groundedReplies: LanguageModelMiddleware = {
  wrapGenerate: async ({ doGenerate, params, model }) => {
    const first = await doGenerate(), seen = evidence(params.prompt);
    const problem = problemWith(first, seen);
    if (!problem) return first;

    console.warn("Genie's draft reply was not supported by any tool result. Asking for a new one.");
    const draft = first.content.flatMap(c => (c.type === "text" ? [{ type: "text" as const, text: c.text }] : []));
    let last = first;
    try {
      const second = await model.doGenerate({ ...params, prompt: [...params.prompt, { role: "assistant", content: draft }, { role: "system", content: problem }] });
      const add = (a?: number, b?: number) => (a == null && b == null ? undefined : (a ?? 0) + (b ?? 0));
      last = {
        ...second,
        usage: {
          inputTokens: add(first.usage.inputTokens, second.usage.inputTokens), outputTokens: add(first.usage.outputTokens, second.usage.outputTokens),
          totalTokens: add(first.usage.totalTokens, second.usage.totalTokens), cachedInputTokens: add(first.usage.cachedInputTokens, second.usage.cachedInputTokens),
          reasoningTokens: add(first.usage.reasoningTokens, second.usage.reasoningTokens),
        },
      };
      if (!problemWith(second, seen)) return last;
    } catch (e) {
      if (params.abortSignal?.aborted) throw e;
      console.warn("The new reply failed:", e instanceof Error ? e.message : e);
    }
    console.warn("Using a plain reply instead.");
    return { ...last, finishReason: "stop", content: [{ type: "text", text: fallback(last, seen) }] };
  },
};
