import type { RequestHandler } from "express";

import type { AuthenticatedSession } from "../../auth/auth.types";

import { resolveScopedLocationId } from "../../auth/services/scoped-location.service";

import { AppError } from "../../../shared/errors/app-error";

import { cancellationReportQuerySchema } from "../schemas/cancellation-report.schema";

import { kitchenOperationReportQuerySchema } from "../schemas/kitchen-operation-report.schema";

import { salesReportQuerySchema } from "../schemas/sales-report.schema";

import { getCancellationReport } from "../services/cancellation-report.service";

import { getKitchenOperationReport } from "../services/kitchen-operation-report.service";

import { getSalesReport } from "../services/sales-report.service";
import { exportSalesReport } from "../services/sales-export.service";

import { publicMenuConversionReportQuerySchema } from "../schemas/public-menu-conversion-report.schema";
import { getPublicMenuConversionReport } from "../services/public-menu-conversion-report.service";

const requireAuthentication = (
  auth: AuthenticatedSession | undefined,
): AuthenticatedSession => {
  if (!auth) {
    throw new AppError(
      "Se requiere autenticación",
      401,
      "AUTHENTICATION_REQUIRED",
    );
  }

  return auth;
};

const getSalesReportController: RequestHandler = async (request, response) => {
  const auth = requireAuthentication(request.auth);
  const query = salesReportQuerySchema.parse(request.query);

  const locationId = resolveScopedLocationId(auth, query.locationId);

  const report = await getSalesReport(auth.businessId, {
    ...query,
    ...(locationId ? { locationId } : {}),
  });

  response.set("Cache-Control", "private, no-store").status(200).json({
    status: "success",
    data: report,
  });
};

const exportSalesReportController: RequestHandler = async (
  request,
  response,
) => {
  const auth = requireAuthentication(request.auth);
  const query = salesReportQuerySchema.parse(request.query);
  const locationId = resolveScopedLocationId(auth, query.locationId);

  const file = await exportSalesReport(auth.businessId, {
    ...query,
    ...(locationId ? { locationId } : {}),
  });

  const filename = `ventas-${query.from}-a-${query.to}.xlsx`;

  response
    .set({
      "Content-Type":
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "private, no-store",
    })
    .status(200)
    .send(file);
};

const getCancellationReportController: RequestHandler = async (
  request,
  response,
) => {
  const auth = requireAuthentication(request.auth);
  const query = cancellationReportQuerySchema.parse(request.query);

  const locationId = resolveScopedLocationId(auth, query.locationId);

  const report = await getCancellationReport(auth.businessId, {
    ...query,
    ...(locationId ? { locationId } : {}),
  });

  response.status(200).json({
    status: "success",
    data: report,
  });
};

const getKitchenOperationReportController: RequestHandler = async (
  request,
  response,
) => {
  const auth = requireAuthentication(request.auth);
  const query = kitchenOperationReportQuerySchema.parse(request.query);

  const locationId = resolveScopedLocationId(auth, query.locationId);

  const report = await getKitchenOperationReport(auth.businessId, {
    ...query,
    ...(locationId ? { locationId } : {}),
  });

  response.status(200).json({
    status: "success",
    data: report,
  });
};

const getPublicMenuConversionReportController: RequestHandler = async (
  request,
  response,
) => {
  const auth = requireAuthentication(request.auth);

  const query = publicMenuConversionReportQuerySchema.parse(request.query);

  const locationId = resolveScopedLocationId(auth, query.locationId);

  const report = await getPublicMenuConversionReport(auth.businessId, {
    ...query,
    ...(locationId ? { locationId } : {}),
  });

  response.status(200).json({
    status: "success",
    data: report,
  });
};

export {
  getCancellationReportController,
  getKitchenOperationReportController,
  getPublicMenuConversionReportController,
  getSalesReportController,
  exportSalesReportController,
};
