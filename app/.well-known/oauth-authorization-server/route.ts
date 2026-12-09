import { getMcpConfig } from "@/lib/mcp/config";
import { authorizationMetadata, NO_STORE } from "@/lib/mcp/oauth";

export const dynamic = "force-dynamic";

export function GET() {
  const config = getMcpConfig();
  return config ? Response.json(authorizationMetadata(config), { headers: NO_STORE }) : new Response(null, { status: 404 });
}
