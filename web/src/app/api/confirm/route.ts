import { NextResponse } from "next/server";
import { z } from "zod";
import { callMcpTool, isSignedOut, withMcpClient } from "@/lib/mcp";
import { getToken } from "@/lib/session";

const confirmSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("confirm_high_value"),
  }),
  z.object({
    action: z.literal("place_order"),
    confirmation_id: z.string().min(1),
  }),
  z.object({
    action: z.literal("preview_order"),
  }),
]);

/**
 * Explicit button-gated endpoint.
 * This is the ONLY code path in Genie allowed to call:
 * - `place_order`
 * - `preview_order` with `confirm_high_value: true`
 */
export async function POST(req: Request) {
  const token = await getToken();
  if (!token) return NextResponse.json({ error: "Not signed in" }, { status: 401 });

  if (req.headers.get("x-genie-confirm") !== "button") {
    return NextResponse.json(
      { error: "Confirmation actions require an explicit confirm button click." },
      { status: 403 },
    );
  }

  let body: z.infer<typeof confirmSchema>;
  try {
    body = confirmSchema.parse(await req.json());
  } catch {
    return NextResponse.json({ error: "Invalid confirmation request" }, { status: 400 });
  }

  try {
    const out = await withMcpClient(token, async client => {
      if (body.action === "place_order") {
        const res = await callMcpTool(client, "place_order", {
          confirmation_id: body.confirmation_id,
        });
        const cart = await callMcpTool(client, "view_cart", {});
        return { res, cart: cart.data };
      }
      if (body.action === "confirm_high_value") {
        const res = await callMcpTool(client, "preview_order", {
          confirm_high_value: true,
        });
        const cart = await callMcpTool(client, "view_cart", {});
        return { res, cart: cart.data };
      }
      const res = await callMcpTool(client, "preview_order", {
        confirm_high_value: false,
      });
      const cart = await callMcpTool(client, "view_cart", {});
      return { res, cart: cart.data };
    });

    if (out.res.isError) {
      return NextResponse.json(
        { error: typeof out.res.data === "string" ? out.res.data : out.res.text || "Action refused", cart: out.cart },
        { status: 400 },
      );
    }

    return NextResponse.json({ result: out.res.data, cart: out.cart });
  } catch (err) {
    if (isSignedOut(err)) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
    console.error("Confirm error:", err);
    return NextResponse.json({ error: "Failed to reach MCP server" }, { status: 502 });
  }
}
