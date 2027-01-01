// Real disposable MySQL, fictional payments only. Never imports .env, contacts an agent or prints.
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { randomUUID, createHash } = require("node:crypto");
const { test, before, after } = require("node:test");
const ts = require("typescript");
const express = require("express");
const { startIsolatedMysql } = require("./helpers/isolated-mysql.cjs");
let database, pool, server, base, flow, printing, trigger, schema;
let inventoryFailure = false,
  documentFailure = false;
const auth = {
  businessId: "1",
  membershipId: "1",
  permissions: [
    "orders.manage",
    "orders.read",
    "orders.payments.manage",
    "orders.payments.read",
    "kitchen.tickets.read",
    "print.jobs.create",
    "print.jobs.read",
    "print.jobs.reprint",
    "print.agents.manage",
    "print.settings.manage",
  ],
  locationAccess: {
    hasGlobalAccess: false,
    defaultLocationId: "1",
    locations: [{ id: "1" }],
  },
};
const cache = new Map();
function load(relative) {
  const filename = path.resolve(__dirname, "../src", relative);
  if (filename.endsWith(path.join("database", "pool.ts")))
    return { databasePool: pool };
  if (filename.endsWith(path.join("realtime", "realtime.events.ts")))
    return { emitInventoryChanged() {}, emitOrderConfirmed() {} };
  if (filename.endsWith("get-order.service.ts"))
    return {
      getOrder: async (businessId, orderId) => {
        const [rows] = await pool.execute(
          "SELECT CAST(id AS CHAR) AS id,CAST(location_id AS CHAR) AS locationId,status,service_type AS serviceType,payment_status AS paymentStatus FROM orders WHERE business_id=? AND id=?",
          [businessId, orderId],
        );
        if (!rows[0])
          throw new (load("shared/errors/app-error.ts").AppError)(
            "Missing order",
            404,
            "ORDER_NOT_FOUND",
          );
        return rows[0];
      },
    };
  if (filename.endsWith("deduct-order-inventory.repository.ts"))
    return {
      deductOrderInventory: async () =>
        inventoryFailure
          ? {
              kind: "UNVALUED_INVENTORY_STOCK",
              inventoryItemId: "SECRET-INVENTORY",
            }
          : { kind: "NO_LINKED_INVENTORY" },
    };
  if (filename.endsWith("inventory-reservation.repository.ts"))
    return { consumeOrderReservations: async () => {} };
  if (filename.endsWith("order-item-reservation.repository.ts"))
    return { reserveOrderItemInventoryOrThrow: async () => {} };
  if (filename.endsWith("authenticate.middleware.ts"))
    return {
      authenticate: (req, _res, next) => {
        req.auth =
          req.headers.authorization === "limited"
            ? { ...auth, permissions: [] }
            : req.headers.authorization === "other"
              ? {
                  ...auth,
                  locationAccess: {
                    hasGlobalAccess: false,
                    locations: [{ id: "2" }],
                  },
                }
              : auth;
        next();
      },
    };
  if (cache.has(filename)) return cache.get(filename).exports;
  const module = { exports: {} };
  cache.set(filename, module);
  const output = ts.transpileModule(readFileSync(filename, "utf8"), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
  }).outputText;
  vm.runInThisContext(`(function(require,module,exports){${output}\n})`, {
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
const request = async (method, url, body, authorization = "admin") => {
  const response = await fetch(base + url, {
    method,
    headers: { authorization, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return {
    status: response.status,
    body: response.headers.get("content-type")?.includes("application/pdf")
      ? Buffer.from(await response.arrayBuffer())
      : await response.json(),
  };
};
const ok = (r, status = 200) => {
  assert.equal(r.status, status, JSON.stringify(r.body));
  return r.body.data;
};
const body = () => ({
  cashSessionId: "1",
  idempotencyKey: randomUUID(),
  payments: [{ paymentMethodId: "1", amount: "2160", tenderedAmount: "3000" }],
});
let nextId = 1000;
const newOrder = async (service = "TAKEAWAY", publicAddress = null) => {
  const id = String(++nextId);
  await pool.execute(
    `INSERT INTO orders(id,business_id,location_id,status,payment_status,service_type,customer_name,customer_phone) VALUES(?,1,1,'OPEN','PENDING',?,'Cliente ficticio','3000000000')`,
    [id, service],
  );
  await pool.execute(
    `INSERT INTO order_items(id,business_id,product_name,fulfillment_mode,quantity,order_id,product_id,preparation_area_id) VALUES(?,1,'Agua prueba','READY_TO_SERVE',1,?,1,1)`,
    [id, id],
  );
  if (publicAddress)
    await pool.execute("INSERT INTO public_order_requests(id,business_id,order_id,delivery_address) VALUES(?,1,?,?)", [
      id,
      id,
      publicAddress,
    ]);
  return id;
};
const count = async (table, orderId) => {
  const [rows] = await pool.execute(
    `SELECT COUNT(*) AS n FROM ${table} WHERE order_id=?`,
    [orderId],
  );
  return rows[0].n;
};
before(
  async () => {
    database = await startIsolatedMysql();
    pool = database.pool;
    await pool.query(
      readFileSync(path.join(__dirname, "fixtures/printing-base.sql"), "utf8"),
    );
    await pool.query(
      readFileSync(
        path.join(__dirname, "fixtures/advance-payments.sql"),
        "utf8",
      ),
    );
    for (const migration of [
      "083_create_remote_printing.sql",
      "084_create_print_trigger_settings.sql",
      "085_create_advance_payment_receipts.sql",
    ])
      await pool.query(
        readFileSync(
          path.join(__dirname, "../src/database/migrations", migration),
          "utf8",
        ),
      );
    await pool.query(
      `INSERT INTO print_trigger_settings VALUES(1,1,TRUE,TRUE,80,80,1,NOW(3))`,
    );
    // Inject a failure inside the real confirmation transaction after tickets are written.
    const printRepo = load(
      "modules/kitchen-tickets/repositories/kitchen-ticket-print.repository.ts",
    );
    const original = printRepo.createKitchenTicketPrint;
    printRepo.createKitchenTicketPrint = async (...args) => {
      if (documentFailure) throw new Error("Fictional storage failure");
      return original(...args);
    };
    flow = load("modules/order-payments/services/advance-payment.service.ts");
    printing = load("modules/printing/services/printing.service.ts");
    trigger = load("modules/printing/services/print-trigger.service.ts");
    schema = load("modules/printing/schemas/printing.schema.ts");
    const app = express();
    app.use(express.json());
    const router = express.Router(),
      controllers = load(
        "modules/order-payments/controllers/advance-payment.controller.ts",
      );
    const authenticate = load(
      "modules/auth/middlewares/authenticate.middleware.ts",
    ).authenticate;
    const allow = load(
      "modules/auth/middlewares/authorize-permissions.middleware.ts",
    ).authorizePermissions;
    router.post(
      "/:orderId/payments/verify-and-confirm",
      authenticate,
      allow("orders.payments.manage", "orders.manage"),
      controllers.verifyAndConfirmAdvanceController,
    );
    router.post(
      "/:orderId/payments/confirm-preparation",
      authenticate,
      allow("orders.payments.manage", "orders.manage"),
      controllers.retryAdvanceConfirmationController,
    );
    router.get(
      "/:orderId/advance-payment",
      authenticate,
      allow("orders.payments.read"),
      controllers.getAdvancePaymentFlowController,
    );
    router.get(
      "/:orderId/advance-receipts/:receiptId/pdf",
      authenticate,
      allow("orders.payments.read"),
      controllers.getAdvanceReceiptController,
    );
    app.use("/orders", router);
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

test("new payment confirms preparation and captures one original kitchen document without enqueuing", async () => {
  const id = await newOrder(),
    input = body();
  const result = ok(
    await request("POST", `/orders/${id}/payments/verify-and-confirm`, input),
    201,
  );
  assert.equal(result.payment.currentStatus, "VERIFIED");
  assert.equal(result.confirmation.status, "CONFIRMED");
  assert.equal(result.receipt.type, "ADVANCE_PAYMENT_RECEIPT");
  assert.equal(result.receipt.order.customerName, "Cliente ficticio");
  assert.equal(result.kitchenDocuments.length, 1);
  assert.equal(result.kitchenDocuments[0].preparationAreaId, "1");
  assert.equal(result.kitchenDocuments[0].ticketVersion, 1);
  assert.deepEqual(
    result.printTriggers.map((t) => t.trigger),
    ["KITCHEN_DOCUMENT", "ADVANCE_PAYMENT"],
  );
  const [jobs] = await pool.query("SELECT COUNT(*) n FROM print_jobs");
  assert.equal(jobs[0].n, 0);
  const recovered = ok(
    await request("POST", `/orders/${id}/payments/verify-and-confirm`, input),
  );
  assert.equal(recovered.created, false);
  assert.equal(recovered.receipt.id, result.receipt.id);
  assert.deepEqual(recovered.kitchenDocuments, result.kitchenDocuments);
  assert.equal(await count("order_payment_batches", id), 1);
  assert.equal(await count("kitchen_tickets", id), 1);
  const [movements] = await pool.query(
    "SELECT COUNT(*) n FROM cash_movements WHERE source_id IN (SELECT id FROM order_payments WHERE payment_batch_id=?)",
    [result.payment.paymentBatchId],
  );
  assert.equal(movements[0].n, 1);
});
test("concurrent retries serialize payment and confirmation, preserving identities", async () => {
  const id = await newOrder(),
    input = body();
  const results = await Promise.all([
    request("POST", `/orders/${id}/payments/verify-and-confirm`, input),
    request("POST", `/orders/${id}/payments/verify-and-confirm`, input),
  ]);
  results.forEach((r) =>
    assert.ok([200, 201].includes(r.status), JSON.stringify(r.body)),
  );
  assert.equal(
    results[0].body.data.receipt.id,
    results[1].body.data.receipt.id,
  );
  assert.equal(await count("order_payment_batches", id), 1);
  assert.equal(await count("kitchen_tickets", id), 1);
});

test("opting out persists across recovery and preparation retry without suppressing kitchen documents", async () => {
  const id = await newOrder("DELIVERY", "Calle de prueba 1");
  const input = { ...body(), printReceipt: false };
  inventoryFailure = true;
  let first;
  try {
    first = ok(
      await request("POST", `/orders/${id}/payments/verify-and-confirm`, input),
      201,
    );
  } finally {
    inventoryFailure = false;
  }
  assert.equal(first.receipt.autoPrintRequested, false);
  assert.equal(first.payment.currentStatus, "VERIFIED");
  assert.deepEqual(first.printTriggers, []);
  const recovered = ok(await request("GET", `/orders/${id}/advance-payment`));
  assert.equal(recovered.receipt.autoPrintRequested, false);
  assert.deepEqual(recovered.printTriggers, []);
  const retried = ok(
    await request("POST", `/orders/${id}/payments/confirm-preparation`),
  );
  assert.equal(retried.confirmation.status, "CONFIRMED");
  assert.equal(retried.kitchenDocuments.length, 1);
  assert.deepEqual(
    retried.printTriggers.map((t) => t.trigger),
    ["KITCHEN_DOCUMENT"],
  );
  const replay = ok(
    await request("POST", `/orders/${id}/payments/verify-and-confirm`, input),
  );
  assert.equal(replay.receipt.id, first.receipt.id);
  assert.equal(await count("order_payment_batches", id), 1);
  const pdf = await request(
    "GET",
    `/orders/${id}/advance-receipts/${first.receipt.id}/pdf?paperWidth=80`,
  );
  assert.equal(pdf.status, 200);
  assert.equal(pdf.body.subarray(0, 4).toString(), "%PDF");
  const changed = await request(
    "POST",
    `/orders/${id}/payments/verify-and-confirm`,
    { ...input, printReceipt: true },
  );
  assert.equal(changed.status, 409);
  assert.equal(await count("order_payment_batches", id), 1);
});

test("kitchen printing defaults on and can be disabled independently of the receipt", async () => {
  for (const printReceipt of [true, false]) {
    const id = await newOrder();
    const input = { ...body(), printKitchen: false, printReceipt };
    const result = ok(
      await request("POST", `/orders/${id}/payments/verify-and-confirm`, input),
      201,
    );
    assert.equal(result.confirmation.status, "CONFIRMED");
    assert.equal(result.receipt.kitchenAutoPrintRequested, false);
    assert.equal(result.kitchenDocuments.length, 1);
    assert.deepEqual(
      result.printTriggers.map((t) => t.trigger),
      printReceipt ? ["ADVANCE_PAYMENT"] : [],
    );
    const recovered = ok(await request("GET", `/orders/${id}/advance-payment`));
    assert.equal(recovered.receipt.kitchenAutoPrintRequested, false);
    assert.deepEqual(recovered.printTriggers, result.printTriggers);
    const replay = ok(
      await request("POST", `/orders/${id}/payments/verify-and-confirm`, input),
    );
    assert.equal(replay.receipt.id, result.receipt.id);
    assert.equal(await count("order_payment_batches", id), 1);
    assert.equal(
      (
        await request("POST", `/orders/${id}/payments/verify-and-confirm`, {
          ...input,
          printKitchen: true,
        })
      ).status,
      409,
    );
  }
});
test("a failed preparation retains the no-comanda choice during confirmation-only retry", async () => {
  const id = await newOrder();
  inventoryFailure = true;
  let first;
  try {
    first = ok(
      await request("POST", `/orders/${id}/payments/verify-and-confirm`, {
        ...body(),
        printKitchen: false,
      }),
      201,
    );
  } finally {
    inventoryFailure = false;
  }
  assert.equal(first.confirmation.status, "PENDING");
  const recovered = ok(
    await request("POST", `/orders/${id}/payments/confirm-preparation`),
  );
  assert.equal(recovered.confirmation.status, "CONFIRMED");
  assert.equal(recovered.kitchenDocuments.length, 1);
  assert.deepEqual(
    recovered.printTriggers.map((t) => t.trigger),
    ["ADVANCE_PAYMENT"],
  );
  assert.equal(await count("order_payment_batches", id), 1);
});
test("receipt printing remains enabled for old snapshots without the new optional field", async () => {
  const id = await newOrder();
  const result = ok(
    await request("POST", `/orders/${id}/payments/verify-and-confirm`, body()),
    201,
  );
  assert.equal(result.receipt.autoPrintRequested, true);
  assert.equal(result.receipt.kitchenAutoPrintRequested, true);
  await pool.execute(
    "UPDATE order_advance_receipts SET content_snapshot=JSON_REMOVE(content_snapshot,'$.autoPrintRequested','$.kitchenAutoPrintRequested') WHERE business_id=1 AND order_id=?",
    [id],
  );
  const recovered = ok(await request("GET", `/orders/${id}/advance-payment`));
  assert.equal(recovered.receipt.autoPrintRequested, undefined);
  assert.deepEqual(
    recovered.printTriggers.map((t) => t.trigger),
    ["KITCHEN_DOCUMENT", "ADVANCE_PAYMENT"],
  );
});
test("confirmation failure preserves payment, original receipt, issue and permits confirmation-only retry", async () => {
  const id = await newOrder();
  inventoryFailure = true;
  const initial = ok(
    await request("POST", `/orders/${id}/payments/verify-and-confirm`, body()),
    201,
  );
  inventoryFailure = false;
  assert.equal(initial.payment.currentStatus, "VERIFIED");
  assert.equal(initial.confirmation.status, "PENDING");
  assert.equal(initial.confirmation.canRetry, true);
  assert.equal(initial.confirmation.issue.code, "UNVALUED_INVENTORY_STOCK");
  assert.ok(!JSON.stringify(initial).includes("SECRET-INVENTORY"));
  assert.equal(
    initial.printTriggers.filter((t) => t.trigger === "KITCHEN_DOCUMENT")
      .length,
    0,
  );
  assert.equal(await count("kitchen_tickets", id), 0);
  const get = ok(await request("GET", `/orders/${id}/advance-payment`));
  assert.equal(get.confirmation.issue.code, "UNVALUED_INVENTORY_STOCK");
  const result = ok(
    await request("POST", `/orders/${id}/payments/confirm-preparation`, {}),
  );
  assert.equal(result.confirmation.status, "CONFIRMED");
  assert.equal(result.receipt.id, initial.receipt.id);
  assert.equal(result.confirmation.issue, null);
  assert.equal(await count("order_payment_batches", id), 1);
  const again = ok(
    await request("POST", `/orders/${id}/payments/confirm-preparation`, {}),
  );
  assert.deepEqual(again.kitchenDocuments, result.kitchenDocuments);
});
test("document failure rolls back confirmation and tickets but never the committed payment", async () => {
  const id = await newOrder();
  documentFailure = true;
  const result = ok(
    await request("POST", `/orders/${id}/payments/verify-and-confirm`, body()),
    201,
  );
  documentFailure = false;
  assert.equal(result.confirmation.status, "PENDING");
  assert.equal(await count("kitchen_tickets", id), 0);
  assert.equal(await count("order_payment_batches", id), 1);
  const after = ok(
    await request("POST", `/orders/${id}/payments/confirm-preparation`, {}),
  );
  assert.equal(after.kitchenDocuments.length, 1);
});
test("same key with changed content conflicts; different key does not charge again", async () => {
  const id = await newOrder(),
    input = body();
  ok(
    await request("POST", `/orders/${id}/payments/verify-and-confirm`, input),
    201,
  );
  const altered = await request(
    "POST",
    `/orders/${id}/payments/verify-and-confirm`,
    { ...input, payments: [{ ...input.payments[0], tenderedAmount: "4000" }] },
  );
  assert.equal(altered.status, 409);
  assert.equal(altered.body.code, "ADVANCE_PAYMENT_KEY_CONFLICT");
  const other = await request(
    "POST",
    `/orders/${id}/payments/verify-and-confirm`,
    body(),
  );
  assert.equal(other.body.code, "ORDER_ALREADY_PAID");
  assert.equal(await count("order_payment_batches", id), 1);
});
test("tables, unauthorized memberships and other locations cannot use the new operation", async () => {
  const id = await newOrder("TABLE");
  assert.equal(
    (await request("POST", `/orders/${id}/payments/verify-and-confirm`, body()))
      .body.code,
    "TABLE_ORDER_NOT_PREPAID",
  );
  const take = await newOrder();
  assert.equal(
    (
      await request(
        "POST",
        `/orders/${take}/payments/verify-and-confirm`,
        body(),
        "limited",
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await request(
        "POST",
        `/orders/${take}/payments/verify-and-confirm`,
        body(),
        "other",
      )
    ).status,
    403,
  );
  assert.equal(await count("order_payment_batches", take), 0);
});
test("delivery uses public address or explicit manual address and never accepts a missing address", async () => {
  for (const [address, provided] of [
    ["Calle ficticia 1", undefined],
    [null, "Calle ficticia 2"],
  ]) {
    const id = await newOrder("DELIVERY", address);
    const input = body();
    if (provided) input.deliveryAddress = provided;
    const result = ok(
      await request("POST", `/orders/${id}/payments/verify-and-confirm`, input),
      201,
    );
    assert.equal(result.receipt.order.deliveryAddress, address ?? provided);
  }
  const id = await newOrder("DELIVERY");
  assert.equal(
    (await request("POST", `/orders/${id}/payments/verify-and-confirm`, body()))
      .body.code,
    "ADVANCE_DELIVERY_ADDRESS_REQUIRED",
  );
  assert.equal(await count("order_payment_batches", id), 0);
});
test("both PDFs are immutable and download/read never enqueue; snapshot keeps customer and payments", async () => {
  const id = await newOrder(),
    result = ok(
      await request(
        "POST",
        `/orders/${id}/payments/verify-and-confirm`,
        body(),
      ),
      201,
    );
  for (const width of [58, 80]) {
    const before = await flow.getAdvanceReceiptDocument(
      auth,
      id,
      result.receipt.id,
      width,
    );
    const pdf = await request(
      "GET",
      `/orders/${id}/advance-receipts/${result.receipt.id}/pdf?paperWidth=${width}&download=1`,
    );
    assert.equal(pdf.status, 200);
    assert.equal(pdf.body.subarray(0, 5).toString(), "%PDF-");
    assert.equal(
      createHash("sha256").update(pdf.body).digest("hex"),
      before.sha256,
    );
    assert.equal(before.receipt.payments[0].changeAmount, "840.00");
    assert.match(
      pdf.body.toString("latin1"),
      new RegExp(
        `/MediaBox \\[0 0 ${width === 80 ? "226\\.771654" : "164\\.409449"}`,
      ),
    );
  }
  const [jobs] = await pool.query("SELECT COUNT(*) n FROM print_jobs");
  assert.equal(jobs[0].n, 0);
});
test("advance trigger resolves existing job including unknown outcome; final receipt is suppressed even while queued", async () => {
  const id = await newOrder();
  const result = ok(
    await request("POST", `/orders/${id}/payments/verify-and-confirm`, body()),
    201,
  );
  const pairing = await printing.createPairing(auth, {
    locationId: "1",
    name: "Fictional",
  });
  const enrolled = await printing.enrollAgent({
    enrollmentCode: pairing.enrollmentCode,
    installationId: randomUUID(),
    name: "Fictional",
  });
  const agent = await printing.authenticatePrintCredential(
    enrolled.deviceCredential,
  );
  const printer = await printing.registerPrinter(agent, randomUUID(), {
    name: "Fictional",
    localQueueName: "NO PHYSICAL DEVICE",
    isActive: true,
    profile: {
      profileId: "TEST",
      physicalPaperWidthMm: 80,
      printableWidthMm: 72,
      dpi: 203,
      acceptedPdfWidthsMm: [58, 80],
    },
  });
  await printing.bindDestination(auth, {
    locationId: "1",
    destination: { kind: "CUSTOMER_DOCUMENTS" },
    printerId: printer.id,
  });
  const input = schema.printTriggerSchema.parse(
    result.printTriggers.find((t) => t.trigger === "ADVANCE_PAYMENT"),
  );
  const first = await trigger.requestPrintTrigger(auth, input);
  assert.equal(first.outcome, "QUEUED");
  const again = await trigger.requestPrintTrigger(auth, input);
  assert.equal(again.job.jobId, first.job.jobId);
  assert.equal(again.created, false);
  await pool.execute(
    "UPDATE print_jobs SET state='OUTCOME_UNKNOWN' WHERE id=?",
    [first.job.jobId],
  );
  const unknown = await trigger.requestPrintTrigger(auth, input);
  assert.equal(unknown.job.state, "OUTCOME_UNKNOWN");
  assert.equal(unknown.job.jobId, first.job.jobId);
  await pool.execute(
    `INSERT INTO sales(id,business_id,location_id,order_id) VALUES(100,1,1,?)`,
    [id],
  );
  await pool.execute(
    "UPDATE order_payment_batches SET status='CONSUMED',sale_id=100 WHERE order_id=?",
    [id],
  );
  await pool.execute(
    "UPDATE orders SET status='CLOSED',payment_status='CONSUMED' WHERE id=?",
    [id],
  );
  const receiptId = randomUUID();
  await pool.execute("INSERT INTO sale_receipts VALUES(?,1,100,?,?)", [
    receiptId,
    JSON.stringify({}),
    Buffer.from("%PDF-test"),
  ]);
  const skipped = await trigger.requestPrintTrigger(
    auth,
    schema.printTriggerSchema.parse({
      trigger: "PAID_SALE",
      source: { type: "SALE_RECEIPT", saleId: "100", receiptId },
      paperWidth: 80,
    }),
  );
  assert.equal(skipped.outcome, "SKIPPED");
  assert.equal(skipped.issue.code, "PRINT_ADVANCE_RECEIPT_ALREADY_REQUESTED");
  assert.equal(skipped.job, null);
  const linked = await flow.getAdvancePaymentFlow(auth, id);
  assert.equal(linked.finalSaleId, "100");
  assert.equal(linked.printTriggers.length, 0);
});
test("refund leaves original PDFs and snapshot intact, disables new triggers and confirmation", async () => {
  const id = await newOrder();
  const result = ok(
    await request("POST", `/orders/${id}/payments/verify-and-confirm`, body()),
    201,
  );
  const before = await flow.getAdvanceReceiptDocument(
    auth,
    id,
    result.receipt.id,
    80,
  );
  await pool.execute(
    "UPDATE order_payment_batches SET status='REFUNDED',refunded_at=NOW(3) WHERE order_id=?",
    [id],
  );
  await pool.execute(
    "UPDATE orders SET status='CANCELLED',payment_status='REFUNDED' WHERE id=?",
    [id],
  );
  const after = await flow.getAdvanceReceiptDocument(
    auth,
    id,
    result.receipt.id,
    80,
  );
  assert.equal(after.sha256, before.sha256);
  assert.deepEqual(after.receipt, before.receipt);
  assert.equal(after.currentDocumentStatus, "REFUNDED");
  const recovered = ok(await request("GET", `/orders/${id}/advance-payment`));
  assert.equal(recovered.printTriggers.length, 0);
  const blocked = await trigger.requestPrintTrigger(
    auth,
    schema.printTriggerSchema.parse(
      result.printTriggers.find((t) => t.trigger === "ADVANCE_PAYMENT"),
    ),
  );
  assert.equal(blocked.issue.code, "PRINT_ADVANCE_NOT_VERIFIED");
});
