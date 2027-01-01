const assert = require("node:assert/strict"),
  fs = require("node:fs"),
  path = require("node:path"),
  vm = require("node:vm"),
  ts = require("typescript");
const { test, before, after } = require("node:test");
const { startIsolatedMysql } = require("./helpers/isolated-mysql.cjs");
let db, pool, customer, kitchen, capture, buildKitchen, buildReceipt;
const cache = new Map();
function load(file) {
  file = path.resolve("src", file);
  if (file.endsWith(path.join("database", "pool.ts")))
    return { databasePool: pool };
  if (cache.has(file)) return cache.get(file).exports;
  const m = { exports: {} };
  cache.set(file, m);
  const code = ts.transpileModule(fs.readFileSync(file, "utf8"), {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
      esModuleInterop: true,
    },
  }).outputText;
  vm.runInThisContext("(function(require,module,exports){" + code + "\n})", {
    filename: file,
  })(
    (n) =>
      n.startsWith(".")
        ? load(path.resolve(path.dirname(file), n + ".ts"))
        : require(n),
    m,
    m.exports,
  );
  return m.exports;
}
before(
  async () => {
    db = await startIsolatedMysql();
    pool = db.pool;
    await pool.query(
      fs.readFileSync("tests/fixtures/printing-base.sql", "utf8"),
    );
    await pool.query(
      fs.readFileSync("tests/fixtures/advance-payments.sql", "utf8"),
    );
    await pool.query(`CREATE TABLE order_advance_receipts(business_id BIGINT UNSIGNED,order_id BIGINT UNSIGNED,content_snapshot JSON);
INSERT INTO commercial_customers VALUES(1,1,'Cliente Mesa Ficticio','3001112222','mesa@example.test','Calle ficticia 8'),(2,2,'OTRO NEGOCIO','999','other@example.test','NO MOSTRAR');
UPDATE orders SET commercial_customer_id=1,customer_name='Cliente de mesa',customer_phone='3003334444',customer_email='pedido@example.test' WHERE id=23;
UPDATE order_items SET order_id=23,product_id=1,preparation_area_id=1 WHERE id=38;
INSERT INTO restaurant_tables VALUES(1,1,'M1','Mesa 01');UPDATE orders SET restaurant_table_id=1 WHERE id=23;`);
    customer = load(
      "modules/orders/repositories/order-document-customer.repository.ts",
    );
    kitchen = load(
      "modules/kitchen-tickets/repositories/kitchen-ticket-print.repository.ts",
    );
    capture = load(
      "modules/orders/repositories/order-prebill.repository.ts",
    ).captureOrderDocumentSnapshot;
    buildKitchen = load(
      "modules/kitchen-tickets/services/kitchen-ticket-print-pdf.service.ts",
    ).buildKitchenTicketPrintPdf;
    buildReceipt = load(
      "modules/orders/services/order-prebill-pdf.service.ts",
    ).buildOrderPrebillPdf;
  },
  { timeout: 120000 },
);
after(async () => {
  await db?.stop();
});
test("table order contact overrides the commercial profile while preserving its address", async () => {
  const r = await customer.readOrderDocumentCustomer(pool, "1", "23");
  assert.deepEqual(r, {
    name: "Cliente de mesa",
    phone: "3003334444",
    email: "pedido@example.test",
    address: "Calle ficticia 8",
  });
});
test("never picks a commercial profile from another tenant", async () => {
  await pool.execute(
    "UPDATE orders SET commercial_customer_id=2,customer_name=NULL,customer_phone=NULL,customer_email=NULL WHERE id=24",
  );
  assert.deepEqual(await customer.readOrderDocumentCustomer(pool, "1", "24"), {
    name: null,
    phone: null,
    email: null,
    address: null,
  });
});
test("public request fills missing customer contact and address for pickup", async () => {
  await pool.query(
    "UPDATE orders SET service_type='TAKEAWAY' WHERE id=24;INSERT INTO public_order_requests VALUES(100,1,24,'Dirección ficticia 10','Recoger Ficticio','3010000000','pickup@example.test')",
  );
  const r = await customer.readOrderDocumentCustomer(pool, "1", "24");
  assert.equal(r.name, "Recoger Ficticio");
  assert.equal(r.phone, "3010000000");
  assert.equal(r.address, "Dirección ficticia 10");
});
test("delivery uses the verified operational address ahead of the original public request", async () => {
  await pool.query(
    "UPDATE orders SET service_type='DELIVERY' WHERE id=24;INSERT INTO order_advance_receipts VALUES(1,24,JSON_OBJECT('order',JSON_OBJECT('deliveryAddress','Destino actualizado ficticio'))) ",
  );
  const r = await customer.readOrderDocumentCustomer(pool, "1", "24");
  assert.equal(r.address, "Destino actualizado ficticio");
});
test("kitchen snapshot retains the table and customer and reprints do not fetch changed contact", async () => {
  const result = await kitchen.createKitchenTicketPrint("1", "1", "19", {
    reason: "Updated fixture",
    printerName: null,
  });
  assert.equal(result.kind, "CREATED");
  assert.equal(result.print.contentSnapshot.customer.name, "Cliente de mesa");
  assert.equal(result.print.contentSnapshot.restaurantTableName, "Mesa 01");
  await pool.query(
    "UPDATE orders SET customer_name='Changed later' WHERE id=23",
  );
  const copy = await kitchen.reprintKitchenTicket(
    "1",
    "1",
    "19",
    result.print.id,
    { reason: "Fixture copy", printerName: null },
  );
  assert.equal(copy.kind, "CREATED");
  assert.equal(copy.print.contentSnapshot.customer.name, "Cliente de mesa");
});
test("prebill shared capture carries optional contact fields for all customer receipts", async () => {
  const c = await pool.getConnection();
  try {
    const s = await capture(
      c,
      "1",
      "23",
      "11111111-1111-4111-8111-111111111111",
      80,
    );
    assert.equal(s.order.customerPhone, "3003334444");
    assert.equal(s.order.customerEmail, "pedido@example.test");
    assert.equal(s.order.customerAddress, "Calle ficticia 8");
    assert.equal(s.order.tableName, "Mesa 01");
  } finally {
    c.release();
  }
});
test("renders 58/80mm PDFs for table, pickup and delivery, plus older snapshots with no customer", async () => {
  const dir = path.resolve("outputs/customer-documents");
  fs.mkdirSync(dir, { recursive: true });
  const { createHash } = require("node:crypto");
  const c = await pool.getConnection();
  try {
    const base = await capture(
      c,
      "1",
      "23",
      "22222222-2222-4222-8222-222222222222",
      80,
    );
    for (const service of ["TABLE", "TAKEAWAY", "DELIVERY"])
      for (const width of [58, 80]) {
        const contact = {
          name: "María Ficticia",
          phone: "3001234567",
          email: "cliente@example.test",
          address:
            "Calle de prueba 123, apartamento 456, referencia de entrega suficientemente larga para validar el ajuste del texto en papel de 58 mm.",
        };
        const print = {
          id: "77",
          businessId: "1",
          kitchenTicketId: "19",
          ticketVersion: 1,
          printType: "INITIAL",
          reason: null,
          createdAt: new Date("2027-01-01T02:00:00Z"),
          contentSnapshot: {
            businessName: "Negocio ficticio",
            businessId: "1",
            kitchenTicketId: "19",
            orderId: "23",
            preparationAreaName: "Cocina",
            ticketVersion: 1,
            serviceType: service,
            restaurantTableName: service === "TABLE" ? "Mesa 01" : null,
            restaurantTableCode: null,
            customer: contact,
            generatedAt: "2027-01-01T02:00:00Z",
            items: [
              {
                quantity: 1,
                productName: "Pan de prueba",
                preparationStatus: "PENDING",
                notes: null,
              },
            ],
          },
        };
        const kitchenPdf = await buildKitchen(print, width);
        assert.equal(kitchenPdf.subarray(0, 5).toString(), "%PDF-");
        fs.writeFileSync(
          path.join(dir, "comanda-" + service + "-" + width + ".pdf"),
          kitchenPdf,
        );
        const snapshot = {
          ...base,
          paperWidth: width,
          order: {
            ...base.order,
            serviceType: service,
            customerName: contact.name,
            customerPhone: contact.phone,
            customerEmail: contact.email,
            customerAddress: contact.address,
            deliveryAddress: service === "DELIVERY" ? contact.address : null,
            tableName: service === "TABLE" ? "Mesa 01" : null,
          },
        };
        const pdf = await buildReceipt(snapshot);
        assert.equal(pdf.subarray(0, 5).toString(), "%PDF-");
        fs.writeFileSync(
          path.join(dir, "precuenta-" + service + "-" + width + ".pdf"),
          pdf,
        );
        const old = { ...print, contentSnapshot: { ...print.contentSnapshot } };
        delete old.contentSnapshot.customer;
        assert((await buildKitchen(old, width)).length > 1000);
      }
    fs.writeFileSync(
      path.join(dir, "source.json"),
      JSON.stringify({
        fictionalData: true,
        paperWidths: [58, 80],
        generatedPdfs: 12,
        marker: createHash("sha256").update("fixture").digest("hex"),
      }),
    );
  } finally {
    c.release();
  }
});
