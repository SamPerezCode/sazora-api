-- Additive fixture for a disposable local MySQL only. All money is fictional.
ALTER TABLE businesses ADD currency_code VARCHAR(3) DEFAULT 'COP', ADD timezone VARCHAR(50) DEFAULT 'America/Bogota';
ALTER TABLE business_settings ADD tax_id VARCHAR(50), ADD address VARCHAR(200), ADD phone VARCHAR(40), ADD show_logo_on_receipts BOOLEAN DEFAULT FALSE;
ALTER TABLE orders ADD customer_name VARCHAR(120), ADD customer_phone VARCHAR(40), ADD payment_verified_at DATETIME(3), ADD confirmed_at DATETIME(3);
ALTER TABLE order_items ADD order_id BIGINT UNSIGNED, ADD product_id BIGINT UNSIGNED, ADD preparation_area_id BIGINT UNSIGNED,
 ADD status VARCHAR(30) DEFAULT 'ACTIVE', ADD unit_price DECIMAL(18,2) DEFAULT 2160,
 ADD unit_net_price DECIMAL(18,6) DEFAULT 2000, ADD unit_tax_amount DECIMAL(18,6) DEFAULT 160,
 ADD tax_name VARCHAR(120) DEFAULT 'IVA prueba', ADD tax_rate DECIMAL(10,4) DEFAULT 8, ADD price_includes_tax BOOLEAN DEFAULT TRUE;
CREATE TABLE public_order_requests(id BIGINT UNSIGNED PRIMARY KEY,business_id BIGINT UNSIGNED,order_id BIGINT UNSIGNED,delivery_address VARCHAR(300));
CREATE TABLE cash_registers(id BIGINT UNSIGNED PRIMARY KEY,business_id BIGINT UNSIGNED,location_id BIGINT UNSIGNED);
CREATE TABLE cash_sessions(id BIGINT UNSIGNED PRIMARY KEY,business_id BIGINT UNSIGNED,cash_register_id BIGINT UNSIGNED,status VARCHAR(20));
CREATE TABLE payment_methods(id BIGINT UNSIGNED PRIMARY KEY,business_id BIGINT UNSIGNED,code VARCHAR(30),name VARCHAR(120),payment_type VARCHAR(20),requires_reference BOOLEAN,affects_cash BOOLEAN,allows_change BOOLEAN,is_active BOOLEAN);
CREATE TABLE order_payment_batches(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,business_id BIGINT UNSIGNED,order_id BIGINT UNSIGNED,cash_session_id BIGINT UNSIGNED,verified_by_membership_id BIGINT UNSIGNED,
 sale_id BIGINT UNSIGNED NULL,status VARCHAR(30),idempotency_key VARCHAR(100),paid_total DECIMAL(18,2),change_total DECIMAL(18,2),
 verified_at DATETIME(3),consumed_at DATETIME(3),refunded_at DATETIME(3),voided_at DATETIME(3),
 created_at DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3),updated_at DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3),
 UNIQUE(business_id,id),UNIQUE(business_id,order_id),UNIQUE(business_id,idempotency_key));
CREATE TABLE order_payments(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,business_id BIGINT UNSIGNED,payment_batch_id BIGINT UNSIGNED,payment_method_id BIGINT UNSIGNED,processed_by_membership_id BIGINT UNSIGNED,
 cash_movement_id BIGINT UNSIGNED NULL,sale_payment_id BIGINT UNSIGNED NULL,payment_method_code VARCHAR(30),payment_method_name VARCHAR(120),payment_type VARCHAR(20),requires_reference BOOLEAN,affects_cash BOOLEAN,allows_change BOOLEAN,
 amount DECIMAL(18,2),tendered_amount DECIMAL(18,2),change_amount DECIMAL(18,2),reference VARCHAR(120),notes VARCHAR(500),created_at DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3));
CREATE TABLE cash_movements(id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,business_id BIGINT UNSIGNED,cash_session_id BIGINT UNSIGNED,recorded_by_membership_id BIGINT UNSIGNED,movement_type VARCHAR(30),amount DECIMAL(18,2),reason VARCHAR(500),reference VARCHAR(120),source_type VARCHAR(40),source_id BIGINT UNSIGNED);
CREATE TABLE location_kitchen_settings(business_id BIGINT UNSIGNED,location_id BIGINT UNSIGNED,workflow_mode VARCHAR(30));
ALTER TABLE kitchen_tickets MODIFY id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT, ADD created_by_membership_id BIGINT UNSIGNED, ADD last_modified_by_membership_id BIGINT UNSIGNED;
ALTER TABLE kitchen_tickets AUTO_INCREMENT=100;
ALTER TABLE kitchen_tickets ALTER COLUMN current_version SET DEFAULT 1;
ALTER TABLE kitchen_ticket_items MODIFY id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT, ADD order_id BIGINT UNSIGNED, ADD preparation_area_id BIGINT UNSIGNED, ADD last_changed_by_membership_id BIGINT UNSIGNED, ADD ready_at DATETIME(3);
CREATE TABLE kitchen_item_status_history(id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,business_id BIGINT UNSIGNED,kitchen_ticket_item_id BIGINT UNSIGNED,changed_by_membership_id BIGINT UNSIGNED,previous_status VARCHAR(30),new_status VARCHAR(30),reason VARCHAR(300));
CREATE TABLE order_status_history(id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,business_id BIGINT UNSIGNED,order_id BIGINT UNSIGNED,changed_by_membership_id BIGINT UNSIGNED,previous_status VARCHAR(30),new_status VARCHAR(30),reason VARCHAR(300));
INSERT INTO cash_registers VALUES(1,1,1);
INSERT INTO cash_sessions VALUES(1,1,1,'OPEN');
INSERT INTO payment_methods VALUES(1,1,'CASH','Efectivo','CASH',FALSE,TRUE,TRUE,TRUE);
