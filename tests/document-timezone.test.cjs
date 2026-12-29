// Real PDFs with fictional dates and products. No database, agent or physical printing.
const assert = require("node:assert/strict");
const { test } = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { inflateSync } = require("node:zlib");
const ts = require("typescript");
const cache = new Map();
function load(relative) {
  const filename = path.resolve("src", relative);
  if (cache.has(filename)) return cache.get(filename).exports;
  const module = { exports: {} };
  cache.set(filename, module);
  const js = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
      esModuleInterop: true,
    },
  }).outputText;
  vm.runInThisContext("(function(require,module,exports){" + js + "\n})", {
    filename,
  })(
    (name) =>
      name.startsWith(".")
        ? load(
            path.relative(
              "src",
              path.resolve(path.dirname(filename), name + ".ts"),
            ),
          )
        : require(name),
    module,
    module.exports,
  );
  return module.exports;
}
const { buildKitchenTicketPrintPdf: kitchen } = load(
  "modules/kitchen-tickets/services/kitchen-ticket-print-pdf.service.ts",
);
const { buildOrderPrebillPdf: commercial } = load(
  "modules/orders/services/order-prebill-pdf.service.ts",
);
function textOf(pdf) {
  assert.equal(pdf.subarray(0, 5).toString(), "%PDF-");
  const text = [];
  for (const match of pdf
    .toString("latin1")
    .matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)) {
    let decoded;
    try {
      decoded = inflateSync(Buffer.from(match[1], "latin1")).toString("latin1");
    } catch {
      continue;
    }
    for (const line of decoded.matchAll(/\[([^\]]*)\]\s*TJ/g))
      text.push(
        [...line[1].matchAll(/<([\da-f]+)>/gi)]
          .map((x) => Buffer.from(x[1], "hex").toString("latin1"))
          .join(""),
      );
  }
  assert(text.length, "PDF text streams missing");
  return text.join("\n").replace(/\s+/g, "");
}
function ticket(printType) {
  return {
    id: "215",
    businessId: "1",
    kitchenTicketId: "191",
    printedByMembershipId: "1",
    ticketVersion: printType === "INITIAL" ? 1 : 2,
    printType,
    reason: null,
    printerName: null,
    createdAt: new Date("2026-12-29T02:13:00.000Z"),
    contentSnapshot: {
      businessId: "1",
      businessName: "Negocio de prueba",
      kitchenTicketFooter: null,
      kitchenTicketId: "191",
      orderId: "201",
      preparationAreaId: "1",
      preparationAreaName: "Barra",
      ticketVersion: 2,
      serviceType: "TABLE",
      restaurantTableCode: "M1",
      restaurantTableName: "Mesa de prueba",
      orderNotes: null,
      generatedAt: "2026-12-29T02:10:00.000Z",
      items: [
        {
          kitchenTicketItemId: "1",
          orderItemId: "1",
          productName: "Agua de prueba",
          fulfillmentMode: "READY_TO_SERVE",
          quantity: 1,
          notes: null,
          preparationStatus: "READY",
        },
      ],
    },
  };
}
for (const width of [58, 80])
  for (const type of ["INITIAL", "MODIFICATION", "REPRINT"])
    test(`kitchen ${type} ${width}mm uses Bogotá and the previous local date`, async () => {
      const source = ticket(type),
        before = JSON.stringify(source);
      const text = textOf(await kitchen(source, width));
      assert(text.includes("Contenido:28/12/26,9:10p.m.(Bogotá)"), text);
      assert(text.includes("Registro:28/12/26,9:13p.m.(Bogotá)"), text);
      assert(!text.includes("UTC"));
      assert(!text.includes("29/12/26"));
      assert.equal(
        JSON.stringify(source),
        before,
        "Rendering must not shift stored timestamps",
      );
    });
function document(type, width) {
  return {
    schemaVersion: 1,
    templateVersion: type === "ADVANCE_PAYMENT_RECEIPT" ? 3 : 4,
    type,
    id: "00000000-0000-4000-8000-000000000001",
    paperWidth: width,
    issuedAt: "2026-12-29T02:13:00.000Z",
    business: {
      id: "1",
      name: "Negocio de prueba",
      taxId: null,
      currencyCode: "COP",
      timezone: "America/Bogota",
    },
    location: {
      id: "1",
      code: "POS",
      name: "Sede de prueba",
      address: null,
      phone: null,
    },
    order: {
      id: "201",
      statusAtIssue: type === "SALE_RECEIPT" ? "CLOSED" : "CONFIRMED",
      serviceType: "TABLE",
      tableName: "Mesa de prueba",
      customerName: null,
      customerPhone: null,
      deliveryAddress: null,
    },
    sale: {
      id: "1",
      soldAt: "2026-12-29T02:13:00.000Z",
      soldBy: "Operador de prueba",
    },
    paymentBatchId: "1",
    stateAtIssue: "VERIFIED",
    verifiedAt: "2026-12-29T02:13:00.000Z",
    logoPngBase64: null,
    items: [
      {
        orderItemId: "1",
        productName: "Agua de prueba",
        quantity: 1,
        unitPrice: "1000",
        taxName: null,
        taxRate: "0",
        priceIncludesTax: true,
        lineNetTotal: "1000",
        lineTaxTotal: "0",
        lineTotal: "1000",
      },
    ],
    totals: {
      netSubtotal: "1000",
      taxTotal: "0",
      total: "1000",
      discountTotal: "0",
      tipTotal: "0",
      paidTotal: "1000",
      changeTotal: "0",
    },
    payments: [
      {
        paymentMethodName: "Efectivo",
        paymentType: "CASH",
        amount: "1000",
        tenderedAmount: "1000",
        changeAmount: "0",
        reference: null,
      },
    ],
  };
}
for (const width of [58, 80])
  for (const type of ["PREBILL", "SALE_RECEIPT", "ADVANCE_PAYMENT_RECEIPT"])
    test(`${type} ${width}mm already honors the Bogotá business timezone`, async () => {
      const text = textOf(await commercial(document(type, width)));
      assert(text.includes("Fecha:28/12/26,9:13p.m."), text);
      assert(!text.includes("29/12/26"));
    });
test("kitchen time is independent of the server local timezone", async () => {
  const prior = process.env.TZ;
  try {
    for (const zone of ["UTC", "Asia/Tokyo"]) {
      process.env.TZ = zone;
      const text = textOf(await kitchen(ticket("INITIAL"), 80));
      assert(text.includes("Registro:28/12/26,9:13p.m.(Bogotá)"), text);
    }
  } finally {
    if (prior === undefined) delete process.env.TZ;
    else process.env.TZ = prior;
  }
});
