import { z } from "zod";

const wasteReasonSchema = z.enum([
  "EXPIRED",
  "QUALITY_LOSS",
  "DAMAGED",
  "UNUSABLE_SURPLUS",
  "OTHER",
]);
const wasteReasonLabels: Record<string, string> = {
  EXPIRED: "Vencimiento",
  QUALITY_LOSS: "Pérdida de calidad",
  DAMAGED: "Daño",
  UNUSABLE_SURPLUS: "Sobrante no aprovechable",
  OTHER: "Otro",
  UNSPECIFIED: "Sin clasificación registrada",
};
export { wasteReasonSchema, wasteReasonLabels };
