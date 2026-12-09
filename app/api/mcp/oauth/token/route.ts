import type { NextRequest } from "next/server";
import { getMcpConfig } from "@/lib/mcp/config";
import { exchangeMcpGrant } from "@/lib/mcp/grants";
import { NO_STORE, tokenRequest, uniqueParameters, verifyMcpClient } from "@/lib/mcp/oauth";
import { getClientIp, isRateLimited } from "@/lib/rate-limit";

const MAX_BODY_BYTES = 4096;

async function readForm(request: Request) {
  if (request.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase() !== "application/x-www-form-urlencoded") return null;
  const reader = request.body?.getReader();
  if (!reader) return null;
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let text = "";
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return uniqueParameters(new URLSearchParams(text + decoder.decode()));
      size += value.byteLength;
      if (size > MAX_BODY_BYTES) {
        await reader.cancel();
        return null;
      }
      text += decoder.decode(value, { stream: true });
    }
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
}

function error(code: string, status = 400) {
  return Response.json({ error: code }, { status, headers: NO_STORE });
}

export async function POST(request: NextRequest) {
  const config = getMcpConfig();
  if (!config) return new Response(null, { status: 404 });
  if (isRateLimited(`mcp-token:${getClientIp(request)}`, 60)) return error("temporarily_unavailable", 429);

  const result = tokenRequest.safeParse(await readForm(request));
  if (!result.success) return error("invalid_request");
  const fields = result.data;
  if (!await verifyMcpClient(request, fields, config)) return error("invalid_client", 401);
  if (fields.resource !== undefined && fields.resource !== config.resource) return error("invalid_target");
  if (fields.grant_type === "authorization_code" && fields.redirect_uri !== config.redirectUri) return error("invalid_grant");

  const grant = await exchangeMcpGrant(config.resource, fields.grant_type === "authorization_code"
    ? { kind: "code", code: fields.code, verifier: fields.code_verifier }
    : { kind: "refresh", token: fields.refresh_token, scope: fields.scope });
  return grant ? Response.json(grant, { headers: { ...NO_STORE, Pragma: "no-cache" } }) : error("invalid_grant");
}
