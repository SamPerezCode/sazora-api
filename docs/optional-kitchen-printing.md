# Optional kitchen ticket printing

Each sending action offers an inline **Imprimir comanda** checkbox, checked by
default. Unchecking it skips the automatic paper output while still confirming
the order, deducting inventory and creating the preparation tickets. No extra
confirmation dialog is introduced. The choice is independent of payment receipt
printing and the existing kitchen workflow/configuration.

The control is present for table orders and additions, quick checkout, pickup,
delivery and public-menu requests. It appears beside sending actions or the
existing payment action that confirms preparation. Narrow layouts put the
checkbox above the action, with an explicit unchecked button label. New orders
and subsequent sending actions start checked.

Initial confirmations and additions save a per-action opt-out in their existing
local printing journals before the commercial POST. Recovery never creates a
document or print job for an action marked `printKitchen: false`. The temporary
per-order UI preference resets after a successful sending action; submitted
journals retain their choice. Normal automatic-print behavior remains the default
for older journals and callers that omit the choice. Explicit printing afterwards
remains available through the existing print actions.

Coordinated pickup/delivery payments accept optional `printKitchen` independently
of `printReceipt`. The immutable advance-receipt JSON snapshot stores
`kitchenAutoPrintRequested`, defaulting to true. When false, flow reads, replay and
preparation-only retries omit kitchen print triggers while preserving preparation
documents and any separately requested payment receipt. Clients also filter
unsubmitted kitchen tasks from recovered journals when either the original body
or server snapshot opts out; known jobs retain their identities. Older snapshots
without the new field retain printing behavior. No database migration is needed.

Validation covers checked UI defaults, independent receipt/kitchen choices,
table/quick/public confirmation, additions, lost responses, local journal write
failure, replay, a new browser recovering the server choice, and backend
confirmation-only retries. Test fixtures are fictional and use disposable MySQL.
