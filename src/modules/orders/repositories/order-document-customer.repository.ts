import type { PoolConnection, RowDataPacket } from "mysql2/promise";

export interface OrderDocumentCustomer {
  name: string | null;
  phone: string | null;
  email: string | null;
  address: string | null;
}
interface CustomerRow extends RowDataPacket, OrderDocumentCustomer {
  serviceType: string;
}

// Resolve only within this business and freeze the result into each new
// document. Later edits to a customer must not rewrite an issued copy.
const readOrderDocumentCustomer = async (
  db: Pick<PoolConnection, "execute">,
  businessId: string,
  orderId: string,
): Promise<OrderDocumentCustomer> => {
  const [rows] = await db.execute<CustomerRow[]>(
    `SELECT o.service_type serviceType,
      COALESCE(NULLIF(TRIM(o.customer_name),''),NULLIF(TRIM(r.customer_name),''),NULLIF(TRIM(c.legal_name),'')) name,
      COALESCE(NULLIF(TRIM(o.customer_phone),''),NULLIF(TRIM(r.customer_phone),''),NULLIF(TRIM(c.billing_phone),'')) phone,
      COALESCE(NULLIF(TRIM(o.customer_email),''),NULLIF(TRIM(r.customer_email),''),NULLIF(TRIM(c.billing_email),'')) email,
      COALESCE(NULLIF(TRIM(r.delivery_address),''),NULLIF(TRIM(c.fiscal_address),'')) address
    FROM orders o
    LEFT JOIN public_order_requests r ON r.business_id=o.business_id AND r.order_id=o.id
      AND r.id=(SELECT MAX(source.id) FROM public_order_requests source WHERE source.business_id=o.business_id AND source.order_id=o.id)
    LEFT JOIN commercial_customers c ON c.business_id=o.business_id AND c.id=o.commercial_customer_id
    WHERE o.business_id=? AND o.id=? LIMIT 1`,
    [businessId, orderId],
  );
  const row = rows[0];
  if (!row) return { name: null, phone: null, email: null, address: null };
  let address = row.address;
  if (row.serviceType === "DELIVERY") {
    const [receipts] = await db.execute<
      (RowDataPacket & { address: string | null })[]
    >(
      `SELECT NULLIF(NULLIF(JSON_UNQUOTE(JSON_EXTRACT(content_snapshot,'$.order.deliveryAddress')),'null'),'') address
       FROM order_advance_receipts WHERE business_id=? AND order_id=? LIMIT 1`,
      [businessId, orderId],
    );
    address = receipts[0]?.address ?? address;
  }
  return { name: row.name, phone: row.phone, email: row.email, address };
};
export { readOrderDocumentCustomer };
