import { Router } from "express";
import { authenticate } from "../auth/middlewares/authenticate.middleware";
import { authorizePermissions } from "../auth/middlewares/authorize-permissions.middleware";
import {
  listAssetsController,
  getAssetController,
  createAssetController,
  updateAssetController,
} from "./controllers/inventory-asset.controller";
const inventoryAssetRouter = Router();
inventoryAssetRouter.use(authenticate);
inventoryAssetRouter.get(
  "/",
  authorizePermissions("inventory.assets.read"),
  listAssetsController,
);
inventoryAssetRouter.get(
  "/:assetId",
  authorizePermissions("inventory.assets.read"),
  getAssetController,
);
inventoryAssetRouter.post(
  "/",
  authorizePermissions("inventory.assets.manage"),
  createAssetController,
);
inventoryAssetRouter.put(
  "/:assetId",
  authorizePermissions("inventory.assets.manage"),
  updateAssetController,
);
export { inventoryAssetRouter };
