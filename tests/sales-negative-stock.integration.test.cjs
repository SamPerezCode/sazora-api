// Fictional data and an owned disposable MySQL. Never reads production or .env.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict"),
  fs = require("node:fs"),
  path = require("node:path"),
  vm = require("node:vm"),
  ts = require("typescript");
const { startIsolatedMysql } = require("./helpers/isolated-mysql.cjs");
let db, pool;
const cache = new Map();
function load(file) {
  file = path.resolve("src", file);
  if (file.endsWith(path.join("database", "pool.ts")))
    return { databasePool: pool };
  if (cache.has(file)) return cache.get(file).exports;
  const m = { exports: {} };
  cache.set(file, m);
  const js = ts.transpileModule(fs.readFileSync(file, "utf8"), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
  }).outputText;
  vm.runInThisContext("(function(require,module,exports){" + js + "\n})", {
    filename: file,
  })(
    (n) =>
      n.startsWith(".")
        ? load(path.resolve(path.dirname(file), n + ".ts"))
        : require(n),
    m,
    m.exports,
  );
  return m.exports;
}
const read = (f) => fs.readFileSync(f, "utf8");
before(
  async () => {
    db = await startIsolatedMysql();
    pool = db.pool;
    await pool.query(read("tests/fixtures/printing-base.sql"));
    await pool.query(read("tests/fixtures/production-assets.sql"));
    // Match the real valuation CHECK constraints, including zero and unknown cost.
    const migration = read(
      "src/database/migrations/047_create_location_inventory_valuation.sql",
    );
    const balanceChecks = migration
      .slice(
        migration.indexOf(
          "    CONSTRAINT chk_inventory_location_minimum_stock",
        ),
        migration.indexOf("    INDEX idx_inventory_location_balances_item"),
      )
      .trim()
      .replace(/,$/, "");
    await pool.query(
      "ALTER TABLE inventory_location_balances ADD " +
        balanceChecks.replaceAll(",\n\n    CONSTRAINT", ", ADD CONSTRAINT"),
    );
    const costCheck = read(
      "src/database/migrations/054_create_inventory_transfers.sql",
    ).match(/ADD CONSTRAINT chk_inventory_movement_line_cost_data[\s\S]+?;/)[0];
    await pool.query("ALTER TABLE inventory_movement_lines " + costCheck);
    await pool.query(`CREATE TABLE categories(id BIGINT UNSIGNED,business_id BIGINT UNSIGNED,is_active BOOLEAN,PRIMARY KEY(id));
 CREATE TABLE products(id BIGINT UNSIGNED PRIMARY KEY,business_id BIGINT UNSIGNED,category_id BIGINT UNSIGNED,preparation_area_id BIGINT UNSIGNED,name VARCHAR(100),current_price DECIMAL(18,6),is_active BOOLEAN);
 ALTER TABLE order_items ADD order_id BIGINT UNSIGNED, ADD product_id BIGINT UNSIGNED, ADD status VARCHAR(20);
 CREATE TABLE product_inventory_links(id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,business_id BIGINT UNSIGNED,product_id BIGINT UNSIGNED,inventory_item_id BIGINT UNSIGNED,quantity_per_product DECIMAL(18,3),is_active BOOLEAN DEFAULT TRUE,auto_deduct BOOLEAN DEFAULT TRUE);
 INSERT INTO categories VALUES(1,1,TRUE),(2,1,FALSE);
 UPDATE preparation_areas SET is_active=TRUE WHERE id=1;
 INSERT INTO products VALUES(1,1,1,1,'Bread',5000,TRUE),(2,1,1,1,'Flour based',4000,TRUE),(3,1,1,1,'Inactive',1000,FALSE),(4,1,2,1,'Inactive category',1000,TRUE);
 UPDATE business_locations SET is_production_location=FALSE,location_type='POINT_OF_SALE';
 INSERT INTO orders(id,business_id,location_id) VALUES(1,1,1),(2,1,1);
 INSERT INTO order_items(id,business_id,order_id,product_id,quantity,status) VALUES(1,1,1,1,3,'ACTIVE'),(2,1,2,1,4,'ACTIVE'),(3,1,1,2,2,'ACTIVE');
 INSERT INTO inventory_items(id,business_id,sku,name,item_type,base_unit,current_stock) VALUES(1,1,'BREAD','Bread production','FINISHED_GOOD','UNIT',1),(2,1,'FLOUR','Flour','RAW_MATERIAL','GRAM',0);
 INSERT INTO product_inventory_links(business_id,product_id,inventory_item_id,quantity_per_product) VALUES(1,1,1,1),(1,2,2,50);
 INSERT INTO inventory_location_balances(business_id,location_id,inventory_item_id,current_stock,minimum_stock,average_unit_cost,inventory_value,valuation_status) VALUES(1,1,1,1,0,1000,1000,'VALUED');`);
    await pool.query(
      read("src/database/migrations/062_create_inventory_reservations.sql"),
    );
    const presentation = read(
      "src/database/migrations/048_create_inventory_purchase_costing.sql",
    ).match(
      /CREATE TABLE inventory_purchase_presentations \([\s\S]+?\) ENGINE = InnoDB;/,
    )[0];
    await pool.query(presentation);
    await pool.query(`ALTER TABLE inventory_movements ADD supplier_name VARCHAR(160),ADD supplier_document VARCHAR(80),ADD document_date DATE,ADD purchase_gross_total DECIMAL(24,6),ADD purchase_discount_total DECIMAL(24,6),ADD purchase_additional_cost_total DECIMAL(24,6),ADD purchase_net_total DECIMAL(24,6),ADD purchase_cost_status VARCHAR(30);
 ALTER TABLE inventory_movement_lines ADD purchase_presentation_id BIGINT UNSIGNED,ADD purchase_presentation_name VARCHAR(160),ADD purchased_quantity DECIMAL(18,3),ADD purchase_conversion_factor DECIMAL(18,6),ADD gross_cost DECIMAL(24,6),ADD discount_amount DECIMAL(24,6),ADD additional_cost_amount DECIMAL(24,6);
 INSERT INTO inventory_purchase_presentations(business_id,inventory_item_id,name,conversion_factor) VALUES(1,1,'Unit',1),(1,2,'Gram',1);`);
  },
  { timeout: 60000 },
);
after(async () => {
  if (db) await db.stop();
});
async function transaction(fn) {
  const c = await pool.getConnection();
  try {
    await c.beginTransaction();
    const r = await fn(c);
    await c.commit();
    return r;
  } catch (e) {
    await c.rollback();
    throw e;
  } finally {
    c.release();
  }
}
const ledger = (c, data) =>
  load(
    "modules/inventory-movements/repositories/location-inventory-ledger.repository.ts",
  ).applyLocationInventoryMovement(c, "1", "1", data);
const movement = (type, quantity, cost = null, id = "1", location = "1") => ({
  locationId: location,
  movementType: type,
  returnKind: null,
  sourceType: type === "SALE" ? "ORDER_ITEM" : "TEST",
  sourceId: "999",
  externalReference: null,
  notes: "Fictional test",
  lines: [
    {
      inventoryItemId: id,
      direction: type === "SALE" ? "OUT" : "IN",
      quantity,
      unitCost: cost,
      notes: null,
    },
  ],
});
async function balance(id = "1", location = "1") {
  const [[b]] = await pool.query(
    "SELECT CAST(current_stock AS CHAR) quantity,CAST(average_unit_cost AS CHAR) cost,CAST(inventory_value AS CHAR) value,valuation_status status FROM inventory_location_balances WHERE business_id=1 AND inventory_item_id=? AND location_id=?",
    [id, location],
  );
  return b;
}
async function available() {
  const r = await load(
    "modules/products/repositories/product-availability.repository.ts",
  ).findProductAvailabilityByLocation("1", "1");
  assert.equal(r.kind, "FOUND");
  return r.products;
}
test("catalog stays sellable at zero/missing stock; manual product/category inactivity still applies", async () => {
  const rows = await available();
  assert.equal(rows.find((p) => p.productId === "2").isAvailable, true);
  assert.equal(rows.find((p) => p.productId === "1").maxOrderQuantity, 65535);
  for (const id of ["3", "4"]) {
    assert.equal(rows.find((p) => p.productId === id).isAvailable, false);
    assert.equal(
      rows.find((p) => p.productId === id).unavailableReason,
      "PRODUCT_INACTIVE",
    );
  }
  const other = await load(
    "modules/products/repositories/product-availability.repository.ts",
  ).findProductAvailabilityByLocation("2", "1");
  assert.equal(other.kind, "LOCATION_NOT_FOUND");
});
test("reservations can exceed stock, update idempotently and release without changing stock", async () => {
  const repo = load(
    "modules/inventory-reservatios/repositories/inventory-reservation.repository.ts",
  );
  for (const order of ["1", "2"]) {
    const r = await transaction((c) =>
      repo.reserveOrderItemInventory(c, "1", {
        locationId: "1",
        orderId: order,
        orderItemId: order,
        productId: "1",
        orderQuantity: order === "1" ? 3 : 4,
        expiresAt: null,
      }),
    );
    assert.equal(r.kind, "RESERVED");
  }
  await transaction((c) =>
    repo.reserveOrderItemInventory(c, "1", {
      locationId: "1",
      orderId: "1",
      orderItemId: "1",
      productId: "1",
      orderQuantity: 3,
      expiresAt: null,
    }),
  );
  const [[n]] = await pool.query(
    "SELECT COUNT(*) n,SUM(quantity) quantity FROM inventory_reservations",
  );
  assert.equal(Number(n.n), 2);
  assert.equal(Number(n.quantity), 7);
  assert.equal((await balance()).quantity, "1.000");
  await transaction((c) =>
    repo.releaseOrderReservations(c, "1", "2", "Cancelled"),
  );
});
test("confirm deduction crosses zero, keeps historical cost, and retry cannot deduct twice", async () => {
  const repo = load(
    "modules/orders/repositories/deduct-order-inventory.repository.ts",
  );
  const r = await transaction((c) =>
    repo.deductOrderInventory(c, "1", "1", "1", "1", ["1"]),
  );
  assert.equal(r.kind, "DEDUCTED");
  assert.deepEqual(await balance(), {
    quantity: "-2.000",
    cost: "1000.000000",
    value: "-2000.000000",
    status: "VALUED",
  });
  const retry = await transaction((c) =>
    repo.deductOrderInventory(c, "1", "1", "1", "1", ["1"]),
  );
  assert.equal(retry.kind, "ALREADY_DEDUCTED");
  assert.equal((await balance()).quantity, "-2.000");
  assert.equal(
    (await available()).find((p) => p.productId === "1").isAvailable,
    true,
  );
  const [[line]] = await pool.query(
    "SELECT total_cost cost FROM inventory_movement_lines WHERE movement_id=?",
    [r.movementIds[0]],
  );
  assert.equal(line.cost, "3000.000000");
});
test("cancelling an oversold order restores only its own quantity and is idempotent", async () => {
  const repo = load(
    "modules/orders/repositories/reverse-order-item-inventory.repository.ts",
  );
  const r = await transaction((c) =>
    repo.reverseOrderItemInventory(c, "1", "1", "1", "1", "Cancel test"),
  );
  assert.equal(r.kind, "REVERSED");
  assert.equal((await balance()).quantity, "1.000");
  const retry = await transaction((c) =>
    repo.reverseOrderItemInventory(c, "1", "1", "1", "1", "Cancel test"),
  );
  assert.equal(retry.kind, "ALREADY_REVERSED");
  assert.equal((await balance()).quantity, "1.000");
});
test("exact depletion followed by another sale recovers last known local cost", async () => {
  await transaction((c) => ledger(c, movement("SALE", "1")));
  assert.equal((await balance()).cost, null);
  await transaction((c) => ledger(c, movement("SALE", "1")));
  assert.deepEqual(await balance(), {
    quantity: "-1.000",
    cost: "1000.000000",
    value: "-1000.000000",
    status: "VALUED",
  });
});
test("missing location balance can be sold repeatedly with unknown cost, without inventing zero cost", async () => {
  for (let n = 0; n < 2; n++)
    assert.equal(
      (await transaction((c) => ledger(c, movement("SALE", "50", null, "2"))))
        .kind,
      "APPLIED",
    );
  assert.deepEqual(await balance("2"), {
    quantity: "-100.000",
    cost: null,
    value: null,
    status: "UNVALUED",
  });
  const [lines] = await pool.query(
    "SELECT unit_cost cost,total_cost total,cost_status status FROM inventory_movement_lines WHERE inventory_item_id=2",
  );
  assert(
    lines.every(
      (l) =>
        l.cost === null && l.total === null && l.status === "UNVALUED_LEGACY",
    ),
  );
  assert.equal(
    (await available()).find((p) => p.productId === "2").isAvailable,
    true,
  );
});
test("production/transfer replenishment can partially cover, exactly cover and exceed a deficit", async () => {
  await transaction((c) => ledger(c, movement("PRODUCTION", "0.5", "1200")));
  assert.equal((await balance()).quantity, "-0.500");
  assert.equal((await balance()).value, "-600.000000");
  await transaction((c) => ledger(c, movement("TRANSFER", "0.5", "1400")));
  assert.deepEqual(await balance(), {
    quantity: "0.000",
    cost: null,
    value: "0.000000",
    status: "VALUED",
  });
  await transaction((c) => ledger(c, movement("SALE", "3")));
  await transaction((c) => ledger(c, movement("PRODUCTION", "5", "1600")));
  assert.deepEqual(await balance(), {
    quantity: "2.000",
    cost: "1600.000000",
    value: "3200.000000",
    status: "VALUED",
  });
});
async function purchase(qty, net) {
  const schema = load(
    "modules/inventory-movements/schemas/inventory-purchase.schema.ts",
  ).createInventoryPurchaseSchema;
  const input = schema.parse({
    locationId: "1",
    supplierName: "Fictional supplier",
    supplierDocument: null,
    externalReference: null,
    documentDate: null,
    notes: "Test deficit",
    lines: [
      {
        inventoryItemId: "2",
        presentationId: "2",
        purchasedQuantity: qty,
        grossCost: net,
        discountAmount: "0",
        additionalCostAmount: "0",
        notes: null,
      },
    ],
  });
  return load(
    "modules/inventory-movements/repositories/inventory-purchase.repository.ts",
  ).createInventoryPurchaseRecord(
    "1",
    "1",
    load(
      "modules/inventory-movements/services/inventory-purchase.service.ts",
    ).calculatePurchaseCosts(input),
  );
}
test("purchases replenish unknown deficits through negative, zero and positive balances", async () => {
  assert.equal((await purchase("40", "400")).kind, "CREATED");
  assert.deepEqual(await balance("2"), {
    quantity: "-60.000",
    cost: "10.000000",
    value: "-600.000000",
    status: "VALUED",
  });
  assert.equal((await purchase("60", "1200")).kind, "CREATED");
  assert.deepEqual(await balance("2"), {
    quantity: "0.000",
    cost: null,
    value: "0.000000",
    status: "VALUED",
  });
  assert.equal((await purchase("10", "300")).kind, "CREATED");
  assert.deepEqual(await balance("2"), {
    quantity: "10.000",
    cost: "30.000000",
    value: "300.000000",
    status: "VALUED",
  });
});
test("unknown-cost cancellation restores quantities without throwing or assigning a fabricated cost", async () => {
  const data = movement("REVERSAL", "1", null, "2", "2");
  data.sourceType = "ORDER_ITEM_CANCELLATION";
  await transaction((c) => ledger(c, movement("SALE", "1", null, "2", "2")));
  assert.equal((await transaction((c) => ledger(c, data))).kind, "APPLIED");
  assert.deepEqual(await balance("2", "2"), {
    quantity: "0.000",
    cost: null,
    value: "0.000000",
    status: "VALUED",
  });
});
test("partial refunds restore unknown-cost sales and never return more than sold", async () => {
  await pool.query(
    "CREATE TABLE sale_refund_items(business_id BIGINT, sale_item_id BIGINT, restore_inventory BOOLEAN, inventory_movement_id BIGINT)",
  );
  const sale = movement("SALE", "2", null, "2", "2");
  sale.sourceId = "777";
  await transaction((c) => ledger(c, sale));
  const restore = load(
    "modules/sales/repositories/restore-sale-refund-inventory.repository.ts",
  ).restoreSaleRefundInventory;
  for (const refundId of ["1", "2"]) {
    const id = await transaction((c) =>
      restore(
        c,
        "1",
        "1",
        refundId,
        refundId,
        "77",
        "777",
        "2",
        2,
        1,
        "Fictional refund",
      ),
    );
    assert(id);
    await pool.query("INSERT INTO sale_refund_items VALUES(1,77,TRUE,?)", [id]);
  }
  assert.equal((await balance("2", "2")).quantity, "0.000");
  assert.equal(
    await transaction((c) =>
      restore(
        c,
        "1",
        "1",
        "3",
        "3",
        "77",
        "777",
        "2",
        2,
        2,
        "No excess return",
      ),
    ),
    null,
  );
});
test("concurrent sales serialize stock writes and both succeed below zero", async () => {
  const results = await Promise.all(
    [1, 2].map(() =>
      transaction((c) => ledger(c, movement("SALE", "1", null, "2", "2"))),
    ),
  );
  assert(results.every((r) => r.kind === "APPLIED"));
  assert.equal((await balance("2", "2")).quantity, "-2.000");
});
test("non-sale consumption and inactive inventory items still reject invalid operations", async () => {
  const out = movement("WASTE", "100");
  out.lines[0].direction = "OUT";
  assert.equal(
    (await transaction((c) => ledger(c, out))).kind,
    "INSUFFICIENT_STOCK",
  );
  await pool.query("UPDATE inventory_items SET is_active=FALSE WHERE id=1");
  assert.equal(
    (await transaction((c) => ledger(c, movement("SALE", "1")))).kind,
    "ITEM_NOT_AVAILABLE",
  );
  assert.equal((await balance()).quantity, "2.000");
});
