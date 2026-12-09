import { getAcquisitionFunnelCatalog } from "@/lib/acquisition-funnels/queries";
import { activeLegacyMetricKeys, normalizeAcquisitionSelection } from "@/lib/acquisition-funnels/selection";
import { getBusinessProfile } from "@/lib/business/queries";
import { businessHref } from "@/lib/businesses/routing";
import { computeCrmKpis } from "@/lib/crm/kpis";
import { resolveCrmPeriod } from "@/lib/crm/period";
import { getCrmKpiSourcesByAcquisition, getCrmSetterForActor } from "@/lib/crm/queries";
import { CRM_LEAD_SOURCES } from "@/lib/crm/types";
import { getBusinessAccountById } from "@/lib/current-user";
import { inRange } from "@/lib/dashboard/metrics";
import { aggregatePeriodTotals } from "@/lib/diagnostic/aggregate";
import { getDiagnosticBenchmarks } from "@/lib/diagnostic/benchmarks";
import { computeDiagnosticPoints, computeMetricSummaries } from "@/lib/diagnostic/cascade";
import { currentMonthWindow, lastCompletedMonths, type MonthWindow } from "@/lib/diagnostic/completed-months";
import { getDiagnosticCoreData } from "@/lib/diagnostic/request-cache";
import { REVENUE_PROJECTION_MONTHS } from "@/lib/diagnostic/revenue-projection";
import { getAllMonthlyMetrics } from "@/lib/monthly-metrics/queries";
import { resolveMonthCashCollected } from "@/lib/monthly-metrics/resolve";
import { getSales, summarizeSalesByMonth } from "@/lib/sales/queries";
import { hasMcpPermission } from "./access";
import type { AccountContext } from "@/lib/team/context";

export const MCP_CRM_PERIODS = ["current-month", "previous-month", "last-30-days"] as const;
export type McpCrmPeriod = (typeof MCP_CRM_PERIODS)[number];

export async function getMcpPerformance(accountId: string, origin: string) {
  const [monthly, sales] = await Promise.all([getAllMonthlyMetrics(accountId), getSales(accountId)]);
  function report(window: MonthWindow) {
    const row = monthly.find(({ month, year }) => window.month === month && window.year === year);
    const ledger = summarizeSalesByMonth(sales.filter((sale) => inRange(sale.saleDate, window.range)), window.year)[window.month];
    const cash = ledger?.collected > 0
      ? { amount: ledger.collected, source: "sales" }
      : resolveMonthCashCollected(row ?? null);
    return {
      period: window.range,
      cashCollected: cash.amount,
      cashSource: cash.source,
      contractedRevenue: ledger?.contracted ?? row?.cashContracted ?? null,
    };
  }
  return {
    asOf: new Date().toISOString(),
    currency: "EUR",
    current: report(currentMonthWindow()),
    previous: report(lastCompletedMonths(1)[0]),
    sourceUrl: new URL(businessHref(accountId, "/dashboard"), origin).href,
  };
}

export async function getMcpDiagnostic(accountId: string, origin: string) {
  const [account, businessProfile, raw, catalog] = await Promise.all([
    getBusinessAccountById(accountId),
    getBusinessProfile(accountId),
    getDiagnosticCoreData(accountId),
    getAcquisitionFunnelCatalog(),
  ]);
  const benchmarks = await getDiagnosticBenchmarks(account?.sector ?? null);
  const activeMetricKeys = activeLegacyMetricKeys(normalizeAcquisitionSelection(businessProfile.acquisition, catalog), catalog);
  const months = lastCompletedMonths(REVENUE_PROJECTION_MONTHS);
  const totals = aggregatePeriodTotals({
    ...raw,
    months,
    callTrackingConnected: Boolean(account?.iclosedConnected || account?.calendlyConnected),
  });
  const metrics = {
    settingTotals: totals.settingTotals,
    closingTotals: totals.closingTotals,
    benchmarks,
    activeMetricKeys,
  };
  const point = totals.hasAnySourceData ? computeDiagnosticPoints({
    ...metrics,
    businessProfile,
    cashContractedTotal: totals.cashContractedTotal,
    periodMonths: months.length,
  })[0] : undefined;
  const summaries = totals.hasAnySourceData ? computeMetricSummaries(metrics) : [];
  return {
    asOf: new Date().toISOString(),
    period: { from: months[0].range.from, to: months[months.length - 1].range.to },
    currency: "EUR",
    hasSourceData: totals.hasAnySourceData,
    volumes: totals.hasAnySourceData ? {
      firstMessages: totals.settingTotals.firstMessagesSent,
      conversations: totals.settingTotals.conversationsStarted,
      callsProposed: totals.settingTotals.callsProposed,
      callsBooked: totals.settingTotals.callsBooked,
      callsAttended: totals.closingTotals.callsAttended,
      sales: totals.closingTotals.salesClosed,
    } : null,
    bottleneck: point ? {
      metric: point.key,
      status: point.status,
      currentRatePercent: point.currentRatePercent,
      benchmarkRatePercent: point.benchmarkRatePercent,
      estimatedMonthlyGain: point.monthlyGain,
    } : null,
    rates: summaries.map(({ key, status, currentRatePercent, benchmarkRatePercent }) => ({
      metric: key, status, currentRatePercent, benchmarkRatePercent,
    })),
    sourceUrl: new URL(businessHref(accountId, "/diagnostic-app"), origin).href,
  };
}

export async function getMcpCrmBySource(context: AccountContext, userId: string, range: McpCrmPeriod, origin: string) {
  const teamView = hasMcpPermission(context, "crm:view-team");
  const setter = teamView ? null : await getCrmSetterForActor(context.accountId, userId);
  const asOf = new Date();
  const period = resolveCrmPeriod(range, undefined, undefined, asOf);
  const url = new URL(businessHref(context.accountId, "/crm"), origin);
  url.searchParams.set("range", range);
  if (teamView) url.searchParams.set("team", "1");
  const rows = teamView || setter
    ? await getCrmKpiSourcesByAcquisition(context.accountId, period, CRM_LEAD_SOURCES, setter?.id, asOf)
    : [];
  const bySource = rows.flatMap(({ source, inputs }) => {
    const {
      messages, responses, qualificationNotes, conversations, valueContent,
      callsProposed, callsBooked, callsAttended, noShows, sales, revenue,
      cohortFirstMessages, rates,
    } = computeCrmKpis({ ...inputs, period, asOf });
    const counts = {
      messages, responses, qualificationNotes, conversations, valueContent,
      callsProposed, callsBooked, callsAttended, noShows, sales, contractedRevenue: revenue,
    };
    if (Object.values(counts).every((count) => count === 0)) return [];

    const sourceUrl = new URL(url);
    sourceUrl.searchParams.set("source", source);
    return [{ source, ...counts, cohortFirstMessages, rates, sourceUrl: sourceUrl.href }];
  });
  return {
    asOf: asOf.toISOString(),
    period: { from: period.from.toISOString(), to: period.to.toISOString() },
    currency: "EUR",
    scope: teamView ? "team" : "personal",
    status: !teamView && !setter ? "scope_unavailable" : bySource.length ? "available" : "no_activity",
    bySource,
    sourceUrl: url.href,
  };
}
