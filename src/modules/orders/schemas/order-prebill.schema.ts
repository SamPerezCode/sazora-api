import { z } from "zod";

const databaseIdSchema = z.string().regex(/^[1-9]\d*$/);

const documentIdSchema = z
  .string()
  .uuid()
  .transform((value) => value.toLowerCase());

const paperWidthSchema = z.union([z.literal(58), z.literal(80)]);

const createOrderPrebillSchema = z
  .object({
    idempotencyKey: documentIdSchema,
    paperWidth: paperWidthSchema.default(80),
  })
  .strict();

const orderPrebillParamsSchema = z
  .object({
    orderId: databaseIdSchema,
    prebillId: documentIdSchema,
  })
  .strict();

const orderPrebillPdfQuerySchema = z
  .object({
    download: z.enum(["0", "1"]).default("0"),
  })
  .strict();

const orderPrebillSnapshotSchema = z.object({
  schemaVersion: z.literal(1),
  templateVersion: z.union([
    z.literal(1),
    z.literal(2),
    z.literal(3),
    z.literal(4),
  ]),
  type: z.literal("PREBILL"),
  id: documentIdSchema,
  issuedAt: z.string().datetime(),
  paperWidth: paperWidthSchema,

  business: z.object({
    id: databaseIdSchema,
    name: z.string(),
    taxId: z.string().nullable(),
    currencyCode: z.string(),
    timezone: z.string(),
  }),

  location: z.object({
    id: databaseIdSchema,
    code: z.string(),
    name: z.string(),
    address: z.string().nullable(),
    phone: z.string().nullable(),
  }),

  order: z.object({
    id: databaseIdSchema,
    statusAtIssue: z.enum(["OPEN", "CONFIRMED", "DELIVERED"]),
    serviceType: z.enum(["TABLE", "TAKEAWAY", "DELIVERY"]),
    tableName: z.string().nullable(),
    customerName: z.string().nullable(),
    customerPhone: z.string().nullable().optional(),
    customerEmail: z.string().nullable().optional(),
    customerAddress: z.string().nullable().optional(),
    deliveryAddress: z.string().nullable().optional(),
  }),

  logoPngBase64: z.string().nullable(),

  items: z.array(
    z.object({
      orderItemId: databaseIdSchema,
      productName: z.string(),
      quantity: z.number().int().positive(),
      unitPrice: z.string(),
      taxName: z.string().nullable(),
      taxRate: z.string(),
      priceIncludesTax: z.boolean(),
      lineNetTotal: z.string(),
      lineTaxTotal: z.string(),
      lineTotal: z.string(),
    }),
  ),

  totals: z.object({
    netSubtotal: z.string(),
    taxTotal: z.string(),
    total: z.string(),
  }),
});

type CreateOrderPrebillInput = z.infer<typeof createOrderPrebillSchema>;
type OrderPrebillSnapshot = z.infer<typeof orderPrebillSnapshotSchema>;

export {
  createOrderPrebillSchema,
  orderPrebillParamsSchema,
  orderPrebillPdfQuerySchema,
  orderPrebillSnapshotSchema,
};

export type { CreateOrderPrebillInput, OrderPrebillSnapshot };
