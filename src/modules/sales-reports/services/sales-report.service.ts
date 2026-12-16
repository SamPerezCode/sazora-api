import { findLocationById } from "../../locations/repositories/location.repository";
import { AppError } from "../../../shared/errors/app-error";
import { findSalesBusinessContext } from "../repositories/sales-report.repository";
import { readProductSales } from "../repositories/product-sales-report.repository";
import { createSalesPeriod } from "../sales-period";
import type {
  SalesReport,
  SalesReportFilters,
  SalesReportScope,
} from "../sales-report.types";
import type { SalesReportQuery } from "../schemas/sales-report.schema";

const resolveSalesReportScope = async (
  businessId: string,
  locationId: string | undefined,
): Promise<SalesReportScope> => {
  if (!locationId) {
    return {
      type: "BUSINESS",
      location: null,
    };
  }

  const location = await findLocationById(businessId, locationId);

  if (!location) {
    throw new AppError("La ubicación no existe", 404, "LOCATION_NOT_FOUND");
  }

  if (!location.isActive) {
    throw new AppError("La ubicación está inactiva", 409, "LOCATION_INACTIVE");
  }

  if (location.locationType !== "POINT_OF_SALE") {
    throw new AppError(
      "El informe de ventas solamente aplica a puntos de venta",
      409,
      "LOCATION_NOT_POINT_OF_SALE",
    );
  }

  return {
    type: "LOCATION",
    location: {
      id: location.id,
      code: location.code,
      name: location.name,
    },
  };
};

const resolveSalesReportContext = async (
  businessId: string,
  query: SalesReportQuery,
) => {
  const business = await findSalesBusinessContext(businessId);

  if (!business) {
    throw new AppError(
      "El negocio no existe o está inactivo",
      404,
      "BUSINESS_NOT_FOUND",
    );
  }

  const scope = await resolveSalesReportScope(businessId, query.locationId);

  const period = createSalesPeriod(query.from, query.to, business.timezone);

  const filters: SalesReportFilters = {
    period,
    ...(query.categoryId ? { categoryId: query.categoryId } : {}),
    ...(query.productId ? { productId: query.productId } : {}),
    productPage: query.productPage,
    productPageSize: query.productPageSize,
    detailPage: query.detailPage,
    detailPageSize: query.detailPageSize,
    productSort: query.productSort,
    page: query.page,
    pageSize: query.pageSize,
    topLimit: query.topLimit,

    ...(scope.type === "LOCATION"
      ? {
          locationId: scope.location.id,
        }
      : {}),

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

    ...(query.openedByMembershipId === undefined
      ? {}
      : {
          openedByMembershipId: query.openedByMembershipId,
        }),
  };

  return { business, scope, period, filters };
};

const getSalesReport = async (
  businessId: string,
  query: SalesReportQuery,
): Promise<SalesReport> => {
  const { business, scope, period, filters } = await resolveSalesReportContext(
    businessId,
    query,
  );

  const { analysis, history, topProducts, breakdowns } = await readProductSales(
    businessId,
    filters,
  );
  const totals = analysis.summary;
  return {
    generatedAt: new Date(),
    business,
    scope,
    period: { from: period.from, to: period.to, timezone: period.timezone },
    summary: {
      salesTotal: totals.salesTotal,
      orderCount: totals.orderCount,
      unitsSold: totals.quantitySold,
      averageTicket: totals.averageTicket,
    },
    profitability: {
      ...(analysis.wasteAdjustment
        ? { wasteAdjustment: analysis.wasteAdjustment }
        : {}),
      dateBasis: "SOLD_AT",
      netSalesBeforeRefunds: totals.netSalesBeforeRefunds,
      refundedNetAmount: totals.refundedNetAmount,
      effectiveNetSales: totals.effectiveNetSales,
      costOfGoodsSold: totals.costOfGoodsSold,
      grossProfit: totals.grossProfit,
      grossMarginPercentage: totals.grossMarginPercentage,
      unknownCostLineCount: totals.unknownCostLineCount,
    },
    byServiceType: (["TABLE", "TAKEAWAY", "DELIVERY"] as const).map(
      (serviceType) => {
        const r = breakdowns.service?.find((r) => r.key === serviceType);
        return {
          serviceType,
          salesTotal: r?.salesTotal ?? "0.000000",
          orderCount: r?.orderCount ?? 0,
          unitsSold: r?.quantitySold ?? 0,
        };
      },
    ),
    bySourceChannel: (
      ["IN_PERSON", "WHATSAPP", "PHONE", "PUBLIC_MENU"] as const
    ).map((sourceChannel) => {
      const r = breakdowns.channel?.find((r) => r.key === sourceChannel);
      return {
        sourceChannel,
        salesTotal: r?.salesTotal ?? "0.000000",
        orderCount: r?.orderCount ?? 0,
        unitsSold: r?.quantitySold ?? 0,
      };
    }),
    byLocation: (breakdowns.location ?? []).map((r) => ({
      locationId: r.key,
      locationName: r.name,
      locationCode: r.code,
      salesTotal: r.salesTotal,
      orderCount: r.orderCount,
      unitsSold: r.quantitySold,
      servedCustomers: Number(r.servedCustomers),
      averageTicket: r.averageTicket,
      salesPercentage: Number(totals.salesTotal)
        ? ((Number(r.salesTotal) * 100) / Number(totals.salesTotal)).toFixed(2)
        : "0.00",
    })),
    topProducts: topProducts.map((r) => ({
      productId: r.productId,
      productName: r.productName,
      quantitySold: r.quantitySold,
      orderCount: r.orderCount,
      salesTotal: r.salesTotal,
    })),
    history,
    analysis,
    financialSource: "SALES",
  };
};

export { getSalesReport, resolveSalesReportContext };
