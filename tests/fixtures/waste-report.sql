CREATE TABLE inventory_items(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,business_id BIGINT UNSIGNED NOT NULL,sku VARCHAR(80),name VARCHAR(160),
 item_type VARCHAR(30),base_unit VARCHAR(30),current_stock DECIMAL(18,3) DEFAULT 0,minimum_stock DECIMAL(18,3) DEFAULT 0,is_active BOOLEAN DEFAULT TRUE,
 UNIQUE(business_id,id));
CREATE TABLE inventory_location_balances(
 business_id BIGINT UNSIGNED NOT NULL,location_id BIGINT UNSIGNED NOT NULL,inventory_item_id BIGINT UNSIGNED NOT NULL,
 current_stock DECIMAL(18,3) DEFAULT 0,minimum_stock DECIMAL(18,3) DEFAULT 0,average_unit_cost DECIMAL(24,6),inventory_value DECIMAL(24,6),
 valuation_status VARCHAR(20),migrated_from_legacy BOOLEAN DEFAULT FALSE,updated_at DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3),
 PRIMARY KEY(business_id,location_id,inventory_item_id));
CREATE TABLE inventory_movements(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,business_id BIGINT UNSIGNED NOT NULL,location_id BIGINT UNSIGNED,movement_type VARCHAR(30),return_kind VARCHAR(30),
 source_type VARCHAR(40),source_id BIGINT UNSIGNED,external_reference VARCHAR(120),notes VARCHAR(1000),created_by_membership_id BIGINT UNSIGNED,
 created_at DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3),UNIQUE(business_id,id));
CREATE TABLE inventory_movement_lines(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,business_id BIGINT UNSIGNED NOT NULL,movement_id BIGINT UNSIGNED,inventory_item_id BIGINT UNSIGNED,direction VARCHAR(5),
 base_unit_snapshot VARCHAR(20),quantity DECIMAL(18,3),unit_cost DECIMAL(24,6),total_cost DECIMAL(24,6),balance_before DECIMAL(18,3),balance_after DECIMAL(18,3),
 average_unit_cost_before DECIMAL(24,6),average_unit_cost_after DECIMAL(24,6),inventory_value_before DECIMAL(24,6),inventory_value_after DECIMAL(24,6),cost_status VARCHAR(30),notes VARCHAR(1000),created_at DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3));

ALTER TABLE inventory_items ADD created_at DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3), ADD updated_at DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3);
CREATE TABLE schema_migrations(migration_number INT PRIMARY KEY,filename VARCHAR(255),checksum_sha256 VARCHAR(64),execution_source VARCHAR(20),notes VARCHAR(500));
