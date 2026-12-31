-- Independent count register. Does not alter stock, sales, recipes or costs.
USE sazora_db;

CREATE TABLE daily_production_presentations (
 id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
 business_id BIGINT UNSIGNED NOT NULL,
 product_id BIGINT UNSIGNED NOT NULL,
 name VARCHAR(80) NOT NULL,
 units_per_package INT UNSIGNED NOT NULL,
 created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 UNIQUE KEY uq_daily_presentation (business_id,product_id,name),
 FOREIGN KEY (business_id,product_id) REFERENCES products(business_id,id),
 CHECK (units_per_package BETWEEN 2 AND 1000000)
) ENGINE=InnoDB;

CREATE TABLE daily_production_records (
 id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
 business_id BIGINT UNSIGNED NOT NULL,
 location_id BIGINT UNSIGNED NOT NULL,
 product_id BIGINT UNSIGNED NOT NULL,
 production_date DATE NOT NULL,
 product_name VARCHAR(150) NOT NULL,
 presentation_name VARCHAR(80) NULL,
 units_per_package INT UNSIGNED NOT NULL DEFAULT 1,
 produced_quantity INT UNSIGNED NOT NULL,
 produced_units INT UNSIGNED NOT NULL,
 opening_quantity INT UNSIGNED NULL,
 opening_units INT UNSIGNED NULL,
 closing_quantity INT UNSIGNED NULL,
 closing_units INT UNSIGNED NULL,
 notes VARCHAR(1000) NULL,
 version INT UNSIGNED NOT NULL DEFAULT 1,
 created_by_membership_id BIGINT UNSIGNED NOT NULL,
 updated_by_membership_id BIGINT UNSIGNED NOT NULL,
 created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 UNIQUE KEY uq_daily_record_scope (business_id,id),
 UNIQUE KEY uq_daily_product (business_id,location_id,production_date,product_id),
 KEY idx_daily_report (business_id,production_date,location_id,product_id),
 FOREIGN KEY (business_id,location_id) REFERENCES business_locations(business_id,id),
 FOREIGN KEY (business_id,product_id) REFERENCES products(business_id,id),
 FOREIGN KEY (business_id,created_by_membership_id) REFERENCES business_memberships(business_id,id),
 FOREIGN KEY (business_id,updated_by_membership_id) REFERENCES business_memberships(business_id,id),
 CHECK (units_per_package BETWEEN 1 AND 1000000),
 CHECK (produced_units = produced_quantity * units_per_package),
 CHECK ((opening_quantity IS NULL AND opening_units IS NULL) OR opening_units = opening_quantity * units_per_package),
 CHECK ((closing_quantity IS NULL AND closing_units IS NULL) OR closing_units = closing_quantity * units_per_package)
) ENGINE=InnoDB;

CREATE TABLE daily_production_submissions (
 business_id BIGINT UNSIGNED NOT NULL,
 idempotency_key CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 location_id BIGINT UNSIGNED NOT NULL,
 request_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 result_json JSON NOT NULL,
 created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 PRIMARY KEY (business_id,idempotency_key),
 FOREIGN KEY (business_id,location_id) REFERENCES business_locations(business_id,id)
) ENGINE=InnoDB;

CREATE TABLE daily_production_events (
 id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
 business_id BIGINT UNSIGNED NOT NULL,
 record_id BIGINT UNSIGNED NOT NULL,
 membership_id BIGINT UNSIGNED NOT NULL,
 before_json JSON NULL,
 after_json JSON NOT NULL,
 created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 FOREIGN KEY (business_id,record_id) REFERENCES daily_production_records(business_id,id),
 FOREIGN KEY (business_id,membership_id) REFERENCES business_memberships(business_id,id)
) ENGINE=InnoDB;

INSERT INTO schema_migrations(migration_number,filename,checksum_sha256,execution_source,notes)
VALUES(92,'092_daily_production.sql',NULL,'MANUAL','Control diario independiente de cantidades producidas, paquetes y conteos opcionales.');
