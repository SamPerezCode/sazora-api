import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { basename, resolve } from "node:path";

import type {
  PoolConnection,
  ResultSetHeader,
  RowDataPacket,
} from "mysql2/promise";

import { databasePool } from "../../../database/pool";
import { readOrderDocumentCustomer } from "../../orders/repositories/order-document-customer.repository";
import { AppError } from "../../../shared/errors/app-error";
import { preparePrintLogo } from "../../../shared/images/prepare-print-logo";

import type { AuthenticatedSession } from "../../auth/auth.types";

import { findBusinessSettingsByBusinessId } from "../../business-settings/repositories/business-settings.repository";
import { findLocationById } from "../../locations/repositories/location.repository";

import { getOrder } from "../../orders/services/get-order.service";
import { buildOrderPrebillPdf } from "../../orders/services/order-prebill-pdf.service";

import { findRestaurantTableById } from "../../restaurant-tables/repositories/restaurant-table.repository";

import { saleReceiptSnapshotSchema } from "../schemas/sale-receipt.schema";
import type { SaleReceiptSnapshot } from "../schemas/sale-receipt.schema";

import { getSale } from "./get-sale.service";

interface ReceiptRow extends RowDataPacket {
  snapshotJson: string;
  pdf: Buffer;
}

interface StateRow extends RowDataPacket {
  status: string;
  paymentStatus: string;
}

interface StoredReceipt {
  snapshot: SaleReceiptSnapshot;
  pdf: Buffer;
}

const readReceipt = async (
  connection: PoolConnection,
  businessId: string,
  saleId: string,
  paperWidth: 58 | 80,
): Promise<StoredReceipt | null> => {
  const [rows] = await connection.execute<ReceiptRow[]>(
    `
      SELECT
        CAST(content_snapshot AS CHAR) AS snapshotJson,
        pdf_content AS pdf
      FROM sale_receipts
      WHERE
        business_id = ?
        AND sale_id = ?
        AND paper_width = ?
      LIMIT 1
    `,
    [businessId, saleId, paperWidth],
  );

  const row = rows[0];

  if (!row) {
    return null;
  }

  const data: unknown = JSON.parse(row.snapshotJson);

  return {
    snapshot: saleReceiptSnapshotSchema.parse(data),
    pdf: row.pdf,
  };
};

const findReceipt = async (
  businessId: string,
  saleId: string,
  paperWidth: 58 | 80,
): Promise<StoredReceipt | null> => {
  const connection = await databasePool.getConnection();

  try {
    return await readReceipt(connection, businessId, saleId, paperWidth);
  } finally {
    connection.release();
  }
};

const requireSaleAccess = async (
  auth: AuthenticatedSession,
  saleId: string,
) => {
  const sale = await getSale(auth.businessId, saleId);

  const hasAccess =
    auth.locationAccess.hasGlobalAccess ||
    auth.locationAccess.locations.some(
      (location) => location.id === sale.locationId,
    );

  if (!hasAccess) {
    throw new AppError(
      "No tienes acceso a la ubicación de esta venta",
      403,
      "LOCATION_ACCESS_DENIED",
    );
  }

  return sale;
};

const getSaleReceipt = async (
  auth: AuthenticatedSession,
  saleId: string,
  paperWidth: 58 | 80,
) => {
  const sale = await requireSaleAccess(auth, saleId);

  const stored = await findReceipt(auth.businessId, saleId, paperWidth);

  if (!stored) {
    throw new AppError(
      "El comprobante todavía no fue emitido",
      404,
      "SALE_RECEIPT_NOT_FOUND",
    );
  }

  return {
    ...stored,
    currentSaleStatus: sale.status,
  };
};

const createSaleReceipt = async (
  auth: AuthenticatedSession,
  saleId: string,
  paperWidth: 58 | 80,
) => {
  const sale = await requireSaleAccess(auth, saleId);

  const stored = await findReceipt(auth.businessId, saleId, paperWidth);

  if (stored) {
    return {
      ...stored,
      created: false,
      currentSaleStatus: sale.status,
    };
  }

  if (sale.status !== "COMPLETED") {
    throw new AppError(
      "Solo puedes emitir por primera vez un comprobante de una venta completada",
      409,
      "SALE_RECEIPT_SALE_NOT_COMPLETED",
    );
  }

  const [settings, location, order] = await Promise.all([
    findBusinessSettingsByBusinessId(auth.businessId),
    findLocationById(auth.businessId, sale.locationId),
    getOrder(auth.businessId, sale.orderId),
  ]);

  if (!settings || !location) {
    throw new AppError(
      "Falta la configuración del negocio o la sede",
      409,
      "SALE_RECEIPT_CONTEXT_REQUIRED",
    );
  }

  const table = order.restaurantTableId
    ? await findRestaurantTableById(auth.businessId, order.restaurantTableId)
    : null;

  let logoPngBase64: string | null = null;

  if (settings.showLogoOnReceipts) {
    if (
      !settings.logoUrl ||
      !/^\/uploads\/business-logos\/[0-9a-f-]{36}\.webp$/i.test(
        settings.logoUrl,
      )
    ) {
      throw new AppError(
        "Configura un logo válido o desactívalo en comprobantes",
        409,
        "PRINT_LOGO_REQUIRED",
      );
    }

    try {
      const source = await readFile(
        resolve(
          process.cwd(),
          "uploads",
          "business-logos",
          basename(settings.logoUrl),
        ),
      );

      logoPngBase64 = (await preparePrintLogo(source)).toString("base64");
    } catch {
      throw new AppError(
        "No fue posible preparar el logo",
        409,
        "PRINT_LOGO_UNAVAILABLE",
      );
    }
  }

  const customer = await readOrderDocumentCustomer(
    databasePool,
    auth.businessId,
    sale.orderId,
  );
  const snapshot: SaleReceiptSnapshot = saleReceiptSnapshotSchema.parse({
    schemaVersion: 1,
    templateVersion: 4,
    type: "SALE_RECEIPT",
    id: randomUUID(),
    issuedAt: new Date().toISOString(),
    paperWidth,

    business: {
      id: auth.businessId,
      name: settings.name,
      taxId: settings.taxId,
      currencyCode: sale.currencyCode,
      timezone: settings.timezone,
    },

    location: {
      id: location.id,
      code: location.code,
      name: location.name,
      address: location.address ?? settings.address,
      phone: location.phone ?? settings.phone,
    },

    order: {
      id: sale.orderId,
      statusAtIssue: "CLOSED",
      serviceType: sale.serviceType,
      tableName: table?.name ?? null,
      customerName: customer.name ?? order.customerName,
      customerPhone: customer.phone,
      customerEmail: customer.email,
      customerAddress: customer.address,
      deliveryAddress:
        sale.serviceType === "DELIVERY" ? customer.address : null,
    },

    sale: {
      id: sale.id,
      soldAt: sale.soldAt.toISOString(),
      soldBy: sale.soldBy.fullName,
    },

    logoPngBase64,

    items: sale.items.map((item) => ({
      orderItemId: item.orderItemId,
      productName: item.productName,
      quantity: item.quantity,
      unitPrice: item.unitPrice,
      taxName: item.taxName,
      taxRate: item.taxRate,
      priceIncludesTax: item.priceIncludesTax,
      lineNetTotal: item.lineNetTotal,
      lineTaxTotal: item.lineTaxTotal,
      lineTotal: item.lineTotal,
    })),

    totals: {
      netSubtotal: sale.netSubtotal,
      taxTotal: sale.taxTotal,
      total: sale.total,
      discountTotal: sale.discountTotal,
      tipTotal: sale.tipTotal,
      paidTotal: sale.paidTotal,
      changeTotal: sale.changeTotal,
    },

    payments: sale.payments.map((payment) => ({
      paymentMethodName: payment.paymentMethodName,
      paymentType: payment.paymentType,
      amount: payment.amount,
      tenderedAmount: payment.tenderedAmount,
      changeAmount: payment.changeAmount,
      reference: payment.reference,
    })),
  });

  const pdf = await buildOrderPrebillPdf(snapshot);

  const connection = await databasePool.getConnection();

  try {
    await connection.beginTransaction();

    // Mantener el orden de bloqueo: primero orden, luego venta.
    const [orders] = await connection.execute<StateRow[]>(
      `
        SELECT
          status,
          payment_status AS paymentStatus
        FROM orders
        WHERE business_id = ? AND id = ?
        FOR UPDATE
      `,
      [auth.businessId, sale.orderId],
    );

    const [sales] = await connection.execute<StateRow[]>(
      `
        SELECT status
        FROM sales
        WHERE business_id = ? AND id = ?
        FOR UPDATE
      `,
      [auth.businessId, saleId],
    );

    const existing = await readReceipt(
      connection,
      auth.businessId,
      saleId,
      paperWidth,
    );

    if (existing) {
      await connection.commit();

      return {
        ...existing,
        created: false,
        currentSaleStatus: sales[0]?.status ?? sale.status,
      };
    }

    if (
      sales[0]?.status !== "COMPLETED" ||
      orders[0]?.status !== "CLOSED" ||
      orders[0].paymentStatus !== "CONSUMED"
    ) {
      throw new AppError(
        "La venta debe estar completada y su orden cerrada con el pago aplicado",
        409,
        "SALE_RECEIPT_STATE_INVALID",
      );
    }

    await connection.execute<ResultSetHeader>(
      `
        INSERT INTO sale_receipts (
          id,
          business_id,
          sale_id,
          paper_width,
          created_by_membership_id,
          content_snapshot,
          pdf_content
        )
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `,
      [
        snapshot.id,
        auth.businessId,
        saleId,
        paperWidth,
        auth.membershipId,
        JSON.stringify(snapshot),
        pdf,
      ],
    );

    await connection.commit();

    return {
      snapshot,
      pdf,
      created: true,
      currentSaleStatus: sale.status,
    };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
};

export { createSaleReceipt, getSaleReceipt };
