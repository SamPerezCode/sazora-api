// Private disposable MySQL only. Never reads .env or production data.
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ts = require("typescript");
const express = require("express");
const { Workbook } = require("exceljs");
const { test, before, after } = require("node:test");
const { startIsolatedMysql } = require("./helpers/isolated-mysql.cjs");
let database, pool, server, base, report, exportReport, schema;
const auth = {
  businessId: "1",
  membershipId: "1",
  permissions: [
    "sales.reports.read",
    "inventory.reports.read",
    "inventory.movements.create",
    "inventory.movements.read",
  ],
  locationAccess: {
    hasGlobalAccess: true,
    defaultLocationId: "1",
    locations: [],
  },
};
const users = {
  admin: auth,
  limited: { ...auth, permissions: [] },
  other: { ...auth, businessId: "2" },
  restricted: {
    ...auth,
    locationAccess: {
      hasGlobalAccess: false,
      defaultLocationId: "1",
      locations: [{ id: "1" }],
    },
  },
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

const query = (extra = {}) =>
  schema.parse({ from: "2026-12-01", to: "2026-12-12", ...extra });
before(
  async () => {
    database = await startIsolatedMysql();
    pool = database.pool;
    await pool.query(
      readFileSync(path.join(__dirname, "fixtures/product-sales.sql"), "utf8"),
    );
    await pool.query(
      readFileSync(path.join(__dirname, "fixtures/waste-report.sql"), "utf8"),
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
    await pool.query(`INSERT INTO inventory_items(id,business_id,name,item_type,base_unit,current_stock) VALUES(101,1,'Pan de queso','FINISHED_GOOD','UNIT',20),(102,1,'Harina','RAW_MATERIAL','KILOGRAM',2);
      INSERT INTO inventory_location_balances(business_id,location_id,inventory_item_id,current_stock,average_unit_cost,inventory_value,valuation_status) VALUES(1,1,101,20,1000,20000,'VALUED');`);
    report = load(
      "modules/sales-reports/services/sales-report.service.ts",
    ).getSalesReport;
    exportReport = load(
      "modules/sales-reports/services/sales-export.service.ts",
    ).exportSalesReport;
    schema = load(
      "modules/sales-reports/schemas/sales-report.schema.ts",
    ).salesReportQuerySchema;
    const app = express();
    app.use(express.json());
    app.use(
      "/api/sales-reports",
      load("modules/sales-reports/sales-report.routes.ts").salesReportRouter,
    );
    app.use(
      "/api/inventory-reports",
      load("modules/inventory-reports/inventory-report.routes.ts")
        .inventoryReportRouter,
    );
    app.use(
      "/api/inventory-movements",
      load("modules/inventory-movements/inventory-movement.routes.ts")
        .inventoryMovementRouter,
    );
    app.use((err, _req, res, _next) =>
      res
        .status(err.statusCode ?? (err.name === "ZodError" ? 400 : 500))
        .json({ code: err.code, message: err.message }),
    );
    server = app.listen(0, "127.0.0.1");
    await new Promise((r) => server.once("listening", r));
    base = "http://127.0.0.1:" + server.address().port;
  },
  { timeout: 120000 },
);
after(async () => {
  if (server) await new Promise((r) => server.close(r));
  if (database) await database.stop();
});

test("category filters only matching lines, allocates header discount and refunds, snapshots and sale date", async () => {
  const r = await report("1", query({ categoryId: "1" }));
  assert.equal(r.financialSource, "SALES");
  assert.equal(r.analysis.summary.quantitySold, 5);
  assert.equal(r.analysis.summary.quantityRefunded, 1);
  assert.equal(r.analysis.summary.netQuantity, 4);
  assert.equal(Number(r.summary.salesTotal), 91.2);
  assert.equal(Number(r.profitability.effectiveNetSales), 57);
  assert.equal(Number(r.profitability.costOfGoodsSold), 25);
  assert.equal(Number(r.profitability.grossProfit), 32);
  assert.equal(r.analysis.summary.unknownCostLineCount, 0);
  assert.equal(r.analysis.products.rows[0].productId, "13");
  assert.equal(r.history.sales.length, 2);
  assert.equal(r.analysis.detail.rows.length, 2);
  assert.equal(r.analysis.products.rows[0].categoryName, "Panadería histórica");
  assert.equal(r.byLocation.length, 2);
});
test("individual product works without category; intersections do not include other lines", async () => {
  const r = await report("1", query({ productId: "11" }));
  assert.equal(r.summary.orderCount, 1);
  assert.equal(Number(r.summary.salesTotal), 58.8);
  assert.equal(Number(r.profitability.grossProfit), 17);
  assert.equal(r.history.sales[0].unitsSold, 2);
  const empty = await report("1", query({ productId: "11", categoryId: "2" }));
  assert.equal(empty.summary.orderCount, 0);
  assert.equal(empty.analysis.products.rows.length, 0);
  assert.equal(empty.analysis.detail.pagination.totalPages, 0);
});
test("unknown cost stays null, tips and voided/other-tenant sales excluded; same totals in service/channel/location", async () => {
  const r = await report("1", query());
  assert.equal(Number(r.summary.salesTotal), 130.4);
  assert.equal(r.summary.orderCount, 2);
  assert.equal(r.profitability.grossProfit, null);
  assert.equal(r.profitability.costOfGoodsSold, null);
  for (const rows of [r.byLocation, r.byServiceType, r.bySourceChannel])
    assert.equal(
      rows.reduce((n, row) => n + Number(row.salesTotal), 0),
      130.4,
    );
  assert.equal(r.analysis.filterOptions.categories.length, 2);
  assert.equal(
    r.analysis.products.rows.find((p) => p.productId === "12").grossProfit,
    null,
  );
});
test("product sorting and independent pagination do not change summaries; export includes all rows", async () => {
  const q = query({
    categoryId: "1",
    productPageSize: 1,
    pageSize: 1,
    productSort: "AMOUNT",
  });
  const r = await report("1", q);
  assert.equal(r.analysis.products.rows[0].productId, "11");
  assert.equal(r.analysis.products.pagination.total, 2);
  assert.equal(r.analysis.detail.pagination.total, 2);
  const xlsx = await exportReport("1", q);
  const workbook = new Workbook();
  await workbook.xlsx.load(xlsx);
  assert.deepEqual(
    workbook.worksheets.map((s) => s.name),
    ["Resumen", "Por producto", "Detalle"],
  );
  assert.equal(workbook.getWorksheet("Por producto").rowCount, 5);
  assert.equal(workbook.getWorksheet("Detalle").rowCount, 5);
  const sheet = workbook.getWorksheet("Por producto");
  assert.equal(sheet.getRow(2).getCell(1).value, "11");
  assert.equal(typeof sheet.getRow(2).getCell(9).value, "number");
  const amountRow = workbook
    .getWorksheet("Resumen")
    .getRows(1, 40)
    .find((row) => row.getCell(1).value === "Importe vendido con impuestos");
  assert.equal(amountRow.getCell(2).value, Number(r.summary.salesTotal));
});

test("Excel styles every table cell, adds exact totals and never sums repeated sale counts or margins", async () => {
  const workbook = new Workbook();
  await workbook.xlsx.load(await exportReport("1", query()));
  const products = workbook.getWorksheet("Por producto");
  const totalRow = products.rowCount - 1;
  assert.equal(products.getCell(totalRow, 1).value, "TOTAL GENERAL");
  assert.equal(
    products.getCell(totalRow, 5).value.formula,
    `SUM(E2:E${totalRow - 1})`,
  );
  assert.equal(products.getCell(totalRow, 5).value.result, 6);
  assert.equal(products.getCell(totalRow, 8).value.result, 2);
  assert.match(products.getCell(totalRow, 8).value.formula, /^'Resumen'!B\d+$/);
  assert.equal(products.getCell(totalRow, 17).value, null);
  assert.equal(products.getCell(totalRow, 19).value, null);
  assert.equal(products.getCell(2, 5).numFmt, "#,##0");
  assert.equal(products.getCell(2, 9).numFmt, "#,##0.00;[Red](#,##0.00)");
  for (const sheet of workbook.worksheets) {
    assert.equal(sheet.getCell(2, 1).border.bottom.style, "thin");
    assert.equal(
      sheet.getCell(2, sheet.columnCount).border.right.style,
      "thin",
    );
    assert.notEqual(
      sheet.getCell(2, 1).fill.fgColor.argb,
      sheet.getCell(3, 1).fill.fgColor.argb,
    );
  }
  assert.equal(products.getCell(totalRow, 9).border.top.style, "medium");
  assert.equal(products.getCell(totalRow, 9).border.bottom.style, "double");
  assert.equal(products.autoFilter, `A1:T${totalRow - 1}`);
  assert.equal(products.views[0].xSplit, 2);
  const filtered = new Workbook();
  await filtered.xlsx.load(await exportReport("1", query({ categoryId: "1" })));
  const filteredProducts = filtered.getWorksheet("Por producto");
  assert.equal(filteredProducts.getCell(4, 19).value.result, 56.14);
  assert.match(
    filteredProducts.getCell(4, 19).value.formula,
    /^'Resumen'!B\d+$/,
  );
  assert.equal(filteredProducts.getCell(4, 9).value.result, 91.2);
});

test("empty Excel reports retain zero totals and undefined margin without inverted SUM ranges", async () => {
  const workbook = new Workbook();
  await workbook.xlsx.load(
    await exportReport("1", query({ productId: "99999" })),
  );
  const sheet = workbook.getWorksheet("Por producto");
  assert.equal(sheet.rowCount, 3);
  assert.equal(sheet.getCell("A2").value, "TOTAL GENERAL");
  assert.equal(sheet.getCell("E2").value, 0);
  assert.equal(sheet.getCell("I2").value, 0);
  assert.equal(sheet.getCell("S2").value, null);
  assert.match(sheet.getCell("H2").formula, /^'Resumen'!B\d+$/);
});
test("location, channel, employee filters and authorization apply equally to report/export", async () => {
  const r = await report(
    "1",
    query({ locationId: "1", sourceChannel: "PUBLIC_MENU" }),
  );
  assert.equal(r.summary.orderCount, 0);
  const employee = await report("1", query({ openedByMembershipId: "999" }));
  assert.equal(employee.summary.orderCount, 0);
  const qs = new URLSearchParams({
    from: "2026-12-01",
    to: "2026-12-12",
    locationId: "2",
    categoryId: "1",
  });
  for (const suffix of ["/history", "/history/export"]) {
    const denied = await fetch(
      base +
        suffix.replace("/history", "/api/sales-reports/history") +
        "?" +
        qs,
      { headers: { authorization: "restricted" } },
    );
    assert.equal(denied.status, 403);
  }
  const limited = await fetch(base + "/api/sales-reports/history?" + qs, {
    headers: { authorization: "limited" },
  });
  assert.equal(limited.status, 403);
  const scoped = await fetch(
    base + "/api/sales-reports/history?from=2026-12-01&to=2026-12-12",
    { headers: { authorization: "restricted" } },
  );
  const scopedBody = await scoped.json();
  assert.equal(scoped.status, 200, JSON.stringify(scopedBody));
  assert.equal(scopedBody.data.summary.orderCount, 1);
  const other = await report("2", query());
  assert.equal(Number(other.summary.salesTotal), 8000);
});
test("query rejects invalid IDs, unknown sort, invalid dates and excessive pagination", () => {
  for (const q of [
    { productId: "0" },
    { categoryId: "abc" },
    { productSort: "NAME" },
    { productPageSize: 101 },
    { from: "2026-02-30" },
    { from: "2025-01-01" },
  ])
    assert.throws(() => query(q));
});

test("sale-day boundaries use business timezone, includes last millisecond and excludes next midnight", async () => {
  try {
    await pool.query(`INSERT INTO orders SELECT 900,1,1,1,NULL,0,NOW(),NOW(),NOW(),NOW();
    INSERT INTO orders SELECT 901,1,1,1,NULL,0,NOW(),NOW(),NOW(),NOW();
    INSERT INTO orders SELECT 902,1,1,1,NULL,0,NOW(),NOW(),NOW(),NOW();
    INSERT INTO sales VALUES
      (900,1,900,1,'2026-12-12 05:00:00','COMPLETED','TABLE','IN_PERSON',1,0,0,0,'COP',1),
      (901,1,901,1,'2026-12-13 04:59:59.999','COMPLETED','TABLE','IN_PERSON',1,0,0,0,'COP',1),
      (902,1,902,1,'2026-12-13 05:00:00','COMPLETED','TABLE','IN_PERSON',1,0,0,0,'COP',1);
    INSERT INTO sale_items VALUES(900,1,900,99,9,'Límite','Prueba',1,1,0,0),(901,1,901,99,9,'Límite','Prueba',1,1,0,0),(902,1,902,99,9,'Límite','Prueba',1,1,0,0);`);
    const r = await report(
      "1",
      query({ from: "2026-12-12", to: "2026-12-12", categoryId: "9" }),
    );
    assert.equal(r.summary.orderCount, 2);
    assert.equal(Number(r.summary.salesTotal), 2);
    assert.ok(
      r.analysis.detail.rows[0].soldAt.startsWith("2026-12-13T04:59:59.999"),
    );
  } finally {
    await pool.query(
      "DELETE FROM sale_items WHERE id>=900;DELETE FROM sales WHERE id>=900;DELETE FROM orders WHERE id>=900",
    );
  }
});
test("cumulative allocation conserves six decimals across independently filtered products", async () => {
  try {
    await pool.query(`INSERT INTO orders SELECT 900,1,1,1,NULL,0,NOW(),NOW(),NOW(),NOW();
    INSERT INTO sales VALUES(900,1,900,1,'2026-12-03 15:00:00','COMPLETED','TABLE','IN_PERSON',3,0.000001,0,0,'COP',2.999999);
    INSERT INTO sale_items VALUES(900,1,900,91,9,'A','Prueba',1,1,0,0),(901,1,900,92,9,'B','Prueba',1,1,0,0),(902,1,900,93,9,'C','Prueba',1,1,0,0);`);
    const amounts = [];
    for (const productId of ["91", "92", "93"]) {
      const r = await report("1", query({ productId }));
      amounts.push(BigInt(r.summary.salesTotal.replace(".", "")));
    }
    assert.equal(
      amounts.reduce((a, b) => a + b, 0n),
      2999999n,
    );
    const r = await report("1", query({ categoryId: "9" }));
    assert.equal(r.summary.salesTotal, "2.999999");
  } finally {
    await pool.query(
      "DELETE FROM sale_items WHERE id>=900;DELETE FROM sales WHERE id>=900;DELETE FROM orders WHERE id>=900",
    );
  }
});
test("refund without stock restoration retains cost, unknown restoration cost blocks profit", async () => {
  try {
    await pool.query(
      "UPDATE sale_refund_items SET restore_inventory=FALSE,inventory_movement_id=NULL WHERE id=1",
    );
    let r = await report("1", query({ productId: "11" }));
    assert.equal(Number(r.profitability.costOfGoodsSold), 20);
    assert.equal(Number(r.profitability.grossProfit), 7);
    await pool.query(
      "UPDATE sale_refund_items SET restore_inventory=TRUE,inventory_movement_id=1,cost_amount=NULL WHERE id=1",
    );
    r = await report("1", query({ productId: "11" }));
    assert.equal(r.profitability.costOfGoodsSold, null);
    assert.equal(r.profitability.grossProfit, null);
  } finally {
    await pool.query(
      "UPDATE sale_refund_items SET restore_inventory=TRUE,inventory_movement_id=1,cost_amount=10 WHERE id=1",
    );
  }
});
test("successful HTTP export has XLSX MIME type and attachment; invalid scope cannot export", async () => {
  const qs = "?from=2026-12-01&to=2026-12-12&categoryId=1";
  const response = await fetch(
    base + "/api/sales-reports/history/export" + qs,
    { headers: { authorization: "admin" } },
  );
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type"), /spreadsheetml/);
  assert.match(response.headers.get("content-disposition"), /attachment/);
  const wb = new Workbook();
  await wb.xlsx.load(Buffer.from(await response.arrayBuffer()));
  assert.equal(wb.getWorksheet("Detalle").rowCount, 5);
  const bad = await fetch(
    base + "/api/sales-reports/history/export" + qs + "&locationId=3",
    { headers: { authorization: "admin" } },
  );
  assert.equal(bad.status, 404);
});
test("Excel refuses excessive detail instead of silently truncating", async () => {
  try {
    await pool.query(`INSERT INTO sale_items(id,business_id,sale_id,product_id,category_id,product_name,category_name,quantity,line_net_total,line_tax_total,cost_total)
   SELECT 100000+a.n+10*b.n+100*c.n+1000*d.n+10000*e.n,1,1,99,9,'Carga','Prueba',1,1,0,0
   FROM (SELECT 0 n UNION ALL SELECT 1 UNION ALL SELECT 2 UNION ALL SELECT 3 UNION ALL SELECT 4 UNION ALL SELECT 5 UNION ALL SELECT 6 UNION ALL SELECT 7 UNION ALL SELECT 8 UNION ALL SELECT 9) a
   CROSS JOIN (SELECT 0 n UNION ALL SELECT 1 UNION ALL SELECT 2 UNION ALL SELECT 3 UNION ALL SELECT 4 UNION ALL SELECT 5 UNION ALL SELECT 6 UNION ALL SELECT 7 UNION ALL SELECT 8 UNION ALL SELECT 9) b
   CROSS JOIN (SELECT 0 n UNION ALL SELECT 1 UNION ALL SELECT 2 UNION ALL SELECT 3 UNION ALL SELECT 4 UNION ALL SELECT 5 UNION ALL SELECT 6 UNION ALL SELECT 7 UNION ALL SELECT 8 UNION ALL SELECT 9) c
   CROSS JOIN (SELECT 0 n UNION ALL SELECT 1 UNION ALL SELECT 2 UNION ALL SELECT 3 UNION ALL SELECT 4 UNION ALL SELECT 5 UNION ALL SELECT 6 UNION ALL SELECT 7 UNION ALL SELECT 8 UNION ALL SELECT 9) d
   CROSS JOIN (SELECT 0 n UNION ALL SELECT 1 UNION ALL SELECT 2) e LIMIT 20001`);
    await assert.rejects(
      () => exportReport("1", query({ categoryId: "9" })),
      (error) => error.code === "SALES_EXPORT_LIMIT_EXCEEDED",
    );
  } finally {
    await pool.query("DELETE FROM sale_items WHERE id>=100000");
  }
});

test("ranking aggregates a product across historical categories while table preserves attribution", async () => {
  try {
    await pool.query(
      "INSERT INTO sale_items VALUES(900,1,2,11,2,'Pan otra categoria','Bebidas',2,10,0.8,5)",
    );
    const r = await report("1", query());
    assert.equal(r.topProducts[0].productId, "11");
    assert.equal(r.topProducts[0].quantitySold, 4);
    assert.equal(
      r.analysis.products.rows.filter((p) => p.productId === "11").length,
      2,
    );
    const scoped = await report(
      "1",
      query({ categoryId: "1", productId: "11" }),
    );
    assert.equal(scoped.summary.unitsSold, 2);
  } finally {
    await pool.query("DELETE FROM sale_items WHERE id=900");
  }
});

test("waste withdraws stock at recorded cost, persists reason and reduces only comparable profitability", async () => {
  const response = await fetch(base + "/api/inventory-movements", {
    method: "POST",
    headers: { authorization: "admin", "Content-Type": "application/json" },
    body: JSON.stringify({
      locationId: "1",
      movementType: "WASTE",
      wasteReasonCode: "QUALITY_LOSS",
      notes: "Panes que perdieron calidad",
      lines: [{ inventoryItemId: "101", direction: "OUT", quantity: "5" }],
    }),
  });
  const created = await response.json();
  assert.equal(response.status, 201, JSON.stringify(created));
  const id = created.data.movement.id;
  assert.equal(created.data.movement.wasteReasonCode, "QUALITY_LOSS");
  assert.equal(Number(created.data.movement.lines[0].totalCost), 5000);
  assert.equal(Number(created.data.movement.lines[0].balanceAfter), 15);
  await pool.execute(
    "UPDATE inventory_movements SET created_at='2026-12-10 15:00:00' WHERE id=?",
    [id],
  );
  await pool.query("UPDATE sale_items SET cost_total=10 WHERE id=2");
  const waste = load(
    "modules/inventory-reports/services/waste-report.service.ts",
  ).getWasteReport;
  try {
    const r = await report("1", query());
    assert.equal(r.profitability.wasteAdjustment.status, "AVAILABLE");
    assert.equal(Number(r.profitability.wasteAdjustment.lossCost), 5000);
    assert.equal(
      Number(r.profitability.wasteAdjustment.profitAfterWaste),
      Number(r.profitability.grossProfit) - 5000,
    );
    for (const filter of [
      { productId: "11" },
      { categoryId: "1" },
      { sourceChannel: "IN_PERSON" },
      { serviceType: "TABLE" },
      { openedByMembershipId: "1" },
    ]) {
      const filtered = await report("1", query(filter));
      assert.equal(
        filtered.profitability.wasteAdjustment.status,
        "NOT_COMPARABLE",
      );
      assert.equal(
        filtered.profitability.wasteAdjustment.profitAfterWaste,
        null,
      );
    }
    const w = await waste("1", {
      from: "2026-12-01",
      to: "2026-12-12",
      page: 1,
      pageSize: 1,
    });
    assert.equal(Number(w.summary.lossCost), 5000);
    assert.equal(w.history.rows[0].reasonCode, "QUALITY_LOSS");
    assert.equal(Number(w.byUnit[0].quantity), 5);
    assert.equal(w.byUnit[0].baseUnit, "UNIT");
    const f = await waste("1", {
      from: "2026-12-01",
      to: "2026-12-12",
      reasonCode: "DAMAGED",
      page: 1,
      pageSize: 20,
    });
    assert.equal(f.summary.lineCount, 0);
    const other = await waste("2", {
      from: "2026-12-01",
      to: "2026-12-12",
      page: 1,
      pageSize: 20,
    });
    assert.equal(other.summary.lineCount, 0);
    const denied = await fetch(
      base +
        "/api/inventory-reports/waste?from=2026-12-01&to=2026-12-12&locationId=2",
      { headers: { authorization: "restricted" } },
    );
    assert.equal(denied.status, 403);
    const x = await fetch(
      base +
        "/api/inventory-reports/waste/export?from=2026-12-01&to=2026-12-12",
      { headers: { authorization: "admin" } },
    );
    assert.equal(x.status, 200);
    const book = new Workbook();
    await book.xlsx.load(Buffer.from(await x.arrayBuffer()));
    assert.equal(book.getWorksheet("Detalle").getCell("I3").value, 5000);
    const state = await waste("1", {
      from: "2026-12-01",
      to: "2026-12-12",
      inventoryItemId: "101",
      page: 1,
      pageSize: 20,
    });
    assert.equal(state.summary.lineCount, 1);
    // Neither current cost changes nor later reads revalue the original waste line.
    await pool.query(
      "UPDATE inventory_location_balances SET average_unit_cost=2000 WHERE inventory_item_id=101",
    );
    assert.equal(
      Number(
        (
          await waste("1", {
            from: "2026-12-01",
            to: "2026-12-12",
            page: 1,
            pageSize: 20,
          })
        ).summary.lossCost,
      ),
      5000,
    );
  } finally {
    await pool.query("UPDATE sale_items SET cost_total=NULL WHERE id=2");
    await pool.execute(
      "DELETE FROM inventory_movement_lines WHERE movement_id=?",
      [id],
    );
    await pool.execute("DELETE FROM inventory_movements WHERE id=?", [id]);
  }
});

test("legacy waste is unclassified, unknown costs stay unknown and different units never share a quantity total", async () => {
  const waste = load(
    "modules/inventory-reports/services/waste-report.service.ts",
  ).getWasteReport;
  await pool.query(`INSERT INTO inventory_movements(id,business_id,location_id,movement_type,notes,created_by_membership_id,created_at) VALUES
    (9001,1,1,'WASTE','Historical loss',1,'2026-12-11 15:00:00'),(9002,1,1,'WASTE','Known loss',1,'2026-12-11 15:00:00'),(9003,1,1,'ADJUSTMENT','Not waste',1,'2026-12-11 15:00:00'),(9004,1,1,'WASTE','Outside period',1,'2026-12-13 05:00:00');
    INSERT INTO inventory_movement_lines(business_id,movement_id,inventory_item_id,direction,quantity,total_cost,cost_status) VALUES
      (1,9001,102,'OUT',0.25,NULL,'UNVALUED_LEGACY'),(1,9002,101,'OUT',2,2000,'VALUED'),(1,9003,101,'OUT',5,9000,'VALUED'),(1,9004,101,'OUT',5,9000,'VALUED');`);
  try {
    const r = await waste("1", {
      from: "2026-12-01",
      to: "2026-12-12",
      page: 1,
      pageSize: 1,
    });
    assert.equal(r.summary.lineCount, 2);
    assert.equal(r.summary.lossCost, null);
    assert.equal(Number(r.summary.knownLossCost), 2000);
    assert.equal(r.summary.unvaluedLineCount, 1);
    assert.deepEqual(
      r.byUnit.map((u) => u.baseUnit),
      ["KILOGRAM", "UNIT"],
    );
    assert.equal(r.byReason[0].reasonCode, "UNSPECIFIED");
    assert.equal(r.history.pagination.total, 2);
    const sales = await report("1", query());
    assert.equal(
      sales.profitability.wasteAdjustment.status,
      "INCOMPLETE_COSTS",
    );
    assert.equal(sales.profitability.wasteAdjustment.profitAfterWaste, null);
    const s = load(
      "modules/inventory-movements/schemas/inventory-movement.schema.ts",
    ).createInventoryMovementSchema;
    const valid = {
      locationId: "1",
      movementType: "WASTE",
      notes: "Reason",
      lines: [{ inventoryItemId: "101", direction: "OUT", quantity: "1" }],
    };
    assert.equal(
      s.safeParse({ ...valid, wasteReasonCode: "DAMAGED" }).success,
      true,
    );
    assert.equal(
      s.safeParse({
        ...valid,
        movementType: "ADJUSTMENT",
        wasteReasonCode: "DAMAGED",
      }).success,
      false,
    );
    assert.equal(
      s.safeParse({ ...valid, wasteReasonCode: "UNSPECIFIED" }).success,
      false,
    );
    assert.equal(s.safeParse({ ...valid, notes: "" }).success, false);
    assert.equal(
      s.safeParse({
        ...valid,
        lines: [{ inventoryItemId: "101", direction: "IN", quantity: "1" }],
      }).success,
      false,
    );
  } finally {
    await pool.query(
      "DELETE FROM inventory_movement_lines WHERE movement_id>=9001;DELETE FROM inventory_movements WHERE id>=9001",
    );
  }
});
