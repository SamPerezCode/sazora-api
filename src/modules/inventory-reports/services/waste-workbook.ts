import { Workbook } from "exceljs";
import type { WasteReport } from "./waste-report.service";
import { wasteReasonLabels } from "../../inventory-movements/schemas/waste-reason.schema";
const numeric = (value: string | null): number | string | null => {
  if (value === null) return null;
  return value.replace(/[-.]/g, "").replace(/^0+|0+$/g, "").length <= 15
    ? Number(value)
    : value;
};
const buildWasteWorkbook = (report: WasteReport) => {
  const wb = new Workbook();
  wb.creator = "Sazora";
  const summary = wb.addWorksheet("Resumen");
  summary.columns = [{ width: 48 }, { width: 78 }];
  summary.addRows([
    ["Mermas y desperdicios", report.business.name],
    ["Desde", report.period.from],
    ["Hasta", report.period.to],
    ["Zona horaria", report.period.timezone],
    ["Sede", report.scope.location?.name ?? "Todas"],
    ["Artículo (ID)", report.filters.inventoryItemId ?? "Todos"],
    [
      "Motivo",
      report.filters.reasonCode
        ? wasteReasonLabels[report.filters.reasonCode]
        : "Todos",
    ],
    ["Moneda", report.business.currencyCode],
    ["Operaciones", report.summary.movementCount],
    ["Líneas", report.summary.lineCount],
    ["Pérdida al costo", numeric(report.summary.lossCost)],
    ["Pérdida conocida", numeric(report.summary.knownLossCost)],
    ["Líneas sin valorar", report.summary.unvaluedLineCount],
    [
      "Base",
      "Fecha del retiro. Costo conservado en el movimiento; no se utiliza el precio de venta.",
    ],
  ]);
  for (const unit of report.byUnit)
    summary.addRow([
      `Cantidad retirada (${unit.baseUnit})`,
      numeric(unit.quantity),
    ]);
  const items = wb.addWorksheet("Por artículo");
  items.columns = [
    { header: "ID artículo", width: 18 },
    { header: "Artículo", width: 32 },
    { header: "Unidad", width: 18 },
    { header: "Cantidad retirada", width: 22 },
    { header: "Operaciones", width: 18 },
    { header: "Pérdida al costo", width: 24 },
    { header: "Pérdida conocida", width: 24 },
    { header: "Líneas sin valorar", width: 22 },
  ];
  for (const r of report.byItem)
    items.addRow([
      r.inventoryItemId,
      r.inventoryItemName,
      r.baseUnit,
      numeric(r.quantity),
      r.movementCount,
      numeric(r.lossCost),
      numeric(r.knownLossCost),
      r.unvaluedLineCount,
    ]);
  const detail = wb.addWorksheet("Detalle");
  detail.columns = [
    { header: "ID movimiento", width: 20 },
    { header: "ID línea", width: 18 },
    { header: "Fecha local", width: 26 },
    { header: "Sede", width: 28 },
    { header: "Artículo", width: 32 },
    { header: "Unidad", width: 18 },
    { header: "Cantidad retirada", width: 22 },
    { header: "Costo unitario", width: 22 },
    { header: "Pérdida al costo", width: 24 },
    { header: "Motivo", width: 28 },
    { header: "Explicación", width: 50 },
    { header: "Responsable", width: 32 },
    { header: "Referencia", width: 26 },
  ];
  const date = new Intl.DateTimeFormat("es-CO", {
    timeZone: report.business.timezone,
    dateStyle: "short",
    timeStyle: "medium",
  });
  for (const r of report.history.rows)
    detail.addRow([
      r.movementId,
      r.movementLineId,
      date.format(new Date(r.createdAt)),
      r.locationName ?? "Sin sede histórica",
      r.inventoryItemName,
      r.baseUnit,
      numeric(r.quantity),
      numeric(r.unitCost),
      numeric(r.lossCost),
      wasteReasonLabels[r.reasonCode],
      r.reason,
      r.createdByName,
      r.externalReference,
    ]);
  const lastRows = new Map(wb.worksheets.map((s) => [s, s.rowCount]));
  items.addRow([
    "TOTAL GENERAL",
    null,
    null,
    null,
    report.summary.movementCount,
    numeric(report.summary.lossCost),
    numeric(report.summary.knownLossCost),
    report.summary.unvaluedLineCount,
  ]);
  detail.addRow([
    "TOTAL GENERAL",
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    numeric(report.summary.lossCost),
  ]);
  for (const s of wb.worksheets) {
    s.views = [{ state: "frozen", ySplit: 1, showGridLines: false }];
    s.eachRow((row) => {
      row.height = 26;
      for (let c = 1; c <= s.columnCount; c++) {
        const cell = row.getCell(c);
        cell.font = { name: "Calibri", size: 10, color: { argb: "FF26364C" } };
        cell.fill = {
          type: "pattern",
          pattern: "solid",
          fgColor: { argb: row.number % 2 === 0 ? "FFF3F6FB" : "FFFFFFFF" },
        };
        cell.border = {
          top: { style: "thin", color: { argb: "FFCFD8E6" } },
          bottom: { style: "thin", color: { argb: "FFCFD8E6" } },
          left: { style: "thin", color: { argb: "FFCFD8E6" } },
          right: { style: "thin", color: { argb: "FFCFD8E6" } },
        };
        cell.alignment = { vertical: "middle", wrapText: true };
        if (typeof cell.value === "number") cell.numFmt = "#,##0.00####";
        if (row.number === 1) {
          cell.font = {
            name: "Calibri",
            size: 10,
            bold: true,
            color: { argb: "FFFFFFFF" },
          };
          cell.fill = {
            type: "pattern",
            pattern: "solid",
            fgColor: { argb: "FF1E2E54" },
          };
        }
        if (s !== summary && row.number === s.rowCount) {
          cell.font = { name: "Calibri", size: 10, bold: true };
          cell.fill = {
            type: "pattern",
            pattern: "solid",
            fgColor: { argb: "FFE2EAF6" },
          };
        }
      }
    });
    s.getRow(1).height = 42;
    if (s !== summary)
      s.autoFilter = {
        from: { row: 1, column: 1 },
        to: { row: lastRows.get(s)!, column: s.columnCount },
      };
    s.pageSetup = {
      orientation: s === summary ? "portrait" : "landscape",
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0,
      printTitlesRow: "1:1",
    };
  }
  return wb;
};
export { buildWasteWorkbook };
