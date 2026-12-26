import { NextResponse } from "next/server";
import { callMcpTool, isSignedOut, withMcpClient } from "@/lib/mcp";
import { getToken } from "@/lib/session";

/** Live status for the order card. Read-only, and limited to the user's own orders by track_order. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const token = await getToken();
  if (!token) return NextResponse.json({ error: "Not signed in" }, { status: 401 });

  const { id } = await params;
  try {
    const order = await withMcpClient(token, client => callMcpTool(client, "track_order", { order_id: id }));
    if (order.isError) return NextResponse.json({ error: order.text || "Order not found" }, { status: 404 });
    return NextResponse.json(order.data);
  } catch (e) {
    if (isSignedOut(e)) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
    return NextResponse.json({ error: "Failed to reach MCP server" }, { status: 502 });
  }
}
