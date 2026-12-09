"use client";

import { useState, useTransition, type FormEvent } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { decideMcpConsent } from "./actions";

export function McpConsentForm({ businesses, nonce }: {
  businesses: { id: string; name: string }[];
  nonce: string;
}) {
  const t = useTranslations("auth.mcp");
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState(false);

  function decide(decision: "approve" | "deny", form: FormData) {
    form.set("decision", decision);
    form.set("nonce", nonce);
    setError(false);
    startTransition(async () => {
      try {
        const callback = await decideMcpConsent(form);
        if (callback) {
          window.location.assign(callback);
          return;
        }
      } catch {
        // The user can retry or restart the request in ChatGPT.
      }
      setError(true);
    });
  }

  function approve(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    decide("approve", new FormData(event.currentTarget));
  }

  return (
    <form onSubmit={approve} className="flex flex-col gap-4">
      {businesses.length > 0 ? (
        <label className="flex flex-col gap-2 text-sm font-medium">
          {t("business")}
          <select name="businessId" required className="min-h-11 rounded-md border border-border bg-background px-3">
            {businesses.map((business) => <option value={business.id} key={business.id}>{business.name}</option>)}
          </select>
        </label>
      ) : <p className="text-sm text-muted-foreground">{t("noBusiness")}</p>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={pending || businesses.length === 0}>{t("allow")}</Button>
        <Button type="button" variant="outline" disabled={pending} onClick={() => decide("deny", new FormData())}>
          {t("deny")}
        </Button>
      </div>
      {error && <p role="alert" className="text-sm text-state-critical">{t("consentError")}</p>}
    </form>
  );
}
