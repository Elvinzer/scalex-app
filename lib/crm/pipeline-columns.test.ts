import { describe, expect, it } from "vitest";

import { DEFAULT_CRM_PIPELINE, crmPipelineConfigSchema, crmPipelineColumnMutationSchema } from "./pipeline-columns";

describe("CRM pipeline terminal outcome configuration", () => {
  it("defaults older saved pipeline configurations to no outcome columns", () => {
    const config = crmPipelineConfigSchema.parse({
      columns: DEFAULT_CRM_PIPELINE.columns,
      redirects: {},
    });

    expect(config.outcomes).toEqual({ sold: null, lost: null });
  });

  it("rejects one column assigned to both outcomes", () => {
    const columnId = DEFAULT_CRM_PIPELINE.columns[0].id;

    expect(crmPipelineConfigSchema.safeParse({
      ...DEFAULT_CRM_PIPELINE,
      outcomes: { sold: columnId, lost: columnId },
    }).success).toBe(false);
  });

  it("accepts outcome assignments with operational redirects", () => {
    const [sold, lost, operational] = DEFAULT_CRM_PIPELINE.columns;
    const result = crmPipelineColumnMutationSchema.safeParse({
      type: "outcomes",
      sold: sold.id,
      lost: lost.id,
      soldRedirect: operational.id,
      lostRedirect: operational.id,
    });

    expect(result.success).toBe(true);
  });
});
