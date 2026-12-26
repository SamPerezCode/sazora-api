USE sazora_db;

CREATE TABLE inventory_item_imports (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  business_id BIGINT UNSIGNED NOT NULL,
  location_id BIGINT UNSIGNED NOT NULL,
  created_by_membership_id BIGINT UNSIGNED NOT NULL,
  idempotency_key CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  request_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  result_json JSON NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_inventory_item_import_request (business_id,idempotency_key),
  CONSTRAINT fk_inventory_item_import_location FOREIGN KEY (business_id,location_id)
    REFERENCES business_locations (business_id,id),
  CONSTRAINT fk_inventory_item_import_actor FOREIGN KEY (business_id,created_by_membership_id)
    REFERENCES business_memberships (business_id,id)
);

INSERT INTO schema_migrations (migration_number,filename,checksum_sha256,execution_source,notes)
VALUES (89,'089_inventory_item_imports.sql',NULL,'MANUAL',
  'Importacion atomica de articulos, presentaciones y saldos iniciales desde Excel con idempotencia.');
