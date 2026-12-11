import { NextResponse, type NextRequest } from "next/server";

import { getClientIp, isRateLimited } from "@/lib/rate-limit";
import { readCrmExtensionBody } from "@/lib/crm/extension-http";
import { getBusinessSalesOffers } from "@/lib/business/queries";
import { getCrmExtensionAccess } from "@/lib/crm/extension-session";
import { getCrmLeadPipelinePlacement, getCrmPipelineStagePages, getCrmSetterForActor, resolveCrmProfile } from "@/lib/crm/queries";
import { crmPipelineSystemStage } from "@/lib/crm/pipeline-columns";
import { captureProfileSchema } from "@/lib/crm/schemas";
import { normalizeCapturedProfile } from "@/lib/crm/normalization";
import { CRM_LEAD_SOURCES, CRM_LEAD_STAGES } from "@/lib/crm/types";
import { getCrmMessageAbTestAssignmentByLead, getCrmMessageAbTestChannelStatus } from "@/lib/crm/message-ab-tests";

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  const access = await getCrmExtensionAccess(request);
  if (!access) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (isRateLimited(`crm-extension-resolve:${access.userId}:${getClientIp(request)}`, 60, 60_000)) return NextResponse.json({ error: "rate_limited" }, { status: 429 });
  const bodyResult = await readCrmExtensionBody(request);
  if (!bodyResult.ok) return NextResponse.json({ error: bodyResult.reason === "too_large" ? "payload_too_large" : "invalid_request" }, { status: bodyResult.reason === "too_large" ? 413 : 400 });
  const body = bodyResult.body;
  const parsed = captureProfileSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: "invalid_profile" }, { status: 400 });
  const profile = normalizeCapturedProfile(parsed.data);
  if (!profile) return NextResponse.json({ error: "invalid_profile" }, { status: 400 });
  const originalResolution = await resolveCrmProfile(access.accountId, profile);
  const board = await getCrmPipelineStagePages(access.accountId);
  const pipelineColumns = board.columns.map((column) => ({
    id: column.id,
    name: column.name,
    stage: crmPipelineSystemStage(column.id) ?? null,
    role: board.outcomes.sold === column.id ? "sold" : board.outcomes.lost === column.id ? "lost" : null,
  }));
  const messageTestStatus = profile.platform === "instagram" || profile.platform === "linkedin"
    ? await getCrmMessageAbTestChannelStatus(access.accountId, profile.platform)
    : null;
  const knownPlacement = originalResolution.kind === "known"
    ? await getCrmLeadPipelinePlacement(access.accountId, originalResolution.lead.id)
    : null;
  const resolution = originalResolution.kind === "known"
    ? {
        ...originalResolution,
        lead: {
          ...originalResolution.lead,
          pipelineColumnId: knownPlacement?.columnId ?? originalResolution.lead.stage,
          pipelinePlacementRevision: knownPlacement?.leadRevision ?? originalResolution.lead.pipelinePlacementRevision,
          pipelineConfigRevision: board.pipelineConfigRevision,
          messageTestAssignment: await getCrmMessageAbTestAssignmentByLead(access.accountId, originalResolution.lead.id),
        },
      }
    : originalResolution;
  const crmUrl = new URL(request.url).origin;
  if (resolution.kind !== "unknown") return NextResponse.json({ data: { state: resolution.kind, accountId: access.accountId, crmUrl, pipelineColumns, pipelineConfigRevision: board.pipelineConfigRevision, messageTestStatus, ...resolution }, resolution, messageTestStatus, accountId: access.accountId });
  const [offers, responsible] = await Promise.all([
    getBusinessSalesOffers(access.accountId),
    getCrmSetterForActor(access.accountId, access.userId),
  ]);
  const qualification = {
    offers,
    defaultOfferId: offers.length === 1 ? offers[0].id : null,
    sources: CRM_LEAD_SOURCES,
    stages: CRM_LEAD_STAGES,
    columns: pipelineColumns,
    pipelineConfigRevision: board.pipelineConfigRevision,
    responsible,
  };
  return NextResponse.json({ data: { state: resolution.kind, accountId: access.accountId, crmUrl, pipelineColumns, pipelineConfigRevision: board.pipelineConfigRevision, messageTestStatus, ...resolution, qualification }, resolution, messageTestStatus, qualification, accountId: access.accountId });
}
