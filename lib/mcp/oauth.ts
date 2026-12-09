import { z } from "zod";
import { MCP_CLIENT_ID, MCP_SCOPE, OAUTH_PATH, type McpConfig } from "./config";

export const CONSENT_PATH = "/mcp-connect";
export const MCP_SIGN_IN_PATH = "/sign-in?intent=mcp";
export const MCP_METADATA_PATH = "/.well-known/oauth-protected-resource/api/mcp";
export const NO_STORE = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" };

const challenge = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const scope = z.string().max(128)
  .transform((value) => value.trim().split(/\s+/))
  .refine((requested) => new Set(requested).size === requested.length
    && requested.includes(MCP_SCOPE)
    && requested.every((item) => item === MCP_SCOPE || item === "offline_access"))
  .transform((requested) => [MCP_SCOPE, ...(requested.includes("offline_access") ? ["offline_access"] : [])].join(" "));

const chatgptClientMetadata = z.object({
  client_id: z.literal(MCP_CLIENT_ID),
  redirect_uris: z.array(z.string().url()).min(1).max(10),
  token_endpoint_auth_methods_supported: z.array(z.string()).min(1),
  grant_types: z.array(z.string()).min(1),
  response_types: z.array(z.string()).min(1),
});

let cachedChatgptRedirectUri: { value: string; expiresAt: number } | null = null;

export async function validateMcpOAuthClient(config: McpConfig) {
  if (cachedChatgptRedirectUri?.value === config.redirectUri && cachedChatgptRedirectUri.expiresAt > Date.now()) return true;
  try {
    const response = await fetch(MCP_CLIENT_ID, {
      headers: { Accept: "application/json" },
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(3000),
    });
    if (!response.ok || response.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase() !== "application/json") return false;
    const contentLength = Number(response.headers.get("content-length"));
    if (Number.isFinite(contentLength) && contentLength > 8192) return false;
    const body = await response.text();
    if (Buffer.byteLength(body, "utf8") > 8192) return false;
    const parsedJson: unknown = JSON.parse(body);
    const parsed = chatgptClientMetadata.safeParse(parsedJson);
    if (!parsed.success) return false;
    const metadata = parsed.data;
    if (!metadata.redirect_uris.includes(config.redirectUri)
      || !metadata.token_endpoint_auth_methods_supported.includes("none")
      || !metadata.grant_types.includes("authorization_code")
      || !metadata.grant_types.includes("refresh_token")
      || !metadata.response_types.includes("code")) return false;
    cachedChatgptRedirectUri = { value: config.redirectUri, expiresAt: Date.now() + 5 * 60_000 };
    return true;
  } catch {
    return false;
  }
}

export const authorizationQuery = z.object({
  client_id: z.literal(MCP_CLIENT_ID),
  response_type: z.literal("code"),
  redirect_uri: z.string().max(512),
  resource: z.string().max(512),
  scope,
  state: z.string().min(1).max(1024),
  code_challenge_method: z.literal("S256"),
  code_challenge: challenge,
});

const consentRequest = z.object({
  challenge,
  scope,
  state: z.string().min(1).max(1024),
  redirectUri: z.string().max(512),
  resource: z.string().max(512),
  nonce: z.string().uuid(),
});

export function consentCookieName(config: McpConfig) {
  return config.origin.startsWith("https:") ? "__Host-minaly-mcp" : "minaly-mcp";
}

export function parseConsentCookie(value: string | undefined, config: McpConfig) {
  if (!value) return null;
  try {
    const result = consentRequest.safeParse(JSON.parse(value));
    if (!result.success || result.data.resource !== config.resource || result.data.redirectUri !== config.redirectUri) return null;
    return result.data;
  } catch {
    return null;
  }
}

export function uniqueParameters(params: URLSearchParams) {
  const fields: Record<string, string> = Object.create(null);
  for (const [key, value] of params) {
    if (Object.hasOwn(fields, key)) return null;
    fields[key] = value;
  }
  return fields;
}

const clientFields = {
  client_id: z.literal(MCP_CLIENT_ID),
  client_secret: z.string().max(256).optional(),
  resource: z.string().max(512).optional(),
};

const opaqueTokenSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

export const tokenRequest = z.discriminatedUnion("grant_type", [
  z.object({
    ...clientFields,
    grant_type: z.literal("authorization_code"),
    code: opaqueTokenSchema,
    redirect_uri: z.string().max(512),
    code_verifier: z.string().regex(/^[A-Za-z0-9._~-]{43,128}$/),
  }),
  z.object({
    ...clientFields,
    grant_type: z.literal("refresh_token"),
    refresh_token: opaqueTokenSchema,
    scope: scope.optional(),
  }),
]);

export async function verifyMcpClient(request: Request, fields: z.infer<typeof tokenRequest>, config: McpConfig) {
  if (request.headers.has("authorization") || fields.client_secret !== undefined) return false;
  return validateMcpOAuthClient(config);
}

export function authorizationMetadata(config: McpConfig) {
  return {
    issuer: config.origin,
    authorization_endpoint: `${config.origin}${OAUTH_PATH}/authorize`,
    token_endpoint: `${config.origin}${OAUTH_PATH}/token`,
    authorization_response_iss_parameter_supported: true,
    client_id_metadata_document_supported: true,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    token_endpoint_auth_methods_supported: ["none"],
    code_challenge_methods_supported: ["S256"],
    scopes_supported: [MCP_SCOPE, "offline_access"],
  };
}

export function protectedResourceMetadata(config: McpConfig) {
  return {
    resource: config.resource,
    authorization_servers: [config.origin],
    scopes_supported: [MCP_SCOPE],
    bearer_methods_supported: ["header"],
  };
}
