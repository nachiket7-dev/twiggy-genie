import { APICallError, convertToModelMessages, pruneMessages, RetryError, stepCountIs, streamText, type UIMessage } from "ai";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { API_KEY, genieModel, MAX_STEPS, providerOptions, SYSTEM_PROMPT, TEMPERATURE } from "@/lib/agent";
import { TWIGGY_API_URL } from "@/lib/config";
import { isSignedOut, loadChatToolsFromMcp } from "@/lib/mcp";
import { chatWait } from "@/lib/rateLimit";
import { getToken } from "@/lib/session";

const MAX_HISTORY = 40;

function friendlyError(error: unknown): string {
  const cause = RetryError.isInstance(error) ? error.lastError : error;
  if (APICallError.isInstance(cause)) {
    if (cause.statusCode === 429 || cause.statusCode === 413) {
      const minutes = Math.max(1, Math.ceil(Number(cause.responseHeaders?.["retry-after"] ?? 60) / 60)) || 1;
      return `Genie has reached its AI provider's usage limit. Please try again in about ${minutes} minute${minutes === 1 ? "" : "s"}.`;
    }
    if (cause.statusCode === 401) return "The AI provider rejected the server's API key.";
  }
  return "Genie could not reach the AI model. Please try again.";
}

export async function POST(req: Request) {
  const token = await getToken();
  if (!token) {
    return Response.json({ error: "Not signed in" }, { status: 401 });
  }

  if (!API_KEY) {
    return Response.json({ error: "Genie is not set up yet: the server has no GROQ_API_KEY or OPENAI_API_KEY." }, { status: 500 });
  }

  const wait = chatWait(token);
  if (wait) {
    return Response.json(
      { error: `Too many messages. Try again in ${wait} seconds.` },
      { status: 429, headers: { "Retry-After": String(wait) } },
    );
  }

  let messages: UIMessage[];
  try {
    const body = (await req.json()) as { messages?: UIMessage[] };
    if (!Array.isArray(body.messages) || !body.messages.length) throw new Error("no messages");
    messages = body.messages.slice(-MAX_HISTORY);
  } catch {
    return Response.json({ error: "Invalid chat request" }, { status: 400 });
  }

  const transport = new StreamableHTTPClientTransport(new URL(`${TWIGGY_API_URL}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  const client = new Client({ name: "twiggy-genie-chat", version: "0.1.0" });
  const closeClient = async () => {
    await Promise.allSettled([client.close(), transport.close()]);
  };

  try {
    await client.connect(transport);
    const tools = await loadChatToolsFromMcp(client);

    const result = streamText({
      model: genieModel(),
      system: SYSTEM_PROMPT,
      // Old search results and menus are the bulk of a long chat. Replies stay, so order ids and dish names are kept.
      messages: pruneMessages({ messages: convertToModelMessages(messages), toolCalls: "before-last-12-messages" }),
      tools,
      providerOptions,
      temperature: TEMPERATURE,
      stopWhen: stepCountIs(MAX_STEPS),
      abortSignal: req.signal,
      onFinish: closeClient,
      onAbort: closeClient,
      onError: ({ error }) => {
        console.error("Chat stream error:", error);
        void closeClient();
      },
    });

    return result.toUIMessageStreamResponse({
      onError: friendlyError,
    });
  } catch (err) {
    await closeClient();
    if (isSignedOut(err)) return Response.json({ error: "Not signed in" }, { status: 401 });
    console.error("Chat error:", err);
    return Response.json({ error: "Genie could not reach the Twiggy server. Please try again." }, { status: 502 });
  }
}
