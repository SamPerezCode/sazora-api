# Customer details in documents and administrator user editing

New kitchen documents, prebills, advance payment receipts and final sale receipts capture available customer name, phone, email and address. Table orders keep the table name as well. Contact fields use the order first, then the linked public-menu request, then the commercial customer profile, always within the business. Delivery uses the verified operational address from an advance receipt when available. Empty fields are omitted from the printed document.

Customer details are stored in the document snapshot at issue. Existing documents and reprints retain their issued snapshot and PDF; editing a customer does not rewrite an older document. The optional fields keep older snapshots compatible. No database migration is required.

In employee management, every business administrator can edit name, email and password, including another administrator or their own account. The edit endpoint requires the ADMIN role and employees.manage permission. Access remains scoped to business membership. Existing protection against editing identities shared across businesses remains in force.

Both password fields are optional for an identity-only edit. A password change requires matching confirmation, at least 12 characters and at most 72 UTF-8 bytes. The existing bcrypt password hashing is reused. Changing the password increments that user's authentication version and invalidates unused password reset links. An email change also invalidates reset links. Name-only edits retain the password and current sessions. No password or hash is returned in the API response. Role/status editing and last-administrator protections are unchanged.

Validation: isolated MySQL integration suites cover customer precedence, tenant scope, frozen reprints, administrator editing, password hashing/session revocation, email conflicts and password validation. Frontend component tests cover optional password fields, identity-only submission and confirmation errors. Generated fictional PDF samples cover table, pickup and delivery at 58 and 80 mm.
