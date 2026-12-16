import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import type {
  SalesReportFilters,
  SalesPeriod,
} from "../../sales-reports/sales-report.types";

interface WasteFilters {
  period: SalesPeriod;
  locationId?: string;
  inventoryItemId?: string;
  reasonCode?: string;
}
interface WasteSummary {
  movementCount: number;
  lineCount: number;
  unvaluedLineCount: number;
  knownLossCost: string;
  lossCost: string | null;
}
interface WasteLine {
  movementId: string;
  movementLineId: string;
  inventoryItemId: string;
  inventoryItemName: string;
  baseUnit: string;
  quantity: string;
  locationId: string | null;
  locationName: string | null;
  reasonCode: string;
  reason: string | null;
  lineNotes: string | null;
  unitCost: string | null;
  lossCost: string | null;
  costStatus: string;
  createdAt: string;
  createdByMembershipId: string;
  createdByName: string;
  externalReference: string | null;
  sourceType: string | null;
  sourceId: string | null;
}
interface WasteAdjustment {
  status: "AVAILABLE" | "INCOMPLETE_COSTS" | "NOT_COMPARABLE";
  reason: "SALES_ONLY_FILTERS" | "PRODUCT_ATTRIBUTION_UNAVAILABLE" | null;
  dateBasis: "WASTE_RECORDED_AT";
  lossCost: string | null;
  knownLossCost: string | null;
  unvaluedLineCount: number | null;
  profitAfterWaste: string | null;
}

const selection = (businessId: string, filters: WasteFilters) => {
  const conditions = [
    "im.business_id=?",
    "im.movement_type='WASTE'",
    "iml.direction='OUT'",
    "im.created_at>=?",
    "im.created_at<?",
  ];
  const values = [businessId, filters.period.start, filters.period.end];
  if (filters.locationId) {
    conditions.push("im.location_id=?");
    values.push(filters.locationId);
  }
  if (filters.inventoryItemId) {
    conditions.push("iml.inventory_item_id=?");
    values.push(filters.inventoryItemId);
  }
  if (filters.reasonCode) {
    conditions.push("COALESCE(im.waste_reason_code,'UNSPECIFIED')=?");
    values.push(filters.reasonCode);
  }
  return {
    values,
    cte: `WITH waste_lines AS (
    SELECT iml.*,im.location_id,COALESCE(im.waste_reason_code,'UNSPECIFIED') AS reason_code,
      CASE WHEN iml.total_cost IS NULL OR iml.cost_status<>'VALUED' THEN 1 ELSE 0 END AS unknown_cost
    FROM inventory_movements im JOIN inventory_movement_lines iml ON iml.business_id=im.business_id AND iml.movement_id=im.id
    WHERE ${conditions.join(" AND ")}
  )`,
  };
};
const aggregate = `COUNT(DISTINCT w.movement_id) AS movementCount,COUNT(*) AS lineCount,
  COALESCE(SUM(w.unknown_cost),0) AS unvaluedLineCount,
  CAST(COALESCE(SUM(CASE WHEN w.unknown_cost=0 THEN w.total_cost ELSE 0 END),0) AS CHAR) AS knownLossCost,
  CAST(CASE WHEN COALESCE(SUM(w.unknown_cost),0)=0 THEN COALESCE(SUM(w.total_cost),0) END AS CHAR) AS lossCost`;
const normalize = <T extends WasteSummary>(row: T): T => ({
  ...row,
  movementCount: Number(row.movementCount),
  lineCount: Number(row.lineCount),
  unvaluedLineCount: Number(row.unvaluedLineCount),
});
const findWasteSummary = async (
  connection: PoolConnection,
  businessId: string,
  filters: WasteFilters,
): Promise<WasteSummary> => {
  const { cte, values } = selection(businessId, filters);
  const [rows] = await connection.execute<(WasteSummary & RowDataPacket)[]>(
    `${cte} SELECT ${aggregate} FROM waste_lines w`,
    values,
  );
  return normalize(rows[0]!);
};
const readWasteReport = async (
  connection: PoolConnection,
  businessId: string,
  filters: WasteFilters,
  page: number,
  pageSize: number,
  exportAll = false,
) => {
  const { cte, values } = selection(businessId, filters);
  const query = async <T extends object>(
    sql: string,
    params: (string | number)[] = [],
  ) => {
    const [rows] = await connection.execute<(T & RowDataPacket)[]>(
      `${cte} ${sql}`,
      [...values, ...params],
    );
    return rows;
  };
  const summary = await findWasteSummary(connection, businessId, filters);
  const byUnit = await query<{
    baseUnit: string;
    quantity: string;
  }>(`SELECT ii.base_unit AS baseUnit,CAST(SUM(w.quantity) AS CHAR) AS quantity
    FROM waste_lines w JOIN inventory_items ii ON ii.business_id=w.business_id AND ii.id=w.inventory_item_id GROUP BY ii.base_unit ORDER BY ii.base_unit`);
  const byReason = (
    await query<WasteSummary & { reasonCode: string }>(
      `SELECT w.reason_code AS reasonCode,${aggregate} FROM waste_lines w GROUP BY w.reason_code ORDER BY lossCost+0 DESC,w.reason_code`,
    )
  ).map(normalize);
  const byLocation = (
    await query<
      WasteSummary & { locationId: string | null; locationName: string | null }
    >(`SELECT CAST(w.location_id AS CHAR) AS locationId,MAX(bl.name) AS locationName,${aggregate}
    FROM waste_lines w LEFT JOIN business_locations bl ON bl.business_id=w.business_id AND bl.id=w.location_id GROUP BY w.location_id ORDER BY lossCost+0 DESC,w.location_id`)
  ).map(normalize);
  const byItem = (
    await query<
      WasteSummary & {
        inventoryItemId: string;
        inventoryItemName: string;
        baseUnit: string;
        quantity: string;
      }
    >(`SELECT CAST(w.inventory_item_id AS CHAR) AS inventoryItemId,MAX(ii.name) AS inventoryItemName,MAX(ii.base_unit) AS baseUnit,
    CAST(SUM(w.quantity) AS CHAR) AS quantity,${aggregate} FROM waste_lines w JOIN inventory_items ii ON ii.business_id=w.business_id AND ii.id=w.inventory_item_id
    GROUP BY w.inventory_item_id ORDER BY lossCost+0 DESC,w.inventory_item_id`)
  ).map(normalize);
  // Fetch at most limit+1 on export. The service rejects overflow rather than truncating.
  const rows = await query<WasteLine>(
    `SELECT CAST(w.movement_id AS CHAR) AS movementId,CAST(w.id AS CHAR) AS movementLineId,
    CAST(w.inventory_item_id AS CHAR) AS inventoryItemId,ii.name AS inventoryItemName,ii.base_unit AS baseUnit,CAST(w.quantity AS CHAR) AS quantity,
    CAST(w.location_id AS CHAR) AS locationId,bl.name AS locationName,w.reason_code AS reasonCode,im.notes AS reason,w.notes AS lineNotes,
    CAST(w.unit_cost AS CHAR) AS unitCost,CAST(CASE WHEN w.unknown_cost=0 THEN w.total_cost END AS CHAR) AS lossCost,w.cost_status AS costStatus,
    DATE_FORMAT(im.created_at,'%Y-%m-%dT%H:%i:%s.%fZ') AS createdAt,CAST(im.created_by_membership_id AS CHAR) AS createdByMembershipId,
    u.full_name AS createdByName,im.external_reference AS externalReference,im.source_type AS sourceType,im.source_id AS sourceId
    FROM waste_lines w JOIN inventory_movements im ON im.business_id=w.business_id AND im.id=w.movement_id
    JOIN inventory_items ii ON ii.business_id=w.business_id AND ii.id=w.inventory_item_id
    LEFT JOIN business_locations bl ON bl.business_id=w.business_id AND bl.id=w.location_id
    JOIN business_memberships bm ON bm.business_id=im.business_id AND bm.id=im.created_by_membership_id JOIN users u ON u.id=bm.user_id
    ORDER BY im.created_at DESC,im.id DESC,w.id DESC LIMIT ? OFFSET ?`,
    [exportAll ? 20001 : pageSize, exportAll ? 0 : (page - 1) * pageSize],
  );
  return {
    summary,
    byUnit,
    byReason,
    byLocation,
    byItem,
    history: {
      rows,
      pagination: {
        page,
        pageSize,
        total: summary.lineCount,
        totalPages: Math.ceil(summary.lineCount / pageSize),
      },
    },
  };
};
const findWasteAdjustment = async (
  connection: PoolConnection,
  businessId: string,
  filters: SalesReportFilters,
  grossProfit: string | null,
): Promise<WasteAdjustment> => {
  const base = {
    dateBasis: "WASTE_RECORDED_AT" as const,
    lossCost: null,
    knownLossCost: null,
    unvaluedLineCount: null,
    profitAfterWaste: null,
  };
  if (filters.productId || filters.categoryId)
    return {
      ...base,
      status: "NOT_COMPARABLE",
      reason: "PRODUCT_ATTRIBUTION_UNAVAILABLE",
    };
  if (
    filters.serviceType ||
    filters.sourceChannel ||
    filters.openedByMembershipId
  )
    return { ...base, status: "NOT_COMPARABLE", reason: "SALES_ONLY_FILTERS" };
  const summary = await findWasteSummary(connection, businessId, filters);
  // Read the financial subtraction as DECIMAL, preserving the existing 6-place cost precision.
  let profitAfterWaste: string | null = null;
  if (grossProfit !== null && summary.lossCost !== null) {
    const [rows] = await connection.execute<
      (RowDataPacket & { result: string })[]
    >(
      "SELECT CAST(CAST(? AS DECIMAL(30,6))-CAST(? AS DECIMAL(30,6)) AS CHAR) AS result",
      [grossProfit, summary.lossCost],
    );
    profitAfterWaste = rows[0]!.result;
  }
  return {
    ...base,
    status: profitAfterWaste === null ? "INCOMPLETE_COSTS" : "AVAILABLE",
    reason: null,
    lossCost: summary.lossCost,
    knownLossCost: summary.knownLossCost,
    unvaluedLineCount: summary.unvaluedLineCount,
    profitAfterWaste,
  };
};
export { findWasteSummary, readWasteReport, findWasteAdjustment };
export type { WasteAdjustment, WasteFilters, WasteSummary };
