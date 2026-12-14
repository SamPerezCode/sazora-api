// Visual sample only: fictional records, no database, payments or printing.
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { buildSalesReportWorkbook } from "../modules/sales-reports/services/sales-workbook";
import { createSalesPeriod } from "../modules/sales-reports/sales-period";
import { salesReportQuerySchema } from "../modules/sales-reports/schemas/sales-report.schema";

type Data = Parameters<typeof buildSalesReportWorkbook>[2];
type Detail = Data["analysis"]["detail"]["rows"][number];
type Metrics = Data["analysis"]["summary"];
const definitions = [
  {
    id: "1",
    name: "Pan artesanal",
    categoryId: "1",
    category: "Panadería",
    net: 3000,
    tax: 240,
    cost: 1000,
  },
  {
    id: "2",
    name: "Agua",
    categoryId: "2",
    category: "Bebidas",
    net: 2000,
    tax: 160,
    cost: 600,
  },
  {
    id: "3",
    name: "Sándwich",
    categoryId: "3",
    category: "Preparados",
    net: 6000,
    tax: 480,
    cost: 2500,
  },
];
const money = (value: number) => value.toFixed(6);
const raw = [
  { sale: "1", product: "1", quantity: 2, returned: 0 },
  { sale: "1", product: "2", quantity: 1, returned: 0 },
  { sale: "2", product: "3", quantity: 1, returned: 0 },
  { sale: "2", product: "2", quantity: 1, returned: 1 },
  { sale: "3", product: "1", quantity: 1, returned: 0 },
  { sale: "3", product: "2", quantity: 2, returned: 0 },
];
const lines: Detail[] = raw.map((line, index) => {
  const p = definitions.find((p) => p.id === line.product)!;
  const net = p.net * line.quantity;
  const tax = p.tax * line.quantity;
  const effectiveNet = net - p.net * line.returned;
  const cost = p.cost * (line.quantity - line.returned);
  return {
    productId: p.id,
    productName: p.name,
    categoryId: p.categoryId,
    categoryName: p.category,
    saleId: line.sale,
    saleItemId: String(index + 1),
    orderId: String(100 + Number(line.sale)),
    soldAt: `2026-12-13T${14 + Number(line.sale)}:30:00.000Z`,
    locationId: "1",
    locationName: "Sede de demostración",
    serviceType: "TAKEAWAY",
    sourceChannel: "IN_PERSON",
    quantitySold: line.quantity,
    quantityRefunded: line.returned,
    netQuantity: line.quantity - line.returned,
    orderCount: 1,
    averageTicket: money(net + tax),
    salesTotal: money(net + tax),
    discountTotal: money(0),
    taxTotal: money(tax),
    netSalesBeforeRefunds: money(net),
    refundedNetAmount: money(p.net * line.returned),
    refundedTotal: money((p.net + p.tax) * line.returned),
    effectiveNetSales: money(effectiveNet),
    effectiveTotal: money((p.net + p.tax) * (line.quantity - line.returned)),
    costOfGoodsSold: money(cost),
    grossProfit: money(effectiveNet - cost),
    grossMarginPercentage: effectiveNet
      ? (((effectiveNet - cost) * 100) / effectiveNet).toFixed(2)
      : null,
    unknownCostLineCount: 0,
  };
});
const aggregate = (rows: Detail[]): Metrics => {
  const sum = (key: keyof Metrics) =>
    rows.reduce((total, row) => total + Number(row[key]), 0);
  const net = sum("effectiveNetSales"),
    profit = sum("grossProfit");
  const count = new Set(rows.map((r) => r.saleId)).size;
  return {
    quantitySold: sum("quantitySold"),
    quantityRefunded: sum("quantityRefunded"),
    netQuantity: sum("netQuantity"),
    orderCount: count,
    averageTicket: money(sum("salesTotal") / count),
    salesTotal: money(sum("salesTotal")),
    discountTotal: money(sum("discountTotal")),
    taxTotal: money(sum("taxTotal")),
    netSalesBeforeRefunds: money(sum("netSalesBeforeRefunds")),
    refundedNetAmount: money(sum("refundedNetAmount")),
    refundedTotal: money(sum("refundedTotal")),
    effectiveNetSales: money(net),
    effectiveTotal: money(sum("effectiveTotal")),
    costOfGoodsSold: money(sum("costOfGoodsSold")),
    grossProfit: money(profit),
    grossMarginPercentage: net ? ((profit * 100) / net).toFixed(2) : null,
    unknownCostLineCount: 0,
  };
};
const products = definitions
  .map((p) => ({
    ...aggregate(lines.filter((r) => r.productId === p.id)),
    productId: p.id,
    productName: p.name,
    categoryId: p.categoryId,
    categoryName: p.category,
  }))
  .sort((a, b) => b.quantitySold - a.quantitySold);
const pagination = (total: number) => ({
  page: 1,
  pageSize: 20,
  total,
  totalPages: 1,
});
const query = salesReportQuerySchema.parse({
  from: "2026-12-01",
  to: "2026-12-14",
});
const workbook = buildSalesReportWorkbook(
  {
    business: {
      id: "1",
      name: "Sazora demostración (datos ficticios)",
      timezone: "America/Bogota",
      currencyCode: "COP",
    },
    scope: { type: "BUSINESS", location: null },
    period: createSalesPeriod(query.from, query.to, "America/Bogota"),
  },
  query,
  {
    analysis: {
      dateBasis: "SOLD_AT",
      categoryBasis: "SALE_SNAPSHOT",
      refundBasis: "ALL_RECORDED_REFUNDS_OF_SELECTED_SALES",
      filters: { categoryId: null, productId: null, productSort: "QUANTITY" },
      summary: aggregate(lines),
      products: { rows: products, pagination: pagination(products.length) },
      detail: { rows: lines, pagination: pagination(lines.length) },
      filterOptions: { categories: [], products: [] },
    },
    topProducts: products,
  },
);
const run = async () => {
  const output = resolve("outputs/sales-excel-20261214/muestra-ventas.xlsx");
  await mkdir(resolve(output, ".."), { recursive: true });
  await writeFile(output, Buffer.from(await workbook.xlsx.writeBuffer()));
  console.log(`Muestra ficticia generada: ${output}`);
};
void run();
