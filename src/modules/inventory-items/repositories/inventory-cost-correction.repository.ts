import { createHash } from "node:crypto";
import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { databasePool } from "../../../database/pool";
import { AppError } from "../../../shared/errors/app-error";
import {
  decimalToScaledBigInt,
  rescaleBigInt,
  scaledBigIntToDecimal,
} from "../../../shared/math/fixed-decimal";
import {
  findInventoryLocationBalance,
  findValuationEventById,
} from "./inventory-location-balance.repository";
import type { InventoryCostCorrectionInput } from "../schemas/inventory-cost-correction.schema";

type BalanceRow = RowDataPacket & {
  quantity: string;
  unitCost: string | null;
  inventoryValue: string | null;
  status: string;
};
type ExistingRow = RowDataPacket & { id: string; requestHash: string };

const correctInventoryCostRecord = async (
  businessId: string,
  membershipId: string,
  locationId: string,
  inventoryItemId: string,
  input: InventoryCostCorrectionInput,
) => {
  const requestHash = createHash("sha256")
    .update(
      JSON.stringify({
        businessId,
        membershipId,
        locationId,
        inventoryItemId,
        input,
      }),
    )
    .digest("hex");
  const connection = await databasePool.getConnection();
  try {
    await connection.beginTransaction();
    // Same lock order as valued inventory movements: location, item, then balance.
    const [locations] = await connection.execute<
      (RowDataPacket & { active: number; inventory: number })[]
    >(
      "SELECT is_active active,is_inventory_location inventory FROM business_locations WHERE business_id=? AND id=? FOR UPDATE",
      [businessId, locationId],
    );
    if (!locations[0])
      throw new AppError("La ubicación no existe", 404, "LOCATION_NOT_FOUND");
    if (!locations[0].active || !locations[0].inventory)
      throw new AppError(
        "La ubicación no está disponible para inventario",
        409,
        "LOCATION_NOT_INVENTORY_ENABLED",
      );
    const [items] = await connection.execute<
      (RowDataPacket & { active: number })[]
    >(
      "SELECT is_active active FROM inventory_items WHERE business_id=? AND id=? FOR UPDATE",
      [businessId, inventoryItemId],
    );
    if (!items[0])
      throw new AppError(
        "El artículo no existe",
        404,
        "INVENTORY_ITEM_NOT_FOUND",
      );

    const [previous] = await connection.execute<ExistingRow[]>(
      "SELECT CAST(id AS CHAR) id,request_hash requestHash FROM inventory_valuation_events WHERE business_id=? AND idempotency_key=? FOR UPDATE",
      [businessId, input.idempotencyKey],
    );
    if (previous[0]) {
      if (previous[0].requestHash !== requestHash)
        throw new AppError(
          "La clave corresponde a otra corrección",
          409,
          "INVENTORY_COST_KEY_CONFLICT",
        );
      const valuationEvent = await findValuationEventById(
        connection,
        businessId,
        previous[0].id,
      );
      await connection.commit();
      return {
        created: false,
        balance: await findInventoryLocationBalance(
          businessId,
          locationId,
          inventoryItemId,
          connection,
        ),
        valuationEvent,
      };
    }
    if (!items[0].active)
      throw new AppError(
        "El artículo está inactivo",
        409,
        "INVENTORY_ITEM_INACTIVE",
      );
    const [rows] = await connection.execute<BalanceRow[]>(
      "SELECT CAST(current_stock AS CHAR) quantity,CAST(average_unit_cost AS CHAR) unitCost,CAST(inventory_value AS CHAR) inventoryValue,valuation_status status FROM inventory_location_balances WHERE business_id=? AND location_id=? AND inventory_item_id=? FOR UPDATE",
      [businessId, locationId, inventoryItemId],
    );
    const balance = rows[0];
    if (!balance)
      throw new AppError(
        "El artículo no tiene saldo en esta ubicación",
        404,
        "INVENTORY_LOCATION_BALANCE_NOT_FOUND",
      );
    if (
      balance.status !== "VALUED" ||
      balance.unitCost === null ||
      balance.inventoryValue === null ||
      decimalToScaledBigInt(balance.quantity, 3) <= 0n
    )
      throw new AppError(
        "La corrección requiere existencias positivas ya valoradas",
        409,
        "INVENTORY_COST_CORRECTION_NOT_AVAILABLE",
      );
    if (
      decimalToScaledBigInt(balance.quantity, 3) !==
        decimalToScaledBigInt(input.expectedQuantity, 3) ||
      decimalToScaledBigInt(balance.unitCost, 6) !==
        decimalToScaledBigInt(input.expectedUnitCost, 6) ||
      decimalToScaledBigInt(balance.inventoryValue, 6) !==
        decimalToScaledBigInt(input.expectedInventoryValue, 6)
    )
      throw new AppError(
        "El saldo o costo cambió. Actualiza y revisa nuevamente la corrección",
        409,
        "INVENTORY_COST_BALANCE_CHANGED",
      );
    if (
      decimalToScaledBigInt(input.unitCost, 6) ===
      decimalToScaledBigInt(balance.unitCost, 6)
    )
      throw new AppError(
        "El nuevo costo coincide con el actual",
        409,
        "INVENTORY_COST_NOT_CHANGED",
      );
    const newValue = rescaleBigInt(
      decimalToScaledBigInt(balance.quantity, 3) *
        decimalToScaledBigInt(input.unitCost, 6),
      9,
      6,
      "HALF_UP",
    );
    if (newValue >= 10n ** 24n)
      throw new AppError(
        "El valor resultante supera el límite permitido",
        400,
        "INVENTORY_COST_VALUE_TOO_LARGE",
      );
    const inventoryValue = scaledBigIntToDecimal(newValue, 6);
    await connection.execute(
      "UPDATE inventory_location_balances SET average_unit_cost=?,inventory_value=? WHERE business_id=? AND location_id=? AND inventory_item_id=?",
      [input.unitCost, inventoryValue, businessId, locationId, inventoryItemId],
    );
    const [inserted] = await connection.execute<ResultSetHeader>(
      `INSERT INTO inventory_valuation_events (business_id,location_id,inventory_item_id,event_type,quantity_snapshot,previous_average_unit_cost,new_average_unit_cost,previous_inventory_value,new_inventory_value,reason,created_by_membership_id,idempotency_key,request_hash)
       VALUES (?,?,?,'COST_CORRECTION',?,?,?,?,?,?,?,?,?)`,
      [
        businessId,
        locationId,
        inventoryItemId,
        balance.quantity,
        balance.unitCost,
        input.unitCost,
        balance.inventoryValue,
        inventoryValue,
        input.reason,
        membershipId,
        input.idempotencyKey,
        requestHash,
      ],
    );
    const valuationEvent = await findValuationEventById(
      connection,
      businessId,
      inserted.insertId.toString(),
    );
    await connection.commit();
    return {
      created: true,
      balance: await findInventoryLocationBalance(
        businessId,
        locationId,
        inventoryItemId,
        connection,
      ),
      valuationEvent,
    };
  } catch (error) {
    await connection.rollback();
    if (
      error &&
      typeof error === "object" &&
      "code" in error &&
      error.code === "ER_DUP_ENTRY"
    )
      throw new AppError(
        "La clave corresponde a otra corrección",
        409,
        "INVENTORY_COST_KEY_CONFLICT",
      );
    throw error;
  } finally {
    connection.release();
  }
};
const findInventoryValuationEvents = async (
  businessId: string,
  locationId: string,
  inventoryItemId: string,
) => {
  if (
    !(await findInventoryLocationBalance(
      businessId,
      locationId,
      inventoryItemId,
    ))
  )
    throw new AppError(
      "El artículo no tiene saldo en esta ubicación",
      404,
      "INVENTORY_LOCATION_BALANCE_NOT_FOUND",
    );
  const [events] = await databasePool.execute<RowDataPacket[]>(
    `SELECT CAST(id AS CHAR) id,CAST(inventory_item_id AS CHAR) inventoryItemId,CAST(location_id AS CHAR) locationId,event_type eventType,
     CAST(quantity_snapshot AS CHAR) quantitySnapshot,CAST(previous_average_unit_cost AS CHAR) previousAverageUnitCost,
     CAST(new_average_unit_cost AS CHAR) newAverageUnitCost,CAST(previous_inventory_value AS CHAR) previousInventoryValue,
     CAST(new_inventory_value AS CHAR) newInventoryValue,reason,CAST(created_by_membership_id AS CHAR) createdByMembershipId,created_at createdAt
     FROM inventory_valuation_events WHERE business_id=? AND location_id=? AND inventory_item_id=? ORDER BY id DESC LIMIT 50`,
    [businessId, locationId, inventoryItemId],
  );
  return events;
};
export { correctInventoryCostRecord, findInventoryValuationEvents };
