// Disposable local MySQL only. No .env, production requests, payments or printers.
const assert = require("node:assert/strict");
const { before, after, test } = require("node:test");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ts = require("typescript");
const express = require("express");
const { randomUUID } = require("node:crypto");
const { startIsolatedMysql } = require("./helpers/isolated-mysql.cjs");
let database, pool, server, base;
const sessions = {
  admin: {
    businessId: "1",
    membershipId: "1",
    permissions: ["inventory.valuation.manage"],
    locationAccess: { hasGlobalAccess: true },
  },
  assigned: {
    businessId: "1",
    membershipId: "2",
    permissions: ["inventory.valuation.manage"],
    locationAccess: {
      hasGlobalAccess: false,
      defaultLocationId: "1",
      locations: [{ id: "1" }],
    },
  },
  readonly: {
    businessId: "1",
    membershipId: "1",
    permissions: [],
    locationAccess: { hasGlobalAccess: true },
  },
  other: {
    businessId: "2",
    membershipId: "3",
    permissions: ["inventory.valuation.manage"],
    locationAccess: { hasGlobalAccess: true },
  },
};
const cache = new Map();
function load(relative) {
  const filename = path.resolve(__dirname, "../src", relative);
  if (filename.endsWith(path.join("database", "pool.ts")))
    return { databasePool: pool };
  if (filename.endsWith(path.join("realtime", "realtime.events.ts")))
    return { emitInventoryChanged: () => {} };
  if (
    filename.endsWith(
      path.join("auth", "middlewares", "authenticate.middleware.ts"),
    )
  )
    return {
      authenticate: (req, _res, next) => {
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
  const compiled = ts.transpileModule(readFileSync(filename, "utf8"), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
  }).outputText;
  const module = { exports: {} };
  cache.set(filename, module);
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
      readFileSync(path.join(__dirname, "fixtures/printing-base.sql"), "utf8"),
    );
    await pool.query(
      readFileSync(
        path.join(__dirname, "fixtures/production-assets.sql"),
        "utf8",
      ),
    );
    await pool.query(
      "ALTER TABLE inventory_location_balances ADD COLUMN created_at DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3)",
    );
    const original = readFileSync(
      path.join(
        __dirname,
        "../src/database/migrations/047_create_location_inventory_valuation.sql",
      ),
      "utf8",
    );
    await pool.query(
      original.match(
        /CREATE TABLE inventory_valuation_events \([\s\S]+?\) ENGINE = InnoDB;/,
      )[0],
    );
    await pool.query(
      readFileSync(
        path.join(
          __dirname,
          "../src/database/migrations/088_inventory_cost_corrections.sql",
        ),
        "utf8",
      ),
    );
    const app = express();
    app.use(express.json());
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
  if (server) await new Promise((resolve) => server.close(resolve));
  if (database) await database.stop();
});
async function fixture({
  quantity = "5000",
  unitCost = "26600",
  value = "133000000",
  status = "VALUED",
  location = "1",
} = {}) {
  const [insert] = await pool.execute(
    "INSERT INTO inventory_items(business_id,name,item_type,base_unit,current_stock) VALUES(1,'Fictional item','RAW_MATERIAL','GRAM',?)",
    [quantity],
  );
  const id = String(insert.insertId);
  await pool.execute(
    "INSERT INTO inventory_location_balances(business_id,location_id,inventory_item_id,current_stock,average_unit_cost,inventory_value,valuation_status) VALUES(1,?,?,?,?,?,?)",
    [location, id, quantity, unitCost, value, status],
  );
  return id;
}
const body = (changes = {}) => ({
  idempotencyKey: randomUUID(),
  unitCost: "5.32",
  expectedQuantity: "5000",
  expectedUnitCost: "26600",
  expectedInventoryValue: "133000000",
  reason: "Package total was entered as cost per gram",
  ...changes,
});
async function call(id, data, user = "admin", location = "1", method = "PUT") {
  const response = await fetch(
    base +
      "/inventory-items/" +
      id +
      "/locations/" +
      location +
      (method === "GET" ? "/valuation-events" : "/cost-correction"),
    {
      method,
      headers: {
        "content-type": "application/json",
        ...(user ? { authorization: "Bearer " + user } : {}),
      },
      ...(method === "GET" ? {} : { body: JSON.stringify(data) }),
    },
  );
  return { status: response.status, body: await response.json() };
}
async function balance(id) {
  return (
    await pool.execute(
      "SELECT CAST(current_stock AS CHAR) quantity,CAST(average_unit_cost AS CHAR) cost,CAST(inventory_value AS CHAR) value FROM inventory_location_balances WHERE inventory_item_id=?",
      [id],
    )
  )[0][0];
}
test("corrects 5000 g to 5.32/g and 26600 total, with one immutable audit event and no quantity/global/history changes", async () => {
  const id = await fixture();
  const [movement] = await pool.execute(
    "INSERT INTO inventory_movements(business_id,location_id,movement_type) VALUES(1,1,'ADJUSTMENT')",
  );
  await pool.execute(
    "INSERT INTO inventory_movement_lines(business_id,movement_id,inventory_item_id,quantity,unit_cost,total_cost) VALUES(1,?,?,5000,26600,133000000)",
    [movement.insertId, id],
  );
  const old = (await pool.query("SELECT * FROM inventory_movement_lines"))[0];
  const r = await call(id, body());
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(
    { ...(await balance(id)) },
    { quantity: "5000.000", cost: "5.320000", value: "26600.000000" },
  );
  assert.equal(
    (
      await pool.execute(
        "SELECT CAST(current_stock AS CHAR) q FROM inventory_items WHERE id=?",
        [id],
      )
    )[0][0].q,
    "5000.000",
  );
  assert.deepEqual(
    (await pool.query("SELECT * FROM inventory_movement_lines"))[0],
    old,
  );
  assert.equal(
    r.body.data.valuationEvent.previousInventoryValue,
    "133000000.000000",
  );
  assert.equal(r.body.data.valuationEvent.newInventoryValue, "26600.000000");
  assert.equal(r.body.data.valuationEvent.eventType, "COST_CORRECTION");
});
test("serializes concurrent retries and recovers the same event after a lost response", async () => {
  const id = await fixture(),
    request = body();
  const responses = await Promise.all([call(id, request), call(id, request)]);
  assert.deepEqual(
    responses.map((r) => r.status),
    [200, 200],
  );
  assert.deepEqual(responses.map((r) => r.body.data.created).sort(), [
    false,
    true,
  ]);
  assert.equal(
    responses[0].body.data.valuationEvent.id,
    responses[1].body.data.valuationEvent.id,
  );
  assert.equal(
    (
      await pool.execute(
        "SELECT COUNT(*) n FROM inventory_valuation_events WHERE inventory_item_id=?",
        [id],
      )
    )[0][0].n,
    1,
  );
  assert.equal((await call(id, { ...request, unitCost: "6" })).status, 409);
});
test("competing distinct corrections do not overwrite one another after the balance changes", async () => {
  const id = await fixture();
  const results = await Promise.all([
    call(id, body()),
    call(id, body({ unitCost: "6" })),
  ]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
  assert.equal(
    (
      await pool.execute(
        "SELECT COUNT(*) n FROM inventory_valuation_events WHERE inventory_item_id=?",
        [id],
      )
    )[0][0].n,
    1,
  );
});
test("rejects stale quantity, average cost and inventory value without changing the balance", async () => {
  const id = await fixture();
  const before = await balance(id);
  for (const changes of [
    { expectedQuantity: "4999" },
    { expectedUnitCost: "20" },
    { expectedInventoryValue: "26600" },
  ]) {
    const r = await call(id, body(changes));
    assert.equal(r.status, 409);
    assert.equal(r.body.code, "INVENTORY_COST_BALANCE_CHANGED");
  }
  assert.deepEqual(await balance(id), before);
});
test("enforces user authentication, valuation permission, business and assigned location", async () => {
  const id = await fixture();
  assert.equal((await call(id, body(), null)).status, 401);
  assert.equal((await call(id, body(), "readonly")).status, 403);
  assert.equal((await call(id, body(), "other", "3")).status, 404);
  assert.equal((await call(id, body(), "assigned", "2")).status, 403);
  assert.equal((await call(id, body(), "assigned")).status, 200);
});
test("rejects zero/negative stock, unvalued balances, inactive items and no-op cost changes", async () => {
  for (const options of [
    { quantity: "0", unitCost: null, value: "0" },
    { quantity: "-1", unitCost: "1", value: "-1" },
    { status: "UNVALUED", unitCost: null, value: null },
  ]) {
    const id = await fixture(options);
    assert.equal((await call(id, body())).status, 409);
  }
  const id = await fixture();
  assert.equal((await call(id, body({ unitCost: "26600" }))).status, 409);
  await pool.execute("UPDATE inventory_items SET is_active=0 WHERE id=?", [id]);
  assert.equal((await call(id, body())).status, 409);
});
test("validates decimal precision, positive costs, UUID, reason, overflow and strict input fields", async () => {
  const id = await fixture();
  for (const changes of [
    { unitCost: "0" },
    { unitCost: "-1" },
    { unitCost: "5,32" },
    { unitCost: 5.32 },
    { unitCost: "5.1234567" },
    { expectedQuantity: "1.2345" },
    { reason: " " },
    { idempotencyKey: "bad" },
    { currentStock: "7" },
  ])
    assert.equal((await call(id, body(changes))).status, 400);
  assert.equal(
    (await call(id, body({ unitCost: "999999999999999999" }))).status,
    400,
  );
});
test("audit insertion failure rolls the balance update back atomically", async () => {
  const id = await fixture();
  const old = await balance(id);
  await pool.query(
    "CREATE TRIGGER fail_cost_event BEFORE INSERT ON inventory_valuation_events FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='test rollback'",
  );
  try {
    assert.equal((await call(id, body())).status, 500);
    assert.deepEqual(await balance(id), old);
  } finally {
    await pool.query("DROP TRIGGER fail_cost_event");
  }
});
test("lists scoped valuation history without leaking internal request hashes", async () => {
  const id = await fixture();
  await call(id, body());
  const r = await call(id, undefined, "admin", "1", "GET");
  assert.equal(r.status, 200);
  assert.equal(r.body.data.valuationEvents.length, 1);
  assert.equal(r.body.data.valuationEvents[0].inventoryItemId, id);
  assert.equal(r.body.data.valuationEvents[0].requestHash, undefined);
  assert.equal((await call(id, undefined, "readonly", "1", "GET")).status, 403);
  assert.equal((await call(id, undefined, "assigned", "2", "GET")).status, 403);
});
