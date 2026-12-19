import {
  correctInventoryCostRecord,
  findInventoryValuationEvents,
} from "../repositories/inventory-cost-correction.repository";
import { inventoryCostCorrectionSchema } from "../schemas/inventory-cost-correction.schema";
import type { InventoryCostCorrectionInput } from "../schemas/inventory-cost-correction.schema";

const correctInventoryCost = (
  businessId: string,
  membershipId: string,
  locationId: string,
  inventoryItemId: string,
  input: InventoryCostCorrectionInput,
) =>
  correctInventoryCostRecord(
    businessId,
    membershipId,
    locationId,
    inventoryItemId,
    inventoryCostCorrectionSchema.parse(input),
  );

const listInventoryValuationEvents = (
  businessId: string,
  locationId: string,
  inventoryItemId: string,
) => findInventoryValuationEvents(businessId, locationId, inventoryItemId);

export { correctInventoryCost, listInventoryValuationEvents };
