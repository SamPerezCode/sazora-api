import { z } from "zod";
import {
  decimalToScaledBigInt,
  scaledBigIntToDecimal,
} from "../../../shared/math/fixed-decimal";

const decimal = (integers: number, scale: number) =>
  z
    .string()
    .trim()
    .regex(
      new RegExp(`^(?:0|[1-9]\\d{0,${integers - 1}})(?:\\.\\d{1,${scale}})?$`),
      "Usa punto decimal, sin separadores de miles",
    )
    .transform((value) =>
      scaledBigIntToDecimal(decimalToScaledBigInt(value, scale), scale),
    );

const inventoryCostCorrectionSchema = z
  .object({
    idempotencyKey: z.uuid().transform((value) => value.toLowerCase()),
    unitCost: decimal(18, 6).refine(
      (value) => decimalToScaledBigInt(value, 6) > 0n,
      "El costo debe ser mayor que cero",
    ),
    expectedQuantity: decimal(15, 3).refine(
      (value) => decimalToScaledBigInt(value, 3) > 0n,
      "La existencia debe ser positiva",
    ),
    expectedUnitCost: decimal(18, 6),
    expectedInventoryValue: decimal(18, 6),
    reason: z
      .string()
      .trim()
      .min(3, "Indica el motivo de la corrección")
      .max(500),
  })
  .strict();

type InventoryCostCorrectionInput = z.infer<
  typeof inventoryCostCorrectionSchema
>;
export { inventoryCostCorrectionSchema };
export type { InventoryCostCorrectionInput };
