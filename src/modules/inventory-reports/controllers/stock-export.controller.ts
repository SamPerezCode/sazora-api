import type { RequestHandler } from "express";
import { AppError } from "../../../shared/errors/app-error";
import {
  stockExportQuerySchema,
  getStockExport,
} from "../services/stock-export.service";
import { buildStockWorkbook } from "../services/stock-workbook";
const exportStockController: RequestHandler = async (req, res) => {
  if (!req.auth)
    throw new AppError(
      "Se requiere autenticación",
      401,
      "AUTHENTICATION_REQUIRED",
    );
  const query = stockExportQuerySchema.parse(req.query);
  const report = await getStockExport(req.auth, query);
  const date = report.generatedAt.toISOString().slice(0, 10);
  res.set({
    "Content-Type":
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "Content-Disposition": `attachment; filename="existencias-${query.mode === "all" ? "general" : "filtradas"}-${date}.xlsx"`,
    "Cache-Control": "private, no-store",
  });
  res.send(Buffer.from(await buildStockWorkbook(report).xlsx.writeBuffer()));
};
export { exportStockController };
