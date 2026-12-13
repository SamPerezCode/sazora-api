import { Workbook } from "exceljs";
import { readProductSales } from "../repositories/product-sales-report.repository";
import type { SalesReportQuery } from "../schemas/sales-report.schema";
import { resolveSalesReportContext } from "./sales-report.service";

const amount = (value: string | null): number | string | null => {
  if (value === null) return null;
  const digits = value.replace(/[-.]/g, "").replace(/^0+|0+$/g, "");
  return digits.length <= 15 ? Number(value) : value;
};
const exportSalesReport = async (
  businessId: string,
  query: SalesReportQuery,
): Promise<Buffer> => {
  const { business, scope, period, filters } = await resolveSalesReportContext(
    businessId,
    query,
  );
  const { analysis, topProducts } = await readProductSales(
    businessId,
    filters,
    true,
  );
  const workbook = new Workbook();
  const summary = workbook.addWorksheet("Resumen");
  summary.columns = [{ width: 42 }, { width: 60 }];
  summary.addRows([
    ["Reporte de ventas", business.name],
    ["Desde", period.from],
    ["Hasta", period.to],
    ["Zona horaria", period.timezone],
    ["Moneda", business.currencyCode],
    ["Sede", scope.location?.name ?? "Todas"],
    ["Modalidad", query.serviceType ?? "Todas"],
    ["Canal", query.sourceChannel ?? "Todos"],
    ["Empleado (abierto por ID)", query.openedByMembershipId ?? "Todos"],
    [
      "Categoría",
      query.categoryId
        ? (analysis.filterOptions.categories.find(
            (c) => c.id === query.categoryId,
          )?.name ?? query.categoryId)
        : "Todas",
    ],
    [
      "Producto",
      query.productId
        ? (analysis.filterOptions.products.find((p) => p.id === query.productId)
            ?.name ?? query.productId)
        : "Todos",
    ],
    ["Base del periodo", "Fecha de venta. Excluye ventas anuladas."],
    [
      "Categorías",
      "Categoría conservada al vender; nombres históricos en Detalle.",
    ],
    [
      "Devoluciones",
      "Todas las registradas de las ventas del periodo, incluso posteriores.",
    ],
    ["Importes", "Solo productos filtrados. No incluye propinas."],
    [
      "Orden del ranking",
      query.productSort === "AMOUNT" ? "Importe vendido" : "Unidades vendidas",
    ],
    ["Producto líder", topProducts[0]?.productName ?? "Sin ventas"],
  ]);
  const columns = [
    ["quantitySold", "Unidades vendidas"],
    ["quantityRefunded", "Unidades devueltas"],
    ["netQuantity", "Unidades netas"],
    ["orderCount", "Ventas con el producto"],
    ["salesTotal", "Importe vendido con impuestos"],
    ["discountTotal", "Descuentos sin impuestos"],
    ["taxTotal", "Impuestos"],
    ["netSalesBeforeRefunds", "Venta sin impuestos antes de devoluciones"],
    ["refundedNetAmount", "Devuelto sin impuestos"],
    ["refundedTotal", "Devuelto con impuestos"],
    ["effectiveNetSales", "Venta efectiva sin impuestos"],
    ["effectiveTotal", "Venta efectiva con impuestos"],
    ["costOfGoodsSold", "Costo de productos vendidos"],
    ["grossProfit", "Utilidad bruta"],
    ["grossMarginPercentage", "Margen bruto (%)"],
    ["unknownCostLineCount", "Líneas sin costo conocido"],
  ] as const;
  for (const [key, label] of columns) {
    const value = analysis.summary[key];
    summary
      .addRow([label, typeof value === "number" ? value : amount(value)])
      .getCell(2).numFmt = "#,##0.00####";
  }
  if (analysis.summary.unknownCostLineCount)
    summary.addRow([
      "Cobertura de costos",
      "Costo, utilidad y margen sin calcular donde faltan costos.",
    ]);
  const products = workbook.addWorksheet("Por producto");
  const detail = workbook.addWorksheet("Detalle");
  products.columns = [
    { header: "ID producto", width: 20 },
    { header: "Producto", width: 30 },
    { header: "ID categoría", width: 20 },
    { header: "Categoría al vender", width: 25 },
    ...columns.map(([, label]) => ({
      header: label,
      width: 25,
      style: { numFmt: "#,##0.00####" },
    })),
  ];
  detail.columns = [
    { header: "ID venta", width: 20 },
    { header: "ID pedido", width: 20 },
    { header: "ID línea", width: 20 },
    { header: "Fecha de venta (local)", width: 26 },
    { header: "Sede", width: 30 },
    { header: "Modalidad", width: 20 },
    { header: "Canal", width: 20 },
    ...products.columns.map((c) => ({
      header: c.header ?? "",
      width: c.width ?? 25,
      style: c.style ?? {},
    })),
  ];
  const dateFormat = new Intl.DateTimeFormat("es-CO", {
    timeZone: period.timezone,
    dateStyle: "short",
    timeStyle: "medium",
  });
  const values = (r: (typeof analysis.products.rows)[number]) => [
    r.productId,
    r.productName,
    r.categoryId,
    r.categoryName ??
      (r.categoryId ? `Categoría ${r.categoryId}` : "Sin categoría"),
    ...columns.map(([key]) =>
      typeof r[key] === "number" ? r[key] : amount(r[key]),
    ),
  ];
  for (const r of analysis.products.rows) products.addRow(values(r));
  for (const r of analysis.detail.rows)
    detail.addRow([
      r.saleId,
      r.orderId,
      r.saleItemId,
      dateFormat.format(new Date(r.soldAt)),
      r.locationName,
      r.serviceType,
      r.sourceChannel,
      ...values(r),
    ]);
  for (const sheet of workbook.worksheets) {
    sheet.views = [{ state: "frozen", ySplit: 1, showGridLines: false }];
    sheet.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
    sheet.getRow(1).fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: "FF1E2E54" },
    };
    sheet.getRow(1).height = 42;
    sheet.eachRow((row) =>
      row.eachCell((cell) => {
        cell.alignment = { vertical: "middle", wrapText: true };
      }),
    );
    if (sheet !== summary)
      sheet.autoFilter = {
        from: { row: 1, column: 1 },
        to: { row: sheet.rowCount, column: sheet.columnCount },
      };
    sheet.pageSetup = {
      orientation: sheet === summary ? "portrait" : "landscape",
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0,
      printTitlesRow: "1:1",
    };
  }
  return Buffer.from(await workbook.xlsx.writeBuffer());
};
export { exportSalesReport };
