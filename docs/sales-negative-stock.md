# Sales with insufficient inventory

Active catalog products remain available when a linked ingredient or finished
good has insufficient, zero, negative or missing stock at the sales location.
This applies to both ingredient consumption and finished goods, including the
public menu. Product/category/preparation-area inactivity still applies.

Reservations record demand without limiting it to physical stock. Confirmation
deducts the linked quantities at the order's location, creating the balance when
needed. Existing order-item deduction identities and transaction locks prevent
repeated confirmations from deducting twice. Cancellation and refund entries
restore quantities in the same location. No existing sales or stock are rewritten.

The commercial availability response retains `isInventoryTracked`. For tracked
products, `maxOrderQuantity` is the existing order-line limit (65535), rather than
a physical-stock cap; older clients consequently allow selling below zero.
Stock reports continue to show the actual negative balances.

Known local average cost is retained during sales below zero. After exact
depletion, the last valued movement at the same location supplies the cost. If
there is no known cost, quantities are deducted with nullable costs, using the
existing `UNVALUED_LEGACY` movement encoding and `UNVALUED` balance status.
Unknown costs are never recorded as zero or treated as known profit. Sales and
their refunds remain possible while valuation is pending.

Purchases, production outputs and transfers can replenish negative balances.
When an entry covers a deficit, the remaining balance is valued at that entry's
unit cost. The historical sale costs remain unchanged; the entry's before/after
snapshots preserve the valuation difference. Exact replenishment leaves quantity
and value zero with a null average cost. The purchase detail contract therefore
accepts a nullable resulting average. Ordinary positive-stock weighted averages
remain unchanged. This change requires no database migration.

Validation: disposable MySQL integration tests exercise catalog availability,
reservations, real order deductions and cancellations, concurrency, partial
refunds with unknown costs, missing location balances, purchases and production/
transfer entries through negative, zero and positive stock, plus non-sale guards.
