import { z } from "zod";

const databaseIdSchema = z
  .string()
  .trim()
  .regex(/^[1-9]\d*$/, "El identificador no es válido");

const listOrdersQuerySchema = z
  .object({
    locationId: databaseIdSchema.optional(),

    productIds: z
      .string()
      .max(1000)
      .regex(/^[1-9]\d*(?:,[1-9]\d*)*$/, "Selecciona productos válidos")
      .transform((value) => [...new Set(value.split(","))])
      .refine((ids) => ids.length <= 50, "Selecciona hasta 50 productos")
      .optional(),

    status: z
      .enum(["OPEN", "CONFIRMED", "DELIVERED", "CLOSED", "CANCELLED"])
      .optional(),

    serviceType: z.enum(["TABLE", "TAKEAWAY", "DELIVERY"]).optional(),

    sourceChannel: z
      .enum(["IN_PERSON", "WHATSAPP", "PHONE", "PUBLIC_MENU"])
      .optional(),

    page: z.coerce
      .number()
      .int("La página debe ser un número entero")
      .min(1, "La página debe ser mayor que cero")
      .default(1),

    pageSize: z.coerce
      .number()
      .int("El tamaño de página debe ser un número entero")
      .min(1, "El tamaño de página debe ser mayor que cero")
      .max(100, "El tamaño de página no puede superar 100")
      .default(20),
  })
  .strict();

type ListOrdersQuery = z.infer<typeof listOrdersQuerySchema>;

export { listOrdersQuerySchema };
export type { ListOrdersQuery };
