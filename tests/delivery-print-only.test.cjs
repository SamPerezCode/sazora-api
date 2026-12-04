// Isolated repository/service tests. No network, real pool or production data.
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const test = require("node:test");
const ts = require("typescript");

const load = (relative, dependencies = {}, globals = {}) => {
  const filename = path.resolve(__dirname, "../src", relative);
  const compiled = ts.transpileModule(readFileSync(filename, "utf8"), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;
  const module = { exports: {} };
  vm.runInNewContext(
    compiled,
    {
      module,
      exports: module.exports,
      Date,
      console,
      ...globals,
      require: (name) => {
        if (!Object.hasOwn(dependencies, name))
          throw new Error(`Unexpected dependency ${name}`);
        return dependencies[name];
      },
    },
    { filename },
  );
  return module.exports;
};
const { AppError } = load("shared/errors/app-error.ts");
const auth = (overrides = {}) => ({
  businessId: "1",
  membershipId: "1",
  permissions: ["deliveries.manage", "orders.manage"],
  locationAccess: { hasGlobalAccess: false, locations: [{ id: "1" }] },
  ...overrides,
});
const item = (id, status = "PENDING", overrides = {}) => ({
  orderItemId: id,
  kitchenTicketId: id,
  kitchenTicketItemId: id,
  preparationStatus: status,
  readyAt: status === "READY" ? new Date("2026-01-01T00:00:00Z") : null,
  startedAt: null,
  quantity: 1,
  status: "ACTIVE",
  ...overrides,
});

const scenario = () => {
  let state = {
    order: {
      id: "100",
      locationId: "1",
      serviceType: "DELIVERY",
      status: "CONFIRMED",
      paymentStatus: "VERIFIED",
      kitchenWorkflowMode: "PRINT_ONLY",
      total: "6480.00",
      netSubtotal: "6000.000000",
      taxTotal: "480.000000",
      commercialCustomerId: null,
    },
    delivery: {
      id: "200",
      orderId: "100",
      requestId: "300",
      publicCode: "test-public-code",
      requestStatus: "ACCEPTED",
      requestServiceType: "DELIVERY",
      requestOrderId: "100",
      requestLocationId: "1",
      status: "ASSIGNED",
      deliveryMode: "INTERNAL",
      assignedDriverMembershipId: "2",
      externalProviderName: null,
    },
    items: [item("401"), item("402", "READY")],
    history: [],
    orderHistory: [],
    deliveryHistory: [],
    sales: [],
    salePayments: [],
    cashMovements: 1,
    batch: {
      id: "500",
      cashSessionId: "1",
      status: "VERIFIED",
      paidTotal: "6480.00",
      changeTotal: "0.00",
    },
  };
  let queue = Promise.resolve();
  const queries = [];
  let failHistory = false;
  const pool = {
    getConnection: async () => {
      let snapshot, unlock;
      const finish = () => {
        if (unlock) {
          unlock();
          unlock = null;
        }
      };
      return {
        beginTransaction: async () => {
          const previous = queue;
          queue = new Promise((resolve) => {
            unlock = resolve;
          });
          await previous;
          snapshot = structuredClone(state);
        },
        commit: async () => {
          snapshot = null;
          finish();
        },
        rollback: async () => {
          if (snapshot) state = snapshot;
          snapshot = null;
          finish();
        },
        release: finish,
        execute: async (sql, args = []) => {
          const q = sql.replace(/\s+/g, " ").trim();
          assert.equal((q.match(/\?/g) || []).length, args.length, q);
          queries.push(q);
          if (q.startsWith("SELECT")) {
            if (q.includes("FROM orders AS o"))
              return [[structuredClone(state.order)]];
            if (q.includes("FROM orders"))
              return [[structuredClone(state.order)]];
            if (q.includes("FROM public_order_deliveries AS pod"))
              return [
                [
                  {
                    ...state.delivery,
                    orderStatus: state.order.status,
                    paymentStatus: state.order.paymentStatus,
                    kitchenWorkflowMode: state.order.kitchenWorkflowMode,
                  },
                ],
              ];
            if (q.includes("FROM public_order_deliveries")) {
              return [
                args[0] === "1" && state.delivery ? [state.delivery] : [],
              ];
            }
            if (q.includes("FROM order_items AS oi")) {
              assert.doesNotMatch(
                q,
                /\bkti\.quantity\b/i,
                "kitchen_ticket_items no almacena quantity",
              );

              assert.match(
                q,
                /\boi\.quantity\b/i,
                "La cantidad debe obtenerse de order_items",
              );

              return [
                structuredClone(
                  state.items.filter((x) => x.status === "ACTIVE"),
                ),
              ];
            }
            if (q.includes("COUNT(*)"))
              return [
                [
                  {
                    total: String(
                      state.items.filter(
                        (x) =>
                          !["READY", "DELIVERED", "CANCELLED"].includes(
                            x.preparationStatus,
                          ),
                      ).length,
                    ),
                  },
                ],
              ];
            if (q.includes("FROM kitchen_ticket_items AS kti"))
              return [
                state.items.map((x) => ({
                  ...x,
                  previousStatus: x.preparationStatus,
                })),
              ];
            if (q.includes("FROM order_payment_batches"))
              return [[structuredClone(state.batch)]];
            if (q.includes("FROM cash_sessions"))
              return [
                [
                  {
                    id: "1",
                    locationId: "1",
                    status: "OPEN",
                    currencyCode: "COP",
                  },
                ],
              ];
            if (q.includes("FROM sales"))
              return [state.sales.map((x) => ({ id: x }))];
            throw new Error(`Unhandled SELECT: ${q}`);
          }
          if (q.startsWith("UPDATE kitchen_ticket_items")) {
            if (
              q.startsWith(
                "UPDATE kitchen_ticket_items SET preparation_status = 'READY'",
              )
            ) {
              const x = state.items.find(
                (x) => x.kitchenTicketItemId === args[3],
              );
              x.preparationStatus = "READY";
              x.readyAt = args[0];
              x.actor = args[1];
            } else {
              assert.doesNotMatch(
                q,
                /started_at\s*=/,
                "Delivery must preserve nullable start time",
              );
              for (const x of state.items)
                if (x.preparationStatus === "READY") {
                  x.preparationStatus = "DELIVERED";
                  x.deliveredAt = new Date();
                }
            }
          } else if (q.startsWith("INSERT INTO kitchen_item_status_history")) {
            if (failHistory) throw new Error("Simulated history failure");
            state.history.push({
              args: [...args],
              ready: q.includes("'READY'"),
            });
          } else if (q.startsWith("UPDATE public_order_deliveries")) {
            state.delivery.status = q.includes("'DELIVERED'")
              ? "DELIVERED"
              : args[0];
          } else if (
            q.startsWith("INSERT INTO public_order_delivery_status_history")
          ) {
            state.deliveryHistory.push([...args]);
          } else if (q.startsWith("UPDATE orders")) {
            state.order.status = q.includes("'CLOSED'")
              ? "CLOSED"
              : "DELIVERED";
            if (q.includes("'CONSUMED'"))
              state.order.paymentStatus = "CONSUMED";
          } else if (q.startsWith("INSERT INTO order_status_history")) {
            state.orderHistory.push(q);
          } else if (q.startsWith("INSERT INTO sales ")) {
            state.sales.push("600");
            return [{ insertId: 600, affectedRows: 1 }];
          } else if (q.startsWith("INSERT INTO sale_items")) {
            assert.match(q, /oi.status = 'ACTIVE'/);
          } else if (q.startsWith("INSERT INTO sale_payments")) {
            state.salePayments.push([...args]);
            return [{ insertId: 700, affectedRows: 1 }];
          } else if (q.startsWith("UPDATE order_payments")) {
            state.paymentSaleId = args[0];
          } else if (q.startsWith("UPDATE order_payment_batches")) {
            state.batch.status = "CONSUMED";
          } else if (q.startsWith("INSERT INTO cash_movements")) {
            state.cashMovements += 1;
          } else throw new Error(`Unhandled write: ${q}`);
          return [{ insertId: 1, affectedRows: 1 }];
        },
      };
    },
  };
  const common = {
    "../../../database/pool": { databasePool: pool },
    "../../../shared/errors/app-error": { AppError },
  };
  const prep = load(
    "modules/deliveries/repositories/confirm-delivery-preparation.repository.ts",
    common,
  );
  const actions = load(
    "modules/deliveries/repositories/delivery-action.repository.ts",
    {
      ...common,
      "./delivery.repository": {
        findDeliveryById: async () => ({ ...state.delivery }),
      },
    },
  );
  const direct = load(
    "modules/orders/repositories/deliver-print-only-order.repository.ts",
    common,
  );
  const sale = load("modules/sales/repositories/create-sale.repository.ts", {
    ...common,
    "../../../shared/math/fixed-decimal": load("shared/math/fixed-decimal.ts"),
  });
  return {
    prep: (a = auth()) => prep.confirmDeliveryPreparation(a, "200"),
    actions,
    direct: () => direct.deliverPrintOnlyOrder("1", "1", "100"),
    sell: () =>
      sale.createSaleRecord("1", {
        orderId: "100",
        cashSessionId: "1",
        advancePaymentBatchId: "500",
        paidTotal: "6480.00",
        changeTotal: "0.00",
        soldByMembershipId: "1",
        payments: [
          {
            orderPaymentId: "501",
            paymentMethodId: "1",
            processedByMembershipId: "1",
            existingCashMovementId: "1",
            paymentMethodCode: "CASH",
            paymentMethodName: "Cash",
            paymentType: "CASH",
            requiresReference: false,
            affectsCash: true,
            allowsChange: true,
            amount: "6480.00",
            tenderedAmount: "6480.00",
            changeAmount: "0.00",
            reference: null,
            notes: null,
          },
        ],
      }),
    get state() {
      return state;
    },
    queries,
    failHistory: () => {
      failHistory = true;
    },
    common,
  };
};

test("PRINT_ONLY: pending prepared product -> READY -> pick-up -> start -> delivered -> existing advance consumed once", async () => {
  const s = scenario();
  const first = await s.prep();
  assert.equal(first.changedItemIds.length, 1);
  assert.equal(s.state.order.status, "CONFIRMED");
  assert.equal(s.state.delivery.status, "ASSIGNED");
  assert.equal(s.state.items[0].startedAt, null);
  assert.equal(
    s.state.items[1].readyAt.toISOString(),
    "2026-01-01T00:00:00.000Z",
  );
  assert.equal(s.state.history.length, 1);
  assert.equal((await s.sell()).kind, "ORDER_NOT_DELIVERED");
  const {
    transitionDriverDelivery: transition,
    markDeliveryDelivered: deliver,
  } = s.actions;
  assert.equal(
    (await transition("1", "2", false, "200", "ASSIGNED", "PICKED_UP")).kind,
    "UPDATED",
  );
  assert.equal(s.state.order.status, "CONFIRMED");
  assert.equal(
    (await deliver("1", "2", false, "200")).kind,
    "INVALID_DELIVERY_TRANSITION",
  );
  assert.equal(
    (await transition("1", "2", false, "200", "PICKED_UP", "OUT_FOR_DELIVERY"))
      .kind,
    "UPDATED",
  );
  assert.equal((await deliver("1", "2", false, "200")).kind, "UPDATED");
  assert.equal(s.state.order.status, "DELIVERED");
  assert.equal(s.state.order.paymentStatus, "VERIFIED");
  assert.equal((await s.sell()).kind, "CREATED");
  assert.equal(s.state.order.status, "CLOSED");
  assert.equal(s.state.batch.status, "CONSUMED");
  assert.equal(
    s.state.cashMovements,
    1,
    "The advance's cash movement must not be repeated",
  );
  assert.equal((await s.sell()).kind, "SALE_ALREADY_EXISTS");
  assert.equal(s.state.sales.length, 1);
});

test("concurrent preparation confirmations write one history; repeated READY preserves actor/date", async () => {
  const s = scenario();
  const results = await Promise.all([s.prep(), s.prep(), s.prep()]);
  assert.equal(results.filter((r) => !r.alreadyReady).length, 1);
  assert.equal(s.state.history.length, 1);
  const readyAt = s.state.items[0].readyAt;
  await s.prep(auth({ membershipId: "9" }));
  assert.equal(s.state.items[0].readyAt.getTime(), readyAt.getTime());
  assert.equal(s.state.items[0].actor, "1");
  assert.equal(s.state.sales.length, 0);
  assert.ok(
    s.queries
      .filter((q) => q.includes("FROM orders WHERE"))
      .every((q) => q.includes("FOR UPDATE")),
  );
});

for (const status of ["PENDING", "REFUNDED", "CONSUMED", "VOIDED"]) {
  test(`preparation rejects payment ${status}; PRINT_ONLY reparto also stops`, async () => {
    const s = scenario();
    s.state.order.paymentStatus = status;
    await assert.rejects(s.prep(), (e) => e.code === "ORDER_PAYMENT_REQUIRED");
    assert.equal(
      (
        await s.actions.transitionDriverDelivery(
          "1",
          "2",
          false,
          "200",
          "ASSIGNED",
          "PICKED_UP",
        )
      ).kind,
      "ORDER_PAYMENT_REQUIRED",
    );
    s.state.delivery.status = "OUT_FOR_DELIVERY";
    assert.equal(
      (await s.actions.markDeliveryDelivered("1", "2", false, "200")).kind,
      "ORDER_PAYMENT_REQUIRED",
    );
    assert.equal(s.state.history.length, 0);
  });
}

for (const [key, value, code] of [
  ["kitchenWorkflowMode", "PRINT_AND_SCREEN", "ORDER_REQUIRES_KITCHEN_SCREEN"],
  ["kitchenWorkflowMode", null, "ORDER_REQUIRES_KITCHEN_SCREEN"],
  ["serviceType", "TABLE", "ORDER_NOT_DELIVERY"],
  ["serviceType", "TAKEAWAY", "ORDER_NOT_DELIVERY"],
  ["status", "OPEN", "ORDER_NOT_CONFIRMED"],
  ["status", "DELIVERED", "ORDER_NOT_CONFIRMED"],
  ["status", "CANCELLED", "ORDER_NOT_CONFIRMED"],
])
  test(`preparation preserves other workflows: ${key}=${value}`, async () => {
    const s = scenario();
    s.state.order[key] = value;
    await assert.rejects(s.prep(), (e) => e.code === code);
    assert.equal(s.state.history.length, 0);
  });

test("location, tenant and request/order linkage are validated", async () => {
  const s = scenario();
  await assert.rejects(
    s.prep(auth({ businessId: "99" })),
    (e) => e.code === "DELIVERY_NOT_FOUND",
  );
  await assert.rejects(
    s.prep(
      auth({
        locationAccess: { hasGlobalAccess: false, locations: [{ id: "9" }] },
      }),
    ),
    (e) => e.code === "LOCATION_ACCESS_DENIED",
  );
  s.state.delivery.requestOrderId = "999";
  await assert.rejects(s.prep(), (e) => e.code === "DELIVERY_CONTEXT_INVALID");
});

for (const status of [
  "PICKED_UP",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
  "CANCELLED",
]) {
  test(`preparation cannot rewind reparto ${status}`, async () => {
    const s = scenario();
    s.state.delivery.status = status;
    await assert.rejects(
      s.prep(),
      (e) => e.code === "INVALID_DELIVERY_TRANSITION",
    );
  });
}

test("cancelled order lines stay cancelled; invalid active items reject atomically", async () => {
  const s = scenario();
  s.state.items.push(item("403", "CANCELLED", { status: "CANCELLED" }));
  await s.prep();
  assert.equal(s.state.items[2].preparationStatus, "CANCELLED");
  for (const overrides of [
    { preparationStatus: "CANCELLED" },
    { kitchenTicketId: null },
    { kitchenTicketItemId: null },
    { quantity: 0 },
    { quantity: -1 },
    { quantity: 1.5 },
    { preparationStatus: "DELIVERED" },
  ]) {
    const broken = scenario();
    Object.assign(broken.state.items[1], overrides);
    await assert.rejects(
      broken.prep(),
      (e) => e.code === "DELIVERY_PREPARATION_ITEMS_INVALID",
    );
    assert.equal(broken.state.items[0].preparationStatus, "PENDING");
  }
  const empty = scenario();
  empty.state.items = [];
  await assert.rejects(empty.prep(), (e) => e.code === "ORDER_HAS_NO_ITEMS");
});

test("failure while recording history rolls preparation back", async () => {
  const s = scenario();
  s.failHistory();
  await assert.rejects(s.prep(), /Simulated history failure/);
  assert.equal(s.state.items[0].preparationStatus, "PENDING");
  assert.equal(s.state.history.length, 0);
});

test("internal driver restrictions, external manager and repeated/concurrent pickup retain existing sequence", async () => {
  const s = scenario();
  await s.prep();
  const pick = (actor, manage) =>
    s.actions.transitionDriverDelivery(
      "1",
      actor,
      manage,
      "200",
      "ASSIGNED",
      "PICKED_UP",
    );
  assert.equal((await pick("9", true)).kind, "DELIVERY_NOT_ASSIGNED_TO_DRIVER");
  const results = await Promise.all([pick("2", false), pick("2", false)]);
  assert.equal(results.filter((r) => r.kind === "UPDATED").length, 1);
  assert.equal(s.state.deliveryHistory.length, 1);
  const e = scenario();
  await e.prep();
  e.state.delivery.deliveryMode = "EXTERNAL";
  assert.equal(
    (
      await e.actions.transitionDriverDelivery(
        "1",
        "2",
        false,
        "200",
        "ASSIGNED",
        "PICKED_UP",
      )
    ).kind,
    "DELIVERY_NOT_ASSIGNED_TO_DRIVER",
  );
  assert.equal(
    (
      await e.actions.transitionDriverDelivery(
        "1",
        "1",
        true,
        "200",
        "ASSIGNED",
        "PICKED_UP",
      )
    ).kind,
    "UPDATED",
  );
});

test("generic order delivery rejects linked domicilio; TABLE/TAKEAWAY immediate delivery stays available", async () => {
  const s = scenario();
  assert.equal((await s.direct()).kind, "ORDER_DELIVERY_WORKFLOW_REQUIRED");
  for (const serviceType of ["TABLE", "TAKEAWAY"]) {
    const other = scenario();
    other.state.order.serviceType = serviceType;
    other.state.items = [item("401", "READY")];
    assert.equal((await other.direct()).kind, "DELIVERED");
  }
});

test("PRINT_AND_SCREEN still blocks pickup until kitchen marks products ready", async () => {
  const s = scenario();
  s.state.order.kitchenWorkflowMode = "PRINT_AND_SCREEN";
  const pick = () =>
    s.actions.transitionDriverDelivery(
      "1",
      "2",
      false,
      "200",
      "ASSIGNED",
      "PICKED_UP",
    );
  assert.equal((await pick()).kind, "ORDER_NOT_READY");
  s.state.items[0].preparationStatus = "READY";
  assert.equal((await pick()).kind, "UPDATED");
});

test("explicit body, permission checks and notifications only for changed preparation", async () => {
  const schema = load("modules/deliveries/schemas/delivery.schema.ts", {
    zod: require("zod"),
  }).confirmDeliveryPreparationSchema;
  assert.ok(schema.safeParse({ confirmed: true }).success);
  for (const body of [
    {},
    { confirmed: false },
    { confirmed: true, orderId: "1" },
  ])
    assert.equal(schema.safeParse(body).success, false);
  const s = scenario();
  const events = [];
  const service = load(
    "modules/deliveries/services/confirm-delivery-preparation.service.ts",
    {
      "../../../shared/errors/app-error": { AppError },
      "../repositories/confirm-delivery-preparation.repository": {
        confirmDeliveryPreparation: (a) => s.prep(a),
      },
      "../../../realtime/realtime.events": {
        emitKitchenTicketItemStatusUpdated: (p) => events.push(["kitchen", p]),
        emitDeliveryStatusUpdated: (p) => events.push(["delivery", p]),
      },
      "../../public-order-requests/services/emit-public-order-request-preparation.service":
        {
          emitPublicOrderRequestPreparationUpdates: async (p) =>
            events.push(["public", p]),
        },
    },
  ).confirmDeliveryPreparation;
  await assert.rejects(
    service(auth({ permissions: ["deliveries.execute"] }), "200"),
    (e) => e.code === "FORBIDDEN",
  );
  const result = await service(auth(), "200");
  assert.equal(result.updatedItemCount, 1);
  assert.equal(events.length, 3);
  assert.equal(events[0][1].orderDelivered, false);
  assert.equal(events[2][1].status, "ASSIGNED");
  await service(auth(), "200");
  assert.equal(events.length, 3);
});

test("notifier failure after commit preserves success and does not skip independent notifications", async () => {
  const s = scenario();
  let notified = 0;
  const service = load(
    "modules/deliveries/services/confirm-delivery-preparation.service.ts",
    {
      "../../../shared/errors/app-error": { AppError },
      "../repositories/confirm-delivery-preparation.repository": {
        confirmDeliveryPreparation: (a) => s.prep(a),
      },
      "../../../realtime/realtime.events": {
        emitKitchenTicketItemStatusUpdated: () => {
          throw new Error("Socket unavailable");
        },
        emitDeliveryStatusUpdated: () => {
          notified++;
        },
      },
      "../../public-order-requests/services/emit-public-order-request-preparation.service":
        {
          emitPublicOrderRequestPreparationUpdates: async () => {
            notified++;
          },
        },
    },
    { console: { error: () => {} } },
  ).confirmDeliveryPreparation;
  assert.equal((await service(auth(), "200")).updatedItemCount, 1);
  assert.equal(notified, 2);
  assert.equal(s.state.items[0].preparationStatus, "READY");
  assert.equal((await service(auth(), "200")).alreadyReady, true);
  assert.equal(s.state.history.length, 1);
});

test("preparation may precede assignment and does not read the current location kitchen setting", async () => {
  const s = scenario();
  s.state.delivery.status = "PENDING_ASSIGNMENT";
  assert.equal((await s.prep()).delivery.status, "PENDING_ASSIGNMENT");
  assert.ok(
    s.queries.every((query) => !query.includes("location_kitchen_settings")),
  );
});
