import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";

import { databasePool } from "../../../database/pool";
import { resolveCommercialCustomer } from "../../commercial-customers/services/resolve-commercial-customer.service";
import type { OrderDetail } from "../../orders/order.types";
import { findOrderDetailById } from "../../orders/repositories/get-order.repository";
import type { ProductFulfillmentMode } from "../../products/product.types";
import type {
  PublicOrderRequest,
  PublicOrderRequestServiceType,
  PublicOrderRequestStatus,
} from "../public-order-request.types";
import { findPublicOrderRequestById } from "./public-order-request.repository";
import { formatDateInTimezone } from "../../../shared/dates/local-date";
import { AppError } from "../../../shared/errors/app-error";
import { calculateOrderItemTax } from "../../orders/order-tax-calculation";
import type { TaxType } from "../../tax-classes/tax-class.types";

type RequestStateRow = RowDataPacket & {
  status: PublicOrderRequestStatus;
  locationId: string;
  serviceType: PublicOrderRequestServiceType;
  commercialCustomerId: string | null;
  customerName: string;
  customerPhone: string;
  customerEmail: string | null;
  notes: string | null;
};

type RequestItemForOrderRow = RowDataPacket & {
  productId: string;
  productName: string;
  quantity: number;
  unitPrice: string;
  notes: string | null;
  preparationAreaId: string;
  fulfillmentMode: ProductFulfillmentMode;
  taxClassId: string | null;
  taxCode: string | null;
  taxName: string | null;
  taxType: TaxType | null;
  taxRate: string | null;
  priceIncludesTax: number;
  isOperationallyAvailable: number;
};

type BusinessTimezoneRow = RowDataPacket & {
  timezone: string;
};

type TransitionResult =
  | Readonly<{
      kind: "UPDATED";
      previousStatus: PublicOrderRequestStatus;
      request: PublicOrderRequest;
    }>
  | Readonly<{
      kind: "NOT_FOUND";
    }>
  | Readonly<{
      kind: "NOT_ACTIONABLE";
      currentStatus: PublicOrderRequestStatus;
    }>;

type AcceptRequestResult =
  | Readonly<{
      kind: "ACCEPTED";
      previousStatus: PublicOrderRequestStatus;
      request: PublicOrderRequest;
      order: OrderDetail;
    }>
  | Readonly<{
      kind: "NOT_FOUND";
    }>
  | Readonly<{
      kind: "NOT_ACTIONABLE";
      currentStatus: PublicOrderRequestStatus;
    }>
  | Readonly<{
      kind: "PRODUCT_UNAVAILABLE";
    }>;

const markPublicOrderRequestContacted = async (
  businessId: string,
  requestId: string,
  membershipId: string,
): Promise<TransitionResult> => {
  const connection = await databasePool.getConnection();

  try {
    await connection.beginTransaction();

    const [rows] = await connection.execute<RequestStateRow[]>(
      `
        SELECT
          status,
          CAST(location_id AS CHAR) AS locationId,
          service_type AS serviceType,
          notes
        FROM public_order_requests
        WHERE
          business_id = ?
          AND id = ?
        LIMIT 1
        FOR UPDATE
      `,
      [businessId, requestId],
    );

    const currentRequest = rows[0];

    if (!currentRequest) {
      await connection.rollback();

      return {
        kind: "NOT_FOUND",
      };
    }

    if (
      currentRequest.status !== "NEW" &&
      currentRequest.status !== "CONTACTED"
    ) {
      await connection.rollback();

      return {
        kind: "NOT_ACTIONABLE",
        currentStatus: currentRequest.status,
      };
    }

    await connection.execute<ResultSetHeader>(
      `
        UPDATE public_order_requests
        SET
          status = 'CONTACTED',
          handled_by_membership_id = ?,
          contacted_at = COALESCE(
            contacted_at,
            CURRENT_TIMESTAMP(3)
          )
        WHERE
          business_id = ?
          AND id = ?
      `,
      [membershipId, businessId, requestId],
    );

    await connection.commit();

    const updatedRequest = await findPublicOrderRequestById(
      businessId,
      requestId,
    );

    if (!updatedRequest) {
      throw new Error("No fue posible recuperar la solicitud contactada");
    }

    return {
      kind: "UPDATED",
      previousStatus: currentRequest.status,
      request: updatedRequest,
    };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
};

const rejectPublicOrderRequestRecord = async (
  businessId: string,
  requestId: string,
  membershipId: string,
  reason: string,
): Promise<TransitionResult> => {
  const connection = await databasePool.getConnection();

  try {
    await connection.beginTransaction();

    const [rows] = await connection.execute<RequestStateRow[]>(
      `
        SELECT
          status,
          service_type AS serviceType,
          notes
        FROM public_order_requests
        WHERE
          business_id = ?
          AND id = ?
        LIMIT 1
        FOR UPDATE
      `,
      [businessId, requestId],
    );

    const currentRequest = rows[0];

    if (!currentRequest) {
      await connection.rollback();

      return {
        kind: "NOT_FOUND",
      };
    }

    if (
      currentRequest.status !== "NEW" &&
      currentRequest.status !== "CONTACTED"
    ) {
      await connection.rollback();

      return {
        kind: "NOT_ACTIONABLE",
        currentStatus: currentRequest.status,
      };
    }

    await connection.execute<ResultSetHeader>(
      `
        UPDATE public_order_requests
        SET
          status = 'REJECTED',
          handled_by_membership_id = ?,
          rejected_at = CURRENT_TIMESTAMP(3),
          rejection_reason = ?
        WHERE
          business_id = ?
          AND id = ?
      `,
      [membershipId, reason, businessId, requestId],
    );

    await connection.commit();

    const updatedRequest = await findPublicOrderRequestById(
      businessId,
      requestId,
    );

    if (!updatedRequest) {
      throw new Error("No fue posible recuperar la solicitud rechazada");
    }

    return {
      kind: "UPDATED",
      previousStatus: currentRequest.status,
      request: updatedRequest,
    };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
};

const acceptPublicOrderRequestRecord = async (
  businessId: string,
  requestId: string,
  membershipId: string,
): Promise<AcceptRequestResult> => {
  const connection = await databasePool.getConnection();

  try {
    await connection.beginTransaction();

    const [requestRows] = await connection.execute<RequestStateRow[]>(
      `
    SELECT
    status,
    CAST(location_id AS CHAR) AS locationId,
    service_type AS serviceType,
    CAST(commercial_customer_id AS CHAR)
      AS commercialCustomerId,
    customer_name AS customerName,
      customer_phone AS customerPhone,
      customer_email AS customerEmail,
      notes
    FROM public_order_requests
    WHERE
      business_id = ?
      AND id = ?
    LIMIT 1
    FOR UPDATE
  `,
      [businessId, requestId],
    );

    const currentRequest = requestRows[0];

    if (!currentRequest) {
      await connection.rollback();

      return {
        kind: "NOT_FOUND",
      };
    }

    if (
      currentRequest.status !== "NEW" &&
      currentRequest.status !== "CONTACTED"
    ) {
      await connection.rollback();

      return {
        kind: "NOT_ACTIONABLE",
        currentStatus: currentRequest.status,
      };
    }

    const [businessRows] = await connection.execute<BusinessTimezoneRow[]>(
      `
        SELECT timezone
        FROM businesses
        WHERE id = ?
        LIMIT 1
        FOR SHARE
      `,
      [businessId],
    );

    const business = businessRows[0];

    if (!business) {
      throw new Error("No fue posible recuperar la zona horaria del negocio");
    }

    const effectiveTaxDate = formatDateInTimezone(
      new Date(),
      business.timezone,
    );

    const [itemRows] = await connection.execute<RequestItemForOrderRow[]>(
      `
        SELECT
          CAST(pori.product_id AS CHAR) AS productId,
          pori.product_name AS productName,
          pori.quantity,
          CAST(pori.unit_price AS CHAR) AS unitPrice,
          pori.notes,
          CAST(p.preparation_area_id AS CHAR) AS preparationAreaId,
          p.fulfillment_mode AS fulfillmentMode,
          CAST(p.tax_class_id AS CHAR) AS taxClassId,
          tc.code AS taxCode,
          tc.name AS taxName,
          tc.tax_type AS taxType,
          CAST(tr.rate AS CHAR) AS taxRate,
          p.price_includes_tax AS priceIncludesTax,
          (
            p.is_active = TRUE
            AND c.is_active = TRUE
            AND pa.is_active = TRUE
            AND EXISTS (
              SELECT 1
              FROM preparation_area_locations AS pal
              WHERE pal.business_id = p.business_id
                AND pal.preparation_area_id = p.preparation_area_id
                AND pal.location_id = ?
            )
            AND (
              p.tax_class_id IS NULL
              OR (
                tc.is_active = TRUE
                AND tr.id IS NOT NULL
              )
            )
          ) AS isOperationallyAvailable
        FROM public_order_request_items AS pori
        INNER JOIN products AS p
          ON p.business_id = pori.business_id
          AND p.id = pori.product_id
        INNER JOIN categories AS c
          ON c.business_id = p.business_id
          AND c.id = p.category_id
        INNER JOIN preparation_areas AS pa
          ON pa.business_id = p.business_id
          AND pa.id = p.preparation_area_id
        LEFT JOIN tax_classes AS tc
          ON tc.business_id = p.business_id
          AND tc.id = p.tax_class_id
        LEFT JOIN tax_rates AS tr
          ON tr.business_id = p.business_id
          AND tr.tax_class_id = p.tax_class_id
          AND tr.is_active = TRUE
          AND tr.valid_from <= ?
          AND (
            tr.valid_to IS NULL
            OR tr.valid_to >= ?
          )
        WHERE pori.business_id = ?
          AND pori.public_order_request_id = ?
        ORDER BY pori.id ASC
        FOR SHARE
      `,
      [
        currentRequest.locationId,
        effectiveTaxDate,
        effectiveTaxDate,
        businessId,
        requestId,
      ],
    );

    if (
      itemRows.length === 0 ||
      itemRows.some((item) => !item.isOperationallyAvailable)
    ) {
      await connection.rollback();

      return {
        kind: "PRODUCT_UNAVAILABLE",
      };
    }

    const resolvedCustomer =
      currentRequest.commercialCustomerId === null
        ? await resolveCommercialCustomer(connection, businessId, {
            customerName: currentRequest.customerName,
            customerPhone: currentRequest.customerPhone,
            customerEmail: currentRequest.customerEmail,
            sourceChannel: "PUBLIC_MENU",
          })
        : null;

    const commercialCustomerId =
      currentRequest.commercialCustomerId ?? resolvedCustomer?.id ?? null;

    const [orderResult] = await connection.execute<ResultSetHeader>(
      `
      INSERT INTO orders (
        business_id,
        location_id,
        commercial_customer_id,
        restaurant_table_id,
        opened_by_membership_id,
        service_type,
        source_channel,
        customer_count,
        customer_name,
        customer_phone,
        customer_email,
        notes
      )
      VALUES (
        ?,
        ?,
        ?,
        NULL,
        ?,
        ?,
        'PUBLIC_MENU',
        NULL,
        ?,
        ?,
        ?,
        ?
      )
    `,
      [
        businessId,
        currentRequest.locationId,
        commercialCustomerId,
        membershipId,
        currentRequest.serviceType,
        currentRequest.customerName,
        currentRequest.customerPhone,
        currentRequest.customerEmail,
        currentRequest.notes,
      ],
    );

    const orderId = orderResult.insertId.toString();

    await connection.execute<ResultSetHeader>(
      `
        INSERT INTO order_status_history (
          business_id,
          order_id,
          changed_by_membership_id,
          previous_status,
          new_status,
          reason
        )
        VALUES (
          ?,
          ?,
          ?,
          NULL,
          'OPEN',
          'Creada desde una solicitud del menú público'
        )
      `,
      [businessId, orderId, membershipId],
    );

    for (const item of itemRows) {
      const taxCalculation = calculateOrderItemTax({
        listedUnitPrice: item.unitPrice,
        taxRate: item.taxRate ?? "0.0000",
        priceIncludesTax: Boolean(item.priceIncludesTax),
      });

      // Evitar aceptar silenciosamente un total diferente del solicitado.
      // Ambos valores están expresados con dos decimales.
      if (taxCalculation.unitPrice !== item.unitPrice) {
        throw new AppError(
          "El cálculo tributario cambia el precio solicitado. Revisa la configuración de precios del menú antes de aceptar.",
          409,
          "PUBLIC_ORDER_REQUEST_PRICE_MISMATCH",
        );
      }

      await connection.execute<ResultSetHeader>(
        `
          INSERT INTO order_items (
            business_id,
            order_id,
            product_id,
            tax_class_id,
            preparation_area_id,
            fulfillment_mode,
            added_by_membership_id,
            product_name,
            quantity,
            unit_price,
            tax_code,
            tax_name,
            tax_type,
            tax_rate,
            price_includes_tax,
            unit_net_price,
            unit_tax_amount,
            notes
          )
          VALUES (
            ?, ?, ?, ?, ?, ?, ?, ?, ?,
            ?, ?, ?, ?, ?, ?, ?, ?, ?
          )
        `,
        [
          businessId,
          orderId,
          item.productId,
          item.taxClassId,
          item.preparationAreaId,
          item.fulfillmentMode,
          membershipId,
          item.productName,
          item.quantity,
          taxCalculation.unitPrice,
          item.taxCode,
          item.taxName,
          item.taxType,
          item.taxRate ?? "0.0000",
          Boolean(item.priceIncludesTax),
          taxCalculation.unitNetPrice,
          taxCalculation.unitTaxAmount,
          item.notes,
        ],
      );
    }

    await connection.execute<ResultSetHeader>(
      `
        UPDATE public_order_requests
        SET
          status = 'ACCEPTED',
          handled_by_membership_id = ?,
          order_id = ?,
          commercial_customer_id = COALESCE(
            commercial_customer_id,
            ?
          ),
          accepted_at = CURRENT_TIMESTAMP(3)
        WHERE
          business_id = ?
          AND id = ?
      `,
      [membershipId, orderId, commercialCustomerId, businessId, requestId],
    );

    if (currentRequest.serviceType === "DELIVERY") {
      const [deliveryResult] = await connection.execute<ResultSetHeader>(
        `
        INSERT INTO public_order_deliveries (
          business_id,
          public_order_request_id,
          order_id
        )
        VALUES (?, ?, ?)
      `,
        [businessId, requestId, orderId],
      );

      await connection.execute<ResultSetHeader>(
        `
      INSERT INTO public_order_delivery_status_history (
        business_id,
        delivery_id,
        changed_by_membership_id,
        previous_status,
        new_status,
        reason
      )
      VALUES (
        ?,
        ?,
        ?,
        NULL,
        'PENDING_ASSIGNMENT',
        'Domicilio creado al aceptar la solicitud pública'
      )
    `,
        [businessId, deliveryResult.insertId.toString(), membershipId],
      );
    }

    await connection.commit();

    const [updatedRequest, order] = await Promise.all([
      findPublicOrderRequestById(businessId, requestId),
      findOrderDetailById(businessId, orderId),
    ]);

    if (!updatedRequest || !order) {
      throw new Error("No fue posible recuperar la solicitud aceptada");
    }

    return {
      kind: "ACCEPTED",
      previousStatus: currentRequest.status,
      request: updatedRequest,
      order,
    };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
};

export {
  acceptPublicOrderRequestRecord,
  markPublicOrderRequestContacted,
  rejectPublicOrderRequestRecord,
};

export type { AcceptRequestResult, TransitionResult };
