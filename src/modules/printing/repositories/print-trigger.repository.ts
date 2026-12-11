import type { RowDataPacket } from "mysql2/promise";
import type { PrintDocumentSource, PrintScope } from "../printing.types";
import { printingRepository } from "./printing.repository";
import type { Executor } from "./printing.repository";

interface PrintTriggerSettings {
  kitchenAutoPrintEnabled: boolean;
  saleReceiptAutoPrintEnabled: boolean;
  kitchenPaperWidth: 58 | 80;
  saleReceiptPaperWidth: 58 | 80;
}

const readPrintTriggerSettings = async (
  scope: PrintScope,
  db: Executor = printingRepository.pool,
): Promise<PrintTriggerSettings> => {
  const [rows] = await db.execute<(RowDataPacket & PrintTriggerSettings)[]>(
    `SELECT kitchen_auto_print_enabled AS kitchenAutoPrintEnabled,
    sale_receipt_auto_print_enabled AS saleReceiptAutoPrintEnabled,
    kitchen_paper_width AS kitchenPaperWidth,sale_receipt_paper_width AS saleReceiptPaperWidth
    FROM print_trigger_settings WHERE business_id=? AND location_id=?`,
    [scope.businessId, scope.locationId],
  );
  const row = rows[0];
  return {
    kitchenAutoPrintEnabled: Boolean(row?.kitchenAutoPrintEnabled),
    saleReceiptAutoPrintEnabled: Boolean(row?.saleReceiptAutoPrintEnabled),
    kitchenPaperWidth: row?.kitchenPaperWidth ?? 80,
    saleReceiptPaperWidth: row?.saleReceiptPaperWidth ?? 80,
  };
};

const writePrintTriggerSettings = async (
  scope: PrintScope,
  membershipId: string,
  input: PrintTriggerSettings,
  db: Executor,
): Promise<void> => {
  await db.execute(
    `INSERT INTO print_trigger_settings (business_id,location_id,kitchen_auto_print_enabled,sale_receipt_auto_print_enabled,
    kitchen_paper_width,sale_receipt_paper_width,updated_by_membership_id) VALUES (?,?,?,?,?,?,?)
    ON DUPLICATE KEY UPDATE kitchen_auto_print_enabled=VALUES(kitchen_auto_print_enabled),sale_receipt_auto_print_enabled=VALUES(sale_receipt_auto_print_enabled),
    kitchen_paper_width=VALUES(kitchen_paper_width),sale_receipt_paper_width=VALUES(sale_receipt_paper_width),updated_by_membership_id=VALUES(updated_by_membership_id),updated_at=UTC_TIMESTAMP(3)`,
    [
      scope.businessId,
      scope.locationId,
      input.kitchenAutoPrintEnabled,
      input.saleReceiptAutoPrintEnabled,
      input.kitchenPaperWidth,
      input.saleReceiptPaperWidth,
      membershipId,
    ],
  );
};

interface TriggerState {
  workflowMode: string | null;
  printType: string | null;
  ticketVersion: number | null;
  currentVersion: number | null;
  paid: number;
}
const readPrintTriggerState = async (
  scope: PrintScope,
  source: PrintDocumentSource,
  db: Executor,
): Promise<TriggerState | null> => {
  if (source.type === "PREBILL")
    return {
      workflowMode: null,
      printType: null,
      ticketVersion: null,
      currentVersion: null,
      paid: 0,
    };
  if (source.type === "ADVANCE_PAYMENT_RECEIPT") {
    const [rows] = await db.execute<(RowDataPacket & TriggerState)[]>(
      `SELECT NULL AS workflowMode,NULL AS printType,NULL AS ticketVersion,NULL AS currentVersion,
      (b.status='VERIFIED' AND o.payment_status='VERIFIED' AND o.status IN ('OPEN','CONFIRMED','DELIVERED')) AS paid
      FROM order_advance_receipts d JOIN order_payment_batches b ON b.business_id=d.business_id AND b.id=d.payment_batch_id
      JOIN orders o ON o.business_id=d.business_id AND o.id=d.order_id
      WHERE d.business_id=? AND d.location_id=? AND d.id=? AND d.order_id=? AND b.id=?`,
      [
        scope.businessId,
        scope.locationId,
        source.receiptId,
        source.orderId,
        source.paymentBatchId,
      ],
    );
    return rows[0] ?? null;
  }
  const kitchen = source.type === "KITCHEN_TICKET_PRINT";
  const [rows] = await db.execute<(RowDataPacket & TriggerState)[]>(
    kitchen
      ? `SELECT o.kitchen_workflow_mode AS workflowMode,d.print_type AS printType,d.ticket_version AS ticketVersion,k.current_version AS currentVersion,0 AS paid
    FROM kitchen_ticket_prints d JOIN kitchen_tickets k ON k.business_id=d.business_id AND k.id=d.kitchen_ticket_id
    JOIN orders o ON o.business_id=k.business_id AND o.id=k.order_id
    WHERE d.business_id=? AND o.location_id=? AND k.id=? AND d.id=?`
      : `SELECT NULL AS workflowMode,NULL AS printType,NULL AS ticketVersion,NULL AS currentVersion,
    (s.status='COMPLETED' AND o.status='CLOSED' AND o.payment_status='CONSUMED' AND s.total>0 AND s.paid_total>=s.total) AS paid
    FROM sale_receipts d JOIN sales s ON s.business_id=d.business_id AND s.id=d.sale_id
    JOIN orders o ON o.business_id=s.business_id AND o.id=s.order_id
    WHERE d.business_id=? AND s.location_id=? AND s.id=? AND d.id=?`,
    [
      scope.businessId,
      scope.locationId,
      kitchen ? source.kitchenTicketId : source.saleId,
      kitchen ? source.kitchenTicketPrintId : source.receiptId,
    ],
  );
  return rows[0] ?? null;
};

export {
  readPrintTriggerSettings,
  writePrintTriggerSettings,
  readPrintTriggerState,
};
export type { PrintTriggerSettings };
