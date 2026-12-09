import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Button } from "@/components/ui/button";
import { getAuthIdentity } from "@/lib/auth/request";
import { listUserBusinesses } from "@/lib/businesses/queries";
import { getMcpBusinessContext } from "@/lib/mcp/access";
import { getMcpConfig } from "@/lib/mcp/config";
import { getMcpConnection } from "@/lib/mcp/grants";
import { consentCookieName, MCP_SIGN_IN_PATH, parseConsentCookie } from "@/lib/mcp/oauth";
import { revokeMcpConnection } from "./actions";
import { McpConsentForm } from "./consent-form";

export default async function McpConnectPage() {
  const config = getMcpConfig();
  if (!config) notFound();
  const identity = await getAuthIdentity();
  if (!identity) redirect(MCP_SIGN_IN_PATH);

  const [t, store, connection] = await Promise.all([
    getTranslations("auth.mcp"),
    cookies(),
    getMcpConnection(identity.userId, config.resource),
  ]);
  const consent = parseConsentCookie(store.get(consentCookieName(config))?.value, config);
  const businesses = consent || connection ? await listUserBusinesses(identity.userId) : [];
  const active = consent
    ? (await Promise.all(businesses.filter((business) => business.active).map(async (business) =>
        await getMcpBusinessContext(identity.userId, business.id) ? business : null,
      ))).filter((business) => business !== null)
    : [];
  const connected = businesses.find((business) => business.id === connection?.businessId);

  return (
    <main className="mx-auto flex min-h-screen max-w-lg flex-col justify-center gap-6 px-6 py-16">
      <h1 className="text-3xl font-bold">{t("title")}</h1>
      {consent && (
        <section className="sticker-card flex flex-col gap-5 p-6">
          <p>{t("consent")}</p>
          <McpConsentForm nonce={consent.nonce} businesses={active.map(({ id, name }) => ({ id, name }))} />
        </section>
      )}
      {connection ? (
        <form action={revokeMcpConnection} className="sticker-card flex flex-col items-start gap-4 p-6">
          <p>{connected ? t("connectedBusiness", { name: connected.name }) : t("connected")}</p>
          <Button variant="outline" type="submit">{t("disconnect")}</Button>
        </form>
      ) : !consent && <p>{t("disconnected")}</p>}
    </main>
  );
}
