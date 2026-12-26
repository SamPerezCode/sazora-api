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
    permissions: ["inventory.reports.read"],
    locationAccess: { hasGlobalAccess: true },
  },
  reader: {
    businessId: "1",
    membershipId: "1",
    permissions: [],
    locationAccess: { hasGlobalAccess: true },
  },
  other: {
    businessId: "2",
    membershipId: "3",
    permissions: ["inventory.reports.read"],
    locationAccess: { hasGlobalAccess: true },
  },
  assigned: {
    businessId: "1",
    membershipId: "2",
    permissions: ["inventory.reports.read"],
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
      fs.readFileSync("tests/fixtures/printing-base.sql", "utf8"),
    );
    await pool.query(
      fs.readFileSync("tests/fixtures/production-assets.sql", "utf8"),
    );
    await pool.query(
      "ALTER TABLE businesses ADD timezone VARCHAR(80),ADD currency_code VARCHAR(3),ADD is_active BOOLEAN DEFAULT TRUE;UPDATE businesses SET name='Fictional business',timezone='America/Bogota',currency_code='COP';ALTER TABLE inventory_items ADD created_at DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3),ADD updated_at DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3)",
    );
    await pool.query(
      "INSERT INTO inventory_items(id,business_id,sku,name,item_type,base_unit,current_stock,is_active) VALUES(1,1,'COR','Pulpa de corozo','RAW_MATERIAL','UNIT',35,1),(2,1,'FLO','Harina','RAW_MATERIAL','GRAM',1000,1),(3,1,'ZERO','Pulpa vacía','RAW_MATERIAL','UNIT',0,1),(4,1,'NEG','Negativo','RAW_MATERIAL','GRAM',-1,1),(5,1,'OLD','Inactivo','RESALE_GOOD','UNIT',2,0),(6,2,'SECRET','Other tenant','RAW_MATERIAL','UNIT',99999,1),(7,1,'EMPTY','Sin registros','RAW_MATERIAL','UNIT',0,1),(8,1,'UNKNOWN','Sin costo','RAW_MATERIAL','GRAM',1,1)",
    );
    await pool.query(
      "INSERT INTO inventory_location_balances(business_id,location_id,inventory_item_id,current_stock,minimum_stock,average_unit_cost,inventory_value,valuation_status) VALUES(1,1,1,15,5,2000,30000,'VALUED'),(1,2,1,20,5,1000,20000,'VALUED'),(1,2,2,1000,100,5,5000,'VALUED'),(1,1,3,0,1,NULL,0,'UNVALUED'),(1,1,4,-1,0,NULL,NULL,'UNVALUED'),(1,2,5,2,2,3,6,'VALUED'),(2,3,6,99999,0,10,999990,'VALUED'),(1,2,8,1,0,NULL,NULL,'UNVALUED')",
    );
    const app = express();
    app.use(
      "/reports",
      load("modules/inventory-reports/inventory-report.routes.ts")
        .inventoryReportRouter,
    );
    app.use((e, _req, res, _next) =>
      res
        .status(e.statusCode || (e.name === "ZodError" ? 400 : 500))
        .json({ code: e.code, message: e.message }),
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
async function request(query = "", user = "admin") {
  const r = await fetch(base + "/reports/stock/export" + query, {
    headers: user ? { authorization: "Bearer " + user } : {},
  });
  if (!r.ok) return { status: r.status, error: await r.json() };
  const b = Buffer.from(await r.arrayBuffer());
  assert.equal(b.readUInt32LE(0), 0x04034b50);
  const { Workbook } = require("exceljs");
  const w = new Workbook();
  await w.xlsx.load(b);
  return { status: r.status, w, headers: r.headers };
}
const skus = (w) =>
  w
    .getWorksheet("Existencias")
    .getColumn(2)
    .values.filter((v) => typeof v === "string" && v !== "SKU");
test("exports all locations with consolidated and detailed values, no foreign business and honest unknown costs", async () => {
  const r = await request("?mode=all");
  assert.equal(r.status, 200);
  assert.match(r.headers.get("content-disposition"), /existencias-general/);
  assert.match(r.headers.get("cache-control"), /no-store/);
  assert.equal(skus(r.w).length, 7);
  assert.ok(!skus(r.w).includes("SECRET"));
  const a = r.w.getWorksheet("Existencias");
  const row = a.getRow(3).values;
  const corozo = [...Array(a.rowCount)]
    .map((_, i) => a.getRow(i + 1))
    .find((r) => r.getCell(2).value === "COR");
  assert.equal(corozo.getCell(7).value, 35);
  assert.equal(corozo.getCell(9).value, 1428.571429);
  assert.equal(corozo.getCell(10).value, 50000);
  const unknown = [...Array(a.rowCount)]
    .map((_, i) => a.getRow(i + 1))
    .find((r) => r.getCell(2).value === "UNKNOWN");
  assert.equal(unknown.getCell(9).value, null);
  assert.equal(unknown.getCell(10).value, null);
  assert.equal(r.w.getWorksheet("Resumen").getCell("B14").value, null);
  assert.equal(r.w.getWorksheet("Resumen").getCell("B15").value, 55006);
  assert.equal(r.w.getWorksheet("Por ubicación").rowCount, 8);
  assert.equal(a.views[0].ySplit, 1);
  assert.ok(a.autoFilter);
});
test("selecting a location exports only its real balance records, and no location exports all", async () => {
  const pos = await request("?locationId=1");
  assert.deepEqual(new Set(skus(pos.w)), new Set(["COR", "ZERO", "NEG"]));
  const detail = pos.w.getWorksheet("Por ubicación");
  assert.equal(detail.rowCount, 4);
  for (let i = 2; i <= detail.rowCount; i++)
    assert.equal(detail.getCell(i, 7).value, "SEDE-1");
  const plant = await request("?locationId=2");
  assert.deepEqual(
    new Set(skus(plant.w)),
    new Set(["COR", "FLO", "OLD", "UNKNOWN"]),
  );
  assert.equal((await request()).w.getWorksheet("Por ubicación").rowCount, 8);
  const general = await request(
    "?mode=all&locationId=1&search=impossible&activity=inactive",
  );
  assert.equal(skus(general.w).length, 7);
  assert.equal(
    general.w.getWorksheet("Resumen").getCell("B6").value,
    "Todas las ubicaciones",
  );
});
test("honors search, type, activity, physical status, valuation and attention filters", async () => {
  for (const [q, expected] of [
    ["?search=COROZO", ["COR"]],
    ["?activity=inactive", ["OLD"]],
    ["?physical=negative", ["NEG"]],
    ["?physical=LOW_STOCK", ["OLD"]],
    ["?valuation=unvalued", ["NEG", "UNKNOWN"]],
    ["?valuation=valued", ["COR", "FLO", "OLD"]],
    ["?attention=true", ["NEG", "UNKNOWN"]],
    ["?type=RESALE_GOOD&activity=inactive", ["OLD"]],
    ["?type=FINISHED_GOOD", []],
  ]) {
    const r = await request(q);
    assert.equal(r.status, 200, JSON.stringify(r.error));
    assert.deepEqual(new Set(skus(r.w)), new Set(expected), q);
  }
});
test("enforces permission and business/location access; assigned general includes only authorized locations", async () => {
  assert.equal((await request("", "")).status, 401);
  assert.equal((await request("", "reader")).status, 403);
  assert.equal((await request("?locationId=2", "assigned")).status, 403);
  assert.equal((await request("?locationId=3")).status, 404);
  assert.deepEqual(
    new Set(skus((await request("?mode=all", "assigned")).w)),
    new Set(["COR", "ZERO", "NEG"]),
  );
  assert.deepEqual(skus((await request("?mode=all", "other")).w), ["SECRET"]);
  for (const q of [
    "?physical=invalid",
    "?page=2",
    "?search=" + encodeURIComponent("x".repeat(151)),
  ])
    assert.equal((await request(q)).status, 400);
});
test("exports all matching rows beyond the on-screen page size and keeps text cells literal", async () => {
  try {
    for (let i = 100; i < 115; i++) {
      await pool.query(
        "INSERT INTO inventory_items(id,business_id,sku,name,item_type,base_unit,current_stock,is_active) VALUES(?,1,?,?,'RAW_MATERIAL','UNIT',0,1)",
        [i, "BULK-" + i, "Bulk " + i],
      );
      await pool.query(
        "INSERT INTO inventory_location_balances(business_id,location_id,inventory_item_id,current_stock,minimum_stock,inventory_value,valuation_status) VALUES(1,2,?,0,0,0,'UNVALUED')",
        [i],
      );
    }
    assert.equal(skus((await request("?search=bulk")).w).length, 15);
    await pool.query("UPDATE inventory_items SET name='=2+2' WHERE id=100");
    const r = await request("?search=BULK-100");
    assert.equal(r.w.getWorksheet("Existencias").getCell("A2").value, "=2+2");
  } finally {
    await pool.query(
      "DELETE FROM inventory_location_balances WHERE inventory_item_id>=100",
    );
    await pool.query("DELETE FROM inventory_items WHERE id>=100");
  }
});
test("preserves high precision as text instead of silently rounding in Excel", async () => {
  try {
    await pool.query(
      "UPDATE inventory_location_balances SET inventory_value=123456789012345678.123456,average_unit_cost=8230452600823045.208230 WHERE business_id=1 AND location_id=1 AND inventory_item_id=1",
    );
    const r = await request("?locationId=1&search=COR");
    assert.equal(
      r.w.getWorksheet("Existencias").getCell("J2").value,
      "123456789012345678.123456",
    );
    assert.equal(
      r.w.getWorksheet("Por ubicación").getCell("K2").value,
      "123456789012345678.123456",
    );
  } finally {
    await pool.query(
      "UPDATE inventory_location_balances SET inventory_value=30000,average_unit_cost=2000 WHERE business_id=1 AND location_id=1 AND inventory_item_id=1",
    );
  }
});
