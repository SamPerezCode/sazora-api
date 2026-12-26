import { createHash } from "node:crypto";
import type {
  PoolConnection,
  RowDataPacket,
  ResultSetHeader,
} from "mysql2/promise";
import { databasePool } from "../../../database/pool";
import { AppError } from "../../../shared/errors/app-error";
import {
  decimalToScaledBigInt,
  scaledBigIntToDecimal,
} from "../../../shared/math/fixed-decimal";
import type { PurchaseImportFile } from "../services/purchase-import-file.service";
import { validateInventoryImportLocation } from "../../inventory-items/repositories/inventory-import.repository";
import { calculatePurchaseCosts } from "../services/inventory-purchase.service";
import { createInventoryPurchaseRecord } from "./inventory-purchase.repository";
const validatePurchaseImportLocation = validateInventoryImportLocation;
const checkPurchaseImportSkus = async (
  businessId: string,
  file: PurchaseImportFile,
  connection?: PoolConnection,
) => {
  const errors: PurchaseImportFile["errors"] = [];
  if (!file.rows.length) return errors;
  const [catalog] = await (connection ?? databasePool).query<RowDataPacket[]>(
    `SELECT CAST(i.id AS CHAR) itemId,i.sku,i.name,i.base_unit baseUnit,CAST(p.id AS CHAR) presentationId,p.name presentationName,CAST(p.conversion_factor AS CHAR) factor FROM inventory_items i JOIN inventory_purchase_presentations p ON p.business_id=i.business_id AND p.inventory_item_id=i.id WHERE i.business_id=? AND i.sku IN(?) AND i.is_active=1 AND p.is_active=1`,
    [businessId, file.rows.map((r) => r.sku)],
  );
  for (const row of file.rows) {
    const found = catalog.filter(
      (p) =>
        String(p.sku).toUpperCase() === row.sku.toUpperCase() &&
        String(p.presentationName).toUpperCase() ===
          row.presentationName.toUpperCase(),
    );
    if (found.length !== 1) {
      errors.push({
        row: row.rowNumber,
        field: "presentacion",
        message:
          "El SKU y la presentación deben existir y estar activos; copia el nombre exacto de la presentación",
      });
      continue;
    }
    const p = found[0]!;
    const product =
      decimalToScaledBigInt(row.presentationQuantity, 3) *
      decimalToScaledBigInt(String(p.factor), 6);
    const q = product / 1000000n;
    if (product % 1000000n || q <= 0n || q >= 10n ** 15n) {
      errors.push({
        row: row.rowNumber,
        field: "cantidad",
        message:
          "La cantidad base debe ser positiva, con máximo tres decimales y dentro del rango permitido",
      });
      continue;
    }
    const v = decimalToScaledBigInt(row.totalCost, 6),
      cost = (v * 1000n + q / 2n) / q;
    if (!cost || cost >= 10n ** 24n) {
      errors.push({
        row: row.rowNumber,
        field: "costo",
        message: "Costo unitario fuera de rango",
      });
      continue;
    }
    Object.assign(row, {
      inventoryItemId: String(p.itemId),
      presentationId: String(p.presentationId),
      name: String(p.name),
      baseUnit: String(p.baseUnit),
      conversionFactor: String(p.factor),
      openingQuantity: scaledBigIntToDecimal(q, 3),
      unitCost: scaledBigIntToDecimal(cost, 6),
      itemType: "",
      minimumStock: "0",
    });
  }
  return errors;
};
interface PurchaseImportResult {
  importId: string;
  created: boolean;
  purchaseId: string;
  count: number;
  itemIds: string[];
}
const createPurchaseImport = async (
  businessId: string,
  membershipId: string,
  locationId: string,
  idempotencyKey: string,
  file: PurchaseImportFile,
): Promise<PurchaseImportResult> => {
  if (file.errors.length || !file.rows.length)
    throw new AppError(
      "Corrige el Excel antes de confirmar",
      400,
      "INVALID_IMPORT_ROWS",
    );
  const hash = createHash("sha256")
    .update(
      JSON.stringify({ fileHash: file.fileHash, membershipId, locationId }),
    )
    .digest("hex");
  const c = await databasePool.getConnection();
  try {
    await c.beginTransaction();
    const [loc] = await c.query<RowDataPacket[]>(
      "SELECT is_active,is_inventory_location FROM business_locations WHERE business_id=? AND id=? FOR UPDATE",
      [businessId, locationId],
    );
    if (!loc[0]?.is_active || !loc[0]?.is_inventory_location)
      throw new AppError(
        "Ubicación no disponible",
        409,
        "IMPORT_LOCATION_UNAVAILABLE",
      );
    const [previous] = await c.query<RowDataPacket[]>(
      "SELECT id,request_hash,result_json FROM inventory_purchase_imports WHERE business_id=? AND idempotency_key=? FOR UPDATE",
      [businessId, idempotencyKey],
    );
    if (previous[0]) {
      if (previous[0].request_hash !== hash)
        throw new AppError(
          "La clave ya se usó para otra compra",
          409,
          "IMPORT_KEY_CONFLICT",
        );
      await c.commit();
      return {
        importId: String(previous[0].id),
        created: false,
        ...(previous[0].result_json as Omit<
          PurchaseImportResult,
          "importId" | "created"
        >),
      };
    }
    const errors = await checkPurchaseImportSkus(businessId, file, c);
    if (errors.length)
      throw new AppError(errors[0]!.message, 409, "IMPORT_CATALOG_CHANGED");
    const first = file.rows[0]!;
    const result = await createInventoryPurchaseRecord(
      businessId,
      membershipId,
      calculatePurchaseCosts({
        locationId,
        supplierName: first.supplierName || null,
        supplierDocument: first.supplierDocument || null,
        externalReference: first.reference,
        documentDate: first.documentDate,
        notes: "Compra importada desde Excel. No registra un pago en caja.",
        lines: file.rows.map((row) => {
          const r = row as typeof row & {
            inventoryItemId: string;
            presentationId: string;
          };
          return {
            inventoryItemId: r.inventoryItemId,
            presentationId: r.presentationId,
            purchasedQuantity: r.presentationQuantity,
            grossCost: r.grossCost,
            discountAmount: r.discountAmount,
            additionalCostAmount: r.additionalCostAmount,
            notes: r.notes || null,
          };
        }),
      }),
      c,
    );
    if (result.kind !== "CREATED")
      throw new AppError(
        "No se pudo registrar la compra: " + result.kind,
        409,
        "PURCHASE_IMPORT_FAILED",
      );
    const saved = {
      purchaseId: result.purchase.id,
      count: file.rows.length,
      itemIds: file.rows.map(
        (r) => (r as typeof r & { inventoryItemId: string }).inventoryItemId,
      ),
    };
    const [insert] = await c.execute<ResultSetHeader>(
      "INSERT INTO inventory_purchase_imports(business_id,location_id,created_by_membership_id,idempotency_key,request_hash,result_json) VALUES(?,?,?,?,?,?)",
      [
        businessId,
        locationId,
        membershipId,
        idempotencyKey,
        hash,
        JSON.stringify(saved),
      ],
    );
    await c.commit();
    return { importId: String(insert.insertId), created: true, ...saved };
  } catch (e) {
    await c.rollback();
    throw e;
  } finally {
    c.release();
  }
};
export {
  validatePurchaseImportLocation,
  checkPurchaseImportSkus,
  createPurchaseImport,
};
