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
    const app = express();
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
const entry = (sku = "MP-TEST-" + randomUUID().slice(0, 8)) => [
  sku,
  "Queso ficticio",
  "Materia prima",
  "Gramo",
  "Pieza de 3625 g",
  3625,
  1,
  90625,
  0,
  "Factura de ejemplo",
];
async function file(rows, change) {
  const workbook = await load(
    "modules/inventory-items/services/inventory-import-file.service.ts",
  ).loadInventoryImportWorkbook(
    fs.readFileSync("assets/inventory-import-template.xlsx"),
  );
  const sheet = workbook.getWorksheet("Articulos");
  for (let i = 0; i < rows.length; i++)
    for (let j = 0; j < rows[i].length; j++)
      sheet.getCell(i + 2, j + 1).value = rows[i][j];
  if (change) change(sheet, workbook);
  return Buffer.from(await workbook.xlsx.writeBuffer());
}
async function call(buffer, route = "preview", fields = {}, user = "admin") {
  const form = new FormData();
  form.set(
    "file",
    new Blob([buffer], {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    }),
    "insumos.xlsx",
  );
  form.set("locationId", "1");
  for (const [k, v] of Object.entries(fields)) form.set(k, v);
  const response = await fetch(
    base + "/inventory-items/import" + (route === "preview" ? "/preview" : ""),
    {
      method: "POST",
      headers: user ? { authorization: "Bearer " + user } : {},
      body: form,
    },
  );
  return { status: response.status, body: await response.json() };
}
async function counts() {
  const [[r]] = await pool.query(
    "SELECT (SELECT COUNT(*) FROM inventory_items) items,(SELECT COUNT(*) FROM inventory_purchase_presentations) presentations,(SELECT COUNT(*) FROM inventory_movements) movements,(SELECT COUNT(*) FROM inventory_item_imports) imports",
  );
  return { ...r };
}
test("downloads an empty input template with examples on a separate sheet", async () => {
  const response = await fetch(base + "/inventory-items/import/template", {
    headers: { authorization: "Bearer admin" },
  });
  assert.equal(response.status, 200);
  const wb = await load(
    "modules/inventory-items/services/inventory-import-file.service.ts",
  ).loadInventoryImportWorkbook(Buffer.from(await response.arrayBuffer()));
  assert.equal(wb.getWorksheet("Articulos").getCell("B2").value, null);
  assert.equal(
    wb.getWorksheet("Ejemplos").getCell("B2").value,
    "Queso de ejemplo",
  );
});
test("previews quantity and cost without creating data, then atomically creates item, presentation and opening value", async () => {
  const buffer = await file([entry()]);
  const before = await counts();
  const preview = await call(buffer);
  assert.equal(preview.status, 200, JSON.stringify(preview));
  assert.equal(preview.body.data.valid, true);
  const row = preview.body.data.rows[0];
  assert.equal(row.openingQuantity, "3625.000");
  assert.equal(row.unitCost, "25.000000");
  assert.deepEqual(await counts(), before);
  const saved = await call(buffer, "save", {
    idempotencyKey: randomUUID(),
    expectedHash: preview.body.data.fileHash,
  });
  assert.equal(saved.status, 201, JSON.stringify(saved));
  const [[balance]] = await pool.query(
    "SELECT CAST(current_stock AS CHAR) q,CAST(average_unit_cost AS CHAR) c,CAST(inventory_value AS CHAR) v FROM inventory_location_balances WHERE inventory_item_id=?",
    [saved.body.data.itemIds[0]],
  );
  assert.deepEqual(
    { ...balance },
    { q: "3625.000", c: "25.000000", v: "90625.000000" },
  );
});
test("preserves exact total when cost per unit needs rounding, and supports zero stock", async () => {
  const a = entry(),
    b = entry();
  a[5] = 3;
  a[7] = 10;
  b[6] = 0;
  b[7] = 0;
  const buffer = await file([a, b]);
  const preview = await call(buffer);
  assert.equal(preview.body.data.valid, true);
  const saved = await call(buffer, "save", {
    idempotencyKey: randomUUID(),
    expectedHash: preview.body.data.fileHash,
  });
  assert.equal(saved.status, 201, JSON.stringify(saved));
  const [r] = await pool.query(
    "SELECT CAST(inventory_value AS CHAR) v FROM inventory_location_balances WHERE inventory_item_id IN(?) ORDER BY inventory_item_id",
    [saved.body.data.itemIds],
  );
  assert.deepEqual(
    r.map((x) => x.v),
    ["10.000000", "0.000000"],
  );
});
test("same request key retries without duplicate items or movements, but rejects different content", async () => {
  const buffer = await file([entry()]);
  const preview = await call(buffer);
  const fields = {
    idempotencyKey: randomUUID(),
    expectedHash: preview.body.data.fileHash,
  };
  const first = await call(buffer, "save", fields);
  const before = await counts(),
    eventCount = events;
  const retry = await call(buffer, "save", fields);
  assert.equal(retry.status, 200, JSON.stringify(retry));
  assert.equal(retry.body.data.created, false);
  assert.deepEqual(retry.body.data.itemIds, first.body.data.itemIds);
  assert.deepEqual(await counts(), before);
  assert.equal(events, eventCount);
  const changed = await file([entry()]);
  const p = await call(changed);
  assert.equal(
    (
      await call(changed, "save", {
        ...fields,
        expectedHash: p.body.data.fileHash,
      })
    ).status,
    409,
  );
});
test("concurrent identical requests create only once", async () => {
  const buffer = await file([entry()]);
  const preview = await call(buffer);
  const fields = {
    idempotencyKey: randomUUID(),
    expectedHash: preview.body.data.fileHash,
  };
  const results = await Promise.all([
    call(buffer, "save", fields),
    call(buffer, "save", fields),
  ]);
  assert.deepEqual(results.map((x) => x.status).sort(), [200, 201]);
  assert.equal(results[0].body.data.importId, results[1].body.data.importId);
});
test("invalid rows, duplicate SKUs, formulas and unsupported precision cannot partially create items", async () => {
  const a = entry();
  const b = entry();
  b[7] = "1,000";
  const buffer = await file([a, b]);
  const before = await counts();
  const preview = await call(buffer);
  assert.equal(preview.body.data.valid, false);
  assert.ok(preview.body.data.errors.some((x) => x.row === 3));
  assert.equal(
    (
      await call(buffer, "save", {
        idempotencyKey: randomUUID(),
        expectedHash: preview.body.data.fileHash,
      })
    ).status,
    400,
  );
  assert.deepEqual(await counts(), before);
  for (const rows of [
    [a, a],
    [Object.assign(entry(), { 5: 0.000001, 6: 0.001 })],
  ])
    assert.equal((await call(await file(rows))).body.data.valid, false);
  const formulas = await file([entry()], (s) => {
    s.getCell("H2").value = { formula: "2+2", result: 4 };
  });
  assert.equal((await call(formulas)).body.data.valid, false);
});
test("existing SKU and changed file are rejected, including a race after preview", async () => {
  const row = entry();
  const buffer = await file([row]);
  const preview = await call(buffer);
  await pool.query(
    "INSERT INTO inventory_items(business_id,name,sku,item_type,base_unit) VALUES(1,'Already exists',?,'RAW_MATERIAL','GRAM')",
    [row[0]],
  );
  assert.equal((await call(buffer)).body.data.valid, false);
  assert.equal(
    (
      await call(buffer, "save", {
        idempotencyKey: randomUUID(),
        expectedHash: preview.body.data.fileHash,
      })
    ).status,
    409,
  );
  const changed = await file([entry()]);
  assert.equal(
    (
      await call(changed, "save", {
        idempotencyKey: randomUUID(),
        expectedHash: preview.body.data.fileHash,
      })
    ).body.code,
    "IMPORT_FILE_CHANGED",
  );
});
test("rolls back all previously inserted rows when a later presentation insert fails", async () => {
  await pool.query(
    "CREATE TRIGGER reject_import_presentation BEFORE INSERT ON inventory_purchase_presentations FOR EACH ROW BEGIN IF NEW.name='Reject fixture' THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Fixture rejection'; END IF; END",
  );
  try {
    const a = entry(),
      b = entry();
    b[4] = "Reject fixture";
    const buffer = await file([a, b]);
    const preview = await call(buffer);
    const before = await counts();
    const saved = await call(buffer, "save", {
      idempotencyKey: randomUUID(),
      expectedHash: preview.body.data.fileHash,
    });
    assert.equal(saved.status, 500);
    assert.deepEqual(await counts(), before);
  } finally {
    await pool.query("DROP TRIGGER reject_import_presentation");
  }
});
test("enforces authentication, both permissions, tenant and assigned location boundaries", async () => {
  const buffer = await file([entry()]);
  assert.equal((await call(buffer, "preview", {}, "")).status, 401);
  assert.equal((await call(buffer, "preview", {}, "reader")).status, 403);
  assert.equal(
    (await call(buffer, "preview", { locationId: "2" }, "assigned")).status,
    403,
  );
  assert.equal(
    (await call(buffer, "preview", { locationId: "3" })).status,
    409,
  );
});
test("rejects corrupt archives, excessive rows and malformed headers", async () => {
  assert.equal((await call(Buffer.from("not xlsx"))).status, 400);
  for (const modify of [
    (s) => {
      s.getCell("A1").value = "Wrong header";
    },
    (s) => {
      s.getCell("B502").value = "Too many";
    },
  ])
    assert.equal((await call(await file([entry()], modify))).status, 400);
});
