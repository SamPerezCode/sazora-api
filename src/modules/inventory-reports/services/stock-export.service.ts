import { z } from "zod";
import type { RowDataPacket } from "mysql2/promise";
import { databasePool } from "../../../database/pool";
import { AppError } from "../../../shared/errors/app-error";
import type { AuthenticatedSession } from "../../auth/auth.types";
import { findLocationById } from "../../locations/repositories/location.repository";
import { findSalesBusinessContext } from "../../sales-reports/repositories/sales-report.repository";
import {
  decimalToScaledBigInt as fixed,
  scaledBigIntToDecimal as decimal,
} from "../../../shared/math/fixed-decimal";

const stockExportQuerySchema = z
  .object({
    mode: z.enum(["all", "filtered"]).default("filtered"),
    locationId: z
      .string()
      .regex(/^[1-9]\d*$/)
      .optional(),
    search: z.string().trim().max(150).optional(),
    type: z
      .enum(["RAW_MATERIAL", "SEMI_FINISHED", "FINISHED_GOOD", "RESALE_GOOD"])
      .optional(),
    physical: z
      .enum(["AVAILABLE", "LOW_STOCK", "OUT_OF_STOCK", "negative"])
      .optional(),
    valuation: z.enum(["valued", "unvalued"]).optional(),
    activity: z.enum(["active", "inactive"]).optional(),
    attention: z
      .enum(["true", "false"])
      .transform((v) => v === "true")
      .optional(),
  })
  .strict();
type StockExportQuery = z.infer<typeof stockExportQuerySchema>;
interface StockRow extends RowDataPacket {
  itemId: string;
  sku: string | null;
  name: string;
  itemType: string;
  baseUnit: string;
  itemActive: number;
  locationId: string | null;
  locationCode: string | null;
  locationName: string | null;
  locationActive: number | null;
  currentStock: string | null;
  minimumStock: string | null;
  averageUnitCost: string | null;
  inventoryValue: string | null;
  valuationStatus: "VALUED" | "UNVALUED" | null;
}
interface StockGroup {
  item: StockRow;
  rows: StockRow[];
  quantity: string;
  minimum: string;
  knownValue: string;
  value: string | null;
  unitCost: string | null;
  physical: string;
  hasUnvalued: boolean;
}
const key = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase("es")
    .trim();
const unvalued = (r: StockRow) =>
  r.valuationStatus === "UNVALUED" && fixed(r.currentStock ?? "0", 3) !== 0n;
const physical = (r: StockRow) => {
  const q = fixed(r.currentStock ?? "0", 3);
  return q <= 0n
    ? "OUT_OF_STOCK"
    : q <= fixed(r.minimumStock ?? "0", 3)
      ? "LOW_STOCK"
      : "AVAILABLE";
};
const getStockExport = async (
  auth: AuthenticatedSession,
  input: StockExportQuery,
) => {
  const query: StockExportQuery =
    input.mode === "all" ? { mode: "all" } : input;
  let ids: string[] | null = null;
  let scopeName = "Todas las ubicaciones";
  if (query.locationId) {
    if (
      !auth.locationAccess.hasGlobalAccess &&
      !auth.locationAccess.locations.some((l) => l.id === query.locationId)
    )
      throw new AppError(
        "No tienes acceso a esta ubicación",
        403,
        "LOCATION_ACCESS_DENIED",
      );
    const l = await findLocationById(auth.businessId, query.locationId);
    if (!l)
      throw new AppError("La ubicación no existe", 404, "LOCATION_NOT_FOUND");
    if (!l.isInventoryLocation)
      throw new AppError(
        "La ubicación no administra inventario",
        409,
        "LOCATION_NOT_INVENTORY_ENABLED",
      );
    if (!auth.locationAccess.hasGlobalAccess && !l.isActive)
      throw new AppError(
        "La ubicación está inactiva",
        409,
        "LOCATION_INACTIVE",
      );
    ids = [l.id];
    scopeName = l.name + " · " + l.code;
  } else if (!auth.locationAccess.hasGlobalAccess) {
    const locations = await Promise.all(
      auth.locationAccess.locations.map((l) =>
        findLocationById(auth.businessId, l.id),
      ),
    );
    ids = locations
      .filter((l) => l?.isActive && l.isInventoryLocation)
      .map((l) => l!.id);
    if (!ids.length)
      throw new AppError(
        "No tienes ubicaciones de inventario autorizadas",
        403,
        "LOCATION_ACCESS_DENIED",
      );
    scopeName = "Todas mis ubicaciones autorizadas";
  }
  const business = await findSalesBusinessContext(auth.businessId);
  if (!business)
    throw new AppError(
      "El negocio no está disponible",
      404,
      "BUSINESS_NOT_FOUND",
    );
  const locationCondition = ids
    ? " AND b.location_id IN(" + ids.map(() => "?").join(",") + ")"
    : "";
  const [rows] = await databasePool.query<StockRow[]>(
    `SELECT CAST(i.id AS CHAR) itemId,i.sku,i.name,i.item_type itemType,i.base_unit baseUnit,i.is_active itemActive,
 CAST(l.id AS CHAR) locationId,l.code locationCode,l.name locationName,l.is_active locationActive,
 CAST(b.current_stock AS CHAR) currentStock,CAST(b.minimum_stock AS CHAR) minimumStock,CAST(b.average_unit_cost AS CHAR) averageUnitCost,CAST(b.inventory_value AS CHAR) inventoryValue,b.valuation_status valuationStatus
 FROM inventory_items i LEFT JOIN inventory_location_balances b ON b.business_id=i.business_id AND b.inventory_item_id=i.id ${locationCondition}
 LEFT JOIN business_locations l ON l.business_id=b.business_id AND l.id=b.location_id WHERE i.business_id=? ORDER BY i.name,i.id,l.name,l.id`,
    [...(ids ?? []), auth.businessId],
  );
  const byItem = new Map<string, StockRow[]>();
  for (const row of rows)
    byItem.set(row.itemId, [...(byItem.get(row.itemId) ?? []), row]);
  const groups: StockGroup[] = [];
  for (const all of byItem.values()) {
    const item = all[0]!;
    const details = all.filter((r) => r.locationId !== null);
    if (
      (query.locationId || !auth.locationAccess.hasGlobalAccess) &&
      !details.length
    )
      continue;
    const q = details.reduce((a, r) => a + fixed(r.currentStock ?? "0", 3), 0n),
      m = details.reduce((a, r) => a + fixed(r.minimumStock ?? "0", 3), 0n),
      value = details.reduce(
        (a, r) => a + fixed(r.inventoryValue ?? "0", 6),
        0n,
      );
    const hasUnvalued = details.some(unvalued);
    const complete =
      !hasUnvalued &&
      details.every(
        (r) =>
          fixed(r.currentStock ?? "0", 3) === 0n || r.inventoryValue !== null,
      );
    if (
      query.search &&
      !key(item.name + " " + (item.sku ?? "")).includes(key(query.search))
    )
      continue;
    if (query.type && query.type !== item.itemType) continue;
    if (
      query.activity &&
      Boolean(item.itemActive) !== (query.activity === "active")
    )
      continue;
    if (
      query.attention &&
      !details.some((r) => unvalued(r) || fixed(r.currentStock ?? "0", 3) < 0n)
    )
      continue;
    if (
      query.physical &&
      !details.some((r) =>
        query.physical === "negative"
          ? fixed(r.currentStock ?? "0", 3) < 0n
          : physical(r) === query.physical,
      )
    )
      continue;
    if (
      query.valuation &&
      (query.valuation === "unvalued"
        ? !hasUnvalued
        : !details.some(
            (r) => !unvalued(r) && fixed(r.currentStock ?? "0", 3) !== 0n,
          ))
    )
      continue;
    groups.push({
      item,
      rows: details,
      quantity: decimal(q, 3),
      minimum: decimal(m, 3),
      knownValue: decimal(value, 6),
      value: complete ? decimal(value, 6) : null,
      unitCost:
        complete && q > 0n
          ? decimal(
              (value < 0n ? -1n : 1n) *
                (((value < 0n ? -value : value) * 1000n + q / 2n) / q),
              6,
            )
          : null,
      physical: q <= 0n ? "OUT_OF_STOCK" : q < m ? "LOW_STOCK" : "AVAILABLE",
      hasUnvalued,
    });
  }
  return { generatedAt: new Date(), business, query, scopeName, groups };
};
export { stockExportQuerySchema, getStockExport };
export type { StockExportQuery, StockGroup, StockRow };
