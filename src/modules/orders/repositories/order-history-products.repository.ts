import type { RowDataPacket } from "mysql2/promise";
import { databasePool } from "../../../database/pool";

interface HistoryProductRow extends RowDataPacket {
  id: string;
  name: string;
  isActive: number;
}

// Historical products remain searchable even after hiding or deactivating them
// in the menu. Use the same line-status policy as the order list filter.
const findOrderHistoryProducts = async (
  businessId: string,
  locationId?: string,
) => {
  const [rows] = await databasePool.query<HistoryProductRow[]>(
    `SELECT CAST(oi.product_id AS CHAR) id,
      COALESCE(MAX(p.name),MAX(oi.product_name)) name,COALESCE(MAX(p.is_active),0) isActive
     FROM orders o JOIN order_items oi ON oi.business_id=o.business_id AND oi.order_id=o.id
     LEFT JOIN products p ON p.business_id=oi.business_id AND p.id=oi.product_id
     WHERE o.business_id=? AND (oi.status='ACTIVE' OR o.status='CANCELLED')
       ${locationId ? "AND o.location_id=?" : ""}
     GROUP BY oi.product_id ORDER BY name,oi.product_id`,
    [businessId, ...(locationId ? [locationId] : [])],
  );
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    isActive: Boolean(row.isActive),
  }));
};
export { findOrderHistoryProducts };
