import type { RequestHandler } from "express";
import { AppError } from "../../../shared/errors/app-error";
import { listOrdersQuerySchema } from "../schemas/list-orders.schema";
import { resolveOrderLocationScope } from "../services/order-location-access.service";
import { findOrderHistoryProducts } from "../repositories/order-history-products.repository";

const historyProductsQuery = listOrdersQuerySchema.pick({ locationId: true });
const listOrderHistoryProductsController: RequestHandler = async (
  request,
  response,
) => {
  if (!request.auth)
    throw new AppError(
      "Se requiere autenticación",
      401,
      "AUTHENTICATION_REQUIRED",
    );
  const query = historyProductsQuery.parse(request.query);
  const locationId = resolveOrderLocationScope(
    request.auth,
    query.locationId,
    false,
  );
  const products = await findOrderHistoryProducts(
    request.auth.businessId,
    locationId,
  );
  response
    .set("Cache-Control", "private, no-store")
    .json({ status: "success", data: { products } });
};
export { listOrderHistoryProductsController };
