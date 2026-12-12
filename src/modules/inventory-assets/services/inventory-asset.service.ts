import type { z } from "zod";
import { AppError } from "../../../shared/errors/app-error";
import type { AuthenticatedSession } from "../../auth/auth.types";
import { findLocationById } from "../../locations/repositories/location.repository";
import {
  readAsset,
  listAssets,
  saveAsset,
  readAssetEvents,
} from "../repositories/inventory-asset.repository";
import type {
  createInventoryAssetSchema,
  updateInventoryAssetSchema,
  inventoryAssetListSchema,
} from "../schemas/inventory-asset.schema";
import { emitInventoryChanged } from "../../../realtime/realtime.events";

const assertAssetLocation = async (
  auth: AuthenticatedSession,
  locationId: string,
  write = false,
) => {
  if (
    !auth.locationAccess.hasGlobalAccess &&
    !auth.locationAccess.locations.some((l) => l.id === locationId)
  )
    throw new AppError(
      "No tienes acceso a la ubicación del equipo",
      403,
      "LOCATION_ACCESS_DENIED",
    );
  const location = await findLocationById(auth.businessId, locationId);
  if (!location)
    throw new AppError("La ubicación no existe", 404, "LOCATION_NOT_FOUND");
  if (!location.isInventoryLocation || (write && !location.isActive))
    throw new AppError(
      "La ubicación no está disponible para inventario",
      409,
      "INVENTORY_ASSET_LOCATION_UNAVAILABLE",
    );
};
const getAsset = async (auth: AuthenticatedSession, assetId: string) => {
  const asset = await readAsset(auth.businessId, assetId);
  if (!asset)
    throw new AppError("El equipo no existe", 404, "INVENTORY_ASSET_NOT_FOUND");
  await assertAssetLocation(auth, asset.locationId);
  return { asset, events: await readAssetEvents(auth.businessId, assetId) };
};
const getAssets = async (
  auth: AuthenticatedSession,
  input: z.infer<typeof inventoryAssetListSchema>,
) => {
  const locationId =
    input.locationId ??
    (auth.locationAccess.hasGlobalAccess
      ? undefined
      : (auth.locationAccess.defaultLocationId ?? undefined));
  if (!locationId && !auth.locationAccess.hasGlobalAccess)
    throw new AppError(
      "Selecciona una ubicación",
      400,
      "INVENTORY_LOCATION_REQUIRED",
    );
  if (locationId) await assertAssetLocation(auth, locationId);
  return listAssets(auth.businessId, {
    ...input,
    ...(locationId ? { locationId } : {}),
  });
};
const createAsset = async (
  auth: AuthenticatedSession,
  input: z.infer<typeof createInventoryAssetSchema>,
) => {
  await assertAssetLocation(auth, input.locationId, true);
  const result = await saveAsset(auth.businessId, auth.membershipId, input);
  await assertAssetLocation(auth, result.asset.locationId);
  if (result.created) emitInventoryChanged(auth.businessId);
  return result;
};
const updateAsset = async (
  auth: AuthenticatedSession,
  assetId: string,
  input: z.infer<typeof updateInventoryAssetSchema>,
) => {
  await getAsset(auth, assetId);
  await assertAssetLocation(auth, input.locationId, true);
  const result = await saveAsset(
    auth.businessId,
    auth.membershipId,
    input,
    assetId,
    (asset) => assertAssetLocation(auth, asset.locationId),
  );
  emitInventoryChanged(auth.businessId);
  return result;
};
export { getAssets, getAsset, createAsset, updateAsset };
