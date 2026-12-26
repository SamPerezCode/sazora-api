import { Router } from "express";
import {
  inventoryImportUpload,
  importInventoryTemplateController,
  previewInventoryImportController,
  createInventoryImportController,
} from "./controllers/inventory-import.controller";

import { authenticate } from "../auth/middlewares/authenticate.middleware";
import { authorizePermissions } from "../auth/middlewares/authorize-permissions.middleware";

import {
  listInventoryLocationBalancesController,
  valueInitialInventoryController,
  correctInventoryCostController,
  listInventoryValuationEventsController,
} from "./controllers/inventory-location-balance.controller";

import {
  createPurchasePresentationController,
  listPurchasePresentationsController,
} from "../inventory-movements/controllers/inventory-purchase.controller";

import {
  createInventoryItemController,
  getInventoryItemController,
  listInventoryItemsController,
  updateInventoryItemController,
  updateInventoryItemStatusController,
} from "./controllers/inventory-item.controller";

const inventoryItemRouter = Router();

inventoryItemRouter.get(
  "/import/template",
  authenticate,
  authorizePermissions("inventory.items.manage"),
  importInventoryTemplateController,
);
inventoryItemRouter.post(
  "/import/preview",
  authenticate,
  authorizePermissions("inventory.items.manage", "inventory.purchases.create"),
  inventoryImportUpload,
  previewInventoryImportController,
);
inventoryItemRouter.post(
  "/import",
  authenticate,
  authorizePermissions("inventory.items.manage", "inventory.purchases.create"),
  inventoryImportUpload,
  createInventoryImportController,
);

inventoryItemRouter.get(
  "/",
  authenticate,
  authorizePermissions("inventory.items.read"),
  listInventoryItemsController,
);

inventoryItemRouter.post(
  "/",
  authenticate,
  authorizePermissions("inventory.items.manage"),
  createInventoryItemController,
);

inventoryItemRouter.get(
  "/location-balances",
  authenticate,
  authorizePermissions("inventory.balances.read"),
  listInventoryLocationBalancesController,
);

inventoryItemRouter.put(
  "/:inventoryItemId/locations/:locationId/valuation",
  authenticate,
  authorizePermissions("inventory.valuation.manage"),
  valueInitialInventoryController,
);

inventoryItemRouter.put(
  "/:inventoryItemId/locations/:locationId/cost-correction",
  authenticate,
  authorizePermissions("inventory.valuation.manage"),
  correctInventoryCostController,
);

inventoryItemRouter.get(
  "/:inventoryItemId/locations/:locationId/valuation-events",
  authenticate,
  authorizePermissions("inventory.valuation.manage"),
  listInventoryValuationEventsController,
);

inventoryItemRouter.get(
  "/:inventoryItemId/purchase-presentations",
  authenticate,
  authorizePermissions("inventory.purchases.read"),
  listPurchasePresentationsController,
);

inventoryItemRouter.post(
  "/:inventoryItemId/purchase-presentations",
  authenticate,
  authorizePermissions("inventory.purchases.create"),
  createPurchasePresentationController,
);

/*
 * El detalle completo continúa reservado para quienes administran
 * el catálogo. PRODUCTION utiliza el catálogo reducido del listado.
 */
inventoryItemRouter.get(
  "/:inventoryItemId",
  authenticate,
  authorizePermissions("inventory.items.manage"),
  getInventoryItemController,
);

inventoryItemRouter.patch(
  "/:inventoryItemId",
  authenticate,
  authorizePermissions("inventory.items.manage"),
  updateInventoryItemController,
);

inventoryItemRouter.patch(
  "/:inventoryItemId/status",
  authenticate,
  authorizePermissions("inventory.items.manage"),
  updateInventoryItemStatusController,
);

export { inventoryItemRouter };
