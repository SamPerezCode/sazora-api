import { z } from "zod";
import { recordOrderPaymentSchema } from "./order-payment.schema";
import { saleReceiptSnapshotSchema } from "../../sales/schemas/sale-receipt.schema";

const verifyAndConfirmSchema = recordOrderPaymentSchema
  .extend({
    deliveryAddress: z.string().trim().min(1).max(300).optional(),
    printReceipt: z.boolean().optional(),
    printKitchen: z.boolean().optional(),
  })
  .strict();
const advanceReceiptParamsSchema = z
  .object({
    orderId: z.string().regex(/^[1-9]\d*$/),
    receiptId: z
      .string()
      .uuid()
      .transform((v) => v.toLowerCase()),
  })
  .strict();
const advanceReceiptQuerySchema = z
  .object({
    paperWidth: z
      .enum(["58", "80"])
      .optional()
      .transform((v) => (v ? (v === "58" ? 58 : 80) : undefined)),
    download: z.enum(["0", "1"]).default("0"),
  })
  .strict();
const advanceReceiptSnapshotSchema = saleReceiptSnapshotSchema
  .omit({ sale: true })
  .extend({
    type: z.literal("ADVANCE_PAYMENT_RECEIPT"),
    autoPrintRequested: z.boolean().optional(),
    kitchenAutoPrintRequested: z.boolean().optional(),
    templateVersion: z.union([z.literal(1), z.literal(2), z.literal(3)]),
    stateAtIssue: z.literal("VERIFIED"),
    paymentBatchId: z.string().regex(/^[1-9]\d*$/),
    verifiedAt: z.string().datetime(),
    order: saleReceiptSnapshotSchema.shape.order.extend({
      statusAtIssue: z.enum(["OPEN", "CONFIRMED", "DELIVERED", "CLOSED"]),
      customerPhone: z.string().nullable(),
      deliveryAddress: z.string().nullable(),
    }),
  });
type AdvanceReceiptSnapshot = z.infer<typeof advanceReceiptSnapshotSchema>;
export {
  verifyAndConfirmSchema,
  advanceReceiptParamsSchema,
  advanceReceiptQuerySchema,
  advanceReceiptSnapshotSchema,
};
export type { AdvanceReceiptSnapshot };
