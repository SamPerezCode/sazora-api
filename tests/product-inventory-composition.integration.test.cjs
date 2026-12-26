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
    // The real products table has no is_combo column. Combos are derived from components.
    await pool.query(
      "CREATE TABLE products(id BIGINT UNSIGNED PRIMARY KEY,business_id BIGINT UNSIGNED NOT NULL,name VARCHAR(150),is_active BOOLEAN DEFAULT TRUE,UNIQUE(business_id,id))",
    );
    await pool.query(
      fs.readFileSync(
        "src/database/migrations/035_create_product_inventory_links.sql",
        "utf8",
      ),
    );
    await pool.query(
      fs.readFileSync(
        "src/database/migrations/037_create_product_combo_components.sql",
        "utf8",
      ),
    );
    await pool.query(
      "INSERT INTO products VALUES(1,1,'Fictional cookie pack',1),(2,1,'Fictional combo',1),(3,1,'Component',1),(4,1,'Inactive',0),(5,2,'Other business',1); INSERT INTO product_combo_components(business_id,combo_product_id,component_product_id,quantity) VALUES(1,2,3,1); INSERT INTO inventory_items(id,business_id,sku,name,item_type,base_unit,current_stock,is_active) VALUES(1,1,'TEST-COOKIE','Fictional cookie production','FINISHED_GOOD','UNIT',100,1),(2,1,'TEST-INACTIVE','Inactive','RAW_MATERIAL','GRAM',0,0),(3,2,'TEST-OTHER','Other business','RAW_MATERIAL','GRAM',0,1),(4,1,'TEST-SECOND','Second','RAW_MATERIAL','GRAM',10,1)",
    );
    const app = express();
    app.use(express.json());
    app.use(
      "/links",
      load("modules/product-inventory-links/product-inventory-link.routes.ts")
        .productInventoryLinkRouter,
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
const row = (id = "1", quantity = "2", autoDeduct = true) => ({
  inventoryItemId: id,
  quantityPerProduct: quantity,
  autoDeduct,
});
async function save(product = "1", items = [row()], user = "admin") {
  const r = await fetch(base + "/links/product/" + product + "/composition", {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      ...(user ? { authorization: "Bearer " + user } : {}),
    },
    body: JSON.stringify({ items }),
  });
  return { status: r.status, body: await r.json() };
}
test("saves a normal product without is_combo and returns the two-unit automatic consumption contract", async () => {
  const [columns] = await pool.query(
    "SHOW COLUMNS FROM products LIKE 'is_combo'",
  );
  assert.equal(columns.length, 0);
  const r = await save();
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.data.productId, "1");
  assert.equal(r.body.data.links.length, 1);
  const l = r.body.data.links[0];
  assert.equal(l.inventoryItemName, "Fictional cookie production");
  assert.equal(l.baseUnit, "UNIT");
  assert.equal(l.quantityPerProduct, "2.000");
  assert.equal(l.autoDeduct, true);
  assert.equal(l.isActive, true);
  const [[stock]] = await pool.query(
    "SELECT current_stock q FROM inventory_items WHERE id=1",
  );
  assert.equal(stock.q, "100.000");
  const [[m]] = await pool.query("SELECT COUNT(*) n FROM inventory_movements");
  assert.equal(Number(m.n), 0);
});
test("repeated saves update the same link and changing quantity does not create inventory", async () => {
  const a = await save(),
    b = await save();
  assert.equal(a.body.data.links[0].id, b.body.data.links[0].id);
  const updated = await save("1", [row("1", "3", false)]);
  assert.equal(updated.status, 200);
  assert.equal(updated.body.data.links[0].quantityPerProduct, "3.000");
  assert.equal(updated.body.data.links[0].autoDeduct, false);
  const [[c]] = await pool.query(
    "SELECT COUNT(*) n FROM product_inventory_links",
  );
  assert.equal(Number(c.n), 1);
});
test("detects combos from the component table and blocks direct consumption configuration", async () => {
  const r = await save("2");
  assert.equal(r.status, 409);
  assert.equal(r.body.code, "COMBO_INVENTORY_SETUP_NOT_ALLOWED");
  const [[n]] = await pool.query(
    "SELECT COUNT(*) n FROM product_inventory_links WHERE product_id=2",
  );
  assert.equal(Number(n.n), 0);
});
test("enforces permission, business and active product/item boundaries", async () => {
  assert.equal((await save("1", [row()], "")).status, 401);
  assert.equal((await save("1", [row()], "reader")).status, 403);
  assert.equal((await save("5")).status, 404);
  assert.equal((await save("4")).status, 409);
  assert.equal((await save("1", [row("2")])).status, 409);
  assert.equal((await save("1", [row("3")])).status, 409);
  assert.equal((await save("1", [row(), row()])).status, 400);
});
test("rolls back replacement on a later write failure and can explicitly clear consumption", async () => {
  await save();
  const [before] = await pool.query(
    "SELECT * FROM product_inventory_links ORDER BY id",
  );
  await pool.query(
    "CREATE TRIGGER fail_composition BEFORE INSERT ON product_inventory_links FOR EACH ROW BEGIN IF NEW.inventory_item_id=4 THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Fictional failure'; END IF; END",
  );
  assert.equal((await save("1", [row(), row("4")])).status, 500);
  await pool.query("DROP TRIGGER fail_composition");
  const [after] = await pool.query(
    "SELECT * FROM product_inventory_links ORDER BY id",
  );
  assert.deepEqual(after, before);
  const cleared = await save("1", []);
  assert.equal(cleared.status, 200);
  assert.deepEqual(cleared.body.data.links, []);
  assert.equal((await save()).status, 200);
});
