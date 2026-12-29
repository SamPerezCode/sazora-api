import { createHash } from "node:crypto";
import type { z } from "zod";
import { databasePool } from "../../../database/pool";
import { AppError } from "../../../shared/errors/app-error";
import type { AuthenticatedSession } from "../../auth/auth.types";
import { assertOrderLocationAccess } from "../../orders/services/order-location-access.service";
import { getOrder } from "../../orders/services/get-order.service";
import { confirmOrder } from "../../orders/services/confirm-order.service";
import { createKitchenTicketPrint } from "../../kitchen-tickets/repositories/kitchen-ticket-print.repository";
import { readPrintTriggerSettings } from "../../printing/repositories/print-trigger.repository";
import { findOrderPaymentBatch } from "../repositories/order-payment.repository";
import {
  captureAdvanceReceipt,
  readAdvanceReceipt,
  readAdvancePdf,
} from "../repositories/advance-receipt.repository";
import type { ConfirmationDocument } from "../repositories/advance-receipt.repository";
import type { verifyAndConfirmSchema } from "../schemas/advance-payment.schema";
import { verifyOrderPayment } from "./order-payment.service";

const requireAdvanceAccess = async (
  auth: AuthenticatedSession,
  orderId: string,
) => {
  await assertOrderLocationAccess(auth, orderId);
  const order = await getOrder(auth.businessId, orderId);
  if (order.serviceType === "TABLE")
    throw new AppError(
      "Este flujo es solo para recoger y domicilios",
      409,
      "TABLE_ORDER_NOT_PREPAID",
    );
  return order;
};

const getAdvancePaymentFlow = async (
  auth: AuthenticatedSession,
  orderId: string,
) => {
  const order = await requireAdvanceAccess(auth, orderId);
  const [batch, record] = await Promise.all([
    findOrderPaymentBatch(auth.businessId, orderId),
    readAdvanceReceipt(databasePool, auth.businessId, orderId),
  ]);
  if (!batch || !record)
    throw new AppError(
      "No existe el comprobante anticipado de esta operación",
      404,
      "ADVANCE_RECEIPT_NOT_FOUND",
    );
  const settings = await readPrintTriggerSettings({
    businessId: auth.businessId,
    locationId: order.locationId,
  });
  const confirmed = record.confirmationDocuments !== null;
  const active = batch.status === "VERIFIED" && order.status !== "CANCELLED";
  const receiptSource = {
    type: "ADVANCE_PAYMENT_RECEIPT" as const,
    orderId,
    paymentBatchId: batch.id,
    receiptId: record.id,
  };
  return {
    payment: {
      verified: true,
      currentStatus: batch.status,
      paymentBatchId: batch.id,
      verifiedAt: batch.verifiedAt,
      paidTotal: batch.paidTotal,
      changeTotal: batch.changeTotal,
    },
    confirmation: {
      status: confirmed ? ("CONFIRMED" as const) : ("PENDING" as const),
      canRetry: !confirmed && active && order.status === "OPEN",
      issue: record.confirmationIssue,
    },
    order: {
      id: order.id,
      locationId: order.locationId,
      status: order.status,
      serviceType: order.serviceType,
    },
    receipt: { ...record.snapshot, paperWidth: settings.saleReceiptPaperWidth },
    currentDocumentStatus: batch.status,
    finalSaleId: batch.saleId,
    kitchenDocuments: record.confirmationDocuments ?? [],
    printTriggers: [
      ...(confirmed &&
      active &&
      record.snapshot.kitchenAutoPrintRequested !== false
        ? (record.confirmationDocuments ?? []).map((doc) => ({
            trigger: "KITCHEN_DOCUMENT" as const,
            source: {
              type: "KITCHEN_TICKET_PRINT" as const,
              kitchenTicketId: doc.kitchenTicketId,
              kitchenTicketPrintId: doc.kitchenTicketPrintId,
            },
            paperWidth: settings.kitchenPaperWidth,
          }))
        : []),
      ...(active && record.snapshot.autoPrintRequested !== false
        ? [
            {
              trigger: "ADVANCE_PAYMENT" as const,
              source: receiptSource,
              paperWidth: settings.saleReceiptPaperWidth,
            },
          ]
        : []),
    ],
  };
};

const retryAdvanceConfirmation = async (
  auth: AuthenticatedSession,
  orderId: string,
) => {
  const before = await getAdvancePaymentFlow(auth, orderId);
  if (before.confirmation.status === "CONFIRMED") return before;
  if (!before.confirmation.canRetry)
    throw new AppError(
      "El anticipo o la orden no permiten confirmar",
      409,
      "ADVANCE_CONFIRMATION_NOT_AVAILABLE",
    );
  let issue: { code: string; message: string } | null = null;
  try {
    await confirmOrder(
      auth.businessId,
      auth.membershipId,
      orderId,
      async (db, tickets, workflow) => {
        const documents: ConfirmationDocument[] = [];
        if (["PRINT_ONLY", "PRINT_AND_SCREEN"].includes(workflow))
          for (const ticket of tickets) {
            const result = await createKitchenTicketPrint(
              auth.businessId,
              auth.membershipId,
              ticket.id,
              { reason: null, printerName: null },
              db,
            );
            if (result.kind !== "CREATED")
              throw new AppError(
                "No fue posible persistir la comanda original",
                409,
                "ADVANCE_KITCHEN_DOCUMENT_FAILED",
              );
            documents.push({
              kitchenTicketId: ticket.id,
              kitchenTicketPrintId: result.print.id,
              preparationAreaId: ticket.preparationAreaId,
              ticketVersion: result.print.ticketVersion,
            });
          }
        await db.execute(
          `UPDATE order_advance_receipts SET confirmation_documents=?,confirmation_issue=NULL WHERE business_id=? AND order_id=? AND confirmation_documents IS NULL`,
          [JSON.stringify(documents), auth.businessId, orderId],
        );
      },
    );
  } catch (error) {
    // Payment has already committed. Never tell the caller to charge again or leak inventory internals.
    const code =
      error instanceof AppError ? error.code : "ADVANCE_CONFIRMATION_FAILED";
    const reasons: Record<string, string> = {
      PREPARATION_AREA_INACTIVE: "Hay un área de preparación desactivada.",
      INSUFFICIENT_INVENTORY_STOCK:
        "No hay existencias suficientes para preparar el pedido.",
      UNVALUED_INVENTORY_STOCK: "Hay existencias pendientes de valoración.",
      INVENTORY_ITEM_NOT_AVAILABLE:
        "Un artículo necesario no está disponible para preparación.",
      INVENTORY_LOCATION_NOT_AVAILABLE:
        "La sede no está habilitada para administrar inventario.",
      ORDER_PAYMENT_TOTAL_MISMATCH:
        "El total actual del pedido no coincide con el anticipo registrado.",
      ADVANCE_KITCHEN_DOCUMENT_FAILED:
        "No fue posible guardar el documento de comanda.",
    };
    issue = {
      code,
      message: `${reasons[code] ?? "No fue posible completar la confirmación de preparación."} El pago está verificado. Reintenta solo la confirmación. No vuelvas a cobrar.`,
    };
  }
  if (issue)
    await databasePool.execute(
      `UPDATE order_advance_receipts SET confirmation_issue=? WHERE business_id=? AND order_id=? AND confirmation_documents IS NULL`,
      [JSON.stringify(issue), auth.businessId, orderId],
    );
  const result = await getAdvancePaymentFlow(auth, orderId);
  if (result.confirmation.status === "PENDING")
    result.confirmation.issue = issue;
  return result;
};

const verifyAndConfirmAdvance = async (
  auth: AuthenticatedSession,
  orderId: string,
  input: z.infer<typeof verifyAndConfirmSchema>,
) => {
  await requireAdvanceAccess(auth, orderId);
  const requestHash = createHash("sha256")
    .update(JSON.stringify(input))
    .digest("hex");
  const payment = await verifyOrderPayment(
    auth.businessId,
    auth.membershipId,
    orderId,
    input,
    async (db, batch) => {
      await captureAdvanceReceipt(
        db,
        auth.businessId,
        orderId,
        batch,
        requestHash,
        input.deliveryAddress,
        input.printReceipt,
        input.printKitchen,
      );
    },
  );
  // A replay after refund/closure recovers the original record, never reconfirms.
  const flow = await getAdvancePaymentFlow(auth, orderId);
  const result = flow.confirmation.canRetry
    ? await retryAdvanceConfirmation(auth, orderId)
    : flow;
  return { created: payment.created, ...result };
};

const getAdvanceReceiptDocument = async (
  auth: AuthenticatedSession,
  orderId: string,
  receiptId: string,
  paperWidth?: 58 | 80,
) => {
  const flow = await getAdvancePaymentFlow(auth, orderId);
  if (flow.receipt.id !== receiptId)
    throw new AppError(
      "El comprobante no pertenece a la orden",
      404,
      "ADVANCE_RECEIPT_NOT_FOUND",
    );
  const width = paperWidth ?? flow.receipt.paperWidth;
  const stored = await readAdvancePdf(auth.businessId, receiptId, width);
  return {
    receipt: { ...flow.receipt, paperWidth: width },
    currentDocumentStatus: flow.currentDocumentStatus,
    finalSaleId: flow.finalSaleId,
    ...stored,
  };
};
export {
  verifyAndConfirmAdvance,
  retryAdvanceConfirmation,
  getAdvancePaymentFlow,
  getAdvanceReceiptDocument,
};
