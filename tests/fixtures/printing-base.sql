CREATE TABLE businesses (id BIGINT UNSIGNED NOT NULL PRIMARY KEY);
CREATE TABLE business_locations (
 id BIGINT UNSIGNED NOT NULL PRIMARY KEY,business_id BIGINT UNSIGNED NOT NULL,
 code VARCHAR(80),name VARCHAR(120),location_type VARCHAR(40),is_active BOOLEAN DEFAULT TRUE,
 is_sales_location BOOLEAN DEFAULT TRUE,is_inventory_location BOOLEAN DEFAULT TRUE,is_production_location BOOLEAN DEFAULT FALSE,
 address VARCHAR(255),country_code VARCHAR(4),department_code VARCHAR(20),department_name VARCHAR(80),
 municipality_code VARCHAR(20),municipality_name VARCHAR(80),postal_code VARCHAR(20),phone VARCHAR(40),email VARCHAR(100),
 created_at DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3),updated_at DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3),
 UNIQUE (business_id,id)
);
CREATE TABLE business_memberships (id BIGINT UNSIGNED NOT NULL PRIMARY KEY,business_id BIGINT UNSIGNED NOT NULL,UNIQUE(business_id,id));
CREATE TABLE roles (id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,code VARCHAR(100) UNIQUE,is_active BOOLEAN);
CREATE TABLE permissions (id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,code VARCHAR(100) UNIQUE,module VARCHAR(100),name VARCHAR(200),description VARCHAR(500),is_active BOOLEAN);
CREATE TABLE role_permissions (role_id BIGINT UNSIGNED,permission_id BIGINT UNSIGNED,is_active BOOLEAN,PRIMARY KEY(role_id,permission_id));
CREATE TABLE schema_migrations (migration_number INT PRIMARY KEY,filename VARCHAR(255),checksum_sha256 VARCHAR(64),execution_source VARCHAR(20),notes VARCHAR(500));
CREATE TABLE preparation_areas (
 id BIGINT UNSIGNED PRIMARY KEY,business_id BIGINT UNSIGNED,name VARCHAR(120),description VARCHAR(500),display_order INT,is_active BOOLEAN,
 created_at DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3),updated_at DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3),UNIQUE(business_id,id)
);
CREATE TABLE preparation_area_locations (business_id BIGINT UNSIGNED,preparation_area_id BIGINT UNSIGNED,location_id BIGINT UNSIGNED,PRIMARY KEY(business_id,preparation_area_id,location_id));
CREATE TABLE orders (id BIGINT UNSIGNED PRIMARY KEY,business_id BIGINT UNSIGNED,location_id BIGINT UNSIGNED,UNIQUE(business_id,id));
CREATE TABLE order_prebills (id CHAR(36) PRIMARY KEY,business_id BIGINT UNSIGNED,order_id BIGINT UNSIGNED,content_snapshot JSON,pdf_content LONGBLOB);
CREATE TABLE sales (id BIGINT UNSIGNED PRIMARY KEY,business_id BIGINT UNSIGNED,location_id BIGINT UNSIGNED,order_id BIGINT UNSIGNED,UNIQUE(business_id,id));
CREATE TABLE sale_receipts (id CHAR(36) PRIMARY KEY,business_id BIGINT UNSIGNED,sale_id BIGINT UNSIGNED,content_snapshot JSON,pdf_content LONGBLOB);
CREATE TABLE kitchen_tickets (id BIGINT UNSIGNED PRIMARY KEY,business_id BIGINT UNSIGNED,order_id BIGINT UNSIGNED,preparation_area_id BIGINT UNSIGNED);
CREATE TABLE kitchen_ticket_prints (
 id BIGINT UNSIGNED PRIMARY KEY,business_id BIGINT UNSIGNED,kitchen_ticket_id BIGINT UNSIGNED,printed_by_membership_id BIGINT UNSIGNED,
 ticket_version INT,print_type VARCHAR(40),reason VARCHAR(500),printer_name VARCHAR(120),content_snapshot JSON,created_at DATETIME(3)
);

INSERT INTO businesses VALUES (1),(2);
INSERT INTO business_locations (id,business_id,code,name,location_type,country_code) VALUES
 (1,1,'SEDE-1','Sede uno','POINT_OF_SALE','CO'),(2,1,'SEDE-2','Sede dos','POINT_OF_SALE','CO'),(3,2,'OTRA','Otro negocio','POINT_OF_SALE','CO');
INSERT INTO business_memberships VALUES (1,1),(2,1),(3,2);
INSERT INTO roles(code,is_active) VALUES ('ADMIN',TRUE),('CASHIER',TRUE),('KITCHEN',TRUE);
INSERT INTO preparation_areas(id,business_id,name,display_order,is_active) VALUES (1,1,'Barra',1,TRUE),(2,1,'Cocina',2,TRUE),(3,1,'Inactiva',3,FALSE),(4,2,'Otro negocio',1,TRUE);
INSERT INTO preparation_area_locations VALUES (1,1,1),(1,2,1),(1,3,1),(1,2,2),(2,4,3);
INSERT INTO orders VALUES (23,1,1),(24,1,2),(25,2,3);
INSERT INTO sales VALUES (17,1,1,23);
INSERT INTO kitchen_tickets VALUES (19,1,23,1),(20,1,23,2);

-- Fields used by trigger admission; no commercial schema/data is touched outside this private fixture.
ALTER TABLE orders ADD COLUMN status VARCHAR(30) DEFAULT 'CONFIRMED',
 ADD COLUMN payment_status VARCHAR(30) DEFAULT 'VERIFIED',
 ADD COLUMN kitchen_workflow_mode VARCHAR(30) DEFAULT 'PRINT_AND_SCREEN';
ALTER TABLE sales ADD COLUMN status VARCHAR(30) DEFAULT 'COMPLETED',
 ADD COLUMN total DECIMAL(20,6) DEFAULT 2160, ADD COLUMN paid_total DECIMAL(20,6) DEFAULT 2160;
ALTER TABLE kitchen_tickets ADD COLUMN current_version INT DEFAULT 2;

-- Minimal real kitchen documentary repository context for final cancellation tests.
ALTER TABLE businesses ADD COLUMN name VARCHAR(120) DEFAULT 'Fictional';
ALTER TABLE orders ADD COLUMN service_type VARCHAR(30) DEFAULT 'TABLE',
 ADD COLUMN restaurant_table_id BIGINT UNSIGNED NULL, ADD COLUMN notes VARCHAR(500) NULL;
ALTER TABLE kitchen_ticket_prints MODIFY COLUMN id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT;
ALTER TABLE kitchen_ticket_prints AUTO_INCREMENT=100000;
CREATE TABLE business_settings (business_id BIGINT UNSIGNED PRIMARY KEY,show_logo_on_kitchen_tickets BOOLEAN DEFAULT FALSE,logo_url VARCHAR(255) NULL,kitchen_ticket_footer VARCHAR(255) NULL);
INSERT INTO business_settings (business_id) VALUES (1),(2);
CREATE TABLE restaurant_tables (id BIGINT UNSIGNED,business_id BIGINT UNSIGNED,code VARCHAR(30),name VARCHAR(120));
CREATE TABLE order_items (id BIGINT UNSIGNED PRIMARY KEY,business_id BIGINT UNSIGNED,product_name VARCHAR(120),fulfillment_mode VARCHAR(40),quantity INT,notes VARCHAR(500) NULL);
INSERT INTO order_items VALUES (38,1,'Agua F11','READY_TO_SERVE',1,NULL);
CREATE TABLE kitchen_ticket_items (id BIGINT UNSIGNED PRIMARY KEY,business_id BIGINT UNSIGNED,kitchen_ticket_id BIGINT UNSIGNED,order_item_id BIGINT UNSIGNED,preparation_status VARCHAR(40),created_at DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3));
INSERT INTO kitchen_ticket_items (id,business_id,kitchen_ticket_id,order_item_id,preparation_status) VALUES (31,1,19,38,'READY');
-- Customer data available to new document snapshots (all fictional).
ALTER TABLE orders ADD customer_name VARCHAR(150) NULL, ADD customer_phone VARCHAR(40) NULL,
 ADD customer_email VARCHAR(254) NULL, ADD commercial_customer_id BIGINT UNSIGNED NULL;
CREATE TABLE commercial_customers(id BIGINT UNSIGNED PRIMARY KEY,business_id BIGINT UNSIGNED,
 legal_name VARCHAR(200),billing_phone VARCHAR(40),billing_email VARCHAR(254),fiscal_address VARCHAR(250));
CREATE TABLE public_order_requests(id BIGINT UNSIGNED PRIMARY KEY,business_id BIGINT UNSIGNED,order_id BIGINT UNSIGNED,
 delivery_address VARCHAR(300),customer_name VARCHAR(150),customer_phone VARCHAR(40),customer_email VARCHAR(254));
