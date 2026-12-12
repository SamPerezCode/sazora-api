-- Apply once after 085. Additive; does not revalue historical production or stock.
USE sazora_db;

ALTER TABLE production_orders ADD COLUMN additional_costs JSON NULL;

CREATE TABLE production_cost_details (
 business_id BIGINT UNSIGNED NOT NULL,
 movement_id BIGINT UNSIGNED NOT NULL,
 material_cost DECIMAL(24,6) NOT NULL,
 additional_cost DECIMAL(24,6) NOT NULL,
 estimated_additional_cost DECIMAL(24,6) NOT NULL,
 total_cost DECIMAL(24,6) NOT NULL,
 additional_costs JSON NOT NULL,
 created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 PRIMARY KEY (business_id,movement_id),
 FOREIGN KEY (business_id,movement_id) REFERENCES inventory_movements(business_id,id) ON DELETE RESTRICT,
 CHECK (material_cost>=0 AND additional_cost>=0 AND estimated_additional_cost>=0),
 CHECK (total_cost=material_cost+additional_cost AND estimated_additional_cost<=additional_cost)
) ENGINE=InnoDB;

CREATE TABLE inventory_assets (
 id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL PRIMARY KEY,
 business_id BIGINT UNSIGNED NOT NULL,
 location_id BIGINT UNSIGNED NOT NULL,
 code VARCHAR(80) NOT NULL,
 name VARCHAR(160) NOT NULL,
 category VARCHAR(20) NOT NULL,
 status VARCHAR(20) NOT NULL,
 acquisition_date DATE NULL,
 acquisition_cost DECIMAL(18,2) NULL,
 brand VARCHAR(100) NULL,
 model VARCHAR(100) NULL,
 serial_number VARCHAR(120) NULL,
 notes VARCHAR(1000) NULL,
 retirement_reason VARCHAR(500) NULL,
 version INT UNSIGNED NOT NULL DEFAULT 1,
 idempotency_key CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 request_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 created_by_membership_id BIGINT UNSIGNED NOT NULL,
 updated_by_membership_id BIGINT UNSIGNED NOT NULL,
 created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 UNIQUE KEY uq_inventory_asset_scope (business_id,id),
 UNIQUE KEY uq_inventory_asset_code (business_id,code),
 UNIQUE KEY uq_inventory_asset_request (business_id,idempotency_key),
 INDEX idx_inventory_asset_location (business_id,location_id,status),
 FOREIGN KEY (business_id,location_id) REFERENCES business_locations(business_id,id) ON DELETE RESTRICT,
 FOREIGN KEY (business_id,created_by_membership_id) REFERENCES business_memberships(business_id,id) ON DELETE RESTRICT,
 FOREIGN KEY (business_id,updated_by_membership_id) REFERENCES business_memberships(business_id,id) ON DELETE RESTRICT,
 CHECK (category IN ('OVEN','MACHINERY','FURNITURE','TOOL','OTHER')),
 CHECK (status IN ('OPERATIONAL','MAINTENANCE','RETIRED')),
 CHECK (acquisition_cost IS NULL OR acquisition_cost>=0),
 CHECK (status<>'RETIRED' OR (retirement_reason IS NOT NULL AND CHAR_LENGTH(TRIM(retirement_reason))>0))
) ENGINE=InnoDB;

CREATE TABLE inventory_asset_events (
 id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
 business_id BIGINT UNSIGNED NOT NULL,
 asset_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 membership_id BIGINT UNSIGNED NOT NULL,
 event_type VARCHAR(20) NOT NULL,
 detail JSON NOT NULL,
 created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 FOREIGN KEY (business_id,asset_id) REFERENCES inventory_assets(business_id,id) ON DELETE RESTRICT,
 FOREIGN KEY (business_id,membership_id) REFERENCES business_memberships(business_id,id) ON DELETE RESTRICT
) ENGINE=InnoDB;

INSERT INTO permissions(code,module,name,description,is_active) VALUES
 ('inventory.assets.read','inventory','Consultar equipos','Consultar maquinaria, mobiliario y su historial.',TRUE),
 ('inventory.assets.manage','inventory','Administrar equipos','Registrar, trasladar, actualizar y dar de baja equipos.',TRUE)
ON DUPLICATE KEY UPDATE is_active=TRUE;
INSERT INTO role_permissions(role_id,permission_id,is_active)
 SELECT r.id,p.id,TRUE FROM roles r CROSS JOIN permissions p
 WHERE r.is_active=TRUE AND r.code='ADMIN' AND p.code IN ('inventory.assets.read','inventory.assets.manage')
ON DUPLICATE KEY UPDATE is_active=TRUE;

INSERT INTO schema_migrations(migration_number,filename,checksum_sha256,execution_source,notes)
VALUES(86,'086_production_costs_and_inventory_assets.sql',NULL,'MANUAL','Costos adicionales por lote, equipos auditables y valor conjunto sin revaloracion historica.');
