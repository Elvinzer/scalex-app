"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { getAuthIdentity } from "@/lib/auth/request";
import { getMcpBusinessContext } from "@/lib/mcp/access";
import { getMcpConfig } from "@/lib/mcp/config";
import { approveMcpGrant, disconnectMcp } from "@/lib/mcp/grants";
import { CONSENT_PATH, consentCookieName, MCP_SIGN_IN_PATH, parseConsentCookie } from "@/lib/mcp/oauth";
import { isRateLimited } from "@/lib/rate-limit";

const decisionSchema = z.object({
  decision: z.enum(["approve", "deny"]),
  nonce: z.string().uuid(),
  businessId: z.string().uuid().optional(),
});

export async function decideMcpConsent(values: FormData) {
  const input = decisionSchema.safeParse(Object.fromEntries(values));
  const identity = await getAuthIdentity();
  const config = getMcpConfig();
  if (!input.success || !identity || !config || isRateLimited(`mcp-consent:${identity.userId}`, 10)) return null;
  const store = await cookies();
  const cookie = consentCookieName(config);
  const consent = parseConsentCookie(store.get(cookie)?.value, config);
  if (!consent || consent.nonce !== input.data.nonce) return null;

  const callback = new URL(config.redirectUri);
  callback.searchParams.set("state", consent.state);
  callback.searchParams.set("iss", config.origin);
  if (input.data.decision === "deny") {
    callback.searchParams.set("error", "access_denied");
  } else {
    const businessId = input.data.businessId;
    if (!businessId || !await getMcpBusinessContext(identity.userId, businessId)) return null;
    const code = await approveMcpGrant({
      userId: identity.userId,
      businessId,
      resource: config.resource,
      scope: consent.scope,
      codeChallenge: consent.challenge,
    });
    callback.searchParams.set("code", code);
  }
  store.set(cookie, "", { path: "/", maxAge: 0, secure: config.origin.startsWith("https:") });
  return callback.href;
}

export async function revokeMcpConnection() {
  const identity = await getAuthIdentity();
  if (!identity) redirect(MCP_SIGN_IN_PATH);
  const config = getMcpConfig();
  if (config) await disconnectMcp(identity.userId, config.resource);
  redirect(CONSENT_PATH);
}
