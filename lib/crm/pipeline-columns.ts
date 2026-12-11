import { z } from "zod";

import { CRM_LEAD_STAGES, type CrmLeadStage } from "./types";

export const CRM_PIPELINE_COLORS = ["neutral", "green", "amber", "red"] as const;
export type CrmPipelineColor = (typeof CRM_PIPELINE_COLORS)[number];
export const CRM_PIPELINE_COLUMN_LIMIT = 25;

export const crmPipelineColumnIdSchema = z.union([z.enum(CRM_LEAD_STAGES), z.string().uuid()]);
const columnFields = {
  name: z.string().trim().min(1).max(60),
  color: z.enum(CRM_PIPELINE_COLORS),
};

export const crmPipelineConfigSchema = z.object({
  columns: z.array(z.object({
    id: crmPipelineColumnIdSchema,
    name: columnFields.name.nullable(),
    color: columnFields.color,
  })).min(1).max(CRM_PIPELINE_COLUMN_LIMIT),
  redirects: z.record(z.enum(CRM_LEAD_STAGES), crmPipelineColumnIdSchema),
  outcomes: z.object({ sold: crmPipelineColumnIdSchema.nullable(), lost: crmPipelineColumnIdSchema.nullable() }).optional().default({ sold: null, lost: null }),
}).superRefine((config, context) => {
  const columnIds = new Set(config.columns.map(({ id }) => id));
  for (const outcome of [config.outcomes.sold, config.outcomes.lost]) {
    if (outcome && !columnIds.has(outcome)) context.addIssue({ code: "custom", message: "Outcome column must exist", path: ["outcomes"] });
  }
  if (config.outcomes.sold && config.outcomes.sold === config.outcomes.lost) {
    context.addIssue({ code: "custom", message: "Outcome columns must be distinct", path: ["outcomes"] });
  }
});

export type CrmPipelineConfig = z.infer<typeof crmPipelineConfigSchema>;
export type CrmPipelineColumn = CrmPipelineConfig["columns"][number];

export const DEFAULT_CRM_PIPELINE: CrmPipelineConfig = {
  columns: CRM_LEAD_STAGES.map((id) => ({ id, name: null, color: "neutral" })),
  redirects: {},
  outcomes: { sold: null, lost: null },
};

export const crmPipelineColumnMutationSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("add"), id: z.string().uuid(), ...columnFields }),
  z.object({ type: z.literal("edit"), id: crmPipelineColumnIdSchema, name: columnFields.name.nullable(), color: columnFields.color }),
  z.object({ type: z.literal("reorder"), id: crmPipelineColumnIdSchema, direction: z.union([z.literal(-1), z.literal(1)]) }),
  z.object({ type: z.literal("remove"), id: crmPipelineColumnIdSchema, destination: crmPipelineColumnIdSchema }),
  z.object({
    type: z.literal("outcomes"),
    sold: crmPipelineColumnIdSchema.nullable(),
    lost: crmPipelineColumnIdSchema.nullable(),
    soldRedirect: crmPipelineColumnIdSchema,
    lostRedirect: crmPipelineColumnIdSchema,
  }),
]);

export function crmPipelineSystemStage(id: string): CrmLeadStage | undefined {
  return CRM_LEAD_STAGES.find((stage) => stage === id);
}

export function crmPipelineDefaultColumn(config: CrmPipelineConfig, stage: CrmLeadStage): string {
  return config.redirects[stage] ?? stage;
}
