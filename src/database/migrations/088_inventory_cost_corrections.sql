-- Apply once after 087. Existing valuation events remain unchanged.
USE sazora_db;

ALTER TABLE inventory_valuation_events
  ADD COLUMN idempotency_key CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
  ADD COLUMN request_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
  ADD UNIQUE KEY uq_inventory_cost_correction_key (business_id, idempotency_key),
  ADD CONSTRAINT chk_inventory_cost_correction_request CHECK (
    (idempotency_key IS NULL AND request_hash IS NULL) OR
    (event_type = 'COST_CORRECTION' AND idempotency_key IS NOT NULL AND request_hash IS NOT NULL)
  );

INSERT INTO schema_migrations
  (migration_number,filename,checksum_sha256,execution_source,notes)
VALUES (88,'088_inventory_cost_corrections.sql',NULL,'MANUAL',
  'Correcciones de costo por ubicacion, atomicas e idempotentes, sin cambiar cantidades ni costos historicos.');
