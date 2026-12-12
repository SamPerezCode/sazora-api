import { z } from "zod";
const id = z.string().regex(/^[1-9]\d*$/);
const nullableText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .optional()
    .transform((v) => (v === "" ? null : (v ?? null)));
const assetCategorySchema = z.enum([
  "OVEN",
  "MACHINERY",
  "FURNITURE",
  "TOOL",
  "OTHER",
]);
const assetStatusSchema = z.enum(["OPERATIONAL", "MAINTENANCE", "RETIRED"]);
const assetFieldsSchema = z
  .object({
    locationId: id,
    code: z.string().trim().min(1).max(80),
    name: z.string().trim().min(1).max(160),
    category: assetCategorySchema,
    status: assetStatusSchema.default("OPERATIONAL"),
    acquisitionDate: z.iso
      .date()
      .nullable()
      .optional()
      .transform((v) => v ?? null),
    acquisitionCost: z
      .string()
      .trim()
      .regex(/^(?:0|[1-9]\d{0,11})(?:\.\d{1,2})?$/)
      .nullable()
      .optional()
      .transform((v) => v ?? null),
    brand: nullableText(100),
    model: nullableText(100),
    serialNumber: nullableText(120),
    notes: nullableText(1000),
    retirementReason: nullableText(500),
  })
  .strict();
const validRetirement = (v: {
  status: string;
  retirementReason: string | null;
}) => v.status !== "RETIRED" || Boolean(v.retirementReason);
const createInventoryAssetSchema = assetFieldsSchema
  .extend({
    idempotencyKey: z
      .string()
      .uuid()
      .transform((v) => v.toLowerCase()),
  })
  .strict()
  .refine(validRetirement, {
    message: "Debes indicar el motivo de la baja",
    path: ["retirementReason"],
  });
const updateInventoryAssetSchema = assetFieldsSchema
  .extend({ version: z.number().int().positive() })
  .strict()
  .refine(validRetirement, {
    message: "Debes indicar el motivo de la baja",
    path: ["retirementReason"],
  });
const inventoryAssetParamsSchema = z
  .object({
    assetId: z
      .string()
      .uuid()
      .transform((v) => v.toLowerCase()),
  })
  .strict();
const inventoryAssetListSchema = z
  .object({
    locationId: id.optional(),
    category: assetCategorySchema.optional(),
    status: assetStatusSchema.optional(),
    search: z.string().trim().min(1).max(120).optional(),
    page: z.coerce.number().int().positive().default(1),
    pageSize: z.coerce.number().int().positive().max(100).default(30),
  })
  .strict();
type AssetFields = z.infer<typeof assetFieldsSchema>;
type InventoryAsset = AssetFields & {
  id: string;
  businessId: string;
  version: number;
  createdAt: string;
  updatedAt: string;
};
export {
  createInventoryAssetSchema,
  updateInventoryAssetSchema,
  inventoryAssetParamsSchema,
  inventoryAssetListSchema,
};
export type { AssetFields, InventoryAsset };
