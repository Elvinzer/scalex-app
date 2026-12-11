"use server";

import { refresh, revalidatePath } from "next/cache";
import { getTranslations } from "next-intl/server";
import { z } from "zod";

import { requireUserIdOrError } from "@/lib/current-user";
import { getActiveCloser } from "@/lib/closers/queries";
import { hasCrmPermission, requireCrmAccess, requireCrmPermission } from "@/lib/crm/access";
import { enqueueCrmCallMatchSuggestions, getUnlinkedCrmCallIdsForMatching } from "@/lib/crm/call-match-queue";
import {
  addCrmNote,
  changeCrmStage,
  createCrmInternalBooking,
  completeCrmAction,
  createCrmAction,
  createCrmLead,
  deleteCrmLead,
  getCrmLead,
  getCrmLeadsPage,
  getCrmPipelineStagePages,
  getCrmPipelineColumnPage,
  changeCrmPipelineColumns,
  moveCrmPipelineLead,
  searchCrmProfileCandidates,
  getCrmBookingLink,
  getCrmInternalBookingSlots,
  linkCrmCall,
  reopenCrmLead,
  markCrmContacted,
  markCrmResponse,
  recordCrmBookingLinkSent,
  reassignCrmLead,
  rescheduleCrmAction,
  resolveCrmProfile,
  setCrmOutcome,
  saveCrmQualification,
  getNextCrmAction,
  setCrmCallResult as updateCrmCallResult,
  updateCrmLeadFields,
} from "@/lib/crm/queries";
import { confirmCrmCallMatch, decideCrmCallMatchSuggestion, generateCrmCallMatchSuggestion, type CrmCallMatchDecisionResult } from "@/lib/crm/call-match-suggestions";
import { normalizeCapturedProfile } from "@/lib/crm/normalization";
import { actionCompletionSchema, actionRescheduleSchema, actionSchema, bookingLinkSchema, captureProfileSchema, changeStageSchema, contactStateSchema, crmCallLeadSearchSchema, crmLeadBrowseRequestSchema, crmLeadCaptureSchema, crmPipelineSearchRequestSchema, crmPipelineStagePageRequestSchema, internalBookingSchema, internalBookingSlotsSchema, internalBookingStatusSchema, leadFieldsSchema, noteSchema, outcomeSchema, qualificationSchema, reopenSchema, responsibilitySchema, responseSchema } from "@/lib/crm/schemas";
import type { CrmBookingAvailabilityView, CrmCallMatchStatus, CrmCapturedProfile, CrmLeadListItem, CrmMutationResult, CrmProfileResolution } from "@/lib/crm/types";
import type { CrmPipelineBoard } from "@/lib/crm/queries";
import { crmPipelineColumnIdSchema, crmPipelineColumnMutationSchema } from "@/lib/crm/pipeline-columns";
import { CRM_PIPELINE_STAGE_PAGE_SIZE } from "@/lib/crm/lead-pagination";
import { scheduleNativeBookingSideEffects } from "@/lib/native-booking/booking";
import { getNativeBookingSideEffectStatus } from "@/lib/native-booking/queries";
import type { NativeBookingSideEffectStatus } from "@/lib/native-booking/status";
import { CRM_LEADS_PAGE_SIZE } from "@/lib/crm/lead-pagination";

type ErrorResult = { state: "error"; error: string };
type CrmErrorKey = "requestFailed" | "access" | "invalidProfile" | "ambiguousMatch" | "invalidData" | "invalidStage" | "invalidOutcome" | "leadNotFound" | "invalidResponsibility" | "responsibleAccount" | "invalidNote" | "invalidAction" | "cannotCreateAction" | "actionNotFound" | "invalidAssociation" | "leadOrCallNotFound" | "captureFailed" | "callMatchInvalid" | "callMatchExpired" | "callMatchConflict" | "callMatchNotFound" | "callMatchQueueUnavailable" | "bookingUnavailable" | "bookingConflict" | "bookingInvalid";

function mutationError(error: string): ErrorResult {
  return { state: "error", error };
}

function mutationSaved(): CrmMutationResult {
  return { state: "saved", error: null };
}

function mutationSavedWith<T extends object>(payload: T): CrmMutationResult<T> {
  return { state: "saved", error: null, ...payload };
}

async function currentUser(): Promise<string | ErrorResult> {
  const userId = await requireUserIdOrError();
  return typeof userId === "string" ? userId : mutationError(userId.error);
}

export async function getCrmLeadDetailAction(leadId: string) {
  const userId = await currentUser();
  if (typeof userId !== "string") return null;
  const access = await requireCrmAccess(userId);
  if (!access || !z.string().uuid().safeParse(leadId).success) return null;
  return getCrmLead(access.accountId, leadId);
}

export type CrmLeadPageActionResult =
  | { state: "ready"; leads: CrmLeadListItem[]; totalCount: number }
  | { state: "error" };

export async function getCrmLeadsPageAction(input: unknown): Promise<CrmLeadPageActionResult> {
  const userId = await currentUser();
  if (typeof userId !== "string") return { state: "error" };
  const access = await requireCrmAccess(userId);
  if (!access) return { state: "error" };
  const parsed = crmLeadBrowseRequestSchema.safeParse(input);
  if (!parsed.success) return { state: "error" };

  try {
    const page = await getCrmLeadsPage(access.accountId, parsed.data.filters, {
      limit: CRM_LEADS_PAGE_SIZE,
      offset: parsed.data.offset,
    });
    return { state: "ready", ...page };
  } catch {
    return { state: "error" };
  }
}

export type CrmPipelineStagePagesActionResult =
  | ({ state: "ready" } & CrmPipelineBoard)
  | { state: "error" };

export async function getCrmPipelineStagePagesAction(input: unknown): Promise<CrmPipelineStagePagesActionResult> {
  const userId = await currentUser();
  if (typeof userId !== "string") return { state: "error" };
  const access = await requireCrmAccess(userId);
  if (!access) return { state: "error" };
  const parsed = crmPipelineSearchRequestSchema.safeParse(input);
  if (!parsed.success) return { state: "error" };

  try {
    const board = await getCrmPipelineStagePages(access.accountId, parsed.data, { limit: CRM_PIPELINE_STAGE_PAGE_SIZE, offset: 0 });
    return { state: "ready", ...board };
  } catch {
    return { state: "error" };
  }
}

export async function getCrmPipelineStagePageAction(input: unknown): Promise<CrmLeadPageActionResult> {
  const userId = await currentUser();
  if (typeof userId !== "string") return { state: "error" };
  const access = await requireCrmAccess(userId);
  if (!access) return { state: "error" };
  const parsed = crmPipelineStagePageRequestSchema.safeParse(input);
  if (!parsed.success) return { state: "error" };

  try {
    const { stage, search, source, offset } = parsed.data;
    const page = await getCrmPipelineColumnPage(access.accountId, stage, { search, source }, offset);
    return page ? { state: "ready", ...page } : { state: "error" };
  } catch {
    return { state: "error" };
  }
}

export type CrmCallLeadSearchActionResult =
  | { state: "ready"; leads: CrmLeadListItem[] }
  | { state: "error" };

export async function searchCrmLeadsForCallAction(input: unknown): Promise<CrmCallLeadSearchActionResult> {
  const userId = await currentUser();
  if (typeof userId !== "string") return { state: "error" };
  const access = await requireCrmPermission(userId, "crm:assign");
  if (!access) return { state: "error" };
  const parsed = crmCallLeadSearchSchema.safeParse(input);
  if (!parsed.success) return { state: "error" };

  try {
    const leads = await searchCrmProfileCandidates(access.accountId, parsed.data.query);
    return { state: "ready", leads: leads.slice(0, 8) };
  } catch {
    return { state: "error" };
  }
}

async function crmError(key: CrmErrorKey = "access"): Promise<string> {
  const t = await getTranslations("crm");
  return t(`errors.${key}`);
}

function refreshCrm(): void {
  revalidatePath("/crm", "layout");
  revalidatePath("/crm");
  revalidatePath("/crm/pipeline");
  revalidatePath("/crm/leads");
  revalidatePath("/crm/actions");
  revalidatePath("/crm/appels");
  refresh();
}

function parseProfile(input: unknown): { profile: CrmCapturedProfile } | null {
  const parsed = captureProfileSchema.safeParse(input);
  if (!parsed.success) return null;
  const profile = normalizeCapturedProfile(parsed.data);
  return profile ? { profile } : null;
}

export async function resolveProfileAction(input: unknown): Promise<{ error: string | null; resolution?: CrmProfileResolution }> {
  const userId = await currentUser();
  if (typeof userId !== "string") return userId;
  const access = await requireCrmAccess(userId);
  if (!access) return { error: await crmError() };
  const parsed = parseProfile(input);
  if (!parsed) return { error: await crmError("invalidProfile") };
  return { error: null, resolution: await resolveCrmProfile(access.accountId, parsed.profile) };
}

export async function captureProfileAction(input: unknown): Promise<CrmMutationResult<{ leadId?: string; created?: boolean }>> {
  const userId = await currentUser();
  if (typeof userId !== "string") return userId;
  const access = await requireCrmAccess(userId);
  if (!access) return mutationError(await crmError());
  const parsedInput = crmLeadCaptureSchema.safeParse(input);
  if (!parsedInput.success) return mutationError(await crmError("invalidProfile"));
  const parsed = normalizeCapturedProfile(parsedInput.data);
  if (!parsed) return mutationError(await crmError("invalidProfile"));
  const resolution = await resolveCrmProfile(access.accountId, parsed);
  if (resolution.kind === "ambiguous") return mutationError(await crmError("ambiguousMatch"));
  try {
    const result = await createCrmLead(access.accountId, { profile: parsed, actorUserId: userId, offerId: parsedInput.data.offerId ?? null, marketingSource: parsedInput.data.source, stage: parsedInput.data.stage, responsibleSetterId: parsedInput.data.responsibleSetterId ?? null, email: null, phone: null, closerUserId: null, source: "app", sourceEventKey: parsedInput.data.sourceEventKey ?? null, idempotencyKey: parsedInput.data.idempotencyKey ?? null });
    refreshCrm();
    return mutationSavedWith({ leadId: result.lead.id, created: result.created });
  } catch {
    return mutationError(await crmError("captureFailed"));
  }
}

export async function updateLeadFieldsAction(input: unknown): Promise<CrmMutationResult> {
  const userId = await currentUser();
  if (typeof userId !== "string") return userId;
  const access = await requireCrmAccess(userId);
  if (!access) return mutationError(await crmError());
  const parsed = leadFieldsSchema.safeParse(input);
  if (!parsed.success) return mutationError(await crmError("invalidData"));
  if (parsed.data.closerUserId && !(await getActiveCloser(access.accountId, parsed.data.closerUserId))) return mutationError(await crmError("invalidData"));
  const { leadId, idempotencyKey, ...fields } = parsed.data;
  const lead = await updateCrmLeadFields(access.accountId, leadId, fields, userId, "app", idempotencyKey);
  if (!lead) return mutationError(await crmError("leadNotFound"));
  refreshCrm();
  return mutationSaved();
}

export async function deleteLeadAction(input: unknown): Promise<CrmMutationResult> {
  const userId = await currentUser();
  if (typeof userId !== "string") return userId;
  const access = await requireCrmPermission(userId, "crm:manage-pipeline");
  if (!access) return mutationError(await crmError());
  const parsed = z.object({ leadId: z.string().uuid() }).safeParse(input);
  if (!parsed.success) return mutationError(await crmError("invalidData"));

  const deleted = await deleteCrmLead(access.accountId, parsed.data.leadId);
  if (!deleted) return mutationError(await crmError("leadNotFound"));

  refreshCrm();
  revalidatePath(`/crm/leads/${parsed.data.leadId}`);
  revalidatePath("/ventes/appels");
  revalidatePath("/dashboard");
  return mutationSaved();
}

export async function changeStageAction(input: unknown): Promise<CrmMutationResult> {
  const userId = await currentUser();
  if (typeof userId !== "string") return userId;
  const access = await requireCrmAccess(userId);
  if (!access) return mutationError(await crmError());
  const parsed = changeStageSchema.safeParse(input);
  if (!parsed.success) return mutationError(await crmError("invalidStage"));
  const lead = await changeCrmStage(access.accountId, parsed.data.leadId, parsed.data.stage, userId, "app", parsed.data.idempotencyKey);
  if (!lead) return mutationError(await crmError("leadNotFound"));
  refreshCrm();
  return mutationSaved();
}

const movePipelineLeadSchema = z.object({
  leadId: z.string().uuid(),
  columnId: crmPipelineColumnIdSchema,
  fromColumnId: crmPipelineColumnIdSchema.optional(),
  expectedLeadRevision: z.number().int().min(1),
  expectedConfigRevision: z.number().int().min(1),
  operationId: z.string().uuid(),
});

export async function movePipelineLeadAction(input: unknown): Promise<CrmMutationResult> {
  const userId = await currentUser();
  if (typeof userId !== "string") return userId;
  const access = await requireCrmAccess(userId);
  if (!access) return mutationError(await crmError());
  const parsed = movePipelineLeadSchema.safeParse(input);
  if (!parsed.success) return mutationError(await crmError("invalidStage"));
  const { leadId, columnId, operationId, fromColumnId, expectedLeadRevision, expectedConfigRevision } = parsed.data;
  if (!await moveCrmPipelineLead(access.accountId, leadId, columnId, userId, operationId, fromColumnId, expectedLeadRevision, expectedConfigRevision)) {
    return mutationError(await crmError("requestFailed"));
  }
  refreshCrm();
  return mutationSaved();
}

export async function changePipelineColumnsAction(input: unknown): Promise<boolean> {
  const userId = await currentUser();
  if (typeof userId !== "string") return false;
  const access = await requireCrmPermission(userId, "crm:manage-pipeline");
  const parsed = crmPipelineColumnMutationSchema.safeParse(input);
  if (!access || !parsed.success) return false;
  const saved = await changeCrmPipelineColumns(access.accountId, userId, parsed.data);
  if (saved) revalidatePath("/crm/pipeline");
  return saved;
}

export async function markContactedAction(input: unknown): Promise<CrmMutationResult> {
  const userId = await currentUser();
  if (typeof userId !== "string") return userId;
  const access = await requireCrmAccess(userId);
  if (!access) return mutationError(await crmError());
  const parsed = contactStateSchema.safeParse(input);
  if (!parsed.success) return mutationError(await crmError("invalidData"));
  const occurredAt = parsed.data.occurredAt ? new Date(parsed.data.occurredAt) : new Date();
  if (occurredAt.getTime() > Date.now()) return mutationError(await crmError("invalidData"));
  const lead = await markCrmContacted(access.accountId, parsed.data.leadId, userId, "app", parsed.data.idempotencyKey, occurredAt);
  if (!lead) return mutationError(await crmError("leadNotFound"));
  refreshCrm();
  return mutationSaved();
}

export async function markResponseAction(input: unknown): Promise<CrmMutationResult> {
  const userId = await currentUser();
  if (typeof userId !== "string") return userId;
  const access = await requireCrmAccess(userId);
  if (!access) return mutationError(await crmError());
  const parsed = responseSchema.safeParse(input);
  if (!parsed.success) return mutationError(await crmError("invalidData"));
  const lead = await markCrmResponse(access.accountId, parsed.data.leadId, userId, "app", parsed.data.idempotencyKey, parsed.data.occurredAt ? new Date(parsed.data.occurredAt) : new Date());
  if (!lead) return mutationError(await crmError("leadNotFound"));
  refreshCrm();
  return mutationSaved();
}

export async function saveQualificationAction(input: unknown): Promise<CrmMutationResult> {
  const userId = await currentUser();
  if (typeof userId !== "string") return userId;
  const access = await requireCrmAccess(userId);
  if (!access) return mutationError(await crmError());
  const parsed = qualificationSchema.safeParse(input);
  if (!parsed.success) return mutationError(await crmError("invalidData"));
  const lead = await saveCrmQualification(access.accountId, parsed.data.leadId, userId, parsed.data.body, parsed.data.idempotencyKey);
  if (!lead) return mutationError(await crmError("leadNotFound"));
  refreshCrm();
  return mutationSaved();
}

export async function getBookingLinkAction(): Promise<{ error: string | null; href?: string | null }> {
  const userId = await currentUser();
  if (typeof userId !== "string") return userId;
  const access = await requireCrmAccess(userId);
  if (!access) return { error: await crmError() };
  return { error: null, href: await getCrmBookingLink(access.accountId) };
}

export async function recordBookingLinkSentAction(input: unknown): Promise<CrmMutationResult> {
  const userId = await currentUser();
  if (typeof userId !== "string") return userId;
  const access = await requireCrmAccess(userId);
  if (!access) return mutationError(await crmError());
  const parsed = bookingLinkSchema.safeParse(input);
  if (!parsed.success) return mutationError(await crmError("invalidData"));
  const recorded = await recordCrmBookingLinkSent(access.accountId, parsed.data.leadId, userId, parsed.data.idempotencyKey);
  if (!recorded) return mutationError(await crmError("leadNotFound"));
  refreshCrm();
  return mutationSaved();
}

export async function getInternalBookingSlotsAction(input: unknown): Promise<{ error: string | null; availability?: CrmBookingAvailabilityView | null }> {
  const userId = await currentUser();
  if (typeof userId !== "string") return userId;
  const access = await requireCrmAccess(userId);
  if (!access) return { error: await crmError() };
  const parsed = internalBookingSlotsSchema.safeParse(input);
  if (!parsed.success) return { error: await crmError("bookingInvalid") };
  return { error: null, availability: await getCrmInternalBookingSlots(access.accountId, parsed.data.leadId) };
}

export async function createInternalBookingAction(input: unknown): Promise<CrmMutationResult<{ bookingId?: string; call?: { scheduledAt: string; timeZone: string; closerName: string }; sideEffects?: NativeBookingSideEffectStatus }>> {
  const userId = await currentUser();
  if (typeof userId !== "string") return userId;
  const access = await requireCrmAccess(userId);
  if (!access) return mutationError(await crmError());
  const parsed = internalBookingSchema.safeParse(input);
  if (!parsed.success) return mutationError(await crmError("bookingInvalid"));
  const result = await createCrmInternalBooking(
    access.accountId,
    parsed.data.leadId,
    parsed.data.closerUserId,
    new Date(parsed.data.startAt),
    userId,
    parsed.data.idempotencyKey,
    {
      firstName: parsed.data.firstName,
      lastName: parsed.data.lastName,
      email: parsed.data.email,
      phone: parsed.data.phone,
      guestTimeZone: parsed.data.guestTimeZone,
      answers: parsed.data.answers,
    },
  );
  if ("error" in result) return mutationError(await crmError(result.error === "slot_unavailable" ? "bookingUnavailable" : result.error === "conflict" ? "bookingConflict" : "bookingInvalid"));
  const sideEffects = await scheduleNativeBookingSideEffects(result.bookingId);
  refreshCrm();
  return mutationSavedWith({
    bookingId: result.bookingId,
    call: { scheduledAt: result.scheduledAt, timeZone: result.timeZone, closerName: result.closerName },
    sideEffects,
  });
}

export async function getInternalBookingStatusAction(input: unknown): Promise<{ error: string | null; status?: NativeBookingSideEffectStatus }> {
  const userId = await currentUser();
  if (typeof userId !== "string") return userId;
  const access = await requireCrmAccess(userId);
  if (!access) return { error: await crmError() };
  const parsed = internalBookingStatusSchema.safeParse(input);
  if (!parsed.success) return { error: await crmError("bookingInvalid") };
  const status = await getNativeBookingSideEffectStatus(access.accountId, parsed.data.bookingId);
  return status ? { error: null, status } : { error: await crmError("bookingInvalid") };
}

export async function retryInternalBookingSideEffectsAction(input: unknown): Promise<{ error: string | null; status?: NativeBookingSideEffectStatus }> {
  const userId = await currentUser();
  if (typeof userId !== "string") return userId;
  const access = await requireCrmAccess(userId);
  if (!access) return { error: await crmError() };
  const parsed = internalBookingStatusSchema.safeParse(input);
  if (!parsed.success) return { error: await crmError("bookingInvalid") };
  const currentStatus = await getNativeBookingSideEffectStatus(access.accountId, parsed.data.bookingId);
  if (!currentStatus) return { error: await crmError("bookingInvalid") };
  const status = await scheduleNativeBookingSideEffects(parsed.data.bookingId);
  refreshCrm();
  return { error: null, status };
}

export async function setOutcomeAction(input: unknown): Promise<CrmMutationResult> {
  const userId = await currentUser();
  if (typeof userId !== "string") return userId;
  const parsed = outcomeSchema.safeParse(input);
  if (!parsed.success) return mutationError(await crmError("invalidOutcome"));
  const access = await requireCrmPermission(userId, "crm:view");
  if (!access) return mutationError(await crmError());
  const lead = await setCrmOutcome(access.accountId, parsed.data.leadId, parsed.data.outcome, userId, "app", parsed.data.idempotencyKey, parsed.data.lostReason, parsed.data.note);
  if (!lead) return mutationError(await crmError("leadNotFound"));
  refreshCrm();
  return mutationSaved();
}

export async function reopenLeadAction(input: unknown): Promise<CrmMutationResult> {
  const userId = await currentUser();
  if (typeof userId !== "string") return userId;
  const access = await requireCrmAccess(userId);
  if (!access) return mutationError(await crmError());
  const parsed = reopenSchema.safeParse(input);
  if (!parsed.success) return mutationError(await crmError("invalidStage"));
  const lead = await reopenCrmLead(access.accountId, parsed.data.leadId, userId, parsed.data.stage, parsed.data.idempotencyKey);
  if (!lead) return mutationError(await crmError("leadNotFound"));
  refreshCrm();
  return mutationSaved();
}

export async function reassignLeadAction(input: unknown): Promise<CrmMutationResult> {
  const userId = await currentUser();
  if (typeof userId !== "string") return userId;
  const access = await requireCrmPermission(userId, "crm:assign");
  if (!access) return mutationError(await crmError());
  const parsed = responsibilitySchema.safeParse(input);
  if (!parsed.success) return mutationError(await crmError("invalidResponsibility"));
  try {
    const lead = await reassignCrmLead(access.accountId, parsed.data.leadId, parsed.data.setterId, userId, parsed.data.idempotencyKey);
    if (!lead) return mutationError(await crmError("leadNotFound"));
    refreshCrm();
    return mutationSaved();
  } catch {
    return mutationError(await crmError("responsibleAccount"));
  }
}

export async function addNoteAction(input: unknown): Promise<CrmMutationResult<{ note?: { id: string; userId: string; body: string; createdAt: string } }>> {
  const userId = await currentUser();
  if (typeof userId !== "string") return userId;
  const access = await requireCrmAccess(userId);
  if (!access) return mutationError(await crmError());
  const parsed = noteSchema.safeParse(input);
  if (!parsed.success) return mutationError(await crmError("invalidNote"));
  const note = await addCrmNote(access.accountId, parsed.data.leadId, userId, parsed.data.body, "app", parsed.data.idempotencyKey);
  if (!note) return mutationError(await crmError("leadNotFound"));
  refreshCrm();
  return mutationSavedWith({ note });
}

export async function createActionAction(input: unknown): Promise<CrmMutationResult<{ actionId?: string }>> {
  const userId = await currentUser();
  if (typeof userId !== "string") return userId;
  const access = await requireCrmAccess(userId);
  if (!access) return mutationError(await crmError());
  const parsed = actionSchema.safeParse(input);
  if (!parsed.success) return mutationError(await crmError("invalidAction"));
  try {
    const action = await createCrmAction(access.accountId, userId, { ...parsed.data, dueAt: new Date(parsed.data.dueAt), source: "app" });
    if (!action) return mutationError(await crmError("leadNotFound"));
    refreshCrm();
    return mutationSavedWith({ actionId: action.id });
  } catch {
    return mutationError(await crmError("cannotCreateAction"));
  }
}

export async function completeActionAction(input: unknown): Promise<CrmMutationResult<{ nextLeadId?: string; nextActionId?: string }>> {
  const userId = await currentUser();
  if (typeof userId !== "string") return userId;
  const access = await requireCrmAccess(userId);
  if (!access) return mutationError(await crmError());
  const parsed = actionCompletionSchema.safeParse(input);
  if (!parsed.success) return mutationError(await crmError("invalidAction"));
  const action = await completeCrmAction(access.accountId, parsed.data.actionId, userId, parsed.data.status, hasCrmPermission(access, "crm:manage-pipeline"), parsed.data.idempotencyKey);
  if (!action) return mutationError(await crmError("actionNotFound"));
  const nextAction = await getNextCrmAction(access.accountId, action.responsibleUserId ?? userId, action.id, parsed.data.nextFilters);
  refreshCrm();
  return mutationSavedWith({ nextLeadId: nextAction?.leadId, nextActionId: nextAction?.id });
}

export async function rescheduleActionAction(input: unknown): Promise<CrmMutationResult<{ nextLeadId?: string; nextActionId?: string }>> {
  const userId = await currentUser();
  if (typeof userId !== "string") return userId;
  const access = await requireCrmAccess(userId);
  if (!access) return mutationError(await crmError());
  const parsed = actionRescheduleSchema.safeParse(input);
  if (!parsed.success) return mutationError(await crmError("invalidAction"));
  const action = await rescheduleCrmAction(access.accountId, parsed.data.actionId, userId, new Date(parsed.data.dueAt), hasCrmPermission(access, "crm:manage-pipeline"), parsed.data.idempotencyKey);
  if (!action) return mutationError(await crmError("actionNotFound"));
  const nextAction = await getNextCrmAction(access.accountId, action.responsibleUserId ?? userId, action.id, parsed.data.nextFilters);
  refreshCrm();
  return mutationSavedWith({ nextLeadId: nextAction?.leadId, nextActionId: nextAction?.id });
}

export async function linkCallAction(input: unknown): Promise<{ error: string | null }> {
  const userId = await currentUser();
  if (typeof userId !== "string") return userId;
  const access = await requireCrmPermission(userId, "crm:assign");
  if (!access) return { error: await crmError() };
  const parsed = z.object({ leadId: z.string().uuid(), salesCallId: z.string().uuid(), confidence: z.string().trim().min(1).max(40) }).safeParse(input);
  if (!parsed.success) return { error: await crmError("invalidAssociation") };
  const result = await linkCrmCall(access.accountId, userId, parsed.data.leadId, parsed.data.salesCallId, parsed.data.confidence);
  if (!result) return { error: await crmError("leadOrCallNotFound") };
  refreshCrm();
  return { error: null };
}

const callMatchRequestSchema = z.object({ callId: z.string().uuid(), force: z.boolean().optional() });

export async function requestCrmCallMatchAction(input: unknown): Promise<{ error: string | null; status?: CrmCallMatchStatus }> {
  const userId = await currentUser();
  if (typeof userId !== "string") return userId;
  const access = await requireCrmAccess(userId);
  if (!access) return { error: await crmError() };
  const parsed = callMatchRequestSchema.safeParse(input);
  if (!parsed.success) return { error: await crmError("callMatchInvalid") };
  const suggestion = await generateCrmCallMatchSuggestion(access.accountId, parsed.data.callId, parsed.data.force === true);
  if (!suggestion) return { error: await crmError("callMatchNotFound") };
  refreshCrm();
  return { error: null, status: suggestion.status };
}

const callMatchBatchSchema = z.object({ limit: z.number().int().min(1).max(25).optional() });

export async function queueHistoricalCrmCallMatchesAction(input: unknown): Promise<{ error: string | null; queued: number }> {
  const userId = await currentUser();
  if (typeof userId !== "string") return { ...userId, queued: 0 };
  const access = await requireCrmPermission(userId, "crm:assign");
  if (!access) return { error: await crmError(), queued: 0 };
  const parsed = callMatchBatchSchema.safeParse(input);
  if (!parsed.success) return { error: await crmError("callMatchInvalid"), queued: 0 };
  try {
    const callIds = await getUnlinkedCrmCallIdsForMatching(access.accountId, parsed.data.limit);
    if (callIds.length === 0) return { error: null, queued: 0 };
    const queued = await enqueueCrmCallMatchSuggestions(access.accountId, callIds);
    if (queued === 0) return { error: await crmError("callMatchQueueUnavailable"), queued: 0 };
    refreshCrm();
    return { error: null, queued };
  } catch {
    return { error: await crmError("callMatchQueueUnavailable"), queued: 0 };
  }
}

const callMatchConfirmSchema = z.object({ callId: z.string().uuid(), suggestionId: z.string().uuid(), leadId: z.string().uuid() });

function callMatchDecisionError(result: CrmCallMatchDecisionResult): CrmErrorKey | null {
  if (result === "not_found") return "callMatchNotFound";
  if (result === "expired") return "callMatchExpired";
  if (result === "conflict") return "callMatchConflict";
  return null;
}

export async function confirmCrmCallMatchAction(input: unknown): Promise<{ error: string | null }> {
  const userId = await currentUser();
  if (typeof userId !== "string") return userId;
  const access = await requireCrmPermission(userId, "crm:assign");
  if (!access) return { error: await crmError() };
  const parsed = callMatchConfirmSchema.safeParse(input);
  if (!parsed.success) return { error: await crmError("callMatchInvalid") };
  const result = await confirmCrmCallMatch(access.accountId, userId, parsed.data.callId, parsed.data.suggestionId, parsed.data.leadId);
  const errorKey = callMatchDecisionError(result);
  if (errorKey) return { error: await crmError(errorKey) };
  refreshCrm();
  return { error: null };
}

const callMatchDecisionSchema = z.object({ suggestionId: z.string().uuid(), decision: z.enum(["rejected", "dismissed"]) });

export async function decideCrmCallMatchAction(input: unknown): Promise<{ error: string | null }> {
  const userId = await currentUser();
  if (typeof userId !== "string") return userId;
  const access = await requireCrmPermission(userId, "crm:assign");
  if (!access) return { error: await crmError() };
  const parsed = callMatchDecisionSchema.safeParse(input);
  if (!parsed.success) return { error: await crmError("callMatchInvalid") };
  const result = await decideCrmCallMatchSuggestion(access.accountId, userId, parsed.data.suggestionId, parsed.data.decision);
  const errorKey = callMatchDecisionError(result);
  if (errorKey) return { error: await crmError(errorKey) };
  refreshCrm();
  return { error: null };
}

const crmCallResultSchema = z.object({
  callId: z.string().uuid(),
  result: z.enum(["showed", "no_show", "awaiting_decision", "not_closed"]),
});

export async function setCrmCallResultAction(input: unknown): Promise<{ error: string | null }> {
  const userId = await currentUser();
  if (typeof userId !== "string") return userId;
  const access = await requireCrmAccess(userId);
  if (!access) return { error: await crmError() };
  const parsed = crmCallResultSchema.safeParse(input);
  if (!parsed.success) return { error: await crmError("invalidData") };
  const result = await updateCrmCallResult(access.accountId, parsed.data.callId, parsed.data.result, userId);
  if (!result) return { error: await crmError("leadOrCallNotFound") };
  refreshCrm();
  revalidatePath("/ventes/appels");
  revalidatePath("/dashboard");
  return { error: null };
}
