import type { AuthenticatedSession } from "../../auth/auth.types";
import { AppError } from "../../../shared/errors/app-error";
import {
  emitDeliveryStatusUpdated,
  emitKitchenTicketItemStatusUpdated,
} from "../../../realtime/realtime.events";
import { emitPublicOrderRequestPreparationUpdates } from "../../public-order-requests/services/emit-public-order-request-preparation.service";
import { confirmDeliveryPreparation as confirmPreparationRecord } from "../repositories/confirm-delivery-preparation.repository";

const notifyPreparation = async (operation: () => void | Promise<void>) => {
  try {
    await operation();
  } catch (error) {
    console.error(
      "No fue posible notificar la preparación manual del domicilio",
      error,
    );
  }
};

const confirmDeliveryPreparation = async (
  auth: AuthenticatedSession,
  deliveryId: string,
) => {
  if (
    !["deliveries.manage", "orders.manage"].every((permission) =>
      auth.permissions.includes(permission),
    )
  ) {
    throw new AppError(
      "No tienes permisos para confirmar la preparación",
      403,
      "FORBIDDEN",
    );
  }
  const result = await confirmPreparationRecord(auth, deliveryId);
  const { delivery, changedItemIds, ...preparation } = result;
  const updates = result.items
    .filter((item) => changedItemIds.includes(item.kitchenTicketItemId))
    .map((item) => ({
      kitchenTicketId: item.kitchenTicketId,
      kitchenTicketItemId: item.kitchenTicketItemId,
      preparationStatus: item.preparationStatus,
      orderDelivered: false,
      updatedAt: item.readyAt.toISOString(),
    }));
  if (updates.length > 0) {
    // Notifications are best effort AFTER commit, never a reason to repeat a write.
    for (const update of updates) {
      await notifyPreparation(() => {
        emitKitchenTicketItemStatusUpdated({
          businessId: auth.businessId,
          orderId: result.orderId,
          ...update,
        });
      });
    }
    await notifyPreparation(() =>
      emitPublicOrderRequestPreparationUpdates({
        businessId: auth.businessId,
        orderId: result.orderId,
        updates,
      }),
    );
    await notifyPreparation(() => {
      emitDeliveryStatusUpdated({
        businessId: auth.businessId,
        deliveryId: delivery.id,
        requestId: delivery.requestId,
        publicCode: delivery.publicCode,
        orderId: result.orderId,
        previousStatus: delivery.status,
        status: delivery.status,
        assignedDriverMembershipId: delivery.assignedDriverMembershipId,
        deliveryMode: delivery.deliveryMode,
        externalProviderName: delivery.externalProviderName,
        changedAt: result.readyAt.toISOString(),
      });
    });
  }
  return {
    ...preparation,
    deliveryId: delivery.id,
    deliveryStatus: delivery.status,
    updatedItemCount: updates.length,
  };
};

export { confirmDeliveryPreparation };
