import { getMcpConfig } from "@/lib/mcp/config";
import { NO_STORE, protectedResourceMetadata } from "@/lib/mcp/oauth";

export const dynamic = "force-dynamic";

export function GET() {
  const config = getMcpConfig();
  return config ? Response.json(protectedResourceMetadata(config), { headers: NO_STORE }) : new Response(null, { status: 404 });
}
