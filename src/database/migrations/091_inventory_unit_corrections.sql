USE sazora_db;
ALTER TABLE inventory_movement_lines ADD COLUMN base_unit_snapshot VARCHAR(20) NULL;
CREATE TABLE inventory_unit_corrections (
 id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
 business_id BIGINT UNSIGNED NOT NULL,
 inventory_item_id BIGINT UNSIGNED NOT NULL,
 created_by_membership_id BIGINT UNSIGNED NOT NULL,
 operation_key VARCHAR(80) NOT NULL,
 reason VARCHAR(500) NOT NULL,
 previous_state JSON NOT NULL,
 corrected_state JSON NOT NULL,
 created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 UNIQUE KEY uq_unit_correction_operation(business_id,operation_key),
 FOREIGN KEY(business_id,inventory_item_id) REFERENCES inventory_items(business_id,id),
 FOREIGN KEY(business_id,created_by_membership_id) REFERENCES business_memberships(business_id,id)
);
INSERT INTO schema_migrations(migration_number,filename,checksum_sha256,execution_source,notes)
VALUES(91,'091_inventory_unit_corrections.sql',NULL,'MANUAL','Auditoria de correcciones excepcionales de unidad y unidad historica de movimientos.');
