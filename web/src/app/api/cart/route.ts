import { NextResponse } from "next/server";
import { z } from "zod";
import { callMcpTool, isSignedOut, withMcpClient } from "@/lib/mcp";
import { getToken } from "@/lib/session";

const updateSchema = z.object({
  dish_id: z.string().min(1),
  qty: z.number().int().min(0).max(50),
});

export async function GET() {
  const token = await getToken();
  if (!token) return NextResponse.json({ error: "Not signed in" }, { status: 401 });

  try {
    const cart = await withMcpClient(token, client => callMcpTool(client, "view_cart", {}));
    if (cart.isError) return NextResponse.json({ error: cart.text || "Failed to load cart" }, { status: 400 });
    return NextResponse.json(cart.data);
  } catch (e) {
    if (isSignedOut(e)) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
    return NextResponse.json({ error: "Failed to reach MCP server" }, { status: 502 });
  }
}

export async function POST(req: Request) {
  const token = await getToken();
  if (!token) return NextResponse.json({ error: "Not signed in" }, { status: 401 });

  let body: z.infer<typeof updateSchema>;
  try {
    body = updateSchema.parse(await req.json());
  } catch {
    return NextResponse.json({ error: "Invalid cart update" }, { status: 400 });
  }

  try {
    const cart = await withMcpClient(token, client =>
      callMcpTool(client, "add_to_cart", { dish_id: body.dish_id, qty: body.qty }),
    );
    if (cart.isError) {
      return NextResponse.json(
        { error: typeof cart.data === "string" ? cart.data : cart.text || "Update refused" },
        { status: 400 },
      );
    }
    return NextResponse.json(cart.data);
  } catch (e) {
    if (isSignedOut(e)) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
    return NextResponse.json({ error: "Failed to reach MCP server" }, { status: 502 });
  }
}
