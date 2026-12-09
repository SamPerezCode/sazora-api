-- Apply once, after 082. Additive only: does not alter orders, sales or historical documents.
USE sazora_db;

CREATE TABLE print_scope_locks (
    business_id BIGINT UNSIGNED NOT NULL,
    location_id BIGINT UNSIGNED NOT NULL,
    PRIMARY KEY (business_id, location_id),
    FOREIGN KEY (business_id, location_id) REFERENCES business_locations (business_id, id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE print_agent_pairings (
    id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL PRIMARY KEY,
    business_id BIGINT UNSIGNED NOT NULL,
    location_id BIGINT UNSIGNED NOT NULL,
    name VARCHAR(120) NOT NULL,
    enrollment_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL UNIQUE,
    created_by_membership_id BIGINT UNSIGNED NOT NULL,
    expires_at DATETIME(3) NOT NULL,
    consumed_at DATETIME(3) NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    FOREIGN KEY (business_id, location_id) REFERENCES business_locations (business_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (business_id, created_by_membership_id) REFERENCES business_memberships (business_id, id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE print_agents (
    id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL PRIMARY KEY,
    business_id BIGINT UNSIGNED NOT NULL,
    location_id BIGINT UNSIGNED NOT NULL,
    installation_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    name VARCHAR(120) NOT NULL,
    credential_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL UNIQUE,
    revoked_at DATETIME(3) NULL,
    active_installation_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin
        GENERATED ALWAYS AS (IF(revoked_at IS NULL,installation_id,NULL)) STORED,
    last_seen_at DATETIME(3) NULL,
    created_at DATETIME(3) NOT NULL,
    UNIQUE KEY uq_print_agent_scope (business_id, location_id, id),
    UNIQUE KEY uq_print_active_installation (active_installation_id),
    INDEX idx_print_agents_location (business_id, location_id),
    FOREIGN KEY (business_id, location_id) REFERENCES business_locations (business_id, id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE print_printers (
    id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL PRIMARY KEY,
    business_id BIGINT UNSIGNED NOT NULL,
    location_id BIGINT UNSIGNED NOT NULL,
    agent_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    name VARCHAR(120) NOT NULL,
    local_queue_name VARCHAR(190) NOT NULL,
    profile JSON NOT NULL,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    active_job_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
    UNIQUE KEY uq_print_printer_scope (business_id, location_id, id),
    UNIQUE KEY uq_print_queue_owner (agent_id, local_queue_name),
    FOREIGN KEY (business_id, location_id, agent_id) REFERENCES print_agents (business_id, location_id, id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE print_destination_bindings (
    business_id BIGINT UNSIGNED NOT NULL,
    location_id BIGINT UNSIGNED NOT NULL,
    destination_key VARCHAR(80) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    destination JSON NOT NULL,
    printer_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    PRIMARY KEY (business_id, location_id, destination_key),
    FOREIGN KEY (business_id, location_id, printer_id) REFERENCES print_printers (business_id, location_id, id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE print_artifacts (
    id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL PRIMARY KEY,
    business_id BIGINT UNSIGNED NOT NULL,
    location_id BIGINT UNSIGNED NOT NULL,
    source_key VARCHAR(190) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    source_reference JSON NOT NULL,
    paper_width SMALLINT UNSIGNED NOT NULL,
    pdf_content LONGBLOB NOT NULL,
    byte_length INT UNSIGNED NOT NULL,
    sha256 CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    source_schema_version INT UNSIGNED NULL,
    source_template_version INT UNSIGNED NULL,
    UNIQUE KEY uq_print_artifact_source (business_id, location_id, source_key),
    UNIQUE KEY uq_print_artifact_scope (business_id, location_id, id),
    CHECK (paper_width IN (58,80)),
    CHECK (byte_length > 0 AND byte_length <= 10485760),
    FOREIGN KEY (business_id, location_id) REFERENCES business_locations (business_id, id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE print_jobs (
    id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL PRIMARY KEY,
    business_id BIGINT UNSIGNED NOT NULL,
    location_id BIGINT UNSIGNED NOT NULL,
    artifact_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    agent_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    printer_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    printer_snapshot JSON NOT NULL,
    destination JSON NOT NULL,
    idempotency_key CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    request_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    initial_document_key CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
    original_job_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
    reason VARCHAR(500) NULL,
    state VARCHAR(32) NOT NULL,
    active_attempt_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
    created_by_membership_id BIGINT UNSIGNED NOT NULL,
    created_at DATETIME(3) NOT NULL,
    updated_at DATETIME(3) NOT NULL,
    physically_confirmed_at DATETIME(3) NULL,
    UNIQUE KEY uq_print_job_key (business_id, idempotency_key),
    UNIQUE KEY uq_print_initial_document (business_id, initial_document_key),
    INDEX idx_print_job_claim (business_id, location_id, agent_id, state, created_at),
    FOREIGN KEY (business_id, location_id, artifact_id) REFERENCES print_artifacts (business_id, location_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (business_id, location_id, printer_id) REFERENCES print_printers (business_id, location_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (business_id, location_id, agent_id) REFERENCES print_agents (business_id, location_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (original_job_id) REFERENCES print_jobs (id) ON DELETE RESTRICT,
    FOREIGN KEY (business_id, created_by_membership_id) REFERENCES business_memberships (business_id, id) ON DELETE RESTRICT,
    CHECK (state IN ('QUEUED','RESERVED','DISPATCH_AUTHORIZED','EXECUTION_FINISHED','PHYSICALLY_CONFIRMED','FAILED_BEFORE_SEND','OUTCOME_UNKNOWN','CANCELLED'))
) ENGINE=InnoDB;

CREATE TABLE print_attempts (
    id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL PRIMARY KEY,
    job_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    agent_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    claim_request_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    lease_token_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    lease_expires_at DATETIME(3) NOT NULL,
    received_at DATETIME(3) NULL,
    dispatch_authorized_at DATETIME(3) NULL,
    result JSON NULL,
    result_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
    closed_at DATETIME(3) NULL,
    created_at DATETIME(3) NOT NULL,
    UNIQUE KEY uq_print_claim_request (agent_id, claim_request_id),
    INDEX idx_print_attempt_job (job_id, created_at),
    FOREIGN KEY (job_id) REFERENCES print_jobs (id) ON DELETE RESTRICT,
    FOREIGN KEY (agent_id) REFERENCES print_agents (id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE print_events (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    business_id BIGINT UNSIGNED NOT NULL,
    location_id BIGINT UNSIGNED NOT NULL,
    job_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
    agent_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
    membership_id BIGINT UNSIGNED NULL,
    event_type VARCHAR(80) NOT NULL,
    detail JSON NOT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    INDEX idx_print_event_job (business_id, location_id, job_id, id),
    FOREIGN KEY (business_id, location_id) REFERENCES business_locations (business_id, id) ON DELETE RESTRICT
) ENGINE=InnoDB;

INSERT INTO permissions (code, module, name, description, is_active) VALUES
('print.agents.manage','printing','Administrar agentes','Emparejar y revocar agentes por sede.',TRUE),
('print.settings.manage','printing','Configurar destinos','Asignar impresoras a destinos por sede.',TRUE),
('print.jobs.read','printing','Consultar impresiones','Consultar trabajos e intentos físicos.',TRUE),
('print.jobs.create','printing','Solicitar impresión','Crear trabajos de documentos existentes.',TRUE),
('print.jobs.reprint','printing','Reimprimir documentos','Solicitar copias explícitas con motivo.',TRUE),
('print.jobs.confirm','printing','Verificar papel','Resolver resultados físicos y confirmar papel.',TRUE)
ON DUPLICATE KEY UPDATE is_active=TRUE;

INSERT INTO role_permissions (role_id, permission_id, is_active)
SELECT r.id,p.id,TRUE FROM roles r CROSS JOIN permissions p
WHERE r.is_active=TRUE AND p.is_active=TRUE AND p.module='printing'
AND (r.code='ADMIN' OR (r.code IN ('CASHIER','KITCHEN') AND p.code IN ('print.jobs.read','print.jobs.create','print.jobs.reprint','print.jobs.confirm')))
ON DUPLICATE KEY UPDATE is_active=TRUE;

INSERT INTO schema_migrations (migration_number, filename, checksum_sha256, execution_source, notes)
VALUES (83,'083_create_remote_printing.sql',NULL,'MANUAL','Agentes revocables, múltiples impresoras/destinos, PDF inmutable y cola física con intentos auditados.');
