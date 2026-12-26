import { GenieApp } from "@/components/GenieApp";
import { TWIGGY_API_URL } from "@/lib/config";

/** Read the API address when the page is requested, not when it is built. */
export const dynamic = "force-dynamic";

export default function HomePage() {
  // Only a public address is useful to a visitor, not localhost or a Docker host name.
  return <GenieApp mcpUrl={TWIGGY_API_URL.startsWith("https://") ? `${TWIGGY_API_URL}/mcp` : null} />;
}
