import type { RequestHandler } from "express";

import { AppError } from "../../../shared/errors/app-error";

import { saleIdParamsSchema } from "../schemas/create-sale.schema";

import {
  createSaleReceiptSchema,
  saleReceiptQuerySchema,
} from "../schemas/sale-receipt.schema";

import {
  createSaleReceipt,
  getSaleReceipt,
} from "../services/sale-receipt.service";

const createSaleReceiptController: RequestHandler = async (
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

  const { saleId } = saleIdParamsSchema.parse(request.params);
  const { paperWidth } = createSaleReceiptSchema.parse(request.body);

  const result = await createSaleReceipt(request.auth, saleId, paperWidth);

  response.set("Cache-Control", "private, no-store");

  response.status(result.created ? 201 : 200).json({
    status: "success",
    data: {
      created: result.created,
      currentSaleStatus: result.currentSaleStatus,
      receipt: result.snapshot,
    },
  });
};

const getSaleReceiptController: RequestHandler = async (request, response) => {
  if (!request.auth) {
    throw new AppError(
      "Se requiere autenticación",
      401,
      "AUTHENTICATION_REQUIRED",
    );
  }

  const { saleId } = saleIdParamsSchema.parse(request.params);
  const { paperWidth } = saleReceiptQuerySchema.parse(request.query);

  const result = await getSaleReceipt(request.auth, saleId, paperWidth);

  response.set("Cache-Control", "private, no-store");

  response.status(200).json({
    status: "success",
    data: {
      currentSaleStatus: result.currentSaleStatus,
      receipt: result.snapshot,
    },
  });
};

const getSaleReceiptPdfController: RequestHandler = async (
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

  const { saleId } = saleIdParamsSchema.parse(request.params);

  const { paperWidth, download } = saleReceiptQuerySchema.parse(request.query);

  const result = await getSaleReceipt(request.auth, saleId, paperWidth);

  const disposition = download === "1" ? "attachment" : "inline";

  response.set({
    "Content-Type": "application/pdf",
    "Content-Disposition": `${disposition}; filename="comprobante-venta-${saleId}.pdf"`,
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
    "X-Sazora-Sale-Status": result.currentSaleStatus,
  });

  response.status(200).send(result.pdf);
};

export {
  createSaleReceiptController,
  getSaleReceiptController,
  getSaleReceiptPdfController,
};
