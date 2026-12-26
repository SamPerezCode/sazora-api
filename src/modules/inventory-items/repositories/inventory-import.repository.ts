import { createHash } from "node:crypto";
import type {
  PoolConnection,
  RowDataPacket,
  ResultSetHeader,
} from "mysql2/promise";
import { databasePool } from "../../../database/pool";
import { AppError } from "../../../shared/errors/app-error";
import { insertInventoryItem } from "./inventory-item.repository";
import type {
  InventoryImportFile,
  InventoryImportIssue,
} from "../services/inventory-import-file.service";

interface InventoryImportResult {
  importId: string;
  created: boolean;
  itemIds: string[];
  count: number;
}
const validateInventoryImportLocation = async (
  businessId: string,
  locationId: string,
): Promise<void> => {
  const [locations] = await databasePool.query<RowDataPacket[]>(
    "SELECT id FROM business_locations WHERE business_id=? AND id=? AND is_active=TRUE AND is_inventory_location=TRUE",
    [businessId, locationId],
  );
  if (!locations.length)
    throw new AppError(
      "La ubicación no está disponible para inventario",
      409,
      "IMPORT_LOCATION_UNAVAILABLE",
    );
};
const checkInventoryImportSkus = async (
  businessId: string,
  file: InventoryImportFile,
  connection?: PoolConnection,
): Promise<InventoryImportIssue[]> => {
  if (!file.rows.length) return [];
  const [existing] = await (connection ?? databasePool).query<RowDataPacket[]>(
    "SELECT sku FROM inventory_items WHERE business_id=? AND sku IN (?)",
    [businessId, file.rows.map((row) => row.sku)],
  );
  const keys = new Set(existing.map((row) => String(row.sku).toUpperCase()));
  return file.rows
    .filter((row) => keys.has(row.sku.toUpperCase()))
    .map((row) => ({
      row: row.rowNumber,
      field: "sku",
      message: `El SKU ${row.sku} ya existe. La importación solo crea artículos nuevos`,
    }));
};
const createInventoryItemImport = async (
  businessId: string,
  membershipId: string,
  locationId: string,
  idempotencyKey: string,
  file: InventoryImportFile,
): Promise<InventoryImportResult> => {
  if (file.errors.length || !file.rows.length)
    throw new AppError(
      "Corrige los errores del Excel antes de importar",
      400,
      "INVALID_IMPORT_ROWS",
    );
  const requestHash = createHash("sha256")
    .update(
      JSON.stringify({ fileHash: file.fileHash, membershipId, locationId }),
    )
    .digest("hex");
  const connection = await databasePool.getConnection();
  try {
    await connection.beginTransaction();
    const [locations] = await connection.query<RowDataPacket[]>(
      "SELECT is_active,is_inventory_location FROM business_locations WHERE business_id=? AND id=? FOR UPDATE",
      [businessId, locationId],
    );
    if (
      !locations.length ||
      locations[0]?.is_active !== 1 ||
      locations[0].is_inventory_location !== 1
    )
      throw new AppError(
        "La ubicación no está disponible para inventario",
        409,
        "IMPORT_LOCATION_UNAVAILABLE",
      );
    const [previous] = await connection.query<RowDataPacket[]>(
      "SELECT CAST(id AS CHAR) id,request_hash,result_json FROM inventory_item_imports WHERE business_id=? AND idempotency_key=? FOR UPDATE",
      [businessId, idempotencyKey],
    );
    if (previous[0]) {
      if (previous[0].request_hash !== requestHash)
        throw new AppError(
          "La clave ya se utilizó para otra importación",
          409,
          "IMPORT_KEY_CONFLICT",
        );
      const saved = previous[0].result_json as {
        itemIds: string[];
        count: number;
      };
      await connection.commit();
      return { importId: String(previous[0].id), created: false, ...saved };
    }
    const conflicts = await checkInventoryImportSkus(
      businessId,
      file,
      connection,
    );
    if (conflicts.length)
      throw new AppError(
        conflicts[0]?.message ?? "Hay SKU repetidos",
        409,
        "IMPORT_SKU_EXISTS",
      );
    const itemIds: string[] = [];
    for (const row of file.rows) {
      const item = await insertInventoryItem(
        businessId,
        membershipId,
        {
          sku: row.sku,
          name: row.name,
          itemType: row.itemType,
          baseUnit: row.baseUnit,
          locationId,
          openingQuantity: row.openingQuantity,
          openingUnitCost: row.unitCost,
          openingTotalCost: row.totalCost,
          minimumStock: row.minimumStock,
        },
        connection,
      );
      itemIds.push(item.id);
      await connection.execute(
        "INSERT INTO inventory_purchase_presentations (business_id,inventory_item_id,name,conversion_factor) VALUES(?,?,?,?)",
        [businessId, item.id, row.presentationName, row.conversionFactor],
      );
      await connection.execute(
        "UPDATE inventory_movements SET notes=? WHERE business_id=? AND source_type='INVENTORY_ITEM' AND source_id=? AND movement_type='OPENING'",
        [
          `Existencia inicial importada desde Excel. SKU ${row.sku}. ${row.reference}`.slice(
            0,
            500,
          ),
          businessId,
          item.id,
        ],
      );
    }
    const result = { itemIds, count: itemIds.length };
    const [inserted] = await connection.execute<ResultSetHeader>(
      "INSERT INTO inventory_item_imports (business_id,location_id,created_by_membership_id,idempotency_key,request_hash,result_json) VALUES(?,?,?,?,?,?)",
      [
        businessId,
        locationId,
        membershipId,
        idempotencyKey,
        requestHash,
        JSON.stringify(result),
      ],
    );
    await connection.commit();
    return { importId: String(inserted.insertId), created: true, ...result };
  } catch (error) {
    await connection.rollback();
    if (
      typeof error === "object" &&
      error &&
      "code" in error &&
      error.code === "ER_DUP_ENTRY"
    )
      throw new AppError(
        "El archivo contiene SKU o una solicitud que ya se registraron. Actualiza antes de continuar",
        409,
        "IMPORT_DUPLICATE",
      );
    throw error;
  } finally {
    connection.release();
  }
};
export {
  checkInventoryImportSkus,
  createInventoryItemImport,
  validateInventoryImportLocation,
};
export type { InventoryImportResult };
