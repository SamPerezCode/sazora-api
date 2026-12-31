// Uses its own disposable MySQL. Never loads .env or connects to the business.
const assert = require("node:assert/strict"),
  fs = require("node:fs"),
  path = require("node:path"),
  vm = require("node:vm"),
  ts = require("typescript"),
  crypto = require("node:crypto");
const { test, before, after } = require("node:test");
const { startIsolatedMysql } = require("./helpers/isolated-mysql.cjs");
let db, pool, repo, schema, workbook;
const cache = new Map();
function load(f) {
  f = path.resolve("src", f);
  if (f.endsWith(path.join("database", "pool.ts")))
    return { databasePool: pool };
  if (cache.has(f)) return cache.get(f).exports;
  const m = { exports: {} };
  cache.set(f, m);
  const code = ts.transpileModule(fs.readFileSync(f, "utf8"), {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
      esModuleInterop: true,
    },
  }).outputText;
  vm.runInThisContext("(function(require,module,exports){" + code + "\n})", {
    filename: f,
  })(
    (n) =>
      n.startsWith(".")
        ? load(path.resolve(path.dirname(f), n + ".ts"))
        : require(n),
    m,
    m.exports,
  );
  return m.exports;
}
const auth = {
  businessId: "1",
  membershipId: "1",
  locationAccess: {
    hasGlobalAccess: true,
    defaultLocationId: "1",
    locations: [],
  },
};
const scoped = {
  ...auth,
  locationAccess: {
    hasGlobalAccess: false,
    defaultLocationId: "1",
    locations: [{ id: "1" }],
  },
};
const other = {
  businessId: "2",
  membershipId: "2",
  locationAccess: {
    hasGlobalAccess: true,
    defaultLocationId: "3",
    locations: [],
  },
};
function input(
  date,
  lines,
  locationId = "1",
  idempotencyKey = crypto.randomUUID(),
) {
  return schema.saveDailyProductionSchema.parse({
    date,
    locationId,
    idempotencyKey,
    lines: lines.map((l) => ({
      productId: "1",
      unitsPerPackage: "1",
      quantity: "10",
      ...l,
    })),
  });
}
function query(patch = {}) {
  return schema.dailyProductionQuerySchema.parse({
    from: "2026-01-01",
    to: "2027-12-31",
    ...patch,
  });
}
before(
  async () => {
    db = await startIsolatedMysql();
    pool = db.pool;
    await pool.query(`CREATE TABLE business_locations(id BIGINT UNSIGNED PRIMARY KEY,business_id BIGINT UNSIGNED NOT NULL,name VARCHAR(150),code VARCHAR(80),is_active BOOLEAN DEFAULT TRUE,is_inventory_location BOOLEAN DEFAULT TRUE,UNIQUE(business_id,id));
 CREATE TABLE business_memberships(id BIGINT UNSIGNED PRIMARY KEY,business_id BIGINT UNSIGNED NOT NULL,UNIQUE(business_id,id));
 CREATE TABLE categories(id BIGINT UNSIGNED PRIMARY KEY,business_id BIGINT UNSIGNED,name VARCHAR(150));
 CREATE TABLE products(id BIGINT UNSIGNED PRIMARY KEY,business_id BIGINT UNSIGNED NOT NULL,name VARCHAR(150),sku VARCHAR(50),category_id BIGINT UNSIGNED,is_active BOOLEAN DEFAULT TRUE,UNIQUE(business_id,id));
 CREATE TABLE schema_migrations(migration_number INT PRIMARY KEY,filename VARCHAR(255),checksum_sha256 VARCHAR(64),execution_source VARCHAR(20),notes VARCHAR(500));
 CREATE TABLE inventory_movements(id INT PRIMARY KEY,note VARCHAR(50));INSERT INTO inventory_movements VALUES(1,'Untouched stock');
 INSERT INTO business_locations VALUES(1,1,'Plant','PLANT',1,1),(2,1,'Shop','SHOP',1,1),(3,2,'Other','OTHER',1,1);
 INSERT INTO business_memberships VALUES(1,1),(2,2);INSERT INTO categories VALUES(1,1,'Bakery'),(2,2,'Other');
 INSERT INTO products VALUES(1,1,'Pan de queso','P1',1,1),(2,1,'Pan francés','P2',1,1),(3,2,'Other bread','X1',2,1),(4,1,'Old bread','P4',1,0);`);
    await pool.query(
      fs.readFileSync(
        "src/database/migrations/092_daily_production.sql",
        "utf8",
      ),
    );
    repo = load("modules/daily-production/daily-production.repository.ts");
    schema = load("modules/daily-production/daily-production.schema.ts");
    workbook = load("modules/daily-production/daily-production.workbook.ts");
  },
  { timeout: 120000 },
);
after(async () => {
  await db?.stop();
});
test("saves packs as base units; unknown counts remain null, explicit zero survives", async () => {
  const result = await repo.saveDailyProduction(
    auth,
    input("2026-12-31", [
      {
        quantity: "8",
        presentationName: "Bolsa de 6",
        unitsPerPackage: "6",
        openingQuantity: "0",
        closingQuantity: "2",
      },
    ]),
  );
  const r = result.records[0];
  assert.equal(r.units, 48);
  assert.equal(r.openingUnits, 0);
  assert.equal(r.closingUnits, 12);
  assert.equal(r.version, 1);
  const catalog = await repo.getDailyProductionCatalog(auth);
  assert.equal(
    catalog.products.find((p) => p.id === "1").presentations[0].unitsPerPackage,
    6,
  );
  assert(!catalog.products.some((p) => p.id === "3" || p.id === "4"));
});
test("unknown opening and closing are not zero", async () => {
  const r = (
    await repo.saveDailyProduction(
      auth,
      input("2026-12-30", [{ productId: "2" }]),
    )
  ).records[0];
  assert.equal(r.openingUnits, null);
  assert.equal(r.closingUnits, null);
});
test("same request retry is a replay and a different payload with same key fails", async () => {
  const body = input("2026-12-29", [{ quantity: "14" }]);
  const first = await repo.saveDailyProduction(auth, body);
  const again = await repo.saveDailyProduction(auth, body);
  assert.equal(again.replayed, true);
  assert.equal(first.records[0].id, again.records[0].id);
  await assert.rejects(
    repo.saveDailyProduction(auth, {
      ...body,
      lines: [{ ...body.lines[0], quantity: 90 }],
    }),
    (e) => e.code === "IDEMPOTENCY_CONFLICT",
  );
});
test("a second record for the same day/product is rejected instead of double counting", async () => {
  await assert.rejects(
    repo.saveDailyProduction(auth, input("2026-12-31", [{ quantity: "80" }])),
    (e) => e.code === "DAILY_PRODUCTION_VERSION_CONFLICT",
  );
  const report = await repo.readDailyProduction(
    auth,
    query({ from: "2026-12-31", to: "2026-12-31" }),
  );
  assert.equal(report.totals.units, 48);
});
test("correction replaces the total with optimistic locking and retains audit history", async () => {
  const change = input("2026-12-31", [
    {
      version: 1,
      quantity: "9",
      presentationName: "Bolsa de 6",
      unitsPerPackage: "6",
    },
  ]);
  const r = (await repo.saveDailyProduction(auth, change)).records[0];
  assert.equal(r.version, 2);
  assert.equal(r.units, 54);
  await assert.rejects(
    repo.saveDailyProduction(auth, {
      ...change,
      idempotencyKey: crypto.randomUUID(),
    }),
    (e) => e.code === "DAILY_PRODUCTION_VERSION_CONFLICT",
  );
  const [[history]] = await pool.query(
    "SELECT COUNT(*) n FROM daily_production_events WHERE record_id=?",
    [r.id],
  );
  assert.equal(history.n, 2);
});
test("batch is atomic, including any new presentation definition", async () => {
  await assert.rejects(
    repo.saveDailyProduction(
      auth,
      input("2026-12-28", [
        {
          quantity: "5",
          presentationName: "Never saved",
          unitsPerPackage: "4",
        },
        { productId: "3" },
      ]),
    ),
  );
  const [[rows]] = await pool.query(
    "SELECT COUNT(*) n FROM daily_production_records WHERE production_date='2026-12-28'",
  );
  assert.equal(rows.n, 0);
  const [[packs]] = await pool.query(
    "SELECT COUNT(*) n FROM daily_production_presentations WHERE name='Never saved'",
  );
  assert.equal(packs.n, 0);
});
test("saved package size is immutable and cannot silently rewrite earlier quantities", async () => {
  await assert.rejects(
    repo.saveDailyProduction(
      auth,
      input("2026-12-27", [
        {
          quantity: "3",
          presentationName: "Bolsa de 6",
          unitsPerPackage: "12",
        },
      ]),
    ),
    (e) => e.code === "PRESENTATION_CONFLICT",
  );
});
test("tenant and assigned-location restrictions apply to catalog, writes, report and export", async () => {
  await repo.saveDailyProduction(
    other,
    input("2026-12-31", [{ productId: "3", quantity: "999" }], "3"),
  );
  await repo.saveDailyProduction(
    auth,
    input("2026-12-31", [{ productId: "2", quantity: "8" }], "2"),
  );
  assert.equal(
    (await repo.getDailyProductionCatalog(scoped)).locations.length,
    1,
  );
  assert.equal(
    (
      await repo.readDailyProduction(
        scoped,
        query({ from: "2026-12-31", to: "2026-12-31" }),
        true,
      )
    ).totals.units,
    54,
  );
  assert.equal(
    (await repo.readDailyProduction(other, query(), true)).totals.units,
    999,
  );
  await assert.rejects(
    repo.readDailyProduction(scoped, query({ locationId: "2" }), true),
    (e) => e.code === "LOCATION_ACCESS_DENIED",
  );
  await assert.rejects(
    repo.saveDailyProduction(scoped, input("2026-12-25", [{}], "2")),
    (e) => e.code === "LOCATION_ACCESS_DENIED",
  );
  await assert.rejects(
    repo.saveDailyProduction(auth, input("2026-12-25", [{ productId: "3" }])),
    (e) => e.code === "PRODUCT_UNAVAILABLE",
  );
});
test("period groups use the recorded local date and Monday weeks across the year boundary", async () => {
  await repo.saveDailyProduction(
    auth,
    input("2027-01-01", [{ quantity: "20" }]),
  );
  const r = await repo.readDailyProduction(
    auth,
    query({
      from: "2026-12-31",
      to: "2027-01-01",
      groupBy: "week",
      locationId: "1",
    }),
  );
  assert.deepEqual(r.byPeriod, [{ period: "2026-12-28", units: 74 }]);
  assert.equal(r.totals.dayCount, 2);
  const years = await repo.readDailyProduction(
    auth,
    query({
      from: "2026-12-31",
      to: "2027-01-01",
      groupBy: "year",
      locationId: "1",
    }),
  );
  assert.deepEqual(years.byPeriod, [
    { period: "2026", units: 54 },
    { period: "2027", units: 20 },
  ]);
});
test("Excel exports all matching rows, respects product filters and keeps blank counts", async () => {
  const report = await repo.readDailyProduction(
    auth,
    query({ productId: "2", pageSize: "1" }),
    true,
  );
  assert.equal(report.records.length, 2);
  const book = workbook.dailyProductionWorkbook(report);
  const bytes = await book.xlsx.writeBuffer();
  const ExcelJS = require("exceljs");
  const loaded = new ExcelJS.Workbook();
  await loaded.xlsx.load(bytes);
  const sheet = loaded.getWorksheet("Detalle diario");
  assert.equal(sheet.rowCount, 3);
  assert.equal(sheet.getCell("H2").value, null);
  assert.equal(sheet.getCell("J2").value, null);
  assert.equal(loaded.getWorksheet("Por producto").rowCount, 2);
});
test("schema rejects invalid dates, duplicate products, fractional and overflow counts", () => {
  for (const partial of [
    { date: "2026-02-30" },
    { lines: [{ productId: "1", unitsPerPackage: "1", quantity: "1.5" }] },
    {
      lines: [
        {
          productId: "1",
          presentationName: "Pack",
          unitsPerPackage: "1000000",
          quantity: "9999999",
        },
      ],
    },
  ]) {
    assert.equal(
      schema.saveDailyProductionSchema.safeParse({
        idempotencyKey: crypto.randomUUID(),
        locationId: "1",
        date: "2026-12-31",
        lines: [{ productId: "1", unitsPerPackage: "1", quantity: "1" }],
        ...partial,
      }).success,
      false,
    );
  }
  assert.throws(() => input("2026-12-31", [{}, {}]));
  assert.throws(() => query({ from: "2027-01-01", to: "2026-01-01" }));
});
test("count control creates no stock movements", async () => {
  const [rows] = await pool.query("SELECT * FROM inventory_movements");
  assert.deepEqual(rows, [{ id: 1, note: "Untouched stock" }]);
});
