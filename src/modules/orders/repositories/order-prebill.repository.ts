import { readFile } from "node:fs/promises";
import { basename, resolve } from "node:path";

import type {
  PoolConnection,
  ResultSetHeader,
  RowDataPacket,
} from "mysql2/promise";

import { preparePrintLogo } from "../../../shared/images/prepare-print-logo";
import { databasePool } from "../../../database/pool";
import { readOrderDocumentCustomer } from "./order-document-customer.repository";
import { AppError } from "../../../shared/errors/app-error";

import {
  decimalToScaledBigInt,
  scaledBigIntToDecimal,
} from "../../../shared/math/fixed-decimal";

import type {
  OrderPaymentStatus,
  OrderServiceType,
  OrderStatus,
} from "../order.types";

import { orderPrebillSnapshotSchema } from "../schemas/order-prebill.schema";

import type {
  CreateOrderPrebillInput,
  OrderPrebillSnapshot,
} from "../schemas/order-prebill.schema";

import { buildOrderPrebillPdf } from "../services/order-prebill-pdf.service";

type PrebillHeaderRow = RowDataPacket & {
  businessId: string;
  businessName: string;
  currencyCode: string;
  timezone: string;
  taxId: string | null;
  logoUrl: string | null;
  showLogoOnReceipts: number;
  locationId: string;
  locationCode: string;
  locationName: string;
  address: string | null;
  phone: string | null;
  orderStatus: OrderStatus;
  paymentStatus: OrderPaymentStatus;
  serviceType: OrderServiceType;
  tableName: string | null;
  customerName: string | null;
};

type PrebillItemRow = RowDataPacket & {
  orderItemId: string;
  productName: string;
  quantity: number;
  unitPrice: string;
  unitNetPrice: string;
  unitTaxAmount: string;
  taxName: string | null;
  taxRate: string;
  priceIncludesTax: number;
};

type StoredPrebillRow = RowDataPacket & {
  orderId: string;
  snapshotJson: string;
  pdf: Buffer;
};

type StoredPrebill = Readonly<{
  orderId: string;
  snapshot: OrderPrebillSnapshot;
  pdf: Buffer;
}>;

const readStoredPrebill = async (
  connection: PoolConnection,
  businessId: string,
  prebillId: string,
): Promise<StoredPrebill | null> => {
  const [rows] = await connection.execute<StoredPrebillRow[]>(
    `
      SELECT
        CAST(order_id AS CHAR) AS orderId,
        CAST(content_snapshot AS CHAR) AS snapshotJson,
        pdf_content AS pdf
      FROM order_prebills
      WHERE business_id = ? AND id = ?
      LIMIT 1
    `,
    [businessId, prebillId],
  );

  const row = rows[0];

  if (!row) {
    return null;
  }

  const snapshotData: unknown = JSON.parse(row.snapshotJson);

  return {
    orderId: row.orderId,
    snapshot: orderPrebillSnapshotSchema.parse(snapshotData),
    pdf: row.pdf,
  };
};

const loadPrebillLogo = async (
  enabled: boolean,
  logoUrl: string | null,
): Promise<string | null> => {
  if (!enabled) {
    return null;
  }

  if (!logoUrl) {
    throw new AppError(
      "Configura un logo o desactiva el logo en comprobantes",
      409,
      "PRINT_LOGO_REQUIRED",
    );
  }

  if (!/^\/uploads\/business-logos\/[0-9a-f-]{36}\.webp$/i.test(logoUrl)) {
    throw new AppError(
      "La referencia del logo no es válida",
      409,
      "PRINT_LOGO_UNAVAILABLE",
    );
  }

  const logoPath = resolve(
    process.cwd(),
    "uploads",
    "business-logos",
    basename(logoUrl),
  );

  try {
    const source = await readFile(logoPath);

    const png = await preparePrintLogo(source);

    return png.toString("base64");
  } catch {
    throw new AppError(
      "No fue posible preparar el logo para impresión",
      409,
      "PRINT_LOGO_UNAVAILABLE",
    );
  }
};

const createOrderPrebill = async (
  businessId: string,
  membershipId: string,
  orderId: string,
  input: CreateOrderPrebillInput,
): Promise<
  Readonly<{
    created: boolean;
    snapshot: OrderPrebillSnapshot;
  }>
> => {
  const connection = await databasePool.getConnection();

  try {
    await connection.beginTransaction();

    const [headers] = await connection.execute<PrebillHeaderRow[]>(
      `
        SELECT
          CAST(o.business_id AS CHAR) AS businessId,
          b.name AS businessName,
          b.currency_code AS currencyCode,
          b.timezone,
          bs.tax_id AS taxId,
          bs.logo_url AS logoUrl,
          bs.show_logo_on_receipts AS showLogoOnReceipts,
          CAST(o.location_id AS CHAR) AS locationId,
          bl.code AS locationCode,
          bl.name AS locationName,
          COALESCE(bl.address, bs.address) AS address,
          COALESCE(bl.phone, bs.phone) AS phone,
          o.status AS orderStatus,
          o.payment_status AS paymentStatus,
          o.service_type AS serviceType,
          rt.name AS tableName,
          o.customer_name AS customerName
        FROM orders AS o
        INNER JOIN businesses AS b
          ON b.id = o.business_id
        INNER JOIN business_settings AS bs
          ON bs.business_id = o.business_id
        INNER JOIN business_locations AS bl
          ON bl.business_id = o.business_id
          AND bl.id = o.location_id
        LEFT JOIN restaurant_tables AS rt
          ON rt.business_id = o.business_id
          AND rt.id = o.restaurant_table_id
        WHERE o.business_id = ? AND o.id = ?
        LIMIT 1
        FOR UPDATE
      `,
      [businessId, orderId],
    );

    const header = headers[0];

    if (!header) {
      throw new AppError(
        "La orden o su configuración no existen",
        404,
        "PREBILL_CONTEXT_NOT_FOUND",
      );
    }

    const existing = await readStoredPrebill(
      connection,
      businessId,
      input.idempotencyKey,
    );

    if (existing) {
      if (
        existing.orderId !== orderId ||
        existing.snapshot.paperWidth !== input.paperWidth
      ) {
        throw new AppError(
          "La clave ya pertenece a otra solicitud de precuenta",
          409,
          "PREBILL_KEY_CONFLICT",
        );
      }

      await connection.commit();

      return {
        created: false,
        snapshot: existing.snapshot,
      };
    }

    if (
      header.orderStatus !== "OPEN" &&
      header.orderStatus !== "CONFIRMED" &&
      header.orderStatus !== "DELIVERED"
    ) {
      throw new AppError(
        "Solo puedes generar precuentas de órdenes activas",
        409,
        "PREBILL_ORDER_NOT_ACTIVE",
      );
    }

    if (header.paymentStatus !== "PENDING") {
      throw new AppError(
        "La precuenta pendiente de pago requiere una orden sin pago registrado",
        409,
        "PREBILL_PAYMENT_NOT_PENDING",
      );
    }

    const snapshot = await captureOrderDocumentSnapshot(
      connection,
      businessId,
      orderId,
      input.idempotencyKey,
      input.paperWidth,
    );

    const validatedSnapshot = orderPrebillSnapshotSchema.parse(snapshot);
    const pdf = await buildOrderPrebillPdf(validatedSnapshot);

    await connection.execute<ResultSetHeader>(
      `
        INSERT INTO order_prebills (
          id,
          business_id,
          order_id,
          created_by_membership_id,
          content_snapshot,
          pdf_content
        )
        VALUES (?, ?, ?, ?, ?, ?)
      `,
      [
        validatedSnapshot.id,
        businessId,
        orderId,
        membershipId,
        JSON.stringify(validatedSnapshot),
        pdf,
      ],
    );

    await connection.commit();

    return {
      created: true,
      snapshot: validatedSnapshot,
    };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
};

const getOrderPrebill = async (
  businessId: string,
  orderId: string,
  prebillId: string,
): Promise<StoredPrebill> => {
  const connection = await databasePool.getConnection();

  try {
    const result = await readStoredPrebill(connection, businessId, prebillId);

    if (result?.orderId !== orderId) {
      throw new AppError(
        "La precuenta no existe para esta orden",
        404,
        "PREBILL_NOT_FOUND",
      );
    }

    return result;
  } finally {
    connection.release();
  }
};

export { createOrderPrebill, getOrderPrebill };

// Shared transaction-scoped capture; never emits a prebill or a print job.
const captureOrderDocumentSnapshot = async (
  connection: PoolConnection,
  businessId: string,
  orderId: string,
  documentId: string,
  paperWidth: 58 | 80,
) => {
  const [headers] = await connection.execute<PrebillHeaderRow[]>(
    `
        SELECT
          CAST(o.business_id AS CHAR) AS businessId,
          b.name AS businessName,
          b.currency_code AS currencyCode,
          b.timezone,
          bs.tax_id AS taxId,
          bs.logo_url AS logoUrl,
          bs.show_logo_on_receipts AS showLogoOnReceipts,
          CAST(o.location_id AS CHAR) AS locationId,
          bl.code AS locationCode,
          bl.name AS locationName,
          COALESCE(bl.address, bs.address) AS address,
          COALESCE(bl.phone, bs.phone) AS phone,
          o.status AS orderStatus,
          o.payment_status AS paymentStatus,
          o.service_type AS serviceType,
          rt.name AS tableName,
          o.customer_name AS customerName
        FROM orders AS o
        INNER JOIN businesses AS b
          ON b.id = o.business_id
        INNER JOIN business_settings AS bs
          ON bs.business_id = o.business_id
        INNER JOIN business_locations AS bl
          ON bl.business_id = o.business_id
          AND bl.id = o.location_id
        LEFT JOIN restaurant_tables AS rt
          ON rt.business_id = o.business_id
          AND rt.id = o.restaurant_table_id
        WHERE o.business_id = ? AND o.id = ?
        LIMIT 1
        FOR UPDATE
      `,
    [businessId, orderId],
  );

  const header = headers[0];

  if (!header) {
    throw new AppError(
      "La orden o su configuración no existen",
      404,
      "PREBILL_CONTEXT_NOT_FOUND",
    );
  }

  const [rows] = await connection.execute<PrebillItemRow[]>(
    `
        SELECT
          CAST(id AS CHAR) AS orderItemId,
          product_name AS productName,
          quantity,
          CAST(unit_price AS CHAR) AS unitPrice,
          CAST(unit_net_price AS CHAR) AS unitNetPrice,
          CAST(unit_tax_amount AS CHAR) AS unitTaxAmount,
          tax_name AS taxName,
          CAST(tax_rate AS CHAR) AS taxRate,
          price_includes_tax AS priceIncludesTax
        FROM order_items
        WHERE
          business_id = ?
          AND order_id = ?
          AND status = 'ACTIVE'
        ORDER BY id
        LIMIT 1001
      `,
    [businessId, orderId],
  );

  if (rows.length === 0) {
    throw new AppError(
      "La orden no tiene productos activos",
      409,
      "ORDER_HAS_NO_ITEMS",
    );
  }

  if (rows.length > 1000) {
    throw new AppError(
      "La precuenta supera el límite de 1000 líneas",
      422,
      "PREBILL_TOO_LARGE",
    );
  }

  let netSubtotal = 0n;
  let taxTotal = 0n;
  let total = 0n;

  const items = rows.map((row) => {
    if (!Number.isInteger(row.quantity) || row.quantity <= 0) {
      throw new AppError(
        "Una línea tiene una cantidad inválida",
        409,
        "PREBILL_INVALID_ITEM",
      );
    }

    const quantity = BigInt(row.quantity);

    const lineNet = decimalToScaledBigInt(row.unitNetPrice, 6) * quantity;
    const lineTax = decimalToScaledBigInt(row.unitTaxAmount, 6) * quantity;
    const lineTotal = decimalToScaledBigInt(row.unitPrice, 2) * quantity;

    netSubtotal += lineNet;
    taxTotal += lineTax;
    total += lineTotal;

    return {
      orderItemId: row.orderItemId,
      productName: row.productName,
      quantity: row.quantity,
      unitPrice: row.unitPrice,
      taxName: row.taxName,
      taxRate: row.taxRate,
      priceIncludesTax: Boolean(row.priceIncludesTax),
      lineNetTotal: scaledBigIntToDecimal(lineNet, 6),
      lineTaxTotal: scaledBigIntToDecimal(lineTax, 6),
      lineTotal: scaledBigIntToDecimal(lineTotal, 2),
    };
  });

  const logoPngBase64 = await loadPrebillLogo(
    Boolean(header.showLogoOnReceipts),
    header.logoUrl,
  );

  const customer = await readOrderDocumentCustomer(
    connection,
    businessId,
    orderId,
  );
  const snapshot = {
    schemaVersion: 1,
    templateVersion: 4,
    type: "PREBILL",
    id: documentId,
    issuedAt: new Date().toISOString(),
    paperWidth: paperWidth,

    business: {
      id: businessId,
      name: header.businessName,
      taxId: header.taxId,
      currencyCode: header.currencyCode,
      timezone: header.timezone,
    },

    location: {
      id: header.locationId,
      code: header.locationCode,
      name: header.locationName,
      address: header.address,
      phone: header.phone,
    },

    order: {
      id: orderId,
      statusAtIssue: header.orderStatus,
      serviceType: header.serviceType,
      tableName: header.tableName,
      customerName: customer.name ?? header.customerName,
      customerPhone: customer.phone,
      customerEmail: customer.email,
      customerAddress: customer.address,
      deliveryAddress:
        header.serviceType === "DELIVERY" ? customer.address : null,
    },

    logoPngBase64,
    items,

    totals: {
      netSubtotal: scaledBigIntToDecimal(netSubtotal, 6),
      taxTotal: scaledBigIntToDecimal(taxTotal, 6),
      total: scaledBigIntToDecimal(total, 2),
    },
  };

  return snapshot;
};
export { captureOrderDocumentSnapshot };
