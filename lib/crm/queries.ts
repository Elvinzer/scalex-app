import { and, asc, count, desc, eq, exists, gt, gte, ilike, inArray, isNull, lte, lt, ne, not, or, sql, type SQL, type SQLWrapper } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

import { db } from "@/db";
import { getCrmLocalDayBounds } from "@/lib/crm/due-date";
import { businesses,
  crmActions,
  crmCallLinks,
  crmLeadEvents,
  crmLeadProfiles,
  crmPipelineConfigs,
  crmLeadStageHistory,
  crmMessageAbTestAssignments,
  crmMessageAbTests,
  crmResponsibilityHistory,
  leadComments,
  leads,
  nativeBookingAvailability,
  nativeBookingEventClosers,
  nativeBookingEvents,
  nativeBookingExceptions,
  nativeBookingQuestions,
  nativeBookings,
  salesCalls,
  sales,
  setters,
  teamMembers,
  users,
} from "@/db/schema";

import { defaultStageAfterReopen, eventForOutcome, eventForStage, legacyStageForCrmStage } from "./machine";
import { isCrmKpiEventAttributedToSetter, isReliableFirstMessageEvent, matchesCrmKpiAttribution, type CrmKpiStageChange, type CrmPrimaryKpiMetric } from "./kpis";
import { CRM_PIPELINE_COLUMN_LIMIT, DEFAULT_CRM_PIPELINE, crmPipelineColumnMutationSchema, crmPipelineConfigSchema, crmPipelineDefaultColumn, crmPipelineSystemStage, type CrmPipelineColumn, type CrmPipelineConfig } from "./pipeline-columns";
import type { z } from "zod";
import { normalizeHandle } from "./normalization";
import type { CrmSaleValidationInput } from "@/lib/sales/schema";
import type {
  CrmActionCategory,
  CrmActionStatus,
  CrmBookingSlotView,
  CrmBookingAvailabilityView,
  CrmActionView,
  CrmCapturedProfile,
  CrmCallView,
  CrmCallMatchSuggestionView,
  CrmCallMatchStatus,
  CrmEventMetadata,
  CrmEventSource,
  CrmEventType,
  CrmLeadDetails,
  CrmLeadProfile,
  CrmLeadEventView,
  CrmLeadListItem,
  CrmPlatform,
  CrmLeadOutcome,
  CrmLostReason,
  CrmLeadSource,
  CrmLeadStage,
  CrmProfileResolution,
  CrmResponsibilityHistoryView,
  CrmStageHistoryView,
} from "./types";
import { CRM_LEAD_STAGES, crmStageImpliesResponse } from "./types";
import { getCrmCallSuggestions } from "./call-match-suggestions";
import { CRM_PIPELINE_STAGE_PAGE_SIZE, normalizeCrmLeadLimit } from "./lead-pagination";
import { getNoShowFollowUpDueAt } from "./no-show";
import { getCrmMessageAbTestAssignmentByLead, isCrmMessageAbTestEligibleCapture, isCrmMessageAbTestUniqueViolation, pickCrmMessageAbTestVariant, renderCrmMessageAbTestMessage, type CrmMessageAbTestAssignmentView } from "./message-ab-tests";
import { createNativeBookingForCrm, type NativeBookingError } from "@/lib/native-booking/booking";
import { listBusyForConnection } from "@/lib/native-booking/calendar";
import { isCalendarTemporarilyUnavailable } from "@/lib/native-booking/calendar-readiness";
import { getCalendarStatesForClosers } from "@/lib/native-booking/settings";
import { generateBookingSlots } from "@/lib/native-booking/slots";
import type { NativeBookingAnswerValue } from "@/lib/native-booking/questions";
import type { PublicBookingRequest } from "@/lib/native-booking/validation";
import { getOrCreateSetterForActor } from "@/lib/setters/queries";
import { normalizeCrmPhone } from "./import";
import { normalizeEmail, normalizePhoneForCountry, normalizeSearchText, whatsappHrefFromNormalizedPhone } from "./contact";
import { rankCrmProfileCandidates } from "./profile-matching";

const callSetters = alias(setters, "crm_call_setter");
const leadSetters = alias(setters, "crm_lead_setter");

export type CrmLeadFilters = {
  search?: string;
  platform?: CrmPlatform;
  stage?: CrmLeadStage;
  outcome?: CrmLeadOutcome;
  excludeLost?: boolean;
  responsibleSetterId?: string;
  offerId?: string;
  source?: string;
  createdFrom?: string;
  createdTo?: string;
  overdueActionOnly?: boolean;
  contactState?: "new" | "contacted";
  respondedOnly?: boolean;
  qualificationOnly?: boolean;
  eventType?: CrmEventType;
  eventFrom?: string;
  eventTo?: string;
  statusFrom?: string;
  statusTo?: string;
  kpiMetric?: CrmPrimaryKpiMetric;
  kpiSetterId?: string;
  kpiSetterActorUserId?: string | null;
};

export type CrmActionFilters = {
  category?: CrmActionCategory;
  relanceOnly?: boolean;
  overdueOnly?: boolean;
  responsibleUserId?: string;
  status?: CrmActionStatus;
  dueTodayOnly?: boolean;
  timeZone?: string;
};

export type CrmActionPagination = { limit?: number; offset?: number };

export type CrmActionInput = {
  leadId: string;
  category: CrmActionCategory;
  type: string;
  title: string;
  dueAt: Date;
  priority?: number;
  responsibleUserId?: string | null;
  source?: CrmEventSource;
  sourceId?: string | null;
  idempotencyKey?: string | null;
};

export type CrmCallFilters = {
  search?: string;
  unlinkedOnly?: boolean;
  source?: string;
  attendance?: "booked" | "showed" | "no_show" | "cancelled";
  outcome?: "pending" | "closed" | "not_closed" | "awaiting_decision";
  suggestionStatus?: CrmCallMatchStatus;
  from?: string;
  to?: string;
};

type LeadDatabaseRow = typeof leads.$inferSelect;

function leadDisplayName(row: Pick<LeadDatabaseRow, "displayName" | "firstName" | "lastName" | "normalizedHandle">): string {
  return row.displayName?.trim() || [row.firstName, row.lastName].filter(Boolean).join(" ").trim() || row.normalizedHandle || "Lead";
}

function toLeadItem(
  row: LeadDatabaseRow,
  responsibleSetterName: string | null = null,
  nextCall: CrmLeadListItem["nextCall"] = null,
  profiles: CrmLeadProfile[] = [],
): CrmLeadListItem {
  return {
    id: row.id,
    accountId: row.accountId,
    platform: row.platform,
    canonicalProfileUrl: row.canonicalProfileUrl,
    normalizedHandle: row.normalizedHandle,
    profiles,
    whatsappHref: whatsappHrefFromNormalizedPhone(row.phoneNormalized),
    displayName: leadDisplayName(row),
    firstName: row.firstName,
    lastName: row.lastName,
    source: row.source,
    offerId: row.offerId,
    potentialValueEur: row.potentialValueEur,
    closer: row.closer,
    closerUserId: row.closerUserId,
    saleId: row.saleId,
    stage: row.crmStage,
    pipelinePlacementRevision: row.pipelinePlacementRevision,
    contactState: row.contactState,
    outcome: row.crmOutcome,
    isNoShow: row.isNoShow,
    lostReason: row.lostReason,
    respondedAt: row.respondedAt?.toISOString() ?? null,
    qualificationNote: row.qualificationNote,
    email: row.email,
    phone: row.phone,
    responsibleSetterId: row.setterId,
    responsibleSetterName,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    messageOccurredAt: row.messageOccurredAt?.toISOString() ?? null,
    capturedAt: row.capturedAt?.toISOString() ?? null,
    nextAction: null,
    nextCall,
  };
}

function toCrmLeadProfile(row: typeof crmLeadProfiles.$inferSelect): CrmLeadProfile {
  return {
    id: row.id,
    platform: row.platform,
    canonicalProfileUrl: row.canonicalProfileUrl,
    normalizedHandle: row.normalizedHandle,
    displayName: row.displayName,
    firstName: row.firstName,
    lastName: row.lastName,
    capturedAt: row.capturedAt?.toISOString() ?? null,
  };
}

async function getCrmLeadProfiles(accountId: string, leadIds: string[]): Promise<Map<string, CrmLeadProfile[]>> {
  if (leadIds.length === 0) return new Map();
  const rows = await db
    .select()
    .from(crmLeadProfiles)
    .where(and(eq(crmLeadProfiles.accountId, accountId), inArray(crmLeadProfiles.leadId, leadIds)))
    .orderBy(asc(crmLeadProfiles.platform), asc(crmLeadProfiles.id));
  const result = new Map<string, CrmLeadProfile[]>();
  for (const row of rows) {
    const profiles = result.get(row.leadId) ?? [];
    profiles.push(toCrmLeadProfile(row));
    result.set(row.leadId, profiles);
  }
  return result;
}

function addProfilesToLeadItem(item: CrmLeadListItem, profiles: Map<string, CrmLeadProfile[]>): CrmLeadListItem {
  return { ...item, profiles: profiles.get(item.id) ?? [] };
}

function profileSearchName(profile: CrmCapturedProfile): string {
  return normalizeSearchText(profile.displayName?.trim() || `${profile.firstName} ${profile.lastName}`.trim() || profile.normalizedHandle);
}

type CrmTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

async function attachCrmLeadProfile(tx: CrmTransaction, accountId: string, leadId: string, profile: CrmCapturedProfile): Promise<void> {
  const [sameNetwork] = await tx
    .select()
    .from(crmLeadProfiles)
    .where(and(eq(crmLeadProfiles.accountId, accountId), eq(crmLeadProfiles.leadId, leadId), eq(crmLeadProfiles.platform, profile.platform)))
    .limit(1);

  if (sameNetwork) {
    const urlConflict = Boolean(sameNetwork.canonicalProfileUrl && profile.canonicalProfileUrl && sameNetwork.canonicalProfileUrl !== profile.canonicalProfileUrl);
    const handleConflict = sameNetwork.normalizedHandle !== profile.normalizedHandle;
    if (urlConflict || handleConflict) throw new Error("CRM_PROFILE_CONFLICT");
    await tx.update(crmLeadProfiles).set({
      canonicalProfileUrl: sameNetwork.canonicalProfileUrl ?? profile.canonicalProfileUrl,
      capturedAt: new Date(profile.capturedAt),
      updatedAt: new Date(),
    }).where(and(eq(crmLeadProfiles.id, sameNetwork.id), eq(crmLeadProfiles.accountId, accountId)));
    return;
  }

  if (profile.canonicalProfileUrl) {
    const [urlOwner] = await tx
      .select({ leadId: crmLeadProfiles.leadId })
      .from(crmLeadProfiles)
      .where(and(
        eq(crmLeadProfiles.accountId, accountId),
        eq(crmLeadProfiles.platform, profile.platform),
        eq(crmLeadProfiles.canonicalProfileUrl, profile.canonicalProfileUrl),
      ))
      .limit(1);
    if (urlOwner && urlOwner.leadId !== leadId) throw new Error("CRM_PROFILE_CONFLICT");
  }

  await tx.insert(crmLeadProfiles).values({
    accountId,
    leadId,
    platform: profile.platform,
    canonicalProfileUrl: profile.canonicalProfileUrl,
    normalizedHandle: profile.normalizedHandle,
    displayName: profile.displayName || null,
    searchNameNormalized: profileSearchName(profile),
    firstName: profile.firstName || null,
    lastName: profile.lastName || null,
    capturedAt: new Date(profile.capturedAt),
    updatedAt: new Date(),
  });
}

type NextAction = { id: string; title: string; dueAt: string; category: CrmActionCategory };

async function getNextActions(accountId: string, leadIds: string[]): Promise<Map<string, NextAction>> {
  if (leadIds.length === 0) return new Map();
  const rows = await db
    .select({ id: crmActions.id, leadId: crmActions.leadId, title: crmActions.title, dueAt: crmActions.dueAt, category: crmActions.category })
    .from(crmActions)
    .where(and(eq(crmActions.accountId, accountId), inArray(crmActions.leadId, leadIds), eq(crmActions.status, "open")))
    .orderBy(asc(crmActions.dueAt), desc(crmActions.priority), asc(crmActions.id));
  const result = new Map<string, NextAction>();
  for (const row of rows) {
    if (!result.has(row.leadId)) result.set(row.leadId, { id: row.id, title: row.title, dueAt: row.dueAt.toISOString(), category: row.category });
  }
  return result;
}

async function getNextCalls(accountId: string, leadIds: string[]): Promise<Map<string, CrmLeadListItem["nextCall"]>> {
  if (leadIds.length === 0) return new Map();
  const rows = await db
    .select({ call: salesCalls, link: crmCallLinks })
    .from(salesCalls)
    .innerJoin(crmCallLinks, and(eq(crmCallLinks.salesCallId, salesCalls.id), eq(crmCallLinks.accountId, accountId)))
    .where(and(eq(salesCalls.userId, accountId), inArray(crmCallLinks.leadId, leadIds), gte(salesCalls.scheduledAt, new Date()), ne(salesCalls.attendance, "cancelled")))
    .orderBy(asc(salesCalls.scheduledAt), asc(salesCalls.id));
  const result = new Map<string, CrmLeadListItem["nextCall"]>();
  for (const row of rows) {
    if (!row.link.leadId || result.has(row.link.leadId)) continue;
    result.set(row.link.leadId, {
      id: row.call.id,
      scheduledAt: row.call.scheduledAt.toISOString(),
      timeZone: row.call.timeZone,
      closer: row.call.closer,
      source: row.call.source,
      attendance: row.call.attendance,
      outcome: row.call.outcome,
    });
  }
  return result;
}

function toEventView(row: typeof crmLeadEvents.$inferSelect, actorName: string | null = null): CrmLeadEventView {
  return {
    id: row.id,
    type: row.type,
    source: row.source,
    actorUserId: row.actorUserId,
    occurredAt: row.occurredAt?.toISOString() ?? null,
    capturedAt: row.capturedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    metadata: row.metadata,
    isReliableFirstMessage: isReliableFirstMessageEvent({
      leadId: row.leadId,
      type: row.type,
      source: row.source,
      sourceEventKey: row.sourceEventKey,
      occurredAt: row.occurredAt,
      capturedAt: row.capturedAt,
      createdAt: row.createdAt,
      metadata: row.metadata,
    }),
    actorName,
  };
}

function toStageHistoryView(row: typeof crmLeadStageHistory.$inferSelect, actorName: string | null = null, responsibleSetterName: string | null = null): CrmStageHistoryView {
  return {
    id: row.id,
    fromStage: row.fromStage,
    toStage: row.toStage,
    actorUserId: row.actorUserId,
    responsibleSetterId: row.responsibleSetterId,
    source: row.source,
    changedAt: row.changedAt.toISOString(),
    actorName,
    responsibleSetterName,
  };
}

function toResponsibilityHistoryView(row: typeof crmResponsibilityHistory.$inferSelect): CrmResponsibilityHistoryView {
  return {
    id: row.id,
    previousSetterId: row.previousSetterId,
    nextSetterId: row.nextSetterId,
    actorUserId: row.actorUserId,
    changedAt: row.changedAt.toISOString(),
  };
}

function actionLeadName(row: { displayName: string | null; firstName: string; lastName: string; normalizedHandle: string | null }): string {
  return row.displayName?.trim() || [row.firstName, row.lastName].filter(Boolean).join(" ").trim() || row.normalizedHandle || "Lead";
}

function toActionView(row: {
  action: typeof crmActions.$inferSelect;
  lead: { displayName: string | null; firstName: string; lastName: string; normalizedHandle: string | null };
  responsible: { id: string; displayName: string | null; email: string } | null;
  nextCall?: CrmActionView["nextCall"];
}): CrmActionView {
  return {
    id: row.action.id,
    leadId: row.action.leadId,
    leadName: actionLeadName(row.lead),
    category: row.action.category,
    type: row.action.type,
    title: row.action.title,
    dueAt: row.action.dueAt.toISOString(),
    status: row.action.status,
    priority: row.action.priority,
    responsibleUserId: row.action.responsibleUserId,
    responsibleName: row.responsible?.displayName || row.responsible?.email || null,
    createdByUserId: row.action.createdByUserId,
    completedAt: row.action.completedAt?.toISOString() ?? null,
    completedByUserId: row.action.completedByUserId,
    source: row.action.source,
    sourceId: row.action.sourceId,
    nextCall: row.nextCall ?? null,
  };
}

function toCallView(row: {
  call: typeof salesCalls.$inferSelect;
  link: typeof crmCallLinks.$inferSelect | null;
  lead: LeadDatabaseRow | null;
  setterName?: string | null;
  suggestion?: CrmCallMatchSuggestionView | null;
}): CrmCallView {
  return {
    id: row.call.id,
    leadId: row.link?.leadId ?? null,
    leadName: row.lead ? leadDisplayName(row.lead) : null,
    leadProfileUrl: row.lead?.canonicalProfileUrl ?? null,
    source: row.call.source,
    inviteeName: row.call.inviteeName,
    inviteeEmail: row.call.inviteeEmail,
    inviteePhone: row.call.inviteePhone,
    scheduledAt: row.call.scheduledAt.toISOString(),
    eventTimeZone: row.call.timeZone,
    durationMinutes: row.call.durationMinutes,
    eventType: row.call.eventType,
    externalReference: row.call.iclosedCallId,
    nativeBookingId: row.call.nativeBookingId,
    attendance: row.call.attendance,
    outcome: row.call.outcome,
    closer: row.call.closer,
    confidence: row.link?.confidence ?? null,
    responsibleName: row.setterName ?? null,
    suggestion: row.suggestion ?? null,
  };
}

function eventValues(input: {
  accountId: string;
  leadId: string;
  actorUserId: string | null;
  type: CrmEventType;
  source: CrmEventSource;
  sourceEventKey?: string | null;
  occurredAt?: Date | null;
  capturedAt?: Date | null;
  metadata?: CrmEventMetadata;
}) {
  return {
    accountId: input.accountId,
    leadId: input.leadId,
    actorUserId: input.actorUserId,
    type: input.type,
    source: input.source,
    sourceEventKey: input.sourceEventKey ?? null,
    occurredAt: input.occurredAt ?? null,
    capturedAt: input.capturedAt ?? null,
    metadata: input.metadata ?? {},
  };
}

async function getSetterForAccount(accountId: string, setterId: string | null | undefined) {
  if (!setterId) return null;
  const [row] = await db
    .select({ setter: setters })
    .from(setters)
    .innerJoin(
      teamMembers,
      and(
        eq(teamMembers.accountId, accountId),
        ne(teamMembers.status, "removed"),
        sql`lower(trim(${teamMembers.email})) = lower(trim(${setters.email}))`,
      ),
    )
    .where(and(eq(setters.id, setterId), eq(setters.userId, accountId), eq(setters.active, true)))
    .limit(1);
  return row?.setter ?? null;
}

export async function getCrmSetterForActor(accountId: string, actorUserId: string): Promise<{ id: string; name: string } | null> {
  const [memberSetter] = await db
    .select({ id: setters.id, name: setters.name })
    .from(setters)
    .innerJoin(
      teamMembers,
      and(
        eq(teamMembers.accountId, accountId),
        eq(teamMembers.memberUserId, actorUserId),
        eq(teamMembers.status, "active"),
        sql`lower(trim(${teamMembers.email})) = lower(trim(${setters.email}))`,
      ),
    )
    .where(and(eq(setters.userId, accountId), eq(setters.active, true)))
    .orderBy(asc(setters.name), asc(setters.id))
    .limit(1);
  if (memberSetter) return memberSetter;

  const [setter] = await db
    .select({ id: setters.id, name: setters.name })
    .from(setters)
    .innerJoin(users, sql`lower(trim(${setters.email})) = lower(trim(${users.email}))`)
    .where(and(eq(setters.userId, accountId), eq(users.id, actorUserId), eq(setters.active, true)))
    .orderBy(asc(setters.name), asc(setters.id))
    .limit(1);
  return setter ?? null;
}

export async function getCrmSetters(accountId: string): Promise<Array<{ id: string; userId: string; name: string; active: boolean }>> {
  return db
    .select({ id: setters.id, userId: setters.userId, name: setters.name, active: setters.active })
    .from(setters)
    .innerJoin(
      teamMembers,
      and(
        eq(teamMembers.accountId, accountId),
        ne(teamMembers.status, "removed"),
        sql`lower(trim(${teamMembers.email})) = lower(trim(${setters.email}))`,
      ),
    )
    .where(eq(setters.userId, accountId))
    .orderBy(asc(setters.name));
}

export type CrmLeadPagination = { limit?: number; offset?: number };

function buildCrmLeadConditions(accountId: string, filters: CrmLeadFilters, now: Date): SQL[] {
  const conditions: SQL[] = [eq(leads.accountId, accountId)];
  if (filters.platform) conditions.push(eq(leads.platform, filters.platform));
  if (filters.stage) conditions.push(eq(leads.crmStage, filters.stage));
  if (filters.outcome) conditions.push(eq(leads.crmOutcome, filters.outcome));
  if (filters.excludeLost) conditions.push(ne(leads.crmOutcome, "lost"));
  if (filters.contactState) conditions.push(eq(leads.contactState, filters.contactState));
  if (filters.respondedOnly) conditions.push(or(sql`${leads.respondedAt} is not null`, inArray(leads.crmStage, CRM_LEAD_STAGES.filter(crmStageImpliesResponse))) ?? sql`false`);
  if (filters.qualificationOnly) conditions.push(sql`${leads.qualificationNote} is not null and length(trim(${leads.qualificationNote})) > 0`);
  if (filters.eventType) {
    const eventConditions = [
      eq(crmLeadEvents.accountId, accountId),
      eq(crmLeadEvents.leadId, leads.id),
      eq(crmLeadEvents.type, filters.eventType),
    ];
    if (filters.eventFrom && !Number.isNaN(Date.parse(filters.eventFrom))) eventConditions.push(gte(sql`coalesce(${crmLeadEvents.occurredAt}, ${crmLeadEvents.createdAt})`, new Date(`${filters.eventFrom}T00:00:00.000Z`).toISOString()));
    if (filters.eventTo && !Number.isNaN(Date.parse(filters.eventTo))) eventConditions.push(lte(sql`coalesce(${crmLeadEvents.occurredAt}, ${crmLeadEvents.createdAt})`, new Date(`${filters.eventTo}T23:59:59.999Z`).toISOString()));
    conditions.push(exists(db.select({ id: crmLeadEvents.id }).from(crmLeadEvents).where(and(...eventConditions))));
  }
  if (filters.statusFrom || filters.statusTo || filters.kpiMetric) {
    const statusFrom = filters.statusFrom && !Number.isNaN(Date.parse(filters.statusFrom))
      ? new Date(`${filters.statusFrom}T00:00:00.000Z`)
      : null;
    const statusTo = filters.statusTo && !Number.isNaN(Date.parse(filters.statusTo))
      ? new Date(`${filters.statusTo}T23:59:59.999Z`)
      : now;
    const effectiveStatusTo = statusTo > now ? now : statusTo;
    const dateRange = (at: SQLWrapper) => [
      ...(statusFrom ? [gte(at, statusFrom)] : []),
      lte(at, effectiveStatusTo),
    ];
    const stageTransitionInRange = (toStage: CrmLeadStage, tableAlias: string, fromStage?: CrmLeadStage) => {
      const history = alias(crmLeadStageHistory, tableAlias);
      return exists(db.select({ id: history.id }).from(history).where(and(
        eq(history.accountId, accountId),
        eq(history.leadId, leads.id),
        eq(history.toStage, toStage),
        ...(fromStage ? [eq(history.fromStage, fromStage)] : []),
        ...dateRange(history.changedAt),
      )));
    };
    const eventInRange = (eventType: CrmEventType, tableAlias: string, useBookingCaptureTime = false) => {
      const event = alias(crmLeadEvents, tableAlias);
      const occurredAt = useBookingCaptureTime
        ? sql`case when ${event.metadata}->>'bookingMode' = 'native_crm' then coalesce(${event.capturedAt}, ${event.createdAt}) else coalesce(${event.occurredAt}, ${event.capturedAt}, ${event.createdAt}) end`
        : sql`coalesce(${event.occurredAt}, ${event.capturedAt}, ${event.createdAt})`;
      return exists(db.select({ id: event.id }).from(event).where(and(
        eq(event.accountId, accountId),
        eq(event.leadId, leads.id),
        eq(event.type, eventType),
        ...(eventType === "first_message_sent" ? [sql`(
          ${event.metadata}->>'confirmedFrom' in ('crm', 'capture')
          or ${event.metadata}->>'selectedAtCapture' = 'true'
          or ${event.metadata}->>'source' = 'crm_import'
          or (
            ${event.source} = 'migration'
            and ${event.sourceEventKey} = ('migration:first-message:' || ${leads.id}::text)
            and ${event.occurredAt} is not null
          )
        )`] : []),
        ...dateRange(occurredAt),
      )));
    };
    const latestStatusInRange = (historyAlias: string, newerAlias: string) => {
      const history = alias(crmLeadStageHistory, historyAlias);
      const newerHistory = alias(crmLeadStageHistory, newerAlias);
      return exists(db.select({ id: history.id }).from(history).where(and(
        eq(history.accountId, accountId),
        eq(history.leadId, leads.id),
        eq(history.toStage, leads.crmStage),
        ...dateRange(history.changedAt),
        not(exists(db.select({ id: newerHistory.id }).from(newerHistory).where(and(
          eq(newerHistory.accountId, accountId),
          eq(newerHistory.leadId, leads.id),
          gt(newerHistory.changedAt, history.changedAt),
          lte(newerHistory.changedAt, now),
        )))),
      )));
    };

    const unrecordedMessageStage = and(
      inArray(leads.crmStage, ["first_message_sent", "conversation_in_progress", "value_content_sent", "call_proposed", "call_booked"]),
      or(
        and(eq(leads.crmStage, "first_message_sent"), ...dateRange(leads.createdAt)),
        latestStatusInRange("crm_kpi_latest_message_stage", "crm_kpi_newer_message_stage"),
      ),
      not(exists(db.select({ id: crmLeadEvents.id }).from(crmLeadEvents).where(and(
        eq(crmLeadEvents.accountId, accountId),
        eq(crmLeadEvents.leadId, leads.id),
        eq(crmLeadEvents.type, "first_message_sent"),
        sql`(
          ${crmLeadEvents.metadata}->>'confirmedFrom' in ('crm', 'capture')
          or ${crmLeadEvents.metadata}->>'selectedAtCapture' = 'true'
          or ${crmLeadEvents.metadata}->>'source' = 'crm_import'
          or (
            ${crmLeadEvents.source} = 'migration'
            and ${crmLeadEvents.sourceEventKey} = ('migration:first-message:' || ${leads.id}::text)
            and ${crmLeadEvents.occurredAt} is not null
          )
        )`,
      )))),
      not(exists(db.select({ id: crmLeadStageHistory.id }).from(crmLeadStageHistory).where(and(
        eq(crmLeadStageHistory.accountId, accountId),
        eq(crmLeadStageHistory.leadId, leads.id),
        isNull(crmLeadStageHistory.fromStage),
        eq(crmLeadStageHistory.toStage, "first_message_sent"),
      )))),
    );

    if (filters.kpiMetric === "messages") {
      conditions.push(or(
        eventInRange("first_message_sent", "crm_kpi_message_event"),
        stageTransitionInRange("first_message_sent", "crm_kpi_message_stage"),
        unrecordedMessageStage,
      ) ?? sql`false`);
    }
    if (filters.kpiMetric === "conversations") {
      conditions.push(eq(leads.crmStage, "conversation_in_progress"), ne(leads.crmOutcome, "lost"), ne(leads.crmOutcome, "sold"), latestStatusInRange("crm_kpi_latest_conversation", "crm_kpi_newer_conversation"));
    }
    if (filters.kpiMetric === "valueContent") {
      conditions.push(eq(leads.crmStage, "value_content_sent"), ne(leads.crmOutcome, "lost"), ne(leads.crmOutcome, "sold"), latestStatusInRange("crm_kpi_latest_value_content", "crm_kpi_newer_value_content"));
    }
    if (filters.kpiMetric === "responses") {
      conditions.push(or(
        eventInRange("response_received", "crm_kpi_response_event"),
        stageTransitionInRange("conversation_in_progress", "crm_kpi_response_stage", "first_message_sent"),
      ) ?? sql`false`);
    }
    if (filters.kpiMetric === "callsProposed") {
      conditions.push(or(
        eventInRange("call_proposed", "crm_kpi_proposed_event"),
        stageTransitionInRange("call_proposed", "crm_kpi_proposed_stage"),
      ) ?? sql`false`);
    }
    if (filters.kpiMetric === "callsBooked") {
      const linkedCall = alias(salesCalls, "crm_kpi_linked_call");
      const callLink = alias(crmCallLinks, "crm_kpi_call_link");
      conditions.push(or(
        eventInRange("call_booked", "crm_kpi_booked_event", true),
        stageTransitionInRange("call_booked", "crm_kpi_booked_stage"),
        exists(db.select({ id: linkedCall.id }).from(linkedCall).innerJoin(callLink, and(
          eq(callLink.salesCallId, linkedCall.id),
          eq(callLink.accountId, accountId),
        )).where(and(
          eq(linkedCall.userId, accountId),
          eq(callLink.leadId, leads.id),
          ...dateRange(sql`coalesce(${callLink.linkedAt}, ${linkedCall.createdAt})`),
        ))),
      ) ?? sql`false`);
    }
    if (filters.kpiSetterId) conditions.push(eq(leads.setterId, filters.kpiSetterId));
  }
  if (filters.responsibleSetterId) conditions.push(eq(leads.setterId, filters.responsibleSetterId));
  if (filters.offerId) conditions.push(eq(leads.offerId, filters.offerId));
  if (filters.source) conditions.push(eq(leads.source, filters.source as typeof leads.source.enumValues[number]));
  if (filters.createdFrom) conditions.push(gte(leads.createdAt, new Date(`${filters.createdFrom}T00:00:00.000Z`)));
  if (filters.createdTo) conditions.push(lte(leads.createdAt, new Date(`${filters.createdTo}T23:59:59.999Z`)));
  if (filters.overdueActionOnly) {
    conditions.push(exists(db.select({ id: crmActions.id }).from(crmActions).where(and(eq(crmActions.accountId, accountId), eq(crmActions.leadId, leads.id), eq(crmActions.status, "open"), lt(crmActions.dueAt, now)))));
  }
  if (filters.search) {
    const pattern = `%${filters.search}%`;
    const normalizedSearch = normalizeSearchText(filters.search);
    conditions.push(or(
      ilike(leads.displayName, pattern),
      ilike(leads.firstName, pattern),
      ilike(leads.lastName, pattern),
      ilike(leads.normalizedHandle, pattern),
      ilike(leads.email, pattern),
      ilike(leads.phone, pattern),
      ...(normalizedSearch ? [exists(db.select({ id: crmLeadProfiles.id }).from(crmLeadProfiles).where(and(
        eq(crmLeadProfiles.accountId, accountId),
        eq(crmLeadProfiles.leadId, leads.id),
        or(eq(crmLeadProfiles.searchNameNormalized, normalizedSearch), ilike(crmLeadProfiles.normalizedHandle, pattern)),
      )))] : []),
    ) ?? eq(leads.id, "00000000-0000-0000-0000-000000000000"));
  }

  return conditions;
}

async function getCrmLeadItemsByConditions(accountId: string, conditions: SQL[], pagination: CrmLeadPagination): Promise<CrmLeadListItem[]> {
  const limit = normalizeCrmLeadLimit(pagination.limit);
  const offset = Math.max(pagination.offset ?? 0, 0);
  const rows = await db
    .select({ lead: leads, setterName: setters.name })
    .from(leads)
    .leftJoin(setters, eq(leads.setterId, setters.id))
    .where(and(...conditions))
    .orderBy(desc(leads.updatedAt), asc(leads.id))
    .limit(limit)
    .offset(offset);
  return getCrmLeadItemsFromRows(accountId, rows);
}

type CrmLeadJoinedRow = { lead: LeadDatabaseRow; setterName: string | null };

async function getCrmLeadItemsFromRows(accountId: string, rows: CrmLeadJoinedRow[]): Promise<CrmLeadListItem[]> {
  if (rows.length === 0) return [];
  const leadIds = rows.map(({ lead }) => lead.id);
  const [nextActions, nextCalls, profiles] = await Promise.all([
    getNextActions(accountId, leadIds),
    getNextCalls(accountId, leadIds),
    getCrmLeadProfiles(accountId, leadIds),
  ]);
  return rows.map(({ lead, setterName }) => ({
    ...addProfilesToLeadItem(toLeadItem(lead, setterName, nextCalls.get(lead.id) ?? null), profiles),
    nextAction: nextActions.get(lead.id) ?? null,
  }));
}

export async function getCrmLeads(accountId: string, filters: CrmLeadFilters = {}, pagination: CrmLeadPagination = {}): Promise<CrmLeadListItem[]> {
  const conditions = buildCrmLeadConditions(accountId, filters, new Date());
  return getCrmLeadItemsByConditions(accountId, conditions, pagination);
}

export type CrmLeadPage = { leads: CrmLeadListItem[]; totalCount: number };

type CrmPipelineFilters = Pick<CrmLeadFilters, "search" | "source">;

export type CrmPipelineBoard = {
  columns: CrmPipelineColumn[];
  outcomes: CrmPipelineConfig["outcomes"];
  pipelineConfigRevision: number;
  pages: Record<string, CrmLeadPage>;
};

type CrmPipelineSnapshot = { config: CrmPipelineConfig; revision: number };

async function getPipelineSnapshot(accountId: string): Promise<CrmPipelineSnapshot> {
  const [row] = await db.select().from(crmPipelineConfigs).where(eq(crmPipelineConfigs.accountId, accountId));
  return row ? { config: crmPipelineConfigSchema.parse(row.config), revision: row.revision } : { config: DEFAULT_CRM_PIPELINE, revision: 1 };
}

async function getPipelineConfig(accountId: string): Promise<CrmPipelineConfig> {
  return (await getPipelineSnapshot(accountId)).config;
}

export async function getCrmLeadPipelinePlacement(accountId: string, leadId: string): Promise<{ columnId: string; leadRevision: number; configRevision: number } | null> {
  const [lead] = await db.select({
    pipelineColumnId: leads.pipelineColumnId,
    pipelinePlacementRevision: leads.pipelinePlacementRevision,
    crmStage: leads.crmStage,
    crmOutcome: leads.crmOutcome,
  }).from(leads).where(and(eq(leads.accountId, accountId), eq(leads.id, leadId))).limit(1);
  if (!lead) return null;
  const { config, revision: configRevision } = await getPipelineSnapshot(accountId);
  const columnId = lead.crmOutcome === "sold" && config.outcomes.sold
    ? config.outcomes.sold
    : lead.crmOutcome === "lost" && config.outcomes.lost
      ? config.outcomes.lost
      : lead.pipelineColumnId ?? crmPipelineDefaultColumn(config, lead.crmStage);
  return { columnId, leadRevision: lead.pipelinePlacementRevision, configRevision };
}

export async function getCrmLeadPipelineColumnId(accountId: string, leadId: string): Promise<string | null> {
  return (await getCrmLeadPipelinePlacement(accountId, leadId))?.columnId ?? null;
}

async function lockPipelineConfig(tx: CrmTransaction, accountId: string): Promise<CrmPipelineSnapshot> {
  await tx.insert(crmPipelineConfigs).values({ accountId, config: DEFAULT_CRM_PIPELINE }).onConflictDoNothing();
  const [row] = await tx.select().from(crmPipelineConfigs).where(eq(crmPipelineConfigs.accountId, accountId)).for("update");
  return { config: crmPipelineConfigSchema.parse(row.config), revision: row.revision };
}

function pipelineColumnCondition(config: CrmPipelineConfig, id: string): SQL {
  const implicitStages = CRM_LEAD_STAGES.filter((stage) => crmPipelineDefaultColumn(config, stage) === id);
  const operational = and(
    ne(leads.crmOutcome, "lost"),
    ...(config.outcomes.sold ? [ne(leads.crmOutcome, "sold")] : []),
    or(
      eq(leads.pipelineColumnId, id),
      and(isNull(leads.pipelineColumnId), inArray(leads.crmStage, implicitStages)),
    ),
  );
  const terminal = or(
    config.outcomes.sold === id ? eq(leads.crmOutcome, "sold") : undefined,
    config.outcomes.lost === id ? eq(leads.crmOutcome, "lost") : undefined,
  );
  return or(operational, terminal) ?? sql`false`;
}

async function getPipelineColumnRows(accountId: string, config: CrmPipelineConfig, id: string, filters: CrmPipelineFilters, pagination: CrmLeadPagination) {
  const conditions = [
    ...buildCrmLeadConditions(accountId, {
      ...filters,
      excludeLost: !config.outcomes.lost,
      ...(config.outcomes.sold ? { outcome: undefined } : {}),
    }, new Date()),
    pipelineColumnCondition(config, id),
  ];
  const limit = normalizeCrmLeadLimit(pagination.limit ?? CRM_PIPELINE_STAGE_PAGE_SIZE);
  const offset = Math.max(pagination.offset ?? 0, 0);
  const [countRows, rows] = await Promise.all([
    db.select({ value: count() }).from(leads).where(and(...conditions)),
    db.select({ lead: leads, setterName: setters.name }).from(leads).leftJoin(setters, eq(leads.setterId, setters.id)).where(and(...conditions)).orderBy(desc(leads.updatedAt), asc(leads.id)).limit(limit).offset(offset),
  ]);
  return { id, rows, totalCount: Number(countRows[0]?.value ?? 0) };
}

export async function getCrmPipelineStagePages(accountId: string, filters: CrmPipelineFilters = {}, pagination: CrmLeadPagination = {}): Promise<CrmPipelineBoard> {
  const { config, revision } = await getPipelineSnapshot(accountId);
  const columnRows = await Promise.all(config.columns.map(({ id }) => getPipelineColumnRows(accountId, config, id, filters, pagination)));
  const allItems = await getCrmLeadItemsFromRows(accountId, columnRows.flatMap(({ rows }) => rows));
  const itemById = new Map(allItems.map((lead) => [lead.id, lead]));
  const pages = Object.fromEntries(columnRows.map(({ id, rows, totalCount }) => [id, {
    leads: rows.flatMap(({ lead }) => {
      const item = itemById.get(lead.id);
      return item ? [item] : [];
    }),
    totalCount,
  }]));
  return { columns: config.columns, outcomes: config.outcomes, pipelineConfigRevision: revision, pages };
}

export async function getCrmPipelineColumnPage(accountId: string, id: string, filters: CrmPipelineFilters, offset: number): Promise<CrmLeadPage | null> {
  const config = await getPipelineConfig(accountId);
  if (!config.columns.some((column) => column.id === id)) return null;
  const { rows, totalCount } = await getPipelineColumnRows(accountId, config, id, filters, { offset });
  return { leads: await getCrmLeadItemsFromRows(accountId, rows), totalCount };
}

export async function changeCrmPipelineColumns(accountId: string, actorUserId: string, mutation: z.infer<typeof crmPipelineColumnMutationSchema>): Promise<boolean> {
  return db.transaction(async (tx) => {
    const { config } = await lockPipelineConfig(tx, accountId);
    const columns = [...config.columns];
    const index = mutation.type === "outcomes" ? -1 : columns.findIndex(({ id }) => id === mutation.id);
    const redirects = { ...config.redirects };
    const outcomes = { ...config.outcomes };

    if (mutation.type === "outcomes") {
      if (mutation.sold && mutation.sold === mutation.lost) return false;
      if ((mutation.sold && !columns.some(({ id }) => id === mutation.sold)) || (mutation.lost && !columns.some(({ id }) => id === mutation.lost))) return false;
      if (!columns.some(({ id }) => id === mutation.soldRedirect && id !== mutation.sold && id !== mutation.lost)) return false;
      if (!columns.some(({ id }) => id === mutation.lostRedirect && id !== mutation.sold && id !== mutation.lost)) return false;
      outcomes.sold = mutation.sold;
      outcomes.lost = mutation.lost;
      for (const stage of CRM_LEAD_STAGES) {
        const current = crmPipelineDefaultColumn(config, stage);
        if (current === mutation.sold) redirects[stage] = mutation.soldRedirect;
        if (current === mutation.lost) redirects[stage] = mutation.lostRedirect;
      }
    } else if (mutation.type === "add") {
      if (index >= 0) return true;
      if (columns.length >= CRM_PIPELINE_COLUMN_LIMIT) return false;
      columns.push({ id: mutation.id, name: mutation.name, color: mutation.color });
    } else {
      if (index < 0) return mutation.type === "remove";
      const column = columns[index];
      if (mutation.type === "edit") {
        if (mutation.name === null && !crmPipelineSystemStage(column.id)) return false;
        columns[index] = { ...column, name: mutation.name, color: mutation.color };
      } else if (mutation.type === "reorder") {
        const nextIndex = index + mutation.direction;
        if (nextIndex < 0 || nextIndex >= columns.length) return false;
        columns[index] = columns[nextIndex];
        columns[nextIndex] = column;
      } else {
        const destination = columns.find(({ id }) => id === mutation.destination && id !== column.id);
        if (!destination) return false;
        const condition = pipelineColumnCondition(config, column.id);
        await tx.execute(sql`
          with moved as (
            update ${leads}
            set pipeline_column_id = case when pipeline_column_id is null then null else ${destination.id} end
            where ${leads.accountId} = ${accountId} and ${condition}
            returning id
          )
          insert into public.crm_lead_events (account_id, lead_id, actor_user_id, type, source, occurred_at, captured_at, metadata)
          select ${accountId}, id, ${actorUserId}, 'pipeline_column_changed', 'app', now(), now(),
            jsonb_build_object('fromColumn', ${column.id}::text, 'toColumn', ${destination.id}::text, 'reason', 'column_removed')
          from moved
        `);
        for (const stage of CRM_LEAD_STAGES) {
          if (crmPipelineDefaultColumn(config, stage) === column.id) redirects[stage] = destination.id;
        }
        if (outcomes.sold === column.id) outcomes.sold = destination.id;
        if (outcomes.lost === column.id) outcomes.lost = destination.id;
        columns.splice(index, 1);
      }
    }

    const parsedConfig = crmPipelineConfigSchema.safeParse({ columns, redirects, outcomes });
    if (!parsedConfig.success) return false;
    await tx.update(crmPipelineConfigs).set({ config: parsedConfig.data, revision: sql`${crmPipelineConfigs.revision} + 1` }).where(eq(crmPipelineConfigs.accountId, accountId));
    return true;
  });
}

export async function moveCrmPipelineLead(accountId: string, leadId: string, columnId: string, actorUserId: string, operationId: string, expectedColumnId?: string, expectedLeadRevision?: number, expectedConfigRevision?: number, source: CrmEventSource = "app"): Promise<boolean> {
  return db.transaction(async (tx) => {
    const { config, revision: configRevision } = await lockPipelineConfig(tx, accountId);
    const [lead] = await tx.select().from(leads).where(and(eq(leads.id, leadId), eq(leads.accountId, accountId))).for("update");
    if (!lead) return false;
    const eventKey = `pipeline:${operationId}`;
    const [previousEvent] = await tx.select({ metadata: crmLeadEvents.metadata }).from(crmLeadEvents).where(and(
      eq(crmLeadEvents.accountId, accountId),
      eq(crmLeadEvents.leadId, leadId),
      eq(crmLeadEvents.type, "pipeline_column_changed"),
      eq(crmLeadEvents.sourceEventKey, eventKey),
    ));
    if (previousEvent) {
      const metadata = previousEvent.metadata as { toColumn?: unknown } | null;
      return metadata?.toColumn === columnId;
    }
    if (lead.crmOutcome === "lost" || lead.crmOutcome === "sold") return false;
    if (!config.columns.some(({ id }) => id === columnId)) return false;
    if (config.outcomes.sold === columnId || config.outcomes.lost === columnId) return false;
    if (expectedLeadRevision !== undefined && lead.pipelinePlacementRevision !== expectedLeadRevision) return false;
    if (expectedConfigRevision !== undefined && configRevision !== expectedConfigRevision) return false;
    const previousColumn = lead.pipelineColumnId ?? crmPipelineDefaultColumn(config, lead.crmStage);
    if (previousColumn === columnId) return true;

    if (expectedColumnId && previousColumn !== expectedColumnId) return false;
    const systemStage = crmPipelineSystemStage(columnId);
    if (systemStage) await changeCrmStageInTransaction(tx, accountId, leadId, systemStage, actorUserId, source, eventKey);
    await tx.update(leads).set({
      pipelineColumnId: systemStage ? null : columnId,
    }).where(and(eq(leads.id, leadId), eq(leads.accountId, accountId)));
    const movedAt = new Date();
    await tx.insert(crmLeadEvents).values(eventValues({
      accountId, leadId, actorUserId, type: "pipeline_column_changed", source,
      sourceEventKey: eventKey, occurredAt: movedAt, capturedAt: movedAt,
      metadata: { fromColumn: previousColumn, toColumn: columnId },
    }));
    return true;
  });
}

export async function getCrmLeadsPage(accountId: string, filters: CrmLeadFilters = {}, pagination: CrmLeadPagination = {}): Promise<CrmLeadPage> {
  const conditions = buildCrmLeadConditions(accountId, filters, new Date());
  const [countRow] = await db.select({ value: count() }).from(leads).where(and(...conditions));
  const pageLeads = await getCrmLeadItemsByConditions(accountId, conditions, pagination);
  return { leads: pageLeads, totalCount: Number(countRow?.value ?? 0) };
}

export async function getCrmLead(accountId: string, leadId: string): Promise<CrmLeadDetails | null> {
  const [row] = await db
    .select({ lead: leads, setterName: setters.name })
    .from(leads)
    .leftJoin(setters, eq(leads.setterId, setters.id))
    .where(and(eq(leads.id, leadId), eq(leads.accountId, accountId)))
    .limit(1);
  if (!row) return null;

  const [comments, events, stageHistory, responsibilityHistory, actions, calls, profiles] = await Promise.all([
    db.select({ comment: leadComments, author: { displayName: users.displayName, email: users.email } }).from(leadComments).innerJoin(leads, and(eq(leadComments.leadId, leads.id), eq(leads.accountId, accountId))).leftJoin(users, eq(leadComments.userId, users.id)).where(eq(leadComments.leadId, leadId)).orderBy(asc(leadComments.createdAt)),
    db.select({ event: crmLeadEvents, actor: { displayName: users.displayName, email: users.email } }).from(crmLeadEvents).leftJoin(users, eq(crmLeadEvents.actorUserId, users.id)).where(and(eq(crmLeadEvents.accountId, accountId), eq(crmLeadEvents.leadId, leadId))).orderBy(asc(crmLeadEvents.createdAt)),
    db.select({ history: crmLeadStageHistory, actor: { displayName: users.displayName, email: users.email }, setterName: setters.name }).from(crmLeadStageHistory).leftJoin(users, eq(crmLeadStageHistory.actorUserId, users.id)).leftJoin(setters, eq(crmLeadStageHistory.responsibleSetterId, setters.id)).where(and(eq(crmLeadStageHistory.accountId, accountId), eq(crmLeadStageHistory.leadId, leadId))).orderBy(asc(crmLeadStageHistory.changedAt)),
    db.select().from(crmResponsibilityHistory).where(and(eq(crmResponsibilityHistory.accountId, accountId), eq(crmResponsibilityHistory.leadId, leadId))).orderBy(asc(crmResponsibilityHistory.changedAt)),
    getCrmActions(accountId, { status: undefined, responsibleUserId: undefined, leadId }),
    getCrmCalls(accountId, leadId),
    getCrmLeadProfiles(accountId, [leadId]),
  ]);

  return {
    ...toLeadItem(row.lead, row.setterName, calls.find((call) => call.attendance !== "cancelled" && new Date(call.scheduledAt).getTime() >= Date.now()) ? (() => {
      const nextCall = calls.find((call) => call.attendance !== "cancelled" && new Date(call.scheduledAt).getTime() >= Date.now());
      return nextCall ? { id: nextCall.id, scheduledAt: nextCall.scheduledAt, timeZone: nextCall.eventTimeZone, closer: nextCall.closer, source: nextCall.source, attendance: nextCall.attendance, outcome: nextCall.outcome } : null;
    })() : null, profiles.get(leadId) ?? []),
    nextAction: (await getNextActions(accountId, [leadId])).get(leadId) ?? null,
    comments: comments.map(({ comment, author }) => ({ id: comment.id, userId: comment.userId, body: comment.body, createdAt: comment.createdAt.toISOString(), authorName: author?.displayName || author?.email || null })),
    events: events.map(({ event, actor }) => toEventView(event, actor?.displayName || actor?.email || null)),
    stageHistory: stageHistory.map(({ history, actor, setterName }) => toStageHistoryView(history, actor?.displayName || actor?.email || null, setterName)),
    responsibilityHistory: responsibilityHistory.map(toResponsibilityHistoryView),
    actions,
    calls,
  };
}

export async function resolveCrmProfile(accountId: string, captured: CrmCapturedProfile): Promise<CrmProfileResolution> {
  const exactProfile = captured.canonicalProfileUrl
    ? db
        .select({ lead: leads, setterName: setters.name, profile: crmLeadProfiles })
        .from(crmLeadProfiles)
        .innerJoin(leads, and(eq(crmLeadProfiles.leadId, leads.id), eq(leads.accountId, accountId)))
        .leftJoin(setters, eq(leads.setterId, setters.id))
        .where(and(eq(crmLeadProfiles.accountId, accountId), eq(crmLeadProfiles.platform, captured.platform), eq(crmLeadProfiles.canonicalProfileUrl, captured.canonicalProfileUrl)))
        .limit(1)
    : Promise.resolve([] as Array<{ lead: typeof leads.$inferSelect; setterName: string | null; profile: typeof crmLeadProfiles.$inferSelect }>);
  const legacyExact = captured.canonicalProfileUrl
    ? db
        .select({ lead: leads, setterName: setters.name })
        .from(leads)
        .leftJoin(setters, eq(leads.setterId, setters.id))
        .where(and(
          eq(leads.accountId, accountId),
          eq(leads.canonicalProfileUrl, captured.canonicalProfileUrl),
          captured.platform === "whatsapp"
            ? or(eq(leads.platform, "whatsapp"), eq(leads.source, "whatsapp"))
            : eq(leads.platform, captured.platform),
        ))
        .limit(1)
    : Promise.resolve([] as Array<{ lead: typeof leads.$inferSelect; setterName: string | null }>);
  const [profileExactResult, legacyExactResult] = await Promise.all([exactProfile, legacyExact]);
  const exactProfileRow = profileExactResult[0];
  if (exactProfileRow) {
    const profiles = await getCrmLeadProfiles(accountId, [exactProfileRow.lead.id]);
    return { kind: "known", lead: addProfilesToLeadItem(toLeadItem(exactProfileRow.lead, exactProfileRow.setterName), profiles) };
  }
  const legacyExactRow = legacyExactResult[0];
  if (legacyExactRow) {
    const profiles = await getCrmLeadProfiles(accountId, [legacyExactRow.lead.id]);
    return { kind: "known", lead: addProfilesToLeadItem(toLeadItem(legacyExactRow.lead, legacyExactRow.setterName), profiles) };
  }

  const normalizedName = normalizeSearchText(captured.displayName || `${captured.firstName} ${captured.lastName}`);
  const normalizedHandle = normalizeSearchText(captured.normalizedHandle);
  const normalizedPhone = captured.phone ? normalizePhoneForCountry(captured.phone).normalized : null;
  const normalizedEmail = normalizeEmail(captured.email);
  const contactCandidates = (normalizedPhone || normalizedEmail)
    ? await db
      .select({ lead: leads, setterName: setters.name })
      .from(leads)
      .leftJoin(setters, eq(leads.setterId, setters.id))
      .where(and(
        eq(leads.accountId, accountId),
        or(
          ...(normalizedPhone ? [eq(leads.phoneNormalized, normalizedPhone)] : []),
          ...(normalizedEmail ? [eq(leads.emailNormalized, normalizedEmail)] : []),
        ),
      ))
      .orderBy(desc(leads.updatedAt), asc(leads.id))
      .limit(20)
    : [];
  if (contactCandidates.length > 0) {
    const profiles = await getCrmLeadProfiles(accountId, contactCandidates.map(({ lead }) => lead.id));
    return {
      kind: "ambiguous",
      profile: captured,
      candidates: contactCandidates.slice(0, 5).map(({ lead, setterName }) => ({
        ...addProfilesToLeadItem(toLeadItem(lead, setterName), profiles),
        matchSignals: [
          ...(normalizedPhone && lead.phoneNormalized === normalizedPhone ? ["phone"] : []),
          ...(normalizedEmail && lead.emailNormalized === normalizedEmail ? ["email"] : []),
        ],
        matchScore: 100,
      })),
    };
  }
  const profileCandidates = await db
    .select({ lead: leads, setterName: setters.name, profile: crmLeadProfiles })
    .from(crmLeadProfiles)
    .innerJoin(leads, and(eq(crmLeadProfiles.leadId, leads.id), eq(leads.accountId, accountId)))
    .leftJoin(setters, eq(leads.setterId, setters.id))
    .where(and(
      eq(crmLeadProfiles.accountId, accountId),
      or(
        ...(captured.normalizedHandle ? [eq(crmLeadProfiles.normalizedHandle, captured.normalizedHandle)] : []),
        ...(normalizedName ? [eq(crmLeadProfiles.searchNameNormalized, normalizedName)] : []),
      ),
    ))
    .orderBy(desc(crmLeadProfiles.updatedAt), asc(crmLeadProfiles.id))
    .limit(20);

  const legacyPattern = normalizedName ? `%${captured.displayName.trim()}%` : `%${captured.normalizedHandle}%`;
  const legacyCandidates = await db
    .select({ lead: leads, setterName: setters.name })
    .from(leads)
    .leftJoin(setters, eq(leads.setterId, setters.id))
    .where(and(
      eq(leads.accountId, accountId),
      or(
        eq(leads.normalizedHandle, captured.normalizedHandle),
        ilike(leads.displayName, legacyPattern),
        ilike(leads.firstName, legacyPattern),
        ilike(leads.lastName, legacyPattern),
      ),
    ))
    .orderBy(desc(leads.updatedAt), asc(leads.id))
    .limit(20);

  const candidateById = new Map<string, { lead: LeadDatabaseRow; setterName: string | null; signals: Set<string>; score: number }>();
  for (const row of profileCandidates) {
    const nameMatch = Boolean(normalizedName && row.profile.searchNameNormalized === normalizedName);
    const handleMatch = row.profile.normalizedHandle === captured.normalizedHandle || normalizeSearchText(row.profile.normalizedHandle) === normalizedHandle;
    const existing = candidateById.get(row.lead.id) ?? { lead: row.lead, setterName: row.setterName, signals: new Set<string>(), score: 0 };
    if (handleMatch) { existing.signals.add("handle"); existing.score = Math.max(existing.score, 90); }
    if (nameMatch) { existing.signals.add("name"); existing.score = Math.max(existing.score, 75); }
    candidateById.set(row.lead.id, existing);
  }
  for (const row of legacyCandidates) {
    const nameMatch = normalizedName && normalizeSearchText(leadDisplayName(row.lead)) === normalizedName;
    const handleMatch = row.lead.normalizedHandle === captured.normalizedHandle || normalizeSearchText(row.lead.normalizedHandle) === normalizedHandle;
    const existing = candidateById.get(row.lead.id) ?? { lead: row.lead, setterName: row.setterName, signals: new Set<string>(), score: 0 };
    if (handleMatch) { existing.signals.add("handle"); existing.score = Math.max(existing.score, 90); }
    if (nameMatch) { existing.signals.add("name"); existing.score = Math.max(existing.score, 75); }
    if (!existing.score) existing.signals.add("display_name");
    candidateById.set(row.lead.id, existing);
  }

  if (candidateById.size === 0 && normalizedName) {
    const approximateRows = await db
      .select({ lead: leads, setterName: setters.name, profile: crmLeadProfiles })
      .from(crmLeadProfiles)
      .innerJoin(leads, and(eq(crmLeadProfiles.leadId, leads.id), eq(leads.accountId, accountId)))
      .leftJoin(setters, eq(leads.setterId, setters.id))
      .where(and(eq(crmLeadProfiles.accountId, accountId), ilike(crmLeadProfiles.searchNameNormalized, `${normalizedName.slice(0, 32)}%`)))
      .orderBy(desc(crmLeadProfiles.updatedAt), asc(crmLeadProfiles.id))
      .limit(5);
    for (const row of approximateRows) {
      candidateById.set(row.lead.id, { lead: row.lead, setterName: row.setterName, signals: new Set(["approximate"]), score: 40 });
    }
  }
  const boundedCandidateRows = [...candidateById.values()]
    .sort((left, right) => right.score - left.score || right.lead.updatedAt.getTime() - left.lead.updatedAt.getTime() || left.lead.id.localeCompare(right.lead.id))
    .slice(0, 5);
  if (boundedCandidateRows.length === 0) return { kind: "unknown", profile: captured };
  const profiles = await getCrmLeadProfiles(accountId, boundedCandidateRows.map((candidate) => candidate.lead.id));
  const candidateItems = boundedCandidateRows.map(({ lead, setterName, signals, score }) => ({
    ...addProfilesToLeadItem(toLeadItem(lead, setterName), profiles),
    matchSignals: [...signals],
    matchScore: score,
  }));
  return { kind: "ambiguous", profile: captured, candidates: candidateItems };
}

export async function searchCrmProfileCandidates(accountId: string, query: string): Promise<CrmLeadListItem[]> {
  const trimmed = query.trim();
  if (trimmed.length < 2) return [];
  const normalized = normalizeSearchText(trimmed);
  const queryEmail = normalizeEmail(trimmed);
  const pattern = `%${trimmed.replace(/[\\%_]/g, "\\$&")}%`;
  const linkedInHandle = /^(?:https?:\/\/(?:www\.)?linkedin\.com\/(?:in|company)\/|@?[^\s/?#]+$)/i.test(trimmed)
    ? normalizeHandle("linkedin", trimmed)
    : "";
  const rows = await db
    .select({ lead: leads, setterName: setters.name })
    .from(leads)
    .leftJoin(setters, eq(leads.setterId, setters.id))
    .where(and(
      eq(leads.accountId, accountId),
      or(
        ilike(leads.displayName, pattern),
        ilike(leads.firstName, pattern),
        ilike(leads.lastName, pattern),
        ilike(leads.normalizedHandle, pattern),
        ilike(leads.email, pattern),
        ilike(leads.phone, pattern),
        ...(linkedInHandle ? [and(eq(leads.platform, "linkedin"), eq(leads.normalizedHandle, linkedInHandle))] : []),
        ...(queryEmail ? [eq(leads.emailNormalized, queryEmail)] : []),
        ...(normalized ? [exists(db.select({ id: crmLeadProfiles.id }).from(crmLeadProfiles).where(and(
          eq(crmLeadProfiles.accountId, accountId),
          eq(crmLeadProfiles.leadId, leads.id),
          or(
            eq(crmLeadProfiles.searchNameNormalized, normalized),
            ilike(crmLeadProfiles.normalizedHandle, pattern),
            ...(linkedInHandle ? [and(eq(crmLeadProfiles.platform, "linkedin"), eq(crmLeadProfiles.normalizedHandle, linkedInHandle))] : []),
          ),
        )))] : []),
      ),
    ))
    .orderBy(desc(leads.updatedAt), asc(leads.id))
    .limit(20);
  const profiles = await getCrmLeadProfiles(accountId, rows.map(({ lead }) => lead.id));
  const ranked = rankCrmProfileCandidates({
    platform: "autre",
    canonicalProfileUrl: null,
    normalizedHandle: normalized,
    displayName: trimmed,
    firstName: trimmed,
    lastName: "",
    messageOccurredAt: null,
    capturedAt: new Date().toISOString(),
    email: queryEmail,
    phone: trimmed,
  }, rows.map(({ lead }) => ({
    id: lead.id,
    displayName: leadDisplayName(lead),
    normalizedHandle: lead.normalizedHandle,
    emailNormalized: lead.emailNormalized,
    phoneNormalized: lead.phoneNormalized,
    updatedAt: lead.updatedAt,
    profiles: (profiles.get(lead.id) ?? []).map((profile) => ({ normalizedHandle: profile.normalizedHandle, searchNameNormalized: profileSearchName({
      platform: profile.platform,
      canonicalProfileUrl: profile.canonicalProfileUrl,
      normalizedHandle: profile.normalizedHandle,
      displayName: profile.displayName ?? "",
      firstName: profile.firstName ?? "",
      lastName: profile.lastName ?? "",
      messageOccurredAt: null,
      capturedAt: profile.capturedAt ?? new Date().toISOString(),
    }) })),
  })));
  const rowById = new Map(rows.map((row) => [row.lead.id, row]));
  return ranked.flatMap((match) => {
    const row = rowById.get(match.id);
    return row ? [{ ...addProfilesToLeadItem(toLeadItem(row.lead, row.setterName), profiles), matchSignals: match.signals, matchScore: match.score }] : [];
  });
}

export type CreateCrmLeadInput = {
  profile: CrmCapturedProfile;
  actorUserId: string;
  offerId?: string | null;
  marketingSource?: CrmLeadSource;
  stage?: CrmLeadStage;
  pipelineColumnId?: string;
  expectedPipelineConfigRevision?: number;
  responsibleSetterId?: string | null;
  email?: string | null;
  phone?: string | null;
  closerUserId?: string | null;
  source: CrmEventSource;
  sourceEventKey?: string | null;
  idempotencyKey?: string | null;
};

export async function createCrmLead(accountId: string, input: CreateCrmLeadInput): Promise<{ lead: CrmLeadListItem; created: boolean; messageTestAssignment: CrmMessageAbTestAssignmentView | null }> {
  const setter = input.responsibleSetterId
    ? await getSetterForAccount(accountId, input.responsibleSetterId)
    : await getOrCreateSetterForActor(accountId, input.actorUserId);
  if (input.responsibleSetterId && !setter) throw new Error("Le responsable n'appartient pas à ce compte.");
  const setterId = setter?.id ?? null;
  const capturedAt = new Date(input.profile.capturedAt);
  const isExtensionCapture = input.source === "extension";
  const messageDate = !isExtensionCapture && input.profile.messageOccurredAt ? new Date(input.profile.messageOccurredAt) : null;
  const stage = input.stage ?? "first_message_sent";
  const unconfirmedExtensionCapture = isExtensionCapture && stage === "first_message_sent";
  const createdMessageDate = unconfirmedExtensionCapture ? null : messageDate ?? (stage === "first_message_sent" ? capturedAt : null);
  const contactState = (isExtensionCapture && input.profile.messageOccurredAt) || createdMessageDate || stage !== "first_message_sent" ? "contacted" as const : "new" as const;
  const phoneRaw = input.phone ?? input.profile.phone ?? null;
  const emailRaw = input.email ?? input.profile.email ?? null;
  const phoneNormalized = phoneRaw ? normalizeCrmPhone(phoneRaw, "fr").normalized : null;
  const emailNormalized = normalizeEmail(emailRaw);
  const captureKey = input.idempotencyKey ?? input.sourceEventKey ?? `capture:${input.profile.platform}:${input.profile.canonicalProfileUrl}:${input.profile.capturedAt}`;

  let result: { lead: CrmLeadListItem; created: boolean };
  try {
    result = await db.transaction(async (tx) => {
    let pipelineColumnId: string | null = null;
    const [idempotent] = await tx
      .select({ event: crmLeadEvents, lead: leads })
      .from(crmLeadEvents)
      .innerJoin(leads, and(eq(crmLeadEvents.leadId, leads.id), eq(leads.accountId, accountId)))
      .where(and(eq(crmLeadEvents.accountId, accountId), eq(crmLeadEvents.type, "lead_created"), eq(crmLeadEvents.sourceEventKey, captureKey)))
      .limit(1);
    if (idempotent) {
      if (idempotent.lead.platform !== input.profile.platform || idempotent.lead.canonicalProfileUrl !== input.profile.canonicalProfileUrl || idempotent.lead.normalizedHandle !== input.profile.normalizedHandle) throw new Error("CRM_IDEMPOTENCY_CONFLICT");
      if (input.pipelineColumnId && idempotent.lead.pipelineColumnId !== input.pipelineColumnId) throw new Error("CRM_IDEMPOTENCY_CONFLICT");
      return { lead: toLeadItem(idempotent.lead, setter?.name ?? null), created: false };
    }
    if (input.pipelineColumnId) {
      const { config, revision } = await lockPipelineConfig(tx, accountId);
      if (input.expectedPipelineConfigRevision !== undefined && revision !== input.expectedPipelineConfigRevision) throw new Error("CRM_PIPELINE_CONFIG_STALE");
      if (!config.columns.some(({ id }) => id === input.pipelineColumnId)) throw new Error("CRM_PIPELINE_COLUMN_CONFLICT");
      if (config.outcomes.sold === input.pipelineColumnId || config.outcomes.lost === input.pipelineColumnId) throw new Error("CRM_PIPELINE_COLUMN_TERMINAL");
      pipelineColumnId = input.pipelineColumnId;
    }

    const existingIdentity = input.profile.canonicalProfileUrl
      ? and(eq(leads.platform, input.profile.platform), eq(leads.canonicalProfileUrl, input.profile.canonicalProfileUrl))
      : and(eq(leads.platform, input.profile.platform), eq(leads.normalizedHandle, input.profile.normalizedHandle));
    const [existing] = await tx
      .select()
      .from(leads)
      .where(and(eq(leads.accountId, accountId), existingIdentity))
      .limit(1);

    if (existing) {
      const [updated] = await tx
        .update(leads)
        .set({
          displayName: input.profile.displayName,
          socialFirstName: input.profile.firstName,
          socialLastName: input.profile.lastName || null,
          normalizedHandle: input.profile.normalizedHandle,
          ...(messageDate ? { messageOccurredAt: messageDate } : {}),
          ...(emailRaw !== null ? { email: emailRaw, emailNormalized } : {}),
          ...(phoneRaw !== null ? { phone: phoneRaw, phoneNormalized } : {}),
          ...(input.closerUserId !== undefined ? { closerUserId: input.closerUserId } : {}),
          ...(messageDate ? { contactState: "contacted" as const } : {}),
          capturedAt,
          updatedAt: new Date(),
        })
        .where(and(eq(leads.id, existing.id), eq(leads.accountId, accountId)))
        .returning();
      await attachCrmLeadProfile(tx, accountId, existing.id, input.profile);
      await tx.insert(crmLeadEvents).values(eventValues({
        accountId,
        leadId: existing.id,
        actorUserId: input.actorUserId,
        type: "profile_captured",
        source: input.source,
        sourceEventKey: `${captureKey}:profile`,
        occurredAt: messageDate,
        capturedAt,
        metadata: { platform: input.profile.platform, handle: input.profile.normalizedHandle, mode: "known" },
      })).onConflictDoNothing();
      return { lead: toLeadItem(updated ?? existing, setter?.name ?? null), created: false };
    }

    const [created] = await tx.insert(leads).values({
      userId: accountId,
      accountId,
      firstName: input.profile.firstName || input.profile.normalizedHandle,
      lastName: input.profile.lastName,
      email: emailRaw,
      phone: phoneRaw,
      phoneNormalized,
      emailNormalized,
      source: input.marketingSource ?? input.profile.platform,
      platform: input.profile.platform,
      canonicalProfileUrl: input.profile.canonicalProfileUrl,
      normalizedHandle: input.profile.normalizedHandle,
      displayName: input.profile.displayName,
      socialFirstName: input.profile.firstName,
      socialLastName: input.profile.lastName || null,
      offerId: input.offerId ?? null,
      setterId,
      closerUserId: input.closerUserId ?? null,
      stage: legacyStageForCrmStage(stage),
      crmStage: stage,
      pipelineColumnId,
      contactState,
      crmOutcome: "none",
      respondedAt: crmStageImpliesResponse(stage) ? capturedAt : null,
      messageOccurredAt: createdMessageDate,
      capturedAt,
      updatedAt: new Date(),
    }).returning();

    await attachCrmLeadProfile(tx, accountId, created.id, input.profile);

    if (!unconfirmedExtensionCapture) {
      await tx.insert(crmLeadStageHistory).values({
        accountId,
        leadId: created.id,
        fromStage: null,
        toStage: stage,
        actorUserId: input.actorUserId,
        responsibleSetterId: setterId,
        source: input.source,
        changedAt: createdMessageDate ?? capturedAt,
      });
    }
    const createdEvents = [
      eventValues({ accountId, leadId: created.id, actorUserId: input.actorUserId, type: "lead_created", source: input.source, sourceEventKey: captureKey, capturedAt, metadata: { platform: input.profile.platform } }),
      eventValues({ accountId, leadId: created.id, actorUserId: input.actorUserId, type: "profile_captured", source: input.source, sourceEventKey: `${captureKey}:profile`, occurredAt: messageDate, capturedAt, metadata: { platform: input.profile.platform, handle: input.profile.normalizedHandle, mode: "unknown" } }),
      ...(!unconfirmedExtensionCapture && (stage !== "first_message_sent" || createdMessageDate) ? [eventValues({
        accountId,
        leadId: created.id,
        actorUserId: input.actorUserId,
        type: eventForStage(stage),
        source: input.source,
        sourceEventKey: `${captureKey}:stage`,
        occurredAt: stage === "first_message_sent" ? createdMessageDate : capturedAt,
        capturedAt,
        metadata: {
          ...(stage === "first_message_sent" ? { confirmedFrom: "capture" } : { selectedAtCapture: true }),
          responsibleSetterId: setterId,
        },
      })] : []),
    ];
    await tx.insert(crmLeadEvents).values(createdEvents).onConflictDoNothing();

    const captureEligibility = { source: input.source, contactState, channel: input.profile.platform, messageOccurredAt: input.profile.messageOccurredAt };
    if (isCrmMessageAbTestEligibleCapture(captureEligibility)) {
      const [activeTest] = await tx.select().from(crmMessageAbTests).where(and(
        eq(crmMessageAbTests.accountId, accountId),
        eq(crmMessageAbTests.channel, captureEligibility.channel),
        eq(crmMessageAbTests.status, "active"),
      )).for("update").limit(1);
      if (activeTest) {
        const variant = pickCrmMessageAbTestVariant();
        const messageTemplate = variant === "A" ? activeTest.variantAMessage : activeTest.variantBMessage;
        const messageSnapshot = renderCrmMessageAbTestMessage(messageTemplate, input.profile.firstName || input.profile.normalizedHandle);
        await tx.insert(crmMessageAbTestAssignments).values({
          accountId,
          testId: activeTest.id,
          leadId: created.id,
          variant,
          messageSnapshot,
          assignedAt: new Date(),
        }).onConflictDoNothing();
      }
    }
    return { lead: toLeadItem(created, setter?.name ?? null), created: true };
    });
  } catch (error) {
    if (!isCrmMessageAbTestUniqueViolation(error)) throw error;
    const resolution = await resolveCrmProfile(accountId, input.profile);
    if (resolution.kind !== "known") throw error;
    result = { lead: resolution.lead, created: false };
  }
  return {
    ...result,
    messageTestAssignment: await getCrmMessageAbTestAssignmentByLead(accountId, result.lead.id),
  };
}

export async function validateCrmSale(
  accountId: string,
  leadId: string,
  input: CrmSaleValidationInput,
  actorUserId: string,
): Promise<{ saleId: string; alreadyValidated: boolean } | null> {
  return db.transaction(async (tx) => {
    const [lead] = await tx
      .select()
      .from(leads)
      .where(and(eq(leads.id, leadId), eq(leads.accountId, accountId)))
      .for("update")
      .limit(1);
    if (!lead) return null;

    const eventKey = `sale:${input.idempotencyKey}`;
    const [existingEvent] = await tx
      .select({ metadata: crmLeadEvents.metadata })
      .from(crmLeadEvents)
      .where(
        and(
          eq(crmLeadEvents.accountId, accountId),
          eq(crmLeadEvents.leadId, leadId),
          eq(crmLeadEvents.type, "sale_validated"),
          eq(crmLeadEvents.sourceEventKey, eventKey),
        ),
      )
      .limit(1);
    if (existingEvent) {
      const saleId = existingEvent.metadata.saleId;
      if (typeof saleId !== "string") throw new Error("CRM_SALE_IDEMPOTENCY_CORRUPT");
      if (existingEvent.metadata.totalPrice !== input.totalPrice || existingEvent.metadata.saleDate !== input.saleDate) {
        throw new Error("CRM_IDEMPOTENCY_CONFLICT");
      }
      return { saleId, alreadyValidated: true };
    }

    if (lead.saleId) throw new Error("CRM_SALE_ALREADY_VALIDATED");

    const [existingSale] = await tx
      .select({ id: sales.id })
      .from(sales)
      .where(and(eq(sales.userId, accountId), eq(sales.leadId, leadId), sql`${sales.parentSaleId} is null`))
      .orderBy(desc(sales.createdAt))
      .limit(1);

    const saleId = existingSale?.id ?? (await (async () => {
      const saleInput = {
        clientName: input.clientName,
        clientEmail: input.clientEmail,
        sourceChannel: input.sourceChannel,
        offerId: input.offerId,
        totalPrice: input.totalPrice,
        paymentType: input.paymentType,
        paymentMethod: input.paymentMethod,
        installments: input.installments,
        saleDate: input.saleDate,
        closer: input.closer,
        hasUpsell: input.hasUpsell,
        upsellOfferId: input.upsellOfferId,
        upsellAmount: input.upsellAmount,
        setterId: input.setterId,
      };
      const [createdSale] = await tx
        .insert(sales)
        .values({ userId: accountId, ...saleInput, leadId })
        .returning({ id: sales.id });
      return createdSale.id;
    })());

    const now = new Date();
    const [updatedLead] = await tx
      .update(leads)
      .set({ saleId, crmOutcome: "sold", isNoShow: false, updatedAt: now })
      .where(and(eq(leads.id, leadId), eq(leads.accountId, accountId)))
      .returning({ id: leads.id });
    if (!updatedLead) return null;

    await tx
      .insert(crmLeadEvents)
      .values(
        eventValues({
          accountId,
          leadId,
          actorUserId,
          type: "sale_validated",
          source: "app",
          sourceEventKey: eventKey,
          occurredAt: now,
          capturedAt: now,
          metadata: {
            saleId,
            totalPrice: input.totalPrice,
            saleDate: input.saleDate,
            offerId: input.offerId,
            setterId: input.setterId,
            closer: input.closer,
            responsibleSetterId: lead.setterId,
          },
        }),
      )
      .onConflictDoNothing();

    return { saleId, alreadyValidated: Boolean(existingSale) };
  });
}

export async function updateCrmLeadFields(
  accountId: string,
  leadId: string,
  fields: { displayName?: string; firstName?: string; lastName?: string; offerId?: string | null; source?: CrmLeadSource; potentialValueEur?: number; closer?: string | null; closerUserId?: string | null; email?: string | null; phone?: string | null },
  actorUserId: string,
  source: CrmEventSource = "app",
  idempotencyKey?: string | null,
): Promise<CrmLeadListItem | null> {
  return db.transaction(async (tx) => {
    const [current] = await tx.select().from(leads).where(and(eq(leads.id, leadId), eq(leads.accountId, accountId))).limit(1);
    if (!current) return null;
    const eventKey = idempotencyKey ? `fields:${idempotencyKey}` : null;
    if (eventKey) {
      const [existingEvent] = await tx.select({ id: crmLeadEvents.id }).from(crmLeadEvents).where(and(eq(crmLeadEvents.accountId, accountId), eq(crmLeadEvents.leadId, leadId), eq(crmLeadEvents.type, "profile_captured"), eq(crmLeadEvents.sourceEventKey, eventKey))).limit(1);
      if (existingEvent) return toLeadItem(current);
    }
    const [updated] = await tx.update(leads).set({
      ...(fields.displayName !== undefined ? { displayName: fields.displayName } : {}),
      ...(fields.firstName !== undefined ? { firstName: fields.firstName, socialFirstName: fields.firstName } : {}),
      ...(fields.lastName !== undefined ? { lastName: fields.lastName, socialLastName: fields.lastName || null } : {}),
      ...(fields.offerId !== undefined ? { offerId: fields.offerId } : {}),
      ...(fields.source !== undefined ? { source: fields.source } : {}),
      ...(fields.potentialValueEur !== undefined ? { potentialValueEur: fields.potentialValueEur } : {}),
      ...(fields.closer !== undefined ? { closer: fields.closer } : {}),
      ...(fields.closerUserId !== undefined ? { closerUserId: fields.closerUserId } : {}),
      ...(fields.email !== undefined ? { email: fields.email, emailNormalized: normalizeEmail(fields.email) } : {}),
      ...(fields.phone !== undefined ? { phone: fields.phone, phoneNormalized: fields.phone ? normalizeCrmPhone(fields.phone, "fr").normalized : null } : {}),
      updatedAt: new Date(),
    }).where(and(eq(leads.id, leadId), eq(leads.accountId, accountId))).returning();
    if (!updated) return null;
    await tx.insert(crmLeadEvents).values(eventValues({
      accountId,
      leadId,
      actorUserId,
      type: "profile_captured",
      source,
      sourceEventKey: eventKey,
      capturedAt: new Date(),
      metadata: { operation: "fields_updated", fields: Object.keys(fields).join(",") },
    })).onConflictDoNothing();
    return toLeadItem(updated);
  });
}

export async function deleteCrmLead(accountId: string, leadId: string): Promise<boolean> {
  const deleted = await db
    .delete(leads)
    .where(and(eq(leads.id, leadId), eq(leads.accountId, accountId)))
    .returning({ id: leads.id });

  return deleted.length > 0;
}

export async function confirmCrmProfileMatch(accountId: string, leadId: string, profile: CrmCapturedProfile, actorUserId: string, idempotencyKey?: string | null): Promise<CrmLeadListItem | null> {
  return db.transaction(async (tx) => {
    const [existing] = await tx.select().from(leads).where(and(eq(leads.id, leadId), eq(leads.accountId, accountId))).limit(1);
    if (!existing) return null;
    const eventKey = idempotencyKey ? `match:${idempotencyKey}` : null;
    if (eventKey) {
      const [existingEvent] = await tx.select({ id: crmLeadEvents.id }).from(crmLeadEvents).where(and(eq(crmLeadEvents.accountId, accountId), eq(crmLeadEvents.leadId, leadId), eq(crmLeadEvents.type, "match_confirmed"), eq(crmLeadEvents.sourceEventKey, eventKey))).limit(1);
      if (existingEvent) return toLeadItem(existing);
    }
    await attachCrmLeadProfile(tx, accountId, leadId, profile);
    const shouldMirrorLegacy = !existing.platform && !existing.canonicalProfileUrl && !existing.normalizedHandle;
    const [updated] = await tx.update(leads).set({
      ...(shouldMirrorLegacy ? {
        platform: profile.platform,
        canonicalProfileUrl: profile.canonicalProfileUrl,
        normalizedHandle: profile.normalizedHandle,
        displayName: profile.displayName,
        socialFirstName: profile.firstName,
        socialLastName: profile.lastName || null,
      } : {}),
      messageOccurredAt: profile.messageOccurredAt ? new Date(profile.messageOccurredAt) : existing.messageOccurredAt,
      capturedAt: new Date(profile.capturedAt),
      updatedAt: new Date(),
    }).where(and(eq(leads.id, leadId), eq(leads.accountId, accountId))).returning();
    await tx.insert(crmLeadEvents).values(eventValues({ accountId, leadId, actorUserId, type: "match_confirmed", source: "extension", sourceEventKey: eventKey, occurredAt: profile.messageOccurredAt ? new Date(profile.messageOccurredAt) : null, capturedAt: new Date(profile.capturedAt), metadata: { platform: profile.platform, handle: profile.normalizedHandle } })).onConflictDoNothing();
    return updated ? toLeadItem(updated) : null;
  });
}

export async function changeCrmStage(accountId: string, leadId: string, stage: CrmLeadStage, actorUserId: string, source: CrmEventSource = "app", idempotencyKey?: string | null): Promise<CrmLeadListItem | null> {
  return db.transaction((tx) => changeCrmStageInTransaction(tx, accountId, leadId, stage, actorUserId, source, idempotencyKey));
}

async function changeCrmStageInTransaction(tx: CrmTransaction, accountId: string, leadId: string, stage: CrmLeadStage, actorUserId: string, source: CrmEventSource, idempotencyKey?: string | null): Promise<CrmLeadListItem | null> {
  const [current] = await tx.select().from(leads).where(and(eq(leads.id, leadId), eq(leads.accountId, accountId))).limit(1).for("update");
  if (!current) return null;
  const eventKey = idempotencyKey ? `stage:${idempotencyKey}` : null;
  if (eventKey) {
    const [existingEvent] = await tx.select({ id: crmLeadEvents.id }).from(crmLeadEvents).where(and(eq(crmLeadEvents.accountId, accountId), eq(crmLeadEvents.leadId, leadId), eq(crmLeadEvents.type, "stage_changed"), eq(crmLeadEvents.sourceEventKey, eventKey))).limit(1);
    if (existingEvent) return toLeadItem(current);
  }
  if (current.crmStage === stage) return toLeadItem(current);
  const changedAt = new Date();
  const [updated] = await tx.update(leads).set({
    crmStage: stage,
    stage: legacyStageForCrmStage(stage),
    respondedAt: current.respondedAt ?? (crmStageImpliesResponse(stage) ? changedAt : null),
    updatedAt: changedAt,
  }).where(and(eq(leads.id, leadId), eq(leads.accountId, accountId))).returning();
  await tx.insert(crmLeadStageHistory).values({ accountId, leadId, fromStage: current.crmStage, toStage: stage, actorUserId, responsibleSetterId: current.setterId, source, changedAt });
  await tx.insert(crmLeadEvents).values(eventValues({ accountId, leadId, actorUserId, type: "stage_changed", source, sourceEventKey: eventKey, occurredAt: changedAt, capturedAt: changedAt, metadata: { fromStage: current.crmStage, toStage: stage, responsibleSetterId: current.setterId } })).onConflictDoNothing();
  await tx.insert(crmLeadEvents).values(eventValues({ accountId, leadId, actorUserId, type: eventForStage(stage), source, sourceEventKey: eventKey ? `${eventKey}:milestone` : null, occurredAt: changedAt, capturedAt: changedAt, metadata: { source: "manual_stage_change", responsibleSetterId: current.setterId } })).onConflictDoNothing();
  if (current.crmStage === "first_message_sent" && stage === "conversation_in_progress") {
    await tx.insert(crmLeadEvents).values(eventValues({ accountId, leadId, actorUserId, type: "response_received", source, sourceEventKey: eventKey ? `${eventKey}:response` : null, occurredAt: changedAt, capturedAt: changedAt, metadata: { responsibleSetterId: current.setterId, confirmedFrom: "stage_change" } })).onConflictDoNothing();
  }
  return updated ? toLeadItem(updated) : null;
}

export async function markCrmContacted(accountId: string, leadId: string, actorUserId: string, source: CrmEventSource = "app", idempotencyKey?: string | null, occurredAt = new Date()): Promise<CrmLeadListItem | null> {
  return db.transaction(async (tx) => {
    const [current] = await tx.select().from(leads).where(and(eq(leads.id, leadId), eq(leads.accountId, accountId))).limit(1);
    if (!current) return null;
    const eventKey = idempotencyKey ? `contacted:${idempotencyKey}` : null;
    if (eventKey) {
      const [existingEvent] = await tx.select({ id: crmLeadEvents.id }).from(crmLeadEvents).where(and(eq(crmLeadEvents.accountId, accountId), eq(crmLeadEvents.leadId, leadId), eq(crmLeadEvents.type, "first_message_sent"), eq(crmLeadEvents.sourceEventKey, eventKey))).limit(1);
      if (existingEvent) return toLeadItem(current);
    }
    const [confirmedEvent] = await tx.select({ id: crmLeadEvents.id }).from(crmLeadEvents).where(and(
      eq(crmLeadEvents.accountId, accountId),
      eq(crmLeadEvents.leadId, leadId),
      eq(crmLeadEvents.type, "first_message_sent"),
      sql`(
        ${crmLeadEvents.metadata}->>'confirmedFrom' in ('crm', 'capture')
        or ${crmLeadEvents.metadata}->>'selectedAtCapture' = 'true'
        or ${crmLeadEvents.metadata}->>'source' = 'crm_import'
        or (
          ${crmLeadEvents.source} = 'migration'
          and ${crmLeadEvents.sourceEventKey} = ('migration:first-message:' || ${leadId}::text)
          and ${crmLeadEvents.occurredAt} is not null
        )
      )`,
    )).limit(1);
    if (confirmedEvent) return toLeadItem(current);
    const [updated] = await tx.update(leads).set({ contactState: "contacted", messageOccurredAt: occurredAt, updatedAt: new Date() }).where(and(eq(leads.id, leadId), eq(leads.accountId, accountId))).returning();
    await tx.insert(crmLeadEvents).values(eventValues({ accountId, leadId, actorUserId, type: "first_message_sent", source, sourceEventKey: eventKey, occurredAt, capturedAt: new Date(), metadata: { responsibleSetterId: current.setterId, confirmedFrom: "crm" } })).onConflictDoNothing();
    return updated ? toLeadItem(updated) : null;
  });
}

export async function markCrmResponse(accountId: string, leadId: string, actorUserId: string, source: CrmEventSource = "app", idempotencyKey: string, occurredAt = new Date()): Promise<CrmLeadListItem | null> {
  return db.transaction(async (tx) => {
    const [current] = await tx.select().from(leads).where(and(eq(leads.id, leadId), eq(leads.accountId, accountId))).limit(1);
    if (!current) return null;
    const eventKey = `response:${idempotencyKey}`;
    const [existingEvent] = await tx.select({ id: crmLeadEvents.id }).from(crmLeadEvents).where(and(eq(crmLeadEvents.accountId, accountId), eq(crmLeadEvents.leadId, leadId), eq(crmLeadEvents.type, "response_received"), eq(crmLeadEvents.sourceEventKey, eventKey))).limit(1);
    if (existingEvent || current.respondedAt) return toLeadItem(current);
    const [updated] = await tx.update(leads).set({ respondedAt: occurredAt, updatedAt: new Date() }).where(and(eq(leads.id, leadId), eq(leads.accountId, accountId))).returning();
    await tx.insert(crmLeadEvents).values(eventValues({ accountId, leadId, actorUserId, type: "response_received", source, sourceEventKey: eventKey, occurredAt, capturedAt: new Date(), metadata: { responsibleSetterId: current.setterId } })).onConflictDoNothing();
    return updated ? toLeadItem(updated) : null;
  });
}

export async function saveCrmQualification(accountId: string, leadId: string, actorUserId: string, body: string, idempotencyKey: string, source: CrmEventSource = "app"): Promise<CrmLeadListItem | null> {
  return db.transaction(async (tx) => {
    const [current] = await tx.select().from(leads).where(and(eq(leads.id, leadId), eq(leads.accountId, accountId))).limit(1);
    if (!current) return null;
    const eventKey = `qualification:${idempotencyKey}`;
    const [existingEvent] = await tx.select({ id: crmLeadEvents.id }).from(crmLeadEvents).where(and(eq(crmLeadEvents.accountId, accountId), eq(crmLeadEvents.leadId, leadId), eq(crmLeadEvents.type, "qualification_updated"), eq(crmLeadEvents.sourceEventKey, eventKey))).limit(1);
    if (existingEvent || current.qualificationNote === (body.trim() || null)) return toLeadItem(current);
    const changedAt = new Date();
    const [updated] = await tx.update(leads).set({ qualificationNote: body.trim() || null, updatedAt: changedAt }).where(and(eq(leads.id, leadId), eq(leads.accountId, accountId))).returning();
    await tx.insert(crmLeadEvents).values(eventValues({ accountId, leadId, actorUserId, type: "qualification_updated", source, sourceEventKey: eventKey, occurredAt: changedAt, capturedAt: changedAt, metadata: { hasContent: Boolean(body.trim()), responsibleSetterId: current.setterId } })).onConflictDoNothing();
    return updated ? toLeadItem(updated) : null;
  });
}

export async function recordCrmBookingLinkSent(accountId: string, leadId: string, actorUserId: string, idempotencyKey: string): Promise<boolean> {
  const eventKey = `booking-link:${idempotencyKey}`;
  const [lead] = await db.select({ id: leads.id, setterId: leads.setterId }).from(leads).where(and(eq(leads.id, leadId), eq(leads.accountId, accountId))).limit(1);
  if (!lead) return false;
  await db.insert(crmLeadEvents).values(eventValues({ accountId, leadId, actorUserId, type: "booking_link_sent", source: "app", sourceEventKey: eventKey, occurredAt: new Date(), capturedAt: new Date(), metadata: { responsibleSetterId: lead.setterId } })).onConflictDoNothing();
  return true;
}

export async function getCrmBookingLink(accountId: string): Promise<string | null> {
  const [row] = await db.select({ slug: nativeBookingEvents.slug, handle: businesses.bookingHandle }).from(nativeBookingEvents).innerJoin(businesses, eq(businesses.id, nativeBookingEvents.userId)).where(and(eq(nativeBookingEvents.userId, accountId), eq(nativeBookingEvents.status, "active"))).orderBy(desc(nativeBookingEvents.createdAt)).limit(1);
  return row?.handle ? `/book/${row.handle}/${row.slug}` : null;
}

type BookingBlock = { startAt: Date; endAt: Date; status: string; holdExpiresAt: Date | null; closerUserId: string | null };
type ExternalBusyPeriod = { startAt: Date; endAt: Date };

function bookingBlockOverlaps(startAt: Date, endAt: Date, block: BookingBlock, beforeMinutes: number, afterMinutes: number, now: Date): boolean {
  const blocking = block.status === "confirmed" || block.status === "sync_failed" || (block.status === "pending" && Boolean(block.holdExpiresAt && block.holdExpiresAt > now));
  if (!blocking) return false;
  const bufferedStart = new Date(block.startAt.getTime() - beforeMinutes * 60_000);
  const bufferedEnd = new Date(block.endAt.getTime() + afterMinutes * 60_000);
  return startAt < bufferedEnd && endAt > bufferedStart;
}

async function getCrmExternalBusyByCloser(
  accountId: string,
  closerUserIds: string[],
  from: Date,
  to: Date,
): Promise<{
  busyByCloser: Map<string, ExternalBusyPeriod[]>;
  unavailableClosers: Set<string>;
  calendarStates: Awaited<ReturnType<typeof getCalendarStatesForClosers>>;
}> {
  const busyByCloser = new Map<string, ExternalBusyPeriod[]>();
  const unavailableClosers = new Set<string>();
  const states = await getCalendarStatesForClosers(accountId, closerUserIds);

  await Promise.all(
    closerUserIds.map(async (closerUserId) => {
      const state = states.get(closerUserId);
      if (!state) return;
      if (isCalendarTemporarilyUnavailable(state.reason)) {
        unavailableClosers.add(closerUserId);
        return;
      }
      if (state.conflictCalendars.length === 0) return;
      try {
        const periods = await Promise.all(
          state.conflictCalendars.map(({ connection, calendarId }) => listBusyForConnection(connection, from, to, [calendarId])),
        );
        busyByCloser.set(closerUserId, periods.flat());
      } catch (error) {
        console.error("[crm-booking] calendar availability failed", { closerUserId, message: error instanceof Error ? error.message : "unknown" });
        unavailableClosers.add(closerUserId);
      }
    }),
  );

  return { busyByCloser, unavailableClosers, calendarStates: states };
}

async function getCrmBookingContext(accountId: string, leadId: string) {
  const [lead] = await db.select().from(leads).where(and(eq(leads.id, leadId), eq(leads.accountId, accountId))).limit(1);
  if (!lead) return null;
  const [event] = await db.select().from(nativeBookingEvents).where(and(eq(nativeBookingEvents.userId, accountId), eq(nativeBookingEvents.status, "active"))).orderBy(desc(nativeBookingEvents.createdAt)).limit(1);
  if (!event) return { lead, event: null };
  const closerConditions = [eq(nativeBookingEventClosers.eventId, event.id), eq(nativeBookingEventClosers.isActive, true), eq(nativeBookingEventClosers.isOff, false)];
  if (lead.closerUserId) closerConditions.push(eq(nativeBookingEventClosers.closerUserId, lead.closerUserId));
  const [availability, exceptions, questions, closerRows] = await Promise.all([
    db.select().from(nativeBookingAvailability).where(eq(nativeBookingAvailability.eventId, event.id)),
    db.select().from(nativeBookingExceptions).where(eq(nativeBookingExceptions.eventId, event.id)),
    db.select().from(nativeBookingQuestions).where(eq(nativeBookingQuestions.eventId, event.id)).orderBy(asc(nativeBookingQuestions.position)),
    db.select({ assignment: nativeBookingEventClosers, user: users }).from(nativeBookingEventClosers).innerJoin(users, eq(nativeBookingEventClosers.closerUserId, users.id)).where(and(...closerConditions)).orderBy(asc(nativeBookingEventClosers.position), asc(users.email)),
  ]);
  return { lead, event, availability, exceptions, questions, closerRows };
}

export async function getCrmInternalBookingSlots(accountId: string, leadId: string): Promise<CrmBookingAvailabilityView | null> {
  const context = await getCrmBookingContext(accountId, leadId);
  if (!context || !context.event) return null;
  const { event, availability, exceptions, questions, closerRows } = context;
  if (closerRows.length === 0) return { eventName: event.name, timeZone: event.timeZone, durationMinutes: event.durationMinutes, questions, calendarNeedsAttention: false, slots: [] };
  const now = new Date();
  const baseSlots = generateBookingSlots({ event, availability, exceptions, bookings: [], now, days: event.bookingHorizonDays });
  const horizonEnd = new Date(now.getTime() + event.bookingHorizonDays * 86_400_000);
  const [nativeRows, callRows] = await Promise.all([
    db.select({ startAt: nativeBookings.startAt, endAt: nativeBookings.endAt, status: nativeBookings.status, holdExpiresAt: nativeBookings.holdExpiresAt, closerUserId: nativeBookings.closerUserId }).from(nativeBookings).where(and(eq(nativeBookings.userId, accountId), gte(nativeBookings.endAt, now), lte(nativeBookings.startAt, horizonEnd))),
    db.select({ scheduledAt: salesCalls.scheduledAt, durationMinutes: salesCalls.durationMinutes, closerUserId: salesCalls.closerUserId, attendance: salesCalls.attendance }).from(salesCalls).where(and(eq(salesCalls.userId, accountId), gte(salesCalls.scheduledAt, now), lte(salesCalls.scheduledAt, horizonEnd), ne(salesCalls.attendance, "cancelled"))),
  ]);
  const { busyByCloser, unavailableClosers, calendarStates } = await getCrmExternalBusyByCloser(
    accountId,
    closerRows.map(({ assignment }) => assignment.closerUserId),
    baseSlots[0]?.startAt ?? now,
    baseSlots.at(-1)?.endAt ?? horizonEnd,
  );
  const calendarNeedsAttention = closerRows.some(({ assignment }) => calendarStates.get(assignment.closerUserId)?.reason === "calendar_unavailable");
  const blocks: BookingBlock[] = [
    ...nativeRows,
    ...callRows.map((row) => ({ startAt: row.scheduledAt, endAt: new Date(row.scheduledAt.getTime() + (row.durationMinutes ?? event.durationMinutes) * 60_000), status: "confirmed", holdExpiresAt: null, closerUserId: row.closerUserId })),
  ];
  const slots: CrmBookingSlotView[] = [];
  for (const slot of baseSlots) {
    for (const row of closerRows) {
      const closerUserId = row.assignment.closerUserId;
      const isBusy = unavailableClosers.has(closerUserId)
        || blocks.some((block) => (block.closerUserId === closerUserId || block.closerUserId === null) && bookingBlockOverlaps(slot.startAt, slot.endAt, block, event.bufferBeforeMinutes, event.bufferAfterMinutes, now))
        || (busyByCloser.get(closerUserId) ?? []).some((period) => bookingBlockOverlaps(slot.startAt, slot.endAt, { ...period, status: "confirmed", holdExpiresAt: null, closerUserId }, event.bufferBeforeMinutes, event.bufferAfterMinutes, now));
      if (!isBusy) {
        const calendarState = calendarStates.get(closerUserId);
        slots.push({
          startAt: slot.startAt.toISOString(),
          endAt: slot.endAt.toISOString(),
          timeZone: event.timeZone,
          closerUserId: row.assignment.closerUserId,
          closerName: row.user.displayName || row.user.email,
          calendarReady: Boolean(calendarState?.invitationConnection && calendarState.invitationCalendarId),
        });
      }
    }
  }
  return { eventName: event.name, timeZone: event.timeZone, durationMinutes: event.durationMinutes, questions, calendarNeedsAttention, slots: slots.slice(0, 120) };
}

type CrmInternalBookingContact = {
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  guestTimeZone: string;
  answers: Record<string, NativeBookingAnswerValue>;
};

type CrmInternalBookingResult = {
  bookingId: string;
  callId: string;
  scheduledAt: string;
  timeZone: string;
  closerName: string;
};

type CrmInternalBookingError = { error: "not_found" | "slot_unavailable" | "conflict" | "invalid" };

export async function createCrmInternalBooking(
  accountId: string,
  leadId: string,
  closerUserId: string,
  startAt: Date,
  actorUserId: string,
  idempotencyKey: string,
  contact: CrmInternalBookingContact,
): Promise<CrmInternalBookingResult | CrmInternalBookingError> {
  const eventKey = `internal-booking:${idempotencyKey}`;
  const [existingEvent] = await db
    .select({ metadata: crmLeadEvents.metadata })
    .from(crmLeadEvents)
    .where(
      and(
        eq(crmLeadEvents.accountId, accountId),
        eq(crmLeadEvents.leadId, leadId),
        eq(crmLeadEvents.type, "call_booked"),
        eq(crmLeadEvents.sourceEventKey, eventKey),
      ),
    )
    .limit(1);
  if (
    existingEvent &&
    typeof existingEvent.metadata.bookingId === "string" &&
    typeof existingEvent.metadata.salesCallId === "string" &&
    typeof existingEvent.metadata.timeZone === "string" &&
    typeof existingEvent.metadata.closerName === "string"
  ) {
    return {
      bookingId: existingEvent.metadata.bookingId,
      callId: existingEvent.metadata.salesCallId,
      scheduledAt: String(existingEvent.metadata.scheduledAt),
      timeZone: existingEvent.metadata.timeZone,
      closerName: existingEvent.metadata.closerName,
    };
  }

  const context = await getCrmBookingContext(accountId, leadId);
  if (!context || !context.event) return { error: "not_found" };
  if (!context.closerRows.some(({ assignment }) => assignment.closerUserId === closerUserId)) return { error: "invalid" };

  const nativeRequest: PublicBookingRequest = {
    firstName: contact.firstName,
    lastName: contact.lastName,
    email: contact.email,
    phone: contact.phone,
    guestTimeZone: contact.guestTimeZone,
    answers: contact.answers,
    startAt: startAt.toISOString(),
    idempotencyKey,
    leadId: null,
    leadSessionKey: null,
    landingPage: null,
    referrer: null,
    linkId: null,
    metaTouchpointToken: null,
    metaCampaignExternalId: null,
    metaAdSetExternalId: null,
    metaAdExternalId: null,
    utm: {},
  };
  const nativeResult = await createNativeBookingForCrm(accountId, context.event.id, closerUserId, nativeRequest);
  if ("error" in nativeResult) {
    const error = nativeResult.error as NativeBookingError["error"];
    return { error: error === "not_found" ? "not_found" : error === "slot_unavailable" || error === "existing_booking" ? "slot_unavailable" : "invalid" };
  }

  return db.transaction(async (tx) => {
    const [lead] = await tx
      .select()
      .from(leads)
      .where(and(eq(leads.id, leadId), eq(leads.accountId, accountId)))
      .for("update")
      .limit(1);
    if (!lead) return { error: "not_found" };

    const [linkedCall] = await tx
      .select({ call: salesCalls })
      .from(salesCalls)
      .where(and(eq(salesCalls.id, nativeResult.callId), eq(salesCalls.userId, accountId), eq(salesCalls.nativeBookingId, nativeResult.bookingId)))
      .limit(1);
    if (!linkedCall) return { error: "invalid" };

    const now = new Date();
    const nextDisplayName = lead.displayName?.trim() ? undefined : `${contact.firstName.trim()} ${contact.lastName.trim()}`.trim();
    await tx
      .update(leads)
      .set({
        ...(nextDisplayName ? { displayName: nextDisplayName } : {}),
        firstName: contact.firstName.trim(),
        lastName: contact.lastName.trim(),
        email: contact.email.trim(),
        phone: contact.phone.trim(),
        crmStage: "call_booked",
        stage: legacyStageForCrmStage("call_booked"),
        contactState: "contacted",
        updatedAt: now,
      })
      .where(and(eq(leads.id, leadId), eq(leads.accountId, accountId)));
    await tx
      .insert(crmCallLinks)
      .values({ accountId, leadId, salesCallId: nativeResult.callId, source: "app", confidence: "exact_internal_booking", linkedByUserId: actorUserId, linkedAt: now })
      .onConflictDoNothing();
    await tx.insert(crmLeadStageHistory).values({ accountId, leadId, fromStage: lead.crmStage, toStage: "call_booked", actorUserId, responsibleSetterId: lead.setterId, source: "app", changedAt: now });
    await tx
      .insert(crmLeadEvents)
      .values(
        eventValues({
          accountId,
          leadId,
          actorUserId,
          type: "call_booked",
          source: "app",
          sourceEventKey: eventKey,
          occurredAt: nativeResult.startAt,
          capturedAt: now,
          metadata: {
            bookingId: nativeResult.bookingId,
            salesCallId: nativeResult.callId,
            scheduledAt: nativeResult.startAt.toISOString(),
            timeZone: nativeResult.eventTimeZone,
            closerName: nativeResult.closerName,
            closerUserId,
            responsibleSetterId: lead.setterId,
            bookingMode: "native_crm",
          },
        }),
      )
      .onConflictDoNothing();

    return {
      bookingId: nativeResult.bookingId,
      callId: nativeResult.callId,
      scheduledAt: nativeResult.startAt.toISOString(),
      timeZone: nativeResult.eventTimeZone,
      closerName: nativeResult.closerName,
    };
  });
}

export async function setCrmOutcome(accountId: string, leadId: string, outcome: CrmLeadOutcome, actorUserId: string, source: CrmEventSource = "app", idempotencyKey?: string | null, lostReason?: CrmLostReason | null, note?: string): Promise<CrmLeadListItem | null> {
  return db.transaction(async (tx) => {
    const [current] = await tx.select().from(leads).where(and(eq(leads.id, leadId), eq(leads.accountId, accountId))).limit(1);
    if (!current) return null;
    const eventKey = idempotencyKey ? `outcome:${idempotencyKey}` : null;
    if (eventKey) {
      const [existingEvent] = await tx.select({ id: crmLeadEvents.id }).from(crmLeadEvents).where(and(eq(crmLeadEvents.accountId, accountId), eq(crmLeadEvents.leadId, leadId), eq(crmLeadEvents.type, eventForOutcome(outcome)), eq(crmLeadEvents.sourceEventKey, eventKey))).limit(1);
      if (existingEvent) return toLeadItem(current);
    }
    if (current.crmOutcome === outcome && outcome !== "no_show") return toLeadItem(current);
    const changedAt = new Date();
    let noShowCallScheduledAt: Date | null = null;
    if (outcome === "no_show") {
      const [noShowCall] = await tx
        .select({ scheduledAt: salesCalls.scheduledAt })
        .from(crmCallLinks)
        .innerJoin(salesCalls, eq(crmCallLinks.salesCallId, salesCalls.id))
        .where(and(eq(crmCallLinks.accountId, accountId), eq(crmCallLinks.leadId, leadId), eq(salesCalls.userId, accountId), ne(salesCalls.attendance, "cancelled")))
        .orderBy(desc(salesCalls.scheduledAt), desc(salesCalls.id))
        .limit(1);
      noShowCallScheduledAt = noShowCall?.scheduledAt ?? null;
    }
    const [updated] = await tx.update(leads).set({ crmOutcome: outcome, isNoShow: outcome === "no_show", ...(outcome === "lost" ? { lostReason: lostReason ?? null } : { lostReason: null }), updatedAt: changedAt }).where(and(eq(leads.id, leadId), eq(leads.accountId, accountId))).returning();
    await tx.insert(crmLeadEvents).values(eventValues({ accountId, leadId, actorUserId, type: eventForOutcome(outcome), source, sourceEventKey: eventKey, occurredAt: changedAt, capturedAt: changedAt, metadata: { fromOutcome: current.crmOutcome, toOutcome: outcome, responsibleSetterId: current.setterId, lostReason: lostReason ?? null } })).onConflictDoNothing();
    if (outcome === "lost" && note?.trim()) {
      const noteEventKey = eventKey ? `${eventKey}:note` : null;
      const [comment] = await tx.insert(leadComments).values({ leadId, userId: actorUserId, body: note.trim() }).returning();
      await tx.insert(crmLeadEvents).values(eventValues({ accountId, leadId, actorUserId, type: "note_added", source, sourceEventKey: noteEventKey, occurredAt: changedAt, capturedAt: changedAt, metadata: { commentId: comment.id, context: "lost" } })).onConflictDoNothing();
    }
    if (outcome === "no_show") {
      const responsibleUserId = current.setterId ? (await tx.select({ userId: setters.userId }).from(setters).where(eq(setters.id, current.setterId)).limit(1))[0]?.userId ?? actorUserId : actorUserId;
      const dueAt = getNoShowFollowUpDueAt(noShowCallScheduledAt, changedAt);
      const [createdAction] = await tx.insert(crmActions).values({ accountId, leadId, category: "appointment", type: "no_show_follow_up", title: "Recontacter le lead après son no-show", dueAt, status: "open", responsibleUserId, createdByUserId: actorUserId, source, idempotencyKey: `no-show:${leadId}` }).onConflictDoNothing().returning({ id: crmActions.id });
      if (createdAction) {
        await tx.insert(crmLeadEvents).values(eventValues({ accountId, leadId, actorUserId, type: "action_created", source, sourceEventKey: `action:${createdAction.id}`, occurredAt: dueAt, capturedAt: changedAt, metadata: { actionId: createdAction.id, category: "appointment", type: "no_show_follow_up" } })).onConflictDoNothing();
      }
    }
    return updated ? toLeadItem(updated) : null;
  });
}

export type CrmCallResult = "showed" | "no_show" | "awaiting_decision" | "not_closed";

export async function setCrmCallResult(accountId: string, salesCallId: string, result: CrmCallResult, actorUserId: string): Promise<CrmCallView | null> {
  const linked = await db.transaction(async (tx) => {
    const [row] = await tx
      .select({ call: salesCalls, link: crmCallLinks, lead: leads })
      .from(salesCalls)
      .leftJoin(crmCallLinks, and(eq(crmCallLinks.salesCallId, salesCalls.id), eq(crmCallLinks.accountId, accountId)))
      .leftJoin(leads, and(eq(crmCallLinks.leadId, leads.id), eq(leads.accountId, accountId)))
      .where(and(eq(salesCalls.id, salesCallId), eq(salesCalls.userId, accountId)))
      .for("update")
      .limit(1);
    if (!row) return false;

    const now = new Date();
    const attendance = result === "no_show" ? "no_show" : "showed";
    const outcome = result === "awaiting_decision" ? "awaiting_decision" : result === "not_closed" ? "not_closed" : "pending";
    const decisionDueAt = result === "awaiting_decision" ? row.call.decisionDueAt ?? new Date(now.getTime() + 2 * 86_400_000) : null;
    await tx
      .update(salesCalls)
      .set({ attendance, outcome, decisionDueAt, outcomeSetAt: now, updatedAt: now })
      .where(and(eq(salesCalls.id, salesCallId), eq(salesCalls.userId, accountId)));

    if (row.link?.leadId && row.lead) {
      const eventType = result === "no_show" ? "no_show_marked" : "outcome_changed";
      await tx.insert(crmLeadEvents).values(eventValues({
        accountId,
        leadId: row.link.leadId,
        actorUserId,
        type: eventType,
        source: "app",
        sourceEventKey: `call-result:${salesCallId}:${result}`,
        occurredAt: now,
        capturedAt: now,
        metadata: { salesCallId, result, attendance, outcome, responsibleSetterId: row.lead.setterId },
      })).onConflictDoNothing();

      if (result === "no_show" && row.lead.crmOutcome !== "sold") {
        await tx.update(leads).set({ crmOutcome: "no_show", isNoShow: true, updatedAt: now }).where(and(eq(leads.id, row.link.leadId), eq(leads.accountId, accountId)));
        const responsibleUserId = row.lead.setterId
          ? (await tx.select({ userId: setters.userId }).from(setters).where(eq(setters.id, row.lead.setterId)).limit(1))[0]?.userId ?? actorUserId
          : actorUserId;
        const [createdAction] = await tx.insert(crmActions).values({
          accountId,
          leadId: row.link.leadId,
          category: "appointment",
          type: "no_show_follow_up",
          title: "Recontacter le lead après son no-show",
          dueAt: getNoShowFollowUpDueAt(row.call.scheduledAt, now),
          status: "open",
          responsibleUserId,
          createdByUserId: actorUserId,
          source: "app",
          idempotencyKey: `no-show:${row.link.leadId}`,
        }).onConflictDoNothing().returning({ id: crmActions.id });
        if (createdAction) {
          await tx.insert(crmLeadEvents).values(eventValues({ accountId, leadId: row.link.leadId, actorUserId, type: "action_created", source: "app", sourceEventKey: `action:${createdAction.id}`, occurredAt: now, capturedAt: now, metadata: { actionId: createdAction.id, category: "appointment", type: "no_show_follow_up", salesCallId } })).onConflictDoNothing();
        }
      }

      if (result !== "awaiting_decision") {
        await tx.update(crmActions).set({ status: "cancelled", completedAt: now, completedByUserId: actorUserId, updatedAt: now }).where(and(eq(crmActions.accountId, accountId), eq(crmActions.leadId, row.link.leadId), eq(crmActions.type, "call_decision"), eq(crmActions.status, "open")));
      } else {
        const [createdAction] = await tx.insert(crmActions).values({
          accountId,
          leadId: row.link.leadId,
          category: "sales",
          type: "call_decision",
          title: "Relancer pour obtenir la décision après l'appel",
          dueAt: row.call.decisionDueAt ?? new Date(now.getTime() + 2 * 86_400_000),
          status: "open",
          responsibleUserId: row.lead.setterId ? (await tx.select({ userId: setters.userId }).from(setters).where(eq(setters.id, row.lead!.setterId!)).limit(1))[0]?.userId ?? actorUserId : actorUserId,
          createdByUserId: actorUserId,
          source: "app",
          sourceId: salesCallId,
          idempotencyKey: `call-decision:${salesCallId}`,
        }).onConflictDoNothing().returning({ id: crmActions.id });
        if (createdAction) {
          await tx.insert(crmLeadEvents).values(eventValues({ accountId, leadId: row.link.leadId, actorUserId, type: "action_created", source: "app", sourceEventKey: `action:${createdAction.id}`, occurredAt: row.call.decisionDueAt ?? now, capturedAt: now, metadata: { actionId: createdAction.id, category: "sales", type: "call_decision", salesCallId } })).onConflictDoNothing();
        }
      }
    }
    return true;
  });
  if (!linked) return null;
  return (await getCrmCalls(accountId)).find((call) => call.id === salesCallId) ?? null;
}

export async function reopenCrmLead(accountId: string, leadId: string, actorUserId: string, requestedStage?: CrmLeadStage, idempotencyKey?: string | null): Promise<CrmLeadListItem | null> {
  return db.transaction(async (tx) => {
    const [current] = await tx.select().from(leads).where(and(eq(leads.id, leadId), eq(leads.accountId, accountId))).limit(1);
    if (!current) return null;
    const eventKey = idempotencyKey ? `reopen:${idempotencyKey}` : null;
    if (eventKey) {
      const [existingEvent] = await tx.select({ id: crmLeadEvents.id }).from(crmLeadEvents).where(and(eq(crmLeadEvents.accountId, accountId), eq(crmLeadEvents.leadId, leadId), eq(crmLeadEvents.type, "lead_reopened"), eq(crmLeadEvents.sourceEventKey, eventKey))).limit(1);
      if (existingEvent) return toLeadItem(current);
    }
    const nextStage = requestedStage ?? defaultStageAfterReopen(current.crmStage);
    const changedAt = new Date();
    const stageChanged = current.crmStage !== nextStage;
    const [updated] = await tx.update(leads).set({
      crmOutcome: "none",
      isNoShow: false,
      crmStage: nextStage,
      stage: legacyStageForCrmStage(nextStage),
      respondedAt: current.respondedAt ?? (crmStageImpliesResponse(nextStage) ? changedAt : null),
      updatedAt: changedAt,
    }).where(and(eq(leads.id, leadId), eq(leads.accountId, accountId))).returning();
    if (!updated) return null;
    const stageEventKey = eventKey ? `${eventKey}:stage` : null;
    if (stageChanged) {
      await tx.insert(crmLeadStageHistory).values({ accountId, leadId, fromStage: current.crmStage, toStage: nextStage, actorUserId, responsibleSetterId: current.setterId, source: "app", changedAt });
      await tx.insert(crmLeadEvents).values(eventValues({ accountId, leadId, actorUserId, type: "stage_changed", source: "app", sourceEventKey: stageEventKey, occurredAt: changedAt, capturedAt: changedAt, metadata: { fromStage: current.crmStage, toStage: nextStage, responsibleSetterId: current.setterId, source: "reopen" } })).onConflictDoNothing();
      await tx.insert(crmLeadEvents).values(eventValues({ accountId, leadId, actorUserId, type: eventForStage(nextStage), source: "app", sourceEventKey: stageEventKey ? `${stageEventKey}:milestone` : null, occurredAt: changedAt, capturedAt: changedAt, metadata: { source: "reopen", responsibleSetterId: current.setterId } })).onConflictDoNothing();
      if (current.crmStage === "first_message_sent" && nextStage === "conversation_in_progress") {
        await tx.insert(crmLeadEvents).values(eventValues({ accountId, leadId, actorUserId, type: "response_received", source: "app", sourceEventKey: stageEventKey ? `${stageEventKey}:response` : null, occurredAt: changedAt, capturedAt: changedAt, metadata: { responsibleSetterId: current.setterId, confirmedFrom: "stage_change" } })).onConflictDoNothing();
      }
    }
    await tx.insert(crmLeadEvents).values(eventValues({ accountId, leadId, actorUserId, type: "lead_reopened", source: "app", sourceEventKey: eventKey, occurredAt: changedAt, capturedAt: changedAt, metadata: { previousOutcome: current.crmOutcome, previousStage: current.crmStage, stage: nextStage } })).onConflictDoNothing();
    return updated ? toLeadItem(updated) : null;
  });
}

export async function reassignCrmLead(accountId: string, leadId: string, nextSetterId: string | null, actorUserId: string, idempotencyKey: string): Promise<CrmLeadListItem | null> {
  const nextSetter = nextSetterId === "self"
    ? await getOrCreateSetterForActor(accountId, actorUserId)
    : await getSetterForAccount(accountId, nextSetterId);
  if (nextSetterId && !nextSetter) throw new Error("Le responsable n'appartient pas à ce compte.");
  const resolvedNextSetterId = nextSetter?.id ?? null;
  return db.transaction(async (tx) => {
    const [current] = await tx.select().from(leads).where(and(eq(leads.id, leadId), eq(leads.accountId, accountId))).limit(1);
    if (!current) return null;
    const eventKey = `responsibility:${idempotencyKey}`;
    const [existingEvent] = await tx.select({ id: crmLeadEvents.id }).from(crmLeadEvents).where(and(eq(crmLeadEvents.accountId, accountId), eq(crmLeadEvents.leadId, leadId), eq(crmLeadEvents.type, "responsibility_changed"), eq(crmLeadEvents.sourceEventKey, eventKey))).limit(1);
    if (existingEvent) return toLeadItem(current);
    if (current.setterId === resolvedNextSetterId) return toLeadItem(current, nextSetter?.name ?? null);
    const changedAt = new Date();
    const [updated] = await tx.update(leads).set({ setterId: resolvedNextSetterId, updatedAt: changedAt }).where(and(eq(leads.id, leadId), eq(leads.accountId, accountId))).returning();
    await tx.insert(crmResponsibilityHistory).values({ accountId, leadId, previousSetterId: current.setterId, nextSetterId: resolvedNextSetterId, actorUserId });
    await tx.insert(crmLeadEvents).values(eventValues({ accountId, leadId, actorUserId, type: "responsibility_changed", source: "app", sourceEventKey: eventKey, occurredAt: changedAt, capturedAt: changedAt, metadata: { previousSetterId: current.setterId, nextSetterId: resolvedNextSetterId } })).onConflictDoNothing();
    const nextResponsibleUserId = nextSetter?.userId ?? null;
    await tx.update(crmActions).set({ responsibleUserId: nextResponsibleUserId, updatedAt: new Date() }).where(and(eq(crmActions.accountId, accountId), eq(crmActions.leadId, leadId), eq(crmActions.category, "prospecting"), eq(crmActions.status, "open")));
    return updated ? toLeadItem(updated, nextSetter?.name ?? null) : null;
  });
}

export async function addCrmNote(accountId: string, leadId: string, actorUserId: string, body: string, source: CrmEventSource = "app", idempotencyKey?: string | null): Promise<{ id: string; userId: string; body: string; createdAt: string } | null> {
  return db.transaction(async (tx) => {
    const [lead] = await tx.select({ id: leads.id }).from(leads).where(and(eq(leads.id, leadId), eq(leads.accountId, accountId))).limit(1);
    if (!lead) return null;
    const eventKey = idempotencyKey ? `note:${idempotencyKey}` : null;
    if (eventKey) {
      const [existingEvent] = await tx.select({ commentId: crmLeadEvents.metadata }).from(crmLeadEvents).where(and(eq(crmLeadEvents.accountId, accountId), eq(crmLeadEvents.leadId, leadId), eq(crmLeadEvents.type, "note_added"), eq(crmLeadEvents.sourceEventKey, eventKey))).limit(1);
      const commentId = existingEvent?.commentId.commentId;
      if (typeof commentId === "string") {
        const [existingComment] = await tx.select().from(leadComments).where(and(eq(leadComments.id, commentId), eq(leadComments.leadId, leadId))).limit(1);
        if (existingComment) return { id: existingComment.id, userId: existingComment.userId, body: existingComment.body, createdAt: existingComment.createdAt.toISOString() };
      }
    }
    const [comment] = await tx.insert(leadComments).values({ leadId, userId: actorUserId, body }).returning();
    const createdAt = comment.createdAt;
    await tx.insert(crmLeadEvents).values(eventValues({ accountId, leadId, actorUserId, type: "note_added", source, sourceEventKey: eventKey, occurredAt: createdAt, capturedAt: new Date(), metadata: { commentId: comment.id } })).onConflictDoNothing();
    return { id: comment.id, userId: comment.userId, body: comment.body, createdAt: createdAt.toISOString() };
  });
}

async function accountUserExists(accountId: string, userId: string): Promise<boolean> {
  const [owner] = await db.select({ id: businesses.id }).from(businesses).where(and(eq(businesses.id, accountId), eq(businesses.ownerUserId, userId))).limit(1);
  if (owner) return true;
  const [member] = await db.select({ id: teamMembers.id }).from(teamMembers).where(and(eq(teamMembers.accountId, accountId), eq(teamMembers.memberUserId, userId), eq(teamMembers.status, "active"))).limit(1);
  return Boolean(member);
}

export async function getCrmActions(accountId: string, filters: CrmActionFilters & { leadId?: string } = {}, pagination: CrmActionPagination = {}): Promise<CrmActionView[]> {
  const conditions = [eq(crmActions.accountId, accountId)];
  if (filters.leadId) conditions.push(eq(crmActions.leadId, filters.leadId));
  if (filters.category) conditions.push(eq(crmActions.category, filters.category));
  if (filters.relanceOnly) conditions.push(or(eq(crmActions.type, "follow_up"), eq(crmActions.type, "no_show_follow_up")) ?? eq(crmActions.id, "00000000-0000-0000-0000-000000000000"));
  if (filters.status) conditions.push(eq(crmActions.status, filters.status));
  if (filters.responsibleUserId) conditions.push(eq(crmActions.responsibleUserId, filters.responsibleUserId));
  if (filters.overdueOnly) conditions.push(lt(crmActions.dueAt, new Date()), eq(crmActions.status, "open"));
  if (filters.dueTodayOnly) {
    const { start, end } = getCrmLocalDayBounds(filters.timeZone ?? "UTC");
    conditions.push(gte(crmActions.dueAt, start), lt(crmActions.dueAt, end), eq(crmActions.status, "open"));
  }
  conditions.push(eq(leads.accountId, accountId));
  const limit = Math.min(Math.max(pagination.limit ?? 500, 1), 500);
  const offset = Math.max(pagination.offset ?? 0, 0);
  const rows = await db.select({ action: crmActions, lead: { displayName: leads.displayName, firstName: leads.firstName, lastName: leads.lastName, normalizedHandle: leads.normalizedHandle }, responsible: { id: users.id, displayName: users.displayName, email: users.email } }).from(crmActions).innerJoin(leads, and(eq(crmActions.leadId, leads.id), eq(leads.accountId, accountId))).leftJoin(users, eq(crmActions.responsibleUserId, users.id)).where(and(...conditions)).orderBy(asc(crmActions.status), asc(crmActions.dueAt), desc(crmActions.priority), asc(crmActions.id)).limit(limit).offset(offset);
  const nextCalls = await getNextCalls(accountId, Array.from(new Set(rows.map(({ action }) => action.leadId))));
  return rows.map(({ action, lead, responsible }) => {
    const nextCall = nextCalls.get(action.leadId);
    return toActionView({ action, lead, responsible, nextCall: nextCall ? { scheduledAt: nextCall.scheduledAt, timeZone: nextCall.timeZone, closer: nextCall.closer, attendance: nextCall.attendance, outcome: nextCall.outcome } : null });
  });
}

export async function createCrmAction(accountId: string, actorUserId: string, input: CrmActionInput): Promise<CrmActionView | null> {
  if (input.responsibleUserId && !(await accountUserExists(accountId, input.responsibleUserId))) throw new Error("Le responsable n'appartient pas à ce compte.");
  return db.transaction(async (tx) => {
    const [lead] = await tx.select({ id: leads.id }).from(leads).where(and(eq(leads.id, input.leadId), eq(leads.accountId, accountId))).limit(1);
    if (!lead) return null;
    const responsibleUserId = input.responsibleUserId ?? actorUserId;
    const actionSource = input.source ?? "app";
    const findExisting = async () => {
      const [existing] = await tx.select({ action: crmActions, lead: { displayName: leads.displayName, firstName: leads.firstName, lastName: leads.lastName, normalizedHandle: leads.normalizedHandle }, responsible: { id: users.id, displayName: users.displayName, email: users.email } }).from(crmActions).innerJoin(leads, and(eq(crmActions.leadId, leads.id), eq(leads.accountId, accountId))).leftJoin(users, eq(crmActions.responsibleUserId, users.id)).where(and(eq(crmActions.accountId, accountId), eq(crmActions.idempotencyKey, input.idempotencyKey ?? ""))).limit(1);
      return existing;
    };
    if (input.idempotencyKey) {
      const existing = await findExisting();
      if (existing) {
        if (existing.action.leadId !== input.leadId || existing.action.category !== input.category || existing.action.type !== input.type || existing.action.title !== input.title || existing.action.dueAt.getTime() !== input.dueAt.getTime() || existing.action.responsibleUserId !== responsibleUserId) throw new Error("CRM_IDEMPOTENCY_CONFLICT");
        return toActionView(existing);
      }
    }
    const [created] = await tx.insert(crmActions).values({ accountId, leadId: input.leadId, category: input.category, type: input.type, title: input.title, dueAt: input.dueAt, priority: input.priority ?? 0, responsibleUserId, createdByUserId: actorUserId, source: actionSource, sourceId: input.sourceId ?? null, idempotencyKey: input.idempotencyKey ?? null, updatedAt: new Date() }).onConflictDoNothing({ target: [crmActions.accountId, crmActions.idempotencyKey] }).returning();
    if (!created) {
      const existing = await findExisting();
      if (!existing) throw new Error("CRM_ACTION_CREATE_FAILED");
      if (existing.action.leadId !== input.leadId || existing.action.category !== input.category || existing.action.type !== input.type || existing.action.title !== input.title || existing.action.dueAt.getTime() !== input.dueAt.getTime() || existing.action.responsibleUserId !== responsibleUserId) throw new Error("CRM_IDEMPOTENCY_CONFLICT");
      return toActionView(existing);
    }
    const now = new Date();
    await tx.insert(crmLeadEvents).values(eventValues({ accountId, leadId: input.leadId, actorUserId, type: "action_created", source: actionSource, sourceEventKey: `action:${created.id}`, occurredAt: now, capturedAt: now, metadata: { actionId: created.id, category: input.category, type: input.type } })).onConflictDoNothing();
    const [joined] = await tx.select({ action: crmActions, lead: { displayName: leads.displayName, firstName: leads.firstName, lastName: leads.lastName, normalizedHandle: leads.normalizedHandle }, responsible: { id: users.id, displayName: users.displayName, email: users.email } }).from(crmActions).innerJoin(leads, and(eq(crmActions.leadId, leads.id), eq(leads.accountId, accountId))).leftJoin(users, eq(crmActions.responsibleUserId, users.id)).where(and(eq(crmActions.accountId, accountId), eq(crmActions.id, created.id))).limit(1);
    return joined ? toActionView(joined) : null;
  });
}

export async function completeCrmAction(accountId: string, actionId: string, actorUserId: string, status: "completed" | "cancelled", canManage = false, idempotencyKey?: string | null): Promise<CrmActionView | null> {
  return db.transaction(async (tx) => {
    const [current] = await tx.select().from(crmActions).where(and(eq(crmActions.id, actionId), eq(crmActions.accountId, accountId))).limit(1);
    if (!current) return null;
    const [currentView] = await tx.select({ action: crmActions, lead: { displayName: leads.displayName, firstName: leads.firstName, lastName: leads.lastName, normalizedHandle: leads.normalizedHandle }, responsible: { id: users.id, displayName: users.displayName, email: users.email } }).from(crmActions).innerJoin(leads, and(eq(crmActions.leadId, leads.id), eq(leads.accountId, accountId))).leftJoin(users, eq(crmActions.responsibleUserId, users.id)).where(and(eq(crmActions.id, actionId), eq(crmActions.accountId, accountId))).limit(1);
    if (current.status !== "open") return current.status === status && currentView ? toActionView(currentView) : null;
    if (!canManage && current.responsibleUserId !== actorUserId) return null;
    const now = new Date();
    const [updated] = await tx.update(crmActions).set({ status, completedAt: status === "completed" ? now : null, completedByUserId: status === "completed" ? actorUserId : null, updatedAt: now }).where(and(eq(crmActions.id, actionId), eq(crmActions.accountId, accountId), eq(crmActions.status, "open"))).returning();
    if (!updated) return currentView ? toActionView(currentView) : null;
    await tx.insert(crmLeadEvents).values(eventValues({ accountId, leadId: current.leadId, actorUserId, type: status === "completed" ? "action_completed" : "action_cancelled", source: "app", sourceEventKey: idempotencyKey ? `action:${actionId}:${status}:${idempotencyKey}` : `action:${actionId}:${status}`, occurredAt: now, capturedAt: now, metadata: { actionId } })).onConflictDoNothing();
    const [joined] = await tx.select({ action: crmActions, lead: { displayName: leads.displayName, firstName: leads.firstName, lastName: leads.lastName, normalizedHandle: leads.normalizedHandle }, responsible: { id: users.id, displayName: users.displayName, email: users.email } }).from(crmActions).innerJoin(leads, and(eq(crmActions.leadId, leads.id), eq(leads.accountId, accountId))).leftJoin(users, eq(crmActions.responsibleUserId, users.id)).where(and(eq(crmActions.id, updated.id), eq(crmActions.accountId, accountId))).limit(1);
    return joined ? toActionView(joined) : null;
  });
}

export async function rescheduleCrmAction(accountId: string, actionId: string, actorUserId: string, dueAt: Date, canManage = false, idempotencyKey: string): Promise<CrmActionView | null> {
  return db.transaction(async (tx) => {
    const [current] = await tx.select().from(crmActions).where(and(eq(crmActions.id, actionId), eq(crmActions.accountId, accountId))).for("update").limit(1);
    if (!current) return null;
    if (!canManage && current.responsibleUserId !== actorUserId) return null;
    const eventKey = `action-rescheduled:${actionId}:${idempotencyKey}`;
    const [existingEvent] = await tx.select({ id: crmLeadEvents.id }).from(crmLeadEvents).where(and(eq(crmLeadEvents.accountId, accountId), eq(crmLeadEvents.leadId, current.leadId), eq(crmLeadEvents.type, "action_rescheduled"), eq(crmLeadEvents.sourceEventKey, eventKey))).limit(1);
    if (existingEvent) {
      const [existingView] = await tx.select({ action: crmActions, lead: { displayName: leads.displayName, firstName: leads.firstName, lastName: leads.lastName, normalizedHandle: leads.normalizedHandle }, responsible: { id: users.id, displayName: users.displayName, email: users.email } }).from(crmActions).innerJoin(leads, and(eq(crmActions.leadId, leads.id), eq(leads.accountId, accountId))).leftJoin(users, eq(crmActions.responsibleUserId, users.id)).where(and(eq(crmActions.id, actionId), eq(crmActions.accountId, accountId))).limit(1);
      return existingView ? toActionView(existingView) : null;
    }
    if (current.status !== "open") return null;
    const changedAt = new Date();
    const [updated] = await tx.update(crmActions).set({ dueAt, updatedAt: changedAt }).where(and(eq(crmActions.id, actionId), eq(crmActions.accountId, accountId), eq(crmActions.status, "open"))).returning();
    if (!updated) return null;
    await tx.insert(crmLeadEvents).values(eventValues({ accountId, leadId: current.leadId, actorUserId, type: "action_rescheduled", source: "app", sourceEventKey: eventKey, occurredAt: changedAt, capturedAt: changedAt, metadata: { actionId, previousDueAt: current.dueAt.toISOString(), nextDueAt: dueAt.toISOString() } })).onConflictDoNothing();
    const [joined] = await tx.select({ action: crmActions, lead: { displayName: leads.displayName, firstName: leads.firstName, lastName: leads.lastName, normalizedHandle: leads.normalizedHandle }, responsible: { id: users.id, displayName: users.displayName, email: users.email } }).from(crmActions).innerJoin(leads, and(eq(crmActions.leadId, leads.id), eq(leads.accountId, accountId))).leftJoin(users, eq(crmActions.responsibleUserId, users.id)).where(and(eq(crmActions.id, updated.id), eq(crmActions.accountId, accountId))).limit(1);
    return joined ? toActionView(joined) : null;
  });
}

export async function getNextCrmAction(accountId: string, responsibleUserId: string | null, excludedActionId: string, filters: Pick<CrmActionFilters, "category" | "relanceOnly" | "overdueOnly" | "dueTodayOnly" | "timeZone"> = {}): Promise<CrmActionView | null> {
  const actions = await getCrmActions(accountId, { status: "open", responsibleUserId: responsibleUserId ?? undefined, ...filters }, { limit: 100 });
  return actions.find((action) => action.id !== excludedActionId) ?? null;
}

export type CrmCallPagination = { limit: number; offset: number };

export async function getCrmCalls(accountId: string, leadId?: string, filters: CrmCallFilters = {}, pagination?: CrmCallPagination): Promise<CrmCallView[]> {
  const conditions = [eq(salesCalls.userId, accountId)];
  if (leadId) conditions.push(eq(crmCallLinks.leadId, leadId));
  if (filters.unlinkedOnly) conditions.push(isNull(crmCallLinks.leadId));
  if (filters.source) conditions.push(eq(salesCalls.source, filters.source));
  if (filters.attendance) conditions.push(eq(salesCalls.attendance, filters.attendance));
  if (filters.outcome) conditions.push(eq(salesCalls.outcome, filters.outcome));
  if (filters.from && !Number.isNaN(Date.parse(filters.from))) conditions.push(gte(salesCalls.scheduledAt, new Date(`${filters.from}T00:00:00.000Z`)));
  if (filters.to && !Number.isNaN(Date.parse(filters.to))) conditions.push(lte(salesCalls.scheduledAt, new Date(`${filters.to}T23:59:59.999Z`)));
  if (filters.search?.trim()) {
    const pattern = `%${filters.search.trim()}%`;
    conditions.push(or(
      ilike(salesCalls.inviteeName, pattern),
      ilike(salesCalls.inviteeEmail, pattern),
      ilike(salesCalls.inviteePhone, pattern),
      ilike(salesCalls.iclosedCallId, pattern),
      ilike(salesCalls.eventType, pattern),
      ilike(leads.displayName, pattern),
      ilike(leads.firstName, pattern),
      ilike(leads.lastName, pattern),
      ilike(leads.normalizedHandle, pattern),
    ) ?? eq(salesCalls.id, "00000000-0000-0000-0000-000000000000"));
  }
  const now = new Date();
  if (filters.suggestionStatus) {
    const statusCondition = filters.suggestionStatus === "expired"
      ? sql`current_suggestion.status IN ('ready', 'ambiguous') AND current_suggestion.expires_at IS NOT NULL AND current_suggestion.expires_at <= ${now}`
      : sql`current_suggestion.status = ${filters.suggestionStatus} AND (current_suggestion.status NOT IN ('ready', 'ambiguous') OR current_suggestion.expires_at IS NULL OR current_suggestion.expires_at > ${now})`;
    conditions.push(isNull(crmCallLinks.leadId));
    conditions.push(sql`EXISTS (
      SELECT 1
      FROM crm_call_match_suggestions AS current_suggestion
      WHERE current_suggestion.account_id = ${accountId}
        AND current_suggestion.sales_call_id = ${salesCalls.id}
        AND NOT EXISTS (
          SELECT 1
          FROM crm_call_match_suggestions AS newer_suggestion
          WHERE newer_suggestion.account_id = current_suggestion.account_id
            AND newer_suggestion.sales_call_id = current_suggestion.sales_call_id
            AND (newer_suggestion.updated_at > current_suggestion.updated_at
              OR (newer_suggestion.updated_at = current_suggestion.updated_at AND newer_suggestion.id > current_suggestion.id))
        )
        AND ${statusCondition}
    )`);
  }
  const query = db
    .select({ call: salesCalls, link: crmCallLinks, lead: leads, callSetterName: callSetters.name, leadSetterName: leadSetters.name })
    .from(salesCalls)
    .leftJoin(crmCallLinks, and(eq(crmCallLinks.salesCallId, salesCalls.id), eq(crmCallLinks.accountId, accountId)))
    .leftJoin(leads, and(eq(crmCallLinks.leadId, leads.id), eq(leads.accountId, accountId)))
    .leftJoin(callSetters, eq(salesCalls.setterId, callSetters.id))
    .leftJoin(leadSetters, eq(leads.setterId, leadSetters.id))
    .where(and(...conditions))
    .orderBy(desc(salesCalls.scheduledAt), asc(salesCalls.id));
  const rows = pagination ? await query.limit(pagination.limit).offset(pagination.offset) : await query;
  const suggestions = await getCrmCallSuggestions(accountId, rows.filter(({ link }) => !link?.leadId).map(({ call }) => call.id), now);
  const views = rows.map((row) => toCallView({ ...row, setterName: row.callSetterName ?? row.leadSetterName, suggestion: row.link?.leadId ? null : suggestions.get(row.call.id) ?? null }));
  return views;
}

export async function linkCrmCall(accountId: string, actorUserId: string, leadId: string, salesCallId: string, confidence: string): Promise<CrmCallView | null> {
  const linked = await db.transaction(async (tx) => {
    const [lead] = await tx.select({ id: leads.id }).from(leads).where(and(eq(leads.id, leadId), eq(leads.accountId, accountId))).limit(1);
    const [call] = await tx.select().from(salesCalls).where(and(eq(salesCalls.id, salesCallId), eq(salesCalls.userId, accountId))).limit(1);
    if (!lead || !call) return false;

    const [existing] = await tx
      .select({ leadId: crmCallLinks.leadId })
      .from(crmCallLinks)
      .where(and(eq(crmCallLinks.accountId, accountId), eq(crmCallLinks.salesCallId, salesCallId)))
      .limit(1);
    if (existing) return existing.leadId === leadId;

    const now = new Date();
    const [inserted] = await tx
      .insert(crmCallLinks)
      .values({ accountId, leadId, salesCallId, source: "app", confidence, linkedByUserId: actorUserId, linkedAt: now })
      .onConflictDoNothing({ target: [crmCallLinks.accountId, crmCallLinks.salesCallId] })
      .returning({ id: crmCallLinks.id });
    if (!inserted) return false;
    await tx.insert(crmLeadEvents).values(eventValues({ accountId, leadId, actorUserId, type: "match_confirmed", source: "app", sourceEventKey: `call-link:${salesCallId}`, occurredAt: call.scheduledAt, capturedAt: now, metadata: { salesCallId, confidence } })).onConflictDoNothing();
    return true;
  });
  if (!linked) return null;
  return (await getCrmCalls(accountId, leadId)).find((item) => item.id === salesCallId) ?? null;
}

export type CrmKpiFilters = {
  setterId?: string;
  platform?: CrmPlatform;
  offerId?: string;
  source?: string;
};

export type CrmKpiSetterAttribution = { id: string; actorUserId: string | null };

export async function getCrmKpiSetterAttribution(accountId: string, setterId: string): Promise<CrmKpiSetterAttribution | null> {
  const [setter] = await db.select({
    id: setters.id,
    actorUserId: sql<string | null>`coalesce(${teamMembers.memberUserId}, ${users.id})`,
  }).from(setters)
    .leftJoin(users, sql`lower(trim(${setters.email})) = lower(trim(${users.email}))`)
    .leftJoin(teamMembers, and(
      eq(teamMembers.accountId, accountId),
      ne(teamMembers.status, "removed"),
      sql`lower(trim(${teamMembers.email})) = lower(trim(${setters.email}))`,
    ))
    .where(and(eq(setters.id, setterId), eq(setters.userId, accountId)))
    .orderBy(asc(setters.id))
    .limit(1);
  return setter ?? null;
}

async function loadCrmKpiRows(accountId: string, from: Date, to: Date, setterId: string | undefined, asOf: Date) {
  const fromDate = from.toISOString().slice(0, 10);
  const toDate = to.toISOString().slice(0, 10);
  const fromIso = from.toISOString();
  const asOfIso = asOf.toISOString();
  const eventOccurredAt = sql`coalesce(${crmLeadEvents.occurredAt}, ${crmLeadEvents.createdAt})`;
  const eventCapturedAt = sql`coalesce(${crmLeadEvents.capturedAt}, ${crmLeadEvents.createdAt})`;
  const [setter, eventRows, stageRows, leadRows, callRows, saleRows] = await Promise.all([
    setterId
      ? getCrmKpiSetterAttribution(accountId, setterId).then((row) => row ? [row] : [])
      : Promise.resolve([] as CrmKpiSetterAttribution[]),
    db.select({ event: crmLeadEvents, lead: { platform: leads.platform, offerId: leads.offerId, source: leads.source, setterId: leads.setterId } }).from(crmLeadEvents).innerJoin(leads, and(eq(crmLeadEvents.leadId, leads.id), eq(leads.accountId, accountId))).where(and(
      eq(crmLeadEvents.accountId, accountId),
      ne(crmLeadEvents.type, "pipeline_column_changed"),
      or(
        and(
          eq(crmLeadEvents.type, "first_message_sent"),
          or(lte(eventOccurredAt, asOfIso), lte(eventCapturedAt, asOfIso)),
        ),
        and(gte(eventOccurredAt, fromIso), lte(eventOccurredAt, asOfIso)),
        and(gte(eventCapturedAt, fromIso), lte(eventCapturedAt, asOfIso)),
      ),
    )),
    db.select({ history: crmLeadStageHistory, lead: { id: leads.id, platform: leads.platform, offerId: leads.offerId, source: leads.source, setterId: leads.setterId, crmStage: leads.crmStage, crmOutcome: leads.crmOutcome, createdAt: leads.createdAt } }).from(crmLeadStageHistory).innerJoin(leads, and(eq(crmLeadStageHistory.leadId, leads.id), eq(leads.accountId, accountId))).where(and(
      eq(crmLeadStageHistory.accountId, accountId),
      lte(crmLeadStageHistory.changedAt, asOf),
      or(
        gte(crmLeadStageHistory.changedAt, from),
        and(isNull(crmLeadStageHistory.fromStage), eq(crmLeadStageHistory.toStage, "first_message_sent")),
      ),
    )),
    db.select({ lead: { id: leads.id, platform: leads.platform, offerId: leads.offerId, source: leads.source, setterId: leads.setterId, crmStage: leads.crmStage, crmOutcome: leads.crmOutcome, createdAt: leads.createdAt } }).from(leads).where(eq(leads.accountId, accountId)),
    db.select({ call: salesCalls, link: crmCallLinks, lead: { platform: leads.platform, offerId: leads.offerId, source: leads.source, setterId: leads.setterId } }).from(salesCalls).leftJoin(crmCallLinks, and(eq(crmCallLinks.salesCallId, salesCalls.id), eq(crmCallLinks.accountId, accountId))).leftJoin(leads, and(eq(crmCallLinks.leadId, leads.id), eq(leads.accountId, accountId))).where(and(
      eq(salesCalls.userId, accountId),
      or(
        and(gte(salesCalls.scheduledAt, from), lte(salesCalls.scheduledAt, to)),
        and(gte(salesCalls.createdAt, from), lte(salesCalls.createdAt, asOf)),
        and(gte(crmCallLinks.linkedAt, from), lte(crmCallLinks.linkedAt, asOf)),
      ),
    )),
    db.select({ sale: sales, lead: { platform: leads.platform, offerId: leads.offerId, source: leads.source, setterId: leads.setterId } }).from(sales).leftJoin(leads, and(eq(sales.leadId, leads.id), eq(leads.accountId, accountId))).where(and(eq(sales.userId, accountId), gte(sales.saleDate, fromDate), lte(sales.saleDate, toDate))),
  ]);
  return { setter, eventRows, stageRows, leadRows, callRows, saleRows };
}

function projectCrmKpiRows(rows: Awaited<ReturnType<typeof loadCrmKpiRows>>, filters: CrmKpiFilters, asOf: Date) {
  const { setter, eventRows, stageRows, leadRows, callRows, saleRows } = rows;
  if (filters.setterId && !setter[0]) return { events: [], stageChanges: [], calls: [], sales: [] };
  const setterActorUserId = setter[0]?.actorUserId;
  const matchesLead = (lead: { platform: CrmPlatform | null; offerId: string | null; source: string; setterId: string | null } | null) => {
    if (!lead) return false;
    return matchesCrmKpiAttribution(lead, filters);
  };
  const eventFirstMessageLeadIds = new Set(eventRows
    .filter(({ event }) => event.type === "first_message_sent")
    .map(({ event }) => event.leadId));
  const eventFirstMessageAttribution = new Map(eventRows
    .filter(({ event, lead }) => (
      event.type === "first_message_sent"
      && matchesLead(lead)
    ))
    .map(({ event }) => [event.leadId, !filters.setterId || isCrmKpiEventAttributedToSetter(event, filters.setterId, setterActorUserId)] as const));
  const initialStageCohortLeadIds = new Set(stageRows
    .filter(({ history, lead }) => (
      history.fromStage === null
      && history.toStage === "first_message_sent"
      && !eventFirstMessageLeadIds.has(history.leadId)
      && matchesLead(lead)
      && (!filters.setterId || history.responsibleSetterId === filters.setterId || Boolean(setterActorUserId && history.actorUserId === setterActorUserId))
    ))
    .map(({ history }) => history.leadId));
  const setterCohortLeadIds = new Set([...eventFirstMessageAttribution.entries().filter(([, attributed]) => attributed).map(([leadId]) => leadId), ...initialStageCohortLeadIds]);
  const events = eventRows.filter(({ event, lead }) => {
    if (!matchesLead(lead)) return false;
    if (!filters.setterId) return true;
    if (event.type === "first_message_sent") return true;
    return setterCohortLeadIds.has(event.leadId)
      || lead.setterId === filters.setterId
      || isCrmKpiEventAttributedToSetter(event, filters.setterId, setterActorUserId);
  }).map(({ event, lead }) => ({
    leadId: event.leadId,
    type: event.type,
    actorUserId: event.actorUserId,
    source: event.source,
    sourceEventKey: event.sourceEventKey,
    occurredAt: event.occurredAt,
    capturedAt: event.capturedAt,
    createdAt: event.createdAt,
    metadata: event.metadata,
    ...(filters.setterId && event.type === "first_message_sent"
      ? { includeInCohort: isCrmKpiEventAttributedToSetter(event, filters.setterId, setterActorUserId) || lead.setterId === filters.setterId }
      : {}),
  }));
  const filteredStageRows = stageRows
    .filter(({ history, lead }) => {
      if (!matchesLead(lead)) return false;
      return !filters.setterId
        || setterCohortLeadIds.has(history.leadId)
        || history.responsibleSetterId === filters.setterId
        || Boolean(setterActorUserId && history.actorUserId === setterActorUserId)
        || lead.setterId === filters.setterId
        || (history.fromStage === null && history.toStage === "first_message_sent");
    });
  const latestStatusChangedAtByLead = new Map<string, Date>();
  for (const { history } of filteredStageRows) {
    const previous = latestStatusChangedAtByLead.get(history.leadId);
    if (!previous || history.changedAt > previous) latestStatusChangedAtByLead.set(history.leadId, history.changedAt);
  }
  const filteredStageLeadIds = new Set(filteredStageRows.map(({ history }) => history.leadId));
  const stageChanges: CrmKpiStageChange[] = filteredStageRows
    .map(({ history }) => ({
      leadId: history.leadId,
      fromStage: history.fromStage,
      toStage: history.toStage,
      actorUserId: history.actorUserId,
      responsibleSetterId: history.responsibleSetterId,
      occurredAt: history.changedAt,
      ...(history.fromStage === null && history.toStage === "first_message_sent"
        ? { includeInCohort: eventFirstMessageAttribution.get(history.leadId) ?? initialStageCohortLeadIds.has(history.leadId) }
        : {}),
    }));
  for (const { lead } of leadRows) {
    if (!matchesLead(lead)) continue;
    if (filters.setterId && lead.setterId !== filters.setterId && !setterCohortLeadIds.has(lead.id) && !filteredStageLeadIds.has(lead.id)) continue;
    stageChanges.push({
      leadId: lead.id,
      fromStage: null,
      toStage: lead.crmStage,
      actorUserId: null,
      responsibleSetterId: lead.setterId,
      occurredAt: asOf,
      currentSnapshot: true,
      currentOutcome: lead.crmOutcome,
      lastStatusChangedAt: latestStatusChangedAtByLead.get(lead.id) ?? null,
      createdAt: lead.createdAt,
      includeInCurrentCounts: !filters.setterId || lead.setterId === filters.setterId || setterCohortLeadIds.has(lead.id) || filteredStageLeadIds.has(lead.id),
    });
  }
  const calls = callRows.filter(({ link, lead }) => Boolean(link?.leadId)
    && matchesLead(lead)
    && (!filters.setterId || Boolean(link?.leadId && setterCohortLeadIds.has(link.leadId)) || lead?.setterId === filters.setterId))
    .map(({ link, call }) => ({ leadId: link?.leadId ?? null, scheduledAt: call.scheduledAt, bookedAt: link?.linkedAt ?? call.createdAt, attendance: call.attendance }));
  const linkedSales = saleRows.filter(({ sale, lead }) => Boolean(sale.leadId)
    && matchesLead(lead)
    && (!filters.setterId || setterCohortLeadIds.has(sale.leadId ?? "") || lead?.setterId === filters.setterId))
    .map(({ sale }) => ({ leadId: sale.leadId, saleDate: sale.saleDate, totalPrice: sale.totalPrice }));
  return { events, stageChanges, calls, sales: linkedSales };
}

export async function getCrmKpiSources(accountId: string, from: Date, to: Date, filters: CrmKpiFilters = {}, asOf = new Date()) {
  const rows = await loadCrmKpiRows(accountId, from, to, filters.setterId, asOf);
  return projectCrmKpiRows(rows, filters, asOf);
}

export async function getCrmKpiSourcesByAcquisition(
  accountId: string,
  period: { from: Date; to: Date },
  sources: readonly string[],
  setterId: string | undefined,
  asOf: Date,
) {
  const rows = await loadCrmKpiRows(accountId, period.from, period.to, setterId, asOf);
  return sources.map((source) => ({
    source,
    inputs: projectCrmKpiRows(rows, { source, setterId }, asOf),
  }));
}
