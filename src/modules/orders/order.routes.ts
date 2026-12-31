import {
  verifyAndConfirmAdvanceController,
  retryAdvanceConfirmationController,
  getAdvancePaymentFlowController,
  getAdvanceReceiptController,
} from "../order-payments/controllers/advance-payment.controller";
import { Router } from "express";
import { listOrderHistoryProductsController } from "./controllers/order-history-products.controller";

import { authenticate } from "../auth/middlewares/authenticate.middleware";
import { authorizePermissions } from "../auth/middlewares/authorize-permissions.middleware";
import {
  addOrderItemsController,
  cancelOrderController,
  cancelOrderItemController,
  cancelOrderItemQuantityController,
  closeOrderController,
  confirmOrderController,
  createOrderController,
  deliverPrintOnlyOrderController,
  getOrderController,
  getOrderKitchenHistoryController,
  listOrdersController,
  removeOrderItemController,
  updateOrderController,
  updateOrderItemController,
} from "./controllers/order.controller";

import {
  getOrderPaymentController,
  refundOrderPaymentController,
  verifyOrderPaymentController,
} from "../order-payments/controllers/order-payment.controller";

import {
  createOrderPrebillController,
  getOrderPrebillController,
  getOrderPrebillPdfController,
} from "./controllers/order-prebill.controller";

const orderRouter = Router();

orderRouter.get(
  "/history-products",
  authenticate,
  authorizePermissions("orders.read"),
  listOrderHistoryProductsController,
);

orderRouter.get(
  "/",
  authenticate,
  authorizePermissions("orders.read"),
  listOrdersController,
);

orderRouter.post(
  "/",
  authenticate,
  authorizePermissions("orders.manage"),
  createOrderController,
);

orderRouter.get(
  "/:orderId/payments",
  authenticate,
  authorizePermissions("orders.payments.read"),
  getOrderPaymentController,
);

orderRouter.post(
  "/:orderId/payments",
  authenticate,
  authorizePermissions("orders.payments.manage"),
  verifyOrderPaymentController,
);

orderRouter.post(
  "/:orderId/payments/refund",
  authenticate,
  authorizePermissions("orders.payments.refund"),
  refundOrderPaymentController,
);

orderRouter.get(
  "/:orderId/kitchen-history",
  authenticate,
  authorizePermissions("orders.read"),
  getOrderKitchenHistoryController,
);

orderRouter.get(
  "/:orderId",
  authenticate,
  authorizePermissions("orders.read"),
  getOrderController,
);

orderRouter.patch(
  "/:orderId",
  authenticate,
  authorizePermissions("orders.manage"),
  updateOrderController,
);

orderRouter.post(
  "/:orderId/cancel",
  authenticate,
  authorizePermissions("orders.cancel"),
  cancelOrderController,
);

orderRouter.post(
  "/:orderId/confirm",
  authenticate,
  authorizePermissions("orders.manage"),
  confirmOrderController,
);

orderRouter.post(
  "/:orderId/deliver",
  authenticate,
  authorizePermissions("orders.manage"),
  deliverPrintOnlyOrderController,
);

orderRouter.post(
  "/:orderId/close",
  authenticate,
  authorizePermissions("orders.close"),
  closeOrderController,
);

orderRouter.post(
  "/:orderId/items",
  authenticate,
  authorizePermissions("orders.manage"),
  addOrderItemsController,
);

orderRouter.patch(
  "/:orderId/items/:orderItemId",
  authenticate,
  authorizePermissions("orders.manage"),
  updateOrderItemController,
);

orderRouter.post(
  "/:orderId/items/:orderItemId/cancel-quantity",
  authenticate,
  authorizePermissions("orders.cancel"),
  cancelOrderItemQuantityController,
);

orderRouter.post(
  "/:orderId/items/:orderItemId/cancel",
  authenticate,
  authorizePermissions("orders.cancel"),
  cancelOrderItemController,
);

orderRouter.delete(
  "/:orderId/items/:orderItemId",
  authenticate,
  authorizePermissions("orders.manage"),
  removeOrderItemController,
);

orderRouter.post(
  "/:orderId/prebills",
  authenticate,
  authorizePermissions("orders.manage"),
  createOrderPrebillController,
);

orderRouter.get(
  "/:orderId/prebills/:prebillId",
  authenticate,
  authorizePermissions("orders.read"),
  getOrderPrebillController,
);

orderRouter.get(
  "/:orderId/prebills/:prebillId/pdf",
  authenticate,
  authorizePermissions("orders.read"),
  getOrderPrebillPdfController,
);

orderRouter.post(
  "/:orderId/payments/verify-and-confirm",
  authenticate,
  authorizePermissions("orders.payments.manage", "orders.manage"),
  verifyAndConfirmAdvanceController,
);
orderRouter.post(
  "/:orderId/payments/confirm-preparation",
  authenticate,
  authorizePermissions("orders.payments.manage", "orders.manage"),
  retryAdvanceConfirmationController,
);
orderRouter.get(
  "/:orderId/advance-payment",
  authenticate,
  authorizePermissions("orders.payments.read"),
  getAdvancePaymentFlowController,
);
orderRouter.get(
  "/:orderId/advance-receipts/:receiptId",
  authenticate,
  authorizePermissions("orders.payments.read"),
  getAdvanceReceiptController,
);
orderRouter.get(
  "/:orderId/advance-receipts/:receiptId/pdf",
  authenticate,
  authorizePermissions("orders.payments.read"),
  getAdvanceReceiptController,
);

export { orderRouter };
