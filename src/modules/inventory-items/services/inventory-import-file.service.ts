import { createHash } from "node:crypto";
import { Workbook, type CellValue } from "exceljs";
import JSZip from "jszip";
import { posix } from "node:path";
import { z } from "zod";
import { AppError } from "../../../shared/errors/app-error";
import {
  decimalToScaledBigInt,
  scaledBigIntToDecimal,
} from "../../../shared/math/fixed-decimal";

const IMPORT_HEADERS = [
  "SKU",
  "Nombre",
  "Tipo",
  "Unidad base",
  "Presentación",
  "Contenido por presentación",
  "Cantidad de presentaciones",
  "Costo total",
  "Stock mínimo",
  "Referencia",
];
const typeMap = {
  "Materia prima": "RAW_MATERIAL",
  Semielaborado: "SEMI_FINISHED",
  "Producto terminado": "FINISHED_GOOD",
  Reventa: "RESALE_GOOD",
} as const;
const unitMap = {
  Gramo: "GRAM",
  Kilogramo: "KILOGRAM",
  Mililitro: "MILLILITER",
  Litro: "LITER",
  Unidad: "UNIT",
  Porción: "PORTION",
  Paquete: "PACKAGE",
} as const;
const decimal = (scale: number) =>
  z
    .string()
    .regex(
      new RegExp(`^(?:0|[1-9]\\d{0,11})(?:\\.\\d{1,${scale}})?$`),
      `Usa un número no negativo, sin separadores de miles y con máximo ${scale} decimales`,
    );
const rowSchema = z.object({
  sku: z
    .string()
    .min(1, "El SKU es obligatorio")
    .max(50, "El SKU admite máximo 50 caracteres")
    .regex(
      /^[A-Za-z0-9][A-Za-z0-9._-]*$/,
      "Usa letras, números, guiones o puntos en el SKU",
    ),
  name: z
    .string()
    .min(1, "El nombre es obligatorio")
    .max(150, "El nombre admite máximo 150 caracteres"),
  itemType: z.enum(
    ["RAW_MATERIAL", "SEMI_FINISHED", "FINISHED_GOOD", "RESALE_GOOD"],
    { error: "Elige un tipo de artículo de las opciones de la plantilla" },
  ),
  baseUnit: z.enum(
    ["GRAM", "KILOGRAM", "MILLILITER", "LITER", "UNIT", "PORTION", "PACKAGE"],
    { error: "Elige una unidad base de las opciones de la plantilla" },
  ),
  presentationName: z
    .string()
    .min(1, "La presentación es obligatoria")
    .max(120, "La presentación admite máximo 120 caracteres"),
  conversionFactor: decimal(6).refine(
    (v) => Number(v) > 0,
    "El contenido debe ser mayor que cero",
  ),
  presentationQuantity: decimal(3),
  totalCost: decimal(6),
  minimumStock: decimal(3),
  reference: z.string().max(250, "La referencia admite máximo 250 caracteres"),
});
type InventoryImportRow = z.infer<typeof rowSchema> & {
  rowNumber: number;
  openingQuantity: string;
  unitCost: string | null;
};
interface InventoryImportIssue {
  row: number;
  field: string;
  message: string;
}
interface InventoryImportFile {
  fileHash: string;
  rows: InventoryImportRow[];
  errors: InventoryImportIssue[];
}

// Inspect ZIP directory before decompression. No files are extracted to disk.
const validateArchive = (buffer: Buffer): void => {
  if (buffer.length > 2 * 1024 * 1024 || buffer.readUInt32LE(0) !== 0x04034b50)
    throw new AppError(
      "Selecciona un archivo .xlsx de máximo 2 MB",
      400,
      "INVALID_IMPORT_FILE",
    );
  let end = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 65557); i--)
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      end = i;
      break;
    }
  if (end < 0)
    throw new AppError(
      "El archivo Excel está incompleto",
      400,
      "INVALID_IMPORT_FILE",
    );
  const entries = buffer.readUInt16LE(end + 10);
  let position = buffer.readUInt32LE(end + 16),
    size = 0;
  if (entries > 1000)
    throw new AppError(
      "El archivo Excel contiene demasiados elementos",
      400,
      "INVALID_IMPORT_FILE",
    );
  for (let i = 0; i < entries; i++) {
    if (
      position + 46 > buffer.length ||
      buffer.readUInt32LE(position) !== 0x02014b50
    )
      throw new AppError(
        "El archivo Excel no es válido",
        400,
        "INVALID_IMPORT_FILE",
      );
    size += buffer.readUInt32LE(position + 24);
    const nameLength = buffer.readUInt16LE(position + 28);
    const name = buffer.toString(
      "utf8",
      position + 46,
      position + 46 + nameLength,
    );
    if (
      size > 20 * 1024 * 1024 ||
      /vbaProject|externalLinks/i.test(name) ||
      buffer.readUInt16LE(position + 8) & 1
    )
      throw new AppError(
        "El archivo excede los límites o contiene macros o vínculos externos",
        400,
        "INVALID_IMPORT_FILE",
      );
    position +=
      46 +
      nameLength +
      buffer.readUInt16LE(position + 30) +
      buffer.readUInt16LE(position + 32);
  }
};
const cellText = (value: CellValue): string => {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  throw new Error(
    "Usa texto o números escritos como valores; no fórmulas ni vínculos",
  );
};
const loadInventoryImportWorkbook = async (
  buffer: Buffer,
): Promise<Workbook> => {
  if (buffer.length < 22)
    throw new AppError(
      "El archivo no es un Excel válido",
      400,
      "INVALID_IMPORT_FILE",
    );
  validateArchive(buffer);
  // OOXML permits a prefix on spreadsheet elements. ExcelJS expects unprefixed
  // names; normalize its read buffer only, preserving the uploaded/downloaded file.
  const zip = await JSZip.loadAsync(buffer);
  let normalized = false;
  for (const name of Object.keys(zip.files).filter(
    (name) => name.endsWith(".xml") || name.endsWith(".rels"),
  )) {
    const entry = zip.file(name);
    if (!entry) continue;
    const xml = await entry.async("string");
    if (/<!DOCTYPE|<!ENTITY/i.test(xml))
      throw new AppError(
        "El Excel contiene XML no admitido",
        400,
        "INVALID_IMPORT_FILE",
      );
    const prefixes = [
      ...xml.matchAll(
        /xmlns:([\w.-]+)=["']http:\/\/schemas\.openxmlformats\.org\/spreadsheetml\/2006\/main["']/g,
      ),
    ].map((match) => match[1]);
    let text = xml.replace(
      /(<\/?)([\w.-]+):/g,
      (tag: string, start: string, prefix: string) =>
        prefixes.includes(prefix) ? start : tag,
    );
    if (name.endsWith(".rels")) {
      const base = name
        .replace(/_rels\/[^/]+\.rels$/, "")
        .replace(/^_rels\/\.rels$/, "");
      text = text.replace(
        /\bTarget="\/(xl\/[^"]+)"/g,
        (_attribute, target: string) =>
          `Target="${posix.relative(base, target)}"`,
      );
    }
    if (text !== xml) {
      zip.file(name, text);
      normalized = true;
    }
  }
  const workbook = new Workbook();
  await workbook.xlsx.load(
    (normalized
      ? await zip.generateAsync({ type: "nodebuffer", compression: "STORE" })
      : buffer) as never,
  );
  return workbook;
};
const parseInventoryImportFile = async (
  buffer: Buffer,
): Promise<InventoryImportFile> => {
  if (buffer.length < 22)
    throw new AppError(
      "El archivo no es un Excel válido",
      400,
      "INVALID_IMPORT_FILE",
    );
  validateArchive(buffer);
  let workbook: Workbook;
  try {
    workbook = await loadInventoryImportWorkbook(buffer);
  } catch {
    throw new AppError(
      "No fue posible leer el Excel. Usa la plantilla descargable",
      400,
      "INVALID_IMPORT_FILE",
    );
  }
  const sheet = workbook.getWorksheet("Articulos");
  if (!sheet || sheet.rowCount > 501)
    throw new AppError(
      "La hoja Articulos debe contener entre 1 y 500 artículos",
      400,
      "INVALID_IMPORT_SHEET",
    );
  if (
    IMPORT_HEADERS.some(
      (label, index) => sheet.getCell(1, index + 1).value !== label,
    )
  )
    throw new AppError(
      "Los encabezados no coinciden. Descarga la plantilla y conserva la primera fila",
      400,
      "INVALID_IMPORT_HEADERS",
    );
  const errors: InventoryImportIssue[] = [],
    rows: InventoryImportRow[] = [];
  const seen = new Set<string>();
  for (let number = 2; number <= sheet.rowCount; number++) {
    const cells = Array.from(
      { length: 10 },
      (_, index) => sheet.getCell(number, index + 1).value,
    );
    if (
      cells.every(
        (value) => value === null || value === undefined || value === "",
      )
    )
      continue;
    try {
      const [
        sku = "",
        name = "",
        type = "",
        unit = "",
        presentationName = "",
        conversionFactor = "",
        presentationQuantity = "",
        totalCost = "",
        minimumStock = "",
        reference = "",
      ] = cells.map(cellText);
      const input = rowSchema.safeParse({
        sku,
        name,
        itemType: typeMap[type as keyof typeof typeMap] ?? type,
        baseUnit: unitMap[unit as keyof typeof unitMap] ?? unit,
        presentationName,
        conversionFactor,
        presentationQuantity,
        totalCost,
        minimumStock: minimumStock || "0",
        reference,
      });
      if (!input.success) {
        for (const issue of input.error.issues)
          errors.push({
            row: number,
            field: issue.path.join("."),
            message: issue.message,
          });
        continue;
      }
      const data = input.data;
      const quantityProduct =
        decimalToScaledBigInt(data.conversionFactor, 6) *
        decimalToScaledBigInt(data.presentationQuantity, 3);
      if (quantityProduct % 1000000n)
        throw Error(
          "La cantidad resultante necesita más de tres decimales en la unidad base",
        );
      const quantity = quantityProduct / 1000000n;
      if (quantity >= 10n ** 15n)
        throw Error("La cantidad resultante es demasiado grande");
      const value = decimalToScaledBigInt(data.totalCost, 6);
      if ((quantity === 0n) !== (value === 0n))
        throw Error(
          "Si la cantidad es cero el costo debe ser cero; con existencias el costo total debe ser mayor que cero",
        );
      const cost = quantity ? (value * 1000n + quantity / 2n) / quantity : null;
      if (cost !== null && (cost === 0n || cost >= 10n ** 24n))
        throw Error(
          "El costo unitario calculado está fuera del rango permitido",
        );
      const key = data.sku.toUpperCase();
      if (seen.has(key)) throw Error("SKU repetido dentro del archivo");
      seen.add(key);
      rows.push({
        ...data,
        rowNumber: number,
        openingQuantity: scaledBigIntToDecimal(quantity, 3),
        unitCost: cost === null ? null : scaledBigIntToDecimal(cost, 6),
      });
    } catch (error) {
      errors.push({
        row: number,
        field: "fila",
        message: error instanceof Error ? error.message : "Fila inválida",
      });
    }
    if (errors.length >= 100) break;
  }
  if (!rows.length && !errors.length)
    errors.push({
      row: 2,
      field: "fila",
      message: "Agrega al menos un artículo en la hoja Articulos",
    });
  return {
    fileHash: createHash("sha256").update(buffer).digest("hex"),
    rows,
    errors: errors.slice(0, 100),
  };
};
export {
  IMPORT_HEADERS,
  parseInventoryImportFile,
  loadInventoryImportWorkbook,
};
export type { InventoryImportRow, InventoryImportIssue, InventoryImportFile };
