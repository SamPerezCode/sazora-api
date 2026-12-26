// Disposable MySQL and fictional workbook fixtures. Never reads .env or production.
const assert = require("node:assert/strict");
const { test, before, after, beforeEach } = require("node:test");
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
    permissions: ["inventory.links.manage"],
    locationAccess: { hasGlobalAccess: true },
  },
  reader: {
    businessId: "1",
    membershipId: "1",
    permissions: [],
    locationAccess: { hasGlobalAccess: true },
  },
  assigned: {
    businessId: "1",
    membershipId: "2",
    permissions: ["inventory.links.manage"],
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
  if (
    filename.endsWith(
      path.join("cash-sessions", "repositories", "cash-session.repository.ts"),
    )
  )
    return {
      findCashSessionById: async (businessId, id) => {
        const [[r]] = await pool.query(
          "SELECT id,business_id,location_id FROM cash_sessions WHERE business_id=? AND id=?",
          [businessId, id],
        );
        return r
          ? {
              id: String(r.id),
              businessId: String(r.business_id),
              cashRegister: {
                locationId: String(r.location_id),
                location: { id: String(r.location_id) },
              },
            }
          : null;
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
      "CREATE TABLE users(id BIGINT PRIMARY KEY,full_name VARCHAR(100)); CREATE TABLE business_memberships(id BIGINT,business_id BIGINT,user_id BIGINT); INSERT INTO users VALUES(1,'Fictional operator'),(2,'Other operator'); INSERT INTO business_memberships VALUES(1,1,1),(2,2,2)",
    );
    await pool.query(
      "CREATE TABLE cash_sessions(id BIGINT PRIMARY KEY,business_id BIGINT,location_id BIGINT,opening_cash_amount DECIMAL(18,6)); CREATE TABLE cash_movements(id BIGINT PRIMARY KEY,business_id BIGINT,cash_session_id BIGINT,movement_type VARCHAR(30),amount DECIMAL(18,6)); CREATE TABLE sales(id BIGINT PRIMARY KEY,business_id BIGINT,cash_session_id BIGINT,total DECIMAL(18,6)); CREATE TABLE order_payment_batches(id BIGINT PRIMARY KEY,business_id BIGINT,order_id BIGINT,cash_session_id BIGINT,status VARCHAR(20));",
    );
    const columns =
      "id BIGINT PRIMARY KEY,business_id BIGINT,processed_by_membership_id BIGINT,payment_method_code VARCHAR(50),payment_method_name VARCHAR(120),payment_type VARCHAR(30),amount DECIMAL(18,6),reference VARCHAR(120)";
    await pool.query(
      "CREATE TABLE order_payments(" +
        columns +
        ",payment_batch_id BIGINT,sale_payment_id BIGINT,paid_at DATETIME(3));CREATE TABLE sale_payments(" +
        columns +
        ",sale_id BIGINT,paid_at DATETIME(3));CREATE TABLE sale_void_payments(" +
        columns +
        ",sale_id BIGINT,cash_session_id BIGINT,reason VARCHAR(500),created_at DATETIME(3));CREATE TABLE sale_refunds(id BIGINT PRIMARY KEY,business_id BIGINT,cash_session_id BIGINT,total_amount DECIMAL(18,6),reason VARCHAR(500),refunded_at DATETIME(3));CREATE TABLE sale_refund_payments(" +
        columns +
        ",refund_id BIGINT);CREATE TABLE order_payment_refunds(id BIGINT PRIMARY KEY,business_id BIGINT,payment_batch_id BIGINT,cash_session_id BIGINT,processed_by_membership_id BIGINT,reason VARCHAR(500),refunded_at DATETIME(3));CREATE TABLE order_payment_refund_lines(" +
        columns +
        ",refund_id BIGINT)",
    );
  },
  { timeout: 60000 },
);
after(async () => {
  if (database) await database.stop();
});
beforeEach(async () => {
  for (const t of [
    "cash_sessions",
    "cash_movements",
    "sales",
    "order_payment_batches",
    "order_payments",
    "sale_payments",
    "sale_void_payments",
    "sale_refunds",
    "sale_refund_payments",
    "order_payment_refunds",
    "order_payment_refund_lines",
  ])
    await pool.query("DELETE FROM " + t);
  await pool.query(
    "INSERT INTO cash_sessions VALUES(1,1,1,50000),(2,1,2,0),(3,2,3,0);INSERT INTO cash_movements VALUES(1,1,1,'CASH_SALE',11300); INSERT INTO sales VALUES(1,1,1,32700); INSERT INTO order_payment_batches VALUES(1,1,61,1,'CONSUMED'); INSERT INTO order_payments VALUES(1,1,1,'CASH','Efectivo','CASH',11300,NULL,1,1,'2026-12-25 10:00:00'),(2,1,1,'BANK','Transferencia','BANK_TRANSFER',21400,'REF-21',1,2,'2026-12-25 10:01:00'); INSERT INTO sale_payments VALUES(1,1,1,'CASH','Efectivo','CASH',11300,NULL,1,'2026-12-25 10:00:00'),(2,1,1,'BANK','Transferencia','BANK_TRANSFER',21400,'REF-21',1,'2026-12-25 10:01:00')",
  );
});
const read = (id = "1", business = "1") =>
  load(
    "modules/cash-sessions/repositories/cash-session-reconciliation.repository.ts",
  ).findCashSessionReconciliation(business, id);
test("shows cash and transfer payments once and preserves the expected physical cash", async () => {
  const before = (await pool.query("SELECT * FROM cash_movements"))[0];
  const r = await read();
  assert.equal(r.movements.calculatedExpectedCashAmount, "61300.000000");
  assert.equal(
    r.paymentMethods.find((p) => p.paymentMethodCode === "BANK").netAmount,
    "21400.000000",
  );
  assert.equal(
    r.paymentMethods.find((p) => p.paymentMethodCode === "CASH").netAmount,
    "11300.000000",
  );
  assert.equal(r.paymentActivity.length, 2);
  assert.equal(r.paymentActivity[0].reference, "REF-21");
  assert.equal(r.paymentActivity[0].recordedBy.fullName, "Fictional operator");
  assert.deepEqual(
    (await pool.query("SELECT * FROM cash_movements"))[0],
    before,
  );
});
test("includes unclosed advances in the receiving shift, then never counts their sale mirror twice or in another shift", async () => {
  await pool.query(
    "INSERT INTO order_payment_batches VALUES(2,1,62,2,'VERIFIED');INSERT INTO order_payments VALUES(3,1,1,'BANK','Transferencia','BANK_TRANSFER',5000,NULL,2,NULL,'2026-12-25 11:00:00')",
  );
  assert.equal((await read("2")).paymentMethods[0].netAmount, "5000.000000");
  await pool.query(
    "INSERT INTO sales VALUES(2,1,1,5000);INSERT INTO sale_payments VALUES(3,1,1,'BANK','Transferencia','BANK_TRANSFER',5000,NULL,2,'2026-12-25 11:00:00');UPDATE order_payments SET sale_payment_id=3 WHERE id=3;UPDATE order_payment_batches SET status='CONSUMED' WHERE id=2",
  );
  assert.equal((await read("2")).paymentMethods[0].netAmount, "5000.000000");
  assert.equal(
    (await read()).paymentMethods.find((p) => p.paymentMethodCode === "BANK")
      .netAmount,
    "21400.000000",
  );
});
test("shows legacy receipts, voids, sale refunds and bank advance refunds without adding them to physical cash", async () => {
  await pool.query(
    "INSERT INTO sale_payments VALUES(4,1,1,'CARD','Tarjeta','CARD',7000,NULL,1,'2026-12-25 12:00:00'); INSERT INTO sale_void_payments VALUES(1,1,1,'BANK','Transferencia','BANK_TRANSFER',1400,NULL,1,1,'Void','2026-12-25 12:01:00');INSERT INTO sale_refunds VALUES(1,1,1,4000,'Refund','2026-12-25 12:02:00');INSERT INTO sale_refund_payments VALUES(1,1,1,'BANK','Transferencia','BANK_TRANSFER',4000,'REFUND-1',1);INSERT INTO order_payment_refunds VALUES(1,1,1,NULL,1,'Advance refund','2026-12-25 12:03:00');INSERT INTO order_payment_refund_lines VALUES(1,1,1,'BANK','Transferencia','BANK_TRANSFER',1000,NULL,1)",
  );
  const r = await read();
  const b = r.paymentMethods.find((p) => p.paymentMethodCode === "BANK");
  assert.equal(b.receivedAmount, "21400.000000");
  assert.equal(b.voidedAmount, "1400.000000");
  assert.equal(b.refundedAmount, "5000.000000");
  assert.equal(b.netAmount, "15000.000000");
  assert.equal(
    r.paymentMethods.find((p) => p.paymentMethodCode === "CARD").netAmount,
    "7000.000000",
  );
  assert.equal(r.movements.calculatedExpectedCashAmount, "61300.000000");
  assert.equal(
    r.paymentActivity.find((p) => p.id === "ORDER_REFUND:1").sessionAttribution,
    "ORIGINAL_PAYMENT",
  );
});
test("reimbursements with an assigned shift are attributed to that shift and can produce negative noncash net", async () => {
  await pool.query(
    "INSERT INTO order_payment_refunds VALUES(1,1,1,2,1,'Refund in different shift','2026-12-25 12:03:00');INSERT INTO order_payment_refund_lines VALUES(1,1,1,'BANK','Transferencia','BANK_TRANSFER',1000,NULL,1)",
  );
  assert.equal(
    (await read()).paymentMethods.find((p) => p.paymentMethodCode === "BANK")
      .netAmount,
    "21400.000000",
  );
  const r = await read("2");
  assert.equal(r.paymentMethods[0].netAmount, "-1000.000000");
  assert.equal(r.paymentActivity[0].sessionAttribution, "RECORDED");
  assert.equal(r.movements.calculatedExpectedCashAmount, "0.000000");
});
test("keeps six-decimal accuracy and scopes all activity and actors to the business and shift", async () => {
  await pool.query(
    "INSERT INTO sale_payments VALUES(4,1,1,'CARD','Tarjeta','CARD',0.100001,NULL,1,'2026-12-25 12:00:00'),(5,1,1,'CARD','Tarjeta','CARD',0.200002,NULL,1,'2026-12-25 12:01:00');INSERT INTO sales VALUES(9,2,3,999999);INSERT INTO sale_payments VALUES(9,2,2,'OTHER','Other tenant','CARD',999999,NULL,9,'2026-12-25 12:00:00')",
  );
  const r = await read();
  assert.equal(
    r.paymentMethods.find((p) => p.paymentMethodCode === "CARD").netAmount,
    "0.300003",
  );
  assert.equal(
    r.paymentActivity.some((p) => p.paymentMethodName === "Other tenant"),
    false,
  );
  assert.equal(
    (await read("3", "2")).paymentMethods[0].netAmount,
    "999999.000000",
  );
});
test("authorization rejects a different business or location before reading reconciliation", async () => {
  const get = load(
    "modules/cash-sessions/services/cash-session-reconciliation.service.ts",
  ).getCashSessionReconciliation;
  await assert.rejects(
    get({ businessId: "2", locationAccess: { hasGlobalAccess: true } }, "1"),
    (e) => e.statusCode === 404,
  );
  await assert.rejects(
    get(
      {
        businessId: "1",
        locationAccess: { hasGlobalAccess: false, locations: [{ id: "2" }] },
      },
      "1",
    ),
    (e) => e.statusCode === 403,
  );
  const r = await get(
    {
      businessId: "1",
      locationAccess: { hasGlobalAccess: false, locations: [{ id: "1" }] },
    },
    "1",
  );
  assert.equal(r.paymentMethods.length, 2);
});
