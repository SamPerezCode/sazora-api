import type { RowDataPacket } from "mysql2/promise";

import { databasePool } from "../../../database/pool";
import type {
  ProductAvailabilityReason,
  ProductCommercialAvailability,
} from "../product.types";

interface LocationStateRow extends RowDataPacket {
  isSalesLocation: number;
  isActive: number;
}

interface ProductAvailabilityRow extends RowDataPacket {
  productId: string;
  locationId: string;
  productName: string;
  currentPrice: string;
  isInventoryTracked: number;
  maxOrderQuantity: string | null;
  isAvailable: number;
  unavailableReason: ProductAvailabilityReason;
}

type FindProductAvailabilityResult =
  | Readonly<{
      kind: "FOUND";
      products: readonly ProductCommercialAvailability[];
    }>
  | Readonly<{
      kind: "LOCATION_NOT_FOUND";
    }>
  | Readonly<{
      kind: "LOCATION_NOT_SALES_ENABLED";
    }>;

const findProductAvailabilityByLocation = async (
  businessId: string,
  locationId: string,
): Promise<FindProductAvailabilityResult> => {
  const [locationRows] = await databasePool.execute<LocationStateRow[]>(
    `
      SELECT
        is_sales_location AS isSalesLocation,
        is_active AS isActive
      FROM business_locations
      WHERE
        business_id = ?
        AND id = ?
      LIMIT 1
    `,
    [businessId, locationId],
  );

  const location = locationRows[0];

  if (!location?.isActive) {
    return {
      kind: "LOCATION_NOT_FOUND",
    };
  }

  if (!location.isSalesLocation) {
    return {
      kind: "LOCATION_NOT_SALES_ENABLED",
    };
  }

  const [rows] = await databasePool.execute<ProductAvailabilityRow[]>(
    `
      WITH calculated_availability AS (
        SELECT CAST(p.id AS CHAR) AS productId, ? AS locationId,
          p.name AS productName, CAST(p.current_price AS CHAR) AS currentPrice,
          EXISTS (
            SELECT 1 FROM product_inventory_links pil
            WHERE pil.business_id = p.business_id AND pil.product_id = p.id
              AND pil.is_active = TRUE AND pil.auto_deduct = TRUE
          ) AS isInventoryTracked,
          (p.is_active = TRUE AND c.is_active = TRUE AND pa.is_active = TRUE)
            AS catalogAvailable
        FROM products p
        INNER JOIN categories c ON c.business_id = p.business_id AND c.id = p.category_id
        INNER JOIN preparation_areas pa ON pa.business_id = p.business_id AND pa.id = p.preparation_area_id
        WHERE p.business_id = ?
      )
      SELECT
        productId,
        locationId,
        productName,
        currentPrice,
        isInventoryTracked,
        -- This is the order quantity limit, not a stock limit. Sales may oversell.
        CASE WHEN isInventoryTracked THEN '65535' ELSE NULL END AS maxOrderQuantity,
        catalogAvailable AS isAvailable,
        CASE WHEN catalogAvailable = FALSE THEN 'PRODUCT_INACTIVE'
          ELSE NULL END AS unavailableReason
      FROM calculated_availability
      ORDER BY productName ASC, productId ASC
    `,
    [locationId, businessId],
  );

  return {
    kind: "FOUND",
    products: rows.map((row) => ({
      productId: row.productId,
      locationId: row.locationId,
      productName: row.productName,
      currentPrice: row.currentPrice,
      isInventoryTracked: Boolean(row.isInventoryTracked),
      maxOrderQuantity:
        row.maxOrderQuantity === null ? null : Number(row.maxOrderQuantity),
      isAvailable: Boolean(row.isAvailable),
      unavailableReason: row.unavailableReason,
    })),
  };
};

export { findProductAvailabilityByLocation };
export type { FindProductAvailabilityResult };
