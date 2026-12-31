import { z } from "zod";

const id = z.string().regex(/^[1-9]\d{0,18}$/);
export const productionDate = z
  .string()
  .regex(/^20\d{2}-\d{2}-\d{2}$/)
  .refine(
    (s) =>
      !Number.isNaN(Date.parse(s)) &&
      new Date(s).toISOString().slice(0, 10) === s,
    "La fecha no es válida",
  );
const count = z
  .string()
  .trim()
  .regex(
    /^(?:0|[1-9]\d{0,6})$/,
    "Escribe una cantidad entera entre 0 y 9.999.999",
  )
  .transform(Number);
const optionalCount = count.nullable().default(null);
const line = z
  .object({
    productId: id,
    version: z.number().int().min(0).max(100000000).default(0),
    presentationName: z.string().trim().min(1).max(80).nullable().default(null),
    unitsPerPackage: z
      .string()
      .regex(/^[1-9]\d{0,6}$/)
      .transform(Number)
      .refine((n) => n <= 1000000),
    quantity: count,
    openingQuantity: optionalCount,
    closingQuantity: optionalCount,
    notes: z.string().trim().max(1000).default(""),
  })
  .strict()
  .superRefine((v, ctx) => {
    if ((v.unitsPerPackage === 1) !== (v.presentationName === null))
      ctx.addIssue({
        code: "custom",
        path: ["presentationName"],
        message:
          "Usa unidades o indica el nombre del paquete y su contenido (mínimo 2 unidades)",
      });
    for (const key of [
      "quantity",
      "openingQuantity",
      "closingQuantity",
    ] as const) {
      if ((v[key] ?? 0) * v.unitsPerPackage > 1000000000)
        ctx.addIssue({
          code: "custom",
          path: [key],
          message: "El total supera 1.000.000.000 de unidades",
        });
    }
  });
export const saveDailyProductionSchema = z
  .object({
    idempotencyKey: z.uuid(),
    date: productionDate,
    locationId: id,
    lines: z.array(line).min(1).max(100),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (new Set(v.lines.map((l) => l.productId)).size !== v.lines.length)
      ctx.addIssue({
        code: "custom",
        path: ["lines"],
        message:
          "Cada producto debe aparecer una sola vez en el día; escribe su total producido",
      });
  });
export const dailyProductionQuerySchema = z
  .object({
    from: productionDate,
    to: productionDate,
    locationId: id.optional(),
    productId: id.optional(),
    groupBy: z.enum(["day", "week", "month", "year"]).default("day"),
    page: z.coerce.number().int().min(1).max(1000000).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(20),
  })
  .strict()
  .refine((v) => v.from <= v.to, {
    message: "La fecha inicial debe ser anterior o igual a la final",
    path: ["to"],
  });
export type DailyProductionInput = z.infer<typeof saveDailyProductionSchema>;
export type DailyProductionQuery = z.infer<typeof dailyProductionQuerySchema>;
