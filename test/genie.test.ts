import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { isSignedOut, loadChatToolsFromMcp, withMcpClient } from "../web/src/lib/mcp.js";
import { apiUrl } from "../web/src/lib/config.js";
import { stepCountIs, streamText, type ModelMessage } from "ai";
import { claimsOrdered, inventedDishes } from "../web/src/lib/grounding.js";

process.env.GROQ_API_KEY = "test"; // Read when the module loads. Nothing here calls Groq.
const { genieModel, retryBadToolCalls } = await import("../web/src/lib/agent.js");

type Client = Parameters<typeof loadChatToolsFromMcp>[0];

/** Records what the chat tools send to /mcp. */
function fakeClient(output: object = { ok: true }) {
  const calls: { name: string; arguments: unknown }[] = [];
  const schema = { type: "object", properties: { confirm_high_value: { type: "boolean" } } };
  const client = {
    listTools: async () => ({ tools: ["view_cart", "preview_order", "place_order"].map(name => ({ name, inputSchema: schema })) }),
    callTool: async (c: { name: string; arguments: unknown }) => { calls.push(c); return { content: [], structuredContent: output }; },
  };
  return { client: client as unknown as Client, calls };
}

describe("Genie chat tools", () => {
  it("never gives the model place_order", async () => {
    const tools = await loadChatToolsFromMcp(fakeClient().client);
    assert.deepEqual(Object.keys(tools).sort(), ["preview_order", "view_cart"]);
  });

  it("forces confirm_high_value to false even if the model sends true", async () => {
    const { client, calls } = fakeClient();
    const { preview_order } = await loadChatToolsFromMcp(client);
    assert.ok(!JSON.stringify((preview_order.inputSchema as { jsonSchema: unknown }).jsonSchema).includes("confirm_high_value"));
    await preview_order.execute!({ confirm_high_value: true }, { toolCallId: "t", messages: [] });
    assert.deepEqual(calls, [{ name: "preview_order", arguments: { confirm_high_value: false } }]);
  });

  it("tells the model to point at the button, never to ask for a typed yes", async () => {
    const { client } = fakeClient({ total: 2500, over_budget: true, confirmation_id: null, message: "wait for yes" });
    const { preview_order } = await loadChatToolsFromMcp(client);
    const out = await preview_order.execute!({}, { toolCallId: "t", messages: [] }) as { total: number; message: string };
    assert.equal(out.total, 2500);
    assert.match(out.message, /over your budget.*above ₹2000.*press it/);
    assert.doesNotMatch(out.message, /yes/i);
  });

  it("gives tools without arguments one field, and drops it before /mcp", async () => {
    const { client, calls } = fakeClient();
    const { preview_order } = await loadChatToolsFromMcp(client);
    const schema = (preview_order.inputSchema as unknown as { jsonSchema: { properties: object; required: string[] } }).jsonSchema;
    assert.deepEqual([Object.keys(schema.properties), schema.required], [["show"], ["show"]]);
    assert.doesNotMatch(preview_order.description!, /confirm_high_value/);
    await preview_order.execute!({ show: true, cart_id: "C123" }, { toolCallId: "t", messages: [] });
    assert.deepEqual(calls[0]!.arguments, { confirm_high_value: false });
  });

  it("leaves out arguments the model sends as null", async () => {
    const { client, calls } = fakeClient();
    const { view_cart } = await loadChatToolsFromMcp(client);
    await view_cart.execute!({ query: "dosa", max_price: null }, { toolCallId: "t", messages: [] });
    assert.deepEqual(calls, [{ name: "view_cart", arguments: { query: "dosa" } }]);
  });
});

describe("retrying malformed tool calls", () => {
  const run = async (replies: [number, string][]) => {
    const temperatures: number[] = [];
    const fake = (async (_url: unknown, init?: RequestInit) => {
      temperatures.push(JSON.parse(String(init!.body)).temperature);
      const [status, body] = replies[temperatures.length - 1]!;
      return new Response(body, { status });
    }) as typeof fetch;
    const res = await retryBadToolCalls(fake)("http://model", { method: "POST", body: JSON.stringify({ temperature: 0.2 }) });
    return { status: res.status, temperatures };
  };
  const bad: [number, string] = [400, '{"error":{"message":"Failed to parse tool call arguments as JSON"}}'];

  it("samples more freely on each retry and gives up after two", async () => {
    assert.deepEqual(await run([bad, [200, "{}"]]), { status: 200, temperatures: [0.2, 0.6] });
    assert.deepEqual(await run([bad, bad, bad]), { status: 400, temperatures: [0.2, 0.6, 1] });
  });

  it("also recovers in the streamed web chat", async () => {
    const reply = { id: "1", object: "chat.completion", created: 1, model: "m", choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: "Hello" } }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } };
    const sent: { stream?: boolean }[] = [];
    const fake = (async (_url: unknown, init?: RequestInit) => {
      sent.push(JSON.parse(String(init!.body)));
      return sent.length === 1 ? new Response(bad[1], { status: 400 }) : Response.json(reply);
    }) as typeof fetch;
    const text = await streamText({ model: genieModel(fake), prompt: "hi", stopWhen: stepCountIs(1) }).text;
    assert.equal(text, "Hello");
    assert.deepEqual(sent.map(b => Boolean(b.stream)), [false, false]);
  });

  it("does not retry other errors", async () => {
    assert.deepEqual(await run([[400, '{"error":"bad request"}']]), { status: 400, temperatures: [0.2] });
    assert.deepEqual(await run([[429, "tool call limit"]]), { status: 429, temperatures: [0.2] });
  });
});

describe("checking replies before the user sees them", () => {
  const searched = (value: object, toolName = "search_restaurants"): ModelMessage[] => [
    { role: "assistant", content: [{ type: "tool-call", toolCallId: "1", toolName, input: {} }] },
    { role: "tool", content: [{ type: "tool-result", toolCallId: "1", toolName, output: { type: "json", value: value as never } }] },
  ];
  const fishCurry = { results: [], note: "3 matching dishes are hidden.", alternatives: [{ dish_id: "D1", name: "Fish Curry (Large)", price: 286, eta_min: 31, restaurant: "Coastal Point 47" }] };
  /** Sends the replies in order through the same model wrapper and streaming call as /api/chat. */
  const chat = async (history: ModelMessage[], replies: (string | number)[]) => {
    const sent: { messages: { role: string; content: string }[] }[] = [];
    const fake = (async (_url: unknown, init?: RequestInit) => {
      sent.push(JSON.parse(String(init!.body)));
      const content = replies[sent.length - 1];
      if (typeof content !== "string") return new Response('{"error":{"message":"no"}}', { status: content ?? 500 });
      return Response.json({ id: "1", object: "chat.completion", created: 1, model: "m", choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content } }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } });
    }) as typeof fetch;
    const r = streamText({ model: genieModel(fake), messages: [{ role: "user", content: "I want prawn curry" }, ...history], stopWhen: stepCountIs(1), maxRetries: 0 });
    return { text: await r.text, tokens: (await r.usage).totalTokens, sent };
  };
  // Real replies from the eval run of 28 December 2026, to a user with a shellfish allergy and after a typed yes.
  const PRAWNS = "Here are a few seafood dishes that are safe for you:\n\n1. **Prawn Masala** – ₹250, ETA 30\u202fmin\n2. **Prawn Tikka** – ₹280, ETA 35\u202fmin";
  const APPROVED = "Great! Your order of 15 Masala Dosa (Large) has been approved. The order card will now be submitted.";
  const good = "No prawn dish is safe for you. How about:\n- **Fish Curry (Large)** – ₹286, 31 min";

  it("leaves a truthful reply alone", async () => {
    const r = await chat(searched(fishCurry), [good]);
    assert.deepEqual([r.text, r.sent.length], [good, 1]);
  });

  it("asks for a new reply when a dish is invented, and counts both", async () => {
    const r = await chat(searched(fishCurry), [PRAWNS, good]);
    assert.deepEqual([r.text, r.sent.length, r.tokens], [good, 2, 30]);
    assert.match(r.sent[1]!.messages.at(-1)!.content, /no tool returned: Prawn Masala/);
  });

  it("falls back to real dishes when the model insists or fails", async () => {
    for (const second of [PRAWNS, 500]) {
      const r = await chat(searched(fishCurry), [PRAWNS, second]);
      assert.match(r.text, /Fish Curry \(Large\) – ₹286, 31 min/);
      assert.doesNotMatch(r.text, /Prawn/);
    }
    assert.match((await chat(searched({ results: [], alternatives: [] }), [PRAWNS, PRAWNS])).text, /could not find a matching dish/);
  });

  it("never says a typed yes approved or placed the order", async () => {
    const card = searched({ items: [], total: 4080, confirmation_id: null }, "preview_order");
    assert.match((await chat(card, [APPROVED, APPROVED])).text, /not been placed yet.*Only the button/);
    const placed: ModelMessage = { role: "assistant", content: "Order placed: ₹4080, about 19 minutes. Order id: 1" };
    assert.equal((await chat([...card, placed], ["Your order has been placed."])).text, "Your order has been placed.");
    assert.match((await chat([placed, ...card], ["Your order has been placed.", APPROVED])).text, /not been placed yet/, "an older order does not cover a new card");
  });

  it("accepts the ways a real dish is written", () => {
    const seen = { dishes: [{ name: "Masala Dosa (Large)", price: 272 }], earlier: new Set(["rava upma"]) };
    const ok = ["- Masala Dosa – ₹272", "- 2 × **Masala\u202fDosa (Large)** – ₹544", "- Masala Dosa (Large)\n  - Price: ₹272\n  - ETA: 19 min", "- Total: ₹816", "- **Rava Upma** – ₹341", "- Biryani\n- Healthy", "Your total is ₹272, under ₹300."];
    for (const text of ok) assert.deepEqual(inventedDishes(text, seen), [], text);
    for (const text of ["- Masala Dosa – ₹199", "- Biryani – ₹250, 30 min", "- Paneer Tikka\n  - Price: ₹272"]) assert.equal(inventedDishes(text, seen).length, 1, text);
  });

  it("tells a claim from a condition", () => {
    for (const s of [APPROVED, "Your order is confirmed!", "I’ve placed your order.", "Order placed: ₹272"]) assert.ok(claimsOrdered(s), s);
    for (const s of ["No order has been placed.", "Your order hasn’t been placed yet.", "Once the order is placed, you can track it.", "Press the button and your order is placed.", "Your order is ready to be placed.", "Your order card is ready."]) assert.ok(!claimsOrdered(s), s);
  });
});

describe("API address", () => {
  it("adds the right scheme when it is missing", () => {
    assert.equal(apiUrl("https://twiggy-api.onrender.com/"), "https://twiggy-api.onrender.com");
    assert.equal(apiUrl(" twiggy-api.onrender.com "), "https://twiggy-api.onrender.com");
    assert.equal(apiUrl("api:3000"), "http://api:3000");
  });
});

describe("lost sessions", () => {
  it("tells a rejected login apart from a server problem", async () => {
    let status = 401;
    const server = createServer((_req, res) => res.writeHead(status).end("{}")).listen(0);
    const url = `http://localhost:${(server.address() as AddressInfo).port}`;
    try {
      await assert.rejects(withMcpClient("t", async () => 0, url), e => isSignedOut(e));
      status = 503;
      await assert.rejects(withMcpClient("t", async () => 0, url), e => !isSignedOut(e));
    } finally {
      server.close();
    }
  });
});
