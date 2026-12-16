import { databasePool } from "../../../database/pool";
import { AppError } from "../../../shared/errors/app-error";
import { findSalesBusinessContext } from "../../sales-reports/repositories/sales-report.repository";
import { createSalesPeriod } from "../../sales-reports/sales-period";
import { wasteReasonLabels } from "../../inventory-movements/schemas/waste-reason.schema";
import type { InventoryWasteQuery } from "../schemas/inventory-report.schema";
import {
  readWasteReport,
  type WasteFilters,
} from "../repositories/waste-report.repository";
import {
  resolveScope,
  validateInventoryItem,
} from "./inventory-report.service";

const getWasteReport = async (
  businessId: string,
  query: InventoryWasteQuery,
  exportAll = false,
) => {
  const [business, scope] = await Promise.all([
    findSalesBusinessContext(businessId),
    resolveScope(businessId, query.locationId),
    validateInventoryItem(businessId, query.inventoryItemId),
  ]);
  if (!business)
    throw new AppError("El negocio no existe", 404, "BUSINESS_NOT_FOUND");
  const period = createSalesPeriod(query.from, query.to, business.timezone);
  const filters: WasteFilters = {
    period,
    ...(query.locationId ? { locationId: query.locationId } : {}),
    ...(query.inventoryItemId
      ? { inventoryItemId: query.inventoryItemId }
      : {}),
    ...(query.reasonCode ? { reasonCode: query.reasonCode } : {}),
  };
  const connection = await databasePool.getConnection();
  try {
    await connection.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
    await connection.query("START TRANSACTION READ ONLY");
    const report = await readWasteReport(
      connection,
      businessId,
      filters,
      query.page,
      query.pageSize,
      exportAll,
    );
    if (exportAll && report.summary.lineCount > 20000)
      throw new AppError(
        "El informe supera 20.000 líneas. Reduce el periodo o aplica más filtros.",
        422,
        "WASTE_EXPORT_LIMIT_EXCEEDED",
      );
    await connection.commit();
    return {
      generatedAt: new Date(),
      business,
      scope,
      period: { from: query.from, to: query.to, timezone: business.timezone },
      dateBasis: "WASTE_RECORDED_AT" as const,
      costBasis: "RECORDED_INVENTORY_COST" as const,
      filters: {
        inventoryItemId: query.inventoryItemId ?? null,
        reasonCode: query.reasonCode ?? null,
      },
      reasonOptions: Object.entries(wasteReasonLabels).map(([code, name]) => ({
        code,
        name,
      })),
      ...report,
    };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
};
export { getWasteReport };
export type WasteReport = Awaited<ReturnType<typeof getWasteReport>>;
