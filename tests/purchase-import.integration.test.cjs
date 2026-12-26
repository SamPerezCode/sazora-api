// Disposable MySQL and fictional workbook fixtures. Never reads .env or production.
const assert = require("node:assert/strict");
const { test, before, after } = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ts = require("typescript");
const express = require("express");
const { randomUUID } = require("node:crypto");
const { startIsolatedMysql } = require("./helpers/isolated-mysql.cjs");
let database, pool, server, base;
const cache = new Map();
let events = 0;
const sessions = {
  admin: {
    businessId: "1",
    membershipId: "1",
    permissions: ["inventory.items.manage", "inventory.purchases.create"],
    locationAccess: { hasGlobalAccess: true },
  },
  reader: {
    businessId: "1",
    membershipId: "1",
    permissions: ["inventory.items.manage"],
    locationAccess: { hasGlobalAccess: true },
  },
  assigned: {
    businessId: "1",
    membershipId: "2",
    permissions: ["inventory.items.manage", "inventory.purchases.create"],
    locationAccess: {
      hasGlobalAccess: false,
      locations: [{ id: "1" }],
      defaultLocationId: "1",
    },
  },
};
function load(relative) {
  const filename = path.resolve(__dirname, "../src", relative);
  if (filename.endsWith(path.join("database", "pool.ts")))
    return { databasePool: pool };
  if (filename.endsWith(path.join("realtime", "realtime.events.ts")))
    return {
      emitInventoryChanged() {
        events++;
      },
    };
  if (
    filename.endsWith(
      path.join("auth", "middlewares", "authenticate.middleware.ts"),
    )
  )
    return {
      authenticate(req, _res, next) {
        req.auth =
          sessions[(req.get("authorization") || "").replace("Bearer ", "")];
        if (!req.auth) {
          const e = new Error("Unauthorized");
          e.statusCode = 401;
          throw e;
        }
        next();
      },
    };
  if (cache.has(filename)) return cache.get(filename).exports;
  const module = { exports: {} };
  cache.set(filename, module);
  const compiled = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
  }).outputText;
  vm.runInThisContext(
    "(function(require,module,exports){" + compiled + "\n})",
    { filename },
  )(
    (name) =>
      name.startsWith(".")
        ? load(path.resolve(path.dirname(filename), name + ".ts"))
        : require(name),
    module,
    module.exports,
  );
  return module.exports;
}
before(
  async () => {
    database = await startIsolatedMysql();
    pool = database.pool;
    await pool.query(
      fs.readFileSync(
        path.join(__dirname, "fixtures/printing-base.sql"),
        "utf8",
      ),
    );
    await pool.query(
      fs.readFileSync(
        path.join(__dirname, "fixtures/production-assets.sql"),
        "utf8",
      ),
    );
    await pool.query(
      "ALTER TABLE inventory_items ADD COLUMN created_at DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3),ADD COLUMN updated_at DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3),ADD UNIQUE KEY sku_business(business_id,sku)",
    );
    const presentation = fs
      .readFileSync(
        path.join(
          __dirname,
          "../src/database/migrations/048_create_inventory_purchase_costing.sql",
        ),
        "utf8",
      )
      .match(
        /CREATE TABLE inventory_purchase_presentations \([\s\S]+?\) ENGINE = InnoDB;/,
      )[0];
    await pool.query(presentation);
    await pool.query(
      "CREATE TABLE IF NOT EXISTS schema_migrations(migration_number INT,filename VARCHAR(200),checksum_sha256 VARCHAR(64),execution_source VARCHAR(30),notes TEXT)",
    );
    await pool.query(
      fs.readFileSync(
        path.join(
          __dirname,
          "../src/database/migrations/089_inventory_item_imports.sql",
        ),
        "utf8",
      ),
    );
    await pool.query(
      fs.readFileSync(
        "src/database/migrations/090_inventory_purchase_imports.sql",
        "utf8",
      ),
    );
    await pool.query(
      "ALTER TABLE inventory_movements ADD supplier_name VARCHAR(160),ADD supplier_document VARCHAR(80),ADD document_date DATE,ADD purchase_gross_total DECIMAL(24,6),ADD purchase_discount_total DECIMAL(24,6),ADD purchase_additional_cost_total DECIMAL(24,6),ADD purchase_net_total DECIMAL(24,6),ADD purchase_cost_status VARCHAR(30)",
    );
    await pool.query(
      "ALTER TABLE inventory_movement_lines ADD purchase_presentation_id BIGINT UNSIGNED,ADD purchase_presentation_name VARCHAR(120),ADD purchased_quantity DECIMAL(18,3),ADD purchase_conversion_factor DECIMAL(18,6),ADD gross_cost DECIMAL(24,6),ADD discount_amount DECIMAL(24,6),ADD additional_cost_amount DECIMAL(24,6)",
    );
    await pool.query(
      "INSERT INTO inventory_items(business_id,sku,name,item_type,base_unit) VALUES(1,'TEST-EGGS','Fictional eggs','RAW_MATERIAL','UNIT'),(1,'TEST-FLOUR','Fictional flour','RAW_MATERIAL','GRAM'); INSERT INTO inventory_purchase_presentations(business_id,inventory_item_id,name,conversion_factor) VALUES(1,1,'Canasta 30',30),(1,2,'Bolsa 1000g',1000)",
    );
    const app = express();
    app.use(
      "/inventory-movements",
      load("modules/inventory-movements/inventory-movement.routes.ts")
        .inventoryMovementRouter,
    );
    app.use(
      "/inventory-items",
      load("modules/inventory-items/inventory-item.routes.ts")
        .inventoryItemRouter,
    );
    app.use((error, _req, res, _next) =>
      res
        .status(error.statusCode || (error.name === "ZodError" ? 400 : 500))
        .json({ code: error.code, message: error.message }),
    );
    server = await new Promise((resolve) => {
      const s = app.listen(0, "127.0.0.1", () => resolve(s));
    });
    base = "http://127.0.0.1:" + server.address().port;
  },
  { timeout: 60000 },
);
after(async () => {
  if (server) await new Promise((r) => server.close(r));
  if (database) await database.stop();
});

const headers = [
  "SKU",
  "Presentación",
  "Cantidad de presentaciones",
  "Costo bruto total",
  "Descuento total",
  "Costos adicionales",
  "Proveedor",
  "Documento del proveedor",
  "Referencia de compra",
  "Fecha del documento",
  "Notas",
];
const egg = () => [
  "TEST-EGGS",
  "Canasta 30",
  2,
  32000,
  0,
  0,
  "Fictional supplier",
  "123",
  "TEST-FAC",
  "2026-12-25",
  "",
];
async function file(rows, change) {
  const { Workbook } = require("exceljs");
  const w = new Workbook();
  const s = w.addWorksheet("Compras");
  s.addRow(headers);
  rows.forEach((r) => s.addRow(r));
  if (change) change(s);
  return Buffer.from(await w.xlsx.writeBuffer());
}
async function call(buffer, route = "preview", fields = {}, user = "admin") {
  const f = new FormData();
  f.set("file", new Blob([buffer]), "purchase.xlsx");
  f.set("locationId", "1");
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  const r = await fetch(
    base +
      "/inventory-movements/purchases/import" +
      (route === "preview" ? "/preview" : ""),
    {
      method: "POST",
      headers: user ? { authorization: "Bearer " + user } : {},
      body: f,
    },
  );
  return { status: r.status, body: await r.json() };
}
test("template has blank purchase sheet and preview never changes inventory", async () => {
  const r = await fetch(
    base + "/inventory-movements/purchases/import/template",
    { headers: { authorization: "Bearer admin" } },
  );
  assert.equal(r.status, 200);
  const w = await load(
    "modules/inventory-items/services/inventory-import-file.service.ts",
  ).loadInventoryImportWorkbook(Buffer.from(await r.arrayBuffer()));
  assert.equal(w.getWorksheet("Compras").getCell("A2").value, null);
  const p = await call(await file([egg()]));
  assert.equal(p.status, 200);
  assert.equal(p.body.data.valid, true);
  assert.equal(p.body.data.rows[0].openingQuantity, "60.000");
  assert.equal(p.body.data.rows[0].unitCost, "533.333333");
  const [[n]] = await pool.query("SELECT COUNT(*) n FROM inventory_movements");
  assert.equal(Number(n.n), 0);
});
test("registers purchase once, values exact total, concurrent retry and changed-file conflict", async () => {
  const b = await file([egg()]);
  const p = (await call(b)).body.data;
  const fields = { expectedHash: p.fileHash, idempotencyKey: randomUUID() };
  const a = await Promise.all([
    call(b, "save", fields),
    call(b, "save", fields),
  ]);
  assert.deepEqual(a.map((r) => r.status).sort(), [200, 201]);
  assert.equal(a[0].body.data.purchaseId, a[1].body.data.purchaseId);
  const [[v]] = await pool.query(
    "SELECT current_stock q,inventory_value v FROM inventory_location_balances WHERE inventory_item_id=1 AND location_id=1",
  );
  assert.equal(v.q, "60.000");
  assert.equal(v.v, "32000.000000");
  const changed = await file([
    [...egg().slice(0, 3), 33000, ...egg().slice(4)],
  ]);
  const h = (await call(changed)).body.data.fileHash;
  assert.equal(
    (await call(changed, "save", { ...fields, expectedHash: h })).status,
    409,
  );
  assert.equal((await call(changed, "save", fields)).status, 409);
});
test("calculates discounts and additional costs and rejects inconsistent documents or unknown presentation", async () => {
  const a = egg();
  a[4] = 2000;
  a[5] = 1000;
  const p = await call(await file([a]));
  assert.equal(p.body.data.rows[0].totalCost, "31000.000000");
  const bad = egg();
  bad[1] = "Missing";
  assert.equal((await call(await file([bad]))).body.data.valid, false);
  const other = [
    "TEST-FLOUR",
    "Bolsa 1000g",
    1,
    1000,
    0,
    0,
    "Different supplier",
    "123",
    "TEST-FAC",
    "2026-12-25",
    "",
  ];
  assert.equal((await call(await file([egg(), other]))).body.data.valid, false);
  assert.equal((await call(await file([egg(), egg()]))).body.data.valid, false);
});
test("rolls back every purchase line if a later line fails", async () => {
  const b = await file([
    egg(),
    [
      "TEST-FLOUR",
      "Bolsa 1000g",
      1,
      1000,
      0,
      0,
      "Fictional supplier",
      "123",
      "TEST-FAC",
      "2026-12-25",
      "",
    ],
  ]);
  const p = (await call(b)).body.data;
  await pool.query(
    "CREATE TRIGGER purchase_fail BEFORE INSERT ON inventory_movement_lines FOR EACH ROW BEGIN IF NEW.inventory_item_id=2 THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Test failure'; END IF; END",
  );
  const [[before]] = await pool.query(
    "SELECT COUNT(*) n FROM inventory_movements",
  );
  const r = await call(b, "save", {
    expectedHash: p.fileHash,
    idempotencyKey: randomUUID(),
  });
  assert.equal(r.status, 500);
  await pool.query("DROP TRIGGER purchase_fail");
  const [[after]] = await pool.query(
    "SELECT COUNT(*) n FROM inventory_movements",
  );
  assert.equal(after.n, before.n);
  const [[v]] = await pool.query(
    "SELECT current_stock q FROM inventory_location_balances WHERE inventory_item_id=1 AND location_id=1",
  );
  assert.equal(v.q, "60.000");
});
test("enforces permission, assigned location, formulas, date and file restrictions", async () => {
  const b = await file([egg()]);
  assert.equal((await call(b, "preview", {}, "reader")).status, 403);
  assert.equal((await call(b, "preview", {}, "")).status, 401);
  assert.equal(
    (await call(b, "preview", { locationId: "2" }, "assigned")).status,
    403,
  );
  assert.equal((await call(Buffer.from("bad"))).status, 400);
  const formula = await file(
    [egg()],
    (s) => (s.getCell("D2").value = { formula: "1+1", result: 2 }),
  );
  assert.equal((await call(formula)).body.data.valid, false);
  const bad = egg();
  bad[9] = "2026-02-30";
  assert.equal((await call(await file([bad]))).body.data.valid, false);
});
