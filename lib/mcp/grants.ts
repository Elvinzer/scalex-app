import { createHash, randomBytes } from "node:crypto";
import { and, eq, gt } from "drizzle-orm";
import { db } from "@/db";
import { mcpOAuthGrants } from "@/db/schema";
import { getMcpBusinessContext } from "./access";
import { MCP_SCOPE } from "./config";

const CODE_LIFETIME = 5 * 60_000;
const ACCESS_LIFETIME = 15 * 60_000;
const GRANT_LIFETIME = 30 * 24 * 60 * 60_000;
const opaqueToken = () => randomBytes(32).toString("base64url");
const hash = (value: string) => createHash("sha256").update(value).digest("base64url");

export async function approveMcpGrant(input: {
  userId: string;
  businessId: string;
  resource: string;
  scope: string;
  codeChallenge: string;
}) {
  const code = opaqueToken();
  const now = Date.now();
  const fields = {
    businessId: input.businessId,
    scope: input.scope,
    codeHash: hash(code),
    codeChallenge: input.codeChallenge,
    codeExpiresAt: new Date(now + CODE_LIFETIME),
    grantExpiresAt: new Date(now + GRANT_LIFETIME),
    accessHash: null,
    accessExpiresAt: null,
    refreshHash: null,
  };
  await db.insert(mcpOAuthGrants)
    .values({ userId: input.userId, resource: input.resource, ...fields })
    .onConflictDoUpdate({ target: [mcpOAuthGrants.userId, mcpOAuthGrants.resource], set: fields });
  return code;
}

type Exchange =
  | { kind: "code"; code: string; verifier: string }
  | { kind: "refresh"; token: string; scope?: string };

export async function exchangeMcpGrant(resource: string, exchange: Exchange) {
  const now = new Date();
  const credential = exchange.kind === "code"
    ? and(
        eq(mcpOAuthGrants.codeHash, hash(exchange.code)),
        eq(mcpOAuthGrants.codeChallenge, hash(exchange.verifier)),
        gt(mcpOAuthGrants.codeExpiresAt, now),
      )
    : eq(mcpOAuthGrants.refreshHash, hash(exchange.token));
  const condition = and(
    eq(mcpOAuthGrants.resource, resource),
    gt(mcpOAuthGrants.grantExpiresAt, now),
    credential,
  );
  const [grant] = await db.select({
    userId: mcpOAuthGrants.userId,
    businessId: mcpOAuthGrants.businessId,
    grantExpiresAt: mcpOAuthGrants.grantExpiresAt,
    scope: mcpOAuthGrants.scope,
  }).from(mcpOAuthGrants).where(condition).limit(1);
  if (!grant || !await getMcpBusinessContext(grant.userId, grant.businessId)) return null;
  const tokenScope = exchange.kind === "refresh" && exchange.scope ? exchange.scope : grant.scope;
  const requestedScopes = tokenScope.split(" ");
  const grantedScopes = grant.scope.split(" ");
  if (requestedScopes.some((item) => !grantedScopes.includes(item)) || !requestedScopes.includes(MCP_SCOPE)) return null;

  const accessToken = opaqueToken();
  const refreshToken = opaqueToken();
  const expiresAt = Math.min(now.getTime() + ACCESS_LIFETIME, grant.grantExpiresAt.getTime());
  const [updated] = await db.update(mcpOAuthGrants).set({
    codeHash: null,
    codeChallenge: null,
    codeExpiresAt: null,
    accessHash: hash(accessToken),
    accessExpiresAt: new Date(expiresAt),
    refreshHash: hash(refreshToken),
    scope: tokenScope,
  }).where(condition).returning({ userId: mcpOAuthGrants.userId });
  if (!updated) return null;

  return {
    access_token: accessToken,
    refresh_token: refreshToken,
    token_type: "Bearer",
    expires_in: Math.floor((expiresAt - now.getTime()) / 1000),
    scope: tokenScope,
  };
}

export async function getMcpGrant(resource: string, token: string) {
  const now = new Date();
  const [grant] = await db.select({
    userId: mcpOAuthGrants.userId,
    businessId: mcpOAuthGrants.businessId,
  }).from(mcpOAuthGrants).where(and(
    eq(mcpOAuthGrants.resource, resource),
    eq(mcpOAuthGrants.accessHash, hash(token)),
    gt(mcpOAuthGrants.accessExpiresAt, now),
    gt(mcpOAuthGrants.grantExpiresAt, now),
  )).limit(1);
  return grant ?? null;
}

export async function getMcpConnection(userId: string, resource: string) {
  const [grant] = await db.select({ businessId: mcpOAuthGrants.businessId })
    .from(mcpOAuthGrants).where(and(
      eq(mcpOAuthGrants.userId, userId),
      eq(mcpOAuthGrants.resource, resource),
      gt(mcpOAuthGrants.grantExpiresAt, new Date()),
    )).limit(1);
  return grant ?? null;
}

export async function disconnectMcp(userId: string, resource: string) {
  await db.delete(mcpOAuthGrants).where(and(
    eq(mcpOAuthGrants.userId, userId),
    eq(mcpOAuthGrants.resource, resource),
  ));
}
