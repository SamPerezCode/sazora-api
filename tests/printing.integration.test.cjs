// HTTP + real MySQL transactions, on a new isolated mysqld. No .env or production connection is used.
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { randomUUID, randomBytes, createHash } = require("node:crypto");
const { test, before, after } = require("node:test");
const ts = require("typescript");
const express = require("express");
const { startIsolatedMysql } = require("./helpers/isolated-mysql.cjs");

let database,
  pool,
  server,
  base,
  service,
  schema,
  buildPdf,
  prepareArtifact,
  printingRepo;
const allPermissions = [
  "print.agents.manage",
  "print.settings.manage",
  "print.jobs.read",
  "print.jobs.create",
  "print.jobs.reprint",
  "print.jobs.confirm",
  "orders.read",
  "kitchen.tickets.read",
];
const users = {
  admin: {
    businessId: "1",
    membershipId: "1",
    permissions: allPermissions,
    locationAccess: {
      hasGlobalAccess: false,
      locations: [{ id: "1" }],
      defaultLocationId: "1",
    },
  },
  otherLocation: {
    businessId: "1",
    membershipId: "2",
    permissions: allPermissions,
    locationAccess: {
      hasGlobalAccess: false,
      locations: [{ id: "2" }],
      defaultLocationId: "2",
    },
  },
  otherBusiness: {
    businessId: "2",
    membershipId: "3",
    permissions: allPermissions,
    locationAccess: {
      hasGlobalAccess: false,
      locations: [{ id: "3" }],
      defaultLocationId: "3",
    },
  },
  limited: {
    businessId: "1",
    membershipId: "1",
    permissions: ["orders.read"],
    locationAccess: {
      hasGlobalAccess: false,
      locations: [{ id: "1" }],
      defaultLocationId: "1",
    },
  },
};
const load = (() => {
  const cache = new Map();
  return function load(relative) {
    const filename = path.resolve(__dirname, "../src", relative);
    if (filename === path.resolve(__dirname, "../src/database/pool.ts"))
      return { databasePool: pool };
    if (
      filename.endsWith(
        path.join("auth", "middlewares", "authenticate.middleware.ts"),
      )
    )
      return {
        authenticate: (request, _response, next) => {
          const name = (request.get("authorization") || "").replace(
            "Bearer ",
            "",
          );
          if (!users[name]) {
            const e = new Error("No user authentication");
            e.statusCode = 401;
            e.code = "AUTHENTICATION_REQUIRED";
            throw e;
          }
          request.auth = users[name];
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
    const localRequire = (name) =>
      name.startsWith(".")
        ? load(path.resolve(path.dirname(filename), name + ".ts"))
        : require(name);
    vm.runInThisContext(`(function(require,module,exports){${compiled}\n})`, {
      filename,
    })(localRequire, module, module.exports);
    return module.exports;
  };
})();

let enrollmentClient = 0;
const api = async (method, route, body, credential = "admin") => {
  const headers = {};
  // Each fictional installation has its own client IP; keep the production limiter intact.
  if (route === "/print-agents/enroll")
    headers["X-Forwarded-For"] = `192.0.2.${++enrollmentClient}`;
  if (credential) headers.Authorization = `Bearer ${credential}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const response = await fetch(base + route, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = response.headers.get("content-type")?.includes("application/pdf")
    ? Buffer.from(await response.arrayBuffer())
    : await response.json();
  return { status: response.status, body: data, headers: response.headers };
};
const ok = (response, status = 200) => {
  assert.equal(response.status, status, JSON.stringify(response.body));
  return response.body.data;
};
const rejects = (response, status, code) => {
  assert.equal(response.status, status, JSON.stringify(response.body));
  assert.equal(response.body.code, code);
};
const customer = { kind: "CUSTOMER_DOCUMENTS" };
const area = (id) => ({ kind: "PREPARATION_AREA", preparationAreaId: id });
const profile = {
  profileId: "WINDOWS_PDF_TEST",
  physicalPaperWidthMm: 80,
  printableWidthMm: 72,
  dpi: 203,
  acceptedPdfWidthsMm: [58, 80],
};
const leaseInput = () => ({
  claimRequestId: randomUUID(),
  leaseToken: randomBytes(32).toString("base64url"),
});
const result = (outcome = "EXECUTION_FINISHED") => ({
  outcome,
  auxiliary: {
    status:
      outcome === "EXECUTION_FINISHED"
        ? "COMPLETED"
        : outcome === "FAILED_BEFORE_SEND"
          ? "NOT_STARTED"
          : "UNKNOWN",
    exitCode: outcome === "EXECUTION_FINISHED" ? 0 : null,
  },
  spooler: { status: "NOT_OBSERVED", jobId: null },
  physical: { status: "UNVERIFIED" },
  error:
    outcome === "EXECUTION_FINISHED"
      ? null
      : { code: "TEST_FAILURE", message: "Controlled test" },
  reportedAt: new Date().toISOString(),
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
        path.join(
          __dirname,
          "../src/database/migrations/083_create_remote_printing.sql",
        ),
        "utf8",
      ),
    );
    await pool.query(
      readFileSync(
        path.join(
          __dirname,
          "../src/database/migrations/084_create_print_trigger_settings.sql",
        ),
        "utf8",
      ),
    );
    await pool.query(
      "CREATE TABLE order_payment_batches (id BIGINT UNSIGNED PRIMARY KEY,business_id BIGINT UNSIGNED,order_id BIGINT UNSIGNED,sale_id BIGINT UNSIGNED,status VARCHAR(30),UNIQUE(business_id,id))",
    );
    await pool.query(
      readFileSync(
        path.join(
          __dirname,
          "../src/database/migrations/085_create_advance_payment_receipts.sql",
        ),
        "utf8",
      ),
    );
    service = load("modules/printing/services/printing.service.ts");
    schema = load("modules/printing/schemas/printing.schema.ts");
    buildPdf = load(
      "modules/orders/services/order-prebill-pdf.service.ts",
    ).buildOrderPrebillPdf;
    prepareArtifact = load(
      "modules/printing/services/printing-document.service.ts",
    );
    printingRepo = load(
      "modules/printing/repositories/printing.repository.ts",
    ).printingRepository;
    const app = express();
    app.set("trust proxy", "loopback");
    app.use(express.json());
    app.use("/api", load("modules/printing/printing.routes.ts").printingRouter);
    app.use((error, _request, response, _next) => {
      const status =
        error.name === "ZodError" ? 400 : (error.statusCode ?? 500);
      response.status(status).json({
        status: "error",
        code:
          error.name === "ZodError"
            ? "VALIDATION_ERROR"
            : (error.code ?? "TEST_INTERNAL"),
        message: error.message,
      });
    });
    server = app.listen(0, "127.0.0.1");
    await new Promise((resolve) => server.once("listening", resolve));
    base = `http://127.0.0.1:${server.address().port}/api`;
  },
  { timeout: 120000 },
);

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  if (database) await database.stop();
});

const enroll = async (user = "admin", locationId = "1") => {
  const pairing = ok(
    await api(
      "POST",
      "/print-agent-pairings",
      { locationId, name: "Test device" },
      user,
    ),
    201,
  );
  return ok(
    await api(
      "POST",
      "/print-agents/enroll",
      {
        enrollmentCode: pairing.enrollmentCode,
        installationId: randomUUID(),
        name: "Windows test",
      },
      null,
    ),
    201,
  );
};
const printer = async (agent, destinations = [customer], user = "admin") => {
  const id = randomUUID();
  ok(
    await api(
      "PUT",
      `/print-agent/printers/${id}`,
      { name: "Printer test", localQueueName: `Queue ${id}`, profile },
      agent.deviceCredential,
    ),
  );
  for (const destination of destinations)
    ok(
      await api(
        "PUT",
        "/print-destination-bindings",
        { locationId: agent.locationId, destination, printerId: id },
        user,
      ),
    );
  return id;
};
const newPrebill = async (
  width = 80,
  businessId = "1",
  locationId = "1",
  orderId = "23",
) => {
  const id = randomUUID();
  const snapshot = {
    schemaVersion: 1,
    templateVersion: 4,
    type: "PREBILL",
    id,
    issuedAt: new Date().toISOString(),
    paperWidth: width,
    business: {
      id: businessId,
      name: "Fictional",
      taxId: null,
      currencyCode: "COP",
      timezone: "America/Bogota",
    },
    location: {
      id: locationId,
      code: "TEST",
      name: "Test",
      address: null,
      phone: null,
    },
    order: {
      id: orderId,
      statusAtIssue: "OPEN",
      serviceType: "TABLE",
      tableName: "Mesa test",
      customerName: null,
    },
    logoPngBase64: null,
    items: [
      {
        orderItemId: "38",
        productName: "Agua",
        quantity: 1,
        unitPrice: "2160.00",
        taxName: "Test",
        taxRate: "8.0000",
        priceIncludesTax: true,
        lineNetTotal: "2000.000000",
        lineTaxTotal: "160.000000",
        lineTotal: "2160.00",
      },
    ],
    totals: {
      netSubtotal: "2000.000000",
      taxTotal: "160.000000",
      total: "2160.00",
    },
  };
  const pdf = await buildPdf(snapshot);
  await pool.execute("INSERT INTO order_prebills VALUES (?,?,?,?,?)", [
    id,
    businessId,
    orderId,
    JSON.stringify(snapshot),
    pdf,
  ]);
  return { source: { type: "PREBILL", orderId, prebillId: id }, pdf, snapshot };
};
let printNumber = 100;
const newKitchen = async (preparationAreaId = "1") => {
  const id = String(++printNumber),
    kitchenTicketId = preparationAreaId === "1" ? "19" : "20";
  const snapshot = {
    templateVersion: 2,
    businessId: "1",
    businessName: "Fictional",
    kitchenTicketFooter: null,
    kitchenTicketId,
    orderId: "23",
    preparationAreaId,
    preparationAreaName: preparationAreaId === "1" ? "Barra" : "Cocina",
    ticketVersion: 2,
    serviceType: "TABLE",
    restaurantTableCode: "M-01",
    restaurantTableName: "Mesa test",
    orderNotes: null,
    generatedAt: new Date().toISOString(),
    logoPngBase64: null,
    items: [
      {
        kitchenTicketItemId: "31",
        orderItemId: "38",
        productName: "Agua",
        fulfillmentMode: "READY_TO_SERVE",
        quantity: 1,
        notes: null,
        preparationStatus: "READY",
      },
    ],
  };
  await pool.execute(
    "INSERT INTO kitchen_ticket_prints VALUES (?,1,?,1,2,'MODIFICATION','Test modification',NULL,?,UTC_TIMESTAMP(3))",
    [id, kitchenTicketId, JSON.stringify(snapshot)],
  );
  return {
    source: {
      type: "KITCHEN_TICKET_PRINT",
      kitchenTicketId,
      kitchenTicketPrintId: id,
    },
    snapshot,
  };
};
const create = async (
  source,
  destination = customer,
  paperWidth = 80,
  key = randomUUID(),
  user = "admin",
) =>
  api(
    "POST",
    "/print-jobs",
    { idempotencyKey: key, source, destination, paperWidth },
    user,
  );
const claim = async (agent, input = leaseInput()) => ({
  response: await api(
    "POST",
    "/print-agent/jobs/claim",
    input,
    agent.deviceCredential,
  ),
  input,
});
const receive = async (agent, claimed) => {
  const { job, lease } = claimed.data;
  return api(
    "PUT",
    `/print-agent/jobs/${job.jobId}/receipt`,
    {
      attemptId: lease.attemptId,
      leaseToken: claimed.input.leaseToken,
      sha256: job.document.sha256,
      persistedAt: new Date().toISOString(),
    },
    agent.deviceCredential,
  );
};
const start = async (agent, claimed) =>
  api(
    "POST",
    `/print-agent/jobs/${claimed.data.job.jobId}/attempts/${claimed.data.lease.attemptId}/start`,
    { leaseToken: claimed.input.leaseToken },
    agent.deviceCredential,
  );
const report = async (agent, claimed, body = result()) =>
  api(
    "PUT",
    `/print-agent/jobs/${claimed.data.job.jobId}/attempts/${claimed.data.lease.attemptId}/result`,
    body,
    agent.deviceCredential,
  );
const claimed = async (agent) => {
  const c = await claim(agent);
  return { data: ok(c.response), input: c.input };
};

const trigger = (
  source,
  kind = "PREBILL_PRINT",
  paperWidth = 80,
  user = "admin",
) =>
  api("POST", "/print-triggers", { trigger: kind, source, paperWidth }, user);
const settings = (changes = {}) =>
  api("PUT", "/print-trigger-settings", {
    locationId: "1",
    kitchenAutoPrintEnabled: false,
    saleReceiptAutoPrintEnabled: false,
    kitchenPaperWidth: 80,
    saleReceiptPaperWidth: 80,
    ...changes,
  });

test("final cancelled kitchen version emits a single MODIFICATION document and trigger; partial cancellation state is rejected", async () => {
  const repository = load(
    "modules/kitchen-tickets/repositories/kitchen-ticket-print.repository.ts",
  );
  const a = await enroll();
  await printer(a, [area("1")]);
  ok(await settings({ kitchenAutoPrintEnabled: true }));
  await pool.query("UPDATE orders SET status='CANCELLED' WHERE id=23");
  await pool.query("UPDATE kitchen_tickets SET current_version=3 WHERE id=19");
  try {
    assert.equal(
      (
        await repository.createKitchenTicketPrint("1", "1", "19", {
          reason: "Cancellation",
          printerName: null,
        })
      ).kind,
      "ORDER_NOT_CONFIRMED",
    );
    await pool.query(
      "UPDATE kitchen_ticket_items SET preparation_status='CANCELLED' WHERE id=31",
    );
    const recorded = await repository.createKitchenTicketPrint("1", "1", "19", {
      reason: "Cancellation",
      printerName: null,
    });
    assert.equal(recorded.kind, "CREATED");
    assert.equal(recorded.print.printType, "MODIFICATION");
    assert.equal(
      recorded.print.contentSnapshot.items[0].preparationStatus,
      "CANCELLED",
    );
    assert.equal(
      (
        await repository.createKitchenTicketPrint("1", "1", "19", {
          reason: "Cancellation",
          printerName: null,
        })
      ).kind,
      "VERSION_ALREADY_PRINTED",
    );
    const source = {
      type: "KITCHEN_TICKET_PRINT",
      kitchenTicketId: "19",
      kitchenTicketPrintId: recorded.print.id,
    };
    const first = ok(await trigger(source, "KITCHEN_DOCUMENT"));
    assert.equal(first.outcome, "QUEUED");
    assert.equal(
      ok(await trigger(source, "KITCHEN_DOCUMENT")).job.jobId,
      first.job.jobId,
    );
  } finally {
    await pool.query("UPDATE orders SET status='CONFIRMED' WHERE id=23");
    await pool.query(
      "UPDATE kitchen_tickets SET current_version=2 WHERE id=19",
    );
    await pool.query(
      "UPDATE kitchen_ticket_items SET preparation_status='READY' WHERE id=31",
    );
    ok(await settings());
  }
});

test("UI trigger recovers a single initial job across concurrency, lost responses and legacy manual keys", async () => {
  const a = await enroll();
  await printer(a);
  const d = await newPrebill();
  const responses = await Promise.all(
    Array.from({ length: 6 }, () => trigger(d.source)),
  );
  const results = responses.map((r) => ok(r));
  assert.equal(results.filter((r) => r.created).length, 1);
  assert.equal(new Set(results.map((r) => r.job.jobId)).size, 1);
  assert.equal(new Set(results.map((r) => r.requestKey)).size, 1);
  const initial = results[0].job.jobId;
  ok(
    await api("POST", `/print-jobs/${initial}/cancel`, {
      reason: "Test cancellation",
    }),
  );
  const replay = ok(await trigger(d.source));
  assert.equal(replay.outcome, "EXISTING");
  assert.equal(replay.job.state, "CANCELLED");
  const manual = await newPrebill();
  const old = ok(await create(manual.source), 201).job;
  assert.equal(ok(await trigger(manual.source)).job.jobId, old.jobId);
  const [[row]] = await pool.query(
    "SELECT COUNT(*) AS total FROM print_jobs WHERE agent_id=?",
    [a.agentId],
  );
  assert.equal(row.total, 2);
  rejects(await trigger(d.source, "PAID_SALE"), 400, "VALIDATION_ERROR");
  rejects(
    await trigger(d.source, "PREBILL_PRINT", 80, "limited"),
    403,
    "FORBIDDEN",
  );
});

test("trigger settings opt in per location; screen-only/nonprinting modes never enqueue", async () => {
  const initial = ok(
    await api("GET", "/print-trigger-settings?locationId=1"),
  ).settings;
  assert.equal(initial.kitchenAutoPrintEnabled, false);
  assert.equal(initial.saleReceiptAutoPrintEnabled, false);
  const a = await enroll();
  await printer(a, [area("1")]);
  const d = await newKitchen();
  assert.equal(
    ok(await trigger(d.source, "KITCHEN_DOCUMENT")).outcome,
    "SKIPPED",
  );
  ok(await settings({ kitchenAutoPrintEnabled: true }));
  await pool.query("UPDATE orders SET kitchen_workflow_mode=NULL WHERE id=23");
  try {
    assert.equal(
      ok(await trigger(d.source, "KITCHEN_DOCUMENT")).issue.code,
      "PRINT_KITCHEN_MODE_NOT_PRINTABLE",
    );
  } finally {
    await pool.query(
      "UPDATE orders SET kitchen_workflow_mode='PRINT_AND_SCREEN' WHERE id=23",
    );
  }
  const other = ok(
    await api(
      "GET",
      "/print-trigger-settings?locationId=2",
      undefined,
      "otherLocation",
    ),
  ).settings;
  assert.equal(other.kitchenAutoPrintEnabled, false);
  rejects(
    await api("GET", "/print-trigger-settings?locationId=2"),
    403,
    "LOCATION_ACCESS_DENIED",
  );
  const j = ok(await trigger(d.source, "KITCHEN_DOCUMENT"));
  assert.equal(j.outcome, "QUEUED");
  ok(await settings());
  assert.equal(
    ok(await trigger(d.source, "KITCHEN_DOCUMENT")).job.jobId,
    j.job.jobId,
  );
});

test("trigger failures remain print-only: unassigned/inactive/incompatible printers, then safe retry without commercial writes", async () => {
  const a = await enroll();
  const p = await printer(a, []);
  const d = await newPrebill();
  ok(
    await api("DELETE", "/print-destination-bindings", {
      locationId: "1",
      destination: customer,
    }),
  );
  assert.equal(
    ok(await trigger(d.source)).issue.code,
    "PRINT_DESTINATION_UNASSIGNED",
  );
  ok(
    await api("PUT", "/print-destination-bindings", {
      locationId: "1",
      destination: customer,
      printerId: p,
    }),
  );
  await pool.query("UPDATE print_printers SET is_active=FALSE WHERE id=?", [p]);
  assert.equal(
    ok(await trigger(d.source)).issue.code,
    "PRINT_PRINTER_UNAVAILABLE",
  );
  await pool.query(
    "UPDATE print_printers SET is_active=TRUE,profile=JSON_SET(profile,'$.acceptedPdfWidthsMm',JSON_ARRAY(58)) WHERE id=?",
    [p],
  );
  assert.equal(
    ok(await trigger(d.source)).issue.code,
    "PRINT_PROFILE_MISMATCH",
  );
  await pool.query("UPDATE print_printers SET profile=? WHERE id=?", [
    JSON.stringify(profile),
    p,
  ]);
  const original = printingRepo.event;
  printingRepo.event = async (...args) => {
    if (args[2] === "JOB_CREATED") throw new Error("Controlled queue failure");
    return original(...args);
  };
  try {
    assert.equal((await trigger(d.source)).status, 500);
  } finally {
    printingRepo.event = original;
  }
  const [[commercial]] = await pool.query(
    "SELECT (SELECT COUNT(*) FROM orders) AS orders,(SELECT COUNT(*) FROM sales) AS sales",
  );
  assert.equal(commercial.orders, 3);
  assert.equal(commercial.sales, 1);
  const [[jobs]] = await pool.query(
    "SELECT COUNT(*) AS total FROM print_jobs WHERE agent_id=?",
    [a.agentId],
  );
  assert.equal(jobs.total, 0);
  const recovered = ok(await trigger(d.source));
  assert.equal(recovered.outcome, "QUEUED");
  assert.equal(ok(await trigger(d.source)).job.jobId, recovered.job.jobId);
});

test("kitchen trigger routes original INITIAL/MODIFICATION snapshots, refuses stale versions and explicit documentary copies", async () => {
  ok(await settings({ kitchenAutoPrintEnabled: true }));
  const a = await enroll();
  const p = await printer(a, [customer, area("1")]);
  const p2 = await printer(a, [area("2")]);
  const barra = await newKitchen("1"),
    cocina = await newKitchen("2");
  const one = ok(await trigger(barra.source, "KITCHEN_DOCUMENT"));
  const two = ok(await trigger(cocina.source, "KITCHEN_DOCUMENT"));
  assert.equal(one.job.printerId, p);
  assert.equal(two.job.printerId, p2);
  assert.deepEqual(two.job.destination, area("2"));
  const precuenta = ok(await trigger((await newPrebill()).source));
  assert.equal(precuenta.job.printerId, p);
  const claims = await Promise.all([claim(a), claim(a), claim(a)]);
  assert.equal(claims.filter((c) => ok(c.response).job !== null).length, 2);
  const stale = await newKitchen();
  await pool.query(
    "UPDATE kitchen_ticket_prints SET ticket_version=1 WHERE id=?",
    [stale.source.kitchenTicketPrintId],
  );
  assert.equal(
    ok(await trigger(stale.source, "KITCHEN_DOCUMENT")).issue.code,
    "PRINT_KITCHEN_VERSION_STALE",
  );
  await pool.query(
    "UPDATE kitchen_ticket_prints SET print_type='REPRINT' WHERE id=?",
    [stale.source.kitchenTicketPrintId],
  );
  assert.equal(
    ok(await trigger(stale.source, "KITCHEN_DOCUMENT")).issue.code,
    "PRINT_TRIGGER_REPRINT_REQUIRED",
  );
  const cancelled = await newKitchen();
  cancelled.snapshot.items[0].preparationStatus = "CANCELLED";
  await pool.query(
    "UPDATE kitchen_ticket_prints SET content_snapshot=? WHERE id=?",
    [JSON.stringify(cancelled.snapshot), cancelled.source.kitchenTicketPrintId],
  );
  assert.equal(
    ok(await trigger(cancelled.source, "KITCHEN_DOCUMENT")).outcome,
    "QUEUED",
  );
  ok(await settings());
});

test("paid-sale trigger requires persisted completed sale, full payment and closed consumed order; never prints pending/refused payment", async () => {
  const a = await enroll();
  await printer(a);
  const d = await newPrebill(),
    id = randomUUID();
  const snapshot = {
    ...d.snapshot,
    id,
    type: "SALE_RECEIPT",
    templateVersion: 2,
    order: { ...d.snapshot.order, statusAtIssue: "CLOSED" },
    sale: { id: "17", soldAt: new Date().toISOString(), soldBy: "Test" },
    totals: {
      ...d.snapshot.totals,
      discountTotal: "0",
      tipTotal: "0",
      paidTotal: "2160",
      changeTotal: "0",
    },
    payments: [],
  };
  await pool.execute("INSERT INTO sale_receipts VALUES (?,1,17,?,?)", [
    id,
    JSON.stringify(snapshot),
    d.pdf,
  ]);
  const source = { type: "SALE_RECEIPT", saleId: "17", receiptId: id };
  assert.equal(ok(await trigger(source, "PAID_SALE")).outcome, "SKIPPED");
  ok(await settings({ saleReceiptAutoPrintEnabled: true }));
  assert.equal(
    ok(await trigger(source, "PAID_SALE")).issue.code,
    "PRINT_SALE_NOT_PAID",
  );
  await pool.query(
    "UPDATE orders SET status='CLOSED',payment_status='CONSUMED' WHERE id=23",
  );
  try {
    await pool.query("UPDATE sales SET paid_total=1000 WHERE id=17");
    assert.equal(
      ok(await trigger(source, "PAID_SALE")).issue.code,
      "PRINT_SALE_NOT_PAID",
    );
    await pool.query(
      "UPDATE sales SET paid_total=2160,status='VOIDED' WHERE id=17",
    );
    assert.equal(
      ok(await trigger(source, "PAID_SALE")).issue.code,
      "PRINT_SALE_NOT_PAID",
    );
    await pool.query("UPDATE sales SET status='COMPLETED' WHERE id=17");
    const receipt = ok(await trigger(source, "PAID_SALE"));
    assert.equal(receipt.outcome, "QUEUED");
    assert.equal(
      ok(await trigger(source, "PAID_SALE")).job.jobId,
      receipt.job.jobId,
    );
    const copy = await newPrebill(58),
      otherId = randomUUID();
    const narrow = { ...snapshot, id: otherId, paperWidth: 58 };
    await pool.execute("INSERT INTO sale_receipts VALUES (?,1,17,?,?)", [
      otherId,
      JSON.stringify(narrow),
      copy.pdf,
    ]);
    assert.equal(
      ok(
        await trigger(
          { type: "SALE_RECEIPT", saleId: "17", receiptId: otherId },
          "PAID_SALE",
          58,
        ),
      ).issue.code,
      "PRINT_TRIGGER_WIDTH_MISMATCH",
    );
  } finally {
    await pool.query(
      "UPDATE orders SET status='CONFIRMED',payment_status='VERIFIED' WHERE id=23",
    );
    await pool.query(
      "UPDATE sales SET status='COMPLETED',paid_total=2160 WHERE id=17",
    );
    ok(await settings());
  }
});

const deviceBinding = (agent, destination, printerId, expectedPrinterId) =>
  api(
    "PUT",
    "/print-agent/destination-bindings",
    { destination, printerId, expectedPrinterId },
    agent.deviceCredential,
  );

test("device destination assignment: own printers, shared destinations, optimistic concurrency and safe replay", async () => {
  const a = await enroll();
  const p = await printer(a, []),
    q = await printer(a, []);
  for (const destination of [customer, area("1")])
    ok(
      await api("DELETE", "/print-destination-bindings", {
        locationId: "1",
        destination,
      }),
    );
  const first = ok(await deviceBinding(a, customer, p, null));
  assert.deepEqual(first, {
    changed: true,
    businessId: "1",
    locationId: "1",
    destination: customer,
    printerId: p,
  });
  assert.equal(ok(await deviceBinding(a, customer, p, null)).changed, false);
  assert.equal(ok(await deviceBinding(a, area("1"), p, null)).changed, true);
  rejects(
    await deviceBinding(a, customer, q, null),
    409,
    "PRINT_DESTINATION_BINDING_CONFLICT",
  );
  assert.equal(ok(await deviceBinding(a, customer, q, p)).changed, true);
  assert.equal(ok(await deviceBinding(a, customer, null, q)).changed, true);
  assert.equal(ok(await deviceBinding(a, customer, null, q)).changed, false);
  const [[events]] = await pool.query(
    "SELECT COUNT(*) AS total FROM print_events WHERE agent_id=? AND event_type='AGENT_DESTINATION_CONFIGURED'",
    [a.agentId],
  );
  assert.equal(events.total, 4);
  const [[jobs]] = await pool.query(
    "SELECT COUNT(*) AS total FROM print_jobs WHERE agent_id=?",
    [a.agentId],
  );
  assert.equal(jobs.total, 0);
});

test("device destination assignment rejects cross-scope printers, inactive areas and user tokens", async () => {
  const a = await enroll(),
    b = await enroll(),
    other = await enroll("otherLocation", "2");
  const p = await printer(a, []),
    foreign = await printer(b, []),
    remote = await printer(other, [], "otherLocation");
  rejects(
    await deviceBinding(a, customer, foreign, null),
    404,
    "PRINT_PRINTER_NOT_FOUND",
  );
  rejects(
    await deviceBinding(a, customer, remote, null),
    404,
    "PRINT_PRINTER_NOT_FOUND",
  );
  rejects(
    await deviceBinding(a, area("3"), p, null),
    409,
    "PRINT_DESTINATION_UNAVAILABLE",
  );
  rejects(
    await deviceBinding(a, area("4"), p, null),
    409,
    "PRINT_DESTINATION_UNAVAILABLE",
  );
  rejects(
    await api(
      "PUT",
      "/print-agent/destination-bindings",
      { destination: customer, printerId: p, expectedPrinterId: null },
      "admin",
    ),
    401,
    "PRINT_AGENT_CREDENTIAL_INVALID",
  );
  rejects(
    await api(
      "PUT",
      "/print-agent/destination-bindings",
      {
        destination: customer,
        printerId: p,
        expectedPrinterId: null,
        locationId: "2",
      },
      a.deviceCredential,
    ),
    400,
    "VALIDATION_ERROR",
  );
  rejects(
    await api(
      "PUT",
      "/print-agent/destination-bindings",
      { destination: customer, printerId: p },
      a.deviceCredential,
    ),
    400,
    "VALIDATION_ERROR",
  );
  await pool.query("UPDATE print_printers SET is_active=FALSE WHERE id=?", [p]);
  rejects(
    await deviceBinding(a, customer, p, null),
    409,
    "PRINT_PRINTER_UNAVAILABLE",
  );
  ok(
    await api("POST", `/print-agents/${a.agentId}/revoke`, { locationId: "1" }),
  );
  rejects(
    await deviceBinding(a, customer, null, null),
    401,
    "PRINT_AGENT_CREDENTIAL_INVALID",
  );
});

test("competing agents cannot overwrite or remove another agent destination", async () => {
  const a = await enroll(),
    b = await enroll();
  const p = await printer(a, []),
    q = await printer(b, []);
  ok(
    await api("DELETE", "/print-destination-bindings", {
      locationId: "1",
      destination: area("2"),
    }),
  );
  const responses = await Promise.all([
    deviceBinding(a, area("2"), p, null),
    deviceBinding(b, area("2"), q, null),
  ]);
  assert.deepEqual(responses.map((r) => r.status).sort(), [200, 409]);
  const winner =
    responses[0].status === 200
      ? { a, printer: p, loser: b }
      : { a: b, printer: q, loser: a };
  rejects(
    await deviceBinding(winner.loser, area("2"), null, winner.printer),
    409,
    "PRINT_DESTINATION_OWNER_CONFLICT",
  );
  const context = ok(
    await api(
      "GET",
      "/print-agent/context",
      undefined,
      winner.a.deviceCredential,
    ),
  );
  assert.equal(
    context.bindings.find((x) => x.destination.preparationAreaId === "2")
      .printerId,
    winner.printer,
  );
});

test("device configuration respects pending and active printer locks and rolls audit failure back", async () => {
  const a = await enroll();
  const p = await printer(a, [customer]),
    q = await printer(a, []);
  ok(await create((await newPrebill()).source), 201);
  assert.equal(ok(await deviceBinding(a, customer, p, null)).changed, false);
  rejects(
    await deviceBinding(a, customer, null, p),
    409,
    "PRINT_PRINTER_PENDING_JOBS",
  );
  rejects(
    await deviceBinding(a, customer, q, p),
    409,
    "PRINT_PRINTER_PENDING_JOBS",
  );
  ok(
    await api("DELETE", "/print-destination-bindings", {
      locationId: "1",
      destination: area("1"),
    }),
  );
  rejects(
    await deviceBinding(a, area("1"), p, null),
    409,
    "PRINT_PRINTER_PENDING_JOBS",
  );
  const c = await claimed(a);
  rejects(await deviceBinding(a, customer, null, p), 409, "PRINT_PRINTER_BUSY");
  ok(await receive(a, c));
  ok(await start(a, c));
  ok(await report(a, c, result("OUTCOME_UNKNOWN")));
  rejects(await deviceBinding(a, customer, q, p), 409, "PRINT_PRINTER_BUSY");
  ok(
    await api("POST", `/print-jobs/${c.data.job.jobId}/resolve`, {
      decision: "CONFIRM_NOT_PRINTED",
      executionStopped: true,
      reason: "Stopped test execution",
    }),
  );
  const original = printingRepo.event;
  printingRepo.event = async (...args) => {
    if (args[2] === "AGENT_DESTINATION_CONFIGURED")
      throw new Error("Controlled binding audit failure");
    return original(...args);
  };
  try {
    assert.equal((await deviceBinding(a, customer, q, p)).status, 500);
  } finally {
    printingRepo.event = original;
  }
  const context = ok(
    await api("GET", "/print-agent/context", undefined, a.deviceCredential),
  );
  assert.equal(
    context.bindings.find((x) => x.destination.kind === "CUSTOMER_DOCUMENTS")
      .printerId,
    p,
  );
  assert.equal(ok(await deviceBinding(a, customer, q, p)).changed, true);
});

test("inactive area does not block another printer and failed routing cannot be retried until repaired", async () => {
  const a = await enroll();
  await printer(a, [area("1")]);
  await printer(a, [area("2")]);
  const barra = ok(
    await create((await newKitchen("1")).source, area("1")),
    201,
  ).job;
  const cocina = ok(
    await create((await newKitchen("2")).source, area("2")),
    201,
  ).job;
  await pool.query("UPDATE preparation_areas SET is_active=FALSE WHERE id=1");
  try {
    const c = await claimed(a);
    assert.equal(c.data.job.jobId, cocina.jobId);
    assert.equal(
      ok(await api("GET", `/print-jobs/${barra.jobId}`)).job.state,
      "FAILED_BEFORE_SEND",
    );
    rejects(
      await api("POST", `/print-jobs/${barra.jobId}/retry`, {
        reason: "Repair",
      }),
      409,
      "PRINT_DESTINATION_UNAVAILABLE",
    );
  } finally {
    await pool.query("UPDATE preparation_areas SET is_active=TRUE WHERE id=1");
  }
});

test("late report preserves manual paper decision and cannot release the following job", async () => {
  const a = await enroll();
  const p = await printer(a);
  ok(await create((await newPrebill()).source), 201);
  const first = await claimed(a);
  ok(await receive(a, first));
  ok(await start(a, first));
  ok(
    await api(
      "POST",
      `/print-jobs/${first.data.job.jobId}/physical-confirmations`,
      {
        confirmed: true,
        method: "MANUAL",
        executionStopped: true,
        notes: "Paper checked and helper stopped",
      },
    ),
  );
  ok(await create((await newPrebill()).source), 201);
  const second = await claimed(a);
  const late = ok(await report(a, first));
  assert.equal(late.job.state, "PHYSICALLY_CONFIRMED");
  const [[row]] = await pool.query(
    "SELECT active_job_id FROM print_printers WHERE id=?",
    [p],
  );
  assert.equal(row.active_job_id, second.data.job.jobId);
});

test("receipt uses exact stored PDF; changed profile cannot silently change physical copies", async () => {
  const a = await enroll();
  const p = await printer(a);
  const prebill = await newPrebill();
  const id = randomUUID();
  const snapshot = {
    ...prebill.snapshot,
    id,
    type: "SALE_RECEIPT",
    templateVersion: 2,
    order: { ...prebill.snapshot.order, statusAtIssue: "CLOSED" },
    sale: { id: "17", soldAt: new Date().toISOString(), soldBy: "Test" },
    totals: {
      ...prebill.snapshot.totals,
      discountTotal: "0",
      tipTotal: "0",
      paidTotal: "2160",
      changeTotal: "0",
    },
    payments: [],
  };
  await pool.execute("INSERT INTO sale_receipts VALUES (?,1,17,?,?)", [
    id,
    JSON.stringify(snapshot),
    prebill.pdf,
  ]);
  const j = ok(
    await create({ type: "SALE_RECEIPT", saleId: "17", receiptId: id }),
    201,
  ).job;
  const download = await api(
    "GET",
    `/print-agent/jobs/${j.jobId}/document`,
    undefined,
    a.deviceCredential,
  );
  assert.equal(download.status, 200);
  assert.deepEqual(download.body, prebill.pdf);
  const c = await claimed(a);
  ok(await receive(a, c));
  ok(await start(a, c));
  ok(await report(a, c));
  const execution = c.data.job.execution;
  ok(
    await api(
      "PUT",
      `/print-agent/printers/${p}`,
      {
        name: "Updated",
        localQueueName: "Changed queue",
        profile: { ...profile, profileId: "DIFFERENT" },
      },
      a.deviceCredential,
    ),
  );
  assert.deepEqual(
    ok(await api("GET", `/print-jobs/${j.jobId}`)).job.execution,
    execution,
  );
  rejects(
    await api("POST", `/print-jobs/${j.jobId}/reprints`, {
      idempotencyKey: randomUUID(),
      reason: "Copy",
    }),
    409,
    "PRINT_PROFILE_MISMATCH",
  );
});

test("event failure rolls back reservation, attempt and printer lock together", async () => {
  const a = await enroll();
  const p = await printer(a);
  const j = ok(await create((await newPrebill()).source), 201).job;
  const original = printingRepo.event;
  printingRepo.event = async (...args) => {
    if (args[2] === "JOB_RESERVED") throw new Error("Controlled audit failure");
    return original(...args);
  };
  try {
    assert.equal((await claim(a)).response.status, 500);
  } finally {
    printingRepo.event = original;
  }
  assert.equal(
    ok(await api("GET", `/print-jobs/${j.jobId}`)).job.state,
    "QUEUED",
  );
  const [[row]] = await pool.query(
    "SELECT active_job_id FROM print_printers WHERE id=?",
    [p],
  );
  assert.equal(row.active_job_id, null);
  const [[attempts]] = await pool.query(
    "SELECT COUNT(*) AS total FROM print_attempts WHERE job_id=?",
    [j.jobId],
  );
  assert.equal(attempts.total, 0);
  assert.equal((await claimed(a)).data.job.jobId, j.jobId);
});

test("migration adds independent tables and grants print permissions without changing commercial tables", async () => {
  const [migrations] = await pool.query(
    "SELECT migration_number FROM schema_migrations",
  );
  assert.deepEqual(
    migrations.map((x) => x.migration_number).sort(),
    [83, 84, 85],
  );
  const [permissions] = await pool.query(
    "SELECT p.code FROM role_permissions rp JOIN permissions p ON p.id=rp.permission_id JOIN roles r ON r.id=rp.role_id WHERE r.code='ADMIN'",
  );
  assert.equal(permissions.length, 6);
  assert.equal(
    (await pool.query("SELECT COUNT(*) AS total FROM orders"))[0][0].total,
    3,
  );
});

test("one-use enrollment, expiry, no user tokens on device endpoints, credential hash only and revocation", async () => {
  rejects(
    await api(
      "POST",
      "/print-agent-pairings",
      { locationId: "1", name: "test" },
      "limited",
    ),
    403,
    "FORBIDDEN",
  );
  rejects(
    await api("POST", "/print-agent-pairings", {
      locationId: "2",
      name: "test",
    }),
    403,
    "LOCATION_ACCESS_DENIED",
  );
  const pair = ok(
    await api("POST", "/print-agent-pairings", {
      locationId: "1",
      name: "test",
    }),
    201,
  );
  const input = {
    enrollmentCode: pair.enrollmentCode,
    installationId: randomUUID(),
    name: "Device",
  };
  const responses = await Promise.all([
    api("POST", "/print-agents/enroll", input, null),
    api("POST", "/print-agents/enroll", input, null),
  ]);
  assert.deepEqual(responses.map((r) => r.status).sort(), [201, 409]);
  const a = responses.find((r) => r.status === 201).body.data;
  const [[stored]] = await pool.query(
    "SELECT credential_hash FROM print_agents WHERE id=?",
    [a.agentId],
  );
  assert.equal(
    stored.credential_hash,
    createHash("sha256").update(a.deviceCredential).digest("hex"),
  );
  assert.notEqual(stored.credential_hash, a.deviceCredential);
  rejects(
    await api("GET", "/print-agent/context", undefined, "admin"),
    401,
    "PRINT_AGENT_CREDENTIAL_INVALID",
  );
  const context = ok(
    await api("GET", "/print-agent/context", undefined, a.deviceCredential),
  );
  assert.deepEqual(
    context.destinations
      .filter((d) => d.kind === "PREPARATION_AREA")
      .map((d) => d.preparationAreaId),
    ["1", "2"],
  );
  assert.ok(!JSON.stringify(context).includes(stored.credential_hash));
  ok(
    await api("POST", `/print-agents/${a.agentId}/revoke`, { locationId: "1" }),
  );
  rejects(
    await api("GET", "/print-agent/context", undefined, a.deviceCredential),
    401,
    "PRINT_AGENT_CREDENTIAL_INVALID",
  );
  const expired = ok(
    await api("POST", "/print-agent-pairings", {
      locationId: "1",
      name: "Expired",
    }),
    201,
  );
  await pool.query(
    "UPDATE print_agent_pairings SET expires_at=UTC_TIMESTAMP(3)-INTERVAL 1 SECOND WHERE id=?",
    [expired.pairingId],
  );
  rejects(
    await api(
      "POST",
      "/print-agents/enroll",
      {
        ...input,
        enrollmentCode: expired.enrollmentCode,
        installationId: randomUUID(),
      },
      null,
    ),
    410,
    "PAIRING_EXPIRED",
  );
});

test("multiple printers/areas, shared Caja-Barra, foreign ownership and no fallback for unassigned Cocina", async () => {
  const a = await enroll(),
    b = await enroll();
  const p = await printer(a, [customer, area("1")]);
  const p2 = await printer(a, [area("2")]);
  assert.notEqual(p, p2);
  const context = ok(
    await api("GET", "/print-agent/context", undefined, a.deviceCredential),
  );
  assert.equal(context.printers.length, 2);
  assert.equal(
    context.bindings.find((b) => b.destination.kind === "CUSTOMER_DOCUMENTS")
      .printerId,
    p,
  );
  assert.equal(
    context.bindings.find((b) => b.destination.preparationAreaId === "1")
      .printerId,
    p,
  );
  rejects(
    await api(
      "PUT",
      `/print-agent/printers/${p}`,
      { name: "Steal", localQueueName: "Other", profile },
      b.deviceCredential,
    ),
    409,
    "PRINT_PRINTER_OWNER_CONFLICT",
  );
  rejects(
    await api("PUT", "/print-destination-bindings", {
      locationId: "1",
      destination: area("3"),
      printerId: p,
    }),
    409,
    "PRINT_DESTINATION_UNAVAILABLE",
  );
  ok(
    await api("DELETE", "/print-destination-bindings", {
      locationId: "1",
      destination: area("2"),
    }),
  );
  const kitchen = await newKitchen("2");
  rejects(
    await create(kitchen.source, area("2")),
    409,
    "PRINT_DESTINATION_UNASSIGNED",
  );
});

test("prebill exact bytes/hash, concurrent idempotent creation, lost-response recovery and no double job", async () => {
  const a = await enroll();
  await printer(a);
  const d = await newPrebill(),
    key = randomUUID();
  const pair = await Promise.all([
    create(d.source, customer, 80, key),
    create(d.source, customer, 80, key),
  ]);
  assert.deepEqual(pair.map((r) => r.status).sort(), [200, 201]);
  const j = pair[0].body.data.job;
  assert.equal(j.jobId, pair[1].body.data.job.jobId);
  rejects(
    await create(d.source, customer, 58, key),
    409,
    "PRINT_JOB_KEY_CONFLICT",
  );
  rejects(await create(d.source), 409, "PRINT_JOB_REPRINT_REQUIRED");
  const pdf = await api(
    "GET",
    j.document.downloadPath.replace("/api", ""),
    undefined,
    a.deviceCredential,
  );
  assert.equal(pdf.status, 200);
  assert.deepEqual(pdf.body, d.pdf);
  assert.equal(
    j.document.sha256,
    createHash("sha256").update(pdf.body).digest("hex"),
  );
  assert.equal(j.document.byteLength, pdf.body.length);
  assert.equal(pdf.headers.get("x-content-sha256"), j.document.sha256);
  const counts = (
    await pool.query(
      "SELECT (SELECT COUNT(*) FROM orders) AS orders,(SELECT COUNT(*) FROM sales) AS sales",
    )
  )[0][0];
  assert.deepEqual(counts, { orders: 3, sales: 1 });
});

test("document/area/tenant/location/width validation and strict source contract", async () => {
  const a = await enroll();
  await printer(a, [customer, area("1")]);
  const d = await newPrebill(80, "1", "2", "24");
  rejects(await create(d.source), 403, "LOCATION_ACCESS_DENIED");
  const foreign = await newPrebill(80, "2", "3", "25");
  rejects(await create(foreign.source), 404, "PRINT_SOURCE_NOT_FOUND");
  const kitchen = await newKitchen();
  rejects(
    await create(kitchen.source, area("2")),
    409,
    "PRINT_SOURCE_DESTINATION_MISMATCH",
  );
  rejects(
    await create(kitchen.source, customer),
    409,
    "PRINT_SOURCE_DESTINATION_MISMATCH",
  );
  const normal = await newPrebill();
  rejects(
    await create(normal.source, customer, 58),
    409,
    "PRINT_PROFILE_MISMATCH",
  );
  rejects(
    await api("POST", "/print-jobs", {
      idempotencyKey: randomUUID(),
      source: { ...normal.source, url: "http://example.invalid" },
      destination: customer,
    }),
    400,
    "VALIDATION_ERROR",
  );
});

test("concurrent claims serialize by printer, while a different printer proceeds", async () => {
  const a = await enroll();
  const p = await printer(a, [customer, area("1")]);
  await printer(a, [area("2")]);
  const d = await newPrebill(),
    bar = await newKitchen(),
    kitchen = await newKitchen("2");
  const jobs = [
    ok(await create(d.source), 201).job,
    ok(await create(bar.source, area("1")), 201).job,
    ok(await create(kitchen.source, area("2")), 201).job,
  ];
  const claims = await Promise.all([claim(a), claim(a), claim(a)]);
  for (const c of claims) ok(c.response);
  const actual = claims.filter((c) => c.response.body.data.job !== null);
  assert.equal(actual.length, 2);
  assert.equal(
    new Set(actual.map((c) => c.response.body.data.job.printerId)).size,
    2,
  );
  const one = actual.find((c) => c.response.body.data.job.printerId === p);
  const replay = ok(
    await api("POST", "/print-agent/jobs/claim", one.input, a.deviceCredential),
  );
  assert.equal(replay.job.jobId, one.response.body.data.job.jobId);
  const other = await enroll();
  rejects(
    await api(
      "GET",
      `/print-agent/jobs/${jobs[0].jobId}`,
      undefined,
      other.deviceCredential,
    ),
    404,
    "PRINT_JOB_NOT_FOUND",
  );
  const [[row]] = await pool.query(
    "SELECT COUNT(*) AS total FROM print_attempts WHERE job_id IN (?,?,?)",
    jobs.map((j) => j.jobId),
  );
  assert.equal(row.total, 2);
});

test("receipt/hash required before dispatch, replayed start is identifiable, finished auxiliary is NOT physical confirmation", async () => {
  const a = await enroll();
  await printer(a);
  const d = await newPrebill();
  ok(await create(d.source), 201);
  const c = await claimed(a);
  rejects(await start(a, c), 409, "PRINT_DOCUMENT_NOT_PERSISTED");
  rejects(
    await api(
      "PUT",
      `/print-agent/jobs/${c.data.job.jobId}/receipt`,
      {
        attemptId: c.data.lease.attemptId,
        leaseToken: c.input.leaseToken,
        sha256: "f".repeat(64),
        persistedAt: new Date().toISOString(),
      },
      a.deviceCredential,
    ),
    409,
    "PRINT_DOCUMENT_HASH_MISMATCH",
  );
  ok(await receive(a, c));
  assert.equal(ok(await start(a, c)).replayed, false);
  assert.equal(ok(await start(a, c)).replayed, true);
  const body = result();
  const first = ok(await report(a, c, body));
  assert.equal(first.job.state, "EXECUTION_FINISHED");
  assert.equal(first.job.physicallyConfirmedAt, null);
  assert.equal(ok(await report(a, c, body)).replayed, true);
  rejects(
    await report(a, c, result("OUTCOME_UNKNOWN")),
    409,
    "PRINT_JOB_RESULT_CONFLICT",
  );
  const confirmed = ok(
    await api(
      "POST",
      `/print-jobs/${c.data.job.jobId}/physical-confirmations`,
      {
        confirmed: true,
        method: "MANUAL",
        executionStopped: true,
        notes: "Papel visto",
      },
    ),
  );
  assert.equal(confirmed.job.state, "PHYSICALLY_CONFIRMED");
  assert.equal(
    (await api("GET", `/print-jobs/${c.data.job.jobId}`)).body.data.attempts
      .length,
    1,
  );
});

test("lease expiration before dispatch can requeue; stale worker cannot renew/start/send a result", async () => {
  const a = await enroll();
  await printer(a);
  const d = await newPrebill();
  ok(await create(d.source), 201);
  const c = await claimed(a);
  ok(await receive(a, c));
  await pool.query(
    "UPDATE print_attempts SET lease_expires_at=UTC_TIMESTAMP(3)-INTERVAL 1 SECOND WHERE id=?",
    [c.data.lease.attemptId],
  );
  const next = await claimed(a);
  assert.equal(next.data.job.jobId, c.data.job.jobId);
  assert.notEqual(next.data.lease.attemptId, c.data.lease.attemptId);
  rejects(await start(a, c), 409, "PRINT_JOB_LEASE_INVALID");
  rejects(
    await report(a, c, result("FAILED_BEFORE_SEND")),
    409,
    "PRINT_JOB_STATE_CONFLICT",
  );
  ok(await receive(a, next));
  ok(await start(a, next));
});

test("lease expiry after authorization is uncertain and blocks its printer; manual stopped-execution resolution is required", async () => {
  const a = await enroll();
  await printer(a);
  const first = await newPrebill(),
    second = await newPrebill();
  ok(await create(first.source), 201);
  ok(await create(second.source), 201);
  const c = await claimed(a);
  ok(await receive(a, c));
  ok(await start(a, c));
  await pool.query(
    "UPDATE print_attempts SET lease_expires_at=UTC_TIMESTAMP(3)-INTERVAL 1 SECOND WHERE id=?",
    [c.data.lease.attemptId],
  );
  assert.equal(ok((await claim(a)).response).job, null);
  assert.equal(
    ok(
      await api(
        "GET",
        `/print-agent/jobs/${c.data.job.jobId}`,
        undefined,
        a.deviceCredential,
      ),
    ).job.state,
    "OUTCOME_UNKNOWN",
  );
  rejects(
    await api("POST", `/print-jobs/${c.data.job.jobId}/retry`, {
      reason: "retry",
    }),
    409,
    "PRINT_JOB_STATE_CONFLICT",
  );
  rejects(
    await api("POST", `/print-jobs/${c.data.job.jobId}/reprints`, {
      idempotencyKey: randomUUID(),
      reason: "copy",
    }),
    409,
    "PRINT_JOB_STATE_CONFLICT",
  );
  rejects(
    await api("POST", `/print-jobs/${c.data.job.jobId}/resolve`, {
      decision: "CONFIRM_NOT_PRINTED",
      executionStopped: false,
      reason: "not printed",
    }),
    400,
    "VALIDATION_ERROR",
  );
  ok(
    await api("POST", `/print-jobs/${c.data.job.jobId}/resolve`, {
      decision: "CONFIRM_NOT_PRINTED",
      executionStopped: true,
      reason: "Auxiliar detenido y papel comprobado",
    }),
  );
  assert.ok((await claimed(a)).data.job);
});

test("pre-send failures require explicit retry; cancellation fences stale claims; physical reprint preserves bytes and is idempotent", async () => {
  const a = await enroll();
  await printer(a);
  const d = await newPrebill();
  const job = ok(await create(d.source), 201).job;
  const c = await claimed(a);
  ok(await report(a, c, result("FAILED_BEFORE_SEND")));
  assert.equal(ok((await claim(a)).response).job, null);
  ok(
    await api("POST", `/print-jobs/${job.jobId}/retry`, {
      reason: "Fallo previo corregido",
    }),
  );
  const retry = await claimed(a);
  ok(await receive(a, retry));
  ok(await start(a, retry));
  ok(await report(a, retry));
  const input = { idempotencyKey: randomUUID(), reason: "Copia solicitada" };
  const copies = await Promise.all([
    api("POST", `/print-jobs/${job.jobId}/reprints`, input),
    api("POST", `/print-jobs/${job.jobId}/reprints`, input),
  ]);
  assert.deepEqual(copies.map((c) => c.status).sort(), [200, 201]);
  const copy = copies[0].body.data.job;
  assert.equal(copy.originalJobId, job.jobId);
  assert.equal(copy.document.sha256, job.document.sha256);
  assert.equal(copy.document.artifactId, job.document.artifactId);
  const reservation = await claimed(a);
  ok(
    await api("POST", `/print-jobs/${copy.jobId}/cancel`, {
      reason: "No se necesita",
    }),
  );
  rejects(await start(a, reservation), 409, "PRINT_JOB_LEASE_INVALID");
});

test("kitchen artifact is frozen once; later template/source changes cannot affect download or reprint", async () => {
  const a = await enroll();
  await printer(a, [area("1")]);
  const d = await newKitchen();
  const j = ok(await create(d.source, area("1")), 201).job;
  const first = await api(
    "GET",
    j.document.downloadPath.replace("/api", ""),
    undefined,
    a.deviceCredential,
  );
  assert.equal(first.status, 200);
  assert.ok(first.body.subarray(0, 5).equals(Buffer.from("%PDF-")));
  await pool.query(
    "UPDATE kitchen_ticket_prints SET content_snapshot=JSON_SET(content_snapshot,'$.businessName','Changed later') WHERE id=?",
    [d.source.kitchenTicketPrintId],
  );
  const second = await api(
    "GET",
    j.document.downloadPath.replace("/api", ""),
    undefined,
    a.deviceCredential,
  );
  assert.deepEqual(first.body, second.body);
  const [[count]] = await pool.query(
    "SELECT COUNT(*) AS total FROM print_attempts WHERE job_id=?",
    [j.jobId],
  );
  assert.equal(count.total, 0);
  assert.equal(j.destination.preparationAreaId, "1");
});

test("revocation, deactivated location, profile changes, and integrity corruption stop dispatch", async () => {
  const a = await enroll(),
    p = await printer(a);
  const d = await newPrebill();
  const j = ok(await create(d.source), 201).job;
  rejects(
    await api(
      "PUT",
      `/print-agent/printers/${p}`,
      { name: "Changed", localQueueName: "Changed", profile },
      a.deviceCredential,
    ),
    409,
    "PRINT_PRINTER_PENDING_JOBS",
  );
  const c = await claimed(a);
  ok(await receive(a, c));
  await pool.query(
    "UPDATE print_artifacts SET pdf_content=CONCAT(pdf_content,'changed') WHERE id=?",
    [j.document.artifactId],
  );
  rejects(
    await api(
      "GET",
      j.document.downloadPath.replace("/api", ""),
      undefined,
      a.deviceCredential,
    ),
    500,
    "PRINT_ARTIFACT_INTEGRITY_ERROR",
  );
  ok(
    await api("POST", `/print-agents/${a.agentId}/revoke`, { locationId: "1" }),
  );
  rejects(await start(a, c), 401, "PRINT_AGENT_CREDENTIAL_INVALID");
  const b = await enroll();
  await pool.query("UPDATE business_locations SET is_active=FALSE WHERE id=1");
  try {
    rejects(
      await api("GET", "/print-agent/context", undefined, b.deviceCredential),
      403,
      "PRINT_LOCATION_UNAVAILABLE",
    );
  } finally {
    await pool.query("UPDATE business_locations SET is_active=TRUE WHERE id=1");
  }
});

test("strict result validation never equates zero exit code to observed spooler or paper", () => {
  assert.equal(schema.reportResultSchema.safeParse(result()).success, true);
  assert.equal(
    schema.reportResultSchema.safeParse({
      ...result(),
      physical: { status: "CONFIRMED" },
    }).success,
    false,
  );
  assert.equal(
    schema.reportResultSchema.safeParse({
      ...result(),
      auxiliary: { status: "FAILED", exitCode: 1 },
    }).success,
    false,
  );
  assert.equal(
    schema.reportResultSchema.safeParse({
      ...result(),
      spooler: { status: "NOT_OBSERVED", jobId: "fake" },
    }).success,
    false,
  );
  assert.equal(
    schema.claimPrintJobSchema.safeParse({
      claimRequestId: randomUUID(),
      leaseToken: "short",
    }).success,
    false,
  );
  assert.equal(
    service.printRequestHash({ a: 1, b: { x: 2, y: 3 } }),
    service.printRequestHash({ b: { y: 3, x: 2 }, a: 1 }),
  );
});
