export { defaultPipelineStages as pipelineStages } from "../src/modules/pipeline/default-stages.js";

export const defaultScoringConfig = {
  key: "default",
  requirementWeight: 20,
  authorityWeight: 20,
  budgetWeight: 20,
  timelineWeight: 20,
  businessFitWeight: 20,
  warmThreshold: 60,
  hotThreshold: 80
} as const;
