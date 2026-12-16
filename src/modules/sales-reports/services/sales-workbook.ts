import { Workbook, type Worksheet } from "exceljs";
import type { readProductSales } from "../repositories/product-sales-report.repository";
import type { SalesReportQuery } from "../schemas/sales-report.schema";
import type { resolveSalesReportContext } from "./sales-report.service";

const amount = (value: string | null): number | string | null => {
  if (value === null) return null;
  const digits = value.replace(/[-.]/g, "").replace(/^0+|0+$/g, "");
  return digits.length <= 15 ? Number(value) : value;
};
const COLORS = {
  navy: "FF1E2E54",
  border: "FFCFD8E6",
  stripe: "FFF3F6FB",
  total: "FFE2EAF6",
  white: "FFFFFFFF",
  text: "FF26364C",
};
const MONEY_FORMAT = "#,##0.00;[Red](#,##0.00)";
const COUNT_FORMAT = "#,##0";
const labels: Record<string, string> = {
  TABLE: "Mesa",
  TAKEAWAY: "Para recoger",
  DELIVERY: "Domicilio",
  IN_PERSON: "Presencial",
  WHATSAPP: "WhatsApp",
  PHONE: "Teléfono",
  PUBLIC_MENU: "Menú público",
};

type WorkbookContext = Pick<
  Awaited<ReturnType<typeof resolveSalesReportContext>>,
  "business" | "scope" | "period"
>;
interface WorkbookData {
  analysis: Awaited<ReturnType<typeof readProductSales>>["analysis"];
  topProducts: readonly { productName: string }[];
}

const buildSalesReportWorkbook = (
  { business, scope, period }: WorkbookContext,
  query: SalesReportQuery,
  { analysis, topProducts }: WorkbookData,
): Workbook => {
  const workbook = new Workbook();
  workbook.creator = "Sazora";
  workbook.calcProperties.fullCalcOnLoad = true;
  const summary = workbook.addWorksheet("Resumen");
  summary.columns = [{ width: 50 }, { width: 80 }];
  summary.addRows([
    ["Reporte de ventas", business.name],
    ["Desde", period.from],
    ["Hasta", period.to],
    ["Zona horaria", period.timezone],
    ["Moneda", business.currencyCode],
    ["Sede", scope.location?.name ?? "Todas"],
    ["Modalidad", query.serviceType ? labels[query.serviceType] : "Todas"],
    ["Canal", query.sourceChannel ? labels[query.sourceChannel] : "Todos"],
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
  const summarySection = summary.addRow(["RESUMEN DE VENTAS", null]).number;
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
  const summaryRows = new Map<string, number>();
  const metricFormat = (key: string) =>
    [
      "quantitySold",
      "quantityRefunded",
      "netQuantity",
      "orderCount",
      "unknownCostLineCount",
    ].includes(key)
      ? COUNT_FORMAT
      : key === "grossMarginPercentage"
        ? '0.00"%"'
        : MONEY_FORMAT;
  for (const [key, label] of columns) {
    const value = analysis.summary[key];
    const row = summary.addRow([
      label,
      typeof value === "number" ? value : amount(value),
    ]);
    row.getCell(2).numFmt = metricFormat(key);
    summaryRows.set(key, row.number);
  }
  if (analysis.summary.unknownCostLineCount)
    summary.addRow([
      "Cobertura de costos",
      "Costo, utilidad y margen sin calcular donde faltan costos.",
    ]);
  if (analysis.wasteAdjustment) {
    const adjustment = analysis.wasteAdjustment;
    summary
      .addRow(["Mermas y desperdicios al costo", amount(adjustment.lossCost)])
      .getCell(2).numFmt = MONEY_FORMAT;
    summary
      .addRow([
        "Resultado después de mermas",
        amount(adjustment.profitAfterWaste),
      ])
      .getCell(2).numFmt = MONEY_FORMAT;
    if (adjustment.status !== "AVAILABLE")
      summary.addRow([
        "Alcance de mermas",
        adjustment.status === "NOT_COMPARABLE"
          ? "No atribuible a filtros de producto, categoría, modalidad, canal o vendedor."
          : "Faltan costos para calcular el resultado completo.",
      ]);
  }
  const products = workbook.addWorksheet("Por producto");
  const detail = workbook.addWorksheet("Detalle");
  products.columns = [
    { header: "ID producto", width: 20 },
    { header: "Producto", width: 30 },
    { header: "ID categoría", width: 20 },
    { header: "Categoría al vender", width: 25 },
    ...columns.map(([key, label]) => ({
      header: label,
      width: 25,
      style: { numFmt: metricFormat(key) },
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
      labels[r.serviceType] ?? r.serviceType,
      labels[r.sourceChannel] ?? r.sourceChannel,
      ...values(r),
    ]);

  const totalRows = new Map<Worksheet, number>();
  const lastDataRows = new Map<Worksheet, number>();
  for (const [sheet, offset] of [
    [products, 4],
    [detail, 11],
  ] as const) {
    const lastDataRow = sheet.rowCount;
    lastDataRows.set(sheet, lastDataRow);
    const total = sheet.addRow(["TOTAL GENERAL"]);
    totalRows.set(sheet, total.number);
    for (const [index, [key]] of columns.entries()) {
      const cell = total.getCell(offset + index + 1);
      const value = analysis.summary[key];
      const result = typeof value === "number" ? value : amount(value);
      const column = sheet.getColumn(offset + index + 1).letter;
      cell.numFmt = metricFormat(key);
      if (result === null) {
        // Missing costs must never become a plausible zero or a partial sum.
        cell.value = null;
      } else if (key === "orderCount" || key === "grossMarginPercentage") {
        // Counts are DISTINCT; a percentage is a weighted global result, not a sum.
        cell.value = { formula: `'Resumen'!B${summaryRows.get(key)!}`, result };
      } else if (
        lastDataRow > 1 &&
        Array.from(
          { length: lastDataRow - 1 },
          (_, i) => sheet.getCell(i + 2, offset + index + 1).value,
        ).every((v) => typeof v === "number")
      ) {
        cell.value = {
          formula: `SUM(${column}2:${column}${lastDataRow})`,
          result,
        };
      } else {
        // Empty reports and amounts beyond Excel's numeric precision retain exact totals.
        cell.value = result;
      }
    }
    const note = sheet.addRow([
      "Total del filtro completo. Las ventas se cuentan una sola vez; el margen corresponde al resultado global." +
        (analysis.summary.unknownCostLineCount
          ? " Costo, utilidad y margen vacíos cuando faltan costos."
          : ""),
    ]);
    sheet.mergeCells(note.number, 1, note.number, sheet.columnCount);
    note.font = {
      name: "Calibri",
      size: 10,
      italic: true,
      color: { argb: COLORS.text },
    };
    note.height = 24;
  }
  for (const sheet of workbook.worksheets) {
    sheet.properties.defaultRowHeight = 20;
    sheet.properties.tabColor = { argb: COLORS.navy };
    sheet.views = [
      {
        state: "frozen",
        ySplit: 1,
        xSplit: sheet === summary ? 0 : 2,
        showGridLines: false,
      },
    ];
    const lastTableRow = totalRows.get(sheet) ?? sheet.rowCount;
    for (let rowIndex = 1; rowIndex <= lastTableRow; rowIndex++) {
      const row = sheet.getRow(rowIndex);
      row.height =
        sheet === summary ? (rowIndex >= 12 && rowIndex <= 15 ? 32 : 24) : 22;
      for (let col = 1; col <= sheet.columnCount; col++) {
        const cell = row.getCell(col);
        cell.font = { name: "Calibri", size: 10, color: { argb: COLORS.text } };
        cell.fill = {
          type: "pattern",
          pattern: "solid",
          fgColor: { argb: rowIndex % 2 === 0 ? COLORS.stripe : COLORS.white },
        };
        cell.border = {
          top: { style: "thin", color: { argb: COLORS.border } },
          bottom: { style: "thin", color: { argb: COLORS.border } },
          left: { style: "thin", color: { argb: COLORS.border } },
          right: { style: "thin", color: { argb: COLORS.border } },
        };
        cell.alignment = {
          vertical: "middle",
          wrapText: true,
          horizontal:
            sheet === summary
              ? rowIndex > summarySection && col === 2
                ? "right"
                : "left"
              : col > (sheet === products ? 4 : 11)
                ? "right"
                : "left",
        };
      }
    }
    sheet.getRow(1).height = 42;
    sheet.getRow(1).eachCell((cell) => {
      cell.font = {
        name: "Calibri",
        size: sheet === summary ? 14 : 10,
        bold: true,
        color: { argb: COLORS.white },
      };
      cell.fill = {
        type: "pattern",
        pattern: "solid",
        fgColor: { argb: COLORS.navy },
      };
      cell.alignment = {
        vertical: "middle",
        horizontal: sheet === summary ? "left" : "center",
        wrapText: true,
      };
    });
    const totalRow = totalRows.get(sheet);
    if (totalRow)
      sheet.getRow(totalRow).eachCell({ includeEmpty: true }, (cell) => {
        cell.font = {
          name: "Calibri",
          size: 10,
          bold: true,
          color: { argb: COLORS.navy },
        };
        cell.fill = {
          type: "pattern",
          pattern: "solid",
          fgColor: { argb: COLORS.total },
        };
        cell.border = {
          ...cell.border,
          top: { style: "medium", color: { argb: COLORS.navy } },
          bottom: { style: "double", color: { argb: COLORS.navy } },
        };
      });
    if (sheet !== summary)
      sheet.autoFilter = {
        from: { row: 1, column: 1 },
        to: { row: lastDataRows.get(sheet)!, column: sheet.columnCount },
      };
    sheet.pageSetup = {
      orientation: sheet === summary ? "portrait" : "landscape",
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0,
      printTitlesRow: "1:1",
      printArea: `A1:${sheet.getColumn(sheet.columnCount).letter}${sheet.rowCount}`,
      margins: {
        left: 0.25,
        right: 0.25,
        top: 0.4,
        bottom: 0.4,
        header: 0.15,
        footer: 0.15,
      },
    };
  }
  summary.getRow(summarySection).eachCell({ includeEmpty: true }, (cell) => {
    cell.font = {
      name: "Calibri",
      size: 10,
      bold: true,
      color: { argb: COLORS.white },
    };
    cell.fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: COLORS.navy },
    };
  });
  for (const key of [
    "salesTotal",
    "effectiveNetSales",
    "effectiveTotal",
    "grossProfit",
  ]) {
    const row = summary.getRow(summaryRows.get(key)!);
    row.eachCell({ includeEmpty: true }, (cell) => {
      cell.font = {
        name: "Calibri",
        size: 10,
        bold: true,
        color: { argb: COLORS.navy },
      };
      cell.fill = {
        type: "pattern",
        pattern: "solid",
        fgColor: { argb: COLORS.total },
      };
    });
  }
  summary.getCell(summaryRows.get("orderCount")!, 1).value =
    "Ventas únicas del filtro";
  return workbook;
};
export { buildSalesReportWorkbook };
