import type { RowDataPacket } from "mysql2/promise";
import { databasePool } from "../../../database/pool";
import {
  decimalToScaledBigInt,
  scaledBigIntToDecimal,
} from "../../../shared/math/fixed-decimal";

interface ValueGroup extends RowDataPacket {
  locationId: string;
  locationName: string;
  locationCode: string;
  category: string;
  knownValue: string;
  unknownCount: number;
  itemCount: number;
}
const findInventoryInvestment = async (
  businessId: string,
  locationId?: string,
) => {
  const values = locationId ? [businessId, locationId] : [businessId];
  const [stock] = await databasePool.execute<ValueGroup[]>(
    `SELECT CAST(bl.id AS CHAR) AS locationId,bl.name AS locationName,bl.code AS locationCode,ii.item_type AS category,
    CAST(COALESCE(SUM(CASE WHEN b.valuation_status='VALUED' AND b.inventory_value IS NOT NULL THEN b.inventory_value ELSE 0 END),0) AS CHAR) AS knownValue,
    SUM(b.current_stock<>0 AND (b.valuation_status<>'VALUED' OR b.inventory_value IS NULL)) AS unknownCount,COUNT(*) AS itemCount
    FROM inventory_location_balances b JOIN inventory_items ii ON ii.business_id=b.business_id AND ii.id=b.inventory_item_id
    JOIN business_locations bl ON bl.business_id=b.business_id AND bl.id=b.location_id
    WHERE b.business_id=? ${locationId ? "AND b.location_id=?" : ""} GROUP BY bl.id,bl.name,bl.code,ii.item_type`,
    values,
  );
  const [assets] = await databasePool.execute<ValueGroup[]>(
    `SELECT CAST(bl.id AS CHAR) AS locationId,bl.name AS locationName,bl.code AS locationCode,a.category,
    CAST(COALESCE(SUM(a.acquisition_cost),0) AS CHAR) AS knownValue,SUM(a.acquisition_cost IS NULL) AS unknownCount,COUNT(*) AS itemCount
    FROM inventory_assets a JOIN business_locations bl ON bl.business_id=a.business_id AND bl.id=a.location_id
    WHERE a.business_id=? AND a.status IN ('OPERATIONAL','MAINTENANCE') ${locationId ? "AND a.location_id=?" : ""}
    GROUP BY bl.id,bl.name,bl.code,a.category`,
    values,
  );
  const sum = (rows: ValueGroup[]) =>
    rows.reduce((v, r) => v + decimalToScaledBigInt(r.knownValue, 6), 0n);
  const unknown = (rows: ValueGroup[]) =>
    rows.reduce((v, r) => v + Number(r.unknownCount), 0);
  const count = (rows: ValueGroup[]) =>
    rows.reduce((v, r) => v + Number(r.itemCount), 0);
  const money = (v: bigint) => scaledBigIntToDecimal(v, 6);
  const totals = (s: ValueGroup[], a: ValueGroup[]) => {
    const stockValue = sum(s),
      equipmentValue = sum(a),
      unvaluedStockCount = unknown(s),
      unvaluedAssetCount = unknown(a);
    return {
      stockValue: unvaluedStockCount ? null : money(stockValue),
      knownStockValue: money(stockValue),
      equipmentAcquisitionValue: unvaluedAssetCount
        ? null
        : money(equipmentValue),
      knownEquipmentAcquisitionValue: money(equipmentValue),
      totalRecordedValue:
        unvaluedStockCount || unvaluedAssetCount
          ? null
          : money(stockValue + equipmentValue),
      knownRecordedValue: money(stockValue + equipmentValue),
      isComplete: unvaluedStockCount + unvaluedAssetCount === 0,
      unvaluedStockCount,
      unvaluedAssetCount,
      activeAssetCount: count(a),
    };
  };
  const groups = (rows: ValueGroup[]) =>
    [...new Set(rows.map((r) => r.category))].sort().map((category) => {
      const group = rows.filter((r) => r.category === category);
      return {
        category,
        itemCount: count(group),
        knownValue: money(sum(group)),
        value: unknown(group) ? null : money(sum(group)),
        unvaluedCount: unknown(group),
      };
    });
  const locations = new Map(
    [...stock, ...assets].map((r) => [
      r.locationId,
      { id: r.locationId, name: r.locationName, code: r.locationCode },
    ]),
  );
  return {
    ...totals(stock, assets),
    basis: "CURRENT_STOCK_PLUS_ACTIVE_EQUIPMENT_ACQUISITION" as const,
    byItemType: groups(stock),
    byAssetCategory: groups(assets),
    byLocation: [...locations.values()]
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((location) => ({
        location,
        ...totals(
          stock.filter((r) => r.locationId === location.id),
          assets.filter((r) => r.locationId === location.id),
        ),
      })),
  };
};
export { findInventoryInvestment };
