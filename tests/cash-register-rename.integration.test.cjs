// Runs exclusively on a disposable MySQL server; never reads .env.
const assert = require("node:assert/strict");
const { before, after, test } = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ts = require("typescript");
const express = require("express");
const { startIsolatedMysql } = require("./helpers/isolated-mysql.cjs");
let database, pool, server, base;
const sessions = {
  admin: {
    businessId: "1",
    permissions: ["locations.manage"],
    locationAccess: { hasGlobalAccess: true },
  },
  assigned: {
    businessId: "1",
    permissions: ["locations.manage"],
    locationAccess: {
      hasGlobalAccess: false,
      defaultLocationId: "1",
      locations: [{ id: "1", isSalesLocation: true }],
    },
  },
  other: {
    businessId: "2",
    permissions: ["locations.manage"],
    locationAccess: { hasGlobalAccess: true },
  },
  cashier: {
    businessId: "1",
    permissions: ["cash.sessions.read"],
    locationAccess: { hasGlobalAccess: true },
  },
};
const cache = new Map();
function load(file) {
  const filename = path.resolve(__dirname, "../src", file);
  if (filename.endsWith(path.join("database", "pool.ts")))
    return { databasePool: pool };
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
  const output = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
  }).outputText;
  const module = { exports: {} };
  cache.set(filename, module);
  vm.runInThisContext("(function(require,module,exports){" + output + "\n})", {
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
    await pool.query(`CREATE TABLE cash_registers (
 id BIGINT UNSIGNED PRIMARY KEY,business_id BIGINT UNSIGNED,location_id BIGINT UNSIGNED,code VARCHAR(30),name VARCHAR(120),is_active BOOLEAN DEFAULT TRUE,
 created_at DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3),updated_at DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3));
 INSERT INTO cash_registers(id,business_id,location_id,code,name) VALUES (1,1,1,'MAIN','Caja original'),(2,1,2,'SECOND','Caja otra sede'),(3,2,3,'OTHER','Caja otro negocio');
 CREATE TABLE cash_sessions(id BIGINT PRIMARY KEY,cash_register_id BIGINT,status VARCHAR(20),opening_cash_amount DECIMAL(14,2));
 INSERT INTO cash_sessions VALUES(1,1,'OPEN',12345.67);`);
    const app = express();
    app.use(express.json());
    app.use(
      "/cash-registers",
      load("modules/cash-registers/cash-register.routes.ts").cashRegisterRouter,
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
async function patch(id, body, user = "admin") {
  const response = await fetch(base + "/cash-registers/" + id, {
    method: "PATCH",
    headers: {
      "content-type": "application/json",
      ...(user ? { authorization: "Bearer " + user } : {}),
    },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}
test("renames an existing register without changing an open shift, code, location or identity", async () => {
  const before = (await pool.query("SELECT * FROM cash_sessions"))[0];
  const response = await patch("1", { name: "  Caja Castellana  " });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  const row = response.body.data.cashRegister;
  assert.equal(row.id, "1");
  assert.equal(row.name, "Caja Castellana");
  assert.equal(row.code, "MAIN");
  assert.equal(row.locationId, "1");
  assert.deepEqual(
    (await pool.query("SELECT * FROM cash_sessions"))[0],
    before,
  );
  assert.equal((await patch("1", { name: "Caja Castellana" })).status, 200);
});
test("rejects a missing session and missing manage permission", async () => {
  assert.equal((await patch("1", { name: "Denied" }, null)).status, 401);
  assert.equal((await patch("1", { name: "Denied" }, "cashier")).status, 403);
});
test("enforces the authenticated business and does not modify another business register", async () => {
  const result = await patch("1", { name: "Denied" }, "other");
  assert.equal(result.status, 404);
  assert.equal(result.body.code, "CASH_REGISTER_NOT_FOUND");
  assert.equal(
    (await pool.query("SELECT name FROM cash_registers WHERE id=1"))[0][0].name,
    "Caja Castellana",
  );
});
test("enforces the assigned location even with the manage permission", async () => {
  assert.equal((await patch("2", { name: "Denied" }, "assigned")).status, 403);
  assert.equal(
    (await patch("1", { name: "Caja principal" }, "assigned")).status,
    200,
  );
});
test("rejects empty, oversized and unexpected fields instead of changing code or location", async () => {
  for (const body of [
    { name: "  " },
    { name: "x".repeat(121) },
    { name: "Valid", code: "REPLACE" },
    { name: "Valid", locationId: "2" },
    {},
  ])
    assert.equal((await patch("1", body)).status, 400);
});
test("returns 404 for a missing register and validates route identifiers", async () => {
  assert.equal((await patch("999", { name: "Missing" })).status, 404);
  assert.equal((await patch("invalid", { name: "Invalid" })).status, 400);
});
