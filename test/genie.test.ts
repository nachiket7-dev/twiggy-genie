import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { isSignedOut, loadChatToolsFromMcp, withMcpClient } from "../web/src/lib/mcp.js";
import { apiUrl } from "../web/src/lib/config.js";
import { stepCountIs, streamText } from "ai";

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
