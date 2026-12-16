// Explicit, one-off preparation. Never deletes remote data.
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { spawnSync } = require("node:child_process");
const mysql = require("mysql2/promise");
const {
  startIsolatedMysql,
} = require("../../tests/helpers/isolated-mysql.cjs");
require("dotenv").config({ quiet: true });
const root = path.resolve("backups/business-1-before-real-data");
const connectionOptions = {
  host: "127.0.0.1",
  port: 13306,
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  database: "sazora_db",
  timezone: "Z",
  supportBigNumbers: true,
  bigNumberStrings: true,
  multipleStatements: true,
};
const keep = new Set(
  `business_locations business_membership_locations business_membership_roles business_memberships business_settings businesses cash_registers location_kitchen_settings organization_fiscal_profiles organization_tax_responsibilities password_reset_tokens payment_methods permissions preparation_area_locations preparation_areas print_agent_pairings print_agents print_destination_bindings print_printers print_trigger_settings restaurant_tables role_permissions roles schema_migrations tax_classes tax_rates users`.split(
    " ",
  ),
);
const remove = new Set(
  `cash_movements cash_sessions categories commercial_customer_delivery_locations commercial_customers inventory_asset_events inventory_assets inventory_items inventory_location_balances inventory_movement_lines inventory_movements inventory_purchase_presentations inventory_reservations inventory_transfers inventory_valuation_events kitchen_item_status_history kitchen_ticket_items kitchen_ticket_prints kitchen_tickets order_advance_receipt_pdfs order_advance_receipts order_item_changes order_items order_payment_batches order_payment_refund_lines order_payment_refunds order_payments order_prebills order_status_history orders print_artifacts print_attempts print_events print_jobs print_scope_locks product_combo_components product_inventory_links production_cost_details production_order_inputs production_order_outputs production_order_waste_records production_orders production_recipe_inputs production_recipe_outputs production_recipes products public_order_assignments public_order_deliveries public_order_delivery_status_history public_order_request_items public_order_requests sale_items sale_payments sale_receipts sale_refund_items sale_refund_payments sale_refunds sale_void_payments sales`.split(
    " ",
  ),
);
const hash = (b) => crypto.createHash("sha256").update(b).digest("hex");
async function snapshot(c) {
  const [tables] = await c.query(
    "SELECT TABLE_NAME name,ENGINE engine FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_TYPE='BASE TABLE' ORDER BY TABLE_NAME",
  );
  const result = {};
  const [allColumns] = await c.query(
    "SELECT TABLE_NAME t,COLUMN_NAME col FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE()",
  );
  for (const { name, engine } of tables) {
    if (!keep.has(name) && !remove.has(name))
      throw Error("Unreviewed table: " + name);
    if (engine !== "InnoDB") throw Error("Nontransactional table: " + name);
  }
  const [allRows] = await c.query(
    tables
      .map(({ name }) => "SELECT * FROM `" + name.replaceAll("`", "``") + "`")
      .join(";"),
  );
  for (const [i, { name }] of tables.entries()) {
    const rows = allRows[i];
    const scoped = allColumns.some(
      (col) => col.t === name && col.col === "business_id",
    );
    if (scoped && rows.some((row) => String(row.business_id) !== "1"))
      throw Error("Another business found in " + name);
    const sorted = rows
      .map((row) =>
        JSON.stringify(row, (_key, value) =>
          typeof value === "number" ? String(value) : value,
        ),
      )
      .sort();
    result[name] = {
      count: rows.length,
      sha256: hash(sorted.join("\n")),
      action: keep.has(name) ? "KEEP" : "DELETE",
      businessScoped: scoped,
    };
  }
  const [businesses] = await c.query("SELECT id FROM businesses");
  if (businesses.length !== 1 || String(businesses[0].id) !== "1")
    throw Error("Expected only business 1");
  return result;
}
async function foreignKeyCheck(c) {
  const [keys] = await c.query(
    "SELECT TABLE_NAME t,CONSTRAINT_NAME n,COLUMN_NAME col,REFERENCED_TABLE_NAME parent,REFERENCED_COLUMN_NAME pcol FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA=DATABASE() AND REFERENCED_TABLE_NAME IS NOT NULL ORDER BY TABLE_NAME,CONSTRAINT_NAME,ORDINAL_POSITION",
  );
  const groups = Object.groupBy(keys, (k) => k.t + "|" + k.n);
  const checks = Object.values(groups).map((group) => {
    const q = (n) => "`" + n.replaceAll("`", "``") + "`";
    const notNull = group
      .map((k) => "c." + q(k.col) + " IS NOT NULL")
      .join(" AND ");
    const join = group
      .map((k) => "p." + q(k.pcol) + "=c." + q(k.col))
      .join(" AND ");
    return {
      name: group[0].t + "." + group[0].n,
      sql: `SELECT COUNT(*) n FROM ${q(group[0].t)} c WHERE ${notNull} AND NOT EXISTS (SELECT 1 FROM ${q(group[0].parent)} p WHERE ${join})`,
    };
  });
  const [results] = await c.query(checks.map((x) => x.sql).join(";"));
  for (const [i, rows] of results.entries())
    if (Number(rows[0].n) !== 0) throw Error("Orphan FK: " + checks[i].name);
}
function cleanupSql(s) {
  const lines = [
    "-- Business 1 test data only. Execute only after validated backup and maintenance pause.",
    "SET SESSION FOREIGN_KEY_CHECKS=0;",
    "START TRANSACTION;",
  ];
  for (const t of remove) {
    if (!s[t]) throw Error("Missing table " + t);
    if (t === "print_attempts")
      lines.push(
        "DELETE FROM `print_attempts` WHERE job_id IN (SELECT id FROM print_jobs WHERE business_id=1);",
      );
  }
  for (const t of remove) {
    if (t === "print_attempts") continue;
    if (!s[t].businessScoped) throw Error("Unscoped table: " + t);
    lines.push("DELETE FROM `" + t + "` WHERE business_id=1;");
  }
  return lines;
}
async function main() {
  fs.mkdirSync(root, { recursive: true });
  const dump = path.join(root, "sazora_db-before-reset.sql");
  const verifyExisting = process.argv.includes("--verify-existing-backup");
  if (fs.existsSync(dump) && !verifyExisting)
    throw Error("Backup already exists: refusing overwrite");
  const remote = await mysql.createConnection(connectionOptions);
  try {
    const [identity] = await remote.query(
      "SELECT @@hostname server,DATABASE() db",
    );
    if (identity[0].server === "LAPTOP-1P6JFCMK")
      throw Error("Refusing local development database");
    const before = await snapshot(remote);
    if (!verifyExisting) {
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
    }
    const sql = fs.readFileSync(dump, "utf8");
    if (!sql.includes("-- Dump completed")) throw Error("Incomplete backup");
    const after = await snapshot(remote);
    if (JSON.stringify(before) !== JSON.stringify(after))
      throw Error(
        "Database changed while backing up; keep backup but do not clean",
      );
    fs.writeFileSync(
      path.join(root, "snapshot.json"),
      JSON.stringify(before, null, 2),
    );
    console.log("Backup created; restoring into isolated temporary MySQL.");
    const isolated = await startIsolatedMysql();
    try {
      const local = await isolated.pool.getConnection();
      try {
        await local.query("USE sazora_db");
        await local.query(sql);
        const restored = await snapshot(local);
        if (JSON.stringify(before) !== JSON.stringify(restored))
          throw Error("Restored data does not match original");
        await foreignKeyCheck(local);
        const statements = cleanupSql(before);
        fs.writeFileSync(
          path.join(root, "cleanup-review.sql"),
          statements.join("\n") +
            "\n-- Must validate retained-table hashes and ALL foreign keys before COMMIT.\nROLLBACK;\nSET SESSION FOREIGN_KEY_CHECKS=1;\n",
        );
        for (const line of statements)
          if (!line.startsWith("--")) await local.query(line);
        await foreignKeyCheck(local);
        const cleaned = await snapshot(local);
        for (const [table, data] of Object.entries(cleaned)) {
          if (data.action === "KEEP" && data.sha256 !== before[table].sha256)
            throw Error("Retained data changed: " + table);
          if (data.action === "DELETE" && data.count !== 0)
            throw Error("Remaining operational rows: " + table);
        }
        await local.query("ROLLBACK");
        await local.query("SET SESSION FOREIGN_KEY_CHECKS=1");
        const manifest = {
          createdAt: new Date().toISOString(),
          database: "sazora_db",
          businessId: "1",
          server: identity[0].server,
          backupFile: dump,
          byteLength: fs.statSync(dump).size,
          sha256: hash(fs.readFileSync(dump)),
          restorationVerified: true,
          cleanupRehearsalVerified: true,
          tables: Object.keys(before).length,
          deleteRows: Object.values(before)
            .filter((x) => x.action === "DELETE")
            .reduce((n, x) => n + x.count, 0),
          preservedTables: Object.keys(before).filter((t) => keep.has(t)),
        };
        fs.writeFileSync(
          path.join(root, "manifest.json"),
          JSON.stringify(manifest, null, 2),
        );
        console.log(JSON.stringify(manifest, null, 2));
      } finally {
        local.release();
      }
    } finally {
      await isolated.stop();
    }
  } finally {
    await remote.end();
  }
}
module.exports = {
  root,
  connectionOptions,
  snapshot,
  foreignKeyCheck,
  cleanupSql,
};
if (require.main === module)
  main().catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  });
