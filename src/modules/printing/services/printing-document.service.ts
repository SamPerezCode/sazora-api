import { createHash, randomUUID } from "node:crypto";

import { AppError } from "../../../shared/errors/app-error";
import { findKitchenTicketPrint } from "../../kitchen-tickets/repositories/kitchen-ticket-print.repository";
import { buildKitchenTicketPrintPdf } from "../../kitchen-tickets/services/kitchen-ticket-print-pdf.service";
import { orderPrebillSnapshotSchema } from "../../orders/schemas/order-prebill.schema";
import { advanceReceiptSnapshotSchema } from "../../order-payments/schemas/advance-payment.schema";
import { saleReceiptSnapshotSchema } from "../../sales/schemas/sale-receipt.schema";
import type { PrintArtifact, PrintDocumentSource } from "../printing.types";
import { readStoredPrintPdf } from "../repositories/printing-document.repository";
import type { SourceContext } from "../repositories/printing-document.repository";
import { printingRepository } from "../repositories/printing.repository";

const printSourceKey = (
  source: PrintDocumentSource,
  width: 58 | 80,
): string => {
  if (source.type === "ADVANCE_PAYMENT_RECEIPT")
    return `ADVANCE_PAYMENT_RECEIPT:${source.receiptId}:${width}`;
  if (source.type === "PREBILL") return `PREBILL:${source.prebillId}:${width}`;
  if (source.type === "SALE_RECEIPT")
    return `SALE_RECEIPT:${source.receiptId}:${width}`;
  return `KITCHEN_TICKET_PRINT:${source.kitchenTicketPrintId}:${width}`;
};

const preparePrintArtifact = async (
  context: SourceContext,
  source: PrintDocumentSource,
  paperWidth: 58 | 80,
): Promise<PrintArtifact> => {
  const sourceKey = printSourceKey(source, paperWidth);
  const existing = await printingRepository.artifactBySource(
    context,
    sourceKey,
  );
  if (existing) return existing;
  let pdf: Buffer;
  let sourceSchemaVersion: number | null;
  let sourceTemplateVersion: number | null;
  if (source.type === "KITCHEN_TICKET_PRINT") {
    const print = await findKitchenTicketPrint(
      context.businessId,
      source.kitchenTicketId,
      source.kitchenTicketPrintId,
    );
    if (
      print?.contentSnapshot.preparationAreaId !== context.preparationAreaId ||
      print.contentSnapshot.orderId !== context.orderId
    ) {
      throw new AppError(
        "La copia de comanda no corresponde a su orden o área",
        409,
        "PRINT_SOURCE_RELATION_INVALID",
      );
    }
    pdf = await buildKitchenTicketPrintPdf(print, paperWidth);
    sourceSchemaVersion = null;
    sourceTemplateVersion = print.contentSnapshot.templateVersion ?? null;
  } else {
    const stored = await readStoredPrintPdf(
      context.businessId,
      source,
      paperWidth,
    );
    const snapshot =
      source.type === "PREBILL"
        ? orderPrebillSnapshotSchema.parse(stored.snapshot)
        : source.type === "ADVANCE_PAYMENT_RECEIPT"
          ? advanceReceiptSnapshotSchema.parse(stored.snapshot)
          : saleReceiptSnapshotSchema.parse(stored.snapshot);
    if (snapshot.paperWidth !== paperWidth)
      throw new AppError(
        "El ancho solicitado no coincide con el PDF emitido",
        409,
        "PRINT_PROFILE_MISMATCH",
      );
    if (
      snapshot.business.id !== context.businessId ||
      snapshot.location.id !== context.locationId ||
      snapshot.order.id !== context.orderId ||
      snapshot.id !==
        (source.type === "PREBILL" ? source.prebillId : source.receiptId) ||
      (source.type === "ADVANCE_PAYMENT_RECEIPT" &&
        (!("paymentBatchId" in snapshot) ||
          snapshot.paymentBatchId !== source.paymentBatchId)) ||
      (source.type === "SALE_RECEIPT" &&
        (!("sale" in snapshot) || snapshot.sale.id !== source.saleId))
    ) {
      throw new AppError(
        "El documento no corresponde a la sede u orden",
        409,
        "PRINT_SOURCE_RELATION_INVALID",
      );
    }
    pdf = stored.pdf;
    sourceSchemaVersion = snapshot.schemaVersion;
    sourceTemplateVersion = snapshot.templateVersion;
  }
  if (
    pdf.length === 0 ||
    pdf.length > 10 * 1024 * 1024 ||
    pdf.subarray(0, 5).toString() !== "%PDF-"
  ) {
    throw new AppError(
      "El PDF no es válido o supera 10 MB",
      409,
      "PRINT_DOCUMENT_INVALID",
    );
  }
  return {
    id: randomUUID(),
    businessId: context.businessId,
    locationId: context.locationId,
    sourceKey,
    source,
    paperWidth,
    pdf,
    byteLength: pdf.length,
    sha256: createHash("sha256").update(pdf).digest("hex"),
    sourceSchemaVersion,
    sourceTemplateVersion,
  };
};

export { preparePrintArtifact, printSourceKey };
