import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import { databasePool } from "../../../database/pool";
import { AppError } from "../../../shared/errors/app-error";
import type {
  SalesReportFilters,
  SalesHistoryItem,
} from "../sales-report.types";
import { buildFinancialSalesWhere } from "./sales-profitability.repository";
import {
  findWasteAdjustment,
  type WasteAdjustment,
} from "../../inventory-reports/repositories/waste-report.repository";

interface Totals {
  quantitySold: number;
  quantityRefunded: number;
  netQuantity: number;
  orderCount: number;
  averageTicket: string;
  salesTotal: string;
  discountTotal: string;
  taxTotal: string;
  netSalesBeforeRefunds: string;
  refundedNetAmount: string;
  refundedTotal: string;
  effectiveNetSales: string;
  effectiveTotal: string;
  costOfGoodsSold: string | null;
  grossProfit: string | null;
  grossMarginPercentage: string | null;
  unknownCostLineCount: number;
}
type Product = Totals & {
  productId: string;
  productName: string;
  categoryId: string | null;
  categoryName: string | null;
};
type Detail = Product & {
  saleId: string;
  saleItemId: string;
  orderId: string;
  soldAt: string;
  locationId: string;
  locationName: string;
  serviceType: string;
  sourceChannel: string;
};
type Breakdown = Totals & {
  key: string;
  name: string;
  code: string;
  servedCustomers: number;
};
type History = SalesHistoryItem & {
  saleId: string;
  soldAt: string;
  effectiveTotal: string;
};
interface ProductSalesAnalysis {
  wasteAdjustment?: WasteAdjustment;
  dateBasis: "SOLD_AT";
  categoryBasis: "SALE_SNAPSHOT";
  refundBasis: "ALL_RECORDED_REFUNDS_OF_SELECTED_SALES";
  filters: {
    categoryId: string | null;
    productId: string | null;
    productSort: "QUANTITY" | "AMOUNT";
  };
  summary: Totals;
  products: { rows: Product[]; pagination: ReturnType<typeof pagination> };
  detail: { rows: Detail[]; pagination: ReturnType<typeof pagination> };
  filterOptions: {
    categories: { id: string; name: string }[];
    products: { id: string; name: string; categoryId: string | null }[];
  };
}

const pagination = (page: number, pageSize: number, total: number) => ({
  page,
  pageSize,
  total,
  totalPages: Math.ceil(total / pageSize),
});
const MAX_ROWS = 20_000;

// Allocate headers BEFORE filtering lines. Cumulative rounding preserves every micro-unit,
// including the remainder, across categories/products. Tips are not product revenue.
const lineQuery = (
  businessId: string,
  filters: SalesReportFilters,
  options = false,
) => {
  const { sql, values } = buildFinancialSalesWhere(businessId, filters);
  const predicates: string[] = [];
  const parameters = [...values];
  if (!options && filters.categoryId) {
    predicates.push("category_id = ?");
    parameters.push(filters.categoryId);
  }
  if (!options && filters.productId) {
    predicates.push("product_id = ?");
    parameters.push(filters.productId);
  }
  return {
    values: parameters,
    cte: `WITH selected_sales AS (
    SELECT s.* FROM sales s JOIN orders o ON o.business_id=s.business_id AND o.id=s.order_id WHERE ${sql}
  ), weighted AS (
    SELECT si.*, s.net_subtotal-s.discount_total AS target_net, s.tax_total AS target_tax,
      SUM(si.line_net_total) OVER(PARTITION BY si.business_id,si.sale_id) AS sum_net,
      SUM(si.line_tax_total) OVER(PARTITION BY si.business_id,si.sale_id) AS sum_tax,
      SUM(si.quantity) OVER(PARTITION BY si.business_id,si.sale_id) AS sum_qty,
      SUM(si.line_net_total) OVER(PARTITION BY si.business_id,si.sale_id ORDER BY si.id ROWS UNBOUNDED PRECEDING) AS cum_net,
      SUM(si.line_tax_total) OVER(PARTITION BY si.business_id,si.sale_id ORDER BY si.id ROWS UNBOUNDED PRECEDING) AS cum_tax,
      SUM(si.quantity) OVER(PARTITION BY si.business_id,si.sale_id ORDER BY si.id ROWS UNBOUNDED PRECEDING) AS cum_qty
    FROM sale_items si JOIN selected_sales s ON s.business_id=si.business_id AND s.id=si.sale_id
  ), allocated AS (
    SELECT w.*,
      CASE WHEN sum_net=0 THEN
        ROUND(target_net*cum_qty/sum_qty,6)-ROUND(target_net*(cum_qty-quantity)/sum_qty,6)
      ELSE ROUND(target_net*cum_net/sum_net,6)-ROUND(target_net*(cum_net-line_net_total)/sum_net,6) END AS allocated_net,
      CASE WHEN sum_tax=0 THEN
        ROUND(target_tax*cum_qty/sum_qty,6)-ROUND(target_tax*(cum_qty-quantity)/sum_qty,6)
      ELSE ROUND(target_tax*cum_tax/sum_tax,6)-ROUND(target_tax*(cum_tax-line_tax_total)/sum_tax,6) END AS allocated_tax
    FROM weighted w
  ), refunds AS (
    SELECT ri.business_id,ri.sale_item_id,SUM(ri.quantity) AS refunded_qty,
      SUM(ri.net_amount) AS refunded_net,SUM(ri.total_amount) AS refunded_total,
      SUM(CASE WHEN ri.restore_inventory=TRUE AND ri.inventory_movement_id IS NOT NULL THEN COALESCE(ri.cost_amount,0) ELSE 0 END) AS restored_cost,
      SUM(CASE WHEN ri.restore_inventory=TRUE AND ri.inventory_movement_id IS NOT NULL AND ri.cost_amount IS NULL THEN 1 ELSE 0 END) AS unknown_restored
    FROM sale_refund_items ri JOIN sale_refunds r ON r.business_id=ri.business_id AND r.id=ri.refund_id
      JOIN selected_sales s ON s.business_id=r.business_id AND s.id=r.sale_id
    GROUP BY ri.business_id,ri.sale_item_id
  ), report_lines AS (
    SELECT a.*, COALESCE(r.refunded_qty,0) AS refunded_qty,COALESCE(r.refunded_net,0) AS refunded_net,
      COALESCE(r.refunded_total,0) AS refunded_total,
      a.cost_total-COALESCE(r.restored_cost,0) AS effective_cost,
      CASE WHEN a.cost_total IS NULL OR r.unknown_restored>0 THEN 1 ELSE 0 END AS unknown_cost
    FROM allocated a LEFT JOIN refunds r ON r.business_id=a.business_id AND r.sale_item_id=a.id
    ${predicates.length ? `WHERE ${predicates.join(" AND ")}` : ""}
  )`,
  };
};

const totalsSql = `
  CAST(COALESCE(SUM(l.quantity),0) AS UNSIGNED) AS quantitySold,
  CAST(COALESCE(SUM(l.refunded_qty),0) AS UNSIGNED) AS quantityRefunded,
  CAST(COALESCE(SUM(l.quantity-l.refunded_qty),0) AS SIGNED) AS netQuantity,
  COUNT(DISTINCT l.sale_id) AS orderCount,
  CAST(COALESCE(ROUND(SUM(l.allocated_net+l.allocated_tax)/NULLIF(COUNT(DISTINCT l.sale_id),0),6),0) AS CHAR) AS averageTicket,
  CAST(COALESCE(SUM(l.allocated_net+l.allocated_tax),0) AS CHAR) AS salesTotal,
  CAST(COALESCE(SUM(l.line_net_total-l.allocated_net),0) AS CHAR) AS discountTotal,
  CAST(COALESCE(SUM(l.allocated_tax),0) AS CHAR) AS taxTotal,
  CAST(COALESCE(SUM(l.allocated_net),0) AS CHAR) AS netSalesBeforeRefunds,
  CAST(COALESCE(SUM(l.refunded_net),0) AS CHAR) AS refundedNetAmount,
  CAST(COALESCE(SUM(l.refunded_total),0) AS CHAR) AS refundedTotal,
  CAST(COALESCE(SUM(l.allocated_net-l.refunded_net),0) AS CHAR) AS effectiveNetSales,
  CAST(COALESCE(SUM(l.allocated_net+l.allocated_tax-l.refunded_total),0) AS CHAR) AS effectiveTotal,
  CAST(CASE WHEN COALESCE(SUM(l.unknown_cost),0)=0 THEN COALESCE(SUM(l.effective_cost),0) END AS CHAR) AS costOfGoodsSold,
  CAST(CASE WHEN COALESCE(SUM(l.unknown_cost),0)=0 THEN COALESCE(SUM(l.allocated_net-l.refunded_net-l.effective_cost),0) END AS CHAR) AS grossProfit,
  CAST(CASE WHEN COALESCE(SUM(l.unknown_cost),0)=0 AND SUM(l.allocated_net-l.refunded_net)>0 THEN
    ROUND(SUM(l.allocated_net-l.refunded_net-l.effective_cost)*100/SUM(l.allocated_net-l.refunded_net),2) END AS CHAR) AS grossMarginPercentage,
  COALESCE(SUM(l.unknown_cost),0) AS unknownCostLineCount`;
const productColumns = `CAST(l.product_id AS CHAR) AS productId,MAX(l.product_name) AS productName,
  CAST(l.category_id AS CHAR) AS categoryId,MAX(l.category_name) AS categoryName`;
const normalize = <T extends Totals>(r: T): T => ({
  ...r,
  quantitySold: Number(r.quantitySold),
  quantityRefunded: Number(r.quantityRefunded),
  netQuantity: Number(r.netQuantity),
  orderCount: Number(r.orderCount),
  unknownCostLineCount: Number(r.unknownCostLineCount),
});

const readProductSales = async (
  businessId: string,
  filters: SalesReportFilters,
  exportAll = false,
) => {
  const connection = await databasePool.getConnection();
  try {
    await connection.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
    await connection.query("START TRANSACTION READ ONLY");
    const result = await readOnConnection(
      connection,
      businessId,
      filters,
      exportAll,
    );
    await connection.commit();
    return result;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
};

const readOnConnection = async (
  connection: PoolConnection,
  businessId: string,
  filters: SalesReportFilters,
  exportAll: boolean,
) => {
  const q = lineQuery(businessId, filters);
  const query = async <T extends object>(
    sql: string,
    parameters: (string | number)[] = [],
  ) => {
    const [rows] = await connection.execute<(T & RowDataPacket)[]>(
      `${q.cte} ${sql}`,
      [...q.values, ...parameters],
    );
    return rows;
  };
  const [total] = await query<Totals>(
    `SELECT ${totalsSql} FROM report_lines l`,
  );
  const [counts] = await query<{
    products: number;
    detail: number;
  }>(`SELECT COUNT(*) AS detail,
    (SELECT COUNT(*) FROM (SELECT product_id,category_id FROM report_lines GROUP BY product_id,category_id) p) AS products FROM report_lines`);
  if (exportAll && Number(counts!.detail) > MAX_ROWS)
    throw new AppError(
      "El informe supera 20.000 líneas. Reduce el periodo o aplica más filtros.",
      422,
      "SALES_EXPORT_LIMIT_EXCEEDED",
    );
  const pp = filters.productPage ?? 1,
    ps = filters.productPageSize ?? 20;
  const sort =
    filters.productSort === "AMOUNT"
      ? "salesTotal+0 DESC"
      : "quantitySold DESC";
  const products = await query<Product>(
    `SELECT ${productColumns},${totalsSql} FROM report_lines l
    GROUP BY l.product_id,l.category_id ORDER BY ${sort},l.product_id,l.category_id LIMIT ? OFFSET ?`,
    [exportAll ? MAX_ROWS : ps, exportAll ? 0 : (pp - 1) * ps],
  );
  const topProducts = await query<Product>(
    `SELECT CAST(l.product_id AS CHAR) AS productId,MAX(l.product_name) AS productName,
      CAST(MAX(l.category_id) AS CHAR) AS categoryId,MAX(l.category_name) AS categoryName,${totalsSql} FROM report_lines l
    GROUP BY l.product_id ORDER BY ${sort},l.product_id LIMIT ?`,
    [filters.topLimit],
  );
  const detail = await query<Detail>(
    `SELECT ${productColumns},${totalsSql},CAST(s.id AS CHAR) AS saleId,
    CAST(l.id AS CHAR) AS saleItemId,CAST(s.order_id AS CHAR) AS orderId,
    DATE_FORMAT(s.sold_at,'%Y-%m-%dT%H:%i:%s.%fZ') AS soldAt,
    CAST(s.location_id AS CHAR) AS locationId,bl.name AS locationName,s.service_type AS serviceType,s.source_channel AS sourceChannel
    FROM report_lines l JOIN selected_sales s ON s.business_id=l.business_id AND s.id=l.sale_id
    JOIN business_locations bl ON bl.business_id=s.business_id AND bl.id=s.location_id
    GROUP BY l.id,l.product_id,l.category_id,s.id,bl.name ORDER BY s.sold_at DESC,s.id DESC,l.id LIMIT ? OFFSET ?`,
    [
      exportAll ? MAX_ROWS : (filters.detailPageSize ?? 20),
      exportAll
        ? 0
        : ((filters.detailPage ?? 1) - 1) * (filters.detailPageSize ?? 20),
    ],
  );
  const breakdowns: Record<string, Breakdown[]> = {};
  for (const [kind, key, name, code] of [
    ["service", "s.service_type", "s.service_type", "s.service_type"],
    ["channel", "s.source_channel", "s.source_channel", "s.source_channel"],
    ["location", "s.location_id", "bl.name", "bl.code"],
  ]) {
    breakdowns[kind!] = (
      await query<Breakdown>(
        `SELECT CAST(${key} AS CHAR) AS \`key\`,MAX(${name}) AS name,MAX(${code}) AS code,${totalsSql},
      (SELECT COALESCE(SUM(o2.customer_count),0) FROM orders o2 WHERE o2.business_id=? AND o2.id IN
        (SELECT s2.order_id FROM selected_sales s2 JOIN report_lines l2 ON l2.business_id=s2.business_id AND l2.sale_id=s2.id WHERE ${key!.replace("s.", "s2.")}=${key})) AS servedCustomers
      FROM report_lines l JOIN selected_sales s ON s.business_id=l.business_id AND s.id=l.sale_id
      JOIN business_locations bl ON bl.business_id=s.business_id AND bl.id=s.location_id GROUP BY ${key} ORDER BY ${key}`,
        [businessId],
      )
    ).map(normalize);
  }
  const history = await query<History>(
    `SELECT CAST(s.id AS CHAR) AS saleId,CAST(o.id AS CHAR) AS orderId,
    DATE_FORMAT(s.sold_at,'%Y-%m-%dT%H:%i:%s.%fZ') AS soldAt,
    CAST(s.location_id AS CHAR) AS locationId,bl.code AS locationCode,bl.name AS locationName,
    s.service_type AS serviceType,s.source_channel AS sourceChannel,
    CAST(o.restaurant_table_id AS CHAR) AS restaurantTableId,rt.code AS restaurantTableCode,rt.name AS restaurantTableName,
    CAST(o.opened_by_membership_id AS CHAR) AS openedByMembershipId,u.full_name AS openedByName,o.customer_count AS customerCount,
    COUNT(*) AS itemCount,SUM(l.quantity) AS unitsSold,
    CAST(SUM(l.allocated_net+l.allocated_tax) AS CHAR) AS salesTotal,
    CAST(SUM(l.allocated_net+l.allocated_tax-l.refunded_total) AS CHAR) AS effectiveTotal,
    o.created_at AS createdAt,o.confirmed_at AS confirmedAt,o.delivered_at AS deliveredAt,o.closed_at AS closedAt
    FROM report_lines l JOIN selected_sales s ON s.business_id=l.business_id AND s.id=l.sale_id
    JOIN orders o ON o.business_id=s.business_id AND o.id=s.order_id
    JOIN business_locations bl ON bl.business_id=s.business_id AND bl.id=s.location_id
    JOIN business_memberships bm ON bm.business_id=o.business_id AND bm.id=o.opened_by_membership_id
    JOIN users u ON u.id=bm.user_id
    LEFT JOIN restaurant_tables rt ON rt.business_id=o.business_id AND rt.id=o.restaurant_table_id
    GROUP BY s.id,o.id,bl.id,bm.id,u.id,rt.id ORDER BY s.sold_at DESC,s.id DESC LIMIT ? OFFSET ?`,
    [
      exportAll ? MAX_ROWS : filters.pageSize,
      exportAll ? 0 : (filters.page - 1) * filters.pageSize,
    ],
  );
  const options = lineQuery(businessId, filters, true);
  const [categories] = await connection.execute<
    (RowDataPacket & { id: string; name: string })[]
  >(
    `${options.cte}
    SELECT CAST(category_id AS CHAR) AS id,COALESCE(MAX(category_name),CONCAT('Categoría ',category_id)) AS name FROM report_lines WHERE category_id IS NOT NULL GROUP BY category_id ORDER BY name`,
    options.values,
  );
  const [catalog] = await connection.execute<
    (RowDataPacket & { id: string; name: string; categoryId: string | null })[]
  >(
    `${options.cte}
    SELECT CAST(product_id AS CHAR) AS id,MAX(product_name) AS name,CAST(category_id AS CHAR) AS categoryId FROM report_lines
    ${filters.categoryId ? "WHERE category_id = ?" : ""} GROUP BY product_id,category_id ORDER BY name,product_id`,
    [...options.values, ...(filters.categoryId ? [filters.categoryId] : [])],
  );
  const analysis: ProductSalesAnalysis = {
    wasteAdjustment: await findWasteAdjustment(
      connection,
      businessId,
      filters,
      total!.grossProfit,
    ),
    dateBasis: "SOLD_AT",
    categoryBasis: "SALE_SNAPSHOT",
    refundBasis: "ALL_RECORDED_REFUNDS_OF_SELECTED_SALES",
    filters: {
      categoryId: filters.categoryId ?? null,
      productId: filters.productId ?? null,
      productSort: filters.productSort ?? "QUANTITY",
    },
    summary: normalize(total!),
    products: {
      rows: products.map(normalize),
      pagination: pagination(pp, ps, Number(counts!.products)),
    },
    detail: {
      rows: detail.map(normalize),
      pagination: pagination(
        filters.detailPage ?? 1,
        filters.detailPageSize ?? 20,
        Number(counts!.detail),
      ),
    },
    filterOptions: { categories, products: catalog },
  };
  return {
    analysis,
    topProducts: topProducts.map(normalize),
    breakdowns,
    history: {
      sales: history.map((r) => ({
        ...r,
        itemCount: Number(r.itemCount),
        unitsSold: Number(r.unitsSold),
      })),
      pagination: pagination(
        filters.page,
        filters.pageSize,
        Number(total!.orderCount),
      ),
    },
  };
};

export { readProductSales };
export type { ProductSalesAnalysis };
