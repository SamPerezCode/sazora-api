// Fictional catalog in a disposable database; never reads production or .env.
const assert = require("node:assert/strict"),
  fs = require("node:fs"),
  path = require("node:path"),
  vm = require("node:vm"),
  ts = require("typescript");
const { test, before, after } = require("node:test");
const { startIsolatedMysql } = require("./helpers/isolated-mysql.cjs");
let db, pool;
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
let repo, update, createSchema, updateSchema, hidden, visible, combo;
const base = {
  categoryId: "1",
  preparationAreaId: "1",
  name: "Fictional bread",
  currentPrice: "3000",
  fulfillmentMode: "READY_TO_SERVE",
};
before(
  async () => {
    db = await startIsolatedMysql();
    pool = db.pool;
    await pool.query(
      fs.readFileSync("tests/fixtures/printing-base.sql", "utf8"),
    );
    await pool.query(
      fs.readFileSync("tests/fixtures/production-assets.sql", "utf8"),
    );
    await pool.query(`ALTER TABLE businesses ADD slug VARCHAR(100),ADD timezone VARCHAR(60) DEFAULT 'America/Bogota',ADD currency_code VARCHAR(3) DEFAULT 'COP',ADD is_active BOOLEAN DEFAULT TRUE;
UPDATE businesses SET slug='test-menu' WHERE id=1;
UPDATE business_locations SET location_type='POINT_OF_SALE',is_sales_location=TRUE WHERE id=1;
ALTER TABLE business_settings ADD tagline VARCHAR(100),ADD phone VARCHAR(50),ADD address VARCHAR(200),ADD opening_hours_text TEXT,ADD instagram VARCHAR(100),ADD primary_color VARCHAR(20),ADD accent_color VARCHAR(20),ADD public_menu_description TEXT,ADD public_ordering_enabled BOOLEAN DEFAULT TRUE,ADD public_menu_enabled BOOLEAN DEFAULT TRUE;
CREATE TABLE categories(id BIGINT UNSIGNED PRIMARY KEY,business_id BIGINT UNSIGNED,name VARCHAR(150),description TEXT,image_url VARCHAR(200),display_order INT DEFAULT 0,is_active BOOLEAN DEFAULT TRUE,is_publicly_visible BOOLEAN DEFAULT TRUE,created_at DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3),updated_at DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3));
INSERT INTO categories(id,business_id,name) VALUES(1,1,'Bakery');
CREATE TABLE products(id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,business_id BIGINT UNSIGNED NOT NULL,category_id BIGINT UNSIGNED,preparation_area_id BIGINT UNSIGNED,tax_class_id BIGINT UNSIGNED,price_includes_tax BOOLEAN DEFAULT TRUE,fulfillment_mode VARCHAR(40),sku VARCHAR(50),name VARCHAR(150),description TEXT,image_url VARCHAR(200),current_price DECIMAL(18,2),is_active BOOLEAN DEFAULT TRUE,is_publicly_visible BOOLEAN DEFAULT TRUE,is_publicly_orderable BOOLEAN DEFAULT TRUE,created_at DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3),updated_at DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3),UNIQUE(business_id,id));
CREATE TABLE product_inventory_links(id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,business_id BIGINT UNSIGNED,product_id BIGINT UNSIGNED,inventory_item_id BIGINT UNSIGNED,quantity_per_product DECIMAL(18,3),is_active BOOLEAN DEFAULT TRUE,auto_deduct BOOLEAN DEFAULT TRUE);
CREATE TABLE product_combo_components(id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,business_id BIGINT UNSIGNED,combo_product_id BIGINT UNSIGNED,component_product_id BIGINT UNSIGNED,quantity DECIMAL(18,3));
INSERT INTO inventory_items(id,business_id,name,item_type,base_unit,is_active) VALUES(1,1,'Fictional stock','FINISHED_GOOD','UNIT',TRUE);`);
    repo = load("modules/products/repositories/product.repository.ts");
    update = load(
      "modules/products/services/update-product.service.ts",
    ).updateProduct;
    createSchema = load(
      "modules/products/schemas/create-product.schema.ts",
    ).createProductSchema;
    updateSchema = load(
      "modules/products/schemas/update-product.schema.ts",
    ).updateProductSchema;
  },
  { timeout: 60000 },
);
after(async () => {
  if (db) await db.stop();
});
async function publicIds() {
  const m = await load(
    "modules/public-menu/repositories/public-menu.repository.ts",
  ).findPublicMenuByBusinessSlug("test-menu");
  return m.categories.flatMap((c) => c.products.map((p) => p.id));
}
test("create defaults visible; explicit false and multipart false remain hidden and appear correctly in internal reads", async () => {
  visible = await repo.createProduct(
    "1",
    createSchema.parse({ ...base, name: "Visible bread" }),
  );
  hidden = await repo.createProduct(
    "1",
    createSchema.parse({
      ...base,
      name: "Internal bread",
      isPubliclyVisible: "false",
    }),
  );
  assert.equal(visible.isPubliclyVisible, true);
  assert.equal(hidden.isPubliclyVisible, false);
  assert.equal(hidden.isActive, true);
  assert.equal(
    (await repo.findProductDetailById("1", hidden.id)).isPubliclyVisible,
    false,
  );
  assert((await publicIds()).includes(visible.id));
  assert(!(await publicIds()).includes(hidden.id));
  const internal = await repo.findProductsByBusinessId("1");
  assert.equal(internal.find((p) => p.id === hidden.id).isAvailable, true);
});
test("visibility-only updates hide and reveal without altering active status or orderability; unrelated updates preserve hidden state", async () => {
  let p = await update(
    "1",
    visible.id,
    updateSchema.parse({ isPubliclyVisible: false }),
  );
  assert.equal(p.isPubliclyVisible, false);
  assert.equal(p.isActive, true);
  p = await update(
    "1",
    visible.id,
    updateSchema.parse({ description: "Changed description" }),
  );
  assert.equal(p.isPubliclyVisible, false);
  assert(!(await publicIds()).includes(visible.id));
  p = await update(
    "1",
    visible.id,
    updateSchema.parse({ isPubliclyVisible: "true" }),
  );
  assert.equal(p.isPubliclyVisible, true);
  assert((await publicIds()).includes(visible.id));
  const [[r]] = await pool.query(
    "SELECT is_publicly_orderable flag FROM products WHERE id=?",
    [visible.id],
  );
  assert.equal(r.flag, 1);
});
test("hidden combos retain components and stock links; updates can show or hide independently", async () => {
  for (const id of [visible.id, hidden.id])
    await pool.query(
      "INSERT INTO product_inventory_links(business_id,product_id,inventory_item_id,quantity_per_product) VALUES(1,?,1,1)",
      [id],
    );
  const input = load(
    "modules/products/schemas/create-combo-product.schema.ts",
  ).createComboProductSchema.parse({
    ...base,
    name: "Fictional combo",
    isPubliclyVisible: false,
    components: [
      { productId: visible.id, quantity: 1 },
      { productId: hidden.id, quantity: 1 },
    ],
  });
  const result = await load(
    "modules/products/repositories/combo-product.repository.ts",
  ).createComboProductRecord("1", input, null);
  assert.equal(result.kind, "CREATED");
  combo = result.comboProductId;
  assert.equal(
    (await repo.findProductById("1", combo)).isPubliclyVisible,
    false,
  );
  const [[before]] = await pool.query(
    "SELECT COUNT(*) n FROM product_inventory_links WHERE product_id=?",
    [combo],
  );
  const upd = load(
    "modules/products/repositories/update-combo-product.repository.ts",
  ).updateComboProductRecord;
  const schema = load(
    "modules/products/schemas/update-combo-product.schema.ts",
  ).updateComboProductSchema;
  assert.equal(
    (await upd("1", combo, schema.parse({ isPubliclyVisible: true }), null))
      .kind,
    "UPDATED",
  );
  assert((await publicIds()).includes(combo));
  await upd("1", combo, schema.parse({ isPubliclyVisible: false }), null);
  await upd("1", combo, schema.parse({ name: "Renamed hidden combo" }), null);
  assert.equal(
    (await repo.findProductById("1", combo)).isPubliclyVisible,
    false,
  );
  assert(!(await publicIds()).includes(combo));
  const [[after]] = await pool.query(
    "SELECT COUNT(*) n FROM product_inventory_links WHERE product_id=?",
    [combo],
  );
  assert.equal(after.n, before.n);
  const [[components]] = await pool.query(
    "SELECT COUNT(*) n FROM product_combo_components WHERE combo_product_id=?",
    [combo],
  );
  assert.equal(Number(components.n), 2);
});
test("visible products still respect hidden categories; another business cannot update this flag", async () => {
  await pool.query(
    "UPDATE categories SET is_publicly_visible=FALSE WHERE id=1",
  );
  assert.deepEqual(await publicIds(), []);
  await pool.query("UPDATE categories SET is_publicly_visible=TRUE WHERE id=1");
  await assert.rejects(
    update("2", visible.id, updateSchema.parse({ isPubliclyVisible: false })),
    (e) => e.code === "PRODUCT_NOT_FOUND",
  );
  assert.equal(
    (await repo.findProductById("1", visible.id)).isPubliclyVisible,
    true,
  );
});
test("visibility accepts real booleans or multipart strings, rejects malformed values, and never defaults on a partial update", () => {
  assert.equal(
    updateSchema.parse({ name: "Rename" }).isPubliclyVisible,
    undefined,
  );
  for (const value of [null, 0, 1, "yes", "0"])
    assert.equal(
      updateSchema.safeParse({ isPubliclyVisible: value }).success,
      false,
    );
  assert.equal(createSchema.parse(base).isPubliclyVisible, true);
});
