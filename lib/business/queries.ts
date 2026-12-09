import { and, eq, sql } from "drizzle-orm";
import { cache } from "react";

import { db } from "@/db";
import { businessProfile, testimonials } from "@/db/schema";

import { getAcquisitionFunnelCatalog } from "@/lib/acquisition-funnels/queries";
import { normalizeAcquisitionSelection } from "@/lib/acquisition-funnels/selection";
import { getFunnelBlockCatalog } from "@/lib/funnel-blocks/queries";
import { normalizeFunnelBlockSelection } from "@/lib/funnel-blocks/selection";
import { getInFlight } from "@/lib/perf/in-flight";
import { EMPTY_BUSINESS_PROFILE, type BusinessProfileData, type Offer } from "./types";

// No row is created at signup — this returns an all-blank default when none
// exists yet, so every page can treat "no profile" and "empty profile" the
// same way. The first successful section save creates the row.
//
// cache()-wrapped: this is read independently by app/(app)/layout.tsx and by
// nearly every page (Dashboard, Diagnostic, Overview, Copilote, Ads, the 7
// lever pages...) on every navigation — same accountId, same row, deduped
// per request and across simultaneous renders. Server Actions that save a section
// are separate invocations (their own request), so they always see fresh
// data on the next render; this never masks a write within the same request.
async function fetchBusinessProfile(userId: string): Promise<BusinessProfileData> {
  const [row] = await db
    .select()
    .from(businessProfile)
    .where(eq(businessProfile.userId, userId))
    .limit(1);

  if (!row) return EMPTY_BUSINESS_PROFILE;

  const defaults = EMPTY_BUSINESS_PROFILE;
  const acquisition = {
    ...row.acquisition,
    platforms: row.acquisition.platforms ?? defaults.acquisition.platforms,
    leadMagnet: { ...defaults.acquisition.leadMagnet, ...row.acquisition.leadMagnet },
    vsl: { ...defaults.acquisition.vsl, ...row.acquisition.vsl },
    setting: { ...defaults.acquisition.setting, ...row.acquisition.setting },
  };
  const [[{ consentedTestimonials }], catalog, blockCatalog] = await Promise.all([
    db.select({ consentedTestimonials: sql<number>`count(*)` })
      .from(testimonials)
      .where(and(eq(testimonials.userId, userId), eq(testimonials.consent, true))),
    getAcquisitionFunnelCatalog(),
    getFunnelBlockCatalog(),
  ]);
  const selection = normalizeAcquisitionSelection(acquisition, catalog);
  const blockSelection = normalizeFunnelBlockSelection(acquisition, blockCatalog);
  const hasExplicitSelection = Object.prototype.hasOwnProperty.call(acquisition, "funnels") && Object.prototype.hasOwnProperty.call(acquisition, "primaryFunnel");
  const defaultConfigurations = EMPTY_BUSINESS_PROFILE.acquisition.configurations;
  const storedConfigurations = acquisition.configurations ?? {};

  return {
    identity: { ...defaults.identity, ...row.identity },
    acquisition: {
      ...acquisition,
      funnels: selection.funnels,
      primaryFunnel: selection.primaryFunnel,
      blocks: blockSelection.blocks,
      sources: blockSelection.sources,
      configurations: {
        quiz: { ...defaultConfigurations.quiz, ...storedConfigurations.quiz },
        appel_direct: { ...defaultConfigurations.appel_direct, ...storedConfigurations.appel_direct },
        webinaire: { ...defaultConfigurations.webinaire, ...storedConfigurations.webinaire },
        challenge: { ...defaultConfigurations.challenge, ...storedConfigurations.challenge },
        newsletter: { ...defaultConfigurations.newsletter, ...storedConfigurations.newsletter },
        vente_directe: { ...defaultConfigurations.vente_directe, ...storedConfigurations.vente_directe },
        communaute: { ...defaultConfigurations.communaute, ...storedConfigurations.communaute },
      },
      blockConfigurations: acquisition.blockConfigurations ?? {},
      funnelSelectionInferred: !hasExplicitSelection,
      blockSelectionInferred: acquisition.blockSelectionInferred ?? blockSelection.inferred,
    },
    sales: { ...defaults.sales, ...row.sales },
    delivery: {
      ...defaults.delivery,
      ...row.delivery,
      testimonials: { ...defaults.delivery.testimonials, ...row.delivery.testimonials, count: Number(consentedTestimonials) },
    },
  };
}

const inFlightBusinessProfiles = new Map<string, Promise<BusinessProfileData>>();

export const getBusinessProfile = cache(async (userId: string): Promise<BusinessProfileData> => {
  return getInFlight(inFlightBusinessProfiles, userId, () => fetchBusinessProfile(userId));
});

export type BusinessSalesOfferSummary = Pick<Offer, "id" | "name">;

async function fetchBusinessSalesOffers(userId: string): Promise<BusinessSalesOfferSummary[]> {
  const [row] = await db
    .select({ sales: businessProfile.sales })
    .from(businessProfile)
    .where(eq(businessProfile.userId, userId))
    .limit(1);

  return row?.sales.offers.map(({ id, name }) => ({ id, name })) ?? [];
}

const inFlightBusinessSalesOffers = new Map<string, Promise<BusinessSalesOfferSummary[]>>();

// The extension only needs the offer list to render a new-lead capture. Keep
// that read independent from the full business profile, which also loads
// testimonials and acquisition catalogues for the application UI.
export const getBusinessSalesOffers = cache(async (userId: string): Promise<BusinessSalesOfferSummary[]> => {
  return getInFlight(inFlightBusinessSalesOffers, userId, () => fetchBusinessSalesOffers(userId));
});

// CRM lead drawers and sale validation need the full offer fields (notably the
// price), but they do not need the rest of the business profile or its
// acquisition catalogues. Keep that page-level read narrow so a slow optional
// catalogue cannot hold the CRM route open.
export const getBusinessSalesOfferDetails = cache(async (userId: string): Promise<Offer[]> => {
  const [row] = await db
    .select({ sales: businessProfile.sales })
    .from(businessProfile)
    .where(eq(businessProfile.userId, userId))
    .limit(1);

  return row?.sales.offers ?? [];
});
