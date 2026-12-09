import { afterEach, describe, expect, it, vi } from "vitest";
import { getCrmKpiSourcesByAcquisition, getCrmSetterForActor } from "@/lib/crm/queries";
import type { AccountContext } from "@/lib/team/context";
import { getMcpCrmBySource } from "./business-data";

vi.mock("@/db", () => ({ db: {} }));
vi.mock("@/lib/crm/queries", () => ({
  getCrmKpiSourcesByAcquisition: vi.fn(),
  getCrmSetterForActor: vi.fn(),
}));

const accountId = "5a67bc24-57c4-48b0-bafb-62686dcf47fb";
const context: AccountContext = {
  accountId,
  businessId: accountId,
  businessName: "Example business",
  ownerEmail: "owner@example.com",
  advancedModulesEnabled: true,
  crmEnabled: true,
  onboardingCompleted: true,
  entitlement: { active: true, isExempt: true, reason: null },
  isOwner: true,
  permissions: "all",
};
const origin = "https://example.com";
const occurredAt = new Date("2026-12-07T10:00:00Z");
const emptyInputs = { events: [], stageChanges: [], calls: [], sales: [] };

afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
});

describe("CRM KPIs in the ChatGPT connector", () => {
  it("returns the dashboard counts and rates and keeps a source with only a response", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-09T15:00:00Z"));
    const response = {
      type: "response_received",
      leadId: "lead-1",
      actorUserId: "owner",
      source: "app",
      sourceEventKey: null,
      occurredAt,
      capturedAt: occurredAt,
      createdAt: occurredAt,
      metadata: {},
    } as const;
    vi.mocked(getCrmKpiSourcesByAcquisition).mockResolvedValue([
      { source: "linkedin", inputs: {
        ...emptyInputs,
        events: [
          { ...response, type: "first_message_sent", metadata: { confirmedFrom: "crm" } },
          response,
          { ...response, type: "qualification_updated" },
        ],
      } },
      { source: "instagram", inputs: { ...emptyInputs, events: [{ ...response, includeInCohort: false }] } },
      { source: "other", inputs: emptyInputs },
    ]);

    const result = await getMcpCrmBySource(context, "owner", "current-month", origin);

    expect(result.status).toBe("available");
    expect(result.bySource).toHaveLength(2);
    expect(result.bySource[0]).toEqual({
      source: "linkedin",
      messages: 1,
      responses: 1,
      qualificationNotes: 1,
      conversations: 0,
      valueContent: 0,
      callsProposed: 0,
      callsBooked: 0,
      callsAttended: 0,
      noShows: 0,
      sales: 0,
      contractedRevenue: 0,
      cohortFirstMessages: 1,
      rates: { response: 1, qualification: null, valueContent: 0, callProposed: 0, callBooked: 0, attendance: null, noShow: null, closing: null },
      sourceUrl: `${origin}/b/${accountId}/crm?range=current-month&team=1&source=linkedin`,
    });
    expect(result.bySource[1]).toMatchObject({ source: "instagram", messages: 0, responses: 1, rates: { response: null } });
  });

  it("does not load team data for a member without a personal setter", async () => {
    vi.mocked(getCrmSetterForActor).mockResolvedValue(null);
    const member: AccountContext = { ...context, isOwner: false, permissions: new Set(["crm:view"]) };

    const result = await getMcpCrmBySource(member, "member", "current-month", origin);

    expect(result).toMatchObject({ scope: "personal", status: "scope_unavailable", bySource: [] });
    expect(getCrmKpiSourcesByAcquisition).not.toHaveBeenCalled();
  });
});
