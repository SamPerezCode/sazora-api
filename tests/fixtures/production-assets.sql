-- Used only after printing-base.sql in a private disposable MySQL.
CREATE TABLE users(id BIGINT UNSIGNED PRIMARY KEY,full_name VARCHAR(120));
INSERT INTO users VALUES(1,'Fictional operator'),(2,'Other operator');
ALTER TABLE business_memberships ADD COLUMN user_id BIGINT UNSIGNED DEFAULT 1;
UPDATE business_locations SET location_type='PRODUCTION_WAREHOUSE',is_production_location=TRUE WHERE id IN(1,2);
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
CREATE TABLE production_orders(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,business_id BIGINT UNSIGNED NOT NULL,recipe_id BIGINT UNSIGNED,location_id BIGINT UNSIGNED,status VARCHAR(30),batch_quantity DECIMAL(18,3),
 recipe_code_snapshot VARCHAR(80),recipe_name_snapshot VARCHAR(120),planned_for DATETIME(3),notes VARCHAR(1000),inventory_movement_id BIGINT UNSIGNED,
 version INT DEFAULT 1,created_by_membership_id BIGINT UNSIGNED,updated_by_membership_id BIGINT UNSIGNED,started_by_membership_id BIGINT UNSIGNED,
 completed_by_membership_id BIGINT UNSIGNED,cancelled_by_membership_id BIGINT UNSIGNED,created_at DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3),updated_at DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3),
 started_at DATETIME(3),completed_at DATETIME(3),cancelled_at DATETIME(3),cancellation_reason VARCHAR(500),UNIQUE(business_id,id));
CREATE TABLE production_order_inputs(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,business_id BIGINT UNSIGNED,production_order_id BIGINT UNSIGNED,inventory_item_id BIGINT UNSIGNED,
 item_name_snapshot VARCHAR(160),item_sku_snapshot VARCHAR(80),base_unit_snapshot VARCHAR(30),planned_quantity DECIMAL(18,3),actual_quantity DECIMAL(18,3));
CREATE TABLE production_order_outputs(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,business_id BIGINT UNSIGNED,production_order_id BIGINT UNSIGNED,inventory_item_id BIGINT UNSIGNED,
 item_name_snapshot VARCHAR(160),item_sku_snapshot VARCHAR(80),base_unit_snapshot VARCHAR(30),planned_quantity DECIMAL(18,3),actual_quantity DECIMAL(18,3),cost_allocation_percentage DECIMAL(12,6));
CREATE TABLE production_order_waste_records(id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,business_id BIGINT UNSIGNED,production_order_id BIGINT UNSIGNED,inventory_movement_id BIGINT UNSIGNED);
