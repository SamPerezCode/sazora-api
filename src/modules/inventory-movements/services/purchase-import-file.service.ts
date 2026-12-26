import { createHash } from "node:crypto";
import { z } from "zod";
import { loadInventoryImportWorkbook } from "../../inventory-items/services/inventory-import-file.service";
import { AppError } from "../../../shared/errors/app-error";
import {
  decimalToScaledBigInt,
  scaledBigIntToDecimal,
} from "../../../shared/math/fixed-decimal";

const PURCHASE_HEADERS = [
  "SKU",
  "Presentación",
  "Cantidad de presentaciones",
  "Costo bruto total",
  "Descuento total",
  "Costos adicionales",
  "Proveedor",
  "Documento del proveedor",
  "Referencia de compra",
  "Fecha del documento",
  "Notas",
];
const decimal = (scale: number) =>
  z
    .string()
    .regex(
      new RegExp(`^(?:0|[1-9]\\d{0,11})(?:\\.\\d{1,${scale}})?$`),
      "Usa números sin separadores de miles",
    );
const line = z.object({
  sku: z.string().min(1).max(50),
  presentationName: z.string().min(1).max(120),
  presentationQuantity: decimal(3).refine(
    (v) => Number(v) > 0,
    "La cantidad debe ser positiva",
  ),
  grossCost: decimal(6).refine(
    (v) => Number(v) > 0,
    "El costo debe ser positivo",
  ),
  discountAmount: decimal(6),
  additionalCostAmount: decimal(6),
  supplierName: z.string().max(160),
  supplierDocument: z.string().max(80),
  reference: z.string().min(1, "La referencia es obligatoria").max(120),
  documentDate: z.iso.date(),
  notes: z.string().max(500),
});
type PurchaseImportRow = z.infer<typeof line> & {
  rowNumber: number;
  totalCost: string;
};
interface PurchaseImportFile {
  fileHash: string;
  rows: PurchaseImportRow[];
  errors: { row: number; field: string; message: string }[];
}
const parsePurchaseImportFile = async (
  buffer: Buffer,
): Promise<PurchaseImportFile> => {
  let workbook;
  try {
    workbook = await loadInventoryImportWorkbook(buffer);
  } catch {
    throw new AppError(
      "Usa un Excel .xlsx válido de máximo 2 MB",
      400,
      "INVALID_IMPORT_FILE",
    );
  }
  const sheet = workbook.getWorksheet("Compras");
  if (!sheet || sheet.rowCount > 101)
    throw new AppError(
      "La hoja Compras admite hasta 100 líneas",
      400,
      "INVALID_IMPORT_SHEET",
    );
  if (PURCHASE_HEADERS.some((h, i) => sheet.getCell(1, i + 1).value !== h))
    throw new AppError(
      "Conserva los encabezados de la plantilla Compras",
      400,
      "INVALID_IMPORT_HEADERS",
    );
  const rows: PurchaseImportRow[] = [],
    errors: PurchaseImportFile["errors"] = [];
  const seen = new Set<string>();
  let header = "";
  for (let r = 2; r <= sheet.rowCount; r++) {
    const cells = Array.from(
      { length: 11 },
      (_, i) => sheet.getCell(r, i + 1).value,
    );
    if (cells.every((v) => v == null || v === "")) continue;
    try {
      const values = cells.map((v) => {
        if (v == null) return "";
        if (typeof v !== "string" && typeof v !== "number")
          throw Error(
            "Usa valores escritos; no se admiten fórmulas ni enlaces",
          );
        return String(v).trim();
      });
      const [
        sku,
        presentationName,
        presentationQuantity,
        grossCost,
        discountAmount,
        additionalCostAmount,
        supplierName,
        supplierDocument,
        reference,
        documentDate,
        notes,
      ] = values;
      const parsed = line.safeParse({
        sku,
        presentationName,
        presentationQuantity,
        grossCost,
        discountAmount: discountAmount === "" ? "0" : (discountAmount ?? "0"),
        additionalCostAmount:
          additionalCostAmount === "" ? "0" : (additionalCostAmount ?? "0"),
        supplierName,
        supplierDocument,
        reference,
        documentDate,
        notes,
      });
      if (!parsed.success) {
        for (const e of parsed.error.issues)
          errors.push({ row: r, field: e.path.join("."), message: e.message });
        continue;
      }
      const data = parsed.data;
      const signature = JSON.stringify([
        data.supplierName,
        data.supplierDocument,
        data.reference,
        data.documentDate,
      ]);
      if (header && header !== signature)
        throw Error(
          "Cada archivo registra una sola compra: repite proveedor, documento, referencia y fecha en todas las líneas",
        );
      header = signature;
      const key =
        data.sku.toUpperCase() + "|" + data.presentationName.toUpperCase();
      if (seen.has(key))
        throw Error(
          "Artículo y presentación repetidos; agrupa las cantidades en una sola fila",
        );
      seen.add(key);
      const gross = decimalToScaledBigInt(data.grossCost, 6),
        discount = decimalToScaledBigInt(data.discountAmount, 6),
        net =
          gross -
          discount +
          decimalToScaledBigInt(data.additionalCostAmount, 6);
      if (discount > gross || net <= 0n)
        throw Error("Revisa el descuento y el costo neto de la línea");
      rows.push({
        ...data,
        rowNumber: r,
        totalCost: scaledBigIntToDecimal(net, 6),
      });
    } catch (e) {
      errors.push({
        row: r,
        field: "fila",
        message: e instanceof Error ? e.message : "Fila inválida",
      });
    }
  }
  if (!rows.length && !errors.length)
    errors.push({
      row: 2,
      field: "fila",
      message: "Agrega al menos una línea de compra",
    });
  return {
    fileHash: createHash("sha256").update(buffer).digest("hex"),
    rows,
    errors: errors.slice(0, 100),
  };
};
export { parsePurchaseImportFile, PURCHASE_HEADERS };
export type { PurchaseImportFile, PurchaseImportRow };
