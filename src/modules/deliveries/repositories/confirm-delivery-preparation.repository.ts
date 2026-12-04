import type { RowDataPacket, ResultSetHeader } from "mysql2/promise";

import { databasePool } from "../../../database/pool";
import { AppError } from "../../../shared/errors/app-error";
import type { AuthenticatedSession } from "../../auth/auth.types";
import type { KitchenPreparationStatus } from "../../kitchen-tickets/kitchen-ticket.types";
import type { DeliveryStatus } from "../delivery.types";

type OrderRow = RowDataPacket & {
  id: string;
  locationId: string;
  serviceType: string;
  status: string;
  paymentStatus: string;
  kitchenWorkflowMode: string | null;
};

type DeliveryRow = RowDataPacket & {
  id: string;
  orderId: string;
  requestId: string;
  publicCode: string;
  requestStatus: string;
  requestServiceType: string;
  requestOrderId: string | null;
  requestLocationId: string;
  status: DeliveryStatus;
  deliveryMode: "INTERNAL" | "EXTERNAL" | null;
  assignedDriverMembershipId: string | null;
  externalProviderName: string | null;
};

type PreparationItemRow = RowDataPacket & {
  orderItemId: string;
  kitchenTicketId: string | null;
  kitchenTicketItemId: string | null;
  preparationStatus: KitchenPreparationStatus | null;
  readyAt: Date | null;
  quantity: number;
};

type ConfirmDeliveryPreparationResult = Readonly<{
  delivery: DeliveryRow;
  orderId: string;
  orderStatus: "CONFIRMED";
  kitchenWorkflowMode: "PRINT_ONLY";
  preparationStatus: "READY";
  alreadyReady: boolean;
  readyAt: Date;
  items: readonly Readonly<{
    kitchenTicketId: string;
    kitchenTicketItemId: string;
    orderItemId: string;
    preparationStatus: "READY";
    readyAt: Date;
  }>[];
  changedItemIds: readonly string[];
}>;

// Lock the order before its delivery/items, as cancellation and payment refund do.
// In particular a second confirmation must read the first one's committed READYs.
const confirmDeliveryPreparation = async (
  auth: AuthenticatedSession,
  deliveryId: string,
): Promise<ConfirmDeliveryPreparationResult> => {
  const connection = await databasePool.getConnection();
  try {
    await connection.beginTransaction();
    const [contexts] = await connection.execute<
      (RowDataPacket & { orderId: string })[]
    >(
      `SELECT CAST(order_id AS CHAR) AS orderId FROM public_order_deliveries
       WHERE business_id = ? AND id = ? LIMIT 1`,
      [auth.businessId, deliveryId],
    );
    const context = contexts[0];
    if (!context) {
      throw new AppError("El domicilio no existe", 404, "DELIVERY_NOT_FOUND");
    }

    const [orders] = await connection.execute<OrderRow[]>(
      `SELECT CAST(id AS CHAR) AS id, CAST(location_id AS CHAR) AS locationId,
              service_type AS serviceType, status, payment_status AS paymentStatus,
              kitchen_workflow_mode AS kitchenWorkflowMode
       FROM orders WHERE business_id = ? AND id = ? LIMIT 1 FOR UPDATE`,
      [auth.businessId, context.orderId],
    );
    const order = orders[0];
    if (!order) {
      throw new AppError("La orden no existe", 404, "ORDER_NOT_FOUND");
    }
    if (
      !auth.locationAccess.hasGlobalAccess &&
      !auth.locationAccess.locations.some(
        (location) => location.id === order.locationId,
      )
    ) {
      throw new AppError(
        "No tienes acceso a la ubicación de esta orden",
        403,
        "LOCATION_ACCESS_DENIED",
      );
    }
    if (order.serviceType !== "DELIVERY") {
      throw new AppError(
        "La orden no es un domicilio",
        409,
        "ORDER_NOT_DELIVERY",
      );
    }
    if (order.kitchenWorkflowMode !== "PRINT_ONLY") {
      throw new AppError(
        "La preparación debe completarse desde Cocina",
        409,
        "ORDER_REQUIRES_KITCHEN_SCREEN",
      );
    }
    if (order.status !== "CONFIRMED") {
      throw new AppError(
        "La orden debe estar confirmada",
        409,
        "ORDER_NOT_CONFIRMED",
      );
    }
    if (order.paymentStatus !== "VERIFIED") {
      throw new AppError(
        "La orden requiere un pago verificado",
        409,
        "ORDER_PAYMENT_REQUIRED",
      );
    }

    const [deliveries] = await connection.execute<DeliveryRow[]>(
      `SELECT CAST(pod.id AS CHAR) AS id, CAST(pod.order_id AS CHAR) AS orderId,
              CAST(por.id AS CHAR) AS requestId, por.public_code AS publicCode,
              por.status AS requestStatus, por.service_type AS requestServiceType,
              CAST(por.order_id AS CHAR) AS requestOrderId,
              CAST(por.location_id AS CHAR) AS requestLocationId,
              pod.status, pod.delivery_mode AS deliveryMode,
              CAST(pod.assigned_driver_membership_id AS CHAR) AS assignedDriverMembershipId,
              pod.external_provider_name AS externalProviderName
       FROM public_order_deliveries AS pod
       INNER JOIN public_order_requests AS por
         ON por.business_id = pod.business_id AND por.id = pod.public_order_request_id
       WHERE pod.business_id = ? AND pod.id = ? LIMIT 1 FOR UPDATE`,
      [auth.businessId, deliveryId],
    );
    const delivery = deliveries[0];
    if (
      delivery?.orderId !== order.id ||
      delivery.requestOrderId !== order.id ||
      delivery.requestLocationId !== order.locationId ||
      delivery.requestStatus !== "ACCEPTED" ||
      delivery.requestServiceType !== "DELIVERY"
    ) {
      throw new AppError(
        "La solicitud, orden y domicilio no están vinculados correctamente",
        409,
        "DELIVERY_CONTEXT_INVALID",
      );
    }
    if (
      delivery.status !== "PENDING_ASSIGNMENT" &&
      delivery.status !== "ASSIGNED"
    ) {
      throw new AppError(
        "La preparación solo puede confirmarse antes de recoger",
        409,
        "INVALID_DELIVERY_TRANSITION",
      );
    }

    // LEFT JOIN detects missing/cancelled tickets for ACTIVE order items instead
    // of silently declaring a partially represented order ready.
    const [items] = await connection.execute<PreparationItemRow[]>(
      `
        SELECT
          CAST(oi.id AS CHAR) AS orderItemId,
          oi.quantity,
          CAST(kt.id AS CHAR) AS kitchenTicketId,
          CAST(kti.id AS CHAR) AS kitchenTicketItemId,
          kti.preparation_status AS preparationStatus,
          kti.ready_at AS readyAt
        FROM order_items AS oi
        LEFT JOIN kitchen_ticket_items AS kti
          ON kti.business_id = oi.business_id
          AND kti.order_item_id = oi.id
          AND kti.order_id = oi.order_id
          AND kti.preparation_area_id = oi.preparation_area_id
        LEFT JOIN kitchen_tickets AS kt
          ON kt.business_id = kti.business_id
          AND kt.id = kti.kitchen_ticket_id
          AND kt.order_id = oi.order_id
          AND kt.preparation_area_id = oi.preparation_area_id
        WHERE
          oi.business_id = ?
          AND oi.order_id = ?
          AND oi.status = 'ACTIVE'
        ORDER BY oi.id
        FOR UPDATE
      `,
      [auth.businessId, order.id],
    );
    if (items.length === 0) {
      throw new AppError(
        "La orden no tiene productos activos",
        409,
        "ORDER_HAS_NO_ITEMS",
      );
    }
    if (
      items.some(
        (item) =>
          !item.kitchenTicketId ||
          !item.kitchenTicketItemId ||
          !Number.isInteger(item.quantity) ||
          item.quantity <= 0 ||
          !["PENDING", "IN_PREPARATION", "READY"].includes(
            item.preparationStatus ?? "",
          ) ||
          (item.preparationStatus === "READY" && !item.readyAt),
      )
    ) {
      throw new AppError(
        "Los productos activos requieren comandas vigentes y estados compatibles",
        409,
        "DELIVERY_PREPARATION_ITEMS_INVALID",
      );
    }

    const changedItems = items.filter(
      (item) => item.preparationStatus !== "READY",
    );
    const confirmedAt = new Date();
    for (const item of changedItems) {
      await connection.execute<ResultSetHeader>(
        `UPDATE kitchen_ticket_items
         SET preparation_status = 'READY', ready_at = ?, last_changed_by_membership_id = ?
         WHERE business_id = ? AND id = ?`,
        [
          confirmedAt,
          auth.membershipId,
          auth.businessId,
          item.kitchenTicketItemId,
        ],
      );
      await connection.execute<ResultSetHeader>(
        `INSERT INTO kitchen_item_status_history
           (business_id, kitchen_ticket_item_id, changed_by_membership_id, previous_status, new_status, reason)
         VALUES (?, ?, ?, ?, 'READY', ?)`,
        [
          auth.businessId,
          item.kitchenTicketItemId,
          auth.membershipId,
          item.preparationStatus,
          "Preparación física confirmada manualmente para domicilio PRINT_ONLY",
        ],
      );
    }
    const readyItems = items.map((item) => ({
      kitchenTicketId: item.kitchenTicketId!,
      kitchenTicketItemId: item.kitchenTicketItemId!,
      orderItemId: item.orderItemId,
      preparationStatus: "READY" as const,
      readyAt: item.readyAt ?? confirmedAt,
    }));
    // Aggregates are derived from kitchen_ticket_items; no stored status/version
    // or print record should be changed by this operation.
    const result: ConfirmDeliveryPreparationResult = {
      delivery,
      orderId: order.id,
      orderStatus: "CONFIRMED",
      kitchenWorkflowMode: "PRINT_ONLY",
      preparationStatus: "READY",
      alreadyReady: changedItems.length === 0,
      readyAt: new Date(
        Math.max(...readyItems.map((item) => item.readyAt.getTime())),
      ),
      items: readyItems,
      changedItemIds: changedItems.map((item) => item.kitchenTicketItemId!),
    };
    await connection.commit();
    return result;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
};

export { confirmDeliveryPreparation };
export type { ConfirmDeliveryPreparationResult };
