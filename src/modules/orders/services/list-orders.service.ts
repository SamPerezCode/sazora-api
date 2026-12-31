import type { ListOrdersFilters, OrderListResult } from "../order.types";
import { findOrdersByBusinessId } from "../repositories/list-orders.repository";
import type { ListOrdersQuery } from "../schemas/list-orders.schema";

const listOrders = async (
  businessId: string,
  query: ListOrdersQuery,
  locationId?: string,
): Promise<OrderListResult> => {
  const filters: ListOrdersFilters = {
    page: query.page,
    pageSize: query.pageSize,

    ...(locationId === undefined ? {} : { locationId }),
    ...(query.productIds === undefined ? {} : { productIds: query.productIds }),

    ...(query.status === undefined
      ? {}
      : {
          status: query.status,
        }),

    ...(query.serviceType === undefined
      ? {}
      : {
          serviceType: query.serviceType,
        }),

    ...(query.sourceChannel === undefined
      ? {}
      : {
          sourceChannel: query.sourceChannel,
        }),
  };

  return findOrdersByBusinessId(businessId, filters);
};

export { listOrders };
