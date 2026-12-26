import { Workbook } from "exceljs";
import {
  decimalToScaledBigInt as fixed,
  scaledBigIntToDecimal as decimal,
} from "../../../shared/math/fixed-decimal";
import type { getStockExport } from "./stock-export.service";
const types: Record<string, string> = {
  RAW_MATERIAL: "Materia prima",
  SEMI_FINISHED: "Semielaborado",
  FINISHED_GOOD: "Producto terminado",
  RESALE_GOOD: "Reventa",
};
const units: Record<string, string> = {
  GRAM: "Gramo",
  KILOGRAM: "Kilogramo",
  UNIT: "Unidad",
  MILLILITER: "Mililitro",
  LITER: "Litro",
  PACKAGE: "Paquete",
  PORTION: "Porción",
};
const states: Record<string, string> = {
  AVAILABLE: "Disponible",
  LOW_STOCK: "Bajo mínimo",
  OUT_OF_STOCK: "Agotado",
};
const numeric = (s: string | null): number | string | null =>
  s === null
    ? null
    : s.replace(/^-|\./g, "").replace(/^0+/, "").length <= 15
      ? Number(s)
      : s;
const buildStockWorkbook = (
  report: Awaited<ReturnType<typeof getStockExport>>,
) => {
  const w = new Workbook();
  w.creator = "Le Mokaï";
  w.created = report.generatedAt;
  const summary = w.addWorksheet("Resumen");
  summary.columns = [{ width: 36 }, { width: 95 }];
  const known = report.groups.reduce((a, g) => a + fixed(g.knownValue, 6), 0n),
    complete = report.groups.every((g) => g.value !== null);
  const date = new Intl.DateTimeFormat("es-CO", {
    timeZone: report.business.timezone,
    dateStyle: "short",
    timeStyle: "medium",
  });
  summary.addRows([
    ["Existencias de inventario", report.business.name],
    ["Generado", date.format(report.generatedAt)],
    ["Zona horaria", report.business.timezone],
    ["Moneda", report.business.currencyCode],
    [
      "Informe",
      report.query.mode === "all"
        ? "General sin filtros"
        : "Con filtros actuales",
    ],
    ["Ubicación", report.scopeName],
    ["Búsqueda", report.query.search ?? "Todas"],
    ["Tipo", report.query.type ? types[report.query.type] : "Todos"],
    [
      "Estado físico",
      report.query.physical === "negative"
        ? "Saldo negativo"
        : (states[report.query.physical ?? ""] ?? "Todos"),
    ],
    [
      "Valoración",
      report.query.valuation === "unvalued"
        ? "Sin valorar"
        : report.query.valuation === "valued"
          ? "Valorado con existencias"
          : "Todas",
    ],
    [
      "Artículos",
      report.query.activity === "active"
        ? "Activos"
        : report.query.activity === "inactive"
          ? "Inactivos"
          : "Activos e inactivos",
    ],
    [
      "Atención",
      report.query.attention
        ? "Saldos negativos o sin valorar"
        : "Sin restricción",
    ],
    ["Artículos incluidos", report.groups.length],
    [
      "Valor total del inventario",
      complete ? numeric(decimal(known, 6)) : null,
    ],
    ["Valor conocido", numeric(decimal(known, 6))],
    [
      "Valoración completa",
      complete ? "Sí" : "No; hay existencias cuyo costo no está registrado",
    ],
    [
      "Lectura",
      "Existencias consolida cada artículo en las ubicaciones incluidas. Por ubicación conserva el detalle sin duplicar el total.",
    ],
    [
      "Precisión",
      "Cantidades y costos usan sus unidades base. Los números de más de 15 dígitos se conservan como texto para evitar pérdida de precisión en Excel.",
    ],
    [
      "Costos desconocidos",
      "Un costo o valor vacío significa que no está determinado; no equivale a cero. No se suman cantidades de unidades diferentes.",
    ],
  ]);
  const sheet = w.addWorksheet("Existencias");
  const headers = [
    "Artículo",
    "SKU",
    "Tipo",
    "Unidad base",
    "Estado del artículo",
    "Ubicación",
    "Existencia",
    "Mínimo",
    "Costo promedio por unidad base",
    "Valor inventario",
    "Estado físico",
    "Valoración",
  ];
  sheet.columns = headers.map((header, i) => ({
    header,
    width: i === 0 ? 43 : i === 5 ? 38 : i >= 8 ? 27 : 20,
  }));
  const details = w.addWorksheet("Por ubicación");
  details.columns = [
    ...headers.slice(0, 6),
    "Código ubicación",
    ...headers.slice(6),
  ].map((header, i) => ({
    header,
    width: i === 0 ? 43 : i === 5 ? 38 : i >= 9 ? 27 : 20,
  }));
  for (const g of report.groups) {
    const i = g.item;
    sheet.addRow([
      i.name,
      i.sku,
      types[i.itemType] ?? i.itemType,
      units[i.baseUnit] ?? i.baseUnit,
      i.itemActive ? "Activo" : "Inactivo",
      report.query.locationId ? report.scopeName : "Consolidado",
      numeric(g.quantity),
      numeric(g.minimum),
      numeric(g.unitCost),
      numeric(g.value),
      fixed(g.quantity, 3) < 0n ? "Saldo negativo" : states[g.physical],
      g.hasUnvalued
        ? "Sin valorar"
        : g.value === null
          ? "Incompleto"
          : fixed(g.quantity, 3) === 0n
            ? "Sin existencias"
            : "Valorado",
    ]);
    for (const r of g.rows) {
      const q = fixed(r.currentStock ?? "0", 3),
        m = fixed(r.minimumStock ?? "0", 3);
      details.addRow([
        i.name,
        i.sku,
        types[i.itemType] ?? i.itemType,
        units[i.baseUnit] ?? i.baseUnit,
        i.itemActive ? "Activo" : "Inactivo",
        r.locationName,
        r.locationCode,
        numeric(r.currentStock),
        numeric(r.minimumStock),
        numeric(r.averageUnitCost),
        numeric(r.inventoryValue),
        q < 0n
          ? "Saldo negativo"
          : q === 0n
            ? "Agotado"
            : q <= m
              ? "Bajo mínimo"
              : "Disponible",
        q === 0n
          ? "Sin existencias"
          : r.valuationStatus === "UNVALUED"
            ? "Sin valorar"
            : "Valorado",
      ]);
    }
  }
  for (const s of [sheet, details]) {
    s.views = [{ state: "frozen", ySplit: 1, xSplit: 2 }];
    s.autoFilter = {
      from: { row: 1, column: 1 },
      to: { row: Math.max(1, s.rowCount), column: s.columnCount },
    };
    const costStart = s === sheet ? 9 : 10;
    for (let c = costStart - 2; c <= costStart + 1; c++)
      s.getColumn(c).numFmt = c < costStart ? "#,##0.000" : '"$"#,##0.000000';
    s.pageSetup = {
      orientation: "landscape",
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0,
    };
  }
  for (const s of w.worksheets) {
    s.eachRow((row) => {
      row.font = { name: "Calibri", size: 11 };
      row.alignment = { vertical: "middle", wrapText: true };
    });
    s.getRow(1).font = {
      name: "Calibri",
      size: 11,
      bold: true,
      color: { argb: "FF1F2D50" },
    };
    s.getRow(1).fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: "FFE8EEF7" },
    };
    s.getRow(1).height = 34;
  }
  summary.getCell("B14").numFmt = '"$"#,##0.00';
  summary.getCell("B15").numFmt = '"$"#,##0.00';
  return w;
};
export { buildStockWorkbook };
