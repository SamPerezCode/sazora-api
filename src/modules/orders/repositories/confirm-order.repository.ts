import type {
  PoolConnection,
  ResultSetHeader,
  RowDataPacket,
} from "mysql2/promise";

import { databasePool } from "../../../database/pool";
import type { ProductFulfillmentMode } from "../../products/product.types";
import type { KitchenPreparationStatus } from "../../kitchen-tickets/kitchen-ticket.types";
import type {
  OrderPaymentStatus,
  OrderServiceType,
  OrderStatus,
} from "../order.types";
import { deductOrderInventory } from "./deduct-order-inventory.repository";
import type { KitchenWorkflowMode } from "../../kitchen-settings/kitchen-settings.types";

import { consumeOrderReservations } from "../../inventory-reservatios/repositories/inventory-reservation.repository";
import { reserveOrderItemInventoryOrThrow } from "../../inventory-reservatios/repositories/order-item-reservation.repository";

type OrderStateRow = RowDataPacket & {
  status: OrderStatus;
  serviceType: OrderServiceType;
  paymentStatus: OrderPaymentStatus;
  locationId: string;
};

type VerifiedPaymentBatchRow = RowDataPacket & {
  paidTotal: string;
};

type PaymentAmountMatchRow = RowDataPacket & {
  amountsMatch: number;
};

type KitchenWorkflowRow = RowDataPacket & {
  workflowMode: KitchenWorkflowMode;
};

type OrderItemToConfirmRow = RowDataPacket & {
  id: string;
  productId: string;
  quantity: number;
  preparationAreaId: string;
  fulfillmentMode: ProductFulfillmentMode;
  preparationAreaIsActive: number;
};

type CreatedKitchenTicket = Readonly<{
  id: string;
  preparationAreaId: string;
  currentVersion: number;
  orderItemIds: readonly string[];
}>;

type ConfirmOrderResult =
  | Readonly<{
      kind: "CONFIRMED";
      kitchenTickets: readonly CreatedKitchenTicket[];
      inventoryChanged: boolean;
    }>
  | Readonly<{
      kind: "ORDER_NOT_FOUND";
    }>
  | Readonly<{
      kind: "ORDER_NOT_OPEN";
    }>
  | Readonly<{
      kind: "ORDER_PAYMENT_REQUIRED";
    }>
  | Readonly<{
      kind: "ORDER_PAYMENT_TOTAL_MISMATCH";
    }>
  | Readonly<{
      kind: "ORDER_HAS_NO_ITEMS";
    }>
  | Readonly<{
      kind: "PREPARATION_AREA_INACTIVE";
    }>
  | Readonly<{
      kind: "INVENTORY_ITEM_NOT_AVAILABLE";
      inventoryItemId: string;
    }>
  | Readonly<{
      kind: "INSUFFICIENT_INVENTORY_STOCK";
      inventoryItemId: string;
      availableQuantity: string;
      requestedQuantity: string;
    }>
  | Readonly<{
      kind: "UNVALUED_INVENTORY_STOCK";
      inventoryItemId: string;
    }>
  | Readonly<{
      kind: "INVENTORY_LOCATION_NOT_AVAILABLE";
      locationId: string;
    }>;

const confirmOrder = async (
  businessId: string,
  membershipId: string,
  orderId: string,
  onConfirmed?: (
    db: PoolConnection,
    tickets: readonly CreatedKitchenTicket[],
    workflow: KitchenWorkflowMode,
  ) => Promise<void>,
): Promise<ConfirmOrderResult> => {
  const connection = await databasePool.getConnection();

  try {
    await connection.beginTransaction();

    const [orderRows] = await connection.execute<OrderStateRow[]>(
      `
        SELECT
          status,
          service_type AS serviceType,
          payment_status AS paymentStatus,
          CAST(location_id AS CHAR) AS locationId
        FROM orders
        WHERE
          business_id = ?
          AND id = ?
        LIMIT 1
        FOR UPDATE
      `,
      [businessId, orderId],
    );
    const order = orderRows[0];

    if (!order) {
      await connection.rollback();

      return {
        kind: "ORDER_NOT_FOUND",
      };
    }

    if (order.status !== "OPEN") {
      await connection.rollback();

      return {
        kind: "ORDER_NOT_OPEN",
      };
    }

    if (order.serviceType !== "TABLE" && order.paymentStatus !== "VERIFIED") {
      await connection.rollback();

      return {
        kind: "ORDER_PAYMENT_REQUIRED",
      };
    }

    if (order.serviceType !== "TABLE") {
      const [paymentBatchRows] = await connection.execute<
        VerifiedPaymentBatchRow[]
      >(
        `
        SELECT
          CAST(paid_total AS CHAR) AS paidTotal
        FROM order_payment_batches
        WHERE
          business_id = ?
          AND order_id = ?
          AND status = 'VERIFIED'
        LIMIT 1
        FOR UPDATE
      `,
        [businessId, orderId],
      );

      const paymentBatch = paymentBatchRows[0];

      if (!paymentBatch) {
        await connection.rollback();

        return {
          kind: "ORDER_PAYMENT_TOTAL_MISMATCH",
        };
      }

      const [amountMatchRows] = await connection.execute<
        PaymentAmountMatchRow[]
      >(
        `
        SELECT
          (
            ROUND(
              COALESCE(
                SUM(
                  CASE
                    WHEN status = 'ACTIVE'
                      THEN quantity * unit_price
                    ELSE 0
                  END
                ),
                0
              ),
              2
            ) = CAST(? AS DECIMAL(18, 2))
          ) AS amountsMatch
        FROM order_items
        WHERE
          business_id = ?
          AND order_id = ?
      `,
        [paymentBatch.paidTotal, businessId, orderId],
      );

      if (!amountMatchRows[0]?.amountsMatch) {
        await connection.rollback();

        return {
          kind: "ORDER_PAYMENT_TOTAL_MISMATCH",
        };
      }
    }

    const [workflowRows] = await connection.execute<KitchenWorkflowRow[]>(
      `
    SELECT
      COALESCE(
        lks.workflow_mode,
        'PRINT_AND_SCREEN'
      ) AS workflowMode
    FROM business_locations AS bl
    LEFT JOIN location_kitchen_settings AS lks
      ON lks.business_id = bl.business_id
      AND lks.location_id = bl.id
    WHERE
      bl.business_id = ?
      AND bl.id = ?
      AND bl.is_active = TRUE
      AND bl.is_sales_location = TRUE
    LIMIT 1
  `,
      [businessId, order.locationId],
    );

    const workflowMode = workflowRows[0]?.workflowMode ?? "PRINT_AND_SCREEN";

    const [orderItemRows] = await connection.execute<OrderItemToConfirmRow[]>(
      `
          SELECT
          CAST(oi.id AS CHAR) AS id,
          CAST(oi.product_id AS CHAR) AS productId,
          oi.quantity,
          CAST(oi.preparation_area_id AS CHAR) AS preparationAreaId,
          oi.fulfillment_mode AS fulfillmentMode,
          pa.is_active AS preparationAreaIsActive
          FROM order_items AS oi
          INNER JOIN preparation_areas AS pa
            ON pa.business_id = oi.business_id
            AND pa.id = oi.preparation_area_id
          WHERE
            oi.business_id = ?
            AND oi.order_id = ?
            AND oi.status = 'ACTIVE'
          ORDER BY oi.id ASC
          FOR UPDATE
        `,
      [businessId, orderId],
    );

    if (orderItemRows.length === 0) {
      await connection.rollback();

      return {
        kind: "ORDER_HAS_NO_ITEMS",
      };
    }

    if (orderItemRows.some((orderItem) => !orderItem.preparationAreaIsActive)) {
      await connection.rollback();

      return {
        kind: "PREPARATION_AREA_INACTIVE",
      };
    }

    for (const orderItem of orderItemRows) {
      await reserveOrderItemInventoryOrThrow(connection, businessId, {
        locationId: order.locationId,
        orderId,
        orderItemId: orderItem.id,
        productId: orderItem.productId,
        orderQuantity: orderItem.quantity,
        expiresAt: null,
      });
    }

    const inventoryResult = await deductOrderInventory(
      connection,
      businessId,
      membershipId,
      orderId,
      order.locationId,
    );

    if (inventoryResult.kind === "INVENTORY_ITEM_NOT_AVAILABLE") {
      await connection.rollback();

      return {
        kind: "INVENTORY_ITEM_NOT_AVAILABLE",
        inventoryItemId: inventoryResult.inventoryItemId,
      };
    }

    if (inventoryResult.kind === "INSUFFICIENT_INVENTORY_STOCK") {
      await connection.rollback();

      return {
        kind: "INSUFFICIENT_INVENTORY_STOCK",
        inventoryItemId: inventoryResult.inventoryItemId,
        availableQuantity: inventoryResult.availableQuantity,
        requestedQuantity: inventoryResult.requestedQuantity,
      };
    }

    if (inventoryResult.kind === "UNVALUED_INVENTORY_STOCK") {
      await connection.rollback();

      return {
        kind: "UNVALUED_INVENTORY_STOCK",
        inventoryItemId: inventoryResult.inventoryItemId,
      };
    }

    if (inventoryResult.kind === "INVENTORY_LOCATION_NOT_AVAILABLE") {
      await connection.rollback();

      return {
        kind: "INVENTORY_LOCATION_NOT_AVAILABLE",
        locationId: inventoryResult.locationId,
      };
    }

    await consumeOrderReservations(connection, businessId, orderId);

    const itemsByPreparationArea = new Map<string, OrderItemToConfirmRow[]>();

    for (const orderItem of orderItemRows) {
      const currentItems =
        itemsByPreparationArea.get(orderItem.preparationAreaId) ?? [];

      currentItems.push(orderItem);

      itemsByPreparationArea.set(orderItem.preparationAreaId, currentItems);
    }

    const kitchenTickets: CreatedKitchenTicket[] = [];

    for (const [preparationAreaId, orderItems] of itemsByPreparationArea) {
      const [ticketInsertResult] = await connection.execute<ResultSetHeader>(
        `
            INSERT INTO kitchen_tickets (
              business_id,
              order_id,
              preparation_area_id,
              created_by_membership_id,
              last_modified_by_membership_id
            )
            VALUES (?, ?, ?, ?, ?)
          `,
        [businessId, orderId, preparationAreaId, membershipId, membershipId],
      );

      const kitchenTicketId = ticketInsertResult.insertId.toString();

      for (const orderItem of orderItems) {
        const initialStatus: KitchenPreparationStatus =
          orderItem.fulfillmentMode === "READY_TO_SERVE" ? "READY" : "PENDING";

        const [ticketItemInsertResult] =
          await connection.execute<ResultSetHeader>(
            `
              INSERT INTO kitchen_ticket_items (
                business_id,
                kitchen_ticket_id,
                order_item_id,
                order_id,
                preparation_area_id,
                preparation_status,
                last_changed_by_membership_id,
                ready_at
              )
              VALUES (
                ?,
                ?,
                ?,
                ?,
                ?,
                ?,
                ?,
                CASE
                  WHEN ? = 'READY'
                    THEN CURRENT_TIMESTAMP(3)
                  ELSE NULL
                END
              )
            `,
            [
              businessId,
              kitchenTicketId,
              orderItem.id,
              orderId,
              preparationAreaId,
              initialStatus,
              membershipId,
              initialStatus,
            ],
          );

        const kitchenTicketItemId = ticketItemInsertResult.insertId.toString();

        await connection.execute<ResultSetHeader>(
          `
            INSERT INTO kitchen_item_status_history (
              business_id,
              kitchen_ticket_item_id,
              changed_by_membership_id,
              previous_status,
              new_status,
              reason
            )
            VALUES (?, ?, ?, NULL, ?, NULL)
          `,
          [businessId, kitchenTicketItemId, membershipId, initialStatus],
        );
      }

      kitchenTickets.push({
        id: kitchenTicketId,
        preparationAreaId,
        currentVersion: 1,
        orderItemIds: orderItems.map((orderItem) => orderItem.id),
      });
    }

    await connection.execute<ResultSetHeader>(
      `
        UPDATE orders
        SET
          status = 'CONFIRMED',
          kitchen_workflow_mode = ?,
          confirmed_at = CURRENT_TIMESTAMP(3)
        WHERE
          business_id = ?
          AND id = ?
      `,
      [workflowMode, businessId, orderId],
    );

    await connection.execute<ResultSetHeader>(
      `
        INSERT INTO order_status_history (
          business_id,
          order_id,
          changed_by_membership_id,
          previous_status,
          new_status,
          reason
        )
        VALUES (?, ?, ?, 'OPEN', 'CONFIRMED', NULL)
      `,
      [businessId, orderId, membershipId],
    );

    if (onConfirmed)
      await onConfirmed(connection, kitchenTickets, workflowMode);
    await connection.commit();

    return {
      kind: "CONFIRMED",
      kitchenTickets,
      inventoryChanged: inventoryResult.kind === "DEDUCTED",
    };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
};

export { confirmOrder };

export type { ConfirmOrderResult, CreatedKitchenTicket };
