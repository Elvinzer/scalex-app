import { randomUUID } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { getMcpConfig } from "@/lib/mcp/config";
import { authorizationQuery, CONSENT_PATH, consentCookieName, NO_STORE, uniqueParameters, validateMcpOAuthClient } from "@/lib/mcp/oauth";
import { getClientIp, isRateLimited } from "@/lib/rate-limit";

export async function GET(request: NextRequest) {
  const config = getMcpConfig();
  if (!config) return new Response(null, { status: 404 });
  if (isRateLimited(`mcp-authorize:${getClientIp(request)}`, 30)) {
    return Response.json({ error: "temporarily_unavailable" }, { status: 429, headers: NO_STORE });
  }
  const query = authorizationQuery.safeParse(uniqueParameters(request.nextUrl.searchParams));
  if (!query.success || query.data.resource !== config.resource || query.data.redirect_uri !== config.redirectUri
    || !await validateMcpOAuthClient(config)) {
    return Response.json({ error: "invalid_request" }, { status: 400, headers: NO_STORE });
  }

  const response = NextResponse.redirect(new URL(CONSENT_PATH, config.origin), { headers: NO_STORE });
  response.cookies.set(consentCookieName(config), JSON.stringify({
    challenge: query.data.code_challenge,
    scope: query.data.scope,
    state: query.data.state,
    redirectUri: query.data.redirect_uri,
    resource: query.data.resource,
    nonce: randomUUID(),
  }), {
    httpOnly: true,
    sameSite: "lax",
    secure: config.origin.startsWith("https:"),
    maxAge: 15 * 60,
    path: "/",
  });
  return response;
}
