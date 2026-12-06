import type { RequestHandler } from "express";

import { AppError } from "../../../shared/errors/app-error";

import {
  createOrderPrebill,
  getOrderPrebill,
} from "../repositories/order-prebill.repository";

import { orderIdParamsSchema } from "../schemas/add-order-item.schema";

import {
  createOrderPrebillSchema,
  orderPrebillParamsSchema,
  orderPrebillPdfQuerySchema,
} from "../schemas/order-prebill.schema";

import { assertOrderLocationAccess } from "../services/order-location-access.service";

const createOrderPrebillController: RequestHandler = async (
  request,
  response,
) => {
  if (!request.auth) {
    throw new AppError(
      "Se requiere autenticación",
      401,
      "AUTHENTICATION_REQUIRED",
    );
  }

  const { orderId } = orderIdParamsSchema.parse(request.params);
  const input = createOrderPrebillSchema.parse(request.body);

  await assertOrderLocationAccess(request.auth, orderId);

  const result = await createOrderPrebill(
    request.auth.businessId,
    request.auth.membershipId,
    orderId,
    input,
  );

  response.set("Cache-Control", "private, no-store");

  response.status(result.created ? 201 : 200).json({
    status: "success",
    data: {
      created: result.created,
      prebill: result.snapshot,
    },
  });
};

const getOrderPrebillController: RequestHandler = async (request, response) => {
  if (!request.auth) {
    throw new AppError(
      "Se requiere autenticación",
      401,
      "AUTHENTICATION_REQUIRED",
    );
  }

  const { orderId, prebillId } = orderPrebillParamsSchema.parse(request.params);

  await assertOrderLocationAccess(request.auth, orderId);

  const result = await getOrderPrebill(
    request.auth.businessId,
    orderId,
    prebillId,
  );

  response.set("Cache-Control", "private, no-store");

  response.status(200).json({
    status: "success",
    data: {
      prebill: result.snapshot,
    },
  });
};

const getOrderPrebillPdfController: RequestHandler = async (
  request,
  response,
) => {
  if (!request.auth) {
    throw new AppError(
      "Se requiere autenticación",
      401,
      "AUTHENTICATION_REQUIRED",
    );
  }

  const { orderId, prebillId } = orderPrebillParamsSchema.parse(request.params);

  const { download } = orderPrebillPdfQuerySchema.parse(request.query);

  await assertOrderLocationAccess(request.auth, orderId);

  const result = await getOrderPrebill(
    request.auth.businessId,
    orderId,
    prebillId,
  );

  const disposition = download === "1" ? "attachment" : "inline";

  response.set({
    "Content-Type": "application/pdf",
    "Content-Disposition": `${disposition}; filename="precuenta-${prebillId}.pdf"`,
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
  });

  response.status(200).send(result.pdf);
};

export {
  createOrderPrebillController,
  getOrderPrebillController,
  getOrderPrebillPdfController,
};
