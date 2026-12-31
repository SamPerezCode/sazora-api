import { inventoryAssetRouter } from "../modules/inventory-assets/inventory-asset.routes";
import { dailyProductionRouter } from "../modules/daily-production/daily-production.routes";
import { Router } from "express";
import { printingRouter } from "../modules/printing/printing.routes";

import { authRouter } from "../modules/auth/auth.routes";
import { businessSettingsRouter } from "../modules/business-settings/business-settings.routes";
import { categoryRouter } from "../modules/categories/category.routes";
import { employeeRouter } from "../modules/employees/employee.routes";
import { kitchenTicketRouter } from "../modules/kitchen-tickets/kitchen-ticket.routes";
import { orderRouter } from "../modules/orders/order.routes";
import { preparationAreaRouter } from "../modules/preparation-areas/preparation-area.routes";
import { productRouter } from "../modules/products/product.routes";
import { restaurantTableRouter } from "../modules/restaurant-tables/restaurant-table.routes";
import { healthRouter } from "./health.routes";
import { publicMenuRouter } from "../modules/public-menu/public-menu.routes";
import { publicOrderAssignmentRouter } from "../modules/public-order-assignments/public-order-assignment.routes";
import { publicMenuSettingsRouter } from "../modules/public-menu-settings/public-menu-settings.routes";
import { deliveryRouter } from "../modules/deliveries/delivery.routes";
import { inventoryItemRouter } from "../modules/inventory-items/inventory-item.routes";
import { inventoryMovementRouter } from "../modules/inventory-movements/inventory-movement.routes";
import { productionRouter } from "../modules/production/production.routes";
import { productInventoryLinkRouter } from "../modules/product-inventory-links/product-inventory-link.routes";
import { dashboardRouter } from "../modules/dashboard/dashboard.routes";
import { salesReportRouter } from "../modules/sales-reports/sales-report.routes";
import { organizationProfileRouter } from "../modules/organization-profile/organization-profile.routes";
import { locationRouter } from "../modules/locations/location.routes";
import { kitchenSettingsRouter } from "../modules/kitchen-settings/kitchen-settings.routes";
import { inventoryReportRouter } from "../modules/inventory-reports/inventory-report.routes";
import { productionRecipeRouter } from "../modules/production-recipes/production-recipe.routes";
import { productionOrderRouter } from "../modules/production-orders/production-order.routes";
import { productionReportRouter } from "../modules/production-reports/production-report.routes";
import { taxClassRouter } from "../modules/tax-classes/tax-class.routes";
import { cashRegisterRouter } from "../modules/cash-registers/cash-register.routes";
import { cashSessionRouter } from "../modules/cash-sessions/cash-session.routes";
import { cashMovementRouter } from "../modules/cash-movements/cash-movement.routes";
import { paymentMethodRouter } from "../modules/payment-methods/payment-method.routes";
import { saleRouter } from "../modules/sales/sale.routes";
import { commercialCustomerRouter } from "../modules/commercial-customers/commercial-customer.routes";

import {
  publicOrderRequestRouter,
  publicOrderSubmissionRouter,
} from "../modules/public-order-requests/public-order-request.routes";

const apiRouter = Router();
apiRouter.use(printingRouter);

apiRouter.use("/health", healthRouter);
apiRouter.use("/auth", authRouter);
apiRouter.use("/dashboard", dashboardRouter);
apiRouter.use("/sales-reports", salesReportRouter);
apiRouter.use("/public/businesses", publicMenuRouter);
apiRouter.use("/business-settings", businessSettingsRouter);
apiRouter.use("/organization-profile", organizationProfileRouter);
apiRouter.use("/locations", locationRouter);
apiRouter.use("/employees", employeeRouter);
apiRouter.use("/kitchen-settings", kitchenSettingsRouter);
apiRouter.use("/categories", categoryRouter);
apiRouter.use("/preparation-areas", preparationAreaRouter);
apiRouter.use("/products", productRouter);
apiRouter.use("/restaurant-tables", restaurantTableRouter);
apiRouter.use("/orders", orderRouter);
apiRouter.use("/sales", saleRouter);
apiRouter.use("/commercial-customers", commercialCustomerRouter);
apiRouter.use("/kitchen-tickets", kitchenTicketRouter);
apiRouter.use("/public-order-assignments", publicOrderAssignmentRouter);
apiRouter.use("/public-menu-settings", publicMenuSettingsRouter);
apiRouter.use("/public/businesses", publicOrderSubmissionRouter);
apiRouter.use("/public-order-requests", publicOrderRequestRouter);
apiRouter.use("/deliveries", deliveryRouter);

apiRouter.use("/inventory-items", inventoryItemRouter);
apiRouter.use("/inventory-assets", inventoryAssetRouter);
apiRouter.use("/daily-production", dailyProductionRouter);
apiRouter.use("/inventory-movements", inventoryMovementRouter);
apiRouter.use("/product-inventory-links", productInventoryLinkRouter);
apiRouter.use("/inventory-reports", inventoryReportRouter);
apiRouter.use("/production-recipes", productionRecipeRouter);
apiRouter.use("/production-orders", productionOrderRouter);
apiRouter.use("/production-reports", productionReportRouter);
apiRouter.use("/production", productionRouter);
apiRouter.use("/tax-classes", taxClassRouter);
apiRouter.use("/cash-registers", cashRegisterRouter);
apiRouter.use("/cash-sessions", cashSessionRouter);
apiRouter.use("/cash-movements", cashMovementRouter);
apiRouter.use("/payment-methods", paymentMethodRouter);

export { apiRouter };
