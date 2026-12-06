USE sazora_db;

CREATE TABLE order_prebills (
    id CHAR(36) NOT NULL,
    business_id BIGINT UNSIGNED NOT NULL,
    order_id BIGINT UNSIGNED NOT NULL,
    created_by_membership_id BIGINT UNSIGNED NOT NULL,

    content_snapshot JSON NOT NULL,
    pdf_content LONGBLOB NOT NULL,

    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    CONSTRAINT pk_order_prebills
        PRIMARY KEY (id),

    INDEX idx_order_prebills_order (
        business_id,
        order_id,
        created_at
    ),

    CONSTRAINT fk_order_prebills_order
        FOREIGN KEY (business_id, order_id)
        REFERENCES orders (business_id, id)
        ON DELETE RESTRICT,

    CONSTRAINT fk_order_prebills_membership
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
    81,
    '081_create_order_prebills.sql',
    NULL,
    'MANUAL',
    'Conserva precuentas con contenido y PDF independientes de cambios posteriores.'
);

SHOW CREATE TABLE order_prebills;
