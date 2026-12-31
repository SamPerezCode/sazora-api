import { Router, type Request } from "express";
import { authenticate } from "../auth/middlewares/authenticate.middleware";
import { authorizePermissions } from "../auth/middlewares/authorize-permissions.middleware";
import { AppError } from "../../shared/errors/app-error";
import {
  getDailyProductionCatalog,
  readDailyProduction,
  saveDailyProduction,
} from "./daily-production.repository";
import {
  dailyProductionQuerySchema,
  saveDailyProductionSchema,
} from "./daily-production.schema";
import { dailyProductionWorkbook } from "./daily-production.workbook";

const authOf = (req: Request) => {
  if (!req.auth)
    throw new AppError(
      "Se requiere autenticación",
      401,
      "AUTHENTICATION_REQUIRED",
    );
  return req.auth;
};
export const dailyProductionRouter = Router();
dailyProductionRouter.use(authenticate);
dailyProductionRouter.get(
  "/catalog",
  authorizePermissions("production.reports.read"),
  async (req, res) => {
    res.json({
      status: "success",
      data: await getDailyProductionCatalog(authOf(req)),
    });
  },
);
dailyProductionRouter.get(
  "/export",
  authorizePermissions("production.reports.read"),
  async (req, res) => {
    const query = dailyProductionQuerySchema.parse(req.query);
    const report = await readDailyProduction(authOf(req), query, true);
    res.set({
      "Content-Type":
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="produccion-diaria-${query.from}-${query.to}.xlsx"`,
      "Cache-Control": "private, no-store",
    });
    res.send(
      Buffer.from(await dailyProductionWorkbook(report).xlsx.writeBuffer()),
    );
  },
);
dailyProductionRouter.get(
  "/",
  authorizePermissions("production.reports.read"),
  async (req, res) => {
    res.set("Cache-Control", "private, no-store").json({
      status: "success",
      data: await readDailyProduction(
        authOf(req),
        dailyProductionQuerySchema.parse(req.query),
      ),
    });
  },
);
dailyProductionRouter.post(
  "/",
  authorizePermissions("production.quick.create"),
  async (req, res) => {
    const result = await saveDailyProduction(
      authOf(req),
      saveDailyProductionSchema.parse(req.body),
    );
    res
      .status(result.replayed ? 200 : 201)
      .json({ status: "success", data: result });
  },
);
