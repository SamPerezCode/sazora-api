import { createHash, randomUUID } from "node:crypto";
import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import type { z } from "zod";
import { databasePool } from "../../../database/pool";
import { AppError } from "../../../shared/errors/app-error";
import type {
  AssetFields,
  InventoryAsset,
  inventoryAssetListSchema,
  createInventoryAssetSchema,
  updateInventoryAssetSchema,
} from "../schemas/inventory-asset.schema";

const select = `SELECT id,CAST(business_id AS CHAR) AS businessId,CAST(location_id AS CHAR) AS locationId,code,name,category,status,
 CAST(acquisition_date AS CHAR) AS acquisitionDate,CAST(acquisition_cost AS CHAR) AS acquisitionCost,brand,model,serial_number AS serialNumber,notes,
 retirement_reason AS retirementReason,version,
 CONCAT(REPLACE(CAST(created_at AS CHAR),' ','T'),'Z') AS createdAt,CONCAT(REPLACE(CAST(updated_at AS CHAR),' ','T'),'Z') AS updatedAt
 FROM inventory_assets`;
const readAsset = async (
  businessId: string,
  assetId: string,
  db: Pick<PoolConnection, "execute"> = databasePool,
  lock = false,
) => {
  const [rows] = await db.execute<(RowDataPacket & InventoryAsset)[]>(
    `${select} WHERE business_id=? AND id=?${lock ? " FOR UPDATE" : ""}`,
    [businessId, assetId],
  );
  return rows[0] ?? null;
};
const listAssets = async (
  businessId: string,
  query: z.infer<typeof inventoryAssetListSchema>,
) => {
  const conditions = ["business_id=?"],
    values: (string | number)[] = [businessId];
  if (query.locationId) {
    conditions.push("location_id=?");
    values.push(query.locationId);
  }
  if (query.category) {
    conditions.push("category=?");
    values.push(query.category);
  }
  if (query.status) {
    conditions.push("status=?");
    values.push(query.status);
  }
  if (query.search) {
    conditions.push(
      "(LOCATE(?,name)>0 OR LOCATE(?,code)>0 OR LOCATE(?,serial_number)>0)",
    );
    values.push(query.search, query.search, query.search);
  }
  const where = conditions.join(" AND ");
  const [count] = await databasePool.execute<(RowDataPacket & { n: number })[]>(
    `SELECT COUNT(*) n FROM inventory_assets WHERE ${where}`,
    values,
  );
  const [assets] = await databasePool.execute<
    (RowDataPacket & InventoryAsset)[]
  >(
    `${select} WHERE ${where} ORDER BY name,id LIMIT ${query.pageSize} OFFSET ${(query.page - 1) * query.pageSize}`,
    values,
  );
  return {
    assets,
    pagination: {
      page: query.page,
      pageSize: query.pageSize,
      total: Number(count[0]?.n ?? 0),
      totalPages: Math.ceil(Number(count[0]?.n ?? 0) / query.pageSize),
    },
  };
};
const fieldValues = (data: AssetFields) => [
  data.locationId,
  data.code,
  data.name,
  data.category,
  data.status,
  data.acquisitionDate,
  data.acquisitionCost,
  data.brand,
  data.model,
  data.serialNumber,
  data.notes,
  data.retirementReason,
];
const auditAsset = async (
  db: PoolConnection,
  businessId: string,
  assetId: string,
  membershipId: string,
  eventType: string,
  before: InventoryAsset | null,
  after: InventoryAsset,
) => {
  await db.execute(
    `INSERT INTO inventory_asset_events(business_id,asset_id,membership_id,event_type,detail) VALUES(?,?,?,?,?)`,
    [
      businessId,
      assetId,
      membershipId,
      eventType,
      JSON.stringify({ before, after }),
    ],
  );
};
const saveAsset = async (
  businessId: string,
  membershipId: string,
  data:
    | z.infer<typeof createInventoryAssetSchema>
    | z.infer<typeof updateInventoryAssetSchema>,
  assetId?: string,
  authorizeLocked?: (asset: InventoryAsset) => Promise<void>,
) => {
  const db = await databasePool.getConnection();
  try {
    await db.beginTransaction();
    if (!assetId && "idempotencyKey" in data) {
      const hash = createHash("sha256")
        .update(JSON.stringify(data))
        .digest("hex");
      const [old] = await db.execute<
        (RowDataPacket & { id: string; hash: string })[]
      >(
        `SELECT id,request_hash AS hash FROM inventory_assets WHERE business_id=? AND idempotency_key=? FOR UPDATE`,
        [businessId, data.idempotencyKey],
      );
      if (old[0]) {
        if (old[0].hash !== hash)
          throw new AppError(
            "La clave corresponde a otro registro de equipo",
            409,
            "INVENTORY_ASSET_KEY_CONFLICT",
          );
        const asset = await readAsset(businessId, old[0].id, db);
        await db.commit();
        return { created: false, asset: asset! };
      }
      const id = randomUUID();
      await db.execute(
        `INSERT INTO inventory_assets(id,business_id,location_id,code,name,category,status,acquisition_date,acquisition_cost,brand,model,serial_number,notes,retirement_reason,idempotency_key,request_hash,created_by_membership_id,updated_by_membership_id,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,UTC_TIMESTAMP(3),UTC_TIMESTAMP(3))`,
        [
          id,
          businessId,
          ...fieldValues(data),
          data.idempotencyKey,
          hash,
          membershipId,
          membershipId,
        ],
      );
      const asset = (await readAsset(businessId, id, db))!;
      await auditAsset(
        db,
        businessId,
        id,
        membershipId,
        "CREATED",
        null,
        asset,
      );
      await db.commit();
      return { created: true, asset };
    }
    if (!assetId || !("version" in data))
      throw new Error("Invalid asset write");
    const before = await readAsset(businessId, assetId, db, true);
    if (!before)
      throw new AppError(
        "El equipo no existe",
        404,
        "INVENTORY_ASSET_NOT_FOUND",
      );
    if (authorizeLocked) await authorizeLocked(before);
    if (before.version !== data.version)
      throw new AppError(
        "El equipo cambió; actualiza antes de guardar",
        409,
        "INVENTORY_ASSET_VERSION_CONFLICT",
      );
    await db.execute(
      `UPDATE inventory_assets SET location_id=?,code=?,name=?,category=?,status=?,acquisition_date=?,acquisition_cost=?,brand=?,model=?,serial_number=?,notes=?,retirement_reason=?,version=version+1,updated_by_membership_id=?,updated_at=UTC_TIMESTAMP(3) WHERE business_id=? AND id=?`,
      [...fieldValues(data), membershipId, businessId, assetId],
    );
    const asset = (await readAsset(businessId, assetId, db))!;
    const event =
      data.status === "RETIRED" && before.status !== "RETIRED"
        ? "RETIRED"
        : before.locationId !== data.locationId
          ? "TRANSFERRED"
          : "UPDATED";
    await auditAsset(
      db,
      businessId,
      assetId,
      membershipId,
      event,
      before,
      asset,
    );
    await db.commit();
    return { created: false, asset };
  } catch (error) {
    await db.rollback();
    if ((error as { code?: string }).code === "ER_DUP_ENTRY")
      throw new AppError(
        "El código o la solicitud del equipo ya existen; consulta antes de repetir",
        409,
        "INVENTORY_ASSET_DUPLICATE",
      );
    throw error;
  } finally {
    db.release();
  }
};
const readAssetEvents = async (businessId: string, assetId: string) => {
  const [rows] = await databasePool.execute<RowDataPacket[]>(
    `SELECT CAST(id AS CHAR) AS id,CAST(membership_id AS CHAR) AS membershipId,event_type AS eventType,detail,
    CONCAT(REPLACE(CAST(created_at AS CHAR),' ','T'),'Z') AS createdAt FROM inventory_asset_events WHERE business_id=? AND asset_id=? ORDER BY id`,
    [businessId, assetId],
  );
  return rows.map((row) => ({
    ...row,
    detail:
      typeof row.detail === "string"
        ? (JSON.parse(row.detail) as unknown)
        : (row.detail as unknown),
  }));
};
export { readAsset, listAssets, saveAsset, readAssetEvents };
