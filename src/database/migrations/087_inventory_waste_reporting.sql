-- Apply once after 086. Historical reasons remain unknown; costs are never recalculated.
USE sazora_db;

ALTER TABLE inventory_movements
  ADD COLUMN waste_reason_code VARCHAR(32) NULL,
  ADD CONSTRAINT chk_inventory_waste_reason CHECK (
    waste_reason_code IS NULL OR
    (movement_type = 'WASTE' AND waste_reason_code IN
      ('EXPIRED','QUALITY_LOSS','DAMAGED','UNUSABLE_SURPLUS','OTHER'))
  ),
  ADD INDEX idx_inventory_waste_period (business_id,movement_type,created_at,location_id);

INSERT INTO schema_migrations
  (migration_number,filename,checksum_sha256,execution_source,notes)
VALUES (87,'087_inventory_waste_reporting.sql',NULL,'MANUAL',
  'Motivos de merma y consultas por periodo; conserva costos y movimientos históricos.');
