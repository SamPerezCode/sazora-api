import { createHash, randomUUID } from "node:crypto";
import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import { databasePool } from "../../../database/pool";
import { AppError } from "../../../shared/errors/app-error";
import { captureOrderDocumentSnapshot } from "../../orders/repositories/order-prebill.repository";
import { buildOrderPrebillPdf } from "../../orders/services/order-prebill-pdf.service";
import { advanceReceiptSnapshotSchema } from "../schemas/advance-payment.schema";
import type { AdvanceReceiptSnapshot } from "../schemas/advance-payment.schema";
import type { OrderPaymentBatch } from "../order-payment.types";

interface ConfirmationDocument {
  kitchenTicketId: string;
  kitchenTicketPrintId: string;
  preparationAreaId: string;
  ticketVersion: number;
}
interface ReceiptRow extends RowDataPacket {
  id: string;
  requestHash: string;
  snapshot: AdvanceReceiptSnapshot;
  confirmationDocuments: ConfirmationDocument[] | null;
  confirmationIssue: { code: string; message: string } | null;
}
const parseJson = <T>(value: T | string): T =>
  typeof value === "string" ? (JSON.parse(value) as T) : value;
const readAdvanceReceipt = async (
  db: Pick<PoolConnection, "execute">,
  businessId: string,
  orderId: string,
): Promise<ReceiptRow | null> => {
  const [rows] = await db.execute<ReceiptRow[]>(
    `SELECT id,request_hash AS requestHash,content_snapshot AS snapshot,
    confirmation_documents AS confirmationDocuments,confirmation_issue AS confirmationIssue FROM order_advance_receipts WHERE business_id=? AND order_id=?`,
    [businessId, orderId],
  );
  const row = rows[0];
  return row
    ? {
        ...row,
        snapshot: advanceReceiptSnapshotSchema.parse(parseJson(row.snapshot)),
        confirmationDocuments:
          row.confirmationDocuments === null
            ? null
            : parseJson(row.confirmationDocuments),
        confirmationIssue:
          row.confirmationIssue === null
            ? null
            : parseJson(row.confirmationIssue),
      }
    : null;
};

// Called while the payment repository holds the order lock. Receipt and payment commit together.
const captureAdvanceReceipt = async (
  db: PoolConnection,
  businessId: string,
  orderId: string,
  batch: OrderPaymentBatch,
  requestHash: string,
  deliveryAddress?: string,
  printReceipt = true,
  printKitchen = true,
) => {
  const existing = await readAdvanceReceipt(db, businessId, orderId);
  if (existing) {
    if (existing.requestHash !== requestHash)
      throw new AppError(
        "La clave pertenece a otro contenido de pago",
        409,
        "ADVANCE_PAYMENT_KEY_CONFLICT",
      );
    return existing;
  }
  if (batch.status !== "VERIFIED")
    throw new AppError(
      "El anticipo ya no está disponible",
      409,
      "ADVANCE_PAYMENT_NOT_VERIFIED",
    );
  const id = randomUUID();
  const base = await captureOrderDocumentSnapshot(
    db,
    businessId,
    orderId,
    id,
    80,
  );
  const [customers] = await db.execute<
    (RowDataPacket & { phone: string | null; address: string | null })[]
  >(
    `SELECT o.customer_phone AS phone,(SELECT r.delivery_address FROM public_order_requests r
      WHERE r.business_id=o.business_id AND r.order_id=o.id ORDER BY r.id DESC LIMIT 1) AS address
     FROM orders o WHERE o.business_id=? AND o.id=?`,
    [businessId, orderId],
  );
  const address =
    deliveryAddress ??
    base.order.deliveryAddress ??
    customers[0]?.address ??
    null;
  if (base.order.serviceType === "DELIVERY" && !address)
    throw new AppError(
      "Indica la dirección del domicilio antes de verificar el pago",
      400,
      "ADVANCE_DELIVERY_ADDRESS_REQUIRED",
    );
  const snapshot = advanceReceiptSnapshotSchema.parse({
    ...base,
    type: "ADVANCE_PAYMENT_RECEIPT",
    autoPrintRequested: printReceipt,
    kitchenAutoPrintRequested: printKitchen,
    templateVersion: 3,
    stateAtIssue: "VERIFIED",
    issuedAt: batch.verifiedAt.toISOString(),
    verifiedAt: batch.verifiedAt.toISOString(),
    paymentBatchId: batch.id,
    order: {
      ...base.order,
      customerPhone: base.order.customerPhone ?? customers[0]?.phone ?? null,
      deliveryAddress: base.order.serviceType === "DELIVERY" ? address : null,
    },
    totals: {
      ...base.totals,
      discountTotal: "0.00",
      tipTotal: "0.00",
      paidTotal: batch.paidTotal,
      changeTotal: batch.changeTotal,
    },
    payments: batch.payments.map((p) => ({
      paymentMethodName: p.paymentMethodName,
      paymentType: p.paymentType,
      amount: p.amount,
      tenderedAmount: p.tenderedAmount,
      changeAmount: p.changeAmount,
      reference: p.reference,
    })),
  });
  await db.execute(
    `INSERT INTO order_advance_receipts(id,business_id,location_id,order_id,payment_batch_id,request_hash,content_snapshot)
    VALUES(?,?,?,?,?,?,?)`,
    [
      id,
      businessId,
      base.location.id,
      orderId,
      batch.id,
      requestHash,
      JSON.stringify(snapshot),
    ],
  );
  // Both widths are persisted from the SAME commercial snapshot at verification time.
  for (const width of [58, 80] as const) {
    const pdf = await buildOrderPrebillPdf({ ...snapshot, paperWidth: width });
    await db.execute(
      `INSERT INTO order_advance_receipt_pdfs(business_id,receipt_id,paper_width,pdf_content,sha256) VALUES(?,?,?,?,?)`,
      [
        businessId,
        id,
        width,
        pdf,
        createHash("sha256").update(pdf).digest("hex"),
      ],
    );
  }
  return { id, requestHash, snapshot, confirmationDocuments: null };
};
const readAdvancePdf = async (
  businessId: string,
  receiptId: string,
  paperWidth: 58 | 80,
) => {
  const [rows] = await databasePool.execute<
    (RowDataPacket & { pdf: Buffer; sha256: string })[]
  >(
    `SELECT pdf_content AS pdf,sha256 FROM order_advance_receipt_pdfs WHERE business_id=? AND receipt_id=? AND paper_width=?`,
    [businessId, receiptId, paperWidth],
  );
  if (!rows[0])
    throw new AppError(
      "El PDF anticipado no existe",
      404,
      "ADVANCE_RECEIPT_NOT_FOUND",
    );
  return rows[0];
};
export { readAdvanceReceipt, captureAdvanceReceipt, readAdvancePdf };
export type { ConfirmationDocument };
