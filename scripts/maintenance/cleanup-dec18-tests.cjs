// One-off, explicitly authorized cleanup. Does not remove the current product catalogue.
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { spawnSync } = require("node:child_process");
const mysql = require("mysql2/promise");
const {
  connectionOptions,
  snapshot,
  foreignKeyCheck,
} = require("./prepare-business-reset.cjs");
const {
  startIsolatedMysql,
} = require("../../tests/helpers/isolated-mysql.cjs");
const root = path.resolve("backups/cleanup-20261218");
const dump = path.join(root, "sazora_db-before-cleanup.sql");
const hash = (b) => crypto.createHash("sha256").update(b).digest("hex");
const stable = (rows) =>
  hash(
    rows
      .map((r) =>
        JSON.stringify(r, (_k, v) => (typeof v === "number" ? String(v) : v)),
      )
      .sort()
      .join("\n"),
  );
const operational =
  `cash_movements cash_sessions cash_registers restaurant_tables kitchen_item_status_history kitchen_ticket_items kitchen_ticket_prints kitchen_tickets order_advance_receipt_pdfs order_advance_receipts order_item_changes order_items order_payment_batches order_payment_refund_lines order_payment_refunds order_payments order_prebills order_status_history orders inventory_reservations print_artifacts print_attempts print_events print_jobs print_scope_locks public_order_assignments public_order_deliveries public_order_delivery_status_history public_order_request_items public_order_requests sale_items sale_payments sale_receipts sale_refund_items sale_refund_payments sale_refunds sale_void_payments sales`.split(
    " ",
  );
const accountTables = [
  "users",
  "business_memberships",
  "business_membership_roles",
  "business_membership_locations",
  "password_reset_tokens",
];
async function accounts(c) {
  const [rows] = await c.query(
    accountTables.map((t) => "SELECT * FROM `" + t + "`").join(";"),
  );
  return Object.fromEntries(accountTables.map((t, i) => [t, rows[i]]));
}
function retainedAccounts(s) {
  const u = s.users.find((u) => u.email === "samyr.perezpabon@gmail.com");
  if (!u || !u.is_active || s.users.length !== 8 || String(u.id) !== "1")
    throw Error("Unexpected user list");
  const memberships = s.business_memberships.filter(
    (m) => String(m.user_id) === "1",
  );
  const ids = memberships.map((m) => String(m.id));
  return {
    users: [u],
    business_memberships: memberships,
    business_membership_roles: s.business_membership_roles.filter((r) =>
      ids.includes(String(r.business_membership_id)),
    ),
    business_membership_locations: s.business_membership_locations.filter((r) =>
      ids.includes(String(r.business_membership_id)),
    ),
    password_reset_tokens: s.password_reset_tokens.filter(
      (r) => String(r.user_id) === "1",
    ),
  };
}
async function guards(c) {
  const [orders] = await c.query(
    "SELECT CAST(id AS CHAR) id FROM orders WHERE business_id=1 ORDER BY id",
  );
  if (JSON.stringify(orders.map((r) => r.id)) !== JSON.stringify(["50", "51"]))
    throw Error("Unexpected orders: refusing cleanup");
  for (const [t, ids] of [
    ["sales", ["39"]],
    ["cash_registers", ["1"]],
    ["cash_sessions", ["4"]],
    ["restaurant_tables", ["1"]],
  ]) {
    const [rows] = await c.query(
      "SELECT CAST(id AS CHAR) id FROM ?? WHERE business_id=1 ORDER BY id",
      [t],
    );
    if (JSON.stringify(rows.map((r) => r.id)) !== JSON.stringify(ids))
      throw Error("Unexpected records in " + t);
  }
  const [[r]] = await c.query(
    "SELECT (SELECT COUNT(*) FROM inventory_movements)+(SELECT COUNT(*) FROM inventory_items)+(SELECT COUNT(*) FROM print_jobs WHERE state IN ('RESERVED','DISPATCH_AUTHORIZED')) n",
  );
  if (Number(r.n))
    throw Error(
      "Inventory activity or printing in progress: requires separate review",
    );
  const [[a]] = await c.query(
    "SELECT COUNT(*) n FROM business_memberships m JOIN business_membership_roles mr ON mr.business_membership_id=m.id JOIN roles r ON r.id=mr.role_id WHERE m.user_id=1 AND m.business_id=1 AND m.is_active=1 AND mr.is_active=1 AND r.is_active=1 AND r.code='ADMIN'",
  );
  if (!Number(a.n)) throw Error("Administrator is not active");
}
async function clean(c, before, originalAccounts) {
  await guards(c);
  const retained = retainedAccounts(originalAccounts);
  await c.query("SET SESSION FOREIGN_KEY_CHECKS=0");
  await c.beginTransaction();
  try {
    await c.query(
      "DELETE FROM print_attempts WHERE job_id IN (SELECT id FROM print_jobs WHERE business_id=1)",
    );
    for (const t of operational) {
      if (t === "print_attempts") continue;
      if (!before[t].businessScoped) throw Error("Unscoped table " + t);
      await c.query("DELETE FROM ?? WHERE business_id=1", [t]);
    }
    for (const t of [
      "business_membership_locations",
      "business_membership_roles",
    ])
      await c.query(
        "DELETE FROM ?? WHERE business_membership_id IN (SELECT id FROM business_memberships WHERE business_id=1 AND user_id<>1)",
        [t],
      );
    await c.query(
      "DELETE FROM password_reset_tokens WHERE user_id IN (SELECT id FROM users WHERE id<>1)",
    );
    await c.query(
      "DELETE FROM business_memberships WHERE business_id=1 AND user_id<>1",
    );
    const [deleted] = await c.query(
      "DELETE FROM users WHERE id<>1 AND email<>?",
      ["samyr.perezpabon@gmail.com"],
    );
    if (deleted.affectedRows !== 7) throw Error("Expected seven deleted users");
    await foreignKeyCheck(c);
    const after = await snapshot(c);
    const finalAccounts = await accounts(c);
    for (const t of Object.keys(before)) {
      if (operational.includes(t)) {
        if (after[t].count !== 0) throw Error("Remaining test records: " + t);
      } else if (accountTables.includes(t)) {
        if (stable(finalAccounts[t]) !== stable(retained[t]))
          throw Error("Administrator changed: " + t);
      } else if (before[t].sha256 !== after[t].sha256)
        throw Error("Preserved table changed: " + t);
    }
    return after;
  } catch (e) {
    await c.rollback();
    await c.query("SET SESSION FOREIGN_KEY_CHECKS=1");
    throw e;
  }
}
async function main() {
  const action = process.argv[2];
  if (!["--prepare", "--apply"].includes(action))
    throw Error("Explicit --prepare or --apply required");
  fs.mkdirSync(root, { recursive: true });
  const c = await mysql.createConnection({
    ...connectionOptions,
    connectTimeout: 30000,
  });
  try {
    const [[identity]] = await c.query(
      "SELECT @@hostname server,DATABASE() db",
    );
    if (identity.server !== "39426d508f8f" || identity.db !== "sazora_db")
      throw Error("Unexpected production database");
    if (action === "--prepare") {
      if (fs.existsSync(dump))
        throw Error("Backup already exists: do not overwrite");
      const before = await snapshot(c);
      await guards(c);
      const ac = await accounts(c);
      retainedAccounts(ac);
      const result = spawnSync(
        "C:\\Program Files\\MySQL\\MySQL Server 8.0\\bin\\mysqldump.exe",
        [
          "--no-defaults",
          "--host=127.0.0.1",
          "--port=13306",
          "--user=" + process.env.DB_USER,
          "--single-transaction",
          "--set-gtid-purged=OFF",
          "--no-tablespaces",
          "--hex-blob",
          "--routines",
          "--events",
          "--triggers",
          "--default-character-set=utf8mb4",
          "--result-file=" + dump,
          "sazora_db",
        ],
        {
          env: { ...process.env, MYSQL_PWD: process.env.DB_PASSWORD },
          windowsHide: true,
          encoding: "utf8",
          timeout: 600000,
        },
      );
      if (result.status !== 0)
        throw Error(
          "Backup failed: " + (result.error?.message || result.stderr),
        );
      const sql = fs.readFileSync(dump, "utf8");
      if (!sql.includes("-- Dump completed")) throw Error("Incomplete backup");
      if (JSON.stringify(before) !== JSON.stringify(await snapshot(c)))
        throw Error("Database changed during backup");
      console.log(
        "Full backup complete; restoring and rehearsing cleanup in isolated MySQL.",
      );
      const isolated = await startIsolatedMysql();
      try {
        const local = await isolated.pool.getConnection();
        try {
          await local.query("USE sazora_db");
          await local.query(sql);
          const restored = await snapshot(local);
          if (JSON.stringify(before) !== JSON.stringify(restored))
            throw Error("Restored backup differs");
          await clean(local, before, await accounts(local));
          await local.rollback();
          await local.query("SET SESSION FOREIGN_KEY_CHECKS=1");
        } finally {
          local.release();
        }
      } finally {
        await isolated.stop();
      }
      const manifest = {
        createdAt: new Date().toISOString(),
        server: identity.server,
        database: identity.db,
        sha256: hash(fs.readFileSync(dump)),
        byteLength: fs.statSync(dump).size,
        restorationVerified: true,
        rehearsalVerified: true,
        before,
      };
      fs.writeFileSync(
        path.join(root, "manifest.json"),
        JSON.stringify(manifest, null, 2),
      );
      console.log(
        JSON.stringify({
          backup: dump,
          sha256: manifest.sha256,
          restorationVerified: true,
          rehearsalVerified: true,
        }),
      );
    } else {
      if (fs.existsSync(path.join(root, "result.json")))
        throw Error("Cleanup already recorded");
      const manifest = JSON.parse(
        fs.readFileSync(path.join(root, "manifest.json")),
      );
      if (
        !manifest.restorationVerified ||
        !manifest.rehearsalVerified ||
        manifest.sha256 !== hash(fs.readFileSync(dump))
      )
        throw Error("Backup invalid");
      const before = await snapshot(c);
      if (JSON.stringify(before) !== JSON.stringify(manifest.before))
        throw Error("Database changed since backup");
      const after = await clean(c, before, await accounts(c));
      await c.commit();
      await c.query("SET SESSION FOREIGN_KEY_CHECKS=1");
      await foreignKeyCheck(c);
      const result = {
        completedAt: new Date().toISOString(),
        retainedAdministrator: "samyr.perezpabon@gmail.com",
        deletedUsers: 7,
        deletedOrders: before.orders.count,
        deletedSales: before.sales.count,
        deletedTables: before.restaurant_tables.count,
        deletedRegisters: before.cash_registers.count,
        catalogueAndInventoryUnchanged: true,
        backupSha256: manifest.sha256,
        after,
      };
      fs.writeFileSync(
        path.join(root, "result.json"),
        JSON.stringify(result, null, 2),
      );
      console.log(JSON.stringify({ ...result, after: undefined }));
    }
  } finally {
    await c.end();
  }
}
main().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
