import type { RowDataPacket } from "mysql2/promise";
import { databasePool } from "../../../database/pool";
import {
  decimalToScaledBigInt,
  scaledBigIntToDecimal,
} from "../../../shared/math/fixed-decimal";
import type {
  CashPaymentActivity,
  PaymentMethodReconciliation,
} from "../cash-session-reconciliation.types";

type ActivityRow = RowDataPacket &
  Omit<CashPaymentActivity, "recordedBy"> & {
    membershipId: string;
    fullName: string;
  };
const findCashPaymentActivity = async (
  businessId: string,
  cashSessionId: string,
): Promise<CashPaymentActivity[]> => {
  const [rows] = await databasePool.execute<ActivityRow[]>(
    `
 WITH scope AS (SELECT ? AS businessId, ? AS cashSessionId), events AS (
 SELECT CONCAT('ORDER_PAYMENT:',op.id) id,'RECEIPT' kind,op.payment_method_code paymentMethodCode,
 op.payment_method_name paymentMethodName,op.payment_type paymentType,op.amount amount,op.reference reference,
 CONCAT('Pago del pedido #',b.order_id) reason,'ORDER_PAYMENT' sourceType,CAST(op.id AS CHAR) sourceId,
 op.paid_at occurredAt,op.processed_by_membership_id membershipId,'RECORDED' sessionAttribution
 FROM scope x JOIN order_payment_batches b ON b.business_id=x.businessId AND b.cash_session_id=x.cashSessionId
 JOIN order_payments op ON op.business_id=b.business_id AND op.payment_batch_id=b.id
 UNION ALL
 SELECT CONCAT('SALE_PAYMENT:',sp.id),'RECEIPT',sp.payment_method_code,sp.payment_method_name,sp.payment_type,sp.amount,sp.reference,
 CONCAT('Pago de la venta #',s.id),'SALE_PAYMENT',CAST(sp.id AS CHAR),sp.paid_at,sp.processed_by_membership_id,'RECORDED'
 FROM scope x JOIN sales s ON s.business_id=x.businessId AND s.cash_session_id=x.cashSessionId
 JOIN sale_payments sp ON sp.business_id=s.business_id AND sp.sale_id=s.id
 WHERE NOT EXISTS(SELECT 1 FROM order_payments op WHERE op.business_id=sp.business_id AND op.sale_payment_id=sp.id)
 UNION ALL
 SELECT CONCAT('SALE_VOID:',v.id),'VOID',v.payment_method_code,v.payment_method_name,v.payment_type,v.amount,v.reference,
 v.reason,'SALE_VOID_PAYMENT',CAST(v.id AS CHAR),v.created_at,v.processed_by_membership_id,'RECORDED'
 FROM scope x JOIN sale_void_payments v ON v.business_id=x.businessId AND v.cash_session_id=x.cashSessionId
 UNION ALL
 SELECT CONCAT('SALE_REFUND:',rp.id),'REFUND',rp.payment_method_code,rp.payment_method_name,rp.payment_type,rp.amount,rp.reference,
 r.reason,'SALE_REFUND',CAST(r.id AS CHAR),r.refunded_at,rp.processed_by_membership_id,'RECORDED'
 FROM scope x JOIN sale_refunds r ON r.business_id=x.businessId AND r.cash_session_id=x.cashSessionId
 JOIN sale_refund_payments rp ON rp.business_id=r.business_id AND rp.refund_id=r.id
 UNION ALL
 SELECT CONCAT('ORDER_REFUND:',rl.id),'REFUND',rl.payment_method_code,rl.payment_method_name,rl.payment_type,rl.amount,rl.reference,
 r.reason,'ORDER_PAYMENT_REFUND',CAST(r.id AS CHAR),r.refunded_at,r.processed_by_membership_id,
 IF(r.cash_session_id IS NULL,'ORIGINAL_PAYMENT','RECORDED')
 FROM scope x JOIN order_payment_refunds r ON r.business_id=x.businessId
 JOIN order_payment_batches b ON b.business_id=r.business_id AND b.id=r.payment_batch_id
 JOIN order_payment_refund_lines rl ON rl.business_id=r.business_id AND rl.refund_id=r.id
 WHERE COALESCE(r.cash_session_id,b.cash_session_id)=x.cashSessionId
 )
 SELECT e.id,e.kind,e.paymentMethodCode,e.paymentMethodName,e.paymentType,CAST(e.amount AS CHAR) amount,
 e.reference,e.reason,e.sourceType,e.sourceId,e.occurredAt,CAST(e.membershipId AS CHAR) membershipId,
 COALESCE(u.full_name,'Usuario no disponible') fullName,e.sessionAttribution
 FROM events e CROSS JOIN scope x
 LEFT JOIN business_memberships m ON m.business_id=x.businessId AND m.id=e.membershipId
 LEFT JOIN users u ON u.id=m.user_id
 ORDER BY e.occurredAt DESC,e.id DESC
 `,
    [businessId, cashSessionId],
  );
  return rows.map((r) => ({
    id: r.id,
    kind: r.kind,
    paymentMethodCode: r.paymentMethodCode,
    paymentMethodName: r.paymentMethodName,
    paymentType: r.paymentType,
    amount: r.amount,
    reference: r.reference,
    reason: r.reason,
    sourceType: r.sourceType,
    sourceId: r.sourceId,
    occurredAt: r.occurredAt,
    recordedBy: { membershipId: r.membershipId, fullName: r.fullName },
    sessionAttribution: r.sessionAttribution,
  }));
};
const summarizeCashPayments = (
  activity: readonly CashPaymentActivity[],
): PaymentMethodReconciliation[] => {
  const groups = new Map<
    string,
    {
      entry: CashPaymentActivity;
      received: bigint;
      voided: bigint;
      refunded: bigint;
    }
  >();
  for (const e of activity) {
    const key = JSON.stringify([
      e.paymentMethodCode,
      e.paymentMethodName,
      e.paymentType,
    ]);
    const group = groups.get(key) ?? {
      entry: e,
      received: 0n,
      voided: 0n,
      refunded: 0n,
    };
    const amount = decimalToScaledBigInt(e.amount, 6);
    if (e.kind === "RECEIPT") group.received += amount;
    else if (e.kind === "VOID") group.voided += amount;
    else group.refunded += amount;
    groups.set(key, group);
  }
  return [...groups.values()]
    .map(({ entry, received, voided, refunded }) => ({
      paymentMethodCode: entry.paymentMethodCode,
      paymentMethodName: entry.paymentMethodName,
      paymentType: entry.paymentType,
      receivedAmount: scaledBigIntToDecimal(received, 6),
      voidedAmount: scaledBigIntToDecimal(voided, 6),
      refundedAmount: scaledBigIntToDecimal(refunded, 6),
      netAmount: scaledBigIntToDecimal(received - voided - refunded, 6),
    }))
    .sort(
      (a, b) =>
        a.paymentMethodName.localeCompare(b.paymentMethodName) ||
        a.paymentMethodCode.localeCompare(b.paymentMethodCode),
    );
};
export { findCashPaymentActivity, summarizeCashPayments };
