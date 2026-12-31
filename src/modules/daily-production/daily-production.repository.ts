import { createHash } from "node:crypto";
import type {
  PoolConnection,
  ResultSetHeader,
  RowDataPacket,
} from "mysql2/promise";
import { databasePool } from "../../database/pool";
import { AppError } from "../../shared/errors/app-error";
import type { AuthenticatedSession } from "../auth/auth.types";
import type {
  DailyProductionInput,
  DailyProductionQuery,
} from "./daily-production.schema";

export interface DailyRecord {
  id: string;
  productId: string;
  productName: string;
  locationId: string;
  locationName: string;
  date: string;
  presentationName: string | null;
  unitsPerPackage: number;
  quantity: number;
  units: number;
  openingQuantity: number | null;
  openingUnits: number | null;
  closingQuantity: number | null;
  closingUnits: number | null;
  notes: string;
  version: number;
}

interface LocationRow extends RowDataPacket {
  id: string;
  name: string;
  code: string;
}
interface CatalogProductRow extends RowDataPacket {
  id: string;
  name: string;
  sku: string | null;
  categoryName: string | null;
}
interface PresentationRow extends RowDataPacket {
  productId: string;
  name: string;
  unitsPerPackage: number;
}
interface ProductRow extends RowDataPacket {
  name: string;
  active: number;
}
interface StoredReceipt {
  records: DailyRecord[];
  replayed: boolean;
}
interface SubmissionRow extends RowDataPacket {
  locationId: string;
  hash: string;
  result: StoredReceipt | string;
}
type RecordRow = RowDataPacket & DailyRecord;
const selectRecords = `SELECT CAST(r.id AS CHAR) id,CAST(r.product_id AS CHAR) productId,
 r.product_name productName,CAST(r.location_id AS CHAR) locationId,l.name locationName,
 DATE_FORMAT(r.production_date,'%Y-%m-%d') date,r.presentation_name presentationName,
 r.units_per_package unitsPerPackage,r.produced_quantity quantity,r.produced_units units,
 r.opening_quantity openingQuantity,r.opening_units openingUnits,
 r.closing_quantity closingQuantity,r.closing_units closingUnits,COALESCE(r.notes,'') notes,r.version
 FROM daily_production_records r JOIN business_locations l ON l.business_id=r.business_id AND l.id=r.location_id`;
const fail: (message: string, code: string, status?: number) => never = (
  message: string,
  code: string,
  status = 409,
) => {
  throw new AppError(message, status, code);
};
const allowedLocation = (auth: AuthenticatedSession, id: string) => {
  if (
    !auth.locationAccess.hasGlobalAccess &&
    !auth.locationAccess.locations.some((l) => l.id === id)
  )
    fail("No tienes acceso a esta ubicación", "LOCATION_ACCESS_DENIED", 403);
};
const checkLocation = async (
  auth: AuthenticatedSession,
  id: string,
  connection?: PoolConnection,
) => {
  allowedLocation(auth, id);
  const [rows] = await (connection ?? databasePool).query<RowDataPacket[]>(
    "SELECT id,is_active active,is_inventory_location inventory FROM business_locations WHERE business_id=? AND id=?" +
      (connection ? " FOR UPDATE" : ""),
    [auth.businessId, id],
  );
  const row = rows[0];
  if (!row) fail("La ubicación no existe", "LOCATION_NOT_FOUND", 404);
  if (!row.inventory || (connection && !row.active))
    fail(
      "La ubicación no está disponible para inventario",
      "LOCATION_UNAVAILABLE",
    );
};
const scope = (auth: AuthenticatedSession, locationId?: string) => {
  if (locationId) {
    allowedLocation(auth, locationId);
    return { sql: " AND r.location_id=?", values: [locationId] };
  }
  if (auth.locationAccess.hasGlobalAccess)
    return { sql: "", values: [] as string[] };
  const ids = auth.locationAccess.locations.map((l) => l.id);
  if (!ids.length)
    fail("No tienes ubicaciones autorizadas", "LOCATION_ACCESS_DENIED", 403);
  return {
    sql: ` AND r.location_id IN(${ids.map(() => "?").join(",")})`,
    values: ids,
  };
};
export const getDailyProductionCatalog = async (auth: AuthenticatedSession) => {
  const loc = scope(auth);
  const [locations] = await databasePool.query<LocationRow[]>(
    "SELECT CAST(r.id AS CHAR) id,r.name,r.code FROM business_locations r WHERE r.business_id=? AND r.is_active=1 AND r.is_inventory_location=1" +
      loc.sql.replaceAll("r.location_id", "r.id") +
      " ORDER BY r.name",
    [auth.businessId, ...loc.values],
  );
  const [products] = await databasePool.query<CatalogProductRow[]>(
    `SELECT CAST(p.id AS CHAR) id,p.name,p.sku,c.name categoryName
    FROM products p LEFT JOIN categories c ON c.business_id=p.business_id AND c.id=p.category_id
    WHERE p.business_id=? AND p.is_active=1 ORDER BY p.name,p.id`,
    [auth.businessId],
  );
  const [presentations] = await databasePool.query<PresentationRow[]>(
    "SELECT CAST(product_id AS CHAR) productId,name,units_per_package unitsPerPackage FROM daily_production_presentations WHERE business_id=? ORDER BY name",
    [auth.businessId],
  );
  return {
    locations,
    products: products.map((p) => ({
      ...p,
      presentations: presentations
        .filter((s) => s.productId === p.id)
        .map((s) => ({ name: s.name, unitsPerPackage: s.unitsPerPackage })),
    })),
  };
};
export const saveDailyProduction = async (
  auth: AuthenticatedSession,
  input: DailyProductionInput,
) => {
  allowedLocation(auth, input.locationId);
  const hash = createHash("sha256").update(JSON.stringify(input)).digest("hex");
  const connection = await databasePool.getConnection();
  try {
    await connection.beginTransaction();
    // Serializes edits and first submissions in this location. All rows and
    // presentation definitions commit together, including the retry receipt.
    await checkLocation(auth, input.locationId, connection);
    const [submissions] = await connection.query<SubmissionRow[]>(
      "SELECT location_id locationId,request_hash hash,result_json result FROM daily_production_submissions WHERE business_id=? AND idempotency_key=? FOR UPDATE",
      [auth.businessId, input.idempotencyKey],
    );
    if (submissions[0]) {
      if (submissions[0].hash !== hash)
        fail(
          "Esta solicitud ya se usó con otros datos",
          "IDEMPOTENCY_CONFLICT",
        );
      allowedLocation(auth, String(submissions[0].locationId));
      const result =
        typeof submissions[0].result === "string"
          ? (JSON.parse(submissions[0].result) as StoredReceipt)
          : submissions[0].result;
      await connection.commit();
      return { ...result, replayed: true } as {
        records: DailyRecord[];
        replayed: boolean;
      };
    }
    const result: DailyRecord[] = [];
    // Stable ordering avoids lock inversions when two operators submit a batch.
    for (const line of [...input.lines].sort(
      (a, b) => Number(a.productId) - Number(b.productId),
    )) {
      const [beforeRows] = await connection.query<RecordRow[]>(
        selectRecords +
          " WHERE r.business_id=? AND r.location_id=? AND r.production_date=? AND r.product_id=? FOR UPDATE",
        [auth.businessId, input.locationId, input.date, line.productId],
      );
      const before = beforeRows[0] ?? null;
      if ((before?.version ?? 0) !== line.version)
        fail(
          "El producto ya tiene un registro para este día o fue actualizado. Actualiza el listado y usa Editar total del día.",
          "DAILY_PRODUCTION_VERSION_CONFLICT",
        );
      const [products] = await connection.query<ProductRow[]>(
        "SELECT name,is_active active FROM products WHERE business_id=? AND id=? FOR SHARE",
        [auth.businessId, line.productId],
      );
      const product = products[0];
      if (!product || (!product.active && !before))
        fail(
          "El producto no está disponible en este negocio",
          "PRODUCT_UNAVAILABLE",
          404,
        );
      if (line.presentationName) {
        const [presentations] = await connection.query<RowDataPacket[]>(
          "SELECT units_per_package factor FROM daily_production_presentations WHERE business_id=? AND product_id=? AND name=? FOR UPDATE",
          [auth.businessId, line.productId, line.presentationName],
        );
        if (
          presentations[0] &&
          presentations[0].factor !== line.unitsPerPackage
        )
          fail(
            "Esa presentación ya tiene otro contenido. Usa un nombre diferente para el nuevo paquete.",
            "PRESENTATION_CONFLICT",
          );
        if (!presentations.length)
          await connection.execute(
            "INSERT INTO daily_production_presentations(business_id,product_id,name,units_per_package) VALUES(?,?,?,?)",
            [
              auth.businessId,
              line.productId,
              line.presentationName,
              line.unitsPerPackage,
            ],
          );
      }
      const units = line.quantity * line.unitsPerPackage;
      const opening =
        line.openingQuantity === null
          ? null
          : line.openingQuantity * line.unitsPerPackage;
      const closing =
        line.closingQuantity === null
          ? null
          : line.closingQuantity * line.unitsPerPackage;
      const values = [
        product.name,
        line.presentationName,
        line.unitsPerPackage,
        line.quantity,
        units,
        line.openingQuantity,
        opening,
        line.closingQuantity,
        closing,
        line.notes || null,
      ];
      let recordId: string;
      if (before) {
        await connection.execute(
          "UPDATE daily_production_records SET product_name=?,presentation_name=?,units_per_package=?,produced_quantity=?,produced_units=?,opening_quantity=?,opening_units=?,closing_quantity=?,closing_units=?,notes=?,version=version+1,updated_by_membership_id=?,updated_at=UTC_TIMESTAMP(3) WHERE business_id=? AND id=?",
          [...values, auth.membershipId, auth.businessId, before.id],
        );
        recordId = before.id;
      } else {
        const [inserted] = await connection.execute<ResultSetHeader>(
          "INSERT INTO daily_production_records(product_name,presentation_name,units_per_package,produced_quantity,produced_units,opening_quantity,opening_units,closing_quantity,closing_units,notes,created_by_membership_id,updated_by_membership_id,business_id,location_id,product_id,production_date) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
          [
            ...values,
            auth.membershipId,
            auth.membershipId,
            auth.businessId,
            input.locationId,
            line.productId,
            input.date,
          ],
        );
        recordId = String(inserted.insertId);
      }
      const [afterRows] = await connection.query<RecordRow[]>(
        selectRecords + " WHERE r.business_id=? AND r.id=?",
        [auth.businessId, recordId],
      );
      const after = afterRows[0]!;
      await connection.execute(
        "INSERT INTO daily_production_events(business_id,record_id,membership_id,before_json,after_json) VALUES(?,?,?,?,?)",
        [
          auth.businessId,
          recordId,
          auth.membershipId,
          before ? JSON.stringify(before) : null,
          JSON.stringify(after),
        ],
      );
      result.push(after);
    }
    const receipt = { records: result, replayed: false };
    await connection.execute(
      "INSERT INTO daily_production_submissions(business_id,idempotency_key,location_id,request_hash,result_json) VALUES(?,?,?,?,?)",
      [
        auth.businessId,
        input.idempotencyKey,
        input.locationId,
        hash,
        JSON.stringify(receipt),
      ],
    );
    await connection.commit();
    return receipt;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
};
export const readDailyProduction = async (
  auth: AuthenticatedSession,
  query: DailyProductionQuery,
  exporting = false,
) => {
  if (query.locationId) await checkLocation(auth, query.locationId);
  const location = scope(auth, query.locationId);
  const where =
    " WHERE r.business_id=? AND r.production_date BETWEEN ? AND ?" +
    location.sql +
    (query.productId ? " AND r.product_id=?" : "");
  const values = [
    auth.businessId,
    query.from,
    query.to,
    ...location.values,
    ...(query.productId ? [query.productId] : []),
  ];
  const c = await databasePool.getConnection();
  try {
    await c.query("START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY");
    const [totalsRows] = await c.query<RowDataPacket[]>(
      "SELECT COUNT(*) recordCount,COUNT(DISTINCT r.product_id) productCount,COUNT(DISTINCT r.production_date) dayCount,CAST(COALESCE(SUM(r.produced_units),0) AS CHAR) units FROM daily_production_records r" +
        where,
      values,
    );
    const totals = {
      ...totalsRows[0]!,
      units: Number(totalsRows[0]!.units),
    } as {
      recordCount: number;
      productCount: number;
      dayCount: number;
      units: number;
    };
    if (exporting && totals.recordCount > 50000)
      fail(
        "El informe supera 50.000 registros. Reduce las fechas o selecciona una ubicación o producto.",
        "EXPORT_TOO_LARGE",
        422,
      );
    const [records] = await c.query<RecordRow[]>(
      selectRecords +
        where +
        " ORDER BY r.production_date DESC,r.id DESC LIMIT ? OFFSET ?",
      [
        ...values,
        exporting ? 50000 : query.pageSize,
        exporting ? 0 : (query.page - 1) * query.pageSize,
      ],
    );
    const [byProductRows] = await c.query<RowDataPacket[]>(
      `SELECT CAST(r.product_id AS CHAR) productId,COALESCE(MAX(p.name),MAX(r.product_name)) productName,CAST(SUM(r.produced_units) AS CHAR) units,COUNT(*) days
      FROM daily_production_records r LEFT JOIN products p ON p.business_id=r.business_id AND p.id=r.product_id` +
        where +
        " GROUP BY r.product_id ORDER BY SUM(r.produced_units) DESC,r.product_id",
      values,
    );
    const periodSql = {
      day: "DATE_FORMAT(r.production_date,'%Y-%m-%d')",
      week: "DATE_FORMAT(DATE_SUB(r.production_date,INTERVAL WEEKDAY(r.production_date) DAY),'%Y-%m-%d')",
      month: "DATE_FORMAT(r.production_date,'%Y-%m')",
      year: "DATE_FORMAT(r.production_date,'%Y')",
    }[query.groupBy];
    const [byPeriodRows] = await c.query<RowDataPacket[]>(
      `SELECT ${periodSql} period,CAST(SUM(r.produced_units) AS CHAR) units FROM daily_production_records r` +
        where +
        " GROUP BY period ORDER BY period",
      values,
    );
    await c.rollback();
    return {
      query,
      totals,
      records,
      byProduct: byProductRows.map((r) => ({
        productId: String(r.productId),
        productName: String(r.productName),
        units: Number(r.units),
        days: Number(r.days),
      })),
      byPeriod: byPeriodRows.map((r) => ({
        period: String(r.period),
        units: Number(r.units),
      })),
      page: query.page,
      pageSize: query.pageSize,
    };
  } catch (error) {
    await c.rollback();
    throw error;
  } finally {
    c.release();
  }
};
