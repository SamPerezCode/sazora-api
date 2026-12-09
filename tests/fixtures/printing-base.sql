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
