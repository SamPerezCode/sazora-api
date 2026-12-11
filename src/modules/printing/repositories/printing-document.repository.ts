import type { RowDataPacket } from "mysql2/promise";

import { databasePool } from "../../../database/pool";
import { AppError } from "../../../shared/errors/app-error";
import type { PrintDocumentSource, PrintScope } from "../printing.types";

interface SourceContext extends PrintScope {
  preparationAreaId: string | null;
  orderId: string;
}

const findPrintSourceContext = async (
  businessId: string,
  source: PrintDocumentSource,
): Promise<SourceContext> => {
  let sql: string;
  let values: string[];
  if (source.type === "PREBILL") {
    sql = `SELECT CAST(o.business_id AS CHAR) AS businessId, CAST(o.location_id AS CHAR) AS locationId,
      CAST(o.id AS CHAR) AS orderId, NULL AS preparationAreaId FROM order_prebills d
      JOIN orders o ON o.business_id=d.business_id AND o.id=d.order_id
      WHERE d.business_id=? AND d.id=? AND d.order_id=?`;
    values = [businessId, source.prebillId, source.orderId];
  } else if (source.type === "ADVANCE_PAYMENT_RECEIPT") {
    sql = `SELECT CAST(d.business_id AS CHAR) AS businessId,CAST(d.location_id AS CHAR) AS locationId,
      CAST(d.order_id AS CHAR) AS orderId,NULL AS preparationAreaId FROM order_advance_receipts d
      JOIN order_payment_batches b ON b.business_id=d.business_id AND b.id=d.payment_batch_id AND b.order_id=d.order_id
      WHERE d.business_id=? AND d.id=? AND d.order_id=? AND d.payment_batch_id=?`;
    values = [
      businessId,
      source.receiptId,
      source.orderId,
      source.paymentBatchId,
    ];
  } else if (source.type === "SALE_RECEIPT") {
    sql = `SELECT CAST(s.business_id AS CHAR) AS businessId, CAST(s.location_id AS CHAR) AS locationId,
      CAST(s.order_id AS CHAR) AS orderId, NULL AS preparationAreaId FROM sale_receipts d
      JOIN sales s ON s.business_id=d.business_id AND s.id=d.sale_id
      WHERE d.business_id=? AND d.id=? AND d.sale_id=?`;
    values = [businessId, source.receiptId, source.saleId];
  } else {
    sql = `SELECT CAST(o.business_id AS CHAR) AS businessId, CAST(o.location_id AS CHAR) AS locationId,
      CAST(o.id AS CHAR) AS orderId, CAST(k.preparation_area_id AS CHAR) AS preparationAreaId
      FROM kitchen_ticket_prints d JOIN kitchen_tickets k ON k.business_id=d.business_id AND k.id=d.kitchen_ticket_id
      JOIN orders o ON o.business_id=k.business_id AND o.id=k.order_id
      WHERE d.business_id=? AND d.id=? AND d.kitchen_ticket_id=?`;
    values = [businessId, source.kitchenTicketPrintId, source.kitchenTicketId];
  }
  const [rows] = await databasePool.execute<(RowDataPacket & SourceContext)[]>(
    sql,
    values,
  );
  const row = rows[0];
  if (!row)
    throw new AppError(
      "El documento no existe en este negocio",
      404,
      "PRINT_SOURCE_NOT_FOUND",
    );
  return {
    businessId: row.businessId,
    locationId: row.locationId,
    preparationAreaId: row.preparationAreaId,
    orderId: row.orderId,
  };
};

const readStoredPrintPdf = async (
  businessId: string,
  source: Exclude<PrintDocumentSource, { type: "KITCHEN_TICKET_PRINT" }>,
  paperWidth?: 58 | 80,
): Promise<{ pdf: Buffer; snapshot: unknown }> => {
  if (source.type === "ADVANCE_PAYMENT_RECEIPT") {
    const [rows] = await databasePool.execute<
      (RowDataPacket & { pdf: Buffer; snapshot: unknown })[]
    >(
      `SELECT p.pdf_content AS pdf,d.content_snapshot AS snapshot FROM order_advance_receipts d
       JOIN order_advance_receipt_pdfs p ON p.business_id=d.business_id AND p.receipt_id=d.id
       WHERE d.business_id=? AND d.id=? AND p.paper_width=?`,
      [businessId, source.receiptId, paperWidth ?? 80],
    );
    if (!rows[0])
      throw new AppError(
        "El PDF anticipado no existe",
        404,
        "PRINT_SOURCE_NOT_FOUND",
      );
    const snapshot =
      typeof rows[0].snapshot === "string"
        ? (JSON.parse(rows[0].snapshot) as object)
        : (rows[0].snapshot as object);
    return {
      pdf: rows[0].pdf,
      snapshot: { ...snapshot, paperWidth: paperWidth ?? 80 },
    };
  }
  const table = source.type === "PREBILL" ? "order_prebills" : "sale_receipts";
  const id = source.type === "PREBILL" ? source.prebillId : source.receiptId;
  const [rows] = await databasePool.execute<
    (RowDataPacket & { pdf: Buffer; snapshot: unknown })[]
  >(
    `SELECT pdf_content AS pdf,content_snapshot AS snapshot FROM ${table} WHERE business_id=? AND id=?`,
    [businessId, id],
  );
  const row = rows[0];
  if (!row)
    throw new AppError("El documento no existe", 404, "PRINT_SOURCE_NOT_FOUND");
  const snapshot: unknown =
    typeof row.snapshot === "string" ? JSON.parse(row.snapshot) : row.snapshot;
  return { pdf: row.pdf, snapshot };
};

export { findPrintSourceContext, readStoredPrintPdf };
export type { SourceContext };
