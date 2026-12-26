import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { jsonSchema, tool, type ToolSet } from "ai";
import { TWIGGY_API_URL } from "./config";

export type McpCallResult = { isError: boolean; data: unknown; text: string };

/** True when the API no longer knows this login: it expired, or the server lost its database. */
export const isSignedOut = (e: unknown): boolean => (e as { code?: unknown } | null)?.code === 401;

/**
 * Opens a short-lived MCP client connected ONLY to our Twiggy /mcp endpoint
 * authenticated as the current user.
 */
export async function withMcpClient<T>(
  token: string,
  fn: (client: Client) => Promise<T>,
  apiUrl = TWIGGY_API_URL,
): Promise<T> {
  const transport = new StreamableHTTPClientTransport(new URL(`${apiUrl}/mcp`), {
    requestInit: {
      headers: { Authorization: `Bearer ${token}` },
    },
  });
  const client = new Client({ name: "twiggy-genie-web", version: "0.1.0" });
  await client.connect(transport);
  try {
    return await fn(client);
  } finally {
    await client.close();
    await transport.close();
  }
}

/**
 * Calls a tool on /mcp and parses its JSON text payload when possible.
 */
export async function callMcpTool(
  client: Client,
  name: string,
  args: Record<string, unknown>,
): Promise<McpCallResult> {
  const res = await client.callTool({ name, arguments: args });
  const text = Array.isArray(res.content)
    ? res.content
        .filter((c): c is { type: "text"; text: string } => c.type === "text" && typeof c.text === "string")
        .map(c => c.text)
        .join("\n")
    : "";
  let data: unknown = res.structuredContent ?? text;
  if (!res.structuredContent && text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }
  return { isError: Boolean(res.isError), data, text };
}

/** The server's description covers confirm_high_value, which the chat model does not get. */
const PREVIEW_DESCRIPTION = "Show the user the order card for the current cart, with the total, delivery time and confirm button.";

type PreviewData = { over_budget?: boolean; confirmation_id?: string | null };
/** The server's own message says "wait for yes", which suits other MCP clients. In Genie only the button works. */
function previewMessage(p: PreviewData): string {
  return [
    p.over_budget && "Start your reply with: This order is over your budget.",
    p.confirmation_id === null && "The total is above ₹2000: ask the user to approve it.",
    "The user now sees an order card with a button. Ask them to press it. That button is the only way to confirm.",
  ].filter(Boolean).join(" ");
}

/**
 * Loads tools dynamically from /mcp for the chat LLM.
 *
 * SECURITY ENFORCEMENT (in code, not only prompts):
 * - `place_order` is completely omitted so the model can NEVER invoke it.
 * - `preview_order` strips `confirm_high_value` from its schema AND forces
 *   `confirm_high_value: false` before calling /mcp.
 *
 * Both `place_order` and `confirm_high_value=true` can only run through the
 * explicit button-gated POST /api/confirm route.
 */
export async function loadChatToolsFromMcp(client: Client): Promise<ToolSet> {
  const { tools } = await client.listTools();
  const toolSet: ToolSet = {};

  for (const t of tools) {
    if (t.name === "place_order") {
      continue;
    }

    const rawSchema = structuredClone(t.inputSchema) as Record<string, unknown>;
    if (t.name === "preview_order" && rawSchema.properties && typeof rawSchema.properties === "object") {
      delete (rawSchema.properties as Record<string, unknown>).confirm_high_value;
    }
    // gpt-oss writes broken JSON when a tool takes no arguments. Give those tools one simple field, which never reaches /mcp.
    const noArgs = Object.keys(rawSchema.properties ?? {}).length === 0;
    if (noArgs) {
      rawSchema.properties = { show: { type: "boolean", description: "Always true" } };
      rawSchema.required = ["show"];
    }

    toolSet[t.name] = tool({
      description: t.name === "preview_order" ? PREVIEW_DESCRIPTION : t.description ?? "",
      inputSchema: jsonSchema(rawSchema),
      execute: async (input: unknown) => {
        // Models often send null for filters they do not want. MCP optional fields must be left out instead.
        const safeArgs: Record<string, unknown> = Object.fromEntries(
          Object.entries(!noArgs && input && typeof input === "object" ? input : {}).filter(([, v]) => v !== null),
        );

        if (t.name === "preview_order") {
          safeArgs.confirm_high_value = false;
        }

        const result = await callMcpTool(client, t.name, safeArgs);
        if (result.isError) {
          return { error: typeof result.data === "string" ? result.data : result.text || "Tool refused" };
        }
        if (t.name === "preview_order") {
          return { ...(result.data as object), message: previewMessage(result.data as PreviewData) };
        }
        return result.data;
      },
    });
  }

  return toolSet;
}
