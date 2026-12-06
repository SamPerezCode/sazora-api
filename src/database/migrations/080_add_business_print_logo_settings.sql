-- Migración 080:
-- Configura la inclusión del logo en documentos de impresión.
-- Las opciones comienzan deshabilitadas.

USE sazora_db;

ALTER TABLE business_settings
    ADD COLUMN show_logo_on_kitchen_tickets BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN show_logo_on_receipts BOOLEAN NOT NULL DEFAULT FALSE,

    ADD CONSTRAINT chk_business_settings_kitchen_logo
        CHECK (show_logo_on_kitchen_tickets IN (0, 1)),

    ADD CONSTRAINT chk_business_settings_receipt_logo
        CHECK (show_logo_on_receipts IN (0, 1));

INSERT INTO schema_migrations (
    migration_number,
    filename,
    checksum_sha256,
    execution_source,
    notes
)
VALUES (
    80,
    '080_add_business_print_logo_settings.sql',
    NULL,
    'MANUAL',
    'Agrega preferencias independientes de logo para comandas y comprobantes.'
);

SELECT
    business_id,
    show_logo_on_kitchen_tickets,
    show_logo_on_receipts
FROM business_settings
ORDER BY business_id;
