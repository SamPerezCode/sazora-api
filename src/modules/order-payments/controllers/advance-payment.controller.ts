import type { RequestHandler } from "express";
import { AppError } from "../../../shared/errors/app-error";
import { orderPaymentParamsSchema } from "../schemas/order-payment.schema";
import {
  advanceReceiptParamsSchema,
  advanceReceiptQuerySchema,
  verifyAndConfirmSchema,
} from "../schemas/advance-payment.schema";
import {
  verifyAndConfirmAdvance,
  retryAdvanceConfirmation,
  getAdvancePaymentFlow,
  getAdvanceReceiptDocument,
} from "../services/advance-payment.service";

const authOf = (request: Parameters<RequestHandler>[0]) => {
  if (!request.auth)
    throw new AppError(
      "Se requiere autenticación",
      401,
      "AUTHENTICATION_REQUIRED",
    );
  return request.auth;
};
const verifyAndConfirmAdvanceController: RequestHandler = async (
  request,
  response,
) => {
  const { orderId } = orderPaymentParamsSchema.parse(request.params);
  const result = await verifyAndConfirmAdvance(
    authOf(request),
    orderId,
    verifyAndConfirmSchema.parse(request.body),
  );
  response
    .status(result.created ? 201 : 200)
    .json({ status: "success", data: result });
};
const retryAdvanceConfirmationController: RequestHandler = async (
  request,
  response,
) => {
  const { orderId } = orderPaymentParamsSchema.parse(request.params);
  if (request.body && Object.keys(request.body as object).length)
    throw new AppError(
      "Esta operación no recibe pagos ni parámetros",
      400,
      "ADVANCE_RETRY_BODY_NOT_EMPTY",
    );
  response.json({
    status: "success",
    data: await retryAdvanceConfirmation(authOf(request), orderId),
  });
};
const getAdvancePaymentFlowController: RequestHandler = async (
  request,
  response,
) => {
  const { orderId } = orderPaymentParamsSchema.parse(request.params);
  response.json({
    status: "success",
    data: await getAdvancePaymentFlow(authOf(request), orderId),
  });
};
const getAdvanceReceiptController: RequestHandler = async (
  request,
  response,
) => {
  const { orderId, receiptId } = advanceReceiptParamsSchema.parse(
    request.params,
  );
  const query = advanceReceiptQuerySchema.parse(request.query);
  const result = await getAdvanceReceiptDocument(
    authOf(request),
    orderId,
    receiptId,
    query.paperWidth,
  );
  response.set("Cache-Control", "private, no-store");
  if (request.path.endsWith("/pdf")) {
    response.set("Content-Type", "application/pdf");
    response.set(
      "Content-Disposition",
      `${query.download === "1" ? "attachment" : "inline"}; filename="anticipo-${receiptId}-${result.receipt.paperWidth}mm.pdf"`,
    );
    response.send(result.pdf);
  } else
    response.json({
      status: "success",
      data: {
        receipt: result.receipt,
        currentDocumentStatus: result.currentDocumentStatus,
        finalSaleId: result.finalSaleId,
        document: {
          mediaType: "application/pdf",
          paperWidth: result.receipt.paperWidth,
          byteLength: result.pdf.length,
          sha256: result.sha256,
        },
      },
    });
};
export {
  verifyAndConfirmAdvanceController,
  retryAdvanceConfirmationController,
  getAdvancePaymentFlowController,
  getAdvanceReceiptController,
};
