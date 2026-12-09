import { z } from "zod";

export const MCP_CLIENT_ID = "https://chatgpt.com/oauth/client.json";
export const MCP_SCOPE = "minaly:read";
export const MCP_PATH = "/api/mcp";
export const OAUTH_PATH = "/api/mcp/oauth";

const endpoint = z.string().url().refine((value) => {
  const url = new URL(value);
  const loopback = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  return !url.username && !url.password && !url.hash
    && (url.protocol === "https:" || (loopback && url.protocol === "http:"));
});

const configuration = z.object({
  origin: endpoint.refine((value) => new URL(value).origin === value),
  redirectUri: endpoint,
});

export function getMcpConfig() {
  const previewOrigin = process.env.VERCEL_ENV === "preview" && process.env.VERCEL_URL
    ? `https://${process.env.VERCEL_URL}`
    : undefined;
  const config = configuration.safeParse({
    origin: process.env.MCP_OAUTH_ORIGIN ?? previewOrigin,
    redirectUri: process.env.MCP_OAUTH_REDIRECT_URI,
  });
  if (!config.success) return null;
  return { ...config.data, resource: `${config.data.origin}${MCP_PATH}` };
}

export type McpConfig = NonNullable<ReturnType<typeof getMcpConfig>>;
