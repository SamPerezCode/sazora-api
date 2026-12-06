USE sazora_db;

CREATE TABLE sale_receipts (
    id CHAR(36) NOT NULL,
    business_id BIGINT UNSIGNED NOT NULL,
    sale_id BIGINT UNSIGNED NOT NULL,
    paper_width SMALLINT UNSIGNED NOT NULL,
    created_by_membership_id BIGINT UNSIGNED NOT NULL,

    content_snapshot JSON NOT NULL,
    pdf_content LONGBLOB NOT NULL,

    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    CONSTRAINT pk_sale_receipts
        PRIMARY KEY (id),

    CONSTRAINT uq_sale_receipts_sale_paper
        UNIQUE (business_id, sale_id, paper_width),

    CONSTRAINT chk_sale_receipts_paper_width
        CHECK (paper_width IN (58, 80)),

    CONSTRAINT fk_sale_receipts_sale
        FOREIGN KEY (business_id, sale_id)
        REFERENCES sales (business_id, id)
        ON DELETE RESTRICT,

    CONSTRAINT fk_sale_receipts_membership
        FOREIGN KEY (business_id, created_by_membership_id)
        REFERENCES business_memberships (business_id, id)
        ON DELETE RESTRICT
);

INSERT INTO schema_migrations (
    migration_number,
    filename,
    checksum_sha256,
    execution_source,
    notes
)
VALUES (
    82,
    '082_create_sale_receipts.sql',
    NULL,
    'MANUAL',
    'Conserva comprobantes de venta y su PDF por formato de papel.'
);

SHOW CREATE TABLE sale_receipts;
