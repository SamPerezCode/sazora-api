
CREATE TABLE businesses(id BIGINT PRIMARY KEY,name VARCHAR(150),timezone VARCHAR(50),currency_code VARCHAR(3),is_active BOOLEAN DEFAULT TRUE);
CREATE TABLE business_locations(id BIGINT PRIMARY KEY,business_id BIGINT,code VARCHAR(80),name VARCHAR(150),location_type VARCHAR(30),is_active BOOLEAN DEFAULT TRUE,is_sales_location BOOLEAN DEFAULT TRUE,is_inventory_location BOOLEAN DEFAULT TRUE,is_production_location BOOLEAN DEFAULT FALSE);
CREATE TABLE users(id BIGINT PRIMARY KEY,full_name VARCHAR(150));
CREATE TABLE business_memberships(id BIGINT PRIMARY KEY,business_id BIGINT,user_id BIGINT);
CREATE TABLE restaurant_tables(id BIGINT PRIMARY KEY,business_id BIGINT,code VARCHAR(20),name VARCHAR(80));
CREATE TABLE orders(id BIGINT PRIMARY KEY,business_id BIGINT,location_id BIGINT,opened_by_membership_id BIGINT,restaurant_table_id BIGINT NULL,customer_count INT,created_at DATETIME,confirmed_at DATETIME,delivered_at DATETIME,closed_at DATETIME);
CREATE TABLE sales(id BIGINT PRIMARY KEY,business_id BIGINT,order_id BIGINT,location_id BIGINT,sold_at DATETIME(3),status VARCHAR(30),service_type VARCHAR(30),source_channel VARCHAR(30),net_subtotal DECIMAL(18,6),discount_total DECIMAL(18,6),tax_total DECIMAL(18,6),tip_total DECIMAL(18,6),currency_code VARCHAR(3),total DECIMAL(18,6));
CREATE TABLE sale_items(id BIGINT PRIMARY KEY,business_id BIGINT,sale_id BIGINT,product_id BIGINT,category_id BIGINT NULL,product_name VARCHAR(150),category_name VARCHAR(150),quantity INT,line_net_total DECIMAL(18,6),line_tax_total DECIMAL(18,6),cost_total DECIMAL(24,6) NULL);
CREATE TABLE sale_refunds(id BIGINT PRIMARY KEY,business_id BIGINT,sale_id BIGINT);
CREATE TABLE sale_refund_items(id BIGINT PRIMARY KEY,business_id BIGINT,refund_id BIGINT,sale_item_id BIGINT,quantity INT,net_amount DECIMAL(18,6),total_amount DECIMAL(18,6),restore_inventory BOOLEAN,inventory_movement_id BIGINT NULL,cost_amount DECIMAL(24,6) NULL);
INSERT INTO businesses VALUES(1,'Prueba','America/Bogota','COP',TRUE),(2,'Otro negocio','America/Bogota','COP',TRUE);
INSERT INTO business_locations(id,business_id,code,name,location_type) VALUES(1,1,'S1','Sede 1','POINT_OF_SALE'),(2,1,'S2','Sede 2','POINT_OF_SALE'),(3,2,'S3','Ajena','POINT_OF_SALE');
INSERT INTO users VALUES(1,'Persona 1'),(2,'Persona 2');
INSERT INTO business_memberships VALUES(1,1,1),(2,2,2);
INSERT INTO orders VALUES
 (1,1,1,1,NULL,2,'2026-12-01','2026-12-01','2026-12-01','2027-01-01'),
 (2,1,2,1,NULL,1,'2026-12-02','2026-12-02','2026-12-02','2026-12-02'),
 (3,1,1,1,NULL,1,'2026-12-02','2026-12-02','2026-12-02','2026-12-02'),
 (4,2,3,2,NULL,1,'2026-12-02','2026-12-02','2026-12-02','2026-12-02');
INSERT INTO sales VALUES
 (1,1,1,1,'2026-12-01 15:00:00','PARTIALLY_REFUNDED','TABLE','IN_PERSON',100,10,8,5,'COP',103),
 (2,1,2,2,'2026-12-02 15:00:00','COMPLETED','TAKEAWAY','PUBLIC_MENU',30,0,2.4,0,'COP',32.4),
 (3,1,3,1,'2026-12-02 15:00:00','VOIDED','TABLE','IN_PERSON',9000,0,0,0,'COP',9000),
 (4,2,4,3,'2026-12-02 15:00:00','COMPLETED','TABLE','IN_PERSON',8000,0,0,0,'COP',8000);
INSERT INTO sale_items VALUES
 (1,1,1,11,1,'Pan histórico','Panadería histórica',2,60,4.8,20),
 (2,1,1,12,2,'Café','Bebidas',1,40,3.2,NULL),
 (3,1,2,13,1,'Galleta','Panadería histórica',3,30,2.4,15),
 (4,1,3,11,1,'Anulada','Panadería',1,9000,0,0),
 (5,2,4,11,1,'Ajeno','Panadería',1,8000,0,0);
INSERT INTO sale_refunds VALUES(1,1,1);
INSERT INTO sale_refund_items VALUES(1,1,1,1,1,27,29.4,TRUE,1,10);

ALTER TABLE business_locations ADD address VARCHAR(255), ADD country_code VARCHAR(4), ADD department_code VARCHAR(20), ADD department_name VARCHAR(80), ADD municipality_code VARCHAR(20), ADD municipality_name VARCHAR(80), ADD postal_code VARCHAR(20), ADD phone VARCHAR(40), ADD email VARCHAR(100), ADD created_at DATETIME, ADD updated_at DATETIME;
