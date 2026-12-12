import { z } from "zod";
const additionalCostSchema = z
  .object({
    concept: z.string().trim().min(1).max(120),
    amount: z
      .string()
      .trim()
      .regex(/^(?:0|[1-9]\d{0,11})(?:\.\d{1,2})?$/)
      .refine((v) => Number(v) > 0, "El costo debe ser mayor que cero"),
    costType: z.enum(["ACTUAL", "ESTIMATED"]).default("ACTUAL"),
    notes: z
      .string()
      .trim()
      .max(500)
      .nullable()
      .optional()
      .transform((v) => (v === "" ? null : (v ?? null))),
  })
  .strict();
const additionalCostsSchema = z.array(additionalCostSchema).max(50);
type AdditionalProductionCost = z.infer<typeof additionalCostSchema>;
interface ProductionCostSummary {
  materialCost: string;
  additionalCost: string;
  estimatedAdditionalCost: string;
  totalCost: string;
  hasEstimatedCosts: boolean;
}
export { additionalCostsSchema };
export type { AdditionalProductionCost, ProductionCostSummary };
