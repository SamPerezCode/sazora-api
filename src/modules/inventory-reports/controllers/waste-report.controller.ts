import type { RequestHandler } from "express";
import { AppError } from "../../../shared/errors/app-error";
import { resolveScopedLocationId } from "../../auth/services/scoped-location.service";
import { inventoryWasteQuerySchema } from "../schemas/inventory-report.schema";
import { getWasteReport } from "../services/waste-report.service";
import { buildWasteWorkbook } from "../services/waste-workbook";
const handleWasteReport =
  (exportAll: boolean): RequestHandler =>
  async (req, res) => {
    const auth = req.auth;
    if (!auth)
      throw new AppError(
        "Se requiere autenticación",
        401,
        "AUTHENTICATION_REQUIRED",
      );
    const query = inventoryWasteQuerySchema.parse(req.query);
    const locationId = resolveScopedLocationId(auth, query.locationId);
    const report = await getWasteReport(
      auth.businessId,
      { ...query, ...(locationId ? { locationId } : {}) },
      exportAll,
    );
    res.set("Cache-Control", "private, no-store");
    if (exportAll) {
      res.set({
        "Content-Type":
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="mermas-${query.from}-a-${query.to}.xlsx"`,
      });
      res
        .status(200)
        .send(Buffer.from(await buildWasteWorkbook(report).xlsx.writeBuffer()));
    } else res.status(200).json({ status: "success", data: report });
  };
export { handleWasteReport };
