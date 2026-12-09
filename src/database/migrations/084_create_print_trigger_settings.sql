-- Apply once after 083. Opt-in only; never queues historical documents.
USE sazora_db;

CREATE TABLE print_trigger_settings (
  business_id BIGINT UNSIGNED NOT NULL,
  location_id BIGINT UNSIGNED NOT NULL,
  kitchen_auto_print_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  sale_receipt_auto_print_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  kitchen_paper_width SMALLINT UNSIGNED NOT NULL DEFAULT 80,
  sale_receipt_paper_width SMALLINT UNSIGNED NOT NULL DEFAULT 80,
  updated_by_membership_id BIGINT UNSIGNED NOT NULL,
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (business_id,location_id),
  CHECK (kitchen_paper_width IN (58,80)),
  CHECK (sale_receipt_paper_width IN (58,80)),
  FOREIGN KEY (business_id,location_id) REFERENCES business_locations (business_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (business_id,updated_by_membership_id) REFERENCES business_memberships (business_id,id) ON DELETE RESTRICT
) ENGINE=InnoDB;

INSERT INTO schema_migrations (migration_number,filename,checksum_sha256,execution_source,notes)
VALUES (84,'084_create_print_trigger_settings.sql',NULL,'MANUAL','Preferencias opt-in por sede para disparadores solicitados desde Sazora Web. No imprime ni modifica documentos históricos.');
