// No .env, no real payments/printers, no production DB. Real private MySQL + inventory ledger.
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ts = require("typescript");
const { randomUUID } = require("node:crypto");
const { test, before, after } = require("node:test");
const express = require("express");
const { startIsolatedMysql } = require("./helpers/isolated-mysql.cjs");
let database,
  pool,
  server,
  base,
  quick,
  orders,
  complete,
  investment,
  costs,
  quickSchema,
  orderSchema,
  assetSchema;
const auth = {
  businessId: "1",
  membershipId: "1",
  permissions: [
    "inventory.assets.read",
    "inventory.assets.manage",
    "inventory.reports.read",
  ],
  locationAccess: {
    hasGlobalAccess: true,
    defaultLocationId: "1",
    locations: [],
  },
};
const users = {
  admin: auth,
  other: { ...auth, businessId: "2", membershipId: "3" },
  restricted: {
    ...auth,
    locationAccess: {
      hasGlobalAccess: false,
      defaultLocationId: "2",
      locations: [{ id: "2" }],
    },
  },
  limited: { ...auth, permissions: [] },
};
const cache = new Map();
function load(relative) {
  const filename = path.resolve(__dirname, "../src", relative);
  if (filename.endsWith(path.join("database", "pool.ts")))
    return { databasePool: pool };
  if (filename.endsWith(path.join("realtime", "realtime.events.ts")))
    return { emitInventoryChanged() {} };
  if (filename.endsWith("authenticate.middleware.ts"))
    return {
      authenticate: (req, _res, next) => {
        req.auth = users[req.headers.authorization || "admin"];
        next();
      },
    };
  if (cache.has(filename)) return cache.get(filename).exports;
  const module = { exports: {} };
  cache.set(filename, module);
  const js = ts.transpileModule(readFileSync(filename, "utf8"), {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
      esModuleInterop: true,
    },
  }).outputText;
  vm.runInThisContext(`(function(require,module,exports){${js}\n})`, {
    filename,
  })(
    (name) =>
      name.startsWith(".")
        ? load(path.resolve(path.dirname(filename), name + ".ts"))
        : require(name),
    module,
    module.exports,
  );
  return module.exports;
}
const api = async (method, url, body, user = "admin") => {
  const response = await fetch(base + url, {
    method,
    headers: { authorization: user, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
};
const ok = (r, status = 200) => {
  assert.equal(r.status, status, JSON.stringify(r.body));
  return r.body.data;
};
const extra = (amount = "15.00", type = "ACTUAL") => ({
  concept: "Gas de prueba",
  amount,
  costType: type,
  notes: null,
});
let nextItem = 100;
async function items() {
  const ids = [++nextItem, ++nextItem, ++nextItem].map(String);
  for (const [index, id] of ids.entries())
    await pool.execute(
      "INSERT INTO inventory_items(id,business_id,name,item_type,base_unit,current_stock) VALUES(?,1,?,?,?,?)",
      [
        id,
        "Prueba " + id,
        index === 0 ? "RAW_MATERIAL" : "FINISHED_GOOD",
        "UNIT",
        index === 0 ? "10.000" : "0",
      ],
    );
  await pool.execute(
    "INSERT INTO inventory_location_balances(business_id,location_id,inventory_item_id,current_stock,average_unit_cost,inventory_value,valuation_status) VALUES(1,1,?,10,10,100,'VALUED')",
    [ids[0]],
  );
  return ids;
}
const production = (ids, additionalCosts) =>
  quickSchema.createProductionSchema.parse({
    locationId: "1",
    inputs: [{ inventoryItemId: ids[0], quantity: "10" }],
    outputs: [
      {
        inventoryItemId: ids[1],
        quantity: "10",
        costAllocationPercentage: "60",
      },
      {
        inventoryItemId: ids[2],
        quantity: "5",
        costAllocationPercentage: "40",
      },
    ],
    ...(additionalCosts ? { additionalCosts } : {}),
  });
const asset = (overrides = {}) => ({
  locationId: "1",
  code: "ASSET-" + randomUUID(),
  name: "Horno ficticio",
  category: "OVEN",
  acquisitionCost: "1000000.00",
  acquisitionDate: "2026-12-12",
  idempotencyKey: randomUUID(),
  ...overrides,
});
before(
  async () => {
    database = await startIsolatedMysql();
    pool = database.pool;
    await pool.query(
      readFileSync(path.join(__dirname, "fixtures/printing-base.sql"), "utf8"),
    );
    await pool.query(
      readFileSync(
        path.join(__dirname, "fixtures/production-assets.sql"),
        "utf8",
      ),
    );
    await pool.query(
      readFileSync(
        path.join(
          __dirname,
          "../src/database/migrations/086_production_costs_and_inventory_assets.sql",
        ),
        "utf8",
      ),
    );
    await pool.query(
      readFileSync(
        path.join(
          __dirname,
          "../src/database/migrations/087_inventory_waste_reporting.sql",
        ),
        "utf8",
      ),
    );
    quick = load(
      "modules/production/repositories/valued-production.repository.ts",
    );
    orders = load(
      "modules/production-orders/repositories/production-order.repository.ts",
    );
    complete = load(
      "modules/production-orders/repositories/complete-production-order.repository.ts",
    );
    investment = load(
      "modules/inventory-assets/repositories/inventory-investment.repository.ts",
    );
    costs = load(
      "modules/production/repositories/production-cost.repository.ts",
    );
    quickSchema = load("modules/production/schemas/production.schema.ts");
    orderSchema = load(
      "modules/production-orders/schemas/production-order.schema.ts",
    );
    assetSchema = load(
      "modules/inventory-assets/schemas/inventory-asset.schema.ts",
    );
    const app = express();
    app.use(express.json());
    app.use(
      "/inventory-assets",
      load("modules/inventory-assets/inventory-asset.routes.ts")
        .inventoryAssetRouter,
    );
    app.use(
      "/inventory-reports",
      load("modules/inventory-reports/inventory-report.routes.ts")
        .inventoryReportRouter,
    );
    app.use((err, _req, res, _next) =>
      res
        .status(err.statusCode ?? (err.name === "ZodError" ? 400 : 500))
        .json({ code: err.code, message: err.message }),
    );
    server = app.listen(0, "127.0.0.1");
    await new Promise((r) => server.once("listening", r));
    base = `http://127.0.0.1:${server.address().port}`;
  },
  { timeout: 120000 },
);
after(async () => {
  if (server) await new Promise((r) => server.close(r));
  if (database) await database.stop();
});

test("quick production adds costs once, preserves allocation, ledger and cost average; no cash movement", async () => {
  const ids = await items();
  const before = await investment.findInventoryInvestment("1");
  const movement = await quick.createValuedProductionRecord(
    "1",
    "1",
    production(ids, [extra("10"), extra("5", "ESTIMATED")]),
  );
  const out = movement.lines.filter((l) => l.direction === "IN");
  assert.deepEqual(
    out.map((l) => l.totalCost),
    ["69.000000", "46.000000"],
  );
  assert.deepEqual(
    out.map((l) => l.unitCost),
    ["6.900000", "9.200000"],
  );
  const detail = await costs.readProductionCosts("1", movement.id);
  assert.deepEqual(detail.costSummary, {
    materialCost: "100.000000",
    additionalCost: "15.000000",
    estimatedAdditionalCost: "5.000000",
    totalCost: "115.000000",
    hasEstimatedCosts: true,
  });
  const [balances] = await pool.execute(
    "SELECT CAST(inventory_value AS CHAR) AS value FROM inventory_location_balances WHERE inventory_item_id IN(?,?,?) ORDER BY inventory_item_id",
    ids,
  );
  assert.deepEqual(
    balances.map((b) => b.value),
    ["0.000000", "69.000000", "46.000000"],
  );
  const after = await investment.findInventoryInvestment("1");
  assert.equal(
    Number(after.knownStockValue) - Number(before.knownStockValue),
    15,
  );
  const [tables] = await pool.query(
    "SELECT COUNT(*) n FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name='cash_movements'",
  );
  assert.equal(tables[0].n, 0);
});
test("omitting additional costs retains existing material-only calculation", async () => {
  const ids = await items(),
    movement = await quick.createValuedProductionRecord(
      "1",
      "1",
      production(ids),
    );
  assert.deepEqual(
    movement.lines.filter((l) => l.direction === "IN").map((l) => l.totalCost),
    ["60.000000", "40.000000"],
  );
  assert.equal(
    (await costs.readProductionCosts("1", movement.id)).costSummary
      .additionalCost,
    "0.000000",
  );
});
test("failure saving cost details rolls back all stock and movement writes", async () => {
  const ids = await items();
  await pool.query(
    "CREATE TRIGGER reject_test_cost BEFORE INSERT ON production_cost_details FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Fictional failure'",
  );
  await assert.rejects(() =>
    quick.createValuedProductionRecord("1", "1", production(ids, [extra()])),
  );
  await pool.query("DROP TRIGGER reject_test_cost");
  const [rows] = await pool.execute(
    "SELECT CAST(current_stock AS CHAR) stock,CAST(inventory_value AS CHAR) value FROM inventory_location_balances WHERE inventory_item_id=?",
    [ids[0]],
  );
  assert.deepEqual(rows[0], { stock: "10.000", value: "100.000000" });
  const [lines] = await pool.execute(
    "SELECT COUNT(*) n FROM inventory_movement_lines WHERE inventory_item_id=?",
    [ids[0]],
  );
  assert.equal(lines[0].n, 0);
});
async function newOrder(additionalCosts) {
  const ids = await items();
  const data = {
    recipeId: "1",
    locationId: "1",
    batchQuantity: "1",
    recipeCodeSnapshot: "TEST",
    recipeNameSnapshot: "Prueba",
    plannedFor: null,
    notes: null,
    additionalCosts,
    inputs: [
      {
        inventoryItemId: ids[0],
        inventoryItemName: "Insumo",
        inventoryItemSku: null,
        baseUnit: "UNIT",
        plannedQuantity: "10",
      },
    ],
    outputs: [
      {
        inventoryItemId: ids[1],
        inventoryItemName: "Resultado",
        inventoryItemSku: null,
        baseUnit: "UNIT",
        plannedQuantity: "10",
        costAllocationPercentage: "100",
      },
    ],
  };
  const order = await orders.insertProductionOrder("1", "1", data);
  return { order, ids, data };
}
test("recipe order stores draft costs, freezes final costs on completion and cannot complete twice", async () => {
  const { order, ids } = await newOrder([extra("20", "ESTIMATED")]);
  assert.equal(order.additionalCosts[0].amount, "20");
  await pool.execute(
    "UPDATE production_orders SET status='IN_PROGRESS' WHERE id=?",
    [order.id],
  );
  const data = orderSchema.completeProductionOrderSchema.parse({
    version: 1,
    inputs: [{ inventoryItemId: ids[0], quantity: "10" }],
    outputs: [{ inventoryItemId: ids[1], quantity: "10" }],
  });
  const result = await complete.completeProductionOrderRecord(
    "1",
    "1",
    order.id,
    data,
  );
  assert.equal(result.kind, "COMPLETED");
  assert.equal(result.productionOrder.costSummary.totalCost, "120.000000");
  assert.equal(result.productionOrder.additionalCosts[0].costType, "ESTIMATED");
  const again = await complete.completeProductionOrderRecord(
    "1",
    "1",
    order.id,
    data,
  );
  assert.equal(again.kind, "VERSION_CONFLICT");
});
test("completion explicitly replaces estimated costs; empty list clears and old clients omit safely", async () => {
  for (const override of [[extra("5")], []]) {
    const { order, ids } = await newOrder([extra("20", "ESTIMATED")]);
    await pool.execute(
      "UPDATE production_orders SET status='IN_PROGRESS' WHERE id=?",
      [order.id],
    );
    const data = orderSchema.completeProductionOrderSchema.parse({
      version: 1,
      additionalCosts: override,
      inputs: [{ inventoryItemId: ids[0], quantity: "10" }],
      outputs: [{ inventoryItemId: ids[1], quantity: "10" }],
    });
    const result = await complete.completeProductionOrderRecord(
      "1",
      "1",
      order.id,
      data,
    );
    assert.equal(
      result.productionOrder.costSummary.additionalCost,
      override.length ? "5.000000" : "0.000000",
    );
  }
  assert.equal(
    orderSchema.updateProductionOrderSchema.parse({
      recipeId: "1",
      locationId: "1",
      batchQuantity: "1",
      version: 1,
    }).additionalCosts,
    undefined,
  );
});
test("asset create replay and edits are audited; version/tenant/location permissions enforced", async () => {
  const input = asset();
  const first = ok(await api("POST", "/inventory-assets", input), 201);
  const replay = ok(await api("POST", "/inventory-assets", input));
  assert.equal(first.asset.id, replay.asset.id);
  assert.equal(
    (
      await api("POST", "/inventory-assets", {
        ...input,
        acquisitionCost: "2000000.00",
      })
    ).body.code,
    "INVENTORY_ASSET_KEY_CONFLICT",
  );
  assert.equal(
    (
      await api(
        "GET",
        `/inventory-assets/${first.asset.id}`,
        undefined,
        "other",
      )
    ).status,
    404,
  );
  assert.equal(
    (
      await api(
        "GET",
        `/inventory-assets/${first.asset.id}`,
        undefined,
        "restricted",
      )
    ).status,
    403,
  );
  assert.equal(
    (await api("POST", "/inventory-assets", asset(), "limited")).status,
    403,
  );
  const { idempotencyKey, ...fields } = input;
  const updated = ok(
    await api("PUT", `/inventory-assets/${first.asset.id}`, {
      ...fields,
      locationId: "2",
      status: "MAINTENANCE",
      version: 1,
    }),
  );
  assert.equal(updated.asset.version, 2);
  const conflict = await api("PUT", `/inventory-assets/${first.asset.id}`, {
    ...fields,
    version: 1,
  });
  assert.equal(conflict.body.code, "INVENTORY_ASSET_VERSION_CONFLICT");
  const detail = ok(await api("GET", `/inventory-assets/${first.asset.id}`));
  assert.deepEqual(
    detail.events.map((e) => e.eventType),
    ["CREATED", "TRANSFERRED"],
  );
  assert.equal(
    (
      await api(
        "GET",
        "/inventory-assets?locationId=1",
        undefined,
        "restricted",
      )
    ).status,
    403,
  );
});
test("asset audit failure rolls back registration; duplicate business codes never insert two assets", async () => {
  await pool.query(
    "CREATE TRIGGER reject_asset_event BEFORE INSERT ON inventory_asset_events FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Fictional failure'",
  );
  const input = asset();
  assert.equal((await api("POST", "/inventory-assets", input)).status, 500);
  await pool.query("DROP TRIGGER reject_asset_event");
  const listed = ok(await api("GET", `/inventory-assets?search=${input.code}`));
  assert.equal(listed.pagination.total, 0);
  ok(await api("POST", "/inventory-assets", input), 201);
  assert.equal(
    (
      await api("POST", "/inventory-assets", {
        ...input,
        idempotencyKey: randomUUID(),
      })
    ).status,
    409,
  );
});
test("investment includes stock of all types and active equipment once; retirement removes only current equipment value", async () => {
  const before = await investment.findInventoryInvestment("1");
  const input = asset({ acquisitionCost: "800.00" });
  const created = ok(await api("POST", "/inventory-assets", input), 201);
  const after = await investment.findInventoryInvestment("1");
  assert.equal(
    Number(after.knownRecordedValue) - Number(before.knownRecordedValue),
    800,
  );
  assert.equal(after.activeAssetCount, before.activeAssetCount + 1);
  const { idempotencyKey, ...fields } = input;
  assert.equal(
    (
      await api("PUT", `/inventory-assets/${created.asset.id}`, {
        ...fields,
        status: "RETIRED",
        version: 1,
      })
    ).status,
    400,
  );
  ok(
    await api("PUT", `/inventory-assets/${created.asset.id}`, {
      ...fields,
      status: "RETIRED",
      retirementReason: "Baja de prueba",
      version: 1,
    }),
  );
  const retired = await investment.findInventoryInvestment("1");
  assert.equal(retired.knownRecordedValue, before.knownRecordedValue);
  const preserved = ok(
    await api("GET", `/inventory-assets/${created.asset.id}`),
  );
  assert.equal(preserved.asset.acquisitionCost, "800.00");
  assert.equal(preserved.events[1].eventType, "RETIRED");
});
test("unknown costs yield an incomplete total, keep known subtotal and respect global/location summary", async () => {
  const created = ok(
    await api("POST", "/inventory-assets", asset({ acquisitionCost: null })),
    201,
  );
  const summary = ok(
    await api("GET", "/inventory-reports/summary?locationId=1"),
  );
  assert.equal(summary.investment.totalRecordedValue, null);
  assert.equal(summary.investment.isComplete, false);
  assert.equal(summary.investment.unvaluedAssetCount, 1);
  assert.notEqual(summary.summary.totalInventoryValue, null);
  const id = ++nextItem;
  await pool.execute(
    "INSERT INTO inventory_items(id,business_id,name,item_type,base_unit) VALUES(?,1,'Unknown','SEMI_FINISHED','UNIT')",
    [id],
  );
  await pool.execute(
    "INSERT INTO inventory_location_balances(business_id,location_id,inventory_item_id,current_stock,valuation_status) VALUES(1,1,?,2,'UNVALUED')",
    [id],
  );
  const missing = ok(
    await api("GET", "/inventory-reports/summary?locationId=1"),
  );
  assert.equal(missing.summary.totalInventoryValue, null);
  assert.equal(missing.investment.stockValue, null);
  assert.equal(missing.investment.unvaluedStockCount, 1);
  assert.ok(Number(missing.investment.knownRecordedValue) > 0);
  const restricted = ok(
    await api("GET", "/inventory-reports/summary", undefined, "restricted"),
  );
  assert.equal(restricted.scope.location.id, "2");
  assert.equal(restricted.investment.unvaluedAssetCount, 0);
  assert.equal(
    (
      await api(
        "GET",
        "/inventory-reports/summary?locationId=1",
        undefined,
        "restricted",
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await api(
        "GET",
        "/inventory-assets/" + created.asset.id,
        undefined,
        "other",
      )
    ).status,
    404,
  );
});
test("strict schemas reject invalid expenses and equipment is never available as a recipe item", () => {
  for (const amount of ["-1", "0", "1.234", "NaN"])
    assert.equal(
      quickSchema.createProductionSchema.safeParse({
        locationId: "1",
        inputs: [{ inventoryItemId: "1", quantity: "1" }],
        outputs: [{ inventoryItemId: "2", quantity: "1" }],
        additionalCosts: [extra(amount)],
      }).success,
      false,
    );
  assert.equal(
    assetSchema.createInventoryAssetSchema.safeParse(
      asset({ acquisitionDate: "2026-02-30" }),
    ).success,
    false,
  );
  assert.equal(
    assetSchema.createInventoryAssetSchema.safeParse(
      asset({ category: "RAW_MATERIAL" }),
    ).success,
    false,
  );
});

test("production reports include additional costs without changing material consumption metrics", async () => {
  const { order, ids } = await newOrder([extra("25")]);
  await pool.execute(
    "UPDATE production_orders SET status='IN_PROGRESS' WHERE id=?",
    [order.id],
  );
  await complete.completeProductionOrderRecord("1", "1", order.id, {
    version: 1,
    inputs: [{ inventoryItemId: ids[0], quantity: "10" }],
    outputs: [{ inventoryItemId: ids[1], quantity: "10" }],
  });
  const repo = load(
    "modules/production-reports/repositories/production-report.repository.ts",
  );
  const filters = {
    period: { start: "2000-01-01 00:00:00", end: "2100-01-01 00:00:00" },
    dateField: "COMPLETED",
    locationIds: ["1"],
    status: "COMPLETED",
    page: 1,
    pageSize: 100,
  };
  const history = await repo.findProductionOrderHistory("1", filters);
  const record = history.orders.find((r) => r.productionOrderId === order.id);
  assert.equal(Number(record.actualInputCost), 100);
  assert.equal(Number(record.totalResourceCost), 125);
  assert.equal(Number(record.producedInventoryValue), 125);
  const summary = await repo.findProductionReportSummary("1", filters);
  assert.equal(
    Number(summary.totalResourceCost),
    Number(summary.producedInventoryValue) + Number(summary.declaredWasteCost),
  );
  const grouped = await repo.findGroupedProductionReport(
    "1",
    filters,
    "LOCATION",
  );
  assert.equal(grouped.groups?.length ?? grouped.length, 1);
});
