-- Apply once after 084. No historical documents or print jobs are generated.
USE sazora_db;

CREATE TABLE order_advance_receipts (
 id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL PRIMARY KEY,
 business_id BIGINT UNSIGNED NOT NULL,
 location_id BIGINT UNSIGNED NOT NULL,
 order_id BIGINT UNSIGNED NOT NULL,
 payment_batch_id BIGINT UNSIGNED NOT NULL,
 request_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 content_snapshot JSON NOT NULL,
 confirmation_documents JSON NULL,
 confirmation_issue JSON NULL,
 print_requested_at DATETIME(3) NULL,
 created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 UNIQUE KEY uq_advance_receipt_batch (business_id,payment_batch_id),
 UNIQUE KEY uq_advance_receipt_scope (business_id,id),
 FOREIGN KEY (business_id,order_id) REFERENCES orders(business_id,id) ON DELETE RESTRICT,
 FOREIGN KEY (business_id,location_id) REFERENCES business_locations(business_id,id) ON DELETE RESTRICT,
 FOREIGN KEY (business_id,payment_batch_id) REFERENCES order_payment_batches(business_id,id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE order_advance_receipt_pdfs (
 business_id BIGINT UNSIGNED NOT NULL,
 receipt_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 paper_width SMALLINT UNSIGNED NOT NULL,
 pdf_content LONGBLOB NOT NULL,
 sha256 CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 PRIMARY KEY (business_id,receipt_id,paper_width),
 CHECK (paper_width IN (58,80)),
 FOREIGN KEY (business_id,receipt_id) REFERENCES order_advance_receipts(business_id,id) ON DELETE RESTRICT
) ENGINE=InnoDB;

INSERT INTO schema_migrations (migration_number,filename,checksum_sha256,execution_source,notes)
VALUES (85,'085_create_advance_payment_receipts.sql',NULL,'MANUAL','Comprobante anticipado inmutable por lote y confirmacion recuperable; sin trabajos automaticos.');
