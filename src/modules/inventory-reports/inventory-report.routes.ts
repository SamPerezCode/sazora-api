import { Router } from "express";
import { handleWasteReport } from "./controllers/waste-report.controller";
import { exportStockController } from "./controllers/stock-export.controller";

import { authenticate } from "../auth/middlewares/authenticate.middleware";
import { authorizePermissions } from "../auth/middlewares/authorize-permissions.middleware";

import {
  getInventoryKardexController,
  getInventoryPurchaseReportController,
  getInventoryReconciliationController,
  getInventorySummaryController,
  getUnvaluedInventoryController,
} from "./controllers/inventory-report.controller";

const inventoryReportRouter = Router();
inventoryReportRouter.get(
  "/stock/export",
  authenticate,
  authorizePermissions("inventory.reports.read"),
  exportStockController,
);
inventoryReportRouter.get(
  "/waste/export",
  authenticate,
  authorizePermissions("inventory.reports.read"),
  handleWasteReport(true),
);
inventoryReportRouter.get(
  "/waste",
  authenticate,
  authorizePermissions("inventory.reports.read"),
  handleWasteReport(false),
);

inventoryReportRouter.get(
  "/summary",
  authenticate,
  authorizePermissions("inventory.reports.read"),
  getInventorySummaryController,
);

inventoryReportRouter.get(
  "/unvalued",
  authenticate,
  authorizePermissions("inventory.reports.read"),
  getUnvaluedInventoryController,
);

inventoryReportRouter.get(
  "/kardex",
  authenticate,
  authorizePermissions("inventory.reports.read"),
  getInventoryKardexController,
);

inventoryReportRouter.get(
  "/purchases",
  authenticate,
  authorizePermissions("inventory.reports.read"),
  getInventoryPurchaseReportController,
);

inventoryReportRouter.get(
  "/reconciliation",
  authenticate,
  authorizePermissions("inventory.reconciliation.read"),
  getInventoryReconciliationController,
);

export { inventoryReportRouter };
