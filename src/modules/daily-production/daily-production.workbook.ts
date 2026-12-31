import ExcelJS from "exceljs";
import type { readDailyProduction } from "./daily-production.repository";

export const dailyProductionWorkbook = (
  report: Awaited<ReturnType<typeof readDailyProduction>>,
) => {
  const book = new ExcelJS.Workbook();
  book.creator = "Le Mokaï · Producción diaria";
  const summary = book.addWorksheet("Resumen");
  summary.addRows([
    ["Producción diaria · Control de cantidades"],
    ["Desde", report.query.from, "Hasta", report.query.to],
    [
      "Ubicación",
      report.query.locationId ?? "Todas las ubicaciones autorizadas",
    ],
    ["Unidades producidas", report.totals.units],
    ["Productos distintos", report.totals.productCount],
    ["Días registrados", report.totals.dayCount],
    [
      "Registro independiente de ingredientes, existencias y ventas. Los conteos vacíos no significan cero.",
    ],
  ]);
  const detail = book.addWorksheet("Detalle diario");
  detail.addRow([
    "Fecha",
    "Ubicación",
    "Producto",
    "Presentación",
    "Unidades por paquete",
    "Cantidad producida",
    "Unidades producidas",
    "Conteo inicial",
    "Inicial en unidades",
    "Conteo final",
    "Final en unidades",
    "Notas",
    "Versión",
  ]);
  for (const r of report.records)
    detail.addRow([
      r.date,
      r.locationName,
      r.productName,
      r.presentationName ?? "Unidad",
      r.unitsPerPackage,
      r.quantity,
      r.units,
      r.openingQuantity,
      r.openingUnits,
      r.closingQuantity,
      r.closingUnits,
      r.notes,
      r.version,
    ]);
  const products = book.addWorksheet("Por producto");
  products.addRow(["Producto", "Unidades producidas", "Registros diarios"]);
  for (const p of report.byProduct)
    products.addRow([p.productName, p.units, p.days]);
  const periods = book.addWorksheet("Por período");
  periods.addRow(["Período (semanas desde lunes)", "Unidades producidas"]);
  for (const p of report.byPeriod) periods.addRow([p.period, p.units]);
  for (const sheet of book.worksheets) {
    sheet.views = [{ state: "frozen", ySplit: 1 }];
    sheet.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
    sheet.getRow(1).fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: "FF20352B" },
    };
    sheet.columns.forEach((column, i) => {
      column.width = i === 2 ? 35 : 24;
    });
    if (sheet !== summary)
      sheet.autoFilter = {
        from: { row: 1, column: 1 },
        to: { row: 1, column: sheet.columnCount },
      };
  }
  return book;
};
