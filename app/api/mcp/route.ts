import { createMcpHandler, McpServer, readRequestBody, type StandardSchemaWithJSON } from "@modelcontextprotocol/server";
import { getTranslations } from "next-intl/server";
import type { NextRequest } from "next/server";
import { z } from "zod/v4";
import { getMcpBusinessContext, hasMcpPermission } from "@/lib/mcp/access";
import { getMcpCrmBySource, getMcpDiagnostic, getMcpPerformance, MCP_CRM_PERIODS } from "@/lib/mcp/business-data";
import { getMcpConfig, MCP_SCOPE } from "@/lib/mcp/config";
import { getMcpGrant } from "@/lib/mcp/grants";
import { MCP_METADATA_PATH, NO_STORE } from "@/lib/mcp/oauth";
import { getClientIp, isRateLimited } from "@/lib/rate-limit";

export const runtime = "nodejs";

const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
function toolSchema<Schema extends z.ZodType>(schema: Schema): StandardSchemaWithJSON<z.input<Schema>, z.output<Schema>> {
  const jsonSchema = z.toJSONSchema(schema);
  return {
    "~standard": {
      ...schema["~standard"],
      jsonSchema: { input: () => jsonSchema, output: () => jsonSchema },
    },
  };
}
const emptyInput = toolSchema(z.strictObject({}));
const crmInput = toolSchema(z.strictObject({ range: z.enum(MCP_CRM_PERIODS).optional() }));

function result(data: Record<string, unknown>) {
  return { structuredContent: data, content: [{ type: "text" as const, text: JSON.stringify(data) }] };
}

async function handle(request: NextRequest) {
  const config = getMcpConfig();
  if (!config) return new Response(null, { status: 404 });
  const origin = request.headers.get("origin");
  if (origin && origin !== config.origin && origin !== "https://chatgpt.com") return new Response(null, { status: 403 });
  if (isRateLimited(`mcp-ip:${getClientIp(request)}`, 150)) return new Response(null, { status: 429 });

  const token = /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(request.headers.get("authorization") ?? "")?.[1];
  const grant = token ? await getMcpGrant(config.resource, token) : null;
  if (!grant && request.method === "GET") {
    const challenge = `Bearer resource_metadata="${config.origin}${MCP_METADATA_PATH}", scope="${MCP_SCOPE}"`;
    return new Response(null, {
      status: 401,
      headers: { ...NO_STORE, "WWW-Authenticate": token ? `${challenge}, error="invalid_token"` : challenge },
    });
  }
  if (grant && isRateLimited(`mcp-user:${grant.userId}`, 60)) return new Response(null, { status: 429, headers: NO_STORE });
  const context = grant ? await getMcpBusinessContext(grant.userId, grant.businessId) : null;
  const t = await getTranslations("auth.mcp");
  const denied = () => ({ isError: true, content: [{ type: "text" as const, text: t("toolDenied") }] });
  const authRequired = () => ({
    isError: true,
    content: [{ type: "text" as const, text: t("toolNeedsAuth") }],
    _meta: {
      "mcp/www_authenticate": [
        `Bearer resource_metadata="${config.origin}${MCP_METADATA_PATH}", error="invalid_token", error_description="A Minaly login and business approval are required."`,
      ],
    },
  });
  async function loadTool(name: string, load: () => Promise<Record<string, unknown>>) {
    try {
      return result(await load());
    } catch {
      console.error("[mcp] tool failed", name);
      return { isError: true, content: [{ type: "text" as const, text: t("toolUnavailable") }] };
    }
  }

  const handler = createMcpHandler(() => {
    const server = new McpServer({ name: "Minaly", version: "1.0.0" });
    server.registerTool("get_business_performance", {
      description: t("toolPerformance"),
      inputSchema: emptyInput,
      annotations: readOnly,
      _meta: { securitySchemes: [{ type: "oauth2", scopes: [MCP_SCOPE] }] },
    }, async () => !grant ? authRequired() : !context ? denied() : hasMcpPermission(context, "dashboard")
      ? loadTool("get_business_performance", () => getMcpPerformance(context.accountId, config.origin)) : denied());
    server.registerTool("get_business_diagnostic", {
      description: t("toolDiagnostic"),
      inputSchema: emptyInput,
      annotations: readOnly,
      _meta: { securitySchemes: [{ type: "oauth2", scopes: [MCP_SCOPE] }] },
    }, async () => !grant ? authRequired() : !context ? denied() : hasMcpPermission(context, "diagnostic")
      ? loadTool("get_business_diagnostic", () => getMcpDiagnostic(context.accountId, config.origin)) : denied());
    server.registerTool("get_crm_by_source", {
      description: t("toolCrm"),
      inputSchema: crmInput,
      annotations: readOnly,
      _meta: { securitySchemes: [{ type: "oauth2", scopes: [MCP_SCOPE] }] },
    }, async ({ range }) => !grant ? authRequired() : !context ? denied() : context.crmEnabled && hasMcpPermission(context, "crm:view")
      ? loadTool("get_crm_by_source", () => getMcpCrmBySource(context, grant.userId, range ?? "current-month", config.origin)) : denied());
    return server;
  });
  let parsedBody: unknown;
  if (request.method === "POST") {
    if (request.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase() !== "application/json") {
      return new Response(null, { status: 415, headers: NO_STORE });
    }
    const body = await readRequestBody(request, 16 * 1024);
    if (body.tooLarge) return new Response(null, { status: 413, headers: NO_STORE });
    try {
      parsedBody = JSON.parse(body.text);
    } catch {
      return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, { status: 400, headers: NO_STORE });
    }
  }
  const response = await handler.fetch(request, { parsedBody });
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(NO_STORE)) headers.set(key, value);
  return new Response(response.body, { status: response.status, headers });
}

export { handle as GET, handle as POST };
