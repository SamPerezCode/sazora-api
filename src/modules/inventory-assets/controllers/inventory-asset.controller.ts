import type { RequestHandler } from "express";
import { AppError } from "../../../shared/errors/app-error";
import {
  getAssets,
  getAsset,
  createAsset,
  updateAsset,
} from "../services/inventory-asset.service";
import {
  inventoryAssetListSchema,
  inventoryAssetParamsSchema,
  createInventoryAssetSchema,
  updateInventoryAssetSchema,
} from "../schemas/inventory-asset.schema";
const authOf = (req: Parameters<RequestHandler>[0]) => {
  if (!req.auth)
    throw new AppError(
      "Se requiere autenticación",
      401,
      "AUTHENTICATION_REQUIRED",
    );
  return req.auth;
};
const listAssetsController: RequestHandler = async (req, res) =>
  res.json({
    status: "success",
    data: await getAssets(
      authOf(req),
      inventoryAssetListSchema.parse(req.query),
    ),
  });
const getAssetController: RequestHandler = async (req, res) =>
  res.json({
    status: "success",
    data: await getAsset(
      authOf(req),
      inventoryAssetParamsSchema.parse(req.params).assetId,
    ),
  });
const createAssetController: RequestHandler = async (req, res) => {
  const result = await createAsset(
    authOf(req),
    createInventoryAssetSchema.parse(req.body),
  );
  res
    .status(result.created ? 201 : 200)
    .json({ status: "success", data: result });
};
const updateAssetController: RequestHandler = async (req, res) =>
  res.json({
    status: "success",
    data: await updateAsset(
      authOf(req),
      inventoryAssetParamsSchema.parse(req.params).assetId,
      updateInventoryAssetSchema.parse(req.body),
    ),
  });
export {
  listAssetsController,
  getAssetController,
  createAssetController,
  updateAssetController,
};
