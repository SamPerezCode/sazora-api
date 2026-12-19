import { z } from "zod";

import { orderPrebillSnapshotSchema } from "../../orders/schemas/order-prebill.schema";

const receiptPaperWidthSchema = z.union([z.literal(58), z.literal(80)]);

const createSaleReceiptSchema = z
  .object({
    paperWidth: receiptPaperWidthSchema.default(80),
  })
  .strict();

const saleReceiptQuerySchema = z
  .object({
    paperWidth: z
      .enum(["58", "80"])
      .default("80")
      .transform((value) => (value === "58" ? 58 : 80)),

    download: z.enum(["0", "1"]).default("0"),
  })
  .strict();

const saleReceiptSnapshotSchema = orderPrebillSnapshotSchema.extend({
  type: z.literal("SALE_RECEIPT"),
  templateVersion: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]),
  order: orderPrebillSnapshotSchema.shape.order.extend({
    statusAtIssue: z.literal("CLOSED"),
  }),

  sale: z.object({
    id: z.string().regex(/^[1-9]\d*$/),
    soldAt: z.string().datetime(),
    soldBy: z.string(),
  }),

  totals: orderPrebillSnapshotSchema.shape.totals.extend({
    discountTotal: z.string(),
    tipTotal: z.string(),
    paidTotal: z.string(),
    changeTotal: z.string(),
  }),

  payments: z.array(
    z.object({
      paymentMethodName: z.string(),
      paymentType: z.string(),
      amount: z.string(),
      tenderedAmount: z.string(),
      changeAmount: z.string(),
      reference: z.string().nullable(),
    }),
  ),
});

type SaleReceiptSnapshot = z.infer<typeof saleReceiptSnapshotSchema>;

export {
  createSaleReceiptSchema,
  saleReceiptQuerySchema,
  saleReceiptSnapshotSchema,
};

export type { SaleReceiptSnapshot };
